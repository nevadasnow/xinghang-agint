import { chatCompletion, isConfigured } from './llm'
import { recordUsage } from './usage'
import { resolveMemoryModelConfig } from './memory-judge'
import {
  getAllConflictLogs,
  getL2ById,
  updateConflictLog,
  updateL2Status,
  clearL2Conflict,
  appendReflectionLog
} from './memory'
import type { ConflictLogEntry, MemoryL2 } from './memory'
import type { ChatMessage } from '../shared/types'

/**
 * M2：冲突批量判定（resolver，每 5 轮一次，仅在有 queued 冲突时调 LLM）。
 *
 * 对本地检测出的冲突逐条交给 LLM 判定：
 * - unrelated / context_difference → 双方保留（解除标记、旧条目恢复 active）
 * - preference_evolution / direct_conflict → 以新为准（旧条目 superseded）
 * - uncertain → 置 clarification_needed，双方不动，等用户确认
 *
 * 每条独立 try/catch：单条失败不影响其他冲突；无 queued 冲突时 0 LLM 成本。
 */

const MAX_BATCH = 20

const RESOLVER_SYSTEM_PROMPT = `你是记忆冲突仲裁器。系统中有两条关于同一用户的记忆片段发生了冲突，请判断它们的关系并决定保留策略。

可选判定：
- unrelated：话题无关，不构成矛盾，双方都保留
- context_difference：语境不同（不同时间/不同场景/不同方面），不算矛盾，双方都保留
- preference_evolution：偏好或情况发生了演化（新信息更新旧信息），以新为准
- direct_conflict：直接矛盾且无法调和，以新为准
- uncertain：信息不足以判断

输出要求：只输出一个 JSON 对象，不要 Markdown 代码围栏，不要解释文字：
{"resolutionType":"unrelated|context_difference|preference_evolution|direct_conflict|uncertain","winner":"old|new|both|uncertain","mergedContent":"若要合并则给出 ≤100 字中文合并内容（否则省略）","reason":"一句话理由"}`

interface ResolverVerdict {
  resolutionType: 'unrelated' | 'context_difference' | 'preference_evolution' | 'direct_conflict' | 'uncertain'
  winner: 'old' | 'new' | 'both' | 'uncertain'
  mergedContent?: string
  reason?: string
}

function extractJsonObject(text: string): unknown | null {
  if (!text) return null
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(text.slice(start, end + 1)) as unknown
  } catch {
    return null
  }
}

function parseVerdict(text: string): ResolverVerdict | null {
  const obj = extractJsonObject(text)
  if (!obj || typeof obj !== 'object') return null
  const r = obj as Record<string, unknown>
  const type = r.resolutionType
  if (type !== 'unrelated' && type !== 'context_difference' && type !== 'preference_evolution' && type !== 'direct_conflict' && type !== 'uncertain') {
    return null
  }
  const winner = r.winner
  if (winner !== 'old' && winner !== 'new' && winner !== 'both' && winner !== 'uncertain') return null
  const v: ResolverVerdict = { resolutionType: type, winner }
  if (typeof r.mergedContent === 'string' && r.mergedContent.trim()) v.mergedContent = r.mergedContent.trim().slice(0, 100)
  if (typeof r.reason === 'string' && r.reason.trim()) v.reason = r.reason.trim().slice(0, 200)
  return v
}

/** 逐条判定并落库；返回处理条数（无论成功与否，标记过的都不再重复处理） */
async function resolveOne(log: ConflictLogEntry): Promise<void> {
  const cfg = resolveMemoryModelConfig()
  const oldMem = getL2ById(log.oldL2Id)
  const newMem = getL2ById(log.newL2Id)
  if (!oldMem || !newMem) {
    // 条目已被删除：冲突自动解除
    updateConflictLog(log.id, { status: 'resolved', resolutionType: 'unrelated', resolvedAt: Date.now() })
    return
  }

  const userPrompt = `冲突记录：${log.reason === 'correction' ? '用户表达纠错意图' : '检测到矛盾'}${log.pair ? `（矛盾词对：${log.pair}）` : ''}

旧记忆（id=${oldMem.id}）：
内容：${oldMem.content}
原文证据：${log.evidenceOld || oldMem.evidenceSnippet || oldMem.sourceQuote || '（无）'}

新记忆（id=${newMem.id}）：
内容：${newMem.content}
原文证据：${log.evidenceNew || newMem.evidenceSnippet || newMem.sourceQuote || '（无）'}

请判定这两条记忆的关系与保留策略。`

  const messages: ChatMessage[] = [
    { role: 'system', content: RESOLVER_SYSTEM_PROMPT },
    { role: 'user', content: userPrompt }
  ]

  let verdict: ResolverVerdict | null = null
  for (let attempt = 0; attempt < 2 && !verdict; attempt++) {
    try {
      const resp = await chatCompletion(cfg, messages, 'chat', { maxToolRounds: 0 })
      if (resp.usage) recordUsage(cfg.model, resp.usage, 'memory', cfg.memoryBaseURL && cfg.memoryModel ? 'custom' : cfg.provider)
      verdict = parseVerdict(resp.content)
      if (!verdict && attempt === 0) {
        messages.push({
          role: 'user',
          content: '输出未通过解析。请只输出一个 JSON 对象：{"resolutionType":"...","winner":"...","mergedContent":"（可选）","reason":"..."}，不要代码围栏。'
        })
      }
    } catch (e) {
      console.warn('[memory-resolver] LLM 调用失败:', (e as Error)?.message)
      break
    }
  }

  if (!verdict) {
    // 判定失败：标记 clarification_needed，不误删任何记忆
    updateConflictLog(log.id, { status: 'clarification_needed', resolutionType: 'uncertain' })
    appendReflectionLog({ type: 'conflict', summary: `冲突 ${log.id} 判定失败，置待确认`, details: 'LLM 解析失败' })
    return
  }

  const { resolutionType, winner } = verdict
  if (resolutionType === 'unrelated' || resolutionType === 'context_difference' || winner === 'both') {
    // 双方保留：解除标记，旧条目恢复 active（不再被降权）
    clearL2Conflict(newMem.id, oldMem.id)
    if (oldMem.status === 'aging') updateL2Status([oldMem.id], 'active')
    if (newMem.status !== 'active') updateL2Status([newMem.id], 'active')
    updateConflictLog(log.id, { status: 'resolved', resolutionType, resolvedAt: Date.now() })
    appendReflectionLog({ type: 'conflict', summary: `冲突 ${log.id}：判定 ${resolutionType}，双方保留`, details: verdict.reason })
  } else if (resolutionType === 'preference_evolution' || resolutionType === 'direct_conflict' || winner === 'new') {
    // 以新为准：旧条目 superseded（不再参与检索），新条目保持 active
    updateL2Status([oldMem.id], 'superseded')
    if (newMem.status !== 'active') updateL2Status([newMem.id], 'active')
    updateConflictLog(log.id, { status: 'resolved', resolutionType, resolvedAt: Date.now() })
    appendReflectionLog({ type: 'conflict', summary: `冲突 ${log.id}：判定 ${resolutionType}，旧记忆作废`, details: verdict.reason })
  } else {
    // uncertain / winner=old（保留旧）：暂不动，等用户确认
    updateConflictLog(log.id, { status: 'clarification_needed', resolutionType: 'uncertain' })
    appendReflectionLog({ type: 'conflict', summary: `冲突 ${log.id}：无法判定，待用户确认`, details: verdict.reason })
  }
  console.log(`[memory-resolver] ${log.id} → ${resolutionType}（${winner}）`)
}

/** 每 5 轮触发：处理全部 queued 冲突（按优先级 high > normal > idle，一次 ≤20 条） */
export async function runResolverBatch(): Promise<number> {
  const cfg = resolveMemoryModelConfig()
  if (!isConfigured(cfg)) return 0
  const queued = getAllConflictLogs()
    .filter((l) => l.status === 'queued')
    .sort((a, b) => {
      const p: Record<string, number> = { high: 3, normal: 2, idle: 1 }
      return (p[b.priority] ?? 0) - (p[a.priority] ?? 0) || a.createdAt - b.createdAt
    })
    .slice(0, MAX_BATCH)
  if (queued.length === 0) return 0

  console.log(`[memory-resolver] 开始处理 ${queued.length} 条 queued 冲突`)
  for (const log of queued) {
    try {
      await resolveOne(log)
    } catch (e) {
      console.warn('[memory-resolver] 处理单条冲突失败（跳过）:', (e as Error)?.message)
      try {
        updateConflictLog(log.id, { status: 'clarification_needed', resolutionType: 'uncertain' })
      } catch {
        /* 日志也写不动就放弃 */
      }
    }
  }
  return queued.length
}

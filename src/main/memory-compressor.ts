import { chatCompletion, isConfigured } from './llm'
import { recordUsage } from './usage'
import { resolveMemoryModelConfig } from './memory-judge'
import {
  addL2Memory,
  appendReflectionLog,
  deleteL2Memory,
  getAutoL2,
  getL0,
  getL1,
  replaceL1Field,
  updateL2Status,
  upsertL0Field
} from './memory'
import { L0_FIELDS, L1_FIELDS } from './memory'
import type { MemoryL2 } from './memory'
import type { ChatMessage } from '../shared/types'

/**
 * M2：回顾与压缩（每 20 轮一次）。
 *
 * 1. reflect：用当前画像（L0/L1）+ 最近 L2 片段，让 LLM 审视画像是否该更新；
 *    只接受 confidence ≥ 0.6 的更新；L0 非法字段丢弃；isPinned 时跳过 L0 写入。
 * 2. compress：把 2-gram 相似度 ≥ 0.85 且同组 ≥ 3 条的 active L2 片段，用 LLM
 *    合并成 ≤100 字总结（isSummary=true），事务提交：
 *      新建 summary → 归档原条目；任一失败 → 删 summary、恢复原条目状态。
 *    照 Cyrene memory-compression-transaction 的语义。
 *
 * 失败绝不干扰对话（调用方在异步队列中 catch）。
 */

const SIMILARITY_THRESHOLD = 0.85
const MIN_GROUP_SIZE = 3
const MAX_SUMMARY_CHARS = 100
const REFLECT_CONFIDENCE = 0.6

/** 中文 2-gram + 3+ 英数字词集合（与 memory-conflict 一致的词面相似度量） */
function gramSet(text: string): Set<string> {
  const set = new Set<string>()
  const cjk = text.replace(/[^\u4e00-\u9fff]/g, '')
  for (let i = 0; i < cjk.length - 1; i++) set.add(cjk.slice(i, i + 2))
  const words = text.match(/[A-Za-z0-9_]{3,}/g) ?? []
  for (const w of words) set.add(`w:${w.toLowerCase()}`)
  return set
}

/** 词面相似度：交集 / 较小集合（允许一条覆盖另一条的子集关系） */
function similarity(a: string, b: string): number {
  const ga = gramSet(a)
  const gb = gramSet(b)
  if (ga.size === 0 || gb.size === 0) return 0
  let inter = 0
  for (const g of ga) {
    if (gb.has(g)) inter++
  }
  return inter / Math.min(ga.size, gb.size)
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

/** field 猜测（与 memory-scheduler resolveL1Field 同语义，供 reflect 用） */
function resolveL1Field(field: string | undefined, content: string): 'recentGoals' | 'recentPreferences' | 'currentProject' {
  const f = (field ?? '').toLowerCase()
  if (f.includes('goal') || f.includes('目标') || f.includes('计划')) return 'recentGoals'
  if (f.includes('project') || f.includes('项目') || f.includes('课题') || f.includes('在做的')) return 'currentProject'
  return 'recentPreferences'
}

/* ---------------- reflect：画像回顾 ---------------- */

const REFLECT_SYSTEM_PROMPT = `你是用户画像回顾器。基于自动积累的记忆，判断画像与近况字段是否需要更新。

字段（只能使用这些，不能发明）：
- 画像 L0：preferredName（称呼）/ occupation（职业/身份）/ longTermInterests（长期兴趣）/ language（常用语言）/ permanentNote（永久备注）
- 近况 L1：recentGoals（近期目标）/ recentPreferences（近期偏好）/ currentProject（当前项目）

规则：
- 只在记忆提供了足够新且明确的依据时输出更新
- 拿不准不要输出；confidence < 0.6 不要输出
- L0 只收用户显式表达过的稳定信息
- 输出只写变化的字段

输出格式：只输出 JSON：{"updates":[{"layer":"L0","field":"preferredName","content":"新值","confidence":0.8}]}`

export async function runReflect(): Promise<number> {
  const cfg = resolveMemoryModelConfig()
  if (!isConfigured(cfg)) return 0
  const { l0, l1 } = { l0: getL0(), l1: getL1() }
  const recent = getAutoL2()
    .filter((m) => m.status === 'active' && m.content && m.content.trim())
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 10)

  const lines: string[] = []
  const fields: Array<[string, string]> = [
    ['称呼', l0.preferredName],
    ['职业', l0.occupation],
    ['长期兴趣', l0.longTermInterests],
    ['常用语言', l0.language],
    ['备注', l0.permanentNote],
    ['最近目标', l1.recentGoals],
    ['近期偏好', l1.recentPreferences],
    ['当前项目', l1.currentProject]
  ]
  for (const [k, v] of fields) {
    if ((v ?? '').trim()) lines.push(`${k}：${v.trim().slice(0, 120)}`)
  }
  if (recent.length === 0 && lines.length === 0) return 0

  const memText = recent.length > 0 ? recent.map((m, i) => `${i + 1}. ${m.slug || m.id}：${m.content.slice(0, 120)}`).join('\n') : '（无近期片段）'
  const userPrompt = `当前画像与近况：\n${lines.join('\n') || '（空）'}\n\n最近记忆片段：\n${memText}\n\n请给出需要更新的字段。`

  const messages: ChatMessage[] = [
    { role: 'system', content: REFLECT_SYSTEM_PROMPT },
    { role: 'user', content: userPrompt }
  ]

  let updates: Array<{ layer: string; field: string; content: string; confidence: number }> = []
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await chatCompletion(cfg, messages, 'chat', { maxToolRounds: 0 })
      if (resp.usage) recordUsage(cfg.model, resp.usage, 'memory', cfg.memoryBaseURL && cfg.memoryModel ? 'custom' : cfg.provider)
      const obj = extractJsonObject(resp.content)
      if (!obj || typeof obj !== 'object') throw new Error('输出不是 JSON')
      const raw = (obj as Record<string, unknown>).updates
      if (Array.isArray(raw)) {
        updates = raw
          .filter((u): u is Record<string, unknown> => Boolean(u && typeof u === 'object'))
          .map((u) => ({
            layer: String(u.layer ?? ''),
            field: String(u.field ?? ''),
            content: String(u.content ?? '').trim().slice(0, 200),
            confidence: Number(u.confidence)
          }))
          .filter((u) => u.content && Number.isFinite(u.confidence) && u.confidence >= REFLECT_CONFIDENCE)
      }
      break
    } catch (e) {
      console.warn(`[memory-compressor] reflect 失败（第 ${attempt + 1} 次）:`, (e as Error)?.message)
      if (attempt === 0) {
        messages.push({
          role: 'user',
          content: '请只输出 JSON：{"updates":[{"layer":"L0","field":"preferredName","content":"新值","confidence":0.8}]}，没有更新输出 {"updates":[]}。'
        })
      }
    }
  }

  let applied = 0
  for (const u of updates) {
    try {
      if (u.layer === 'L0') {
        if (l0.isPinned) continue
        if (!(L0_FIELDS as readonly string[]).includes(u.field)) {
          console.warn(`[memory-compressor] reflect L0 非法字段 "${u.field}"，跳过`)
          continue
        }
        upsertL0Field(u.field as (typeof L0_FIELDS)[number], u.content)
        applied++
      } else if (u.layer === 'L1') {
        replaceL1Field(resolveL1Field(u.field, u.content), u.content)
        applied++
      } else {
        console.warn(`[memory-compressor] reflect 非法层 "${u.layer}"，跳过`)
      }
    } catch (e) {
      console.warn('[memory-compressor] reflect 单条更新失败:', (e as Error)?.message)
    }
  }
  if (applied > 0) {
    appendReflectionLog({ type: 'reflect', summary: `画像回顾：更新 ${applied} 个字段`, details: JSON.stringify(updates).slice(0, 500) })
    console.log(`[memory-compressor] reflect 更新 ${applied} 个字段`)
  }
  return applied
}

/* ---------------- compress：相似片段压缩 ---------------- */

/** 贪心分组：相似度 ≥ 阈值并入已有组，否则新组 */
function groupSimilar(items: MemoryL2[]): MemoryL2[][] {
  const groups: MemoryL2[][] = []
  for (const item of items) {
    let placed = false
    for (const g of groups) {
      if (g.some((x) => similarity(x.content ?? '', item.content ?? '') >= SIMILARITY_THRESHOLD)) {
        g.push(item)
        placed = true
        break
      }
    }
    if (!placed) groups.push([item])
  }
  return groups.filter((g) => g.length >= MIN_GROUP_SIZE)
}

const COMPRESS_SYSTEM_PROMPT = `你是记忆合并器。下面几条记忆高度相似（重复），请合并成一条 ≤100 字的中文总结，保留可追溯的关键细节（对象、时间、具体内容），不要扩大范围、不要添加新事实。

输出格式：只输出 JSON：{"summary":"合并后的总结","confidence":0.9}`

/** 合并一组相似记忆（事务提交：新建 summary → 归档原条目；失败回滚） */
async function compressGroup(group: MemoryL2[]): Promise<boolean> {
  const cfg = resolveMemoryModelConfig()
  if (!isConfigured(cfg)) return false
  const listText = group.map((m, i) => `${i + 1}. ${m.slug || m.id}：${m.content.slice(0, 150)}`).join('\n')
  const messages: ChatMessage[] = [
    { role: 'system', content: COMPRESS_SYSTEM_PROMPT },
    { role: 'user', content: listText }
  ]

  let summary = ''
  let confidence = 0
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await chatCompletion(cfg, messages, 'chat', { maxToolRounds: 0 })
      if (resp.usage) recordUsage(cfg.model, resp.usage, 'memory', cfg.memoryBaseURL && cfg.memoryModel ? 'custom' : cfg.provider)
      const obj = extractJsonObject(resp.content)
      if (!obj || typeof obj !== 'object') throw new Error('输出不是 JSON')
      const r = obj as Record<string, unknown>
      summary = typeof r.summary === 'string' ? r.summary.trim().slice(0, MAX_SUMMARY_CHARS) : ''
      confidence = Number(r.confidence)
      if (summary && Number.isFinite(confidence) && confidence >= REFLECT_CONFIDENCE) break
      throw new Error(summary ? 'confidence 不足' : 'summary 为空')
    } catch (e) {
      console.warn(`[memory-compressor] 合并失败（第 ${attempt + 1} 次）:`, (e as Error)?.message)
      if (attempt === 0) {
        messages.push({
          role: 'user',
          content: '请只输出 JSON：{"summary":"≤100字中文总结","confidence":0.9}。'
        })
      }
    }
  }
  if (!summary || confidence < REFLECT_CONFIDENCE) {
    console.warn('[memory-compressor] 合并质量不足，跳过该组')
    return false
  }

  // 事务：先建 summary，再归档原条目；任一失败回滚
  let createdId: string | undefined
  try {
    const first = group[0]
    const created = addL2Memory({
      content: summary,
      slug: (first.slug || '记忆总结').slice(0, 20).replace(/[^\u4e00-\u9fa5a-zA-Z0-9_-]/g, '') || '记忆总结',
      sourceQuote: group
        .slice(0, 3)
        .map((m) => m.sourceQuote || m.content.slice(0, 80))
        .join('；')
        .slice(0, 500),
      triggerText: `合并 ${group.length} 条相似记忆`,
      isSummary: true
    })
    createdId = created.id
    const changed = updateL2Status(group.map((m) => m.id), 'archived')
    if (changed.length !== group.length) throw new Error('部分原条目归档失败')
    appendReflectionLog({
      type: 'compress',
      summary: `压缩 ${group.length} 条相似记忆 → ${summary.slice(0, 60)}`,
      details: `来源：${group.map((m) => m.id).join(', ')} → ${created.id}`
    })
    console.log(`[memory-compressor] 压缩 ${group.length} 条 → ${created.id}`)
    return true
  } catch (e) {
    // 回滚：删 summary、恢复原条目 active
    console.warn('[memory-compressor] 压缩事务失败，回滚:', (e as Error)?.message)
    if (createdId) {
      try {
        deleteL2Memory(createdId)
      } catch {
        /* 忽略回滚中的回滚 */
      }
    }
    try {
      updateL2Status(group.map((m) => m.id), 'active')
    } catch {
      /* 忽略 */
    }
    return false
  }
}

/** 每 20 轮触发：reflect + compress */
export async function runReflectAndCompress(): Promise<{ reflected: number; compressed: number }> {
  const cfg = resolveMemoryModelConfig()
  if (!isConfigured(cfg)) return { reflected: 0, compressed: 0 }

  let reflected = 0
  try {
    reflected = await runReflect()
  } catch (e) {
    console.warn('[memory-compressor] reflect 失败（不影响 compress）:', (e as Error)?.message)
  }

  const candidates = getAutoL2().filter((m) => m.status === 'active' && !m.isSummary && m.content && m.content.trim())
  const groups = groupSimilar(candidates)
  let compressed = 0
  for (const g of groups) {
    try {
      if (await compressGroup(g)) compressed += g.length
    } catch (e) {
      console.warn('[memory-compressor] 压缩一组失败（跳过）:', (e as Error)?.message)
    }
  }
  console.log(`[memory-compressor] 本轮：reflect 更新 ${reflected} 字段，压缩 ${compressed} 条（${groups.length} 组）`)
  return { reflected, compressed }
}

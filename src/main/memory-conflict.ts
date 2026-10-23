import { appendConflictLog, markL2Conflict, updateL2Status } from './memory'
import type { MemoryL2 } from './memory'

/**
 * M2：本地词法冲突检测（免费，写入时立即做，不调 LLM）。
 *
 * 照 Cyrene memory-conflict 裁剪：
 * - 主题词重叠：两段文本共享 2-gram 或 3+ 连续中文字 / 3+ 英数字词
 * - 矛盾词对（CONTRADICTION_PAIRS）：新内容命中旧内容的对立表达 → 冲突
 * - 纠错意图：triggerText 含「不是这样 / 你记错了 / 我现在不这样」等 → correction 冲突，优先级最高
 *
 * 命中规则：
 * - 新条目 conflictWith.push(oldId)，并留 evidenceSnippet
 * - 旧条目（若 active）降为 aging（不再满权重参与检索，等 resolver 判定）
 * - 写 conflictLogs（detector: local，status: queued）
 */

/** 矛盾词对（照 Cyrene CONTRADICTION_PAIRS） */
const CONTRADICTION_PAIRS: Array<[string, string[]]> = [
  ['喜欢', ['不喜欢', '讨厌', '反感', '厌恶', '不再喜欢']],
  ['爱', ['不爱', '讨厌', '恨']],
  ['想', ['不想', '别想', '不愿']],
  ['要', ['不要', '别要']],
  ['是', ['不是', '并非']],
  ['可以', ['不可以', '不行', '不能']],
  ['会', ['不会']],
  ['有', ['没有', '没了', '无']],
  ['忙', ['不忙', '闲']]
]

/** 纠错意图标记（照 Cyrene correctionIntent 语义） */
const CORRECTION_MARKERS = ['不是这样', '你记错了', '记错了', '我现在不这样', '现在不这样', '不是的', '不是啦', '我改主意了']

/** 提取 2-gram（中文）与 3+ 连续英数字词（词加前缀防误撞） */
function gramSet(text: string): Set<string> {
  const set = new Set<string>()
  const cjk = text.replace(/[^\u4e00-\u9fff]/g, '')
  for (let i = 0; i < cjk.length - 1; i++) set.add(cjk.slice(i, i + 2))
  const words = text.match(/[A-Za-z0-9_]{3,}/g) ?? []
  for (const w of words) set.add(`w:${w.toLowerCase()}`)
  return set
}

/** 主题重叠：共享 ≥2 个 2-gram / 3+ 英数字词 */
export function sharesTopic(a: string, b: string): boolean {
  const ga = gramSet(a)
  const gb = gramSet(b)
  let overlap = 0
  for (const g of ga) {
    if (gb.has(g)) overlap++
    if (overlap >= 2) return true
  }
  return false
}

/** 命中矛盾词对：返回 [正向词, 反向词] 或 null */
export function findContradiction(oldText: string, newText: string): [string, string] | null {
  for (const [pos, negs] of CONTRADICTION_PAIRS) {
    if (!oldText.includes(pos)) continue
    for (const neg of negs) {
      if (newText.includes(neg)) return [pos, neg]
    }
  }
  // 反向：新内容可能含正向词、旧内容含反向词（如「我其实是喜欢的」推翻「讨厌」）
  for (const [pos, negs] of CONTRADICTION_PAIRS) {
    if (!newText.includes(pos)) continue
    for (const neg of negs) {
      if (oldText.includes(neg)) return [neg, pos]
    }
  }
  return null
}

/** 纠错意图检测 */
export function hasCorrectionIntent(triggerText: string): boolean {
  const t = triggerText ?? ''
  return CORRECTION_MARKERS.some((m) => t.includes(m))
}

export interface DetectedConflict {
  oldL2Id: string
  pair?: [string, string]
  correction: boolean
  evidenceOld?: string
  evidenceNew?: string
}

/**
 * 对新写入的 L2 做本地冲突检测。
 * @param newMem 新写入的条目（调用方先 addL2Memory）
 * @param existing 现有 active/aging 条目（调用方从 getAutoL2 过滤）
 */
export function detectLocalConflicts(newMem: MemoryL2, existing: MemoryL2[]): DetectedConflict[] {
  const hits: DetectedConflict[] = []
  const newContent = newMem.content ?? ''
  const newTrigger = newMem.triggerText ?? ''
  for (const old of existing) {
    if (old.id === newMem.id) continue
    if (old.status !== 'active' && old.status !== 'aging') continue
    if (!sharesTopic(old.content ?? '', newContent)) continue
    const pair = findContradiction(old.content ?? '', newContent)
    const correction = hasCorrectionIntent(newTrigger)
    if (pair || correction) {
      hits.push({
        oldL2Id: old.id,
        pair: pair ?? undefined,
        correction,
        evidenceOld: old.evidenceSnippet || old.sourceQuote?.slice(0, 200),
        evidenceNew: newMem.sourceQuote || newTrigger.slice(0, 200)
      })
    }
  }
  return hits
}

/**
 * 落库冲突：新条目打标记 + 旧条目降 aging + 写 conflictLogs。
 * @returns 写入的冲突记录条数
 */
export function applyLocalConflicts(newMem: MemoryL2, existing: MemoryL2[]): number {
  const hits = detectLocalConflicts(newMem, existing)
  for (const hit of hits) {
    markL2Conflict(newMem.id, hit.oldL2Id, hit.evidenceNew)
    appendConflictLog({
      oldL2Id: hit.oldL2Id,
      newL2Id: newMem.id,
      detector: 'local',
      reason: hit.correction ? 'correction' : 'contradiction',
      pair: hit.pair ? `${hit.pair[0]}↔${hit.pair[1]}` : undefined,
      evidenceOld: hit.evidenceOld,
      evidenceNew: hit.evidenceNew,
      status: 'queued',
      priority: hit.correction ? 'high' : 'normal'
    })
    console.log(
      `[memory-conflict] ${hit.correction ? '纠错' : '矛盾'}：${newMem.slug || newMem.id} ↔ ${hit.oldL2Id}${hit.pair ? `（${hit.pair[0]}↔${hit.pair[1]}）` : ''}`
    )
  }
  return hits.length
}

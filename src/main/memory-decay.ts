import { loadMemoryV2, writeMemoryV2 } from './memory'

/**
 * M2：L2 权重衰减（每 50 轮一次，纯本地免费）。
 *
 * 全部非 archived / superseded / merged 的 L2：weight - 1，然后按权重重算状态：
 *   weight ≥ 30 → active（满权重参与检索）
 *   weight ≥ 10 → aging（降权参与检索）
 *   weight <  10 → archived（不再参与检索，仍在文件里）
 *
 * 初始 weight=30，连续 50 轮不相关命中，约 150 轮后自然沉淀为 archived。
 */

export function decayL2Weights(): number {
  const st = loadMemoryV2()
  let changed = 0
  for (const m of st.l2) {
    if (m.status === 'archived' || m.status === 'superseded' || m.status === 'merged') continue
    m.weight = Math.max(0, Number(m.weight) - 1)
    const next: 'active' | 'aging' | 'archived' = m.weight >= 30 ? 'active' : m.weight >= 10 ? 'aging' : 'archived'
    if (next !== m.status) {
      m.status = next
      changed++
    }
  }
  if (changed > 0) {
    writeMemoryV2(st)
    console.log(`[memory-decay] 本轮 ${changed} 条 L2 状态变化（weight-1 后重算）`)
  }
  return changed
}

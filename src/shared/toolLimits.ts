/**
 * 工具调用轮次上限的共用纯函数。
 *
 * 抽出来的原因：上限值原先在 store.ts（配置归一化）、llm.ts（非流式 + 流式两条路径）、
 * SettingsModal.tsx（输入控件）各写一遍 `Math.min(8, ...)`，改一处就会漂移。
 * 放到 shared 后主进程 / 渲染层 / 评测集共用同一份定义。
 */

/** 默认值：保持历史行为不变 */
export const DEFAULT_TOOL_ROUNDS = 6

/** 允许用户自调的硬上限。放开到 50，兼顾长任务与跑飞防护 */
export const MAX_TOOL_ROUNDS = 50

/** 统一归一化：非法/缺失回落默认 6，范围 0–50 */
export function clampToolRounds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_TOOL_ROUNDS
  return Math.max(0, Math.min(MAX_TOOL_ROUNDS, Math.round(value)))
}

/**
 * 命中轮次上限时追加给用户的提示文案。
 * 没有它时，模型正说"我还要继续做"就被截断，界面看起来像卡死。
 */
export function roundLimitNotice(rounds: number): string {
  const n = clampToolRounds(rounds)
  return `\n\n—— ⚠️ 已达到工具调用轮次上限（${n} 轮），任务可能尚未完成。可回复「继续」接着做；若需单次跑完更长任务，请到设置 → 模型设置 → 高级参数调高该上限（最高 ${MAX_TOOL_ROUNDS} 轮）。`
}

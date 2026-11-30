import pricingData from '../../../shared/data/pricing.json'

/**
 * 用量费用估算（参考估计，非服务商账单）。
 * 价格数据来自 models.dev 公开挂牌价快照（见 src/shared/data/pricing.json），
 * 单位 USD / 1M tokens。查不到价格返回 null，界面显示「未计价」而不是硬猜。
 *
 * 注意：DeepSeek 挂牌价为谷时价，高峰时段实际按 2× 计费；此处统一按挂牌价估算。
 */

type CostRow = { input?: number; output?: number; cache_read?: number; cache_write?: number }
type PriceBook = Record<string, Record<string, CostRow>>

const PRICES = (pricingData as { prices: PriceBook }).prices

/** 项目预设 id → models.dev provider 键 */
const PROVIDER_ALIAS: Record<string, string> = {
  deepseek: 'deepseek',
  doubao: 'volcengine',
  qwen: 'alibaba',
  glm: 'zhipuai',
  minimax: 'minimax',
  kimi: 'moonshotai',
  // 也可能是 models.dev 原生 id
  volcengine: 'volcengine',
  alibaba: 'alibaba',
  zhipuai: 'zhipuai',
  moonshotai: 'moonshotai'
}

/** 把 byModel 的 key 拆成 { provider, model }；旧格式（纯模型名）provider 为空 */
export function splitModelKey(key: string): { provider: string; model: string; legacy: boolean } {
  const i = key.indexOf('/')
  if (i <= 0) return { provider: '', model: key, legacy: true }
  return { provider: key.slice(0, i), model: key.slice(i + 1), legacy: false }
}

/** 归一化模型名：小写、去空格、分隔符统一 */
const norm = (s: string): string => s.toLowerCase().replace(/[\s_]/g, '-')

/** 查价：先精确，再归一化匹配 */
export function lookupCost(provider: string, model: string): CostRow | null {
  const p = PROVIDER_ALIAS[provider] ?? provider
  const table = PRICES[p]
  if (!table) return null
  if (table[model]) return table[model]
  const target = norm(model)
  for (const [name, cost] of Object.entries(table)) {
    if (norm(name) === target) return cost
  }
  return null
}

/**
 * 按一次调用的 token 明细估算费用（USD）。
 * 输入 = (prompt - cacheHit) × input + cacheHit × cache_read；
 * 未返回缓存拆分时，全部输入按 input 计。
 */
export function estimateCost(
  provider: string,
  model: string,
  promptTokens: number,
  completionTokens: number,
  cacheHitTokens: number
): number | null {
  const cost = lookupCost(provider, model)
  if (!cost) return null
  const inputRate = cost.input ?? 0
  const outputRate = cost.output ?? 0
  const cacheRate = cost.cache_read ?? inputRate
  const hit = Math.max(0, Math.min(cacheHitTokens, promptTokens))
  const miss = Math.max(0, promptTokens - hit)
  return ((miss * inputRate + hit * cacheRate + completionTokens * outputRate) / 1_000_000)
}

/** USD 金额格式化：小额显示到小数点后 4 位，避免全是 0.0000 */
export function fmtUSD(v: number): string {
  if (v === 0) return '$0'
  if (v < 0.01) return `$${v.toFixed(4)}`
  return `$${v.toFixed(2)}`
}

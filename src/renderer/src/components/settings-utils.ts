/**
 * 设置弹窗的纯工具函数（无 React / electron 依赖）。
 * 从 SettingsModal.tsx 抽出，便于单独回归与复用。
 */
import type { DailyUsage, UsageStats } from '../../../shared/types'
import type { ThemeMode } from '../utils/uiPrefs'

export function uid(): string {
  return 'p-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7)
}

/* ---------- 用量图表聚合（纯函数，本地数据） ---------- */

export function emptyDaily(): DailyUsage {
  return { calls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, cacheHitTokens: 0, cacheMissTokens: 0, byModel: {} }
}

export function dayKeys(daily: UsageStats['daily']): string[] {
  return Object.keys(daily ?? {}).sort()
}

/** 周标签：MM/DD 周（如 10/12 周），避免「10-12周」被误读成第 10~12 周 */
export function weekLabelOf(bk: string): string {
  return bk.slice(5).replace('-', '/') + ' 周'
}
/** 周范围：MM/DD - MM/DD（tooltip 用，周一起止） */
export function weekRangeOf(bk: string): string {
  const [y, m, d] = bk.split('-').map(Number)
  const start = new Date(y, m - 1, d)
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6)
  const p2 = (n: number) => String(n).padStart(2, '0')
  return p2(start.getMonth() + 1) + '/' + p2(start.getDate()) + ' - ' + p2(end.getMonth() + 1) + '/' + p2(end.getDate())
}
/** 自然周键：返回该日期所在周的周一 YYYY-MM-DD（本地时区） */
export function weekKeyOf(day: string): string {
  const [y, m, d] = day.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  const dow = (dt.getDay() + 6) % 7 // 周一 = 0
  const monday = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - dow)
  const p = (n: number) => String(n).padStart(2, '0')
  return monday.getFullYear() + '-' + p(monday.getMonth() + 1) + '-' + p(monday.getDate())
}

export function monthKeyOf(day: string): string {
  return day.slice(0, 7)
}

export function mergeEntry(target: DailyUsage, e: { calls: number; promptTokens: number; completionTokens: number; cacheHitTokens: number; cacheMissTokens: number }, model: string): void {
  target.calls += e.calls
  target.promptTokens += e.promptTokens
  target.completionTokens += e.completionTokens
  target.totalTokens += e.promptTokens + e.completionTokens
  target.cacheHitTokens += e.cacheHitTokens
  target.cacheMissTokens += e.cacheMissTokens
  const bm = target.byModel[model] ?? { calls: 0, promptTokens: 0, completionTokens: 0, cacheHitTokens: 0, cacheMissTokens: 0, lastAt: 0 }
  bm.calls += e.calls
  bm.promptTokens += e.promptTokens
  bm.completionTokens += e.completionTokens
  bm.cacheHitTokens += e.cacheHitTokens
  bm.cacheMissTokens += e.cacheMissTokens
  target.byModel[model] = bm
}

/** 每日 / 每周 / 每月聚合（键升序） */
export function aggregatePeriods(daily: UsageStats['daily'], mode: 'daily' | 'weekly' | 'monthly'): Array<{ key: string; label: string; usage: DailyUsage }> {
  const keys = dayKeys(daily)
  if (mode === 'daily') {
    return keys.map((k) => ({ key: k, label: k.slice(5), usage: daily![k] }))
  }
  const buckets = new Map<string, DailyUsage>()
  for (const k of keys) {
    const bk = mode === 'weekly' ? weekKeyOf(k) : monthKeyOf(k)
    if (!buckets.has(bk)) buckets.set(bk, emptyDaily())
    const b = buckets.get(bk)!
    const d = daily![k]
    b.calls += d.calls
    b.promptTokens += d.promptTokens
    b.completionTokens += d.completionTokens
    b.totalTokens += d.totalTokens
    b.cacheHitTokens += d.cacheHitTokens
    b.cacheMissTokens += d.cacheMissTokens
    for (const [m, e] of Object.entries(d.byModel)) mergeEntry(b, e, m)
  }
  return [...buckets.entries()].map(([bk, u]) => ({
    key: bk,
    label: mode === 'weekly' ? weekLabelOf(bk) : bk,
    usage: u
  }))
}

/** 累计总量（折线） */
export function cumulativeSeries(daily: UsageStats['daily']): Array<{ label: string; total: number }> {
  let acc = 0
  return dayKeys(daily).map((k) => {
    acc += daily![k].totalTokens
    return { label: k.slice(5), total: acc }
  })
}

/** 近 N 天每模型趋势 */
export function trendSeries(daily: UsageStats['daily'], days: number): { dates: string[]; models: string[]; series: Record<string, number[]> } {
  const dates: string[] = []
  const today = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i)
    dates.push(d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()))
  }
  const models = new Set<string>()
  for (const k of Object.keys(daily ?? {})) for (const m of Object.keys(daily![k].byModel)) models.add(m)
  const series: Record<string, number[]> = {}
  for (const m of models) {
    series[m] = dates.map((d) => {
      const e = daily?.[d]?.byModel[m]
      return e ? e.promptTokens + e.completionTokens : 0
    })
  }
  return { dates, models: [...models], series }
}

/** 各模型总 tokens 占比 */
export function modelShare(daily: UsageStats['daily']): Array<{ name: string; value: number }> {
  const map = new Map<string, number>()
  for (const k of Object.keys(daily ?? {})) {
    for (const [m, e] of Object.entries(daily![k].byModel)) {
      map.set(m, (map.get(m) ?? 0) + e.promptTokens + e.completionTokens)
    }
  }
  return [...map.entries()].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value)
}

export function cssVar(name: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return v || fallback
}

export const CHART_PALETTE = ['#5b8def', '#f59e0b', '#10b981', '#ec4899', '#8b5cf6', '#06b6d4', '#f97316', '#84cc16', '#64748b', '#e11d48']

export function sameCredential(a: { baseURL: string; apiKey: string; model: string }, b: { baseURL: string; apiKey: string; model: string }): boolean {
  return (
    a.baseURL.trim() === b.baseURL.trim() &&
    a.apiKey.trim() === b.apiKey.trim() &&
    a.model.trim() === b.model.trim()
  )
}

export type SettingsTab = 'general' | 'model' | 'agent' | 'appearance' | 'voice' | 'usage' | 'profile'

export const THEME_OPTIONS: Array<{ id: ThemeMode; label: string; desc: string }> = [
  { id: 'sky', label: '经典颜色（守岸蓝）', desc: '守岸蓝浅色主题（默认）' },
  { id: 'dark', label: '深海黑', desc: '深海夜色主题' },
  { id: 'pureblack', label: '纯黑', desc: '极致纯黑主题（无背景光效）' },
  { id: 'light', label: '纯白', desc: '明亮简洁主题' },
  { id: 'system', label: '跟随系统', desc: '自动匹配系统深浅色' },
  { id: 'sakura', label: '绯樱', desc: '暖粉浅色主题' },
  { id: 'bamboo', label: '青竹', desc: '冷绿浅色主题' },
  { id: 'mornye', label: '莫宁紫', desc: '浅紫渐变主题' },
  { id: 'mita', label: '米塔粉', desc: '浅粉治愈主题（善良米塔）' },
  { id: 'silverwolf', label: '银狼紫', desc: '银白星空主题（银狼）' }
]

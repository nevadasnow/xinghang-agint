import { useEffect, useMemo, useRef, useState } from 'react'
import type { Session, UsageStats, DailyUsage } from '../../../shared/types'
import { cssVar, CHART_PALETTE } from './settings-utils'
import { estimateCost, fmtUSD, splitModelKey } from './usage-pricing'
import VendorLogo, { type VendorLogoName } from './VendorLogo'
import {
  SessionsIcon, TokensIcon, CostIcon, CacheIcon, CallsIcon, MemoryIcon,
  HeatIcon, ChartIcon, SearchIcon, RefreshIcon
} from './UsageInsightsIcons'
import * as echarts from 'echarts/core'
import { BarChart, LineChart, PieChart } from 'echarts/charts'
import { GridComponent, TooltipComponent, LegendComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { ECharts, EChartsCoreOption } from 'echarts/core'
echarts.use([BarChart, LineChart, PieChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer])

type Range = 'today' | '7d' | '30d'
type SortKey = 'recent' | 'tokens' | 'context'

const pad = (n: number): string => String(n).padStart(2, '0')
const dayKey = (ts: number): string => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const shiftDay = (base: Date, delta: number): string => {
  const d = new Date(base.getFullYear(), base.getMonth(), d0(base) + delta)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const d0 = (d: Date): number => d.getDate()
const fmtTok = (n: number): string => (n >= 1000000 ? (n / 1000000).toFixed(1) + 'M' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(Math.round(n)))

/** 一天的预估费用；未计价的模型跳过 */
function dayCost(day: DailyUsage | undefined): number | null {
  if (!day) return null
  let sum = 0
  let any = false
  for (const [key, m] of Object.entries(day.byModel ?? {})) {
    const { provider, model } = splitModelKey(key)
    const c = estimateCost(provider, model, m.promptTokens, m.completionTokens, m.cacheHitTokens)
    if (c != null) { sum += c; any = true }
  }
  return any ? sum : null
}

/** 汇总若干天的费用；全部未计价返回 null */
function rangeCost(days: Record<string, DailyUsage> | undefined, keys: string[]): number | null {
  let sum = 0
  let any = false
  for (const k of keys) {
    const c = dayCost(days?.[k])
    if (c != null) { sum += c; any = true }
  }
  return any ? sum : null
}

function sumDays(days: Record<string, DailyUsage> | undefined, keys: string[]) {
  let calls = 0, prompt = 0, completion = 0, total = 0, hit = 0, miss = 0
  for (const k of keys) {
    const d = days?.[k]
    if (!d) continue
    calls += d.calls; prompt += d.promptTokens; completion += d.completionTokens
    total += d.totalTokens; hit += d.cacheHitTokens; miss += d.cacheMissTokens
  }
  return { calls, prompt, completion, total, hit, miss }
}

interface Props {
  usage: UsageStats
  theme: string
  onRefresh: () => Promise<void>
  onClear: () => Promise<void>
}

export default function UsageInsights({ usage, theme, onRefresh, onClear }: Props) {
  const [range, setRange] = useState<Range>('7d')
  const [dayFilter, setDayFilter] = useState<string | null>(null)
  const [sortKey, setSortKey] = useState<SortKey>('recent')
  const [query, setQuery] = useState('')
  const [sessions, setSessions] = useState<Session[]>([])

  useEffect(() => {
    let alive = true
    void window.shorekeeper.listSessions().then((list) => { if (alive) setSessions(list ?? []) })
    return () => { alive = false }
  }, [])

  const today = useMemo(() => new Date(), [])
  const periodKeys = useMemo(() => {
    const n = range === 'today' ? 1 : range === '7d' ? 7 : 30
    return Array.from({ length: n }, (_, i) => shiftDay(today, -(n - 1 - i)))
  }, [range, today])

  const sums = useMemo(() => sumDays(usage.daily, periodKeys), [usage.daily, periodKeys])
  const cost = useMemo(() => rangeCost(usage.daily, periodKeys), [usage.daily, periodKeys])
  const cacheRate = sums.hit + sums.miss > 0 ? Math.round((sums.hit / (sums.hit + sums.miss)) * 100) : null

  /** KPI：活跃会话 = 区间内有更新且带 tokenUsage 的会话 */
  const activeSessions = useMemo(() => {
    const set = new Set(periodKeys)
    return sessions.filter((s) => s.tokenUsage && set.has(dayKey(s.updatedAt))).length
  }, [sessions, periodKeys])

  /** 会话卡片：按当前筛选/搜索/排序 */
  const cardSessions = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = sessions.filter((s) => {
      if (!s.tokenUsage) return false
      if (dayFilter && dayKey(s.updatedAt) !== dayFilter) return false
      if (q && !s.title.toLowerCase().includes(q)) return false
      return true
    })
    list.sort((a, b) => {
      if (sortKey === 'tokens') return (b.tokenUsage?.totalTokens ?? 0) - (a.tokenUsage?.totalTokens ?? 0)
      if (sortKey === 'context') return (b.tokenUsage?.lastPromptTokens ?? 0) - (a.tokenUsage?.lastPromptTokens ?? 0)
      return b.updatedAt - a.updatedAt
    })
    return list
  }, [sessions, dayFilter, query, sortKey])

  /** 7 天柱图容器 */
  const barRef = useRef<HTMLDivElement | null>(null)
  const barChartRef = useRef<ECharts | null>(null)
  const pieRef = useRef<HTMLDivElement | null>(null)
  const pieChartRef = useRef<ECharts | null>(null)

  useEffect(() => {
    if (!barRef.current || !pieRef.current) return
    const textColor = cssVar('--text-1', '#334155')
    const subColor = cssVar('--text-3', '#94a3b8')
    const lineColor = cssVar('--line-hi', '#e2e8f0')
    const accent = cssVar('--accent', '#5b8def')
    const axisStyle = { color: subColor, fontSize: 10.5 }
    const tip = { triggerOn: 'click' as const, renderMode: 'richText' as const, confine: true }
    const fmtAxis = (v: number): string => (v >= 1000000 ? (v / 1000000).toFixed(1) + 'M' : v >= 1000 ? (v / 1000).toFixed(0) + 'k' : String(v))

    barChartRef.current?.dispose()
    const bar = echarts.init(barRef.current)
    barChartRef.current = bar
    const days = periodKeys.slice(-7)
    const tokens = days.map((k) => usage.daily?.[k]?.totalTokens ?? 0)
    const costs = days.map((k) => dayCost(usage.daily?.[k]) ?? 0)
    bar.setOption({
      grid: { left: 44, right: 46, top: 30, bottom: 26, containLabel: true },
      tooltip: { ...tip, trigger: 'axis', formatter: (ps: any) => {
        if (!ps?.length) return ''
        const i = ps[0].dataIndex
        return days[i] + String.fromCharCode(10) + '计费 Tokens ' + tokens[i].toLocaleString() + (costs[i] > 0 ? String.fromCharCode(10) + '参考费用 ' + fmtUSD(costs[i]) : '')
      } },
      xAxis: { type: 'category', data: days.map((d) => d.slice(5)), axisLabel: axisStyle, axisLine: { lineStyle: { color: lineColor } } },
      yAxis: [
        { type: 'value', axisLabel: { ...axisStyle, formatter: fmtAxis }, splitLine: { lineStyle: { color: lineColor } } },
        { type: 'value', axisLabel: { ...axisStyle, formatter: (v: number) => '$' + v.toFixed(2) }, splitLine: { show: false } }
      ],
      series: [
        { name: 'Tokens', type: 'bar', data: tokens, barMaxWidth: 24, itemStyle: { color: accent, borderRadius: [4, 4, 0, 0] } },
        { name: '费用', type: 'line', yAxisIndex: 1, data: costs, smooth: true, symbolSize: 5, lineStyle: { width: 2, color: CHART_PALETTE[2] }, itemStyle: { color: CHART_PALETTE[2] } }
      ]
    } as EChartsCoreOption)

    pieChartRef.current?.dispose()
    const pie = echarts.init(pieRef.current)
    pieChartRef.current = pie
    const byModel = sums.calls ? usage.byModel : {}
    const rows = Object.entries(byModel)
      .map(([key, m]) => ({ key, value: m.promptTokens + m.completionTokens }))
      .filter((r) => r.value > 0)
      .sort((a, b) => b.value - a.value)
      .slice(0, 8)
    pie.setOption({
      tooltip: { ...tip, trigger: 'item', formatter: (p: any) => p ? p.name + String.fromCharCode(10) + p.value.toLocaleString() + ' tokens（' + p.percent + '%）' : '' },
      legend: { bottom: 0, left: 'center', textStyle: { color: textColor, fontSize: 10.5 }, itemWidth: 12, itemHeight: 8, type: 'scroll' },
      color: CHART_PALETTE,
      series: [{
        type: 'pie', radius: ['38%', '66%'], center: ['50%', '43%'],
        itemStyle: { borderRadius: 5, borderColor: cssVar('--card', '#fff'), borderWidth: 2 },
        label: { show: false },
        emphasis: { label: { show: true, color: textColor, fontSize: 12, formatter: '{b}\n{d}%' } },
        data: rows.map((r) => ({ name: r.key, value: r.value }))
      }]
    } as EChartsCoreOption)

    const onResize = (): void => { bar.resize(); pie.resize() }
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      bar.dispose(); pie.dispose()
      barChartRef.current = null; pieChartRef.current = null
    }
  }, [usage, periodKeys, sums.calls, theme])

  /** 最近 8 周热力图：列=周（旧→新），行=周一到周日 */
  const heat = useMemo(() => {
    const weeks: Array<Array<{ key: string; value: number }>> = []
    for (let w = 7; w >= 0; w--) {
      const col: Array<{ key: string; value: number }> = []
      for (let dow = 0; dow < 7; dow++) {
        const d = new Date(today.getFullYear(), today.getMonth(), d0(today) - (w * 7) - (6 - dow))
        const key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
        col.push({ key, value: usage.daily?.[key]?.totalTokens ?? 0 })
      }
      weeks.push(col)
    }
    const max = Math.max(1, ...weeks.flat().map((c) => c.value))
    return { weeks, max }
  }, [usage.daily, today])

  const modelRows = useMemo(() => {
    return Object.entries(usage.byModel)
      .map(([key, m]) => {
        const { provider, model, legacy } = splitModelKey(key)
        const c = estimateCost(provider, model, m.promptTokens, m.completionTokens, m.cacheHitTokens)
        const rate = m.cacheHitTokens + m.cacheMissTokens > 0
          ? Math.round((m.cacheHitTokens / (m.cacheHitTokens + m.cacheMissTokens)) * 100) : null
        return { key, provider, model, legacy, m, cost: c, rate }
      })
      .sort((a, b) => b.m.lastAt - a.m.lastAt)
  }, [usage.byModel])

  const selectedDayLabel = dayFilter
    ? (() => { const [y, m, d] = dayFilter.split('-'); return `${y}/${m}/${d}` })()
    : null

  return (
    <div className="insight">
      <div className="insight-head">
        <div>
          <div className="insight-title">用量洞察</div>
          <p className="appearance-hint">本机模型的 Token 用量、参考费用与缓存效率。数据仅保存在本地，参考费用按 models.dev 挂牌价估算，非服务商账单。</p>
        </div>
        <div className="insight-range" role="group" aria-label="时间范围">
          {([['today', '今天'], ['7d', '7 天'], ['30d', '30 天']] as Array<[Range, string]>).map(([id, label]) => (
            <button key={id} type="button" className={'insight-range-btn' + (range === id ? ' on' : '')} onClick={() => { setRange(id); setDayFilter(null) }}>{label}</button>
          ))}
        </div>
      </div>

      <div className="insight-kpis">
        <div className="insight-kpi"><span className="ik-ic"><SessionsIcon /></span><span className="ik-label">活跃会话</span><span className="ik-num">{activeSessions}</span></div>
        <div className="insight-kpi"><span className="ik-ic"><TokensIcon /></span><span className="ik-label">计费 Tokens</span><span className="ik-num">{fmtTok(sums.total)}</span></div>
        <div className="insight-kpi"><span className="ik-ic"><CostIcon /></span><span className="ik-label">参考费用</span><span className="ik-num">{cost != null ? fmtUSD(cost) : '—'}</span></div>
        <div className="insight-kpi"><span className="ik-ic"><CacheIcon /></span><span className="ik-label">缓存命中率</span><span className="ik-num">{cacheRate != null ? cacheRate + '%' : '—'}</span></div>
        <div className="insight-kpi"><span className="ik-ic"><CallsIcon /></span><span className="ik-label">模型请求</span><span className="ik-num">{sums.calls.toLocaleString()}</span></div>
        <div className="insight-kpi"><span className="ik-ic"><MemoryIcon /></span><span className="ik-label">记忆 Tokens</span><span className="ik-num">{fmtTok(usage.memoryTotalTokens ?? 0)}</span></div>
      </div>

      <div className="insight-charts">
        <div className="insight-card">
          <div className="insight-card-head"><span className="ich-ic"><ChartIcon /></span><span>用量趋势 · 近 7 天</span><span className="ich-sub">Tokens / 参考费用</span></div>
          <div ref={barRef} className="insight-chart-box" />
        </div>
        <div className="insight-card">
          <div className="insight-card-head"><span className="ich-ic"><TokensIcon /></span><span>模型 Token 占比</span></div>
          <div ref={pieRef} className="insight-chart-box" />
        </div>
      </div>

      <div className="insight-card insight-heat-card">
        <div className="insight-card-head"><span className="ich-ic"><HeatIcon /></span><span>活动热力图 · 近 8 周</span>
          {selectedDayLabel && <button type="button" className="insight-chip on" onClick={() => setDayFilter(null)}>{selectedDayLabel} ✕</button>}
        </div>
        <div className="heat-grid">
          {heat.weeks.map((col, wi) => (
            <div className="heat-col" key={wi}>
              {col.map((cell) => {
                const level = cell.value <= 0 ? 0 : cell.value / heat.max < 0.25 ? 1 : cell.value / heat.max < 0.5 ? 2 : cell.value / heat.max < 0.75 ? 3 : 4
                return (
                  <button
                    key={cell.key}
                    type="button"
                    className={'heat-cell lv' + level + (dayFilter === cell.key ? ' on' : '')}
                    title={`${cell.key} · ${cell.value.toLocaleString()} tokens`}
                    onClick={() => setDayFilter(dayFilter === cell.key ? null : cell.key)}
                  />
                )
              })}
            </div>
          ))}
          <div className="heat-legend"><span>少</span>{[0, 1, 2, 3, 4].map((lv) => <i key={lv} className={'heat-cell lv' + lv} />)}<span>多</span></div>
        </div>
      </div>

      {(usage.memoryTotalTokens ?? 0) > 0 && (
        <div className="insight-card insight-memory">
          <div className="insight-card-head"><span className="ich-ic"><MemoryIcon /></span><span>记忆自动积累</span><span className="ich-sub">提取 / 仲裁 / 压缩</span></div>
          <div className="insight-mini-kpis">
            <span>请求 <b>{(usage.memoryCalls ?? 0).toLocaleString()}</b></span>
            <span>输入 <b>{fmtTok(usage.memoryPromptTokens ?? 0)}</b></span>
            <span>输出 <b>{fmtTok(usage.memoryCompletionTokens ?? 0)}</b></span>
            <span>总量 <b>{fmtTok(usage.memoryTotalTokens ?? 0)}</b></span>
          </div>
        </div>
      )}

      <div className="insight-card">
        <div className="insight-card-head"><span className="ich-ic"><SessionsIcon /></span><span>会话概况</span><span className="ich-sub">{cardSessions.length} 个会话</span></div>
        <div className="insight-toolbar">
          <label className="insight-search"><SearchIcon /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索会话标题" aria-label="搜索会话" /></label>
          <div className="insight-sort">
            {([['recent', '最近'], ['tokens', 'Token'], ['context', '上下文']] as Array<[SortKey, string]>).map(([id, label]) => (
              <button key={id} type="button" className={'insight-range-btn' + (sortKey === id ? ' on' : '')} onClick={() => setSortKey(id)}>{label}</button>
            ))}
          </div>
        </div>
        {cardSessions.length === 0 ? (
          <p className="insight-empty">当前筛选下没有会话数据。</p>
        ) : (
          <div className="session-wall">
            {cardSessions.map((s) => {
              const u = s.tokenUsage!
              const rate = u.cacheHitTokens + u.cacheMissTokens > 0 ? Math.round((u.cacheHitTokens / (u.cacheHitTokens + u.cacheMissTokens)) * 100) : null
              const firstModel = Object.keys(u.byModel ?? {})[0] ?? ''
              const { provider } = splitModelKey(firstModel)
              const logo: VendorLogoName = (['deepseek', 'doubao', 'qwen', 'minimax', 'kimi'] as VendorLogoName[]).includes(provider as VendorLogoName)
                ? provider as VendorLogoName
                : provider === 'glm' ? 'zhipu' : 'custom'
              return (
                <div className="session-card" key={s.id}>
                  <div className="sc-head">
                    <span className="sc-logo"><VendorLogo name={logo} size={18} /></span>
                    <span className="sc-title" title={s.title}>{s.title}</span>
                    <span className="sc-mode">{s.mode === 'work' ? '工作' : '聊天'}</span>
                  </div>
                  <div className="sc-metrics">
                    <span><em>Token</em>{fmtTok(u.totalTokens)}</span>
                    <span><em>轮次</em>{u.rounds}</span>
                    <span><em>步骤</em>{u.steps}</span>
                    <span><em>命中</em>{rate != null ? rate + '%' : '—'}</span>
                  </div>
                  <div className="sc-bar"><i style={{ width: Math.min(100, (u.lastPromptTokens / Math.max(1, 131072)) * 100) + '%' }} /></div>
                  <div className="sc-foot">{dayKey(s.updatedAt)}{s.projectId ? ' · 已归档项目' : ''}</div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      <div className="insight-card">
        <div className="insight-card-head"><span className="ich-ic"><TokensIcon /></span><span>按模型</span><span className="ich-sub">{modelRows.length} 个模型</span></div>
        <div className="usage-model-list">
          {modelRows.map((row) => (
            <div className="usage-model-row" key={row.key}>
              <div className="usage-model-name">
                <VendorLogo name={(['deepseek', 'doubao', 'qwen', 'minimax', 'kimi'] as VendorLogoName[]).includes(row.provider as VendorLogoName)
                  ? row.provider as VendorLogoName : row.provider === 'glm' ? 'zhipu' : 'custom'} size={16} />
                <span>{row.legacy ? <em className="legacy-badge">旧</em> : null}{row.model}</span>
                {!row.legacy && <em className="provider-badge">{row.provider}</em>}
              </div>
              <div className="usage-model-meta">
                {row.m.calls} 次 · 输入 {row.m.promptTokens.toLocaleString()} · 输出 {row.m.completionTokens.toLocaleString()} · 缓存 {row.rate != null ? row.rate + '%' : '—'} · 费用 {row.cost != null ? fmtUSD(row.cost) : '未计价'}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="insight-actions">
        <button type="button" className="btn-ghost btn-sm" onClick={() => void onRefresh()}><RefreshIcon size={14} /> 刷新</button>
        <button type="button" className="btn-ghost btn-sm usage-clear" onClick={() => void onClear()}>清空统计</button>
      </div>
    </div>
  )
}

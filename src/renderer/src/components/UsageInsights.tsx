import { useEffect, useMemo, useRef, useState } from 'react'
import type { Session, UsageStats, DailyUsage, ModelUsageEntry } from '../../../shared/types'
import { cssVar, CHART_PALETTE } from './settings-utils'
import VendorLogo, { type VendorLogoName } from './VendorLogo'
import {
  SessionsIcon, TokensIcon, ClockIcon, CacheIcon, CallsIcon, MemoryIcon,
  HeatIcon, ChartIcon, SearchIcon, RefreshIcon, ModelIcon
} from './UsageInsightsIcons'
import * as echarts from 'echarts/core'
import { BarChart, LineChart, PieChart } from 'echarts/charts'
import { GridComponent, TooltipComponent, LegendComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { ECharts, EChartsCoreOption } from 'echarts/core'
echarts.use([BarChart, LineChart, PieChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer])

type Range = 'today' | '7d' | '30d'
type SortKey = 'recent' | 'tokens' | 'context'
const ALL = '__all__'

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
const fmtSec = (ms: number): string => (ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : Math.round(ms) + 'ms')

/** 把 byModel 的 key 拆成 { provider, model }；旧格式（纯模型名）provider 为空 */
function splitModelKey(key: string): { provider: string; model: string; legacy: boolean } {
  const i = key.indexOf('/')
  if (i <= 0) return { provider: '', model: key, legacy: true }
  return { provider: key.slice(0, i), model: key.slice(i + 1), legacy: false }
}

/** 服务商显示名 → 官方 logo 名（provider 存的是预设显示名，不是预设 id） */
function logoOf(provider: string): VendorLogoName {
  const p = provider.toLowerCase()
  if (p.includes('deepseek')) return 'deepseek'
  if (p.includes('豆包') || p.includes('火山') || p.includes('bytedance') || p.includes('volcengine')) return 'doubao'
  if (p.includes('通义') || p.includes('qwen') || p.includes('alibaba')) return 'qwen'
  if (p.includes('智谱') || p.includes('glm') || p.includes('zhipu') || p.includes('bigmodel')) return 'zhipu'
  if (p.includes('minimax') || p.includes('稀宇')) return 'minimax'
  if (p.includes('kimi') || p.includes('月之暗面') || p.includes('moonshot')) return 'kimi'
  return 'custom'
}

/** 汇总若干天的数据；modelKey=ALL 时取全量，否则只取该模型条目 */
function sumDays(days: Record<string, DailyUsage> | undefined, keys: string[], modelKey: string) {
  let calls = 0, prompt = 0, completion = 0, total = 0, hit = 0, miss = 0, durationMs = 0, timedCalls = 0
  for (const k of keys) {
    const d = days?.[k]
    if (!d) continue
    if (modelKey === ALL) {
      calls += d.calls; prompt += d.promptTokens; completion += d.completionTokens
      total += d.totalTokens; hit += d.cacheHitTokens; miss += d.cacheMissTokens
      for (const e of Object.values(d.byModel ?? {})) {
        durationMs += e.durationMs ?? 0; timedCalls += e.timedCalls ?? 0
      }
    } else {
      const e: ModelUsageEntry | undefined = d.byModel?.[modelKey]
      if (!e) continue
      calls += e.calls; prompt += e.promptTokens; completion += e.completionTokens
      total += e.promptTokens + e.completionTokens
      hit += e.cacheHitTokens; miss += e.cacheMissTokens
      durationMs += e.durationMs ?? 0; timedCalls += e.timedCalls ?? 0
    }
  }
  return { calls, prompt, completion, total, hit, miss, durationMs, timedCalls }
}

interface Props {
  usage: UsageStats
  theme: string
  /** 当前配置模型的复合 key：provider/model，用于默认筛选 */
  currentModelKey: string
  onRefresh: () => Promise<void>
  onClear: () => Promise<void>
}

export default function UsageInsights({ usage, theme, currentModelKey, onRefresh, onClear }: Props) {
  const [range, setRange] = useState<Range>('7d')
  const [dayFilter, setDayFilter] = useState<string | null>(null)
  const [sortKey, setSortKey] = useState<SortKey>('recent')
  const [query, setQuery] = useState('')
  const [sessions, setSessions] = useState<Session[]>([])
  const [selectedModel, setSelectedModel] = useState(currentModelKey || ALL)

  // 配置里切换了当前模型时，自动跟随（用户手动选过其它模型则仍允许覆盖）
  useEffect(() => { if (currentModelKey) setSelectedModel(currentModelKey) }, [currentModelKey])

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

  /** 可选模型：历史有记录的 + 当前配置模型（即使还没产生数据） */
  const modelOptions = useMemo(() => {
    const rows = Object.entries(usage.byModel ?? {}).map(([key, m]) => ({
      key, lastAt: m.lastAt ?? 0, current: key === currentModelKey
    }))
    if (currentModelKey && !rows.some((r) => r.key === currentModelKey)) {
      rows.push({ key: currentModelKey, lastAt: Date.now(), current: true })
    }
    rows.sort((a, b) => Number(b.current) - Number(a.current) || b.lastAt - a.lastAt)
    return rows
  }, [usage.byModel, currentModelKey])

  const sums = useMemo(() => sumDays(usage.daily, periodKeys, selectedModel), [usage.daily, periodKeys, selectedModel])
  const cacheRate = sums.hit + sums.miss > 0 ? Math.round((sums.hit / (sums.hit + sums.miss)) * 100) : null
  const avgMs = sums.timedCalls > 0 ? sums.durationMs / sums.timedCalls : null
  const selName = selectedModel === ALL ? '' : splitModelKey(selectedModel).model

  const selectedLabel = useMemo(() => {
    if (selectedModel === ALL) return '全部模型'
    const { provider, model } = splitModelKey(selectedModel)
    return (provider ? provider.split('（')[0] + ' · ' : '') + model
  }, [selectedModel])

  /** KPI：活跃会话 = 区间内更新且带 tokenUsage，命中当前筛选模型的会话 */
  const activeSessions = useMemo(() => {
    const set = new Set(periodKeys)
    return sessions.filter((s) => {
      if (!s.tokenUsage || !set.has(dayKey(s.updatedAt))) return false
      if (selectedModel === ALL) return true
      return Object.keys(s.tokenUsage.byModel ?? {}).includes(selName)
    }).length
  }, [sessions, periodKeys, selectedModel, selName])

  /** 会话卡片：按当前模型/日期/搜索/排序过滤 */
  const cardSessions = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = sessions.filter((s) => {
      if (!s.tokenUsage) return false
      if (dayFilter && dayKey(s.updatedAt) !== dayFilter) return false
      if (selectedModel !== ALL && !Object.keys(s.tokenUsage.byModel ?? {}).includes(selName)) return false
      if (q && !s.title.toLowerCase().includes(q)) return false
      return true
    })
    list.sort((a, b) => {
      if (sortKey === 'tokens') return (b.tokenUsage?.totalTokens ?? 0) - (a.tokenUsage?.totalTokens ?? 0)
      if (sortKey === 'context') return (b.tokenUsage?.lastPromptTokens ?? 0) - (a.tokenUsage?.lastPromptTokens ?? 0)
      return b.updatedAt - a.updatedAt
    })
    return list
  }, [sessions, dayFilter, query, sortKey, selectedModel, selName])

  const barRef = useRef<HTMLDivElement | null>(null)
  const pieRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!barRef.current || !pieRef.current) return
    const textColor = cssVar('--text-1', '#334155')
    const subColor = cssVar('--text-3', '#94a3b8')
    const lineColor = cssVar('--line-hi', '#e2e8f0')
    const accent = cssVar('--accent', '#5b8def')
    const axisStyle = { color: subColor, fontSize: 10.5 }
    const tip = { triggerOn: 'click' as const, renderMode: 'richText' as const, confine: true }
    const fmtAxis = (v: number): string => (v >= 1000000 ? (v / 1000000).toFixed(1) + 'M' : v >= 1000 ? (v / 1000).toFixed(0) + 'k' : String(v))

    const bar = echarts.init(barRef.current)
    const days = periodKeys.slice(-7)
    const tokens = days.map((k) => sumDays(usage.daily, [k], selectedModel).total)
    // 平均响应耗时（秒）：同一天该模型的累计耗时 / 计入耗时的调用数
    const latencies = days.map((k) => {
      const s = sumDays(usage.daily, [k], selectedModel)
      return s.timedCalls > 0 ? Number((s.durationMs / s.timedCalls / 1000).toFixed(2)) : 0
    })
    bar.setOption({
      grid: { left: 44, right: 46, top: 30, bottom: 26, containLabel: true },
      tooltip: { ...tip, trigger: 'axis', formatter: (ps: any) => {
        if (!ps?.length) return ''
        const i = ps[0].dataIndex
        return days[i] + String.fromCharCode(10) + 'Tokens ' + tokens[i].toLocaleString() + (latencies[i] > 0 ? String.fromCharCode(10) + '平均响应 ' + latencies[i].toFixed(2) + 's' : '')
      } },
      xAxis: { type: 'category', data: days.map((d) => d.slice(5)), axisLabel: axisStyle, axisLine: { lineStyle: { color: lineColor } } },
      yAxis: [
        { type: 'value', axisLabel: { ...axisStyle, formatter: fmtAxis }, splitLine: { lineStyle: { color: lineColor } } },
        { type: 'value', axisLabel: { ...axisStyle, formatter: (v: number) => v.toFixed(1) + 's' }, splitLine: { show: false } }
      ],
      series: [
        { name: 'Tokens', type: 'bar', data: tokens, barMaxWidth: 24, itemStyle: { color: accent, borderRadius: [4, 4, 0, 0] } },
        { name: '平均响应', type: 'line', yAxisIndex: 1, data: latencies, smooth: true, symbolSize: 5, connectNulls: false, lineStyle: { width: 2, color: CHART_PALETTE[2] }, itemStyle: { color: CHART_PALETTE[2] } }
      ]
    } as EChartsCoreOption)

    const pie = echarts.init(pieRef.current)
    // Token 构成：输入（未命中）/ 输出 / 缓存命中，跟随选中模型
    const miss = sums.prompt - sums.hit
    const parts = [
      { name: '输入', value: Math.max(0, miss) },
      { name: '输出', value: sums.completion },
      { name: '缓存命中', value: sums.hit }
    ].filter((p) => p.value > 0)
    pie.setOption({
      tooltip: { ...tip, trigger: 'item', formatter: (p: any) => p ? p.name + String.fromCharCode(10) + p.value.toLocaleString() + ' tokens（' + p.percent + '%）' : '' },
      legend: { bottom: 0, left: 'center', textStyle: { color: textColor, fontSize: 10.5 }, itemWidth: 12, itemHeight: 8, type: 'scroll' },
      color: CHART_PALETTE,
      series: [{
        type: 'pie', radius: ['38%', '66%'], center: ['50%', '43%'],
        itemStyle: { borderRadius: 5, borderColor: cssVar('--card', '#fff'), borderWidth: 2 },
        label: { show: false },
        emphasis: { label: { show: true, color: textColor, fontSize: 12, formatter: '{b}\n{d}%' } },
        data: parts
      }]
    } as EChartsCoreOption)

    const onResize = (): void => { bar.resize(); pie.resize() }
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      bar.dispose(); pie.dispose()
    }
  }, [usage.daily, sums, periodKeys, selectedModel, theme])

  /** 最近 8 周热力图：列=周（旧→新），行=周一到周日，跟随选中模型 */
  const heat = useMemo(() => {
    const weeks: Array<Array<{ key: string; value: number }>> = []
    for (let w = 7; w >= 0; w--) {
      const col: Array<{ key: string; value: number }> = []
      for (let dow = 0; dow < 7; dow++) {
        const d = new Date(today.getFullYear(), today.getMonth(), d0(today) - (w * 7) - (6 - dow))
        const key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
        col.push({ key, value: sumDays(usage.daily, [key], selectedModel).total })
      }
      weeks.push(col)
    }
    const max = Math.max(1, ...weeks.flat().map((c) => c.value))
    return { weeks, max }
  }, [usage.daily, today, selectedModel])

  /** 按模型明细：点击行即切换筛选 */
  const modelRows = useMemo(() => {
    return Object.entries(usage.byModel ?? {})
      .map(([key, m]) => {
        const { provider, model, legacy } = splitModelKey(key)
        const rate = m.cacheHitTokens + m.cacheMissTokens > 0
          ? Math.round((m.cacheHitTokens / (m.cacheHitTokens + m.cacheMissTokens)) * 100) : null
        const avg = (m.timedCalls ?? 0) > 0 ? (m.durationMs ?? 0) / (m.timedCalls ?? 0) : null
        return { key, provider, model, legacy, m, rate, avg }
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
          <p className="appearance-hint">本机模型的 Token 用量、响应耗时与缓存效率。数据仅保存在本地，按所选模型统计。</p>
        </div>
        <div className="insight-range" role="group" aria-label="时间范围">
          {([['today', '今天'], ['7d', '7 天'], ['30d', '30 天']] as Array<[Range, string]>).map(([id, label]) => (
            <button key={id} type="button" className={'insight-range-btn' + (range === id ? ' on' : '')} onClick={() => { setRange(id); setDayFilter(null) }}>{label}</button>
          ))}
        </div>
      </div>

      {/* 模型选择器：默认当前使用模型，可切换历史用过的模型 */}
      <div className="insight-model-bar">
        <span className="imb-label"><ModelIcon size={15} /> 统计模型</span>
        <div className="imb-select-wrap">
          <select className="imb-select" value={selectedModel} onChange={(e) => { setSelectedModel(e.target.value); setDayFilter(null) }} aria-label="选择统计模型">
            <option value={ALL}>全部模型（汇总）</option>
            {modelOptions.map((o) => {
              const { provider, model } = splitModelKey(o.key)
              return <option key={o.key} value={o.key}>{o.current ? '● 当前 · ' : ''}{(provider ? provider.split('（')[0] + ' · ' : '') + model}</option>
            })}
          </select>
        </div>
        {selectedModel !== ALL && (
          <span className="imb-logo"><VendorLogo name={logoOf(splitModelKey(selectedModel).provider)} size={16} /></span>
        )}
        <span className="imb-hint">{selectedLabel}</span>
      </div>

      <div className="insight-kpis">
        <div className="insight-kpi"><span className="ik-ic"><SessionsIcon /></span><span className="ik-label">活跃会话</span><span className="ik-num">{activeSessions}</span></div>
        <div className="insight-kpi"><span className="ik-ic"><TokensIcon /></span><span className="ik-label">Tokens</span><span className="ik-num">{fmtTok(sums.total)}</span></div>
        <div className="insight-kpi"><span className="ik-ic"><ClockIcon /></span><span className="ik-label">平均响应</span><span className="ik-num">{avgMs != null ? fmtSec(avgMs) : '—'}</span></div>
        <div className="insight-kpi"><span className="ik-ic"><CacheIcon /></span><span className="ik-label">缓存命中率</span><span className="ik-num">{cacheRate != null ? cacheRate + '%' : '—'}</span></div>
        <div className="insight-kpi"><span className="ik-ic"><CallsIcon /></span><span className="ik-label">模型请求</span><span className="ik-num">{sums.calls.toLocaleString()}</span></div>
        <div className="insight-kpi"><span className="ik-ic"><MemoryIcon /></span><span className="ik-label">记忆 Tokens</span><span className="ik-num">{fmtTok(usage.memoryTotalTokens ?? 0)}</span></div>
      </div>

      <div className="insight-charts">
        <div className="insight-card">
          <div className="insight-card-head"><span className="ich-ic"><ChartIcon /></span><span>用量趋势 · 近 7 天</span><span className="ich-sub">Tokens / 平均响应</span></div>
          <div ref={barRef} className="insight-chart-box" />
        </div>
        <div className="insight-card">
          <div className="insight-card-head"><span className="ich-ic"><TokensIcon /></span><span>Token 构成</span><span className="ich-sub">输入 / 输出 / 缓存</span></div>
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
              const logo: VendorLogoName = firstModel ? logoOf(splitModelKey(firstModel).provider) : 'custom'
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
        <div className="insight-card-head"><span className="ich-ic"><TokensIcon /></span><span>按模型</span><span className="ich-sub">{modelRows.length} 个模型 · 点击切换统计</span></div>
        <div className="usage-model-list">
          {modelRows.map((row) => (
            <button
              type="button"
              className={'usage-model-row' + (selectedModel === row.key ? ' on' : '')}
              key={row.key}
              onClick={() => { setSelectedModel(row.key); setDayFilter(null) }}
            >
              <div className="usage-model-name">
                <VendorLogo name={logoOf(row.provider)} size={16} />
                <span>{row.legacy ? <em className="legacy-badge">旧</em> : null}{row.model}</span>
                {!row.legacy && <em className="provider-badge">{row.provider}</em>}
              </div>
              <div className="usage-model-meta">
                {row.m.calls} 次 · 输入 {row.m.promptTokens.toLocaleString()} · 输出 {row.m.completionTokens.toLocaleString()} · 缓存 {row.rate != null ? row.rate + '%' : '—'} · 平均 {row.avg != null ? fmtSec(row.avg) : '—'}
              </div>
            </button>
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

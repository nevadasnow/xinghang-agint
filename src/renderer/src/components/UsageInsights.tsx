import { useEffect, useMemo, useRef, useState } from 'react'
import type { Session, UsageStats, DailyUsage, ModelUsageEntry } from '../../../shared/types'
import { cssVar, CHART_PALETTE } from './settings-utils'
import VendorLogo, { type VendorLogoName } from './VendorLogo'
import { AGENT_ROLES, getAgentRole, getEffectiveAgentAvatar, type AgentRoleId } from '../utils/agentRoles'
import {
  SessionsIcon, TokensIcon, ClockIcon, CacheIcon, CallsIcon, MemoryIcon,
  HeatIcon, ChartIcon, SearchIcon, RefreshIcon, ModelIcon, ChevronIcon
} from './UsageInsightsIcons'
import * as echarts from 'echarts/core'
import { BarChart, LineChart, PieChart } from 'echarts/charts'
import { GridComponent, TooltipComponent, LegendComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { ECharts, EChartsCoreOption } from 'echarts/core'
echarts.use([BarChart, LineChart, PieChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer])

type Range = 'today' | '7d' | '30d'
type TrendRange = '7d' | '30d' | '180d'
type SortKey = 'recent' | 'tokens' | 'context'
/** 统计范围：全部模型 / 自选若干模型（多选对比） */
type Scope = 'all' | 'picked'

const TREND_LABEL: Record<TrendRange, string> = { '7d': '近 7 天', '30d': '近一个月', '180d': '近半年' }
const TREND_DAYS: Record<TrendRange, number> = { '7d': 7, '30d': 30, '180d': 180 }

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

/** 模型 key → 简短显示名（用于对比图例） */
function shortModel(key: string): string {
  const { provider, model } = splitModelKey(key)
  return (provider ? provider.split('（')[0] + '·' : '') + model
}

/** 模型的纯模型名（会话 byModel 用纯名，不含 provider） */
const plainName = (key: string): string => splitModelKey(key).model

/** 汇总若干天；modelKeys=null 表示全部，否则只累加指定模型集合（支持多选对比） */
function sumDays(days: Record<string, DailyUsage> | undefined, keys: string[], modelKeys: string[] | null) {
  let calls = 0, prompt = 0, completion = 0, total = 0, hit = 0, miss = 0, durationMs = 0, timedCalls = 0
  for (const k of keys) {
    const d = days?.[k]
    if (!d) continue
    if (modelKeys === null) {
      calls += d.calls; prompt += d.promptTokens; completion += d.completionTokens
      total += d.totalTokens; hit += d.cacheHitTokens; miss += d.cacheMissTokens
      for (const e of Object.values(d.byModel ?? {})) {
        durationMs += e.durationMs ?? 0; timedCalls += e.timedCalls ?? 0
      }
    } else {
      for (const mk of modelKeys) {
        const e: ModelUsageEntry | undefined = d.byModel?.[mk]
        if (!e) continue
        calls += e.calls; prompt += e.promptTokens; completion += e.completionTokens
        total += e.promptTokens + e.completionTokens
        hit += e.cacheHitTokens; miss += e.cacheMissTokens
        durationMs += e.durationMs ?? 0; timedCalls += e.timedCalls ?? 0
      }
    }
  }
  return { calls, prompt, completion, total, hit, miss, durationMs, timedCalls }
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
  /** 默认全部模型；用户勾选模型后进入多选对比 */
  const [scope, setScope] = useState<Scope>('all')
  const [picked, setPicked] = useState<string[]>([])
  /** 上方模型列表收纳：仅自选对比时展开 */
  const [chipsOpen, setChipsOpen] = useState(false)
  /** 趋势图独立时间范围 */
  const [trendRange, setTrendRange] = useState<TrendRange>('7d')
  /** 环图口径：模型占比（对比） / Token 构成；默认用过的所有模型占比 */
  const [pieMode, setPieMode] = useState<'model' | 'compose'>('model')
  /** 环图独立选择集：空=用过的所有模型；右上角互动键展开勾选 */
  const [piePicked, setPiePicked] = useState<string[]>([])
  const [pieExpand, setPieExpand] = useState(false)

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
  /** 趋势图独立日期序列（不受顶部 range 影响） */
  const trendKeys = useMemo(
    () => Array.from({ length: TREND_DAYS[trendRange] }, (_, i) => shiftDay(today, -(TREND_DAYS[trendRange] - 1 - i))),
    [trendRange, today]
  )

  /** 用过的模型列表（有记录的）+ 上次使用时间倒序 —— 供 chip 选取 */
  const modelOptions = useMemo(() => {
    return Object.entries(usage.byModel ?? {})
      .map(([key, m]) => ({ key, lastAt: m.lastAt ?? 0 }))
      .sort((a, b) => b.lastAt - a.lastAt)
  }, [usage.byModel])

  const activeKeys = useMemo<string[] | null>(() => scope === 'all' ? null : picked, [scope, picked])
  const sums = useMemo(() => sumDays(usage.daily, periodKeys, activeKeys), [usage.daily, periodKeys, activeKeys])
  const cacheRate = sums.hit + sums.miss > 0 ? Math.round((sums.hit / (sums.hit + sums.miss)) * 100) : null
  const avgMs = sums.timedCalls > 0 ? sums.durationMs / sums.timedCalls : null

  /** 会话筛选用的纯模型名集合 */
  const activePlain = useMemo(() => activeKeys ? activeKeys.map(plainName) : [], [activeKeys])

  const scopeLabel = scope === 'all'
    ? `全部模型 · ${modelOptions.length} 个用过的模型汇总`
    : `自选对比 · ${picked.length} 个模型`

  const toggleModel = (key: string): void => {
    setPicked((prev) => {
      const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
      setScope(next.length ? 'picked' : 'all')
      return next
    })
  }

  const togglePieModel = (key: string): void => {
    setPiePicked((prev) => prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key])
  }

  /** KPI：活跃会话 = 区间内更新且带 tokenUsage，命中所选模型的会话 */
  const activeSessions = useMemo(() => {
    const set = new Set(periodKeys)
    return sessions.filter((s) => {
      if (!s.tokenUsage || !set.has(dayKey(s.updatedAt))) return false
      if (!activePlain.length) return true
      return Object.keys(s.tokenUsage.byModel ?? {}).some((m) => activePlain.includes(m))
    }).length
  }, [sessions, periodKeys, activePlain])

  /** 会话卡片：按模型/日期/搜索/排序过滤 */
  const cardSessions = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = sessions.filter((s) => {
      if (!s.tokenUsage) return false
      if (dayFilter && dayKey(s.updatedAt) !== dayFilter) return false
      if (activePlain.length && !Object.keys(s.tokenUsage.byModel ?? {}).some((m) => activePlain.includes(m))) return false
      if (q && !s.title.toLowerCase().includes(q)) return false
      return true
    })
    list.sort((a, b) => {
      if (sortKey === 'tokens') return (b.tokenUsage?.totalTokens ?? 0) - (a.tokenUsage?.totalTokens ?? 0)
      if (sortKey === 'context') return (b.tokenUsage?.lastPromptTokens ?? 0) - (a.tokenUsage?.lastPromptTokens ?? 0)
      return b.updatedAt - a.updatedAt
    })
    return list
  }, [sessions, dayFilter, query, sortKey, activePlain])

  /** 区间内按模型聚合（用于对比图例与环图） */
  const modelTotals = useMemo(() => {
    const map = new Map<string, number>()
    for (const k of periodKeys) {
      for (const [mk, e] of Object.entries(usage.daily?.[k]?.byModel ?? {})) {
        map.set(mk, (map.get(mk) ?? 0) + (e.promptTokens + e.completionTokens))
      }
    }
    return Array.from(map.entries())
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1])
  }, [usage.daily, periodKeys])

  /** 环图模型占比：默认全部用过的模型，可勾选自选对比（独立于全局 scope） */
  const pieRows = useMemo(
    () => piePicked.length ? modelTotals.filter(([k]) => piePicked.includes(k)) : modelTotals,
    [modelTotals, piePicked]
  )

  /** 对比图展示的模型：全量时取前 6 + 其他；自选时只展示所选 */
  const compareKeys = useMemo(() => {
    const rows = activeKeys ? modelTotals.filter(([k]) => activeKeys.includes(k)) : modelTotals
    if (rows.length <= 6) return rows.map(([k]) => k)
    const top = rows.slice(0, 6).map(([k]) => k)
    return [...top, '__other__']
  }, [activeKeys, modelTotals])

  const legendNames = useMemo(() => compareKeys.map((k) => k === '__other__' ? '其他' : shortModel(k)), [compareKeys])

  const barRef = useRef<HTMLDivElement | null>(null)
  const pieRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!barRef.current || !pieRef.current) return
    const textColor = cssVar('--text-1', '#334155')
    const subColor = cssVar('--text-3', '#94a3b8')
    const lineColor = cssVar('--line-hi', '#e2e8f0')
    const accent = cssVar('--accent', '#5b8def')
    const axisStyle = { color: subColor, fontSize: 10.5 }
    // 悬停即显示（原来是点击才弹）
    const tip = { triggerOn: 'mousemove' as const, renderMode: 'richText' as const, confine: true }
    const fmtAxis = (v: number): string => (v >= 1000000 ? (v / 1000000).toFixed(1) + 'M' : v >= 1000 ? (v / 1000).toFixed(0) + 'k' : String(v))

    // 趋势分桶：半年按 7 天一桶，其余按天
    const bucketSize = trendRange === '180d' ? 7 : 1
    const buckets: Array<{ label: string; title: string; keys: string[] }> = []
    for (let i = 0; i < trendKeys.length; i += bucketSize) {
      const keys = trendKeys.slice(i, i + bucketSize)
      buckets.push({ label: keys[0].slice(5), title: bucketSize > 1 ? `${keys[0]} ~ ${keys[keys.length - 1]}` : keys[0], keys })
    }

    const bar = echarts.init(barRef.current)
    /** 每桶按模型的 Token 明细（堆叠柱） */
    const perDay = buckets.map((b) => {
      const m: Record<string, number> = {}
      for (const dk of b.keys) {
        const d = usage.daily?.[dk]
        for (const [key, e] of Object.entries(d?.byModel ?? {})) {
          if (activeKeys && !activeKeys.includes(key)) continue
          m[key] = (m[key] ?? 0) + e.promptTokens + e.completionTokens
        }
      }
      return m
    })
    const dayTotals = perDay.map((m) => Object.values(m).reduce((a, b) => a + b, 0))
    const latencies = buckets.map((b) => {
      const s = sumDays(usage.daily, b.keys, activeKeys)
      return s.timedCalls > 0 ? Number((s.durationMs / s.timedCalls / 1000).toFixed(2)) : 0
    })
    const barSeries = compareKeys.map((key, idx) => ({
      name: key === '__other__' ? '其他' : shortModel(key),
      type: 'bar',
      stack: 'tokens',
      barMaxWidth: 30,
      emphasis: { focus: 'series' as const },
      itemStyle: { color: key === '__other__' ? subColor : CHART_PALETTE[idx % CHART_PALETTE.length] },
      data: perDay.map((m) => {
        if (key === '__other__') {
          let sum = 0
          for (const [k, v] of Object.entries(m)) if (!compareKeys.includes(k)) sum += v
          return sum
        }
        return m[key] ?? 0
      })
    }))
    bar.setOption({
      grid: { left: 44, right: 46, top: compareKeys.length > 1 ? 52 : 30, bottom: 26, containLabel: true },
      legend: compareKeys.length > 1
        ? { top: 2, left: 'center', textStyle: { color: subColor, fontSize: 10 }, itemWidth: 11, itemHeight: 7, type: 'scroll' }
        : undefined,
      tooltip: { ...tip, trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (ps: any) => {
        if (!ps?.length) return ''
        const i = ps[0].dataIndex
        const lines: string[] = [buckets[i].title]
        for (const p of ps) {
          if (p.seriesType === 'bar' && p.value > 0) lines.push(p.marker + ' ' + p.seriesName + ' ' + Number(p.value).toLocaleString() + ' tok')
        }
        lines.push('合计 ' + dayTotals[i].toLocaleString() + ' tokens')
        if (latencies[i] > 0) lines.push('平均响应 ' + latencies[i].toFixed(2) + 's')
        return lines.join(String.fromCharCode(10))
      } },
      xAxis: { type: 'category', data: buckets.map((b) => b.label), axisLabel: axisStyle, axisLine: { lineStyle: { color: lineColor } } },
      yAxis: [
        { type: 'value', axisLabel: { ...axisStyle, formatter: fmtAxis }, splitLine: { lineStyle: { color: lineColor } } },
        { type: 'value', axisLabel: { ...axisStyle, formatter: (v: number) => v.toFixed(1) + 's' }, splitLine: { show: false } }
      ],
      series: [
        ...barSeries,
        { name: '平均响应', type: 'line', yAxisIndex: 1, data: latencies, smooth: true, symbolSize: 5, connectNulls: false,
          lineStyle: { width: 2, color: accent }, itemStyle: { color: accent } }
      ]
    } as EChartsCoreOption)

    const pie = echarts.init(pieRef.current)
    let parts: Array<{ name: string; value: number }> = []
    if (pieMode === 'model') {
      // 模型占比：默认全部用过的模型；piePicked 非空时只看所选
      parts = pieRows.slice(0, 8).map(([k, v]) => ({ name: shortModel(k), value: v }))
    } else {
      const miss = sums.prompt - sums.hit
      parts = [
        { name: '输入', value: Math.max(0, miss) },
        { name: '输出', value: sums.completion },
        { name: '缓存命中', value: sums.hit }
      ].filter((p) => p.value > 0)
    }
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
  }, [usage.daily, sums, trendKeys, trendRange, activeKeys, compareKeys, pieRows, pieMode, theme])

  /** 最近 8 周热力图：列=周（旧→新），行=周一到周日，跟随所选模型 */
  const heat = useMemo(() => {
    const weeks: Array<Array<{ key: string; value: number }>> = []
    for (let w = 7; w >= 0; w--) {
      const col: Array<{ key: string; value: number }> = []
      for (let dow = 0; dow < 7; dow++) {
        const d = new Date(today.getFullYear(), today.getMonth(), d0(today) - (w * 7) - (6 - dow))
        const key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
        col.push({ key, value: sumDays(usage.daily, [key], activeKeys).total })
      }
      weeks.push(col)
    }
    // 月份引导：该周周四跨到新月份时标注
    const months = weeks.map((col, wi) => {
      const mid = col[3]?.key ?? col[0].key
      const month = mid.slice(5, 7)
      const prevMid = wi > 0 ? (weeks[wi - 1][3]?.key ?? weeks[wi - 1][0].key) : ''
      return prevMid.slice(5, 7) === month ? '' : `${Number(month)}月`
    })
    const max = Math.max(1, ...weeks.flat().map((c) => c.value))
    return { weeks, months, max }
  }, [usage.daily, today, activeKeys])

  /** 按模型明细：点击行加入/移出对比集合；占比固定以全部模型为分母，避免自选时失真 */
  const modelRows = useMemo(() => {
    const allTotal = Object.values(usage.byModel ?? {}).reduce((a, e) => a + e.promptTokens + e.completionTokens, 0)
    return Object.entries(usage.byModel ?? {})
      .map(([key, m]) => {
        const { provider, model, legacy } = splitModelKey(key)
        const rate = m.cacheHitTokens + m.cacheMissTokens > 0
          ? Math.round((m.cacheHitTokens / (m.cacheHitTokens + m.cacheMissTokens)) * 100) : null
        const avg = (m.timedCalls ?? 0) > 0 ? (m.durationMs ?? 0) / (m.timedCalls ?? 0) : null
        const share = allTotal > 0 ? Math.round(((m.promptTokens + m.completionTokens) / allTotal) * 100) : 0
        return { key, provider, model, legacy, m, rate, avg, share }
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
          <p className="appearance-hint">本机模型的 Token 用量、响应耗时与缓存效率。默认汇总全部模型，可勾选模型横向对比；数据仅保存在本地。</p>
        </div>
        <div className="insight-range" role="group" aria-label="时间范围">
          {([['today', '今天'], ['7d', '7 天'], ['30d', '30 天']] as Array<[Range, string]>).map(([id, label]) => (
            <button key={id} type="button" className={'insight-range-btn' + (range === id ? ' on' : '')} onClick={() => { setRange(id); setDayFilter(null) }}>{label}</button>
          ))}
        </div>
      </div>

      {/* 模型范围：默认全部；用过的模型收纳，选中"自选对比"后出现展开键 */}
      <div className="insight-model-bar">
        <span className="imb-label"><ModelIcon size={15} /> 模型范围</span>
        <div className="imb-scope" role="group" aria-label="统计范围">
          <button type="button" className={'insight-range-btn' + (scope === 'all' ? ' on' : '')} onClick={() => { setScope('all'); setPicked([]); setChipsOpen(false); setDayFilter(null) }}>全部模型</button>
          <button type="button" className={'insight-range-btn' + (scope === 'picked' ? ' on' : '')} onClick={() => { if (!picked.length && modelOptions.length) setPicked([modelOptions[0].key]); setScope('picked'); setChipsOpen(true); setDayFilter(null) }}>自选对比</button>
          {scope === 'picked' && (
            <button
              type="button"
              className={'imb-expand' + (chipsOpen ? ' on' : '')}
              onClick={() => setChipsOpen((v) => !v)}
              title={chipsOpen ? '收起模型列表' : '展开模型列表'}
              aria-label={chipsOpen ? '收起模型列表' : '展开模型列表'}
            >
              <ChevronIcon size={14} className={chipsOpen ? 'open' : ''} />
            </button>
          )}
        </div>
        <span className="imb-hint">{scopeLabel}</span>
      </div>
      {scope === 'picked' && chipsOpen && (
        <div className="imb-chips" role="group" aria-label="用过的模型">
          <span className="imb-chips-tip">用过的模型（点击加入/移出对比）：</span>
          {modelOptions.length === 0 && <span className="imb-none">暂无记录</span>}
          {modelOptions.map((o) => {
            const on = picked.includes(o.key)
            const { provider, model } = splitModelKey(o.key)
            return (
              <button
                key={o.key}
                type="button"
                className={'imb-chip' + (on ? ' on' : '')}
                title={`${provider ? provider + ' · ' : ''}${model}`}
                onClick={() => { toggleModel(o.key); setDayFilter(null) }}
              >
                <VendorLogo name={logoOf(provider)} size={13} />
                <span>{model}</span>
              </button>
            )
          })}
          <button type="button" className="imb-chip clear" onClick={() => { setPicked([]); setScope('all'); setChipsOpen(false) }}>清除对比</button>
        </div>
      )}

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
          <div className="insight-card-head">
            <span className="ich-ic"><ChartIcon /></span>
            <span>用量趋势 · {TREND_LABEL[trendRange]}</span>
            <span className="ich-tools">
              <span className="insight-range insight-range-sm" role="group" aria-label="趋势时间范围">
                {([['7d', '7天'], ['30d', '一个月'], ['180d', '半年']] as Array<[TrendRange, string]>).map(([id, label]) => (
                  <button key={id} type="button" className={'insight-range-btn' + (trendRange === id ? ' on' : '')} onClick={() => setTrendRange(id)}>{label}</button>
                ))}
              </span>
            </span>
          </div>
          <div ref={barRef} className="insight-chart-box" />
          {legendNames.length > 1 && <div className="insight-chart-legend">柱色对应模型：{legendNames.join(' · ')} ｜ 悬停查看明细</div>}
        </div>
        <div className="insight-card">
          <div className="insight-card-head">
            <span className="ich-ic"><TokensIcon /></span>
            <span>{pieMode === 'model' ? '模型 Token 占比' : 'Token 构成'}</span>
            <span className="ich-tools">
              <button
                type="button"
                className={'ich-tool-btn' + (pieExpand ? ' on' : '')}
                onClick={() => setPieExpand((v) => !v)}
                title={pieExpand ? '收起模型选择' : '选择对比模型'}
                aria-label={pieExpand ? '收起模型选择' : '选择对比模型'}
              >
                <ModelIcon size={12} />
                <ChevronIcon size={12} className={pieExpand ? 'open' : ''} />
              </button>
              <span className="insight-pie-toggle" role="group" aria-label="占比口径">
                <button type="button" className={'insight-range-btn' + (pieMode === 'model' ? ' on' : '')} onClick={() => setPieMode('model')}>按模型</button>
                <button type="button" className={'insight-range-btn' + (pieMode === 'compose' ? ' on' : '')} onClick={() => setPieMode('compose')}>按构成</button>
              </span>
            </span>
          </div>
          {pieMode === 'model' && pieExpand && (
            <div className="pie-pick-panel" role="group" aria-label="占比对比模型">
              <span className="pie-pick-tip">{piePicked.length ? `已选 ${piePicked.length} 个模型对比` : '全部用过的模型（点击勾选对比）：'}</span>
              {modelOptions.map((o) => {
                const on = piePicked.includes(o.key)
                const { provider, model } = splitModelKey(o.key)
                return (
                  <button
                    key={o.key}
                    type="button"
                    className={'imb-chip' + (on ? ' on' : '')}
                    title={`${provider ? provider + ' · ' : ''}${model}`}
                    onClick={() => togglePieModel(o.key)}
                  >
                    <VendorLogo name={logoOf(provider)} size={13} />
                    <span>{model}</span>
                  </button>
                )
              })}
              {piePicked.length > 0 && (
                <button type="button" className="imb-chip clear" onClick={() => setPiePicked([])}>显示全部</button>
              )}
            </div>
          )}
          <div ref={pieRef} className="insight-chart-box" />
        </div>
      </div>

      <div className="insight-card insight-heat-card">
        <div className="insight-card-head"><span className="ich-ic"><HeatIcon /></span><span>活动热力图 · 近 8 周</span>
          {selectedDayLabel && <button type="button" className="insight-chip on" onClick={() => setDayFilter(null)}>{selectedDayLabel} ✕</button>}
        </div>
        <div className="heat-wrap">
          <div className="heat-cal">
            <div className="heat-months">
              <span className="heat-cal-corner" />
              {heat.months.map((label, i) => <span key={i}>{label}</span>)}
            </div>
            <div className="heat-main">
              <div className="heat-days"><span>一</span><span /><span>三</span><span /><span>五</span><span /><span>日</span></div>
              <div className="heat-grid">
                {heat.weeks.map((col, wi) => (
                  <div className="heat-col" key={wi}>
                    {col.map((cell) => {
                      const level = cell.value <= 0 ? 0 : cell.value / heat.max < 0.25 ? 1 : cell.value / heat.max < 0.5 ? 2 : cell.value / heat.max < 0.75 ? 3 : 4
                      const [, mm, dd] = cell.key.split('-')
                      return (
                        <button
                          key={cell.key}
                          type="button"
                          className={'heat-cell lv' + level + (dayFilter === cell.key ? ' on' : '')}
                          title={`${cell.key}（${Number(mm)}月${Number(dd)}日） · ${cell.value.toLocaleString()} tokens`}
                          aria-label={`${cell.key} ${cell.value} tokens`}
                          onClick={() => setDayFilter(dayFilter === cell.key ? null : cell.key)}
                        />
                      )
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>
          <div className="heat-foot">
            <span className="heat-note">每格 = 1 天，颜色越深 Token 越多；点击某天筛选会话</span>
            <div className="heat-legend"><span>少</span>{[0, 1, 2, 3, 4].map((lv) => <i key={lv} className={'heat-cell lv' + lv} />)}<span>多</span></div>
          </div>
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
              // 与首页最近对话一致：会话存档角色优先，缺失则兜底当前角色
              const ar: AgentRoleId = s.agentRole && AGENT_ROLES[s.agentRole as AgentRoleId] ? s.agentRole as AgentRoleId : getAgentRole().id
              const agentName = AGENT_ROLES[ar].name
              return (
                <div className="session-card" key={s.id}>
                  <div className="sc-head">
                    <span className="sc-agent">
                      <img className="sc-agent-avatar" src={getEffectiveAgentAvatar(ar)} alt={agentName} title={`和${agentName}的对话`} draggable={false} />
                      <span className="sc-logo" title={splitModelKey(firstModel).model || '未知模型'}><VendorLogo name={logo} size={13} /></span>
                    </span>
                    <span className="sc-copy">
                      <span className="sc-title" title={s.title}>{s.title}</span>
                      <span className="sc-agent-name">和{agentName}的对话</span>
                    </span>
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
        <div className="insight-card-head"><span className="ich-ic"><TokensIcon /></span><span>按模型</span><span className="ich-sub">{modelRows.length} 个模型 · 点击加入/移出对比</span></div>
        <div className="usage-model-list">
          {modelRows.map((row) => {
            const on = scope === 'picked' && picked.includes(row.key)
            return (
              <button
                type="button"
                className={'usage-model-row' + (on ? ' on' : '')}
                key={row.key}
                onClick={() => { toggleModel(row.key); setDayFilter(null) }}
              >
                <div className="usage-model-name">
                  <VendorLogo name={logoOf(row.provider)} size={16} />
                  <span>{row.legacy ? <em className="legacy-badge">旧</em> : null}{row.model}</span>
                  {!row.legacy && <em className="provider-badge">{row.provider}</em>}
                  <em className="um-share">{row.share}%</em>
                </div>
                <div className="usage-model-meta">
                  {row.m.calls} 次 · 输入 {row.m.promptTokens.toLocaleString()} · 输出 {row.m.completionTokens.toLocaleString()} · 缓存 {row.rate != null ? row.rate + '%' : '—'} · 平均 {row.avg != null ? fmtSec(row.avg) : '—'}
                </div>
                <div className="um-bar"><i style={{ width: Math.min(100, row.share) + '%' }} /></div>
              </button>
            )
          })}
        </div>
      </div>

      <div className="insight-actions">
        <button type="button" className="btn-ghost btn-sm" onClick={() => void onRefresh()}><RefreshIcon size={14} /> 刷新</button>
        <button type="button" className="btn-ghost btn-sm usage-clear" onClick={() => void onClear()}>清空统计</button>
      </div>
    </div>
  )
}

import { useEffect, useMemo, useRef, useState } from 'react'
import type { ConfigInfo, ImportantDate, LlmConfig, ModelProfile, Reminder, UsageStats, DailyUsage } from '../../../shared/types'
// ECharts 按需引入：只打包用量页用到的 line/bar/pie + 基础组件（体积从全量 ~1.2MB 降到几百 KB）
import * as echarts from 'echarts/core'
import { BarChart, LineChart, PieChart } from 'echarts/charts'
import { GridComponent, TooltipComponent, LegendComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { ECharts, EChartsCoreOption } from 'echarts/core'
echarts.use([BarChart, LineChart, PieChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer])
import { VENDOR_PRESETS } from '../../../main/vendors'
import ToolSettingsModal from './ToolSettingsModal'
import SettingsNavIcon from './SettingsNavIcon'
import {
  EyeIcon, EyeOffIcon, EditIcon, PlugIcon, RefreshIcon, CheckIcon,
  AlertIcon, StarIcon, SlidersIcon, ChevronIcon, TrashIcon, DocIcon
} from './ModelSettingsIcons'
import VendorLogo, { type VendorLogoName } from './VendorLogo'
import BackupSettingsTab from './BackupSettingsTab'
import AvatarCropModal from './AvatarCropModal'
import AssetPickerModal from './AssetPickerModal'
import VoiceSettingsTab, { type VoiceSettingsTabHandle } from './VoiceSettingsTab'
import {
  DEFAULT_USER_NAME,
  getChatAgentSize,
  getChatFontSize,
  getChatSpacing,
  getChatUserSize,
  getTheme,
  getUserProfile,
  setChatAgentSize,
  setChatFontSize,
  setChatSpacing,
  setChatUserSize,
  setTheme,
  setUserProfile,
  getAppBgConfig,
  getSplashConfig,
  setAppBgConfig,
  resetAppBgConfig,
  setSplashConfig,
  type ThemeMode
} from '../utils/uiPrefs'
import { parseWhen } from '../utils/parseWhen'
import { getAgentRole, getEffectiveAgentAvatar } from '../utils/agentRoles'

interface Props {
  open: boolean
  current: ConfigInfo | null
  onClose: () => void
  onSaved: (info: ConfigInfo) => void
}

import {
  uid, emptyDaily, dayKeys, weekLabelOf, weekRangeOf, weekKeyOf, monthKeyOf,
  mergeEntry, aggregatePeriods, cumulativeSeries, trendSeries, modelShare,
  cssVar, CHART_PALETTE, sameCredential, THEME_OPTIONS,
  type SettingsTab
} from './settings-utils'

export default function SettingsModal({ open, current, onClose, onSaved }: Props) {
  const [tab, setTab] = useState<SettingsTab>('model')
  /** 只在每次「打开」弹窗瞬间切到模型设置；保存/配置刷新（current 变化）不再回跳 tab */
  const openedOnce = useRef(false)
  const voiceRef = useRef<VoiceSettingsTabHandle>(null)

  // ---------- Token 用量统计（仅本地） ----------
  const [usage, setUsage] = useState<UsageStats | null>(null)
  useEffect(() => {
    if (!open) return
    let alive = true
    void window.shorekeeper.getUsage().then((u) => {
      if (alive) setUsage(u)
    })
    return () => {
      alive = false
    }
  }, [open])
  async function refreshUsage(): Promise<void> {
    setUsage(await window.shorekeeper.getUsage())
  }

  // ---------- 用量可视化 ----------
  const [periodMode, setPeriodMode] = useState<'daily' | 'weekly' | 'monthly' | 'total'>('daily')
  const [trendDays, setTrendDays] = useState<30 | 7 | 90>(30)
  const periodElRef = useRef<HTMLDivElement | null>(null)
  const trendElRef = useRef<HTMLDivElement | null>(null)
  const shareElRef = useRef<HTMLDivElement | null>(null)
  const periodChartRef = useRef<ECharts | null>(null)
  const trendChartRef = useRef<ECharts | null>(null)
  const shareChartRef = useRef<ECharts | null>(null)
  async function clearUsage(): Promise<void> {
    setUsage(await window.shorekeeper.resetUsage())
    setMsg('已清空本机 Token 用量统计')
  }



  // ---------- 用户信息 ----------
  const [userName, setUserName] = useState(() => getUserProfile().name)
  const [userBio, setUserBio] = useState(() => getUserProfile().bio)
  const [userAvatar, setUserAvatar] = useState(() => getUserProfile().avatar)
  /** C1：关于用户的事实，逐条注入 prompt */
  const [userFacts, setUserFacts] = useState<string[]>(() => getUserProfile().facts)
  /** C4：重要日期（生日/纪念日/截止日） */
  const [userDates, setUserDates] = useState<ImportantDate[]>(() => getUserProfile().dates)
  /** 关掉后画像不进 prompt（省 token） */
  const [profileEnabled, setProfileEnabled] = useState(() => getUserProfile().profileEnabled)
  /* ---------- 常规设置：关闭行为 + 开机自启 ---------- */
  const [closeBehavior, setCloseBehavior] = useState<'ask' | 'tray' | 'quit'>(() => current?.closeBehavior ?? 'ask')
  const [skipCloseConfirm, setSkipCloseConfirm] = useState(() => Boolean(current?.skipCloseConfirm))
  const [confirmDangerous, setConfirmDangerous] = useState(() => current?.confirmDangerousTools !== false)
  const [trayEnabled, setTrayEnabled] = useState(() => current?.trayEnabled !== false)
  const [autoLaunch, setAutoLaunch] = useState(() => Boolean(current?.autoLaunch))
  const [scEnabled, setScEnabled] = useState(() => current?.globalShortcutEnabled !== false)
  const [scAccel, setScAccel] = useState(() => current?.globalShortcut ?? 'CommandOrControl+Shift+S')
  /** 全局快捷键是否真的注册上了（被别的程序占用时会失败，需要如实告知） */
  const [scRegistered, setScRegistered] = useState<boolean | null>(null)
  /* ---------- P1 记忆自动积累 ---------- */
  const [memoryAuto, setMemoryAuto] = useState(() => current?.memoryAutoEnabled !== false)
  const [memoryInterval, setMemoryInterval] = useState(() => current?.memoryJudgeInterval === 12 || current?.memoryJudgeInterval === 24 ? current.memoryJudgeInterval : 6)
  const [memoryBaseURL, setMemoryBaseURL] = useState(() => current?.memoryBaseURL ?? '')
  const [memoryModel, setMemoryModel] = useState(() => current?.memoryModel ?? '')
  /** 独立记忆模型 apiKey：不回显掩码；输入新 Key 才保存 */
  const [memoryApiKeyDraft, setMemoryApiKeyDraft] = useState('')
  const [memoryKeySet, setMemoryKeySet] = useState(() => Boolean(current?.memoryApiKey))
  const [memoryMsg, setMemoryMsg] = useState('')
  /* ---------- E5 定时提醒 ---------- */
  const [reminders, setReminders] = useState<Reminder[]>([])
  const [remText, setRemText] = useState('')
  const [remTime, setRemTime] = useState('09:00')
  const [remRepeat, setRemRepeat] = useState<'once' | 'daily'>('once')
  const [remMsg, setRemMsg] = useState('')
  const userFileRef = useRef<HTMLInputElement | null>(null)
  const [userCropOpen, setUserCropOpen] = useState(false)
  const [userCropImage, setUserCropImage] = useState<string | null>(null)
  /** 选择图片 → 打开裁剪界面（与 Agent 头像同款：缩放移动圆框选择） */
  function onUserAvatarFile(e: React.ChangeEvent<HTMLInputElement>): void {
    const f = e.target.files?.[0]
    if (!f) return
    const reader = new FileReader()
    reader.onload = () => {
      setUserCropImage(String(reader.result ?? ''))
      setUserCropOpen(true)
      if (userFileRef.current) userFileRef.current.value = ''
    }
    reader.readAsDataURL(f)
  }
  /** 裁剪确认：以圆内区域作为用户头像 */
  function onUserCropConfirm(dataUrl: string): void {
    setUserAvatar(dataUrl)
    setUserCropOpen(false)
    setUserCropImage(null)
  }
  function saveUserProfile(): void {
    const next = {
      name: userName.trim() || DEFAULT_USER_NAME,
      bio: userBio.trim(),
      avatar: userAvatar,
      // C1/C4：这些字段参与对话注入，与原 name/bio/avatar 存在同一份 localStorage 里，
      // 保证「从设置改」和「从对话页读」永远是同一份画像
      facts: userFacts.map((f) => f.trim()).filter(Boolean),
      dates: userDates.filter((d) => d.label.trim() && /^\d{1,4}-\d{1,2}(-\d{1,2})?$/.test(d.date.trim())),
      profileEnabled: profileEnabled
    }
    setUserProfile(next)
    setMsg('用户信息已保存到本机')
    window.dispatchEvent(new CustomEvent('sk:user-profile-changed'))
  }


  // E5：打开设置时拉取提醒列表（提醒不多，直接全量）
  useEffect(() => {
    if (!open) return
    void window.shorekeeper.remindersList().then(setReminders)
  }, [open])

  /** E5 新建提醒。把 "HH:MM" 与「今天/明天」合成为时间戳 */
  async function addReminder(): Promise<void> {
    const text = remText.trim()
    if (!text) {
      setRemMsg('先写点提醒内容')
      return
    }
    // 自然语言解析（纯本地）。解析不出来就明确报错，不猜时间——
    // 提醒响错时间比不响更让人失去信任。
    const parsed = parseWhen(remTime)
    if (!parsed) {
      setRemMsg('没理解这个时间。可以写 09:30、今晚8点、明早9点、3天后、下周一')
      return
    }
    const d = new Date(parsed.at)
    const next = await window.shorekeeper.remindersSave({
      text,
      at: d.getTime(),
      repeat: remRepeat,
      enabled: true
    })
    setReminders(next)
    setRemText('')
    setRemMsg(remRepeat === 'daily' ? `已设为每天 ${remTime}` : `已设为 ${parsed.label}`)
  }

  /** E5 删除提醒 */
  async function removeReminder(id: string): Promise<void> {
    setReminders(await window.shorekeeper.remindersDelete(id))
  }

  /** E5 启用/停用 */
  async function toggleReminderItem(id: string, enabled: boolean): Promise<void> {
    setReminders(await window.shorekeeper.remindersToggle(id, enabled))
  }

  /** 常规设置：关闭按钮行为 */
  async function saveCloseBehavior(v: 'ask' | 'tray' | 'quit'): Promise<void> {
    if (v === closeBehavior) return
    setCloseBehavior(v)
    const next = await window.shorekeeper.prefsCloseBehavior(v)
    onSaved?.(next)
    setMsg(
      v === 'ask' ? '已设为：关闭时每次询问'
        : v === 'tray' ? '已设为：关闭时最小化到托盘'
        : '已设为：关闭时直接退出'
    )
  }

  /** 常规设置：不再显示关闭确认 */
  async function saveSkipConfirm(v: boolean): Promise<void> {
    setSkipCloseConfirm(v)
    const next = await window.shorekeeper.prefsSkipCloseConfirm(v)
    onSaved?.(next)
    setMsg(v ? '已开启：关闭时不再弹窗确认' : '已关闭：关闭时按所选行为询问')
  }
  async function saveConfirmDangerous(v: boolean): Promise<void> {
    setConfirmDangerous(v)
    const next = await window.shorekeeper.prefsConfirmDangerous(v)
    onSaved?.(next)
    setMsg(v ? '已开启：高危操作前会请求你确认' : '已关闭：高危操作不再逐次询问')
  }

  /** F4：托盘常驻开关 */
  async function toggleTray(v: boolean): Promise<void> {
    setTrayEnabled(v)
    const next = await window.shorekeeper.prefsTray(v)
    onSaved?.(next)
    setMsg(v ? '已开启：关闭窗口会最小化到托盘' : '已关闭：关闭窗口将直接退出')
  }

  /** F8：开机自启开关 */
  async function toggleAutoLaunch(v: boolean): Promise<void> {
    setAutoLaunch(v)
    const next = await window.shorekeeper.prefsAutoLaunch(v)
    onSaved?.(next)
    setMsg(v ? '已设置开机自启' : '已取消开机自启')
  }

  /* ---------- P1 记忆自动积累 ---------- */

  /** 记忆自动积累总开关（即时保存） */
  async function saveMemoryAuto(v: boolean): Promise<void> {
    setMemoryAuto(v)
    const next = await window.shorekeeper.saveConfig({ memoryAutoEnabled: v })
    onSaved?.(next)
    setMemoryMsg(v ? '记忆自动积累已开启' : '记忆自动积累已关闭（手动记忆不受影响）')
  }

  /** 提取频率（即时保存） */
  async function saveMemoryInterval(v: 6 | 12 | 24): Promise<void> {
    setMemoryInterval(v)
    const next = await window.shorekeeper.saveConfig({ memoryJudgeInterval: v })
    onSaved?.(next)
    setMemoryMsg(`提取频率：每 ${v} 轮提取一次`)
  }

  /** 独立记忆模型：接口地址 / 模型名（blur 即时保存） */
  async function saveMemoryBaseURL(v: string): Promise<void> {
    const clean = v.trim()
    setMemoryBaseURL(clean)
    const next = await window.shorekeeper.saveConfig({ memoryBaseURL: clean })
    onSaved?.(next)
  }

  async function saveMemoryModel(v: string): Promise<void> {
    const clean = v.trim()
    setMemoryModel(clean)
    const next = await window.shorekeeper.saveConfig({ memoryModel: clean })
    onSaved?.(next)
  }

  /** 独立记忆模型 apiKey：只在输入了新 Key 时保存（不回显掩码） */
  async function saveMemoryApiKey(): Promise<void> {
    const key = memoryApiKeyDraft.trim()
    if (!key) {
      setMemoryMsg('记忆模型 API Key：输入新 Key 才会保存（当前保持原样）')
      return
    }
    const next = await window.shorekeeper.saveConfig({ memoryApiKey: key })
    onSaved?.(next)
    setMemoryKeySet(true)
    setMemoryApiKeyDraft('')
    setMemoryMsg('记忆模型 API Key 已保存')
  }

  /** 清空自动记忆（二次确认） */
  async function clearAutoMemory(): Promise<void> {
    const ok = window.confirm('确定清空全部自动记忆吗？\n将删除自动积累的画像、近况、全部记忆片段与冲突/回顾日志。\n手动记忆不受影响，此操作不可撤销。')
    if (!ok) return
    const r = await window.shorekeeper.memoryClearAuto()
    if (r.ok) setMemoryMsg(`已清空自动记忆（${r.cleared} 条片段）`)
    else setMemoryMsg('清空失败，请重试')
  }

  /** F5：全局快捷键开关 + 组合键 */
  async function applyShortcut(enabled: boolean, accel: string): Promise<void> {
    const next = await window.shorekeeper.prefsShortcut({ enabled, accelerator: accel })
    onSaved?.(next)
    const st = await window.shorekeeper.prefsShortcutStatus()
    setScRegistered(st.registered)
    if (enabled && !st.registered) setMsg(`快捷键 ${accel} 注册失败（可能被其它程序占用）`)
    else setMsg(enabled ? `全局快捷键已启用：${accel}` : '全局快捷键已关闭')
  }

  const [presetId, setPresetId] = useState('custom')
  const [name, setName] = useState('')
  const [baseURL, setBaseURL] = useState('')
  const [apiKey, setApiKey] = useState('')
  /** API Key 输入时明文可见；连接成功后锁定隐藏（不再可见） */
  const [keyLocked, setKeyLocked] = useState(false)
  const [showKey, setShowKey] = useState(true)
  /** 连接成功后 Key 以全 * 显示（值保留，二次连接/换模型无需重输） */
  const [maskedKey, setMaskedKey] = useState(false)
  const [model, setModel] = useState('')
  const [profiles, setProfiles] = useState<ModelProfile[]>([])
  const [defaultProfileId, setDefaultProfileId] = useState('')
  const [timeoutSec, setTimeoutSec] = useState(120)
  const [maxRetries, setMaxRetries] = useState(3)
  const [maxToolRounds, setMaxToolRounds] = useState(6)
  const [ctxTokens, setCtxTokens] = useState(131072)
  const [maxTokens, setMaxTokens] = useState(4096)
  const [temperature, setTemperature] = useState(0.7)

  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [toolOpen, setToolOpen] = useState(false)
  const [modelOptions, setModelOptions] = useState<string[]>([])
  const [fetching, setFetching] = useState(false)
  const [fetchState, setFetchState] = useState<{ ok: boolean; text: string } | null>(null)
  /** 模型列表本地搜索过滤（只影响下拉呈现，不改已保存配置） */
  const [modelFilter, setModelFilter] = useState('')

  /** 高级参数一键恢复推荐值（保存后生效） */
  function resetAdvanced(): void {
    setTimeoutSec(120)
    setMaxRetries(3)
    setMaxToolRounds(6)
    setCtxTokens(131072)
    setMaxTokens(4096)
    setTemperature(0.7)
    setMsg('高级参数已恢复推荐值，点击保存后生效')
  }

  // ---------- 外观 ----------
  const [theme, setThemeMode] = useState<ThemeMode>('sky')
  // 开屏动画 + 自定义界面背景（外观，即时保存）
  const [splashEnabled, setSplashEnabled] = useState(false)
  const [splashVideo, setSplashVideo] = useState('')
  const [splashSound, setSplashSound] = useState(false)
  const [splashPicker, setSplashPicker] = useState(false)
  const [bgEnabled, setBgEnabled] = useState(false)
  const [bgType, setBgType] = useState<'image' | 'video'>('image')
  const [bgSource, setBgSource] = useState('')
  const [bgOpacity, setBgOpacity] = useState(100)
  const [bgVeil, setBgVeil] = useState(30)
  const [bgBlur, setBgBlur] = useState(0)
  const [bgVeilColor, setBgVeilColor] = useState('#000000')
  const [bgFit, setBgFit] = useState<'cover' | 'contain' | 'stretch'>('cover')
  const [bgPicker, setBgPicker] = useState(false)
  useEffect(() => {
    if (!open || tab !== 'usage' || !usage || usage.totalCalls === 0) return
    const textColor = cssVar('--text-1', '#334155')
    const subColor = cssVar('--text-3', '#94a3b8')
    const lineColor = cssVar('--line-hi', '#e2e8f0')
    const axisStyle = { color: subColor, fontSize: 10.5 }
    const tip = { triggerOn: 'click' as const, renderMode: 'richText' as const, confine: true }
    const baseGrid = { left: 46, right: 18, top: 34, bottom: 30, containLabel: true }

    const rebuild = (): void => {
      // ---- 1) 周期统计（每日/每周/每月柱状，累计折线） ----
      if (periodElRef.current) {
        periodChartRef.current?.dispose()
        const chart = echarts.init(periodElRef.current)
        periodChartRef.current = chart
        if (periodMode === 'total') {
          const cum = cumulativeSeries(usage.daily)
          chart.setOption({
            grid: baseGrid,
            tooltip: { ...tip, trigger: 'axis', formatter: function (ps: any) {
              if (!ps || !ps.length) return ''
              return ps[0].axisValue + String.fromCharCode(10) + '累计 ' + ps[0].value.toLocaleString() + ' tokens'
            } },
            xAxis: { type: 'category', data: cum.map((c) => c.label), axisLabel: axisStyle, axisLine: { lineStyle: { color: lineColor } } },
            yAxis: { type: 'value', axisLabel: { ...axisStyle, formatter: (v: number) => (v >= 1000000 ? (v / 1000000).toFixed(1) + 'M' : v >= 1000 ? (v / 1000).toFixed(0) + 'k' : String(v)) }, splitLine: { lineStyle: { color: lineColor } } },
            series: [{ type: 'line', name: '累计', data: cum.map((c) => c.total), smooth: true, symbolSize: 5, lineStyle: { width: 2 }, itemStyle: { color: cssVar('--accent', '#5b8def') }, areaStyle: { opacity: 0.12 } }]
          } as EChartsCoreOption)
        } else {
          const items = aggregatePeriods(usage.daily, periodMode)
          chart.setOption({
            grid: baseGrid,
            tooltip: { ...tip, trigger: 'axis', formatter: function (ps: any) {
              if (!ps || !ps.length) return ''
              const i = items[ps[0].dataIndex]
              if (!i) return ''
              const u = i.usage
              const hit = u.cacheHitTokens + u.cacheMissTokens
              const labelHead = periodMode === 'weekly' ? weekRangeOf(i.key) + String.fromCharCode(10) + i.label : i.label
              return labelHead + String.fromCharCode(10) +
                '调用 ' + u.calls + ' 次' + String.fromCharCode(10) +
                '输入 ' + u.promptTokens.toLocaleString() + ' · 输出 ' + u.completionTokens.toLocaleString() + String.fromCharCode(10) +
                '总计 ' + u.totalTokens.toLocaleString() + ' tokens' + (hit > 0 ? String.fromCharCode(10) + '缓存命中 ' + Math.round((u.cacheHitTokens / hit) * 100) + '%' : '')
            } },
            xAxis: { type: 'category', data: items.map((i) => i.label), axisLabel: { ...axisStyle, interval: Math.max(0, Math.floor(items.length / 12)) }, axisLine: { lineStyle: { color: lineColor } } },
            yAxis: { type: 'value', axisLabel: { ...axisStyle, formatter: (v: number) => (v >= 1000000 ? (v / 1000000).toFixed(1) + 'M' : v >= 1000 ? (v / 1000).toFixed(0) + 'k' : String(v)) }, splitLine: { lineStyle: { color: lineColor } } },
            series: [{ type: 'bar', name: 'tokens', data: items.map((i) => i.usage.totalTokens), barMaxWidth: 26, itemStyle: { color: cssVar('--accent', '#5b8def'), borderRadius: [4, 4, 0, 0] } }]
          } as EChartsCoreOption)
        }
      }

      // ---- 2) 趋势（近 7/30/90 天，每模型一条线） ----
      if (trendElRef.current) {
        trendChartRef.current?.dispose()
        const chart = echarts.init(trendElRef.current)
        trendChartRef.current = chart
        const tr = trendSeries(usage.daily, trendDays)
        const seriesData = tr.models.map((m, idx) => ({
          name: m,
          type: 'line' as const,
          data: tr.series[m],
          smooth: true,
          symbolSize: 3,
          lineStyle: { width: 1.8 },
          itemStyle: { color: CHART_PALETTE[idx % CHART_PALETTE.length] }
        }))
        chart.setOption({
          grid: baseGrid,
          legend: { top: 0, left: 0, textStyle: { color: textColor, fontSize: 10.5 }, itemWidth: 14, itemHeight: 8, type: 'scroll' },
          tooltip: { ...tip, trigger: 'axis', formatter: function (ps: any) {
            if (!ps || !ps.length) return ''
            let out = ps[0].axisValue
            for (const item of ps) out += String.fromCharCode(10) + item.marker + item.seriesName + '：' + item.value.toLocaleString() + ' tokens'
            return out
          } },
          xAxis: { type: 'category', data: tr.dates.map((d) => d.slice(5)), axisLabel: { ...axisStyle, interval: Math.max(0, Math.floor(tr.dates.length / 10)) }, axisLine: { lineStyle: { color: lineColor } } },
          yAxis: { type: 'value', axisLabel: { ...axisStyle, formatter: (v: number) => (v >= 1000000 ? (v / 1000000).toFixed(1) + 'M' : v >= 1000 ? (v / 1000).toFixed(0) + 'k' : String(v)) }, splitLine: { lineStyle: { color: lineColor } } },
          series: seriesData
        } as EChartsCoreOption)
      }

      // ---- 3) 模型占比环形图 ----
      if (shareElRef.current) {
        shareChartRef.current?.dispose()
        const chart = echarts.init(shareElRef.current)
        shareChartRef.current = chart
        const share = modelShare(usage.daily)
        const total = share.reduce((a, b) => a + b.value, 0)
        chart.setOption({
          tooltip: {
            ...tip,
            trigger: 'item',
            formatter: function (p: any) {
              if (!p) return ''
              return p.name + String.fromCharCode(10) + p.value.toLocaleString() + ' tokens（' + p.percent + '%）'
            }
          },
          legend: { bottom: 0, left: 'center', textStyle: { color: textColor, fontSize: 10.5 }, itemWidth: 12, itemHeight: 8, type: 'scroll' },
          color: CHART_PALETTE,
          series: [{
            name: '模型占比',
            type: 'pie',
            radius: ['38%', '66%'],
            center: ['50%', '44%'],
            avoidLabelOverlap: true,
            itemStyle: { borderRadius: 5, borderColor: cssVar('--card', '#ffffff'), borderWidth: 2 },
            label: { show: false },
            emphasis: { label: { show: true, color: textColor, fontSize: 12, formatter: '{b}\n{d}%' } },
            data: share.map((m) => ({ name: m.name + (total > 0 ? ' · ' + ((m.value / total) * 100).toFixed(1) + '%' : ''), value: m.value }))
          }]
        } as EChartsCoreOption)
      }
    }

    rebuild()
    const onResize = (): void => {
      periodChartRef.current?.resize()
      trendChartRef.current?.resize()
      shareChartRef.current?.resize()
    }
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      periodChartRef.current?.dispose()
      trendChartRef.current?.dispose()
      shareChartRef.current?.dispose()
      periodChartRef.current = null
      trendChartRef.current = null
      shareChartRef.current = null
    }
  }, [open, tab, usage, periodMode, trendDays, theme])
  const [chatAgentSize, setChatAgentSizeNum] = useState(28)
  const [chatUserSize, setChatUserSizeNum] = useState(38)
  const [chatFontSize, setChatFontSizeNum] = useState(13.5)
  const [chatSpacing, setChatSpacingNum] = useState(0)

  /** 打开设置时只从配置同步一次表单。
   *  之后 current 变化（自动保存等）不再回填，否则会把用户正在拖动/输入的
   *  调节值强制覆盖回去（表现为滑块"调的时候又变回去"）。 */
  const formSyncedRef = useRef(false)
  // 打开弹窗时从当前配置回填
  useEffect(() => {
    if (!open) {
      openedOnce.current = false
      formSyncedRef.current = false
      return
    }
    // 配置尚未加载（current 为 null）时先不同步，等 current 就绪后本 effect 会再跑一次
    if (!current) return
    if (formSyncedRef.current) return
    formSyncedRef.current = true
    setBaseURL(current?.baseURL ?? '')
    setApiKey(current?.apiKey ?? '')
    setModel(current?.model ?? '')
    setName(current?.displayName ?? '')
    setProfiles(current?.profiles ?? [])
    setDefaultProfileId(current?.defaultProfileId ?? '')
    setTimeoutSec(current?.timeoutSec ?? 120)
    setMaxRetries(current?.maxRetries ?? 3)
    setMaxToolRounds(typeof current?.maxToolRounds === 'number' ? current.maxToolRounds : 6)
    setCtxTokens(current?.contextWindowTokens ?? 131072)
    setMaxTokens(typeof current?.maxTokens === 'number' ? current.maxTokens : 4096)
    setTemperature(typeof current?.temperature === 'number' ? current.temperature : 0.7)
    setMsg('')
    setAdvancedOpen(false)
    setModelOptions([])
    setFetchState(null)
    setFetching(false)
    // 常规设置回填：这些字段保存是显式的，每次打开都读最新值，
    // 否则 state 只保留首次挂载时的初值（挂载时 config 可能尚未加载），重启后会显示为空
    setCloseBehavior(current?.closeBehavior ?? 'ask')
    setSkipCloseConfirm(Boolean(current?.skipCloseConfirm))
    setConfirmDangerous(current?.confirmDangerousTools !== false)
    setTrayEnabled(current?.trayEnabled !== false)
    setAutoLaunch(Boolean(current?.autoLaunch))
    setScEnabled(current?.globalShortcutEnabled !== false)
    setScAccel(current?.globalShortcut ?? 'CommandOrControl+Shift+S')
    // P1 记忆自动积累回填
    setMemoryAuto(current?.memoryAutoEnabled !== false)
    setMemoryInterval(current?.memoryJudgeInterval === 12 || current?.memoryJudgeInterval === 24 ? (current.memoryJudgeInterval as 6 | 12 | 24) : 6)
    setMemoryBaseURL(current?.memoryBaseURL ?? '')
    setMemoryModel(current?.memoryModel ?? '')
    setMemoryApiKeyDraft('')
    setMemoryKeySet(Boolean(current?.memoryApiKey))
    setMemoryMsg('')
    // 已有 Key：默认锁定并以 * 显示（真实值保留，二次连接无需重输）；空 Key 才明文输入
    setKeyLocked(Boolean(current?.apiKey))
    setMaskedKey(Boolean(current?.apiKey))
    // 回显预设：优先按 baseURL 匹配
    const url = (current?.baseURL ?? '').trim().toLowerCase()
    const matched =
      VENDOR_PRESETS.find((v) => v.baseURL && url.startsWith(v.baseURL.toLowerCase())) ??
      VENDOR_PRESETS.find((v) => v.id === 'custom')
    setPresetId(matched?.id ?? 'custom')
    // 外观回填
    setThemeMode(getTheme())
    setChatAgentSizeNum(getChatAgentSize())
    setChatUserSizeNum(getChatUserSize())
    setChatFontSizeNum(getChatFontSize())
    setChatSpacingNum(getChatSpacing())
    const sc = getSplashConfig()
    setSplashEnabled(sc.enabled)
    setSplashVideo(sc.video)
    setSplashSound(sc.sound)
    const bc = getAppBgConfig()
    setBgEnabled(bc.enabled)
    setBgType(bc.type)
    setBgSource(bc.source)
    setBgOpacity(bc.opacity)
    setBgVeil(bc.veil)
    setBgBlur(bc.blur)
    setBgVeilColor(bc.veilColor)
    setBgFit(bc.fit)
    if (!openedOnce.current) {
      openedOnce.current = true
      setTab('model')
    }
  }, [open, current])

  const activePreset = useMemo(() => VENDOR_PRESETS.find((v) => v.id === presetId) ?? VENDOR_PRESETS[VENDOR_PRESETS.length - 1], [presetId])

  /** 预设 id 或显示名 → 官方 Logo 名（智谱 preset 叫 glm，Logo 库叫 zhipu） */
  const logoNameOf = (idOrName: string): VendorLogoName => {
    // 先按预设 id 或显示名反查预设
    const preset = VENDOR_PRESETS.find((v) => v.id === idOrName || v.name === idOrName)
    const id = preset?.id ?? idOrName
    const map: Record<string, VendorLogoName> = {
      deepseek: 'deepseek', doubao: 'doubao', qwen: 'qwen',
      glm: 'zhipu', minimax: 'minimax', kimi: 'kimi', custom: 'custom'
    }
    return map[id] ?? 'custom'
  }

    function splashVideoName(url: string): string {
    try {
      return decodeURIComponent(url.split('/').pop() || '')
    } catch {
      return url
    }
  }
  function pushBg(patch: Partial<{ enabled: boolean; type: 'image' | 'video'; source: string; opacity: number; veil: number; blur: number; veilColor: string; fit: 'cover' | 'contain' | 'stretch' }>): void {
    setAppBgConfig({
      enabled: patch.enabled ?? bgEnabled,
      type: patch.type ?? bgType,
      source: patch.source ?? bgSource,
      opacity: patch.opacity ?? bgOpacity,
      veil: patch.veil ?? bgVeil,
      blur: patch.blur ?? bgBlur,
      veilColor: patch.veilColor ?? bgVeilColor,
      fit: patch.fit ?? bgFit
    })
  }
  async function pickSplashCustom(): Promise<void> {
    const r = await window.shorekeeper.assetsPickCustom()
    if (!r) return
    if ('error' in r) return
    setSplashVideo(r.url)
    setSplashConfig({ enabled: true, video: r.url, sound: splashSound })
  }
  async function pickBgCustom(): Promise<void> {
    const r = await window.shorekeeper.assetsPickCustom()
    if (!r) return
    if ('error' in r) return
    setBgSource(r.url)
    setBgType(r.kind === 'video' ? 'video' : 'image')
    pushBg({ source: r.url, type: r.kind === 'video' ? 'video' : 'image' })
  }

  function applyPreset(id: string) {
    setPresetId(id)
    const p = VENDOR_PRESETS.find((v) => v.id === id)
    if (p && id !== 'custom') {
      setBaseURL(p.baseURL)
      setModel(p.defaultModel)
    }
    setFetchState(null)
    setModelOptions([])
  }

  // 保存当前表单为档案（同凭据去重，参照 Shorekeeper sameModelCredential）
  function saveAsProfile() {
    if (!baseURL.trim() || !model.trim()) {
      setMsg('请先填写接口地址与模型名，再保存档案')
      return
    }
    const profile: ModelProfile = {
      id: uid(),
      name: name.trim() || model.trim(),
      provider: activePreset.name,
      baseURL: baseURL.trim(),
      apiKey: apiKey.trim(),
      model: model.trim(),
      createdAt: Date.now()
    }
    const existing = profiles.find((p) => sameCredential(p, profile))
    if (existing) {
      setMsg('该配置已存在于档案列表，无需重复保存')
      return
    }
    const next = [...profiles, profile]
    setProfiles(next)
    if (!defaultProfileId) setDefaultProfileId(profile.id)
    setMsg('已加入档案列表，点击「保存」后生效')
  }

  function loadProfile(p: ModelProfile) {
    setPresetId(VENDOR_PRESETS.find((v) => v.name === p.provider)?.id ?? 'custom')
    setName(p.name)
    setBaseURL(p.baseURL)
    setApiKey(p.apiKey)
    setModel(p.model)
    setFetchState(null)
    setModelOptions([])
  }

  // 连接并获取模型（已合并测试连接）：拉取模型列表后，自动用当前模型（或列表第一个）测试聊天接口
  function fetchModels() {
    if (!baseURL.trim() || !apiKey.trim()) {
      setFetchState({ ok: false, text: '请先填写接口地址与 API Key，再获取模型列表' })
      return
    }
    setFetching(true)
    setFetchState(null)
    const cfg = { baseURL: baseURL.trim(), apiKey: apiKey.trim(), provider: activePreset.name, timeoutSec }
    window.shorekeeper
      .listModels(cfg)
      .then((r) => {
        if (r.ok) {
          const models = r.models ?? []
          setModelOptions(models)
          // 连接成功：锁定 API Key，全部以 * 显示（值保留，二次连接无需重输）
          setKeyLocked(true)
          setShowKey(false)
          setMaskedKey(true)
          const testModel = model.trim() || models[0] || ''
          if (!testModel) {
            setFetchState({ ok: true, text: `已连接（${r.count ?? models.length} 个模型），可在下方选择或手填` })
            return
          }
          // 顺带测试聊天接口（404 时主进程已自动回退兼容模式地址）
          return window.shorekeeper
            .testConfig({ ...cfg, model: testModel })
            .then((t) => {
              if (t.ok) {
                setFetchState({
                  ok: true,
                  text: `已连接（${r.count ?? models.length} 个模型）· 聊天接口正常（${t.latencyMs ?? '-'}ms）`
                })
              } else {
                setFetchState({
                  ok: false,
                  text: `已连接（${r.count ?? models.length} 个模型），但聊天接口不可用：${t.error ?? '未知错误'}`
                })
              }
            })
            .catch((e) => {
              setFetchState({ ok: false, text: `已连接（${r.count ?? models.length} 个模型），但聊天接口测试失败：${(e as Error).message}` })
            })
        } else {
          setModelOptions([])
          setFetchState({ ok: false, text: r.error ?? '获取失败' })
          return undefined
        }
      })
      .catch((e) => {
        setModelOptions([])
        setFetchState({ ok: false, text: (e as Error).message })
      })
      .finally(() => setFetching(false))
  }

  function deleteProfile(id: string) {
    const next = profiles.filter((p) => p.id !== id)
    setProfiles(next)
    if (defaultProfileId === id) setDefaultProfileId(next[0]?.id ?? '')
  }

  async function save() {
    if (!baseURL.trim() || !model.trim()) {
      setMsg('请填写接口地址和模型名')
      return
    }
    setSaving(true)
    setMsg('')
    try {
      const cfg: Partial<LlmConfig> = {
        baseURL: baseURL.trim(),
        apiKey: apiKey.trim(),
        model: model.trim(),
        provider: activePreset.name,
        displayName: name.trim(),
        profiles,
        defaultProfileId,
        timeoutSec,
        maxRetries,
        maxToolRounds,
        contextWindowTokens: ctxTokens,
        maxTokens,
        temperature
      }
      const info = await window.shorekeeper.saveConfig(cfg)
      onSaved(info)
      setMsg('已保存，守岸人现在可以真正回应你了。')
    } catch (e) {
      setMsg('保存失败：' + (e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  /** 底部右下角「保存」键：按当前页签分派动作（其余页签改动均已即时自动保存） */
  function saveCurrentTab(): void {
    if (tab === 'model') {
      void save()
    } else if (tab === 'voice') {
      voiceRef.current?.saveVoice()
    } else {
      setMsg('当前页面的改动已自动保存')
    }
  }

  // ---------- 外观交互 ----------
  function pickTheme(t: ThemeMode) {
    setThemeMode(t)
    // 用户手动选主题：与当前角色默认主题不同 → manual（记住用户选择，切角色不再跟随）；
    // 恰好等于当前角色默认主题 → auto（保持"跟随角色"）。
    const role = getAgentRole()
    setTheme(t, { manual: t !== role.defaultTheme })
  }

  if (!open) return null

  return (
    <div className="settings-page">
      <div className="modal settings-modal settings-full panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <button className="btn-back" onClick={onClose} aria-label="返回">
            ← 返回
          </button>
          <h3>设置</h3>
        </div>

        <div className="settings-layout">
          {/* 左侧导航栏 */}
          <nav className="settings-nav">
            <button
              className={'settings-nav-item' + (tab === 'general' ? ' on' : '')}
              onClick={() => setTab('general')}
            >
              <span className="sn-ic"><SettingsNavIcon name="general" /></span>常规设置
            </button>
            <button
              className={'settings-nav-item' + (tab === 'model' ? ' on' : '')}
              onClick={() => setTab('model')}
            >
              <span className="sn-ic"><SettingsNavIcon name="model" /></span>模型设置
            </button>
            <button
              className={'settings-nav-item' + (tab === 'agent' ? ' on' : '')}
              onClick={() => setTab('agent')}
            >
              <span className="sn-ic"><SettingsNavIcon name="agent" /></span>Agent 能力
            </button>
            <button
              className={'settings-nav-item' + (tab === 'appearance' ? ' on' : '')}
              onClick={() => setTab('appearance')}
            >
              <span className="sn-ic"><SettingsNavIcon name="appearance" /></span>外观
            </button>
            <button
              className={'settings-nav-item' + (tab === 'usage' ? ' on' : '')}
              onClick={() => setTab('usage')}
            >
              <span className="sn-ic"><SettingsNavIcon name="usage" /></span>用量统计
            </button>
            <button
              className={'settings-nav-item' + (tab === 'voice' ? ' on' : '')}
              onClick={() => setTab('voice')}
            >
              <span className="sn-ic"><SettingsNavIcon name="voice" /></span>语音合成
            </button>
            <button
              className={'settings-nav-item' + (tab === 'profile' ? ' on' : '')}
              onClick={() => setTab('profile')}
            >
              <span className="sn-ic"><SettingsNavIcon name="profile" /></span>用户信息
            </button>
          </nav>

          {/* 右侧内容 */}
          <div className="settings-body">
            {tab === 'general' && (
              <>
                <div className="settings-section-title">关闭按钮行为</div>
                <p className="appearance-hint">
                  点击窗口右上角 ✕ 时，应用按下面的选择执行。
                </p>
                <div className="cb-list">
                  {(
                    [
                      { id: 'ask', label: '每次询问', desc: '弹出选择：最小化到托盘 / 直接退出 / 取消' },
                      { id: 'tray', label: '最小化到托盘', desc: '隐藏到系统托盘，后台继续运行（需托盘可用）' },
                      { id: 'quit', label: '直接退出', desc: '直接退出应用' }
                    ] as const
                  ).map((o) => (
                    <label
                      key={o.id}
                      className={'cb-item' + (closeBehavior === o.id ? ' on' : '')}
                      onClick={() => void saveCloseBehavior(o.id)}
                    >
                      <span className="cb-dot" aria-hidden="true" />
                      <span className="cb-text">
                        <span className="cb-label">{o.label}</span>
                        <span className="cb-desc">{o.desc}</span>
                      </span>
                    </label>
                  ))}
                </div>

                <label
                  className="sw-row"
                  onClick={() => void saveSkipConfirm(!skipCloseConfirm)}
                >
                  <span className="sw-text">
                    <span className="sw-label">不再显示关闭确认</span>
                    <span className="sw-desc">勾选后点关闭直接按上面的选择执行，不再弹窗</span>
                  </span>
                  <span className={'switch' + (skipCloseConfirm ? ' on' : '')}>
                    <span className="switch-knob" aria-hidden="true" />
                  </span>
                </label>

                <label
                  className="sw-row"
                  onClick={() => void saveConfirmDangerous(!confirmDangerous)}
                >
                  <span className="sw-text">
                    <span className="sw-label">高危操作执行前需确认</span>
                    <span className="sw-desc">agent 要执行命令、模拟输入、启动应用等危险动作时，先在聊天输入框上方征求你的允许；本机权限为「完全权限」时直接执行不再询问</span>
                  </span>
                  <span className={'switch' + (confirmDangerous ? ' on' : '')}>
                    <span className="switch-knob" aria-hidden="true" />
                  </span>
                </label>

                <div className="settings-section-title gen-spacer">启动</div>
                <label
                  className="sw-row"
                  onClick={() => void toggleAutoLaunch(!autoLaunch)}
                >
                  <span className="sw-text">
                    <span className="sw-label">开机自启</span>
                    <span className="sw-desc">登录 Windows 后自动启动守岸人</span>
                  </span>
                  <span className={'switch' + (autoLaunch ? ' on' : '')}>
                    <span className="switch-knob" aria-hidden="true" />
                  </span>
                </label>

                <div className="settings-section-title gen-spacer">记忆自动积累</div>
                <p className="appearance-hint">
                  对话中自动沉淀「关于你的事」：画像（称呼/职业/兴趣）、近况（目标/偏好/项目）与记忆片段。记忆全局共享，所有角色通用；手动记忆不受开关影响。
                </p>
                <label
                  className="sw-row"
                  onClick={() => void saveMemoryAuto(!memoryAuto)}
                >
                  <span className="sw-text">
                    <span className="sw-label">记忆自动积累</span>
                    <span className="sw-desc">开启后每 {memoryInterval} 轮对话自动提取一次并写入本地 memory.json</span>
                  </span>
                  <span className={'switch' + (memoryAuto ? ' on' : '')}>
                    <span className="switch-knob" aria-hidden="true" />
                  </span>
                </label>

                <div className="settings-section-title gen-spacer">提取频率</div>
                <div className="cb-list">
                  {(
                    [
                      { id: 6 as const, label: '每 6 轮', desc: '更及时（推荐，token 消耗约 4%）' },
                      { id: 12 as const, label: '每 12 轮', desc: '更省 token' },
                      { id: 24 as const, label: '每 24 轮', desc: '最省 token' }
                    ]
                  ).map((o) => (
                    <label
                      key={o.id}
                      className={'cb-item' + (memoryInterval === o.id ? ' on' : '')}
                      onClick={() => void saveMemoryInterval(o.id)}
                    >
                      <span className="cb-dot" aria-hidden="true" />
                      <span className="cb-text">
                        <span className="cb-label">{o.label}</span>
                        <span className="cb-desc">{o.desc}</span>
                      </span>
                    </label>
                  ))}
                </div>

                <div className="settings-section-title gen-spacer">记忆模型</div>
                <p className="appearance-hint">
                  默认跟随聊天模型。填写下面三项即使用独立模型做提取/仲裁/压缩；全部留空则跟随聊天模型。API Key 不会回显。
                </p>
                <label className="field">
                  <span className="field-label">接口地址（留空 = 跟随聊天模型）</span>
                  <input
                    className="field-input"
                    value={memoryBaseURL}
                    placeholder="https://api.deepseek.com/v1"
                    onChange={(e) => setMemoryBaseURL(e.target.value)}
                    onBlur={() => void saveMemoryBaseURL(memoryBaseURL)}
                  />
                </label>
                <label className="field">
                  <span className="field-label">模型名（留空 = 跟随聊天模型）</span>
                  <input
                    className="field-input"
                    value={memoryModel}
                    placeholder="deepseek-chat"
                    onChange={(e) => setMemoryModel(e.target.value)}
                    onBlur={() => void saveMemoryModel(memoryModel)}
                  />
                </label>
                <label className="field">
                  <span className="field-label">API Key{memoryKeySet ? '（已配置）' : ''}</span>
                  <input
                    className="field-input"
                    value={memoryApiKeyDraft}
                    type="password"
                    placeholder={memoryKeySet ? '已配置 · 输入新 Key 可更换' : 'sk-...'}
                    onChange={(e) => setMemoryApiKeyDraft(e.target.value)}
                    onBlur={() => void saveMemoryApiKey()}
                  />
                </label>

                <div className="settings-section-title gen-spacer">自动记忆数据</div>
                <button
                  type="button"
                  className="memory-clear-btn"
                  onClick={() => void clearAutoMemory()}
                >
                  清空自动记忆
                </button>
                {memoryMsg && <p className="settings-feedback">{memoryMsg}</p>}

                <BackupSettingsTab />
              </>
            )}

            {tab === 'model' && (
              <>
                <div className="settings-section-title">模型设置</div>

                {/* 当前生效配置：一眼看到现在真正跑的是哪个模型（只读，来自已保存配置） */}
                {current?.configured && (
                  <div className="model-status-strip">
                    <span className="mss-ic"><VendorLogo name={logoNameOf(current?.provider || '')} size={20} /></span>
                    <div className="mss-body">
                      <div className="mss-top">
                        <span className="mss-label">当前生效</span>
                        <span className="mss-name">{current.displayName || current.model || '未命名配置'}</span>
                        <span className="mss-badge"><CheckIcon width={12} height={12} />运行中</span>
                      </div>
                      <div className="mss-meta">
                        {current.provider || '自定义'} · {current.model || '—'}
                      </div>
                    </div>
                  </div>
                )}

                <div className="ms-subhead"><PlugIcon />连接配置</div>

                {/* 服务商预设：卡片网格替代下拉，选哪个一眼看清 */}
                <div className="field">
                  <span>服务商预设</span>
                  <div className="vendor-grid">
                    {VENDOR_PRESETS.map((v) => (
                      <button
                        key={v.id}
                        type="button"
                        className={'vendor-card' + (presetId === v.id ? ' on' : '')}
                        onClick={() => applyPreset(v.id)}
                        title={v.note || v.baseURL || '自定义 OpenAI 兼容接口'}
                      >
                        <span className="vendor-logo"><VendorLogo name={logoNameOf(v.id)} size={22} /></span>
                        <span className="vendor-copy">
                          <span className="vendor-name">{v.name.replace(/（.*?）/g, '')}</span>
                          <span className="vendor-model">{v.defaultModel || '自定义接口'}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                <label className="field">
                  <span>配置名称（可选，用于档案管理）</span>
                  <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：我的 DeepSeek" />
                </label>

                <label className="field">
                  <span>接口地址（Base URL）</span>
                  <input
                    value={baseURL}
                    onChange={(e) => setBaseURL(e.target.value)}
                    placeholder="https://api.deepseek.com"
                  />
                </label>

                <label className="field">
                  <span>API Key{keyLocked ? '（已连接，Key 已隐藏；点 ✎ 可修改）' : ''}</span>
                  <div className="key-row">
                    <input
                      type="text"
                      value={maskedKey ? '*'.repeat(Math.max(8, apiKey.length)) : apiKey}
                      onChange={(e) => {
                        // 星号态只读，Key 不会被误触破坏；未连接时明文可编辑
                        if (maskedKey) return
                        setApiKey(e.target.value)
                      }}
                      readOnly={maskedKey}
                      placeholder="sk-……"
                    />
                    {!keyLocked && (
                      <button
                        type="button"
                        className="key-toggle"
                        onClick={() => setShowKey((v) => !v)}
                        title={showKey ? '隐藏 Key' : '显示 Key'}
                        aria-label={showKey ? '隐藏 Key' : '显示 Key'}
                      >
                        {showKey ? <EyeOffIcon /> : <EyeIcon />}
                      </button>
                    )}
                    {keyLocked && (
                      <button
                        type="button"
                        className="key-toggle"
                        onClick={() => {
                          setKeyLocked(false)
                          setMaskedKey(false)
                          setShowKey(true)
                        }}
                        title="修改 API Key"
                        aria-label="修改 API Key"
                      >
                        <EditIcon />
                      </button>
                    )}
                  </div>
                </label>

                {/* 连接并获取模型：图标 + 状态徽章，成功/失败一眼可辨 */}
                <div className="fetch-row">
                  <button className="btn-primary btn-sm with-icon" onClick={fetchModels} disabled={fetching}>
                    <PlugIcon />{fetching ? '获取中……' : '连接并获取模型'}
                  </button>
                  {modelOptions.length > 0 && (
                    <button className="btn-ghost btn-sm with-icon" onClick={fetchModels} disabled={fetching}>
                      <RefreshIcon />刷新
                    </button>
                  )}
                </div>
                {fetchState && (
                  <div className={'fetch-status ' + (fetchState.ok ? 'ok' : 'err')}>
                    {fetchState.ok ? <CheckIcon /> : <AlertIcon />}
                    <span>{fetchState.text}</span>
                  </div>
                )}

                {modelOptions.length > 0 && (
                  <div className="field model-pick">
                    <span>从列表选择（{modelOptions.length} 个可选）</span>
                    <div className="model-filter">
                      <input
                        value={modelFilter}
                        onChange={(e) => setModelFilter(e.target.value)}
                        placeholder="筛选模型名…"
                        aria-label="筛选模型列表"
                      />
                    </div>
                    <select
                      value={modelOptions.includes(model) ? model : ''}
                      onChange={(e) => setModel(e.target.value)}
                    >
                      <option value="">—— 请选择模型 ——</option>
                      {modelOptions
                        .filter((m) => m.toLowerCase().includes(modelFilter.trim().toLowerCase()))
                        .map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                    </select>
                  </div>
                )}

                <label className="field">
                  <span>MODEL ID（可手填，或从上方列表选择）</span>
                  <input
                    list="vendor-models"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder={activePreset.defaultModel || 'deepseek-chat'}
                  />
                  <datalist id="vendor-models">
                    {activePreset.models.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </label>

                {activePreset.note && <p className="preset-note">提示：{activePreset.note}</p>}

                {/* 档案管理 */}
                <div className="section-title">
                  <span><DocIcon />已保存的模型档案</span>
                  <button className="btn-ghost btn-sm with-icon" onClick={saveAsProfile}>
                    <span className="plus-sign">＋</span> 保存当前配置
                  </button>
                </div>
                {profiles.length === 0 ? (
                  <p className="empty-hint">还没有档案。填入配置后点「保存当前配置」，下次一键切换。</p>
                ) : (
                  <ul className="profile-list">
                    {profiles.map((p) => (
                      <li
                        key={p.id}
                        className={'profile-item' + (p.id === defaultProfileId ? ' is-default' : '')}
                        onClick={() => loadProfile(p)}
                      >
                        <button
                          className="profile-star"
                          title={p.id === defaultProfileId ? '当前默认' : '设为默认'}
                          aria-label={p.id === defaultProfileId ? '当前默认' : '设为默认'}
                          onClick={(e) => {
                            e.stopPropagation()
                            if (p.id !== defaultProfileId) setDefaultProfileId(p.id)
                          }}
                        >
                          <StarIcon filled={p.id === defaultProfileId} />
                        </button>
                        <span className="profile-main">
                          <span className="profile-name">
                            {p.name}
                            <em>{p.provider}</em>
                          </span>
                          <span className="profile-model">
                            {p.model} · {p.baseURL}
                          </span>
                        </span>
                        <span className="profile-ops" onClick={(e) => e.stopPropagation()}>
                          <button
                            className="btn-ghost btn-xs danger icon-only"
                            onClick={() => deleteProfile(p.id)}
                            disabled={profiles.length === 1}
                            title={profiles.length === 1 ? '至少保留一个档案' : '删除档案'}
                            aria-label="删除档案"
                          >
                            <TrashIcon />
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                {/* 高级参数：折叠 chevron 图标化 + 上下文/温度快捷档 + 恢复默认 */}
                <button className={'advanced-toggle' + (advancedOpen ? ' open' : '')} onClick={() => setAdvancedOpen((v) => !v)}>
                  <SlidersIcon />
                  <span>高级参数</span>
                  <ChevronIcon className="adv-chev" />
                </button>
                {advancedOpen && (
                  <div className="advanced-box">
                    <label className="field">
                      <span>请求超时（秒，30–1800）</span>
                      <input type="number" min={30} max={1800} value={timeoutSec} onChange={(e) => setTimeoutSec(Number(e.target.value) || 120)} />
                    </label>
                    <label className="field">
                      <span>最大重试次数（0–10）</span>
                      <input type="number" min={0} max={10} value={maxRetries} onChange={(e) => setMaxRetries(Number(e.target.value) || 0)} />
                    </label>
                    <label className="field">
                      <span>工具调用轮次上限（0–8，复杂任务建议 6–8）</span>
                      <input type="number" min={0} max={8} value={maxToolRounds} onChange={(e) => setMaxToolRounds(Math.min(8, Math.max(0, Number(e.target.value) || 0)))} />
                    </label>
                    <label className="field">
                      <span>上下文窗口（tokens）</span>
                      <input type="number" min={4096} value={ctxTokens} onChange={(e) => setCtxTokens(Number(e.target.value) || 131072)} />
                      <div className="quick-chips">
                        {[32768, 65536, 131072, 200000].map((n) => (
                          <button
                            key={n}
                            type="button"
                            className={'quick-chip' + (ctxTokens === n ? ' on' : '')}
                            onClick={() => setCtxTokens(n)}
                          >
                            {n >= 1000 ? `${n / 1000}K` : n}
                          </button>
                        ))}
                      </div>
                    </label>
                    <label className="field">
                      <span>最大回复 Token 数（0=不限制）</span>
                      <input type="number" min={0} step={128} value={maxTokens} onChange={(e) => setMaxTokens(Math.max(0, Number(e.target.value) || 0))} />
                    </label>
                    <label className="field">
                      <span>温度（0–2，越高越发散）</span>
                      <input type="number" min={0} max={2} step={0.1} value={temperature} onChange={(e) => setTemperature(Math.min(2, Math.max(0, Number(e.target.value) || 0)))} />
                      <div className="quick-chips">
                        {[
                          { label: '严谨', value: 0.2 },
                          { label: '均衡', value: 0.7 },
                          { label: '创意', value: 1.2 }
                        ].map((t) => (
                          <button
                            key={t.label}
                            type="button"
                            className={'quick-chip' + (Math.abs(temperature - t.value) < 0.001 ? ' on' : '')}
                            onClick={() => setTemperature(t.value)}
                          >
                            {t.label}
                          </button>
                        ))}
                      </div>
                    </label>
                    <button type="button" className="btn-ghost btn-sm with-icon adv-reset" onClick={resetAdvanced}>
                      <RefreshIcon />恢复推荐值
                    </button>
                  </div>
                )}
              </>
            )}

            {tab === 'agent' && (
              <>
                <div className="settings-section-title">Agent 能力</div>
                {/* Agent 能力 · 工具开关：能力总览卡 + 模式说明 */}
                <div className="cap-hero">
                  <div className="cap-hero-top">
                    <span className="cap-hero-ic" aria-hidden="true">
                      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 2l1.9 5.6L19.5 9.5l-5.6 1.9L12 17l-1.9-5.6L4.5 9.5l5.6-1.9L12 2z" />
                        <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z" />
                      </svg>
                    </span>
                    <div className="cap-hero-copy">
                      <span className="cap-hero-title">工具开关</span>
                      <span className="cap-hero-sub">决定守岸人在每种模式下能调用哪些工具</span>
                    </div>
                    <button className="cap-hero-btn" onClick={() => setToolOpen(true)}>
                      管理<span aria-hidden="true">›</span>
                    </button>
                  </div>
                  <div className="cap-hero-desc">
                    按工作 / 学习 / 聊天分别配置；「代码」类工具已并入工作模式。改动即时生效并保存。
                  </div>
                </div>

              </>
            )}

            {tab === 'appearance' && (
              <>
                <div className="settings-section-title">外观</div>

                {/* 界面主题 */}
                <div className="appearance-block">
                  <div className="appearance-label">界面主题</div>
                  <div className="theme-grid">
                    {THEME_OPTIONS.map((t) => (
                      <button
                        key={t.id}
                        className={'theme-card' + (theme === t.id ? ' on' : '')}
                        onClick={() => pickTheme(t.id)}
                      >
                        <span className={`theme-swatch sw-${t.id}`} aria-hidden="true" />
                        <span className="theme-main">
                          <span className="theme-name">{t.label}</span>
                          <span className="theme-desc">{t.desc}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>


                  {/* 对话界面预览：参考对话布局，两方各一句长句，随下方滑块实时变化 */}
                  <div className="chat-preview chat-preview-lg" aria-hidden="true">
                    <div className="cp-row">
                      <span
                        className="cp-avatar cp-ai"
                        style={{ width: chatAgentSize + 10, height: chatAgentSize + 10 }}
                      >
                        <img
                          src={getEffectiveAgentAvatar(getAgentRole().id)}
                          alt=""
                          width={chatAgentSize}
                          height={chatAgentSize}
                          className="cp-img"
                        />
                      </span>
                      <span
                        className="cp-bubble cp-bubble-ai"
                        style={{ fontSize: chatFontSize, letterSpacing: chatSpacing }}
                      >
                        潮声渐息，海雾漫过礁石的边缘，我听见你的脚步踏过细碎的浪花，今晚的月色也为你停驻。
                      </span>
                    </div>
                    <div className="cp-row cp-row-user">
                      <span
                        className="cp-avatar cp-user"
                        style={{
                          width: chatUserSize,
                          height: chatUserSize,
                          fontSize: Math.max(9, chatUserSize * 0.42),
                          lineHeight: chatUserSize + 'px'
                        }}
                      >
                        你
                      </span>
                      <span
                        className="cp-bubble cp-bubble-user"
                        style={{ fontSize: chatFontSize, letterSpacing: chatSpacing }}
                      >
                        今天工作了一天有些疲惫，想找你说说话，最近总感觉时间过得很快，很多事情还没来得及做完一天就结束了。
                      </span>
                    </div>
                  </div>

                  {/* 对话界面显示设置：与对话页「⚙ 显示设置」弹窗同步 */}
                  <div className="appearance-block chat-display-block">
                    <div className="appearance-label">对话界面显示</div>

                    <label className="field range-field">
                      <span>Agent 头像大小：{chatAgentSize}px</span>
                      <input
                        type="range"
                        min={14}
                        max={56}
                        step={1}
                        value={chatAgentSize}
                        onChange={(e) => {
                          const n = Number(e.target.value)
                          setChatAgentSizeNum(n)
                          setChatAgentSize(n)
                        }}
                      />
                    </label>

                    <label className="field range-field">
                      <span>你的头像大小：{chatUserSize}px</span>
                      <input
                        type="range"
                        min={14}
                        max={56}
                        step={1}
                        value={chatUserSize}
                        onChange={(e) => {
                          const n = Number(e.target.value)
                          setChatUserSizeNum(n)
                          setChatUserSize(n)
                        }}
                      />
                    </label>

                    <label className="field range-field">
                      <span>字体大小：{chatFontSize}px</span>
                      <input
                        type="range"
                        min={11}
                        max={22}
                        step={0.5}
                        value={chatFontSize}
                        onChange={(e) => {
                          const n = Number(e.target.value)
                          setChatFontSizeNum(n)
                          setChatFontSize(n)
                        }}
                      />
                    </label>

                    <label className="field range-field">
                      <span>字间距：{chatSpacing}px</span>
                      <input
                        type="range"
                        min={0}
                        max={4}
                        step={0.5}
                        value={chatSpacing}
                        onChange={(e) => {
                          const n = Number(e.target.value)
                          setChatSpacingNum(n)
                          setChatSpacing(n)
                        }}
                      />
                    </label>

                    <p className="appearance-hint">与对话页左下角「⚙ 显示设置」弹窗完全同步，即时生效并自动保存。</p>
                  </div>

                  {/* 开屏动画 */}
                  <div className="appearance-block">
                    <div className="appearance-switch-row">
                      <div className="role-ref-title">开屏动画</div>
                      <label className="switch-wrap">
                        <span
                          className={'switch' + (splashEnabled ? ' on' : '')}
                          onClick={() => {
                            const next = !splashEnabled
                            setSplashEnabled(next)
                            setSplashConfig({ enabled: next, video: next ? splashVideo : '', sound: splashSound })
                          }}
                        >
                          <span className="switch-knob" aria-hidden="true" />
                        </span>
                      </label>
                    </div>
                    <p className="appearance-hint">
                      {splashEnabled
                        ? '开启：每次启动应用全屏播放视频，播完自动进入主界面，点击任意处可跳过。'
                        : '关闭：启动后直接进入主界面。'}
                    </p>
                    {splashEnabled && (
                      <>
                        <div className="appearance-switch-row">
                          <div className="role-ref-title">开屏声音</div>
                          <label className="switch-wrap">
                            <span
                              className={'switch' + (splashSound ? ' on' : '')}
                              onClick={() => {
                                const next = !splashSound
                                setSplashSound(next)
                                setSplashConfig({ enabled: splashEnabled, video: splashVideo, sound: next })
                              }}
                            >
                              <span className="switch-knob" aria-hidden="true" />
                            </span>
                          </label>
                        </div>
                        <div className="appearance-row">
                          <button className="btn-ghost btn-sm" onClick={() => setSplashPicker(true)}>从素材库选择视频</button>
                          <button className="btn-ghost btn-sm" onClick={() => void pickSplashCustom()}>选择文件</button>
                          <button className="btn-ghost btn-sm" onClick={() => void window.shorekeeper.assetsOpenDir()}>打开素材库文件夹</button>
                          {splashVideo && (
                            <button className="btn-ghost btn-sm" onClick={() => { setSplashVideo(''); setSplashConfig({ enabled: true, video: '', sound: splashSound }) }}>清除</button>
                          )}
                        </div>
                        <p className="appearance-hint">
                          {splashVideo ? '当前视频：' + splashVideoName(splashVideo) : '未设置视频。建议 16:9（1920×1080）横屏视频；播放时会全屏铺满，多余部分自动裁切，时长任意（过长可点跳过）。'}
                        </p>
                      </>
                    )}
                  </div>

                  {/* 自定义界面背景 */}
                  <div className="appearance-block">
                    <div className="appearance-switch-row">
                      <div className="role-ref-title">自定义界面背景</div>
                      <label className="switch-wrap">
                        <span
                          className={'switch' + (bgEnabled ? ' on' : '')}
                          onClick={() => {
                            const next = !bgEnabled
                            setBgEnabled(next)
                            pushBg({ enabled: next })
                          }}
                        >
                          <span className="switch-knob" aria-hidden="true" />
                        </span>
                      </label>
                    </div>
                    <p className="appearance-hint">{bgEnabled ? '已启用：自定义背景覆盖默认海面背景，即时生效并自动保存。' : '关闭：使用默认主题背景。'}</p>
                    {bgEnabled && (
                      <>
                        <div className="appearance-row">
                          <span className="appearance-hint" style={{ margin: 0 }}>类型：</span>
                          <button className={'seg-btn' + (bgType === 'image' ? ' on' : '')} onClick={() => { setBgType('image'); pushBg({ type: 'image' }) }}>图片</button>
                          <button className={'seg-btn' + (bgType === 'video' ? ' on' : '')} onClick={() => { setBgType('video'); pushBg({ type: 'video' }) }}>视频</button>
                        </div>
                        <div className="appearance-row">
                          <button className="btn-ghost btn-sm" onClick={() => setBgPicker(true)}>从素材库选择{bgType === 'video' ? '视频' : '图片'}</button>
                          <button className="btn-ghost btn-sm" onClick={() => void pickBgCustom()}>选择文件（不导入素材库）</button>
                          <button className="btn-ghost btn-sm" onClick={() => void window.shorekeeper.assetsOpenDir()}>打开素材库文件夹</button>
                          {bgSource && (
                            <button className="btn-ghost btn-sm" onClick={() => { setBgSource(''); pushBg({ source: '' }) }}>清除</button>
                          )}
                        </div>
                        {bgSource && (
                          <p className="appearance-hint">当前：{splashVideoName(bgSource)}</p>
                        )}
                        <label className="field range-field">
                          <span>遮罩浓度（越高文字越清晰）：{bgVeil}%</span>
                          <input type="range" min={0} max={100} step={1} value={bgVeil} onChange={(e) => { const n = Number(e.target.value); setBgVeil(n); pushBg({ veil: n }) }} />
                        </label>
                        <label className="field range-field">
                          <span>媒体透明度（100=完全显示，0=完全不见）：{bgOpacity}%</span>
                          <input type="range" min={0} max={100} step={1} value={bgOpacity} onChange={(e) => { const n = Number(e.target.value); setBgOpacity(n); pushBg({ opacity: n }) }} />
                        </label>
                        <label className="field range-field">
                          <span>模糊：{bgBlur}px</span>
                          <input type="range" min={0} max={60} step={1} value={bgBlur} onChange={(e) => { const n = Number(e.target.value); setBgBlur(n); pushBg({ blur: n }) }} />
                        </label>
                        <div className="appearance-row">
                          <span className="appearance-hint" style={{ margin: 0 }}>遮罩颜色：</span>
                          <input type="color" value={bgVeilColor} onChange={(e) => { const v = e.target.value; setBgVeilColor(v); pushBg({ veilColor: v }) }} />
                          <span className="appearance-hint" style={{ margin: 0 }}>填充方式：</span>
                          <button className={'seg-btn' + (bgFit === 'cover' ? ' on' : '')} onClick={() => { setBgFit('cover'); pushBg({ fit: 'cover' }) }}>铺满（裁剪）</button>
                          <button className={'seg-btn' + (bgFit === 'contain' ? ' on' : '')} onClick={() => { setBgFit('contain'); pushBg({ fit: 'contain' }) }}>完整显示</button>
                          <button className={'seg-btn' + (bgFit === 'stretch' ? ' on' : '')} onClick={() => { setBgFit('stretch'); pushBg({ fit: 'stretch' }) }}>拉伸</button>
                        </div>
                        <div className="appearance-row">
                          <button className="btn-ghost btn-sm" onClick={() => { resetAppBgConfig(); const d = getAppBgConfig(); setBgEnabled(d.enabled); setBgType(d.type); setBgSource(d.source); setBgOpacity(d.opacity); setBgVeil(d.veil); setBgBlur(d.blur); setBgVeilColor(d.veilColor); setBgFit(d.fit) }}>恢复默认背景</button>
                        </div>
                        <p className="appearance-hint">图片/视频只在本机读取，不会上传。</p>
                      </>
                    )}
                  </div>
              </>
            )}
            <VoiceSettingsTab
              ref={voiceRef}
              open={open}
              current={current}
              onSaved={onSaved}
              setMsg={setMsg}
              visible={tab === 'voice'}
            />

            {tab === 'agent' && (
              <>
                <div className="settings-section-title">定时提醒</div>
                <p className="appearance-hint">
                  到点会弹系统通知（进 Windows 操作中心）。这是应用内提醒：守岸人没在运行时不会响——
                  若关闭窗口时选择了「最小化到托盘」，它会继续在后台运行，提醒照常。
                  <br />
                  时间可以直接写：<code>09:30</code>、<code>今晚8点</code>、<code>明早9点</code>、
                  <code>3天后</code>、<code>下周一</code>、<code>30分钟后</code>。
                </p>

                <div className="rem-compose">
                  <div className="rem-compose-head">
                    <span className="rem-compose-ic" aria-hidden="true">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
                        <path d="M13.7 21a2 2 0 0 1-3.4 0" />
                      </svg>
                    </span>
                    <span className="rem-compose-label">新建提醒</span>
                    <span className="rem-compose-tip">写点内容，定个时间</span>
                  </div>

                  <div className="rem-field rem-field-text">
                    <svg className="rem-field-ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect x="4" y="3.5" width="16" height="17" rx="2" />
                      <path d="M8 9h8M8 13h8M8 17h5" />
                    </svg>
                    <input
                      className="field-input rem-text-input"
                      value={remText}
                      maxLength={120}
                      placeholder="提醒内容，例如：起来活动一下"
                      aria-label="提醒内容"
                      onChange={(e) => setRemText(e.target.value)}
                    />
                    <span className="rem-count">{remText.length}/120</span>
                  </div>

                  <div className="rem-compose-row">
                    <div className="rem-field rem-field-time">
                      <svg className="rem-field-ic" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="12" cy="12" r="9" />
                        <path d="M12 7v5l3.5 2" />
                      </svg>
                      <input
                        className="field-input rem-time"
                        value={remTime}
                        maxLength={20}
                        placeholder="今晚8点"
                        aria-label="提醒时间"
                        onChange={(e) => setRemTime(e.target.value)}
                      />
                    </div>
                    <div className="rem-field rem-field-repeat">
                      <svg className="rem-field-ic" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M17 2l4 4-4 4" />
                        <path d="M3 11V9a4 4 0 0 1 4-4h14" />
                        <path d="M7 22l-4-4 4-4" />
                        <path d="M21 13v2a4 4 0 0 1-4 4H3" />
                      </svg>
                      <select
                        className="field-input rem-repeat"
                        value={remRepeat}
                        aria-label="重复方式"
                        onChange={(e) => setRemRepeat(e.target.value === 'daily' ? 'daily' : 'once')}
                      >
                        <option value="once">一次</option>
                        <option value="daily">每天</option>
                      </select>
                    </div>
                    <button type="button" className="rem-add-btn" onClick={() => void addReminder()}>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                        <path d="M12 5v14M5 12h14" />
                      </svg>
                      添加提醒
                    </button>
                  </div>
                </div>
                {remMsg && <p className="rem-msg"><span aria-hidden="true">✦</span>{remMsg}</p>}

                {reminders.length === 0 ? (
                  <p className="prof-empty">还没有提醒</p>
                ) : (
                  <ul className="rem-list">
                    {reminders.map((r) => (
                      <li key={r.id} className={'rem-item' + (r.enabled ? '' : ' is-off')}>
                        <label className="prof-check" title={r.enabled ? '点击停用' : '点击启用'}>
                          <input
                            type="checkbox"
                            checked={r.enabled}
                            onChange={(e) => void toggleReminderItem(r.id, e.target.checked)}
                          />
                        </label>
                        <span className="rem-text">{r.text}</span>
                        <span className="rem-when">
                          {r.repeat === 'daily' ? '每天 ' : ''}
                          {new Date(r.at).toLocaleString('zh-CN', {
                            month: 'numeric',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit'
                          })}
                        </span>
                        <button
                          type="button"
                          className="btn-ghost btn-xs"
                          title="删除"
                          onClick={() => void removeReminder(r.id)}
                        >
                          ✕
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}

            {tab === 'usage' && (
              <>
                <div className="settings-section-title">用量统计</div>
                <p className="appearance-hint">查看本机的模型 Token 用量、请求次数与缓存效率。数据仅保存在本地。</p>

                {!usage ? (
                  <div className="usage-empty">加载中……</div>
                ) : usage.totalCalls === 0 ? (
                  <div className="usage-empty">
                    <div className="usage-empty-ic">▤</div>
                    <p>还没有用量数据</p>
                    <p className="usage-empty-sub">和守岸人聊几句后，这里会显示每次模型调用的 Token 用量与缓存命中情况。</p>
                  </div>
                ) : (
                  <>
                    <div className="usage-cards">
                      <div className="usage-card">
                        <div className="usage-card-label">请求次数</div>
                        <div className="usage-card-num">{usage.totalCalls.toLocaleString()}</div>
                      </div>
                      <div className="usage-card">
                        <div className="usage-card-label">累计输入 Tokens</div>
                        <div className="usage-card-num">{usage.promptTokens.toLocaleString()}</div>
                      </div>
                      <div className="usage-card">
                        <div className="usage-card-label">累计输出 Tokens</div>
                        <div className="usage-card-num">{usage.completionTokens.toLocaleString()}</div>
                      </div>
                      <div className="usage-card">
                        <div className="usage-card-label">累计总量</div>
                        <div className="usage-card-num">{usage.totalTokens.toLocaleString()}</div>
                      </div>
                    </div>

                    {(usage.memoryTotalTokens ?? 0) > 0 && (
                      <div className="usage-block">
                        <div className="usage-block-title">记忆自动积累（提取 / 仲裁 / 压缩）</div>
                        <div className="usage-cards">
                          <div className="usage-card">
                            <div className="usage-card-label">记忆请求</div>
                            <div className="usage-card-num">{(usage.memoryCalls ?? 0).toLocaleString()}</div>
                          </div>
                          <div className="usage-card">
                            <div className="usage-card-label">输入 Tokens</div>
                            <div className="usage-card-num">{(usage.memoryPromptTokens ?? 0).toLocaleString()}</div>
                          </div>
                          <div className="usage-card">
                            <div className="usage-card-label">输出 Tokens</div>
                            <div className="usage-card-num">{(usage.memoryCompletionTokens ?? 0).toLocaleString()}</div>
                          </div>
                          <div className="usage-card">
                            <div className="usage-card-label">记忆总量</div>
                            <div className="usage-card-num">{(usage.memoryTotalTokens ?? 0).toLocaleString()}</div>
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="usage-block">
                      <div className="usage-block-title">今日（本地日期）</div>
                      {(() => {
                        const d = new Date()
                        const p2 = (n: number) => String(n).padStart(2, '0')
                        const tk = d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate())
                        const td = usage.daily?.[tk]
                        return (
                          <div className="usage-cards">
                            <div className="usage-card">
                              <div className="usage-card-label">今日请求</div>
                              <div className="usage-card-num">{td ? td.calls.toLocaleString() : 0}</div>
                            </div>
                            <div className="usage-card">
                              <div className="usage-card-label">今日输入 Tokens</div>
                              <div className="usage-card-num">{td ? td.promptTokens.toLocaleString() : 0}</div>
                            </div>
                            <div className="usage-card">
                              <div className="usage-card-label">今日输出 Tokens</div>
                              <div className="usage-card-num">{td ? td.completionTokens.toLocaleString() : 0}</div>
                            </div>
                            <div className="usage-card">
                              <div className="usage-card-label">今日总量</div>
                              <div className="usage-card-num">{td ? td.totalTokens.toLocaleString() : 0}</div>
                            </div>
                          </div>
                        )
                      })()}
                    </div>

                    <div className="usage-charts">
                      <div className="usage-chart-card">
                        <div className="usage-chart-head">
                          <span className="usage-chart-title">Token 统计</span>
                          <div className="usage-seg">
                            {(['daily', 'weekly', 'monthly', 'total'] as const).map((m) => (
                              <button
                                key={m}
                                type="button"
                                className={'usage-seg-btn' + (periodMode === m ? ' on' : '')}
                                onClick={() => setPeriodMode(m)}
                              >
                                {m === 'daily' ? '每日' : m === 'weekly' ? '每周' : m === 'monthly' ? '每月' : '累计'}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div ref={periodElRef} className="usage-chart-box" />
                      </div>

                      <div className="usage-chart-card">
                        <div className="usage-chart-head">
                          <span className="usage-chart-title">用量趋势（按模型）</span>
                          <div className="usage-seg">
                            {([7, 30, 90] as const).map((d) => (
                              <button
                                key={d}
                                type="button"
                                className={'usage-seg-btn' + (trendDays === d ? ' on' : '')}
                                onClick={() => setTrendDays(d)}
                              >
                                近{d}天
                              </button>
                            ))}
                          </div>
                        </div>
                        <div ref={trendElRef} className="usage-chart-box" />
                      </div>

                      <div className="usage-chart-card">
                        <div className="usage-chart-head">
                          <span className="usage-chart-title">模型 Token 占比</span>
                        </div>
                        <div ref={shareElRef} className="usage-chart-box usage-chart-box-pie" />
                      </div>
                    </div>

                    <div className="usage-block">
                      <div className="usage-block-title">缓存效率</div>
                      {usage.cacheHitTokens + usage.cacheMissTokens > 0 ? (
                        <>
                          <div className="usage-cache">
                            <div className="usage-cache-num">
                              {Math.round((usage.cacheHitTokens / (usage.cacheHitTokens + usage.cacheMissTokens)) * 100)}%
                            </div>
                            <div className="usage-cache-bar">
                              <div
                                className="usage-cache-fill"
                                style={{
                                  width: `${(usage.cacheHitTokens / (usage.cacheHitTokens + usage.cacheMissTokens)) * 100}%`
                                }}
                              />
                            </div>
                          </div>
                          <div className="usage-cache-detail">
                            命中 {usage.cacheHitTokens.toLocaleString()} · 未命中 {usage.cacheMissTokens.toLocaleString()} tokens
                          </div>
                        </>
                      ) : (
                        <p className="usage-empty-sub">当前接口未返回缓存命中数据（部分服务商不提供 prompt cache 统计）。</p>
                      )}
                    </div>

                    <div className="usage-block">
                      <div className="usage-block-title">按模型</div>
                      <div className="usage-model-list">
                        {Object.entries(usage.byModel)
                          .sort((a, b) => b[1].lastAt - a[1].lastAt)
                          .map(([model, m]) => {
                            const rate =
                              m.cacheHitTokens + m.cacheMissTokens > 0
                                ? `${Math.round((m.cacheHitTokens / (m.cacheHitTokens + m.cacheMissTokens)) * 100)}%`
                                : '—'
                            const last = new Date(m.lastAt)
                            const p2 = (n: number) => String(n).padStart(2, '0')
                            return (
                              <div className="usage-model-row" key={model}>
                                <div className="usage-model-name">{model}</div>
                                <div className="usage-model-meta">
                                  {m.calls} 次请求 · 输入 {m.promptTokens.toLocaleString()} · 输出{' '}
                                  {m.completionTokens.toLocaleString()} · 缓存 {rate} · 最近{' '}
                                  {`${p2(last.getMonth() + 1)}-${p2(last.getDate())} ${p2(last.getHours())}:${p2(last.getMinutes())}`}
                                </div>
                              </div>
                            )
                          })}
                      </div>
                    </div>

                    <div className="usage-actions">
                      <button className="btn-ghost btn-sm" onClick={refreshUsage}>
                        刷新
                      </button>
                      <button className="btn-ghost btn-sm usage-clear" onClick={clearUsage}>
                        清空统计
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
            {tab === 'profile' && (
              <>
                <div className="settings-section-title">用户信息</div>
                <p className="appearance-hint">头像与名称显示在界面左下角用户区；数据仅保存在本机。</p>

                <div className="appearance-block">
                  <div className="appearance-label">用户头像</div>
                  <div className="avatar-editor">
                    <div className="avatar-preview-wrap">
                      {userAvatar ? (
                        <img className="avatar-preview-img" src={userAvatar} alt="用户头像" />
                      ) : (
                        <span className="avatar-preview-empty profile-avatar-d-lg">👤</span>
                      )}
                    </div>
                    <div className="avatar-editor-ops">
                      <button className="btn-ghost btn-sm" onClick={() => userFileRef.current?.click()}>
                        更换头像
                      </button>
                      {userAvatar && (
                        <button className="btn-ghost btn-sm" onClick={() => setUserAvatar('')}>
                          恢复默认
                        </button>
                      )}
                      <input ref={userFileRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={onUserAvatarFile} />
                    </div>
                  </div>
                </div>

                <label className="field">
                  <span>名称</span>
                  <input value={userName} onChange={(e) => setUserName(e.target.value)} placeholder={DEFAULT_USER_NAME} maxLength={24} />
                </label>

                <label className="field">
                  <span>签名</span>
                  <textarea
                    className="field-textarea"
                    value={userBio}
                    onChange={(e) => setUserBio(e.target.value)}
                    placeholder="写一句签名，例如：潮汐之间，回声未歇……"
                    rows={3}
                    maxLength={80}
                  />
                </label>

                <div className="usage-actions">
                  <button className="btn-primary btn-sm" onClick={saveUserProfile}>
                    保存
                  </button>
                </div>

                {/* ---------- C1 关于用户的事实 ---------- */}
                <div className="prof-sec">
                  <div className="prof-sec-head">
                    <span className="prof-sec-title">关于你的事实（C1）</span>
                    <button
                      type="button"
                      className="btn-ghost btn-xs"
                      onClick={() => setUserFacts((v) => [...v, ''])}
                      disabled={userFacts.length >= 20}
                    >
                      ＋ 添加
                    </button>
                  </div>
                  <p className="prof-sec-desc">
                    每条一句，例如「在做守岸人终端项目」。会在对话时提供给守岸人参考；留空则不占任何上下文。
                  </p>
                  {userFacts.length === 0 && <p className="prof-empty">还没有添加任何事实</p>}
                  {userFacts.map((f, i) => (
                    <div className="prof-row" key={i}>
                      <input
                        className="prof-input"
                        value={f}
                        maxLength={80}
                        placeholder="例如：习惯在深夜写代码"
                        onChange={(e) =>
                          setUserFacts((v) => v.map((x, k) => (k === i ? e.target.value : x)))
                        }
                      />
                      <button
                        type="button"
                        className="btn-ghost btn-xs"
                        title="删除这条"
                        onClick={() => setUserFacts((v) => v.filter((_, k) => k !== i))}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>

                {/* ---------- C4 重要日期 ---------- */}
                <div className="prof-sec">
                  <div className="prof-sec-head">
                    <span className="prof-sec-title">重要日期（C4）</span>
                    <button
                      type="button"
                      className="btn-ghost btn-xs"
                      onClick={() =>
                        setUserDates((v) => [
                          ...v,
                          { id: `d${Date.now().toString(36)}`, label: '', date: '', yearly: true }
                        ])
                      }
                      disabled={userDates.length >= 12}
                    >
                      ＋ 添加
                    </button>
                  </div>
                  <p className="prof-sec-desc">
                    生日、纪念日、截止日等。到期当天或前 7 天，守岸人会在合适的时机自然提一句。
                    日期填 <code>M-D</code>（如 <code>3-14</code>）表示每年重复，或 <code>YYYY-M-D</code> 表示一次性。
                  </p>
                  {userDates.length === 0 && <p className="prof-empty">还没有添加任何日期</p>}
                  {userDates.map((d, i) => (
                    <div className="prof-row" key={d.id}>
                      <input
                        className="prof-input prof-input-sm"
                        value={d.label}
                        maxLength={24}
                        placeholder="名称，如 生日"
                        onChange={(e) =>
                          setUserDates((v) => v.map((x, k) => (k === i ? { ...x, label: e.target.value } : x)))
                        }
                      />
                      <input
                        className="prof-input prof-input-date"
                        value={d.date}
                        maxLength={12}
                        placeholder="3-14"
                        onChange={(e) =>
                          setUserDates((v) => v.map((x, k) => (k === i ? { ...x, date: e.target.value } : x)))
                        }
                      />
                      <label className="prof-check" title="每年重复">
                        <input
                          type="checkbox"
                          checked={d.yearly}
                          onChange={(e) =>
                            setUserDates((v) => v.map((x, k) => (k === i ? { ...x, yearly: e.target.checked } : x)))
                          }
                        />
                        每年
                      </label>
                      <button
                        type="button"
                        className="btn-ghost btn-xs"
                        title="删除这个日期"
                        onClick={() => setUserDates((v) => v.filter((_, k) => k !== i))}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>

                {/* ---------- 画像注入开关 ---------- */}
                <label className="prof-toggle">
                  <input
                    type="checkbox"
                    checked={profileEnabled}
                    onChange={(e) => setProfileEnabled(e.target.checked)}
                  />
                  <span>
                    把画像提供给守岸人
                    <em className="prof-toggle-hint">
                      （关掉后上面这些内容都不会进入对话，可省下上下文开销）
                    </em>
                  </span>
                </label>
              </>
            )}
          </div>
        </div>

        {msg && <p className="modal-msg">{msg}</p>}

        <div className="modal-actions">
          <button className="btn-ghost" onClick={onClose}>
            关闭
          </button>
          <button className="btn-primary" onClick={saveCurrentTab} disabled={saving}>
            {saving ? '保存中……' : '保存'}
          </button>
        </div>

        <ToolSettingsModal open={toolOpen} onClose={() => setToolOpen(false)} />
        <AvatarCropModal
          open={userCropOpen}
          image={userCropImage}
          onClose={() => {
            setUserCropOpen(false)
            setUserCropImage(null)
          }}
          onConfirm={onUserCropConfirm}
        />
        <AssetPickerModal
          open={splashPicker}
          kind="video"
          title="素材库 · 选择开屏视频"
          onClose={() => setSplashPicker(false)}
          onPick={(item) => {
            setSplashVideo(item.url)
            setSplashConfig({ enabled: true, video: item.url, sound: splashSound })
            setSplashPicker(false)
          }}
        />
        <AssetPickerModal
          open={bgPicker}
          kind={bgType === 'video' ? 'video' : 'image'}
          title={'素材库 · 选择背景' + (bgType === 'video' ? '视频' : '图片')}
          onClose={() => setBgPicker(false)}
          onPick={(item) => {
            setBgSource(item.url)
            setBgType(item.kind)
            pushBg({ source: item.url, type: item.kind })
            setBgPicker(false)
          }}
        />
      </div>
    </div>
  )
}

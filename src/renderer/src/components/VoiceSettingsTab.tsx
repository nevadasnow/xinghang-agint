import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { ConfigInfo } from '../../../shared/types'
import { CheckIcon, ChevronIcon, SlidersIcon, RefreshIcon } from './ModelSettingsIcons'
import { CloudIcon, CpuIcon, WaveIcon, RoleIcon, TuneIcon, CacheIcon } from './SettingsCardIcons'
import { currentDayPart } from '../utils/uiPrefs'
import { getTtsRefByRole, setTtsRefForRole, DEFAULT_TTS_REFS, getTtsRefForRole } from '../utils/ttsRefs'
import { getAgentRole, getEffectiveAgentAvatar, AGENT_ROLE_LIST } from '../utils/agentRoles'
import type { AgentRoleId } from '../utils/agentRoles'

interface Props {
  open: boolean
  current: ConfigInfo | null
  onSaved: (info: ConfigInfo) => void
  setMsg: (msg: string) => void
  visible: boolean
}

export interface VoiceSettingsTabHandle {
  saveVoice: () => void
}

/** 合成引擎卡片：图标 + 名称 + 一句话定位，替代原来的下拉选择 */
const TTS_ENGINES = [
  { id: 'local', label: 'GPT-SoVITS', desc: '本机免费、离线合成', Icon: CpuIcon },
  { id: 'mimo', label: '小米 MiMo', desc: '云端合成，音色丰富', Icon: CloudIcon },
  { id: 'indextts', label: 'IndexTTS 1.5', desc: '零样本音色克隆', Icon: CpuIcon },
  { id: 'indextts2', label: 'IndexTTS2', desc: '新一代，情感更细', Icon: CpuIcon }
] as const

const VoiceSettingsTab = forwardRef<VoiceSettingsTabHandle, Props>(function VoiceSettingsTab(
  { open, current, onSaved, setMsg, visible },
  ref
) {
  /* ---------- D1 本地语音朗读（GPT-SoVITS api_v2） ---------- */
  const [ttsURL, setTtsURL] = useState(() => current?.ttsURL ?? 'http://localhost:9872')
  const [ttsRefAudio, setTtsRefAudio] = useState(() => current?.ttsRefAudio ?? '')
  /** 每个角色的自定义参考音频（切换角色时自动应用） */
  const [refByRole, setRefByRole] = useState<Partial<Record<AgentRoleId, string>>>(() => getTtsRefByRole())
  const [ttsPromptText, setTtsPromptText] = useState(() => current?.ttsPromptText ?? '')
  /** 'idle' | 'busy' | 'ok' | 'ok-cached' | 错误文本 */
  const [ttsState, setTtsState] = useState<string>('idle')
  /** 本地语音缓存统计（同文本二次朗读秒播） */
  const [cacheCount, setCacheCount] = useState(0)
  const [cacheBytes, setCacheBytes] = useState(0)
  /* ---------- 小米 MiMo 云端 TTS ---------- */
  const [ttsProvider, setTtsProvider] = useState<'local' | 'mimo' | 'indextts' | 'indextts2'>(
    () => current?.ttsProvider ?? 'local'
  )
  const [mimoTTSKey, setMimoTTSKey] = useState(() => current?.mimoTTSKey ?? '')
  const [mimoKeyLocked, setMimoKeyLocked] = useState(() => Boolean(current?.mimoTTSKey))
  const [mimoKeyVisible, setMimoKeyVisible] = useState(true)
  const [mimoTTSModel, setMimoTTSModel] = useState(() => current?.mimoTTSModel ?? 'mimo-v2.5-tts')
  const [mimoTTSVoice, setMimoTTSVoice] = useState(() => current?.mimoTTSVoice ?? 'mimo_default')
  const [mimoTTSBaseURL, setMimoTTSBaseURL] = useState(
    () => current?.mimoTTSBaseURL ?? 'https://api.xiaomimimo.com/v1'
  )
  const [mimoStylePrompt, setMimoStylePrompt] = useState(() => current?.mimoStylePrompt ?? '')
  /* ---------- IndexTTS 本地引擎（参照 D:\shorekeeper-agent 移植） ---------- */
  const [indexttsRefAudio, setIndexttsRefAudio] = useState(() => current?.indexttsRefAudio ?? '')
  const [indexttsUseRoleRef, setIndexttsUseRoleRef] = useState<boolean>(() => current?.indexttsUseRoleRef !== false)
  const [indexttsDevice, setIndexttsDevice] = useState<'cuda' | 'cpu'>(() => current?.indexttsDevice ?? 'cuda')
  const [indexttsSpeed, setIndexttsSpeed] = useState(() => current?.indexttsSpeed ?? 1.0)
  const [indexttsPitch, setIndexttsPitch] = useState(() => current?.indexttsPitch ?? 0)
  const [indexttsVolume, setIndexttsVolume] = useState(() => current?.indexttsVolume ?? 100)
  const [indexttsSTTEnabled, setIndexttsSTTEnabled] = useState(() => current?.indexttsSTTEnabled ?? false)
  const [indexttsSTTModelDir, setIndexttsSTTModelDir] = useState(() => current?.indexttsSTTModelDir ?? '')
  const [indexStatus, setIndexStatus] = useState<{ ok: boolean; message: string } | null>(null)
  /* 1.5 引擎缺失时的下载安装 */
  const [indexInstalling, setIndexInstalling] = useState(false)
  const [indexInstallProg, setIndexInstallProg] = useState<{
    stage: 'prepare' | 'download' | 'verify' | 'extract' | 'done' | 'error'
    message: string
    percent: number
  } | null>(null)
  /* ---------- IndexTTS2 独立服务（HTTP 7860） ---------- */
  const [indextts2BaseURL, setIndextts2BaseURL] = useState(() => current?.indextts2BaseURL ?? 'http://127.0.0.1:7860')
  const [indextts2Status, setIndextts2Status] = useState<{ ok: boolean; message: string } | null>(null)
  /* IndexTTS2 缺失时的下载安装 / 服务启动 */
  const [indextts2InstalledInfo, setIndextts2InstalledInfo] = useState<{ ok: boolean; message: string } | null>(null)
  const [indextts2Installing, setIndextts2Installing] = useState(false)
  const [indextts2InstallProg, setIndextts2InstallProg] = useState<{
    stage: 'prepare' | 'repo' | 'deps' | 'weights' | 'verify' | 'start' | 'done' | 'error'
    message: string
    percent: number
  } | null>(null)
  /* IndexTTS2 情感与解码参数 */
  const [indextts2EmoMode, setIndextts2EmoMode] = useState<number>(() => current?.indextts2EmoMode ?? 0)
  const [indextts2EmoText, setIndextts2EmoText] = useState(() => current?.indextts2EmoText ?? '')
  const [indextts2EmoWeight, setIndextts2EmoWeight] = useState(() => current?.indextts2EmoWeight ?? 0.65)
  const [indextts2IntervalSilence, setIndextts2IntervalSilence] = useState(
    () => current?.indextts2IntervalSilence ?? 200
  )
  const [indextts2AdvancedOpen, setIndextts2AdvancedOpen] = useState(false)
  const [indextts2DoSample, setIndextts2DoSample] = useState<boolean>(
    () => current?.indextts2DoSample ?? true
  )
  const [indextts2Temperature, setIndextts2Temperature] = useState(
    () => current?.indextts2Temperature ?? 0.8
  )
  const [indextts2TopP, setIndextts2TopP] = useState(() => current?.indextts2TopP ?? 0.8)
  const [indextts2TopK, setIndextts2TopK] = useState(() => current?.indextts2TopK ?? 30)
  const [indextts2NumBeams, setIndextts2NumBeams] = useState(() => current?.indextts2NumBeams ?? 3)
  const [indextts2LengthPenalty, setIndextts2LengthPenalty] = useState(
    () => current?.indextts2LengthPenalty ?? 0
  )
  const [indextts2RepetitionPenalty, setIndextts2RepetitionPenalty] = useState(
    () => current?.indextts2RepetitionPenalty ?? 10
  )
  const [indextts2MaxTextTokens, setIndextts2MaxTextTokens] = useState(
    () => current?.indextts2MaxTextTokensPerSegment ?? 120
  )
  const [indextts2MaxMelTokens, setIndextts2MaxMelTokens] = useState(
    () => current?.indextts2MaxMelTokens ?? 1500
  )
  const [sttStatus, setSttStatus] = useState<{ ok: boolean; message: string } | null>(null)

  /** 把当前语音配置整份写入 config（手动「保存」与自动保存共用同一份数据） */
  function persistVoice(): Promise<ConfigInfo> {
    return window.shorekeeper.saveConfig({
      ...(current ?? {}),
      ttsURL: ttsURL.trim(),
      ttsRefAudio: ttsRefAudio.trim(),
      ttsPromptText: ttsPromptText.trim(),
      ttsProvider,
      mimoTTSKey: mimoTTSKey.trim(),
      mimoTTSModel,
      mimoTTSVoice,
      mimoTTSBaseURL: mimoTTSBaseURL.trim(),
      mimoStylePrompt: mimoStylePrompt.trim(),
      indexttsRefAudio: indexttsRefAudio.trim(),
      indexttsUseRoleRef,
      indexttsDevice,
      indexttsSpeed,
      indexttsPitch,
      indexttsVolume,
      indexttsSTTEnabled,
      indexttsSTTModelDir: indexttsSTTModelDir.trim(),
      indextts2BaseURL: indextts2BaseURL.trim().replace(/\/+$/, ''),
      indextts2EmoMode: indextts2EmoMode === 3 ? 3 : 0,
      indextts2EmoText: indextts2EmoText.trim(),
      indextts2EmoWeight,
      indextts2IntervalSilence,
      indextts2DoSample,
      indextts2Temperature,
      indextts2TopP,
      indextts2TopK,
      indextts2NumBeams,
      indextts2LengthPenalty,
      indextts2RepetitionPenalty,
      indextts2MaxTextTokensPerSegment: indextts2MaxTextTokens,
      indextts2MaxMelTokens
    })
  }

  /** 保存语音配置（手动「保存」按钮） */
  function saveVoice(): void {
    void persistVoice()
      .then((next) => {
        onSaved?.(next)
        // 保存成功：MiMo Key 锁定（后续只显示掩码，保持可用）
        if (ttsProvider === 'mimo' && mimoTTSKey.trim() && !mimoKeyLocked) {
          setMimoKeyLocked(true)
          setMimoTTSKey(next.mimoTTSKey ?? '')
        }
      })
      .then(() => setMsg('语音设置已保存到本机'))
      .catch((e: unknown) => setMsg((e as Error)?.message || '保存失败'))
  }

  /** 调节细节/文本输入即时自动保存（防抖 600ms）：切走或重开设置都不会丢 */
  const voiceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  function queueVoiceSave(): void {
    if (voiceTimerRef.current) clearTimeout(voiceTimerRef.current)
    voiceTimerRef.current = setTimeout(() => {
      voiceTimerRef.current = null
      void persistVoice()
        .then((next) => {
          onSaved?.(next)
          if (ttsProvider === 'mimo' && mimoTTSKey.trim() && !mimoKeyLocked) {
            setMimoKeyLocked(true)
            setMimoTTSKey(next.mimoTTSKey ?? '')
          }
        })
        .catch(() => {
          /* 自动保存失败静默，手动点「保存」兜底 */
        })
    }, 600)
  }

  /** 语气描述：输入即自动保存（与其它调节共用 queueVoiceSave 防抖） */
  const styleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  function onStylePromptChange(v: string): void {
    setMimoStylePrompt(v)
    queueVoiceSave()
  }
  // 注意：不在这里清理 voiceTimerRef/styleTimerRef——让防抖定时器自然触发，
  // 这样关闭设置时最后一步调节（600ms 内）也会照常落盘，不会丢失。
  // 定时器闭包捕获的是最后一次渲染的 state，即最新值。

  /** 测试 TTS 服务是否在线（GPT-SoVITS / MiMo 由主进程按配置分流；IndexTTS 走引擎状态） */
  async function testVoice(): Promise<void> {
    setTtsState('busy')
    if (ttsProvider === 'indextts') {
      const st = await window.shorekeeper.indexttsStatus()
      setTtsState(st.ok ? 'ok' : st.message || '连接失败')
      setIndexStatus(st)
      return
    }
    if (ttsProvider === 'indextts2') {
      const st = await window.shorekeeper.indextts2Status()
      setTtsState(st.ok ? 'ok' : st.message || '连接失败')
      setIndextts2Status(st)
      return
    }
    const r = await window.shorekeeper.ttsProbe()
    setTtsState(r.ok ? 'ok' : r.error || '连接失败')
  }

  /** 引擎切到 IndexTTS / IndexTTS2 时自动检测一次就绪状态 */
  useEffect(() => {
    if (ttsProvider === 'indextts') {
      void window.shorekeeper.indexttsStatus().then(setIndexStatus)
    }
    if (ttsProvider === 'indextts2') {
      void window.shorekeeper.indextts2Installed().then(setIndextts2InstalledInfo)
      void window.shorekeeper.indextts2Status().then(setIndextts2Status)
    }
  }, [ttsProvider])

  /** 订阅两个引擎的安装进度，驱动按钮旁进度条 */
  useEffect(() => {
    const off2 = window.shorekeeper.onIndextts2InstallProgress((p) => {
      setIndextts2InstallProg({ stage: p.stage, message: p.message, percent: p.percent })
      if (p.stage === 'done' || p.stage === 'error') {
        setIndextts2Installing(false)
        if (p.stage === 'done') {
          void window.shorekeeper.indextts2Installed().then(setIndextts2InstalledInfo)
          void window.shorekeeper.indextts2Status().then(setIndextts2Status)
        }
      }
    })
    const off1 = window.shorekeeper.onIndexTtsInstallProgress((p) => {
      setIndexInstallProg({ stage: p.stage, message: p.message, percent: p.percent })
      if (p.stage === 'done' || p.stage === 'error') {
        setIndexInstalling(false)
        if (p.stage === 'done') void window.shorekeeper.indexttsStatus().then(setIndexStatus)
      }
    })
    return () => {
      off2()
      off1()
    }
  }, [])

  /** 点击「下载并安装 IndexTTS2」：仓库 + 依赖 + 权重（约 10GB，需较长时间） */
  async function startIndextts2Install(): Promise<void> {
    setIndextts2Installing(true)
    setIndextts2InstallProg({ stage: 'prepare', message: '准备下载…', percent: 0 })
    try {
      await window.shorekeeper.indextts2Install()
    } catch {
      // 具体失败原因由进度事件（stage=error）带回，此处仅兜底避免覆盖
      setIndextts2InstallProg((prev) => prev ?? { stage: 'error', message: '安装失败，可稍后重试', percent: 0 })
    } finally {
      setIndextts2Installing(false)
      void window.shorekeeper.indextts2Installed().then(setIndextts2InstalledInfo)
      void window.shorekeeper.indextts2Status().then(setIndextts2Status)
    }
  }

  /** 点击「启动服务」：后台拉起 IndexTTS2（重启电脑后无需手动跑 start_server.bat） */
  async function startIndextts2Server(): Promise<void> {
    const r = await window.shorekeeper.indextts2Start()
    setIndextts2Status(r)
    setTimeout(() => {
      void window.shorekeeper.indextts2Status().then(setIndextts2Status)
    }, 3000)
  }

  /** 点击「下载并安装 IndexTTS 1.5」：分片下载 + 校验 + 解压（约 4.4GB） */
  async function startIndexTtsInstall(): Promise<void> {
    setIndexInstalling(true)
    setIndexInstallProg({ stage: 'prepare', message: '准备下载…', percent: 0 })
    try {
      await window.shorekeeper.indexttsInstall()
    } catch {
      // 具体失败原因由进度事件（stage=error）带回，此处仅兜底避免覆盖
      setIndexInstallProg((prev) => prev ?? { stage: 'error', message: '安装失败，可稍后重试', percent: 0 })
    } finally {
      setIndexInstalling(false)
      void window.shorekeeper.indexttsStatus().then(setIndexStatus)
    }
  }

  /** 选择 IndexTTS 参考音频并写回配置 */
  async function pickIndexRef(): Promise<void> {
    const next = await window.shorekeeper.indexttsPickRef()
    onSaved?.(next)
    setIndexttsRefAudio(next.indexttsRefAudio ?? '')
  }

  /** 检测 faster-whisper 模型目录 */
  async function checkStt(): Promise<void> {
    setSttStatus(await window.shorekeeper.indexttsSttStatus(indexttsSTTModelDir.trim()))
  }

  /** 刷新本地语音缓存统计 */
  async function refreshCacheStats(): Promise<void> {
    const st = await window.shorekeeper.ttsCacheStats()
    setCacheCount(st.count)
    setCacheBytes(st.bytes)
  }

  function fmtBytes(n: number): string {
    if (n < 1024) return n + ' B'
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
    return (n / 1024 / 1024).toFixed(1) + ' MB'
  }

  async function clearCache(): Promise<void> {
    await window.shorekeeper.ttsCacheClear()
    setMsg('语音缓存已清空')
    void refreshCacheStats()
  }

  /** 试听：用参考音频的文本念一句，验证音色与链路。
   *  缓存命中时秒回（同一句文本不会重新合成）；播放时应用 IndexTTS 语速/音量滑块，
   *  所以「调细节 → 再试听」能立刻听到调整效果而无需重新合成。 */
  async function previewVoice(): Promise<void> {
    setTtsState('busy')
    const r = await window.shorekeeper.ttsSpeak(ttsPromptText.trim() || '我在这里，听得到我吗？', currentDayPart())
    if (!r.ok || !r.dataUrl) {
      setTtsState(r.error || '合成失败')
      return
    }
    setTtsState(r.cached ? 'ok-cached' : 'ok')
    const a = new Audio(r.dataUrl)
    if (current?.ttsProvider === 'indextts') {
      a.playbackRate = Math.min(2, Math.max(0.5, indexttsSpeed))
      a.volume = Math.min(1, Math.max(0, indexttsVolume / 100))
    }
    void a.play().catch(() => setTtsState('播放被拒绝，请再点一次'))
  }

  /** 重新生成试听：跳过本地缓存强制重新合成（不用清空整个缓存） */
  async function rePreviewVoice(): Promise<void> {
    setTtsState('busy')
    const r = await window.shorekeeper.ttsSpeak(
      ttsPromptText.trim() || '我在这里，听得到我吗？',
      currentDayPart(),
      true
    )
    if (!r.ok || !r.dataUrl) {
      setTtsState(r.error || '合成失败')
      return
    }
    setTtsState('ok')
    const a = new Audio(r.dataUrl)
    if (current?.ttsProvider === 'indextts') {
      a.playbackRate = Math.min(2, Math.max(0.5, indexttsSpeed))
      a.volume = Math.min(1, Math.max(0, indexttsVolume / 100))
    }
    void a.play().catch(() => setTtsState('播放被拒绝，请再点一次'))
  }

  /** 选参考音频文件 */
  async function pickRef(): Promise<void> {
    const next = await window.shorekeeper.ttsPickRef()
    if (next?.ttsRefAudio) {
      setTtsRefAudio(next.ttsRefAudio)
      onSaved?.(next)
    }
  }

  /** 打开设置时只同步一次语音表单；重开或在本次打开中变更 current 不回填，
   *  避免把用户正在拖动的滑块/输入框强制覆盖。 */
  const formSyncedRef = useRef(false)
  const mimoSyncedRef = useRef(false)
  useEffect(() => {
    if (!open) {
      formSyncedRef.current = false
      mimoSyncedRef.current = false
      return
    }
    if (!current) return
    if (formSyncedRef.current) return
    formSyncedRef.current = true
    setTtsURL(current?.ttsURL ?? 'http://localhost:9872')
    setTtsRefAudio(current?.ttsRefAudio ?? '')
    setTtsPromptText(current?.ttsPromptText ?? '')
    setIndexttsRefAudio(current?.indexttsRefAudio ?? '')
    setIndexttsUseRoleRef(current?.indexttsUseRoleRef !== false)
    setIndexttsDevice(current?.indexttsDevice ?? 'cuda')
    setIndexttsSpeed(current?.indexttsSpeed ?? 1.0)
    setIndexttsPitch(current?.indexttsPitch ?? 0)
    setIndexttsVolume(current?.indexttsVolume ?? 100)
    setIndexttsSTTEnabled(current?.indexttsSTTEnabled ?? false)
    setIndexttsSTTModelDir(current?.indexttsSTTModelDir ?? '')
    if (!mimoSyncedRef.current) {
      mimoSyncedRef.current = true
      setTtsProvider(current?.ttsProvider ?? 'local')
      setMimoTTSKey(current?.mimoTTSKey ?? '')
      setMimoKeyLocked(Boolean(current?.mimoTTSKey))
      setMimoTTSModel(current?.mimoTTSModel ?? 'mimo-v2.5-tts')
      setMimoTTSVoice(current?.mimoTTSVoice ?? 'mimo_default')
      setMimoTTSBaseURL(current?.mimoTTSBaseURL ?? 'https://api.xiaomimimo.com/v1')
      setMimoStylePrompt(current?.mimoStylePrompt ?? '')
    }
    void refreshCacheStats()
  }, [open, current])

  useImperativeHandle(ref, () => ({ saveVoice }), [saveVoice])

  if (!visible) return null

  return (
    <>
      <div className="settings-section-title">语音合成</div>

      {/* 合成引擎选择：卡片网格，一眼看清四种来源 */}
      <div className="gen-card">
        <div className="gen-card-head">
          <span className="gen-card-ic"><WaveIcon /></span>
          <div className="gen-card-heading">
            <span className="gen-card-title">合成引擎</span>
            <span className="gen-card-sub">选择语音来源，下方配置会随之切换</span>
          </div>
        </div>
        <div className="gen-card-body">
          <div className="tts-engine-grid">
            {TTS_ENGINES.map((e) => {
              const EngineIcon = e.Icon
              return (
                <button
                  key={e.id}
                  type="button"
                  className={'tts-engine-card' + (ttsProvider === e.id ? ' on' : '')}
                  aria-pressed={ttsProvider === e.id}
                  onClick={() => setTtsProvider(e.id)}
                >
                  <span className="tts-engine-ic"><EngineIcon /></span>
                  <span className="tts-engine-copy">
                    <span className="tts-engine-name">{e.label}</span>
                    <span className="tts-engine-desc">{e.desc}</span>
                  </span>
                  <span className="tts-engine-check"><CheckIcon /></span>
                </button>
              )
            })}
          </div>
        </div>
      </div>

      {/* 每个角色的参考音频：切换角色时自动应用（自定义优先，留空=默认文件） */}
      <div className="gen-card">
        <div className="gen-card-head">
          <span className="gen-card-ic"><RoleIcon /></span>
          <div className="gen-card-heading">
            <span className="gen-card-title">角色参考音频</span>
            <span className="gen-card-sub">切换角色自动应用；留空则使用该角色的默认参考音频</span>
          </div>
        </div>
        <div className="gen-card-body">
      <div className="role-ref-card">
        <div className="role-ref-title-row">
          <div className="role-ref-title">按角色分别设置</div>
          <label className="switch-wrap">
            <span
              className={'switch' + (indexttsUseRoleRef ? ' on' : '')}
              onClick={() => {
                const next = !indexttsUseRoleRef
                setIndexttsUseRoleRef(next)
                if (next) {
                  // 打开时立即应用当前角色的参考音频
                  const roleRef = getTtsRefForRole(getAgentRole().id)
                  if (roleRef) setIndexttsRefAudio(roleRef)
                }
                queueVoiceSave()
              }}
            >
              <span className="switch-knob" aria-hidden="true" />
            </span>
          </label>
        </div>
        <p className="appearance-hint">
          {indexttsUseRoleRef
            ? '开启：切换角色时自动应用对应角色的参考音频。下方按当前全部角色列出，可逐个设置；留空表示使用该角色的默认参考音频。'
            : '关闭：不使用角色参考音频，改用下方「自定义参考音频」，切换角色不改变它。'}
        </p>
        {AGENT_ROLE_LIST.map((ar) => {
          const rid = ar.id
          const label = ar.name
          const avatar = getEffectiveAgentAvatar(rid)
          return (
            <div className="tts-row role-ref-row" key={rid}>
              <span
                className="role-ref-avatar"
                style={{ backgroundImage: avatar ? `url(${avatar})` : undefined }}
                aria-hidden="true"
              />
              <span className="role-ref-name">{label}</span>
              <input
                className="field-input"
                value={refByRole[rid] ?? ''}
                spellCheck={false}
                disabled={!indexttsUseRoleRef}
                placeholder={DEFAULT_TTS_REFS[rid]}
                onChange={(e) =>
                  setRefByRole((m) => ({ ...m, [rid]: e.target.value }))
                }
              />
              <button
                type="button"
                className="btn-ghost btn-sm"
                disabled={!indexttsUseRoleRef}
                onClick={async () => {
                  const next = await window.shorekeeper.ttsPickRef()
                  if (next?.ttsRefAudio) {
                    setRefByRole((m) => ({ ...m, [rid]: next.ttsRefAudio }))
                    setTtsRefForRole(rid, next.ttsRefAudio)
                    setMsg(`${label} 的参考音频已保存，切换角色时自动应用`)
                  }
                }}
              >
                浏览…
              </button>
              <button
                type="button"
                className="btn-ghost btn-sm"
                disabled={!indexttsUseRoleRef}
                onClick={() => {
                  setTtsRefForRole(rid, refByRole[rid] ?? '')
                  setMsg(`${label} 的参考音频已保存，切换角色时自动应用`)
                }}
              >
                保存
              </button>
            </div>
          )
        })}
      </div>
        </div>
      </div>

      {ttsProvider === 'mimo' ? (
        <div className="gen-card">
        <div className="gen-card-head">
          <span className="gen-card-ic"><CloudIcon /></span>
          <div className="gen-card-heading">
            <span className="gen-card-title">MiMo 云端配置</span>
            <span className="gen-card-sub">OpenAI 兼容协议；API Key 保存后自动隐藏</span>
          </div>
        </div>
        <div className="gen-card-body">
          <p className="appearance-hint">
            小米 MiMo 云端 TTS（OpenAI 兼容协议，官方文档
            mimo.mi.com/docs/zh-CN/api/audio/tts）。需要小米开放平台（platform.xiaomimimo.com）的
            API Key；TTS 系列当前限时免费。语音在云端合成，不消耗本地 GPT-SoVITS。
          </p>

          <label className="field">
            <span className="field-label">MiMo API Key</span>
            <div className="tts-row">
              <input
                className="field-input"
                type={mimoKeyVisible ? 'text' : 'password'}
                value={mimoKeyLocked ? '' : mimoTTSKey}
                spellCheck={false}
                placeholder={mimoKeyLocked ? `已配置（${mimoTTSKey || 'sk-****'}），换 Key 请点「更换」` : '粘贴小米 MiMo API Key'}
                disabled={mimoKeyLocked}
                onChange={(e) => setMimoTTSKey(e.target.value)}
              />
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={() => {
                  if (mimoKeyLocked) {
                    setMimoKeyLocked(false)
                    setMimoTTSKey('')
                  } else {
                    setMimoKeyVisible((v) => !v)
                  }
                }}
              >
                {mimoKeyLocked ? '更换' : mimoKeyVisible ? '隐藏' : '显示'}
              </button>
            </div>
          </label>
          <p className="appearance-hint">
            保存后 Key 会隐藏（只显示掩码），但一直保持可用，关窗重开也无需再填。
          </p>

          <label className="field">
            <span className="field-label">模型</span>
            <select
              className="field-input"
              value={mimoTTSModel}
              onChange={(e) => setMimoTTSModel(e.target.value)}
            >
              <option value="mimo-v2.5-tts">mimo-v2.5-tts（预置音色，无需参考音频）</option>
              <option value="mimo-v2.5-tts-voiceclone">mimo-v2.5-tts-voiceclone（克隆参考音频）</option>
            </select>
          </label>

          {mimoTTSModel === 'mimo-v2.5-tts' ? (
            <label className="field">
              <span className="field-label">预置音色</span>
              <select
                className="field-input"
                value={mimoTTSVoice}
                onChange={(e) => setMimoTTSVoice(e.target.value)}
              >
                {[
                  ['mimo_default', '默认音色'],
                  ['冰糖', '冰糖'],
                  ['茉莉', '茉莉'],
                  ['苏打', '苏打'],
                  ['白桦', '白桦'],
                  ['Mia', 'Mia'],
                  ['Chloe', 'Chloe'],
                  ['Milo', 'Milo'],
                  ['Dean', 'Dean']
                ].map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label className="field">
              <span className="field-label">克隆用的参考音频</span>
              <div className="tts-row">
                <input
                  className="field-input"
                  value={ttsRefAudio}
                  spellCheck={false}
                  placeholder="选择一段 3~10 秒、干净的 wav/mp3"
                  onChange={(e) => {
                    setTtsRefAudio(e.target.value)
                    queueVoiceSave()
                  }}
                />
                <button type="button" className="btn-ghost btn-sm" onClick={pickRef}>
                  浏览…
                </button>
              </div>
            </label>
          )}

          <label className="field">
            <span className="field-label">语气描述（可选，输入后自动保存）</span>
            <textarea
              className="field-input tts-textarea"
              value={mimoStylePrompt}
              rows={4}
              spellCheck={false}
              placeholder="例如：温柔地说，尾音轻一些；带一点叹息感；情绪更饱满"
              onChange={(e) => onStylePromptChange(e.target.value)}
            />
          </label>
          <p className="appearance-hint">
            作为风格指令传给 MiMo：克隆模式与预置音色都生效。留空时，克隆模式不带风格指令，预置音色用默认朗读风格。
          </p>

          <label className="field">
            <span className="field-label">API 地址（一般不用改）</span>
            <input
              className="field-input"
              value={mimoTTSBaseURL}
              spellCheck={false}
              placeholder="https://api.xiaomimimo.com/v1"
              onChange={(e) => setMimoTTSBaseURL(e.target.value)}
            />
          </label>
        </div>
        </div>
      ) : ttsProvider === 'indextts' ? (
        <div className="gen-card">
        <div className="gen-card-head">
          <span className="gen-card-ic"><CpuIcon /></span>
          <div className="gen-card-heading">
            <span className="gen-card-title">IndexTTS 1.5 本地引擎</span>
            <span className="gen-card-sub">零样本音色克隆；首次加载模型约 1–5 分钟</span>
          </div>
        </div>
        <div className="gen-card-body">
          <p className="appearance-hint">
            IndexTTS 1.5 本地引擎：零样本音色克隆，模型已随项目拷贝（IndexTTSRuntime）。完全离线，首次朗读会加载模型（约
            1–5 分钟），之后复用常驻进程。参考音频与运行设备来自 D:\shorekeeper-agent 同款配置。
          </p>

          <div className={'tts-state' + (indexStatus?.ok ? ' ok' : ' bad')}>
            {indexStatus?.message ?? '正在检测引擎…'}
          </div>

          {!indexStatus?.ok && (
            <div className="tts-install-box">
              <p className="appearance-hint">
                本机未检测到 IndexTTS 1.5 运行时，可点击下方按钮自动下载并安装（约 4.4GB，分片下载 + 校验 + 解压）。
              </p>
              {indexInstallProg && indexInstallProg.stage !== 'error' && (
                <div className="tts-install-progress">
                  <div className="tts-install-bar">
                    <div className="tts-install-fill" style={{ width: `${Math.max(0, Math.min(100, indexInstallProg.percent))}%` }} />
                  </div>
                  <div className="tts-install-meta">
                    <span className="tts-install-text">{indexInstallProg.message}</span>
                    <span className="tts-install-pct">{Math.round(indexInstallProg.percent)}%</span>
                  </div>
                </div>
              )}
              {indexInstallProg?.stage === 'error' && (
                <p className="tts-install-error">{indexInstallProg.message}</p>
              )}
              {!indexInstalling &&
                indexInstallProg?.stage !== 'prepare' &&
                indexInstallProg?.stage !== 'download' &&
                indexInstallProg?.stage !== 'verify' &&
                indexInstallProg?.stage !== 'extract' && (
                  <button type="button" className="btn-ghost btn-sm" onClick={() => void startIndexTtsInstall()}>
                    {indexInstallProg?.stage === 'error'
                      ? '↻ 重新下载并安装 IndexTTS 1.5 引擎'
                      : '⬇ 下载并安装 IndexTTS 1.5 引擎'}
                  </button>
                )}
              {indexInstallProg?.stage === 'error' && (
                <>
                  <p className="appearance-hint">已下载的分片会自动续传，重新安装时无需再次下载 4.4GB。</p>
                  <p className="tts-install-alt">
                    下载异常？可前往下载页手动下载后放入安装目录：{' '}
                    <a
                      href="https://github.com/ArayaTouka1/SHOREKEEPER-AGENT/releases/tag/indextts-runtime-v1.5"
                      target="_blank"
                      rel="noreferrer"
                    >
                      IndexTTS 1.5 下载页
                    </a>
                  </p>
                </>
              )}
            </div>
          )}


          <label className="field">
            <span className="field-label">参考音频（决定克隆音色，必填；开关开启时随角色）</span>
            <div className="tts-row">
              <input
                className="field-input"
                value={indexttsRefAudio}
                readOnly
                disabled={indexttsUseRoleRef}
                spellCheck={false}
                placeholder="选择 5–15 秒、单人、无背景音乐的 WAV/MP3"
              />
              <button type="button" className="btn-ghost btn-sm" onClick={() => void pickIndexRef()} disabled={indexttsUseRoleRef}>
                选择…
              </button>
            </div>
          </label>
          <p className="appearance-hint">建议 5–15 秒、单人、无背景音乐的 WAV/MP3；生成音色将模仿它。</p>

          <label className="field">
            <span className="field-label">运行设备</span>
            <select
              className="field-input"
              value={indexttsDevice}
              onChange={(e) => {
                setIndexttsDevice(e.target.value as 'cuda' | 'cpu')
                queueVoiceSave()
              }}
            >
              <option value="cuda">NVIDIA GPU（推荐）</option>
              <option value="cpu">CPU（速度很慢）</option>
            </select>
          </label>

          <div className="field">
            <span className="field-label">细节调整</span>
            <label className="field range-field">
              <span>语速：{indexttsSpeed.toFixed(2)}x</span>
              <input
                type="range"
                min={0.5}
                max={2}
                step={0.05}
                value={indexttsSpeed}
                onChange={(e) => {
                  setIndexttsSpeed(Number(e.target.value))
                  queueVoiceSave()
                }}
              />
            </label>
            <label className="field range-field">
              <span>音调：{indexttsPitch}</span>
              <input
                type="range"
                min={-50}
                max={50}
                step={1}
                value={indexttsPitch}
                onChange={(e) => {
                  setIndexttsPitch(Number(e.target.value))
                  queueVoiceSave()
                }}
              />
            </label>
            <label className="field range-field">
              <span>音量：{indexttsVolume}</span>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={indexttsVolume}
                onChange={(e) => {
                  setIndexttsVolume(Number(e.target.value))
                  queueVoiceSave()
                }}
              />
            </label>
          </div>
          <p className="appearance-hint">
            语速、音量在播放时生效；音调参数已保存，引擎 1.5 的合成接口不支持变调，仅作预留。
            以上调节输入后自动保存，切走或重开设置都不会丢。
          </p>

        </div>
        </div>
      ) : ttsProvider === 'indextts2' ? (
        <div className="gen-card">
        <div className="gen-card-head">
          <span className="gen-card-ic"><CpuIcon /></span>
          <div className="gen-card-heading">
            <span className="gen-card-title">IndexTTS2 本地服务</span>
            <span className="gen-card-sub">新一代本地引擎；情感与解码参数可细调</span>
          </div>
        </div>
        <div className="gen-card-body">
          <p className="appearance-hint">
            IndexTTS2 新一代本地服务（内置在项目 IndexTTSRuntime\IndexTTS2-studio，FastAPI HTTP
            协议）。首次使用请先下载安装（约 10GB，自动走 ModelScope / hf-mirror）；与内置 1.5
            完全独立，两套可随时切换。
          </p>

          <div className={'tts-state' + (indextts2Status?.ok ? ' ok' : ' bad')}>
            {indextts2Status?.message ?? '正在检测服务…'}
          </div>

          {indextts2InstalledInfo && !indextts2InstalledInfo.ok && (
            <div className="tts-install-box">
              <p className="appearance-hint">
                {indextts2InstalledInfo.message}。点击下方按钮将自动完成：下载仓库 → 安装 Python
                依赖（uv sync）→ 下载模型权重（约 10GB，自动走 ModelScope / hf-mirror）→ 启动服务。
              </p>
              {indextts2InstallProg && indextts2InstallProg.stage !== 'error' && (
                <div className="tts-install-progress">
                  <div className="tts-install-bar">
                    <div className="tts-install-fill" style={{ width: `${Math.max(0, Math.min(100, indextts2InstallProg.percent))}%` }} />
                  </div>
                  <div className="tts-install-meta">
                    <span className="tts-install-text">{indextts2InstallProg.message}</span>
                    <span className="tts-install-pct">{Math.round(indextts2InstallProg.percent)}%</span>
                  </div>
                </div>
              )}
              {indextts2InstallProg?.stage === 'error' && (
                <>
                  <p className="tts-install-error">{indextts2InstallProg.message}</p>
                  <p className="tts-install-alt">
                    下载异常？可前往项目页手动获取：{' '}
                    <a href="https://github.com/lfandrh/indextts2-studio" target="_blank" rel="noreferrer">
                      IndexTTS2 仓库
                    </a>
                    {' / '}
                    <a href="https://modelscope.cn/models/IndexTeam/IndexTTS-2" target="_blank" rel="noreferrer">
                      模型权重（ModelScope）
                    </a>
                  </p>
                </>
              )}
              {!indextts2Installing &&
                indextts2InstallProg?.stage !== 'prepare' &&
                indextts2InstallProg?.stage !== 'repo' &&
                indextts2InstallProg?.stage !== 'deps' &&
                indextts2InstallProg?.stage !== 'weights' &&
                indextts2InstallProg?.stage !== 'verify' &&
                indextts2InstallProg?.stage !== 'start' && (
                  <button type="button" className="btn-ghost btn-sm" onClick={() => void startIndextts2Install()}>
                    {indextts2InstallProg?.stage === 'error'
                      ? '↻ 重新下载并安装 IndexTTS2 引擎'
                      : '⬇ 下载并安装 IndexTTS2 引擎（约 10GB）'}
                  </button>
                )}
            </div>
          )}
          {indextts2InstalledInfo?.ok && !indextts2Status?.ok && (
            <div className="tts-install-box">
              <p className="appearance-hint">引擎已安装但服务未运行，点击下方按钮后台启动（重启电脑后无需手动跑 start_server.bat）。</p>
              <button type="button" className="btn-ghost btn-sm" onClick={() => void startIndextts2Server()}>
                ▶ 启动 IndexTTS2 服务
              </button>
            </div>
          )}

          <label className="field">
            <span className="field-label">服务地址</span>
            <input
              className="field-input"
              value={indextts2BaseURL}
              spellCheck={false}
              placeholder="http://127.0.0.1:7860"
              onChange={(e) => {
                setIndextts2BaseURL(e.target.value)
                queueVoiceSave()
              }}
            />
          </label>

          {/* 情感控制 */}
          <label className="field">
            <span className="field-label">情感模式</span>
            <select
              className="field-input"
              value={indextts2EmoMode}
              onChange={(e) => {
                setIndextts2EmoMode(Number(e.target.value) === 3 ? 3 : 0)
                queueVoiceSave()
              }}
            >
              <option value={0}>沿用参考音频情感（默认）</option>
              <option value={3}>用文字描述情感（Qwen 模型解析）</option>
            </select>
          </label>
          {indextts2EmoMode === 3 && (
            <label className="field">
              <span className="field-label">情感描述（如：温柔带一点忧伤）</span>
              <input
                className="field-input"
                value={indextts2EmoText}
                spellCheck={false}
                placeholder="用一句话描述想要的语气与情绪"
                onChange={(e) => {
                  setIndextts2EmoText(e.target.value)
                  queueVoiceSave()
                }}
              />
            </label>
          )}
          <label className="field range-field">
            <span>情感强度：{indextts2EmoWeight.toFixed(2)}</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={indextts2EmoWeight}
              onChange={(e) => {
                setIndextts2EmoWeight(Number(e.target.value))
                queueVoiceSave()
              }}
            />
          </label>
          <label className="field range-field">
            <span>段间停顿：{indextts2IntervalSilence}ms</span>
            <input
              type="range"
              min={10}
              max={500}
              step={10}
              value={indextts2IntervalSilence}
              onChange={(e) => {
                setIndextts2IntervalSilence(Number(e.target.value))
                queueVoiceSave()
              }}
            />
          </label>

          {/* 高级解码参数 */}
          <button
            type="button"
            className={'advanced-toggle' + (indextts2AdvancedOpen ? ' open' : '')}
            aria-expanded={indextts2AdvancedOpen}
            onClick={() => setIndextts2AdvancedOpen((v) => !v)}
          >
            <SlidersIcon />
            <span>高级参数</span>
            <ChevronIcon className="adv-chev" />
          </button>
          {indextts2AdvancedOpen && (
            <div className="advanced-box">
              <label className="field">
                <span className="field-label">启用采样（关闭=贪心，更稳定）</span>
                <select
                  className="field-input"
                  value={String(indextts2DoSample)}
                  onChange={(e) => {
                    setIndextts2DoSample(e.target.value === 'true')
                    queueVoiceSave()
                  }}
                >
                  <option value="true">采样（默认）</option>
                  <option value="false">贪心</option>
                </select>
              </label>
              <label className="field range-field">
                <span>温度：{indextts2Temperature.toFixed(2)}</span>
                <input
                  type="range"
                  min={0.1}
                  max={2}
                  step={0.05}
                  value={indextts2Temperature}
                  onChange={(e) => {
                    setIndextts2Temperature(Number(e.target.value))
                    queueVoiceSave()
                  }}
                />
              </label>
              <label className="field range-field">
                <span>top_p：{indextts2TopP.toFixed(2)}</span>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={indextts2TopP}
                  onChange={(e) => {
                    setIndextts2TopP(Number(e.target.value))
                    queueVoiceSave()
                  }}
                />
              </label>
              <label className="field">
                <span className="field-label">top_k（1–100）</span>
                <input
                  className="field-input"
                  type="number"
                  min={1}
                  max={100}
                  value={indextts2TopK}
                  onChange={(e) => {
                    setIndextts2TopK(Math.min(100, Math.max(1, Number(e.target.value) || 30)))
                    queueVoiceSave()
                  }}
                />
              </label>
              <label className="field">
                <span className="field-label">束搜索 beam 数（1–10）</span>
                <input
                  className="field-input"
                  type="number"
                  min={1}
                  max={10}
                  value={indextts2NumBeams}
                  onChange={(e) => {
                    setIndextts2NumBeams(Math.min(10, Math.max(1, Number(e.target.value) || 3)))
                    queueVoiceSave()
                  }}
                />
              </label>
              <label className="field range-field">
                <span>长度惩罚：{indextts2LengthPenalty.toFixed(2)}</span>
                <input
                  type="range"
                  min={-10}
                  max={10}
                  step={0.1}
                  value={indextts2LengthPenalty}
                  onChange={(e) => {
                    setIndextts2LengthPenalty(Number(e.target.value))
                    queueVoiceSave()
                  }}
                />
              </label>
              <label className="field range-field">
                <span>重复惩罚：{indextts2RepetitionPenalty.toFixed(2)}</span>
                <input
                  type="range"
                  min={0}
                  max={20}
                  step={0.1}
                  value={indextts2RepetitionPenalty}
                  onChange={(e) => {
                    setIndextts2RepetitionPenalty(Number(e.target.value))
                    queueVoiceSave()
                  }}
                />
              </label>
              <label className="field">
                <span className="field-label">单段文本 token 上限（20–1000）</span>
                <input
                  className="field-input"
                  type="number"
                  min={20}
                  max={1000}
                  value={indextts2MaxTextTokens}
                  onChange={(e) => {
                    setIndextts2MaxTextTokens(
                      Math.min(1000, Math.max(20, Number(e.target.value) || 120))
                    )
                    queueVoiceSave()
                  }}
                />
              </label>
              <label className="field">
                <span className="field-label">最大 mel token（100–10000，音频长度上限）</span>
                <input
                  className="field-input"
                  type="number"
                  min={100}
                  max={10000}
                  value={indextts2MaxMelTokens}
                  onChange={(e) => {
                    setIndextts2MaxMelTokens(
                      Math.min(10000, Math.max(100, Number(e.target.value) || 1500))
                    )
                    queueVoiceSave()
                  }}
                />
              </label>
              <p className="appearance-hint">
                调整后自动保存，参数变化会自动重新合成（不同参数的结果分别缓存）。
                出现电音或异常时，把这些值恢复默认即可。
              </p>
            </div>
          )}

          <p className="appearance-hint">
            参考音频复用上方「角色参考音频」与 IndexTTS 1.5
            的同一套配置，无需重复选择；切换角色时同样自动应用。
          </p>
          <p className="appearance-hint">
            引擎互斥已自动处理：切到 IndexTTS2 会停掉 1.5 常驻进程；切回 1.5
            会让服务卸载模型，避免两套模型同时占满 8GB 显存。
          </p>
        </div>
        </div>
      ) : (
        <div className="gen-card">
        <div className="gen-card-head">
          <span className="gen-card-ic"><CpuIcon /></span>
          <div className="gen-card-heading">
            <span className="gen-card-title">GPT-SoVITS 本地服务</span>
            <span className="gen-card-sub">本机合成，不经过云服务、不消耗对话 token</span>
          </div>
        </div>
        <div className="gen-card-body">
          <p className="appearance-hint">
            语音在本机合成，不经过任何云服务，也不消耗对话 token。填 GPT-SoVITS 服务地址即可：支持 WebUI（如
            http://localhost:9872）与 api_v2（如 http://127.0.0.1:9880），应用会自动识别。
          </p>

          <label className="field">
            <span className="field-label">接口地址</span>
            <input
              className="field-input"
              value={ttsURL}
              spellCheck={false}
              placeholder="http://localhost:9872"
              onChange={(e) => {
                setTtsURL(e.target.value)
                queueVoiceSave()
              }}
            />
          </label>
          <p className="appearance-hint">
            一般填 WebUI 地址（默认 http://localhost:9872）即可，无需额外启动接口；若单独跑过
            api_v2（<code>python api_v2.py -a 127.0.0.1 -p 9880</code>）也可填 9880。
          </p>

          <label className="field">
            <span className="field-label">参考音频（决定音色，必填）</span>
            <div className="tts-row">
              <input
                className="field-input"
                value={ttsRefAudio}
                spellCheck={false}
                placeholder="选择一段 3~10 秒、干净的 wav"
                onChange={(e) => {
                  setTtsRefAudio(e.target.value)
                  queueVoiceSave()
                }}
              />
              <button type="button" className="btn-ghost btn-sm" onClick={pickRef}>
                浏览…
              </button>
            </div>
          </label>
          <p className="appearance-hint">
            GPT-SoVITS 用这段音频的音色来合成；时长 3~10 秒、无背景音乐、单人说话效果最好。
          </p>

          <label className="field">
            <span className="field-label">参考音频对应的文本</span>
            <textarea
              className="field-input tts-textarea"
              value={ttsPromptText}
              rows={2}
              spellCheck={false}
              placeholder="这段音频里念的是什么，就填什么（越准音质越稳）"
              onChange={(e) => {
                setTtsPromptText(e.target.value)
                queueVoiceSave()
              }}
            />
          </label>
          <p className="appearance-hint">
            填写音频里实际说的内容能明显提升音质；留空也能合成，但可能不稳定。
          </p>
        </div>
        </div>
      )}

      {/* 试听与缓存 */}
      <div className="gen-card">
        <div className="gen-card-head">
          <span className="gen-card-ic"><TuneIcon /></span>
          <div className="gen-card-heading">
            <span className="gen-card-title">试听与缓存</span>
            <span className="gen-card-sub">测试连接、试听音色，或清空本机缓存</span>
          </div>
        </div>
        <div className="gen-card-body">
      <div className="tts-actions">
        <button type="button" className="btn-ghost btn-sm with-icon" onClick={testVoice} disabled={ttsState === 'busy'}>
          <WaveIcon />测试连接
        </button>
        <button type="button" className="btn-ghost btn-sm with-icon" onClick={previewVoice} disabled={ttsState === 'busy'}>
          <WaveIcon />试听一句
        </button>
        <button
          type="button"
          className="btn-ghost btn-sm with-icon"
          onClick={rePreviewVoice}
          disabled={ttsState === 'busy'}
          title="跳过本地缓存，强制重新合成（不用清空整个缓存）"
        >
          <RefreshIcon />重新生成
        </button>
        <button type="button" className="btn-primary btn-sm with-icon" onClick={saveVoice}>
          <CheckIcon />保存
        </button>
      </div>
      {ttsState !== 'idle' && (
        <p className={'tts-state' + (ttsState === 'ok' ? ' ok' : ttsState === 'busy' ? '' : ' bad')}>
          {ttsState === 'busy'
            ? '处理中…'
            : ttsState === 'ok'
              ? '成功（已连接）'
              : ttsState === 'ok-cached'
                ? '成功（已从本地缓存播放，未重新合成）'
                : ttsState}
        </p>
      )}

      <p className="appearance-hint">
        自动朗读的开关在标题栏的「自动朗读」胶囊上；开启后，每轮回复结束会自动朗读正文
        （代码块与 Markdown 标记会在朗读前自动去掉，界面显示不受影响）。
      </p>

      <div className="tts-cache-row">
        <span className="tts-cache-label"><CacheIcon />语音缓存：{cacheCount} 条 · {fmtBytes(cacheBytes)}（同一句话第二次点朗读秒播）</span>
        <button
          type="button"
          className="btn-ghost btn-sm"
          onClick={clearCache}
          disabled={cacheCount === 0}
        >
          清空缓存
        </button>
      </div>
        </div>
      </div>
    </>
  )
})

export default VoiceSettingsTab

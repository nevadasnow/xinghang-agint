import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ToolCatalogEntry, ToolMode } from '../../../shared/types'

interface Props {
  open: boolean
  onClose: () => void
}

type TabKey = 'work' | 'learn' | 'chat'

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'work', label: '工作 Work' },
  { key: 'learn', label: '学习 Learn' },
  { key: 'chat', label: '聊天 Chat' }
]

const RISK_LABEL: Record<string, string> = {
  safe: '安全',
  read: '读取',
  'fs-read': '读文件',
  'fs-write': '改文件',
  shell: '执行命令',
  network: '联网',
  'input-control': '控制输入',
  external_side_effect: '外部副作用'
}

/**
 * Agent 能力 · 工具开关：
 * - 模式 tab（Work/Learn/Chat）+ 每模式工具开关
 * - override 语义：overrides[toolId][mode] 显式覆盖；未覆盖时按 modes 声明（空 modes=全模式）
 * - chat 模式：chatBuiltin 内建集 + chatToolsEnabled 总开关（开启后可选工具 opt-in）
 * - 所有改动即时写入 config.json，底部按钮只负责离开，不再暗示"需要保存"。
 */
export default function ToolSettingsModal({ open, onClose }: Props) {
  const [catalog, setCatalog] = useState<ToolCatalogEntry[]>([])
  const [overrides, setOverrides] = useState<Record<string, Record<ToolMode, boolean>>>({})
  const [chatToolsEnabled, setChatToolsEnabled] = useState(false)
  const [tab, setTab] = useState<TabKey>('work')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState('')
  /** 「未接入能力」默认收起：这些工具开关永远无效，不该混在可用列表里当假按钮 */
  const [showUnavailable, setShowUnavailable] = useState(false)

  useEffect(() => {
    if (!open) return
    setMsg('')
    setLoading(true)
    Promise.all([window.shorekeeper.getToolCatalog(), window.shorekeeper.getToolOverrides(), window.shorekeeper.getConfig()])
      .then(([tools, ov, cfg]) => {
        setCatalog(tools)
        setOverrides(ov)
        setChatToolsEnabled(cfg.chatToolsEnabled)
      })
      .catch((e) => setMsg('加载工具清单失败：' + (e as Error).message))
      .finally(() => setLoading(false))
  }, [open])

  /** 工具在某个模式下的默认可见性（未覆盖时按 modes 声明） */
  const isDefaultVisible = useCallback(
    (tool: ToolCatalogEntry, mode: TabKey): boolean => {
      if (mode === 'chat') return tool.chatBuiltin
      if (tool.modes === null) return true
      return tool.modes.includes(mode)
    },
    []
  )

  /** 工具在某个模式下的开关状态（override 优先） */
  const isOn = useCallback(
    (tool: ToolCatalogEntry, mode: TabKey): boolean => {
      const ov = overrides[tool.id]
      if (ov && ov[mode] !== undefined) return ov[mode]
      return isDefaultVisible(tool, mode)
    },
    [overrides, isDefaultVisible]
  )

  /**
   * 开关在当前模式是否真正生效。
   * 聊天增强关闭时，非内置工具即使被 override 打开也不会注册给模型，
   * 因此 UI 必须显示"未生效"，否则用户会以为开关失灵。
   */
  const isEffective = useCallback(
    (tool: ToolCatalogEntry, mode: TabKey): boolean => {
      if (mode === 'chat' && !chatToolsEnabled && !tool.chatBuiltin) return false
      return isOn(tool, mode)
    },
    [chatToolsEnabled, isOn]
  )

  async function toggle(tool: ToolCatalogEntry, mode: TabKey, on: boolean) {
    setSaving(true)
    setMsg('')
    try {
      setOverrides((prev) => ({ ...prev, [tool.id]: { ...(prev[tool.id] ?? {}), [mode]: on } }))
      const r = await window.shorekeeper.setToolOverride(tool.id, mode as ToolMode, on)
      if (!r.ok) setMsg(`保存失败：${r.error ?? '未知错误'}`)
    } catch (e) {
      setMsg('保存失败：' + (e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  async function toggleChatEnabled(on: boolean) {
    setSaving(true)
    setMsg('')
    try {
      setChatToolsEnabled(on)
      const r = await window.shorekeeper.setChatToolsEnabled(on)
      if (!r.ok) setMsg(`保存失败：${r.error ?? '未知错误'}`)
    } catch (e) {
      setMsg('保存失败：' + (e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  /**
   * 所有模式都列出全部工具：被手动开启的非默认工具必须可见才能关掉。
   * 默认属于当前模式的排在前面，减少寻找成本。
   */
  const visibleTools = useMemo(() => {
    // 未接入的能力不进主列表：开关点了也没用，留在里面就是假按钮
    const active = catalog.filter((t) => !t.deprecated && !t.unavailable)
    return [...active].sort((a, b) => Number(isDefaultVisible(b, tab)) - Number(isDefaultVisible(a, tab)))
  }, [catalog, tab, isDefaultVisible])

  /** 未接入能力（单独收起展示，仅告知未来会有哪些能力） */
  const unavailableTools = useMemo(
    () => catalog.filter((t) => !t.deprecated && t.unavailable).sort((a, b) => a.name.localeCompare(b.name)),
    [catalog]
  )

  const effectiveCount = useMemo(
    () => visibleTools.filter((t) => isEffective(t, tab)).length,
    [visibleTools, isEffective, tab]
  )

  if (!open) return null

  const modeLabel = tab === 'chat' ? (chatToolsEnabled ? '内置 + 手动开启' : '仅内置') : tab === 'work' ? '工作模式' : '学习模式'
  const blockedInChat = (tool: ToolCatalogEntry) => tab === 'chat' && !chatToolsEnabled && !tool.chatBuiltin

  // 用 portal 挂到 body：本弹窗嵌在设置弹窗内部渲染，若留在原 DOM 树中，
  // 会被 .settings-full .modal-actions 的 fixed 定位规则误伤，导致「完成」按钮浮在列表上。
  return createPortal(
    <div className="modal-mask tools-mask" onClick={onClose}>
      <div className="modal modal-tools panel" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="工具开关">
        <div className="modal-head">
          <h3>Agent 能力 · 工具开关</h3>
          <button className="modal-close" onClick={onClose} aria-label="关闭弹窗">
            ✕
          </button>
        </div>

        <p className="tools-intro">
          按模式（工作 / 学习 / 聊天）管理工具可见性；「代码」工具的开关已并入工作模式。
          每次点击开关都会立即写入 <code>config.json</code> 的 <code>toolModeOverrides</code>，无需手动保存。
        </p>

        <div className="tools-tabs" role="tablist" aria-label="模式">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              className={'tools-tab' + (tab === t.key ? ' active' : '')}
              onClick={() => setTab(t.key)}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'chat' && (
          <div className="chat-enhance-row">
            <div className="chat-enhance-info">
              <span className="chat-enhance-title">聊天增强（chatToolsEnabled）</span>
              <span className="chat-enhance-desc">
                开启后，除「内置」工具外，还可把任意工具按需加入聊天模式；关闭时仅保留内置工具集，其余开关显示为未生效。
              </span>
            </div>
            <button
              className={'switch' + (chatToolsEnabled ? ' on' : '')}
              role="switch"
              aria-checked={chatToolsEnabled}
              onClick={() => toggleChatEnabled(!chatToolsEnabled)}
              disabled={saving}
              aria-label="聊天增强"
            >
              <span className="switch-knob" />
            </button>
          </div>
        )}

        <div className="tools-list-head">
          <span>
            {modeLabel} · {effectiveCount === 0 ? '全部关闭' : `${effectiveCount} / ${visibleTools.length} 个工具启用`}
          </span>
          {tab !== 'chat' && <span className="tools-list-hint">手动设置会覆盖默认模式</span>}
        </div>

        {loading ? (
          <p className="empty-hint">正在加载工具清单……</p>
        ) : visibleTools.length === 0 ? (
          <p className="empty-hint">该模式下没有可用工具。</p>
        ) : (
          <ul className="tools-list">
            {visibleTools.map((tool) => {
              const on = isOn(tool, tab)
              const effective = isEffective(tool, tab)
              const overrideActive = overrides[tool.id]?.[tab] !== undefined
              const defaultOn = isDefaultVisible(tool, tab)
              const blocked = blockedInChat(tool)
              return (
                <li key={tool.id} className={'tool-item' + (effective ? ' on' : '') + (blocked ? ' blocked' : '')}>
                  <div className="tool-main">
                    <div className="tool-name-row">
                      <span className="tool-name">{tool.name}</span>
                      {tool.chatBuiltin && <em className="tool-badge builtin">内置</em>}
                      {overrideActive && <em className="tool-badge override">手动</em>}
                      {!defaultOn && !overrideActive && <em className="tool-badge inherit">非默认</em>}
                      {blocked && on && <em className="tool-badge off">需开启增强</em>}
                      <span className={'tool-risk risk-' + tool.risk}>{RISK_LABEL[tool.risk] ?? tool.risk}</span>
                    </div>
                    <p className="tool-desc">{tool.description}</p>
                  </div>
                  <button
                    className={'switch' + (on ? ' on' : '')}
                    role="switch"
                    aria-checked={on}
                    aria-label={`${tool.name}：${on ? '开启' : '关闭'}`}
                    onClick={() => toggle(tool, tab, !on)}
                    disabled={saving || blocked}
                    title={blocked ? '请先在上方开启「聊天增强」' : undefined}
                  >
                    <span className="switch-knob" />
                  </button>
                </li>
              )
            })}
          </ul>
        )}

        {unavailableTools.length > 0 && (
          <div className="unavailable-box">
            <button
              type="button"
              className="unavailable-head"
              aria-expanded={showUnavailable}
              onClick={() => setShowUnavailable((v) => !v)}
            >
              <span>未接入的能力（{unavailableTools.length}）</span>
              <span className="unavailable-chevron">{showUnavailable ? '▾' : '▸'}</span>
            </button>
            {showUnavailable && (
              <div className="unavailable-body">
                <p className="unavailable-note">这些能力暂未接入后端，开关无效，仅列出让你知道未来会有哪些；接入前不会被模型调用。</p>
                <ul className="unavailable-list">
                  {unavailableTools.map((tool) => (
                    <li key={tool.id}>
                      <span className="tool-name">{tool.name}</span>
                      <em className="tool-badge off">未接入</em>
                      <span className="tool-desc">{tool.description}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        <p className="tools-footnote">
          「内置」= 聊天模式自动可用；「手动」= 你在此处显式覆盖了默认声明；「非默认」= 该工具默认不在此模式，可手动开启。
          未接入的能力已单独收起，不会作为可点开关出现。
        </p>

        {msg && <p className="modal-msg">{msg}</p>}

        <div className="modal-actions tools-actions">
          <span className="tools-save-hint">开关即时生效并已保存</span>
          <button type="button" className="btn-primary" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}

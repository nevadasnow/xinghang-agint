import { useCallback, useEffect, useState } from 'react'
import type { ConfigInfo, SkillMeta, ToolMode } from '../../../shared/types'
import Rail from '../components/Rail'
import Motes from '../components/Motes'
import './workspace-pages.css'

/**
 * 技能库页（左侧栏「工作区 → 技能」）。
 * 技能正文由主进程打包、对话中经 use_skill 按需加载；这里只展示元数据，
 * 并按模式切换启用状态（写入 config.skillModeOverrides，复用 config:save IPC）。
 */

const MODES: Array<{ id: ToolMode; label: string }> = [
  { id: 'chat', label: '聊天' },
  { id: 'work', label: '工作' }
]

interface Props {
  onHome: () => void
  onChat: () => void
  onTasks: () => void
  onOpenSettings: () => void
  onOpenProfile?: () => void
  onAgent: () => void
  onMemory: () => void
  onDocs: () => void
  onCommand?: () => void
}

export default function SkillsPage({ onHome, onChat, onTasks, onOpenSettings, onOpenProfile, onAgent, onMemory, onDocs, onCommand }: Props) {
  const [skills, setSkills] = useState<SkillMeta[]>([])
  const [config, setConfig] = useState<ConfigInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void Promise.all([window.shorekeeper.listSkills(), window.shorekeeper.getConfig()])
      .then(([list, cfg]) => {
        if (!alive) return
        setSkills(Array.isArray(list) ? list : [])
        setConfig(cfg)
      })
      .catch((e) => {
        if (alive) setError((e as Error)?.message ?? '加载技能列表失败。')
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => { alive = false }
  }, [])

  /** 覆盖优先；无覆盖时按技能自身声明的 modes（空数组 = 全模式） */
  const isEnabled = useCallback((skill: SkillMeta, mode: ToolMode): boolean => {
    const ov = config?.skillModeOverrides?.[skill.id]
    if (ov && ov[mode] !== undefined) return ov[mode]
    return skill.modes.length === 0 || skill.modes.includes(mode)
  }, [config])

  async function toggle(skill: SkillMeta, mode: ToolMode): Promise<void> {
    if (!config) return
    const key = `${skill.id}:${mode}`
    setSaving(key)
    setError('')
    try {
      const next = {
        ...config.skillModeOverrides,
        [skill.id]: {
          ...(config.skillModeOverrides?.[skill.id] ?? {}),
          [mode]: !isEnabled(skill, mode)
        }
      }
      // 只回传技能覆盖字段：配置里的 apiKey 是掩码，整份回传会覆盖主进程真 Key
      const updated = await window.shorekeeper.saveConfig({ skillModeOverrides: next })
      setConfig(updated)
    } catch (e) {
      setError((e as Error)?.message ?? '保存技能开关失败。')
    } finally {
      setSaving(null)
    }
  }

  return (
    <div className="skills-page-app">
      <Motes />
      <Rail
        active="skills"
        onHome={onHome}
        onChat={onChat}
        onTasks={onTasks}
        onAgent={onAgent}
        onToggleDocs={onDocs}
        onToggleMemory={onMemory}
        onSkills={() => undefined}
        onSettings={onOpenSettings}
        onOpenProfile={onOpenProfile}
        onCommand={onCommand}
      />
      <main className="page-main">
        <header className="page-head">
          <div>
            <h2 className="page-title">技能库</h2>
            <p className="page-sub">
              技能是按需加载的工作指引：对话命中时 Agent 先加载正文再执行。每个模式可独立开关，关闭后该模式既看不到技能目录，也无法调用它。
            </p>
          </div>
        </header>

        {error && <div className="skills-error">{error}</div>}

        <section className="page-card skills-page-body">
          {loading ? (
            <div className="skills-empty">正在加载技能…</div>
          ) : skills.length === 0 ? (
            <div className="skills-empty">当前没有内置技能。</div>
          ) : (
            skills.map((s) => (
              <article className="skill-row" key={s.id}>
                <div className="skill-info">
                  <div className="skill-name">
                    {s.name}
                    <code>{s.id}</code>
                  </div>
                  <p className="skill-desc">{s.description || '按技能正文执行'}</p>
                  <div className="skill-default">默认可用：{s.modes.length ? s.modes.join(' / ') : '全部模式'}</div>
                </div>
                <div className="skill-toggles">
                  {MODES.map((m) => {
                    const on = isEnabled(s, m.id)
                    return (
                      <button
                        key={m.id}
                        type="button"
                        className={'skill-toggle' + (on ? ' on' : '')}
                        disabled={saving === `${s.id}:${m.id}`}
                        onClick={() => void toggle(s, m.id)}
                        title={`${m.label}模式：${on ? '已启用，点击关闭' : '已关闭，点击启用'}`}
                      >
                        <span className="skill-toggle-dot" />
                        {m.label}
                      </button>
                    )
                  })}
                </div>
              </article>
            ))
          )}
        </section>
      </main>
    </div>
  )
}

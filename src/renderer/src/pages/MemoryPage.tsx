import { useCallback, useEffect, useState } from 'react'
import Rail from '../components/Rail'
import Motes from '../components/Motes'
import { ButterflyDefs } from '../components/ButterflySymbol'
import { getAgentRole } from '../utils/agentRoles'
import './workspace-pages.css'

interface MemoryEntry {
  id: string
  text: string
  createdAt: number
  updatedAt: number
}

/** P1 自动记忆快照（主进程 memory:getAuto 返回） */
interface AutoMemoryL2 {
  id: string
  slug?: string
  content: string
  sourceQuote?: string
  triggerText?: string
  sourceConversationId?: string
  createdAt: number
  weight: number
  status: string
  isSummary?: boolean
  conflictWith: string[]
  evidenceSnippet?: string
}

interface AutoMemorySnapshot {
  l0?: {
    preferredName: string
    occupation: string
    longTermInterests: string
    language: string
    permanentNote: string
    isPinned: boolean
    updatedAt: number
  }
  l1?: {
    recentGoals: string
    recentPreferences: string
    currentProject: string
    roundCount: number
  }
  l2?: AutoMemoryL2[]
  conflictLogs?: Array<{
    id: string
    oldL2Id: string
    newL2Id: string
    reason: string
    pair?: string
    status: string
    resolutionType?: string
    priority: string
    createdAt: number
  }>
  reflectionLogs?: Array<{ id: string; createdAt: number; type: string; summary: string; details?: string }>
}

/** L2 状态的中文标签 */
const L2_STATUS_LABEL: Record<string, string> = {
  active: '活跃',
  aging: '淡化中',
  archived: '已归档',
  superseded: '已被覆盖',
  merged: '已合并',
  clarification_needed: '待澄清'
}

const L2_STATUS_CLASS: Record<string, string> = {
  active: ' st-active',
  aging: ' st-aging',
  archived: ' st-archived',
  superseded: ' st-superseded',
  merged: ' st-merged',
  clarification_needed: ' st-clarify'
}

function fmtTime(t: number): string {
  const d = new Date(t)
  const pad = (n: number): string => (n < 10 ? `0${n}` : `${n}`)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

interface Props {
  onHome: () => void
  onChat: () => void
  onTasks: () => void
  onOpenSettings: () => void
  onOpenProfile?: () => void
  onAgent: () => void
  onDocs: () => void
  /** 侧栏「技能」：进入技能库独立页 */
  onSkills: () => void
  /** 左下角「命令」：打开命令面板 */
  onCommand?: () => void
}

/** 记忆库独立页（左侧栏「工作区 → 记忆库」）：手写记忆条目，对话时自动注入给 agent */
export default function MemoryPage({ onHome, onChat, onTasks, onOpenSettings, onOpenProfile, onAgent, onDocs, onSkills, onCommand }: Props) {
  const [entries, setEntries] = useState<MemoryEntry[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  /* P1 自动记忆快照 */
  const [auto, setAuto] = useState<AutoMemorySnapshot | null>(null)
  const [autoError, setAutoError] = useState('')
  const [showLogs, setShowLogs] = useState(false)
  const [l2Busy, setL2Busy] = useState<string | null>(null)

  const refreshAuto = useCallback(async () => {
    try {
      const r = await window.shorekeeper.memoryGetAuto()
      if (r.ok) {
        setAuto({
          l0: r.l0,
          l1: r.l1,
          l2: r.l2 ?? [],
          conflictLogs: r.conflictLogs ?? [],
          reflectionLogs: r.reflectionLogs ?? []
        })
        setAutoError('')
      } else {
        setAutoError(r.error ?? '读取自动记忆失败。')
      }
    } catch (e) {
      setAutoError((e as Error)?.message ?? '读取自动记忆失败。')
    }
  }, [])

  const refresh = useCallback(async () => {
    try {
      const r = await window.shorekeeper.memoryList()
      if (r.ok) setEntries(r.entries ?? [])
      else setError(r.error ?? '读取失败。')
    } catch (e) {
      setError((e as Error)?.message ?? '读取失败。')
    }
  }, [])

  useEffect(() => {
    void refresh()
    void refreshAuto()
  }, [refresh, refreshAuto])

  async function removeL2(id: string): Promise<void> {
    setL2Busy(id)
    try {
      const r = await window.shorekeeper.memoryDeleteL2(id)
      if (r.ok) void refreshAuto()
      else setAutoError('删除失败，请重试。')
    } catch (e) {
      setAutoError((e as Error)?.message ?? '删除失败。')
    } finally {
      setL2Busy(null)
    }
  }

  async function add(): Promise<void> {
    const text = draft.trim()
    if (!text) return
    setBusy(true)
    setError('')
    try {
      const r = await window.shorekeeper.memoryAdd(text)
      if (r.ok) {
        setEntries(r.entries ?? [])
        setDraft('')
      } else {
        setError(r.error ?? '添加失败。')
      }
    } catch (e) {
      setError((e as Error)?.message ?? '添加失败。')
    } finally {
      setBusy(false)
    }
  }

  async function saveEdit(): Promise<void> {
    if (!editing) return
    const text = editing.text.trim()
    if (!text) return
    setBusy(true)
    setError('')
    try {
      const r = await window.shorekeeper.memoryUpdate(editing.id, text)
      if (r.ok) {
        setEntries(r.entries ?? [])
        setEditing(null)
      } else {
        setError(r.error ?? '保存失败。')
      }
    } catch (e) {
      setError((e as Error)?.message ?? '保存失败。')
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: string): Promise<void> {
    setBusy(true)
    setError('')
    try {
      const r = await window.shorekeeper.memoryDelete(id)
      if (r.ok) setEntries(r.entries ?? [])
      else setError(r.error ?? '删除失败。')
    } catch (e) {
      setError((e as Error)?.message ?? '删除失败。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="memory-page-app">
      <ButterflyDefs />
      <Motes />
      <Rail
        active="memory"
        onHome={onHome}
        onChat={onChat}
        onTasks={onTasks}
        onAgent={onAgent}
        onToggleDocs={onDocs}
        onToggleMemory={() => undefined}
        onSkills={onSkills}
        onSettings={onOpenSettings}
        onOpenProfile={onOpenProfile}
        onCommand={onCommand}
      />
      <main className="page-main">
        <header className="page-head">
          <div>
            <h2 className="page-title">记忆库</h2>
            <p className="page-sub">
              {getAgentRole().name}会记住这里的碎片，并在后续对话中自然提到（最多注入 12 条 · 每条 200 字）。仅保存在本地。
            </p>
          </div>
        </header>

        {/* P1 自动记忆（对话自动积累） */}
        <section className="page-card memory-page-auto">
          <div className="memory-auto-head">
            <div className="memory-auto-title">自动记忆</div>
            <span className="memory-auto-tag">对话自动积累 · 全局共享 · 设置内可关</span>
          </div>
          {autoError && <div className="doc-error">{autoError}</div>}

          {!auto ? (
            <p className="doc-empty-desc">加载中……</p>
          ) : !auto.l2 || auto.l2.length === 0 ? (
            <div className="doc-empty">
              <div className="doc-empty-glyph" aria-hidden="true">
                ✦
              </div>
              <p className="doc-empty-title">还没有自动记忆</p>
              <p className="doc-empty-desc">
                对话中会自动沉淀画像、近况与记忆片段。可在「设置 → 记忆自动积累」调整开关与提取频率。
              </p>
            </div>
          ) : (
            <>
              {/* L0 / L1 画像与近况 */}
              {((auto.l0 && (auto.l0.preferredName || auto.l0.occupation || auto.l0.longTermInterests || auto.l0.permanentNote)) ||
                (auto.l1 && (auto.l1.recentGoals || auto.l1.recentPreferences || auto.l1.currentProject))) && (
                <div className="memory-auto-facts">
                  <div className="memory-auto-fact-card">
                    <div className="memory-auto-fact-title">画像（长期）</div>
                    {auto.l0 && (
                      <div className="memory-auto-fact-grid">
                        {auto.l0.preferredName && <span className="memory-auto-fact-pill"><b>称呼</b> {auto.l0.preferredName}</span>}
                        {auto.l0.occupation && <span className="memory-auto-fact-pill"><b>职业</b> {auto.l0.occupation}</span>}
                        {auto.l0.longTermInterests && <span className="memory-auto-fact-pill"><b>兴趣</b> {auto.l0.longTermInterests}</span>}
                        {auto.l0.language && <span className="memory-auto-fact-pill"><b>语言</b> {auto.l0.language}</span>}
                        {auto.l0.permanentNote && <span className="memory-auto-fact-pill"><b>备注</b> {auto.l0.permanentNote}</span>}
                      </div>
                    )}
                  </div>
                  <div className="memory-auto-fact-card">
                    <div className="memory-auto-fact-title">近况（当前）</div>
                    {auto.l1 && (
                      <div className="memory-auto-fact-grid">
                        {auto.l1.recentGoals && <span className="memory-auto-fact-pill"><b>目标</b> {auto.l1.recentGoals}</span>}
                        {auto.l1.recentPreferences && <span className="memory-auto-fact-pill"><b>偏好</b> {auto.l1.recentPreferences}</span>}
                        {auto.l1.currentProject && <span className="memory-auto-fact-pill"><b>项目</b> {auto.l1.currentProject}</span>}
                      </div>
                    )}
                    {typeof auto.l1?.roundCount === 'number' && (
                      <div className="memory-auto-fact-round">已累计 {auto.l1.roundCount} 轮对话</div>
                    )}
                  </div>
                </div>
              )}

              {/* L2 记忆片段 */}
              <div className="memory-auto-list">
                {auto.l2.map((m) => (
                  <div key={m.id} className={'memory-auto-item' + (m.conflictWith && m.conflictWith.length > 0 ? ' has-conflict' : '')}>
                    <div className="memory-auto-item-top">
                      {m.slug && <span className="memory-auto-item-slug">{m.slug}</span>}
                      <span className={'memory-auto-item-st' + (L2_STATUS_CLASS[m.status] ?? '')}>
                        {L2_STATUS_LABEL[m.status] ?? m.status}
                      </span>
                      {m.isSummary && <span className="memory-auto-item-summary">合并摘要</span>}
                      {m.conflictWith && m.conflictWith.length > 0 && (
                        <span className="memory-auto-item-conflict">冲突中</span>
                      )}
                    </div>
                    <div className="memory-auto-item-content">{m.content}</div>
                    {m.sourceQuote && <div className="memory-auto-item-quote">原文：「{m.sourceQuote}」</div>}
                    <div className="memory-auto-item-foot">
                      <span className="memory-item-time">记于 {fmtTime(m.createdAt)}</span>
                      <span className="memory-item-time">权重 {m.weight}</span>
                      <span className="memory-item-actions">
                        <button
                          type="button"
                          className="memory-btn danger"
                          onClick={() => void removeL2(m.id)}
                          disabled={l2Busy === m.id}
                          title="删除这条自动记忆"
                        >
                          {l2Busy === m.id ? '删除中…' : '删除'}
                        </button>
                      </span>
                    </div>
                  </div>
                ))}
              </div>

              {/* 冲突 / 回顾日志 */}
              <button type="button" className="memory-auto-logs-toggle" onClick={() => setShowLogs(!showLogs)}>
                {showLogs ? '收起' : '展开'}冲突与回顾日志
                {(auto.conflictLogs && auto.conflictLogs.length > 0) || (auto.reflectionLogs && auto.reflectionLogs.length > 0)
                  ? `（${(auto.conflictLogs ?? []).length + (auto.reflectionLogs ?? []).length}）`
                  : ''}
              </button>
              {showLogs && (
                <div className="memory-auto-logs">
                  {(auto.conflictLogs ?? []).map((c) => (
                    <div key={c.id} className="memory-auto-log">
                      <span className="memory-auto-log-type">冲突</span>
                      <span className="memory-auto-log-text">
                        {c.reason}
                        {c.pair ? `（矛盾词：${c.pair}）` : ''}
                        {c.resolutionType ? ` → ${c.resolutionType}` : ''}
                      </span>
                      <span className="memory-auto-log-time">{fmtTime(c.createdAt)}</span>
                    </div>
                  ))}
                  {(auto.reflectionLogs ?? []).map((r) => (
                    <div key={r.id} className="memory-auto-log">
                      <span className="memory-auto-log-type">回顾</span>
                      <span className="memory-auto-log-text">{r.summary}</span>
                      <span className="memory-auto-log-time">{fmtTime(r.createdAt)}</span>
                    </div>
                  ))}
                  {(auto.conflictLogs ?? []).length === 0 && (auto.reflectionLogs ?? []).length === 0 && (
                    <p className="doc-empty-desc">还没有日志。</p>
                  )}
                </div>
              )}
            </>
          )}
        </section>

        <section className="page-card memory-page-body">
          {error && <div className="doc-error">{error}</div>}

          {/* 添加区 */}
          <div className="memory-add">
            <textarea
              className="memory-add-input"
              placeholder="写一条想让她记住的事，例如：我最近在准备驾照科目一，怕记不住交规…"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={3}
            />
            <button type="button" className="memory-add-btn" onClick={() => void add()} disabled={busy || !draft.trim()}>
              记下来
            </button>
          </div>

          {/* 列表 */}
          <div className="memory-list">
            {entries.length === 0 ? (
              <div className="doc-empty">
                <div className="doc-empty-glyph" aria-hidden="true">
                  ♒
                </div>
                <p className="doc-empty-title">记忆还是空的</p>
                <p className="doc-empty-desc">在上面写一条，之后每次对话她都会带着这份记忆。</p>
              </div>
            ) : (
              entries.map((m) => (
                <div key={m.id} className="memory-item">
                  {editing && editing.id === m.id ? (
                    <div className="memory-edit">
                      <textarea
                        className="memory-edit-input"
                        value={editing.text}
                        onChange={(e) => setEditing({ id: m.id, text: e.target.value })}
                        rows={3}
                      />
                      <div className="memory-edit-actions">
                        <button
                          type="button"
                          className="memory-btn"
                          onClick={() => void saveEdit()}
                          disabled={busy || !editing.text.trim()}
                        >
                          保存
                        </button>
                        <button type="button" className="memory-btn ghost" onClick={() => setEditing(null)} disabled={busy}>
                          取消
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="memory-item-text">{m.text}</div>
                      <div className="memory-item-foot">
                        <span className="memory-item-time">记于 {fmtTime(m.createdAt)}</span>
                        {m.updatedAt !== m.createdAt && (
                          <span className="memory-item-time">· 改于 {fmtTime(m.updatedAt)}</span>
                        )}
                        <span className="memory-item-actions">
                          <button
                            type="button"
                            className="memory-btn"
                            onClick={() => setEditing({ id: m.id, text: m.text })}
                            title="编辑"
                          >
                            编辑
                          </button>
                          <button type="button" className="memory-btn danger" onClick={() => void remove(m.id)} title="删除">
                            删除
                          </button>
                        </span>
                      </div>
                    </>
                  )}
                </div>
              ))
            )}
          </div>

          <p className="doc-footnote">数据文件：userData/memory.json，可随时删除重置。</p>
        </section>
      </main>
    </div>
  )
}

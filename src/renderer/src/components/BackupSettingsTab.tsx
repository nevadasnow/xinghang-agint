/**
 * 设置 · 常规页的「数据备份」区块（独立组件，避免继续膨胀 SettingsModal）。
 *
 * 流程：
 *   导出 → 主进程打包所有 JSON（剔除 API Key）→ 用户选保存位置
 *   恢复 → 选存档 → 预览摘要 → 二次确认（明确"会覆盖现有数据"）→ 恢复
 *         主进程在写回前自动快照当前数据到 userData/backups/，失败可回滚。
 */

import { useCallback, useEffect, useState } from 'react'

interface Preview {
  ok: boolean
  count?: number
  names?: string[]
  exportedAt?: number
  appVersion?: string
  error?: string
}

interface RestoreResult {
  ok: boolean
  restored: string[]
  snapshotDir?: string
  error?: string
}

const FILE_LABEL: Record<string, string> = {
  'data.json': '会话 / 项目 / 分组 / 任务',
  'config.json': '模型配置与偏好（不含密钥）',
  'memory.json': '长期记忆',
  'rag-docs.json': '知识库文档',
  'proactive.json': '主动关怀设置',
  'reminders.json': '定时提醒',
  'ledger.json': '记账数据',
  'token-usage.json': '用量统计'
}

export default function BackupSettingsTab() {
  const [inspect, setInspect] = useState<{ dir: string; files: Array<{ name: string; bytes: number }> } | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [pendingPath, setPendingPath] = useState<string | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)

  const refresh = useCallback(() => {
    void window.shorekeeper.backupInspect().then(setInspect).catch(() => setInspect(null))
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  async function doExport() {
    setBusy(true)
    setMsg('')
    try {
      const r = await window.shorekeeper.backupExport()
      if (r.canceled) setMsg('已取消导出')
      else if (r.ok) setMsg(`已导出 ${r.bytes ?? 0} 字节到：${r.path}`)
      else setMsg('导出失败：' + (r.error ?? '未知错误'))
    } catch (e) {
      setMsg('导出失败：' + (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function pickAndPreview() {
    setBusy(true)
    setMsg('')
    setPreview(null)
    try {
      const picked = await window.shorekeeper.backupPickArchive()
      if (picked.canceled || !picked.path) {
        setPendingPath(null)
        setMsg('已取消选择')
        return
      }
      const p = await window.shorekeeper.backupPreview(picked.path)
      setPreview(p)
      setPendingPath(p.ok ? picked.path : null)
      if (!p.ok) setMsg('存档校验失败：' + (p.error ?? '未知错误'))
    } catch (e) {
      setMsg('读取存档失败：' + (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function confirmRestore() {
    if (!pendingPath) return
    setBusy(true)
    setMsg('')
    try {
      const r: RestoreResult = await window.shorekeeper.backupRestore(pendingPath)
      if (r.ok) {
        setMsg(`已恢复 ${r.restored.length} 个文件。恢复前快照：${r.snapshotDir ?? '未知'}`)
        setPendingPath(null)
        setPreview(null)
        refresh()
      } else {
        setMsg('恢复失败：' + (r.error ?? '未知错误') + (r.snapshotDir ? `（快照：${r.snapshotDir}）` : ''))
      }
    } catch (e) {
      setMsg('恢复失败：' + (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const totalBytes = inspect?.files.reduce((sum, f) => sum + f.bytes, 0) ?? 0

  return (
    <>
      <div className="settings-section-title gen-spacer">数据备份与恢复</div>
      <p className="appearance-hint">
        导出会把会话、记忆、文档、任务等打包成一个 JSON 存档。
        <strong>存档不含 API Key</strong>——密钥绑定本机、无法随存档迁移，恢复后请在「模型设置」中重新填写。
        恢复前会自动把当前数据快照到 <code>backups/</code> 目录。
      </p>

      <div className="backup-status">
        当前数据：{inspect ? `${inspect.files.length} 个文件 · ${(totalBytes / 1024).toFixed(1)} KB` : '读取中……'}
      </div>
      <div className="backup-actions">
        <button type="button" className="btn-ghost btn-sm" onClick={() => void doExport()} disabled={busy}>
          导出备份
        </button>
        <button type="button" className="btn-ghost btn-sm" onClick={() => void pickAndPreview()} disabled={busy}>
          选择存档以恢复
        </button>
      </div>

      {preview?.ok && (
        <div className="backup-preview" role="region" aria-label="存档摘要">
          <div className="backup-preview-title">
            存档包含 {preview.count} 个文件
            {preview.appVersion ? ` · 来自 v${preview.appVersion}` : ''}
            {preview.exportedAt ? ` · ${new Date(preview.exportedAt).toLocaleString('zh-CN')}` : ''}
          </div>
          <ul className="backup-preview-list">
            {(preview.names ?? []).map((name) => (
              <li key={name}>{FILE_LABEL[name] ?? name}</li>
            ))}
          </ul>
          <p className="backup-warning">
            恢复会用存档内容<strong>覆盖</strong>上表中的现有数据；当前数据会先自动快照。此操作不可在应用内撤销。
          </p>
          <div className="backup-actions">
            <button type="button" className="btn-primary btn-sm" onClick={() => void confirmRestore()} disabled={busy}>
              {busy ? '恢复中……' : '确认恢复'}
            </button>
            <button type="button" className="btn-ghost btn-sm" onClick={() => { setPendingPath(null); setPreview(null) }} disabled={busy}>
              取消
            </button>
          </div>
        </div>
      )}

      {msg && <p className="settings-feedback">{msg}</p>}
    </>
  )
}

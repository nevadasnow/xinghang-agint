/**
 * 备份/恢复装配层：负责磁盘读写与对话框，纯逻辑交给 backup-core（供评测复用）。
 *
 * 恢复流程（数据安全优先）：
 *   1. 解析并校验存档 → 2. 把当前 userData 里的 JSON 文件复制到快照目录
 *   3. 逐文件写回（config.json 走凭据合并）→ 4. 任一步失败则报告快照位置供手动回滚
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import {
  BACKUP_FILES,
  buildBackupArchive,
  isBackupFileName,
  mergeConfigOnRestore,
  parseBackupArchive,
  snapshotDirName,
  type BackupArchive,
  type BackupFileName
} from './backup-core'

const userDataDir = (): string => app.getPath('userData')
const snapshotRoot = (): string => join(userDataDir(), 'backups')

export interface BackupInfo {
  dir: string
  files: Array<{ name: string; bytes: number }>
}

/** 列出当前可备份的文件（不存在的不列出） */
export function inspectBackupFiles(): BackupInfo {
  const dir = userDataDir()
  const files: Array<{ name: string; bytes: number }> = []
  for (const name of BACKUP_FILES) {
    const p = join(dir, name)
    if (existsSync(p)) {
      try {
        files.push({ name, bytes: readFileSync(p).length })
      } catch {
        /* 读不到就跳过，不阻断备份 */
      }
    }
  }
  return { dir, files }
}

/** 生成存档文本（不含凭据） */
export function createBackupText(appVersion: string): string {
  const dir = userDataDir()
  const payload: Record<string, string> = {}
  for (const name of BACKUP_FILES) {
    const p = join(dir, name)
    if (!existsSync(p)) continue
    try {
      payload[name] = readFileSync(p, 'utf-8')
    } catch {
      /* 跳过无法读取的文件 */
    }
  }
  return buildBackupArchive(payload, { exportedAt: Date.now(), appVersion })
}

export interface RestoreResult {
  ok: boolean
  restored: string[]
  snapshotDir?: string
  error?: string
}

/**
 * 从存档文本恢复。调用方必须先向用户二次确认（此函数本身不做 UI 确认）。
 * 写回前对现有数据做快照，失败时 snapshotDir 指向可手动回滚的目录。
 */
export function restoreFromText(text: string): RestoreResult {
  const parsed = parseBackupArchive(text)
  if (!parsed.ok || !parsed.data) return { ok: false, restored: [], error: parsed.error ?? '存档解析失败' }
  const archive: BackupArchive = parsed.data
  const dir = userDataDir()

  // 1) 快照现状：只复制当前存在的数据文件
  const snap = join(snapshotRoot(), snapshotDirName(Date.now()))
  try {
    mkdirSync(snap, { recursive: true })
    for (const name of BACKUP_FILES) {
      const p = join(dir, name)
      if (existsSync(p)) copyFileSync(p, join(snap, name))
    }
  } catch (e) {
    return { ok: false, restored: [], error: `无法创建恢复前快照，已中止：${(e as Error).message}` }
  }

  // 2) 逐文件写回；config.json 特殊处理：合并本机凭据
  const restored: string[] = []
  try {
    for (const name of Object.keys(archive.files) as BackupFileName[]) {
      if (!isBackupFileName(name)) continue
      const content = archive.files[name]
      if (typeof content !== 'string') continue
      const target = join(dir, name)
      if (name === 'config.json' && existsSync(target)) {
        const currentRaw = readFileSync(target, 'utf-8')
        writeFileSync(target, mergeConfigOnRestore(currentRaw, content), 'utf-8')
      } else {
        mkdirSync(dir, { recursive: true })
        writeFileSync(target, content, 'utf-8')
      }
      restored.push(name)
    }
  } catch (e) {
    return {
      ok: false,
      restored,
      snapshotDir: snap,
      error: `恢复中断，已写入 ${restored.length} 个文件；可从快照回滚：${snap}（${(e as Error).message}）`
    }
  }

  return { ok: true, restored, snapshotDir: snap }
}

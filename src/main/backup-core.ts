/**
 * 备份/恢复的纯逻辑内核（不依赖 Electron，生产与评测共用）。
 *
 * 安全约定：
 * 1) 存档会被用户复制、分享、上传，因此绝不写入 API Key 等凭据；
 * 2) 磁盘上的 Key 是 safeStorage 加密串（DPAPI/Keychain），换机本就解不开，
 *    恢复时用本机当前值填补，避免把旧机密文带进来导致"配置看似有 Key 却解不开"；
 * 3) 存档内的文件名走白名单，杜绝路径穿越（../../ 之类）。
 */

export const BACKUP_FORMAT = 'xinghai-companion-backup'
export const BACKUP_SCHEMA_VERSION = 1

/** 纳入备份的数据文件（均为 userData 根下的 JSON；tts-cache 可重建，排除） */
export const BACKUP_FILES = [
  'data.json',
  'config.json',
  'memory.json',
  'rag-docs.json',
  'proactive.json',
  'reminders.json',
  'ledger.json',
  'token-usage.json'
] as const

export type BackupFileName = (typeof BACKUP_FILES)[number]

export interface BackupArchive {
  format: typeof BACKUP_FORMAT
  schemaVersion: number
  exportedAt: number
  appVersion: string
  /** 文件名 → 原始 JSON 文本（config.json 已剔除凭据） */
  files: Partial<Record<BackupFileName, string>>
}

export interface ParseResult<T> {
  ok: boolean
  data?: T
  error?: string
}

/** 凭据字段：导出置空、恢复时从本机补回 */
const SECRET_FIELDS = ['apiKey', 'mimoTTSKey', 'memoryApiKey'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 白名单判断：只允许 BACKUP_FILES 中的确切文件名 */
export function isBackupFileName(name: string): name is BackupFileName {
  return (BACKUP_FILES as readonly string[]).includes(name)
}

/**
 * 剔除配置里的凭据，用于导出。
 * - 顶层 apiKey / mimoTTSKey / memoryApiKey 置空
 * - profiles[].apiKey 置空（保留 id/name/model 等，恢复后用户重新填 Key）
 */
export function sanitizeConfigForBackup(rawText: string): string {
  try {
    const parsed: unknown = JSON.parse(rawText)
    if (!isRecord(parsed)) return rawText
    const safe: Record<string, unknown> = { ...parsed }
    for (const key of SECRET_FIELDS) {
      if (key in safe) safe[key] = ''
    }
    if (Array.isArray(safe.profiles)) {
      safe.profiles = safe.profiles.map((p) => (isRecord(p) ? { ...p, apiKey: '' } : p))
    }
    return JSON.stringify(safe, null, 2)
  } catch {
    // 不是合法 JSON（损坏/旧格式）就原样保留，交由恢复端按文件逐项校验
    return rawText
  }
}

/**
 * 恢复配置：把存档里的非凭据字段与本机当前凭据合并。
 * 存档里的凭据（已被 sanitize 置空）一律不覆盖本机值。
 */
export function mergeConfigOnRestore(currentRawText: string, restoredRawText: string): string {
  let current: Record<string, unknown> = {}
  let restored: Record<string, unknown> = {}
  try {
    const c: unknown = JSON.parse(currentRawText)
    if (isRecord(c)) current = c
  } catch {
    /* 本机配置损坏：用存档的非凭据内容兜底 */
  }
  try {
    const r: unknown = JSON.parse(restoredRawText)
    if (isRecord(r)) restored = r
  } catch {
    return currentRawText // 存档配置非法，保留本机不动
  }
  const merged: Record<string, unknown> = { ...restored }
  for (const key of SECRET_FIELDS) {
    if (typeof current[key] === 'string' && (current[key] as string).length > 0 && !restored[key]) {
      merged[key] = current[key]
    }
  }
  if (Array.isArray(restored.profiles)) {
    const currentProfiles = Array.isArray(current.profiles) ? current.profiles : []
    merged.profiles = (restored.profiles as unknown[]).map((p) => {
      if (!isRecord(p) || p.apiKey) return p
      const old = currentProfiles.find((c) => isRecord(c) && c.id === p.id)
      return old && isRecord(old) && typeof old.apiKey === 'string' && old.apiKey.length > 0
        ? { ...p, apiKey: old.apiKey }
        : p
    })
  }
  return JSON.stringify(merged, null, 2)
}

/** 构造存档文本。files 里的键会被白名单过滤，未知键直接丢弃。 */
export function buildBackupArchive(
  files: Record<string, string>,
  meta: { exportedAt: number; appVersion: string }
): string {
  const safeFiles: Partial<Record<BackupFileName, string>> = {}
  for (const [name, content] of Object.entries(files)) {
    if (!isBackupFileName(name)) continue
    safeFiles[name] = name === 'config.json' ? sanitizeConfigForBackup(content) : content
  }
  const archive: BackupArchive = {
    format: BACKUP_FORMAT,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: meta.exportedAt,
    appVersion: meta.appVersion,
    files: safeFiles
  }
  return JSON.stringify(archive, null, 2)
}

/** 解析并校验存档：格式/版本/文件白名单全部通过才返回数据 */
export function parseBackupArchive(text: string): ParseResult<BackupArchive> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, error: '存档不是合法的 JSON 文件' }
  }
  if (!isRecord(parsed)) return { ok: false, error: '存档格式不正确' }
  if (parsed.format !== BACKUP_FORMAT) return { ok: false, error: '这不是星海陪伴终端的存档文件' }
  if (parsed.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    return { ok: false, error: `存档版本不兼容（需要 v${BACKUP_SCHEMA_VERSION}，实际 ${String(parsed.schemaVersion)}）` }
  }
  if (!isRecord(parsed.files)) return { ok: false, error: '存档缺少数据内容' }
  const safeFiles: Partial<Record<BackupFileName, string>> = {}
  for (const [name, content] of Object.entries(parsed.files)) {
    if (!isBackupFileName(name)) continue // 忽略未知键，杜绝路径穿越
    if (typeof content !== 'string') return { ok: false, error: `存档内 ${name} 内容损坏` }
    safeFiles[name] = content
  }
  if (Object.keys(safeFiles).length === 0) return { ok: false, error: '存档内没有可恢复的数据' }
  return {
    ok: true,
    data: {
      format: BACKUP_FORMAT,
      schemaVersion: BACKUP_SCHEMA_VERSION,
      exportedAt: typeof parsed.exportedAt === 'number' ? parsed.exportedAt : 0,
      appVersion: typeof parsed.appVersion === 'string' ? parsed.appVersion : '',
      files: safeFiles
    }
  }
}

/** 恢复前的现状快照名称（本地目录，供回滚） */
export function snapshotDirName(nowMs: number): string {
  const d = new Date(nowMs)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `pre-restore-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

/** 给设置页展示的存档摘要（不含任何文件内容） */
export function describeArchive(archive: BackupArchive): { count: number; names: string[]; exportedAt: number; appVersion: string } {
  const names = Object.keys(archive.files)
  return {
    count: names.length,
    names,
    exportedAt: archive.exportedAt,
    appVersion: archive.appVersion
  }
}

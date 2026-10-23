import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'

/**
 * 记忆库（E0：Agent 记忆 + P1：记忆自动积累）
 *
 * E0（手动记忆）：用户在记忆库面板里手动维护的记忆条目，每次对话注入 system prompt。
 * P1（自动积累）：对话中自动沉淀「关于用户的事」，三层结构：
 *   - L0 画像：用户稳定身份（称呼/职业/长期兴趣/语言/备注），白名单字段、门槛高
 *   - L1 近况：近期目标 / 近期偏好 / 当前项目，随时被更新替换
 *   - L2 片段：具体事件、经历、局部偏好、情绪背景，量大走 BM25 检索按需注入
 *   自动写入由 memory-scheduler 按轮次触发 judge 提取（见 memory-judge.ts / memory-scheduler.ts）。
 *
 * 数据保存在本地 userData/memory.json（schemaVersion 2）：
 *   { schemaVersion, l0, l1, l2, entries, conflictLogs, reflectionLogs }
 * 旧版 { entries } 首次读取时自动迁移（备份原文件），手动记忆原样保留。
 */

export interface MemoryEntry {
  id: string
  text: string
  createdAt: number
  updatedAt: number
}

export interface MemoryStore {
  entries: MemoryEntry[]
}

export interface MemoryResult {
  ok: boolean
  entries?: MemoryEntry[]
  error?: string
}

export function memoryFilePath(): string {
  return join(app.getPath('userData'), 'memory.json')
}

export function loadMemory(): MemoryStore {
  return { entries: loadMemoryV2().entries }
}

function saveMemory(store: MemoryStore): void {
  const full = loadMemoryV2()
  full.entries = store.entries
  saveMemoryV2(full)
}

export function listMemory(): MemoryEntry[] {
  const st = loadMemory()
  // 最新编辑的排前面，方便扫读
  return [...st.entries].sort((a, b) => b.updatedAt - a.updatedAt)
}

export function addMemory(text: string): MemoryResult {
  const clean = (text ?? '').trim()
  if (!clean) return { ok: false, error: '记忆内容不能为空。' }
  const st = loadMemory()
  const now = Date.now()
  const entry: MemoryEntry = { id: `mem-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`, text: clean, createdAt: now, updatedAt: now }
  st.entries.push(entry)
  saveMemory(st)
  return { ok: true, entries: listMemory() }
}

export function updateMemory(id: string, text: string): MemoryResult {
  const clean = (text ?? '').trim()
  if (!clean) return { ok: false, error: '记忆内容不能为空。' }
  const st = loadMemory()
  const e = st.entries.find((x) => x.id === id)
  if (!e) return { ok: false, error: '记忆条目不存在。' }
  e.text = clean
  e.updatedAt = Date.now()
  saveMemory(st)
  return { ok: true, entries: listMemory() }
}

export function deleteMemory(id: string): MemoryResult {
  const st = loadMemory()
  st.entries = st.entries.filter((x) => x.id !== id)
  saveMemory(st)
  return { ok: true, entries: listMemory() }
}

/** 记忆库注入上限：最多注入 12 条、每条 200 字，防止挤占上下文 */
const MEMORY_BLOCK_MAX = 12
const MEMORY_CHAR_MAX = 200

/**
 * 渲染记忆块。空记忆返回空串（不占 token）。
 * 措辞刻意与画像块区分：画像 = 用户自述的事实，记忆 = agent 记住的事，
 * 且明确要求「提到但不复述、不主动揭底」，避免 agent 把记忆当履历背出来。
 */
export function renderMemoryBlock(): string {
  const list = listMemory()
    .filter((m) => m && typeof m.text === 'string' && m.text.trim())
    .slice(0, MEMORY_BLOCK_MAX)
    .map((m) => m.text.trim().slice(0, MEMORY_CHAR_MAX))
  if (list.length === 0) return ''
  return [
    '# 你记得的事（记忆库）',
    ...list.map((t, i) => `${i + 1}. ${t}`),
    '',
    '用法：这些是你在过往陪伴中记住的碎片。当话题相关时可以自然提到，帮助延续默契；',
    '但不要整段复述，也不要在不相关的时候主动罗列，更不要把记忆内容当作用户当前说的话。',
    '如果用户这次说的与记忆冲突，以用户这次说的为准。'
  ].join('\n')
}

/* ------------------------------------------------------------------
   P1：记忆自动积累（schema v2）
   ------------------------------------------------------------------ */

export const MEMORY_SCHEMA_VERSION = 2

export type L2Status = 'active' | 'aging' | 'archived' | 'superseded' | 'merged'

export interface MemoryL0 {
  preferredName: string
  occupation: string
  longTermInterests: string
  language: string
  permanentNote: string
  /** true 时锁定，禁止自动写入 */
  isPinned: boolean
  updatedAt: number
}

export interface MemoryL1 {
  recentGoals: string
  recentPreferences: string
  currentProject: string
  /** 累计对话轮数（调度计数用，跨会话累积） */
  roundCount: number
}

export interface MemoryL2 {
  id: string
  /** L2 精炼标题（≤20 字，仅中文/字母/数字/_/-），作检索块名 */
  slug?: string
  content: string
  /** 原文对话片段（≤500 字） */
  sourceQuote?: string
  /** 用户原话短引文 */
  triggerText?: string
  sourceConversationId?: string
  createdAt: number
  /** 召回权重：≥30 active / ≥10 aging / <10 archived */
  weight: number
  status: L2Status
  /** true = 压缩生成的总结条目（M2 用） */
  isSummary?: boolean
  /** 冲突的另一条 l2 id（M2 用） */
  conflictWith: string[]
  /** 冲突证据原文片段 */
  evidenceSnippet?: string
}

/** 冲突记录（M2：本地词法检测与 resolver 共用） */
export interface ConflictLogEntry {
  id: string
  oldL2Id: string
  newL2Id: string
  /** 检测来源：local=本地词法 / resolver=LLM 判定 */
  detector: 'local' | 'resolver'
  reason: 'contradiction' | 'correction'
  /** 命中的矛盾词对（如「喜欢↔不喜欢」） */
  pair?: string
  /** old/new 证据原文片段 */
  evidenceOld?: string
  evidenceNew?: string
  status: 'queued' | 'resolved' | 'clarification_needed' | 'dismissed'
  /** resolver 判定结果（resolved 后写） */
  resolutionType?: 'unrelated' | 'context_difference' | 'preference_evolution' | 'direct_conflict' | 'uncertain'
  priority: 'high' | 'normal' | 'idle'
  createdAt: number
  resolvedAt?: number
}

export interface ReflectionLogEntry {
  id: string
  createdAt: number
  type: string
  summary: string
  details?: string
}

export interface MemoryStoreV2 extends MemoryStore {
  schemaVersion: number
  l0: MemoryL0
  l1: MemoryL1
  l2: MemoryL2[]
  conflictLogs: ConflictLogEntry[]
  reflectionLogs: ReflectionLogEntry[]
}

/** L0 字段白名单（照 Cyrene L0_FIELD_DESCRIPTIONS 的精简版） */
export const L0_FIELDS = ['preferredName', 'occupation', 'longTermInterests', 'language', 'permanentNote'] as const
/** L1 字段白名单 */
export const L1_FIELDS = ['recentGoals', 'recentPreferences', 'currentProject'] as const

/** L2 条数上限：超出按权重归档最旧（仍在文件里，但不再参与检索） */
const MAX_L2 = 500

function createDefaultV2(): MemoryStoreV2 {
  return {
    schemaVersion: MEMORY_SCHEMA_VERSION,
    l0: { preferredName: '', occupation: '', longTermInterests: '', language: '', permanentNote: '', isPinned: false, updatedAt: 0 },
    l1: { recentGoals: '', recentPreferences: '', currentProject: '', roundCount: 0 },
    l2: [],
    entries: [],
    conflictLogs: [],
    reflectionLogs: []
  }
}

function isValidL2(m: unknown): m is MemoryL2 {
  if (!m || typeof m !== 'object') return false
  const x = m as Partial<MemoryL2>
  return typeof x.id === 'string' && typeof x.content === 'string' && x.content.trim().length > 0
}

/** 宽松校验冲突日志（兼容旧数据与未知结构） */
function isValidConflictLog(m: unknown): m is ConflictLogEntry {
  if (!m || typeof m !== 'object') return false
  const x = m as Partial<ConflictLogEntry>
  return typeof x.id === 'string' && typeof x.oldL2Id === 'string' && typeof x.newL2Id === 'string'
}

function isValidL0(m: unknown): m is MemoryL0 {  if (!m || typeof m !== 'object') return false
  const x = m as Partial<MemoryL0>
  return (
    typeof x.preferredName === 'string' &&
    typeof x.occupation === 'string' &&
    typeof x.longTermInterests === 'string' &&
    typeof x.language === 'string' &&
    typeof x.permanentNote === 'string'
  )
}

/** 旧版 { entries } → v2（备份原文件后写回，entries 原样保留） */
function migrateV1(raw: Partial<MemoryStoreV2>): MemoryStoreV2 {
  const v2 = createDefaultV2()
  v2.entries = Array.isArray(raw.entries)
    ? raw.entries.filter((e): e is MemoryEntry => Boolean(e && typeof e.id === 'string' && typeof e.text === 'string'))
    : []
  try {
    const p = memoryFilePath()
    if (existsSync(p)) {
      const backup = `${p}.bak-v1-${Date.now()}`
      copyFileSync(p, backup)
      console.log('[memory] schema v1 → v2 迁移，已备份:', backup)
    }
  } catch (e) {
    console.warn('[memory] 迁移备份失败:', (e as Error)?.message)
  }
  saveMemoryV2(v2)
  return v2
}

export function loadMemoryV2(): MemoryStoreV2 {
  const p = memoryFilePath()
  try {
    if (!existsSync(p)) return createDefaultV2()
    const raw = JSON.parse(readFileSync(p, 'utf-8')) as Partial<MemoryStoreV2>
    if (raw.schemaVersion !== MEMORY_SCHEMA_VERSION) return migrateV1(raw)
    const def = createDefaultV2()
    return {
      schemaVersion: MEMORY_SCHEMA_VERSION,
      l0: isValidL0(raw.l0) ? { ...def.l0, ...raw.l0 } : def.l0,
      l1: raw.l1 && typeof raw.l1 === 'object' ? { ...def.l1, ...(raw.l1 as Partial<MemoryL1>) } : def.l1,
      l2: Array.isArray(raw.l2) ? raw.l2.filter(isValidL2) : [],
      entries: Array.isArray(raw.entries)
        ? raw.entries.filter((e): e is MemoryEntry => Boolean(e && typeof e.id === 'string' && typeof e.text === 'string'))
        : [],
      conflictLogs: Array.isArray(raw.conflictLogs) ? raw.conflictLogs.filter(isValidConflictLog) : [],
      reflectionLogs: Array.isArray(raw.reflectionLogs)
        ? raw.reflectionLogs.filter(
            (r): r is ReflectionLogEntry =>
              Boolean(r && typeof r === 'object' && typeof (r as Partial<ReflectionLogEntry>).id === 'string')
          )
        : []
    }
  } catch {
    return createDefaultV2()
  }
}

function saveMemoryV2(store: MemoryStoreV2): void {
  const p = memoryFilePath()
  try {
    mkdirSync(dirname(p), { recursive: true })
    // 无 BOM、紧凑 JSON，与 data.json 的写入规范保持一致
    writeFileSync(p, JSON.stringify(store), 'utf-8')
  } catch (e) {
    console.error('[memory] 写入失败:', (e as Error)?.message)
  }
}

/** 供 memory-decay 等模块直接写回（内部统一走 v2 结构） */
export function writeMemoryV2(store: MemoryStoreV2): void {
  saveMemoryV2(store)
}

/** L0：读取画像 */
export function getL0(): MemoryL0 {
  return loadMemoryV2().l0
}

/** L0：更新单个字段（自动写入门槛由调用方校验；空值忽略） */
export function upsertL0Field(field: (typeof L0_FIELDS)[number], value: string): void {
  const st = loadMemoryV2()
  const clean = (value ?? '').trim().slice(0, 200)
  if (!clean) return
  ;(st.l0 as unknown as Record<string, unknown>)[field] = clean
  st.l0.updatedAt = Date.now()
  saveMemoryV2(st)
}

/** L1：读取近况 */
export function getL1(): MemoryL1 {
  return loadMemoryV2().l1
}

/** L1：覆盖单个字段（空值忽略） */
export function replaceL1Field(field: (typeof L1_FIELDS)[number], value: string): void {
  const st = loadMemoryV2()
  const clean = (value ?? '').trim().slice(0, 200)
  if (!clean) return
  ;(st.l1 as unknown as Record<string, unknown>)[field] = clean
  saveMemoryV2(st)
}

/** L1：累计轮数 +1，返回新值（调度计数用） */
export function bumpRoundCount(): number {
  const st = loadMemoryV2()
  const next = Number(st.l1.roundCount) + 1
  st.l1.roundCount = next
  saveMemoryV2(st)
  return next
}

/** L2：全部片段（含归档；检索方自行过滤 status） */
export function getAutoL2(): MemoryL2[] {
  return loadMemoryV2().l2
}

/** L2：新增一条自动记忆（初始 weight=30 active，超出上限按权重归档最旧） */
export function addL2Memory(input: {
  content: string
  slug?: string
  sourceQuote?: string
  triggerText?: string
  sourceConversationId?: string
  /** true = 压缩生成的总结条目（compress 事务用） */
  isSummary?: boolean
}): MemoryL2 {
  const st = loadMemoryV2()
  const content = (input.content ?? '').trim().slice(0, 500)
  if (!content) throw new Error('记忆内容不能为空。')
  const mem: MemoryL2 = {
    id: `l2_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    content,
    createdAt: Date.now(),
    weight: 30,
    status: 'active',
    conflictWith: [],
    isSummary: Boolean(input.isSummary)
  }
  if (input.slug && typeof input.slug === 'string') mem.slug = input.slug.trim().slice(0, 20)
  if (input.sourceQuote && typeof input.sourceQuote === 'string') mem.sourceQuote = input.sourceQuote.trim().slice(0, 500)
  if (input.triggerText && typeof input.triggerText === 'string') mem.triggerText = input.triggerText.trim().slice(0, 120)
  if (input.sourceConversationId && typeof input.sourceConversationId === 'string') mem.sourceConversationId = input.sourceConversationId
  st.l2.push(mem)
  if (st.l2.length > MAX_L2) {
    // 按 weight 降序（同权重新者优先保留），超出上限的归档
    const sorted = st.l2
      .map((m, i) => ({ m, i }))
      .sort((a, b) => b.m.weight - a.m.weight || b.m.createdAt - a.m.createdAt || a.i - b.i)
    for (const { m } of sorted.slice(MAX_L2)) {
      m.status = 'archived'
    }
  }
  saveMemoryV2(st)
  return mem
}

/** L2：按 id 取单条（M2 冲突/压缩用） */
export function getL2ById(id: string): MemoryL2 | undefined {
  return loadMemoryV2().l2.find((m) => m.id === id)
}

/** L2：批量改状态（返回实际改动的 id 列表） */
export function updateL2Status(ids: string[], status: MemoryL2['status']): string[] {
  if (!Array.isArray(ids) || ids.length === 0) return []
  const st = loadMemoryV2()
  const changed: string[] = []
  for (const m of st.l2) {
    if (ids.includes(m.id) && m.status !== status) {
      m.status = status
      changed.push(m.id)
    }
  }
  if (changed.length > 0) saveMemoryV2(st)
  return changed
}

/** L2：给条目打冲突标记（写入冲突的另一方 id 与证据；返回是否真的改了） */
export function markL2Conflict(memoryId: string, conflictWithId: string, evidenceSnippet?: string): boolean {
  const st = loadMemoryV2()
  const m = st.l2.find((x) => x.id === memoryId)
  if (!m) return false
  if (!m.conflictWith.includes(conflictWithId)) m.conflictWith.push(conflictWithId)
  if (evidenceSnippet && typeof evidenceSnippet === 'string') m.evidenceSnippet = evidenceSnippet.trim().slice(0, 300)
  // 冲突双方中，旧条目降为 aging（不再满权重参与检索，等待 resolver 判定）
  const old = st.l2.find((x) => x.id === conflictWithId)
  if (old && (old.status === 'active' || old.status === 'aging') && old.status !== 'aging') old.status = 'aging'
  if (!old?.conflictWith.includes(memoryId)) old?.conflictWith.push(memoryId)
  saveMemoryV2(st)
  return true
}

/** 冲突双方解除标记（resolver 判定「无关/语境不同」时用）；返回是否真的清掉了 */
export function clearL2Conflict(memoryId: string, otherId: string): boolean {
  const st = loadMemoryV2()
  const m = st.l2.find((x) => x.id === memoryId)
  if (!m) return false
  const before = m.conflictWith.length
  m.conflictWith = m.conflictWith.filter((id) => id !== otherId)
  const old = st.l2.find((x) => x.id === otherId)
  if (old) old.conflictWith = (old.conflictWith ?? []).filter((id) => id !== memoryId)
  saveMemoryV2(st)
  return m.conflictWith.length !== before
}

/** 冲突日志：读取（新→旧） */
export function listConflictLogs(limit = 100): ConflictLogEntry[] {
  return loadMemoryV2()
    .conflictLogs.slice()
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit)
}

/** 冲突日志：追加（上限 100 条） */
export function appendConflictLog(entry: Omit<ConflictLogEntry, 'id' | 'createdAt'>): ConflictLogEntry {
  const st = loadMemoryV2()
  const log: ConflictLogEntry = {
    id: `conf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    createdAt: Date.now(),
    ...entry
  }
  if (!Array.isArray(st.conflictLogs)) st.conflictLogs = []
  st.conflictLogs.push(log)
  if (st.conflictLogs.length > 100) st.conflictLogs = st.conflictLogs.slice(-100)
  saveMemoryV2(st)
  return log
}

/** 冲突日志：按 id 更新状态/判定结果 */
export function updateConflictLog(id: string, patch: Partial<Pick<ConflictLogEntry, 'status' | 'resolutionType' | 'resolvedAt' | 'priority'>>): boolean {
  const st = loadMemoryV2()
  const log = st.conflictLogs.find((x) => x.id === id)
  if (!log) return false
  Object.assign(log, patch)
  saveMemoryV2(st)
  return true
}

/** 冲突日志：全部（不截断，resolver 用） */
export function getAllConflictLogs(): ConflictLogEntry[] {
  return loadMemoryV2().conflictLogs
}

/** L2：删除一条（返回是否真的删掉） */
export function deleteL2Memory(id: string): boolean {
  const st = loadMemoryV2()
  const before = st.l2.length
  st.l2 = st.l2.filter((m) => m.id !== id)
  if (st.l2.length === before) return false
  saveMemoryV2(st)
  return true
}

/** L2：追加回顾/压缩日志（上限 50 条） */
export function appendReflectionLog(entry: { type: string; summary: string; details?: string }): void {
  const st = loadMemoryV2()
  if (!Array.isArray(st.reflectionLogs)) st.reflectionLogs = []
  st.reflectionLogs.push({ id: `ref_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, createdAt: Date.now(), ...entry })
  if (st.reflectionLogs.length > 50) st.reflectionLogs = st.reflectionLogs.slice(-50)
  saveMemoryV2(st)
}

/** 回顾/压缩日志：读取（新→旧） */
export function getReflectionLogs(limit = 50): ReflectionLogEntry[] {
  return loadMemoryV2()
    .reflectionLogs.slice()
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit)
}

/** 清空全部自动记忆（l0/l1/l2 + 冲突/回顾日志；手动 entries 原样保留）。二次确认在 UI 层做。 */
export function clearAutoMemory(): { ok: true; cleared: number } {
  const st = loadMemoryV2()
  const cleared = st.l2.length
  st.l0 = createDefaultV2().l0
  st.l1 = createDefaultV2().l1
  st.l2 = []
  st.conflictLogs = []
  st.reflectionLogs = []
  saveMemoryV2(st)
  console.log(`[memory] 清空自动记忆：${cleared} 条 L2 与画像/近况/日志已重置`)
  return { ok: true, cleared }
}

/**
 * 渲染自动积累的画像/近况块（L0 + L1，每字段 ≤200 字，固定小体积）。
 * 空返回空串（不占 token）。L2 片段不进全量，走 BM25 检索按需注入（见 rag.ts）。
 * 措辞沿用 E0 约束：提到但不复述、不主动罗列、与用户当次说法冲突以用户为准。
 */
export function renderMemoryAutoBlock(): string {
  const { l0, l1 } = loadMemoryV2()
  const fields: Array<[string, string]> = [
    ['称呼', l0.preferredName],
    ['职业', l0.occupation],
    ['长期兴趣', l0.longTermInterests],
    ['常用语言', l0.language],
    ['备注', l0.permanentNote],
    ['最近目标', l1.recentGoals],
    ['近期偏好', l1.recentPreferences],
    ['当前项目', l1.currentProject]
  ]
  const lines: string[] = []
  for (const [k, v] of fields) {
    const clean = (v ?? '').trim().slice(0, 200)
    if (clean) lines.push(`${k}：${clean}`)
  }
  if (lines.length === 0) return ''
  return [
    '# 你记得的关于用户（自动积累画像与近况）',
    ...lines,
    '',
    '用法：这些是陪伴中自动积累的关于用户的稳定信息与近期状态。话题相关时自然引用；',
    '不确定或与用户这次说的冲突时，以用户这次说的为准。不要整段复述，也不要主动罗列。'
  ].join('\n')
}

import { statSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import { listMemory, getAutoL2 } from './memory'
import { dataFilePath, listSessions } from './store'
import { chunkText, makeCandidate, rankRagCandidates, type RagCandidate } from './rag-core'

/**
 * 轻量 RAG（本地检索增强，纯本地、无外部依赖）
 *
 * 职责：把「记忆库条目 + 上传文件内容 + 历史对话」做成一个可检索的资料库，
 * 每次对话按当前用户问题做 BM25 相关性检索，只把命中的片段注入
 * system prompt（见 renderRagBlock / index.ts 的 runChatStream），
 * 而不是像以前那样把全部记忆和全部文件全量塞进上下文。
 *
 * 历史对话（P0）：来自 store 的已保存会话，检索时排除当前会话（避免把
 * 「刚说过的话」当回忆），带时间衰减（越旧权重越低），只索引最近
 * MAX_HISTORY_DAYS 天的会话，避免索引无限膨胀。
 *
 * 人设提示词（prompts/* 的 soul/harness/identity/system/styles/worldbook）
 * 不经过检索，始终全量注入——角色扮演的根基不受任何影响。
 *
 * 数据仅保存在本地 userData/rag-docs.json（文件内容库），不经过网络。
 */

export interface RagDocBlock {
  src: 'memory' | 'memory2' | 'file' | 'history'
  name: string
  text: string
}

/** 每个来源的 topK：记忆 5 条 + 文件 5 块 + 历史 5 块，宁可少而准 */
const MEM_K = 5
const FILE_K = 5
const HISTORY_K = 5
/** 检索命中后单块注入上限（字符） */
const BLOCK_INJECT_MAX = 240
/** 历史会话只索引最近 90 天，避免索引无限膨胀 */
const MAX_HISTORY_DAYS = 90
/** 每个会话最多取最近 100 条消息进索引 */
const MAX_MSGS_PER_SESSION = 100
/** 时间衰减半衰期（天）：每过 14 天，历史命中得分衰减一半 */
const DECAY_HALF_LIFE_DAYS = 14

interface StoredDoc {
  name: string
  content: string
  addedAt: number
}

interface RagStore {
  docs: StoredDoc[]
}

function storePath(): string {
  return join(app.getPath('userData'), 'rag-docs.json')
}

function loadDocs(): RagStore {
  const p = storePath()
  try {
    if (!existsSync(p)) return { docs: [] }
    const raw = JSON.parse(readFileSync(p, 'utf-8')) as Partial<RagStore>
    if (!Array.isArray(raw.docs)) return { docs: [] }
    return { docs: raw.docs.filter((d) => d && typeof d.name === 'string' && typeof d.content === 'string') }
  } catch {
    return { docs: [] }
  }
}

/** 落盘结果必须回传：磁盘满/权限不足时不能让用户以为「入库成功」 */
function saveDocs(store: RagStore): { ok: boolean; error?: string } {
  const p = storePath()
  try {
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, JSON.stringify(store), 'utf-8')
    return { ok: true }
  } catch (e) {
    const error = (e as Error)?.message ?? '未知写入错误'
    console.error('[rag] 文档库写入失败:', error)
    return { ok: false, error: `资料库写入失败：${error}` }
  }
}

/** 上传文件入库（同名覆盖，保留一份最新内容） */
export function saveDocument(name: string, content: string): { ok: boolean; error?: string } {
  const cleanName = (name ?? '').trim()
  const clean = (content ?? '').trim()
  if (!cleanName) return { ok: false, error: '文件名为空。' }
  if (!clean) return { ok: false, error: '文件内容为空。' }
  const st = loadDocs()
  const idx = st.docs.findIndex((d) => d.name === cleanName)
  if (idx >= 0) st.docs[idx] = { name: cleanName, content: clean, addedAt: Date.now() }
  else st.docs.push({ name: cleanName, content: clean, addedAt: Date.now() })
  return saveDocs(st)
}

/** 删除文件（用户移除附件后不再参与检索） */
export function removeDocument(name: string): { ok: boolean; error?: string } {
  const clean = (name ?? '').trim()
  if (!clean) return { ok: true }
  const st = loadDocs()
  st.docs = st.docs.filter((d) => d.name !== clean)
  return saveDocs(st)
}

/** 当前资料库中的文件名列表（供 UI/排查看） */
export function listDocuments(): string[] {
  return loadDocs().docs.map((d) => d.name)
}

/** 文件内容长度（供展示） */
export function documentSize(name: string): number {
  return loadDocs().docs.find((d) => d.name === name)?.content.length ?? 0
}

/** 历史索引缓存：data.json 的 mtime 未变时复用（避免每轮全量 parse + tokenize） */
let historyCache: { mtimeMs: number; blocks: RagCandidate[] } | null = null

/**
 * P1 注入去重：同一自动记忆片段 10 分钟内不重复注入（上限 20 条），
 * 避免同一 L2 在连续对话里反复刷屏（TTL 10min，超时后重新允许注入）。
 */
const INJECT_DEDUP_TTL_MS = 10 * 60 * 1000
const INJECT_DEDUP_MAX = 20
let recentInjected: { id: string; at: number }[] = []

function isRecentlyInjected(id: string): boolean {
  const now = Date.now()
  recentInjected = recentInjected.filter((x) => now - x.at < INJECT_DEDUP_TTL_MS)
  return recentInjected.some((x) => x.id === id)
}

function markInjected(id: string): void {
  const now = Date.now()
  recentInjected = recentInjected.filter((x) => now - x.at < INJECT_DEDUP_TTL_MS)
  recentInjected = recentInjected.filter((x) => x.id !== id)
  recentInjected.push({ id, at: now })
  if (recentInjected.length > INJECT_DEDUP_MAX) recentInjected = recentInjected.slice(-INJECT_DEDUP_MAX)
}

/** 构建历史对话索引块：全部会话（不含排除），带时间衰减；由 retrieveRelevant 按当前会话过滤 */
function buildHistoryBlocks(): RagCandidate[] {
  const blocks: RagCandidate[] = []
  const now = Date.now()
  const cutoff = now - MAX_HISTORY_DAYS * 86_400_000
  const halfLife = DECAY_HALF_LIFE_DAYS * 86_400_000
  for (const s of listSessions()) {
    const updated = typeof s.updatedAt === 'number' ? s.updatedAt : now
    if (updated < cutoff) continue
    const decay = Math.pow(0.5, Math.max(0, now - updated) / halfLife)
    const msgs = Array.isArray(s.messages) ? s.messages : []
    const recent = msgs.length > MAX_MSGS_PER_SESSION ? msgs.slice(-MAX_MSGS_PER_SESSION) : msgs
    for (const m of recent) {
      if (m.role !== 'user' && m.role !== 'assistant') continue
      const text = typeof m.content === 'string' ? m.content.trim() : ''
      if (!text) continue
      const block = makeCandidate('history', s.title || '历史会话', text, { decay, sessionId: s.id })
      if (block.len === 0) continue
      blocks.push(block)
    }
  }
  return blocks
}

/**
 * 检索：以用户最近一条消息为 query，分别对记忆条目、文件块、历史对话做
 * BM25 打分，各自取 topK，合并返回（附来源标签）。
 * @param opts.excludeSessionId 排除的会话 id（当前会话），避免把刚说过的话当回忆
 */
export function retrieveRelevant(
  query: string,
  memK = MEM_K,
  fileK = FILE_K,
  opts?: { excludeSessionId?: string; historyK?: number }
): RagDocBlock[] {
  const q = (query ?? '').trim()
  if (!q) return []

  // 记忆条目：手动记忆每条一块
  const memBlocks: RagCandidate[] = listMemory()
    .filter((m) => m && typeof m.text === 'string' && m.text.trim())
    .map((m) => makeCandidate('memory', m.id, m.text.trim()))

  // P1 自动记忆（L2 片段）：仅 active/aging 参与检索，weight 折算检索衰减（30→1.0 / 10→0.5 / 0→0.2）；
  // 10 分钟内注入过的片段跳过（注入去重）
  const l2Blocks: RagCandidate[] = getAutoL2()
    .filter((m) => (m.status === 'active' || m.status === 'aging') && m.content && m.content.trim())
    .filter((m) => !isRecentlyInjected(m.id))
    .map((m) => makeCandidate('memory2', m.slug || m.id, m.content.trim(), {
      decay: Math.max(0.2, Math.min(1, m.weight / 30)),
      refId: m.id
    }))

  // 文件：每个文件切块
  const fileBlocks: RagCandidate[] = []
  for (const d of loadDocs().docs) {
    for (const chunk of chunkText(d.content)) {
      fileBlocks.push(makeCandidate('file', d.name, chunk))
    }
  }

  // 历史对话：按 data.json 的 mtime 缓存索引，文件没变就复用，
  // 避免每轮全量 parse + tokenize 363 条消息
  const historyBlocks = (() => {
    let mtimeMs = 0
    try {
      mtimeMs = statSync(dataFilePath()).mtimeMs
    } catch {
      mtimeMs = 0
    }
    if (!historyCache || historyCache.mtimeMs !== mtimeMs) {
      historyCache = { mtimeMs, blocks: buildHistoryBlocks() }
    }
    const exclude = opts?.excludeSessionId
    return exclude
      ? historyCache.blocks.filter((b) => b.sessionId !== exclude)
      : historyCache.blocks
  })()

  // 打分/分来源 topK 全在纯函数核心里（与评测共用），这里只负责取数与裁剪注入长度
  const hits = rankRagCandidates<RagCandidate>(
    [...memBlocks, ...l2Blocks, ...fileBlocks, ...historyBlocks],
    q,
    { excludeSessionId: opts?.excludeSessionId, memK, fileK, historyK: opts?.historyK ?? HISTORY_K }
  )
  // 命中注入的自动记忆片段记入去重（10 分钟内不再重复注入）
  for (const h of hits) {
    if (h.block.refId) markInjected(h.block.refId)
  }
  return hits.map(({ block }) => ({
    src: block.src,
    name: block.name,
    text: block.text.slice(0, BLOCK_INJECT_MAX)
  }))
}

/** 渲染检索命中块：空命中返回空串（完全不占 token） */
export function renderRagBlock(query: string, excludeSessionId?: string): string {
  const hits = retrieveRelevant(query, MEM_K, FILE_K, { excludeSessionId })
  if (hits.length === 0) return ''
  const lines: string[] = ['# 相关资料（按当前话题从本地资料库检索命中）']
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i]
    const tag =
      h.src === 'memory'
        ? '记忆'
        : h.src === 'memory2'
          ? `记忆《${h.name}》`
          : h.src === 'history'
            ? `历史《${h.name}》`
            : `文件《${h.name}》`
    lines.push(`${i + 1}. [${tag}] ${h.text}`)
  }
  lines.push('')
  lines.push(
    '用法：以上片段是检索到的与你当前话题相关的本地资料。相关时自然引用即可；不相关就不要硬提。'
  )
  lines.push('只可依据片段里确实存在的内容作答；片段里没有的不要编造。与用户这次说的话冲突时，以用户这次说的为准。')
  return lines.join('\n')
}

/** 兜底：检索零命中但用户明确附带了文件时，提供这些文件的全文（每个截断） */
export function renderFilesFull(names: string[], maxCharsPerFile = 5000): string {
  const docs = loadDocs().docs
  const blocks: string[] = []
  for (const name of names) {
    const d = docs.find((x) => x.name === name)
    if (d && d.content.trim()) {
      blocks.push(`【文件《${d.name}》】\n${d.content.slice(0, maxCharsPerFile)}`)
    }
  }
  if (blocks.length === 0) return ''
  return [
    '# 附件资料（本次检索未命中，提供附件全文）',
    ...blocks,
    '',
    '用法：依据这些内容回答用户关于该文件的提问；片段没有的不要编造。'
  ].join('\n')
}

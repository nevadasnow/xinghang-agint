import { statSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import { listMemory, getAutoL2 } from './memory'
import { dataFilePath, listSessions } from './store'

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
/** 文件切块目标长度（字符） */
const CHUNK_TARGET = 200
const CHUNK_OVERLAP = 40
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

function saveDocs(store: RagStore): void {
  const p = storePath()
  try {
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, JSON.stringify(store), 'utf-8')
  } catch (e) {
    console.error('[rag] 文档库写入失败:', (e as Error)?.message)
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
  saveDocs(st)
  return { ok: true }
}

/** 删除文件（用户移除附件后不再参与检索） */
export function removeDocument(name: string): { ok: boolean } {
  const clean = (name ?? '').trim()
  if (!clean) return { ok: true }
  const st = loadDocs()
  st.docs = st.docs.filter((d) => d.name !== clean)
  saveDocs(st)
  return { ok: true }
}

/** 当前资料库中的文件名列表（供 UI/排查看） */
export function listDocuments(): string[] {
  return loadDocs().docs.map((d) => d.name)
}

/** 文件内容长度（供展示） */
export function documentSize(name: string): number {
  return loadDocs().docs.find((d) => d.name === name)?.content.length ?? 0
}

// ---------- 切块 ----------

/** 把长文本切成 ~200 字的重叠块（段落优先，避免把一句话劈开） */
function chunkText(text: string, target = CHUNK_TARGET, overlap = CHUNK_OVERLAP): string[] {
  const clean = text.replace(/\r\n/g, '\n').trim()
  if (!clean) return []
  if (clean.length <= target * 1.5) return [clean]

  // 先按段落拆，再把超长段落按句子/长度聚合
  const paras = clean.split(/\n{1,}/).map((p) => p.trim()).filter(Boolean)
  const blocks: string[] = []
  let cur = ''
  for (const p of paras) {
    if (p.length > target * 1.5) {
      if (cur) {
        blocks.push(cur)
        cur = ''
      }
      // 超长段落内部按标点/固定长度切
      const sentences = p.split(/(?<=[。！？；\n])/).filter(Boolean)
      let acc = ''
      for (const s of sentences) {
        if ((acc + s).length > target && acc) {
          blocks.push(acc)
          acc = s
        } else {
          acc += s
        }
        if (acc.length > target * 1.5) {
          blocks.push(acc)
          acc = ''
        }
      }
      if (acc) blocks.push(acc)
      continue
    }
    if ((cur + '\n' + p).length > target && cur) {
      blocks.push(cur)
      cur = p
    } else {
      cur = cur ? cur + '\n' + p : p
    }
  }
  if (cur) blocks.push(cur)
  // 去重（重叠切可能出现重复块）
  const seen = new Set<string>()
  return blocks.filter((b) => {
    const k = b.slice(0, 60)
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

// ---------- 分词（中文 2-gram + ASCII 词） ----------

function tokenize(text: string): string[] {
  const tokens: string[] = []
  const ascii = text.match(/[A-Za-z0-9_]+/g) ?? []
  for (const w of ascii) tokens.push(w.toLowerCase())
  // 中文字符序列按 2-gram 切
  const cjk = text.replace(/[A-Za-z0-9_\s]/g, '')
  for (let i = 0; i < cjk.length - 1; i++) {
    tokens.push(cjk.slice(i, i + 2))
  }
  // 单字补充（短查询如「歌单」「记忆」2-gram 已覆盖，无需全部单字）
  return tokens.filter(Boolean)
}

// ---------- BM25 ----------

interface BlockIndex {
  src: 'memory' | 'memory2' | 'file' | 'history'
  name: string
  text: string
  terms: string[]
  len: number
  /** 历史会话的时间衰减系数（0~1，越旧越小）；P1 自动记忆按权重折算；其余为 1 */
  decay: number
  /** 历史块的来源会话 id（用于按当前会话排除；记忆/文件为空） */
  sessionId?: string
  /** P1 自动记忆块的 l2 id（注入去重用） */
  refId?: string
}

interface RerankIndex {
  docs: BlockIndex[]
  avgdl: number
  df: Map<string, number>
  n: number
}

const K1 = 1.2
const B = 0.75

function buildIndex(blocks: BlockIndex[]): RerankIndex {
  const df = new Map<string, number>()
  for (const b of blocks) {
    const seen = new Set<string>()
    for (const t of b.terms) {
      if (!seen.has(t)) {
        seen.add(t)
        df.set(t, (df.get(t) ?? 0) + 1)
      }
    }
  }
  const avgdl = blocks.length > 0 ? blocks.reduce((s, b) => s + b.len, 0) / blocks.length : 1
  return { docs: blocks, avgdl, df, n: blocks.length }
}

function idf(index: RerankIndex, term: string): number {  const df = index.df.get(term) ?? 0
  return Math.log(1 + (index.n - df + 0.5) / (df + 0.5))
}

function scoreBlock(index: RerankIndex, block: BlockIndex, queryTerms: string[]): number {
  let score = 0
  const tfMap = new Map<string, number>()
  for (const t of block.terms) tfMap.set(t, (tfMap.get(t) ?? 0) + 1)
  for (const t of queryTerms) {
    const tf = tfMap.get(t) ?? 0
    if (tf === 0) continue
    const denom = tf + K1 * (1 - B + B * (block.len / Math.max(1, index.avgdl)))
    score += idf(index, t) * ((tf * (K1 + 1)) / denom)
  }
  return score
}

/** 取一个来源的 topK（记忆按条目、文件按块），过滤零分 */
function topFor(blocks: BlockIndex[], queryTerms: string[], k: number, index: RerankIndex): BlockIndex[] {
  const scored = blocks
    .map((b) => ({ b, s: scoreBlock(index, b, queryTerms) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, k)
  return scored.map((x) => x.b)
}

/** 历史索引缓存：data.json 的 mtime 未变时复用（避免每轮全量 parse + tokenize） */
let historyCache: { mtimeMs: number; blocks: BlockIndex[] } | null = null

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
function buildHistoryBlocks(): BlockIndex[] {
  const blocks: BlockIndex[] = []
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
      const terms = tokenize(text)
      if (terms.length === 0) continue
      blocks.push({
        src: 'history' as const,
        name: s.title || '历史会话',
        text,
        terms,
        len: terms.length,
        decay,
        sessionId: s.id
      })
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
  const qTerms = tokenize(q)
  if (qTerms.length === 0) return []

  // 记忆条目：手动记忆每条一块
  const memBlocks: BlockIndex[] = listMemory()
    .filter((m) => m && typeof m.text === 'string' && m.text.trim())
    .map((m) => {
      const text = m.text.trim()
      const terms = tokenize(text)
      return { src: 'memory' as const, name: m.id, text, terms, len: terms.length, decay: 1 }
    })

  // P1 自动记忆（L2 片段）：仅 active/aging 参与检索，weight 折算检索衰减（30→1.0 / 10→0.5 / 0→0.2）；
  // 10 分钟内注入过的片段跳过（注入去重）
  const l2Blocks: BlockIndex[] = getAutoL2()
    .filter((m) => (m.status === 'active' || m.status === 'aging') && m.content && m.content.trim())
    .filter((m) => !isRecentlyInjected(m.id))
    .map((m) => {
      const text = m.content.trim()
      const terms = tokenize(text)
      return {
        src: 'memory2' as const,
        name: m.slug || m.id,
        text,
        terms,
        len: terms.length,
        decay: Math.max(0.2, Math.min(1, m.weight / 30)),
        refId: m.id
      }
    })

  // 文件：每个文件切块
  const fileBlocks: BlockIndex[] = []
  for (const d of loadDocs().docs) {
    for (const chunk of chunkText(d.content)) {
      const terms = tokenize(chunk)
      fileBlocks.push({ src: 'file' as const, name: d.name, text: chunk, terms, len: terms.length, decay: 1 })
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

  const pool = buildIndex([...memBlocks, ...l2Blocks, ...fileBlocks, ...historyBlocks])
  // 手动记忆 + 自动 L2 片段合一路取 topK（自动片段带权重衰减参与打分）
  const memHits = topFor([...memBlocks, ...l2Blocks], qTerms, memK, pool)
  // 命中注入的自动记忆片段记入去重（10 分钟内不再重复注入）
  for (const b of memHits) {
    if (b.refId) markInjected(b.refId)
  }
  const fileHits = topFor(fileBlocks, qTerms, fileK, pool)
  // 历史命中：得分乘时间衰减后排序取 topK
  const historyHits = historyBlocks
    .map((b) => ({ b, s: scoreBlock(pool, b, qTerms) * b.decay }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, opts?.historyK ?? HISTORY_K)
    .map((x) => x.b)

  // 记忆命中优先展示；文件块按相关度排序；均截断到注入上限
  const memOut = memHits.map((b) => ({
    src: b.src,
    name: b.name,
    text: b.text.slice(0, BLOCK_INJECT_MAX)
  }))
  const historyOut = historyHits.map((b) => ({
    src: b.src,
    name: b.name,
    text: b.text.slice(0, BLOCK_INJECT_MAX)
  }))
  const fileOut = fileHits.map((b) => ({
    src: b.src,
    name: b.name,
    text: b.text.slice(0, BLOCK_INJECT_MAX)
  }))
  return [...memOut, ...historyOut, ...fileOut]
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

/**
 * RAG 检索核心（纯函数，零依赖：不引 electron / fs，不读磁盘）
 *
 * 从 rag.ts 抽出分词、切块与 BM25 排序，生产链路与 tests/eval.mjs 共用同一份实现，
 * 避免「评测测的是拷贝版、跑的是另一套」造成假绿。
 *
 * 检索对象分四路来源：memory（手动记忆）/ memory2（自动记忆 L2）/ file（上传文档块）/ history（历史会话）。
 * 打分用 BM25，跨全部来源共享 idf；每路各自取 topK；历史乘时间衰减、自动记忆乘权重衰减。
 */

export type RagSource = 'memory' | 'memory2' | 'file' | 'history'

/** 一个可检索块（由 rag.ts 从磁盘数据构造，纯函数层不碰 IO） */
export interface RagCandidate {
  src: RagSource
  name: string
  text: string
  /** 预分词结果（中文 2-gram + ASCII 词/数字） */
  terms: string[]
  /** terms.length，BM25 长度归一化用 */
  len: number
  /** 衰减系数：历史=时间衰减、自动 L2=权重折算、其余=1 */
  decay: number
  /** 历史块所属会话 id（用于排除当前会话） */
  sessionId?: string
  /** 自动记忆 L2 id（注入去重用） */
  refId?: string
}

export interface RagHit<T extends RagCandidate = RagCandidate> {
  block: T
  score: number
}

export interface RagRankOptions {
  memK?: number
  fileK?: number
  historyK?: number
  /** 排除当前会话，避免把「刚说的话」当回忆注入 */
  excludeSessionId?: string
}

const K1 = 1.2
const B = 0.75
const DEFAULT_K = 5

/** 中文按 2-gram 切（无分词器依赖）；ASCII 词/数字整词保留并小写化 */
export function tokenize(text: string): string[] {
  const tokens: string[] = []
  const ascii = text.match(/[A-Za-z0-9_]+/g) ?? []
  for (const w of ascii) tokens.push(w.toLowerCase())
  const cjk = text.replace(/[A-Za-z0-9_\s]/g, '')
  for (let i = 0; i < cjk.length - 1; i++) tokens.push(cjk.slice(i, i + 2))
  return tokens.filter(Boolean)
}

/** 由文本直接构造检索块（rag.ts 与评测共用的便捷入口） */
export function makeCandidate<T extends RagCandidate>(
  src: RagSource,
  name: string,
  text: string,
  extra: Partial<T> = {}
): T {
  const clean = text.trim()
  const terms = tokenize(clean)
  return {
    src,
    name,
    text: clean,
    terms,
    len: terms.length,
    decay: 1,
    ...extra
  } as T
}

/** 把长文本切成 ~200 字的重叠块（段落优先，避免把一句话劈开） */
export function chunkText(text: string, target = 200, _overlap = 40): string[] {
  const clean = text.replace(/\r\n/g, '\n').trim()
  if (!clean) return []
  if (clean.length <= target * 1.5) return [clean]

  const paras = clean.split(/\n{1,}/).map((p) => p.trim()).filter(Boolean)
  const blocks: string[] = []
  let cur = ''
  for (const p of paras) {
    if (p.length > target * 1.5) {
      if (cur) {
        blocks.push(cur)
        cur = ''
      }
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
  const seen = new Set<string>()
  return blocks.filter((b) => {
    const k = b.slice(0, 60)
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

interface RerankIndex {
  docs: RagCandidate[]
  avgdl: number
  df: Map<string, number>
  n: number
}

function buildIndex(blocks: RagCandidate[]): RerankIndex {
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

function idf(index: RerankIndex, term: string): number {
  const df = index.df.get(term) ?? 0
  return Math.log(1 + (index.n - df + 0.5) / (df + 0.5))
}

function scoreBlock(index: RerankIndex, block: RagCandidate, queryTerms: string[]): number {
  let score = 0
  const tfMap = new Map<string, number>()
  for (const t of block.terms) tfMap.set(t, (tfMap.get(t) ?? 0) + 1)
  for (const t of queryTerms) {
    const tf = tfMap.get(t) ?? 0
    if (tf === 0) continue
    const denom = tf + K1 * (1 - B + B * (block.len / Math.max(1, index.avgdl)))
    score += idf(index, t) * ((tf * (K1 + 1)) / denom)
  }
  // 自动 L2 的 weight / 历史会话的时间系数都体现在这里；原实现只对历史生效，
  // 导致 L2 的 weight 字段形同虚设——这里统一折算，语义与 rag.ts 的注释一致。
  return score * Math.max(0, block.decay)
}

function topFor<T extends RagCandidate>(
  blocks: T[],
  queryTerms: string[],
  k: number,
  index: RerankIndex
): RagHit<T>[] {
  return blocks
    .map((b) => ({ block: b, score: scoreBlock(index, b, queryTerms) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
}

/**
 * 分来源检索：记忆（含自动 L2）→ 历史 → 文件，各取 topK 后按顺序合并。
 * 共享 idf 让「稀有词」在所有来源里都更值钱；得分已乘各自衰减系数。
 */
export function rankRagCandidates<T extends RagCandidate>(
  blocks: T[],
  query: string,
  opts: RagRankOptions = {}
): RagHit<T>[] {
  const q = (query ?? '').trim()
  if (!q) return []
  const qTerms = tokenize(q)
  if (qTerms.length === 0) return []
  const pool = opts.excludeSessionId
    ? blocks.filter((b) => b.sessionId !== opts.excludeSessionId)
    : blocks
  if (pool.length === 0) return []
  const index = buildIndex(pool)
  const mem = pool.filter((b) => b.src === 'memory' || b.src === 'memory2')
  const file = pool.filter((b) => b.src === 'file')
  const history = pool.filter((b) => b.src === 'history')
  const memHits = topFor(mem, qTerms, opts.memK ?? DEFAULT_K, index)
  const fileHits = topFor(file, qTerms, opts.fileK ?? DEFAULT_K, index)
  const historyHits = topFor(history, qTerms, opts.historyK ?? DEFAULT_K, index)
  return [...memHits, ...historyHits, ...fileHits]
}

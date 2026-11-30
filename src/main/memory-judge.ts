import { chatCompletion, isConfigured } from './llm'
import { loadConfig } from './store'
import { recordUsage } from './usage'
import { L0_FIELDS, L1_FIELDS } from './memory'
import type { ChatMessage, LlmConfig } from '../shared/types'

/**
 * P1 记忆自动积累：提取器（model-based judge）。
 *
 * 每 N 轮对话，把最近几轮对话交给大模型做「保守提取」，只挑「关于用户的、
 * 长期有价值的、有原文证据的」信息，输出结构化 JSON 候选；再做本地后置过滤。
 *
 * 设计原则（照 Cyrene memory-judge 裁剪）：
 * - 少记错，不多记：拿不准的宁可不记
 * - L0 画像只收 用户显式自述（certainty=explicit 且 attribution=user_explicit）
 * - L1 近况覆盖式更新；L2 片段进 BM25 按需检索
 * - 绝对化表述必须有原文证据，否则丢弃
 * - 纯闲聊输出空候选
 *
 * 本模块不直接写库；写库逻辑在 memory-scheduler（writeCandidates）。
 */

export interface MemoryEntity {
  name: string
  type: 'person' | 'place' | 'concept' | 'preference' | 'organization'
  aliases?: string[]
}

export interface MemoryCandidate {
  layer: 'L0' | 'L1' | 'L2'
  /** L0/L1 必填：白名单字段（L0_FIELDS / L1_FIELDS） */
  field?: string
  content: string
  confidence: number
  triggerText: string
  /** L2 必填：精炼标题（≤20 字，仅中文/字母/数字/_/-） */
  slug?: string
  /** L2 必填：原文对话片段（≤500 字） */
  sourceQuote?: string
  importance?: number
  stability?: number
  certainty?: 'explicit' | 'implicit'
  attribution?: 'user_explicit' | 'user_implicit' | 'inferred'
  evidenceQuotes?: string[]
  contextSummary?: string
  /** 是否应写入（false 表示该候选应丢弃，供模型自审） */
  shouldWrite?: boolean
  reason?: string
  /** 存在过度断言时列出违反的表述（非空 → 该候选丢弃） */
  forbiddenOverclaims?: string[]
  sourceConversationId?: string
}

export interface JudgeMemoryResult {
  candidates: MemoryCandidate[]
  entities: MemoryEntity[]
}

/** L0 只收显式自述 */
const L0_REQUIRES_EXPLICIT = true
/** 绝对化词：无原文证据即丢弃 */
const ABSOLUTE_TERMS = ['只', '永远', '从不', '一定', '完全', '绝对', '以后都', '不再']
const MAX_CONTENT = 500
const MAX_QUOTE = 500
const MAX_TRIGGER = 120

const JUDGE_SYSTEM_PROMPT = `你是对话记忆提取器，负责从陪伴对话中提取「关于用户本人」的长期有价值信息。规则：

一、提取范围（只提取这些）：
- L0 画像：用户明确的稳定身份信息：称呼（preferredName）、职业（occupation）、长期兴趣（longTermInterests）、常用语言（language）、需要永远记住的备注（permanentNote）。只收用户显式告诉你的（certainty=explicit 且 attribution=user_explicit）。
- L1 近况：近期目标（recentGoals）、近期偏好（recentPreferences）、当前项目（currentProject）。当前正在发生、会变的事。
- L2 片段：值得记住的具体事件、经历、局部偏好、情绪背景、用户提到的重要事实。需要给 slug（精炼标题 ≤20 字）。

二、不提取：
- 纯闲聊、天气寒暄、玩笑、无信息量的客套
- 对 AI 的指令/要求（如"帮我写邮件"、"读这个文件"），除非其中夹带关于用户的稳定事实
- 用户转述他人、虚构故事、假设场景
- 情绪化但无稳定信息的内容（"今天好累"不记；"我每周三加班很累"记）

三、证据要求：
- 每条候选必须给出 triggerText（触发这条提取的用户原话短引文）
- L2 必须给 sourceQuote（对话原文片段 ≤500 字）
- 如果 content 里出现绝对化表述（只/永远/从不/一定/完全/绝对/以后都/不再），evidenceQuotes 必须包含对应原文，否则该候选无效
- 拿不准就 不记。宁可少记，不可错记。

四、输出格式：只输出一个 JSON 对象，不要 Markdown 代码围栏，不要多余文字：
{"candidates":[{"layer":"L2","field":"（L0/L1 必填，L2 不填）","content":"记忆内容","confidence":0.9,"triggerText":"用户原话片段","slug":"（L2 必填 ≤20字）","sourceQuote":"（L2 必填 ≤500字）","importance":0.8,"stability":0.9,"certainty":"explicit或implicit","attribution":"user_explicit或user_implicit或inferred","evidenceQuotes":["原文片段"],"contextSummary":"一句话背景","shouldWrite":true,"reason":"为什么值得记"}],"entities":[{"name":"实体名","type":"person/place/concept/preference/organization","aliases":["别名"]}]}
纯闲聊时返回 {"candidates":[],"entities":[]}。confidence 必须是数字；没有候选就返回空数组，绝不编造。`

export interface JudgeTurn {
  userInput: string
  assistantReply: string
}

/** 从模型输出文本里抽出第一个 { ... } 并解析 */
function extractJsonObject(text: string): unknown | null {
  if (!text) return null
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(text.slice(start, end + 1)) as unknown
  } catch {
    return null
  }
}

function toFiniteNumber(v: unknown, fallback: number): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

function toOptionalString(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  if (!s) return undefined
  return s.slice(0, max)
}

/** 逐字段校验候选；不合规的丢弃（返回 null） */
function parseCandidate(raw: unknown): MemoryCandidate | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const layer = r.layer
  if (layer !== 'L0' && layer !== 'L1' && layer !== 'L2') return null
  const content = toOptionalString(r.content, MAX_CONTENT)
  if (!content) return null
  const triggerText = toOptionalString(r.triggerText, MAX_TRIGGER) ?? ''
  const confidence = toFiniteNumber(r.confidence, 0)
  if (confidence <= 0) return null

  const cand: MemoryCandidate = {
    layer,
    content,
    confidence,
    triggerText
  }
  // L0/L1 必须有合法字段
  if (layer === 'L0' || layer === 'L1') {
    const field = typeof r.field === 'string' ? r.field : ''
    const allowed = layer === 'L0' ? (L0_FIELDS as readonly string[]) : (L1_FIELDS as readonly string[])
    if (!allowed.includes(field)) return null
    cand.field = field
  }
  if (layer === 'L2') {
    const slug = toOptionalString(r.slug, 20)
    const quote = toOptionalString(r.sourceQuote, MAX_QUOTE)
    if (!slug || !quote) return null
    if (!/^[\u4e00-\u9fa5a-zA-Z0-9_-]+$/.test(slug)) return null
    cand.slug = slug
    cand.sourceQuote = quote
  }
  const certainty = r.certainty
  if (certainty === 'explicit' || certainty === 'implicit') cand.certainty = certainty
  const attribution = r.attribution
  if (attribution === 'user_explicit' || attribution === 'user_implicit' || attribution === 'inferred') {
    cand.attribution = attribution
  }
  const importance = toFiniteNumber(r.importance, 0.5)
  const stability = toFiniteNumber(r.stability, 0.5)
  cand.importance = importance
  cand.stability = stability
  if (Array.isArray(r.evidenceQuotes)) {
    cand.evidenceQuotes = r.evidenceQuotes.filter((q): q is string => typeof q === 'string').map((q) => q.slice(0, 300))
  }
  const ctx = toOptionalString(r.contextSummary, 200)
  if (ctx) cand.contextSummary = ctx
  cand.shouldWrite = r.shouldWrite !== false
  const reason = toOptionalString(r.reason, 200)
  if (reason) cand.reason = reason
  if (Array.isArray(r.forbiddenOverclaims)) {
    cand.forbiddenOverclaims = r.forbiddenOverclaims.filter((q): q is string => typeof q === 'string')
  }
  return cand
}

function parseEntities(raw: unknown): MemoryEntity[] {
  if (!Array.isArray(raw)) return []
  const out: MemoryEntity[] = []
  for (const e of raw) {
    if (!e || typeof e !== 'object') continue
    const r = e as Record<string, unknown>
    if (typeof r.name !== 'string' || !r.name.trim()) continue
    const type = r.type
    if (type !== 'person' && type !== 'place' && type !== 'concept' && type !== 'preference' && type !== 'organization') {
      continue
    }
    out.push({
      name: r.name.trim().slice(0, 60),
      type,
      aliases: Array.isArray(r.aliases) ? r.aliases.filter((a): a is string => typeof a === 'string').slice(0, 5) : undefined
    })
  }
  return out
}

/** 本地后置过滤：模型自审 + 保守门槛 */
function postFilter(cands: MemoryCandidate[]): MemoryCandidate[] {
  return cands.filter((c) => {
    if (c.shouldWrite === false) return false
    if (c.forbiddenOverclaims && c.forbiddenOverclaims.length > 0) return false
    if (c.layer === 'L0' && L0_REQUIRES_EXPLICIT) {
      if (c.certainty !== 'explicit' || c.attribution !== 'user_explicit') return false
    }
    const quotes = (c.evidenceQuotes ?? []).join(' ')
    if (c.content && ABSOLUTE_TERMS.some((t) => c.content.includes(t))) {
      if (!quotes || !ABSOLUTE_TERMS.some((t) => quotes.includes(t))) return false
    }
    return true
  })
}

/**
 * 解析记忆模型配置：设置里配了独立记忆模型（baseURL/model/apiKey 都非空）时
 * 用独立配置做提取/仲裁/压缩；否则跟随聊天模型。resolver/compressor 复用。
 */
export function resolveMemoryModelConfig(): LlmConfig {
  const cfg = loadConfig()
  if (cfg.memoryBaseURL && cfg.memoryModel && cfg.memoryApiKey) {
    return { ...cfg, baseURL: cfg.memoryBaseURL, model: cfg.memoryModel, apiKey: cfg.memoryApiKey }
  }
  return cfg
}

/**
 * 对最近几轮对话做一次保守提取。
 * 未配置模型 / 提取失败（重试 1 次后）→ 返回空结果，绝不抛错影响对话主流程。
 */
export async function judgeRecentTurns(turns: JudgeTurn[], conversationId: string): Promise<JudgeMemoryResult> {
  const cfg = resolveMemoryModelConfig()
  if (!isConfigured(cfg)) return { candidates: [], entities: [] }

  const meaningful = turns.filter((t) => (t.userInput ?? '').trim() || (t.assistantReply ?? '').trim())
  if (meaningful.length === 0) return { candidates: [], entities: [] }

  const transcript = meaningful
    .map((t, i) => `第 ${i + 1} 轮：\n用户：${t.userInput}\nAI：${t.assistantReply}`)
    .join('\n\n')
  const userPrompt = `对话会话 ID：${conversationId || 'unknown'}\n\n以下是最近的对话，请提取其中值得长期记住的关于用户的信息：\n\n${transcript}`

  const messages: ChatMessage[] = [
    { role: 'system', content: JUDGE_SYSTEM_PROMPT },
    { role: 'user', content: userPrompt }
  ]

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await chatCompletion(cfg, messages, 'chat', { maxToolRounds: 0 })
      if (resp.usage) recordUsage(cfg.model, resp.usage, 'memory', cfg.memoryBaseURL && cfg.memoryModel ? 'custom' : cfg.provider)
      const obj = extractJsonObject(resp.content)
      if (!obj || typeof obj !== 'object') throw new Error('输出不是 JSON 对象')
      const rawCands = Array.isArray((obj as Record<string, unknown>).candidates)
        ? ((obj as Record<string, unknown>).candidates as unknown[])
        : []
      const rawEntities = (obj as Record<string, unknown>).entities
      const candidates = rawCands
        .map(parseCandidate)
        .filter((c): c is MemoryCandidate => c !== null)
      const entities = parseEntities(rawEntities)
      const filtered = postFilter(candidates).map((c) => ({ ...c, sourceConversationId: conversationId || undefined }))
      console.log(
        `[memory-judge] 第 ${attempt + 1} 次尝试：解析候选 ${candidates.length} 条，后置过滤后 ${filtered.length} 条`
      )
      return { candidates: filtered, entities }
    } catch (e) {
      console.warn(`[memory-judge] 提取失败（第 ${attempt + 1} 次）:`, (e as Error)?.message)
      if (attempt === 0) {
        messages.push({
          role: 'user',
          content:
            '上一次输出没有通过解析。请只输出一个 JSON 对象，格式为 {"candidates":[...],"entities":[...]}；没有候选时返回 {"candidates":[],"entities":[]}。不要 Markdown 代码围栏，不要任何解释文字。'
        })
      }
    }
  }
  return { candidates: [], entities: [] }
}

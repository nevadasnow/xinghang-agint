import type { AgentMode, ChatMessage, LlmConfig, ModelListResult, TestConnectionResult } from '../shared/types'
import type { ToolCallEvent } from '../shared/events'
import type { TokenUsageRaw } from '../shared/types'
import type { ToolCallTrace } from '../shared/tool-trace'
import { clampToolRounds, roundLimitNotice } from '../shared/toolLimits'

/**
 * 调用 OpenAI 兼容的国内大模型接口（DeepSeek / 豆包 / 通义 / GLM / MiniMax / Kimi 等）。
 * 未配置 apiKey 时返回演示模式的守岸人口吻回复，保证界面可完整跑通。
 */

export interface ChatToolSpec {
  name: string
  description: string
  parameters?: Record<string, unknown>
}

export interface ChatCompletionOptions {
  /** 可选：传给模型的 tools 参数（function calling） */
  tools?: ChatToolSpec[]
  /** 可选：工具目录文本（仅当带 tools 请求时拼进 system prompt；降级纯文本时移除，避免模型文本模拟调用） */
  toolCatalogText?: string
  /** 可选：执行工具调用的回调（主进程注册表 execute） */
  toolExecutor?: (name: string, args: Record<string, unknown>, mode: AgentMode) => Promise<string>
  /** 工具调用最大轮数（默认 4） */
  maxToolRounds?: number
  /**
   * 可选：工具调用过程的实时事件回调。
   * 主进程接上后即可把「正在调用 / 调用完成」推给渲染层，让工具调用对用户可见。
   */
  onToolEvent?: (event: ToolCallEvent) => void
  /** 可选：把工具 id 翻成面向用户的中文名（取不到则回落为 id） */
  toolLabel?: (id: string) => string | undefined
  /** 可选：非错误提示（如命中轮次上限）。渲染层单独展示，不混进正文与会话历史 */
  onNotice?: (text: string, round: number) => void
}

/** 工具结果进事件 / 留痕前截断，避免长输出撑爆卡片 */
const TOOL_RESULT_LIMIT = 4000

function clipToolResult(text: string): string {
  if (text.length <= TOOL_RESULT_LIMIT) return text
  return `${text.slice(0, TOOL_RESULT_LIMIT)}\n…（已截断，共 ${text.length} 字符）`
}

/** chatCompletion 的结构化返回：文本 + 本轮工具调用留痕 + 用量（供记忆提取等独立计费） */
export interface ChatCompletionResult {
  content: string
  toolCalls: ToolCallTrace[]
  usage?: TokenUsageRaw | null
}

interface ToolCall {
  id?: string
  /** OpenAI 兼容接口要求 assistant 回传的 tool_calls 每项带 type: 'function'；缺了会被严格服务端以 422 拒绝 */
  type?: string
  /** 流式分片的槽位序号（SSE delta.tool_calls 每项自带 index，用于按位拼接 arguments） */
  index?: number
  function?: { name?: string; arguments?: string }
}

/**
 * 发送前补齐 assistant 历史消息里 tool_calls 的 type 字段。
 * 旧会话存档、以及早期流式拼接漏掉 type 的消息都会命中这里；
 * 不补的话 DashScope 等服务端反序列化整个请求体时会报 messages[n]: missing field `type`。
 */
function normalizeToolCallTypes(msgs: ChatMessage[]): ChatMessage[] {
  return msgs.map((m) => {
    if (m.role !== 'assistant') return m
    const calls = (m as { tool_calls?: unknown }).tool_calls
    if (!Array.isArray(calls)) return m
    return {
      ...m,
      tool_calls: calls.map((c) => {
        if (!c || typeof c !== 'object') return c
        const tc = c as Record<string, unknown>
        return tc.type === undefined ? { ...tc, type: 'function' } : c
      })
    }
  })
}

type ToolCallSlot = { id?: string; type?: string; name?: string; args: string }

/**
 * 解析模型给出的工具参数。失败时不再静默当成空对象——那会让工具用默认值执行，
 * 把参数错误变成难以察觉的错误副作用（如金额 0 被兜底成 1）。
 */
function parseToolArguments(raw: string): { args: Record<string, unknown>; error?: string } {
  if (!raw || !raw.trim()) return { args: {} }
  try {
    const value = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { args: {}, error: `工具参数必须是 JSON 对象，收到的是 ${Array.isArray(value) ? '数组' : typeof value}。` }
    }
    return { args: value as Record<string, unknown> }
  } catch (e) {
    return { args: {}, error: `工具参数不是合法 JSON：${(e as Error).message}` }
  }
}

/** 统一从流式槽位生成 tool_calls：补 type，丢弃无 name 的残缺槽位（避免悬空调用导致 400） */
function collectToolCalls(slots: Record<number, ToolCallSlot>): ToolCall[] {
  return Object.values(slots)
    .filter((s) => Boolean(s.name))
    .map((s) => ({
      id: s.id,
      type: s.type ?? 'function',
      function: { name: s.name, arguments: s.args }
    }))
}

/**
 * 流式分片槽位序号：有 index 用 index，没有则按到达顺序占用下一个空槽。
 * 之前一律 `?? 0`，不带 index 的 provider 多调用会互相覆盖、静默少执行工具。
 */
function slotIndex(slots: Record<number, ToolCallSlot>, raw: number | undefined): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return raw
  let i = 0
  while (slots[i]) i++
  return i
}

export function detectProvider(cfg: LlmConfig): string {
  if (cfg.provider) return cfg.provider
  const url = cfg.baseURL || ''
  if (url.includes('deepseek')) return 'DeepSeek（深度求索）'
  if (url.includes('volces') || url.includes('ark')) return '豆包（火山方舟）'
  if (url.includes('dashscope') || url.includes('aliyun')) return '通义千问（DashScope）'
  if (url.includes('bigmodel')) return '智谱 GLM'
  if (url.includes('minimax')) return 'MiniMax（稀宇科技）'
  if (url.includes('moonshot')) return 'Kimi（月之暗面）'
  if (url.includes('openai')) return 'OpenAI 兼容'
  return url ? '自定义' : '未配置'
}

export function isConfigured(cfg: LlmConfig): boolean {
  return Boolean(cfg.apiKey && cfg.baseURL && cfg.model)
}

function mockReply(messages: ChatMessage[], mode: string): string {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content ?? ''
  const snippet = lastUser.length > 60 ? lastUser.slice(0, 60) + '……' : lastUser
  if (mode === 'work') {
    return `（演示模式）收到你的任务需求：\n\n「${snippet}」\n\n在演示模式下我只能展示界面流程。配置大模型接口后，我就能帮你撰写、整理、分析，也能写代码、排查问题。设置入口在左下角。`
  }
  return `嗯，我听到了。你说的是——「${snippet}」\n\n现在还是演示模式，我的回答由本地示例生成。在左下角设置里填入你的大模型接口（DeepSeek / 豆包 / 通义均可），我就能真正陪你聊下去、帮你做事了。`
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

/**
 * 解析聊天接口 URL 候选列表。
 * 阿里云 MaaS 网关的 /api/v1（DashScope 原生）不支持 /chat/completions，
 * 需使用同 host 的 /compatible-mode/v1（OpenAI 兼容）。主 URL 404 时自动回退。
 */
function chatURLs(baseURL: string): string[] {
  const primary = `${baseURL}/chat/completions`
  const isMaaSDash = /maas\.aliyuncs\.com/i.test(baseURL) && /\/api\/v1$/i.test(baseURL)
  if (!isMaaSDash) return [primary]
  const alt = baseURL.replace(/\/api\/v1$/i, '/compatible-mode/v1') + '/chat/completions'
  return [primary, alt]
}

export async function chatCompletion(
  cfg: LlmConfig,
  messages: ChatMessage[],
  mode: AgentMode,
  options?: ChatCompletionOptions
): Promise<ChatCompletionResult> {
  if (!isConfigured(cfg)) {
    await sleep(600)
    return { content: mockReply(messages, mode), toolCalls: [] }
  }

  const baseURL = cfg.baseURL.replace(/\/+$/, '')
  const urls = chatURLs(baseURL)
  const timeoutSec = cfg.timeoutSec > 0 ? cfg.timeoutSec : 120
  const maxRetries = cfg.maxRetries >= 0 ? cfg.maxRetries : 3
  const maxToolRounds = clampToolRounds(options?.maxToolRounds ?? cfg.maxToolRounds)
  const hasTools = Boolean(options?.tools && options.tools.length > 0 && options.toolExecutor)

  /** 单次请求（带可选的 tools 参数），返回 message 或抛错 */
  async function requestOnce(
    msgs: ChatMessage[],
    useTools: boolean,
    allowRetry: boolean
  ): Promise<{ content?: string; toolCalls?: ToolCall[]; usage?: TokenUsageRaw | null }> {
    let lastError: Error | null = null
    let urlIdx = 0
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutSec * 1000)
      try {
        const body: Record<string, unknown> = {
          model: cfg.model.trim(),
          messages: msgs,
          stream: false,
          temperature: 0.7
        }
        if (useTools && options?.tools) {
          body.tools = options.tools.map((t) => ({
            type: 'function',
            function: { name: t.name, description: t.description, parameters: t.parameters ?? { type: 'object', properties: {} } }
          }))
        }
        const res = await fetch(urls[urlIdx], {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cfg.apiKey.trim()}`
          },
          body: JSON.stringify(body),
          signal: controller.signal
        })

        // 404 且还有备用地址（MaaS /api/v1 → /compatible-mode/v1）：切换地址，不消耗重试次数
        if (res.status === 404 && urlIdx < urls.length - 1) {
          urlIdx++
          attempt--
          continue
        }

        // 可重试的瞬时错误：限流与 5xx
        if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
          lastError = new Error(`HTTP ${res.status}`)
          await sleep(500 * (attempt + 1))
          continue
        }

        if (!res.ok) {
          const errText = await res.text().catch(() => '')
          throw new Error(`接口返回 ${res.status}: ${errText.slice(0, 300)}`)
        }

        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string; tool_calls?: ToolCall[] } }>
          usage?: TokenUsageRaw
        }
        const msg = data.choices?.[0]?.message
        if (!msg) throw new Error('接口返回为空')
        return { content: msg.content, toolCalls: msg.tool_calls, usage: data.usage }
      } catch (e) {
        lastError = e instanceof Error ? e : new Error(String(e))
        const aborted = lastError.name === 'AbortError'
        // 超时/网络错误在还有重试次数时重试
        if (attempt < maxRetries && allowRetry && (aborted || lastError.message.includes('fetch failed'))) {
          await sleep(500 * (attempt + 1))
          continue
        }
        throw lastError
      } finally {
        clearTimeout(timer)
      }
    }
    throw lastError ?? new Error('请求失败')
  }

  const working = [...messages]
  let lastContent = ''
  /** 本轮所有工具调用留痕：随 assistant 消息一起返回，供 UI 与持久化使用 */
  const trace: ToolCallTrace[] = []
  /** 跨轮累加 usage（多轮工具循环、降级重试各算一次） */
  let usageAcc: TokenUsageRaw | null = null
  const mergeUsage = (u?: TokenUsageRaw | null): void => {
    if (!u) return
    if (!usageAcc) {
      usageAcc = { ...u }
      return
    }
    usageAcc.prompt_tokens = (usageAcc.prompt_tokens ?? 0) + (u.prompt_tokens ?? 0)
    usageAcc.completion_tokens = (usageAcc.completion_tokens ?? 0) + (u.completion_tokens ?? 0)
    usageAcc.total_tokens = (usageAcc.total_tokens ?? 0) + (u.total_tokens ?? 0)
    usageAcc.prompt_cache_hit_tokens = (usageAcc.prompt_cache_hit_tokens ?? 0) + (u.prompt_cache_hit_tokens ?? 0)
    usageAcc.prompt_cache_miss_tokens = (usageAcc.prompt_cache_miss_tokens ?? 0) + (u.prompt_cache_miss_tokens ?? 0)
  }

  /** 按本轮是否带 tools 组装 system prompt：带 tools 时拼工具目录；降级纯文本时移除并禁止文本模拟 */
  function withSystem(msgs: ChatMessage[], useTools: boolean): ChatMessage[] {
    const base = msgs[0]?.role === 'system' ? msgs[0].content : ''
    const rest = msgs[0]?.role === 'system' ? msgs.slice(1) : msgs
    let sys = base
    if (useTools && options?.toolCatalogText) {
      sys += `\n\n${options.toolCatalogText}`
    } else if (!useTools) {
      sys += `\n\n（注意：本次请求未启用工具调用。请不要输出 <tool_call>、tool_calls 或任何 JSON 工具调用格式，直接以文字回答。）`
    }
    return [{ role: 'system', content: sys }, ...normalizeToolCallTypes(rest)]
  }

  for (let round = 0; round <= maxToolRounds; round++) {
    let resp: { content?: string; toolCalls?: ToolCall[]; usage?: TokenUsageRaw | null }
    try {
      // 第一轮就带 tools（此前 round>0 导致首轮纯文本、工具从未真正启用）
      resp = await requestOnce(withSystem(working, hasTools), hasTools, true)
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e))
      // 工具参数导致 400/422（模型不支持 function calling）：降级为纯文本重试一次（同时移除工具目录）
      if (hasTools && /接口返回 4(00|22)/.test(err.message) && round === 0) {
        const fallback = await requestOnce(withSystem(working, false), false, true)
        mergeUsage(fallback.usage)
        return { content: fallback.content ?? '（模型未返回文本）', toolCalls: trace, usage: usageAcc }
      }
      throw err
    }

    mergeUsage(resp.usage)
    if (resp.content) lastContent = resp.content

    const calls = resp.toolCalls?.filter((c) => c.function?.name) ?? []
    if (calls.length === 0 || !hasTools || round >= maxToolRounds) {
      // 只有「模型还想调工具、但被轮次上限截断」才提示；正常自然结束不打扰用户
      if (hasTools && calls.length > 0 && round >= maxToolRounds) {
        try { options?.onNotice?.(roundLimitNotice(maxToolRounds), round) } catch { /* 提示失败不影响主流程 */ }
      }
      const content =
        lastContent || (calls.length > 0 ? `已调用 ${calls.length} 个工具，但模型未返回最终文本。` : '（模型未返回文本）')
      return { content, toolCalls: trace, usage: usageAcc }
    }

    // 与流式路径一致：只写实际执行的调用，保证 assistant.tool_calls 与 tool 消息严格配对
    working.push({
      role: 'assistant',
      content: resp.content ?? '',
      ...(calls.length > 0 ? { tool_calls: calls } : {})
    } as ChatMessage)

    // 先解析本轮所有调用（保持模型返回的原始顺序）
    const parsed = calls.map((call, callIdx) => {
      const name = call.function?.name ?? ''
      // 加序号：provider 不带 id 时同名工具并行会拿到相同 fallback id，tool 消息无法对齐
      const callId = call.id ?? `call_${round}_${callIdx}_${name}`
      const rawArgs = call.function?.arguments ?? ''
      const parsedArgs = parseToolArguments(rawArgs)
      return { name, callId, rawArgs, callArgs: parsedArgs.args, argError: parsedArgs.error, label: options?.toolLabel?.(name) }
    })

    // 通知渲染层：全部即将执行
    for (const p of parsed) {
      try {
        options?.onToolEvent?.({ id: p.callId, round, phase: 'start', name: p.name, label: p.label, args: p.rawArgs })
      } catch {
        /* 忽略事件回调自身异常 */
      }
    }

    // 同一轮无依赖的工具调用并行执行（耗时取决于最慢的一个，而非全部累加）
    const outcomes = await Promise.all(parsed.map(async (p) => {
      const startedAt = Date.now()
      let result: string
      let state: 'done' | 'failed' = 'done'
      try {
        // 参数 JSON 非法时不执行工具，避免用空参数产生错误副作用；把错误回给模型让它修正
        if (p.argError) {
          state = 'failed'
          result = `工具参数错误：${p.argError} 请根据工具的参数定义重新调用。`
        } else {
          result = await options!.toolExecutor!(p.name, p.callArgs, mode)
        }
      } catch (e) {
        result = `工具执行失败：${(e as Error).message}`
        state = 'failed'
      }
      return { p, result, clipped: clipToolResult(result), state, durationMs: Date.now() - startedAt }
    }))

    // 按原始顺序写入留痕、结束事件与 tool 消息（tool_call_id 对齐）
    for (const o of outcomes) {
      trace.push({ id: o.p.callId, name: o.p.name, label: o.p.label, args: o.p.rawArgs, result: o.clipped, state: o.state, durationMs: o.durationMs })

      try {
        options?.onToolEvent?.({
          id: o.p.callId,
          round,
          phase: 'end',
          name: o.p.name,
          label: o.p.label,
          args: o.p.rawArgs,
          result: o.clipped,
          state: o.state,
          durationMs: o.durationMs
        })
      } catch {
        /* 忽略事件回调自身异常 */
      }

      working.push({
        role: 'tool',
        // 与 UI 留痕一致使用截断版：单个工具超长输出不该把上下文顶爆（触发 400）或让成本暴涨
        content: o.clipped,
        tool_call_id: o.p.callId
      } as unknown as ChatMessage)
    }
  }

  return { content: lastContent || '（模型未返回文本）', toolCalls: trace, usage: usageAcc }
}

/* ------------------------------------------------------------------
   流式对话（chatCompletionStream）
   ------------------------------------------------------------------ */

export interface ChatCompletionStreamOptions extends ChatCompletionOptions {
  /** 外部取消信号（渲染层「停止」按钮 → 主进程 abort 该 controller） */
  signal?: AbortSignal
  /** 正文增量回调（每个分片推一次，渲染层自行累积） */
  onDelta?: (text: string, round: number) => void
  /** 思考增量回调（qwen3 / DeepSeek-R1 的 reasoning_content） */
  onReasoning?: (text: string, round: number) => void
  /** 每次 API 调用完成后的 usage 回调（用于本地 Token 用量统计；被中止时可能为 undefined） */
  onUsage?: (usage: TokenUsageRaw | undefined, round: number) => void
}

export interface ChatCompletionStreamResult {
  content: string
  reasoning?: string
  toolCalls: ToolCallTrace[]
  /** true = 被外部信号 / 超时中止（保留已生成内容）；false = 正常完成 */
  stopped: boolean
}

/**
 * 流式版对话入口：正文 / 思考增量实时回调，支持外部中止（用户「停止」），
 * 工具调用轮次与事件推送语义与 chatCompletion 一致。
 */
export async function chatCompletionStream(
  cfg: LlmConfig,
  messages: ChatMessage[],
  mode: AgentMode,
  options?: ChatCompletionStreamOptions
): Promise<ChatCompletionStreamResult> {
  if (!isConfigured(cfg)) {
    await sleep(600)
    return { content: mockReply(messages, mode), toolCalls: [], stopped: false }
  }

  const baseURL = cfg.baseURL.replace(/\/+$/, '')
  const urls = chatURLs(baseURL)
  const timeoutSec = cfg.timeoutSec > 0 ? cfg.timeoutSec : 120
  const maxRetries = cfg.maxRetries >= 0 ? cfg.maxRetries : 3
  const maxToolRounds = clampToolRounds(options?.maxToolRounds ?? cfg.maxToolRounds)
  const hasTools = Boolean(options?.tools && options.tools.length > 0 && options.toolExecutor)

  /** 按本轮是否带 tools 组装 system prompt（与原 chatCompletion 相同语义） */
  function withSystem(msgs: ChatMessage[], useTools: boolean): ChatMessage[] {
    const base = msgs[0]?.role === 'system' ? msgs[0].content : ''
    const rest = msgs[0]?.role === 'system' ? msgs.slice(1) : msgs
    let sys = base
    if (useTools && options?.toolCatalogText) {
      sys += `\n\n${options.toolCatalogText}`
    } else if (!useTools) {
      sys += `\n\n（注意：本次请求未启用工具调用。请不要输出 <tool_call>、tool_calls 或任何 JSON 工具调用格式，直接以文字回答。）`
    }
    return [{ role: 'system', content: sys }, ...normalizeToolCallTypes(rest)]
  }

  /**
   * 流式调用一次请求（单轮）：SSE 解析 delta.content / delta.reasoning_content / delta.tool_calls。
   * 被外部信号中止时返回已累积的内容 + stopped: true（不抛错，让上层保留半成品）。
   */
  async function requestOnceStream(
    msgs: ChatMessage[],
    useTools: boolean,
    allowRetry: boolean,
    externalSignal: AbortSignal | undefined,
    round: number
  ): Promise<{ content: string; reasoning: string; toolCalls: ToolCall[]; stopped: boolean; usage?: TokenUsageRaw }> {
    let lastError: Error | null = null
    let urlIdx = 0
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const controller = new AbortController()
      const onExternalAbort = (): void => controller.abort()
      if (externalSignal) {
        if (externalSignal.aborted) controller.abort()
        else externalSignal.addEventListener('abort', onExternalAbort)
      }
      const timer = setTimeout(() => controller.abort(), timeoutSec * 1000)

      // 累积变量放 try 外：被中止时 catch 里能拿到已生成的半成品
      let content = ''
      let reasoning = ''
      let usage: TokenUsageRaw | undefined
      const toolSlots: Record<number, { id?: string; type?: string; name?: string; args: string }> = {}

      try {
        const body: Record<string, unknown> = {
          model: cfg.model.trim(),
          messages: msgs,
          stream: true,
          temperature: typeof cfg.temperature === 'number' ? cfg.temperature : 0.7
        }
        if (typeof cfg.maxTokens === 'number' && cfg.maxTokens > 0) body.max_tokens = cfg.maxTokens
        if (useTools && options?.tools) {
          body.tools = options.tools.map((t) => ({
            type: 'function',
            function: { name: t.name, description: t.description, parameters: t.parameters ?? { type: 'object', properties: {} } }
          }))
        }
        const res = await fetch(urls[urlIdx], {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cfg.apiKey.trim()}`
          },
          body: JSON.stringify(body),
          signal: controller.signal
        })

        // 404 且还有备用地址（MaaS /api/v1 → /compatible-mode/v1）：切换地址，不消耗重试次数
        if (res.status === 404 && urlIdx < urls.length - 1) {
          urlIdx++
          attempt--
          continue
        }
        // 可重试的瞬时错误：限流与 5xx
        if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
          lastError = new Error(`HTTP ${res.status}`)
          await sleep(500 * (attempt + 1))
          continue
        }
        if (!res.ok) {
          const errText = await res.text().catch(() => '')
          throw new Error(`接口返回 ${res.status}: ${errText.slice(0, 300)}`)
        }
        if (!res.body) throw new Error('接口不支持流式响应')

        // SSE 逐行解析
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buf = ''
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          buf += decoder.decode(value, { stream: true })
          let nl: number
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).trim()
            buf = buf.slice(nl + 1)
            if (!line.startsWith('data:')) continue
            const payload = line.slice(5).trim()
            if (payload === '[DONE]') continue
            let chunk: {
              choices?: Array<{ delta?: { content?: string; reasoning_content?: string; tool_calls?: ToolCall[] } }>
              usage?: TokenUsageRaw
            }
            try {
              chunk = JSON.parse(payload)
            } catch {
              continue // 个别分片不完整，跳过
            }
            // 流式响应的 usage 通常出现在最后一个分片；有则记录
            if (chunk.usage && typeof chunk.usage === 'object') usage = chunk.usage as TokenUsageRaw
            const delta = chunk.choices?.[0]?.delta
            if (!delta) continue
            if (typeof delta.reasoning_content === 'string') {
              reasoning += delta.reasoning_content
              options?.onReasoning?.(delta.reasoning_content, round)
            }
            if (typeof delta.content === 'string') {
              content += delta.content
              options?.onDelta?.(delta.content, round)
            }
            if (Array.isArray(delta.tool_calls)) {
              for (const tc of delta.tool_calls) {
                const idx = slotIndex(toolSlots, tc.index)
                const slot = toolSlots[idx] ?? (toolSlots[idx] = { args: '' })
                if (tc.id) slot.id = tc.id
                if (tc.type) slot.type = tc.type
                if (tc.function?.name) slot.name = tc.function.name
                if (tc.function?.arguments) slot.args += tc.function.arguments
              }
            }
          }
        }
        const toolCalls = collectToolCalls(toolSlots)
        return { content, reasoning, toolCalls, stopped: false, usage }
      } catch (e) {
        lastError = e instanceof Error ? e : new Error(String(e))
        const aborted = controller.signal.aborted || Boolean(externalSignal?.aborted)
        // 被外部信号（用户停止）或超时中止：把半成品交还上层，不再重试
        if (aborted) {
          const toolCalls = collectToolCalls(toolSlots)
          return { content, reasoning, toolCalls, stopped: true, usage }
        }
        if (attempt < maxRetries && allowRetry && lastError.message.includes('fetch failed')) {
          await sleep(500 * (attempt + 1))
          continue
        }
        throw lastError
      } finally {
        clearTimeout(timer)
        externalSignal?.removeEventListener('abort', onExternalAbort)
      }
    }
    throw lastError ?? new Error('请求失败')
  }

  const working = [...messages]
  let lastContent = ''
  let lastReasoning = ''
  const trace: ToolCallTrace[] = []

  for (let round = 0; round <= maxToolRounds; round++) {
    let resp: { content: string; reasoning: string; toolCalls: ToolCall[]; stopped: boolean; usage?: TokenUsageRaw }
    try {
      resp = await requestOnceStream(withSystem(working, hasTools), hasTools, true, options?.signal, round)
      // 每次成功的 API 调用（无论是否走工具轮次）都上报 usage，用于本地统计
      try {
        options?.onUsage?.(resp.usage, round)
      } catch {
        /* 统计回调异常不影响对话 */
      }
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e))
      // 工具参数导致 400/422（模型不支持 function calling）：降级为纯文本重试一次
      if (hasTools && /接口返回 4(00|22)/.test(err.message) && round === 0) {
        const fallback = await requestOnceStream(withSystem(working, false), false, true, options?.signal, round)
        try {
          options?.onUsage?.(fallback.usage, round)
        } catch {
          /* 统计回调异常不影响对话 */
        }
        return {
          content: fallback.content || '（模型未返回文本）',
          reasoning: fallback.reasoning || undefined,
          toolCalls: trace,
          stopped: fallback.stopped
        }
      }
      throw err
    }

    // 用户点击「停止」：保留已生成的内容与思考过程
    if (resp.stopped) {
      return {
        content: resp.content || lastContent,
        reasoning: resp.reasoning || lastReasoning || undefined,
        toolCalls: trace,
        stopped: true
      }
    }

    if (resp.content) lastContent = resp.content
    if (resp.reasoning) lastReasoning = resp.reasoning

    const calls = resp.toolCalls?.filter((c) => c.function?.name) ?? []
    if (calls.length === 0 || !hasTools || round >= maxToolRounds) {
      // 只有「模型还想调工具、但被轮次上限截断」才提示；正常自然结束不打扰用户
      if (hasTools && calls.length > 0 && round >= maxToolRounds) {
        try { options?.onNotice?.(roundLimitNotice(maxToolRounds), round) } catch { /* 提示失败不影响主流程 */ }
      }
      const content =
        lastContent || (calls.length > 0 ? `已调用 ${calls.length} 个工具，但模型未返回最终文本。` : '（模型未返回文本）')
      return { content, reasoning: lastReasoning || undefined, toolCalls: trace, stopped: false }
    }

    // 只把「实际执行了」的调用写回 assistant 消息。
    // 之前写未过滤的 resp.toolCalls：若某个槽位缺 function.name，会出现没有对应 tool 结果的悬空调用，
    // 严格服务端（DashScope 类）会回 400/422。calls 与下面的 tool 消息严格一一对应。
    working.push({
      role: 'assistant',
      content: resp.content,
      ...(calls.length > 0 ? { tool_calls: calls } : {})
    } as ChatMessage)

    // 先解析本轮所有调用（保持模型返回的原始顺序）
    const parsed = calls.map((call, callIdx) => {
      const name = call.function?.name ?? ''
      // 加序号：provider 不带 id 时同名工具并行会拿到相同 fallback id，tool 消息无法对齐
      const callId = call.id ?? `call_${round}_${callIdx}_${name}`
      const rawArgs = call.function?.arguments ?? ''
      const parsedArgs = parseToolArguments(rawArgs)
      return { name, callId, rawArgs, callArgs: parsedArgs.args, argError: parsedArgs.error, label: options?.toolLabel?.(name) }
    })

    // 通知渲染层：全部即将执行
    for (const p of parsed) {
      try {
        options?.onToolEvent?.({ id: p.callId, round, phase: 'start', name: p.name, label: p.label, args: p.rawArgs })
      } catch {
        /* 忽略事件回调自身异常 */
      }
    }

    // 同一轮无依赖的工具调用并行执行
    const outcomes = await Promise.all(parsed.map(async (p) => {
      const startedAt = Date.now()
      let result: string
      let state: 'done' | 'failed' = 'done'
      try {
        // 参数 JSON 非法时不执行工具，避免用空参数产生错误副作用；把错误回给模型让它修正
        if (p.argError) {
          state = 'failed'
          result = `工具参数错误：${p.argError} 请根据工具的参数定义重新调用。`
        } else {
          result = await options!.toolExecutor!(p.name, p.callArgs, mode)
        }
      } catch (e) {
        result = `工具执行失败：${(e as Error).message}`
        state = 'failed'
      }
      return { p, result, clipped: clipToolResult(result), state, durationMs: Date.now() - startedAt }
    }))

    // 按原始顺序写入留痕、结束事件与 tool 消息
    for (const o of outcomes) {
      trace.push({ id: o.p.callId, name: o.p.name, label: o.p.label, args: o.p.rawArgs, result: o.clipped, state: o.state, durationMs: o.durationMs })

      try {
        options?.onToolEvent?.({
          id: o.p.callId,
          round,
          phase: 'end',
          name: o.p.name,
          label: o.p.label,
          args: o.p.rawArgs,
          result: o.clipped,
          state: o.state,
          durationMs: o.durationMs
        })
      } catch {
        /* 忽略事件回调自身异常 */
      }

      working.push({
        role: 'tool',
        // 与 UI 留痕一致使用截断版：单个工具超长输出不该把上下文顶爆（触发 400）或让成本暴涨
        content: o.clipped,
        tool_call_id: o.p.callId
      } as unknown as ChatMessage)
    }
  }

  return { content: lastContent || '（模型未返回文本）', reasoning: lastReasoning || undefined, toolCalls: trace, stopped: false }
}

/** 测试模型连接：发一个最小请求验证配置可用（参照 Shorekeeper SETTINGS_TEST_CONNECTION） */
export async function testConnection(cfg: LlmConfig): Promise<TestConnectionResult> {
  const start = Date.now()
  if (!cfg.baseURL.trim() || !cfg.apiKey.trim() || !cfg.model.trim()) {
    return { ok: false, error: '请先填写接口地址、API Key 与模型名' }
  }

  const baseURL = cfg.baseURL.trim().replace(/\/+$/, '')
  const urls = chatURLs(baseURL)
  const timeoutSec = cfg.timeoutSec > 0 ? cfg.timeoutSec : 120
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.min(timeoutSec, 30) * 1000)

  let lastBody = ''
  try {
    for (let idx = 0; idx < urls.length; idx++) {
      const res = await fetch(urls[idx], {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey.trim()}`
        },
        body: JSON.stringify({
          model: cfg.model.trim(),
          messages: [{ role: 'user', content: '你好' }],
          max_tokens: 8,
          stream: false
        }),
        signal: controller.signal
      })
      const latencyMs = Date.now() - start

      if (res.status === 404 && idx < urls.length - 1) {
        lastBody = await res.text().catch(() => '')
        continue // 切到备用地址（MaaS /api/v1 → /compatible-mode/v1）
      }

      if (!res.ok) {
        lastBody = await res.text().catch(() => '')
        if (res.status === 404) {
          return {
            ok: false,
            latencyMs,
            error: `HTTP 404：该地址不支持 /chat/completions。阿里云 MaaS 网关请使用兼容模式地址（…/compatible-mode/v1）；若已使用该地址，请检查模型名是否正确。`
          }
        }
        return { ok: false, latencyMs, error: `HTTP ${res.status}：${lastBody.slice(0, 240)}` }
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>
      }
      const content = data.choices?.[0]?.message?.content
      if (!content) return { ok: false, latencyMs, error: '接口返回为空，请检查模型名是否正确' }
      return {
        ok: true,
        latencyMs,
        model: cfg.model.trim(),
        provider: cfg.provider || detectProvider(cfg)
      }
    }
    return { ok: false, error: `HTTP 404：${lastBody.slice(0, 200)}` }
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e))
    return { ok: false, latencyMs: Date.now() - start, error: err.name === 'AbortError' ? '连接超时' : err.message }
  } finally {
    clearTimeout(timer)
  }
}

/** 获取模型列表：调用 OpenAI 兼容的 GET /models（参照参考图的「连接并获取模型」） */
export async function fetchModelList(cfg: LlmConfig): Promise<ModelListResult> {
  const start = Date.now()
  if (!cfg.baseURL.trim() || !cfg.apiKey.trim()) {
    return { ok: false, error: '请先填写接口地址与 API Key，再获取模型列表' }
  }

  const baseURL = cfg.baseURL.trim().replace(/\/+$/, '')
  const timeoutSec = cfg.timeoutSec > 0 ? cfg.timeoutSec : 120
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.min(timeoutSec, 30) * 1000)

  const getJson = async (url: string): Promise<{ status: number; text: string }> => {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${cfg.apiKey.trim()}` },
      signal: controller.signal
    })
    return { status: res.status, text: await res.text().catch(() => '') }
  }

  try {
    const first = await getJson(`${baseURL}/models`)
    const latencyMs = Date.now() - start

    if (![200, 201].includes(first.status)) {
      if (first.status === 404) {
        return {
          ok: false,
          latencyMs,
          error: `该接口不支持模型列表查询（HTTP 404）。部分网关（如火山方舟推理接入点、专属网关）不开放 /models 端点，可直接在下方手填模型名。`
        }
      }
      return { ok: false, latencyMs, error: `HTTP ${first.status}：${first.text.slice(0, 240)}` }
    }

    const parseBody = (text: string): { ids: string[]; maas?: { total: number; pageSize: number; pageNo: number } } => {
      try {
        const data = JSON.parse(text)
        // 阿里云 MaaS 网关：output.models[].model
        if (data?.output && Array.isArray(data.output.models)) {
          const ids = data.output.models
            .map((m: { model?: string; name?: string }) => m.model ?? m.name ?? '')
            .filter((s: string) => typeof s === 'string' && s.trim().length > 0)
            .map((s: string) => s.trim())
          return {
            ids,
            maas: {
              total: Number(data.output.total) || 0,
              pageSize: Number(data.output.page_size) || ids.length,
              pageNo: Number(data.output.page_no) || 1
            }
          }
        }
        // OpenAI 兼容：data[].id / data[].model / data[].name
        if (Array.isArray(data.data)) {
          const ids = data.data
            .map((m: { id?: string; model?: string; name?: string }) => m.id ?? m.model ?? m.name ?? '')
            .filter((s: string) => typeof s === 'string' && s.trim().length > 0)
            .map((s: string) => s.trim())
          return { ids }
        }
        // 简单格式：models[] 字符串数组
        if (Array.isArray(data.models)) {
          const ids = data.models.filter((s: string) => typeof s === 'string' && s.trim().length > 0).map((s: string) => s.trim())
          return { ids }
        }
        return { ids: [] }
      } catch {
        return { ids: [] }
      }
    }

    const firstParsed = parseBody(first.text)

    // MaaS 网关分页拉全量：page_size=100，串行但每页快，受总超时约束
    if (firstParsed.maas && firstParsed.maas.total > firstParsed.ids.length) {
      const { total, pageSize, pageNo } = firstParsed.maas
      const size = 100
      const totalPages = Math.ceil(total / size)
      const ids = new Set(firstParsed.ids)
      for (let p = pageNo + 1; p <= totalPages; p++) {
        if (controller.signal.aborted) break
        const r = await getJson(`${baseURL}/models?page_no=${p}&page_size=${size}`)
        if (![200, 201].includes(r.status)) break
        const chunk = parseBody(r.text)
        chunk.ids.forEach((s) => ids.add(s))
      }
      const unique = [...ids].sort((a, b) => a.localeCompare(b))
      if (unique.length === 0) {
        return { ok: false, latencyMs, error: '接口已响应，但未解析到任何模型。可直接在下方手填模型名。' }
      }
      return { ok: true, latencyMs, models: unique, count: unique.length }
    }

    const unique = [...new Set(firstParsed.ids)].sort((a, b) => a.localeCompare(b))
    if (unique.length === 0) {
      return { ok: false, latencyMs, error: '接口已响应，但未解析到任何模型（返回格式不支持）。可直接在下方手填模型名。' }
    }
    return { ok: true, latencyMs, models: unique, count: unique.length }
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e))
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: err.name === 'AbortError' ? '连接超时' : err.message
    }
  } finally {
    clearTimeout(timer)
  }
}

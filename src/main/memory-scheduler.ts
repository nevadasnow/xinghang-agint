import { loadConfig } from './store'
import { bumpRoundCount, replaceL1Field, upsertL0Field, addL2Memory } from './memory'
import { judgeRecentTurns } from './memory-judge'
import type { MemoryCandidate } from './memory-judge'

/**
 * P1 记忆自动积累：调度器（轮次驱动 + 异步队列）。
 *
 * 每轮对话结束时由 index.ts 调用 scheduleMemoryWrite(userInput, assistantReply, conversationId)。
 * - roundCount 每轮 +1（跨会话累积，存 l1.roundCount）
 * - 每 JUDGE_INTERVAL 轮，对最近 CONTEXT_TURNS 轮做一次 judge 提取并落库
 * - 所有操作走简单异步串行队列（promise chain + 超时 + catch），绝不阻塞对话
 * - memoryAutoEnabled 关闭时直接跳过（手动记忆不受影响）
 */

const JUDGE_INTERVAL = 6
const CONTEXT_TURNS = 8
/** 内存里保留的最近轮次上限（超过则丢弃最早） */
const MAX_RECENT_TURNS = CONTEXT_TURNS * 2
/** 单次 judge 最多截取的用户消息长度（防超长输入） */
const MAX_INPUT_CHARS = 4000

interface RecentTurn {
  seq: number
  userInput: string
  assistantReply: string
}

/** 把候选字段归一到 L1 白名单（照 Cyrene guessL1Field 的精简语义） */
function resolveL1Field(field: string | undefined, content: string): 'recentGoals' | 'recentPreferences' | 'currentProject' {
  const f = (field ?? '').toLowerCase()
  if (f.includes('goal') || f.includes('目标') || f.includes('计划')) return 'recentGoals'
  if (f.includes('project') || f.includes('项目') || f.includes('课题') || f.includes('在做的')) return 'currentProject'
  return 'recentPreferences'
}

class MemoryScheduler {
  private recentTurns: RecentTurn[] = []
  private nextSeq = 0
  /** 异步串行队列：记忆维护绝不在对话路径上等待 */
  private queue: Promise<unknown> = Promise.resolve()

  scheduleMemoryWrite(userInput: string, assistantReply: string, conversationId: string): void {
    const cfg = loadConfig()
    if (cfg.memoryAutoEnabled === false) return
    if (!userInput || !String(userInput).trim()) return

    const seq = ++this.nextSeq
    this.recentTurns.push({ seq, userInput: String(userInput).slice(0, MAX_INPUT_CHARS), assistantReply: String(assistantReply ?? '') })
    if (this.recentTurns.length > MAX_RECENT_TURNS) {
      this.recentTurns = this.recentTurns.slice(-MAX_RECENT_TURNS)
    }

    this.queue = this.queue
      .then(() => this.runQueued(seq, conversationId))
      .catch((e) => {
        console.error('[memory-scheduler] 记忆维护失败（不影响对话）:', (e as Error)?.message)
      })
  }

  private async runQueued(seq: number, conversationId: string): Promise<void> {
    // 执行时再查一次开关（用户可能已关）
    if (loadConfig().memoryAutoEnabled === false) return
    try {
      const roundCount = bumpRoundCount()
      if (roundCount % JUDGE_INTERVAL !== 0) return

      const turns = this.recentTurns
        .filter((t) => t.seq <= seq)
        .slice(-CONTEXT_TURNS)
        .map((t) => ({ userInput: t.userInput, assistantReply: t.assistantReply }))

      const { candidates } = await judgeRecentTurns(turns, conversationId ?? '')
      if (candidates.length > 0) this.writeCandidates(candidates)
      console.log(`[memory-scheduler] 第 ${roundCount} 轮提取：候选 ${candidates.length} 条`)
    } catch (e) {
      console.warn('[memory-scheduler] judge 执行失败（本轮仍会计数）:', (e as Error)?.message)
    }
  }

  /** 落库：L0 白名单 upsert（isPinned 锁定跳过）/ L1 覆盖 / L2 新增 */
  private writeCandidates(candidates: MemoryCandidate[]): void {
    for (const c of candidates) {
      try {
        if (c.layer === 'L0') {
          if (c.field && (c.field === 'preferredName' || c.field === 'occupation' || c.field === 'longTermInterests' || c.field === 'language' || c.field === 'permanentNote')) {
            upsertL0Field(c.field, c.content)
          } else {
            console.warn(`[memory-scheduler] L0 非法字段 "${c.field}"，跳过`)
          }
        } else if (c.layer === 'L1') {
          replaceL1Field(resolveL1Field(c.field, c.content), c.content)
        } else if (c.layer === 'L2') {
          addL2Memory({
            content: c.content,
            slug: c.slug,
            sourceQuote: c.sourceQuote,
            triggerText: c.triggerText,
            sourceConversationId: c.sourceConversationId
          })
        }
      } catch (e) {
        console.warn('[memory-scheduler] 写入单条候选失败（跳过）:', (e as Error)?.message)
      }
    }
  }
}

export const memoryScheduler = new MemoryScheduler()

/** 每轮对话结束时调用（主进程 runChatStream 成功回复后） */
export function scheduleMemoryWrite(userInput: string, assistantReply: string, conversationId: string): void {
  memoryScheduler.scheduleMemoryWrite(userInput, assistantReply, conversationId)
}

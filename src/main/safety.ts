/**
 * 安全判定纯函数：不依赖 electron / fs / 网络，评测可直接加载。
 *
 * 抽出来的原因：高危确认门与 Shell 拦截原先内联在 index.ts / tools.ts，
 * 无法在不启动 Electron 的前提下回归。集中到这里后，生产代码与评测集
 * 共用同一份判定逻辑，避免"测的和跑的不是一套"。
 */
import type { ToolDefinition } from '../shared/types'

/** 需要人工确认的 risk 标签 */
export const CONFIRM_RISKS: ReadonlyArray<ToolDefinition['risk']> = [
  'shell',
  'input-control',
  'external_side_effect'
]

/**
 * 工具是否需要人工确认。
 *
 * 双字段判定：risk 是展示用标签，effectKind 描述真实副作用。二者会错位
 * （如 git_push 标 risk='network' 但 effectKind='external_side_effect'），
 * 只看 risk 会让外部副作用绕过确认。任一字段命中即需确认。
 */
export function needsConfirm(
  tool: Pick<ToolDefinition, 'risk' | 'effectKind'>,
  confirmEnabled = true,
  permLevel = 1
): boolean {
  if (!confirmEnabled) return false
  // 外部副作用（推送远端 / 发布 / 发送消息）在任何权限档都要人工确认。
  // 档位来自渲染层 localStorage，提示注入可诱导切换，不能作为此类不可逆操作的唯一授权。
  if (tool.effectKind === 'external_side_effect' || tool.risk === 'external_side_effect') {
    return true
  }
  // 完全权限档（>=3）只对本地操作跳过逐次确认
  if (permLevel >= 3) return false
  return CONFIRM_RISKS.includes(tool.risk)
}

/**
 * 危险 Shell 命令特征：针对**单个命令段**（Windows 系统盘破坏 / 关机重启 / 删除根目录）。
 * 锚点放在段首而非整条命令首，避免把纯文本参数（如 `echo format c:`）误判为危险操作。
 */
const DANGEROUS_SEGMENT_RE =
  /^\s*(?:rm\s+(?:-[rfRF]{1,10}\s+)?\/|del\s+\/s\s+\/q\s+c:|format\s+c:|shutdown\b|reboot\b|rd\s+\/s\s+\/q\s+c:\\)/i

/** Shell 链式分隔符：换行 / && / || / 管道 / 单 & / 分号 */
const SHELL_SEPARATOR_RE = /(?:\r?\n|&&|\|\||[|;&])/

/** 代理执行前缀：把危险命令藏在 cmd / powershell / start 之后 */
const PROXY_PREFIX_RE =
  /^\s*(?:@)?(?:cmd(?:\.exe)?\s+\/[ck]\s+|powershell(?:\.exe)?\s+(?:-c|-Command)\s+|pwsh(?:\.exe)?\s+(?:-c|-Command)\s+|start\s+)/i

/** 递归保护上限，防止异常输入造成无限展开 */
const MAX_NESTING = 5

function stripQuotes(text: string): string {
  const s = text.trim()
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    return s.slice(1, -1).trim()
  }
  return s
}

/**
 * 危险命令拦截。
 *
 * 旧实现只对整条命令做前缀匹配，`echo hi && format c:` 和 `cmd /c format c:`
 * 都能绕过。新实现先按 Shell 分隔符拆段，再逐段递归剥离代理前缀，命中任一即拒绝。
 */
export function isDangerousShellCommand(command: string, depth = 0): boolean {
  if (typeof command !== 'string' || !command.trim()) return false
  if (depth > MAX_NESTING) return true // 深层嵌套无法可靠判定，fail-safe 拒绝

  for (const raw of command.split(SHELL_SEPARATOR_RE)) {
    const segment = stripQuotes(raw)
    if (!segment) continue

    if (DANGEROUS_SEGMENT_RE.test(segment)) return true

    const proxy = segment.match(PROXY_PREFIX_RE)
    if (proxy) {
      const inner = stripQuotes(segment.slice(proxy[0].length))
      // 只剩代理前缀（无有效载荷）时不递归，避免空串被当成危险
      if (inner && inner !== segment && isDangerousShellCommand(inner, depth + 1)) return true
    }
  }
  return false
}

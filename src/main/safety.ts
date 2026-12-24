/**
 * 安全判定纯函数：不依赖 electron / fs / 网络，评测可直接加载。
 *
 * 抽出来的原因：高危确认门与 Shell 拦截原先内联在 index.ts / tools.ts，
 * 无法在不启动 Electron 的前提下回归。集中到这里后，生产代码与评测集
 * 共用同一份判定逻辑，避免"测的和跑的不是一套"。
 */
import type { ToolDefinition } from '../shared/types'

/** 需要人工确认的 risk 标签（本地写操作包含在内，完全权限档可跳过） */
export const CONFIRM_RISKS: ReadonlyArray<ToolDefinition['risk']> = [
  'shell',
  'input-control',
  'external_side_effect',
  'fs-write'
]

/**
 * Windows 下执行模型给出的 shell 命令时，必须用 verbatim 参数 + /s /c 外层包裹。
 * 否则 Node 会把命令里的引号转义成 \" 再交给 cmd.exe，cmd 不认识这种转义，
 * 带引号的路径会变成非法语法（"文件名、目录名或卷标语法不正确"）。
 * 抽成纯函数供生产与评测共用，避免参数形态再次漂移。
 */
export function windowsCmdArgs(command: string): string[] {
  return ['/d', '/s', '/c', `"${command}"`]
}

/**
 * 权限档归一化：只接受 1/2/3，越界一律回落 1（fail-safe 最保守）。
 * 供配置读取、setPermLevel IPC 与评测共用，避免各处校验漂移。
 */
export function clampPermLevel(value: unknown): 1 | 2 | 3 {
  const n = Number(value)
  return n === 2 || n === 3 ? n : 1
}

/** 会改变远端状态的 HTTP 方法：即使工具被标成 read，也不能绕过确认 */
const MUTATING_HTTP_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** 网络工具统一的安全提示文案 */
export const LOCAL_BLOCK_MSG =
  '出于安全考虑，这个工具不会请求本机或内网地址（localhost / 127.0.0.1 / 私有网段 / 云元数据）。如果你确实要调试本地服务，请直接在终端里用 curl。'

/** 把主机名归一化成可判定的 IPv4 文本，覆盖十进制与 IPv6 映射等绕过写法 */
function normalizeHost(host: string): string {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  const mapped = h.match(/::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/)
  if (mapped) return mapped[1]
  // URL 会把 ::ffff:127.0.0.1 规范化成十六进制 ::ffff:7f00:1，直接标记为回环
  if (/^::ffff:/.test(h)) return '127.0.0.1'
  if (/^\d+$/.test(h)) {
    const n = Number(h)
    if (Number.isFinite(n) && n >= 0 && n <= 0xffffffff) {
      return `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`
    }
  }
  return h
}

/** 判断 URL 是否指向本机/内网/元数据地址；解析失败一律拦截（fail-safe） */
export function looksLocal(url: string): boolean {
  try {
    const host = normalizeHost(new URL(url).hostname)
    if (host === 'localhost' || host.endsWith('.localhost')) return true
    if (host === '::1' || host === '0:0:0:0:0:0:0:1' || host === '::' || host === '0.0.0.0') return true
    if (host === '127.0.0.1' || host.startsWith('127.')) return true
    if (/^10\./.test(host)) return true
    if (/^192\.168\./.test(host)) return true
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true
    if (/^169\.254\./.test(host)) return true
    if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return true
    if (/^192\.0\.0\./.test(host)) return true
    if (/^198\.(18|19)\./.test(host)) return true
    return false
  } catch {
    return true
  }
}

/**
 * 工具是否需要人工确认。
 *
 * 双字段判定：risk 是展示用标签，effectKind 描述真实副作用。二者会错位
 * （如 git_push 标 risk='network' 但 effectKind='external_side_effect'），
 * 只看 risk 会让外部副作用绕过确认。任一字段命中即需确认。
 */
/** 共享判定核心：args 可选，用于识别静态标签看不出的副作用 */
function decideConfirm(
  tool: Pick<ToolDefinition, 'risk' | 'effectKind'>,
  args: Record<string, unknown> | undefined,
  confirmEnabled: boolean,
  permLevel: number
): boolean {
  if (!confirmEnabled) return false
  // 外部副作用（推送远端 / 发布 / 发送消息）在任何权限档都要人工确认。
  // 档位来自渲染层 localStorage，提示注入可诱导切换，不能作为此类不可逆操作的唯一授权。
  if (tool.effectKind === 'external_side_effect' || tool.risk === 'external_side_effect') {
    return true
  }
  // HTTP 写方法有远端副作用，但工具静态标的是 effectKind='read'，
  // 必须在拿到实际 method 后动态判定，否则 DELETE 会被当成只读放行。
  if (hasMutatingHttpMethod(tool, args)) return true
  // 网络 + 写本地文件（如 download_file 写任意路径）：低权限档需确认
  if (tool.risk === 'network' && tool.effectKind === 'mutation') {
    if (permLevel >= 3) return false
    return true
  }
  // 完全权限档（>=3）只对本地操作跳过逐次确认
  if (permLevel >= 3) return false
  return CONFIRM_RISKS.includes(tool.risk)
}

/** 仅针对网络类工具：识别 POST/PUT/PATCH/DELETE，避免静态 read 标签绕过确认 */
function hasMutatingHttpMethod(
  tool: Pick<ToolDefinition, 'risk' | 'effectKind'>,
  args?: Record<string, unknown>
): boolean {
  if (!args || typeof args.method !== 'string') return false
  if (tool.risk !== 'network') return false
  return MUTATING_HTTP_METHODS.has(args.method.toUpperCase())
}

/** 无参数场景的确认判定（评测与旧调用方使用） */
export function needsConfirm(
  tool: Pick<ToolDefinition, 'risk' | 'effectKind'>,
  confirmEnabled = true,
  permLevel = 1
): boolean {
  return decideConfirm(tool, undefined, confirmEnabled, permLevel)
}

/** 带本次参数的确认判定，供 toolExecutor 动态识别 HTTP 写方法 */
export function needsConfirmWithArgs(
  tool: Pick<ToolDefinition, 'risk' | 'effectKind'>,
  args: Record<string, unknown>,
  confirmEnabled = true,
  permLevel = 1
): boolean {
  return decideConfirm(tool, args, confirmEnabled, permLevel)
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

/**
 * PowerShell 危险命令检测（run_powershell 专用）。
 *
 * 为什么单独写：cmd 版的 DANGEROUS_SEGMENT_RE 只认 del/format/shutdown 这些
 * cmd 语法，PowerShell 的 Remove-Item -Recurse -Force C:\ 之类它一个都不认识。
 * 若 run_powershell 只过 cmd 检测，等于给危险操作开了后门。
 *
 * 判定策略：按 PowerShell 分隔符拆段 → 去掉调用运算符 & 与引号 → 命中破坏性
 * cmdlet（含常用别名）即拒绝。拿不准的（深层嵌套/编码字符串）fail-safe 拒绝。
 */
const PS_SEPARATOR_RE = /(?:\r?\n|;|\||&&|\|\|)/

/** 破坏性 cmdlet / 别名：删库、格式化卷、关机重启、停进程树、改注册表 */
const PS_DANGEROUS_RE =
  /^\s*(?:&\s*)?(?:['"])?(?:Remove-Item|ri|rm|del|erase|Format-Volume|Clear-Disk|Stop-Computer|Restart-Computer|Stop-Process|sp|kill|Remove-PSDrive|Set-ItemProperty|Remove-ItemProperty|rd|rmdir)\b/i

/** 明显指向系统盘/根目录的参数（配合上面 cmdlet 才危险，单独出现不拦） */
const PS_TARGET_RE = /(?:[a-z]:\\?$|\\$|^\/$|(?:-Path|-LiteralPath)\s+['"]?[a-z]:\\?['"]?)/i

/**
 * PowerShell 命令是否危险。
 * - 命中破坏性 cmdlet 且带 -Recurse/-Force 或指向系统盘/根目录 → 危险
 * - 直接关机/重启/清盘/格式化 → 无条件危险
 * - 编码调用（FromBase64String / -EncodedCommand）无法判定 → fail-safe 危险
 */
export function isDangerousPowerShellCommand(command: string, depth = 0): boolean {
  if (typeof command !== 'string' || !command.trim()) return false
  if (depth > MAX_NESTING) return true
  // 编码命令无法静态判定载荷，一律拒绝
  if (/-EncodedCommand\b|FromBase64String\b/i.test(command)) return true

  for (const raw of command.split(PS_SEPARATOR_RE)) {
    let seg = stripQuotes(raw).trim()
    // 去掉开头的调用运算符 & 与可能的括弧
    seg = seg.replace(/^&\s*/, '').replace(/^\(\s*/, '').trim()
    if (!seg) continue

    if (/^(?:Format-Volume|Clear-Disk|Stop-Computer|Restart-Computer)\b/i.test(seg)) return true

    const m = seg.match(PS_DANGEROUS_RE)
    if (!m) continue
    // 删除类：带 Recurse/Force 或目标指向系统盘/根目录 → 危险
    if (/-Recurse\b|-Force\b/i.test(seg) || PS_TARGET_RE.test(seg)) return true
    // 直接删 C:\ 之类（无开关但路径是根）
    if (/(?:rm|ri|Remove-Item|del)\s+['"]?[a-z]:\\/i.test(seg)) return true
  }
  return false
}

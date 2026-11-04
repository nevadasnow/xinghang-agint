import { spawn, type ChildProcess } from 'child_process'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'fs'
import { createHash } from 'crypto'
import { once } from 'events'
import { dirname, join, resolve } from 'path'
import { app } from 'electron'
import { cleanForSpeech, refFingerprint } from './tts'

/**
 * IndexTTS 本地引擎（参照 D:\shorekeeper-agent 的实现逐行移植）。
 *
 * 运行时布局：
 *   <installDir>/IndexTTSRuntime/
 *     python313/python.exe          内置 Python（拷贝自源项目）
 *     index-tts/                    引擎仓库（checkpoints_1_5 模型 + .venv）
 *     index-tts/checkpoints_1_5     1.5 低显存模型（gpt.pth + bigvgan_generator.pth）
 *   resources/indextts/runner.py    子进程入口（stdin/stdout JSON 协议）
 *
 * 通信协议（与源项目一致）：
 *   spawn python runner.py，stdin 写 {id, text, voice, output, lang}
 *   stdout 行内嵌 "@@INDEXTTS@@" + JSON：ready / result / error / fatal
 *
 * 设计取舍：
 *   1) 常驻子进程：首个请求加载模型（最长 5 分钟），之后复用；
 *   2) 本地缓存：userData/tts-cache/indextts/sha1(refAudio\0text).wav；
 *   3) 运行设备 cuda/cpu 通过 INDEXTTS_DEVICE 注入（切换设备会重启进程）。
 */

const PREFIX = '@@INDEXTTS@@'
const LOAD_TIMEOUT_MS = 5 * 60 * 1000
const SYNTH_TIMEOUT_MS = 10 * 60 * 1000

export interface IndexTtsParams {
  /** 待合成文本 */
  text: string
  /** 参考音频绝对路径（决定克隆音色） */
  refAudio: string
  /** 运行设备：cuda=NVIDIA GPU；cpu=CPU */
  device: 'cuda' | 'cpu'
  /** 语言（默认 ZH） */
  lang?: string
  /** true = 跳过本地缓存强制重新合成 */
  force?: boolean
}

export interface IndexTtsStatusResult {
  ok: boolean
  message: string
  paths: {
    installDir: string
    python: string
    repo: string
    runner: string
    modelDir: string
  }
}

export interface IndexTtsOut {
  ok: boolean
  dataUrl?: string
  error?: string
  chars?: number
  cached?: boolean
}

let child: ChildProcess | null = null
let ready: Promise<void> | null = null
let signature = ''
let sequence = 0
const pending = new Map<string, { resolve: (p: string) => void; reject: (e: Error) => void }>()

function runtimeInstallRoot(): string {
  return app.isPackaged
    ? join(dirname(process.execPath), 'IndexTTSRuntime')
    : resolve(app.getAppPath(), 'IndexTTSRuntime')
}

/** 解析引擎各部件路径（打包态：exe 同级 IndexTTSRuntime；开发态：项目根 IndexTTSRuntime） */
function defaults() {
  const installDir = runtimeInstallRoot()
  const repo = resolve(join(installDir, 'index-tts'))
  const runtimePython = join(installDir, 'python313', 'python.exe')
  const venvPython = join(repo, '.venv', 'Scripts', 'python.exe')
  const python = existsSync(runtimePython) ? runtimePython : venvPython
  const modelDir = resolve(join(repo, 'checkpoints_1_5'))
  const runner = app.isPackaged
    ? join(process.resourcesPath, 'indextts', 'runner.py')
    : join(app.getAppPath(), 'resources', 'indextts', 'runner.py')
  return { installDir, python, repo, modelDir, runner }
}

/** 引擎就绪检测：检查 python / 引擎仓库 / runner / 1.5 模型四件套 */
export function indexttsStatus(): IndexTtsStatusResult {
  const paths = defaults()
  const missing = [
    paths.python,
    paths.repo,
    paths.runner,
    join(paths.modelDir, 'config.yaml'),
    join(paths.modelDir, 'gpt.pth'),
    join(paths.modelDir, 'bigvgan_generator.pth'),
    join(paths.modelDir, 'bpe.model')
  ].filter((p) => !existsSync(p))
  return {
    ok: missing.length === 0,
    message: missing.length
      ? `IndexTTS 尚未就绪，缺少：${missing.join('；')}`
      : `IndexTTS 1.5 低显存版已就绪（${paths.repo}）`,
    paths
  }
}

/** STT（语音识别）模型就绪检测：faster-whisper 模型目录需含 config.json + model.bin */
export function indexttsSttStatus(modelDir: string): { ok: boolean; message: string } {
  const dir = String(modelDir ?? '').trim()
  if (!dir) return { ok: false, message: '未设置本地模型目录' }
  if (!existsSync(dir)) return { ok: false, message: `模型目录不存在：${dir}` }
  const missing = ['config.json', 'model.bin'].filter((f) => !existsSync(join(dir, f)))
  return missing.length
    ? { ok: false, message: `faster-whisper 模型不完整，缺少：${missing.join('、')}` }
    : { ok: true, message: 'faster-whisper 模型已就绪' }
}

function stopWorker(): void {
  const proc = child
  child = null
  ready = null
  if (proc && !proc.killed) proc.kill()
  for (const item of pending.values()) item.reject(new Error('IndexTTS 进程已停止'))
  pending.clear()
}

/** 拉起/复用常驻引擎进程（python runner），设备或模型目录变化时重启 */
async function ensureWorker(device: 'cuda' | 'cpu'): Promise<void> {
  const status = indexttsStatus()
  if (!status.ok) throw new Error(status.message)
  const paths = status.paths
  const nextSignature = JSON.stringify([paths.python, paths.modelDir, device])
  if (child && signature === nextSignature && ready) return ready
  stopWorker()
  signature = nextSignature
  const tempDir = join(paths.repo, '.tmp')
  mkdirSync(tempDir, { recursive: true })
  ready = new Promise((resolveReady, rejectReady) => {
    const proc = spawn(paths.python, [paths.runner], {
      cwd: paths.repo,
      windowsHide: true,
      env: {
        ...process.env,
        INDEXTTS_MODEL_DIR: paths.modelDir,
        INDEXTTS_DEVICE: device === 'cpu' ? 'cpu' : 'cuda:0',
        PYTHONPATH: [
          join(paths.repo, '.venv', 'Lib', 'site-packages'),
          paths.repo,
          process.env.PYTHONPATH ?? ''
        ].filter(Boolean).join(';'),
        TEMP: tempDir,
        TMP: tempDir,
        PYTHONUTF8: '1'
      }
    })
    child = proc
    let buffer = ''
    proc.stdout?.setEncoding('utf8')
    proc.stdout?.on('data', (chunk: string) => {
      buffer += chunk
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const at = line.indexOf(PREFIX)
        if (at < 0) continue
        try {
          const msg = JSON.parse(line.slice(at + PREFIX.length))
          if (msg.type === 'ready') resolveReady()
          else if (msg.type === 'fatal') rejectReady(new Error(msg.error))
          else if (msg.id && pending.has(msg.id)) {
            const item = pending.get(msg.id)!
            pending.delete(msg.id)
            if (msg.type === 'result') item.resolve(msg.path)
            else item.reject(new Error(msg.error || 'IndexTTS 合成失败'))
          }
        } catch {
          /* 非协议行忽略 */
        }
      }
    })
    let stderr = ''
    proc.stderr?.setEncoding('utf8')
    proc.stderr?.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-5000)
    })
    proc.on('exit', (code) => {
      const error = new Error(`IndexTTS 进程退出（${code ?? 'unknown'}）${stderr ? `：${stderr.slice(-1000)}` : ''}`)
      rejectReady(error)
      if (child === proc) {
        child = null
        ready = null
        for (const item of pending.values()) item.reject(error)
        pending.clear()
      }
    })
  })
  const startup = ready
  const timeout = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error('IndexTTS 模型加载超时（5 分钟）')), LOAD_TIMEOUT_MS)
  })
  return Promise.race([startup, timeout])
}

/** 合成一段文本 → wav → dataUrl（同文本二次朗读走本地缓存） */
export async function indexttsSynthesize(params: IndexTtsParams): Promise<IndexTtsOut> {
  const ref = String(params.refAudio ?? '').trim()
  if (!ref || !existsSync(ref)) {
    return { ok: false, error: '请先选择有效的参考音频（建议 5–15 秒、无背景音乐）' }
  }
  const clean = cleanForSpeech(params.text).replace(/\s+/g, ' ').trim()
  if (!clean) return { ok: false, error: '没有可合成的文本' }
  try {
    await ensureWorker(params.device)
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
  const id = `tts_${Date.now().toString(36)}_${++sequence}`
  const cacheDir = join(app.getPath('userData'), 'tts-cache', 'indextts')
  mkdirSync(cacheDir, { recursive: true })
  // 缓存 key 用参考音频内容指纹（而非路径）：换文件/覆盖同一文件换内容都会自动失效，试听会重新合成
  const hash = createHash('sha1').update(refFingerprint(ref) + '\0' + clean).digest('hex').slice(0, 20)
  const output = join(cacheDir, hash + '.wav')
  let cached = false
  let path = output
  if (!params.force && existsSync(output)) {
    cached = true
  } else {
    cached = false
    const proc = child
    if (!proc) return { ok: false, error: 'IndexTTS 进程不可用' }
    try {
      path = await new Promise<string>((resolveResult, reject) => {
        pending.set(id, { resolve: resolveResult, reject })
        proc.stdin?.write(
          JSON.stringify({ id, text: clean, voice: ref, output, lang: params.lang || 'ZH' }) + '\n'
        )
        setTimeout(() => {
          pending.delete(id)
          reject(new Error('IndexTTS 语音合成超时（10 分钟）'))
        }, SYNTH_TIMEOUT_MS)
      })
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  }
  try {
    const bytes = statSync(path).size
    if (bytes <= 0) return { ok: false, error: 'IndexTTS 输出为空' }
    const b64 = readFileSync(path).toString('base64')
    return { ok: true, dataUrl: `data:audio/wav;base64,${b64}`, chars: clean.length, cached }
  } catch (e) {
    return { ok: false, error: `读取合成音频失败：${(e as Error).message}` }
  }
}

/** 按文本删除 IndexTTS 缓存 wav（hash 规则与合成一致：指纹+\0+clean） */
export function indexttsCacheDeleteText(text: string, refAudio: string): void {
  const clean = cleanForSpeech(text || '').replace(/\s+/g, ' ').trim()
  if (!clean || !refAudio) return
  try {
    const dir = join(app.getPath('userData'), 'tts-cache', 'indextts')
    if (!existsSync(dir)) return
    const hash = createHash('sha1').update(refFingerprint(refAudio) + '\0' + clean).digest('hex').slice(0, 20)
    const p = join(dir, hash + '.wav')
    if (existsSync(p)) unlinkSync(p)
  } catch {
    /* 缓存清理失败不影响主流程 */
  }
}

/** 进程清理（应用退出时调用） */
export function disposeIndexTts(): void {
  stopWorker()
}

/* ================= 1.5 引擎缺失时的自动下载安装（机制移植自 D:\Shorekeeper-Agent-0.22.0） ================= */

export interface IndexTtsInstallProgress {
  stage: 'prepare' | 'download' | 'verify' | 'extract' | 'done' | 'error'
  message: string
  percent: number
  receivedBytes?: number
  totalBytes?: number
}

/** 1.5 运行时安装清单（旧应用同款 release，分片 + sha256 校验） */
const DEFAULT_MANIFEST_URL =
  'https://github.com/ArayaTouka1/SHOREKEEPER-AGENT/releases/download/indextts-runtime-v1.5/indextts-runtime-manifest.json'

/**
 * 下载源：官方 GitHub 直连优先，失败自动切换国内加速镜像。
 * 镜像前缀 + 原 https://github.com/... 完整 URL 即代理转发地址（各镜像均支持 Range 续传转发）。
 */
const DOWNLOAD_BASES = [
  '',
  'https://ghfast.top/',
  'https://gh-proxy.com/',
  'https://mirror.ghproxy.com/'
]

/** 生成候选下载地址：官方在前，镜像依次回退 */
function candidateUrls(url: string): string[] {
  const list: string[] = []
  for (const base of DOWNLOAD_BASES) {
    if (base === '') {
      list.push(url)
    } else if (url.startsWith('https://github.com/')) {
      list.push(base + url)
    } else {
      list.push(url)
    }
  }
  return list
}

const INSTALL_UA = `Shorekeeper-Agent/${app.getVersion?.() || 'dev'}`

/** GET 一个完整 buffer（多源 × 每源 3 次重试，10s 连接超时） */
async function requestBuffer(url: string): Promise<Buffer> {
  const candidates = candidateUrls(url)
  let lastError: unknown
  for (const cand of candidates) {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const res = await fetch(cand, {
          headers: { 'User-Agent': INSTALL_UA },
          signal: AbortSignal.timeout(30_000)
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return Buffer.from(await res.arrayBuffer())
      } catch (error) {
        lastError = error
        if (attempt < 3) await new Promise((done) => setTimeout(done, attempt * 1200))
      }
    }
  }
  throw new Error(`读取安装清单失败（已重试 ${candidates.length * 3} 次，可再次点击继续）：${lastError instanceof Error ? lastError.message : String(lastError)}`)
}

/** 分片下载：多源回退 + Range 断点续传 + 60s 无数据中断 + 每源 3 次重试 + 大小校验 */
async function downloadFile(url: string, output: string, expectedBytes: number, onBytes: (n: number) => void): Promise<void> {
  const candidates = candidateUrls(url)
  let lastError: unknown
  for (const cand of candidates) {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const existing = existsSync(output) ? statSync(output).size : 0
      if (existing > expectedBytes) rmSync(output, { force: true })
      const offset = existsSync(output) ? statSync(output).size : 0
      const controller = new AbortController()
      let idleTimer: NodeJS.Timeout | undefined
      const resetIdleTimer = () => {
        if (idleTimer) clearTimeout(idleTimer)
        idleTimer = setTimeout(() => controller.abort(new Error('下载连接 60 秒无数据')), 60_000)
      }
      try {
        resetIdleTimer()
        const res = await fetch(cand, {
          signal: controller.signal,
          headers: {
            'User-Agent': INSTALL_UA,
            ...(offset > 0 ? { Range: `bytes=${offset}-` } : {})
          }
        })
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
        const append = offset > 0 && res.status === 206
        if (offset > 0 && !append) rmSync(output, { force: true })
        const file = createWriteStream(output, { flags: append ? 'a' : 'w' })
        const reader = res.body.getReader()
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            resetIdleTimer()
            const chunk = Buffer.from(value)
            if (!file.write(chunk)) await once(file, 'drain')
            onBytes(chunk.length)
          }
          await new Promise<void>((resolveClose, reject) => file.end((error: Error | null) => (error ? reject(error) : resolveClose())))
        } catch (error) {
          file.destroy()
          throw error
        }
        if (statSync(output).size !== expectedBytes) {
          throw new Error(`文件大小不完整：${statSync(output).size}/${expectedBytes}`)
        }
        return
      } catch (error) {
        lastError = error
        if (attempt < 3) await new Promise((done) => setTimeout(done, attempt * 2000))
      } finally {
        if (idleTimer) clearTimeout(idleTimer)
      }
    }
  }
  throw new Error(`分片下载失败（已重试 ${candidates.length * 3} 次，可再次点击继续）：${lastError instanceof Error ? lastError.message : String(lastError)}`)
}

/** 安装清单（loadManifest 已保证 parts 非空、archiveSha256 存在） */
type IndexTtsManifest = {
  parts: { name: string; bytes: number; sha256: string; url: string }[]
  archiveBytes?: number
  archiveSha256: string
}

/**
 * 读取安装清单：优先用 .installer 下的本地缓存（上次下载成功已落盘），
 * 无缓存或缓存损坏才联网拉取（多源回退），成功后写入缓存。
 * 这样即使网络不可用，只要分片已完整，重试也能跳过联网直接合并解压。
 */
async function loadManifest(workDir: string): Promise<IndexTtsManifest> {
  const cached = join(workDir, 'indextts-runtime-manifest.json')
  if (existsSync(cached)) {
    try {
      const m = JSON.parse(readFileSync(cached, 'utf8')) as {
        parts?: { name: string; bytes: number; sha256: string; url: string }[]
        archiveBytes?: number
        archiveSha256?: string
      }
      if (m.parts?.length && m.archiveSha256) return m as unknown as IndexTtsManifest
    } catch {
      /* 缓存损坏则重新下载 */
    }
  }
  const manifest = JSON.parse((await requestBuffer(DEFAULT_MANIFEST_URL)).toString('utf8')) as {
    parts?: { name: string; bytes: number; sha256: string; url: string }[]
    archiveBytes?: number
    archiveSha256?: string
  }
  if (!manifest.parts?.length || !manifest.archiveSha256) throw new Error('IndexTTS 1.5 安装清单格式无效')
  try {
    mkdirSync(workDir, { recursive: true })
    writeFileSync(cached, JSON.stringify(manifest), 'utf8')
  } catch {
    /* 缓存写失败不影响安装 */
  }
  return manifest as unknown as IndexTtsManifest
}

/** 文件 sha256 */
function sha256(path: string): Promise<string> {
  return new Promise((resolveHash, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolveHash(hash.digest('hex')))
    stream.on('error', reject)
  })
}

/** 运行一个命令（窗口隐藏，非 0 退出码抛错） */
function runCommand(command: string, args: string[]): Promise<void> {
  return new Promise((resolveRun, reject) => {
    const proc = spawn(command, args, { windowsHide: true })
    let stderr = ''
    proc.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-4000)
    })
    proc.on('error', reject)
    proc.on('exit', (code) => (code === 0 ? resolveRun() : reject(new Error(`${command} 执行失败（${code}）：${stderr}`))))
  })
}

/**
 * 按顺序流式合并分片文件。
 * 不用 cmd 的 `copy /b a+b+c`：无目标参数时 copy 会把结果写回第一个分片并在非交互环境挂起/失败，
 * 且不同机器行为不一致；流式合并不依赖外部命令、无覆盖提示，大文件也不占内存。
 */
function mergePartFiles(parts: string[], out: string): Promise<void> {
  return new Promise((resolveMerge, rejectMerge) => {
    const ws = createWriteStream(out)
    let idx = 0
    const nextPart = (): void => {
      if (idx >= parts.length) {
        ws.end()
        return
      }
      const rs = createReadStream(parts[idx])
      idx += 1
      rs.on('error', (err) => {
        ws.destroy()
        rejectMerge(err)
      })
      rs.on('end', nextPart)
      rs.pipe(ws, { end: false })
    }
    ws.on('error', rejectMerge)
    ws.on('finish', resolveMerge)
    nextPart()
  })
}

/**
 * 下载并安装 IndexTTS 1.5 运行时：
 * 读取 manifest → 分片下载（断点续传 + sha256 校验）→ 流式合并 → tar 解压到 IndexTTSRuntime。
 * 安装完成后与 indexTtsStatus() 的就绪检测直接衔接。
 */
export async function indexttsInstall(report: (p: IndexTtsInstallProgress) => void): Promise<{ ok: boolean; message: string; installDir: string }> {
  const installRoot = runtimeInstallRoot()
  const workDir = join(installRoot, '.installer')
  const archive = join(workDir, 'indextts-runtime.tar.gz')
  try {
    mkdirSync(workDir, { recursive: true })
    report({ stage: 'prepare', message: '正在读取 IndexTTS 1.5 安装清单…', percent: 1 })
    const manifest = await loadManifest(workDir)
    const totalBytes = manifest.parts.reduce((sum, part) => sum + part.bytes, 0)
    let receivedBytes = 0
    for (let i = 0; i < manifest.parts.length; i += 1) {
      const part = manifest.parts[i]
      const partPath = join(workDir, part.name)
      if (!existsSync(partPath) || statSync(partPath).size !== part.bytes || (await sha256(partPath)) !== part.sha256.toLowerCase()) {
        if (existsSync(partPath) && statSync(partPath).size === part.bytes) rmSync(partPath, { force: true })
        const resumedBytes = existsSync(partPath) ? statSync(partPath).size : 0
        receivedBytes += resumedBytes
        await downloadFile(part.url, partPath, part.bytes, (bytes) => {
          receivedBytes += bytes
          report({
            stage: 'download',
            message: `正在下载 IndexTTS 1.5 引擎（${i + 1}/${manifest.parts!.length}）${resumedBytes ? '，已从断点续传' : ''}…`,
            percent: Math.min(88, Math.round((receivedBytes / totalBytes) * 88)),
            receivedBytes,
            totalBytes
          })
        })
        if ((await sha256(partPath)) !== part.sha256.toLowerCase()) throw new Error(`下载校验失败：${part.name}`)
      } else {
        receivedBytes += part.bytes
      }
    }
    report({ stage: 'verify', message: '正在合并并校验安装包…', percent: 90, receivedBytes, totalBytes })
    rmSync(archive, { force: true })
    await mergePartFiles(
      manifest.parts.map((p) => join(workDir, p.name)),
      archive
    )
    if (statSync(archive).size !== manifest.archiveBytes || (await sha256(archive)) !== manifest.archiveSha256.toLowerCase()) {
      throw new Error('IndexTTS 1.5 完整安装包校验失败')
    }
    report({ stage: 'extract', message: '正在解压到软件安装目录，请稍候…', percent: 94, receivedBytes, totalBytes })
    mkdirSync(installRoot, { recursive: true })
    await runCommand('tar.exe', ['-xzf', archive, '-C', installRoot])
    const repo = join(installRoot, 'index-tts')
    const python = join(installRoot, 'python313', 'python.exe')
    if (!existsSync(python) || !existsSync(join(repo, 'checkpoints_1_5', 'gpt.pth'))) {
      throw new Error('解压完成，但运行时文件不完整')
    }
    rmSync(workDir, { recursive: true, force: true })
    report({ stage: 'done', message: `IndexTTS 1.5 已安装到 ${installRoot}`, percent: 100, receivedBytes, totalBytes })
    return { ok: true, message: `IndexTTS 1.5 已安装到 ${installRoot}`, installDir: installRoot }
  } catch (error) {
    report({ stage: 'error', message: `IndexTTS 1.5 安装失败：${error instanceof Error ? error.message : String(error)}`, percent: 0 })
    throw error
  }
}

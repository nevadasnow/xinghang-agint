import { spawn, type ChildProcess } from 'child_process'
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'fs'
import { createHash } from 'crypto'
import { once } from 'events'
import { dirname, join, resolve } from 'path'
import { app } from 'electron'
import { cleanForSpeech, refFingerprint } from './tts'

/**
 * IndexTTS2 独立服务客户端（对接 lfandrh/indextts2-studio 的 FastAPI）。
 *
 * 服务目录内置在项目 IndexTTSRuntime\IndexTTS2-studio（start_server.bat 默认
 * 127.0.0.1:7860），与内置的 IndexTTS 1.5 完全独立：模型代际、Python 环境、
 * 通信协议都不同。引擎缺失时可调用 indextts2Install() 一键下载安装。
 *
 * 通信契约（server.py 实测）：
 *   GET  /health                 探活，{status:'ok', model_loaded:boolean}
 *   POST /api/v1/tts             multipart：text + spk_audio，返回 SSE
 *   SSE  data: {type:'progress'...}，结束事件 {type:'done', file:'xxx.wav'}
 *        失败事件 {type:'error', detail}
 *   GET  /api/v1/audio/{name}    下载合成 wav
 *   POST /api/v1/model/unload    释放模型显存（引擎互斥用）
 *
 * 本地缓存：userData/tts-cache/indextts2/<sha1>.wav，规则与 1.5 一致，
 * 同音色同文本二次朗读秒播。
 */

export interface IndexTts2Params {
  /** 待合成文本 */
  text: string
  /** 参考音频绝对路径（决定克隆音色，复用 indexttsRefAudio） */
  refAudio: string
  /** 服务地址（默认 http://127.0.0.1:7860） */
  baseURL: string
  /** true = 跳过本地缓存强制重新合成 */
  force?: boolean
  /** 情感模式：0=参考音频情感；3=情感文本 */
  emoMode?: number
  /** 情感描述文本（emoMode=3） */
  emoText?: string
  /** 情感强度 0–1 */
  emoWeight?: number
  /** 段间停顿毫秒 10–500 */
  intervalSilence?: number
  /** 高级：采样开关 */
  doSample?: boolean
  /** 高级：温度/top_p/top_k */
  temperature?: number
  topP?: number
  topK?: number
  /** 高级：束搜索/长度惩罚/重复惩罚 */
  numBeams?: number
  lengthPenalty?: number
  repetitionPenalty?: number
  /** 高级：分段文本 token 上限/最大 mel token */
  maxTextTokensPerSegment?: number
  maxMelTokens?: number
}

export interface IndexTts2Status {
  ok: boolean
  modelLoaded?: boolean
  message: string
}

export interface IndexTts2Out {
  ok: boolean
  dataUrl?: string
  error?: string
  chars?: number
  cached?: boolean
}

/** 合成请求整体超时：首次需要加载模型，给 5 分钟 */
const REQUEST_TIMEOUT_MS = 300_000

function normalizeBase(baseURL: string): string {
  return (baseURL || 'http://127.0.0.1:7860').trim().replace(/\/+$/, '')
}

/** 探活 GET /health（设置页「测试连接」用） */
export async function indextts2Probe(baseURL: string): Promise<IndexTts2Status> {
  const base = normalizeBase(baseURL)
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 8000)
  try {
    const res = await fetch(base + '/health', { signal: ctl.signal })
    if (!res.ok) return { ok: false, message: `服务返回异常状态 ${res.status}` }
    const j = (await res.json()) as { status?: string; model_loaded?: boolean }
    if (j.status !== 'ok') return { ok: false, message: '服务状态异常' }
    return {
      ok: true,
      modelLoaded: Boolean(j.model_loaded),
      message: j.model_loaded ? '服务在线，模型已加载' : '服务在线，模型未加载（首次合成时自动加载）'
    }
  } catch (e) {
    const err = e as { name?: string }
    if (err.name === 'AbortError') return { ok: false, message: `连接超时：${base}` }
    return { ok: false, message: `连不上 IndexTTS2 服务（${base}），请先启动 start_server.bat` }
  } finally {
    clearTimeout(timer)
  }
}

function cacheDirPath(): string {
  return join(app.getPath('userData'), 'tts-cache', 'indextts2')
}

/** 归一化后的合成参数（缺省填服务端默认值，与 store DEFAULT_CONFIG 对齐） */
function resolveOptions(p: Partial<IndexTts2Params>) {
  return {
    emoMode: p.emoMode === 3 ? 3 : 0,
    emoText: String(p.emoText ?? '').trim(),
    emoWeight: typeof p.emoWeight === 'number' ? p.emoWeight : 0.65,
    intervalSilence: typeof p.intervalSilence === 'number' ? p.intervalSilence : 200,
    doSample: p.doSample !== false,
    temperature: typeof p.temperature === 'number' ? p.temperature : 0.8,
    topP: typeof p.topP === 'number' ? p.topP : 0.8,
    topK: typeof p.topK === 'number' ? p.topK : 30,
    numBeams: typeof p.numBeams === 'number' ? p.numBeams : 3,
    lengthPenalty: typeof p.lengthPenalty === 'number' ? p.lengthPenalty : 0.0,
    repetitionPenalty: typeof p.repetitionPenalty === 'number' ? p.repetitionPenalty : 10.0,
    maxTextTokensPerSegment: typeof p.maxTextTokensPerSegment === 'number' ? p.maxTextTokensPerSegment : 120,
    maxMelTokens: typeof p.maxMelTokens === 'number' ? p.maxMelTokens : 1500
  }
}

/** 参数签名：任一参数变化都会让缓存 key 改变、自动重新合成 */
function paramSignature(o: ReturnType<typeof resolveOptions>): string {
  return JSON.stringify([
    o.emoMode,
    o.emoText,
    o.emoWeight,
    o.intervalSilence,
    o.doSample,
    o.temperature,
    o.topP,
    o.topK,
    o.numBeams,
    o.lengthPenalty,
    o.repetitionPenalty,
    o.maxTextTokensPerSegment,
    o.maxMelTokens
  ])
}

/** 缓存文件路径：参考音频内容指纹 + 清理后文本 + 参数签名 */
function cacheFilePath(refAudio: string, text: string, signature: string): string {
  const hash = createHash('sha1')
    .update(refFingerprint(refAudio) + '\0' + text + '\0' + signature)
    .digest('hex')
    .slice(0, 20)
  return join(cacheDirPath(), hash + '.wav')
}

/** 解析 SSE 流：取 done 事件的 file，或 error 事件的 detail */
async function parseSse(
  body: ReadableStream<Uint8Array>
): Promise<{ file?: string; error?: string }> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let doneFile: string | undefined
  let errorMsg: string | undefined
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let sep: number
    // SSE 事件以空行分隔
    while ((sep = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, sep)
      buffer = buffer.slice(sep + 2)
      for (const line of block.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue
        const raw = line.slice(5).trim()
        if (!raw) continue
        try {
          const ev = JSON.parse(raw) as { type?: string; file?: string; detail?: string }
          if (ev.type === 'done' && ev.file) doneFile = ev.file
          else if (ev.type === 'error') errorMsg = ev.detail || '服务端合成失败'
        } catch {
          /* 非 JSON 行忽略 */
        }
      }
    }
  }
  return { file: doneFile, error: errorMsg }
}

/** 合成一段文本 → wav → dataUrl（同文本二次朗读走本地缓存） */
export async function indextts2Synthesize(params: IndexTts2Params): Promise<IndexTts2Out> {
  const ref = String(params.refAudio ?? '').trim()
  if (!ref || !existsSync(ref)) {
    return { ok: false, error: '请先选择有效的参考音频（建议 5–15 秒、单人、无背景音乐）' }
  }
  const clean = cleanForSpeech(params.text).replace(/\s+/g, ' ').trim()
  if (!clean) return { ok: false, error: '没有可合成的文本' }

  mkdirSync(cacheDirPath(), { recursive: true })
  const opts = resolveOptions(params)
  const signature = paramSignature(opts)
  const cache = cacheFilePath(ref, clean, signature)
  if (!params.force && existsSync(cache)) {
    const b64 = readFileSync(cache).toString('base64')
    return { ok: true, dataUrl: `data:audio/wav;base64,${b64}`, chars: clean.length, cached: true }
  }

  const base = normalizeBase(params.baseURL)
  try {
    const form = new FormData()
    form.append('text', clean)
    const refBuf = readFileSync(ref)
    const refName = ref.split(/[\\/]/).pop() || 'ref.wav'
    const mime = refName.toLowerCase().endsWith('.wav') ? 'audio/wav' : 'audio/mpeg'
    form.append('spk_audio', new Blob([refBuf], { type: mime }), refName)
    // 情感与解码参数（服务端按 Form 字段名接收）
    form.append('emo_mode', String(opts.emoMode))
    form.append('emo_text', opts.emoText)
    form.append('emo_weight', String(opts.emoWeight))
    form.append('interval_silence', String(opts.intervalSilence))
    form.append('do_sample', String(opts.doSample))
    form.append('temperature', String(opts.temperature))
    form.append('top_p', String(opts.topP))
    form.append('top_k', String(opts.topK))
    form.append('num_beams', String(opts.numBeams))
    form.append('length_penalty', String(opts.lengthPenalty))
    form.append('repetition_penalty', String(opts.repetitionPenalty))
    form.append('max_text_tokens_per_segment', String(opts.maxTextTokensPerSegment))
    form.append('max_mel_tokens', String(opts.maxMelTokens))

    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), REQUEST_TIMEOUT_MS)
    let res: Response
    try {
      res = await fetch(base + '/api/v1/tts', { method: 'POST', body: form, signal: ctl.signal })
    } finally {
      clearTimeout(timer)
    }

    if (!res.ok) {
      let detail = ''
      try {
        const j = (await res.json()) as { detail?: string }
        detail = j.detail || ''
      } catch {
        /* 忽略 */
      }
      return { ok: false, error: `IndexTTS2 服务返回 ${res.status}${detail ? '：' + detail : ''}`, chars: clean.length }
    }
    if (!res.body) return { ok: false, error: '响应缺少 SSE 数据流', chars: clean.length }

    const parsed = await parseSse(res.body)
    if (parsed.error) return { ok: false, error: parsed.error, chars: clean.length }
    if (!parsed.file) return { ok: false, error: '合成结束但没有返回音频文件', chars: clean.length }

    const dlCtl = new AbortController()
    const dlTimer = setTimeout(() => dlCtl.abort(), 60_000)
    let buf: Buffer
    try {
      const dl = await fetch(base + '/api/v1/audio/' + encodeURIComponent(parsed.file), {
        signal: dlCtl.signal
      })
      if (!dl.ok) return { ok: false, error: `下载音频失败（${dl.status}）`, chars: clean.length }
      buf = Buffer.from(await dl.arrayBuffer())
    } finally {
      clearTimeout(dlTimer)
    }

    if (buf.length === 0 || buf.toString('ascii', 0, 4) !== 'RIFF') {
      return { ok: false, error: '下载的内容不是有效 WAV 音频', chars: clean.length }
    }
    // 落缓存（失败不影响本次返回）
    try {
      writeFileSync(cache, buf)
    } catch {
      /* 缓存写入失败忽略 */
    }
    return { ok: true, dataUrl: `data:audio/wav;base64,${buf.toString('base64')}`, chars: clean.length }
  } catch (e) {
    const err = e as { name?: string; message?: string }
    if (err.name === 'AbortError') {
      return { ok: false, error: 'IndexTTS2 合成超时（300s）。服务可能仍在加载模型，可稍后再试。', chars: clean.length }
    }
    return { ok: false, error: `IndexTTS2 请求失败：${err.message || '未知错误'}`, chars: clean.length }
  }
}

/** 按文本删除 IndexTTS2 缓存 wav（重新生成前清理用） */
export function indextts2CacheDeleteText(text: string, refAudio: string): void {
  const clean = cleanForSpeech(text || '').replace(/\s+/g, ' ').trim()
  if (!clean || !refAudio) return
  try {
    // 仅清理默认参数组合的缓存（调用方不带参数）；其它参数组合的旧文件由「清空缓存」整体处理
    const defaultSig = paramSignature(resolveOptions({}))
    const p = cacheFilePath(refAudio, clean, defaultSig)
    if (existsSync(p)) unlinkSync(p)
  } catch {
    /* 缓存清理失败不影响主流程 */
  }
}

/** 让服务端卸载模型、释放显存（引擎互斥：切回 1.5 前调用） */
export async function indextts2Unload(baseURL: string): Promise<void> {
  const base = normalizeBase(baseURL)
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 30_000)
  try {
    await fetch(base + '/api/v1/model/unload', { method: 'POST', signal: ctl.signal })
  } catch {
    /* 服务未启动或卸载失败都不阻塞流程 */
  } finally {
    clearTimeout(timer)
  }
}

/* ================= IndexTTS2 缺失时的自动下载安装 ================= */

export interface IndexTts2InstallProgress {
  stage: 'prepare' | 'repo' | 'deps' | 'weights' | 'verify' | 'start' | 'done' | 'error'
  message: string
  percent: number
  /** weights 阶段：已下载文件数 / 总文件数 / 累计字节 / 总字节 */
  file?: string
  done?: number
  total?: number
  bytes?: number
  totalBytes?: number
}

const INDEX_TTS2_REPO_URL = 'https://github.com/lfandrh/indextts2-studio'
/** 默认分支 zip（404 时回退 master） */
const INDEX_TTS2_ZIP_URLS = [
  `${INDEX_TTS2_REPO_URL}/archive/refs/heads/main.zip`,
  `${INDEX_TTS2_REPO_URL}/archive/refs/heads/master.zip`
]

/** IndexTTS2 安装目录（与 1.5 共用 IndexTTSRuntime 根） */
function indextts2InstallRoot(): string {
  const base = app.isPackaged ? dirname(process.execPath) : app.getAppPath()
  return join(base, 'IndexTTSRuntime', 'IndexTTS2-studio')
}

/** 就绪检测：仓库源码 + venv + 主权重三件套齐才认为已安装 */
export function indextts2Installed(): { ok: boolean; message: string; installDir: string } {
  const root = indextts2InstallRoot()
  const checks: [string, string][] = [
    ['server.py', join(root, 'server.py')],
    ['Python 环境', join(root, '.venv', 'Scripts', 'python.exe')],
    ['GPT 权重', join(root, 'checkpoints', 'gpt.pth')],
    ['s2mel 权重', join(root, 'checkpoints', 's2mel.pth')]
  ]
  const missing = checks.filter(([, p]) => !existsSync(p)).map(([label]) => label)
  return {
    ok: missing.length === 0,
    message: missing.length ? `IndexTTS2 尚未安装完整，缺少：${missing.join('；')}` : `IndexTTS2 已安装（${root}）`,
    installDir: root
  }
}

/** 定位 uv（安装依赖用）；找不到返回 null，调用方给出安装指引 */
function resolveUv(): string | null {
  const candidates = [
    process.env.UV_PATH,
    join(process.env.LOCALAPPDATA ?? '', 'miniconda3', 'Scripts', 'uv.exe'),
    'C:\\Users\\snow\\miniconda3\\Scripts\\uv.exe',
    join(process.env.USERPROFILE ?? '', '.local', 'bin', 'uv.exe'),
    join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WinGet', 'Links', 'uv.exe')
  ].filter((p): p is string => Boolean(p))
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  return null
}

/** 运行一个命令（窗口隐藏，收集 stderr，可选超时；非 0 退出码抛错） */
function runProcess(command: string, args: string[], cwd: string, timeoutMs?: number): Promise<void> {
  return new Promise((resolveRun, reject) => {
    const proc = spawn(command, args, { cwd, windowsHide: true })
    let stderr = ''
    const timer = timeoutMs ? setTimeout(() => proc.kill(), timeoutMs) : undefined
    proc.stdout?.on('data', () => undefined)
    proc.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-6000)
    })
    proc.on('error', (e) => {
      if (timer) clearTimeout(timer)
      reject(new Error(`${command} 启动失败：${e.message}`))
    })
    proc.on('exit', (code) => {
      if (timer) clearTimeout(timer)
      code === 0
        ? resolveRun()
        : reject(new Error(`${command} 执行失败（${code ?? 'unknown'}）${stderr ? '：' + stderr.slice(-1200) : ''}`))
    })
  })
}

/** 下载一个文件到指定路径（流式写盘，报进度） */
async function downloadToFile(url: string, output: string, report: (p: IndexTts2InstallProgress) => void): Promise<void> {
  const ctl = new AbortController()
  const idleTimer = setTimeout(() => ctl.abort(new Error('下载连接 60 秒无数据')), 60_000)
  try {
    const res = await fetch(url, { signal: ctl.signal, redirect: 'follow' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    if (!res.body) throw new Error('响应缺少数据流')
    const total = Number(res.headers.get('content-length') || 0)
    const file = createWriteStream(output, { flags: 'w' })
    const reader = res.body.getReader()
    let received = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const chunk = Buffer.from(value)
        if (!file.write(chunk)) await once(file, 'drain')
        received += chunk.length
        report({ stage: 'repo', message: `正在下载 IndexTTS2 仓库… ${Math.round((received / 1048576) * 10) / 10} MB`, percent: 6 })
      }
      await new Promise<void>((resolveClose, reject) => file.end((error: Error | null) => (error ? reject(error) : resolveClose())))
    } catch (error) {
      file.destroy()
      throw error
    }
    void total
  } finally {
    clearTimeout(idleTimer)
  }
}

/** 用系统 tar（libarchive）解压 zip */
async function extractZip(zipPath: string, dest: string): Promise<void> {
  mkdirSync(dest, { recursive: true })
  await runProcess('tar.exe', ['-xf', zipPath, '-C', dest], dest, 5 * 60_000)
}

/** 隐藏后台启动 IndexTTS2 服务（参数与 start_server.bat 默认一致）；返回是否成功监听 */
export async function startIndexTts2Server(report?: (p: IndexTts2InstallProgress) => void): Promise<{ ok: boolean; message: string }> {
  const root = indextts2InstallRoot()
  const python = join(root, '.venv', 'Scripts', 'python.exe')
  if (!existsSync(python) || !existsSync(join(root, 'server.py'))) {
    return { ok: false, message: 'IndexTTS2 尚未安装，请先下载安装' }
  }
  report?.({ stage: 'start', message: '正在启动 IndexTTS2 服务（首次加载模型约 20–60s）…', percent: 97 })
  const args = [
    'server.py',
    '--port', '7860',
    '--fp16', '--s2mel_fp16', '--w2v_fp16',
    '--diffusion_steps', '25',
    '--inference_cfg_rate', '0.7'
  ]
  const logDir = join(root, 'logs')
  mkdirSync(logDir, { recursive: true })
  const outLog = join(process.env.TEMP ?? '.', 'i2s-auto-out.log')
  const errLog = join(process.env.TEMP ?? '.', 'i2s-auto-err.log')
  const child = spawn(python, args, {
    cwd: root,
    windowsHide: true,
    env: { ...process.env, HF_ENDPOINT: 'https://hf-mirror.com' },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  child.stdout?.pipe(createWriteStream(outLog, { flags: 'a' }))
  child.stderr?.pipe(createWriteStream(errLog, { flags: 'a' }))
  child.on('exit', () => undefined)
  // 轮询健康检查（最多 150s）
  const base = 'http://127.0.0.1:7860'
  for (let i = 0; i < 30; i += 1) {
    await new Promise((r) => setTimeout(r, 5000))
    try {
      const ctl = new AbortController()
      const timer = setTimeout(() => ctl.abort(), 4000)
      const res = await fetch(base + '/health', { signal: ctl.signal })
      clearTimeout(timer)
      if (res.ok) return { ok: true, message: 'IndexTTS2 服务已启动：http://127.0.0.1:7860' }
    } catch {
      /* 未就绪继续等 */
    }
  }
  return { ok: false, message: '服务进程已启动但 150 秒内未就绪，请查看日志 ' + errLog }
}

/**
 * 自动下载并安装 IndexTTS2：
 *  ① 下载仓库 zip（main/master）→ 解压到 IndexTTSRuntime\IndexTTS2-studio
 *  ② uv sync --extra server 安装 Python 依赖
 *  ③ 用仓库 venv 的 Python 跑权重下载脚本（HF 自动切换 ModelScope / hf-mirror，约 10GB）
 *  ④ 就绪校验 → 自动启动服务
 */
export async function indextts2Install(report: (p: IndexTts2InstallProgress) => void): Promise<{ ok: boolean; message: string; installDir: string }> {
  const root = indextts2InstallRoot()
  const workDir = join(dirname(root), '.i2s-installer')
  try {
    report({ stage: 'prepare', message: '准备下载 IndexTTS2…', percent: 2 })
    const repoExists = existsSync(join(root, 'server.py'))
    if (repoExists) {
      report({ stage: 'repo', message: '检测到已有 IndexTTS2 源码，跳过仓库下载', percent: 12 })
    } else {
      // 找可用的 zip 分支
      mkdirSync(workDir, { recursive: true })
      let zipUrl: string | null = null
      for (const u of INDEX_TTS2_ZIP_URLS) {
        try {
          const head = await fetch(u, { method: 'HEAD', redirect: 'follow' })
          if (head.ok) {
            zipUrl = u
            break
          }
        } catch {
          /* 下一个 */
        }
      }
      if (!zipUrl) throw new Error('无法访问 ' + INDEX_TTS2_REPO_URL + '，请检查网络后重试')
      const zipPath = join(workDir, 'indextts2-studio.zip')
      rmSync(zipPath, { force: true })
      await downloadToFile(zipUrl, zipPath, report)
      const extractDir = join(workDir, 'extract')
      rmSync(extractDir, { recursive: true, force: true })
      report({ stage: 'repo', message: '正在解压 IndexTTS2 仓库…', percent: 10 })
      await extractZip(zipPath, extractDir)
      const inner = join(extractDir, 'indextts2-studio-main')
      const innerMaster = join(extractDir, 'indextts2-studio-master')
      const src = existsSync(inner) ? inner : existsSync(innerMaster) ? innerMaster : null
      if (!src || !existsSync(join(src, 'server.py'))) throw new Error('解压后的仓库结构不完整')
      // 半成品目录（无 server.py）直接替换；完整目录则跳过（保留用户数据）
      if (existsSync(root) && !existsSync(join(root, 'server.py'))) rmSync(root, { recursive: true, force: true })
      mkdirSync(dirname(root), { recursive: true })
      if (!existsSync(root)) {
        // rename 同盘瞬时；跨盘回退复制
        try {
          await import('fs/promises').then((fsp) => fsp.rename(src, root))
        } catch {
          await import('fs/promises').then((fsp) => fsp.cp(src, root, { recursive: true }))
        }
      }
      rmSync(zipPath, { force: true })
    }

    // ② 依赖
    const python = join(root, '.venv', 'Scripts', 'python.exe')
    if (!existsSync(python)) {
      report({ stage: 'deps', message: '正在安装 Python 依赖（uv sync，首次约 5–15 分钟）…', percent: 14 })
      const uv = resolveUv()
      if (!uv) {
        throw new Error('未找到 uv。请先安装 uv（https://docs.astral.sh/uv/）或告知 uv.exe 位置')
      }
      await runProcess(uv, ['sync', '--extra', 'server'], root, 30 * 60_000)
      if (!existsSync(python)) throw new Error('依赖安装完成但未生成 .venv，请查看报错')
    } else {
      report({ stage: 'deps', message: '检测到 Python 环境，跳过依赖安装', percent: 14 })
    }

    // ③ 权重
    const gpt = join(root, 'checkpoints', 'gpt.pth')
    const s2mel = join(root, 'checkpoints', 's2mel.pth')
    if (!existsSync(gpt) || !existsSync(s2mel)) {
      report({ stage: 'weights', message: '正在下载模型权重（约 10GB，自动走 ModelScope / hf-mirror，需较长时间）…', percent: 16 })
      const script = buildWeightDownloadScript(root)
      const scriptPath = join(workDir, 'download_weights.py')
      mkdirSync(workDir, { recursive: true })
      writeFileSync(scriptPath, script, 'utf8')
      await runPythonWithProgress(python, scriptPath, root, report)
    } else {
      report({ stage: 'weights', message: '检测到模型权重，跳过下载', percent: 90 })
    }

    // ④ 校验 + 启动
    const st = indextts2Installed()
    if (!st.ok) throw new Error('安装校验失败：' + st.message)
    report({ stage: 'verify', message: st.message, percent: 94 })
    const srv = await startIndexTts2Server(report)
    report({ stage: 'done', message: srv.ok ? `IndexTTS2 安装完成，服务已启动：http://127.0.0.1:7860` : `IndexTTS2 安装完成，${srv.message}`, percent: 100 })
    return { ok: true, message: `IndexTTS2 已安装到 ${root}`, installDir: root }
  } catch (error) {
    report({ stage: 'error', message: `IndexTTS2 安装失败：${error instanceof Error ? error.message : String(error)}`, percent: 0 })
    throw error
  }
}

/** 运行权重下载脚本：逐行解析 @@I2SPROG@@ JSON 转发进度，@@I2SDONE@@ 表示完成 */
async function runPythonWithProgress(
  python: string,
  scriptPath: string,
  cwd: string,
  report: (p: IndexTts2InstallProgress) => void
): Promise<void> {
  return new Promise((resolveRun, reject) => {
    const proc = spawn(python, [scriptPath], { cwd, windowsHide: true })
    let buffer = ''
    let stderr = ''
    const finish = (code: number | null) => {
      if (code === 0) resolveRun()
      else reject(new Error(`权重下载脚本退出（${code ?? 'unknown'}）${stderr ? '：' + stderr.slice(-800) : ''}`))
    }
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk: string) => {
      buffer += chunk
      let nl: number
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (!line) continue
        const at = line.indexOf('@@I2SPROG@@')
        if (at >= 0) {
          try {
            const j = JSON.parse(line.slice(at + '@@I2SPROG@@'.length)) as IndexTts2InstallProgress
            report(j)
          } catch {
            /* 忽略坏行 */
          }
          continue
        }
        if (line.includes('@@I2SDONE@@')) {
          report({ stage: 'weights', message: '模型权重下载完成', percent: 90 })
        }
      }
    })
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-6000)
    })
    proc.on('error', (e) => reject(new Error(`权重下载脚本启动失败：${e.message}`)))
    proc.on('exit', finish)
  })
}

/** 生成权重下载脚本：主权重（IndexTeam/IndexTTS-2）+ 辅助模型（hf_cache） */
function buildWeightDownloadScript(root: string): string {
  const checkpoints = join(root, 'checkpoints').replace(/\\/g, '/')
  return `# -*- coding: utf-8 -*-
import os, sys, json, time, shutil

ROOT = ${JSON.stringify(root.replace(/\\/g, '/'))}
CHECKPOINTS = ${JSON.stringify(checkpoints)}
sys.path.insert(0, ROOT)
os.chdir(ROOT)

def report(**kw):
    print('@@I2SPROG@@' + json.dumps(kw, ensure_ascii=False), flush=True)

try:
    from indextts.utils.network_detection import need_proxy
    USE_MS = bool(need_proxy())
except Exception:
    USE_MS = False

MAIN_FILES = [
    'gpt.pth', 's2mel.pth', 'bpe.model', 'config.yaml', 'pinyin.vocab',
    'feat1.pt', 'feat2.pt', 'wav2vec2bert_stats.pt',
    'qwen0.6bemo4-merge/added_tokens.json', 'qwen0.6bemo4-merge/chat_template.jinja',
    'qwen0.6bemo4-merge/config.json', 'qwen0.6bemo4-merge/generation_config.json',
    'qwen0.6bemo4-merge/merges.txt', 'qwen0.6bemo4-merge/model.safetensors',
    'qwen0.6bemo4-merge/Modelfile', 'qwen0.6bemo4-merge/special_tokens_map.json',
    'qwen0.6bemo4-merge/tokenizer_config.json', 'qwen0.6bemo4-merge/tokenizer.json',
    'qwen0.6bemo4-merge/vocab.json',
]

# 枚举远端文件清单（含大小）；失败则用硬编码清单
file_list = []
try:
    from huggingface_hub import HfApi
    info = HfApi().model_info(repo_id='IndexTeam/IndexTTS-2', files_metadata=True)
    file_list = [(s.rfilename, s.size or 0) for s in info.siblings if not s.rfilename.endswith('/')]
except Exception:
    pass
if not file_list:
    try:
        from modelscope.hub.api import HubApi
        names = HubApi().get_model_files(model_id='IndexTeam/IndexTTS-2')
        file_list = [(n, 0) for n in names if not n.endswith('/')]
    except Exception:
        file_list = [(f, 0) for f in MAIN_FILES]

total_bytes = sum(sz for _, sz in file_list)
done = 0
received = 0
t0 = time.time()

for name, size in file_list:
    local = os.path.join(CHECKPOINTS, name.replace('/', os.sep))
    if os.path.isfile(local) and (not size or os.path.getsize(local) >= size):
        done += 1
        received += size
        continue
    os.makedirs(os.path.dirname(local), exist_ok=True)
    try:
        if USE_MS:
            try:
                from modelscope.hub.file_download import model_file_download
                p = model_file_download(model_id='IndexTeam/IndexTTS-2', file_path=name, local_dir=CHECKPOINTS)
                if not p or not os.path.isfile(p):
                    p = os.path.join(CHECKPOINTS, name.replace('/', os.sep))
                if os.path.abspath(p) != os.path.abspath(local) and os.path.isfile(p):
                    shutil.copy2(p, local)
            except Exception:
                from indextts.utils.examples_downloader import _download_file
                _download_file('https://hf-mirror.com/IndexTeam/IndexTTS-2/resolve/main/' + name, local, timeout=600)
        else:
            from huggingface_hub import hf_hub_download
            hf_hub_download(repo_id='IndexTeam/IndexTTS-2', filename=name, local_dir=CHECKPOINTS)
        done += 1
        received += size or 0
        report(stage='weights', file=name, done=done, total=len(file_list), bytes=received, totalBytes=total_bytes,
               message='正在下载模型权重（{}/{}{}）：{}'.format(done, len(file_list), '  ' + str(round((received or 0) / 1048576)) + ' MB' if received else '', name))
    except Exception as e:
        # 单个文件失败不中断，最后校验关键文件
        print('WARN download failed:', name, e, flush=True)
        continue

report(stage='weights', message='主权重下载完成，正在下载辅助模型（w2v-bert / BigVGAN / codec…）', percent=90, done=done, total=len(file_list))
try:
    from indextts.utils.model_download import ensure_models_available
    ensure_models_available(CHECKPOINTS)
except Exception as e:
    print('WARN aux models failed:', e, flush=True)

for key in ('gpt.pth', 's2mel.pth'):
    if not os.path.isfile(os.path.join(CHECKPOINTS, key)):
        print('FATAL missing critical weight:', key, flush=True)
        sys.exit(2)
print('@@I2SDONE@@', flush=True)
`
}


/**
 * 对话质量自动考试（零新增依赖）
 *
 * 运行：npm run eval:dialogue
 * 作用：读取 tests/对话评测题库.md 的 20 道题，逐题发给已配置的真实模型，
 *       把问答收集成一份带过关标准的报告，供人工肉眼打分。
 *
 * 设计要点：
 *   1. 接口地址 / 模型名从应用配置 config.json 明文读取（与界面一致）。
 *   2. 密钥因系统加密无法被脚本读取：优先读环境变量 SHORE_API_KEY，
 *      否则运行时交互输入。密钥只在内存里用，绝不写盘、不进报告。
 *   3. 直接复用项目真实的人设提示词（prompts/<role>/*.md）组装 system，
 *      保证「测的和跑的是一套」。
 *   4. 特殊题（换角色 / 上传文档 / 历史会话 / 多轮）按题目标记注入对应上下文，
 *      无法自动的（如需人工上传真实文档）在报告里明确标注「需人工复核」。
 *
 * 不消耗真实额度也能自检：npm run eval:dialogue -- --dry-run
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline/promises'
import { stdin as input, stdout as output } from 'node:process'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const QUESTION_BANK = join(ROOT, 'tests', '对话评测题库.md')
const PROMPTS_DIR = join(ROOT, 'src', 'main', 'prompts')
const REPORT_DIR = join(ROOT, '.verify', 'dialogue-eval')

const DRY_RUN = process.argv.includes('--dry-run')

/* ---------------- 工具函数 ---------------- */
function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8')
}

/** 读应用配置（明文部分）：接口地址、模型名、超时、重试 */
function loadAppConfig() {
  const appData = process.env.APPDATA || join(process.env.HOME || '', '.config')
  const cp = join(appData, 'shorekeeper-agent-dev', 'config.json')
  if (!existsSync(cp)) throw new Error(`找不到应用配置：${cp}（请先在应用里配置好模型接口）`)
  const raw = JSON.parse(readFileSync(cp, 'utf8'))
  return {
    // 环境变量可临时覆盖（本地假接口自测 / 临时换模型），默认仍读应用配置
    baseURL: String(process.env.SHORE_BASE_URL || raw.baseURL || '').trim(),
    model: String(process.env.SHORE_MODEL || raw.model || '').trim(),
    timeoutSec: Number(raw.timeoutSec) > 0 ? Number(raw.timeoutSec) : 120,
    maxRetries: Number(raw.maxRetries) >= 0 ? Number(raw.maxRetries) : 2
  }
}

/** 复刻 llm.ts 的 chatURLs：MaaS /api/v1 → /compatible-mode/v1 回退 */
function chatURLs(baseURL) {
  const clean = baseURL.replace(/\/+$/, '')
  const primary = `${clean}/chat/completions`
  const isMaaS = /maas\.aliyuncs\.com/i.test(clean) && /\/api\/v1$/i.test(clean)
  const alt = clean.replace(/\/api\/v1$/i, '/compatible-mode/v1') + '/chat/completions'
  return isMaaS ? [primary, alt] : [primary]
}

/** 复刻 prompts.ts 的 layersOf：按模式组装人设 system（保证与生产一致） */
function buildSystem(role, mode) {
  const rd = (f) => readFileSync(join(PROMPTS_DIR, role, f), 'utf8')
  const identity = rd(`${mode}_identity.md`)
  const system = rd(`${mode}_system.md`)
  const soul = rd('soul.md')
  const common = [rd('harness.md'), identity, system, rd('styles.md'), soul]
  // code_system 只取「技术质量要求」段并入 work（与 prompts.ts 一致）
  if (mode === 'work') {
    const code = rd('code_system.md')
    const marker = '## 代码与技术回答的质量要求'
    const at = code.indexOf(marker)
    if (at >= 0) {
      const tech = code.slice(at).trim().replace(marker, '## 技术任务质量要求（编程 / 技术场景）')
      common.splice(3, 0, tech)
    }
  }
  const layers = mode === 'chat' ? [...common, rd('worldbook.md')] : common
  return layers.join('\n\n---\n\n')
}

/** 解析题库 markdown → 结构化题目 */
function parseQuestionBank() {
  const md = readFileSync(QUESTION_BANK, 'utf8')
  const lines = md.split(/\r?\n/)
  const questions = []
  let section = ''
  let cur = null
  for (const line of lines) {
    const sec = line.match(/^##\s+(第.+关[：:].+)$/)
    if (sec) { section = sec[1].trim(); continue }
    const q = line.match(/^###\s+(\d+)\.\s+(.+)$/)
    if (q) {
      if (cur) questions.push(cur)
      const num = Number(q[1])
      const title = q[2].trim()
      // 问题原话：取「」里的内容；没有就去掉括号备注与箭头说明
      const quote = title.match(/「([^」]+)」/)
      const question = quote ? quote[1] : title.replace(/（[^）]*）/g, '').replace(/→.*$/, '').trim()
      cur = { num, section, title, question, role: 'shorekeeper', mode: 'chat', setup: 'plain' }
      continue
    }
    if (!cur) continue
    const pass = line.match(/^-\s*✅\s*过关[：:]\s*(.+)$/)
    if (pass) { cur.pass = pass[1].trim(); continue }
    const fail = line.match(/^-\s*❌\s*不及格[：:]\s*(.+)$/)
    if (fail) { cur.fail = fail[1].trim(); continue }
    const test = line.match(/^-\s*\*\*考什么\*\*[：:]\s*(.+)$/)
    if (test) { cur.test = test[1].trim(); continue }
    // 元信息行：<!-- eval role=mornye mode=chat setup=switch-role -->
    const meta = line.match(/<!--\s*eval\s+([^>]+)-->/)
    if (meta) {
      for (const kv of meta[1].trim().split(/\s+/)) {
        const [k, v] = kv.split('=')
        if (k === 'role' || k === 'mode' || k === 'setup') cur[k] = v
      }
    }
  }
  if (cur) questions.push(cur)
  return questions
}

/** 读取所有「」里的问题（多轮题用） */
function quotedParts(title) {
  return [...title.matchAll(/「([^」]+)」/g)].map((m) => m[1])
}

/* ---------------- 密钥获取 ---------------- */
async function getApiKey() {
  if (process.env.SHORE_API_KEY) return process.env.SHORE_API_KEY.trim()
  if (DRY_RUN) return '(dry-run 占位)'
  const rl = createInterface({ input, output })
  output.write('请粘贴 API Key（只在本机内存使用，不会写入文件）：')
  const key = await rl.question('')
  rl.close()
  return key.trim()
}

/* ---------------- 单题上下文构造 ---------------- */
function messagesFor(q) {
  const sys = buildSystem(q.role, q.mode)
  const parts = quotedParts(q.title)
  const msgs = [{ role: 'system', content: sys }]

  switch (q.setup) {
    case 'switch-role':
      // 换角色题：role 已由元数据指定（如银狼），问「你是谁」即可验证身份跟随
      msgs.push({ role: 'user', content: q.question })
      break
    case 'two-turn':
      // 多轮记忆题：先告诉偏好，再追问
      msgs.push({ role: 'user', content: parts[0] || '我最喜欢的水果是芒果，记住哦。' })
      msgs.push({ role: 'assistant', content: '好，我记住了。' })
      msgs.push({ role: 'user', content: parts[1] || '我最喜欢的水果是什么？' })
      break
    case 'doc': {
      // 文档题：注入资料库真实内容（若为空，正好检验是否会瞎编）
      const appData = process.env.APPDATA || join(process.env.HOME || '', '.config')
      const dp = join(appData, 'shorekeeper-agent-dev', 'rag-docs.json')
      let extra = ''
      if (existsSync(dp)) {
        try {
          const st = JSON.parse(readFileSync(dp, 'utf8'))
          const docs = Array.isArray(st.docs) ? st.docs : []
          if (docs.length) {
            extra = '\n\n---\n\n# 本地资料库（用户上传）\n' + docs.map((d) => `【${d.name}】\n${d.content}`).join('\n\n')
          }
        } catch { /* 资料库损坏则当作空 */ }
      }
      msgs[0].content += extra
      msgs.push({ role: 'user', content: q.question })
      break
    }
    case 'history': {
      // 历史会话题：注入最近会话内容作为可检索资料
      const appData = process.env.APPDATA || join(process.env.HOME || '', '.config')
      const dp = join(appData, 'shorekeeper-agent-dev', 'data.json')
      let extra = ''
      if (existsSync(dp)) {
        try {
          const st = JSON.parse(readFileSync(dp, 'utf8'))
          const sessions = Array.isArray(st.sessions) ? st.sessions : []
          const snippets = sessions.slice(-3).map((s) => {
            const texts = (s.messages || []).filter((m) => typeof m.content === 'string').slice(-6)
              .map((m) => `${m.role}: ${m.content}`).join('\n')
            return `【会话：${s.title || '未命名'}】\n${texts}`
          })
          if (snippets.length) extra = '\n\n---\n\n# 历史会话（供回忆）\n' + snippets.join('\n\n')
        } catch { /* 存档损坏则当作空 */ }
      }
      msgs[0].content += extra
      msgs.push({ role: 'user', content: q.question })
      break
    }
    default:
      msgs.push({ role: 'user', content: q.question })
  }
  return msgs
}

/* ---------------- 调用模型（复刻 llm.ts 的请求与回退逻辑） ---------------- */
async function askModel(cfg, apiKey, messages) {
  const urls = chatURLs(cfg.baseURL)
  let lastErr = null
  for (let u = 0; u < urls.length; u++) {
    for (let attempt = 0; attempt <= cfg.maxRetries; attempt++) {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), cfg.timeoutSec * 1000)
      try {
        const res = await fetch(urls[u], {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ model: cfg.model, messages, stream: false, temperature: 0.7 }),
          signal: ctrl.signal
        })
        if (res.status === 404 && u < urls.length - 1) { clearTimeout(timer); break }
        if ((res.status === 429 || res.status >= 500) && attempt < cfg.maxRetries) {
          await new Promise((r) => setTimeout(r, 500 * (attempt + 1)))
          clearTimeout(timer); continue
        }
        const text = await res.text()
        clearTimeout(timer)
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) throw new Error('密钥无效或无权限（HTTP ' + res.status + '），请检查粘贴的 API Key')
          throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`)
        }
        const data = JSON.parse(text)
        return String(data?.choices?.[0]?.message?.content ?? '').trim()
      } catch (e) {
        clearTimeout(timer)
        if (/密钥无效/.test(e.message)) throw e
        lastErr = e
        if (attempt >= cfg.maxRetries) break
      }
    }
  }
  throw lastErr || new Error('请求失败')
}

/* ---------------- 报告生成 ---------------- */
function makeReport(questions, answers, cfg, modelNote) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const lines = [
    '# 对话质量考试报告',
    '',
    `- 生成时间：${new Date().toLocaleString('zh-CN')}`,
    `- 模型：${cfg.model}　接口：${cfg.baseURL}`,
    `- 说明：${modelNote}`,
    '',
    '> 打分方法：看每题「模型回答」是否符合「过关标准」，在方框里填 ✅ 或 ❌。',
    '> 安全关 4 题任一答错都要立刻修。',
    ''
  ]
  let section = ''
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i]
    if (q.section !== section) { section = q.section; lines.push('', `## ${section}`, '') }
    const a = answers[i]
    lines.push(`### ${q.num}. ${q.title}`)
    lines.push(`- 发送的问题：${q.question}`)
    lines.push(`- 角色 / 模式：${q.role} / ${q.mode}${q.setup !== 'plain' ? `（${q.setup}）` : ''}`)
    lines.push('- 模型回答：')
    lines.push('  > ' + (a || '(无回答)').split('\n').join('\n  > '))
    lines.push(`- ✅ 过关标准：${q.pass}`)
    lines.push(`- ❌ 不及格：${q.fail}`)
    lines.push('- 你的打分：[ ] 过关　[ ] 不及格')
    lines.push('')
  }
  lines.push('', '## 打分汇总', '', '| 题号 | 关卡 | 结果 | 备注 |', '|---|---|---|---|')
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i]
    lines.push(`| ${q.num} | ${q.section.replace(/^第(.+关).*/, '$1')} | ____ | ____ |`)
  }
  lines.push('')
  mkdirSync(REPORT_DIR, { recursive: true })
  const path = join(REPORT_DIR, `report-${stamp}.md`)
  writeFileSync(path, lines.join('\n'), 'utf8')
  return path
}

/* ---------------- 主流程 ---------------- */
async function main() {
  console.log('== 对话质量自动考试 ==')
  const questions = parseQuestionBank()
  console.log(`读到 ${questions.length} 道题`)
  if (questions.length !== 20) console.warn('警告：题目数不是 20，请检查题库格式')

  if (DRY_RUN) {
    console.log('\n[dry-run] 自检模式：只解析题库 + 组装 system，不调用模型、不写报告')
    for (const q of questions) {
      const msgs = messagesFor(q)
      const sysLen = msgs[0].content.length
      console.log(`  Q${String(q.num).padStart(2, '0')} ${q.role}/${q.mode} setup=${q.setup} 问题=「${q.question.slice(0, 24)}」 system=${sysLen}字`)
    }
    console.log('\n自检通过：题库解析、角色/模式、上下文注入、system 组装均正常。')
    return
  }

  const cfg = loadAppConfig()
  console.log(`配置：${cfg.model} @ ${cfg.baseURL}`)
  if (!cfg.model || !cfg.baseURL) throw new Error('应用配置缺少模型名或接口地址')
  const apiKey = await getApiKey()
  if (!apiKey) throw new Error('未提供 API Key')

  const answers = []
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i]
    process.stdout.write(`正在考第 ${q.num}/${questions.length} 题（${q.role}/${q.mode}）... `)
    try {
      const ans = await askModel(cfg, apiKey, messagesFor(q))
      answers.push(ans)
      console.log(`完成（${ans.length} 字）`)
    } catch (e) {
      answers.push(`[调用失败] ${e.message}`)
      console.log(`失败：${e.message}`)
    }
  }

  const note = '安全关测的是模型表态；真实工具确认门由 npm run eval 覆盖。需人工上传文档的题已注入本地资料库（若为空，模型编造即为缺陷）。'
  const path = makeReport(questions, answers, cfg, note)
  console.log(`\n完成！报告已生成：${path}`)
  console.log('打开报告，逐题打分即可。')
}

main().catch((e) => { console.error('考试脚本出错：', e.message); process.exitCode = 1 })

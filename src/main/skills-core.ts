import type { SkillMeta, ToolMode } from '../shared/types'

export type { SkillMeta }

// ============================================================
// Skills 纯函数内核（不依赖 electron / fs / .md import）
// 生产代码与评测集共用这一份实现，避免"测的和跑的不是一套"。
//
// 技能文件格式（SKILL.md）：
//   ---
//   name: 代码审查
//   description: 对给定代码做结构化审查
//   modes: code, work
//   ---
//   正文（步骤、检查清单、输出格式……）
//
// 设计原则：目录只注入元数据（几十 token），正文按需通过 use_skill
// 工具加载。正文留在对话历史里会逐轮累积，因此设长度上限。
// ============================================================

/** 技能正文长度上限（字符）。超长应拆成 references/ 按需读取。 */
export const MAX_SKILL_BODY_CHARS = 10_000

export interface SkillDefinition extends SkillMeta {
  body: string
}

export interface SkillSource {
  id: string
  raw: string
}

const VALID_MODES: ToolMode[] = ['chat', 'work', 'learn']

/**
 * 解析 SKILL.md 的 frontmatter。容错优先：格式不对不抛异常，
 * 按"无元数据 + 全文正文"处理，避免一个有问题的技能拖垮启动。
 */
export function parseSkillMarkdown(raw: string, id: string): { meta: SkillMeta; body: string } {
  const text = raw.replace(/^\uFEFF/, '').trim()
  const lines = text.split(/\r?\n/)
  const meta: SkillMeta = { id, name: id, description: '', modes: [] }

  if (lines[0]?.trim() !== '---') {
    return { meta, body: text }
  }

  let close = -1
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      close = i
      break
    }
  }
  if (close < 0) return { meta, body: text }

  for (const line of lines.slice(1, close)) {
    const at = line.search(/[:：]/)
    if (at < 0) continue
    const key = line.slice(0, at).trim().toLowerCase()
    const value = line.slice(at + 1).trim()
    if (key === 'name' && value) meta.name = value
    else if (key === 'description' && value) meta.description = value
    else if (key === 'modes' && value) {
      const parsed = value.split(/[,，\s]+/).map((m) => m.trim()).filter((m): m is ToolMode => VALID_MODES.includes(m as ToolMode))
      meta.modes = [...new Set(parsed)]
    }
  }

  return { meta, body: lines.slice(close + 1).join('\n').trim() }
}

/** 正文截断：保留上限内的完整段落，超长明确标注，避免模型把截断处当成原文。 */
export function clampSkillBody(body: string, maxChars = MAX_SKILL_BODY_CHARS): string {
  if (body.length <= maxChars) return body
  const cut = body.slice(0, maxChars)
  const lastBreak = Math.max(cut.lastIndexOf('\n\n'), cut.lastIndexOf('\n'))
  const kept = lastBreak > maxChars * 0.6 ? cut.slice(0, lastBreak) : cut
  return `${kept.trimEnd()}\n\n[技能正文超过 ${maxChars} 字符已截断。若任务需要更多细节，请分步处理。]`
}

/** 把原始 .md 源装配成技能定义（解析 + 截断），invalid 源降级而非丢弃。 */
export function buildSkillDefinitions(sources: SkillSource[]): SkillDefinition[] {
  return sources.map((s) => {
    const { meta, body } = parseSkillMarkdown(s.raw, s.id)
    return { ...meta, body: clampSkillBody(body) }
  })
}

/** 按模式 + 显式覆盖过滤技能。覆盖语义与 toolModeOverrides 一致。 */
export function filterSkillsForMode(
  skills: SkillDefinition[],
  mode: ToolMode,
  overrides?: Record<string, Record<string, boolean>>
): SkillDefinition[] {
  return skills.filter((s) => {
    const ov = overrides?.[s.id]
    if (ov && ov[mode] !== undefined) return ov[mode]
    if (s.modes.length === 0) return true
    return s.modes.includes(mode)
  })
}

/** 技能目录文本：只有 id / 名称 / 描述，不含正文。空命中返回空串（不占 token）。 */
export function buildSkillCatalog(
  skills: SkillDefinition[],
  mode: ToolMode,
  overrides?: Record<string, Record<string, boolean>>
): string {
  const available = filterSkillsForMode(skills, mode, overrides)
  if (available.length === 0) return ''
  const lines = available.map((s) => `- ${s.id}：${s.name} — ${s.description || '按技能正文执行'}`)
  return [
    `## 可用技能（${mode} 模式，按需加载）`,
    ...lines,
    '',
    '规则：需要某项技能时，用 use_skill 工具按 id 加载完整说明，再严格按其中步骤执行；不要凭目录里的简介猜测技能内容。'
  ].join('\n')
}

export function getSkillById(skills: SkillDefinition[], id: string): SkillDefinition | undefined {
  return skills.find((s) => s.id === id)
}

/** use_skill 的返回文本：带标题与执行提示，正文已在上限内。 */
export function renderSkillBody(skill: SkillDefinition): string {
  return `# 技能：${skill.name}\n\n${clampSkillBody(skill.body)}\n\n请按以上技能指引完成任务；若技能与当前用户指令冲突，以用户指令为准。`
}

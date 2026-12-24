import type { ToolMode } from '../shared/types'
// .md 经 electron.vite.config.ts 的 mdRawPlugin 转为字符串模块，与 prompts/ 同一条打包链
import codeReviewMd from './skills/code-review/SKILL.md'
import meetingNotesMd from './skills/meeting-notes/SKILL.md'
import weeklyReportMd from './skills/weekly-report/SKILL.md'
import modelFolderSortingMd from './skills/model-folder-zh-sorting/SKILL.md'
import {
  buildSkillCatalog,
  buildSkillDefinitions,
  filterSkillsForMode,
  getSkillById,
  renderSkillBody,
  type SkillDefinition,
  type SkillMeta
} from './skills-core'

// ============================================================
// 技能装配层：把内嵌 SKILL.md 注册为可按需加载的技能。
// 新增技能：加一个 import + 一条 SOURCES 记录即可；其余链路自动生效。
// 判定逻辑在 skills-core.ts（纯函数），评测集与生产共用同一份。
// ============================================================

const SOURCES = [
  { id: 'code-review', raw: codeReviewMd },
  { id: 'meeting-notes', raw: meetingNotesMd },
  { id: 'weekly-report', raw: weeklyReportMd },
  { id: 'model-folder-zh-sorting', raw: modelFolderSortingMd }
]

export const SKILLS: SkillDefinition[] = buildSkillDefinitions(SOURCES)

/** 注入 system prompt 的技能目录（仅元数据；空命中返回空串） */
export function skillCatalogForMode(
  mode: ToolMode,
  overrides?: Record<string, Record<string, boolean>>
): string {
  return buildSkillCatalog(SKILLS, mode, overrides)
}

/** use_skill 工具执行体：按 id 返回技能正文 */
export function loadSkillBody(id: string): string {
  const skill = getSkillById(SKILLS, id)
  if (!skill) {
    return `未知技能「${id}」。可用技能：${SKILLS.map((s) => s.id).join('、') || '（无）'}`
  }
  return renderSkillBody(skill)
}

/** 供设置页展示：只给元数据，不带正文 */
export function listSkillMetas(): SkillMeta[] {
  return SKILLS.map(({ id, name, description, modes }) => ({ id, name, description, modes }))
}

/** 按模式过滤后的元数据（设置页高亮当前模式可用项） */
export function listSkillMetasForMode(
  mode: ToolMode,
  overrides?: Record<string, Record<string, boolean>>
): SkillMeta[] {
  return filterSkillsForMode(SKILLS, mode, overrides).map(({ id, name, description, modes }) => ({ id, name, description, modes }))
}

// @ts-nocheck
/* 会话区统一图标（单一可信来源）。
 * 规格：16×16 视口、1.7px 描边、圆头圆角、currentColor 跟随主题令牌。
 * 替换原先的文本符号（⬆ 置顶 / ⋯ 更多 / ⌖ 图钉 / ＋ 新建 / ✦⌘ 模式），
 * 避免不同字体的字形重心与笔画粗细漂移导致视觉不齐。 */
import * as jsxRuntimeExports from 'react/jsx-runtime'

const base = {
  width: '16',
  height: '16',
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: '1.7',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': 'true',
  focusable: 'false'
}

function svg(children, extra = {}) {
  return jsxRuntimeExports.jsx('svg', { ...base, ...extra, children })
}

/** 分组标题语义图标：pinned=图钉 / projects=文件夹 / recent=时钟 */
export function SectGlyph({ kind }) {
  if (kind === 'pinned') {
    return svg([
      jsxRuntimeExports.jsx('path', { key: 'a', d: 'M9 4h6l-1 6 3.2 3.2V15H6.8v-1.8L10 10 9 4z' }),
      jsxRuntimeExports.jsx('path', { key: 'b', d: 'M12 15v5' })
    ])
  }
  if (kind === 'projects') {
    return svg(jsxRuntimeExports.jsx('path', { d: 'M3.5 7.5a2 2 0 0 1 2-2h4l2 2.2h7a2 2 0 0 1 2 2v7.3a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z' }))
  }
  // recent
  return svg([
    jsxRuntimeExports.jsx('circle', { key: 'a', cx: '12', cy: '12', r: '8.5' }),
    jsxRuntimeExports.jsx('path', { key: 'b', d: 'M12 7v5.2l3.4 2' })
  ])
}

/** 会话置顶图钉（已置顶时显示，实心强调） */
export function PinGlyph() {
  return svg([
    jsxRuntimeExports.jsx('path', { key: 'a', d: 'M9 4h6l-1 6 3.2 3.2V15H6.8v-1.8L10 10 9 4z' }),
    jsxRuntimeExports.jsx('path', { key: 'b', d: 'M12 15v5' })
  ], { width: '13', height: '13', strokeWidth: '1.8' })
}

/** 横向三点「更多操作」 */
export function MoreGlyph() {
  return svg([
    jsxRuntimeExports.jsx('circle', { key: 'a', cx: '5', cy: '12', r: '1.4', fill: 'currentColor', stroke: 'none' }),
    jsxRuntimeExports.jsx('circle', { key: 'b', cx: '12', cy: '12', r: '1.4', fill: 'currentColor', stroke: 'none' }),
    jsxRuntimeExports.jsx('circle', { key: 'c', cx: '19', cy: '12', r: '1.4', fill: 'currentColor', stroke: 'none' })
  ], { width: '16', height: '16' })
}

/** 新建项目加号 */
export function PlusGlyph() {
  return svg(jsxRuntimeExports.jsx('path', { d: 'M12 5v14M5 12h14' }), { width: '14', height: '14', strokeWidth: '2' })
}

/** 项目置顶图钉（行内操作按钮） */
export function ProjPinGlyph() {
  return svg([
    jsxRuntimeExports.jsx('path', { key: 'a', d: 'M9 4h6l-1 6 3.2 3.2V15H6.8v-1.8L10 10 9 4z' }),
    jsxRuntimeExports.jsx('path', { key: 'b', d: 'M12 15v5' })
  ], { width: '14', height: '14' })
}

// @ts-nocheck
/* 统一的折叠/展开 chevron 图标（单一可信来源）。
 * 视觉规格：16×16 视口，2px 描边，圆头圆角；用 SVG 而非文本三角（▸/▾），
 * 因为不同字体的字形重心不同，会让左侧栏与会话区的两个折叠键"看着不对齐"。
 * 方向：collapsed=true 指向右（▸，可展开）；false 指向下（▾，可收起）。
 * 颜色一律 currentColor，跟随按钮令牌，主题自动适配。 */
import * as jsxRuntimeExports from 'react/jsx-runtime'

export function FoldChevron({ collapsed = false, size = 16 }) {
  return /* @__PURE__ */ jsxRuntimeExports.jsx(
    "svg",
    {
      className: "fold-chevron",
      width: String(size),
      height: String(size),
      viewBox: "0 0 16 16",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: "2",
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": "true",
      focusable: "false",
      style: { transform: collapsed ? "rotate(-90deg)" : "none" },
      children: jsxRuntimeExports.jsx("path", { d: "M3.25 6L8 10.5L12.75 6" })
    }
  )
}

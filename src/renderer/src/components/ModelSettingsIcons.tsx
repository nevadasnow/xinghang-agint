import type { SVGProps } from 'react'

/**
 * 模型设置页专用图标集：统一 24×24 网格、1.7px 描边、圆角端点，currentColor 跟随主题。
 * 替代原先的 emoji（🙈👁✎⭐）与文本三角（▸▾），保证跨主题字形重量一致。
 */

type IconProps = SVGProps<SVGSVGElement>

const base: IconProps = {
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true
}

/** 眼睛：显示 API Key */
export function EyeIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M2 12s3.8-7 10-7 10 7 10 7-3.8 7-10 7-10-7-10-7z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}

/** 闭眼：隐藏 API Key */
export function EyeOffIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M3 3l18 18" />
      <path d="M10.6 6.2A10.8 10.8 0 0 1 12 6c6 0 9.5 6 9.5 6a17.6 17.6 0 0 1-3.2 3.9M6.4 8.1A16.8 16.8 0 0 0 2.5 12S6 18 12 18c1.4 0 2.7-.3 3.8-.8" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </svg>
  )
}

/** 铅笔：修改 API Key */
export function EditIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M12 20h8.5" />
      <path d="M16.6 3.9a2 2 0 0 1 2.9 2.9L8.2 18.1l-3.7 1 1-3.7L16.6 3.9z" />
    </svg>
  )
}

/** 插头：连接并获取模型 */
export function PlugIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M9 3v5M15 3v5" />
      <path d="M7 8h10v3a5 5 0 0 1-10 0V8z" />
      <path d="M12 16v5" />
    </svg>
  )
}

/** 刷新：刷新模型列表 */
export function RefreshIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M20 11a8 8 0 1 0-1.3 5.6" />
      <path d="M20 4v7h-7" />
    </svg>
  )
}

/** 对勾：连接正常 */
export function CheckIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M20 6L9 17l-5-5" />
    </svg>
  )
}

/** 感叹号：连接失败/未配置 */
export function AlertIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5v5M12 16h.01" />
    </svg>
  )
}

/** 星标：默认档案（filled 控制实心/空心） */
export function StarIcon({ filled, ...props }: IconProps & { filled?: boolean }) {
  return (
    <svg {...base} {...props} fill={filled ? 'currentColor' : 'none'}>
      <path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.4 6.4 20.2l1.1-6.2L3 9.6l6.2-.9L12 3z" />
    </svg>
  )
}

/** 滑块：高级参数 */
export function SlidersIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M4 7h16M4 12h16M4 17h16" />
      <circle cx="9" cy="7" r="2.1" fill="currentColor" stroke="none" />
      <circle cx="16" cy="12" r="2.1" fill="currentColor" stroke="none" />
      <circle cx="7" cy="17" r="2.1" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** 折叠箭头：高级参数展开/收起（通过 className 控制旋转） */
export function ChevronIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M6 9l6 6 6-6" />
    </svg>
  )
}

/** 垃圾桶：删除模型档案 */
export function TrashIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M4 7h16M9 7V4.5h6V7M6 7l1 13h10l1-13" />
      <path d="M10 11v5M14 11v5" />
    </svg>
  )
}

/** 服务器：服务商预设 */
export function ServerIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <rect x="3" y="4" width="18" height="7" rx="2" />
      <rect x="3" y="13" width="18" height="7" rx="2" />
      <path d="M7 7.5h.01M7 16.5h.01" />
    </svg>
  )
}

/** 漏斗：筛选模型列表 */
export function FilterIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M4 5h16l-6.2 7.3V19l-3.6 2v-8.7L4 5z" />
    </svg>
  )
}

/** 文档：配置名称 / 档案 */
export function DocIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v5h4M9 12h6M9 16h6" />
    </svg>
  )
}

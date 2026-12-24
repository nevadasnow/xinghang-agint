import type { SVGProps } from 'react'

/**
 * 常规设置页专用图标集：统一 24×24 网格、1.7px 描边、圆角端点，currentColor 跟随主题。
 * 用于分区卡片头与开关/单选项的语义图标，与设置导航、模型设置保持同一设计语言。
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

/** 电源：关闭按钮行为 */
export function PowerIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M12 3v9" />
      <path d="M6.3 6.3a9 9 0 1 0 11.4 0" />
    </svg>
  )
}

/** 禁止弹窗：不再显示关闭确认 */
export function NoPromptIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <rect x="3" y="5" width="18" height="13" rx="2.5" />
      <path d="M8 21h8" />
      <path d="M4.5 4.5l15 15" />
    </svg>
  )
}

/** 盾牌+叹号：高危操作确认 */
export function ShieldAlertIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M12 3l7.5 3v5.5c0 4.6-3.1 8.1-7.5 9.5-4.4-1.4-7.5-4.9-7.5-9.5V6L12 3z" />
      <path d="M12 8v4.5M12 16h.01" />
    </svg>
  )
}

/** 开机自启：时钟+电源 */
export function AutoStartIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  )
}

/** 大脑：记忆自动积累 */
export function BrainIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M12 5.5a3.2 3.2 0 0 0-5.8-1.9A3.2 3.2 0 0 0 4 8a3.2 3.2 0 0 0 .3 5.4A3.3 3.3 0 0 0 8 19a3.2 3.2 0 0 0 4-2" />
      <path d="M12 5.5a3.2 3.2 0 0 1 5.8-1.9A3.2 3.2 0 0 1 20 8a3.2 3.2 0 0 1-.3 5.4A3.3 3.3 0 0 1 16 19a3.2 3.2 0 0 1-4-2" />
      <path d="M12 5.5V19" />
    </svg>
  )
}

/** 资料页 + 放大镜：本地检索（RAG） */
export function RetrievalIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M6 4h5v16H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" />
      <path d="M7 8h3M7 11h2" />
      <circle cx="15" cy="14" r="4" />
      <path d="M18 17l3 3" />
    </svg>
  )
}

/** 节拍器：提取频率 */
export function GaugeIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M5 18a9 9 0 1 1 14 0" />
      <path d="M12 13l4-4" />
      <circle cx="12" cy="13" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** 芯片：记忆模型 */
export function ChipIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <rect x="6.5" y="6.5" width="11" height="11" rx="2.2" />
      <rect x="10" y="10" width="4" height="4" rx="0.8" />
      <path d="M9.5 3v3.5M14.5 3v3.5M9.5 17v3.5M14.5 17v3.5M3 9.5h3.5M3 14.5h3.5M17 9.5h3.5M17 14.5h3.5" />
    </svg>
  )
}

/** 垃圾桶：清空自动记忆 */
export function TrashIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M4 7h16M9 7V4.5h6V7M6 7l1 13h10l1-13" />
      <path d="M10 11v5M14 11v5" />
    </svg>
  )
}

/** 地球：接口地址 */
export function LinkIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z" />
    </svg>
  )
}

/** 方块堆叠：模型名 */
export function CubeIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" />
      <path d="M4 7.5l8 4.5 8-4.5M12 12v9" />
    </svg>
  )
}

/** 钥匙：API Key */
export function KeyIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <circle cx="8" cy="12" r="4" />
      <path d="M12 12h9M17 12v3M20 12v2" />
    </svg>
  )
}

/** 对勾：选中态 */
export function CheckIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M20 6L9 17l-5-5" />
    </svg>
  )
}

/** 最小化到托盘：托盘图标 */
export function TrayIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M3 15h5l1.5 2.5h5L16 15h5" />
    </svg>
  )
}

/** 退出：门+箭头 */
export function ExitIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4" />
      <path d="M10 8l4 4-4 4M14 12H4" />
    </svg>
  )
}

/** 询问：对话框 */
export function HelpIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-5 4v-4.1A2.5 2.5 0 0 1 4 13.5v-8z" />
      <path d="M12 8.5v.01M10.8 11.5a1.4 1.4 0 0 1 2.5.9c0 1-1.3 1.2-1.3 2" />
    </svg>
  )
}

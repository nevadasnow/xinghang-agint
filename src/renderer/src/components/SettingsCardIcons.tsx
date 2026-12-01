import type { SVGProps } from 'react'

/**
 * 设置分区卡图标：统一 24×24 网格、1.7px 描边、圆角端点，currentColor 跟随主题。
 * 用于外观 / 语音合成等设置页的 gen-card 图标徽章。
 */
type IconProps = SVGProps<SVGSVGElement>

const base: IconProps = {
  width: 18,
  height: 18,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true
}

/** 调色盘：界面主题 */
export function PaletteIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M12 3a9 9 0 1 0 0 18h1.4a2 2 0 0 0 1.5-3.3 1.8 1.8 0 0 1 1.3-3h1.3A3.5 3.5 0 0 0 21 11.2C20.5 6.7 16.7 3 12 3z" />
      <path d="M7.5 11.5h.01M10 8h.01M15 8.5h.01M17.5 12h.01" />
    </svg>
  )
}

/** 对话气泡：预览与显示 */
export function ChatIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M20 12a8 8 0 0 1-8 8H8l-4 2 1.2-4.2A8 8 0 1 1 20 12z" />
      <path d="M8 12h8M8 9h5" />
    </svg>
  )
}

/** 播放：开屏动画 */
export function PlayIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M10 9l5 3-5 3V9z" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** 图片：自定义背景 */
export function ImageIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <circle cx="8.5" cy="9" r="1.5" />
      <path d="M4 17l5-5 3.5 3.5L16 12l4 4" />
    </svg>
  )
}

/** 云端：MiMo 云端 TTS */
export function CloudIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M7 18h10a4 4 0 0 0 .4-8 5.5 5.5 0 0 0-10.6 1.4A3.4 3.4 0 0 0 7 18z" />
    </svg>
  )
}

/** 芯片：本地推理引擎 */
export function CpuIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <rect x="6" y="6" width="12" height="12" rx="2" />
      <rect x="9.5" y="9.5" width="5" height="5" rx="1" />
      <path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" />
    </svg>
  )
}

/** 声波：试听与连接 */
export function WaveIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M3 11v2M7 8v8M11 5v14M15 8v8M19 11v2" />
    </svg>
  )
}

/** 人像：角色参考音频 */
export function RoleIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <circle cx="9" cy="9" r="3.2" />
      <path d="M3.5 19a5.5 5.5 0 0 1 11 0" />
      <path d="M16 8h5M18.5 5.5v5" />
    </svg>
  )
}

/** 滑块：细节调整 */
export function TuneIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <path d="M4 7h16M4 12h16M4 17h16" />
      <circle cx="9" cy="7" r="2" fill="currentColor" stroke="none" />
      <circle cx="16" cy="12" r="2" fill="currentColor" stroke="none" />
      <circle cx="7" cy="17" r="2" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** 层叠方块：语音缓存 */
export function CacheIcon(props: IconProps) {
  return (
    <svg {...base} {...props}>
      <ellipse cx="12" cy="6" rx="7" ry="3" />
      <path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6" />
      <path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" />
    </svg>
  )
}

import type { SVGProps } from 'react'

export type SettingsNavIconName =
  | 'general'
  | 'model'
  | 'agent'
  | 'appearance'
  | 'usage'
  | 'voice'
  | 'profile'

type Props = SVGProps<SVGSVGElement> & { name: SettingsNavIconName }

/**
 * 设置页导航图标：统一 18×18 网格、1.7px 描边、圆角端点，currentColor 跟随主题。
 * 用几何图形替代原先漂移的 Unicode 符号，保证跨平台字形重量一致。
 */
export default function SettingsNavIcon({ name, ...rest }: Props) {
  const base: SVGProps<SVGSVGElement> = {
    width: 18,
    height: 18,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    ...rest
  }

  switch (name) {
    case 'general': // 常规设置：调谐滑块
      return (
        <svg {...base}>
          <path d="M4 7h16M4 12h16M4 17h16" />
          <circle cx="9" cy="7" r="2.2" fill="currentColor" stroke="none" />
          <circle cx="16" cy="12" r="2.2" fill="currentColor" stroke="none" />
          <circle cx="8" cy="17" r="2.2" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'model': // 模型设置：芯片
      return (
        <svg {...base}>
          <rect x="6" y="6" width="12" height="12" rx="2.5" />
          <rect x="9.5" y="9.5" width="5" height="5" rx="1" />
          <path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" />
        </svg>
      )
    case 'agent': // Agent 能力：双星火花（与能力总览卡图标同一语言）
      return (
        <svg {...base}>
          <path d="M12 3l1.7 5.1L19 10l-5.3 1.9L12 17l-1.7-5.1L5 10l5.3-1.9L12 3z" />
          <path d="M18.5 15.5l.6 1.9 1.9.6-1.9.6-.6 1.9-.6-1.9-1.9-.6 1.9-.6.6-1.9z" />
        </svg>
      )
    case 'appearance': // 外观：半明半暗
      return (
        <svg {...base}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'usage': // 用量统计：柱状图
      return (
        <svg {...base}>
          <path d="M4 20h16" />
          <rect x="5.5" y="12" width="3.5" height="7" rx="1" fill="currentColor" stroke="none" />
          <rect x="10.25" y="8" width="3.5" height="11" rx="1" fill="currentColor" stroke="none" />
          <rect x="15" y="5" width="3.5" height="14" rx="1" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'voice': // 语音合成：声波
      return (
        <svg {...base}>
          <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
        </svg>
      )
    case 'profile': // 用户信息：人像
      return (
        <svg {...base}>
          <circle cx="12" cy="8" r="3.5" />
          <path d="M5 20a7 7 0 0 1 14 0" />
        </svg>
      )
  }
}

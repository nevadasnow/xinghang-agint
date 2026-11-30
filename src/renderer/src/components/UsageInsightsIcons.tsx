import type { SVGProps } from 'react'

type P = SVGProps<SVGSVGElement> & { size?: number }

function base(size: number): SVGProps<SVGSVGElement> {
  return {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true
  }
}

/** 会话数 */
export function SessionsIcon({ size = 16, ...rest }: P) {
  return <svg {...base(size)} {...rest}>
    <path d="M4 7h16M4 12h10M4 17h7" />
    <path d="M17 15l2 2 3-4" />
  </svg>
}

/** Tokens（堆叠币） */
export function TokensIcon({ size = 16, ...rest }: P) {
  return <svg {...base(size)} {...rest}>
    <ellipse cx="12" cy="6" rx="7" ry="3" />
    <path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6" />
    <path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" />
  </svg>
}

/** 耗时（时钟） */
export function ClockIcon({ size = 16, ...rest }: P) {
  return <svg {...base(size)} {...rest}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3.5 2" />
  </svg>
}

/** 模型（芯片） */
export function ModelIcon({ size = 16, ...rest }: P) {
  return <svg {...base(size)} {...rest}>
    <rect x="6" y="6" width="12" height="12" rx="2" />
    <path d="M10 2v4M14 2v4M10 18v4M14 18v4M2 10h4M2 14h4M18 10h4M18 14h4" />
  </svg>
}

/** 缓存命中（循环箭头） */
export function CacheIcon({ size = 16, ...rest }: P) {
  return <svg {...base(size)} {...rest}>
    <path d="M20 7v5h-5" />
    <path d="M19 12a7 7 0 1 1-2.2-5.1L20 10" />
  </svg>
}

/** 请求次数（脉冲） */
export function CallsIcon({ size = 16, ...rest }: P) {
  return <svg {...base(size)} {...rest}>
    <path d="M3 12h4l3-8 4 16 3-8h4" />
  </svg>
}

/** 记忆（脑） */
export function MemoryIcon({ size = 16, ...rest }: P) {
  return <svg {...base(size)} {...rest}>
    <path d="M9.5 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 4 3 3 0 0 0 4 2V5a3 3 0 0 0-1-1z" />
    <path d="M14.5 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 4 3 3 0 0 1-4 2V5a3 3 0 0 1 1-1z" />
  </svg>
}

/** 热力图（格子） */
export function HeatIcon({ size = 16, ...rest }: P) {
  return <svg {...base(size)} {...rest}>
    <rect x="3" y="3" width="7" height="7" rx="1.5" />
    <rect x="14" y="3" width="7" height="7" rx="1.5" />
    <rect x="3" y="14" width="7" height="7" rx="1.5" />
    <rect x="14" y="14" width="7" height="7" rx="1.5" />
  </svg>
}

/** 图表（柱） */
export function ChartIcon({ size = 16, ...rest }: P) {
  return <svg {...base(size)} {...rest}>
    <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
  </svg>
}

/** 搜索 */
export function SearchIcon({ size = 16, ...rest }: P) {
  return <svg {...base(size)} {...rest}>
    <circle cx="11" cy="11" r="7" />
    <path d="M20 20l-4-4" />
  </svg>
}

/** 刷新 */
export function RefreshIcon({ size = 16, ...rest }: P) {
  return <svg {...base(size)} {...rest}>
    <path d="M20 6v5h-5" />
    <path d="M19 11a7 7 0 1 1-2-5l3 3" />
  </svg>
}

/** 折叠箭头（展开/收起，通过 className 里的 open 控制旋转） */
export function ChevronIcon({ size = 14, ...rest }: P) {
  return <svg {...base(size)} {...rest}>
    <path d="M6 9l6 6 6-6" />
  </svg>
}

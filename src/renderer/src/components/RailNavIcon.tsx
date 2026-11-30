import type { SVGProps } from 'react'

export type RailNavIconName =
  | 'home'
  | 'chat'
  | 'tasks'
  | 'agent'
  | 'docs'
  | 'skills'
  | 'memory'

type Props = SVGProps<SVGSVGElement> & { name: RailNavIconName }

/**
 * 左侧主导航图标：统一 18×18 网格、1.7px 描边、圆角端点、currentColor 跟随主题。
 * 替代原先 Unicode 菱形与尺寸不一的内联 SVG，保证 7 项视觉重量一致。
 */
export default function RailNavIcon({ name, ...rest }: Props) {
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
    case 'home':
      return (
        <svg {...base}>
          <path d="M3.5 10.6 12 3.8l8.5 6.8" />
          <path d="M5.8 9.6V20h12.4V9.6" />
          <path d="M9.8 20v-5.6h4.4V20" />
        </svg>
      )
    case 'chat':
      return (
        <svg {...base}>
          <path d="M20.5 11.6a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 20.5l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5z" />
        </svg>
      )
    case 'tasks':
      return (
        <svg {...base}>
          <path d="m8.5 12 2.8 2.8L18 8" />
          <path d="M20 12.5V19a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9" />
        </svg>
      )
    case 'agent':
      return (
        <svg {...base}>
          <path d="M19.5 21v-1.8a4 4 0 0 0-4-4H8.5a4 4 0 0 0-4 4V21" />
          <circle cx="12" cy="7.5" r="3.7" />
        </svg>
      )
    case 'docs':
      return (
        <svg {...base}>
          <path d="M14 2.5H6.5a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8z" />
          <path d="M14 2.5V8h5.5" />
          <path d="M8.5 13h7M8.5 17h5" />
        </svg>
      )
    case 'skills':
      return (
        <svg {...base}>
          <path d="m12 2.5 1.9 5.7 5.7 1.9-5.7 1.9L12 17.7l-1.9-5.7L4.4 10.1l5.7-1.9L12 2.5z" />
          <path d="m18.5 16 .6 1.9 1.9.6-1.9.6-.6 1.9-.6-1.9-1.9-.6 1.9-.6.6-1.9z" />
        </svg>
      )
    case 'memory':
      return (
        <svg {...base}>
          <ellipse cx="12" cy="5.5" rx="8.5" ry="3" />
          <path d="M3.5 5.5v13c0 1.66 3.8 3 8.5 3s8.5-1.34 8.5-3v-13" />
          <path d="M3.5 12c0 1.66 3.8 3 8.5 3s8.5-1.34 8.5-3" />
        </svg>
      )
  }
}

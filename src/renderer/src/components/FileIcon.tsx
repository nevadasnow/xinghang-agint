import type { SVGProps } from 'react'

export type FileIconKind = 'dir' | 'code' | 'config' | 'doc' | 'image' | 'style' | 'file'

type Props = SVGProps<SVGSVGElement> & { kind: FileIconKind }

/**
 * 工作区文件类型图标：统一 16×16 网格、1.6px 描边、currentColor。
 * 替代原先 ▸ ⟨⟩ {} ¶ ▣ ◈ · 等字符——它们的字形宽度与重心差异明显，
 * 在文件树里会让文件名起点参差不齐。
 */
export default function FileIcon({ kind, ...rest }: Props) {
  const base: SVGProps<SVGSVGElement> = {
    width: 16,
    height: 16,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    ...rest
  }

  switch (kind) {
    case 'dir':
      return (
        <svg {...base}>
          <path d="M3 7a2 2 0 0 1 2-2h4.2l2 2.2H19a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        </svg>
      )
    case 'code':
      return (
        <svg {...base}>
          <path d="m9 7.5-4.5 4.5L9 16.5" />
          <path d="m15 7.5 4.5 4.5L15 16.5" />
        </svg>
      )
    case 'config':
      return (
        <svg {...base}>
          <path d="M9 4.5H7.5a2 2 0 0 0-2 2v3.2a2 2 0 0 1-2 2 2 2 0 0 1 2 2v3.3a2 2 0 0 0 2 2H9" />
          <path d="M15 4.5h1.5a2 2 0 0 1 2 2v3.2a2 2 0 0 0 2 2 2 2 0 0 0-2 2v3.3a2 2 0 0 1-2 2H15" />
        </svg>
      )
    case 'doc':
      return (
        <svg {...base}>
          <path d="M6.5 3h8l4 4v13a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20V4.5A1.5 1.5 0 0 1 6.5 3z" />
          <path d="M14.5 3v4h4" />
          <path d="M8.5 12h7M8.5 16h5" />
        </svg>
      )
    case 'image':
      return (
        <svg {...base}>
          <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
          <circle cx="9" cy="9.5" r="1.6" />
          <path d="m4.5 17 4.6-4.6 3.8 3.8 2.6-2.6 4.5 4.5" />
        </svg>
      )
    case 'style':
      return (
        <svg {...base}>
          <path d="M9.5 3.5 7.5 20.5M16.5 3.5l-2 17" />
          <path d="M4 9h16M3 15h16" />
        </svg>
      )
    case 'file':
    default:
      return (
        <svg {...base}>
          <path d="M6.5 3h8l4 4v13a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20V4.5A1.5 1.5 0 0 1 6.5 3z" />
          <path d="M14.5 3v4h4" />
        </svg>
      )
  }
}

import type { ReactNode } from 'react'

/**
 * 模式图标：两个线性 SVG，替换原先的 ◈ / </> / ▤ 字符图标。
 * - 聊天：带三点的对话气泡，强调"正在对话"
 * - 工作：公文包，涵盖办公、整理与编程任务
 *
 * 同时提供函数版 modeIconNode()，供从构建产物恢复的
 * @ts-nocheck 页面（Chat.tsx / Home.tsx）以 children 形式复用。
 */

interface Props {
  mode: string
  className?: string
}

export function ModeIcon({ mode, className }: Props) {
  if (mode === 'chat') {
    return (
      <svg
        className={className}
        width="1em"
        height="1em"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M20 11.5a7.5 7.5 0 0 1-.8 3.4 8 8 0 0 1-7 4.1 8.3 8.3 0 0 1-3.6-.9L4 20l1.6-4.5A7.7 7.7 0 0 1 4.5 11.5 8 8 0 0 1 12.5 3.5a8 8 0 0 1 7.5 8z" />
        <circle cx="9" cy="11.5" r="0.9" fill="currentColor" stroke="none" />
        <circle cx="12.5" cy="11.5" r="0.9" fill="currentColor" stroke="none" />
        <circle cx="16" cy="11.5" r="0.9" fill="currentColor" stroke="none" />
      </svg>
    )
  }
  return (
    <svg
      className={className}
      width="1em"
      height="1em"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2.5" y="7" width="19" height="13" rx="2.5" />
      <path d="M16 20V5.5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2V20" />
      <path d="M2.5 12.5h19" />
    </svg>
  )
}

export function modeIconNode(mode: string): ReactNode {
  return <ModeIcon mode={mode} />
}

export default ModeIcon

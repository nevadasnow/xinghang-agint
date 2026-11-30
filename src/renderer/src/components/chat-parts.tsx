// @ts-nocheck
/* 从 Chat.tsx 抽出的静态 welcome 文案与小组件（保留 jsxRuntimeExports.jsx 原始构造方式，勿改成 JSX 语法） */
import * as jsxRuntimeExports from 'react/jsx-runtime'

export const WELCOME = {
  chat: { title: "愿这片星海，陪你安静地说话。", line: "想聊什么都可以，我在听。" },
  code: { title: "代码的问题，交给我一起解决。", line: "描述你的编程任务、报错或想法。" },
  work: { title: "办公的琐事，可以安心托付。", line: "说说需要撰写、整理或规划的内容。" }
};

/* 统一 SVG chevron：与 FoldChevron 同一视口与描边规格，收起态指向右、展开态指向下。 */
export function Chevron({ open }) {
  return /* @__PURE__ */ jsxRuntimeExports.jsx("svg", {
    className: "bucket-cv" + (open ? " open" : ""),
    width: "12", height: "12", viewBox: "0 0 16 16",
    fill: "none", stroke: "currentColor", strokeWidth: "2",
    strokeLinecap: "round", strokeLinejoin: "round",
    "aria-hidden": "true", focusable: "false",
    children: jsxRuntimeExports.jsx("path", { d: "M3.25 6L8 10.5L12.75 6" })
  });
}

// @ts-nocheck
/* 从 Chat.tsx 抽出的纯工具函数：函数体不引用组件 state / setter / refs / 闭包变量，逐字保留原实现 */

export function fmtTime2(ts) {
  const d = new Date(ts);
  const p2 = (n2) => String(n2).padStart(2, "0");
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

export function fmtTok(n) {
  if (!n || n <= 0) return "0";
  if (n >= 1000000) return (n / 1000000).toFixed(n >= 10000000 ? 0 : 1) + "M";
  if (n >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k";
  return String(n);
}

/** 剥离模型输出中残留的行首时间标注（[今天 13:54] 等），兜底防止复述进回复 */
export function stripTimePrefix(text) {
  if (!text) return text;
  return String(text).replace(/^(\s*)\[[^\]\n]*(?:今天|昨天|前天|\d+\s*天前|\d{4}年\d{1,2}月\d{1,2}日)[^\]\n]*\]\s*/gm, "$1");
}

// 图标导出 v2：修复底部白边与圆角白角
// 方案：Edge 大画布渲染 SVG → canvas 精确裁出 1024×1024 透明圆角 → 各尺寸缩放 → PNG + ICO
// 全程用浏览器原生解码/编码（不依赖自写 PNG 解码器），零第三方依赖。
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const OUT = 'D:/Xinghang-Agent-Dev/.workbuddy/icon-candidates'
const SVG_PATH = `${OUT}/icon-vector.svg`
const SIZES = [16, 24, 32, 48, 64, 128, 256, 512, 1024]
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]
const CANVAS = 1400 // 大画布，确保 SVG 的 1024×1024 完整落在可视区内

const tmp = (name) => `${OUT}/_v2_${name}`
const fileUrl = (p) => `file:///${p.replace(/\\/g, '/')}`
const edge = (args) => execFileSync(EDGE, ['--headless', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', ...args], { stdio: 'ignore' })

// ---------- 1. 大画布渲染 SVG（背景设为品红，便于确认裁切区外不被误用） ----------
const svg = readFileSync(SVG_PATH, 'utf8')
// 背景用与容器相同的深蓝，避免渲染时圆角外露出其它颜色；真正的透明圆角由 canvas clip 完成
writeFileSync(tmp('render.html'), `<html><head><style>
*{margin:0;padding:0}html,body{width:${CANVAS}px;height:${CANVAS}px;background:#0d2a52;overflow:hidden}
svg{display:block;position:absolute;top:0;left:0}
</style></head><body>${svg}</body></html>`)
edge(['--window-size=' + CANVAS + ',' + CANVAS, `--screenshot=${tmp('render.png')}`, fileUrl(tmp('render.html'))])
const renderB64 = readFileSync(tmp('render.png')).toString('base64')
console.log('rendered source ready')

// ---------- 2. canvas 裁切 + 缩放，导出各尺寸 PNG ----------
function exportSize(size) {
  const html = `<html><head><style>*{margin:0;padding:0}</style></head><body><pre id="out"></pre><script>
const im=new Image();
im.onload=()=>{
  const c=document.createElement('canvas');c.width=${size};c.height=${size};
  const x=c.getContext('2d');
  x.clearRect(0,0,${size},${size});
  // 用圆角路径裁剪，圆角外保持透明（rx 与原 SVG 的 224/1024 等比）
  const r=${size}*224/1024;
  x.beginPath();
  x.moveTo(r,0);x.lineTo(${size}-r,0);x.quadraticCurveTo(${size},0,${size},r);
  x.lineTo(${size},${size}-r);x.quadraticCurveTo(${size},${size},${size}-r,${size});
  x.lineTo(r,${size});x.quadraticCurveTo(0,${size},0,${size}-r);
  x.lineTo(0,r);x.quadraticCurveTo(0,0,r,0);x.closePath();
  x.clip();
  x.drawImage(im,0,0,1024,1024,0,0,${size},${size});
  document.getElementById('out').textContent=c.toDataURL('image/png').split(',')[1];
  document.title='ready';
};
im.src='data:image/png;base64,${renderB64}';
</script></body></html>`
  writeFileSync(tmp('proc.html'), html)
  const dom = execFileSync(EDGE, ['--headless', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--virtual-time-budget=5000', '--dump-dom', fileUrl(tmp('proc.html'))], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  const m = dom.match(/<pre id="out">([A-Za-z0-9+/=]+)<\/pre>/)
  if (!m) throw new Error(`no png data for size ${size}`)
  return Buffer.from(m[1], 'base64')
}

const pngs = new Map()
for (const s of SIZES) {
  const buf = exportSize(s)
  writeFileSync(`${OUT}/app-icon-${s}.png`, buf)
  pngs.set(s, buf)
  console.log('png', s, buf.length)
}

// ---------- 3. 合成 ICO（只需拼接 PNG 字节，无需解码像素） ----------
const n = ICO_SIZES.length
const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(n, 4)
const dir = Buffer.alloc(16 * n)
const blobs = []
let offset = 6 + 16 * n
for (let i = 0; i < n; i++) {
  const s = ICO_SIZES[i]
  const png = pngs.get(s)
  dir[i * 16] = s >= 256 ? 0 : s
  dir[i * 16 + 1] = s >= 256 ? 0 : s
  dir[i * 16 + 2] = 0; dir[i * 16 + 3] = 0
  dir.writeUInt16LE(1, i * 16 + 4)
  dir.writeUInt16LE(32, i * 16 + 6)
  dir.writeUInt32LE(png.length, i * 16 + 8)
  dir.writeUInt32LE(offset, i * 16 + 12)
  blobs.push(png)
  offset += png.length
}
writeFileSync(`${OUT}/app-icon.ico`, Buffer.concat([header, dir, ...blobs]))
console.log('ICO ready', ICO_SIZES.join(','))

// 用 Edge 无头渲染矢量 SVG → 多尺寸 PNG，并合成 Windows ICO（无第三方依赖）
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import zlib from 'node:zlib'

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const SVG_PATH = 'D:/Xinghang-Agent-Dev/.workbuddy/icon-candidates/icon-vector.svg'
const OUT = 'D:/Xinghang-Agent-Dev/.workbuddy/icon-candidates'
const SIZES = [16, 24, 32, 48, 64, 128, 256, 512, 1024]

// ---------- PNG 解码（支持 RGBA8 / RGB8，还原扫描线过滤器） ----------
function pngToRGBA(buf) {
  let pos = 8, width = 0, height = 0, bitDepth = 0, colorType = 0
  const idat = []
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.toString('ascii', pos + 4, pos + 8)
    const data = buf.subarray(pos + 8, pos + 8 + len)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4)
      bitDepth = data[8]; colorType = data[9]
    } else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    pos += 12 + len
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) throw new Error(`unsupported png ${bitDepth}/${colorType}`)
  const bpp = colorType === 6 ? 4 : 3
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const stride = width * bpp
  const out = Buffer.alloc(height * stride)
  let rp = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[rp++]
    for (let x = 0; x < stride; x++) {
      const cur = raw[rp + x]
      const a = x >= bpp ? out[y * stride + x - bpp] : 0
      const b = y > 0 ? out[(y - 1) * stride + x] : 0
      const c = (x >= bpp && y > 0) ? out[(y - 1) * stride + x - bpp] : 0
      let v = cur
      if (filter === 1) v = cur + a
      else if (filter === 2) v = cur + b
      else if (filter === 3) v = cur + ((a + b) >> 1)
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
        const pr = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c)
        v = cur + pr
      }
      out[y * stride + x] = v & 0xff
      rp++
    }
  }
  if (colorType === 6) return { width, height, data: out }
  const rgba = Buffer.alloc(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = out[i * 3]; rgba[i * 4 + 1] = out[i * 3 + 1]; rgba[i * 4 + 2] = out[i * 3 + 2]; rgba[i * 4 + 3] = 255
  }
  return { width, height, data: rgba }
}

// ---------- 箱式下采样 RGBA ----------
function downsample(img, target) {
  const src = img.data, sw = img.width, sh = img.height
  const dst = Buffer.alloc(target * target * 4)
  const sx = sw / target, sy = sh / target
  for (let y = 0; y < target; y++) for (let x = 0; x < target; x++) {
    const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx))
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy))
    let r = 0, g = 0, b = 0, a = 0, n = 0
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
      const i = (yy * sw + xx) * 4
      r += src[i]; g += src[i + 1]; b += src[i + 2]; a += src[i + 3]; n++
    }
    const o = (y * target + x) * 4
    dst[o] = r / n; dst[o + 1] = g / n; dst[o + 2] = b / n; dst[o + 3] = a / n
  }
  return { width: target, height: target, data: dst }
}

// ---------- PNG 编码器（RGBA8） ----------
const crcTable = []
for (let n = 0; n < 256; n++) {
  let c = n
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
  crcTable[n] = c >>> 0
}
const crc32 = (buf) => {
  let c = 0xffffffff
  for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const mkChunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0)
  const t = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4); crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0)
  return Buffer.concat([len, t, data, crcBuf])
}
function encodePng(img) {
  const w = img.width, h = img.height
  const raw = Buffer.alloc(h * (1 + w * 4))
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 4)] = 0
    img.data.copy(raw, y * (1 + w * 4) + 1, y * w * 4, (y + 1) * w * 4)
  }
  const idat = zlib.deflateSync(raw, { level: 9 })
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    mkChunk('IHDR', ihdr), mkChunk('IDAT', idat), mkChunk('IEND', Buffer.alloc(0))
  ])
}

// ---------- 渲染基础 1024 PNG ----------
// 直接把 SVG 内联进 HTML，绕开 file:// 跨文档加载限制
const svgText = readFileSync(SVG_PATH, 'utf8')
const tmpHtml = `${OUT}/_render.html`
const tmpPng = `${OUT}/_render.png`
writeFileSync(tmpHtml, `<html><head><style>*{margin:0;padding:0}html,body{width:1024px;height:1024px;overflow:hidden}svg{display:block}</style></head><body>${svgText}</body></html>`)
execFileSync(EDGE, [
  '--headless', '--disable-gpu', '--hide-scrollbars',
  '--force-device-scale-factor=1', '--window-size=1024,1024',
  `--screenshot=${tmpPng}`, `file:///${tmpHtml.replace(/\\/g, '/')}`
], { stdio: 'ignore' })
const basePng = readFileSync(tmpPng)
unlinkSync(tmpHtml); unlinkSync(tmpPng)
const base = pngToRGBA(basePng)
if (base.width !== 1024 || base.height !== 1024) throw new Error(`bad base size ${base.width}x${base.height}`)
writeFileSync(`${OUT}/app-icon-1024.png`, basePng)
console.log('base 1024 ready')

// ---------- 生成各尺寸 ----------
const pngs = []
for (const s of SIZES) {
  const img = s === 1024 ? base : downsample(base, s)
  const png = s === 1024 ? basePng : encodePng(img)
  if (s !== 1024) writeFileSync(`${OUT}/app-icon-${s}.png`, png)
  pngs.push({ size: s, png })
  console.log('png', s, png.length)
}

// ---------- 合成 ICO ----------
const icoSizes = [16, 24, 32, 48, 64, 128, 256]
const n = icoSizes.length
const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(n, 4)
const dir = Buffer.alloc(16 * n)
const blobs = []
let offset = 6 + 16 * n
for (let i = 0; i < n; i++) {
  const s = icoSizes[i]
  const png = pngs.find(p => p.size === s).png
  dir[i * 16] = s >= 256 ? 0 : s
  dir[i * 16 + 1] = s >= 256 ? 0 : s
  dir[i * 16 + 2] = 0
  dir[i * 16 + 3] = 0
  dir.writeUInt16LE(1, i * 16 + 4)
  dir.writeUInt16LE(32, i * 16 + 6)
  dir.writeUInt32LE(png.length, i * 16 + 8)
  dir.writeUInt32LE(offset, i * 16 + 12)
  blobs.push(png)
  offset += png.length
}
writeFileSync(`${OUT}/app-icon.ico`, Buffer.concat([header, dir, ...blobs]))
console.log('ICO ready', icoSizes.join(','))

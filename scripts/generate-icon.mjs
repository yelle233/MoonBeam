import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { execFileSync } from 'node:child_process'

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0)
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

function createPng(size, sampleAt) {
  const raw = Buffer.alloc(size * (size * 4 + 1))
  const grid = 8 // 8x8 supersampling for crisp edges
  const invSamples = 1 / (grid * grid)

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1)
    raw[rowStart] = 0
    for (let x = 0; x < size; x++) {
      let pr = 0
      let pg = 0
      let pb = 0
      let pa = 0

      for (let sy = 0; sy < grid; sy++) {
        for (let sx = 0; sx < grid; sx++) {
          const nx = (x + (sx + 0.5) / grid) / size
          const ny = (y + (sy + 0.5) / grid) / size
          const [r, g, b, a] = sampleAt(nx, ny)
          pr += r * a
          pg += g * a
          pb += b * a
          pa += a
        }
      }

      const avgA = pa * invSamples
      const p = rowStart + 1 + x * 4
      if (avgA <= 0.002) {
        raw[p] = 0
        raw[p + 1] = 0
        raw[p + 2] = 0
        raw[p + 3] = 0
      } else {
        raw[p] = Math.min(255, Math.round(pr / pa))
        raw[p + 1] = Math.min(255, Math.round(pg / pa))
        raw[p + 2] = Math.min(255, Math.round(pb / pa))
        raw[p + 3] = Math.min(255, Math.round(avgA * 255))
      }
    }
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const idat = zlib.deflateSync(raw, { level: 9 })
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v))
}

function roundedRectDistance(nx, ny, pad, r) {
  const x0 = pad + r
  const x1 = 1 - pad - r
  const y0 = pad + r
  const y1 = 1 - pad - r
  const cx = Math.min(Math.max(nx, x0), x1)
  const cy = Math.min(Math.max(ny, y0), y1)
  return Math.hypot(nx - cx, ny - cy) - r
}

/**
 * MoonBeam (月光) official icon:
 * Obsidian black rounded square tile with a crisp pure-white crescent moon.
 * Transparent outside the rounded corners (no white outer border).
 */
function sampleMoonBeamIconWithInsets(nx, ny, pad, radius) {
  const dist = roundedRectDistance(nx, ny, pad, radius)
  if (dist > 0) {
    return [0, 0, 0, 0]
  }

  // White crescent moon formed by subtracting an offset inner circle
  const scale = (1 - 2 * pad) / 0.92
  const outerMoon = Math.hypot(nx - 0.495, ny - 0.505) <= 0.295 * scale
  const cutout = Math.hypot(nx - (0.495 + 0.123 * scale), ny - (0.505 - 0.083 * scale)) <= 0.246 * scale
  if (outerMoon && !cutout) {
    return [255, 255, 255, 1]
  }

  // Whisper-thin dark slate inner edge so the black icon stays crisp on dark taskbars
  if (dist > -0.016) {
    return [34, 37, 45, 1]
  }

  // Rich obsidian black vertical gradient
  const t = clamp01(ny)
  const r = Math.round(20 - t * 10)
  const g = Math.round(22 - t * 11)
  const b = Math.round(26 - t * 12)
  return [r, g, b, 1]
}

function sampleMoonBeamIcon(nx, ny) {
  return sampleMoonBeamIconWithInsets(nx, ny, 0.04, 0.22)
}

function sampleMacMoonBeamIcon(nx, ny) {
  return sampleMoonBeamIconWithInsets(nx, ny, 0.08, 0.21)
}

/**
 * macOS Menu Bar Template icon: pure black crescent moon on transparent background.
 */
function sampleTrayTemplate(nx, ny) {
  const outerMoon = Math.hypot(nx - 0.49, ny - 0.505) <= 0.36
  const cutout = Math.hypot(nx - 0.64, ny - 0.405) <= 0.30
  if (outerMoon && !cutout) {
    return [0, 0, 0, 1]
  }
  return [0, 0, 0, 0]
}

function createIcoFromPngs(pngEntries) {
  const count = pngEntries.length
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(count, 4)

  let offset = 6 + count * 16
  const dirEntries = []
  for (const { size, buf } of pngEntries) {
    const entry = Buffer.alloc(16)
    entry[0] = size >= 256 ? 0 : size
    entry[1] = size >= 256 ? 0 : size
    entry[2] = 0
    entry[3] = 0
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32LE(buf.length, 8)
    entry.writeUInt32LE(offset, 12)
    dirEntries.push(entry)
    offset += buf.length
  }
  return Buffer.concat([header, ...dirEntries, ...pngEntries.map((e) => e.buf)])
}

const outDir = path.resolve('resources')
fs.mkdirSync(outDir, { recursive: true })
const sizes = [16, 24, 32, 48, 64, 128, 256]
const pngEntries = sizes.map((size) => ({
  size,
  buf: createPng(size, sampleMoonBeamIcon)
}))
fs.writeFileSync(path.join(outDir, 'icon.png'), pngEntries[pngEntries.length - 1].buf)
fs.writeFileSync(path.join(outDir, 'icon.ico'), createIcoFromPngs(pngEntries))

// macOS Menu Bar Template icons (16x16 @1x, 32x32 @2x)
fs.writeFileSync(path.join(outDir, 'trayTemplate.png'), createPng(16, sampleTrayTemplate))
fs.writeFileSync(path.join(outDir, 'trayTemplate@2x.png'), createPng(32, sampleTrayTemplate))

if (process.platform === 'darwin') {
  const iconsetDir = path.join(outDir, 'icon.iconset')
  fs.mkdirSync(iconsetDir, { recursive: true })
  try {
    const macCache = new Map()
    const getMacPng = (size) => {
      if (!macCache.has(size)) {
        macCache.set(size, createPng(size, sampleMacMoonBeamIcon))
      }
      return macCache.get(size)
    }
    const iconsetSpecs = [
      ['icon_16x16.png', 16],
      ['icon_16x16@2x.png', 32],
      ['icon_32x32.png', 32],
      ['icon_32x32@2x.png', 64],
      ['icon_128x128.png', 128],
      ['icon_128x128@2x.png', 256],
      ['icon_256x256.png', 256],
      ['icon_256x256@2x.png', 512],
      ['icon_512x512.png', 512],
      ['icon_512x512@2x.png', 1024]
    ]
    for (const [name, size] of iconsetSpecs) {
      fs.writeFileSync(path.join(iconsetDir, name), getMacPng(size))
    }
    execFileSync('iconutil', ['-c', 'icns', iconsetDir, '-o', path.join(outDir, 'icon.icns')])
  } finally {
    fs.rmSync(iconsetDir, { recursive: true, force: true })
  }
}

console.log('Generated MoonBeam icons (icon.png, icon.ico, trayTemplate*.png, and icon.icns on macOS)')

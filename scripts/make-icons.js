const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const { tabBar } = require('../miniprogram/app.json')

const dir = path.join(__dirname, '..', 'miniprogram', 'assets')
const size = 81
const grid = 24
const radius = 0.9 // 底栏和搜索图标共用 1.8 单位的圆角笔触。
fs.mkdirSync(dir, { recursive: true })

function crc32(buf) {
  let c = ~0
  for (const b of buf) {
    c ^= b
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return ~c >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}

// 同一枚图标的两种状态复用透明度，只切换原生底栏的主题色。
function png(mask, color) {
  const rgb = Buffer.from(color.slice(1), 'hex')
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const alpha = mask[y * size + x]
      if (!alpha) continue
      const offset = y * (size * 4 + 1) + 1 + x * 4
      rgb.copy(raw, offset)
      raw[offset + 3] = alpha
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8
  header[9] = 6
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

// 路径命令接受直线终点，或二次贝塞尔的控制点和终点。
function outline(start, ...commands) {
  const lines = []
  let [x, y] = start
  const lineTo = (endX, endY) => {
    const dx = endX - x
    const dy = endY - y
    lines.push([x, y, dx, dy, dx * dx + dy * dy])
    x = endX
    y = endY
  }
  for (const command of commands) {
    if (command.length === 2) {
      lineTo(...command)
    } else {
      const [cx, cy, endX, endY] = command
      const startX = x
      const startY = y
      for (let step = 1; step <= 8; step++) {
        const t = step / 8
        const s = 1 - t
        lineTo(s * s * startX + 2 * s * t * cx + t * t * endX,
          s * s * startY + 2 * s * t * cy + t * t * endY)
      }
    }
  }
  // 用采样点到线段（含两个端点）的距离画出圆头和圆角。
  return (px, py) => lines.some(([ax, ay, dx, dy, lengthSquared]) => {
    const offsetX = px - ax
    const offsetY = py - ay
    const t = Math.max(0, Math.min(1, (offsetX * dx + offsetY * dy) / lengthSquared))
    return (offsetX - t * dx) ** 2 + (offsetY - t * dy) ** 2 <= radius ** 2
  })
}

function ring(cx, cy, r) {
  return (x, y) => Math.abs(Math.hypot(x - cx, y - cy) - r) <= radius
}

// 每个像素做 4×4 次采样，斜线和小圆弧缩到导航尺寸时仍然平滑。
function rasterize(strokes) {
  const samples = 4
  const mask = Buffer.alloc(size * size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let hits = 0
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const px = (x + (sx + 0.5) / samples) * grid / size
          const py = (y + (sy + 0.5) / samples) * grid / size
          if (strokes.some((stroke) => stroke(px, py))) hits++
        }
      }
      mask[y * size + x] = Math.round(255 * hits / (samples * samples))
    }
  }
  return mask
}

// 手边用一只装有卡片的口袋，与长期笔记的纸页区分。
const icons = {
  pocket: [
    outline([4, 9], [20, 9], [20, 15.5], [20, 18, 12, 21], [4, 18, 4, 15.5], [4, 9]),
    outline([6, 9], [6, 5], [16.8, 3], [18, 9]),
    outline([9.5, 13], [12, 15], [14.5, 13])
  ],
  note: [
    outline([7.5, 3.5], [16.5, 3.5], [19, 3.5, 19, 6], [19, 18], [19, 20.5, 16.5, 20.5],
      [7.5, 20.5], [5, 20.5, 5, 18], [5, 6], [5, 3.5, 7.5, 3.5]),
    outline([9, 8.5], [15, 8.5]),
    outline([9, 12], [15, 12]),
    outline([9, 15.5], [12.5, 15.5])
  ],
  // 中间记账入口使用圆形钱币与人民币符号。
  ledger: [
    ring(12, 12, 9.4),
    outline([8.5, 7.2], [12, 11.4], [15.5, 7.2]),
    outline([8.4, 11.4], [15.6, 11.4]),
    outline([8.4, 14.5], [15.6, 14.5]),
    outline([12, 11.4], [12, 17.4])
  ],
  folder: [
    outline([5.5, 5], [9, 5], [9.9, 5, 10.5, 5.7], [12, 7.5], [18.5, 7.5],
      [21, 7.5, 21, 10], [21, 16.5], [21, 19, 18.5, 19], [5.5, 19], [3, 19, 3, 16.5],
      [3, 7.5], [3, 5, 5.5, 5])
  ],
  search: [
    ring(10.5, 10.5, 6.1),
    outline([14.9, 14.9], [19.9, 19.9])
  ],
  user: [
    ring(12, 7.5, 3.6),
    outline([4.5, 20], [4.5, 18.7], [4.5, 14.1, 9.5, 14.1], [14.5, 14.1],
      [19.5, 14.1, 19.5, 18.7], [19.5, 20])
  ]
}

Object.entries(icons).forEach(([name, strokes]) => {
  // 提供名称时只重新生成这一枚，保留其它本地资源。
  if (process.argv[2] && process.argv[2] !== name) return
  const mask = rasterize(strokes)
  fs.writeFileSync(path.join(dir, `${name}.png`), png(mask, tabBar.color))
  fs.writeFileSync(path.join(dir, `${name}-on.png`), png(mask, tabBar.selectedColor))
})

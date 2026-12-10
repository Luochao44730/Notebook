const fs = require('fs')
const path = require('path')
const zlib = require('zlib')

const dir = path.join(__dirname, '..', 'miniprogram', 'assets')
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

function png(draw) {
  const size = 81
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0
    for (let x = 0; x < size; x++) {
      const color = draw(x, y) || [0, 0, 0, 0]
      const offset = y * (size * 4 + 1) + 1 + x * 4
      raw[offset] = color[0]
      raw[offset + 1] = color[1]
      raw[offset + 2] = color[2]
      raw[offset + 3] = color[3]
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

function dist(x, y, cx, cy) {
  return Math.hypot(x - cx, y - cy)
}

function roundRect(x, y, left, top, right, bottom, radius) {
  const cx = Math.min(Math.max(x, left + radius), right - radius)
  const cy = Math.min(Math.max(y, top + radius), bottom - radius)
  return dist(x, y, cx, cy) <= radius
}

const muted = [101, 102, 91, 255]
const red = [153, 62, 48, 255]

function book(color) {
  return (x, y) => {
    const cover = roundRect(x, y, 22, 16, 60, 66, 6)
    const hole = roundRect(x, y, 26, 20, 56, 62, 4)
    const spine = x >= 30 && x <= 33 && y >= 20 && y <= 62
    const line = y % 12 === 0 && y > 24 && y < 58 && x > 38 && x < 52
    return spine || line || (cover && !hole) ? color : null
  }
}

function folder(color) {
  return (x, y) => (roundRect(x, y, 18, 22, 40, 36, 5) || roundRect(x, y, 16, 30, 66, 64, 6) ? color : null)
}

function search(color) {
  return (x, y) => {
    const ring = Math.abs(dist(x, y, 34, 34) - 14) <= 2.2
    const handle = x > 44 && y > 44 && Math.abs((y - 44) - (x - 44)) <= 2.4 && dist(x, y, 34, 34) > 14
    return ring || handle ? color : null
  }
}

function user(color) {
  return (x, y) => (dist(x, y, 40, 28) <= 10 || (roundRect(x, y, 22, 44, 58, 68, 14) && y >= 46) ? color : null)
}

const icons = {
  'note.png': book(muted),
  'note-on.png': book(red),
  'folder.png': folder(muted),
  'folder-on.png': folder(red),
  'search.png': search(muted),
  'search-on.png': search(red),
  'user.png': user(muted),
  'user-on.png': user(red)
}

Object.entries(icons).forEach(([name, draw]) => {
  fs.writeFileSync(path.join(dir, name), png(draw))
})

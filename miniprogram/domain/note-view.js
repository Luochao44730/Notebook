// 保留原文字大小写，查询中的符号按普通文本匹配。
function highlight(value, query) {
  const text = String(value || '')
  const term = String(query || '').trim()
  if (!text) return []
  if (!term) return [{ text, hit: false }]
  const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
  const parts = []
  let end = 0
  let match
  while ((match = pattern.exec(text))) {
    if (match.index > end) parts.push({ text: text.slice(end, match.index), hit: false })
    parts.push({ text: match[0], hit: true })
    end = pattern.lastIndex
  }
  if (end < text.length) parts.push({ text: text.slice(end), hit: false })
  return parts
}

// 使用设备的日历日期，避免跨午夜或夏令时按小时判断「昨天」。
function formatStamp(time, current) {
  const date = new Date(Number(time))
  if (!time || Number.isNaN(date.getTime())) return ''
  const today = new Date(current)
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  if (day === new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) return '今天'
  if (day === new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).getTime()) return '昨天'
  return `${date.getMonth() + 1}月${date.getDate()}日`
}

// 接口决定顺序、归属和摘要；展示转换保留版本号供恢复和彻底删除使用。
function presentNote(note, query = '', now = Date.now()) {
  const stamp = formatStamp(note.deletedAt || note.updatedAt, now)
  const meta = [stamp, note.folderName, note.tag && `#${note.tag}`].filter(Boolean).join(' · ')
  return {
    ...note,
    titleParts: highlight(note.title, query),
    excerptParts: highlight(note.excerpt, query),
    meta
  }
}

module.exports = { presentNote }

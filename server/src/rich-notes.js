// 服务器只保存可验证的插入型 Delta，不接收 HTML、外链或本机文件地址。
const { fail } = require('./common')

const imageIdPattern = /^i[a-z0-9]{10,31}$/
const maxImages = 9

function normalizeRich(delta) {
  if (delta == null) return null
  if (!Array.isArray(delta.ops) || !delta.ops.length || delta.ops.length > 4096) fail(400, '图文正文格式不正确')
  let images = 0
  let chars = 0
  const ops = delta.ops.map(op => {
    if (!op || typeof op !== 'object') fail(400, '图文段落格式不正确')
    if (typeof op.insert === 'string') {
      chars += op.insert.length
      if (chars > 20001) fail(400, '正文最多 20,000 字')
      if (!op.attributes) return { insert: op.insert }
      if (typeof op.attributes !== 'object' || Array.isArray(op.attributes)) fail(400, '图文样式格式不正确')
      const { bold, italic, list } = op.attributes
      // 工具栏增加斜体，仍只接受固定的格式和值。
      if (Object.keys(op.attributes).some(key => !['bold', 'italic', 'list'].includes(key)) ||
        (bold !== undefined && bold !== true) || (italic !== undefined && italic !== true) ||
        (list !== undefined && !['bullet', 'ordered'].includes(list))) {
        fail(400, '仅支持加粗、斜体和普通列表')
      }
      const attributes = { ...(bold ? { bold } : {}), ...(italic ? { italic } : {}), ...(list ? { list } : {}) }
      return Object.keys(attributes).length ? { insert: op.insert, attributes } : { insert: op.insert }
    }
    if (!op.insert || typeof op.insert.image !== 'string' || !imageIdPattern.test(op.insert.image) ||
      ++images > maxImages) fail(400, '图片引用无效，每篇最多 9 张')
    return { insert: { image: op.insert.image } }
  })
  return { ops }
}

function plainText(delta) {
  return delta.ops.map(op => typeof op.insert === 'string' ? op.insert : '\n').join('').trim()
}

function imageIds(delta) {
  return [...new Set((delta?.ops || []).map(op => op.insert?.image).filter(Boolean))]
}

// 公开列表仍只返回纯文本摘要；图片引用在笔记写入的同一事务内确认归属。
async function checkImages(db, accountId, delta) {
  const ids = imageIds(delta)
  if (!ids.length) return ids
  const [images] = await db.execute(
    `SELECT id FROM note_images WHERE account_id = ? AND id IN (${ids.map(() => '?').join(', ')})`,
    [accountId, ...ids]
  )
  if (images.length !== ids.length) fail(422, '还有图片未上传或无权访问，请重试')
  return ids
}

async function replaceImageRefs(db, noteId, ids, now) {
  // 移除图片先留下草稿恢复窗口，回收站保留关联，彻底删除时由外键解除关联。
  await db.execute(
    'UPDATE note_images i JOIN note_image_refs r ON r.image_id = i.id SET i.touched_at = ? WHERE r.note_id = ?',
    [now, noteId]
  )
  await db.execute('DELETE FROM note_image_refs WHERE note_id = ?', [noteId])
  if (ids.length) {
    await db.execute(`INSERT INTO note_image_refs (note_id, image_id) VALUES ${ids.map(() => '(?, ?)').join(', ')}`,
      ids.flatMap(image => [noteId, image]))
  }
}

module.exports = { imageIdPattern, normalizeRich, plainText, imageIds, checkImages, replaceImageRefs }

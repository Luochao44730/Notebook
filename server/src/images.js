// 图片和归属都在数据库，文件目录只用来迁移旧版已有图片。
const { randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const { join } = require('node:path')
const { fail, json } = require('./common')
const { imageIdPattern } = require('./rich-notes')

const imageLimit = 20 * 1024 * 1024
const partSize = 1024 * 1024
const retention = 30 * 24 * 60 * 60 * 1000
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

function imageType(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return ''
  if (bytes.subarray(0, 8).equals(PNG) && bytes.toString('ascii', 12, 16) === 'IHDR') return 'image/png'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'image/gif'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  return ''
}

function diskImages(root) {
  const file = key => {
    if (!/^[a-f0-9-]{36}$/.test(key)) throw new Error('Invalid image key')
    return join(root, key)
  }
  return {
    get(key) { return fs.readFile(file(key)) },
    remove(key) { return fs.rm(file(key), { force: true }) }
  }
}

function createImages({ storage, pool, transaction, now }) {
  async function owned(db, accountId, id) {
    if (!imageIdPattern.test(id)) fail(404, '没有找到图片')
    const [[row]] = await db.execute(
      'SELECT id, file_key, mime, size FROM note_images WHERE id = ? AND account_id = ?', [id, accountId]
    )
    return row
  }

  // 账号事务锁覆盖元数据与所有分块；任何一块失败都会回滚。
  async function writeParts(db, id, bytes) {
    for (let offset = 0, index = 0; offset < bytes.length; offset += partSize, index++) {
      await db.execute('INSERT INTO note_image_parts (image_id, part_no, payload) VALUES (?, ?, ?)',
        [id, index, bytes.subarray(offset, offset + partSize)])
    }
  }

  async function bytesFor(db, row) {
    const [parts] = await db.execute('SELECT part_no, payload FROM note_image_parts WHERE image_id = ? ORDER BY part_no', [row.id])
    if (parts.length) {
      const bytes = Buffer.concat(parts.map(part => part.payload))
      if (bytes.length !== Number(row.size) || parts.some((part, index) => Number(part.part_no) !== index)) {
        fail(500, '图片数据暂不可用')
      }
      return bytes
    }
    // 上一版没有分块。首次鉴权读取时迁入数据库，旧文件保留为迁移来源。
    if (!storage) fail(404, '图片数据暂不可用')
    try {
      const bytes = await storage.get(row.file_key)
      if (bytes.length !== Number(row.size) || imageType(bytes) !== row.mime) fail(500, '旧图片数据暂不可用')
      await writeParts(db, row.id, bytes)
      return bytes
    } catch (error) {
      if (error.code === 'ENOENT') fail(404, '图片数据暂不可用')
      throw error
    }
  }

  async function upload(db, accountId, id, bytes) {
    if (Buffer.isBuffer(bytes) && bytes.length > imageLimit) fail(413, '图片不能超过 20 MB')
    const mime = imageType(bytes)
    if (!mime) fail(400, '请选择 JPG、PNG、GIF 或 WebP 图片')
    const current = await owned(db, accountId, id)
    if (current) {
      // 请求重播不能改变其他已保存笔记正在使用的图片。
      if (Number(current.size) !== bytes.length || !(await bytesFor(db, current)).equals(bytes)) fail(409, '图片编号已存在')
      await db.execute('UPDATE note_images SET touched_at = ? WHERE id = ? AND account_id = ?', [now(), id, accountId])
      return json(200, { id })
    }
    const key = randomUUID()
    try {
      await db.execute(
        'INSERT INTO note_images (id, account_id, file_key, mime, size, touched_at) VALUES (?, ?, ?, ?, ?, ?)',
        [id, accountId, key, mime, bytes.length, now()]
      )
      await writeParts(db, id, bytes)
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') fail(409, '图片编号已存在')
      throw error
    }
    return json(200, { id })
  }

  async function download(db, accountId, id) {
    const row = await owned(db, accountId, id)
    if (!row) fail(404, '没有找到图片')
    return { status: 200, mime: row.mime, bytes: await bytesFor(db, row) }
  }

  // 已解除引用或上传后始终未保存的文件定期回收，锁账号避免与当前笔记保存竞争。
  async function purgeUnused() {
    const cutoff = now() - retention
    const eligible = 'touched_at <= ? AND NOT EXISTS (SELECT 1 FROM note_image_refs WHERE image_id = note_images.id)'
    const [rows] = await pool.execute(`SELECT id, account_id FROM note_images WHERE ${eligible} ORDER BY touched_at LIMIT 100`, [cutoff])
    for (const { id, account_id } of rows) {
      await transaction(async db => {
        const [[current]] = await db.execute(
          `SELECT file_key FROM note_images WHERE id = ? AND account_id = ? AND ${eligible} FOR UPDATE`, [id, account_id, cutoff]
        )
        if (!current) return
        if (storage) await storage.remove(current.file_key)
        await db.execute('DELETE FROM note_images WHERE id = ? AND account_id = ?', [id, account_id])
      }, account_id)
    }
  }

  return { upload, download, purgeUnused }
}

module.exports = { createImages, diskImages, imageLimit }

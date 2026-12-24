// API 路由、登录会话、文件夹和账号设置。
const crypto = require('node:crypto')
const { HttpError, fail, json, transactions, text, folderMissing } = require('./common')
const { createNotes, INBOX } = require('./notes')
const { createSessions, publicAccountId } = require('./sessions')
const accountData = require('./account-data')
const { createImages } = require('./images')

function createApp(options) {
  const pool = options.pool
  const exchange = options.exchange
  const now = options.now || (() => Date.now())
  const id = options.id || ((prefix) => `${prefix}${crypto.randomBytes(12).toString('hex')}`)
  const transaction = transactions(pool)
  const notes = createNotes({ pool, transaction, now, id })
  const sessions = createSessions({ pool, transaction, exchange, now })
  const images = createImages({ storage: options.imageStorage, pool, transaction, now })

  async function handle(request) {
    try {
      const method = request.method
      const url = new URL(request.path || '/', 'http://local')
      const path = url.pathname
      const body = request.body ?? {}
      if (typeof body !== 'object' || Array.isArray(body)) fail(400, '请求格式不正确')
      if (method === 'POST' && path === '/api/guest') return await sessions.guest()
      if (method === 'POST' && path === '/api/login') return await sessions.login(body)
      return await sessions.withSession(request.headers, (db, account) => handleAuthenticated(db, account, method, url, body))
    } catch (error) {
      // 不把数据库 SQL、业务正文或微信调用细节放入响应。
      if (error instanceof HttpError) return json(error.status, { message: error.message })
      return json(500, { message: '请求失败' })
    }
  }

  // 所有受保护的业务处理共用一个已复核会话的事务，认领不能在途中切换归属。
  async function handleAuthenticated(db, account, method, url, body) {
    const accountId = account.id
    const path = url.pathname
    if (method === 'GET' && path === '/api/session') return json(200, { accountId: publicAccountId(account), kind: account.kind })
    if (method === 'POST' && path === '/api/logout') return sessions.logout(db, account)
    const imagePath = path.match(/^\/api\/note-images\/(i[a-z0-9]{10,31})$/)
    if (imagePath && method === 'POST') return images.upload(db, accountId, imagePath[1], body.bytes)
    if (imagePath && method === 'GET') return images.download(db, accountId, imagePath[1])
    const dataPath = path.match(/^\/api\/account-data\/(ledger|pocket|favorites)$/)
    if (dataPath && (method === 'GET' || method === 'POST')) {
      // 账本和笔记都支持联网游客；手边仍遵循原来的微信登录同步规则。
      if (account.kind !== 'wechat' && dataPath[1] !== 'ledger') fail(403, '微信登录后才可同步')
      return method === 'GET' ? accountData.read(db, accountId, dataPath[1]) : accountData.write(db, accountId, dataPath[1], body)
    }
    if (method === 'GET' && path === '/api/notes') return notes.list(db, accountId, url.searchParams)
    if (method === 'POST' && path === '/api/notes') return notes.create(db, accountId, body)
    if (method === 'POST' && path === '/api/notes/inbox-move') return notes.moveFromInbox(db, accountId, body)
    const notePath = path.match(/^\/api\/notes\/([^/]+)(?:\/(restore|permanent))?$/)
    if (notePath) {
      const [, noteId, action] = notePath
      if (!action && method === 'GET') return notes.get(db, accountId, noteId)
      if (!action && method === 'PUT') return notes.update(db, accountId, noteId, body)
      if (!action && method === 'PATCH') return notes.patch(db, accountId, noteId, body)
      if (!action && method === 'DELETE') return notes.recycle(db, accountId, noteId, body, 'delete')
      if (action === 'restore' && method === 'POST') return notes.recycle(db, accountId, noteId, body, action)
      if (action === 'permanent' && method === 'DELETE') return notes.recycle(db, accountId, noteId, body, action)
    }
    if (method === 'GET' && path === '/api/folders') return listFolders(db, accountId)
    if (method === 'POST' && path === '/api/folders') return saveFolder(db, accountId, body)
    const folderPath = path.match(/^\/api\/folders\/([^/]+)$/)
    if (folderPath && method === 'PUT') return saveFolder(db, accountId, body, folderPath[1])
    if (folderPath && method === 'DELETE') return deleteFolder(db, accountId, folderPath[1])
    if (method === 'GET' && path === '/api/settings') return json(200, await getSettings(db, accountId))
    if (method === 'PUT' && path === '/api/settings') return saveSettings(db, accountId, body)
    return json(404, { message: '没有这个接口' })
  }

  // 唯一键处理同名请求，重命名保留原编号、创建时间及成员。
  async function saveFolder(db, accountId, body, folderId) {
    const name = text(body.name, 64, '文件夹名称')
    if (!name) fail(400, '请输入文件夹名称。')
    if (name === INBOX) fail(400, '这个文件夹名称已存在。')
    try {
      if (folderId) {
        const current = await getFolder(db, accountId, folderId)
        await db.execute('UPDATE folders SET name = ? WHERE id = ? AND account_id = ?', [name, folderId, accountId])
        return json(200, { ok: true, folder: { ...current, name } })
      }
      const folder = { id: id('f'), name, createdAt: now() }
      await db.execute('INSERT INTO folders (id, account_id, name, created_at) VALUES (?, ?, ?, ?)', [folder.id, accountId, name, folder.createdAt])
      return json(200, { ok: true, folder })
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') fail(400, '这个文件夹名称已存在。')
      throw error
    }
  }

  async function deleteFolder(db, accountId, folderId) {
    await getFolder(db, accountId, folderId)
    // 活动与回收站笔记同时迁回收件箱，并使归档前的客户端版本失效。
    await db.execute(
      'UPDATE notes SET folder_id = NULL, version = version + 1, updated_at = ? WHERE account_id = ? AND folder_id = ?',
      [now(), accountId, folderId]
    )
    await db.execute('DELETE FROM folders WHERE id = ? AND account_id = ?', [folderId, accountId])
    return json(200, { ok: true })
  }

  async function getFolder(db, accountId, folderId) {
    const [rows] = await db.execute('SELECT id, name, created_at FROM folders WHERE id = ? AND account_id = ?', [folderId, accountId])
    if (!rows[0]) folderMissing()
    return presentFolder(rows[0])
  }

  async function listFolders(db, accountId) {
    const [folders] = await db.execute('SELECT id, name, created_at FROM folders WHERE account_id = ? ORDER BY created_at, id', [accountId])
    const [counts] = await db.execute(
      'SELECT folder_id, COUNT(*) AS total FROM notes WHERE account_id = ? AND deleted_at = 0 GROUP BY folder_id',
      [accountId]
    )
    const totals = new Map(counts.map((row) => [row.folder_id || '', Number(row.total)]))
    return json(200, {
      folders: [
        { id: '', name: INBOX, count: totals.get('') || 0 },
        ...folders.map((folder) => ({ ...presentFolder(folder), count: totals.get(folder.id) || 0 }))
      ]
    })
  }

  async function saveSettings(db, accountId, body) {
    if (body.fontSize !== undefined && !['standard', 'large', 'xlarge'].includes(body.fontSize)) fail(400, '字号不正确')
    if (body.sort !== undefined && !['newest', 'oldest'].includes(body.sort)) fail(400, '排序方式不正确')
    // 在账号锁内合并，防止两个设备分别写字号和排序时相互覆盖。
    const current = await getSettings(db, accountId)
    const fontSize = body.fontSize ?? current.fontSize
    const sort = body.sort ?? current.sort
    await db.execute(
      `INSERT INTO settings (account_id, font_size, sort_order) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE font_size = VALUES(font_size), sort_order = VALUES(sort_order)`,
      [accountId, fontSize, sort]
    )
    return json(200, { fontSize, sort })
  }

  return { handle, purgeExpiredNotes: notes.purgeExpiredNotes, purgeUnusedImages: images.purgeUnused }
}

function presentFolder(row) {
  return { id: row.id, name: row.name, createdAt: Number(row.created_at) }
}

async function getSettings(db, accountId) {
  const [rows] = await db.execute('SELECT font_size, sort_order FROM settings WHERE account_id = ?', [accountId])
  const row = rows[0]
  return { fontSize: row?.font_size || 'standard', sort: row?.sort_order || 'newest' }
}

module.exports = { createApp }

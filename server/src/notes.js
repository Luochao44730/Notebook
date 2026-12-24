// 笔记和待办在同一事务读写；版本覆盖全部对笔记的实质修改。
const { fail, json, text, ownedFolder } = require('./common')
const { normalizeRich, plainText, imageIds, checkImages, replaceImageRefs } = require('./rich-notes')

const RETENTION = 30 * 24 * 60 * 60 * 1000
const EXPIRED = 'deleted_at > 0 AND deleted_at <= ?'
const NOTE_COLUMNS = 'n.id, n.title, n.body, n.tag, n.folder_id, n.pinned, n.version, n.created_at, n.updated_at, n.deleted_at'
const FOLDER_JOIN = 'LEFT JOIN folders f ON f.id = n.folder_id AND f.account_id = n.account_id'
const INBOX = '收件箱'

function createNotes({ pool, transaction, now, id }) {
  // 业务方法在已复核会话、已锁账号的事务内执行。
  async function create(db, accountId, body) {
    const requestId = text(body.requestId, 64, '请求编号')
    if (requestId) {
      const [collision] = await db.execute(
        'SELECT 1 FROM note_create_request_conflicts WHERE account_id = ? AND request_id = ? LIMIT 1', [accountId, requestId]
      )
      // 合并前两个来源独立使用过同一编号，不向任一重试返回错误笔记。
      if (collision.length) return json(409, { code: 'REQUEST_ID_CONFLICT', message: '创建编号在账号合并时发生冲突，请重新保存' })
      const [existing] = await db.execute('SELECT id FROM notes WHERE account_id = ? AND request_id = ?', [accountId, requestId])
      if (existing[0]) {
        const note = await read(db, accountId, existing[0].id)
        if (!note) fail(410, '此创建请求对应的笔记已删除')
        // 即使重试携带新内容，也只返回服务端权威版本，由客户端决定是否更新。
        return json(200, { saved: true, note, replayed: true })
      }
      const [removed] = await db.execute('SELECT 1 FROM note_create_requests WHERE account_id = ? AND request_id = ?', [accountId, requestId])
      if (removed.length) fail(410, '此创建请求对应的笔记已删除')
    }
    const content = normalize(body)
    if (!hasContent(content)) return json(200, { saved: false })
    const images = await checkImages(db, accountId, content.richDelta)
    const folderId = await ownedFolder(db, accountId, content.folderId)
    const noteId = id('n')
    const time = now()
    await db.execute(
      `INSERT INTO notes (id, account_id, request_id, title, body, tag, folder_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [noteId, accountId, requestId || null, content.title, content.body, content.tag, folderId || null, time, time]
    )
    await writeTasks(db, noteId, content.tasks)
    if (content.richDelta) await writeRich(db, accountId, noteId, content.richDelta, images)
    return json(200, { saved: true, note: await read(db, accountId, noteId) })
  }

  async function update(db, accountId, noteId, body) {
    const version = noteVersion(body.version)
    const current = await requireNote(db, accountId, noteId, true)
    if (version > current.version || (current.deletedAt && version !== current.version)) return conflict(current)
    if (current.deletedAt) noteMissing()
    const content = normalize(body, current)
    if (!hasContent(content)) {
      if (version !== current.version) return conflict(current)
      return json(200, { saved: false, kept: true, note: current })
    }
    // 只接受等价的旧版本重试；当归属也发生变化时不能把旧输入解析成收件箱。
    if (sameContent(current, content)) return json(200, { saved: true, note: current })
    if (version !== current.version) return conflict(current)
    const richChanged = !sameRich(current.richDelta, content.richDelta)
    const images = richChanged ? await checkImages(db, accountId, content.richDelta) : []
    const folderId = await ownedFolder(db, accountId, content.folderId)
    await db.execute(
      'UPDATE notes SET title = ?, body = ?, tag = ?, folder_id = ?, version = version + 1, updated_at = ? WHERE id = ? AND account_id = ?',
      [content.title, content.body, content.tag, folderId || null, now(), noteId, accountId]
    )
    if (!sameTasks(current.tasks, content.tasks)) {
      await db.execute('DELETE FROM tasks WHERE note_id = ?', [noteId])
      // 未提供任务 ID 的旧客户端仍保留未变更任务的已有编号。
      const tasks = content.tasks.map((task, index) => {
        const previous = current.tasks[index]
        return !task.id && previous?.text === task.text ? { ...task, id: previous.id } : task
      })
      await writeTasks(db, noteId, tasks)
    }
    if (richChanged) await writeRich(db, accountId, noteId, content.richDelta, images)
    return json(200, { saved: true, note: await read(db, accountId, noteId) })
  }

  // 置顶不改变组内更新时间，归档变更则刷新时间。
  async function patch(db, accountId, noteId, body) {
    const version = noteVersion(body.version)
    if (body.pinned !== undefined && typeof body.pinned !== 'boolean') fail(400, '置顶状态格式不正确')
    const current = await requireNote(db, accountId, noteId, true)
    if (version !== current.version) return conflict(current)
    if (current.deletedAt) noteMissing()
    const folderId = body.folderId === undefined ? current.folderId : await ownedFolder(db, accountId, body.folderId)
    const pinned = body.pinned ?? current.pinned
    if (folderId === current.folderId && pinned === current.pinned) return json(200, { ok: true, note: current })
    await db.execute(
      'UPDATE notes SET pinned = ?, folder_id = ?, version = version + 1, updated_at = ? WHERE id = ? AND account_id = ?',
      [Number(pinned), folderId || null, folderId === current.folderId ? current.updatedAt : now(), noteId, accountId]
    )
    return json(200, { ok: true, note: await read(db, accountId, noteId) })
  }

  // 在账号事务内校验整批的归属、来源和版本；任一无效时不移动任何一条。
  async function moveFromInbox(db, accountId, body) {
    if (!Array.isArray(body.notes) || !body.notes.length || body.notes.length > 50) fail(400, '每次请选择 1–50 条笔记')
    const versions = new Map()
    for (const note of body.notes) {
      if (!note || typeof note !== 'object') fail(400, '笔记格式不正确')
      const id = text(note.id, 32, '笔记编号')
      if (!id || versions.has(id)) fail(400, '笔记编号为空或重复')
      versions.set(id, noteVersion(note.version))
    }
    const folderId = await ownedFolder(db, accountId, body.folderId)
    if (!folderId) fail(400, '请选择目标文件夹')
    const ids = [...versions.keys()]
    const slots = ids.map(() => '?').join(', ')
    const where = `WHERE account_id = ? AND folder_id IS NULL AND deleted_at = 0 AND id IN (${slots})`
    const [current] = await db.execute(`SELECT id, version FROM notes ${where} FOR UPDATE`, [accountId, ...ids])
    if (current.length !== ids.length || current.some(note => versions.get(note.id) !== Number(note.version))) {
      fail(409, '笔记已修改或不在收件箱，请刷新后重选')
    }
    const [result] = await db.execute(
      `UPDATE notes SET folder_id = ?, updated_at = ?, version = version + 1 ${where}`,
      [folderId, now(), accountId, ...ids]
    )
    if (result.affectedRows !== ids.length) fail(409, '笔记已修改，请刷新后重选')
    return json(200, { moved: ids.length })
  }

  // 软删保留原归属和编辑时间；彻底删除前登记请求编号，防止创建重试使笔记复活。
  async function recycle(db, accountId, noteId, body, action) {
    const version = noteVersion(body.version)
    const current = await requireNote(db, accountId, noteId, true)
    if (version !== current.version) return conflict(current)
    if (action === 'permanent') {
      if (!current.deletedAt) return json(409, { message: '请先将笔记移入最近删除', note: current })
      await deleteRows(db, accountId, 'id = ?', noteId)
      return json(200, { ok: true })
    }
    const restoring = action === 'restore'
    if (Boolean(current.deletedAt) !== restoring) return json(200, { ok: true, note: current })
    await db.execute(
      'UPDATE notes SET deleted_at = ?, version = version + 1 WHERE id = ? AND account_id = ?',
      [restoring ? 0 : now(), noteId, accountId]
    )
    return json(200, { ok: true, note: await read(db, accountId, noteId) })
  }

  async function get(db, accountId, noteId) {
    return json(200, { note: await requireNote(db, accountId, noteId) })
  }

  // 使用同一数据库快照提取笔记及其待办，随后做与小程序一致的连续文本匹配。
  async function list(db, accountId, query) {
    const deleted = query.get('deleted') === 'true'
    const folderId = query.get('folderId')
    const tag = query.get('tag')
    const term = (query.get('query') || '').trim().toLowerCase()
    const conditions = ['n.account_id = ?']
    const values = [accountId]
    if (deleted) {
      const cutoff = now() - RETENTION
      const [expired] = await db.execute(`SELECT 1 FROM notes WHERE account_id = ? AND ${EXPIRED} LIMIT 1`, [accountId, cutoff])
      if (expired.length) await deleteRows(db, accountId, EXPIRED, cutoff)
      conditions.push('n.deleted_at > 0 AND n.deleted_at > ?')
      values.push(cutoff)
    } else {
      conditions.push('n.deleted_at = 0')
    }
    if (folderId !== null) {
      if (folderId) {
        conditions.push('BINARY n.folder_id = ?')
        values.push(folderId)
      } else {
        conditions.push('n.folder_id IS NULL')
      }
    }
    if (tag) {
      conditions.push('BINARY n.tag = ?')
      values.push(tag)
    }
    const where = `WHERE ${conditions.join(' AND ')}`
    // 列表只查正文索引和图文标记，不为每一条列表结果读取完整的 Delta。
    const [rows] = await db.execute(
      `SELECT ${NOTE_COLUMNS}, n.rich_delta IS NOT NULL AS has_rich_body, f.name AS folder_name, s.sort_order FROM notes n ${FOLDER_JOIN}
       LEFT JOIN settings s ON s.account_id = n.account_id ${where}`, values
    )
    if (!rows.length) return json(200, { notes: [] })
    const [tasks] = await db.execute(
      `SELECT t.note_id, t.text FROM tasks t JOIN notes n ON n.id = t.note_id ${where} ORDER BY t.note_id, t.sort_order, t.id`, values
    )
    const taskText = new Map()
    for (const task of tasks) {
      if (!taskText.has(task.note_id)) taskText.set(task.note_id, [])
      taskText.get(task.note_id).push(task.text)
    }
    const sort = query.get('sort')
    const oldest = (sort === 'oldest' || sort === 'newest' ? sort : rows[0].sort_order) === 'oldest'
    const notes = rows
      .map((row) => {
        const candidates = [row.body, ...(taskText.get(row.id) || [])].filter(Boolean)
        const matches = (value) => value.toLowerCase().includes(term)
        const matched = term && candidates.find(matches)
        if (term && !matched && !matches(row.title) && !matches(row.tag)) return null
        const note = toNote(row, [])
        return {
          id: note.id,
          title: note.title || '无标题笔记',
          excerpt: matched || candidates[0] || (row.has_rich_body ? '图文笔记' : '暂无正文'),
          folderName: note.folderName,
          tag: note.tag,
          pinned: note.pinned,
          version: note.version,
          updatedAt: note.updatedAt,
          deletedAt: note.deletedAt,
          folderId: note.folderId
        }
      })
      .filter(Boolean)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) ||
        (oldest ? a.updatedAt - b.updatedAt : b.updatedAt - a.updatedAt) || a.id.localeCompare(b.id))
    return json(200, { notes })
  }

  // 达到保留期就不可再读写；定时任务和最近删除列表都会补做物理清理。
  async function read(db, accountId, noteId, forUpdate = false) {
    const [rows] = await db.execute(
      `SELECT ${NOTE_COLUMNS}, n.rich_delta, f.name AS folder_name FROM notes n ${FOLDER_JOIN}
       WHERE n.id = ? AND n.account_id = ? AND (n.deleted_at = 0 OR n.deleted_at > ?)${forUpdate ? ' FOR UPDATE' : ''}`,
      [noteId, accountId, now() - RETENTION]
    )
    if (!rows[0]) return null
    const [tasks] = await db.execute('SELECT id, text, done FROM tasks WHERE note_id = ? ORDER BY sort_order, id', [rows[0].id])
    return toNote(rows[0], tasks.map((task) => ({ id: task.id, text: task.text, done: Boolean(task.done) })))
  }

  async function requireNote(db, accountId, noteId, forUpdate) {
    const note = await read(db, accountId, noteId, forUpdate)
    if (!note) noteMissing()
    return note
  }

  async function purgeExpiredNotes() {
    const cutoff = now() - RETENTION
    const [accounts] = await pool.execute(`SELECT DISTINCT account_id FROM notes WHERE ${EXPIRED}`, [cutoff])
    for (const row of accounts) {
      await transaction((db) => deleteRows(db, row.account_id, EXPIRED, cutoff), row.account_id)
    }
  }

  // predicate 只由彻底删除和过期清理两条固定 SQL 分支提供。
  async function deleteRows(db, accountId, predicate, value) {
    const args = [accountId, value]
    await db.execute(
      `INSERT INTO note_create_requests (account_id, request_id)
       SELECT account_id, request_id FROM notes WHERE account_id = ? AND ${predicate} AND request_id IS NOT NULL
       ON DUPLICATE KEY UPDATE request_id = VALUES(request_id)`, args
    )
    await db.execute(`DELETE FROM notes WHERE account_id = ? AND ${predicate}`, args)
  }

  async function writeTasks(db, noteId, tasks) {
    // 批量落库，限制单条预处理语句的参数数量；冲突时整个事务回滚。
    const step = 250
    try {
      for (let start = 0; start < tasks.length; start += step) {
        const batch = tasks.slice(start, start + step)
        const values = batch.flatMap((task, index) => [task.id || id('t'), noteId, task.text, Number(task.done), start + index])
        await db.execute(`INSERT INTO tasks (id, note_id, text, done, sort_order) VALUES ${batch.map(() => '(?, ?, ?, ?, ?)').join(', ')}`, values)
      }
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') fail(400, '待办编号冲突')
      throw error
    }
  }

  // 图片归属校验、引用替换和正文版本提交全部由同一个笔记事务确认。
  async function writeRich(db, accountId, noteId, delta, images) {
    await db.execute('UPDATE notes SET rich_delta = ? WHERE id = ? AND account_id = ?',
      [delta ? JSON.stringify(delta) : null, noteId, accountId])
    await replaceImageRefs(db, noteId, images, now())
  }

  return { create, update, patch, recycle, get, list, purgeExpiredNotes, moveFromInbox }
}

function normalize(input, previous) {
  const tasks = input.tasks ?? []
  if (!Array.isArray(tasks)) fail(400, '待办格式不正确')
  // 老客户端可改标题或标签；不能用纯文本请求意外覆盖已经附图的正文。
  const richDelta = input.richDelta === undefined ? previous?.richDelta : normalizeRich(input.richDelta)
  const submittedBody = text(input.body, 65535, '正文')
  if (input.richDelta === undefined && richDelta && submittedBody !== previous.body) fail(422, '请更新小程序后编辑图文正文')
  const body = richDelta ? plainText(richDelta) : submittedBody
  if (Buffer.byteLength(body) > 65535) fail(400, '正文过长')
  const tag = text(input.tag, 64, '标签').replace(/^#+/, '').trim()
  return {
    title: text(input.title, 200, '标题'),
    body,
    richDelta,
    tag: text(tag, 32, '标签'),
    folderId: text(input.folderId, 32, '文件夹'),
    tasks: tasks.map((task) => {
      if (!task || typeof task !== 'object' || Array.isArray(task)) fail(400, '待办格式不正确')
      return { id: text(task.id, 32, '待办编号'), text: text(task.text, 500, '待办文本', false), done: Boolean(task.done) }
    }).filter((task) => task.text.trim())
  }
}

function toNote(row, tasks) {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    ...(row.rich_delta ? { richDelta: typeof row.rich_delta === 'string' ? JSON.parse(row.rich_delta) : row.rich_delta } : {}),
    tasks,
    tag: row.tag,
    folderId: row.folder_id || '',
    folderName: row.folder_name || INBOX,
    pinned: Boolean(row.pinned),
    version: Number(row.version),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    deletedAt: Number(row.deleted_at)
  }
}

function sameTasks(previous, submitted) {
  return previous.length === submitted.length && previous.every((task, index) => {
    const next = submitted[index]
    return (!next.id || task.id === next.id) && task.text === next.text && task.done === next.done
  })
}

function sameContent(note, content) {
  return note.title === content.title && note.body === content.body && note.tag === content.tag &&
    note.folderId === content.folderId && sameTasks(note.tasks, content.tasks) && sameRich(note.richDelta, content.richDelta)
}

const sameRich = (left, right) => JSON.stringify(left || null) === JSON.stringify(right || null)

function hasContent(note) {
  return Boolean(note.title || note.body || note.tasks.length || imageIds(note.richDelta).length)
}

function noteVersion(value) {
  const version = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  if (!Number.isInteger(version) || version < 1 || version > 4294967295) fail(400, '请提供有效的笔记版本')
  return version
}

function noteMissing() {
  fail(404, '没有找到这条笔记')
}

function conflict(note) {
  return json(409, { message: '笔记已在其他设备更新', note })
}

module.exports = { createNotes, INBOX }

const { claimLedger } = require('./account-data')

// 调用方已锁定源、目标账号；整个认领事务内保留笔记、待办及回收站关系。
async function mergeGuest(db, source, target) {
  const [folders] = await db.execute(
    `SELECT src.id, src.name, occupied.id AS occupied_id FROM folders src
     LEFT JOIN folders occupied ON occupied.account_id = ? AND occupied.name = src.name
     WHERE src.account_id = ? ORDER BY occupied.id IS NOT NULL, src.created_at, src.id`,
    [target, source]
  )
  // 先移动不撞名的文件夹，后续重命名不会抢占这些原名。
  for (const folder of folders) {
    const name = folder.occupied_id == null ? folder.name : await guestFolderName(db, target, folder.name)
    await db.execute('UPDATE folders SET account_id = ?, name = ? WHERE id = ? AND account_id = ?', [target, name, folder.id, source])
  }
  await mergeCreateRequests(db, source, target)
  // 笔记和文件夹 ID 保持不变。待办通过笔记 ID 关联，无须复制。
  await db.execute('UPDATE notes SET account_id = ? WHERE account_id = ?', [target, source])
  // 图片文件键不会随认领改变，只转移已验证的元数据归属。
  await db.execute('UPDATE note_images SET account_id = ? WHERE account_id = ?', [target, source])
  await claimLedger(db, source, target)
  await db.execute('DELETE FROM settings WHERE account_id = ?', [source])
}

async function guestFolderName(db, target, original) {
  // 列长度限制计算 Unicode 字符，避免截断代理对；比较使用与唯一键一致的数据库规则。
  const chars = Array.from(original)
  for (let ordinal = 1; ; ordinal += 1) {
    const suffix = ordinal === 1 ? '（游客）' : `（游客${ordinal}）`
    const name = `${chars.slice(0, 64 - suffix.length).join('')}${suffix}`
    const [existing] = await db.execute('SELECT 1 FROM folders WHERE account_id = ? AND name = ?', [target, name])
    if (!existing.length) return name
  }
}

// 目标可能持有活笔记、删除标记或既有撞号记录，三种都必须隔离。
const TARGET_REQUEST = `(
  EXISTS (SELECT 1 FROM notes n WHERE n.account_id = ? AND n.request_id = src.request_id)
  OR EXISTS (SELECT 1 FROM note_create_requests r WHERE r.account_id = ? AND r.request_id = src.request_id)
  OR EXISTS (SELECT 1 FROM note_create_request_conflicts c WHERE c.account_id = ? AND c.request_id = src.request_id)
)`

async function mergeCreateRequests(db, source, target) {
  const [collisions] = await db.execute(
    `SELECT src.request_id, src.note_id
     FROM (
       SELECT request_id, id AS note_id FROM notes WHERE account_id = ? AND request_id IS NOT NULL
       UNION ALL
       SELECT request_id, NULL FROM note_create_requests WHERE account_id = ?
     ) src
     WHERE ${TARGET_REQUEST}`,
    [source, source, target, target, target]
  )
  // 分开查重与登记，避免在插入的子查询里读取同一张冲突表。
  const step = 250
  for (let start = 0; start < collisions.length; start += step) {
    const batch = collisions.slice(start, start + step)
    await db.execute(
      `INSERT INTO note_create_request_conflicts (account_id, request_id, origin_account_id, note_id)
       VALUES ${batch.map(() => '(?, ?, ?, ?)').join(', ')}
       ON DUPLICATE KEY UPDATE note_id = COALESCE(VALUES(note_id), note_id)`,
      batch.flatMap((row) => [target, row.request_id, source, row.note_id])
    )
  }
  // 不改目标侧的记录，不把来源的撞号笔记变成另一条记录的重试结果。
  await db.execute(
    `UPDATE notes n JOIN note_create_request_conflicts c ON c.account_id = ? AND c.origin_account_id = ?
     AND c.request_id = n.request_id SET n.request_id = NULL WHERE n.account_id = ?`,
    [target, source, source]
  )
  await db.execute(
    `DELETE r FROM note_create_requests r JOIN note_create_request_conflicts c ON c.account_id = ?
     AND c.origin_account_id = ? AND c.request_id = r.request_id WHERE r.account_id = ?`,
    [target, source, source]
  )
  await db.execute('UPDATE note_create_requests SET account_id = ? WHERE account_id = ?', [target, source])
}

module.exports = { mergeGuest }

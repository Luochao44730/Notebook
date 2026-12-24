// 同步只访问当前会话账号，复用外层事务和账号锁，不接收客户端提供的归属。
const { fail, json } = require('./common')
const { randomUUID } = require('node:crypto')

const categories = {
  expense: ['餐饮', '交通', '购物', '居家', '娱乐', '医疗', '学习', '其他'],
  income: ['工资', '兼职', '奖金', '理财', '礼金', '其他']
}
const collections = ['ledger', 'pocket', 'favorites']
const safeId = /^[a-zA-Z0-9_-]{1,128}$/
const select = 'SELECT record_id, version, payload FROM account_records WHERE account_id = ? AND collection = ?'

// 只保留定义过的字段，重试时按规范化后的 JSON 判断是否已经写入。
function record(kind, id, value) {
  if (value === null) return null
  if (!value || value.id !== id || Array.isArray(value)) fail(400, '同步记录格式不正确')
  if (kind === 'ledger') {
    const { type, category, date, memo, cents } = value
    if (!Array.isArray(categories[type]) || !categories[type].includes(category) ||
      typeof date !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(date) ||
      typeof memo !== 'string' || memo.length > 1024 ||
      !Number.isSafeInteger(cents) || cents < 1 || cents >= 10000000000) fail(400, '同步账目格式不正确')
    return { id, type, category, date, memo, cents }
  }
  const { text } = value
  if (typeof text !== 'string' || !text.trim() || text.length > 1000) fail(400, '同步卡片内容不正确')
  if (kind === 'favorites') {
    if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 24) fail(400, '常用清单名称不正确')
    return { id, name: value.name, text }
  }
  const { kind: cardKind, checked, archived, revision } = value
  if (!['code', 'park', 'list', 'text'].includes(cardKind) || typeof archived !== 'boolean' ||
    !Array.isArray(checked) || checked.length > 50 || !checked.every(item => typeof item === 'boolean') ||
    !Number.isSafeInteger(revision) || revision < 1) fail(400, '同步卡片格式不正确')
  return { id, kind: cardKind, text, checked, archived, revision }
}

function present(row) {
  return { id: row.record_id, version: Number(row.version), value: row.payload === null ? null : JSON.parse(row.payload) }
}

async function read(db, accountId, kind) {
  if (!collections.includes(kind)) fail(404, '没有这个同步集合')
  const [rows] = await db.execute(`${select} ORDER BY record_id DESC`, [accountId, kind])
  return json(200, { records: rows.map(present) })
}

async function write(db, accountId, kind, body) {
  if (!collections.includes(kind)) fail(404, '没有这个同步集合')
  if (!Array.isArray(body.changes) || !body.changes.length || body.changes.length > 20) fail(400, '每次同步 1–20 条记录')
  const ids = new Set()
  const changes = body.changes.map(change => {
    if (!change || typeof change.id !== 'string' || !safeId.test(change.id) || ids.has(change.id) ||
      !Number.isSafeInteger(change.version) || change.version < 0 || change.version >= Number.MAX_SAFE_INTEGER) {
      fail(400, '同步版本或编号不正确')
    }
    ids.add(change.id)
    return { id: change.id, version: change.version, value: record(kind, change.id, change.value) }
  })

  const records = []
  for (const change of changes) {
    const [rows] = await db.execute(`${select} AND record_id = ?`, [accountId, kind, change.id])
    const current = rows[0] && present(rows[0])
    const version = current ? current.version : 0
    if (current && JSON.stringify(current.value) === JSON.stringify(change.value)) {
      records.push(current)
    } else if (change.version !== version) {
      records.push({ ...current, id: change.id, version, value: current ? current.value : null, conflict: true })
    } else {
      // 删除保留编号和版本，但不保留已删除的内容；旧设备不能意外复活它。
      await db.execute(
        `INSERT INTO account_records (account_id, collection, record_id, version, payload)
         VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE version = VALUES(version), payload = VALUES(payload)`,
        [accountId, kind, change.id, version + 1, change.value === null ? null : JSON.stringify(change.value)]
      )
      records.push({ ...change, version: version + 1 })
    }
  }
  return json(200, { records })
}

// 认领游客时转移账目和删除版本。同编号但不同内容的两笔有效账都保留。
async function claimLedger(db, source, target) {
  const [collisions] = await db.execute(
    `SELECT src.record_id, src.payload, dst.payload AS target_payload
     FROM account_records src JOIN account_records dst
       ON dst.account_id = ? AND dst.collection = src.collection AND dst.record_id = src.record_id
     WHERE src.account_id = ? AND src.collection = 'ledger'`, [target, source]
  )
  for (const row of collisions) {
    if (row.payload !== null && row.payload !== row.target_payload) {
      const id = randomUUID()
      const value = { ...JSON.parse(row.payload), id }
      await db.execute(
        'INSERT INTO account_records (account_id, collection, record_id, version, payload) VALUES (?, ?, ?, 1, ?)',
        [target, 'ledger', id, JSON.stringify(value)]
      )
    }
    await db.execute('DELETE FROM account_records WHERE account_id = ? AND collection = ? AND record_id = ?',
      [source, 'ledger', row.record_id])
  }
  await db.execute("UPDATE account_records SET account_id = ? WHERE account_id = ? AND collection = 'ledger'", [target, source])
}

module.exports = { read, write, claimLedger }

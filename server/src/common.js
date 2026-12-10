// API 的公开错误与数据库事务边界。
class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function fail(status, message) {
  throw new HttpError(status, message)
}

function json(status, body) {
  return { status, body }
}

// 账号行是业务写入的统一加锁入口；读事务固定快照以保持父表和子表一致。
function transactions(pool) {
  async function run(work, accountId, { readCommitted = false } = {}) {
    const connection = await pool.getConnection()
    try {
      if (readCommitted) await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED')
      else if (accountId === undefined) await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
      await connection.beginTransaction()
      if (accountId != null) {
        await connection.execute('SELECT id FROM accounts WHERE id = ? FOR UPDATE', [accountId])
      }
      const result = await work(connection)
      await connection.commit()
      return result
    } catch (error) {
      try {
        await connection.rollback()
      } catch {
        // 连接已不可用，保留原始失败原因且不公开数据库细节。
        connection.destroy()
      }
      throw error
    } finally {
      connection.release()
    }
  }
  return run
}

// 字符长度按数据库列定义校验，避免依赖 SQL 模式决定是否静默截断。
function text(value, limit, field, trim = true) {
  if (value == null) return ''
  if (typeof value !== 'string') fail(400, `${field}格式不正确`)
  const result = trim ? value.trim() : value
  if ([...result].length > limit) fail(400, `${field}过长`)
  return result
}

function folderMissing() {
  fail(404, '没有找到这个文件夹')
}

// 只允许当前账号的文件夹参与归档。空 ID 明确表示收件箱。
async function ownedFolder(db, accountId, value) {
  const folderId = text(value, 32, '文件夹')
  if (!folderId) return ''
  const [rows] = await db.execute('SELECT id FROM folders WHERE id = ? AND account_id = ?', [folderId, accountId])
  if (!rows[0]) folderMissing()
  return rows[0].id
}

module.exports = { HttpError, fail, json, transactions, text, folderMissing, ownedFolder }

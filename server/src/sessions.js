// 游客与微信会话共用授权规则；认领依赖微信换票和当前（或已完成认领的）游客凭证。
const crypto = require('node:crypto')
const { fail, json, text } = require('./common')
const { mergeGuest } = require('./guest-merge')

const SESSION_TTL = 30 * 24 * 60 * 60 * 1000
// 游客没有找回通道，其凭证持久有效，直到明确注销或认领。
const GUEST_EXPIRES_AT = 253402300799999
const TOKEN_FORMAT = /^[0-9a-f]{64}$/

function createSessions({ pool, transaction, exchange, now }) {
  async function guest() {
    return transaction(async (db) => {
      const time = now()
      const publicId = randomId()
      await db.execute('INSERT INTO accounts (public_id, created_at) VALUES (?, ?)', [publicId, time])
      const [[account]] = await db.execute('SELECT id, public_id FROM accounts WHERE public_id = ?', [publicId])
      await ensureSettings(db, account.id)
      return json(200, await issue(db, account, 'guest', time))
    }, null)
  }

  async function login(body) {
    const code = text(body.code, 256, '微信登录码')
    if (!code) fail(400, '请提供微信登录码')
    let guestHash
    // 游客凭证只从这个字段接收，不能借请求头中的账号直接认领。
    if (body.guestToken !== undefined) {
      if (typeof body.guestToken !== 'string' || !TOKEN_FORMAT.test(body.guestToken)) invalidGuest()
      guestHash = digest(body.guestToken)
    }
    const identity = await exchangeIdentity(code)
    if (!guestHash) return wechatLogin(identity.openid)
    const [[source]] = await pool.execute('SELECT account_id FROM sessions WHERE token = ? AND kind = \'guest\'', [guestHash])
    if (!source) invalidGuest()
    return claim(identity.openid, source.account_id, guestHash)
  }

  async function exchangeIdentity(code) {
    let identity
    try {
      identity = await exchange(code)
    } catch (error) {
      if (error?.status === 401) fail(401, '微信登录失败')
      if (error?.status === 429) fail(429, '登录过于频繁，请稍后重试')
      if (error?.status === 503) fail(503, '微信登录暂不可用，请稍后重试')
      throw error
    }
    if (typeof identity?.openid !== 'string' || !identity.openid || identity.openid.length > 64) fail(401, '未识别微信用户')
    return identity
  }

  // 普通登录只关联验证过的微信账号，不会读取、转移或认领任何游客数据。
  async function wechatLogin(openid) {
    return identityTransaction(async (db) => {
      const time = now()
      await db.execute('INSERT INTO accounts (openid, created_at) VALUES (?, ?) ON DUPLICATE KEY UPDATE id = id', [openid, time])
      const account = await findWechat(db, openid)
      if (!account) fail(401, '未识别微信用户')
      await ensureSettings(db, account.id)
      return json(200, await issue(db, account, 'wechat', time))
    }, null)
  }

  async function claim(openid, sourceId, guestHash) {
    return identityTransaction(async (db) => {
      const [[source]] = await db.execute('SELECT id, openid, public_id FROM accounts WHERE id = ?', [sourceId])
      const [[session]] = await db.execute(
        'SELECT id, revoked, expires_at, guest_claimed_by FROM sessions WHERE token = ? AND account_id = ? AND kind = \'guest\' FOR UPDATE',
        [guestHash, sourceId]
      )
      if (!source?.public_id || !session) invalidGuest()
      const claimedGuestId = publicAccountId(source)
      // 认领成功后旧凭证只用于回执；由新换取的 OpenID 精确匹配原目标。
      if (session.guest_claimed_by != null) {
        const [[target]] = await db.execute('SELECT id, openid, public_id FROM accounts WHERE id = ?', [session.guest_claimed_by])
        if (target?.openid !== openid) fail(409, '游客数据已认领至其他微信账号')
        return claimResult(db, target, claimedGuestId)
      }
      if (session.revoked || Number(session.expires_at) <= now() || source.openid != null) invalidGuest()
      let target = await findWechat(db, openid)
      if (!target) {
        try {
          // 原地升级保留公开 ID 及全部业务行；唯一键裁决并发的首次登录。
          await db.execute('UPDATE accounts SET openid = ? WHERE id = ?', [openid, sourceId])
          target = { ...source, openid }
        } catch (error) {
          if (error.code !== 'ER_DUP_ENTRY') throw error
          target = await findWechat(db, openid)
          if (!target) throw error
        }
      }
      if (target.id !== source.id) await mergeGuest(db, source.id, target.id)
      await db.execute(
        `UPDATE sessions SET revoked = 1, guest_claimed_by = IF(id = ?, ?, guest_claimed_by)
         WHERE account_id = ? AND kind = 'guest'`,
        [session.id, target.id, source.id]
      )
      return claimResult(db, target, claimedGuestId)
    }, sourceId)
  }

  async function claimResult(db, account, claimedGuestId) {
    return json(200, { ...await issue(db, account, 'wechat', now()), claimedGuestId })
  }

  async function identityTransaction(work, sourceId) {
    // 在事务外已换过微信码。重试数据库死锁不会重复换票，也不会重做已提交的认领。
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await transaction(work, sourceId, { readCommitted: true })
      } catch (error) {
        if (error.code !== 'ER_LOCK_DEADLOCK' || attempt >= 2) throw error
      }
    }
  }

  // 先定位账号，随后加账号锁，再复核会话。已排队的请求不会绕过并发认领/注销。
  async function withSession(headers, work) {
    const token = bearerToken(headers)
    if (!token) fail(401, '请先登录')
    const [[candidate]] = await pool.execute(
      `SELECT id, account_id FROM sessions WHERE revoked = 0 AND expires_at > ?
       AND ((token = ? AND kind = 'wechat') OR (token = ? AND kind = 'guest'))`,
      [now(), token, digest(token)]
    )
    if (!candidate) fail(401, '请先登录')
    return transaction(async (db) => {
      const [[account]] = await db.execute(
        `SELECT a.id, a.openid, a.public_id, s.id AS session_id, s.kind
         FROM sessions s JOIN accounts a ON a.id = s.account_id
         WHERE s.id = ? AND s.account_id = ? AND s.revoked = 0 AND s.expires_at > ? FOR UPDATE`,
        [candidate.id, candidate.account_id, now()]
      )
      if (!account || (account.kind === 'guest') !== (account.openid == null)) fail(401, '请先登录')
      return work(db, account)
    }, candidate.account_id)
  }

  async function logout(db, account) {
    await db.execute('UPDATE sessions SET revoked = 1 WHERE id = ? AND account_id = ?', [account.session_id, account.id])
    return json(200, { ok: true })
  }

  async function issue(db, account, kind, time) {
    const token = randomId()
    const expiresAt = kind === 'guest' ? GUEST_EXPIRES_AT : time + SESSION_TTL
    // 数据库只保存长效游客令牌的摘要；既有微信会话继续使用原格式。
    const stored = kind === 'guest' ? digest(token) : token
    await db.execute(
      'INSERT INTO sessions (account_id, token, expires_at, kind, created_at) VALUES (?, ?, ?, ?, ?)',
      [account.id, stored, expiresAt, kind, time]
    )
    return { token, expiresAt, accountId: publicAccountId(account), kind }
  }

  return { guest, login, withSession, logout }
}

async function findWechat(db, openid) {
  const [[account]] = await db.execute('SELECT id, openid, public_id FROM accounts WHERE openid = ? FOR UPDATE', [openid])
  // 旧库索引不区分大小写，必须校验微信的精确值，不能误认领。
  if (account && account.openid !== openid) fail(401, '未识别微信用户')
  return account
}

async function ensureSettings(db, accountId) {
  await db.execute('INSERT INTO settings (account_id) VALUES (?) ON DUPLICATE KEY UPDATE account_id = account_id', [accountId])
}

function invalidGuest() {
  fail(400, '游客凭证无效或已注销')
}

function randomId() {
  return crypto.randomBytes(32).toString('hex')
}

function digest(value) {
  return crypto.createHash('sha256').update(value).digest('hex')
}

// 升级后的游客沿用原公开 ID；原有微信账号仍使用上线前的编号算法。
function publicAccountId(account) {
  return account.public_id || digest(`${account.id}:${account.openid}`)
}

function bearerToken(headers) {
  const value = headers?.authorization || headers?.Authorization
  const match = typeof value === 'string' && value.match(/^Bearer ([0-9a-f]{64})$/)
  return match ? match[1] : ''
}

module.exports = { createSessions, publicAccountId }

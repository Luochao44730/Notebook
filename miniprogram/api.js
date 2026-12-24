// 小程序访问自建后端。会话令牌放在请求头，不把 AppSecret 带到客户端。
const config = require('./config')
const KEY = 'luobi.server.session'
const CLAIM_KEY = 'luobi.server.pending-claim'
const HOME = '/pages/notes/notes'
const TABS = ['/pages/pocket/pocket', HOME, '/pages/ledger/ledger', '/pages/organize/organize', '/pages/mine/mine']
let session = null
let routing = false
let starting = null
let signingIn = null
let restoring = null
let allowOfflineCache = true

// 未通过后端校验的缓存会话不向业务页面公开。
function getSession() {
  return session && session.expiresAt > Date.now() ? session : null
}

// 断网重启时仅用于选中已经在本机保存的私有副本，不用于鉴权或发请求。
function cachedWechatAccount(storage) {
  if (!allowOfflineCache) return ''
  try {
    const cached = storage.getStorageSync(KEY)
    return cached && cached.kind === 'wechat' && typeof cached.accountId === 'string' ? cached.accountId : ''
  } catch (_) {
    return ''
  }
}

function currentRoute() {
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
  return pages.length ? `/${pages[pages.length - 1].route}` : ''
}

// 从编辑、目录等内页回到笔记；已经在笔记页时不重复跳转。
function openHome() {
  if (routing || currentRoute() === HOME) return
  routing = true
  const open = wx.switchTab || wx.reLaunch
  open({ url: HOME, complete: () => { routing = false } })
}

// 底栏各页独立；会话失效不影响手边的离线操作。
function goHome() {
  if (TABS.includes(currentRoute())) return
  openHome()
}

function requireSession() {
  const current = getSession()
  if (!current) goHome()
  return current
}

function clearSession() {
  session = null
  allowOfflineCache = false
  forget(KEY)
}

function read(key) {
  try { return wx.getStorageSync(key) || null } catch (_) { return null }
}

function forget(key) {
  try { wx.removeStorageSync(key) } catch (_) { /* 不影响当前运行的会话 */ }
}

function store(key, value) {
  try {
    wx.setStorageSync(key, value)
  } catch (_) {
    throw new Error('无法在本机保存凭证，请释放小程序存储空间后重试。')
  }
}

// 仅在后端确认认领后才对当前账号开放对应的未保存草稿。
const draftOwnersKey = (id) => `luobi.server.draft-owners:${encodeURIComponent(id)}`
function draftAccountIds() {
  const current = getSession()
  if (!current) return []
  const ids = current.kind === 'wechat' ? read(draftOwnersKey(current.accountId)) : null
  return [...new Set([current.accountId, ...(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [])])]
}

function parseSession(result, kind) {
  if (!result.token || !result.accountId || result.kind !== kind || !(result.expiresAt > Date.now())) {
    throw new Error('服务器会话响应不完整，请重试。')
  }
  return { token: result.token, accountId: String(result.accountId), kind, expiresAt: result.expiresAt }
}

async function exchangeLogin() {
  const current = getSession()
  if (current && current.kind === 'wechat') return current
  const code = await new Promise((resolve, reject) => {
    wx.login({ success: ({ code }) => code ? resolve(code) : reject(new Error('未获取到微信登录凭证')), fail: () => reject(new Error('无法发起微信登录')) })
  })
  const pending = read(CLAIM_KEY)
  const guest = pending || (current && current.kind === 'guest' ? current : null)
  const data = { code }
  if (guest) {
    // 请求未确认时保留同一个游客凭证；重启后也可以向同一微信账号重试。
    store(CLAIM_KEY, { token: guest.token, accountId: guest.accountId })
    data.guestToken = guest.token
  }
  // 换票失败不代表当前游客会话无效，不能清除它或跳离当前页面。
  const result = await request({ path: '/api/login', method: 'POST', data, token: '', redirectOnUnauthorized: false })
  const next = parseSession(result, 'wechat')
  if (guest) {
    if (String(result.claimedGuestId) !== guest.accountId) throw new Error('服务器尚未确认认领，请重试。')
    if (next.accountId !== guest.accountId) {
      const key = draftOwnersKey(next.accountId)
      const existing = read(key)
      store(key, [...new Set([...(Array.isArray(existing) ? existing : []), guest.accountId])])
    }
  }
  store(KEY, next)
  session = next
  allowOfflineCache = true
  if (guest) forget(CLAIM_KEY)
  return session
}

function login() {
  if (!signingIn) signingIn = exchangeLogin().finally(() => { signingIn = null })
  return signingIn
}

// 应用进入前台与业务页同时恢复时共用一次校验。
function restoreSession() {
  if (getSession()) return Promise.resolve(session)
  if (!restoring) restoring = verifyCachedSession().finally(() => { restoring = null })
  return restoring
}

// 恢复只能应用到仍在设备上的同一凭证，避免迟到的响应撤销退出或账号切换。
async function verifyCachedSession() {
  if (getSession()) return session
  const cached = read(KEY)
  if (!allowOfflineCache || !cached || !cached.token || !(cached.expiresAt > Date.now())) return null
  try {
    const result = await request({ path: '/api/session', token: cached.token, redirectOnUnauthorized: false })
    if (!allowOfflineCache || read(KEY)?.token !== cached.token) return getSession()
    if (!result.accountId || !['guest', 'wechat'].includes(result.kind)) throw new Error('无法校验登录状态')
    session = { ...cached, accountId: String(result.accountId), kind: result.kind }
    return session
  } catch (error) {
    if (error.status !== 401) throw error
    if (read(KEY)?.token === cached.token) clearSession()
    return getSession()
  }
}

// 初次联网自动领取游客凭证；认领结果未确认时不创建新游客覆盖旧身份。
function ensureSession() {
  if (!starting) {
    starting = (async () => {
      const restored = await restoreSession()
      if (restored) return restored
      if (read(CLAIM_KEY)) {
        throw Object.assign(new Error('上次认领结果未能确认，请使用同一个微信账号重试。'), { code: 'GUEST_CLAIM_PENDING' })
      }
      const result = await request({ path: '/api/guest', method: 'POST', token: '' })
      const next = parseSession(result, 'guest')
      store(KEY, next)
      session = next
      allowOfflineCache = true
      return next
    })().finally(() => { starting = null })
  }
  return starting
}

// 立即离开业务页，旧令牌仅用于通知服务端注销。
function logout() {
  const token = session && session.token
  clearSession()
  openHome()
  return token ? request({ path: '/api/logout', method: 'POST', token, redirectOnUnauthorized: false }).catch(() => {}) : Promise.resolve()
}

function request(options) {
  const base = apiBase()
  const current = getSession()
  const token = options.token === undefined ? current && current.token : options.token
  const header = {}
  if (token) header.Authorization = `Bearer ${token}`
  // wx.request 不支持 PATCH；带版本号的删除也统一走 JSON 请求体。
  let method = options.method || 'GET'
  if (method === 'PATCH' || (method === 'DELETE' && options.data)) {
    header['X-HTTP-Method-Override'] = method
    method = 'POST'
  }
  return new Promise((resolve, reject) => {
    if (!base) {
      reject(new Error('请先在 config.js 填写后端地址'))
      return
    }
    wx.request({
      url: `${base}${options.path}`,
      method,
      data: options.data,
      header,
      timeout: 10000,
      success: (response) => {
        const body = response.data || {}
        if (current && getSession() !== current && options.token === undefined) {
          reject(Object.assign(new Error('会话已切换'), { status: 401 }))
          return
        }
        if (response.statusCode >= 200 && response.statusCode < 300) return resolve(body)
        const error = Object.assign(new Error(body.message || '请求失败'), { status: response.statusCode, body })
        if (response.statusCode === 401 && current && options.redirectOnUnauthorized !== false) {
          clearSession()
          goHome()
        }
        reject(error)
      },
      fail: () => reject(new Error('网络请求失败'))
    })
  })
}

// 仅开发版可回退到本机；体验版和正式版没有服务器地址时不发送请求。
function apiBase() {
  const info = typeof wx.getAccountInfoSync === 'function' && wx.getAccountInfoSync()
  const develop = info && info.miniProgram && info.miniProgram.envVersion === 'develop'
  return String(config.apiBase || (develop ? config.devApiBase : '') || '').replace(/\/$/, '')
}

// 登录跳转已经处理 401，其余请求失败展示可理解的信息。
function showError(title, error) {
  if (error && error.status === 401) return
  wx.showModal({ title, content: (error && error.message) || '请稍后重试。', showCancel: false, confirmColor: '#993e30' })
}

module.exports = { request, requireSession, getSession, cachedWechatAccount, restoreSession, ensureSession, login, logout, showError, apiBase, draftAccountIds }

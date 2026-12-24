// 仅手边和常用清单使用设备缓存和离线队列；账本由 ledger-cloud 单独处理。
const keys = {
  pocket: 'luobi.pocket.v1',
  favorites: 'luobi.pocket.favorites.v1'
}
const kinds = Object.keys(keys)
const dictionary = source => Object.assign(Object.create(null), source)
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)
const byId = rows => new Map(rows.map(row => [row.id, row]))

function createAccountStore(api) {
  const jobs = new Map()
  const errors = new Set()
  const listeners = new Set()
  const emit = () => listeners.forEach(callback => {
    try { callback() } catch (_) { /* 单页读取异常不影响其他集合的同步 */ }
  })

  // 缓存只用来读取同一账号的本机副本；发请求仍要求已验证的微信会话。
  function scope(wx) {
    const current = api.getSession()
    if (current) return current.kind === 'wechat' ? current.accountId : ''
    return api.cachedWechatAccount ? api.cachedWechatAccount(wx) : ''
  }

  const accountKey = (id, kind) => {
    if (!kinds.includes(kind)) throw new Error('不是手边离线集合')
    return `luobi.sync.v1:${encodeURIComponent(id)}:${kind}`
  }
  function guest(wx, kind) {
    if (!kinds.includes(kind)) throw new Error('不是手边离线集合')
    const value = wx.getStorageSync(keys[kind])
    if (value === '' || value === undefined) return { rows: [] }
    if (Array.isArray(value)) return { rows: value }
    if (!value || !Array.isArray(value.rows) || !value.claim || !Array.isArray(value.claim.rows)) throw new Error('本机记录无法读取')
    return value
  }

  function account(wx, key) {
    const cached = wx.getStorageSync(key)
    if (cached === '' || cached === undefined) {
      return { rows: [], versions: dictionary(), pending: dictionary(), conflicts: dictionary(), pulled: false }
    }
    if (!cached || !Array.isArray(cached.rows) || !cached.versions || !cached.pending || !cached.conflicts) {
      throw new Error('账号记录无法读取')
    }
    return { ...cached, versions: dictionary(cached.versions), pending: dictionary(cached.pending), conflicts: dictionary(cached.conflicts) }
  }

  // 先绑定迁移来源，再写入账号缓存。中途停止可由同一账号重试，其他账号不会拿到旧数据。
  function adopt(wx, id, kind) {
    let local = guest(wx, kind)
    const key = accountKey(id, kind)
    const data = account(wx, key)
    if (!local.claim && local.rows.length) {
      local = { rows: [], claim: { owner: id, id: `${Date.now()}-${Math.random()}`, rows: local.rows } }
      wx.setStorageSync(keys[kind], local)
    }
    if (!local.claim || local.claim.owner !== id) return data
    if (data.adopted !== local.claim.id) {
      const rows = byId(data.rows)
      for (const row of local.claim.rows) {
        if (rows.has(row.id)) continue
        rows.set(row.id, row)
        // 旧设备从未见过这个编号的服务器版本。若发生重复，交由同步冲突处理。
        data.pending[row.id] = 0
      }
      data.rows = [...rows.values()]
      data.adopted = local.claim.id
      wx.setStorageSync(key, data)
    }
    wx.setStorageSync(keys[kind], local.rows)
    return data
  }

  function read(wx, kind) {
    const id = scope(wx)
    return id ? adopt(wx, id, kind).rows : guest(wx, kind).rows
  }

  function write(wx, kind, rows, expected) {
    const check = current => {
      if (expected !== undefined && !same(current, expected)) {
        throw Object.assign(new Error('记录已更新，请重试。'), { code: 'STALE_RECORDS' })
      }
    }
    const id = scope(wx)
    if (!id) {
      const local = guest(wx, kind)
      check(local.rows)
      wx.setStorageSync(keys[kind], local.claim ? { ...local, rows } : rows)
      return
    }
    const key = accountKey(id, kind)
    const data = adopt(wx, id, kind)
    check(data.rows)
    const old = byId(data.rows)
    const updated = byId(rows)
    for (const rowId of new Set([...old.keys(), ...updated.keys()])) {
      if (!same(old.get(rowId), updated.get(rowId))) {
        data.pending[rowId] = data.pending[rowId] ?? data.versions[rowId] ?? 0
      }
    }
    data.rows = rows
    wx.setStorageSync(key, data)
    // 等调用方先更新自己的页面，再触发读取/同步回调。
    Promise.resolve().then(() => sync(wx, kind))
  }

  function apply(data, entry) {
    const index = data.rows.findIndex(row => row.id === entry.id)
    if (entry.value === null && index >= 0) data.rows.splice(index, 1)
    if (entry.value !== null && index >= 0) data.rows[index] = entry.value
    if (entry.value !== null && index < 0) data.rows.push(entry.value)
    data.versions[entry.id] = entry.version
  }

  // 在本次响应生效前重新读取缓存，保留请求期间产生的新修改。
  function sync(wx, kind) {
    const session = api.getSession()
    if (!session || session.kind !== 'wechat') return Promise.resolve()
    const id = session.accountId
    const key = accountKey(id, kind)
    if (jobs.has(key)) return jobs.get(key)
    const path = `/api/account-data/${kind}`
    const current = () => {
      const verified = api.getSession()
      return verified && verified.kind === 'wechat' && verified.accountId === id
    }
    const run = async () => {
      adopt(wx, id, kind)
      const remote = await api.request({ path, redirectOnUnauthorized: false })
      if (!current()) return
      let data = account(wx, key)
      const merged = byId(data.rows)
      for (const entry of remote.records) {
        if (data.pending[entry.id] === undefined) {
          if (entry.value === null) merged.delete(entry.id)
          else merged.set(entry.id, entry.value)
          data.versions[entry.id] = entry.version
        } else if (data.conflicts[entry.id]) data.conflicts[entry.id] = entry
      }
      data.rows = [...merged.values()]
      data.pulled = true
      wx.setStorageSync(key, data)
      emit()
      while (current()) {
        data = account(wx, key)
        const ids = Object.keys(data.pending).filter(rowId => !data.conflicts[rowId]).slice(0, 20)
        if (!ids.length) return
        const rows = byId(data.rows)
        const changes = ids.map(rowId => ({ id: rowId, version: data.pending[rowId], value: rows.get(rowId) || null }))
        const result = await api.request({ path, method: 'POST', data: { changes }, redirectOnUnauthorized: false })
        if (!current()) return
        if (!Array.isArray(result.records) || result.records.length !== changes.length ||
          result.records.some((entry, index) => entry.id !== changes[index].id)) throw new Error('未确认同步结果')
        data = account(wx, key)
        const latest = byId(data.rows)
        result.records.forEach((entry, index) => {
          if (entry.conflict) {
            data.conflicts[entry.id] = entry
          } else if (same(latest.get(entry.id) || null, changes[index].value)) {
            apply(data, entry)
            delete data.pending[entry.id]
          } else {
            data.versions[entry.id] = entry.version
            data.pending[entry.id] = entry.version
          }
        })
        wx.setStorageSync(key, data)
        emit()
      }
    }
    const job = Promise.resolve().then(run).then(() => errors.delete(key), () => errors.add(key)).finally(() => {
      jobs.delete(key)
      emit()
    })
    jobs.set(key, job)
    Promise.resolve().then(emit)
    return job
  }

  // 两个版本都保留，用户选择本机版本时仍用最新已见服务器版本提交。
  function resolve(wx, kind, keepLocal) {
    const id = scope(wx)
    if (!id) return
    const key = accountKey(id, kind)
    const data = account(wx, key)
    for (const entry of Object.values(data.conflicts)) {
      if (keepLocal) data.pending[entry.id] = entry.version
      else {
        apply(data, entry)
        delete data.pending[entry.id]
      }
      delete data.conflicts[entry.id]
    }
    wx.setStorageSync(key, data)
    emit()
    return sync(wx, kind)
  }

  function status(wx, selected) {
    const id = scope(wx)
    if (!id) return 'device'
    try {
      const selectedKeys = selected.map(kind => accountKey(id, kind))
      const data = selectedKeys.map(key => account(wx, key))
      if (data.some(item => Object.keys(item.conflicts).length)) return 'conflict'
      if (selectedKeys.some(key => jobs.has(key))) return 'syncing'
      if (data.some(item => Object.keys(item.pending).length)) return 'pending'
      if (selectedKeys.some(key => errors.has(key)) || data.some(item => !item.pulled)) return 'offline'
      return 'synced'
    } catch (_) {
      return 'offline'
    }
  }

  return {
    read, write, sync, resolve, status, scope,
    syncAll: wx => Promise.all(kinds.map(kind => sync(wx, kind))).then(emit),
    subscribe(callback) {
      listeners.add(callback)
      return () => listeners.delete(callback)
    }
  }
}

module.exports = { ...createAccountStore(require('../api')), createAccountStore }

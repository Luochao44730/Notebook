// 账目只使用已鉴权的数据库接口；设备仅在升级时读取旧账本。
const path = '/api/account-data/ledger'
const deviceKey = 'luobi.ledger.v1'
const ownerKey = 'luobi.ledger.migration-owner'
const fields = ['id', 'type', 'category', 'date', 'memo', 'cents']
const sameValue = (left, right) => left === right ||
  (left != null && right != null && fields.every(key => left[key] === right[key]))

function recordsOf(result) {
  if (!Array.isArray(result?.records) || result.records.some(item => !item?.id ||
    !Number.isSafeInteger(item.version) || item.version < 0 ||
    (item.value !== null && item.value?.id !== item.id))) throw new Error('未确认服务器账本数据')
  return result.records
}

async function loadRecords(request) {
  return new Map(recordsOf(await request({ path })).map(item => [item.id, item]))
}

async function submitRecords(request, changes) {
  const records = recordsOf(await request({ path, method: 'POST', data: { changes } }))
  if (records.length !== changes.length || records.some((item, index) => {
    const change = changes[index]
    return item.id !== change.id || (!item.conflict && (item.version <= 0 || !sameValue(item.value, change.value)))
  })) throw new Error('未确认账目已写入数据库')
  return records
}

// 迁移失败保留旧数据；账本页面只显示服务器返回的值，不回退读本机副本。
async function migrateLegacy(wx, request, owners, confirmed, current) {
  const sources = []
  for (const owner of owners) {
    const key = `luobi.sync.v1:${encodeURIComponent(owner)}:ledger`
    const raw = wx.getStorageSync(key)
    if (!raw) continue
    if (!Array.isArray(raw.rows) || !raw.pending || !raw.versions) throw new Error('有旧账目暂时无法迁移')
    const rows = new Map(raw.rows.map(row => [row.id, row]))
    const changes = Object.entries(raw.pending).map(([id, version]) => ({ id, version, value: rows.get(id) || null }))
    for (const row of raw.rows) {
      // 已同步的旧缓存无需重传；服务端已有删除版本时也不能复活记录。
      if (!Object.prototype.hasOwnProperty.call(raw.pending, row.id) && !confirmed.has(row.id)) {
        changes.push({ id: row.id, version: 0, value: row })
      }
    }
    sources.push({ key, changes })
  }
  const local = wx.getStorageSync(deviceKey)
  let bound = wx.getStorageSync(ownerKey)
  if (local) {
    if (!Array.isArray(local) && !Array.isArray(local.rows)) throw new Error('有旧账目暂时无法迁移')
    // 上一版记录若已注明认领账号，必须由同一账号或认领它的微信账号迁移。
    const claimOwner = local.claim?.owner
    if ((!bound || owners.includes(bound)) && (!claimOwner || owners.includes(claimOwner))) {
      const rows = Array.isArray(local) ? local : [...(local.claim?.rows || []), ...local.rows]
      if (rows.length && !bound) {
        // 仅写入归属标记，不再持久化任何新账目。分批传输中途换号也不会串数据。
        bound = owners[0]
        wx.setStorageSync(ownerKey, bound)
      }
      const unique = new Map(rows.map(row => [row.id, row]))
      sources.push({ key: deviceKey, changes: [...unique.values()].map(row => ({ id: row.id, version: 0, value: row })) })
    }
  }
  let retained = false
  for (const { key, changes } of sources) {
    let conflict = false
    const pending = changes.filter(({ id, value }) => !confirmed.has(id) || !sameValue(confirmed.get(id).value, value))
    for (let start = 0; start < pending.length; start += 20) {
      if (!current()) return
      const received = await submitRecords(request, pending.slice(start, start + 20))
      if (!current()) return
      for (const item of received) {
        confirmed.set(item.id, item)
        if (item.conflict) conflict = true
      }
    }
    if (!current()) return
    if (conflict) {
      retained = true
      continue
    }
    wx.removeStorageSync(key)
    if (key === deviceKey && bound) wx.removeStorageSync(ownerKey)
  }
  if (retained) throw new Error('有旧账目与服务器版本冲突，旧数据未删除')
}

module.exports = { loadRecords, submitRecords, migrateLegacy }

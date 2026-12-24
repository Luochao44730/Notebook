// 手边、记账和「我的」共用同步状态及冲突处理；不把私有内容带进提示或日志。
const store = require('./account-store')
const { restoreSession } = require('../api')

const labels = {
  device: '仅在本机',
  offline: '暂未同步 · 点此重试',
  pending: '已存本机 · 待同步',
  syncing: '同步中…',
  synced: '已同步',
  conflict: '有同步冲突 · 点此处理'
}

function watch(page, wx, kinds, reload) {
  stop(page)
  const update = () => {
    const owner = store.scope(wx)
    const changed = page.syncOwner !== owner
    page.syncOwner = owner
    reload(changed)
    const syncStatus = store.status(wx, kinds)
    page.setData({ syncStatus, syncLabel: labels[syncStatus] })
  }
  page.stopAccountWatch = store.subscribe(update)
  update()
  kinds.forEach(kind => { void store.sync(wx, kind) })
}

function stop(page) {
  if (page.stopAccountWatch) page.stopAccountWatch()
  page.stopAccountWatch = null
}

// 重试不创建游客账号；冲突解决前确认选择，切换账号后原对话框失效。
async function retry(page, wx, kinds) {
  if (page.data.syncStatus === 'device' || page.data.syncStatus === 'syncing') return
  if (page.data.syncStatus === 'conflict') {
    const owner = store.scope(wx)
    wx.showActionSheet({
      itemList: ['保留本机版本', '使用服务器版本'],
      success: ({ tapIndex }) => wx.showModal({
        title: '处理这页的同步冲突？',
        content: tapIndex === 0 ? '冲突记录将以本机版本为准。' : '冲突记录将以服务器版本为准。',
        confirmText: '确认',
        success: ({ confirm }) => {
          if (!confirm || store.scope(wx) !== owner) return
          try { kinds.forEach(kind => { void store.resolve(wx, kind, tapIndex === 0) }) }
          catch (_) { wx.showToast({ title: '未能处理冲突，请检查存储空间', icon: 'none' }) }
        }
      })
    })
    return
  }
  try {
    const session = await restoreSession()
    if (!session || session.kind !== 'wechat') {
      wx.showToast({ title: '请到「我的」登录同一微信后继续同步', icon: 'none' })
      return
    }
  } catch (_) {
    wx.showToast({ title: '暂时无法连接，记录仍在本机', icon: 'none' })
    return
  }
  await Promise.all(kinds.map(kind => store.sync(wx, kind)))
}

module.exports = { watch, stop, retry }

const { restoreSession } = require('./api')
const { syncAll } = require('./domain/account-store')

// 只恢复已有会话，首次打开仍可离线使用，不主动创建游客账号。
async function resume() {
  try { await restoreSession() } catch (_) { /* 断网时继续用本机副本 */ }
  await syncAll(wx)
}

App({
  // 朋友圈的只读单页不能登录，也不需要启动账号数据同步。
  onLaunch({ scene } = {}) {
    if (scene === 1154) return
    if (typeof wx.onNetworkStatusChange === 'function') {
      wx.onNetworkStatusChange(({ isConnected }) => { if (isConnected) void resume() })
    }
  },
  onShow({ scene } = {}) {
    if (scene !== 1154) return resume()
  }
})

const { request, requireSession, ensureSession, login, logout, showError } = require('../../api')
const { syncAll } = require('../../domain/account-store')

Page({
  data: {
    busy: false,
    connecting: false,
    ready: false,
    kind: '',
    fontSize: 'standard',
    sort: 'newest',
    settingsOpen: false,
    settingsLoading: false,
    settingsError: false,
    helpOpen: false,
    dataOpen: false,
    version: '',
    sizes: [
      { value: 'standard', label: '标准' },
      { value: 'large', label: '较大' },
      { value: 'xlarge', label: '特大' }
    ],
    sorts: [
      { value: 'newest', label: '最近更新' },
      { value: 'oldest', label: '最早更新' }
    ]
  },
  onLoad() {
    this.setData({ version: appVersion() })
  },
  // 默认只显示账号状态；阅读设置展开时才向后端读取。
  onShow() {
    const current = requireSession()
    if (!current) {
      this.setData({ kind: '', ready: false, settingsOpen: false, settingsError: false })
      return
    }
    this.setData({ kind: current.kind })
    if (this.data.settingsOpen) return this.loadSettings()
  },
  onUnload() {
    this.unloaded = true
  },
  // 折叠时保留账号偏好，重新展开时读取最新值。
  toggleSettings() {
    const settingsOpen = !this.data.settingsOpen
    this.setData({ settingsOpen })
    if (settingsOpen) return this.loadSettings()
  },
  // 读取失败只在设置区提示，不影响推荐或其他入口。
  async loadSettings() {
    if (this.data.settingsLoading || this.data.busy || !requireSession()) return
    this.setData({ settingsLoading: true, settingsError: false, ready: false })
    try {
      const { fontSize, sort } = await request({ path: '/api/settings' })
      if (!this.unloaded) this.setData({ fontSize, sort, ready: true })
    } catch (error) {
      if (!this.unloaded) {
        if (error.status === 401 && !requireSession()) this.onShow()
        else this.setData({ settingsError: true })
      }
    } finally {
      if (!this.unloaded) this.setData({ settingsLoading: false })
    }
  },
  // 未连接时在本页重试，成功后刷新账号状态。
  async connect() {
    if (this.data.connecting) return
    this.setData({ connecting: true })
    try {
      await ensureSession()
      if (!this.unloaded) await this.onShow()
    } catch (error) {
      wx.showModal({
        title: '暂时连不上笔记服务',
        content: error.message || '请检查网络后重试。',
        showCancel: false,
        confirmColor: '#993e30'
      })
    } finally {
      if (!this.unloaded) this.setData({ connecting: false })
    }
  },
  // 用户主动发起认领，失败保留当前身份和数据。
  async claim() {
    const current = requireSession()
    if (!current || current.kind !== 'guest' || this.data.busy) return
    this.setData({ busy: true })
    try {
      await login()
      // 笔记和账本已在服务器认领，手边卡片仍需补传本机数据。
      void syncAll(wx)
      wx.reLaunch({ url: '/pages/notes/notes' })
    } catch (error) {
      wx.showModal({
        title: '未能确认认领结果',
        content: error.message || '请使用同一个微信账号重试。',
        showCancel: false,
        confirmColor: '#993e30'
      })
    } finally {
      this.setData({ busy: false })
    }
  },
  // 退出后本机改用新的游客身份，先确认避免误触。
  logout() {
    const current = requireSession()
    if (!current || current.kind !== 'wechat' || this.data.busy) return
    wx.showModal({
      title: '退出微信登录？',
      content: '退出后不再显示这个账号的笔记、手边和账本。已保存的笔记和账目仍在服务器；未同步的手边卡片留在本机。',
      confirmText: '退出',
      confirmColor: '#993e30',
      success: (result) => {
        if (result.confirm && requireSession()) logout()
      }
    })
  },
  chooseSize(event) {
    return this.saveSetting('fontSize', event.currentTarget.dataset.value, '无法保存字号')
  },
  chooseSort(event) {
    return this.saveSetting('sort', event.currentTarget.dataset.value, '无法保存排序')
  },
  // 只提交正在修改的字段，后端确认落库后再更新显示。
  async saveSetting(field, value, failure) {
    if (!requireSession() || this.data.busy || !this.data.ready || value === this.data[field]) return
    this.setData({ busy: true })
    try {
      const result = await request({ path: '/api/settings', method: 'PUT', data: { [field]: value } })
      this.setData({ fontSize: result.fontSize, sort: result.sort, ready: true })
    } catch (error) {
      if (error.status === 401 && !requireSession()) this.onShow()
      else showError(failure, error)
    } finally {
      this.setData({ busy: false })
    }
  },
  toggleHelp() { this.setData({ helpOpen: !this.data.helpOpen }) },
  toggleData() { this.setData({ dataOpen: !this.data.dataOpen }) },
  // 始终进入同一个公共介绍页，不要求连接笔记服务。
  openInvite() {
    wx.navigateTo({ url: '/pages/invite/invite' })
  },
  openDeleted() {
    if (requireSession()) wx.navigateTo({ url: '/pages/deleted/deleted' })
  },
  openPrivacy() {
    const fallback = () => this.setData({ dataOpen: true })
    if (typeof wx.openPrivacyContract === 'function') wx.openPrivacyContract({ fail: fallback })
    else fallback()
  }
})

// 开发版和体验版没有正式版本号。
function appVersion() {
  try {
    const { miniProgram } = wx.getAccountInfoSync()
    return miniProgram.version || (miniProgram.envVersion === 'release' ? '' : '开发版')
  } catch (_) {
    return ''
  }
}

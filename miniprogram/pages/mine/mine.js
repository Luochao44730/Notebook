const { request, requireSession, ensureSession, login, logout, showError } = require('../../api')

// 统计读取失败时显示占位，不把未知数量当成 0。
const EMPTY_STATS = { notes: '—', folders: '—', deleted: '—' }

Page({
  data: {
    busy: false,
    connecting: false,
    ready: false,
    kind: '',
    fontSize: 'standard',
    sort: 'newest',
    stats: EMPTY_STATS,
    statsError: false,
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
  // 每次显示都从后端读取设置和统计，其他页面的改动在这里同步。
  onShow() {
    const current = requireSession()
    if (!current) {
      this.setData({ kind: '', ready: false, stats: EMPTY_STATS, statsError: false })
      return
    }
    this.setData({ kind: current.kind })
    return Promise.all([this.loadSettings(), this.loadStats()])
  },
  onUnload() {
    this.unloaded = true
  },
  async loadSettings() {
    try {
      const { fontSize, sort } = await request({ path: '/api/settings' })
      if (!this.unloaded && !this.data.busy) this.setData({ fontSize, sort, ready: true })
    } catch (error) {
      showError('无法读取设置', error)
    }
  },
  // 三项数量并行读取；只有最新一次读取可以更新页面。
  async loadStats() {
    const read = (this.statsRead || 0) + 1
    this.statsRead = read
    try {
      const [notes, folders, deleted] = await Promise.all([
        request({ path: '/api/notes', data: { sort: 'newest' } }),
        request({ path: '/api/folders' }),
        request({ path: '/api/notes', data: { deleted: true } })
      ])
      if (this.unloaded || read !== this.statsRead) return
      this.setData({
        statsError: false,
        stats: {
          notes: notes.notes.length,
          folders: folders.folders.filter((folder) => folder.id).length,
          deleted: deleted.notes.length
        }
      })
    } catch (error) {
      if (!this.unloaded && read === this.statsRead) this.setData({ stats: EMPTY_STATS, statsError: error.status !== 401 })
    }
  },
  retryStats() {
    return this.loadStats()
  },
  // 未连接时在本页重试，成功后补读账号数据。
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
      content: '笔记仍保存在账号里，再次登录同一个微信即可查看。手边卡片和账目留在本机，退出后仍可见。',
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
    if (!requireSession() || this.data.busy || value === this.data[field]) return
    this.setData({ busy: true })
    try {
      const result = await request({ path: '/api/settings', method: 'PUT', data: { [field]: value } })
      this.setData({ fontSize: result.fontSize, sort: result.sort, ready: true })
    } catch (error) {
      showError(failure, error)
    } finally {
      this.setData({ busy: false })
    }
  },
  toggleHelp() { this.setData({ helpOpen: !this.data.helpOpen }) },
  toggleData() { this.setData({ dataOpen: !this.data.dataOpen }) },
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

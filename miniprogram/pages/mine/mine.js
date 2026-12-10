const { request, requireSession, login, logout, showError } = require('../../api')

Page({
  data: {
    busy: false,
    ready: false,
    kind: '',
    fontSize: 'standard',
    helpOpen: false,
    dataOpen: false,
    sizes: [
      { value: 'standard', label: '标准' },
      { value: 'large', label: '较大' },
      { value: 'xlarge', label: '特大' }
    ]
  },
  // 页面重新显示时从后端读取当前账号的字号。
  async onShow() {
    const current = requireSession()
    if (!current) return
    this.setData({ kind: current.kind })
    try {
      const { fontSize } = await request({ path: '/api/settings' })
      if (!this.data.busy) this.setData({ fontSize, ready: true })
    } catch (error) {
      showError('无法读取设置', error)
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
  logout() {
    const current = requireSession()
    if (current && current.kind === 'wechat' && !this.data.busy) return logout()
  },
  // 只提交正在修改的字段，后端确认落库后再更新显示。
  async chooseSize(event) {
    const fontSize = event.currentTarget.dataset.value
    if (!requireSession() || this.data.busy || fontSize === this.data.fontSize) return
    this.setData({ busy: true })
    try {
      const result = await request({ path: '/api/settings', method: 'PUT', data: { fontSize } })
      this.setData({ fontSize: result.fontSize, ready: true })
    } catch (error) {
      showError('无法保存字号', error)
    } finally {
      this.setData({ busy: false })
    }
  },
  toggleHelp() { this.setData({ helpOpen: !this.data.helpOpen }) },
  toggleData() { this.setData({ dataOpen: !this.data.dataOpen }) },
  openDeleted() {
    if (requireSession()) wx.navigateTo({ url: '/pages/deleted/deleted' })
  }
})

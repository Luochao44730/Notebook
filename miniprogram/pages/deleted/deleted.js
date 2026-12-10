const { request, requireSession, showError } = require('../../api')
const { presentNote } = require('../../domain/note-view')

Page({
  data: { notes: [], loading: true, loadError: '', changing: false },
  onShow() {
    return this.loadDeleted()
  },
  onUnload() {
    this.unloaded = true
  },
  // 服务端负责 30 天保留规则，前端只显示仍可操作的记录。
  async loadDeleted() {
    const read = (this.deletedRead || 0) + 1
    this.deletedRead = read
    if (!requireSession()) {
      this.setData({ notes: [], loading: false, loadError: '' })
      return
    }
    this.setData({ loading: true, loadError: '' })
    try {
      const { notes } = await request({ path: '/api/notes', data: { deleted: true } })
      if (this.unloaded || read !== this.deletedRead) return
      this.setData({ notes: notes.map((note) => presentNote(note)), loading: false })
    } catch (error) {
      if (this.unloaded || read !== this.deletedRead) return
      this.setData({
        notes: [], loading: false,
        loadError: error.status === 401 ? '' : '最近删除读取失败，请重试。'
      })
    }
  },
  retry() {
    return this.loadDeleted()
  },
  // 使用展示时读取的笔记版本，不用更新过的版本代替用户确认的记录。
  actionableNote(event) {
    if (!requireSession() || this.data.loading || this.data.loadError || this.data.changing) return null
    return this.data.notes.find((note) => note.id === event.currentTarget.dataset.id)
  },
  restore(event) {
    const note = this.actionableNote(event)
    if (!note) return
    this.setData({ changing: true })
    return this.updateDeleted(note, false)
  },
  remove(event) {
    const note = this.actionableNote(event)
    if (!note) return
    this.setData({ changing: true })
    wx.showModal({
      title: '彻底删除这条笔记？',
      content: '删除后无法恢复。',
      confirmColor: '#993e30',
      success: (result) => {
        if (result.confirm && !this.unloaded) return this.updateDeleted(note, true)
        if (!this.unloaded) this.setData({ changing: false })
      },
      fail: () => { if (!this.unloaded) this.setData({ changing: false }) }
    })
  },
  async updateDeleted(note, permanent) {
    try {
      if (!requireSession()) return
      const result = await request({
        path: `/api/notes/${encodeURIComponent(note.id)}/${permanent ? 'permanent' : 'restore'}`,
        method: permanent ? 'DELETE' : 'POST',
        data: { version: note.version }
      })
      if (this.unloaded) return
      await this.loadDeleted()
      if (!permanent && !this.unloaded && requireSession()) {
        // 以恢复响应的实际归属为准；原文件夹可能已被移除。
        const restored = result.note || {}
        const folderName = result.folderName || restored.folderName || (restored.folderId === '' ? '收件箱' : '')
        wx.showModal({
          title: '已恢复',
          content: folderName ? `笔记已回到${folderName}。` : '笔记已恢复。',
          showCancel: false,
          confirmColor: '#993e30'
        })
      }
    } catch (error) {
      if (this.unloaded) return
      if (error.status === 401) {
        this.deletedRead = (this.deletedRead || 0) + 1
        this.setData({ notes: [], loading: false, loadError: '' })
        return
      }
      showError(permanent ? '无法删除' : '无法恢复', error)
      // 版本冲突、已删除或超时后重读，避免在旧版本上反复提交。
      await this.loadDeleted()
    } finally {
      if (!this.unloaded) this.setData({ changing: false })
    }
  }
})

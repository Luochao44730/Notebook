const { request, requireSession, showError } = require('../../api')

Page({
  data: { inboxCount: 0, folders: [], loading: true, loadError: '', creating: false },
  onShow() {
    return this.loadFolders()
  },
  onUnload() {
    this.unloaded = true
  },
  // 收件箱与各目录的计数始终来自服务端，不根据本地列表推算。
  async loadFolders() {
    const read = (this.folderRead || 0) + 1
    this.folderRead = read
    if (!requireSession()) {
      this.setData({ inboxCount: 0, folders: [], loading: false, loadError: '' })
      return
    }
    this.setData({ loading: true, loadError: '' })
    try {
      const { folders } = await request({ path: '/api/folders' })
      if (this.unloaded || read !== this.folderRead) return
      const inbox = folders.find((folder) => folder.id === '')
      this.setData({
        inboxCount: inbox ? inbox.count : 0,
        folders: folders.filter((folder) => folder.id),
        loading: false
      })
    } catch (error) {
      if (this.unloaded || read !== this.folderRead) return
      this.setData({
        inboxCount: 0, folders: [], loading: false,
        loadError: error.status === 401 ? '' : '文件夹读取失败，请重试。'
      })
    }
  },
  retry() {
    return this.loadFolders()
  },
  openInbox() {
    if (!requireSession()) return
    wx.navigateTo({ url: '/pages/folder/folder?id=inbox' })
  },
  openFolder(event) {
    if (!requireSession() || this.data.loading || this.data.loadError) return
    wx.navigateTo({ url: `/pages/folder/folder?id=${encodeURIComponent(event.currentTarget.dataset.id)}` })
  },
  // 写入期间只允许一次提交，保留未成功提交的名称供重试。
  createFolder() {
    if (!requireSession() || this.data.creating) return
    this.setData({ creating: true })
    wx.showModal({
      title: '新建文件夹',
      editable: true,
      placeholderText: '输入文件夹名称',
      content: this.folderDraft || '',
      confirmColor: '#993e30',
      success: async (result) => {
        try {
          if (this.unloaded || !result.confirm || !requireSession()) return
          this.folderDraft = result.content || ''
          await request({
            path: '/api/folders', method: 'POST',
            data: { name: this.folderDraft.trim() }
          })
          this.folderDraft = ''
          if (!this.unloaded) await this.loadFolders()
        } catch (error) {
          if (this.unloaded) return
          if (error.status === 401) {
            this.folderDraft = ''
            this.folderRead = (this.folderRead || 0) + 1
            this.setData({ inboxCount: 0, folders: [], loading: false, loadError: '' })
            return
          }
          showError('无法创建', error)
          await this.loadFolders()
        } finally {
          if (!this.unloaded) this.setData({ creating: false })
        }
      },
      fail: () => { if (!this.unloaded) this.setData({ creating: false }) }
    })
  }
})

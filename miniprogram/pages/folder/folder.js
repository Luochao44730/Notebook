const { request, requireSession, showError } = require('../../api')
const { presentNote } = require('../../domain/note-view')

Page({
  data: { name: '', editable: false, notes: [], loading: true, loadError: '', missing: false, changing: false },
  onLoad(query = {}) {
    // 空字符串是收件箱的有效过滤值，不能和缺失路由参数混用。
    this.folderId = query.id === 'inbox' ? '' : query.id
  },
  onShow() {
    return this.loadFolder()
  },
  onUnload() {
    this.unloaded = true
  },
  // 先验证目标目录仍存在，再按 ID 加载对应的笔记。
  async loadFolder() {
    const read = (this.folderRead || 0) + 1
    this.folderRead = read
    if (!requireSession()) {
      this.clearFolder()
      return
    }
    this.setData({ loading: true, loadError: '', missing: false })
    try {
      const { folders } = await request({ path: '/api/folders' })
      if (this.unloaded || read !== this.folderRead) return
      const current = folders.find((folder) => folder.id === this.folderId)
      if (!current) {
        this.clearFolder(true)
        return
      }
      const { notes } = await request({ path: '/api/notes', data: { folderId: this.folderId } })
      if (this.unloaded || read !== this.folderRead) return
      wx.setNavigationBarTitle({ title: current.name })
      this.setData({
        name: current.name, editable: Boolean(this.folderId), loading: false,
        notes: notes.map((note) => presentNote(note))
      })
    } catch (error) {
      if (this.unloaded || read !== this.folderRead) return
      if (error.status === 401 || error.status === 404) {
        this.clearFolder(error.status === 404)
        return
      }
      this.setData({ notes: [], editable: false, loading: false, loadError: '文件夹读取失败，请重试。' })
    }
  },
  retry() {
    return this.loadFolder()
  },
  // 失效的目录不再展示旧资料或允许操作。
  clearFolder(missing = false) {
    this.folderRead = (this.folderRead || 0) + 1
    this.renameDraft = undefined
    wx.setNavigationBarTitle({ title: '文件夹' })
    this.setData({ name: '', editable: false, notes: [], loading: false, loadError: '', missing })
  },
  backToOrganize() {
    if (!requireSession()) return
    wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/organize/organize' }) })
  },
  openNote(event) {
    if (!requireSession() || this.data.loading || this.data.loadError || this.data.missing) return
    wx.navigateTo({ url: `/pages/editor/editor?id=${encodeURIComponent(event.detail.id)}` })
  },
  rename() {
    this.confirmFolderChange(false)
  },
  remove() {
    this.confirmFolderChange(true)
  },
  // 删除仍需确认，收件箱和未完成读取的目录不允许更改。
  confirmFolderChange(removing) {
    if (!requireSession() || !this.data.editable || this.data.loading || this.data.changing) return
    this.setData({ changing: true })
    const title = removing ? '删除这个文件夹？' : '重命名文件夹'
    const content = removing
      ? (this.data.notes.length ? '其中的笔记会回到收件箱。' : '这个文件夹里还没有笔记。')
      : (this.renameDraft === undefined ? this.data.name : this.renameDraft)
    wx.showModal({
      title,
      content,
      editable: !removing,
      confirmColor: '#993e30',
      success: async (result) => {
        try {
          if (this.unloaded || !result.confirm || !requireSession() || this.data.missing) return
          const path = `/api/folders/${encodeURIComponent(this.folderId)}`
          if (removing) {
            await request({ path, method: 'DELETE' })
            if (!this.unloaded) {
              this.clearFolder(true)
              this.backToOrganize()
            }
          } else {
            this.renameDraft = result.content || ''
            await request({ path, method: 'PUT', data: { name: this.renameDraft.trim() } })
            this.renameDraft = undefined
            if (!this.unloaded) await this.loadFolder()
          }
        } catch (error) {
          if (this.unloaded) return
          if (error.status === 401 || error.status === 404) {
            this.clearFolder(error.status === 404)
            return
          }
          showError(removing ? '无法删除' : '无法重命名', error)
          await this.loadFolder()
        } finally {
          if (!this.unloaded) this.setData({ changing: false })
        }
      },
      fail: () => { if (!this.unloaded) this.setData({ changing: false }) }
    })
  }
})

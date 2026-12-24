const { request, requireSession, showError } = require('../../api')
const { presentNote } = require('../../domain/note-view')

Page({
  data: {
    name: '', editable: false, notes: [], loading: true, loadError: '', missing: false, changing: false,
    destinations: [], destinationIndex: 0, selecting: false, selected: [], checked: {}, moving: false
  },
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
        notes: notes.map((note) => presentNote(note)),
        destinations: [{ id: '', name: '请选择文件夹' }, ...folders.filter(folder => folder.id)],
        destinationIndex: 0, selecting: false, selected: [], checked: {}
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
    this.setData({ name: '', editable: false, notes: [], loading: false, loadError: '', missing, selecting: false, selected: [], checked: {}, destinations: [] })
  },
  backToOrganize() {
    if (!requireSession()) return
    wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/organize/organize' }) })
  },
  openNote(event) {
    if (!requireSession() || this.data.loading || this.data.loadError || this.data.missing) return
    wx.navigateTo({ url: `/pages/editor/editor?id=${encodeURIComponent(event.detail.id)}` })
  },
  // 选中项记住列表显示的版本，不能拿更新后的版本覆盖用户没看过的修改。
  toggleSelection() {
    if (this.folderId !== '' || this.data.loading || this.data.moving || this.data.loadError) return
    this.setData({ selecting: !this.data.selecting, selected: [], checked: {}, destinationIndex: 0 })
  },
  selectNote(event) {
    if (!this.data.selecting || this.data.moving) return
    const id = event.currentTarget.dataset.id
    const note = this.data.notes.find(item => item.id === id)
    if (!note) return
    let selected = this.data.selected
    if (selected.some(item => item.id === id)) selected = selected.filter(item => item.id !== id)
    else {
      if (selected.length >= 50) return wx.showToast({ title: '每次最多移动 50 条', icon: 'none' })
      selected = [...selected, { id, version: note.version }]
    }
    this.setData({ selected, checked: Object.fromEntries(selected.map(item => [item.id, true])) })
  },
  chooseDestination(event) {
    const destinationIndex = Number(event.detail.value)
    if (this.data.destinations[destinationIndex]) this.setData({ destinationIndex })
  },
  moveSelected() {
    const account = requireSession()
    const folder = this.data.destinations[this.data.destinationIndex]
    const notes = this.data.selected
    if (!account || !folder?.id || !notes.length || this.data.moving || this.folderId !== '') return
    this.setData({ moving: true })
    wx.showModal({
      title: '批量归档',
      content: `将 ${notes.length} 条笔记移入「${folder.name}」？`,
      confirmText: '移动', confirmColor: '#993e30',
      success: async ({ confirm }) => {
        try {
          if (!confirm || this.unloaded || requireSession()?.accountId !== account.accountId) return
          const result = await request({ path: '/api/notes/inbox-move', method: 'POST', data: { folderId: folder.id, notes } })
          if (result.moved !== notes.length) throw new Error('未收到移动确认，请查看最新列表')
          if (!this.unloaded) {
            wx.showToast({ title: `已移动 ${result.moved} 条`, icon: 'none' })
            await this.loadFolder()
          }
        } catch (error) {
          if (!this.unloaded) {
            showError('无法移动笔记', error)
            // 超时后也重新读取，避免把已经完成的移动显示为仍可重试。
            await this.loadFolder()
          }
        } finally {
          if (!this.unloaded) this.setData({ moving: false })
        }
      },
      fail: () => { if (!this.unloaded) this.setData({ moving: false }) }
    })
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

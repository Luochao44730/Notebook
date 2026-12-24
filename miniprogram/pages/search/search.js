const { request, requireSession } = require('../../api')
const { presentNote } = require('../../domain/note-view')

const baseFolders = [{ id: null, name: '全部文件夹' }, { id: '', name: '收件箱' }]

Page({
  data: {
    query: '', tag: '', tags: [], notes: [], heading: '最近记录',
    folders: baseFolders, folderIndex: 0,
    emptyText: '还没有笔记。', loading: true, loadError: ''
  },
  onShow() {
    // 从编辑器回来时保留搜索输入，但刷新标签和匹配结果。
    return this.retry()
  },
  onHide() {
    this.searchSequence = (this.searchSequence || 0) + 1
  },
  onUnload() {
    this.onHide()
  },
  retry() {
    this.tagsReady = false
    this.tagsRead = null
    return this.loadResults()
  },
  onQuery(event) {
    if (!requireSession()) return
    this.setData({ query: event.detail.value })
    return this.loadResults()
  },
  clearQuery() {
    if (!requireSession()) return
    this.setData({ query: '', tag: '', folderIndex: 0 })
    return this.loadResults()
  },
  chooseTag(event) {
    if (!requireSession()) return
    const tag = event.currentTarget.dataset.tag
    this.setData({ tag: this.data.tag === tag ? '' : tag })
    return this.loadResults()
  },
  // 全部不传 folderId；空字符串专门表示收件箱。
  chooseFolder(event) {
    const folderIndex = Number(event.detail.value)
    if (!this.data.folders[folderIndex]) return
    this.setData({ folderIndex })
    return this.loadResults()
  },
  openNote(event) {
    if (!requireSession() || this.data.loading || this.data.loadError) return
    wx.navigateTo({ url: `/pages/editor/editor?id=${encodeURIComponent(event.detail.id)}` })
  },
  // 只有最新一次读取能修改结果、失败提示或加载状态。
  async loadResults() {
    const sequence = (this.searchSequence || 0) + 1
    this.searchSequence = sequence
    if (!requireSession()) {
      this.resetSearch()
      this.setData({ loadError: '请先连接笔记服务。' })
      return
    }
    const query = this.data.query.trim()
    let tag = this.data.tag
    let folderId = this.data.folders[this.data.folderIndex].id
    this.setData({ notes: [], loadError: '', loading: true, heading: query || tag || folderId !== null ? '搜索结果' : '最近记录' })
    try {
      let all
      if (!this.tagsReady) {
        // 输入发生在首次读取期间时，共用同一请求获取完整标签。
        if (!this.tagsRead) this.tagsRead = request({ path: '/api/notes', data: { sort: 'newest' } })
        all = (await this.tagsRead).notes
        if (sequence !== this.searchSequence) return
        const tags = [...new Set(all.map((note) => note.tag).filter(Boolean))]
        // 对有笔记的文件夹去重，用同一次未筛选列表读取构造筛选项。
        const byId = new Map()
        for (const note of all) {
          if (note.folderId) byId.set(note.folderId, { id: note.folderId, name: note.folderName })
        }
        const folders = [...baseFolders, ...byId.values()]
        const folderIndex = Math.max(0, folders.findIndex(folder => folder.id === folderId))
        folderId = folders[folderIndex].id
        tag = tags.includes(tag) ? tag : ''
        this.setData({ tag, tags, folders, folderIndex })
        this.tagsReady = true
        this.tagsRead = null
      }
      const filtering = Boolean(query || tag || folderId !== null)
      const notes = !filtering && all ? all : (await request({
        path: '/api/notes',
        data: { sort: 'newest', query, tag, ...(folderId !== null ? { folderId } : {}) }
      })).notes
      if (sequence !== this.searchSequence) return
      this.setData({
        notes: notes.map((note) => presentNote(note, query)),
        heading: filtering ? `找到 ${notes.length} 条笔记` : '最近记录',
        emptyText: filtering ? '没找到匹配的笔记，试试其他筛选条件。' : '还没有笔记。',
        loading: false
      })
    } catch (error) {
      if (sequence !== this.searchSequence) return
      this.tagsRead = null
      if (error.status === 401) {
        this.resetSearch()
        this.setData({ loadError: '请先连接笔记服务。' })
        return
      }
      this.setData({ loading: false, loadError: '搜索结果读取失败，请重试。' })
    }
  },
  // 会话失效后不保留关键词、标签或上一账号结果。
  resetSearch() {
    this.tagsReady = false
    this.tagsRead = null
    this.setData({
      query: '', tag: '', tags: [], notes: [], heading: '最近记录', folders: baseFolders, folderIndex: 0,
      emptyText: '还没有笔记。', loading: false, loadError: ''
    })
  }
})

const { request, requireSession } = require('../../api')
const { presentNote } = require('../../domain/note-view')

Page({
  data: {
    query: '', tag: '', tags: [], notes: [], heading: '最近记录',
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
    this.setData({ query: '', tag: '' })
    return this.loadResults()
  },
  chooseTag(event) {
    if (!requireSession()) return
    const tag = event.currentTarget.dataset.tag
    this.setData({ tag: this.data.tag === tag ? '' : tag })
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
    this.setData({ notes: [], loadError: '', loading: true, heading: query || tag ? '搜索结果' : '最近记录' })
    try {
      let all
      if (!this.tagsReady) {
        // 输入发生在首次读取期间时，共用同一请求获取完整标签。
        if (!this.tagsRead) this.tagsRead = request({ path: '/api/notes', data: { sort: 'newest' } })
        all = (await this.tagsRead).notes
        if (sequence !== this.searchSequence) return
        const tags = [...new Set(all.map((note) => note.tag).filter(Boolean))]
        tag = tags.includes(tag) ? tag : ''
        this.setData({ tag, tags })
        this.tagsReady = true
        this.tagsRead = null
      }
      const filtering = Boolean(query || tag)
      const notes = !filtering && all ? all : (await request({
        path: '/api/notes',
        data: { sort: 'newest', query, tag }
      })).notes
      if (sequence !== this.searchSequence) return
      this.setData({
        notes: notes.map((note) => presentNote(note, query)),
        heading: filtering ? `找到 ${notes.length} 条笔记` : '最近记录',
        emptyText: filtering ? '没找到匹配的笔记，试试其他关键词或标签。' : '还没有笔记。',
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
      query: '', tag: '', tags: [], notes: [], heading: '最近记录',
      emptyText: '还没有笔记。', loading: false, loadError: ''
    })
  }
})

const { request, requireSession, ensureSession, login, getSession, showError, apiBase, draftAccountIds } = require('../../api')
const { presentNote } = require('../../domain/note-view')
const { syncAll } = require('../../domain/account-store')

// 只保留展示顺序和索引，筛选时不向视图层重复发送整份笔记。
function visibleRows(notes, scope) {
  return notes.map(({ id, pinned }, index) => ({ id, index, pinned }))
    .filter((row) => scope === 'all' || row.pinned)
}

Page({
  data: {
    notes: [],
    drafts: [],
    visible: [],
    scope: 'all',
    guest: false,
    sort: 'newest',
    loading: true,
    loadError: '',
    sorting: false,
    connecting: false,
    connectError: '',
    claimPending: false,
    privacyOpen: false
  },
  // 进入笔记库才联网，保持手边首屏可离线使用。
  onShow() {
    if (getSession()) {
      this.setData({ connectError: '', claimPending: false })
      return this.loadNotes()
    }
    return this.connect()
  },
  onUnload() {
    this.unloaded = true
  },
  // 自动建立游客会话；失败时留在当前页，保留底部栏和重试入口。
  async connect() {
    if (this.connecting) return
    this.connecting = true
    this.setData({ connecting: true, connectError: '', claimPending: false, loading: true, loadError: '', notes: [], visible: [], drafts: [], scope: 'all' })
    try {
      await ensureSession()
      if (this.unloaded || !getSession()) return
      this.connecting = false
      this.setData({ connecting: false, connectError: '', claimPending: false })
      await this.loadNotes()
    } catch (error) {
      if (!this.unloaded) {
        this.setData({
          notes: [],
          loading: false,
          connectError: error.message || '网络请求失败',
          claimPending: error.code === 'GUEST_CLAIM_PENDING'
        })
      }
    } finally {
      this.connecting = false
      if (!this.unloaded) this.setData({ connecting: false })
    }
  },
  retryConnect() {
    return this.connect()
  },
  // 上次认领没有收到结果时，只能用原微信账号重试。
  async claim() {
    if (!this.data.claimPending || this.data.connecting) return
    if (!apiBase()) {
      this.setData({ connectError: '服务地址尚未配置，暂时无法登录。' })
      return
    }
    this.setData({ connecting: true, connectError: '' })
    try {
      await login()
      // 笔记和账本已在服务器认领，手边卡片仍需补传本机数据。
      void syncAll(wx)
      if (!this.unloaded) {
        this.setData({ claimPending: false, connectError: '' })
        await this.loadNotes()
      }
    } catch (error) {
      if (!this.unloaded) this.setData({ connectError: error.message || '登录失败，请重试。', claimPending: true })
    } finally {
      if (!this.unloaded) this.setData({ connecting: false })
    }
  },
  openPrivacy() {
    const show = () => this.setData({ privacyOpen: !this.data.privacyOpen })
    if (typeof wx.openPrivacyContract === 'function') wx.openPrivacyContract({ fail: show })
    else show()
  },
  // 返回列表时重新读取账号排序，保持服务器返回的置顶顺序。
  async loadNotes(savedSort) {
    const read = (this.notesRead || 0) + 1
    this.notesRead = read
    if (!requireSession()) {
      this.setData({
        notes: [],
        drafts: [],
        visible: [],
        sort: 'newest',
        loading: false,
        loadError: '',
        connectError: this.data.connectError || '请先连接笔记服务。'
      })
      return
    }
    this.loadDrafts()
    this.setData({ loading: true, loadError: '' })
    try {
      const sort = savedSort || (await request({ path: '/api/settings' })).sort
      if (this.unloaded || read !== this.notesRead || !requireSession()) return
      const { notes } = await request({ path: '/api/notes', data: { sort } })
      if (this.unloaded || read !== this.notesRead || !getSession()) return
      this.setData({
        sort, guest: getSession().kind === 'guest',
        notes: notes.map((note) => presentNote(note)),
        visible: visibleRows(notes, this.data.scope)
      })
    } catch (error) {
      if (!this.unloaded && read === this.notesRead) {
        this.setData({ visible: [] })
        this.setData(error.status === 401 ? {
          notes: [],
          drafts: [],
          loadError: '',
          connectError: '登录状态已失效，请重试连接。'
        } : {
          notes: [],
          loadError: '笔记读取失败，请重试。'
        })
      }
    } finally {
      if (!this.unloaded && read === this.notesRead) this.setData({ loading: false })
    }
  },
  retry() {
    return this.loadNotes()
  },
  // 只读取当前有效会话及已认领游客的草稿，不将正文传给列表。
  loadDrafts() {
    try {
      const { keys } = wx.getStorageInfoSync()
      const drafts = []
      for (const owner of draftAccountIds()) {
        const prefix = `luobi.editor.v1:${encodeURIComponent(owner)}:`
        for (const key of keys.filter(item => item.startsWith(prefix))) {
          const suffix = key.slice(prefix.length)
          if (suffix !== 'new' && !suffix.startsWith('note:')) continue
          const draft = wx.getStorageSync(key)
          if (!draft || !draft.form) continue
          const id = suffix === 'new' ? '' : decodeURIComponent(suffix.slice(5))
          drafts.push({
            key, id, owner, label: draft.form.title?.trim() || (id || draft.base ? '未命名笔记' : '未命名新笔记'),
            updatedAt: draft.draftedAt || 0
          })
        }
      }
      drafts.sort((a, b) => b.updatedAt - a.updatedAt)
      this.setData({ drafts })
    } catch (_) {
      this.setData({ drafts: [] })
    }
  },
  continueDraft(event) {
    if (!requireSession()) return
    const draft = this.data.drafts.find(item => item.key === event.currentTarget.dataset.key)
    if (!draft || !draftAccountIds().includes(draft.owner)) return
    wx.navigateTo({ url: `/pages/editor/editor?id=${encodeURIComponent(draft.id)}&draftOwner=${encodeURIComponent(draft.owner)}` })
  },
  // 置顶筛选不修改服务器排序；搜索使用独立页面，返回保留当前筛选。
  filterNotes(event) {
    const scope = event.currentTarget.dataset.scope
    this.setData({ scope, visible: visibleRows(this.data.notes, scope) })
  },
  openSearch() {
    if (requireSession()) wx.navigateTo({ url: '/pages/search/search' })
  },
  // 新建和打开编辑器前均需确认会话仍有效。
  create() {
    if (!requireSession()) return
    this.setData({ scope: 'all', visible: visibleRows(this.data.notes, 'all') })
    wx.navigateTo({ url: '/pages/editor/editor' })
  },
  openNote(event) {
    if (!requireSession() || this.data.loading || this.data.loadError) return
    wx.navigateTo({ url: `/pages/editor/editor?id=${encodeURIComponent(event.detail.id)}` })
  },
  // 排序是账号设置；写入失败时重新读取，不用本地顺序假装成功。
  async toggleSort() {
    if (!requireSession() || this.data.loading || this.data.loadError || this.data.sorting) return
    this.setData({ sorting: true })
    const sort = this.data.sort === 'newest' ? 'oldest' : 'newest'
    try {
      const settings = await request({ path: '/api/settings', method: 'PUT', data: { sort } })
      if (!this.unloaded) {
        this.setData({ sort: settings.sort })
        await this.loadNotes(settings.sort)
      }
    } catch (error) {
      if (this.unloaded) return
      if (error.status === 401) {
        this.notesRead = (this.notesRead || 0) + 1
        this.setData({ notes: [], visible: [], drafts: [], sort: 'newest', loading: false, loadError: '' })
        return
      }
      showError('无法切换排序', error)
      await this.loadNotes()
    } finally {
      if (!this.unloaded) this.setData({ sorting: false })
    }
  }
})

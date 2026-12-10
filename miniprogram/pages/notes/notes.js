const { request, requireSession, ensureSession, login, getSession, showError, apiBase } = require('../../api')
const { presentNote } = require('../../domain/note-view')

Page({
  data: {
    notes: [],
    sort: 'newest',
    loading: true,
    loadError: '',
    sorting: false,
    connecting: false,
    connectError: '',
    claimPending: false,
    privacyOpen: false
  },
  // 笔记页本身是底部栏首页；没有会话时先在本页连接，不跳到无底栏页面。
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
    this.setData({ connecting: true, connectError: '', claimPending: false, loading: true, loadError: '' })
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
        sort: 'newest',
        loading: false,
        loadError: '',
        connectError: this.data.connectError || '请先连接笔记服务。'
      })
      return
    }
    this.setData({ loading: true, loadError: '' })
    try {
      const sort = savedSort || (await request({ path: '/api/settings' })).sort
      if (this.unloaded || read !== this.notesRead || !requireSession()) return
      const { notes } = await request({ path: '/api/notes', data: { sort } })
      if (!this.unloaded && read === this.notesRead) this.setData({ sort, notes: notes.map((note) => presentNote(note)) })
    } catch (error) {
      if (!this.unloaded && read === this.notesRead) {
        this.setData(error.status === 401 ? {
          notes: [],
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
  // 新建和打开编辑器前均需确认会话仍有效。
  create() {
    if (!requireSession()) return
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
        this.setData({ notes: [], sort: 'newest', loading: false, loadError: '' })
        return
      }
      showError('无法切换排序', error)
      await this.loadNotes()
    } finally {
      if (!this.unloaded) this.setData({ sorting: false })
    }
  }
})

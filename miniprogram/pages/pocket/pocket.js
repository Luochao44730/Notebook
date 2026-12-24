const {
  kinds, parse, makeCard, cardView, toNote, readCards, writeCards,
  readFavorites, writeFavorites, favoriteFrom
} = require('../../domain/pocket')
const { ensureSession, getSession, request } = require('../../api')
const accountStore = require('../../domain/account-store')
const accountView = require('../../domain/account-view')
const syncKinds = ['pocket', 'favorites']

// 保存或取消时一起清空预览和输入状态。
const emptyInput = { text: '', editing: '', mode: 'auto', hint: '', focus: false }

Page({
  data: {
    ...emptyInput,
    kinds,
    shelf: 'active',
    activeCount: 0,
    historyCount: 0,
    cards: [],
    favorites: [],
    favoriteError: false,
    query: '',
    display: '',
    error: '',
    readFailed: false,
    busy: false,
    syncLabel: '仅在本机',
    syncStatus: 'device',
    examples: ['取件码 03-0128', '停车 B2 C区 018', '清单：牛奶、鸡蛋、面包']
  },
  // 先读本机副本，同步完成后刷新列表，不覆盖正在编辑的卡片。
  onShow() {
    accountView.watch(this, wx, syncKinds, changed => {
      if (changed) {
        this.records = null
        this.setData({ ...emptyInput, shelf: 'active', query: '', display: '' })
      }
      this.loadCards(!changed)
      this.loadFavorites()
    })
  },
  retrySync() { return accountView.retry(this, wx, syncKinds) },
  // 常用模板读失败不会阻塞普通卡片，也不会被空列表覆盖。
  loadFavorites() {
    try {
      const saved = readFavorites(wx)
      this.setData({ favorites: saved.map(({ id, name }) => ({ id, name })), favoriteError: false })
    } catch (_) {
      this.setData({ favorites: [], favoriteError: true })
    }
  },
  loadCards(preserveError = false) {
    try {
      const saved = readCards(wx)
      const incoming = this.records && saved.length > this.records.length
      this.records = saved
      const error = preserveError === true && !this.data.readFailed ? this.data.error : ''
      this.render({ readFailed: false, error, ...(incoming ? { shelf: 'active', query: '' } : {}) })
    } catch (_) {
      this.records = null
      this.setData({ readFailed: true, error: '本机卡片读取失败，请重试' })
    }
  },
  onHide() {
    accountView.stop(this)
    this.closeDisplay()
  },
  onUnload() { accountView.stop(this) },
  // 只在本机筛选，搜索词和预览不会发送给账号笔记的搜索接口。
  render(change = {}) {
    const { shelf, query } = { ...this.data, ...change }
    const term = query.trim().toLowerCase()
    const activeCount = this.records.filter((card) => !card.archived).length
    const cards = this.records
      .filter((card) => card.archived === (shelf === 'history') && card.text.toLowerCase().includes(term))
      .map((card) => {
        // 原始通知只在编辑时送进输入框，避免整条短信出现在取件卡片上。
        const { id, kind, name, value, items, remaining, archived } = cardView(card)
        return {
          id, kind, name, remaining, archived,
          value: kind === 'list' ? '' : value,
          items: items.map((item, key) => ({ ...item, key }))
        }
      })
    this.setData({ ...change, activeCount, historyCount: this.records.length - activeCount, cards })
  },
  // 先写入再替换页面数据，所有操作都不静默淘汰旧卡片。
  commit(records, change = {}, expected = this.records) {
    if (this.syncOwner !== accountStore.scope(wx)) return false
    try {
      writeCards(wx, records, expected)
    } catch (error) {
      this.setData({ error: error.message })
      wx.showToast({ title: error.message, icon: 'none' })
      return false
    }
    this.records = records
    this.render({ error: '', ...change })
    return true
  },
  switchShelf(event) {
    this.render({ shelf: event.currentTarget.dataset.shelf, query: '' })
  },
  search(event) {
    this.render({ query: event.detail.value })
  },
  // 保留原始文本并预览识别结果，选择器可随时纠正。
  compose(text, mode) {
    const { name, lines, value, kind } = parse(text, mode)
    const detail = kind === 'list' ? `${lines.length} 项` : kind === 'text' ? '' : value
    this.setData({
      text, mode,
      hint: text.trim() ? [name, detail].filter(Boolean).join(' · ') : '',
      error: ''
    })
  },
  input(event) {
    this.compose(event.detail.value, this.data.mode)
  },
  selectKind(event) {
    this.compose(this.data.text, event.currentTarget.dataset.kind)
  },
  example(event) {
    if (this.data.text) {
      wx.showToast({ title: '请先保存或清空输入', icon: 'none' })
      return
    }
    this.compose(event.currentTarget.dataset.text, 'auto')
  },
  cancelEdit() {
    this.setData({ ...emptyInput, error: '' })
  },
  save() {
    if (this.data.busy || !this.records) return
    const { editing, text, mode } = this.data
    const previous = this.records.find((item) => item.id === editing)
    if (editing && JSON.stringify(previous) !== this.editBase) {
      this.setData({ error: '这张卡已在其他设备修改或删除，请取消后重新打开。' })
      return
    }
    try {
      const card = makeCard(text, mode, editing || undefined, previous)
      this.commit([card, ...this.records.filter((item) => item.id !== card.id)], {
        ...emptyInput, shelf: 'active', query: ''
      })
    } catch (error) {
      this.setData({ error: error.message })
    }
  },
  // 弹窗和列表都按稳定 ID 找卡片，搜索或重排不影响目标。
  target(event) {
    const id = event.currentTarget.dataset.id
    if (this.syncOwner !== accountStore.scope(wx)) return undefined
    return this.records && this.records.find((card) => card.id === id)
  },
  edit(event) {
    const card = this.target(event)
    if (!card || this.data.busy) return
    if (this.data.text || this.data.editing) {
      wx.showToast({ title: '请先处理正在写的内容', icon: 'none' })
      return
    }
    this.compose(card.text, card.kind)
    this.editBase = JSON.stringify(card)
    this.setData({ editing: card.id, focus: true })
    wx.pageScrollTo({ scrollTop: 0, duration: 200 })
  },
  toggle(event) {
    const card = this.target(event)
    if (!card || card.archived || this.data.busy || this.data.editing === card.id) return
    const index = Number(event.currentTarget.dataset.index)
    const checked = card.checked.map((done, i) => i === index ? !done : done)
    this.commit(this.records.map((item) => item === card ? { ...item, checked, revision: item.revision + 1 } : item))
  },
  // 亮码不附带原通知中的姓名、电话等信息。
  enlarge(event) {
    const card = this.target(event)
    if (card && (card.kind === 'code' || card.kind === 'park')) {
      this.setData({ display: cardView(card).value })
    }
  },
  closeDisplay() {
    this.setData({ display: '' })
  },
  copy(event) {
    const card = this.target(event)
    if (!card) return
    wx.setClipboardData({
      data: cardView(card).value,
      fail: () => wx.showToast({ title: '复制失败', icon: 'none' })
    })
  },
  // 收起不是删除；恢复保留进度，再用一份则创建独立的空勾选清单。
  archive(event) {
    const card = this.target(event)
    if (!card || this.data.busy || this.data.editing === card.id) return
    const next = { ...card, archived: !card.archived }
    if (this.commit([next, ...this.records.filter((item) => item !== card)])) {
      wx.showToast({ title: next.archived ? '已收起，可恢复' : '已放回手边', icon: 'none' })
    }
  },
  reuse(event) {
    const card = this.target(event)
    if (!card || this.data.busy) return
    const fresh = makeCard(card.text, card.kind)
    this.commit([fresh, ...this.records], { shelf: 'active', query: '' })
  },
  // 收藏的是清单结构，创建副本时才写入一张新的未勾选卡。
  saveFavorite(event) {
    const card = this.target(event)
    if (!card || card.kind !== 'list' || this.data.busy) return
    const owner = accountStore.scope(wx)
    const name = cardView(card).items[0].text.slice(0, 24)
    wx.showModal({
      title: '存为常用清单', editable: true, content: name,
      placeholderText: '例如：每周采购', confirmText: '保存', confirmColor: '#993e30',
      success: ({ confirm, content }) => {
        if (!confirm || accountStore.scope(wx) !== owner) return
        try {
          const template = favoriteFrom(card.text, (content || '').trim())
          writeFavorites(wx, [template, ...readFavorites(wx)])
          this.loadFavorites()
          wx.showToast({ title: '已存到常用清单', icon: 'none' })
        } catch (error) {
          wx.showToast({ title: error.message || '常用清单保存失败', icon: 'none' })
        }
      }
    })
  },
  useFavorite(event) {
    if (!this.records || this.data.busy || this.syncOwner !== accountStore.scope(wx)) return
    try {
      const template = readFavorites(wx).find(item => item.id === event.currentTarget.dataset.id)
      if (template && this.commit([makeCard(template.text, 'list'), ...this.records], { shelf: 'active', query: '' })) {
        wx.showToast({ title: '已创建清单', icon: 'none' })
      }
    } catch (_) {
      wx.showToast({ title: '常用清单读取失败', icon: 'none' })
    }
  },
  removeFavorite(event) {
    const id = event.currentTarget.dataset.id
    const owner = accountStore.scope(wx)
    wx.showModal({
      title: '移除常用清单？', content: '已经生成的卡片不受影响。', confirmText: '移除',
      success: ({ confirm }) => {
        if (!confirm || accountStore.scope(wx) !== owner) return
        try {
          writeFavorites(wx, readFavorites(wx).filter(item => item.id !== id))
          this.loadFavorites()
        } catch (_) {
          wx.showToast({ title: '常用清单移除失败', icon: 'none' })
        }
      }
    })
  },
  remove(event) {
    const card = this.target(event)
    if (!card || this.data.busy || this.data.editing === card.id) return
    wx.showModal({
      title: '删除本机卡片？',
      content: '删除后无法恢复。已转存的笔记不受影响。',
      confirmText: '删除',
      confirmColor: '#993e30',
      success: ({ confirm }) => {
        if (confirm && !this.data.busy && JSON.stringify(this.target(event)) === JSON.stringify(card)) {
          this.commit(this.records.filter((item) => item.id !== card.id))
        }
      }
    })
  },
  // 不在输入、切页、登录或收起时上传；只发送用户确认的单张快照。
  transfer(event) {
    const card = this.target(event)
    if (!card || this.data.busy || this.data.editing === card.id) return
    const scope = accountStore.scope(wx)
    wx.showModal({
      title: '存为笔记？',
      content: '这张卡的完整原文和清单将上传到当前账号的收件箱。未登录时使用游客身份。成功后本机卡片会收起。',
      confirmText: '存为笔记',
      confirmColor: '#993e30',
      success: async ({ confirm }) => {
        if (!confirm || this.data.busy || !this.records) return
        if (!this.records.some((item) => item.id === card.id && item.revision === card.revision)) return
        this.setData({ busy: true, error: '' })
        try {
          const owner = await ensureSession()
          const current = getSession()
          if (!owner || !current || owner.accountId !== current.accountId || accountStore.scope(wx) !== scope) throw new Error('账号已切换，请重试')
          const result = await request({ path: '/api/notes', method: 'POST', data: toNote(card) })
          if (!result.saved || !result.note || !result.note.id) throw new Error('未收到保存确认')
          if (accountStore.scope(wx) !== scope) return
          // 等待网络时，编辑页可能新带出一份清单。只收起刚刚确认的那一版。
          const latest = readCards(wx)
          const remaining = latest.filter((item) => item.id !== card.id || item.revision !== card.revision)
          if (remaining.length === latest.length) return
          if (this.commit([{ ...card, archived: true }, ...remaining], {}, latest)) {
            wx.showToast({ title: result.replayed ? '已转存过此版本' : '已存为笔记', icon: 'none' })
          } else {
            this.setData({ error: '已存为笔记，本机收起失败' })
          }
        } catch (error) {
          this.setData({ error: `未确认转存，本机卡片保留。${error.message || '请稍后重试'}` })
          wx.showToast({ title: '未确认转存，卡片已保留', icon: 'none' })
        } finally {
          this.setData({ busy: false })
        }
      }
    })
  },
  more(event) {
    const card = this.target(event)
    if (!card || this.data.busy) return
    const scope = accountStore.scope(wx)
    const actions = card.archived ? [] : [['修改', 'edit']]
    if (card.kind === 'list') actions.push(['存为常用清单', 'saveFavorite'])
    actions.push(['复制原文', 'copyOriginal'], ['存为笔记', 'transfer'], ['删除本机卡片', 'remove'])
    wx.showActionSheet({
      itemList: actions.map(([name]) => name),
      success: ({ tapIndex }) => {
        if (accountStore.scope(wx) === scope) this[actions[tapIndex][1]](event)
      }
    })
  },
  copyOriginal(event) {
    const card = this.target(event)
    if (card) wx.setClipboardData({ data: card.text })
  }
})

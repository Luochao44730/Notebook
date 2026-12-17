const { kinds, parse, makeCard, cardView, toNote, readCards, writeCards } = require('../../domain/pocket')
const { ensureSession, getSession, request } = require('../../api')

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
    query: '',
    display: '',
    error: '',
    readFailed: false,
    busy: false,
    examples: ['取件码 03-0128', '停车 B2 C区 018', '清单：牛奶、鸡蛋、面包']
  },
  // 启动无需网络或读取剪贴板，读失败时禁止用空数组覆盖原记录。
  onShow() {
    this.loadCards()
  },
  loadCards() {
    try {
      const saved = readCards(wx)
      const incoming = this.records && saved.length > this.records.length
      this.records = saved
      this.render({ readFailed: false, error: '', ...(incoming ? { shelf: 'active', query: '' } : {}) })
    } catch (_) {
      this.records = null
      this.setData({ readFailed: true, error: '本机卡片读取失败，请重试' })
    }
  },
  onHide() {
    this.closeDisplay()
  },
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
  commit(records, change = {}) {
    try {
      writeCards(wx, records)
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
    return this.records.find((card) => card.id === id)
  },
  edit(event) {
    const card = this.target(event)
    if (!card || this.data.busy) return
    if (this.data.text || this.data.editing) {
      wx.showToast({ title: '请先处理正在写的内容', icon: 'none' })
      return
    }
    this.compose(card.text, card.kind)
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
  remove(event) {
    const card = this.target(event)
    if (!card || this.data.busy || this.data.editing === card.id) return
    wx.showModal({
      title: '删除本机卡片？',
      content: '删除后无法恢复。已转存的笔记不受影响。',
      confirmText: '删除',
      confirmColor: '#993e30',
      success: ({ confirm }) => {
        if (confirm && !this.data.busy) this.commit(this.records.filter((item) => item.id !== card.id))
      }
    })
  },
  // 不在输入、切页、登录或收起时上传；只发送用户确认的单张快照。
  transfer(event) {
    const card = this.target(event)
    if (!card || this.data.busy || this.data.editing === card.id) return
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
          if (!owner || !current || owner.accountId !== current.accountId) throw new Error('账号已切换，请重试')
          const result = await request({ path: '/api/notes', method: 'POST', data: toNote(card) })
          if (!result.saved || !result.note || !result.note.id) throw new Error('未收到保存确认')
          // 等待网络时，编辑页可能新带出一份清单。只收起刚刚确认的那一版。
          const latest = readCards(wx)
          const remaining = latest.filter((item) => item.id !== card.id || item.revision !== card.revision)
          if (remaining.length === latest.length) return
          if (this.commit([{ ...card, archived: true }, ...remaining])) {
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
    const actions = card.archived ? [] : [['修改', 'edit']]
    actions.push(['复制原文', 'copyOriginal'], ['存为笔记', 'transfer'], ['删除本机卡片', 'remove'])
    wx.showActionSheet({
      itemList: actions.map(([name]) => name),
      success: ({ tapIndex }) => this[actions[tapIndex][1]](event)
    })
  },
  copyOriginal(event) {
    const card = this.target(event)
    if (card) wx.setClipboardData({ data: card.text })
  }
})

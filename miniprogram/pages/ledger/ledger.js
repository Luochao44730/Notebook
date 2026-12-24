const { categories, dateOf, monthOf, money, entryFrom, summarize } = require('../../domain/ledger')
const { getSession, ensureSession, request, draftAccountIds } = require('../../api')
const { loadRecords, submitRecords, migrateLegacy } = require('../../domain/ledger-cloud')
const pageSize = 40
const clearFilter = { filterType: '', filterCategory: '', query: '' }

// 新账默认今天的餐饮支出。复用只预填内容，不沿用原流水的编号和日期。
function form(row, editing = false) {
  const type = row ? row.type : 'expense'
  return {
    type, categories: categories[type], category: row ? row.category : categories[type][0],
    date: editing ? row.date : dateOf(), amount: row ? money(row.cents) : '',
    memo: row ? row.memo : '', editing: editing ? row.id : '', error: ''
  }
}

Page({
  data: {
    ...form(),
    ...clearFilter,
    today: dateOf(), currentMonth: monthOf(), month: monthOf(),
    view: 'details', days: [], count: 0, readFailed: false, loading: true,
    busy: false, awaiting: false, legacyError: '',
    tabs: [
      { id: 'details', name: '明细' },
      { id: 'expense', name: '支出分类' },
      { id: 'income', name: '收入分类' }
    ]
  },
  // 账本和笔记共用已验证的游客或微信会话，首次打开才联网。
  onShow() {
    const today = dateOf()
    const currentMonth = monthOf(today)
    const idle = !this.data.amount && !this.data.memo && !this.data.editing
    const date = idle && this.data.date === this.data.today ? today : this.data.date
    const month = this.data.month === this.data.currentMonth ? currentMonth : this.data.month
    this.setData({ today, currentMonth, date, month })
    return this.loadLedger()
  },
  onUnload() { this.unloaded = true },
  stillOwner(owner) { return Boolean(owner) && !this.unloaded && getSession()?.accountId === owner },
  // 会话切换时不保留上一个账号的表单或已经读到的账目。
  clearAccount(change = {}) {
    this.owner = null
    this.rows = []
    this.records = null
    this.editBase = null
    this.attempt = null
    this.refresh(this.data.month, {
      ...form(), ...clearFilter, busy: false, awaiting: false, legacyError: '', ...change
    })
  },
  async loadLedger() {
    if (this.reading || this.data.busy) return
    this.reading = true
    this.setData({ loading: true })
    if (!this.stillOwner(this.owner)) this.clearAccount()
    try {
      const session = getSession() || await ensureSession()
      const owner = session?.accountId
      if (!owner || !this.stillOwner(owner)) throw new Error('暂时无法连接，请重试。')
      this.owner = owner
      const records = await loadRecords(request)
      if (!this.stillOwner(owner)) return
      let legacyError = ''
      try {
        const owners = draftAccountIds()
        await migrateLegacy(wx, request, owners[0] === owner ? owners : [owner], records, () => this.stillOwner(owner))
      } catch (error) {
        legacyError = error.message || '旧账目暂未迁移'
      }
      if (!this.stillOwner(owner)) return
      this.records = records
      this.applyRecords(this.data.month, { legacyError, readFailed: false, connectionError: '' }, this.limit || pageSize)
    } catch (error) {
      if (this.unloaded) return
      this.setData({ readFailed: !this.records, connectionError: error.message || '暂时连不上账本' })
    } finally {
      this.reading = false
      if (!this.unloaded) {
        if (this.owner && !this.stillOwner(this.owner)) {
          this.clearAccount({ readFailed: true, connectionError: '会话已切换，请重新连接。' })
        }
        this.setData({ loading: false })
      }
    }
  },
  applyRecords(month, change, limit) {
    // 与读取接口的编号顺序一致，避免保存后与重开时同日账目跳动。
    this.rows = [...this.records.values()].map(item => item.value).filter(Boolean)
      .sort((a, b) => a.id === b.id ? 0 : a.id > b.id ? -1 : 1)
    this.refresh(month, change, limit)
  },
  // 选择统计月份不改录入日期，保存后自动跳到这笔账的发生月。
  refresh(month, change = {}, limit = pageSize) {
    this.limit = limit
    const { filterType, filterCategory, query } = { ...this.data, ...change }
    this.setData({ month, ...summarize(this.rows || [], month, limit, {
      type: filterType, category: filterCategory, query
    }), ...change })
  },
  chooseMonth(event) {
    const month = event.detail.value
    if (month <= this.data.currentMonth && monthOf(month) === month) this.refresh(month)
  },
  thisMonth() {
    this.refresh(this.data.currentMonth)
  },
  showMore() {
    this.refresh(this.data.month, {}, this.limit + pageSize)
  },
  chooseView(event) {
    this.refresh(this.data.month, { ...clearFilter, view: event.currentTarget.dataset.value })
  },
  // 从分类占比进入对应流水；备注只在所选月的匹配流水内搜索。
  drillDown(event) {
    this.refresh(this.data.month, { view: 'details', filterType: this.data.view,
      filterCategory: event.currentTarget.dataset.category, query: '' })
  },
  searchMemo(event) {
    this.refresh(this.data.month, { query: event.detail.value })
  },
  resetFilter() {
    this.refresh(this.data.month, clearFilter)
  },
  // 切换方向只替换分类，不清空已输入的金额、日期和备注。
  chooseType(event) {
    if (this.data.busy || this.attempt) return
    const type = event.currentTarget.dataset.value
    if (type === this.data.type) return
    this.setData({ type, categories: categories[type], category: categories[type][0] })
  },
  chooseCategory(event) {
    if (this.data.busy || this.attempt) return
    this.setData({ category: event.currentTarget.dataset.value })
  },
  chooseDate(event) {
    if (this.data.busy || this.attempt) return
    this.setData({ date: event.detail.value, error: '' })
  },
  inputAmount(event) {
    if (this.data.busy || this.attempt) return
    this.setData({ amount: event.detail.value, error: '' })
  },
  inputMemo(event) {
    if (this.data.busy || this.attempt) return
    this.setData({ memo: event.detail.value })
  },
  clearForm() {
    if (this.data.busy || this.attempt) return
    this.editBase = null
    this.setData(form())
  },
  // 未确认的请求只保留在页面内存。重试提交同一编号和版本，不会重复入账。
  async commit(attempt = this.attempt) {
    const owner = this.owner
    if (!attempt || this.reading || this.data.busy || !this.stillOwner(owner)) return
    this.attempt = attempt
    this.setData({ busy: true, awaiting: true, error: '' })
    try {
      const [result] = await submitRecords(request, [attempt.record])
      if (!this.stillOwner(owner)) return
      this.attempt = null
      this.records.set(result.id, result)
      if (result.conflict) {
        this.editBase = null
        this.applyRecords(this.data.month, { ...form(), error: '这笔账已在其他设备修改或删除，请重新打开。' })
        return
      }
      this.editBase = null
      this.applyRecords(attempt.month, attempt.change)
      wx.showToast({ title: attempt.message, icon: 'success' })
    } catch (error) {
      if (!this.stillOwner(owner)) return
      if ([400, 413, 422].includes(error.status)) this.attempt = null
      this.setData({ error: this.attempt ? '服务器尚未确认，请联网后重试。' : error.message })
    } finally {
      if (this.stillOwner(owner)) this.setData({ busy: false, awaiting: Boolean(this.attempt) })
      else if (!this.unloaded && this.owner === owner) {
        this.clearAccount({ readFailed: true, connectionError: '会话已切换，请重新连接。' })
      }
    }
  },
  save() {
    if (this.attempt) return this.commit()
    if (!this.records || !this.data.amount || this.data.busy || !this.stillOwner(this.owner)) return
    let entry
    try {
      entry = entryFrom(this.data)
    } catch (error) {
      this.setData({ error: error.message })
      return
    }
    const editing = this.data.editing
    // 云端刷新后不把打开表单时看到的旧账目静默覆盖到另一台设备上。
    const version = this.records.get(entry.id)?.version || 0
    if (editing && (version !== this.editBase || !this.records.get(entry.id)?.value)) {
      this.setData({ error: '这笔账已在其他设备修改或删除，请取消后重新打开。' })
      return
    }
    return this.commit({
      record: { id: entry.id, version, value: entry },
      month: monthOf(entry.date),
      change: { ...form(), ...clearFilter, view: 'details' },
      message: editing ? '已修改' : '已记一笔'
    })
  },
  // 操作仅按稳定 ID 定位。修改和复用都需要用户再次点保存。
  actions(event) {
    if (this.data.busy || this.attempt || !this.stillOwner(this.owner)) return
    const row = this.rows.find(item => item.id === event.currentTarget.dataset.value)
    if (!row) return
    const owner = this.owner
    const version = this.records.get(row.id).version
    wx.showActionSheet({
      itemList: ['再记一笔', '修改', '删除'],
      success: ({ tapIndex }) => {
        if (!this.stillOwner(owner) || this.data.busy || this.attempt) return
        if (tapIndex === 2) return this.remove(row, version)
        if (this.data.editing || this.data.amount || this.data.memo) {
          wx.showToast({ title: '请先保存或清空正在填写的账目', icon: 'none' })
          return
        }
        this.editBase = tapIndex === 1 ? version : null
        this.setData(form(row, tapIndex === 1))
        wx.pageScrollTo({ scrollTop: 0, duration: 180 })
      }
    })
  },
  remove(row, version) {
    const owner = this.owner
    wx.showModal({
      title: '删除这笔账？',
      content: `${row.date} · ${row.category} · ${row.type === 'income' ? '收入' : '支出'} ${money(row.cents)} 元。删除后无法恢复。`,
      confirmText: '删除',
      confirmColor: '#993e30',
      success: ({ confirm }) => {
        if (!confirm || !this.stillOwner(owner) || this.data.busy || this.attempt) return
        if (this.records?.get(row.id)?.version !== version) {
          wx.showToast({ title: '这笔账已更新，请重新选择', icon: 'none' })
          return
        }
        const change = this.data.editing === row.id ? form() : { error: '' }
        return this.commit({ record: { id: row.id, version, value: null }, month: this.data.month, change, message: '已删除' })
      }
    })
  }
})

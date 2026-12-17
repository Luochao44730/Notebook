const { categories, dateOf, monthOf, money, entryFrom, readLedger, writeLedger, summarize } = require('../../domain/ledger')
const pageSize = 40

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
    today: dateOf(), currentMonth: monthOf(), month: monthOf(),
    view: 'details', days: [], count: 0, readFailed: false,
    tabs: [
      { id: 'details', name: '明细' },
      { id: 'expense', name: '支出分类' },
      { id: 'income', name: '收入分类' }
    ]
  },
  // 没有笔记会话也能使用。跨天回来只更新空白表单，保留正在补记的日期。
  onShow() {
    const today = dateOf()
    const currentMonth = monthOf(today)
    const idle = !this.data.amount && !this.data.memo && !this.data.editing
    const date = idle && this.data.date === this.data.today ? today : this.data.date
    const month = this.data.month === this.data.currentMonth ? currentMonth : this.data.month
    this.setData({ today, currentMonth, date, month })
    if (!this.rows) this.loadLedger()
    else this.refresh(month)
  },
  loadLedger() {
    try {
      this.rows = readLedger(wx)
      this.refresh(this.data.month, { readFailed: false })
    } catch (_) {
      this.rows = null
      this.setData({ readFailed: true })
    }
  },
  // 选择统计月份不改录入日期，保存后自动跳到这笔账的发生月。
  refresh(month, change = {}, limit = pageSize) {
    this.limit = limit
    this.setData({ month, ...summarize(this.rows, month, limit), ...change })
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
    this.setData({ view: event.currentTarget.dataset.value })
  },
  // 切换方向只替换分类，不清空已输入的金额、日期和备注。
  chooseType(event) {
    const type = event.currentTarget.dataset.value
    if (type === this.data.type) return
    this.setData({ type, categories: categories[type], category: categories[type][0] })
  },
  chooseCategory(event) {
    this.setData({ category: event.currentTarget.dataset.value })
  },
  chooseDate(event) {
    this.setData({ date: event.detail.value, error: '' })
  },
  inputAmount(event) {
    this.setData({ amount: event.detail.value, error: '' })
  },
  inputMemo(event) {
    this.setData({ memo: event.detail.value })
  },
  clearForm() {
    this.setData(form())
  },
  // 持久化成功才更新视图。异常时保留旧合计和输入，供用户直接重试。
  commit(rows, month, change, message) {
    try {
      writeLedger(wx, rows)
    } catch (error) {
      this.setData({ error: error.message })
      wx.showToast({ title: error.message, icon: 'none' })
      return
    }
    this.rows = rows
    this.refresh(month, change)
    wx.showToast({ title: message, icon: 'success' })
  },
  save() {
    if (!this.rows || !this.data.amount) return
    let entry
    try {
      entry = entryFrom(this.data)
    } catch (error) {
      this.setData({ error: error.message })
      return
    }
    const editing = this.data.editing
    const rows = editing ? this.rows.map(row => row.id === editing ? entry : row) : [entry, ...this.rows]
    this.commit(rows, monthOf(entry.date), { ...form(), view: 'details' }, editing ? '已修改' : '已记一笔')
  },
  // 操作仅按稳定 ID 定位。修改和复用都需要用户再次点保存。
  actions(event) {
    const row = this.rows.find(item => item.id === event.currentTarget.dataset.value)
    if (!row) return
    wx.showActionSheet({
      itemList: ['再记一笔', '修改', '删除'],
      success: ({ tapIndex }) => {
        if (tapIndex === 2) return this.remove(row)
        if (this.data.editing || this.data.amount || this.data.memo) {
          wx.showToast({ title: '请先保存或清空正在填写的账目', icon: 'none' })
          return
        }
        this.setData(form(row, tapIndex === 1))
        wx.pageScrollTo({ scrollTop: 0, duration: 180 })
      }
    })
  },
  remove(row) {
    wx.showModal({
      title: '删除这笔账？',
      content: `${row.date} · ${row.category} · ${row.type === 'income' ? '收入' : '支出'} ${money(row.cents)} 元。删除后无法恢复。`,
      confirmText: '删除',
      confirmColor: '#993e30',
      success: ({ confirm }) => {
        if (!confirm) return
        const change = this.data.editing === row.id ? form() : { error: '' }
        this.commit(this.rows.filter(item => item.id !== row.id), this.data.month, change, '已删除')
      }
    })
  }
})

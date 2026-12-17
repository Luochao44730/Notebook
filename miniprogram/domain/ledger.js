const dayjs = require('../vendor/dayjs/dayjs.min.js')

// 账本独立于手边和笔记账号，收支方向由类型决定，金额一律存正整数分。
const KEY = 'luobi.ledger.v1'
const categories = {
  expense: ['餐饮', '交通', '购物', '居家', '娱乐', '医疗', '学习', '其他'],
  income: ['工资', '兼职', '奖金', '理财', '礼金', '其他']
}
const dateOf = value => dayjs(value).format('YYYY-MM-DD')
const monthOf = value => dayjs(value).format('YYYY-MM')

// 按十进制拆解，不把元乘以 100 后四舍五入，防止静默改变输入金额。
function parseAmount(raw) {
  const value = raw.trim()
  if (!/^(?:\d{1,8}(?:\.\d{0,2})?|\.\d{1,2})$/.test(value)) {
    throw new Error('请输入有效金额，整数最多 8 位，小数最多 2 位')
  }
  const [whole, fraction = ''] = value.split('.')
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  if (!cents) throw new Error('金额需要大于 0 元')
  return cents
}

// 汇总也不转回浮点金额，负结余单独处理符号。
function money(cents) {
  const value = Math.abs(cents)
  return `${cents < 0 ? '-' : ''}${Math.floor(value / 100)}.${String(value % 100).padStart(2, '0')}`
}

function validDate(date) {
  return typeof date === 'string' && date >= '1900-01-01' && dayjs(date).isValid() && dateOf(date) === date
}

// 只持久化用户录入字段；编辑和新增走相同的校验。
function entryFrom({ editing, amount, type, category, date, memo }) {
  if (!validDate(date) || date > dateOf()) throw new Error('请选择今天或更早的有效日期')
  if (!categories[type] || !categories[type].includes(category)) throw new Error('请选择收支分类')
  if (memo.length > 80) throw new Error('备注最多 80 字')
  return {
    id: editing || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`,
    type, category, date, memo: memo.trim(), cents: parseAmount(amount)
  }
}

// 读取异常和首次使用分开处理，避免覆盖不能识别的本地流水。
function readLedger(wx) {
  const saved = wx.getStorageSync(KEY)
  if (saved === '' || saved === undefined) return []
  const ids = new Set()
  if (!Array.isArray(saved) || !saved.every(row => {
    if (!row || !row.id || typeof row.id !== 'string' || ids.has(row.id)) return false
    ids.add(row.id)
    return validDate(row.date) && typeof row.memo === 'string' &&
      Number.isSafeInteger(row.cents) && row.cents > 0 && row.cents < 10000000000 &&
      Array.isArray(categories[row.type]) && categories[row.type].includes(row.category)
  })) throw new Error('账本数据无法读取')
  return saved
}

// 整本账一次写入，修改日期跨月时不会出现只从原月扣除的中间状态。
function writeLedger(wx, rows) {
  try {
    wx.setStorageSync(KEY, rows)
  } catch (_) {
    throw new Error('本机保存失败，请检查存储空间后重试')
  }
}

// 分类金额按大小降序排列，占比以同月同方向合计为分母。
function breakdown(totals, sum) {
  return Object.keys(totals).sort((a, b) => totals[b] - totals[a]).map(name => ({
    name, amount: money(totals[name]), percent: Number((totals[name] * 100 / sum).toFixed(1))
  }))
}

// 按发生日而非录入时间归月。明细分批展示，合计与分类始终计算整月。
function summarize(rows, month, limit) {
  const sums = { income: 0, expense: 0 }
  const totals = { income: {}, expense: {} }
  const days = []
  const monthly = rows.filter(row => row.date.startsWith(`${month}-`))
    .sort((a, b) => b.date.localeCompare(a.date))
  monthly.forEach(({ id, date, type, cents, category, memo }, index) => {
    sums[type] += cents
    totals[type][category] = (totals[type][category] || 0) + cents
    if (index >= limit) return
    let day = days[days.length - 1]
    if (!day || day.date !== date) {
      day = { date, label: dayjs(date).format('M月D日'), rows: [] }
      days.push(day)
    }
    day.rows.push({ id, category, memo, type, amount: money(cents) })
  })
  const income = money(sums.income)
  const expense = money(sums.expense)
  const balance = money(sums.income - sums.expense)
  return {
    days, count: monthly.length, hasMore: monthly.length > limit,
    income, expense, balance,
    // 大额或负结余改为每项一行，金额的小数部分不换行。
    stacked: Math.max(income.length, expense.length, balance.length) > 9,
    expenseStats: breakdown(totals.expense, sums.expense),
    incomeStats: breakdown(totals.income, sums.income)
  }
}

module.exports = { categories, dateOf, monthOf, money, entryFrom, readLedger, writeLedger, summarize }

// 手边及笔记编辑页共用账号副本，未登录时使用独立本机记录。
const accountStore = require('./account-store')
const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`
const kinds = [
  { id: 'auto', name: '自动识别' },
  { id: 'code', name: '取件码' },
  { id: 'park', name: '停车位' },
  { id: 'list', name: '清单' },
  { id: 'text', name: '便条' }
]
const parkPrefix = /^(?:停车(?:位|位置|场)?|车位|车停在|停在)[：:\s]*/
const listPrefix = /^(?:购物清单|采购清单|出门清单|清单|待办|要买|买菜)[：:\s]+/

// 只取明确写在取件提示之后的编号，不把电话号码或普通数字猜成取件码。
function pickup(text) {
  const match = /(?:取件码|取货码|取餐码|提货码|取件号|取餐号|凭(?=[^\n]{1,36}(?:取件|取货|取餐|提货)))\s*(?:为|是)?[：:\s【「]*([A-Za-z0-9]+(?:[-－][A-Za-z0-9]+){0,3})(?![A-Za-z0-9－-])/.exec(text)
  if (!match || !/\d/.test(match[1]) || match[1].length > 18 || /^\d{11,}$/.test(match[1].replace(/[-－]/g, ''))) return ''
  return match[1]
}

// 自动模式优先避免误亮敏感数字。普通多段文字不自动拆成购物项。
function detect(text, code) {
  if (/验证码|动态码|密码|口令/.test(text)) return 'text'
  if (code) return 'code'
  if (parkPrefix.test(text) || /^B\d{1,2}[-\s]+[A-Z]?(?:区)?[-\s]*\d{1,5}$/i.test(text)) return 'park'
  if (listPrefix.test(text) || /^[*-] .+\n[*-] /.test(text)) return 'list'
  return 'text'
}

// 每行一个项目，也接受从聊天复制的顿号或逗号分隔清单。
function parse(text, mode = 'auto') {
  const raw = text.trim()
  const code = pickup(raw)
  const kind = mode === 'auto' ? detect(raw, code) : mode
  const name = kinds.find((item) => item.id === kind).name
  let value = raw
  let lines = []
  if (kind === 'park') value = raw.replace(parkPrefix, '').trim() || raw
  if (kind === 'code') value = code || raw
  if (kind === 'list') {
    const content = raw.replace(listPrefix, '')
    // 显式项目符号优先按行分隔，保留待办原文里的逗号。
    lines = content.split(/^[*-]\s/.test(content) ? /\n/ : /[\n、,，;；]+/)
      .map((line) => line.trim().replace(/^[*-]\s+/, '')).filter(Boolean)
  }
  return { kind, name, value, lines }
}

// 编辑清单时按同名项目的出现顺序保留勾选，不把旧下标套到新项目。
function makeCard(text, mode, id = newId(), previous) {
  const { kind, lines, value } = parse(text, mode)
  if (!text.trim()) throw new Error('请先写点内容')
  if (text.length > 1000) throw new Error('手边最多写 1000 字')
  if (kind === 'list' && (!lines.length || lines.length > 50 || lines.some((line) => line.length > 500))) {
    throw new Error('请写 1–50 项，每项不超过 500 字')
  }
  if (kind === 'code' && !/^[A-Za-z0-9－-]{1,18}$/.test(value)) throw new Error('请单独填写取件码')
  if (kind === 'park' && value.length > 40) throw new Error('车位请控制在 40 字内')
  const old = previous && previous.kind === 'list' ? parse(previous.text, 'list').lines : []
  const checked = lines.map((line) => {
    const index = old.indexOf(line)
    if (index < 0) return false
    old[index] = null
    return previous.checked[index]
  })
  return { id, kind, text: text.trim(), checked, archived: false, revision: previous ? previous.revision + 1 : 1 }
}

// 两处入口都拒绝覆盖不可读的卡片，容量不足时不静默淘汰旧数据。
function readCards(wx) {
  const saved = accountStore.read(wx, 'pocket')
  if (!Array.isArray(saved) || !saved.every((card) => card && card.id &&
    typeof card.text === 'string' && Array.isArray(card.checked) &&
    kinds.some(({ id }) => id !== 'auto' && id === card.kind))) throw new Error('本机卡片读取失败')
  return saved
}

function writeCards(wx, records, expected) {
  // 多设备合并可能超过单机新增上限，此时仍能编辑或删除已有卡片。
  if (records.length > 100 && records.length > readCards(wx).length) throw new Error('已有 100 张卡，请先删除不需要的卡片')
  try {
    accountStore.write(wx, 'pocket', records, expected)
  } catch (error) {
    if (error.code === 'STALE_RECORDS') throw error
    throw new Error('本机写入失败，请释放空间后重试')
  }
}

// 常用清单只保存名称与原文，不绑定历史卡编号和勾选状态。
function readFavorites(wx) {
  const saved = accountStore.read(wx, 'favorites')
  if (!Array.isArray(saved) || !saved.every(item => item && typeof item.id === 'string' &&
    typeof item.name === 'string' && typeof item.text === 'string')) throw new Error('常用清单读取失败')
  return saved
}

function writeFavorites(wx, items) {
  if (items.length > 20 && items.length > readFavorites(wx).length) throw new Error('最多保留 20 份常用清单')
  accountStore.write(wx, 'favorites', items)
}

function favoriteFrom(text, name) {
  makeCard(text, 'list')
  if (!name || name.length > 24) throw new Error('名称需为 1–24 字')
  return { id: newId(), name, text }
}

// 列表采用轻量的原文和勾选数组持久化，展示字段按需计算。
function cardView(card) {
  const { name, value, lines } = parse(card.text, card.kind)
  const items = lines.map((text, index) => ({ text, done: Boolean(card.checked[index]) }))
  return { ...card, name, value, items, remaining: items.filter((item) => !item.done).length }
}

// 仅在用户确认后创建独立笔记；同一卡片同一内容版本重试时使用同一请求编号。
function toNote(card) {
  const { name, items } = cardView(card)
  return {
    requestId: `pocket-${card.id}-${card.revision}`,
    title: card.kind === 'text' ? '' : name,
    body: card.text,
    tasks: items,
    tag: '',
    folderId: ''
  }
}

module.exports = { kinds, parse, makeCard, cardView, toNote, readCards, writeCards, readFavorites, writeFavorites, favoriteFrom }

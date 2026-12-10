const assert = require('node:assert/strict')
const test = require('node:test')
const { createStore, highlight } = require('./store')

function memory() {
  const data = {}
  return {
    get(key) { return data[key] },
    set(key, value) { data[key] = JSON.parse(JSON.stringify(value)) }
  }
}

function setup() {
  let clock = 1000
  let sequence = 0
  const storage = memory()
  const store = createStore(storage, {
    now: () => clock,
    id: (prefix) => `${prefix}${++sequence}`
  })
  return {
    store,
    storage,
    advance: (ms) => { clock += ms }
  }
}

test('只有正文的新笔记会保存到收件箱', () => {
  const { store } = setup()
  const saved = store.saveNote({ title: '', body: '只记一句', tasks: [], tag: '', folderId: '' })
  assert.equal(saved.saved, true)
  const notes = store.listNotes({})
  assert.equal(notes.length, 1)
  assert.equal(notes[0].title, '无标题笔记')
  assert.equal(notes[0].folderName, '收件箱')
  assert.equal(notes[0].excerpt, '只记一句')
})

test('空白、空格和未写内容的待办不会生成笔记', () => {
  const { store } = setup()
  assert.equal(store.saveNote({ title: '   ', body: '  ', tasks: [{ text: '  ', done: false }], tag: '标签', folderId: 'f1' }).saved, false)
  assert.equal(store.listNotes({}).length, 0)
  assert.equal(store.listFolders()[0].count, 0)
})

test('清空尚未保存的新稿不会留下空笔记', () => {
  const { store } = setup()
  const first = store.saveNote({ title: '', body: '临时', tasks: [], tag: '', folderId: '', draft: true })
  const cleared = store.saveNote({ id: first.note.id, title: '', body: ' ', tasks: [], tag: '', folderId: '', draft: true })
  assert.equal(cleared.saved, false)
  assert.equal(store.listNotes({}).length, 0)
})

test('清空已保存笔记时保留上次内容', () => {
  const { store } = setup()
  const first = store.saveNote({ title: '路线', body: '走溪边', tasks: [], tag: '', folderId: '' })
  const cleared = store.saveNote({ id: first.note.id, title: '', body: '', tasks: [], tag: '', folderId: '', draft: false })
  assert.equal(cleared.kept, true)
  assert.equal(store.listNotes({})[0].excerpt, '走溪边')
})

test('待办的完成状态和顺序会被保留', () => {
  const { store } = setup()
  const saved = store.saveNote({
    title: '出发',
    body: '',
    tasks: [{ text: '查路线', done: true }, { text: '带相机', done: false }],
    tag: '',
    folderId: ''
  })
  assert.deepEqual(store.getNote(saved.note.id).tasks.map((task) => [task.text, task.done]), [['查路线', true], ['带相机', false]])
})

test('置顶笔记始终排在前面，切换排序不改变置顶分组', () => {
  const { store, advance } = setup()
  const early = store.saveNote({ title: '较早', body: '甲', tasks: [], tag: '', folderId: '' })
  advance(10)
  store.saveNote({ title: '较新', body: '乙', tasks: [], tag: '', folderId: '' })
  store.setPinned(early.note.id, true)
  assert.deepEqual(store.listNotes({ sort: 'newest' }).map((note) => note.title), ['较早', '较新'])
  assert.deepEqual(store.listNotes({ sort: 'oldest' }).map((note) => note.title), ['较早', '较新'])
  store.setPinned(early.note.id, false)
  assert.deepEqual(store.listNotes({ sort: 'oldest' }).map((note) => note.title), ['较早', '较新'])
  assert.deepEqual(store.listNotes({ sort: 'newest' }).map((note) => note.title), ['较新', '较早'])
})

test('整理文件夹时移动不复制，删除文件夹后笔记回到收件箱', () => {
  const { store } = setup()
  const note = store.saveNote({ title: '采购', body: '咖啡豆', tasks: [], tag: '', folderId: '' })
  const created = store.createFolder('生活')
  assert.equal(store.createFolder(' 生活 ').ok, false)
  assert.equal(store.createFolder('收件箱').ok, false)
  const moved = store.moveNote(note.note.id, created.folder.id)
  assert.equal(moved.ok, true)
  assert.equal(store.listNotes({}).length, 1)
  assert.equal(store.listFolders().find((folder) => folder.name === '生活').count, 1)
  assert.equal(store.deleteFolder(created.folder.id).ok, true)
  assert.equal(store.listNotes({ folderId: '' }).length, 1)
  assert.equal(store.listFolders().some((folder) => folder.name === '生活'), false)
})

test('搜索同时匹配正文、待办和标签，并返回高亮片段', () => {
  const { store } = setup()
  store.saveNote({ title: '山里', body: '溪边环线', tasks: [{ text: '带相机', done: false }], tag: '周末', folderId: '' })
  assert.equal(store.listNotes({ query: '相机' })[0].excerptParts.some((part) => part.hit && part.text === '相机'), true)
  assert.equal(store.listNotes({ query: '周末', tag: '周末' }).length, 1)
  assert.equal(store.listNotes({ query: '周末', tag: '阅读' }).length, 0)
  assert.equal(store.listNotes({ query: '没有这个词' }).length, 0)
  assert.deepEqual(highlight('带上相机', '相机'), [
    { text: '带上', hit: false },
    { text: '相机', hit: true }
  ])
})

test('删除后可恢复，原文件夹不存在时回到收件箱', () => {
  const { store, advance } = setup()
  const folder = store.createFolder('工作')
  const note = store.saveNote({ title: '需求', body: '确认范围', tasks: [], tag: '', folderId: folder.folder.id })
  store.deleteNote(note.note.id)
  assert.equal(store.listNotes({}).length, 0)
  assert.equal(store.listNotes({ deleted: true }).length, 1)
  store.deleteFolder(folder.folder.id)
  assert.equal(store.restoreNote(note.note.id).folderName, '收件箱')
  store.deleteNote(note.note.id)
  advance(31 * 24 * 60 * 60 * 1000)
  assert.equal(store.purgeExpired(), 1)
  assert.equal(store.listNotes({ deleted: true }).length, 0)
})

test('删除后的自动保存不会把笔记恢复', () => {
  const { store } = setup()
  const saved = store.saveNote({ title: '临时', body: '内容', tasks: [], tag: '', folderId: '' })
  store.deleteNote(saved.note.id)
  const again = store.saveNote({ id: saved.note.id, title: '临时', body: '内容改动', tasks: [], tag: '', folderId: '', draft: false })
  assert.equal(again.saved, false)
  assert.equal(store.listNotes({}).length, 0)
  assert.equal(store.listNotes({ deleted: true })[0].excerpt, '内容')
})

test('彻底删除后不能再恢复', () => {
  const { store } = setup()
  const saved = store.saveNote({ title: '', body: '不再需要', tasks: [], tag: '', folderId: '' })
  store.deleteNote(saved.note.id)
  assert.equal(store.removeForever(saved.note.id).ok, true)
  assert.equal(store.listNotes({ deleted: true }).length, 0)
  assert.equal(store.restoreNote(saved.note.id).ok, false)
})

test('重命名文件夹不会改变其中的笔记', () => {
  const { store } = setup()
  const folder = store.createFolder('灵感')
  const note = store.saveNote({ title: '摘录', body: '一句话', tasks: [], tag: '', folderId: folder.folder.id })
  assert.equal(store.renameFolder(folder.folder.id, '阅读').ok, true)
  assert.equal(store.getNote(note.note.id).folderId, folder.folder.id)
  assert.equal(store.renameFolder(folder.folder.id, '收件箱').ok, false)
})

test('打开后没有修改时不改变更新时间', () => {
  const { store, advance } = setup()
  const saved = store.saveNote({
    title: '路线',
    body: '走溪边',
    tasks: [{ text: '带水', done: false }],
    tag: '出行',
    folderId: ''
  })
  advance(5000)
  const again = store.saveNote({
    id: saved.note.id,
    title: '路线',
    body: '走溪边',
    tasks: [{ text: '带水', done: false }],
    tag: '出行',
    folderId: '',
    draft: false
  })
  assert.equal(again.saved, true)
  assert.equal(store.getNote(saved.note.id).updatedAt, saved.note.updatedAt)
})

test('退出登录只清除会话，不删除笔记和字号', () => {
  const { store } = setup()
  store.saveNote({ title: '保留', body: '本地笔记', tasks: [], tag: '', folderId: '' })
  store.setFontSize('xlarge')
  store.setSession({ token: 'token-1', expiresAt: 9999 })
  store.clearSession()
  assert.equal(store.getSession(), null)
  assert.equal(store.listNotes({})[0].title, '保留')
  assert.equal(store.getSettings().fontSize, 'xlarge')
})

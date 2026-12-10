// 本地笔记、文件夹、字号和登录会话各自保存；会话清理不能触及笔记。
const KEYS = {
  notes: 'yieji.notes',
  folders: 'yieji.folders',
  settings: 'yieji.settings',
  session: 'yieji.session'
}
const DAY = 24 * 60 * 60 * 1000
const RETENTION = 30 * DAY

function cleanText(value) {
  return String(value || '').trim()
}

function highlight(text, query) {
  const source = String(text || '')
  const term = cleanText(query).toLowerCase()
  if (!source) return []
  if (!term) return [{ text: source, hit: false }]
  const lower = source.toLowerCase()
  const parts = []
  let start = 0
  let index = lower.indexOf(term)
  while (index >= 0) {
    if (index > start) parts.push({ text: source.slice(start, index), hit: false })
    parts.push({ text: source.slice(index, index + term.length), hit: true })
    start = index + term.length
    index = lower.indexOf(term, start)
  }
  if (start < source.length) parts.push({ text: source.slice(start), hit: false })
  return parts
}

function createStore(storage, options = {}) {
  const now = options.now || (() => Date.now())
  const id = options.id || ((prefix) => `${prefix}${now().toString(36)}${Math.random().toString(36).slice(2, 8)}`)

  function read(key, fallback) {
    const value = storage.get(key)
    return value === undefined || value === '' ? fallback : value
  }

  function notes() {
    return read(KEYS.notes, [])
  }

  function folders() {
    return read(KEYS.folders, [])
  }

  function writeNotes(value) {
    storage.set(KEYS.notes, value)
  }

  function writeFolders(value) {
    storage.set(KEYS.folders, value)
  }

  // 标题、正文或任一待办有实际文字，才算一条有效笔记。
  function normalize(input) {
    const tasks = (input.tasks || [])
      .map((task) => ({ id: task.id || id('t'), text: String(task.text || ''), done: Boolean(task.done) }))
      .filter((task) => cleanText(task.text))
    return {
      title: String(input.title || '').trim(),
      body: String(input.body || '').trim(),
      tasks,
      tag: cleanText(input.tag).replace(/^#+/, ''),
      folderId: validFolder(input.folderId)
    }
  }

  function hasContent(note) {
    return Boolean(note.title || note.body || note.tasks.length)
  }

  function sameContent(note, content) {
    const sameTasks = note.tasks.length === content.tasks.length && note.tasks.every((task, index) => {
      return task.text === content.tasks[index].text && task.done === content.tasks[index].done
    })
    return note.title === content.title && note.body === content.body && note.tag === content.tag && (note.folderId || '') === content.folderId && sameTasks
  }

  function validFolder(folderId) {
    const value = String(folderId || '')
    return value && folders().some((folder) => folder.id === value) ? value : ''
  }

  function folderName(folderId) {
    if (!folderId) return '收件箱'
    const folder = folders().find((item) => item.id === folderId)
    return folder ? folder.name : '收件箱'
  }

  function excerptFor(note, query) {
    const candidates = [note.body, ...note.tasks.map((task) => task.text)].filter(Boolean)
    const term = cleanText(query).toLowerCase()
    if (term) {
      const matched = candidates.find((text) => text.toLowerCase().includes(term))
      if (matched) return matched
    }
    return candidates[0] || '暂无正文'
  }

  function formatStamp(time, current) {
    const date = new Date(time)
    const today = new Date(current)
    const start = (value) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()
    const days = Math.round((start(today) - start(date)) / DAY)
    if (days === 0) return '今天'
    if (days === 1) return '昨天'
    return `${date.getMonth() + 1}月${date.getDate()}日`
  }

  function present(note, query) {
    const excerpt = excerptFor(note, query)
    const name = folderName(note.folderId)
    return {
      id: note.id,
      title: note.title || '无标题笔记',
      excerpt,
      titleParts: highlight(note.title || '无标题笔记', query),
      excerptParts: highlight(excerpt, query),
      folderName: name,
      tag: note.tag,
      pinned: Boolean(note.pinned),
      stamp: formatStamp(note.updatedAt, now()),
      meta: `${formatStamp(note.updatedAt, now())} · ${name}${note.tag ? ` · #${note.tag}` : ''}`
    }
  }

  function listNotes(filter = {}) {
    const term = cleanText(filter.query).toLowerCase()
    const selected = filter.sort || read(KEYS.settings, {}).sort || 'newest'
    return notes()
      .filter((note) => Boolean(note.deletedAt) === Boolean(filter.deleted))
      .filter((note) => filter.folderId === undefined || (note.folderId || '') === filter.folderId)
      .filter((note) => !filter.tag || note.tag === filter.tag)
      .filter((note) => !term || [note.title, note.body, note.tag, ...note.tasks.map((task) => task.text)]
        .some((value) => String(value || '').toLowerCase().includes(term)))
      .sort((left, right) => {
        const pinned = Number(Boolean(right.pinned)) - Number(Boolean(left.pinned))
        if (pinned) return pinned
        return selected === 'oldest' ? left.updatedAt - right.updatedAt : right.updatedAt - left.updatedAt
      })
      .map((note) => present(note, filter.query))
  }

  function saveNote(input) {
    const content = normalize(input)
    const all = notes()
    const index = input.id ? all.findIndex((note) => note.id === input.id) : -1
    if (index >= 0 && all[index].deletedAt) return { saved: false }
    if (!hasContent(content)) {
      // 新稿清空后不保留空记录；打开旧笔记后清空则继续保留上次内容。
      if (input.draft && index >= 0) {
        all.splice(index, 1)
        writeNotes(all)
      }
      return { saved: false, kept: Boolean(!input.draft && index >= 0) }
    }
    if (index >= 0 && sameContent(all[index], content)) return { saved: true, note: all[index] }
    const current = index >= 0 ? all[index] : null
    const note = {
      id: current ? current.id : id('n'),
      ...content,
      pinned: current ? Boolean(current.pinned) : false,
      createdAt: current ? current.createdAt : now(),
      updatedAt: now(),
      deletedAt: 0
    }
    if (index >= 0) all[index] = note
    else all.push(note)
    writeNotes(all)
    return { saved: true, note }
  }

  function update(noteId, change) {
    const all = notes()
    const index = all.findIndex((note) => note.id === noteId)
    if (index < 0) return { ok: false, message: '没有找到这条笔记' }
    all[index] = change(all[index])
    writeNotes(all)
    return { ok: true, note: all[index] }
  }

  return {
    saveNote,
    getNote(noteId) {
      return notes().find((note) => note.id === noteId) || null
    },
    listNotes,
    listFolders() {
      const visible = notes().filter((note) => !note.deletedAt)
      return [
        { id: '', name: '收件箱', count: visible.filter((note) => !note.folderId).length },
        ...folders().map((folder) => ({
          ...folder,
          count: visible.filter((note) => note.folderId === folder.id).length
        }))
      ]
    },
    createFolder(name) {
      const title = cleanText(name)
      if (!title || title === '收件箱' || folders().some((folder) => folder.name === title)) {
        return { ok: false, message: title ? '这个文件夹名称已存在。' : '请输入文件夹名称。' }
      }
      const folder = { id: id('f'), name: title, createdAt: now() }
      writeFolders(folders().concat(folder))
      return { ok: true, folder }
    },
    renameFolder(folderId, name) {
      const title = cleanText(name)
      const all = folders()
      if (!title || title === '收件箱' || all.some((folder) => folder.name === title && folder.id !== folderId)) {
        return { ok: false, message: '这个文件夹名称已存在。' }
      }
      const index = all.findIndex((folder) => folder.id === folderId)
      if (index < 0) return { ok: false, message: '没有找到这个文件夹' }
      all[index] = { ...all[index], name: title }
      writeFolders(all)
      return { ok: true, folder: all[index] }
    },
    deleteFolder(folderId) {
      const all = folders()
      if (!all.some((folder) => folder.id === folderId)) return { ok: false, message: '没有找到这个文件夹' }
      // 文件夹删除只解除归属，笔记和回收站记录都回到收件箱。
      writeNotes(notes().map((note) => (note.folderId === folderId ? { ...note, folderId: '' } : note)))
      writeFolders(all.filter((folder) => folder.id !== folderId))
      return { ok: true }
    },
    moveNote(noteId, folderId) {
      const target = validFolder(folderId)
      if (folderId && !target) return { ok: false, message: '没有找到这个文件夹' }
      return update(noteId, (note) => ({ ...note, folderId: target, updatedAt: now() }))
    },
    setPinned(noteId, pinned) {
      return update(noteId, (note) => ({ ...note, pinned: Boolean(pinned) }))
    },
    deleteNote(noteId) {
      return update(noteId, (note) => ({ ...note, deletedAt: now() }))
    },
    restoreNote(noteId) {
      const result = update(noteId, (note) => ({ ...note, folderId: validFolder(note.folderId), deletedAt: 0 }))
      return { ...result, folderName: result.ok ? folderName(result.note.folderId) : '' }
    },
    purgeExpired() {
      const deadline = now() - RETENTION
      const all = notes()
      const kept = all.filter((note) => !note.deletedAt || note.deletedAt > deadline)
      writeNotes(kept)
      return all.length - kept.length
    },
    removeForever(noteId) {
      const all = notes()
      const target = all.find((note) => note.id === noteId && note.deletedAt)
      if (!target) return { ok: false, message: '没有找到这条笔记' }
      writeNotes(all.filter((note) => note.id !== noteId))
      return { ok: true }
    },
    getSettings() {
      return { fontSize: 'standard', sort: 'newest', ...read(KEYS.settings, {}) }
    },
    setFontSize(fontSize) {
      const settings = this.getSettings()
      settings.fontSize = ['standard', 'large', 'xlarge'].includes(fontSize) ? fontSize : 'standard'
      storage.set(KEYS.settings, settings)
      return settings
    },
    setSort(sort) {
      const settings = this.getSettings()
      settings.sort = sort === 'oldest' ? 'oldest' : 'newest'
      storage.set(KEYS.settings, settings)
      return settings
    },
    getSession() {
      return read(KEYS.session, null)
    },
    setSession(session) {
      storage.set(KEYS.session, session)
    },
    clearSession() {
      storage.set(KEYS.session, null)
    }
  }
}

function createWxStorage() {
  return {
    get(key) {
      try {
        const value = wx.getStorageSync(key)
        return value === '' ? undefined : value
      } catch (error) {
        return undefined
      }
    },
    set(key, value) {
      wx.setStorageSync(key, value)
    }
  }
}

module.exports = { createStore, createWxStorage, highlight }

const { request, requireSession, showError, getSession, draftAccountIds } = require('../../api')
const { makeCard, readCards, writeCards } = require('../../domain/pocket')
const fonts = { standard: '', large: 'font-large', xlarge: 'font-xlarge' }
const commonTags = ['工作', '生活', '学习', '灵感', '待办']
const inbox = { id: '', name: '收件箱' }
const prompt = '写下内容后自动保存'

// 旧笔记中的非预设标签仍显示在「其它」选项上。
const customTagFor = (tag) => tag && !commonTags.includes(tag) ? tag : ''
const notePath = (id) => `/api/notes/${encodeURIComponent(id)}`
const emptyForm = () => ({ title: '', body: '', tasks: [], tag: '', folderId: '' })
const rawFields = ({ title, body, tasks, tag, folderId }) => ({
  title: title || '', body: body || '', tasks: tasks || [], tag: tag || '', folderId: folderId || ''
})

// 与服务端的有效内容比较，忽略空待办和首尾空格，但不改写正在编辑的表单。
const fieldsFor = (form) => {
  const { title, body, tasks, tag, folderId } = rawFields(form)
  return {
    title: title.trim(),
    body: body.trim(),
    tasks: tasks.filter((task) => task.text.trim()).map(({ id, text, done }) => ({ id, text, done: Boolean(done) })),
    tag,
    folderId
  }
}
const hasContent = ({ title, body, tasks }) => Boolean(title || body || tasks.length)
// 待办仅换过本地 ID 不影响展示或内容，避免给逻辑上没改动的笔记写入新版本。
const sameFields = (left, right) => left.title === right.title && left.body === right.body &&
  left.tag === right.tag && left.folderId === right.folderId && left.tasks.length === right.tasks.length &&
  left.tasks.every((task, index) => task.text === right.tasks[index].text && task.done === right.tasks[index].done)
const validNote = (note) => Boolean(note && note.id && Number.isInteger(note.version) && !note.deletedAt)
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 11)}${Math.random().toString(36).slice(2, 11)}`

Page({
  data: {
    title: '',
    body: '',
    tasks: [],
    tag: '',
    commonTags,
    customTag: '',
    organizeOpen: false,
    folderId: '',
    folderOptions: [inbox],
    folderIndex: 0,
    status: '正在打开…',
    fontClass: '',
    ready: false,
    loadFailed: false,
    retryable: false,
    actionBusy: false,
    navTitle: '编辑笔记',
    navTop: 20,
    navHeight: 44,
    navSide: 90
  },
  onLoad(query = {}) {
    this.form = emptyForm()
    this.queryId = query.id || ''
    this.setNav()
    this.setData({ navTitle: this.queryId ? '编辑笔记' : '新建笔记' })
    const session = requireSession()
    if (!session) return
    this.accountId = String(session.accountId)
    return this.load()
  },
  onShow() {
    if (this.accountId) this.checkAccount()
  },
  onUnload() {
    // 离开前的输入已经按账号暂存；不在卸载时发出无法确认结果的请求。
    this.unloaded = true
    clearTimeout(this.timer)
  },
  setNav() {
    // 遵循微信状态栏与原生胶囊留白，开发工具无胶囊时使用默认尺寸。
    if (!wx.getWindowInfo || !wx.getMenuButtonBoundingClientRect) return
    const { statusBarHeight, windowWidth } = wx.getWindowInfo()
    const menu = wx.getMenuButtonBoundingClientRect()
    if (menu.height && menu.left) {
      this.setData({
        navTop: statusBarHeight,
        navHeight: menu.height + Math.max(0, menu.top - statusBarHeight) * 2,
        navSide: windowWidth - menu.left + 8
      })
    }
  },
  checkAccount(route = true) {
    if (this.unloaded || this.leaving) return false
    const session = getSession()
    if (session && String(session.accountId) === this.accountId) return true
    // 旧页面不能用已切换的会话读取、显示或提交上一账号内容。
    clearTimeout(this.timer)
    this.setData({
      ...emptyForm(),
      customTag: '',
      folderOptions: [inbox],
      ready: false,
      retryable: false,
      loadFailed: false,
      status: '请重新打开编辑页'
    })
    if (!session && route) requireSession()
    return false
  },
  draftPath(id, accountId = this.accountId) {
    return `luobi.editor.v1:${encodeURIComponent(accountId)}:${id ? `note:${encodeURIComponent(id)}` : 'new'}`
  },
  getDraft(key) {
    try { return wx.getStorageSync(key) || null } catch (_) { return null }
  },
  // 当前账号优先，只查找 API 已验证且归属此账号的游客槽位，不扫描设备上的其他草稿。
  selectDraft() {
    const accounts = draftAccountIds()
    const eligible = accounts[0] === this.accountId ? accounts : [this.accountId]
    for (const accountId of eligible) {
      const key = this.draftPath(this.queryId, accountId)
      const draft = this.getDraft(key)
      if (draft) return { key, draft }
      if (this.queryId) {
        // 新建已落库但后续修改尚未保存，按同一笔记 ID 恢复原新建槽位。
        const newKey = this.draftPath('', accountId)
        const creating = this.getDraft(newKey)
        if (creating && creating.base && creating.base.id === this.queryId) return { key: newKey, draft: creating }
      }
    }
    return { key: this.draftPath(this.queryId), draft: null }
  },
  async load() {
    if (this.loading || !this.checkAccount()) return
    this.loading = true
    this.setData({ loadFailed: false, status: '正在打开…' })
    const { key, draft } = this.selectDraft()
    // 恢复后仍在来源槽位暂存和清理，不复制草稿或覆盖当前账号的其他新建输入。
    this.draftKey = key
    const id = this.queryId || (draft && draft.base && draft.base.id)
    const read = async (path) => {
      try { return await request({ path, method: 'GET' }) } catch (error) { return { error } }
    }
    try {
      const [catalog, settings, existing] = await Promise.all([
        read('/api/folders'),
        read('/api/settings'),
        id ? read(notePath(id)) : {}
      ])
      if (!this.checkAccount(false)) return
      if (id && !validNote(existing.note) && !draft) {
        this.setData({ loadFailed: true, status: '无法打开笔记' })
        showError('无法打开笔记', existing.error || new Error('没有找到这条笔记。'))
        return
      }
      const folderOptions = [inbox, ...(catalog.folders || []).filter((folder) => folder.id)]
      const serverNote = validNote(existing.note) ? existing.note : null
      this.base = draft ? draft.base : this.makeBase(serverNote)
      this.createAttempt = draft && draft.createAttempt
      this.createId = draft && (draft.createId || (draft.createAttempt && draft.createAttempt.requestId))
      this.putAttempt = draft && draft.putAttempt
      this.conflict = draft && draft.conflict
      this.form = draft ? rawFields(draft.form) : rawFields(serverNote || emptyForm())
      this.setData({
        ...this.form,
        ready: true,
        navTitle: this.base ? '编辑笔记' : '新建笔记',
        folderOptions,
        ...this.folderView(folderOptions),
        customTag: customTagFor(this.form.tag),
        fontClass: fonts[settings.fontSize] || ''
      })
      if (draft && this.hasPending()) {
        if (this.conflict) this.updateStatus('conflict', '笔记已在其他设备更新，点此处理冲突')
        else this.updateStatus('failed', '已恢复本机草稿，点此重试')
        this.syncGuard(true)
      } else {
        this.updateStatus('idle', this.base ? '已保存' : prompt)
      }
      if (catalog.error || settings.error) showError('部分编辑设置加载失败', catalog.error || settings.error)
    } finally {
      this.loading = false
    }
  },
  makeBase(note) {
    return note && { id: note.id, version: note.version, pinned: Boolean(note.pinned), fields: fieldsFor(note) }
  },
  folderView(options = this.data.folderOptions) {
    const index = options.findIndex((folder) => folder.id === this.form.folderId)
    return { folderIndex: Math.max(0, index), folderUnknown: index < 0 }
  },
  updateStatus(state, status) {
    this.state = state
    if (!this.unloaded && !this.leaving) {
      this.setData({ status, retryable: state === 'failed' || state === 'conflict' })
    }
  },
  hasPending(fields = fieldsFor(this.form)) {
    return Boolean(this.createAttempt || this.putAttempt || (this.base ? !sameFields(fields, this.base.fields) : hasContent(fields)))
  },
  // 先写本机草稿，再开始网络请求；成功后只清理已经确认提交的部分。
  stash() {
    const pending = this.hasPending()
    try {
      if (pending) {
        wx.setStorageSync(this.draftKey, {
          form: this.form,
          base: this.base,
          createId: this.createId,
          createAttempt: this.createAttempt,
          putAttempt: this.putAttempt,
          conflict: this.conflict
        })
      } else if (this.getDraft(this.draftKey)) {
        wx.removeStorageSync(this.draftKey)
      }
      this.localDraftFailed = false
    } catch (_) {
      this.localDraftFailed = pending
    }
    this.syncGuard(pending)
    return !this.localDraftFailed
  },
  syncGuard(pending) {
    // 系统返回可弹原生提醒；无法拦截的离开方式仍依靠已写入的本机草稿。
    const guard = pending ? (this.localDraftFailed ? '当前内容未保存，离开可能丢失。确定离开？' : '当前内容尚未保存到服务器，离开后可在本机恢复草稿。') : ''
    if (guard === this.guard) return
    this.guard = guard
    if (guard && wx.enableAlertBeforeUnload) wx.enableAlertBeforeUnload({ message: guard })
    if (!guard && wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload()
  },
  onTitle(event) { this.patch({ title: event.detail.value }) },
  onBody(event) { this.patch({ body: event.detail.value }) },
  // 归档不是写笔记的前置步骤，默认只展示当前位置和标签。
  toggleOrganize() {
    this.setData({ organizeOpen: !this.data.organizeOpen })
  },
  // 常用标签直接保存；不加标签时清除笔记上的单个标签。
  chooseTag(event) {
    const tag = event.currentTarget.dataset.tag || ''
    if (this.form.tag !== tag) this.patch({ tag })
  },
  // 确认并通过校验后才替换标签，取消或填空都保留原值。
  editCustomTag() {
    if (!this.data.ready || this.data.actionBusy || !this.checkAccount()) return
    wx.showModal({
      title: '自定义标签',
      editable: true,
      content: this.data.customTag,
      placeholderText: '输入标签（最多 16 字）',
      confirmColor: '#993e30',
      success: (result) => {
        if (!result.confirm) return
        const tag = String(result.content || '').trim().replace(/^#+/, '').trim()
        if (!tag || Array.from(tag).length > 16) {
          wx.showModal({
            title: '无法保存标签',
            content: '请输入 1 至 16 个字符。',
            showCancel: false,
            confirmColor: '#993e30'
          })
          return
        }
        if (this.form.tag !== tag) this.patch({ tag })
      }
    })
  },
  // 用当前选择器的数据解析索引，避免列表顺序变化后选错目录。
  onFolder(event) {
    const folderIndex = Number(event.detail.value)
    const folder = this.data.folderOptions[folderIndex]
    if (folder && folder.id !== this.form.folderId) this.patch({ folderId: folder.id })
  },
  // 新建成功才刷新选项并选中新目录，不中断当前编辑。
  createFolder() {
    if (!this.data.ready || this.data.actionBusy || this.creatingFolder || !this.checkAccount()) return
    wx.showModal({
      title: '新建文件夹',
      editable: true,
      placeholderText: '输入文件夹名称',
      confirmColor: '#993e30',
      success: async (result) => {
        if (!result.confirm || this.creatingFolder || !this.checkAccount()) return
        this.creatingFolder = true
        try {
          const created = await request({ path: '/api/folders', method: 'POST', data: { name: String(result.content || '').trim() } })
          if (!this.checkAccount(false)) return
          if (!created.ok || !created.folder || !created.folder.id) throw new Error(created.message || '未确认文件夹已创建。')
          this.setData({ folderOptions: [...this.data.folderOptions, created.folder] })
          this.patch({ folderId: created.folder.id })
        } catch (error) {
          if (this.checkAccount(false)) showError('无法创建文件夹', error)
        } finally {
          this.creatingFolder = false
        }
      }
    })
  },
  // 只带走未完成项的本机副本，编辑页保留原状态，不通过路由传递笔记正文。
  takeList() {
    if (!this.data.ready || this.data.actionBusy || !this.checkAccount()) return
    const lines = this.form.tasks.filter((item) => !item.done && item.text.trim())
      .map((item) => `- ${item.text.trim().replace(/[\r\n]+/g, ' ')}`)
    if (!lines.length) {
      wx.showToast({ title: '没有未完成的待办', icon: 'none' })
      return
    }
    wx.showModal({
      title: '把待办带到手边？',
      content: `复制 ${lines.length} 项到本机，离线可勾选，不会改动原笔记。退出登录后这份副本仍保留在本机。`,
      confirmText: '复制',
      confirmColor: '#993e30',
      success: ({ confirm }) => {
        if (!confirm || !this.checkAccount()) return
        try {
          const card = makeCard(lines.join('\n'), 'list')
          writeCards(wx, [card, ...readCards(wx)])
          wx.showToast({ title: '已放到手边', icon: 'none' })
        } catch (error) {
          showError('无法复制到手边', error)
        }
      }
    })
  },
  // 待办 ID 保持稳定；空待办仅在表单显示，不进入服务器记录。
  addTask() {
    this.patch({ tasks: [...this.form.tasks, { id: `t${stamp()}`, text: '', done: false }] })
  },
  onTask(event) {
    const current = Number(event.currentTarget.dataset.index)
    const tasks = this.form.tasks.map((task, index) => (index === current ? { ...task, text: event.detail.value } : task))
    this.patch({ tasks })
  },
  toggleTask(event) {
    const current = Number(event.currentTarget.dataset.index)
    const tasks = this.form.tasks.map((task, index) => (index === current ? { ...task, done: !task.done } : task))
    this.patch({ tasks })
  },
  removeTask(event) {
    const current = Number(event.currentTarget.dataset.index)
    this.patch({ tasks: this.form.tasks.filter((_, index) => index !== current) })
  },
  patch(change) {
    if (!this.data.ready || this.data.actionBusy || !this.checkAccount()) return
    this.form = { ...this.form, ...change }
    const tagView = typeof change.tag === 'string' ? { customTag: customTagFor(change.tag) } : {}
    this.setData({ ...change, ...tagView, ...this.folderView() })
    clearTimeout(this.timer)
    const stored = this.stash()
    // 请求失败后不因用户继续输入而隐式重试；仍同步更新本机草稿。
    if (this.state === 'failed' || this.state === 'conflict') {
      if (!this.hasPending()) this.updateStatus('idle', this.base ? '已保存' : prompt)
      else if (!stored) this.updateStatus(this.state, '保存失败，本机草稿也无法暂存，点此重试')
      return
    }
    if (!stored) this.updateStatus('queued', '未暂存到本机，正在保存…')
    else if (this.hasPending()) this.updateStatus('queued', '正在保存…')
    if (this.hasPending() || this.saving) this.timer = setTimeout(() => this.flush(false), 350)
    else this.updateStatus('idle', this.base ? '已保存' : prompt)
  },
  // 等待同一个保存循环；每次提交后以服务器版本为基线检查最新输入。
  flush(manual = true) {
    clearTimeout(this.timer)
    if (this.saving) return this.saving
    if (!this.data.ready || !this.checkAccount()) return Promise.resolve(false)
    if (this.state === 'conflict' || (!manual && this.state === 'failed')) return Promise.resolve(false)
    // 暴露本次保存循环，连点和防抖回调都等待同一个结果。
    this.saving = this.persist().finally(() => { this.saving = null })
    return this.saving
  },
  async persist() {
    while (this.checkAccount()) {
      const desired = fieldsFor(this.form)
      if (!this.hasPending(desired)) {
        this.stash()
        this.updateStatus('idle', this.base ? '已保存' : prompt)
        return true
      }
      if (this.base && !hasContent(desired) && !this.putAttempt) {
        this.updateStatus('kept', '已保留上次内容，请补充内容或手动删除')
        return false
      }
      const creating = !this.base
      if (creating && !this.createAttempt) {
        this.createId = this.createId || `n${stamp()}`
        this.createAttempt = { requestId: this.createId, fields: desired }
      }
      // 不确定 PUT 是否成功时也先重试原快照；409 可通过服务器返回版本识别已提交的写入。
      if (!creating && !this.putAttempt) this.putAttempt = { version: this.base.version, fields: desired }
      const attempt = creating ? this.createAttempt : this.putAttempt
      const data = creating ? { ...attempt.fields, requestId: attempt.requestId } : { ...attempt.fields, version: attempt.version }
      this.stash()
      this.updateStatus('saving', '正在保存…')
      let note
      try {
        const result = await request({ path: creating ? '/api/notes' : notePath(this.base.id), method: creating ? 'POST' : 'PUT', data })
        if (!this.checkAccount(false)) return false
        if (result.kept && this.base) {
          this.putAttempt = null
          this.stash()
          this.updateStatus('kept', '已保留上次内容，请补充内容或手动删除')
          return false
        }
        if (!result.saved || !validNote(result.note) || (!creating && result.note.id !== this.base.id)) {
          throw new Error('服务器未确认笔记已保存。')
        }
        note = result.note
      } catch (error) {
        if (!this.checkAccount(false)) return false
        const other = error.body && error.body.note
        if (!creating && error.status === 409 && validNote(other) && other.id === this.base.id &&
          other.version === attempt.version + 1 && sameFields(attempt.fields, fieldsFor(other))) {
          note = other
        } else {
          // 明确拒绝的参数可修正后再提交；超时和服务端故障则保留原请求供重播。
          if ([400, 413, 422].includes(error.status)) {
            if (creating) this.createAttempt = null
            else this.putAttempt = null
          }
          if (!creating && error.status === 409) {
            this.conflict = other || true
            this.stash()
            this.updateStatus('conflict', '笔记已在其他设备更新，点此处理冲突')
          } else {
            const stored = this.stash()
            this.updateStatus('failed', stored ? '保存失败，点此重试' : '保存失败，本机草稿也无法暂存，点此重试')
            if (error.status && error.status !== 401) showError('保存失败', error)
          }
          return false
        }
      }
      this.base = this.makeBase(note)
      this.createId = null
      this.createAttempt = null
      this.putAttempt = null
      if (creating) this.setData({ navTitle: '编辑笔记' })
      // 创建重播或保存后读取可能拿到其他设备的版本，不把它当作本机快照继续覆盖。
      const expectedVersion = creating ? 1 : attempt.version + 1
      const acknowledged = sameFields({ ...attempt.fields, folderId: this.base.fields.folderId }, this.base.fields) &&
        note.version <= expectedVersion
      if (!acknowledged && this.hasPending()) {
        this.conflict = note
        this.stash()
        this.updateStatus('conflict', '笔记已在其他设备更新，点此处理冲突')
        return false
      }
      // 文件夹可能刚被另一端删除；仅当输入仍使用这个快照里的归档时，应用后端归属。
      if (acknowledged && this.form.folderId === attempt.fields.folderId && this.form.folderId !== this.base.fields.folderId) {
        this.form = { ...this.form, folderId: this.base.fields.folderId }
        this.setData({ folderId: this.form.folderId, ...this.folderView() })
      }
      this.stash()
    }
    return false
  },
  // 版本冲突必须由用户明确选择是否用本机内容覆盖；覆盖仍带版本条件。
  async retrySave() {
    if (this.state !== 'conflict') return this.flush()
    if (!this.checkAccount() || this.data.actionBusy) return
    let remote = this.conflict
    if (!validNote(remote)) {
      try {
        const found = await request({ path: notePath(this.base.id), method: 'GET' })
        if (!this.checkAccount(false)) return
        remote = found.note
      } catch (error) {
        if (this.checkAccount(false)) showError('无法读取服务器版本，草稿已保留', error)
        return
      }
    }
    if (!validNote(remote) || remote.id !== this.base.id) {
      showError('无法覆盖服务器版本', new Error('原笔记已不可编辑，当前输入仍在编辑页中。'))
      return
    }
    wx.showModal({
      title: '笔记版本冲突',
      content: '其他设备已修改这条笔记。要用当前输入覆盖服务器版本吗？取消可继续保留本机草稿。',
      confirmText: '确认覆盖',
      confirmColor: '#993e30',
      success: (result) => {
        if (!result.confirm || !this.checkAccount() || this.state !== 'conflict') return
        this.base = this.makeBase(remote)
        this.putAttempt = null
        this.conflict = null
        this.updateStatus('queued', '正在保存…')
        this.stash()
        return this.flush()
      }
    })
  },
  navigateAway() {
    if (this.leaving || this.unloaded) return
    this.leaving = true
    clearTimeout(this.timer)
    this.syncGuard(false)
    wx.navigateBack({ delta: 1, fail: () => wx.switchTab({ url: '/pages/notes/notes' }) })
  },
  async done() {
    if (this.exiting || this.data.actionBusy || !this.data.ready) return
    this.exiting = true
    try {
      while (await this.flush()) {
        if (!this.checkAccount()) return
        if (!this.hasPending()) {
          this.navigateAway()
          return
        }
      }
    } finally {
      this.exiting = false
    }
  },
  // 自定义返回先保存；失败后只能经明确确认保留本机草稿再离开。
  async goBack() {
    if (this.exiting || this.data.actionBusy) return
    if (!this.data.ready) return this.navigateAway()
    if (!['failed', 'conflict', 'kept'].includes(this.state)) await this.done()
    if (this.leaving || this.unloaded || !this.checkAccount(false) || !this.hasPending()) return
    if (!this.stash()) {
      wx.showToast({ title: '无法暂存草稿，请重试保存', icon: 'none' })
      return
    }
    wx.showModal({
      title: '保留草稿并返回？',
      content: '当前修改尚未保存到服务器。返回后，用同一账号重新打开编辑页可继续编辑。',
      confirmText: '保留草稿',
      confirmColor: '#993e30',
      success: (result) => { if (result.confirm && this.stash()) this.navigateAway() }
    })
  },
  async more() {
    if (this.data.actionBusy || !this.checkAccount()) return
    if (!(await this.flush()) && this.state !== 'kept') return
    if (!this.base) {
      wx.showToast({ title: '先写下内容', icon: 'none' })
      return
    }
    wx.showActionSheet({
      itemList: [this.base.pinned ? '取消置顶' : '置顶', '删除笔记'],
      success: (result) => {
        if (result.tapIndex === 0) return this.mutate('PATCH')
        if (result.tapIndex === 1) return this.removeNote()
      }
    })
  },
  removeNote() {
    if (this.data.actionBusy || !this.checkAccount()) return
    wx.showModal({
      title: '删除这条笔记？',
      content: '笔记会在最近删除中保留 30 天。',
      confirmColor: '#993e30',
      success: (result) => { if (result.confirm) return this.mutate('DELETE') }
    })
  },
  // 置顶、删除等待笔记保存完成，并与任何自动保存共用当前服务器版本。
  async mutate(method) {
    if (this.data.actionBusy || !this.base || !this.checkAccount()) return
    const deleting = method === 'DELETE'
    this.setData({ actionBusy: true })
    try {
      if (!(await this.flush()) && this.state !== 'kept') return
      if (!this.checkAccount()) return
      const { id, version, pinned } = this.base
      const data = deleting ? { version } : { version, pinned: !pinned }
      const result = await request({ path: notePath(id), method, data })
      if (!this.checkAccount(false)) return
      if (!result.ok || (!deleting && (!validNote(result.note) || result.note.id !== id))) {
        throw new Error('服务器未确认操作成功。')
      }
      if (deleting) {
        this.base = null
        this.form = emptyForm()
        this.stash()
        this.navigateAway()
      } else {
        this.base = this.makeBase(result.note)
        this.stash()
        wx.showToast({ title: pinned ? '已取消置顶' : '已置顶', icon: 'none' })
      }
    } catch (error) {
      if (!this.checkAccount(false)) return
      showError(deleting ? '删除失败' : '置顶操作失败', error)
    } finally {
      if (!this.unloaded && !this.leaving) this.setData({ actionBusy: false })
    }
  }
})

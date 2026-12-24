const { request, requireSession, showError, getSession, draftAccountIds } = require('../../api')
const { uploadImage, downloadImage } = require('../../api/note-images')
const { makeCard, readCards, writeCards } = require('../../domain/pocket')
const { fromEditor, toEditor, imageIds, imageLimit, maxImages } = require('../../domain/rich-note')
const fonts = { standard: '', large: 'font-large', xlarge: 'font-xlarge' }
const commonTags = ['工作', '生活', '学习', '灵感', '待办']
const inbox = { id: '', name: '收件箱' }
const prompt = '写下内容后自动保存'
// 模板只给空白笔记搭骨架，清单模板使用已有的独立待办。
const starterTemplates = [
  { id: 'todo', title: '今日待办', mark: '✓', task: true },
  { id: 'shopping', title: '购物清单', mark: '≡', task: true },
  { id: 'meeting', title: '会议纪要', mark: '▤', body: '会议结论\n\n行动项\n' },
  { id: 'review', title: '复盘日记', mark: '↻', body: '今天做得好的事\n\n可以改进的事\n\n下一步\n' }
]

// 旧笔记中的非预设标签仍显示在「其它」选项上。
const customTagFor = (tag) => tag && !commonTags.includes(tag) ? tag : ''
const notePath = (id) => `/api/notes/${encodeURIComponent(id)}`
const emptyForm = () => ({ title: '', body: '', richDelta: null, tasks: [], tag: '', folderId: '' })
const rawFields = ({ title, body, richDelta, tasks, tag, folderId }) => ({
  title: title || '', body: body || '', richDelta: richDelta || null, tasks: tasks || [], tag: tag || '', folderId: folderId || ''
})

// 与服务端的有效内容比较，忽略空待办和首尾空格，但不改写正在编辑的表单。
const fieldsFor = (form) => {
  const { title, body, richDelta, tasks, tag, folderId } = rawFields(form)
  return {
    title: title.trim(),
    body: body.trim(),
    ...(richDelta ? { richDelta } : {}),
    tasks: tasks.filter((task) => task.text.trim()).map(({ id, text, done }) => ({ id, text, done: Boolean(done) })),
    tag,
    folderId
  }
}
const hasContent = ({ title, body, richDelta, tasks }) => Boolean(title || body || tasks.length || imageIds(richDelta).length)
// 待办仅换过本地 ID 不影响展示或内容，避免给逻辑上没改动的笔记写入新版本。
const sameFields = (left, right) => left.title === right.title && left.body === right.body &&
  left.tag === right.tag && left.folderId === right.folderId && left.tasks.length === right.tasks.length &&
  JSON.stringify(left.richDelta || null) === JSON.stringify(right.richDelta || null) &&
  left.tasks.every((task, index) => task.text === right.tasks[index].text && task.done === right.tasks[index].done)
const validNote = (note) => Boolean(note && note.id && Number.isInteger(note.version) && !note.deletedAt)
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 11)}${Math.random().toString(36).slice(2, 11)}`
// 微信文件和 EditorContext API 使用回调，把失败统一传到当前页的重试流程。
const nativeCall = (receiver, method, params = {}) => new Promise((resolve, reject) => {
  receiver[method]({ ...params, success: resolve, fail: reject })
})

Page({
  data: {
    title: '',
    body: '',
    tasks: [],
    tag: '',
    commonTags,
    starterTemplates,
    isNew: false,
    customTag: '',
    editorPanel: 'body',
    folderId: '',
    folderOptions: [inbox],
    folderIndex: 0,
    status: '正在打开…',
    fontClass: '',
    richEnabled: false,
    richStored: false,
    richReady: false,
    richError: '',
    richInputError: '',
    boldActive: false,
    italicActive: false,
    listActive: false,
    historyBusy: false,
    imagePicking: false,
    imageCount: 0,
    ready: false,
    loadFailed: false,
    retryable: false,
    actionBusy: false,
    navTitle: '编辑笔记',
    navTop: 20,
    navHeight: 44,
    navSide: 90,
    visibleHeight: 0,
    editorScrollTop: 0
  },
  onLoad(query = {}) {
    this.form = emptyForm()
    this.imageFiles = new Map()
    this.editorImageIds = new Map()
    this.bodyInputVersion = 0
    this.pendingImages = new Map()
    this.retiredImageFiles = []
    this.uploadedImages = new Set()
    const richEnabled = typeof wx.createSelectorQuery === 'function' && (!wx.canIUse || wx.canIUse('editor'))
    this.setData({ richEnabled })
    this.queryId = query.id || ''
    this.requestedDraftOwner = query.draftOwner || ''
    this.setNav()
    this.setData({ navTitle: this.queryId ? '编辑笔记' : '新建笔记' })
    const session = requireSession()
    if (!session) return
    this.accountId = String(session.accountId)
    return this.load()
  },
  onShow() {
    this.watchKeyboard()
    if (this.accountId) this.checkAccount()
  },
  onHide() {
    this.stopWatchingKeyboard()
  },
  onUnload() {
    // 未确认输入只在本页内存；卸载时不补发请求，也不写本机草稿。
    this.unloaded = true
    this.stopWatchingKeyboard()
    clearTimeout(this.timer)
    if (this.retiredImageFiles.length) {
      const fs = wx.getFileSystemManager()
      for (const path of this.retiredImageFiles) fs.unlink({ filePath: path, fail: () => {} })
    }
  },
  // iOS 键盘可覆盖 WebView，按弹出前的高度计算可见区；已缩小的视口由 CSS 限制。
  watchKeyboard() {
    if (this.keyboardListener || !wx.onKeyboardHeightChange || !wx.offKeyboardHeightChange) return
    const windowHeight = (wx.getWindowInfo?.() || wx.getSystemInfoSync?.())?.windowHeight
    if (!(windowHeight > 0)) return
    const listener = ({ height }) => {
      if (this.keyboardListener !== listener) return
      const visibleHeight = height > 0 ? Math.max(1, windowHeight - height) : 0
      if (visibleHeight !== this.data.visibleHeight) {
        this.setData({ visibleHeight }, () => this.revealFocusedField())
      }
    }
    this.keyboardListener = listener
    wx.onKeyboardHeightChange(listener)
  },
  stopWatchingKeyboard() {
    if (this.keyboardListener) wx.offKeyboardHeightChange(this.keyboardListener)
    this.keyboardListener = null
    this.focusedField = ''
    if (!this.unloaded && this.data.visibleHeight) this.setData({ visibleHeight: 0 })
  },
  // 键盘高度不变时也处理焦点切换，例如从正文点到待办。
  onFieldFocus({ currentTarget }) {
    this.focusedField = currentTarget.id
    this.revealFocusedField()
  },
  onFieldBlur({ currentTarget }) {
    if (this.focusedField === currentTarget.id) this.focusedField = ''
  },
  revealFocusedField() {
    const field = this.focusedField
    if (!field || !this.data.visibleHeight || this.unloaded) return
    // 正文由编辑器内部处理光标；标题和待办只滚动各自的表单。
    if (!wx.createSelectorQuery) return
    const query = wx.createSelectorQuery()
    query.select('#editor-fields').boundingClientRect()
    query.select('#editor-fields').scrollOffset()
    query.select(`#${field}`).boundingClientRect()
    query.exec(([viewport, scroll, input]) => {
      if (this.unloaded || !this.data.visibleHeight || this.focusedField !== field || !viewport || !scroll || !input) return
      const overlap = input.bottom + 12 - viewport.bottom
      if (overlap > 0) this.setData({ editorScrollTop: Math.ceil(scroll.scrollTop + overlap) })
    })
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
      richReady: false,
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
    // 明确点选某份草稿时按其槽位恢复，但仍以当前会话的归属校验为准。
    if (eligible.includes(this.requestedDraftOwner)) {
      const key = this.draftPath(this.queryId, this.requestedDraftOwner)
      const draft = this.getDraft(key)
      if (draft) return { key, draft }
    }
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
    // 仅兼容旧版草稿。原槽位保留到服务器确认，期间不写回新输入。
    this.draftKey = key
    this.legacyDraft = draft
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
      this.pendingImages = new Map(Object.entries(draft?.localImages || {}))
      const { richDelta, ...fields } = this.form
      this.setData({
        ...fields,
        richStored: Boolean(richDelta),
        richReady: false,
        richError: '',
        richInputError: '',
        imageCount: imageIds(richDelta).length,
        ready: true,
        isNew: !this.base,
        navTitle: this.base ? '编辑笔记' : '新建笔记',
        folderOptions,
        ...this.folderView(folderOptions),
        customTag: customTagFor(this.form.tag),
        fontClass: fonts[settings.fontSize] || ''
      })
      if (draft && this.hasPending()) {
        if (this.conflict) this.updateStatus('conflict', '笔记已在其他设备更新，点此处理冲突')
        else this.updateStatus('failed', '旧版草稿尚未入库，点此保存')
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
  // 旧存储槽位只读，当前输入收到回执后才能清理同一份旧草稿。
  updatePending(confirmed = false) {
    const pending = this.hasPending()
    if (confirmed && !pending && this.legacyDraft) {
      try {
        if (JSON.stringify(this.getDraft(this.draftKey)) === JSON.stringify(this.legacyDraft)) {
          wx.removeStorageSync(this.draftKey)
          for (const [id, path] of Object.entries(this.legacyDraft.localImages || {})) {
            const extension = /\.(jpe?g|png|gif|webp)$/i.exec(path)?.[0]
            if (extension && /^i[a-z0-9]{10,31}$/.test(id) &&
              path === `${wx.env?.USER_DATA_PATH}/luobi-note-${id}${extension}`) {
              // 编辑器预览可能还引用旧路径，直到离开页面才删文件。
              this.retiredImageFiles.push(path)
            }
          }
        }
        this.legacyDraft = null
      } catch (_) {
        // 不影响已确认保存；清理失败时原旧稿可由同一账号重试。
      }
    }
    this.syncGuard(pending || Boolean(this.readingBody) || Boolean(this.data.richInputError))
  },
  syncGuard(pending) {
    // 未提交内容只在当前页，系统返回同样提示不要误离开。
    const guard = pending ? '当前修改尚未保存到服务器，离开后不会保留。' : ''
    if (guard === this.guard) return
    this.guard = guard
    if (guard && wx.enableAlertBeforeUnload) wx.enableAlertBeforeUnload({ message: guard })
    if (!guard && wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload()
  },
  onTitle(event) { this.patch({ title: event.detail.value }) },
  onBody(event) {
    if (!this.form.richDelta) this.patch({ body: event.detail.value })
  },
  // 现有图片先按会话下载为临时路径，原生编辑器不会直接请求私有 API。
  onEditorReady() {
    wx.createSelectorQuery().select('#note-body').context(result => {
      if (!this.checkAccount(false) || !result?.context) return
      this.editor = result.context
      void this.loadRichBody()
    }).exec()
  },
  async loadRichBody() {
    if (!this.editor || this.richLoading || !this.checkAccount(false)) return
    this.richLoading = true
    // 重建内容时作废旧的原生读取，防止晚到的输入回执覆盖新正文。
    this.bodyInputVersion++
    this.readingBody = null
    this.setData({ richReady: false, richError: '' })
    try {
      const downloads = await Promise.allSettled(imageIds(this.form.richDelta).map(async id => {
        let path = this.imageFiles.get(id)
        if (!path) {
          path = this.pendingImages.get(id) || await downloadImage(wx, id, getSession())
          if (!this.checkAccount(false)) return
          this.imageFiles.set(id, path)
          this.editorImageIds.set(path, id)
        }
      }))
      if (!this.checkAccount(false)) return
      if (downloads.some(result => result.status === 'rejected')) throw new Error('暂时无法读取图片')
      await nativeCall(this.editor, 'setContents', { delta: toEditor(this.form.body, this.form.richDelta, this.imageFiles) })
      if (this.checkAccount(false)) this.setData({ richReady: true })
    } catch (_) {
      if (this.checkAccount(false)) this.setData({ richError: '正文或图片暂未加载，点击重试' })
    } finally {
      this.richLoading = false
    }
  },
  // 不保存 editor 导出的 HTML 或临时文件链接；未知图片不能当作合法内容。
  onRichInput({ detail = {} }) {
    if (!this.data.richReady || !this.checkAccount(false)) return
    const version = ++this.bodyInputVersion
    if (Array.isArray(detail.delta?.ops)) {
      this.readingBody = null
      return this.applyRichBody(detail.delta)
    }
    // 原生事件缺少 Delta 时读当前正文；空白和图片都不能仅凭 text 判断。
    clearTimeout(this.timer)
    this.syncGuard(true)
    const apply = (delta) => {
      if (version !== this.bodyInputVersion) return
      this.readingBody = null
      if (!this.data.richReady || !this.checkAccount(false)) return
      this.applyRichBody(delta)
    }
    this.readingBody = nativeCall(this.editor, 'getContents').then(result => apply(result.delta), () => apply(null))
    return this.readingBody
  },
  applyRichBody(delta) {
    try {
      const change = fromEditor(delta, this.editorImageIds)
      this.setData({ richInputError: '', imageCount: imageIds(change.richDelta).length })
      this.patch(change)
    } catch (error) {
      clearTimeout(this.timer)
      this.setData({ richInputError: error.message })
      this.syncGuard(true)
    }
  },
  formatBody(event) {
    if (!this.data.richReady || this.data.actionBusy || this.data.imagePicking || this.data.historyBusy || !this.checkAccount(false)) return
    const format = event.currentTarget.dataset.format
    if (format === 'bold' || format === 'italic') this.editor.format(format)
    if (format === 'list') this.editor.format('list', 'bullet')
  },
  // 选区变化后，高亮该位置真实生效的格式。
  onFormatStatus({ detail = {} }) {
    if (!this.data.richReady || !this.checkAccount(false)) return
    const boldActive = Boolean(detail.bold)
    const italicActive = Boolean(detail.italic)
    const listActive = ['bullet', 'ordered'].includes(detail.list)
    if (this.data.boldActive !== boldActive || this.data.italicActive !== italicActive || this.data.listActive !== listActive) {
      this.setData({ boldActive, italicActive, listActive })
    }
  },
  // 撤销/重做之后读取正文，和键入走同一条草稿与自动保存路径。
  async editHistory(event) {
    const direction = event.currentTarget.dataset.direction
    if (!['undo', 'redo'].includes(direction) || !this.data.richReady || this.data.actionBusy ||
      this.data.imagePicking || this.data.historyBusy || !this.checkAccount(false)) return
    this.setData({ historyBusy: true })
    try {
      await nativeCall(this.editor, direction)
      const contents = await nativeCall(this.editor, 'getContents')
      if (this.checkAccount(false)) await this.onRichInput({ detail: contents })
    } catch (error) {
      if (this.checkAccount(false)) showError('无法恢复编辑记录', error instanceof Error ? error : null)
    } finally {
      if (!this.unloaded && !this.leaving) {
        this.setData({ historyBusy: false })
        if (['queued', 'saving'].includes(this.state)) void this.flush(false)
      }
    }
  },
  // 即使上一次点击还排在队列里，也不能把模板盖到已写入的内容上。
  async applyTemplate(event) {
    if (!this.data.ready || this.data.actionBusy || this.data.imagePicking || this.data.historyBusy || this.base ||
      this.form.title || this.form.body || this.form.richDelta || this.form.tasks.length ||
      (this.data.richEnabled && !this.data.richReady) || !this.checkAccount(false)) return
    const template = starterTemplates.find(item => item.id === event.currentTarget.dataset.template)
    if (!template) return
    const tasks = template.task ? [{ id: `t${stamp()}`, text: '', done: false }] : []
    this.patch({ title: template.title, body: template.body || '', tasks })
    // 清单模板仍直接显示第一条待办，正文模板留在书写区。
    if (template.task) this.switchEditorPanel('tasks')
    if (this.data.richEnabled && template.body) await this.loadRichBody()
  },
  async addImage() {
    if (!this.data.richReady || this.data.actionBusy || this.data.imagePicking || this.data.historyBusy || !this.checkAccount()) return
    if (this.data.imageCount >= maxImages) return wx.showToast({ title: '一篇最多插入 9 张图片', icon: 'none' })
    if (typeof wx.chooseMedia !== 'function') return showError('无法插入图片', new Error('请升级微信后重试'))
    this.setData({ imagePicking: true })
    try {
      const selected = await nativeCall(wx, 'chooseMedia', { count: 1, mediaType: ['image'], sizeType: ['compressed'] })
      if (!this.checkAccount(false)) return
      const file = selected.tempFiles?.[0]
      if (!file?.tempFilePath) return
      if (file.size > imageLimit) throw new Error('单张图片不能超过 20 MB')
      const id = this.editorImageIds.get(file.tempFilePath) || `i${stamp()}`
      // 只使用微信选择器临时文件，上传确认前不写用户目录。
      this.pendingImages.set(id, file.tempFilePath)
      this.imageFiles.set(id, file.tempFilePath)
      this.editorImageIds.set(file.tempFilePath, id)
      await nativeCall(this.editor, 'insertImage', {
        src: file.tempFilePath, width: '100%', alt: '笔记图片', data: { local: file.tempFilePath }
      })
      if (!this.checkAccount(false)) return
      const contents = await nativeCall(this.editor, 'getContents')
      if (this.checkAccount(false)) {
        await this.onRichInput({ detail: contents })
        if (!imageIds(this.form.richDelta).includes(id)) throw new Error('请确认图片已插入正文')
      }
    } catch (error) {
      if (this.checkAccount(false) && !String(error.errMsg || '').includes('cancel')) {
        showError('无法插入图片', error instanceof Error ? error : new Error('请重新选择图片后重试'))
      }
    } finally {
      if (!this.unloaded && !this.leaving) {
        this.setData({ imagePicking: false })
        if (['queued', 'saving'].includes(this.state)) void this.flush(false)
      }
    }
  },
  previewImages() {
    if (!this.data.richReady || !this.checkAccount(false)) return
    const urls = imageIds(this.form.richDelta).map(id => this.imageFiles.get(id)).filter(Boolean)
    if (urls.length) wx.previewImage({ urls, current: urls[0] })
  },
  // 切换时保留同一个正文组件及撤销历史，不让上一块的键盘留在新面板。
  switchEditorPanel(panel) {
    if (!this.data.ready || this.data.actionBusy || this.data.imagePicking || this.data.historyBusy ||
      this.data.editorPanel === panel) return false
    this.focusedField = ''
    if (this.data.visibleHeight) wx.hideKeyboard?.({ fail: () => {} })
    this.setData({ editorPanel: panel, editorScrollTop: 0 })
    return true
  },
  toggleOrganize() {
    this.switchEditorPanel(this.data.editorPanel === 'details' ? 'body' : 'details')
  },
  toggleTasks() {
    this.switchEditorPanel(this.data.editorPanel === 'tasks' ? 'body' : 'tasks')
  },
  addTaskFromBody() {
    if (this.switchEditorPanel('tasks')) this.addTask()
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
  // 只带走未完成项的独立副本，编辑页保留原状态，不通过路由传递笔记正文。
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
      content: `复制 ${lines.length} 项到手边，离线可勾选，不会改动原笔记。微信登录后副本也会同步。`,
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
    const fields = { ...change }
    delete fields.richDelta
    this.setData({ ...fields, richStored: Boolean(this.form.richDelta), ...tagView, ...this.folderView() })
    clearTimeout(this.timer)
    this.updatePending()
    // 请求失败后不因继续输入而静默重试，页面保留最新未提交输入。
    if (this.state === 'failed' || this.state === 'conflict') {
      if (!this.hasPending()) this.updateStatus('idle', this.base ? '已保存' : prompt)
      return
    }
    if (this.hasPending()) this.updateStatus('queued', '正在保存…')
    if (this.hasPending() || this.saving) this.timer = setTimeout(() => this.flush(false), 350)
    else this.updateStatus('idle', this.base ? '已保存' : prompt)
  },
  // 等待同一个保存循环；每次提交后以服务器版本为基线检查最新输入。
  flush(manual = true) {
    clearTimeout(this.timer)
    if (this.readingBody) return this.readingBody.then(() => this.flush(manual))
    if (this.data.imagePicking || this.data.historyBusy || this.data.richInputError) return Promise.resolve(false)
    if (this.saving) return this.saving
    if (!this.data.ready || !this.checkAccount()) return Promise.resolve(false)
    if (this.state === 'conflict' || (!manual && this.state === 'failed')) return Promise.resolve(false)
    // 暴露本次保存循环，连点和防抖回调都等待同一个结果。
    this.saving = this.persist().finally(() => { this.saving = null })
    return this.saving
  },
  async persist() {
    while (this.checkAccount() && !this.readingBody && !this.data.imagePicking && !this.data.historyBusy && !this.data.richInputError) {
      const desired = fieldsFor(this.form)
      if (!this.hasPending(desired)) {
        this.updatePending()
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
      if (!creating && !this.putAttempt) {
        // null 明确表示新版正在移除格式；旧客户端仍可省略该字段。
        const fields = this.base.fields.richDelta && !desired.richDelta ? { ...desired, richDelta: null } : desired
        this.putAttempt = { version: this.base.version, fields }
      }
      const attempt = creating ? this.createAttempt : this.putAttempt
      const data = creating ? { ...attempt.fields, requestId: attempt.requestId } : { ...attempt.fields, version: attempt.version }
      this.updatePending()
      this.updateStatus('saving', '正在保存…')
      let note
      try {
        // 优先传图片，再提交引用它们的同一个笔记版本。
        for (const id of imageIds(attempt.fields.richDelta)) {
          const path = this.pendingImages.get(id)
          if (!path || this.uploadedImages.has(id) || imageIds(this.base?.fields.richDelta).includes(id)) continue
          await uploadImage(wx, id, path, getSession())
          if (!this.checkAccount(false)) return false
          this.uploadedImages.add(id)
        }
        const result = await request({ path: creating ? '/api/notes' : notePath(this.base.id), method: creating ? 'POST' : 'PUT', data })
        if (!this.checkAccount(false)) return false
        if (result.kept && this.base) {
          this.putAttempt = null
          this.updatePending()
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
        if (!creating && !error.imageUpload && error.status === 409 && validNote(other) && other.id === this.base.id &&
          other.version === attempt.version + 1 && sameFields(attempt.fields, fieldsFor(other))) {
          note = other
        } else {
          // 明确拒绝的参数可修正后再提交；超时和服务端故障则保留原请求供重播。
          if ([400, 413, 422].includes(error.status)) {
            if (creating) this.createAttempt = null
            else this.putAttempt = null
            if (error.status === 422) this.uploadedImages.clear()
          }
          if (!creating && !error.imageUpload && error.status === 409) {
            this.conflict = other || true
            this.updatePending()
            this.updateStatus('conflict', '笔记已在其他设备更新，点此处理冲突')
          } else {
            this.updatePending()
            this.updateStatus('failed', error.imageUpload ? '图片未保存，点此重试' : '保存失败，点此重试')
            if (error.status && error.status !== 401) showError('保存失败', error)
          }
          return false
        }
      }
      this.base = this.makeBase(note)
      this.createId = null
      this.createAttempt = null
      this.putAttempt = null
      if (creating) this.setData({ navTitle: '编辑笔记', isNew: false })
      // 创建重播或保存后读取可能拿到其他设备的版本，不把它当作本机快照继续覆盖。
      const expectedVersion = creating ? 1 : attempt.version + 1
      const acknowledged = sameFields({ ...attempt.fields, folderId: this.base.fields.folderId }, this.base.fields) &&
        note.version <= expectedVersion
      if (!acknowledged && this.hasPending()) {
        this.conflict = note
        this.updatePending()
        this.updateStatus('conflict', '笔记已在其他设备更新，点此处理冲突')
        return false
      }
      // 文件夹可能刚被另一端删除；仅当输入仍使用这个快照里的归档时，应用后端归属。
      if (acknowledged && this.form.folderId === attempt.fields.folderId && this.form.folderId !== this.base.fields.folderId) {
        this.form = { ...this.form, folderId: this.base.fields.folderId }
        this.setData({ folderId: this.form.folderId, ...this.folderView() })
      }
      this.updatePending(acknowledged)
    }
    return false
  },
  // 版本冲突必须由用户明确选择是否用当前输入覆盖；覆盖仍带版本条件。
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
        if (this.checkAccount(false)) showError('无法读取服务器版本，输入仍在当前页', error)
        return
      }
    }
    if (!validNote(remote) || remote.id !== this.base.id) {
      showError('无法覆盖服务器版本', new Error('原笔记已不可编辑，当前输入仍在编辑页中。'))
      return
    }
    wx.showModal({
      title: '笔记版本冲突',
      content: '其他设备已修改这条笔记。要用当前输入覆盖服务器版本吗？取消可留在此页继续编辑。',
      confirmText: '确认覆盖',
      confirmColor: '#993e30',
      success: (result) => {
        if (!result.confirm || !this.checkAccount() || this.state !== 'conflict') return
        this.base = this.makeBase(remote)
        this.putAttempt = null
        this.conflict = null
        this.updateStatus('queued', '正在保存…')
        this.updatePending()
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
    if (this.exiting || this.data.actionBusy || !this.data.ready || this.data.imagePicking || this.data.historyBusy || this.data.richInputError) return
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
  // 自定义返回先尝试保存。失败时允许留在页面，明确放弃才离开。
  async goBack() {
    if (this.exiting || this.data.actionBusy || this.data.imagePicking || this.data.historyBusy) return
    if (!this.data.ready) return this.navigateAway()
    // 正文异常也能显式放弃；不得只因当前输入无法转换而卡住返回。
    if (!this.data.richInputError && !['failed', 'conflict', 'kept'].includes(this.state)) await this.done()
    if (this.leaving || this.unloaded || !this.checkAccount(false) || !(this.data.richInputError || this.hasPending())) return
    wx.showModal({
      title: '放弃尚未保存的修改？',
      content: '当前修改尚未保存到服务器，离开后不会保留。',
      cancelText: '继续编辑',
      confirmText: '放弃',
      confirmColor: '#993e30',
      success: (result) => { if (result.confirm && this.checkAccount(false)) this.navigateAway() }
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
        this.updatePending(true)
        this.navigateAway()
      } else {
        this.base = this.makeBase(result.note)
        this.updatePending()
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

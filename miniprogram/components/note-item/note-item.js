Component({
  properties: {
    note: { type: Object, value: {} },
    // 回收站不强调置顶样式。
    showPin: { type: Boolean, value: true }
  },
  methods: {
    open() {
      this.triggerEvent('open', { id: this.data.note.id })
    }
  }
})

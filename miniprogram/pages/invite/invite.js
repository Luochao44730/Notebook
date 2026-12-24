const shareTitle = '落笔记事本｜记取件码、写清单、记收支'

Page({
  data: { timelinePreview: false },
  onShow() {
    // 从朋友圈点开时微信提供只读单页，不能跳转，也不能调用分享菜单。
    const getOptions = wx.getEnterOptionsSync || wx.getLaunchOptionsSync
    const timelinePreview = typeof getOptions === 'function' && getOptions.call(wx)?.scene === 1154
    this.setData({ timelinePreview })
    if (!timelinePreview && typeof wx.showShareMenu === 'function') {
      wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'], fail: () => {} })
    }
  },
  // 按钮和微信菜单都只转发公开介绍，不读取本机记录或账号。
  onShareAppMessage() {
    return {
      title: shareTitle,
      path: '/pages/invite/invite'
    }
  },
  // 朋友圈只分享当前公开页，显式清空参数，不沿用入页时携带的查询。
  onShareTimeline() {
    return { title: shareTitle, query: '' }
  },
  // 好友可以直接进入手边，不经过登录或笔记服务。
  startUsing() {
    if (!this.data.timelinePreview) wx.switchTab({ url: '/pages/pocket/pocket' })
  }
})

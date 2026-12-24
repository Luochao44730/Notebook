// 图片走微信原生文件接口，所有请求都带当前笔记会话，不生成公开链接。
const { apiBase, getSession, request } = require('../api.js')

function requestOptions(id, session) {
  const base = apiBase()
  if (!base || !session?.token || !/^i[a-z0-9]{10,31}$/.test(id)) throw new Error('暂时无法访问笔记图片')
  return {
    url: `${base}/api/note-images/${id}`,
    header: { Authorization: `Bearer ${session.token}` },
    timeout: 60000
  }
}

// 会话失效仍交给现有请求层处理；旧图片请求不得注销后来切换的账号。
function checkUnauthorized(status, session) {
  if (status === 401 && getSession()?.token === session.token) {
    void request({ path: '/api/session' }).catch(() => {})
  }
}

function uploadImage(wx, id, path, session) {
  return new Promise((resolve, reject) => {
    const failed = (message, status) => reject(Object.assign(new Error(message), { status, imageUpload: true }))
    wx.uploadFile({
      ...requestOptions(id, session), filePath: path, name: 'image',
      success(result) {
        checkUnauthorized(result.statusCode, session)
        let body
        try { body = JSON.parse(result.data) } catch (_) { /* 非 API 响应不能当作上传成功 */ }
        if (result.statusCode === 200 && body?.id === id) resolve()
        else failed(body?.message || '未确认图片上传，请重试', result.statusCode)
      },
      fail: () => failed('图片上传失败，请检查网络后重试')
    })
  })
}

function downloadImage(wx, id, session) {
  return new Promise((resolve, reject) => {
    wx.downloadFile({
      ...requestOptions(id, session),
      success(result) {
        checkUnauthorized(result.statusCode, session)
        if (result.statusCode === 200 && result.tempFilePath) resolve(result.tempFilePath)
        else reject(new Error('暂时无法读取图片'))
      },
      fail: () => reject(new Error('图片加载失败，请检查网络后重试'))
    })
  })
}

module.exports = { uploadImage, downloadImage }

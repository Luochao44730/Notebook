const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

// 只信任微信注入的身份，不为本地笔记建立云端副本。
exports.main = async () => {
  const { OPENID } = cloud.getWXContext()
  if (!OPENID) return { error: '未识别微信用户' }
  const token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`
  const expiresAt = Date.now() + 30 * 24 * 60 * 60 * 1000
  await cloud.database().collection('sessions').add({
    data: {
      openid: OPENID,
      token,
      expiresAt,
      revoked: false,
      createdAt: Date.now()
    }
  })
  return { token, expiresAt }
}

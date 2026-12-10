const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

// 只撤销当前用户持有的这次会话，避免凭据被拿来注销别人的登录。
exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  if (!OPENID || !event.token) return { ok: false }
  await cloud.database().collection('sessions').where({
    openid: OPENID,
    token: event.token,
    revoked: false
  }).update({
    data: { revoked: true }
  })
  return { ok: true }
}

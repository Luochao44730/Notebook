// 用小程序临时登录码向微信换取 OpenID。AppSecret 只留在服务器环境变量里。
async function exchangeCode(code) {
  const appid = process.env.WX_APPID
  const secret = process.env.WX_SECRET
  if (!appid || !secret) throw failure(503, '微信登录暂不可用')
  const url = new URL('https://api.weixin.qq.com/sns/jscode2session')
  url.searchParams.set('appid', appid)
  url.searchParams.set('secret', secret)
  url.searchParams.set('js_code', code)
  url.searchParams.set('grant_type', 'authorization_code')
  let data
  // 不跟随携带密钥的请求重定向，并给客户端的 10 秒请求留出响应时间。
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(6000), redirect: 'error' })
    if (!response.ok) throw new Error('微信服务返回异常')
    data = await response.json()
  } catch {
    throw failure(503, '暂时无法连接微信，请稍后重试')
  }
  if ([40029, 40163].includes(data?.errcode)) throw failure(401, '微信登录凭证已失效，请重试')
  if (data?.errcode === 45011) throw failure(429, '登录过于频繁，请稍后重试')
  if (typeof data?.openid !== 'string' || !data.openid) throw failure(503, '微信登录暂不可用')
  return { openid: data.openid }
}

// 对外提供固定文案，不回传微信原始响应或请求地址。
function failure(status, message) {
  return Object.assign(new Error(message), { status })
}

module.exports = { exchangeCode }

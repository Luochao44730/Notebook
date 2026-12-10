// HTTP 边界：限制请求体，统一返回 JSON，并隔离网络或应用异常。
const http = require('node:http')

function createHttpServer(app, { maxBodyBytes = 256 * 1024 } = {}) {
  return http.createServer({ headersTimeout: 10000, requestTimeout: 30000 }, async (request, response) => {
    let result
    try {
      const body = await readBody(request, maxBodyBytes)
      result = await app.handle({ method: routeMethod(request), path: request.url, headers: request.headers, body })
    } catch (error) {
      if (error === TOO_LARGE) {
        request.resume()
        result = { status: 413, body: { message: '请求内容过大' } }
      } else if (error === INVALID_BODY) {
        result = { status: 400, body: { message: '请求格式不正确' } }
      } else {
        result = { status: 500, body: { message: '请求失败' } }
      }
    }
    if (response.destroyed) return
    response.writeHead(result.status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...(result.status === 413 ? { connection: 'close' } : {})
    })
    response.end(JSON.stringify(result.body))
  })
}

const TOO_LARGE = Symbol('too large')
const INVALID_BODY = Symbol('invalid body')

// 小程序不支持 PATCH；仅笔记的指定写入路由接受 POST 兼容写法。
function routeMethod(request) {
  const override = request.headers['x-http-method-override']
  if (!override) return request.method
  const path = request.url.split('?')[0]
  if (request.method === 'POST' && (
    (/^\/api\/notes\/[^/]+$/.test(path) && ['PATCH', 'DELETE'].includes(override)) ||
    (/^\/api\/notes\/[^/]+\/permanent$/.test(path) && override === 'DELETE')
  )) return override
  throw INVALID_BODY
}

// 逐块检查实际字节数；发现超限时保留连接，先发送 413 再关闭。
async function readBody(request, limit) {
  if (Number(request.headers['content-length']) > limit) throw TOO_LARGE
  const chunks = []
  let bytes = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > limit) throw TOO_LARGE
    chunks.push(chunk)
  }
  if (!bytes) return {}
  let body
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw INVALID_BODY
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw INVALID_BODY
  return body
}

module.exports = { createHttpServer }

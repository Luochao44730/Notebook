// HTTP 边界：限制请求体，统一返回 JSON，并隔离网络或应用异常。
const http = require('node:http')
const { imageLimit } = require('./images')

function createHttpServer(app, { maxBodyBytes = 256 * 1024 } = {}) {
  return http.createServer({ headersTimeout: 10000, requestTimeout: 30000 }, async (request, response) => {
    let result
    try {
      const method = routeMethod(request)
      const path = request.url.split('?')[0]
      const body = method === 'POST' && /^\/api\/note-images\/i[a-z0-9]{10,31}$/.test(path)
        ? await readImage(request) : await readBody(request, maxBodyBytes)
      result = await app.handle({ method, path: request.url, headers: request.headers, body })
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
    if (result.bytes) {
      response.writeHead(result.status, {
        'content-type': result.mime,
        'content-length': result.bytes.length,
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff'
      })
      response.end(result.bytes)
      return
    }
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

// 逐块检查实际字节数；只有图片上传端点放宽上限，普通 JSON 仍限制 256 KB。
async function readBytes(request, limit) {
  if (Number(request.headers['content-length']) > limit) throw TOO_LARGE
  const chunks = []
  let bytes = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > limit) throw TOO_LARGE
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, bytes)
}

async function readBody(request, limit) {
  const buffer = await readBytes(request, limit)
  if (!buffer.length) return {}
  let body
  try {
    body = JSON.parse(buffer.toString('utf8'))
  } catch {
    throw INVALID_BODY
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw INVALID_BODY
  return body
}

// 小程序 wx.uploadFile 固定使用 multipart，由 Node 的表单解析器读取单张图片。
async function readImage(request) {
  const type = request.headers['content-type'] || ''
  if (!/^multipart\/form-data\s*;/i.test(type)) throw INVALID_BODY
  const buffer = await readBytes(request, imageLimit + 64 * 1024)
  let parts
  try {
    parts = await new Response(buffer, { headers: { 'Content-Type': type } }).formData()
  } catch (_) {
    throw INVALID_BODY
  }
  const images = parts.getAll('image')
  if ([...parts].length !== 1 || images.length !== 1 || typeof images[0] === 'string') throw INVALID_BODY
  if (images[0].size > imageLimit) throw TOO_LARGE
  return { bytes: Buffer.from(await images[0].arrayBuffer()) }
}

module.exports = { createHttpServer }

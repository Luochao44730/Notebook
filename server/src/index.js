// 落笔后端只监听本机端口，不占用 80/443。同一台服务器上的其他应用使用各自的端口和数据库。
const { createApp } = require('./app')
const { createHttpServer } = require('./http')
const { createPool, loadEnv } = require('./db')
const { exchangeCode } = require('./wechat')

loadEnv()

const pool = createPool(process.env.DB_NAME || 'luobi')
const app = createApp({ pool, exchange: exchangeCode })
const port = Number(process.env.PORT || 3101)

const server = createHttpServer(app)

// 无访问流量时也自动清理；失败只记录固定消息，下次定时运行重试。
let purging = false
async function purge() {
  if (purging) return
  purging = true
  try {
    await app.purgeExpiredNotes()
  } catch {
    console.error('落笔最近删除清理失败')
  } finally {
    purging = false
  }
}
const timer = setInterval(purge, 60 * 60 * 1000)
timer.unref()

server.listen(port, '127.0.0.1', () => {
  console.log(`落笔后端已在 http://127.0.0.1:${port}`)
  void purge()
})

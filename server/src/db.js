// 读取本地连接配置，并创建指向服务器数据库的连接池。
const fs = require('fs')
const path = require('path')
const mysql = require('mysql2/promise')

function loadEnv() {
  const file = path.join(__dirname, '../.env')
  if (!fs.existsSync(file)) return
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
  for (const line of lines) {
    const matched = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (matched && process.env[matched[1]] === undefined) process.env[matched[1]] = matched[2]
  }
}

function createPool(database) {
  return mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database,
    waitForConnections: true,
    connectionLimit: 4,
    // BIGINT 账号主键不能经由 JavaScript Number 舍入，否则可能破坏归属判断。
    supportBigNumbers: true,
    bigNumberStrings: true,
    charset: 'utf8mb4'
  })
}

module.exports = { loadEnv, createPool }

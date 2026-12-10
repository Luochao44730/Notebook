# 落笔记事本

首版联网后自动以游客身份使用。笔记和设置由自建后端写入 MariaDB，只有后端确认写入才显示「已保存」；本地草稿不算已保存数据。在「我的」用微信登录并认领后，才可在其他设备读取同一份数据。认领前清除小程序数据会丢失游客凭证。不需要开通云开发，不迁移开发阶段的本地测试数据，也不提供内容分享。

## 本地联调

1. 在 `server` 下执行 `npm ci`，从 `.env.example` 准备 `.env`，填写数据库连接及 `WX_APPID`、`WX_SECRET`。不要把密钥填到小程序或示例文件。
2. 如果使用服务器数据库，通过 SSH 把本机 `127.0.0.1:3307` 转发到服务器的 `127.0.0.1:3306`；本地 API 用 `npm start` 启动，监听 `127.0.0.1:3101`。
3. 用微信开发者工具导入 `notebook`。开发版默认访问本机 API；若工具拦截本机 HTTP，可在项目详情的本地设置里临时关闭合法域名校验。体验版和正式版不使用本机地址。
4. 在模拟器先验证游客新建、编辑、排序、搜索、文件夹和最近删除，再到「我的」使用具有该 AppID 开发权限的微信账号登录并认领。退出后应进入独立游客身份，再次登录同一微信应读回已认领的数据。断网编辑时应显示未保存，恢复网络后可重试。

后端 `npm test` 使用独立测试库和模拟微信换票，不验证真实 AppSecret。`DB_NAME_TEST` 应指向专用测试库。新库使用 `server/schema.sql` 初始化；已有库按顺序执行 `server/migrations/001_note_create_requests.sql`、`server/migrations/002_guest_claim.sql`。

## 服务器部署

- 代码保存在本地 `server/`，服务端部署到 `/opt/luobi/server`。用独立的 `luobi-api` 系统账号运行；`server/deploy/luobi.service` 是 systemd 配置示例，要求 Node.js 22 或更新版本。若 Node 安装路径不同，调整 `ExecStart`。
- 把后端配置单独放在 `/etc/luobi/server.env`，限制读取权限，数据库连接采用 `127.0.0.1:3306`。安装依赖时执行 `npm ci --omit=dev`。不要把开发 `.env`、测试代码或 `node_modules` 从工作区上传。
- `luobi` 与测试库都在服务器 MariaDB 上。生产服务应使用仅有 `luobi` 库日常读写权限的账号；测试用账号与上线应用分开。数据库端口不对公网开放。
- 已有 `luobi` 库在启动新版服务前，由数据库管理员按上述顺序执行增量迁移。迁移保留已有微信账号和数据；日常使用的应用账号无需 DDL 权限。
- 共享反向代理继续负责 80/443。将 `server/deploy/nginx-location.conf` 合入分配给落笔的 HTTPS 站点，再配置微信公众平台的 `request` 合法域名。最后把同一 HTTPS 地址填入 `miniprogram/config.js` 的 `apiBase` 并用真机验证。不要替换其他站点的代理配置。

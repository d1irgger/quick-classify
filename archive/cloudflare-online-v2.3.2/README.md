> **历史归档（v2.3.2 线上版）**
>
> 这份 Cloudflare 线上版代码仅保留作参考，公开网站已经下线，不是当前使用入口。当前版本请看仓库根目录 [README.md](../../README.md)。

# 快听分类 · Cloudflare 线上版

这是「快听分类」的 Cloudflare Workers 版本：前端作为 Static Assets 发布，Worker 无状态代理 QQ 音乐接口。无需自建服务器，手机和电脑都能直接打开使用。

## 功能

- QQ 音乐扫码登录；手机可拉起 QQ 音乐 App 确认，手动粘贴 Cookie 作为备用。
- 登录后自动读取“我喜欢”、自建歌单和可读取的收藏歌单。
- 每首先听 30 秒，或切换到 15 / 20 / 30 秒高潮片段。
- 最多 6 个分类歌单；点选即实时写入并自动下一首，电脑端也可使用自定义快捷键。
- 播放页内直接更换歌单；移动端信息区支持点按暂停/继续、左右滑切歌。
- 暖象牙、珊瑚橙亮色界面，适配手机与桌面。

## 数据与隐私

- Worker 不保存 QQ Cookie，也不使用 KV、Durable Objects 或 secret。
- Cookie、分类歌单、快捷键和分类记录只保存在当前浏览器的 `localStorage`。
- 需要账号的请求会把 Cookie 临时发给 Worker，再由 Worker 转发到 QQ 音乐域名；Worker 不落盘、不回显。
- 换浏览器或设备需要重新登录并设置分类歌单；清除站点数据会删除本机记录。
- 不要在公共电脑保存登录状态。怀疑 Cookie 泄露时，请清除站点数据并重新登录。

> 登录、歌单读取、播放和写入使用 QQ 音乐非官方接口，可能受接口变化、登录状态或风控影响。请仅用于自己的账号。

## 本地运行

需要 Node.js 20 或更新版本。

```bash
cd archive/cloudflare-online-v2.3.2
npm ci
npm run check
npm test
npm run dev
```

本地地址以 Wrangler 输出为准，通常是 `http://localhost:8787`。不要把真实 Cookie 写进文件、命令或日志。

## 部署到 Cloudflare

```bash
cd archive/cloudflare-online-v2.3.2
npm ci
npx wrangler login
npm run deploy
```

默认使用 `workers.dev` 地址。绑定自己的域名时，在 Cloudflare 控制台为 Worker 添加 Custom Domain，或在本地 `wrangler.jsonc` 中加入自己的 `routes`；不要把个人域名配置提交到公开仓库。

线上版默认没有访问密码：知道地址的人可以使用自己的 QQ 账号登录并调用代理。建议在 Cloudflare 为 `/api/` 配置限流规则，并按需要开启 Bot Fight Mode。若要公开给多人使用，请先评估免费额度、接口风控和滥用风险。

## 项目结构

```text
archive/cloudflare-online-v2.3.2/
├── public/          # 页面、样式、浏览器端逻辑与 PWA 清单
├── src/             # Worker、QQ 音乐接口与扫码登录
├── test/            # 核心行为与安全测试
├── package.json
└── wrangler.jsonc   # 通用部署配置，不含个人域名
```

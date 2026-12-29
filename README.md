# dsh-jiandu-usage

在 DeepSeek Harness（DSH）侧边栏底部实时显示 **简渡 API** 的剩余额度、用量和请求量。

> A DSH bundle that puts a live 简渡 API usage widget in the sidebar footer.

![sidebar widget](docs/preview.svg)

## 显示内容

| 指标 | 说明 | 数据来源 |
| --- | --- | --- |
| 剩余额度 | 账户当前可用额度 | `/api/usage/token/` → `user_quota.total_available` |
| 历史用量 | 该令牌累计消耗 | `/api/usage/token/` → `user_quota.total_used` |
| 请求量 | 最近 1h / 6h / 24h / 7d 的请求数与消耗 | `/api/log/token` 按 `created_at` 本地分桶 |

金额按站点自己的展示规则换算，不是写死的美元：

```
amount = quota / quota_per_unit × exchange_rate
```

`quota_per_unit`、`quota_display_type`、`usd_exchange_rate` 都读自 `/api/status`，所以站点切到 USD / CNY / 自定义货币时会自动跟随。

## 交互

- **展开态**（侧边栏宽）：两行统计条 —— `简渡` + 剩余额度，第二行是 `¥x.xxxx / 近 24 小时 · N 次`。点一下展开明细面板：剩余额度、历史用量、1h/6h/24h/7d 用量与请求数、令牌名、更新时间、刷新按钮。
- **折叠态**（56px 轨）：缩成一个 `¥` + 紧凑金额的小方块，悬停看完整提示，点一下强制刷新。
- **自动刷新**：每 60 秒一次；页面切到后台时暂停，切回前台立刻拉一次。Host 侧还有 30 秒缓存 + 并发去重，所以开多个标签页也只打一次上游。

## 安装

### 从 GitHub 安装

在 DSH 会话里让 Agent 执行 `plugin_manager`：

```
install_bundle target = "github:kbaihzj/dsh-jiandu-usage"
```

这是一个标准的 pnpm 依赖描述，插件管理器会把它装进当前 profile 的 `node_modules`。

### 从本地目录安装

```bash
git clone https://github.com/kbaihzj/dsh-jiandu-usage.git
```

然后 `plugin_manager` → `install_bundle`，target 填克隆下来的目录路径。本地目录安装是 junction 链接，改完源码不用重装，适合自己改。

## 配置

插件需要凭据 **`JD_API_KEY`**，取的是简渡后台的 **API 令牌**（`sk-` 开头），不是网页登录后拿到的 access token。

在 DSH 的凭据设置里新增一条：

```
JD_API_KEY = sk-xxxxxxxxxxxxxxxx
```

也可以写进 `$DSH_HOME/.credentials.yaml` 的 `refs:` 段。

> **密钥不会被送到浏览器。** 所有上游请求都由 Host 半发起，浏览器只从插件自己的 `/dsh-jiandu-usage/state` 路由取聚合后的快照。

## 为什么不用 `/api/user/self`

简渡面板（New API）的网页概览页读的是 `/api/user/self` 的 `quota` / `used_quota` / `request_count`，但这些端点只认网页会话 token。用 API 令牌请求它们会稳定返回：

```json
{ "code": "ACCESS_TOKEN_LEGACY_RETIRED",
  "message": "Legacy access tokens have been retired. Create a new access token in security settings" }
```

所以本插件改走三个对 API 令牌有效的端点：`/v1/dashboard/billing/*`、`/api/usage/token/`、`/api/log/token`。好处是不需要账号密码。

## 已知限制

- **`/api/log/token` 会忽略分页与时间过滤。** `page_size`、`p`、`start_timestamp`、`end_timestamp`、`type` 传什么都返回全量日志，所以时间窗口只能在本地按 `created_at` 分桶计算。日志会一直累积，响应体大约每千条约 90 KB；量很大之后这个请求会变慢，届时需要改成增量拉取。
- **只针对简渡 API。** 端点是 New API 的，其他 New API 站点大体通用，但 `API_BASE` 目前写死在 `index.js` 里。需要换站点的话改那个常量即可（后续可能做成配置项）。
- **请求量是"日志里还在的请求数"**，不是计费系统里的绝对计数。日志被清理或截断时，长窗口的请求数会偏小。

## 稳定性

侧边栏曾经偶发显示 `fetch failed`。原因是 Host 进程连续运行数天，Node 的 undici 会复用 keep-alive 连接池里的 socket；上游把空闲连接掐掉后，下一条复用它的请求会直接抛 `TypeError: fetch failed`，真实原因藏在 `error.cause` 里。这类失败是一次性的，重发通常立刻成功，但旧代码把它当成永久错误钉在屏幕上。

自 v1.0.1 起：

- 传输层失败最多重试 3 次（线性退避），HTTP 状态错误不重试；
- 错误文本带上 `cause.code` 与 `cause.message`，不再只有一句 `fetch failed`；
- Host 侧 30 秒缓存只缓存成功结果，一次抖动不会占住缓存位；
- 客户端轮询失败后 5 秒自动重试，不用干等下一个 60 秒周期。

## 兼容性

面向 **DSH 0.4.0-rc.1** 构建并验证，`package.json` 声明 `engines.dsh: "^0.4.0-rc.1"`：低于该版本的 DSH 会在安装/激活时以 `incompatible-version` 拒绝加载，而不是装上去半死不活。

0.4 的令牌表里去掉了 `--dsw-alias-label-tertiary`，样式已改成 `var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))`，新旧版本都能正常显示弱化文字。`sidebar.footer.action` 的 owner props 仍是 `{ wide: boolean }`，组件本身无需改动。


## 实现

```
dsh-jiandu-usage/
├─ index.js           Host 半：读凭据、并行拉三个端点、分桶、缓存、暴露 /dsh-jiandu-usage/state
├─ client.js          Client 半：sidebar.footer.action 组件，60 秒轮询
├─ cordis.patch.yml   bundle 插入声明
├─ locale/{zh,en}.json 插件名与描述
├─ icon.svg
└─ docs/DETAIL.md
```

Host 半 `export const inject = ['webServer', 'credentials']`，用 `ctx.webServer.register({ kind: 'prefix' })` 注册路由；Client 半通过 `ctx.slots.inject('sidebar.footer.action', ...)` 挂载，样式只使用 `--dsw-alias-*` 设计令牌，跟随宿主主题。

## English

A DeepSeek Harness (DSH) sidebar plugin that shows live 简渡 API (api.jianduapi.com) usage: remaining credit, historical usage, and request volume over the last 1h / 6h / 24h / 7d.

- Reads `JD_API_KEY` (an `sk-` API token) from DSH credentials — the key never reaches the browser; all upstream calls are made by the Host half.
- Amounts follow the site's own display rule: `quota / quota_per_unit × exchange_rate`, driven by `/api/status`.
- Polls every 60s, pauses while the tab is hidden, 30s server-side cache with in-flight deduplication.
- Install: `plugin_manager` → `install_bundle` → `github:kbaihzj/dsh-jiandu-usage`.

## License

MIT

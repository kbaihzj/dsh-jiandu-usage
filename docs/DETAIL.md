# 简渡用量

在侧边栏底部（设置按钮上方）实时显示简渡 API 用量概览。

## 显示内容

- **剩余额度**：账户剩余额度（`/api/usage/token/` 的 `user_quota.total_available`），按站点货币换算成金额。
- **历史用量**：账户累计消耗（`user_quota.total_used`）。
- **请求量**：近 1 小时 / 6 小时 / 24 小时 / 7 天的消耗金额与请求次数（由 `/api/log/token` 的日志在本地按 `created_at` 分桶统计）。

折叠成 56px 窄栏时，控件收成一枚「¥」小方块，悬停显示同样指标的提示，点击立即刷新。

## 数据来源

Host 半持有 `JD_API_KEY`（通过凭据服务解析，浏览器永远拿不到密钥），聚合三个端点后由自己的前缀路由 `/dsh-jiandu-usage` 提供给客户端：

| 端点 | 用途 |
| --- | --- |
| `GET /api/usage/token/` | 令牌名、剩余额度、累计用量 |
| `GET /api/log/token` | 每条请求的时间与 quota，用于窗口统计 |
| `GET /api/status` | `quota_per_unit`、`usd_exchange_rate`、货币符号 |

客户端每 60 秒轮询一次（页面隐藏时跳过），Host 侧有 30 秒缓存，点击卡片展开明细并手动刷新。

## 换算

与站点前端一致：`金额 = quota / quota_per_unit × exchangeRate`，保留 4 位小数；本站在 `quota_display_type: CNY` 下使用 `¥` 与 `usd_exchange_rate = 7.3`。

## 注意

`/api/log/token` 会忽略 `start_timestamp`、`page_size` 与 `p`，始终返回该令牌的整页日志，因此窗口统计在本地完成。令牌日志条数过多时，窗口统计只覆盖日志返回的最近一段跨度，面板会如实反映这一点。

## 稳定性

向上游取数走的是宿主进程里的 `fetch`（undici），离线时会以两种方式失败：

- **连接被掐断**：Host 进程连续运行数天，undici 复用 keep-alive 连接池里的 socket；上游或中途任一环把空闲连接断掉后，下一条复用它的请求直接以 `TypeError: fetch failed` 失败，真实原因藏在 `error.cause` 里。这类失败是一次性的，立刻重发通常就成功。
- **连不上**：整条链路断网时，undici 在建连阶段走到自己的 10 秒预算上限，抛出 `UND_ERR_CONNECT_TIMEOUT`。这类失败会持续一段时间，几百毫秒的立刻重试没有意义。
- **响应太慢**：上游接了连接却迟迟不回，插件自己的 `AbortSignal.timeout` 会抛出一个 `TimeoutError`（message 为 `The operation was aborted due to timeout`）。这种错误**没有 `cause`**，所以要按 `name === 'TimeoutError'` 单独认出来，否则既不会重试、也会把这句英文原文直接丢到界面上。

因此：

- 每个上游请求最多尝试 4 次，退避间隔 `200ms → 1.5s → 5s`，总计约 6.7 秒的等待预算，横跨一次短时断网而不是全挤在同一个窗口里。
- 只对传输层错误（有 `cause`、`TimeoutError`、`fetch failed`、`ECONNRESET`、`ECONNREFUSED`、`ETIMEDOUT`、`UND_ERR_*`）重试；HTTP 状态错误（如 401）不重试，避免重复打无效请求。超时最终仍失败时显示「简渡服务器响应太慢（请求超时），稍后会自动重试。」
- 两个小端点的单次预算为 10 秒，日志端点 20 秒（它要返回整页数据）。
- 一次快照整体有 30 秒上限（`COLLECT_BUDGET_MS`），断网时不会让一次轮询卡住将近一分钟。
- 最终失败时把 `cause.code` 翻译成可读的一句话（如「连不上简渡服务器（连接超时），稍后会自动重试。」），而不是把 `fetch failed (UND_ERR_CONNECT_TIMEOUT): Connect Timeout Error ...` 原样丢给用户。
- Host 侧的 30 秒快照缓存**只缓存成功结果**，失败不会占住缓存位。
- 客户端轮询失败后 5 秒自动重试，而不是干等下一个 60 秒周期；浏览器侧的 `Failed to fetch` / `Load failed` 也会收成同一句可读文案。

### 币种不会因为一次失败而改变

`/api/status` 与用量端点是两个独立请求，前者只负责带来 `quota_display_type`、`quota_per_unit` 和 `usd_exchange_rate`。如果它单独失败而我们按「缺省 USD」处理，同一条 quota 会被换算成小 7.3 倍的数字，却依然报告 `ok: true` —— 侧栏会从 `¥0.9494` 静默跳到 `$0.1300`，看不出哪里错了。

现在 Host 半用 `lastGoodCurrency`（`WeakMap`）记住最近一次成功读到的币种与 `quotaPerUnit`；status 失败时沿用上一次的，并在快照的 `degraded.status` 上标记出来，侧栏显示「部分数据来自上一次成功的结果」。

## 兼容性

面向 DSH `0.4.0-rc.1` 构建并验证，`package.json` 用 `engines.dsh: "^0.4.0-rc.1"` 声明；DSH 安装与激活会拿这一条和运行版本比对，低于该版本会以 `incompatible-version` 拒绝加载。

- **宿主半**：`inject = ['webServer', 'credentials']`，用 `ctx.webServer.register({ kind: 'prefix' })` 注册 `/dsh-jiandu-usage`，凭据取自 `JD_API_KEY`。这三条在 0.4 未变。
- **客户端半**：`sidebar.footer.action` 槽位在 0.4 的 owner props 仍是 `{ wide: boolean }`，`ctx.slots.inject` / `ctx.slots.register` / `ctx.locale.register` 用法未变，因此组件代码无需改动。
- **设计令牌**：0.4 的令牌表里没有 `--dsw-alias-label-tertiary`（只有 `label-primary` / `label-secondary`）。样式统一写成 `var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))`，令牌存在时用原值，不存在时退到次级文字色，避免升级后弱化文字变成默认前景色。

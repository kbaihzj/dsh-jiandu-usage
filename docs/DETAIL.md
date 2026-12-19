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

Host 进程会连续运行数天，而 Node 的 undici 会复用 keep-alive 连接池里的 socket。上游（或中途任一环）把空闲连接掐掉后，下一条复用它的请求会直接以 `TypeError: fetch failed` 失败，真实原因藏在 `error.cause` 里。这类失败是一次性的：同一个请求立刻重发通常就成功。

因此：

- 每个上游请求最多尝试 3 次，只对传输层错误（有 `cause`、`fetch failed`、`ECONNRESET`、`ECONNREFUSED`、`ETIMEDOUT`、`UND_ERR_*`）重试，HTTP 状态错误不重试，避免重复打无效请求。
- 最终失败时把 `cause` 的 `code` 与 `message` 一起写进错误文本，而不是只留一句 `fetch failed`。
- Host 侧的 30 秒快照缓存**只缓存成功结果**，失败不会占住缓存位。
- 客户端轮询失败后 5 秒自动重试，而不是干等下一个 60 秒周期。

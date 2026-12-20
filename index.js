/**
 * Host half of the 简渡 usage bundle.
 *
 * Owns the API key (resolved through `ctx.credentials`, never sent to the
 * browser) and serves an aggregated snapshot over its own prefix route; the
 * Client half renders it in the sidebar foot and polls every minute.
 *
 * @module dsh-jiandu-usage
 */

const API_BASE = 'https://api.jianduapi.com'
const KEY_REF = 'JD_API_KEY'
const ROUTE_SEGMENT = '/dsh-jiandu-usage'

/** How long one aggregated snapshot stays fresh, so concurrent polls share one upstream round. */
const CACHE_TTL_MS = 30_000
/** Upstream budget for the small endpoints, which normally answer in well under a second. */
const FAST_TIMEOUT_MS = 10_000
/** Upstream budget for the log endpoint; it returns a whole page and takes 1-5 s. */
const TIMEOUT_MS = 20_000
/**
 * Whole-snapshot deadline.
 *
 * The three calls run concurrently and each retries on its own, so a total
 * outage could otherwise keep one poll busy for close to a minute. Past this
 * budget the snapshot gives up and reports, and the Client half retries soon.
 */
const COLLECT_BUDGET_MS = 30_000

/**
 * Last successfully read display currency, per Host context.
 *
 * `/api/status` can fail on its own while the usage endpoint still answers.
 * Without this, one failed status call would make `currencyOf(undefined)`
 * fall back to USD and report every amount 7.3× smaller, still with
 * `ok: true`. Keeping the previous currency makes a degraded snapshot stay in
 * the unit the user is used to; `degraded.status` says it was reused.
 * @type {WeakMap<object, { currency: { label: string, symbol: string, exchangeRate: number }, quotaPerUnit: number }>}
 */
const lastGoodCurrency = new WeakMap()
/** Usage windows the Client half can show, in hours. */
const WINDOWS = [
  { id: '1h', hours: 1 },
  { id: '6h', hours: 6 },
  { id: '24h', hours: 24 },
  { id: '7d', hours: 168 },
]

/**
 * Turn a quota amount into the currency the panel itself displays.
 * Mirrors the New API front end: quota / quota_per_unit * exchangeRate.
 * @param quota - raw quota units.
 * @param quotaPerUnit - units one currency unit is worth.
 * @param exchangeRate - multiplier applied on top (USD → CNY on this site).
 * @returns the amount in the display currency, unrounded.
 */
function toAmount(quota, quotaPerUnit, exchangeRate) {
  const unit = Number(quotaPerUnit)
  const rate = Number(exchangeRate)
  const value = Number(quota)
  if (!Number.isFinite(value)) return 0
  if (!Number.isFinite(unit) || unit <= 0) return value
  return (value / unit) * (Number.isFinite(rate) && rate > 0 ? rate : 1)
}

/**
 * Read the currency the panel renders with.
 * @param status - a `/api/status` payload, possibly undefined.
 * @returns symbol, label and exchange rate used for every amount.
 */
function currencyOf(status) {
  const type = String(status?.quota_display_type ?? 'USD').toUpperCase()
  const usdRate = Number(status?.usd_exchange_rate) || 1
  if (type === 'CNY') return { label: 'CNY', symbol: '¥', exchangeRate: usdRate }
  if (type === 'CUSTOM') {
    const symbol = String(status?.custom_currency_symbol ?? '').trim() || '¥'
    const rate = Number(status?.custom_currency_exchange_rate) || 1
    return { label: 'CUSTOM', symbol, exchangeRate: rate }
  }
  return { label: 'USD', symbol: '$', exchangeRate: 1 }
}

/**
 * Retry delays, in milliseconds.
 *
 * A dropped keep-alive socket clears up instantly, so the first retry is
 * immediate-ish. A connect timeout means the network path itself is down for
 * a while, which a 250 ms retry cannot outlast: the later attempts are spaced
 * far enough apart to cover a real outage instead of re-failing inside the
 * same dead window.
 */
const RETRY_DELAYS_MS = [200, 1_500, 5_000]

/**
 * One authenticated GET against the panel API.
 *
 * The Host process lives for days, and undici reuses pooled keep-alive
 * sockets. When the upstream (or anything in between) drops an idle socket,
 * the next request on it dies with a bare `TypeError: fetch failed` whose
 * real reason is hidden in `error.cause`. A dead network path shows up the
 * same way, as `UND_ERR_CONNECT_TIMEOUT` once undici's 10 s connect budget runs
 * out. Either way the next attempt often succeeds, so transport failures are
 * retried on the {@link RETRY_DELAYS_MS} schedule; a real HTTP answer is not.
 * @param path - path below {@link API_BASE}, leading slash included.
 * @param key - the resolved API token.
 * @param timeoutMs - per-attempt upstream budget.
 * @param deadline - epoch milliseconds past which no further attempt starts.
 * @returns the parsed JSON body.
 * @throws when every attempt fails, or the body is not JSON.
 */
async function apiGet(path, key, timeoutMs = FAST_TIMEOUT_MS, deadline = Infinity) {
  let lastError
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      return await apiGetOnce(path, key, timeoutMs)
    } catch (error) {
      lastError = error
      const delay = RETRY_DELAYS_MS[attempt]
      if (!isTransportError(error) || delay === undefined) break
      if (Date.now() + delay >= deadline) break
      await new Promise(resolve => setTimeout(resolve, delay))
    }
  }
  throw lastError
}

/**
 * Tell a broken socket apart from a real upstream answer.
 * @param error - whatever was thrown.
 * @returns true when retrying the same request could plausibly help.
 */
function isTransportError(error) {
  // `AbortSignal.timeout` rejects with a TimeoutError DOMException that carries
  // no `cause`, so it has to be recognised by name as well as by message.
  if (error?.name === 'TimeoutError') return true
  if (error?.cause !== undefined && error?.cause !== null) return true
  const message = String(error?.message ?? '')
  return message === 'fetch failed'
    || message.includes('aborted due to timeout')
    || /socket|ECONNRESET|ECONNREFUSED|ETIMEDOUT|UND_ERR/.test(message)
}

/**
 * Explain a transport failure in one line, cause code included.
 * @param error - the thrown error.
 * @returns a human-readable reason.
 */
function describeFailure(error) {
  const cause = error?.cause
  const code = String(cause?.code ?? cause?.errno ?? '')
  if (code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT') {
    return '连不上简渡服务器（连接超时），稍后会自动重试。'
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return '域名解析失败，请检查本机网络的 DNS。'
  }
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET' || code === 'EPIPE') {
    return '与简渡服务器的连接被中断，稍后会自动重试。'
  }
  if (code === 'ECONNREFUSED') {
    return '简渡服务器拒绝连接，可能正在维护。'
  }
  if (code !== '') {
    const detail = typeof cause?.message === 'string' ? `（${cause.message}）` : ''
    return `网络错误 ${code}${detail}，稍后会自动重试。`
  }
  const message = String(error?.message ?? error)
  if (error?.name === 'TimeoutError' || message.includes('aborted due to timeout')) {
    return '简渡服务器响应太慢（请求超时），稍后会自动重试。'
  }
  if (message === 'fetch failed' || message.includes('Connect Timeout Error')) {
    return '连不上简渡服务器，稍后会自动重试。'
  }
  return message
}

/**
 * A single request, no retry.
 * @param path - path below {@link API_BASE}, leading slash included.
 * @param key - the resolved API token.
 * @param timeoutMs - upstream budget for this attempt.
 * @returns the parsed JSON body.
 */
async function apiGetOnce(path, key, timeoutMs = FAST_TIMEOUT_MS) {
  const response = await fetch(API_BASE + path, {
    headers: {
      Authorization: 'Bearer ' + key,
      Accept: 'application/json',
      'User-Agent': 'dsh-jiandu-usage',
    },
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await response.text()
  let body
  try {
    body = JSON.parse(text)
  } catch {
    throw new Error(`简渡 ${path} 返回了非 JSON 响应（HTTP ${response.status}）`)
  }
  if (!response.ok) {
    const message = body?.message ?? body?.error?.message ?? `HTTP ${response.status}`
    throw new Error(`简渡 ${path}: ${message}`)
  }
  return body
}

/**
 * Bucket the log entries into the display windows.
 *
 * The endpoint ignores `start_timestamp`, `page_size` and `p`, so the window
 * filtering happens here over whatever the token's log page returned.
 * @param entries - log rows carrying `created_at` and `quota`.
 * @param nowSeconds - current unix time in seconds.
 * @param quotaPerUnit - units one currency unit is worth.
 * @param exchangeRate - display currency multiplier.
 * @returns one entry per window plus the covered span.
 */
function summarizeWindows(entries, nowSeconds, quotaPerUnit, exchangeRate) {
  const windows = {}
  for (const window of WINDOWS) {
    let requests = 0
    let quota = 0
    const from = nowSeconds - window.hours * 3600
    for (const entry of entries) {
      const at = Number(entry?.created_at)
      if (!Number.isFinite(at) || at < from) continue
      requests += 1
      quota += Number(entry?.quota) || 0
    }
    windows[window.id] = {
      hours: window.hours,
      requests,
      quota,
      amount: toAmount(quota, quotaPerUnit, exchangeRate),
    }
  }
  const stamps = entries.map(entry => Number(entry?.created_at)).filter(Number.isFinite)
  return {
    windows,
    log: {
      entries: entries.length,
      oldest: stamps.length === 0 ? null : Math.min(...stamps),
      newest: stamps.length === 0 ? null : Math.max(...stamps),
    },
  }
}

/**
 * Collect one full snapshot from the panel API.
 * @param ctx - the plugin context, used for the credential seam.
 * @returns the snapshot the Client half renders, or a `{ ok: false }` report.
 */
async function collect(ctx) {
  let key
  try {
    const resolved = await ctx.credentials.resolve(KEY_REF)
    key = resolved?.value
  } catch (error) {
    return { ok: false, error: 'CREDENTIAL_UNAVAILABLE', message: String(error?.message ?? error) }
  }
  if (typeof key !== 'string' || key === '') {
    return {
      ok: false,
      error: 'CREDENTIAL_MISSING',
      message: `没有找到 API 密钥 ${KEY_REF}，请先在凭据设置里配置。`,
    }
  }

  // Last known good currency. `/api/status` is a separate call from the usage
  // endpoint, and it is allowed to fail on its own; falling back to USD would
  // silently divide every amount by 7.3 while still reporting `ok: true`.
  const lastCurrency = lastGoodCurrency.get(ctx) ?? null
  const rememberCurrency = (value) => { lastGoodCurrency.set(ctx, value); return value }

  const deadline = Date.now() + COLLECT_BUDGET_MS
  const [statusResult, usageResult, logResult] = await Promise.allSettled([
    apiGet('/api/status', key, FAST_TIMEOUT_MS, deadline),
    apiGet('/api/usage/token/', key, FAST_TIMEOUT_MS, deadline),
    apiGet('/api/log/token?p=1&page_size=100', key, TIMEOUT_MS, deadline),
  ])

  if (usageResult.status === 'rejected') {
    return { ok: false, error: 'UPSTREAM_FAILED', message: describeFailure(usageResult.reason) }
  }

  const statusBody = statusResult.status === 'fulfilled' ? statusResult.value : undefined
  const status = statusBody?.data ?? statusBody
  const usage = usageResult.value?.data ?? {}
  const entries = logResult.status === 'fulfilled' && Array.isArray(logResult.value?.data)
    ? logResult.value.data
    : []

  const quotaPerUnit = Number(status?.quota_per_unit) || lastCurrency?.quotaPerUnit || 500000
  const currency = status !== undefined
    ? rememberCurrency({ currency: currencyOf(status), quotaPerUnit }).currency
    : (lastCurrency?.currency ?? currencyOf(undefined))
  const rate = currency.exchangeRate

  const userQuota = usage.user_quota ?? {}
  const remainingQuota = Number(userQuota.total_available ?? usage.total_available) || 0
  const usedQuota = Number(userQuota.total_used ?? usage.total_used) || 0

  const nowSeconds = Math.floor(Date.now() / 1000)
  const summary = summarizeWindows(entries, nowSeconds, quotaPerUnit, rate)

  return {
    ok: true,
    fetchedAt: Date.now(),
    token: {
      name: typeof usage.name === 'string' ? usage.name : null,
      unlimited: usage.unlimited_quota === true,
      expiresAt: Number(usage.expires_at) || 0,
    },
    currency,
    quotaPerUnit,
    remaining: {
      quota: remainingQuota,
      amount: toAmount(remainingQuota, quotaPerUnit, rate),
    },
    used: {
      quota: usedQuota,
      amount: toAmount(usedQuota, quotaPerUnit, rate),
    },
    windows: summary.windows,
    log: summary.log,
    degraded: {
      status: statusResult.status !== 'fulfilled' || status === undefined,
      log: logResult.status !== 'fulfilled',
    },
  }
}

/**
 * Write one JSON body.
 * @param res - the Node response.
 * @param status - HTTP status code.
 * @param body - JSON-serializable payload.
 */
function sendJson(res, status, body) {
  if (res.destroyed || res.writableEnded) return
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  res.end(text)
}

/** Services this plugin needs before `apply` runs. */
export const inject = ['webServer', 'credentials']

/**
 * Host-entry contract.
 * @param ctx - the Cordis context.
 */
export function apply(ctx) {
  /** @type {{ at: number, promise: Promise<object> } | null} */
  let cache = null

  /**
   * Serve a snapshot, reusing a fresh one and de-duplicating concurrent calls.
   *
   * Only successful snapshots are cached: a failure is usually a dropped
   * pooled socket, so pinning it for the full TTL would make one hiccup show
   * as thirty seconds of "fetch failed" in the sidebar.
   * @param force - true to bypass the TTL.
   * @returns the snapshot.
   */
  function snapshot(force) {
    const now = Date.now()
    if (!force && cache !== null && now - cache.at < CACHE_TTL_MS) return cache.promise
    const promise = collect(ctx)
      .catch(error => ({
        ok: false,
        error: 'INTERNAL',
        message: describeFailure(error),
      }))
      .then(result => {
        if (result.ok !== true && cache !== null && cache.promise === promise) cache = null
        return result
      })
    cache = { at: now, promise }
    return promise
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE_SEGMENT,
    handler: async (req, res) => {
      const path = String(req.url ?? '/').split('?')[0]
      const action = path.slice(ROUTE_SEGMENT.length) || '/state'
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED', message: '仅支持 GET' })
        return
      }
      try {
        if (action === '/refresh') {
          sendJson(res, 200, await snapshot(true))
          return
        }
        if (action === '/state' || action === '/') {
          sendJson(res, 200, await snapshot(false))
          return
        }
        sendJson(res, 404, { ok: false, error: 'NOT_FOUND', message: '未知路径：' + action })
      } catch (error) {
        ctx.logger?.warn?.(`[jiandu-usage] route failed: ${error instanceof Error ? error.message : String(error)}`)
        sendJson(res, 500, { ok: false, error: 'INTERNAL', message: String(error?.message ?? error) })
      }
    },
  }), 'jiandu-usage: route')
}

window.__ModuleLoader__.load({
  id: 'dsh-jiandu-usage',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const ROUTE_SEGMENT = '/dsh-jiandu-usage'
    const POLL_MS = 60_000
    /** A failed poll retries on its own, so one dropped request does not wait a full minute. */
    const RETRY_AFTER_MS = 5_000
    const NS = 'jiandu-usage'

    /** Mount prefix of the Web app, so the route resolves under a sub-path deployment too. */
    function mountPrefixOf(baseURI) {
      if (baseURI === undefined || baseURI === '') return ''
      try {
        const url = new URL(baseURI)
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
        return url.pathname.replace(/\/+$/, '')
      } catch {
        return ''
      }
    }
    const ROUTE_PATH = mountPrefixOf(typeof document === 'undefined' ? undefined : document.baseURI) + ROUTE_SEGMENT

    /** Translator bound in `apply`; identity until the locale service hands over a real one. */
    let t = key => key

    const dicts = {
      zh: {
        title: '简渡用量',
        remaining: '剩余额度',
        used: '历史用量',
        last1h: '近 1 小时',
        last6h: '近 6 小时',
        last24h: '近 24 小时',
        last7d: '近 7 天',
        requests: '次',
        refresh: '刷新',
        refreshing: '刷新中…',
        updated: '更新于',
        token: '令牌',
        loading: '读取中…',
        failed: '读取失败',
        offline: '连不上简渡服务器，稍后自动重试',
        partial: '部分数据来自上一次成功的结果',
        hint: '点击刷新',
      },
      en: {
        title: 'Jiandu usage',
        remaining: 'Remaining',
        used: 'Total used',
        last1h: 'Last 1h',
        last6h: 'Last 6h',
        last24h: 'Last 24h',
        last7d: 'Last 7d',
        requests: 'req',
        refresh: 'Refresh',
        refreshing: 'Refreshing…',
        updated: 'Updated',
        token: 'Token',
        loading: 'Loading…',
        failed: 'Load failed',
        offline: 'Cannot reach Jiandu, retrying soon',
        partial: 'Some values come from the last successful read',
        hint: 'Click to refresh',
      },
    }

    const CSS = `
.jdu { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; align-items: stretch; }
.jdu-card {
  display: flex; flex-direction: column; gap: 1px; width: 100%; min-width: 0;
  padding: 5px 8px; margin: 0 0 2px; border: 0; border-radius: 8px;
  background: transparent; color: var(--dsw-alias-label-primary);
  font: inherit; text-align: left; cursor: pointer;
}
.jdu-card:hover { background: var(--dsw-alias-bg-layer-2); }
.jdu-card:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; }
.jdu-line { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
.jdu-name { flex: none; font-size: 11px; font-weight: 600; letter-spacing: 0.02em; color: var(--dsw-alias-label-secondary); }
.jdu-value { flex: 1 1 auto; min-width: 0; font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.jdu-meta { font-size: 11px; line-height: 1.3; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.jdu-error { color: var(--dsw-alias-state-error-primary); font-size: 11px; line-height: 1.35; padding: 0 8px 4px; overflow-wrap: anywhere; }
.jdu-detail { display: flex; flex-direction: column; gap: 3px; padding: 5px 8px 4px; border-top: 1px solid var(--dsw-alias-border-l1); }
.jdu-row { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 11px; }
.jdu-row-label { flex: none; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); }
.jdu-row-value { flex: 1 1 auto; min-width: 0; text-align: right; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.jdu-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 2px; }
.jdu-refresh {
  flex: none; border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px;
  background: transparent; color: var(--dsw-alias-label-secondary);
  font: inherit; font-size: 11px; line-height: 1.4; padding: 1px 8px; cursor: pointer;
}
.jdu-refresh:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
.jdu-refresh:disabled { opacity: 0.55; cursor: default; }
.jdu-rail {
  flex: none; width: 40px; height: 40px; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 0;
  border: 0; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-secondary);
  font: inherit; cursor: pointer;
}
.jdu-rail:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
.jdu-rail:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; }
.jdu-rail-symbol { font-size: 10px; line-height: 1.1; font-weight: 600; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); }
.jdu-rail-value { font-size: 11px; line-height: 1.1; font-weight: 600; font-variant-numeric: tabular-nums; }
.jdu-rail-busy { opacity: 0.6; }
`

    /**
     * Render a quota amount the way the panel itself does.
     * @param value - amount in the display currency.
     * @param symbol - currency symbol.
     * @returns the formatted amount.
     */
    function formatAmount(value, symbol) {
      const number = Number(value)
      if (!Number.isFinite(number)) return symbol + '0.0000'
      const text = number.toFixed(4)
      if (Number(text) === 0 && number > 0) return symbol + '0.0001'
      return symbol + text
    }

    /**
     * Group an integer with the viewer's separators.
     * @param value - the number to render.
     * @returns the formatted integer.
     */
    function formatCount(value) {
      const number = Number(value)
      if (!Number.isFinite(number)) return '0'
      try {
        return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(number)
      } catch {
        return String(Math.round(number))
      }
    }

    /**
     * Shorten an amount for the 56px rail.
     * @param value - amount in the display currency.
     * @returns at most four significant characters of the number.
     */
    function formatCompact(value) {
      const number = Number(value)
      if (!Number.isFinite(number)) return '—'
      const abs = Math.abs(number)
      if (abs >= 10_000) return Math.round(number / 1000) + 'k'
      if (abs >= 1000) return (number / 1000).toFixed(1) + 'k'
      if (abs >= 100) return String(Math.round(number))
      if (abs >= 10) return number.toFixed(1)
      return number.toFixed(2)
    }

    /**
     * Render a wall-clock time for the snapshot stamp.
     * @param stamp - epoch milliseconds.
     * @returns HH:MM in the viewer's zone.
     */
    function formatClock(stamp) {
      try {
        return new Date(stamp).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
      } catch {
        return ''
      }
    }

    /**
     * Turn a browser-side failure into one short sentence.
     *
     * `fetch` rejects with a bare `TypeError: Failed to fetch` / `Load failed`
     * whose text says nothing about what to do, and the same message arrives
     * for a stopped Host, a dropped connection and a sleeping laptop. The raw
     * string never reaches the panel; the user gets the one thing that matters,
     * which is that it keeps trying.
     * @param failure - whatever the fetch rejected with.
     * @param fallback - text to use when there is nothing better to say.
     * @returns a short, actionable sentence.
     */
    function describeClientFailure(failure, fallback) {
      if (failure === null || failure === undefined) return fallback
      const name = String(failure.name ?? '')
      if (name === 'AbortError') return fallback
      const message = String(failure.message ?? '')
      if (
        message === ''
        || message === 'Failed to fetch'
        || message === 'Load failed'
        || message === 'fetch failed'
        || message.includes('NetworkError')
        || name === 'TypeError'
      ) {
        return t('offline')
      }
      return message
    }

    /**
     * One statistics row inside the expanded panel.
     * @param props - label, value and an optional hover title.
     * @returns the row element.
     */
    function Row(props) {
      return h('div', { className: 'jdu-row' },
        h('span', { className: 'jdu-row-label' }, props.label),
        h('span', { className: 'jdu-row-value', title: props.title ?? props.value }, props.value))
    }

    /**
     * The sidebar-foot widget: a two-line summary in the wide column and one compact
     * tile in the 56px rail, expanding into the full breakdown when clicked.
     * @param props - owner props; `wide` is false in the rail.
     * @returns the widget element.
     */
    function UsageBar(props) {
      const wide = props.wide !== false
      const [snap, setSnap] = useState(null)
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      const [open, setOpen] = useState(false)
      const alive = useRef(true)
      const inflight = useRef(null)
      const retryTimer = useRef(null)

      useEffect(() => {
        alive.current = true
        return () => {
          alive.current = false
          if (retryTimer.current !== null) {
            clearTimeout(retryTimer.current)
            retryTimer.current = null
          }
        }
      }, [])

      /**
       * Pull a snapshot from the Host half.
       * @param force - true to bypass the Host-side cache.
       */
      const load = useCallback(async (force) => {
        if (inflight.current !== null) return
        const controller = new AbortController()
        inflight.current = controller
        setBusy(true)
        const retrySoon = () => {
          if (!alive.current) return
          if (retryTimer.current !== null) clearTimeout(retryTimer.current)
          retryTimer.current = setTimeout(() => {
            retryTimer.current = null
            void load(false)
          }, RETRY_AFTER_MS)
        }
        try {
          const response = await fetch(ROUTE_PATH + (force === true ? '/refresh' : '/state'), {
            signal: controller.signal,
            headers: { accept: 'application/json' },
          })
          const body = await response.json()
          if (!alive.current) return
          if (body !== null && body.ok === true) {
            setSnap(body)
            setError(null)
            if (retryTimer.current !== null) {
              clearTimeout(retryTimer.current)
              retryTimer.current = null
            }
          } else {
            setError(body !== null && typeof body.message === 'string' ? body.message : t('failed'))
            retrySoon()
          }
        } catch (failure) {
          if (!alive.current) return
          if (failure === null || failure === undefined || failure.name !== 'AbortError') {
            setError(describeClientFailure(failure, t('failed')))
            retrySoon()
          }
        } finally {
          if (inflight.current === controller) inflight.current = null
          if (alive.current) setBusy(false)
        }
      }, [])

      useEffect(() => { void load(false) }, [load])

      useEffect(() => {
        const timer = setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          void load(false)
        }, POLL_MS)
        return () => clearInterval(timer)
      }, [load])

      useEffect(() => {
        if (typeof document === 'undefined') return undefined
        const onVisible = () => { if (document.visibilityState === 'visible') void load(false) }
        document.addEventListener('visibilitychange', onVisible)
        return () => document.removeEventListener('visibilitychange', onVisible)
      }, [load])

      const symbol = snap !== null && snap.currency !== undefined && snap.currency.symbol !== undefined
        ? snap.currency.symbol
        : '¥'
      const remaining = snap !== null ? snap.remaining : null
      const used = snap !== null ? snap.used : null
      const windows = snap !== null && snap.windows !== undefined ? snap.windows : {}
      const day = windows['24h'] !== undefined ? windows['24h'] : null
      const stamp = snap !== null && snap.fetchedAt ? formatClock(snap.fetchedAt) : ''
      const loading = snap === null && error === null
      const degraded = snap !== null && snap.degraded !== null && snap.degraded !== undefined
        && (snap.degraded.status === true || snap.degraded.log === true)

      /**
       * The rows shared by both widths.
       * @returns the detail rows.
       */
      function detailRows() {
        const rows = []
        if (remaining !== null) {
          rows.push(h(Row, {
            key: 'remaining',
            label: t('remaining'),
            value: formatAmount(remaining.amount, symbol),
            title: formatCount(remaining.quota) + ' quota',
          }))
        }
        if (used !== null) {
          rows.push(h(Row, {
            key: 'used',
            label: t('used'),
            value: formatAmount(used.amount, symbol),
            title: formatCount(used.quota) + ' quota',
          }))
        }
        const order = [['1h', 'last1h'], ['6h', 'last6h'], ['24h', 'last24h'], ['7d', 'last7d']]
        for (const pair of order) {
          const bucket = windows[pair[0]]
          if (bucket === undefined) continue
          rows.push(h(Row, {
            key: pair[0],
            label: t(pair[1]),
            value: formatAmount(bucket.amount, symbol) + ' · ' + formatCount(bucket.requests) + t('requests'),
          }))
        }
        if (snap !== null && snap.token !== null && snap.token !== undefined && snap.token.name) {
          rows.push(h(Row, { key: 'token', label: t('token'), value: String(snap.token.name) }))
        }
        return rows
      }

      const refreshButton = h('button', {
        type: 'button',
        className: 'jdu-refresh',
        disabled: busy,
        onClick: event => { event.stopPropagation(); void load(true) },
      }, busy ? t('refreshing') : t('refresh'))

      if (!wide) {
        const value = remaining !== null ? formatCompact(remaining.amount) : (busy || loading ? '··' : '—')
        const tip = [
          t('title'),
          remaining !== null ? t('remaining') + ' ' + formatAmount(remaining.amount, symbol) : null,
          day !== null ? t('last24h') + ' ' + formatAmount(day.amount, symbol) + ' · ' + formatCount(day.requests) + t('requests') : null,
          error !== null ? error : null,
          degraded ? t('partial') : null,
          stamp === '' ? null : t('updated') + ' ' + stamp,
          t('hint'),
        ].filter(part => part !== null).join('\n')
        return h('button', {
          type: 'button',
          className: 'jdu jdu-rail' + (busy ? ' jdu-rail-busy' : ''),
          title: tip,
          onClick: () => void load(true),
        },
          h('span', { className: 'jdu-rail-symbol' }, symbol),
          h('span', { className: 'jdu-rail-value' }, value))
      }

      const headline = remaining !== null
        ? formatAmount(remaining.amount, symbol)
        : (busy || loading ? t('loading') : t('failed'))
      const meta = day !== null
        ? formatAmount(day.amount, symbol) + ' / ' + t('last24h') + ' · ' + formatCount(day.requests) + t('requests')
        : (error !== null && snap === null ? error : '')
      const warning = error !== null ? error : (degraded ? t('partial') : null)

      return h('div', { className: 'jdu' },
        h('button', {
          type: 'button',
          className: 'jdu-card',
          onClick: () => setOpen(value => !value),
          title: [t('title') + '：' + headline, warning, stamp === '' ? null : t('updated') + ' ' + stamp]
            .filter(part => part !== null).join(' · '),
        },
          h('div', { className: 'jdu-line' },
            h('span', { className: 'jdu-name' }, '简渡'),
            h('span', { className: 'jdu-value' }, headline)),
          meta === '' ? null : h('div', { className: 'jdu-meta' }, meta)),
        warning !== null && snap !== null ? h('div', { className: 'jdu-error' }, warning) : null,
        open
          ? h('div', { className: 'jdu-detail' },
            ...detailRows(),
            h('div', { className: 'jdu-foot' },
              h('span', { className: 'jdu-meta' }, stamp === '' ? '' : t('updated') + ' ' + stamp),
              refreshButton))
          : null)
    }

    return {
      name: 'jiandu-usage',
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => {
          const element = document.createElement('style')
          element.setAttribute('data-plugin', 'dsh-jiandu-usage')
          element.textContent = CSS
          document.head.appendChild(element)
          return () => element.remove()
        }, 'jiandu-usage: styles')

        ctx.effect(() => ctx.locale.register(NS, dicts), 'jiandu-usage: dictionaries')
        try {
          const bound = ctx.locale.bind(NS)
          if (typeof bound === 'function') t = bound
        } catch (failure) {
          console.warn('[jiandu-usage] locale unavailable:', failure)
        }

        ctx.effect(() => ctx.slots.inject('sidebar.footer.action', function* () {
          yield ctx.slots.register({
            name: 'sidebar.footer.action',
            id: 'jiandu-usage',
            order: 20,
            label: () => t('title'),
          }, UsageBar)
        }), 'jiandu-usage: sidebar foot')
      },
    }
  },
})

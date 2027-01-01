// Call-log face: conversation input preview and session-scoped floating panel.

const CALL_LOG_POLL_MS = 1000
const CALL_LOG_IDLE_MS = 3000
const CALL_LOG_SCROLL_TOP = 4
const NO_CALL_LOG_CONNECTION_STATE = { getSnapshot: () => null, subscribe: () => () => {} }

const CALL_LOG_STATUS_LABELS = {
  preparing: '准备中',
  waiting: '等待首个 Token',
  streaming: '生成中',
  running: '运行中',
  queued: '排队中',
  retrying: '正在重试',
  completed: '已完成',
  succeeded: '已完成',
  success: '已完成',
  done: '已完成',
  failed: '失败',
  error: '失败',
  aborted: '已中止',
  cancelled: '已取消',
  canceled: '已取消',
  interrupted: '已中断',
  unknown: '未知',
}

const CALL_LOG_COLLECTION_LABELS = {
  base: '基础保留',
  protected: '额外保护',
}

const CALL_LOG_SEARCH_TYPE_LABELS = {
  exact: '点名',
  named: '点名',
  keyword: '关键词',
  browse: '浏览',
  zero: '零命中',
}

const CALL_LOG_COMPACTION_LABELS = {
  replace: '已精简',
  'shadow-replace': '预测',
  bypass: '原样放行',
  recall: '原文回读',
}

const CALL_LOG_TIMING_LABELS = {
  host: '宿主计时',
  observed: '本地观察',
  unknown: '未知',
}

const CALL_LOG_SPEED_LABELS = {
  host: '首 Token 后',
  'output-after-first-token': '首 Token 后',
}

const CALL_LOG_REASON_LABELS = {
  timeout: '超时',
  'rate-limit': '限流',
  rate_limit: '限流',
  network: '连接失败',
  error: '请求失败',
  aborted: '已中止',
  cancelled: '已取消',
  interrupted: '已中断',
  'shadow-mode': '预演模式',
  'tool-error': '工具执行失败',
  'job-output-protected': '任务输出受保护',
  'job-incomplete': '任务尚未完成',
  'remote-exec-host': '远程执行位置不可精简',
  'non-transformable-outcome': '输出形态不可转换',
  'renderer-roundtrip-mismatch': '还原校验未通过',
  'recovery-settings-changed': '精简设置已改变',
  search: '工具搜索更新',
  reconcile: '运行时校正',
  capacity: '容量淘汰',
  reentry: '保护项重入',
  'protection-limit': '保护名额淘汰',
  'eligibility-changed': '资格变化',
}

const CALL_LOG_RECALL_LABELS = {
  hit: '回读成功',
  'recall-unavailable': '原文不可用',
  'selector-miss': '选择器未命中',
  'selector-rejected': '选择器被拒绝',
  'selector:full': '完整原文',
  'selector:test': '测试节点范围',
  'selector:file': '文件范围',
  'selector:hunk': '补丁片段范围',
  'selector:commit': '提交范围',
  'selector:lines': '行范围',
  'selector:grep': '匹配范围',
  'selector:tail': '尾部范围',
  'selector:page': '分页范围',
  'selector:other': '其他选择器',
}

const CALL_LOG_IDENTITY_LABELS = {
  'exact-identity': '精确定义身份',
  identity: '定义身份',
  'call-id': '调用 ID',
  unavailable: '不可用',
}

const CALL_LOG_NOTE_LABELS = {
  'history-limited': '仅显示有限历史',
  'partial-capability': '部分详情不可用',
  'privacy-redacted': '部分搜索词已省略',
  'search-redacted': '部分搜索词已省略',
}

const CALL_LOG_INVENTORY_REASON_LABELS = {
  'runtime-retired': '运行时已停止',
  'agent-required': '当前会话不可用',
  'projection-pending': '工具状态仍在同步',
  'entry-unavailable': '工具入口不可用',
  'entry-admission-unknown': '工具资格尚未确认',
  'view-unavailable': '工具视图不可用',
  'restore-pending': '工具列表正在恢复',
  'inventory-unavailable': '工具名单不可用',
}

const CALL_LOG_FORMAT = {
  time(value) {
    const stamp = callLogInteger(value)
    if (stamp === null) return t('未知')
    const date = new Date(stamp)
    if (Number.isNaN(date.getTime())) return t('未知')
    const pad = (part) => String(part).padStart(2, '0')
    return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
  },
  duration(value) {
    const ms = callLogInteger(value)
    if (ms === null) return t('未知')
    if (ms < 1000) return Math.round(ms) + ' ms'
    if (ms < 60000) return (ms / 1000).toFixed(1) + ' s'
    const seconds = Math.round(ms / 1000)
    return Math.floor(seconds / 60) + 'm ' + String(seconds % 60).padStart(2, '0') + 's'
  },
  percent(value) {
    const ratio = callLogFinite(value)
    return ratio === null ? t('未知') : Math.round(ratio * 100) + '%'
  },
  count(value) {
    const number = callLogFinite(value)
    if (number === null) return t('未知')
    if (Math.abs(number) >= 1000000) return (number / 1000000).toFixed(1) + 'M'
    if (Math.abs(number) >= 1000) return (number / 1000).toFixed(1) + 'K'
    return String(Math.round(number))
  },
  bytes(value) {
    const bytes = callLogFinite(value)
    if (bytes === null || bytes < 0) return t('未知')
    if (bytes < 1024) return Math.round(bytes) + ' B'
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
  },
}

const callLogCode = (table, code, fallback = null) => {
  if (!code) return fallback
  if (table[code]) return t(table[code])
  return /^[A-Za-z0-9_.:/-]{1,80}$/.test(code) ? code : fallback
}

const callLogConnectionDown = (connection) => {
  const status = typeof connection === 'string'
    ? connection
    : connection?.status || connection?.state || (connection?.connected === true ? 'connected' : connection?.connected === false ? 'disconnected' : null)
  return status === 'disconnected' || status === 'offline' || status === 'connecting'
    || status === 'reconnecting' || connection?.connected === false
}

const callLogExitFailed = (entry) => entry.kind === 'tool' && entry.exitCode !== null && entry.exitCode !== 0
const callLogStatus = (entry) => callLogExitFailed(entry)
  ? t('退出码 {code}', { code: entry.exitCode })
  : callLogCode(CALL_LOG_STATUS_LABELS, entry.status, t('未知'))
const callLogStatusTone = (entry) => {
  if (callLogExitFailed(entry)) return 'warn'
  if (['failed', 'error'].includes(entry.status)) return 'err'
  if (['aborted', 'cancelled', 'canceled', 'interrupted'].includes(entry.status)) return 'warn'
  if (['completed', 'succeeded', 'success', 'done'].includes(entry.status)) return 'ok'
  return entry.active ? 'info' : 'neutral'
}
const callLogSuccess = (entry) => ['succeeded', 'success', 'done'].includes(entry.status)

const CallLogIcon = ({ size = 16 }) => h(
  'svg',
  { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
  h('path', { d: 'M3 12h4l3-8 4 16 3-8h4' }),
)

const CallLogPill = ({ tone = '', children }) => h('span', { className: 'dsh-call-log-pill ' + tone }, children)
const CallLogDot = () => h('i', { className: 'dsh-call-log-dot', 'aria-hidden': 'true' })
const CallLogLine = ({ label, children }) => h(
  'div',
  { className: 'dsh-call-log-line' },
  h('span', { className: 'dsh-call-log-line-k' }, label),
  h('span', { className: 'dsh-call-log-line-v' }, children),
)
const callLogDuration = (value) => value === null ? null : CALL_LOG_FORMAT.duration(value)
const callLogRouteText = (route) => {
  if (!route) return null
  if (route.provider && route.model) return route.provider + ' / ' + route.model
  return route.model || route.provider || null
}
const callLogRouteTitle = (route) => route?.model || route?.provider || t('模型调用')
const callLogRouteProvider = (route) => route?.model && route?.provider ? route.provider : null
const callLogSpeedNumber = (entry) => {
  if (entry.speed === null || !entry.speedBasis) return null
  return Math.round(entry.speed * 10) / 10
}
const callLogSpeedValue = (entry) => {
  const number = callLogSpeedNumber(entry)
  return number === null ? null : number + ' tok/s'
}
const callLogInputTokens = (usage) => {
  const buckets = [usage.inputTokens, usage.cacheReadTokens, usage.cacheWriteTokens]
    .filter((value) => value !== null)
  return buckets.length > 0
    ? buckets.reduce((total, value) => total + value, 0)
    : null
}
const callLogRequestMetrics = (entry) => {
  const metrics = [
    { key: 'text', label: t('首字'), value: entry.firstTextState === 'none' ? t('无正文') : callLogDuration(entry.firstTextMs) },
    { key: 'ttft', label: t('首 Token'), value: callLogDuration(entry.firstTokenMs) },
    { key: 'total', label: t('总耗时'), value: callLogDuration(entry.totalMs) },
  ]
  if (entry.cacheHit !== null) {
    metrics.push({ key: 'cache', label: t('缓存'), value: CALL_LOG_FORMAT.percent(entry.cacheHit) })
  } else {
    if (entry.usage.cacheReadTokens !== null) {
      metrics.push({ key: 'cache-read', label: t('缓存读'), value: CALL_LOG_FORMAT.count(entry.usage.cacheReadTokens) })
    }
    if (entry.usage.cacheWriteTokens !== null) {
      metrics.push({ key: 'cache-write', label: t('缓存写'), value: CALL_LOG_FORMAT.count(entry.usage.cacheWriteTokens) })
    }
  }
  const inputTokens = callLogInputTokens(entry.usage)
  if (inputTokens !== null) {
    metrics.push({ key: 'input', label: t('输入'), value: CALL_LOG_FORMAT.count(inputTokens) })
  }
  if (entry.usage.outputTokens !== null) {
    metrics.push({ key: 'output', label: t('输出'), value: CALL_LOG_FORMAT.count(entry.usage.outputTokens) })
  }
  const speed = callLogSpeedValue(entry)
  if (speed !== null) metrics.push({ key: 'speed', label: t('速度'), value: speed })
  return metrics
}
const callLogToolMetrics = (entry) => {
  const metrics = [
    { key: 'duration', label: t('耗时'), value: callLogDuration(entry.durationMs) },
  ]
  const compaction = entry.compaction
  if (compaction?.applied === true
    && compaction.rawBytes !== null && compaction.afterBytes !== null) {
    metrics.push({
      key: 'compaction',
      label: t('精简'),
      value: CALL_LOG_FORMAT.bytes(compaction.rawBytes) + ' → ' + CALL_LOG_FORMAT.bytes(compaction.afterBytes),
    })
  } else if (compaction?.applied === true && compaction.savedBytes !== null) {
    metrics.push({ key: 'saved', label: t('节省'), value: CALL_LOG_FORMAT.bytes(compaction.savedBytes) })
  }
  if (Array.isArray(entry.recalls) && entry.recalls.length > 0) {
    metrics.push({
      key: 'recalls',
      label: t('回读次数'),
      value: String(entry.recalls.length),
    })
  }
  return metrics
}
const callLogCollectionText = (entry) => {
  const code = entry.protection?.collection || null
  return callLogCode(CALL_LOG_COLLECTION_LABELS, code)
}
const callLogCompactionText = (compaction) => {
  if (!compaction?.decision) return null
  return callLogCode(CALL_LOG_COMPACTION_LABELS, compaction.decision, compaction.decision)
}
const callLogSpeedText = (entry) => {
  const number = callLogSpeedNumber(entry)
  if (number === null) return null
  const basis = callLogCode(CALL_LOG_SPEED_LABELS, entry.speedBasis, entry.speedBasis)
  return t('{value} tok/s · {basis}', {
    value: number,
    basis,
  })
}
const callLogQueryText = (search) => {
  if (!search) return { text: null, omitted: false }
  if (search.queryOmittedReason) return { text: t('查询内容已省略'), omitted: true }
  return { text: search.query || null, omitted: false }
}
const callLogReasonText = (code) => callLogCode(CALL_LOG_REASON_LABELS, code, code)
const callLogComparisonText = (delta) => {
  if (delta === null || delta === undefined) return null
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : '±'
  return t('首 Token 较同路由上次 {delta}', { delta: sign + CALL_LOG_FORMAT.duration(Math.abs(delta)) })
}

const CallLogMetrics = ({ items, featured = false }) => {
  const known = items.filter((item) => item.value !== null)
  if (known.length === 0) return null
  const metric = (item) => h('span', { key: item.key }, h('small', null, item.label), ' ', h('strong', null, item.value))
  if (!featured) return h('div', { className: 'dsh-call-log-summary-line' }, known.map(metric))
  const priority = []
  const usage = []
  for (const item of known) {
    if (['input', 'output', 'speed'].includes(item.key)) usage.push(item)
    else priority.push(item)
  }
  return h(React2.Fragment, null,
    priority.length ? h('div', { className: 'dsh-call-log-highlights' }, priority.map(metric)) : null,
    usage.length ? h('div', { className: 'dsh-call-log-summary-line' }, usage.map(metric)) : null,
  )
}

function callLogOccupancy(collection) {
  if (collection.actual === null) return t('未知')
  return collection.configured === null ? String(collection.actual) : collection.actual + '/' + collection.configured
}

function callLogCapacity(collection) {
  if (collection.actual === null || !collection.configured) return null
  return Math.min(100, 100 * collection.actual / collection.configured) + '%'
}

function createCallLogSummaryStore() {
  const records = new Map()
  const listeners = new Set()
  const emit = () => { for (const listener of [...listeners]) listener() }
  return {
    get(sessionId, generation) {
      const record = records.get(sessionId)
      return record && Object.is(record.generation, generation) ? record.summary : null
    },
    set(sessionId, generation, summary) {
      // The preview only needs counts. Never retain event payloads or tool lists here.
      const { inventory, generatedAt, offline } = summary
      const counts = inventory && {
        status: inventory.status,
        base: { actual: inventory.base.actual, configured: inventory.base.configured },
        protected: { actual: inventory.protected.actual, configured: inventory.protected.configured },
      }
      records.delete(sessionId)
      records.set(sessionId, { generation, summary: { inventory: counts, generatedAt, offline } })
      if (records.size > 16) records.delete(records.keys().next().value)
      emit()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispose() {
      records.clear()
      listeners.clear()
    },
  }
}

function callLogSummaryLines(summary, { connectionDown = false, unavailable = false, stale = false } = {}) {
  if (!summary && !connectionDown && !unavailable) return []
  const lines = []
  const snapshot = connectionDown || Boolean(summary?.offline) || unavailable || stale
  if (summary?.inventory?.status === 'ready') {
    if (snapshot) lines.push({ label: t('上次快照') })
    for (const key of ['base', 'protected']) {
      const collection = summary.inventory[key]
      lines.push({
        key,
        label: callLogCode(CALL_LOG_COLLECTION_LABELS, key),
        count: callLogOccupancy(collection),
        capacity: callLogCapacity(collection),
      })
    }
  }
  if (connectionDown || summary?.offline) {
    lines.unshift({ label: summary?.generatedAt !== null && summary?.generatedAt !== undefined
      ? t('已断开 · 上次更新 {time}', { time: CALL_LOG_FORMAT.time(summary.generatedAt) })
      : t('已断开') })
    return lines
  }
  if (unavailable || summary?.inventory?.status !== 'ready') {
    lines.unshift({ label: t('当前名单不可用') })
    return lines
  }
  return lines
}

function placeCallLogTip(tip, node) {
  if (!tip || !node || typeof node.getBoundingClientRect !== 'function' || typeof window === 'undefined') return
  const rect = node.getBoundingClientRect()
  tip.style.left = Math.max(8, Math.min(rect.left, Math.max(320, window.innerWidth || 0) - 304)) + 'px'
  tip.style.bottom = Math.max(8, (window.innerHeight || 0) - rect.top + 10) + 'px'
}

const CallLogEntry = ({
  call,
  callLogStore,
  connectionGeneration,
  connectionState = NO_CALL_LOG_CONNECTION_STATE,
  sessionId,
}) => {
  const ReactDOM = require('react-dom')
  const generation = useSyncExternalStore(connectionGeneration.subscribe, connectionGeneration.getSnapshot)
  const connection = useSyncExternalStore(connectionState.subscribe, connectionState.getSnapshot)
  const connectionDown = callLogConnectionDown(connection)
  const summary = useSyncExternalStore(callLogStore.subscribe, () => callLogStore.get(sessionId, generation))
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [summaryFailed, setSummaryFailed] = useState(null)
  const [summaryFresh, setSummaryFresh] = useState(false)
  const [summaryEpoch, setSummaryEpoch] = useState(0)
  const [open, setOpen] = useState(false)
  const [narrow, setNarrow] = useState(() => typeof window === 'undefined' || window.innerWidth <= 860)
  const buttonRef = useRef(null)
  const wasOpenRef = useRef(false)
  const restoringFocus = useRef(false)
  const hoverRef = useRef(false)
  const lastEpochRef = useRef(-1)
  const summaryUnavailable = summaryFailed?.sessionId === sessionId
    && Object.is(summaryFailed?.generation, generation)
  const interacting = hovered || focused
  const showTip = !open && interacting && (Boolean(summary) || summaryUnavailable || connectionDown)
  const stateDot = connectionDown ? 'offline' : null

  useEffect(() => {
    setSummaryFailed(null)
    setSummaryFresh(false)
    lastEpochRef.current = -1
  }, [sessionId, generation])

  useEffect(() => {
    if (!showTip) return undefined
    if (typeof document === 'undefined' || !document.body) return undefined
    const lines = callLogSummaryLines(summary, {
      connectionDown,
      unavailable: summaryUnavailable,
      stale: !summaryFresh,
    })
    if (lines.length === 0) return undefined
    const tip = document.createElement('div')
    tip.id = 'dsh-call-log-tip'
    tip.className = 'dsh-call-log-tip'
    tip.setAttribute('role', 'tooltip')
    for (const line of lines) {
      const row = document.createElement('div')
      row.textContent = line.label
      if (line.key) {
        row.className = 'dsh-call-log-meter'
        const count = document.createElement('strong')
        count.textContent = line.count
        row.appendChild(count)
        const track = document.createElement('span')
        track.className = 'dsh-call-log-track ' + line.key
        track.setAttribute('aria-hidden', 'true')
        if (line.capacity !== null) {
          const fill = document.createElement('i')
          fill.style.width = line.capacity
          track.appendChild(fill)
        }
        row.appendChild(track)
      }
      tip.appendChild(row)
    }
    document.body.appendChild(tip)
    const place = () => placeCallLogTip(tip, buttonRef.current)
    place()
    if (typeof window !== 'undefined') window.addEventListener('resize', place)
    if (typeof document !== 'undefined') document.addEventListener('scroll', place, true)
    return () => {
      if (typeof window !== 'undefined') window.removeEventListener('resize', place)
      if (typeof document !== 'undefined') document.removeEventListener('scroll', place, true)
      tip.remove()
    }
  }, [showTip, summary, summaryUnavailable, connectionDown, summaryFresh, localeActive])

  useEffect(() => {
    if (connectionDown || !interacting) {
      lastEpochRef.current = -1
      setSummaryFresh(false)
      return undefined
    }
    if (lastEpochRef.current === summaryEpoch) return undefined
    lastEpochRef.current = summaryEpoch
    setSummaryFresh(false)
    if (open || !call) return undefined
    let active = true
    const fail = () => {
      if (!active) return
      setSummaryFresh(false)
      setSummaryFailed({ sessionId, generation })
    }
    Promise.resolve(call('callLog', { sessionId, summary: true })).then((result) => {
      if (!active || !Object.is(connectionGeneration.getSnapshot(), generation)) return
      if (!result || result.ok === false) {
        fail()
        return
      }
      const previous = callLogStore.get(sessionId, generation)
      callLogStore.set(sessionId, generation, {
        offline: false,
        generatedAt: callLogInteger(result.generatedAt) ?? previous?.generatedAt ?? null,
        inventory: callLogNormalizeInventory(result.inventory),
      })
      setSummaryFailed(null)
      setSummaryFresh(true)
    }).catch(fail)
    return () => {
      active = false
    }
  }, [interacting, summaryEpoch, open, call, callLogStore, sessionId, connectionGeneration, generation, connectionDown])

  useEffect(() => {
    const resize = () => setNarrow(window.innerWidth <= 860)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])

  useEffect(() => {
    setOpen(false)
  }, [sessionId])

  useEffect(() => {
    if (open) {
      wasOpenRef.current = true
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false
      restoringFocus.current = true
      buttonRef.current?.focus({ preventScroll: true })
      restoringFocus.current = false
    }
  }, [open])

  const close = useCallback(() => {
    setOpen(false)
  }, [])

  const enterHover = () => {
    hoverRef.current = true
    setHovered(true)
    setSummaryEpoch((value) => value + 1)
  }

  const leaveHover = () => {
    hoverRef.current = false
    setHovered(false)
  }

  const enterFocus = () => {
    if (restoringFocus.current) return
    const fromHover = hoverRef.current
    setFocused(true)
    if (!fromHover) setSummaryEpoch((value) => value + 1)
  }

  const leaveFocus = () => {
    setFocused(false)
  }

  const panel = open && typeof document !== 'undefined' && document.body
    ? ReactDOM.createPortal(
      h(React2.Fragment, null,
        h('div', { className: 'dsh-call-log-mask', onClick: close, 'aria-hidden': 'true' }),
        h(CallLogPanel, {
          call,
          callLogStore,
          connectionGeneration,
          connectionState,
          narrow,
          onClose: close,
          sessionId,
        }),
      ),
      document.body,
    )
    : null

  return h(
    React2.Fragment,
    null,
    h(
      'span',
      { className: 'dsh-call-log-preview' },
      h(
        'button',
        {
          ref: buttonRef,
          type: 'button',
          className: 'dsh-call-log-entry' + (showTip ? ' is-previewing' : ''),
          'aria-label': t('查看当前会话的调用记录'),
          title: showTip || open ? undefined : t('调用记录'),
          'aria-haspopup': 'dialog',
          'aria-expanded': open,
          'aria-describedby': showTip ? 'dsh-call-log-tip' : undefined,
          'data-state': stateDot || undefined,
          onMouseEnter: enterHover,
          onMouseLeave: leaveHover,
          onFocus: enterFocus,
          onBlur: leaveFocus,
          onClick: () => {
            setHovered(false)
            setFocused(false)
            setSummaryFresh(false)
            setOpen(value => !value)
          },
        },
        h(CallLogIcon, { size: 19 }),
      ),
    ),
    panel,
  )
}

const CallLogBadge = ({ entry, connected, loading, paused }) => {
  let tone = 'ok'
  let text = t('实时')
  if (!connected) {
    tone = 'warn'
    text = t('已断开')
  } else if (paused) {
    tone = 'muted'
    text = t('已暂停')
  } else if (loading) {
    tone = 'muted'
    text = t('读取中')
  } else if (entry) {
    tone = 'info'
    text = entry.kind === 'tool' ? t('工具运行中') : callLogStatus(entry)
  }
  return h('span', { className: 'dsh-call-log-badge ' + tone, role: 'status', 'aria-atomic': true }, h(CallLogDot), text)
}

const CallLogToolInventory = ({ inventory }) => {
  if (inventory.status !== 'ready') {
    const reason = callLogCode(CALL_LOG_INVENTORY_REASON_LABELS, inventory.reason, null) || t('原因未知')
    return h('div', { className: 'dsh-call-log-retention unavailable' },
      h('strong', null, t('名单不可用')),
      h('span', null, reason),
    )
  }
  const group = (key) => {
    const collection = inventory[key]
    const disabled = key === 'protected' && collection.actual === 0
      && (collection.configured === 0 || collection.enabled === false)
    const items = Array.isArray(collection.items)
      ? collection.items.flatMap((value) => {
        if (typeof value === 'string' && value) return [{ name: value, reuseCount: null, lastUsedAt: null }]
        if (!value || typeof value.name !== 'string' || !value.name) return []
        return [{
          name: value.name,
          reuseCount: callLogInteger(value.reuseCount),
          lastUsedAt: callLogInteger(value.lastUsedAt),
        }]
      })
      : null
    const preview = items ? items.slice(0, 6) : null
    const rest = items ? items.slice(6) : []
    const count = callLogOccupancy(collection)
    const capacity = callLogCapacity(collection)
    const oversized = collection.actual !== null && collection.configured !== null
      && collection.actual > collection.configured
    return h('section', { className: 'dsh-call-log-retention-group' },
      h('h4', { className: 'dsh-call-log-retention-title' },
        callLogCode(CALL_LOG_COLLECTION_LABELS, key),
        ' ',
        h('strong', { className: 'dsh-call-log-retention-count' }, count),
      ),
      capacity !== null ? h('span', { className: 'dsh-call-log-track ' + key, 'aria-hidden': true },
        h('i', { style: { width: capacity } })) : null,
      oversized
        ? h('span', { className: 'dsh-call-log-note' }, t('本批交付暂时超过保留上限'))
        : null,
      disabled
        ? h('span', { className: 'dsh-call-log-retention-empty' }, t('额外保护已关闭'))
        : items === null
          ? h('span', { className: 'dsh-call-log-retention-empty' }, t('名单不可用'))
          : preview.length === 0
          ? h('span', { className: 'dsh-call-log-retention-empty' },
            key === 'base' ? t('暂无已发现工具') : t('暂无受保护工具'))
          : (() => {
            const protectedRows = (list) => h('div', { className: 'dsh-call-log-tool-list' },
              list.map((item, index) => {
                const reused = item.reuseCount !== null && item.reuseCount > 0
                const meta = reused
                  ? t('保护复用 {count} 次', { count: item.reuseCount })
                    + (item.lastUsedAt !== null ? ' · ' + CALL_LOG_FORMAT.time(item.lastUsedAt) : '')
                  : null
                return h('div', { key: item.name + ':' + index, className: 'dsh-call-log-tool-row' },
                  h('span', { className: 'dsh-call-log-tool-name' }, item.name),
                  meta ? h('span', { className: 'dsh-call-log-tool-meta' }, meta) : null,
                )
              }))
            if (key === 'protected') {
              return h(React2.Fragment, null,
                protectedRows(preview),
                rest.length > 0
                  ? h('details', { className: 'dsh-call-log-retention-all' },
                    h('summary', null, t('还有 {count} 个，查看全部', { count: rest.length })),
                    protectedRows(rest))
                  : null)
            }
            return h(React2.Fragment, null,
              h('span', { className: 'dsh-call-log-retention-tools' },
                ...preview.map((item, index) => h('span', { key: item.name + ':' + index }, item.name))),
              rest.length > 0
                ? h('details', { className: 'dsh-call-log-retention-all' },
                  h('summary', null, t('还有 {count} 个，查看全部', { count: rest.length })),
                  h('span', { className: 'dsh-call-log-retention-tools' },
                    ...rest.map((item, index) => h('span', { key: item.name + ':' + index }, item.name))),
                )
                : null,
            )
          })(),
    )
  }
  return h(
    'div',
    { className: 'dsh-call-log-retention tools' },
    group('base'),
    group('protected'),
  )
}

const CallLogRequestDetails = ({ entry, comparison }) => {
  const rows = []
  const notes = []
  if (entry.turn !== null && entry.step !== null) rows.push([t('轮次'), t('第 {turn} 轮 · 第 {step} 步', { turn: entry.turn, step: entry.step })])
  if (comparison !== null) rows.push([null, callLogComparisonText(comparison)])
  if (entry.firstTextMs !== null) rows.push([t('首个可见文字'), CALL_LOG_FORMAT.duration(entry.firstTextMs)])
  else if (entry.firstTextState === 'none') rows.push([t('首个可见文字'), t('无正文')])
  else if (entry.firstTextState === 'present') rows.push([t('首个可见文字'), t('未知')])
  const route = callLogRouteText(entry.route)
  if (route) rows.push([t('路由'), route])
  const buckets = [
    ['输入', callLogInputTokens(entry.usage)],
    ['缓存读', entry.usage.cacheReadTokens],
    ['缓存写', entry.usage.cacheWriteTokens],
    ['输出', entry.usage.outputTokens],
  ]
  const knownBuckets = buckets.filter(([, value]) => value !== null)
  if (knownBuckets.length > 0) {
    rows.push([t('用量'), knownBuckets.map(([label, value]) => t(label) + ': ' + CALL_LOG_FORMAT.count(value)).join(' · ')])
  }
  if (entry.cacheHit === null && (entry.usage.cacheReadTokens === null || entry.usage.cacheWriteTokens === null)) {
    notes.push(t('无缓存数据'))
  }
  const speed = callLogSpeedText(entry)
  if (speed) rows.push([t('速度'), speed])
  if ((entry.speed === null || !entry.speedBasis) && entry.usage.outputTokens === null) {
    notes.push(t('无输出用量'))
  }
  if (!entry.active && entry.timingBasis === 'unknown' && (entry.firstTokenMs === null || entry.totalMs === null)) {
    notes.push(t('无计时数据'))
  }
  if (entry.retry) {
    const reason = entry.retry.failureCode ? callLogReasonText(entry.retry.failureCode) : null
    const details = [
      entry.retry.retry !== null ? t('第 {count} 次', { count: entry.retry.retry }) : null,
      entry.retry.delayMs !== null ? t('等待 {duration}', { duration: CALL_LOG_FORMAT.duration(entry.retry.delayMs) }) : null,
      reason,
    ].filter(Boolean)
    if (details.length) rows.push([t('重试'), details.join(' · ')])
  }
  if (entry.finish?.code) rows.push([t('失败原因'), callLogReasonText(entry.finish.code)])
  else if (entry.finish?.kind && ['error', 'aborted', 'interrupted'].includes(entry.finish.kind)) {
    rows.push([t('结束原因'), callLogReasonText(entry.finish.kind)])
  }
  if (entry.timingBasis) rows.push([t('计时口径'), callLogCode(CALL_LOG_TIMING_LABELS, entry.timingBasis, entry.timingBasis)])
  const first = entry.firstTokenMs
  const total = entry.totalMs
  const stage = first !== null && total !== null && total >= first && total > 0
  return h(
    'div',
    { className: 'dsh-call-log-detail' },
    stage ? h(React2.Fragment, null,
      h('div', { className: 'dsh-call-log-stage', 'aria-hidden': 'true' },
        h('i', { style: { width: first / total * 100 + '%' } }),
        h('i', { className: 'after', style: { width: (100 - first / total * 100) + '%' } }),
      ),
      h('div', { className: 'dsh-call-log-stage-legend' },
        h('span', null, t('首 Token 前 {duration}', { duration: CALL_LOG_FORMAT.duration(first) })),
        h('span', null, t('后续输出 {duration}', { duration: CALL_LOG_FORMAT.duration(total - first) })),
      ),
    ) : null,
    rows.map(([label, value], index) => label === null
      ? h('p', { key: index, className: 'dsh-call-log-compare' }, value)
      : h(CallLogLine, { key: index, label, children: value })),
    notes.map((note) => h('p', { key: note, className: 'dsh-call-log-explanation' }, note)),
  )
}

const CallLogSearchDetails = ({ entry }) => {
  const search = entry.search
  const loaded = search.loaded
  const candidates = search.candidates
  const identity = search.identityBasis
    ? callLogCode(CALL_LOG_IDENTITY_LABELS, search.identityBasis, search.identityBasis)
    : null
  if (loaded === null && candidates === null && !identity) return null
  return h(
    'div',
    { className: 'dsh-call-log-detail' },
    loaded !== null ? h(React2.Fragment, null,
      h('div', { className: 'dsh-call-log-detail-title' }, t('完整加载')),
      loaded.length === 0
        ? h('p', { className: 'dsh-call-log-note' }, t('没有加载新定义'))
        : h('div', { className: 'dsh-call-log-tool-list' },
          loaded.map((tool, index) => h(
            'div',
            { key: (tool.name || 'loaded') + ':' + index, className: 'dsh-call-log-tool-row' },
            h('span', { className: 'dsh-call-log-tool-name' }, tool.name || t('未知工具')),
            h('span', { className: 'dsh-call-log-tool-meta' },
              tool.identityKnown !== true ? t('身份未确认') + ' · ' : '',
              tool.successCount !== null && tool.failureCount !== null
                ? t('成功 {success} · 失败 {failure}', { success: tool.successCount, failure: tool.failureCount })
                : t('后续调用未观察'),
            ),
          ))),
    ) : null,
    candidates !== null ? h(React2.Fragment, null,
      h('div', { className: 'dsh-call-log-detail-title' }, t('只读候选')),
      candidates.length === 0
        ? h('p', { className: 'dsh-call-log-note' }, t('没有只读候选'))
        : h('div', { className: 'dsh-call-log-tool-list' },
          candidates.map((candidate, index) => h(
            'div',
            { key: (candidate.name || 'candidate') + ':' + index, className: 'dsh-call-log-tool-row' },
            h('span', { className: 'dsh-call-log-tool-name' }, candidate.name || t('未知工具')),
          ))),
    ) : null,
    identity ? h(CallLogLine, { label: t('配对依据'), children: identity }) : null,
  )
}

const CallLogCompaction = ({ entry, showDecision = true }) => {
  const compaction = entry.compaction
  const recalls = entry.recalls
  const rows = []
  if (compaction) {
    const label = callLogCompactionText(compaction)
    if (label && showDecision) rows.push([t('输出精简'), label])
    if (compaction.rawBytes !== null || compaction.afterBytes !== null) {
      rows.push([t('原始 / 最终'), CALL_LOG_FORMAT.bytes(compaction.rawBytes) + ' → ' + CALL_LOG_FORMAT.bytes(compaction.afterBytes)])
    }
    if (compaction.savedBytes !== null) rows.push([t('节省'), CALL_LOG_FORMAT.bytes(compaction.savedBytes)])
    if (compaction.reason) rows.push([t('处理原因'), callLogReasonText(compaction.reason)])
  }
  if (recalls && recalls.length > 0) {
    rows.push([t('原文回读'), recalls.map((recall) => {
      const selector = callLogCode(CALL_LOG_RECALL_LABELS, recall.selectorKind, t('未知'))
      const outcome = callLogCode(CALL_LOG_RECALL_LABELS, recall.outcome, t('未知'))
      const bytes = recall.recalledBytes !== null ? CALL_LOG_FORMAT.bytes(recall.recalledBytes) : t('未知')
      return selector + ' · ' + outcome + ' · ' + bytes
    }).join(' ／ ')])
  }
  if (rows.length === 0) return null
  return h('div', { className: 'dsh-call-log-detail' },
    rows.map(([label, value], index) => h(CallLogLine, { key: index, label, children: value })),
  )
}

const CallLogToolDetails = ({ entry, showCompactionDecision = true }) => {
  const rows = []
  if (entry.protection?.collection) rows.push([t('调用时所在集合'), callLogCollectionText(entry)])
  if (entry.origin) rows.push([t('来源'), entry.origin])
  if (entry.errorCode) rows.push([t('错误代码'), entry.errorCode])
  if (rows.length === 0 && !entry.compaction && (!entry.recalls || entry.recalls.length === 0)) return null
  return h(
    'div',
    { className: 'dsh-call-log-detail' },
    rows.map(([label, value], index) => h(CallLogLine, { key: index, label, children: value })),
    h(CallLogCompaction, { entry, showDecision: showCompactionDecision }),
  )
}

const CallLogEvent = ({ comparison, entry, featured, expanded, onExpand }) => {
  const disclosure = {
    open: expanded,
    onToggle: event => onExpand(entry.id, event.currentTarget.open),
  }
  if (entry.kind === 'tool' && entry.search) {
    const search = entry.search
    const type = callLogCode(CALL_LOG_SEARCH_TYPE_LABELS, search.type || search.result, t('未知'))
    const query = callLogQueryText(search)
    const counts = callLogSearchCounts(search)
    const zero = search.result === 'zero'
    const metrics = []
    if (entry.durationMs !== null) {
      metrics.push({ key: 'duration', label: t('耗时'), value: callLogDuration(entry.durationMs) })
    }
    metrics.push(
      { key: 'loaded', label: t('加载'), value: counts.loaded === null ? null : String(counts.loaded) },
      { key: 'candidates', label: t('候选'), value: counts.candidates === null ? null : String(counts.candidates) },
      { key: 'called', label: t('随后成功调用'), value: counts.called === null ? null : String(counts.called) },
    )
    return h(
      'details',
      { ...disclosure, className: 'dsh-call-log-event search' },
      h('summary', null,
        h('div', { className: 'dsh-call-log-event-head' },
          h('div', { className: 'dsh-call-log-event-title' },
            h('h3', null, t('工具搜索')),
            h(CallLogPill, { tone: 'violet' }, type),
            zero ? h(CallLogPill, { tone: 'warn' }, t('零命中')) : null,
            entry.status ? h(CallLogPill, { tone: callLogStatusTone(entry) }, callLogStatus(entry)) : null,
          ),
          h('span', { className: 'dsh-call-log-time' },
            CALL_LOG_FORMAT.time(entry.startedAt ?? entry.observedStartedAt ?? entry.endedAt),
            h(Icon, { d: ICONS.chev, size: 13 }),
          ),
        ),
        query.text ? h('div', { className: 'dsh-call-log-query' }, query.text) : null,
        h(CallLogMetrics, { items: metrics }),
      ),
      expanded ? h(CallLogSearchDetails, { entry }) : null,
      expanded && (entry.compaction || entry.recalls !== null) ? h(CallLogCompaction, { entry }) : null,
    )
  }
  if (entry.kind === 'request') {
    const title = callLogRouteTitle(entry.route)
    const provider = callLogRouteProvider(entry.route)
    return h(
      'details',
      { ...disclosure, className: 'dsh-call-log-event request' + (featured ? ' featured' : '') },
      h('summary', null,
        featured ? h('div', { className: 'dsh-call-log-latest' }, t('最新请求')) : null,
        h('div', { className: 'dsh-call-log-event-head' },
          h('div', { className: 'dsh-call-log-event-title' },
            provider ? h('span', { className: 'dsh-call-log-route' }, provider) : null,
            h('h3', { title: callLogRouteText(entry.route) || title }, title),
            h(CallLogPill, { tone: callLogStatusTone(entry) }, callLogStatus(entry)),
          ),
          h('span', { className: 'dsh-call-log-time' },
            CALL_LOG_FORMAT.time(entry.startedAt ?? entry.observedStartedAt ?? entry.endedAt),
            h(Icon, { d: ICONS.chev, size: 13 }),
          ),
        ),
        h(CallLogMetrics, { items: callLogRequestMetrics(entry), featured }),
      ),
      expanded ? h(CallLogRequestDetails, { entry, comparison }) : null,
    )
  }
  const compaction = callLogCompactionText(entry.compaction)
  const protectedBadge = entry.protection?.reused === true && callLogSuccess(entry)
  const secondary = protectedBadge ? t('保护复用') : compaction
  return h(
    'details',
    { ...disclosure, className: 'dsh-call-log-event tool' },
    h('summary', null,
      h('div', { className: 'dsh-call-log-event-head' },
        h('div', { className: 'dsh-call-log-event-title' },
          h(Icon, { d: 'M2 3.5l4.5 4.5L2 12.5M8 12.5h6', size: 13 }),
          h('h3', { className: 'mono' }, entry.toolName || t('未知工具')),
          h(CallLogPill, { tone: callLogStatusTone(entry) }, callLogStatus(entry)),
          secondary ? h(CallLogPill, { tone: protectedBadge ? 'ok' : '' }, secondary) : null,
        ),
        h('span', { className: 'dsh-call-log-time' },
          CALL_LOG_FORMAT.time(entry.startedAt ?? entry.observedStartedAt ?? entry.endedAt),
          h(Icon, { d: ICONS.chev, size: 13 }),
        ),
      ),
      h(CallLogMetrics, { items: callLogToolMetrics(entry) }),
    ),
    expanded ? h(CallLogToolDetails, { entry, showCompactionDecision: compaction !== null && compaction !== secondary }) : null,
  )
}

const CallLogRetentionEvent = ({ entry }) => h(
  'div',
  { className: 'dsh-call-log-retention-event' },
  h('div', { className: 'dsh-call-log-retention-event-head' },
    h('time', null, CALL_LOG_FORMAT.time(entry.at)),
    entry.cause ? h('span', null, callLogReasonText(entry.cause)) : null,
  ),
  entry.changes.map((change, index) => h(
    'div',
    { key: (change.name || 'retention') + ':' + index, className: 'dsh-call-log-retention-change' },
    h('span', { className: 'dsh-call-log-tool-name' }, change.name || t('未知工具')),
    h('span', null,
      callLogCode(CALL_LOG_COLLECTION_LABELS, change.from, t('未知'))
      + ' → '
      + (change.to === null ? t('移出') : callLogCode(CALL_LOG_COLLECTION_LABELS, change.to, t('未知'))),
      change.reason ? ' · ' + callLogReasonText(change.reason) : '',
    ),
  )),
)

const CallLogPanel = ({
  call,
  callLogStore,
  connectionGeneration,
  connectionState = NO_CALL_LOG_CONNECTION_STATE,
  narrow,
  onClose,
  sessionId,
}) => {
  const generation = useSyncExternalStore(connectionGeneration.subscribe, connectionGeneration.getSnapshot)
  const connection = useSyncExternalStore(connectionState.subscribe, connectionState.getSnapshot)
  const connectionDown = callLogConnectionDown(connection)
  const source = useMemo(
    () => ({ sessionId, call, connectionGeneration, generation }),
    [sessionId, call, connectionGeneration, generation],
  )
  const documentVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'
  const [pageVisible, setPageVisible] = useState(documentVisible)
  const [networkOnline, setNetworkOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false)
  const [liveState, setLiveState] = useState(null)
  const [viewState, setViewState] = useState(null)
  const [failure, setFailure] = useState(null)
  const [retryNonce, setRetryNonce] = useState(0)
  const [paused, setPaused] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [tab, setTab] = useState('calls')
  const [requestsOnly, setRequestsOnly] = useState(false)
  const [expanded, setExpanded] = useState(() => new Set())
  const scrollRef = useRef(null)
  const liveRef = useRef(null)
  const viewRef = useRef(null)
  const pausedRef = useRef(false)
  const followingRef = useRef(true)
  const observationsRef = useRef(new Map())
  const ownerRef = useRef(null)
  const panelRef = useRef(null)
  const closeRef = useRef(null)

  useEffect(() => {
    if (narrow) closeRef.current?.focus({ preventScroll: true })
    else panelRef.current?.focus({ preventScroll: true })
  }, [narrow])

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const trapFocus = (event) => {
    if (!narrow || event.key !== 'Tab') return
    const focusable = [...panelRef.current.querySelectorAll(
      'button:not([disabled]), summary, [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )].filter((item) => !item.hasAttribute('hidden'))
    if (focusable.length === 0) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  useLayoutEffect(() => {
    const owner = { source }
    ownerRef.current = owner
    return () => { if (ownerRef.current === owner) ownerRef.current = null }
  }, [source])

  useEffect(() => {
    const empty = { source, value: null }
    const previousView = viewRef.current
    const retained = previousView?.source?.sessionId === source.sessionId && previousView.value
      ? { source, value: previousView.value, stale: true }
      : empty
    liveRef.current = empty
    viewRef.current = retained
    setLiveState(empty)
    setViewState(retained)
    setFailure(null)
    setPaused(false)
    setNow(Date.now())
    setTab('calls')
    setRequestsOnly(false)
    setExpanded(new Set())
    pausedRef.current = false
    followingRef.current = true
    observationsRef.current = new Map()
  }, [source])

  useEffect(() => {
    if (typeof document === 'undefined') return undefined
    const change = () => setPageVisible(documentVisible())
    document.addEventListener('visibilitychange', change)
    return () => document.removeEventListener('visibilitychange', change)
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const online = () => setNetworkOnline(true)
    const offline = () => setNetworkOnline(false)
    window.addEventListener('online', online)
    window.addEventListener('offline', offline)
    return () => {
      window.removeEventListener('online', online)
      window.removeEventListener('offline', offline)
    }
  }, [])

  const live = liveState?.source === source ? liveState.value : null
  const viewEntry = viewState?.source === source ? viewState : null
  const view = viewEntry?.value ?? null
  const retainedView = viewEntry?.stale === true
  const failed = failure?.source === source ? failure : null
  const disconnected = !networkOnline || connectionDown || Boolean(failed)
  const pending = useMemo(() => callLogPending(view, live), [view, live])
  const pendingRef = useRef(pending)
  pendingRef.current = pending
  const activeEntries = useMemo(() => view?.entries.filter(entry =>
    entry.active && (tab !== 'calls' || !requestsOnly || entry.kind === 'request')) || [], [view?.entries, tab, requestsOnly])
  const activeSignature = activeEntries.map(entry => entry.id).join('|')

  useEffect(() => {
    if (!pageVisible || disconnected || retainedView || paused || tab !== 'calls' || activeEntries.length === 0) return undefined
    setNow(Date.now())
    const interval = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(interval)
  }, [pageVisible, disconnected, retainedView, paused, activeSignature, source, tab])

  useEffect(() => {
    if (!pageVisible || !networkOnline || connectionDown || failed) return undefined
    let timer = null
    let delay = CALL_LOG_POLL_MS
    let busy = live?.entries.some(entry => entry.active)
    let stopped = false
    let cursor = live?.cursor ?? null
    const owns = () => !stopped && ownerRef.current?.source === source
      && Object.is(connectionGeneration.getSnapshot(), generation)
    const accept = (result) => {
      const previous = liveRef.current?.source === source ? liveRef.current.value : null
      const next = callLogMerge(previous, result)
      const unchanged = previous && !next.reset && next.entries === previous.entries
        && next.inventory === previous.inventory && next.notes === previous.notes && next.cursor === cursor
      cursor = next.cursor
      const cached = callLogStore?.get(sessionId, generation)
      if (cached?.offline && !next.inventory) {
        callLogStore.set(sessionId, generation, { ...cached, offline: false })
      }
      if (unchanged) {
        if (!busy) delay = Math.min(CALL_LOG_IDLE_MS, delay + CALL_LOG_POLL_MS)
        return
      }
      delay = CALL_LOG_POLL_MS
      const nextLive = { source, value: next }
      liveRef.current = nextLive
      setLiveState(nextLive)
      const currentView = viewRef.current?.source === source ? viewRef.current.value : null
      const running = next.entries.filter(entry => entry.active)
      busy = running.length > 0
      observationsRef.current = callLogTrackObservations(
        observationsRef.current,
        running,
        Date.now(),
        currentView
          ? currentView.entries.filter((entry) => entry.active).map((entry) => entry.id)
          : [],
      )
      setFailure(null)
      if (next.reset) {
        setExpanded(ids => ids.size ? new Set(next.entries.filter(row => ids.has(row.id)).map(row => row.id)) : ids)
      }
      if (!currentView || followingRef.current) {
        viewRef.current = nextLive
        setViewState(nextLive)
      }
      if (next.inventory && callLogStore) callLogStore.set(sessionId, generation, next)
    }
    const fail = () => {
      if (!owns()) return
      if (callLogStore) {
        const previous = callLogStore.get(sessionId, generation)
        callLogStore.set(sessionId, generation, { ...previous, offline: true })
      }
      setFailure({ source })
    }
    const schedule = () => {
      if (owns()) {
        timer = setTimeout(() => {
          timer = null
          void tick()
        }, delay)
      }
    }
    const tick = async () => {
      if (!owns()) return
      let result
      try {
        result = await call('callLog', { sessionId, cursor, includeInventory: tab === 'tools' })
      } catch {
        fail()
        return
      }
      if (!owns()) return
      if (!result || result.ok === false) {
        fail()
        return
      }
      accept(result)
      schedule()
    }
    void tick()
    return () => {
      stopped = true
      if (timer !== null) clearTimeout(timer)
    }
  }, [source, tab, pageVisible, networkOnline, connectionDown, retryNonce, Boolean(failed), call, sessionId, generation, connectionGeneration, callLogStore])

  const mergePending = () => {
    const latest = liveRef.current?.source === source ? liveRef.current.value : null
    if (!latest) return
    const next = { source, value: latest }
    viewRef.current = next
    setViewState(next)
    followingRef.current = true
    pausedRef.current = false
    setPaused(false)
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }

  const togglePaused = () => {
    if (pausedRef.current) mergePending()
    else {
      pausedRef.current = true
      setPaused(true)
      followingRef.current = false
    }
  }

  const retry = () => {
    setFailure(null)
    setRetryNonce((value) => value + 1)
  }

  const onScroll = () => {
    const node = scrollRef.current
    if (!node) return
    if (node.scrollTop > CALL_LOG_SCROLL_TOP) followingRef.current = false
    else if (!pausedRef.current && !pendingRef.current.hasPending) followingRef.current = true
  }

  const showTab = (key) => {
    if (key === tab) return
    if (!pausedRef.current) mergePending()
    else if (scrollRef.current) scrollRef.current.scrollTop = 0
    setTab(key)
  }

  const onTabKeyDown = (event) => {
    const order = ['calls', 'tools']
    const current = order.indexOf(tab)
    let next = null
    if (event.key === 'ArrowRight') next = (current + 1) % order.length
    else if (event.key === 'ArrowLeft') next = (current - 1 + order.length) % order.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = order.length - 1
    if (next === null) return
    event.preventDefault()
    showTab(order[next])
    const buttons = event.currentTarget.parentElement?.querySelectorAll('[role="tab"]')
    buttons?.[next]?.focus()
  }

  const onExpand = useCallback((id, open) => {
    setExpanded(current => {
      if (current.has(id) === open) return current
      const next = new Set(current)
      if (open) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  // Preserve the entire list across the local observation clock and empty polls.
  const { latest, timeline, searches, retentions, hasTools } = useMemo(() => {
    const entries = view?.entries || []
    const calls = tab === 'calls'
    const comparisons = calls && expanded.size ? callLogRequestComparisons(entries) : null
    const event = (entry, featured = false) => h(CallLogEvent, {
      key: entry.id,
      entry,
      featured,
      comparison: comparisons?.get(entry.id) ?? null,
      expanded: expanded.has(entry.id),
      onExpand,
    })
    const latest = calls && entries.find(entry => entry.kind === 'request')
    const timeline = []
    const searches = []
    const retentions = []
    let hasTools = false
    for (const entry of entries) {
      if (entry === latest) continue
      if (calls) {
        if (entry.kind === 'tool' && !entry.search) {
          hasTools = true
          if (requestsOnly) continue
        } else if (entry.kind !== 'request') continue
        timeline.push(event(entry))
      } else if (entry.kind === 'tool' && entry.search) searches.push(event(entry))
      else if (entry.kind === 'retention' && entry.changes.length) retentions.push(h(CallLogRetentionEvent, { key: entry.id, entry }))
    }
    return { latest: latest ? event(latest, true) : null, timeline, searches, retentions, hasTools }
  }, [view?.entries, tab, requestsOnly, expanded, onExpand, localeActive])
  const notes = view ? [...new Set(view.notes)] : []
  const noteLines = notes
    .map((note) => CALL_LOG_NOTE_LABELS[note] ? t(CALL_LOG_NOTE_LABELS[note]) : null)
    .filter(Boolean)
  const observed = (entry) => Math.max(0, now - (observationsRef.current.get(entry.id) ?? now))

  return h(
    'aside',
    {
      ref: panelRef,
      className: 'dsh-call-log dsh-call-log-panel',
      role: 'dialog',
      'aria-modal': narrow ? true : undefined,
      'aria-labelledby': 'dsh-call-log-panel-title',
      tabIndex: -1,
      onKeyDown: trapFocus,
    },
    h('div', { className: 'dsh-call-log-windowbar' },
      h('h2', { id: 'dsh-call-log-panel-title', className: 'dsh-call-log-window-title' },
        h(CallLogIcon, { size: 18 }),
        h('span', null, t('调用记录')),
      ),
      h('small', { className: 'dsh-call-log-session' }, t('当前会话')),
      h(CallLogBadge, {
        entry: activeEntries[0] || null,
        connected: !disconnected,
        loading: (!view || retainedView) && !disconnected,
        paused,
      }),
      h('button', {
        ref: closeRef,
        type: 'button',
        className: 'dsh-call-log-close',
        'aria-label': t('关闭调用记录'),
        title: t('关闭调用记录'),
        onClick: onClose,
      }, h(Icon, { d: ICONS.x, size: 14 })),
    ),
    h('div', { className: 'dsh-call-log-head' },
      h('nav', { className: 'dsh-call-log-tabs', role: 'tablist', 'aria-label': t('切换调用记录视图') },
        ...['calls', 'tools'].map((key) => h(
          'button',
          {
            key,
            id: 'dsh-call-log-tab-' + key,
            type: 'button',
            role: 'tab',
            'aria-selected': tab === key,
            'aria-controls': 'dsh-call-log-view-' + key,
            tabIndex: tab === key ? 0 : -1,
            className: 'dsh-call-log-tab' + (tab === key ? ' sel' : ''),
            onClick: () => showTab(key),
            onKeyDown: onTabKeyDown,
          },
          key === 'calls' ? t('调用日志') : t('工具'),
        )),
      ),
      tab === 'calls' && (requestsOnly || (latest && hasTools))
        ? h('button', {
          type: 'button',
          className: 'dsh-call-log-filter',
          'aria-pressed': requestsOnly,
          onClick: () => {
            if (!pausedRef.current) mergePending()
            setRequestsOnly(value => !value)
          },
        }, h(Icon, { d: requestsOnly ? ICONS.check : 'M2 4h12M4 8h8M6 12h4', size: 14 }),
        t('只看请求')) : null,
    ),
    h('div', { className: 'dsh-call-log-scroll', ref: scrollRef, onScroll },
      disconnected ? h('div', { className: 'dsh-call-log-alert', role: 'status' },
        h('span', null, view ? t('已断开，仅显示上次快照。') : t('无法读取调用记录，连接中断或服务不可用。')),
        h('button', { type: 'button', className: 'dsh-call-log-inline-btn', onClick: retry, disabled: !networkOnline || connectionDown }, t('重试')),
      ) : null,
      noteLines.length
        ? h('div', { className: 'dsh-call-log-partial' },
          noteLines.map((line, index) => h('div', { key: index }, line)))
        : null,
      pending.hasPending && (paused || !followingRef.current)
        ? h('button', { type: 'button', className: 'dsh-call-log-new', onClick: mergePending },
          pending.newCount > 0
            ? t('{count} 条新记录 · 点击查看', { count: pending.newCount })
            : t('有更新 · 点击查看'))
        : null,
      !view && !disconnected
        ? h('div', { className: 'dsh-call-log-empty' }, t('正在读取调用记录…'))
        : null,
      view && tab === 'calls'
        ? h('div', { id: 'dsh-call-log-view-calls', role: 'tabpanel', 'aria-labelledby': 'dsh-call-log-tab-calls' },
          latest,
          activeEntries.length > 0 && !disconnected && !retainedView
            ? h('div', { className: 'dsh-call-log-running' },
              activeEntries.map((entry) => h('div', { key: entry.id, className: 'dsh-call-log-running-row' },
                h('span', { className: 'dsh-call-log-pulse', 'aria-hidden': 'true' }),
                h('span', null, entry.kind === 'tool'
                  ? t('{name} 正在运行', { name: entry.toolName || t('未知工具') })
                  : callLogStatus(entry)),
                h('time', null, t('已观察 {duration}', { duration: CALL_LOG_FORMAT.duration(observed(entry)) })),
              )))
            : null,
          !latest && timeline.length === 0
            ? h('div', { className: 'dsh-call-log-empty compact' },
                h('strong', null, t('暂无调用记录')))
            : timeline.length ? h('div', { className: 'dsh-call-log-stream' }, timeline) : null,
        )
        : null,
      view && tab === 'tools'
        ? h('div', { id: 'dsh-call-log-view-tools', role: 'tabpanel', 'aria-labelledby': 'dsh-call-log-tab-tools' },
          view.inventory ? h(CallLogToolInventory, { inventory: view.inventory })
            : h('div', { className: 'dsh-call-log-note' }, disconnected ? t('当前名单不可用')
              : paused ? t('视图已暂停，后续进度已缓存') : t('读取中')),
          h('section', { className: 'dsh-call-log-section' },
            h('h3', { className: 'dsh-call-log-section-title' }, t('工具搜索')),
            searches.length === 0
              ? h('div', { className: 'dsh-call-log-empty compact' },
                h('strong', null, t('暂无搜索记录')))
              : h('div', { className: 'dsh-call-log-stream' }, searches),
          ),
          h('section', { className: 'dsh-call-log-section' },
            h('h3', { className: 'dsh-call-log-section-title' }, t('淘汰/移出记录')),
            retentions.length === 0
              ? h('div', { className: 'dsh-call-log-empty compact' },
                h('strong', null, t('暂无移出记录')))
              : retentions,
          ),
        )
        : null,
    ),
    h('footer', { className: 'dsh-call-log-foot' },
      h('span', { className: 'dsh-call-log-foot-text' },
        disconnected ? t('已断开，等待重连')
          : paused ? t('视图已暂停，后续进度已缓存')
            : view?.generatedAt !== null && view?.generatedAt !== undefined
              ? t('更新于 {time}', { time: CALL_LOG_FORMAT.time(view.generatedAt) })
              : t('暂无数据'),
      ),
      h('button', {
        type: 'button',
        className: 'dsh-call-log-foot-btn',
        disabled: disconnected || !view,
        'aria-pressed': paused,
        onClick: togglePaused,
      }, paused ? t('恢复更新') : t('暂停更新')),
    ),
  )
}

function registerCallLogFeature({ ctx, call, callLogStore, connectionGeneration, connectionState, addCleanup }) {
  let stopped = false
  const dispose = ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left',
    id: 'call-log',
    order: 100,
    label: () => t('调用记录'),
    inject: (sessionId) => ({
      call,
      callLogStore,
      connectionGeneration: connectionGeneration || NO_CONTEXT_GENERATION,
      connectionState: connectionState || NO_CALL_LOG_CONNECTION_STATE,
    }),
  }, CallLogEntry))
  if (typeof dispose === 'function') {
    if (stopped) dispose()
    else addCleanup(dispose)
  }
  return () => { stopped = true }
}


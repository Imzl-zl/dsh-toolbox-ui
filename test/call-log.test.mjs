import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { renderClient } from '../scripts/build-client.mjs'
import { createHookRenderer } from '../test-support/hook-renderer.mjs'

const source = renderClient()
const marker = 'exports.inject = pluginInject;'
assert.equal(source.split(marker).length, 2, 'test export boundary must be unique')
const instrumented = source.replace(marker, `${marker}
exports.__callLog = {
  CallLogPanel, CallLogEntry,
  callLogMerge, callLogNormalizeEntry, callLogNormalizeInventory, callLogRequestComparisons,
  callLogComparisonText, callLogPending, callLogSearchCounts, callLogSummaryLines,
  createCallLogSummaryStore, registerCallLogFeature, EN_DICT, RU_DICT,
  setLocaleForTest(value) {
    localeActive = value;
    localeT = value === 'en' ? (key) => EN_DICT[key] ?? key
      : value === 'ru' ? (key) => RU_DICT[key] ?? EN_DICT[key] ?? key
        : null;
  },
};`)

const collect = (tree, predicate, out = []) => {
  if (tree === null || tree === undefined || typeof tree !== 'object') return out
  if (Array.isArray(tree)) {
    for (const child of tree) collect(child, predicate, out)
    return out
  }
  if (predicate(tree)) out.push(tree)
  for (const child of tree.children ?? []) collect(child, predicate, out)
  return out
}

const textOf = (tree, out = []) => {
  if (tree === null || tree === undefined || typeof tree === 'boolean') return out
  if (typeof tree === 'string' || typeof tree === 'number') {
    out.push(String(tree))
    return out
  }
  if (Array.isArray(tree)) {
    for (const child of tree) textOf(child, out)
    return out
  }
  for (const child of tree.children ?? []) textOf(child, out)
  return out
}

const allText = (tree) => textOf(tree).join(' ')

const shallowComponents = new Set()

function expand(tree) {
  if (tree === null || tree === undefined || typeof tree === 'boolean') return tree
  if (typeof tree === 'string' || typeof tree === 'number') return tree
  if (Array.isArray(tree)) return tree.map(expand)
  if (typeof tree.type === 'function' && !shallowComponents.has(tree.type)) {
    return expand(tree.type(tree.props || {}))
  }
  if (tree.children && tree.children.length > 0) {
    return { ...tree, children: tree.children.map(expand), props: { ...tree.props, children: tree.children.map(expand) } }
  }
  return tree
}

const expandedText = (tree) => allText(expand(tree))
const buttonByText = (tree, label) => collect(expand(tree), (node) => node.type === 'button' && allText(node).includes(label))[0]
const tabByText = (tree, label) => collect(expand(tree), (node) => node.type === 'button'
  && node.props.role === 'tab' && allText(node).trim() === label)[0]

async function chooseTab(fixture, label) {
  const tab = tabByText(fixture.render(), label)
  assert.ok(tab, `tab ${label} exists`)
  tab.props.onClick()
  await fixture.settle()
}

async function openEvents(fixture) {
  const rows = collect(expand(fixture.render()), node => node.type === 'details' && node.props.onToggle)
  assert.ok(rows.length)
  for (const row of rows) row.props.onToggle({ currentTarget: { open: true } })
  await fixture.settle()
}

function observable(initial) {
  let value = initial
  const listeners = new Set()
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set(next) {
      if (Object.is(value, next)) return
      value = next
      for (const listener of [...listeners]) listener()
    },
  }
}

const BASE_INVENTORY = {
  status: 'ready',
  reason: null,
  base: { actual: 2, configured: 2, items: ['read_file', 'search_files'] },
  protected: { actual: 2, configured: 4, enabled: true, items: ['list_commits', 'read_media_file'] },
}

const requestEntry = (id, overrides = {}) => ({
  id,
  kind: 'request',
  startedAt: 1000,
  observedStartedAt: null,
  endedAt: 2600,
  status: 'completed',
  active: false,
  sequence: 1,
  attempt: 1,
  turn: 1,
  step: 1,
  route: { provider: 'provider-a', model: 'model-a' },
  timingBasis: 'host',
  firstTokenMs: 600,
  firstTextState: 'present',
  firstTextMs: 700,
  totalMs: 1600,
  speed: 42.5,
  speedBasis: 'host',
  usage: {
    inputTokens: 1000,
    cacheReadTokens: 3000,
    cacheWriteTokens: 1000,
    outputTokens: 680,
    missingFields: [],
  },
  cacheHit: 0.6,
  retry: null,
  finish: { kind: 'stop', code: null },
  ...overrides,
})

const toolEntry = (id, overrides = {}) => ({
  id,
  kind: 'tool',
  startedAt: 2800,
  observedStartedAt: null,
  endedAt: 3160,
  durationMs: 360,
  status: 'succeeded',
  active: false,
  exitCode: null,
  toolName: 'find_documents',
  origin: 'native',
  protection: {
    collection: 'protected',
    managed: true,
    identityUnchanged: true,
    reused: true,
    reuseState: 'reused',
  },
  compaction: {
    decision: 'replace',
    mode: 'active',
    reason: null,
    rawBytes: 24000,
    afterBytes: 12000,
    savedBytes: 12000,
    predicted: false,
    applied: true,
  },
  recalls: [{
    selectorKind: 'selector:tail',
    outcome: 'hit',
    requestBytes: 80,
    recalledBytes: 420,
    targetResolved: true,
  }],
  search: {
    type: 'keyword',
    queryType: 'keyword',
    query: 'search wiki pages',
    queryRedacted: false,
    loaded: [
      { name: 'find_documents', identityKnown: true, callCount: 1, successCount: 1, failureCount: 0, callStatus: 'succeeded' },
      { name: 'read_text_file', identityKnown: true, callCount: 0, successCount: 0, failureCount: 0, callStatus: null },
    ],
    candidates: [{ name: 'search_issues' }],
    result: 'keyword',
    identityBasis: 'identity',
  },
  ...overrides,
})

const retentionEntry = (id, overrides = {}) => ({
  id,
  kind: 'retention',
  at: 4000,
  cause: 'capacity',
  changes: [{
    name: 'old_tool',
    from: 'base',
    to: null,
    reason: 'capacity',
  }],
  ...overrides,
})

function response(revision, entries, options = {}) {
  return {
    ok: true,
    cursor: options.cursor ?? revision,
    reset: options.reset === true,
    entries,
    inventory: options.inventory ?? BASE_INVENTORY,
    notes: options.notes ?? [],
    generatedAt: options.generatedAt ?? 5000 + revision,
  }
}

function createFixture(t, options = {}) {
  const renderer = createHookRenderer()
  const timeouts = []
  const intervals = []
  const requests = []
  const generation = observable({ id: 1 })
  const connectionState = observable('connected')
  let client
  let mounted = true
  const doc = {
    visibilityState: 'visible',
    listeners: new Map(),
    addEventListener(type, listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set())
      this.listeners.get(type).add(listener)
    },
    removeEventListener(type, listener) {
      this.listeners.get(type)?.delete(listener)
    },
    dispatch(type, event) {
      for (const listener of [...(this.listeners.get(type) || [])]) listener(event)
    },
    querySelector: () => null,
    createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
    head: { appendChild() {}, removeChild() {} },
  }
  const win = {
    innerWidth: 1024,
    innerHeight: 768,
    addEventListener() {},
    removeEventListener() {},
    __ModuleLoader__: { load(definition) { client = definition.factory(() => renderer) } },
  }
  vm.runInNewContext(instrumented, {
    console,
    document: doc,
    navigator: { onLine: true },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    AbortController,
    setInterval(fn, ms) {
      const record = { fn, ms, cancelled: false }
      intervals.push(record)
      return record
    },
    clearInterval(record) {
      if (record) record.cancelled = true
    },
    setTimeout(fn, ms) {
      const record = { fn, ms, cancelled: false, fired: false }
      timeouts.push(record)
      return record
    },
    clearTimeout(record) {
      if (record) record.cancelled = true
    },
    window: win,
  })
  const api = client.__callLog
  const store = api.createCallLogSummaryStore()
  const tab = { visible: true, signal: new AbortController().signal }
  const call = (method, payload) => {
    assert.equal(method, 'callLog')
    let resolve
    let reject
    const promise = new Promise((done, fail) => {
      resolve = done
      reject = fail
    })
    const request = { payload, resolve, reject, settled: false }
    requests.push(request)
    if (options.autoReply) {
      const reply = options.autoReply(payload, requests.length)
      if (reply instanceof Error) reject(reply)
      else resolve(reply)
      request.settled = true
    }
    return promise
  }
  const props = {
    sessionId: options.sessionId ?? 'session-A',
    call,
    callLogStore: store,
    connectionGeneration: generation,
    connectionState,
    narrow: false,
    onClose: options.onClose ?? (() => {}),
  }
  const Body = api.CallLogPanel
  const render = () => renderer.__render(Body, props)
  const settle = async (flags) => {
    await renderer.__settle(flags)
    return expand(render())
  }
  const resolve = async (index, value) => {
    const request = requests[index]
    assert.ok(request, `request ${index} exists`)
    assert.equal(request.settled, false)
    request.settled = true
    request.resolve(value)
    return settle()
  }
  const reject = async (index, error) => {
    const request = requests[index]
    assert.ok(request)
    assert.equal(request.settled, false)
    request.settled = true
    request.reject(error)
    return settle()
  }
  const firePoll = async (index) => {
    const pending = timeouts.filter((record) => !record.cancelled && !record.fired)
    const record = pending[index ?? 0]
    assert.ok(record, 'poll timer exists')
    record.fired = true
    record.fn()
    return settle()
  }
  const unmount = () => {
    renderer.__unmount(Body)
    mounted = false
  }
  t.after(() => {
    if (mounted) unmount()
    store.dispose()
  })
  return {
    api, renderer, doc, win, requests, timeouts, intervals, generation, connectionState, tab,
    store, props, render, settle, resolve, reject, firePoll, unmount,
    activeTimeouts: () => timeouts.filter((record) => !record.cancelled && !record.fired),
    activeIntervals: () => intervals.filter((record) => !record.cancelled),
  }
}

test('pure merge applies cursor deltas, reset replacement and unknown values', () => {
  const first = {
    ok: true,
    cursor: 4,
    reset: true,
    entries: [requestEntry('r1')],
    inventory: BASE_INVENTORY,
    notes: [],
    generatedAt: 10,
  }
  const initial = instrumented && (() => {
    const fixture = createFixture({ after() {} })
    return fixture.api.callLogMerge(null, first)
  })()
  assert.equal(initial.entries.length, 1)
  assert.equal(initial.cursor, 4)
  assert.equal(initial.inventory.protected.actual, 2)
  const changed = {
    ok: true,
    cursor: 6,
    reset: false,
    entries: [requestEntry('r2', { sequence: 2 })],
    inventory: {
      status: 'unknown',
      reason: 'projection-pending',
      base: { actual: null, configured: 20, items: null },
      protected: { actual: null, configured: 0, enabled: false, items: null },
    },
    notes: [],
    generatedAt: 12,
  }
  const merged = (() => {
    const fixture = createFixture({ after() {} })
    return fixture.api.callLogMerge(initial, changed)
  })()
  assert.deepEqual([...merged.entries].map((entry) => entry.id).sort(), ['r1', 'r2'])
  assert.equal(merged.cursor, 6)
  assert.equal(merged.inventory.protected.enabled, false)
  assert.equal(merged.inventory.base.actual, null)
  assert.equal(merged.inventory.status, 'unknown')
  assert.equal(merged.inventory.reason, 'projection-pending')
  const reset = (() => {
    const fixture = createFixture({ after() {} })
    return fixture.api.callLogMerge(merged, {
      cursor: 9,
      reset: true,
      entries: [toolEntry('t9')],
      inventory: BASE_INVENTORY,
      notes: [],
      generatedAt: 20,
    })
  })()
  assert.deepEqual([...reset.entries].map((entry) => entry.id), ['t9'])
  const sparse = (() => {
    const fixture = createFixture({ after() {} })
    return fixture.api.callLogNormalizeEntry(requestEntry('missing', {
      firstTokenMs: null,
      totalMs: null,
      usage: null,
      cacheHit: null,
      speed: null,
    }))
  })()
  assert.equal(sparse.firstTokenMs, null)
  assert.equal(sparse.cacheHit, null)
  assert.equal(sparse.usage.inputTokens, null)
  assert.equal(sparse.usage.cacheReadTokens, null)
  assert.equal(sparse.speed, null)
  const countFixture = createFixture({ after() {} })
  assert.deepEqual(JSON.parse(JSON.stringify(countFixture.api.callLogSearchCounts({
    loaded: [{ identityKnown: true, successCount: null, failureCount: null, callCount: null }],
    candidates: [],
  }))), { loaded: 1, candidates: 0, called: null })
  assert.deepEqual(JSON.parse(JSON.stringify(
    countFixture.api.callLogSearchCounts({ loaded: [], candidates: [] }),
  )), { loaded: 0, candidates: 0, called: 0 })
  const retentionFixture = createFixture({ after() {} })
  const retentionOnly = retentionFixture.api.callLogMerge(initial, {
    cursor: 5,
    reset: false,
    entries: [retentionEntry('ret-1')],
    inventory: BASE_INVENTORY,
    notes: [],
    generatedAt: 11,
  })
  assert.equal(retentionOnly.entries[0].kind, 'retention')
  assert.deepEqual([...retentionOnly.entries[0].changes].map((change) => change.name), ['old_tool'])
  assert.equal(retentionFixture.api.callLogPending(initial, retentionOnly).hasPending, false)
})

test('hover summary stays occupancy-only even when cached view facts exist', () => {
  const fixture = createFixture({ after() {} })
  const active = requestEntry('r-active', {
    active: true,
    status: 'waiting',
    endedAt: null,
    firstTokenMs: null,
    totalMs: null,
    route: { provider: 'magpie', model: 'nbapi/deepseek-flash' },
  })
  const lines = fixture.api.callLogSummaryLines({
    offline: false,
    generatedAt: 20,
    active,
    lastRequest: active,
    lastTool: null,
    lastSearch: null,
    inventory: fixture.api.callLogNormalizeInventory(BASE_INVENTORY),
  })
  assert.deepEqual(JSON.parse(JSON.stringify(lines)), [
    { key: 'base', label: '基础保留', count: '2/2', capacity: '100%' },
    { key: 'protected', label: '额外保护', count: '2/4', capacity: '50%' },
  ])
})

test('backend search/protection/compaction/recall shapes normalize strictly', () => {
  const fixture = createFixture({ after() {} })
  const entry = fixture.api.callLogNormalizeEntry(toolEntry('backend-shape', {
    search: {
      query: 'secret token',
      queryOmittedReason: 'privacy-redacted',
      queryType: 'named',
      loaded: [
        { name: 'find_documents', identityKnown: true, callCount: 1, successCount: 1, failureCount: 0, callStatus: 'succeeded' },
        { name: 'search_issues', identityKnown: true, callCount: 1, successCount: 0, failureCount: 1, callStatus: 'failed' },
      ],
      candidates: [{ name: 'read_text_file' }],
      type: 'named',
      result: 'exact',
      identityBasis: 'exact-identity',
    },
    compaction: {
      decision: 'shadow-replace',
      mode: 'shadow',
      rawBytes: 1000,
      afterBytes: 600,
      savedBytes: 400,
      predicted: true,
      applied: false,
      reason: 'shadow-mode',
    },
  }))
  assert.equal(entry.search.query, null)
  assert.equal(entry.search.queryOmittedReason, 'privacy-redacted')
  assert.equal(entry.search.loaded[0].successCount, 1)
  assert.equal(entry.search.loaded[1].callStatus, 'failed')
  assert.deepEqual({ ...fixture.api.callLogSearchCounts(entry.search) }, { loaded: 2, candidates: 1, called: 1 })
  assert.equal(entry.protection.reused, true)
  assert.equal(entry.protection.collection, 'protected')
  assert.equal(entry.compaction.predicted, true)
  assert.equal(entry.compaction.rawBytes, 1000)
  assert.equal(entry.exitCode, null)
  assert.equal(entry.recalls[0].requestBytes, 80)
  assert.equal(entry.recalls[0].targetResolved, true)
})

test('request comparison uses only adjacent requests with identical route and host timing', () => {
  const fixture = createFixture({ after() {} })
  const entries = [
    requestEntry('r1', { order: 1, sequence: 1, firstTokenMs: 1000 }),
    requestEntry('r2', { order: 2, sequence: 2, firstTokenMs: 1800 }),
    requestEntry('r3', { order: 3, sequence: 3, route: { provider: 'provider-b', model: 'model-b' }, firstTokenMs: 500 }),
    requestEntry('r4', { order: 4, sequence: 4, route: { provider: 'provider-b', model: 'model-b' }, timingBasis: 'observed', firstTokenMs: 900 }),
    requestEntry('r5', { order: 5, sequence: 5, route: { provider: 'provider-b', model: 'model-b' }, timingBasis: 'host', firstTokenMs: 700 }),
    requestEntry('r6', { order: 6, sequence: 6, route: { provider: 'provider-b', model: 'model-b' }, timingBasis: 'host', firstTokenMs: 400 }),
  ]
  const compared = fixture.api.callLogRequestComparisons(entries)
  assert.equal(compared.get('r1'), undefined)
  assert.equal(compared.get('r2'), 800)
  assert.equal(compared.get('r3'), undefined)
  assert.equal(compared.get('r4'), undefined)
  assert.equal(compared.get('r5'), undefined, 'adjacent previous was local timing, so no cross-gap comparison')
  assert.equal(compared.get('r6'), -300)
  assert.equal(fixture.api.callLogComparisonText(800), '首 Token 较同路由上次 +800 ms')
  assert.equal(fixture.api.callLogComparisonText(-300), '首 Token 较同路由上次 −300 ms')
})

test('latest request stays ahead of newer tools, with distinct first text and token and lazy details', async t => {
  const fixture = createFixture(t)
  fixture.render()
  await fixture.settle()
  const rows = [
    requestEntry('r9', { sequence: 9, route: { model: 'older' } }),
    requestEntry('r10', { sequence: 10 }),
    toolEntry('t1', { search: null }),
  ]
  await fixture.resolve(0, response(3, rows, { reset: true }))
  const tree = expand(fixture.render())
  const events = collect(tree, node => node.type === 'details')
  assert.equal(events.length, 3)
  assert.match(allText(events[0]), /model-a/)
  assert.match(allText(events[0]), /首字\s+700 ms/)
  assert.match(allText(events[0]), /首 Token\s+600 ms/)
  assert.match(allText(events[0]), /缓存\s+60%/)
  assert.match(allText(events[1]), /耗时\s+360 ms/)
  assert.doesNotMatch(allText(tree), /计时口径|配对依据|原始 \/ 最终/)
  const filter = buttonByText(fixture.render(), '只看请求')
  filter.props.onClick()
  await fixture.settle()
  assert.doesNotMatch(expandedText(fixture.render()), /find_documents/)
  assert.match(expandedText(fixture.render()), /older/)
  assert.equal(fixture.requests[0].payload.includeInventory, false)
  await chooseTab(fixture, '工具')
  assert.equal(fixture.requests.at(-1).payload.includeInventory, true)
  assert.equal(fixture.requests.at(-1).payload.cursor, 3)
})

test('empty deltas reuse rows and idle polling backs off until activity resumes', async t => {
  const fixture = createFixture(t)
  const view = fixture.api.callLogMerge(null, response(1, [requestEntry('r1')]))
  const next = fixture.api.callLogMerge(view, response(1, []))
  assert.equal(next.entries, view.entries)
  fixture.render()
  await fixture.settle()
  await fixture.resolve(0, response(1, [requestEntry('r1')], { reset: true }))
  const initialDelay = fixture.activeTimeouts()[0].ms
  for (let i = 1; i <= 3; i++) {
    await fixture.firePoll()
    await fixture.resolve(i, response(1, []))
  }
  assert.ok(fixture.activeTimeouts()[0].ms > initialDelay)
  await fixture.firePoll()
  await fixture.resolve(4, response(2, [toolEntry('t1', { active: true, status: 'running', search: null })]))
  assert.equal(fixture.activeTimeouts()[0].ms, initialDelay)
})

test('tab body renders real request, search, protection, compaction and recall data', async (t) => {
  const searchTool = toolEntry('t-search', {
    toolName: 'tool_search',
    protection: null,
    compaction: null,
    recalls: null,
  })
  const initial = response(11, [requestEntry('r1'), toolEntry('t1', { search: null, exitCode: 1 }), searchTool], {
    reset: true,
  })
  const fixture = createFixture(t, { autoReply: () => initial })
  fixture.render()
  await fixture.settle()
  await openEvents(fixture)
  const tree = expand(fixture.render())
  const text = allText(tree)
  assert.match(text, /provider-a model-a/)
  assert.doesNotMatch(text, /模型请求 \d+/)
  assert.match(text, /首 Token\s+600 ms/)
  assert.match(text, /缓存\s+60%/)
  assert.match(text, /find_documents/)
  assert.match(text, /保护复用/)
  assert.match(text, /退出码 1/)
  assert.equal((text.match(/退出码 1/g) || []).length, 1, 'exit code is shown once in the row, not repeated in details')
  const exitPill = collect(tree, (node) => node.type === 'span' && allText(node) === '退出码 1')[0]
  assert.match(exitPill.props.className, /warn/)
  assert.match(text, /已精简/)
  assert.match(text, /回读成功|尾部范围/)
  const tabs = collect(tree, (node) => node.props?.role === 'tab')
  assert.deepEqual(tabs.map((node) => allText(node).trim()), ['调用日志', '工具'])
  assert.equal(tabs[0].props['aria-selected'], true)
  assert.equal(tabs[1].props['aria-selected'], false)
  assert.equal(tabs[0].props.tabIndex, 0)
  assert.equal(tabs[1].props.tabIndex, -1)
  const requestDetails = collect(tree, (node) => node.type === 'details' && allText(expand(node)).includes('model-a'))[0]
  assert.ok(requestDetails)
  const requestSummary = allText(expand(requestDetails.children[0]))
  assert.match(requestSummary, /总耗时\s+1\.6 s/)
  assert.match(requestSummary, /首 Token\s+600 ms/)
  assert.match(requestSummary, /输入\s+5\.0K/)
  assert.match(requestSummary, /输出\s+680/)
  assert.match(requestSummary, /缓存\s+60%/)
  assert.match(requestSummary, /速度\s+42\.5 tok\/s/)
  const toolDetails = collect(tree, (node) => node.type === 'details'
    && String(node.props?.className || '').includes('dsh-call-log-event tool')
    && allText(expand(node)).includes('find_documents'))[0]
  const toolSummary = allText(expand(toolDetails.children[0]))
  assert.match(toolSummary, /耗时\s+360 ms/)
  assert.match(toolSummary, /精简\s+23\.4 KB → 11\.7 KB/)
  assert.match(toolSummary, /回读次数\s+1/)
  const detail = allText(expand(requestDetails))
  assert.match(detail, /首个可见文字 700 ms/)
  assert.match(detail, /provider-a \/ model-a/)
  assert.match(detail, /缓存读: 3\.0K/)
  assert.match(detail, /缓存写: 1\.0K/)
  assert.match(detail, /输入: 5\.0K/)
  assert.match(detail, /速度 42\.5 tok\/s · 首 Token 后/)

  let prevented = false
  let focusedTab = null
  tabs[0].props.onKeyDown({
    key: 'ArrowRight',
    preventDefault() { prevented = true },
    currentTarget: {
      parentElement: {
        querySelectorAll: () => [{ focus: () => { focusedTab = 'calls' } }, { focus: () => { focusedTab = 'tools' } }],
      },
    },
  })
  await fixture.settle()
  assert.equal(prevented, true)
  assert.equal(focusedTab, 'tools')
  const toolsText = expandedText(fixture.render())
  assert.match(toolsText, /基础保留\s+2\/2 read_file search_files/)
  assert.match(toolsText, /额外保护\s+2\/4 list_commits read_media_file/)
  assert.match(toolsText, /工具搜索/)
  assert.match(toolsText, /search wiki pages/)
  assert.match(toolsText, /耗时\s+360 ms/)
  assert.match(toolsText, /加载\s+2 候选\s+1 随后成功调用\s+1/)
  assert.match(toolsText, /暂无移出记录/)
  assert.doesNotMatch(toolsText, /部分字段未记录|回读成本未知/)
})

test('missing request fields get specific expanded explanations without noisy list copy', async (t) => {
  const missing = requestEntry('r-missing', {
    firstTokenMs: null,
    totalMs: null,
    cacheHit: null,
    speed: null,
    speedBasis: null,
    route: null,
    firstTextMs: null,
    firstTextState: 'present',
    timingBasis: 'unknown',
    usage: { inputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, outputTokens: null },
  })
  const fixture = createFixture(t, { autoReply: () => response(1, [missing], { reset: true }) })
  fixture.render()
  await fixture.settle()
  await openEvents(fixture)
  const tree = expand(fixture.render())
  const details = collect(tree, (node) => node.type === 'details')[0]
  const summary = allText(expand(details.children[0]))
  const body = allText(expand(details))
  assert.doesNotMatch(summary, /缓存|总耗时|部分字段/)
  assert.match(summary, /模型调用/)
  assert.match(body, /无缓存数据/)
  assert.match(body, /无输出用量/)
  assert.match(body, /无计时数据/)
  assert.match(body, /首个可见文字\s+未知/)
  assert.doesNotMatch(allText(tree), /部分字段未记录/)

  const live = requestEntry('r-live', {
    active: true,
    status: 'waiting',
    endedAt: null,
    firstTokenMs: null,
    totalMs: null,
    cacheHit: null,
    speed: null,
    speedBasis: null,
    firstTextMs: null,
    firstTextState: 'pending',
    timingBasis: 'observed',
    usage: { inputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, outputTokens: null },
  })
  const liveFixture = createFixture(t, { autoReply: () => response(1, [live], { reset: true }) })
  liveFixture.render()
  await liveFixture.settle()
  await openEvents(liveFixture)
  const liveBody = allText(expand(collect(expand(liveFixture.render()), (node) => node.type === 'details')[0]))
  assert.match(liveBody, /本地观察/)
  assert.doesNotMatch(liveBody, /无计时数据/)
})

test('partial cache evidence stays explicit in the collapsed log row instead of becoming zero', async (t) => {
  const partial = requestEntry('r-partial-cache', {
    route: { provider: 'magpie', model: 'nbapi/deepseek-flash' },
    cacheHit: null,
    usage: {
      inputTokens: 286,
      cacheReadTokens: 18900,
      cacheWriteTokens: null,
      outputTokens: 7,
      missingFields: ['cacheWriteTokens'],
    },
  })
  const fixture = createFixture(t, { autoReply: () => response(1, [partial], { reset: true }) })
  fixture.render()
  await fixture.settle()
  const row = collect(expand(fixture.render()), (node) => node.type === 'details')[0]
  const summary = allText(expand(row.children[0]))
  assert.match(summary, /magpie nbapi\/deepseek-flash/)
  assert.match(summary, /输入\s+19\.2K/)
  assert.match(summary, /缓存读\s+18\.9K/)
  assert.match(summary, /输出\s+7/)
  assert.doesNotMatch(summary, /缓存\s+\d+%|未缓存输入|缓存写\s+0/)
})

test('inventory explains live tools, previews six names, expands the rest, and handles empty/off/unknown', async (t) => {
  const names = Array.from({ length: 8 }, (_, index) => `tool_${index + 1}`)
  const inventory = {
    status: 'ready',
    reason: null,
    base: { actual: 8, configured: 20, items: names },
    protected: { actual: 0, configured: 0, enabled: false, items: [] },
  }
  const fixture = createFixture(t, { autoReply: () => response(1, [], { reset: true, inventory }) })
  fixture.render()
  await fixture.settle()
  await chooseTab(fixture, '工具')
  const text = expandedText(fixture.render())
  assert.match(text, /基础保留\s+8\/20/)
  assert.match(text, /tool_1 tool_2 tool_3 tool_4 tool_5 tool_6/)
  assert.match(text, /还有 2 个，查看全部/)
  assert.match(text, /tool_7 tool_8/)
  assert.match(text, /额外保护\s+0\/0/)
  assert.match(text, /额外保护已关闭/)
  assert.deepEqual([...collect(expand(fixture.render()), (node) => node.props?.role === 'tab')].map(allText), ['调用日志', '工具'])

  const unknown = createFixture(t, {
    autoReply: () => response(1, [], {
      reset: true,
      inventory: {
        status: 'unknown',
        reason: null,
        base: { actual: null, configured: 20, items: null },
        protected: { actual: null, configured: 4, enabled: true, items: null },
      },
    }),
  })
  unknown.render()
  await unknown.settle()
  await chooseTab(unknown, '工具')
  const unknownText = expandedText(unknown.render())
  assert.match(unknownText, /名单不可用 原因未知/)
  assert.doesNotMatch(unknownText, /暂无已发现工具|暂无受保护工具/)

  const empty = createFixture(t, {
    autoReply: () => response(1, [], {
      reset: true,
      inventory: {
        status: 'ready',
        reason: null,
        base: { actual: 0, configured: 20, items: [] },
        protected: { actual: 0, configured: 4, enabled: true, items: [] },
      },
    }),
  })
  empty.render()
  await empty.settle()
  await chooseTab(empty, '工具')
  const emptyText = expandedText(empty.render())
  assert.match(emptyText, /暂无已发现工具/)
  assert.match(emptyText, /暂无受保护工具/)

  const protectedFixture = createFixture(t, {
    autoReply: () => response(1, [], {
      reset: true,
      inventory: {
        status: 'ready',
        reason: null,
        base: { actual: 23, configured: 20, items: ['base_tool'] },
        protected: {
          actual: 3,
          configured: 2,
          enabled: true,
          items: [
            { name: 'kept_twice', reuseCount: 2, lastUsedAt: 3600000 },
            { name: 'seen_zero', reuseCount: 0, lastUsedAt: null },
            { name: 'unknown_reuse', reuseCount: null, lastUsedAt: null },
          ],
        },
      },
    }),
  })
  protectedFixture.render()
  await protectedFixture.settle()
  await chooseTab(protectedFixture, '工具')
  const protectedText = expandedText(protectedFixture.render())
  assert.match(protectedText, /基础保留\s+23\/20/)
  assert.match(protectedText, /本批交付暂时超过保留上限/)
  assert.match(protectedText, /额外保护\s+3\/2/)
  assert.match(protectedText, /kept_twice/)
  assert.match(protectedText, /保护复用 2 次/)
  assert.equal((protectedText.match(/保护复用/g) || []).length, 1, 'zero/unknown reuse is not rendered as confirmed zero')
})

test('long protected inventory stays collapsed after six visible tools', async (t) => {
  const items = Array.from({ length: 8 }, (_, index) => ({
    name: `protected_${index + 1}`,
    reuseCount: index === 0 ? 3 : 0,
    lastUsedAt: null,
  }))
  const fixture = createFixture(t, {
    autoReply: () => response(1, [], {
      reset: true,
      inventory: {
        status: 'ready',
        reason: null,
        base: { actual: 0, configured: 20, items: [] },
        protected: { actual: 8, configured: 8, enabled: true, items },
      },
    }),
  })
  fixture.render()
  await fixture.settle()
  await chooseTab(fixture, '工具')
  const text = expandedText(fixture.render())
  assert.match(text, /protected_1/)
  assert.match(text, /protected_6/)
  assert.match(text, /还有 2 个，查看全部/)
  assert.match(text, /protected_8/)
  assert.match(text, /保护复用 3 次/)
})

test('historical search follow-up counts stay unknown and redaction notes are localized', async (t) => {
  const search = toolEntry('search-historical', {
    search: {
      type: 'keyword',
      query: 'select:alpha',
      queryOmittedReason: null,
      loaded: [{
        name: 'alpha',
        identityKnown: true,
        callCount: null,
        successCount: null,
        failureCount: null,
        callStatus: null,
      }],
      candidates: [{ name: 'beta' }],
      result: 'keyword',
      identityBasis: 'identity',
    },
  })
  const fixture = createFixture(t, {
    autoReply: () => response(1, [search], { reset: true, notes: ['search-redacted'] }),
  })
  fixture.render()
  await fixture.settle()
  await chooseTab(fixture, '工具')
  await openEvents(fixture)
  const text = expandedText(fixture.render())
  assert.match(text, /部分搜索词已省略/)
  assert.match(text, /后续调用未观察/)
  assert.doesNotMatch(text, /随后成功调用\s+0/)
  assert.doesNotMatch(text, /成功 0 · 失败 0/)
})

test('search, retention and timeline are independent sections with explicit empty and change records', async (t) => {
  const withChange = createFixture(t, {
    autoReply: () => response(1, [requestEntry('r1'), retentionEntry('ret-1')], { reset: true }),
  })
  withChange.render()
  await withChange.settle()
  const callsText = expandedText(withChange.render())
  assert.match(callsText, /model-a/)
  assert.doesNotMatch(callsText, /old_tool|暂无搜索记录/)
  await chooseTab(withChange, '工具')
  const toolsText = expandedText(withChange.render())
  assert.match(toolsText, /暂无搜索记录/)
  assert.match(toolsText, /淘汰\/移出记录/)
  assert.match(toolsText, /old_tool 基础保留 → 移出/)
  assert.doesNotMatch(toolsText, /model-a/)

  const empty = createFixture(t, { autoReply: () => response(1, [], { reset: true }) })
  empty.render()
  await empty.settle()
  assert.match(expandedText(empty.render()), /暂无调用记录/)
  await chooseTab(empty, '工具')
  const emptyTools = expandedText(empty.render())
  assert.match(emptyTools, /暂无搜索记录/)
  assert.match(emptyTools, /暂无移出记录/)
})

test('session switch hides old data and a new connection retains a labelled snapshot until fresh data', async (t) => {
  const fixture = createFixture(t)
  fixture.render()
  await fixture.settle()
  assert.equal(fixture.requests.length, 1)
  assert.equal(fixture.requests[0].payload.sessionId, 'session-A')
  assert.equal(fixture.requests[0].payload.cursor, null)

  fixture.props.sessionId = 'session-B'
  fixture.render()
  await fixture.settle()
  assert.equal(fixture.requests.length, 2)
  assert.equal(fixture.requests[1].payload.sessionId, 'session-B')
  assert.equal(allText(expand(fixture.render())).includes('A-only'), false)

  await fixture.resolve(1, response(2, [requestEntry('r-b', { order: 1, sequence: 1 })], { reset: true }))
  assert.match(allText(expand(fixture.render())), /model-a/)
  await fixture.resolve(0, response(1, [requestEntry('r-a', {
    order: 1,
    sequence: 1,
    route: { provider: 'A-only', model: 'A-only' },
  })], { reset: true }))
  const afterLate = allText(expand(fixture.render()))
  assert.doesNotMatch(afterLate, /A-only/)
  assert.match(afterLate, /model-a/)

  fixture.generation.set({ id: 2 })
  await fixture.settle()
  assert.equal(fixture.requests.length, 3, 'new connection generation starts a fresh read')
  assert.equal(fixture.requests[2].payload.cursor, null)
  const retained = allText(expand(fixture.render()))
  assert.match(retained, /读取中/)
  assert.match(retained, /model-a/)
  await fixture.resolve(2, response(5, [toolEntry('t-new', { search: null })], { reset: true }))
  const replaced = allText(expand(fixture.render()))
  assert.match(replaced, /find_documents/)
  assert.doesNotMatch(replaced, /model-a/)
})

test('failure shows disconnected stale snapshot, stops timers, and recovers on retry', async (t) => {
  const fixture = createFixture(t)
  fixture.render()
  await fixture.settle()
  await fixture.resolve(0, response(3, [requestEntry('r-active', {
    order: 5,
    sequence: 1,
    status: 'waiting',
    phase: 'waiting-first-token',
    active: true,
    endedAt: null,
    totalMs: null,
    firstTokenMs: null,
  })], { reset: true }))
  assert.ok(fixture.activeIntervals().length >= 1, 'active request starts local observation ticker')
  assert.ok(fixture.activeTimeouts().length >= 1, 'poll timer is scheduled')

  await fixture.firePoll()
  await fixture.reject(fixture.requests.length - 1, new Error('offline'))
  const failedText = expandedText(fixture.render())
  assert.match(failedText, /已断开，仅显示上次快照/)
  assert.match(failedText, /已断开/)
  assert.equal(fixture.activeIntervals().length, 0, 'failure stops local timing')
  assert.equal(fixture.activeTimeouts().length, 0, 'failure stops polling until retry/reconnect')

  const retry = buttonByText(fixture.render(), '重试')
  assert.ok(retry)
  retry.props.onClick()
  await fixture.settle()
  assert.equal(fixture.requests.length, 3)
  assert.equal(fixture.requests[2].payload.cursor, 3)
  await fixture.resolve(2, response(4, [requestEntry('r-done', {
    order: 6,
    sequence: 2,
    route: { provider: 'provider-done', model: 'model-done' },
  })], { reset: false }))
  const recovered = expandedText(fixture.render())
  assert.doesNotMatch(recovered, /仅显示上次快照/)
  assert.match(recovered, /model-done/)
})

test('a transport drop that rotates the connection generation keeps the last snapshot offline', async (t) => {
  const fixture = createFixture(t)
  fixture.render()
  await fixture.settle()
  await fixture.resolve(0, response(3, [requestEntry('r-before-drop')], { reset: true }))
  assert.match(allText(expand(fixture.render())), /model-a/)

  fixture.connectionState.set('disconnected')
  fixture.generation.set({ id: 2 })
  await fixture.settle()
  const offline = allText(expand(fixture.render()))
  assert.match(offline, /已断开，仅显示上次快照/)
  assert.match(offline, /model-a/)
  assert.equal(fixture.requests.length, 1, 'offline generation change does not issue a request')
  assert.equal(fixture.activeTimeouts().length, 0)

  fixture.connectionState.set('connected')
  await fixture.settle()
  assert.equal(fixture.requests.length, 2)
  assert.equal(fixture.requests[1].payload.cursor, null)
  assert.match(allText(expand(fixture.render())), /读取中/)
  assert.match(allText(expand(fixture.render())), /model-a/)
  await fixture.resolve(1, response(4, [toolEntry('t-fresh', { search: null })], { reset: true }))
  const fresh = allText(expand(fixture.render()))
  assert.match(fresh, /find_documents/)
  assert.doesNotMatch(fresh, /model-a/)
})

test('hidden document stops requests and timers; becoming visible resumes with cursor', async (t) => {
  const fixture = createFixture(t)
  fixture.render()
  await fixture.settle()
  await fixture.resolve(0, response(7, [requestEntry('r1')], { reset: true }))
  assert.equal(fixture.activeTimeouts().length, 1)
  fixture.doc.visibilityState = 'hidden'
  fixture.doc.dispatch('visibilitychange')
  await fixture.settle()
  assert.equal(fixture.activeTimeouts().length, 0)
  const before = fixture.requests.length
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(fixture.requests.length, before)
  fixture.doc.visibilityState = 'visible'
  fixture.doc.dispatch('visibilitychange')
  await fixture.settle()
  assert.equal(fixture.requests.length, before + 1)
  assert.equal(fixture.requests.at(-1).payload.cursor, 7)
})

test('cursor reset replaces old entries and pause buffers live updates until resume', async (t) => {
  const fixture = createFixture(t)
  fixture.render()
  await fixture.settle()
  await fixture.resolve(0, response(1, [requestEntry('r-old', { order: 1 })], { reset: true }))
  let tree = expand(fixture.render())
  assert.match(allText(tree), /model-a/)

  await fixture.firePoll()
  await fixture.resolve(1, {
    ok: true,
    cursor: 9,
    reset: true,
    entries: [requestEntry('r-reset', { order: 1, sequence: 1, firstTokenMs: 1200 })],
    inventory: BASE_INVENTORY,
    notes: [],
    generatedAt: 110,
  })
  tree = expand(fixture.render())
  assert.match(allText(tree), /首 Token\s+1\.2 s|首 Token\s+1200 ms/)

  const pause = buttonByText(fixture.render(), '暂停更新')
  assert.ok(pause)
  pause.props.onClick()
  await fixture.settle()
  await fixture.firePoll()
  await fixture.resolve(2, response(103, [
    requestEntry('r-reset', { order: 1, sequence: 1, firstTokenMs: 1200 }),
    requestEntry('r-new', {
      order: 2,
      sequence: 2,
      firstTokenMs: 500,
      route: { provider: 'provider-new', model: 'model-new' },
    }),
  ], { reset: false, inventory: BASE_INVENTORY }))
  const pausedTree = expand(fixture.render())
  const pausedText = allText(pausedTree)
  assert.doesNotMatch(pausedText, /model-new/)
  assert.match(pausedText, /1 条新记录 · 点击查看/)
  const pending = buttonByText(fixture.render(), '1 条新记录 · 点击查看')
  assert.ok(pending)
  pending.props.onClick()
  await fixture.settle()
  const resumedText = expandedText(fixture.render())
  assert.match(resumedText, /model-new/)
})

test('scrolling away keeps the old viewport and a click merges pending records at the top', async (t) => {
  const fixture = createFixture(t)
  fixture.render()
  await fixture.settle()
  await fixture.resolve(0, response(20, [requestEntry('r1')], { reset: true }))
  const scroller = collect(expand(fixture.render()), (node) => String(node.props?.className || '').includes('dsh-call-log-scroll'))[0]
  const dom = { scrollTop: 60 }
  scroller.props.ref.current = dom
  scroller.props.onScroll()
  await fixture.firePoll()
  await fixture.resolve(1, response(21, [
    requestEntry('r1'),
    requestEntry('r2', {
      order: 2,
      sequence: 2,
      route: { provider: 'provider-two', model: 'model-two' },
    }),
  ], { reset: false }))
  const beforeClick = expandedText(fixture.render())
  assert.doesNotMatch(beforeClick, /model-two/)
  assert.match(beforeClick, /1 条新记录 · 点击查看/)
  buttonByText(fixture.render(), '1 条新记录 · 点击查看').props.onClick()
  await fixture.settle()
  assert.match(expandedText(fixture.render()), /model-two/)
  assert.equal(dom.scrollTop, 0)
})

const tipRows = tip => tip.children.map(row => [row.textContent, row.children[0]?.textContent].filter(Boolean).join(' '))

test('single icon entry portals a panel, refreshes cached hover data, and restores focus', async (t) => {
  const renderer = createHookRenderer()
  let client
  const bodyChildren = []
  const documentBody = { appendChild(child) { bodyChildren.push(child) } }
  const portals = []
  const createPortal = (node, container) => {
    portals.push({ node, container })
    return { portal: true, node }
  }
  const makeElement = (tag) => ({
    tag,
    id: '',
    className: '',
    style: {},
    children: [],
    setAttribute() {},
    appendChild(child) { this.children.push(child) },
    remove() {
      const index = bodyChildren.indexOf(this)
      if (index >= 0) bodyChildren.splice(index, 1)
    },
  })
  const win = {
    innerWidth: 1024, innerHeight: 768,
    addEventListener() {}, removeEventListener() {},
    __ModuleLoader__: {
      load(definition) {
        client = definition.factory((name) => name === 'react-dom' ? { createPortal } : renderer)
      },
    },
  }
  vm.runInNewContext(instrumented, {
    console,
    document: {
      visibilityState: 'visible',
      body: documentBody,
      createElement: makeElement,
      addEventListener() {},
      removeEventListener() {},
    },
    navigator: { onLine: true },
    setInterval, clearInterval, setTimeout, clearTimeout, AbortController,
    window: win,
  })
  const api = client.__callLog
  const store = api.createCallLogSummaryStore()
  const generation = observable({ id: 9 })
  const connectionState = observable('connected')
  const callCalls = []
  let resolveSummary
  const summaryPromise = new Promise((resolve) => { resolveSummary = resolve })
  const call = async (method, payload) => {
    callCalls.push({ method, payload })
    if (payload.summary === true) return summaryPromise
    return { ok: true, cursor: 1, reset: true, entries: [], inventory: BASE_INVENTORY, notes: [], generatedAt: 11 }
  }
  const props = {
    call,
    callLogStore: store,
    connectionGeneration: generation,
    connectionState,
    sessionId: 'session-X',
  }
  store.set('session-X', generation.getSnapshot(), {
    offline: false,
    generatedAt: 10,
    active: null,
    lastRequest: requestEntry('r1', { firstTokenMs: 720 }),
    lastSearch: toolEntry('t1'),
    inventory: api.callLogNormalizeInventory(BASE_INVENTORY),
  })
  const cached = store.get('session-X', generation.getSnapshot())
  assert.equal('lastRequest' in cached, false)
  assert.equal('lastSearch' in cached, false)
  assert.equal('items' in cached.inventory.base, false)
  const Component = api.CallLogEntry
  renderer.__render(Component, props)
  await renderer.__settle()
  let tree = expand(renderer.__render(Component, props))
  let button = collect(tree, (node) => node.type === 'button')[0]
  assert.equal(button.props['aria-label'], '查看当前会话的调用记录')
  assert.equal(button.props.title, '调用记录')
  assert.equal(button.children.length, 1, 'single entry renders only its icon')
  button.props.onMouseEnter()
  await renderer.__settle()
  tree = expand(renderer.__render(Component, props))
  let tip = bodyChildren.find((node) => node.className === 'dsh-call-log-tip')
  assert.ok(tip, 'tooltip is portalled to document.body')
  assert.deepEqual(tipRows(tip), ['上次快照', '基础保留 2/2', '额外保护 2/4'])
  assert.doesNotMatch(tip.children.map((node) => node.textContent).join(' '), /最近请求/)
  assert.deepEqual(JSON.parse(JSON.stringify(callCalls)), [
    { method: 'callLog', payload: { sessionId: 'session-X', summary: true } },
  ])
  resolveSummary({
    summary: true,
    inventory: {
      status: 'ready',
      reason: null,
      base: { actual: 3, configured: 10, items: ['a', 'b', 'c'] },
      protected: { actual: 2, configured: 4, enabled: true, items: ['d', 'e'] },
    },
    generatedAt: 12,
  })
  await renderer.__settle()
  tree = expand(renderer.__render(Component, props))
  tip = bodyChildren.find((node) => node.className === 'dsh-call-log-tip')
  assert.deepEqual(tipRows(tip), ['基础保留 3/10', '额外保护 2/4'])
  assert.deepEqual(tip.children.map(row => row.children[1].children[0].style.width), ['30%', '50%'])
  assert.equal(portals.length, 0)
  connectionState.set('disconnected')
  await renderer.__settle()
  tree = expand(renderer.__render(Component, props))
  const offlineTip = bodyChildren.find((node) => node.className === 'dsh-call-log-tip')
  assert.ok(offlineTip)
  assert.match(offlineTip.children[0].textContent, /^已断开 · 上次更新 /)
  assert.deepEqual(tipRows(offlineTip).slice(1), ['上次快照', '基础保留 3/10', '额外保护 2/4'])
  assert.doesNotMatch(offlineTip.children.map((node) => node.textContent).join(' '), /最近请求/)
  connectionState.set('connected')
  await renderer.__settle()
  tree = expand(renderer.__render(Component, props))
  const reconnectedTip = bodyChildren.find((node) => node.className === 'dsh-call-log-tip')
  assert.deepEqual(tipRows(reconnectedTip), ['基础保留 3/10', '额外保护 2/4'])
  button = collect(tree, (node) => node.type === 'button')[0]
  const focused = []
  button.props.ref.current = { focus() { focused.push('entry'); button.props.onFocus() } }
  const callsBeforeOpen = callCalls.length
  button.props.onClick()
  await renderer.__settle()
  assert.equal(portals.length, 1)
  assert.equal(portals[0].container, documentBody)
  const fragment = portals[0].node
  const mask = fragment.children[0]
  const panel = fragment.children[1]
  assert.equal(panel.type, api.CallLogPanel)
  assert.equal(panel.props.sessionId, 'session-X')
  assert.equal(panel.props.narrow, false)
  mask.props.onClick()
  await renderer.__settle()
  assert.deepEqual(focused, ['entry'])
  assert.equal(callCalls.length, callsBeforeOpen, 'focus restoration must not start another hover read')
  assert.equal(bodyChildren.length, 0, 'focus restoration leaves the tooltip dismissed')
  renderer.__unmount(Component)
  store.dispose()
  t.after(() => {})
})

test('hover/focus fetches only a lightweight inventory summary, reports unavailable lists, and retries on next focus', async (t) => {
  const renderer = createHookRenderer()
  let client
  const bodyChildren = []
  const makeElement = (tag) => ({
    tag,
    id: '',
    className: '',
    style: {},
    children: [],
    setAttribute() {},
    appendChild(child) { this.children.push(child) },
    remove() {
      const index = bodyChildren.indexOf(this)
      if (index >= 0) bodyChildren.splice(index, 1)
    },
  })
  const documentBody = { appendChild(child) { bodyChildren.push(child) } }
  const win = {
    innerWidth: 1024,
    innerHeight: 768,
    addEventListener() {},
    removeEventListener() {},
    __ModuleLoader__: { load(definition) { client = definition.factory(() => renderer) } },
  }
  vm.runInNewContext(instrumented, {
    console,
    document: {
      visibilityState: 'visible',
      body: documentBody,
      createElement: makeElement,
      addEventListener() {},
      removeEventListener() {},
    },
    navigator: { onLine: true },
    setInterval, clearInterval, setTimeout, clearTimeout, AbortController,
    window: win,
  })
  const api = client.__callLog
  const store = api.createCallLogSummaryStore()
  const generation = observable({ id: 2 })
  const calls = []
  const props = {
    call: async (method, payload) => {
      calls.push({ method, payload })
      return {
        summary: true,
        inventory: {
          status: 'ready',
          reason: null,
          base: { actual: 3, configured: 10, items: ['a', 'b', 'c'] },
          protected: { actual: 0, configured: 0, enabled: false, items: [] },
        },
        generatedAt: 42,
      }
    },
    callLogStore: store,
    connectionGeneration: generation,
    connectionState: observable('connected'),
    sessionId: 'session-summary',
  }
  const Component = api.CallLogEntry
  renderer.__render(Component, props)
  await renderer.__settle()
  let tree = expand(renderer.__render(Component, props))
  let button = collect(tree, (node) => node.type === 'button')[0]
  button.props.onMouseEnter()
  await renderer.__settle()
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ method: 'callLog', payload: { sessionId: 'session-summary', summary: true } }])
  const tip = bodyChildren.find((node) => node.className === 'dsh-call-log-tip')
  assert.ok(tip)
  assert.deepEqual(tipRows(tip), ['基础保留 3/10', '额外保护 0/0'])
  assert.equal(tip.children[1].children[1].children.length, 0, 'disabled capacity has no fill')
  tree = expand(renderer.__render(Component, props))
  button = collect(tree, (node) => node.type === 'button')[0]
  button.props.onMouseLeave()
  await renderer.__settle()
  tree = expand(renderer.__render(Component, props))
  button = collect(tree, (node) => node.type === 'button')[0]
  button.props.onFocus()
  await renderer.__settle()
  assert.equal(calls.length, 2, 'a new hover/focus entry refreshes the lightweight summary once')
  renderer.__unmount(Component)

  let failCalls = 0
  const failProps = {
    ...props,
    sessionId: 'session-fail',
    call: async () => { failCalls += 1; throw new Error('offline') },
  }
  renderer.__render(Component, failProps)
  await renderer.__settle()
  tree = expand(renderer.__render(Component, failProps))
  button = collect(tree, (node) => node.type === 'button')[0]
  button.props.onFocus()
  await renderer.__settle()
  assert.equal(failCalls, 1)
  const failedTip = bodyChildren.find((node) => node.className === 'dsh-call-log-tip')
  assert.ok(failedTip, 'summary failure is shown instead of swallowed')
  assert.match(failedTip.children.map((node) => node.textContent).join(' '), /当前名单不可用/)
  tree = expand(renderer.__render(Component, failProps))
  button = collect(tree, (node) => node.type === 'button')[0]
  button.props.onBlur()
  await renderer.__settle()
  tree = expand(renderer.__render(Component, failProps))
  button = collect(tree, (node) => node.type === 'button')[0]
  button.props.onFocus()
  await renderer.__settle()
  assert.equal(failCalls, 2, 'the next focus retries the lightweight summary')
  renderer.__unmount(Component)
  store.dispose()
  t.after(() => {})
})

test('single conversation.input.left entry is registered and released without right-sidebar services', async () => {
  let client
  const style = { dataset: {}, textContent: '', remove() { this.textContent = '' } }
  let mountDisposed = false
  const document = {
    visibilityState: 'visible',
    addEventListener() {}, removeEventListener() {},
    querySelector: () => null,
    createElement: () => style,
    head: { appendChild() {}, removeChild() {} },
  }
  vm.runInNewContext(instrumented, {
    console,
    document,
    navigator: { onLine: true },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setInterval, clearInterval, setTimeout, clearTimeout, AbortController,
    window: {
      innerWidth: 1024, innerHeight: 768,
      addEventListener() {}, removeEventListener() {},
      __ModuleLoader__: { load(definition) { client = definition.factory(() => createHookRenderer()) } },
    },
  })
  const disposers = []
  const registrations = []
  const generation = observable({ id: 1 })
  const state = observable('connected')
  const lookups = []
  const ctx = {
    remote: {
      async $mount() {
        return async () => { mountDisposed = true }
      },
      pluginManager: {},
      skillsManager: {},
      outputCompactor: {},
    },
    get(name) {
      lookups.push(name)
      if (name === 'connection') return { generation, state }
      return undefined
    },
    slots: {
      inject(_name, mount) { return mount() },
      register(options, component) {
        registrations.push({ options, component })
        return () => disposers.push(options.name + ':' + (options.id || options.key || ''))
      },
    },
  }
  const dispose = await client.apply(ctx)
  assert.equal(registrations.some(({ options }) => String(options.name).startsWith('sidebar.right.')), false)
  assert.equal(lookups.some((name) => name === 'sidebarRight' || name === 'sidebarRightTabs'), false)
  const entry = registrations.find(({ options }) => options.name === 'conversation.input.left')
  assert.ok(entry)
  assert.equal(entry.options.label(), '调用记录')
  assert.equal(entry.options.id, 'call-log')
  const injected = entry.options.inject('session-A')
  assert.equal(typeof injected.call, 'function')
  assert.ok(injected.callLogStore)
  assert.equal(injected.connectionGeneration, generation)
  assert.equal(injected.connectionState, state)
  assert.equal(injected.openCallLog, undefined)
  await dispose()
  assert.equal(style.textContent, '')
  assert.equal(mountDisposed, true)
  assert.ok(disposers.includes('conversation.input.left:call-log'))
})

test('floating panel supports modal/non-modal close, Escape and focus target', async (t) => {
  let closed = 0
  const fixture = createFixture(t, {
    autoReply: () => response(1, [requestEntry('r1')], { reset: true }),
    onClose: () => { closed += 1 },
  })
  fixture.props.narrow = false
  fixture.render()
  await fixture.settle()
  let tree = expand(fixture.render())
  let panel = collect(tree, (node) => node.type === 'aside')[0]
  assert.equal(panel.props.role, 'dialog')
  assert.equal(panel.props['aria-modal'], undefined)
  assert.equal(panel.props.tabIndex, -1)
  let close = collect(tree, (node) => String(node.props?.className || '').includes('dsh-call-log-close'))[0]
  const focused = []
  close.props.ref.current = { focus: () => focused.push('close') }
  fixture.props.narrow = true
  fixture.render()
  await fixture.settle()
  tree = expand(fixture.render())
  panel = collect(tree, (node) => node.type === 'aside')[0]
  assert.equal(panel.props['aria-modal'], true)
  assert.deepEqual(focused, ['close'])
  close = collect(tree, (node) => String(node.props?.className || '').includes('dsh-call-log-close'))[0]
  close.props.onClick()
  assert.equal(closed, 1)
  let prevented = false
  fixture.doc.dispatch('keydown', { key: 'Escape', preventDefault() { prevented = true } })
  assert.equal(closed, 2)
  assert.equal(prevented, true)
  assert.equal(typeof panel.props.onKeyDown, 'function')
})

test('title, body and critical shell copy render in zh, en and ru', async (t) => {
  const fixture = createFixture(t, { autoReply: () => response(1, [requestEntry('r1')], { reset: true, inventory: BASE_INVENTORY }) })
  fixture.render()
  await fixture.settle()
  const api = fixture.api
  const expected = {
    zh: ['调用记录', 'model-a', '输入', '调用日志', '工具'],
    en: ['Call log', 'model-a', 'Input', 'Call log', 'Tools'],
    ru: ['Журнал вызовов', 'model-a', 'Вход', 'Журнал вызовов', 'Инструменты'],
  }
  for (const [locale, labels] of Object.entries(expected)) {
    api.setLocaleForTest(locale)
    const text = expandedText(fixture.render())
    for (const label of labels) assert.match(text, new RegExp(label))
  }
  api.setLocaleForTest(null)
})

test('call-log stylesheet preserves small-screen icon-only entry and theme-safe structure', async () => {
  const css = await readFile(new URL('../lib/client/10-theme-css.js', import.meta.url), 'utf8')
  assert.match(css, /\.dsh-call-log-entry\{[^}]*width:30px;height:30px;padding:0/)
  assert.match(css, /\.dsh-call-log-panel\{position:fixed;[^}]*bottom:calc\(104px \+ env\(safe-area-inset-bottom\)\)/)
  assert.match(css, /@media \(max-width:860px\)\{\s*\.dsh-call-log-mask\{display:block;position:fixed;inset:0/)
  assert.match(css, /@media \(max-width:360px\)\{\.dsh-call-log-retention/)
  assert.doesNotMatch(css, /\.dsh-call-log[^}]*#[0-9a-f]{3,8}/i)
  assert.match(css, /\.dsh-call-log-tip\{[^}]*box-shadow:var\(--dsw-elevation-panel\)/)
})

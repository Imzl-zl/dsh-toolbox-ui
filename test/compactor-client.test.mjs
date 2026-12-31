import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { createHookRenderer } from '../test-support/hook-renderer.mjs'
import { SUPPORTED_FILTERS, filterSpecsForStatus } from '../lib/compactor/registry.js'
import { CompactorAuditLog } from '../lib/compactor/audit.js'

const clientSource = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const exportMarker = 'exports.inject = pluginInject;'
const instrumented = clientSource.replace(
  exportMarker,
  `${exportMarker}\nexports.__compactor = { McpOverlay, McpTab, CompactorFace, Notice, Toggle, Btn, panelVisibility, formatCompactorBytes, compactorSavingsRate };`,
)
assert.notEqual(instrumented, clientSource, 'client export marker must stay current')

function loadClient() {
  const react = createHookRenderer()
  let client
  const context = {
    console,
    document: {
      addEventListener() {},
      removeEventListener() {},
      querySelector: () => null,
      createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
      head: { appendChild() {}, removeChild() {} },
    },
    navigator: {},
    setInterval,
    setTimeout,
    clearInterval,
    clearTimeout,
    window: {
      innerWidth: 1280,
      innerHeight: 800,
      isSecureContext: false,
      addEventListener() {},
      removeEventListener() {},
      __ModuleLoader__: {
        load(definition) {
          client = definition.factory((name) => {
            assert.equal(name, 'react')
            return react
          })
        },
      },
    },
  }
  vm.runInNewContext(instrumented, context)
  return { client, react, ...client.__compactor }
}

function* walk(node) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) yield* walk(item)
    return
  }
  yield node
  if (Array.isArray(node.children)) yield* walk(node.children)
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  if (typeof node !== 'object') return ''
  const own = typeof node.props?.children === 'string' ? node.props.children : ''
  const kids = Array.isArray(node.children) ? node.children.map(textOf).join(' ') : ''
  return [own, kids].filter(Boolean).join(' ')
}

function createCompactorBackend(initial = {}) {
  const supportedFilterSpecs = initial.supportedFilterSpecs
    ?? filterSpecsForStatus({ platform: 'win32', hostVersion: '0.3.0-rc.4' })
  const state = {
    mode: initial.mode ?? 'off',
    recall: {
      enabled: initial.recall?.enabled ?? true,
      ttlHours: initial.recall?.ttlHours ?? 72,
      maxTotalBytes: initial.recall?.maxTotalBytes ?? 32 * 1024 * 1024,
      maxEntryBytes: initial.recall?.maxEntryBytes ?? 256 * 1024,
    },
    wasm: initial.wasm ?? {
      ready: true,
      degraded: false,
      protocol: 1,
      version: '0.1.0',
      sha256: '385e9b082ec9abcdef',
      bytes: 133294,
      consecutiveTraps: 0,
      lastError: null,
    },
    sidecar: initial.sidecar ?? {
      count: 2,
      totalBytes: 4096,
      directory: '/tmp/dsh-cache/compactor',
    },
    stats: initial.stats ?? {
      totalCalls: 5,
      replaced: 3,
      shadowMatches: 1,
      bypassed: 1,
      recalled: 1,
      rawBytes: 10000,
      afterBytes: 2500,
      savedBytes: 7500,
      rawTokens: 2500,
      afterTokens: 625,
      savedTokens: 1875,
      shadowRawBytes: 3000,
      shadowSavedBytes: 1000,
      shadowSavedTokens: 420,
      recallBytes: 500,
      recallMisses: 0,
      netSavedBytes: 7000,
      auditReadErrors: 0,
      auditWriteErrors: 0,
      daily: Array.from({ length: 14 }, (_, idx) => ({
        date: `2026-12-${String(11 + idx).padStart(2, '0')}`,
        calls: idx === 13 ? 5 : (idx === 10 ? 2 : 0),
        replaced: idx === 13 ? 3 : 0,
        shadowMatches: idx === 10 ? 1 : 0,
        savedBytes: idx === 13 ? 7500 : 0,
        savedTokens: idx === 13 ? 1875 : 0,
        shadowSavedTokens: idx === 10 ? 420 : 0,
      })),
    },
  }
  const calls = []
  const filtersForMode = () => state.mode === 'off' ? [] : [...SUPPORTED_FILTERS]
  const isRecallRegistered = () => state.mode === 'active'
    || (state.mode === 'shadow' && state.sidecar.count > 0)

  async function call(method, args) {
    calls.push({ method, args })
    if (method === 'status') {
      return {
        ok: true,
        service: 'outputCompactor',
        mode: state.mode,
        filters: filtersForMode(),
        recallToolRegistered: isRecallRegistered(),
        wasm: { ...state.wasm },
        sidecar: { ...state.sidecar },
        supportedModes: ['off', 'shadow', 'active'],
        supportedFilters: [...SUPPORTED_FILTERS],
        supportedFilterSpecs,
        supportedTools: ['pwsh', 'bash', 'job_output', 'mcp__*'],
      }
    }
    if (method === 'settings') {
      return {
        ok: true,
        settings: {
          mode: state.mode,
          filters: filtersForMode(),
          recall: { ...state.recall },
        },
        supportedModes: ['off', 'shadow', 'active'],
        supportedFilters: [...SUPPORTED_FILTERS],
        supportedFilterSpecs,
      }
    }
    if (method === 'stats') {
      return {
        ok: true,
        ...state.stats,
        sidecar: { ...state.sidecar },
      }
    }
    if (method === 'updateSettings') {
      if (args?.expectedSettings) {
        const expected = args.expectedSettings
        const current = { mode: state.mode, recall: state.recall }
        const same = expected.mode === current.mode
          && expected.recall?.enabled === current.recall.enabled
          && expected.recall?.ttlHours === current.recall.ttlHours
          && expected.recall?.maxTotalBytes === current.recall.maxTotalBytes
          && expected.recall?.maxEntryBytes === current.recall.maxEntryBytes
        if (!same) {
          return { ok: false, error: '输出精简设置已在其他窗口更新，请刷新后同步或切换' }
        }
      }
      const patch = args?.settings ?? {}
      if (Object.hasOwn(patch, 'filters')) {
        return { ok: false, error: 'filters 已由运行模式统一管理，旧客户端不能修改生产规则子集' }
      }
      if (patch.recall && Object.hasOwn(patch.recall, 'enabled')) {
        return { ok: false, error: '原文回读已随运行模式自动管理，不能再单独修改 recall.enabled' }
      }
      if (patch.mode !== undefined) state.mode = patch.mode
      if (patch.mode === 'active') state.recall.enabled = true
      if (patch.recall !== undefined) state.recall = { ...state.recall, ...patch.recall }
      return {
        ok: true,
        persisted: true,
        live: 'applied',
        diagnostics: [],
        settings: {
          mode: state.mode,
          filters: filtersForMode(),
          recall: { ...state.recall },
        },
        recallToolRegistered: isRecallRegistered(),
      }
    }
    if (method === 'clearSidecar') {
      const removed = state.sidecar.count
      state.sidecar = { ...state.sidecar, count: 0, totalBytes: 0 }
      return {
        ok: true,
        persisted: true,
        live: 'applied',
        diagnostics: [],
        removed,
        sidecar: { ...state.sidecar },
      }
    }
    return { ok: false, error: `unexpected method ${method}` }
  }

  return { call, calls, state }
}

test('apply() wires remotes.compactor to remote.outputCompactor and degrades cleanly when absent', async () => {
  const { client } = loadClient()
  let registeredOverlay = null
  const compactorCalls = []
  const fakeCompactorSvc = {
    async status() {
      compactorCalls.push('status')
      return { ok: true, value: { mode: 'shadow', filters: ['pytest-v1'] } }
    },
  }
  let includeCompactor = true
  const ctx = {
    remote: { async $mount() { return async () => {} } },
    slots: {
      inject(_name, factory) { factory() },
      register(spec, component) {
        if (spec.id === 'mcp-fab') registeredOverlay = { spec, component }
      },
    },
    get(name) {
      if (name === 'remote:outputCompactor' && includeCompactor) return fakeCompactorSvc
      return undefined
    },
    effect(factory) { factory(); return () => {} },
  }

  const dispose = await client.apply(ctx)
  try {
    assert.ok(registeredOverlay, 'apply() must register shell.overlay entry')
    const injected = registeredOverlay.spec.inject()
    assert.equal(typeof injected.remotes?.mcp, 'function')
    assert.equal(typeof injected.remotes?.skills, 'function')
    assert.equal(typeof injected.remotes?.compactor, 'function')

    const okRes = await injected.remotes.compactor('status')
    assert.equal(okRes.ok, true)
    assert.equal(okRes.mode, 'shadow')
    assert.deepEqual(compactorCalls, ['status'])

    includeCompactor = false
    const offlineRes = await injected.remotes.compactor('status')
    assert.equal(offlineRes.ok, false)
    assert.match(offlineRes.error, /输出精简服务未连接/)
  } finally {
    await dispose()
  }
})

test('McpOverlay forwards remotes to McpTab and switching to 精简 mounts CompactorFace in the shared shell', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend()
  const remotes = {
    mcp: async () => ({ ok: true, servers: [], workspaces: [], revealRevision: '' }),
    skills: async () => ({ ok: true, skills: [], disabled: [] }),
    compactor: backend.call,
  }
  const timer = { interval: () => () => {}, timeout: () => () => {} }

  fx.panelVisibility.set(true)
  const overlayTree = fx.react.__render(fx.McpOverlay, { remotes, timer, pluginManager: null })
  t.after(() => fx.react.__unmount(fx.McpOverlay))

  const tabNode = [...walk(overlayTree)].find((node) => node.type === fx.McpTab)
  assert.ok(tabNode, 'McpOverlay must render McpTab when panel is open')
  assert.equal(tabNode.props.remotes, remotes, 'McpOverlay must forward remotes map untouched')

  let tabTree = fx.react.__render(fx.McpTab, tabNode.props)
  t.after(() => fx.react.__unmount(fx.McpTab))
  await fx.react.__settle()
  tabTree = fx.react.__render(fx.McpTab, tabNode.props)

  const slimTab = [...walk(tabTree)].find((node) => node.props?.role === 'tab' && (node.children ?? []).includes('精简'))
  assert.ok(slimTab, 'ABILITY_TABS must render 精简 tab')
  slimTab.props.onClick()
  await fx.react.__settle()
  tabTree = fx.react.__render(fx.McpTab, tabNode.props)

  assert.ok([...walk(tabTree)].some((node) => node.props?.className === 'dsh-mcp-panel-overlay'), 'must share floating overlay shell')
  assert.equal([...walk(tabTree)].some((node) => node.props?.className === 'dsh-mcp-sub'), false, '精简 tab is bareAbility and omits second sub-row')
  const faceNode = [...walk(tabTree)].find((node) => node.type === fx.CompactorFace)
  assert.ok(faceNode, 'clicking 精简 must render CompactorFace')
  assert.equal(faceNode.props.call, backend.call, 'CompactorFace must receive remotes.compactor')
})

test('CompactorFace speaks plain language and never exposes internal rules, evaluators or engine details', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'off', filters: [] })
  const props = { call: backend.call }
  fx.react.__render(fx.CompactorFace, props)
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  const tree = fx.react.__render(fx.CompactorFace, props)
  const text = textOf(tree)

  assert.match(text, /输出精简/)
  assert.match(text, /运行模式/)
  assert.match(text, /保持原始输出/)
  assert.match(text, /只观察/)
  assert.match(text, /看看能省多少/)
  assert.match(text, /开启精简/)
  assert.match(text, /自动精简并保留原文/)
  assert.match(text, /实际节省/)
  assert.match(text, /原文回读/)
  assert.match(text, /清理缓存/)

  assert.doesNotMatch(text, /pytest-v1|search-paths-v1|file-list-v1/)
  assert.doesNotMatch(text, /过滤器|规则|评估|估算器|WASM|output_recall|Shadow|准入|暂不启用|启用新增能力|回读开关/)
  assert.equal([...walk(tree)].some((node) => node.type === 'input'), false,
    'the simplified page must not list per-rule checkboxes or search inputs')
  assert.equal([...walk(tree)].some((node) => node.props?.className === 'dsh-mcp-compactor-eval-toggle'), false)
  assert.equal([...walk(tree)].some((node) => node.type === fx.Toggle), false,
    'read-back is part of the mode rather than a second toggle')
})

test('the three top modes are the only writes and never send a built-in rule list', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'off', filters: [] })
  const props = { call: backend.call }
  const render = () => fx.react.__render(fx.CompactorFace, props)
  const radio = (root, label) => [...walk(root)].find(
    (node) => node.props?.role === 'radio' && textOf(node).includes(label),
  )
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  let tree = render()

  assert.equal(radio(tree, '关闭').props['aria-checked'], true)
  const updatesOf = () => backend.calls.filter((entry) => entry.method === 'updateSettings')

  await radio(tree, '只观察').props.onClick()
  await fx.react.__settle()
  tree = render()
  assert.equal(backend.state.mode, 'shadow')
  const shadowPatch = updatesOf().at(-1).args
  assert.deepEqual({ ...shadowPatch.settings }, { mode: 'shadow' })
  assert.equal(shadowPatch.expectedSettings.mode, 'off')
  assert.equal(Object.hasOwn(shadowPatch.expectedSettings, 'filters'), false)
  assert.equal(radio(tree, '只观察').props['aria-checked'], true)

  await radio(tree, '开启精简').props.onClick()
  await fx.react.__settle()
  tree = render()
  assert.equal(backend.state.mode, 'active')
  const activePatch = updatesOf().at(-1).args.settings
  assert.deepEqual({ ...activePatch }, { mode: 'active' })
  assert.equal(radio(tree, '开启精简').props['aria-checked'], true)

  const beforeReselect = updatesOf().length
  await radio(tree, '开启精简').props.onClick()
  await fx.react.__settle()
  assert.equal(updatesOf().length, beforeReselect, 're-selecting the running mode must not write again')

  await radio(tree, '关闭').props.onClick()
  await fx.react.__settle()
  assert.equal(backend.state.mode, 'off')
})

test('legacy filters do not enter writes and reselecting the current mode does not write', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'active', filters: [] })
  const props = { call: backend.call }
  const render = () => fx.react.__render(fx.CompactorFace, props)
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  let tree = render()
  const radio = (label) => [...walk(tree)].find(
    (node) => node.props?.role === 'radio' && textOf(node).includes(label),
  )
  const updates = () => backend.calls.filter((entry) => entry.method === 'updateSettings')
  await radio('开启精简').props.onClick()
  await fx.react.__settle()
  assert.equal(updates().length, 0, 'an upgraded Active profile must not be sent a rule expansion write')

  await radio('只观察').props.onClick()
  await fx.react.__settle()
  tree = render()
  const request = updates().at(-1).args
  assert.deepEqual({ ...request.settings }, { mode: 'shadow' })
  assert.equal(Object.hasOwn(request.settings, 'filters'), false)
  assert.equal(Object.hasOwn(request.expectedSettings, 'filters'), false)
})

test('Active shows actual savings only and Shadow shows predictions only', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'active', filters: ['pytest-v1'] })
  const props = { call: backend.call }
  const render = () => fx.react.__render(fx.CompactorFace, props)
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()

  let tree = render()
  let text = textOf(tree)
  assert.match(text, /实际节省/)
  assert.match(text, /7\.3 KB/)
  assert.match(text, /实际减少/)
  assert.match(text, /缩减 75% · 精简 3 次/)
  assert.match(text, /节省 Token/)
  assert.match(text, /1\.9K/)
  assert.match(text, /回读后净节省/)
  assert.match(text, /6\.8 KB/)
  assert.match(text, /回读 1 次 · 回读 500 B/)
  assert.match(text, /每日节省 Token（近 14 天）/)
  assert.match(text, /今日 1\.9K · 峰值 1\.9K/)
  assert.doesNotMatch(text, /预计节省|预计可减少|预计精简次数|本次只需预估/)

  let bars = [...walk(tree)].filter((node) => node.props?.className === 'dsh-mcp-compactor-bar-slot')
  assert.equal(bars.length, 14, 'Active mode renders a single 14-day chart')
  assert.match(bars[13].props.title, /2026-12-24：节省 1\.9K token（精简 3 次 · 7\.3 KB）/)

  const shadowRadio = [...walk(tree)].find((node) => node.props?.role === 'radio' && textOf(node).includes('只观察'))
  await shadowRadio.props.onClick()
  await fx.react.__settle()
  tree = render()
  text = textOf(tree)
  assert.match(text, /预计节省/)
  assert.match(text, /预计可减少/)
  assert.match(text, /1000 B/)
  assert.match(text, /约可缩减 33% · 命中 1 次/)
  assert.match(text, /预计节省 Token/)
  assert.match(text, /420/)
  assert.match(text, /预计精简次数/)
  assert.match(text, /未改动模型看到的输出/)
  assert.match(text, /每日预计节省 Token（近 14 天）/)
  assert.doesNotMatch(text, /实际减少|7\.3 KB|回读后净节省|1\.9K/)

  bars = [...walk(tree)].filter((node) => node.props?.className === 'dsh-mcp-compactor-bar-slot')
  assert.equal(bars.length, 14, 'Shadow mode renders one 14-day chart, never both charts')
  assert.match(bars[10].props.title, /2026-12-21：预计可省 420 token（命中 1 次）/)
})

test('Shadow separates support at observation time and ranks unchanged output by original bytes within each mode', async (t) => {
  const audit = new CompactorAuditLog({ persist: false })
  for (const [activeAllowed, afterBytes] of [[true, 100], [false, 400], [undefined, 800]]) {
    audit.record({ mode: 'shadow', decision: 'shadow-replace', activeAllowed, rawBytes: 1000, afterBytes })
  }
  for (const [mode, reason, rawBytes] of [
    ['active', 'filter-not-admitted', 1024],
    ['shadow', 'protected-reader', 300],
    ['shadow', 'no-token-gain', 200],
    ['shadow', 'not-smaller-with-hint', 250],
    ['shadow', 'ambiguous-command', 700],
  ]) audit.record({ mode, decision: 'bypass', reason, rawBytes, afterBytes: rawBytes })
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'shadow', stats: audit.snapshot() })
  const render = () => fx.react.__render(fx.CompactorFace, { call: backend.call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  const tree = render()
  const text = textOf(tree)
  assert.match(text, /当时环境支持 900 B · 仅供观察 600 B · 支持情况未知 200 B/)
  assert.match(text, /命令含义不明确 700 B · 节省太少 450 B · 保留文件原文 300 B/)
  assert.doesNotMatch(text, /当时环境不支持/)
  const active = [...walk(tree)].find(node => node.props?.role === 'radio' && textOf(node).includes('开启精简'))
  await active.props.onClick()
  await fx.react.__settle()
  const changed = textOf(render())
  assert.match(changed, /当时环境不支持 1\.0 KB/)
  assert.doesNotMatch(changed, /仅供观察|保留文件原文/)
})

test('missing token estimates and missing net savings stay unknown instead of being invented', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'active', filters: ['pytest-v1'] })
  delete backend.state.stats.savedTokens
  delete backend.state.stats.netSavedBytes
  const props = { call: backend.call }
  fx.react.__render(fx.CompactorFace, props)
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  const tree = fx.react.__render(fx.CompactorFace, props)

  const tokenCard = [...walk(tree)].find(
    (node) => node.props?.className === 'dsh-mcp-ctx-stat' && textOf(node).includes('节省 Token'),
  )
  assert.ok(tokenCard)
  assert.match(textOf(tokenCard), /^—/)
  assert.match(textOf(tokenCard), /数据未知/)

  const netCard = [...walk(tree)].find(
    (node) => node.props?.className === 'dsh-mcp-ctx-stat' && textOf(node).includes('回读后净节省'),
  )
  assert.ok(netCard)
  assert.match(textOf(netCard), /^—/)
  assert.match(textOf(netCard), /数据未知/)
})

test('negative and zero net read-back savings use their own honest values', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'active' })
  backend.state.stats.netSavedBytes = -548
  const props = { call: backend.call }
  const render = () => fx.react.__render(fx.CompactorFace, props)
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  let tree = render()
  let card = [...walk(tree)].find(
    (node) => node.props?.className === 'dsh-mcp-ctx-stat' && textOf(node).includes('回读后多用'),
  )
  assert.ok(card)
  assert.match(textOf(card), /548 B/)
  assert.doesNotMatch(textOf(card), /\+548 B|回读后净节省/)

  const zero = createCompactorBackend({ mode: 'active' })
  zero.state.stats.netSavedBytes = 0
  const zeroFx = loadClient()
  zeroFx.react.__render(zeroFx.CompactorFace, { call: zero.call })
  t.after(() => zeroFx.react.__unmount(zeroFx.CompactorFace))
  await zeroFx.react.__settle()
  tree = zeroFx.react.__render(zeroFx.CompactorFace, { call: zero.call })
  card = [...walk(tree)].find(
    (node) => node.props?.className === 'dsh-mcp-ctx-stat' && textOf(node).includes('回读后净节省'),
  )
  assert.ok(card)
  assert.match(textOf(card), /0 B/)
  assert.doesNotMatch(textOf(card), /数据未知|回读后多用/)
})

test('the read-back card has no secondary toggle and cache clearing keeps working', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'active' })
  const flashes = []
  const props = { call: backend.call, flash: (msg, kind = 'ok') => flashes.push({ msg, kind }) }
  const render = () => fx.react.__render(fx.CompactorFace, props)
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  let tree = render()

  assert.match(textOf(tree), /已保留 2 条 · 4\.0 KB/)
  assert.match(textOf(tree), /占用空间 4\.0 KB/)
  assert.equal([...walk(tree)].some((node) => node.type === fx.Toggle && textOf(node).includes('原文')), false)
  assert.equal(backend.state.recall.enabled, true)

  const clearButton = () => [...walk(tree)].find(
    (node) => node.type === fx.Btn && node.props?.children === '清理缓存',
  )
  assert.ok(clearButton())
  assert.equal(clearButton().props.disabled, false)
  await clearButton().props.onClick()
  await fx.react.__settle()
  tree = render()
  assert.equal(backend.state.sidecar.count, 0)
  assert.match(textOf(tree), /已保留 0 条/)
  assert.equal(clearButton().props.disabled, true, 'empty cache disables the clear button')
  assert.ok(flashes.some((item) => item.msg === '已清理 2 条原文缓存'))
  const clearCall = backend.calls.find((entry) => entry.method === 'clearSidecar')
  assert.ok(clearCall && clearCall.args === undefined, 'clearSidecar must be invoked with zero arguments')
})

test('settings changed elsewhere trigger a refresh instead of a stale write', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'off', filters: [] })
  const flashes = []
  const props = { call: backend.call, flash: (msg, kind = 'ok') => flashes.push({ msg, kind }) }
  const render = () => fx.react.__render(fx.CompactorFace, props)
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  let tree = render()

  backend.state.mode = 'shadow'
  const activeRadio = [...walk(tree)].find((node) => node.props?.role === 'radio' && textOf(node).includes('开启精简'))
  await activeRadio.props.onClick()
  await fx.react.__settle()
  tree = render()

  assert.equal(backend.state.mode, 'shadow', 'the stale active write must not overwrite the other window')
  assert.match(textOf(tree), /输出精简设置已在其他窗口更新，请刷新后同步或切换/)
  const refreshed = [...walk(tree)].find((node) => node.props?.role === 'radio' && textOf(node).includes('只观察'))
  assert.equal(refreshed.props['aria-checked'], true, 'the panel must show the authoritative state after refreshing')
  assert.ok(flashes.some((item) => item.kind === 'err'))
})

test('audit failures and a degraded engine are explained in plain language', async (t) => {
  const fx = loadClient()
  const degraded = createCompactorBackend({
    wasm: { ready: false, degraded: true, protocol: 1, version: '0.1.0', lastError: 'trap limit reached' },
  })
  degraded.state.stats.auditWriteErrors = 2
  fx.react.__render(fx.CompactorFace, { call: degraded.call })
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  const tree = fx.react.__render(fx.CompactorFace, { call: degraded.call })
  const notices = [...walk(tree)].filter((node) => node.type === fx.Notice)
  const degradedNotice = notices.find((node) => node.props.title === '暂时无法精简')
  assert.ok(degradedNotice)
  assert.match(String(degradedNotice.props.children), /输出会保持原样，工具仍可正常使用。/)
  assert.doesNotMatch(String(degradedNotice.props.children), /trap limit reached/)
  const auditNotice = notices.find((node) => node.props.title === '部分统计可能不准确')
  assert.ok(auditNotice)
  assert.match(String(auditNotice.props.children), /有 2 次统计记录写入失败/)

  const fxErr = loadClient()
  const failingCall = async () => ({ ok: false, error: '输出精简服务未连接' })
  fxErr.react.__render(fxErr.CompactorFace, { call: failingCall })
  t.after(() => fxErr.react.__unmount(fxErr.CompactorFace))
  await fxErr.react.__settle()
  const errTree = fxErr.react.__render(fxErr.CompactorFace, { call: failingCall })
  const errNotices = [...walk(errTree)].filter((node) => node.type === fxErr.Notice)
  assert.equal(errNotices.length, 1)
  assert.equal(errNotices[0].props.tone, 'err')
  assert.match(String(errNotices[0].props.children), /输出精简服务未连接/)
})

function createDriftBackend({ failSyncOnce = false, mismatchSyncOnce = false } = {}) {
  const backend = createCompactorBackend({ mode: 'off' })
  let live = {
    mode: 'active',
    recall: { ...backend.state.recall },
  }
  let syncFailures = failSyncOnce ? 1 : 0
  let syncMismatches = mismatchSyncOnce ? 1 : 0
  const saved = () => ({
    mode: backend.state.mode,
    recall: { ...backend.state.recall },
  })
  const liveView = () => ({
    mode: live.mode,
    recall: { ...live.recall },
  })
  const mismatched = () => JSON.stringify(saved()) !== JSON.stringify(liveView())
  const recallRegistered = () => live.mode === 'active'
  async function call(method, args) {
    if (method === 'syncLive') {
      backend.calls.push({ method, args })
      if (syncFailures > 0) {
        syncFailures -= 1
        return { ok: false, error: '同步已保存设置失败' }
      }
      if (syncMismatches > 0) {
        syncMismatches -= 1
        return {
          ok: true,
          persisted: false,
          live: 'applied',
          diagnostics: [],
          settings: saved(),
          effectiveSettings: saved(),
          liveSettings: liveView(),
          runtimeMismatch: true,
          recallToolRegistered: recallRegistered(),
        }
      }
      live = saved()
      return {
        ok: true,
        persisted: false,
        live: 'applied',
        diagnostics: [],
        settings: saved(),
        effectiveSettings: saved(),
        liveSettings: liveView(),
        runtimeMismatch: mismatched(),
        recallToolRegistered: recallRegistered(),
      }
    }
    const result = await backend.call(method, args)
    if (method === 'status') {
      return {
        ...result,
        mode: live.mode,
        recall: { ...live.recall },
        effectiveSettings: saved(),
        liveSettings: liveView(),
        runtimeMismatch: mismatched(),
        recallToolRegistered: recallRegistered(),
      }
    }
    if (method === 'settings') {
      return {
        ...result,
        effectiveSettings: saved(),
        persistedSettings: saved(),
        liveSettings: liveView(),
        runtimeMismatch: mismatched(),
      }
    }
    if (method === 'updateSettings' && result.ok) {
      live = saved()
      return {
        ...result,
        settings: saved(),
        effectiveSettings: saved(),
        liveSettings: liveView(),
        runtimeMismatch: mismatched(),
        recallToolRegistered: recallRegistered(),
      }
    }
    return result
  }
  return { call, calls: backend.calls, state: backend.state, live: () => liveView() }
}

test('CompactorFace selects the live mode, reports saved-intent drift, and lets the user stop it explicitly', async (t) => {
  const fx = loadClient()
  const backend = createDriftBackend()
  const render = () => fx.react.__render(fx.CompactorFace, { call: backend.call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  let tree = render()
  const radioNamed = (root, label) => [...walk(root)].find(
    (node) => node.props?.role === 'radio' && textOf(node).includes(label),
  )
  const mismatchNotice = (root) => [...walk(root)].find(
    (node) => node.type === fx.Notice && node.props?.title === '运行状态与保存设置不一致',
  )
  assert.equal(radioNamed(tree, '开启精简').props['aria-checked'], true, 'the selected mode must reflect the running executor')
  assert.equal(radioNamed(tree, '关闭').props['aria-checked'], false)
  assert.ok(mismatchNotice(tree))
  assert.match(textOf(tree), /当前实例仍按「开启精简」执行，已保存设置为「关闭」/)
  assert.deepEqual(
    Array.from(mismatchNotice(tree).props.actions, (action) => action.props.children),
    ['停用当前运行', '同步已保存设置'],
  )

  await radioNamed(tree, '关闭').props.onClick()
  await fx.react.__settle()
  tree = render()
  const update = backend.calls.find((entry) => entry.method === 'updateSettings')
  assert.ok(update, 'clicking the already-saved Off mode must still apply it to a drifted live instance')
  assert.equal(update.args.settings.mode, 'off')
  assert.equal(backend.live().mode, 'off')
  assert.equal(radioNamed(tree, '关闭').props['aria-checked'], true)
  assert.equal(mismatchNotice(tree), undefined)
})

test('CompactorFace can sync saved settings without writing and keeps live state on failure', async (t) => {
  const fx = loadClient()
  const backend = createDriftBackend({ failSyncOnce: true, mismatchSyncOnce: true })
  const flashes = []
  const flash = (message, kind = 'ok') => flashes.push({ message, kind })
  const render = () => fx.react.__render(fx.CompactorFace, {
    call: backend.call,
    flash,
  })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  let tree = render()
  const radioNamed = (root, label) => [...walk(root)].find(
    (node) => node.props?.role === 'radio' && textOf(node).includes(label),
  )
  const syncButton = () => [...walk(tree)]
    .filter((node) => node.type === fx.Notice)
    .flatMap((node) => node.props?.actions ?? [])
    .find((node) => node.props?.children === '同步已保存设置')
  assert.ok(syncButton())
  await syncButton().props.onClick()
  await fx.react.__settle()
  tree = render()
  assert.equal(backend.live().mode, 'active', 'a failed sync must not make the UI pretend Active stopped')
  assert.ok([...walk(tree)].some(
    (node) => node.type === fx.Notice && node.props?.title === '运行状态与保存设置不一致',
  ))
  const errorNotice = [...walk(tree)].find(
    (node) => node.type === fx.Notice && node.props?.title === '输出精简状态不可用',
  )
  assert.match(
    errorNotice?.props?.children,
    /同步已保存设置失败/,
    JSON.stringify({
      notices: [...walk(tree)].filter((node) => node.type === fx.Notice).map((node) => node.props?.title),
      flashes,
    }),
  )
  assert.ok(flashes.some((item) => item.kind === 'err' && item.message.includes('同步已保存设置失败')))

  const flashesBeforeMismatch = flashes.length
  await syncButton().props.onClick()
  await fx.react.__settle()
  tree = render()
  assert.equal(backend.live().mode, 'active', 'a response that still reports drift must not be treated as synced')
  assert.equal([...walk(tree)].some(
    (node) => node.type === fx.Notice && node.props?.title === '运行状态与保存设置不一致',
  ), true)
  assert.ok(flashes.length > flashesBeforeMismatch)
  assert.ok(flashes.at(-1).kind === 'err' && flashes.at(-1).message.includes('同步已保存设置失败'))

  await syncButton().props.onClick()
  await fx.react.__settle()
  tree = render()
  assert.equal(backend.live().mode, 'off')
  assert.equal(backend.calls.filter((entry) => entry.method === 'syncLive').length, 3)
  assert.equal(backend.calls.some((entry) => entry.method === 'updateSettings'), false)
  assert.equal(radioNamed(tree, '关闭').props['aria-checked'], true)
  assert.equal([...walk(tree)].some(
    (node) => node.type === fx.Notice && node.props?.title === '运行状态与保存设置不一致',
  ), false)
})

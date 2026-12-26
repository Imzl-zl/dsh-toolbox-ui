import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { createHookRenderer } from '../test-support/hook-renderer.mjs'
import { FILTER_SPECS, SUPPORTED_FILTERS } from '../lib/compactor/registry.js'

const clientSource = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const exportMarker = 'exports.inject = pluginInject;'
const instrumented = clientSource.replace(
  exportMarker,
  `${exportMarker}\nexports.__compactor = { McpOverlay, McpTab, CompactorFace, COMPACTOR_FILTER_META, COMPACTOR_CATEGORY_LABELS, Notice, Toggle, Badge, Btn, panelVisibility, formatCompactorBytes, compactorSavingsRate, compactorRecallRate };`,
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
  const state = {
    mode: initial.mode ?? 'off',
    filters: [...(initial.filters ?? [])],
    recall: {
      enabled: initial.recall?.enabled ?? true,
      ttlHours: 72,
      maxTotalBytes: 32 * 1024 * 1024,
      maxEntryBytes: 256 * 1024,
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
      recallMisses: 1,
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
      byFilter: {
        'pytest-v1': { calls: 4, replaced: 3, shadowMatches: 1, savedBytes: 7500, savedTokens: 1875 },
      },
      byReason: { 'shell-control-operator': 1 },
      bypassBytesByReason: { 'shell-control-operator': 500 },
    },
  }
  const calls = []
  const isRecallRegistered = () => state.mode === 'active' && state.filters.length > 0 && state.recall.enabled

  async function call(method, args) {
    calls.push({ method, args })
    if (method === 'status') {
      return {
        ok: true,
        service: 'outputCompactor',
        mode: state.mode,
        filters: [...state.filters],
        recallToolRegistered: isRecallRegistered(),
        wasm: { ...state.wasm },
        sidecar: { ...state.sidecar },
        supportedModes: ['off', 'shadow', 'active'],
        supportedFilters: [...SUPPORTED_FILTERS],
        supportedFilterSpecs: FILTER_SPECS.map((spec) => ({ ...spec, selectors: [...spec.selectors] })),
        supportedTools: ['pwsh', 'bash', 'job_output', 'mcp__*'],
      }
    }
    if (method === 'settings') {
      return {
        ok: true,
        settings: {
          mode: state.mode,
          filters: [...state.filters],
          recall: { ...state.recall },
        },
        supportedModes: ['off', 'shadow', 'active'],
        supportedFilters: [...SUPPORTED_FILTERS],
        supportedFilterSpecs: FILTER_SPECS.map((spec) => ({ ...spec, selectors: [...spec.selectors] })),
        supportedTools: ['pwsh', 'bash', 'job_output', 'mcp__*'],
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
      if (Array.isArray(args?.expectedFilters)
        && JSON.stringify(args.expectedFilters) !== JSON.stringify(state.filters)) {
        return { ok: false, error: '过滤器已在其他窗口更新，请刷新后重试' }
      }
      const patch = args?.settings ?? {}
      if (patch.mode !== undefined) state.mode = patch.mode
      if (patch.filters !== undefined) state.filters = [...patch.filters]
      if (patch.recall !== undefined) state.recall = { ...state.recall, ...patch.recall }
      return {
        ok: true,
        persisted: true,
        live: 'applied',
        diagnostics: [],
        settings: {
          mode: state.mode,
          filters: [...state.filters],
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

test('CompactorFace supports mode switching, filter toggles, stats display, recall toggle, and sidecar clearing', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'off', filters: [] })
  const flashes = []
  const props = { call: backend.call, flash: (msg, kind = 'ok') => flashes.push({ msg, kind }) }

  fx.react.__render(fx.CompactorFace, props)
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  let tree = fx.react.__render(fx.CompactorFace, props)

  const renderedText = textOf(tree)
  assert.match(renderedText, /输出精简/)
  assert.match(renderedText, /WASM v0\.1\.0 就绪/)
  assert.match(renderedText, /1\.9K/)
  assert.match(renderedText, /累计节省 Token/)
  assert.match(renderedText, /7\.3 KB/)
  assert.match(renderedText, /平均缩减 75%/)
  assert.match(renderedText, /每日节省 Token（近 14 天）/)
  assert.match(renderedText, /今日 1\.9K · 峰值 1\.9K/)
  assert.match(renderedText, /召回率 33%/)
  const barSlots = [...walk(tree)].filter((node) => node.props?.className === 'dsh-mcp-compactor-bar-slot')
  assert.equal(barSlots.length, 28, 'active and shadow charts must render independent 14 day slots')
  assert.match(barSlots[14 + 10].props.title, /影子预估可省 420 token/)
  assert.match(barSlots[13].props.title, /节省 1\.9K token/)
  assert.match(renderedText, /测试运行器/)
  assert.match(renderedText, /Git 版本控制/)
  assert.match(renderedText, /类型与静态检查/)
  assert.match(renderedText, /包管理与构建/)
  assert.match(renderedText, /容器与云原生/)
  assert.match(renderedText, /结构化数据/)
  assert.match(renderedText, /通用净化/)
  assert.match(renderedText, /复合命令或重定向 ×1 · 500 B/)
  assert.match(renderedText, /当前缓存：2 条/)
  // 所有过滤器分类默认折叠：首屏不渲染具体过滤器卡片（如 pytest-v1），点开分类后才出现。
  assert.equal([...walk(tree)].some((node) => node.props?.className === 'dsh-mcp-compactor-grid'), false,
    '过滤器分类默认必须折叠')
  const testGroupBtn = [...walk(tree)].find(
    (node) => node.props?.className === 'dsh-mcp-compactor-group-btn' && textOf(node).includes('测试运行器'),
  )
  assert.ok(testGroupBtn, '测试运行器分类头必须存在')
  testGroupBtn.props.onClick()
  await fx.react.__settle()
  tree = fx.react.__render(fx.CompactorFace, props)

  // Switch mode: off -> shadow -> active
  const radioNamed = (root, label) => [...walk(root)].find(
    (node) => node.props?.role === 'radio' && textOf(node).includes(label),
  )
  radioNamed(tree, '仅记录（Shadow）').props.onClick()
  await fx.react.__settle()
  tree = fx.react.__render(fx.CompactorFace, props)
  assert.equal(backend.state.mode, 'shadow')
  assert.equal(radioNamed(tree, '仅记录（Shadow）').props['aria-checked'], true)

  radioNamed(tree, '启用').props.onClick()
  await fx.react.__settle()
  tree = fx.react.__render(fx.CompactorFace, props)
  assert.equal(backend.state.mode, 'active')
  assert.match(textOf(tree), /当前尚未启用任何白名单过滤器/)
  assert.match(textOf(tree), /未注册召回工具/)

  // Toggle pytest-v1 filter ON -> recall tool registers
  const filterToggle = () => [...walk(tree)].find(
    (node) => node.type === fx.Toggle && node.props?.label === '切换过滤器 pytest-v1',
  )
  filterToggle().props.onChange(true)
  await fx.react.__settle()
  tree = fx.react.__render(fx.CompactorFace, props)
  assert.deepEqual(backend.state.filters, ['pytest-v1'])
  const firstToggleCall = [...backend.calls].reverse().find(
    (entry) => entry.method === 'updateSettings' && Array.isArray(entry.args?.expectedFilters),
  )
  assert.deepEqual(firstToggleCall.args.expectedFilters, [], 'filter changes must carry the expected snapshot')
  assert.equal(filterToggle().props.on, true)
  assert.match(textOf(tree), /已注册 output_recall/)

  // Toggle recall OFF -> recall tool unregisters
  const recallToggle = () => [...walk(tree)].find(
    (node) => node.type === fx.Toggle && node.props?.label === '允许按范围召回原文',
  )
  recallToggle().props.onChange(false)
  await fx.react.__settle()
  tree = fx.react.__render(fx.CompactorFace, props)
  assert.equal(backend.state.recall.enabled, false)
  assert.match(textOf(tree), /未注册召回工具/)

  // Toggle pytest-v1 filter OFF
  filterToggle().props.onChange(false)
  await fx.react.__settle()
  tree = fx.react.__render(fx.CompactorFace, props)
  assert.deepEqual(backend.state.filters, [])

  // Inline empty-state "启用全部过滤器" button enables all 12 filters cleanly
  const inlineEnableBtn = [...walk(tree)].find(
    (node) => node.type === fx.Btn && node.props?.children === '启用全部过滤器',
  )
  assert.ok(inlineEnableBtn, 'active mode with zero filters shows inline enable-all button')
  inlineEnableBtn.props.onClick()
  await fx.react.__settle()
  tree = fx.react.__render(fx.CompactorFace, props)
  assert.deepEqual(backend.state.filters, [...SUPPORTED_FILTERS])

  // "全部关闭" clears all filters
  const disableAllBtn = [...walk(tree)].find(
    (node) => node.type === fx.Btn && node.props?.children === '全部关闭',
  )
  assert.ok(disableAllBtn)
  disableAllBtn.props.onClick()
  await fx.react.__settle()
  tree = fx.react.__render(fx.CompactorFace, props)
  assert.deepEqual(backend.state.filters, [])

  // One-click category toggle enables all filters in "容器与云原生" (cloud)
  const cloudCatToggle = [...walk(tree)].find(
    (node) => node.type === fx.Toggle && node.props?.label === '一键切换分类 容器与云原生',
  )
  assert.ok(cloudCatToggle, 'category header must render one-click category toggle')
  cloudCatToggle.props.onChange(true)
  await fx.react.__settle()
  tree = fx.react.__render(fx.CompactorFace, props)
  const cloudIds = FILTER_SPECS.filter((s) => s.category === 'cloud').map((s) => s.id)
  assert.deepEqual(backend.state.filters, cloudIds)

  // Search input filters and auto-expands matching collapsed group (docker-v1)
  const searchInput = [...walk(tree)].find((node) => node.type === 'input' && node.props?.type === 'search')
  assert.ok(searchInput, 'filter whitelist must include instant search input')
  searchInput.props.onChange({ target: { value: 'terraform' } })
  await fx.react.__settle()
  tree = fx.react.__render(fx.CompactorFace, props)
  assert.match(textOf(tree), /terraform-v1/)
  assert.match(textOf(tree), /当前筛选显示 1 \/ 30 项/)
  searchInput.props.onChange({ target: { value: '' } })
  await fx.react.__settle()
  tree = fx.react.__render(fx.CompactorFace, props)

  // Clear sidecar cache
  const clearBtn = [...walk(tree)].find(
    (node) => node.type === fx.Btn && node.props?.children === '清空旁存',
  )
  assert.ok(clearBtn)
  assert.equal(clearBtn.props.disabled, false)
  clearBtn.props.onClick()
  await fx.react.__settle()
  tree = fx.react.__render(fx.CompactorFace, props)
  assert.equal(backend.state.sidecar.count, 0)
  assert.match(textOf(tree), /当前缓存：0 条/)
  assert.ok(flashes.some((item) => item.msg.includes('已清空 2 条原文缓存')))
  const clearCall = backend.calls.find((entry) => entry.method === 'clearSidecar')
  assert.ok(clearCall && clearCall.args === undefined, 'clearSidecar must be invoked with zero arguments')
})

test('recommended navigation rules are additive, reversible and keep active and shadow results separate', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'shadow', filters: ['pytest-v1', 'search-paths-v1'] })
  const data = backend.state.stats
  data.daily.at(-1).shadowSavedTokens = 9999
  data.daily.at(-1).shadowMatches = 1
  data.recallBytes = 1250
  data.netSavedBytes = 6250
  const render = () => fx.react.__render(fx.CompactorFace, { call: backend.call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  const invoke = async (label) => {
    const button = [...walk(render())].find((node) => node.type === fx.Btn && node.props?.children === label)
    assert.ok(button, label)
    await button.props.onClick()
    await fx.react.__settle()
  }
  assert.match(textOf(render()), /今日 1\.9K · 峰值 1\.9K/)
  assert.match(textOf(render()), /影子今日 10\.0K · 峰值 10\.0K/)
  assert.match(textOf(render()), /回读后净减少 6\.1 KB/)
  await invoke('添加可逆规则')
  assert.deepEqual(backend.state.filters, ['pytest-v1', 'search-paths-v1', 'file-list-v1'])
  assert.equal(backend.state.mode, 'shadow')
  const addCall = [...backend.calls].reverse().find(
    (entry) => entry.method === 'updateSettings' && entry.args?.settings?.filters?.includes('file-list-v1'),
  )
  assert.deepEqual(addCall.args.expectedFilters, ['pytest-v1', 'search-paths-v1'])
  await invoke('撤销本次添加')
  assert.deepEqual(backend.state.filters, ['pytest-v1', 'search-paths-v1'])
  assert.equal(backend.state.mode, 'shadow')
})

test('off mode stays off after adding rules and exposes explicit estimate and enable actions', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'off', filters: [] })
  const render = () => fx.react.__render(fx.CompactorFace, { call: backend.call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  const addButton = [...walk(render())].find(
    (node) => node.type === fx.Btn && node.props?.children === '添加可逆规则',
  )
  assert.ok(addButton)
  await addButton.props.onClick()
  await fx.react.__settle()
  assert.equal(backend.state.mode, 'off', 'adding rules must never enable processing in the background')
  assert.deepEqual(backend.state.filters, ['search-paths-v1', 'file-list-v1'])
  const tree = render()
  assert.match(textOf(tree), /已选择过滤器，请明确选择仅预估或启用。/)
  const estimateButton = [...walk(tree)].find(
    (node) => node.type === fx.Btn && node.props?.children === '仅预估',
  )
  assert.ok(estimateButton)
  await estimateButton.props.onClick()
  await fx.react.__settle()
  assert.equal(backend.state.mode, 'shadow')
})

test('undo removes only this addition and reports concurrent filter changes without overwriting them', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'off', filters: [] })
  const render = () => fx.react.__render(fx.CompactorFace, { call: backend.call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  const click = async (label) => {
    const button = [...walk(render())].find((node) => node.type === fx.Btn && node.props?.children === label)
    assert.ok(button, label)
    await button.props.onClick()
    await fx.react.__settle()
  }
  await click('添加可逆规则')
  backend.state.filters.push('pytest-v1')
  await click('撤销本次添加')
  assert.deepEqual(backend.state.filters, ['search-paths-v1', 'file-list-v1', 'pytest-v1'])
  assert.match(textOf(render()), /过滤器已在其他窗口更新，请刷新后重试/)
})

test('missing token estimates stay unknown instead of being synthesized from byte totals', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'shadow', filters: ['search-paths-v1'] })
  delete backend.state.stats.savedTokens
  fx.react.__render(fx.CompactorFace, { call: backend.call })
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  const tree = fx.react.__render(fx.CompactorFace, { call: backend.call })
  const tokenCard = [...walk(tree)].find(
    (node) => node.props?.className === 'dsh-mcp-ctx-stat' && textOf(node).includes('累计节省 Token'),
  )
  assert.ok(tokenCard)
  assert.match(textOf(tokenCard), /^—/)
})

test('clearing the sidecar cache refreshes recall tool registration state', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'active', filters: ['pytest-v1'] })
  const call = async (method, args) => {
    const result = await backend.call(method, args)
    return method === 'clearSidecar' ? { ...result, recallToolRegistered: false } : result
  }
  const render = () => fx.react.__render(fx.CompactorFace, { call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  assert.match(textOf(render()), /已注册 output_recall/)
  const clearButton = [...walk(render())].find(
    (node) => node.type === fx.Btn && node.props?.children === '清空旁存',
  )
  assert.ok(clearButton)
  await clearButton.props.onClick()
  await fx.react.__settle()
  assert.match(textOf(render()), /未注册召回工具/)
})

test('CompactorFace surfaces service errors and degraded WASM state explicitly', async (t) => {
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
  assert.equal(notices.length, 2)
  assert.ok(notices.some((node) => node.props.tone === 'warn' && /trap limit reached/.test(String(node.props.children))))
  assert.ok(notices.some((node) => String(node.props.title).includes('审计读写异常 2 次')))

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

test('client COMPACTOR_FILTER_META stays in exact parity with host registry SUPPORTED_FILTERS', () => {
  const fx = loadClient()
  assert.deepEqual(
    Object.keys(fx.COMPACTOR_FILTER_META),
    [...SUPPORTED_FILTERS],
    'client filter metadata keys must match registry SUPPORTED_FILTERS exactly',
  )
  for (const spec of FILTER_SPECS) {
    assert.equal(
      fx.COMPACTOR_FILTER_META[spec.id]?.category,
      spec.category,
      `client category mismatch for ${spec.id}`,
    )
  }
})

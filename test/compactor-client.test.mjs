import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { createHookRenderer } from '../test-support/hook-renderer.mjs'
import { FILTER_SPECS, SUPPORTED_FILTERS, filterSpecsForStatus } from '../lib/compactor/registry.js'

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
  const supportedFilterSpecs = initial.supportedFilterSpecs
    ?? (initial.omitAdmission
      ? FILTER_SPECS.map((spec) => ({ ...spec, selectors: [...spec.selectors] }))
      : filterSpecsForStatus({ platform: 'win32', hostVersion: '0.3.0-rc.4' }))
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
    evaluation: initial.evaluation ?? {
      state: 'off',
      evaluatedCalls: 0,
      unevaluatedCalls: 0,
      deltaBytes: 0,
      expiresAt: null,
      candidateFilters: [],
    },
    evaluationAvailability: initial.evaluationAvailability ?? {
      available: true,
      reason: null,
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
        evaluation: { ...state.evaluation },
        evaluationAvailability: { ...state.evaluationAvailability },
        supportedModes: ['off', 'shadow', 'active'],
        supportedFilters: [...SUPPORTED_FILTERS],
        supportedFilterSpecs,
        supportedTools: ['pwsh', 'bash', 'job_output', 'mcp__*'],
        evaluationAvailability: { ...state.evaluationAvailability },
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
        supportedFilterSpecs,
        supportedTools: ['pwsh', 'bash', 'job_output', 'mcp__*'],
      }
    }
    if (method === 'stats') {
      return {
        ok: true,
        ...state.stats,
        sidecar: { ...state.sidecar },
        evaluation: { ...state.evaluation },
        evaluationAvailability: { ...state.evaluationAvailability },
      }
    }
    if (method === 'startEvaluation') {
      state.evaluation = {
        ...state.evaluation,
        state: 'armed',
        candidateFilters: [...(args?.candidateFilters ?? [])],
        ttlMinutes: args?.ttlMinutes ?? 30,
        expiresAt: '2026-12-27T12:30:00.000Z',
      }
      return {
        ok: true,
        persisted: false,
        live: 'armed',
        diagnostics: [],
        evaluation: { ...state.evaluation },
        evaluationAvailability: { ...state.evaluationAvailability },
      }
    }
    if (method === 'stopEvaluation') {
      state.evaluation = { ...state.evaluation, state: 'stopped' }
      return {
        ok: true,
        persisted: false,
        live: 'stopped',
        diagnostics: [],
        evaluation: { ...state.evaluation },
        evaluationAvailability: { ...state.evaluationAvailability },
      }
    }
    if (method === 'updateSettings') {
      if (Array.isArray(args?.expectedFilters)
        && JSON.stringify(args.expectedFilters) !== JSON.stringify(state.filters)) {
        return { ok: false, error: '过滤器已在其他窗口更新，请刷新后重试' }
      }
      if (args?.expectedSettings) {
        const expected = args.expectedSettings;
        const current = { mode: state.mode, filters: state.filters, recall: state.recall };
        const same = expected.mode === current.mode
          && Array.isArray(expected.filters)
          && JSON.stringify(expected.filters) === JSON.stringify(current.filters)
          && expected.recall?.enabled === current.recall.enabled
          && expected.recall?.ttlHours === current.recall.ttlHours
          && expected.recall?.maxTotalBytes === current.recall.maxTotalBytes
          && expected.recall?.maxEntryBytes === current.recall.maxEntryBytes;
        if (!same) {
          return { ok: false, error: '输出精简设置已在其他窗口更新，请刷新后同步或切换' };
        }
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

test('session evaluation is explicitly armed and stopped without changing production settings', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'off', filters: [] })
  const render = () => fx.react.__render(fx.CompactorFace, { call: backend.call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()

  const startButton = [...walk(render())].find(
    (node) => node.type === fx.Btn && node.props?.children === '评估推荐规则',
  )
  assert.ok(startButton)
  await startButton.props.onClick()
  await fx.react.__settle()
  const startCall = [...backend.calls].reverse().find(entry => entry.method === 'startEvaluation')
  assert.deepEqual([...startCall.args.candidateFilters], ['search-paths-v1', 'file-list-v1'])
  assert.equal(startCall.args.ttlMinutes, 30)
  assert.equal(Object.hasOwn(startCall.args, 'sessionId'), false,
    'the shared panel relies on the host to confirm the unique live session')
  assert.deepEqual(backend.state.filters, [])
  assert.equal(backend.state.mode, 'off')
  assert.match(textOf(render()), /已准备，将在当前会话下一次受支持调用时绑定/)

  const stopButton = [...walk(render())].find(
    (node) => node.type === fx.Btn && node.props?.children === '停止评估',
  )
  assert.ok(stopButton)
  await stopButton.props.onClick()
  await fx.react.__settle()
  assert.equal(backend.state.evaluation.state, 'stopped')
  assert.equal(backend.calls.some(entry => entry.method === 'updateSettings'), false)
})

test('evaluation candidates are independently selectable and an unchanged live set is rejected', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({
    mode: 'active',
    filters: ['search-paths-v1', 'file-list-v1'],
  })
  const render = () => fx.react.__render(fx.CompactorFace, { call: backend.call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()

  let tree = render()
  const evaluationButton = () => [...walk(tree)].find(
    (node) => node.type === fx.Btn && node.props?.children === '评估推荐规则',
  )
  assert.equal(evaluationButton().props.disabled, true,
    'default recommended candidates equal the live set, so evaluation must not start')
  assert.match(textOf(tree), /所选组合与当前运行态相同，请增删至少一项再评估/)

  const customToggle = [...walk(tree)].find(
    (node) => node.type === 'button' && node.props?.className === 'dsh-mcp-compactor-eval-toggle',
  )
  assert.ok(customToggle, 'custom candidate selection must be reachable from a dedicated toggle')
  assert.equal(customToggle.props['aria-expanded'], false)
  assert.equal([...walk(tree)].some((node) => node.type === 'input' && node.props?.type === 'checkbox'), false,
    'candidate checkboxes must stay collapsed until the user opens custom comparison')
  customToggle.props.onClick()
  await fx.react.__settle()
  tree = render()

  const searchCandidate = [...walk(tree)].find(
    (node) => node.type === 'input' && node.props?.['aria-label'] === '评估候选 合并搜索路径',
  )
  assert.ok(searchCandidate, 'candidate eligibility must drive independent checkboxes, not recommendation')
  searchCandidate.props.onChange({ target: { checked: false } })
  tree = await (async () => {
    await fx.react.__settle()
    return render()
  })()
  assert.equal(evaluationButton().props.disabled, false)
  await evaluationButton().props.onClick()
  await fx.react.__settle()

  const startCall = [...backend.calls].reverse().find((entry) => entry.method === 'startEvaluation')
  assert.deepEqual(Array.from(startCall.args.candidateFilters), ['file-list-v1'])
  assert.deepEqual(backend.state.filters, ['search-paths-v1', 'file-list-v1'])
  assert.equal(backend.state.mode, 'active')
  assert.equal(backend.calls.some((entry) => entry.method === 'updateSettings'), false)
})

test('evaluation card defaults to a readable summary and keeps raw filter ids out of the UI', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({
    mode: 'active',
    filters: ['search-paths-v1', 'file-list-v1'],
  })
  const render = () => fx.react.__render(fx.CompactorFace, { call: backend.call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()

  let tree = render()
  const collapsed = textOf(tree)
  assert.match(collapsed, /已选 2 项：合并搜索路径、合并清单目录/)
  assert.doesNotMatch(collapsed, /pytest-v1|node-test-v1/)
  const toggle = [...walk(tree)].find((node) => node.type === 'button'
    && node.props?.className === 'dsh-mcp-compactor-eval-toggle')
  assert.ok(toggle)
  assert.equal(toggle.props['aria-expanded'], false)

  toggle.props.onClick()
  await fx.react.__settle()
  tree = render()
  const expanded = textOf(tree)
  assert.match(expanded, /搜索与文件/)
  assert.match(expanded, /测试运行器/)
  assert.match(expanded, /Pytest 失败摘要/)
  assert.match(expanded, /收起自定义对比/)
  assert.doesNotMatch(expanded, /pytest-v1|node-test-v1/)
  const checkbox = [...walk(tree)].find((node) => node.type === 'input'
    && node.props?.['aria-label'] === '评估候选 合并搜索路径')
  assert.ok(checkbox)
  assert.equal(checkbox.props.checked, true)
})

test('late or failed stats refreshes cannot restore an old evaluation summary', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({
    mode: 'active',
    filters: ['pytest-v1'],
    evaluation: {
      state: 'active',
      evaluatedCalls: 2,
      unevaluatedCalls: 0,
      deltaBytes: 512,
      expiresAt: '2026-12-27T12:30:00.000Z',
      candidateFilters: ['pytest-v1'],
    },
  })
  const pendingStats = []
  const call = async (method, args) => {
    if (method === 'stats') return new Promise((resolve) => pendingStats.push(resolve))
    return backend.call(method, args)
  }
  const render = () => fx.react.__render(fx.CompactorFace, { call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  assert.equal(pendingStats.length, 1)

  const refresh = [...walk(render())].find(
    (node) => node.type === fx.Btn && (node.props?.children === '刷新' || node.props?.children === '刷新中…'),
  )
  assert.ok(refresh)
  refresh.props.onClick()
  await fx.react.__settle()
  assert.equal(pendingStats.length, 2)

  pendingStats[1]({
    ok: true,
    ...backend.state.stats,
    sidecar: { ...backend.state.sidecar },
    evaluation: { ...backend.state.evaluation },
    evaluationAvailability: { available: false, reason: 'ambiguous-session' },
  })
  await fx.react.__settle()
  let tree = render()
  assert.match(textOf(tree), /当前无法确认评估所属会话/)
  assert.doesNotMatch(textOf(tree), /同输入差额/)

  pendingStats[0]({
    ok: true,
    ...backend.state.stats,
    sidecar: { ...backend.state.sidecar },
    evaluation: { ...backend.state.evaluation },
    evaluationAvailability: { available: true, reason: null },
  })
  await fx.react.__settle()
  tree = render()
  assert.match(textOf(tree), /当前无法确认评估所属会话/,
    'the older successful response must not resurrect the previous session summary')
  assert.doesNotMatch(textOf(tree), /同输入差额/)

  const failingCall = async (method, args) => {
    if (method === 'stats') return { ok: false, error: 'stats temporarily unavailable' }
    return backend.call(method, args)
  }
  const failingRender = () => fx.react.__render(fx.CompactorFace, { call: failingCall })
  failingRender()
  await fx.react.__settle()
  assert.match(textOf(failingRender()), /当前无法确认评估所属会话/)
  assert.doesNotMatch(textOf(failingRender()), /同输入差额/)
})

test('filter conflicts refresh authoritative settings before a retry merges only the local addition', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'off', filters: ['pytest-v1'] })
  const flashes = []
  let conflictOnce = true
  const call = async (method, args) => {
    if (method === 'updateSettings' && conflictOnce) {
      conflictOnce = false
      backend.calls.push({ method, args })
      backend.state.mode = 'shadow'
      backend.state.filters = ['pytest-v1', 'search-paths-v1']
      return { ok: false, error: '过滤器已在其他窗口更新，请刷新后重试' }
    }
    return backend.call(method, args)
  }
  const props = { call, flash: (msg, kind = 'ok') => flashes.push({ msg, kind }) }
  fx.react.__render(fx.CompactorFace, props)
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  let tree = fx.react.__render(fx.CompactorFace, props)
  const navigationGroup = [...walk(tree)].find(
    node => node.props?.className === 'dsh-mcp-compactor-group-btn' && textOf(node).includes('搜索与文件'),
  )
  assert.ok(navigationGroup)
  navigationGroup.props.onClick()
  await fx.react.__settle()
  tree = fx.react.__render(fx.CompactorFace, props)
  const toggleFor = (root, filterId) => [...walk(root)].find(
    node => node.type === fx.Toggle && node.props?.label === `切换过滤器 ${filterId}`,
  )
  assert.ok(toggleFor(tree, 'file-list-v1'))
  toggleFor(tree, 'file-list-v1').props.onChange(true)
  await fx.react.__settle()
  tree = fx.react.__render(fx.CompactorFace, props)

  const firstUpdate = backend.calls.filter(entry => entry.method === 'updateSettings')[0]
  assert.deepEqual(firstUpdate.args.expectedFilters, ['pytest-v1'])
  assert.deepEqual(Array.from(firstUpdate.args.expectedSettings.filters), ['pytest-v1'])
  assert.equal(firstUpdate.args.expectedSettings.mode, 'off')
  assert.equal(firstUpdate.args.expectedSettings.recall.enabled, true)
  const refreshAfterConflict = backend.calls.slice(backend.calls.indexOf(firstUpdate) + 1)
  assert.deepEqual(
    refreshAfterConflict.slice(0, 3).map(entry => entry.method).sort(),
    ['settings', 'stats', 'status'],
    'a stale snapshot must trigger a full authoritative refresh',
  )
  assert.equal(backend.calls.some(entry => entry.method === 'updateSettings' && entry !== firstUpdate), false)
  assert.ok(flashes.some(item => item.msg.includes('过滤器已在其他窗口更新')))
  assert.match(textOf(tree), /仅记录（Shadow）/)
  assert.equal(toggleFor(tree, 'search-paths-v1').props.on, true)
  assert.equal(toggleFor(tree, 'file-list-v1').props.on, false)

  toggleFor(tree, 'file-list-v1').props.onChange(true)
  await fx.react.__settle()
  const updates = backend.calls.filter(entry => entry.method === 'updateSettings')
  assert.equal(updates.length, 2)
  assert.deepEqual(updates[1].args.expectedFilters, ['pytest-v1', 'search-paths-v1'])
  assert.deepEqual(Array.from(updates[1].args.expectedSettings.filters), ['pytest-v1', 'search-paths-v1'])
  assert.equal(updates[1].args.expectedSettings.mode, 'shadow')
  assert.deepEqual(Array.from(Object.keys(updates[1].args.settings)), ['filters'],
    'the retry sends only the minimum settings diff against the refreshed snapshot')
  assert.deepEqual(backend.state.filters, ['pytest-v1', 'search-paths-v1', 'file-list-v1'])
  assert.equal(backend.state.mode, 'shadow')
})

test('a full-snapshot conflict refreshes the other window without applying a stale patch', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'off', filters: [] })
  const flashes = []
  let conflictOnce = true
  const call = async (method, args) => {
    if (method === 'updateSettings' && conflictOnce) {
      conflictOnce = false
      backend.calls.push({ method, args })
      backend.state.mode = 'active'
      backend.state.filters = ['file-list-v1']
      return { ok: false, error: '输出精简设置已在其他窗口更新，请刷新后同步或切换' }
    }
    return backend.call(method, args)
  }
  const props = { call, flash: (msg, kind = 'ok') => flashes.push({ msg, kind }) }
  fx.react.__render(fx.CompactorFace, props)
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  let tree = fx.react.__render(fx.CompactorFace, props)
  const group = [...walk(tree)].find((node) => node.props?.className === 'dsh-mcp-compactor-group-btn'
    && textOf(node).includes('搜索与文件'))
  assert.ok(group)
  group.props.onClick()
  await fx.react.__settle()
  tree = fx.react.__render(fx.CompactorFace, props)
  const toggle = [...walk(tree)].find((node) => node.type === fx.Toggle
    && node.props?.label === '切换过滤器 file-list-v1')
  assert.ok(toggle)
  toggle.props.onChange(true)
  await fx.react.__settle()

  const updates = backend.calls.filter((entry) => entry.method === 'updateSettings')
  assert.equal(updates.length, 1, 'a stale patch must not be retried automatically')
  assert.deepEqual(Array.from(Object.keys(updates[0].args.settings)), ['filters'])
  assert.deepEqual(Array.from(updates[0].args.settings.filters), ['file-list-v1'])
  assert.equal(updates[0].args.expectedSettings.mode, 'off')
  assert.deepEqual(Array.from(updates[0].args.expectedSettings.filters), [])
  assert.equal(updates[0].args.expectedSettings.recall.enabled, true)
  assert.deepEqual(backend.state.filters, ['file-list-v1'], 'the other window setting wins')
  assert.equal(backend.state.mode, 'active')
  assert.ok(flashes.some((item) => item.kind === 'err'
    && item.msg.includes('输出精简设置已在其他窗口更新')))

  tree = fx.react.__render(fx.CompactorFace, props)
  const activeRadio = [...walk(tree)].find((node) => node.props?.role === 'radio'
    && textOf(node).includes('启用'))
  assert.equal(activeRadio?.props?.['aria-checked'], true,
    'the refreshed view shows the other window settings, ready for an explicit sync or switch')
})

test('navigation recommendations require complete admission evidence from the host', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'off', filters: [] })
  const render = () => fx.react.__render(fx.CompactorFace, { call: backend.call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()

  let tree = render()
  assert.match(textOf(tree), /已验证的可逆规则/)
  const search = [...walk(tree)].find((node) => node.props?.type === 'search')
  assert.ok(search)
  search.props.onChange({ target: { value: 'search-paths-v1' } })
  await fx.react.__settle()
  tree = render()
  const card = [...walk(tree)].find(
    (node) => node.props?.className === 'dsh-mcp-compactor-filter' && textOf(node).includes('search-paths-v1'),
  )
  assert.ok(card)
  const text = textOf(card)
  assert.match(text, /候选：可评估/)
  assert.match(text, /准入：推荐/)
  assert.match(text, /主动模式：允许/)
  assert.match(text, /操作：rg -n/)
  assert.match(text, /当前可用操作：rg -n · git grep -n · grep -nH · Select-String/)
  assert.match(text, /平台：win32 · linux · darwin（当前 win32）/)
  assert.match(text, /验证版本：0\.3\.0-rc\.4/)
  assert.match(text, /当前宿主版本：0\.3\.0-rc\.4/)
})

test('legacy hosts without admission fields never promote reversible rules to verified', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'off', filters: [], omitAdmission: true })
  const render = () => fx.react.__render(fx.CompactorFace, { call: backend.call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()

  let tree = render()
  assert.doesNotMatch(textOf(tree), /已验证的可逆规则/)
  assert.equal([...walk(tree)].some(
    (node) => node.type === fx.Btn && node.props?.children === '添加可逆规则',
  ), false)
  const search = [...walk(tree)].find((node) => node.props?.type === 'search')
  search.props.onChange({ target: { value: 'search-paths-v1' } })
  await fx.react.__settle()
  tree = render()
  const card = [...walk(tree)].find(
    (node) => node.props?.className === 'dsh-mcp-compactor-filter' && textOf(node).includes('search-paths-v1'),
  )
  assert.ok(card)
  assert.match(textOf(card), /准入：资格未知/)
})

test('an admission verified only on another platform stays unknown and is not recommended', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({
    mode: 'off',
    filters: [],
    supportedFilterSpecs: filterSpecsForStatus({ platform: 'linux', hostVersion: '0.3.0-rc.4' }),
  })
  const render = () => fx.react.__render(fx.CompactorFace, { call: backend.call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()

  let tree = render()
  assert.doesNotMatch(textOf(tree), /已验证的可逆规则/)
  assert.equal([...walk(tree)].some(
    (node) => node.type === fx.Btn && node.props?.children === '添加可逆规则',
  ), false)
  const search = [...walk(tree)].find((node) => node.props?.type === 'search')
  search.props.onChange({ target: { value: 'search-paths-v1' } })
  await fx.react.__settle()
  tree = render()
  const card = [...walk(tree)].find(
    (node) => node.props?.className === 'dsh-mcp-compactor-filter' && textOf(node).includes('search-paths-v1'),
  )
  assert.ok(card)
  const text = textOf(card)
  assert.match(text, /候选：可评估/)
  assert.match(text, /准入：资格未知/)
  assert.match(text, /主动模式：保留原文/)
  assert.match(text, /平台：win32 · linux · darwin（当前 linux）/)
  assert.match(text, /未覆盖操作：rg -n · git grep -n · grep -nH/)
  assert.doesNotMatch(text, /准入：推荐/)
})

test('a host version without matching evidence stays unknown, labels active preservation, and still allows configuration', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({
    mode: 'active',
    filters: [],
    supportedFilterSpecs: filterSpecsForStatus({ platform: 'win32', hostVersion: '0.3.0-rc.5' }),
  })
  const render = () => fx.react.__render(fx.CompactorFace, { call: backend.call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()

  let tree = render()
  assert.doesNotMatch(textOf(tree), /已验证的可逆规则/)
  assert.equal([...walk(tree)].some(
    (node) => node.type === fx.Btn && node.props?.children === '添加可逆规则',
  ), false)
  const search = [...walk(tree)].find((node) => node.props?.type === 'search')
  search.props.onChange({ target: { value: 'file-list-v1' } })
  await fx.react.__settle()
  tree = render()
  const card = [...walk(tree)].find(
    (node) => node.props?.className === 'dsh-mcp-compactor-filter' && textOf(node).includes('file-list-v1'),
  )
  assert.ok(card)
  const text = textOf(card)
  assert.match(text, /候选：可评估/)
  assert.match(text, /准入：资格未知/)
  assert.match(text, /主动模式：保留原文/)
  assert.match(text, /平台：win32 · linux · darwin（当前 win32）/)
  assert.match(text, /验证版本：0\.3\.0-rc\.4/)
  assert.match(text, /当前宿主版本：0\.3\.0-rc\.5/)

  const toggle = [...walk(card)].find(
    (node) => node.type === fx.Toggle && node.props?.label === '切换过滤器 file-list-v1',
  )
  assert.ok(toggle)
  assert.equal(toggle.props.on, false)
  toggle.props.onChange(true)
  await fx.react.__settle()
  assert.deepEqual(backend.state.filters, ['file-list-v1'])
  assert.equal(backend.state.mode, 'active')
})

test('only explicitly optimizable bypass reasons enter the opportunity list', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({
    mode: 'active',
    filters: ['pytest-v1'],
    stats: {
      totalCalls: 15,
      byReason: {
        'git-diff-v1-bypass-flag': 2,
        'git-log-v1-bypass-flag': 1,
        'binary-output': 3,
        'sidecar-capacity-unknown': 1,
        'no-matching-template': 4,
        'custom-unclassified': 5,
      },
      bypassBytesByReason: {
        'git-diff-v1-bypass-flag': 900,
        'git-log-v1-bypass-flag': 500,
        'binary-output': 700,
        'sidecar-capacity-unknown': 600,
        'no-matching-template': 400,
        'custom-unclassified': 300,
      },
    },
  })
  const render = () => fx.react.__render(fx.CompactorFace, { call: backend.call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  const text = textOf(render())
  assert.match(text, /拒绝 · 显式格式要求 ×2 · 900 B/)
  assert.match(text, /保护 · 二进制输出 ×3 · 700 B/)
  assert.match(text, /拒绝 · 原文缓存容量未知 ×1 · 600 B/)
  assert.match(text, /可优化 · 没有匹配的命令规则 ×4 · 400 B/)
  assert.match(text, /未知 · custom-unclassified ×5 · 300 B/)
  assert.match(text, /优化机会：没有匹配的命令规则 · 400 B/)
  assert.doesNotMatch(text, /优化机会：显式格式要求/)
  assert.doesNotMatch(text, /优化机会：二进制输出/)
})

test('ambiguous Git commit recall outcomes use a localized reason instead of leaking the internal code', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({
    mode: 'active',
    filters: ['git-log-v1'],
    stats: {
      totalCalls: 1,
      byReason: { 'recall-ambiguous-commit': 1 },
      bypassBytesByReason: { 'recall-ambiguous-commit': 128 },
      recallOutcomes: { 'recall-ambiguous-commit': 1 },
    },
  })
  const render = () => fx.react.__render(fx.CompactorFace, { call: backend.call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  const text = textOf(render())
  assert.match(text, /拒绝 · 提交哈希前缀不唯一 ×1 · 128 B/)
  assert.match(text, /回读结果：提交哈希前缀不唯一 ×1/)
  assert.doesNotMatch(text, /recall-ambiguous-commit/)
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

test('missing recall cost and net savings stay unknown instead of being derived by the client', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'active', filters: ['pytest-v1'] })
  delete backend.state.stats.netSavedBytes
  delete backend.state.stats.recallRequestBytes
  const render = () => fx.react.__render(fx.CompactorFace, { call: backend.call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  const tree = render()
  const netCard = [...walk(tree)].find(
    (node) => node.props?.className === 'dsh-mcp-ctx-stat' && textOf(node).includes('回读后净收益'),
  )
  assert.ok(netCard)
  const text = textOf(netCard)
  assert.match(text, /^—/)
  assert.match(text, /数据未知/)
  assert.doesNotMatch(text, /净减少|净增加/)
})

test('legacy, incomplete and unsampled audit data are shown separately', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'active', filters: ['pytest-v1'] })
  Object.assign(backend.state.stats, {
    totalCalls: null,
    replaced: null,
    shadowMatches: null,
    bypassed: null,
    recalled: null,
    rawBytes: null,
    afterBytes: null,
    savedBytes: null,
    savedTokens: null,
    shadowRawBytes: null,
    shadowSavedBytes: null,
    recallBytes: null,
    recallRequestBytes: null,
    recallMisses: null,
    netSavedBytes: null,
    legacy: { records: 2, byVersion: {} },
    incompleteRecords: 1,
    byEstimator: {},
    byCallType: {},
    recallOutcomes: {},
    auditWrites: { succeeded: 4, failed: 1 },
    daily: [],
  })
  const render = () => fx.react.__render(fx.CompactorFace, { call: backend.call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  const text = textOf(render())
  assert.match(text, /调用样本未知/)
  assert.match(text, /当前版本尚未采样/)
  assert.match(text, /旧版本记录 2 条，未并入当前统计/)
  assert.match(text, /当前记录缺少字段 1 条，相关指标已标记未知/)
  assert.match(text, /审计写入：成功 4 · 失败 1/)
  assert.match(text, /数据未知/)
})

test('mixed estimators, missing token fields, and unknown buckets keep the RPC statistics scoped', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({ mode: 'active', filters: ['pytest-v1'] })
  Object.assign(backend.state.stats, {
    totalCalls: 4,
    replaced: 2,
    shadowMatches: 2,
    bypassed: 1,
    recalled: 1,
    rawBytes: 300,
    afterBytes: 180,
    savedBytes: 120,
    rawTokens: null,
    afterTokens: null,
    savedTokens: null,
    shadowRawBytes: 1000,
    shadowAfterBytes: null,
    shadowSavedBytes: null,
    shadowSavedTokens: null,
    recallBytes: 60,
    recallRequestBytes: 24,
    recallMisses: 0,
    netSavedBytes: 36,
    metrics: {
      activeBytes: true,
      activeTokens: false,
      shadowBytes: false,
      shadowTokens: false,
      recallBytes: true,
      recallRequestBytes: true,
      recallTokens: false,
      netSavedBytes: true,
      activeEstimators: ['utf16-4-v1', 'bytes-4-v1'],
      shadowEstimators: ['utf16-4-v1', 'bytes-4-v1'],
    },
    byEstimator: {
      'utf16-4-v1': {
        calls: 4, savedBytes: 40, savedTokens: 5, shadowSavedBytes: 200, shadowSavedTokens: 9,
      },
      'bytes-4-v1': {
        calls: 2, savedBytes: 80, savedTokens: 15, shadowSavedBytes: null, shadowSavedTokens: null,
      },
    },
    byFilter: {
      'pytest-v1': { calls: 3, replaced: 2, shadowMatches: 1, savedBytes: null, savedTokens: null },
      'json-toon-v1': { calls: 1, replaced: 0, shadowMatches: 1, savedBytes: 80, savedTokens: 15 },
    },
    byReason: { 'shell-control-operator': 1 },
    bypassBytesByReason: { 'shell-control-operator': null },
    recallOutcomes: { hit: 1 },
    daily: [
      {
        date: '2026-12-23',
        observed: true,
        calls: 1,
        activeCalls: 1,
        shadowCalls: 0,
        replaced: 0,
        shadowMatches: 0,
        rawBytes: null,
        afterBytes: null,
        savedBytes: null,
        savedTokens: null,
        shadowRawBytes: 0,
        shadowAfterBytes: 0,
        shadowSavedBytes: 0,
        shadowSavedTokens: 0,
        incompleteRecords: 1,
        incompleteByField: { rawBytes: 1 },
        byEstimator: {},
        metrics: {
          activeBytes: false,
          activeTokens: false,
          shadowBytes: null,
          shadowTokens: null,
          recallBytes: null,
          recallRequestBytes: null,
          recallTokens: null,
          netSavedBytes: false,
          activeEstimators: [],
          shadowEstimators: [],
        },
      },
      {
        date: '2026-12-24',
        observed: true,
        calls: 4,
        activeCalls: 2,
        shadowCalls: 2,
        replaced: 2,
        shadowMatches: 2,
        rawBytes: 300,
        afterBytes: 180,
        savedBytes: 120,
        savedTokens: null,
        shadowRawBytes: 1000,
        shadowAfterBytes: null,
        shadowSavedBytes: null,
        shadowSavedTokens: null,
        recallCalls: 1,
        recallBytes: 60,
        recallRequestBytes: 24,
        netSavedBytes: 36,
        incompleteRecords: 0,
        incompleteByField: {},
        byEstimator: {
          'utf16-4-v1': {
            calls: 2, recalls: 1, activeCalls: 1, shadowCalls: 1,
            savedTokens: 5, shadowSavedTokens: 9, recallTokensKnown: true,
          },
          'bytes-4-v1': {
            calls: 2, recalls: 0, activeCalls: 1, shadowCalls: 1,
            savedTokens: 15, shadowSavedTokens: null, recallTokensKnown: true,
          },
        },
        metrics: {
          activeBytes: true,
          activeTokens: false,
          shadowBytes: false,
          shadowTokens: false,
          recallBytes: true,
          recallRequestBytes: true,
          recallTokens: false,
          netSavedBytes: true,
          activeEstimators: ['utf16-4-v1', 'bytes-4-v1'],
          shadowEstimators: ['utf16-4-v1', 'bytes-4-v1'],
        },
      },
    ],
  })
  const render = () => fx.react.__render(fx.CompactorFace, { call: backend.call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  const tree = render()
  const text = textOf(tree)

  const tokenCard = [...walk(tree)].find(
    (node) => node.props?.className === 'dsh-mcp-ctx-stat' && textOf(node).includes('累计节省 Token'),
  )
  assert.ok(tokenCard)
  assert.match(textOf(tokenCard), /^—/)
  assert.match(textOf(tokenCard), /按估算器分列：utf16-4-v1 5 · bytes-4-v1 15/)
  assert.doesNotMatch(textOf(tokenCard), /节省 20 token|累计节省 Token 20/)

  const shadowCard = [...walk(tree)].find(
    (node) => node.props?.className === 'dsh-mcp-ctx-stat' && textOf(node).includes('影子预估减少字节'),
  )
  assert.ok(shadowCard)
  assert.match(textOf(shadowCard), /^—/)
  assert.match(textOf(shadowCard), /数据未知/)

  const netCard = [...walk(tree)].find(
    (node) => node.props?.className === 'dsh-mcp-ctx-stat' && textOf(node).includes('回读后净收益'),
  )
  assert.ok(netCard)
  assert.match(textOf(netCard), /回读后净减少 36 B/)
  assert.match(textOf(netCard), /回读 84 B · 未命中 0 次/)

  const estimatorNote = [...walk(tree)].find(
    (node) => node.props?.className === 'dsh-mcp-compactor-note' && textOf(node).startsWith('估算器：'),
  )
  assert.ok(estimatorNote)
  assert.match(textOf(estimatorNote), /utf16-4-v1 ×4 · 主动 5 token · 影子 9 token/)
  assert.match(textOf(estimatorNote), /bytes-4-v1 ×2 · 主动 15 token · 影子 Token 未知/)

  const todaySlots = [...walk(tree)].filter(
    (node) => node.props?.className === 'dsh-mcp-compactor-bar-slot'
      && String(node.props.title).includes('2026-12-24：'),
  )
  assert.equal(todaySlots.length, 2)
  const activeSlot = todaySlots.find((node) => /按估算器分列：utf16-4-v1 5 · bytes-4-v1 15/.test(node.props.title))
  assert.ok(activeSlot)
  assert.doesNotMatch(activeSlot.props.title, /20 token/)
  assert.ok([...walk(activeSlot)].some((node) => node.props?.className === 'dsh-mcp-compactor-bar-empty'))
  assert.ok(![...walk(activeSlot)].some((node) => node.props?.className?.includes('dsh-mcp-compactor-bar-fill')))

  const unknownDaySlot = [...walk(tree)].find(
    (node) => node.props?.className === 'dsh-mcp-compactor-bar-slot'
      && String(node.props.title).includes('2026-12-23：')
      && String(node.props.title).includes('Token 数据未知'),
  )
  assert.ok(unknownDaySlot)
  assert.match(unknownDaySlot.props.title, /Token 数据未知/)

  const shadowSlots = [...walk(tree)].filter(
    (node) => node.props?.className === 'dsh-mcp-compactor-bar-slot'
      && String(node.props.title).includes('2026-12-24：')
      && String(node.props.title).includes('按估算器分列：utf16-4-v1 9 · bytes-4-v1 未知'),
  )
  assert.equal(shadowSlots.length, 1)
  assert.match(shadowSlots[0].props.title, /按估算器分列：utf16-4-v1 9 · bytes-4-v1 未知/)

  assert.match(text, /Pytest 失败摘要 · 减少 数据未知 · 2 次/)
  assert.match(text, /保护放行 1 次 · 数据未知/)
  assert.match(text, /保护 · 复合命令或重定向 ×1 · 数据未知/)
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
  assert.doesNotMatch(
    fx.COMPACTOR_FILTER_META['kubectl-v1'].description,
    /100% 无损/,
    'kubectl column compaction must not claim a lossless transformation',
  )
})

function createDriftBackend({ failSyncOnce = false, mismatchSyncOnce = false } = {}) {
  const backend = createCompactorBackend({ mode: 'off', filters: ['pytest-v1'] })
  let live = {
    mode: 'active',
    filters: ['pytest-v1'],
    recall: { ...backend.state.recall },
  }
  let syncFailures = failSyncOnce ? 1 : 0
  let syncMismatches = mismatchSyncOnce ? 1 : 0
  const saved = () => ({
    mode: backend.state.mode,
    filters: [...backend.state.filters],
    recall: { ...backend.state.recall },
  })
  const liveView = () => ({
    mode: live.mode,
    filters: [...live.filters],
    recall: { ...live.recall },
  })
  const mismatched = () => JSON.stringify(saved()) !== JSON.stringify(liveView())
  const recallRegistered = () => live.mode === 'active' && live.filters.length > 0 && live.recall.enabled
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
        filters: [...live.filters],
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
  assert.equal(radioNamed(tree, '启用').props['aria-checked'], true, 'the selected mode must reflect the running executor')
  assert.equal(radioNamed(tree, '关闭').props['aria-checked'], false)
  assert.ok(mismatchNotice(tree))
  assert.match(textOf(tree), /当前实例仍按「启用」执行，已保存设置为「关闭」/)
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

test('CompactorFace hides evaluation details and disables allocation when the host cannot confirm a session target', async (t) => {
  const fx = loadClient()
  const backend = createCompactorBackend({
    mode: 'off',
    filters: [],
    evaluation: null,
    evaluationAvailability: { available: false, reason: 'ambiguous-session' },
  })
  const render = () => fx.react.__render(fx.CompactorFace, { call: backend.call })
  render()
  t.after(() => fx.react.__unmount(fx.CompactorFace))
  await fx.react.__settle()
  const tree = render()
  const text = textOf(tree)
  assert.match(text, /当前无法确认评估所属会话/)
  assert.match(text, /累计节省 Token/)
  assert.equal([...walk(tree)].some(
    (node) => node.type === fx.Btn && node.props?.children === '评估推荐规则' && node.props?.disabled !== true,
  ), false)
  assert.equal([...walk(tree)].some(
    (node) => node.type === fx.Btn && node.props?.children === '停止评估',
  ), false)
  assert.equal([...walk(tree)].some(
    (node) => node.props?.className === 'dsh-mcp-compactor-eval-toggle',
  ), false, 'session-unavailable state must not render the custom candidate selector')
  assert.equal([...walk(tree)].some(
    (node) => node.type === 'input' && node.props?.type === 'checkbox',
  ), false, 'session-unavailable state must not render candidate checkboxes')
  assert.equal(backend.calls.some((entry) => entry.method === 'startEvaluation'), false)
})

test('CompactorFace clears stale evaluation details when start or stop loses confirmed ownership', async (t) => {
  for (const failingMethod of ['stopEvaluation', 'startEvaluation']) {
    await t.test(failingMethod, async (t) => {
      const fx = loadClient()
      const state = failingMethod === 'stopEvaluation'
        ? {
          mode: 'active',
          filters: ['pytest-v1'],
          evaluation: {
            state: 'active',
            evaluatedCalls: 2,
            unevaluatedCalls: 0,
            deltaBytes: 512,
            expiresAt: '2026-12-27T12:30:00.000Z',
            candidateFilters: ['pytest-v1'],
          },
        }
        : {
          mode: 'off',
          filters: [],
          evaluation: {
            state: 'off',
            evaluatedCalls: 0,
            unevaluatedCalls: 0,
            deltaBytes: 0,
            expiresAt: null,
            candidateFilters: [],
          },
        }
      const backend = createCompactorBackend(state)
      let fail = true
      const call = async (method, args) => {
        if (method === failingMethod && fail) {
          fail = false
          backend.calls.push({ method, args })
          throw new Error('无法确认评估目标会话')
        }
        return backend.call(method, args)
      }
      const render = () => fx.react.__render(fx.CompactorFace, { call })
      render()
      t.after(() => fx.react.__unmount(fx.CompactorFace))
      await fx.react.__settle()
      let tree = render()
      const action = [...walk(tree)].find((node) => node.type === fx.Btn
        && node.props?.children === (failingMethod === 'stopEvaluation' ? '停止评估' : '评估推荐规则'))
      assert.ok(action)
      await action.props.onClick()
      await fx.react.__settle()
      tree = render()
      assert.match(textOf(tree), /当前无法确认评估所属会话/)
      assert.equal([...walk(tree)].some((node) => node.type === fx.Btn
        && (node.props?.children === '停止评估' || node.props?.children === '评估推荐规则')
        && node.props?.disabled !== true), false)
    })
  }
})

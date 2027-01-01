
// ⚠️ 写这一组用例时必须记住两条（都踩过不止一次）：
//   1. **client 跑在 vm 里**：它返回的数组/对象与主 realm 的原型不同，`assert.deepEqual` 是
//      `deepStrictEqual`（会**比原型**），于是"内容完全相同"的两个数组会以
//      "same structure but are not reference-equal" 失败，而错误信息里 actual 与 expected
//      长得一模一样，极难看出原因。比较数组用 `.length` / 逐项断言，或先用 `Array.from` 重建。
//   2. **hook-renderer 只渲染 root**：子组件留成元素节点，所以子组件的**渲染结果**拿不到，
//      但它的 **props** 拿得到（`ofType(tree, Component)[0].props`）。要验子组件的输出，
//      直接调用子组件（它们大多是纯函数，见 ServerDetail / SkillDetail 的注释）。

// 面板「外壳」（标题栏 / 第二行 / 通知条 / 详情操作栏 / 列表底栏）的不变量。
//
// 这一组的存在理由，全部来自**真机上看得见、而测试网里空着**的那几处：
//
//   1. MCP_CSS 是一个模板字符串。注释里出现一个反引号就会把它**提前截断**，
//      后面的 CSS 被当成 JS 解析；真机表现是「插件加载失败：mcp is not defined」
//      （`dsh-mcp-tabs` 被读成 `dsh` 减 `mcp` 减 `tabs`），而当时 480 个用例全绿——
//      因为所有 CSS 扫描器都是**文本**扫描，读到的仍然「是一段合法 CSS」。
//      这是本项目唯一一类「测试全绿、面板完全打不开」的缺陷，所以单独钉死。
//   2. 作用域条搬进第二行的 grid 之后，它从「撑满整行」变成「收缩到内容」，
//      里面的滚动条 clientWidth 只剩 47px，整条只剩一个「…8」按钮。
//      纯文本断言看不见宽度，只有真机 getComputedStyle/clientWidth 看得见，
//      所以这里钉住那条**给它剩余宽度**的规则本身。
//   3. 第二行（模式分段 + 作用域药丸 + 连接状态）只许有一个渲染者。曾经技能面自己
//      又画了一条 bar，于是标题栏上并排出现 MCP | 技能 | 管理 | 市场 四个标签。
//   4. 详情操作栏是**槽位**：[主行为] + [次要行为] + [⋯ 更多]。槽位数钉死，新增动作
//      才有唯一去处，头部才不会因为多一个按钮就换行。
//
// ⚠️ 假 React **不会展开子组件**：`h(Btn, …)` / `h(Notice, …)` / `h(actionBar 里的 ⋯)`
// 在树里只是 `{ type, props }`。所以凡是断言「某个组件画出来的东西」，要么读它的 props，
// 要么先确认它是不是普通元素——写错了会变成永远为真的空断言。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { createHookRenderer } from '../test-support/hook-renderer.mjs'

// Source-shape contracts compare canonical newlines on Windows and Unix.
const clientSource = (await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
const exportMarker = 'exports.inject = pluginInject;'
const instrumentedClient = clientSource.replace(
  exportMarker,
  `${exportMarker}
exports.__chrome = { McpTab, McpMarketView, SkillInstallModal, Btn, ServerList, ServerDetailPane, WorkspaceExportModal, SkillsPanel, ServerDetail, SkillDetail, Notice, DropMenu, ICONS, connectionAnomalyOf, connectionDiagText, base64FromBytes, skillImportPayloadOf, importSkillFile, recentLogLines, mcpStatsText, skillStatsText, sortServers, sortSkills, skillScopeTabs, skillGroups, skillGroupKey, skillScopeOptions, skillTargetOptions, classifyHubError, catalogForScope, SORT_KEYS, deferAllState, workspacePresentation, setLocaleActiveForTest: (value) => { localeActive = value } };`,
)
assert.notEqual(instrumentedClient, clientSource, 'client test export marker must stay current')

/** 两张样式表拼成的那一张（与 theme-contract 同一套提取口径）。 */
function extractPanelCss(source) {
  const pattern = /const ([A-Z][A-Z0-9_]*_CSS) = `([\s\S]*?)`;/g
  return [...source.matchAll(pattern)].map((match) => match[2]).join('\n')
}
const css = extractPanelCss(clientSource)

// ── 假 React（与 detail-panes / skills-client 同一手法）────────────────────
function loadClientInternals(hookRenderer = null) {
  const stores = new Map()
  let current = null
  const react = hookRenderer ?? {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      const rest = props ?? {}
      const withChildren = children.length === 0
        ? rest
        : { ...rest, children: children.length === 1 ? children[0] : children }
      return { type, props: withChildren, children }
    },
    useCallback: (callback) => callback,
    useEffect(fn) { react.__effects.push(fn) },
    useLayoutEffect(fn) { react.__effects.push(fn) },
    useMemo: (factory) => factory(),
    useRef: (value) => ({ current: value }),
    useState(initial) {
      const store = current
      const index = store.cursor
      store.cursor += 1
      if (index >= store.values.length) store.values[index] = typeof initial === 'function' ? initial() : initial
      const set = (next) => {
        const value = typeof next === 'function' ? next(store.values[index]) : next
        if (value !== store.values[index]) { store.values[index] = value; store.dirty = true }
      }
      return [store.values[index], set]
    },
    __effects: [],
    __render(Component, props) {
      let store = stores.get(Component)
      if (store === undefined) { store = { values: [], cursor: 0, dirty: false }; stores.set(Component, store) }
      let tree
      let guard = 0
      const previous = current
      current = store
      try {
        do {
          store.dirty = false
          store.cursor = 0
          tree = Component(props)
          guard += 1
        } while (store.dirty && guard < 50)
      } finally {
        current = previous
      }
      return tree
    },
  }
  let client
  vm.runInNewContext(instrumentedClient, {
    console,
    document: { querySelector: () => null, createElement: () => ({ dataset: {} }) },
    navigator: {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setInterval,
    setTimeout,
    clearInterval,
    clearTimeout,
    window: { __ModuleLoader__: { load(definition) { client = definition.factory(() => react) } } },
  })
  /** 跑掉挂起的首屏 useEffect，并让 async 的 setState 落地（否则断言在初始 state 上空转）。 */
  const settle = hookRenderer?.__settle ?? (async () => {
    for (const effect of react.__effects.splice(0)) {
      await effect()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  })
  // 面板里的定时器只用来做轮询与 toast 超时；测试里给一个不落地的替身就够了。
  const timer = { timeout: () => () => {}, interval: () => () => {}, dispose() {} }
  return { ...client.__chrome, __render: react.__render, __settle: settle, timer }
}

const collectAll = (tree, predicate, out = []) => {
  if (tree === null || tree === undefined || typeof tree !== 'object') return out
  if (Array.isArray(tree)) { for (const child of tree) collectAll(child, predicate, out); return out }
  if (predicate(tree)) out.push(tree)
  for (const child of tree.children ?? []) collectAll(child, predicate, out)
  return out
}
const classOf = (node) => String(node?.props?.className ?? '')
const hasClass = (node, cls) => classOf(node).split(/\s+/).includes(cls)
const byClass = (tree, cls) => collectAll(tree, (node) => hasClass(node, cls))
const ofType = (tree, Component) => collectAll(tree, (node) => node.type === Component)
const textOf = (node, out = []) => {
  if (node === null || node === undefined || typeof node === 'boolean') return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { for (const child of node) textOf(child, out); return out }
  for (const child of node.children ?? []) textOf(child, out)
  return out
}

// ═══ ① 样式常量不得被提前截断 ═══════════════════════════════════════════════
test('样式常量的模板字符串不得被注释里的反引号提前截断', () => {
  // 事故现场：把 `.dsh-mcp-tabs` 这类类名**用反引号包起来**写进 CSS 注释之后，
  // MCP_CSS 在那一行就结束了，剩下的 CSS 变成 JS 表达式，
  // 真机 = 「dsh-toolbox-ui: import failed: mcp is not defined」，面板整个打不开。
  // 计数法最贴近真实解析：从一个常量的开引号到下一个常量的声明之间，
  // 只允许有**一个**反引号（它自己的收尾）。
  const segments = [
    ['MCP_CSS', 'const MCP_CSS = `', 'const SKILLS_CSS = '],
    ['SKILLS_CSS', 'const SKILLS_CSS = `', 'const CALL_LOG_CSS = '],
    ['CALL_LOG_CSS', 'const CALL_LOG_CSS = `', 'const h = React2.createElement;'],
  ]
  for (const [name, open, next] of segments) {
    const from = clientSource.indexOf(open)
    const to = clientSource.indexOf(next, from + open.length)
    assert.ok(from >= 0 && to > from, `找不到 ${name} 的正文范围`)
    const body = clientSource.slice(from + open.length, to)
    assert.equal((body.match(/`/g) ?? []).length, 1,
      `${name} 的正文里出现了反引号：模板字符串会提前结束，后面的 CSS 会被当成 JS 解析`
      + '（真机表现是插件加载失败，而不是某个样式没生效）')
  }
})

// ═══ ② 第二行只由外壳渲染 ═══════════════════════════════════════════════════
test('第二行（模式分段 / 作用域药丸 / 连接状态）只有一个渲染者', () => {
  assert.equal((clientSource.match(/className: 'dsh-mcp-sub'/g) ?? []).length, 1,
    '第二行的容器只能出现一次——两个渲染者就是「两套 UI」的来源')
  const skillsStart = clientSource.indexOf('const SkillsPanel = ')
  const skillsEnd = clientSource.indexOf('const McpOverlay = ')
  assert.ok(skillsStart > 0 && skillsEnd > skillsStart, '找不到 SkillsPanel 的范围')
  const skillsPanel = clientSource.slice(skillsStart, skillsEnd)
  // dsh-mcp-chips 不在名单里：技能面的**市场**也用这对药丸（分类），那是市场视图的一部分，
  // 与第二行的作用域药丸不是同一处。这里禁的是第二行本身。
  for (const cls of ['dsh-mcp-sub', 'dsh-mcp-sub-scope', 'dsh-mcp-seg', 'dsh-mcp-runtime']) {
    assert.equal(skillsPanel.includes(cls), false,
      `技能面不得再自己画 ${cls}（能力层与模式层都归外壳）`)
  }
  // 模式层只有一份定义，两个能力面读同一份、放在同一个位置。
  assert.equal((clientSource.match(/const SKILL_MODES = \[/g) ?? []).length, 1)
  assert.match(clientSource, /seg\(SKILL_MODES, mode, setMode, t\('模式'\)\)/)
})

test('作用域条在第二行里必须吃掉中间那一列的剩余宽度', () => {
  // 事故现场：.dsh-mcp-tabs-wrap 自己是 flex:none（它原本是**列**容器的直接子元素，靠
  // stretch 撑满），搬进第二行的 grid 之后收缩到内容宽度，里面的滚动条 clientWidth
  // 只剩 47px——真机上整条只剩一个「…8」按钮，作用域一个都点不到。
  assert.match(css, /\.dsh-mcp-sub-scope \.dsh-mcp-tabs-wrap\{flex:1 1 auto;min-width:0\}/,
    '作用域条必须显式撑满第二行的中间列，否则会塌成一个省略号按钮')
})

// ═══ ③ 能力层顺序与职责 ═══════════════════════════════════════════════════
test('能力层按 MCP、技能、工具、精简、上下文顺序渲染，工具页、精简页与上下文页独立承载', () => {
  const start = clientSource.indexOf('const ABILITY_TABS = [')
  const end = clientSource.indexOf('];', start)
  assert.ok(start > 0 && end > start, '找不到能力层定义')
  const body = clientSource.slice(start, end)
  const ids = [...body.matchAll(/id: '([^']+)'/g)].map((match) => match[1])
  assert.deepEqual(ids, ['mcp', 'skills', 'tool-loading', 'compactor', 'context'])
  assert.match(body, /id: 'tool-loading',[\s\S]*label: '工具'/)
  assert.match(body, /id: 'compactor',[\s\S]*label: '精简'/)
  assert.match(body, /id: 'context',[\s\S]*label: '上下文'/)
  assert.match(clientSource, /ability === 'tool-loading'/, '工具标签必须切换到独立工具页')
  assert.match(clientSource, /ability === 'compactor'[\s\S]{0,80}CompactorFace/, '精简标签必须切换到输出精简面板')
  // 上下文面是**观测**：它必须渲染那块只读面板，而不是复用配置页。
  assert.match(clientSource, /ability === 'context'[\s\S]{0,80}ContextFace/, '上下文标签必须切换到上下文面板')
  assert.match(clientSource, /onToggleDefer: toggleDeferOne/, 'MCP 页必须继续持有服务器延迟开关')
  assert.match(clientSource, /deferAllAction/, 'MCP 页必须继续提供全部延迟动作')
})

// ═══ ③b 导出出口：项目层与全局层都要有，且合成一句警告 ═════════════════════
//
// 为什么钉这一段：R9 之前**没有任何测试覆盖导出界面**（`exportOpen` / `WorkspaceExportModal`
// 在 test/ 下 0 次出现），而缺陷恰好就长在这个空档里——全局标签页没有导出按钮，用户只能
// 在"项目页 → 全局共享"那个只读子标签里看见它们，却导不出来。
//
// R9 补这颗按钮时把它画成了 `.dsh-mcp-body` 的**第三个直接子元素**，而那是 `display:flex`
// 的行容器——按钮于是自成一列（约 130px + 14px 间距），列表与详情一起被挤窄，用户当场
// 指出「直接整体向右挤压，而且特别丑」。现在导出与它逆向的「导入 MCP」同居标题栏，
// 所以下面第一条断言改成**渲染树**：位置、文案、点击效果，三者都验。
const renderExportTab = async (internals, rows) => {
  const callMcp = async (method) => {
    if (method === 'listWorkspaces') return { ok: true, workspaces: [{ path: '/tmp/ws-a', name: 'ws-a', serverCount: 0 }] }
    if (method === 'getWorkspaceView') return { ok: true, servers: rows, global: [], exclude: [], revision: 'r1' }
    return { ok: true, servers: rows, revealRevision: '' }
  }
  const props = { remotes: { mcp: callMcp, skills: async () => ({ ok: true, skills: [] }) }, timer: internals.timer, pluginManager: null, floating: true, onClose() {} }
  internals.__render(internals.McpTab, props)
  await internals.__settle()
  return { props, tree: internals.__render(internals.McpTab, props) }
}

/** 标题栏动作区里那颗导出的按钮。文案随作用域变，所以按文本找。
 *  ⚠️ 假 React 不展开子组件：`h(Btn, { children: '导出全局' })` 的文字在 **props** 里，
 *  元素自身的 `children` 数组是空的（子节点是第 3 个参数时才进那个数组）。 */
const actionLabel = (node) => {
  const own = node?.props?.children
  if (typeof own === 'string') return own
  if (Array.isArray(own)) return own.filter((child) => typeof child === 'string').join('')
  return textOf(node).join('')
}
const exportButtonOf = (tree, label) => {
  const regions = byClass(tree, 'dsh-mcp-head-actions')
  assert.equal(regions.length, 1, '标题栏要有唯一的动作区')
  const buttons = regions[0].children.filter(Boolean)
  const found = buttons.find((node) => actionLabel(node) === label)
  assert.ok(found, `标题栏里找不到「${label}」；实际动作：${JSON.stringify(buttons.map(actionLabel))}`)
  return found
}

const globalRows = [{ serverName: 'exa', toolCount: 3, scope: 'global', managed: true, enabled: true, status: 'connected', transport: 'http' }]

test('导出入口在标题栏与导入成对，点得开，且主体只剩列表与详情两列', async () => {
  const internals = loadClientInternals()
  const { props, tree } = await renderExportTab(internals, globalRows)

  // ① 全局作用域：标题栏里有一颗「导出全局」（文案与项目页不同——用户要能分清导的是哪一层）。
  const button = exportButtonOf(tree, '导出全局')
  assert.equal(String(button.props.title ?? '').includes('实际值'), true,
    '全局导出的 title 必须点明「求值后的实际值」，否则用户不知道这份 JSON 里有明文凭据')

  // ② 点击效果：这颗按钮曾经"点了没反应"（弹窗被 scope !== 'global' 挡掉），所以必须真的点一次。
  button.props.onClick()
  const opened = internals.__render(internals.McpTab, props)
  const modal = ofType(opened, internals.WorkspaceExportModal)[0]
  assert.ok(modal, '导出弹窗必须挂载')
  assert.equal(modal.props.open, true, '点「导出全局」必须真的打开导出弹窗')
  assert.equal(modal.props.scope, 'global', '弹窗要按全局层取数（exportGlobalJson），不是项目层')

  // ③ 布局回归：`.dsh-mcp-body` 是 flex 行，多一个直接子元素就多一列。导出曾经住在这里，
  //    面板因此被挤窄。主体只许有「列表 + 详情」两个直接子元素。
  const body = byClass(opened, 'dsh-mcp-body')[0]
  assert.ok(body, '找不到面板主体')
  const columns = body.children.filter(Boolean)
  assert.equal(columns.length, 2, `面板主体只能有列表与详情两列，实际 ${columns.length} 个直接子元素`)
  assert.equal(columns[0].type, internals.ServerList, '第一列是列表')
  assert.equal(columns[1].type, internals.ServerDetailPane, '第二列是详情')

  // ④ 项目作用域：同一颗按钮、同一个位置，只换文案——切作用域不该让动作换地方。
  const project = await renderExportTab(internals, globalRows)
  const scopeTabs = collectAll(project.tree, (node) => Array.isArray(node?.props?.tabs) && node.props.tabs.some((tab) => tab.key === '/tmp/ws-a'))[0]
  assert.ok(scopeTabs, '找不到作用域药丸，无法切到项目作用域')
  scopeTabs.props.onSelect('/tmp/ws-a')
  internals.__render(internals.McpTab, project.props)
  await internals.__settle()
  const projectTree = internals.__render(internals.McpTab, project.props)
  const projectButton = exportButtonOf(projectTree, '导出')
  assert.equal(String(projectButton.props.title ?? '').includes('本项目'), true, '项目作用域的导出 title 要指向本项目')
  // 卡片里的动作行只剩项目专属的「复制到…」：导出不能同时住在两个地方。
  const cardActions = byClass(projectTree, 'dsh-mcp-section-actions')
  assert.equal(cardActions.length, 1, '项目卡片里仍要有「复制到…」的动作行')
  const cardLabels = cardActions[0].children.filter(Boolean).map(actionLabel)
  assert.deepEqual(cardLabels, ['复制到…'], `卡片动作行只留项目专属动作，实际 ${JSON.stringify(cardLabels)}`)

  // ⑤ 弹窗不再排除全局：以前是 `exportOpen && scope !== 'global'`，于是全局页即使
  // setExportOpen(true) 也永远不显示——这正是"点了没反应"的形态。
  assert.match(clientSource, /h\(WorkspaceExportModal, \{ open: exportOpen, onClose/)
  assert.doesNotMatch(clientSource, /open: exportOpen && scope !== 'global'/)

  // ⑥ 弹窗按作用域调不同方法：数据源不同（项目文件 vs profile patch），形状相同。
  assert.match(clientSource, /scope === 'global'\s*\n\s*\? await call\('exportGlobalJson'\)/)
  assert.match(clientSource, /: await call\('exportWorkspaceJson', \{ wsPath: scope \}\)/)

  // ⑦ 全局层的警告**必须**与项目层不同：patch 里存的是求值后的实际值，所以导出是明文；
  // 项目文件里存 ${VAR} 模板，导出保留引用。照抄项目文案就是对用户撒谎。
  assert.match(clientSource, /这是全局层的完整配置/)
  assert.match(clientSource, /求值后的实际值/, '全局导出的警告必须说出"实际值"这件事')
  // 全局层没有 exclude，文案不能承诺它。
  assert.match(clientSource, /全局层没有 exclude/)

  // ⑧ 空列表下导出入口照样常驻（导出 `{ "mcpServers": {} }` 模板），避免被误认为功能缺失。
  const empty = await renderExportTab(internals, [])
  const emptyActions = byClass(empty.tree, 'dsh-mcp-head-actions')[0].children.filter(Boolean)
  const emptyButton = emptyActions.find((node) => actionLabel(node) === '导出全局' || actionLabel(node) === '导出')
  assert.ok(emptyButton, '空列表下导出按钮仍常驻标题栏')
  assert.equal(emptyButton.props.disabled, false, '空列表下导出按钮仍应可点')
  emptyButton.props.onClick()
  const emptyOpened = internals.__render(internals.McpTab, empty.props)
  const emptyModal = ofType(emptyOpened, internals.WorkspaceExportModal)[0]
  assert.ok(emptyModal, '空列表点击导出也要打开导出弹窗')
  assert.equal(emptyModal.props.open, true)
})

// ═══ ④ 详情操作栏是槽位 ═════════════════════════════════════════════════════
test('MCP 详情操作栏是 [主行为]+[次要行为]+[⋯ 更多] 三个槽位', () => {
  const internals = loadClientInternals()
  const server = { serverName: 'everything', managed: true, enabled: true, status: 'connected', transport: 'stdio', scope: 'global', toolCount: 3, env: {}, headers: {} }
  const tree = internals.ServerDetail({
    server, tools: [], onToggle() {}, onReconnect() {}, onEdit() {}, onRemove() {},
    busy: false, onReveal() {}, revealed: {}, onCopy() {},
  })
  const actions = byClass(tree, 'dsh-mcp-d-actions')
  assert.equal(actions.length, 1, '详情头部要有唯一的操作栏')
  const slots = actions[0].children.filter(Boolean)
  assert.equal(slots.length, 3, `操作栏必须是三个槽位（主 / 次 / ⋯），实际 ${slots.length}`)
  assert.match(String(slots[0].props.cls ?? ''), /primary/, '第一个槽位是主行为（填实按钮）')
  assert.equal(slots[2].type, internals.DropMenu, '最后一个槽位是 ⋯ 菜单——新增动作的唯一去处')
  assert.equal(slots[2].props.icon, 'more')
  // 启停从「滑块」改成主行为按钮：详情头里同时出现滑块与按钮就是同一动作两个控件。
  assert.equal(collectAll(actions[0], (node) => String(node.type?.name ?? '') === 'Toggle').length, 0,
    '详情操作栏里不该再有启停滑块（列表行保留滑块）')
})

test('技能详情操作栏同样走槽位，且只读时主行为禁用', () => {
  const internals = loadClientInternals()
  const row = { name: 'zhanggui', root: '/home/u/.agents/skills/zhanggui', source: 'user-agents', scope: 'global', enabled: true, writable: false, modelInvocable: true, userInvocable: true, description: 'd' }
  const tree = internals.SkillDetail({ row, shadowedBy: null, body: { status: 'ok', text: 'x' }, busy: false, onRetry() {}, onToggle() {}, onRemove() {} })
  const slots = byClass(tree, 'dsh-mcp-d-actions')[0].children.filter(Boolean)
  assert.equal(slots.length, 2, '技能面是 [主行为] + [⋯]（次要槽位按契约空着）')
  assert.match(String(slots[0].props.cls ?? ''), /primary/)
  assert.equal(slots[0].props.disabled, true, '内置只读：主行为必须禁用')
  assert.equal(slots[1].type, internals.DropMenu)
})

// ═══ ④ 通知条统一 + 技能服务降级 ════════════════════════════════════════════
const renderMcpTab = async (internals, callSkills) => {
  const callMcp = async () => ({ ok: true, servers: [], revealRevision: '' })
  const props = { remotes: { mcp: callMcp, skills: callSkills }, timer: internals.timer, pluginManager: null, floating: true, onClose() {} }
  internals.__render(internals.McpTab, props)
  await internals.__settle()
  return { tree: internals.__render(internals.McpTab, props), props }
}

test('技能服务不可用时给出降级通知，且 MCP 面照常渲染', async () => {
  const internals = loadClientInternals()
  const { tree } = await renderMcpTab(internals, async () => ({ ok: false, error: '技能服务未连接（需要宿主挂载 dsh-skill）' }))

  const notices = ofType(tree, internals.Notice)
  const degraded = notices.filter((node) => String(node.props.title ?? '').includes('skills 服务未就绪'))
  assert.equal(degraded.length, 1, 'callSkills 返回 {ok:false} 时必须有一条降级通知')
  assert.equal(degraded[0].props.tone, 'err', '降级是三色通知卡里的 err 档')
  assert.match(String(degraded[0].props.children), /技能服务未连接/, '原因要就地写出来，不能只说「不可用」')
  // SPEC 约束 16：技能面只是不可用，**不能连累 MCP 面**。
  assert.equal(byClass(tree, 'dsh-mcp-body').length, 1, 'MCP 面的主体必须照常渲染')
  assert.equal(ofType(tree, internals.ServerList).length, 1, 'MCP 面的列表要挂上')
  assert.equal(ofType(tree, internals.ServerDetailPane).length, 1, 'MCP 面的详情要挂上')
})

test('宿主侧摘要 host 经 list/getWorkspaceView 响应的状态接到列表诊断条', async () => {
  const internals = loadClientInternals()
  const hostSummary = { available: false, absent: false, error: { code: 'HOST_MCP_LIST_FAILED', detail: 'manager exploded' } }
  const hostRow = {
    serverName: 'hostone', origin: 'host', readOnly: true, managed: false, enabled: true,
    transport: '?', phase: 'failed', status: 'failed', toolCount: 0, configured: true,
    hostShadowed: false, scope: 'global', lastErrorCode: 'HOST_CLEANUP_FAILED', lastError: null,
  }
  const callMcp = async (method) => {
    if (method === 'list') return { ok: true, servers: [hostRow], revealRevision: '', host: hostSummary }
    if (method === 'listWorkspaces') return { ok: true, workspaces: [{ path: '/tmp/ws-a', name: 'ws-a', serverCount: 0 }] }
    if (method === 'getWorkspaceView') return { ok: true, servers: [], global: [], exclude: [], revision: 'r1', host: hostSummary }
    return { ok: true, tools: [] }
  }
  const props = { remotes: { mcp: callMcp, skills: async () => ({ ok: true, skills: [] }) }, timer: internals.timer, pluginManager: null, floating: true, onClose() {} }
  internals.__render(internals.McpTab, props)
  await internals.__settle()
  const tree = internals.__render(internals.McpTab, props)
  const list = ofType(tree, internals.ServerList)[0]
  assert.ok(list, '列表必须挂上')
  assert.equal(list.props.host?.error?.code, 'HOST_MCP_LIST_FAILED', 'list 响应的 host 摘要必须传进列表')
  const rendered = internals.ServerList(list.props)
  const text = textOf(rendered).join(' | ')
  assert.match(text, /读取宿主管辖的 MCP 清单失败/, 'host.error.code 必须经词典渲染')
  assert.match(text, /manager exploded/, '原始 detail 必须展示')
  // 切到项目作用域：getWorkspaceView 响应里的 host 同样要接入诊断条。
  const tabs = collectAll(tree, (node) => Array.isArray(node?.props?.tabs) && node.props.tabs.some((tab) => tab.key === '/tmp/ws-a'))[0]
  assert.ok(tabs, '找不到作用域药丸')
  tabs.props.onSelect('/tmp/ws-a')
  internals.__render(internals.McpTab, props)
  await internals.__settle()
  const projectTree = internals.__render(internals.McpTab, props)
  const projectList = ofType(projectTree, internals.ServerList)[0]
  assert.ok(projectList, '项目作用域的列表必须挂上')
  assert.equal(projectList.props.host?.error?.code, 'HOST_MCP_LIST_FAILED', 'getWorkspaceView 响应的 host 摘要同样必须接入')
})

// 与 client-behavior 那条同名用例的分工：那条钉 `firstFailureReason` 这个纯函数本身，这条钉**接线**
// ——横幅真的把原因画出来（假 React 不展开子组件，所以只能读 Notice 的 props）。少了这一条，
// 「改了 helper 却忘了接到两处横幅上」会一路全绿。
const renderWorkspaceTab = async (internals, view, wsPath = '/tmp/ws-a') => {
  const callMcp = async (method) => {
    if (method === 'getWorkspaceView') return { ok: true, servers: [], global: [], exclude: [], revision: 'r1', ...view }
    if (method === 'listWorkspaces') return { ok: true, workspaces: [{ path: wsPath, name: 'ws-a', serverCount: 0 }] }
    return { ok: true, servers: [], revealRevision: '' }
  }
  const props = { remotes: { mcp: callMcp, skills: async () => ({ ok: true, skills: [] }) }, timer: internals.timer, pluginManager: null, floating: true, onClose() {} }
  internals.__render(internals.McpTab, props)
  await internals.__settle()
  // 两条横幅都只在**项目**作用域渲染，而作用域是面板内部状态：像用户那样点一下作用域药丸，
  // 否则断言会在全局作用域上静默空过（找不到横幅这件事必须先被排除）。
  const tree = internals.__render(internals.McpTab, props)
  const tabs = collectAll(tree, (node) => Array.isArray(node?.props?.tabs) && node.props.tabs.some((tab) => tab.key === wsPath))[0]
  assert.ok(tabs, '找不到作用域药丸，无法切到项目作用域')
  tabs.props.onSelect(wsPath)
  internals.__render(internals.McpTab, props)
  await internals.__settle()
  return internals.__render(internals.McpTab, props)
}

test('失败横幅把首条原因画出来（挂载失败与工具无法隔离共用同一句话）', async () => {
  const internals = loadClientInternals()
  // 原因来自 Host：官方 fiber 拒绝的原文（同名占用时还带「和谁同名」与根因）。面板只负责把它摆到
  // 横幅上——只列 serverName 等于把真因留给用户自己逐条点开。
  const official = 'mcp-client: serverName "exa" is already in use by another mcp-client instance'
  const tree = await renderWorkspaceTab(internals, {
    liveAgents: 2,
    mountErrors: [
      { serverName: 'exa', error: official },
      { serverName: 'db', error: '配置里的 ${VAR} 求值为空' },
    ],
    scopeErrors: [{ serverName: 'solo', error: '这批工具对所有项目的会话都可见（echo）：安装里 @deepseek-ai/dsh-scope 有多份模块实例' }],
  })
  const noticeOf = (key) => ofType(tree, internals.Notice).find((node) => node.props.key === key)

  const mount = noticeOf('mount-failed')
  assert.ok(mount, '挂载失败必须有横幅')
  assert.match(String(mount.props.title), /2 个项目 MCP 未能挂载到会话/)
  assert.match(String(mount.props.children), /^exa、db。首个原因：/,
    `横幅正文必须以「名字 + 首个原因」开头，实际 ${JSON.stringify(mount.props.children)}`)
  assert.match(String(mount.props.children), /is already in use/, '首条原因的原文要摆出来')
  assert.equal(String(mount.props.children).includes('${VAR}'), false, '其余各条的原因在详情里给全文')
  assert.match(String(mount.props.children), /2 个会话在运行/, '并发会话数仍作为上下文带出')

  const scope = noticeOf('scope-failed')
  assert.ok(scope, '工具无法隔离必须有横幅')
  // 说清**后果**：这批工具在所有项目的会话里可见——否则用户会去查这一个 server 的 MCP 配置。
  assert.match(String(scope.props.title), /无法隔离（会出现在所有项目的会话里）/)
  assert.match(String(scope.props.children), /^solo。首个原因：/)
  assert.match(String(scope.props.children), /@deepseek-ai\/dsh-scope 有多份模块实例/)

  // 宿主确实没给出原因时，横幅也必须说清这一点，而不是画成一句空话。
  // （用新的面板实例：每个实例的组件身份不同，跨实例找节点会找到空集。）
  const bare = loadClientInternals()
  const emptyTree = await renderWorkspaceTab(bare, {
    mountErrors: [{ serverName: 'exa', error: '   ' }],
  })
  const empty = ofType(emptyTree, bare.Notice).find((node) => node.props.key === 'mount-failed')
  assert.ok(empty, '挂载失败必须有横幅')
  assert.match(String(empty.props.children), /首个原因：（宿主没有给出原因）/)
})

test('切换到项目时立即作废旧作用域列表，不在请求途中显示全局数据', async (t) => {
  const wsPath = '/tmp/ws-a'
  for (const sourceScope of ['global', wsPath]) {
    const targetScope = sourceScope === 'global' ? wsPath : 'global'
    await t.test(sourceScope === 'global' ? '全局 → 空项目' : '项目 → 空全局', async (t) => {
      const renderer = createHookRenderer()
      const internals = loadClientInternals(renderer)
      const globalRows = [{ serverName: 'global-exa', toolCount: 3, scope: 'global', managed: true }]
      const workspaceRows = [{ serverName: 'project-db', toolCount: 2, scope: 'workspace', managed: true }]
      const requests = []
      const calls = []
      const unexpectedCalls = []
      const polls = new Set()
      const pollHistory = []
      const timer = {
        interval(run) {
          const poll = { run, disposed: false }
          polls.add(poll)
          pollHistory.push(poll)
          return () => { assert.ok(polls.delete(poll), '轮询 cleanup 只能执行一次'); poll.disposed = true }
        },
        timeout() { assert.fail('该回归不应发起 toast 或延时刷新') },
      }
      const expectView = (scope, rows, revision) => {
        let resolve
        const promise = new Promise((done) => { resolve = done })
        const request = {
          method: scope === 'global' ? 'list' : 'getWorkspaceView',
          wsPath: scope === 'global' ? undefined : scope,
          started: false,
          settled: false,
          promise,
          reply() {
            assert.ok(request.started, '响应必须对应已发出的真实请求')
            assert.equal(request.settled, false, '每个请求必须且只能完成一次')
            request.settled = true
            resolve({ ok: true, servers: rows, global: scope === 'global' ? [] : globalRows, exclude: [], revision, revealRevision: '' })
          },
        }
        requests.push(request)
        return request
      }
      const callMcp = (method, args) => {
        calls.push({ method, args })
        if (method === 'list' || method === 'getWorkspaceView') {
          const request = requests.find((item) => !item.started)
          if (request && request.method === method && request.wsPath === args?.wsPath) {
            request.started = true
            return request.promise
          }
        } else if (method === 'listWorkspaces') {
          return Promise.resolve({ ok: true, workspaces: [{ path: wsPath, name: 'ws-a', serverCount: 0 }] })
        } else if (method === 'updateHint') {
          return Promise.resolve({ ok: true, updateAvailable: false })
        } else if (method === 'tools') {
          return Promise.resolve({ ok: true, tools: [{ name: args.name + '-tool' }] })
        }
        // 生产组件可能捕获 RPC 错误；另外记录并断言，让额外/错作用域调用仍然使测试失败。
        unexpectedCalls.push({ method, args })
        return Promise.reject(new Error(`unexpected MCP call: ${method} ${JSON.stringify(args)}`))
      }
      const skillsCalls = []
      const props = {
        remotes: {
          mcp: callMcp,
          skills: async (method) => { skillsCalls.push(method); return { ok: true, skills: [] } },
        },
        timer, pluginManager: null, floating: true, onClose() {},
      }
      const render = () => internals.__render(internals.McpTab, props)
      const scopeTabs = (tree) => {
        const tabs = collectAll(tree, (node) => Array.isArray(node?.props?.tabs) && node.props.tabs.some((tab) => tab.key === wsPath))[0]
        assert.ok(tabs, '必须从实际渲染的作用域药丸切换')
        return tabs
      }
      const assertView = (scope, rows) => {
        assert.deepEqual(unexpectedCalls, [], '不得吞掉额外列表调用或发往旧作用域的请求')
        const tree = render()
        assert.equal(scopeTabs(tree).props.active, scope)
        const body = scope === 'global' ? tree : byClass(tree, 'dsh-mcp-ws-body')[0]
        assert.ok(body, '当前作用域的列表容器必须存在')
        const lists = ofType(body, internals.ServerList)
        assert.equal(lists.length, 1, '当前列表必须唯一，不能在空树上通过断言')
        assert.deepEqual(Array.from(lists[0].props.servers, (row) => row.serverName), rows.map((row) => row.serverName))
        assert.equal(lists[0].props.total, rows.length, '原始列表与过滤后的列表都属于当前作用域')
        const details = ofType(tree, internals.ServerDetailPane)
        assert.equal(details.length, 1)
        assert.equal(details[0].props.server?.serverName ?? null, rows[0]?.serverName ?? null)
        if (rows.length === 0) assert.equal(details[0].props.tools.length, 0, '旧作用域的工具详情必须清空')
        return tree
      }
      const initial = expectView('global', globalRows, 'global-initial')
      render()
      t.after(() => {
        renderer.__unmount(internals.McpTab)
        assert.equal(polls.size, 0, '卸载时必须清理当前轮询 effect')
      })
      await internals.__settle()
      assert.ok(initial.started, '必须先真实发出全局列表请求')
      initial.reply()
      await internals.__settle()
      let loaded = assertView('global', globalRows)
      if (sourceScope === wsPath) {
        const project = expectView(wsPath, workspaceRows, 'workspace-initial')
        scopeTabs(loaded).props.onSelect(wsPath)
        await internals.__settle()
        assert.ok(project.started)
        project.reply()
        await internals.__settle()
        loaded = assertView(wsPath, workspaceRows)
      }
      assert.equal(polls.size, 1, '普通重渲染不得重建 load effect')
      assert.equal(pollHistory.length, sourceScope === 'global' ? 1 : 2, 'effect 只在作用域依赖改变时重建')
      const sourcePoll = [...polls][0]
      const staleRows = [{ serverName: 'stale-' + (sourceScope === 'global' ? 'global' : 'project'), scope: sourceScope === 'global' ? 'global' : 'workspace' }]
      const late = expectView(sourceScope, staleRows, 'stale-late')
      sourcePoll.run()
      const beforeEffects = expectView(sourceScope, staleRows, 'stale-before-effect')
      sourcePoll.run()
      assert.ok(late.started && beforeEffects.started, '两个旧作用域请求都必须真实发出')
      const target = expectView(targetScope, [], 'target-empty')
      scopeTabs(loaded).props.onSelect(targetScope)
      assertView(targetScope, [])
      assert.equal(target.started, false, '目标加载只由新的 scope effect 发起')

      // 新 effect 尚未执行时，较新的旧响应已回来；必须由 switchScope 立即作废。
      beforeEffects.reply()
      await internals.__settle({ effects: false })
      assertView(targetScope, [])
      assert.equal(target.started, false, '不提前执行新 effect，才能检验切换时的立即失效')
      await internals.__settle()
      assert.ok(target.started, '新 effect 必须真实请求目标作用域')
      assert.ok(sourcePoll.disposed, 'scope 改变时必须先清理旧轮询')
      assert.equal(polls.size, 1, '不能累积旧作用域的轮询 callback')
      assertView(targetScope, [])
      target.reply()
      await internals.__settle()
      assertView(targetScope, [])

      // 目标空列表已经加载，另一份旧响应随后抵达也不能回写列表/详情。
      late.reply()
      await internals.__settle()
      assertView(targetScope, [])
      assert.ok(requests.every((request) => request.started && request.settled), '所有列表请求都必须发出并完成，不能遗留永久 pending')
      assert.deepEqual(calls.filter(({ method }) => method === 'list' || method === 'getWorkspaceView').map(({ method, args }) => ({ method, wsPath: args?.wsPath })),
        requests.map(({ method, wsPath }) => ({ method, wsPath })), '真实调用顺序必须与双向加载场景完全一致')
      assert.equal(calls.filter(({ method }) => method === 'listWorkspaces').length, requests.length)
      assert.equal(calls.filter(({ method }) => method === 'updateHint').length, 1, '无依赖变化的首屏 effect 不得重跑')
      assert.deepEqual(skillsCalls, ['list'], 'skills 探测 effect 不应随 MCP scope 重跑')
    })
  }
})

test('工作区列表故障不拖垮全局 MCP，手动恢复后以新 revision 刷新技能面', async (t) => {
  const renderer = createHookRenderer()
  const internals = loadClientInternals(renderer)
  let workspaceMode = 'throw'
  const operationCalls = []
  const globalRow = { serverName: 'global-exa', toolCount: 2, scope: 'global', managed: true, enabled: true }
  const callMcp = async (method) => {
    if (method === 'list') return { ok: true, servers: [globalRow], revealRevision: '' }
    if (method === 'disable') {
      operationCalls.push(method)
      return { ok: true }
    }
    if (method === 'listWorkspaces') {
      if (workspaceMode === 'throw') throw new Error('registry unavailable')
      return { ok: true, workspaces: [], revision: 'workspace-ok-empty' }
    }
    if (method === 'updateHint') return { ok: true, updateAvailable: false }
    if (method === 'tools') return { ok: true, tools: [] }
    return { ok: true }
  }
  const callSkills = async () => ({ ok: true, skills: [], targets: [], total: 0, labels: {} })
  const props = {
    remotes: { mcp: callMcp, skills: callSkills },
    timer: internals.timer, pluginManager: null, floating: true, onClose() {},
  }
  t.after(() => renderer.__unmount(internals.McpTab))

  internals.__render(internals.McpTab, props)
  await internals.__settle()
  let tree = internals.__render(internals.McpTab, props)
  const initialList = ofType(tree, internals.ServerList)[0]
  assert.deepEqual(Array.from(initialList.props.servers, (row) => row.serverName), ['global-exa'],
    '注册表读取抛错时，全局 MCP 主列表仍必须完成加载')
  const workspaceFailure = ofType(tree, internals.Notice).find((node) => node.props.key === 'workspace-registry-failed')
  assert.ok(workspaceFailure, '故障不能伪装成正常空项目列表')
  assert.match(String(workspaceFailure.props.children), /registry unavailable/, '原始故障原因必须显示')
  const retry = workspaceFailure.props.actions?.[0]
  assert.equal(typeof retry?.props?.onClick, 'function', '工作区故障必须提供显式重试')
  await initialList.props.onToggle(initialList.props.servers[0])
  assert.deepEqual(operationCalls, ['disable'], '项目列表故障不得阻断全局 MCP 的现有操作')

  const skillsTab = collectAll(tree, (node) => node.props?.role === 'tab'
    && textOf(node).join('').includes('技能'))[0]
  assert.ok(skillsTab, '找不到技能能力层入口')
  skillsTab.props.onClick()
  await internals.__settle()
  tree = internals.__render(internals.McpTab, props)
  assert.ok(ofType(tree, internals.Notice).some((node) => node.props.key === 'workspace-registry-failed'),
    '切到技能面后仍必须看到同一个可重试诊断')
  workspaceMode = 'ok'
  const skillFailure = ofType(tree, internals.Notice).find((node) => node.props.key === 'workspace-registry-failed')
  skillFailure.props.actions[0].props.onClick()
  await internals.__settle()
  tree = internals.__render(internals.McpTab, props)
  assert.ok(ofType(tree, internals.Notice).some((node) => node.props.key === 'workspace-empty'
    && String(node.props.title).includes('尚未登记项目')),
  '失败恢复为真实空列表后必须展示引导，而不是保留故障')
  const skillsPanel = ofType(tree, internals.SkillsPanel)[0]
  assert.equal(skillsPanel.props.workspaceRevision, 'workspace-ok-empty',
    '恢复后的 revision 必须传给技能面，即使路径数组仍为空')

  // 单独挂载技能面，验证同一路径数组仅 revision 改变时 effect 确实重取。
  const skillRenderer = createHookRenderer()
  const skillInternals = loadClientInternals(skillRenderer)
  t.after(() => skillRenderer.__unmount(skillInternals.SkillsPanel))
  let skillListCalls = 0
  const callSkillList = async (method) => {
    if (method === 'list') skillListCalls += 1
    return { ok: true, skills: [], targets: [] }
  }
  const skillProps = { call: callSkillList, workspaces: [], workspaceRevision: 'failed' }
  skillInternals.__render(skillInternals.SkillsPanel, skillProps)
  await skillInternals.__settle()
  const beforeRevisionChange = skillListCalls
  skillInternals.__render(skillInternals.SkillsPanel, { ...skillProps, workspaceRevision: 'recovered' })
  await skillInternals.__settle()
  assert.equal(skillListCalls > beforeRevisionChange, true,
    '工作区失败→恢复即使路径数组仍为空，也必须用 revision 触发技能列表重取')
})

test('结构化工作区读取失败显示可重试诊断且保留全局 MCP', async () => {
  const renderer = createHookRenderer()
  const internals = loadClientInternals(renderer)
  const globalRow = { serverName: 'still-usable', toolCount: 1, scope: 'global', managed: true, enabled: true }
  const callMcp = async (method) => {
    if (method === 'list') return { ok: true, servers: [globalRow], revealRevision: '' }
    if (method === 'listWorkspaces') {
      return {
        ok: false,
        workspaces: [],
        revision: 'workspace-failed-rev',
        error: { code: 'WORKSPACE_REGISTRY_READ_FAILED', detail: 'registry down', retryable: true },
      }
    }
    if (method === 'updateHint') return { ok: true, updateAvailable: false }
    return { ok: true, tools: [] }
  }
  const props = {
    remotes: { mcp: callMcp, skills: async () => ({ ok: true, skills: [], targets: [] }) },
    timer: internals.timer, pluginManager: null, floating: true, onClose() {},
  }
  internals.__render(internals.McpTab, props)
  await internals.__settle()
  const tree = internals.__render(internals.McpTab, props)
  assert.deepEqual(Array.from(ofType(tree, internals.ServerList)[0].props.servers, (row) => row.serverName),
    ['still-usable'])
  const notice = ofType(tree, internals.Notice).find((node) => node.props.key === 'workspace-registry-failed')
  assert.ok(notice, 'listWorkspaces 的 {ok:false} 结果必须进入专用诊断')
  assert.equal(notice.props.actions?.[0]?.props?.disabled, false, '恢复后应可直接手动重试')
  assert.match(String(notice.props.children), /registry down/)
})

test('迟到的旧工作区列表结果不能覆盖较新的恢复状态', async (t) => {
  const renderer = createHookRenderer()
  const internals = loadClientInternals(renderer)
  let resolveStale
  let workspaceCall = 0
  const callMcp = async (method) => {
    if (method === 'list') return { ok: true, servers: [], revealRevision: '' }
    if (method === 'listWorkspaces') {
      workspaceCall += 1
      if (workspaceCall === 1) {
        return new Promise((resolve) => { resolveStale = resolve })
      }
      return { ok: true, workspaces: [], revision: 'fresh-empty' }
    }
    if (method === 'updateHint') return { ok: true, updateAvailable: false }
    return { ok: true, tools: [] }
  }
  const props = {
    remotes: { mcp: callMcp, skills: async () => ({ ok: true, skills: [], targets: [] }) },
    timer: internals.timer, pluginManager: null, floating: true, onClose() {},
  }
  t.after(() => renderer.__unmount(internals.McpTab))
  internals.__render(internals.McpTab, props)
  await internals.__settle()
  let tree = internals.__render(internals.McpTab, props)
  const refresh = byClass(tree, 'dsh-mcp-head-actions')[0].children.find((button) =>
    typeof button?.props?.onClick === 'function' && actionLabel(button) === '刷新')
  refresh.props.onClick()
  await internals.__settle()
  tree = internals.__render(internals.McpTab, props)
  assert.ok(ofType(tree, internals.Notice).some((node) => node.props.key === 'workspace-empty'))

  resolveStale({
    ok: false,
    workspaces: [],
    revision: 'stale-failure',
    error: { code: 'WORKSPACE_REGISTRY_READ_FAILED', detail: 'late failure' },
  })
  await internals.__settle()
  tree = internals.__render(internals.McpTab, props)
  assert.ok(ofType(tree, internals.Notice).some((node) => node.props.key === 'workspace-empty'),
    '较新的成功空列表必须保留')
  assert.equal(ofType(tree, internals.Notice).some((node) => node.props.key === 'workspace-registry-failed'), false,
    '旧请求的失败结果不得回写')
})

test('已选项目失效时保留项目作用域并禁用操作，恢复后仍回到同一项目', async (t) => {
  const renderer = createHookRenderer()
  const internals = loadClientInternals(renderer)
  const wsPath = '/tmp/ws-retained'
  let registered = true
  const pollRuns = []
  const timer = {
    interval(run) { pollRuns.push(run); return () => {} },
    timeout() {},
  }
  const projectViewCalls = []
  const globalListCalls = []
  const callMcp = async (method, args) => {
    if (method === 'listWorkspaces') {
      return registered
        ? { ok: true, workspaces: [{ path: wsPath, name: 'retained', serverCount: 1 }], revision: 'ws-present' }
        : { ok: true, workspaces: [], revision: 'ws-gone' }
    }
    if (method === 'list') {
      globalListCalls.push(args)
      return { ok: true, servers: [], revealRevision: '' }
    }
    if (method === 'getWorkspaceView') {
      projectViewCalls.push(args)
      if (!registered) throw new Error('目标工作区不在已注册的工作区列表里')
      return {
        ok: true,
        servers: [{ serverName: 'project-db', toolCount: 1, scope: 'workspace', managed: true, enabled: true }],
        global: [], exclude: [], revision: registered ? 'project-r1' : 'project-r2',
      }
    }
    if (method === 'updateHint') return { ok: true, updateAvailable: false }
    return { ok: true, tools: [] }
  }
  const props = {
    remotes: { mcp: callMcp, skills: async () => ({ ok: true, skills: [], targets: [] }) },
    timer, pluginManager: null, floating: true, onClose() {},
  }
  t.after(() => renderer.__unmount(internals.McpTab))
  const render = () => internals.__render(internals.McpTab, props)
  internals.__render(internals.McpTab, props)
  await internals.__settle()
  let tree = render()
  let tabs = collectAll(tree, (node) => Array.isArray(node.props?.tabs)
    && node.props.tabs.some((tab) => tab.key === wsPath))[0]
  tabs.props.onSelect(wsPath)
  await internals.__settle()
  tree = render()
  assert.equal(projectViewCalls.length, 1)

  registered = false
  pollRuns.at(-1)()
  await internals.__settle()
  tree = render()
  assert.ok(ofType(tree, internals.Notice).some((node) => node.props.key === 'workspace-selection-invalid'),
    '已选项目从登记表消失时，必须解释为什么操作被锁住')
  const actions = byClass(tree, 'dsh-mcp-head-actions')[0]
  const labelOfButton = (button) => actionLabel(button)
  const add = actions.children.find((button) => typeof button?.props?.onClick === 'function'
    && labelOfButton(button) === '添加项目 MCP')
  const exportButton = actions.children.find((button) => typeof button?.props?.onClick === 'function'
    && labelOfButton(button) === '导出')
  assert.equal(add?.props?.disabled, true, '项目失效后添加入口必须禁用，不能把操作改投全局')
  assert.equal(exportButton?.props?.disabled, true, '项目失效后导出入口必须禁用')
  assert.equal(add !== undefined && exportButton !== undefined, true, '作用域必须仍留在项目面')
  const globalCallsBeforeRecovery = globalListCalls.length

  registered = true
  const refresh = actions.children.find((button) => typeof button?.props?.onClick === 'function'
    && labelOfButton(button) === '刷新')
  refresh.props.onClick()
  await internals.__settle()
  tree = render()
  tabs = collectAll(tree, (node) => Array.isArray(node.props?.tabs)
    && node.props.tabs.some((tab) => tab.key === wsPath))[0]
  assert.equal(tabs.props.active, wsPath, '恢复后必须仍停在同一项目作用域')
  assert.equal(projectViewCalls.length >= 3, true, '恢复刷新必须重新读取当前项目')
  assert.equal(globalListCalls.length, globalCallsBeforeRecovery, '刷新项目不得偷换成全局列表 RPC')
  assert.equal(ofType(tree, internals.ServerList)[0].props.servers.length, 1)
})

test('能力层计数：技能数由面板回传（skills + disabled 之和），MCP 面不显示数字', async () => {
  const internals = loadClientInternals()
  // 宿主只回**一个**数组：停用不再是「在另一个数组里」，而是行上的派生态（enabled）。
  const callSkills = async (method) => (method === 'market'
    ? { ok: true, skills: [], categoryOrder: [], categoryLabels: {} }
    : { ok: true, skills: [{ name: 'a' }, { name: 'b' }, { name: 'c', enabled: false }] })
  const first = await renderMcpTab(internals, callSkills)
  assert.deepEqual(
    ofType(first.tree, internals.Notice).filter((node) => String(node.props.title ?? '').includes('skills 服务未就绪')),
    [],
    '服务正常时不该摆一条降级通知',
  )
  // MCP 面**不显示数字**：跨作用域总数外壳拿不到，编一个比不显示更糟。
  const abilitySeg = byClass(first.tree, 'dsh-mcp-seg')[0]
  const items = abilitySeg.children.filter(Boolean)
  assert.equal(byClass(items[0], 'dsh-mcp-seg-count').length, 0, 'MCP 面不显示数字')
  assert.equal(byClass(items[1], 'dsh-mcp-seg-count').length, 0, '技能数还没拿到时不显示数字')

  // 面板先把计数算出来并回传（这一步单独验，因为假 React 不展开子组件，
  // 面板内部的 useEffect 不会在外壳那棵树里被跑到）。
  const summaries = []
  internals.__render(internals.SkillsPanel, { call: callSkills, workspaces: [], onSummary: (info) => summaries.push(info) })
  await internals.__settle()
  assert.equal(summaries.length > 0, true, 'SkillsPanel 必须把结果回传给外壳')
  const last = summaries[summaries.length - 1]
  assert.equal(last.state, 'ready')
  assert.equal(last.count, 3, '计数就是行数（已停用的技能也是技能：面板里看得见、也点得动）')
  assert.equal(last.scopeTabs[0].count, 3, '作用域药丸「全部」的数字来自同一批行')

  // 回传之后外壳要把它显示出来（这一步验的是接线：onSummary → 能力层计数）。
  // 先切到技能面，外壳树里才会挂上 SkillsPanel。
  items[1].props.onClick()
  const skillTree = internals.__render(internals.McpTab, first.props)
  const panelEl = ofType(skillTree, internals.SkillsPanel)[0]
  assert.ok(panelEl, '切到技能面之后外壳必须挂上 SkillsPanel')
  panelEl.props.onSummary(last)
  const after = byClass(internals.__render(internals.McpTab, first.props), 'dsh-mcp-seg')[0].children.filter(Boolean)
  const count = byClass(after[1], 'dsh-mcp-seg-count')
  assert.equal(count.length, 1, '技能数拿到之后要显示出来')
  assert.equal(String(count[0].props.children), '3')
  assert.equal(byClass(after[0], 'dsh-mcp-seg-count').length, 0, 'MCP 面永远不显示数字')
})

test('技能服务不可用时面板回传「降级 + 无计数」', async () => {
  const internals = loadClientInternals()
  const summaries = []
  internals.__render(internals.SkillsPanel, {
    call: async () => ({ ok: false, error: '技能服务未连接（需要宿主挂载 dsh-skill）' }),
    workspaces: [],
    onSummary: (info) => summaries.push(info),
  })
  await internals.__settle()
  const last = summaries[summaries.length - 1]
  assert.equal(last.state, 'down')
  assert.equal(last.count, null, '取不到就不给数字（宁可不显示）')
  assert.match(last.error, /技能服务未连接/)
  assert.deepEqual([...last.scopeTabs], [], '服务不可用时不该凭空造作用域药丸')
})

// ═══ ⑤ 列表底栏：统计与排序是纯函数 ═════════════════════════════════════════
test('底栏统计文本只数真实行，且区分启用与失败', () => {
  const internals = loadClientInternals()
  const { mcpStatsText, skillStatsText } = internals
  assert.equal(mcpStatsText([]), '0 个服务 · 0 启用')
  assert.equal(skillStatsText([]), '0 个技能 · 0 已启用')
  assert.equal(
    mcpStatsText([
      { enabled: true, status: 'connected' },
      { enabled: true, status: 'failed' },
      { enabled: false, status: 'stopped' },
    ]),
    '3 个服务 · 2 启用 · 1 失败',
  )
  // 挂载失败与作用域故障都算「失败」，即使 status 还是 connected——
  // 那一行的工具根本没注册上，按 connected 数会把问题藏起来。
  assert.match(mcpStatsText([{ enabled: true, status: 'connected', mountFailed: true }]), /1 失败/)
  assert.match(mcpStatsText([{ enabled: true, status: 'connected', scopeFailed: true }]), /1 失败/)
  assert.equal(
    skillStatsText([{ enabled: true }, { enabled: false }, { enabled: false }]),
    '3 个技能 · 1 已启用 · 2 已停用',
  )
  // 没有失败项时不写「· 0 失败」：多余的字会把底栏挤窄（侧栏只有 288px）。
  assert.equal(mcpStatsText([{ enabled: true, status: 'connected' }]), '1 个服务 · 1 启用')
})

// ═══ ⑤b 一键「全部延迟」的状态判定是纯函数 ═════════════════════════════════════
// ⚠️ 逐字段断言而不用 deepEqual：client 跑在 vm realm 里，它造出的对象字面量的
// Object.prototype 与测试主 realm 的不是同一个，deepStrictEqual 会以
// "same structure but are not reference-equal" 失败（返回字符串的纯函数没这个问题）。
test('deferAllState 只数当前 profile 可改的全局服务器', () => {
  const { deferAllState } = loadClientInternals()
  const fields = (value) => [value.total, value.deferred, value.all]

  // 空列表：没有可改对象，all=false 让按钮禁用，而不是显示成一个可点的「全部开启」。
  assert.deepEqual(fields(deferAllState([])), [0, 0, false])

  // 只数 managed 的全局行。项目行（scope==='workspace'）与只读行（其他 bundle/agent）
  // 都不该被一键扫到——它们不写在当前 profile 的 patch 里，改了会静默失败。
  assert.deepEqual(
    fields(deferAllState([
      { serverName: 'a', managed: true, defer: true },
      { serverName: 'b', managed: true, defer: false },
      { serverName: 'ws', managed: true, scope: 'workspace', defer: false },
      { serverName: 'ro', managed: false, defer: false },
    ])),
    [2, 1, false],
  )

  // 全部已开 → all=true，按钮转成「全部关闭」。
  assert.deepEqual(
    fields(deferAllState([
      { serverName: 'a', managed: true, defer: true },
      { serverName: 'b', managed: true, defer: true },
    ])),
    [2, 2, true],
  )

  // 一个都没开 → all=false，按钮是「全部开启」。
  assert.equal(deferAllState([{ serverName: 'a', managed: true }]).all, false)
  // 非数组不炸（rows 可能来自还没加载完的响应）。
  assert.deepEqual(fields(deferAllState(undefined)), [0, 0, false])

  // 项目作用域：includeWorkspace 打开后，项目行进入统计——否则按钮永远禁用，
  // 项目级一键延迟就成了死按钮。
  assert.deepEqual(
    fields(deferAllState([
      { serverName: 'ws1', managed: true, scope: 'workspace', defer: false },
      { serverName: 'ws2', managed: true, scope: 'workspace', defer: true },
    ], { includeWorkspace: true })),
    [2, 1, false],
  )
  // 默认（全局作用域）仍然不数项目行。
  assert.deepEqual(
    fields(deferAllState([{ serverName: 'ws1', managed: true, scope: 'workspace', defer: false }])),
    [0, 0, false],
  )
})

test('分类药丸行必须换行，不得把溢出藏起来', () => {
  // 真机实测：分类多到十个时，横滚 + `scrollbar-width:none` 让最后一个药丸被切在
  // 右边缘（「文件与…」），而滚动条是隐藏的——用户没有任何线索知道那一行还能滚，
  // 只看到「没处理好」。条目数固定且有限，换行是唯一不需要交互的出口。
  const rule = /\.dsh-mcp-chips\{([^}]*)\}/.exec(css)
  assert.ok(rule, '找不到 .dsh-mcp-chips 规则')
  assert.match(rule[1], /flex-wrap:wrap/, '药丸行必须换行')
  assert.doesNotMatch(rule[1], /overflow-x:auto/, '药丸行不得横滚（隐藏滚动条 = 溢出错觉）')
  assert.doesNotMatch(rule[1], /scrollbar-width:none/, '不得再藏滚动条')
  assert.equal(clientSource.includes('.dsh-mcp-chips::-webkit-scrollbar'), false,
    '横滚条样式应已删除')
})

test('市场给出明确的安装位置选择，候选来自实际工作区', () => {
  // 用户的原话：「安装的时候安装位置…你也应该给用户一点选择吧？感觉差点细节」。
  // 第一版把「装到哪」只写进脚注的一行小字（装入全局配置），而按「安装」之前根本改不了它。
  const internals = loadClientInternals()
  const picked = []
  const options = [
    { key: 'global', label: '全局（当前 profile）', title: '所有项目共享' },
    { key: 'D:\\w\\one', label: '项目 one' },
    { key: 'D:\\w\\two', label: '项目 two' },
  ]
  const tree = internals.__render(internals.McpMarketView, {
    call: async () => ({ ok: true, builtins: [] }),
    busy: false,
    setBusy() {},
    onInstalled() {},
    scope: 'global',
    scopeName: '全局',
    scopeOptions: options,
    onScope: (value) => picked.push(value),
    knownNames: [],
  })
  const select = collectAll(tree, (node) => node.props?.['aria-label'] === '安装到哪个作用域')[0]
  assert.ok(select, '市场里必须有「安装到」下拉（安装前就能改落盘位置）')
  assert.equal(select.props.value, 'global', '选中值就是当前作用域')
  assert.deepEqual(
    select.props.options.map((option) => option.label),
    ['全局（当前 profile）', '项目 one', '项目 two'],
    '候选必须逐个列出（含每个工作区），不写死',
  )
  select.props.onChange({ target: { value: 'D:\\w\\one' } })
  assert.deepEqual(picked, ['D:\\w\\one'], '改选要真的写回作用域')
  // 接线：它必须写回**药丸那一份** state，否则市场改了、已安装模式还是旧值（两个真值）。
  assert.match(clientSource, /onScope: switchScope/, '「安装到」必须与作用域药丸共用 switchScope')
  const presentation = internals.workspacePresentation([
    { key: 'workspace:a', path: 'D:\\w\\one', name: 'one', sharedConfig: true, serverCount: 1 },
    { key: 'workspace:b', path: 'D:\\w\\two', name: 'two', serverCount: 2 },
  ], 'global', 'global')
  assert.deepEqual(
    Array.from(presentation.scopeChoices, (option) => option.key),
    ['global', 'workspace:a', 'workspace:b'],
    '候选由工作区列表派生，且用稳定行键区分两个标题',
  )
  assert.match(presentation.scopeChoices[1].label, /共享配置/)
  assert.match(presentation.scopeChoices[1].title, /共享同一配置目录/)
})

test('MCP market cards show the actual installed placeholder token, not the translated label', async () => {
  const internals = loadClientInternals()
  internals.setLocaleActiveForTest('ru')
  const fixture = {
    id: 'fixture',
    name: 'fixture',
    label: '文件系统',
    summary: 'Filesystem',
    category: 'files',
    categoryLabel: '文件',
    transport: 'stdio',
    args: ['mcp-filesystem', '<允许访问的目录>'],
    placeholders: ['<允许访问的目录>'],
    placeholdersEn: ['<allowed directory>'],
    envKeys: [],
    configKeys: [],
    installed: false,
  }
  const props = {
    call: async (method) => method === 'builtins' ? { ok: true, builtins: [fixture] } : { ok: true },
    busy: false,
    setBusy() {},
    onInstalled() {},
    scope: 'global',
    scopeName: '全局',
    scopeOptions: [{ key: 'global', label: '全局' }],
    onScope() {},
    knownNames: [],
  }

  internals.__render(internals.McpMarketView, props)
  await internals.__settle()
  const tree = internals.__render(internals.McpMarketView, props)
  const note = byClass(tree, 'dsh-mcp-mcard-note').map((node) => textOf(node).join('')).join(' ')

  assert.match(note, /<允许访问的目录>/, 'the note must name the token actually present in args')
  assert.doesNotMatch(note, /<allowed directory>/, 'a translated display placeholder is not what gets installed')
})

test('ToolSearch setting labels stack above their inputs and never squeeze into vertical text', () => {
  const paramRule = /\.dsh-mcp-tool-param\{([^}]*)\}/.exec(css)
  assert.ok(paramRule, 'find the ToolSearch parameter field rule')
  assert.match(paramRule[1], /flex-direction:column/, 'labels sit above their inputs so horizontal squeeze cannot create 1-char vertical columns')
  assert.match(paramRule[1], /min-width:0/, 'flex children must be allowed below min-content width')
  const labelRule = /\.dsh-mcp-tool-param-label\{([^}]*)\}/.exec(css)
  assert.ok(labelRule, 'find the ToolSearch parameter label rule')
  assert.match(labelRule[1], /white-space:nowrap/, 'labels must stay on one line instead of wrapping character by character')
  assert.match(labelRule[1], /min-width:0/, 'flex children must be allowed below min-content width')
  assert.doesNotMatch(labelRule[1], /flex:none/, 'unbounded min-content labels must not force the input off-screen')
  assert.match(
    css,
    /@media\s*\(max-width:760px\)\{[\s\S]*?\.dsh-mcp-tool-params-grid\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/,
    'narrow layouts fall back to a two-column grid with the catalog toggle spanning a row',
  )
})

test('项目作用域下的「已配置」只看这个项目自己，不沿用全局标记', () => {
  // 真机实测出来的：切到项目作用域后，全局装过的 Exa/Firecrawl 显示成
  // 「已写入本项目配置」+「移除」，而那个项目一条配置都没有（药丸写着 0 个 MCP）。
  // 根因是这里原来只**补** true、从不改成 false——Host 的目录是按全局 effective 标的。
  const internals = loadClientInternals()
  const { catalogForScope } = internals
  const catalog = [
    { id: 'exa', name: 'exa', installed: true },        // 全局装过
    { id: 'fetch', name: 'fetch', installed: false },   // 谁都没装
  ]

  const globalView = catalogForScope(catalog, { isWorkspace: false, knownNames: [] })
  assert.equal(globalView[0].installed, true, '全局作用域：Host 报什么就是什么')

  const projectView = catalogForScope(catalog, { isWorkspace: true, knownNames: [] })
  assert.equal(projectView[0].installed, false, '本项目没装 → 不能说「已配置」')
  assert.equal(projectView[0].globallyInstalled, true, '但要如实标出「全局已装」')
  assert.equal(projectView[1].installed, false)
  assert.equal(projectView[1].globallyInstalled, false)

  const projectInstalled = catalogForScope(catalog, { isWorkspace: true, knownNames: [{ serverName: 'exa' }] })
  assert.equal(projectInstalled[0].installed, true, '本项目装了就是装了')
  assert.deepEqual([...projectInstalled[0].installedAs], ['exa'], '移除要按本项目的名字定位')
  // 输入不能被改写（面板里同一份目录会被两种作用域各用一次）。
  assert.equal(catalog[0].installed, true, 'catalogForScope 不得原地改输入')
})

test('市场目录的重载键必须包含作用域与当前的 serverName 集合', () => {
  // 真机实测的两条同源缺陷：只看「是不是项目」的话
  //   · 全局 ↔ 项目：切过去那一帧 `servers` 还是上一作用域的 → 全局装过的算成本项目已配置；
  //   · 项目 ↔ 项目：isWorkspace 不变 → 目录根本不重载。
  assert.match(clientSource, /const knownNamesKey = \(Array\.isArray\(knownNames\)/,
    '必须把名字集合压成稳定键')
  assert.match(clientSource, /\}, \[call, isWorkspace, knownNames, knownNamesKey\]\)/,
    'loadCatalog 的依赖要含作用域与名字集合')
  assert.doesNotMatch(clientSource, /knownNamesRef/, '旧的 ref 写法会读到上一个作用域的名字')
})

test('安装目标只列可写位置，且默认不是只读的内置目录', () => {
  // 真机实测出来的：安装弹窗的候选是「内置（只读）／全局 · .agents/skills／项目 X · .agents/skills」，
  // 而**只读的内置目录排在第一个、并且是默认选中**——importSkill 不传 writable 时宿主按可写处理，
  // 于是「安装」会直接往内置目录里写。根因：宿主在每一行上标了 writable，客户端把它丢了。
  const internals = loadClientInternals()
  const rows = [
    { name: 'a', source: 'bundled', scope: 'global', root: 'C:/app/skills', writable: false },
    { name: 'b', source: 'user-agents', scope: 'global', root: 'C:/u/.agents/skills', writable: true },
    { name: 'c', source: 'user-dsh', scope: 'global', root: 'C:/u/.dsh/skills', writable: true },
    { name: 'd', source: 'project-agents', scope: 'project', cwd: 'D:/w/one', root: 'D:/w/one/.agents/skills', writable: true },
  ]
  const options = internals.skillScopeOptions(rows)
  const bySource = Object.fromEntries([...options].map((o) => [o.source, o]))
  assert.equal(bySource.bundled.writable, false, 'writable 必须一路带到候选上')
  assert.equal(bySource['user-agents'].writable, true)

  // 排序：先按「全局 / 项目」分组（用户级是默认视角），组内按宿主 rank。
  // 按字母序会得到 bundled 排第一（'b' < 'u'）——那正是默认目标变成只读目录的原因。
  assert.deepEqual([...options].map((o) => o.source),
    ['user-dsh', 'user-agents', 'bundled', 'project-agents'],
    '全局组在前、组内按 rank；bundled 属 global 档所以留在全局组里')
  // 只读的内置在全局组里排最后本来就不该被选中，而它更不该出现在安装目标里——
  // 下面这条才是真正决定用户看到什么的那一步。
  const targets = [...options].filter((o) => o.writable !== false)
  assert.deepEqual(targets.map((o) => o.source), ['user-dsh', 'user-agents', 'project-agents'])
  assert.equal(targets[0].source, 'user-dsh', '默认目标是 DSH 原生的用户级目录（rank 最小）')
  // 接线：弹窗与确认安装都只吃这份可写清单。
  assert.match(clientSource, /const installTargets = scopeOptions\.filter\(\(option\) => option\.writable !== false\)/)
  assert.match(clientSource, /scopeOptions: installTargets/)
  assert.match(clientSource, /const installTarget = resolveInstallTarget\(installTargets, scope\)/)
  assert.match(clientSource, /setScope\(installTarget \? installTarget\.id : scope\)/,
    '保留已选身份，目标失效时不得回落首项')
})

test('安装目标优先用宿主报的全部位置，老宿主退回发现集', () => {
  // skillTargets 是新方法：它列的才是「可以装到哪里」（含还没建的）；拿不到时
  // 必须退回原来的发现集，而不是把「安装到」变成空的。
  const internals = loadClientInternals()
  const discovered = [{ source: 'user-agents', label: '全局 · .agents/skills', scope: 'global', root: 'C:/u/.agents/skills', writable: true }]

  // ① 宿主给了全部位置：用它的（含 exists:false 的，并标 pending）
  const hostTargets = [
    { source: 'bundled', root: 'C:/app/skills', scope: 'global', writable: false, exists: true },
    { source: 'user-agents', root: 'C:/u/.agents/skills', scope: 'global', writable: true, exists: true },
    { source: 'user-dsh', root: 'C:/u/.dsh/skills', scope: 'global', writable: true, exists: false },
    { source: 'project-agents', root: 'D:/w/one/.agents/skills', scope: 'project', writable: true, exists: false, projectPath: 'D:/w/one' },
  ]
  const options = internals.skillTargetOptions(hostTargets, discovered)
  // 全局组在前（组内按 rank），项目组在后。bundled 属 global 档所以留在全局组里，
  // 但它只读、会被 installTargets 过滤掉，所以不影响弹窗里看到的顺序与默认项。
  assert.deepEqual([...options].map((o) => o.source), ['user-dsh', 'user-agents', 'bundled', 'project-agents'],
    '全局在前、项目在后；还没建的位置照样在里面')
  const bySource = Object.fromEntries([...options].map((o) => [o.source, o]))
  assert.equal(bySource['user-dsh'].pending, true, '还没建的要标出来（安装时创建）')
  assert.equal(bySource['user-dsh'].exists, false)
  assert.equal(bySource['user-agents'].pending, false)
  assert.equal(bySource['user-dsh'].label, '全局 · .dsh/skills', '标签复用 SCOPE_LABELS，不另起一份文案')
  assert.equal(bySource['project-agents'].label, '项目 one · .agents/skills', '项目位置要带项目名')
  assert.equal(bySource.bundled.writable, false)

  // ② 老宿主（方法不存在 → 空数组）：退回发现集，界面不会空
  assert.deepEqual([...internals.skillTargetOptions([], discovered)].map((o) => o.source), ['user-agents'])
  assert.deepEqual([...internals.skillTargetOptions(undefined, discovered)].map((o) => o.source), ['user-agents'])
  // ③ 两边都没有：空数组（弹窗会显示「没有可写入的技能目录」而不是假选项）
  assert.deepEqual([...internals.skillTargetOptions([], [])], [])
})

test('外部源（skillhub.cn）：安装走同一套落点，但闸门换成披露 + 显式确认', () => {
  // 上游没有 license 字段 —— 所以外部源**不能**走许可判定（假装能判就是编），
  // 改成：把上游真有的东西（发布方认证、安全扫描结论、要不要 key）摆出来，
  // 并要求一次显式确认。落点仍然是同一套「安装到」（这是直连上游的意义所在）。
  const internals = loadClientInternals()
  const entry = { source: 'skillhub', slug: 'tencent-docs', name: '腾讯文档 TENCENT DOCS', requiresApiKey: true, pageUrl: 'https://skillhub.cn/skills/tencent-docs' }
  const scopeOptions = [{ source: 'user-dsh', label: '全局 · .dsh/skills', scope: 'global', root: 'C:/u/.dsh/skills', writable: true, exists: false, pending: true }]

  // ① 披露信息还没到位：也要能开，并如实说「未提供」，不能崩
  const bare = internals.__render(internals.SkillInstallModal, { entry, scopeOptions, scope: 'user-dsh', onScope() {}, onClose() {}, onConfirm() {}, busy: false, external: { pageUrl: entry.pageUrl, publisher: null, security: null, requiresApiKey: true } })
  const bareText = textOf(bare).join(' | ')
  assert.match(bareText, /外部源/, '外部源要有专门的披露块')
  assert.match(bareText, /本插件未核验/, '要说清本插件**没做什么**')
  assert.match(bareText, /上游未提供/, '缺信息时如实说未提供，不编')
  assert.match(bareText, /不需要?要 API Key|需要 API Key/, '要不要 key 是上游给的事实，要显示')
  // 外部源没有许可 → 不该出现许可闸门那套文案
  assert.doesNotMatch(bareText, /许可受限/)
  assert.doesNotMatch(bareText, /我已阅读该许可/)

  // ② 详情到位：认证主体与安全扫描结论都要摆出来
  const full = internals.__render(internals.SkillInstallModal, {
    entry, scopeOptions, scope: 'user-dsh', onScope() {}, onClose() {}, onConfirm() {}, busy: false,
    external: {
      pageUrl: entry.pageUrl,
      publisher: { name: '腾讯文档团队', verified: true, certifiedName: '腾讯科技（深圳）有限公司' },
      security: { keen: { status: 'benign', statusText: '安全，无风险' }, sanbu: { status: 'benign', statusText: '安全，无风险' } },
      requiresApiKey: true,
    },
  })
  const fullText = textOf(full).join(' | ')
  assert.match(fullText, /腾讯科技（深圳）有限公司/, '认证主体才是「谁背的书」')
  assert.match(fullText, /安全，无风险/)
  assert.match(fullText, /外部来源/, '确认句要说清是外部来源')

  // ③ 确认前不给装；勾上才给装（复用内置目录那套 ack 机制，只是句子不同）
  const confirmBtn = () => {
    const modal = collectAll(full, (node) => node.type === internals.Btn || node.type === 'button').at(-1)
    return modal
  }
  assert.equal(confirmBtn().props.disabled, true, '未勾选确认时安装不可点')

  // ④ 接线：外部源调 skillHubInstall；落点只送**引用**（source + root + projectPath），
  // 确认（acknowledged）也必须在 wire 上——UI 的勾选框只是它的界面。
  // 调用助手名不钉（技能面的写动作统一走 act，见 lib/client.js 里 act 的说明）：这里钉的是
  // 「入口只有一个」+ wire 上的字段，与助手叫什么无关。
  assert.match(clientSource, /await (?:call|act)\('skillHubInstall', \{/)
  assert.match(clientSource, /source: option\.source,/)
  assert.match(clientSource, /projectPath: option\.projectPath,/)
  assert.match(clientSource, /acknowledged: true,/, '确认必须上 wire，不能只留在客户端')
  assert.match(clientSource, /const installTarget = resolveInstallTarget\(installTargets, scope\)/,
    '落点必须按安装目标身份解析，不能按 source 取首个')
  assert.match(clientSource, /const option = installTarget/, '摘要、默认选择与实际写入消费同一目标')
  // 市场只剩 skillhub.cn 一条来源，所以安装只走 skillHubInstall，不存在第二条「假装能装」的路。
  // 原来这里钉的是「内置精选不得出现 type:'market'」——那条路已经整条删掉了（没有可固定的
  // commit，抓默认分支不可复现），现在钉的是**不再有任何别的安装入口**。
  assert.equal((clientSource.match(/await (?:call|act)\('skillHubInstall'/g) ?? []).length, 1,
    '安装只能有一个入口：skillHubInstall')
  // 落点是**同一份** installTargets，两个能力面不各建一套
  assert.equal((clientSource.match(/scopeOptions: installTargets/g) ?? []).length, 1)
})

test('外部源的两类失败必须分开说：宿主没这接口 ≠ 上游挂了', () => {
  // 真机事故：新版面板跑在**更新前启动的宿主进程**上，skillHubSearch 这个 endpoint
  // 根本不存在，wire 直接 404。第一版把它显示成「skillhub.cn 不可用」——
  // 上游一次都没被访问过，用户会去查网络，而真正要做的是重启宿主。
  const internals = loadClientInternals()
  const { classifyHubError } = internals
  // 判据取自真机抓到的 wire 原文（两条标记都是网关用词）
  const observed = 'client api: skillsManager/skillHubSearch failed: transport failure for /api/skillsManager/skillHubSearch: HTTP 404'
  assert.equal(classifyHubError(observed), 'missing')
  assert.equal(classifyHubError('连接 skillhub.cn 失败：请求超时'), 'upstream')
  assert.equal(classifyHubError('skillhub.cn 返回 HTTP 500'), 'upstream', '上游自己 500 是上游的问题')
  assert.equal(classifyHubError(''), 'upstream', '拿不准时按上游处理（不假装是宿主没装）')

  // 接线：分类结果决定文案与处置。市场只剩 skillhub 一条来源之后，「宿主没这个接口」不再
  // 有「返回内置精选」这条退路——那反而更要说清楚该怎么办（重启宿主），否则用户面对的是
  // 一个没有任何可用来源的空市场。
  assert.match(clientSource, /hub\.kind === 'missing'/)
  assert.match(clientSource, /当前宿主进程还没有外部源接口/)
  assert.match(clientSource, /重启宿主（dsh 进程）后即可使用/)
  assert.match(clientSource, /连接 skillhub\.cn 失败/)
})

test('底栏统计必须跟着看得见的那一批行走', () => {
  // 真机实测出来的：作用域药丸筛出 12 行，底栏却还写着全量的「25 个技能 · 25 已启用」。
  // 底栏就贴在列表下面，两个数字对不上读起来像 bug；作用域的总量由药丸自己带着。
  // 这里钉的是**接线**（统计的输入是 filtered / visibleRows，不是 servers / rows），
  // 纯函数本身由上一条用例覆盖。
  assert.match(clientSource, /const mcpListFooter = h\(ListFooter, \{\n\s*text: mcpStatsText\(filtered\)/)
  assert.match(clientSource, /h\(ListFooter, \{\n\s*text: skillStatsText\(visibleRows\)/)
  assert.doesNotMatch(clientSource, /mcpStatsText\(servers\)/, '底栏不得统计全量 MCP')
  assert.doesNotMatch(clientSource, /skillStatsText\(rows\)/, '底栏不得统计全量技能')
})

test('一键「全部延迟」两个作用域都能用，且各写各的文件', () => {
  // 曾经「批量」因为缺 RPC 被明确否决（ListFooter 的注释记着）。一键全部不是多选：
  // 它是单一语义 + 服务端一次改写，所以现在做。多选**仍然没做**。
  assert.match(clientSource, /setDeferAll\(/)
  // 计数取当前作用域的**全量**行：Host 的 setDeferAll 改的就是 patch/项目配置里的全部
  // managed 条目。按 filtered 算的话，一有筛选，title 写「所有 MCP（N 个）」而完成后
  // toast 写「已把 M 个服务器…」——同一次交互两个数，用户不知道该信哪个。
  // （底栏统计仍然跟 filtered 走，那是另一件事：它描述的是屏幕上看得见的那批行。）
  assert.match(clientSource, /deferAllState\(servers, scope === 'global' \? \{\} : \{ includeWorkspace: true \}\)/)
  assert.doesNotMatch(clientSource, /deferAllState\(filtered/, '一键延迟的计数不得跟筛选后的行走')
  // 两个作用域都要接线，且载荷不同：全局改 profile patch，项目改 .dsh/mcp.json。
  assert.match(clientSource, /inWorkspace \? \{ wsPath: scope, defer: next \} : \{ defer: next \}/,
    '项目作用域必须带 wsPath，否则会写错文件')
  // 项目作用域必须打开 includeWorkspace，否则项目行全被滤掉、按钮永远禁用。
  assert.match(clientSource, /includeWorkspace: true/)
  // 按钮不得常驻可点：没有可改对象时必须禁用，否则点一下返回 changed:0 而界面毫无变化。
  assert.match(clientSource, /deferAll\.total === 0 \|\| busy/)
})

test('排序键覆盖三种口径，且同键保持宿主返回的原始顺序', () => {
  const internals = loadClientInternals()
  const { sortServers, sortSkills, SORT_KEYS } = internals
  // ⚠️ 全部经 `[...]` 转成本地数组：vm 里的数组是**另一个 realm** 的 Array，
  // deepStrictEqual 会连原型一起比，跨 realm 即使内容相同也会红。
  assert.deepEqual([...SORT_KEYS], ['default', 'name', 'status'])
  // 没有「按作用域」：MCP 面按作用域药丸切开、技能面按组切开，每个列表里只可能有一种
  // 作用域，那个键永远改不动任何可见的东西。真机点过才看出来的。
  assert.equal(SORT_KEYS.includes('scope'), false, '排序键里不得有作用域这一档')

  const servers = [
    { serverName: 'zeta', enabled: true, status: 'connected', scope: 'global' },
    { serverName: 'alpha', enabled: true, status: 'failed', scope: 'workspace' },
    { serverName: 'mid', enabled: false, status: 'stopped', scope: 'global' },
  ]
  const names = (rows) => [...rows].map((s) => s.serverName)
  assert.deepEqual(names(sortServers(servers, 'default')), ['zeta', 'alpha', 'mid'],
    '默认顺序必须原样返回（不重排）')
  assert.deepEqual(names(sortServers(servers, 'name')), ['alpha', 'mid', 'zeta'])
  assert.deepEqual(names(sortServers(servers, 'status')), ['alpha', 'zeta', 'mid'],
    '有问题的排最前，停用排最后')
  assert.deepEqual(names(sortServers(servers, 'scope')), ['zeta', 'alpha', 'mid'],
    '未知键必须是「原样返回」，不能悄悄换一种排法')

  const stable = [
    { serverName: 'b', enabled: true, status: 'connected' },
    { serverName: 'a', enabled: true, status: 'connected' },
  ]
  assert.deepEqual(names(sortServers(stable, 'status')), ['b', 'a'],
    '状态相同的行必须保持原顺序（顺序突变看起来像「数据被改了」）')

  const skills = [
    { name: 'zhanggui', enabled: true, source: 'user-agents', scope: 'global' },
    { name: 'docx', enabled: false, source: 'project-agents', scope: 'project', cwd: '/w/a' },
  ]
  const skillNames = (rows) => [...rows].map((r) => r.name)
  assert.deepEqual(skillNames(sortSkills(skills, 'status')), ['docx', 'zhanggui'],
    '已停用的排前面——那是需要你处理的那一批')
  assert.deepEqual(skillNames(sortSkills(skills, 'name')), ['docx', 'zhanggui'])
})

// ═══ ⑥ 作用域药丸与列表分组同源 ═════════════════════════════════════════════
test('作用域药丸的计数与它筛出来的行数一定相等', () => {
  const internals = loadClientInternals()
  const { skillScopeTabs, skillGroups, skillGroupKey } = internals
  const rows = [
    { name: 'a', source: 'user-agents', scope: 'global' },
    { name: 'b', source: 'user-agents', scope: 'global' },
    { name: 'c', source: 'project-agents', scope: 'project', cwd: '/w/one' },
    { name: 'd', source: 'project-agents', scope: 'project', cwd: '/w/two' },
    { name: 'e', source: 'bundled', scope: 'global' },
  ]
  const tabs = skillScopeTabs(rows)
  assert.equal(tabs[0].key, 'all')
  assert.equal(tabs[0].count, rows.length)
  // 药丸的 key 必须是分组身份本身：各算一份的话，药丸点了筛不出行，
  // 而界面上看不出哪里错（高亮正常、列表空着）。
  assert.deepEqual(tabs.slice(1).map((tab) => tab.key), skillGroups(rows).map((group) => group.key))
  for (const tab of tabs.slice(1)) {
    const matched = rows.filter((row) => skillGroupKey(row) === tab.key)
    assert.equal(matched.length, tab.count,
      `药丸「${tab.label}」写着 ${tab.count}，实际筛出 ${matched.length} 行`)
  }
  // 两个项目即使 source 相同也必须各占一个药丸（否则点了会筛出两个项目的技能）。
  assert.equal(tabs.filter((tab) => tab.label.includes('项目')).length, 2)
})

// ═══ ⑦ 图标：全部画在 16×16 里，且不再用字符 ═══════════════════════════════
test('每个图标路径都落在 Icon 的 16×16 viewBox 内', () => {
  // 事故现场：edit / eye / copy 三条是照 24 单位的网格写的（edit 的 y 一直到 20），
  // 而 Icon 的 viewBox 是 '0 0 16 16' 且不做缩放——坐标出框等于那个图标**整个不可见**，
  // 「编辑」按钮上一直是空的，没有任何用例会红。
  const { ICONS } = loadClientInternals()
  const names = Object.keys(ICONS)
  assert.ok(names.length >= 20, `图标表只有 ${names.length} 条，像是被删空了`)
  for (const [name, d] of Object.entries(ICONS)) {
    assert.equal(typeof d, 'string')
    assert.ok(d.length > 0, `ICONS.${name} 是空的`)
    for (const token of d.match(/\d+(?:\.\d+)?/g) ?? []) {
      assert.ok(Number(token) <= 16,
        `ICONS.${name} 的坐标 ${token} 超出了 16×16 的 viewBox（出框的图标整个看不见）`)
    }
  }
})

test('面板不再用字符充当图标', () => {
  // 三套折叠指示器（向下/向右的三角字符、常驻三角 + CSS 旋转、感叹号）、
  // 删除键上的乘号、两处警示三角，都换成了 Icon。
  // 字符的基线、字号与字体回退各平台不同，换台机器就换一副样子。
  for (const literal of ["'▾'", "'▸'", "'✕'", "'⚠"]) {
    assert.equal(clientSource.includes(literal), false,
      `渲染代码里还留着字符图标 ${literal}——统一走 Icon + ICONS`)
  }
})

// ═══ ⑧ 死样式与旧类名的棘轮 ═════════════════════════════════════════════════
test('被替换掉的类名不得回流', () => {
  // 每一条都是这次改版**删掉**的：市场浮层、技能面私有原语、更新条自有样式、
  // 让位条自有样式。
  const prefixes = [
    'dsh-mcp-upd',
    'dsh-skills-banner',
    'dsh-skills-card',
    'dsh-skills-mode',
    'dsh-skills-tag',
    'dsh-skills-grid',
    'dsh-skills-bar',
    'dsh-skills-search',
    'dsh-mcp-builtin-',
    'dsh-mcp-market-grid',
    'dsh-mcp-market-chips',
    'dsh-mcp-market-search',
    'dsh-mcp-market-stat',
  ]
  for (const prefix of prefixes) {
    assert.equal(clientSource.includes(`className: '${prefix}`), false, `${prefix} 不应再被渲染`)
  }
  assert.equal(clientSource.includes('BuiltinInstallModal'), false, '市场已改为内联视图，浮层组件应已删除')
  assert.equal(clientSource.includes("'dsh-mcp-modal dsh-mcp-market'"), false, '市场不得回退成浮层')
})

test('市场卡片不再与详情卡片撞同一个类名', () => {
  // 撞名的代价是真实的：市场那条 `.dsh-mcp-card{display:flex}` 曾经把
  // `.dsh-mcp-pane-off{display:none}` 压掉，三个页签同时显示。
  assert.match(clientSource, /className: 'dsh-mcp-mcard' \+ \(item\.installed/)
  assert.match(clientSource, /className: 'dsh-mcp-mcard' \+ \(installed/)
  // 详情/表单里的内容卡仍叫 .dsh-mcp-card：4 处（两个详情各两页）。
  assert.equal((clientSource.match(/className: 'dsh-mcp-card' \+ paneOff/g) ?? []).length, 4,
    '详情内容卡的数量变了——确认不是市场卡片借用了这个名字')
})

test('市场的搜索是「提交才打上游」：草稿与已提交关键字必须分开', () => {
  // ⚠️ 这条抓的是一个**真实缺陷**（2026-10-10 真机 + 依赖链证实）：
  //   症状：在搜索框里每敲一个字就发一次 skillHubSearch（宿主侧打到 skillhub.cn）。
  //   根因：`searchHub` 是 useCallback，依赖里含 `query`（输入框直接绑的那份状态），
  //         而挂载副作用是 `useEffect([call, searchHub])` —— 击键改 query ⇒ searchHub 换身份
  //         ⇒ effect 重跑 ⇒ 发请求。与代码注释和文档都写着的「显式触发（回车 / 切分类）」相反。
  //   修法：草稿（marketDraft）与已提交关键字（hubKeyword）分开；卸载依赖上只留后者；
  //         顺带把管理面筛选词（query）与市场草稿也分开——它们本来就是两个搜索框。
  //
  // 为什么这里是**文本守卫**而不是行为断言：本仓库的两套假 React 都不模拟
  // useCallback 的 memo 与 useEffect 的依赖比较（`useCallback: (cb) => cb`），
  // 所以「击键不重发」在 CI 里表达不出来。行为证据是真机 wire：修前敲 3 个字 = 3 次请求，
  // 修后敲 3 个字 = 0 次、回车 = 1 次（见提交说明）。这里的形状是那条行为在源码上的投影。
  assert.match(clientSource, /const \[marketDraft, setMarketDraft\] = useState\(\'\'\)/, '市场关键字要有草稿态')
  assert.match(clientSource, /const \[hubKeyword, setHubKeyword\] = useState\(\'\'\)/, '市场关键字要有已提交态')
  assert.match(clientSource, /\}, \[call, hubCategory, hubKeyword\]\);/, 'searchHub 必须依赖已提交的关键字')
  assert.doesNotMatch(clientSource, /\}, \[call, hubCategory, (?:query|marketDraft)\]\);/,
    'searchHub 不得依赖草稿/筛选词——那会让每次击键都打一次上游')
  assert.match(clientSource, /onChange: \(event\) => setMarketDraft\(event\.target\.value\)/)
  assert.match(clientSource, /onKeyDown: \(event\) => \{ if \(event\.key === 'Enter'\) setHubKeyword\(marketDraft\); \}/)
  assert.doesNotMatch(clientSource, /value: query,\n\s+placeholder: '搜索 skillhub\.cn/,
    '市场搜索框不得再绑管理面的筛选词')
  assert.equal((clientSource.match(/await call\('skillHubCategories', \{ locale: contentLocale\(\) \}\)/g) ?? []).length, 1,
    '分类调用必须带 locale，且只有一个调用点')
  assert.equal((clientSource.match(/await call\('skillHubCategories'/g) ?? []).length, 1,
    '分类接口只该有一个调用点：塞进搜索的 effect 里会每搜一次多打一次分类接口')
  // 四个 SkillHub wire 路径都必须跟随 contentLocale(): 搜索（首屏/翻页）、分类、详情。
  assert.equal((clientSource.match(/call\('skillHubSearch', \{[^}]*locale: contentLocale\(\)/g) ?? []).length, 2,
    '首屏和翻页搜索都必须携带内容语言')
  assert.equal((clientSource.match(/call\('skillHubDetail', \{[^}]*locale: contentLocale\(\)/g) ?? []).length, 1,
    '技能详情必须携带内容语言')
  assert.equal((clientSource.match(/void searchHub\(\);/g) ?? []).length, 1,
    'searchHub 的直接调用点只应有挂载/依赖变化那一处（重试按钮用 onClick 传函数）')
})


// ═══ ⑥b 连接诊断：refs 卡住不归零是唯一的泄漏信号（R10）═════════════════════
//
// 为什么需要这一组：宿主侧的 `projectConnections` 早就实现并上了 wire，`projectConnectionsView`
// 也有真宿主用例（refs / sessions / 空闲回收），但**面板没有入口**——`docs/design.md` 自己
// 写着"面板暂未接线"。于是一个只读的排障面存在了很久却没人能用，而它回答的正是单行视图
// 回答不了的问题：`refs > sessions` 说明某条共享连接的引用卡住不归还。
//
// 判定必须是**纯函数**：客户端在本仓库跑不了 hook 行为，但纯函数能真跑。
test('连接诊断：refs 大于会话数是泄漏信号，正常连接不报异常', () => {
  const { connectionAnomalyOf } = loadClientInternals()
  assert.equal(typeof connectionAnomalyOf, 'function', 'connectionAnomalyOf 必须存在（纯函数，可单测）')
  const base = {
    wsPath: '/w', serverName: 's', sessions: 1, refs: 1, state: 'ready',
    toolCount: 2, idle: false, duplicateOwners: [], configStale: false, configError: '', scopeError: '',
  }
  // ① 健康：引用数与会话数相等，无其它异常 → 不报。
  assert.equal(connectionAnomalyOf(base), null)
  // ② 空闲待回收是**正常**状态（最后一个会话结束后连接留着待用），不是异常。
  assert.equal(connectionAnomalyOf({ ...base, sessions: 0, refs: 0, idle: true }), null)
  // ③ 泄漏：引用比会话多。这是本视图存在的理由。
  assert.match(connectionAnomalyOf({ ...base, refs: 3 }).text, /引用/)
  // ④ 配置已变：连接是旧配置建的（写盘路径会立刻重载，正常情况下恒为 false）。
  assert.match(connectionAnomalyOf({ ...base, configStale: true }).text, /配置/)
  // ⑤ 配置读不出来 / 作用域故障：都如实报，不伪装成健康。
  assert.match(connectionAnomalyOf({ ...base, configError: 'ENOENT' }).text, /配置/)
  assert.match(connectionAnomalyOf({ ...base, scopeError: 'scope gone' }).text, /作用域/)
  // ⑥ 同名多条目：身份冲突会让其中一条静默连不上。
  assert.match(connectionAnomalyOf({ ...base, duplicateOwners: ['mcp-exa'] }).text, /同名/)
})

test('项目页有连接诊断入口；展开后才取数，异常连接被标出', async (t) => {
  const renderer = createHookRenderer()
  const internals = loadClientInternals(renderer)
  const wsPath = '/tmp/ws-diag'
  const polls = new Set()
  const calls = []
  const props = {
    remotes: {
      mcp: async (method, args) => {
      calls.push({ method, args })
      if (method === 'list') return { ok: true, servers: [], workspaces: [] }
      if (method === 'listWorkspaces') return { ok: true, workspaces: [{ path: wsPath, name: 'diag' }] }
      if (method === 'getWorkspaceView') return { ok: true, servers: [], global: [], exclude: [], revision: 'rev-1', revealRevision: '' }
      if (method === 'projectConnections') {
        return {
          ok: true,
          connections: [
            { wsPath, serverName: 'leaky', sessions: 1, refs: 3, state: 'ready', toolCount: 2, idle: false, duplicateOwners: [], configStale: false, configError: '', scopeError: '' },
            { wsPath, serverName: 'healthy', sessions: 2, refs: 2, state: 'ready', toolCount: 2, idle: false, duplicateOwners: [], configStale: false, configError: '', scopeError: '' },
          ],
        }
      }
      return { ok: true }
      },
      skills: async () => ({ ok: true, skills: [] }),
    },
    timer: { interval(run) { const poll = { run }; polls.add(poll); return () => polls.delete(poll) }, timeout() {} },
    pluginManager: null, floating: true, onClose() {},
  }
  t.after(() => {
    renderer.__unmount(internals.McpTab)
  })

  let tree = internals.__render(internals.McpTab, props)
  await internals.__settle()
  // ⚠️ 假 React 的 __render 才产出新树：settle 只推进 effect 与 state，不重绘图。
  // 少了这一行，下面读到的是 settle **之前**的树（workspaces 还是空，药丸不存在）。
  tree = internals.__render(internals.McpTab, props)
  // 切到项目作用域（诊断只对项目连接有意义）
  const tabs = collectAll(tree, (node) => Array.isArray(node?.props?.tabs) && node.props.tabs.some((tab) => tab.key === wsPath))[0]
  assert.ok(tabs, '必须从实际渲染的作用域药丸切换')
  tabs.props.onSelect(wsPath)
  await internals.__settle()
  tree = internals.__render(internals.McpTab, props)

  // ① 入口存在，且**默认不取数**（排障视图不该在每次打开项目页时多打一个 RPC）。
  const toggle = collectAll(tree, (node) => typeof node?.props?.onClick === 'function'
    && typeof node?.props?.children === 'string' && node.props.children.includes('连接诊断'))[0]
  assert.ok(toggle, '项目页必须有「连接诊断」入口')
  assert.equal(calls.filter((entry) => entry.method === 'projectConnections').length, 0,
    '折叠状态下不得调用 projectConnections（零轮询开销）')

  // ② 展开后取数并渲染：异常连接被标出，健康的不标。
  toggle.props.onClick()
  await internals.__settle()
  tree = internals.__render(internals.McpTab, props)
  const diagCalls = calls.filter((entry) => entry.method === 'projectConnections')
  assert.equal(diagCalls.length, 1, `展开时取一次：${JSON.stringify(diagCalls)}`)
  const flat = JSON.stringify(tree)
  assert.match(flat, /leaky/, '每条连接都要出现（serverName 是排障的定位键）')
  assert.match(flat, /healthy/)
  assert.match(flat, /refs 3 \/ 会话 1|引用/, `泄漏那一条必须被标出：${flat.slice(0, 400)}`)
})

// ── R11：本机导入的两个纯函数 + 一条真跑的接线用例 ─────────────────────────
//
// 为什么这些能"真跑"：客户端在本仓库跑不了真实文件选择器，但 `base64FromBytes` /
// `skillImportPayloadOf` / `importSkillFile` 的输入都能从外部给——传一个带 `text()` /
// `arrayBuffer()` 的假 file 就能跑完整条链路。这比"读源码正则"强得多。
test('base64FromBytes 与 Buffer 逐字节一致（含填充与各长度余数）', () => {
  const { base64FromBytes } = loadClientInternals()
  for (const length of [0, 1, 2, 3, 4, 5, 17, 256]) {
    const bytes = Uint8Array.from({ length }, (_, index) => (index * 37 + 11) % 256)
    assert.equal(base64FromBytes(bytes), Buffer.from(bytes).toString('base64'),
      `长度 ${length} 的编码必须与标准实现一致`)
  }
})

test('skillImportPayloadOf 按扩展名决定传内容还是传字节，落点原样带上', () => {
  const { skillImportPayloadOf } = loadClientInternals()
  const target = { source: 'user-agents', root: '/root', projectPath: undefined }
  // ① 文本技能：走 content（不需要字节）。
  const text = skillImportPayloadOf({ name: 'my-skill.MD', text: '---\nname: x\n---\n', target })
  assert.equal(text.content, '---\nname: x\n---\n')
  assert.equal(text.archiveBase64, undefined)
  assert.deepEqual([text.source, text.root], ['user-agents', '/root'])
  // ② 归档：走 archiveBase64，且编码正确。
  const bytes = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x00])
  const archive = skillImportPayloadOf({ name: 'pack.zip', bytes, target })
  assert.equal(archive.content, undefined)
  assert.equal(archive.archiveBase64, Buffer.from(bytes).toString('base64'))
  // ③ 没有扩展名 / 未知扩展名 → 当归档（宿主会按魔数判并给出明确报错，不在这里猜）。
  assert.ok(skillImportPayloadOf({ name: 'noext', bytes, target }).archiveBase64)
  // ④ 落点参数是**引用**，不当场解析成路径（解析只有一个真相源，在宿主侧）。
  assert.equal(skillImportPayloadOf({ name: 'a.md', text: '', target }).root, '/root')
})

test('importSkillFile 把文件的文本/字节转成 payload 并交给 act；失败时如实报', async () => {
  const { importSkillFile } = loadClientInternals()
  const target = { source: 'user-agents', root: '/root' }
  const calls = []
  const flashes = []
  const act = async (method, payload) => { calls.push({ method, payload }); return true }

  // ① 文本文件：只调用 text()，不碰 arrayBuffer()（后者对大文件是多余的拷贝）。
  const textFile = {
    name: 'flat.md',
    text: async () => '---\nname: flat\n---\n',
    arrayBuffer: async () => { throw new Error('文本文件不该读字节') },
  }
  assert.equal(await importSkillFile({ file: textFile, target, act, flash: (m) => flashes.push(m) }), true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'importSkill')
  assert.equal(calls[0].payload.content, '---\nname: flat\n---\n')
  assert.equal(calls[0].payload.root, '/root')

  // ② 归档：读字节并 base64。
  const archiveFile = {
    name: 'pack.zip',
    text: async () => { throw new Error('归档不该当文本读') },
    arrayBuffer: async () => Uint8Array.from([0x50, 0x4b, 0x03, 0x04]).buffer,
  }
  assert.equal(await importSkillFile({ file: archiveFile, target, act, flash: () => {} }), true)
  assert.equal(calls[1].payload.archiveBase64, Buffer.from([0x50, 0x4b, 0x03, 0x04]).toString('base64'))

  // ③ 没有落点：不发请求，只说清楚为什么。
  flashes.length = 0
  assert.equal(await importSkillFile({ file: textFile, target: null, act, flash: (m) => flashes.push(m) }), false)
  assert.equal(calls.length, 2, '没有落点时不得发 RPC')
  assert.match(flashes[0], /写入/)

  // ④ 读文件失败：说原因，不静默。
  flashes.length = 0
  const broken = { name: 'x.md', text: async () => { throw new Error('EPERM') } }
  assert.equal(await importSkillFile({ file: broken, target, act, flash: (m) => flashes.push(m) }), false)
  assert.match(flashes[0], /EPERM/)
})

// ── R12：最近日志（纯函数 + 抽屉真渲染）─────────────────────────────────────
//
// 为什么这里是纯函数而不是只读源码：时间格式与"最新在最前"这两件事都能真跑，
// 而它们恰好是最容易写反的地方（宿主给的数组是升序，人读日志习惯是降序）。
test('recentLogLines 把升序数组倒过来，时间用固定宽度时钟', () => {
  const { recentLogLines } = loadClientInternals()
  const stamp = (h, m, s) => new Date(2026, 0, 1, h, m, s).getTime()
  const lines = recentLogLines([
    { type: 'warn', text: 'first', ts: stamp(10, 0, 5) },
    { type: 'error', text: 'second', ts: stamp(10, 0, 9) },
  ])
  // 最新在最前。
  assert.match(lines[0], /^10:00:09 ERROR second$/)
  assert.match(lines[1], /^10:00:05 WARN first$/)
  // 缺失时间戳给固定占位符，不吐 "Invalid Date"。
  assert.match(recentLogLines([{ type: 'log', text: 'x' }])[0], /^--:--:-- LOG x$/)
  // 空/非法输入不抛。⚠️ 用 .length 而不是 deepEqual([])：client 跑在 vm 里，
  // 它返回的数组原型与主 realm 不同，deepStrictEqual 会以 "same structure but are not
  // reference-equal" 失败（R8/R10 都踩过）。
  assert.equal(recentLogLines(undefined).length, 0)
  assert.equal(recentLogLines(null).length, 0)
  assert.equal(recentLogLines([]).length, 0)
})

test('详情诊断页按需取最近日志：不取时零 RPC，取到后交给详情渲染', async (t) => {
  const renderer = createHookRenderer()
  const internals = loadClientInternals(renderer)
  const calls = []
  const logs = [
    { type: 'warn', text: 'attempt 1 failed: ECONNREFUSED', ts: new Date(2026, 0, 1, 10, 0, 1).getTime() },
    { type: 'error', text: 'giving up after 10 attempts', ts: new Date(2026, 0, 1, 10, 0, 2).getTime() },
  ]
  const server = { serverName: 'leaky', scope: 'global', managed: true, enabled: true, transport: 'stdio', phase: 'connected', status: 'connected', toolCount: 1, lastError: 'ECONNREFUSED' }
  const props = {
    call: async (method) => {
      calls.push({ method })
      return method === 'status' ? { ok: true, server: { ...server, recentLogs: logs } } : { ok: true }
    },
    server, tools: [], busy: false,
    onToggle() {}, onReconnect() {}, onEdit() {}, onRemove() {}, onReveal() {},
    revealed: {}, onCopy() {}, excluded: false, onToggleExclude() {},
  }
  t.after(() => renderer.__unmount(internals.ServerDetailPane))

  // hook-renderer **只渲染 root**，子组件留成元素节点——所以这里通过 ofType 读
  // ServerDetailPane 传给 ServerDetail 的 props（这正是被测的接线）。
  const detailProps = () => ofType(internals.__render(internals.ServerDetailPane, props), internals.ServerDetail)[0]?.props
  const before = detailProps()
  assert.ok(before, '详情组件必须被渲染出来')
  assert.equal(before.recentLogs, null, '未点击前 recentLogs 必须是 null（不预取）')
  assert.equal(calls.filter((entry) => entry.method === 'status').length, 0, '打开详情不该发 status')

  // 点击「查看最近日志」→ 取一次 → 交给详情。
  assert.equal(typeof before.onLoadRecentLogs, 'function')
  before.onLoadRecentLogs()
  await internals.__settle()
  const after = detailProps()
  assert.equal(calls.filter((entry) => entry.method === 'status').length, 1, '点一次取一次')
  assert.equal(after.recentLogs.logs.length, 2, '两条都要带上（以前只显示最后一条）')

  // 渲染侧：ServerDetail 是**纯函数**（没有 hooks），可以直接调用验证它真的把两条都画出来、
  // 且最新的在前。这一半不需要 renderer。
  const tree = internals.ServerDetail({ ...props, tab: 'diag', onTab() {}, recentLogs: after.recentLogs, onLoadRecentLogs: before.onLoadRecentLogs })
  const flat = JSON.stringify(tree)
  assert.match(flat, /ECONNREFUSED/, '第一条日志要出现')
  assert.match(flat, /giving up after 10 attempts/, '第二条日志也要出现——这正是 R12 修的那件事')
  assert.ok(flat.indexOf('giving up after 10 attempts') < flat.indexOf('attempt 1 failed'),
    '最新的必须显示在最前面（宿主给的是升序）')
})

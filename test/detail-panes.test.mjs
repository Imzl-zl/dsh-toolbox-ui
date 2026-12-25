// 详情页签：把「头与页签固定、只有正文滚」这件事钉住。
//
// 为什么需要单独一组用例：这两个详情组件（MCP 的 ServerDetail、技能的 SkillDetail）
// 此前是**一根长条**——head、操作按钮、正文卡片全在同一个 overflow-y:auto 的容器里，
// 卡片一多就「滚动一下按钮就没了」。改成页签之后有三条容易静默退化的性质：
//
//   1. 三个页签的内容**全部渲染**，只用 class 关掉非当前的。
//      这是别处既有断言（「详情必须画出技能正文」「详情必须画出真实根目录」）的前提：
//      如果改成只渲染当前页，那些断言会在默认页上看不到正文而变红——或者更糟，
//      被改成只断言当前页，于是「正文到底渲没渲染」再也没人管。
//   2. 硬错误（server.lastError）不进页签。它是「为什么这行是红的」的直接答案，
//      藏到一次点击后面等于把诊断成本转嫁给最需要它的人。
//   3. 切换条目要回到第一页：上一台的页签选择对新的一台没有意义。
//
// 页面结构的断言用类名定位，行为断言用假 React 的 __render（它会消化 setter 触发的重渲染）。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const clientSource = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const exportMarker = 'exports.inject = pluginInject;'
const instrumentedClient = clientSource.replace(
  exportMarker,
  `${exportMarker}\nexports.__panes = { DeferChip, ServerDetail, ServerDetailPane, SkillDetail, SkillDetailPane, ServerList, deferAllState };`,
)
assert.notEqual(instrumentedClient, clientSource, 'client test export marker must stay current')

/** 假 React：与 skills-client.test.mjs 同一手法（useState 跨重渲染保留，setter 置脏）。 */
function loadInternals() {
  const stores = new Map()
  let current = null
  const react = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      const rest = props ?? {}
      return {
        type,
        props: children.length === 0 ? rest : { ...rest, children: children.length === 1 ? children[0] : children },
        children,
      }
    },
    useCallback: (callback) => callback,
    useEffect(fn) { react.__effects.push(fn) },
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
  return {
    ...client.__panes,
    __render: react.__render,
    __drainEffects() { for (const effect of react.__effects.splice(0)) effect() },
  }
}

/** 收集满足谓词的节点。 */
function collectAll(tree, predicate, out = []) {
  if (tree === null || tree === undefined || typeof tree !== 'object') return out
  if (Array.isArray(tree)) { for (const child of tree) collectAll(child, predicate, out); return out }
  if (predicate(tree)) out.push(tree)
  for (const child of tree.children ?? []) collectAll(child, predicate, out)
  return out
}

const classOf = (node) => String(node?.props?.className ?? '')
const hasClass = (node, cls) => classOf(node).split(/\s+/).includes(cls)
const byClass = (tree, cls) => collectAll(tree, (node) => hasClass(node, cls))
const textOf = (node, out = []) => {
  if (node === null || node === undefined || typeof node === 'boolean') return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { for (const child of node) textOf(child, out); return out }
  for (const value of Object.values(node.props ?? {})) {
    if (typeof value === 'string' || typeof value === 'number') out.push(String(value))
  }
  for (const child of node.children ?? []) textOf(child, out)
  return out
}
/** 只取**子节点里的文字**，不含 props 值。
 *  textOf 会把 className/role/type 这类 props 也收进来（对「显示了什么」够用），
 *  但页签文案要逐字比对，混进 `button`/`tab` 就没法比。 */
const childText = (node, out = []) => {
  if (node === null || node === undefined || typeof node === 'boolean') return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { for (const child of node) childText(child, out); return out }
  for (const child of node.children ?? []) childText(child, out)
  return out
}

const server = (over = {}) => ({
  serverName: 'chrome-devtools', transport: 'stdio', enabled: true, status: 'connected',
  managed: true, scope: 'global', toolCount: 2, refs: 0, env: {}, headers: {}, ...over,
})
const tools = [{ name: 'a', description: '工具 A' }, { name: 'b', description: '工具 B' }]
const serverProps = (over = {}) => ({
  server: server(), tools, onToggle() {}, onReconnect() {}, onEdit() {}, onRemove() {},
  busy: false, onReveal() {}, revealed: {}, onCopy() {}, excluded: false, onToggleExclude() {}, ...over,
})

const skillRow = (over = {}) => ({
  name: 'zhanggui', description: '端到端统筹', source: 'user-agents', scope: 'global',
  root: '/home/u/.agents/skills', enabled: true, writable: true,
  modelInvocable: true, userInvocable: true, ...over,
})
const skillProps = (over = {}) => ({
  row: skillRow(), shadowedBy: null, body: { status: 'ok', text: '正文内容' },
  busy: false, onRetry() {}, onToggle() {}, onRemove() {}, ...over,
})

test('MCP 详情：三个页签的内容都渲染，只有当前页参与布局', () => {
  const { ServerDetail } = loadInternals()
  const tree = ServerDetail(serverProps())

  const panes = byClass(tree, 'dsh-mcp-d-body')[0].children.filter((node) => node && typeof node === 'object')
  assert.equal(panes.length, 3, '正文区应当有三个页签容器')
  const off = panes.filter((node) => hasClass(node, 'dsh-mcp-pane-off'))
  assert.equal(off.length, 2, '默认页之外的两页必须被关掉，否则正文里会出现空洞')
  assert.ok(hasClass(panes[0], 'dsh-mcp-card') && !hasClass(panes[0], 'dsh-mcp-pane-off'), '默认页是概览（连接信息）')

  const text = textOf(tree).join(' | ')
  // ToolRow 是组件、不会被展开，所以断言落在它所在卡片的标题上——那已足够证明
  // 「被关掉的那一页照样渲染了内容」。
  assert.match(text, /工具（2）/, '非当前页的内容也必须渲染——只渲染当前页会让「详情画出工具」这类断言失去意义')
  assert.match(text, /未检测到配置层冲突/, '诊断页为空时要有中性说明，而不是留一片空白')
})

test('MCP 详情：页签行给出名称与计数，且只有当前页高亮', () => {
  const { ServerDetail } = loadInternals()
  const tree = ServerDetail(serverProps({ tab: 'tools' }))
  const tabs = byClass(tree, 'dsh-mcp-tab')
  assert.equal(tabs.length, 3, '页签行应当有三个页签')
  assert.deepEqual(tabs.map((node) => childText(node).join('')), ['概览', '工具2', '诊断'], '计数要跟着真实数据走')
  assert.ok(!hasClass(tabs[0], 'sel') && hasClass(tabs[1], 'sel') && !hasClass(tabs[2], 'sel'), '选中态只能有一个')
  assert.equal(tabs[1].props['aria-selected'], true, '选中态不能只靠颜色表达')
})

test('MCP 详情：硬错误不进页签，换页也看得见', () => {
  const { ServerDetail } = loadInternals()
  const tree = ServerDetail(serverProps({ tab: 'tools', server: server({ lastError: 'ECONNREFUSED 127.0.0.1:5432' }) }))

  const logs = byClass(tree, 'dsh-mcp-log')
  assert.equal(logs.length, 1, '应当只有一条硬错误块')
  assert.match(textOf(logs[0]).join(''), /ECONNREFUSED/, '错误原文要照说')
  // 关键性质：它不在任何被关掉的页签里——否则「切到工具页就看不到失败原因」。
  const body = byClass(tree, 'dsh-mcp-d-body')[0]
  assert.ok(!collectAll(body, (node) => node === logs[0]).length, '硬错误必须留在页签之上，不能被收进正文区')
})

test('MCP 详情：宿主组件把页签点得动，换台 server 回到概览', () => {
  const internals = loadInternals()
  const { ServerDetailPane, ServerDetail } = internals
  // __render 只跑一层：拿到的还是 { type: ServerDetail, props } 这个组件节点，
  // 要再看它渲染出的元素，得再展开一层。
  const pane = (props) => internals.__render(ServerDetail, internals.__render(ServerDetailPane, props).props)
  const tabAt = (node, label) => byClass(node, 'dsh-mcp-tab').find((tab) => childText(tab).join('').startsWith(label))
  let tree = pane(serverProps())
  assert.ok(!hasClass(byClass(tree, 'dsh-mcp-card')[0], 'dsh-mcp-pane-off'), '初始落在概览')

  internals.__render(ServerDetailPane, serverProps()).props.onTab('tools')
  tree = pane(serverProps())
  assert.ok(hasClass(tabAt(tree, '工具'), 'sel'), '点了「工具」就该切过去')

  // 换一台 server：页签回到概览。⚠️ 假 React 不做 deps 比对，effect 要手动 drain 一次。
  const other = serverProps({ server: server({ serverName: 'firecrawl' }) })
  internals.__drainEffects()
  internals.__render(ServerDetailPane, other)
  internals.__drainEffects()
  tree = pane(other)
  assert.ok(hasClass(tabAt(tree, '概览'), 'sel'), '换条目后必须回到第一页')
})

test('技能详情：与 MCP 详情共用同一套头部原语，正文与根路径照样渲染', () => {
  const { SkillDetail } = loadInternals()
  const tree = SkillDetail(skillProps())
  for (const cls of ['dsh-mcp-detail', 'dsh-mcp-d-head', 'dsh-mcp-d-title', 'dsh-mcp-d-name', 'dsh-mcp-d-meta', 'dsh-mcp-d-actions', 'dsh-mcp-d-body'])
    assert.equal(byClass(tree, cls).length, 1, `技能详情必须复用 ${cls}，否则切换能力层时按钮会换位置`)

  const panes = byClass(tree, 'dsh-mcp-d-body')[0].children.filter((node) => node && typeof node === 'object')
  assert.equal(panes.filter((node) => hasClass(node, 'dsh-mcp-pane-off')).length, 2, '默认只开一页')
  const text = textOf(tree).join(' | ')
  assert.match(text, /\/home\/u\/\.agents\/skills/, '根路径要在概览页里渲染出来')
  assert.match(text, /正文内容/, '正文要在正文页里渲染出来——分页不能把它们藏掉')
})

test('技能详情：被遮蔽时诊断页有内容、计数为 1；正常时是中性说明', () => {
  const { SkillDetail } = loadInternals()
  const tabAt = (node, label) => byClass(node, 'dsh-mcp-tab').find((tab) => childText(tab).join('').startsWith(label))
  const tree = SkillDetail(skillProps({ shadowedBy: skillRow({ source: 'project-agents', scope: 'project' }) }))
  assert.equal(childText(tabAt(tree, '诊断')).join(''), '诊断1', '有遮蔽时诊断页要带计数，否则没人会去点它')
  assert.match(textOf(tree).join(' | '), /同名遮蔽/)

  const clean = SkillDetail(skillProps())
  assert.equal(childText(tabAt(clean, '诊断')).join(''), '诊断')
  // 不能断言「文本里没有『同名遮蔽』」——中性说明本身写的就是「未检测到跨作用域同名遮蔽」。
  // 要断言的是那个告警框没有渲染出来。
  assert.equal(byClass(clean, 'dsh-skills-risk').length, 0, '没遮蔽时不该摆一个空的告警框')
  assert.equal(byClass(clean, 'dsh-mcp-d-note').length, 1, '没遮蔽时给一句中性说明')
})

test('技能详情：只读技能的两个动作都禁用，并给出原因', () => {
  const { SkillDetail } = loadInternals()
  const tree = SkillDetail(skillProps({ row: skillRow({ writable: false }) }))
  const actions = byClass(tree, 'dsh-mcp-d-actions')[0]
  assert.match(textOf(tree).join(' | '), /内置只读/, '只读要在头部标出来')
  for (const button of collectAll(actions, (node) => node.type === 'button' || node.type?.name === 'Btn'))
    assert.equal(button.props.disabled, true, '内置技能只读：停用 / 删除都必须禁用')
})

test('技能详情：宿主组件把页签点得动，换一行回到概览', () => {
  const internals = loadInternals()
  const { SkillDetailPane, SkillDetail } = internals
  const pane = (props) => internals.__render(SkillDetail, internals.__render(SkillDetailPane, props).props)
  const tabAt = (node, label) => byClass(node, 'dsh-mcp-tab').find((tab) => childText(tab).join('').startsWith(label))
  assert.ok(!hasClass(byClass(pane(skillProps()), 'dsh-mcp-card')[0], 'dsh-mcp-pane-off'), '初始落在概览')

  internals.__render(SkillDetailPane, skillProps()).props.onTab('text')
  assert.ok(hasClass(tabAt(pane(skillProps()), '技能正文'), 'sel'), '点了「技能正文」就该切过去')

  const other = skillProps({ row: skillRow({ name: 'decision-notes' }) })
  internals.__drainEffects()
  internals.__render(SkillDetailPane, other)
  internals.__drainEffects()
  assert.ok(hasClass(tabAt(pane(other), '概览'), 'sel'), '换一行后必须回到第一页')
})

// ── 「全部延迟」按钮的位置 ────────────────────────────────────────────
//
// 用户原话：「功能的按钮在最下面还那么小，我都没注意到，你这个就在上面不好吗？」
// 曾经它在 ListFooter（列表底栏），服务器一多就滚出视野——功能存在但不可发现。
// 现在它在 ServerList 的过滤器行（列表第一屏）。这条用**真实渲染**断言位置，
// 不靠源码正则：正则抓不住"prop 还在但渲染处被挪回底栏"这种退化。

/** 取徽标节点。Badge 是函数组件、className 由它内部生成，测试树上看到的是
 *  `{ type: Badge, props: { cls } }`——所以按 props.cls 匹配，不是 props.className。 */
const badges = (tree, cls) => collectAll(tree, (node) => String(node?.props?.cls ?? '') === cls)

test('「全部延迟」在列表第一屏的过滤器行里，不在底栏', () => {
  const { ServerList } = loadInternals()
  const props = {
    servers: [server({ serverName: 'serena', toolCount: 28, defer: true })],
    total: 1,
    selected: 'serena',
    query: '',
    onQuery() {},
    onSelect() {},
    onToggle() {},
    busy: false,
    transportFilter: 'all',
    statusFilter: 'all',
    onTransportFilter() {},
    onStatusFilter() {},
    footer: null,
    toolbarAction: { label: '取消全部延迟', title: '切回全量常驻', disabled: false, onClick() {} },
  }
  const tree = ServerList(props)
  const filters = byClass(tree, 'dsh-mcp-filters')[0]
  assert.ok(filters, '过滤器行必须存在')
  // 按钮就在过滤器行里（它的直接子节点之一），而不是列表之后的 footer。
  const inFilters = collectAll(filters, (node) => hasClass(node, 'dsh-mcp-defer-all'))
  assert.equal(inFilters.length, 1, '「全部延迟」按钮必须在过滤器行里（第一屏可见）')
  assert.equal(childText(inFilters[0]).join(''), '取消全部延迟')

  // 同一个按钮在整棵树里只出现一次：底栏不再放第二份。
  assert.equal(byClass(tree, 'dsh-mcp-defer-all').length, 1, '只能有一个入口，否则用户会以为有两个功能')
  // 闪电图标：按需加载的视觉标识。
  assert.equal(inFilters[0].children.length, 2, '图标 + 文案')
})

test('「全部延迟」在没有可改服务器时禁用', () => {
  const { ServerList } = loadInternals()
  const tree = ServerList({
    servers: [],
    total: 0,
    selected: '',
    query: '',
    onQuery() {},
    onSelect() {},
    onToggle() {},
    busy: false,
    transportFilter: 'all',
    statusFilter: 'all',
    onTransportFilter() {},
    onStatusFilter() {},
    footer: null,
    toolbarAction: { label: '全部延迟', title: '无可改服务器', disabled: true, onClick() {} },
  })
  const button = byClass(tree, 'dsh-mcp-defer-all')[0]
  assert.ok(button, '按钮仍要渲染（禁用态），否则用户不知道有这个功能')
  assert.equal(button.props.disabled, true, '没有可改服务器时必须禁用')
})

// ── F3 残留①：项目作用域条目少时，控件行整行不渲染，「唯一入口」跟着消失 ──
//
// 项目作用域的 ServerList 是 embedded:true，而 `showControls = !embedded || count > 6`
// 会在条目 ≤6 时把**整行**（含过滤器行里的「全部延迟」按钮）藏起来。项目作用域恰恰是
// 延迟开关的第二个写入口（.dsh/mcp.json），所以"唯一入口"在项目小列表下不存在。
// 修法是把门分成两道：控件本身照旧按数量收，动作行只要有 toolbarAction 就渲染。

test('项目作用域条目少时，「全部延迟」按钮照样在过滤器行里', () => {
  const { ServerList } = loadInternals()
  const toolbarAction = { label: '全部延迟', title: '切到延迟加载', disabled: false, onClick() {} }
  const tree = ServerList({
    servers: [server({ serverName: 'serena', toolCount: 28 }), server({ serverName: 'exa', transport: 'http' })],
    total: 2,
    selected: 'serena',
    query: '',
    onQuery() {},
    onSelect() {},
    onToggle() {},
    busy: false,
    transportFilter: 'all',
    statusFilter: 'all',
    onTransportFilter() {},
    onStatusFilter() {},
    embedded: true,
    workspace: true,
    footer: null,
    toolbarAction,
  })
  const button = byClass(tree, 'dsh-mcp-defer-all')[0]
  assert.ok(button, 'embedded + 条目 ≤6 时按钮必须照样渲染（否则项目作用域没有一键入口）')
  const filters = byClass(tree, 'dsh-mcp-filters')[0]
  assert.ok(filters, '过滤器行必须存在')
  assert.equal(collectAll(filters, (node) => hasClass(node, 'dsh-mcp-defer-all')).length, 1, '按钮仍在过滤器行里')
  // 控件照旧收起：两个过滤下拉不渲染（这正是把高度让给列表的那一半）。
  assert.equal(collectAll(filters, (node) => node.type === 'select' || node.props?.['aria-label'] === '按传输过滤' || node.props?.['aria-label'] === '按状态过滤').length, 0, '条目少时两个过滤下拉仍要收起')
  // 搜索框同理。
  assert.equal(byClass(tree, 'dsh-mcp-search').length, 0, '条目少时搜索框仍要收起')
})

test('「全部延迟」按钮只渲染一次，底栏不再留第二个入口', () => {
  const { ServerList } = loadInternals()
  const tree = ServerList({
    servers: [server({ serverName: 'serena', toolCount: 28 })],
    total: 1,
    selected: 'serena',
    query: '',
    onQuery() {},
    onSelect() {},
    onToggle() {},
    busy: false,
    transportFilter: 'all',
    statusFilter: 'all',
    onTransportFilter() {},
    onStatusFilter() {},
    embedded: true,
    workspace: true,
    footer: null,
    toolbarAction: { label: '全部延迟', title: '切到延迟加载', disabled: false, onClick() {} },
  })
  assert.equal(byClass(tree, 'dsh-mcp-defer-all').length, 1, '只能有一个入口')
  // ListFooter 的 action 槽位已删（死代码）：整棵树上不得再有底栏动作按钮。
  assert.equal(byClass(tree, 'dsh-mcp-foot-action').length, 0, 'ListFooter 不得再承载这个动作')
})

// ── F3 残留②：计数口径 ──
//
// Host 的 setDeferAll 遍历 `state.byName`（patch 里**全部** managed 条目），一次全改。
// 客户端原来按 `filtered`（筛选后看得见的那批）算 total/title，于是一次交互出现两个数：
// 按钮 title 写「所有 MCP（N 个）」，完成后 toast 写「已把 M 个服务器…」。
// 统一到同一个作用面：当前作用域的全量行。

test('一键延迟的计数覆盖当前作用域全部可改行，与 Host 的作用面一致', () => {
  const { deferAllState } = loadInternals()
  const rows = [
    server({ serverName: 'a', defer: true }),
    server({ serverName: 'b', defer: true }),
    server({ serverName: 'c', defer: false }),
    server({ serverName: 'external', managed: false, defer: true }),
    server({ serverName: 'ws', scope: 'workspace', defer: true }),
  ]
  // 全局作用域：只数本 profile 能改的全局行（external 与项目行都不算）。
  // ⚠️ 不能 deepStrictEqual：deferAllState 是 vm 里跑出来的，对象原型不是同一个 Object.prototype。
  const global = deferAllState(rows)
  assert.equal(global.total, 3, '全局作用域只数本 profile 能改的行')
  assert.equal(global.deferred, 2)
  assert.equal(global.all, false)
  // 项目作用域打开 includeWorkspace：项目行进作用面，external 仍不算。
  const project = deferAllState(rows, { includeWorkspace: true })
  assert.equal(project.total, 4, '项目作用域把项目行算进来')
  assert.equal(project.deferred, 3)
  // 全延迟时 all 为真（按钮翻面）。
  assert.equal(deferAllState(rows.filter((row) => row.defer === true && row.managed !== false && row.scope !== 'workspace')).all, true)
})

test('一键延迟的计数取当前作用域全量行，不是筛选后的行', () => {
  // 残留②的**接线**那一半：deferAllState 本身不知道拿到的是哪份列表，所以"用全量"这个
  // 决定只能在这里守。Host 的 setDeferAll 改的是 patch/项目配置里的全部 managed 条目，
  // 客户端按 filtered 算就会在同一次交互里给出两个数（title 的 N vs toast 的 M）。
  assert.match(clientSource, /deferAllState\(servers,/, '计数必须取当前作用域的全量行')
  assert.doesNotMatch(clientSource, /deferAllState\(filtered,/, '不得再按筛选后的行计数')
})

test('延迟开关：行内两种状态都可点，且只标状态、不带 token 估算', () => {
  const { ServerList } = loadInternals()
  const rowProps = (defer) => ({
    servers: [server({ serverName: 'serena', toolCount: 28, defer })],
    total: 1,
    selected: 'serena',
    query: '',
    onQuery() {},
    onSelect() {},
    onToggle() {},
    onToggleDefer() {},
    busy: false,
    transportFilter: 'all',
    statusFilter: 'all',
    onTransportFilter() {},
    onStatusFilter() {},
    footer: null,
    toolbarAction: null,
  })
  // 开着的行：芯片在、状态是"开"。
  const on = collectAll(ServerList(rowProps(true)), (node) => node?.type?.name === 'DeferChip')[0]
  assert.ok(on, '延迟行要有芯片')
  assert.equal(on.props.on, true)
  assert.equal(on.props.interactive, true, '本插件管理的条目必须可点（不然又得进编辑框）')
  // ⚠️ 没开延迟的行**也要有芯片**——这正是这次改动的目的：用户能从列表上直接开单台，
  // 而不用先去「编辑」里找那个藏起来的复选框。以前这里是"开着才出现的徽标"。
  const off = collectAll(ServerList(rowProps(false)), (node) => node?.type?.name === 'DeferChip')[0]
  assert.ok(off, '未延迟的行同样要有芯片（可点开）')
  assert.equal(off.props.on, false)
})

test('延迟芯片：开=「延迟」、关=「全量」，状态走 aria-pressed，且长得像可点的药丸', () => {
  // 组件在假 React 里不会自动展开，所以直接调它看渲染结果（与 EyeToggle 那组同一手法）。
  const { DeferChip } = loadInternals()
  const on = DeferChip({ on: true, interactive: true, onClick() {} })
  assert.equal(on.type, 'button')
  assert.equal(on.props['aria-pressed'], true)
  // 子树里是「闪电图标 + 文案」：图标标明"这是延迟开关"，文案说明当前状态。
  assert.deepEqual(childText(on), ['延迟'])
  // 可点性靠**复用 .dsh-mcp-chip 原语**（市场分类就是它，用户已学会"药丸 = 可点"），
  // 不是状态徽标 .dsh-mcp-badge；`.sel` 是选中态（accent 底 + accent 边框）。
  assert.match(on.props.className, /\bdsh-mcp-chip\b/)
  assert.match(on.props.className, /\bsel\b/)
  assert.doesNotMatch(on.props.className, /dsh-mcp-badge/)
  // 状态标识只靠 label + aria-pressed + `.sel`：**不给 token 估算**。我们不知道用户装了
  // 什么 MCP，schema 大小差一个量级，给了数用户就拿它做决定（主动误导）。
  assert.doesNotMatch(JSON.stringify(on.props), /token|%|字符/i)

  const off = DeferChip({ on: false, interactive: true, onClick() {} })
  assert.equal(off.props['aria-pressed'], false)
  assert.deepEqual(childText(off), ['全量'])
  assert.match(off.props.className, /\bdsh-mcp-chip\b/)
  assert.doesNotMatch(off.props.className, /\bsel\b/)

  // 非本插件管理的条目（项目视图里的全局条目、外部 bundle 条目）：只展示，不可点。
  const readonly = DeferChip({ on: true, interactive: false, onClick() {} })
  assert.equal(readonly.type, 'span', '只读时必须渲染成 span，不能是可点按钮')
  assert.match(readonly.props.className, /\bro\b/)
})


test('MCP 详情：同名条目的另一条被点名，本行仍然可编辑', () => {
  const { ServerDetail } = loadInternals()
  const tree = ServerDetail(serverProps({
    server: server({ conflict: true, managed: true, duplicates: [{ id: 'mcp-github-external', phase: 'failed' }] }),
  }))
  const text = textOf(tree).join(' | ')
  // 「还有几条同名」这一行必须指名道姓：只写"冲突"时，用户既不知道另一条是谁，
  // 也不知道该去哪个配置层改它。
  assert.match(text, /mcp-github-external/, '另一条同名条目必须被点名')
  assert.match(text, /另有 1 条同名条目/, '配置来源要说清同名条目的数量')
  // 身份按 id：本 profile 拥有其中一条 → 编辑/停用/移除都仍然可用（旧行为是整块只读）。
  const edit = collectAll(tree, (node) => node?.props?.icon === 'edit')[0]
  assert.notEqual(edit, undefined, '编辑按钮应当存在')
  assert.ok(!edit.props.disabled, '同名条目在别层存在，不构成"自己这条不可编辑"的理由')
  // 反向下限：不归本 profile 的条目（managed=false）必须仍然是禁用的，别把这条一起放开。
  const foreign = ServerDetail(serverProps({ server: server({ managed: false, conflict: true }) }))
  const foreignEdit = collectAll(foreign, (node) => node?.props?.icon === 'edit')[0]
  assert.equal(foreignEdit.props.disabled, true, '别层的条目仍然只读')
})
test('MCP 详情：工具页签给出“在工具页管理”入口，交给上层切页并定位这台服务器', () => {
  const internals = loadInternals()
  const opened = []
  const tree = internals.ServerDetail(serverProps({
    tab: 'tools',
    onOpenToolLoading: (value) => opened.push(value.serverName),
  }))
  const entry = collectAll(tree, (node) => node?.props?.children === '在工具页管理')[0]
  assert.ok(entry, '工具页签必须有去工具页的入口（逐工具覆盖只在那里改）')
  entry.props.onClick()
  assert.deepEqual(opened, ['chrome-devtools'], '入口要把当前这台交给上层，而不是只切页')
  // 页签里不再重复加载方式开关：它的写入口只有 MCP 芯片（组级）与工具页（逐工具）。
  assert.equal(collectAll(tree, (node) => node?.props?.className === 'dsh-mcp-tool-pick').length, 0,
    '详情页不得再出现第二个加载方式控件')
})

test('B4/A5：宿主管辖行不标 stdio，同名/残留/宿主读取失败在列表上可见', () => {
  const { ServerList } = loadInternals()
  const owned = {
    serverName: 'shadow', origin: 'owned', managed: true, readOnly: false, enabled: true,
    transport: 'http', status: 'connected', phase: 'connected', toolCount: 2,
    hostShadowed: true, scope: 'global',
  }
  const unknownTransport = {
    ...owned, serverName: 'mystery', hostShadowed: false, transport: '?',
  }
  const hostRow = {
    serverName: 'hostone', origin: 'host', readOnly: true, managed: false, enabled: true,
    transport: '?', status: 'connected', phase: 'connected', toolCount: 1,
    configured: true, hostShadowed: false, scope: 'global',
  }
  const removedRow = {
    ...hostRow, serverName: 'gone', configured: false, status: 'failed', phase: 'failed',
    lastErrorCode: 'HOST_CLEANUP_FAILED', lastError: null,
  }
  const host = { available: false, absent: false, error: { code: 'HOST_MCP_LIST_FAILED', detail: 'boom' } }
  const tree = ServerList({
    servers: [owned, unknownTransport, hostRow, removedRow], total: 4, selected: '', query: '',
    onQuery() {}, onSelect() {}, onToggle() {}, onToggleDefer() {}, busy: false,
    transportFilter: 'all', statusFilter: 'all', onTransportFilter() {}, onStatusFilter() {},
    host,
  })
  const items = byClass(tree, 'dsh-mcp-item')
  assert.equal(items.length, 4)
  const rowText = (index) => childText(items[index]).join('')
  assert.match(rowText(0), /HTTP/, '自有 http 行照常标 HTTP')
  assert.match(rowText(0), /同名宿主管辖/, '自有行与宿主同名时必须标出警告徽标')
  assert.doesNotMatch(rowText(0), /stdio/)
  assert.doesNotMatch(rowText(1), /stdio/, 'transport:"?" 不得被错标为 stdio')
  assert.doesNotMatch(rowText(2), /stdio/, '宿主管辖行不得被错标为 stdio')
  assert.match(rowText(2), /宿主管辖/)
  assert.match(rowText(3), /已移除但释放失败/, 'configured:false 的宿主残留行要显式标示')
  // host.error 诊断条：按 code 词典渲染 + 原始 detail。
  const bar = collectAll(tree, (node) => node?.props?.className === 'dsh-mcp-log warn' && node?.props?.role === 'status')[0]
  assert.ok(bar, 'host.error 非空时必须渲染诊断条')
  const barText = childText(bar).join('')
  assert.match(barText, /读取宿主管辖的 MCP 清单失败/)
  assert.match(barText, /boom/)
})

test('B4/A5：详情页不把宿主管辖标成 stdio；code 词条、残留状态与同名说明都要渲染', () => {
  const { ServerDetail } = loadInternals()
  const host = server({
    serverName: 'hostone', origin: 'host', readOnly: true, managed: false, enabled: true,
    transport: '?', configKnown: false, status: 'failed', toolCount: 1,
    toolListUnavailable: true, toolListReasonCode: 'HOST_MCP_TOOL_LIST_UNAVAILABLE',
    lastErrorCode: 'HOST_RECONNECT_GAVE_UP', lastError: 'ECONNREFUSED 127.0.0.1:5432',
    configured: false, hostShadowed: false,
  })
  const tree = ServerDetail(serverProps({ server: host, tools: [], tab: 'overview' }))
  const text = textOf(tree).join(' | ')
  assert.doesNotMatch(text, /stdio/, '宿主管辖详情不得把传输显示为 stdio')
  assert.match(text, /宿主侧配置（本面板不可见）/)
  assert.match(text, /已移除但释放失败/)
  assert.match(text, /此服务器已从宿主配置中移除/)
  assert.match(text, /MCP 重连次数用尽，连接已放弃/, 'lastErrorCode 必须经词典渲染')
  assert.match(text, /ECONNREFUSED 127\.0\.0\.1:5432/, '宿主原始 lastError 原文仍要显示')
  assert.match(text, /该服务器由宿主的 MCP 管理器管辖，本面板只读，不读取它的工具定义/, 'toolListReasonCode 必须经词典渲染')

  // 自有行与宿主同名：详情要说明"这一行仍可编辑，宿主那条去宿主侧改"。
  const shadowed = ServerDetail(serverProps({ server: server({ hostShadowed: true }) }))
  const shadowedText = textOf(shadowed).join(' | ')
  assert.match(shadowedText, /同名宿主管辖/)
  assert.match(shadowedText, /另有一个同名的宿主管辖 MCP 服务器/)

  // 旧字段回落只用于兼容旧宿主；新契约以 code 为准。
  const legacy = ServerDetail(serverProps({
    tools: [],
    server: server({ origin: 'host', configKnown: false, toolListUnavailable: true, toolListReason: 'legacy reason' }),
  }))
  assert.match(textOf(legacy).join(' | '), /legacy reason/)
})

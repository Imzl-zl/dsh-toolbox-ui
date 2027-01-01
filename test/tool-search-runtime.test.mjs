import { test } from 'node:test'
import { capabilityCues } from '../lib/tool-discovery-cues.js'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
// 宿主 SDK 渲染器是本文件的 oracle。它按测试腿住在不同包里（0.3 = registry-ptc，
// 0.2.2 = executor-ptc），静态 import 会让另一条腿在加载期 ERR_MODULE_NOT_FOUND。
import { rendererModule, renderToolsSdk } from '../test-support/host-renderer.mjs'
import { TOOLS_SHAPE, ptcRendererModules } from '../lib/host-generation.js'
import { resolveToolLoadingPolicy } from '../lib/tool-loading-policy.js'
import { PROMPT_SHADOW_SAMPLE } from '../lib/prompt-shadow.js'
import {
  DEFAULTS,
  allocateCatalogNames,
  buildToolSearchView,
  catalogSectionText,
  definitionIdentity,
  deferredTools,
  deferredUnavailableMessage,
  filterCatalog,
  filterManagedTools,
  groupCatalogByOwner,
  guardDecision,
  installToolSearchRuntime,
  instructionFingerprint,
  instructionReader,
  maskGuidanceSection,
  partitionSchemas,
  resolveRuntimeConfig,
  retentionChanges,
  uniqueOwner,
  viewRevision,
} from '../lib/tool-search-runtime.js'

// 夹具的宿主 loader：插件的 SDK 渲染器经 `ctx.loader.import(候选包名)` 解析，真宿主恒有它。
// 夹具的读面是 0.3 形状（`getAll`），所以它**必须**按 registry 那个候选去问；这里对名字做断言，
// 然后返回**这一腿真实安装的** PTC 渲染器模块——渲染规则必须取宿主那一份，不是本包另搓一份。
// 0.2.2 腿上名字与实际包错位是合成宿主的已知偏差：名字来自读面形状，模块来自这一腿的安装面。
const FIXTURE_RENDERER_MODULE = ptcRendererModules(TOOLS_SHAPE.REGISTRY)[0]
assert.equal(typeof renderToolsSdk, 'function', '宿主 PTC 渲染器必须导出 renderToolsSdk（本文件的 oracle）')

// ── 纯决策函数 ──

const runtimeSource = await readFile(new URL('../lib/tool-search-runtime.js', import.meta.url), 'utf8')

test('uniqueOwner: 唯一前缀才算归属', () => {
  assert.equal(uniqueOwner('mcp__jshook__browser_launch', new Set(['jshook', 'firecrawl'])), 'jshook')
  assert.equal(uniqueOwner('Read', new Set(['jshook'])), null)
  // serverName 含 __ 时的歧义：mcp__a__b__x 同时像 a 与 a__b 的工具——不断言归属（稳定侧）。
  assert.equal(uniqueOwner('mcp__a__b__x', new Set(['a', 'a__b'])), null)
})

test('partitionSchemas: 只管理列入 defer 的服务器，搜索工具自身永稳定', () => {
  const sets = { toolName: 'tool_search', serverNames: new Set(['jshook', 'firecrawl']), deferServers: new Set(['jshook']) }
  const { managed, stable, ownerOf } = partitionSchemas([
    { name: 'mcp__jshook__browser_launch', description: 'launch', parameters: null },
    { name: 'mcp__firecrawl__scrape', description: 'scrape', parameters: null },
    { name: 'tool_search', description: 'search', parameters: null },
    { name: 'Read', description: 'read', parameters: null },
    { name: 'mcp__a__b__x', description: 'ambiguous', parameters: null },
  ], sets)
  assert.deepEqual([...managed.keys()], ['mcp__jshook__browser_launch'])
  assert.ok(stable.has('mcp__firecrawl__scrape'))
  assert.ok(stable.has('tool_search'))
  assert.ok(stable.has('Read'))
  assert.ok(stable.has('mcp__a__b__x'), '归属歧义的工具落稳定侧，不延迟')
  // ownerOf 让 per-server 计数不必再跑一遍 uniqueOwner。
  assert.equal(ownerOf.get('mcp__jshook__browser_launch'), 'jshook')
  assert.equal(ownerOf.get('Read'), undefined)
})

test('per-server 门槛不存在：3 工具服务器也启用（旧 applyServerFloor 已删）', () => {
  // 这条替换掉原来的 `applyServerFloor` 用例（F11 那条 `>` 变异用例一并作废）。
  // 官方没有 per-server 工具数门槛（F8），而那道门槛制造了"勾了没生效"的断层——
  // 所以判据只剩一个：**这台服务器被列入 defer 了吗**。
  const schemas = Array.from({ length: 3 }, (_, i) => ({ name: `mcp__tiny__t${i}`, description: 'd', parameters: null }))
  const view = buildToolSearchView(schemas, resolveRuntimeConfig({ deferServers: ['tiny'], serverNames: ['tiny'] }))
  assert.equal(view.managed.size, 3, '3 个工具也必须启用')
  assert.equal(runtimeSource.includes('applyServerFloor'), false, '门槛函数必须彻底消失（留着会被当"还在生效"）')
})

test('filterManagedTools: 只摘被管理未发现的，外来工具原样保留', () => {
  const tools = [
    { name: 'Read' },
    { name: 'mcp__a__x' },
    { name: 'mcp__a__y' },
    { name: 'mcp__other__z' },
    { name: 'tool_search' },
  ]
  const managed = new Set(['mcp__a__x', 'mcp__a__y'])
  const discovered = new Set(['mcp__a__x'])
  assert.deepEqual(filterManagedTools(tools, managed, discovered).map((tool) => tool.name), ['Read', 'mcp__a__x', 'mcp__other__z', 'tool_search'])
  // 未知来源的工具（不在注册表视图里）绝不被误删——这是黑名单而非白名单的原因。
  assert.deepEqual(filterManagedTools([{ name: 'plugin_x__custom' }], managed, discovered).map((tool) => tool.name), ['plugin_x__custom'])
})

test('guardDecision: 只管未发现的被管理工具', () => {
  const config = resolveRuntimeConfig({ deferServers: ['a'], serverNames: ['a'] })
  const state = { managed: new Set(['mcp__a__x']), discovered: new Set() }
  assert.equal(guardDecision('mcp__a__x', state, config).includes('is deferred'), true)
  assert.equal(guardDecision('mcp__a__x', { managed: state.managed, discovered: new Set(['mcp__a__x']) }, config), undefined)
  assert.equal(guardDecision('Read', state, config), undefined)
  assert.equal(guardDecision('tool_search', state, config), undefined)
  const off = resolveRuntimeConfig({ requireDiscovery: false, deferServers: ['a'], serverNames: ['a'] })
  assert.equal(guardDecision('mcp__a__x', state, off), undefined)
})

test('clampDiscovered: 迁到 tool-search-state（LRU）——淘汰不再按插入序', () => {
  // 旧实现在这里：`Set` 的迭代序当插入序，无条件淘汰。第十轮换成 `Map<name, tick>` +
  // 「最多踢一半」，公式与收敛表在 test/tool-search-state.test.mjs 里逐行钉住。
  // 这条只留一句提示：**别再往 runtime 里加一份淘汰实现**（第二真相源）。
  assert.equal(runtimeSource.includes('clampDiscovered'), false, 'runtime 不得再有自己的淘汰实现')
})

test('viewRevision: 内容不变 revision 不变，内容或配置变则变', () => {
  const config = resolveRuntimeConfig({ deferServers: ['jshook'], serverNames: ['jshook'] })
  const schemas = [{ name: 'mcp__jshook__a', description: 'a', parameters: { type: 'object' } }]
  const again = [{ name: 'mcp__jshook__a', description: 'a', parameters: { type: 'object' } }]
  const edited = [{ name: 'mcp__jshook__a', description: 'a2', parameters: { type: 'object' } }]
  assert.equal(viewRevision(schemas, config), viewRevision(again, config), '等价输入必须同 revision')
  assert.notEqual(viewRevision(schemas, config), viewRevision(edited, config), '描述变了必须换 revision')
  const otherConfig = resolveRuntimeConfig({ deferServers: ['jshook', 'firecrawl'], serverNames: ['jshook', 'firecrawl'] })
  assert.notEqual(viewRevision(schemas, config), viewRevision(schemas, otherConfig), 'defer 集变了必须换 revision')
  // serverNames 是**活输入**：项目 MCP 连接晚连时会多出名字，归属判定（uniqueOwner）随之改变，
  // 所以它必须进 revision。defer 集把 serverNames 一起改了会掩盖这一点，单独变一次才测得准。
  const moreServers = resolveRuntimeConfig({ deferServers: ['jshook'], serverNames: ['jshook', 'firecrawl'] })
  assert.notEqual(viewRevision(schemas, config), viewRevision(schemas, moreServers), 'serverNames 变了必须换 revision')
})

test('viewRevision: 同一代次复用内容指纹，代次前进后才重读工具内容', () => {
  // 组装期**每个请求**都会算一次 revision，而内容指纹是其中唯一贵的一项（735 工具 ~13.5ms），
  // 它保护的目录文本才 ~11ms。所以内容指纹按代次复用；反向要求同样重要：代次前进之后必须
  // 重读，否则内容变了还延用旧 revision——那是静默失配。
  // 用 Proxy 观察"有没有真的序列化工具内容"，不靠计时（计时在 CI 上只会变成 flaky）。
  let generation = 1
  const config = resolveRuntimeConfig({
    deferServers: ['jshook'], serverNames: ['jshook'],
    toolsGeneration: () => generation,
  })
  const touches = { count: 0 }
  const parameters = new Proxy({ type: 'object', properties: { q: { type: 'string' } } }, {
    get(target, key, receiver) { touches.count += 1; return Reflect.get(target, key, receiver) },
    ownKeys(target) { touches.count += 1; return Reflect.ownKeys(target) },
    getOwnPropertyDescriptor(target, key) { touches.count += 1; return Reflect.getOwnPropertyDescriptor(target, key) },
  })
  const schemas = [{ name: 'mcp__jshook__a', description: 'a', parameters }]
  const agent = {}

  const first = viewRevision(schemas, config, agent)
  assert.ok(touches.count > 0, '第一次必须真的序列化工具内容')
  touches.count = 0
  assert.equal(viewRevision(schemas, config, agent), first, '同一代次必须得到同一个 revision')
  assert.equal(touches.count, 0, '同一代次内不得再碰工具内容（内容指纹必须命中缓存）')

  generation += 1
  touches.count = 0
  viewRevision(schemas, config, agent)
  assert.ok(touches.count > 0, '代次前进后必须重读（否则内容变了仍返回旧 revision）')

  // 名字集合是另一半：准入 toolSet 逐回合变、且不派发 tools/change，代次盖不住它。
  touches.count = 0
  const renamed = [...schemas, { name: 'mcp__jshook__b', description: 'b', parameters: { type: 'object' } }]
  assert.notEqual(viewRevision(renamed, config, agent), first, '名字集合变了 revision 必须变')
  assert.ok(touches.count > 0, '名字集合变了必须重算内容指纹')
})

test('buildToolSearchView: 纯函数；per-server 与聚合门槛都不存在（3 工具服务器也启用）', () => {
  // B1/C3：两道门槛整个删掉了。视图里的 `managed` 就是"列入 defer 的服务器全部工具"，
  // 不再有"低于阈值时清空"这一步——用户勾了就生效。
  const many = Array.from({ length: 16 }, (_, i) => ({ name: `mcp__jshook__t${i}`, description: 'd', parameters: null }))
  const config = resolveRuntimeConfig({ deferServers: ['jshook'], serverNames: ['jshook'] })
  const view = buildToolSearchView(many, config)
  assert.equal(view.managed.size, 16)
  assert.deepEqual([...view.managedByServer.keys()], ['jshook'], '受管工具按服务器归组（目录分组与说明摘要都用它）')

  // 小服务器也照常启用：这是去门槛的核心可观测点（原来 ≤10 工具整台不延迟）。
  const tiny = Array.from({ length: 3 }, (_, i) => ({ name: `mcp__tiny__t${i}`, description: 'd', parameters: null }))
  const tinyView = buildToolSearchView(tiny, resolveRuntimeConfig({ deferServers: ['tiny'], serverNames: ['tiny'] }))
  assert.equal(tinyView.managed.size, 3, '3 工具服务器也必须启用（旧行为是 ≤10 整台不参与）')

  // 混合：大服务器与小服务器都启用。
  const mixed = [
    ...many,
    ...Array.from({ length: 8 }, (_, i) => ({ name: `mcp__tiny__t${i}`, description: 'd', parameters: null })),
  ]
  const mixedView = buildToolSearchView(mixed, resolveRuntimeConfig({ deferServers: ['jshook', 'tiny'], serverNames: ['jshook', 'tiny'] }))
  assert.equal(mixedView.managed.size, 24, '两台服务器的工具都受管')

  // 不以 defer 的服务器照旧不受管（那是本机制唯一的"不介入"判据）。
  const off = buildToolSearchView(many, resolveRuntimeConfig({ deferServers: [], serverNames: ['jshook'] }))
  assert.equal(off.managed.size, 0)
})

test('deferredTools: D = managed − discovered，未被发现的才算"还有活要干"', () => {
  const managed = new Map(['a', 'b', 'c'].map((name) => [name, { name }]))
  assert.deepEqual([...deferredTools(managed, new Set())], ['a', 'b', 'c'])
  assert.deepEqual([...deferredTools(managed, new Set(['b']))], ['a', 'c'])
  assert.deepEqual([...deferredTools(managed, new Set(['a', 'b', 'c']))], [], '全部发现后 D = ∅')
  // 发现集是 LRU Map（不是 Set）时同样能吃——两处共用同一个定义。
  assert.deepEqual([...deferredTools(managed, new Map([['a', 1]]))], ['b', 'c'])
})

test('catalogSectionText: 目录按全量受管集输出（含已发现工具），不再按 deferred 过滤', () => {
  const schemas = Array.from({ length: 16 }, (_, i) => ({ name: `mcp__jshook__t${i}`, description: `tool ${i}`, parameters: null }))
  const view = buildToolSearchView(schemas, resolveRuntimeConfig({ deferServers: ['jshook'], serverNames: ['jshook'] }))
  const discovered = new Set(['mcp__jshook__t0', 'mcp__jshook__t5'])
  const deferred = deferredTools(view.managed, discovered)
  const text = catalogSectionText(view.catalog, resolveRuntimeConfig()).text
  assert.ok(text.includes('mcp__jshook__t0'), '已发现的工具仍留在稳定目录里')
  assert.ok(text.includes('mcp__jshook__t5'))
  assert.ok(text.includes('mcp__jshook__t1'), '未发现的必须还在目录里')
  assert.ok(text.includes('mcp__jshook__t15'))
  // 兼容纯过滤 helper 保持原语义；呈现路径不再使用它。
  const filtered = filterCatalog(view.catalog, deferred)
  assert.equal(filtered.has('mcp__jshook__t0'), false)
  assert.equal(filtered.size, 14)
})

test('catalogSectionText: 只列工具名、按 code-unit 名序、字符预算带"另有 N 个"', () => {
  const catalog = new Map(
    ['b', 'a', 'C', 'd', 'e'].map((k) => [`mcp__${k}__x`, { name: `mcp__${k}__x`, description: 'a very long description here' }]),
  )
  const full = catalogSectionText(catalog, resolveRuntimeConfig({ maxCatalogChars: 100000 }))
  const fullLines = full.text.split('\n').filter((line) => line.startsWith('- '))
  // 目录行**只有名字**（不带用途），按完整名字的 code-unit 序（大写 C 在小写之前）。
  assert.deepEqual(fullLines, ['- mcp__C__x', '- mcp__a__x', '- mcp__b__x', '- mcp__d__x', '- mcp__e__x'])
  assert.equal(full.truncated, 0)

  // 预算是**名字行**的额度，所以按名字行的成本收紧（按整段文本收会收不到位）。
  const nameChars = fullLines.reduce((sum, line) => sum + line.length + 1, 0)
  const tight = catalogSectionText(catalog, resolveRuntimeConfig({ maxCatalogChars: Math.floor(nameChars * 0.5) }))
  assert.ok(tight.truncated > 0, '预算收紧后必须真的少列')
  // R13a：体检读数必须自洽（列出 + 被砍 = 总数）。三个数来自同一次分配，不许各自算。
  assert.equal(full.listed, full.total, '不截断时列出的就是全部')
  assert.equal(tight.listed + tight.truncated, tight.total, '列出 + 被砍必须等于总数')
  assert.ok(tight.listed < full.listed, '预算收紧后列出的名字必须变少')
  assert.equal(tight.total, full.total, '总数不随预算变：池子大小是事实，不是预算的函数')
  assert.ok(tight.text.includes('more deferred tools are not listed here'), '截断必须提示还有多少')
  const shown = tight.text.split('\n').filter((line) => line.startsWith('- '))
  assert.deepEqual(shown, fullLines.slice(0, shown.length), '少列是从尾部整行减少，不是打散')
})

test('目录预算：不设 maxCatalogChars 就**不截断**（默认行为，超过旧默认 12,500 也全列）', () => {
  // 夹具刻意造到超过旧默认预算（12,500），否则这条用例对"默认改了"这件事证明不了什么。
  const catalog = new Map(Array.from({ length: 600 }, (_, index) => {
    const name = `mcp__server${index % 7}__tool_with_a_long_name_${index}`
    return [name, { name, description: 'd' }]
  }))
  const config = resolveRuntimeConfig({})
  assert.equal(config.maxCatalogChars, undefined, '缺省必须是"不设"，不是某个数字')

  const { text, truncated, listed, total } = catalogSectionText(catalog, config)
  assert.equal(truncated, 0, '没设上限就一个名字都不许砍')
  assert.equal(listed, 600, 'listed 必须等于池子里的数量')
  assert.equal(total, 600, 'total 必须等于池子里的数量')
  assert.equal(text.split('\n').filter((line) => line.startsWith('- ')).length, 600, '600 个名字全部在目录里')
  assert.ok(text.length > 12500, '这个夹具必须真的超过旧默认预算')
})

test('catalogSectionText: 字符预算下滑时行数只整行减少，绝不切出半截工具名（I6）', () => {
  const catalog = new Map(
    ['b', 'a', 'C', 'd', 'e'].map((k) => [`mcp__${k}__x`, { name: `mcp__${k}__x`, description: 'd' }]),
  )
  const full = catalogSectionText(catalog, resolveRuntimeConfig({ maxCatalogChars: 100000 }))
  for (let budget = full.text.length + 200; budget > 120; budget -= 7) {
    const { text } = catalogSectionText(catalog, resolveRuntimeConfig({ maxCatalogChars: budget }))
    let used = 0
    for (const line of text.split('\n').filter((entry) => entry.startsWith('- '))) {
      // 原子性：只可能是完整名字；任何半截都会在这里红。
      assert.match(line, /^- mcp__[A-Za-z]__x$/, `预算 ${budget} 时出现了半截名字：${line}`)
      used += line.length + 1
    }
    // 预算是名字行的额度（骨架另计），所以这里比的是名字行用量。
    assert.ok(used <= budget, `预算 ${budget} 时名字行超支：实际 ${used}`)
  }
})

test('catalogSectionText: 描述一个字都不进目录（截断风险从根上不存在）', () => {
  const distinctive = 'USE THIS ONLY WHEN the user asks about quarterly revenue; never for monthly'
  const catalog = new Map([['mcp__srv__report', { name: 'mcp__srv__report', description: distinctive }]])
  const { text } = catalogSectionText(catalog, resolveRuntimeConfig())
  assert.equal(text.includes('quarterly revenue'), false, '用途/描述不得出现在目录里')
  assert.equal(text.includes('USE THIS ONLY WHEN'), false, '连前半句也不能出现——不存在"截断"，只有"不列"')
  assert.ok(text.includes('- mcp__srv__report'), '名字必须在')
})

// ── 目录：按服务器分组 + 裸名（2026-10-26）──
// 红线的落地检查：归属与切分**不得依赖任何具体服务器名**，所以夹具用任意名字，断言只描述
// 关系（prefix + bare === 全名、组序、预算分配），不描述具体名字。

test('groupCatalogByOwner: 按 owner 分组、切裸名，且 prefix + bare 恒等于全名（I2）', () => {
  const catalog = new Map([
    ['mcp__alpha__zeta', { name: 'mcp__alpha__zeta' }],
    ['mcp__alpha__beta', { name: 'mcp__alpha__beta' }],
    ['mcp__beta__one', { name: 'mcp__beta__one' }],
  ])
  const ownerOf = new Map([
    ['mcp__alpha__zeta', 'alpha'],
    ['mcp__alpha__beta', 'alpha'],
    ['mcp__beta__one', 'beta'],
  ])
  const { groups, unattributed } = groupCatalogByOwner(catalog, ownerOf)
  assert.deepEqual(groups.map((group) => group.server), ['alpha', 'beta'], '组按服务器名 code-unit 序')
  assert.deepEqual(groups[0].names.map((entry) => entry.bare), ['beta', 'zeta'], '组内按裸名 code-unit 序')
  assert.deepEqual(unattributed, [])
  for (const group of groups) {
    for (const entry of group.names) {
      assert.equal(`mcp__${group.server}__${entry.bare}`, entry.name, 'I2 可逆性：切歪必红')
    }
  }
})

test('groupCatalogByOwner: 无归属 / 前缀不符 / 空裸名一律不切、保留全名（I1 + I3）', () => {
  const catalog = new Map([
    ['mcp__a__b__x', { name: 'mcp__a__b__x' }], // 生产里歧义工具根本不会有 owner 条目
    ['read', { name: 'read' }], // 无 mcp__ 前缀
    ['mcp__srv__', { name: 'mcp__srv__' }], // 裸名为空
    ['weird', { name: 'weird' }], // owner 存在但前缀不符（上游异常）
  ])
  const ownerOf = new Map([['mcp__srv__', 'srv'], ['weird', 'srv']])
  const { groups, unattributed } = groupCatalogByOwner(catalog, ownerOf)
  assert.deepEqual(groups, [], '一个都不能分组')
  assert.deepEqual(
    unattributed.map((tool) => tool.name),
    ['mcp__a__b__x', 'mcp__srv__', 'read', 'weird'],
    '全部原样保留，按全名 code-unit 序',
  )
})

test('catalogSectionText: 分组形态 = 组头 + 裸名，名字行比全名形态短', () => {
  const schemas = Array.from({ length: 6 }, (_, i) => ({ name: `mcp__srv__t${i}`, description: 'd', parameters: null }))
  const view = buildToolSearchView(schemas, resolveRuntimeConfig({ deferServers: ['srv'], serverNames: ['srv'] }))
  const config = resolveRuntimeConfig()
  const grouped = catalogSectionText(view.catalog, config, { ownerOf: view.ownerOf })
  const flat = catalogSectionText(view.catalog, config) // 退化形态：没有归属信息

  assert.equal(grouped.truncated, 0)
  // R13a 的三个数必须同源。这里刻意走**分组形态**：生产调用点（catalogTextFor）总带 ownerOf，
  // 只在无归属的退化路径上断言 total，等于放过了真实那条路（曾经就是 catalog.length ⇒ undefined）。
  assert.equal(grouped.total, 6, 'total 必须等于池子里的数量（分组形态同样要算）')
  assert.equal(grouped.listed, 6, 'listed 必须等于池子里被列出的数量')
  assert.ok(grouped.text.includes('### srv · 6 tools'), grouped.text)
  assert.equal(grouped.text.includes('mcp__srv__t0'), false, '分组形态不得再写全名')
  for (let i = 0; i < 6; i++) assert.ok(grouped.text.includes(`- t${i}`), `裸名 t${i} 必须在`)

  const nameChars = (text) => text.split('\n').filter((line) => line.startsWith('- ')).join('').length
  assert.ok(nameChars(grouped.text) < nameChars(flat.text), '裸名必须比全名省字符')
})

test('allocateCatalogNames: 字符预算按整行注水，短的组先满足、大组不会被打回零行', () => {
  // 每行成本 = `- t0` 4 字符 + 换行 = 5。预算 45 ⇒ 理论上 9 行。
  const group = (key, count) => ({ key, lines: Array.from({ length: count }, (_, i) => `- t${i}`) })
  const groups = [group('big', 10), group('mid', 6), group('small', 2)]
  // 预算 45：轮一 share=15 → big 3 / mid 3 / small 2（small 已满足）；剩 5 不够两个饿着的组
  // 再各拿一行（share 落到 2 < 一行成本 4）⇒ 停在 3/3/2，剩余额度宁可不用（I6）。
  const tight = allocateCatalogNames(groups, 45)
  assert.equal(tight.get('small'), 2, '小组必须被完整满足')
  assert.equal(tight.get('big'), 3)
  assert.equal(tight.get('mid'), 3)
  const tightUsed = groups.reduce((sum, entry) => sum + (tight.get(entry.key) ?? 0) * 5, 0)
  assert.equal(tightUsed, 40, '实际用量必须 ≤ 预算，且只差在一整行以内')

  // 预算 50：剩下的 10 字符够 big 与 mid 各再拿一行 ⇒ 4/4/2，仍然整行。
  const roomy = allocateCatalogNames(groups, 50)
  assert.equal(roomy.get('big'), 4)
  assert.equal(roomy.get('mid'), 4)
  assert.equal(roomy.get('small'), 2)

  // 预算连一行都放不下 ⇒ 一行都不给（宁可空，也不切名字）。
  assert.equal(allocateCatalogNames(groups, 3).size, 0)
})

test('catalogSectionText: 预算不足时每组都露头，且未列出的总数必须报出来（C 档）', () => {
  const make = (server, count) => Array.from({ length: count }, (_, i) => ({ name: `mcp__${server}__t${i}`, description: 'd', parameters: null }))
  const schemas = [...make('big', 10), ...make('small', 2), ...make('mid', 6)]
  const view = buildToolSearchView(schemas, resolveRuntimeConfig({
    deferServers: ['big', 'small', 'mid'],
    serverNames: ['big', 'small', 'mid'],
  }))
  const full = catalogSectionText(view.catalog, resolveRuntimeConfig({ maxCatalogChars: 100000 }), { ownerOf: view.ownerOf })
  const fullNameChars = full.text.split('\n').filter((line) => line.startsWith('- ')).reduce((sum, line) => sum + line.length + 1, 0)
  const budget = Math.floor(fullNameChars * 0.5)
  const { text, truncated, listed, total } = catalogSectionText(view.catalog, resolveRuntimeConfig({ maxCatalogChars: budget }), { ownerOf: view.ownerOf })

  assert.equal(text.split('\n').filter((line) => line.startsWith('### ')).length, 3, '每台服务器都要露头（不许整台消失）')
  assert.equal(listed + truncated, total, '分组形态：列出 + 被砍必须等于待发现总数')
  assert.ok(truncated > 0, '预算砍半必须真的少列')
  const nameUsed = text.split('\n').filter((line) => line.startsWith('- ')).reduce((sum, line) => sum + line.length + 1, 0)
  assert.ok(nameUsed <= budget, `名字行不得超预算：${nameUsed} > ${budget}`)
  assert.ok(text.includes('not listed'), '截断必须在组头可见，不许静默')
})

test('catalogSectionText: 组头摘要引用预算内完整原文，跳过宿主标题；为空则不写', () => {
  const catalog = new Map([['mcp__srv__t', { name: 'mcp__srv__t' }]])
  const ownerOf = new Map([['mcp__srv__t', 'srv']])
  const sections = [{ name: 'mcp:srv', text: '### MCP server: srv\n\n浏览器自动化：截图、点击。\n\n更多说明' }]

  const withSummary = catalogSectionText(catalog, resolveRuntimeConfig(), { ownerOf, instructionsOf: instructionReader(sections) })
  assert.ok(withSummary.text.includes('### srv · 1 tools · 浏览器自动化：截图、点击。 更多说明'), withSummary.text)
  assert.equal(withSummary.text.includes('### MCP server:'), false, '宿主标题行不得重复出现')

  const without = catalogSectionText(catalog, resolveRuntimeConfig(), { ownerOf, instructionsOf: instructionReader([]) })
  assert.ok(without.text.includes('### srv · 1 tools\n'), '没有摘要就不写空段')
})

test('catalogSectionText: 摘要超出预算整段省略，不发送半截文字', () => {
  const sections = [{ name: 'mcp:srv', text: `### MCP server: srv\n\n${'x'.repeat(200)}` }]
  const catalog = new Map([['mcp__srv__t', { name: 'mcp__srv__t' }]])
  const { text } = catalogSectionText(catalog, resolveRuntimeConfig(), {
    ownerOf: new Map([['mcp__srv__t', 'srv']]),
    instructionsOf: instructionReader(sections),
  })
  const header = text.split('\n').find((line) => line.startsWith('### srv'))
  assert.equal(header, '### srv · 1 tools', '超过字符预算的说明不得截成暗示完整含义的半段')
})

test('instructionFingerprint: 用途内容变化必须失效，不能以等長当相同', () => {
  const first = [{ name: 'mcp:srv', text: 'Read account records.' }]
  const second = [{ name: 'mcp:srv', text: 'Send account records.' }]
  assert.equal(first[0].text.length, second[0].text.length, '前置：来源真实文本等长')
  assert.notEqual(instructionFingerprint(first), instructionFingerprint(second), '用途改变必须更新目录缓存')
  assert.notEqual(instructionFingerprint(first), instructionFingerprint([{ name: 'mcp:else', text: first[0].text }]), '服务名也属于内容')
  assert.equal(instructionFingerprint([{ name: 'other', text: 'abc' }]), instructionFingerprint([]), '只认 mcp: 段')
  assert.equal(instructionFingerprint(undefined), instructionFingerprint([]))
})

test('MCP 说明缓存按 Agent 隔离，另一个 Agent 的目录不得复用来源原文', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    const second = {
      session: { snapshotEvents: () => [], deriveMessages: () => [] },
      ctx: fixture.agent.ctx,
    }
    await assemble(fixture, {
      tools: fixture.visibleSchemas(),
      sections: [{ name: 'mcp:jshook', text: 'FOR-SCOPE-A-ONLY' }],
    })
    const other = await assemble(fixture, {
      tools: fixture.visibleSchemas(),
      sections: [],
    }, second)
    const catalog = other.sections.find((section) => section.name === 'tool-search:catalog')?.text ?? ''
    assert.doesNotMatch(catalog, /FOR-SCOPE-A-ONLY/, 'B 没有这项来源说明，不能从 A 的组装缓存补出来')
    assert.match(catalog, /### jshook · 20 tools/, '名称和工具数仍来自 B 自己的目录')
  } finally {
    fixture.cleanup()
  }
})

test('MCP 撤回通知不得被缓存成当前说明', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    await assemble(fixture, {
      tools: fixture.visibleSchemas(),
      sections: [{ name: 'mcp:jshook', text: 'The earlier instructions supplied by MCP server "jshook" no longer apply.', retire: true }],
    })
    const next = await assemble(fixture, {
      tools: fixture.visibleSchemas(),
      sections: [],
    })
    const catalog = next.sections.find((section) => section.name === 'tool-search:catalog')?.text ?? ''
    assert.doesNotMatch(catalog, /no longer apply/, '撤回话术不是发布方说明')
  } finally {
    fixture.cleanup()
  }
})

test('同名来源的不同说明与等长替换只失效所属 Agent 的目录缓存', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    const second = {
      session: { snapshotEvents: () => [], deriveMessages: () => [] },
      ctx: fixture.agent.ctx,
    }
    const firstText = 'FOR-SCOPE-A-ONE'
    const replacement = 'FOR-SCOPE-A-TWO'
    const secondText = 'FOR-SCOPE-B-ONLY'
    assert.equal(firstText.length, replacement.length)
    const firstAssembly = { tools: fixture.visibleSchemas(), sections: [{ name: 'mcp:jshook', text: firstText }] }
    const secondAssembly = { tools: fixture.visibleSchemas(), sections: [{ name: 'mcp:jshook', text: secondText }] }
    await assemble(fixture, firstAssembly)
    const bFirst = await assemble(fixture, secondAssembly, second)
    const bCatalog = bFirst.sections.find((section) => section.name === 'tool-search:catalog')?.text ?? ''
    assert.match(bCatalog, /FOR-SCOPE-B-ONLY/)
    assert.doesNotMatch(bCatalog, /FOR-SCOPE-A-ONE/)

    await assemble(fixture, {
      tools: fixture.visibleSchemas(),
      sections: [{ name: 'mcp:jshook', text: replacement }],
    })
    const bSecond = await assemble(fixture, secondAssembly, second)
    assert.equal(
      bSecond.sections.find((section) => section.name === 'tool-search:catalog')?.text,
      bCatalog,
      'A 的等长替换不能改变 B 的目录文本',
    )
  } finally {
    fixture.cleanup()
  }
})

test('同一 Agent 的异步说明观察乱序完成时，较晚返回的旧观察不能覆盖新缓存与引导状态', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    const guidanceText = fixture.sections.find((section) => section.name === 'tool-search:guidance')?.text
    assert.ok(guidanceText, '前置：引导段必须已注册')
    const pending = []
    const service = {
      assemble: () => new Promise((resolve) => pending.push(resolve)),
      section: () => () => {},
      getSectionOrder: () => 0,
    }
    fixture.agent.ctx.get = (name) => name === 'systemPrompt' ? service : undefined

    const created = fixture.handlers.get('agent/created')
    const first = created({ agent: fixture.agent })
    const second = created({ agent: fixture.agent })
    assert.equal(pending.length, 2, '两次异步观察都必须已开始')

    pending[1]({
      sections: [
        { name: 'mcp:jshook', text: 'NEW-INSTRUCTIONS' },
        { name: 'tool-search:guidance', text: guidanceText },
      ],
    })
    await Promise.resolve()
    await Promise.resolve()
    pending[0]({
      sections: [{ name: 'mcp:jshook', text: 'OLD-INSTRUCTIONS' }],
    })
    await Promise.all([first, second])

    assert.equal(fixture.cleanup.nativeDeferralFor(fixture.agent).status, 'ready',
      '晚到的旧观察不能把已确认保留的引导重新标成缺失')

    const searchDefinition = fixture.registered.get('tool_search')
    const toolStep = { agent: fixture.agent, declarations: [searchDefinition] }
    const base = {
      tools: fixture.visibleSchemas(),
      sections: [
        { name: 'mcp:jshook', text: '' },
        { name: 'tool-search:guidance', text: guidanceText },
      ],
    }
    const result = await fixture.handlers.get('system-prompt/assemble')(
      base,
      { agent: fixture.agent, toolStep, [PROMPT_SHADOW_SAMPLE]: new Set(['mcp:jshook']) },
      async () => base,
    )
    const catalog = result.sections.find((section) => section.name === 'tool-search:catalog')?.text ?? ''
    assert.match(catalog, /NEW-INSTRUCTIONS/)
    assert.doesNotMatch(catalog, /OLD-INSTRUCTIONS/, '晚到的旧说明不能覆盖已提交的新说明缓存')
  } finally {
    fixture.cleanup()
  }
})

test('maskGuidanceSection: 只清空引导段，段里没有它时原样返回', () => {
  // "没事情可做就不碰 assembly"这条惯例的可测形式：没有引导段时必须返回**同一个**
  // 数组，调用方才谈得上零干预（低于阈值的组装本来就不该被本功能改一个字节）。
  const sections = [
    { name: 'harness:identity', text: 'identity' },
    { name: 'tool-search:guidance', text: 'Some tools are deferred…' },
    { name: 'tool-search:catalog', text: 'CATALOG' },
  ]
  const masked = maskGuidanceSection(sections)
  assert.equal(masked[0], sections[0], '无关段原对象复用')
  assert.equal(masked[1].text, '', '引导段清空')
  assert.notEqual(masked[1], sections[1], '必须是新对象——段对象可能被别处共享')
  assert.equal(sections[1].text, 'Some tools are deferred…', '原对象绝不被 mutate')
  assert.equal(masked[2], sections[2], '目录段不受影响')

  const without = [{ name: 'harness:identity', text: 'identity' }]
  assert.equal(maskGuidanceSection(without), without, '没有引导段时原样返回（零干预）')
  const empty = []
  assert.equal(maskGuidanceSection(empty), empty, '空列表同理')
})

test('resolveRuntimeConfig: 缺省、基础下限、额外保护范围与非法值', () => {
  const config = resolveRuntimeConfig()
  assert.equal(config.toolName, DEFAULTS.toolName)
  assert.equal(config.maxCatalogChars, DEFAULTS.maxCatalogChars)
  // 这两个也对齐 DEFAULTS 而不是复述字面量：字面量一改就红，却证明不了"缺省取自 DEFAULTS"
  // 这件本用例唯一想守的事（同 L207-210 的模式）。
  assert.equal(config.maxResults, DEFAULTS.maxResults)
  assert.equal(config.maxDiscovered, DEFAULTS.maxDiscovered)
  assert.equal(config.extraProtection, DEFAULTS.extraProtection)
  assert.equal(resolveRuntimeConfig({ maxResults: 5, maxDiscovered: 2 }).maxDiscovered, 5)
  assert.equal(resolveRuntimeConfig({ extraProtection: 0 }).extraProtection, 0)
  for (const extraProtection of [-1, 5, 1.5, '4']) {
    assert.throws(() => resolveRuntimeConfig({ extraProtection }), /extraProtection/)
  }
  // 门槛两键已删除：不再有缺省值，写进来必须**显式报错**（C3：静默忽略会让后人以为它还在生效）。
  assert.equal('threshold' in DEFAULTS, false, 'DEFAULTS 里不得再有 threshold')
  assert.equal('minServerTools' in DEFAULTS, false, 'DEFAULTS 里不得再有 minServerTools')
  assert.throws(() => resolveRuntimeConfig({ threshold: 15 }), /threshold 已废弃/)
  assert.throws(() => resolveRuntimeConfig({ minServerTools: 10 }), /minServerTools 已废弃/)
  // descriptionChars 同待遇：目录改 names-only 后它没有意义，写进来必须报错而不是被静默忽略——
  // 否则用户以为自己调了截断，其实一个字都没影响（`threshold` 当初就是这么骗人的）。
  assert.equal('descriptionChars' in DEFAULTS, false, 'DEFAULTS 里不得再有 descriptionChars')
  assert.throws(() => resolveRuntimeConfig({ descriptionChars: 200 }), /descriptionChars 已废弃/)
  assert.throws(() => resolveRuntimeConfig({ maxResults: 1.5 }), /maxResults/)
})

// ── 装配集成（高保真夹具：契约如实，ctx 与 agent 分离）──

function createFixture({ schemas = [], events = [], messages = [], config = {}, throwOnSchemas = false, toolsMode, ptcRuntime, projections, logger, loaderModule = rendererModule } = {}) {
  const handlers = new Map()
  const guards = []
  const sections = []
  const registered = new Map()
  let currentSchemas = schemas.map(stripOutput)
  let schemasCalls = 0
  let getCalls = 0
  let failSchemas = throwOnSchemas

  // 真宿主的语义：注册之后它才出现在 `schemas(scope)` 里。夹具必须照做——否则
  // "搜索工具自己必须留在手册里"这条断言会因为没有对手而假绿。
  const registerTool = (definition) => {
    registered.set(definition.name, definition)
    currentSchemas = [...currentSchemas, {
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
      output: definition.output?.schema,
    }]
    return () => {
      registered.delete(definition.name)
      currentSchemas = currentSchemas.filter((entry) => entry.name !== definition.name)
    }
  }
  // 公开取数路径（F22）：`schemas()` 给 name/description/parameters，逐工具 `get()` 补
  // output.schema。SDK 裁剪走这条路重建宿主的渲染输入。
  const getTool = (name) => {
    getCalls++
    if (registered.has(name)) return registered.get(name)
    const found = currentSchemas.find((entry) => entry.name === name)
    return found === undefined ? undefined : { name, output: { schema: found.output } }
  }
  const registeredTool = (name) => {
    if (registered.has(name)) return registered.get(name)
    const found = currentSchemas.find((entry) => entry.name === name)
    return found === undefined ? undefined : toDefinition(found)
  }
  const registeredNames = () => [...new Set([
    ...currentSchemas.map((entry) => entry.name),
    ...registered.keys(),
  ])]
  const guardTool = (fn) => {
    guards.push(fn)
    return () => {
      const index = guards.indexOf(fn)
      if (index >= 0) guards.splice(index, 1)
    }
  }

  const agent = {
    session: {
      snapshotEvents: () => events,
      deriveMessages: () => messages,
    },
    ctx: {
      tools: {
        // 0.3 的唯一读面：按 viewer 作用域返回定义（同一对象身份）。
        getAll: () => {
          schemasCalls++
          if (failSchemas) throw new Error('宿主工具视图不可用')
          return currentSchemas.map(toDefinition)
        },
        get: getTool,
        registered: registeredTool,
        names: registeredNames,
        register: registerTool,
        guard: guardTool,
      },
    },
  }
  const ctx = {
    // 服务访问走 ctx.get（cordis 对未注入服务的属性访问直接抛错；生产里 system-prompt
    // 恒在，但取用方式必须安全）。shape 同 skillsHost 夹具。
    get: (name) => {
      if (name === 'systemPrompt') return ctx.systemPrompt
      if (name === 'ptcRuntime') return ptcRuntime
      if (name === 'sessionProjections') return projections
      if (name === 'tools') return ctx.tools
      return undefined
    },
    on: (name, handler) => {
      handlers.set(name, handler)
      return () => handlers.delete(name)
    },
    tools: {
      getAll: () => {
        schemasCalls++
        if (failSchemas) throw new Error('宿主工具视图不可用')
        return currentSchemas.map(toDefinition)
      },
      get: getTool,
      registered: registeredTool,
      names: registeredNames,
      register: registerTool,
      guard: guardTool,
    },
    systemPrompt: {
      section: (section) => {
        sections.push(section)
        return () => sections.splice(sections.indexOf(section), 1)
      },
    },
    // 真宿主恒有 loader（`createSdkRenderer` 经它解析宿主那一份 `renderToolsSdk`）。
    loader: {
      import: async (name) => {
        assert.equal(name, FIXTURE_RENDERER_MODULE, '夹具是 0.3 形状的读面，运行时必须按 registry 候选解析渲染器')
        return loaderModule
      },
    },
    logger: logger ?? { warn: () => {}, error: () => {} },
  }
  const runtime = installToolSearchRuntime(ctx, config)
  return {
    ctx, agent, handlers, guards, sections, registered,
    emit: (name, ...args) => handlers.get(name)?.(...args),
    /** 宿主此刻会渲染出的 `tools:sdk` 原文（可见工具去掉 run_code，每条带 output）。 */
    hostSdkText: () => renderToolsSdk(currentSchemas.filter((entry) => entry.name !== 'run_code').map(stripOutput)),
    visibleSchemas: () => currentSchemas,
    setSchemas: (next) => { currentSchemas = next },
    setFailSchemas: (next) => { failSchemas = next },
    schemasCalls: () => schemasCalls,
    getCalls: () => getCalls,
    /** 0.3 的"遮罩"是可见性判定：native 的声明 = 注册集合，未发现 ⇒ 不注册。 */
    visible: (name) => runtime.isVisibleFor(agent, name),
    visibleFor: (target, name) => runtime.isVisibleFor(target, name),
    nativeDeferral: () => runtime.nativeDeferralFor(agent),
    cleanup: runtime,
  }
}

const BIG_SCHEMAS = Array.from({ length: 20 }, (_, index) => ({
  name: `mcp__jshook__tool_${index}`,
  description: `tool number ${index} for browser work`,
  parameters: { type: 'object', properties: { arg: { type: 'string' } } },
  output: { type: 'object', properties: { value: { type: 'number' } } },
}))

/** 宿主渲染 `tools:sdk` 的投影：可见工具去掉 run_code，每条带 output。
 *  测试侧独立拼（不复用生产代码的 readSdkSchemas），前提自检才有意义。 */
const stripOutput = ({ name, description, parameters, output }) => ({ name, description, parameters, output })
/** 夹具里的 schema 视图与 0.3 的定义形状互转：定义带 `output.schema`，schema 视图带 `output`。 */
const toDefinition = (entry) => (entry?.output?.schema !== undefined
  ? entry
  : { ...entry, output: { schema: entry?.output } })

const DEFER_CONFIG = { deferServers: ['jshook'], serverNames: ['jshook'] }
const DISCOVERY_VIEW = buildToolSearchView(BIG_SCHEMAS, resolveRuntimeConfig(DEFER_CONFIG))
const discoveryEntry = (name) => ({
  name,
  identity: DISCOVERY_VIEW.catalog.get(name).identity,
})

const assemble = (fixture, assembly, agent = fixture.agent) => {
  // 0.3：组装上下文带 `toolStep`（声明快照）与注册段。夹具按真实宿主的形状补上两者：
  // 声明来自"宿主此刻会声明的工具"（搜索入口已注册且被当前 root 准入时也应在声明里），
  // 注册段来自 `systemPrompt.section()` 的记录。
  // 注册段排在调用方给的段**之后**：调用方若自带同名段（旧用例里常见），`find` 先命中它，
  // 与"宿主按注册顺序渲染、同名段后者覆盖前者"的直觉一致；present 只按 `.some` 判断引导是否存活。
  const searchDefinition = fixture.registered.get('tool_search')
  let searchDeclared = false
  const declared = (assembly.tools ?? []).map((tool) => {
    if (searchDefinition !== undefined && tool?.name === searchDefinition.name && !searchDeclared) {
      searchDeclared = true
      return searchDefinition
    }
    return { name: tool.name }
  })
  if (searchDefinition !== undefined && !searchDeclared) declared.push(searchDefinition)
  const toolStep = { agent, declarations: declared }
  const sections = assembly.sections ?? []
  // 注册段按"名字+文本"补齐：调用方若自带同名段（旧用例里常见），两段并存——`find` 先命中调用方的，
  // present 用 `.some` 判断"宿主保留了我们的引导"，maskSection 会把同名段一起清空。
  const missing = fixture.sections.filter((section) => !sections.some((entry) => entry.name === section.name && entry.text === section.text))
  const merged = [...sections, ...missing]
  return fixture.handlers.get('system-prompt/assemble')({ ...assembly, sections: merged }, { agent, toolStep }, async () => ({ ...assembly, sections: merged }))
}

test('install: 注册搜索工具、守卫、引导 section，并订阅 assemble 与目录预热', () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  assert.ok(fixture.registered.has('tool_search'))
  assert.equal(fixture.guards.length, 1)
  assert.ok(fixture.sections.some((section) => section.name === 'tool-search:guidance'))
  // Agent-owned CUA provider watch 跟随其 scope effect 安装/卸载；管理器还订阅创建、销毁与 Host 的提示词变化。
  // 目录仍只订阅一次 tools/change（用它推进 revision）。
  assert.deepEqual([...fixture.handlers.keys()].sort(), [
    'agent/created', 'agent/disposed', 'agent/pre-step', 'system-prompt/assemble', 'system-prompt/change', 'tools/change', 'tools/result',
  ])
  fixture.cleanup()
  assert.equal(fixture.registered.size, 0)
  assert.equal(fixture.guards.length, 0)
  assert.equal(fixture.handlers.has('system-prompt/assemble'), false)
})

test('可见性：被管理的未发现工具不可见，目录 section 追加且不插值，已发现工具可见', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  const assembly = {
    tools: [{ name: 'Read' }, ...BIG_SCHEMAS.map((schema) => ({ name: schema.name })), { name: 'tool_search' }],
    sections: [{ name: 'persona', text: 'x' }],
  }
  const result = await assemble(fixture, assembly)
  // 0.3：声明由注册集合决定，组装层一根手指都不碰（改 assembly.tools 是无声无效的）。
  assert.equal(result.tools, assembly.tools, '组装层不得改动工具声明')
  assert.equal(fixture.visible('mcp__jshook__tool_0'), false, '未发现的受管工具不可见 ⇒ 不会进声明')
  assert.equal(fixture.visible('Read'), true, '非受管工具始终可见')
  const catalog = result.sections.find((section) => section.name === 'tool-search:catalog')
  assert.ok(catalog)
  // 目录正文嵌第三方 MCP 描述：必须 interpolate:false，否则描述里一个 {{var}} 就让
  // 每步 renderPrompt 抛错（宿主给 mcp:<server> 指令段设的就是这个）。
  assert.equal(catalog.interpolate, false)
  assert.equal(result.sections[0].name, 'persona', '原有 section 保持在前')

  // 搜索命中后，同一 agent 立刻可见（下一次请求由宿主写 tool-addition）。
  await fixture.registered.get('tool_search').execute({ query: 'tool number 3' }, { agent: fixture.agent })
  assert.equal(fixture.visible('mcp__jshook__tool_3'), true)
  fixture.cleanup()
})

test('assembly 过滤：每次组装只读一次工具视图，且投影本身不篡改服务器说明', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  const assembly = {
    tools: [{ name: 'Read' }, ...BIG_SCHEMAS.map((schema) => ({ name: schema.name }))],
    sections: [{ name: 'mcp:jshook', text: 'JSHOOK INSTRUCTIONS (up to 32KB)' }, { name: 'mcp:other', text: 'OTHER' }],
  }
  const result = await assemble(fixture, assembly)
  assert.equal(fixture.schemasCalls(), 1, '一次组装只向宿主读一次视图（revision 也靠它算）')
  // 投影层只负责目录/线索/声明；`mcp:<server>` 的按需遮罩由运行时在 **Agent 作用域**另注册
  // 同名空 section（见 prompt-shadow.js），这里没有那个注册面，所以必须原样放行（fail-open）。
  assert.equal(result.sections.find((s) => s.name === 'mcp:jshook').text, 'JSHOOK INSTRUCTIONS (up to 32KB)')
  assert.equal(result.sections.find((s) => s.name === 'mcp:other').text, 'OTHER')
  fixture.cleanup()
})

test('只有 1 个工具的服务器也照常启用（去门槛之后"勾了就生效"）', async () => {
  // 这条替换掉原来的「阈值以下不激活」：旧的聚合阈值 15 与 per-server 下限 10 都已删除（B1/C3）。
  // 现在唯一的判据是"这台服务器被列入 defer 了吗"——极端情形正是原来被门槛挡住的那些：
  // 只有 1 个工具的服务器，用户勾了就必须真的延迟。
  const fixture = createFixture({
    schemas: [{ name: 'mcp__jshook__only', description: 'only one', parameters: null }],
    config: DEFER_CONFIG,
  })
  const assembly = {
    tools: [{ name: 'Read' }, { name: 'mcp__jshook__only' }],
    sections: [{ name: 'tool-search:guidance', text: 'GUIDANCE' }, { name: 'persona', text: 'x' }],
  }
  const result = await assemble(fixture, assembly)
  assert.equal(fixture.visible('mcp__jshook__only'), false, '唯一的延迟工具也必须不可见（不进声明）')
  assert.equal(result.sections.some((section) => section.name === 'tool-search:catalog'), true, '目录段要出现（否则模型不知道有这个工具）')
  assert.equal(result.sections.find((section) => section.name === 'tool-search:guidance').text, 'GUIDANCE', '有活要干，引导段保留')
  assert.equal(result.sections.find((section) => section.name === 'persona').text, 'x', '别人的段不受影响')
  assert.equal(typeof fixture.guards[0]({ name: 'mcp__jshook__only', agent: fixture.agent }), 'string', '守卫也必须生效')
  fixture.cleanup()
})

test('引导段跟着活状态显隐：同一进程里翻 defer，不用重装', async () => {
  // P2 的核心：条件判断必须在**组装层**。section() 是启动时一次性注册，而 defer 是活
  // 状态（面板开关、服务器晚连都会改）。这里用同一个 fixture、同一个 agent，只翻活配置，
  // 证明引导段跟着走——注册时判一次的话，这里第二次断言必然还是旧值。
  let defer = true
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: { deferServers: () => (defer ? ['jshook'] : []), serverNames: ['jshook'] } })
  try {
    const assembly = { tools: [], sections: [{ name: 'tool-search:guidance', text: 'GUIDANCE' }] }
    const on = await assemble(fixture, assembly)
    assert.equal(on.sections.find((section) => section.name === 'tool-search:guidance').text, 'GUIDANCE', '有东西被延迟时引导段保留')
    assert.ok(on.sections.some((section) => section.name === 'tool-search:catalog'), '同时追加活库存目录')

    defer = false
    const off = await assemble(fixture, assembly)
    assert.equal(off.sections.find((section) => section.name === 'tool-search:guidance').text, '', '一个都不延迟时引导段必须摘掉')
    const offCatalog = off.sections.find((section) => section.name === 'tool-search:catalog')
    assert.ok(offCatalog, '首次关闭时必须显式撤回曾提交的目录段')
    assert.equal(offCatalog.text, '', '撤回目录必须是空文本')
    const offCapabilities = off.sections.find((section) => section.name === 'tool-search:capabilities')
    if (offCapabilities !== undefined) assert.equal(offCapabilities.text, '', '能力线索撤回同样是空文本')

    const offAgain = await assemble(fixture, assembly)
    assert.equal(offAgain.sections.some((section) => section.name === 'tool-search:catalog'), false, '撤回提交后不再重复发')
    assert.equal(offAgain.sections.some((section) => section.name === 'tool-search:capabilities'), false)
    assert.equal(offAgain.sections.find((section) => section.name === 'tool-search:guidance').text, '')

    defer = true
    const back = await assemble(fixture, assembly)
    assert.equal(back.sections.find((section) => section.name === 'tool-search:guidance').text, 'GUIDANCE', '再打开必须回来（不能只摘不补）')
    assert.ok(back.sections.some((section) => section.name === 'tool-search:catalog' && section.text !== ''), '目录同步恢复')
  } finally {
    fixture.cleanup()
  }
})

test('D = ∅（全部发现）：引导段与目录段稳定保留，不触发变更', async () => {
  // 新契约：延迟加载仍生效（managed 非空），全部发现不再清空引导或撤回目录；
  // 目录基于全量受管集，发现前后字节必须完全一致。
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    const assembly = {
      tools: BIG_SCHEMAS.map((schema) => ({ name: schema.name })),
      sections: [
        { name: 'tool-search:guidance', text: 'GUIDANCE' },
        { name: 'mcp:jshook', text: 'JSHOOK INSTRUCTIONS' },
      ],
    }
    const before = await assemble(fixture, assembly)
    assert.ok(before.sections.some((section) => section.name === 'tool-search:catalog'), '有未发现的工具时目录在')
    assert.equal(before.sections.find((section) => section.name === 'mcp:jshook').text, 'JSHOOK INSTRUCTIONS', '说明不随工具定义一起被隐藏')

    // 全部发现。
    const tool = fixture.registered.get('tool_search')
    await tool.execute({ query: `select:${BIG_SCHEMAS.map((schema) => schema.name).join(',')}` }, { agent: fixture.agent })

    const after = await assemble(fixture, assembly)
    const beforeCatalog = before.sections.find((section) => section.name === 'tool-search:catalog').text
    const afterCatalog = after.sections.find((section) => section.name === 'tool-search:catalog')
    assert.ok(afterCatalog, 'D = ∅ 时目录段必须保留')
    assert.equal(afterCatalog.text, beforeCatalog, '目录字节不得随发现变化')
    assert.equal(afterCatalog.text.includes('- tool_0'), true, '已发现工具仍在目录里')
    assert.equal(after.sections.find((section) => section.name === 'tool-search:guidance').text, 'GUIDANCE', '引导段必须保留')
    assert.equal(after.sections.find((section) => section.name === 'mcp:jshook').text, 'JSHOOK INSTRUCTIONS', '没有 Agent 作用域注册面时说明段原样保留（遮罩失败必须 fail-open）')
    assert.deepEqual(after.tools.map((entry) => entry.name), assembly.tools.map((entry) => entry.name), '工具全部回到清单')
  } finally {
    fixture.cleanup()
  }
})

test('目录按全量受管集稳定输出，发现与 touch 都不改目录字节', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    const assembly = { tools: [], sections: [] }
    const first = (await assemble(fixture, assembly)).sections.find((section) => section.name === 'tool-search:catalog').text
    const again = (await assemble(fixture, assembly)).sections.find((section) => section.name === 'tool-search:catalog').text
    assert.equal(first, again, '同一状态下目录必须是同一份字节（缓存命中，前缀稳定）')

    const tool = fixture.registered.get('tool_search')
    await tool.execute({ query: 'select:mcp__jshook__tool_0' }, { agent: fixture.agent })
    const afterDiscover = (await assemble(fixture, assembly)).sections.find((section) => section.name === 'tool-search:catalog').text
    // 目录自 2026-10-26 起按服务器分组、只写裸名，所以断言用 `- <bare>`。
    assert.equal(afterDiscover, first, '发现不得让目录字节变化（缓存键不再含发现集版本）')
    assert.equal(afterDiscover.includes('- tool_0'), true, '已发现的工具仍留在稳定目录里')
    assert.ok(afterDiscover.includes('- tool_1'))

    // LRU 刷新（touch）不改成员 ⇒ 目录文本不该失效，字节必须完全一致。
    fixture.guards[0]({ name: 'mcp__jshook__tool_0', agent: fixture.agent })
    const afterTouch = (await assemble(fixture, assembly)).sections.find((section) => section.name === 'tool-search:catalog').text
    assert.equal(afterTouch, afterDiscover, 'touch 不该让目录文本缓存失效')
  } finally {
    fixture.cleanup()
  }
})

test('统一策略：非 MCP 工具默认常驻、MCP 工具按策略延迟，搜索入口受保护', () => {
  // 策略由网关合成（纯层 tool-loading-policy），运行时只消费结果。这里钉的是
  // "运行时确实按逐工具集合划分，而不是退回服务器级"。
  const schemas = [
    { name: 'read', description: 'read a file', parameters: null },
    { name: 'mcp__alpha__a', description: 'alpha tool', parameters: null },
    { name: 'tool_search', description: 'search', parameters: null },
  ]
  const config = resolveRuntimeConfig({
    serverNames: ['alpha'],
    deferServers: [],
    policyFor: () => resolveToolLoadingPolicy({
      tools: schemas,
      ownerOf: (name) => (name.startsWith('mcp__alpha__') ? 'alpha' : null),
      policy: { mode: 'recommended' },
      protectedNames: ['tool_search'],
    }),
  })
  const view = buildToolSearchView(schemas, config)
  assert.deepEqual([...view.managed.keys()], ['mcp__alpha__a'], '只有 MCP 工具被延迟')
  assert.equal(view.managed.has('read'), false, '非 MCP 工具默认常驻（来源不可证明，不猜）')
  assert.equal(view.managed.has('tool_search'), false, '搜索入口永不被自己延迟')
})

// ── S5：装配时裁 SDK 手册（PTC 下唯一真正省字的地方）──

const PTC_RUNTIME = { language: 'typescript' }

/** PTC 形状的组装：函数清单只剩 run_code（wireSchemas 的 collapse），手册段才是工具面。 */
const ptcAssembly = (fixture) => ({
  tools: [{ name: 'run_code' }],
  sections: [{ name: 'tools:sdk', text: fixture.hostSdkText(), interpolate: false }, { name: 'persona', text: 'x' }],
})

const sdkTextOf = (result) => result.sections.find((section) => section.name === 'tools:sdk').text

test('裁手册：PTC agent 的 tools:sdk 不含未发现的延迟工具，kept 的还在', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG, ptcRuntime: PTC_RUNTIME })
  try {
    const hostText = fixture.hostSdkText()
    const result = await assemble(fixture, ptcAssembly(fixture))
    const text = sdkTextOf(result)
    assert.notEqual(text, hostText, '必须真的裁过（前提自检通过才会走到这里）')
    assert.equal(text.includes('mcp__jshook__tool_0'), false, '未发现的延迟工具不得出现在手册里')
    assert.ok(text.includes('tool_search'), '搜索工具自己必须留在手册里（B6：它是模型唯一的入口）')
    // 裁剪结果必须**正是宿主渲染器对"保留项"的输出**，而不是别处拼出来的文本：
    // 测试侧独立拼一份期望值（去掉 20 个延迟工具，保留 tool_search），逐字节比。
    const expected = renderToolsSdk(
      fixture.visibleSchemas()
        .filter((entry) => !entry.name.startsWith('mcp__jshook__'))
        .map(stripOutput),
    )
    assert.equal(text, expected, '裁剪结果必须是宿主渲染器对保留项的输出（逐字节）')
    assert.ok(text.length < hostText.length, '裁完必须更短，否则这个功能没有意义')
  } finally {
    fixture.cleanup()
  }
})

test('裁手册：同进程的 native agent 一个字节都不动（模式判据是 per-agent 的）', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG, ptcRuntime: PTC_RUNTIME })
  try {
    // native 形状：清单里有真实工具（不是 run_code），且手册段仍给了文本——
    // 这是最严格的对造：段文本并非空，只能靠**模式**判据区分。
    const hostText = fixture.hostSdkText()
    const input = {
      tools: [{ name: 'Read' }, ...BIG_SCHEMAS.map((entry) => ({ name: entry.name }))],
      sections: [{ name: 'tools:sdk', text: hostText, interpolate: false }],
    }
    const native = await assemble(fixture, input)
    assert.equal(sdkTextOf(native), hostText, 'native 会话的手册必须原样放行')
    // 0.3：native 的"遮罩"是可见性判定（声明 = 注册集合），组装层不碰声明。
    assert.equal(native.tools, input.tools, '组装层不得改动工具声明')
    assert.equal(fixture.visible('mcp__jshook__tool_0'), false, 'native 下未发现的工具必须不可见')
  } finally {
    fixture.cleanup()
  }
})

test('裁手册：requireDiscovery: false 时不裁（B12）', async () => {
  // 守卫在 requireDiscovery:false 时直接放行，若再把签名裁掉就是"藏了签名却允许盲调"——
  // 正是本项目定性为不可接受的半失效。
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    config: { ...DEFER_CONFIG, requireDiscovery: false },
    ptcRuntime: PTC_RUNTIME,
  })
  try {
    const hostText = fixture.hostSdkText()
    const result = await assemble(fixture, ptcAssembly(fixture))
    assert.equal(sdkTextOf(result), hostText, '允许盲调时手册必须保持完整')
  } finally {
    fixture.cleanup()
  }
})

test('裁手册：前提自检失败就退回原文（别处改写过段文本）', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG, ptcRuntime: PTC_RUNTIME })
  try {
    const tampered = fixture.hostSdkText().replace('tool number 0', 'tool number zero')
    const result = await assemble(fixture, { tools: [{ name: 'run_code' }], sections: [{ name: 'tools:sdk', text: tampered }] })
    assert.equal(sdkTextOf(result), tampered, '自检失败必须原样放行——不猜、不发坏文本')
  } finally {
    fixture.cleanup()
  }
})

test('裁手册：段文本为空时短路，不白跑一次全集重渲染', async () => {
  // PTC 部署下的 native agent 就是这样：段存在但 `sdkSection` 对 native 返回 ''。
  // 此时 render(全集) !== '' 会命中 premise-mismatch —— 白跑一趟（701 工具 15ms）。
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG, ptcRuntime: PTC_RUNTIME })
  try {
    const before = fixture.getCalls()
    await assemble(fixture, { tools: [{ name: 'run_code' }], sections: [{ name: 'tools:sdk', text: '' }] })
    assert.equal(fixture.getCalls(), before, '空文本必须在取数之前短路（否则每次装配都付一次 O(n²)）')
  } finally {
    fixture.cleanup()
  }
})

test('声明里同时有 run_code 与真实工具：仍按 ptc 处理（0.3 不存在 both）', async () => {
  // 0.3 的一个步骤只由它选中的 root 出声明：native 出真实工具，PTC 只出 run_code。
  // 旧宿主的 `both`（两条投影同时有效）在这个契约下不可能出现——出现就按 PTC 处理。
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG, ptcRuntime: PTC_RUNTIME })
  try {
    const hostText = fixture.hostSdkText()
    const assembly = {
      tools: [{ name: 'run_code' }, ...BIG_SCHEMAS.map((entry) => ({ name: entry.name }))],
      sections: [{ name: 'tools:sdk', text: hostText }, { name: 'tool-search:guidance', text: 'GUIDANCE' }],
    }
    const result = await assemble(fixture, assembly)
    assert.ok(result.sections.some((section) => section.name === 'tool-search:catalog'), '有 run_code ⇒ ptc ⇒ 追加目录')
    assert.notEqual(sdkTextOf(result), hostText, 'ptc ⇒ 手册按已发现集合裁')
    assert.equal(typeof fixture.guards[0]({ name: 'mcp__jshook__tool_0', agent: fixture.agent }), 'string', '守卫生效')
  } finally {
    fixture.cleanup()
  }
})

test('PTC 搜索入口准入读取兼容 0.4 的 getRegistration 公开名', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG, ptcRuntime: PTC_RUNTIME })
  try {
    const read = fixture.ctx.tools.registered
    fixture.ctx.tools.registered = undefined
    fixture.ctx.tools.getRegistration = read
    const result = await assemble(fixture, ptcAssembly(fixture))
    const catalog = result.sections.find((section) => section.name === 'tool-search:catalog')
    assert.ok(catalog, 'getRegistration 存在时 PTC 不能因旧名字缺席而把整个搜索面判成不可用')
    assert.ok(catalog.text.includes('tool_0'))
  } finally {
    fixture.cleanup()
  }
})

test('裁手册与签名：以宿主 0.4 原文为准，不依赖未导出的 projectBindingSchema', async () => {
  const parameters = {
    type: 'object',
    properties: {
      sandbox_permissions: { type: 'string' },
      justification: { type: 'string' },
      path: { type: 'string' },
    },
    required: ['sandbox_permissions', 'justification'],
  }
  const project = (definition) => {
    if (definition.parameters === null || typeof definition.parameters !== 'object') return {
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
    }
    const properties = { ...(definition.parameters.properties ?? {}) }
    delete properties.sandbox_permissions
    delete properties.justification
    const required = (definition.parameters.required ?? []).filter((name) =>
      name !== 'sandbox_permissions' && name !== 'justification')
    const next = { ...definition.parameters, properties }
    if (required.length > 0) next.required = required
    else delete next.required
    return { name: definition.name, description: definition.description, parameters: next }
  }
  const typeOf = rendererModule.jsonSchemaToTs
  const renderSectioned = (list) => {
    const preamble = ['Program-only SDK bindings:', '', '```ts', 'type JsonValue = unknown', '```'].join('\n')
    const tools = [...list]
      .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
      .map((entry) => [
        `Available \`run_code\` tool \`${entry.name}\`:`,
        '',
        entry.description,
        '```ts',
        `tools.${entry.name}: (args: ${typeOf(entry.parameters)}) => Promise<${typeOf(entry.output)}>`,
        '```',
      ].join('\n'))
    return [preamble, ...tools].join('\n\n')
  }
  const hostRenderer = {
    renderToolsSdk: renderSectioned,
    jsonSchemaToTs: rendererModule.jsonSchemaToTs,
  }
  const schemas = [
    { name: 'resident_probe', description: 'resident', parameters, output: { type: 'object', properties: {} } },
    { name: 'mcp__jshook__tool_0', description: 'deferred', parameters, output: { type: 'object', properties: {} } },
  ]
  const fixture = createFixture({
    schemas,
    config: DEFER_CONFIG,
    ptcRuntime: { ...PTC_RUNTIME, sandboxMode: 'workspace-write' },
    loaderModule: hostRenderer,
  })
  try {
    const projected = (entry) => ({ ...project(entry), output: entry.output })
    const hostText = renderSectioned(
      fixture.visibleSchemas().filter((entry) => entry.name !== 'run_code').map(projected),
    )
    const result = await assemble(fixture, {
      tools: [{ name: 'run_code' }],
      sections: [{ name: 'tools:sdk', text: hostText }],
    })
    const kept = fixture.visibleSchemas()
      .filter((entry) => entry.name !== 'run_code' && !entry.name.startsWith('mcp__jshook__'))
      .map(projected)
    assert.equal(sdkTextOf(result), renderSectioned(kept), '裁剪结果必须直接保留宿主已投影的原文')
    assert.equal(sdkTextOf(result).includes('sandbox_permissions'), false)
    assert.equal(sdkTextOf(result).includes('justification'), false)
    const toolStep = { agent: fixture.agent, declarations: [{ name: 'run_code' }] }
    const searched = await fixture.registered.get('tool_search').execute(
      { query: 'select:mcp__jshook__tool_0' },
      { agent: fixture.agent, toolStep },
    )
    const signature = searched.matches[0].signature
    assert.equal(typeof signature, 'string')
    assert.ok(signature.includes('path'))
    assert.equal(signature.includes('sandbox_permissions'), false, '签名必须跟随宿主实际隐藏的内层字段')
    assert.equal(signature.includes('justification'), false)
  } finally {
    fixture.cleanup()
  }
})

test('ptc 模式：必须启用（把 inert 判据写成"非 native"会在这里红）', async () => {
  // 这条是 S6 的护栏：正确判据是"只有 both 才 inert"。写成 `mode !== 'native'` 会让 PTC
  // 会话连目录/引导/守卫都没有——那等于把这个功能最大的受益面关掉。
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG, toolsMode: 'ptc', ptcRuntime: PTC_RUNTIME })
  try {
    const assembly = {
      tools: [{ name: 'run_code' }],
      sections: [{ name: 'tools:sdk', text: fixture.hostSdkText() }, { name: 'tool-search:guidance', text: 'GUIDANCE' }],
    }
    const result = await assemble(fixture, assembly)
    assert.ok(result.sections.some((section) => section.name === 'tool-search:catalog'), 'ptc 下必须追加目录段')
    assert.equal(result.sections.find((section) => section.name === 'tool-search:guidance').text, 'GUIDANCE', 'ptc 下有活要干，引导段保留')
    assert.notEqual(sdkTextOf(result), fixture.hostSdkText(), 'ptc 下必须裁手册')
    assert.equal(typeof fixture.guards[0]({ name: 'mcp__jshook__tool_0', agent: fixture.agent }), 'string', 'ptc 下守卫必须生效')
  } finally {
    fixture.cleanup()
  }
})

test('裁手册：已发现的工具进入独立增量段，基础手册保持字节锁定', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG, ptcRuntime: PTC_RUNTIME })
  try {
    await fixture.registered.get('tool_search').execute({ query: 'select:mcp__jshook__tool_3' }, { agent: fixture.agent })
    const result = await assemble(fixture, ptcAssembly(fixture))
    const base = sdkTextOf(result)
    assert.equal(base.includes('mcp__jshook__tool_3'), false, '已发现工具不得挤进基础段（否则淘汰/再发现会重发整段）')
    assert.equal(base.includes('tool_search'), true, '基础段必须保留搜索入口')
    const discovered = result.sections.find((section) => section.name === 'tools:sdk:discovered:mcp__jshook__tool_3')
    assert.ok(discovered, '已发现工具必须产出独立增量段')
    assert.equal(discovered.order, 5001)
    assert.equal(discovered.interpolate, false)
    assert.ok(discovered.text.includes('mcp__jshook__tool_3'))
    assert.ok(
      discovered.text.includes('interface ToolArgsMap {')
        || discovered.text.includes('Available `run_code` tool `mcp__jshook__tool_3`:'),
      '单工具段必须保留宿主当前版本的声明结构',
    )
    assert.equal(result.sections.some((section) => section.name === 'tools:sdk:discovered:mcp__jshook__tool_4'), false)
  } finally {
    fixture.cleanup()
  }
})

test('裁手册：单工具片段提取不受支持时回退单段裁剪并记录诊断', async () => {
  const nonTsSingle = {
    ...rendererModule,
    renderToolsSdk: (list, format) => (list.length === 1 ? '# not a typescript declaration' : renderToolsSdk(list, format)),
  }
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    config: DEFER_CONFIG,
    ptcRuntime: PTC_RUNTIME,
    loaderModule: nonTsSingle,
  })
  const sectioned = fixture.hostSdkText().includes('Available `run_code` tool `')
  try {
    await fixture.registered.get('tool_search').execute({ query: 'select:mcp__jshook__tool_3' }, { agent: fixture.agent })
    const result = await assemble(fixture, ptcAssembly(fixture))
    if (sectioned) {
      const discovered = result.sections.find((section) => section.name === 'tools:sdk:discovered:mcp__jshook__tool_3')
      assert.ok(discovered?.text, '0.4 权威原文拆段不依赖单工具重渲染，应产出增量段')
      assert.equal(sdkTextOf(result).includes('mcp__jshook__tool_3'), false)
      assert.equal(sdkTextOf(result).includes('mcp__jshook__tool_4'), false)
      assert.equal(fixture.cleanup.status().diagnostics.some((event) => event.code === 'SDK_SPLIT_UNSUPPORTED'), false)
    } else {
      const base = sdkTextOf(result)
      assert.ok(base.includes('mcp__jshook__tool_3'), '回退到单段裁剪后已发现工具仍留在手册里')
      assert.equal(base.includes('mcp__jshook__tool_4'), false)
      assert.equal(result.sections.some((section) => section.name.startsWith('tools:sdk:discovered:')), false, '回退模式不得产出半截增量段')
      assert.ok(fixture.cleanup.status().diagnostics.some((event) => event.code === 'SDK_SPLIT_UNSUPPORTED'), '回退必须记录一次诊断')
    }
  } finally {
    fixture.cleanup()
  }
})

test('0.3 单工具片段缓存：同一 revision 的重复组装不重复渲染单工具', async () => {
  const singleCalls = []
  const counting = {
    ...rendererModule,
    renderToolsSdk: (list, format) => {
      if (list.length === 1) singleCalls.push(list[0]?.name)
      return renderToolsSdk(list, format)
    },
  }
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    config: DEFER_CONFIG,
    ptcRuntime: PTC_RUNTIME,
    loaderModule: counting,
  })
  const sectioned = fixture.hostSdkText().includes('Available `run_code` tool `')
  try {
    await fixture.registered.get('tool_search').execute({ query: 'select:mcp__jshook__tool_3' }, { agent: fixture.agent })
    await assemble(fixture, ptcAssembly(fixture))
    const afterFirst = singleCalls.length
    if (sectioned) assert.equal(afterFirst, 0, '0.4 直接拆权威原文，不得重渲染单工具')
    else assert.ok(afterFirst >= 1, '首次组装必须渲染单工具')
    const firstSection = (await assemble(fixture, ptcAssembly(fixture)))
      .sections.find((section) => section.name === 'tools:sdk:discovered:mcp__jshook__tool_3')
    assert.ok(firstSection)
    assert.equal(singleCalls.length, afterFirst, '同一 revision/mode/语言/格式下不得重复渲染单工具')
  } finally {
    fixture.cleanup()
  }
})

test('裁手册：requireDiscovery=false 时仍撤回已提交的单工具 SDK 段', async () => {
  const projections = fakeProjections()
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    config: { ...DEFER_CONFIG, requireDiscovery: false },
    ptcRuntime: PTC_RUNTIME,
    projections,
  })
  const sectioned = fixture.hostSdkText().includes('Available `run_code` tool `')
  try {
    await fixture.cleanup.ready
    await fixture.registered.get('tool_search').execute({ query: 'select:mcp__jshook__tool_3' }, { agent: fixture.agent })
    projections.commit(fixture.agent.session, systemMessageEvent([
      { name: 'tools:sdk:discovered:mcp__jshook__tool_3', order: 5001, text: 'old discovered section' },
    ], 1))
    const result = await assemble(fixture, ptcAssembly(fixture))
    assert.equal(sdkTextOf(result), fixture.hostSdkText(), 'requireDiscovery=false 时手册保持完整')
    const withdrawal = result.sections.find((section) => section.name === 'tools:sdk:discovered:mcp__jshook__tool_3')
    assert.ok(withdrawal, '关闭 requireDiscovery 后必须显式撤回旧的单工具 SDK 段')
    assert.equal(withdrawal.text, '')
    assert.equal(withdrawal.order, 5001)
    assert.equal(
      withdrawal.replacement,
      'The SDK binding for "mcp__jshook__tool_3" is now included in the base tools:sdk section; call it directly.',
    )
  } finally {
    fixture.cleanup()
  }
})

test('裁手册：split-unsupported 回退单段时仍撤回已提交的单工具 SDK 段', async () => {
  const projections = fakeProjections()
  const mutableRenderer = {
    ...rendererModule,
    renderToolsSdk: (list, format) => {
      if (list.length === 1 && list[0]?.name !== 'tool_search') {
        return '# not a typescript declaration'
      }
      return renderToolsSdk(list, format)
    },
  }
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    config: DEFER_CONFIG,
    ptcRuntime: PTC_RUNTIME,
    loaderModule: mutableRenderer,
    projections,
  })
  const sectioned = fixture.hostSdkText().includes('Available `run_code` tool `')
  try {
    await fixture.cleanup.ready
    await fixture.registered.get('tool_search').execute({ query: 'select:mcp__jshook__tool_3' }, { agent: fixture.agent })
    projections.commit(fixture.agent.session, systemMessageEvent([
      { name: 'tools:sdk:discovered:mcp__jshook__tool_3', order: 5001, text: 'old discovered section' },
    ], 1))
    const result = await assemble(fixture, ptcAssembly(fixture))
    if (sectioned) {
      const live = result.sections.filter((section) => section.name === 'tools:sdk:discovered:mcp__jshook__tool_3').at(-1)
      assert.ok(live?.text, '0.4 拆段成功时应保留新的单工具段')
      assert.equal(sdkTextOf(result).includes('mcp__jshook__tool_3'), false)
      assert.equal(fixture.cleanup.status().diagnostics.some((event) => event.code === 'SDK_SPLIT_UNSUPPORTED'), false)
    } else {
      const base = sdkTextOf(result)
      assert.ok(base.includes('mcp__jshook__tool_3'), '回退单段后已发现工具留在基础手册里')
      assert.equal(base.includes('mcp__jshook__tool_4'), false)
      const withdrawal = result.sections.find((section) => section.name === 'tools:sdk:discovered:mcp__jshook__tool_3')
      assert.ok(withdrawal, '回退单段时必须显式撤回旧的单工具 SDK 段')
      assert.equal(withdrawal.text, '')
      assert.equal(
        withdrawal.replacement,
        'The SDK binding for "mcp__jshook__tool_3" is now included in the base tools:sdk section; call it directly.',
      )
      const liveDiscovered = result.sections.filter(
        (section) => section.name.startsWith('tools:sdk:discovered:') && section.text.trim() !== '',
      )
      assert.deepEqual(liveDiscovered, [], '旧单工具段不得与回退后的单段基础声明双份共存')
      assert.ok(fixture.cleanup.status().diagnostics.some((event) => event.code === 'SDK_SPLIT_UNSUPPORTED'))
    }
  } finally {
    fixture.cleanup()
  }
})

test('裁手册：premise-mismatch 时仍撤回已提交的单工具 SDK 段', async () => {
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    config: DEFER_CONFIG,
    ptcRuntime: PTC_RUNTIME,
  })
  try {
    await fixture.registered.get('tool_search').execute({ query: 'select:mcp__jshook__tool_3' }, { agent: fixture.agent })
    const first = await assemble(fixture, ptcAssembly(fixture))
    assert.ok(
      first.sections.find((section) => section.name === 'tools:sdk:discovered:mcp__jshook__tool_3')?.text,
      '前置：首次组装成功拆出单工具段',
    )
    const tampered = fixture.hostSdkText().replace('tool number 3', 'tool number tampered')
    const result = await assemble(fixture, {
      tools: [{ name: 'run_code' }],
      sections: [{ name: 'tools:sdk', text: tampered, interpolate: false }, { name: 'persona', text: 'x' }],
    })
    assert.equal(sdkTextOf(result), tampered, '前提自检失败必须沿用宿主原文')
    const withdrawal = result.sections.find((section) => section.name === 'tools:sdk:discovered:mcp__jshook__tool_3')
    assert.ok(withdrawal, 'premise-mismatch 时必须显式撤回旧的单工具 SDK 段')
    assert.equal(withdrawal.text, '')
    assert.equal(
      withdrawal.replacement,
      'The SDK binding for "mcp__jshook__tool_3" is now included in the base tools:sdk section; call it directly.',
    )
  } finally {
    fixture.cleanup()
  }
})

test('0.3 SDK 拆段缓存：稳态与连续发现只渲染新增单工具，revision 变化立即重建', async () => {
  const rendered = []
  const counting = {
    ...rendererModule,
    renderToolsSdk: (list, format) => {
      rendered.push(list.map((entry) => entry.name))
      return renderToolsSdk(list, format)
    },
  }
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    config: DEFER_CONFIG,
    ptcRuntime: PTC_RUNTIME,
    loaderModule: counting,
  })
  const sectioned = fixture.hostSdkText().includes('Available `run_code` tool `')
  try {
    await assemble(fixture, ptcAssembly(fixture))
    const baseline = rendered.length
    if (sectioned) {
      assert.equal(baseline, 0, '0.4 从权威原文拆段，不调用 SDK 渲染器')
      const search = fixture.registered.get('tool_search')
      await search.execute({ query: 'select:mcp__jshook__tool_3' }, { agent: fixture.agent })
      const discovered = await assemble(fixture, ptcAssembly(fixture))
      assert.ok(discovered.sections.find((section) => section.name === 'tools:sdk:discovered:mcp__jshook__tool_3')?.text)
      assert.equal(rendered.length, 0)
      await search.execute({ query: 'select:mcp__jshook__tool_4' }, { agent: fixture.agent })
      const more = await assemble(fixture, ptcAssembly(fixture))
      assert.ok(more.sections.find((section) => section.name === 'tools:sdk:discovered:mcp__jshook__tool_4')?.text)
      assert.equal(rendered.length, 0)
      fixture.setSchemas(fixture.visibleSchemas().map((entry) => (
        entry.name === 'mcp__jshook__tool_0' ? { ...entry, description: 'revised capability description' } : entry
      )))
      const rebuilt = await assemble(fixture, ptcAssembly(fixture))
      assert.ok(rebuilt.sections.find((section) => section.name === 'tools:sdk:discovered:mcp__jshook__tool_3')?.text)
      assert.ok(rebuilt.sections.find((section) => section.name === 'tools:sdk:discovered:mcp__jshook__tool_4')?.text)
      assert.equal(rendered.length, 0)
      return
    }
    assert.equal(baseline, 2, '首次组装只渲染全集与基础段各一次')
    await assemble(fixture, ptcAssembly(fixture))
    assert.equal(rendered.length, baseline, '稳态重复组装不得再调用 render')

    const search = fixture.registered.get('tool_search')
    await search.execute({ query: 'select:mcp__jshook__tool_3' }, { agent: fixture.agent })
    await assemble(fixture, ptcAssembly(fixture))
    assert.equal(rendered.length, baseline + 1, '发现一个新工具只渲染该工具一次')
    assert.deepEqual(rendered.at(-1), ['mcp__jshook__tool_3'])
    await assemble(fixture, ptcAssembly(fixture))
    assert.equal(rendered.length, baseline + 1, '已发现工具稳态下不得重渲染')

    await search.execute({ query: 'select:mcp__jshook__tool_4' }, { agent: fixture.agent })
    await assemble(fixture, ptcAssembly(fixture))
    assert.equal(rendered.length, baseline + 2, '连续发现第二个工具也只多渲染该工具一次')
    assert.deepEqual(rendered.at(-1), ['mcp__jshook__tool_4'])
    assert.equal(rendered.slice(baseline).some((names) => names.length === BIG_SCHEMAS.length + 1), false,
      '发现期间不得重渲染全集基础段')

    const beforeRevision = rendered.length
    fixture.setSchemas(fixture.visibleSchemas().map((entry) => (
      entry.name === 'mcp__jshook__tool_0' ? { ...entry, description: 'revised capability description' } : entry
    )))
    const rebuilt = await assemble(fixture, ptcAssembly(fixture))
    assert.ok(rendered.length > beforeRevision, 'revision 变化后必须立即重建缓存')
    assert.ok(rebuilt.sections.find((section) => section.name === 'tools:sdk:discovered:mcp__jshook__tool_3')?.text)
    assert.ok(rebuilt.sections.find((section) => section.name === 'tools:sdk:discovered:mcp__jshook__tool_4')?.text)
    const afterRebuild = rendered.length
    await assemble(fixture, ptcAssembly(fixture))
    assert.equal(rendered.length, afterRebuild, '重建后重新回到稳态零渲染')
  } finally {
    fixture.cleanup()
  }
})

test('0.3 SDK 缓存：premise-mismatch 路径稳态零渲染并在恢复后避免全集重渲染', async () => {
  const rendered = []
  const counting = {
    ...rendererModule,
    renderToolsSdk: (list, format) => {
      rendered.push(list.map((entry) => entry.name))
      return renderToolsSdk(list, format)
    },
  }
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    config: DEFER_CONFIG,
    ptcRuntime: PTC_RUNTIME,
    loaderModule: counting,
  })
  try {
    await fixture.registered.get('tool_search').execute({ query: 'select:mcp__jshook__tool_3' }, { agent: fixture.agent })
    const tamperedText = fixture.hostSdkText().replace('tool number 3', 'tool number tampered')
    const tamperedAssembly = {
      tools: [{ name: 'run_code' }],
      sections: [{ name: 'tools:sdk', text: tamperedText, interpolate: false }, { name: 'persona', text: 'x' }],
    }
    const first = await assemble(fixture, tamperedAssembly)
    assert.equal(sdkTextOf(first), tamperedText)
    const afterFirst = rendered.length
    assert.ok(afterFirst >= 1, '首次前提失配至少渲染一次规范化全集')
    const second = await assemble(fixture, tamperedAssembly)
    assert.equal(sdkTextOf(second), tamperedText)
    assert.equal(rendered.length, afterFirst, '持续前提失配不得每步重跑全集渲染')

    const beforeRestore = rendered.length
    const restored = await assemble(fixture, ptcAssembly(fixture))
    assert.ok(restored.sections.find((section) => section.name === 'tools:sdk:discovered:mcp__jshook__tool_3')?.text)
    const restoreCalls = rendered.slice(beforeRestore)
    assert.equal(
      restoreCalls.some((names) => names.length === BIG_SCHEMAS.length + 1),
      false,
      '恢复规范化全集后不得重渲染全集',
    )
    const afterRestore = rendered.length
    await assemble(fixture, ptcAssembly(fixture))
    assert.equal(rendered.length, afterRestore, '恢复后重新回到稳态零渲染')
  } finally {
    fixture.cleanup()
  }
})

test('0.3 SDK 缓存：split-unsupported 回退单段路径稳态零渲染且不重复渲染全集', async () => {
  const rendered = []
  const unsupportedRenderer = {
    ...rendererModule,
    renderToolsSdk: (list, format) => {
      rendered.push(list.map((entry) => entry.name))
      if (list.length === 1 && list[0]?.name === 'mcp__jshook__tool_3') {
        return '# unsupported single tool fragment'
      }
      return renderToolsSdk(list, format)
    },
  }
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    config: DEFER_CONFIG,
    ptcRuntime: PTC_RUNTIME,
    loaderModule: unsupportedRenderer,
  })
  const sectioned = fixture.hostSdkText().includes('Available `run_code` tool `')
  try {
    await fixture.registered.get('tool_search').execute({ query: 'select:mcp__jshook__tool_3' }, { agent: fixture.agent })
    const first = await assemble(fixture, ptcAssembly(fixture))
    if (sectioned) {
      const live = first.sections.find((section) => section.name === 'tools:sdk:discovered:mcp__jshook__tool_3')
      assert.ok(live?.text, '0.4 直接拆权威原文，不应进入 legacy 单段回退')
      assert.equal(sdkTextOf(first).includes('mcp__jshook__tool_3'), false)
      assert.equal(rendered.length, 0)
      const second = await assemble(fixture, ptcAssembly(fixture))
      assert.ok(second.sections.find((section) => section.name === 'tools:sdk:discovered:mcp__jshook__tool_3')?.text)
      assert.equal(rendered.length, 0)
      return
    }
    const base = sdkTextOf(first)
    assert.ok(base.includes('mcp__jshook__tool_3'), '回退单段保留已发现工具')
    assert.equal(base.includes('mcp__jshook__tool_4'), false)
    assert.equal(
      rendered.filter((names) => names.length === BIG_SCHEMAS.length + 1).length,
      1,
      '回退路径不得重复渲染全集',
    )
    assert.equal(
      first.sections.some((section) => section.name.startsWith('tools:sdk:discovered:') && section.text.trim() !== ''),
      false,
    )
    const afterFirst = rendered.length
    const second = await assemble(fixture, ptcAssembly(fixture))
    assert.equal(sdkTextOf(second), base)
    assert.equal(rendered.length, afterFirst, '稳态回退路径不得再调用 render')

    const search = fixture.registered.get('tool_search')
    await search.execute({ query: 'select:mcp__jshook__tool_4' }, { agent: fixture.agent })
    const beforeNew = rendered.length
    const grown = await assemble(fixture, ptcAssembly(fixture))
    assert.ok(sdkTextOf(grown).includes('mcp__jshook__tool_4'), '发现新工具后回退单段必须更新')
    assert.ok(rendered.length > beforeNew)
    const afterGrown = rendered.length
    await assemble(fixture, ptcAssembly(fixture))
    assert.equal(rendered.length, afterGrown, '新发现后回到稳态零渲染')
  } finally {
    fixture.cleanup()
  }
})

test('旧版单段 SDK 回退缓存按发现版本失效，不依赖当前测试宿主的代次', async () => {
  const legacyRender = (list) => list.map((entry) => `legacy:${entry.name}`).join('\n')
  const loaderModule = {
    ...rendererModule,
    renderToolsSdk: (list, format) => {
      if (list.length === 1 && list[0]?.name === 'mcp__jshook__tool_3') {
        return '# unsupported single tool fragment'
      }
      return legacyRender(list, format)
    },
  }
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    config: DEFER_CONFIG,
    ptcRuntime: PTC_RUNTIME,
    loaderModule,
  })
  try {
    const allSchemas = fixture.visibleSchemas()
      .filter((entry) => entry.name !== 'run_code')
      .map(stripOutput)
    const assembly = {
      tools: [{ name: 'run_code' }],
      sections: [
        { name: 'tools:sdk', text: legacyRender(allSchemas), interpolate: false },
        { name: 'persona', text: 'x' },
      ],
    }
    const search = fixture.registered.get('tool_search')
    await search.execute({ query: 'select:mcp__jshook__tool_3' }, { agent: fixture.agent })
    const first = await assemble(fixture, assembly)
    assert.ok(sdkTextOf(first).includes('legacy:mcp__jshook__tool_3'))
    assert.equal(sdkTextOf(first).includes('legacy:mcp__jshook__tool_4'), false)

    await search.execute({ query: 'select:mcp__jshook__tool_4' }, { agent: fixture.agent })
    const grown = await assemble(fixture, assembly)
    assert.ok(sdkTextOf(grown).includes('legacy:mcp__jshook__tool_4'),
      '旧版单段回退缓存必须在发现集合变化后失效')
  } finally {
    fixture.cleanup()
  }
})

// ── S8：明确报错（B13）/ 签名（C1）/ 投影恢复（C4）──

/** 严格照 `ctx.sessionProjections` 的契约造假：register 的单元在**每条已提交事件**上跑 apply。 */
function fakeProjections() {
  const units = new Map()
  const cells = new WeakMap()
  return {
    units,
    register: (definition) => {
      units.set(definition.key, definition)
      return () => units.delete(definition.key)
    },
    /** 会话事件流：宿主在每条事件提交后 eager drive 每个单元（apply 必须同一个引用才不产生下游工作）。 */
    commit(session, event) {
      let perSession = cells.get(session)
      if (perSession === undefined) {
        perSession = new Map()
        cells.set(session, perSession)
      }
      for (const definition of units.values()) {
        const state = perSession.get(definition.key) ?? definition.init({}, 0)
        perSession.set(definition.key, definition.apply(state, event))
      }
    },
    stateOf(session, key) {
      if (!units.has(key)) return undefined
      return cells.get(session)?.get(key)
    },
  }
}

/** 宿主记录一条 system/message 时投影看到的事件（受管动态段 active 真值）。 */
const systemMessageEvent = (sections, seq = 1) => ({
  type: 'system/message',
  seq,
  time: 0,
  data: {
    message: {
      role: 'system',
      content: sections.map((section) => ({ type: 'text', text: section.text })),
      source: {
        kind: 'system-prompt',
        sections: sections.map((section, index) => ({
          name: section.name,
          order: section.order,
          state: 'active',
          contentIndex: index,
        })),
      },
    },
  },
})

/** 宿主记录一条 native 工具结果事件时，落进日志的正是 render 出来的文本。 */
const toolResultEvent = (definition, value, seq = 1) => ({
  type: 'tool/result',
  seq,
  time: 0,
  data: {
    turn: 0,
    step: 0,
    message: {
      role: 'tool',
      toolCallId: 'c1',
      isError: false,
      source: { kind: 'tool', callId: 'c1' },
      // 模型读的是 render 的文本（已剥掉累积快照）；宿主给投影留的是 presentationMeta。
      // 恢复种子必须走后者——这正是本轮 v2 协议的核心改变。
      content: definition.output.render({}, value),
    },
    meta: definition.output.presentationMeta?.({}, value),
  },
})

test('tool_search：没有延迟服务器时明确报错，全部发现后再搜一次仍正常返回（B13）', async () => {
  // 两个"空"含义不同：managed = ∅（用户全关/总开关 off）→ 明确报错；
  // managed ≠ ∅ 但 D = ∅（都发现了）→ 正常返回。写成 D = ∅ 会把后者误判成错误。
  const idle = createFixture({ schemas: BIG_SCHEMAS, config: { deferServers: [], serverNames: ['jshook'] } })
  try {
    await assert.rejects(
      idle.registered.get('tool_search').execute({ query: 'browser' }, { agent: idle.agent }),
      /no MCP tool is set to deferred loading/,
    )
  } finally {
    idle.cleanup()
  }

  const busy = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    const tool = busy.registered.get('tool_search')
    await tool.execute({ query: `select:${BIG_SCHEMAS.map((entry) => entry.name).join(',')}` }, { agent: busy.agent })
    const again = await tool.execute({ query: 'browser work' }, { agent: busy.agent })
    assert.equal(again.protocol, 'dsh-tool-search/v3', '全部发现之后再搜一次必须正常返回（不是错误）')
    assert.deepEqual(again.discoveredTools, [], '没有新发现而已')
  } finally {
    busy.cleanup()
  }
})

test('tool_search：PTC 下补签名（参数 + 返回类型），native 下不给（C1）', async () => {
  // PTC 的手册本来就给这两样；搜索结果只还参数 = 比不延迟时更少 = 半失效。
  // 0.3 的模式由**该步声明**决定，所以 execute 要带上 toolStep（真实 loop 就是这么传的）。
  const ptc = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG, ptcRuntime: PTC_RUNTIME })
  try {
    const toolStep = { agent: ptc.agent, declarations: [{ name: 'run_code' }] }
    const value = await ptc.registered.get('tool_search').execute({ query: 'select:mcp__jshook__tool_3' }, { agent: ptc.agent, toolStep })
    const signature = value.matches[0].signature
    assert.equal(typeof signature, 'string', 'PTC 下必须带签名')
    // 参数与返回类型都要在里面：两者分别来自 parameters 与 output.schema。
    assert.ok(signature.includes('args:'), `签名缺参数类型：${signature}`)
    assert.ok(signature.includes('Promise<'), `签名缺返回类型：${signature}`)
    assert.ok(signature.includes('value?: number'), `返回类型必须是 OUTPUT schema 渲染出来的：${signature}`)
    assert.ok(signature.includes('arg?: string'), `参数类型必须来自 parameters：${signature}`)
    assert.equal(signature.includes('\n'), false, '签名必须是一行（模型在程序里照写，不是读文档）')
  } finally {
    ptc.cleanup()
  }

  const native = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG, ptcRuntime: PTC_RUNTIME })
  try {
    const toolStep = { agent: native.agent, declarations: [{ name: 'Read' }, native.registered.get('tool_search')] }
    const value = await native.registered.get('tool_search').execute({ query: 'select:mcp__jshook__tool_3' }, { agent: native.agent, toolStep })
    assert.equal('signature' in value.matches[0], false, 'native 下不给签名（原生调用没有"返回类型"这个契约）')
    assert.deepEqual(value.matches[0].parameters, BIG_SCHEMAS[3].parameters, '既有字段一个不动（协议向后兼容）')
  } finally {
    native.cleanup()
  }
})

test('实际注册入口名：重名时换名，dispose 开始即返回 null，释放完成后仍为 null', async () => {
  const occupied = { name: 'tool_search', description: 'third-party search', parameters: { type: 'object', properties: {} }, output: { type: 'object' } }
  const fixture = createFixture({ schemas: [...BIG_SCHEMAS, occupied], config: DEFER_CONFIG })
  const thirdParty = fixture.ctx.tools.registered('tool_search')
  assert.equal(thirdParty?.name, 'tool_search', '第三方同名工具必须保持注册')
  assert.equal(fixture.cleanup.toolName, 'deferred_tool_search', '实际注册名必须避开占用目录')
  assert.ok(fixture.registered.has('deferred_tool_search'), '运行时必须以实际名称注册')
  assert.equal(fixture.registered.has('tool_search'), false, '不得覆盖第三方同名工具')
  const pending = fixture.cleanup()
  assert.equal(fixture.cleanup.toolName, null, '释放一开始实际名称即失效')
  await pending
  assert.equal(fixture.cleanup.toolName, null, '释放完成后名称保持不可用')
  assert.equal(fixture.ctx.tools.registered('tool_search')?.name, 'tool_search', '释放运行时不得移除第三方工具')
})

test('恢复：发现集经投影跨 agent 还原（PTC 与 native 同一条路径）', async () => {
  // PTC 下搜索发生在程序内部，`deriveMessages()` 返回 0 条（F18 实测），所以这是**唯一**
  // 能证明"发现不丢"的路径。这里用真契约的假注册表 + 真事件形状：
  // ① 第一个 agent 搜索 → 宿主把结果记进会话 → ② 新装配（模拟 resume）看发现集是否还原。
  const session = { id: 's1' }
  const registry = fakeProjections()

  const first = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG, projections: registry })
  assert.ok(registry.units.has('toolSearchDiscoveries'), '安装时必须注册发现集投影')
  try {
    const tool = first.registered.get('tool_search')
    const value = await tool.execute({ query: 'select:mcp__jshook__tool_7' }, { agent: { ...first.agent, session } })
    registry.commit(session, toolResultEvent(tool, value))
    assert.deepEqual(registry.stateOf(session, 'toolSearchDiscoveries').entries, [discoveryEntry('mcp__jshook__tool_7')],
      '投影必须从 tool/result 折出发现集')
  } finally {
    first.cleanup()
  }
  assert.equal(registry.units.size, 0, 'cleanup 必须注销投影（否则 HMR 后键会一直挂在注册表上）')

  // resume：新装配、新 agent、同一个 session。派生消息给空（PTC 的真实形状）。
  const second = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG, projections: registry, messages: [] })
  try {
    const resumed = { ...second.agent, session }
    const assembly = { tools: BIG_SCHEMAS.map((entry) => ({ name: entry.name })), sections: [] }
    await assemble(second, assembly, resumed)
    // 0.3：恢复的结果体现在可见性（native 的声明 = 注册集合）。
    assert.equal(second.visibleFor(resumed, 'mcp__jshook__tool_7'), true, '投影恢复的发现必须直接可见')
    assert.equal(second.visibleFor(resumed, 'mcp__jshook__tool_8'), false, '没发现的仍要不可见')
  } finally {
    second.cleanup()
  }
})

test('恢复：投影缺席时名字消息不能证明定义身份，发现状态保持失败关闭', async () => {
  const messages = [{
    role: 'tool',
    isError: false,
    content: [{ type: 'text', text: JSON.stringify({ protocol: 'dsh-tool-search/v1', discoveredTools: ['mcp__jshook__tool_2'] }) }],
  }]
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG, messages })
  try {
    const result = await assemble(fixture, { tools: BIG_SCHEMAS.map((entry) => ({ name: entry.name })), sections: [] })
    assert.equal(fixture.visibleFor(fixture.agent, 'mcp__jshook__tool_2'), false, '只有名字不足以授权新 schema')
    assert.equal(fixture.nativeDeferral().deferred.has('mcp__jshook__tool_2'), true)
    assert.ok(result.sections.some((section) => section.name === 'tool-search:catalog'))
  } finally {
    fixture.cleanup()
  }
})

test('恢复投影 pending：早期 guard 不会把空种子固定到同一个 agent', async () => {
  let resolveRegistration
  const ready = new Promise((resolve) => { resolveRegistration = resolve })
  const name = 'mcp__jshook__tool_2'
  const handle = { stateOf: () => ({ protocol: 'dsh-tool-search/v3', entries: [discoveryEntry(name)], activeSections: [] }), dispose() {} }
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG, projections: { register: () => ready } })
  try {
    assert.match(fixture.guards[0]({ agent: fixture.agent, name }) ?? '', /deferred/, 'pending 时同步守卫不能猜测成功')
    const pending = assemble(fixture, { tools: fixture.visibleSchemas(), sections: [] })
    resolveRegistration(handle)
    await pending
    assert.equal(fixture.visibleFor(fixture.agent, name), true, '首轮组装必须读到投影，而不是永久采用 pending 时的空种子')
    assert.equal(fixture.guards[0]({ agent: fixture.agent, name }), undefined, '同一 agent 必须使用已经可读的投影种子')
  } finally {
    resolveRegistration(handle)
    await fixture.cleanup()
  }
})

test('恢复投影 pending：isVisibleFor/nativeDeferralFor 不毒化恢复种子，就绪后触发对齐回调', async () => {
  let resolveRegistration
  const ready = new Promise((resolve) => { resolveRegistration = resolve })
  const name = 'mcp__jshook__tool_2'
  const handle = { stateOf: () => ({ protocol: 'dsh-tool-search/v3', entries: [discoveryEntry(name)], activeSections: [] }), dispose() {} }
  let aligned = 0
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    config: { ...DEFER_CONFIG, onProjectionReady: () => { aligned += 1 } },
    projections: { register: () => ready },
  })
  try {
    // 投影未就绪时的同步调用不得读取/固化发现集（否则临时空种子会写进会话投影）。
    assert.equal(fixture.visibleFor(fixture.agent, name), true, 'pending 期间 isVisibleFor fail-open')
    assert.equal(fixture.nativeDeferral()?.status, 'waiting', 'pending 期间明确报告等待，不读/不播种空种子')
    assert.equal(aligned, 0, '投影未就绪前不触发对齐回调')
    resolveRegistration(handle)
    await fixture.cleanup.ready
    assert.equal(aligned, 1, '投影就绪后必须触发一次对齐回调')
    assert.equal(fixture.visibleFor(fixture.agent, name), true, '就绪后恢复种子生效，未被空种子毒化')
    const deferral = fixture.nativeDeferral()
    assert.equal(deferral?.mode, 'native')
    assert.equal(deferral?.deferred?.size, 19, '20 个受管工具 - 1 个已恢复 = 19（若种子被毒化会是 20）')
    assert.equal(deferral?.deferred?.has(name), false, '已恢复的工具不在剩余 deferred 集里')
    assert.equal(runtimeSource.includes('deferredWorkFor'), false, '无生产调用方的 deferredWorkFor 必须删除')
  } finally {
    resolveRegistration(handle)
    await fixture.cleanup()
  }
})

test('恢复投影 pending：搜索在持久种子之后提交新发现', async () => {
  let resolveRegistration
  const ready = new Promise((resolve) => { resolveRegistration = resolve })
  const previous = 'mcp__jshook__tool_2'
  const next = 'mcp__jshook__tool_3'
  const handle = { stateOf: () => ({ protocol: 'dsh-tool-search/v3', entries: [discoveryEntry(previous)], activeSections: [] }), dispose() {} }
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG, projections: { register: () => ready } })
  try {
    const search = fixture.registered.get('tool_search').execute({ query: `select:${next}` }, { agent: fixture.agent })
    resolveRegistration(handle)
    const result = await search
    assert.deepEqual(result.discoveredTools, [next])
    assert.deepEqual(result.discoverySnapshot.orderedEntries, [discoveryEntry(previous), discoveryEntry(next)], '提交的替换快照不能掩盖尚未读取的持久种子')
  } finally {
    resolveRegistration(handle)
    await fixture.cleanup()
  }
})

test('运行时现代投影清理：重复调用共享尚未完成的释放', async () => {
  let finishRelease, startRelease
  const started = new Promise((resolve) => { startRelease = resolve })
  const release = new Promise((resolve) => { finishRelease = resolve })
  const projections = { async register() {
    return { stateOf: () => undefined, dispose() { startRelease(); return release } }
  } }
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG, projections })
  try {
    assert.deepEqual(await fixture.cleanup.ready, { state: 'ready' })
    const disposing = fixture.cleanup()
    await started
    assert.equal(fixture.cleanup(), disposing, '后续调用也必须等旧投影释放，不能抢先重注册')
    finishRelease()
    await disposing
  } finally {
    finishRelease()
    await fixture.cleanup()
  }
})

test('视图不可读时不伪造空集，保留宿主本步呈现并拒绝无法验证身份的受管调用', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG, throwOnSchemas: true })
  const assembly = {
    tools: [{ name: 'Read' }, { name: 'mcp__jshook__tool_0' }],
    sections: [{ name: 'tool-search:guidance', text: 'GUIDANCE' }],
  }
  const result = await assemble(fixture, assembly)
  assert.deepEqual(result.tools.map((tool) => tool.name), ['Read', 'mcp__jshook__tool_0'], '视图不可用时工具一个都不遮')
  assert.equal(result.sections.some((section) => section.name === 'tool-search:catalog'), false)
  assert.equal(result.sections.find((section) => section.name === 'tool-search:guidance').text, 'GUIDANCE', '未知不能改写成“没有延迟工具”')
  assert.match(
    fixture.guards[0]({ name: 'mcp__jshook__tool_0', agent: fixture.agent }) ?? '',
    /is deferred/,
    '目录读不到时不能把旧缓存或空集当作发现授权',
  )
  await assert.rejects(
    fixture.registered.get('tool_search').execute({ query: 'browser' }, { agent: fixture.agent }),
    /current tool view is unavailable/,
  )
  fixture.cleanup()
})

test('实际加载诊断记录真实快照计数与声明差集，不把未知读成空', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    const initial = fixture.cleanup.loadStateFor(fixture.agent)
    assert.equal(initial.state, 'unobserved', '尚未组装时只报告未观测，不能伪造计数')
    assert.equal(typeof initial.projection, 'string')

    const leaked = await assemble(fixture, {
      tools: [{ name: 'Read' }, { name: 'mcp__jshook__tool_0' }],
      sections: [],
    })
    assert.ok(leaked.sections.some((section) => section.name === 'tool-search:catalog'))
    const before = fixture.cleanup.loadStateFor(fixture.agent)
    assert.equal(before.state, 'managed')
    assert.equal(before.mode, 'native')
    assert.deepEqual(before.counts, { available: 21, managed: 20, discovered: 0, deferred: 20 })
    assert.equal(before.actualDeclarations.observed, true)
    assert.equal(before.actualDeclarations.deferredVisibleCount, 1, '声明差集必须暴露真实泄漏，而不只看内部计划')
    assert.ok(before.promptSections.catalogChars > 0)

    await fixture.registered.get('tool_search').execute(
      { query: 'select:mcp__jshook__tool_0' },
      { agent: fixture.agent },
    )
    await assemble(fixture, { tools: [{ name: 'Read' }, { name: 'mcp__jshook__tool_0' }], sections: [] })
    const after = fixture.cleanup.loadStateFor(fixture.agent)
    assert.deepEqual(after.counts, { available: 21, managed: 20, discovered: 1, deferred: 19 })
    assert.equal(after.actualDeclarations.deferredVisibleCount, 0)
    assert.equal(after.actualDeclarations.discoveredVisibleCount, 1)
  } finally {
    fixture.cleanup()
  }

  const exclusive = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    await assemble(exclusive, {
      tools: [{ name: 'Read' }],
      sections: [{ name: 'persona', text: 'Exclusive persona.', complete: true }],
    })
    assert.equal(exclusive.cleanup.loadStateFor(exclusive.agent).state, 'host-exclusive-guidance')
    assert.equal(exclusive.cleanup.loadStateFor(exclusive.agent).counts.managed, null)
  } finally {
    exclusive.cleanup()
  }

  const disabled = createFixture({ schemas: BIG_SCHEMAS, config: { deferServers: [], serverNames: ['jshook'] } })
  try {
    await assemble(disabled, { tools: [{ name: 'Read' }], sections: [] })
    assert.equal(disabled.cleanup.loadStateFor(disabled.agent).state, 'disabled-or-empty')
  } finally {
    disabled.cleanup()
  }

  const unavailable = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG, throwOnSchemas: true })
  try {
    await assemble(unavailable, { tools: [{ name: 'Read' }], sections: [] })
    assert.equal(unavailable.cleanup.loadStateFor(unavailable.agent).state, 'view-unavailable')
  } finally {
    unavailable.cleanup()
  }
})

test('搜索工具：命中即激活，返回完整 schema 与 meta 协议', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  const definition = fixture.registered.get('tool_search')
  const value = await definition.execute({ query: 'select:mcp__jshook__tool_7' }, { agent: fixture.agent })
  assert.equal(value.protocol, 'dsh-tool-search/v3')
  assert.equal(value.matches.length, 1)
  assert.equal(value.matches[0].name, 'mcp__jshook__tool_7')
  assert.deepEqual(value.matches[0].parameters, { type: 'object', properties: { arg: { type: 'string' } } })
  assert.deepEqual(value.discoveredTools, ['mcp__jshook__tool_7'])
  assert.deepEqual(value.discoverySnapshot.orderedEntries, [discoveryEntry('mcp__jshook__tool_7')])
  // meta 带有序替换快照，render 剥掉（不泄回提示词）。
  const meta = definition.output.presentationMeta({}, value)
  assert.equal(meta.protocol, 'dsh-tool-search/v3')
  assert.deepEqual(meta.discoverySnapshot.orderedEntries, [discoveryEntry('mcp__jshook__tool_7')])
  const rendered = definition.output.render({}, value)
  assert.equal(JSON.parse(rendered[0].text).discoverySnapshot, undefined)
  assert.equal(JSON.parse(rendered[0].text).matches.length, 1)
  fixture.cleanup()
})

test('搜索工具：select 不存在时报 found:false 且不激活', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  const value = await fixture.registered.get('tool_search').execute({ query: 'select:mcp__jshook__ghost' }, { agent: fixture.agent })
  assert.equal(value.matches[0].found, false)
  assert.deepEqual(value.discoveredTools, [])
  assert.equal(value.discoveredCount, 0)
  fixture.cleanup()
})

test('搜索工具：零命中回执是配方而非断言，匹配规则只有一份真源', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  const definition = fixture.registered.get('tool_search')
  const value = await definition.execute({ query: 'zzz-no-such-thing' }, { agent: fixture.agent })
  assert.equal(value.matches.length, 0)
  // 失败不是终点：回执必须点名"抄名字用 select:"这条零翻译成本的路。
  assert.match(value.instruction, /select:<name>/)
  // 空结果 ≠ 能力不存在——这条防的是模型转头对用户谎称"没有这个能力"。
  assert.match(value.instruction, /does not prove the capability is absent/)
  // 规则只有**一份**真源：query 参数描述。两个断言各锁一半：
  // ① 失败回执必须逐字引用同一个措辞（否则模型在同一件事上收到两种说法）；
  // ② 常驻的工具描述不得再抄一遍——description 与 parameters 在同一次请求里同时可见，
  //    复制一份就是每个请求白烧 token。
  const rule = definition.parameters.properties.query.description.match(/For keyword queries[^.]*\./)?.[0]
  assert.ok(rule !== undefined, 'query 参数里没有匹配规则')
  assert.ok(value.instruction.includes(rule), '失败回执与 query 参数措辞不一致')
  assert.equal(definition.description.includes(rule), false, '工具描述重复了 query 参数里的规则')
  fixture.cleanup()
})

test('搜索工具：select 全未命中拿到的是**名字**回执——不是成功、也不是换关键词', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  const value = await fixture.registered.get('tool_search').execute({ query: 'select:ghost_one,ghost_two' }, { agent: fixture.agent })
  // 协议仍然要逐条告诉模型"这个名字不存在"——所以数组非空。
  assert.deepEqual(value.matches.map((match) => match.found), [false, false])
  // ① 不能说成"schema 齐了，直接调"：一个都没给。
  assert.doesNotMatch(value.instruction, /schemas are complete/)
  // ② 也不能当成关键词落空去叫它换词——那是把"形态错"诊成"词错"，方向相反。
  assert.doesNotMatch(value.instruction, /English keywords|restate the capability/)
  // ③ 要给出两条可执行动作：名字逐字匹配；抄来的名字不存在就改按能力搜。
  assert.match(value.instruction, /character for character/)
  assert.match(value.instruction, /switch to a capability search/)
  assert.match(value.instruction, /Do not repeat the same name/)
  fixture.cleanup()
})

test('搜索工具：点或空格连出来的名字能反拼回现有工具（这两个字符不可能出现在名字里）', async () => {
  // 宿主把工具名归一化成 [A-Za-z0-9_-]（mcp-client/src/tools.ts），所以 `.` 与空格不可能是名字的一部分
  // ⇒ 用它们拆分只有一种解释。这是"确定"，不是"在几种意思里挑一个"（R2）。
  for (const query of ['select:jshook.tool_1', 'select:jshook tool_1']) {
    const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
    const value = await fixture.registered.get('tool_search').execute({ query }, { agent: fixture.agent })
    assert.equal(value.matches.length, 1, `${query} 应该命中一条`)
    assert.equal(value.matches[0].name, 'mcp__jshook__tool_1', `${query} 应该反拼成真实全名`)
    fixture.cleanup()
  }
})

test('搜索工具：单下划线**不**反拼——它是合法名字字符，认了就是猜', async () => {
  // `repo_read_file` 可能是某台服务器上一张真叫这个名字的工具，也可能被拆成 repo + read_file。
  // 两种解释都成立 ⇒ 认了就是策略不是事实。宁可说"这个名字不在目录里"，让它按回执改路。
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  const value = await fixture.registered.get('tool_search').execute({ query: 'select:jshook_tool_1' }, { agent: fixture.agent })
  assert.deepEqual(value.matches, [{ name: 'jshook_tool_1', found: false }])
  fixture.cleanup()
})

test('搜索工具：拼出来的名字对不上现有工具时，绝不返回"最像的那个"', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  const value = await fixture.registered.get('tool_search').execute({ query: 'select:jshook.ghost' }, { agent: fixture.agent })
  assert.deepEqual(value.matches, [{ name: 'jshook.ghost', found: false }])
  fixture.cleanup()
})

test('搜索工具：select 部分命中仍拿成功回执——有东西可调，就不能说"没有这个名字"', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  const value = await fixture.registered.get('tool_search').execute({ query: 'select:tool_1,ghost' }, { agent: fixture.agent })
  // 一个裸名命中、一个不存在：协议两条都回报，回执必须按"有命中"处理。
  // 注意协议形状：**命中那条不带 `found` 字段**（只有缺失的才写 `found:false`），所以这里比名字
  // 与缺失标记，而不是比 `true`。
  assert.equal(value.matches.length, 2)
  assert.equal(value.matches[0].name, 'mcp__jshook__tool_1')
  assert.deepEqual(value.matches[1], { name: 'ghost', found: false })
  assert.match(value.instruction, /All returned schemas are complete/)
  assert.match(value.instruction, /found:false entries were not found/)
  assert.match(value.instruction, /Correct only those entries/)
  fixture.cleanup()
})

test('搜索工具：命中回执要求直接调用、不再重复搜索', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  const value = await fixture.registered.get('tool_search').execute({ query: 'select:mcp__jshook__tool_1' }, { agent: fixture.agent })
  assert.equal(value.matches.length, 1)
  assert.match(value.instruction, /Do not search again for the same capability/)
  fixture.cleanup()
})

test('守卫：未发现拒绝并附指引，搜索后放行', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  const guard = fixture.guards[0]
  const denial = guard({ name: 'mcp__jshook__tool_2', agent: fixture.agent })
  assert.equal(typeof denial, 'string')
  assert.ok(denial.includes('tool_search'))
  await fixture.registered.get('tool_search').execute({ query: 'tool number 2' }, { agent: fixture.agent })
  assert.equal(guard({ name: 'mcp__jshook__tool_2', agent: fixture.agent }), undefined)
  // 不是本机制管理的工具守卫不置词。
  assert.equal(guard({ name: 'Read', agent: fixture.agent }), undefined)
  // 无 agent 的执行不拦截（分类不了就不管）。
  assert.equal(guard({ name: 'mcp__jshook__tool_2' }), undefined)
  fixture.cleanup()
})

test('maxDiscovered 上限：无界发现被最旧淘汰', async () => {
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    // maxResults 2 时 maxDiscovered 下限被抬到 2；配 3 得到上限 3。
    config: { ...DEFER_CONFIG, maxResults: 2, maxDiscovered: 3 },
  })
  const tool = fixture.registered.get('tool_search')
  let value
  for (let index = 0; index < 5; index++) {
    value = await tool.execute({ query: `select:mcp__jshook__tool_${index}` }, { agent: fixture.agent })
  }
  assert.equal(value.discoveredCount, 3)
  assert.deepEqual(value.discoverySnapshot.orderedEntries.map(({ name }) => name), ['mcp__jshook__tool_2', 'mcp__jshook__tool_3', 'mcp__jshook__tool_4'])
  fixture.cleanup()
})

test('maxDiscovered 上限：单批 select 超过上限时不得淘汰本批', async () => {
  // 与上一条互补：上一条一次加一个名字（cap 正常生效），这条一次加 5 个（> cap=3）。
  // 淘汰下限必须抬到本批长度，否则本批靠前的名字在**同一条结果里**就被淘汰，
  // discoveredCount 会小于 discoveredTools.length，模型按 instruction 直调必被守卫拒。
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    config: { ...DEFER_CONFIG, maxResults: 2, maxDiscovered: 3 },
  })
  const tool = fixture.registered.get('tool_search')
  const batch = [0, 1, 2, 3, 4].map((index) => `mcp__jshook__tool_${index}`)
  const value = await tool.execute({ query: `select:${batch.join(',')}` }, { agent: fixture.agent })
  assert.equal(value.discoveredTools.length, batch.length)
  assert.equal(value.discoveredCount, batch.length, '本批不得被自己的上限淘汰')
  // 下一批命中按正常上限回落（淘汰最旧），上限仍然是"长期常驻"的护栏。
  // 6 个名字、cap 3 → 淘汰 3 个最旧的（tool_0..tool_2），剩下的照常存活。
  const after = await tool.execute({ query: 'select:mcp__jshook__tool_9' }, { agent: fixture.agent })
  assert.equal(after.discoveredCount, 3, '下一批按 cap 回落')
  assert.deepEqual(after.discoverySnapshot.orderedEntries.map(({ name }) => name), ['mcp__jshook__tool_3', 'mcp__jshook__tool_4', 'mcp__jshook__tool_9'])
  fixture.cleanup()
})

test('超额 select 后零命中保留整批快照，最早交付的工具仍可直调', async () => {
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    config: { ...DEFER_CONFIG, maxResults: 2, maxDiscovered: 2, extraProtection: 0 },
  })
  try {
    const tool = fixture.registered.get('tool_search')
    const batch = [0, 1, 2].map((index) => `mcp__jshook__tool_${index}`)
    const loaded = await tool.execute({ query: `select:${batch.join(',')}` }, { agent: fixture.agent })
    const miss = await tool.execute({ query: 'select:mcp__jshook__missing' }, { agent: fixture.agent })
    assert.equal(miss.matches[0].found, false)
    assert.equal(fixture.guards[0]({ name: batch[0], agent: fixture.agent }), undefined)
    assert.deepEqual(miss.discoverySnapshot, loaded.discoverySnapshot)
    assert.equal(miss.discoveredCount, batch.length)
  } finally {
    fixture.cleanup()
  }
})

const RETENTION_SCHEMAS = [
  ...Array.from({ length: 10 }, (_, index) => ({
    name: `mcp__alpha__a${index + 1}`,
    description: `Alpha operation ${index + 1}.`,
    parameters: { type: 'object', properties: { alpha: { type: 'string' } } },
  })),
  ...Array.from({ length: 10 }, (_, index) => ({
    name: `mcp__beta__b${index + 1}`,
    description: `Beta operation ${index + 1}.`,
    parameters: { type: 'object', properties: { beta: { type: 'string' } } },
  })),
  ...Array.from({ length: 4 }, (_, index) => ({
    name: `mcp__gamma__c${index + 1}`,
    description: `Gamma operation ${index + 1}.`,
    parameters: { type: 'object', properties: { gamma: { type: 'string' } } },
  })),
]
const RETENTION_CONFIG = {
  deferServers: ['alpha', 'beta', 'gamma'],
  serverNames: ['alpha', 'beta', 'gamma'],
  maxDiscovered: 20,
  extraProtection: 4,
}
const retentionNames = (prefix, count) => Array.from(
  { length: count },
  (_, index) => `mcp__${prefix === 'a' ? 'alpha' : prefix === 'b' ? 'beta' : 'gamma'}__${prefix}${index + 1}`,
)
const successfulUse = (fixture, name) => {
  const execution = { name, agent: fixture.agent }
  assert.equal(
    fixture.guards[0](execution),
    undefined,
    `${name} must be callable before the successful execution event`,
  )
  fixture.emit('tools/result', execution, { isError: false, content: [], meta: {} })
}

test('inventorySnapshot：基础/额外保护分离、基础超额保留、额外保护 0 明确关闭', async () => {
  const fixture = createFixture({
    schemas: RETENTION_SCHEMAS,
    config: { ...RETENTION_CONFIG, maxResults: 1, maxDiscovered: 2, extraProtection: 1 },
  })
  try {
    await fixture.cleanup.ready
    const cold = fixture.cleanup.inventorySnapshot(fixture.agent, { readOnly: true })
    assert.equal(cold.status, 'unknown')
    assert.equal(cold.reason, 'restore-pending')
    assert.equal(cold.base.items, null)
    const [a1, a2, a3] = retentionNames('a', 3)
    const [b1, b2] = retentionNames('b', 2)
    const search = fixture.registered.get('tool_search')
    const first = await search.execute({ query: `select:${a1},${a2},${a3}` }, { agent: fixture.agent })
    const identities = new Map(first.discoverySnapshot.orderedEntries.map((entry) => [entry.name, entry.identity]))

    assert.deepEqual(fixture.cleanup.inventorySnapshot(fixture.agent), {
      status: 'ready',
      base: {
        actual: 3,
        configured: 2,
        items: [a3, a2, a1].map((name) => ({ name, identity: identities.get(name) })),
      },
      protected: { actual: 0, configured: 1, enabled: true, items: [] },
    })

    successfulUse(fixture, a1)
    successfulUse(fixture, a2)
    successfulUse(fixture, a3)
    const second = await search.execute({ query: `select:${b1},${b2}` }, { agent: fixture.agent })
    for (const entry of second.discoverySnapshot.orderedEntries) identities.set(entry.name, entry.identity)
    const inventory = fixture.cleanup.inventorySnapshot(fixture.agent)
    assert.deepEqual(fixture.cleanup.inventorySnapshot(fixture.agent, { readOnly: true }), inventory)
    assert.equal(inventory.status, 'ready')
    assert.equal(inventory.base.actual, 3, '同批承诺可以合法超过基础配置数')
    assert.equal(inventory.base.configured, 2)
    assert.deepEqual(inventory.base.items.map(({ name }) => name).sort(), [a3, b1, b2].sort())
    assert.equal(inventory.base.items.at(-1).name, a3)
    for (const item of inventory.base.items) assert.equal(item.identity, identities.get(item.name))
    assert.deepEqual(inventory.protected, {
      actual: 1,
      configured: 1,
      enabled: true,
      items: [{ name: a2, identity: identities.get(a2) }],
    })
    assert.equal(JSON.stringify(inventory).includes('lastUsed'), false)
  } finally {
    await fixture.cleanup()
  }

  const disabled = createFixture({
    schemas: RETENTION_SCHEMAS,
    config: { ...RETENTION_CONFIG, maxResults: 1, maxDiscovered: 2, extraProtection: 0 },
  })
  try {
    await disabled.cleanup.ready
    const search = disabled.registered.get('tool_search')
    const selected = retentionNames('a', 1)[0]
    await search.execute({ query: `select:${selected}` }, { agent: disabled.agent })
    const inventory = disabled.cleanup.inventorySnapshot(disabled.agent)
    assert.equal(inventory.base.items[0].name, selected)
    assert.equal(typeof inventory.base.items[0].identity, 'string')
    assert.deepEqual(inventory.protected, { actual: 0, configured: 0, enabled: false, items: [] })
  } finally {
    await disabled.cleanup()
  }

  const unavailable = createFixture({
    schemas: RETENTION_SCHEMAS,
    config: { ...RETENTION_CONFIG, maxResults: 1, maxDiscovered: 2, extraProtection: 1 },
    throwOnSchemas: true,
  })
  try {
    await unavailable.cleanup.ready
    const inventory = unavailable.cleanup.inventorySnapshot(unavailable.agent)
    assert.equal(inventory.status, 'unknown')
    assert.equal(inventory.base.actual, null)
    assert.equal(inventory.base.items, null)
    assert.equal(inventory.protected.actual, null)
    assert.equal(inventory.protected.items, null)
  } finally {
    await unavailable.cleanup()
  }
})

test('retentionChanges：容量转移、保护重入/限额、资格失效与不可读边界', () => {
  const item = (name, identity = `id:${name}`) => ({ name, identity })
  const admitted = (...names) => new Map(names.map((name) => [name, `id:${name}`]))

  assert.deepEqual(retentionChanges(
    { base: [item('a'), item('b')], protected: [item('old')] },
    { base: [item('b'), item('added')], protected: [item('a'), item('old')] },
    admitted('a', 'b', 'added', 'old'),
    'search',
  ), [{ name: 'a', from: 'base', to: 'protected', reason: 'capacity' }])

  assert.deepEqual(retentionChanges(
    { base: [item('b')], protected: [item('a'), item('spent')] },
    { base: [item('b'), item('a')], protected: [] },
    admitted('a', 'b', 'spent'),
    'search',
  ), [
    { name: 'a', from: 'protected', to: 'base', reason: 'reentry' },
    { name: 'spent', from: 'protected', to: null, reason: 'protection-limit' },
  ])

  assert.deepEqual(retentionChanges(
    { base: [item('dropped')], protected: [] },
    { base: [], protected: [] },
    admitted('dropped'),
    'search',
  ), [{ name: 'dropped', from: 'base', to: null, reason: 'capacity' }])

  assert.deepEqual(retentionChanges(
    {
      base: [item('renamed', 'old-base-id')],
      protected: [item('revoked', 'old-protected-id')],
    },
    {
      base: [item('renamed', 'new-base-id')],
      protected: [],
    },
    new Map([['renamed', 'new-base-id']]),
    'reconcile',
  ), [
    { name: 'renamed', from: 'base', to: null, reason: 'eligibility-changed' },
    { name: 'revoked', from: 'protected', to: null, reason: 'eligibility-changed' },
  ])

  assert.deepEqual(retentionChanges(
    { base: [item('stale', 'expired-id')], protected: [item('stale-protected', 'expired-id')] },
    { base: [], protected: [] },
    new Map([['stale', 'replacement-id']]),
    'search',
  ), [
    { name: 'stale', from: 'base', to: null, reason: 'eligibility-changed' },
    { name: 'stale-protected', from: 'protected', to: null, reason: 'eligibility-changed' },
  ])

  const changes = retentionChanges(
    { base: [item('a')], protected: [] },
    { base: [item('a'), item('new')], protected: [] },
    admitted('a', 'new'),
    'search',
  )
  assert.deepEqual(changes, [])
  assert.equal(JSON.stringify(changes).includes('identity'), false)

  assert.equal(retentionChanges(null, { base: [], protected: [] }, admitted(), 'search'), null)
  assert.equal(retentionChanges({ base: [], protected: [] }, null, admitted(), 'search'), null)
  assert.equal(retentionChanges({ base: null, protected: [] }, { base: [], protected: [] }, admitted(), 'search'), null)
  assert.equal(retentionChanges({ base: [], protected: [] }, { base: [], protected: [] }, null, 'search'), null)
})

test('弹性保护：反复使用的 A1 在容量淘汰后仍可直接调用', async () => {
  const fixture = createFixture({ schemas: RETENTION_SCHEMAS, config: RETENTION_CONFIG })
  try {
    const search = fixture.registered.get('tool_search')
    const a = retentionNames('a', 10)
    const b = retentionNames('b', 10)
    await search.execute({ query: `select:${a.join(',')}` }, { agent: fixture.agent })
    successfulUse(fixture, a[0])
    await search.execute({ query: `select:${b.join(',')}` }, { agent: fixture.agent })
    successfulUse(fixture, a[0])
    const pressure = await search.execute({ query: 'select:mcp__gamma__c1' }, { agent: fixture.agent })
    assert.equal(
      fixture.guards[0]({ name: a[0], agent: fixture.agent }),
      undefined,
      'A1 was recently used and must not be the capacity victim',
    )
    assert.equal(pressure.discoveredCount, 21, 'one recently used tool should consume one elastic slot')
  } finally {
    fixture.cleanup()
  }
})

test('弹性保护：A2 稍后首次使用仍可调用，并在下一次容量淘汰时获得保护', async () => {
  const fixture = createFixture({ schemas: RETENTION_SCHEMAS, config: RETENTION_CONFIG })
  try {
    const search = fixture.registered.get('tool_search')
    const a = retentionNames('a', 10)
    const b = retentionNames('b', 10)
    await search.execute({ query: `select:${a.join(',')}` }, { agent: fixture.agent })
    successfulUse(fixture, a[0])
    await search.execute({ query: `select:${b.join(',')}` }, { agent: fixture.agent })
    successfulUse(fixture, a[0])
    successfulUse(fixture, a[1])
    await search.execute({ query: 'select:mcp__gamma__c1' }, { agent: fixture.agent })
    successfulUse(fixture, a[1])
    await search.execute({ query: 'select:mcp__gamma__c2' }, { agent: fixture.agent })
    assert.equal(
      fixture.guards[0]({ name: a[1], agent: fixture.agent }),
      undefined,
      'A2 was used before the second pressure event and must be protected too',
    )
  } finally {
    fixture.cleanup()
  }
})

test('弹性保护：并行调用都成功时各自留下使用证据，容量压力不会提前收回', async () => {
  const fixture = createFixture({ schemas: RETENTION_SCHEMAS, config: RETENTION_CONFIG })
  try {
    const search = fixture.registered.get('tool_search')
    const a = retentionNames('a', 10)
    const b = retentionNames('b', 10)
    await search.execute({ query: `select:${a.join(',')}` }, { agent: fixture.agent })
    const first = { name: a[0], agent: fixture.agent }
    const second = { name: a[1], agent: fixture.agent }
    assert.equal(fixture.guards[0](first), undefined)
    assert.equal(fixture.guards[0](second), undefined)
    fixture.emit('tools/result', first, { isError: false, content: [], meta: {} })
    fixture.emit('tools/result', second, { isError: false, content: [], meta: {} })
    await search.execute({ query: `select:${b.join(',')}` }, { agent: fixture.agent })
    await search.execute({ query: 'select:mcp__gamma__c1' }, { agent: fixture.agent })
    await search.execute({ query: 'select:mcp__gamma__c2' }, { agent: fixture.agent })
    assert.equal(fixture.guards[0](first), undefined)
    assert.equal(fixture.guards[0](second), undefined)
  } finally {
    fixture.cleanup()
  }
})

test('弹性保护：guard 放行和失败结果都不能制造近期使用证据', async () => {
  const fixture = createFixture({ schemas: RETENTION_SCHEMAS, config: RETENTION_CONFIG })
  try {
    const search = fixture.registered.get('tool_search')
    const a = retentionNames('a', 10)
    const b = retentionNames('b', 10)
    await search.execute({ query: `select:${a.join(',')}` }, { agent: fixture.agent })
    const execution = { name: a[0], agent: fixture.agent }
    assert.equal(fixture.guards[0](execution), undefined)
    fixture.emit('tools/result', execution, { isError: true, content: [], meta: {} })
    await search.execute({ query: `select:${b.join(',')}` }, { agent: fixture.agent })
    await search.execute({ query: 'select:mcp__gamma__c1' }, { agent: fixture.agent })
    assert.match(
      fixture.guards[0]({ name: a[0], agent: fixture.agent }) ?? '',
      /is deferred/,
      '失败调用不能因 guard 放行而获得额外保护',
    )
  } finally {
    fixture.cleanup()
  }
})

test('弹性保护：重装只恢复基础集合，额外保护不借恢复延续旧权限', async () => {
  const projections = fakeProjections()
  const fixture = createFixture({ schemas: RETENTION_SCHEMAS, config: RETENTION_CONFIG, projections })
  const a = retentionNames('a', 10)
  const b = retentionNames('b', 10)
  try {
    const search = fixture.registered.get('tool_search')
    const commitResult = async (query, seq) => {
      const value = await search.execute({ query }, { agent: fixture.agent })
      projections.commit(fixture.agent.session, toolResultEvent(search, value, seq))
      return value
    }
    await commitResult(`select:${a.join(',')}`, 1)
    successfulUse(fixture, a[0])
    await commitResult(`select:${b.join(',')}`, 2)
    await commitResult('select:mcp__gamma__c1', 3)
    assert.equal(fixture.guards[0]({ name: a[0], agent: fixture.agent }), undefined)
  } finally {
    fixture.cleanup()
  }

  const dispose = installToolSearchRuntime(fixture.ctx, RETENTION_CONFIG)
  try {
    await dispose.ready
    assert.match(
      fixture.guards[0]({ name: a[0], agent: fixture.agent }) ?? '',
      /is deferred/,
      '额外保护是运行期事实，重装后不得直接恢复',
    )
    const search = fixture.registered.get('tool_search')
    const rediscovered = await search.execute({ query: `select:${a[0]}` }, { agent: fixture.agent })
    assert.deepEqual(rediscovered.discoveredTools, [a[0]])
    assert.equal(fixture.guards[0]({ name: a[0], agent: fixture.agent }), undefined)
  } finally {
    await dispose()
  }
})

test('弹性保护：保护项重新进入基础集合且换出其他工具时，必须通知重新同步', async () => {
  let commits = 0
  const fixture = createFixture({
    schemas: RETENTION_SCHEMAS,
    config: {
      ...RETENTION_CONFIG,
      maxResults: 1,
      maxDiscovered: 2,
      onDiscoveryCommitted: () => { commits += 1 },
    },
  })
  try {
    const search = fixture.registered.get('tool_search')
    const [a1, a2, b1] = [
      retentionNames('a', 2)[0],
      retentionNames('a', 2)[1],
      retentionNames('b', 1)[0],
    ]
    await search.execute({ query: `select:${a1},${a2}` }, { agent: fixture.agent })
    successfulUse(fixture, a1)
    await search.execute({ query: `select:${b1}` }, { agent: fixture.agent })
    assert.equal(fixture.guards[0]({ name: a1, agent: fixture.agent }), undefined)

    commits = 0
    const reentered = await search.execute({ query: `select:${a1}` }, { agent: fixture.agent })
    assert.deepEqual(reentered.discoveredTools, [], '保护项重入基础集合不算新发现')
    assert.equal(commits, 1, '活跃集合变化必须触发重新同步，不能只看新增名单')
    assert.equal(fixture.visible(a1), true)
    assert.equal(fixture.visible(a2), false, '被换出基础集合的 a2 不能继续声明为可用')
    assert.equal(fixture.visible(b1), true)
  } finally {
    fixture.cleanup()
  }
})

test('额外保护关闭：失败调用仍按守卫放行刷新基础 LRU，与 v2.4.3 淘汰顺序一致', async () => {
  const fixture = createFixture({
    schemas: RETENTION_SCHEMAS,
    config: { ...RETENTION_CONFIG, maxResults: 1, maxDiscovered: 2, extraProtection: 0 },
  })
  try {
    const search = fixture.registered.get('tool_search')
    const a1 = retentionNames('a', 2)[0]
    const a2 = retentionNames('a', 2)[1]
    const b1 = retentionNames('b', 1)[0]
    await search.execute({ query: `select:${a1},${a2}` }, { agent: fixture.agent })
    const failed = { name: a2, agent: fixture.agent }
    assert.equal(fixture.guards[0](failed), undefined)
    fixture.emit('tools/result', failed, { isError: true, content: [], meta: {} })
    await search.execute({ query: `select:${b1}` }, { agent: fixture.agent })

    assert.match(fixture.guards[0]({ name: a2, agent: fixture.agent }) ?? '', /is deferred/)
    assert.equal(fixture.guards[0]({ name: a1, agent: fixture.agent }), undefined)
    assert.equal(fixture.guards[0]({ name: b1, agent: fixture.agent }), undefined)
  } finally {
    fixture.cleanup()
  }
})

test('同一步并行搜索各自交付的工具在下一步执行前全部可用', async () => {
  const fixture = createFixture({
    schemas: RETENTION_SCHEMAS,
    config: { ...RETENTION_CONFIG, maxResults: 1, maxDiscovered: 2, extraProtection: 0 },
  })
  try {
    const search = fixture.registered.get('tool_search')
    const step = { declarations: [fixture.registered.get('tool_search')] }
    const a1 = retentionNames('a', 2)[0]
    const a2 = retentionNames('a', 2)[1]
    const b1 = retentionNames('b', 1)[0]
    await search.execute({ query: `select:${a1},${a2}` }, { agent: fixture.agent, toolStep: step })
    await search.execute({ query: `select:${b1}` }, { agent: fixture.agent, toolStep: step })

    for (const name of [a1, a2, b1]) {
      assert.equal(fixture.guards[0]({ name, agent: fixture.agent }), undefined,
        `${name} 已在同一步交付，执行前不得被另一次并行搜索淘汰`)
    }
  } finally {
    fixture.cleanup()
  }
})

test('完整视图暂时不可读时，可证明身份的额外保护项仍由同一守卫规则放行', async () => {
  const fixture = createFixture({
    schemas: RETENTION_SCHEMAS,
    config: { ...RETENTION_CONFIG, maxResults: 1, maxDiscovered: 2, extraProtection: 1 },
  })
  const disposeProtectedDefinition = fixture.ctx.tools.register(toDefinition(RETENTION_SCHEMAS[0]))
  try {
    const search = fixture.registered.get('tool_search')
    const a = retentionNames('a', 2)
    const b1 = retentionNames('b', 1)[0]
    await search.execute({ query: `select:${a.join(',')}` }, { agent: fixture.agent })
    successfulUse(fixture, a[0])
    await search.execute({ query: `select:${b1}` }, { agent: fixture.agent })
    assert.equal(fixture.guards[0]({ name: a[0], agent: fixture.agent }), undefined)

    fixture.setFailSchemas(true)
    assert.equal(fixture.guards[0]({ name: a[0], agent: fixture.agent }), undefined,
      '完整目录不可读但按名字读取仍能证明身份时，保护项不能被降级守卫误拒')
  } finally {
    disposeProtectedDefinition()
    fixture.cleanup()
  }
})

test('弹性保护：失去当前目录资格的较新使用项不得挤掉仍然有效的保护项', async () => {
  const fixture = createFixture({
    schemas: RETENTION_SCHEMAS,
    config: { ...RETENTION_CONFIG, maxResults: 1, maxDiscovered: 2, extraProtection: 1 },
  })
  try {
    const search = fixture.registered.get('tool_search')
    const [a1, a2] = retentionNames('a', 2)
    const b1 = retentionNames('b', 1)[0]
    const c1 = retentionNames('c', 1)[0]
    await search.execute({ query: `select:${a1},${a2}` }, { agent: fixture.agent })
    successfulUse(fixture, a1)
    await search.execute({ query: `select:${c1}` }, { agent: fixture.agent })
    successfulUse(fixture, a2)
    assert.equal(fixture.guards[0]({ name: a1, agent: fixture.agent }), undefined)

    fixture.setSchemas(RETENTION_SCHEMAS.filter((schema) => schema.name !== a2))
    fixture.handlers.get('tools/change')()
    await search.execute({ query: `select:${b1}` }, { agent: fixture.agent })

    assert.equal(fixture.guards[0]({ name: a1, agent: fixture.agent }), undefined,
      'a2 已失去当前资格，较新的使用时间不能让它占据唯一的保护名额')
  } finally {
    fixture.cleanup()
  }
})

test('混合批次：本批返回的已发现工具不得被本次淘汰（守卫不得反口）', async () => {
  // 复现过的缺陷：cap=2，先加载 tool_0、tool_1；再 select:tool_0,tool_2 → tool_2 是新发现，
  // 触发淘汰，而旧实现只把「本批新增数」当保护下限，于是最旧的 tool_0 被当场淘汰。
  // 结果同一条结果里 instruction 写着"按名字直接调"，tool_0 一调就被守卫拒绝。
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: { ...DEFER_CONFIG, maxResults: 1, maxDiscovered: 2 } })
  try {
    const tool = fixture.registered.get('tool_search')
    await tool.execute({ query: 'select:mcp__jshook__tool_0' }, { agent: fixture.agent })
    await tool.execute({ query: 'select:mcp__jshook__tool_1' }, { agent: fixture.agent })
    const value = await tool.execute({ query: 'select:mcp__jshook__tool_0,mcp__jshook__tool_2' }, { agent: fixture.agent })
    assert.deepEqual(value.matches.map((match) => match.name), ['mcp__jshook__tool_0', 'mcp__jshook__tool_2'])
    for (const match of value.matches) {
      assert.equal(fixture.guards[0]({ name: match.name, agent: fixture.agent }), undefined,
        `${match.name} 刚在结果里返回过，必须可以直接调用`)
    }
  } finally {
    fixture.cleanup()
  }
})

test('混合超量批次：全部返回项可调用且本批保护按返回总数计算', { timeout: 60_000 }, async () => {
  const schemas = BIG_SCHEMAS.slice(0, 3)
  const fixture = createFixture({
    schemas,
    config: { ...DEFER_CONFIG, maxResults: 1, maxDiscovered: 2 },
  })
  try {
    const search = fixture.registered.get('tool_search')
    const names = schemas.map((schema) => schema.name)
    await search.execute({ query: `select:${names.slice(0, 2).join(',')}` }, { agent: fixture.agent })
    const result = await search.execute({ query: `select:${names.join(',')}` }, { agent: fixture.agent })
    assert.deepEqual(result.matches.map((match) => match.name), names)
    assert.deepEqual(result.discoveredTools, names.slice(2), '返回旧项不算重新发现')
    for (const match of result.matches) {
      assert.deepEqual(match.parameters, schemas.find((schema) => schema.name === match.name).parameters)
      assert.equal(fixture.guards[0]({ name: match.name, agent: fixture.agent }), undefined,
        `${match.name} 在混合超量结果里承诺可用，守卫不得收回`)
    }
    assert.equal(result.discoveredCount, result.matches.length, '保护下限是返回总数，不是新增数')
    assert.deepEqual(result.discoverySnapshot.orderedEntries.map(({ name }) => name), names)
    const visible = await assemble(fixture, { tools: schemas, sections: [] })
    for (const name of names) assert.ok(visible.tools.some((tool) => tool.name === name))
  } finally {
    fixture.cleanup()
  }
})


test('能力代价统计：A/B/A命中缓存时也必须对应本次真实输出', { timeout: 60_000 }, async () => {
  const schemas = [
    { name: 'edit', description: 'Edit an existing text file.', parameters: { type: 'object' } },
    { name: 'write', description: 'Create or completely replace an owned UTF-8 file with the provided content.', parameters: { type: 'object' } },
  ]
  const fixture = createFixture({ schemas, config: { policyFor: () => ({ entries: new Map(schemas.map((schema) => [schema.name, { policy: 'deferred' }])) }) } })
  const peer = { ...fixture.agent, session: { deriveMessages: () => [], snapshotEvents: () => [] } }
  try {
    const input = () => ({ tools: fixture.visibleSchemas(), sections: [] })
    const first = await assemble(fixture, input())
    const firstCue = first.sections.find((section) => section.name === 'tool-search:capabilities').text
    await fixture.registered.get('tool_search').execute({ query: 'select:edit' }, { agent: peer })
    const second = await assemble(fixture, input(), peer)
    const secondCue = second.sections.find((section) => section.name === 'tool-search:capabilities').text
    assert.equal(secondCue, firstCue, '能力线索基于全量受管集，发现不得改变字节')
    const again = await assemble(fixture, input())
    const cue = again.sections.find((section) => section.name === 'tool-search:capabilities').text
    const catalog = again.sections.find((section) => section.name === 'tool-search:catalog').text
    const facts = fixture.cleanup.catalog()
    assert.equal(cue, firstCue, 'A 命中的缓存必须仍是本次实际输出的线索')
    assert.equal(facts.capabilityChars, cue.length, '不能留下B的旧观测值')
    assert.equal(facts.discoveryChars, cue.length + catalog.length)
  } finally { fixture.cleanup() }
})

test('MCP用途例数：选够后不再读取将被丢弃的描述', { timeout: 60_000 }, () => {
  let reads = 0
  const names = ['first', 'second', 'third', 'fourth'].map((bare) => `mcp__s__${bare}`)
  const catalog = new Map(names.map((name) => [name, { name, get description() { reads++; return `Actual purpose for ${name}.` } }]))
  const cues = capabilityCues(catalog, { groups: [{ server: 's', names: names.map((name) => ({ name })) }], unattributed: [] })
  assert.equal(cues.count, 1, '均衡契约：无说明的每MCP至多1个example')
  assert.equal(reads, cues.count, '未展示描述不应该先付格式化代价')
  assert.ok(!cues.text.includes(names.at(-1)))
})

test('名字目录文案：限定本段names-only，不否认前置能力摘录', { timeout: 60_000 }, () => {
  const schema = { name: 'mcp__s__tool', description: 'Actual purpose.', parameters: { type: 'object' } }
  const catalog = new Map([[schema.name, schema]])
  for (const grouping of [undefined, { ownerOf: new Map([[schema.name, 's']]) }]) {
    const { text } = catalogSectionText(catalog, resolveRuntimeConfig(), grouping)
    assert.match(text, /names-only/i)
    assert.doesNotMatch(text, /neither descriptions nor parameter schemas are loaded/i)
    assert.ok(!text.includes(schema.description), '名字行仍不得变用途行')
  }
})

test('晚连服务器：工具后出现，下一次可见性判定里就被接管（无窗口）', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  assert.equal(fixture.visible('mcp__jshook__late'), true, '还不存在的工具谈不上被延迟')
  fixture.setSchemas([...BIG_SCHEMAS, { name: 'mcp__jshook__late', description: 'late arrival', parameters: null }])
  // 0.3：可见性按**候选集**算，所以晚到的工具在下一次判定里立刻受策略管，不需要等一次组装。
  assert.equal(fixture.visible('mcp__jshook__late'), false)
  fixture.cleanup()
})

test('resume：派生消息里的旧名字缺少定义身份，不能直接恢复发现权限', async () => {
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'go' }] },
    {
      role: 'tool',
      toolCallId: 'c1',
      isError: false,
      source: { kind: 'tool', callId: 'c1' },
      content: [{ type: 'text', text: JSON.stringify({ protocol: 'dsh-tool-search/v1', discoveredTools: ['mcp__jshook__tool_5'] }) }],
    },
  ]
  const fixture = createFixture({ schemas: BIG_SCHEMAS, messages, config: DEFER_CONFIG })
  const assembly = { tools: [{ name: 'Read' }, ...BIG_SCHEMAS.map((schema) => ({ name: schema.name }))], sections: [] }
  await assemble(fixture, assembly)
  assert.equal(fixture.visible('mcp__jshook__tool_5'), false, '旧名字不能证明当前同名定义仍是当初加载的契约')
  fixture.cleanup()
})

test('agent-less 执行：显式失败，不静默', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  await assert.rejects(
    fixture.registered.get('tool_search').execute({ query: 'browser' }, {}),
    /agent-scoped/,
  )
  fixture.cleanup()
})

test('活配置：deferServers 函数形态，开关变化即生效（不重装）', async () => {
  let deferred = ['jshook']
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    config: { deferServers: () => deferred, serverNames: () => ['jshook'] },
  })
  const assembly = { tools: [{ name: 'Read' }, { name: 'mcp__jshook__tool_0' }], sections: [] }
  // 开着：tool_0 不可见（不会进声明）。
  await assemble(fixture, assembly)
  assert.equal(fixture.visible('mcp__jshook__tool_0'), false)
  // 用户关掉开关：下一次判定读到新配置，零重装。
  deferred = []
  await assemble(fixture, assembly)
  assert.equal(fixture.visible('mcp__jshook__tool_0'), true)
  // 再打开：重新接管。
  deferred = ['jshook']
  await assemble(fixture, assembly)
  assert.equal(fixture.visible('mcp__jshook__tool_0'), false)
  fixture.cleanup()
})

test('viewRevision: stem 开关必须进 revision，否则翻转开关视图不重建', () => {
  // stem 改变的是 documentTokens/nameTokens 的切分结果，直接影响目录与排序。
  // 若它不进 revision，viewCache 会认为"没变化"而继续用旧视图——开关翻转静默失效。
  const schemas = [{ name: 'mcp__jshook__tool_0', description: 'a tool', parameters: null }]
  const base = resolveRuntimeConfig({ deferServers: ['jshook'], serverNames: ['jshook'] })
  const on = { ...base, stem: true }
  const off = { ...base, stem: false }
  assert.notEqual(viewRevision(schemas, on), viewRevision(schemas, off), 'stem 不同 → revision 必须不同')
  assert.equal(viewRevision(schemas, on), viewRevision(schemas, { ...base, stem: true }), '同开关 → revision 仍须相同（缓存有效）')
})

test('resolveRuntimeConfig: stem 缺省开、显式 false 能关掉', () => {
  assert.equal(resolveRuntimeConfig().stem, true, '缺省开：两个真实工具集实测零误伤')
  assert.equal(resolveRuntimeConfig({ stem: false }).stem, false, '显式 false 必须能关（Harman 1991 证明某些语料无收益）')
  assert.equal(resolveRuntimeConfig({ stem: true }).stem, true)
})

test('视图按 revision 缓存：配置与工具都不变时不重建，描述变了才重建', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  const assembly = { tools: [{ name: 'Read' }, { name: 'mcp__jshook__tool_0' }], sections: [] }
  const first = await assemble(fixture, assembly)
  const second = await assemble(fixture, assembly)
  assert.equal(first.sections.at(-1).text, second.sections.at(-1).text, '库存不变则目录字节稳定')
  // 描述变了（同名、内容不同）→ revision 必须变。目录**看起来**不会变（目录只有名字），
  // 但搜索索引吃的是全文——不重建就意味着新描述永远搜不到。所以这条改成观测搜索，
  // 而不是再去看目录文本（那正是放弃用途清单之后失去的观测量）。
  fixture.setSchemas(BIG_SCHEMAS.map((s) => (s.name === 'mcp__jshook__tool_0' ? { ...s, description: 'EDITED capability word' } : s)))
  const hit = await fixture.registered.get('tool_search').execute({ query: 'EDITED' }, { agent: fixture.agent })
  assert.ok(JSON.stringify(hit).includes('mcp__jshook__tool_0'), '描述变化必须被 revision 捕捉：新词要能搜到')
  fixture.cleanup()
})

// ── C2：参数可配之后的两条机制级依据 ────────────────────────────────────
//
// 用户改参数时，落地方式有两种：(a) 把三个上限做成"活值 getter"，只改内存；(b) **用新配置
// 重装**运行时。选 (b) 的理由就是下面第一条用例：`max_results` 的**取值范围与默认值写在工具
// 定义里**（模型可见文案），而工具定义只在注册那一刻生成一次。(a) 会让模型看到"上限 10"
// 而实际允许 25 —— 正是本项目最不能接受的那种"看起来生效了"。(b) 的代价是重装，所以第二条
// 用例钉住"重装不丢已发现集"，让代价可接受。

test('C2：maxResults 写在工具定义里 —— 换配置必须重新注册，否则模型看到的上限是假的', () => {
  const first = createFixture({ schemas: BIG_SCHEMAS, config: { ...DEFER_CONFIG, maxResults: 10 } })
  const before = first.registered.get('tool_search').parameters.properties.max_results.description
  assert.match(before, /\(1-10\)/, '默认上限必须写进参数描述：这是模型据以决定 max_results 的唯一依据')
  assert.match(before, /defaults to 10/)
  first.cleanup()
  const second = createFixture({ schemas: BIG_SCHEMAS, config: { ...DEFER_CONFIG, maxResults: 25 } })
  const after = second.registered.get('tool_search').parameters.properties.max_results.description
  assert.match(after, /\(1-25\)/, '新配置必须出现在新注册的工具定义里')
  assert.match(after, /defaults to 25/)
  second.cleanup()
})

test('C2：换参数重装运行时后，已发现集从会话投影恢复（不逼模型重搜，守卫也不反口）', async () => {
  const projections = fakeProjections()
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG, projections })
  const assembly = { tools: [{ name: 'Read' }, ...BIG_SCHEMAS.map((schema) => ({ name: schema.name })), { name: 'tool_search' }], sections: [] }
  const tool = fixture.registered.get('tool_search')
  const value = await tool.execute({ query: 'select:mcp__jshook__tool_3' }, { agent: fixture.agent })
  // 宿主把这次结果提交给会话投影（native 路径：tool/result 事件的 content 就是 render 文本）。
  projections.commit(fixture.agent.session, toolResultEvent(tool, value))
  assert.equal(fixture.guards[0]({ name: 'mcp__jshook__tool_3', agent: fixture.agent }), undefined, '前置：发现后放行')

  // 换参数 = 拆掉旧装配、用新配置重装（宿主侧由 updateToolSearchSettings 触发）。
  fixture.cleanup()
  assert.equal(fixture.registered.size, 0, '前置：旧装配已完全拆除')
  const dispose = installToolSearchRuntime(fixture.ctx, { ...DEFER_CONFIG, maxResults: 25 })
  try {
    // 1) 已发现集恢复：守卫放行，而不只是"新装了一份空的"。
    assert.equal(fixture.guards.length, 1)
    assert.equal(
      fixture.guards[0]({ name: 'mcp__jshook__tool_3', agent: fixture.agent }),
      undefined,
      '重装后已发现的工具仍须放行（否则模型刚加载的工具会突然被拒）',
    )
    // 2) 目录里同样不再列它（D = managed − discovered 在重装后依然成立）。
    const result = await assemble(fixture, assembly)
    assert.ok(result.tools.some((entry) => entry.name === 'mcp__jshook__tool_3'), '已发现工具必须在可见集里')
    const catalog = result.sections.find((section) => section.name === 'tool-search:catalog')
    assert.doesNotMatch(catalog.text, /mcp__jshook__tool_3/, '已发现的工具不得继续留在目录里')
  } finally {
    dispose()
  }
})


// ── C 档：目录被预算截断时必须对人可见（模型能看到数量，但运维看不到）──

test('目录被预算截断时记一次日志，同一 revision 不刷屏', async () => {
  const warns = []
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    config: { ...DEFER_CONFIG, maxCatalogChars: 120 },
    logger: { warn: (message) => warns.push(message), error: () => {} },
  })
  // 只看"截断"这一类日志：同一 ctx 上还有 probeHost 的能力探测告警，与本节无关。
  const truncationWarns = () => warns.filter((message) => String(message).includes('未列出'))
  try {
    const assembly = { tools: [], sections: [] }
    const text = (await assemble(fixture, assembly)).sections
      .find((section) => section.name === 'tool-search:catalog').text
    assert.ok(text.includes('not listed'), '前提自检：这一版真的被截断了')
    assert.equal(truncationWarns().length, 1, '截断必须记账')
    assert.ok(String(truncationWarns()[0]).includes('maxCatalogChars'), '日志要带上当前预算，用户才知道调哪个')
    // 被砍掉的名字**不在目录里** ⇒ 模型不知道它，`select:` 无从写起。日志不得声称"仍能用 select: 搜到"
    // （同一条错误说法在界面文案里已经纠正过，这里曾经漏改）。
    assert.doesNotMatch(String(truncationWarns()[0]), /仍可[^；]*select:/, '不得声称被砍掉的名字仍能用 select: 取到')
    assert.match(String(truncationWarns()[0]), /不能用 select: 精确取/, '要说出真实代价：名字不在目录里就不知道')

    // 同一份库存再组装：按 revision 去重，不许每条装配都记一次。
    await assemble(fixture, assembly)
    assert.equal(truncationWarns().length, 1, '同一 revision 只记一次')
  } finally {
    fixture.cleanup()
  }
})

test('目录没被截断时不留截断日志', async () => {
  const warns = []
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    config: DEFER_CONFIG,
    logger: { warn: (message) => warns.push(message), error: () => {} },
  })
  try {
    await assemble(fixture, { tools: [], sections: [] })
    assert.deepEqual(warns.filter((message) => String(message).includes('未列出')), [], '预算够用时不该有截断日志')
  } finally {
    fixture.cleanup()
  }
})

// ── 分层返回：尾部候选只列名字（省上下文但不丢召回）────────────────────────
//
// 20 个工具、maxResults 默认 10：前 10 条给完整 schema 并加载，余下只出现在 alsoMatching，
// 一句话都不加载。三条不变量：① 不进发现集；② 守卫照旧拒；③ `select:` 取到后才可用。

test('alsoMatching：尾部候选只给名字与用途，不加载、不进发现集', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    const value = await fixture.registered.get('tool_search').execute({ query: 'browser work' }, { agent: fixture.agent })
    assert.equal(value.matches.length, 10, '前 10 条照旧给完整 schema')
    assert.equal(value.discoveredTools.length, 10)
    // 20 条全命中 → 尾部 8 条（MORE_MATCH_LIMIT），只给 name + purpose。
    assert.equal(value.alsoMatching.length, 8)
    const loaded = new Set(value.matches.map((match) => match.name))
    for (const entry of value.alsoMatching) {
      assert.equal(loaded.has(entry.name), false, '尾部候选不得重复出现在 matches 里')
      assert.equal(value.discoveredTools.includes(entry.name), false, '尾部候选不是本次新发现')
      assert.equal(value.discoverySnapshot.orderedEntries.some(({ name }) => name === entry.name), false, '尾部候选不进发现集')
      assert.equal(Object.hasOwn(entry, 'parameters'), false, '尾部候选不给 schema')
      assert.equal(Object.hasOwn(entry, 'signature'), false, '尾部候选不给签名')
      assert.ok(typeof entry.purpose === 'string' || entry.purpose === null)
    }
    // 说清它未加载：否则模型会以为"这些也能直接调"，而守卫会拒——自相矛盾。
    assert.match(value.instruction, /alsoMatching/)
    assert.match(value.instruction, /not loaded/i)
    assert.match(value.instruction, /select:/)
    // 守卫照旧拒绝尾部候选（这正是"说清了"的证明）。
    for (const entry of value.alsoMatching) {
      assert.match(fixture.guards[0]({ name: entry.name, agent: fixture.agent }) ?? '', /deferred/)
    }
    // 取到之后才可用。
    const picked = value.alsoMatching[0].name
    const loadedValue = await fixture.registered.get('tool_search').execute({ query: `select:${picked}` }, { agent: fixture.agent })
    assert.equal(loadedValue.matches[0].name, picked)
    assert.equal(fixture.guards[0]({ name: picked, agent: fixture.agent }), undefined)
  } finally {
    fixture.cleanup()
  }
})

test('alsoMatching：select 形态没有尾部候选；没有多出来的命中时字段不出现', async () => {
  // 用三条描述互不重叠的夹具：`alpha` 只命中一条 ⇒ 没有尾部候选，
  // 于是这个字段**整个不出现**（空数组会变成"有一个空的候选列表"这样一条假事实）。
  const schemas = [
    { name: 'mcp__jshook__alpha', description: 'handles alpha packets', parameters: null },
    { name: 'mcp__jshook__beta', description: 'handles beta packets', parameters: null },
    { name: 'mcp__jshook__gamma', description: 'handles gamma packets', parameters: null },
  ]
  const fixture = createFixture({ schemas, config: DEFER_CONFIG })
  try {
    const search = fixture.registered.get('tool_search')
    const selected = await search.execute({ query: 'select:mcp__jshook__alpha' }, { agent: fixture.agent })
    assert.equal(Object.hasOwn(selected, 'alsoMatching'), false, 'select 按名字取，没有"尾部"这个概念')
    const narrow = await search.execute({ query: 'alpha' }, { agent: fixture.agent })
    assert.equal(narrow.matches.length, 1, '前提自检：这条查询只命中一个工具')
    assert.equal(Object.hasOwn(narrow, 'alsoMatching'), false)
  } finally {
    fixture.cleanup()
  }
})

test('alsoMatching：已发现的工具不进尾部候选（不把已加载的说成未加载）', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: { ...DEFER_CONFIG, maxResults: 3 } })
  try {
    const search = fixture.registered.get('tool_search')
    const first = await search.execute({ query: 'browser work' }, { agent: fixture.agent })
    assert.equal(first.matches.length, 3)
    assert.ok(first.alsoMatching.length > 0)
    // 把第一批只加载了 3 个；第二次再查同一句话，已发现的 3 个不得出现在尾部候选里。
    const second = await search.execute({ query: 'browser work' }, { agent: fixture.agent })
    const discovered = new Set(second.discoverySnapshot.orderedEntries.map(({ name }) => name))
    for (const entry of second.alsoMatching ?? []) {
      assert.equal(discovered.has(entry.name), false, `${entry.name} 已加载，不得出现在 alsoMatching`)
    }
  } finally {
    fixture.cleanup()
  }
})

test('browse 真实入口只读分页，过期游标保留过滤条件重开且不改发现状态', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    const search = fixture.registered.get('tool_search')
    const first = await search.execute(
      { mode: 'browse', query: 'browser work', server: 'jshook', max_results: 2 },
      { agent: fixture.agent },
    )
    assert.equal(first.mode, 'browse')
    assert.equal(first.entries.length, 2)
    assert.equal(first.total, BIG_SCHEMAS.length)
    assert.ok(first.nextCursor)
    assert.equal(first.entries.some((entry) => 'parameters' in entry), false)
    assert.equal(Object.hasOwn(first, 'discoverySnapshot'), false)
    assert.equal(fixture.nativeDeferral().deferred.size, BIG_SCHEMAS.length, '只读浏览不能增加发现或释放限制')

    const second = await search.execute(
      { mode: 'browse', query: 'browser work', server: 'jshook', max_results: 2, cursor: first.nextCursor },
      { agent: fixture.agent },
    )
    assert.equal(second.entries.length, 2)
    assert.equal(new Set([...first.entries, ...second.entries].map((entry) => entry.name)).size, 4)
    assert.equal(fixture.nativeDeferral().deferred.size, BIG_SCHEMAS.length)

    fixture.setSchemas(BIG_SCHEMAS.map((schema, index) => (
      index === 0 ? { ...schema, description: 'browser work changed' } : schema
    )))
    await assert.rejects(
      search.execute(
        { mode: 'browse', query: 'browser work', server: 'jshook', cursor: first.nextCursor },
        { agent: fixture.agent },
      ),
      /restart mode="browse" without cursor, keeping the same query\/server filters/,
    )
    assert.equal(fixture.nativeDeferral().deferred.size, BIG_SCHEMAS.length, '过期分页错误也不得产生加载副作用')
  } finally {
    fixture.cleanup()
  }
})

// ── select 落空：只读近名候选 ─────────────────────────────────────────────

test('nearMatches：select 拼错时给只读近名候选，但不加载、不改发现集', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    const value = await fixture.registered.get('tool_search').execute({ query: 'select:jshook_tool_1' }, { agent: fixture.agent })
    // 协议本体不变：matches 仍是那条 found:false 的标记（既有断言按它钉住"单下划线不反拼"）。
    assert.deepEqual(value.matches, [{ name: 'jshook_tool_1', found: false }])
    assert.deepEqual(value.discoveredTools, [])
    // 候选挂在顶层、随每条未命中给出 requested，模型才知道是谁的建议。
    assert.equal(value.nearMatches.length, 1)
    assert.equal(value.nearMatches[0].requested, 'jshook_tool_1')
    assert.ok(value.nearMatches[0].candidates.length > 0)
    for (const candidate of value.nearMatches[0].candidates) {
      assert.equal(Object.hasOwn(candidate, 'parameters'), false, '近名候选只给名字与用途')
      assert.match(fixture.guards[0]({ name: candidate.name, agent: fixture.agent }) ?? '', /deferred/, '近名候选没有被加载')
    }
    assert.match(value.instruction, /nearMatches/)
    assert.match(value.instruction, /character for character/, '既有"逐字复制"的说法必须还在')
  } finally {
    fixture.cleanup()
  }
})

test('nearMatches：一个字都不重合时不出现该字段（绝不返回"最像的那个"）', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    const value = await fixture.registered.get('tool_search').execute({ query: 'select:zzzz_nothing' }, { agent: fixture.agent })
    assert.deepEqual(value.matches, [{ name: 'zzzz_nothing', found: false }])
    assert.equal(Object.hasOwn(value, 'nearMatches'), false)
    assert.doesNotMatch(value.instruction, /nearMatches/)
  } finally {
    fixture.cleanup()
  }
})

test('无效查询分开诊断：空 select 与过滤后无意图的后缀都不加载整批定义', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    const search = fixture.registered.get('tool_search')
    for (const query of ['select:', 'select: , ,', 'select:,,']) {
      const value = await search.execute({ query }, { agent: fixture.agent })
      assert.equal(value.matches.length, 0, query)
      assert.deepEqual(value.discoveredTools, [], '空 select 不得提交发现')
      assert.match(value.instruction, /needs at least one exact name/)
      assert.match(value.instruction, /select:<name>/)
      assert.doesNotMatch(value.instruction, /That exact name is not in the catalog/)
    }
    for (const query of ['+jshook !!!', '+jshook the tool']) {
      const value = await search.execute({ query }, { agent: fixture.agent })
      assert.equal(value.matches.length, 0, query)
      assert.deepEqual(value.discoveredTools, [], '非空后缀被过滤空后不得退化成整台服务器')
      assert.equal(fixture.visible('mcp__jshook__tool_0'), false)
      assert.match(value.instruction, /contains no searchable action or object words/)
      assert.match(value.instruction, /mode="browse"/)
      assert.match(value.instruction, /server="<exact server>"/)
    }
    const sourceOnly = await search.execute({ query: '+jshook' }, { agent: fixture.agent })
    assert.equal(sourceOnly.matches.length, 10, '只写 +server 是明确的来源请求，仍保持原行为')
    assert.equal(sourceOnly.discoveredTools.length, 10)
  } finally {
    fixture.cleanup()
  }
})

test('参数错误按工具声明拒绝，且不产生发现副作用', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    const search = fixture.registered.get('tool_search')
    for (const max_results of [0, 11, 1.5, '2', true, null]) {
      await assert.rejects(
        search.execute({ query: 'browser', max_results }, { agent: fixture.agent }),
        /max_results must be an integer between 1 and 10/,
      )
    }
    await assert.rejects(
      search.execute({ query: 42 }, { agent: fixture.agent }),
      /query must be a string for search mode/,
    )
    assert.equal(fixture.nativeDeferral().deferred.size, BIG_SCHEMAS.length, '拒绝参数不得提交发现')
  } finally {
    fixture.cleanup()
  }
})

test('同名异源 select 返回全部真实定义并解释歧义；已加载近名不再被说成未加载', async () => {
  const schemas = [
    { name: 'mcp__alpha__lookup', description: 'Look up records on alpha.', parameters: { type: 'object', properties: { record: { type: 'string' } } } },
    { name: 'mcp__beta__lookup', description: 'Look up records on beta.', parameters: { type: 'object', properties: { record: { type: 'string' } } } },
    { name: 'mcp__alpha__lookup_store', description: 'Store a lookup record.', parameters: { type: 'object' } },
  ]
  const fixture = createFixture({
    schemas,
    config: { deferServers: ['alpha', 'beta'], serverNames: ['alpha', 'beta'], maxResults: 1 },
  })
  try {
    const search = fixture.registered.get('tool_search')
    const ambiguous = await search.execute({ query: 'select:lookup' }, { agent: fixture.agent })
    assert.deepEqual(ambiguous.matches.map((match) => match.name), ['mcp__alpha__lookup', 'mcp__beta__lookup'])
    assert.equal(ambiguous.matches.some((match) => 'requested' in match), false, '内部请求映射不进入模型协议')
    assert.deepEqual(ambiguous.discoveredTools, ['mcp__alpha__lookup', 'mcp__beta__lookup'])
    assert.match(ambiguous.instruction, /matched multiple sources/)
    assert.match(ambiguous.instruction, /full exact name/)

    const miss = await search.execute({ query: 'select:lookup_missing' }, { agent: fixture.agent })
    assert.equal(miss.matches[0].found, false)
    assert.deepEqual(miss.nearMatches[0].candidates.map((candidate) => candidate.name), ['mcp__alpha__lookup_store'])
    assert.match(miss.instruction, /not loaded/)
  } finally {
    fixture.cleanup()
  }
})

test('PTC 可选签名渲染失败不把已加载工具变成调用失败', async () => {
  const failingRenderer = {
    ...rendererModule,
    jsonSchemaToTs: () => { throw new Error('type renderer exploded') },
  }
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    config: DEFER_CONFIG,
    ptcRuntime: PTC_RUNTIME,
    loaderModule: failingRenderer,
  })
  try {
    const toolStep = { agent: fixture.agent, declarations: [{ name: 'run_code' }] }
    const value = await fixture.registered.get('tool_search').execute(
      { query: 'select:mcp__jshook__tool_3' },
      { agent: fixture.agent, toolStep },
    )
    assert.equal(value.matches[0].name, 'mcp__jshook__tool_3')
    assert.deepEqual(value.matches[0].parameters, BIG_SCHEMAS[3].parameters)
    assert.equal('signature' in value.matches[0], false)
    assert.deepEqual(value.discoveredTools, ['mcp__jshook__tool_3'])
    assert.equal(fixture.guards[0]({ name: 'mcp__jshook__tool_3', agent: fixture.agent }), undefined)
    assert.ok(fixture.cleanup.status().diagnostics.some((event) => event.code === 'SIGNATURE_RENDER_FAILED'))
  } finally {
    fixture.cleanup()
  }
})

test('整名精确证据只完整加载对应定义，其余排名保持轻量候选覆盖', async () => {
  const exact = {
    name: 'mcp__records__search_records',
    description: 'Search records.',
    parameters: { type: 'object', properties: { query: { type: 'string' } } },
  }
  const others = Array.from({ length: 15 }, (_, index) => ({
    name: `mcp__records__variant_${index}`,
    description: `Search records variant ${index} with a large repeated schema.`,
    parameters: {
      type: 'object',
      properties: {
        ['field_' + index]: { type: 'string', description: 'x'.repeat(800) },
      },
    },
  }))
  const fixture = createFixture({
    schemas: [exact, ...others],
    config: { deferServers: ['records'], serverNames: ['records'] },
  })
  try {
    const value = await fixture.registered.get('tool_search').execute(
      { query: 'search_records' },
      { agent: fixture.agent },
    )
    assert.deepEqual(value.matches.map((match) => match.name), [exact.name])
    assert.deepEqual(value.discoveredTools, [exact.name])
    const candidates = value.alsoMatching ?? []
    assert.equal(value.matches.length + candidates.length, 16, '候选覆盖不因精准加载而丢失')
    assert.ok(candidates.every((candidate) => !('parameters' in candidate)))
    for (const candidate of candidates) assert.match(fixture.guards[0]({ name: candidate.name, agent: fixture.agent }) ?? '', /deferred/)
    assert.equal(JSON.stringify(value).length < JSON.stringify(others).length, true, '完整 schema 开销不得随无关候选增长')
  } finally {
    fixture.cleanup()
  }
})

test('同名工具移除后以新契约注册，旧发现不得放行新定义', async () => {
  const name = 'mcp__jshook__tool_3'
  const oldSchema = BIG_SCHEMAS[3]
  const replacement = {
    ...oldSchema,
    parameters: { type: 'object', properties: { slug: { type: 'number' } }, required: ['slug'] },
  }
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    const search = fixture.registered.get('tool_search')
    await search.execute({ query: `select:${name}` }, { agent: fixture.agent })
    assert.equal(fixture.visible(name), true)

    fixture.setSchemas(BIG_SCHEMAS.filter((schema) => schema.name !== name))
    fixture.handlers.get('tools/change')()
    fixture.setSchemas(BIG_SCHEMAS.map((schema) => (schema.name === name ? replacement : schema)))
    fixture.handlers.get('tools/change')()

    assert.equal(fixture.nativeDeferral().deferred.has(name), true, '新契约必须重新按未发现隐藏')
    assert.match(fixture.guards[0]({ name, agent: fixture.agent }) ?? '', /deferred/)
    const loaded = await search.execute({ query: `select:${name}` }, { agent: fixture.agent })
    assert.deepEqual(loaded.matches[0].parameters, replacement.parameters)
    assert.equal(fixture.guards[0]({ name, agent: fixture.agent }), undefined)
  } finally {
    fixture.cleanup()
  }
})

test('视图暂时不可读时，guard 用当前定义证明身份，并拒绝同名新契约', async () => {
  const name = 'mcp__jshook__dynamic'
  const oldDefinition = {
    ...toDefinition(BIG_SCHEMAS[3]),
    name,
    description: 'Current contract.',
    parameters: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
  }
  const replacement = {
    ...oldDefinition,
    parameters: { type: 'object', properties: { slug: { type: 'number' } }, required: ['slug'] },
  }
  const fixture = createFixture({ schemas: [BIG_SCHEMAS[0]], config: DEFER_CONFIG })
  try {
    const disposeOld = fixture.ctx.tools.register(oldDefinition)
    const search = fixture.registered.get('tool_search')
    await search.execute({ query: `select:${name}` }, { agent: fixture.agent })
    fixture.setFailSchemas(true)

    assert.equal(fixture.guards[0]({ name, agent: fixture.agent }), undefined,
      '当前定义身份与已发现记录一致时仍可调用')

    disposeOld()
    fixture.ctx.tools.register(replacement)
    assert.match(fixture.guards[0]({ name, agent: fixture.agent }) ?? '', /is deferred/,
      '视图不可读也不能用旧发现放行同名新契约')
  } finally {
    fixture.cleanup()
  }
})

test('同契约重连保留单项发现，其他定义的发现状态不因单项替换被清空', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    const search = fixture.registered.get('tool_search')
    await search.execute({
      query: 'select:mcp__jshook__tool_3,mcp__jshook__tool_4',
    }, { agent: fixture.agent })
    const replacement = {
      ...BIG_SCHEMAS[3],
      parameters: { type: 'object', properties: { changed: { type: 'boolean' } } },
    }
    fixture.setSchemas(BIG_SCHEMAS.map((schema) => (
      schema.name === 'mcp__jshook__tool_3' ? replacement : { ...schema }
    )))
    fixture.handlers.get('tools/change')()

    assert.match(fixture.guards[0]({ name: 'mcp__jshook__tool_3', agent: fixture.agent }) ?? '', /deferred/)
    assert.equal(fixture.guards[0]({ name: 'mcp__jshook__tool_4', agent: fixture.agent }), undefined)
    const deferral = fixture.nativeDeferral()
    assert.equal(deferral.deferred.has('mcp__jshook__tool_3'), true)
    assert.equal(deferral.deferred.has('mcp__jshook__tool_4'), false)
  } finally {
    fixture.cleanup()
  }
})

test('失效身份在配额与回执中立即移除，不占用 LRU 或 discoveredCount', async () => {
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    config: { ...DEFER_CONFIG, maxResults: 1, maxDiscovered: 3 },
  })
  try {
    const search = fixture.registered.get('tool_search')
    await search.execute({
      query: 'select:mcp__jshook__tool_0,mcp__jshook__tool_1,mcp__jshook__tool_2',
    }, { agent: fixture.agent })
    fixture.setSchemas(BIG_SCHEMAS.map((schema) => (
      schema.name === 'mcp__jshook__tool_1' || schema.name === 'mcp__jshook__tool_2'
        ? { ...schema, parameters: { type: 'object', properties: { replacement: { type: 'boolean' } } } }
        : schema
    )))
    fixture.handlers.get('tools/change')()
    const value = await search.execute({ query: 'select:mcp__jshook__tool_3' }, { agent: fixture.agent })
    const names = value.discoverySnapshot.orderedEntries.map(({ name }) => name)
    assert.deepEqual(names, ['mcp__jshook__tool_0', 'mcp__jshook__tool_3'])
    assert.equal(value.discoveredCount, 2)
    assert.equal(value.discoverySnapshot.orderedEntries.some(({ name }) => (
      name === 'mcp__jshook__tool_1' || name === 'mcp__jshook__tool_2'
    )), false)
  } finally {
    fixture.cleanup()
  }
})

test('定义身份包含可证明来源；同名契约在不同权威 owner 下不能互相继承', () => {
  const name = 'mcp__a__b__read'
  const schema = [{ name, description: 'read', parameters: { type: 'object' } }]
  const first = buildToolSearchView(schema, resolveRuntimeConfig({
    deferServers: ['a'],
    serverNames: ['a'],
  }))
  const second = buildToolSearchView(schema, resolveRuntimeConfig({
    deferServers: ['a__b'],
    serverNames: ['a__b'],
  }))
  assert.equal(first.ownerOf.get(name), 'a')
  assert.equal(second.ownerOf.get(name), 'a__b')
  assert.notEqual(first.catalog.get(name).identity, second.catalog.get(name).identity)
})

test('PTC SDK 与 guard 同步拒绝同名新契约，直到重新搜索后才出现新绑定', async () => {
  const name = 'mcp__jshook__tool_3'
  const replacement = {
    ...BIG_SCHEMAS[3],
    parameters: { type: 'object', properties: { slug: { type: 'number' } }, required: ['slug'] },
  }
  const fixture = createFixture({
    schemas: BIG_SCHEMAS,
    config: DEFER_CONFIG,
    ptcRuntime: PTC_RUNTIME,
  })
  try {
    const search = fixture.registered.get('tool_search')
    await search.execute({ query: `select:${name}` }, { agent: fixture.agent })
    fixture.setSchemas(BIG_SCHEMAS.map((schema) => (schema.name === name ? replacement : schema)))
    fixture.handlers.get('tools/change')()

    const before = await assemble(fixture, ptcAssembly(fixture))
    assert.equal(before.sections.some((section) => section.name === `tools:sdk:discovered:${name}`), false)
    assert.equal(before.sections.find((section) => section.name === 'tools:sdk')?.text.includes(name), false)
    assert.match(fixture.guards[0]({ name, agent: fixture.agent }) ?? '', /deferred/)

    await search.execute({ query: `select:${name}` }, { agent: fixture.agent })
    const after = await assemble(fixture, ptcAssembly(fixture))
    const discovered = after.sections.find((section) => section.name === `tools:sdk:discovered:${name}`)
    assert.match(discovered?.text ?? '', /slug/)
    assert.equal(fixture.guards[0]({ name, agent: fixture.agent }), undefined)
  } finally {
    fixture.cleanup()
  }
})

test('v2 名字投影不恢复发现权限，v3 仅恢复身份匹配的项', () => {
  const name = 'mcp__jshook__tool_2'
  const legacy = createFixture({
    schemas: BIG_SCHEMAS,
    config: DEFER_CONFIG,
    projections: {
      register: () => () => {},
      stateOf: (_session, key) => (key === 'toolSearchDiscoveries'
        ? { protocol: 'dsh-tool-search/v2', discovered: [name], activeSections: [] }
        : undefined),
    },
  })
  try {
    assert.equal(legacy.visible(name), false, '旧名字不能证明过去的 schema 与来源')
  } finally {
    legacy.cleanup()
  }

  const mismatched = createFixture({
    schemas: BIG_SCHEMAS,
    config: DEFER_CONFIG,
    projections: {
      register: () => () => {},
      stateOf: (_session, key) => (key === 'toolSearchDiscoveries'
        ? { protocol: 'dsh-tool-search/v3', entries: [{ name, identity: 'old-contract' }], activeSections: [] }
        : undefined),
    },
  })
  try {
    assert.equal(mismatched.visible(name), false)
  } finally {
    mismatched.cleanup()
  }
})

test('精确名解析按权威 owner 和完整裸名分流，不从最后一个双下划线猜身份', async () => {
  const schemas = [
    { name: 'mcp__alpha__admin__read', description: 'Read an admin record.', parameters: { type: 'object', properties: { key: { type: 'string' } } } },
    { name: 'mcp__beta__admin__read', description: 'Read a beta admin record.', parameters: { type: 'object', properties: { key: { type: 'number' } } } },
    { name: 'mcp__alpha__read', description: 'Read an alpha record.', parameters: { type: 'object', properties: { id: { type: 'string' } } } },
    { name: 'mcp__alpha__read_store', description: 'Read a stored record.', parameters: { type: 'object' } },
    { name: 'mcp__beta__read', description: 'Read a beta record.', parameters: { type: 'object', properties: { id: { type: 'number' } } } },
  ]
  const config = { deferServers: ['alpha', 'beta'], serverNames: ['alpha', 'beta'], maxResults: 1 }
  for (const query of ['read', '+alpha read', 'admin__read', '+alpha mcp__alpha__admin__read', 'alpha.admin__read']) {
    const fixture = createFixture({ schemas, config })
    try {
      const value = await fixture.registered.get('tool_search').execute({ query }, { agent: fixture.agent })
      assert.equal(value.matches.length, 1, query)
      const matched = value.matches[0].name
      if (query.endsWith('admin__read') || query.includes('admin__read')) {
        assert.equal(matched, 'mcp__alpha__admin__read', query)
      } else {
        assert.match(matched, /^mcp__(?:alpha|beta)__read$/, query)
      }
      assert.ok(Array.isArray(value.alsoMatching), `${query} 仍保留其余候选`)
    } finally {
      fixture.cleanup()
    }
  }
})

test('select 只返回真实完整裸名、排除本批成功项，且歧义事实不依赖请求顺序', async () => {
  const schemas = [
    { name: 'mcp__alpha__admin__read', description: 'Read an admin record.', parameters: { type: 'object' } },
    { name: 'mcp__beta__admin__read', description: 'Read a beta admin record.', parameters: { type: 'object' } },
    { name: 'mcp__alpha__read', description: 'Read an alpha record.', parameters: { type: 'object' } },
    { name: 'mcp__beta__read', description: 'Read a beta record.', parameters: { type: 'object' } },
  ]
  const fixture = createFixture({
    schemas,
    config: { deferServers: ['alpha', 'beta'], serverNames: ['alpha', 'beta'] },
  })
  try {
    const search = fixture.registered.get('tool_search')
    const selected = await search.execute({ query: 'select:read' }, { agent: fixture.agent })
    assert.deepEqual(selected.matches.map((match) => match.name), ['mcp__alpha__read', 'mcp__beta__read'])

    const mixed = await search.execute({
      query: 'select:mcp__alpha__admin__read,mcp__alpha__admin__read_missing',
    }, { agent: fixture.agent })
    assert.equal(mixed.matches.some((match) => match.found === false), true)
    assert.equal((mixed.nearMatches ?? []).some((entry) => entry.candidates.some((candidate) => (
      mixed.matches.some((match) => match.found !== false && match.name === candidate.name)
    ))), false, '本批成功加载项不是未加载近名')

    const left = await search.execute({
      query: 'select:mcp__alpha__admin__read,admin__read',
    }, { agent: fixture.agent })
    const right = await search.execute({
      query: 'select:admin__read,mcp__alpha__admin__read',
    }, { agent: fixture.agent })
    assert.match(left.instruction, /matched multiple sources/)
    assert.equal(right.instruction, left.instruction, '请求顺序不能改变同一组来源歧义事实')
  } finally {
    fixture.cleanup()
  }
})

// ── 零命中的语种诊断 ─────────────────────────────────────────────────────

test('零命中：不使用 ASCII 或查询文字推断目录语言', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    const value = await fixture.registered.get('tool_search').execute({ query: '截图 浏览器' }, { agent: fixture.agent })
    assert.equal(value.matches.length, 0)
    assert.match(value.instruction, /does not prove the capability is absent/)
    assert.match(value.instruction, /select:<name>/)
    assert.doesNotMatch(value.instruction, /English keywords|named and described in English/)
    assert.match(fixture.registered.get('tool_search').parameters.properties.query.description,
      /do not assume a particular human language/)
  } finally {
    fixture.cleanup()
  }
})

test('零命中：中文查询与中文目录仍使用同一份通用纠错规则', async () => {
  const schemas = [
    { name: 'mcp__zh__shot', description: '截取当前屏幕的截图并保存', parameters: { type: 'object' } },
    { name: 'mcp__zh__open', description: '打开浏览器页面', parameters: { type: 'object' } },
  ]
  const fixture = createFixture({ schemas, config: { deferServers: ['zh'], serverNames: ['zh'] } })
  try {
    // 查询用一段**对不上**的中文（不碰 description 里的任何词）→ 零命中。
    const value = await fixture.registered.get('tool_search').execute({ query: '天气预报' }, { agent: fixture.agent })
    assert.equal(value.matches.length, 0)
    assert.match(value.instruction, /does not prove the capability is absent/)
    assert.doesNotMatch(value.instruction, /named and described in English/)
  } finally {
    fixture.cleanup()
  }
})







// ── 「本步还没有按需工具」≠「所有工具都已可用」 ──────────────────────────────
// 真机首轮实测：0.2.2 的 `ResolvedToolSet.view(agent)` 是步骤开始时的快照，新建会话第一步里
// 项目 MCP 往往还在连接，受管集被收窄成空。此时若回一句 "every tool is already available"，
// 模型会直接去调一个本步并不准入的工具；下一句实话（"这一步还没就绪，下一步再试"）才是出路。
test('deferredUnavailableMessage: 三种"没有按需工具"必须说成三件不同的事', () => {
  const stale = deferredUnavailableMessage({ toolName: 'tool_search', configuredDeferred: 2 })
  assert.doesNotMatch(stale, /every tool is already available/, '本步取不到按需工具时不得声称"都已可用"')
  assert.match(stale, /not available in this step yet/, '要指明是这一步没就绪')
  assert.match(stale, /next step/, '要给出下一步重试的出路')

  const none = deferredUnavailableMessage({ toolName: 'tool_search' })
  assert.match(none, /no MCP tool is set to deferred loading/)
  assert.match(none, /host/, '没有启用 ToolSearch 不等于越过宿主准入')
  assert.doesNotMatch(none, /every tool is already available/)

  const broken = deferredUnavailableMessage({ toolName: 'tool_search', degraded: true, configuredDeferred: 3 })
  assert.match(broken, /could not be read/, '目录读不出来是第三种情况，不能被说成"没配置"或"没就绪"')
  assert.doesNotMatch(broken, /every tool is visible|call it directly/, '视图未知不得承诺全部可直接调用')
})

test('definitionIdentity: 对象键序变化不改变身份，真实 schema 与数组次序变化才改变', () => {
  const base = {
    name: 'mcp__alpha__read',
    description: 'read',
    parameters: {
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'number' } },
      required: ['a', 'b'],
    },
    output: { type: 'object' },
  }
  const reordered = {
    output: { type: 'object' },
    parameters: {
      required: ['a', 'b'],
      properties: { b: { type: 'number' }, a: { type: 'string' } },
      type: 'object',
    },
    description: 'read',
    name: 'mcp__alpha__read',
  }
  assert.equal(definitionIdentity(base, 'alpha'), definitionIdentity(reordered, 'alpha'),
    '同一份定义只交换对象键序，发现身份必须相同')
  const reorderedArray = {
    ...reordered,
    parameters: { ...reordered.parameters, required: ['b', 'a'] },
  }
  assert.notEqual(definitionIdentity(base, 'alpha'), definitionIdentity(reorderedArray, 'alpha'),
    '数组次序有语义，不能被规范化抹掉')
  const changedField = {
    ...base,
    parameters: { ...base.parameters, properties: { ...base.parameters.properties, a: { type: 'number' } } },
  }
  assert.notEqual(definitionIdentity(base, 'alpha'), definitionIdentity(changedField, 'alpha'),
    '真实字段变化必须要求重新发现')
  assert.notEqual(definitionIdentity(base, 'alpha'), definitionIdentity(base, 'beta'),
    '来源变化必须改变身份')
})

test('搜索入口准入读取失败是未知，明确未准入才释放限制', () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    assert.equal(fixture.nativeDeferral().status, 'ready')
    const originalGet = fixture.ctx.tools.get
    fixture.ctx.tools.get = () => { throw new Error('host read failed') }
    const unknown = fixture.nativeDeferral()
    assert.equal(unknown.status, 'unavailable', '读失败是暂时无法确定，必须保留限制等待下一次确认')
    assert.notEqual(unknown.status, 'entry-unavailable')
    fixture.ctx.tools.get = () => undefined
    const absent = fixture.nativeDeferral()
    assert.equal(absent.status, 'entry-unavailable', '宿主明确不再准入搜索入口时才释放限制')
    fixture.ctx.tools.get = originalGet
    assert.equal(fixture.nativeDeferral().status, 'ready')
  } finally {
    fixture.cleanup()
  }
})

test('视图不可读时诊断计数与声明差集保持 null，不报告零或缓存旧值', async () => {
  const fixture = createFixture({ schemas: BIG_SCHEMAS, config: DEFER_CONFIG })
  try {
    await assemble(fixture, {
      tools: [{ name: 'Read' }, { name: 'mcp__jshook__tool_0' }],
      sections: [{ name: 'tool-search:guidance', text: 'GUIDANCE' }],
    })
    const ok = fixture.cleanup.loadStateFor(fixture.agent)
    assert.equal(ok.counts.available, 21)
    assert.equal(ok.counts.managed, 20)

    fixture.setFailSchemas(true)
    await assemble(fixture, {
      tools: [{ name: 'Read' }, { name: 'mcp__jshook__tool_0' }],
      sections: [{ name: 'tool-search:guidance', text: 'GUIDANCE' }],
    })
    const failed = fixture.cleanup.loadStateFor(fixture.agent)
    assert.equal(failed.state, 'view-unavailable')
    assert.deepEqual(failed.counts, { available: null, managed: null, discovered: null, deferred: null })
    assert.equal(failed.actualDeclarations.deferredVisibleCount, null)
    assert.equal(failed.actualDeclarations.discoveredVisibleCount, null)
    assert.equal(failed.entry.available, true, '入口本身已准入；未知的是当前候选视图')
  } finally {
    fixture.cleanup()
  }
})

test('搜索：+server 后整段是真实工具名时按来源精确加载，不被停用词提前拒绝', async () => {
  const schemas = [{ name: 'mcp__alpha__the', description: 'alpha tool named the', parameters: { type: 'object', properties: {} } }]
  const fixture = createFixture({ schemas, config: { deferServers: ['alpha'], serverNames: ['alpha'] } })
  try {
    const found = await fixture.registered.get('tool_search').execute({ query: '+alpha the' }, { agent: fixture.agent })
    assert.deepEqual(found.matches.map((match) => match.name), ['mcp__alpha__the'])
    const missing = await fixture.registered.get('tool_search').execute({ query: '+alpha the tool' }, { agent: fixture.agent })
    assert.deepEqual(missing.matches, [], '没有精确名命中时仍按后缀无有效检索词返回空')
    assert.match(missing.instruction, /no searchable action or object words/i)
  } finally {
    fixture.cleanup()
  }
})

test('多词检索仅在唯一完整短语命中时收窄默认加载，保留候选和显式选择', async () => {
  const schemas = [
    { name: 'mcp__a__search_issues', description: 'Search repository issues.' },
    { name: 'mcp__b__find_documents', description: 'Search wiki pages by title.' },
    { name: 'mcp__b__edit_documents', description: 'Edit wiki pages.' },
  ]
  const fixture = createFixture({ schemas, config: { deferServers: ['a', 'b'], serverNames: ['a', 'b'] } })
  try {
    const search = fixture.registered.get('tool_search')
    const run = args => search.execute(args, { agent: fixture.agent })
    const query = 'search wiki pages'
    const result = await run({ query })
    assert.deepEqual(result.matches.map(m => m.name), [schemas[1].name])
    assert.deepEqual(new Set(result.alsoMatching.map(m => m.name)), new Set([schemas[0].name, schemas[2].name]))
    assert.equal(fixture.visible(schemas[0].name), false)
    assert.equal(fixture.visible(schemas[1].name), true)
    assert.equal((await run({ query, max_results: 3 })).matches.length, 3)
    assert.equal((await run({ query: '+b wiki pages' })).matches.length, 2)
    assert.equal((await run({ query: 'pages search wiki' })).matches.length, 3)
    assert.equal((await run({ query: 'search wiki search pages' })).matches.length, 3)
    assert.equal((await run({ query: 'select:search_issues,find_documents' })).matches.length, 2)
  } finally {
    fixture.cleanup()
  }
})

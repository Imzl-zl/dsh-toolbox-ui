import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// 装配路径的端到端验收：真 cordis Context + 真 McpManagerGateway + 高保真宿主替身。
// 覆盖的三段在此前只有分件测试：① index.js 构造函数里的 installToolSearchRuntime 装配；
// ② tool-search-config 配置桥（loader 条目 → deferServers，含 DSH_MCP_TOOL_SEARCH 总开关）；
// ③ 遮罩在真实装配后的可观测行为（守卫对延迟服务器工具的判定）。

const MCP_TOOLS = Array.from({ length: 16 }, (_, index) => ({
  name: `mcp__deferme__tool_${index}`,
  description: `deferred tool number ${index}`,
  parameters: { type: 'object', properties: {} },
  output: {
    schema: { type: 'object', properties: {} },
    render: () => [],
  },
}))

function createAgent() {
  return {
    session: { snapshotEvents: () => [] },
    ctx: { tools: { schemas: () => MCP_TOOLS } },
  }
}

/** 装载真插件，返回捕获面。deferEntries 控制 loader 条目里的 defer 配置。
 *  patchBody 覆盖写进 cordis.patch.yml 的初始内容（默认空列表）——需要真实 patch 条目
 *  的用例（如 setDeferAll）用它。occupied 模拟"工具名已被别人占用"（G4 重名预检）。 */
async function mountPlugin(deferEntries, { toolsMode, patchBody = '[]\n', occupied = [], sessionStore = true } = {}) {
  const { Context } = await import('@deepseek-ai/cordis')
  const { McpManagerGateway } = await import('../lib/index.js')
  const root = await mkdtemp(join(tmpdir(), 'dsh-wiring-'))
  const patch = join(root, 'cordis.patch.yml')
  await writeFile(patch, patchBody)
  const registered = []
  const registeredDefinitions = new Map()
  const catalogRegistries = new Set()
  const guards = []
  const sections = []
  // 稳定引用的 entry 对象：真实 loader 的 entries 是持久对象，每次调用返回同一批引用。
  // 若每次新建对象，任何"把新配置写回内存 entry"的路径都会改到一次性副本上——
  // 那恰好会把这类同步变成无声无息的无操作，于是测试全绿而真机不生效。
  //
  // `entryId` 可选：真实 loader 里 id 是主键、同一个 serverName 的两条条目 id 必然不同。
  // 需要"同名两条"的用例必须显式给第二条一个不同的 id，否则夹具会把两条造得一模一样，
  // 而"身份按 id"的判定就测不出差别（也测不出它是否真的没动到另一条）。
  const mcpEntries = deferEntries.map(({ entryId, ...config }) => ({
    options: { id: entryId ?? `mcp-${config.serverName}`, name: '@deepseek-ai/dsh-mcp-client', config },
  }))
  const includeEntry = { id: 'include', options: { id: 'include', name: 'cordis:include', config: { path: pathToFileURL(patch).href } } }
  // create/remove 必须补：add / removeServer / installBuiltins 靠它们在**运行中的进程**里
  // 增删 loader 条目（旧行为只写盘）。桩上做同一份 entries 数组上的增删——稳定引用、可观测，
  // 与 entries() 同一个真相源。真正的"连上了、子进程退了"由 test/real-host-loader.test.mjs
  // 的真 loader 夹具覆盖。
  // entry.parent.remove(id) 是 loader 里"停掉并移除一个条目"的原语，removeServer 走它
  // （不走 ctx.loader.remove——那条对 include 子树条目是静默 no-op，见 lib/index.js 的注释）。
  const loaderEntries = [includeEntry, ...mcpEntries]
  const group = {
    remove: async (id) => {
      const index = loaderEntries.findIndex((entry) => entry.options.id === id)
      if (index >= 0) loaderEntries.splice(index, 1)
    },
  }
  for (const entry of loaderEntries) entry.parent = group
  const ctx = new Context()
  await ctx.plugin({
    name: 'host-stub',
    apply(inner) {
      inner.provide('loader', {
        entries: () => loaderEntries,
        import: async (specifier) => {
          if (specifier === '@deepseek-ai/dsh-scope') return await import('@deepseek-ai/dsh-scope')
          if (specifier === '@deepseek-ai/dsh-tools') return await import('@deepseek-ai/dsh-tools')
          if (specifier === '@deepseek-ai/dsh-tools/pipeline') return await import('@deepseek-ai/dsh-tools/pipeline')
          throw new Error(`wiring fixture: unexpected host module import ${specifier}`)
        },
        create: async (options) => {
          const entry = { options: { ...options }, parent: group }
          loaderEntries.push(entry)
          return options.id
        },
        remove: async (id) => group.remove(id),
      })
      inner.provide('tools', {
        // 注意：这里刻意**不**提供 `getAll`。桩的工具服务是 0.2.1 形状（schemas + modeFor），
        // 加了 `getAll` 会让目录改走 0.3 的 registry 分支（要求 `setRoot`，桩没有），
        // 连带 9 条装配用例一起红——只加一个方法不是迁移，是把两代的形状混在一个桩里。
        // 要让这四条装配用例在 0.3 上通过，正确做法是把这个桩换成**真 ToolRuntime + NativeRoot**
        // （见 test/tool-search-03-host.test.mjs 的 compose），那是下一轮的活。
        schemas: () => [],
        // 0.3 的读面：`getAll(scope)` 返回该 scope **选中的 root** 的条目。
        //   · agent 视角（守卫/步骤判定）：native 下是全部可见工具，PTC 下只有 `run_code`；
        //   · 全局视角（目录读候选，viewer 为 undefined）：始终是完整注册集合——目录要的是
        //     "有哪些工具"，不是"这一步允许调哪些"。
        getAll: (scope) => {
          const agentView = scope !== undefined && scope !== null
          if (agentView && toolsMode === 'ptc') return [{ name: 'run_code' }]
          return MCP_TOOLS
        },
        // 工具目录经公开 setRoot 读取同一份注册集合；替身把当前定义同步进去，
        // 让装配用例走真实目录初始化而不是永远停在 degraded/等待。
        setRoot: (registry) => {
          const disposers = []
          for (const definition of [...MCP_TOOLS, ...registeredDefinitions.values()]) {
            disposers.push(registry.register(definition))
          }
          catalogRegistries.add(registry)
          return () => {
            catalogRegistries.delete(registry)
            for (const dispose of disposers.reverse()) dispose()
          }
        },
        register: (definition) => {
          registered.push(definition.name)
          registeredDefinitions.set(definition.name, definition)
          const catalogDisposers = []
          for (const registry of catalogRegistries) catalogDisposers.push(registry.register(definition))
          return () => {
            registeredDefinitions.delete(definition.name)
            for (const dispose of catalogDisposers) dispose()
          }
        },
        registered: (name) => registeredDefinitions.get(name),
        names: () => [...registeredDefinitions.keys()],
        guard: (fn) => { guards.push(fn); return () => {} },
        // 公开的重名预检入口（G4）：宿主 NamedEntries.insert 对重名直接抛错，所以注册前
        // 必须先用 get() 问一次。已注册的工具按宿主语义返回原定义对象（身份比较用）。
        get: (name) => registeredDefinitions.get(name) ?? (occupied.includes(name) ? { name } : undefined),
      })
      // dsh-base 组合里的会话投影服务：发现集恢复靠它（PTC 下唯一可行的路径）。
      // 契约照 dsh-session-projection：register(definition) 返回 disposer、stateOf(session, key)。
      inner.provide('sessionProjections', {
        register: () => () => {},
        stateOf: () => undefined,
      })
      // 会话存储：上下文观测面靠它枚举活会话。**必须提供**——宿主连这个服务都没有时，
      // 面板拿到的是"没有会话在运行"（一个永远空着的面板），所以那边会明确报错。
      // 这里给一个空的会话表：服务在、只是没有会话，那才是"空状态"的正常形状。
      if (sessionStore) inner.provide('sessions', { list: () => [] })
      // systemPrompt 必须提供：ToolSearch 会注册一个静态引导 section。这里的 section()
      // **照抄宿主的 order 校验**——曾经就是少了它，导致"丢了 order"这种回归在 681 个
      // 全绿的用例里活了下来，直到真宿主一跑就炸（插件加载即抛错）。
      inner.provide('systemPrompt', {
        section: (section) => {
          if (!Number.isFinite(section.order)) throw new TypeError(`prompt section "${section.name}" order must be a finite number`)
          sections.push(section)
          return () => {}
        },
        getSectionOrder: () => 0,
      })
    },
  })
  await ctx.plugin(McpManagerGateway, {})
  return { ctx, registered, guards, sections, patchPath: patch, entries: loaderEntries, dispose: () => rm(root, { recursive: true, force: true }) }
}

// ── 一键「全部延迟」的 Host RPC ────────────────────────────────────────────
const TWO_ENTRY_PATCH = `- insert:
    - id: mcp-alpha
      name: '@deepseek-ai/dsh-mcp-client'
      # keep managed comment
      config:
        transport: stdio
        serverName: alpha
        command: node
        futureConfig: keep-config
    - id: mcp-beta
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        transport: stdio
        serverName: beta
        command: node
`

/** 单条目 patch：serverName 与 MCP_TOOLS 的 `mcp__deferme__*` 名字对齐，
 *  这样 guard 才真的把它当可延迟服务器（名字对不上时 guard 直接放行，测不到东西）。 */
const ONE_DEFERME_PATCH = `- insert:
    - id: mcp-deferme
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        transport: stdio
        serverName: deferme
        command: node
`

test('setDeferAll 一次把本 profile 的所有 MCP 切到延迟，且不丢字段', async () => {
  const mounted = await mountPlugin(
    [
      { serverName: 'alpha', transport: 'stdio', command: 'node' },
      { serverName: 'beta', transport: 'stdio', command: 'node' },
    ],
    { patchBody: TWO_ENTRY_PATCH },
  )
  try {
    const manager = mounted.ctx.get('toolboxMcp')
    const on = await manager.setDeferAll({ defer: true })
    assert.equal(on.changed, 2, '两个本 profile 条目都要被改')

    const written = await readFile(mounted.patchPath, 'utf8')
    // 新语义：组级默认写在插件自己那行的 config.toolLoading.groups，不再改 MCP 条目的 defer。
    assert.equal((written.match(/alpha: deferred/g) || []).length, 1)
    assert.equal((written.match(/beta: deferred/g) || []).length, 1)
    assert.doesNotMatch(written, /defer: true/, '旧 defer 不应再由服务器级开关产生')
    // 注释、条目 id、非 defer 配置都不能丢（写 config 只动插件自己那一行）。
    assert.match(written, /# keep managed comment/)
    assert.match(written, /futureConfig: keep-config/)
    assert.match(written, /id: mcp-alpha/)
    assert.match(written, /id: mcp-beta/)
    assert.match(written, /command: node/)

    // 反向：写 resident，不留 deferred 残影。
    const off = await manager.setDeferAll({ defer: false })
    assert.equal(off.changed, 2)
    const back = await readFile(mounted.patchPath, 'utf8')
    assert.doesNotMatch(back, /deferred/)
    assert.equal((back.match(/resident/g) || []).length, 2)
    assert.match(back, /futureConfig: keep-config/, '关掉时同样不能丢字段')
  } finally {
    await mounted.dispose()
  }
})

test('setDeferAll 只改本 profile 自己那条，同名的别层条目原样保留', async () => {
  // loader 里 alpha 有两条：mcp-alpha（本 profile 的 patch 行）与 mcp-alpha-external（别层）。
  // 「有几条同名」是展示事实，「能改哪条」按 id 决定——所以一键全部要改到自己那条，
  // 别层条目一个字段都不能动。旧语义是"冲突就整台跳过"，那会让用户既改不了也删不掉。
  const mounted = await mountPlugin(
    [
      { serverName: 'alpha', transport: 'stdio', command: 'node' },
      { serverName: 'alpha', transport: 'stdio', command: 'other', entryId: 'mcp-alpha-external' },
      { serverName: 'beta', transport: 'stdio', command: 'node' },
    ],
    { patchBody: TWO_ENTRY_PATCH },
  )
  try {
    const manager = mounted.ctx.get('toolboxMcp')
    const result = await manager.setDeferAll({ defer: true })
    assert.equal(result.changed, 2, 'alpha 与 beta 都是本 profile 的条目，都要改')

    const written = await readFile(mounted.patchPath, 'utf8')
    // 组级表里恰好两条（alpha / beta），没有把别层那条同名条目算进来。
    assert.equal((written.match(/: deferred/g) || []).length, 2)
    assert.match(written, /alpha: deferred/)
    assert.match(written, /beta: deferred/)
    assert.match(written, /command: node/, 'beta 的配置要留在原处')
    // 别层那条：同一个 serverName，但不是我们的条目。
    const other = mounted.entries.find((entry) => entry.options.id === 'mcp-alpha-external')
    assert.notEqual(other, undefined, '夹具里必须真的有那条外部条目')
    assert.equal(other.options.config.defer, undefined, '别层条目不得被改写')
    assert.equal(other.options.config.toolLoading, undefined, '组级策略也不得写进别层条目')
  } finally {
    await mounted.dispose()
  }
})

test('setDeferAll 在没有可改条目时返回 0 且不动 patch', async () => {
  const mounted = await mountPlugin([], { patchBody: TWO_ENTRY_PATCH })
  try {
    const manager = mounted.ctx.get('toolboxMcp')
    const before = await readFile(mounted.patchPath, 'utf8')
    const result = await manager.setDeferAll({ defer: true })
    assert.equal(result.changed, 0)
    assert.equal(await readFile(mounted.patchPath, 'utf8'), before, '无可改条目时不得重写 patch')
  } finally {
    await mounted.dispose()
  }
})

test('装配：插件装载即注册 tool_search 与守卫', async () => {
  const mounted = await mountPlugin([{ serverName: 'deferme', transport: 'stdio', command: 'x', defer: true }])
  try {
    assert.ok(mounted.registered.includes('tool_search'), '装配必须注册 tool_search')
    assert.equal(mounted.guards.length, 1, '装配必须注册一个守卫')
    // 引导 section 必须带有限 order（宿主 section() 的硬校验），且不插值。
    const guidance = mounted.sections.find((section) => section.name === 'tool-search:guidance')
    assert.ok(guidance, '装配必须注册引导 section')
    assert.ok(Number.isFinite(guidance.order), 'order 必须是有限数，否则宿主加载即抛错')
    assert.equal(guidance.interpolate, false)
  } finally {
    await mounted.dispose()
  }
})

test('装配：tool_search 名字被占时换名注册，且指引文案跟着换', async () => {
  // G4：宿主的 NamedEntries.insert 对重名直接抛错，而这是插件构造函数里的同步路径——
  // 不预检就等于"将来某个同名工具会让整个 mcp-manager 装不上"。换了还必须说清楚：
  // 守卫给出的指引里带的名字必须是**真正注册的那个**，否则模型照着提示调用会失败。
  const mounted = await mountPlugin(
    [{ serverName: 'deferme', transport: 'stdio', command: 'x', defer: true }],
    { occupied: ['tool_search'] },
  )
  try {
    assert.equal(mounted.registered.includes('tool_search'), false, '被占用的名字不得再注册')
    assert.ok(mounted.registered.includes('deferred_tool_search'), '必须换成确定性备选名注册')
    const manager = mounted.ctx.get('toolboxMcp')
    assert.equal(manager.toolSearchRuntime.toolName, 'deferred_tool_search', '网关必须暴露实际注册名供保护名单与面板消费')
    const denial = mounted.guards[0]({ name: 'mcp__deferme__tool_1', agent: createAgent() })
    assert.equal(typeof denial, 'string')
    assert.ok(denial.includes('deferred_tool_search'), '守卫指引必须指向真正注册的名字')
  } finally {
    await mounted.dispose()
  }
})

test('装配：setDeferAll 同步内存 entry：运行中的会话立即生效，无需重启进程', async () => {
  // 钉住的不变量：**patch 与内存 entry 一致**。
  // 修复前 setDeferAll 只 writePatch 就返回，内存 entry.options.config.defer 还是旧值，
  // 而 deferServersOf 读的正是那个字段——于是 patch 已是新值、运行中的会话永远读旧值，
  // 表现为"改完设置不生效，必须重启进程"。
  //
  // 这里刻意**不重新装载插件**：重装会让一切看起来正常，而那不是真机上发生的事
  // （用户在面板点一下，进程不重启）。
  const mounted = await mountPlugin(
    [{ serverName: 'deferme', transport: 'stdio', command: 'node', defer: true }],
    { patchBody: ONE_DEFERME_PATCH },
  )
  try {
    const guard = mounted.guards[0]
    const agent = createAgent()
    // 16 个工具 ≥ 阈值 15：延迟生效，未发现的直调被拒。
    assert.equal(typeof guard({ name: 'mcp__deferme__tool_1', agent }), 'string', '初始应拒绝直调')

    const off = await mounted.ctx.get('toolboxMcp').setDeferAll({ defer: false })
    assert.equal(off.changed, 1)
    // 同一份装配、同一个 agent：必须立刻放行。
    assert.equal(guard({ name: 'mcp__deferme__tool_1', agent }), undefined, '关掉延迟后应立即放行')
    assert.match(await readFile(mounted.patchPath, 'utf8'), /deferme: resident/, 'patch 也要落到盘上')

    // 反方向同样要立即生效，否则只是"能关不能开"。
    const on = await mounted.ctx.get('toolboxMcp').setDeferAll({ defer: true })
    assert.equal(on.changed, 1)
    assert.equal(typeof guard({ name: 'mcp__deferme__tool_1', agent }), 'string', '重新开启后应立即拒绝')

    // tool_search 是无条件注册的，两个方向都不该被摘掉。
    assert.ok(mounted.registered.includes('tool_search'))
  } finally {
    await mounted.dispose()
  }
})

test('update(spec) 只翻 defer 时同步内存：同进程立即生效，不重连', async () => {
  // 与 setDeferAll 同一条不变量（patch 与内存一致），但走的是单服务器编辑入口。
  // 修复前 update 只 writePatch 就返回，内存 entry.options.config.defer 还是旧值，
  // 于是"在面板上关掉某个服务器的延迟加载"在运行中的会话里完全不生效。
  const mounted = await mountPlugin(
    [{ serverName: 'deferme', transport: 'stdio', command: 'node', defer: true }],
    { patchBody: ONE_DEFERME_PATCH },
  )
  try {
    const guard = mounted.guards[0]
    const agent = createAgent()
    assert.equal(typeof guard({ name: 'mcp__deferme__tool_1', agent }), 'string', '初始应拒绝直调')

    const off = await mounted.ctx.get('toolboxMcp').update({ name: 'deferme', transport: 'stdio', command: 'node', defer: false })
    assert.match(off.note, /立即生效/)
    assert.equal(guard({ name: 'mcp__deferme__tool_1', agent }), undefined, '关掉延迟后应立即放行')
    assert.match(await readFile(mounted.patchPath, 'utf8'), /defer: false/)

    const on = await mounted.ctx.get('toolboxMcp').update({ name: 'deferme', transport: 'stdio', command: 'node', defer: true })
    assert.equal(typeof guard({ name: 'mcp__deferme__tool_1', agent }), 'string', '重新开启后应立即拒绝')
    assert.match(on.note, /立即生效/)
  } finally {
    await mounted.dispose()
  }
})

test('update(spec) 动了连接字段时写明"本部署没有热应用入口"，并如实落盘', async () => {
  // 这条守的是**结构化结果的分流**：改 command/args/env 等属于行生命周期变化，必须走
  // profile 组合（reconcile）才会重连。这个桩宿主没有 profileContext，也就是说它代表
  // "没有 profile 启动器的部署"——那种部署只能把行写盘，并**如实**说"重启后生效"，
  // 绝不能报"正在重连"。真 loader 上的重连效果由 test/real-host-loader.test.mjs 的
  // "update 改变连接字段 → 新子进程起来、旧的退出"那条覆盖。
  const mounted = await mountPlugin(
    [{ serverName: 'deferme', transport: 'stdio', command: 'node', defer: true }],
    { patchBody: ONE_DEFERME_PATCH },
  )
  try {
    const r = await mounted.ctx.get('toolboxMcp').update({ name: 'deferme', transport: 'stdio', command: 'other-cmd', args: ['--x'] })
    assert.equal(r.persisted, 'applied', '盘上必须已经写成新配置')
    assert.equal(r.live, 'skipped', '没有 profile 启动器时不得宣称生效')
    assert.match(r.liveReason, /profileContext/, '必须说清为什么没生效，而不是一句"已更新"')
    assert.match(r.note, /重启宿主后生效/)
    assert.doesNotMatch(r.note, /正在重连/)
    assert.match(await readFile(mounted.patchPath, 'utf8'), /other-cmd/, 'patch 也要落到盘上')
  } finally {
    await mounted.dispose()
  }
})

test('add(spec) 写入 profile patch，并在没有 profile 启动器时如实报"重启后生效"', async () => {
  // 生产里 live 那半由官方 profile 组合（reconcileProfilePatches）完成，见
  // test/real-host-loader.test.mjs「add() applies the new row through the profile
  // composition」。这里守住**写盘 + 诚实报告**：没有 profileContext 的部署不许假装
  // 连上了，也不许把行留在半套状态。
  const mounted = await mountPlugin([], { patchBody: ONE_DEFERME_PATCH })
  try {
    const r = await mounted.ctx.get('toolboxMcp').add({ name: 'fresh', transport: 'stdio', command: 'node' })
    assert.equal(r.persisted, 'applied')
    assert.equal(r.live, 'skipped')
    assert.match(r.note, /重启宿主后生效/)
    assert.doesNotMatch(r.note, /开始连接/)
    assert.match(await readFile(mounted.patchPath, 'utf8'), /serverName: fresh/)
  } finally {
    await mounted.dispose()
  }
})

test('removeServer 删掉 patch 行，并在没有 profile 启动器时如实报"重启后连接才停"', async () => {
  const mounted = await mountPlugin([{ serverName: 'deferme', transport: 'stdio', command: 'node' }], { patchBody: ONE_DEFERME_PATCH })
  try {
    const r = await mounted.ctx.get('toolboxMcp').removeServer('deferme')
    assert.equal(r.persisted, 'applied')
    assert.equal(r.live, 'skipped')
    assert.match(r.note, /重启宿主后这条连接才会停/)
    assert.doesNotMatch(r.note, /已移除并停止运行中的连接/)
    assert.doesNotMatch(await readFile(mounted.patchPath, 'utf8'), /serverName: deferme/)
  } finally {
    await mounted.dispose()
  }
})

test('installBuiltins 追加的条目写进 patch，并在没有 profile 启动器时如实报"重启后生效"', async () => {
  const mounted = await mountPlugin([], { patchBody: '[]\n' })
  try {
    const r = await mounted.ctx.get('toolboxMcp').installBuiltins({ ids: ['firecrawl'] })
    assert.deepEqual(r.added, ['firecrawl'])
    assert.equal(r.persisted, 'applied')
    assert.equal(r.live, 'skipped')
    assert.match(r.note, /重启宿主后生效/)
    assert.match(await readFile(mounted.patchPath, 'utf8'), /serverName: firecrawl/)
  } finally {
    await mounted.dispose()
  }
})

test('装配：defer 配置从 loader 条目流入守卫行为', async () => {
  const mounted = await mountPlugin([{ serverName: 'deferme', transport: 'stdio', command: 'x', defer: true }])
  try {
    const guard = mounted.guards[0]
    const agent = createAgent()
    // 16 个工具 ≥ 阈值 15：延迟生效，未发现的直调被拒并附指引。
    const denial = guard({ name: 'mcp__deferme__tool_1', agent })
    assert.equal(typeof denial, 'string')
    assert.ok(denial.includes('tool_search'))
    // 未列入 defer 的服务器工具不受影响。
    assert.equal(guard({ name: 'mcp__other__tool_1', agent }), undefined)
  } finally {
    await mounted.dispose()
  }
})

test('装配：ToolSearch 初始化失败不撤回 MCP manager', async () => {
  const mounted = await mountPlugin(
    [{ serverName: 'deferme', transport: 'stdio', command: 'x', defer: true }],
    { occupied: ['tool_search', 'deferred_tool_search', 'mcp_tool_search'] },
  )
  try {
    assert.ok(mounted.ctx.get('toolboxMcp'), 'ToolSearch 失败不能撤回 MCP manager')
    assert.equal(mounted.registered.some((name) => name.includes('tool_search')), false)
    assert.ok(mounted.ctx.logger, '失败必须保留可观察日志通道')
  } finally {
    await mounted.dispose()
  }
})

test('装配：DSH_MCP_TOOL_SEARCH=off 总开关整体短路', async () => {
  const previous = process.env.DSH_MCP_TOOL_SEARCH
  try {
    process.env.DSH_MCP_TOOL_SEARCH = 'off'
    const mounted = await mountPlugin([{ serverName: 'deferme', transport: 'stdio', command: 'x', defer: true }])
    try {
      const guard = mounted.guards[0]
      const agent = createAgent()
      // 总开关置关：配置桥返回空 defer 集，守卫对任何工具都不置词。
      assert.equal(guard({ name: 'mcp__deferme__tool_1', agent }), undefined)
    } finally {
      await mounted.dispose()
    }
  } finally {
    if (previous === undefined) delete process.env.DSH_MCP_TOOL_SEARCH
    else process.env.DSH_MCP_TOOL_SEARCH = previous
  }
})

test('装配：没有 defer 条目时守卫不置词（零干预）', async () => {
  const mounted = await mountPlugin([{ serverName: 'plain', transport: 'stdio', command: 'x' }])
  try {
    const guard = mounted.guards[0]
    const agent = createAgent()
    assert.equal(guard({ name: 'mcp__deferme__tool_1', agent }), undefined)
  } finally {
    await mounted.dispose()
  }
})

test('装配：PTC 模式下**也**启用 ToolSearch（判据是 per-agent 的，不是进程级的）', async () => {
  // 这条旧断言钉的是「PTC 下不装」（F12）。第十轮改了：装配点只知道**部署默认层**的模式，
  // 而模式是 per-agent 的（preset 的 presentAs 可以覆盖）。PTC 下 `assembly.tools` 遮罩
  // 确实是 no-op，但目录段 / 引导段 / 守卫 / 手册裁剪在 PTC 下**反而**是唯一有效的那部分：
  // 手册是模型唯一的工具索引（F1）。
  const mounted = await mountPlugin([{ serverName: 'deferme', transport: 'stdio', command: 'x', defer: true }], { toolsMode: 'ptc' })
  try {
    assert.ok(mounted.registered.includes('tool_search'), 'PTC 下必须注册 tool_search')
    assert.equal(mounted.guards.length, 1, 'PTC 下必须注册守卫')
    // 守卫按 per-agent 模式取值：PTC agent 的未发现直调被拒（嵌套派发实测走完整管线，F7）。
    const denial = mounted.guards[0]({ name: 'mcp__deferme__tool_1', agent: createAgent() })
    assert.equal(typeof denial, 'string')
    assert.ok(denial.includes('tool_search'))
  } finally {
    await mounted.dispose()
  }
})

test('徽标：延迟行只标记状态，不带 token 估算', async () => {
  // 曾经这里断言"行投影带估算 token、客户端用它渲染"。估算整套撤掉了，理由：
  // 我们不知道用户装了什么 MCP，schema 大小差一个量级，任何估算都给不出可用的数，
  // 而给了数用户就拿它做决定（"7.4K 好像不多，不用延迟"）——主动误导。
  // 现在钉的是反面：徽标与详情行**不得**再出现 token 估算。
  //
  // 1.10 起芯片是**组级默认**控件：真相在 `s.deferConfigured`（项目组 > 全局组 > 旧 defer > 模式），
  // 逐工具例外由 `s.deferOverrides` 单独标出来。两条都钉：接线（状态从哪来）与样式（开着时哪个 class）。
  const client = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(client, /h\(DeferChip, \{[\s\S]{0,300}?on: s\.deferLocked \? false : \(\(s\.deferConfigured/, '芯片必须读组级默认，锁定态显示全量')
  assert.match(client, /overrides: s\.deferOverrides \?\? 0/, '芯片必须把逐工具例外传进去')
  // 芯片必须用「可点的药丸」原语（.dsh-mcp-chip），不是状态徽标（.dsh-mcp-badge）——
  // 用户在这块 UI 里已经学会"药丸 = 可点"（市场分类），沿用徽标会被当成只读状态。
  assert.match(client, /className: 'dsh-mcp-chip sm' \+ \(on \? ' sel' : ''\)/, '芯片必须复用 .dsh-mcp-chip 及其 .sel 选中态')
  // 芯片点下去**不能顺带选中那一行**（行本身是 role=button，冒泡会让"点开关"变成"选中"）。
  assert.match(client, /onClick: \(e\) => \{ e\.stopPropagation\(\); onClick\(\); \}/, '芯片必须 stopPropagation')
  // 行内开关的写路径：单台 RPC，项目作用域带 wsPath（两个项目可能同名）。
  assert.match(client, /const toggleDeferOne = \(s\) => \{[\s\S]{0,900}?'setDefer'/, '行内开关必须走单台 RPC setDefer')
  assert.match(client, /s\.scope === 'workspace' \? \{ name: s\.serverName, wsPath: scope, defer: next \} : \{ name: s\.serverName, defer: next \}/, '项目行必须带 wsPath')
  // 两个作用域的列表都要把动作传下去（少一个，那个作用域就退回"只能进编辑框"）。
  assert.equal((client.match(/onToggleDefer: toggleDeferOne/g) || []).length, 2, '全局与项目两个列表都要接上行内开关')
  assert.doesNotMatch(client, /toolEstTokens/, '行上不得再有估算 token（精确感是假的）')
  assert.doesNotMatch(client, /fmtTokens/, '不得再有 token 紧凑格式化')
  const host = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')
  assert.doesNotMatch(host, /toolEstTokens/, '行投影不得再算估算 token（全局与项目两路都不算）')
  // 加载方式不再由编辑表单拥有：它是组级/逐工具策略，写入口在列表芯片与「工具」页。
  // 表单里留一句说明，而不是一个会写旧 defer 的勾选。
  assert.match(client, /加载方式（延迟 \/ 全量）在服务器列表的芯片与「工具」页里改/, '编辑表单必须说明去哪改，不再重复开关')
})

test('「全部延迟」按钮在列表第一屏，不在底栏', async () => {
  // 用户原话：「功能的按钮在最下面还那么小，我都没注意到，差点以为没有呢」。
  // **位置与唯一性由 test/detail-panes.test.mjs 用真实渲染断言**（源码正则抓不住
  // "prop 还在但渲染处被挪回底栏"这种退化）。这里只留两条源码级的不变量：
  // 两个作用域都传这个动作，以及底栏不再承载它。
  const client = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.equal((client.match(/toolbarAction: deferAllAction/g) || []).length, 2, '全局与项目两个作用域都要把动作传给列表的过滤器行')
  // 底栏不得再放第二份：同一个概念两个渲染处，用户会在滚出视野时以为功能没了。
  assert.doesNotMatch(client, /action: \{\s*label: deferAll\.all/, 'ListFooter 不得再承载这个动作')
  // 估算 token 整套撤掉（徽标只标状态）。理由见 lib/index.js 的注释。
  assert.doesNotMatch(client, /toolEstTokens/, '行上不得再有估算 token')
  assert.doesNotMatch(client, /fmtTokens/, '不得再有 token 紧凑格式化')
  const host = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')
  assert.doesNotMatch(host, /toolEstTokens/, '行投影不得再算估算 token（全局与项目两路都不算）')
  // 估算器已整套删除，这条守的是"不许再加回来"。⚠️ 正则必须是**真名**
  // `estimateSchemaTokens`（单数）：曾经这里写成 `/estimateSchemasTokens/`（Schemas 复数），
  // 与真实函数名差一个 s，于是即使有人用真名把估算器加回来，这条断言也永远绿——
  // 生来就是空的守卫比没有守卫更坏（它给人"守住了"的错觉）。
  assert.doesNotMatch(host, /estimateSchemaTokens/, 'host 不得再导入估算器')
})

test('setDeferAll 不传 wsPath 时走全局分支（空串不得被解析成 cwd）', async () => {
  // Windows 上 realpathSync('') 返回 **cwd** 而不抛错。若用
  // `canonicalWorkspacePath(String(payload?.wsPath || ''))` 判真假，"没传 wsPath"会被
  // 解析成当前目录、误走项目分支，然后在没有 workspaceRegistry 的宿主上直接抛错。
  const mounted = await mountPlugin(
    [
      { serverName: 'alpha', transport: 'stdio', command: 'node' },
      { serverName: 'beta', transport: 'stdio', command: 'node' },
    ],
    { patchBody: TWO_ENTRY_PATCH },
  )
  try {
    const manager = mounted.ctx.get('toolboxMcp')
    const result = await manager.setDeferAll({ defer: true })
    assert.equal(result.changed, 2, '必须走全局分支，改 patch 里的两个条目')
    assert.match(await readFile(mounted.patchPath, 'utf8'), /alpha: deferred/)
    // 空串与空白同样算"没传"（全局分支；目标值反过来，才能看出真的改了）。
    assert.equal((await manager.setDeferAll({ defer: false, wsPath: '' })).changed, 2)
    assert.equal((await manager.setDeferAll({ defer: true, wsPath: '   ' })).changed, 2)
  } finally {
    await mounted.dispose()
  }
})


// ── R13a：目录体检（零新增 wire）─────────────────────────────────────────────
//
// 为什么需要它：三个 ToolSearch 参数（maxResults / maxCatalogChars / maxDiscovered）改完之后
// **什么都看不到**。唯一已有的信号是"目录因预算未列出 N 个工具名"——而它走 ctx.logger.warn，
// 只落在宿主进程日志里，面板完全不可见。于是"参数该调多大"只能靠猜。
//
// 这一条只做**能立刻算出来的部分**（延迟服务器、工具池大小、预算值），不假装知道
// "这次搜索会返回什么"——那要等模型真的搜一次，记录在会话日志里。
test('contextReport 带目录状态：预算、按需服务器、目录字符数（原 R13a 体检）', async () => {
  // 这份数据原来从 `toolSearchSettings().catalog` 出去（工具页的「目录体检」卡）。它是**观测**，
  // 不是配置，所以搬到 `contextReport`：工具页只负责配置，观测统一在一个页面里。
  // 断言的不变量一条没少：同源、与 deferServersOf 一致、不得碰工具清单、未组装时如实 null。
  const { deferServersOf } = await import('../lib/tool-search-config.js')
  const mounted = await mountPlugin(
    [{ serverName: 'deferme', transport: 'stdio', command: 'node', defer: true }],
    { patchBody: ONE_DEFERME_PATCH },
  )
  try {
    const manager = mounted.ctx.get('toolboxMcp')
    const settings = await manager.toolSearchSettings()
    // 工具页那个接口现在**只回答配置**，不再捎带观测量。
    assert.equal('catalog' in settings, false, 'toolSearchSettings 不该再带 catalog（观测归 contextReport）')

    const detail = await manager.contextReport()
    assert.ok(detail.catalog, 'contextReport 必须带 catalog（未接上时是 undefined）')
    // ① 预算与 settings **同源**：体检里的值不许是第二个真相源。
    assert.equal(detail.catalog.budget, settings.settings.maxCatalogChars ?? null)
    // ② 按需服务器与 deferServersOf 一致（同一个函数，不是重新实现一遍判断）。
    assert.deepEqual(Array.from(detail.catalog.deferredServers).sort(), Array.from(deferServersOf(mounted.ctx)).sort())
    assert.deepEqual(Array.from(detail.catalog.deferredServers), ['deferme'], '前置：这台必须是按需的')
    // ③ **不得碰工具清单**：`globalToolSchemas` 在缓存未命中时是宿主的全量 schema 深拷贝
    // （实测 735 工具 ≈ 92ms / 1.6–2MB），拿它算"可见工具数"等于让一次只读查询付全量枚举。
    assert.equal('globalToolCount' in detail.catalog, false,
      '不得报"可见工具数"：那需要 enumerating 全部 schema，副作用大于信息价值')
    // ④ 还没组装过目录时如实报 null——不编一个 0 出来。
    assert.equal(detail.catalog.lastAssembly, null, '未组装时必须 null（"还没跑过" ≠ "跑了但没截断"）')
  } finally {
    await mounted.dispose()
  }
})

test('contextReport：宿主连会话服务都没有时明确报错，而不是永远显示"没有会话在运行"', async () => {
  // 这两种情况在界面上长得一模一样，但一个是"你还没开会话"、一个是"这台宿主给不出会话"。
  // 后者必须报错：一个永远空着的面板会让人以为插件坏了，而错误条至少说得清。
  const mounted = await mountPlugin([], { sessionStore: false })
  try {
    const manager = mounted.ctx.get('toolboxMcp')
    await assert.rejects(() => manager.contextReport(), /会话服务/)
  } finally {
    await mounted.dispose()
  }
})

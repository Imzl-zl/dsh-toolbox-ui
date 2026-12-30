import { createScope as realCreateScope, scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { installAgentRuntime, resyncAllLiveAgents, setToolSearchRuntimeProvider, setToolVisibility } from '../lib/workspace-runtime.js'
import { projectMcpServers } from '../lib/workspace-runtime.js'
import { agentToolLoadingPolicy, setAgentToolLoadingPolicy } from '../lib/workspace-runtime.js'
// Internal-flow fixtures expose stable identities at bare and resolved URLs.
// Actual package/provider wiring is exercised in real-scope-identity.test.mjs.
const moduleRequire = createRequire(import.meta.url)
const hostModuleNames = new Map(['@deepseek-ai/dsh-scope', '@deepseek-ai/dsh-mcp-client', '@deepseek-ai/dsh-tools']
  .map(name => [pathToFileURL(moduleRequire.resolve(name)).href, name]))
const hostModuleName = name => hostModuleNames.get(name) ?? name
// 把一份 session 展开成真实 setup 契约的两个参数：setup(agentCtx, agent)。
const spawn = (s) => [s, s.sessionAgent]

// 官方 `McpClientHost` 的替身：协议与真宿主一致（`validate` / `mount` → `ready` 解析出状态句柄），
// 内部仍走夹具自己的 scope `plugin()`，所以 mounts / fiberErrors / pendingFiber 的时序语义不变。
// 迁移到 Host 后"连接态"的真相源是句柄的 `current()`，不再是猜 fiber 状态——替身必须照做，
// 否则"状态从哪来"这件事在测试里不可见。两个夹具共用它，避免各写一份。
const statusHandleOf = (fiber) => {
  // P5 的夹具：激活结束（fiber ACTIVE）之后，业务连接还可能要等一会儿才 connected。
  // 真实宿主就是这样——`entry.ready` 只表示挂载流程走完，连接态另有其事。
  const startedAt = Date.now()
  const listeners = new Set()
  let offCalls = 0
  let notifyTimer
  const stateNow = () => {
    if (terminalFailed) return 'failed'
    if (fiber.state === 3) return 'failed'
    if (fiber.state !== 2) return 'connecting'
    return Date.now() - startedAt < connectDelayMs ? 'connecting' : 'connected'
  }
  const armNotify = () => {
    if (connectDelayMs <= 0 || notifyTimer !== undefined) return
    notifyTimer = setTimeout(() => {
      notifyTimer = undefined
      for (const listener of [...listeners]) listener()
    }, connectDelayMs)
    notifyTimer.unref?.()
  }
  return {
    current() {
      const state = stateNow()
      armNotify()
      return state === 'connected' ? { state, toolCount: 0, connectedAt: Date.now() }
        : state === 'failed' ? { state, reason: 'reconnect-disabled' }
          : { state, attempt: 0 }
    },
    closure: () => ({ closeConfirmed: true }),
    onChange(cb) {
      listeners.add(cb)
      armNotify()
      return () => {
        offCalls += 1
        listeners.delete(cb)
        if (listeners.size === 0 && notifyTimer !== undefined) { clearTimeout(notifyTimer); notifyTimer = undefined }
      }
    },
    registers: () => false,
    // 监听器泄漏观测面（B1）：真实状态句柄的 off() 就是把回调从订阅集合移除，这里如实计数。
    activeListeners: () => listeners.size,
    offCalls: () => offCalls,
  }
};
class FakeMcpClientHost {
  constructor(owner) { this.owner = owner }
  validate(config) { return config }
  mount(config) {
    const fiber = this.owner.plugin({ apply: () => {}, inject: [], name: 'mcp-client', Config: undefined }, config);
    return { ready: Promise.resolve(fiber).then(() => statusHandleOf(fiber)), dispose: async () => closeOutcomeNext() };
  }
}
// 关闭结果可注入：P3 的回归要造出真实宿主可能的两种坏结局（关闭未确认 / 释放抛错）。
// 默认仍是"确认关闭"，其余用例不受影响。
let closeOutcome = { closeConfirmed: true }
const setCloseOutcome = (value) => { closeOutcome = value }
const closeOutcomeNext = () => {
  if (closeOutcome instanceof Error) throw closeOutcome
  return closeOutcome
}
// 连接态可延迟：P5 要能造出"激活已结束、业务还没连上"的真实中间态。
let connectDelayMs = 0
const setConnectDelay = (ms) => { connectDelayMs = ms }
// 终态失败可注入：P4 要能造出"宿主已经给出 failed 终态"的连接（重连耗尽 / 清理失败那一类）。
let terminalFailed = false
const setTerminalFailed = (value) => { terminalFailed = value }

test('project MCP defer flag reaches the ToolSearch config bridge', async () => {
  // 项目级共享连接是 `connectionCtx.plugin(...)` 建出来的，**不进 loader 树**，所以
  // allMcpEntries(ctx) 看不见它。ToolSearch 的"已知服务器 + defer 标志"因此必须有第二个
  // 来源，否则 UI 上项目服务器的"延迟加载"复选框是个静默 no-op。
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const { deferServersOf, serverNamesOf } = await import('../lib/tool-search-config.js')
  const fixture = await createRuntimeFixture({
    deferTools: false,
    extraServers: { deferred: { command: 'run-deferred', defer: true }, plain: { command: 'run-plain' } },
  })
  try {
    install(fixture.ctx)
    const created = await fixture.agentsService.create({ setup: undefined })
    await created.setup(...spawn(fixture.agentCtx))

    assert.deepEqual(projectMcpServers(fixture.ctx).sort((a, b) => a.name.localeCompare(b.name)), [
      { name: 'db', defer: false, wsPath: fixture.wsRoot },
      { name: 'deferred', defer: true, wsPath: fixture.wsRoot },
      { name: 'plain', defer: false, wsPath: fixture.wsRoot },
    ])
    // 全局族（loader 条目）与项目族（共享连接）合并成同一张表；项目族只取**本会话所在项目**。
    const agent = fixture.agentCtx.sessionAgent
    assert.deepEqual(serverNamesOf(fixture.ctx, agent).sort(), ['db', 'deferred', 'exa', 'github', 'plain'])
    assert.deepEqual(deferServersOf(fixture.ctx, agent), ['deferred'])

    // 项目策略随挂载进入会话状态；面板保存后由 setAgentToolLoadingPolicy 就地更新存活会话
    // （视图按 revision 自愈，不需要重连）。两个方向都钉住，避免"只写盘不生效"。
    // 没配过时是"跟随既有行为"（mode: legacy），不是 undefined：读侧归一后永远是一份可用策略。
    assert.deepEqual(agentToolLoadingPolicy(agent), { mode: 'legacy', groups: {}, tools: {} })
    const policy = { mode: 'recommended', groups: {}, tools: {} }
    assert.equal(setAgentToolLoadingPolicy(fixture.ctx, fixture.wsRoot, policy), 1, '本项目有 1 个存活会话')
    assert.deepEqual(agentToolLoadingPolicy(agent), policy)
    assert.equal(setAgentToolLoadingPolicy(fixture.ctx, fixture.wsRoot + '-other', policy), 0, '别的项目不受影响')
  } finally {
    await fixture.cleanup()
  }
})

test('deferred 项目工具在首轮投射前就按策略隐藏', async () => {
  // 0.3 Native 的真实首轮回归：连接挂载发生在 `agent/created` 里，投影时 ToolSearch 的
  // visibility 钩子会读本会话的项目加载策略。策略若等到挂载循环结束才写进 state，
  // 第一次 `syncSessionProjectTools` 会把 deferred 工具当常驻注册，直到下一次发现触发
  // 重算才撤销 —— 模型在首轮请求里就看到了本不该出现的 schema。这里用进程内可见性
  // 钩子把同一时序钉住：deferTools: false 让工具在挂载时已就绪，策略必须在首次投影前可见。
  const { installAgentRuntime: install, setToolVisibility } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ deferTools: false, toolLoading: { groups: { db: 'deferred' } } })
  try {
    install(fixture.ctx)
    setToolVisibility(fixture.ctx, (agent, name) => {
      if (!name.startsWith('mcp__db__')) return true
      return agentToolLoadingPolicy(agent)?.groups?.db !== 'deferred'
    })
    const created = await fixture.agentsService.create({ setup: undefined })
    await created.setup(...spawn(fixture.agentCtx))
    assert.deepEqual(fixture.ownToolNames(fixture.agentCtx), [], 'deferred 的项目工具不得进入会话 own 层')
  } finally {
    await fixture.cleanup()
  }
})

/** 轮询等待一个条件成立（空闲回收这类计时器行为需要它）。 */
async function waitFor(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await predicate()) return true
    if (Date.now() > deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

// 模拟 cordis `ctx.effect()` 的返回语义：立即同步执行 factory、把它返回的 disposer 交给一个
// 幂等 wrapper（cordis 用 runner.epoch 保证同一 effect 只 dispose 一次），wrapper 透传 disposer
// 的返回值（异步 disposer 的 teardown promise 会被 Fiber._unload await）。
// 早先的替身返回的是空函数、且 sink 为空时连 factory 都不执行，会掩盖两类真实缺陷：
// 「HMR 撤回走的是不是官方 disposer」与「teardown 有没有被交回宿主」。
function makeEffect(sinks) {
  return (factory) => {
    const disposer = factory()
    let done = false
    const wrapper = () => {
      if (done) return undefined
      done = true
      return typeof disposer === 'function' ? disposer() : undefined
    }
    for (const sink of sinks) if (sink) sink.push(wrapper)
    return wrapper
  }
}
// 作用域已销毁的 ctx：cordis 的 effect() 开头就 assertActive()，我们照抄这条语义。
function makeInactiveEffect() {
  return () => { throw new Error('INACTIVE_EFFECT') }
}

// deferTools 默认 true = 生产时序：真实 mcp-client 的 apply 在 cordis 的微任务里才跑，工具要等
// connect + tools/list 才注册，所以 setup 当场看到的一定是空集，投射完全依赖后续 tools/change。
// 需要「工具已就绪」的用例显式调用 await fixture.connectAll()。
async function createRuntimeFixture({ deferTools = true, extraServers = {}, idleTimeoutMs, readyTimeoutMs, pendingFiber = false, fiberErrors = {}, synchronousFailure = false, exclude = ['github'], toolLoading } = {}) {
  const wsRoot = await mkdtemp(join(tmpdir(), 'dsh-mcp-rt-'))
  await mkdir(join(wsRoot, '.dsh'), { recursive: true })
  await writeFile(join(wsRoot, '.dsh', 'mcp.json'), JSON.stringify({
    mcpServers: {
      db: {
        command: 'psql',
        env: { KEY: '${KEY}' },
        ...(idleTimeoutMs === undefined ? {} : { idleTimeoutMs }),
        ...(readyTimeoutMs === undefined ? {} : { readyTimeoutMs }),
      },
      ...extraServers,
    },
    exclude,
    ...(toolLoading === undefined ? {} : { toolLoading }),
  }, null, 2))
  const restrictCalls = []
  const restrictReleases = []
  const mounts = []
  const effects = []
  const handlers = {}
  // 事件 -> 监听器集合（0.3 起同一事件允许运行时装一个、工具目录也装一个）。
  const handlerLists = {}
  const warns = []
  const errors = []
  // 模拟宿主 ToolRuntime 的“按作用域”工具表：scopeKey -> [{name, ...}]。
  // 共享连接把工具注册进它的作用域层，会话侧按 scopeKey 读取并投射进 own 层。
  const scopedTools = new Map() // scopeKey -> Map<name, def>
  const agentOwnTools = new Map() // agent -> Map<name, def>
  // 契约如实：ctx 与 agent 分离（真实宿主里 setup 的第二参数才是 agent，
  // ctx 上没有 agent 属性）。命名 sessionAgent 而不是 agent，
  // 这样任何读 `agentCtx.agent` 的错读在替身里也拿不到东西。
  const ctxAgentObj = { id: 'a1', session: { header: { cwd: wsRoot } } }
  const registeredWorkspaces = [{ path: wsRoot, title: 'ws' }]
  const agentCtx = {
    sessionAgent: ctxAgentObj,
    plugin(plugin, config) {
      // 会话不再直接挂 mcp-client；保留以便断言“没有走旧的每会话挂载路径”。
      mounts.push([plugin, config])
      const fiber = Promise.resolve()
      fiber.catch = () => fiber
      return fiber
    },
    tools: {
      restrict(filter) {
        restrictCalls.push(filter)
        const release = { filter, disposed: false }
        restrictReleases.push(release)
        return () => { release.disposed = true }
      },
      register(def) {
        let own = agentOwnTools.get(ctxAgentObj)
        if (!own) { own = new Map(); agentOwnTools.set(ctxAgentObj, own) }
        own.set(def.name, def)
        return () => { own.delete(def.name) }
      },
    },
    effect: makeEffect([effects]),
  }
  ctxAgentObj.ctx = agentCtx
  // 宿主创建事务的替身。真实宿主在 publish 前 await `agent/created` 的串行监听器，而本插件现在
  // 就挂在那上面（不再包装 agents.create/resume）。所以这里把旧调用点 `.setup(agentCtx, agent)`
  // 转发成一次**真实的事件派发**：测试驱动的是新路径，而不是替身自己编的捷径。
  // 刻意**不用 `?.`**：订阅缺失时必须当场抛错，否则挂载静默不发生，而"什么都没发生"类断言
  //（例如禁用 server 时 mounts.length === 0）会空过 —— 那种绿是假的。
  const dispatch = (agent) => {
    const listener = handlers['agent/created']
    if (typeof listener !== 'function') throw new Error('夹具：本测试没有安装 agent/created 订阅（installAgentRuntime 未调用？）')
    return listener({ agent })
  }
  const listedAgents = []
  const agentsService = {
    list: () => listedAgents,
    create() { return { setup: (_agentCtx, agent) => dispatch(agent) } },
    resume() { return { setup: (_agentCtx, agent) => dispatch(agent) } },
  }
  const injections = []
  // 共享连接的 createScope 替身：建一个 scopeKey 的工具表，plugin() 时按 config.serverName
  // 注册两个工具（模拟 mcp-client 连接就绪后注册 mcp__<server>__*）。
  const createdScopes = []
  let connectionCount = 0            // 建立了几条底层连接（共享的关键指标）
  const sharedClientCalls = []       // 底层连接收到的调用（含 session 标记），验证多路复用不串
  const publishTargets = new Map()   // scopeKey -> serverName（用于 deferTools 时延后注册）
  const logExporters = []            // ensureLogCapture 挂上来的 exporter（模拟 cordis LoggerService）
  const publish = (scopeKey, srv) => {
    let table = scopedTools.get(scopeKey)
    if (!table) { table = new Map(); scopedTools.set(scopeKey, table) }
    const mkDef = (raw) => ({
      name: `mcp__${srv}__${raw}`,
      description: `${srv}.${raw}`,
      parameters: {},
      output: { schema: {}, render: () => [] },
      // 代理执行 = 转发到这条共享连接；按 JSON-RPC 语义各调用独立异步返回。
      execute: async (args) => {
        const id = sharedClientCalls.length
        sharedClientCalls.push({ id, tool: `${srv}.${raw}`, args })
        await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 8)))
        return { content: [{ type: 'text', text: `${raw}:${args?.echo ?? ''}` }] }
      },
    })
    table.set(`mcp__${srv}__x`, mkDef('x'))
    table.set(`mcp__${srv}__y`, mkDef('y'))
  }
  const scopeModule = {
    scopeOf,
    // 真实宿主 dsh-scope 都导出 scopeParentOf：catalog.own() 在 loader 存在时依赖它判归属；
    // 替身缺这个导出会让所有项目连接投射被判定为 UNSUPPORTED（假红）。
    scopeParentOf,
    createScope(_ctx, scopeKey) {      scopedTools.set(scopeKey, new Map())
      // fiber 的形状与 cordis `ctx.plugin()` 的返回值对齐：thenable（await 它等到启动结束）
      // 且带一个状态代号（0=waiting 未激活、2=ACTIVE、3=failed），面板的行状态直接读它。
      const scopedCtx = {
        plugin(plugin, config) {
          mounts.push([plugin, config])
          connectionCount += 1
          if (synchronousFailure) throw new Error('synchronous start failure')
          // 每 (ws,server) 只应 +1
          publishTargets.set(scopeKey, config.serverName)
          if (!deferTools) publish(scopeKey, config.serverName)
          // fiberErrors：模拟"官方 apply 自己拒绝"（serverName 已被占用、配置被宿主拒绝）。
          // 这条路径上真实错误就是唯一线索，所以替身必须真的拒绝，而不是给个假的成功 fiber。
          const failure = fiberErrors[config.serverName]
          if (failure !== undefined) {
            const rejected = Promise.reject(new Error(failure))
            rejected.catch(() => {})                 // 真实 catch：没人 await 时也不产生 unhandledRejection
            rejected.state = 3
            return rejected
          }
          // pendingFiber：模拟"连接还没就绪"（真实 mcp-client 的 apply 要等 connect + tools/list 结束）。
          // 永不 settle 的 thenable 因此能把"等就绪"这件事变成可测的时序，而不是靠注入定时器。
          const fiber = pendingFiber ? new Promise(() => {}) : Promise.resolve()
          fiber.catch = () => fiber
          fiber.state = pendingFiber ? 0 : 2
          return fiber
        },
        // 与 cordis 的 Context.extend 一致：子 ctx 原型继承父 ctx，meta 作为自有属性遮蔽继承值。
        // 插件给连接 ctx 挂一个独有 root 就是走这里（见 createSharedConnection 的判重键说明）。
        extend(meta = {}) { return Object.assign(Object.create(this), meta) },
        // 0.3：官方 Host 的服务名固定为 `mcpClientHost`，生产里必须 `ctx.isolate()` 才不撞。
        // 替身世界已经按 scopeKey 一 scope 一连接，所以隔离是恒等映射——但这条**必须存在**，
        // 否则"忘了隔离"这个真实事故在测试里永远不出现（W0 E3 就踩过）。
        isolate() { return this },
      }
      const tagged = realCreateScope({ plugin: () => ({ ctx: scopedCtx, dispose() {} }) }, scopeKey)
      const scope = {
        key: scopeKey, ctx: tagged.ctx, disposed: false,
        // 模拟真实 quiesceFiber 的异步 teardown：serverName 在 teardown 完成后才归还。
        dispose() { this.disposed = true; scopedTools.delete(scopeKey); return new Promise((resolve) => setTimeout(() => { connectionCount -= 1; resolve() }, 5)) },
      }
      createdScopes.push(scope)
      return scope
    },
  }
  // 全局工具的真相源：作用域故障判定要能造出「工具出现在全局视图」这一事实，所以它是可写的。
  const globalSchemas = [{ name: 'mcp__github__a' }, { name: 'mcp__exa__b' }]
  // 读面调用账本：宿主里 `get(name, scope)` 就是 `view(scope).visible.get(name)`，所以逐工具
  // get() 等于把整张表重建 N 次。替身必须把这几种重建暴露出来，否则这类 N+1 在测试里不可见。
  const toolReads = { views: [], schemas: 0, getAll: 0, globalSchemas: 0, gets: 0 }
  let failToolReads = false
  // 真宿主的 register() 会同步派发 tools/change；替身默认关掉（否则每个用例都要处理重入），
  // 需要验证这条时序的用例显式打开。
  const registerCalls = []
  let emitsOnRegister = false
  // 合并视图对同一个工具必须返回**同一个对象**（真实宿主如此），否则「身份相同 ⇒ 不是我注册的」
  // 这条归属判定在替身里永远不成立，测试会假绿。
  const globalDefs = new Map()
  const globalDefOf = (schema) => {
    let definition = globalDefs.get(schema.name)
    // 0.3：目录读的是**定义**（含 parameters/description），schema 由宿主 projectToolSchema 派生。
    if (!definition) { definition = { name: schema.name, description: '', parameters: {} }; globalDefs.set(schema.name, definition) }
    return definition
  }
  // 记录每个共享连接拿到的状态句柄：B1 要断言等待超时/取消后订阅确实被 off 掉。
  const statusHandles = []
  class RecordingMcpClientHost extends FakeMcpClientHost {
    mount(config) {
      const mounted = super.mount(config)
      return { ...mounted, ready: mounted.ready.then((handle) => { statusHandles.push(handle); return handle }) }
    }
  }
  const mcpModule = { McpClientHost: RecordingMcpClientHost }
  const ctx = {
    baseUrl: import.meta.url,
    loader: {
      entries: () => [
        { options: { name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'github' } } },
        { options: { name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'exa' } } },
      ],
      import: async (specifier) => {
        const name = hostModuleName(specifier)
        if (name === '@deepseek-ai/dsh-scope') return scopeModule
        if (name === '@deepseek-ai/dsh-tools') return { default: ToolRuntime }
        assert.equal(name, '@deepseek-ai/dsh-mcp-client')
        return mcpModule
      },
    },
    // 全局工具（用于 exclude/restrict 展开）在无 scope 时返回；带 scopeKey 时返回该共享连接注册的工具。
    // 形状照抄 dsh-tools：view() 是唯一的重建入口，get()/schemas() 都是它上面的投影。
    tools: {
      constructor: ToolRuntime,
      view(scope) {
        toolReads.views.push(scope)
        if (failToolReads) throw new Error('host tool view unavailable')
        const visible = new Map(globalSchemas.map((schema) => [schema.name, globalDefOf(schema)]))
        if (scope !== undefined) {
          for (const [name, definition] of scopedTools.get(scope) ?? []) visible.set(name, definition)
        }
        return { visible, knownNames: new Set(visible.keys()), restrictableNames: new Set(visible.keys()) }
      },
      schemas(scope) {
        toolReads.schemas += 1
        // 全局视图（scope 缺省）单独计数：R4 要区分「枚举全局清单一次」与「按作用域读」。
        if (scope === undefined) toolReads.globalSchemas += 1
        if (failToolReads) throw new Error('host tool view unavailable')
        return [...this.view(scope).visible.values()].map((definition) => this.schemaOf(definition, true))
      },
      // 0.3 的唯一公开读面：按 viewer 作用域返回**定义**（同一对象身份）。
      getAll(scope) {
        toolReads.getAll += 1
        if (scope === undefined) toolReads.globalSchemas += 1
        if (failToolReads) throw new Error('host tool view unavailable')
        return [...this.view(scope).visible.values()]
      },
      schemaOf(definition, detachParameters) {
        // detach=true 在宿主里是深拷贝（snapshotJsonValue）；替身照做，免得投影形状与宿主分岔。
        const parameters = detachParameters ? structuredClone(definition.parameters) : definition.parameters
        return { name: definition.name, description: definition.description, parameters }
      },
      get(name, scope) {
        toolReads.gets += 1
        if (failToolReads) throw new Error('host tool view unavailable')
        return this.view(scope).visible.get(name)
      },
    },
    get(name) {
      if (name === 'agents') return agentsService;
      if (name === 'tools') return ctx.tools;
      // 项目级写路径要求目标是已注册的工作区：真实宿主里这个项目就是被打开的那个。
      if (name === 'workspaceRegistry') return { list: () => registeredWorkspaces };
      return undefined;
    },
    inject(dependencies, callback) {
      const entry = { dependencies, callback, disposed: false }
      injections.push(entry)
      return { dispose() { entry.disposed = true } }
    },
    // 与 cordis 一致：注销时监听器真的从表里消失（否则「卸载后不该再收到事件」这类断言是假的）。
    // 0.3 起同一事件可以有多个监听者（运行时装一个、工具目录也装一个），所以按事件维护集合，
    // 替身若只留最后一个 handler，会让其中一个订阅方静默收不到事件。
    on(event, handler) {
      const list = handlerLists[event] ??= new Set()
      list.add(handler)
      handlers[event] ??= (...args) => Promise.all([...list].map((fn) => fn(...args)))
      return () => {
        list.delete(handler)
        if (list.size === 0) { delete handlerLists[event]; delete handlers[event] }
      }
    },
    effect: makeEffect([effects]),
    logger: {
      warn: (message) => warns.push(message), error: (message) => errors.push(message), info: () => {},
      // mcp-client 不暴露连接事件，面板靠 ctx.logger.exporter 订阅它的日志判定连接失败。
      buffer: [],
      exporter: (exp) => { logExporters.push(exp); return () => { const at = logExporters.indexOf(exp); if (at >= 0) logExporters.splice(at, 1) } },
    },
  }
  agentCtx[Symbol.for('cordis.root')] = ctx
  const sessionDisposers = []
  const fixture = {
    wsRoot, agentCtx, agentsService, ctx, restrictCalls, restrictReleases, mounts, effects, handlers, warns, errors, scopedTools, agentOwnTools, createdScopes,
    setLiveAgents(agents) { listedAgents.splice(0, listedAgents.length, ...agents) },
    async provideLateAgents() {
      const pending = injections.filter((entry) => !entry.disposed && entry.dependencies.includes('agents'))
      return Promise.all(pending.map((entry) => entry.callback()))
    },
    registerWorkspace(path, title = 'registered') {
      registeredWorkspaces.push({ path, title })
    },
    replaceWorkspaces(entries) {
      registeredWorkspaces.splice(0, registeredWorkspaces.length, ...entries)
    },
    statusHandles,
    globalSchemas,
    toolReads,
    registerCalls,
    emitsOnRegister() { return emitsOnRegister },
    setEmitsOnRegister(on) { emitsOnRegister = on === true },
    resetRegisterCalls() { registerCalls.length = 0 },
    setGlobalTools(names) { globalSchemas.splice(0, globalSchemas.length, ...names.map((name) => ({ name }))) },
    failToolReads(on) { failToolReads = on === true },
    resetToolReads() { toolReads.views.length = 0; toolReads.schemas = 0; toolReads.getAll = 0; toolReads.globalSchemas = 0; toolReads.gets = 0 },
    scopedViewReads() { return toolReads.views.filter((scope) => scope !== undefined) },
    globalViewReads() { return toolReads.views.filter((scope) => scope === undefined) },
    sessionDisposers,
    get connectionCount() { return connectionCount },
    sharedClientCalls,
    // 让连接“就绪”：注册工具并广播 tools/change，等价于真实 mcp-client connect + tools/list 完成。
    publishTools(scope) {
      publish(scope.key, publishTargets.get(scope.key))
      return handlers['tools/change']?.()
    },
    // 让当前所有共享连接就绪一次（生产主路径：setup 之后才有工具）。
    async connectAll() {
      for (const scope of createdScopes) {
        if (scope.disposed) continue
        publish(scope.key, publishTargets.get(scope.key))
      }
      await handlers['tools/change']?.()
    },
    ownToolNames(session) { return [...(agentOwnTools.get(session.sessionAgent) ?? new Map()).keys()].sort() },
    ownDefinitions(session) { return new Map(agentOwnTools.get(session.sessionAgent) ?? new Map()) },
    // mcp-client 的每一次 tools/list 同步都重建定义对象（同一批名字、新对象）：重连、list_changed 都是这个形状。
    republish(serverName) {
      for (const [scopeKey, name] of publishTargets) {
        if (name === serverName && scopedTools.has(scopeKey)) publish(scopeKey, serverName)
      }
    },
    currentDefinition(serverName, rawName) {
      for (const [scopeKey, name] of publishTargets) {
        if (name !== serverName) continue
        const found = scopedTools.get(scopeKey)?.get(`mcp__${serverName}__${rawName}`)
        if (found !== undefined) return found
      }
      return undefined
    },
    // 模拟 mcp-client 写一条日志（正文带 mcp-client(<serverName>)，与官方 label 一致；真实
    // cordis 的 message.name 是 hyphenate(fiber.name) = 'mcp-client'，不含括号）。
    emitMcpLog(type, text) {
      const record = { type, name: 'mcp-client', args: [text], ts: Date.now() }
      for (const exp of [...logExporters]) exp.export(record)
      return record
    },
    // 会话替身留下的 disposer 一律在收尾时跑掉：否则模块级的会话记录会在同文件的用例之间累积，
    // 把「会话销毁没清理」这类缺陷盖住。
    async cleanup() {
      for (const dispose of sessionDisposers.splice(0)) { try { await dispose() } catch { /* noop */ } }
      await rm(wsRoot, { recursive: true, force: true })
    },
  }
  return fixture
}


// 构造一个会话替身：tools.register 写入该会话的 own 层；effect(fn) 按 cordis 语义立即执行 fn，
// 返回幂等 disposer。session.dispose() 依序跑掉本会话所有 effect 的 disposer 并等待它们的
// teardown promise —— 等价于 cordis 销毁 agent scope 时做的事。
function makeSession(fixture, id, effectSink = null, cwd = fixture.wsRoot) {
  const own = []
  let active = true
  // 契约如实：真实宿主里 setup 的第二个参数才是 agent
  // （dsh-agent-loop: `setup?.(prepared.agent.ctx, prepared.agent)`），ctx 上没有 agent 属性。
  // 早年这里把 agent 挂在 ctx 上，于是 `agentCtx.agent` 这种错读在替身里“能跑”，
  // 却在真实宿主抛 `cannot get property "agent" without inject`，而 40+ 个用例全部假通过。
  // 因此替身把两者分开：ctx 用 session，agent 用 sessionAgent，调用方必须传两个参数。
  const sessionAgent = { id, session: { header: { cwd } } }
  const session = {
    [Symbol.for('cordis.root')]: fixture.ctx,
    plugin: () => { throw new Error('会话不应直接挂 mcp-client') },
    tools: {
      restrict: () => () => {},
      // 与真宿主一致：同一层里同名工具重复注册**直接抛错**（dsh-tools 的 NamedEntries 语义），
      // 并且 register() 会同步派发 tools/change（ScopedLayers.onChange）—— 这两条都是真宿主上
      // 会咬人的时序，替身不建模就只能靠隔离进程才发现。
      register(def) {
        fixture.registerCalls.push(def.name)
        const table = fixture.agentOwnTools.get(sessionAgent) ?? new Map()
        if (table.has(def.name)) throw new Error(`tool "${def.name}" is already registered in this scope`)
        table.set(def.name, def)
        fixture.agentOwnTools.set(sessionAgent, table)
        if (fixture.emitsOnRegister()) fixture.handlers['tools/change']?.()
        return () => table.delete(def.name)
      },
    },
    // cordis 的 effect() 开头就 assertActive()：作用域销毁后再登记生命周期会直接抛。
    // 这正是本模块赖以判定「会话已在建连期间结束」的官方面，必须在替身里如实建模。
    effect(factory) {
      if (!active) throw new Error('INACTIVE_EFFECT')
      return makeEffect([own, effectSink])(factory)
    },
    async dispose() { active = false; await Promise.all(own.splice(0).map((fn) => fn())) },
  }
  sessionAgent.ctx = session
  fixture.sessionDisposers.push(() => session.dispose())
  // 铺开 ctx 的方法（tools/effect/dispose），另带 sessionAgent：
  // 调用方写 setup(A, A.sessionAgent)，而 A 上**没有** agent 属性。
  return { ...session, ctx: session, sessionAgent }
}

test('agent runtime decorator composes create/resume and applies workspace scope', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    const created = await fixture.agentsService.create({ setup: undefined })
    const resumed = await fixture.agentsService.resume({ setup: undefined })

    // 包装后 setup 是 compose 版本；调用它模拟真实 agent setup。
    await created.setup(fixture.agentCtx, fixture.agentCtx.sessionAgent)
    await resumed.setup(fixture.agentCtx, fixture.agentCtx.sessionAgent)

    // 项目配置中的服务器被尝试挂载（本测试环境无 @deepseek-ai/dsh-mcp-client，挂载被容错跳过）。
    assert.ok(fixture.mounts.length === 0 || fixture.mounts[0][1].serverName === 'db')
    // exclude['github'] 展开为当前全局工具名 mcp__github__a 并应用 restrict。
    assert.ok(fixture.restrictCalls.length >= 1)
    const deny = fixture.restrictCalls.at(-1).deny
    assert.deepEqual(deny, ['mcp__github__a'])
    // agent 创建不被 mcp 模块加载失败阻断。
    assert.equal(typeof created.setup, 'function')
  } finally {
    await fixture.cleanup()
  }
})

test('resyncAllLiveAgents calls the shared ToolSearch runtime to reconcile CUA prompt scopes', async () => {
  const fixture = await createRuntimeFixture({ exclude: [] })
  try {
    installAgentRuntime(fixture.ctx)
    const created = fixture.agentsService.create({ setup: undefined })
    await created.setup(fixture.agentCtx, fixture.agentCtx.sessionAgent)
    const calls = []
    setToolSearchRuntimeProvider(fixture.ctx, {
      nativeDeferralFor: (agent) => ({ mode: 'native', deferred: new Set() }),
      syncCuaGuidanceFor: (agent) => calls.push(agent),
    })

    resyncAllLiveAgents(fixture.ctx)
    assert.deepEqual(calls, [fixture.agentCtx.sessionAgent], 'live policy sync must reach the exact Agent runtime')
  } finally {
    setToolSearchRuntimeProvider(fixture.ctx, undefined)
    await fixture.cleanup()
  }
})

test('agent runtime skips disabled servers and handles missing config', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  const empty = await mkdtemp(join(tmpdir(), 'dsh-mcp-rt-'))
  try {
    await writeFile(join(fixture.wsRoot, '.dsh', 'mcp.json'), JSON.stringify({
      mcpServers: { off: { command: 'node', disabled: true } },
    }, null, 2))
    install(fixture.ctx)
    const created = await fixture.agentsService.create({ setup: undefined })
    await created.setup(fixture.agentCtx, fixture.agentCtx.sessionAgent)
    // disabled 服务器不挂载。
    assert.equal(fixture.mounts.length, 0)

    // 无 .dsh/mcp.json 的目录：挂载顺利跑完，无 restrict、无挂载。
    // （挂载点现在是 agent/created，所以这里直接派发事件，而不是造一个 agents 服务替身。）
    const plainCtx = { ...fixture.ctx, tools: { schemas: () => [] } }
    install(plainCtx)
    const plainAgent = {
      ctx: { effect: () => () => {}, tools: { restrict: () => { throw new Error('must not restrict') } } },
      session: { header: { cwd: empty } },
    }
    await fixture.handlers['agent/created']({ agent: plainAgent })
    assert.equal(fixture.mounts.length, 0)
  } finally {
    await fixture.cleanup()
    await rm(empty, { recursive: true, force: true })
  }
})

test('tools/change reconciles workspace restrict when global tools change', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    const created = await fixture.agentsService.create({ setup: undefined })
    await created.setup(fixture.agentCtx, fixture.agentCtx.sessionAgent)
    const before = fixture.restrictCalls.length

    // 全局工具集变化（新增 github 工具），reconcile 重新应用 restrict（key 变化）。
    fixture.setGlobalTools(['mcp__github__a', 'mcp__github__b', 'mcp__exa__c'])
    await fixture.handlers['tools/change']()
    assert.ok(fixture.restrictCalls.length > before)
    assert.deepEqual(fixture.restrictCalls.at(-1).deny, ['mcp__github__a', 'mcp__github__b'])

    // 无变化的 change 不重复 restrict（restrictKey 相同）。
    const stable = fixture.restrictCalls.length
    await fixture.handlers['tools/change']()
    assert.equal(fixture.restrictCalls.length, stable)
  } finally {
    await fixture.cleanup()
  }
})

test('exclude owner disambiguation never denies ambiguous names (double underscore safe)', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    // 全局同时存在 my 与 my__server：mcp__my__server__x 的归属在两者间歧义
    // （可能是 my 的 raw tool server__x，也可能是 my__server 的 x）。
    fixture.ctx.loader = {
      ...fixture.ctx.loader,
      entries: () => [
        { options: { name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'my' } } },
        { options: { name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'my__server' } } },
      ],
    }
    fixture.setGlobalTools(['mcp__my__server__x'])
    await writeFile(join(fixture.wsRoot, '.dsh', 'mcp.json'), JSON.stringify({
      mcpServers: { db: { command: 'psql' } },
      exclude: ['my__server'],
    }, null, 2))
    install(fixture.ctx)
    const created = await fixture.agentsService.create({ setup: undefined })
    await created.setup(fixture.agentCtx, fixture.agentCtx.sessionAgent)
    // 旧逻辑会把 mcp__my__server__x 计入 deny（误伤 my）；新逻辑归属歧义时保守不拒。
    assert.equal(fixture.restrictCalls.length, 0)
  } finally {
    await fixture.cleanup()
  }
})

test('mount failures are recorded for observability instead of silently dropped', async () => {
  const { installAgentRuntime: install, workspaceMountErrorsView } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    await writeFile(join(fixture.wsRoot, '.dsh', 'mcp.json'), JSON.stringify({
      mcpServers: { db: { command: 'psql', failOnStartupError: true } },
      exclude: [],
    }, null, 2))
    // 显式制造解析失败，而不是依赖「宿主包碰巧不在 node_modules 里」这种偶然。
    fixture.ctx.loader.import = async () => { throw new Error('模拟：宿主未提供 mcp-client') }
    install(fixture.ctx)
    const created = await fixture.agentsService.create({ setup: undefined })
    // setup 不被挂载失败阻断（compose 不 drive），失败被记录而非静默吞掉。
    await created.setup(fixture.agentCtx, fixture.agentCtx.sessionAgent)
    const records = workspaceMountErrorsView(fixture.wsRoot)
    assert.equal(records.length, 1)
    assert.equal(records[0].serverName, 'db')
    assert.ok(records[0].error.length > 0)
  } finally {
    await fixture.cleanup()
  }
})

test('a serverName taken in the registration scope is reported with the official reason, the owner and the root cause', async () => {
  const rt = await import('../lib/workspace-runtime.js')
  // 官方 apply 拒绝时抛的就是这句（serverName 已被同一注册作用域里的另一个实例占用）。
  const conflict = 'mcp-client: serverName "exa" is already in use by another mcp-client instance — pick a unique serverName in cordis.yml'
  const fixture = await createRuntimeFixture({ extraServers: { exa: { command: 'exa-mcp' } }, fiberErrors: { exa: conflict } })
  try {
    rt.installAgentRuntime(fixture.ctx)
    const session = makeSession(fixture, 'mount-conflict-1')
    const created = await fixture.agentsService.create({ setup: undefined })
    await created.setup(session.ctx, session.sessionAgent)

    const failures = rt.workspaceMountErrorsView(fixture.wsRoot)
    const entry = failures.find((failure) => failure.serverName === 'exa')
    assert.ok(entry, `占用必须记账：${JSON.stringify(failures)}`)
    // 官方原文是唯一事实来源：我们的措辞（"共享连接启动失败（fiber 3）"）会把线索丢掉。
    assert.match(entry.error, /is already in use/)
    assert.doesNotMatch(entry.error, /共享连接启动失败（fiber/)
    // 「和谁同名」：夹具里 exa 是全局 loader 条目，owner 因此报得出来。
    assert.match(entry.error, /同名条目：全局 MCP/)
    // 「为什么只有这个宿主会占用」：这条不变量本该由结构保证（见 createSharedConnection）。
    assert.match(entry.error, /@deepseek-ai\/dsh-scope 是否被解析成了多份实例/)
    // 同一轮里没被占用的 server 照常挂载，不许被记成失败。
    assert.equal(failures.some((failure) => failure.serverName === 'db'), false, JSON.stringify(failures))
  } finally {
    await fixture.cleanup()
  }
})

test('workspace MCPs resolve through the host loader rather than the plugin own path', async () => {
  // 插件自己 import 时，Node 以插件真实路径为基点解析，在 link / pnpm 安装下找不到
  // dsh 自带的 mcp-client（全局 MCP 走 loader 所以一直正常，只有项目 MCP 会挂）。
  const { installAgentRuntime: install, workspaceMountErrorsView } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    const resolved = []
    const scopeMod = {
      scopeOf,
      createScope(_ctx, scopeKey) {
        const scopedCtx = {
          plugin: (plugin, config) => { fixture.mounts.push([plugin, config]); const f = Promise.resolve(); f.catch = () => f; f.state = 2; return f },
          // 官方 Host 的固定服务名要隔离；替身世界里隔离是恒等映射（见 createRuntimeFixture 的说明）。
          isolate() { return this },
          // ctx.extend 是 cordis context 契约的一部分（插件给连接 ctx 挂独有 root 就走它），
          // 替身少了它会让"挂载真的发生"这条断言假失败——那是替身失真，不是插件的问题。
          extend(meta = {}) { return Object.assign(Object.create(this), meta) },
        }
        return realCreateScope({ plugin: () => ({ ctx: scopedCtx, dispose() {} }) }, scopeKey)
      },
    }
    const importHost = fixture.ctx.loader.import
    fixture.ctx.loader.import = async (name) => {
      resolved.push(name)
      if (hostModuleName(name) === '@deepseek-ai/dsh-scope') return scopeMod
      // 0.3 的工具目录也从宿主解析 NativeToolRegistry（scope key 与注册集合必须同源）。
      if (hostModuleName(name) === '@deepseek-ai/dsh-tools/pipeline') return { NativeToolRegistry: class {} }
      return importHost(name)
    }
    install(fixture.ctx)
    const created = await fixture.agentsService.create({ setup: undefined })
    await created.setup(fixture.agentCtx, fixture.agentCtx.sessionAgent)

    // Creation and actual registrar identity all go through the Host loader.
    assert.deepEqual([...new Set(resolved.map(hostModuleName))].sort(),
      ['@deepseek-ai/dsh-mcp-client', '@deepseek-ai/dsh-scope', '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-tools/pipeline'])
    if (process.env.DSH_DEBUG_RT) console.error('[dbg] mounts', fixture.mounts.length, 'errors', JSON.stringify(workspaceMountErrorsView(fixture.wsRoot)))
    assert.equal(fixture.mounts.length, 1, '项目 MCP 应通过宿主解析的模块真正挂载')
    assert.equal(workspaceMountErrorsView(fixture.wsRoot).length, 0)
  } finally {
    await fixture.cleanup()
  }
})

test('mismatched dsh-scope is rejected and disposed without replacing the application root', async () => {
  const { installAgentRuntime: install, workspaceMountErrorsView } = await import('../lib/workspace-runtime.js')
  const cordisRoot = Symbol.for('cordis.root')
  const fixture = await createRuntimeFixture()
  const wsB = await mkdtemp(join(tmpdir(), 'dsh-mcp-rt-b-'))
  try {
    await mkdir(join(wsB, '.dsh'), { recursive: true })
    await writeFile(join(wsB, '.dsh', 'mcp.json'), JSON.stringify({
      mcpServers: { db: { command: 'run-db-b' } },
    }, null, 2))
    const sharedRoot = fixture.ctx
    fixture.ctx[cordisRoot] = sharedRoot
    const activeByOwner = new WeakMap()
    const owners = []
    let disposed = 0
    const scopeMod = {
      createScope(parent) {
        const scopedCtx = Object.assign(Object.create(parent), {
          plugin(_plugin, config) {
            // Mirrors Cordis 4.2 mcp-client serverName dedup when scopeOf(ctx) returns undefined.
            const owner = this[cordisRoot]
            owners.push(owner)
            let names = activeByOwner.get(owner)
            if (!names) { names = new Set(); activeByOwner.set(owner, names) }
            if (names.has(config.serverName)) {
              const rejected = Promise.reject(new Error(`mcp-client: serverName "${config.serverName}" is already in use by another mcp-client instance — pick a unique serverName in cordis.yml`))
              rejected.catch(() => {})
              return rejected
            }
            names.add(config.serverName)
            const fiber = Promise.resolve()
            fiber.catch = () => fiber
            return fiber
          },
          extend(meta = {}) { return Object.assign(Object.create(this), meta) },
        })
        return { ctx: scopedCtx, dispose() { disposed++ } }
      },
    }
    fixture.ctx.loader.import = async (name) => {
      if (name === '@deepseek-ai/dsh-scope') return scopeMod
      return { McpClientHost: FakeMcpClientHost }
    }
    install(fixture.ctx)
    const createdA = await fixture.agentsService.create({ setup: undefined })
    await createdA.setup(fixture.agentCtx, fixture.agentCtx.sessionAgent)
    const sessionB = makeSession(fixture, 'cordis42-b')
    sessionB.sessionAgent.session.header.cwd = wsB
    const createdB = await fixture.agentsService.create({ setup: undefined })
    await createdB.setup(sessionB, sessionB.sessionAgent)

    assert.match(workspaceMountErrorsView(fixture.wsRoot)[0].error, /module identity mismatch/)
    assert.match(workspaceMountErrorsView(wsB)[0].error, /module identity mismatch/)
    assert.equal(owners.length, 0)
    assert.equal(disposed, 2)
    assert.equal(fixture.ctx[cordisRoot], sharedRoot)
  } finally {
    await fixture.cleanup()
    await rm(wsB, { recursive: true, force: true })
  }
})

// 挂载点是官方的 agent/created 串行监听器：安装只订阅事件，宿主服务一个字节都不动；
// cleanup 注销订阅。（旧实现包装 agents.create/resume，那条路已删除。）
// 就绪预算是给"首轮"的，不是给"每次写盘"的：挂载要在预算内等就绪，而配置对齐
// （reconcile，会话已经活着、没有首轮要保护）**不得**为每个会话各等一次预算 ——
// 否则 3 个会话 + 一个不可达服务器会让一次面板保存阻塞十几秒。
test('readiness budget protects the first turn but never blocks a config write', async () => {
  const { installAgentRuntime: install, reconcileWorkspaceConnections } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ pendingFiber: true, readyTimeoutMs: 400 })
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    const B = makeSession(fixture, 'B')
    const mountStart = Date.now()
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    const mountMs = Date.now() - mountStart
    assert.ok(mountMs >= 350, `首轮挂载必须在预算内等就绪（实测 ${mountMs}ms）`)
    await (await fixture.agentsService.resume({ setup: undefined })).setup(B, B.sessionAgent)

    const writeStart = Date.now()
    const result = await reconcileWorkspaceConnections(fixture.ctx, fixture.wsRoot)
    const writeMs = Date.now() - writeStart
    assert.equal(result.remounted, 2, '两个存活会话都要重新对齐')
    // 判据来自夹具的机制而不是"跑得快"：就绪预算是 400ms，而这个 fixture 的 fiber 永不 settle，
    // 所以只要 reconcile 真的逐个会话等就绪，这里必然 ≥400ms；对齐路径自己的活儿是微秒级。
    assert.ok(writeMs < 300, `配置对齐不得逐个会话等就绪（实测 ${writeMs}ms，预算 400ms×2）`)
  } finally {
    await fixture.cleanup()
  }
})

function pauseMcpLoader(fixture) {
  const entered = Promise.withResolvers()
  const gate = Promise.withResolvers()
  const load = fixture.ctx.loader.import
  fixture.ctx.loader.import = async (name) => {
    if (name === '@deepseek-ai/dsh-mcp-client') {
      entered.resolve()
      await gate.promise
    }
    return load(name)
  }
  return { entered: entered.promise, release: gate.resolve }
}

test('removing a project MCP while its loader is pending prevents stale publication', async () => {
  const { McpManagerGateway } = await import('../lib/index.js')
  const { projectConnectionsView } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ deferTools: false, readyTimeoutMs: 0 })
  const { entered, release } = pauseMcpLoader(fixture)
  let mounting
  const cleanup = installAgentRuntime(fixture.ctx)
  try {
    const session = makeSession(fixture, 'pending')
    mounting = fixture.handlers['agent/created']({ agent: session.sessionAgent })
    await entered
    assert.deepEqual((await projectConnectionsView(fixture.ctx)).map((row) => row.state), ['connecting'])

    const outcome = await McpManagerGateway.prototype.removeWorkspaceServer.call({ ctx: fixture.ctx }, {
      wsPath: fixture.wsRoot, name: 'db',
    })
    assert.equal(outcome.persisted, 'applied')
    assert.deepEqual(JSON.parse(await readFile(join(fixture.wsRoot, '.dsh', 'mcp.json'), 'utf8')).mcpServers, {})

    release()
    await mounting
    assert.deepEqual(fixture.ownToolNames(session), [], 'a stale mount must not restore tools that have been removed')
    assert.deepEqual(await projectConnectionsView(fixture.ctx), [], 'the removed connection must not survive')
  } finally {
    release()
    await mounting
    await cleanup()
    await fixture.cleanup()
  }
})

test('changing only exclude during a pending mount does not lose the desired project tools', async () => {
  const { McpManagerGateway } = await import('../lib/index.js')
  const fixture = await createRuntimeFixture({ deferTools: false, exclude: [], readyTimeoutMs: 0 })
  const { entered, release } = pauseMcpLoader(fixture)
  let mounting
  const cleanup = installAgentRuntime(fixture.ctx)
  try {
    const session = makeSession(fixture, 'pending')
    mounting = fixture.handlers['agent/created']({ agent: session.sessionAgent })
    await entered
    const outcome = await McpManagerGateway.prototype.setWorkspaceExclude.call({ ctx: fixture.ctx }, {
      wsPath: fixture.wsRoot, serverName: 'github', hidden: true,
    })
    assert.equal(outcome.persisted, 'applied')
    release()
    await mounting
    assert.deepEqual(fixture.ownToolNames(session), ['mcp__db__x', 'mcp__db__y'])
    assert.equal(fixture.createdScopes.length, 1, 'the old version must not create a scope before retrying')
  } finally {
    release()
    await mounting
    await cleanup()
    await fixture.cleanup()
  }
})

test('the next mount retracts tools removed by a manual project edit from existing sessions', async () => {
  const { projectConnectionsView } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ deferTools: false, idleTimeoutMs: 0 })
  const cleanup = installAgentRuntime(fixture.ctx)
  try {
    const first = makeSession(fixture, 'first')
    await fixture.handlers['agent/created']({ agent: first.sessionAgent })
    assert.deepEqual(fixture.ownToolNames(first), ['mcp__db__x', 'mcp__db__y'])

    await writeFile(join(fixture.wsRoot, '.dsh', 'mcp.json'), JSON.stringify({ mcpServers: {} }))
    const next = makeSession(fixture, 'next')
    await fixture.handlers['agent/created']({ agent: next.sessionAgent })
    assert.deepEqual(fixture.ownToolNames(next), [])
    assert.deepEqual(fixture.ownToolNames(first), [], 'the old session must not keep removed tools')
    assert.deepEqual(await projectConnectionsView(fixture.ctx), [])
  } finally {
    await cleanup()
    await fixture.cleanup()
  }
})

// 空闲计时器与「重新被引用」的竞态：计时器到点时若连接已被重新持有，绝不能拆。
// （这是空闲回收唯一的危险窗口：refs 归零起计时器，之后又有人 acquire。）
test('shared project connection: a re-acquired connection is not disposed by a stale idle timer', async () => {
  const { installAgentRuntime: install, projectConnectionsView } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ idleTimeoutMs: 150, deferTools: false })
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await A.dispose() // refs 归零 → 起空闲计时器
    const B = makeSession(fixture, 'B')
    await (await fixture.agentsService.resume({ setup: undefined })).setup(B, B.sessionAgent) // 复用同一条
    assert.equal(fixture.createdScopes.length, 1, '必须复用同一条连接')
    assert.equal((await projectConnectionsView(fixture.ctx))[0].idle, false, '重新被引用后不再是空闲态')
    assert.deepEqual(fixture.ownToolNames(B), ['mcp__db__x', 'mcp__db__y'], '复用的连接必须照旧可投射工具')
    // 等过空闲阈值的 ~2.7 倍：被持有的连接不得被那个已经失效的计时器拆掉。
    // 两个余量都要够宽：重取用要在 150ms 内完成（否则计时器先到、用例在 :468 就失败），
    // 而这里要等到远超 150ms 才算证明了计时器确实被取消。
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(fixture.connectionCount, 1, '被持有的连接不得被过期的空闲计时器拆掉')
    assert.equal(fixture.createdScopes[0].disposed, false)
  } finally {
    await fixture.cleanup()
  }
})

// 「监听器绝不否决会话创建」这条边界本身要被测：宿主把监听器的抛错当作否决创建，
// 所以即使载荷本身爆炸（例如 agent.session 在读取时抛），也只能吞成日志。
// （另一条端到端用例证明宿主的否决语义真实存在，这条证明我们没有踩上去。）
test('agent runtime: a throwing agent payload is swallowed by the listener, never vetoing creation', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    const hostile = {
      get session() { throw new Error('payload blew up') },
      ctx: { effect: () => () => {}, tools: { register: () => () => {} } },
    }
    await assert.doesNotReject(
      () => fixture.handlers['agent/created']({ agent: hostile }),
      '监听器抛错会否决会话创建，所以必须自吞',
    )
    assert.ok(
      fixture.errors.some((line) => line.includes('已吞掉，不阻断会话创建')),
      '自吞必须留下可诊断的日志：' + JSON.stringify(fixture.errors),
    )
  } finally {
    await fixture.cleanup()
  }
})

// 面板的编辑表单是"重建 spec"而不是增量改 spec，所以视图层必须把**表单不渲染的字段**也投影出去，
// 否则用户编辑一次就把它们抹掉：`disabled`（会让被禁用的 server 被悄悄启用）与项目级预算旋钮。
test('workspace view projects the fields the edit form has to carry back', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const { summarizeWorkspaceRow } = await import('../lib/index.js')
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    const row = summarizeWorkspaceRow(fixture.ctx, fixture.wsRoot, {
      name: 'db', transport: 'stdio', idleTimeoutMs: 0, readyTimeoutMs: 1234,
    }, undefined)
    assert.equal(row.idleTimeoutMs, 0, '空闲预算必须投影出去（0 是合法值，不能被当成未设置）')
    assert.equal(row.readyTimeoutMs, 1234, '就绪预算同样要投影出去')
    const offRow = summarizeWorkspaceRow(fixture.ctx, fixture.wsRoot, { name: 'off', transport: 'stdio', disabled: true }, undefined)
    assert.equal(offRow.enabled, false, '禁用状态由 enabled 表达，表单据此带回 disabled')
  } finally {
    await fixture.cleanup()
  }
})

// 按需重建（重连耗尽的终态）必须让**同项目所有存活会话**都重新指到新连接上。
// 旧实现只顺手修好了"正在挂载的那个"：其余会话的槽位一直指向已销毁的连接，永久读不到工具 ——
// 正是这次改动要消灭的症状，只不过换了个触发场景。这条测试就是它的回归守卫。
test('on-demand rebuild of an exhausted connection keeps every live session on the new connection', async (t) => {
  const rt = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ deferTools: false })
  try {
    rt.installAgentRuntime(fixture.ctx)
    const A = makeSession(fixture, 'A')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await fixture.connectAll()
    assert.deepEqual(fixture.ownToolNames(A), ['mcp__db__x', 'mcp__db__y'])
    const firstScope = fixture.createdScopes[0]

    // 制造终态：mcp-client 重连耗尽时会**注销工具而保留作用域** —— 夹具里就是清空这张表。
    // 注意不能调 connectAll()：那会按生产路径把工具**重新发布**回来。这里只派发 tools/change，
    // 也就是"服务器那边工具没了，宿主通知工具集变了"这一件事。
    fixture.scopedTools.get(firstScope.key).clear()
    await fixture.handlers['tools/change']()
    assert.deepEqual(fixture.ownToolNames(A), [], '前置：工具确实被注销了')

    // 让它"老到"足以被判为终态（阈值 5s）。只 mock Date，不动真实定时器（夹具的 dispose 依赖真定时器）。
    // `now` 必须显式给：这个 Node 版本里 enable({apis:['Date']}) 把时钟置 0，而 entry.createdAt 是
    // 真实时钟（1.79e12），差值会是巨大的负数，age 判定永远不成立。
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    t.mock.timers.tick(6_000)

    const B = makeSession(fixture, 'B')
    await (await fixture.agentsService.resume({ setup: undefined })).setup(B, B.sessionAgent)
    assert.equal(fixture.createdScopes.length, 2, '终态连接必须在这次挂载被拆掉并按配置重建')
    assert.equal(firstScope.disposed, true, '旧连接必须被销毁')

    await fixture.connectAll()
    assert.deepEqual(fixture.ownToolNames(A), ['mcp__db__x', 'mcp__db__y'], '先前那个会话必须被重新投射到新连接上（旧的 bug 就在这里）')
    assert.deepEqual(fixture.ownToolNames(B), ['mcp__db__x', 'mcp__db__y'])
    const row = (await rt.projectConnectionsView(fixture.ctx))[0]
    assert.equal(row.refs, 2, '两个会话各持一份引用')
    assert.equal(row.toolCount, 2)
  } finally {
    await fixture.cleanup()
  }
})

test('agent runtime install subscribes to agent/created, mounts through it, and cleanup unsubscribes', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    const pristineCreate = fixture.agentsService.create
    const cleanup = install(fixture.ctx)
    assert.equal(fixture.agentsService.create, pristineCreate, '不得改写宿主服务')
    const listener = fixture.handlers['agent/created']
    assert.equal(typeof listener, 'function', '必须订阅 agent/created')

    // 挂载确实由这个监听器驱动：派发一次事件就该建出共享连接。
    const session = makeSession(fixture, 'A')
    await listener({ agent: session.sessionAgent })
    assert.equal(fixture.connectionCount, 1, '监听器必须真的把项目 MCP 挂上')

    cleanup()
    assert.equal(fixture.handlers['agent/created'], undefined, 'cleanup 必须注销订阅')
    cleanup() // 二次清理幂等。
    assert.equal(fixture.handlers['agent/created'], undefined)
  } finally {
    await fixture.cleanup()
  }
})

test('损坏的项目配置仍同步独立全局按需限制，并如实标记接管失败', async () => {
  const { installAgentRuntime: install, toolSearchRestrictionDiagnosticsFor } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ exclude: [] })
  try {
    await writeFile(join(fixture.wsRoot, '.dsh', 'mcp.json'), '{"mcpServers":', 'utf8')
    setToolSearchRuntimeProvider(fixture.ctx, {
      nativeDeferralFor: () => ({ status: 'ready', mode: 'native', deferred: new Set(['mcp__github__a']) }),
    })
    const cleanup = install(fixture.ctx)
    await fixture.handlers['agent/created']({ agent: fixture.agentCtx.sessionAgent })

    assert.ok(fixture.restrictCalls.some((call) => call.deny?.includes('mcp__github__a')), '项目配置错误不能跳过全局按需限制')
    const diagnostic = toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agentCtx.sessionAgent)
    assert.equal(diagnostic.phase, 'failed')
    assert.equal(diagnostic.reason, 'project-config-invalid')
    assert.equal(diagnostic.restriction.status, 'applied')
    assert.equal(diagnostic.projectConfig.status, 'invalid')
    cleanup()
  } finally {
    await fixture.cleanup()
  }
})

test('候选视图暂不可读时保留已生效的 ToolSearch 限制', async () => {
  const { installAgentRuntime: install, toolSearchRestrictionDiagnosticsFor } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ exclude: [] })
  try {
    setToolSearchRuntimeProvider(fixture.ctx, {
      nativeDeferralFor: () => ({ status: 'ready', mode: 'native', deferred: new Set(['mcp__github__a']) }),
    })
    const cleanup = install(fixture.ctx)
    await fixture.handlers['agent/created']({ agent: fixture.agentCtx.sessionAgent })
    assert.equal(fixture.restrictCalls.length, 1)
    const active = fixture.restrictReleases.find((entry) => entry.filter.deny?.includes('mcp__github__a'))
    assert.equal(active?.disposed, false)

    setToolSearchRuntimeProvider(fixture.ctx, {
      nativeDeferralFor: () => ({ status: 'unavailable', mode: 'native', reason: 'admission-evidence-unavailable' }),
    })
    resyncAllLiveAgents(fixture.ctx)
    assert.equal(active?.disposed, false, '未知候选不得释放已经生效的限制')
    const diagnostic = toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agentCtx.sessionAgent)
    assert.equal(diagnostic.restriction.status, 'waiting')
    assert.equal(diagnostic.restriction.reason, 'admission-evidence-unavailable')
    assert.equal(diagnostic.restriction.denyCount, 1)

    setToolSearchRuntimeProvider(fixture.ctx, {
      nativeDeferralFor: () => ({ status: 'ready', mode: 'native', deferred: new Set() }),
    })
    resyncAllLiveAgents(fixture.ctx)
    assert.equal(active?.disposed, true, '读取恢复并确认真实空集后才释放限制')
    assert.equal(
      toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agentCtx.sessionAgent).restriction.reason,
      'no-inherited-candidates',
    )
    cleanup()
  } finally {
    await fixture.cleanup()
  }
})

test('替换限制时旧 disposer 释放失败会保留所有权并在下轮重试', async () => {
  const { installAgentRuntime: install, toolSearchRestrictionDiagnosticsFor } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ exclude: [] })
  try {
    fixture.setGlobalTools(['mcp__github__a', 'mcp__github__b'])
    const originalRestrict = fixture.agentCtx.tools.restrict
    let releaseAttempts = 0
    fixture.agentCtx.tools.restrict = (filter) => {
      const release = originalRestrict(filter)
      return () => {
        releaseAttempts += 1
        if (releaseAttempts === 1) throw new Error('old restriction release failed')
        release()
      }
    }
    let deferred = new Set(['mcp__github__a'])
    setToolSearchRuntimeProvider(fixture.ctx, {
      nativeDeferralFor: () => ({ status: 'ready', mode: 'native', deferred }),
    })
    const cleanup = install(fixture.ctx)
    await fixture.handlers['agent/created']({ agent: fixture.agentCtx.sessionAgent })
    assert.equal(fixture.restrictCalls.length, 1)

    deferred = new Set(['mcp__github__b'])
    resyncAllLiveAgents(fixture.ctx)
    assert.equal(fixture.restrictCalls.length, 2, '新旧限制在替换时先挂新')
    let diagnostic = toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agentCtx.sessionAgent)
    assert.equal(diagnostic.restriction.status, 'applied')
    assert.match(diagnostic.restriction.releaseError, /old restriction release failed/)

    resyncAllLiveAgents(fixture.ctx)
    diagnostic = toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agentCtx.sessionAgent)
    assert.equal(releaseAttempts, 2, '下轮同步必须重试尚未释放的旧 disposer')
    assert.equal(diagnostic.restriction.releaseError, undefined)
    cleanup()
  } finally {
    await fixture.cleanup()
  }
})

test('释放失败的重试成功后，同一 deny 必须重新挂载而不是报告 unchanged', async () => {
  const { installAgentRuntime: install, toolSearchRestrictionDiagnosticsFor } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ exclude: [] })
  try {
    fixture.setGlobalTools(['mcp__github__a'])
    const originalRestrict = fixture.agentCtx.tools.restrict
    let releaseAttempts = 0
    fixture.agentCtx.tools.restrict = (filter) => {
      const release = originalRestrict(filter)
      return () => {
        releaseAttempts += 1
        if (releaseAttempts === 1) throw new Error('release failed once')
        release()
      }
    }
    let deferred = new Set(['mcp__github__a'])
    setToolSearchRuntimeProvider(fixture.ctx, {
      nativeDeferralFor: () => ({ status: 'ready', mode: 'native', deferred }),
    })
    const cleanup = install(fixture.ctx)
    await fixture.handlers['agent/created']({ agent: fixture.agentCtx.sessionAgent })
    assert.equal(fixture.restrictCalls.length, 1)

    deferred = new Set()
    resyncAllLiveAgents(fixture.ctx)
    assert.equal(toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agentCtx.sessionAgent).restriction.status, 'failed')
    assert.equal(fixture.restrictCalls.length, 1)

    deferred = new Set(['mcp__github__a'])
    resyncAllLiveAgents(fixture.ctx)
    assert.equal(releaseAttempts, 2, '上一轮的 retired disposer 已成功释放')
    assert.equal(fixture.restrictCalls.length, 2, '释放成功后必须为同一 deny 安装新 disposer')
    assert.equal(fixture.restrictReleases[0].disposed, true)
    assert.equal(fixture.restrictReleases[1].disposed, false)
    const diagnostic = toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agentCtx.sessionAgent)
    assert.equal(diagnostic.restriction.status, 'applied')
    assert.equal(diagnostic.restriction.denyCount, 1)
    cleanup()
  } finally {
    await fixture.cleanup()
  }
})

test('直接 resync 期间捕获的外部 tools/change 会在事务结束后补一轮', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ exclude: [] })
  try {
    fixture.setGlobalTools(['mcp__github__a', 'mcp__github__b'])
    let providerCalls = 0
    let deferred = new Set(['mcp__github__a'])
    setToolSearchRuntimeProvider(fixture.ctx, {
      nativeDeferralFor: () => {
        providerCalls += 1
        return { status: 'ready', mode: 'native', deferred }
      },
    })
    const cleanup = install(fixture.ctx)
    await fixture.handlers['agent/created']({ agent: fixture.agentCtx.sessionAgent })

    const originalRestrict = fixture.agentCtx.tools.restrict
    let injected = false
    fixture.agentCtx.tools.restrict = (filter) => {
      const release = originalRestrict(filter)
      if (!injected && filter.deny?.includes('mcp__github__b')) {
        injected = true
        fixture.handlers['tools/change']()
        fixture.handlers['tools/change']()
      }
      return release
    }
    providerCalls = 0
    deferred = new Set(['mcp__github__b'])
    resyncAllLiveAgents(fixture.ctx)
    await waitFor(() => providerCalls >= 2, 1000)
    assert.equal(injected, true)
    assert.ok(providerCalls >= 2, '事务内额外事件产生的 dirty 标志必须被直接 resync 的 finally 排空')
    cleanup()
  } finally {
    await fixture.cleanup()
  }
})

test('枚举后的 Agent 在接管任务开始前销毁时不会被重新挂载或写回状态', async () => {
  const { installAgentRuntime: install, agentRuntimeReady, toolSearchRestrictionDiagnosticsFor } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ exclude: [] })
  try {
    const victim = makeSession(fixture, 'victim')
    fixture.setLiveAgents([victim.sessionAgent])
    const cleanup = install(fixture.ctx)
    fixture.handlers['agent/disposed']({ agent: victim.sessionAgent })
    await agentRuntimeReady(fixture.ctx)

    assert.equal(fixture.mounts.length, 0, '已取消任务不得继续做异步挂载')
    assert.equal(fixture.restrictCalls.length, 0)
    const diagnostic = toolSearchRestrictionDiagnosticsFor(fixture.ctx, victim.sessionAgent)
    assert.notEqual(diagnostic.phase, 'adopted')
    assert.equal(diagnostic.reason, 'agent-disposed')
    cleanup()
  } finally {
    await fixture.cleanup()
  }
})

test('agents 服务迟到时不阻断首次就绪，注入后的接管会进入新的 ready 事实', async () => {
  const { installAgentRuntime: install, agentRuntimeReady, toolSearchRestrictionDiagnosticsFor } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ exclude: [] })
  try {
    const late = makeSession(fixture, 'late')
    const cleanup = install(fixture.ctx)
    const initialReady = agentRuntimeReady(fixture.ctx)
    await initialReady
    assert.equal(fixture.restrictCalls.length, 0, '服务缺席时立即完成，不无限等待')

    fixture.setLiveAgents([late.sessionAgent])
    const injected = fixture.provideLateAgents()
    const lateReady = agentRuntimeReady(fixture.ctx)
    assert.notEqual(lateReady, initialReady, '迟到注入把新的接管任务纳入就绪事实')
    await injected
    await lateReady
    assert.notEqual(toolSearchRestrictionDiagnosticsFor(fixture.ctx, late.sessionAgent).phase, 'unmanaged')
    cleanup()
  } finally {
    await fixture.cleanup()
  }
})

test('存活 Agent 枚举按当前 app root 过滤，工具页与报告共用一个入口', async () => {
  const { installAgentRuntime: install, liveAgentsForHost } = await import('../lib/workspace-runtime.js')
  const first = await createRuntimeFixture({ exclude: [] })
  const second = await createRuntimeFixture({ exclude: [] })
  try {
    const firstCleanup = install(first.ctx)
    const secondCleanup = install(second.ctx)
    const own = makeSession(first, 'root-owned')
    await first.handlers['agent/created']({ agent: own.sessionAgent })
    second.setLiveAgents([own.sessionAgent])

    assert.equal(liveAgentsForHost(first.ctx).agents.includes(own.sessionAgent), true)
    assert.equal(liveAgentsForHost(second.ctx).agents.includes(own.sessionAgent), false,
      '另一个 root 即使枚举到同一对象也不能纳入本宿主')
    firstCleanup()
    secondCleanup()
  } finally {
    await first.cleanup()
    await second.cleanup()
  }
})

test('旧代异步接管迟到完成时不得覆写新代已提交的项目状态', async () => {
  const { installAgentRuntime: install, toolSearchRestrictionDiagnosticsFor } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ pendingFiber: true, readyTimeoutMs: 15, exclude: [] })
  let firstCleanup
  let secondCleanup
  try {
    const agent = makeSession(fixture, 'overlap-pending')
    firstCleanup = install(fixture.ctx)
    const firstMount = fixture.handlers['agent/created']({ agent: agent.sessionAgent })
    assert.equal(await waitFor(() => fixture.connectionCount >= 1, 1000), true)

    secondCleanup = install(fixture.ctx)
    const secondMount = fixture.handlers['agent/created']({ agent: agent.sessionAgent })
    await Promise.all([firstMount, secondMount])

    const diagnostic = toolSearchRestrictionDiagnosticsFor(fixture.ctx, agent.sessionAgent)
    assert.equal(diagnostic.phase, 'adopted')
    assert.equal(diagnostic.projectConfig.status, 'valid', '旧代 cancellation 不得污染新代项目状态')
    firstCleanup()
    secondCleanup()
  } finally {
    try { secondCleanup?.() } catch {}
    try { firstCleanup?.() } catch {}
    await fixture.cleanup()
  }
})
// 同一会话被挂载两次（重复派发 / 双监听器）必须幂等：连接按 (wsPath, serverName) 去重，
// 工具按名字去重。旧实现的风险是「重复安装叠装饰器 → 调用深度无限增长」，那条路随
// monkey-patch 一起消失了；这里守住的是它留下的等价风险。
test('mounting the same session twice reuses the one shared connection and one tool set', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  // deferTools: false = 连接在挂载时就已经注册好了工具，好断言自己的工具集大小。
  const fixture = await createRuntimeFixture({ deferTools: false })
  try {
    install(fixture.ctx)
    const session = makeSession(fixture, 'A')
    await fixture.handlers['agent/created']({ agent: session.sessionAgent })
    await fixture.handlers['agent/created']({ agent: session.sessionAgent })
    assert.equal(fixture.connectionCount, 1, '同一 (wsPath, serverName) 只应有一条共享连接')
    assert.equal(fixture.ownToolNames(session).length, 2, '重复挂载不得让工具重复注册')
  } finally {
    await fixture.cleanup()
  }
})

// exclude 变更后重算 deny 并写入会话作用域，不依赖 tools/change（改屏蔽不动全局工具集，
// 那个事件不会触发）。断言的是「重算并调用 restrict」——`restrict()` 是作用域层上的登记，
// 写盘后必须有人主动算一次；算完之后运行中的会话在下一轮请求就不再见得到被屏蔽的工具。
test('exclude change recomputes deny and calls restrict without a tools/change event', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const { McpManagerGateway } = await import('../lib/index.js')
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    const created = await fixture.agentsService.create({ setup: undefined })
    await created.setup(fixture.agentCtx, fixture.agentCtx.sessionAgent)
    assert.deepEqual(fixture.restrictCalls.at(-1).deny, ['mcp__github__a'])

    await McpManagerGateway.prototype.setWorkspaceExclude.call({ ctx: fixture.ctx }, {
      wsPath: fixture.wsRoot, serverName: 'exa', hidden: true,
    })

    assert.deepEqual(fixture.restrictCalls.at(-1).deny, ['mcp__exa__b', 'mcp__github__a'], '写入后应重算 deny 并调用 restrict')
  } finally {
    await fixture.cleanup()
  }
})

test('failed restrict is retried instead of being recorded as applied', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    // 第一次 restrict 抛错：此时不得把 restrictKey 记为已生效，否则同一 deny 再也不会重试。
    let attempts = 0
    fixture.agentCtx.tools.restrict = (filter) => {
      attempts += 1
      if (attempts === 1) throw new Error('boom')
      fixture.restrictCalls.push(filter)
      return () => {}
    }
    install(fixture.ctx)
    const created = await fixture.agentsService.create({ setup: undefined })
    await created.setup(fixture.agentCtx, fixture.agentCtx.sessionAgent)
    assert.equal(attempts, 1)
    assert.deepEqual(fixture.restrictCalls, [], '首次调用抛错，不应记录为已应用')

    await fixture.handlers['tools/change']()
    assert.equal(attempts, 2, '同一 deny 必须重试')
    assert.deepEqual(fixture.restrictCalls.at(-1).deny, ['mcp__github__a'])
  } finally {
    await fixture.cleanup()
  }
})

// 安装不再依赖 agents 服务：挂载点换成 agent/created 之后，连 ctx.get('agents') 都不需要。
// （旧实现必须等 ctx.inject(['agents']) 就绪，才能改写出一个可装饰的 create/resume。）
test('agent runtime install needs no agents service', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    const withoutAgents = { ...fixture.ctx, get: () => undefined, agents: undefined }
    const cleanup = install(withoutAgents)
    const listener = fixture.handlers['agent/created']
    assert.equal(typeof listener, 'function', 'agents 未就绪也必须装上挂载点')
    const session = makeSession(fixture, 'A')
    await listener({ agent: session.sessionAgent })
    assert.equal(fixture.connectionCount, 1, '没有 agents 服务也能正常挂载')
    cleanup()
    assert.equal(fixture.handlers['agent/created'], undefined)
  } finally {
    await fixture.cleanup()
  }
})

test('workspace RPCs do not install the agent runtime', async () => {
  const { McpManagerGateway } = await import('../lib/index.js')
  const fixture = await createRuntimeFixture()
  try {
    await McpManagerGateway.prototype.listWorkspaces.call({ ctx: fixture.ctx })
    assert.equal(fixture.handlers['agent/created'], undefined, 'RPC 不应承担装配职责')
  } finally {
    await fixture.cleanup()
  }
})

test('restrict failures become observable instead of dying in a swallowed catch', async () => {
  const { installAgentRuntime: install, workspaceRestrictErrorView, liveWorkspaceAgentCount } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    fixture.agentCtx.tools.restrict = () => { throw new Error('scope gone') }
    install(fixture.ctx)
    const created = await fixture.agentsService.create({ setup: undefined })
    await created.setup(fixture.agentCtx, fixture.agentCtx.sessionAgent)

    // 运行中的会话数是用户判断「这次切换能否影响当前会话」的依据，也是诊断入口。
    assert.equal(liveWorkspaceAgentCount(fixture.ctx, fixture.wsRoot), 1)
    const failure = workspaceRestrictErrorView(fixture.wsRoot)
    assert.match(failure?.error ?? '', /scope gone/)
    assert.deepEqual(failure.deny, ['mcp__github__a'])
  } finally {
    await fixture.cleanup()
  }
})

test('a later successful restrict clears the recorded failure', async () => {
  const { installAgentRuntime: install, workspaceRestrictErrorView } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    let fail = true
    fixture.agentCtx.tools.restrict = (filter) => {
      if (fail) throw new Error('transient')
      fixture.restrictCalls.push(filter)
      return () => {}
    }
    install(fixture.ctx)
    const created = await fixture.agentsService.create({ setup: undefined })
    await created.setup(fixture.agentCtx, fixture.agentCtx.sessionAgent)
    assert.ok(workspaceRestrictErrorView(fixture.wsRoot))

    fail = false
    await fixture.handlers['tools/change']()
    assert.equal(workspaceRestrictErrorView(fixture.wsRoot), null, '成功后必须清除，避免陈旧告警长期挂在面板上')
  } finally {
    await fixture.cleanup()
  }
})

// ── 共享连接：同项目多会话不再撞 serverName，且各会话都拿到工具 ──
test('shared project connection: two sessions of one project reuse ONE mcp-client instance', async () => {
  const { installAgentRuntime: install, workspaceMountErrorsView } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    const B = makeSession(fixture, 'B')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await (await fixture.agentsService.resume({ setup: undefined })).setup(B, B.sessionAgent)

    // 只挂了一份官方 mcp-client（一个共享作用域、一条底层连接），serverName 只登记一次。
    assert.equal(fixture.createdScopes.length, 1, '每 (项目, serverName) 只应建一个共享作用域')
    assert.equal(fixture.connectionCount, 1, '两个会话必须共用一条连接')
    assert.deepEqual(workspaceMountErrorsView(fixture.wsRoot), [], '共享连接下不应再有 serverName 冲突')
    // 生产时序：setup 当场还没有工具，要等 connect + tools/list 完成后的 tools/change。
    assert.deepEqual(fixture.ownToolNames(A), [], 'setup 当场共享连接尚未注册工具')
    await fixture.connectAll()
    assert.deepEqual(fixture.ownToolNames(A), ['mcp__db__x', 'mcp__db__y'])
    assert.deepEqual(fixture.ownToolNames(B), ['mcp__db__x', 'mcp__db__y'])
  } finally {
    await fixture.cleanup()
  }
})

// ── issue #8：一次无关事件的代价必须与「已加载的工具数」无关 ──
// 宿主公开读面只有 `get(name, scope)`（每次重建整张表）与 `schemas(scope)`（全量深拷贝 parameters）。
// 所以重算不能「每次全量读」，而是用**一个哨兵定义的对象身份**判断连接的代次：mcp-client 每次
// tools/list 变化都整批重建定义，哨兵没换 ⇒ 这条连接的工具集没变 ⇒ 一次 get() 就够。
test('tools/change 稳态重算只付一次哨兵 get()，不读 schemas', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ exclude: [] })
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await fixture.connectAll()
    assert.deepEqual(fixture.ownToolNames(A), ['mcp__db__x', 'mcp__db__y'], '前置：投射已就位')

    fixture.resetToolReads()
    await fixture.handlers['tools/change']()
    assert.deepEqual(fixture.ownToolNames(A), ['mcp__db__x', 'mcp__db__y'], '重算必须仍然幂等')
    assert.equal(fixture.toolReads.schemas, 0, '稳态不得读 schemas：那是对全部 parameters 的深拷贝')
    assert.equal(fixture.toolReads.getAll, 1, '每个存活 Agent 只整读一次准入定义，不按工具数逐项 get')
    assert.equal(fixture.toolReads.gets, 1, '每个 Agent 的连接代次哨兵仍只付一次 get()，与工具数量无关')
    assert.equal(fixture.toolReads.views.length, 2, '1 个 Agent × (1 次准入快照 + 1 次连接哨兵)')
  } finally {
    await fixture.cleanup()
  }
})

// ── 重连 / tools/list 刷新后必须换上新定义 ──
// mcp-client 每一代都重建定义对象（connection.ts：先 dispose 旧代再 register 新代），旧定义指向已经
// 关掉的 client。只按名字对账会把「名字没变但定义换人」当成无事发生，把死工具留在会话里。
test('连接重建定义后，会话里的投射必须刷新成新定义', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ exclude: [] })
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await fixture.connectAll()
    const before = fixture.ownDefinitions(A)
    assert.equal(before.get('mcp__db__x'), fixture.currentDefinition('db', 'x'), '前置：投射的是连接当前那一版定义')

    // 同一批名字、全新的定义对象 —— mcp-client 每次同步都是这个形状。
    fixture.republish('db')
    await fixture.handlers['tools/change']()

    const after = fixture.ownDefinitions(A)
    assert.deepEqual([...after.keys()].sort(), ['mcp__db__x', 'mcp__db__y'], '名字集合不变')
    assert.notEqual(after.get('mcp__db__x'), before.get('mcp__db__x'), '必须换成新定义对象')
    assert.equal(after.get('mcp__db__x'), fixture.currentDefinition('db', 'x'), '投射必须与连接当前那一版同源')
  } finally {
    await fixture.cleanup()
  }
})

// ── 读不到 ≠ 没有工具：宿主视图读取失败时不得卸载已投射的工具 ──
// `readScopedToolSchemas()` 读取失败时返回空集。若把它当成「这个 server 现在一个工具都没有」，
// 下一轮 tools/change 就会把会话已注册的项目工具全部 dispose()，等再下一次变化又装回来 ——
// 用户看到的是工具时灵时不灵。读取失败应当保持现状（不增不删），只如实记账。
test('作用域视图读失败时不得卸载已投射的项目工具', async () => {
  const { installAgentRuntime: install, workspaceScopeErrorsView } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await fixture.connectAll()
    assert.deepEqual(fixture.ownToolNames(A), ['mcp__db__x', 'mcp__db__y'], '前置：投射已就位')

    fixture.failToolReads(true)
    await fixture.handlers['tools/change']()
    assert.deepEqual(fixture.ownToolNames(A), ['mcp__db__x', 'mcp__db__y'], '读失败不得被当成“工具消失”')
    assert.match(workspaceScopeErrorsView(fixture.wsRoot)[0]?.error ?? '', /读取作用域工具视图失败/)

    // 恢复后照旧：既不缺工具，也不会重复注册。
    fixture.failToolReads(false)
    await fixture.handlers['tools/change']()
    assert.deepEqual(fixture.ownToolNames(A), ['mcp__db__x', 'mcp__db__y'])
    assert.deepEqual(workspaceScopeErrorsView(fixture.wsRoot), [], '读成功必须清掉这条诊断')
  } finally {
    await fixture.cleanup()
  }
})

// ── 真宿主的 emit 时序：register() 会同步派发 tools/change，不能因此把同名工具注册两次 ──
// 每个 register() 都会同步再排一轮重算（事件被合并成一轮，但排程就发生在这个同步块里）；如果本次
// 注册还没落进 projected，重入的一轮就会对同一个名字再注册一次。真宿主上这表现为
// 「tool ... is already registered」告警 + 一条假失败记录，每个会话挂载时报一次。
test('注册工具时同步派发的 tools/change 不会让同一工具注册两次', async () => {
  const { installAgentRuntime: install, workspaceMountErrorsView } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    fixture.setEmitsOnRegister(true)
    // A：先让共享连接就绪并完成投射。
    const A = makeSession(fixture, 'A')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await fixture.connectAll()
    assert.deepEqual(fixture.ownToolNames(A), ['mcp__db__x', 'mcp__db__y'])

    // B：工具已在连接里，挂载路径当场注册 —— 每个 register() 同步再进一次重算。
    fixture.resetRegisterCalls()
    const B = makeSession(fixture, 'B')
    await (await fixture.agentsService.create({ setup: undefined })).setup(B, B.sessionAgent)
    assert.deepEqual(fixture.ownToolNames(B), ['mcp__db__x', 'mcp__db__y'])
    const registered = fixture.registerCalls.filter((name) => name.startsWith('mcp__db__')).sort()
    assert.deepEqual(registered, ['mcp__db__x', 'mcp__db__y'], `每个工具只应注册一次，实际：${JSON.stringify(registered)}`)
    assert.deepEqual(workspaceMountErrorsView(fixture.wsRoot), [], '重入不得被记成一次注册失败')
  } finally {
    await fixture.cleanup()
  }
})

// ── 引用计数：先关的会话只撤自己的投射，末个会话关掉才释放连接 ──
// idleTimeoutMs: 0 表示「永不自动回收」：显式选择常驻的项目，不该被空闲计时器悄悄拆掉。
test('shared project connection: idleTimeoutMs 0 keeps the connection resident after the last session ends', async () => {
  const { installAgentRuntime: install, projectConnectionsView } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ idleTimeoutMs: 0 })
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await A.dispose()
    assert.equal(fixture.connectionCount, 1)
    const row = (await projectConnectionsView(fixture.ctx))[0]
    assert.equal(row.idleTimeoutMs, 0)
    assert.equal(row.idle, false, '0 = 不回收，所以不存在“空闲等待”这个状态')
    // 等一小会儿仍然是常驻的（没有任何计时器在跑）。
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(fixture.connectionCount, 1, 'idleTimeoutMs: 0 的连接不得被空闲回收')
    assert.equal(fixture.createdScopes[0].disposed, false)
  } finally {
    await fixture.cleanup()
  }
})

test('shared project connection: releasing the last session keeps the connection idle, and the idle timeout retires it', async () => {
  const { installAgentRuntime: install, projectConnectionsView } = await import('../lib/workspace-runtime.js')
  // 50ms 空闲回收，好在用例里等到它。
  const fixture = await createRuntimeFixture({ idleTimeoutMs: 50 })
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    const B = makeSession(fixture, 'B')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await (await fixture.agentsService.resume({ setup: undefined })).setup(B, B.sessionAgent)
    await fixture.connectAll()

    assert.equal(fixture.createdScopes.length, 1)
    assert.equal(fixture.createdScopes[0].disposed, false)

    // 关掉会话 A（cordis 销毁 agent scope → 跑本会话所有 effect 的 disposer）。
    await A.dispose()
    assert.equal(fixture.createdScopes[0].disposed, false, '还有会话在用，连接不得断开')
    assert.deepEqual(fixture.ownToolNames(B), ['mcp__db__x', 'mcp__db__y'])
    assert.deepEqual(fixture.ownToolNames(A), [], 'A 的投射已撤回')

    // 末个会话关掉：连接**不拆**，只进入空闲等待 —— 这就是「下一次要用时已经就绪」的前提。
    await B.dispose()
    assert.equal(fixture.connectionCount, 1, '末个会话关掉后连接必须保留（空闲）')
    const idleRow = (await projectConnectionsView(fixture.ctx))[0]
    assert.equal(idleRow.refs, 0)
    assert.equal(idleRow.idle, true, '空闲等待必须能从诊断视图看出来')

    // 空闲超时到点才真的回收（替身的作用域 dispose 还会异步把连接计数减掉，所以等计数）。
    assert.ok(await waitFor(() => fixture.connectionCount === 0), '空闲超时后必须回收连接')
  } finally {
    await fixture.cleanup()
  }
})

// ── 面板「重连」在**空闲保留**这个状态下也必须真的重建连接。这是本功能特意制造出来的常态
//    （最后一个会话结束 = 连接留着待用），而它不是「有存活会话」的场景：reconcile 只遍历
//    agentWorkspaceStates，没人挂着的时候它拆完旧连接就没有任何人再建新的 —— 面板会显示
//    「已重连」而连接其实没了，正好把「下次直接用」这条承诺打掉。 ──
// ── P3：退休必须**消费**关闭结果。旧实现 `.catch(onError).finally(delete)` 会在关闭失败/未确认时
//    照样删池，于是下一次建连立刻对着一个可能还没归还的 serverName 再挂一条（撞名或僵尸工具）。
//    正确行为：保留记录、明确报错、阻止替换；手动重连是唯一解除入口。 ──
test('P3：释放未确认时保留记录并阻止替换，手动重连才解除', async () => {
  const { installAgentRuntime: install, reconnectWorkspaceServer } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ idleTimeoutMs: 0 })
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await fixture.connectAll()
    assert.equal(fixture.createdScopes.length, 1)

    // 关闭返回"未确认 + 清理错误"——真实宿主在工具清理失败时就是这种结果。
    setCloseOutcome({ closeConfirmed: false, cleanupError: 'tool cleanup failed' })
    await A.dispose()

    // 退休走完：关闭未确认 → 记录 blocked → 同一次重连里尝试重建必须被拒绝。
    await assert.rejects(
      () => reconnectWorkspaceServer(fixture.ctx, fixture.wsRoot, 'db'),
      /未确认关闭/,
    )
    assert.equal(fixture.createdScopes.length, 1, '未确认关闭时不得新建第二条连接')
    assert.equal(fixture.mounts.length, 1, '不得再挂一份 host 实例')

    // 手动重连的解除语义：先撤掉占位，再按当前配置重建。
    setCloseOutcome({ closeConfirmed: true })
    await reconnectWorkspaceServer(fixture.ctx, fixture.wsRoot, 'db')
    assert.equal(fixture.createdScopes.length, 2, '解除占位后必须真的重建连接')
  } finally {
    setCloseOutcome({ closeConfirmed: true })
    await fixture.cleanup()
  }
})

// 释放抛错（不是返回未确认，而是 reject）同样必须保留记录、阻止替换——两条坏路径的区别只在
// 证据里，不在后果上。
test('P3：释放抛错时同样保留记录并阻止替换', async () => {
  const { installAgentRuntime: install, reconnectWorkspaceServer } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ idleTimeoutMs: 0 })
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await fixture.connectAll()

    setCloseOutcome(new Error('teardown exploded'))
    await A.dispose()
    await assert.rejects(
      () => reconnectWorkspaceServer(fixture.ctx, fixture.wsRoot, 'db'),
      /未确认关闭/,
    )
    assert.equal(fixture.createdScopes.length, 1, '释放抛错后也不得替换')
  } finally {
    setCloseOutcome({ closeConfirmed: true })
    await fixture.cleanup()
  }
})

// ── B6：0.2.2 的官方状态句柄 `closure()` 在正常释放后一定给出 `{ closeConfirmed: true }`
//    （或带 cleanupError 的未确认结果），从来没有 'unknown' 这种事实。关闭确认只认
//    `closeConfirmed === true && cleanupError === undefined`；拿不到确认就阻断替换。 ──
test('B6：关闭结果缺少有效 closeConfirmed:true 时阻断替换，不再有 unknown 放行分支', async () => {
  const { installAgentRuntime: install, reconnectWorkspaceServer, projectConnectionsView } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ idleTimeoutMs: 0 })
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await fixture.connectAll()

    setCloseOutcome({ closeConfirmed: 'unknown', source: 'host-status' })
    await A.dispose()
    await assert.rejects(
      () => reconnectWorkspaceServer(fixture.ctx, fixture.wsRoot, 'db'),
      /未确认关闭/,
    )
    assert.equal(fixture.createdScopes.length, 1, '没有确认关闭时不得新建第二条连接')
    assert.equal(fixture.mounts.length, 1, '不得再挂一份 host 实例')
    const rows = await projectConnectionsView(fixture.ctx)
    assert.equal(rows[0]?.state, 'blocked', `未确认关闭的连接必须如实显示 blocked：${JSON.stringify(rows)}`)
    assert.match(rows[0]?.blockReason ?? '', /关闭未确认（closeConfirmed=unknown）/)
  } finally {
    setCloseOutcome({ closeConfirmed: true })
    await fixture.cleanup()
  }
})

// B6 的另一半：`undefined` 只按公开契约解释为"从未注册过连接"（0.3 `dispose()` 的文档语义）→
// 视同已关，不能被收紧后的确认逻辑误伤而永久阻塞替换。
test('B6：dispose 返回 undefined（从未注册过连接）视同已关，不阻断替换', async () => {
  const { installAgentRuntime: install, reconnectWorkspaceServer, projectConnectionsView } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ idleTimeoutMs: 0 })
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await fixture.connectAll()

    setCloseOutcome(undefined)
    await A.dispose()
    await reconnectWorkspaceServer(fixture.ctx, fixture.wsRoot, 'db')
    assert.equal(fixture.createdScopes.length, 2, '从未注册过连接的关闭结果不得阻断下一次重建')
    const rows = await projectConnectionsView(fixture.ctx)
    assert.notEqual(rows[0]?.state, 'blocked', '视同已关的连接不得留下 blocked 占位')
  } finally {
    setCloseOutcome({ closeConfirmed: true })
    await fixture.cleanup()
  }
})

// ── B2：`cell.blocked` 置位后必须清空 `cell.disposing`，否则诊断视图永远把阻塞连接显示成
//    "disposing"，用户看不到真正的原因；`hosted.dispose()` 抛错时 `scoped.dispose()` 也必须
//    在 finally 里执行，不能泄漏作用域。 ──
test('B2：释放未确认后不再停留在 disposing，诊断如实给出 blocked 与 blockReason', async () => {
  const { installAgentRuntime: install, reconnectWorkspaceServer, projectConnectionsView } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ idleTimeoutMs: 0 })
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await fixture.connectAll()
    assert.equal(fixture.createdScopes.length, 1)

    // closeConfirmed=true 但带 cleanupError：真实宿主在传输已关、本地清理失败/超时时就是这种结果，
    // 同样属于"未确认关闭"，不能因为 closeConfirmed 是 true 就放行。
    setCloseOutcome({ closeConfirmed: true, cleanupError: 'tool cleanup failed' })
    await A.dispose()
    await assert.rejects(
      () => reconnectWorkspaceServer(fixture.ctx, fixture.wsRoot, 'db'),
      /未确认关闭/,
    )
    const rows = await projectConnectionsView(fixture.ctx)
    assert.equal(rows[0]?.state, 'blocked', `blocked 后不得再显示 disposing：${JSON.stringify(rows[0])}`)
    assert.equal(rows[0]?.blockReason, 'tool cleanup failed', 'blockReason 必须如实带出宿主清理错误')
    assert.equal(fixture.createdScopes[0].disposed, true, 'hosted.dispose 返回结果时 scoped.dispose 必须已执行')
    assert.ok(await waitFor(() => fixture.connectionCount === 0), '作用域释放后连接计数必须归零')

    // 手动重连是唯一解除入口：解除占位后必须真的重建，且不再停在 blocked/disposing。
    setCloseOutcome({ closeConfirmed: true })
    await reconnectWorkspaceServer(fixture.ctx, fixture.wsRoot, 'db')
    assert.equal(fixture.createdScopes.length, 2, '解除占位后必须真的重建连接')
    const after = await projectConnectionsView(fixture.ctx)
    assert.equal(after[0]?.state, 'ready', `重建后的连接不得残留 blocked/disposing：${JSON.stringify(after[0])}`)
    assert.ok(!after[0]?.blockReason, `解除后不得再带 blockReason：${JSON.stringify(after[0])}`)
  } finally {
    setCloseOutcome({ closeConfirmed: true })
    await fixture.cleanup()
  }
})

test('B2：hosted.dispose() 抛错时仍释放 scoped 作用域，且诊断给出 blocked 原因', async () => {
  const { installAgentRuntime: install, reconnectWorkspaceServer, projectConnectionsView } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture({ idleTimeoutMs: 0 })
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await fixture.connectAll()
    assert.equal(fixture.createdScopes.length, 1)

    setCloseOutcome(new Error('teardown exploded'))
    await A.dispose()
    await assert.rejects(
      () => reconnectWorkspaceServer(fixture.ctx, fixture.wsRoot, 'db'),
      /未确认关闭/,
    )
    assert.equal(fixture.createdScopes.length, 1, '释放抛错后不得替换')
    assert.equal(fixture.createdScopes[0].disposed, true, 'hosted.dispose() 抛错不得跳过 scoped.dispose()')
    assert.ok(await waitFor(() => fixture.connectionCount === 0), '作用域必须真正释放，不得泄漏')
    const rows = await projectConnectionsView(fixture.ctx)
    assert.equal(rows[0]?.state, 'blocked', `释放抛错后诊断必须如实显示 blocked：${JSON.stringify(rows[0])}`)
    assert.match(rows[0]?.blockReason ?? '', /teardown exploded/)
  } finally {
    setCloseOutcome({ closeConfirmed: true })
    await fixture.cleanup()
  }
})

// ── B1：等待预算用尽或 signal.abort 赢得 Promise.race 后，必须释放挂在 handle 上的 onChange
//    订阅；否则每次等待超时都会在状态句柄上永久留下一个回调，迟到的状态推送还会重入等待逻辑。 ──
test('B1：waitForConnectionReady 超时后释放 onChange 监听，迟到状态变化不再回调', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  setConnectDelay(150)
  const fixture = await createRuntimeFixture({ readyTimeoutMs: 60, idleTimeoutMs: 0 })
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    const started = Date.now()
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    const elapsed = Date.now() - started
    assert.ok(elapsed >= 40, `必须真的等过超时预算（实测 ${elapsed}ms）`)
    assert.equal(fixture.statusHandles.length, 1, '前置：共享连接必须已挂载并取得状态句柄')
    const handle = fixture.statusHandles[0]
    assert.equal(handle.activeListeners(), 0, '超时赢得等待后 onChange 监听器必须释放')
    assert.ok(handle.offCalls() >= 1, 'off 必须在 finally 中被调用')
    const releasedCalls = handle.offCalls()
    // 等到连接真正 connected（超过 connectDelay）：监听器已释放，迟到推送不得再触发回调。
    assert.ok(await waitFor(() => handle.current().state === 'connected', 2000), '连接最终应变为 connected')
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(handle.activeListeners(), 0, '释放后监听器不得被重新挂上')
    assert.equal(handle.offCalls(), releasedCalls, '迟到的状态变化不得再进入等待回调')
  } finally {
    setConnectDelay(0)
    await fixture.cleanup()
  }
})

test('B1：waitForConnectionReady 被 signal.abort 取消后释放 onChange 监听', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  setConnectDelay(5000)
  const fixture = await createRuntimeFixture({ readyTimeoutMs: 5000, idleTimeoutMs: 0 })
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    const controller = new AbortController()
    const mounting = fixture.handlers['agent/created']({ agent: A.sessionAgent, signal: controller.signal })
    assert.ok(await waitFor(() => fixture.statusHandles[0]?.activeListeners() === 1, 1500), '前置：等待期间必须已订阅状态句柄的 onChange')
    const handle = fixture.statusHandles[0]
    const started = Date.now()
    controller.abort()
    await mounting
    assert.ok(Date.now() - started < 1500, 'abort 后等待必须立刻结束')
    assert.equal(handle.activeListeners(), 0, 'abort 取消后 onChange 监听器必须释放')
    assert.ok(handle.offCalls() >= 1, 'off 必须在 finally 中被调用')
  } finally {
    setConnectDelay(0)
    await fixture.cleanup()
  }
})

// ── P5：`readyTimeoutMs` 的等待必须是**业务连接态**，不是"挂载流程走完"。真实宿主在激活结束
//    之后还会经历 connecting / waiting-*；只等 entry.ready 会让会话带着"还没连上"的工具集开跑。 ──
test('P5：挂载期的就绪等待等的是业务连接态，不是“激活结束”', async () => {
  const { installAgentRuntime: install, projectConnectionsView } = await import('../lib/workspace-runtime.js')
  setConnectDelay(350)
  const fixture = await createRuntimeFixture({ readyTimeoutMs: 3000 })
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    const started = Date.now()
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    const elapsed = Date.now() - started
    const rows = await projectConnectionsView(fixture.ctx)
    assert.equal(rows[0]?.connectionState, 'connected', `setup 返回时连接应已 connected：${JSON.stringify(rows[0])}`)
    assert.ok(elapsed >= 300, `必须真的等过业务连接态（elapsed=${elapsed}ms）`)
  } finally {
    setConnectDelay(0)
    await fixture.cleanup()
  }
})

// ── P4：宿主给出 `failed` 终态时按终态重建。旧实现要求"曾经有工具 + 现在为 0"，于是
//    "一次都没连上就失败"的连接永远不会被重建（用户只能重启宿主）。 ──
test('P4：宿主给出 failed 终态时按终态重建，不再靠“工具空集”猜', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  setTerminalFailed(true)
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    assert.equal(fixture.createdScopes.length, 1, '第一个会话先建立一条（已处于终态失败）连接')
    // 新会话挂载时的 recoverDead 必须以终态为准替换它，而不是"已经有一条就算了"。
    const B = makeSession(fixture, 'B')
    await (await fixture.agentsService.create({ setup: undefined })).setup(B, B.sessionAgent)
    assert.equal(fixture.createdScopes.length, 2, '终态失败的连接必须被重建')
  } finally {
    setTerminalFailed(false)
    await fixture.cleanup()
  }
})

test('shared project connection: reconnecting an idle-retained connection rebuilds it instead of leaving nothing', async () => {
  const { installAgentRuntime: install, projectConnectionsView, reconnectWorkspaceServer } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await fixture.connectAll()
    assert.equal(fixture.connectionCount, 1)
    // 会话结束 → 连接进入空闲保留（refs 归零、连接还在）。
    await A.dispose()
    const idle = (await projectConnectionsView(fixture.ctx))[0]
    assert.equal(idle.refs, 0)
    assert.equal(idle.idle, true, '前置条件：这条连接必须处在空闲保留态')
    assert.equal(fixture.connectionCount, 1)

    const result = await reconnectWorkspaceServer(fixture.ctx, fixture.wsRoot, 'db')
    assert.equal(result.hadLiveConnection, true, '点之前确实有一条活动连接')
    // 重建后必须仍有一条连接，且同样处于空闲保留（引用当场还回去，等下次会话复用）。
    assert.equal(fixture.connectionCount, 1, '空闲态重连必须建回一条新连接，而不是拆完什么都不剩')
    const after = await projectConnectionsView(fixture.ctx)
    assert.equal(after.length, 1, '重连后诊断视图里必须还有这条连接')
    assert.equal(after[0].refs, 0, '空闲态重连不产生悬挂引用')
    assert.equal(after[0].idle, true, '重建后的连接同样进入空闲保留')
  } finally {
    await fixture.cleanup()
  }
})

// ── 禁用的条目不该被「重连」凭空建出连接来（挂载路径同样跳过 disabled）。 ──
test('shared project connection: reconnecting a disabled entry does not build a connection', async () => {
  const { installAgentRuntime: install, reconnectWorkspaceServer, readWorkspaceConfigCached } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    // 写盘置为 disabled，再点重连。
    const configPath = join(fixture.wsRoot, '.dsh', 'mcp.json')
    const config = JSON.parse(await readFile(configPath, 'utf8'))
    config.mcpServers.db.disabled = true
    await writeFile(configPath, JSON.stringify(config, null, 2))
    const server = (await readWorkspaceConfigCached(fixture.ctx, fixture.wsRoot)).servers.find((s) => s.name === 'db')
    assert.equal(server.disabled, true, '前置条件：条目必须是 disabled')
    await reconnectWorkspaceServer(fixture.ctx, fixture.wsRoot, 'db')
    assert.equal(fixture.connectionCount, 0, '禁用条目不得因为点重连就建出连接')
  } finally {
    await fixture.cleanup()
  }
})

// ── 同项目两会话「交叉并发实际调用」项目 MCP，验证一份连接 + 不串扰 ──
test('shared project connection: two sessions call the project MCP concurrently without crosstalk', async () => {
  const { installAgentRuntime: install, workspaceMountErrorsView } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    const B = makeSession(fixture, 'B')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await (await fixture.agentsService.resume({ setup: undefined })).setup(B, B.sessionAgent)
    await fixture.connectAll()

    assert.equal(fixture.connectionCount, 1, '两个并发会话必须共用一条连接')
    assert.deepEqual(workspaceMountErrorsView(fixture.wsRoot), [])

    const toolA = fixture.agentOwnTools.get(A.sessionAgent).get('mcp__db__x')
    const toolB = fixture.agentOwnTools.get(B.sessionAgent).get('mcp__db__x')
    assert.ok(toolA && toolB, '两个会话各自 own 层都应拿到 mcp__db__x')

    // 交叉并发：A、B 各发 25 个带唯一 echo 的调用，全部经同一条连接多路复用。
    const jobs = []
    for (let i = 0; i < 25; i += 1) {
      jobs.push(toolA.execute({ echo: `A${i}` }).then((r) => ['A' + i, r.content[0].text]))
      jobs.push(toolB.execute({ echo: `B${i}` }).then((r) => ['B' + i, r.content[0].text]))
    }
    const out = await Promise.all(jobs)
    const crossed = out.filter(([tag, text]) => text !== `x:${tag}`)
    assert.deepEqual(crossed, [], '并发交叉调用出现串扰: ' + JSON.stringify(crossed))
    assert.equal(fixture.sharedClientCalls.length, 50)
    assert.equal(fixture.connectionCount, 1)
  } finally {
    await fixture.cleanup()
  }
})

// ── 并发 setup 竞态：check→await→set 未串行化会让两个会话各建一份连接、触发 serverName 冲突 ──
test('shared project connection: concurrent setup of two sessions builds ONE connection (setup race serialized)', async () => {
  const { installAgentRuntime: install, workspaceMountErrorsView, readWorkspaceConfigCached } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    // 预填配置缓存：让两个 setup 跳过文件读取、同步进入 acquire。再把 mcp-client 的模块
    // 加载换成受控 barrier：不 resolve 前两个 acquire 都停在 await 处——否则 fs.stat 时序
    // 会让第一个 setup 先全链路跑完，第二个变成顺序复用，测不出竞态。
    install(fixture.ctx)
    await readWorkspaceConfigCached(fixture.ctx, fixture.wsRoot)
    const originalImport = fixture.ctx.loader.import
    const mcpBarrier = []
    fixture.ctx.loader.import = (name) => name === '@deepseek-ai/dsh-mcp-client' ? new Promise((resolve) => mcpBarrier.push(resolve)) : originalImport(name)
    const A = makeSession(fixture, 'A')
    const B = makeSession(fixture, 'B')
    const created = await fixture.agentsService.create({ setup: undefined })
    const resumed = await fixture.agentsService.resume({ setup: undefined })
    // dsh 启动恢复多会话的真实形态：并发 setup，不等待第一个完成。
    const pa = created.setup(A, A.sessionAgent)
    const pb = resumed.setup(B, B.sessionAgent)
    const deadline = Date.now() + 2000
    while (mcpBarrier.length < 1 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 1))
    assert.ok(mcpBarrier.length >= 1, '至少一个 acquire 发起 mcp-client 模块加载，实际 ' + mcpBarrier.length)
    for (const resolve of mcpBarrier) resolve(originalImport('@deepseek-ai/dsh-mcp-client'))
    await Promise.all([pa, pb])
    assert.equal(fixture.mounts.length, 1, '并发 setup 必须只挂一份 mcp-client')
    assert.equal(fixture.connectionCount, 1, '并发 setup 必须只建一条连接')
    assert.deepEqual(workspaceMountErrorsView(fixture.wsRoot), [], '并发 setup 不得触发 serverName 冲突')
    await fixture.connectAll()
    assert.deepEqual(fixture.ownToolNames(A), ['mcp__db__x', 'mcp__db__y'])
    assert.deepEqual(fixture.ownToolNames(B), ['mcp__db__x', 'mcp__db__y'])
  } finally {
    await fixture.cleanup()
  }
})

// ── 释放→重建竞态：teardown 是异步的，立即重开必须等旧连接归还 serverName ──
test('shared project connection: session churn reuses the live connection instead of rebuilding it', async () => {
  const { installAgentRuntime: install, workspaceMountErrorsView, projectConnectionsView } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    assert.equal(fixture.connectionCount, 1)

    // 会话关闭不再引发 teardown：连接留在空闲池里，所以「释放窗口」这种竞态窗口根本不存在了
    // ——旧实现要在这里等旧连接销毁完才允许新建，否则会撞 serverName。
    await A.dispose()
    assert.equal(fixture.createdScopes[0].disposed, false, '会话关闭不得拆连接')

    const B = makeSession(fixture, 'B')
    await (await fixture.agentsService.resume({ setup: undefined })).setup(B, B.sessionAgent)
    assert.equal(fixture.connectionCount, 1, '重开会话必须复用同一条连接')
    assert.equal(fixture.createdScopes.length, 1, '不得再建第二个作用域')
    const rows = await projectConnectionsView(fixture.ctx)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].refs, 1, '引用是从 0 加回同一条连接，而不是重建')
    assert.equal(rows[0].idle, false, '重新被引用的连接不再是空闲态')
    assert.deepEqual(workspaceMountErrorsView(fixture.wsRoot), [])
    await fixture.connectAll()
    assert.deepEqual(fixture.ownToolNames(B), ['mcp__db__x', 'mcp__db__y'])
  } finally {
    await fixture.cleanup()
  }
})

// ── HMR/卸载：cleanup 必须走每个 slot 自己的 cordis disposer 撤回投射并释放连接；
//    之后会话正常销毁不得重复释放（负计数/重复 dispose）。 ──
test('shared project connection: plugin cleanup retracts projections through the official disposer (HMR safety)', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    const cleanup = install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    const B = makeSession(fixture, 'B')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await (await fixture.agentsService.resume({ setup: undefined })).setup(B, B.sessionAgent)
    await fixture.connectAll()
    assert.equal(fixture.createdScopes.length, 1)
    assert.equal(fixture.ownToolNames(A).length, 2)
    assert.equal(fixture.ownToolNames(B).length, 2)
    // 模拟插件 HMR 重载：卸载旧实例（installAgentRuntime 返回的 cleanup 即 ctx.effect 的清理体）。
    await cleanup()
    assert.deepEqual(fixture.ownToolNames(A), [], 'HMR 后运行中会话的工具投射必须撤回')
    assert.deepEqual(fixture.ownToolNames(B), [])
    assert.equal(fixture.createdScopes[0].disposed, true, 'HMR 后共享连接必须释放')
    assert.equal(fixture.connectionCount, 0)
    // 会话之后正常销毁：slot 的 disposer 已被 cleanup 跑过，必须幂等（不重复释放、不负计数）。
    await A.dispose()
    await B.dispose()
    assert.equal(fixture.connectionCount, 0, '重复释放不得把计数压到负数或再次 dispose 连接')
  } finally {
    await fixture.cleanup()
  }
})

// ── 多 app root：一个 root 的 tools/change 与释放不得影响另一个 root 的投射/连接 ──
test('shared project connection: separate app roots never interfere', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const f1 = await createRuntimeFixture()
  const f2 = await createRuntimeFixture()
  try {
    install(f1.ctx)
    install(f2.ctx)
    const A = makeSession(f1, 'A')
    const B = makeSession(f2, 'B')
    await (await f1.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await (await f2.agentsService.create({ setup: undefined })).setup(B, B.sessionAgent)
    await f1.connectAll()
    await f2.connectAll()
    assert.equal(f1.connectionCount, 1)
    assert.equal(f2.connectionCount, 1)
    assert.equal(f1.ownToolNames(A).length, 2)
    assert.equal(f2.ownToolNames(B).length, 2)
    // 关掉 app1 的会话：连接进入空闲（不拆），app2 的连接与投射完全不受影响。
    await A.dispose()
    assert.equal(f1.connectionCount, 1, '会话关闭不等于连接关闭（空闲保留）')
    assert.deepEqual(f1.ownToolNames(A), [], 'app1 的投射必须撤回')
    assert.equal(f2.connectionCount, 1, '另一个 app root 的连接不得被牵连')
    assert.equal(f2.ownToolNames(B).length, 2)
  } finally {
    await f1.cleanup()
    await f2.cleanup()
  }
})

// ── 会话在建连期间被销毁：dsh-agent-loop 的 setupAndPublish 用 raceAbort 抛弃 setup 但不取消它。
//    所有权凭 cordis 的 assertActive 判定：作用域已销毁时 agentCtx.effect() 直接抛，引用当场归还。 ──
test('shared project connection: a session disposed mid-connect returns its reference (no leaked reference)', async () => {
  const { installAgentRuntime: install, readWorkspaceConfigCached, workspaceConnectionStatus } = await import('../lib/workspace-runtime.js')
  // 空闲超时留得比下面那句「等 setup 续跑」的 30ms 长，否则断言时连接已经被空闲回收了。
  const fixture = await createRuntimeFixture({ idleTimeoutMs: 200 })
  try {
    install(fixture.ctx)
    await readWorkspaceConfigCached(fixture.ctx, fixture.wsRoot)
    const originalImport = fixture.ctx.loader.import
    let releaseImport
    fixture.ctx.loader.import = (name) => (name === '@deepseek-ai/dsh-mcp-client'
      ? new Promise((resolve) => { releaseImport = () => resolve(originalImport(name)) })
      : originalImport(name))
    const A = makeSession(fixture, 'A')
    const pending = (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    const deadline = Date.now() + 2000
    while (!releaseImport && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 1))
    assert.ok(releaseImport, 'setup 必须已停在共享连接的模块加载上')
    // 会话此刻销毁（宿主已经在跑 prepared.dispose()），被抛弃的 setup 稍后才续跑。
    await A.dispose()
    releaseImport()
    await pending
    await new Promise((resolve) => setTimeout(resolve, 30))
    // 引用必须归零（这是这条用例真正守的性质）；连接本身按新语义进入空闲等待，由空闲超时回收。
    const idle = workspaceConnectionStatus(fixture.ctx, fixture.wsRoot, { name: 'db' })
    assert.equal(idle.refs, 0, '被抛弃的 setup 不得留下悬挂的引用计数')
    assert.equal(idle.mounted, true, '空闲连接仍然存在（这正是「下次要用时已经就绪」）')
    assert.equal(fixture.ownToolNames(A).length, 0, '已销毁的会话不应留下工具投射')
    assert.ok(fixture.warns.some((line) => line.includes('已归还共享连接引用')), JSON.stringify(fixture.warns))
    assert.ok(await waitFor(() => fixture.createdScopes[0].disposed), '空闲超时后必须回收这条连接')
  } finally {
    await fixture.cleanup()
  }
})

// ── 插件在建连期间被 HMR 卸载：generation 令牌（而不是会话记录）负责这条判定，引用同样归还。 ──
test('shared project connection: a plugin unloaded mid-connect returns the reference (generation token)', async () => {
  const { installAgentRuntime: install, readWorkspaceConfigCached } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    const cleanup = install(fixture.ctx)
    await readWorkspaceConfigCached(fixture.ctx, fixture.wsRoot)
    const originalImport = fixture.ctx.loader.import
    let releaseImport
    fixture.ctx.loader.import = (name) => (name === '@deepseek-ai/dsh-mcp-client'
      ? new Promise((resolve) => { releaseImport = () => resolve(originalImport(name)) })
      : originalImport(name))
    const A = makeSession(fixture, 'A')
    const pending = (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    const deadline = Date.now() + 2000
    while (!releaseImport && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 1))
    assert.ok(releaseImport, 'setup 必须已停在共享连接的模块加载上')
    // 会话仍然活着（effect 不会抛），但本代装饰器已经卸载：不能接管，否则谁都不会释放它。
    await cleanup()
    releaseImport()
    await pending
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(fixture.connectionCount, 0, '插件已卸载，飞行中的 setup 建出的连接必须当场归还')
    assert.equal(fixture.ownToolNames(A).length, 0)
    assert.ok(fixture.warns.some((line) => line.includes('插件已卸载')), JSON.stringify(fixture.warns))
  } finally {
    await fixture.cleanup()
  }
})

// ── 空闲保留态下的插件卸载：本改动新引入的生命周期状态（会话全没了、连接还留着）。
//    这条**不在替身夹具里**断言：真实 teardown 靠 cordis 的 fiber 级联（createScope 用
//    `ctx.plugin(scope)` 把作用域 fiber 挂在插件 fiber 下），而夹具的 createScope 是假的、
//    看不到级联。真实行为由 test/real-host-integration.test.mjs 的真宿主用例覆盖。 ──

// ── 生产主路径：真实 mcp-client 在 setup 当场还没注册任何工具（apply 在 cordis 的微任务里跑，
//    工具要等 connect + tools/list），投射完全依赖后续的 tools/change。 ──
test('shared project connection: tools registered after connect reach every live session via tools/change', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    const B = makeSession(fixture, 'B')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await (await fixture.agentsService.resume({ setup: undefined })).setup(B, B.sessionAgent)
    assert.equal(fixture.connectionCount, 1)
    assert.deepEqual(fixture.ownToolNames(A), [], 'setup 当场共享连接尚未注册工具')
    assert.deepEqual(fixture.ownToolNames(B), [])
    // 连接就绪 → mcp-client 注册工具 → tools/change。
    await fixture.publishTools(fixture.createdScopes[0])
    assert.deepEqual(fixture.ownToolNames(A), ['mcp__db__x', 'mcp__db__y'], '就绪后必须补投射进每个存活会话')
    assert.deepEqual(fixture.ownToolNames(B), ['mcp__db__x', 'mcp__db__y'])
  } finally {
    await fixture.cleanup()
  }
})

// ── 插件卸载必须能被宿主 await 到连接真正关闭，否则关停会早于 MCP 子进程退出。
//    会话销毁**不再**等于连接关闭（它只把连接留在空闲池里），所以 teardown promise 只在卸
//    载/重建这类「不再有效」的路径上产生。 ──
test('shared project connection: plugin unload teardown stays awaitable by the host', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const bySession = await createRuntimeFixture()
  try {
    install(bySession.ctx)
    const A = makeSession(bySession, 'A')
    await (await bySession.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    assert.equal(bySession.connectionCount, 1)
    await A.dispose()
    assert.equal(bySession.connectionCount, 1, '会话销毁后连接必须保留（空闲），不再产生 teardown')
  } finally {
    await bySession.cleanup()
  }
  const byUnload = await createRuntimeFixture()
  try {
    const cleanup = install(byUnload.ctx)
    await (await byUnload.agentsService.create({ setup: undefined })).setup(...spawn(makeSession(byUnload, 'A')))
    assert.equal(byUnload.connectionCount, 1)
    await cleanup()
    assert.equal(byUnload.connectionCount, 0, '插件卸载的 cleanup 必须返回 teardown promise')
  } finally {
    await byUnload.cleanup()
  }
})

// ── 配置变更：**就地重载**共享连接，而不是「继续复用旧的 + 等所有会话结束」。
//    依据是宿主自己的配置条目语义（mcp-client README: "Editing the configuration entry reloads
//    the server connection in place, and unchanged names stay unchanged"），而工具名是
//    (serverName, rawName) 的纯函数，所以重载不会让会话历史/权限规则失效。 ──
test('shared project connection: a config change reloads the shared connection in place', async () => {
  const { installAgentRuntime: install, workspaceConnectionStatus, readWorkspaceConfigCached } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    await (await fixture.agentsService.create({ setup: undefined })).setup(...spawn(A))
    assert.equal(fixture.mounts.at(-1)[1].command, 'psql')
    assert.equal(fixture.createdScopes.length, 1)
    await fixture.connectAll()
    assert.deepEqual(fixture.ownToolNames(A), ['mcp__db__x', 'mcp__db__y'])

    // 用户改了 .dsh/mcp.json（长度不同，必然绕过 mtime+size 短路），随后开新会话：
    // 挂载路径发现指纹变了 → 就地重载（旧连接 retire、新连接按新配置建）。
    await writeFile(join(fixture.wsRoot, '.dsh', 'mcp.json'), JSON.stringify({
      mcpServers: { db: { command: 'psql-next-generation', env: { KEY: '${KEY}' } } },
      exclude: ['github'],
    }, null, 2))
    const B = makeSession(fixture, 'B')
    await (await fixture.agentsService.resume({ setup: undefined })).setup(...spawn(B))
    assert.equal(fixture.createdScopes.length, 2, '配置变了必须重载：新的作用域 + 新的连接实例')
    assert.equal(fixture.createdScopes[0].disposed, true, '旧连接必须被销毁，不能留下双连接')
    assert.equal(fixture.connectionCount, 1, '同一时刻只应有一条')
    assert.equal(fixture.mounts.at(-1)[1].command, 'psql-next-generation')
    assert.ok(fixture.warns.some((line) => line.includes('就地重载')), '重载必须留下日志，' + JSON.stringify(fixture.warns))

    // 工具名不变（纯函数），所以旧会话不需要重开：它的槽位被重新指向新连接。
    await fixture.connectAll()
    assert.deepEqual(fixture.ownToolNames(A), ['mcp__db__x', 'mcp__db__y'], '旧会话的工具名集合必须不变')
    const after = await readWorkspaceConfigCached(fixture.ctx, fixture.wsRoot)
    const status = workspaceConnectionStatus(fixture.ctx, fixture.wsRoot, after.servers[0])
    assert.equal(status.configStale, false, '重载之后不再存在「配置待生效」这个长期状态')
    assert.equal(status.refs, 2)
  } finally {
    await fixture.cleanup()
  }
})

test('a moved workspace keeps the old session on its recorded cwd, mounts a new session at the new main directory, and revokes old-path writes', async (t) => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const { McpManagerGateway } = await import('../lib/index.js')
  const fixture = await createRuntimeFixture({ exclude: [] })
  const moved = await mkdtemp(join(tmpdir(), 'dsh-mcp-rt-moved-'))
  t.after(async () => {
    await fixture.cleanup()
    await rm(moved, { recursive: true, force: true })
  })
  await mkdir(join(moved, '.dsh'), { recursive: true })
  await writeFile(join(moved, '.dsh', 'mcp.json'), JSON.stringify({
    mcpServers: { db: { command: 'psql-moved' } },
    exclude: [],
  }), null, 2)

  install(fixture.ctx)
  const oldSession = makeSession(fixture, 'old-session')
  await (await fixture.agentsService.create({ setup: undefined })).setup(...spawn(oldSession))
  await fixture.connectAll()
  assert.deepEqual(fixture.ownToolNames(oldSession), ['mcp__db__x', 'mcp__db__y'])
  assert.equal(fixture.mounts[0][1].command, 'psql')

  fixture.replaceWorkspaces([{ path: moved, title: 'moved workspace' }])
  const newSession = makeSession(fixture, 'new-session', null, moved)
  await (await fixture.agentsService.create({ setup: undefined })).setup(...spawn(newSession))
  await fixture.connectAll()

  assert.equal(fixture.createdScopes.length, 2, 'new session must mount its new main directory without replacing the old session')
  assert.equal(fixture.createdScopes[0].disposed, false)
  assert.equal(fixture.mounts.at(-1)[1].command, 'psql-moved')
  assert.deepEqual(fixture.ownToolNames(oldSession), ['mcp__db__x', 'mcp__db__y'])
  assert.deepEqual(fixture.ownToolNames(newSession), ['mcp__db__x', 'mcp__db__y'])
  assert.equal(oldSession.sessionAgent.session.header.cwd, fixture.wsRoot)
  assert.equal(newSession.sessionAgent.session.header.cwd, moved)

  const gateway = { ctx: fixture.ctx }
  await assert.rejects(
    McpManagerGateway.prototype.addWorkspaceServer.call(gateway, {
      wsPath: fixture.wsRoot,
      spec: { name: 'old-session-is-not-authorization', transport: 'stdio', command: 'node' },
    }),
    (error) => error?.code === 'WORKSPACE_NOT_REGISTERED',
  )
  await McpManagerGateway.prototype.addWorkspaceServer.call(gateway, {
    wsPath: moved,
    spec: { name: 'moved-write', transport: 'stdio', command: 'node' },
  })
})

test('the final write transaction rechecks registry authorization after an earlier list snapshot', async () => {
  const { withRegisteredWorkspaceWrite } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    const configPath = join(fixture.wsRoot, '.dsh', 'mcp.json')
    const before = await readFile(configPath, 'utf8')
    await assert.rejects(
      withRegisteredWorkspaceWrite(fixture.ctx, fixture.wsRoot, async (_config, writeConfig) => {
        fixture.replaceWorkspaces([])
        await writeConfig({ servers: [] })
      }),
      (error) => error?.code === 'WORKSPACE_NOT_REGISTERED',
    )
    assert.equal(await readFile(configPath, 'utf8'), before, 'revocation inside the transaction must prevent any file write')
  } finally {
    await fixture.cleanup()
  }
})

// ── 面板必须能枚举项目 MCP 的工具：它们注册在共享作用域层里，toolInventory 走的全局视图看不到。
//    而且必须按 (wsPath, serverName) 精确定位：手工编辑 .dsh/mcp.json 能造出两个项目同名。 ──
test('shared project connection: the panel enumerates project MCP tools by (wsPath, serverName)', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const { McpManagerGateway } = await import('../lib/index.js')
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    const gateway = { ctx: fixture.ctx }
    const listTools = (payload) => McpManagerGateway.prototype.tools.call(gateway, payload)
    assert.deepEqual((await listTools({ name: 'db', wsPath: fixture.wsRoot })).tools, [], '尚无会话持有连接时应为空')
    await (await fixture.agentsService.create({ setup: undefined })).setup(...spawn(makeSession(fixture, 'A')))
    await fixture.connectAll()
    const listed = await listTools({ name: 'db', wsPath: fixture.wsRoot })
    assert.deepEqual(listed.tools.map((t) => t.name).sort(), ['mcp__db__x', 'mcp__db__y'])
    assert.equal(listed.ambiguous, false)
    // 另一个项目问同名 server：不能把本项目的工具列给它。
    const other = fixture.wsRoot + '-other'
    await mkdir(other)
    fixture.registerWorkspace(other, 'other')
    assert.deepEqual((await listTools({ name: 'db', wsPath: fixture.wsRoot + '-other' })).tools, [], '跨项目同名不得串工具')
    await assert.rejects(
      listTools({ name: 'db', wsPath: fixture.wsRoot + '-unregistered' }),
      (error) => error?.code === 'WORKSPACE_NOT_REGISTERED',
      '未登记路径不能被当作空项目静默查询',
    )
    // 全局 MCP 仍走原来的 toolInventory 通路（只传名字）。
    assert.deepEqual((await listTools({ name: 'github' })).tools.map((t) => t.name), ['mcp__github__a'])
  } finally {
    await fixture.cleanup()
  }
})

// ── 项目行状态与全局走同一个判定函数（deriveMcpPhase）：连接态取自 cordis fiber 的状态代号，
//    而不是猜 mcp-client 的日志文案。重连耗尽（fiber ACTIVE + 零工具）必须读成失败，不是恒显连接中。 ──
test('shared project connection: the row status comes from deriveMcpPhase over the fiber state, not log guessing', async () => {
  const { installAgentRuntime: install, readWorkspaceConfigCached } = await import('../lib/workspace-runtime.js')
  const { summarizeWorkspaceRow } = await import('../lib/index.js')
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    const server = (await readWorkspaceConfigCached(fixture.ctx, fixture.wsRoot)).servers[0]
    // 尚无会话持有连接：没有 fiber，与全局「条目未加载」同义。
    const idle = summarizeWorkspaceRow(fixture.ctx, fixture.wsRoot, server, undefined)
    assert.equal(idle.status, 'stopped')
    assert.equal(idle.refs, 0)

    await (await fixture.agentsService.create({ setup: undefined })).setup(...spawn(makeSession(fixture, 'A')))
    // fiber ACTIVE（mcp-client 的 apply 等到首次连接与 tools/list 结束才 ACTIVE）且零工具：终态失败。
    // 这条判定不需要任何日志——文案只用来填 lastError。
    const failed = summarizeWorkspaceRow(fixture.ctx, fixture.wsRoot, server, undefined)
    assert.equal(failed.status, 'failed', 'ACTIVE + 零工具就是不可用的终态，不该显示连接中')
    assert.match(failed.lastError, /未注册任何工具/)
    assert.notEqual(failed.mountFailed, true, '这是连接失败，不是挂载失败')
    // 有 mcp-client 日志时，用它替换 lastError 的文案（原因更具体），状态判定不变。
    fixture.emitMcpLog('error', 'mcp-client(db): giving up after 10 consecutive failed reconnect attempts — tools unregistered')
    const withLog = summarizeWorkspaceRow(fixture.ctx, fixture.wsRoot, server, undefined)
    assert.equal(withLog.status, 'failed')
    assert.match(withLog.lastError, /giving up/)
    // 工具就绪后：已连接。
    await fixture.connectAll()
    const connected = summarizeWorkspaceRow(fixture.ctx, fixture.wsRoot, server, undefined)
    assert.equal(connected.status, 'connected')
    assert.equal(connected.toolCount, 2)
    assert.equal(connected.lastError, null)
    assert.equal(connected.refs, 1)
    // 挂载失败是另一条通路：标记与文案都不同，面板不会把两者混成一句。
    const mountFailedRow = summarizeWorkspaceRow(fixture.ctx, fixture.wsRoot, server, 'command 求值为空')
    assert.equal(mountFailedRow.mountFailed, true)
    assert.match(mountFailedRow.lastError, /求值为空/)
    // 禁用的行与全局一致读成 disabled（而不是「连接中」那种误导性的加载态）。
    const disabled = summarizeWorkspaceRow(fixture.ctx, fixture.wsRoot, { ...server, disabled: true }, undefined)
    assert.equal(disabled.status, 'disabled')
  } finally {
    await fixture.cleanup()
  }
})

// ── 跨项目同名 serverName：0.1.5 起是合法配置（官方按注册作用域判重），两个项目各自的共享
//    作用域互不干扰，各自拿到自己的工具；面板只把「还有谁同名」当诊断事实，不写成失败原因。 ──
test('shared project connection: a duplicate serverName across projects stays isolated and is reported as a diagnostic fact', async () => {
  const { installAgentRuntime: install, readWorkspaceConfigCached } = await import('../lib/workspace-runtime.js')
  const { summarizeWorkspaceRow } = await import('../lib/index.js')
  const fixture = await createRuntimeFixture()
  const other = await mkdtemp(join(tmpdir(), 'dsh-mcp-dup-'))
  try {
    await mkdir(join(other, '.dsh'), { recursive: true })
    await writeFile(join(other, '.dsh', 'mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'psql' } } }))
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    const B = makeSession(fixture, 'B')
    B.sessionAgent.session.header.cwd = other
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await (await fixture.agentsService.resume({ setup: undefined })).setup(B, B.sessionAgent)
    await fixture.connectAll()
    // 两个项目各有自己的共享作用域，各自的工具只进各自会话的 own 层。
    assert.equal(fixture.createdScopes.length, 2)
    assert.deepEqual(fixture.ownToolNames(A), ['mcp__db__x', 'mcp__db__y'])
    assert.deepEqual(fixture.ownToolNames(B), ['mcp__db__x', 'mcp__db__y'])
    const server = (await readWorkspaceConfigCached(fixture.ctx, fixture.wsRoot)).servers[0]
    const row = summarizeWorkspaceRow(fixture.ctx, fixture.wsRoot, server, undefined)
    assert.deepEqual(row.duplicateOwners, [other], '同名必须作为诊断事实可观测')
    // 同名不等于冲突：官方按注册作用域判重，两个项目各自连上、各自拿到工具，所以不得把一条
    // 健康连接写成失败原因（只有 mountFailed / status=failed 时才把同名解释成可能的原因）。
    assert.equal(row.mountFailed, undefined)
    assert.equal(row.lastError, null)
  } finally {
    await rm(other, { recursive: true, force: true })
    await fixture.cleanup()
  }
})

// ── 单个工具注册失败不能被同一轮里后一个工具的成功抹掉（否则面板一切正常而会话缺工具）。 ──
test('shared project connection: one tool failing to register is not erased by a sibling success', async () => {
  const { installAgentRuntime: install, workspaceMountErrorsView } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    const original = A.tools.register.bind(A.tools)
    A.tools.register = (def) => {
      if (def.name === 'mcp__db__x') throw new Error('tool name collision')
      return original(def)
    }
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await fixture.connectAll()
    assert.deepEqual(fixture.ownToolNames(A), ['mcp__db__y'], '成功的那个仍应注册')
    assert.deepEqual(workspaceMountErrorsView(fixture.wsRoot), [{ serverName: 'db', error: 'tool name collision' }], '失败必须留在可观测记录里')
  } finally {
    await fixture.cleanup()
  }
})

// ── 键约定入口：appRoot 只接受真 ctx，传错会当场抛而不是把状态写进一个随手造的键里。 ──
test('shared project connection: the key convention entry rejects a non-context argument', async () => {
  const { workspaceToolSchemas } = await import('../lib/workspace-runtime.js')
  assert.throws(() => workspaceToolSchemas(undefined, 'db'), /cordis context/)
  assert.throws(() => workspaceToolSchemas('not-a-ctx', 'db'), /cordis context/)
})

// ── HMR 新旧两代重叠：被取代的旧代只收回自己的订阅，不得撕掉存活代的投射与会话记录。
//    这三件销毁动作（令牌/会话记录/投射）必须共用同一条归属判定 —— 只守住令牌那一件，
//    就等于承认重叠存在、却让另外两件在重叠时破坏存活代。 ──
test('shared project connection: a superseded generation leaves the surviving generation intact', async () => {
  const { installAgentRuntime: install, projectConnectionsView, reconcileWorkspaceConnections } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    // 重叠：新一代先装上，旧代随后才清理（HMR 的安装与卸载两半不同步）。
    const oldCleanup = install(fixture.ctx)
    const newCleanup = install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await fixture.connectAll()
    assert.deepEqual(fixture.ownToolNames(A).sort(), ['mcp__db__x', 'mcp__db__y'])
    assert.equal(fixture.connectionCount, 1)

    await oldCleanup()
    // 存活代的投射、连接、会话记录都必须还在。
    assert.deepEqual(fixture.ownToolNames(A).sort(), ['mcp__db__x', 'mcp__db__y'], '旧代清理不得撕掉存活代的工具投射')
    assert.equal(fixture.connectionCount, 1, '旧代清理不得销毁存活代的连接')
    const rows = await projectConnectionsView(fixture.ctx)
    assert.equal(rows.length, 1, '存活代的会话记录不得被旧代清理抹掉')
    // 会话记录若被旧代抹掉，配置对齐就再也找不到这个会话（remounted 恒为 0）—— 这条钉住那个后果。
    const remounted = await reconcileWorkspaceConnections(fixture.ctx, fixture.wsRoot)
    assert.equal(remounted.remounted, 1, '存活代仍必须能对齐它自己的存活会话')
    assert.deepEqual(fixture.ownToolNames(A).sort(), ['mcp__db__x', 'mcp__db__y'])

    // 存活代自己卸载：这时才把共享状态收干净。
    await newCleanup()
    assert.equal(fixture.connectionCount, 0, '末代卸载必须销毁连接')
    assert.deepEqual(fixture.ownToolNames(A), [], '末代卸载必须撤回投射')
  } finally {
    await fixture.cleanup()
  }
})

// ── 订阅失败必须回滚：ctx.on 抛出时不能留下半个挂载器（旧实现对应「不能留下被改写的方法」）。 ──
test('agent runtime install rolls back its subscriptions when subscribing fails', async () => {
  const { installAgentRuntime: install } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    assert.throws(() => install({ ...fixture.ctx, effect: undefined }), /effect\(\)/, '没有生命周期归属就不该装')
    const failure = new Error('subscribe refused')
    // agent/created 订阅成功、tools/change 订阅抛错：前者必须被收回去。
    const broken = {
      ...fixture.ctx,
      on(event, handler) {
        if (event === 'tools/change') throw failure
        return fixture.ctx.on(event, handler)
      },
    }
    assert.throws(() => install(broken), /subscribe refused/)
    assert.equal(fixture.handlers['agent/created'], undefined, '失败的安装不得留下订阅')
    // 事后仍可正常安装。
    const cleanup = install(fixture.ctx)
    assert.equal(typeof fixture.handlers['agent/created'], 'function')
    await cleanup()
    assert.equal(fixture.handlers['agent/created'], undefined)
  } finally {
    await fixture.cleanup()
  }
})

// ── 只读诊断视图：面板每行只看得见自己那一格，看不到「本进程共有几条共享连接、refs 有没有
//    卡住不归零」。这条视图要如实给出 refs 与 sessions 两个独立事实（相等=健康），并覆盖
//    ready / disposing 两种 cell 状态；它必须全程只读，不得改动引用计数。 ──
test('shared project connection: the read-only diagnostics view reports refs and sessions per connection', async () => {
  const { installAgentRuntime: install, projectConnectionsView } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    const A = makeSession(fixture, 'A')
    const B = makeSession(fixture, 'B')
    await (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    await (await fixture.agentsService.resume({ setup: undefined })).setup(B, B.sessionAgent)
    await fixture.connectAll()

    const rows = await projectConnectionsView(fixture.ctx)
    assert.equal(rows.length, 1, '同项目两个会话只应有一条共享连接')
    assert.deepEqual(rows[0], {
      wsPath: fixture.wsRoot,
      serverName: 'db',
      sessions: 2,
      duplicateOwners: [],
      state: 'ready',
      refs: 2,
      // 空闲回收策略与当前是否处于空闲等待：面板据此区分「暂时没人用」与「连接没了」。
      idleTimeoutMs: 300000,
      idle: false,
      toolCount: 2,
      // 连接态由官方状态句柄换算：代号（2 = connected，喂 deriveMcpPhase）+ 原始状态名。
      fiberState: 2,
      connectionState: 'connected',
      configStale: false,
      configError: '',
      scopeError: '',
    })
    // 只读：问一次诊断不得动引用计数，否则这个接口自己就会把连接锁死或提前释放。
    assert.equal((await projectConnectionsView(fixture.ctx))[0].refs, 2)
    assert.equal(fixture.connectionCount, 1)

    await A.dispose()
    const afterOne = await projectConnectionsView(fixture.ctx)
    assert.equal(afterOne[0].refs, 1, '一个会话结束后引用应减一')
    assert.equal(afterOne[0].sessions, 1, 'refs 与 sessions 必须同步下降（不相等即为漏引用）')

    await B.dispose()
    // 最后一个会话结束后：引用归零，但连接按新语义留在空闲池里 —— 视图如实带出 idle。
    const afterAll = await projectConnectionsView(fixture.ctx)
    assert.equal(afterAll.length, 1, '连接保留（空闲），不产生 disposing 占位')
    assert.equal(afterAll[0].refs, 0)
    assert.equal(afterAll[0].sessions, 0)
    assert.equal(afterAll[0].idle, true)
    assert.equal(fixture.connectionCount, 1)
  } finally {
    await fixture.cleanup()
  }
})

// ── 建连中（还没有 entry）也必须出现在视图里：卡在建连上恰恰是最需要排障的形态，
//    过滤掉等于看不见。此时没有连接态可读，configStale 给 null 而不是伪造 false。 ──
test('shared project connection: a connection still being established is visible as connecting', async () => {
  const { installAgentRuntime: install, projectConnectionsView } = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    install(fixture.ctx)
    const originalImport = fixture.ctx.loader.import
    let releaseImport
    fixture.ctx.loader.import = (name) => (name === '@deepseek-ai/dsh-mcp-client'
      ? new Promise((resolve) => { releaseImport = () => resolve(originalImport(name)) })
      : originalImport(name))
    const A = makeSession(fixture, 'A')
    const pending = (await fixture.agentsService.create({ setup: undefined })).setup(A, A.sessionAgent)
    const deadline = Date.now() + 2000
    while (!releaseImport && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 1))
    assert.ok(releaseImport, 'setup 必须已停在共享连接的模块加载上')

    const rows = await projectConnectionsView(fixture.ctx)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].state, 'connecting')
    assert.equal(rows[0].refs, 0)
    assert.equal(rows[0].sessions, 0)
    assert.equal(rows[0].configStale, null)
    assert.equal(rows[0].serverName, 'db')

    releaseImport()
    await pending
  } finally {
    await fixture.cleanup()
  }
})

test('scope failures are recorded and surfaced instead of reading as “connected”', async () => {
  const rt = await import('../lib/workspace-runtime.js')
  const { summarizeWorkspaceRow } = await import('../lib/index.js')
  const fixture = await createRuntimeFixture({ idleTimeoutMs: 20 })
  try {
    rt.installAgentRuntime(fixture.ctx)
    const session = makeSession(fixture, 'scope-1')
    // 两份 dsh-scope 实例的症状从建连起就存在：工具被注册到全局层。判定在「首次
    // fiber ACTIVE 读取时」一次性定论（否则每行每 5s 轮询都要比一次全局视图），
    // 所以泄漏事实必须在 setup 之前就位——这与真实故障的时序一致。
    fixture.globalSchemas.push({ name: 'mcp__db__leaked' })
    const created = await fixture.agentsService.create({ setup: undefined })
    await created.setup(session.ctx, session.sessionAgent)

    const status = rt.workspaceConnectionStatus(fixture.ctx, fixture.wsRoot, { name: 'db' })
    assert.match(status.scopeError, /有多份模块实例/, '作用域故障必须带出可判定的原因')

    // 面板行：必须标成作用域故障，而不是「0 工具 → 连接失败」——否则用户会去查 MCP 配置。
    // （真实宿主上 schemas(scopeKey) 认不出标签时会退回全局层，因此工具数是「读到」的而不是 0，
    //  这条更隐蔽的形状由 real-host-integration.test.mjs 用真 dsh-tools 覆盖；这里的替身只建模
    //  作用域层，所以不断言读取结果，只断言判定与上报。）
    const row = summarizeWorkspaceRow(fixture.ctx, fixture.wsRoot, { name: 'db', transport: 'stdio' }, undefined)
    assert.equal(row.status, 'failed')
    assert.equal(row.scopeFailed, true)
    assert.notEqual(row.mountFailed, true, '这是作用域故障，不是挂载失败')
    assert.match(row.lastError, /全局层/)

    // 只读排障视图同样如实带出（面板暂未接线，这条接口是排障入口）。
    const rows = await rt.projectConnectionsView(fixture.ctx)
    assert.match(rows.find((entry) => entry.serverName === 'db').scopeError, /全局层/)
    assert.equal(rt.workspaceScopeErrorsView(fixture.wsRoot).length, 1)

    // 面板每 5s 轮询都会走到这条路径：同一故障只该打一条日志，且结论不翻腾。
    const warnings = fixture.warns.filter((line) => line.includes('作用域工具视图不可用'))
    assert.equal(warnings.length, 1, JSON.stringify(fixture.warns))
    rt.workspaceConnectionStatus(fixture.ctx, fixture.wsRoot, { name: 'db' })
    assert.equal(fixture.warns.filter((line) => line.includes('作用域工具视图不可用')).length, 1)
    assert.equal(rt.workspaceScopeErrorsView(fixture.wsRoot).length, 1)

    // 故障消失（依赖树修复）后**新连接**必须重新判定：记账要能清掉，不能变永久假警报。
    // 新连接 = 旧连接被回收之后重建，所以这里用短空闲超时等到回收，再开新会话。
    fixture.globalSchemas.pop()
    await session.dispose()
    assert.ok(await waitFor(() => fixture.createdScopes[0].disposed), '空闲超时后旧连接必须回收，才有“新连接”可判')
    const healedSession = makeSession(fixture, 'scope-1-healed')
    const healedCreated = await fixture.agentsService.create({ setup: undefined })
    await healedCreated.setup(healedSession.ctx, healedSession.sessionAgent)
    fixture.publishTools(fixture.createdScopes.at(-1))
    const healed = rt.workspaceConnectionStatus(fixture.ctx, fixture.wsRoot, { name: 'db' })
    assert.equal(healed.scopeError, '')
    assert.deepEqual(rt.workspaceScopeErrorsView(fixture.wsRoot), [])
    assert.equal(summarizeWorkspaceRow(fixture.ctx, fixture.wsRoot, { name: 'db', transport: 'stdio' }, undefined).scopeFailed, undefined)
  } finally {
    await fixture.cleanup()
  }
})

test('a same-named global instance is never reported as a scope failure (undecidable, so not asserted)', async () => {
  const rt = await import('../lib/workspace-runtime.js')
  const { summarizeWorkspaceRow } = await import('../lib/index.js')
  // github 既有同名全局 loader 条目、它的工具又出现在全局视图里：与本项目连接的“泄漏”不可区分。
  const fixture = await createRuntimeFixture({ extraServers: { github: { command: 'gh-mcp' } } })
  try {
    rt.installAgentRuntime(fixture.ctx)
    const session = makeSession(fixture, 'scope-2')
    const created = await fixture.agentsService.create({ setup: undefined })
    await created.setup(session.ctx, session.sessionAgent)

    const status = rt.workspaceConnectionStatus(fixture.ctx, fixture.wsRoot, { name: 'github' })
    assert.equal(status.scopeError, '', '同名实例存在时不可判定，宁可不断言也不能冤枉健康连接')
    const row = summarizeWorkspaceRow(fixture.ctx, fixture.wsRoot, { name: 'github', transport: 'stdio' }, undefined)
    assert.notEqual(row.scopeFailed, true)
    assert.equal(row.status, 'failed', '连接已 ACTIVE 且 0 工具：仍按既有的 deriveMcpPhase 读作失败')
  } finally {
    await fixture.cleanup()
  }
})

test('a workspace registry failure is reported once instead of silently showing no projects', async () => {
  const rt = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    const originalGet = fixture.ctx.get
    const unique = `registry down ${Date.now()}`
    let failure = unique
    fixture.ctx.get = (name) => (name === 'workspaceRegistry'
      ? { list() {
          if (failure) throw new Error(failure)
          return [{ path: fixture.wsRoot, title: 'ws' }]
        } }
      : originalGet(name))

    const first = await rt.listWorkspaceRecords(fixture.ctx)
    assert.equal(first.ok, false)
    assert.equal(first.error.retryable, true)
    assert.equal(first.error.code, 'WORKSPACE_REGISTRY_READ_FAILED')
    assert.deepEqual(first.records, [])
    assert.deepEqual(first.paths, [])
    assert.deepEqual(await rt.listWorkspaceRecords(fixture.ctx), first)
    const warnings = fixture.warns.filter((line) => line.includes('读取工作区注册表失败'))
    assert.equal(warnings.length, 1, '轮询会重复走到这里，同一故障只该打一条日志')
    assert.match(warnings[0], new RegExp(unique))

    failure = ''
    const recovered = await rt.listWorkspaceRecords(fixture.ctx)
    assert.equal(recovered.ok, true)
    assert.equal(recovered.records.length, 1)
    assert.deepEqual(recovered.records[0], {
      id: '',
      title: 'ws',
      path: recovered.paths[0],
      key: `workspace-path:${recovered.paths[0]}#0`,
      sourceShape: 'path',
      sharedConfig: false,
    })

    failure = unique
    assert.equal((await rt.listWorkspaceRecords(fixture.ctx)).ok, false)
    assert.equal(
      fixture.warns.filter((line) => line.includes('读取工作区注册表失败')).length,
      2,
      '恢复后再次故障必须重新告警，不能被旧告警键永久吞掉',
    )
  } finally {
    await fixture.cleanup()
  }
})


// R2：诊断记录没有寿命——删除 / 禁用某条目后，横幅仍点名它，用户无法消除。
// 修法只在**读取端**按当前配置过滤：记录与清除逻辑一行不动（清者仍然只有「同一条目再次挂载
// 成功」），所以这里既要断言视图不再点名，也要断言记录本身还在——后者证明这不是第二真相源。
test('R2: stale diagnostics are filtered by the current config at read time, not cleared on write', async () => {
  const rt = await import('../lib/workspace-runtime.js')
  const { McpManagerGateway } = await import('../lib/index.js')
  // 默认 exclude=['github'] 是 restrict 路径的前置：deny 为空时 applyWorkspaceRestrict 直接返回，
  // 根本不会走到抛错分支（第一版写成 exclude: []，于是这条断言测的是空气）。
  const fixture = await createRuntimeFixture()
  try {
    // mutationResult 要定位 profile（include 条目），删/改的 RPC 才会正常返回；
    // entries() 每次返回新数组，换成稳定数组后推入的条目才可见。
    const rootConfig = join(fixture.wsRoot, 'cordis.yml')
    await writeFile(rootConfig, '[]\n')
    await writeFile(join(fixture.wsRoot, 'cordis.patch.yml'), '[]')
    const entries = fixture.ctx.loader.entries()
    entries.push({ id: 'include', options: { id: 'include', name: 'cordis:include', config: { path: pathToFileURL(rootConfig).href } } })
    fixture.ctx.loader.entries = () => entries
    // 真实失败路径：宿主拿不到 mcp-client。不是手工往表里塞一条记录。
    const originalImport = fixture.ctx.loader.import
    fixture.ctx.loader.import = async (name) => {
      if (name === '@deepseek-ai/dsh-mcp-client') throw new Error('模拟：宿主未提供 mcp-client')
      return originalImport(name)
    }
    // 同类：restrict 对齐失败。exclude 默认含 github，所以 deny 非空、走真实抛错分支。
    fixture.agentCtx.tools.restrict = () => { throw new Error('模拟：restrict 不可用') }

    rt.installAgentRuntime(fixture.ctx)
    const created = await fixture.agentsService.create({ setup: undefined })
    await created.setup(fixture.agentCtx, fixture.agentCtx.sessionAgent)

    const view = () => McpManagerGateway.prototype.getWorkspaceView.call({ ctx: fixture.ctx }, { wsPath: fixture.wsRoot })
    const names = (rows) => rows.map((row) => row.serverName)

    // 前置：两条真实故障都被记录下来，并且**出现在视图里**。
    assert.ok(rt.workspaceMountErrorsView(fixture.wsRoot).length === 1)
    assert.ok(rt.workspaceRestrictErrorView(fixture.wsRoot))
    assert.deepEqual(names((await view()).mountErrors), ['db'])
    assert.ok((await view()).restrictError)
    // 这个夹具里挂载已经失败，连接不可能是 ACTIVE，因此造不出真实的作用域故障；
    // scopeErrors 与 mountErrors 共用同一个「当前启用的条目」集合，规则相同。
    assert.deepEqual((await view()).scopeErrors, [])

    // 禁用 db：配置里还在，但已经不会被挂载，点名它就是撒谎。
    await McpManagerGateway.prototype.updateWorkspaceServer.call({ ctx: fixture.ctx }, {
      wsPath: fixture.wsRoot, spec: { name: 'db', transport: 'stdio', command: 'psql', disabled: true },
    })
    assert.deepEqual((await view()).mountErrors, [], '禁用后不得再点名')
    assert.ok((await view()).restrictError, '只过滤失效的那一类，不许一刀切掉所有诊断')
    assert.equal(rt.workspaceMountErrorsView(fixture.wsRoot).length, 1, '记录端不变：禁用不清表')

    // 显式重新启用；更新省略 disabled 已改为保留源状态，不能借 omission 偷偷启用。
    await McpManagerGateway.prototype.updateWorkspaceServer.call({ ctx: fixture.ctx }, {
      wsPath: fixture.wsRoot, spec: { name: 'db', transport: 'stdio', command: 'psql', disabled: false },
    })
    assert.deepEqual(names((await view()).mountErrors), ['db'])

    // 删除 → 视图不再点名，记录仍在（证明是读取端过滤）。
    const removed = await McpManagerGateway.prototype.removeWorkspaceServer.call({ ctx: fixture.ctx }, { wsPath: fixture.wsRoot, name: 'db' })
    assert.equal(removed.persisted, 'applied')
    assert.deepEqual((await view()).mountErrors, [], '删除后不得再点名')
    assert.equal(rt.workspaceMountErrorsView(fixture.wsRoot).length, 1, '删除不清表：清除者仍然只有「再次挂载成功」')

    // restrictError：deny 指向的全局条目都不在了 ⇒ 这条告警已经没有可作用的对象。
    // 只留 include 条目：profile 定位仍需要一个锚点，否则 readPatch 先抛，测到的就不是过滤。
    fixture.ctx.loader.entries = () => entries.filter((entry) => entry.options.id === 'include')
    assert.equal((await view()).restrictError, null, 'deny 涉及的条目全消失后不得再报')
    assert.ok(rt.workspaceRestrictErrorView(fixture.wsRoot), '记录仍在：读取端过滤，不是第二真相源')
  } finally {
    await fixture.cleanup()
  }
})

// R4：全局工具清单每次面板轮询都被整份重算——`ctx.tools.schemas()` 对每个工具的 parameters
// 深拷贝一遍（宿主 schemaOf(detach=true)），再逐台 server 做 JSON.stringify + SHA-256。
// 项目侧早有代次缓存（连接哨兵），全局侧没有；项目页每 5s 还要再付一份。
// 代次由 `tools/change` 定义：宿主在每次 register/dispose/restrict 时**同步**派发它
// （dsh-scope 的 ScopedLayers.effect），所以「代次变了」就是这个清单可能变了的唯一信号。
// list() 要走 profile 组合（managedState → readPatch），夹具补一个 include 条目当锚点。
async function makeProfileReadable(fixture) {
  const rootConfig = join(fixture.wsRoot, 'cordis.yml')
  await writeFile(rootConfig, '[]\n')
  await writeFile(join(fixture.wsRoot, 'cordis.patch.yml'), '[]')
  const entries = fixture.ctx.loader.entries()
  entries.push({ id: 'include', options: { id: 'include', name: 'cordis:include', config: { path: pathToFileURL(rootConfig).href } } })
  fixture.ctx.loader.entries = () => entries
}

test('R4: 同一代次内工具清单只枚举一次，tools/change 之后必须重新枚举', async () => {
  const rt = await import('../lib/workspace-runtime.js')
  const { McpManagerGateway } = await import('../lib/index.js')
  const fixture = await createRuntimeFixture()
  try {
    await makeProfileReadable(fixture)

    rt.installAgentRuntime(fixture.ctx)
    const created = await fixture.agentsService.create({ setup: undefined })
    await created.setup(fixture.agentCtx, fixture.agentCtx.sessionAgent)

    const gateway = { ctx: fixture.ctx }
    const list = () => McpManagerGateway.prototype.list.call(gateway)
    const view = () => McpManagerGateway.prototype.getWorkspaceView.call(gateway, { wsPath: fixture.wsRoot })

    // 预热一轮：连接、作用域判定这些一次性读取不属于稳态轮询。
    await list()
    await view()

    // 冷读：一次真实工具变更之后的第一轮必须重算，且同一代次里的第二次直接复用那一份。
    // （这正是面板的真实形状：事件 → 下一次轮询重算 → 之后每 5s 都命中。）
    fixture.setGlobalTools(['mcp__github__only'])
    await fixture.handlers['tools/change']()
    fixture.resetToolReads()
    const cold = await list()
    const enumerations = fixture.toolReads.globalSchemas
    await list()
    // 不变式是「同一代次只枚举一次全局清单」，不是「必须由这一次 list 触发」：
    // tools/change 的处理本身就可能先读一次（然后两个 list 共用同一份快照）。
    assert.ok(enumerations <= 1, `同一代次里最多枚举一次全局清单，实际 ${enumerations}`)
    assert.equal(fixture.toolReads.globalSchemas, enumerations, '同一代次里的第二次 list 不得再枚举')
    assert.ok(fixture.toolReads.schemas <= 1, `这条路径上最多一次 schema 读，实际 ${fixture.toolReads.schemas}`)
    assert.equal(cold.servers.find((server) => server.serverName === 'github').toolCount, 1, '必须是新数据')
    assert.equal(cold.servers.find((server) => server.serverName === 'exa').toolCount, 0, '旧条目必须归零')

    // 稳态：代次没变，面板每 5s 的两次调用都不该再枚举全局清单。
    fixture.resetToolReads()
    await list()
    await view()
    assert.equal(fixture.toolReads.globalSchemas, 0, '稳态轮询不该重算全局清单（项目页那份也一样）')

    // 反向：代次必须真的前进。同一次变更如果不派发事件，缓存就会一直返旧值——
    // 这条断言钉住「失效信号来自 tools/change，而不是某种自愈」。
    fixture.setGlobalTools(['mcp__github__a', 'mcp__github__b'])
    fixture.resetToolReads()
    const byEvent = await list()
    assert.equal(fixture.toolReads.globalSchemas, 0, '没有事件时代次不变（这是宿主的契约，不是我们的兜底）')
    assert.equal(byEvent.servers.find((server) => server.serverName === 'github').toolCount, 1, '缓存仍在服务旧值')
    await fixture.handlers['tools/change']()
    const afterEvent = await list()
    assert.equal(afterEvent.servers.find((server) => server.serverName === 'github').toolCount, 2, '事件之后必须看到新工具集')
  } finally {
    await fixture.cleanup()
  }
})

// R4 的另一半：`getWorkspaceView` 曾经给**每台全局服务器**各传一个
// `(name) => this.deferStateOf(name)`，而 deferStateOf 的默认路径会重新收集一次可见工具
// （`collectAvailableTools` → `ctx.tools.schemas()` 全量深拷贝）。735 工具 × 20 台 ≈ 2s/轮询，
// 而 list 早就按「一次枚举、每行复用」写了——同一个需求两套实现，其中一套在 5s 路径上。
test('R4: getWorkspaceView 与 list 共用同一次可见工具收集', async () => {
  const { McpManagerGateway } = await import('../lib/index.js')
  const fixture = await createRuntimeFixture()
  try {
    await makeProfileReadable(fixture)
    // 用真方法 + 只对 collectAvailableTools 计数：真正「每行各收一次」的位置就在那里。
    const gateway = { ctx: fixture.ctx }
    for (const method of ['collectAvailableTools', 'deferStateOf', 'loadingPolicy']) {
      gateway[method] = McpManagerGateway.prototype[method].bind(gateway)
    }
    const realCollect = gateway.collectAvailableTools
    let collected = 0
    gateway.collectAvailableTools = () => { collected += 1; return realCollect() }

    await McpManagerGateway.prototype.list.call(gateway)
    assert.equal(collected, 1, 'list 必须一次枚举、每行复用')
    collected = 0
    await McpManagerGateway.prototype.getWorkspaceView.call(gateway, { wsPath: fixture.wsRoot })
    assert.equal(collected, 1, '项目页也必须只收集一次（夹具里有 2 台全局服务器，逐行重收会是 2）')
  } finally {
    await fixture.cleanup()
  }
})

// ---------- R7：模块级可变单例的 owner ----------
//
// 这一组只问一个问题：**插件卸载之后，本 app root 留下的东西还在不在？**
// 现状（未修）的证据：诊断表是模块级 Map、键是项目路径，而 `cleanup()` 只清连接与会话记录，
// 于是"谁记录"与"谁清除"不是同一个 owner。后果 R2 已经量化过一次：删除/禁用之后面板继续
// 点名一个已经不存在的失败。这里把同一件事钉在**卸载**这条路径上。
//
// 为什么用 `fixture.effects` 触发卸载：cordis 卸载插件 fiber 时执行的就是这些 effect 的
// disposer（`installAgentRuntime` 把 cleanup 登记在那里）。夹具的 ctx 是纯对象、没有 fiber，
// 所以跑 disposer 是这条路径上**等价**的动作——不是模拟内部实现，而是执行它真正注册的回调。
async function unloadFixture(fixture) {
  for (const dispose of [...fixture.effects].reverse()) {
    try { await dispose() } catch { /* 卸载路径允许个别 disposer 抛错，不掩盖主断言 */ }
  }
}

test('卸载插件后，挂载失败记录必须消失（记录者与清除者是同一个 owner）', async () => {
  const rt = await import('../lib/workspace-runtime.js')
  const fixture = await createRuntimeFixture()
  try {
    await writeFile(join(fixture.wsRoot, '.dsh', 'mcp.json'), JSON.stringify({
      mcpServers: { db: { command: 'psql', failOnStartupError: true } },
      exclude: [],
    }, null, 2))
    fixture.ctx.loader.import = async () => { throw new Error('模拟：宿主未提供 mcp-client') }
    rt.installAgentRuntime(fixture.ctx)
    const created = await fixture.agentsService.create({ setup: undefined })
    await created.setup(fixture.agentCtx, fixture.agentCtx.sessionAgent)

    const before = rt.workspaceMountErrorsView(fixture.wsRoot)
    assert.equal(before.length, 1, `前置：必须真的记下一笔挂载失败，否则下面的断言是空转（实际 ${JSON.stringify(before)}）`)

    await unloadFixture(fixture)

    assert.deepEqual(rt.workspaceMountErrorsView(fixture.wsRoot), [],
      '插件已卸载，这条挂载失败没有 owner 了：留着它的后果是 HMR 重装后面板继续点名一个"历史上失败过、现在不属于任何实例"的服务器')
    // 更强的一条：不只是诊断表，本实例的**全部**可变状态都回到空白（代次、容器、owner 登记）。
    // 少了这一条，"只清了诊断、连接表与缓存还留着"会一直绿——而那正是 HMR 后旧连接被新会话
    // 复用的形态（已死 fiber、零工具、永不回收）。
    const facts = rt.hostStateFacts(fixture.ctx)
    for (const [field, value] of Object.entries(facts)) {
      if (field === "epoch") { assert.equal(value, 0, "工具代次必须回到起点"); continue }
      assert.ok(value === 0 || value === false, `卸载后 ${field} 必须归零/为空，实际 ${JSON.stringify(value)}：${JSON.stringify(facts)}`)
    }
  } finally {
    await fixture.cleanup()
  }
})

test('卸载插件后，作用域故障与 restrict 记录同样不留（诊断表只有一个 owner）', async () => {
  const rt = await import('../lib/workspace-runtime.js')
  // 宿主工具视图读失败 → 记 scopeError（这一类失败原本只能表现为"0 工具"）。
  // 触发方式照抄上面那条既有用例：先让投射就位，再关掉读面，然后推一次 tools/change。
  const fixture = await createRuntimeFixture()
  try {
    rt.installAgentRuntime(fixture.ctx)
    const created = await fixture.agentsService.create({ setup: undefined })
    await created.setup(fixture.agentCtx, fixture.agentCtx.sessionAgent)
    await fixture.connectAll()
    fixture.failToolReads(true)
    await fixture.handlers['tools/change']()

    const before = rt.workspaceScopeErrorsView(fixture.wsRoot)
    assert.ok(before.length > 0, `前置：必须真的记下一笔作用域故障（实际 ${JSON.stringify(before)}）`)

    await unloadFixture(fixture)

    assert.deepEqual(rt.workspaceScopeErrorsView(fixture.wsRoot), [],
      '卸载后作用域故障记录仍是脏的，同样会在重装后误导面板')
    assert.equal(rt.workspaceRestrictErrorView(fixture.wsRoot), null,
      'restrict 失败记录也必须随 owner 一起清')
  } finally {
    await fixture.cleanup()
  }
})

test('工具代次是 per app root 的：两个实例各自的代次互不推进', async () => {
  const rt = await import('../lib/workspace-runtime.js')
  // 代次是"本实例的 tools/change 计数"，它是 R4/R5 两个缓存的键。若它是模块级 let，
  // 两个 app 同进程（桌面端多窗口 / 测试并行）会互相把对方的缓存打穿——症状是"明明没变，
  // 每次轮询都全量重算"，只在多实例下出现，单实例测试永远看不见。
  const a = await createRuntimeFixture()
  const b = await createRuntimeFixture()
  try {
    rt.installAgentRuntime(a.ctx)
    rt.installAgentRuntime(b.ctx)
    const generationA = rt.toolsGenerationOf(a.ctx)
    const generationB = rt.toolsGenerationOf(b.ctx)
    assert.equal(typeof generationA, 'number', '前置：装了挂载器之后代次必须可信')
    assert.equal(generationA, generationB, '两个实例刚装好时应当从各自的起点开始（同值不代表共享，只看下面）')

    a.handlers['tools/change']?.()
    // noteToolsChanged 是合并/防抖的，直接观察它带来的代次变化；若实现是全局计数器，
    // B 的代次会跟着 A 一起前进。
    await new Promise((resolve) => setTimeout(resolve, 60))
    const afterA = rt.toolsGenerationOf(a.ctx)
    const afterB = rt.toolsGenerationOf(b.ctx)
    assert.ok(afterA > generationA, `A 的 tools/change 必须推进 A 自己的代次（${generationA} → ${afterA}）`)
    assert.equal(afterB, generationB, `B 没有被任何变更碰过，代次不得前进（${generationB} → ${afterB}）：模块级计数器会把两个实例的缓存一起打穿`)
  } finally {
    await a.cleanup()
    await b.cleanup()
  }
})


test("per-root 的可变状态只住在 HostState 里，不得再长出模块级容器", async () => {
  // R7 的防回退闸：这十份状态以前是模块级 WeakMap/WeakMap-of-Map，键是 app root。
  // 它们能"看起来没问题"很久——因为单实例测试里模块级与 per-instance 完全等价。
  // 一旦有人为了省事把其中任何一个改回模块级，代价不会立刻显形：
  //   · 代次回到全局 → 同进程另一个实例的每次变更都打穿本实例的缓存（第 3 条用例已量化）；
  //   · 容器回到模块级 → 卸载后不清，HMR 重装会复用上一代留下的条目。
  const source = await readFile(new URL("../lib/workspace-runtime.js", import.meta.url), "utf8")
  // 解析出所有**模块级声明名**（不拼动态正则：模板字符串里的反斜杠转义易错，
  // 实测把 \\b 写成退格字符后整套用例直接 SyntaxError，而错误信息指向 flags）。
  const declaredAtModuleScope = new Set(
    [...source.matchAll(/^(?:const|let|var) ([A-Za-z_$][\w$]*)/gm)].map((match) => match[1]),
  )
  for (const name of [
    "sharedConnections",
    "agentProjectSlotsByRoot",
    "activeGenerationByRoot",
    "globalSchemasCache",
    "toolInventoryCache",
    "denyCacheByRoot",
    "scopeModulePromises",
    "toolsChangeFlushByRoot",
    "warnedDiagnostics",
    "toolsEpoch",
  ]) {
    assert.equal(declaredAtModuleScope.has(name), false,
      `${name} 不得再是模块级状态：它是 per app root 的，住在 lib/host-state.js 的 HostState 里`)
  }
  // 反向：HostState 必须真的被用起来（少了这一半，“删掉所有状态”也能让上面几条变绿）。
  assert.ok(source.includes('import { HostState } from "./host-state.js"'), 'workspace-runtime 必须从 host-state.js 引入 HostState')
  assert.ok(source.includes("hostStateOf(ctx).dispose()"), "cleanup 必须调用 HostState.dispose（一处清）")
})


test('synchronous MCP startup failure releases the newly created scope', async () => {
  const fixture = await createRuntimeFixture({ synchronousFailure: true })
  try {
    installAgentRuntime(fixture.ctx)
    await fixture.agentsService.create().setup(fixture.agentCtx, fixture.agentCtx.sessionAgent)
    assert.equal(fixture.createdScopes.length, 1)
    assert.equal(fixture.createdScopes[0].disposed, true)
    const { workspaceMountErrorsView } = await import('../lib/workspace-runtime.js')
    assert.match(workspaceMountErrorsView(fixture.wsRoot)[0].error, /synchronous start failure/)
  } finally { await fixture.cleanup() }
})

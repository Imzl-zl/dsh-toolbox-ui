import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import * as dshTools from '@deepseek-ai/dsh-tools'
import * as scopeMod from '@deepseek-ai/dsh-scope'
import { pluginModuleUrl } from '../test-support/plugin-under-test.mjs'

const { installToolSearchRuntime, DEFAULTS } = await import(pluginModuleUrl('lib/tool-search-runtime.js'))

const { default: ToolRuntime, renderToolsSdk } = dshTools
const hasLegacyHost = typeof ToolRuntime.prototype.presentAs === 'function'
  && typeof ToolRuntime.prototype.sdkSchemas === 'function'
  && typeof renderToolsSdk === 'function'
if (process.env.DSH_EXPECT_STEP_TOOLSET === '0') {
  assert.equal(hasLegacyHost, true, 'the development baseline must exercise the legacy host contract')
}
const LEGACY_TEST_OPTIONS = {
  timeout: 60_000,
  skip: !hasLegacyHost && 'requires legacy presentAs / sdkSchemas / renderToolsSdk',
}

// 真宿主集成：真 cordis Context + 真 SystemPrompt + 真 ToolRuntime + 真 dsh-scope。
// 手写夹具证明不了"修好的代码在宿主里跑得对"——B2（interpolate）当初就是夹具全绿、
// 真宿主每步抛错。这条用例是唯一能防住那类复发的闸门。
//
// Resolve from the same tools dependency tree without relying on pnpm's directory layout.
const require_ = createRequire(import.meta.url)
const toolsRequire = createRequire(require_.resolve('@deepseek-ai/dsh-tools'))
const { default: SystemPrompt, renderPrompt } = hasLegacyHost
  ? await import(pathToFileURL(toolsRequire.resolve('@deepseek-ai/dsh-system-prompt')).href)
  : {}

// 32 个全局族工具（模拟 profile patch 里的 mcp 条目）。名字跟着 serverName 走——含连字符的
// 服务器名（内置目录 11/47 个）是 `+<server>` 约束的关键用例，用无连字符的名字测等于没测。
const globalTools = (server, count = 16) => Array.from({ length: count }, (_, index) => ({
  name: `mcp__${server}__g${index}`,
  description: `global deferred tool number ${index} for browser work`,
  parameters: { type: 'object', properties: { arg: { type: 'string' } } },
}))

/** 项目族工具：注册进 agent 自己的作用域层（workspace-runtime 投射项目 MCP 的形状）。 */
const OWN_TOOLS = Array.from({ length: 12 }, (_, index) => ({
  name: `mcp__proj__p${index}`,
  description: `project deferred tool number ${index} for database work`,
  parameters: { type: 'object', properties: { arg: { type: 'string' } } },
}))

async function createHost({ descriptionOf, hyphenated = false, deferNothing = false, globalToolCount = 16, presentation, limits, agentRuntime = false } = {}) {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  // PTC 会话需要 `ctx.ptcRuntime`：宿主 sdkSection 与 wireSchemas 都要求它存在
  // （`requirePtcRuntime` 在没有时会抛）。这里只需要 `language`——手册渲染器按它选，
  // 而 0.2.0 的渲染器还只有单个参数（`programFormat` 是 0.2.1 才有的，见 V2/G3）。
  if (presentation === 'ptc') ctx.provide('ptcRuntime', { language: 'typescript' })
  const tools = ctx.get('tools')
  const systemPrompt = ctx.get('systemPrompt')
  // 服务器名可切换成含连字符的（内置目录里 11/47 个是这种），用来覆盖 `+<server>` 约束。
  const server = hyphenated ? 'defer-me' : 'deferme'

  // 全局族：从根 ctx 注册 → 全局层。
  for (const schema of [...globalTools(server, globalToolCount), ...OWN_TOOLS]) {
    const description = descriptionOf?.(schema.name) ?? schema.description
    tools.register({
      name: schema.name,
      description,
      parameters: schema.parameters,
      output: { schema: { type: 'object', additionalProperties: true }, render: (_a, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute() { return { ok: true, tool: schema.name } },
    })
  }
  // 一个全局 prompt section，模拟 dsh-mcp-client 给每个服务器注册的 `mcp:<server>` 指令段。
  systemPrompt.section({ name: `mcp:${server}`, order: 3100, interpolate: false, text: () => 'DEFERME SERVER INSTRUCTIONS (up to 32KB)' })
  systemPrompt.section({ name: 'mcp:proj', order: 3100, interpolate: false, text: () => 'PROJ SERVER INSTRUCTIONS' })

  // agentRuntime: 装上**生产里的那一层**（它订阅 tools/change），于是 ToolSearch 拿到的
  // 工具代次是可信的、内容指纹会按代次复用。不装时运行时拿不到代次 → 每次全量算内容，
  // 与旧行为一致（下面"库存不变则目录字节稳定"那条走的也是这条安全退路）。
  let toolsGeneration
  if (agentRuntime) {
    const { installAgentRuntime, toolsGenerationOf } = await import(pluginModuleUrl('lib/workspace-runtime.js'))
    installAgentRuntime(ctx)
    toolsGeneration = () => toolsGenerationOf(ctx)
  }
  const dispose = installToolSearchRuntime(ctx, {
    // deferNothing 模拟"用户把所有服务器的延迟加载都关掉"：serverNames 仍是全集
    // （真实形状——serverNamesOf 恒返回全部已知服务器），只是 defer 集合为空。
    deferServers: () => (deferNothing ? [] : [server, 'proj']),
    serverNames: () => [server, 'proj'],
    ...(toolsGeneration === undefined ? {} : { toolsGeneration }),
    ...limits,
  })

  // agent 作用域：key 就是 agent 对象本身（dsh-agent-loop:778 `createScope(loopCtx, this)`
  // 就是这么做的——loop 实例同时是 scope key、带 ctx、带 session）。
  // 作用域必须从一个**已注入 tools 的 ctx** 上建，否则 `agent.ctx.tools` 属性访问会被
  // cordis 的 inject 守卫拒掉（真实宿主给 agent 的 ctx 就带 tools 依赖）。
  const agent = { id: 'a1', session: { deriveMessages: () => [] } }
  const injected = []
  await new Promise((resolve) => {
    injected.push(ctx.inject(['tools'], (toolCtx) => {
      const scope = scopeMod.createScope(toolCtx, agent)
      agent.ctx = scope.ctx
      agent.scope = scope
      resolve()
    }))
  })
  // 项目族工具注册进 agent 自己的层（own layer）——restrict 结构性遮不到的那一层。
  for (const schema of OWN_TOOLS) {
    agent.ctx.tools.register({
      name: schema.name,
      description: schema.description,
      parameters: schema.parameters,
      output: { schema: { type: 'object', additionalProperties: true }, render: (_a, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute() { return { ok: true, tool: schema.name } },
    })
  }
  // PTC 呈现：`presentAs` 必须在这个 agent 的**作用域 ctx** 上调用（而不是部署默认层），
  // 这正是本轮要验的 per-agent 判据。它同时注册 sdkSection/collapseSection 两个段。
  if (presentation === 'ptc') agent.ctx.tools.presentAs('ptc')

  // context 形状必须与宿主一致：`assembleContextFor` 返回 `{ agent, scope: agent, signal }`
  // （dsh-agent）。少给 agent 字段，handler 会按 fail-open 早退——那正是"没遮住"的样子。
  const assemble = () => systemPrompt.assemble({ agent, scope: agent, signal: new AbortController().signal })
  const call = (name, args = {}) => tools.execute({ callId: `c${Math.random()}`, name, arguments: args, agent, signal: new AbortController().signal })

  return { ctx, tools, agent, assemble, call, dispose: async () => { dispose(); await agent.scope?.dispose(); await ctx.fiber.dispose() } }
}

test('real host: PTC 会话的 tools:sdk 手册不含未发现的延迟工具，且真的更短', LEGACY_TEST_OPTIONS, async () => {
  // D1 的真宿主度量：PTC 下模型看的不是函数清单而是这份手册，插件改的正是它。
  // 期望值由宿主自己的渲染器独立算出来（`renderToolsSdk(sdkSchemas(agent))` 就是宿主
  // sdkSection 的算法），不比字符串猜。
  const host = await createHost({ presentation: 'ptc' })
  try {
    const assembly = await host.assemble()
    const section = assembly.sections.find((entry) => entry.name === 'tools:sdk')
    assert.ok(section, 'PTC 下必须真的有 tools:sdk 段')
    const untrimmed = renderToolsSdk(host.tools.sdkSchemas(host.agent))
    assert.notEqual(section.text, untrimmed, '手册必须被裁（前提自检通过才会走到这里）')
    assert.equal(section.text.includes('mcp__deferme__g0'), false, '未发现的延迟工具不得出现在手册里')
    assert.ok(section.text.includes('tool_search'), '搜索入口必须留在手册里（B6）')
    assert.ok(section.text.length < untrimmed.length, '裁完必须更短，否则 PTC 下仍然是净亏')
    // 函数清单在 PTC 下本来就只有 run_code（wireSchemas 的 collapse），遮罩是 no-op。
    assert.deepEqual(assembly.tools.map((tool) => tool.name), ['run_code'])

    // 发现之后必须回到手册里——但 PTC 下模型**不能直调** tool_search：collapses 只放行
    // run_code。这恰好解释了为什么手册里必须留着 tool_search（B6/F7）：它是程序内部唯一的
    // 搜索入口。"发现后回到手册"那条断言放在 `tool-search-runtime.test.mjs` 的 PTC 夹具里
    // （那里按嵌套派发的形状驱动，与真 host 里 run_code 内部调它等价）。
    const direct = await host.call('tool_search', { query: 'select:mcp__deferme__g3' })
    assert.equal(direct.isError, true, 'PTC 下 model-direct 调 tool_search 必须被 collapses 拒')
  } finally {
    await host.dispose()
  }
})

test('real host: 遮罩同时覆盖全局族与项目族，目录带 interpolate:false', LEGACY_TEST_OPTIONS, async () => {
  const host = await createHost()
  try {
    const assembly = await host.assemble()
    const names = assembly.tools.map((tool) => tool.name)

    // 全局族被遮。
    assert.equal(names.includes('tool_search'), true, '搜索工具必须可见')
    assert.equal(names.some((name) => name.startsWith('mcp__deferme__')), false, '全局族延迟工具必须被遮')
    // 项目族（注册在 agent own 层）同样被遮——决策 8① 的真宿主证明。
    assert.equal(names.some((name) => name.startsWith('mcp__proj__')), false, '项目族延迟工具必须被遮')

    const catalog = assembly.sections.find((section) => section.name === 'tool-search:catalog')
    assert.ok(catalog, '目录 section 必须追加')
    assert.equal(catalog.interpolate, false, '目录嵌第三方描述，绝不能插值')
    // 目录自 2026-10-26 起按服务器分组、只写裸名（全名由 tool_search 返回），所以断言裸名。
    assert.ok(catalog.text.includes('- g0'), '全局族裸名必须在目录里')
    assert.ok(catalog.text.includes('- p0'), '项目族裸名必须在目录里')
    assert.equal(catalog.text.includes('mcp__deferme__g0'), false, '分组形态不得再写全名')
    // 被延迟服务器的工具定义被遮，但它们的**使用说明**照旧进提示词：
    // 少的是 schema，不是「这台服务器该怎么用」。
    assert.equal(assembly.sections.find((s) => s.name === 'mcp:deferme').text, 'DEFERME SERVER INSTRUCTIONS (up to 32KB)')
    assert.equal(assembly.sections.find((s) => s.name === 'mcp:proj').text, 'PROJ SERVER INSTRUCTIONS')
  } finally {
    await host.dispose()
  }
})

test('real host: 工具描述里的 {{var}} 不会让每步组装抛错', LEGACY_TEST_OPTIONS, async () => {
  // B2 的复发闸门：这个 bug 当初手写夹具全绿，真宿主每步 renderPrompt 抛
  // `unknown prompt variable`，agent loop 每步失败。
  const host = await createHost({
    descriptionOf: (name) => (name === 'mcp__deferme__g0'
      ? 'Launch a browser with a {{profile}} template and ${VAR} syntax.'
      : undefined),
  })
  try {
    const assembly = await host.assemble()
    assert.doesNotThrow(() => renderPrompt(assembly), '含 {{var}} 的第三方描述绝不能打断提示词渲染')
    assert.ok(renderPrompt(assembly).includes('- g0'), '目录里是裸名（分组形态）')
  } finally {
    await host.dispose()
  }
})

test('real host: guard 拒绝未发现的直调，搜索后真 dispatcher 放行', LEGACY_TEST_OPTIONS, async () => {
  const host = await createHost()
  try {
    // 直调未发现的延迟工具：走真 registry 的完整管线（createExecution → pre-execute
    // waterfall → guardReason → dispatch），必须拿到我们带指引的拒绝。
    const denied = await host.call('mcp__deferme__g3')
    assert.equal(denied.isError, true)
    assert.match(denied.content[0].text, /is deferred/)
    assert.match(denied.content[0].text, /tool_search/)

    // 搜索命中。
    const found = await host.call('tool_search', { query: 'select:mcp__deferme__g3' })
    assert.equal(found.isError, false)
    const value = JSON.parse(found.content[0].text)
    assert.equal(value.matches[0].name, 'mcp__deferme__g3')
    assert.deepEqual(value.matches[0].parameters, { type: 'object', properties: { arg: { type: 'string' } } })

    // 再直调：这次必须真的执行到工具体。
    const allowed = await host.call('mcp__deferme__g3')
    assert.equal(allowed.isError, false)
    assert.equal(JSON.parse(allowed.content[0].text).tool, 'mcp__deferme__g3')

    // 项目族同理。
    const deniedOwn = await host.call('mcp__proj__p1')
    assert.equal(deniedOwn.isError, true)
    await host.call('tool_search', { query: 'select:mcp__proj__p1' })
    const allowedOwn = await host.call('mcp__proj__p1')
    assert.equal(allowedOwn.isError, false)
    assert.equal(JSON.parse(allowedOwn.content[0].text).tool, 'mcp__proj__p1')
  } finally {
    await host.dispose()
  }
})

test('real host: 发现后工具回到 assembly，服务器的使用说明始终在提示词里', LEGACY_TEST_OPTIONS, async () => {
  const host = await createHost()
  try {
    await host.call('tool_search', { query: 'select:mcp__deferme__g3' })
    const assembly = await host.assemble()
    assert.ok(assembly.tools.some((tool) => tool.name === 'mcp__deferme__g3'), '发现的工具必须回到工具列表')
    // 还有 15 个未发现时，工具定义被省下来了——但**怎么用这台服务器**不能跟着一起消失。
    assert.equal(assembly.sections.find((s) => s.name === 'mcp:deferme').text, 'DEFERME SERVER INSTRUCTIONS (up to 32KB)')

    for (let index = 0; index < 16; index++) await host.call('tool_search', { query: `select:mcp__deferme__g${index}` })
    const after = await host.assemble()
    assert.equal(after.sections.find((s) => s.name === 'mcp:deferme').text, 'DEFERME SERVER INSTRUCTIONS (up to 32KB)',
      '全部发现后同样保留')
  } finally {
    await host.dispose()
  }
})

test('real host: 本批返回的已发现工具不会被同一次搜索淘汰（真 dispatcher 直接调用）', LEGACY_TEST_OPTIONS, async () => {
  // 真 registry + 真 guard + 真 dispatcher：不是断言"结果里写了什么"，而是断言
  // 「按 instruction 直接调用真的能跑」。旧实现在这里会把先加载的工具当场淘汰。
  const host = await createHost({ limits: { maxResults: 1, maxDiscovered: 2 } })
  try {
    await host.call('tool_search', { query: 'select:mcp__deferme__g0' })
    await host.call('tool_search', { query: 'select:mcp__deferme__g1' })
    const found = await host.call('tool_search', { query: 'select:mcp__deferme__g0,mcp__deferme__g2' })
    const value = JSON.parse(found.content[0].text)
    assert.deepEqual(value.matches.map((match) => match.name), ['mcp__deferme__g0', 'mcp__deferme__g2'])

    const denied = []
    for (const match of value.matches) {
      const out = await host.call(match.name)
      if (out.isError) denied.push(match.name)
    }
    assert.deepEqual(denied, [], '本次结果里返回过的工具，紧接着调用必须成功')
  } finally {
    await host.dispose()
  }
})

test('real host: 库存不变则目录字节稳定，工具增减后跟随变化', LEGACY_TEST_OPTIONS, async () => {
  const host = await createHost()
  try {
    const first = (await host.assemble()).sections.find((s) => s.name === 'tool-search:catalog').text
    const second = (await host.assemble()).sections.find((s) => s.name === 'tool-search:catalog').text
    assert.equal(first, second, '库存不变必须是同一份字节（缓存前缀稳定）')

    // 新注册一个工具 → revision 变 → 目录必须跟上。
    host.tools.register({
      name: 'mcp__deferme__late',
      description: 'a late arrival tool',
      parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object', additionalProperties: true }, render: (_a, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute() { return { ok: true } },
    })
    const third = (await host.assemble()).sections.find((s) => s.name === 'tool-search:catalog').text
    assert.ok(third.includes('- late'), '新工具必须以裸名进入目录')
    assert.ok((await host.assemble()).tools.every((tool) => tool.name !== 'mcp__deferme__late'), '新工具在同一次组装里就被遮掉（无窗口）')
  } finally {
    await host.dispose()
  }
})

test('real host: 内容指纹按代次复用后，同名工具的内容变化仍然立刻反映到搜索索引', LEGACY_TEST_OPTIONS, async () => {
  // 生产形状：MCP 运行时在场 ⇒ 工具代次可信 ⇒ 组装期不再每次重算全量内容指纹（~13.5ms/735 工具）。
  // 那条捷径只在「每次 register/dispose 都派发 tools/change」成立时才是对的。这里用真 ToolRuntime
  // 走**名字不变、只有内容变**的路径——名字指纹盖不住它，只有代次能证明内容变了。
  const host = await createHost({ agentRuntime: true })
  try {
    const registerLate = (description) => host.tools.register({
      name: 'mcp__deferme__late',
      description,
      parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object', additionalProperties: true }, render: (_a, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute() { return { ok: true } },
    })
    const search = async (query) => {
      const result = await host.call('tool_search', { query })
      assert.equal(result.isError, false, result.content[0].text)
      return JSON.parse(result.content[0].text).matches.map((match) => match.name)
    }

    const disposeV1 = registerLate('alpha marker tool for database work')
    assert.ok((await search('alpha')).includes('mcp__deferme__late'), '前置：v1 的内容进了索引')

    // mcp-client 重连 / tools/list 变化的形状：先撤一批、再以同名重新注册，只改描述。
    // 名字集合（含顺序）不变 ⇒ 名字指纹不变，只有代次能说明"内容变了"。
    disposeV1()
    registerLate('omega marker tool for database work')
    assert.ok((await search('omega')).includes('mcp__deferme__late'), '内容变了必须重建索引（代次缓存不能吞掉它）')
    assert.equal((await search('alpha')).includes('mcp__deferme__late'), false, '旧描述必须退出索引')
  } finally {
    await host.dispose()
  }
})

test('real host: 没有任何服务器被延迟时，引导段与目录段都不进提示词', LEGACY_TEST_OPTIONS, async () => {
  // P2：引导段是启动时一次性注册的静态 section，而 defer 是活状态。曾经它无条件注入，
  // 于是"全部关掉延迟加载"之后模型仍读到"Some tools are deferred… call tool_search…"——
  // 在教它去找一批并不存在的延迟工具。这里在真宿主 + 真 renderPrompt 上钉住两个方向。
  const off = await createHost({ deferNothing: true })
  try {
    const assembly = await off.assemble()
    const prompt = renderPrompt(assembly)
    assert.equal(prompt.includes('Some tools are deferred'), false, '没有延迟工具时引导段不得出现在提示词里')
    assert.equal(prompt.includes('Deferred tool catalog'), false, '目录段同理（两者是同一句话的两半）')
    // 另一半：不延迟就必须全量可见——那正是关掉这个功能想要的行为。
    assert.ok(assembly.tools.some((tool) => tool.name.startsWith('mcp__deferme__')), '关掉延迟后全局族工具必须全量可见')
    assert.ok(assembly.tools.some((tool) => tool.name.startsWith('mcp__proj__')), '项目族同理')
    // issue #9：用户报"MCP 全部禁用依然会加载 tool_search"——模型看见它就去搜一次空目录。
    // 现在的契约：**没有可搜的东西时搜索入口不发给模型**；它本身仍注册在宿主里
    //（有工具被延迟时，下一次组建立刻又出现），所以 ctx.tools.schemas() 仍能看到它。
    assert.equal(assembly.tools.some((tool) => tool.name === 'tool_search'), false,
      '没有延迟工具时不得把搜索入口发给模型（issue #9）')
    assert.equal(off.tools.schemas().some((schema) => schema.name === 'tool_search'), true,
      '搜索工具仍应注册在宿主：这是"没有东西可搜"，不是"把功能关掉"')
  } finally {
    await off.dispose()
  }

  const on = await createHost()
  try {
    const prompt = renderPrompt(await on.assemble())
    assert.ok(prompt.includes('Some tools are deferred'), '有东西被延迟时引导段必须出现')
    assert.ok(prompt.includes('Deferred tool catalog'), '目录段也必须出现')
  } finally {
    await on.dispose()
  }
})

test('real host: +约束对含连字符的服务器名生效', LEGACY_TEST_OPTIONS, async () => {
  // 服务器名必须**真的含连字符**。内置目录 47 个 serverName 里 11 个含 `-`
  // （chrome-devtools、brave-search、sequential-thinking…）；修复前约束段只取一个拉丁词
  // （`/^\+([a-z0-9_-]+)/` → 'defer-me'），而工具名按非字母数字切词
  // （['mcp','defer','me','g3']），于是 `+defer-me` 恒不命中、整条查询静默返回空。
  const host = await createHost({ hyphenated: true })
  try {
    const value = JSON.parse((await host.call('tool_search', { query: '+defer-me g3' })).content[0].text)
    assert.deepEqual(value.matches.map((m) => m.name), ['mcp__defer-me__g3'])

    // 只有约束词、没有排序词：`+<server>` 的常用形态，按名字约束平权返回。
    // 仍受 max_results 约束（默认 DEFAULTS.maxResults）——全量枚举不该走这条路，
    // 模型要某服务器的全部工具时该读目录 section（列了全部名字）或用 `select:`。
    // 断言"受约束"而不是钉死一个数字：钉数字会让限额调优无谓地红在这里。
    const only = JSON.parse((await host.call('tool_search', { query: '+defer-me' })).content[0].text)
    assert.ok(only.matches.length > 0 && only.matches.length <= DEFAULTS.maxResults)
    assert.ok(only.matches.every((m) => m.name.startsWith('mcp__defer-me__')))

    // 不匹配的约束词返回空，而不是误伤全部候选。
    const none = JSON.parse((await host.call('tool_search', { query: '+nope g3' })).content[0].text)
    assert.deepEqual(none.matches, [])
  } finally {
    await host.dispose()
  }
})

test('real host: select: 返回的每个工具都能直接调，即使一批超过 maxDiscovered', LEGACY_TEST_OPTIONS, async () => {
  // 回归：`select:` 是目录 section 指明的"知道名字就用它"的路径，**不受 maxResults 限制**，
  // 一次返回请求的全部名字；而 maxDiscovered 的淘汰在整批加入**之后**执行，于是同一批里靠前
  // 的工具被立刻重新遮罩。模型的处境自相矛盾：结果里同时写着 discoveredTools=30 与
  // discoveredCount=20、instruction 说"按名字直接调"，而其中 10 个下一次调用必被守卫拒。
  // 这就是项目纪律里的"看起来成功了其实没生效"。
  const count = DEFAULTS.maxDiscovered + 10
  const host = await createHost({ globalToolCount: count })
  try {
    const names = globalTools('deferme', count).map((schema) => schema.name)
    const value = JSON.parse((await host.call('tool_search', { query: `select:${names.join(',')}` })).content[0].text)

    assert.equal(value.matches.length, names.length, 'select: 按请求原样回报全部名字')
    // 自洽性：报告的发现总数不能小于本次刚发现的数目。
    assert.ok(value.discoveredCount >= value.discoveredTools.length,
      `discoveredCount(${value.discoveredCount}) 不得小于本次新发现数(${value.discoveredTools.length})`)

    // 承诺的可执行性：instruction 说了"按名字直接调"，那就必须每个都能调。
    const denied = []
    for (const name of names) {
      const out = await host.call(name)
      if (out.isError) denied.push(name)
    }
    assert.deepEqual(denied, [], '刚返回 schema 的工具不得在下一次调用被拒绝')
  } finally {
    await host.dispose()
  }
})

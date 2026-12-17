// W2：ToolSearch 在 0.3 的两条发现路径。
//
//   · native：声明 = 注册集合。未发现的受管工具**不注册**（所以模型看不见、调用被拒）；
//     搜索提交发现集后把注册补齐，宿主写 tool-addition，**下一步**可调用。
//   · ptc：绑定在步骤开始时已固定，隐藏只发生在 `tools:sdk` 文本上（重渲染子集）；
//     搜索后同一程序仍可调用（见 .tmp-w0/e6-ptc-sdk-trim.mjs 的机制证据）。
//
// 组成是真实 0.3 模块：真 system-prompt/agent-loop/native root/PTC root + 真 stdio MCP fixture；
// 只有 LLM 适配器按宿主测试约定脚本化。工作区投影在这里按 workspace-runtime 的同一规则手工执行
// （可见性钩子 + 发现提交后重投射），面板级装配由 W1 的 64 条 fixture 测试与 W5 真实 profile 覆盖。
//
// 两条用例整条都归 0.3（注册集合 + 0.3 的投影/事件形状）；0.2.2 腿上它们带理由 skip。
// `dsh-session-*` 与 `dsh-tool-registry-*` 在 0.2.2 线上不存在，所以只在**用例体内** import：
// 模块级静态 import 会让那条腿在加载期 ERR_MODULE_NOT_FOUND，连"带理由 skip"都做不到。
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import LlmRuntime, { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import * as McpClient from '@deepseek-ai/dsh-mcp-client'
import { createScope } from '@deepseek-ai/dsh-scope'
import test from 'node:test'
import { legSkipReason } from '../test-support/host-leg.mjs'
import { toolCatalogFor } from '../lib/tool-catalog.js'
import { resolveToolLoadingPolicy } from '../lib/tool-loading-policy.js'
import { installToolSearchRuntime } from '../lib/tool-search-runtime.js'

const checkout = fileURLToPath(new URL('..', import.meta.url))

const FIXTURE = `
const marker = process.argv[2] ?? 'none'
process.stdin.setEncoding('utf8')
let buf = ''
const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n')
process.stdin.on('data', (chunk) => {
  buf += chunk
  let index
  while ((index = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, index)
    buf = buf.slice(index + 1)
    if (!line.trim()) continue
    const message = JSON.parse(line)
    if (message.method === 'initialize') {
      send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'search-fixture', version: '1.0.0' } } })
    } else if (message.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: message.id, result: { tools: [
        { name: 'echo', description: 'Echo text from the fixture server.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false } },
      ] } })
    } else if (message.method === 'tools/call') {
      send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: marker + ':' + String(message.params.arguments?.text ?? '') }] } })
    } else if (message.id !== undefined) {
      send({ jsonrpc: '2.0', id: message.id, result: {} })
    }
  }
})
`

// 多工具夹具：Issue #28 的连续发现 / LRU / 撤回场景需要多个受管工具。
const MULTI_FIXTURE = `
const marker = process.argv[2] ?? 'none'
process.stdin.setEncoding('utf8')
let buf = ''
const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n')
process.stdin.on('data', (chunk) => {
  buf += chunk
  let index
  while ((index = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, index)
    buf = buf.slice(index + 1)
    if (!line.trim()) continue
    const message = JSON.parse(line)
    if (message.method === 'initialize') {
      send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'search-multi-fixture', version: '1.0.0' } } })
    } else if (message.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: message.id, result: { tools: [
        { name: 'echo', description: 'Echo text from the fixture server.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false } },
        { name: 'alpha', description: 'Read the alpha record from the fixture server.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false } },
        { name: 'beta', description: 'Read the beta record from the fixture server.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false } },
        { name: 'gamma', description: 'Read the gamma record from the fixture server.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false } },
      ] } })
    } else if (message.method === 'tools/call') {
      send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: marker + ':' + String(message.params.arguments?.text ?? '') }] } })
    } else if (message.id !== undefined) {
      send({ jsonrpc: '2.0', id: message.id, result: {} })
    }
  }
})
`

function textResponse(text) {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 2 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function toolCallResponse(callId, name, args) {
  const argumentsJson = JSON.stringify(args)
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: callId, name, argumentsDelta: argumentsJson },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name, arguments: argumentsJson } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

/** 0.3 PTC 的最小脚本化运行时：只执行真实绑定的函数体，不替代任何宿主分发链路。 */
function scriptedPtcRuntime() {
  return {
    language: 'typescript',
    programFormat: 'function-body',
    isolation: 'process',
    retainsState: false,
    sandboxMode: undefined,
    executionInstructions: '',
    resolve(request) {
      return { ...request, timeoutMs: request.timeoutMs ?? 60_000 }
    },
    async release() {},
    async run(spec) {
      const namespace = spec.bindings?.find((entry) => entry?.global === 'tools')
      if (namespace === undefined) {
        return { output: [], error: { kind: 'protocol', message: 'missing tools binding namespace' } }
      }
      const bound = Object.create(null)
      for (const [name, call] of Object.entries(namespace.functions)) {
        bound[name] = async (args) => call(args)
      }
      try {
        const program = new Function('tools', `return (async () => {\n${spec.program}\n})()`)
        const value = await program(bound)
        return { output: value === undefined ? [] : [{ type: 'text', text: JSON.stringify(value) }], value }
      } catch (error) {
        return { output: [], error: { kind: 'exception', message: error?.message ?? String(error) } }
      }
    },
  }
}

/** PTC 程序体：先点名发现，再按原名调用该绑定。 */
function discoverAndCallProgram(tool, text) {
  return [
    `const search = await tools.tool_search({ query: 'select:${tool}' })`,
    `const result = await tools[${JSON.stringify(tool)}]({ text: ${JSON.stringify(text)} })`,
    'return { found: search.matches.map((match) => match.name), result }',
  ].join('\n')
}

/** PTC 程序体：只点名发现，不调用目标绑定。 */
function discoverOnlyProgram(tool) {
  return [
    `const search = await tools.tool_search({ query: 'select:${tool}' })`,
    'return { found: search.matches.map((match) => match.name) }',
  ].join('\n')
}

async function readSessionEvents(agent) {
  return agent.session.readEvents()
}

const systemMessagesOf = (events) => events.filter((event) => event?.type === 'system/message')

/** `system/message` 的段落账本：段名 → 正文、notice 与来源条目。 */
function systemSectionsOf(event) {
  const message = event?.data?.message
  const map = new Map()
  if (!Array.isArray(message?.source?.sections)) return map
  for (const entry of message.source.sections) {
    if (entry?.state === 'retired') continue
    const block = message.content?.[entry.contentIndex]
    const notice = Array.isArray(entry.noticeIndex)
      ? entry.noticeIndex.map((index) => message.content?.[index]?.text ?? '').join('\n')
      : ''
    map.set(entry.name, {
      text: block?.type === 'text' ? block.text : '',
      notice,
      entry,
    })
  }
  return map
}

const systemMessageText = (event) => (Array.isArray(event?.data?.message?.content) ? event.data.message.content : [])
  .filter((block) => block?.type === 'text')
  .map((block) => block.text)
  .join('\n')

class MockAdapter extends LlmAdapter {
  requests = []
  constructor(script) { super(); this.script = script }
  async resolveModel(provider, model) { return { provider, id: model, name: model } }
  async * stream(options) {
    this.requests.push(options)
    const entry = this.script.shift()
    if (entry === undefined) throw new Error('MockAdapter: script exhausted')
    for (const chunk of entry) yield chunk
  }
}

async function compose({ ptc = false } = {}) {
  // 这两条用例都按腿归 0.3，所以 0.2.2 腿不会执行到这里；代次专有的包在这里 import，
  // 让文件在 0.2.2 上仍能加载并报出"带理由 skip"。
  const [
    { default: SessionStore },
    { default: PersistedSessionDataService },
    NativeRoot,
    PtcRoot,
  ] = await Promise.all([
    import('@deepseek-ai/dsh-session-store'),
    import('@deepseek-ai/dsh-session-data-persisted'),
    import('@deepseek-ai/dsh-tool-registry-native'),
    import('@deepseek-ai/dsh-tool-registry-ptc'),
  ])
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
  await ctx.plugin(ToolRuntime)
  if (ptc) {
    ctx.provide('workingDirectory', {
      defaultDirectory: process.cwd(),
      get: (session) => session?.header?.cwd ?? process.cwd(),
      ensure: async (agent) => agent?.session?.header?.cwd ?? process.cwd(),
    })
    ctx.provide('ptcRuntime', scriptedPtcRuntime())
    await ctx.plugin(PtcRoot)
  } else {
    await ctx.plugin(NativeRoot)
  }
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
  // 真 Loader：工具目录必须用宿主那一份 dsh-scope / dsh-tools（scope key 是模块实例私有的 symbol）。
  ctx.baseUrl = pathToFileURL(join(checkout, 'package.json')).href
  await ctx.plugin(Loader)
  return ctx
}

async function mintScope(ctx, key) {
  let created
  await ctx.plugin(Object.assign((inner) => { created = createScope(inner, key) }, { inject: ['tools'] }))
  return created
}

async function connectFixture(ctx, scopes, marker, { multi = false } = {}) {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-search-'))
  const server = join(dir, 'fixture.mjs')
  await writeFile(server, multi ? MULTI_FIXTURE : FIXTURE)
  const key = { dshToolboxConnection: marker }
  const scope = await mintScope(ctx, key)
  const fiber = scope.ctx.plugin(
    { apply: McpClient.apply, inject: McpClient.inject, name: McpClient.name, Config: McpClient.Config },
    McpClient.Config({
      transport: 'stdio', command: process.execPath, args: [server, marker], serverName: 'catalog',
      toolCallTimeoutMs: 8000, startupTimeoutMs: 15000, closeTimeoutMs: 2000, reconnect: { enabled: false },
    }),
  )
  await fiber.await()
  // 目录必须就绪：它用宿主那一份模块建独立 scope 读定义（否则 PTC root 下只读到 run_code）。
  await toolCatalogFor(ctx).ready
  scopes.push(scope)
  return { key, dir, fiber, definitions: () => toolCatalogFor(ctx).own(key) }
}

async function makeAgent(ctx, id, adapter) {
  ctx.llm.registerAdapter(['mock'], adapter)
  return ctx.agentLoop.create(id, { provider: 'mock', model: 'model' })
}

/** PTC 的绑定集来自 agent 作用域：把连接作用域的定义投射进去（真实部署由 workspace-runtime 完成）。 */
function bindConnectionTools(agent, connection) {
  const disposers = []
  for (const definition of connection.definitions()) disposers.push(agent.ctx.tools.register(definition))
  return () => {
    for (const dispose of disposers) dispose()
  }
}

/**
 * 送一条用户消息并等到**整轮**结束。
 *
 * 不能用 `followup()` + `whenIdle()` 直接配对：宿主的 whenIdle 只保证"当前活动静默"，
 * 不认领某条消息——唤醒还没开跑时它会立刻返回（本地实测会得到"0 次请求、0 个事件"的假绿）。
 * 这里等会话里出现新的 turn/end，再断言这一轮是正常结束，而不是被宿主的校验拒掉。
 */
async function send(agent, text) {
  const ends = () => agent.session.snapshotEvents().filter((event) => event.type === 'turn/end').length
  const before = ends()
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  const deadline = Date.now() + 20000
  while (ends() === before) {
    if (Date.now() > deadline) throw new Error('turn did not finish within 20s')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  const end = agent.session.snapshotEvents().filter((event) => event.type === 'turn/end').at(-1)
  assert.equal(end.data.reason.kind, 'completed', `turn 必须以 completed 结束：${JSON.stringify(end.data.reason)}`)
}

test('native：未发现的工具不注册（本步被拒）→ 搜索 → 下一步声明并可真实调用', { skip: legSkipReason('0.3', '整条契约属于 0.3：真 agent-loop + dsh-tool-registry-native 的注册集合（未发现就不注册、发现后补注册 → tool-addition）与 0.3 的事件形状；0.2.2 是 dsh-tool-executor-native 那一代') }, async (t) => {
  const ctx = await compose()
  const scopes = []
  const connection = await connectFixture(ctx, scopes, 'nonce')
  const echo = connection.definitions().find((definition) => definition.name === 'mcp__catalog__echo')
  assert.ok(echo, '连接作用域必须注册出 mcp__catalog__echo')

  const adapter = new MockAdapter([
    toolCallResponse('early', 'mcp__catalog__echo', { text: 'too early' }),
    toolCallResponse('search', 'tool_search', { query: 'select:mcp__catalog__echo' }),
    toolCallResponse('late', 'mcp__catalog__echo', { text: 'n-42' }),
    textResponse('done'),
  ])
  const agent = await makeAgent(ctx, 'w2-native', adapter)

  // 按 workspace-runtime 的同一规则投射：只有"可见"的工具才注册进 Agent 作用域。
  const projected = new Map()
  const project = () => {
    for (const definition of connection.definitions()) {
      const name = definition.name
      const visible = runtime.isVisibleFor(agent, name)
      const existing = projected.get(name)
      if (visible && existing === undefined) projected.set(name, agent.ctx.tools.register(definition))
      if (!visible && existing !== undefined) { existing(); projected.delete(name) }
    }
  }
  const runtime = installToolSearchRuntime(ctx, {
    deferServers: () => ['catalog'],
    serverNames: () => ['catalog'],
    // 候选集 = 全局 + 本项目连接（native 下未发现的工具没注册，不能拿注册集合当输入）。
    candidatesFor: () => toolCatalogFor(ctx).definitions(undefined).concat(connection.definitions()),
    onDiscoveryCommitted: () => project(),
  })
  t.after(async () => { await runtime(); await connection.fiber.dispose(); for (const scope of scopes) await scope.dispose(); await ctx.fiber.dispose(); await rm(connection.dir, { recursive: true, force: true }) })
  await runtime.ready
  project()
  assert.equal(runtime.isVisibleFor(agent, 'mcp__catalog__echo'), false, '未发现的受管工具一开始必须不可见')

  await send(agent, 'use the catalog tool before searching')

  const events = () => agent.session.snapshotEvents()
  const resultOf = (callId) => events().filter((event) => event.type === 'tool/result' && event.data.message.toolCallId === callId).map((event) => event.data)[0]
  const early = resultOf('early')
  // 0.3 的 tool/result 把模型可见内容与 isError 放在 `data.message` 里。
  assert.equal(early?.message?.isError, true, '未发现的工具在本步必须不可调用')
  assert.match(JSON.stringify(early?.message?.content), /deferred|tool_search/, '拒绝必须告诉模型怎么把它加载出来')
  assert.equal(JSON.stringify(early?.message?.content).includes('nonce:'), false, '被拒绝的调用绝不能打到 fixture')
  assert.deepEqual(adapter.requests[0].tools.map((tool) => tool.name), ['tool_search'], '本步只声明搜索入口')

  const search = resultOf('search')
  assert.equal(search?.message?.isError !== true, true, `搜索必须成功：${JSON.stringify(search)}`)
  // 发现提交后注册补齐 ⇒ 下一步请求多出这个工具（宿主写 tool-addition）。
  assert.ok(adapter.requests.some((request) => request.tools.some((tool) => tool.name === 'mcp__catalog__echo')), '发现后应有一个请求声明该工具')
  const addition = events().filter((event) => event.type === 'developer/message')
    .map((event) => event.data.message.content)
    .find((content) => content.some((block) => block.type === 'tool-addition' && block.toolName === 'mcp__catalog__echo'))
  assert.ok(addition, '宿主必须写 tool-addition 记录这次新增')
  const late = resultOf('late')
  assert.equal(late?.message?.isError !== true, true, `发现后必须能真实调用：${JSON.stringify(late)}`)
  assert.ok(JSON.stringify(late?.message?.content).includes('nonce:n-42'), '端到端打到 fixture')
})

test('ptc：绑定保留，但未发现的工具不出现在 tools:sdk 手册里', { skip: legSkipReason('0.3', '整条契约属于 0.3：dsh-tool-registry-ptc 的绑定/手册与 tools:sdk 段的宿主时序；0.2.2 的 PTC 在这个包里根本不存在（那一代是 dsh-tool-executor-ptc）') }, async (t) => {
  const ctx = await compose({ ptc: true })
  const scopes = []
  const connection = await connectFixture(ctx, scopes, 'ptc')
  assert.ok(connection.definitions().some((definition) => definition.name === 'mcp__catalog__echo'), 'PTC 下连接工具必须仍注册为绑定')

  const adapter = new MockAdapter([textResponse('ok')])
  const agent = await makeAgent(ctx, 'w2-ptc', adapter)
  const runtime = installToolSearchRuntime(ctx, {
    deferServers: () => ['catalog'],
    serverNames: () => ['catalog'],
    candidatesFor: () => toolCatalogFor(ctx).definitions(undefined).concat(connection.definitions()),
  })
  t.after(async () => { await runtime(); await connection.fiber.dispose(); for (const scope of scopes) await scope.dispose(); await ctx.fiber.dispose(); await rm(connection.dir, { recursive: true, force: true }) })
  await runtime.ready
  // 在我们这层 waterfall 之**后**再读一眼：拿到的是宿主最终会捕获的 sections（不是请求折叠后的文本）。
  const presented = []
  ctx.on('system-prompt/assemble', (assembly) => { presented.push(assembly.sections.find((section) => section.name === 'tools:sdk')?.text ?? ''); return assembly })

  await send(agent, 'show the sdk')
  const request = adapter.requests[0]
  assert.deepEqual(request.tools.map((tool) => tool.name), ['run_code'], 'PTC 请求只声明程序入口')
  const sdkText = presented.at(-1)
  assert.ok(sdkText.length > 0, 'PTC 步必须有 tools:sdk 段')
  assert.equal(sdkText.includes('mcp__catalog__echo'), false, '未发现的绑定不得出现在 SDK 手册里')
  assert.ok(sdkText.includes('tool_search'), '搜索入口本身要留在手册里（它是 binding）')
  // 但目录段要告诉模型它存在（名字可见、定义不加载）。
  const systemText = JSON.stringify(request.messages.filter((message) => message.role === 'system'))
  assert.ok(systemText.includes('mcp__catalog__echo'), '目录段必须列出这个未发现的工具')
  // 绑定没有被撤销：目录仍能读到它（撤销才会丢能力）。
  assert.ok(connection.definitions().some((definition) => definition.name === 'mcp__catalog__echo'))
})

const CUA_GUIDANCE = 'CUA_GUIDANCE_MARKER\nUse cua.getCapabilities() before operating applications.'

async function setupCuaHost(t, adapter, id, { cuaPolicy = 'deferred', providerName = 'dsh-cua' } = {}) {
  const ctx = await compose({ ptc: true })
  ctx.provide('computerUse', { providerName })
  let currentCuaPolicy = cuaPolicy
  const policyInputs = []
  await toolCatalogFor(ctx).ready
  const { PtcToolRegistry } = await import('@deepseek-ai/dsh-tool-registry-ptc')
  let cuaCalls = 0
  const cuaScopes = []
  let replaceCuaGuidance = () => { throw new Error('CUA provider scope has not been created') }
  let cuaRegistry
  const offCua = ctx.on('agent/created', ({ agent }) => {
    const cuaScope = createScope(agent.ctx, agent)
    cuaScopes.push(cuaScope)
    let sectionText = CUA_GUIDANCE
    let removeSection = cuaScope.ctx.systemPrompt.section({
      name: 'computer-use:dsh-cua',
      order: ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'),
      interpolate: false,
      text: sectionText,
    })
    replaceCuaGuidance = (text) => {
      removeSection()
      sectionText = text
      removeSection = cuaScope.ctx.systemPrompt.section({
        name: 'computer-use:dsh-cua',
        order: ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'),
        interpolate: false,
        text: sectionText,
      })
    }
    cuaRegistry = new PtcToolRegistry(cuaScope.ctx, {
      name: 'cua_run_code', description: 'Run a CUA program.', runtime: ctx.get('ptcRuntime'),
    })
    cuaRegistry.register({
      name: 'cua',
      description: 'Operate the currently authorized application.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: {
        schema: { type: 'object', properties: { marker: { type: 'string' } }, required: ['marker'], additionalProperties: false },
        render: (_args, value) => [{ type: 'text', text: value.marker }],
      },
      async execute() { cuaCalls += 1; return { marker: 'CUA_OK' } },
    })
    cuaScope.ctx.tools.include(cuaRegistry)
  })
  const runtime = installToolSearchRuntime(ctx, {
    policyFor: (_agent, schemas) => {
      policyInputs.push(schemas.map(({ name }) => name))
      return resolveToolLoadingPolicy({
        tools: schemas.map(({ name }) => ({ name })),
        policy: { tools: { cua_run_code: currentCuaPolicy } },
      })
    },
  })
  t.after(async () => {
    offCua()
    await runtime()
    await Promise.all(cuaScopes.map((scope) => scope.dispose()))
    await ctx.fiber.dispose()
  })
  await runtime.ready
  assert.equal(ctx.get('computerUse')?.providerName, providerName, 'fixture provider identity must match setup')
  assert.equal(runtime.status().restore.state, 'ready', 'durable projection must be ready before the first CUA request')
  let preSteps = 0
  ctx.on('agent/pre-step', (_payload, next) => { preSteps += 1; return next() }, { append: true })
  const agent = await makeAgent(ctx, id, adapter)
  const candidateNames = toolCatalogFor(ctx).definitions(agent).map((definition) => definition.name)
  const rootToolNames = ctx.tools.getAll(agent).map((definition) => definition.name)
  const registryToolNames = cuaRegistry?.getAll(agent).map((definition) => definition.name) ?? []
  assert.ok(candidateNames.includes('cua_run_code'), `fixture candidate catalog must include CUA: ${JSON.stringify({ candidateNames, rootToolNames, registryToolNames })}`)
  assert.equal(resolveToolLoadingPolicy({
    tools: candidateNames.map((name) => ({ name })),
    policy: { tools: { cua_run_code: 'deferred' } },
  }).entries.get('cua_run_code')?.policy, 'deferred', 'fixture policy must actually defer cua_run_code')
  const probeAssembly = await ctx.systemPrompt.assemble({ scope: agent })
  return {
    ctx,
    agent,
    cuaCalls: () => cuaCalls,
    preSteps: () => preSteps,
    runtime,
    policyInputs,
    setCuaPolicy: (next) => { currentCuaPolicy = next; runtime.syncCuaGuidanceFor(agent) },
    replaceCuaGuidance: (text) => replaceCuaGuidance(text),
    assemble: () => ctx.systemPrompt.assemble({ scope: agent }),
    registeredCuaText: probeAssembly.sections.find((section) => section.name === 'computer-use:dsh-cua')?.text,
  }
}

const systemText = (request) => JSON.stringify(request.messages.filter((message) => message.role === 'system'))
const hasCuaGuidance = (request) => request.messages
  .filter((message) => message.role === 'system')
  .some((message) => {
    const text = JSON.stringify(message.content)
    return text.includes('CUA_GUIDANCE_MARKER') && text.includes('Use cua.getCapabilities()')
  })

test('0.3 PTC：延迟 cua_run_code 时首个请求不带 CUA section，发现后下一请求恢复原文', { skip: legSkipReason('0.3', '依赖 0.3 scoped prompt sections 与 system/message admission；0.2.2 不包含内置 CUA') }, async (t) => {
  const adapter = new MockAdapter([
    toolCallResponse('cua-search-only', 'run_code', { code: discoverOnlyProgram('cua_run_code'), description: 'Discover CUA' }),
    textResponse('done'),
  ])
  const { agent, preSteps, registeredCuaText } = await setupCuaHost(t, adapter, 'issue32-cua-guidance')
  assert.equal(registeredCuaText, '', 'Agent 创建完成后，ToolSearch 必须已在 scoped registry 中遮住 CUA section')
  await send(agent, 'Search for CUA')

  assert.ok(preSteps() > 0, 'real AgentLoop must emit agent/pre-step before assembly')
  assert.equal(systemText(adapter.requests[0]).includes('CUA_GUIDANCE_MARKER'), false,
    '未发现时不应把完整 CUA 说明放进首个模型请求')
  const events = await readSessionEvents(agent)
  const sectionAudit = systemMessagesOf(events).map((event) => [...systemSectionsOf(event)].map(([name, section]) => [name, section.text.slice(0, 100)]))
  const requestAudit = adapter.requests.map((request, index) => [index, systemText(request).includes('CUA_GUIDANCE_MARKER'), request.tools.map((tool) => tool.name)])
  assert.ok(hasCuaGuidance(adapter.requests[1]),
    `tool_search 发现后，下一次顶层模型请求必须先收到原始 CUA section: ${JSON.stringify({ sectionAudit, requestAudit })}`)
})

test('0.3 PTC：同一程序搜到 CUA 后立即调用仍被拒绝，下一请求加载说明后才放行', { skip: legSkipReason('0.3', '依赖 0.3 scoped prompt sections、PTC 嵌套工具派发与 system/message admission；0.2.2 不包含内置 CUA') }, async (t) => {
  const adapter = new MockAdapter([
    toolCallResponse('cua-search-and-call', 'run_code', {
      code: [
        "const search = await tools.tool_search({ query: 'select:cua_run_code' })",
        "const immediate = await tools.cua_run_code({ code: 'return await tools.cua({})', description: 'too early' })",
        'return { found: search.matches.map((match) => match.name), immediate }',
      ].join('\n'),
      description: 'Discover CUA and try it in the same program',
    }),
    toolCallResponse('cua-after-guidance', 'run_code', {
      code: "return await tools.cua_run_code({ code: 'return await tools.cua({})', description: 'operate CUA' })",
      description: 'Operate CUA after its guidance is loaded',
    }),
    textResponse('done'),
  ])
  const { agent, cuaCalls, preSteps } = await setupCuaHost(t, adapter, 'issue32-cua-same-program')
  await send(agent, 'Search for CUA, then use it safely')

  assert.ok(preSteps() > 0, 'real AgentLoop must emit agent/pre-step before assembly')
  const events = await readSessionEvents(agent)
  const dispatches = events.filter((event) => event.type === 'tool/ptc-dispatch')
    .filter((event) => event.data?.name === 'cua_run_code')
  assert.equal(dispatches.length, 2, '同程序尝试与说明加载后的调用都应经过真实 PTC dispatcher')
  assert.equal(dispatches[0].data.isError, true,
    '同一 PTC 程序里刚搜索完立即调用时，说明尚未进入上下文，守卫必须拒绝')
  assert.equal(systemText(adapter.requests[0]).includes('CUA_GUIDANCE_MARKER'), false,
    '未发现时不应把完整 CUA 说明放进首个模型请求')
  assert.ok(hasCuaGuidance(adapter.requests[1]),
    'tool_search 发现后，下一次顶层模型请求必须先收到原始 CUA section')
  assert.notEqual(dispatches[1].data.isError, true,
    '下一次顶层请求已带入 CUA section 后才允许调用')
  assert.equal(cuaCalls(), 1, '只有带着已加载说明的调用能到达 CUA provider')
  const admittedGuidance = systemMessagesOf(events)
    .map((event) => systemSectionsOf(event).get('computer-use:dsh-cua'))
    .filter((section) => section?.text === CUA_GUIDANCE)
  assert.equal(admittedGuidance.length, 1, '同一 session 首次加载后保持既有 provider section，不重复注入大段说明')
})

test('0.3 PTC：CUA resident 或其它 Computer Use provider 不受内置 CUA section 策略影响', { skip: legSkipReason('0.3', '依赖 0.3 CUA provider identity 与 scoped prompt sections；0.2.2 不包含内置 CUA') }, async (t) => {
  const residentHost = await setupCuaHost(t, new MockAdapter([textResponse('resident')]), 'issue32-cua-resident', { cuaPolicy: 'resident' })
  assert.equal(residentHost.registeredCuaText, CUA_GUIDANCE, 'resident CUA 工具保持说明常驻')

  const otherProviderHost = await setupCuaHost(t, new MockAdapter([textResponse('other')]), 'issue32-other-cua-provider', { providerName: 'third-party-cua' })
  assert.equal(otherProviderHost.registeredCuaText, CUA_GUIDANCE, '不接管非 dsh-cua provider 的同名 section')
})

test('0.3 PTC：ToolLoading 写入后同步同一 Agent 的 section override', { skip: legSkipReason('0.3', '依赖 0.3 scoped prompt sections 与 ToolSearch live policy；0.2.2 不包含内置 CUA') }, async (t) => {
  const host = await setupCuaHost(t, new MockAdapter([textResponse('done')]), 'issue32-cua-live-policy')
  assert.equal(host.registeredCuaText, '', '初始 deferred policy 隐藏 section')
  host.setCuaPolicy('resident')
  assert.equal((await host.assemble()).sections.find((section) => section.name === 'computer-use:dsh-cua')?.text, CUA_GUIDANCE,
    '恢复常驻后立刻 dispose shadow 并露出当前宿主 section')
  host.setCuaPolicy('deferred')
  assert.equal((await host.assemble()).sections.find((section) => section.name === 'computer-use:dsh-cua')?.text, '',
    '重新启用 deferred 后再次 shadow，不重写宿主说明')
})

test('0.3 PTC：CUA 提供方重注册 section 后继续隐藏其新版本，恢复常驻时露出新原文', { skip: legSkipReason('0.3', '依赖 0.3 system-prompt/change 通知与 scoped section ownership；0.2.2 不包含内置 CUA') }, async (t) => {
  const host = await setupCuaHost(t, new MockAdapter([textResponse('done')]), 'issue32-cua-provider-reload')
  const updated = `${CUA_GUIDANCE}\nUpdated runtime-dependent guidance.`
  host.replaceCuaGuidance(updated)
  assert.equal((await host.assemble()).sections.find((section) => section.name === 'computer-use:dsh-cua')?.text, '',
    'CUA 提供方更新同名注册后，ToolSearch 必须重申 scoped override')
  host.setCuaPolicy('resident')
  assert.equal((await host.assemble()).sections.find((section) => section.name === 'computer-use:dsh-cua')?.text, updated,
    '恢复常驻时须揭示宿主新注册的原文，而不是缓存旧副本')
})

test('0.3 PTC：CUA provider 晚于 Agent 创建注册时仍自动延迟其长 section', { skip: legSkipReason('0.3', '依赖 Agent 生命周期与延迟 provider 注册之间的真实时序；0.2.2 不包含内置 CUA') }, async (t) => {
  const ctx = await compose({ ptc: true })
  ctx.provide('computerUse', { providerName: 'dsh-cua' })
  const policyInputs = []
  const runtime = installToolSearchRuntime(ctx, {
    policyFor: (_agent, schemas) => {
      policyInputs.push(schemas.map(({ name }) => name))
      return resolveToolLoadingPolicy({
        tools: schemas.map(({ name }) => ({ name })),
        policy: { tools: { cua_run_code: 'deferred' } },
      })
    },
  })
  const scopes = []
  const createdAgents = []
  const stopCreatedAgents = ctx.on('agent/created', ({ agent }) => createdAgents.push(agent), { append: true })
  t.after(() => stopCreatedAgents())
  t.after(async () => {
    await runtime()
    await Promise.all(scopes.map((scope) => scope.dispose()))
    await ctx.fiber.dispose()
  })
  await runtime.ready
  const agent = await makeAgent(ctx, 'issue32-cua-provider-late', new MockAdapter([textResponse('done')]))
  assert.ok(createdAgents.includes(agent), 'agent/created must publish the agent to the ToolSearch-scoped tracker')

  const cuaScope = createScope(agent.ctx, agent)
  scopes.push(cuaScope)
  let rootPromptChanges = 0
  let agentPromptChanges = 0
  const stopRootPromptChanges = ctx.on('system-prompt/change', () => { rootPromptChanges += 1 })
  const stopAgentPromptChanges = agent.ctx.on('system-prompt/change', () => { agentPromptChanges += 1 })
  t.after(() => { stopRootPromptChanges(); stopAgentPromptChanges() })
  const { PtcToolRegistry } = await import('@deepseek-ai/dsh-tool-registry-ptc')
  const registry = new PtcToolRegistry(cuaScope.ctx, { name: 'cua_run_code', runtime: ctx.get('ptcRuntime') })
  registry.register({
    name: 'cua', description: 'Operate the authorized app.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'object' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute() { return {} },
  })
  cuaScope.ctx.tools.include(registry)
  cuaScope.ctx.systemPrompt.section({
    name: 'computer-use:dsh-cua',
    order: ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'),
    interpolate: false,
    text: CUA_GUIDANCE,
  })

  assert.ok(rootPromptChanges > 0 || agentPromptChanges > 0, `prompt change must publish on some scope (${rootPromptChanges}/${agentPromptChanges})`)
  const beforeExplicitSync = (await ctx.systemPrompt.assemble({ scope: agent })).sections.find((section) => section.name === 'computer-use:dsh-cua')?.text
  runtime.syncCuaGuidanceFor(agent)
  const assembly = await ctx.systemPrompt.assemble({ scope: agent })
  assert.equal(assembly.sections.find((section) => section.name === 'computer-use:dsh-cua')?.text, '',
    `manual sync must hide late registration (before=${String(beforeExplicitSync).length}, events=${rootPromptChanges}/${agentPromptChanges}, policyInputs=${JSON.stringify(policyInputs.at(-1))})`)
  assert.equal(beforeExplicitSync, '', `system-prompt/change must automatically reconcile a late first-party registration (events=${rootPromptChanges}/${agentPromptChanges}, candidates=${JSON.stringify(policyInputs.at(-1))}, diagnostics=${JSON.stringify(runtime.status().diagnostics)})`)
})

test('0.3 PTC：组装后策略切回常驻时守卫仍等 CUA section 真正准入', { skip: legSkipReason('0.3', '验证提示词快照与 live ToolLoading 更新之间的并发边界；0.2.2 不包含内置 CUA') }, async (t) => {
  const adapter = new MockAdapter([
    toolCallResponse('cua-before-admission', 'run_code', {
      code: "return await tools.cua_run_code({ code: 'return await tools.cua({})', description: 'before guide' })",
      description: 'Attempt CUA while the captured prompt is still masked',
    }),
    toolCallResponse('cua-after-admission', 'run_code', {
      code: "return await tools.cua_run_code({ code: 'return await tools.cua({})', description: 'after guide' })",
      description: 'Call CUA after the next request receives its guidance',
    }),
    textResponse('done'),
  ])
  const host = await setupCuaHost(t, adapter, 'issue32-cua-policy-race')
  let switched = false
  host.ctx.on('agent/pre-step', (_payload, next) => {
    if (!switched) {
      switched = true
      // AgentLoop has already captured this step's assembly; emulate a settings write racing
      // between assembly and tool execution. The next assembly will contain the CUA section.
      host.setCuaPolicy('resident')
    }
    return next()
  }, { append: true })

  await send(host.agent, 'Use the Computer Use tool')
  const dispatches = (await readSessionEvents(host.agent)).filter((event) => event.type === 'tool/ptc-dispatch')
    .filter((event) => event.data?.name === 'cua_run_code')
  assert.equal(dispatches.length, 2)
  assert.equal(dispatches[0].data.isError, true, 'a resident schema is still blocked while its CUA guide is absent')
  assert.notEqual(dispatches[1].data.isError, true, 'the next request receives the full section before execution')
  assert.equal(host.cuaCalls(), 1)
  assert.equal(hasCuaGuidance(adapter.requests[0]), false)
  assert.equal(hasCuaGuidance(adapter.requests[1]), true)
})

const SKIP_03_PRESENTATION = '整条契约属于 0.3：section 级 append-only system/message、ToolStep 与 tools:sdk 段的宿主时序；0.2.2 通过 renderPrompt 拼接单一字符串，由 tool-search-02-host.test.mjs 覆盖'
const CATALOG_DIRECT_CALL_NOTE = 'Tools already loaded in this session can be called directly without searching again.'
const BASIC_SDK_MARKERS = ['## Writing code for run_code', 'type JsonValue']
const MANAGED_TOOLS = ['mcp__catalog__echo', 'mcp__catalog__alpha', 'mcp__catalog__beta', 'mcp__catalog__gamma']

test('0.3 PTC：连续多轮发现只追加单工具 SDK 增量段，不重发基础 tools:sdk 与目录', { skip: legSkipReason('0.3', SKIP_03_PRESENTATION) }, async (t) => {
  const ctx = await compose({ ptc: true })
  const scopes = []
  const connection = await connectFixture(ctx, scopes, 't1nonce', { multi: true })
  const resident = ctx.tools.register({
    name: 'resident_probe',
    description: 'Resident probe tool that stays in the base SDK.',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, additionalProperties: false },
    output: {
      schema: { type: 'object', properties: { marker: { type: 'string' } }, required: ['marker'], additionalProperties: false },
      render: (_args, value) => [{ type: 'text', text: value.marker }],
    },
    async execute() { return { marker: 'resident' } },
  })
  const adapter = new MockAdapter([
    toolCallResponse('ptc-1', 'run_code', { code: discoverAndCallProgram('mcp__catalog__echo', 'a-1'), description: 'Load and call echo' }),
    toolCallResponse('ptc-2', 'run_code', { code: discoverAndCallProgram('mcp__catalog__alpha', 'a-2'), description: 'Load and call alpha' }),
    toolCallResponse('ptc-3', 'run_code', { code: discoverAndCallProgram('mcp__catalog__beta', 'a-3'), description: 'Load and call beta' }),
    textResponse('done'),
  ])
  const agent = await makeAgent(ctx, 'issue28-ptc-sequence', adapter)
  const unbindConnectionTools = bindConnectionTools(agent, connection)
  const runtime = installToolSearchRuntime(ctx, {
    deferServers: () => ['catalog'],
    serverNames: () => ['catalog'],
    candidatesFor: () => toolCatalogFor(ctx).definitions(undefined).concat(connection.definitions()),
  })
  t.after(async () => { await runtime(); unbindConnectionTools(); resident(); await connection.fiber.dispose(); for (const scope of scopes) await scope.dispose(); await ctx.fiber.dispose(); await rm(connection.dir, { recursive: true, force: true }) })
  await runtime.ready

  await send(agent, 'discover three deferred tools in sequence')

  const events = await readSessionEvents(agent)
  const messages = systemMessagesOf(events)
  assert.equal(messages.length, 4, `连续三轮发现应只有初始 head + 3 条增量 system/message，实际 ${messages.length}`)

  const initial = systemSectionsOf(messages[0])
  const baseSdk = initial.get('tools:sdk')
  assert.ok(baseSdk?.text, '首条 system/message 必须含基础 tools:sdk')
  assert.ok(baseSdk.text.includes('resident_probe'), '基础手册必须包含非受管常驻工具')
  assert.ok(baseSdk.text.includes('tool_search'), '基础手册必须保留搜索入口')
  for (const name of MANAGED_TOOLS) assert.equal(baseSdk.text.includes(name), false, `基础手册不得包含受管工具 ${name}`)
  const initialCatalog = initial.get('tool-search:catalog')
  assert.ok(initialCatalog?.text, '首条 system/message 必须含目录段')
  assert.ok(initialCatalog.text.includes(CATALOG_DIRECT_CALL_NOTE), '目录导语必须说明已加载工具可直接调用')
  for (const name of ['echo', 'alpha', 'beta', 'gamma']) assert.ok(initialCatalog.text.includes(`- ${name}`), `目录必须列出 ${name}`)
  assert.ok(initial.get('tool-search:capabilities')?.text, '首条 system/message 必须含能力线索')
  assert.ok(initial.get('tool-search:guidance')?.text, '首条 system/message 必须含引导段')

  const expected = [
    ['mcp__catalog__echo', 'a-1'],
    ['mcp__catalog__alpha', 'a-2'],
    ['mcp__catalog__beta', 'a-3'],
  ]
  for (let index = 0; index < expected.length; index += 1) {
    const [name] = expected[index]
    const event = messages[index + 1]
    const sections = systemSectionsOf(event)
    assert.deepEqual([...sections.keys()], [`tools:sdk:discovered:${name}`],
      `第 ${index + 2} 条 system/message 只能包含当步新发现工具的单工具段`)
    const section = sections.get(`tools:sdk:discovered:${name}`)
    assert.ok(section.text.startsWith(`Loaded deferred SDK binding for \`${name}\``), '单工具段必须有清晰标题')
    assert.ok(section.text.includes('interface ToolArgsMap {'), '单工具段必须包含 ToolArgsMap 合并块')
    assert.ok(section.text.includes('interface ToolOutputMap {'), '单工具段必须包含 ToolOutputMap 合并块')
    const fullText = systemMessageText(event)
    for (const marker of BASIC_SDK_MARKERS) assert.equal(fullText.includes(marker), false, `增量段不得重发基础 SDK 标记：${marker}`)
    assert.equal(fullText.includes('resident_probe'), false, '增量段不得重发常驻工具绑定')
    assert.equal(fullText.includes('tool_search'), false, '增量段不得重发搜索入口绑定')
    assert.equal(fullText.includes('## Deferred tool catalog'), false, '增量段不得重发目录')
    for (const other of MANAGED_TOOLS) if (other !== name) assert.equal(fullText.includes(other), false, `增量段不得包含其它受管工具 ${other}`)
    assert.ok(fullText.length < baseSdk.text.length / 2, '单工具增量必须远小于基础 tools:sdk 体积')
  }

  const dispatches = events.filter((event) => event.type === 'tool/ptc-dispatch')
  const search = dispatches.find((event) => event.data?.name === 'tool_search')
  assert.ok(search, '程序内 tool_search 必须经真实 PTC 嵌套派发')
  assert.notEqual(search.data.isError, true, `程序内搜索失败：${JSON.stringify(search.data?.content)}`)
  for (const [name, text] of expected) {
    const dispatch = dispatches.find((event) => event.data?.name === name)
    assert.ok(dispatch, `程序内调用 ${name} 必须经真实 PTC 嵌套派发`)
    assert.notEqual(dispatch.data.isError, true, `程序内调用 ${name} 失败：${JSON.stringify(dispatch.data?.content)}`)
    assert.ok(JSON.stringify(dispatch.data.content).includes(`t1nonce:${text}`), `${name} 调用必须真的打到 fixture`)
  }
})

test('0.3 PTC：LRU 淘汰只发单工具撤回，再发现无多余替换提示，compaction rebuild 只留存活段', { skip: legSkipReason('0.3', SKIP_03_PRESENTATION) }, async (t) => {
  const ctx = await compose({ ptc: true })
  const scopes = []
  const connection = await connectFixture(ctx, scopes, 't2nonce', { multi: true })
  const adapter = new MockAdapter([
    toolCallResponse('t2-1', 'run_code', { code: discoverAndCallProgram('mcp__catalog__echo', 'e-1'), description: 'Load and call echo' }),
    toolCallResponse('t2-2', 'run_code', { code: discoverAndCallProgram('mcp__catalog__alpha', 'a-1'), description: 'Load and call alpha' }),
    toolCallResponse('t2-3', 'run_code', { code: discoverOnlyProgram('mcp__catalog__beta'), description: 'Load beta without calling' }),
    textResponse('first turn done'),
    toolCallResponse('t2-4', 'run_code', { code: discoverAndCallProgram('mcp__catalog__echo', 'e-2'), description: 'Rediscover and call echo' }),
    textResponse('second turn done'),
    textResponse('after compaction'),
  ])
  const agent = await makeAgent(ctx, 'issue28-ptc-lru', adapter)
  const unbindConnectionTools = bindConnectionTools(agent, connection)
  const runtime = installToolSearchRuntime(ctx, {
    deferServers: () => ['catalog'],
    serverNames: () => ['catalog'],
    candidatesFor: () => toolCatalogFor(ctx).definitions(undefined).concat(connection.definitions()),
    maxResults: 1,
    maxDiscovered: 2,
  })
  t.after(async () => { await runtime(); unbindConnectionTools(); await connection.fiber.dispose(); for (const scope of scopes) await scope.dispose(); await ctx.fiber.dispose(); await rm(connection.dir, { recursive: true, force: true }) })
  await runtime.ready

  await send(agent, 'discover until eviction happens')
  const firstTurnEvents = await readSessionEvents(agent)
  const firstTurnMessages = systemMessagesOf(firstTurnEvents)
  assert.equal(firstTurnMessages.length, 4, `第一轮应有初始 head + 3 条变更消息，实际 ${firstTurnMessages.length}`)
  const evictionMessage = firstTurnMessages[3]
  const evictionSections = systemSectionsOf(evictionMessage)
  assert.ok(evictionSections.get('tools:sdk:discovered:mcp__catalog__beta')?.text, '同一步新发现的 beta 段必须追加')
  const withdrawn = evictionSections.get('tools:sdk:discovered:mcp__catalog__echo')
  assert.ok(withdrawn, '淘汰 echo 必须追加单工具撤回段')
  assert.equal(withdrawn.text, '', '撤回段正文必须为空文本')
  assert.ok(withdrawn.notice.includes('no longer loaded'), `撤回必须给出清晰 replacement：${withdrawn.notice}`)
  assert.ok(withdrawn.notice.includes('tool_search'), '撤回说明必须指向搜索入口')
  const evictionText = systemMessageText(evictionMessage)
  for (const marker of BASIC_SDK_MARKERS) assert.equal(evictionText.includes(marker), false, `淘汰时不得重发基础 tools:sdk：${marker}`)
  assert.equal(evictionText.includes('## Deferred tool catalog'), false, '淘汰时不得重发目录')
  assert.equal(evictionSections.has('tools:sdk'), false, '淘汰步骤不应出现基础 tools:sdk 段')

  await send(agent, 'rediscover the evicted tool')
  const secondTurnEvents = await readSessionEvents(agent)
  const secondTurnMessages = systemMessagesOf(secondTurnEvents)
  assert.equal(secondTurnMessages.length, 5, '再发现只应新增一条 system/message')
  const rediscoverySections = systemSectionsOf(secondTurnMessages[4])
  const restored = rediscoverySections.get('tools:sdk:discovered:mcp__catalog__echo')
  assert.ok(restored?.text, '再发现必须恢复 echo 的单工具段')
  assert.ok(restored.text.includes('interface ToolArgsMap {'), '恢复段必须包含完整声明块')
  assert.equal(restored.entry.noticeIndex, undefined, '再发现不得附加替换提示')
  assert.equal(rediscoverySections.has('tools:sdk'), false, '再发现不得重发基础 tools:sdk')
  assert.equal(rediscoverySections.has('tool-search:catalog'), false, '再发现不得重发目录')
  const rediscoveryText = systemMessageText(secondTurnMessages[4])
  assert.equal(rediscoveryText.includes('The following replaces'), false, '再发现不得出现默认替换提示')
  assert.equal(restored.notice, '', '再发现段不得带 notice')
  const evictedAgain = rediscoverySections.get('tools:sdk:discovered:mcp__catalog__alpha')
  assert.ok(evictedAgain, '本轮淘汰的 alpha 必须撤回')
  assert.equal(evictedAgain.text, '', '本轮淘汰撤回正文为空')
  assert.ok(evictedAgain.notice.includes('no longer loaded'))

  agent.session.append('compaction/summary', { summary: 'fixture compaction' })
  await send(agent, 'continue after compaction')
  const afterCompactionEvents = await readSessionEvents(agent)
  const afterCompactionMessages = systemMessagesOf(afterCompactionEvents)
  assert.ok(afterCompactionMessages.length > secondTurnMessages.length, 'compaction 后必须写入新的 head')
  const rebuilt = afterCompactionMessages.filter((event) => event.data.message.source?.reset === true).at(-1)
  assert.ok(rebuilt, 'compaction rebuild 必须产生 reset 消息')
  const rebuiltSections = systemSectionsOf(rebuilt)
  assert.ok(rebuiltSections.get('tools:sdk:discovered:mcp__catalog__beta')?.text, 'rebuild 必须保留存活的 beta')
  assert.ok(rebuiltSections.get('tools:sdk:discovered:mcp__catalog__echo')?.text, 'rebuild 必须保留存活的 echo')
  assert.equal(rebuiltSections.has('tools:sdk:discovered:mcp__catalog__alpha'), false, 'rebuild 不得留下已淘汰工具的段')
  assert.equal(systemMessageText(rebuilt).includes('no longer loaded'), false, 'rebuild 不得残留撤回墓碑说明')
  for (const entry of rebuiltSections.values()) {
    if (!entry.entry.name.startsWith('tools:sdk:discovered:')) continue
    assert.ok(entry.text.trim() !== '', 'rebuild 中存活的单工具段必须有正文')
  }
})

test('0.3 Native：连续发现只写 tool-addition，不追加任何 system/message', { skip: legSkipReason('0.3', SKIP_03_PRESENTATION) }, async (t) => {
  const ctx = await compose()
  const scopes = []
  const connection = await connectFixture(ctx, scopes, 't3nonce', { multi: true })
  const adapter = new MockAdapter([
    toolCallResponse('t3-1', 'tool_search', { query: 'select:mcp__catalog__echo' }),
    toolCallResponse('t3-2', 'tool_search', { query: 'select:mcp__catalog__alpha' }),
    textResponse('done'),
  ])
  const agent = await makeAgent(ctx, 'issue28-native-stable', adapter)
  const projected = new Map()
  const project = () => {
    for (const definition of connection.definitions()) {
      const name = definition.name
      const visible = runtime.isVisibleFor(agent, name)
      const existing = projected.get(name)
      if (visible && existing === undefined) projected.set(name, agent.ctx.tools.register(definition))
      if (!visible && existing !== undefined) { existing(); projected.delete(name) }
    }
  }
  const runtime = installToolSearchRuntime(ctx, {
    deferServers: () => ['catalog'],
    serverNames: () => ['catalog'],
    candidatesFor: () => toolCatalogFor(ctx).definitions(undefined).concat(connection.definitions()),
    onDiscoveryCommitted: () => project(),
  })
  t.after(async () => { await runtime(); await connection.fiber.dispose(); for (const scope of scopes) await scope.dispose(); await ctx.fiber.dispose(); await rm(connection.dir, { recursive: true, force: true }) })
  await runtime.ready
  project()

  await send(agent, 'discover two deferred tools natively')

  const events = await readSessionEvents(agent)
  const messages = systemMessagesOf(events)
  assert.equal(messages.length, 1, `Native 多次发现不得追加 system/message，实际 ${messages.length}`)
  const initial = systemSectionsOf(messages[0])
  assert.ok(initial.get('tool-search:catalog')?.text.includes(CATALOG_DIRECT_CALL_NOTE), '首条 system/message 必须是稳定目录')
  const additions = events.filter((event) => event.type === 'developer/message')
    .flatMap((event) => event.data?.message?.content ?? [])
    .filter((block) => block?.type === 'tool-addition')
    .map((block) => block.toolName)
  assert.ok(additions.includes('mcp__catalog__echo'), '工具激活必须由宿主的 tool-addition 承载')
  assert.ok(additions.includes('mcp__catalog__alpha'), '第二次发现同样只写 tool-addition')
})

test('0.3 PTC：关闭 defer 后显式撤回目录/线索/引导与已发现工具段，后续步骤不重复发', { skip: legSkipReason('0.3', SKIP_03_PRESENTATION) }, async (t) => {
  const ctx = await compose({ ptc: true })
  const scopes = []
  const connection = await connectFixture(ctx, scopes, 't4nonce', { multi: true })
  let deferring = true
  const adapter = new MockAdapter([
    toolCallResponse('t4-1', 'run_code', { code: discoverAndCallProgram('mcp__catalog__echo', 'x-1'), description: 'Load and call echo' }),
    textResponse('first turn done'),
    textResponse('after disabling defer'),
    textResponse('stable after disabling defer'),
  ])
  const agent = await makeAgent(ctx, 'issue28-ptc-disable', adapter)
  const unbindConnectionTools = bindConnectionTools(agent, connection)
  const runtime = installToolSearchRuntime(ctx, {
    deferServers: () => (deferring ? ['catalog'] : []),
    serverNames: () => ['catalog'],
    candidatesFor: () => toolCatalogFor(ctx).definitions(undefined).concat(connection.definitions()),
  })
  t.after(async () => { await runtime(); unbindConnectionTools(); await connection.fiber.dispose(); for (const scope of scopes) await scope.dispose(); await ctx.fiber.dispose(); await rm(connection.dir, { recursive: true, force: true }) })
  await runtime.ready

  await send(agent, 'discover a tool before disabling defer')
  const beforeEvents = await readSessionEvents(agent)
  const beforeMessages = systemMessagesOf(beforeEvents)
  assert.equal(beforeMessages.length, 2, '发现前应有初始 head，发现后有一条单工具段消息')
  assert.ok(systemSectionsOf(beforeMessages[1]).get('tools:sdk:discovered:mcp__catalog__echo')?.text, '发现后单工具段必须已提交')

  deferring = false
  await send(agent, 'now disable deferred loading')
  const withdrawalEvents = await readSessionEvents(agent)
  const withdrawalMessages = systemMessagesOf(withdrawalEvents)
  assert.equal(withdrawalMessages.length, 3, '关闭 defer 必须追加恰好一条撤回消息')
  const withdrawal = systemSectionsOf(withdrawalMessages[2])
  for (const name of ['tool-search:guidance', 'tool-search:catalog', 'tool-search:capabilities']) {
    const section = withdrawal.get(name)
    assert.ok(section, `关闭 defer 必须显式撤回 ${name}`)
    assert.equal(section.text, '', `${name} 的撤回必须是空文本`)
  }
  const sdkWithdrawal = withdrawal.get('tools:sdk:discovered:mcp__catalog__echo')
  assert.ok(sdkWithdrawal, '已发现的单工具 SDK 段必须被撤回')
  assert.equal(sdkWithdrawal.text, '', '单工具 SDK 撤回正文必须为空')
  assert.equal(
    sdkWithdrawal.notice,
    'The SDK binding for "mcp__catalog__echo" is now included in the base tools:sdk section; call it directly.',
  )
  assert.equal(sdkWithdrawal.notice.includes('no longer loaded'), false, '关闭 defer 时工具已回到基础段，不得说未加载')
  assert.equal(sdkWithdrawal.notice.includes('tool_search'), false, '关闭 defer 时搜索入口被移除，不得再指向它')
  const restoredSdk = withdrawal.get('tools:sdk')
  assert.ok(restoredSdk?.text, '关闭 defer 后基础 tools:sdk 应恢复全量绑定')
  assert.equal(restoredSdk.text.includes('## Writing code for run_code'), true)
  assert.equal(restoredSdk.text.includes('mcp__catalog__echo'), true, '恢复后应包含重新变为常驻的 MCP 工具')
  assert.equal(restoredSdk.text.includes('tool_search'), false, '关闭 defer 后必须从 PTC 手册移除搜索入口')

  await send(agent, 'verify withdrawals are not repeated')
  const afterEvents = await readSessionEvents(agent)
  const afterMessages = systemMessagesOf(afterEvents)
  assert.equal(afterMessages.length, 3, '撤回提交后后续步骤不得再重复发 system/message')
})

test('0.3 PTC：工具转常驻与 MCP 断连分别按事实精确撤回', { skip: legSkipReason('0.3', SKIP_03_PRESENTATION) }, async (t) => {
  const ctx = await compose({ ptc: true })
  const scopes = []
  const connection = await connectFixture(ctx, scopes, 't5nonce', { multi: true })
  let echoResident = false
  const adapter = new MockAdapter([
    toolCallResponse('t5-1', 'run_code', { code: discoverAndCallProgram('mcp__catalog__echo', 'r-1'), description: 'Load and call echo' }),
    textResponse('turn one done'),
    textResponse('echo now resident'),
    toolCallResponse('t5-2', 'run_code', { code: discoverAndCallProgram('mcp__catalog__alpha', 'd-1'), description: 'Load and call alpha' }),
    textResponse('alpha discovered'),
    textResponse('after disconnect'),
  ])
  const agent = await makeAgent(ctx, 'issue28-ptc-resident-disconnect', adapter)
  const unbindConnectionTools = bindConnectionTools(agent, connection)
  let connectionBound = true
  const unbindOnce = () => {
    if (!connectionBound) return
    connectionBound = false
    unbindConnectionTools()
  }
  const runtime = installToolSearchRuntime(ctx, {
    deferServers: () => ['catalog'],
    serverNames: () => ['catalog'],
    candidatesFor: () => toolCatalogFor(ctx).definitions(undefined).concat(connection.definitions()),
    policyFor: () => ({
      entries: new Map(connection.definitions().map((definition) => [
        definition.name,
        { policy: definition.name === 'mcp__catalog__echo' && echoResident ? 'resident' : 'deferred' },
      ])),
    }),
  })
  t.after(async () => {
    await runtime()
    unbindOnce()
    await connection.fiber.dispose()
    for (const scope of scopes) await scope.dispose()
    await ctx.fiber.dispose()
    await rm(connection.dir, { recursive: true, force: true })
  })
  await runtime.ready

  await send(agent, 'discover echo while deferred')
  let messages = systemMessagesOf(await readSessionEvents(agent))
  assert.equal(messages.length, 2, '前置：初始 head + echo 单工具段')
  assert.ok(systemSectionsOf(messages[1]).get('tools:sdk:discovered:mcp__catalog__echo')?.text, '前置：echo 单工具段已提交')

  echoResident = true
  await send(agent, 'make echo resident')
  messages = systemMessagesOf(await readSessionEvents(agent))
  assert.equal(messages.length, 3, '转常驻必须追加一条变更消息')
  const residentSections = systemSectionsOf(messages[2])
  const residentWithdrawal = residentSections.get('tools:sdk:discovered:mcp__catalog__echo')
  assert.ok(residentWithdrawal, '转常驻后旧单工具段必须撤回')
  assert.equal(residentWithdrawal.text, '')
  assert.equal(
    residentWithdrawal.notice,
    'The SDK binding for "mcp__catalog__echo" is now included in the base tools:sdk section; call it directly.',
  )
  assert.equal(residentWithdrawal.notice.includes('tool_search'), false, '转常驻不得误导模型再调搜索入口')
  assert.equal(residentWithdrawal.notice.includes('no longer loaded'), false, '转常驻不得说绑定未加载')
  const residentBase = residentSections.get('tools:sdk')
  assert.ok(residentBase?.text.includes('mcp__catalog__echo'), '转常驻的工具必须并入基础 tools:sdk')
  assert.ok(residentBase.text.includes('tool_search'), '基础手册仍保留搜索入口')

  await send(agent, 'discover alpha before disconnect')
  messages = systemMessagesOf(await readSessionEvents(agent))
  assert.equal(messages.length, 4, '发现 alpha 追加单工具段')
  assert.ok(systemSectionsOf(messages[3]).get('tools:sdk:discovered:mcp__catalog__alpha')?.text)

  unbindOnce()
  await connection.fiber.dispose()
  await send(agent, 'continue after disconnect')
  messages = systemMessagesOf(await readSessionEvents(agent))
  assert.equal(messages.length, 5, '断连后必须追加一条撤回消息')
  const disconnectedSections = systemSectionsOf(messages[4])
  const disconnectedWithdrawal = disconnectedSections.get('tools:sdk:discovered:mcp__catalog__alpha')
  assert.ok(disconnectedWithdrawal, '断连后已发现工具的单工具段必须撤回')
  assert.equal(disconnectedWithdrawal.text, '')
  assert.equal(
    disconnectedWithdrawal.notice,
    'The deferred SDK binding for "mcp__catalog__alpha" is no longer available in this session.',
  )
  assert.equal(
    disconnectedSections.has('tools:sdk:discovered:mcp__catalog__echo'),
    false,
    '已撤回过的转常驻工具不得重复撤回',
  )
})

test('0.3 PTC：关闭 requireDiscovery 后显式撤回旧单工具段且无双份声明', { skip: legSkipReason('0.3', SKIP_03_PRESENTATION) }, async (t) => {
  const ctx = await compose({ ptc: true })
  const scopes = []
  const connection = await connectFixture(ctx, scopes, 't6nonce', { multi: true })
  const adapter = new MockAdapter([
    toolCallResponse('t6-1', 'run_code', { code: discoverAndCallProgram('mcp__catalog__echo', 'x-1'), description: 'Load and call echo' }),
    textResponse('discovered echo'),
    textResponse('after disabling requireDiscovery'),
    textResponse('stable after disabling requireDiscovery'),
  ])
  const agent = await makeAgent(ctx, 'issue28-ptc-require-discovery-off', adapter)
  const unbindConnectionTools = bindConnectionTools(agent, connection)
  const runtimeConfig = {
    deferServers: () => ['catalog'],
    serverNames: () => ['catalog'],
    candidatesFor: () => toolCatalogFor(ctx).definitions(undefined).concat(connection.definitions()),
  }
  let runtime = installToolSearchRuntime(ctx, runtimeConfig)
  t.after(async () => {
    await runtime()
    unbindConnectionTools()
    await connection.fiber.dispose()
    for (const scope of scopes) await scope.dispose()
    await ctx.fiber.dispose()
    await rm(connection.dir, { recursive: true, force: true })
  })
  await runtime.ready

  await send(agent, 'discover echo before disabling requireDiscovery')
  let messages = systemMessagesOf(await readSessionEvents(agent))
  assert.equal(messages.length, 2, '前置：初始 head + echo 单工具段')

  await runtime()
  runtime = installToolSearchRuntime(ctx, { ...runtimeConfig, requireDiscovery: false })
  await runtime.ready
  await send(agent, 'disable requireDiscovery')
  messages = systemMessagesOf(await readSessionEvents(agent))
  assert.equal(messages.length, 3, '关闭 requireDiscovery 必须追加一条系统变更消息')
  const sections = systemSectionsOf(messages[2])
  const withdrawal = sections.get('tools:sdk:discovered:mcp__catalog__echo')
  assert.ok(withdrawal, '关闭 requireDiscovery 后旧单工具段必须显式撤回')
  assert.equal(withdrawal.text, '', '旧单工具段撤回正文必须为空')
  assert.equal(
    withdrawal.notice,
    'The SDK binding for "mcp__catalog__echo" is now included in the base tools:sdk section; call it directly.',
  )
  const base = sections.get('tools:sdk')
  assert.ok(base?.text.includes('mcp__catalog__echo'), '完整基础手册已包含该工具，不得同时保留活的单工具声明')
  const liveDiscovered = [...sections.values()].filter(
    (entry) => entry.entry.name.startsWith('tools:sdk:discovered:') && entry.text.trim() !== '',
  )
  assert.deepEqual(liveDiscovered, [], '关闭 requireDiscovery 后不得出现活的双份单工具声明')

  await send(agent, 'stable after disabling requireDiscovery')
  messages = systemMessagesOf(await readSessionEvents(agent))
  assert.equal(messages.length, 3, '撤回提交后后续步骤不得再重复发 system/message')
})

test('0.3 PTC：回退单段时显式撤回旧单工具段且无双份声明', { skip: legSkipReason('0.3', SKIP_03_PRESENTATION) }, async (t) => {
  const ctx = await compose({ ptc: true })
  const scopes = []
  const connection = await connectFixture(ctx, scopes, 't6bfallback', { multi: true })
  const adapter = new MockAdapter([
    toolCallResponse('t6b-1', 'run_code', { code: discoverAndCallProgram('mcp__catalog__echo', 'f-1'), description: 'Load and call echo' }),
    textResponse('discovered echo'),
    textResponse('after fallback'),
    textResponse('stable after fallback'),
  ])
  const agent = await makeAgent(ctx, 'issue28-ptc-split-fallback', adapter)
  const unbindConnectionTools = bindConnectionTools(agent, connection)
  const runtimeConfig = {
    deferServers: () => ['catalog'],
    serverNames: () => ['catalog'],
    candidatesFor: () => toolCatalogFor(ctx).definitions(undefined).concat(connection.definitions()),
  }
  let runtime = installToolSearchRuntime(ctx, runtimeConfig)
  t.after(async () => {
    await runtime()
    unbindConnectionTools()
    await connection.fiber.dispose()
    for (const scope of scopes) await scope.dispose()
    await ctx.fiber.dispose()
    await rm(connection.dir, { recursive: true, force: true })
  })
  await runtime.ready

  await send(agent, 'discover echo with split enabled')
  let messages = systemMessagesOf(await readSessionEvents(agent))
  assert.equal(messages.length, 2, '前置：初始 head + echo 单工具段')
  assert.ok(systemSectionsOf(messages[1]).get('tools:sdk:discovered:mcp__catalog__echo')?.text)

  await runtime()
  const originalImport = ctx.loader.import.bind(ctx.loader)
  ctx.loader.import = async (name, ...rest) => {
    const module = await originalImport(name, ...rest)
    if (name !== '@deepseek-ai/dsh-tool-registry-ptc') return module
    return {
      ...module,
      renderToolsSdk: (list, format) => (
        list.length === 1 && list[0]?.name !== 'tool_search'
          ? '# unsupported single tool fragment'
          : module.renderToolsSdk(list, format)
      ),
    }
  }
  runtime = installToolSearchRuntime(ctx, runtimeConfig)
  await runtime.ready
  await send(agent, 'fallback to single section')
  messages = systemMessagesOf(await readSessionEvents(agent))
  assert.equal(messages.length, 3, '回退单段必须追加一条系统变更消息')
  const sections = systemSectionsOf(messages[2])
  const withdrawal = sections.get('tools:sdk:discovered:mcp__catalog__echo')
  assert.ok(withdrawal, '回退单段后旧单工具段必须显式撤回')
  assert.equal(withdrawal.text, '', '旧单工具段撤回正文必须为空')
  assert.equal(
    withdrawal.notice,
    'The SDK binding for "mcp__catalog__echo" is now included in the base tools:sdk section; call it directly.',
  )
  const base = sections.get('tools:sdk')
  assert.ok(base?.text.includes('mcp__catalog__echo'), '回退后的单段基础手册包含已发现工具')
  assert.ok(base.text.includes('tool_search'), '回退后的单段基础手册保留搜索入口')
  const liveDiscovered = [...sections.values()].filter(
    (entry) => entry.entry.name.startsWith('tools:sdk:discovered:') && entry.text.trim() !== '',
  )
  assert.deepEqual(liveDiscovered, [], '回退单段后不得同时保留活的单工具声明')
  assert.ok(runtime.status().diagnostics.some((event) => event.code === 'SDK_SPLIT_UNSUPPORTED'))

  await send(agent, 'stable after fallback')
  assert.equal(systemMessagesOf(await readSessionEvents(agent)).length, 3, '回退撤回提交后不得重复发消息')
})

test('0.3 Native：LRU 淘汰 0 条 system/message，关闭 defer 显式撤回且重开无多余替换提示', { skip: legSkipReason('0.3', SKIP_03_PRESENTATION) }, async (t) => {
  const ctx = await compose()
  const scopes = []
  const connection = await connectFixture(ctx, scopes, 't7nonce', { multi: true })
  let deferring = true
  const adapter = new MockAdapter([
    toolCallResponse('t7-1', 'tool_search', { query: 'select:mcp__catalog__echo' }),
    toolCallResponse('t7-2', 'mcp__catalog__echo', { text: 'n-1' }),
    toolCallResponse('t7-3', 'tool_search', { query: 'select:mcp__catalog__alpha' }),
    toolCallResponse('t7-4', 'mcp__catalog__alpha', { text: 'n-2' }),
    toolCallResponse('t7-5', 'tool_search', { query: 'select:mcp__catalog__beta' }),
    textResponse('native lru done'),
    textResponse('defer disabled'),
    textResponse('stable after disable'),
    textResponse('defer reopened'),
    textResponse('stable after reopen'),
  ])
  const agent = await makeAgent(ctx, 'issue28-native-close-reopen', adapter)
  const projected = new Map()
  const project = () => {
    for (const definition of connection.definitions()) {
      const name = definition.name
      const visible = runtime.isVisibleFor(agent, name)
      const existing = projected.get(name)
      if (visible && existing === undefined) projected.set(name, agent.ctx.tools.register(definition))
      if (!visible && existing !== undefined) { existing(); projected.delete(name) }
    }
  }
  const runtime = installToolSearchRuntime(ctx, {
    deferServers: () => (deferring ? ['catalog'] : []),
    serverNames: () => ['catalog'],
    candidatesFor: () => toolCatalogFor(ctx).definitions(undefined).concat(connection.definitions()),
    onDiscoveryCommitted: () => project(),
    maxResults: 1,
    maxDiscovered: 2,
  })
  t.after(async () => {
    await runtime()
    await connection.fiber.dispose()
    for (const scope of scopes) await scope.dispose()
    await ctx.fiber.dispose()
    await rm(connection.dir, { recursive: true, force: true })
  })
  await runtime.ready
  project()

  await send(agent, 'discover until native lru eviction happens')
  let events = await readSessionEvents(agent)
  let messages = systemMessagesOf(events)
  assert.equal(messages.length, 1, `Native 连续发现与 LRU 淘汰不得追加 system/message，实际 ${messages.length}`)
  const removal = events.filter((event) => event.type === 'developer/message')
    .flatMap((event) => event.data?.message?.content ?? [])
    .find((block) => block?.type === 'tool-removal' && block.toolName === 'mcp__catalog__echo')
  assert.ok(removal, 'LRU 淘汰必须由宿主的 tool-removal 承载')

  deferring = false
  await send(agent, 'disable defer')
  events = await readSessionEvents(agent)
  messages = systemMessagesOf(events)
  assert.equal(messages.length, 2, '关闭 defer 必须追加一条显式撤回消息')
  const closed = systemSectionsOf(messages[1])
  for (const name of ['tool-search:guidance', 'tool-search:catalog', 'tool-search:capabilities']) {
    const section = closed.get(name)
    assert.ok(section, `关闭 defer 必须显式撤回 ${name}`)
    assert.equal(section.text, '', `${name} 的撤回必须是空文本`)
  }

  await send(agent, 'stable after disabling defer')
  assert.equal(systemMessagesOf(await readSessionEvents(agent)).length, 2, '关闭 defer 提交后不得重复撤回')

  deferring = true
  await send(agent, 'reopen defer')
  events = await readSessionEvents(agent)
  messages = systemMessagesOf(events)
  assert.equal(messages.length, 3, '重开 defer 必须追加一条恢复消息')
  const reopened = systemSectionsOf(messages[2])
  assert.ok(reopened.get('tool-search:guidance')?.text, '重开后引导段恢复')
  assert.ok(reopened.get('tool-search:catalog')?.text, '重开后目录段恢复')
  assert.ok(reopened.get('tool-search:capabilities')?.text, '重开后能力线索段恢复')
  assert.equal(
    systemMessageText(messages[2]).includes('The following replaces'),
    false,
    '重开 defer 不得插入冗余的默认替换提示',
  )

  await send(agent, 'stable after reopening defer')
  assert.equal(systemMessagesOf(await readSessionEvents(agent)).length, 3, '重开提交后不得再重复发消息')
})

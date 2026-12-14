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
    ctx.provide('ptcRuntime', { language: 'typescript', programFormat: 'function-body' })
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

async function connectFixture(ctx, scopes, marker) {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-search-'))
  const server = join(dir, 'fixture.mjs')
  await writeFile(server, FIXTURE)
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



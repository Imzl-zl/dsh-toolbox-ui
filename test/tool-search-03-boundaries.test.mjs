// S1 硬回归（0.3 腿）：候选集必须取 Agent 作用域真值。
//
// 覆盖三类宿主权威：workspace exclude（workspace-runtime 的 restrict）、Preset restrict
// （祖先作用域限制）、AgentToolRegistry 条件工具（仅添加给本 Agent 的子集）。它们都必须
// 在 Native 与 PTC 下不被泄漏；PTC 的 tools:sdk 裁剪必须与宿主绑定集合一致并真的成功裁剪
// （不再因 definitions(undefined) 全集而 premise-mismatch 静默放弃）。
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
import { bindScopeParent, createScope } from '@deepseek-ai/dsh-scope'
import test from 'node:test'
import { legSkipReason } from '../test-support/host-leg.mjs'

const checkout = fileURLToPath(new URL('..', import.meta.url))

const SKIP_03 = legSkipReason('0.3', '整条契约属于 0.3：真 agent-loop + dsh-tool-registry-native/ptc 的注册集合、AgentToolRegistry 条件工具与 Preset 作用域链；0.2.2 是另一套 definitions/resolve/schemas')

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
      send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'boundary-fixture', version: '1.0.0' } } })
    } else if (message.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: message.id, result: { tools: [
        { name: 'echo', description: 'Echo from the boundary project server.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false } },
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

function toolDef(name, marker = name) {
  return {
    name,
    description: `fixture tool ${name}`,
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'object', properties: { marker: { type: 'string' } }, required: ['marker'], additionalProperties: false },
      render: (_args, value) => [{ type: 'text', text: value.marker }],
    },
    async execute() { return { marker } },
  }
}

async function compose({ ptc = false, wsRoot, adapter, globals, presetTools, conditionalTools }) {
  const [
    { default: SessionStore },
    { default: PersistedSessionDataService },
    NativeRoot,
    PtcRoot,
    { AgentToolRegistry },
  ] = await Promise.all([
    import('@deepseek-ai/dsh-session-store'),
    import('@deepseek-ai/dsh-session-data-persisted'),
    import('@deepseek-ai/dsh-tool-registry-native'),
    import('@deepseek-ai/dsh-tool-registry-ptc'),
    import('@deepseek-ai/dsh-tools/pipeline'),
  ])
  const ctx = new Context()
  const warnings = []
  ctx.logger.exporter({ colors: 0, levels: { default: 3 }, export: (message) => { warnings.push(message.args.map(String).join(' ')) } })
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
  ctx.baseUrl = pathToFileURL(join(checkout, 'package.json')).href
  await ctx.plugin(Loader)

  // 全局 MCP 条目（只用于 serverName/defer 归属判定；工具本体在根作用域直接注册）。
  const realEntries = ctx.loader.entries.bind(ctx.loader)
  const extraEntries = [
    { options: { id: 'mcp-globalx', name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'globalx', transport: 'stdio', command: process.execPath, defer: false } } },
    { options: { id: 'mcp-globaly', name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'globaly', transport: 'stdio', command: process.execPath, defer: true } } },
  ]
  ctx.loader.entries = () => [...realEntries(), ...extraEntries]
  for (const definition of globals) ctx.tools.register(definition)

  // Preset standing scope：祖先层注册私有工具并施加 restrict；Agent 通过父链继承。
  const presetKey = { preset: 'boundaries' }
  const presetScope = await new Promise((resolve) => {
    ctx.inject(['tools'], (toolCtx) => { resolve(createScope(toolCtx, presetKey)) })
  })
  for (const definition of presetTools) presetScope.ctx.tools.register(definition)
  // 祖先 restrict 只能点名继承来的全局工具。
  presetScope.ctx.tools.restrict({ deny: ['global_secret'] })

  // 条件工具：注册两份，但只把 conditional_added 添加给本 Agent。
  const agentToolRegistry = new AgentToolRegistry()
  for (const definition of conditionalTools) agentToolRegistry.register(definition)
  presetScope.ctx.tools.include(agentToolRegistry)

  const { McpManagerGateway } = await import('../lib/index.js')
  await ctx.plugin(McpManagerGateway, {})
  ctx.llm.registerAdapter(['mock'], adapter)
  const handle = await ctx.agents.create({
    sessionId: 'boundaries',
    agentOptions: { provider: 'mock', model: 'model' },
    meta: { cwd: wsRoot },
    setup: (_agentCtx, agent) => {
      bindScopeParent(agent, presetKey)
      agentToolRegistry.set(agent, ['conditional_added'])
    },
  })
  return { ctx, agent: handle.agent, handle, presetScope, warnings }
}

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

async function prepare(t, { ptc }) {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-boundaries-'))
  const wsRoot = join(dir, 'workspace')
  await mkdir(join(wsRoot, '.dsh'), { recursive: true })
  const server = join(dir, 'fixture.mjs')
  await writeFile(server, FIXTURE)
  await writeFile(join(wsRoot, '.dsh', 'mcp.json'), JSON.stringify({
    mcpServers: {
      proj: {
        command: process.execPath,
        args: [server, 'nonce'],
        toolCallTimeoutMs: 8000,
        reconnect: { enabled: false },
      },
    },
    toolLoading: { groups: { proj: 'deferred' } },
    exclude: ['globalx'],
  }, null, 2))
  const adapter = new MockAdapter(ptc ? [textResponse('ok')] : [
    toolCallResponse('search', 'tool_search', { query: 'select:mcp__proj__echo' }),
    toolCallResponse('call', 'mcp__proj__echo', { text: 'n-42' }),
    textResponse('done'),
  ])
  const composed = await compose({
    ptc,
    wsRoot,
    adapter,
    globals: [
      toolDef('mcp__globalx__blocked', 'blocked'),
      toolDef('mcp__globaly__kept', 'kept'),
      toolDef('global_secret', 'secret'),
      toolDef('global_resident', 'resident'),
    ],
    presetTools: [toolDef('preset_private', 'private')],
    conditionalTools: [toolDef('conditional_added', 'added'), toolDef('conditional_other', 'other')],
  })
  t.after(async () => {
    try { await composed.handle.dispose() } catch {}
    try { await composed.presetScope.dispose() } catch {}
    try { await composed.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })
  return { dir, wsRoot, adapter, ...composed }
}

test('0.3 Native：workspace exclude + Preset restrict + AgentToolRegistry 条件工具都不泄漏，按需项目 MCP 可搜可调', { skip: SKIP_03 }, async (t) => {
  const fixture = await prepare(t, { ptc: false })
  await send(fixture.agent, 'use the project echo tool')

  const firstTools = fixture.adapter.requests[0].tools.map((tool) => tool.name)
  assert.ok(firstTools.includes('tool_search'), `首步必须声明搜索入口：${firstTools}`)
  assert.equal(firstTools.includes('tool_search').valueOf(), true)
  assert.equal(firstTools.includes('mcp__proj__echo'), false, '未发现的按需项目工具不得首轮声明')
  for (const forbidden of ['mcp__globalx__blocked', 'global_secret', 'conditional_other', 'mcp__globaly__kept']) {
    assert.equal(firstTools.includes(forbidden), false, `禁止/未添加/未发现工具不得泄漏进声明：${forbidden} → ${firstTools}`)
  }
  assert.ok(firstTools.includes('global_resident'), '未受限制的常驻工具必须仍在')
  assert.ok(firstTools.includes('preset_private'), 'Preset 私有工具必须沿父链可见')
  assert.ok(firstTools.includes('conditional_added'), '仅添加给本 Agent 的条件工具必须可见')

  const events = () => fixture.agent.session.snapshotEvents()
  const resultOf = (callId) => events().filter((event) => event.type === 'tool/result' && event.data.message.toolCallId === callId).map((event) => event.data)[0]
  const search = resultOf('search')
  assert.equal(search?.message?.isError !== true, true, `首轮搜索必须成功：${JSON.stringify(search)}`)
  const searchValue = JSON.parse(search.message.content[0].text)
  assert.ok(searchValue.matches.some((match) => match.name === 'mcp__proj__echo'), '首轮 tool_search 必须搜到按需项目工具')
  assert.equal(searchValue.matches.some((match) => match.name === 'mcp__globalx__blocked'), false, '项目 exclude 的全局 MCP 工具不得出现在搜索结果')
  assert.equal(searchValue.matches.some((match) => match.name === 'global_secret'), false, 'Preset restrict 的工具不得出现在搜索结果')
  assert.equal(searchValue.matches.some((match) => match.name === 'conditional_other'), false, '未添加给本 Agent 的条件工具不得出现在搜索结果')

  const call = resultOf('call')
  assert.equal(call?.message?.isError !== true, true, `发现后必须能真实调用：${JSON.stringify(call)}`)
  assert.ok(JSON.stringify(call.message.content).includes('nonce:n-42'), '项目 MCP 调用必须打到 fixture')
  assert.ok(fixture.adapter.requests.some((request) => request.tools.some((tool) => tool.name === 'mcp__proj__echo')), '发现后下一步必须声明该工具')
  assert.ok(fixture.warnings.every((line) => !line.includes('premise-mismatch')), `不该出现 premise-mismatch：${fixture.warnings.join('\n')}`)
})

test('0.3 PTC：绑定保留但 tools:sdk 成功裁剪，且禁止/未添加工具不进入候选与手册', { skip: SKIP_03 }, async (t) => {
  const fixture = await prepare(t, { ptc: true })
  const presented = []
  // 挂在 waterfall 最外层（prepend）：先 await next() 拿到宿主+本插件投影后的最终 assembly。
  fixture.ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    const resolved = await next()
    presented.push(resolved.sections.find((section) => section.name === 'tools:sdk')?.text ?? '')
    return resolved
  }, { prepend: true })
  await send(fixture.agent, 'show the sdk')

  const request = fixture.adapter.requests[0]
  assert.deepEqual(request.tools.map((tool) => tool.name), ['run_code'], 'PTC 请求只声明程序入口')
  const sdkText = presented.at(-1)
  const requestSystemText = request.messages.map((m) => m.content?.map?.((c) => c.text ?? '').join('') ?? '').join('\n')
  assert.ok(sdkText.length > 0, 'PTC 步必须有 tools:sdk 段')
  assert.equal(sdkText.includes('mcp__proj__echo'), false, `未发现的按需项目工具不得出现在 SDK 手册；warnings=${fixture.warnings.join(' | ')}`)
  assert.equal(sdkText.includes('mcp__globaly__kept'), false, '未发现的按需全局工具不得出现在 SDK 手册')
  assert.equal(sdkText.includes('mcp__globalx__blocked'), false, 'workspace exclude 的全局工具不得出现在 SDK 手册')
  assert.equal(sdkText.includes('global_secret'), false, 'Preset restrict 的工具不得出现在 SDK 手册')
  assert.equal(sdkText.includes('conditional_other'), false, '未添加给本 Agent 的条件工具不得出现在 SDK 手册')
  assert.ok(sdkText.includes('tool_search'), '搜索入口必须留在手册里')
  assert.ok(sdkText.includes('global_resident'), '常驻工具必须留在手册里')
  assert.ok(sdkText.includes('preset_private'), 'Preset 私有工具必须留在手册里')
  assert.ok(sdkText.includes('conditional_added'), '添加给本 Agent 的条件工具必须留在手册里')
  // 被禁止/未添加的工具连目录与能力线索都不能出现；按需工具只允许出现在目录面（名字可见、定义不加载）。
  assert.ok(requestSystemText.includes('## Deferred tool catalog'), '目录段必须存在')
  for (const forbidden of ['mcp__globalx__blocked', 'global_secret', 'conditional_other']) {
    assert.equal(requestSystemText.includes(forbidden), false, `禁止/未添加工具不得出现在任何提示词段：${forbidden}`)
  }
  assert.ok(requestSystemText.includes('mcp__proj__echo'), '按需项目工具必须仍以名字出现在目录/线索里')
  assert.ok(fixture.warnings.every((line) => !line.includes('premise-mismatch')), `PTC 手册裁剪不得 premise-mismatch：${fixture.warnings.join('\n')}`)
  assert.ok(fixture.warnings.every((line) => !line.includes('tools:sdk 本次未裁剪')), `PTC 手册必须真的裁剪：${fixture.warnings.join('\n')}`)
})

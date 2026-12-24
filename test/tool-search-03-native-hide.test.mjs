// S2 硬回归（0.3 Native）：全局/继承层按需工具用 per-agent restrict 真隐藏，
// 盲调仍拿 guard 自愈提示且不触发审批，发现后下一步声明并真调用，且不解别人的限制。
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
import { pluginModuleUrl } from '../test-support/plugin-under-test.mjs'

const checkout = fileURLToPath(new URL('..', import.meta.url))
const SKIP_03 = legSkipReason('0.3', '整条契约属于 0.3：per-agent tools.restrict 继承层隐藏、dsh-tool-registry-native 的注册声明与 0.3 AgentLoop 事件形状')
const nativeRootModule = SKIP_03 ? null : await import('@deepseek-ai/dsh-tool-registry-native')
const SKIP_NATIVE_ALLOW = SKIP_03 || (nativeRootModule?.Config === undefined
  ? '当前安装的 @deepseek-ai/dsh-tool-registry-native 未导出 Config（root allow 过滤自 0.3.0-rc.3 起引入）'
  : false)
const PROJECT_FIXTURE = `
process.stdin.setEncoding('utf8')
let buffer = ''
const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, index)
    buffer = buffer.slice(index + 1)
    if (!line.trim()) continue
    const message = JSON.parse(line)
    if (message.method === 'initialize') {
      send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'project-fixture', version: '1.0.0' } } })
    } else if (message.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'echo', description: 'Echo project text.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false } }] } })
    } else if (message.method === 'tools/call') {
      send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'project:' + String(message.params.arguments?.text ?? '') }] } })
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

async function compose({
  dir, adapter, setup, allow, completePersona = false, extraTools = [], gatewayConfig = {}, occupiedSearch = false,
  projectDeferred = false, writeWorkspaceConfig = true,
}) {
  const [{ default: SessionStore }, { default: PersistedSessionDataService }, NativeRoot] = await Promise.all([
    import('@deepseek-ai/dsh-session-store'),
    import('@deepseek-ai/dsh-session-data-persisted'),
    import('@deepseek-ai/dsh-tool-registry-native'),
  ])
  const wsRoot = join(dir, 'workspace')
  const profileDir = join(dir, 'profile')
  const home = join(dir, 'home')
  const baseConfig = join(profileDir, 'cordis.yml')
  const patchPath = join(profileDir, 'cordis.patch.yml')
  await mkdir(join(wsRoot, '.dsh'), { recursive: true })
  await mkdir(profileDir, { recursive: true })
  await mkdir(home, { recursive: true })
  if (projectDeferred) {
    await writeFile(join(dir, 'fixture.mjs'), PROJECT_FIXTURE)
  }
  if (writeWorkspaceConfig) {
    const workspaceConfig = projectDeferred
      ? {
        mcpServers: { demo: { command: process.execPath, args: [join(dir, 'fixture.mjs')], defer: true } },
        exclude: ['globalx'],
      }
      : { mcpServers: {}, exclude: ['globalx'] }
    await writeFile(join(wsRoot, '.dsh', 'mcp.json'), JSON.stringify(workspaceConfig, null, 2))
  }
  await writeFile(baseConfig, '[]\n')
  await writeFile(join(profileDir, 'package.json'), JSON.stringify({ name: 'dsh-profile-test', version: '0.0.0' }, null, 2))
  await writeFile(patchPath, [
    '- insert:',
    '  - id: mcp-manager-ui',
    '    name: dsh-toolbox-ui',
    '',
  ].join('\n'))

  const ctx = new Context()
  const warnings = []
  ctx.logger.exporter({ colors: 0, levels: { default: 3 }, export: (message) => { warnings.push(message.args.map(String).join(' ')) } })
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeRoot)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
  ctx.baseUrl = pathToFileURL(join(checkout, 'package.json')).href
  await ctx.plugin(Loader)
  ctx.provide('workspaceRegistry', { list: () => [{ path: wsRoot }] })
  ctx.provide('profileContext', {
    name: 'test', dir: profileDir, patchPath, installAnchor: profileDir, cwd: profileDir, home,
    startedBundles: [], overlays: [], overlayPaths: [], telemetryDisabledEnv: undefined,
  })

  const realEntries = ctx.loader.entries.bind(ctx.loader)
  const extraEntries = [
    { id: 'include', options: { id: 'include', name: 'cordis:include', config: { path: pathToFileURL(baseConfig).href } } },
    { options: { id: 'mcp-globalx', name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'globalx', transport: 'stdio', command: process.execPath, defer: false } } },
    { options: { id: 'mcp-globaly', name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'globaly', transport: 'stdio', command: process.execPath, defer: true } } },
  ]
  ctx.loader.entries = () => [...realEntries(), ...extraEntries]
  for (const definition of [
    toolDef('mcp__globalx__blocked', 'blocked'),
    toolDef('mcp__globaly__kept', 'kept'),
    toolDef('global_secret', 'secret'),
    toolDef('global_resident', 'resident'),
    ...extraTools.map((name) => toolDef(name)),
    ...(occupiedSearch ? [toolDef('tool_search', 'third-party-search')] : []),
  ]) ctx.tools.register(definition)

  // 可选的自定义 Native root：装在 preset 作用域，Agent 通过父链继承（与官方 Chat 预设同形）。
  const presetKey = allow === undefined ? undefined : { preset: 'native-allow' }
  let presetScope
  if (presetKey !== undefined) {
    presetScope = await new Promise((resolve) => {
      ctx.inject(['tools', 'systemPrompt'], (inner) => { resolve(createScope(inner, presetKey)) })
    })
    NativeRoot.apply(presetScope.ctx, { allow })
    if (completePersona) {
      presetScope.ctx.systemPrompt.section({ name: 'persona', order: 0, text: 'complete persona', complete: true })
    }
  }

  const approvalCalls = []
  ctx.provide('approval', { async request(req) { approvalCalls.push(req); return 'rejected' } })
  const preExec = []
  ctx.on('tools/pre-execute', (exec, next) => { preExec.push(exec.name); return next() })

  const { McpManagerGateway } = await import(pluginModuleUrl('lib/index.js'))
  await ctx.plugin(McpManagerGateway, gatewayConfig)
  ctx.llm.registerAdapter(['mock'], adapter)
  const otherRestricts = []
  let parentBinding
  const handle = await ctx.agents.create({
    sessionId: 'native-hide',
    agentOptions: { provider: 'mock', model: 'model' },
    meta: { cwd: wsRoot },
    setup: (agentCtx, agent) => {
      if (presetKey !== undefined) parentBinding = bindScopeParent(agent, presetKey)
      // 与 ToolSearch / workspace exclude 完全分离的第三方 restrict：发现流程不得解除它。
      otherRestricts.push(agentCtx.tools.restrict({ deny: ['global_secret'] }))
      setup?.(agentCtx, agent)
    },
  })
  return { ctx, wsRoot, patchPath, baseConfig, handle, agent: handle.agent, approvalCalls, preExec, warnings, otherRestricts, presetScope, parentBinding }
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

function searchResult(agent, callId = 'search') {
  return agent.session.snapshotEvents()
    .find((event) => event.type === 'tool/result' && event.data.message.toolCallId === callId)?.data
}

function assertNotDisclosed(agent, name, callId = 'search') {
  const result = searchResult(agent, callId)
  assert.ok(result, '搜索调用必须产生结果')
  const hits = result.message.isError
    ? []
    : JSON.parse(result.message.content[0].text).matches
      .filter((match) => match.name === name && match.found !== false)
  const saved = result.meta?.discoverySnapshot?.orderedNames ?? []
  assert.deepEqual(hits, [], '不可用目标的定义与参数不得返回')
  assert.equal(saved.includes(name), false, '不可用目标不得进入发现集')
}

test('0.3 Native：继承层按需工具真隐藏，盲调走 guard 自愈且不触发审批，发现后下一步声明并真调用，不解除 workspace exclude/其他 restrict', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-hide-'))
  const adapter = new MockAdapter([
    toolCallResponse('blind', 'mcp__globaly__kept', {}),
    toolCallResponse('search', 'tool_search', { query: 'select:mcp__globaly__kept' }),
    toolCallResponse('call', 'mcp__globaly__kept', {}),
    toolCallResponse('blocked', 'mcp__globalx__blocked', {}),
    toolCallResponse('secret', 'global_secret', {}),
    textResponse('done'),
  ])
  const fixture = await compose({ dir, adapter })
  t.after(async () => {
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })
  await send(fixture.agent, 'use the hidden global tool')

  const events = () => fixture.agent.session.snapshotEvents()
  const resultOf = (callId) => events().filter((event) => event.type === 'tool/result' && event.data.message.toolCallId === callId).map((event) => event.data)[0]

  const firstTools = adapter.requests[0].tools.map((tool) => tool.name)
  assert.ok(firstTools.includes('tool_search'), `首步必须声明 tool_search：${firstTools}`)
  assert.ok(firstTools.includes('global_resident'), '常驻内置工具必须可见')
  assert.equal(firstTools.includes('mcp__globaly__kept'), false, '未发现的按需全局 MCP 不得出现在首步声明')
  assert.equal(firstTools.includes('mcp__globalx__blocked'), false, 'workspace exclude 的工具不得出现在声明')
  assert.equal(firstTools.includes('global_secret'), false, '独立 restrict 的工具不得出现在声明')

  // ① 盲调：仍是 guard 自愈拒绝，不是 UNKNOWN_TOOL，也不触发任何审批。
  const blind = resultOf('blind')
  assert.equal(blind?.message?.isError, true, '盲调未发现工具必须被拒')
  const blindText = JSON.stringify(blind?.message?.content)
  assert.match(blindText, /is deferred/, '拒绝必须带 guard 自愈提示')
  assert.match(blindText, /tool_search/, '自愈提示必须指向 tool_search')
  assert.equal(blindText.includes('kept:'), false, '被拒绝的调用绝不能打到工具体')
  assert.ok(fixture.preExec.includes('mcp__globaly__kept'), '盲调必须进入管线（guard 在 pre-execute 之后生效），而不是 UNKNOWN_TOOL 直接拒')
  assert.deepEqual(fixture.approvalCalls, [], '盲调不得触发审批请求')

  // ② 发现与提交：搜索结果 + tool-addition + 下一步声明。
  const search = resultOf('search')
  assert.equal(search?.message?.isError !== true, true, `搜索必须成功：${JSON.stringify(search)}`)
  const searchValue = JSON.parse(search.message.content[0].text)
  assert.ok(searchValue.matches.some((match) => match.name === 'mcp__globaly__kept'), '搜索必须命中按需全局工具')
  assert.equal(searchValue.matches.some((match) => match.name === 'mcp__globalx__blocked'), false, 'exclude 工具不得进搜索结果')
  assert.equal(searchValue.matches.some((match) => match.name === 'global_secret'), false, '其他 restrict 的工具不得进搜索结果')
  const addition = events().filter((event) => event.type === 'developer/message')
    .map((event) => event.data.message.content)
    .find((content) => content.some((block) => block.type === 'tool-addition' && block.toolName === 'mcp__globaly__kept'))
  assert.ok(addition, '宿主必须写 tool-addition 记录这次新增')
  const afterDiscovery = adapter.requests.find((request) => request.tools.some((tool) => tool.name === 'mcp__globaly__kept'))
  assert.ok(afterDiscovery, '发现后下一步必须声明该工具')

  // ③ 真实调用成功返回 nonce，且别的限制仍然生效。
  const call = resultOf('call')
  assert.equal(call?.message?.isError !== true, true, `发现后必须能真实调用：${JSON.stringify(call)}`)
  assert.ok(JSON.stringify(call.message.content).includes('kept'), '调用必须打到工具体并返回结果')
  const blocked = resultOf('blocked')
  assert.equal(blocked?.message?.isError, true, '发现流程不得解除 workspace exclude')
  const secret = resultOf('secret')
  assert.equal(secret?.message?.isError, true, '发现流程不得解除其它 restrict')
  for (const request of adapter.requests) {
    const names = request.tools.map((tool) => tool.name)
    assert.equal(names.includes('mcp__globalx__blocked'), false, 'workspace exclude 的工具永不回到声明')
    assert.equal(names.includes('global_secret'), false, '其它 restrict 的工具永不回到声明')
  }
  assert.deepEqual(fixture.approvalCalls, [], '发现与调用都不应触发审批')
})

test('0.3 Native：运行中切「按需↔常驻」/重装参数立刻同步存活会话', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-sync-'))
  const adapter = new MockAdapter([
    textResponse('first'),
    textResponse('resident'),
    toolCallResponse('search2', 'tool_search', { query: 'select:mcp__globaly__kept' }),
    toolCallResponse('call2', 'mcp__globaly__kept', {}),
    textResponse('deferred-again'),
  ])
  const fixture = await compose({ dir, adapter })
  t.after(async () => {
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })
  const manager = fixture.ctx.get('toolboxMcp')

  await send(fixture.agent, 'first')
  assert.equal(adapter.requests[0].tools.some((tool) => tool.name === 'mcp__globaly__kept'), false, '初始按需：首步不声明')

  // 项目策略把 globaly 改成常驻：同进程、同一存活会话立刻可见，无需重开。
  await manager.setWorkspaceToolLoading({ wsPath: fixture.wsRoot, policy: { groups: { globaly: 'resident' } } })
  await send(fixture.agent, 'second')
  assert.ok(adapter.requests[1].tools.some((tool) => tool.name === 'mcp__globaly__kept'), '切常驻后下一步必须立刻声明该工具')

  // 切回按需：下一步声明立刻收回，且工具重新进入受管集可被搜索。
  await manager.setWorkspaceToolLoading({ wsPath: fixture.wsRoot, policy: { groups: { globaly: 'deferred' } } })
  await send(fixture.agent, 'third')
  assert.equal(adapter.requests[2].tools.some((tool) => tool.name === 'mcp__globaly__kept'), false, '切回按需后下一步必须立刻隐藏')
  const events = () => fixture.agent.session.snapshotEvents()
  const resultOf = (callId) => events().filter((event) => event.type === 'tool/result' && event.data.message.toolCallId === callId).map((event) => event.data)[0]
  const search = resultOf('search2')
  assert.equal(search?.message?.isError !== true, true, `切回按需后搜索必须成功：${JSON.stringify(search)}`)
  const call = resultOf('call2')
  assert.equal(call?.message?.isError !== true, true, `重新发现后调用必须成功：${JSON.stringify(call)}`)
  assert.ok(JSON.stringify(call.message.content).includes('kept'))

  // 重装参数：写盘 + 重装运行时后，存活会话仍按新参数工作且按需隐藏不丢。
  const saved = await manager.updateToolSearchSettings({ settings: { maxResults: 12 } })
  assert.equal(saved.persisted, 'applied')
  assert.equal(saved.live, 'applied')
  assert.equal(manager.toolSearchRuntime.settings.maxResults, 12)
  assert.match(await readFile(fixture.patchPath, 'utf8'), /maxResults: 12/)
  assert.equal(manager.toolSearchRuntime.isVisibleFor(fixture.agent, 'mcp__globaly__kept'), true, '已发现工具在重装后应从投影恢复为可见')
})

async function teardown(t, fixture, dir) {
  t.after(async () => {
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.presetScope?.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })
}

test('0.3 Native：Chat 式 root allow + complete persona 不因按需 policy 隐藏工具，也不伪造搜索入口', { skip: SKIP_NATIVE_ALLOW }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-chat-'))
  const adapter = new MockAdapter([textResponse('one'), textResponse('two')])
  const fixture = await compose({
    dir,
    adapter,
    allow: ['web_search', 'web_fetch'],
    completePersona: true,
    extraTools: ['web_search', 'web_fetch'],
    gatewayConfig: { toolLoading: { tools: { web_search: 'deferred' } } },
  })
  await teardown(t, fixture, dir)
  await new Promise((resolve) => setTimeout(resolve, 20))
  await send(fixture.agent, 'first')
  await send(fixture.agent, 'second')
  for (const [index, request] of adapter.requests.entries()) {
    const names = request.tools.map((tool) => tool.name)
    assert.ok(names.includes('web_search'), `请求 ${index + 1} 必须保留 web_search（搜索入口未被 root 准入时不得隐藏）`)
    assert.ok(names.includes('web_fetch'), `请求 ${index + 1} 必须保留 web_fetch`)
    assert.equal(names.includes('tool_search'), false, 'root allow 未包含 tool_search，宿主不应声明它')
    assert.equal(JSON.stringify(request.messages).includes('tool-search:catalog'), false, '不得发送无效目录指引')
  }
  const manager = fixture.ctx.get('toolboxMcp')
  assert.equal(manager.globalToolLoading.tools.web_search, 'deferred', '用户的加载偏好原样保留')
  assert.equal(manager.toolSearchRuntime.nativeDeferralFor(fixture.agent)?.entryUnavailable, true, '运行时应标记搜索入口不可用')
})

test('0.3 Native：root allow 空数组排除全部工具时既不发送目录也不添加本插件限制', { skip: SKIP_NATIVE_ALLOW }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-empty-allow-'))
  const adapter = new MockAdapter([textResponse('done')])
  const fixture = await compose({
    dir,
    adapter,
    allow: [],
    extraTools: ['web_search', 'web_fetch'],
    gatewayConfig: { toolLoading: { tools: { web_search: 'deferred' } } },
  })
  await teardown(t, fixture, dir)
  await new Promise((resolve) => setTimeout(resolve, 20))
  await send(fixture.agent, 'hello')
  assert.deepEqual((adapter.requests[0].tools ?? []).map((tool) => tool.name), [], '空 allow 表示宿主排除全部工具')
  const requestText = JSON.stringify(adapter.requests[0].messages)
  assert.equal(requestText.includes('tool-search:catalog'), false, '不得发送无效目录')
  assert.equal(requestText.includes('"tool_search"'), false, '不得承诺不存在的搜索入口')
  assert.equal(fixture.ctx.get('toolboxMcp').toolSearchRuntime.isVisibleFor(fixture.agent, 'web_search'), true,
    '入口不可用时不得再隐藏工具')
})

test('0.3 Native：允许 tool_search 与目标工具的 root 上，按需发现后下一步声明并真实调用', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-allow-discovery-'))
  const adapter = new MockAdapter([
    toolCallResponse('search', 'tool_search', { query: 'select:web_search' }),
    toolCallResponse('call', 'web_search', {}),
    textResponse('done'),
  ])
  const fixture = await compose({
    dir,
    adapter,
    allow: ['tool_search', 'web_search', 'web_fetch'],
    extraTools: ['web_search', 'web_fetch'],
    gatewayConfig: { toolLoading: { tools: { web_search: 'deferred' } } },
  })
  await teardown(t, fixture, dir)
  await new Promise((resolve) => setTimeout(resolve, 20))
  await send(fixture.agent, 'search then call')
  const events = () => fixture.agent.session.snapshotEvents()
  const resultOf = (callId) => events().filter((event) => event.type === 'tool/result' && event.data.message.toolCallId === callId).map((event) => event.data)[0]
  const firstNames = adapter.requests[0].tools.map((tool) => tool.name)
  assert.ok(firstNames.includes('tool_search'), '允许的搜索入口必须声明')
  assert.equal(firstNames.includes('web_search'), false, '按需未发现的 web_search 首步不声明')
  assert.ok(firstNames.includes('web_fetch'), '常驻工具保持声明')
  const search = resultOf('search')
  assert.equal(search?.message?.isError !== true, true, `搜索必须成功：${JSON.stringify(search)}`)
  const searchValue = JSON.parse(search.message.content[0].text)
  assert.ok(searchValue.matches.some((match) => match.name === 'web_search' && match.found !== false), '搜索必须命中被 root 允许的按需工具')
  const nextRequest = adapter.requests.find((request) => request.tools.some((tool) => tool.name === 'web_search'))
  assert.ok(nextRequest, '发现后下一步请求必须声明 web_search')
  const call = resultOf('call')
  assert.equal(call?.message?.isError !== true, true, `发现后必须能真实调用：${JSON.stringify(call)}`)
  assert.ok(JSON.stringify(call.message.content).includes('web_search'))
})

test('0.3 Native：root 明确排除的按需工具不返回参数、不进入发现集，也不出现在提示词', { skip: SKIP_NATIVE_ALLOW }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-root-excluded-'))
  const adapter = new MockAdapter([
    toolCallResponse('search', 'tool_search', { query: 'select:web_search' }),
    textResponse('done'),
  ])
  const fixture = await compose({
    dir,
    adapter,
    allow: ['tool_search', 'web_fetch'],
    extraTools: ['web_search', 'web_fetch'],
    gatewayConfig: { toolLoading: { tools: { web_search: 'deferred' } } },
  })
  await teardown(t, fixture, dir)
  await new Promise((resolve) => setTimeout(resolve, 20))
  await send(fixture.agent, 'find forbidden')
  const events = () => fixture.agent.session.snapshotEvents()
  const search = events().filter((event) => event.type === 'tool/result' && event.data.message.toolCallId === 'search').map((event) => event.data)[0]
  const resultText = JSON.stringify(search?.message?.content ?? [])
  assert.equal(resultText.includes('web_search'), false, '禁止工具的完整参数/提示/名字不得返回给模型')
  assert.equal(resultText.includes('"parameters"'), false, '禁止工具的 schema 不得披露')
  const discoveredEvents = events().filter((event) => event.type === 'tool/result').map((event) => JSON.stringify(event.data?.meta ?? event.data?.message?.content ?? []))
  assert.ok(discoveredEvents.every((text) => !text.includes('"web_search"')), '禁止工具不得写入发现集/元数据')
  const requestText = JSON.stringify(adapter.requests.flatMap((request) => request.messages))
  assert.equal(requestText.includes('tool-search:catalog'), false, '没有可交付的按需候选时不得发送目录')
})

test('0.3 Native：搜索入口被占用时保护名单与面板状态使用实际注册名，不误保护第三方工具', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-renamed-entry-'))
  const adapter = new MockAdapter([textResponse('done')])
  const fixture = await compose({
    dir,
    adapter,
    occupiedSearch: true,
    gatewayConfig: { toolLoading: { tools: { tool_search: 'deferred' } } },
  })
  await teardown(t, fixture, dir)
  const manager = fixture.ctx.get('toolboxMcp')
  assert.equal(manager.toolSearchRuntime.toolName, 'deferred_tool_search', '运行时必须暴露实际注册名')
  assert.notEqual(manager.toolSearchRuntime.toolName, 'tool_search', '实际入口名不得停留在首选名')
  assert.equal(manager.loadingPolicy(undefined).entries.get('deferred_tool_search')?.reason, 'protected')
  const view = await manager.toolLoadingSettings()
  const actualRow = view.tools.find((row) => row.name === 'deferred_tool_search')
  const occupiedRow = view.tools.find((row) => row.name === 'tool_search')
  assert.ok(actualRow && occupiedRow, '两个工具行都必须真实列出')
  assert.equal(actualRow.protected, true, '实际搜索入口必须受保护')
  assert.equal(occupiedRow.protected, false, '占用首选名的第三方工具不得被误保护')
  assert.equal(occupiedRow.policy, 'deferred', '第三方同名工具仍按用户策略处理')
  assert.equal(view.tools.find((row) => row.name === 'run_code')?.protected ?? false, false, 'run_code 未注册时不虚构行')
})

test('0.3 Native：热切预设改变 root allow 后旧准入证据立即失效，不解除其他限制', { skip: SKIP_NATIVE_ALLOW }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-switch-preset-'))
  const adapter = new MockAdapter([
    textResponse('one'),
    toolCallResponse('search-after-switch', 'tool_search', { query: 'select:web_search' }),
    textResponse('done'),
  ])
  const fixture = await compose({
    dir,
    adapter,
    allow: ['tool_search', 'web_search', 'web_fetch'],
    extraTools: ['web_search', 'web_fetch'],
    gatewayConfig: { toolLoading: { tools: { web_search: 'deferred' } } },
  })
  await teardown(t, fixture, dir)
  await new Promise((resolve) => setTimeout(resolve, 20))
  await send(fixture.agent, 'first')
  assert.equal(adapter.requests[0].tools.some((tool) => tool.name === 'web_search'), false, '初始按需隐藏')

  // 新预设 revision：同一 Agent 重绑父链，新 root allow 明确排除 web_search。
  const NativeRoot = await import('@deepseek-ai/dsh-tool-registry-native')
  const nextPresetKey = { preset: 'native-allow-next' }
  const nextScope = await new Promise((resolve) => {
    fixture.ctx.inject(['tools', 'systemPrompt'], (inner) => { resolve(createScope(inner, nextPresetKey)) })
  })
  t.after(async () => { try { await nextScope.dispose() } catch {} })
  NativeRoot.apply(nextScope.ctx, { allow: ['tool_search', 'web_fetch'] })
  fixture.parentBinding.rebind(nextPresetKey)
  const { resyncAllLiveAgents } = await import(pluginModuleUrl('lib/workspace-runtime.js'))
  resyncAllLiveAgents(fixture.ctx)

  await send(fixture.agent, 'second')
  const secondNames = adapter.requests[1].tools.map((tool) => tool.name)
  assert.ok(secondNames.includes('tool_search'))
  assert.equal(secondNames.includes('web_search'), false, '新 root 排除的目标不得声明')
  const search = fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result' && event.data.message.toolCallId === 'search-after-switch')
    .map((event) => event.data)[0]
  const resultText = JSON.stringify(search?.message?.content ?? [])
  assert.equal(resultText.includes('web_search'), false, '旧准入证据不得跨预设把已排除工具重新带回搜索')
  assert.equal(search?.message?.isError, true)
})

test('0.3 Native：过滤型 root 下项目 MCP 注册与撤销收敛且允许目标仍可发现调用', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-project-loop-'))
  const adapter = new MockAdapter([
    toolCallResponse('search', 'tool_search', { query: 'select:mcp__demo__echo' }),
    toolCallResponse('call', 'mcp__demo__echo', { text: 'ok' }),
    textResponse('done'),
  ])
  let changes = 0
  let flips = 0
  let previous = false
  let interrupted = false
  const fixture = await compose({
    dir,
    adapter,
    projectDeferred: true,
    allow: ['tool_search', 'mcp__demo__echo'],
    setup(agentCtx, agent) {
      agentCtx.on('tools/change', () => {
        changes += 1
        const visible = Boolean(agentCtx.tools.get('mcp__demo__echo', agent))
        if (visible !== previous) flips += 1
        previous = visible
        if (!interrupted && flips >= 12) {
          interrupted = true
          agentCtx.tools.restrict({ deny: ['tool_search'] })
        }
      })
    },
  })
  await teardown(t, fixture, dir)
  await send(fixture.agent, 'use project tool')
  assert.equal(interrupted, false, '项目工具不得反复注册与撤销直到 12 次可见性翻转')
  const result = searchResult(fixture.agent)
  assert.equal(result?.message?.isError, false)
  assert.ok(JSON.stringify(result?.message?.content).includes('mcp__demo__echo'), 'root 允许的目标必须可搜索')
  const call = searchResult(fixture.agent, 'call')
  assert.equal(call?.message?.isError, false)
  assert.ok(JSON.stringify(call?.message?.content).includes('project:ok'), '发现后下一步必须可真实调用')
  assert.ok(changes > 0)
})

test('0.3 Native：过滤型 root 明确排除的项目 MCP 不进入搜索与发现', { skip: SKIP_NATIVE_ALLOW }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-project-denied-'))
  const adapter = new MockAdapter([
    toolCallResponse('search', 'tool_search', { query: 'select:mcp__demo__echo' }),
    textResponse('done'),
  ])
  const fixture = await compose({
    dir,
    adapter,
    projectDeferred: true,
    allow: ['mcp__globalx__blocked', 'mcp__globaly__kept', 'global_secret', 'global_resident', 'tool_search'],
  })
  await teardown(t, fixture, dir)
  await send(fixture.agent, 'find denied project tool')
  assert.equal(fixture.ctx.tools.get('mcp__demo__echo', fixture.agent), undefined)
  assertNotDisclosed(fixture.agent, 'mcp__demo__echo')
})

test('0.3 Native：Agent 自身 root 收紧后搜索与发现立即遵守新准入', { skip: SKIP_NATIVE_ALLOW }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-agent-root-'))
  const adapter = new MockAdapter([
    textResponse('first'),
    toolCallResponse('search', 'tool_search', { query: 'select:web_search' }),
    textResponse('done'),
  ])
  const fixture = await compose({
    dir,
    adapter,
    allow: ['tool_search', 'web_search', 'web_fetch'],
    extraTools: ['web_search', 'web_fetch'],
    gatewayConfig: { toolLoading: { tools: { web_search: 'deferred' } } },
  })
  await teardown(t, fixture, dir)
  await send(fixture.agent, 'first')
  const NativeRoot = await import('@deepseek-ai/dsh-tool-registry-native')
  NativeRoot.apply(fixture.agent.ctx, { allow: ['tool_search', 'web_fetch'] })
  await send(fixture.agent, 'second')
  assert.equal(fixture.ctx.tools.get('web_search', fixture.agent), undefined)
  assertNotDisclosed(fixture.agent, 'web_search')
})

test('0.3 Native：完整 persona 的首个可控步骤保留允许工具且拒绝无效搜索', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-complete-first-'))
  const adapter = new MockAdapter([
    textResponse('first'),
    toolCallResponse('search', 'tool_search', { query: 'select:web_search' }),
    textResponse('done'),
  ])
  const fixture = await compose({
    dir,
    adapter,
    allow: ['tool_search', 'web_search', 'web_fetch'],
    completePersona: true,
    extraTools: ['web_search', 'web_fetch'],
    gatewayConfig: { toolLoading: { tools: { web_search: 'deferred' } } },
  })
  await teardown(t, fixture, dir)
  await send(fixture.agent, 'first')
  await send(fixture.agent, 'second')
  for (const request of adapter.requests) {
    assert.ok(request.tools.some((tool) => tool.name === 'web_search'), '独占 persona 不得隐藏宿主允许的目标')
    assert.equal(JSON.stringify(request.messages).includes('Some tools are deferred, not disabled.'), false, '独占 persona 不接收被丢弃的引导')
  }
  assert.equal(searchResult(fixture.agent)?.message?.isError, true, '没有有效引导时搜索入口必须拒绝执行')
})

test('0.3 Native：无工作区配置的会话仍同步 ToolSearch 状态并保留第三方限制', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-no-config-'))
  const adapter = new MockAdapter([textResponse('one'), textResponse('two')])
  const fixture = await compose({
    dir,
    adapter,
    writeWorkspaceConfig: false,
    allow: ['tool_search', 'web_search', 'web_fetch'],
    extraTools: ['web_search', 'web_fetch'],
    gatewayConfig: { toolLoading: { tools: { web_search: 'deferred' } } },
  })
  await teardown(t, fixture, dir)
  await send(fixture.agent, 'first')
  const changed = new Promise((resolve) => fixture.ctx.on('tools/change', resolve, { prepend: true }))
  fixture.agent.ctx.tools.restrict({ deny: ['tool_search'] })
  await changed
  await send(fixture.agent, 'second')
  const second = adapter.requests[1].tools.map((tool) => tool.name)
  assert.equal(second.includes('tool_search'), false, '第三方拒绝搜索必须继续生效')
  assert.ok(second.includes('web_search'), '搜索入口失效后必须撤回本插件自己的隐藏')
})

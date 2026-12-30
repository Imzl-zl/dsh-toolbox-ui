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
  projectDeferred = false, writeWorkspaceConfig = true, corruptWorkspaceConfig = false, deferPlugin = false,
  workspaceExclude = ['globalx'],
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
        exclude: workspaceExclude,
      }
      : { mcpServers: {}, exclude: workspaceExclude }
    await writeFile(
      join(wsRoot, '.dsh', 'mcp.json'),
      corruptWorkspaceConfig ? '{"mcpServers":' : JSON.stringify(workspaceConfig, null, 2),
    )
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
  const pluginFiber = deferPlugin ? undefined : await ctx.plugin(McpManagerGateway, gatewayConfig)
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
  return { ctx, wsRoot, patchPath, baseConfig, gatewayConfig, pluginFiber, handle, agent: handle.agent, approvalCalls, preExec, warnings, otherRestricts, presetScope, parentBinding }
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

function assertLatestRequestHeaderMatches(agent, request) {
  const latestHeader = agent.session.snapshotEvents()
    .filter((event) => event.type === 'request/header')
    .at(-1)
  assert.ok(latestHeader, '实际请求必须留下 request/header')
  assert.deepEqual(
    latestHeader.data.header.tools.map((tool) => tool.name).sort(),
    request.tools.map((tool) => tool.name).sort(),
    '最新有效 request/header 必须与适配器实际收到的工具声明一致',
  )
}

function assertNotDisclosed(agent, name, callId = 'search') {
  const result = searchResult(agent, callId)
  assert.ok(result, '搜索调用必须产生结果')
  const hits = result.message.isError
    ? []
    : JSON.parse(result.message.content[0].text).matches
      .filter((match) => match.name === name && match.found !== false)
  const saved = result.meta?.discoverySnapshot?.orderedEntries?.map(({ name }) => name) ?? []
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

test('0.3 Native：完整插件卸载重装后，存活 Agent 的首个及后续请求不丢按需、项目排除和第三方限制', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-reload-'))
  const adapter = new MockAdapter([
    textResponse('before reload'),
    toolCallResponse('blind-after-reload', 'mcp__globaly__kept', {}),
    toolCallResponse('search-after-reload', 'tool_search', { query: 'select:mcp__globaly__kept' }),
    toolCallResponse('call-after-reload', 'mcp__globaly__kept', {}),
    textResponse('after reload discovery and call'),
    textResponse('second turn after reload'),
    textResponse('after reload late tool'),
  ])
  const fixture = await compose({ dir, adapter })
  t.after(async () => {
    try { await fixture.pluginFiber.dispose() } catch {}
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })

  await send(fixture.agent, 'before the complete plugin reload')
  const before = adapter.requests[0].tools.map((tool) => tool.name)
  assert.ok(before.includes('tool_search'), '重装前必须声明搜索入口')
  assert.equal(before.includes('mcp__globaly__kept'), false, '重装前按需工具必须隐藏')
  assert.equal(before.includes('mcp__globalx__blocked'), false, '重装前项目排除必须生效')
  assert.equal(before.includes('global_secret'), false, '重装前第三方限制必须生效')

  await fixture.pluginFiber.dispose()
  const { McpManagerGateway } = await import(pluginModuleUrl('lib/index.js'))
  fixture.pluginFiber = await fixture.ctx.plugin(McpManagerGateway, fixture.gatewayConfig)

  await send(fixture.agent, 'first turn after the complete plugin reload')
  const blind = searchResult(fixture.agent, 'blind-after-reload')
  assert.equal(blind?.message?.isError, true, '重装后的盲调必须由 guard 拒绝')
  assert.match(JSON.stringify(blind.message.content), /deferred/)
  assert.match(JSON.stringify(blind.message.content), /select:mcp__globaly__kept/)
  assert.equal(fixture.approvalCalls.length, 0, 'guard 拒绝不得进入审批')

  const searched = searchResult(fixture.agent, 'search-after-reload')
  assert.equal(searched?.message?.isError, false, '重装后必须仍能搜索当前策略延迟的工具')
  assert.ok(JSON.stringify(searched.message.content).includes('mcp__globaly__kept'))
  const called = searchResult(fixture.agent, 'call-after-reload')
  assert.equal(called?.message?.isError, false, '搜索后的下一步真实调用必须成功')
  assert.ok(JSON.stringify(called.message.content).includes('kept'))

  await send(fixture.agent, 'second turn after the complete plugin reload')

  for (const [offset, request] of adapter.requests.slice(1, 6).entries()) {
    const names = request.tools.map((tool) => tool.name)
    assert.deepEqual({
      searchEntry: names.includes('tool_search') ? 'declared' : 'missing',
      deferred: names.filter((name) => name === 'mcp__globaly__kept'),
      projectExcluded: names.filter((name) => name === 'mcp__globalx__blocked'),
      thirdPartyRestricted: names.filter((name) => name === 'global_secret'),
    }, {
      searchEntry: 'declared',
      deferred: offset < 2 ? [] : ['mcp__globaly__kept'],
      projectExcluded: [],
      thirdPartyRestricted: [],
    }, `重装后请求 ${offset + 1} 的声明必须匹配当前发现状态与限制`)
  }

  fixture.ctx.tools.register(toolDef('mcp__globaly__late', 'late'))
  await new Promise((resolve) => setImmediate(resolve))
  await send(fixture.agent, 'turn after a new tool appears at runtime')
  const lateNames = adapter.requests[6].tools.map((tool) => tool.name)
  assert.equal(lateNames.includes('mcp__globaly__kept'), true, '已发现工具不能因运行中工具变化被重新隐藏')
  assert.equal(lateNames.includes('mcp__globaly__late'), false, '重装后运行中新出现的按需工具也必须被同一策略隐藏')
  assert.equal(lateNames.includes('mcp__globalx__blocked'), false, '运行中工具变化不得解除项目排除')
  assert.equal(lateNames.includes('global_secret'), false, '运行中工具变化不得解除第三方限制')

  const latestHeader = fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'request/header')
    .at(-1)
  assert.ok(latestHeader, '重装后的实际请求必须留下 request/header')
  const headerNames = latestHeader.data.header.tools.map((tool) => tool.name)
  assert.deepEqual(
    [...headerNames].sort(),
    [...adapter.requests.at(-1).tools.map((tool) => tool.name)].sort(),
    '最新有效 request/header 必须与模型适配器实际收到的工具声明一致',
  )
})

test('0.3 Native：卸载时释放限制失败一次，重装会接管待释放句柄后再恢复发现', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-release-retry-'))
  const adapter = new MockAdapter([
    textResponse('before unload'),
    toolCallResponse('search', 'tool_search', { query: 'select:mcp__globaly__kept' }),
    toolCallResponse('call', 'mcp__globaly__kept', {}),
    textResponse('after reload discovery'),
  ])
  let releaseFailures = 1
  let releaseAttempts = 0
  const fixture = await compose({
    dir,
    adapter,
    setup(agentCtx) {
      const tools = agentCtx.tools
      const originalRestrict = tools.restrict.bind(tools)
      tools.restrict = (filter) => {
        const release = originalRestrict(filter)
        return () => {
          releaseAttempts += 1
          if (releaseFailures > 0 && filter?.deny?.includes('mcp__globaly__kept')) {
            releaseFailures -= 1
            throw new Error('injected restriction release failure')
          }
          return release()
        }
      }
    },
  })
  t.after(async () => {
    try { await fixture.pluginFiber?.dispose() } catch {}
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })

  await send(fixture.agent, 'before the failing unload')
  assert.equal(adapter.requests[0].tools.some((tool) => tool.name === 'mcp__globaly__kept'), false)

  await fixture.pluginFiber.dispose()
  assert.equal(releaseFailures, 0, '卸载必须尝试过释放旧限制')

  const { McpManagerGateway } = await import(pluginModuleUrl('lib/index.js'))
  fixture.pluginFiber = await fixture.ctx.plugin(McpManagerGateway, fixture.gatewayConfig)
  await send(fixture.agent, 'recover after reload')

  assert.equal(adapter.requests[1].tools.some((tool) => tool.name === 'mcp__globaly__kept'), false,
    '重装后旧限制已被释放，新代仍按当前发现状态隐藏')
  const searched = searchResult(fixture.agent, 'search')
  assert.equal(searched?.message?.isError, false, '旧限制泄漏会让发现后的工具仍被隐藏，搜索必须恢复')
  assert.ok(JSON.stringify(searched?.message?.content).includes('mcp__globaly__kept'))
  assert.equal(adapter.requests[2].tools.some((tool) => tool.name === 'mcp__globaly__kept'), true,
    '重装并重新发现后工具必须进入下一步声明')
  const called = searchResult(fixture.agent, 'call')
  assert.equal(called?.message?.isError, false)
  assert.ok(JSON.stringify(called?.message?.content).includes('kept'))
  assert.ok(releaseAttempts >= 2, `卸载失败句柄必须在重装时重试，实际释放调用 ${releaseAttempts}`)
})

test('0.3 Native：插件晚于存活 Agent 加载并异步挂载项目 MCP，首个新请求快照仍遵守完整限制', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-late-plugin-'))
  const adapter = new MockAdapter([textResponse('after late plugin load')])
  const fixture = await compose({ dir, adapter, deferPlugin: true, projectDeferred: true })
  t.after(async () => {
    try { await fixture.pluginFiber?.dispose() } catch {}
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })

  const { McpManagerGateway } = await import(pluginModuleUrl('lib/index.js'))
  fixture.pluginFiber = await fixture.ctx.plugin(McpManagerGateway, fixture.gatewayConfig)
  await send(fixture.agent, 'first turn after the plugin was added to an existing live agent')

  const names = adapter.requests[0].tools.map((tool) => tool.name)
  assert.ok(names.includes('tool_search'), '晚装插件必须接管存活 Agent 并声明搜索入口')
  assert.equal(names.includes('mcp__globaly__kept'), false, '晚装后全局按需限制必须立即生效')
  assert.equal(names.includes('mcp__globalx__blocked'), false, '晚装后项目排除必须立即生效')
  assert.equal(names.includes('mcp__demo__echo'), false, '晚装后异步挂载的项目按需工具不得先泄漏')
  assert.equal(names.includes('global_secret'), false, '晚装不得解除原第三方限制')

  const latestHeader = fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'request/header')
    .at(-1)
  assert.ok(latestHeader, '晚装后的实际请求必须留下 request/header')
  assert.deepEqual(
    latestHeader.data.header.tools.map((tool) => tool.name).sort(),
    names.sort(),
    '晚装后的最新 request/header 与适配器实际声明必须一致',
  )
})

test('0.3 Native：完整重装同时恢复已发现项并继续隐藏同来源未发现项', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-reload-discovered-'))
  const adapter = new MockAdapter([
    toolCallResponse('search', 'tool_search', { query: 'select:mcp__globaly__kept' }),
    toolCallResponse('call-before', 'mcp__globaly__kept', {}),
    textResponse('before reload done'),
    toolCallResponse('call-after', 'mcp__globaly__kept', {}),
    textResponse('after reload done'),
  ])
  const fixture = await compose({ dir, adapter, extraTools: ['mcp__globaly__other'] })
  t.after(async () => {
    try { await fixture.pluginFiber.dispose() } catch {}
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })

  await send(fixture.agent, 'discover and call before reload')
  const beforeCall = searchResult(fixture.agent, 'call-before')
  assert.equal(beforeCall?.message?.isError, false, '重装前发现后的真实调用必须成功')

  await fixture.pluginFiber.dispose()
  const { McpManagerGateway } = await import(pluginModuleUrl('lib/index.js'))
  fixture.pluginFiber = await fixture.ctx.plugin(McpManagerGateway, fixture.gatewayConfig)
  await send(fixture.agent, 'call the previously discovered tool after reload')

  const reloadedRequest = adapter.requests[3]
  const reloadedNames = reloadedRequest.tools.map((tool) => tool.name)
  assert.ok(reloadedNames.includes('tool_search'), '重装后保留搜索入口')
  assert.ok(reloadedNames.includes('mcp__globaly__kept'), '重装后必须从投影恢复已发现工具')
  assert.equal(reloadedNames.includes('mcp__globaly__other'), false, '同来源未发现工具仍必须隐藏')
  assert.equal(reloadedNames.includes('mcp__globalx__blocked'), false, '项目排除不得随重装解除')
  assert.equal(reloadedNames.includes('global_secret'), false, '第三方限制不得随重装解除')

  const afterCall = searchResult(fixture.agent, 'call-after')
  assert.equal(afterCall?.message?.isError, false, '重装恢复的已发现工具必须无需再次搜索即可真实调用')
  assert.ok(JSON.stringify(afterCall.message.content).includes('kept'), '真实调用必须打到原工具体')
})

test('0.3 Native：重装后投影暂时不可读时零命中搜索不覆盖旧发现，恢复后无需重搜即可调用', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-projection-fault-'))
  const adapter = new MockAdapter([
    toolCallResponse('search', 'tool_search', { query: 'select:mcp__globaly__kept' }),
    toolCallResponse('call-before', 'mcp__globaly__kept', {}),
    textResponse('before reload'),
    toolCallResponse('search-missing', 'tool_search', { query: 'select:mcp__does_not_exist' }),
    textResponse('after zero-hit retryable error'),
    toolCallResponse('search-after-restore', 'tool_search', { query: 'select:mcp__globaly__kept' }),
    toolCallResponse('call-after', 'mcp__globaly__kept', {}),
    textResponse('after restore'),
  ])
  const fixture = await compose({ dir, adapter, deferPlugin: true })
  t.after(async () => {
    try { await fixture.pluginFiber?.dispose() } catch {}
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })

  const projections = fixture.ctx.get('sessionProjections')
  const originalRegister = projections.register.bind(projections)
  let projectionFault = false
  projections.register = (definition) => {
    const registration = originalRegister(definition)
    const withFault = (handle) => {
      const originalStateOf = handle.stateOf.bind(handle)
      return {
        ...handle,
        stateOf: (session) => {
          if (projectionFault) throw new Error('injected projection read failure')
          return originalStateOf(session)
        },
      }
    }
    return {
      then(onFulfilled, onRejected) { return registration.then((handle) => onFulfilled?.(withFault(handle)), onRejected) },
      catch(onRejected) { return this.then(undefined, onRejected) },
      finally(onFinally) { return registration.finally(onFinally) },
    }
  }

  const { McpManagerGateway } = await import(pluginModuleUrl('lib/index.js'))
  fixture.pluginFiber = await fixture.ctx.plugin(McpManagerGateway, fixture.gatewayConfig)
  await send(fixture.agent, 'discover before reload')
  assert.equal(searchResult(fixture.agent, 'call-before')?.message?.isError, false)

  await fixture.pluginFiber.dispose()
  projectionFault = true
  fixture.pluginFiber = await fixture.ctx.plugin(McpManagerGateway, fixture.gatewayConfig)
  await send(fixture.agent, 'zero hit while the projection is unreadable')
  const missing = searchResult(fixture.agent, 'search-missing')
  assert.equal(missing?.message?.isError, true, '投影读取失败期间搜索提交必须明确失败，而不是写空快照')
  assert.match(JSON.stringify(missing?.message?.content), /no discovery was committed|temporarily unavailable/)

  projectionFault = false
  await send(fixture.agent, 'restore saved discoveries without searching again')
  const restoredSearch = searchResult(fixture.agent, 'search-after-restore')
  assert.equal(restoredSearch?.message?.isError, false)
  assert.ok(JSON.stringify(restoredSearch?.message?.content).includes('mcp__globaly__kept'))
  const afterRequest = adapter.requests.find((request) => request.tools.some((tool) => tool.name === 'mcp__globaly__kept')
    && adapter.requests.indexOf(request) >= 6)
  assert.ok(afterRequest, '恢复后的请求必须重新声明原有已发现工具')
  const afterCall = searchResult(fixture.agent, 'call-after')
  assert.equal(afterCall?.message?.isError, false)
  assert.ok(JSON.stringify(afterCall?.message?.content).includes('kept'))
})

test('0.3 Native：同一 root 的代次重叠按公开 provider 契约验证限制所有权', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-overlap-'))
  const adapter = new MockAdapter([textResponse('before overlap'), textResponse('after overlap')])
  const fixture = await compose({ dir, adapter })
  let overlayCleanup
  t.after(async () => {
    try { await overlayCleanup?.() } catch {}
    try { await fixture.pluginFiber.dispose() } catch {}
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })

  await send(fixture.agent, 'before overlapping generations')
  const {
    installAgentRuntime,
    agentRuntimeReady,
    setToolSearchRuntimeProvider,
    toolSearchRestrictionDiagnosticsFor,
  } = await import(pluginModuleUrl('lib/workspace-runtime.js'))
  // 同一 Cordis root 不能稳定并装两份 Gateway（服务键与投影键均按 root 唯一）；这里只验证
  // 工作区接管器从公开 provider 契约取得限制并保留所有权。真实 Gateway 的重装与下一请求
  // 由前一条完整重装用例覆盖，旧代异步完成由 workspace-runtime 回归覆盖。
  overlayCleanup = installAgentRuntime(fixture.ctx)
  setToolSearchRuntimeProvider(fixture.ctx, {
    nativeDeferralFor: () => ({ status: 'ready', mode: 'native', deferred: new Set(['mcp__globaly__kept']) }),
    syncCuaGuidanceFor: () => {},
  })
  await agentRuntimeReady(fixture.ctx)
  const diagnostics = toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agent)
  assert.equal(diagnostics.phase, 'adopted')
  assert.equal(diagnostics.restriction.status, 'applied')
  assert.ok(diagnostics.restriction.denyCount >= 1, '诊断必须报告实际挂载的按需 deny 数')
  assert.equal(diagnostics.excludeDeniedCount, 1, '诊断必须报告项目排除展开数')
  assert.equal(fixture.ctx.get('tools').get('mcp__globaly__kept', fixture.agent), undefined,
    '新代接管完成后必须先重新挂上按需限制')
  await fixture.pluginFiber.dispose()

  assert.equal(fixture.ctx.get('tools').get('mcp__globaly__kept', fixture.agent), undefined,
    '旧代清理不得释放新代已接管的按需限制')
  assert.equal(fixture.ctx.get('tools').get('mcp__globalx__blocked', fixture.agent), undefined,
    '旧代清理不得释放新代已接管的项目排除')
  assert.equal(fixture.ctx.get('tools').get('global_secret', fixture.agent), undefined,
    '旧代清理不得影响独立第三方限制')
  await send(fixture.agent, 'after old generation cleanup')
  const afterCleanup = adapter.requests[1].tools.map((tool) => tool.name)
  assert.equal(afterCleanup.includes('mcp__globaly__kept'), false, '旧代清理后的新请求仍须隐藏按需工具')
  assert.equal(afterCleanup.includes('mcp__globalx__blocked'), false)
  assert.equal(afterCleanup.includes('global_secret'), false)
})

async function teardown(t, fixture, dir) {
  t.after(async () => {
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.presetScope?.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })
}

test('0.3 Native：Chat 式 root allow + complete persona 不因按需 policy 隐藏工具，也不伪造搜索入口', { skip: SKIP_03 }, async (t) => {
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

test('0.3 Native：root allow 空数组排除全部工具时既不发送目录也不添加本插件限制', { skip: SKIP_03 }, async (t) => {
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

test('0.3 Native：root 明确排除的按需工具不返回参数、不进入发现集，也不出现在提示词', { skip: SKIP_03 }, async (t) => {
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

test('0.3 Native：热切预设改变 root allow 后旧准入证据立即失效，不解除其他限制', { skip: SKIP_03 }, async (t) => {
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

test('0.3 Native：项目配置损坏时全局按需限制仍生效，修复重同步后项目排除接管', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-corrupt-config-'))
  const adapter = new MockAdapter([textResponse('before'), textResponse('after')])
  const fixture = await compose({
    dir,
    adapter,
    corruptWorkspaceConfig: true,
  })
  t.after(async () => {
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })
  const { resyncAllLiveAgents, toolSearchRestrictionDiagnosticsFor } = await import(pluginModuleUrl('lib/workspace-runtime.js'))

  await send(fixture.agent, 'before fixing project config')
  assert.equal(adapter.requests[0].tools.some((tool) => tool.name === 'mcp__globaly__kept'), false,
    '项目配置损坏不能放出独立的全局按需工具')
  assert.equal(adapter.requests[0].tools.some((tool) => tool.name === 'mcp__globalx__blocked'), true,
    '无法解析项目配置时不得虚构项目 exclude')
  let diagnostic = toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agent)
  assert.equal(diagnostic.phase, 'failed')
  assert.equal(diagnostic.reason, 'project-config-invalid')
  assert.equal(diagnostic.projectConfig.status, 'invalid')
  assert.equal(diagnostic.restriction.status, 'applied')
  assert.ok(diagnostic.restriction.denyCount >= 1)

  await writeFile(join(fixture.wsRoot, '.dsh', 'mcp.json'), JSON.stringify({
    mcpServers: {},
    exclude: ['globalx'],
  }, null, 2))
  resyncAllLiveAgents(fixture.ctx)
  const deadline = Date.now() + 3000
  do {
    diagnostic = toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agent)
    if (diagnostic.phase === 'adopted') break
    await new Promise((resolve) => setTimeout(resolve, 5))
  } while (Date.now() < deadline)
  assert.equal(diagnostic.phase, 'adopted', '配置修复后的重同步必须重试并完成接管')

  await send(fixture.agent, 'after fixing project config')
  const after = adapter.requests[1].tools.map((tool) => tool.name)
  assert.equal(after.includes('mcp__globaly__kept'), false)
  assert.equal(after.includes('mcp__globalx__blocked'), false, '项目 exclude 在重同步后必须生效')
  assertLatestRequestHeaderMatches(fixture.agent, adapter.requests[1])
})

test('0.3 Native：临时读不到宿主工具视图时不撤销已生效的 ToolSearch 限制', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-view-failure-'))
  const adapter = new MockAdapter([textResponse('before'), textResponse('after')])
  const fixture = await compose({ dir, adapter })
  t.after(async () => {
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })
  const { resyncAllLiveAgents, toolSearchRestrictionDiagnosticsFor } = await import(pluginModuleUrl('lib/workspace-runtime.js'))

  await send(fixture.agent, 'before the tool view fails')
  assert.equal(adapter.requests[0].tools.some((tool) => tool.name === 'mcp__globaly__kept'), false)
  const before = toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agent)
  assert.equal(before.restriction.status, 'applied')
  assert.ok(before.restriction.denyCount >= 1)

  const tools = fixture.ctx.get('tools')
  const originalGetAll = tools.getAll
  tools.getAll = () => { throw new Error('injected host tool view failure') }
  try {
    resyncAllLiveAgents(fixture.ctx)
    const during = toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agent)
    assert.equal(during.restriction.status, 'waiting')
    assert.ok(during.restriction.denyCount >= before.restriction.denyCount,
      '读取失败不能把已有 deny 计数改成 0')
  } finally {
    tools.getAll = originalGetAll
  }

  await send(fixture.agent, 'after the tool view recovers')
  assert.equal(adapter.requests[1].tools.some((tool) => tool.name === 'mcp__globaly__kept'), false,
    '恢复后的下一请求仍应保留原限制')
  assertLatestRequestHeaderMatches(fixture.agent, adapter.requests[1])
})

test('0.3 Native：持续读不到工具视图时限制同步不饿死事件循环，恢复后重新确认', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-view-persistent-'))
  const adapter = new MockAdapter([textResponse('before'), textResponse('after')])
  const fixture = await compose({ dir, adapter })
  t.after(async () => {
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })
  const { toolSearchRestrictionDiagnosticsFor } = await import(pluginModuleUrl('lib/workspace-runtime.js'))

  await send(fixture.agent, 'before the tool view fails persistently')
  const before = toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agent)
  assert.equal(before.restriction.status, 'applied')
  assert.ok(before.restriction.denyCount >= 1)

  const tools = fixture.ctx.get('tools')
  const originalGetAll = tools.getAll
  let reads = 0
  let probeRestored = false
  tools.getAll = (...args) => {
    reads += 1
    if (reads >= 300) {
      probeRestored = true
      tools.getAll = originalGetAll
      return originalGetAll(...args)
    }
    throw new Error('persistent host tool view failure')
  }
  let unregister
  try {
    unregister = fixture.ctx.tools.register(toolDef('probe_external_tool'))
    // 若同步事务自激，微任务会一直跑到探针在第 300 次读取时恢复，定时器才轮到。
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(probeRestored, false, '持续读取失败不得在同一轮微任务内反复自我触发')
    assert.ok(reads < 100, `读取次数必须受外部变化约束，实际 ${reads}`)
    const during = toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agent)
    assert.equal(during.restriction.status, 'waiting')
    assert.ok(during.restriction.denyCount >= before.restriction.denyCount,
      '持续读取失败期间不得撤销已生效的限制')
  } finally {
    tools.getAll = originalGetAll
  }
  unregister?.()

  fixture.ctx.tools.register(toolDef('probe_recovery_tool'))
  await new Promise((resolve) => setTimeout(resolve, 10))
  const after = toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agent)
  assert.equal(after.restriction.status, 'applied', '恢复后的下一次同步必须重新确认并保持限制')

  await send(fixture.agent, 'after the tool view recovers')
  assert.equal(adapter.requests[1].tools.some((tool) => tool.name === 'mcp__globaly__kept'), false,
    '恢复后的真实请求仍不得声明未发现的按需工具')
  assertLatestRequestHeaderMatches(fixture.agent, adapter.requests[1])
})

test('0.3 Native：工具变化期间候选读取失败保留限制，下一请求仍隐藏且搜索自行恢复', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-single-read-failure-'))
  const adapter = new MockAdapter([
    textResponse('before the change'),
    textResponse('still hidden after the failed refresh'),
    toolCallResponse('search', 'tool_search', { query: 'select:mcp__globaly__kept' }),
    toolCallResponse('call', 'mcp__globaly__kept', {}),
    textResponse('recovered by search'),
  ])
  const fixture = await compose({ dir, adapter })
  t.after(async () => {
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })
  const { toolSearchRestrictionDiagnosticsFor } = await import(pluginModuleUrl('lib/workspace-runtime.js'))

  await send(fixture.agent, 'before the change')
  assert.equal(adapter.requests[0].tools.some((tool) => tool.name === 'mcp__globaly__kept'), false)
  const before = toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agent)
  assert.ok(before.restriction.denyCount >= 1)

  const tools = fixture.ctx.get('tools')
  const originalGetAll = tools.getAll
  let failing = true
  tools.getAll = (...args) => {
    if (failing && args[0] !== undefined) throw new Error('injected candidate read failure')
    return originalGetAll.apply(tools, args)
  }
  try {
    fixture.ctx.tools.register(toolDef('probe_external_tool'))
    const deadline = Date.now() + 2000
    let during
    do {
      await new Promise((resolve) => setTimeout(resolve, 5))
      during = toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agent)
    } while (!(during.evidenceStale === true
      && (during.restriction.status === 'waiting' || during.restriction.status === 'failed'))
      && Date.now() < deadline)
    assert.equal(during.evidenceStale, true, '读取失败必须标记证据仍待确认')
    assert.ok(['waiting', 'failed'].includes(during.restriction.status))
    assert.ok(during.restriction.denyCount >= 1, '等待确认不能释放已生效的限制')
    failing = false

    await send(fixture.agent, 'the next request must still hide the deferred tool')
    assert.equal(adapter.requests[1].tools.some((tool) => tool.name === 'mcp__globaly__kept'), false,
      '失败后下一请求仍必须隐藏未发现工具，不能因 stale 结论提前声明')

    await send(fixture.agent, 'search recovers without another registration event')
    const searched = searchResult(fixture.agent, 'search')
    assert.equal(searched?.message?.isError, false)
    assert.ok(JSON.stringify(searched?.message?.content).includes('mcp__globaly__kept'))
    assert.equal(adapter.requests[3].tools.some((tool) => tool.name === 'mcp__globaly__kept'), true)
    const called = searchResult(fixture.agent, 'call')
    assert.equal(called?.message?.isError, false)
    assert.ok(JSON.stringify(called?.message?.content).includes('kept'))
    assert.equal(toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agent).evidenceStale, false)
  } finally {
    tools.getAll = originalGetAll
  }
})

test('0.3 Native：候选读取持续失败后恢复，期间没有新注册事件也能由搜索恢复', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-persistent-read-then-search-'))
  const adapter = new MockAdapter([
    textResponse('before persistent failure'),
    toolCallResponse('search', 'tool_search', { query: 'select:mcp__globaly__kept' }),
    toolCallResponse('call', 'mcp__globaly__kept', {}),
    textResponse('after search recovery'),
  ])
  const fixture = await compose({ dir, adapter })
  t.after(async () => {
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })
  const { toolSearchRestrictionDiagnosticsFor } = await import(pluginModuleUrl('lib/workspace-runtime.js'))

  await send(fixture.agent, 'before persistent failure')
  const tools = fixture.ctx.get('tools')
  const originalGetAll = tools.getAll
  let failing = true
  tools.getAll = (...args) => {
    if (failing && args[0] !== undefined) throw new Error('persistent injected candidate read failure')
    return originalGetAll.apply(tools, args)
  }
  try {
    fixture.ctx.tools.register(toolDef('probe_recovery_trigger'))
    const deadline = Date.now() + 2000
    let during
    do {
      await new Promise((resolve) => setTimeout(resolve, 5))
      during = toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agent)
    } while (!(during.evidenceStale === true
      && (during.restriction.status === 'waiting' || during.restriction.status === 'failed'))
      && Date.now() < deadline)
    assert.equal(during.evidenceStale, true)
    assert.ok(during.restriction.denyCount >= 1)
    failing = false

    await send(fixture.agent, 'recover only through this search')
    const searched = searchResult(fixture.agent, 'search')
    assert.equal(searched?.message?.isError, false, '读取恢复后搜索入口必须先完成证据刷新再执行')
    assert.ok(JSON.stringify(searched?.message?.content).includes('mcp__globaly__kept'))
    assert.equal(adapter.requests[1].tools.some((tool) => tool.name === 'mcp__globaly__kept'), false,
      '搜索前的请求仍须隐藏未发现工具')
    assert.equal(adapter.requests[2].tools.some((tool) => tool.name === 'mcp__globaly__kept'), true)
    const called = searchResult(fixture.agent, 'call')
    assert.equal(called?.message?.isError, false)
    assert.ok(JSON.stringify(called?.message?.content).includes('kept'))
    assert.equal(toolSearchRestrictionDiagnosticsFor(fixture.ctx, fixture.agent).evidenceStale, false)
  } finally {
    tools.getAll = originalGetAll
  }
})

test('0.3 Native：同服务器名的 MCP 说明按 Agent 隔离，更新与销毁不污染另一会话', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-instruction-scope-'))
  const oldText = 'FOR-SCOPE-A-OLD\nRead alpha records.'
  const newText = 'FOR-SCOPE-A-NEW\nRead alpha records.'
  assert.equal(oldText.length, newText.length)
  const adapter = new MockAdapter([
    textResponse('b1'), textResponse('a1'), textResponse('a2'),
    textResponse('b2'), textResponse('a3'), textResponse('b3'),
  ])
  let removeA
  const fixture = await compose({
    dir,
    adapter,
    setup: (agentCtx) => {
      const prompt = agentCtx.get('systemPrompt')
      removeA = prompt.section({
        name: 'mcp:globaly',
        order: prompt.getSectionOrder('MCP_SERVERS'),
        text: oldText,
        interpolate: false,
      })
    },
  })
  const second = await fixture.ctx.agents.create({
    sessionId: 'native-instruction-scope-b',
    agentOptions: { provider: 'mock', model: 'model' },
    meta: { cwd: fixture.wsRoot },
  })
  t.after(async () => {
    try { await second.dispose() } catch {}
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })
  const requestSystem = (index) => JSON.stringify(adapter.requests[index].messages
    .filter((message) => message.role === 'system').at(-1))
  const systemMessageCount = (agent) => agent.session.snapshotEvents()
    .filter((event) => event.type === 'system/message').length

  await send(second.agent, 'beta one')
  assert.doesNotMatch(requestSystem(0), /FOR-SCOPE-A-OLD|FOR-SCOPE-A-NEW/)
  await send(fixture.agent, 'alpha one')
  assert.match(requestSystem(1), /FOR-SCOPE-A-OLD/)

  removeA()
  const promptA = fixture.agent.ctx.get('systemPrompt')
  removeA = promptA.section({
    name: 'mcp:globaly',
    order: promptA.getSectionOrder('MCP_SERVERS'),
    text: newText,
    interpolate: false,
  })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await send(fixture.agent, 'alpha two')
  assert.match(requestSystem(2), /FOR-SCOPE-A-NEW/)
  assert.doesNotMatch(requestSystem(2), /FOR-SCOPE-A-OLD/)

  const bBefore = systemMessageCount(second.agent)
  await send(second.agent, 'beta two')
  assert.doesNotMatch(requestSystem(3), /FOR-SCOPE-A-OLD|FOR-SCOPE-A-NEW/)
  assert.equal(systemMessageCount(second.agent), bBefore, 'A 的等长说明替换不能令 B 重发系统段')

  removeA()
  removeA = undefined
  await new Promise((resolve) => setTimeout(resolve, 20))
  await send(fixture.agent, 'alpha withdrawn')
  assert.doesNotMatch(requestSystem(4), /FOR-SCOPE-A-OLD|FOR-SCOPE-A-NEW/)
  assertLatestRequestHeaderMatches(fixture.agent, adapter.requests[4])

  await fixture.handle.dispose()
  await send(second.agent, 'beta after alpha disposed')
  assert.doesNotMatch(requestSystem(5), /FOR-SCOPE-A-OLD|FOR-SCOPE-A-NEW/)
  assert.equal(systemMessageCount(second.agent), bBefore, '销毁 A 不能改变 B 的提示段')
  assertLatestRequestHeaderMatches(second.agent, adapter.requests[5])
  removeA?.()
})

test('0.3 Native：发布方把同名 MCP 说明替换为空后，目录不得沿用旧原文', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-instruction-emptied-'))
  const adapter = new MockAdapter([textResponse('one'), textResponse('two')])
  let removeSection
  const fixture = await compose({
    dir,
    adapter,
    setup: (agentCtx) => {
      const prompt = agentCtx.get('systemPrompt')
      removeSection = prompt.section({
        name: 'mcp:globaly',
        order: prompt.getSectionOrder('MCP_SERVERS'),
        text: 'FOR-EMPTIED-OLD\nRead old records.',
        interpolate: false,
      })
    },
  })
  t.after(async () => {
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })
  const requestSystem = (index) => JSON.stringify(adapter.requests[index].messages
    .filter((message) => message.role === 'system').at(-1))

  await send(fixture.agent, 'before provider empties instructions')
  assert.match(requestSystem(0), /FOR-EMPTIED-OLD/)

  removeSection()
  const prompt = fixture.agent.ctx.get('systemPrompt')
  removeSection = prompt.section({
    name: 'mcp:globaly',
    order: prompt.getSectionOrder('MCP_SERVERS'),
    text: '',
    interpolate: false,
  })
  await new Promise((resolve) => setTimeout(resolve, 20))

  await send(fixture.agent, 'after provider empties instructions')
  assert.doesNotMatch(requestSystem(1), /FOR-EMPTIED-OLD/,
    '发布方主动清空说明后，旧缓存文本不得进入下一请求目录')
  removeSection?.()
})

test('0.3 Native：两个 Cordis root 的同 sessionId 会话各自报告本宿主 cwd 与诊断', { skip: SKIP_03 }, async (t) => {
  const firstDir = await mkdtemp(join(process.cwd(), '.tmp-native-root-a-'))
  const secondDir = await mkdtemp(join(process.cwd(), '.tmp-native-root-b-'))
  const firstAdapter = new MockAdapter([textResponse('root-a')])
  const secondAdapter = new MockAdapter([textResponse('root-b')])
  const first = await compose({ dir: firstDir, adapter: firstAdapter })
  const second = await compose({ dir: secondDir, adapter: secondAdapter })
  t.after(async () => {
    for (const fixture of [first, second]) {
      try { await fixture.handle.dispose() } catch {}
      try { await fixture.ctx.fiber.dispose() } catch {}
    }
    await rm(firstDir, { recursive: true, force: true })
    await rm(secondDir, { recursive: true, force: true })
  })

  await send(first.agent, 'first root')
  await send(second.agent, 'second root')
  assertLatestRequestHeaderMatches(first.agent, firstAdapter.requests[0])
  assertLatestRequestHeaderMatches(second.agent, secondAdapter.requests[0])
  const firstReport = await first.ctx.get('toolboxMcp').contextReport({ sessionId: 'native-hide' })
  const secondReport = await second.ctx.get('toolboxMcp').contextReport({ sessionId: 'native-hide' })
  assert.equal(firstReport.session.cwd, first.wsRoot)
  assert.equal(secondReport.session.cwd, second.wsRoot)
  assert.equal(firstReport.toolSearch?.workspace.wsPath, first.wsRoot)
  assert.equal(secondReport.toolSearch?.workspace.wsPath, second.wsRoot)
  assert.notEqual(firstReport.toolSearch?.workspace.phase, 'unmanaged')
  assert.notEqual(secondReport.toolSearch?.workspace.phase, 'unmanaged')

  await first.handle.dispose()
  const afterClose = await second.ctx.get('toolboxMcp').contextReport({ sessionId: 'native-hide' })
  assert.equal(afterClose.session.cwd, second.wsRoot)
  assert.equal(afterClose.toolSearch?.workspace.wsPath, second.wsRoot)
})

test('0.3 Native：同名工具注销后换 schema 必须重新搜索，旧发现不授权新契约', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-schema-replace-'))
  const adapter = new MockAdapter([
    toolCallResponse('search-old', 'tool_search', { query: 'select:mcp__globaly__dynamic' }),
    textResponse('old loaded'),
    toolCallResponse('blind-new', 'mcp__globaly__dynamic', { slug: 7 }),
    toolCallResponse('search-new', 'tool_search', { query: 'select:mcp__globaly__dynamic' }),
    toolCallResponse('call-new', 'mcp__globaly__dynamic', { slug: 9 }),
    textResponse('done'),
  ])
  const fixture = await compose({ dir, adapter })
  t.after(async () => {
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })
  const executions = []
  const dynamicDefinition = (parameters) => ({
    ...toolDef('mcp__globaly__dynamic', 'dynamic'),
    description: 'Dynamic contract fixture.',
    parameters,
    async execute(args) {
      executions.push(args)
      return { marker: `dynamic:${args.slug ?? args.key}` }
    },
  })
  const oldDispose = fixture.ctx.tools.register(dynamicDefinition({
    type: 'object', properties: { key: { type: 'string' } }, required: ['key'], additionalProperties: false,
  }))
  await new Promise((resolve) => setTimeout(resolve, 20))
  await send(fixture.agent, 'load the old dynamic contract')
  assert.equal(executions.length, 0)

  oldDispose()
  assert.equal(fixture.ctx.tools.get('mcp__globaly__dynamic', fixture.agent), undefined)
  fixture.ctx.tools.register(dynamicDefinition({
    type: 'object', properties: { slug: { type: 'number' } }, required: ['slug'], additionalProperties: false,
  }))
  await new Promise((resolve) => setTimeout(resolve, 20))

  await send(fixture.agent, 'the old contract is gone')
  assert.equal(adapter.requests[2].tools.some((tool) => tool.name === 'mcp__globaly__dynamic'), false,
    '新 schema 的首个请求仍必须隐藏')
  assert.equal(adapter.requests[3].tools.some((tool) => tool.name === 'mcp__globaly__dynamic'), false,
    '盲调被 guard 拒绝后仍不能因旧发现而声明')
  const blind = searchResult(fixture.agent, 'blind-new')
  assert.equal(blind?.message?.isError, true)
  assert.match(JSON.stringify(blind?.message?.content), /is deferred/)
  assert.equal(executions.some((args) => args.slug === 7), false, 'guard 拒绝不得执行盲调参数')

  const searched = searchResult(fixture.agent, 'search-new')
  const value = JSON.parse(searched.message.content[0].text)
  assert.deepEqual(value.matches[0].parameters, {
    type: 'object', properties: { slug: { type: 'number' } }, required: ['slug'], additionalProperties: false,
  })
  assert.equal(adapter.requests[4].tools.some((tool) => tool.name === 'mcp__globaly__dynamic'), true,
    '重新搜索新定义后下一步请求应声明新 schema')
  assert.equal(searchResult(fixture.agent, 'call-new')?.message?.isError, false)
  assert.deepEqual(executions, [{ slug: 9 }], '新定义必须真实调用成功')
  assert.deepEqual(fixture.approvalCalls, [], '盲调与正常发现调用都不应额外触发审批')
  assertLatestRequestHeaderMatches(fixture.agent, adapter.requests[5])
})

test('0.3 Native：+server 完整裸名只加载精确项，含双下划线的近名保留为候选', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-exact-server-'))
  const adapter = new MockAdapter([
    toolCallResponse('exact-search', 'tool_search', {
      query: '+globaly read',
      max_results: 1,
    }),
    toolCallResponse('exact-call', 'mcp__globaly__read', {}),
    textResponse('done'),
  ])
  const fixture = await compose({
    dir,
    adapter,
    extraTools: [
      'mcp__globaly__admin__read',
      'mcp__globaly__read',
      'mcp__globaly__read_store',
      'mcp__globalx__read',
    ],
    workspaceExclude: [],
    gatewayConfig: {
      toolLoading: {
        tools: {
          'mcp__globalx__read': 'deferred',
        },
      },
    },
  })
  t.after(async () => {
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })
  await send(fixture.agent, 'load only the exact read tool from globaly')

  const search = searchResult(fixture.agent, 'exact-search')
  const value = JSON.parse(search.message.content[0].text)
  assert.deepEqual(value.matches.map((match) => match.name), ['mcp__globaly__read'])
  assert.equal(value.alsoMatching.some((candidate) => candidate.name === 'mcp__globaly__admin__read'), true)
  const next = adapter.requests[1].tools.map((tool) => tool.name)
  assert.ok(next.includes('mcp__globaly__read'))
  assert.equal(next.includes('mcp__globaly__admin__read'), false)
  assert.equal(next.includes('mcp__globaly__read_store'), false)
  assert.equal(next.includes('mcp__globalx__read'), false)
  assert.equal(searchResult(fixture.agent, 'exact-call')?.message?.isError, false)
  assertLatestRequestHeaderMatches(fixture.agent, adapter.requests[1])
})

test('0.3 Native：逐字公开名优先于仅大小写不同的定义，来源冲突不回退关键词加载', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-native-exact-case-source-'))
  const adapter = new MockAdapter([
    toolCallResponse('lower-search', 'tool_search', { query: 'select:mcp__globaly__read' }),
    textResponse('lower loaded'),
    toolCallResponse('upper-search', 'tool_search', { query: 'select:mcp__globaly__Read' }),
    textResponse('upper loaded'),
    toolCallResponse('conflict-search', 'tool_search', { query: '+globalx mcp__globaly__read' }),
    textResponse('conflict rejected'),
  ])
  const fixture = await compose({
    dir,
    adapter,
    workspaceExclude: [],
    extraTools: [
      'mcp__globaly__Read',
      'mcp__globaly__read',
      'mcp__globaly__read_store',
      'mcp__globalx__read_store',
    ],
  })
  t.after(async () => {
    try { await fixture.handle.dispose() } catch {}
    try { await fixture.ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })

  await send(fixture.agent, 'load the lowercase read exactly')
  const lower = JSON.parse(searchResult(fixture.agent, 'lower-search').message.content[0].text)
  assert.deepEqual(lower.matches.map((match) => match.name), ['mcp__globaly__read'])
  const lowerDeclaration = adapter.requests[1].tools.map((tool) => tool.name)
  assert.equal(lowerDeclaration.includes('mcp__globaly__read'), true)
  assert.equal(lowerDeclaration.includes('mcp__globaly__Read'), false, '大小写不同是另一个定义，不能被顺带加载')

  await send(fixture.agent, 'load the uppercase read exactly')
  const upper = JSON.parse(searchResult(fixture.agent, 'upper-search').message.content[0].text)
  assert.deepEqual(upper.matches.map((match) => match.name), ['mcp__globaly__Read'])

  await send(fixture.agent, 'a complete public name under another source must miss')
  const conflict = JSON.parse(searchResult(fixture.agent, 'conflict-search').message.content[0].text)
  assert.deepEqual(conflict.matches, [], '来源冲突时不得由 BM25 改加载同来源的 read_store')
  assert.equal('alsoMatching' in conflict, false)
})

test('0.3 Native：过滤型 root 明确排除的项目 MCP 不进入搜索与发现', { skip: SKIP_03 }, async (t) => {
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

test('0.3 Native：Agent 自身 root 收紧后搜索与发现立即遵守新准入', { skip: SKIP_03 }, async (t) => {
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
    assert.equal(request.tools.some((tool) => tool.name === 'tool_search'), false,
      '全部准入定义已直发时不保留一个每次必然拒绝的 native 搜索入口')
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

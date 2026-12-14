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
import test from 'node:test'
import { legSkipReason } from '../test-support/host-leg.mjs'

const checkout = fileURLToPath(new URL('..', import.meta.url))
const SKIP_03 = legSkipReason('0.3', '整条契约属于 0.3：per-agent tools.restrict 继承层隐藏、dsh-tool-registry-native 的注册声明与 0.3 AgentLoop 事件形状')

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

async function compose({ dir, adapter, setup }) {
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
  await writeFile(join(wsRoot, '.dsh', 'mcp.json'), JSON.stringify({
    mcpServers: {},
    exclude: ['globalx'],
  }, null, 2))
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
  ]) ctx.tools.register(definition)

  const approvalCalls = []
  ctx.provide('approval', { async request(req) { approvalCalls.push(req); return 'rejected' } })
  const preExec = []
  ctx.on('tools/pre-execute', (exec, next) => { preExec.push(exec.name); return next() })

  const { McpManagerGateway } = await import('../lib/index.js')
  await ctx.plugin(McpManagerGateway, {})
  ctx.llm.registerAdapter(['mock'], adapter)
  const otherRestricts = []
  const handle = await ctx.agents.create({
    sessionId: 'native-hide',
    agentOptions: { provider: 'mock', model: 'model' },
    meta: { cwd: wsRoot },
    setup: (agentCtx, agent) => {
      // 与 ToolSearch / workspace exclude 完全分离的第三方 restrict：发现流程不得解除它。
      otherRestricts.push(agentCtx.tools.restrict({ deny: ['global_secret'] }))
      setup?.(agentCtx, agent)
    },
  })
  return { ctx, wsRoot, patchPath, baseConfig, handle, agent: handle.agent, approvalCalls, preExec, warnings, otherRestricts }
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

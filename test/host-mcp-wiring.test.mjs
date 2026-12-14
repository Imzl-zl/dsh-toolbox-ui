// S3 硬回归：ctx.mcpManager（宿主管辖 MCP）接入全链路。
//   · 全局服务器名统一口径：项目 exclude 对宿主管辖 MCP 真生效；
//   · 同名项目 setDefer 不被误拒（全局 setDefer 仍拒）；
//   · import 预览/落盘与 installBuiltins 拦截宿主管辖同名冲突；
//   · serverDeferTable / 工具页分组识别宿主管辖服务器；
//   · getWorkspaceView 透传 host 摘要（含 error/absent）。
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
import { normalizePolicyConfig } from '../lib/tool-loading-policy.js'

const checkout = fileURLToPath(new URL('..', import.meta.url))
const SKIP_03 = legSkipReason('0.3', '宿主管辖 MCP（ctx.mcpManager）与真实 0.3 注册集合/AgentLoop 属于 0.3 契约；0.2.2 没有 dsh-mcp-manager/registry-native')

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

async function makeRealFixture(t, { adapter }) {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-host-wiring-'))
  const wsRoot = join(dir, 'workspace')
  await mkdir(join(wsRoot, '.dsh'), { recursive: true })
  await writeFile(join(wsRoot, '.dsh', 'mcp.json'), JSON.stringify({
    mcpServers: {},
    exclude: ['globalx', 'hostone'],
  }, null, 2))
  const [{ default: SessionStore }, { default: PersistedSessionDataService }, NativeRoot] = await Promise.all([
    import('@deepseek-ai/dsh-session-store'),
    import('@deepseek-ai/dsh-session-data-persisted'),
    import('@deepseek-ai/dsh-tool-registry-native'),
  ])
  const profileDir = join(dir, 'profile')
  const baseConfig = join(profileDir, 'cordis.yml')
  const patchPath = join(profileDir, 'cordis.patch.yml')
  await mkdir(profileDir, { recursive: true })
  await writeFile(baseConfig, '[]\n')
  await writeFile(patchPath, '[]\n')
  const ctx = new Context()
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
  const realEntries = ctx.loader.entries.bind(ctx.loader)
  const extraEntries = [
    { id: 'include', options: { id: 'include', name: 'cordis:include', config: { path: pathToFileURL(baseConfig).href } } },
    { options: { id: 'mcp-globalx', name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'globalx', transport: 'stdio', command: process.execPath, defer: false } } },
  ]
  ctx.loader.entries = () => [...realEntries(), ...extraEntries]
  for (const definition of [
    toolDef('mcp__globalx__a', 'blocked-global'),
    toolDef('mcp__hostone__echo', 'host-tool'),
    toolDef('host_resident', 'resident'),
  ]) ctx.tools.register(definition)
  ctx.provide('mcpManager', {
    list: () => [{ name: 'hostone', status: { state: 'connected', toolCount: 1 }, configured: true }],
  })
  ctx.provide('workspaceRegistry', { list: () => [{ path: wsRoot, title: 'proj-host' }] })
  const { McpManagerGateway } = await import('../lib/index.js')
  await ctx.plugin(McpManagerGateway, {})
  ctx.llm.registerAdapter(['mock'], adapter)
  const handle = await ctx.agents.create({
    sessionId: 'host-wiring',
    agentOptions: { provider: 'mock', model: 'model' },
    meta: { cwd: wsRoot },
  })
  t.after(async () => {
    try { await handle.dispose() } catch {}
    try { await ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })
  return { dir, wsRoot, ctx, manager: ctx.get('toolboxMcp'), agent: handle.agent }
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
  assert.equal(end.data.reason.kind, 'completed')
}

test('宿主管辖 MCP：项目 exclude 真生效，getWorkspaceView 带 host 摘要，工具页归属正确', { skip: SKIP_03 }, async (t) => {
  const adapter = new MockAdapter([
    toolCallResponse('callGlobal', 'mcp__globalx__a', {}),
    toolCallResponse('callHost', 'mcp__hostone__echo', {}),
    textResponse('done'),
  ])
  const fixture = await makeRealFixture(t, { adapter })
  await send(fixture.agent, 'try blocked tools')

  const firstTools = adapter.requests[0].tools.map((tool) => tool.name)
  assert.ok(firstTools.includes('host_resident'), '常驻工具必须可见')
  assert.equal(firstTools.includes('mcp__globalx__a'), false, '项目 exclude 的全局工具不得声明')
  assert.equal(firstTools.includes('mcp__hostone__echo'), false, '项目 exclude 的宿主管辖 MCP 工具必须真被 deny 掉（不能静默失效）')

  const events = () => fixture.agent.session.snapshotEvents()
  const resultOf = (callId) => events().filter((event) => event.type === 'tool/result' && event.data.message.toolCallId === callId).map((event) => event.data)[0]
  assert.equal(resultOf('callGlobal')?.message?.isError, true, '被 exclude 的全局工具不可调用')
  assert.equal(resultOf('callHost')?.message?.isError, true, '被 exclude 的宿主管辖工具不可调用')
  assert.equal(JSON.stringify(resultOf('callHost')?.message?.content).includes('host-tool'), false, '被拒绝调用不得打到工具体')

  // 工具页/归属：宿主管辖服务器进入全局服务器名表，工具不被静默丢弃且归属到 hostone。
  const loadingView = await fixture.manager.toolLoadingSettings()
  const hostRow = loadingView.tools.find((row) => row.name === 'mcp__hostone__echo')
  assert.ok(hostRow, '工具页必须列出宿主管辖 MCP 的工具（不能因未读 host 名而丢弃）')
  assert.equal(hostRow.owner, 'hostone', '宿主管辖 MCP 的工具必须按服务器分组')
  assert.equal(hostRow.kind, 'mcp')

  const view = await fixture.manager.getWorkspaceView({ wsPath: fixture.wsRoot })
  assert.deepEqual(view.host, { available: true, absent: false, error: null })
  const hostListed = view.global.find((server) => server.serverName === 'hostone')
  assert.ok(hostListed, '项目页全局列表必须含宿主管辖行')
  assert.equal(hostListed.origin, 'host')
  assert.equal(hostListed.excluded, true, '项目页对宿主管辖行的 exclude 标记必须与配置一致')
})

test('宿主管辖 MCP：同名项目 setDefer 不被误拒（全局仍拒），import/installBuiltins 拦截同名冲突', { skip: SKIP_03 }, async () => {
  const root = await mkdtemp(join(process.cwd(), '.tmp-host-wiring-rpc-'))
  try {
    const profileDir = join(root, 'profile')
    const wsRoot = join(root, 'workspace')
    await mkdir(profileDir, { recursive: true })
    await mkdir(join(wsRoot, '.dsh'), { recursive: true })
    const baseConfig = join(profileDir, 'cordis.yml')
    const patchPath = join(profileDir, 'cordis.patch.yml')
    await writeFile(baseConfig, '[]\n')
    await writeFile(patchPath, '[]\n')
    await writeFile(join(wsRoot, '.dsh', 'mcp.json'), JSON.stringify({
      mcpServers: { hostone: { command: 'node' } },
    }, null, 2))
    const entries = [{ id: 'include', options: { id: 'include', name: 'cordis:include', config: { path: pathToFileURL(baseConfig).href } } }]
    const group = {
      remove: async (id) => {
        const index = entries.findIndex((entry) => entry.options.id === id)
        if (index >= 0) entries.splice(index, 1)
      },
    }
    for (const entry of entries) entry.parent = group
    const hostManager = {
      list: () => [
        { name: 'hostone', status: { state: 'connected', toolCount: 1 }, configured: true },
        { name: 'exa', status: { state: 'connected', toolCount: 1 }, configured: true },
      ],
    }
    const ctx = {
      loader: {
        entries: () => entries,
        create: async (options) => {
          const entry = { options: { ...options }, parent: group, update: async (next) => { Object.assign(entry.options, next ?? {}) } }
          entries.push(entry)
          return options.id
        },
        remove: async (id) => group.remove(id),
      },
      tools: { schemas: () => [] },
      logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
      get(name) {
        if (name === 'mcpManager') return hostManager
        if (name === 'workspaceRegistry') return { list: () => [{ path: wsRoot, title: 'proj' }] }
        return undefined
      },
    }
    const { McpManagerGateway } = await import('../lib/index.js')
    const gateway = {
      ctx,
      globalToolLoading: normalizePolicyConfig(undefined),
      deferStateOf: () => ({ deferLocked: null, deferOverrides: 0 }),
    }
    const call = (method, payload) => McpManagerGateway.prototype[method].call(gateway, payload)

    // 同名项目 setDefer：写项目自己的 .dsh/mcp.json，不得被宿主同名守卫误拒。
    const projectDefer = await call('setDefer', { name: 'hostone', wsPath: wsRoot, defer: true })
    assert.equal(projectDefer.persisted, 'applied')
    const projectConfig = JSON.parse(await readFile(join(wsRoot, '.dsh', 'mcp.json'), 'utf8'))
    assert.equal(projectConfig.toolLoading.groups.hostone, 'deferred')
    // 全局 setDefer：宿主管辖且没有自有条目 → 仍应拒绝。
    await assert.rejects(
      () => call('setDefer', { name: 'hostone', defer: true }),
      (error) => error?.code === 'HOST_MANAGED_READ_ONLY',
    )

    // import 预览/落盘：宿主管辖的同名服务器必须作为冲突跳过并提示。
    const preview = await call('previewImport', { json: { mcpServers: {
      exa: { command: 'node' },
      fresh: { command: 'node' },
    } } })
    assert.deepEqual(preview.conflicts, ['exa'])
    assert.deepEqual(preview.added, ['fresh'])
    assert.equal(preview.updated.includes('exa'), false)
    assert.ok(preview.warnings.some((line) => line.includes('exa')), '跳过宿主管辖同名必须给出提示')

    // installBuiltins：命中宿主管辖同名（exa）的内置必须跳过并说明原因。
    const installed = await call('installBuiltins', { ids: ['exa', 'firecrawl'] })
    assert.deepEqual(installed.added, ['firecrawl'])
    assert.deepEqual(installed.blocked, ['exa'])
    assert.deepEqual(installed.skipped, ['exa'])
    assert.match(installed.note, /宿主管辖/)
    const patch = await readFile(patchPath, 'utf8')
    assert.match(patch, /serverName: firecrawl/)
    assert.doesNotMatch(patch, /serverName: exa\b/, '不得为宿主管辖同名写出冲突 Loader 条目')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

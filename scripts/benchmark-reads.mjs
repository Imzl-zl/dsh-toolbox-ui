#!/usr/bin/env node
// Narrow, local before/after benchmark. No model calls, downloads, profile changes or persistent caches.
// node scripts/benchmark-reads.mjs [--before-ref HEAD] [--samples 7]
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import Tools from '@deepseek-ai/dsh-tools'
import { McpManagerGateway } from '../lib/index.js'

const root = await realpath(join(dirname(fileURLToPath(import.meta.url)), '..'))
const flags = new Map()
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index]
  if (!['--before-ref', '--samples'].includes(key) || process.argv[index + 1] === undefined) throw new Error('Use --before-ref <ref> and/or --samples <positive integer>')
  flags.set(key, process.argv[index + 1])
}
const samples = Number(flags.get('--samples') ?? 7)
if (!Number.isSafeInteger(samples) || samples < 3 || samples > 30) throw new Error('samples must be an integer from 3 to 30')
const git = (...args) => {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 10000, maxBuffer: 8 * 1024 * 1024 })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr}`)
  return result.stdout
}
const beforeRef = git('rev-parse', '--verify', `${flags.get('--before-ref') ?? 'HEAD'}^{commit}`).trim()
assert.match(beforeRef, /^[0-9a-f]{40}$/)
const owned = await mkdtemp(join(root, '.tmp-read-benchmark-'))
const scopes = []
const summary = { node: process.version, beforeRef, samples, settings: [], context: [] }
const quantile = (list, fraction) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * fraction))]
const rounded = (value) => Number(value.toFixed(3))
async function compare(before, after, equivalent = (a, b) => assert.deepStrictEqual(a, b)) {
  const old = await before()
  const next = await after()
  equivalent(old, next)
  const times = [[], []]
  const calls = [before, after]
  for (let index = 0; index < samples + 2; index++) {
    for (const which of index % 2 ? [1, 0] : [0, 1]) {
      const start = performance.now()
      await calls[which]()
      if (index >= 2) times[which].push(performance.now() - start)
    }
  }
  const medians = times.map((time) => quantile(time, 0.5))
  return { equal: true, p50Ms: medians.map(rounded), p95Ms: times.map((time) => rounded(quantile(time, 0.95))), speedup: rounded(medians[0] / medians[1]) }
}
try {
  // Extract the committed sources, not a reimplementation of their decisions.
  for (const file of git('ls-tree', '-r', '--name-only', beforeRef, '--', 'lib', 'package.json').trim().split('\n')) {
    assert.ok(file === 'package.json' || file.startsWith('lib/'))
    const target = join(owned, file)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, git('show', `${beforeRef}:${file}`))
  }
  const { McpManagerGateway: Original } = await import(pathToFileURL(join(owned, 'lib', 'index.js')).href)
  const require = createRequire(import.meta.url)
  const toolsRequire = createRequire(require.resolve('@deepseek-ai/dsh-tools'))
  const { default: SystemPrompt } = await import(pathToFileURL(toolsRequire.resolve('@deepseek-ai/dsh-system-prompt')).href)
  const host = new Context()
  host.provide('loader', { import: async (name) => import(pathToFileURL(require.resolve(name)).href) })
  await host.plugin(SystemPrompt)
  await host.plugin(Tools)
  const service = host.get('tools')
  const entries = []
  const agents = []
  const names = []
  const workspace = join(owned, 'workspace')
  await mkdir(join(workspace, '.dsh'), { recursive: true })
  const parameters = { type: 'object', additionalProperties: false, properties: Object.fromEntries(['query', 'order', 'format', 'cursor'].map((key) => [key, { type: 'string', description: `Fixture ${key}` }])) }
  const output = { schema: { type: 'object', additionalProperties: true }, render: () => [] }
  for (let server = 0; server < 20; server++) {
    const agent = { session: { header: { cwd: workspace } } }
    const scope = await new Promise((done) => host.inject(['tools'], (toolCtx) => done(createScope(toolCtx, agent))))
    scopes.push(scope)
    agent.ctx = scope.ctx
    agents.push(agent)
    const tools = scope.ctx.tools
    // Explicit scope identity, like the production entry/agent views; use the real registry.
    entries.push({ options: { name: '@deepseek-ai/dsh-mcp-client', config: { serverName: `srv${server}`, defer: [false, true, undefined][server % 3] } }, fiber: { ctx: { tools, scopeIdentity: agent } } })
    // Entry view must use the same registered scope identity as the agent.
    entries.at(-1).fiber.ctx = agent
    agent.tools = tools
    for (let index = 0; index < 35; index++) {
      const name = `mcp__srv${server}__tool_${index}`
      names.push(name)
      tools.register({ name, description: `Fixture ${index}`, parameters, output, execute: async () => ({}) })
    }
  }
  let loaderReads = 0
  const ctx = { tools: service, loader: { entries: () => { loaderReads++; return entries } }, get: (name) => name === 'workspaceRegistry' ? { list: () => [{ path: workspace }] } : undefined }
  const build = (Type) => {
    const gateway = { ctx, liveAgents: [], toolSearchRuntime: { settings: { toolName: 'tool_search' } }, collectAvailableTools: Type.prototype.collectAvailableTools }
    let policies = 0
    gateway.loadingPolicy = (...args) => { policies++; return Type.prototype.loadingPolicy.call(gateway, ...args) }
    gateway.counts = () => ({ loaderReads, policies })
    gateway.reset = () => { loaderReads = 0; policies = 0 }
    return gateway
  }
  const old = build(Original)
  const next = build(McpManagerGateway)
  for (const [overrides, members] of [[0, 0], [140, 350], [700, 700]]) {
    const policy = { mode: 'recommended', groups: { srv1: 'deferred' }, tools: Object.fromEntries(names.slice(0, overrides).map((name, index) => [name, index % 2 ? 'resident' : 'deferred'])) }
    const groups = members ? { readers: { tools: names.slice(0, members), policy: 'resident' } } : {}
    for (const self of [old, next]) Object.assign(self, { globalToolLoading: policy, customGroups: groups })
    const before = () => Original.prototype.toolLoadingSettings.call(old)
    const after = () => McpManagerGateway.prototype.toolLoadingSettings.call(next)
    old.reset(); const beforeView = await before(); const beforeCounts = old.counts()
    next.reset(); const afterView = await after(); const afterCounts = next.counts()
    assert.equal(beforeView.tools.length, 700)
    assert.deepStrictEqual(beforeView, afterView)
    summary.settings.push({ scope: 'global', tools: 700, servers: 20, overrides, members, counts: [beforeCounts, afterCounts], ...await compare(before, after) })
  }
  for (const self of [old, next]) self.liveAgents = agents
  for (const overrides of [0, 140, 700]) {
    await writeFile(join(workspace, '.dsh', 'mcp.json'), JSON.stringify({ mcpServers: {}, toolLoading: { tools: Object.fromEntries(names.slice(0, overrides).map((name, index) => [name, index % 2 ? 'deferred' : 'resident'])) } }))
    const before = () => Original.prototype.workspaceToolLoading.call(old, { wsPath: workspace })
    const after = () => McpManagerGateway.prototype.workspaceToolLoading.call(next, { wsPath: workspace })
    const result = await compare(before, after, (a, b) => { assert.equal(a.tools.length, 700); assert.deepStrictEqual(a, b) })
    summary.settings.push({ scope: 'workspace', tools: 700, servers: 20, overrides, members: 700, ...result })
  }

  // Synthetic event workload through the actual contextReport entry; not a provider latency benchmark.
  const sessions = ['a', 'b'].map((id) => {
    const events = []
    const add = (type, data) => events.push({ seq: events.length + 1, time: events.length + 1, type, data })
    add('session/title', { title: id })
    for (let turn = 1; turn <= 200; turn++) {
      add('turn/start', { turn })
      add('request/header', { header: { tools: [{ name: 'read' }] } })
      add('user/message', { message: { role: 'user', content: [{ type: 'text', text: `question ${turn}` }] } })
      add('assistant/message', { turn, usage: { inputTokens: 1000 + turn, cacheReadTokens: 500, outputTokens: 30 }, message: { role: 'assistant', content: [{ type: 'text', text: `reply ${turn}` }] } })
      if (turn % 5 === 0) {
        const callId = `s${turn}`
        add('tool/call', { callId, name: 'tool_search', arguments: '{"query":"select:read"}' })
        add('tool/result', { message: { role: 'tool', toolCallId: callId, content: [{ type: 'text', text: 'fixture receipt' }] } })
      }
      add('turn/end', { turn })
    }
    return { id, header: { cwd: `/fixture/${id}` }, snapshotEvents: () => events, requestHeader: () => ({ tools: [{ name: 'read' }] }), requestContext: () => ({ contextWindow: 8192 }) }
  })
  let measures = 0
  const contextServices = { sessions: { list: () => sessions }, tokenMeter: { measure: () => { measures++; return null }, contextPressure: () => ({ pressureTokens: 1700, contextWindow: 8192 }) } }
  const manager = { ctx: { get: (name) => contextServices[name] }, catalogFacts: () => ({ budget: null, deferredServers: [], lastAssembly: null }) }
  const normalize = (report) => ({ ...report, at: 0 })
  for (const payload of [{}, { view: 'auto' }, { sessionId: 'b' }]) {
    const before = () => Original.prototype.contextReport.call(manager, payload)
    const after = () => McpManagerGateway.prototype.contextReport.call(manager, payload)
    measures = 0; const a = await before(); const beforeMeasures = measures
    measures = 0; const b = await after(); const afterMeasures = measures
    const auto = payload.view === 'auto'
    const equivalent = auto ? (a, b) => { assert.deepStrictEqual(a.sessions, b.sessions); assert.equal(b.view, 'overview') } : (a, b) => assert.deepStrictEqual(normalize(a), normalize(b))
    equivalent(a, b)
    summary.context.push({ payload, eventsPerSession: sessions[0].snapshotEvents().length, measureCalls: [beforeMeasures, afterMeasures], bytes: [Buffer.byteLength(JSON.stringify(a)), Buffer.byteLength(JSON.stringify(b))], ...await compare(before, after, equivalent) })
  }
  console.log(JSON.stringify(summary, null, 2))
} finally {
  for (const scope of scopes) await scope.dispose()
  const target = resolve(owned)
  assert.equal(dirname(target), root)
  assert.ok(basename(target).startsWith('.tmp-read-benchmark-'))
  console.error(`Cleanup verified owned temporary directory: ${target}`)
  await rm(target, { recursive: true, force: true })
}

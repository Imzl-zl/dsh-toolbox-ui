// W1：目录 → MCP 列表 → 项目投射 → 完整 schema → 真实调用（随机 nonce）→ 撤销。
//
// 全部走 0.3 的公开面：
//   · 目录：lib/tool-catalog.js 自建独立 scope + Native root，按 viewer 作用域读定义；
//   · 连接：真 dsh-mcp-client 挂在自有 scope 上（与 workspace-runtime 同一条路径）；
//   · 投射：把**同一个定义对象**注册进 Agent 作用域（身份相等是 ToolStep/PTC 的判据）；
//   · 调用：`ctx.tools.execute()` 真跑 stdio fixture（不 mock 内部模块）；
//   · 撤销：连接 scope 释放后，目录与 Agent 层都不再有这台服务器的工具。
//
// 第二条（malformed schema 必须经**宿主投影器**失败）只用到 dsh-tools 的 lossless 投影，
// 两代同名同义，所以它两条腿都跑；第一条要注册集合读面与 0.3 的调用错误形状，按腿归 0.3。
// 0.2.2 上不存在的包一律在**用例体内/按腿的 compose 里** import：模块级静态 import 会让
// 那条腿在加载期 ERR_MODULE_NOT_FOUND，连"带理由 skip"都做不到。
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'

import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { createScope } from '@deepseek-ai/dsh-scope'
import { HOST_LEG, legSkipReason } from '../test-support/host-leg.mjs'
import { toolCatalogFor } from '../lib/tool-catalog.js'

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
      send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'catalog-fixture', version: '1.0.0' } } })
    } else if (message.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: message.id, result: { tools: [
        { name: 'echo', description: 'echo:' + marker, inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false } },
      ] } })
    } else if (message.method === 'tools/call') {
      send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: marker + ':' + String(message.params.arguments?.text ?? '') }] } })
    } else if (message.id !== undefined) {
      send({ jsonrpc: '2.0', id: message.id, result: {} })
    }
  }
})
`

async function compose() {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  if (HOST_LEG === '0.3') {
    // 0.3 的 SystemPrompt 注入 `sessionProjections` ← `sessionData`（0.2.2 的 SystemPrompt 没有注入）。
    // 这三个包在 0.2.2 线上不存在，所以只在 0.3 这一支里 import。
    const [
      { default: SessionStore },
      { default: PersistedSessionDataService },
      { default: SessionProjectionRegistry },
      NativeRoot,
    ] = await Promise.all([
      import('@deepseek-ai/dsh-session-store'),
      import('@deepseek-ai/dsh-session-data-persisted'),
      import('@deepseek-ai/dsh-session-projection'),
      import('@deepseek-ai/dsh-tool-registry-native'),
    ])
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeRoot)
  } else {
    await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
    await ctx.plugin(ToolRuntime)
  }
  // 真 Loader：目录必须用宿主那一份 dsh-scope / dsh-tools（scope key 是模块实例私有的 symbol）。
  ctx.baseUrl = pathToFileURL(join(checkout, 'package.json')).href
  await ctx.plugin(Loader)
  return ctx
}

async function mintScope(ctx, key) {
  let created
  await ctx.plugin(Object.assign((inner) => { created = createScope(inner, key) }, { inject: ['tools'] }))
  return created
}

test('目录：连接作用域的定义可读、来源按身份归属、投射保持同一对象、撤销后消失', { skip: legSkipReason('0.3', '这条要 0.3 的注册集合：目录自建 scope + `dsh-tool-registry-native` 的 `getAll` 读面，以及 `ctx.tools.execute` 失败结果的 0.3 形状（`error.info.code`）；0.2.2 上是 definitions/resolve/schemas 与另一套错误形状') }, async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.tmp-catalog-'))
  const server = join(dir, 'fixture.mjs')
  await writeFile(server, FIXTURE)
  const ctx = await compose()
  const catalog = toolCatalogFor(ctx)
  t.after(async () => {
    await ctx.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  await catalog.ready
  assert.equal(catalog.facts().degraded, false, '目录必须用宿主模块建起独立 scope（不能退化成 fallback）')

  const mcp = await ctx.loader.import('@deepseek-ai/dsh-mcp-client')
  const connectionKey = { dshToolboxConnection: 'catalog-w1' }
  const connection = await mintScope(ctx, connectionKey)
  const fiber = connection.ctx.plugin(
    { apply: mcp.apply, inject: mcp.inject, name: mcp.name, Config: mcp.Config },
    mcp.Config({
      transport: 'stdio',
      command: process.execPath,
      args: [server, 'nonce-marker'],
      serverName: 'catalog',
      toolCallTimeoutMs: 8000,
      startupTimeoutMs: 15000,
      closeTimeoutMs: 2000,
      reconnect: { enabled: false },
    }),
  )
  await fiber.await()

  // ① 目录：连接作用域自己的注册（前缀无关），全局视图看不到它。
  const own = catalog.own(connectionKey)
  assert.deepEqual(own.map((definition) => definition.name), ['mcp__catalog__echo'])
  assert.deepEqual(catalog.definitions(undefined).map((definition) => definition.name), [], '连接工具不能出现在全局视图')
  const definition = own[0]

  // ② 完整 schema：经宿主 lossless 投影，参数结构完整。
  const schema = catalog.schemas(connectionKey).find((entry) => entry.name === 'mcp__catalog__echo')
  assert.equal(schema.description, 'echo:nonce-marker')
  assert.deepEqual(schema.parameters.properties.text, { type: 'string' })
  assert.deepEqual(schema.parameters.required, ['text'])

  // ③ 投射：同一个定义对象进 Agent 作用域（身份相等是 ToolStep/PTC 的判据）。
  // 释放归属与真实路径一致：投射的 disposer 挂在**连接 scope** 的 effect 上，
  // 连接一拆，Agent 层里的那份也随之撤销（workspace-runtime 的 projectSlot 就是这个语义）。
  const agentKey = {}
  const agentScope = await mintScope(ctx, agentKey)
  const disposeProjection = agentScope.ctx.tools.register(definition)
  connection.ctx.effect(() => () => disposeProjection(), 'w1.projection')
  assert.equal(ctx.tools.get('mcp__catalog__echo', agentKey), definition, '投射必须保持定义身份')

  // ④ 真实调用：随机 nonce 从 fixture 服务端原样回来。
  const nonce = `n-${Math.random().toString(36).slice(2)}-${Date.now()}`
  const batch = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: 'call-1', name: 'mcp__catalog__echo', arguments: JSON.stringify({ text: nonce }) }],
    signal: new AbortController().signal,
    agent: agentKey,
  })
  const result = batch.results[0]?.result
  assert.equal(result?.isError, false, `调用必须成功：${JSON.stringify(result)}`)
  assert.ok(JSON.stringify(result.content).includes(`nonce-marker:${nonce}`), '端到端必须真的打到 fixture')

  // ⑤ 撤销：连接 scope 释放后，目录与 Agent 层都不再有它。
  await connection.dispose()
  assert.deepEqual(catalog.own(connectionKey), [], '连接撤销后目录不得再列出它的工具')
  const missing = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: 'call-2', name: 'mcp__catalog__echo', arguments: JSON.stringify({ text: 'after' }) }],
    signal: new AbortController().signal,
    agent: agentKey,
  })
  assert.equal(missing.results[0]?.result?.isError, true, '连接撤销后调用必须失败')
  // 0.3 的失败结果把结构化身份放在 `error.info`（`toolErrorResult` 的形状）。
  assert.equal(missing.results[0]?.result?.error?.info?.code, 'UNKNOWN_TOOL')
  assert.equal(ctx.tools.get('mcp__catalog__echo', agentKey), undefined, '连接撤销后 Agent 层也不得再有它')
})

test('目录：malformed schema 经宿主投影必须失败，不是静默丢弃', async () => {
  const ctx = await compose()
  const catalog = toolCatalogFor(ctx)
  try {
    await catalog.ready
    const broken = {
      name: 'broken_tool',
      description: 'not lossless',
      // 函数不是 lossless JSON：宿主的 projectToolSchema(definition, true) 必须拒绝。
      parameters: { type: 'object', properties: { fn: { type: 'string', default: () => 1 } } },
      output: { schema: { type: 'object', additionalProperties: false }, render: () => [] },
      execute: async () => ({}),
    }
    assert.throws(() => catalog.project(broken), /lossless JSON|must be/i)
    assert.deepEqual(catalog.facts().failures, ['broken_tool'])
  } finally {
    await ctx.fiber.dispose()
  }
})


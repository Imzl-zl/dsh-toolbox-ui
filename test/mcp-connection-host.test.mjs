// W3b：项目连接挂到官方 `McpClientHost`（隔离 `mcpClientHost`）。
//
// 真实 0.3 组合：真 Loader + 真 tools/systemPrompt 脊柱 + 真 mcp-client 的 Host + 真 stdio
// fixture。两个独立连接作用域同名 `proj`，验证隔离、状态句柄、关闭结果。
//
// 这条契约整条属于 0.3：`McpClientHost` 与 `dsh-tool-registry-native` 在 0.2.2 线上不存在。
// 它们在**用例体内**才 import——模块级静态 import 会让 0.2.2 腿连"带理由 skip"都做不到。
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { createScope, scopeOf } from '@deepseek-ai/dsh-scope'
import test from 'node:test'
import { legSkipReason } from '../test-support/host-leg.mjs'
import { connectionStatusOf, createHostedConnection } from '../lib/mcp-connection-host.js'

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
      send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'host-' + marker, version: '1.0.0' } } })
    } else if (message.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: message.id, result: { tools: [
        { name: 'echo', description: 'echo:' + marker, inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
      ] } })
    } else if (message.method === 'tools/call') {
      send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: marker + ':' + String(message.params.arguments?.text ?? '') }] } })
    } else if (message.id !== undefined) {
      send({ jsonrpc: '2.0', id: message.id, result: {} })
    }
  }
})
`

async function compose({ SessionStore, PersistedSessionDataService, NativeRoot }) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeRoot)
  ctx.baseUrl = pathToFileURL(join(checkout, 'package.json')).href
  await ctx.plugin(Loader)
  return ctx
}

async function mintScope(ctx, key) {
  let created
  await ctx.plugin(Object.assign((inner) => { created = createScope(inner, key) }, { inject: ['tools'] }))
  return created
}

const clientConfig = (serverName, serverFile, marker) => ({
  transport: 'stdio', command: process.execPath, args: [serverFile, marker], serverName,
  toolCallTimeoutMs: 8000, startupTimeoutMs: 15000, closeTimeoutMs: 2000, reconnect: { enabled: false },
})

test('官方 Host：两个作用域同名服务器互不可见，状态句柄可用，关闭有确认结果', { skip: legSkipReason('0.3', '这条契约要真 `McpClientHost`（0.2.2 的 dsh-mcp-client 没有这个导出）与 `dsh-tool-registry-native` 的注册集合读面') }, async (t) => {
  const [
    { default: SessionStore },
    { default: PersistedSessionDataService },
    NativeRoot,
    { McpClientHost },
  ] = await Promise.all([
    import('@deepseek-ai/dsh-session-store'),
    import('@deepseek-ai/dsh-session-data-persisted'),
    import('@deepseek-ai/dsh-tool-registry-native'),
    import('@deepseek-ai/dsh-mcp-client'),
  ])
  const dir = await mkdtemp(join(process.cwd(), '.tmp-host-conn-'))
  const serverFile = join(dir, 'fixture.mjs')
  await writeFile(serverFile, FIXTURE)
  const ctx = await compose({ SessionStore, PersistedSessionDataService, NativeRoot })
  t.after(async () => { await ctx.fiber.dispose(); await rm(dir, { recursive: true, force: true }) })

  const opened = []
  for (const marker of ['A', 'B']) {
    const scope = await mintScope(ctx, { dshToolboxConnection: marker })
    const hosted = createHostedConnection({
      connectionCtx: scope.ctx,
      clientConfig: clientConfig('proj', serverFile, marker),
      serverName: 'proj',
      wsPath: `D:\\fixture-${marker}`,
      HostClass: McpClientHost,
    })
    const status = await hosted.ready
    opened.push({ marker, scope, hosted, status })
  }

  // 每个作用域各自看到自己的定义，同名不同身份。
  const viewOf = (entry) => ctx.tools.getAll(scopeOf(entry.scope.ctx))
  const aTools = viewOf(opened[0]).filter((definition) => definition.name === 'mcp__proj__echo')
  const bTools = viewOf(opened[1]).filter((definition) => definition.name === 'mcp__proj__echo')
  assert.equal(aTools.length, 1)
  assert.equal(bTools.length, 1)
  assert.notEqual(aTools[0], bTools[0], '同名服务器在不同作用域必须是不同定义')
  assert.equal(aTools[0].description, 'echo:A')
  assert.equal(bTools[0].description, 'echo:B')

  // 状态句柄：current() 直接可读，onChange 可订阅。
  for (const entry of opened) {
    const current = entry.status.current()
    assert.equal(current.state, 'connected', `${entry.marker} 必须已连接`)
    assert.equal(connectionStatusOf(entry.status).phase, 'connected')
  }
  const seen = []
  const off = opened[0].status.onChange((status) => seen.push(status.state))
  assert.equal(typeof off, 'function')
  off()

  // 同一作用域内同名再挂一次仍然互斥（作用域是唯一隔离单位）。
  const duplicate = createHostedConnection({
    connectionCtx: opened[0].scope.ctx,
    clientConfig: clientConfig('proj', serverFile, 'A2'),
    serverName: 'proj',
    wsPath: 'D:\\fixture-A',
    HostClass: McpClientHost,
  })
  await assert.rejects(duplicate.ready, /already in use/i)
  await duplicate.dispose()

  // 关闭：返回结构化结果，且工具从该作用域消失。
  const closures = []
  for (const entry of opened) {
    const closure = await entry.hosted.dispose()
    closures.push(closure)
    assert.equal(closure?.closeConfirmed, true, `${entry.marker} 的关闭必须被确认`)
  }
  assert.equal(viewOf(opened[0]).some((definition) => definition.name === 'mcp__proj__echo'), false, '关闭后工具必须撤销')
  for (const entry of opened) await entry.scope.dispose()
})

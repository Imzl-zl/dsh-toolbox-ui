// W3：宿主管辖的 MCP —— 只读来源。
//
// 组成是真实 0.3 模块：真 `@deepseek-ai/dsh-mcp-manager` + 真 stdio fixture（由管理器自己挂载）。
// 本插件不接管它们：列出来、标只读、写操作一律拒绝。
//
// 前两条（`mergeHostRows` 的纯合并规则）是两代共有的业务：它们不碰宿主服务，所以两条腿都跑。
// 第三条要真宿主的注册集合（`dsh-tool-registry-native` + `dsh-mcp-manager` 的 0.3 契约），
// 按腿归 0.3；0.2.2 上它在**用例体内**才 import 那些包，所以不会把文件加载搞崩。
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import McpServerManager from '@deepseek-ai/dsh-mcp-manager'
import test from 'node:test'
import { legSkipReason } from '../test-support/host-leg.mjs'
import { hostMcpServerNames, hostMcpServers, mergeHostRows, rejectHostManaged } from '../lib/host-mcp-servers.js'
import { toolCatalogFor } from '../lib/tool-catalog.js'

const FIXTURE = `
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
      send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'host-fixture', version: '1.0.0' } } })
    } else if (message.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: message.id, result: { tools: [
        { name: 'echo', description: 'Echo from the host-managed server.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
      ] } })
    } else if (message.method === 'tools/call') {
      send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'host:' + String(message.params.arguments?.text ?? '') }] } })
    } else if (message.id !== undefined) {
      send({ jsonrpc: '2.0', id: message.id, result: {} })
    }
  }
})
`

async function waitFor(predicate, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test('mergeHostRows：同名时自有行优先并标记 hostShadowed；宿主独有行追加在后', () => {
  const owned = [{ serverName: 'same', origin: 'owned', readOnly: false }]
  const host = {
    available: true,
    absent: false,
    error: null,
    rows: [
      { serverName: 'same', origin: 'host', readOnly: true },
      { serverName: 'other', origin: 'host', readOnly: true },
    ],
  }
  const { servers, host: summary } = mergeHostRows(owned, host)
  assert.deepEqual(servers.map((row) => [row.serverName, row.origin, row.readOnly]), [
    ['same', 'owned', false],
    ['other', 'host', true],
  ])
  assert.equal(servers[0].hostShadowed, true, '同名宿主管辖行不能被静默藏掉')
  assert.equal(servers[1].hostShadowed, false)
  assert.deepEqual(summary, { available: true, absent: false, error: null })
  // 输入不被就地修改（合并是纯函数）。
  assert.equal(owned[0].hostShadowed, undefined)
})

test('mergeHostRows：缺席是正常态（absent:true, error:null），读取失败带结构化 error，自有行都原样保留', () => {
  const owned = [{ serverName: 'mine', origin: 'owned', readOnly: false }]
  const absent = mergeHostRows(owned, { available: false, absent: true, error: null, rows: [] })
  assert.equal(absent.servers.length, 1)
  assert.equal(absent.servers[0].hostShadowed, false)
  assert.deepEqual(absent.host, { available: false, absent: true, error: null })

  const failed = mergeHostRows(owned, {
    available: false,
    absent: false,
    error: { code: 'HOST_MCP_LIST_FAILED', detail: 'boom' },
    rows: [],
  })
  assert.deepEqual(failed.host, { available: false, absent: false, error: { code: 'HOST_MCP_LIST_FAILED', detail: 'boom' } })
  assert.equal(failed.servers.length, 1, '宿主清单读失败不得影响自有行')
})

/** 轻量假 ctx：只提供 hostMcpServers 会读的两样（get('mcpManager') 与目录兜底）。 */
function fakeManagerCtx(manager) {
  return {
    get(name) { return name === 'mcpManager' ? manager : undefined; },
  }
}

test('hostMcpServers：区分「没有 mcpManager」与「list() 抛错 / 返回非数组」', () => {
  const noService = hostMcpServers({ get: () => undefined })
  assert.deepEqual(noService, { available: false, absent: true, error: null, rows: [] })
  assert.equal(hostMcpServerNames({ get: () => undefined }).size, 0, '缺席时名字集合为空')

  const broken = hostMcpServers(fakeManagerCtx({ list() { throw new Error('manager exploded') } }))
  assert.deepEqual(broken, {
    available: false,
    absent: false,
    error: { code: 'HOST_MCP_LIST_FAILED', detail: 'manager exploded' },
    rows: [],
  })
  assert.equal(hostMcpServerNames(fakeManagerCtx({ list() { throw new Error('manager exploded') } })).size, 0)

  const invalid = hostMcpServers(fakeManagerCtx({ list() { return undefined } }))
  assert.equal(invalid.available, false)
  assert.equal(invalid.absent, false)
  assert.deepEqual(invalid.rows, [])
  assert.equal(invalid.error?.code, 'HOST_MCP_LIST_INVALID')
  assert.equal(typeof invalid.error?.detail, 'string')
})

test('hostMcpServers：宿主原因码与原始 lastError 分字段保留，configured 透传', () => {
  const views = [
    { name: 'creds', status: { state: 'waiting-credentials' } },
    { name: 'creds-raw', status: { state: 'waiting-credentials', lastError: 'token expired' } },
    { name: 'gave-up', status: { state: 'failed', reason: 'gave-up' } },
    { name: 'gave-up-raw', status: { state: 'failed', reason: 'gave-up', lastError: 'attempt 20 failed' } },
    { name: 'no-reconnect', status: { state: 'failed', reason: 'reconnect-disabled' } },
    { name: 'unclosed', status: { state: 'failed', reason: 'unclosed-generation', lastError: 'previous still open' } },
    { name: 'load', status: { state: 'failed', reason: 'load', lastError: 'bad config' } },
    { name: 'cleanup', status: { state: 'failed', reason: 'cleanup' } },
    { name: 'disabled', status: { state: 'disabled', lastError: 'ignored' } },
    { name: 'connected', status: { state: 'connected', lastError: 'ignored' } },
    { name: 'removed', configured: false, status: { state: 'disabled' } },
  ]
  const result = hostMcpServers(fakeManagerCtx({ list: () => views }))
  assert.equal(result.available, true)
  assert.equal(result.absent, false)
  assert.equal(result.error, null)
  const byName = new Map(result.rows.map((row) => [row.serverName, row]))
  const expect = (name, code, lastError) => {
    assert.equal(byName.get(name).lastErrorCode, code, `${name}: lastErrorCode`)
    assert.equal(byName.get(name).lastError, lastError, `${name}: lastError 只留宿主原文或 null`)
  }
  expect('creds', 'HOST_MCP_CREDENTIALS_MISSING', null)
  expect('creds-raw', 'HOST_MCP_CREDENTIALS_MISSING', 'token expired')
  expect('gave-up', 'HOST_RECONNECT_GAVE_UP', null)
  expect('gave-up-raw', 'HOST_RECONNECT_GAVE_UP', 'attempt 20 failed')
  expect('no-reconnect', 'HOST_RECONNECT_DISABLED', null)
  expect('unclosed', 'HOST_UNCLOSED_GENERATION', 'previous still open')
  expect('load', 'HOST_LOAD_FAILED', 'bad config')
  expect('cleanup', 'HOST_CLEANUP_FAILED', null)
  expect('disabled', null, null)
  expect('connected', null, null)
  assert.equal(byName.get('creds').configured, true, '缺省 configured 为 true')
  assert.equal(byName.get('removed').configured, false, 'view.configured === false 必须透传')
})

test('真实 mcpManager：宿主的服务器被列为只读行，工具数按唯一命名空间数出来', { skip: legSkipReason('0.3', '宿主管辖 MCP 是 0.3 的契约：要真 `dsh-mcp-manager` 的 0.3 状态形状 + `dsh-tool-registry-native` 的注册集合读面；0.2.2 上是 `dsh-tool-executor-*`，且没有这两个包') }, async (t) => {
  // 只属于 0.3 的包在用例体内 import：模块级静态 import 会让 0.2.2 腿在加载期直接
  // ERR_MODULE_NOT_FOUND，整文件连"带理由 skip"都做不到。
  const [{ default: SessionStore }, { default: PersistedSessionDataService }, NativeRoot] = await Promise.all([
    import('@deepseek-ai/dsh-session-store'),
    import('@deepseek-ai/dsh-session-data-persisted'),
    import('@deepseek-ai/dsh-tool-registry-native'),
  ])
  const dir = await mkdtemp(join(process.cwd(), '.tmp-host-mcp-'))
  const server = join(dir, 'fixture.mjs')
  await writeFile(server, FIXTURE)
  const ctx = new Context()
  // ToolRuntime 注入 systemPrompt；SystemPrompt 注入 sessionProjections（其下还要 sessions 的数据面）。
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeRoot)
  await ctx.plugin(McpServerManager, {
    servers: {
      hostone: {
        transport: 'stdio',
        command: process.execPath,
        args: [server],
        startupTimeoutMs: 15000,
        closeTimeoutMs: 2000,
        reconnect: { enabled: false, initialDelayMs: 50, maxDelayMs: 200, maxAttempts: 2 },
        toolLoading: 'eager',
      },
    },
  })
  t.after(async () => { await ctx.fiber.dispose(); await rm(dir, { recursive: true, force: true }) })
  await toolCatalogFor(ctx).ready
  await waitFor(() => hostMcpServers(ctx).rows[0]?.status === 'connected', 'host server to connect')

  const { available, absent, error, rows } = hostMcpServers(ctx)
  assert.equal(available, true, '真实宿主必须提供 mcpManager.list()')
  assert.equal(absent, false)
  assert.equal(error, null)
  assert.equal(rows.length, 1)
  const row = rows[0]
  assert.equal(row.serverName, 'hostone')
  assert.equal(row.origin, 'host')
  assert.equal(row.readOnly, true)
  assert.equal(row.managed, false)
  assert.equal(row.enabled, true)
  assert.equal(row.status, 'connected')
  assert.equal(row.phase, 'connected')
  assert.equal(row.toolCount, 1, '目录里 mcp__hostone__echo 必须被数到（仅展示）')
  assert.equal(row.configKnown, false, '宿主 list() 不给配置值：不得伪造')
  assert.equal(row.configured, true, '正常服务器 configured 为 true')
  assert.equal(row.lastErrorCode, null)
  assert.equal(row.lastError, null)

  // 写操作守卫：不是我们的条目 ⇒ 拒绝并给出稳定错误码。
  assert.throws(
    () => rejectHostManaged(ctx, 'hostone', () => false),
    (error) => error.code === 'HOST_MANAGED_READ_ONLY' && /宿主的 MCP 管理器管辖/.test(error.message),
  )
  // 同名自有条目存在时放行（用户点的就是自己那条）。
  assert.doesNotThrow(() => rejectHostManaged(ctx, 'hostone', () => true))
  // 不存在的名字对守卫无意义：原样放行，让上层报它自己的"没有这台"。
  assert.doesNotThrow(() => rejectHostManaged(ctx, 'nope', () => false))
})


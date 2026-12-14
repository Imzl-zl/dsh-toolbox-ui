// B6：0.2.2 项目共享连接的关闭契约（`mcp-connection-fiber.js`）。
//
// 实测事实（0.2.2-rc.4 / 0.2.2-rc.5 的 `@deepseek-ai/dsh-mcp-client` 同一套源码）：
//   · `connectionStatusOf(fiber)` 在 apply 激活登记状态单元**之前**返回 `undefined`；激活后返回
//     稳定句柄 `{ current(), onChange(cb), closure() }`，状态单元按 fiber 保留，释放后仍可读。
//   · `closure()` 永远返回 `McpCloseResult` 形状（`{ closeConfirmed: boolean, cleanupError?: string }`，
//     没有 `'unknown'`）：连接存活期间是 `{ closeConfirmed: false }`（本代已打开未关闭）；正常释放后
//     是 `{ closeConfirmed: true }`；清理失败/超时时带 `cleanupError` 或 `closeConfirmed: false`，
//     且该 fiber 再次激活会在 apply 里被明确拒绝（"previous connection cleanup is incomplete"）。
//   · 因此适配层只在"从未激活登记状态单元（无句柄）"时返回 `undefined`（与 0.3 `dispose()` 的
//     "从未注册过连接"同义，上层视同已关）；有句柄却拿不到有效关闭结果时必须交还未确认结果，
//     绝不能伪造 `closeConfirmed: 'unknown'` 或把 `undefined` 漏成"已关"。
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { legSkipReason } from '../test-support/host-leg.mjs'
import { mountMcpClientFiber } from '../lib/mcp-connection-fiber.js'

const FIXTURE = `
process.stdin.setEncoding('utf8')
let buf = ''
const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n')
process.stdin.on('end', () => process.exit(0))
process.stdin.on('data', (chunk) => {
  buf += chunk
  let index
  while ((index = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, index)
    buf = buf.slice(index + 1)
    if (!line.trim()) continue
    const message = JSON.parse(line)
    if (message.method === 'initialize') {
      send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'lifecycle-fixture', version: '1.0.0' } } })
    } else if (message.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: message.id, result: { tools: [
        { name: 'echo', description: 'echo', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
      ] } })
    } else if (message.method === 'tools/call') {
      send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'echo:' + String(message.params.arguments?.text ?? '') }] } })
    } else if (message.id !== undefined) {
      send({ jsonrpc: '2.0', id: message.id, result: {} })
    }
  }
})
`

function fakeFiber() {
  const fiber = Promise.resolve()
  fiber.catch = () => fiber
  fiber.disposes = 0
  fiber.dispose = async () => { fiber.disposes += 1 }
  return fiber
}

test('mountMcpClientFiber：宿主模块缺少 connectionStatusOf() 时挂载期明确报错（不退回 fiber 状态猜测）', () => {
  let mounted = 0
  assert.throws(() => mountMcpClientFiber({
    connectionCtx: { plugin: () => { mounted += 1; return fakeFiber() } },
    clientModule: { apply() {} },
    clientConfig: {},
    serverName: 'probe',
    wsPath: 'D:/probe',
  }), /does not expose connectionStatusOf\(\)/)
  assert.equal(mounted, 0, '缺少公开状态 API 时不得挂载任何 fiber')
})

test('mountMcpClientFiber：激活后仍读不到状态句柄时 ready 明确拒绝', async () => {
  const fiber = fakeFiber()
  const hosted = mountMcpClientFiber({
    connectionCtx: { plugin: () => fiber },
    clientModule: { apply() {}, connectionStatusOf: () => undefined },
    clientConfig: {},
    serverName: 'probe',
    wsPath: 'D:/probe',
  })
  await assert.rejects(hosted.ready, /connectionStatusOf\(\) returned nothing after activation/)
})

test('mountMcpClientFiber：从未激活登记状态单元（无句柄）的连接 dispose 返回 undefined，不再造 unknown', async () => {
  const fiber = fakeFiber()
  const hosted = mountMcpClientFiber({
    connectionCtx: { plugin: () => fiber },
    clientModule: { apply() {}, connectionStatusOf: () => undefined },
    clientConfig: {},
    serverName: 'probe',
    wsPath: 'D:/probe',
  })
  await assert.rejects(hosted.ready, /returned nothing after activation/)
  const closeResult = await hosted.dispose()
  assert.equal(closeResult, undefined, '无状态句柄 = 连接从未激活注册，按 undefined 语义交还（与 0.3 dispose() 同义）')
  assert.equal(fiber.disposes, 1, '宿主 fiber 仍必须被释放')
})

test('mountMcpClientFiber：handle 存在但 closure() 拿不到结果时按未确认交还（不得漏成 undefined 或已确认）', async () => {
  const fiber = fakeFiber()
  const handle = {
    current: () => ({ state: 'connecting', attempt: 0 }),
    onChange: () => () => {},
    closure: () => undefined,
  }
  const hosted = mountMcpClientFiber({
    connectionCtx: { plugin: () => fiber },
    clientModule: { apply() {}, connectionStatusOf: () => handle },
    clientConfig: {},
    serverName: 'probe',
    wsPath: 'D:/probe',
  })
  assert.equal(await hosted.ready, handle)
  const closeResult = await hosted.dispose()
  assert.notEqual(closeResult, undefined, 'handle 存在时不得返回 undefined（那是“从未注册连接”的语义）')
  assert.notEqual(closeResult?.closeConfirmed, true, '不得伪造已确认关闭')
  assert.equal(typeof closeResult?.cleanupError, 'string', '必须带上未确认的诊断原因')
  assert.equal(fiber.disposes, 1)
})

test('mountMcpClientFiber：有效关闭结果原样透传，closure() 在 fiber 释放之后读取', async () => {
  const calls = []
  const fiber = fakeFiber()
  fiber.dispose = async () => { calls.push('fiber.dispose') }
  const handle = {
    current: () => ({ state: 'connected' }),
    onChange: () => () => {},
    closure: () => { calls.push('closure'); return { closeConfirmed: true } },
  }
  const hosted = mountMcpClientFiber({
    connectionCtx: { plugin: () => fiber },
    clientModule: { apply() {}, connectionStatusOf: () => handle },
    clientConfig: {},
    serverName: 'probe',
    wsPath: 'D:/probe',
  })
  assert.equal(await hosted.ready, handle)
  assert.deepEqual(await hosted.dispose(), { closeConfirmed: true })
  assert.deepEqual(calls, ['fiber.dispose', 'closure'], '必须先关闭再读 closure()（状态单元在关闭时记录结果）')

  // 带 cleanupError 的结果同样原样交还，由共享池按未确认处理——适配层不改写宿主的关闭事实。
  const fiber2 = fakeFiber()
  const dirty = { closeConfirmed: true, cleanupError: 'tool cleanup failed' }
  const handle2 = { current: () => ({ state: 'connected' }), onChange: () => () => {}, closure: () => dirty }
  const hosted2 = mountMcpClientFiber({
    connectionCtx: { plugin: () => fiber2 },
    clientModule: { apply() {}, connectionStatusOf: () => handle2 },
    clientConfig: {},
    serverName: 'probe',
    wsPath: 'D:/probe',
  })
  assert.equal(await hosted2.ready, handle2)
  assert.deepEqual(await hosted2.dispose(), { closeConfirmed: true, cleanupError: 'tool cleanup failed' })
})

/**
 * 起一台 0.2.2 真实宿主：真 cordis + 真 dsh-tools + 真作用域 + 真 mcp-client（经 mcp-connection-fiber 挂载）。
 */
async function withRealHost(run) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-fiber-lifecycle-'))
  const serverFile = join(dir, 'fixture.mjs')
  await writeFile(serverFile, FIXTURE)
  const ctx = new Context()
  ctx.baseUrl = new URL('../', import.meta.url).href
  let scope
  try {
    // 0.2.2 的 mcp-client 需要 tools；ToolRuntime 激活需要 systemPrompt。
    ctx.provide('systemPrompt', { tools: () => {}, section: () => {}, getSectionOrder: () => 0 })
    await ctx.plugin(ToolRuntime)
    scope = createScope(ctx, { dshToolboxConnection: 'lifecycle-test' })
    const mcpClient = await import('@deepseek-ai/dsh-mcp-client')
    const clientConfig = (serverName) => ({
      transport: 'stdio', command: process.execPath, args: [serverFile, serverName], serverName: serverName,
      toolCallTimeoutMs: 8000, startupTimeoutMs: 15000, closeTimeoutMs: 2000, reconnect: { enabled: false },
    })
    await run({ scope, mcpClient, clientConfig })
  } finally {
    try { await scope?.dispose() } catch { /* noop */ }
    await ctx.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  }
}

const REAL_022_REASON = '这条契约打真 0.2.2 dsh-mcp-client 的 fiber 生命周期实现（0.3 用 McpClientHost，不经 mcp-connection-fiber 挂载）'

test('0.2.2 真实契约：激活前 connectionStatusOf 为 undefined，存活期 closure() 未确认，释放后给出已确认结果', { skip: legSkipReason('0.2', REAL_022_REASON) }, async () => {
  await withRealHost(async ({ scope, mcpClient, clientConfig }) => {
    const hosted = mountMcpClientFiber({
      connectionCtx: scope.ctx,
      clientModule: mcpClient,
      clientConfig: clientConfig('lifecycle'),
      serverName: 'lifecycle',
      wsPath: 'D:/fixture-022',
    })
    // 状态单元在 apply 激活过程里登记：刚 plugin() 后还读不到。
    assert.equal(mcpClient.connectionStatusOf(hosted.host), undefined, '激活前 connectionStatusOf() 必须返回 undefined')
    const handle = await hosted.ready
    assert.equal(handle, mcpClient.connectionStatusOf(hosted.host), '激活后状态句柄必须稳定可读')
    assert.equal(handle.current().state, 'connected')
    assert.deepEqual(handle.closure(), { closeConfirmed: false }, '连接存活期间 closure() 是“本代未关闭”（closeConfirmed:false），不是 unknown')
    const closeResult = await hosted.dispose()
    assert.equal(closeResult?.closeConfirmed, true, `释放后 closure() 必须给出有效确认：${JSON.stringify(closeResult)}`)
    assert.equal(closeResult?.cleanupError, undefined)
    assert.equal(mcpClient.connectionStatusOf(hosted.host)?.current().state, 'closed', '释放后状态句柄仍可读（状态单元按 fiber 保留）')
    assert.deepEqual(mcpClient.connectionStatusOf(hosted.host)?.closure(), closeResult, '释放后 closure() 保留同一条关闭结果')
  })
})

test('0.2.2 真实契约：激活失败（serverName 占用）未登记状态单元，dispose 返回 undefined 而不是伪造 unknown', { skip: legSkipReason('0.2', REAL_022_REASON) }, async () => {
  await withRealHost(async ({ scope, mcpClient, clientConfig }) => {
    const first = mountMcpClientFiber({
      connectionCtx: scope.ctx,
      clientModule: mcpClient,
      clientConfig: clientConfig('dup'),
      serverName: 'dup',
      wsPath: 'D:/fixture-dup',
    })
    assert.equal((await first.ready).current().state, 'connected')
    const second = mountMcpClientFiber({
      connectionCtx: scope.ctx,
      clientModule: mcpClient,
      clientConfig: clientConfig('dup'),
      serverName: 'dup',
      wsPath: 'D:/fixture-dup',
    })
    await assert.rejects(second.ready, /already in use/)
    assert.equal(mcpClient.connectionStatusOf(second.host), undefined, '激活在登记状态单元之前就失败：读不到状态句柄')
    const secondClose = await second.dispose()
    assert.equal(secondClose, undefined, '从未激活注册的连接释放按 undefined 交还（不伪造 unknown/已确认）')
    const firstClose = await first.dispose()
    assert.equal(firstClose?.closeConfirmed, true, '仍然存活的连接释放必须被确认')
  })
})

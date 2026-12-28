import assert from 'node:assert/strict'
import test from 'node:test'
import * as pluginScope from '@deepseek-ai/dsh-scope'
import { createScopeIdentityHost } from '../test-support/scope-identity-host.mjs'
import { toolList } from '../test-support/tool-read.mjs'
import { pluginModuleUrl } from '../test-support/plugin-under-test.mjs'

const { projectConnectionsView, workspaceMountErrorsView, workspaceScopeErrorsView } = await import(
  pluginModuleUrl('lib/workspace-runtime.js')
)
const { rootContextOf } = await import(pluginModuleUrl('lib/host-context.js'))

const TIMEOUT = 60_000
const names = (tools, key) => toolList(tools, key).map(row => row.name).sort()

async function assertIsolatedProjects(host) {
  const a = await host.createAgent(host.wsA)
  const b = await host.createAgent(host.wsB)
  assert.deepEqual(workspaceMountErrorsView(host.wsA), [])
  assert.deepEqual(workspaceMountErrorsView(host.wsB), [])
  assert.deepEqual(workspaceScopeErrorsView(host.wsA), [])
  assert.deepEqual(workspaceScopeErrorsView(host.wsB), [])
  const connections = await projectConnectionsView(host.ctx)
  assert.deepEqual(connections.map(row => row.fiberState), [2, 2])
  assert.deepEqual(names(host.tools), [])
  assert.deepEqual(names(host.tools, a.key), ['mcp__fixture__echo'])
  assert.deepEqual(names(host.tools, b.key), ['mcp__fixture__echo'])
  const first = host.tools.get('mcp__fixture__echo', a.key)
  const second = host.tools.get('mcp__fixture__echo', b.key)
  assert.notEqual(first, second, 'projects must own separate MCP definitions')
  for (const [definition, expected] of [[first, '/a:hi'], [second, '/b:hi']]) {
    assert.deepEqual(await definition.execute({ text: 'hi' }, { signal: new AbortController().signal }), {
      content: [{ type: 'text', text: expected }],
    })
  }
  assert.ok(host.mcpFibers.every(fiber => rootContextOf(fiber.ctx) === host.ctx), 'the real application root must be preserved')
}

test('real scope identity: one installed module tree keeps same-named projects isolated', { timeout: TIMEOUT }, async () => {
  const host = await createScopeIdentityHost()
  try { await assertIsolatedProjects(host) } finally { await host.cleanup() }
})

test('real scope identity: native resolution follows the Host import condition, not require', { timeout: TIMEOUT }, async () => {
  const host = await createScopeIdentityHost({ mcpConditionalExports: true })
  try { await assertIsolatedProjects(host) } finally { await host.cleanup() }
})

test('real scope identity: a separate but internally consistent host tree works with a linked plugin', { timeout: TIMEOUT }, async () => {
  const host = await createScopeIdentityHost({ loaderScope: 'duplicate' })
  try {
    assert.notEqual(host.scopeModule.scopeOf, pluginScope.scopeOf, 'host and plugin must really use different scope instances')
    await assertIsolatedProjects(host)
  } finally { await host.cleanup() }
})

test('real scope identity: MCP-only peer mismatch gets nested ownership without changing the application root', { timeout: TIMEOUT }, async () => {
  const host = await createScopeIdentityHost({ mcpScope: 'duplicate' })
  let nested = []
  try {
    assert.notEqual(host.mcpScopeModule.scopeOf, host.scopeModule.scopeOf)
    await assertIsolatedProjects(host)
    for (const fiber of host.mcpFibers) {
      assert.equal(host.mcpScopeModule.scopeOf(fiber.ctx), host.scopeModule.scopeOf(fiber.ctx), 'both real peers must identify the same connection key')
    }
    nested = host.scopeFibers.filter(fiber => host.projectScopeFibers.includes(fiber.parent.fiber))
    assert.equal(nested.length, 2, 'each project owns one real MCP-peer child scope')
  } finally { await host.cleanup() }
  assert.ok([...nested, ...host.projectScopeFibers, ...host.mcpFibers].every(fiber => fiber.uid === null), 'outer disposal must quiesce every nested scope and MCP fiber')
})

for (const participant of ['toolsScope']) {
  test(`real scope identity: rejects the actual ${participant} peer mismatch before MCP startup`, { timeout: TIMEOUT }, async () => {
    const host = await createScopeIdentityHost({ [participant]: 'duplicate' })
    try {
      assert.equal(host.scopeModule.scopeOf, pluginScope.scopeOf, 'the loader/static checks alone would pass')
      await host.createAgent()
      assert.match(workspaceMountErrorsView(host.wsA)[0]?.error ?? '', /module identity mismatch/)
      assert.deepEqual(await projectConnectionsView(host.ctx), [])
      assert.deepEqual(names(host.tools), [])
      assert.deepEqual(host.requests, [], 'identity rejection must precede initialize and tool registration')
      assert.deepEqual(host.mcpFibers, [], 'the rejected MCP plugin must never be mounted')
      assert.equal(host.projectScopeFibers.length, 1)
      assert.equal(host.projectScopeFibers[0].uid, null, 'the new scope must be disposed before reporting rejection')
    } finally { await host.cleanup() }
  })
}

test('real scope identity: synchronous Cordis publication failure disposes outer and nested scopes', { timeout: TIMEOUT }, async () => {
  for (const mcpScope of ['local', 'duplicate']) {
    const host = await createScopeIdentityHost({ synchronousFailure: true, mcpScope })
    try {
      await host.createAgent()
      assert.match(workspaceMountErrorsView(host.wsA)[0]?.error ?? '', /synchronous MCP publication failure|internal\/plugin/)
      assert.deepEqual(await projectConnectionsView(host.ctx), [])
      assert.deepEqual(host.requests, [])
      assert.equal(host.projectScopeFibers.length, 1)
      assert.equal(host.projectScopeFibers[0].uid, null)
      const nested = host.scopeFibers.filter(fiber => host.projectScopeFibers.includes(fiber.parent.fiber))
      assert.equal(nested.length, mcpScope === 'duplicate' ? 1 : 0)
      assert.ok(nested.every(fiber => fiber.uid === null))
      assert.ok(host.mcpFibers.every(fiber => fiber.uid === null))
      assert.equal(host.ctx.fiber.uid, 0, 'failure must not dispose the application root')
    } finally { await host.cleanup() }
  }
})

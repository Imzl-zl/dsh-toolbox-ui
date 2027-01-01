import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import LlmRuntime, { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as NativeRoot from '@deepseek-ai/dsh-tool-registry-native'
import { pluginModuleUrl } from '../test-support/plugin-under-test.mjs'
import { canonicalInventory } from '../lib/session-activity-format.js'

const { ToolboxPlugin } = await import(pluginModuleUrl('lib/index.js'))
const { installSessionActivity, sessionActivityFor } = await import(pluginModuleUrl('lib/session-activity.js'))
const agentPackage = createRequire(import.meta.url)('@deepseek-ai/dsh-agent/package.json')
const HAS_HOST_REQUEST_FINISH = agentPackage.version !== '0.3.0-rc.5'

class ScriptedAdapter extends LlmAdapter {
  async resolveModel(provider, model) {
    return { provider, id: model, name: model }
  }

  async * stream() {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'hello' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'hello' } }
    yield { type: 'usage', usage: {
      inputTokens: 10,
      cacheReadTokens: 2,
      cacheWriteTokens: 1,
      outputTokens: 4,
    } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function composeHost({ gateway = false } = {}) {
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
  await ctx.plugin(Loader)
  let toolbox = null
  if (gateway) {
    toolbox = ctx.plugin(ToolboxPlugin, {})
    await toolbox.await()
  }
  return { ctx, toolbox }
}

async function makeAgent(ctx, sessionId) {
  ctx.llm.registerAdapter(['mock'], new ScriptedAdapter())
  return ctx.agents.create({
    sessionId,
    agentOptions: { provider: 'mock', model: 'm1' },
    meta: { cwd: process.cwd() },
  })
}

async function waitForTurn(agent, previousEnds) {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const events = await agent.session.readEvents(0, agent.session.seq)
    const ends = events.filter(event => event?.type === 'turn/end')
    if (ends.length > previousEnds) {
      const last = ends.at(-1)
      assert.equal(last.data.reason.kind, 'completed')
      return events
    }
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('turn did not finish within 20s')
}

test('real host: gateway callLog is session-exact, returns live request facts and merges inventory', { timeout: 60_000 }, async t => {
  const host = await composeHost({ gateway: true })
  const foreignHost = await composeHost()
  let liveHandle
  let foreignHandle
  t.after(async () => {
    await liveHandle?.dispose()
    await foreignHandle?.dispose()
    await host.ctx.fiber.dispose()
    await foreignHost.ctx.fiber.dispose()
  })

  const gateway = host.ctx.get('toolboxMcp')
  assert.ok(gateway, 'real gateway service must be active')
  assert.equal(installSessionActivity(host.ctx), gateway.sessionActivity, 'repeat installation returns the same root service')
  assert.equal(sessionActivityFor(host.ctx), gateway.sessionActivity)

  await assert.rejects(gateway.callLog({}), error => error?.code === 'session-required')
  await assert.rejects(gateway.callLog({ sessionId: 'not-a-live-session' }), error => error?.code === 'session-unavailable')

  foreignHandle = await makeAgent(foreignHost.ctx, 'foreign-session')
  await assert.rejects(
    gateway.callLog({ sessionId: 'foreign-session' }),
    error => error?.code === 'session-unavailable',
    'an Agent in another Cordis root must not fall through',
  )

  liveHandle = await makeAgent(host.ctx, 'live-session')
  const agent = liveHandle.agent
  const events = await agent.session.readEvents(0, agent.session.seq)
  const ends = events.filter(event => event?.type === 'turn/end').length
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }))
  await waitForTurn(agent, ends)

  const summary = await gateway.callLog({ sessionId: 'live-session', summary: true })
  assert.deepEqual(Object.keys(summary).sort(), ['generatedAt', 'inventory', 'summary'])
  assert.equal(summary.summary, true)
  assert.equal('items' in summary.inventory.base, false)
  assert.equal('items' in summary.inventory.protected, false)

  const report = await gateway.callLog({ sessionId: 'live-session' })
  assert.deepEqual(Object.keys(report).sort(), ['cursor', 'entries', 'generatedAt', 'inventory', 'notes', 'reset'])
  assert.equal(Number.isSafeInteger(report.cursor), true)
  assert.equal(report.reset, true)
  const request = report.entries.find(entry => entry.kind === 'request')
  assert.ok(request, 'the real AgentLoop request must reach gateway.callLog')
  assert.equal(request.status, 'completed')
  assert.equal(request.firstTextState, 'present')
  assert.deepEqual(request.route, { provider: 'mock', model: 'm1' })
  assert.equal(request.usage.inputTokens, 10)
  assert.equal(request.usage.cacheReadTokens, 2)
  assert.equal(request.usage.cacheWriteTokens, 1)
  assert.equal(request.usage.outputTokens, 4)
  assert.equal(request.cacheHit, 2 / 13)
  if (HAS_HOST_REQUEST_FINISH) {
    assert.equal(request.timingBasis, 'host')
    assert.ok(request.startedAt !== null && request.endedAt !== null)
    assert.ok(request.totalMs >= 0)
    assert.ok(request.firstTokenMs !== null)
  } else {
    assert.equal(request.timingBasis, 'observed')
    assert.equal(request.firstTokenMs, null)
    assert.equal(request.totalMs, null)
  }

  const expectedInventory = canonicalInventory(gateway.toolSearchRuntime.inventorySnapshot(agent))
  assert.deepEqual(report.inventory, expectedInventory, 'inventorySnapshot is merged at the top level')
  assert.equal(JSON.stringify(report.inventory).includes('"identity"'), false, 'identity stays server-side')
  await assert.rejects(
    gateway.callLog({ sessionId: 'different-live-session' }),
    error => error?.code === 'session-unavailable',
    'a mismatched id must not reuse the live session',
  )

  // Disposing the Agent immediately removes its eligibility; no recent-session fallback.
  await liveHandle.dispose()
  liveHandle = null
  await assert.rejects(gateway.callLog({ sessionId: 'live-session' }), error => error?.code === 'session-unavailable')

  // Gateway teardown releases the root tracker; reinstalling creates a fresh owner.
  const original = gateway.sessionActivity
  await host.toolbox.dispose()
  assert.equal(sessionActivityFor(host.ctx), null)
  const replacement = installSessionActivity(host.ctx)
  assert.notEqual(replacement, original)
  assert.equal(sessionActivityFor(host.ctx), replacement)
  replacement.dispose()
  assert.equal(sessionActivityFor(host.ctx), null)
})

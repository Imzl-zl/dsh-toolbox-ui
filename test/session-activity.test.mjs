import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import {
  callLogReport,
  callLogReportFor,
  installSessionActivity,
  recordCompaction,
  recordRecall,
  recordRetentionChange,
  recordToolAdmission,
  recordToolUse,
  selectLiveAgent,
  sessionActivityFor,
} from '../lib/session-activity.js'
import { ACTIVITY_LIMITS, inspectDurableStream, isTokenDelta } from '../lib/session-activity-format.js'
import { BROWSE_PROTOCOL } from '../lib/tool-search-browse.js'

const json = value => JSON.stringify(value)
const response = value => [{ type: 'text', text: JSON.stringify(value) }]
const sortedKeys = value => Object.keys(value).sort()
const markRunning = (host, agent) => {
  agent.status = 'running'
  host.emit('agent/status', { agent, status: 'running' })
}

const REQUEST_KEYS = [
  'active', 'attempt', 'cacheHit', 'endedAt', 'finish', 'firstTextMs', 'firstTextState',
  'firstTokenAt', 'firstTokenMs', 'id', 'kind', 'observedStartedAt', 'retry', 'route',
  'sequence', 'speed', 'speedBasis', 'startedAt', 'status', 'step', 'timingBasis', 'totalMs',
  'turn', 'usage',
]
const TOOL_KEYS = [
  'active', 'compaction', 'durationMs', 'endedAt', 'errorCode', 'exitCode', 'id', 'kind', 'observedStartedAt',
  'origin', 'protection', 'recalls', 'search', 'startedAt', 'status', 'toolName',
]
const SEARCH_KEYS = [
  'candidates', 'durationMs', 'endedAt', 'identityBasis', 'loaded', 'query', 'queryOmittedReason',
  'result', 'startedAt', 'type',
]
const REPORT_KEYS = ['cursor', 'entries', 'generatedAt', 'inventory', 'notes', 'reset']

function makeHost(options = {}) {
  const ctx = new Context()
  const events = options.events ?? []
  const agents = new Map()
  ctx.provide('agents', {
    list: () => [...agents.values()],
    get: id => agents.get(id),
  })
  const host = {
    ctx,
    events,
    agents,
    async addAgent(id, extra = {}) {
      const session = {
        id,
        get seq() { return events.length },
        readEvents: options.readEvents?.(events, id) ?? (async (from = 0, to = events.length) => events.slice(from, to)),
      }
      const agent = { id, session, ctx, ...extra }
      agents.set(id, agent)
      ctx.emit('agent/created', { agent, source: 'startup' })
      return agent
    },
    emit(type, ...args) { ctx.emit(type, ...args) },
    waterfall(type, payload, next = () => Promise.resolve(undefined)) {
      return ctx.waterfall(type, payload, next)
    },
    async append(type, data, time, agent = agents.values().next().value) {
      const event = { seq: events.length, time: time ?? 10_000 + events.length, type, data }
      events.push(event)
      ctx.emit('session/event', agent.session, event)
      return event
    },
  }
  host.service = installSessionActivity(ctx, options.limits)
  return host
}

async function rejectCode(promise, code) {
  await assert.rejects(promise, error => {
    assert.equal(error?.code, code)
    assert.equal(error?.message, code)
    return true
  })
}

test('request finish projects exact host timing, visible text, usage and speed', async t => {
  const host = makeHost()
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agent = await host.addAgent('request')
  const initial = await callLogReportFor(host.ctx, { sessionId: 'request' })
  assert.deepEqual(sortedKeys(initial), REPORT_KEYS)
  assert.equal(initial.cursor, 0)
  assert.equal(initial.reset, true)

  await host.waterfall('agent/request', { agent, turn: 1, step: 2, signal: new AbortController().signal })
  const waiting = await callLogReport(agent, { cursor: initial.cursor })
  await new Promise(resolve => setTimeout(resolve, 10))
  host.emit('agent/assistant-stream', {
    agent,
    frame: { type: 'start', attemptId: 'request:1', revision: 1, turn: 1, step: 2 },
  })
  const chunks = [
    { time: 2_000, chunk: { type: 'text-delta', index: 0, text: ' ' } },
    { time: 2_050, chunk: { type: 'reasoning-delta', index: 1, text: 'private reasoning' } },
    { time: 2_100, chunk: { type: 'text-delta', index: 0, text: 'hello' } },
    { time: 2_150, chunk: { type: 'usage', usage: {
      inputTokens: 100, cacheReadTokens: 20, cacheWriteTokens: 50, outputTokens: 10,
    } } },
  ]
  chunks.forEach((chunk, index) => host.emit('agent/assistant-stream', {
    agent,
    frame: { type: 'chunk', attemptId: 'request:1', revision: index + 2, index, ...chunk },
  }))
  const live = await callLogReport(agent, { cursor: waiting.cursor })
  const active = live.entries[0]
  assert.deepEqual(sortedKeys(active), REQUEST_KEYS)
  assert.equal(active.status, 'streaming')
  assert.equal(active.active, true)
  assert.equal(active.timingBasis, 'observed')
  assert.equal(active.firstTextState, 'present', json(active))
  assert.equal(active.firstTokenMs, null)
  assert.equal(active.observedStartedAt, waiting.entries[0].observedStartedAt)

  await host.waterfall('agent/request-finish', {
    agent,
    turn: 1,
    step: 2,
    attemptId: 'request:1',
    config: { provider: 'mock', model: 'm1' },
    reason: { kind: 'stop' },
    usage: { inputTokens: 100, cacheReadTokens: 20, cacheWriteTokens: 50, outputTokens: 10 },
    startTime: 1_900,
    endTime: 2_500,
    signal: new AbortController().signal,
  })
  const done = await callLogReport(agent, { cursor: live.cursor })
  const request = done.entries[0]
  assert.deepEqual(sortedKeys(request), REQUEST_KEYS)
  assert.equal(request.status, 'completed')
  assert.equal(request.active, false)
  assert.equal(request.startedAt, 1_900)
  assert.equal(request.endedAt, 2_500)
  assert.ok(Number.isSafeInteger(request.observedStartedAt))
  assert.equal(request.timingBasis, 'host')
  assert.equal(request.firstTokenMs, 100)
  assert.equal(request.firstTokenAt, 2_000)
  assert.equal(request.firstTextMs, 200)
  assert.equal(request.totalMs, 600)
  assert.equal(request.speed, 20)
  assert.equal(request.speedBasis, 'host')
  assert.deepEqual(request.usage, {
    inputTokens: 100, cacheReadTokens: 20, cacheWriteTokens: 50, outputTokens: 10,
  })
  assert.equal(request.cacheHit, 20 / 170)
  assert.deepEqual(request.retry, null)
  assert.deepEqual(request.finish, { kind: 'stop', code: null })
  assert.equal(json(done).includes('private reasoning'), false)
  assert.equal(isTokenDelta({ type: 'text-delta', text: ' ' }), true)
})

test('packed history stops reading text after first visible output but still settles usage and tools', () => {
  const texts = ['', ' ', 'answer']
  Object.defineProperty(texts, 3, { get() { assert.fail('read past first visible text') } })
  const usage = { inputTokens: 20, cacheReadTokens: 80, cacheWriteTokens: 0 }
  const result = inspectDurableStream([
    { type: 'reasoning-chunks', time0: 1000, dt: [30], texts: ['', 'thinking'] },
    { type: 'text-chunks', time0: 1200, dt: [10, 40, 50], texts },
    { type: 'tool-call-chunks', time0: 1400, args: ['{}'], name: 'read' },
    { type: 'chunk', time: 1500, chunk: { type: 'usage', usage } },
    { type: 'chunk', time: 1600, chunk: { type: 'finish', reason: { kind: 'stop' } } },
  ])
  assert.equal(result.firstTokenAt, 1030)
  assert.equal(result.firstTextAt, 1250)
  assert.equal(result.sawToolCall, true)
  assert.equal(result.complete, true)
  assert.deepEqual(result.usage, usage)
})

test('request-only deltas skip inventory and cache hits depend only on prompt buckets', async t => {
  const host = makeHost()
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agent = await host.addAgent('prompt')
  let snapshots = 0
  const extras = { inventory() { snapshots += 1; return null } }
  const payload = { sessionId: 'prompt', includeInventory: false }
  const initial = await callLogReportFor(host.ctx, payload, extras)
  await host.waterfall('agent/request-finish', {
    agent, turn: 1, step: 1, attemptId: 'one', reason: { kind: 'stop' },
    usage: { inputTokens: 20, cacheReadTokens: 80, cacheWriteTokens: 0 },
    startTime: 100, endTime: 200, signal: new AbortController().signal,
  })
  const delta = await callLogReportFor(host.ctx, { ...payload, cursor: initial.cursor }, extras)
  assert.equal(delta.entries[0].cacheHit, 0.8)
  assert.equal(delta.entries[0].speed, null)
  assert.equal(delta.inventory, null)
  assert.equal(snapshots, 0)
  const tools = await callLogReportFor(host.ctx, { sessionId: 'prompt', cursor: delta.cursor }, extras)
  assert.deepEqual(tools.entries, [])
  assert.equal(snapshots, 1)
})

test('request sequences are chronological after live history meet and continue N+1', async t => {
  const historyEvent = (seq, turn, time) => ({
    seq,
    time,
    type: 'assistant/message',
    data: {
      turn,
      step: 0,
      message: { role: 'assistant', content: [{ type: 'text', text: `old-${turn}` }] },
      stream: [
        { type: 'chunk', time: time - 10, chunk: { type: 'text-delta', index: 0, text: `old-${turn}` } },
        { type: 'chunk', time, chunk: { type: 'finish', reason: { kind: 'stop' } } },
      ],
    },
  })
  const oldEvents = [
    historyEvent(0, 1, 1_000),
    historyEvent(1, 2, 2_000),
    historyEvent(2, 3, 3_000),
  ]
  const host = makeHost({ events: oldEvents })
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agent = await host.addAgent('merge-order')
  markRunning(host, agent)
  await host.waterfall('agent/request', { agent, turn: 10, step: 0, signal: new AbortController().signal })
  await host.waterfall('agent/request', { agent, turn: 11, step: 0, signal: new AbortController().signal })

  const merged = await callLogReport(agent)
  const byTurn = new Map(merged.entries
    .filter(entry => entry.kind === 'request')
    .map(entry => [entry.turn, entry.sequence]))
  assert.deepEqual([1, 2, 3, 10, 11].map(turn => byTurn.get(turn)), [1, 2, 3, 4, 5])

  await host.waterfall('agent/request', { agent, turn: 12, step: 0, signal: new AbortController().signal })
  const appended = await callLogReport(agent, { cursor: merged.cursor })
  const added = appended.entries.find(entry => entry.kind === 'request' && entry.turn === 12)
  assert.equal(added.sequence, 6)

  const historyOnly = makeHost({ events: oldEvents })
  t.after(async () => { historyOnly.service.dispose(); await historyOnly.ctx.fiber.dispose() })
  const historicalAgent = await historyOnly.addAgent('history-only')
  const historical = await callLogReportFor(historyOnly.ctx, { sessionId: 'history-only' })
  assert.deepEqual(
    historical.entries
      .filter(entry => entry.kind === 'request')
      .map(entry => [entry.turn, entry.sequence])
      .sort((left, right) => left[0] - right[0]),
    [[1, 1], [2, 2], [3, 3]],
  )
})

test('rc.5 requests retain route from the resolved request, header and durable source', async t => {
  const host = makeHost()
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agent = await host.addAgent('rc5-route')
  const initial = await callLogReportFor(host.ctx, { sessionId: 'rc5-route' })

  const config = { provider: 'provider-live', model: 'model-live', reasoningEffort: 'high' }
  await host.waterfall('agent/request', { agent, turn: 1, step: 1, signal: new AbortController().signal }, () => Promise.resolve(config))
  await host.append('request/header', {
    header: { config },
    reason: 'initial',
  }, 10_000)
  const waiting = await callLogReport(agent, { cursor: initial.cursor })
  assert.deepEqual(waiting.entries[0].route, {
    provider: 'provider-live',
    model: 'model-live',
  })
  await host.append('assistant/message', {
    turn: 1,
    step: 1,
    message: {
      role: 'assistant',
      content: [],
      source: { provider: 'provider-live', model: 'model-live' },
    },
    stream: [],
  }, 10_100)
  const completed = await callLogReport(agent, { cursor: waiting.cursor })
  assert.deepEqual(completed.entries[0].route, {
    provider: 'provider-live',
    model: 'model-live',
  })

  const failedConfig = { provider: 'provider-failed', model: 'model-failed' }
  await host.waterfall('agent/request', { agent, turn: 2, step: 1, signal: new AbortController().signal }, () => Promise.resolve(failedConfig))
  await host.append('assistant/attempt', {
    turn: 2,
    step: 1,
    stream: [{ type: 'chunk', time: 11_050, chunk: { type: 'finish', reason: {
      kind: 'error', failure: { code: 'RATE_LIMIT' },
    } } }],
  }, 11_060)
  const failed = await callLogReport(agent)
  const failedRequest = failed.entries.find(entry => entry.kind === 'request' && entry.turn === 2)
  assert.deepEqual(failedRequest.route, {
    provider: 'provider-failed',
    model: 'model-failed',
  })
})

test('request-finish backfills turn and step for a chunk-first request', async t => {
  const host = makeHost()
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agent = await host.addAgent('finish-backfill')
  markRunning(host, agent)
  host.emit('agent/assistant-stream', {
    agent,
    frame: { type: 'chunk', attemptId: 'finish-late', revision: 1, index: 0,
      chunk: { type: 'text-delta', index: 0, text: 'hello' } },
  })
  await host.waterfall('agent/request-finish', {
    agent,
    turn: 5,
    step: 2,
    attemptId: 'finish-late',
    config: { provider: 'provider-finish', model: 'model-finish' },
    reason: { kind: 'stop' },
    usage: { inputTokens: 10, cacheReadTokens: 20, cacheWriteTokens: 30, outputTokens: 4 },
    startTime: 1_000,
    endTime: 1_400,
    signal: new AbortController().signal,
  })
  const report = await callLogReport(agent)
  assert.equal(report.entries.length, 1)
  assert.equal(report.entries[0].turn, 5)
  assert.equal(report.entries[0].step, 2)
  assert.equal(report.entries[0].attempt, 1)
  assert.equal(report.entries[0].totalMs, 400)
})

test('request-finish observation stays outermost when an earlier middleware short-circuits next', async t => {
  const ctx = new Context()
  const agents = new Map()
  ctx.provide('agents', { list: () => [...agents.values()], get: id => agents.get(id) })
  ctx.on('agent/request-finish', () => Promise.resolve('handled-without-next'))
  const service = installSessionActivity(ctx)
  t.after(async () => { service.dispose(); await ctx.fiber.dispose() })
  const agent = {
    id: 'outer-finish',
    ctx,
    session: { id: 'outer-finish', seq: 0, readEvents: async () => [] },
  }
  agents.set(agent.id, agent)
  ctx.emit('agent/status', { agent, status: 'running' })
  ctx.emit('agent/assistant-stream', {
    agent,
    frame: { type: 'start', attemptId: 'outer', revision: 1, turn: 1, step: 1 },
  })
  const result = await ctx.waterfall('agent/request-finish', {
    agent,
    turn: 1,
    step: 1,
    attemptId: 'outer',
    config: { provider: 'provider-outer', model: 'model-outer' },
    reason: { kind: 'stop' },
    usage: { inputTokens: 5, cacheReadTokens: 5, cacheWriteTokens: 5, outputTokens: 5 },
    startTime: 1_000,
    endTime: 1_500,
    signal: new AbortController().signal,
  }, () => Promise.resolve('fallback'))
  assert.equal(result, 'handled-without-next')
  const report = await callLogReport(agent)
  assert.equal(report.entries[0].timingBasis, 'host')
  assert.equal(report.entries[0].totalMs, 500)
})

test('same-step retries stay separate and incomplete durable evidence remains unknown', async t => {
  const host = makeHost()
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agent = await host.addAgent('retry')
  const initial = await callLogReportFor(host.ctx, { sessionId: 'retry' })
  await host.append('assistant/attempt', {
    turn: 4,
    step: 1,
    stream: [
      { type: 'reasoning-chunks', time0: 3_100, index: 0, dt: [], texts: ['why'] },
      { type: 'chunk', time: 3_200, chunk: { type: 'finish', reason: {
        kind: 'error', failure: { code: 'RATE_LIMIT', message: 'Bearer never-copy' },
      } } },
    ],
  }, 3_210)
  await host.append('llm/retry', {
    retryId: 'r1', turn: 4, step: 1, provider: 'mock', mode: 'normal', policyKey: 'p',
    retry: 1, maxRetries: 3, delayMs: 250, failure: { code: 'RATE_LIMIT', message: 'never-copy' },
  }, 3_220)
  await host.append('llm/retry-started', { retryId: 'r1', turn: 4, step: 1, retry: 1 }, 3_470)
  await host.append('assistant/message', {
    turn: 4,
    step: 1,
    message: {
      role: 'assistant',
      content: [{ type: 'tool-call', id: 'x', name: 'read', arguments: '{"secret":true}' }],
    },
    stream: [
      { type: 'tool-call-chunks', time0: 3_600, index: 0, dt: [], id: 'x', name: 'read', args: ['{"secret":true}'] },
      { type: 'chunk', time: 3_700, chunk: { type: 'finish', reason: { kind: 'tool-calls' } } },
    ],
  }, 3_710)
  const report = await callLogReport(agent, { cursor: initial.cursor })
  const requests = report.entries.sort((a, b) => a.attempt - b.attempt)
  assert.equal(requests.length, 2)
  assert.equal(requests[0].status, 'failed')
  assert.deepEqual(requests[0].retry, {
    started: true, retry: 1, delayMs: 250, failureCode: 'RATE_LIMIT',
  })
  assert.deepEqual(requests[0].finish, { kind: 'error', code: 'RATE_LIMIT' })
  assert.deepEqual(requests[0].usage, {
    inputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, outputTokens: null,
  })
  assert.equal(requests[1].status, 'completed')
  assert.equal(requests[1].attempt, 2)
  assert.equal(requests[1].firstTextState, 'none')
  assert.equal(requests[1].timingBasis, 'unknown')
  assert.equal(requests[1].totalMs, null)
  assert.equal(json(report).includes('never-copy'), false)
  assert.equal(json(report).includes('{"secret":true}'), false)

  const incompleteHost = makeHost()
  t.after(async () => { incompleteHost.service.dispose(); await incompleteHost.ctx.fiber.dispose() })
  const other = await incompleteHost.addAgent('incomplete')
  await incompleteHost.append('assistant/attempt', { turn: 1, step: 1, stream: [] }, 4_000)
  const incomplete = await callLogReportFor(incompleteHost.ctx, { sessionId: 'incomplete' })
  assert.equal(incomplete.entries[0].status, 'unknown')
  assert.equal(incomplete.entries[0].firstTextState, 'unknown')
})

test('completed native tool before first poll binds once; verdict order controls reuse and compaction survives', async t => {
  const host = makeHost()
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agent = await host.addAgent('pre-open')
  markRunning(host, agent)
  const exec = { agent, callId: 'same', name: 'pwsh', arguments: { command: 'secret' }, definition: { name: 'pwsh' } }
  await host.append('tool/call', { turn: 2, step: 3, callId: 'same', name: 'pwsh', arguments: '{}' }, 5_000)
  await host.append('tool/result', {
    turn: 2, step: 3, message: { toolCallId: 'same', isError: false, content: [] },
  }, 5_120)
  recordToolAdmission(exec, { collection: 'protected', identity: 'id-one', managed: true })
  recordCompaction(exec, {
    decision: 'replace', mode: 'active', filter: 'shell', fidelity: 'semantic', reason: null,
    rawBytes: 900, afterBytes: 300, savedBytes: 600, rawTokens: 225, afterTokens: 75,
    estimator: 'utf16-4-v1', sidecarStored: true,
  })
  await host.waterfall('tools/execute', exec)
  host.emit('tools/result', exec, { isError: false, value: { exitCode: 1 }, content: [] })
  recordToolUse(exec, { accepted: true }) // late verdict
  const first = await callLogReport(agent)
  const tools = first.entries.filter(entry => entry.kind === 'tool')
  assert.equal(tools.length, 1, 'history replay must bind the already-final live entry')
  const tool = tools[0]
  assert.deepEqual(sortedKeys(tool), TOOL_KEYS)
  assert.equal(tool.startedAt, 5_000)
  assert.equal(tool.endedAt, 5_120)
  assert.equal(tool.durationMs, 120)
  assert.deepEqual(tool.protection, {
    collection: 'protected', managed: true, identityUnchanged: true, reused: true,
  })
  assert.equal(tool.status, 'succeeded')
  assert.equal(tool.exitCode, 1)
  assert.equal(tool.compaction.savedBytes, 600)
  assert.equal(tool.compaction.predicted, false)
  assert.equal(tool.compaction.applied, true)
  assert.equal(json(first).includes('secret'), false)

  // A successful managed call without the runtime verdict is not promoted.
  const pending = { agent, callId: 'pending', name: 'pending', definition: { name: 'pending' } }
  recordToolAdmission(pending, { collection: 'protected', identity: 'id-p', managed: true })
  host.emit('tools/result', pending, { isError: false, content: [] })
  let report = await callLogReport(agent)
  const pendingEntry = report.entries.find(entry => entry.toolName === 'pending')
  assert.equal(pendingEntry.protection.reused, false)
  assert.equal(pendingEntry.protection.identityUnchanged, false)
  assert.equal(pendingEntry.exitCode, null)
  recordToolUse(pending, { accepted: true })
  report = await callLogReport(agent)
  assert.equal(report.entries.find(entry => entry.toolName === 'pending').protection.reused, true)

  // A verdict before tools/result is also accepted, and a failure never reuses protection.
  const early = { agent, callId: 'early', name: 'early', definition: { name: 'early' } }
  recordToolAdmission(early, { collection: 'protected', identity: 'id-e', managed: true })
  recordToolUse(early, { accepted: true })
  host.emit('tools/result', early, { isError: false, value: { exitCode: 0 }, content: [] })
  const failed = { agent, callId: 'failed', name: 'failed', definition: { name: 'failed' } }
  recordToolAdmission(failed, { collection: 'protected', identity: 'id-f', managed: true })
  host.emit('tools/result', failed, { isError: true, error: { code: 'DENIED', message: 'private' }, content: [] })
  report = await callLogReport(agent)
  assert.equal(report.entries.find(entry => entry.toolName === 'early').protection.reused, true)
  const failedEntry = report.entries.find(entry => entry.toolName === 'failed')
  assert.equal(failedEntry.status, 'failed')
  assert.equal(failedEntry.errorCode, 'DENIED')
  assert.equal(failedEntry.protection.reused, false)
  assert.equal(failedEntry.exitCode, null)
  assert.equal(report.entries.find(entry => entry.toolName === 'early').exitCode, 0)
  assert.equal(json(report).includes('private'), false)

  const withInventory = await callLogReport(agent, {
    inventory: () => ({
      status: 'ready',
      base: { actual: 1, configured: 10, items: [{ name: 'base', identity: 'private-base-id' }] },
      protected: {
        actual: 2,
        configured: 2,
        enabled: true,
        items: [
          { name: 'pwsh', identity: 'id-one' },
          { name: 'pwsh', identity: 'id-other' },
        ],
      },
    }),
  })
  assert.deepEqual(withInventory.inventory, {
    status: 'ready',
    base: { actual: 1, configured: 10, items: ['base'] },
    protected: {
      actual: 2,
      configured: 2,
      enabled: true,
      items: [
        { name: 'pwsh', reuseCount: 1, lastUsedAt: withInventory.inventory.protected.items[0].lastUsedAt },
        { name: 'pwsh', reuseCount: 0, lastUsedAt: null },
      ],
    },
  })
  assert.equal(json(withInventory).includes('id-one'), false)
})

test('repeated native call ids in one step stay distinct and keep their own durations', async t => {
  const host = makeHost()
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agent = await host.addAgent('native-repeat')
  markRunning(host, agent)
  await host.append('tool/call', {
    turn: 1, step: 1, callId: 'same', name: 'pwsh', arguments: '{}',
  }, 1_000)
  await host.append('tool/result', {
    turn: 1, step: 1,
    message: { toolCallId: 'same', isError: false, content: [] },
  }, 1_100)
  await host.append('tool/call', {
    turn: 1, step: 1, callId: 'same', name: 'pwsh', arguments: '{}',
  }, 2_000)
  await host.append('tool/result', {
    turn: 1, step: 1,
    message: { toolCallId: 'same', isError: false, content: [] },
  }, 2_300)
  const report = await callLogReport(agent)
  const tools = report.entries.filter(entry => entry.kind === 'tool' && entry.toolName === 'pwsh')
  assert.equal(tools.length, 2)
  assert.deepEqual(tools.map(entry => entry.durationMs).sort((a, b) => a - b), [100, 300])
})

test('PTC events with repeated provider ids in separate steps never overwrite an earlier entry', async t => {
  const host = makeHost()
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agent = await host.addAgent('ptc')
  await callLogReportFor(host.ctx, { sessionId: 'ptc' })
  for (const [start, end] of [[7_000, 7_080], [8_000, 8_090]]) {
    await host.append('tool/ptc-dispatch-start', {
      rootCallId: 'root', parentCallId: 'program', subCallId: 'program:ptc:1', name: 'nested',
      arguments: { arbitrary: 'private' },
    }, start)
    await host.append('tool/ptc-dispatch', {
      rootCallId: 'root', parentCallId: 'program', subCallId: 'program:ptc:1', name: 'nested',
      arguments: { arbitrary: 'private' }, isError: false, content: [{ type: 'text', text: 'private' }],
    }, end)
  }
  const report = await callLogReport(agent)
  const entries = report.entries.filter(entry => entry.kind === 'tool' && entry.toolName === 'nested')
  assert.equal(entries.length, 2)
  assert.deepEqual(entries.map(entry => entry.durationMs).sort((a, b) => a - b), [80, 90])
  assert.equal(entries.every(entry => entry.origin === 'ptc' && entry.status === 'succeeded'), true)
  assert.equal(json(report).includes('private'), false)
})

test('retention entries are canonical, incremental, bounded and never attach a missing Agent', async t => {
  const host = makeHost()
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const unattached = { id: 'unattached', session: { id: 'unattached' } }
  assert.equal(recordRetentionChange(unattached, {
    cause: 'search',
    changes: [{ name: 'ghost', from: 'base', to: null, reason: 'capacity' }],
  }), false)
  await rejectCode(callLogReport(unattached), 'activity-unavailable')

  const agent = await host.addAgent('retention')
  const empty = await callLogReportFor(host.ctx, { sessionId: 'retention' })
  assert.equal(recordRetentionChange(agent, {
    cause: 'search',
    changes: [
      { name: 'alpha', from: 'base', to: null, reason: 'capacity', identity: 'private-id', args: { secret: 1 } },
      { name: 'beta', from: 'base', to: 'protected', reason: 'capacity' },
      { name: 'same', from: 'base', to: 'base', reason: 'capacity' },
      { name: 'bad', from: 'base', to: null, reason: 'unknown' },
    ],
  }), true)
  const first = await callLogReport(agent, { cursor: empty.cursor })
  assert.equal(first.reset, false)
  assert.equal(first.entries.length, 1)
  const entry = first.entries[0]
  assert.deepEqual(Object.keys(entry).sort(), ['at', 'cause', 'changes', 'id', 'kind'])
  assert.equal(entry.kind, 'retention')
  assert.equal(entry.cause, 'search')
  assert.equal(Number.isSafeInteger(entry.at), true)
  assert.deepEqual(entry.changes, [
    { name: 'alpha', from: 'base', to: null, reason: 'capacity' },
    { name: 'beta', from: 'base', to: 'protected', reason: 'capacity' },
  ])
  assert.equal(json(first).includes('private-id'), false)
  assert.equal(json(first).includes('secret'), false)

  assert.equal(recordRetentionChange(agent, {
    cause: 'reconcile',
    changes: [{ name: 'beta', from: 'protected', to: null, reason: 'eligibility-changed' }],
  }), true)
  const delta = await callLogReport(agent, { cursor: first.cursor })
  assert.equal(delta.reset, false)
  assert.equal(delta.entries.length, 1)
  assert.equal(delta.entries[0].cause, 'reconcile')
  assert.equal(delta.entries[0].changes[0].reason, 'eligibility-changed')
  const idle = await callLogReport(agent, { cursor: delta.cursor })
  assert.equal(idle.reset, false)
  assert.equal(idle.entries.length, 0)

  // The independent 20-entry retention bound expires cursors rather than dropping rows silently.
  const capHost = makeHost()
  t.after(async () => { capHost.service.dispose(); await capHost.ctx.fiber.dispose() })
  const capAgent = await capHost.addAgent('retention-cap')
  const capStart = await callLogReportFor(capHost.ctx, { sessionId: 'retention-cap' })
  recordRetentionChange(capAgent, {
    cause: 'search', changes: [{ name: 'tool-0', from: 'base', to: null, reason: 'capacity' }],
  })
  const capFirst = await callLogReport(capAgent, { cursor: capStart.cursor })
  for (let index = 1; index <= 20; index += 1) {
    assert.equal(recordRetentionChange(capAgent, {
      cause: 'search',
      changes: [{ name: `tool-${index}`, from: 'base', to: null, reason: 'capacity' }],
    }), true)
  }
  const capped = await callLogReport(capAgent, { cursor: capFirst.cursor })
  assert.equal(capped.reset, true)
  assert.equal(capped.entries.length, 20)
  assert.equal(capped.entries.every(item => item.kind === 'retention'), true)
  assert.equal(capped.entries.some(item => item.changes.some(change => change.name === 'tool-0')), false)

  // The shared total entry bound still wins when configured below the retention cap.
  const globalHost = makeHost({ limits: { entries: 4, revisions: 20 } })
  t.after(async () => { globalHost.service.dispose(); await globalHost.ctx.fiber.dispose() })
  const globalAgent = await globalHost.addAgent('global-cap')
  await callLogReportFor(globalHost.ctx, { sessionId: 'global-cap' })
  for (let index = 0; index < 5; index += 1) {
    recordRetentionChange(globalAgent, {
      cause: 'reconcile',
      changes: [{ name: `g-${index}`, from: 'protected', to: null, reason: 'protection-limit' }],
    })
  }
  const globallyCapped = await callLogReport(globalAgent)
  assert.equal(globallyCapped.entries.length, 4)
  assert.equal(globallyCapped.entries.every(item => item.kind === 'retention'), true)
})

test('search body+meta merge, latest same-identity delivery, verdict-gated success and redaction', async t => {
  const host = makeHost()
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agent = await host.addAgent('search')
  await callLogReportFor(host.ctx, { sessionId: 'search' })
  const meta = {
    protocol: 'dsh-tool-search/v3',
    discoverySnapshot: { orderedEntries: [
      { name: 'alpha', identity: 'id-a' },
      { name: 'candidate', identity: 'id-c' },
    ] },
  }
  const value = {
    protocol: 'dsh-tool-search/v3',
    query: 'select:alpha',
    matches: [{ name: 'alpha', found: true, description: 'private', parameters: {} }],
    discoveredTools: ['alpha'],
    alsoMatching: [{ name: 'candidate', purpose: 'private' }],
    discoverySnapshot: meta.discoverySnapshot,
  }
  const firstSearch = { agent, callId: 's1', name: 'retrieve', arguments: { query: 'select:alpha' } }
  host.emit('tools/result', firstSearch, { isError: false, value, meta, content: response(value) })
  const secondSearch = { agent, callId: 's2', name: 'retrieve', arguments: { query: 'select:alpha' } }
  host.emit('tools/result', secondSearch, { isError: false, value, meta, content: response(value) })
  let report = await callLogReport(agent)
  const searches = report.entries.filter(entry => entry.search).sort((a, b) => a.id.localeCompare(b.id))
  assert.equal(searches.length, 2)
  assert.deepEqual(sortedKeys(searches[0].search), SEARCH_KEYS)
  assert.equal(searches[0].search.type, 'named')
  assert.equal(searches[0].search.result, 'exact')
  assert.equal(searches[0].search.identityBasis, 'identity')
  assert.deepEqual(searches[0].search.loaded, [{
    name: 'alpha', identityKnown: true, callCount: 0, successCount: 0, failureCount: 0, callStatus: null,
  }])
  assert.deepEqual(searches[0].search.candidates, [{ name: 'candidate' }])
  assert.equal(json(report).includes('private'), false)

  const definition = { name: 'alpha' }
  const failed = { agent, callId: 'a1', name: 'alpha', definition, arguments: { secret: 'x' } }
  recordToolAdmission(failed, { collection: 'base', identity: 'id-a', managed: true })
  host.emit('tools/result', failed, { isError: true, error: { code: 'FAIL' }, content: [] })
  const passing = { agent, callId: 'a2', name: 'alpha', definition, arguments: { secret: 'x' } }
  recordToolAdmission(passing, { collection: 'base', identity: 'id-a', managed: true })
  host.emit('tools/result', passing, { isError: false, content: [] })
  report = await callLogReport(agent)
  const beforeVerdict = report.entries.filter(entry => entry.search).sort((a, b) => a.id.localeCompare(b.id))[1]
  assert.equal(beforeVerdict.search.loaded[0].successCount, 0, 'verdict is required before success is counted')
  assert.equal(beforeVerdict.search.loaded[0].failureCount, 1)
  recordToolUse(passing, { accepted: true })
  report = await callLogReport(agent)
  const afterVerdict = report.entries.filter(entry => entry.search).sort((a, b) => a.id.localeCompare(b.id))
  assert.equal(afterVerdict[0].search.loaded[0].callCount, 0)
  assert.equal(afterVerdict[1].search.loaded[0].callCount, 2)
  assert.equal(afterVerdict[1].search.loaded[0].successCount, 1)
  assert.equal(afterVerdict[1].search.loaded[0].failureCount, 1)
  assert.equal(afterVerdict[1].search.loaded[0].callStatus, 'success')

  const zeroValue = {
    protocol: 'dsh-tool-search/v3',
    query: 'api_key=sk-secret-value',
    matches: [],
    alsoMatching: [{ name: 'read' }],
    discoverySnapshot: { orderedEntries: [] },
  }
  const zeroExec = { agent, callId: 'zero', name: 'search', arguments: { query: 'api_key=sk-secret-value', max_results: 2 } }
  host.emit('tools/result', zeroExec, { isError: false, value: zeroValue, meta: {
    protocol: 'dsh-tool-search/v3', discoverySnapshot: zeroValue.discoverySnapshot,
  }, content: response(zeroValue) })
  const browseValue = { protocol: BROWSE_PROTOCOL, mode: 'browse', entries: [{ name: 'read' }], total: 1 }
  const browseExec = { agent, callId: 'browse', name: 'search', arguments: { mode: 'browse', query: 'read', max_results: 3 } }
  host.emit('tools/result', browseExec, { isError: false, value: browseValue, content: response(browseValue) })
  const shell = { agent, callId: 'shell', name: 'shell', arguments: { query: 'x', command: 'do-not-store', max_results: 1 } }
  host.emit('tools/result', shell, { isError: false, content: [] })
  report = await callLogReport(agent)
  const zero = report.entries.find(entry => entry.search?.result === 'zero')
  assert.equal(zero.search.query, null)
  assert.equal(zero.search.queryOmittedReason, 'privacy-redacted')
  assert.equal(report.notes.includes('search-redacted'), true)
  const browse = report.entries.find(entry => entry.search?.type === 'browse')
  assert.equal(browse.search.result, 'browse')
  assert.deepEqual(browse.search.candidates, [{ name: 'read' }])
  assert.equal(report.entries.find(entry => entry.toolName === 'shell').search, null)
  assert.equal(json(report).includes('do-not-store'), false)
})

test('incremental report carries search follow-up counts while result-only tool duration stays unknown', async t => {
  const host = makeHost()
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agent = await host.addAgent('incremental-search')
  const opened = await callLogReportFor(host.ctx, { sessionId: 'incremental-search' })
  const value = {
    protocol: 'dsh-tool-search/v3',
    query: 'select:alpha',
    matches: [{ name: 'alpha', found: true, description: 'private', parameters: {} }],
    discoverySnapshot: { orderedEntries: [{ name: 'alpha', identity: 'id-alpha' }] },
  }
  host.emit('tools/result', {
    agent, callId: 'search-1', name: 'tool_search', arguments: { query: 'select:alpha' },
  }, {
    isError: false,
    value,
    meta: { protocol: 'dsh-tool-search/v3', discoverySnapshot: value.discoverySnapshot },
    content: response(value),
  })
  const searched = await callLogReport(agent, { cursor: opened.cursor })
  const searchEntry = searched.entries.find(entry => entry.search)
  assert.equal(searchEntry.durationMs, null, 'a result without an observed start is not a zero-duration call')
  assert.equal(searchEntry.search.loaded[0].successCount, 0)

  const followUp = {
    agent,
    callId: 'follow-up',
    name: 'alpha',
    definition: { name: 'alpha' },
    arguments: { secret: 'private-argument' },
  }
  recordToolAdmission(followUp, { collection: 'base', identity: 'id-alpha', managed: true })
  host.emit('tools/result', followUp, { isError: false, value: { exitCode: 0 }, content: [] })
  recordToolUse(followUp, { accepted: true })
  const changed = await callLogReport(agent, { cursor: searched.cursor })
  const updatedSearch = changed.entries.find(entry => entry.id === searchEntry.id)
  assert.ok(updatedSearch, 'follow-up success must arrive through the incremental cursor')
  assert.equal(updatedSearch.search.loaded[0].callCount, 1)
  assert.equal(updatedSearch.search.loaded[0].successCount, 1)
  const tool = changed.entries.find(entry => entry.kind === 'tool' && entry.toolName === 'alpha')
  assert.ok(tool)
  assert.equal(tool.durationMs, null)
  assert.equal(tool.exitCode, 0)
  assert.equal(json(changed).includes('private-argument'), false)
})

test('live events project before the first panel open so search follow-up attribution is not missed', async t => {
  const host = makeHost()
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agent = await host.addAgent('live-before-open')
  markRunning(host, agent)
  const value = {
    protocol: 'dsh-tool-search/v3',
    query: 'select:alpha',
    matches: [{ name: 'alpha', found: true, description: 'private', parameters: {} }],
    discoverySnapshot: { orderedEntries: [{ name: 'alpha', identity: 'id-alpha' }] },
  }
  await host.append('tool/result', {
    turn: 1,
    step: 1,
    message: {
      role: 'tool',
      toolCallId: 'search-live',
      isError: false,
      content: response(value),
    },
    meta: { protocol: 'dsh-tool-search/v3', discoverySnapshot: value.discoverySnapshot },
  }, 9_000)
  // The full event above was projected immediately; no panel read initialized the tracker yet.
  const followUp = {
    agent,
    callId: 'follow-up-live',
    name: 'alpha',
    definition: { name: 'alpha' },
    arguments: { secret: 'private-live-argument' },
  }
  recordToolAdmission(followUp, { collection: 'base', identity: 'id-alpha', managed: true })
  host.emit('tools/result', followUp, { isError: false, content: [] })
  recordToolUse(followUp, { accepted: true })

  const first = await callLogReport(agent)
  const searches = first.entries.filter(entry => entry.search)
  assert.equal(searches.length, 1, 'history replay must not duplicate the already-projected live result')
  assert.equal(searches[0].search.loaded[0].callCount, 1)
  assert.equal(searches[0].search.loaded[0].successCount, 1)
  assert.equal(json(first).includes('private-live-argument'), false)
})

test('live events beginning at session seq zero are not replayed on first initialization', async t => {
  const host = makeHost()
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agent = await host.addAgent('live-zero')
  markRunning(host, agent)
  await host.append('llm/retry', {
    retryId: 'live-zero-retry',
    turn: 1,
    step: 1,
    retry: 1,
    maxRetries: 2,
    delayMs: 10,
    failure: { code: 'RATE_LIMIT' },
  }, 8_000)
  await host.append('llm/retry-started', {
    retryId: 'live-zero-retry',
    turn: 1,
    step: 1,
    retry: 1,
  }, 8_010)
  const report = await callLogReport(agent)
  assert.equal(report.entries.length, 1)
  assert.equal(report.entries[0].retry.started, true)
})

test('history replay stays behind live requests, preserves live route and orders same-step attempts', async t => {
  const oldEvents = [
    {
      seq: 0,
      time: 1_000,
      type: 'request/header',
      data: { header: { config: { provider: 'provider-old', model: 'model-old' } }, reason: 'initial' },
    },
    {
      seq: 1,
      time: 1_100,
      type: 'llm/retry',
      data: {
        retryId: 'old-attempt', turn: 2, step: 1, retry: 1, maxRetries: 2, delayMs: 10,
        failure: { code: 'RATE_LIMIT' },
      },
    },
    {
      seq: 2,
      time: 1_120,
      type: 'llm/retry-started',
      data: { retryId: 'old-attempt', turn: 2, step: 1, retry: 1 },
    },
  ]
  const host = makeHost({ events: oldEvents })
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agent = await host.addAgent('history-live-merge')
  markRunning(host, agent)
  await host.waterfall('agent/request', {
    agent, turn: 2, step: 1, signal: new AbortController().signal,
  }, () => Promise.resolve({ provider: 'provider-live', model: 'model-live' }))
  host.emit('agent/assistant-stream', {
    agent,
    frame: { type: 'start', attemptId: 'live-attempt', revision: 1, turn: 2, step: 1 },
  })

  const report = await callLogReport(agent)
  const requests = report.entries.filter(entry => entry.kind === 'request')
  assert.equal(requests.length, 2)
  const historical = requests.find(entry => entry.status === 'failed')
  const live = requests.find(entry => entry.status === 'waiting')
  assert.ok(historical)
  assert.ok(live)
  assert.equal(historical.retry.failureCode, 'RATE_LIMIT')
  assert.equal(historical.retry.started, true)
  assert.equal(historical.attempt, 1)
  assert.equal(live.attempt, 2)
  assert.equal(live.active, true)
  assert.deepEqual(live.route, { provider: 'provider-live', model: 'model-live' })
})

test('turn/end error closes only its turn and keeps the structured failure code', async t => {
  const host = makeHost()
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agent = await host.addAgent('turn-error')
  markRunning(host, agent)
  await host.waterfall('agent/request', {
    agent, turn: 7, step: 1, signal: new AbortController().signal,
  }, () => Promise.resolve({ provider: 'provider-error', model: 'model-error' }))
  host.emit('agent/assistant-stream', {
    agent,
    frame: { type: 'start', attemptId: 'turn-error-attempt', revision: 1, turn: 7, step: 1 },
  })
  await host.append('turn/end', {
    turn: 7,
    reason: { kind: 'error', error: { code: 'RATE_LIMIT', message: 'private failure detail' } },
  }, 3_000)
  const report = await callLogReport(agent)
  assert.equal(report.entries.length, 1)
  assert.equal(report.entries[0].status, 'failed')
  assert.deepEqual(report.entries[0].finish, { kind: 'error', code: 'RATE_LIMIT' })
  assert.equal(json(report).includes('private failure detail'), false)
})

test('historical searches cannot claim follow-up counts that the plugin did not observe', async t => {
  const host = makeHost()
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  await host.addAgent('historical-search')
  const value = {
    protocol: 'dsh-tool-search/v3',
    query: 'select:alpha',
    matches: [{ name: 'alpha', found: true, description: 'private', parameters: {} }],
    discoverySnapshot: { orderedEntries: [{ name: 'alpha', identity: 'id-alpha' }] },
  }
  await host.append('tool/result', {
    turn: 1,
    step: 1,
    message: {
      role: 'tool',
      toolCallId: 'historical-search',
      isError: false,
      content: response(value),
    },
    meta: { protocol: 'dsh-tool-search/v3', discoverySnapshot: value.discoverySnapshot },
  }, 7_000)
  const report = await callLogReportFor(host.ctx, { sessionId: 'historical-search' })
  const search = report.entries.find(entry => entry.search).search
  assert.equal(search.loaded[0].callCount, null)
  assert.equal(search.loaded[0].successCount, null)
  assert.equal(search.loaded[0].failureCount, null)
})

test('recall resolves uniquely, rejects repeated target ids, and preserves canonical cost fields', async t => {
  const host = makeHost()
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agent = await host.addAgent('recall')
  await callLogReportFor(host.ctx, { sessionId: 'recall' })
  const original = { agent, callId: 'original', name: 'pwsh', definition: { name: 'pwsh' }, arguments: { command: 'secret' } }
  recordToolAdmission(original, { collection: 'protected', identity: 'id-orig', managed: true })
  recordToolUse(original, { accepted: true })
  recordCompaction(original, {
    decision: 'shadow-replace', mode: 'shadow', filter: 'shell', fidelity: 'semantic', reason: 'shadow-mode',
    rawBytes: 500, afterBytes: 200, savedBytes: 300, rawTokens: 125, afterTokens: 50,
    estimator: 'utf16-4-v1', sidecarStored: true,
  })
  host.emit('tools/result', original, { isError: false, content: [] })
  const recall = { agent, callId: 'recall-1', name: 'output_recall', definition: { name: 'output_recall' }, arguments: {} }
  recordRecall(recall, {
    targetCallId: 'original', selectorKind: 'selector:lines', outcome: 'hit',
    requestBytes: 30, recalledBytes: 80, recordPresent: true,
  })
  host.emit('tools/result', recall, { isError: false, content: [] })
  let report = await callLogReport(agent)
  const target = report.entries.find(entry => entry.toolName === 'pwsh')
  assert.equal(target.protectedReuse, undefined)
  assert.equal(target.protection.reused, true)
  assert.equal(target.compaction.predicted, true)
  assert.deepEqual(target.recalls, [{
    selectorKind: 'selector:lines',
    outcome: 'hit',
    requestBytes: 30,
    recalledBytes: 80,
    recordPresent: true,
    targetResolved: true,
    targetToolName: 'pwsh',
  }])
  assert.equal(json(report).includes('recall-1'), false)

  await host.append('tool/call', { turn: 2, step: 2, callId: 'original', name: 'pwsh', arguments: '{}' }, 20_000)
  await host.append('tool/result', {
    turn: 2,
    step: 2,
    message: {
      toolCallId: 'original',
      isError: false,
      content: [{ type: 'text', text: '{"exitCode":1}' }],
    },
  }, 20_010)
  const ambiguous = { agent, callId: 'recall-2', name: 'output_recall', definition: { name: 'output_recall' }, arguments: {} }
  recordRecall(ambiguous, {
    targetCallId: 'original', selectorKind: 'selector:full', outcome: 'hit',
    requestBytes: 10, recalledBytes: 20, recordPresent: true,
  })
  host.emit('tools/result', ambiguous, { isError: false, content: [] })
  report = await callLogReport(agent)
  const unresolved = report.entries.find(entry => entry.toolName === 'output_recall' && entry.recalls?.length === 1)
  assert.equal(unresolved.recalls[0].targetResolved, false)
  const pwshEntries = report.entries.filter(entry => entry.toolName === 'pwsh')
  assert.equal(pwshEntries.reduce((n, e) => n + (e.recalls?.length ?? 0), 0), 1)
  assert.equal(pwshEntries.find(entry => entry.startedAt === 20_000).exitCode, null)

  const orphan = { agent, callId: 'recall-3', name: 'output_recall', definition: { name: 'output_recall' }, arguments: {} }
  recordRecall(orphan, {
    targetCallId: null, selectorKind: 'selector:full', outcome: 'recall-unavailable',
    requestBytes: 8, recalledBytes: 9, recordPresent: false,
  })
  host.emit('tools/result', orphan, { isError: false, content: [] })
  report = await callLogReport(agent)
  assert.equal(report.entries.some(entry => entry.recalls?.some(item => item.recordPresent === false && item.targetResolved === false)), true)
})

test('cursor is incremental, deduplicated, resets on eviction, and bounded history is marked', async t => {
  const host = makeHost({ limits: { entries: 2, revisions: 4, initialEvents: 3 } })
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agent = await host.addAgent('cursor')
  const firstEmpty = await callLogReportFor(host.ctx, { sessionId: 'cursor' })
  assert.equal(firstEmpty.cursor, 0)
  const one = { agent, callId: 'one', name: 'one' }
  await host.append('tool/call', { turn: 1, step: 1, callId: 'one', name: 'one', arguments: '{}' }, 39_000)
  host.emit('tools/result', one, { isError: false, content: [] })
  let report = await callLogReport(agent, { cursor: firstEmpty.cursor })
  assert.equal(report.reset, false)
  assert.deepEqual(report.entries.map(entry => entry.toolName), ['one'])
  const cursor1 = report.cursor
  await host.append('tool/result', { turn: 1, step: 1, message: { toolCallId: 'one', isError: false, content: [] } }, 40_050)
  const two = { agent, callId: 'two', name: 'two' }
  host.emit('tools/result', two, { isError: false, content: [] })
  report = await callLogReport(agent, { cursor: cursor1 })
  assert.equal(report.reset, false)
  assert.deepEqual(new Set(report.entries.map(entry => entry.toolName)), new Set(['one', 'two']))
  const cursor2 = report.cursor
  const same = await callLogReport(agent, { cursor: cursor2 })
  assert.equal(same.reset, false)
  assert.equal(same.entries.length, 0)
  host.emit('tools/result', { agent, callId: 'three', name: 'three' }, { isError: false, content: [] })
  report = await callLogReport(agent, { cursor: cursor2 })
  assert.equal(report.reset, true)
  assert.deepEqual(report.entries.map(entry => entry.toolName).sort(), ['three', 'two'])

  const historyEvents = Array.from({ length: 8 }, (_, seq) => ({
    seq,
    time: 30_000 + seq,
    type: 'tool/call',
    data: { turn: seq, step: 0, callId: `h-${seq}`, name: `history-${seq}`, arguments: '{}' },
  }))
  const boundedHost = makeHost({ events: historyEvents, limits: { entries: 20, revisions: 20, initialEvents: 3 } })
  t.after(async () => { boundedHost.service.dispose(); await boundedHost.ctx.fiber.dispose() })
  const boundedAgent = await boundedHost.addAgent('bounded')
  const bounded = await callLogReportFor(boundedHost.ctx, { sessionId: 'bounded' })
  assert.equal(bounded.notes.includes('history-limited'), true)
  assert.equal(bounded.entries.every(entry => entry.status === 'unknown' && entry.active === false), true)
})

test('evicted entries release stale request indexes instead of capturing later events', async t => {
  const host = makeHost({ limits: { entries: 1, revisions: 20 } })
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agent = await host.addAgent('evict-index')
  await callLogReportFor(host.ctx, { sessionId: 'evict-index' })
  const message = turn => ({
    turn,
    step: 1,
    message: { role: 'assistant', content: [] },
    stream: [],
  })
  await host.append('assistant/message', message(1), 10_000)
  await host.append('assistant/message', message(2), 11_000)
  await host.append('llm/retry', {
    retryId: 'retry-after-eviction',
    turn: 1,
    step: 1,
    retry: 1,
    maxRetries: 2,
    delayMs: 25,
    failure: { code: 'RATE_LIMIT' },
  }, 12_000)
  const report = await callLogReport(agent)
  assert.equal(report.entries.length, 1)
  assert.equal(report.entries[0].turn, 1)
  assert.equal(report.entries[0].retry.failureCode, 'RATE_LIMIT')
})

test('lifecycle attaches only running or first-opened Agents and never records idle background work', async t => {
  const ctx = new Context()
  const agents = new Map()
  const makeAgent = (id, status) => ({
    id,
    status,
    ctx,
    session: { id, seq: 0, readEvents: async () => [] },
  })
  const idle = makeAgent('idle', 'idle')
  const running = makeAgent('running', 'running')
  agents.set(idle.id, idle)
  agents.set(running.id, running)
  ctx.provide('agents', {
    list: () => [...agents.values()],
    get: id => agents.get(id),
  })
  const service = installSessionActivity(ctx)
  t.after(async () => { service.dispose(); await ctx.fiber.dispose() })

  await rejectCode(callLogReport(idle), 'activity-unavailable')
  assert.equal(recordRetentionChange(idle, {
    cause: 'search',
    changes: [{ name: 'idle', from: 'base', to: null, reason: 'capacity' }],
  }), false)
  const runningReport = await callLogReport(running)
  assert.equal(runningReport.reset, true)
  const opened = await callLogReportFor(ctx, { sessionId: 'idle' })
  assert.equal(opened.reset, true)

  const created = makeAgent('created', 'idle')
  agents.set(created.id, created)
  ctx.emit('agent/created', { agent: created, source: 'startup' })
  ctx.emit('tools/result', { agent: created, callId: 'ignored', name: 'ignored' }, { isError: false, content: [] })
  await rejectCode(callLogReport(created), 'activity-unavailable')

  created.status = 'running'
  ctx.emit('agent/status', { agent: created, status: 'running' })
  ctx.emit('tools/result', { agent: created, callId: 'captured', name: 'captured' }, { isError: false, content: [] })
  const captured = await callLogReport(created)
  assert.equal(captured.entries.some(entry => entry.toolName === 'captured'), true)
})

test('hover summary reads current inventory without attaching the Agent or reading session history', async t => {
  const ctx = new Context()
  const agents = new Map()
  let historyReads = 0
  const agent = {
    id: 'hover',
    ctx,
    session: {
      id: 'hover',
      seq: 0,
      readEvents: async () => {
        historyReads += 1
        throw new Error('hover summary must not read history')
      },
    },
  }
  agents.set(agent.id, agent)
  ctx.provide('agents', {
    list: () => [...agents.values()],
    get: id => agents.get(id),
  })
  const service = installSessionActivity(ctx)
  t.after(async () => { service.dispose(); await ctx.fiber.dispose() })

  const summary = await callLogReportFor(ctx, { sessionId: 'hover', summary: true }, {
    inventory: target => {
      assert.equal(target, agent)
      return {
        status: 'ready',
        base: {
          actual: 8,
          configured: 20,
          items: [{ name: 'read_file', identity: 'private-base-id' }],
        },
        protected: {
          actual: 3,
          configured: 4,
          enabled: true,
          items: [{ name: 'pwsh', identity: 'private-protected-id' }],
        },
      }
    },
  })
  assert.deepEqual(sortedKeys(summary), ['generatedAt', 'inventory', 'summary'])
  assert.equal(summary.summary, true)
  assert.equal(Number.isSafeInteger(summary.generatedAt), true)
  assert.deepEqual(summary.inventory, {
    status: 'ready',
    base: { actual: 8, configured: 20 },
    protected: {
      actual: 3,
      configured: 4,
      enabled: true,
    },
  })
  assert.equal(json(summary).includes('private-'), false)
  assert.equal(historyReads, 0)
  await rejectCode(callLogReport(agent), 'activity-unavailable')

  await rejectCode(callLogReportFor(ctx, { sessionId: 'missing', summary: true }), 'session-unavailable')
  agent.ctx = new Context()
  await rejectCode(callLogReportFor(ctx, { sessionId: 'hover', summary: true }), 'session-unavailable')
})

test('configured memory bounds are lowered and idle Agent LRU eviction is enforced', async t => {
  assert.equal(ACTIVITY_LIMITS.agents, 16)
  assert.equal(ACTIVITY_LIMITS.entries, 120)
  assert.equal(ACTIVITY_LIMITS.revisions, 300)
  assert.equal(ACTIVITY_LIMITS.initialEvents, 1200)
  assert.equal(ACTIVITY_LIMITS.retentionEntries, 20)
  assert.equal(ACTIVITY_LIMITS.recalls, 10)

  const host = makeHost()
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agents = []
  for (let index = 0; index < 17; index += 1) {
    const agent = await host.addAgent(`lru-${index}`)
    agents.push(agent)
    await new Promise(resolve => setTimeout(resolve, 2))
    await callLogReportFor(host.ctx, { sessionId: agent.id })
  }
  await rejectCode(callLogReport(agents[0]), 'activity-unavailable')
  assert.equal((await callLogReport(agents[1])).reset, true)
  assert.equal((await callLogReport(agents[16])).reset, true)

  // The shared 120-entry cap still applies with the default configuration.
  const totalHost = makeHost()
  t.after(async () => { totalHost.service.dispose(); await totalHost.ctx.fiber.dispose() })
  const totalAgent = await totalHost.addAgent('total-cap')
  await callLogReportFor(totalHost.ctx, { sessionId: 'total-cap' })
  for (let index = 0; index < 121; index += 1) {
    totalHost.emit('tools/result', {
      agent: totalAgent,
      callId: `total-${index}`,
      name: `total-${index}`,
    }, { isError: false, content: [] })
  }
  const totalReport = await callLogReport(totalAgent)
  assert.equal(totalReport.entries.length, 120)
})

test('selection is exact, failures throw coded errors, cleanup rejects stale work, install is idempotent', async t => {
  const host = makeHost()
  t.after(async () => { host.service.dispose(); await host.ctx.fiber.dispose() })
  const agent = await host.addAgent('exact')
  assert.equal(selectLiveAgent(host.ctx, 'exact'), agent)
  assert.equal(selectLiveAgent(host.ctx, 'missing'), null)
  await rejectCode(callLogReportFor(host.ctx, {}), 'session-required')
  await rejectCode(callLogReportFor(host.ctx, { sessionId: 'missing' }), 'session-unavailable')
  const foreign = await host.addAgent('foreign')
  foreign.ctx = new Context()
  assert.equal(selectLiveAgent(host.ctx, 'foreign'), null)
  assert.equal(installSessionActivity(host.ctx), host.service)
  assert.equal(sessionActivityFor(host.ctx), host.service)
  const uninstalled = new Context()
  assert.equal(sessionActivityFor(uninstalled), null)
  await rejectCode(callLogReportFor(uninstalled, { sessionId: 'exact' }), 'activity-unavailable')
  await host.service.dispose()
  assert.equal(sessionActivityFor(host.ctx), null)
  await rejectCode(callLogReport(agent), 'activity-unavailable')

  let release
  const deferred = new Promise(resolve => { release = resolve })
  const slow = makeHost({ readEvents: () => () => deferred })
  t.after(async () => { slow.service.dispose(); await slow.ctx.fiber.dispose() })
  const slowAgent = await slow.addAgent('slow')
  const pending = callLogReportFor(slow.ctx, { sessionId: 'slow' })
  slow.ctx.emit('agent/disposed', { agent: slowAgent })
  release([{ seq: 0, time: 1, type: 'turn/start', data: { turn: 1 } }])
  await rejectCode(pending, 'session-closed')
})

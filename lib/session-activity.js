// Root-scoped, bounded, read-only session activity tracker.

import { rootContextOf } from './host-context.js'
import {
  ACTIVITY_LIMITS,
  canonicalInventory,
  cacheHitOf,
  chunkHasToolCall,
  chunkHasVisibleText,
  emptyUsage,
  errorWithCode,
  finiteTime,
  hasNonWhitespace,
  inspectDurableStream,
  isTokenDelta,
  normalizeRoute,
  normalizeUsage,
  projectEntry,
  safeCode,
  safeCount,
  safeKey,
  publicRecall,
} from './session-activity-format.js'
import {
  evaluateProtection,
  latestSearchDelivery,
  normalizeCompaction,
  normalizeRecall,
  parseSearchEvidence,
  recordSearchCall,
  recordSearchDelivery,
  resolveRecallTarget,
  searchArgumentsHint,
  searchPayloadFromDurable,
  searchPayloadFromExecution,
} from './session-activity-evidence.js'

const rootServices = new WeakMap()
const activityByAgent = new WeakMap()
const executionRecords = new WeakMap()

function rememberRecordActivity(record, activity) {
  record.activityRef = new WeakRef(activity)
  return record
}

function serviceOf(ctx, name) {
  try {
    return typeof ctx?.get === 'function' ? ctx.get(name) : null
  } catch {
    return null
  }
}

function agentBelongsToRoot(agent, root) {
  if (!agent || typeof agent !== 'object') return false
  if (agent.ctx && typeof agent.ctx === 'object') return rootContextOf(agent.ctx) === root
  if (agent.session?.ctx && typeof agent.session.ctx === 'object') return rootContextOf(agent.session.ctx) === root
  return false
}

function liveAgentsForRoot(ctx) {
  const root = rootContextOf(ctx)
  const registry = serviceOf(ctx, 'agents')
  if (!registry || typeof registry.list !== 'function') return []
  try {
    const listed = registry.list()
    return Array.isArray(listed) ? listed.filter(agent => agentBelongsToRoot(agent, root)) : []
  } catch {
    return []
  }
}

/** Exact current-root live Agent lookup. Never resumes or falls back to a recent Agent. */
export function selectLiveAgent(ctx, sessionId) {
  if (typeof sessionId !== 'string' || sessionId.trim() === '') return null
  const registry = serviceOf(ctx, 'agents')
  if (!registry) return null
  const root = rootContextOf(ctx)
  let agent = null
  try {
    if (typeof registry.get === 'function') {
      agent = registry.get(sessionId) ?? null
    } else if (typeof registry.list === 'function') {
      const listed = registry.list()
      agent = Array.isArray(listed) ? listed.find(entry => entry?.id === sessionId) ?? null : null
    }
  } catch {
    return null
  }
  if (!agent || !agentBelongsToRoot(agent, root)) return null
  return agent.id === sessionId && agent.session?.id === sessionId ? agent : null
}

function createActivity(service, agent) {
  return {
    service,
    sessionId: agent.session.id,
    agentRef: new WeakRef(agent),
    sessionRef: new WeakRef(agent.session),
    disposed: false,
    initialized: false,
    initializing: null,
    lastEventSeq: -1,
    liveFromSeq: null,
    liveRanges: [],
    history: { ok: false, complete: false, truncated: false, fromSeq: null, toSeq: null, reason: 'not-read' },
    entries: new Map(),
    order: [],
    searches: new Map(),
    deliveries: new Map(),
    reuseByTool: new Map(),
    reuseIdentities: new Map(),
    counters: { entry: 0, request: 0, tool: 0, search: 0, revision: 0 },
    resetFloor: 0,
    route: null,
    requestAttempts: new Map(),
    requestsByStep: new Map(),
    settlementRequests: new Map(),
    toolNative: new Map(),
    nativeStarts: new Map(),
    ptcStarts: new Map(),
    ptcOpen: new Map(),
    liveCalls: new Map(),
    observedLive: false,
    statusRunning: false,
    hasRedactedQuery: false,
    lastUsed: Date.now(),
  }
}

function allocateEntry(activity, kind, fields) {
  if (kind === 'retention') {
    while ([...activity.entries.values()].filter(entry => entry.kind === 'retention').length
      >= activity.service.options.retentionEntries) evictOldest(activity, 'retention')
  }
  activity.counters.entry += 1
  const prefix = kind === 'request' ? 'r' : kind === 'retention' ? 'c' : 't'
  const entry = {
    id: `${prefix}${activity.counters.entry}`,
    kind,
    order: activity.counters.entry,
    revision: 0,
    signature: null,
    ...fields,
  }
  activity.entries.set(entry.id, entry)
  activity.order.push(entry.id)
  while (activity.entries.size > activity.service.options.entries) evictOldest(activity)
  touchEntry(activity, entry)
  return entry
}

function removeEntry(activity, victimId) {
  const victim = activity.entries.get(victimId)
  if (!victim) return
  activity.entries.delete(victimId)
  const index = activity.order.indexOf(victimId)
  if (index >= 0) activity.order.splice(index, 1)
  const dropIndex = (map, key) => {
    if (key !== null && key !== undefined && map.get(key) === victimId) map.delete(key)
  }
  const turnStep = stepKey(victim.turn, victim.step)
  if (turnStep !== null) {
    const requests = activity.requestsByStep.get(turnStep)
    if (requests) {
      const remaining = requests.filter(entry => entry !== victim)
      if (remaining.length === 0) activity.requestsByStep.delete(turnStep)
      else activity.requestsByStep.set(turnStep, remaining)
    }
  }
  if (victim.searchId !== null && victim.searchId !== undefined) {
    activity.searches.delete(victim.searchId)
    for (const [name, delivery] of activity.deliveries) {
      if (delivery.searchId === victim.searchId) activity.deliveries.delete(name)
    }
  }
  dropIndex(activity.requestAttempts, victim.attemptId)
  dropIndex(activity.settlementRequests, victim.settlementSeq)
  dropIndex(activity.toolNative, victim.key)
  dropIndex(activity.nativeStarts, victim.nativeStartSeq)
  dropIndex(activity.ptcStarts, victim.ptcStartSeq)
  dropIndex(activity.ptcOpen, victim.ptcTuple)
  dropIndex(activity.liveCalls, victim.callId)
  activity.counters.revision += 1
  activity.resetFloor = activity.counters.revision + 1
}

function evictOldest(activity, kind = null) {
  const candidates = activity.order.filter((id) => {
    const entry = activity.entries.get(id)
    return entry && (!kind || entry.kind === kind) && entry.active !== true
  }).concat(activity.order.filter((id) => {
    const entry = activity.entries.get(id)
    return entry && (!kind || entry.kind === kind) && entry.active === true
  }))
  const historical = candidates.filter((id) => activity.entries.get(id)?.historical === true)
  const victimId = historical.find(id => activity.entries.get(id)?.active !== true)
    ?? candidates.find(id => activity.entries.get(id)?.historical !== true)
    ?? historical[0]
    ?? candidates[0]
  if (!victimId) return
  removeEntry(activity, victimId)
}

function project(activity, entry) {
  return projectEntry(entry, entry.searchId ? activity.searches.get(entry.searchId) : null)
}

function touchEntry(activity, entry) {
  const view = project(activity, entry)
  const signature = JSON.stringify(view)
  if (entry.signature === signature) return false
  entry.signature = signature
  activity.counters.revision += 1
  entry.revision = activity.counters.revision
  activity.lastUsed = Date.now()
  return true
}

function requestFields(activity, turn, step, live, historical = false) {
  return {
    sequence: ++activity.counters.request,
    attempt: 1,
    turn: Number.isSafeInteger(turn) ? turn : null,
    step: Number.isSafeInteger(step) ? step : null,
    status: 'waiting',
    active: live === true,
    live: live === true,
    final: false,
    startedAt: null,
    observedStartedAt: null,
    observedEndedAt: null,
    endedAt: null,
    endedAtSource: null,
    timingBasis: 'unknown',
    firstTokenMs: null,
    firstTokenAt: null,
    firstTextAt: null,
    firstTextMs: null,
    firstTextState: live === true ? 'pending' : 'unknown',
    totalMs: null,
    speed: null,
    speedBasis: null,
    route: activity.route ? { ...activity.route } : null,
    usage: emptyUsage(),
    cacheHit: null,
    retry: null,
    finish: null,
    attemptId: null,
    settlementSeq: null,
    durableApplied: false,
    durableAt: null,
    sawToolCall: false,
    textEvidenceKnown: false,
    streamComplete: false,
    historical,
  }
}

function createRequest(activity, turn, step, live = false, historical = false) {
  return allocateEntry(activity, 'request', requestFields(activity, turn, step, live, historical))
}

function stepKey(turn, step) {
  return Number.isSafeInteger(turn) && Number.isSafeInteger(step) ? `${turn}:${step}` : null
}

function requestsForStep(activity, turn, step) {
  const key = stepKey(turn, step)
  if (key === null) return []
  let list = activity.requestsByStep.get(key)
  if (!list) {
    list = []
    activity.requestsByStep.set(key, list)
  }
  return list
}

function bindAttempt(activity, entry) {
  const list = requestsForStep(activity, entry.turn, entry.step)
  if (!list.includes(entry)) list.push(entry)
  entry.attempt = list.filter(item => item.order <= entry.order).length
}

function bindRequestPosition(activity, entry, turn, step) {
  if (!Number.isSafeInteger(turn) || !Number.isSafeInteger(step)) return
  if (entry.turn === turn && entry.step === step) {
    const list = requestsForStep(activity, turn, step)
    if (!list.includes(entry)) bindAttempt(activity, entry)
    return
  }
  const previousKey = stepKey(entry.turn, entry.step)
  if (previousKey !== null) {
    const previous = activity.requestsByStep.get(previousKey)
    if (previous) {
      const remaining = previous.filter(item => item !== entry)
      if (remaining.length === 0) activity.requestsByStep.delete(previousKey)
      else activity.requestsByStep.set(previousKey, remaining)
    }
  }
  entry.turn = turn
  entry.step = step
  bindAttempt(activity, entry)
}

function latestRequestForStep(activity, turn, step, predicate, includeLive = true) {
  const list = requestsForStep(activity, turn, step)
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const entry = list[index]
    if (activity.entries.get(entry.id) !== entry) continue
    if (!includeLive && entry.live === true) continue
    if (predicate(entry)) return entry
  }
  return null
}

function requestForAttempt(activity, attemptId) {
  const id = activity.requestAttempts.get(attemptId)
  return id ? activity.entries.get(id) ?? null : null
}

function bindAttemptId(activity, entry, attemptId) {
  if (typeof attemptId !== 'string' || attemptId === '') return
  entry.attemptId = attemptId
  activity.requestAttempts.set(attemptId, entry.id)
}

function applyUsage(entry, raw) {
  const next = normalizeUsage(raw)
  const any = Object.values(next).some(value => value !== null)
  if (!any) return false
  const currentKnown = Object.values(entry.usage).filter(value => value !== null).length
  const nextKnown = Object.values(next).filter(value => value !== null).length
  if (nextKnown < currentKnown) return false
  entry.usage = next
  return true
}

function recomputeRequest(entry) {
  if (entry.status !== 'waiting' && entry.status !== 'streaming') entry.active = false
  else entry.active = entry.live === true && entry.final !== true
  entry.cacheHit = cacheHitOf(entry.usage)
  const hostTiming = entry.startedAt !== null && entry.endedAtSource === 'host' && entry.endedAt !== null
  if (hostTiming) {
    entry.timingBasis = 'host'
    entry.totalMs = Math.max(0, entry.endedAt - entry.startedAt)
    entry.firstTokenMs = entry.firstTokenAt !== null && entry.firstTokenAt >= entry.startedAt
      ? Math.max(0, entry.firstTokenAt - entry.startedAt)
      : null
    entry.firstTextMs = entry.firstTextAt !== null && entry.firstTextAt >= entry.startedAt
      ? Math.max(0, entry.firstTextAt - entry.startedAt)
      : null
    if (entry.firstTokenAt !== null && entry.endedAt >= entry.firstTokenAt) {
      const decodeMs = entry.endedAt - entry.firstTokenAt
      const output = entry.usage.outputTokens
      entry.speed = decodeMs > 0 && output !== null && output > 0
        ? output / (decodeMs / 1000)
        : null
      entry.speedBasis = entry.speed === null ? null : 'host'
    } else {
      entry.speed = null
      entry.speedBasis = null
    }
  } else {
    entry.timingBasis = entry.live && (entry.observedStartedAt !== null || entry.observedEndedAt !== null)
      ? 'observed'
      : 'unknown'
    entry.totalMs = null
    entry.firstTokenMs = null
    entry.firstTextMs = null
    entry.speed = null
    entry.speedBasis = null
  }
  if (entry.firstTextState !== 'present') {
    entry.firstTextState = entry.final
      ? entry.textEvidenceKnown ? 'none' : 'unknown'
      : 'pending'
  }
}

function finishFromReason(reason, signal) {
  const kind = typeof reason?.kind === 'string' ? reason.kind : 'unknown'
  const code = safeCode(reason?.failure?.code)
  if (kind === 'error') return { status: 'failed', finish: { kind, code } }
  if (kind === 'aborted') return { status: 'aborted', finish: { kind, code } }
  if (signal?.aborted === true) return { status: 'interrupted', finish: { kind, code: null } }
  return { status: 'completed', finish: { kind, code: null } }
}

function observePreparation(activity, payload) {
  const now = Date.now()
  let entry = latestRequestForStep(activity, payload.turn, payload.step, item => item.attemptId === null && !item.final)
  if (!entry) {
    entry = createRequest(activity, payload.turn, payload.step, true)
    bindAttempt(activity, entry)
  }
  entry.live = true
  entry.active = true
  entry.observedStartedAt = entry.observedStartedAt ?? now
  activity.observedLive = true
  recomputeRequest(entry)
  touchEntry(activity, entry)
}

function observeCurrentRoute(activity, rawRoute, live) {
  const route = normalizeRoute(rawRoute)
  if (!route) return false
  let hasLiveRequest = false
  for (const entry of activity.entries.values()) {
    if (entry.kind === 'request' && entry.live === true) {
      hasLiveRequest = true
      break
    }
  }
  if (live || !hasLiveRequest) activity.route = route
  let current = null
  for (const entry of activity.entries.values()) {
    if (entry.kind !== 'request' || entry.final === true) continue
    if (!live && entry.live === true) continue
    if (current === null || entry.order > current.order) current = entry
  }
  if (current === null) return false
  if (current.route?.provider === route.provider && current.route?.model === route.model) return false
  current.route = { ...route }
  touchEntry(activity, current)
  return true
}

function observeStreamFrame(activity, frame) {
  const now = Date.now()
  activity.observedLive = true
  if (frame?.type === 'start') {
    let entry = requestForAttempt(activity, frame.attemptId)
      ?? latestRequestForStep(activity, frame.turn, frame.step, item => item.attemptId === null && !item.final)
    if (!entry) {
      entry = createRequest(activity, frame.turn, frame.step, true)
      bindAttempt(activity, entry)
    }
    bindAttemptId(activity, entry, frame.attemptId)
    entry.live = true
    entry.active = !entry.final
    entry.observedStartedAt ??= now
    if (!entry.final) entry.status = 'waiting'
    recomputeRequest(entry)
    touchEntry(activity, entry)
    return
  }
  if (frame?.type === 'chunk') {
    let entry = requestForAttempt(activity, frame.attemptId)
    if (!entry) {
      entry = createRequest(activity, null, null, true)
      bindAttemptId(activity, entry, frame.attemptId)
    }
    entry.live = true
    entry.observedStartedAt ??= now
    const chunk = frame.chunk
    let changed = false
    if (chunk?.type === 'usage' && applyUsage(entry, chunk.usage)) changed = true
    if (chunkHasToolCall(chunk) && !entry.sawToolCall) {
      entry.sawToolCall = true
      changed = true
    }
    if (entry.firstTokenAt === null && isTokenDelta(chunk)) {
      entry.firstTokenAt = finiteTime(frame.time)
      if (!entry.final) {
        entry.status = 'streaming'
        changed = true
      }
    }
    if (entry.firstTextState !== 'present' && chunkHasVisibleText(chunk)) {
      entry.firstTextAt ??= finiteTime(frame.time)
      entry.firstTextState = 'present'
      changed = true
    }
    if (!changed) return
    recomputeRequest(entry)
    touchEntry(activity, entry)
    return
  }
  if (frame?.type === 'end') {
    const entry = requestForAttempt(activity, frame.attemptId)
    if (!entry) return
    entry.streamComplete = true
    if (entry.observedStartedAt !== null) entry.textEvidenceKnown = true
    if (frame.outcome?.kind === 'committed') {
      entry.settlementSeq = finiteTime(frame.outcome.seq)
      if (entry.settlementSeq !== null) activity.settlementRequests.set(entry.settlementSeq, entry.id)
    } else {
      entry.status = 'failed'
      entry.finish = { kind: 'abandoned', code: 'abandoned' }
      entry.final = true
      entry.active = false
      entry.observedEndedAt = now
      entry.endedAt = now
      entry.endedAtSource = 'observed'
    }
    recomputeRequest(entry)
    touchEntry(activity, entry)
  }
}

function observeRequestFinish(activity, payload) {
  let entry = requestForAttempt(activity, payload.attemptId)
  if (!entry) {
    entry = createRequest(activity, payload.turn, payload.step, false)
    bindAttempt(activity, entry)
    bindAttemptId(activity, entry, payload.attemptId)
  } else {
    bindRequestPosition(activity, entry, payload.turn, payload.step)
  }
  entry.route = normalizeRoute(payload.config) ?? entry.route
  applyUsage(entry, payload.usage)
  const start = finiteTime(payload.startTime)
  const end = finiteTime(payload.endTime)
  if (start !== null) entry.startedAt = start
  if (end !== null) {
    entry.endedAt = end
    entry.endedAtSource = 'host'
  }
  const final = finishFromReason(payload.reason, payload.signal)
  entry.status = final.status
  entry.finish = final.finish
  entry.final = true
  entry.active = false
  recomputeRequest(entry)
  touchEntry(activity, entry)
}

function observeDurableAssistant(activity, event, live) {
  const turn = event.data?.turn
  const step = event.data?.step
  let entry = null
  if (Number.isSafeInteger(event.seq)) {
    const id = activity.settlementRequests.get(event.seq)
    entry = id ? activity.entries.get(id) ?? null : null
  }
  entry ??= latestRequestForStep(activity, turn, step, item => !item.durableApplied, live)
  if (!entry) {
    entry = createRequest(activity, turn, step, false, live !== true)
    bindAttempt(activity, entry)
  }
  bindRequestPosition(activity, entry, turn, step)
  const route = normalizeRoute(event.data?.message?.source)
  if (route) entry.route = route
  entry.durableApplied = true
  entry.durableAt = finiteTime(event.time)
  if (entry.endedAtSource !== 'host' && entry.durableAt !== null) {
    entry.endedAt = entry.durableAt
    entry.endedAtSource = 'host'
  }
  const inspected = inspectDurableStream(event.data?.stream)
  entry.firstTokenAt ??= inspected.firstTokenAt
  entry.firstTextAt ??= inspected.firstTextAt
  if (entry.firstTextAt !== null) entry.firstTextState = 'present'
  if (inspected.sawToolCall) entry.sawToolCall = true
  if (inspected.usage !== null) applyUsage(entry, inspected.usage)
  if (event.type === 'assistant/message' && event.data?.usage !== undefined) {
    applyUsage(entry, event.data.usage)
  }
  const content = Array.isArray(event.data?.message?.content) ? event.data.message.content : null
  if (content !== null) {
    if (content.some(block => block?.type === 'text' && hasNonWhitespace(block.text))) {
      entry.firstTextState = 'present'
    }
    if (content.some(block => block?.type === 'tool-call')) entry.sawToolCall = true
    if (event.type === 'assistant/message') entry.textEvidenceKnown = true
  }
  if (inspected.complete) entry.textEvidenceKnown = true
  entry.streamComplete ||= inspected.complete

  if (entry.startedAt !== null && entry.endedAtSource === 'host' && entry.status !== 'unknown') {
    // request-finish already settled this attempt.
  } else if (inspected.finishKind === 'error') {
    entry.status = 'failed'
    entry.finish = { kind: 'error', code: inspected.failureCode }
    entry.final = true
  } else if (inspected.finishKind === 'aborted') {
    entry.status = 'aborted'
    entry.finish = { kind: 'aborted', code: inspected.failureCode }
    entry.final = true
  } else if (event.data?.interrupted === true) {
    entry.status = 'interrupted'
    entry.finish = { kind: inspected.finishKind ?? 'stop', code: null }
    entry.final = true
  } else if (event.type === 'assistant/message') {
    entry.status = 'completed'
    entry.finish = { kind: inspected.finishKind ?? 'unknown', code: null }
    entry.final = true
  } else if (inspected.complete) {
    entry.status = 'unknown'
    entry.finish = { kind: inspected.finishKind, code: inspected.failureCode }
    entry.final = true
  } else if (event.type === 'assistant/attempt') {
    entry.status = 'unknown'
    entry.finish = { kind: null, code: null }
    entry.final = true
  }
  if (live) entry.live = true
  entry.active = false
  recomputeRequest(entry)
  touchEntry(activity, entry)
}

function observeRetry(activity, event, live) {
  const turn = event.data?.turn
  const step = event.data?.step
  let entry = null
  if (event.type === 'llm/retry') {
    entry = latestRequestForStep(activity, turn, step, item =>
      item.retry === null && (item.final || item.status === 'failed' || item.status === 'aborted'), live)
    entry ??= latestRequestForStep(activity, turn, step, item => item.retry === null, live)
    if (!entry) {
      entry = createRequest(activity, turn, step, false, live !== true)
      bindAttempt(activity, entry)
      entry.durableAt = finiteTime(event.time)
    }
    entry.retry = {
      retryId: typeof event.data?.retryId === 'string' ? event.data.retryId : null,
      started: false,
      retry: safeCount(event.data?.retry),
      delayMs: safeCount(event.data?.delayMs),
      failureCode: safeCode(event.data?.failure?.code),
    }
    entry.finish ??= { kind: 'error', code: entry.retry.failureCode }
    if (entry.status === 'waiting' || entry.status === 'streaming') entry.status = 'failed'
    entry.final = true
    entry.active = false
  } else {
    const id = typeof event.data?.retryId === 'string' ? event.data.retryId : null
    entry = latestRequestForStep(activity, turn, step, item => item.retry?.retryId === id, live)
    if (!entry) return
    entry.retry.started = true
  }
  if (live && entry) entry.live = true
  if (entry) {
    recomputeRequest(entry)
    touchEntry(activity, entry)
  }
}

function createTool(activity, name, fields = {}) {
  activity.counters.tool += 1
  return allocateEntry(activity, 'tool', {
    toolName: safeKey(name, 180) ?? '(unknown)',
    origin: 'native',
    status: 'unknown',
    active: false,
    live: false,
    final: false,
    startedAt: null,
    observedStartedAt: null,
    observedEndedAt: null,
    endedAt: null,
    durationMs: null,
    errorCode: null,
    exitCode: null,
    protection: null,
    compaction: null,
    recalls: [],
    searchId: null,
    callId: null,
    turn: null,
    step: null,
    key: null,
    nativeStartSeq: null,
    ptcStartSeq: null,
    ptcTuple: null,
    recallOperation: false,
    pendingRecall: null,
    searchQueryHint: null,
    ...fields,
  })
}

function provisionalTool(activity, execution) {
  if (typeof execution?.callId !== 'string') return null
  const id = activity.liveCalls.get(execution.callId)
  const entry = id ? activity.entries.get(id) : null
  return entry?.kind === 'tool'
    && entry.toolName === (safeKey(execution.name, 180) ?? '(unknown)')
    ? entry
    : null
}

function recordExecutionStart(activity, execution) {
  if (!execution || execution.agent === undefined) return
  let entry = provisionalTool(activity, execution)
  if (!entry) {
    entry = createTool(activity, execution.name, {
      origin: execution.parent ? 'ptc' : 'native',
      callId: typeof execution.callId === 'string' ? execution.callId : null,
    })
  }
  entry.live = true
  entry.active = entry.final !== true
  entry.status = entry.final ? entry.status : 'running'
  entry.observedStartedAt ??= Date.now()
  if (typeof execution.callId === 'string') activity.liveCalls.set(execution.callId, entry.id)
  const record = executionRecords.get(execution) ?? {}
  rememberRecordActivity(record, activity)
  record.entryId = entry.id
  executionRecords.set(execution, record)
  activity.observedLive = true
  touchEntry(activity, entry)
}

function toolByNativeCall(activity, event, live) {
  const data = event.data ?? {}
  const callId = typeof data.callId === 'string' ? data.callId : null
  if (callId === null) return null
  const assignedId = activity.nativeStarts.get(event.seq)
  if (assignedId) {
    const entry = activity.entries.get(assignedId) ?? null
    if (entry) {
      const startedAt = finiteTime(event.time)
      if (startedAt !== null) entry.startedAt = startedAt
      entry.searchQueryHint ??= searchArgumentsHint(data.arguments)
    }
    return entry
  }
  const key = `${stepKey(data.turn, data.step) ?? 'unknown'}|${callId}`
  let entry = activity.entries.get(activity.toolNative.get(key))
  if (entry?.final === true) entry = null
  if (entry && !live && entry.live === true
    && entry.nativeStartSeq !== null && entry.nativeStartSeq !== event.seq) entry = null
  if (!entry) {
    const liveId = activity.liveCalls.get(callId)
    const candidate = liveId ? activity.entries.get(liveId) : null
    if (candidate?.kind === 'tool' && !candidate.final && candidate.key === null
      && candidate.toolName === (safeKey(data.name, 180) ?? '(unknown)')) entry = candidate
  }
  if (!entry) {
    entry = createTool(activity, data.name, {
      origin: 'native',
      turn: Number.isSafeInteger(data.turn) ? data.turn : null,
      step: Number.isSafeInteger(data.step) ? data.step : null,
      callId,
      key,
      nativeStartSeq: event.seq,
      historical: live !== true,
    })
  }
  entry.turn = Number.isSafeInteger(data.turn) ? data.turn : entry.turn
  entry.step = Number.isSafeInteger(data.step) ? data.step : entry.step
  entry.callId = callId
  entry.key = key
  entry.nativeStartSeq ??= event.seq
  const mapped = activity.entries.get(activity.toolNative.get(key))
  if (!mapped || mapped.final === true || mapped === entry) activity.toolNative.set(key, entry.id)
  activity.nativeStarts.set(event.seq, entry.id)
  const startedAt = finiteTime(event.time)
  if (startedAt !== null) entry.startedAt = startedAt
  entry.searchQueryHint ??= searchArgumentsHint(data.arguments)
  if (live) {
    entry.live = true
    entry.active = !entry.final
    if (!entry.final) entry.status = 'running'
    activity.liveCalls.set(callId, entry.id)
    activity.observedLive = true
  }
  return entry
}

function ptcTuple(data) {
  if (typeof data?.subCallId !== 'string' || data.subCallId === '') return null
  return `${data.rootCallId ?? ''}|${data.parentCallId ?? ''}|${data.subCallId}`
}

function toolByPtcStart(activity, event, live) {
  const assignedId = activity.ptcStarts.get(event.seq)
  if (assignedId) {
    const entry = activity.entries.get(assignedId) ?? null
    if (entry) {
      const startedAt = finiteTime(event.time)
      if (startedAt !== null) entry.startedAt = startedAt
      entry.searchQueryHint ??= searchArgumentsHint(event.data?.arguments)
    }
    return entry
  }
  const data = event.data ?? {}
  const tuple = ptcTuple(data)
  if (tuple === null) return null
  if (!live) {
    const liveId = activity.liveCalls.get(data.subCallId)
    const candidate = liveId ? activity.entries.get(liveId) : null
    if (candidate?.kind === 'tool' && candidate.origin === 'ptc'
      && candidate.ptcTuple === tuple && candidate.ptcStartSeq === null) {
      candidate.ptcStartSeq = event.seq
      candidate.key = `ptc-start:${event.seq}`
      const startedAt = finiteTime(event.time)
      if (startedAt !== null) candidate.startedAt = startedAt
      candidate.searchQueryHint ??= searchArgumentsHint(data.arguments)
      candidate.durationMs = toolDuration(candidate)
      activity.ptcStarts.set(event.seq, candidate.id)
      return candidate
    }
  }
  let entry = createTool(activity, data.name, {
    origin: 'ptc',
    callId: data.subCallId,
    key: `ptc-start:${event.seq}`,
    ptcStartSeq: event.seq,
    ptcTuple: tuple,
    historical: live !== true,
  })
  const open = activity.ptcOpen.get(tuple)
  const openId = open === undefined ? entry.id : open === entry.id ? open : null
  activity.ptcOpen.delete(tuple)
  activity.ptcOpen.set(tuple, openId)
  while (activity.ptcOpen.size > activity.service.options.entries) {
    activity.ptcOpen.delete(activity.ptcOpen.keys().next().value)
  }
  activity.ptcStarts.set(event.seq, entry.id)
  const startedAt = finiteTime(event.time)
  if (startedAt !== null) entry.startedAt = startedAt
  entry.searchQueryHint ??= searchArgumentsHint(data.arguments)
  if (live) {
    entry.live = true
    entry.active = true
    entry.status = 'running'
    activity.liveCalls.set(data.subCallId, entry.id)
    activity.observedLive = true
  }
  return entry
}

function toolByPtcDispatch(activity, event, live) {
  const data = event.data ?? {}
  const tuple = ptcTuple(data)
  if (tuple === null) return null
  const openId = activity.ptcOpen.get(tuple)
  let entry = openId ? activity.entries.get(openId) ?? null : null
  if (openId === null) entry = null
  if (!entry) {
    entry = createTool(activity, data.name, {
      origin: 'ptc',
      callId: data.subCallId,
      key: `ptc-dispatch:${event.seq}`,
      ptcTuple: tuple,
      historical: live !== true,
    })
  }
  if (entry.ptcTuple === tuple) activity.ptcOpen.delete(tuple)
  entry.callId = data.subCallId
  const endedAt = finiteTime(event.time)
  if (endedAt !== null) entry.endedAt = endedAt
  const error = data.isError === true
  entry.errorCode = error ? safeCode(data.error?.code) : null
  entry.status = error ? (entry.errorCode?.includes('ABORTED') ? 'aborted' : 'failed') : 'succeeded'
  entry.final = true
  entry.active = false
  if (live) entry.live = true
  entry.durationMs = toolDuration(entry)
  entry.searchQueryHint ??= searchArgumentsHint(data.arguments)
  if (live && typeof data.subCallId === 'string') activity.liveCalls.set(data.subCallId, entry.id)
  return entry
}

function toolDuration(entry) {
  if (entry.startedAt !== null && entry.endedAt !== null) {
    return Math.max(0, entry.endedAt - entry.startedAt)
  }
  if (entry.observedStartedAt !== null && entry.observedEndedAt !== null) {
    return Math.max(0, entry.observedEndedAt - entry.observedStartedAt)
  }
  return null
}

function commitSearch(activity, toolEntry, payload, resultTime, hint, followUpObservable) {
  if (!payload || toolEntry.searchId) return toolEntry.searchId ? activity.searches.get(toolEntry.searchId) : null
  const parsed = parseSearchEvidence(payload, toolEntry, resultTime, hint, followUpObservable === true)
  if (!parsed) return null
  const id = `s${++activity.counters.search}`
  activity.searches.set(id, parsed.search)
  toolEntry.searchId = id
  if (followUpObservable === true) {
    recordSearchDelivery(activity.deliveries, parsed.search, id, parsed.identities)
    while (activity.deliveries.size > activity.service.options.entries) {
      activity.deliveries.delete(activity.deliveries.keys().next().value)
    }
  }
  if (parsed.search.queryOmittedReason === 'privacy-redacted') activity.hasRedactedQuery = true
  return parsed.search
}

function attachSearchOutcome(activity, record, success, reused) {
  const admission = record?.admission
  const searchId = admission?.searchId
  if (!searchId) return
  const search = activity.searches.get(searchId)
  if (!search || !recordSearchCall(search, admission.itemName, success, reused)) return
  const searchTool = [...activity.entries.values()].find(entry => entry.searchId === searchId)
  if (searchTool) touchEntry(activity, searchTool)
}

function applyToolUseEvidence(activity, record, entry, accepted) {
  if (!record.admission || record.evidenceApplied) return
  const success = record.resultSuccess === true
  const acceptedSuccess = success && accepted === true
  entry.protection = evaluateProtection(record.admission, acceptedSuccess)
  if (!success) {
    attachSearchOutcome(activity, record, false, false)
    record.evidenceApplied = true
    return
  }
  if (accepted !== true) {
    if (record.verdictSeen === true) record.evidenceApplied = true
    return
  }
  attachSearchOutcome(activity, record, true, entry.protection?.reused === true)
  if (entry.protection?.reused) {
    const identityKey = record.admission.identity ?? ''
    const key = `${entry.toolName}\u0000${identityKey}`
    let identities = activity.reuseIdentities.get(entry.toolName)
    if (!identities) {
      identities = new Set()
      activity.reuseIdentities.set(entry.toolName, identities)
    }
    identities.add(identityKey)
    const previous = activity.reuseByTool.get(key) ?? { count: 0, lastUsedAt: null }
    activity.reuseByTool.delete(key)
    activity.reuseByTool.set(key, {
      count: previous.count + 1,
      lastUsedAt: entry.endedAt ?? entry.observedEndedAt ?? Date.now(),
    })
    while (activity.reuseByTool.size > activity.service.options.entries) {
      const oldestKey = activity.reuseByTool.keys().next().value
      activity.reuseByTool.delete(oldestKey)
      const separator = oldestKey.indexOf('\u0000')
      const name = separator >= 0 ? oldestKey.slice(0, separator) : oldestKey
      const identity = separator >= 0 ? oldestKey.slice(separator + 1) : ''
      const identitiesForName = activity.reuseIdentities.get(name)
      identitiesForName?.delete(identity)
      if (identitiesForName?.size === 0) activity.reuseIdentities.delete(name)
    }
  }
  record.evidenceApplied = true
}

function applyRecall(activity, entry, meta) {
  const base = normalizeRecall(meta)
  if (!base) return
  entry.recallOperation = true
  entry.pendingRecall = meta
  let resolved = null
  if (meta.recordPresent === true) {
    resolved = resolveRecallTarget(activity.entries, entry, meta.targetCallId)
  }
  if (resolved?.target && resolved.recall) {
    resolved.target.recalls.push(resolved.recall)
    if (resolved.target.recalls.length > activity.service.options.recalls) {
      resolved.target.recalls.splice(0, resolved.target.recalls.length - activity.service.options.recalls)
    }
    touchEntry(activity, resolved.target)
    entry.pendingRecall = null
  } else {
    entry.recalls.push(base)
    if (entry.recalls.length > activity.service.options.recalls) {
      entry.recalls.splice(0, entry.recalls.length - activity.service.options.recalls)
    }
  }
}

function recordExecutionResult(activity, execution, result) {
  const record = executionRecords.get(execution) ?? {}
  rememberRecordActivity(record, activity)
  let entry = record.entryId ? activity.entries.get(record.entryId) : null
  entry ??= provisionalTool(activity, execution)
  if (!entry) {
    entry = createTool(activity, execution?.name, {
      origin: execution?.parent ? 'ptc' : 'native',
      callId: typeof execution?.callId === 'string' ? execution.callId : null,
    })
  }
  entry.live = true
  entry.final = true
  entry.active = false
  const now = Date.now()
  if (entry.endedAt === null) entry.endedAt = now
  if (entry.startedAt !== null || entry.observedStartedAt !== null) entry.observedEndedAt = now
  entry.durationMs = toolDuration(entry)
  const success = result?.isError === false
  const errorCode = safeCode(result?.error?.code ?? result?.error?.info?.code)
  entry.errorCode = success ? null : errorCode
  entry.status = success ? 'succeeded' : errorCode?.includes('ABORTED') ? 'aborted' : 'failed'
  const liveExitCode = result?.value && typeof result.value === 'object'
    ? result.value.exitCode
    : null
  entry.exitCode = Number.isSafeInteger(liveExitCode) ? liveExitCode : null
  if (typeof execution?.callId === 'string') activity.liveCalls.set(execution.callId, entry.id)
  activity.observedLive = true
  rememberRecordActivity(record, activity)
  record.entryId = entry.id
  record.resultSeen = true
  record.resultSuccess = success
  entry.protection = evaluateProtection(record.admission, false)
  applyToolUseEvidence(activity, record, entry, record.verdictAccepted === true)
  if (record.compaction) entry.compaction = record.compaction
  if (record.recall) applyRecall(activity, entry, record.recall)
  entry.searchQueryHint ??= searchArgumentsHint(execution?.arguments)
  const payload = searchPayloadFromExecution(execution, result)
  if (payload && success) commitSearch(activity, entry, payload, now, entry.searchQueryHint, true)
  executionRecords.set(execution, record)
  touchEntry(activity, entry)
}

function applyDurableToolResult(activity, entry, data, event, live) {
  entry.final = true
  entry.active = false
  const endedAt = finiteTime(event.time)
  if (endedAt !== null) entry.endedAt = endedAt
  entry.durationMs = toolDuration(entry)
  const error = data?.message?.isError === true || data?.isError === true
  entry.errorCode = error ? safeCode(data?.error?.code) : null
  entry.status = error ? (entry.errorCode?.includes('ABORTED') ? 'aborted' : 'failed') : 'succeeded'
  if (live) entry.live = true
  const payload = searchPayloadFromDurable(data)
  if (payload && !error) commitSearch(activity, entry, payload, endedAt, entry.searchQueryHint, live)
}

function finalizeOpen(activity, idle, turn = null, reason = null) {
  for (const entry of activity.entries.values()) {
    if (entry.active !== true && entry.final === true) continue
    if (Number.isSafeInteger(turn) && entry.turn !== turn) continue
    if (entry.kind === 'request' && !entry.final) {
      entry.final = true
      entry.active = false
      if (idle) {
        entry.status = 'unknown'
        entry.finish = { kind: 'unknown', code: null }
      } else if (reason?.kind === 'error') {
        entry.status = 'failed'
        entry.finish = { kind: 'error', code: safeCode(reason.error?.code) }
      } else if (reason?.kind === 'aborted') {
        entry.status = 'aborted'
        entry.finish = { kind: 'aborted', code: safeCode(reason.reason?.kind) }
      } else if (reason?.kind === 'interrupted' || reason?.kind === 'forked') {
        entry.status = 'interrupted'
        entry.finish = { kind: reason.kind, code: null }
      } else {
        entry.status = 'unknown'
        entry.finish = { kind: typeof reason?.kind === 'string' ? reason.kind : null, code: null }
      }
      recomputeRequest(entry)
      touchEntry(activity, entry)
    } else if (entry.kind === 'tool' && !entry.final && entry.live) {
      entry.final = true
      entry.active = false
      entry.status = idle ? 'unknown' : 'interrupted'
      touchEntry(activity, entry)
    }
  }
}

function applySessionEvent(activity, event, live) {
  if (!event || typeof event !== 'object') return
  if (live) activity.observedLive = true
  if (event.type === 'request/header') {
    const route = normalizeRoute(event.data?.header?.config)
    if (route) observeCurrentRoute(activity, route, live)
  } else if (event.type === 'request/context') {
    const route = normalizeRoute(event.data)
    if (route) observeCurrentRoute(activity, route, live)
  }

  if (event.type === 'turn/end') {
    return finalizeOpen(activity, false, Number.isSafeInteger(event.data?.turn) ? event.data.turn : null, event.data?.reason)
  }
  if (event.type === 'llm/retry' || event.type === 'llm/retry-started') {
    return observeRetry(activity, event, live)
  }
  if (event.type === 'assistant/attempt' || event.type === 'assistant/message') {
    return observeDurableAssistant(activity, event, live)
  }
  if (event.type === 'tool/call') {
    const entry = toolByNativeCall(activity, event, live)
    if (entry) touchEntry(activity, entry)
    return
  }
  if (event.type === 'tool/result') {
    const data = event.data ?? {}
    const callId = String(data.message?.toolCallId ?? data.message?.source?.callId ?? '')
    const key = `${stepKey(data.turn, data.step) ?? 'unknown'}|${callId}`
    const sourceSeq = Array.isArray(event.sourceEventSeqs) ? event.sourceEventSeqs[0] : null
    const assignedId = sourceSeq !== null ? activity.nativeStarts.get(sourceSeq) : null
    let entry = activity.entries.get(assignedId)
      ?? activity.entries.get(activity.toolNative.get(key))
    if (!live && assignedId === null && entry?.live === true) entry = null
    if (!entry) {
      entry = createTool(activity, data.message?.name ?? data.message?.source?.toolName ?? data.toolName, {
        origin: 'native',
        turn: Number.isSafeInteger(data.turn) ? data.turn : null,
        step: Number.isSafeInteger(data.step) ? data.step : null,
        callId,
        key,
        historical: live !== true,
      })
      activity.toolNative.set(key, entry.id)
    }
    entry.callId = callId
    entry.key = key
    applyDurableToolResult(activity, entry, data, event, live)
    return touchEntry(activity, entry)
  }
  if (event.type === 'tool/ptc-dispatch-start') {
    const entry = toolByPtcStart(activity, event, live)
    if (entry) touchEntry(activity, entry)
    return
  }
  if (event.type === 'tool/ptc-dispatch') {
    const entry = toolByPtcDispatch(activity, event, live)
    if (!entry) return
    applyDurableToolResult(activity, entry, event.data ?? {}, event, live)
    return touchEntry(activity, entry)
  }
}

function liveRangeContains(activity, seq) {
  return activity.liveRanges.some(range => seq >= range.from && seq <= range.to)
}

function rememberLiveRange(activity, seq) {
  if (!Number.isSafeInteger(seq) || liveRangeContains(activity, seq)) return false
  let from = seq
  let to = seq
  let index = 0
  while (index < activity.liveRanges.length && activity.liveRanges[index].to < from - 1) index += 1
  while (index < activity.liveRanges.length && activity.liveRanges[index].from <= to + 1) {
    const range = activity.liveRanges[index]
    from = Math.min(from, range.from)
    to = Math.max(to, range.to)
    activity.liveRanges.splice(index, 1)
  }
  activity.liveRanges.splice(index, 0, { from, to })
  return true
}

function advanceLiveRanges(activity) {
  while (activity.liveRanges.length > 0 && activity.liveRanges[0].from <= activity.lastEventSeq + 1) {
    const range = activity.liveRanges.shift()
    activity.lastEventSeq = Math.max(activity.lastEventSeq, range.to)
  }
}

function queueLiveEvent(activity, event) {
  if (!Number.isSafeInteger(event?.seq) || event.seq <= activity.lastEventSeq) return
  if (!rememberLiveRange(activity, event.seq)) return
  activity.liveFromSeq = activity.liveFromSeq === null
    ? event.seq
    : Math.min(activity.liveFromSeq, event.seq)
  applySessionEvent(activity, event, true)
  if (activity.initialized) advanceLiveRanges(activity)
}

async function initializeActivity(activity) {
  if (activity.initialized) return activity.history
  if (activity.initializing) return activity.initializing
  if (activity.disposed) throw errorWithCode('session-closed')
  const session = activity.sessionRef.deref()
  if (!session || typeof session.readEvents !== 'function') {
    activity.initialized = true
    activity.history = { ok: false, complete: false, truncated: false, fromSeq: null, toSeq: null, reason: 'session-read-unavailable' }
    return activity.history
  }
  activity.initializing = (async () => {
    const end = Number.isSafeInteger(session.seq) ? session.seq : null
    const boundary = activity.liveFromSeq ?? end
    const fromSeq = end === null || boundary === null
      ? null
      : Math.max(0, boundary - activity.service.options.initialEvents)
    const events = await (end === null ? session.readEvents() : session.readEvents(fromSeq, end))
    if (activity.disposed || activity.service.state?.active !== true) throw errorWithCode('session-closed')
    if (!Array.isArray(events)) {
      activity.initialized = true
      activity.history = { ok: false, complete: false, truncated: fromSeq > 0, fromSeq, toSeq: end, reason: 'invalid-read-result' }
      return activity.history
    }
    const ordered = [...events].sort((left, right) => Number(left?.seq) - Number(right?.seq))
    activity.lastEventSeq = fromSeq === null ? -1 : fromSeq - 1
    for (const event of ordered) {
      if (!Number.isSafeInteger(event?.seq) || event.seq < activity.lastEventSeq) continue
      if (event.seq <= activity.lastEventSeq || liveRangeContains(activity, event.seq)) {
        advanceLiveRanges(activity)
        continue
      }
      applySessionEvent(activity, event, false)
      if (event.seq === activity.lastEventSeq + 1) activity.lastEventSeq = event.seq
      advanceLiveRanges(activity)
    }
    advanceLiveRanges(activity)
    renumberRequestSequences(activity)
    renumberRequestAttempts(activity)
    activity.initialized = true
    activity.history = {
      ok: true,
      complete: fromSeq === 0,
      truncated: fromSeq === null ? true : fromSeq > 0,
      fromSeq,
      toSeq: activity.lastEventSeq,
      reason: null,
    }
    return activity.history
  })().finally(() => {
    activity.initializing = null
  })
  return activity.initializing
}

async function catchUp(activity) {
  const session = activity.sessionRef.deref()
  if (!session || typeof session.readEvents !== 'function' || !Number.isSafeInteger(session.seq)) return
  if (session.seq <= activity.lastEventSeq + 1) return
  const end = session.seq
  const needed = activity.lastEventSeq + 1
  const fromSeq = Math.max(needed, end - activity.service.options.initialEvents)
  if (fromSeq > needed) {
    activity.history = { ...activity.history, ok: false, complete: false, truncated: true, reason: 'history-gap' }
  }
  let events
  try {
    events = await session.readEvents(fromSeq, end)
  } catch {
    activity.history = { ...activity.history, ok: false, complete: false, truncated: true, reason: 'catch-up-read-failed' }
    return
  }
  if (!Array.isArray(events) || activity.disposed) return
  events.sort((left, right) => Number(left?.seq) - Number(right?.seq))
  activity.lastEventSeq = Math.max(activity.lastEventSeq, fromSeq - 1)
  for (const event of events) {
    if (!Number.isSafeInteger(event?.seq) || event.seq <= activity.lastEventSeq) continue
    if (liveRangeContains(activity, event.seq)) {
      advanceLiveRanges(activity)
      continue
    }
    applySessionEvent(activity, event, false)
    if (event.seq === activity.lastEventSeq + 1) activity.lastEventSeq = event.seq
    advanceLiveRanges(activity)
  }
  advanceLiveRanges(activity)
  renumberRequestSequences(activity)
  renumberRequestAttempts(activity)
}

function requestTimeEvidence(entry) {
  return finiteTime(entry.startedAt)
    ?? finiteTime(entry.observedStartedAt)
    ?? finiteTime(entry.durableAt)
    ?? (entry.endedAtSource === 'host' ? finiteTime(entry.endedAt) : null)
}

/**
 * Repair numbering after history and live observations meet. If any request
 * lacks time evidence, preserve the existing order rather than guessing.
 */
function renumberRequestSequences(activity) {
  const requests = [...activity.entries.values()].filter(entry => entry.kind === 'request')
  if (requests.length === 0) {
    activity.counters.request = 0
    return false
  }
  const evidence = requests.map(entry => ({ entry, time: requestTimeEvidence(entry) }))
  if (evidence.some(item => item.time === null)) return false
  evidence.sort((left, right) => left.time - right.time || left.entry.order - right.entry.order)
  let changed = false
  evidence.forEach(({ entry }, index) => {
    const sequence = index + 1
    if (entry.sequence === sequence) return
    entry.sequence = sequence
    touchEntry(activity, entry)
    changed = true
  })
  activity.counters.request = evidence.length
  return changed
}

function renumberRequestAttempts(activity) {
  for (const [key, list] of activity.requestsByStep) {
    const entries = list.filter(entry => activity.entries.get(entry.id) === entry)
    if (entries.length === 0) {
      activity.requestsByStep.delete(key)
      continue
    }
    const timed = entries.every(entry => requestTimeEvidence(entry) !== null)
    entries.sort((left, right) => {
      if (timed) {
        const difference = requestTimeEvidence(left) - requestTimeEvidence(right)
        if (difference !== 0) return difference
      } else if (left.historical !== right.historical) {
        return left.historical === true ? -1 : 1
      }
      return left.order - right.order
    })
    activity.requestsByStep.set(key, entries)
    entries.forEach((entry, index) => {
      const attempt = index + 1
      if (entry.attempt === attempt) return
      entry.attempt = attempt
      touchEntry(activity, entry)
    })
  }
}

function cursorNumber(cursor) {
  if (cursor === null || cursor === undefined) return { first: true, value: null }
  return Number.isSafeInteger(cursor) && cursor >= 0
    ? { first: false, value: cursor }
    : { first: false, value: null }
}

function reportForActivity(activity, cursor, inventory) {
  const current = activity.counters.revision
  const parsed = cursorNumber(cursor)
  const expired = !parsed.first && (parsed.value === null || parsed.value > current
    || parsed.value < current - activity.service.options.revisions
    || (activity.resetFloor > 0 && parsed.value < activity.resetFloor))
  const reset = parsed.first || expired
  // Entries already carry their latest revision. Removal forces a reset.
  const entries = []
  if (reset || parsed.value !== current) {
    for (let index = activity.order.length - 1; index >= 0; index -= 1) {
      const entry = activity.entries.get(activity.order[index])
      if (reset || entry.revision > parsed.value) entries.push(project(activity, entry))
    }
  }
  const notes = []
  if (activity.history.truncated || !activity.history.complete) notes.push('history-limited')
  if (activity.hasRedactedQuery) notes.push('search-redacted')
  return {
    cursor: current,
    reset,
    entries,
    inventory,
    notes,
    generatedAt: Date.now(),
  }
}

async function reportInternal(agent, options = {}) {
  if (!agent || typeof agent !== 'object') throw errorWithCode('agent-required')
  const activity = activityByAgent.get(agent)
  if (!activity || activity.disposed) throw errorWithCode('activity-unavailable')
  if (activity.agentRef.deref() !== agent) throw errorWithCode('agent-changed')
  let history
  try {
    history = await initializeActivity(activity)
  } catch (error) {
    throw errorWithCode(error?.code ?? 'session-history-unavailable')
  }
  if (activity.disposed || activity.agentRef.deref() !== agent || activity.service.state?.active !== true) {
    throw errorWithCode('session-closed')
  }
  if (!history.ok && activity.entries.size === 0) {
    throw errorWithCode(history.reason === 'session-read-unavailable' ? 'session-read-unavailable' : 'session-history-unavailable')
  }
  await catchUp(activity)
  if (activity.disposed || activity.agentRef.deref() !== agent) throw errorWithCode('session-closed')
  if (options.includeInventory === false) return reportForActivity(activity, options.cursor, null)
  let snapshot = null
  if (typeof options.inventory === 'function') {
    try {
      snapshot = options.inventory(agent)
    } catch {
      snapshot = null
    }
  }
  return reportForActivity(
    activity,
    options.cursor,
    canonicalInventory(snapshot, activity.reuseByTool, activity.reuseIdentities),
  )
}

export async function callLogReport(agent, options = {}) {
  return reportInternal(agent, options)
}

export async function callLogReportFor(ctx, payload, extras = {}) {
  const sessionId = payload?.sessionId
  if (typeof sessionId !== 'string' || sessionId.trim() === '') throw errorWithCode('session-required')
  const service = sessionActivityFor(ctx)
  if (!service) throw errorWithCode('activity-unavailable')
  const agent = selectLiveAgent(ctx, sessionId)
  if (!agent) throw errorWithCode('session-unavailable')
  // Hover/focus only needs current occupancy. This path deliberately skips
  // tracker attachment and session-history reads.
  if (payload?.summary === true) {
    let snapshot = null
    if (typeof extras?.inventory === 'function') {
      try {
        snapshot = extras.inventory(agent)
      } catch {
        snapshot = null
      }
    }
    return {
      summary: true,
      inventory: canonicalInventory(snapshot, undefined, undefined, { includeItems: false }),
      generatedAt: Date.now(),
    }
  }
  let activity = activityByAgent.get(agent)
  if (!activity || activity.disposed) activity = service.attach(agent)
  if (!activity) throw errorWithCode('activity-unavailable')
  const report = await reportInternal(agent, {
    cursor: payload.cursor,
    includeInventory: payload.includeInventory,
    inventory: extras?.inventory,
  })
  if (selectLiveAgent(ctx, sessionId) !== agent || service.state?.active !== true) throw errorWithCode('session-closed')
  return report
}

export function recordToolAdmission(execution, details = {}) {
  const activity = activityByAgent.get(execution?.agent)
  if (!activity || activity.disposed) return false
  const record = executionRecords.get(execution) ?? {}
  const identity = typeof details.identity === 'string' ? details.identity : null
  const delivery = latestSearchDelivery(activity.deliveries, execution?.name, identity)
  rememberRecordActivity(record, activity)
  record.admission = {
    collection: details.collection === 'protected' || details.collection === 'base' ? details.collection : null,
    identity,
    managed: details.managed === true,
    definition: execution?.definition,
    searchId: delivery?.searchId ?? null,
    itemName: delivery?.name ?? null,
  }
  executionRecords.set(execution, record)
  return true
}

export function recordCompaction(execution, safeMeta) {
  const activity = activityByAgent.get(execution?.agent)
  if (!activity || activity.disposed) return false
  const record = executionRecords.get(execution) ?? {}
  rememberRecordActivity(record, activity)
  record.compaction = normalizeCompaction(safeMeta)
  executionRecords.set(execution, record)
  return true
}

export function recordRecall(execution, safeMeta) {
  const activity = activityByAgent.get(execution?.agent)
  if (!activity || activity.disposed) return false
  const record = executionRecords.get(execution) ?? {}
  rememberRecordActivity(record, activity)
  record.recall = {
    targetCallId: typeof safeMeta?.targetCallId === 'string' ? safeMeta.targetCallId : null,
    selectorKind: safeMeta?.selectorKind,
    outcome: safeMeta?.outcome,
    requestBytes: safeMeta?.requestBytes,
    recalledBytes: safeMeta?.recalledBytes,
    recordPresent: safeMeta?.recordPresent,
  }
  executionRecords.set(execution, record)
  return true
}

const RETENTION_CAUSES = new Set(['search', 'reconcile'])
const RETENTION_COLLECTIONS = new Set(['base', 'protected'])
const RETENTION_REASONS = new Set(['capacity', 'reentry', 'protection-limit', 'eligibility-changed'])

export function recordRetentionChange(agent, payload = {}) {
  const activity = activityByAgent.get(agent)
  if (!activity || activity.disposed || activity.service.state?.active !== true) return false
  const cause = payload?.cause
  if (!RETENTION_CAUSES.has(cause) || !Array.isArray(payload?.changes)) return false
  const changes = []
  const seen = new Set()
  for (const raw of payload.changes) {
    const name = safeKey(raw?.name, 180)
    const from = raw?.from
    const to = raw?.to ?? null
    const reason = raw?.reason
    if (name === null || !RETENTION_COLLECTIONS.has(from)
      || (to !== null && !RETENTION_COLLECTIONS.has(to))
      || !RETENTION_REASONS.has(reason) || from === to) continue
    const key = `${name}\u0000${from}\u0000${to}\u0000${reason}`
    if (seen.has(key)) continue
    seen.add(key)
    changes.push({ name, from, to, reason })
  }
  if (changes.length === 0) return false
  allocateEntry(activity, 'retention', { at: Date.now(), cause, changes })
  return true
}

/**
 * Final ToolSearch identity/use verdict. Safe to call before or after
 * `tools/result`; a success without this accepted verdict is never promoted to
 * a protected reuse or a successful follow-up search call.
 */
export function recordToolUse(execution, details = {}) {
  const record = executionRecords.get(execution)
  const activity = record?.activityRef?.deref()
  if (!activity || activity.disposed || activityByAgent.get(execution?.agent) !== activity) return false
  record.verdictSeen = true
  record.verdictAccepted = details?.accepted === true
  const entry = record.entryId ? activity.entries.get(record.entryId) : null
  if (record.resultSeen === true && entry && record.evidenceApplied !== true) {
    applyToolUseEvidence(activity, record, entry, record.verdictAccepted)
    touchEntry(activity, entry)
  }
  return true
}

class SessionActivityService {
  constructor(ctx, options = {}) {
    this.ctx = ctx
    this.root = rootContextOf(ctx)
    this.options = {
      agents: positive(options.agents, ACTIVITY_LIMITS.agents),
      entries: positive(options.entries, ACTIVITY_LIMITS.entries),
      revisions: positive(options.revisions, ACTIVITY_LIMITS.revisions),
      initialEvents: positive(options.initialEvents, ACTIVITY_LIMITS.initialEvents),
      recalls: positive(options.recalls, ACTIVITY_LIMITS.recalls),
      retentionEntries: positive(options.retentionEntries, ACTIVITY_LIMITS.retentionEntries),
    }
    this.state = { active: false, activities: new Set(), bySession: new Map(), disposers: [] }
  }

  start() {
    if (this.state.active) return this
    this.state.active = true
    const on = (name, handler, options) => {
      const dispose = options === undefined
        ? this.ctx.on(name, handler)
        : this.ctx.on(name, handler, options)
      if (typeof dispose === 'function') this.state.disposers.push(dispose)
    }
    on('agent/disposed', ({ agent } = {}) => this.detach(agent))
    on('agent/status', ({ agent, status } = {}) => {
      const activity = status === 'running' ? this.attach(agent) : this.attached(agent)
      if (!activity) return
      activity.observedLive = true
      activity.statusRunning = status === 'running'
      if (status === 'idle') {
        finalizeOpen(activity, true)
        activity.statusRunning = false
      }
    })
    on('agent/request', (payload, next) => {
      const activity = this.attached(payload?.agent)
      if (activity) observePreparation(activity, payload)
      const result = next()
      if (!activity) return result
      return Promise.resolve(result).then((config) => {
        if (!activity.disposed && activity.service.state?.active === true) observeCurrentRoute(activity, config, true)
        return config
      })
    }, { prepend: true })
    on('agent/request-finish', (payload, next) => {
      const activity = this.attached(payload?.agent)
      if (activity) observeRequestFinish(activity, payload)
      return next()
    }, { prepend: true })
    on('agent/assistant-stream', ({ agent, frame } = {}) => {
      const activity = this.attached(agent)
      if (activity) observeStreamFrame(activity, frame)
    })
    on('session/event', (session, event) => {
      const activity = this.state.bySession.get(session?.id)
      if (activity && !activity.disposed) queueLiveEvent(activity, event)
    })
    on('session/disposed', session => this.disposeActivity(this.state.bySession.get(session?.id)))
    on('tools/execute', (execution, next) => {
      const activity = this.attached(execution?.agent)
      if (activity) recordExecutionStart(activity, execution)
      return next()
    }, { prepend: true })
    on('tools/result', (execution, result) => {
      const activity = this.attached(execution?.agent)
      if (activity) recordExecutionResult(activity, execution, result)
    })
    for (const agent of liveAgentsForRoot(this.ctx)) {
      if (agent.status === 'running') {
        const activity = this.attach(agent)
        if (activity) {
          activity.observedLive = true
          activity.statusRunning = true
        }
      }
    }
    return this
  }

  attached(agent) {
    if (!agent || !agentBelongsToRoot(agent, this.root)) return null
    const existing = activityByAgent.get(agent)
    return existing && !existing.disposed && existing.service === this ? existing : null
  }

  attach(agent) {
    if (!agent || !agent.session || typeof agent.session.id !== 'string') return null
    if (!agentBelongsToRoot(agent, this.root)) return null
    const existing = activityByAgent.get(agent)
    if (existing && !existing.disposed && existing.service === this) return existing
    if (this.state.activities.size >= this.options.agents) {
      const live = [...this.state.activities].filter(activity => !activity.disposed)
      const idle = live.filter(activity => activity.statusRunning !== true)
      const oldest = (idle.length > 0 ? idle : live).sort((left, right) => left.lastUsed - right.lastUsed)[0]
      if (oldest) this.disposeActivity(oldest)
    }
    const activity = createActivity(this, agent)
    activity.statusRunning = agent.status === 'running'
    const previous = this.state.bySession.get(activity.sessionId)
    if (previous) this.disposeActivity(previous)
    this.state.activities.add(activity)
    this.state.bySession.set(activity.sessionId, activity)
    activityByAgent.set(agent, activity)
    return activity
  }

  detach(agent) {
    const activity = activityByAgent.get(agent)
    if (activity) this.disposeActivity(activity)
  }

  disposeActivity(activity) {
    if (!activity || activity.disposed) return
    activity.disposed = true
    const agent = activity.agentRef.deref()
    if (agent && activityByAgent.get(agent) === activity) activityByAgent.delete(agent)
    if (this.state.bySession.get(activity.sessionId) === activity) this.state.bySession.delete(activity.sessionId)
    this.state.activities.delete(activity)
    activity.entries.clear()
    activity.order.length = 0
    activity.searches.clear()
    activity.deliveries.clear()
    activity.reuseByTool.clear()
    activity.reuseIdentities.clear()
    activity.liveRanges.length = 0
    activity.requestsByStep.clear()
    activity.requestAttempts.clear()
    activity.settlementRequests.clear()
    activity.toolNative.clear()
    activity.nativeStarts.clear()
    activity.ptcStarts.clear()
    activity.ptcOpen.clear()
    activity.liveCalls.clear()
  }

  recordToolAdmission(execution, details) { return recordToolAdmission(execution, details) }
  recordCompaction(execution, meta) { return recordCompaction(execution, meta) }
  recordRecall(execution, meta) { return recordRecall(execution, meta) }
  recordRetentionChange(agent, payload) { return recordRetentionChange(agent, payload) }
  recordToolUse(execution, details) { return recordToolUse(execution, details) }
  callLogReport(agent, options = {}) { return reportInternal(agent, options) }

  dispose() {
    if (this.state.active !== true) return
    this.state.active = false
    for (const dispose of this.state.disposers.splice(0)) {
      try { dispose() } catch { /* teardown continues; the root owns lifecycle completion */ }
    }
    for (const activity of [...this.state.activities]) this.disposeActivity(activity)
    if (rootServices.get(this.root) === this) rootServices.delete(this.root)
  }
}

function positive(value, fallback) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback
}

export function installSessionActivity(ctx, options = {}) {
  const root = rootContextOf(ctx)
  if (!root || typeof root !== 'object') throw new TypeError('session-activity: a Cordis context is required')
  const existing = rootServices.get(root)
  if (existing?.state?.active === true) return existing
  const service = new SessionActivityService(ctx, options)
  rootServices.set(root, service)
  service.start()
  if (typeof ctx?.effect === 'function') ctx.effect(() => () => service.dispose(), 'dsh-toolbox-ui.sessionActivity')
  return service
}

export function sessionActivityFor(ctx) {
  const root = rootContextOf(ctx)
  const service = root && typeof root === 'object' ? rootServices.get(root) : null
  return service?.state?.active === true ? service : null
}

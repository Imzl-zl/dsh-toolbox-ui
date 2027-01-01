// Pure call-log wire model. The face layer owns copy, polling and rendering.

const CALL_LOG_TERMINAL = new Set([
  'succeeded', 'success', 'completed', 'complete', 'done',
  'failed', 'error', 'aborted', 'cancelled', 'canceled', 'interrupted', 'unknown',
])

const callLogFinite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const callLogInteger = (value) => {
  const number = callLogFinite(value)
  return number !== null && Number.isSafeInteger(number) && number >= 0 ? number : null
}
const callLogText = (value) => (typeof value === 'string' && value.length > 0 ? value : null)
const callLogBoolean = (value) => (typeof value === 'boolean' ? value : null)
const callLogObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : null)
const callLogList = (value) => (Array.isArray(value) ? value : null)

function callLogRoute(raw) {
  const route = callLogObject(raw)
  if (!route) return null
  return {
    provider: callLogText(route.provider),
    model: callLogText(route.model),
  }
}

function callLogUsage(raw) {
  const usage = callLogObject(raw) || {}
  return {
    inputTokens: callLogInteger(usage.inputTokens),
    cacheReadTokens: callLogInteger(usage.cacheReadTokens),
    cacheWriteTokens: callLogInteger(usage.cacheWriteTokens),
    outputTokens: callLogInteger(usage.outputTokens),
  }
}

function callLogRetry(raw) {
  const retry = callLogObject(raw)
  if (!retry) return null
  return {
    started: retry.started === true,
    retry: callLogInteger(retry.retry),
    delayMs: callLogInteger(retry.delayMs),
    failureCode: callLogText(retry.failureCode),
  }
}

function callLogFinish(raw) {
  const finish = callLogObject(raw)
  if (!finish) return null
  return {
    kind: callLogText(finish.kind),
    code: callLogText(finish.code),
  }
}

function callLogProtection(raw) {
  const protection = callLogObject(raw)
  if (!protection) return null
  return {
    collection: callLogText(protection.collection),
    managed: protection.managed === true,
    identityUnchanged: protection.identityUnchanged === true,
    reused: protection.reused === true,
    reuseState: callLogText(protection.reuseState),
  }
}

function callLogCompaction(raw) {
  const compaction = callLogObject(raw)
  if (!compaction) return null
  return {
    decision: callLogText(compaction.decision),
    mode: callLogText(compaction.mode),
    rawBytes: callLogInteger(compaction.rawBytes),
    afterBytes: callLogInteger(compaction.afterBytes),
    savedBytes: callLogFinite(compaction.savedBytes),
    predicted: compaction.predicted === true,
    applied: compaction.applied === true,
    reason: callLogText(compaction.reason),
  }
}

function callLogRecalls(raw) {
  const recalls = callLogList(raw)
  if (!recalls) return null
  return recalls.map((value) => {
    const recall = callLogObject(value) || {}
    return {
      selectorKind: callLogText(recall.selectorKind),
      outcome: callLogText(recall.outcome),
      requestBytes: callLogInteger(recall.requestBytes),
      recalledBytes: callLogInteger(recall.recalledBytes),
      targetResolved: callLogBoolean(recall.targetResolved),
    }
  })
}

function callLogSearchTools(raw) {
  const list = callLogList(raw)
  if (!list) return null
  return list.map((value) => {
    const tool = callLogObject(value) || {}
    return {
      name: callLogText(tool.name),
      identityKnown: callLogBoolean(tool.identityKnown),
      callCount: callLogInteger(tool.callCount),
      successCount: callLogInteger(tool.successCount),
      failureCount: callLogInteger(tool.failureCount),
      callStatus: callLogText(tool.callStatus),
    }
  })
}

function callLogCandidates(raw) {
  const list = callLogList(raw)
  if (!list) return null
  return list.map((value) => {
    const candidate = callLogObject(value) || {}
    return { name: callLogText(candidate.name) }
  })
}

function callLogSearch(raw) {
  const search = callLogObject(raw)
  if (!search) return null
  return {
    type: callLogText(search.type),
    queryOmittedReason: callLogText(search.queryOmittedReason),
    query: callLogText(search.queryOmittedReason) ? null : callLogText(search.query),
    loaded: callLogSearchTools(search.loaded),
    candidates: callLogCandidates(search.candidates),
    result: callLogText(search.result),
    identityBasis: callLogText(search.identityBasis),
  }
}

function callLogNormalizeEntry(raw) {
  const entry = callLogObject(raw)
  if (!entry) return null
  const id = callLogText(entry.id)
  const kind = callLogText(entry.kind)
  if (!id || (kind !== 'request' && kind !== 'tool' && kind !== 'retention')) return null
  if (kind === 'retention') {
    return {
      id,
      kind,
      at: callLogInteger(entry.at),
      cause: callLogText(entry.cause),
      changes: (callLogList(entry.changes) || []).map((value) => {
        const change = callLogObject(value) || {}
        return {
          name: callLogText(change.name),
          from: callLogText(change.from),
          to: change.to === null ? null : callLogText(change.to),
          reason: callLogText(change.reason),
        }
      }),
    }
  }
  const common = {
    id,
    kind,
    status: callLogText(entry.status),
    active: entry.active === true,
    startedAt: callLogInteger(entry.startedAt),
    observedStartedAt: callLogInteger(entry.observedStartedAt),
    endedAt: callLogInteger(entry.endedAt),
  }
  if (kind === 'request') {
    return {
      ...common,
      sequence: callLogInteger(entry.sequence),
      attempt: callLogInteger(entry.attempt),
      turn: callLogInteger(entry.turn),
      step: callLogInteger(entry.step),
      timingBasis: callLogText(entry.timingBasis),
      firstTokenMs: callLogInteger(entry.firstTokenMs),
      firstTokenAt: callLogInteger(entry.firstTokenAt),
      firstTextMs: callLogInteger(entry.firstTextMs),
      firstTextState: callLogText(entry.firstTextState),
      totalMs: callLogInteger(entry.totalMs),
      speed: callLogFinite(entry.speed),
      speedBasis: callLogText(entry.speedBasis),
      route: callLogRoute(entry.route),
      usage: callLogUsage(entry.usage),
      cacheHit: callLogFinite(entry.cacheHit),
      retry: callLogRetry(entry.retry),
      finish: callLogFinish(entry.finish),
    }
  }
  return {
    ...common,
    toolName: callLogText(entry.toolName),
    origin: callLogText(entry.origin),
    durationMs: callLogInteger(entry.durationMs),
    errorCode: callLogText(entry.errorCode),
    exitCode: callLogInteger(entry.exitCode),
    protection: callLogProtection(entry.protection),
    compaction: callLogCompaction(entry.compaction),
    recalls: callLogRecalls(entry.recalls),
    search: callLogSearch(entry.search),
  }
}

function callLogNormalizeInventory(raw) {
  const inventory = callLogObject(raw) || {}
  const collection = (value, withEnabled) => {
    const source = callLogObject(value) || {}
    return {
      actual: callLogInteger(source.actual),
      configured: callLogInteger(source.configured),
      ...(withEnabled ? { enabled: callLogBoolean(source.enabled) } : {}),
      items: callLogList(source.items),
    }
  }
  return {
    status: callLogText(inventory.status),
    reason: callLogText(inventory.reason),
    base: collection(inventory.base, false),
    protected: collection(inventory.protected, true),
  }
}

function callLogEntryTime(entry) {
  return entry.startedAt ?? entry.observedStartedAt ?? entry.endedAt ?? entry.at ?? Number.NEGATIVE_INFINITY
}

function callLogSortEntries(entries) {
  return [...entries].sort((left, right) => {
    const difference = callLogEntryTime(right) - callLogEntryTime(left)
    if (difference) return difference
    if (left.kind === 'request' && right.kind === 'request' && left.sequence !== null && right.sequence !== null) {
      return right.sequence - left.sequence
    }
    return right.id.localeCompare(left.id)
  })
}

function callLogMerge(previous, raw) {
  const incoming = callLogObject(raw) || {}
  const entries = (callLogList(incoming.entries) || []).map(callLogNormalizeEntry).filter(Boolean)
  const reset = incoming.reset === true || previous === null
  let rows = previous?.entries
  if (reset || entries.length) {
    const byId = new Map(reset ? [] : rows.map(entry => [entry.id, entry]))
    for (const entry of entries) byId.set(entry.id, entry)
    rows = callLogSortEntries(byId.values())
  }
  const inventory = incoming.inventory === null ? null : callLogNormalizeInventory(incoming.inventory)
  const notes = (callLogList(incoming.notes) || []).filter(note => typeof note === 'string')
  return {
    reset,
    cursor: callLogInteger(incoming.cursor),
    entries: rows,
    inventory: inventory && previous?.inventory && JSON.stringify(inventory) === JSON.stringify(previous.inventory)
      ? previous.inventory : inventory,
    notes: previous && notes.length === previous.notes.length && notes.every((note, i) => note === previous.notes[i])
      ? previous.notes : notes,
    generatedAt: callLogInteger(incoming.generatedAt),
  }
}

function callLogEntryComparable(entry) {
  if (!entry.route?.provider || !entry.route?.model) return null
  return entry.route.provider + '\u0000' + entry.route.model
}

function callLogCompleted(entry) {
  return !entry.active && entry.endedAt !== null && CALL_LOG_TERMINAL.has(entry.status)
}

function callLogRequestComparisons(entries) {
  const requests = entries
    .filter((entry) => entry.kind === 'request')
    .sort((left, right) => {
      if (left.sequence !== null && right.sequence !== null && left.sequence !== right.sequence) {
        return left.sequence - right.sequence
      }
      return callLogEntryTime(left) - callLogEntryTime(right)
    })
  const comparisons = new Map()
  for (let index = 1; index < requests.length; index += 1) {
    const prior = requests[index - 1]
    const current = requests[index]
    if (!callLogCompleted(prior) || !callLogCompleted(current)) continue
    if (prior.timingBasis !== 'host' || current.timingBasis !== 'host') continue
    if (prior.firstTokenMs === null || current.firstTokenMs === null) continue
    const route = callLogEntryComparable(prior)
    if (!route || route !== callLogEntryComparable(current)) continue
    comparisons.set(current.id, current.firstTokenMs - prior.firstTokenMs)
  }
  return comparisons
}

function callLogSearchCounts(search) {
  if (!search) return { loaded: null, candidates: null, called: null }
  const loaded = search.loaded
  const callsKnown = loaded !== null && loaded.every((tool) =>
    tool.identityKnown === true && tool.successCount !== null && tool.failureCount !== null)
  const called = loaded === null
    ? null
    : loaded.length === 0
      ? 0
      : callsKnown
        ? loaded.filter((tool) => tool.successCount > 0).length
        : null
  return {
    loaded: loaded ? loaded.length : null,
    candidates: search.candidates ? search.candidates.length : null,
    called,
  }
}

function callLogPending(view, live) {
  if (!view || !live || view === live) return { newCount: 0, changedCount: 0, hasPending: Boolean(live && !view) }
  let newCount = 0
  let changedCount = 0
  if (view.entries !== live.entries) {
    const previous = new Map(view.entries.map(entry => [entry.id, entry]))
    for (const entry of live.entries) {
      if (entry.kind === 'retention') continue
      if (!previous.has(entry.id)) newCount += 1
      else if (previous.get(entry.id) !== entry) changedCount += 1
    }
  }
  return {
    newCount,
    changedCount,
    hasPending: newCount > 0 || changedCount > 0 || view.inventory !== live.inventory || view.notes !== live.notes,
  }
}

function callLogTrackObservations(previous, activeEntries, now, preserveIds = []) {
  const next = new Map()
  for (const id of preserveIds) {
    if (previous.has(id)) next.set(id, previous.get(id))
  }
  for (const entry of activeEntries) {
    next.set(entry.id, previous.get(entry.id) ?? now)
  }
  return next
}


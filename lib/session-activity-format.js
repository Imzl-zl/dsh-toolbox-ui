// Pure formatting, validation, sanitizing, and public projection for session activity.

export const ACTIVITY_LIMITS = Object.freeze({
  agents: 16,
  entries: 120,
  revisions: 300,
  initialEvents: 1200,
  recalls: 10,
  retentionEntries: 20,
  queryChars: 120,
  labelChars: 96,
})

export const USAGE_FIELDS = Object.freeze([
  'inputTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'outputTokens',
])

export const emptyUsage = () => ({
  inputTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  outputTokens: null,
})

export function normalizeUsage(usage) {
  if (usage === null || typeof usage !== 'object' || Array.isArray(usage)) return emptyUsage()
  const out = {}
  let present = false
  for (const field of USAGE_FIELDS) {
    const value = finiteNonNegative(usage[field])
    out[field] = value
    if (value !== null) present = true
  }
  return present ? out : emptyUsage()
}

export function cacheHitOf(usage) {
  if (finiteNonNegative(usage?.inputTokens) === null
    || finiteNonNegative(usage.cacheReadTokens) === null
    || finiteNonNegative(usage.cacheWriteTokens) === null) return null
  const prompt = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
  return prompt > 0 ? usage.cacheReadTokens / prompt : null
}

export function finiteNonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function finiteTime(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

export function safeCount(value) {
  return finiteNonNegative(value)
}

export function safeBytes(value) {
  return finiteNonNegative(value)
}

export function boundedLabel(value, limit = ACTIVITY_LIMITS.labelChars) {
  if (typeof value !== 'string') return null
  const normalized = value.replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim()
  if (normalized === '') return null
  return normalized.length <= limit ? normalized : normalized.slice(0, Math.max(0, limit - 1)) + '…'
}

export function safeKey(value, limit = ACTIVITY_LIMITS.labelChars) {
  return boundedLabel(typeof value === 'string' ? value : null, limit)
}

export function safeCode(value) {
  const text = boundedLabel(typeof value === 'string' ? value : null, 80)
  return text === null ? null : text.replace(/[^A-Za-z0-9_.:/-]+/gu, '_')
}

export function safeBoolean(value) {
  return value === true
}

export function normalizeRoute(route) {
  if (route === null || typeof route !== 'object') return null
  const provider = safeKey(route.provider, 80)
  const model = safeKey(route.model ?? route.id, 120)
  return provider === null && model === null ? null : { provider, model }
}

/**
 * Return only a small displayable query. Credential-shaped values, absolute
 * personal paths, and control-bearing input are omitted rather than copied.
 */
export function safeQuery(raw) {
  if (typeof raw !== 'string') return { query: null, queryOmittedReason: null }
  const text = raw.replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim()
  if (text === '') return { query: null, queryOmittedReason: null }
  const sensitive = [
    /\bbearer\s+\S+/iu,
    /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|passwd|authorization)\s*[:=]\s*\S+/iu,
    /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}\b/u,
    /\bgh[pousr]_[A-Za-z0-9]{12,}\b/u,
    /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/u,
    /\bAKIA[0-9A-Z]{16}\b/u,
    /[a-z][a-z0-9+.-]*:\/\/[^/\s]+@/iu,
    /(?:^|\s)(?:[A-Za-z]:\\|\/(?:home|Users)\/)/u,
    /\b[0-9a-f]{32,}\b/iu,
  ]
  if (sensitive.some(pattern => pattern.test(text))) {
    return { query: null, queryOmittedReason: 'privacy-redacted' }
  }
  const limit = ACTIVITY_LIMITS.queryChars
  return {
    query: text.length <= limit ? text : text.slice(0, limit - 1) + '…',
    queryOmittedReason: null,
  }
}

/** Host `isTokenDelta`: non-empty text/reasoning/tool argument or a named tool call. */
export function isTokenDelta(chunk) {
  if (!chunk || typeof chunk !== 'object') return false
  if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') return chunk.text !== ''
  if (chunk.type === 'tool-call-delta') return chunk.argumentsDelta !== '' || chunk.name !== undefined
  return false
}

export function hasNonWhitespace(value) {
  return typeof value === 'string' && /\S/u.test(value)
}

/** Host visible text excludes reasoning and tool protocol blocks. */
export function chunkHasVisibleText(chunk) {
  if (!chunk || typeof chunk !== 'object') return false
  if (chunk.type === 'text-delta') return hasNonWhitespace(chunk.text)
  return chunk.type === 'block-end' && chunk.block?.type === 'text' && hasNonWhitespace(chunk.block.text)
}

export function chunkHasToolCall(chunk) {
  return chunk?.type === 'tool-call-delta'
    || (chunk?.type === 'block-end' && chunk.block?.type === 'tool-call')
    || (chunk?.type === 'finish' && chunk.reason?.kind === 'tool-calls')
}

export function inspectDurableStream(stream) {
  let firstTokenAt = null
  let firstTextAt = null
  let sawToolCall = false
  let finishKind = null
  let failureCode = null
  let usage = null
  let complete = false
  // Packed runs can hold thousands of fragments. Read only the prefix needed
  // for timing, then continue to the next record for usage and finish evidence.
  for (const record of Array.isArray(stream) ? stream : []) {
    if (record?.type !== 'chunk') {
      const text = record?.type === 'text-chunks'
      const tool = record?.type === 'tool-call-chunks'
      if (!text && !tool && record?.type !== 'reasoning-chunks') continue
      const fragments = tool ? record.args : record.texts
      if (!Array.isArray(fragments) || !fragments.length) continue
      if (tool) sawToolCall = true
      let at = finiteTime(record.time0)
      if (tool && record.name !== undefined) firstTokenAt ??= at
      for (let i = 0; i < fragments.length && (firstTokenAt === null || (text && firstTextAt === null)); i++) {
        if (at === null) break
        if (i > 0) {
          const gap = finiteNonNegative(record.dt?.[i - 1])
          if (gap === null) break
          at += gap
        }
        const value = fragments[i]
        if (typeof value !== 'string' || !value) continue
        firstTokenAt ??= at
        if (text && hasNonWhitespace(value)) firstTextAt ??= at
      }
      continue
    }
    const { chunk } = record
    if (!chunk || typeof chunk !== 'object') continue
    const time = finiteTime(record.time)
    if (chunk.type === 'usage') usage = chunk.usage
    if (chunk.type === 'finish') {
      complete = true
      finishKind = typeof chunk.reason?.kind === 'string' ? chunk.reason.kind : null
      failureCode = safeCode(chunk.reason?.failure?.code)
    }
    if (chunkHasToolCall(chunk)) sawToolCall = true
    if (firstTokenAt === null && isTokenDelta(chunk) && time !== null) firstTokenAt = time
    if (firstTextAt === null && chunkHasVisibleText(chunk) && time !== null) firstTextAt = time
  }
  return { firstTokenAt, firstTextAt, sawToolCall, finishKind, failureCode, usage, complete }
}

export function publicCompaction(compaction) {
  if (!compaction) return null
  return { ...compaction }
}

export function publicProtection(protection) {
  if (!protection) return null
  return {
    collection: protection.collection ?? null,
    managed: protection.managed === true,
    identityUnchanged: protection.identityUnchanged === true,
    reused: protection.reused === true,
  }
}

export function publicRecall(recall) {
  return {
    selectorKind: recall.selectorKind ?? null,
    outcome: recall.outcome ?? null,
    requestBytes: safeBytes(recall.requestBytes),
    recalledBytes: safeBytes(recall.recalledBytes),
    recordPresent: recall.recordPresent === true,
    targetResolved: recall.targetResolved === true,
    targetToolName: recall.targetToolName ?? null,
  }
}

export function publicSearch(search) {
  if (!search) return null
  return {
    type: search.type,
    query: search.query,
    queryOmittedReason: search.queryOmittedReason,
    loaded: search.loaded.map(item => ({
      name: item.name,
      identityKnown: item.identityKnown,
      callCount: item.callCount,
      successCount: item.successCount,
      failureCount: item.failureCount,
      callStatus: item.callStatus,
    })),
    candidates: search.candidates.map(item => ({ name: item.name })),
    result: search.result,
    identityBasis: search.identityBasis,
    startedAt: search.startedAt,
    endedAt: search.endedAt,
    durationMs: search.durationMs,
  }
}

export function publicRequest(entry) {
  const retry = entry.retry ? {
    started: entry.retry.started === true,
    retry: safeCount(entry.retry.retry),
    delayMs: safeCount(entry.retry.delayMs),
    failureCode: safeCode(entry.retry.failureCode),
  } : null
  const finish = entry.finish ? {
    kind: entry.finish.kind ?? null,
    code: entry.finish.code ?? null,
  } : null
  return {
    id: entry.id,
    kind: 'request',
    sequence: entry.sequence,
    attempt: entry.attempt,
    turn: entry.turn,
    step: entry.step,
    status: entry.status,
    active: entry.active === true,
    startedAt: entry.startedAt,
    observedStartedAt: entry.observedStartedAt,
    endedAt: entry.endedAt,
    timingBasis: entry.timingBasis,
    firstTokenMs: entry.firstTokenMs,
    firstTokenAt: entry.firstTokenAt,
    firstTextMs: entry.firstTextMs,
    firstTextState: entry.firstTextState,
    totalMs: entry.totalMs,
    speed: entry.speed,
    speedBasis: entry.speedBasis,
    route: entry.route ? { ...entry.route } : null,
    usage: normalizeUsage(entry.usage),
    cacheHit: entry.cacheHit,
    retry,
    finish,
  }
}

export function publicTool(entry, search) {
  return {
    id: entry.id,
    kind: 'tool',
    toolName: entry.toolName,
    origin: entry.origin,
    status: entry.status,
    active: entry.active === true,
    startedAt: entry.startedAt,
    observedStartedAt: entry.observedStartedAt,
    endedAt: entry.endedAt,
    durationMs: entry.durationMs,
    errorCode: entry.errorCode,
    exitCode: entry.exitCode,
    protection: publicProtection(entry.protection),
    compaction: publicCompaction(entry.compaction),
    recalls: entry.recalls === null ? null : entry.recalls.map(publicRecall),
    search: publicSearch(search),
  }
}

export function publicRetention(entry) {
  return {
    id: entry.id,
    kind: 'retention',
    at: entry.at,
    cause: entry.cause,
    changes: entry.changes.map(change => ({
      name: change.name,
      from: change.from,
      to: change.to,
      reason: change.reason,
    })),
  }
}

export function projectEntry(entry, search) {
  if (entry.kind === 'request') return publicRequest(entry)
  if (entry.kind === 'retention') return publicRetention(entry)
  return publicTool(entry, search)
}

function inventoryName(item) {
  if (typeof item === 'string') return safeKey(item, 180)
  return safeKey(item?.name, 180)
}

function reuseFor(name, identity, reuseByTool, reuseIdentities) {
  if (reuseByTool.size === 0) return { reuseCount: 0, lastUsedAt: null }
  const identities = reuseIdentities.get(name)
  if (identities && identities.size > 1 && typeof identity !== 'string') {
    return { reuseCount: null, lastUsedAt: null }
  }
  const keyIdentity = typeof identity === 'string'
    ? identity
    : identities?.size === 1 ? identities.values().next().value : ''
  const found = reuseByTool.get(`${name}\u0000${keyIdentity}`)
  return found
    ? { reuseCount: found.count, lastUsedAt: found.lastUsedAt }
    : { reuseCount: 0, lastUsedAt: null }
}

/** Convert ToolSearch's runtime snapshot into the single wire inventory shape. */
export function canonicalInventory(snapshot, reuseByTool = new Map(), reuseIdentities = new Map(), options = {}) {
  const includeItems = options?.includeItems !== false
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return {
      status: 'unknown',
      reason: 'inventory-unavailable',
      base: {
        actual: null,
        configured: null,
        ...(includeItems ? { items: null } : {}),
      },
      protected: {
        actual: null,
        configured: null,
        enabled: null,
        ...(includeItems ? { items: null } : {}),
      },
    }
  }
  const base = snapshot.base ?? snapshot.basic ?? {}
  const protectedSet = snapshot.protected ?? snapshot.extra ?? {}
  const baseNames = includeItems && Array.isArray(base.items ?? base.names)
    ? (base.items ?? base.names).map(inventoryName).filter(Boolean)
    : null
  const protectedSource = includeItems && Array.isArray(protectedSet.items ?? protectedSet.names)
    ? (protectedSet.items ?? protectedSet.names)
    : null
  const protectedItems = protectedSource === null ? null : protectedSource.flatMap(item => {
    const name = inventoryName(item)
    if (!name) return []
    const identity = typeof item === 'object' && typeof item.identity === 'string' ? item.identity : null
    return [{ name, ...reuseFor(name, identity, reuseByTool, reuseIdentities) }]
  })
  const out = {
    status: safeKey(snapshot.status, 32) ?? 'unknown',
    base: {
      actual: safeCount(base.actual ?? base.count),
      configured: safeCount(base.configured ?? base.capacity ?? base.limit),
      ...(includeItems ? { items: baseNames } : {}),
    },
    protected: {
      actual: safeCount(protectedSet.actual ?? protectedSet.count),
      configured: safeCount(protectedSet.configured ?? protectedSet.capacity ?? protectedSet.limit),
      enabled: typeof protectedSet.enabled === 'boolean' ? protectedSet.enabled : null,
      ...(includeItems ? { items: protectedItems } : {}),
    },
  }
  const reason = safeKey(snapshot.reason, 80)
  if (reason !== null) out.reason = reason
  return out
}

export function errorWithCode(code) {
  const error = new Error(code)
  error.code = code
  return error
}

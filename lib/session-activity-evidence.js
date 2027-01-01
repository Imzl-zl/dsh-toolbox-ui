// Pure parsers and attribution rules for search, protection, compaction, and recall.

import { BROWSE_PROTOCOL } from './tool-search-browse.js'
import { isToolSearchProtocol, parseDiscoverySnapshot } from './tool-search-state.js'
import {
  safeBoolean,
  safeBytes,
  safeCode,
  safeCount,
  safeKey,
  safeQuery,
} from './session-activity-format.js'

const SEARCH_ARGUMENT_KEYS = new Set(['query', 'mode', 'server', 'cursor', 'max_results', 'select'])

/**
 * Only the published ToolSearch/browse argument vocabulary may cross this
 * boundary. Arbitrary tool arguments are never retained.
 */
export function searchArgumentsHint(raw) {
  if (typeof raw === 'string') {
    if (raw.length > 16_384) return null
    if (!/"(?:query|select|mode)"\s*:/.test(raw)) return null
  }
  let parsed = raw
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const keys = Object.keys(parsed)
  if (keys.length === 0 || keys.some(key => !SEARCH_ARGUMENT_KEYS.has(key))) return null
  if (typeof parsed.query !== 'string' && typeof parsed.select !== 'string' && typeof parsed.mode !== 'string') return null
  if (parsed.mode !== undefined && parsed.mode !== 'search' && parsed.mode !== 'browse') return null
  const rawQuery = typeof parsed.query === 'string'
    ? parsed.query
    : typeof parsed.select === 'string' ? `select:${parsed.select}` : ''
  return safeQuery(rawQuery)
}

function structured(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  return value.protocol === BROWSE_PROTOCOL || isToolSearchProtocol(value.protocol) ? value : null
}

function parsedText(blocks) {
  if (!Array.isArray(blocks)) return null
  for (const block of blocks) {
    if (block?.type !== 'text' || typeof block.text !== 'string') continue
    try {
      const parsed = JSON.parse(block.text)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch {
      // Not a structured tool-result payload.
    }
  }
  return null
}

function mergePayload(bodyValue, metaValue) {
  const body = structured(bodyValue)
  const meta = structured(metaValue)
  if (body === null && meta === null) return null
  if (body === null) return meta
  if (meta === null) return body
  return {
    ...body,
    ...meta,
    discoverySnapshot: meta.discoverySnapshot ?? body.discoverySnapshot,
  }
}

export function searchPayloadFromExecution(execution, result) {
  const meta = structured(result?.meta)
  const value = structured(result?.value)
  if (value !== null || meta !== null) {
    const body = value
      ?? (meta === null ? null : structured(parsedText(result?.content)))
      ?? (meta === null ? null : structured(parsedText(execution?.result?.content)))
    return mergePayload(body, meta)
  }
  return null
}

export function searchPayloadFromDurable(data) {
  const meta = structured(data?.meta)
  if (meta === null) return null
  const body = structured(parsedText(data?.message?.content))
    ?? structured(parsedText(data?.content))
  return mergePayload(body, meta)
}

function queryOf(payload, hint) {
  if (typeof payload.query === 'string') return payload.query
  if (typeof hint?.query === 'string') return hint.query
  return ''
}

function searchType(protocol, query) {
  if (protocol === BROWSE_PROTOCOL) return 'browse'
  return String(query).trim().startsWith('select:') ? 'named' : 'keyword'
}

function candidateNames(payload, loadedNames) {
  const names = new Set()
  if (payload.protocol === BROWSE_PROTOCOL) {
    for (const item of Array.isArray(payload.entries) ? payload.entries : []) {
      const name = safeKey(item?.name, 180)
      if (name) names.add(name)
    }
  } else {
    for (const item of Array.isArray(payload.alsoMatching) ? payload.alsoMatching : []) {
      const name = safeKey(item?.name, 180)
      if (name) names.add(name)
    }
    for (const group of Array.isArray(payload.nearMatches) ? payload.nearMatches : []) {
      for (const item of Array.isArray(group?.candidates) ? group.candidates : []) {
        const name = safeKey(item?.name, 180)
        if (name) names.add(name)
      }
    }
  }
  return [...names].filter(name => !loadedNames.has(name)).slice(0, 50).map(name => ({ name }))
}

/**
 * Turn a validated ToolSearch/browse result into one canonical search record.
 * Returns both the search and the latest same-identity deliveries.
 */
export function parseSearchEvidence(payload, toolEntry, resultTime, queryHint, followUpObservable = false) {
  if (!payload || typeof payload !== 'object') return null
  const rawQuery = queryOf(payload, queryHint)
  const query = queryHint && typeof payload.query !== 'string'
    && (queryHint.query !== null && queryHint.query !== undefined || queryHint.queryOmittedReason)
    ? queryHint
    : safeQuery(rawQuery)
  const type = searchType(payload.protocol, query.query ?? rawQuery)
  const snapshot = parseDiscoverySnapshot(payload)
  const identities = snapshot?.kind === 'v3'
    ? new Map(snapshot.entries.map(entry => [entry.name, entry.identity]))
    : new Map()
  const loadedNames = new Set()
  const loaded = []
  if (payload.protocol !== BROWSE_PROTOCOL) {
    for (const match of Array.isArray(payload.matches) ? payload.matches : []) {
      if (match?.found === false) continue
      const name = safeKey(match?.name, 180)
      if (!name || loadedNames.has(name)) continue
      loadedNames.add(name)
      loaded.push({
        name,
        identity: identities.get(name) ?? null,
        identityKnown: identities.has(name),
        callCount: followUpObservable ? 0 : null,
        successCount: followUpObservable ? 0 : null,
        failureCount: followUpObservable ? 0 : null,
        callStatus: null,
      })
    }
  }
  const candidates = candidateNames(payload, loadedNames)
  const result = loaded.length === 0 && (payload.protocol === BROWSE_PROTOCOL ? candidates.length === 0 : true)
    ? 'zero'
    : type === 'named' ? 'exact' : type
  const startedAt = toolEntry.startedAt ?? null
  const endedAt = resultTime ?? null
  const search = {
    type,
    query: query.query,
    queryOmittedReason: query.queryOmittedReason,
    loaded: loaded.map(({ identity, ...item }) => item),
    candidates,
    result,
    identityBasis: snapshot?.kind === 'v3' ? 'identity' : 'unavailable',
    startedAt,
    endedAt,
    durationMs: startedAt !== null && endedAt !== null ? Math.max(0, endedAt - startedAt) : null,
  }
  const identitiesByItem = new Map(loaded.map((item, index) => [index, item.identity]))
  return { search, identities: identitiesByItem }
}

export function latestSearchDelivery(deliveries, name, identity) {
  if (typeof name !== 'string' || typeof identity !== 'string') return null
  const delivered = deliveries.get(name)
  return delivered?.identity === identity ? delivered : null
}

export function recordSearchDelivery(deliveries, search, searchId, identities) {
  for (let index = 0; index < search.loaded.length; index += 1) {
    const item = search.loaded[index]
    const identity = identities?.get(index) ?? null
    if (!item.identityKnown || identity === null) continue
    deliveries.delete(item.name)
    deliveries.set(item.name, { identity, searchId, name: item.name })
  }
}

export function recordSearchCall(search, itemName, success, reused) {
  const item = search?.loaded?.find(candidate => candidate.name === itemName)
  if (!item) return false
  if (item.callCount === null || item.successCount === null || item.failureCount === null) return false
  item.callCount += 1
  if (success) item.successCount += 1
  else item.failureCount += 1
  item.callStatus = success ? 'success' : 'failed'
  if (reused === true) item.reuseCount = (item.reuseCount ?? 0) + 1
  return true
}

export function evaluateProtection(admission, accepted) {
  if (!admission) return null
  const collection = admission.collection === 'protected' || admission.collection === 'base'
    ? admission.collection
    : null
  const managed = admission.managed === true
  return {
    collection,
    managed,
    identityUnchanged: accepted === true,
    reused: collection === 'protected' && managed && accepted === true,
  }
}

export function normalizeCompaction(meta) {
  if (!meta || typeof meta !== 'object') return null
  const rawBytes = safeBytes(meta.rawBytes)
  const afterBytes = safeBytes(meta.afterBytes)
  const decision = safeCode(meta.decision)
  return {
    decision,
    mode: safeKey(meta.mode, 32),
    filter: safeKey(meta.filter, 80),
    fidelity: safeKey(meta.fidelity, 40),
    reason: safeCode(meta.reason),
    rawBytes,
    afterBytes,
    savedBytes: rawBytes !== null && afterBytes !== null ? rawBytes - afterBytes : null,
    rawTokens: safeCount(meta.rawTokens),
    afterTokens: safeCount(meta.afterTokens),
    estimator: safeKey(meta.estimator, 40),
    sidecarStored: safeBoolean(meta.sidecarStored),
    predicted: decision === 'shadow-replace',
    applied: decision === 'replace',
  }
}

export function normalizeRecall(meta, targetResolved = false, targetToolName = null) {
  if (!meta || typeof meta !== 'object') return null
  return {
    selectorKind: safeKey(meta.selectorKind, 40),
    outcome: safeCode(meta.outcome),
    requestBytes: safeBytes(meta.requestBytes),
    recalledBytes: safeBytes(meta.recalledBytes),
    recordPresent: safeBoolean(meta.recordPresent),
    targetResolved: targetResolved === true,
    targetToolName: targetResolved === true ? safeKey(targetToolName, 180) : null,
  }
}

/**
 * A recall target is resolved only when the recorded target call id identifies
 * exactly one earlier tool execution in this Agent. Repeated ids stay unresolved.
 */
export function resolveRecallTarget(entries, recallEntry, targetCallId) {
  if (typeof targetCallId !== 'string') return { target: null, recall: null }
  const candidates = []
  for (const candidate of entries.values()) {
    if (candidate.kind !== 'tool' || candidate.id === recallEntry.id) continue
    if (candidate.order >= recallEntry.order || candidate.callId !== targetCallId) continue
    if (candidate.recallOperation === true) continue
    candidates.push(candidate)
  }
  if (candidates.length !== 1) return { target: null, recall: null }
  const target = candidates[0]
  return {
    target,
    recall: normalizeRecall({
      selectorKind: recallEntry.pendingRecall?.selectorKind,
      outcome: recallEntry.pendingRecall?.outcome,
      requestBytes: recallEntry.pendingRecall?.requestBytes,
      recalledBytes: recallEntry.pendingRecall?.recalledBytes,
      recordPresent: recallEntry.pendingRecall?.recordPresent,
    }, true, target.toolName),
  }
}

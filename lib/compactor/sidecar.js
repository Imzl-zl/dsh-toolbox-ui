import { createHash } from 'node:crypto'
import { readdirSync, statSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { dshCachePath } from '@deepseek-ai/dsh-home-paths'
import { DEFAULT_COMPACTOR_CONFIG } from './config.js'
import { selectDomainSlice } from './selectors.js'

const RECALL_MAX_BYTES = 16 * 1024
const MAX_LINES_PER_RECALL = 200
const MAX_GREP_LINES = 120
const PRUNE_EVERY_SAVES = 25
const PRUNE_MIN_INTERVAL_MS = 60 * 1000
const STDERR_MARKER = '[stderr]\n'

function sidecarId(sessionId, callId) {
  return createHash('sha256').update(`${sessionId}\0${callId}`).digest('hex').slice(0, 16)
}

function hasSession(id) {
  return typeof id === 'string' && id.trim().length > 0 && id.trim() !== 'standalone'
}

function checkCapacity(bytes, policy) {
  const limit = Math.min(policy.maxEntryBytes, policy.maxTotalBytes)
  if (bytes > limit) {
    throw Object.assign(new Error(`sidecar entry (${bytes} bytes) exceeds available capacity (${limit})`), { code: 'sidecar-entry-too-large' })
  }
}

function locateStreams(originalContent, originalStdout, originalStderr) {
  if (!originalContent.startsWith(originalStdout)) return null
  const stdoutEnd = originalStdout.length
  if (originalStderr.length === 0) {
    return { stdoutEnd, stderrStart: stdoutEnd, stderrEnd: stdoutEnd }
  }
  let markerStart = stdoutEnd
  if (originalStdout.length > 0 && !originalStdout.endsWith('\n')) {
    if (originalContent[markerStart] !== '\n') return null
    markerStart += 1
  }
  if (originalContent.slice(markerStart, markerStart + STDERR_MARKER.length) !== STDERR_MARKER) return null
  const stderrStart = markerStart + STDERR_MARKER.length
  const stderrEnd = stderrStart + originalStderr.length
  if (originalContent.slice(stderrStart, stderrEnd) !== originalStderr) return null
  return { stdoutEnd, stderrStart, stderrEnd }
}

// Cache a single rendering. Offsets use JS string indices (UTF-16 code units).
export function prepareSidecar(record, policy, savedAt = Date.now()) {
  const {
    sessionId, callId, tool, filter, templateId, exitCode, originalContent,
    originalStdout = '', originalStderr = '',
  } = record
  if (!hasSession(sessionId)) {
    throw Object.assign(new Error('A session is required for recall'), { code: 'sidecar-session-required' })
  }
  if (typeof callId !== 'string' || !callId || ![originalContent, originalStdout, originalStderr].every(s => typeof s === 'string')) {
    throw Object.assign(new Error('Invalid recall record'), { code: 'sidecar-invalid-record' })
  }
  const offsets = locateStreams(originalContent, originalStdout, originalStderr)
  if (offsets === null) {
    throw Object.assign(new Error('Cannot recover the original streams'), { code: 'sidecar-invalid-record' })
  }
  const { stdoutEnd, stderrStart, stderrEnd } = offsets
  const id = sidecarId(sessionId, callId)
  const payload = JSON.stringify({
    version: 2, id, sessionId, callId, tool, filter, templateId, exitCode,
    originalContent, stdoutEnd, stderrStart, stderrEnd, savedAt,
  })
  const bytes = Buffer.byteLength(payload)
  checkCapacity(bytes, policy)
  return { id, payload, bytes }
}

function restoreStreams(record) {
  const { version, originalContent, stdoutEnd, stderrStart, stderrEnd } = record
  if (typeof originalContent !== 'string') return undefined
  if (version === undefined) { // v2.3 stored both streams explicitly.
    return [record.originalStdout, record.originalStderr].every(s => typeof s === 'string') ? record : undefined
  }
  if (version !== 2 || ![stdoutEnd, stderrStart, stderrEnd].every(Number.isSafeInteger)
    || stdoutEnd < 0 || stdoutEnd > stderrStart || stderrStart > stderrEnd || stderrEnd > originalContent.length) {
    return undefined
  }
  const originalStdout = originalContent.slice(0, stdoutEnd)
  const originalStderr = originalContent.slice(stderrStart, stderrEnd)
  const located = locateStreams(originalContent, originalStdout, originalStderr)
  if (located === null
    || located.stdoutEnd !== stdoutEnd
    || located.stderrStart !== stderrStart
    || located.stderrEnd !== stderrEnd) {
    return undefined
  }
  return {
    ...record,
    originalStdout,
    originalStderr,
  }
}

export function selectFromSidecar(record, selector = 'tail:80') {
  const raw = typeof selector === 'string' && selector.trim() ? selector.trim() : 'tail:80'
  const page = /^page:(\d+):(.+)$/.exec(raw)
  const key = page?.[2] ?? raw
  if (Buffer.byteLength(key) > 1024 || /[\r\n\0]/.test(key) || key.startsWith('page:')) {
    return { ok: false, text: 'Invalid or oversized selector.' }
  }
  const slice = selectSlice(record, key)
  if (!slice.ok) return slice
  const content = Buffer.from(slice.text)
  const start = page ? Number(page[1]) : 0
  if (page && (!Number.isSafeInteger(start) || start >= content.length || (content[start] & 0xc0) === 0x80)) {
    return { ok: false, text: 'Invalid recall page offset.' }
  }
  if (content.length - start <= RECALL_MAX_BYTES) {
    return page ? { ok: true, text: content.toString('utf8', start) } : slice
  }
  // Measure the rendered selector, including any headers. Page on UTF-8 boundaries,
  // even when the first line alone exceeds the entire recall budget.
  const next = end => `\n[next: page:${end}:${key}]`
  let end = start + RECALL_MAX_BYTES - Buffer.byteLength(next(content.length))
  while ((content[end] & 0xc0) === 0x80) end--
  return { ok: true, text: content.toString('utf8', start, end) + next(end) }
}

function selectSlice(record, normalizedSelector) {
  const content = typeof record.originalContent === 'string' ? record.originalContent : ''

  if (normalizedSelector === 'full') {
    const bytes = Buffer.byteLength(content, 'utf8')
    if (bytes > RECALL_MAX_BYTES) {
      return {
        ok: false,
        reason: 'recall-selector-too-large',
        text: `Original output is ${bytes} bytes (> ${RECALL_MAX_BYTES} byte full-recall cap). Use a targeted selector instead: "test:<name>", "file:<path>", "hunk:<path>:<n>", "commit:<hash>", "lines:<start>:<count>", "grep:<pattern>", or "tail:<n>".`,
      }
    }
    return { ok: true, text: content }
  }

  const domainResult = selectDomainSlice(record, normalizedSelector)
  if (domainResult !== null) return domainResult

  if (normalizedSelector.startsWith('lines:')) {
    const parts = normalizedSelector.slice('lines:'.length).split(':')
    const startLine = Number(parts[0])
    const requestedCount = parts[1] !== undefined ? Number(parts[1]) : 100
    if (parts.length > 2 || !Number.isSafeInteger(startLine) || startLine < 1 || !Number.isSafeInteger(requestedCount) || requestedCount < 1) {
      return { ok: false, text: 'Invalid lines selector: expected "lines:<start>=1+:<count>=1+".' }
    }
    const count = Math.min(requestedCount, MAX_LINES_PER_RECALL)
    const lines = content.replace(/\r\n/g, '\n').split('\n')
    if (startLine > lines.length) return { ok: false, text: `Output has only ${lines.length} lines.` }
    const slice = lines.slice(startLine - 1, startLine - 1 + count)
    const header = `[lines ${startLine}..${Math.min(lines.length, startLine - 1 + slice.length)} of ${lines.length}]`
    return { ok: true, text: `${header}\n${slice.join('\n')}` }
  }

  if (normalizedSelector.startsWith('tail:')) {
    const requested = Number(normalizedSelector.slice('tail:'.length))
    if (!Number.isSafeInteger(requested) || requested < 1) {
      return { ok: false, text: 'Invalid tail selector: expected "tail:<positive-integer>".' }
    }
    const count = Math.min(requested, MAX_LINES_PER_RECALL)
    const lines = content.replace(/\r\n/g, '\n').split('\n')
    const slice = lines.slice(-count)
    return { ok: true, text: `[tail ${slice.length} of ${lines.length} lines]\n${slice.join('\n')}` }
  }

  if (normalizedSelector.startsWith('grep:')) {
    const pattern = normalizedSelector.slice('grep:'.length)
    if (!pattern) return { ok: false, text: 'Invalid grep selector: pattern must be non-empty.' }
    const needle = pattern.toLowerCase()
    const lines = content.replace(/\r\n/g, '\n').split('\n')
    const kept = new Set()
    for (let index = 0; index < lines.length; index += 1) {
      if (!lines[index].toLowerCase().includes(needle)) continue
      for (let cursor = Math.max(0, index - 2); cursor <= Math.min(lines.length - 1, index + 2); cursor += 1) {
        kept.add(cursor)
      }
    }
    if (kept.size === 0) return { ok: false, text: `No lines matched "${pattern}".` }
    const sorted = [...kept].sort((left, right) => left - right)
    const limited = sorted.slice(0, MAX_GREP_LINES)
    const body = limited.map((lineIdx) => `${lineIdx + 1}: ${lines[lineIdx]}`).join('\n')
    const suffix = sorted.length > limited.length ? `\n[... +${sorted.length - limited.length} more matching/context lines]` : ''
    return { ok: true, text: `${body}${suffix}` }
  }

  return {
    ok: false,
    text: `Unsupported selector "${normalizedSelector}". Supported: "test:<name>", "file:<path>", "hunk:<path>:<n>", "commit:<hash>", "lines:<start>:<count>", "grep:<text>", "tail:<n>", or "full".`,
  }
}

export class CompactorSidecarStore {
  constructor(options = {}) {
    this.directory = options.directory ?? dshCachePath('dsh-toolbox-ui', 'compactor')
    this.getPolicy = typeof options.getPolicy === 'function'
      ? options.getPolicy
      : () => DEFAULT_COMPACTOR_CONFIG.recall
    this._savesSincePrune = 0
    this._lastPruneAt = 0
    this._prunePromise = null
  }

  async save(record) {
    return this.savePrepared(prepareSidecar(record, this.getPolicy()))
  }

  async savePrepared({ id, payload, bytes }) {
    const policy = this.getPolicy()
    if (!/^[0-9a-f]{16}$/.test(id)) throw new Error('Invalid sidecar ID')
    checkCapacity(bytes, policy)
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const file = join(this.directory, `${id}.json`)
    await writeFileAtomic(file, payload, { mode: 0o600 })
    this._schedulePrune(policy)
    return { id, bytes }
  }

  async discard(id) {
    if (!/^[0-9a-f]{16}$/.test(id)) return false
    await rm(join(this.directory, `${id}.json`), { force: true })
    return true
  }

  _schedulePrune(policy) {
    this._savesSincePrune += 1
    const now = Date.now()
    if (this._prunePromise !== null) return
    if (this._savesSincePrune < PRUNE_EVERY_SAVES && now - this._lastPruneAt < PRUNE_MIN_INTERVAL_MS) {
      return
    }
    this._savesSincePrune = 0
    this._lastPruneAt = now
    this._prunePromise = this.prune(policy)
      .catch(() => {})
      .finally(() => {
        this._prunePromise = null
      })
  }

  // Called on registration/settings changes only, never on the execution hot path.
  hasLiveEntries() {
    const cutoff = Date.now() - this.getPolicy().ttlHours * 3600 * 1000
    try {
      return readdirSync(this.directory, { withFileTypes: true }).some(entry =>
        entry.isFile() && /^[0-9a-f]{16}\.json$/.test(entry.name)
        && statSync(join(this.directory, entry.name), { throwIfNoEntry: false })?.mtimeMs > cutoff)
    } catch (err) {
      if (err.code === 'ENOENT') return false
      throw err
    }
  }

  async load(id, sessionId) {
    return (await this.lookup(id, sessionId)).record
  }

  async lookup(id, sessionId) {
    if (!hasSession(sessionId)) return { reason: 'recall-session-required' }
    if (typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id)) return { reason: 'recall-unavailable' }
    const file = join(this.directory, `${id}.json`)
    let record
    try {
      record = JSON.parse(await readFile(file, 'utf8'))
    } catch (err) {
      if (err.code === 'ENOENT') return { reason: 'recall-unavailable' }
      if (err instanceof SyntaxError) return { reason: 'recall-invalid-record' }
      throw err
    }
    if (record?.sessionId !== sessionId) return { reason: 'recall-unavailable' }
    if (record.id !== id || !Number.isFinite(record.savedAt) || typeof record.callId !== 'string'
      || sidecarId(sessionId, record.callId) !== id) return { reason: 'recall-invalid-record' }
    if (Date.now() - record.savedAt >= this.getPolicy().ttlHours * 3600 * 1000) {
      await rm(file, { force: true })
      return { reason: 'recall-expired' }
    }
    const restored = restoreStreams(record)
    return restored ? { record: restored } : { reason: 'recall-invalid-record' }
  }

  async prune(policy = this.getPolicy()) {
    let entries = []
    try {
      entries = await readdir(this.directory)
    } catch {
      return
    }
    const files = []
    const cutoff = Date.now() - policy.ttlHours * 3600 * 1000
    for (const name of entries) {
      if (!/^[0-9a-f]{16}\.json$/.test(name)) continue
      const fullPath = join(this.directory, name)
      try {
        const info = await stat(fullPath)
        if (info.mtimeMs < cutoff) {
          await rm(fullPath, { force: true }).catch(() => {})
        } else {
          files.push({ path: fullPath, size: info.size, mtimeMs: info.mtimeMs })
        }
      } catch {}
    }
    let total = files.reduce((sum, item) => sum + item.size, 0)
    if (total <= policy.maxTotalBytes) return
    files.sort((left, right) => left.mtimeMs - right.mtimeMs)
    for (const item of files) {
      if (total <= policy.maxTotalBytes) break
      await rm(item.path, { force: true }).catch(() => {})
      total -= item.size
    }
  }

  async usage() {
    let entries = []
    try {
      entries = await readdir(this.directory)
    } catch {
      return { count: 0, totalBytes: 0, directory: this.directory }
    }
    let count = 0
    let totalBytes = 0
    for (const name of entries) {
      if (!/^[0-9a-f]{16}\.json$/.test(name)) continue
      try {
        const info = await stat(join(this.directory, name))
        count += 1
        totalBytes += info.size
      } catch {}
    }
    return { count, totalBytes, directory: this.directory }
  }

  async clear() {
    let entries = []
    try {
      entries = await readdir(this.directory)
    } catch {
      return { removed: 0 }
    }
    let removed = 0
    for (const name of entries) {
      if (!/^[0-9a-f]{16}\.json$/.test(name)) continue
      try {
        await rm(join(this.directory, name), { force: true })
        removed += 1
      } catch {}
    }
    return { removed }
  }
}

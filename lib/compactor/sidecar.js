import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { dshCachePath } from '@deepseek-ai/dsh-home-paths'
import { DEFAULT_COMPACTOR_CONFIG } from './config.js'
import { selectDomainSlice } from './selectors.js'

const FULL_RECALL_MAX_BYTES = 16 * 1024
const MAX_LINES_PER_RECALL = 200
const MAX_GREP_LINES = 120
const PRUNE_EVERY_SAVES = 25
const PRUNE_MIN_INTERVAL_MS = 60 * 1000

function sidecarId(sessionId, callId) {
  return createHash('sha256').update(`${sessionId}\0${callId}`).digest('hex').slice(0, 16)
}

export function selectFromSidecar(record, selector = 'tail:80') {
  const content = typeof record.originalContent === 'string' ? record.originalContent : ''
  const normalizedSelector = typeof selector === 'string' && selector.trim().length > 0 ? selector.trim() : 'tail:80'

  if (normalizedSelector === 'full') {
    const bytes = Buffer.byteLength(content, 'utf8')
    if (bytes > FULL_RECALL_MAX_BYTES) {
      return {
        ok: false,
        text: `Original output is ${bytes} bytes (> ${FULL_RECALL_MAX_BYTES} byte full-recall cap). Use a targeted selector instead: "test:<name>", "file:<path>", "hunk:<path>:<n>", "commit:<hash>", "lines:<start>:<count>", "grep:<pattern>", or "tail:<n>".`,
      }
    }
    return { ok: true, text: content }
  }

  const domainResult = selectDomainSlice(record, normalizedSelector)
  if (domainResult !== null) return domainResult

  if (normalizedSelector.startsWith('lines:')) {
    const parts = normalizedSelector.slice('lines:'.length).split(':')
    const startLine = Number.parseInt(parts[0], 10)
    const requestedCount = parts[1] !== undefined ? Number.parseInt(parts[1], 10) : 100
    if (!Number.isInteger(startLine) || startLine < 1 || !Number.isInteger(requestedCount) || requestedCount < 1) {
      return { ok: false, text: 'Invalid lines selector: expected "lines:<start>=1+:<count>=1+".' }
    }
    const count = Math.min(requestedCount, MAX_LINES_PER_RECALL)
    const lines = content.replace(/\r\n/g, '\n').split('\n')
    const slice = lines.slice(startLine - 1, startLine - 1 + count)
    const header = `[lines ${startLine}..${Math.min(lines.length, startLine - 1 + slice.length)} of ${lines.length}]`
    return { ok: true, text: `${header}\n${slice.join('\n')}` }
  }

  if (normalizedSelector.startsWith('tail:')) {
    const requested = Number.parseInt(normalizedSelector.slice('tail:'.length), 10)
    if (!Number.isInteger(requested) || requested < 1) {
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
    const policy = this.getPolicy()
    const id = sidecarId(record.sessionId, record.callId)
    const payload = JSON.stringify({
      id,
      sessionId: record.sessionId,
      callId: record.callId,
      tool: record.tool,
      filter: record.filter,
      templateId: record.templateId,
      exitCode: record.exitCode,
      originalStdout: record.originalStdout,
      originalStderr: record.originalStderr,
      originalContent: record.originalContent,
      savedAt: Date.now(),
    })
    const bytes = Buffer.byteLength(payload, 'utf8')
    if (bytes > policy.maxEntryBytes) {
      throw new Error(`sidecar entry (${bytes} bytes) exceeds maxEntryBytes (${policy.maxEntryBytes})`)
    }
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const file = join(this.directory, `${id}.json`)
    await writeFileAtomic(file, payload, { mode: 0o600 })
    this._schedulePrune(policy)
    return { id, bytes }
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
  async load(id, sessionId) {
    if (typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id)) return undefined
    const file = join(this.directory, `${id}.json`)
    try {
      const record = JSON.parse(await readFile(file, 'utf8'))
      if (record.sessionId !== sessionId) return undefined
      const policy = this.getPolicy()
      const ttlMs = policy.ttlHours * 3600 * 1000
      if (typeof record.savedAt === 'number' && Date.now() - record.savedAt > ttlMs) {
        await rm(file, { force: true }).catch(() => {})
        return undefined
      }
      return record
    } catch {
      return undefined
    }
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

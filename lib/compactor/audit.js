import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile, rename, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { dshPath } from '@deepseek-ai/dsh-home-paths'

const MAX_AUDIT_FILE_BYTES = 2 * 1024 * 1024
const CHARS_PER_TOKEN = 4
const DEFAULT_DAILY_WINDOW = 14

function shortHash(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex').slice(0, 12)
}

export function estimateTextTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0
  return Math.ceil(text.length / CHARS_PER_TOKEN)
}

function localDateKey(dateInput) {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput)
  if (Number.isNaN(date.getTime())) return null
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function recentDateKeys(days, now = new Date()) {
  const out = []
  const anchor = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const cursor = new Date(anchor)
    cursor.setDate(anchor.getDate() - offset)
    out.push(localDateKey(cursor))
  }
  return out
}

export class CompactorAuditLog {
  constructor(options = {}) {
    this.filePath = options.filePath ?? dshPath('state', 'dsh-toolbox-ui', 'compactor-audit.jsonl')
    this.persist = options.persist !== false
    this.summary = {
      totalCalls: 0,
      replaced: 0,
      shadowMatches: 0,
      bypassed: 0,
      recalled: 0,
      rawBytes: 0,
      afterBytes: 0,
      savedBytes: 0,
      rawTokens: 0,
      afterTokens: 0,
      savedTokens: 0,
      shadowSavedTokens: 0,
      byFilter: {},
      byReason: {},
    }
    this.byDate = {}
    this._hydrated = this.persist ? this._hydrateFromDisk().catch(() => {}) : Promise.resolve()
    this.queue = this._hydrated
  }

  async _hydrateFromDisk() {
    for (const candidate of [`${this.filePath}.1`, this.filePath]) {
      let raw = ''
      try {
        raw = await readFile(candidate, 'utf8')
      } catch {
        continue
      }
      for (const line of raw.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const parsed = JSON.parse(trimmed)
          if (parsed && typeof parsed === 'object') {
            this._applyEntry(parsed)
          }
        } catch {}
      }
    }
  }

  _applyEntry(entry) {
    const rawBytes = Number(entry.rawBytes ?? 0)
    const afterBytes = Number(entry.afterBytes ?? rawBytes)
    const savedBytes = Math.max(0, Number(entry.savedBytes ?? (rawBytes - afterBytes)))
    const rawTokens = typeof entry.rawTokens === 'number'
      ? entry.rawTokens
      : Math.ceil(rawBytes / CHARS_PER_TOKEN)
    const afterTokens = typeof entry.afterTokens === 'number'
      ? entry.afterTokens
      : Math.ceil(afterBytes / CHARS_PER_TOKEN)
    const savedTokens = typeof entry.savedTokens === 'number'
      ? Math.max(0, entry.savedTokens)
      : Math.max(0, rawTokens - afterTokens)

    if (entry.recalled === true) {
      this.summary.recalled += 1
      return
    }

    this.summary.totalCalls += 1
    if (entry.decision === 'replace') {
      this.summary.replaced += 1
      this.summary.rawBytes += rawBytes
      this.summary.afterBytes += afterBytes
      this.summary.savedBytes += savedBytes
      this.summary.rawTokens += rawTokens
      this.summary.afterTokens += afterTokens
      this.summary.savedTokens += savedTokens
    } else if (entry.decision === 'shadow-replace') {
      this.summary.shadowMatches += 1
      this.summary.shadowSavedTokens += savedTokens
    } else {
      this.summary.bypassed += 1
    }

    if (entry.filter) {
      const bucket = this.summary.byFilter[entry.filter] ?? {
        calls: 0,
        replaced: 0,
        shadowMatches: 0,
        savedBytes: 0,
        savedTokens: 0,
      }
      bucket.calls += 1
      if (entry.decision === 'replace') {
        bucket.replaced += 1
        bucket.savedBytes += savedBytes
        bucket.savedTokens += savedTokens
      } else if (entry.decision === 'shadow-replace') {
        bucket.shadowMatches += 1
      }
      this.summary.byFilter[entry.filter] = bucket
    }

    if (entry.reason) {
      this.summary.byReason[entry.reason] = (this.summary.byReason[entry.reason] ?? 0) + 1
    }

    const dateKey = localDateKey(entry.ts ?? Date.now())
    if (dateKey) {
      const dayBucket = this.byDate[dateKey] ?? {
        date: dateKey,
        calls: 0,
        replaced: 0,
        shadowMatches: 0,
        savedBytes: 0,
        savedTokens: 0,
        shadowSavedTokens: 0,
      }
      dayBucket.calls += 1
      if (entry.decision === 'replace') {
        dayBucket.replaced += 1
        dayBucket.savedBytes += savedBytes
        dayBucket.savedTokens += savedTokens
      } else if (entry.decision === 'shadow-replace') {
        dayBucket.shadowMatches += 1
        dayBucket.shadowSavedTokens += savedTokens
      }
      this.byDate[dateKey] = dayBucket
    }
  }

  record(event) {
    const rawBytes = Number(event.rawBytes ?? 0)
    const afterBytes = Number(event.afterBytes ?? rawBytes)
    const savedBytes = Math.max(0, rawBytes - afterBytes)
    const rawTokens = typeof event.rawTokens === 'number'
      ? event.rawTokens
      : Math.ceil(rawBytes / CHARS_PER_TOKEN)
    const afterTokens = typeof event.afterTokens === 'number'
      ? event.afterTokens
      : Math.ceil(afterBytes / CHARS_PER_TOKEN)
    const savedTokens = Math.max(0, rawTokens - afterTokens)
    const entry = {
      ts: new Date().toISOString(),
      sessionHash: shortHash(event.sessionId),
      callHash: shortHash(event.callId),
      tool: event.tool ?? null,
      templateId: event.templateId ?? null,
      filter: event.filter ?? null,
      mode: event.mode ?? 'off',
      decision: event.decision ?? 'bypass',
      reason: event.reason ?? null,
      rawBytes,
      afterBytes,
      savedBytes,
      rawTokens,
      afterTokens,
      savedTokens,
      elapsedMs: Math.round((event.elapsedMs ?? 0) * 100) / 100,
      recalled: event.recalled === true,
    }

    this._applyEntry(entry)

    if (this.persist) {
      this.queue = this.queue.then(() => this.appendLine(entry)).catch(() => {})
    }
    return entry
  }

  async appendLine(entry) {
    await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 })
    try {
      const info = await stat(this.filePath)
      if (info.size >= MAX_AUDIT_FILE_BYTES) {
        await rename(this.filePath, `${this.filePath}.1`).catch(() => {})
      }
    } catch {}
    await appendFile(this.filePath, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 })
  }

  async flush() {
    await this._hydrated
    await this.queue
  }

  snapshot(days = DEFAULT_DAILY_WINDOW) {
    const keys = recentDateKeys(days)
    const daily = keys.map((date) => (
      this.byDate[date]
        ? { ...this.byDate[date] }
        : {
          date,
          calls: 0,
          replaced: 0,
          shadowMatches: 0,
          savedBytes: 0,
          savedTokens: 0,
          shadowSavedTokens: 0,
        }
    ))
    return {
      ...structuredClone(this.summary),
      daily,
    }
  }
}

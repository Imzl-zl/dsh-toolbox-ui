import { createHash } from 'node:crypto'
import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { dshPath } from '@deepseek-ai/dsh-home-paths'

const MAX_AUDIT_FILE_BYTES = 2 * 1024 * 1024

function shortHash(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex').slice(0, 12)
}

export class CompactorAuditLog {
  constructor(options = {}) {
    this.filePath = options.filePath ?? dshPath('state', 'dsh-toolbox-ui', 'compactor-audit.jsonl')
    this.persist = options.persist !== false
    this.queue = Promise.resolve()
    this.summary = {
      totalCalls: 0,
      replaced: 0,
      shadowMatches: 0,
      bypassed: 0,
      recalled: 0,
      rawBytes: 0,
      afterBytes: 0,
      savedBytes: 0,
      byFilter: {},
      byReason: {},
    }
  }

  record(event) {
    const rawBytes = Number(event.rawBytes ?? 0)
    const afterBytes = Number(event.afterBytes ?? rawBytes)
    const savedBytes = Math.max(0, rawBytes - afterBytes)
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
      elapsedMs: Math.round((event.elapsedMs ?? 0) * 100) / 100,
      recalled: event.recalled === true,
    }

    if (entry.recalled) {
      this.summary.recalled += 1
    } else {
      this.summary.totalCalls += 1
      if (entry.decision === 'replace') {
        this.summary.replaced += 1
        this.summary.rawBytes += rawBytes
        this.summary.afterBytes += afterBytes
        this.summary.savedBytes += savedBytes
      } else if (entry.decision === 'shadow-replace') {
        this.summary.shadowMatches += 1
      } else {
        this.summary.bypassed += 1
      }
      if (entry.filter) {
        const bucket = this.summary.byFilter[entry.filter] ?? {
          calls: 0,
          replaced: 0,
          shadowMatches: 0,
          savedBytes: 0,
        }
        bucket.calls += 1
        if (entry.decision === 'replace') {
          bucket.replaced += 1
          bucket.savedBytes += savedBytes
        } else if (entry.decision === 'shadow-replace') {
          bucket.shadowMatches += 1
        }
        this.summary.byFilter[entry.filter] = bucket
      }
      if (entry.reason) {
        this.summary.byReason[entry.reason] = (this.summary.byReason[entry.reason] ?? 0) + 1
      }
    }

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
    await this.queue
  }

  snapshot() {
    return structuredClone(this.summary)
  }
}

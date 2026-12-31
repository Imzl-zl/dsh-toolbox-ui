import { SUPPORTED_HOSTS } from '../scripts/host-presets.mjs'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createWasmCompactor } from '../lib/compactor/wasm-host.js'
import { isFileReadCommand, matchCommandTemplate } from '../lib/compactor/matcher.js'
import { CompactorSidecarStore, selectFromSidecar } from '../lib/compactor/sidecar.js'
import { CompactorAuditLog, estimateTextTokens } from '../lib/compactor/audit.js'
import { SessionCompactionEvaluator } from '../lib/compactor/evaluation.js'
import { planCompaction } from '../lib/compactor/plan-compaction.js'
import {
  CompactorConfigSchema,
  DEFAULT_COMPACTOR_CONFIG,
  setCompactorConfigInPatch,
  readCompactorConfigFromPatch,
} from '../lib/compactor/config.js'
import {
  FILTER_SPECS,
  SUPPORTED_FILTERS,
  filterSpecsForStatus,
  getFilterAdmission,
} from '../lib/compactor/registry.js'
import { ToolboxConfigSchema } from '../lib/toolbox-config.js'
import { TokenMeter } from '@deepseek-ai/dsh-token-meter'

function makePytestFailures(count = 12) {
  const lines = [
    `${'F'.repeat(count)}                                                             [100%]`,
    '================================== FAILURES ===================================',
  ]
  for (let index = 0; index < count; index += 1) {
    const id = String(index).padStart(2, '0')
    lines.push(
      `_______________________________ test_failure_${id} _______________________________`,
      '',
      `    def test_failure_${id}():`,
      `        expected = ${index}`,
      `        context_a = ${index * 2}`,
      `        context_b = ${index * 3}`,
      `>       assert expected == ${index + 1}, "failure-${id} unique assertion"`,
      `E       AssertionError: failure-${id} unique assertion`,
      `E       assert ${index} == ${index + 1}`,
      '',
      `tests\\test_failures.py:${index * 4 + 2}: AssertionError`,
    )
  }
  lines.push('=========================== short test summary info ===========================')
  for (let index = 0; index < count; index += 1) {
    const id = String(index).padStart(2, '0')
    lines.push(`FAILED tests/test_failures.py::test_failure_${id} - AssertionError: failure-${id} u...`)
  }
  lines.push(`${count} failed in 0.28s`, '')
  return lines.join('\r\n')
}

test('real core.wasm compacts 12 pytest failures while keeping every node ID and exact count', () => {
  const wasm = createWasmCompactor()
  try {
    const status = wasm.status()
    assert.equal(status.ready, true)
    assert.equal(status.degraded, false)
    assert.equal(status.protocol, 1)

    const raw = makePytestFailures(12)
    const result = wasm.transform({
      filter: 'pytest-v1',
      tool: 'pwsh',
      stdout: raw,
      stderr: '',
      exitCode: 1,
    })
    assert.equal(result.decision, 'replace')
    assert.ok(result.streams.stdout.length < raw.length)
    assert.match(result.streams.stdout, /pytest: 12 failed in 0\.28s/)
    assert.match(result.streams.stdout, /FAILURES \(12\/12\):/)
    for (let index = 0; index < 12; index += 1) {
      const id = String(index).padStart(2, '0')
      assert.ok(result.streams.stdout.includes(`tests/test_failures.py::test_failure_${id}`), `missing test_failure_${id}`)
      assert.ok(result.streams.stdout.includes(`failure-${id} unique assertion`), `missing assertion ${id}`)
    }
    assert.equal(result.facts.failed, 12)
    assert.equal(result.facts.nodeCount, 12)
  } finally {
    wasm.dispose()
  }
})

test('CompactorAuditLog persists daily token savings across restarts without double-counting', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-compactor-audit-daily-'))
  const filePath = join(dir, 'compactor-audit.jsonl')
  try {
    assert.equal(estimateTextTokens('abcd'), 1)
    assert.equal(estimateTextTokens('abcde'), 2)

    const audit1 = new CompactorAuditLog({ filePath })
    audit1.record({
      sessionId: 's1',
      callId: 'c1',
      tool: 'pwsh',
      templateId: 'pytest:direct',
      filter: 'pytest-v1',
      mode: 'active',
      decision: 'replace',
      rawBytes: 4000,
      afterBytes: 1000,
      rawTokens: 1000,
      afterTokens: 250,
    })
    audit1.record({
      sessionId: 's1',
      callId: 'c2',
      tool: 'mcp__github__list_prs',
      templateId: 'mcp:json-toon',
      filter: 'json-toon-v1',
      mode: 'shadow',
      decision: 'shadow-replace',
      reason: 'shadow-mode',
      rawBytes: 2000,
      afterBytes: 1000,
      rawTokens: 500,
      afterTokens: 250,
    })
    await audit1.flush()
    const snap1 = audit1.snapshot(14)
    assert.equal(snap1.savedTokens, 750)
    assert.equal(snap1.shadowSavedTokens, 250)
    assert.equal(snap1.daily.length, 14)
    assert.equal(snap1.daily.at(-1).savedTokens, 750)
    assert.equal(snap1.daily.at(-1).shadowSavedTokens, 250)

    // Simulate restart: new CompactorAuditLog hydrates from disk, then records one more call
    const audit2 = new CompactorAuditLog({ filePath })
    audit2.record({
      sessionId: 's2',
      callId: 'c3',
      tool: 'pwsh',
      templateId: 'git:diff',
      filter: 'git-diff-v1',
      mode: 'active',
      decision: 'replace',
      rawBytes: 1200,
      afterBytes: 400,
      rawTokens: 300,
      afterTokens: 100,
    })
    await audit2.flush()
    const snap2 = audit2.snapshot(14)
    assert.equal(snap2.replaced, 2)
    assert.equal(snap2.savedTokens, 950)
    assert.equal(snap2.shadowSavedTokens, 250)
    assert.equal(snap2.daily.at(-1).savedTokens, 950)
    audit2.record({ mode: 'active', decision: 'bypass', rawBytes: 4800, afterBytes: 4800, reason: 'protected-reader' })
    audit2.record({ mode: 'shadow', decision: 'bypass', rawBytes: 3000, afterBytes: 3000, reason: 'not-json' })
    audit2.record({
      mode: 'active', recalled: true, decision: 'recall', reason: 'selector:lines',
      rawBytes: 4000, afterBytes: 500, requestBytes: 37,
    })
    await audit2.flush()
    const restored = new CompactorAuditLog({ filePath })
    await restored.flush()
    const stats = restored.snapshot()
    assert.equal(stats.rawBytes, 10_000, 'active denominator includes protected output, excludes shadow and recalls')
    assert.equal(stats.afterBytes, 6200)
    assert.equal(stats.shadowRawBytes, 5000)
    assert.equal(stats.shadowSavedBytes, 1000)
    assert.equal(stats.recallBytes, 500)
    assert.equal(stats.recallRequestBytes, 37)
    assert.equal(stats.netSavedBytes, 3263)
    assert.equal(stats.byReason['shadow-mode'], undefined)
    assert.equal(stats.bypassBytesByReason['protected-reader'], 4800)
    assert.equal(stats.totalCalls, 5)
    assert.equal(stats.daily.at(-1).activeCalls, 3)
    assert.equal(stats.daily.at(-1).shadowCalls, 2)
    assert.equal(stats.daily.at(-1).rawBytes, 10_000)
    assert.equal(stats.daily.at(-1).afterBytes, 6200)
    assert.equal(stats.daily.at(-1).shadowRawBytes, 5000)
    assert.equal(stats.daily.at(-1).shadowAfterBytes, 4000)
    assert.equal(stats.daily.at(-1).shadowSavedBytes, 1000)
    assert.equal(stats.daily.at(-1).recallCalls, 1)
    assert.equal(stats.daily.at(-1).recallBytes, 500)
    assert.equal(stats.daily.at(-1).recallRequestBytes, 37)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('CompactorAuditLog separates schema, estimator, mode and call type across rotation and restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-compactor-audit-mixed-'))
  const filePath = join(dir, 'compactor-audit.jsonl')
  const now = new Date().toISOString()
  try {
    await writeFile(`${filePath}.1`, [
      JSON.stringify({
        ts: now, mode: 'active', decision: 'replace', rawBytes: 1000, afterBytes: 400, savedBytes: 600,
      }),
      JSON.stringify({
        schemaVersion: 2,
        estimator: 'utf16-4-v1',
        ts: now,
        mode: 'active',
        decision: 'replace',
        rawBytes: 2000,
        afterBytes: 1000,
        savedBytes: 1000,
        rawTokens: 500,
        afterTokens: 250,
        savedTokens: 250,
      }),
    ].join('\n') + '\n')
    const audit = new CompactorAuditLog({ filePath })
    await audit.flush()

    audit.record({
      mode: 'active',
      decision: 'replace',
      tool: 'pwsh',
      toolFamily: 'shell',
      templateId: 'pytest:direct',
      shape: 'pytest:direct',
      candidateFilter: 'pytest-v1',
      filter: 'pytest-v1',
      adoptedFilter: 'pytest-v1',
      ruleVersion: 'pytest-v1',
      configVersion: 'cfg-current',
      rawBytes: 4000,
      afterBytes: 1000,
      rawTokens: 1000,
      afterTokens: 250,
      elapsedMs: 1.5,
      attempted: ['pytest-v1'],
      rejections: [{ filter: 'json-toon-v1', stage: 'shape', reason: 'not-json', diagnostics: [] }],
    })
    audit.record({
      mode: 'active',
      decision: 'bypass',
      filter: 'pytest-v1',
      shape: 'pytest:direct',
      ruleVersion: 'pytest-v1',
      configVersion: 'cfg-current',
      rawBytes: 300,
      afterBytes: 300,
      rawTokens: 75,
      afterTokens: 75,
      reason: 'protected-reader',
    })
    audit.record({
      mode: 'active',
      decision: 'recall',
      recalled: true,
      recallOutcome: 'hit',
      reason: 'selector:lines',
      rawBytes: 4000,
      afterBytes: 3500,
      rawTokens: 1000,
      afterTokens: 875,
      requestBytes: 37,
    })
    await audit.flush()
    const written = audit.snapshot()
    assert.equal(written.auditWrites.succeeded, 5, 'two hydrated records plus three new writes are all persisted')
    assert.equal(written.auditWrites.failed, 0)

    const restored = new CompactorAuditLog({ filePath })
    await restored.flush()
    const stats = restored.snapshot()
    assert.equal(stats.schemaVersion, 3)
    assert.equal(stats.rawBytes, 4300, 'current totals include only current-schema active calls')
    assert.equal(stats.savedBytes, 3000)
    assert.equal(stats.recallBytes, 3500)
    assert.equal(stats.recallRequestBytes, 37)
    assert.equal(stats.netSavedBytes, -537)
    assert.equal(stats.bySchemaVersion.v1.records, 1)
    assert.equal(stats.bySchemaVersion.v2.records, 1)
    assert.equal(stats.bySchemaVersion.v3.records, 3)
    assert.equal(stats.legacy.records, 2)
    assert.equal(stats.legacy.byVersion.v1.rawBytes, 1000)
    assert.equal(stats.legacy.byVersion.v1.rawTokens, null)
    assert.equal(stats.legacy.byVersion.v1.unknownFields.rawTokens, 1)
    assert.equal(stats.legacy.byVersion.v2.rawTokens, 500)
    assert.equal(stats.byEstimator['utf16-4-v1'].calls, 3)
    assert.equal(stats.byMode.active.calls, 2)
    assert.equal(stats.byCallType.replace.calls, 1)
    assert.equal(stats.byCallType.bypass.calls, 1)
    assert.equal(stats.byCallType.recall.calls, 1)
    assert.equal(stats.recallOutcomes.hit, 1)
    assert.equal(stats.byShape['pytest:direct'].calls, 2)
    assert.equal(stats.auditWrites.succeeded, 5, 'hydrated records count as successfully persisted records')

    const persisted = (await readFile(filePath, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    const replace = persisted.find(entry => entry.decision === 'replace' && entry.schemaVersion === 3)
    assert.equal(replace.configVersion, 'cfg-current')
    assert.equal(replace.ruleVersion, 'pytest-v1')
    assert.equal(replace.adoptedFilter, 'pytest-v1')
    assert.equal(replace.shape, 'pytest:direct')
    assert.deepEqual(replace.attempted, ['pytest-v1'])
    assert.equal(replace.rejections[0].reason, 'not-json')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('missing recall request cost marks only request and net unknown while known recall bytes remain', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-compactor-audit-incomplete-'))
  const filePath = join(dir, 'compactor-audit.jsonl')
  try {
    const audit = new CompactorAuditLog({ filePath })
    audit.record({
      mode: 'active',
      decision: 'replace',
      rawBytes: 1000,
      afterBytes: 400,
      rawTokens: 250,
      afterTokens: 100,
    })
    audit.record({
      mode: 'active',
      decision: 'recall',
      recalled: true,
      recallOutcome: 'hit',
      reason: 'selector:lines',
      rawBytes: 1000,
      afterBytes: 500,
      rawTokens: 250,
      afterTokens: 125,
    })
    await audit.flush()

    const restored = new CompactorAuditLog({ filePath })
    await restored.flush()
    const stats = restored.snapshot()
    assert.equal(stats.rawBytes, 1000)
    assert.equal(stats.savedBytes, 600)
    assert.equal(stats.recallBytes, 500)
    assert.equal(stats.recallRequestBytes, null)
    assert.equal(stats.netSavedBytes, null, 'missing recall request cost must not be treated as zero')
    assert.equal(stats.savedTokens, 150)
    assert.equal(stats.recalled, 1)
    assert.equal(stats.byCallType.recall.calls, 1)
    assert.equal(stats.recallOutcomes.hit, 1)
    assert.equal(stats.metrics.activeBytes, true)
    assert.equal(stats.metrics.recallBytes, true)
    assert.equal(stats.metrics.recallRequestBytes, false)
    assert.equal(stats.metrics.netSavedBytes, false)
    assert.equal(stats.incompleteRecords, 1)
    assert.equal(stats.incompleteByField.requestBytes, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('mixed estimator audit keeps byte costs and sign while separating tokens across rotation and restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-compactor-audit-estimators-'))
  const filePath = join(dir, 'compactor-audit.jsonl')
  try {
    const now = new Date().toISOString()
    await writeFile(`${filePath}.1`, JSON.stringify({
      schemaVersion: 3,
      estimator: 'utf16-4-v1',
      ts: now,
      mode: 'active',
      decision: 'replace',
      rawBytes: 200,
      afterBytes: 140,
      savedBytes: 60,
      rawTokens: 10,
      afterTokens: 5,
      savedTokens: 5,
    }) + '\n')
    const audit = new CompactorAuditLog({ filePath })
    await audit.flush()
    audit.record({
      mode: 'active',
      decision: 'replace',
      estimator: 'bytes-4-v1',
      rawBytes: 300,
      afterBytes: 240,
      savedBytes: 60,
      rawTokens: 40,
      afterTokens: 25,
      savedTokens: 15,
    })
    audit.record({
      mode: 'active',
      decision: 'recall',
      recalled: true,
      recallOutcome: 'hit',
      estimator: 'utf16-4-v1',
      rawBytes: 1000,
      afterBytes: 60,
      requestBytes: 24,
    })
    await audit.flush()

    const restored = new CompactorAuditLog({ filePath })
    await restored.flush()
    const stats = restored.snapshot()
    assert.equal(stats.savedBytes, 120)
    assert.equal(stats.recallBytes, 60)
    assert.equal(stats.recallRequestBytes, 24)
    assert.equal(stats.netSavedBytes, 36)
    assert.equal(stats.savedTokens, null, 'mixed estimators must not expose one combined token total')
    assert.equal(stats.rawTokens, null)
    assert.equal(stats.afterTokens, null)
    assert.equal(stats.metrics.activeBytes, true)
    assert.equal(stats.metrics.activeTokens, false)
    assert.equal(stats.metrics.recallBytes, true)
    assert.equal(stats.metrics.recallRequestBytes, true)
    assert.equal(stats.metrics.recallTokens, false)
    assert.equal(stats.metrics.netSavedBytes, true)
    assert.deepEqual(stats.metrics.activeEstimators, ['bytes-4-v1', 'utf16-4-v1'])
    assert.equal(stats.byEstimator['utf16-4-v1'].savedTokens, 5)
    assert.equal(stats.byEstimator['utf16-4-v1'].rawTokens, null)
    assert.equal(stats.byEstimator['utf16-4-v1'].recallBytes, 60)
    assert.equal(stats.byEstimator['bytes-4-v1'].savedTokens, 15)
    assert.equal(stats.byCallType.replace.savedTokens, null)
    assert.equal(stats.recalled, 1)
    assert.equal(stats.byCallType.recall.calls, 1)
    assert.equal(stats.incompleteRecords, 1)
    assert.equal(stats.incompleteByField.rawTokens, 1)
    assert.equal(stats.incompleteByField.afterTokens, 1)
    assert.equal(stats.incompleteByField.savedTokens, 1)
    assert.equal(stats.incompleteByField.requestBytes, undefined)
    const today = stats.daily.at(-1)
    assert.equal(today.savedBytes, 120)
    assert.equal(today.recallBytes, 60)
    assert.equal(today.recallRequestBytes, 24)
    assert.equal(today.netSavedBytes, 36)
    assert.equal(today.savedTokens, null)
    assert.equal(today.byEstimator['utf16-4-v1'].savedTokens, 5)
    assert.equal(today.byEstimator['bytes-4-v1'].savedTokens, 15)
    assert.equal(today.metrics.activeTokens, false)
    assert.equal(today.metrics.recallTokens, false)
    assert.equal(today.metrics.recallRequestBytes, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('missing fields mark only the affected mode, date, and metric unknown', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-compactor-audit-scopes-'))
  const filePath = join(dir, 'compactor-audit.jsonl')
  const localKey = (date) => {
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  }
  try {
    const today = new Date()
    const yesterday = new Date(today)
    yesterday.setDate(today.getDate() - 1)
    const events = [
      {
        schemaVersion: 3, estimator: 'utf16-4-v1', ts: yesterday.toISOString(),
        mode: 'active', decision: 'replace',
        rawBytes: 100, afterBytes: 80, savedBytes: 20,
        rawTokens: 8, afterTokens: 4, savedTokens: 4,
      },
      {
        schemaVersion: 3, estimator: 'utf16-4-v1', ts: yesterday.toISOString(),
        mode: 'shadow', decision: 'shadow-replace', reason: 'shadow-mode',
        rawBytes: 50, afterBytes: 30, savedBytes: 20,
      },
      {
        schemaVersion: 3, estimator: 'utf16-4-v1', ts: today.toISOString(),
        mode: 'active', decision: 'replace',
        afterBytes: 30, savedBytes: 10,
        rawTokens: 10, afterTokens: 5, savedTokens: 5,
      },
    ]
    await writeFile(filePath, events.map(entry => JSON.stringify(entry)).join('\n') + '\n')
    const audit = new CompactorAuditLog({ filePath })
    await audit.flush()
    const stats = audit.snapshot()
    assert.equal(stats.savedBytes, null, 'one active record without rawBytes makes active bytes unknown')
    assert.equal(stats.shadowRawBytes, 50)
    assert.equal(stats.shadowAfterBytes, 30)
    assert.equal(stats.shadowSavedBytes, 20)
    assert.equal(stats.savedTokens, 9, 'complete token fields across the same estimator stay comparable')
    assert.equal(stats.shadowSavedTokens, null)
    assert.equal(stats.metrics.activeBytes, false)
    assert.equal(stats.metrics.activeTokens, true)
    assert.equal(stats.metrics.shadowBytes, true)
    assert.equal(stats.metrics.shadowTokens, false)
    assert.equal(stats.incompleteByMode.active, 1)
    assert.equal(stats.incompleteByMode.shadow, 1)
    assert.equal(stats.incompleteByField.rawBytes, 1)
    assert.equal(stats.incompleteByField.rawTokens, 1)

    const yesterdayDay = stats.daily.find(day => day.date === localKey(yesterday))
    const todayDay = stats.daily.find(day => day.date === localKey(today))
    assert.ok(yesterdayDay && todayDay)
    assert.equal(yesterdayDay.savedBytes, 20)
    assert.equal(yesterdayDay.savedTokens, 4)
    assert.equal(yesterdayDay.shadowSavedBytes, 20)
    assert.equal(yesterdayDay.shadowSavedTokens, null)
    assert.equal(yesterdayDay.metrics.activeBytes, true)
    assert.equal(yesterdayDay.metrics.activeTokens, true)
    assert.equal(yesterdayDay.metrics.shadowBytes, true)
    assert.equal(yesterdayDay.metrics.shadowTokens, false)
    assert.equal(yesterdayDay.incompleteRecords, 1)
    assert.equal(yesterdayDay.incompleteByField.rawTokens, 1)
    assert.equal(todayDay.savedBytes, null)
    assert.equal(todayDay.savedTokens, 5)
    assert.equal(todayDay.metrics.activeBytes, false)
    assert.equal(todayDay.metrics.activeTokens, true)
    assert.equal(todayDay.incompleteRecords, 1)
    assert.equal(todayDay.incompleteByField.rawBytes, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('net tool bytes keep negative values when recall costs exceed active savings', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-compactor-audit-negative-'))
  const filePath = join(dir, 'compactor-audit.jsonl')
  try {
    const audit = new CompactorAuditLog({ filePath })
    audit.record({
      mode: 'active',
      decision: 'replace',
      rawBytes: 100,
      afterBytes: 50,
      savedBytes: 50,
      rawTokens: 20,
      afterTokens: 10,
      savedTokens: 10,
    })
    audit.record({
      mode: 'active',
      decision: 'recall',
      recalled: true,
      recallOutcome: 'hit',
      rawBytes: 1000,
      afterBytes: 100,
      requestBytes: 20,
      rawTokens: 250,
      afterTokens: 25,
      savedTokens: 225,
    })
    await audit.flush()
    const stats = audit.snapshot()
    assert.equal(stats.savedBytes, 50)
    assert.equal(stats.recallBytes, 100)
    assert.equal(stats.recallRequestBytes, 20)
    assert.equal(stats.netSavedBytes, -70)
    assert.equal(stats.daily.at(-1).netSavedBytes, -70)
    assert.equal(stats.metrics.netSavedBytes, true)
    assert.equal(stats.metrics.recallTokens, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('an empty audit has no samples instead of fabricated zero savings', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-compactor-audit-empty-'))
  const filePath = join(dir, 'compactor-audit.jsonl')
  try {
    const audit = new CompactorAuditLog({ filePath })
    await audit.flush()
    const stats = audit.snapshot()
    assert.equal(stats.coverage.currentRecords, 0)
    assert.equal(stats.totalCalls, null)
    assert.equal(stats.rawBytes, null)
    assert.equal(stats.savedBytes, null)
    assert.equal(stats.netSavedBytes, null)
    assert.deepEqual(stats.recallOutcomes, {})
    assert.equal(stats.auditWrites.succeeded, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('session evaluation expires in memory and cannot keep running after its TTL', () => {
  const wasm = createWasmCompactor()
  try {
    let now = 1_000_000
    const evaluator = new SessionCompactionEvaluator({ wasm, now: () => now })
    const started = evaluator.start({ candidateFilters: ['pytest-v1'], ttlMinutes: 1, sessionId: 'session-a' })
    assert.equal(started.state, 'armed')
    assert.equal(started.expiresAt, new Date(now + 60_000).toISOString())
    assert.equal(evaluator.shouldRun('session-a'), true)
    assert.equal(evaluator.shouldRun('session-b'), false)

    now += 60_001
    assert.equal(evaluator.shouldRun('session-a'), false)
    const expired = evaluator.status()
    assert.equal(expired.state, 'expired')
    assert.equal(expired.evaluatedCalls, 0)
    assert.equal(expired.sessionBound, false)
  } finally {
    wasm.dispose()
  }
})

test('session evaluation freezes rules and recall at start and releases its own wasm on stop or expiry', () => {
  let now = 1_000_000
  const instances = []
  const evaluator = new SessionCompactionEvaluator({
    createWasm: () => {
      const base = createWasmCompactor()
      const wrapped = {
        ...base,
        disposed: false,
        dispose() {
          this.disposed = true
          base.dispose()
        },
      }
      instances.push(wrapped)
      return wrapped
    },
    now: () => now,
  })
  const raw = makePytestFailures(12)
  const input = {
    config: { mode: 'off', filters: ['pytest-v1'], recall: { enabled: false } },
    tool: 'pwsh',
    command: 'python -m pytest -q',
    source: { tool: 'pwsh', stdout: raw, stderr: '', exitCode: 1 },
    original: raw,
    render: (stdout, _stderr, hint) => `${stdout}${hint ? `\n${hint}` : ''}`,
    context: { sessionId: 'session-a', callId: 'call-frozen', tool: 'pwsh' },
    sidecarCapacity: { known: true, availableBytes: DEFAULT_COMPACTOR_CONFIG.recall.maxTotalBytes },
  }
  evaluator.start({
    candidateFilters: ['pytest-v1'],
    baselineFilters: [],
    recall: DEFAULT_COMPACTOR_CONFIG.recall,
    sessionId: 'session-a',
    ttlMinutes: 1,
  })
  assert.equal(instances.length, 1)
  const result = evaluator.evaluate(input)
  assert.equal(result.evaluated, true)
  assert.ok(result.deltaBytes > 0, 'rules and recall must come from start, not the later call config')
  assert.equal(instances.length, 1)
  const status = evaluator.status()
  assert.equal(status.evaluatedCalls, 1)
  assert.equal(status.observedCalls, 1)
  assert.ok(status.candidateElapsedMs > 0)
  assert.equal(status.baselineElapsedMs, 0)
  assert.equal(status.candidateFactsChecked, 1)
  assert.equal(status.candidateFactsFailed, 0)
  assert.equal(status.baselineFactsChecked, 0)

  evaluator.stop('session-a')
  assert.equal(instances[0].disposed, true)
  evaluator.start({
    candidateFilters: ['pytest-v1'],
    baselineFilters: [],
    recall: DEFAULT_COMPACTOR_CONFIG.recall,
    sessionId: 'session-a',
    ttlMinutes: 1,
  })
  assert.equal(instances.length, 2)
  now += 60_001
  assert.equal(evaluator.shouldRun('session-a'), false)
  assert.equal(instances[1].disposed, true)
  assert.equal(evaluator.status().state, 'expired')
})

test('session evaluation charges an unmatched side at full size and rejects an identical candidate set', () => {
  const wasm = createWasmCompactor()
  try {
    const evaluator = new SessionCompactionEvaluator({ wasm })
    assert.throws(() => evaluator.start({
      candidateFilters: ['pytest-v1', 'git-log-v1'],
      baselineFilters: ['git-log-v1', 'pytest-v1'],
      sessionId: 'session-a',
      ttlMinutes: 1,
    }), /不能与当前配置相同/)

    evaluator.start({
      candidateFilters: ['terminal-clean-v1'],
      baselineFilters: ['pytest-v1'],
      recall: DEFAULT_COMPACTOR_CONFIG.recall,
      sessionId: 'session-a',
      ttlMinutes: 1,
    })
    const raw = makePytestFailures(12)
    const baselineOnly = evaluator.evaluate({
      config: { mode: 'off', filters: ['pytest-v1'], recall: { enabled: false } },
      tool: 'pwsh',
      command: 'python -m pytest -q',
      source: { tool: 'pwsh', stdout: raw, stderr: '', exitCode: 1 },
      original: raw,
      render: (stdout, _stderr, hint) => `${stdout}${hint ? `\n${hint}` : ''}`,
      context: { sessionId: 'session-a', callId: 'baseline-only', tool: 'pwsh' },
      sidecarCapacity: { known: true, availableBytes: DEFAULT_COMPACTOR_CONFIG.recall.maxTotalBytes },
    })
    assert.equal(baselineOnly.evaluated, true)
    assert.equal(baselineOnly.candidateBytes, Buffer.byteLength(raw))
    assert.ok(baselineOnly.baselineBytes < baselineOnly.candidateBytes)
    assert.ok(baselineOnly.deltaBytes < 0, 'baseline-only savings must remain a negative delta')
    const status = evaluator.status()
    assert.equal(status.observedCalls, 1)
    assert.equal(status.evaluatedCalls, 1)
    assert.equal(status.byBaseline['pytest-v1'], 1)
    assert.equal(status.byCandidate['filter-disabled:pytest-v1'], 1)

    evaluator.stop('session-a')
    evaluator.start({
      candidateFilters: ['git-log-v1'],
      baselineFilters: ['terminal-clean-v1'],
      sessionId: 'session-a',
      ttlMinutes: 1,
    })
    const neither = evaluator.evaluate({
      config: { mode: 'off', filters: [], recall: { enabled: false } },
      tool: 'pwsh',
      command: 'python -m pytest -q',
      source: { tool: 'pwsh', stdout: raw, stderr: '', exitCode: 1 },
      original: raw,
      render: stdout => stdout,
      context: { sessionId: 'session-a', callId: 'neither-matched', tool: 'pwsh' },
    })
    assert.equal(neither.evaluated, false)
    assert.match(neither.reason, /filter-disabled/)
    assert.equal(evaluator.status().observedCalls, 1)
    assert.equal(evaluator.status().unevaluatedCalls, 1)
  } finally {
    wasm.dispose()
  }
})

test('session evaluation rejects a cross-session restart without replacing the bound owner', () => {
  const wasm = createWasmCompactor()
  try {
    const evaluator = new SessionCompactionEvaluator({ wasm })
    evaluator.start({
      candidateFilters: ['pytest-v1'],
      baselineFilters: [],
      recall: DEFAULT_COMPACTOR_CONFIG.recall,
      sessionId: 'session-a',
      ttlMinutes: 1,
    })
    assert.throws(
      () => evaluator.start({
        candidateFilters: ['file-list-v1'],
        baselineFilters: [],
        recall: DEFAULT_COMPACTOR_CONFIG.recall,
        sessionId: 'session-b',
        ttlMinutes: 1,
      }),
      /另一个会话/,
    )
    assert.equal(evaluator.shouldRun('session-a'), true)
    assert.equal(evaluator.shouldRun('session-b'), false)
    assert.deepEqual(evaluator.status('session-a').candidateFilters, ['pytest-v1'])
  } finally {
    wasm.dispose()
  }
})

test('session evaluation clears its summary, candidates, expiry and binding on stop, expiry and dispose', () => {
  let now = 1_000_000
  const wasm = createWasmCompactor()
  try {
    const evaluator = new SessionCompactionEvaluator({ wasm, now: () => now })
    const raw = makePytestFailures(12)
    const input = {
      config: { mode: 'off', filters: ['pytest-v1'], recall: { enabled: false } },
      tool: 'pwsh',
      command: 'python -m pytest -q',
      source: { tool: 'pwsh', stdout: raw, stderr: '', exitCode: 1 },
      original: raw,
      render: (stdout, _stderr, hint) => `${stdout}${hint ? `\n${hint}` : ''}`,
      context: { sessionId: 'session-a', callId: 'call-cleanup', tool: 'pwsh' },
      sidecarCapacity: { known: true, availableBytes: DEFAULT_COMPACTOR_CONFIG.recall.maxTotalBytes },
    }
    const start = () => evaluator.start({
      candidateFilters: ['pytest-v1'],
      baselineFilters: [],
      recall: DEFAULT_COMPACTOR_CONFIG.recall,
      sessionId: 'session-a',
      ttlMinutes: 1,
    })
    const assertCleared = (status) => {
      assert.equal(status.evaluatedCalls, 0)
      assert.equal(status.unevaluatedCalls, 0)
      assert.equal(status.observedCalls, 0)
      assert.equal(status.deltaBytes, 0)
      assert.deepEqual(status.candidateFilters, [])
      assert.deepEqual(status.baselineFilters, [])
      assert.equal(status.expiresAt, null)
      assert.equal(status.sessionBound, false)
    }

    start()
    assert.equal(evaluator.evaluate(input).evaluated, true)
    assert.equal(evaluator.status().evaluatedCalls, 1)
    evaluator.stop('session-a')
    const stopped = evaluator.status()
    assert.equal(stopped.state, 'stopped')
    assertCleared(stopped)

    start()
    assert.equal(evaluator.evaluate(input).evaluated, true)
    now += 60_001
    assert.equal(evaluator.shouldRun('session-a'), false)
    const expired = evaluator.status()
    assert.equal(expired.state, 'expired')
    assertCleared(expired)

    start()
    assert.equal(evaluator.evaluate(input).evaluated, true)
    evaluator.dispose()
    const disposed = evaluator.status()
    assert.equal(disposed.state, 'stopped')
    assertCleared(disposed)
  } finally {
    wasm.dispose()
  }
})

test('session evaluation separates protection, host limits, execution failures, and fact-check results', () => {
  let mode = 'none'
  let transforms = 0
  const wasm = {
    transform() {
      transforms += 1
      if (mode === 'limit') {
        return {
          decision: 'keep',
          diagnostics: ['input-exceeds-host-limit:4096'],
          elapsedMs: 1,
        }
      }
      if (mode === 'failure') {
        return {
          decision: 'keep',
          diagnostics: ['wasm-degraded:injected'],
          elapsedMs: 2,
        }
      }
      return {
        decision: 'replace',
        streams: { stdout: 'short\n', stderr: '' },
        losses: [{ kind: 'items', count: 1, selectorHint: 'lines:1:120' }],
        facts: { lossless: false },
        diagnostics: [],
        elapsedMs: 1.5,
      }
    },
  }
  const evaluator = new SessionCompactionEvaluator({ wasm })
  evaluator.start({
    candidateFilters: ['pytest-v1', 'file-list-v1'],
    baselineFilters: [],
    recall: DEFAULT_COMPACTOR_CONFIG.recall,
    sessionId: 'session-a',
    ttlMinutes: 1,
  })
  const rawPytest = makePytestFailures(12)
  const rawFiles = 'src/a.js\nsrc/b.js\n'
  const inputFor = (command, original, callId) => ({
    config: { mode: 'off', filters: [], recall: { enabled: false } },
    tool: 'pwsh',
    command,
    source: { tool: 'pwsh', stdout: original, stderr: '', exitCode: command.includes('pytest') ? 1 : 0 },
    original,
    render: (stdout, _stderr, hint) => `${stdout}${hint ? `\n${hint}` : ''}`,
    context: { sessionId: 'session-a', callId, tool: 'pwsh' },
    sidecarCapacity: { known: true, availableBytes: DEFAULT_COMPACTOR_CONFIG.recall.maxTotalBytes },
  })

  const protectedCall = evaluator.evaluate(inputFor('cat data.json', rawPytest, 'call-protected'))
  assert.equal(protectedCall.evaluated, false)
  assert.equal(protectedCall.reason, 'protected-reader')
  assert.equal(transforms, 0)

  mode = 'limit'
  const limited = evaluator.evaluate(inputFor('python -m pytest -q', rawPytest, 'call-limit'))
  assert.equal(limited.evaluated, false)
  assert.equal(limited.reason, 'input-exceeds-host-limit')

  mode = 'failure'
  const failed = evaluator.evaluate(inputFor('python -m pytest -q', rawPytest, 'call-failure'))
  assert.equal(failed.evaluated, false)
  assert.equal(failed.reason, 'evaluation-error')

  mode = 'badfacts'
  const badFacts = evaluator.evaluate(inputFor('git ls-files src', rawFiles, 'call-facts'))
  assert.equal(badFacts.evaluated, true)
  assert.equal(badFacts.candidateReason, 'unexpected-lossy-output')

  const status = evaluator.status()
  assert.equal(transforms, 3)
  assert.equal(status.observedCalls, 4)
  assert.equal(status.evaluatedCalls, 1)
  assert.equal(status.unevaluatedCalls, 3)
  assert.deepEqual(status.unevaluatedByReason, {
    'protected-reader': 1,
    'input-exceeds-host-limit': 1,
    'evaluation-error': 1,
  })
  assert.equal(status.byCandidate['unexpected-lossy-output'], 1)
  assert.equal(status.candidateFactsChecked, 1)
  assert.equal(status.candidateFactsFailed, 1)
  assert.equal(status.baselineFactsChecked, 0)
  assert.equal(status.baselineFactsFailed, 0)
  assert.match(status.lastError, /wasm-degraded:injected/)
})

test('session evaluation enforces call and byte budgets without extra transforms', () => {
  const makeWasm = () => {
    const state = { transforms: 0 }
    return {
      state,
      transform() {
        state.transforms += 1
        return {
          decision: 'replace',
          streams: { stdout: 'summary\n', stderr: '' },
          losses: [{ kind: 'items', count: 1, selectorHint: 'lines:1:120' }],
          facts: { lossless: false },
          diagnostics: [],
          elapsedMs: 0.5,
        }
      },
    }
  }
  const makeEvaluator = () => {
    const wasm = makeWasm()
    const evaluator = new SessionCompactionEvaluator({ wasm })
    evaluator.start({
      candidateFilters: ['pytest-v1'],
      baselineFilters: [],
      recall: DEFAULT_COMPACTOR_CONFIG.recall,
      sessionId: 'session-a',
      ttlMinutes: 1,
    })
    return { evaluator, wasm }
  }
  const inputFor = (original, callId, command = 'python -m pytest -q') => ({
    config: { mode: 'off', filters: [], recall: { enabled: false } },
    tool: 'pwsh',
    command,
    source: { tool: 'pwsh', stdout: original, stderr: '', exitCode: 1 },
    original,
    render: (stdout, _stderr, hint) => `${stdout}${hint ? `\n${hint}` : ''}`,
    context: { sessionId: 'session-a', callId, tool: 'pwsh' },
    sidecarCapacity: { known: true, availableBytes: DEFAULT_COMPACTOR_CONFIG.recall.maxTotalBytes },
  })

  const calls = makeEvaluator()
  const raw = 'some failure detail line\n'.repeat(60)
  for (let index = 0; index < 50; index += 1) {
    const result = calls.evaluator.evaluate(inputFor(raw, `call-${index}`))
    assert.equal(result.evaluated, true)
  }
  assert.equal(calls.wasm.state.transforms, 50)
  const overCalls = calls.evaluator.evaluate(inputFor(raw, 'call-51'))
  assert.equal(overCalls.evaluated, false)
  assert.equal(overCalls.reason, 'budget-calls')
  assert.equal(calls.wasm.state.transforms, 50)
  const callStatus = calls.evaluator.status()
  assert.equal(callStatus.evaluatedCalls, 50)
  assert.equal(callStatus.observedCalls, 51)
  assert.equal(callStatus.unevaluatedCalls, 1)
  assert.equal(callStatus.unevaluatedByReason['budget-calls'], 1)

  const bytes = makeEvaluator()
  const huge = `${'x'.repeat(49)}\n`.repeat(20_000)
  assert.equal(Buffer.byteLength(huge), 1_000_000)
  for (let index = 0; index < 8; index += 1) {
    const result = bytes.evaluator.evaluate(inputFor(huge, `byte-${index}`))
    assert.equal(result.evaluated, true)
  }
  assert.equal(bytes.wasm.state.transforms, 8)
  const overBytes = bytes.evaluator.evaluate(inputFor(huge, 'byte-9'))
  assert.equal(overBytes.evaluated, false)
  assert.equal(overBytes.reason, 'budget-bytes')
  assert.equal(bytes.wasm.state.transforms, 8)
  const byteStatus = bytes.evaluator.status()
  assert.equal(byteStatus.evaluatedCalls, 8)
  assert.equal(byteStatus.observedCalls, 9)
  assert.equal(byteStatus.unevaluatedCalls, 1)
  assert.equal(byteStatus.unevaluatedByReason['budget-bytes'], 1)
  assert.equal(byteStatus.observedBytes, 9_000_000)
})

test('audit write failures stay visible instead of looking like successful zero writes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-compactor-audit-write-fail-'))
  const filePath = join(dir, 'audit-is-a-directory')
  try {
    await mkdir(filePath)
    const audit = new CompactorAuditLog({ filePath })
    audit.record({
      mode: 'active',
      decision: 'replace',
      rawBytes: 1000,
      afterBytes: 400,
      rawTokens: 250,
      afterTokens: 100,
    })
    await audit.flush()
    const stats = audit.snapshot()
    assert.equal(stats.totalCalls, 1)
    assert.equal(stats.auditWrites.succeeded, 0)
    assert.equal(stats.auditWrites.failed, 1)
    assert.equal(stats.auditWriteErrors, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('core.wasm fails closed (keep) on collection errors, count mismatches, unknown filters, and oversized inputs', () => {
  const wasm = createWasmCompactor({ maxInputBytes: 4096 })
  try {
    const collectionError = wasm.transform({
      filter: 'pytest-v1',
      tool: 'pwsh',
      stdout: '=================================== ERRORS ====================================\nERROR collecting tests/bad.py\n1 error in 0.05s\n',
      stderr: '',
      exitCode: 2,
    })
    assert.equal(collectionError.decision, 'keep')

    const mismatch = wasm.transform({
      filter: 'pytest-v1',
      tool: 'pwsh',
      stdout: '================================== FAILURES ===================================\n___ test_a ___\nE   AssertionError: boom\ntests/a.py:3: AssertionError\n4 failed in 0.10s\n',
      stderr: '',
      exitCode: 1,
    })
    assert.equal(mismatch.decision, 'keep')
    assert.match(mismatch.diagnostics[0], /failure-block-count-mismatch/)

    const unknown = wasm.transform({
      filter: 'no-such-filter',
      tool: 'pwsh',
      stdout: 'hello',
      stderr: '',
      exitCode: 0,
    })
    assert.equal(unknown.decision, 'keep')

    const oversize = wasm.transform({
      filter: 'pytest-v1',
      tool: 'pwsh',
      stdout: 'a'.repeat(5000),
      stderr: '',
      exitCode: 0,
    })
    assert.equal(oversize.decision, 'keep')
    assert.match(oversize.diagnostics[0], /input-exceeds-host-limit/)
  } finally {
    wasm.dispose()
  }
})

test('command matcher accepts safe pytest templates and bypasses pipes, chains, subexpressions, and non-run flags', () => {
  const enabled = ['pytest-v1']
  for (const command of [
    'pytest -q',
    'python -m pytest -q tests/test_failures.py',
    'python3 -m pytest "tests/my suite/test_one.py"',
    'uv run pytest -q',
    'C:\\Python313\\python.exe -m pytest -q',
  ]) {
    const match = matchCommandTemplate('pwsh', command, enabled)
    assert.equal(match.matched, true, `expected match for: ${command}`)
    assert.equal(match.filter, 'pytest-v1')
  }

  for (const command of [
    'pytest -q | Select-Object -First 10',
    'pytest -q && git status',
    'pytest -q > out.txt',
    'pytest $(echo -q)',
    'pytest --help',
    'pytest --collect-only',
    'Get-Content -Raw pytest.log',
    'cat pytest.log',
    'pytest "unclosed quote',
  ]) {
    const match = matchCommandTemplate('pwsh', command, enabled)
    assert.equal(match.matched, false, `must bypass: ${command}`)
  }

  assert.equal(matchCommandTemplate('read', 'pytest -q', enabled).matched, false)
  assert.equal(matchCommandTemplate('pwsh', 'pytest -q', []).reason, 'filter-disabled:pytest-v1')
})

test('planner records rejected candidates before the actual adopted filter', () => {
  const wasm = createWasmCompactor()
  try {
    const filters = ['json-toon-v1', 'terminal-clean-v1']
    const match = matchCommandTemplate('bash', 'echo hello', filters)
    assert.equal(match.matched, true)
    const original = '\u001b[31mhello\u001b[0m\nhello\nhello\n'
    const plan = planCompaction({
      wasm,
      config: {
        ...DEFAULT_COMPACTOR_CONFIG,
        mode: 'shadow',
        filters,
      },
      match,
      source: { tool: 'bash', stdout: original, stderr: '', exitCode: 0 },
      original,
      render: stdout => stdout,
      context: { sessionId: 'audit-shape-session', callId: 'audit-shape-call', tool: 'bash' },
      recallAvailable: false,
      sidecarCapacity: { known: true, availableBytes: DEFAULT_COMPACTOR_CONFIG.recall.maxTotalBytes },
    })
    assert.equal(plan.filter, 'terminal-clean-v1')
    assert.equal(plan.reason, undefined)
    assert.ok(plan.rejections.some(entry => entry.filter === 'json-toon-v1' && entry.reason === 'not-json'))
  } finally {
    wasm.dispose()
  }
})

test('planner keeps the original when a rendered recall hint does not resolve uniquely', () => {
  const raw = [
    'diff --git a/a.js b/a.js',
    '@@ -1,20 +1,20 @@',
    ...Array.from({ length: 20 }, (_, index) => `-old-${index}`),
    ...Array.from({ length: 20 }, (_, index) => `+new-${index}`),
    '',
  ].join('\n')
  const summary = [
    'git-diff: 1 files (+20/-20, 1 hunks)',
    '--- a.js [modified]: +20/-20, 1 hunks',
    '@@ -1,20 +1,20 @@',
    '... (1 lines omitted in hunk #1, +20/-20; recall: hunk:#1:99)',
    '',
  ].join('\n')
  const plan = planCompaction({
    wasm: {
      transform: () => ({
        decision: 'replace',
        streams: { stdout: summary, stderr: '' },
        losses: [{ kind: 'diff-context', count: 1, selectorHint: 'hunk:#1:1' }],
        facts: { lossless: false },
        diagnostics: [],
        elapsedMs: 0,
      }),
    },
    config: { ...DEFAULT_COMPACTOR_CONFIG, mode: 'active', filters: ['git-diff-v1'] },
    match: { filter: 'git-diff-v1', filters: ['git-diff-v1'], templateId: 'git:diff' },
    source: { tool: 'bash', stdout: raw, stderr: '', exitCode: 0 },
    original: raw,
    render: stdout => stdout,
    context: { sessionId: 'unresolved-hint-session', callId: 'call', tool: 'bash' },
    recallAvailable: true,
  })
  assert.equal(plan.reason, 'recall-selector-unresolved')
  assert.equal(plan.text, undefined)
  assert.ok(plan.rejections.some(entry =>
    entry.filter === 'git-diff-v1' && entry.stage === 'recovery' && entry.reason === 'recall-selector-unresolved'))
})

test('planner validates every displayed Git commit hash and keeps the original on ambiguity or missing selectors', () => {
  const color = (code, text) => `\x1b[${code}m${text}\x1b[m`
  const log = (hashes) => hashes.map((hash, index) => [
    color('33', `commit ${hash}`),
    color('31', `Author: Person ${index} <person${index}@example.com>`),
    color('36', 'Date:   Mon Dec 21 19:48:45 2026 +0800'),
    '',
    color('1', `    commit subject ${index}`),
    '',
    color('1', `    omitted body line ${index}-a`),
    color('1', `    omitted body line ${index}-b`),
    color('1', `    omitted body line ${index}-c`),
    '',
  ].join('\n')).join('')
  const wasm = createWasmCompactor()
  try {
    const match = matchCommandTemplate('pwsh', 'git log -n 2', ['git-log-v1'])
    const planFor = (raw, transform = wasm) => planCompaction({
      wasm: transform,
      config: { ...DEFAULT_COMPACTOR_CONFIG, mode: 'active', filters: ['git-log-v1'] },
      match,
      source: { tool: 'pwsh', stdout: raw, stderr: '', exitCode: 0 },
      original: raw,
      render: stdout => stdout,
      context: { sessionId: 'colored-log-session', callId: 'colored-log-call', tool: 'pwsh' },
      recallAvailable: true,
      sidecarCapacity: { known: true, availableBytes: DEFAULT_COMPACTOR_CONFIG.recall.maxTotalBytes },
    })

    const uniqueRaw = log([
      'abcdef1200000000000000000000000000000001',
      'bbcdef1200000000000000000000000000000002',
    ])
    const unique = planFor(uniqueRaw)
    assert.equal(unique.filter, 'git-log-v1')
    assert.ok(unique.facts.hashes.every(hash => selectFromSidecar(
      JSON.parse(unique.prepared.payload),
      `commit:${hash}`,
    ).ok), 'every displayed hash must resolve uniquely against the prepared original')

    const ambiguous = planFor(log([
      'abcdef1200000000000000000000000000000001',
      'abcdef1200000000000000000000000000000002',
    ]))
    assert.equal(ambiguous.reason, 'recall-selector-unresolved')
    assert.equal(ambiguous.text, undefined)

    const missingHashes = planFor(uniqueRaw, {
      transform: () => ({
        decision: 'replace',
        streams: { stdout: 'git-log: 2 commits\nabcdef12 a\nbbcdef12 b\n', stderr: '' },
        losses: [{ kind: 'commit-body', count: 2, selectorHint: 'commit:<hash>' }],
        facts: { commitCount: 2 },
        diagnostics: [],
        elapsedMs: 0,
      }),
    })
    assert.equal(missingHashes.reason, 'recall-selector-unresolved')
    assert.equal(missingHashes.text, undefined)
  } finally {
    wasm.dispose()
  }
})

test('planner validates 120 displayed commits with one original-stdout index instead of rescanning per hash', () => {
  const hashes = Array.from({ length: 120 }, (_, index) =>
    index.toString(16).padStart(8, '0').repeat(5))
  const raw = hashes.map((hash, index) => [
    `commit ${hash}`,
    `Author: Person ${index} <person${index}@example.test>`,
    'Date:   Mon Dec 21 19:48:45 2026 +0800',
    '',
    `    commit subject ${index}`,
    '',
    `    omitted body ${index}-${'x'.repeat(32)}`,
    '',
  ].join('\n')).join('')
  const wasm = createWasmCompactor()
  try {
    const match = matchCommandTemplate('pwsh', 'git log -n 120', ['git-log-v1'])
    const started = Date.now()
    const plan = planCompaction({
      wasm,
      config: { ...DEFAULT_COMPACTOR_CONFIG, mode: 'active', filters: ['git-log-v1'] },
      match,
      source: { tool: 'pwsh', stdout: raw, stderr: '', exitCode: 0 },
      original: raw,
      render: stdout => stdout,
      context: { sessionId: 'many-commits-session', callId: 'many-commits-call', tool: 'pwsh' },
      recallAvailable: true,
      sidecarCapacity: { known: true, availableBytes: DEFAULT_COMPACTOR_CONFIG.recall.maxTotalBytes },
    })
    assert.equal(plan.filter, 'git-log-v1')
    assert.equal(plan.reason, undefined)
    assert.equal(plan.facts.hashes.length, 120)
    assert.ok(Date.now() - started < 2_000, 'one index must keep a 120-commit plan well below two seconds')
  } finally {
    wasm.dispose()
  }
})

test('sidecar enforces session isolation, targeted selectors, and quota cleanup', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-compactor-sidecar-'))
  try {
    const store = new CompactorSidecarStore({
      directory: dir,
      getPolicy: () => ({ enabled: true, ttlHours: 72, maxTotalBytes: 32 * 1024 * 1024, maxEntryBytes: 256 * 1024 }),
    })
    const raw = makePytestFailures(12)
    const saved = await store.save({
      sessionId: 'session-alpha',
      callId: 'call-1',
      tool: 'pwsh',
      filter: 'pytest-v1',
      templateId: 'pytest:python-module',
      exitCode: 1,
      originalStdout: raw,
      originalStderr: '',
      originalContent: `${raw}\n[exit code: 1]`,
    })

    assert.equal(await store.load(saved.id, 'session-beta'), undefined, 'cross-session read must be rejected')
    const loaded = await store.load(saved.id, 'session-alpha')
    assert.ok(loaded)

    const byTest = selectFromSidecar(loaded, 'test:tests/test_failures.py::test_failure_11')
    assert.equal(byTest.ok, true)
    assert.match(byTest.text, /test_failure_11/)
    assert.match(byTest.text, /failure-11 unique assertion/)
    assert.equal(byTest.text.includes('test_failure_00'), false)

    const byGrep = selectFromSidecar(loaded, 'grep:failure-07 unique')
    assert.equal(byGrep.ok, true)
    assert.match(byGrep.text, /failure-07 unique assertion/)

    const byLines = selectFromSidecar(loaded, 'lines:1:5')
    assert.equal(byLines.ok, true)
    assert.match(byLines.text, /^\[lines 1\.\.5 of /)

    const cleared = await store.clear()
    assert.equal(cleared.removed, 1)
    assert.equal((await store.usage()).count, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('compactor config schema and patch roundtrip preserve comments and sibling keys', () => {
  assert.deepEqual(ToolboxConfigSchema.parse(undefined), {})
  assert.throws(() => CompactorConfigSchema.parse({ mode: 'bogus' }))
  assert.throws(() => CompactorConfigSchema.parse({ typoKey: true }))

  const initial = `# keep comment\n- id: mcp-manager-ui\n  config:\n    toolSearch:\n      maxResults: 12\n`
  const identity = { name: 'dsh-toolbox-ui', id: 'mcp-manager-ui' }
  const updated = setCompactorConfigInPatch(initial, { mode: 'shadow', filters: ['pytest-v1'] }, identity)
  assert.match(updated, /# keep comment/)
  assert.match(updated, /maxResults: 12/)
  assert.doesNotMatch(updated, /filters:/, 'new saves never persist a production rule subset')
  assert.deepEqual(readCompactorConfigFromPatch(updated, identity).mode, 'shadow')
  assert.deepEqual(readCompactorConfigFromPatch(updated, identity).filters, [...SUPPORTED_FILTERS])

  const reset = setCompactorConfigInPatch(updated, { mode: 'off' }, identity)
  assert.equal(reset.includes('compactor:'), false, 'returning to defaults removes sparse config.compactor')
  assert.match(reset, /maxResults: 12/)
})

test('lib/compactor stays decoupled from MCP, ToolSearch, and Skills modules', async () => {
  const compactorDir = fileURLToPath(new URL('../lib/compactor/', import.meta.url))
  const files = (await readdir(compactorDir)).filter((name) => name.endsWith('.js'))
  assert.ok(files.length >= 6)
  for (const file of files) {
    const source = await readFile(join(compactorDir, file), 'utf8')
    assert.doesNotMatch(
      source,
      /from\s+['"]\.\.\/(?:mcp-|tool-search-|tool-loading-|tool-catalog|skills-|skillhub|workspace-)/,
      `lib/compactor/${file} must not import MCP/ToolSearch/Skills business modules`,
    )
  }
})

test('cross-layer filter registry parity: WASM manifest === core.wasm.json === JS registry', async () => {
  const wasm = createWasmCompactor()
  try {
    const manifest = wasm.manifest()
    assert.equal(manifest.protocol, 1)
    const meta = JSON.parse(await readFile(new URL('../lib/compactor/core.wasm.json', import.meta.url), 'utf8'))
    assert.deepEqual(manifest.filters, meta.filters, 'WASM manifest() must match core.wasm.json')
    assert.deepEqual(
      manifest.filters,
      FILTER_SPECS.map((spec) => ({
        id: spec.id,
        category: spec.category,
        defaultSelector: spec.defaultSelector,
        selectors: [...spec.selectors],
      })),
      'JS registry FILTER_SPECS must match WASM manifest()',
    )
    assert.equal(SUPPORTED_FILTERS.length, 30)
    const parsed = CompactorConfigSchema.parse({ mode: 'active', filters: [...SUPPORTED_FILTERS] })
    assert.deepEqual(parsed.filters, [...SUPPORTED_FILTERS])
  } finally {
    wasm.dispose()
  }
})

test('navigation filter admission separates candidates, active use, and exact per-combination evidence', () => {
  const windows = getFilterAdmission('search-paths-v1', { platform: 'win32', hostVersion: '0.3.0-rc.4' })
  assert.equal(windows.candidate, true)
  assert.equal(windows.activeAllowed, true)
  assert.equal(windows.recommendation, 'recommended')
  assert.equal(windows.currentPlatform, 'win32')
  assert.equal(windows.currentHostVersion, '0.3.0-rc.4')
  assert.equal(windows.verifiedVersion, '0.3.0-rc.4')
  assert.ok(windows.platforms.includes('win32'))
  assert.ok(windows.operations.includes('rg -n'))
  assert.ok(windows.operations.includes('Select-String'))
  assert.ok(windows.availableOperations.includes('rg -n'))
  assert.ok(windows.availableTemplates.includes('rg:search'))

  const linux = getFilterAdmission('search-paths-v1', { platform: 'linux', hostVersion: '0.3.0-rc.4' })
  assert.equal(linux.candidate, true)
  assert.equal(linux.activeAllowed, false)
  assert.equal(linux.recommendation, 'unknown')
  assert.ok(linux.platforms.includes('win32'))
  assert.equal(linux.currentPlatform, 'linux')
  assert.ok(linux.operations.length > 0)
  assert.deepEqual(linux.availableOperations, [])

  for (const hostVersion of SUPPORTED_HOSTS) {
    for (const platform of ['win32', 'linux', 'darwin']) {
      for (const filter of ['search-paths-v1', 'file-list-v1']) {
        const admission = getFilterAdmission(filter, { platform, hostVersion })
        assert.equal(admission.recommendation, 'recommended', [hostVersion, platform, filter].join(' '))
        assert.equal(admission.availableTemplates.length, 3)
      }
    }
  }
  const unverifiedHost = getFilterAdmission('search-paths-v1', { platform: 'win32', hostVersion: '0.4.0-alpha.3' })
  assert.equal(unverifiedHost.candidate, true)
  assert.equal(unverifiedHost.activeAllowed, false)
  assert.equal(unverifiedHost.recommendation, 'unknown')
  assert.equal(unverifiedHost.currentHostVersion, '0.4.0-alpha.3')
  assert.equal(unverifiedHost.verifiedVersion, null)
  assert.ok(unverifiedHost.verifiedVersions.includes('0.3.0-rc.4'))
  assert.ok(unverifiedHost.verifiedVersions.includes('0.4.0-rc.1'))

  const unknownHost = getFilterAdmission('file-list-v1', { platform: 'win32', hostVersion: null })
  assert.equal(unknownHost.candidate, true)
  assert.equal(unknownHost.activeAllowed, false)
  assert.equal(unknownHost.recommendation, 'unknown')
  assert.equal(unknownHost.currentHostVersion, null)

  const admittedTemplate = getFilterAdmission('search-paths-v1', {
    platform: 'win32',
    hostVersion: '0.4.0-rc.1',
    tool: 'pwsh',
    templateId: 'rg:search',
  })
  const unadmittedTemplate = getFilterAdmission('search-paths-v1', {
    platform: 'win32',
    hostVersion: '0.4.0-rc.1',
    tool: 'pwsh',
    templateId: 'grep:search',
  })
  assert.equal(admittedTemplate.activeAllowed, true)
  assert.equal(admittedTemplate.recommendation, 'recommended')
  assert.equal(unadmittedTemplate.activeAllowed, false)
  assert.ok(unadmittedTemplate.missingOperations.includes('grep -nH'))
  assert.equal(getFilterAdmission('search-paths-v1', {
    platform: 'linux',
    hostVersion: '0.4.0-rc.1',
    tool: 'bash',
    templateId: 'pwsh:select-string',
  }).activeAllowed, false)
  assert.equal(getFilterAdmission('search-paths-v1', {
    platform: 'win32',
    hostVersion: '0.4.0-rc.1',
    tool: 'bash',
    templateId: 'rg:search',
  }).activeAllowed, false)

  const unverified = getFilterAdmission('pytest-v1', { platform: 'win32', hostVersion: '0.3.0-rc.4' })
  assert.equal(unverified.candidate, true)
  assert.equal(unverified.activeAllowed, true)
  assert.equal(unverified.recommendation, 'unknown')
  assert.deepEqual(unverified.operations, [])
  assert.deepEqual(unverified.platforms, [])
  assert.equal(unverified.verifiedVersion, null)
  assert.equal(unverified.currentHostVersion, '0.3.0-rc.4')

  const statusSpecs = filterSpecsForStatus({ platform: 'linux', hostVersion: '0.3.0-rc.4' })
  assert.equal(statusSpecs.length, FILTER_SPECS.length)
  assert.ok(statusSpecs.every((spec) => spec.admission && typeof spec.admission.recommendation === 'string'))
  assert.ok(statusSpecs.every((spec) => typeof spec.admission.candidate === 'boolean'))
  assert.ok(statusSpecs.every((spec) => typeof spec.admission.activeAllowed === 'boolean'))
})

test('planner blocks unadmitted active candidates before invoking the transform', () => {
  let transforms = 0
  const plan = planCompaction({
    wasm: {
      transform: () => {
        transforms += 1
        throw new Error('admission must reject before transform')
      },
    },
    config: { ...DEFAULT_COMPACTOR_CONFIG, mode: 'active', filters: ['file-list-v1'] },
    match: { filter: 'file-list-v1', filters: ['file-list-v1'], templateId: 'git:ls-files' },
    admissionContext: { platform: 'linux', hostVersion: '0.3.0-rc.4' },
    source: { tool: 'pwsh', stdout: 'src/a.js\nsrc/b.js\n', stderr: '', exitCode: 0 },
    original: 'src/a.js\nsrc/b.js\n',
    render: stdout => stdout,
    context: { sessionId: 'admission-session', callId: 'admission-call', tool: 'pwsh' },
    recallAvailable: true,
  })
  assert.equal(transforms, 0)
  assert.deepEqual(plan.attempted, [])
  assert.equal(plan.reason, 'filter-not-admitted')
  assert.equal(plan.text, undefined)
  assert.ok(plan.rejections.some(entry =>
    entry.filter === 'file-list-v1'
    && entry.stage === 'admission'
    && entry.reason === 'filter-not-admitted'))
})

test('navigation admission is per template and source tool while shadow still evaluates an unadmitted match', () => {
  const calls = []
  const wasm = {
    transform: (request) => {
      calls.push(request)
      return { decision: 'keep', diagnostics: ['stub-keep'], facts: { lossless: true }, losses: [] }
    },
  }
  const base = {
    wasm,
    config: { ...DEFAULT_COMPACTOR_CONFIG, mode: 'active', filters: ['search-paths-v1'] },
    source: { tool: 'pwsh', stdout: 'src/a.ts:1:needle\n', stderr: '', exitCode: 0 },
    original: 'src/a.ts:1:needle\n',
    render: stdout => stdout,
    context: { sessionId: 'admission-template', callId: 'call', tool: 'pwsh' },
    recallAvailable: false,
    admissionContext: { platform: 'win32', hostVersion: '0.4.0-rc.1' },
  }
  const admitted = planCompaction({
    ...base,
    match: {
      filter: 'search-paths-v1',
      filters: ['search-paths-v1'],
      templateId: 'rg:search',
    },
  })
  assert.deepEqual(admitted.attempted, ['search-paths-v1'])
  assert.equal(admitted.reason, 'stub-keep')
  assert.equal(calls.length, 1)

  const blocked = planCompaction({
    ...base,
    match: {
      filter: 'search-paths-v1',
      filters: ['search-paths-v1'],
      templateId: 'grep:search',
    },
  })
  assert.deepEqual(blocked.attempted, [])
  assert.equal(blocked.reason, 'filter-not-admitted')
  assert.equal(calls.length, 1)

  const shadow = planCompaction({
    ...base,
    config: { ...base.config, mode: 'shadow' },
    match: {
      filter: 'search-paths-v1',
      filters: ['search-paths-v1'],
      templateId: 'grep:search',
    },
  })
  assert.deepEqual(shadow.attempted, ['search-paths-v1'])
  assert.equal(calls.length, 2)
})

function decodeToonOracle(input) {
  function scanJsonString(s) {
    if (!s.startsWith('"')) throw new Error(`expected quote at ${s}`)
    let idx = 1
    while (idx < s.length) {
      const ch = s[idx]
      if (ch === '\\') { idx += 2; continue }
      if (ch === '"') return [JSON.parse(s.slice(0, idx + 1)), s.slice(idx + 1)]
      idx += 1
    }
    throw new Error('unterminated string')
  }
  function scanBalancedJson(s) {
    let depth = 0
    let inStr = false
    for (let idx = 0; idx < s.length; idx += 1) {
      const ch = s[idx]
      if (inStr) {
        if (ch === '\\') { idx += 1; continue }
        if (ch === '"') inStr = false
        continue
      }
      if (ch === '"') inStr = true
      else if (ch === '{' || ch === '[') depth += 1
      else if (ch === '}' || ch === ']') {
        depth -= 1
        if (depth === 0) return [JSON.parse(s.slice(0, idx + 1)), s.slice(idx + 1)]
      }
    }
    throw new Error('unterminated json')
  }
  function parseCell(raw) {
    if (raw === 'null') return null
    if (raw === 'true') return true
    if (raw === 'false') return false
    if (raw.startsWith('"')) {
      const [s, rest] = scanJsonString(raw)
      if (rest) throw new Error(`trailing cell text: ${rest}`)
      return s
    }
    if (raw.startsWith('{') || raw.startsWith('[')) return JSON.parse(raw)
    if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw)) return Number(raw)
    return raw
  }
  function parseCols(raw) {
    const cols = []
    let rest = raw
    while (rest.length > 0) {
      if (rest.startsWith('"')) {
        const [col, after] = scanJsonString(rest)
        cols.push(col)
        rest = after.startsWith(',') ? after.slice(1) : after
      } else {
        const comma = rest.indexOf(',')
        if (comma >= 0) {
          cols.push(rest.slice(0, comma))
          rest = rest.slice(comma + 1)
        } else {
          cols.push(rest)
          break
        }
      }
    }
    return cols
  }
  function parseTableHeader(spec) {
    const match = /^\[(\d+)\]\{([\s\S]*)\}:$/.exec(spec)
    if (!match) throw new Error(`invalid table header: ${spec}`)
    return [Number.parseInt(match[1], 10), parseCols(match[2])]
  }
  function parseRow(line, colCount) {
    const vals = []
    let rest = line
    while (true) {
      let val
      let after
      if (rest.startsWith('"')) {
        ;[val, after] = scanJsonString(rest)
      } else if (rest.startsWith('{') || rest.startsWith('[')) {
        ;[val, after] = scanBalancedJson(rest)
      } else {
        const comma = rest.indexOf(',')
        if (comma >= 0) {
          val = parseCell(rest.slice(0, comma))
          after = rest.slice(comma)
        } else {
          val = parseCell(rest)
          after = ''
        }
      }
      vals.push(val)
      if (!after) break
      if (!after.startsWith(',')) throw new Error(`expected comma at: ${after}`)
      rest = after.slice(1)
    }
    assert.equal(vals.length, colCount, `column count mismatch in row: ${line}`)
    return vals
  }
  const lines = input.trimEnd().split('\n')
  let cursor = 0
  function parseTableRows(depth, count, cols) {
    const prefix = '  '.repeat(depth)
    const arr = []
    for (let i = 0; i < count; i += 1) {
      const line = lines[cursor]
      if (!line.startsWith(prefix)) throw new Error(`bad indent at line ${cursor + 1}`)
      cursor += 1
      const cells = parseRow(line.slice(prefix.length), cols.length)
      const obj = {}
      for (let c = 0; c < cols.length; c += 1) obj[cols[c]] = cells[c]
      arr.push(obj)
    }
    return arr
  }
  function parseObject(depth) {
    const prefix = '  '.repeat(depth)
    const out = {}
    while (cursor < lines.length) {
      const line = lines[cursor]
      if (!line) { cursor += 1; continue }
      if (!line.startsWith(prefix)) break
      const body = line.slice(prefix.length)
      if (body.startsWith('  ')) throw new Error(`extra indent at line ${cursor + 1}`)
      cursor += 1
      let key
      let rest
      if (body.startsWith('"')) {
        ;[key, rest] = scanJsonString(body)
      } else {
        const end = body.search(/[:[]/)
        if (end < 0) throw new Error(`missing delimiter in: ${body}`)
        key = body.slice(0, end)
        rest = body.slice(end)
      }
      if (rest.startsWith('[')) {
        const [count, cols] = parseTableHeader(rest)
        out[key] = parseTableRows(depth + 1, count, cols)
      } else if (rest === ':') {
        out[key] = parseObject(depth + 1)
      } else if (rest.startsWith(': ')) {
        out[key] = parseCell(rest.slice(2))
      } else {
        throw new Error(`malformed line: ${body}`)
      }
    }
    return out
  }
  if (lines[0].startsWith('[')) {
    const [count, cols] = parseTableHeader(lines[0])
    cursor = 1
    return parseTableRows(1, count, cols)
  }
  return parseObject(0)
}

function makeRealFixtures() {
  const nodeLines = []
  for (let i = 0; i < 20; i += 1) nodeLines.push(`✔ passing case ${i} (0.04ms)`)
  nodeLines.push(
    '▶ suite alpha',
    '  ✖ fails with mismatch (0.48ms)',
    '  ﹣ skipped case (0.02ms) # wip',
    '✖ suite alpha (0.74ms)',
    '✖ top level failure (0.63ms)',
    'ℹ tests 24', 'ℹ suites 0', 'ℹ pass 20', 'ℹ fail 3', 'ℹ cancelled 0', 'ℹ skipped 1', 'ℹ todo 0', 'ℹ duration_ms 88.87',
    '',
    '✖ failing tests:',
    '',
    'test at sample.test.mjs:8:11',
    '✖ fails with mismatch (0.48ms)',
    '  AssertionError [ERR_ASSERTION]: math broke',
    '  2 !== 3',
    '      at TestContext.<anonymous> (file:///tmp/sample.test.mjs:8:54)',
    '      at Test.runInAsyncScope (node:internal/test_runner/test:897:14)',
    '      at Test.run (node:internal/test_runner/test:1447:25)',
    '',
    'test at sample.test.mjs:11:1',
    '✖ top level failure (0.63ms)',
    '  AssertionError [ERR_ASSERTION]: deep mismatch',
    '      at TestContext.<anonymous> (file:///tmp/sample.test.mjs:11:42)',
    '      at Test.run (node:internal/test_runner/test:1512:12)',
  )

  const vitestOut = ['\x1b[32m RUN \x1b[0m v4.1.8']
  for (let i = 0; i < 12; i += 1) vitestOut.push(` \x1b[32m✓\x1b[0m test/mod_${i}.test.ts (5 tests) 14ms`)
  vitestOut.push(
    ' \x1b[31m❯\x1b[0m test/math.test.ts (17 tests | 2 failed) 22ms',
    ' Test Files  1 failed | 12 passed (13)',
    '      Tests  2 failed | 75 passed (77)',
    '   Duration  1.42s',
  )
  const vitestErr = [
    '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯',
    ' FAIL  test/math.test.ts > math > fails equality',
    'AssertionError: expected 2 to be 3',
    '- Expected', '+ Received', '- 3', '+ 2',
    ' ❯ test/math.test.ts:9:19',
    '     7| it("fails equality", () => {',
    '     8|   expect(1 + 1).toBe(3)',
    '     9| })',
    '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯',
    ' FAIL  test/math.test.ts > math > fails object',
    'AssertionError: expected { a: 1 } to deeply equal { a: 2 }',
    ' ❯ test/math.test.ts:10:25',
    '    10| expect({ a: 1 }).toEqual({ a: 2 })',
    '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯',
  ].join('\n')

  const cargoOut = ['', 'running 18 tests']
  for (let i = 0; i < 16; i += 1) cargoOut.push(`test tests::pass_${i} ... ok`)
  cargoOut.push(
    'test tests::fail_alpha ... FAILED',
    'test tests::fail_beta ... FAILED',
    '',
    'failures:',
    '',
    '---- tests::fail_alpha stdout ----',
    "thread 'tests::fail_alpha' (47124) panicked at src\\lib.rs:11:31:",
    'assertion `left == right` failed: alpha mismatch',
    '  left: 3',
    ' right: 4',
    'note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace',
    '',
    '---- tests::fail_beta stdout ----',
    "thread 'tests::fail_beta' (2784) panicked at src\\lib.rs:12:30:",
    'beta boom',
    '',
    'failures:',
    '    tests::fail_alpha',
    '    tests::fail_beta',
    '',
    'test result: FAILED. 16 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s',
  )
  const cargoErr = [
    '   Compiling serde v1.0.200',
    '   Compiling serde_json v1.0.140',
    '   Compiling sample v0.1.0 (/tmp/sample)',
    '    Finished `test` profile [unoptimized + debuginfo] target(s) in 0.94s',
    '     Running unittests src\\lib.rs (target\\debug\\deps\\sample.exe)',
    'error: test failed, to rerun pass `--lib`',
  ].join('\n')

  const goOut = []
  for (let i = 0; i < 18; i += 1) {
    goOut.push(`=== RUN   TestPass${i}`, `--- PASS: TestPass${i} (0.00s)`)
  }
  goOut.push(
    '=== RUN   TestFailAlpha',
    '    sample_test.go:5: expected 42 got 7',
    '--- FAIL: TestFailAlpha (0.00s)',
    '=== RUN   TestFailBeta',
    '    sample_test.go:6: boom in beta',
    '--- FAIL: TestFailBeta (0.00s)',
    'FAIL',
    'FAIL\texample.com/sample\t0.554s',
    'FAIL',
  )

  const diffLines = [
    'diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml',
    'index aaa..bbb 100644',
    '--- a/pnpm-lock.yaml',
    '+++ b/pnpm-lock.yaml',
    '@@ -1,40 +1,40 @@',
  ]
  for (let i = 0; i < 40; i += 1) diffLines.push(`-  pkg-${i}: 1.0.0`, `+  pkg-${i}: 1.0.1`)
  diffLines.push(
    'diff --git a/src/core.ts b/src/core.ts',
    'index ccc..ddd 100644',
    '--- a/src/core.ts',
    '+++ b/src/core.ts',
    '@@ -10,5 +10,35 @@ export function run() {',
  )
  for (let i = 0; i < 35; i += 1) diffLines.push(`+  const line_${i} = computeValue(${i});`)

  const logLines = []
  for (let i = 0; i < 8; i += 1) {
    const h = `${String(i + 1).repeat(8)}89be0a5b35a34071661c50c70071e732`
    logLines.push(
      `commit ${h}`,
      `Author: Dev ${i} <dev${i}@example.com>`,
      `Date:   Mon Dec 21 19:48:45 2026 +0800`,
      '',
      `    feat: change number ${i}`,
      '    ',
      '    Detailed commit body line one explaining background.',
      '    Detailed commit body line two explaining rollout.',
      '',
      ` src/mod_${i}_a.js | 24 ++++++++++++------------`,
      ` src/mod_${i}_b.js | 18 ++++++++++++++++++`,
      ' 2 files changed, 30 insertions(+), 12 deletions(-)',
      '',
    )
  }

  const statusLines = [
    'On branch feat/output-compactor',
    "Your branch is ahead of 'origin/main' by 3 commits.",
    '  (use "git push" to publish your local commits)',
    '',
    'Changes to be committed:',
    '  (use "git restore --staged <file>..." to unstage)',
    '\tnew file:   crates/compactor-core/src/lib.rs',
    '',
    'Changes not staged for commit:',
    '  (use "git add <file>..." to update what will be committed)',
    '  (use "git restore <file>..." to discard changes in working directory)',
  ]
  for (let i = 0; i < 16; i += 1) statusLines.push(`\tmodified:   lib/file_${String(i).padStart(2, '0')}.js`)
  statusLines.push(
    '',
    'Untracked files:',
    '  (use "git add <file>..." to include in what will be committed)',
    '\tdocs/notes.md',
    '',
    'no changes added to commit (use "git add" and/or "git commit -a")',
  )

  const tscLines = []
  for (let i = 1; i <= 8; i += 1) {
    tscLines.push(
      `\x1b[96msrc/mod.ts\x1b[0m:\x1b[93m${i * 3}\x1b[0m:\x1b[93m9\x1b[0m - \x1b[91merror\x1b[0m\x1b[90m TS2322: \x1b[0mType 'string' is not assignable to type 'number' (${i}).`,
      '',
      `\x1b[7m${i * 3}\x1b[0m   const value_${i}: number = "bad_${i}";`,
      '\x1b[7m \x1b[0m \x1b[91m        ~~~~~~~\x1b[0m',
      '',
    )
  }
  tscLines.push('Found 8 errors in the same file, starting at: src/mod.ts\x1b[90m:3\x1b[0m')

  const eslintLines = ['', '\x1b[4mC:\\repo\\src\\lintme.js\x1b[24m']
  for (let i = 1; i <= 10; i += 1) {
    const sev = i % 2 === 0 ? '\x1b[31merror\x1b[39m  ' : '\x1b[33mwarning\x1b[39m'
    const rule = i % 2 === 0 ? 'no-undef' : 'no-unused-vars'
    eslintLines.push(`  \x1b[2m${i}:7\x1b[22m   ${sev}  Problem message number ${i} with extra padding     \x1b[2m${rule}\x1b[22m`)
  }
  eslintLines.push(
    '',
    '\x1b[31m\x1b[1m✖ 10 problems (5 errors, 5 warnings)\x1b[22m\x1b[39m',
    '\x1b[31m\x1b[1m  0 errors and 5 warnings potentially fixable with the `--fix` option.\x1b[22m\x1b[39m',
    '',
  )

  const ruffLines = []
  for (let i = 1; i <= 6; i += 1) {
    ruffLines.push(
      `F401 [*] \`mod_${i}\` imported but unused`,
      ` --> app/bad.py:${i}:8`,
      '  |',
      `${i} | import mod_${i}`,
      '  |        ^^^^^',
      '  |',
      `help: Remove unused import: \`mod_${i}\``,
      '',
    )
  }
  ruffLines.push('Found 6 errors.', '[*] 6 fixable with the `--fix` option.')

  const cargoCheckErr = ['    Checking sample v0.1.0 (/tmp/sample)']
  for (let i = 1; i <= 5; i += 1) {
    cargoCheckErr.push(
      'error[E0308]: mismatched types',
      ` --> src\\lib.rs:${i * 4}:12`,
      '  |',
      `${i * 4} |     let v: usize = "bad";`,
      '  |            -----   ^^^^^ expected `usize`, found `&str`',
      '  |            |',
      '  |            expected due to this',
      '',
    )
  }
  cargoCheckErr.push(
    'For more information about this error, try `rustc --explain E0308`.',
    'error: could not compile `sample` (lib) due to 5 previous errors',
  )

  const jestErr = [
    ...Array.from({ length: 8 }, (_, i) => `PASS src/mod_${i}.test.ts`),
    'FAIL src/math.test.ts',
    '  ● math › adds numbers',
    '',
    '    expect(received).toBe(expected)',
    '    Expected: 5',
    '    Received: 4',
    '      10 | test("adds", () => {',
    '    > 11 |   expect(2 + 2).toBe(5)',
    '         |                 ^',
    '      12 | })',
    '      at Object.<anonymous> (src/math.test.ts:11:17)',
    '      at node_modules/jest-circus/build/utils.js:298:28',
    '  ● math › divides safely',
    '    Error: division by zero',
    '      at Object.<anonymous> (src/math.test.ts:24:11)',
    'Test Suites: 1 failed, 8 passed, 9 total',
    'Tests:       2 failed, 38 passed, 40 total',
    'Time:        1.42 s',
  ].join('\n')

  const playwrightOut = [
    'Running 12 tests using 4 workers',
    ...Array.from({ length: 10 }, (_, i) => `  ✓  ${i} [chromium] › e2e/home.spec.ts:10:5 › loads card ${i} (90ms)`),
    '  1) [chromium] › e2e/login.spec.ts:14:5 › redirects after login ─────────',
    '    Error: expect(page).toHaveURL(expected)',
    '    Expected: "https://app.local/dashboard"',
    '    Received: "https://app.local/login"',
    '  2) [chromium] › e2e/cart.spec.ts:31:5 › updates total ─────────',
    '    TimeoutError: locator.click: Timeout 5000ms exceeded.',
    '  2 failed',
    '  10 passed (3.9s)',
  ].join('\n')

  const dotnetTestOut = [
    '  Determining projects to restore...',
    '  All projects are up-to-date for restore.',
    '  App -> C:\\repo\\App\\bin\\Debug\\net8.0\\App.dll',
    'Test run for C:\\repo\\App.Tests\\bin\\Debug\\net8.0\\App.Tests.dll (.NETCoreApp,Version=v8.0)',
    'Starting test execution, please wait...',
    '  Failed App.Tests.MathTests.Adds [14 ms]',
    '  Error Message:',
    '   Assert.Equal() Failure: Values differ',
    '   Expected: 5',
    '   Actual:   4',
    '  Stack Trace:',
    '     at App.Tests.MathTests.Adds() in C:\\repo\\App.Tests\\MathTests.cs:line 18',
    '     at System.RuntimeMethodHandle.InvokeMethod(Object target)',
    '  Failed App.Tests.MathTests.Divides [3 ms]',
    '  Error Message:',
    '   System.DivideByZeroException : Attempted to divide by zero.',
    '  Stack Trace:',
    '     at App.Tests.MathTests.Divides() in C:\\repo\\App.Tests\\MathTests.cs:line 29',
    'Failed!  - Failed:     2, Passed:    18, Skipped:     0, Total:    20, Duration: 112 ms - App.Tests.dll (net8.0)',
  ].join('\n')

  const mavenOut = [
    '[INFO] Scanning for projects...',
    '[INFO] --- surefire:3.2.5:test ---',
    ...Array.from({ length: 8 }, (_, i) => `[INFO] Running com.acme.Service${i}Test\n[INFO] Tests run: 4, Failures: 0, Errors: 0, Skipped: 0 -- in com.acme.Service${i}Test`),
    '[INFO] Results:',
    '[ERROR] Failures:',
    '[ERROR]   MathTest.adds:19 expected: <5> but was: <4>',
    '[ERROR] Errors:',
    '[ERROR]   AuthTest.token:42 NullPointerException: missing key',
    '[ERROR] Tests run: 34, Failures: 1, Errors: 1, Skipped: 0',
    '[INFO] BUILD FAILURE',
  ].join('\n')

  const mypyOut = [
    ...Array.from({ length: 6 }, (_, i) => (
      `src/service/auth.py:${(i + 1) * 5}:12: error: Incompatible types in assignment (expression has type "str", variable has type "int")  [assignment]\n`
      + `src/service/auth.py:${(i + 1) * 5}:12: note: See https://mypy.readthedocs.io/en/stable/error_code_list.html\n`
      + `    value_${i}: int = "bad_${i}"\n`
      + '                 ^~~~~~~~~'
    )),
    'Found 6 errors in 1 file (checked 42 source files)',
  ].join('\n')

  const biomeOut = [
    ...Array.from({ length: 5 }, (_, i) => (
      `src/utils/format.ts:${(i + 1) * 6}:7 lint/correctness/noUnusedVariables ━━━━━━━━━━━━━━━━━━━\n\n`
      + `  × This variable foo_${i} is unused.\n\n`
      + `    ${(i + 1) * 6 - 1} │ export function run_${i}() {\n`
      + `  > ${(i + 1) * 6} │   const foo_${i} = ${i};\n`
      + '       │         ^^^^^\n'
      + `    ${(i + 1) * 6 + 1} │ }\n`
    )),
    'Found 5 errors.',
  ].join('\n')

  const golangciOut = [
    'level=info msg="Running linters"',
    ...Array.from({ length: 6 }, (_, i) => (
      `internal/server/handler.go:${(i + 1) * 10}:9: Error return value of \`conn.Close\` is not checked (errcheck)\n\tconn.Close()\n\t^`
    )),
  ].join('\n')

  const gccErr = Array.from({ length: 6 }, (_, i) => (
    `src/engine/parser.cpp:${(i + 1) * 10}:14: error: cannot convert 'const char*' to 'int' in initialization [-fpermissive]\n`
    + `  ${(i + 1) * 10} |   int count_${i} = "bad";\n`
    + '     |               ^~~~~\n'
    + `src/engine/parser.cpp:${(i + 1) * 10}:14: note: candidate constructor not viable`
  )).join('\n')

  const pipOut = [
    ...Array.from({ length: 12 }, (_, i) => (
      `Collecting pkg-${i}>=1.0\nDownloading pkg_${i}-1.2.3-py3-none-any.whl (240 kB)\n   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ 240.0/240.0 kB 8.2 MB/s eta 0:00:00`
    )),
    'WARNING: Running pip as root can result in broken permissions.',
    'Successfully installed pkg-0-1.2.3 pkg-1-1.2.3 pkg-2-1.2.3',
  ].join('\n')

  const viteOut = [
    '\x1b[36mvite v6.0.3 building for production...\x1b[0m',
    ...Array.from({ length: 12 }, (_, i) => `transforming (${i * 15 + 1}) src/components/Widget${i}.tsx`),
    '✓ 186 modules transformed.',
    'rendering chunks (1)',
    'computing gzip size (4)',
    'dist/index.html                        0.46 kB │ gzip:  0.30 kB',
    'dist/assets/index-D1a2b3c4.css        18.24 kB │ gzip:  4.12 kB',
    'dist/assets/vendor-F9e8d7c6.js       142.80 kB │ gzip: 45.91 kB',
    '✓ built in 2.41s',
  ].join('\n')

  const dockerPsOut = [
    'CONTAINER ID   IMAGE                      COMMAND                  CREATED          STATUS          PORTS                                       NAMES',
    ...Array.from({ length: 6 }, (_, i) => (
      `a1b2c3d4e50${i}   postgres:16-alpine         "docker-entrypoint.s…"   2 hours ago      Up 2 hours      0.0.0.0:${5432 + i}->5432/tcp                      dev-service-${i}`
    )),
  ].join('\n')

  const kubectlOut = [
    'NAMESPACE     NAME                                      READY   STATUS             RESTARTS      AGE',
    ...Array.from({ length: 6 }, (_, i) => (
      `production    api-worker-7c9d8f6b54-k2m0${i}              1/1     Running            0             ${i + 1}d`
    )),
  ].join('\n')

  const ghPrOut = [
    'ID    TITLE                                           BRANCH                             CREATED AT',
    ...Array.from({ length: 6 }, (_, i) => (
      `#${40 + i}   feat: implement milestone ${i}                      feat/milestone-${i}                  about ${i + 1} hours ago`
    )),
  ].join('\n')

  const terraformOut = [
    ...Array.from({ length: 10 }, (_, i) => `aws_s3_bucket.bucket_${i}: Refreshing state... [id=b-${i}]`),
    'Terraform used the selected providers to generate the following execution plan.',
    'Resource actions are indicated with the following symbols:',
    '  + create',
    '  ~ update in-place',
    'Terraform will perform the following actions:',
    '  # aws_instance.web will be created',
    '  + resource "aws_instance" "web" {',
    '      + ami           = "ami-123456"',
    '      + instance_type = "t3.micro"',
    '    }',
    '  # aws_s3_bucket.logs will be updated in-place',
    '  ~ resource "aws_s3_bucket" "logs" {',
    '      ~ tags = { "env" = "prod" }',
    '    }',
    'Plan: 1 to add, 1 to change, 0 to destroy.',
    'Note: You didn\'t use the -out option to save this plan.',
  ].join('\n')

  const toonJsonOut = JSON.stringify({
    totalCount: 15,
    hasNextPage: false,
    items: Array.from({ length: 15 }, (_, i) => ({
      number: 200 + i,
      title: `feat: pull request ${i}, with "quotes"`,
      state: i % 2 === 0 ? 'open' : 'closed',
      author: `contributor_${i}`,
      updatedAt: '2026-12-24T10:00:00Z',
      draft: i % 3 === 0,
      labels: ['compactor', 'oss'],
    })),
  })

  return [
    { filter: 'pytest-v1', stdout: makePytestFailures(12), stderr: '', exitCode: 1, mustContain: ['tests/test_failures.py::test_failure_00', 'tests/test_failures.py::test_failure_11', 'FAILURES (12/12):'] },
    { filter: 'node-test-v1', stdout: nodeLines.join('\r\n'), stderr: '', exitCode: 1, mustContain: ['fails with mismatch', 'top level failure', 'suite alpha', 'FAILURES (3/3):'] },
    { filter: 'vitest-v1', stdout: vitestOut.join('\n'), stderr: vitestErr, exitCode: 1, mustContain: ['test/math.test.ts > math > fails equality', 'test/math.test.ts > math > fails object', 'FAILURES (2/2):'] },
    { filter: 'cargo-test-v1', stdout: cargoOut.join('\n'), stderr: cargoErr, exitCode: 101, mustContain: ['tests::fail_alpha', 'tests::fail_beta', 'src\\lib.rs:11:31', 'beta boom'] },
    { filter: 'go-test-v1', stdout: goOut.join('\n'), stderr: '', exitCode: 1, mustContain: ['TestFailAlpha', 'TestFailBeta', 'expected 42 got 7', 'example.com/sample'] },
    { filter: 'jest-v1', stdout: '', stderr: jestErr, exitCode: 1, mustContain: ['jest: 2 failed, 38 passed (9 suites)', 'src/math.test.ts > math › adds numbers', 'src/math.test.ts > math › divides safely'] },
    { filter: 'js-e2e-test-v1', stdout: playwrightOut, stderr: '', exitCode: 1, mustContain: ['playwright: 2 failed, 10 passed', 'e2e/login.spec.ts:14:5', 'e2e/cart.spec.ts:31:5'] },
    { filter: 'dotnet-test-v1', stdout: dotnetTestOut, stderr: '', exitCode: 1, mustContain: ['dotnet-test: 2 failed, 18 passed (20 total, 1 assemblies)', 'App.Tests.MathTests.Adds', 'App.Tests.MathTests.Divides'] },
    { filter: 'jvm-test-v1', stdout: mavenOut, stderr: '', exitCode: 1, mustContain: ['maven-test: 2 failed', 'MathTest.adds:19', 'AuthTest.token:42'] },
    { filter: 'git-diff-v1', stdout: diffLines.join('\n'), stderr: '', exitCode: 0, mustContain: ['pnpm-lock.yaml [lockfile, modified]: +40/-40', 'src/core.ts [modified]: +35/-0', '@@ -10,5 +10,35 @@'] },
    { filter: 'git-log-v1', stdout: logLines.join('\n'), stderr: '', exitCode: 0, mustContain: ['git-log: 8 commits', '11111111', '88888888', 'feat: change number 0', 'feat: change number 7'] },
    { filter: 'git-status-v1', stdout: statusLines.join('\n'), stderr: '', exitCode: 0, mustContain: ['On branch feat/output-compactor', 'lib/file_00.js', 'lib/file_15.js', 'docs/notes.md'] },
    { filter: 'tsc-v1', stdout: tscLines.join('\r\n'), stderr: '', exitCode: 2, mustContain: ['tsc: 8 diagnostics (8 errors)', '3:9 error TS2322:', '24:9 error TS2322:'] },
    { filter: 'eslint-v1', stdout: eslintLines.join('\n'), stderr: '', exitCode: 1, mustContain: ['eslint: 10 problems (5 errors, 5 warnings)', '1:7 warning no-unused-vars:', '10:7 error no-undef:'] },
    { filter: 'ruff-v1', stdout: ruffLines.join('\n'), stderr: '', exitCode: 1, mustContain: ['ruff: 6 errors', 'app/bad.py:1:8 error F401:', 'app/bad.py:6:8 error F401:'] },
    { filter: 'cargo-check-v1', stdout: '', stderr: cargoCheckErr.join('\n'), exitCode: 101, mustContain: ['cargo: 5 errors, 0 warnings', 'src\\lib.rs:4:12 error E0308:', 'src\\lib.rs:20:12 error E0308:'] },
    { filter: 'python-types-v1', stdout: mypyOut, stderr: '', exitCode: 1, mustContain: ['mypy: 6 errors', '5:12 error assignment:', '30:12 error assignment:'] },
    { filter: 'js-lint-v1', stdout: biomeOut, stderr: '', exitCode: 1, mustContain: ['biome: 5 errors, 0 warnings', '6:7 error lint/correctness/noUnusedVariables:', '30:7 error lint/correctness/noUnusedVariables:'] },
    { filter: 'go-diag-v1', stdout: golangciOut, stderr: '', exitCode: 1, mustContain: ['go-diag: 6 diagnostics', '10:9 issue errcheck:', '60:9 issue errcheck:'] },
    { filter: 'native-build-v1', stdout: '', stderr: gccErr, exitCode: 1, mustContain: ['cc-diag: 6 errors, 0 warnings', '10:14 error -fpermissive:', '60:14 error -fpermissive:'] },
    { filter: 'pkg-manager-v1', stdout: pipOut, stderr: '', exitCode: 0, mustContain: ['WARNING: Running pip', 'Successfully installed pkg-0-1.2.3'] },
    { filter: 'web-build-v1', stdout: viteOut, stderr: '', exitCode: 0, mustContain: ['dist/assets/vendor-F9e8d7c6.js 142.80 kB', '✓ built in 2.41s'] },
    { filter: 'docker-v1', stdout: dockerPsOut, stderr: '', exitCode: 0, mustContain: ['docker-ps (6 rows):', 'dev-service-0', 'dev-service-5'] },
    { filter: 'kubectl-v1', stdout: kubectlOut, stderr: '', exitCode: 0, mustContain: ['kubectl-get (6 rows):', 'api-worker-7c9d8f6b54-k2m00', 'api-worker-7c9d8f6b54-k2m05'] },
    { filter: 'gh-cli-v1', stdout: ghPrOut, stderr: '', exitCode: 0, mustContain: ['gh-table (6 rows):', '#40 | feat: implement milestone 0', '#45 | feat: implement milestone 5'] },
    { filter: 'terraform-v1', stdout: terraformOut, stderr: '', exitCode: 0, mustContain: ['terraform-plan: 2 resource actions', '# aws_instance.web will be created', 'Plan: 1 to add, 1 to change, 0 to destroy.'] },
    { filter: 'json-toon-v1', stdout: toonJsonOut, stderr: '', exitCode: 0, mustContain: ['items[15]{', 'contributor_0', 'contributor_14'] },
    {
      filter: 'terminal-clean-v1',
      stdout: [
        'Downloading 10%\rDownloading 50%\rDownloading 100% done',
        '\x1b[33mwarning: retrying\x1b[0m',
        '\x1b[33mwarning: retrying\x1b[0m',
        '\x1b[33mwarning: retrying\x1b[0m',
        '\x1b[33mwarning: retrying\x1b[0m',
        '\x1b[33mwarning: retrying\x1b[0m',
        `payload: data:image/png;base64,${'AbCdEfGh01234567'.repeat(40)}`,
      ].join('\n'),
      stderr: '',
      exitCode: 0,
      mustContain: ['Downloading 100% done', 'warning: retrying [×5]', '[elided data-uri base64:'],
    },
    {
      filter: 'search-paths-v1',
      stdout: Array.from({ length: 24 }, (_, i) => `src/components/settings/account.ts:${i + 1}:export const value${i} = ${i}\n`).join(''),
      stderr: '', exitCode: 0,
      mustContain: ['@file src/components/settings/account.ts', '1:export const value0', '24:export const value23', '@end'],
    },
    {
      filter: 'file-list-v1',
      stdout: Array.from({ length: 24 }, (_, i) => `src/components/settings/account/Entry${i}.ts\n`).join(''),
      stderr: '', exitCode: 0,
      mustContain: ['@dir src/components/settings/account/', 'Entry0.ts', 'Entry23.ts', '@end'],
    },
  ]
}

test('presentation cleanup and ambiguous column tables never claim lossless output', () => {
  const wasm = createWasmCompactor()
  try {
    const presentation = wasm.transform({
      filter: 'terminal-clean-v1',
      tool: 'pwsh',
      stdout: '\x1b[32mStep 1\x1b[0m   \r\n\r\n\r\nStep 2\t\r\n',
      stderr: '',
      exitCode: 0,
    })
    assert.equal(presentation.decision, 'replace')
    assert.notEqual(presentation.facts?.lossless, true)
    assert.ok((presentation.losses?.length ?? 0) > 0, 'ANSI, CRLF, trailing spaces, and blank-line changes require recovery')

    const table = wasm.transform({
      filter: 'kubectl-v1',
      tool: 'pwsh',
      stdout: [
        'NAMESPACE   NAME          TYPE   AGE',
        'prod        same                 01',
        'prod        same          -      1',
        'prod        two  spaces   x      02',
        '',
      ].join('\n'),
      stderr: '',
      exitCode: 0,
    })
    assert.equal(table.decision, 'replace')
    assert.notEqual(table.facts?.lossless, true)
    assert.ok((table.losses?.length ?? 0) > 0, 'empty cells, literal dashes, repeated spaces, and leading zeros are ambiguous after table rendering')
    assert.match(table.streams.stdout, /prod \| same \| - \| 01/)
    assert.match(table.streams.stdout, /prod \| two spaces \| x \| 02/)
  } finally {
    wasm.dispose()
  }
})

test('all filters preserve hard facts and reduce estimated tokens under @deepseek-ai/dsh-token-meter', () => {
  const wasm = createWasmCompactor()
  const estimate = (text) => TokenMeter.prototype.estimateMessage({
    role: 'tool',
    content: [{ type: 'text', text }],
  })
  try {
    const fixtures = makeRealFixtures()
    assert.equal(fixtures.length, SUPPORTED_FILTERS.length)
    assert.deepEqual(new Set(fixtures.map(fx => fx.filter)), new Set(SUPPORTED_FILTERS))
    for (const fx of fixtures) {
      const res = wasm.transform({
        filter: fx.filter,
        tool: 'pwsh',
        stdout: fx.stdout,
        stderr: fx.stderr,
        exitCode: fx.exitCode,
      })
      assert.equal(res.decision, 'replace', `${fx.filter} should replace realistic fixture (diag=${JSON.stringify(res.diagnostics)})`)
      const rawCombined = `${fx.stdout}${fx.stderr ? `\n[stderr]\n${fx.stderr}` : ''}`
      const compactCombined = `${res.streams.stdout}${res.streams.stderr ? `\n[stderr]\n${res.streams.stderr}` : ''}`
      for (const token of fx.mustContain) {
        assert.ok(compactCombined.includes(token), `${fx.filter} lost required fact: ${token}`)
      }
      assert.equal(compactCombined.includes('\x1b'), false, `${fx.filter} leaked ANSI escape`)
      const isLossless = res.facts?.lossless === true && (!res.losses || res.losses.length === 0)
      const hint = isLossless
        ? ''
        : `\n[compacted ${fx.filter}: ${Buffer.byteLength(rawCombined)}B -> ${Buffer.byteLength(compactCombined)}B; recall: output_recall id=0123456789abcdef selector="${res.losses?.[0]?.selectorHint ?? 'lines:1:120'}"]`
      const rawTokens = estimate(rawCombined)
      const compactTokens = estimate(`${compactCombined}${hint}`)
      assert.ok(
        compactTokens < rawTokens,
        `${fx.filter} must reduce real tokens with recall hint (raw=${rawTokens}, compact=${compactTokens})`,
      )
    }
  } finally {
    wasm.dispose()
  }
})

test('json-toon-v1 roundtrip oracle verifies 100% semantic JSON equivalence and significant TokenMeter savings across realistic MCP payloads', () => {
  const wasm = createWasmCompactor()
  const estimate = (text) => TokenMeter.prototype.estimateMessage({
    role: 'tool',
    content: [{ type: 'text', text }],
  })
  try {
    const payloads = [
      {
        name: 'mcp-github-pr-list',
        value: {
          repository: 'Imzl-zl/dsh-toolbox-ui',
          totalCount: 25,
          pullRequests: Array.from({ length: 25 }, (_, i) => ({
            number: 100 + i,
            title: `feat(compactor): step ${i}, "quoted" & line\nbreak`,
            state: i % 2 === 0 ? 'OPEN' : 'MERGED',
            author: `dev_${i}`,
            url: `https://github.com/Imzl-zl/dsh-toolbox-ui/pull/${100 + i}`,
            draft: i % 4 === 0,
            reviewCount: i,
            milestone: i % 5 === 0 ? null : 'v2.2.0',
          })),
        },
      },
      {
        name: 'mcp-db-query-rows',
        value: {
          rowCount: 30,
          durationMs: 14.2,
          rows: Array.from({ length: 30 }, (_, i) => ({
            id: 10000 + i,
            email: `user${i}@example.com`,
            role: i % 3 === 0 ? 'admin' : 'member',
            active: i % 2 === 0,
            credits: Number((i * 12.5).toFixed(2)),
            note: i % 4 === 0 ? '中文备注,含逗号' : (i % 4 === 1 ? '42' : (i % 4 === 2 ? 'true' : '')),
            meta: { region: 'ap-east', tags: ['v1', 'sync'] },
          })),
        },
      },
      {
        name: 'mcp-top-level-api-array',
        value: Array.from({ length: 20 }, (_, i) => ({
          podName: `api-gateway-${i}`,
          namespace: 'production',
          ready: '1/1',
          status: 'Running',
          restarts: i % 3,
          createdAt: '2026-12-24T09:00:00Z',
          node: `node-${i % 4}`,
        })),
      },
    ]
    for (const payload of payloads) {
      const raw = JSON.stringify(payload.value)
      const res = wasm.transform({
        filter: 'json-toon-v1',
        tool: 'mcp__github__list_pull_requests',
        stdout: raw,
        stderr: '',
        exitCode: 0,
      })
      assert.equal(res.decision, 'replace', `${payload.name} should compact to TOON`)
      assert.equal(res.facts.lossless, true)
      assert.equal(res.losses?.length ?? 0, 0)
      const decoded = decodeToonOracle(res.streams.stdout)
      assert.deepEqual(decoded, payload.value, `${payload.name} TOON roundtrip must be 100% semantically equal`)
      const rawTokens = estimate(raw)
      const toonTokens = estimate(res.streams.stdout)
      const savedPct = ((rawTokens - toonTokens) / rawTokens) * 100
      assert.ok(savedPct >= 25, `${payload.name} expected >=25% TokenMeter savings, got ${savedPct.toFixed(1)}% (${rawTokens} -> ${toonTokens})`)
    }
  } finally {
    wasm.dispose()
  }
})

test('declarative command matcher supports navigation, runner unwrapping, package scripts, and flag bypasses', () => {
  const semanticOnly = SUPPORTED_FILTERS.filter((id) => id !== 'terminal-clean-v1' && id !== 'json-toon-v1')
  const expectedMatches = [
    ['node --test test/a.test.mjs', 'node-test-v1'],
    ['npx vitest run', 'vitest-v1'],
    ['pnpm --filter app exec vitest run', 'vitest-v1'],
    ['cargo +nightly test --lib', 'cargo-test-v1'],
    ['cargo nextest run --workspace', 'cargo-test-v1'],
    ['go test -v ./...', 'go-test-v1'],
    ['npx jest --runInBand', 'jest-v1'],
    ['npx playwright test', 'js-e2e-test-v1'],
    ['npx mocha test/**/*.spec.js', 'js-e2e-test-v1'],
    ['dotnet test App.sln', 'dotnet-test-v1'],
    ['mvn test', 'jvm-test-v1'],
    ['./gradlew test', 'jvm-test-v1'],
    ['git -C D:\\repo diff HEAD~1', 'git-diff-v1'],
    ['git log -n 20', 'git-log-v1'],
    ['git grep -n query', 'search-paths-v1'],
    ['git ls-files', 'file-list-v1'],
    ['git status', 'git-status-v1'],
    ['pnpm exec tsc --noEmit', 'tsc-v1'],
    ['npx eslint src/', 'eslint-v1'],
    ['uv run ruff check .', 'ruff-v1'],
    ['python -m ruff check src', 'ruff-v1'],
    ['cargo clippy --all-targets', 'cargo-check-v1'],
    ['cargo check', 'cargo-check-v1'],
    ['uv run mypy src/', 'python-types-v1'],
    ['pyright src/', 'python-types-v1'],
    ['basedpyright src/', 'python-types-v1'],
    ['python -m pyright src/', 'python-types-v1'],
    ['npx biome check .', 'js-lint-v1'],
    ['npx oxlint src/', 'js-lint-v1'],
    ['golangci-lint run ./...', 'go-diag-v1'],
    ['go vet ./...', 'go-diag-v1'],
    ['go build ./...', 'go-diag-v1'],
    ['dotnet build App.sln', 'native-build-v1'],
    ['gcc -Wall main.c', 'native-build-v1'],
    ['clang++ -std=c++20 app.cpp', 'native-build-v1'],
    ['pnpm install', 'pkg-manager-v1'],
    ['npm outdated', 'pkg-manager-v1'],
    ['pip install requests', 'pkg-manager-v1'],
    ['uv sync', 'pkg-manager-v1'],
    ['npx vite build', 'web-build-v1'],
    ['npx next build', 'web-build-v1'],
    ['docker ps -a', 'docker-v1'],
    ['docker images', 'docker-v1'],
    ['docker compose ps', 'docker-v1'],
    ['docker compose -f compose.prod.yml ps', 'docker-v1'],
    ['docker build -t myapp .', 'docker-v1'],
    ['kubectl get pods -A', 'kubectl-v1'],
    ['kubectl -n prod get pods', 'kubectl-v1'],
    ['kubectl events -n prod', 'kubectl-v1'],
    ['helm list -A', 'kubectl-v1'],
    ['gh pr list --limit 20', 'gh-cli-v1'],
    ['gh pr checks 42', 'gh-cli-v1'],
    ['gh run list', 'gh-cli-v1'],
    ['terraform plan', 'terraform-v1'],
    ['terraform -chdir=infra plan', 'terraform-v1'],
    ['cd D:\\repo && pytest -q', 'pytest-v1'],
    ['Set-Location app; $env:CI="1"; pnpm test', 'node-test-v1'],
    ['RUST_LOG=info cargo test --lib 2>&1', 'cargo-test-v1'],
  ]
  for (const [cmd, expectedFilter] of expectedMatches) {
    const match = matchCommandTemplate('pwsh', cmd, semanticOnly)
    assert.equal(match.matched, true, `expected match for: ${cmd} (got ${JSON.stringify(match)})`)
    assert.equal(match.filter, expectedFilter, `wrong filter for: ${cmd}`)
  }

  const pkgTest = matchCommandTemplate('pwsh', 'pnpm test', semanticOnly)
  assert.equal(pkgTest.matched, true)
  assert.deepEqual(pkgTest.filters, ['node-test-v1', 'vitest-v1', 'jest-v1'])

  const pkgCheck = matchCommandTemplate('pwsh', 'pnpm run check', semanticOnly)
  assert.equal(pkgCheck.matched, true)
  assert.deepEqual(pkgCheck.filters, ['tsc-v1', 'eslint-v1', 'js-lint-v1'])

  const mustBypass = [
    'git diff --stat',
    'git diff --name-only',
    'git log --oneline -n 10',
    'git log --stat -n 20',
    'git log -p -n 2',
    'git log --format=%H',
    'git diff -W 5ccb926 fe5e7fc -- lib/compactor/matcher.js',
    'git diff -u',
    'git diff --raw',
    'git diff --compact-summary',
    'git diff --unknown-format',
    'git log --dirstat -n 3 fe5e7fc',
    'git log --raw -n 1',
    'git log --compact-summary -n 1',
    'git status -s',
    'git status --porcelain',
    'eslint --format json src/',
    'ruff check --output-format json .',
    'go test -json ./...',
    'pytest --tb=full',
    'tsc --showConfig',
    'vitest watch',
    'cargo check --message-format json',
    'Get-Content README.md',
    'docker logs container-a',
  ]
  for (const cmd of mustBypass) {
    const match = matchCommandTemplate('pwsh', cmd, semanticOnly)
    assert.equal(match.matched, false, `must bypass: ${cmd}`)
  }

  // With terminal-clean-v1 enabled: chains/pipes/unlisted CLIs route to fallback, while file readers and job_output stay protected.
  const withGeneric = SUPPORTED_FILTERS.filter((id) => id !== 'json-toon-v1')
  assert.equal(matchCommandTemplate('pwsh', 'docker logs container-a', withGeneric).filter, 'terminal-clean-v1')
  assert.equal(matchCommandTemplate('pwsh', 'mvn test && echo done', withGeneric).filter, 'terminal-clean-v1')
  assert.equal(matchCommandTemplate('pwsh', 'pytest -q | Select-Object -Last 20', withGeneric).filter, 'terminal-clean-v1')
  assert.deepEqual(matchCommandTemplate('job_output', undefined, withGeneric), {
    matched: false,
    reason: 'job-output-protected',
    templateId: 'job_output:protected',
  })
  assert.deepEqual(matchCommandTemplate('pwsh', 'cd app && pytest -q', withGeneric).filters, ['pytest-v1'])
  // With json-toon-v1 enabled: mcp__* and --json shell commands route to json-toon-v1, while file readers and read stay untouched!
  const withAll = [...SUPPORTED_FILTERS]
  assert.equal(matchCommandTemplate('mcp__github__list_prs', undefined, withAll).filter, 'json-toon-v1')
  assert.equal(matchCommandTemplate('pwsh', 'gh pr list --json number,title', withAll).filter, 'json-toon-v1')
  assert.equal(matchCommandTemplate('pwsh', 'kubectl get pods -o json', withAll).filter, 'json-toon-v1')
  assert.equal(matchCommandTemplate('read', 'data.json', withAll).matched, false)
  // Bypass flags and unclosed quotes must stay bypassed even with terminal-clean-v1 + json-toon-v1 enabled!
  for (const strictBypass of ['git status --porcelain', 'git diff --stat', 'pytest --help', 'pytest --collect-only', 'pytest "unclosed']) {
    assert.equal(matchCommandTemplate('pwsh', strictBypass, withAll).matched, false, `must stay bypassed even with fallbacks: ${strictBypass}`)
  }
  for (const fileReadCmd of [
    'Get-Content README.md',
    '(Get-Content data.json)',
    '& Get-Content data.json',
    'Get-ChildItem *.json | Get-Content',
    'cat src/index.js',
    'LANG=C cat data.json',
    'echo ok || cat data.json',
    'cd app && head -n 50 a.txt',
    'type foo.json',
    'cat data.json; echo done',
    'xxd src/index.js',
    'od -c src/index.js',
    'diff src/a.js src/b.js',
    'cut -d: -f1 src/index.js',
  ]) {
    assert.equal(isFileReadCommand(fileReadCmd), true, `should classify as file read: ${fileReadCmd}`)
    assert.equal(matchCommandTemplate('pwsh', fileReadCmd, withAll).matched, false, `must NEVER touch file reader: ${fileReadCmd}`)
  }
})

test('domain selectors slice test:, file:, hunk:, and commit: blocks cleanly per filter family', () => {
  const fixtures = Object.fromEntries(makeRealFixtures().map((fx) => [fx.filter, fx]))

  const nodeSlice = selectFromSidecar({
    filter: 'node-test-v1',
    originalStdout: fixtures['node-test-v1'].stdout,
    originalContent: fixtures['node-test-v1'].stdout,
  }, 'test:fails with mismatch')
  assert.equal(nodeSlice.ok, true)
  assert.match(nodeSlice.text, /math broke/)
  assert.equal(nodeSlice.text.includes('top level failure'), false)

  const vitestSlice = selectFromSidecar({
    filter: 'vitest-v1',
    originalStdout: fixtures['vitest-v1'].stdout,
    originalStderr: fixtures['vitest-v1'].stderr,
    originalContent: `${fixtures['vitest-v1'].stdout}\n[stderr]\n${fixtures['vitest-v1'].stderr}`,
  }, 'test:fails object')
  assert.equal(vitestSlice.ok, true)
  assert.match(vitestSlice.text, /deeply equal/)
  assert.equal(vitestSlice.text.includes('fails equality'), false)

  const cargoSlice = selectFromSidecar({
    filter: 'cargo-test-v1',
    originalStdout: fixtures['cargo-test-v1'].stdout,
    originalContent: fixtures['cargo-test-v1'].stdout,
  }, 'test:fail_beta')
  assert.equal(cargoSlice.ok, true)
  assert.match(cargoSlice.text, /beta boom/)
  assert.equal(cargoSlice.text.includes('alpha mismatch'), false)

  const goSlice = selectFromSidecar({
    filter: 'go-test-v1',
    originalStdout: fixtures['go-test-v1'].stdout,
    originalContent: fixtures['go-test-v1'].stdout,
  }, 'test:TestFailAlpha')
  assert.equal(goSlice.ok, true)
  assert.match(goSlice.text, /expected 42 got 7/)
  assert.equal(goSlice.text.includes('boom in beta'), false)

  const diffFileSlice = selectFromSidecar({
    filter: 'git-diff-v1',
    originalStdout: fixtures['git-diff-v1'].stdout,
    originalContent: fixtures['git-diff-v1'].stdout,
  }, 'file:src/core.ts')
  assert.equal(diffFileSlice.ok, true)
  assert.match(diffFileSlice.text, /computeValue\(0\)/)
  assert.equal(diffFileSlice.text.includes('pnpm-lock.yaml'), false)

  const diffHunkSlice = selectFromSidecar({
    filter: 'git-diff-v1',
    originalStdout: fixtures['git-diff-v1'].stdout,
    originalContent: fixtures['git-diff-v1'].stdout,
  }, 'hunk:src/core.ts:1')
  assert.equal(diffHunkSlice.ok, true)
  assert.match(diffHunkSlice.text, /\[src\/core\.ts hunk 1\/1\]/)
  assert.match(diffHunkSlice.text, /computeValue\(34\)/)

  const commitSlice = selectFromSidecar({
    filter: 'git-log-v1',
    originalStdout: fixtures['git-log-v1'].stdout,
    originalContent: fixtures['git-log-v1'].stdout,
  }, 'commit:33333333')
  assert.equal(commitSlice.ok, true)
  assert.match(commitSlice.text, /feat: change number 2/)
  assert.equal(commitSlice.text.includes('feat: change number 5'), false)

  const cargoCheckFileSlice = selectFromSidecar({
    filter: 'cargo-check-v1',
    originalStdout: '',
    originalStderr: fixtures['cargo-check-v1'].stderr,
    originalContent: `[stderr]\n${fixtures['cargo-check-v1'].stderr}`,
  }, 'file:src/lib.rs')
  assert.equal(cargoCheckFileSlice.ok, true)
  assert.match(cargoCheckFileSlice.text, /error\[E0308\]/)

  const gccStderrSlice = selectFromSidecar({
    filter: 'native-build-v1',
    originalStdout: '',
    originalStderr: fixtures['native-build-v1'].stderr,
    originalContent: `[stderr]\n${fixtures['native-build-v1'].stderr}`,
  }, 'file:src/engine/parser.cpp')
  assert.equal(gccStderrSlice.ok, true)
  assert.match(gccStderrSlice.text, /cannot convert/)
})

test('audit regression: fail-closed invariants hold on MSBuild unparsed errors, Playwright noisy logs, Maven multi-module, Terraform diagnostics, Webpack 5 assets, and ESC+UTF8', () => {
  const wasm = createWasmCompactor()
  try {
    // 1. MSBuild with unparsed project-level error must fail-closed (keep)
    const msbuildPartial = wasm.transform({
      filter: 'native-build-v1',
      tool: 'pwsh',
      stdout: 'C:\\repo\\Program.cs(14,9): error CS1002: ; expected [App.csproj]\nBuild FAILED.\n    0 Warning(s)\n    5 Error(s)\n',
      stderr: '',
      exitCode: 1,
    })
    assert.equal(msbuildPartial.decision, 'keep')

    // 2. Playwright log mentioning "0 failed retries" before real "1 failed" must NOT drop the failure
    const pwNoisy = wasm.transform({
      filter: 'js-e2e-test-v1',
      tool: 'pwsh',
      stdout: 'Running 5 tests using 2 workers\n  0 failed retries before abort\n  1) [chromium] › a.spec.ts:5:1 › login fails\n    Error: boom\n\n  1 failed\n  4 passed (2.1s)\n',
      stderr: '',
      exitCode: 1,
    })
    assert.equal(pwNoisy.decision, 'replace')
    assert.match(pwNoisy.streams.stdout, /playwright: 1 failed, 4 passed/)
    assert.match(pwNoisy.streams.stdout, /login fails/)

    // 3. Maven multi-module: failure in module A followed by passing module B must preserve module A failure
    const mvnMulti = wasm.transform({
      filter: 'jvm-test-v1',
      tool: 'pwsh',
      stdout: [
        '[INFO] Running com.a.ModATest',
        '[INFO] Results:',
        '[ERROR] Failures:',
        '[ERROR]   ModATest.broken:12 boom',
        '[ERROR] Tests run: 5, Failures: 1, Errors: 0, Skipped: 0',
        '[INFO] Running com.b.ModBTest',
        '[INFO] Results:',
        '[INFO] Tests run: 10, Failures: 0, Errors: 0, Skipped: 0',
        '[INFO] BUILD FAILURE',
      ].join('\n'),
      stderr: '',
      exitCode: 1,
    })
    assert.equal(mvnMulti.decision, 'replace')
    assert.match(mvnMulti.streams.stdout, /maven-test: 1 failed/)
    assert.match(mvnMulti.streams.stdout, /ModATest\.broken:12/)

    // 4. Terraform diagnostic block with bare │ separator preserves location line
    const tfErr = wasm.transform({
      filter: 'terraform-v1',
      tool: 'pwsh',
      stdout: [
        ...Array.from({ length: 8 }, (_, i) => `aws_s3_bucket.b_${i}: Refreshing state... [id=${i}]`),
        '╷',
        '│ Error: Invalid reference',
        '│',
        '│   on main.tf line 42, in resource "aws_instance" "web":',
        '│   42:   ami = var.missing',
        '╵',
      ].join('\n'),
      stderr: '',
      exitCode: 1,
    })
    assert.equal(tfErr.decision, 'replace')
    assert.match(tfErr.streams.stdout, /on main\.tf line 42/)

    // 5. Webpack 5 preserves asset bundle size lines
    const wpOut = wasm.transform({
      filter: 'web-build-v1',
      tool: 'pwsh',
      stdout: [
        'asset main.a1b2c3.js 142 KiB [emitted] (name: main)',
        'asset vendor.d4e5f6.js 512 KiB [emitted] (name: vendor)',
        'orphan modules 240 KiB [orphan] 82 modules',
        'runtime modules 2.1 KiB 6 modules',
        'cacheable modules 840 KiB 190 modules',
        'webpack 5.95.0 compiled successfully in 1840 ms',
      ].join('\n'),
      stderr: '',
      exitCode: 0,
    })
    assert.equal(wpOut.decision, 'replace')
    assert.match(wpOut.streams.stdout, /asset main\.a1b2c3\.js 142 KiB/)
    assert.match(wpOut.streams.stdout, /asset vendor\.d4e5f6\.js 512 KiB/)

    // 6. ESC followed by multibyte UTF-8 never panics WASM
    const escUtf8 = wasm.transform({
      filter: 'terminal-clean-v1',
      tool: 'pwsh',
      stdout: '\x1b中文测试\x1b🚀ok\n',
      stderr: '',
      exitCode: 0,
    })
    assert.equal(escUtf8.decision, 'replace')
    assert.equal(escUtf8.streams.stdout, '文测试ok\n')
  } finally {
    wasm.dispose()
  }
})

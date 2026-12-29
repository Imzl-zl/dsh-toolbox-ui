import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import Tools from '@deepseek-ai/dsh-tools'
import { legSkipReason } from '../test-support/host-leg.mjs'
import { CompactorAuditLog } from '../lib/compactor/audit.js'
import { DEFAULT_COMPACTOR_CONFIG } from '../lib/compactor/config.js'
import { renderForegroundText } from '../lib/compactor/post-execute.js'
import { createRecallToolManager } from '../lib/compactor/recall-tool.js'
import * as cache from '../lib/compactor/sidecar.js'

async function storeFor(t) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-recovery-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return new cache.CompactorSidecarStore({ directory })
}

async function storeWithPolicy(t, policy) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-recovery-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return new cache.CompactorSidecarStore({ directory, getPolicy: () => policy })
}

function original(stdout, stderr = '') {
  return {
    sessionId: 'a', callId: 'call', filter: 'git-diff-v1', tool: 'pwsh', exitCode: 1,
    originalStdout: stdout, originalStderr: stderr,
    originalContent: renderForegroundText({ exitCode: 1 }, stdout, stderr),
  }
}

test('Shadow preflight and active persistence share one bounded copy of both streams', async (t) => {
  const store = await storeFor(t)
  const input = original('一段日志🧭\r\n'.repeat(8000), '错误 🚨\n')
  const policy = DEFAULT_COMPACTOR_CONFIG.recall
  const saved = await store.save(input)
  const preview = cache.prepareSidecar(input, policy)
  assert.equal(saved.bytes, preview.bytes)
  const file = join(store.directory, saved.id + '.json')
  const serialized = await readFile(file, 'utf8')
  assert.equal(Buffer.byteLength(serialized), preview.bytes)
  assert.equal(serialized.split('错误 🚨').length, 2)
  const loaded = await store.load(saved.id, input.sessionId)
  for (const key of ['originalStdout', 'originalStderr', 'originalContent']) assert.equal(loaded[key], input[key])
  assert.throws(() => cache.prepareSidecar(input, { ...policy, maxEntryBytes: saved.bytes - 1 }), { code: 'sidecar-entry-too-large' })
  assert.throws(() => cache.prepareSidecar(input, { ...policy, maxTotalBytes: saved.bytes - 1 }), { code: 'sidecar-entry-too-large' })
  await assert.rejects(store.save({ ...input, sessionId: 'standalone' }), { code: 'sidecar-session-required' })
  const legacyId = callId => createHash('sha256')
    .update(`${input.sessionId}\0${callId}`).digest('hex').slice(0, 16)
  const legacyV1Id = legacyId(input.callId)
  await writeFile(join(store.directory, legacyV1Id + '.json'), JSON.stringify({
    ...input, id: legacyV1Id, savedAt: Date.now(),
  }))
  assert.equal((await store.load(legacyV1Id, input.sessionId)).originalStderr, input.originalStderr)

  const legacyV2Input = { ...input, callId: 'legacy-v2' }
  const legacyV2Id = legacyId(legacyV2Input.callId)
  const stderrMarker = '[stderr]\n'
  const stdoutEnd = input.originalStdout.length
  const stderrStart = input.originalContent.indexOf(stderrMarker, stdoutEnd) + stderrMarker.length
  await writeFile(join(store.directory, legacyV2Id + '.json'), JSON.stringify({
    ...legacyV2Input,
    version: 2,
    id: legacyV2Id,
    savedAt: Date.now(),
    stdoutEnd,
    stderrStart,
    stderrEnd: stderrStart + input.originalStderr.length,
  }))
  assert.equal((await store.load(legacyV2Id, input.sessionId)).originalStderr, input.originalStderr)
  await writeFile(file, JSON.stringify({ ...input, id: saved.id, savedAt: Date.now(), version: 999 }))
  assert.equal(await store.load(saved.id, 'a'), undefined)

  const markerCollision = { ...original('out\n', 'stderr'), callId: 'marker-collision' }
  const collision = await store.save(markerCollision)
  const restoredCollision = await store.load(collision.id, 'a')
  assert.equal(restoredCollision.originalStderr, 'stderr')
  assert.equal(restoredCollision.originalContent, markerCollision.originalContent)
})

test('repeated call ids remain independently readable after a store restart', async (t) => {
  const store = await storeFor(t)
  const first = original('first original\n')
  const second = original('second original\n')
  const savedFirst = await store.save(first)
  const savedSecond = await store.save(second)
  assert.notEqual(savedFirst.id, savedSecond.id)

  const restarted = new cache.CompactorSidecarStore({ directory: store.directory })
  assert.equal((await restarted.load(savedFirst.id, first.sessionId)).originalContent, first.originalContent)
  assert.equal((await restarted.load(savedSecond.id, second.sessionId)).originalContent, second.originalContent)
  assert.equal(await restarted.load(savedFirst.id, 'other-session'), undefined)
  assert.equal(await restarted.load(savedSecond.id, 'other-session'), undefined)
})

test('same-call-id records survive reverse completion order and concurrent store writers', async (t) => {
  const store = await storeFor(t)
  const policy = DEFAULT_COMPACTOR_CONFIG.recall
  const preparedFirst = cache.prepareSidecar(original('first\n'), policy)
  const preparedSecond = cache.prepareSidecar(original('second\n'), policy)
  assert.notEqual(preparedFirst.id, preparedSecond.id)

  await store.savePrepared(preparedSecond)
  await store.savePrepared(preparedFirst)
  assert.equal((await store.load(preparedFirst.id, 'a')).originalContent, original('first\n').originalContent)
  assert.equal((await store.load(preparedSecond.id, 'a')).originalContent, original('second\n').originalContent)

  const concurrentFirst = cache.prepareSidecar(original('concurrent first\n'), policy)
  const concurrentSecond = cache.prepareSidecar(original('concurrent second\n'), policy)
  const secondStore = new cache.CompactorSidecarStore({ directory: store.directory })
  await Promise.all([
    store.savePrepared(concurrentFirst),
    secondStore.savePrepared(concurrentSecond),
  ])
  assert.equal((await store.load(concurrentFirst.id, 'a')).originalContent, original('concurrent first\n').originalContent)
  assert.equal((await store.load(concurrentSecond.id, 'a')).originalContent, original('concurrent second\n').originalContent)
})

test('discarding one repeated-call record leaves the other independent result readable', async (t) => {
  const store = await storeFor(t)
  const first = await store.save(original('first\n'))
  const second = await store.save(original('second\n'))
  assert.notEqual(first.id, second.id)
  await store.discard(second.id)
  assert.equal((await store.load(first.id, 'a')).originalContent, original('first\n').originalContent)
  assert.equal(await store.load(second.id, 'a'), undefined)
})

test('sidecar capacity is enforced across serial writes and remains bounded after writes stop', async (t) => {
  const policy = { ...DEFAULT_COMPACTOR_CONFIG.recall, maxEntryBytes: 8_000, maxTotalBytes: 10_000 }
  const store = await storeWithPolicy(t, policy)
  const first = original('x'.repeat(6_000))
  const saved = await store.save(first)
  await assert.rejects(store.save(original('y'.repeat(6_000))), { code: 'sidecar-capacity-exceeded' })
  await assert.rejects(store.save(original('z'.repeat(6_000))), { code: 'sidecar-capacity-exceeded' })

  const usage = await store.usage()
  assert.equal(usage.count, 1)
  assert.ok(usage.totalBytes <= policy.maxTotalBytes)
  assert.equal((await store.load(saved.id, first.sessionId)).originalContent, first.originalContent)
})

test('sidecar capacity accounts for concurrent writers in the same directory', async (t) => {
  const policy = { ...DEFAULT_COMPACTOR_CONFIG.recall, maxEntryBytes: 8_000, maxTotalBytes: 10_000 }
  const store = await storeWithPolicy(t, policy)
  const secondStore = new cache.CompactorSidecarStore({ directory: store.directory, getPolicy: () => policy })
  const records = Array.from({ length: 5 }, (_, index) => original(`${index}:${'x'.repeat(3_000)}`))
  const results = await Promise.allSettled(records.map((record, index) =>
    (index % 2 === 0 ? store : secondStore).save(record)))
  const fulfilled = results.filter(result => result.status === 'fulfilled')
  const rejected = results.filter(result => result.status === 'rejected')
  assert.ok(fulfilled.length >= 1)
  assert.ok(rejected.length >= 1)
  for (const result of rejected) assert.equal(result.reason.code, 'sidecar-capacity-exceeded')

  const usage = await store.usage()
  assert.equal(usage.count, fulfilled.length)
  assert.ok(usage.totalBytes <= policy.maxTotalBytes)
  for (const result of fulfilled) {
    assert.ok(await store.load(result.value.id, 'a'))
  }
})

test('sidecar usage and clear report non-directory and deletion failures', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-recovery-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const invalidDirectory = join(directory, 'not-a-directory')
  await writeFile(invalidDirectory, 'occupied')
  const invalidStore = new cache.CompactorSidecarStore({ directory: invalidDirectory })
  await assert.rejects(invalidStore.usage(), err => err.code === 'ENOTDIR' || err.code === 'EEXIST')
  await assert.rejects(invalidStore.clear(), err => err.code === 'ENOTDIR' || err.code === 'EEXIST')

  const blocked = join(directory, 'aaaaaaaaaaaaaaaa.json')
  await mkdir(blocked)
  const store = new cache.CompactorSidecarStore({ directory })
  await assert.rejects(store.clear())
  assert.equal((await stat(blocked)).isDirectory(), true)
})

test('concurrent sidecar clears report each removed file exactly once', async (t) => {
  const store = await storeFor(t)
  await store.save(original('one record\n'))
  const secondStore = new cache.CompactorSidecarStore({ directory: store.directory })
  const [first, second] = await Promise.all([store.clear(), secondStore.clear()])
  assert.equal(first.removed + second.removed, 1)
  assert.equal((await store.usage()).count, 0)
})

test('expired lookup and clear share one lock and cleanup failures expose only an error code', async (t) => {
  const store = await storeFor(t)
  const input = original('one record\n')
  const saved = await store.save(input)
  const file = join(store.directory, saved.id + '.json')
  const record = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(file, JSON.stringify({ ...record, savedAt: 0 }))
  const secondStore = new cache.CompactorSidecarStore({ directory: store.directory })
  const [lookupResult, clearResult] = await Promise.all([
    store.lookup(saved.id, input.sessionId),
    secondStore.clear(),
  ])
  assert.equal(lookupResult.reason, 'recall-expired')
  assert.equal(Number(clearResult.removed) + Number(lookupResult.removed === true), 1)
  assert.equal((await store.usage()).count, 0)
  await assert.rejects(readFile(file, 'utf8'), err => err.code === 'ENOENT')

  const failureStore = await storeFor(t)
  const secret = 'private output content'
  const failedSaved = await failureStore.save({ ...original(secret), callId: 'cleanup-failure' })
  const failedFile = join(failureStore.directory, failedSaved.id + '.json')
  const failedRecord = JSON.parse(await readFile(failedFile, 'utf8'))
  await writeFile(failedFile, JSON.stringify({ ...failedRecord, savedAt: 0 }))
  t.mock.method(failureStore, '_removeFile', async () => {
    throw Object.assign(new Error('injected delete failure'), { code: 'EACCES' })
  })
  const failedLookup = await failureStore.lookup(failedSaved.id, 'a')
  assert.equal(failedLookup.reason, 'recall-expired')
  assert.equal(failedLookup.removed, false)
  assert.equal(failedLookup.cleanupError.code, 'EACCES')
  assert.equal((await failureStore.usage()).count, 1)
  assert.match(await readFile(failedFile, 'utf8'), /private output content/)
  await assert.rejects(failureStore.discard(failedSaved.id), err => err.code === 'EACCES')
  await assert.rejects(failureStore.clear(), err => err.code === 'EACCES')
  assert.equal((await failureStore.usage()).count, 1)
})

test('Git selectors identify the exact path and refuse collisions', () => {
  const patch = (path, plus) => `diff --git a/${path} b/${path}\n@@ -1 +1 @@\n-old\n+${plus}\n`
  const diff = original(patch('app/foo.js', 'nested') + patch('foo.js', 'root') + patch('b/a b.js', 'space'))
  assert.match(cache.selectFromSidecar(diff, 'file:foo.js').text, /\+root/)
  assert.match(cache.selectFromSidecar(diff, 'hunk:foo.js:1').text, /\+root/)
  assert.match(cache.selectFromSidecar(diff, 'hunk:b/a b.js:1').text, /\+space/)
  assert.equal(cache.selectFromSidecar(diff, 'file:oo.js').ok, false)
  assert.equal(cache.selectFromSidecar(original(diff.originalStdout.repeat(2)), 'file:foo.js').ok, false)
})

test('Node test selectors require one exact failure identity and report the available failures', () => {
  const raw = [
    '✖ failing tests:',
    '',
    'test at failure.test.mjs:2:1',
    '✖ cart checkout (0.6565ms)',
    '  Error: ONE',
    '',
    'test at failure.test.mjs:3:1',
    '✖ cart (0.0906ms)',
    '  Error: TWO',
    '',
  ].join('\n')
  const record = {
    filter: 'node-test-v1',
    originalStdout: raw,
    originalContent: raw,
  }

  const short = cache.selectFromSidecar(record, 'test:cart')
  assert.equal(short.ok, true)
  assert.match(short.text, /Error: TWO/)
  assert.equal(short.text.includes('Error: ONE'), false)

  const long = cache.selectFromSidecar(record, 'test:cart checkout')
  assert.equal(long.ok, true)
  assert.match(long.text, /Error: ONE/)
  assert.equal(long.text.includes('Error: TWO'), false)

  const missing = cache.selectFromSidecar(record, 'test:car')
  assert.equal(missing.ok, false)
  assert.equal(missing.reason, 'recall-test-not-found')
  assert.match(missing.text, /Available failures: cart checkout, cart\./)

  const duplicate = raw.replace('✖ cart (0.0906ms)', '✖ cart (0.1200ms)')
  const ambiguous = cache.selectFromSidecar({
    ...record,
    originalStdout: `${duplicate}test at other.test.mjs:3:1\n✖ cart (0.01ms)\n  Error: THREE\n`,
    originalContent: `${duplicate}test at other.test.mjs:3:1\n✖ cart (0.01ms)\n  Error: THREE\n`,
  }, 'test:cart')
  assert.equal(ambiguous.ok, false)
  assert.equal(ambiguous.reason, 'recall-ambiguous-test')
})

test('Git file and hunk selectors page the complete range before applying the recall byte limit', () => {
  const raw = [
    'diff --git a/src/big.js b/src/big.js',
    'index 1111111..2222222 100644',
    '--- a/src/big.js',
    '+++ b/src/big.js',
    '@@ -1,407 +1,407 @@',
    ...Array.from({ length: 407 }, (_, index) =>
      `+line-${String(index).padStart(3, '0')}-${'x'.repeat(36)}`),
    '',
  ].join('\n')
  const record = {
    filter: 'git-diff-v1',
    version: 3,
    originalStdout: raw,
    originalContent: raw,
  }

  const fileText = raw.replace(/\n$/, '')
  const hunkText = raw.slice(raw.indexOf('@@')).replace(/\n$/, '')
  for (const [selector, expected] of [
    ['file:src/big.js', fileText],
    ['file:#1', fileText],
    ['hunk:src/big.js:1', `[src/big.js hunk 1/1]\n${hunkText}`],
    ['hunk:#1:1', `[#1 hunk 1/1]\n${hunkText}`],
  ]) {
    let next = selector
    let restored = ''
    let pages = 0
    while (next) {
      const page = cache.selectFromSidecar(record, next)
      assert.equal(page.ok, true, selector)
      assert.ok(Buffer.byteLength(page.text) <= 16384, selector)
      assert.doesNotMatch(page.text, /truncated to 200 lines/)
      const continuation = /\n\[next: (page:\d+:.*)\]$/.exec(page.text)
      restored += continuation ? page.text.slice(0, continuation.index) : page.text
      next = continuation?.[1] ?? null
      pages += 1
      assert.ok(pages < 10, 'pagination must advance')
    }
    assert.ok(pages > 1, selector)
    assert.equal(restored, expected, selector)
  }
})

test('Git path selectors preserve leading spaces and embedded b-slash directories', () => {
  const patch = (path, plus) => `diff --git a/${path} b/${path}\n@@ -1 +1 @@\n-old\n+${plus}\n`
  const diff = original(
    patch(' foo.js', 'leading-space')
    + patch('app b/foo.js', 'embedded-marker')
    + patch('foo.js', 'root-marker')
    + patch('Foo.js', 'case-marker')
    + patch('trail.js ', 'trailing-space'),
  )
  assert.match(cache.selectFromSidecar(diff, 'file: foo.js').text, /\+leading-space/)
  assert.match(cache.selectFromSidecar(diff, 'file:app b/foo.js').text, /\+embedded-marker/)
  assert.match(cache.selectFromSidecar(diff, 'file:foo.js').text, /\+root-marker/)
  assert.match(cache.selectFromSidecar(diff, 'hunk: foo.js:1').text, /\+leading-space/)
  assert.match(cache.selectFromSidecar(diff, 'hunk:app b/foo.js:1').text, /\+embedded-marker/)
  assert.match(cache.selectFromSidecar(diff, 'hunk:foo.js:1').text, /\+root-marker/)
  assert.match(cache.selectFromSidecar(diff, 'file:Foo.js').text, /\+case-marker/)
  assert.equal(cache.selectFromSidecar(diff, 'file:foo.js').text.includes('+case-marker'), false)
  assert.match(cache.selectFromSidecar(diff, 'file:trail.js ').text, /\+trailing-space/)
  assert.match(cache.selectFromSidecar(diff, 'hunk:trail.js :1').text, /\+trailing-space/)
})

test('Git selectors preserve legacy literal hash paths and new numbered paths across restart', async (t) => {
  const store = await storeFor(t)
  const patch = (path, marker) => `diff --git a/${path} b/${path}\n@@ -1 +1 @@\n-old\n+${marker}\n`
  const raw = patch('!first', 'first-marker') + patch('#1', 'literal-hash-marker')
  const legacyInput = { ...original(raw), callId: 'legacy-v2-hash' }
  const legacyId = createHash('sha256')
    .update(`${legacyInput.sessionId}\0${legacyInput.callId}`).digest('hex').slice(0, 16)
  const stdoutEnd = legacyInput.originalStdout.length
  await writeFile(join(store.directory, legacyId + '.json'), JSON.stringify({
    ...legacyInput,
    version: 2,
    id: legacyId,
    savedAt: Date.now(),
    stdoutEnd,
    stderrStart: stdoutEnd,
    stderrEnd: stdoutEnd,
  }))
  const restartedLegacy = new cache.CompactorSidecarStore({ directory: store.directory })
  const legacyRecord = await restartedLegacy.load(legacyId, legacyInput.sessionId)
  assert.ok(legacyRecord)
  const legacyFile = cache.selectFromSidecar(legacyRecord, 'file:#1')
  assert.equal(legacyFile.ok, true)
  assert.match(legacyFile.text, /literal-hash-marker/)
  assert.equal(legacyFile.text.includes('first-marker'), false)
  const legacyHunk = cache.selectFromSidecar(legacyRecord, 'hunk:#1:1')
  assert.equal(legacyHunk.ok, true)
  assert.match(legacyHunk.text, /literal-hash-marker/)
  assert.equal(legacyHunk.text.includes('first-marker'), false)

  const saved = await store.save({ ...original(raw), callId: 'new-v3-hash' })
  const restarted = new cache.CompactorSidecarStore({ directory: store.directory })
  const currentRecord = await restarted.load(saved.id, 'a')
  assert.ok(currentRecord)
  const firstFile = cache.selectFromSidecar(currentRecord, 'file:#1')
  assert.equal(firstFile.ok, true)
  assert.match(firstFile.text, /first-marker/)
  assert.equal(firstFile.text.includes('literal-hash-marker'), false)
  const secondFile = cache.selectFromSidecar(currentRecord, 'file:#2')
  assert.equal(secondFile.ok, true)
  assert.match(secondFile.text, /literal-hash-marker/)
  assert.equal(secondFile.text.includes('first-marker'), false)
  const firstHunk = cache.selectFromSidecar(currentRecord, 'hunk:#1:1')
  assert.equal(firstHunk.ok, true)
  assert.match(firstHunk.text, /first-marker/)
  assert.equal(firstHunk.text.includes('literal-hash-marker'), false)
  const secondHunk = cache.selectFromSidecar(currentRecord, 'hunk:#2:1')
  assert.equal(secondHunk.ok, true)
  assert.match(secondHunk.text, /literal-hash-marker/)
  assert.equal(secondHunk.text.includes('first-marker'), false)
})

test('Git selectors map colored CRLF original lines to the same ranges as numbered summaries', () => {
  const color = (code, text) => `\x1b[${code}m${text}\x1b[m`
  const raw = [
    color('1', 'diff --git a/!first b/!first'),
    color('36', 'index 1111111..2222222 100644'),
    color('1', '--- a/!first'),
    color('1', '+++ b/!first'),
    color('36', '@@ -1,30 +1,30 @@'),
    color('31', '-old-first'),
    color('32', '+first-marker'),
    color('1', 'diff --git a/#1 b/#1'),
    color('36', 'index 3333333..4444444 100644'),
    color('1', '--- a/#1'),
    color('1', '+++ b/#1'),
    color('36', '@@ -1,30 +1,30 @@'),
    color('31', '-old-hash'),
    color('32', '+literal-hash-marker'),
    '',
  ].join('\r\n')
  const record = { ...original(raw), version: 3 }
  const first = cache.selectFromSidecar(record, 'hunk:#1:1')
  assert.equal(first.ok, true)
  assert.match(first.text, /first-marker/)
  assert.equal(first.text.includes('literal-hash-marker'), false)
  assert.ok(first.text.includes('\x1b['), 'recall should keep the original colored interval')
  const second = cache.selectFromSidecar(record, 'hunk:#2:1')
  assert.equal(second.ok, true)
  assert.match(second.text, /literal-hash-marker/)
  assert.equal(second.text.includes('first-marker'), false)
  const file = cache.selectFromSidecar(record, 'file:#2')
  assert.equal(file.ok, true)
  assert.match(file.text, /literal-hash-marker/)
  assert.equal(file.text.includes('first-marker'), false)
  const byPath = cache.selectFromSidecar(record, 'file:#1')
  assert.equal(byPath.ok, true)
  assert.match(byPath.text, /first-marker/)
})

test('Git commit selectors map colored CRLF blocks to their exact original text and reject ambiguous prefixes', () => {
  const color = (code, text) => `\x1b[${code}m${text}\x1b[m`
  const raw = [
    color('33', 'commit abcdef1200000000000000000000000000000001'),
    color('31', 'Author: Alice <alice@example.com>'),
    color('36', 'Date:   Mon Dec 21 19:48:45 2026 +0800'),
    '',
    color('1', '    first unique commit body'),
    color('33', 'commit abcdef1200000000000000000000000000000002'),
    color('31', 'Author: Bob <bob@example.com>'),
    color('36', 'Date:   Mon Dec 21 16:46:39 2026 +0800'),
    '',
    color('1', '    second unique commit body'),
    '',
  ].join('\r\n')
  const record = { ...original(raw), filter: 'git-log-v1', version: 3 }

  const ambiguous = cache.selectFromSidecar(record, 'commit:abcdef12')
  assert.equal(ambiguous.ok, false)
  assert.equal(ambiguous.reason, 'recall-ambiguous-commit')

  const distinguished = raw.replace('abcdef1200000000000000000000000000000002', 'bbcdef1200000000000000000000000000000002')
  const first = cache.selectFromSidecar({ ...record, originalStdout: distinguished, originalContent: distinguished }, 'commit:abcdef12')
  assert.equal(first.ok, true)
  assert.match(first.text, /first unique commit body/)
  assert.equal(first.text.includes('second unique commit body'), false)
  assert.ok(first.text.includes('\x1b['), 'recall should retain the original ANSI styling')
  assert.ok(first.text.includes('\r\n'), 'recall should retain the original CRLF line endings')
})

test('recall slices preserve trailing whitespace on the final line', () => {
  const raw = 'diff --git a/a b/a\n@@ -1 +1 @@\n-old line\n+new line  \n'
  const record = { ...original(raw), exitCode: 0, originalContent: raw }
  for (const selector of ['file:a', 'hunk:a:1', 'lines:1:4']) {
    const slice = cache.selectFromSidecar(record, selector)
    assert.equal(slice.ok, true, selector)
    assert.ok(slice.text.endsWith('+new line  '), `${selector}: ${JSON.stringify(slice.text)}`)
  }
})

test('large full recovery pages preserve UTF-8, CRLF, trailing spaces, and a missing final newline', async (t) => {
  const store = await storeFor(t)
  const raw = `${'Build step finishing     \r\n'.repeat(700)}尾部汉字🚨   `
  const input = { ...original(raw), exitCode: 0, originalContent: raw }
  const saved = await store.save(input)
  const restarted = new cache.CompactorSidecarStore({ directory: store.directory })
  const loaded = await restarted.load(saved.id, input.sessionId)
  assert.ok(loaded)
  let next = 'full'
  let restored = ''
  let pages = 0
  while (next) {
    const slice = cache.selectFromSidecar(loaded, next)
    assert.equal(slice.ok, true)
    assert.ok(Buffer.byteLength(slice.text) <= 16384, 'each recall response stays within 16 KiB')
    const continuation = /\n\[next: (page:\d+:full)\]$/.exec(slice.text)
    restored += continuation ? slice.text.slice(0, continuation.index) : slice.text
    next = continuation?.[1] ?? null
    pages += 1
    assert.ok(pages < 10)
  }
  assert.ok(pages > 1)
  assert.equal(Buffer.from(restored, 'utf8').equals(Buffer.from(raw, 'utf8')), true)
  assert.equal(restored, raw)
  const first = cache.selectFromSidecar(loaded, 'full')
  const zero = cache.selectFromSidecar(loaded, 'page:0:full')
  assert.equal(zero.ok, true)
  assert.equal(zero.text, first.text)
})

test('diagnostic file selectors compare whole paths rather than substrings', () => {
  const record = {
    ...original('app/foo.js:1:1: error A\n\n\nfoo.js:2:1: error B\n'),
    filter: 'eslint-v1',
  }
  const nested = cache.selectFromSidecar(record, 'file:app/foo.js')
  const root = cache.selectFromSidecar(record, 'file:foo.js')
  assert.equal(nested.ok, true)
  assert.match(nested.text, /app\/foo\.js:1/)
  assert.equal(nested.text.includes('foo.js:2'), false)
  assert.equal(root.ok, true)
  assert.match(root.text, /foo\.js:2/)
  assert.equal(root.text.includes('app/foo.js:1'), false)
})

test('diagnostic file selectors ignore paths mentioned only in diagnostic text', () => {
  const mentionOnly = {
    ...original('my app.js:7:4: warning while reading app.js:7:4\n'),
    filter: 'eslint-v1',
  }
  assert.equal(cache.selectFromSidecar(mentionOnly, 'file:app.js').ok, false)
  const record = {
    ...original('my app.js:7:4: warning while reading app.js:7:4\napp.js:9:2: error real diagnostic\n'),
    filter: 'eslint-v1',
  }
  const mentionedOnly = cache.selectFromSidecar(record, 'file:app.js')
  assert.equal(mentionedOnly.ok, true)
  assert.match(mentionedOnly.text, /app\.js:9:2: error real diagnostic/)
  assert.match(cache.selectFromSidecar(record, 'file:my app.js').text, /my app\.js:7:4/)
})

test('diagnostic file selectors only accept supported position fields, not code-frame path mentions', () => {
  const record = {
    ...original(
      'src/other.ts:2:1: error: bad value\n'
      + '  1 | // check at app.js:7:4\n'
      + '  2 | const value = 1\n\n',
    ),
    filter: 'eslint-v1',
  }
  assert.equal(cache.selectFromSidecar(record, 'file:app.js').ok, false)
  const other = cache.selectFromSidecar(record, 'file:src/other.ts')
  assert.equal(other.ok, true)
  assert.match(other.text, /check at app\.js:7:4/)

  const arrow = { ...original(' --> app/bad.py:3:8\n  | code\n\n'), filter: 'ruff-v1' }
  assert.equal(cache.selectFromSidecar(arrow, 'file:app/bad.py').ok, true)
  const parenthesized = {
    ...original('C:\\repo\\Program.cs(14,9): error CS1002: ; expected\n'),
    filter: 'native-build-v1',
  }
  assert.equal(cache.selectFromSidecar(parenthesized, 'file:C:/repo/Program.cs').ok, true)
  const stylish = {
    ...original('\x1b[4mC:\\repo\\src\\lintme.js\x1b[24m\n  1:7   error  no-undef\n\n'),
    filter: 'eslint-v1',
  }
  assert.equal(cache.selectFromSidecar(stylish, 'file:C:/repo/src/lintme.js').ok, true)
})

test('long UTF-8 lines can be paged without loss across all targeted recall forms', () => {
  const line = '+start' + 'abc汉字🚨'.repeat(6000) + 'end'
  const diff = original('diff --git a/test b/test\n@@ -1 +1 @@\n' + line + '\n')
  for (const selector of ['lines:3:1', 'grep:start', 'tail:2', 'file:test', 'hunk:test:1']) {
    let next = selector, joined = ''
    for (let page = 0; next && page < 10; page++) {
      const slice = cache.selectFromSidecar(diff, next)
      assert.equal(slice.ok, true)
      assert.ok(Buffer.byteLength(slice.text) <= 16384, selector)
      const continuation = /\n\[next: (page:\d+:.*)\]$/.exec(slice.text)
      next = continuation?.[1]
      joined += continuation ? slice.text.slice(0, continuation.index) : slice.text
    }
    assert.ok(joined.includes(line), selector)
  }
  assert.equal(cache.selectFromSidecar(diff, 'lines:99999:1').ok, false)
})

test('Git commit recall returns a complete 215-line block and pages oversized ANSI CRLF blocks byte-exactly', () => {
  const hash = 'a'.repeat(40)
  const smallLines = Array.from({ length: 215 }, (_, index) =>
    `  line-${String(index).padStart(3, '0')}-${'x'.repeat(18)}`)
  const smallRaw = `commit ${hash}\r\n${smallLines.join('\r\n')}\r\n`
  const small = cache.selectFromSidecar({
    ...original(smallRaw),
    filter: 'git-log-v1',
  }, `commit:${hash.slice(0, 8)}`)
  assert.equal(small.ok, true)
  assert.match(small.text, /line-214-/)
  assert.ok(Buffer.byteLength(small.text) <= 16384)

  const secondHash = 'b'.repeat(40)
  const largeLines = Array.from({ length: 220 }, (_, index) =>
    `\x1b[31mline-${String(index).padStart(3, '0')}-${'汉字🚨'.repeat(12)}\x1b[0m`)
  const largeRaw = `commit ${secondHash}\r\n${largeLines.join('\r\n')}`
  const record = { ...original(largeRaw), filter: 'git-log-v1' }
  let selector = `commit:${secondHash.slice(0, 8)}`
  let restored = ''
  let pages = 0
  while (selector) {
    const page = cache.selectFromSidecar(record, selector)
    assert.equal(page.ok, true)
    assert.ok(Buffer.byteLength(page.text) <= 16384)
    const continuation = /\n\[next: (page:\d+:.*)\]$/.exec(page.text)
    restored += continuation ? page.text.slice(0, continuation.index) : page.text
    selector = continuation?.[1]
    pages += 1
    assert.ok(pages < 10, 'paging must advance')
  }
  assert.ok(pages > 1)
  assert.equal(restored, largeRaw)
})

test('Git literal backslash paths stay distinct from separator paths for file and hunk selectors', () => {
  const literalPath = String.raw`src\demo.js`
  const diff = [
    String.raw`diff --git "a/src\\demo.js" "b/src\\demo.js"`,
    'index 1111111..2222222 100644',
    String.raw`--- "a/src\\demo.js"`,
    String.raw`+++ "b/src\\demo.js"`,
    '@@ -1 +1 @@',
    '-literal-backslash',
    '+literal-backslash-new',
    'diff --git a/src/demo.js b/src/demo.js',
    'index 3333333..4444444 100644',
    '--- a/src/demo.js',
    '+++ b/src/demo.js',
    '@@ -1 +1 @@',
    '-separator',
    '+separator-new',
    '',
  ].join('\n')
  const record = { ...original(diff), filter: 'git-diff-v1' }
  const literal = cache.selectFromSidecar(record, `file:${literalPath}`)
  const separated = cache.selectFromSidecar(record, 'file:src/demo.js')
  assert.equal(literal.ok, true)
  assert.equal(separated.ok, true)
  assert.match(literal.text, /literal-backslash-new/)
  assert.doesNotMatch(literal.text, /separator-new/)
  assert.match(separated.text, /separator-new/)
  assert.doesNotMatch(separated.text, /literal-backslash-new/)
  assert.match(cache.selectFromSidecar(record, `hunk:${literalPath}:1`).text, /literal-backslash-new/)
  assert.match(cache.selectFromSidecar(record, 'hunk:src/demo.js:1').text, /separator-new/)
  assert.equal(cache.selectFromSidecar(record, 'file:src/missing.js').ok, false)
})

test('recall registration follows active rules and unexpired cached results only', {
  skip: legSkipReason('0.3', 'native tool registry integration on 0.3'),
}, async (t) => {
  const ctx = new Context()
  const sidecar = await storeFor(t)
  const audit = new CompactorAuditLog({ filePath: join(sidecar.directory, 'audit.jsonl') })
  let filters = ['search-paths-v1', 'file-list-v1']
  let mode = 'active'
  let currentConfig = { ...DEFAULT_COMPACTOR_CONFIG, mode, filters }
  const manager = createRecallToolManager(ctx, {
    sidecar, audit, getConfig: () => currentConfig,
  })
  const syncConfig = () => {
    currentConfig = { ...DEFAULT_COMPACTOR_CONFIG, mode, filters }
    manager.sync()
  }
  t.after(async () => { manager.dispose(); await ctx.fiber.dispose() })
  await ctx.plugin(LlmRuntime)
  await ctx.plugin((await import('@deepseek-ai/dsh-session-store')).default)
  await ctx.plugin((await import('@deepseek-ai/dsh-session-data-persisted')).default)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
  await ctx.plugin(Tools)
  await ctx.plugin(await import('@deepseek-ai/dsh-tool-registry-native'))
  syncConfig()
  assert.equal(ctx.tools.get('output_recall'), undefined)
  filters = ['git-diff-v1']
  syncConfig()
  const record = original('文件\n')
  const { id } = await sidecar.save(record)
  filters = ['search-paths-v1']
  syncConfig()
  const recall = ctx.tools.get('output_recall')
  assert.ok(recall, 'a reversible-only active configuration keeps recall for an unexpired old result')
  mode = 'shadow'
  syncConfig()
  assert.ok(ctx.tools.get('output_recall'), 'shadow mode still exposes recovery for old active results')
  mode = 'active'
  syncConfig()
  const run = session => recall.execute({ id, selector: 'full' }, { agent: { session }, callId: 'read' })
  assert.equal(await run({ id: 'a' }), record.originalContent)
  assert.ok(!(await run({ id: 'b' })).includes('文件'))
  assert.ok(!(await run(undefined)).includes('文件'))
  const recordFile = join(sidecar.directory, id + '.json')
  await writeFile(recordFile, JSON.stringify({ ...JSON.parse(await readFile(recordFile, 'utf8')), savedAt: 0 }))
  assert.ok(!(await run({ id: 'a' })).includes('文件'))
  await audit.flush()
  const entries = (await readFile(audit.filePath, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(entries.map(x => x.reason), ['selector:full', 'recall-unavailable', 'recall-session-required', 'recall-expired'])
  assert.equal(entries[0].afterTokens, Math.ceil(record.originalContent.length / 4))
  assert.ok(entries[0].requestBytes > 0)
  mode = 'off'
  syncConfig()
  assert.equal(ctx.tools.get('output_recall'), undefined)
  mode = 'active'
  syncConfig()
  await sidecar.clear()
  syncConfig()
  assert.equal(ctx.tools.get('output_recall'), undefined)
  filters = ['json-toon-v1']
  syncConfig()
  assert.equal(ctx.tools.get('output_recall'), undefined, 'always-lossless TOON does not need a recall tool')
  filters = ['kubectl-v1']
  syncConfig()
  assert.ok(ctx.tools.get('output_recall'), 'ambiguous tables require the recall tool')
})

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
  await writeFile(file, JSON.stringify({ ...input, id: saved.id, savedAt: Date.now() }))
  assert.equal((await store.load(saved.id, 'a')).originalStderr, input.originalStderr)
  await writeFile(file, JSON.stringify({ ...input, id: saved.id, savedAt: Date.now(), version: 999 }))
  assert.equal(await store.load(saved.id, 'a'), undefined)

  const markerCollision = { ...original('out\n', 'stderr'), callId: 'marker-collision' }
  const collision = await store.save(markerCollision)
  const restoredCollision = await store.load(collision.id, 'a')
  assert.equal(restoredCollision.originalStderr, 'stderr')
  assert.equal(restoredCollision.originalContent, markerCollision.originalContent)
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

test('recall slices preserve trailing whitespace on the final line', () => {
  const raw = 'diff --git a/a b/a\n@@ -1 +1 @@\n-old line\n+new line  \n'
  const record = { ...original(raw), exitCode: 0, originalContent: raw }
  for (const selector of ['file:a', 'hunk:a:1', 'lines:1:4']) {
    const slice = cache.selectFromSidecar(record, selector)
    assert.equal(slice.ok, true, selector)
    assert.ok(slice.text.endsWith('+new line  '), `${selector}: ${JSON.stringify(slice.text)}`)
  }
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

test('recall registration follows active rules and unexpired cached results only', {
  skip: legSkipReason('0.3', 'native tool registry integration on 0.3'),
}, async (t) => {
  const ctx = new Context()
  const sidecar = await storeFor(t)
  const audit = new CompactorAuditLog({ filePath: join(sidecar.directory, 'audit.jsonl') })
  let filters = ['search-paths-v1', 'file-list-v1']
  let mode = 'active'
  const manager = createRecallToolManager(ctx, {
    sidecar, audit, getConfig: () => ({ ...DEFAULT_COMPACTOR_CONFIG, mode, filters }),
  })
  t.after(async () => { manager.dispose(); await ctx.fiber.dispose() })
  await ctx.plugin(LlmRuntime)
  await ctx.plugin((await import('@deepseek-ai/dsh-session-store')).default)
  await ctx.plugin((await import('@deepseek-ai/dsh-session-data-persisted')).default)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
  await ctx.plugin(Tools)
  await ctx.plugin(await import('@deepseek-ai/dsh-tool-registry-native'))
  manager.sync()
  assert.equal(ctx.tools.get('output_recall'), undefined)
  filters = ['git-diff-v1']
  manager.sync()
  const record = original('文件\n')
  const { id } = await sidecar.save(record)
  filters = ['search-paths-v1']
  manager.sync()
  const recall = ctx.tools.get('output_recall')
  assert.ok(recall, 'a reversible-only active configuration keeps recall for an unexpired old result')
  mode = 'shadow'
  manager.sync()
  assert.ok(ctx.tools.get('output_recall'), 'shadow mode still exposes recovery for old active results')
  mode = 'active'
  manager.sync()
  const run = session => recall.execute({ id, selector: 'full' }, { agent: { session }, callId: 'read' })
  assert.equal(await run({ id: 'a' }), record.originalContent)
  assert.ok(!(await run({ id: 'b' })).includes('文件'))
  assert.ok(!(await run(undefined)).includes('文件'))
  await writeFile(join(sidecar.directory, id + '.json'), JSON.stringify({ id, ...record, savedAt: 0 }))
  assert.ok(!(await run({ id: 'a' })).includes('文件'))
  await audit.flush()
  const entries = (await readFile(audit.filePath, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(entries.map(x => x.reason), ['selector:full', 'recall-unavailable', 'recall-session-required', 'recall-expired'])
  assert.equal(entries[0].afterTokens, Math.ceil(record.originalContent.length / 4))
  assert.ok(entries[0].requestBytes > 0)
  mode = 'off'
  manager.sync()
  assert.equal(ctx.tools.get('output_recall'), undefined)
  mode = 'active'
  manager.sync()
  await sidecar.clear()
  manager.sync()
  assert.equal(ctx.tools.get('output_recall'), undefined)
  filters = ['json-toon-v1']
  manager.sync()
  assert.equal(ctx.tools.get('output_recall'), undefined, 'always-lossless TOON does not need a recall tool')
  filters = ['kubectl-v1']
  manager.sync()
  assert.equal(ctx.tools.get('output_recall'), undefined, 'always-lossless tables do not need a recall tool')
})

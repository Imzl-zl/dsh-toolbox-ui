import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { skillTargetsView } from '../lib/skills-registry.js'
import { resolveSkillTarget } from '../lib/skills-file-ops.js'
import { readPatch, withPatchWrite } from '../lib/patch-store.js'

const provider = (config) => ({ options: { name: '@deepseek-ai/dsh-skill-filesystem', config } })
const include = (path) => ({ id: 'include', options: { id: 'include', name: 'cordis:include', config: { path } } })
test('all enabled filesystem providers contribute their effective roots', async () => {
  const first = provider({ includeDefaultRoots: false, customSkillDirs: [{ __jsExpr: JSON.stringify(join(tmpdir(), 'first')) }] })
  const second = provider({ includeDefaultRoots: false })
  second.fiber = { config: { includeDefaultRoots: false, customSkillDirs: [join(tmpdir(), 'second')] } }
  const { targets } = await skillTargetsView({ loader: { entries: () => [first, second] } })
  assert.deepEqual(new Set(targets.map(t => t.root)), new Set([join(tmpdir(), 'first'), join(tmpdir(), 'second')]))
})
test('official agents home expansion and blank environment fallback', async () => {
  const { targets } = await skillTargetsView({ loader: { entries: () => [provider({ agentsHome: '~/custom-agents' })] } })
  assert.equal(targets.find(t => t.source === 'user-agents').root, join(homedir(), 'custom-agents', 'skills'))
})
test('a requested project must be registered before it becomes writable', async () => {
  const ctx = { loader: { entries: () => [] }, get: () => ({ list: () => [{ path: join(tmpdir(), 'known') }] }) }
  await assert.rejects(skillTargetsView(ctx, { workspaces: [join(tmpdir(), 'unknown')] }), /registered workspace/)
  const { targets } = await skillTargetsView(ctx, { workspaces: [join(tmpdir(), 'known')] })
  assert.ok(targets.some(t => t.source === 'project-dsh'))
})
test('profile writes reject ambiguous or relative root includes', async () => {
  for (const entries of [[include('relative.yml')], [include(join(tmpdir(), 'a.yml')), include(join(tmpdir(), 'b.yml'))]]) {
    await assert.rejects(readPatch({ loader: { entries: () => entries } }), /absolute|exactly one/)
  }
})
test('derived plugin contexts serialize profile writes at their shared app root', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'profile-lock-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = {}
  let hmrActive = 0
  const hmr = { async runExclusive(fn) { assert.equal(hmrActive++, 0); try { return await fn() } finally { hmrActive-- } } }
  const make = () => ({ root, get: () => hmr, loader: { entries: () => [include(join(dir, 'boot.yml'))] } })
  const events = []
  let release
  const barrier = new Promise(r => { release = r })
  const first = withPatchWrite(make(), async () => { events.push('first'); await barrier; events.push('done') })
  const second = withPatchWrite(make(), async () => { events.push('second') })
  await new Promise(r => setTimeout(r, 40))
  release()
  await Promise.all([first, second])
  assert.deepEqual(events, ['first', 'done', 'second'])
})
test('Windows skill entry rejects streams and trailing aliases before lookup', { skip: process.platform !== 'win32' }, async () => {
  for (const entry of ['skill:stream', 'skill.', 'skill ']) {
    await assert.rejects(resolveSkillTarget({ root: tmpdir(), entry, writable: true }), /非法技能条目/)
  }
})

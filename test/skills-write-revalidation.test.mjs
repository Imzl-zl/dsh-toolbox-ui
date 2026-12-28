import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import test from 'node:test'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { pluginModuleUrl } from '../test-support/plugin-under-test.mjs'

const { SkillsManagerGateway } = await import(pluginModuleUrl('lib/index.js'))
const { setSkillEnabled, resolveSkillTarget } = await import(pluginModuleUrl('lib/skills-file-ops.js'))

const PROVIDER = '@deepseek-ai/dsh-skill-filesystem'
const SKILL_TEXT = '---\nname: race-skill\ndescription: authorization race fixture\n---\n\noriginal body\n'

async function snapshot(root) {
  const rows = []
  const walk = async (directory) => {
    const entries = await readdir(directory, { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      const path = join(directory, entry.name)
      const info = await stat(path)
      const key = relative(root, path).replace(/\\/g, '/')
      if (entry.isDirectory()) {
        rows.push({ path: key, type: 'directory' })
        await walk(path)
      } else if (entry.isFile()) {
        rows.push({
          path: key,
          type: 'file',
          mode: info.mode & 0o777,
          text: await readFile(path, 'utf8'),
        })
      }
    }
  }
  await walk(root)
  return rows
}

async function stage(t) {
  const base = await mkdtemp(join(tmpdir(), 'dsh-skill-revalidation-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const projectA = join(base, 'project-a')
  const projectB = join(base, 'project-b')
  const projectC = join(base, 'project-c')
  const dshHome = join(base, 'home', 'dsh')
  const agentsHome = join(base, 'home', 'agents')
  const bundled = join(base, 'bundled')
  const skillRootA = join(projectA, '.agents', 'skills')
  const skillRootB = join(projectB, '.agents', 'skills')
  const skillRootC = join(projectC, '.agents', 'skills')
  const globalRoot = join(agentsHome, 'skills')
  await Promise.all([
    mkdir(skillRootA, { recursive: true }),
    mkdir(skillRootB, { recursive: true }),
    mkdir(skillRootC, { recursive: true }),
    mkdir(globalRoot, { recursive: true }),
    mkdir(dshHome, { recursive: true }),
    mkdir(bundled, { recursive: true }),
  ])
  let records = [
    { id: 'workspace-a', title: 'Project A', path: projectA },
    { id: 'workspace-b', title: 'Project B', path: projectB },
    { id: 'workspace-c', title: 'Project C', path: projectC },
  ]
  const registry = {
    calls: 0,
    hook: undefined,
    list() {
      this.calls += 1
      const current = records.slice()
      this.hook?.(this.calls, this)
      return current
    },
  }
  const ctx = {
    get(name) {
      return name === 'workspaceRegistry' ? registry : undefined
    },
    loader: {
      entries: () => [{
        options: {
          name: PROVIDER,
          config: { dshHome, agentsHome, bundledSkillDir: bundled, includeDefaultRoots: true },
        },
      }],
    },
  }
  return {
    base,
    projectA,
    projectB,
    projectC,
    skillRootA,
    skillRootB,
    skillRootC,
    globalRoot,
    registry,
    ctx,
    roots: [skillRootA, skillRootB, skillRootC, globalRoot],
    setRecords(next) {
      records = next
    },
    projectTarget(project = projectA, root = join(project, '.agents', 'skills')) {
      return { source: 'project-agents', root, projectPath: project }
    },
    async snapshots() {
      return await Promise.all([skillRootA, skillRootB, skillRootC, globalRoot].map(snapshot))
    },
  }
}

async function writeBundle(root, name, text = SKILL_TEXT) {
  const directory = join(root, name)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'SKILL.md'), text)
}

function gatewayCall(ctx, method, payload) {
  return SkillsManagerGateway.prototype[method].call({ ctx }, payload)
}

test('a queued project import rechecks registration inside the lock and writes nothing after unregister', async (t) => {
  const fixture = await stage(t)
  const source = join(fixture.base, 'source-skill.md')
  await writeFile(source, SKILL_TEXT)
  const before = await fixture.snapshots()
  const lockTarget = join(await realpath(fixture.skillRootA), 'race-skill')
  let reachedBeforeLock
  const beforeLock = new Promise((resolve) => { reachedBeforeLock = resolve })
  fixture.registry.hook = (calls) => {
    if (calls === 4) reachedBeforeLock()
  }

  let releaseLock
  const lockReady = new Promise((resolve) => { releaseLock = resolve })
  const holding = withFileLock(lockTarget, () => lockReady)
  const operation = gatewayCall(fixture.ctx, 'importSkill', {
    ...fixture.projectTarget(),
    type: 'file',
    path: source,
  })
  await beforeLock
  fixture.setRecords([
    { id: 'workspace-b', title: 'Project B', path: fixture.projectB },
    { id: 'workspace-c', title: 'Project C', path: fixture.projectC },
  ])
  releaseLock()
  await holding

  await assert.rejects(operation, (error) => error?.code === 'WORKSPACE_NOT_REGISTERED')
  assert.deepEqual(await fixture.snapshots(), before)
  await assert.rejects(stat(join(fixture.skillRootA, 'race-skill.md')))
  await assert.rejects(stat(join(fixture.skillRootA, 'race-skill.lock')))
})

test('browser upload keeps rechecking through recursion and removes its temp file when authorization is lost before commit', async (t) => {
  const fixture = await stage(t)
  const before = await fixture.snapshots()
  fixture.registry.hook = (calls) => {
    if (calls === 8) {
      fixture.setRecords([
        { id: 'workspace-b', title: 'Project B', path: fixture.projectB },
        { id: 'workspace-c', title: 'Project C', path: fixture.projectC },
      ])
    }
  }

  await assert.rejects(
    gatewayCall(fixture.ctx, 'importSkill', {
      ...fixture.projectTarget(),
      content: SKILL_TEXT,
    }),
    (error) => error?.code === 'WORKSPACE_NOT_REGISTERED',
  )

  assert.deepEqual(await fixture.snapshots(), before)
  const rootEntries = await readdir(fixture.skillRootA)
  assert.equal(rootEntries.some((entry) => entry.startsWith('.dsh-import-')), false)
  await assert.rejects(stat(join(fixture.skillRootA, 'race-skill.md')))
})

test('every mutating skill RPC rechecks registration before changing the file', async (t) => {
  const fixture = await stage(t)
  const skillPath = join(fixture.skillRootA, 'race-skill', 'SKILL.md')
  await writeBundle(fixture.skillRootA, 'race-skill')
  const reference = {
    ...fixture.projectTarget(),
    entry: 'race-skill',
    kind: 'bundle',
    name: 'race-skill',
  }
  const before = await fixture.snapshots()

  for (const [method, payload] of [
    ['setEnabled', { ...reference, enabled: false }],
    ['setModelInvocable', { ...reference, modelInvocable: false }],
    ['setUserInvocable', { ...reference, userInvocable: false }],
    ['removeSkill', reference],
  ]) {
    fixture.registry.calls = 0
    fixture.setRecords([
      { id: 'workspace-a', title: 'Project A', path: fixture.projectA },
      { id: 'workspace-b', title: 'Project B', path: fixture.projectB },
      { id: 'workspace-c', title: 'Project C', path: fixture.projectC },
    ])
    fixture.registry.hook = (calls) => {
      // The entry recheck returns the last valid snapshot; the lock recheck sees the project gone.
      if (calls === 2) {
        fixture.setRecords([
          { id: 'workspace-b', title: 'Project B', path: fixture.projectB },
          { id: 'workspace-c', title: 'Project C', path: fixture.projectC },
        ])
      }
    }
    await assert.rejects(
      gatewayCall(fixture.ctx, method, payload),
      (error) => error?.code === 'WORKSPACE_NOT_REGISTERED',
      `${method} must not mutate after its target loses authorization`,
    )
    assert.deepEqual(await fixture.snapshots(), before)
  }
  assert.equal(await readFile(skillPath, 'utf8'), SKILL_TEXT)
})

test('a pre-commit recheck rejects a bundle that became a flat skill while the write waited', async (t) => {
  const fixture = await stage(t)
  const diskEntry = 'race-skill.md'
  const bundleDirectory = join(fixture.skillRootA, diskEntry)
  const bundlePath = join(bundleDirectory, 'SKILL.md')
  const flatPath = join(fixture.skillRootA, diskEntry)
  await writeBundle(fixture.skillRootA, diskEntry)
  const before = await fixture.snapshots()
  const { rmSync, writeFileSync } = await import('node:fs')
  fixture.registry.hook = (calls) => {
    if (calls === 2) {
      // Same source/root, different disk shape: path identity must reject it.
      rmSync(bundleDirectory, { recursive: true, force: true })
      writeFileSync(flatPath, SKILL_TEXT)
    }
  }

  await assert.rejects(
    gatewayCall(fixture.ctx, 'setEnabled', {
      ...fixture.projectTarget(),
      entry: diskEntry,
      kind: 'bundle',
      name: 'race-skill',
      enabled: false,
    }),
    (error) => error?.code === 'SKILL_TARGET_CHANGED' && error.changed.includes('kind'),
  )

  assert.equal(await readFile(flatPath, 'utf8'), SKILL_TEXT)
  assert.equal(before.some((rows) => rows.some((row) => row.path === `${diskEntry}/SKILL.md`)), true)
  await assert.rejects(stat(bundlePath))
})

test('a transient registry failure leaves the skill intact and the same mutation succeeds on retry', async (t) => {
  const fixture = await stage(t)
  await writeBundle(fixture.skillRootA, 'retry-skill')
  const targetPath = join(fixture.skillRootA, 'retry-skill', 'SKILL.md')
  const reference = {
    ...fixture.projectTarget(),
    entry: 'retry-skill',
    kind: 'bundle',
    name: 'retry-skill',
    enabled: false,
  }
  const before = await readFile(targetPath, 'utf8')
  fixture.registry.hook = (calls) => {
    if (calls === 3) throw new Error('temporary registry outage')
  }

  await assert.rejects(
    gatewayCall(fixture.ctx, 'setEnabled', reference),
    (error) => error?.code === 'WORKSPACE_REGISTRY_READ_FAILED',
  )
  assert.equal(await readFile(targetPath, 'utf8'), before)

  fixture.registry.calls = 0
  fixture.registry.hook = undefined
  const retried = await gatewayCall(fixture.ctx, 'setEnabled', reference)
  assert.equal(retried.changed, true)
  assert.match(await readFile(targetPath, 'utf8'), /disable-model-invocation: true/)
})

test('flat row operations and imports share the normalized canonical lock key', { timeout: 10_000 }, async (t) => {
  const fixture = await stage(t)
  const flatPath = join(fixture.skillRootA, 'flat-lock.md')
  await writeFile(flatPath, SKILL_TEXT.replace('race-skill', 'flat-lock'))
  const target = await resolveSkillTarget({
    entry: 'flat-lock.md',
    kind: 'flat',
    scope: 'project',
    root: fixture.skillRootA,
    writable: true,
  })
  const canonicalRoot = await realpath(fixture.skillRootA)
  const normalizedKey = join(canonicalRoot, 'flat-lock')
  const legacyFlatKey = join(canonicalRoot, 'flat-lock.md')

  let releaseNormalized
  let normalizedAcquired
  const normalizedGate = new Promise((resolve) => { releaseNormalized = resolve })
  const normalizedReady = new Promise((resolve) => { normalizedAcquired = resolve })
  const normalizedLock = withFileLock(normalizedKey, async () => {
    normalizedAcquired()
    await normalizedGate
  })
  await normalizedReady

  let acquireLegacy
  let releaseLegacy
  let reachedCorrelatedLock
  const legacyReady = new Promise((resolve) => { acquireLegacy = resolve })
  const legacyGate = new Promise((resolve) => { releaseLegacy = resolve })
  const correlatedLock = new Promise((resolve) => { reachedCorrelatedLock = resolve })
  let legacyLock
  const operation = setSkillEnabled(target, false, {
    recheck: async (stage) => {
      if (stage === 'enable-entry') {
        legacyLock = withFileLock(legacyFlatKey, async () => {
          acquireLegacy()
          await legacyGate
        })
        await legacyReady
      }
      if (stage === 'enable-lock') reachedCorrelatedLock()
    },
  })

  await legacyReady
  releaseNormalized()
  let timeout
  const correlated = await Promise.race([
    correlatedLock.then(() => true),
    new Promise((resolve) => { timeout = setTimeout(() => resolve(false), 2000) }),
  ])
  clearTimeout(timeout)
  releaseLegacy()
  await Promise.all([normalizedLock, legacyLock, operation])

  assert.equal(correlated, true, 'the row operation must wait on flat-lock, not flat-lock.md')
  assert.match(await readFile(flatPath, 'utf8'), /disable-model-invocation: true/)
})

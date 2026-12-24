import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { finishMatrixDirectory, prepareMatrixDirectory, resetMatrixPayload } from '../scripts/host-matrix-workspace.mjs'

const IDENTITY = {
  host: '0.3.0-rc.3',
  cordis: '4.2.1',
  loader: '1.2.1',
  include: '1.2.1',
}

async function exists(path) {
  try {
    await access(path)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

async function scratch(t) {
  const realTemp = await realpath(tmpdir())
  const root = await mkdtemp(join(realTemp, 'dsh-host-matrix-safety-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('ephemeral matrix trees use exclusive mkdtemp paths and are removed only after success', async (t) => {
  const firstReady = prepareMatrixDirectory({ install: true, identity: IDENTITY })
  const secondReady = prepareMatrixDirectory({ install: true, identity: IDENTITY })
  const [first, second] = await Promise.all([firstReady, secondReady])
  t.after(async () => {
    if (await exists(first.path)) await finishMatrixDirectory(first, { success: false })
    if (await exists(second.path)) await finishMatrixDirectory(second, { success: false })
  })

  assert.notEqual(first.path, second.path)
  assert.equal(first.external, false)
  assert.equal(first.cleanup, true)
  assert.equal(dirname(first.realPath).toLowerCase(), (await realpath(tmpdir())).toLowerCase())
  await writeFile(join(first.path, 'sentinel.txt'), 'first')
  await writeFile(join(second.path, 'sentinel.txt'), 'second')

  const retained = await finishMatrixDirectory(first, { success: false })
  assert.equal(retained.outcome, 'retained')
  assert.equal(await exists(join(first.path, 'sentinel.txt')), true)
  const removed = await finishMatrixDirectory(second, { success: true })
  assert.equal(removed.outcome, 'removed')
  assert.equal(await exists(second.path), false)
})

test('external matrix directories are retained and can only be reused by --no-install with the same host identity', async (t) => {
  const root = await scratch(t)
  const external = join(root, 'matrix')
  await mkdir(external)
  const created = await prepareMatrixDirectory({
    requestedDir: external,
    install: true,
    identity: IDENTITY,
  })
  assert.equal(created.external, true)
  assert.equal(created.cleanup, false)
  await writeFile(join(created.path, 'sentinel.txt'), 'keep')
  const retained = await finishMatrixDirectory(created, { success: true })
  assert.equal(retained.outcome, 'retained')
  assert.equal(await readFile(join(external, 'sentinel.txt'), 'utf8'), 'keep')

  await assert.rejects(
    prepareMatrixDirectory({ requestedDir: external, install: true, identity: IDENTITY }),
    /拒绝覆盖已存在的外部矩阵目录/,
  )
  await assert.rejects(
    prepareMatrixDirectory({ requestedDir: external, install: false, identity: IDENTITY }),
    /node_modules/,
  )

  await mkdir(join(external, 'node_modules'))
  const reused = await prepareMatrixDirectory({
    requestedDir: external,
    install: false,
    identity: IDENTITY,
  })
  assert.equal(reused.reused, true)
  assert.equal(reused.external, true)
  await assert.rejects(
    prepareMatrixDirectory({
      requestedDir: external,
      install: false,
      identity: IDENTITY,
    }),
    /正由另一个进程使用/,
  )
  await assert.rejects(
    prepareMatrixDirectory({
      requestedDir: external,
      install: false,
      identity: { ...IDENTITY, host: '0.3.0-rc.5' },
    }),
    /正由另一个进程使用|宿主组合不同/,
  )
  await finishMatrixDirectory(reused, { success: true })
})

test('foreign external directories are never adopted or cleared', async (t) => {
  const root = await scratch(t)
  const foreign = join(root, 'foreign')
  await mkdir(foreign)
  await writeFile(join(foreign, 'user-data.txt'), 'do not touch')

  for (const install of [true, false]) {
    await assert.rejects(
      prepareMatrixDirectory({ requestedDir: foreign, install, identity: IDENTITY }),
      install ? /拒绝覆盖已存在的外部矩阵目录/ : /缺少归属标记/,
    )
  }
  assert.equal(await readFile(join(foreign, 'user-data.txt'), 'utf8'), 'do not touch')
})

test('symlink or junction targets reject takeover and payload replacement', async (t) => {
  const root = await scratch(t)
  const outside = join(root, 'outside')
  await mkdir(outside)
  await writeFile(join(outside, 'sentinel.txt'), 'outside')
  const linked = join(root, 'linked-matrix')
  await symlink(outside, linked, process.platform === 'win32' ? 'junction' : 'dir')

  await assert.rejects(
    prepareMatrixDirectory({ requestedDir: linked, install: true, identity: IDENTITY }),
    /符号链接或 junction/,
  )
  assert.equal(await readFile(join(outside, 'sentinel.txt'), 'utf8'), 'outside')

  const owned = join(root, 'owned')
  const session = await prepareMatrixDirectory({ requestedDir: owned, install: true, identity: IDENTITY })
  await mkdir(join(owned, 'lib'))
  await symlink(outside, join(owned, 'lib', 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(resetMatrixPayload(session, ['lib']), /符号链接或 junction/)
  assert.equal(await readFile(join(outside, 'sentinel.txt'), 'utf8'), 'outside')
  await finishMatrixDirectory(session, { success: false })
})

test('cleanup refuses a tree whose ownership marker changed after creation', async (t) => {
  const session = await prepareMatrixDirectory({ install: true, identity: IDENTITY })
  t.after(() => rm(session.path, { recursive: true, force: true }))
  const markerPath = join(session.path, '.dsh-host-matrix.json')
  const marker = JSON.parse(await readFile(markerPath, 'utf8'))
  marker.token = 'replacement-token-that-does-not-belong-to-this-run'
  await writeFile(markerPath, JSON.stringify(marker))

  await assert.rejects(
    finishMatrixDirectory(session, { success: true }),
    /归属标记已变化/,
  )
  assert.equal(await exists(session.path), true)
})

test('the CLI refuses unsafe external reuse before running any host tests', async (t) => {
  const root = await scratch(t)
  const foreign = join(root, 'foreign')
  await mkdir(foreign)
  await writeFile(join(foreign, 'sentinel.txt'), 'keep')
  const script = fileURLToPath(new URL('../scripts/host-matrix.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [script, '--host', '0.3.0-rc.3', '--dir', foreign, '--no-install'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
  })
  assert.equal(result.error, undefined)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /缺少归属标记/)
  assert.equal(await readFile(join(foreign, 'sentinel.txt'), 'utf8'), 'keep')
})

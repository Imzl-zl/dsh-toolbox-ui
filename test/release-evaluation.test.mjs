import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { decodeNavigationDisplay } from '../test-support/release-evaluation/navigation-decoder.mjs'
import { createTaskOracle } from '../test-support/release-evaluation/oracles.mjs'

const manifest = JSON.parse(await readFile(new URL('../test-support/release-evaluation/manifest.json', import.meta.url), 'utf8'))
const rtkManifest = JSON.parse(await readFile(new URL('../test-support/release-evaluation/rtk-manifest.json', import.meta.url), 'utf8'))

test('release evaluation freezes the promised 45 tasks per platform and all seven operations', () => {
  const operations = new Set()
  for (const [platform, spec] of Object.entries(manifest.platforms)) {
    for (const operation of [...spec.search, ...spec.list]) operations.add(operation.id)
    const perProject = spec.search.length * manifest.queries.length + spec.list.length * 2
    assert.equal(perProject, 15, platform)
    assert.equal(perProject * manifest.projects.length, 45, platform)
  }
  assert.deepEqual([...operations].sort(), [
    'git:grep',
    'git:ls-files',
    'git:ls-tree',
    'grep:search',
    'pwsh:select-string',
    'rg:files',
    'rg:search',
  ])
  assert.equal(new Set(manifest.projects.map(project => project.commit)).size, 3)
  assert.ok(manifest.projects.every(project => project.license && project.sourceRoot && project.subdirectory))
  assert.deepEqual(
    [
      manifest.thresholds.overallIncrementalGain,
      manifest.thresholds.perPlatformIncrementalGain,
      manifest.thresholds.searchIncrementalGain,
      manifest.thresholds.listIncrementalGain,
    ],
    [0.20, 0.15, 0.10, 0.10],
  )
})

test('RTK comparison freezes at least 30 tasks across three task families', () => {
  const tasks = rtkManifest.taskGroups.reduce((count, group) => {
    const queryOrRootFactor = group.queries?.length
      ?? group.roots?.length
      ?? 1
    return count + manifest.projects.length * group.operations.length * queryOrRootFactor
  }, 0)
  assert.equal(tasks, 39)
  assert.deepEqual(
    [...new Set(rtkManifest.taskGroups.map(group => group.family))].sort(),
    ['find', 'git-log', 'grep'],
  )
  assert.ok(tasks >= rtkManifest.thresholds.minimumDistinctComparableTasks)
})

test('the independent navigation decoder restores file, search, CRLF and host suffix bytes', () => {
  const search = [
    '[search: @file sets the path until @end. Line numbers and text unchanged.]',
    '@file src/a.py',
    '1:def alpha():',
    '@end',
    '@file src/b.py',
    '2:def beta():',
    '@end',
    '[exit code: 0]',
  ].join('\r\n')
  assert.equal(
    decodeNavigationDisplay(search),
    [
      'src/a.py:1:def alpha():',
      'src/b.py:2:def beta():',
      '[exit code: 0]',
    ].join('\r\n'),
  )
  const files = [
    '[paths: @dir sets the directory prefix until @end. Order unchanged.]',
    '@dir src/',
    'modules/payments/a/index.ts',
    'modules/payments/b/index.ts',
    '@end',
  ].join('\n')
  assert.equal(
    decodeNavigationDisplay(files),
    [
      'src/modules/payments/a/index.ts',
      'src/modules/payments/b/index.ts',
    ].join('\n'),
  )
  const compactSearch = [
    '[search: @file path:line; @dir prefix+suffix; @end resets]',
    '@dir src/features/',
    '> module-01\\index.ts:3:needle',
    '  module-02\\index.ts:4:context',
    '@end',
    '[exit code: 0]',
  ].join('\r\n')
  assert.equal(
    decodeNavigationDisplay(compactSearch),
    [
      '> src/features/module-01\\index.ts:3:needle',
      '  src/features/module-02\\index.ts:4:context',
      '[exit code: 0]',
    ].join('\r\n'),
  )
})

test('release oracles follow the frozen CLI semantics for Select-String and rg --files', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-release-oracle-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'pkg'), { recursive: true })
  await writeFile(join(root, 'pkg', 'a.go'), 'func Alpha() {}\nFunc Beta() {}\nother\n')
  await writeFile(join(root, 'pkg', 'b.go'), 'func Gamma() {}\n')
  await writeFile(join(root, 'pkg', '.gitignore'), '*.tmp\n')

  const selectOracle = await createTaskOracle(root, {
    kind: 'search',
    operation: 'pwsh:select-string',
    path: 'pkg',
    pattern: 'func ',
  })
  assert.equal(selectOracle.expected.length, 3, 'Select-String matches lines case-insensitively')

  const filesOracle = await createTaskOracle(root, {
    kind: 'files',
    operation: 'rg:files',
    path: 'pkg',
  })
  assert.deepEqual(filesOracle.expected, ['pkg/a.go', 'pkg/b.go'], 'rg --files skips hidden files')
})

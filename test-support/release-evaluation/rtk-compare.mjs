#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { extractNpmTarball } from '../../scripts/npm-tarball.mjs'
import { commandFor } from './commands.mjs'
import { createNativeShellRunner } from './native-shell.mjs'
import { decodeNavigationDisplay } from './navigation-decoder.mjs'
import { createTaskOracle, parseToolAnswer, verifyToolAnswer } from './oracles.mjs'
import { verifySnapshot } from './snapshots.mjs'
import { createVersionAdapter } from './version-adapter.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')
const MAIN_MANIFEST = join(HERE, 'manifest.json')
const RTK_MANIFEST = join(HERE, 'rtk-manifest.json')
const require = createRequire(import.meta.url)

function usage() {
  return [
    'Usage: node test-support/release-evaluation/rtk-compare.mjs --snapshots <dir> --output <dir>',
    '  (--candidate-root <root> | --candidate-artifact <tgz>) [--platform win32|linux|darwin]',
  ].join('\n')
}

function parseArgs(argv) {
  const args = { platform: process.platform }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '--snapshots') args.snapshots = argv[++index]
    else if (token === '--candidate-root') args.candidateRoot = argv[++index]
    else if (token === '--candidate-artifact') args.candidateArtifact = argv[++index]
    else if (token === '--output') args.output = argv[++index]
    else if (token === '--platform') args.platform = argv[++index]
    else if (token === '--help' || token === '-h') args.help = true
    else throw new Error(`unknown argument: ${token}`)
  }
  return args
}

async function pathExists(path) {
  try {
    return (await readdir(path)).length >= 0
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

function runChecked(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr || result.stdout}`)
  return result.stdout
}

function normalized(path) {
  return path.replaceAll('\\', '/')
}

function taskSpecs(mainManifest, rtkManifest, platform) {
  const platformOps = mainManifest.platforms[platform]
  if (!platformOps) throw new Error(`platform missing from main manifest: ${platform}`)
  const operations = new Map([
    ...platformOps.search.map(operation => [operation.id, operation]),
    ...platformOps.list.map(operation => [operation.id, operation]),
  ])
  operations.set('git:log', { id: 'git:log', templateId: 'git:log', filter: 'git-log-v1' })
  const queries = new Map(mainManifest.queries.map(query => [query.id, query]))
  const tasks = []
  for (const group of rtkManifest.taskGroups) {
    for (const project of mainManifest.projects) {
      for (const operationId of group.operations) {
        const operation = operations.get(operationId)
        if (!operation) continue
        if (group.queries) {
          for (const queryId of group.queries) {
            const query = queries.get(queryId)
            const task = {
              id: `rtk/${group.id}/${project.id}/${operation.id}/${queryId}`,
              group: group.id,
              family: group.family,
              rtkFilter: group.rtkFilter,
              question: group.question,
              project: project.id,
              snapshotDirectory: project.snapshotDirectory,
              platform,
              shellTool: platformOps.shellTool,
              kind: 'search',
              operation: operation.id,
              templateId: operation.templateId,
              filter: operation.filter,
              pattern: query.pattern ?? project.dominantPattern,
              path: project.sourceRoot,
            }
            tasks.push({ ...task, command: commandFor(task) })
          }
          continue
        }
        if (group.roots) {
          for (const rootKey of group.roots) {
            const task = {
              id: `rtk/${group.id}/${project.id}/${operation.id}/${rootKey}`,
              group: group.id,
              family: group.family,
              rtkFilter: group.rtkFilter,
              question: group.question,
              project: project.id,
              snapshotDirectory: project.snapshotDirectory,
              platform,
              shellTool: platformOps.shellTool,
              kind: 'files',
              operation: operation.id,
              templateId: operation.templateId,
              filter: operation.filter,
              pattern: null,
              path: project[rootKey],
            }
            tasks.push({ ...task, command: commandFor(task) })
          }
          continue
        }
        const task = {
          id: `rtk/${group.id}/${project.id}/${operation.id}`,
          group: group.id,
          family: group.family,
          rtkFilter: group.rtkFilter,
          question: group.question,
          project: project.id,
          snapshotDirectory: project.snapshotDirectory,
          platform,
          shellTool: platformOps.shellTool,
          kind: 'log',
          operation: operation.id,
          templateId: operation.templateId,
          filter: operation.filter,
          pattern: null,
          path: null,
        }
        tasks.push({ ...task, command: commandFor(task) })
      }
    }
  }
  return tasks
}

function parseRtkGrep(text) {
  const facts = []
  let path = null
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/\r$/, '')
    const header = line.match(/^\[file\]\s+(.+?)(?:\s+\(\d+\))?:\s*$/)
    if (header) {
      path = normalized(header[1])
      continue
    }
    const numbered = line.match(/^\s*(\d+):\s?(.*)$/)
    if (path && numbered) {
      facts.push({ path, line: Number(numbered[1]), text: numbered[2] })
      continue
    }
    const plain = line.match(/^(.+?):(\d+):(.*)$/)
    if (plain) {
      facts.push({
        path: normalized(plain[1]),
        line: Number(plain[2]),
        text: plain[3],
      })
    }
  }
  return facts
}

function parseRtkFind(text) {
  const paths = []
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    if (/^\d+\s+files?\s+in\s+.+\s+dirs?:\s*$/i.test(line)) continue
    if (/^\.\/\s*\(\d+\)\s*$/.test(line)) continue
    if (/^\+\d+$/.test(line)) continue
    if (line.endsWith(':')) continue
    const cleaned = line.startsWith('./') ? line.slice(2) : line
    if (cleaned === '.') continue
    if (!cleaned.includes('/') && !cleaned.includes('\\') && !cleaned.includes('.')) continue
    paths.push(normalized(cleaned))
  }
  return paths
}

function answerFor(task, oracle) {
  if (task.kind === 'search') {
    const first = oracle.expected[0] ?? null
    return {
      kind: task.question === 'all-facts' ? 'all-facts' : first === null ? 'no-match' : 'first-fact',
      first,
    }
  }
  if (task.kind === 'files') {
    return {
      kind: task.question === 'all-files' ? 'all-files' : oracle.expected[0] ? 'first-file' : 'no-match',
      first: oracle.expected[0] ?? null,
    }
  }
  return {
    kind: 'latest-commit',
    hash: task.latestHash,
    subject: task.latestSubject,
  }
}

function visit(answer, actual, oracle) {
  if (answer.kind === 'no-match') {
    return (actual.search?.length ?? actual.files?.length ?? 0) === 0
  }
  if (answer.kind === 'first-fact') {
    const key = `${answer.first.path}\u0000${answer.first.line}\u0000${answer.first.text}`
    return actual.search.some(fact => `${fact.path}\u0000${fact.line}\u0000${fact.text}` === key)
  }
  if (answer.kind === 'all-facts') {
    const expected = oracle.expected.map(fact => `${fact.path}\u0000${fact.line}\u0000${fact.text}`).sort()
    const observed = actual.search.map(fact => `${fact.path}\u0000${fact.line}\u0000${fact.text}`).sort()
    return expected.length === observed.length && expected.every((value, index) => value === observed[index])
  }
  if (answer.kind === 'first-file') return actual.files.includes(answer.first)
  if (answer.kind === 'all-files') {
    const expected = [...oracle.expected].sort()
    const observed = [...actual.files].sort()
    return expected.length === observed.length && expected.every((value, index) => value === observed[index])
  }
  if (answer.kind === 'latest-commit') {
    const short = answer.hash.slice(0, 7)
    return actual.text.includes(short) && actual.text.includes(answer.subject)
  }
  throw new Error(`unknown question kind: ${answer.kind}`)
}

function resultForText(text) {
  return { text }
}

function parseRtkActual(task, text) {
  if (task.kind === 'search') return { search: parseRtkGrep(text), files: [], text }
  if (task.kind === 'files') return { search: [], files: parseRtkFind(text), text }
  return { search: [], files: [], text }
}

function parseCandidateActual(task, rawAnswer, text) {
  if (task.kind === 'search') return { search: rawAnswer.search, files: [], text }
  if (task.kind === 'files') return { search: [], files: rawAnswer.files, text }
  return { search: [], files: [], text }
}

function rawAnswerFor(task, oracle, stdout) {
  if (task.kind === 'search') {
    return { search: parseToolAnswer({ ...task, kind: 'search' }, stdout).values, files: [] }
  }
  if (task.kind === 'files') {
    return { search: [], files: parseToolAnswer({ ...task, kind: 'files' }, stdout).values }
  }
  return { search: [], files: [] }
}

function summarize(rows) {
  const rtkValid = rows.filter(row => row.rtkValid).length
  const candidateValid = rows.filter(row => row.candidateValid).length
  const bothValid = rows.filter(row => row.rtkValid && row.candidateValid).length
  return {
    tasks: rows.length,
    rtkValid,
    candidateValid,
    bothValid,
    candidateOnly: rows.filter(row => row.candidateValid && !row.rtkValid).length,
    rtkOnly: rows.filter(row => row.rtkValid && !row.candidateValid).length,
    bothFailed: rows.filter(row => !row.rtkValid && !row.candidateValid).length,
    relativeCoverage: rtkValid === 0 ? null : bothValid / rtkValid,
  }
}

function aggregateBy(rows, key) {
  const groups = new Map()
  for (const row of rows) {
    const name = row[key]
    if (!groups.has(name)) groups.set(name, [])
    groups.get(name).push(row)
  }
  return Object.fromEntries([...groups.entries()].map(([name, list]) => [name, summarize(list)]))
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    process.stdout.write(`${usage()}\n`)
    return
  }
  if (!args.snapshots || !args.output || Boolean(args.candidateRoot) === Boolean(args.candidateArtifact)) {
    throw new Error(usage())
  }
  const [mainManifest, rtkManifest] = await Promise.all([
    readFile(MAIN_MANIFEST, 'utf8').then(JSON.parse),
    readFile(RTK_MANIFEST, 'utf8').then(JSON.parse),
  ])
  const rtkVersion = runChecked('rtk', ['--version']).trim()
  if (!new RegExp(`^rtk ${rtkManifest.reference.version.replaceAll('.', '\\.')}(?:\\s|$)`).test(rtkVersion)) {
    throw new Error(`RTK version mismatch: got ${rtkVersion}, expected ${rtkManifest.reference.version}`)
  }
  const output = resolve(args.output)
  if (await pathExists(output)) throw new Error(`output directory must be new: ${output}`)
  await mkdir(output, { recursive: true })
  const snapshots = resolve(args.snapshots)
  const roots = new Map()
  const snapshotRecords = new Map()
  for (const project of mainManifest.projects) {
    const snapshot = verifySnapshot(project, snapshots)
    snapshotRecords.set(project.id, snapshot)
    roots.set(project.id, snapshot.root)
  }
  let candidateRoot
  let artifactSHA256 = null
  if (args.candidateArtifact) {
    const artifact = resolve(args.candidateArtifact)
    artifactSHA256 = createHash('sha256').update(await readFile(artifact)).digest('hex')
    candidateRoot = await extractNpmTarball(artifact, join(output, 'candidate-package'))
  } else {
    candidateRoot = resolve(args.candidateRoot)
  }
  const hostVersion = require('@deepseek-ai/dsh-tools/package.json').version
  const postModule = await import(pathToFileURL(join(candidateRoot, 'lib', 'compactor', 'post-execute.js')).href)
  if (typeof postModule.renderForegroundText !== 'function') {
    throw new Error('candidate does not export renderForegroundText')
  }
  const candidateFilters = (await import(pathToFileURL(join(candidateRoot, 'lib', 'compactor', 'registry.js')).href)).SUPPORTED_FILTERS
  const navAdapter = await createVersionAdapter({
    root: candidateRoot,
    label: 'rtk-candidate-navigation',
    mode: 'active',
    filters: candidateFilters,
    admissionContext: { platform: args.platform, hostVersion },
  })
  const sidecarDirectory = join(output, 'sidecar')
  const lossyAdapter = await createVersionAdapter({
    root: candidateRoot,
    label: 'rtk-candidate-lossy',
    mode: 'active',
    filters: candidateFilters,
    admissionContext: { platform: args.platform, hostVersion },
    recallEnabled: true,
    sidecarDirectory,
  })
  const specs = taskSpecs(mainManifest, rtkManifest, args.platform)
  const rows = []
  try {
    for (const project of mainManifest.projects) {
      const projectRoot = roots.get(project.id)
      const runner = await createNativeShellRunner({
        platform: args.platform,
        cwd: projectRoot,
        maxOutputBytes: mainManifest.outputBudgetBytes,
        timeoutMs: mainManifest.timeoutMs,
      })
      try {
        for (const rawTask of specs.filter(task => task.project === project.id)) {
          const task = { ...rawTask }
          let oracle
          if (task.kind === 'log') {
            const [hash, subject] = runChecked(
              'git',
              ['log', '-n', '1', '--format=%H%x00%s'],
              { cwd: projectRoot },
            ).trim().split('\0')
            task.latestHash = hash
            task.latestSubject = subject
            oracle = { expected: [{ hash, subject }], digest: null }
          } else {
            oracle = await createTaskOracle(projectRoot, task)
          }
          const capture = await runner.capture(task.command)
          const stdout = typeof capture.result.value?.stdout?.text === 'string'
            ? capture.result.value.stdout.text
            : ''
          const originalDisplay = capture.decision.content?.[0]?.text ?? ''
          const rawAnswer = rawAnswerFor(task, oracle, stdout)
          const answer = answerFor(task, oracle)
          const adapter = task.kind === 'log' ? lossyAdapter : navAdapter
          const candidateRun = await adapter.run(capture)
          const changed = candidateRun.display !== originalDisplay
          const candidateDecodeExact = task.kind === 'log'
            ? true
            : !changed || decodeNavigationDisplay(candidateRun.display) === originalDisplay
          const candidateActual = parseCandidateActual(task, rawAnswer, candidateRun.display)
          const candidateCorrect = candidateDecodeExact
            && (task.kind === 'log'
              ? visit(answer, resultForText(candidateActual.text), oracle)
              : visit(answer, candidateActual, oracle))
          const candidateBytes = Buffer.byteLength(candidateRun.display, 'utf8')
          const originalBytes = Buffer.byteLength(originalDisplay, 'utf8')
          const candidateValid = candidateCorrect && candidateBytes < originalBytes

          const rtkPipe = spawnSync('rtk', ['pipe', '-f', task.rtkFilter], {
            input: stdout,
            encoding: 'utf8',
            maxBuffer: 32 * 1024 * 1024,
          })
          if (rtkPipe.error) throw rtkPipe.error
          const rtkText = rtkPipe.stdout ?? ''
          const rtkValue = structuredClone(capture.result.value)
          if (rtkValue?.stdout && typeof rtkValue.stdout === 'object') {
            rtkValue.stdout.text = rtkText
            rtkValue.stdout.truncated = false
          }
          if (rtkPipe.stderr) {
            if (rtkValue?.stderr && typeof rtkValue.stderr === 'object') {
              const prior = typeof rtkValue.stderr.text === 'string' ? rtkValue.stderr.text : ''
              rtkValue.stderr.text = prior.length > 0 ? `${prior}\n${rtkPipe.stderr}` : rtkPipe.stderr
              rtkValue.stderr.truncated = false
            }
          }
          const rtkDisplay = postModule.renderForegroundText(
            rtkValue,
            rtkValue?.stdout?.text ?? rtkText,
            rtkValue?.stderr?.text ?? '',
          )
          const rtkActual = parseRtkActual(task, rtkDisplay)
          const rtkCorrect = rtkPipe.status === 0 && visit(answer, rtkActual, oracle)
          const rtkBytes = Buffer.byteLength(rtkDisplay, 'utf8')
          const rtkValid = rtkCorrect && rtkBytes < originalBytes
          rows.push({
            id: task.id,
            project: task.project,
            family: task.family,
            operation: task.operation,
            question: answer.kind,
            originalBytes,
            candidateBytes,
            rtkBytes,
            candidateChanged: changed,
            candidateCorrect,
            rtkCorrect,
            candidateValid,
            rtkValid,
            candidateFilter: candidateRun.audit?.adoptedFilter ?? null,
            candidateReason: candidateRun.audit?.reason ?? null,
            rtkExit: rtkPipe.status,
          })
        }
      } finally {
        await runner.close()
      }
    }
  } finally {
    navAdapter.dispose()
    lossyAdapter.dispose()
  }
  const summary = summarize(rows)
  const byFamily = aggregateBy(rows, 'family')
  const byProject = aggregateBy(rows, 'project')
  const gates = {
    comparableTasks: rows.length >= rtkManifest.thresholds.minimumDistinctComparableTasks,
    enoughRtkSuccesses: summary.rtkValid >= rtkManifest.thresholds.minimumRtkSuccessfulTasks,
    relativeCoverage: summary.relativeCoverage !== null
      && summary.relativeCoverage >= rtkManifest.thresholds.relativeCoverage,
    desiredRelativeCoverage: summary.relativeCoverage !== null
      && summary.relativeCoverage >= rtkManifest.thresholds.desiredRelativeCoverage,
  }
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    environment: {
      platform: args.platform,
      node: process.version,
      hostVersion,
      rtkVersion,
      candidateRoot,
      candidatePackageVersion: (await readFile(join(candidateRoot, 'package.json'), 'utf8').then(JSON.parse).catch(() => null))?.version ?? null,
      artifactSHA256,
      snapshots: mainManifest.projects.map(project => snapshotRecords.get(project.id)),
    },
    thresholds: rtkManifest.thresholds,
    summary,
    byFamily,
    byProject,
    gates,
    tasks: rows,
  }
  await writeFile(join(output, 'rtk-report.json'), `${JSON.stringify(report, null, 2)}\n`)
  const percent = value => value === null ? 'n/a' : `${(value * 100).toFixed(2)}%`
  const markdown = [
    `# RTK fixed comparison — ${args.platform}`,
    '',
    `- Reference: ${rtkVersion}`,
    `- Candidate: ${candidateRoot}`,
    `- Comparable tasks: ${rows.length}`,
    `- Valid successes: RTK ${summary.rtkValid}, candidate ${summary.candidateValid}, both ${summary.bothValid}`,
    `- Relative coverage (both / RTK): ${percent(summary.relativeCoverage)}`,
    `- Candidate-only: ${summary.candidateOnly}; RTK-only: ${summary.rtkOnly}; both failed: ${summary.bothFailed}`,
    `- Gates: comparable=${gates.comparableTasks}, enough RTK successes=${gates.enoughRtkSuccesses}, ≥70%=${gates.relativeCoverage}, desired ≥80%=${gates.desiredRelativeCoverage}`,
    '',
    '| Family | Tasks | RTK valid | Candidate valid | Both | Relative coverage |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
    ...Object.entries(byFamily).map(([name, value]) => `| ${name} | ${value.tasks} | ${value.rtkValid} | ${value.candidateValid} | ${value.bothValid} | ${percent(value.relativeCoverage)} |`),
    '',
    'A valid success requires the fixed answer to be present in the tool output and its displayed bytes to be strictly lower than the original host display. Unresolved recall targets are counted as failures; no recall call was performed on the candidate side in this report.',
    '',
  ].join('\n')
  await writeFile(join(output, 'rtk-report.md'), markdown)
  process.stdout.write(`${join(output, 'rtk-report.md')}\n`)
  if (!gates.comparableTasks || !gates.enoughRtkSuccesses || !gates.relativeCoverage) process.exitCode = 1
}

main().catch(error => {
  process.stderr.write(`${error?.stack ?? error}\n`)
  process.exitCode = 1
})

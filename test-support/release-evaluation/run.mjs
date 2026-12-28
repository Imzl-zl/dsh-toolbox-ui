#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractNpmTarball } from '../../scripts/npm-tarball.mjs'
import { commandFor } from './commands.mjs'
import { createNativeShellRunner } from './native-shell.mjs'
import { decodeNavigationDisplay } from './navigation-decoder.mjs'
import { createTaskOracle, verifyToolAnswer } from './oracles.mjs'
import { verifySnapshot } from './snapshots.mjs'
import { createVersionAdapter } from './version-adapter.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')
const MANIFEST_PATH = join(HERE, 'manifest.json')
const require = createRequire(import.meta.url)

function parseArgs(argv) {
  const args = {
    platform: process.platform,
    perfRepeats: 1,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '--snapshots') args.snapshots = argv[++index]
    else if (token === '--baseline-root') args.baselineRoot = argv[++index]
    else if (token === '--candidate-root') args.candidateRoot = argv[++index]
    else if (token === '--candidate-artifact') args.candidateArtifact = argv[++index]
    else if (token === '--output') args.output = argv[++index]
    else if (token === '--platform') args.platform = argv[++index]
    else if (token === '--perf-repeats') args.perfRepeats = Number.parseInt(argv[++index], 10)
    else if (token === '--help' || token === '-h') args.help = true
    else throw new Error(`unknown argument: ${token}`)
  }
  return args
}

function usage() {
  return [
    'Usage:',
    '  node test-support/release-evaluation/run.mjs --snapshots <dir> --output <dir> \\',
    '    [--baseline-root <v2.3.0-lib-root>] [--candidate-root <root> | --candidate-artifact <tgz>] \\',
    '    [--platform win32|linux|darwin] [--perf-repeats <n>]',
    '',
    'If --baseline-root is omitted, lib/compactor is extracted from the manifest baseline commit',
    'with `git archive` into the isolated output directory.',
  ].join('\n')
}

async function sha256File(path) {
  const bytes = await readFile(path)
  return createHash('sha256').update(bytes).digest('hex')
}

function runChecked(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed (${result.status}):\n${result.stderr || result.stdout}`)
  }
  return result.stdout
}

async function extractBaseline(output, manifest) {
  const archive = join(output, 'baseline-lib-compactor.tar')
  const root = join(output, 'baseline')
  await mkdir(root, { recursive: true })
  runChecked('git', [
    'archive', '--format=tar', `--output=${archive}`, manifest.baseline.commit, 'lib',
  ], { cwd: REPO_ROOT })
  runChecked('tar', ['-xf', archive, '-C', root], { cwd: REPO_ROOT })
  // The baseline compactor imports sibling lib modules as well as yaml, zod and
  // @deepseek-ai/*. Resolve those from the same installed dependency tree as the
  // candidate instead of failing module resolution outside the repo.
  await symlink(
    join(REPO_ROOT, 'node_modules'),
    join(root, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  return root
}

async function directoryEmpty(path) {
  try {
    return (await readdir(path)).length === 0
  } catch (error) {
    if (error?.code === 'ENOENT') return true
    throw error
  }
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

function expandTasks(manifest, platform) {
  const platformOps = manifest.platforms[platform]
  if (!platformOps) throw new Error(`platform not present in frozen manifest: ${platform}`)
  const tasks = []
  for (const project of manifest.projects) {
    for (const operation of platformOps.search) {
      for (const query of manifest.queries) {
        const pattern = query.pattern ?? project.dominantPattern
        const task = {
          id: `${project.id}/${platform}/${operation.id}/${query.id}`,
          project: project.id,
          snapshotDirectory: project.snapshotDirectory,
          platform,
          shellTool: platformOps.shellTool,
          kind: 'search',
          family: 'search',
          operation: operation.id,
          templateId: operation.templateId,
          filter: operation.filter,
          query: query.id,
          pattern,
          path: project.sourceRoot,
        }
        tasks.push({ ...task, command: commandFor(task) })
      }
    }
    for (const operation of platformOps.list) {
      for (const [slot, taskPath] of [['source', project.sourceRoot], ['subdirectory', project.subdirectory]]) {
        const task = {
          id: `${project.id}/${platform}/${operation.id}/${slot}`,
          project: project.id,
          snapshotDirectory: project.snapshotDirectory,
          platform,
          shellTool: platformOps.shellTool,
          kind: 'files',
          family: 'list',
          operation: operation.id,
          templateId: operation.templateId,
          filter: operation.filter,
          query: slot,
          pattern: null,
          path: taskPath,
        }
        tasks.push({ ...task, command: commandFor(task) })
      }
    }
  }
  return tasks
}

function byteLength(value) {
  return Buffer.byteLength(value, 'utf8')
}

function nearestRank(values, percentile) {
  if (values.length === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.max(0, Math.ceil(percentile * sorted.length) - 1)
  return sorted[index]
}

function summarize(rows) {
  const baselineBytes = rows.reduce((sum, row) => sum + row.baselineBytes, 0)
  const candidateBytes = rows.reduce((sum, row) => sum + row.candidateBytes, 0)
  const shadowBytes = rows.reduce((sum, row) => sum + row.shadowPredictedBytes, 0)
  const savedBytes = baselineBytes - candidateBytes
  return {
    tasks: rows.length,
    baselineBytes,
    candidateBytes,
    shadowPredictedBytes: shadowBytes,
    savedBytes,
    incrementalGain: baselineBytes === 0 ? null : savedBytes / baselineBytes,
    shadowIncrementalGain: baselineBytes === 0 ? null : (baselineBytes - shadowBytes) / baselineBytes,
    adopted: rows.filter(row => row.adopted).length,
    shadowChanged: rows.filter(row => row.shadowChanged).length,
    exactReconstructionFailures: rows.filter(row => row.adopted && !row.decodeExact).length,
    factRegressions: rows.filter(row => row.factRegression).length,
    baselineIncompleteTasks: rows.filter(row => !row.baselineAnswerComplete).length,
  }
}

function groupSummary(rows, key) {
  const groups = new Map()
  for (const row of rows) {
    const value = row[key]
    const list = groups.get(value) ?? []
    list.push(row)
    groups.set(value, list)
  }
  return Object.fromEntries([...groups.entries()].map(([name, list]) => [name, summarize(list)]))
}

function percent(value) {
  return value === null || value === undefined ? 'n/a' : `${(value * 100).toFixed(2)}%`
}

function markdownReport(report) {
  const lines = [
    `# Release navigation evaluation — ${report.environment.platform}`,
    '',
    `- Baseline: ${report.environment.baseline.tag} (${report.environment.baseline.commit})`,
    `- Candidate: ${report.environment.candidate.root}`,
    `- Host: DSH ${report.environment.hostVersion}, Node ${report.environment.node}`,
    `- Output budget: ${report.environment.outputBudgetBytes} bytes; performance repeats: ${report.environment.perfRepeats}`,
    '',
    '## Aggregate',
    '',
    '| Slice | Tasks | Baseline B | Candidate B | Saved B | Actual gain | Shadow B | Shadow gain | Adopted |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ]
  const rows = [
    ['All', report.summary],
    ...Object.entries(report.byFamily).map(([name, value]) => [`Family: ${name}`, value]),
    ...Object.entries(report.byProject).map(([name, value]) => [`Project: ${name}`, value]),
  ]
  for (const [name, value] of rows) {
    lines.push(`| ${name} | ${value.tasks} | ${value.baselineBytes} | ${value.candidateBytes} | ${value.savedBytes} | ${percent(value.incrementalGain)} | ${value.shadowPredictedBytes} | ${percent(value.shadowIncrementalGain)} | ${value.adopted} |`)
  }
  lines.push(
    '',
    '## Gates',
    '',
    `- Overall incremental gain ≥ 20%: **${report.gates.overallGain ? 'pass' : 'fail'}** (${percent(report.summary.incrementalGain)})`,
    `- Platform incremental gain ≥ 15%: **${report.gates.platformGain ? 'pass' : 'fail'}**`,
    `- Search incremental gain ≥ 10%: **${report.gates.searchGain ? 'pass' : 'fail'}** (${percent(report.byFamily.search?.incrementalGain)})`,
    `- List incremental gain ≥ 10%: **${report.gates.listGain ? 'pass' : 'fail'}** (${percent(report.byFamily.list?.incrementalGain)})`,
    `- Positive projects ≥ 2: **${report.gates.positiveProjects ? 'pass' : 'fail'}** (${report.environment.positiveProjects})`,
    `- Byte-exact adopted navigation: **${report.gates.exact ? 'pass' : 'fail'}**`,
    `- Baseline tool answers complete: **${report.gates.baselineFactsComplete ? 'pass' : 'fail'}**`,
    `- No added fact error: **${report.gates.facts ? 'pass' : 'fail'}**`,
    `- Hot-path p95 delta ≤ 5 ms: **${report.gates.performance}** (${report.performance.hotPathAddedP95Ms === null ? 'insufficient samples' : `${report.performance.hotPathAddedP95Ms.toFixed(2)} ms`})`,
    '',
    '## Failures And Bypasses',
    '',
  )
  const interesting = report.tasks.filter(row => !row.adopted || !row.decodeExact || row.factRegression)
  if (interesting.length === 0) lines.push('None.')
  else {
    lines.push('| Task | Baseline B | Candidate B | Reason | Exact | Fact regression |', '| --- | ---: | ---: | --- | --- | --- |')
    for (const row of interesting) {
      lines.push(`| ${row.id} | ${row.baselineBytes} | ${row.candidateBytes} | ${row.reason ?? ''} | ${row.decodeExact} | ${row.factRegression} |`)
    }
  }
  lines.push(
    '',
    'This run covers one platform. A release verdict requires the same frozen task set on all three platforms;',
    'RTK relative coverage and the E4 regression suite are stored in separate reports.',
    '',
  )
  return lines.join('\n')
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    process.stdout.write(`${usage()}\n`)
    return
  }
  if (!args.snapshots || !args.output) throw new Error(`${usage()}\n\n--snapshots and --output are required`)
  if (Boolean(args.candidateRoot) === Boolean(args.candidateArtifact)) {
    throw new Error('provide exactly one of --candidate-root or --candidate-artifact')
  }
  if (!Number.isInteger(args.perfRepeats) || args.perfRepeats < 1 || args.perfRepeats > 100) {
    throw new Error('--perf-repeats must be an integer from 1 through 100')
  }
  const manifest = await readJson(MANIFEST_PATH)
  const output = resolve(args.output)
  if (!(await directoryEmpty(output))) throw new Error(`output directory must be new or empty: ${output}`)
  await mkdir(output, { recursive: true })
  const snapshotsRoot = resolve(args.snapshots)
  const projectRoots = new Map()
  const snapshotRecords = new Map()
  for (const project of manifest.projects) {
    const snapshot = verifySnapshot(project, snapshotsRoot)
    snapshotRecords.set(project.id, snapshot)
    projectRoots.set(project.id, snapshot.root)
  }

  const baselineRoot = resolve(args.baselineRoot ?? await extractBaseline(output, manifest))
  let candidateRoot
  let artifactSHA256 = null
  if (args.candidateArtifact) {
    const artifact = resolve(args.candidateArtifact)
    artifactSHA256 = await sha256File(artifact)
    candidateRoot = await extractNpmTarball(artifact, join(output, 'candidate-package'))
  } else {
    candidateRoot = resolve(args.candidateRoot)
  }

  const hostVersion = require('@deepseek-ai/dsh-tools/package.json').version
  const baselineProbe = await createVersionAdapter({
    root: baselineRoot,
    label: 'baseline-probe',
    mode: 'active',
    filters: [],
  })
  const commonFilters = baselineProbe.supportedFilters
  baselineProbe.dispose()
  const candidateProbe = await createVersionAdapter({
    root: candidateRoot,
    label: 'candidate-probe',
    mode: 'active',
    filters: [],
    admissionContext: { platform: args.platform, hostVersion },
  })
  const candidateFilters = [...commonFilters]
  for (const filter of candidateProbe.supportedFilters) {
    if (!candidateFilters.includes(filter)) candidateFilters.push(filter)
  }
  const missingCommon = commonFilters.filter(filter => !candidateProbe.supportedFilters.includes(filter))
  candidateProbe.dispose()
  if (missingCommon.length > 0) {
    throw new Error(`candidate dropped baseline filters: ${missingCommon.join(', ')}`)
  }

  const baseline = await createVersionAdapter({
    root: baselineRoot,
    label: 'baseline-active',
    mode: 'active',
    filters: commonFilters,
  })
  const candidate = await createVersionAdapter({
    root: candidateRoot,
    label: 'candidate-active',
    mode: 'active',
    filters: candidateFilters,
    admissionContext: { platform: args.platform, hostVersion },
  })
  const candidateShadow = await createVersionAdapter({
    root: candidateRoot,
    label: 'candidate-shadow',
    mode: 'shadow',
    filters: candidateFilters,
    admissionContext: { platform: args.platform, hostVersion },
  })

  const tasks = expandTasks(manifest, args.platform)
  const rows = []
  const navigationFilters = new Set(['search-paths-v1', 'file-list-v1'])
  try {
    for (const project of manifest.projects) {
      const projectRoot = projectRoots.get(project.id)
      const runner = await createNativeShellRunner({
        platform: args.platform,
        cwd: projectRoot,
        maxOutputBytes: manifest.outputBudgetBytes,
        timeoutMs: manifest.timeoutMs,
      })
      try {
        for (const task of tasks.filter(candidate => candidate.project === project.id)) {
          const oracle = await createTaskOracle(projectRoot, task)
          const capture = await runner.capture(task.command)
          const stdout = typeof capture.result.value?.stdout?.text === 'string'
            ? capture.result.value.stdout.text
            : ''
          const toolAnswer = verifyToolAnswer(task, oracle, stdout)
          const baselineSamples = []
          const candidateSamples = []
          let baselineRun = null
          let candidateRun = null
          for (let repeat = 0; repeat < args.perfRepeats; repeat += 1) {
            baselineRun ??= await baseline.run(capture)
            baselineSamples.push(baselineRun)
            if (repeat > 0) baselineSamples[baselineSamples.length - 1] = await baseline.run(capture)
            candidateRun ??= await candidate.run(capture)
            candidateSamples.push(candidateRun)
            if (repeat > 0) candidateSamples[candidateSamples.length - 1] = await candidate.run(capture)
          }
          const shadowRun = await candidateShadow.run(capture)
          const originalDisplay = typeof capture.decision.content?.[0]?.text === 'string'
            ? capture.decision.content[0].text
            : ''
          const activeAudit = candidateRun.audit ?? {}
          const shadowAudit = shadowRun.audit ?? {}
          const baselineBytes = byteLength(baselineRun.display)
          const candidateBytes = byteLength(candidateRun.display)
          // Reversibility is defined against the original pre-compaction display, not
          // the v2.3.0 display: the baseline may itself run a presentation filter such
          // as terminal-clean-v1 that changes CRLF, while navigation is byte-exact.
          const adopted = activeAudit.decision === 'replace'
            && navigationFilters.has(activeAudit.adoptedFilter)
          const decodeExact = !adopted
            || decodeNavigationDisplay(candidateRun.display) === originalDisplay
          const candidateAnswerComplete = decodeExact && toolAnswer.ok
          const factRegression = toolAnswer.ok && !candidateAnswerComplete
          const shadowPredictedBytes = Number.isFinite(shadowAudit.afterBytes)
            ? shadowAudit.afterBytes
            : byteLength(shadowRun.display)
          const reason = activeAudit.reason
            ?? (activeAudit.decision === 'replace' ? null : activeAudit.rejections?.[0]?.reason)
            ?? (activeAudit.decision === 'shadow-replace' ? 'shadow-mode' : null)
          rows.push({
            id: task.id,
            project: task.project,
            platform: task.platform,
            family: task.family,
            operation: task.operation,
            templateId: task.templateId,
            query: task.query,
            command: task.command,
            inputBytes: byteLength(stdout),
            originalDisplayBytes: byteLength(originalDisplay),
            baselineBytes,
            candidateBytes,
            shadowPredictedBytes,
            adopted,
            shadowChanged: shadowAudit.decision === 'shadow-replace',
            decodeExact,
            baselineAnswerComplete: toolAnswer.ok,
            candidateAnswerComplete,
            factRegression,
            oracle: {
              expectedCount: toolAnswer.expectedCount,
              actualCount: toolAnswer.actualCount,
              expectedDigest: toolAnswer.expectedDigest,
            },
            filter: activeAudit.adoptedFilter ?? activeAudit.filter ?? null,
            attemptedFilters: activeAudit.attempted ?? [],
            reason,
            elapsedMs: candidateRun.durationMs,
            wasmElapsedMs: activeAudit.elapsedMs ?? 0,
            baselineSamples: baselineSamples.map(sample => ({
              elapsedMs: sample.durationMs,
              wasmElapsedMs: sample.audit?.elapsedMs ?? 0,
            })),
            candidateSamples: candidateSamples.map(sample => ({
              elapsedMs: sample.durationMs,
              wasmElapsedMs: sample.audit?.elapsedMs ?? 0,
            })),
          })
        }
      } finally {
        await runner.close()
      }
    }
  } finally {
    baseline.dispose()
    candidate.dispose()
    candidateShadow.dispose()
  }

  const summary = summarize(rows)
  const byFamily = groupSummary(rows, 'family')
  const byProject = groupSummary(rows, 'project')
  const positiveProjects = Object.values(byProject).filter(value => value.savedBytes > 0).length
  const hotPathRows = rows.filter(row => row.inputBytes <= manifest.thresholds.hotPathMaximumInputBytes)
  const baselineHot = hotPathRows.flatMap(row => row.baselineSamples.map(sample => sample.elapsedMs))
  const candidateHot = hotPathRows.flatMap(row => row.candidateSamples.map(sample => sample.elapsedMs))
  const baselineHotP95 = nearestRank(baselineHot, 0.95)
  const candidateHotP95 = nearestRank(candidateHot, 0.95)
  const hotPathAddedP95Ms = baselineHotP95 === null || candidateHotP95 === null
    ? null
    : candidateHotP95 - baselineHotP95
  const enoughPerformanceSamples = baselineHot.length >= 20 && candidateHot.length >= 20
  const gates = {
    overallGain: summary.incrementalGain !== null
      && summary.incrementalGain >= manifest.thresholds.overallIncrementalGain,
    platformGain: summary.incrementalGain !== null
      && summary.incrementalGain >= manifest.thresholds.perPlatformIncrementalGain,
    searchGain: (byFamily.search?.incrementalGain ?? -Infinity)
      >= manifest.thresholds.searchIncrementalGain,
    listGain: (byFamily.list?.incrementalGain ?? -Infinity)
      >= manifest.thresholds.listIncrementalGain,
    positiveProjects: positiveProjects >= manifest.thresholds.minimumPositiveProjects,
    exact: summary.exactReconstructionFailures === 0,
    baselineFactsComplete: summary.baselineIncompleteTasks === 0,
    facts: summary.factRegressions === 0,
    performance: args.perfRepeats >= 5 && enoughPerformanceSamples && hotPathAddedP95Ms !== null
      && hotPathAddedP95Ms <= manifest.thresholds.hotPathP95AddedMs
      ? 'pass'
      : args.perfRepeats >= 5 && enoughPerformanceSamples ? 'fail' : 'insufficient',
  }
  const candidatePackage = await readJson(join(candidateRoot, 'package.json')).catch(() => null)
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    manifest: {
      path: MANIFEST_PATH,
      frozenAt: manifest.frozenAt,
      sha256: await sha256File(MANIFEST_PATH),
    },
    environment: {
      platform: args.platform,
      node: process.version,
      hostVersion,
      baseline: {
        tag: manifest.baseline.tag,
        commit: manifest.baseline.commit,
        packageVersion: manifest.baseline.packageVersion,
        root: baselineRoot,
      },
      candidate: {
        root: candidateRoot,
        packageVersion: candidatePackage?.version ?? null,
        artifactSHA256,
        wasmSHA256: await sha256File(join(candidateRoot, 'lib', 'compactor', 'core.wasm')),
      },
      outputBudgetBytes: manifest.outputBudgetBytes,
      perfRepeats: args.perfRepeats,
      positiveProjects,
      snapshots: manifest.projects.map(project => snapshotRecords.get(project.id)),
    },
    thresholds: manifest.thresholds,
    platformCoverage: {
      requested: args.platform,
      frozenPlatforms: Object.keys(manifest.platforms),
      missingForReleaseVerdict: Object.keys(manifest.platforms).filter(platform => platform !== args.platform),
    },
    summary,
    byFamily,
    byProject,
    performance: {
      hotPathSampleCount: baselineHot.length,
      baselineHotPathP95Ms: baselineHotP95,
      candidateHotPathP95Ms: candidateHotP95,
      hotPathAddedP95Ms,
      enoughSamples: enoughPerformanceSamples,
    },
    gates,
    tasks: rows,
  }
  await writeFile(join(output, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  await writeFile(join(output, 'report.md'), markdownReport(report))
  process.stdout.write(`${join(output, 'report.md')}\n`)
  const failed = Object.entries(gates).filter(([, value]) => value === false || value === 'fail')
  if (failed.length > 0) {
    process.stderr.write(`release evaluation gates not passed on ${args.platform}: ${failed.map(([key]) => key).join(', ')}\n`)
    process.exitCode = 1
  }
}

main().catch(error => {
  process.stderr.write(`${error?.stack ?? error}\n`)
  process.exitCode = 1
})

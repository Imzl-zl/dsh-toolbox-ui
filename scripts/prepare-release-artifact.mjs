#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile, readdir } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractNpmTarball } from './npm-tarball.mjs'
import { DEVELOPMENT_BASELINE } from './host-presets.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv) {
  const args = {}
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '--input') args.input = argv[++index]
    else if (token === '--extract') args.extract = argv[++index]
    else throw new Error(`unknown argument: ${token}`)
  }
  if (!args.input || !args.extract) {
    throw new Error('usage: node scripts/prepare-release-artifact.mjs --input <download-dir> --extract <empty-dir>')
  }
  return args
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const input = resolve(args.input)
  const extract = resolve(args.extract)
  const entries = await readdir(input, { withFileTypes: true })
  const artifacts = entries.filter(entry => entry.isFile() && entry.name.endsWith('.tgz'))
  if (artifacts.length !== 1) {
    throw new Error(`expected exactly one release tgz in ${input}, found ${artifacts.length}`)
  }
  const artifact = join(input, artifacts[0].name)
  const bytes = await readFile(artifact)
  const actual = sha256(bytes)
  const sumsPath = join(input, 'SHA256SUMS')
  const sums = (await readFile(sumsPath, 'utf8')).split(/\r?\n/).filter(Boolean)
  const matching = sums.filter(line => line.endsWith(`  ${artifacts[0].name}`) || line.endsWith(` *${artifacts[0].name}`))
  if (matching.length !== 1) {
    throw new Error(`SHA256SUMS must contain exactly one entry for ${artifacts[0].name}`)
  }
  const expected = matching[0].split(/\s+/)[0].toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(expected) || expected !== actual) {
    throw new Error(`release artifact digest mismatch for ${basename(artifact)}: expected ${expected}, got ${actual}`)
  }
  if (process.env.DSH_EXPECT_ARTIFACT_SHA256
    && process.env.DSH_EXPECT_ARTIFACT_SHA256.toLowerCase() !== actual) {
    throw new Error(`release artifact differs from the expected SHA-256 ${process.env.DSH_EXPECT_ARTIFACT_SHA256}`)
  }
  await mkdir(dirname(extract), { recursive: true })
  const packageRoot = await extractNpmTarball(artifact, extract)
  const [packed, repository] = await Promise.all([
    readFile(join(packageRoot, 'package.json'), 'utf8').then(JSON.parse),
    readFile(join(ROOT, 'package.json'), 'utf8').then(JSON.parse),
  ])
  if (packed.name !== repository.name || packed.version !== repository.version) {
    throw new Error(
      `release artifact ${packed.name}@${packed.version} does not match repository `
      + `${repository.name}@${repository.version}`,
    )
  }
  for (const required of [
    'lib/index.js',
    'lib/client.js',
    'lib/compactor/core.wasm',
    'lib/compactor/core.wasm.json',
    'lib/compactor/evaluation.js',
    'locale/en.json',
    'locale/zh.json',
    'locale/ru.json',
  ]) {
    await readFile(join(packageRoot, ...required.split('/')))
  }
  const values = {
    DSH_RELEASE_ARTIFACT: artifact,
    DSH_RELEASE_ARTIFACT_SHA256: actual,
    DSH_RELEASE_PLUGIN_ROOT: packageRoot,
    DSH_HOST_MATRIX_BASELINE: process.env.DSH_HOST_MATRIX_BASELINE ?? DEVELOPMENT_BASELINE,
  }
  if (process.env.GITHUB_ENV) {
    await appendFile(
      process.env.GITHUB_ENV,
      `${Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n')}\n`,
      'utf8',
    )
  }
  process.stdout.write(`${JSON.stringify({ artifact, sha256: actual, packageRoot, package: `${packed.name}@${packed.version}` })}\n`)
}

main().catch(error => {
  process.stderr.write(`${error?.stack ?? error}\n`)
  process.exitCode = 1
})

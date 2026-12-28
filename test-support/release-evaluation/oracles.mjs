import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

function normalized(path) {
  return path.replaceAll('\\', '/')
}

async function walkFiles(root, { topLevelOnly = false, includeHidden = true } = {}) {
  const files = []
  const visit = async (directory, depth) => {
    const entries = await readdir(directory, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name === '.git') continue
      if (!includeHidden && entry.name.startsWith('.')) continue
      const absolute = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (!topLevelOnly) await visit(absolute, depth + 1)
      } else if (entry.isFile()) {
        files.push(absolute)
      }
    }
  }
  await visit(root, 0)
  return files
}

function isBinary(buffer) {
  return buffer.subarray(0, 8192).includes(0)
}

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export async function createTaskOracle(projectRoot, task) {
  const targetAbsolute = join(projectRoot, ...task.path.split('/'))
  const topLevelOnly = task.operation === 'pwsh:select-string'
  const includeHidden = task.operation !== 'rg:files'
  const files = await walkFiles(targetAbsolute, { topLevelOnly, includeHidden })
  if (task.kind === 'search') {
    // Select-String -SimpleMatch is case-insensitive and reports one fact per
    // matching line; the other search operations use the exact pattern.
    const caseInsensitive = task.operation === 'pwsh:select-string'
    const needle = caseInsensitive ? task.pattern.toLowerCase() : task.pattern
    const facts = []
    for (const file of files.sort()) {
      const bytes = await readFile(file)
      if (isBinary(bytes)) continue
      const lines = bytes.toString('utf8').split(/\r?\n/)
      lines.forEach((line, index) => {
        const haystack = caseInsensitive ? line.toLowerCase() : line
        if (haystack.includes(needle)) {
          facts.push({
            path: normalized(relative(projectRoot, file)),
            line: index + 1,
            text: line,
          })
        }
      })
    }
    facts.sort((left, right) => left.path.localeCompare(right.path) || left.line - right.line)
    return { kind: 'search', expected: facts, digest: digest(facts) }
  }
  const paths = files
    .map(file => normalized(relative(projectRoot, file)))
    .sort((left, right) => left.localeCompare(right))
  return { kind: 'files', expected: paths, digest: digest(paths) }
}

export function parseToolAnswer(task, stdout) {
  const lines = String(stdout ?? '').split(/\r?\n/)
  if (task.kind === 'files') {
    const paths = lines
      .filter(line => line.length > 0)
      .map(line => normalized(line.replace(/\r$/, '')))
    return { kind: 'files', values: paths }
  }
  const facts = []
  for (const rawLine of lines) {
    const line = rawLine.replace(/\r$/, '')
    if (line.length === 0) continue
    const withoutMarker = line.startsWith('> ') || line.startsWith('  ') ? line.slice(2) : line
    const first = withoutMarker.indexOf(':')
    const second = first < 0 ? -1 : withoutMarker.indexOf(':', first + 1)
    if (first < 0 || second < 0) continue
    const lineNumber = withoutMarker.slice(first + 1, second)
    if (!/^\d+$/.test(lineNumber)) continue
    facts.push({
      path: normalized(withoutMarker.slice(0, first)),
      line: Number(lineNumber),
      text: withoutMarker.slice(second + 1),
    })
  }
  return { kind: 'search', values: facts }
}

function factKey(fact) {
  return `${fact.path}\u0000${fact.line}\u0000${fact.text}`
}

export function verifyToolAnswer(task, oracle, stdout) {
  const parsed = parseToolAnswer(task, stdout)
  if (task.kind === 'files') {
    const actual = [...parsed.values].sort()
    const expected = [...oracle.expected].sort()
    const ok = actual.length === expected.length
      && actual.every((value, index) => value === expected[index])
    return {
      ok,
      complete: ok,
      expectedCount: expected.length,
      actualCount: actual.length,
      expectedDigest: oracle.digest,
    }
  }
  const actual = parsed.values.map(factKey).sort()
  const expected = oracle.expected.map(factKey).sort()
  const ok = actual.length === expected.length
    && actual.every((value, index) => value === expected[index])
  return {
    ok,
    complete: ok,
    expectedCount: expected.length,
    actualCount: actual.length,
    expectedDigest: oracle.digest,
  }
}

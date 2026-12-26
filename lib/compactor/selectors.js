const MAX_SLICE_LINES = 200

function normalizeLines(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').split('\n')
}

function boundSlice(lines, header = null) {
  const limited = lines.slice(0, MAX_SLICE_LINES)
  const body = limited.join('\n')
  const prefix = header ? `${header}\n` : ''
  const suffix = lines.length > limited.length ? `\n[... truncated to ${MAX_SLICE_LINES} lines, use lines:<start>:<count> to page]` : ''
  return `${prefix}${body.replace(/\n+$/, '')}${suffix}`
}

const ANSI_SEQUENCE_RE = /\u001b\[[0-?]*[ -/]*[@-~]/g

function normalizedPathForMatch(value) {
  return String(value ?? '')
    .replace(ANSI_SEQUENCE_RE, '')
    .replaceAll('\\', '/')
    .replace(/^\.\//, '')
}

function lineReferencesPath(line, target) {
  const needle = normalizedPathForMatch(target)
  const haystack = normalizedPathForMatch(line)
  if (!needle) return false
  let from = 0
  while (from <= haystack.length - needle.length) {
    const index = haystack.indexOf(needle, from)
    if (index < 0) return false
    const before = index === 0 ? '' : haystack[index - 1]
    const after = haystack[index + needle.length] ?? ''
    const relativeDot = before === '/' && haystack.slice(Math.max(0, index - 2), index) === './'
    const beforeBoundary = before === ''
      || /[\s(\["'`>,]/.test(before)
      || (relativeDot && (index === 2 || /[\s(\["'`>,]/.test(haystack[index - 3])))
    const afterBoundary = after === '' || /[\s:()[\]{},;'"]/.test(after)
    if (beforeBoundary && afterBoundary) return true
    from = index + 1
  }
  return false
}

function extractPytestBlock(text, target) {
  const lines = normalizeLines(text)
  const shortName = target.includes('::') ? target.split('::').at(-1) : target
  if (!shortName) return null
  let start = -1
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    if (!trimmed.startsWith('___') || !trimmed.endsWith('___')) continue
    const inner = trimmed.replace(/^_+|_+$/g, '').trim()
    if (inner === target || inner === shortName || inner.endsWith(`.${shortName}`)) {
      start = i
      break
    }
  }
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    if (
      (trimmed.startsWith('___') && trimmed.endsWith('___') && trimmed.length >= 7)
      || (trimmed.startsWith('===') && trimmed.endsWith('===') && trimmed.length >= 8)
    ) {
      end = i
      break
    }
  }
  return boundSlice(lines.slice(start, end))
}

function extractNodeTestBlock(text, target) {
  const lines = normalizeLines(text)
  const needle = target.toLowerCase()
  const sectionIdx = lines.findIndex((line) => line.trim() === '✖ failing tests:')
  const searchStart = sectionIdx >= 0 ? sectionIdx + 1 : 0
  let start = -1
  for (let i = searchStart; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    if (trimmed.startsWith('✖ ') && trimmed.toLowerCase().includes(needle)) {
      start = i > searchStart && lines[i - 1].trim().startsWith('test at ') ? i - 1 : i
      break
    }
  }
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 2; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    if (trimmed.startsWith('test at ') || (trimmed.startsWith('✖ ') && !lines[i - 1]?.trim().startsWith('test at '))) {
      end = i
      break
    }
  }
  return boundSlice(lines.slice(start, end))
}

function extractVitestBlock(record, target) {
  const combined = record.originalStderr?.includes('FAIL ')
    ? record.originalStderr
    : (record.originalStdout ?? record.originalContent ?? '')
  const lines = normalizeLines(combined)
  const needle = target.toLowerCase()
  let start = -1
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    if (trimmed.startsWith('FAIL ') && trimmed.toLowerCase().includes(needle)) {
      start = i
      break
    }
  }
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    if (trimmed.startsWith('FAIL ') || trimmed.startsWith('Test Files ')) {
      end = i
      break
    }
  }
  return boundSlice(lines.slice(start, end))
}

function extractCargoTestBlock(text, target) {
  const lines = normalizeLines(text)
  const needle = target.toLowerCase()
  let start = -1
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    if (
      ((trimmed.startsWith('---- ') && trimmed.endsWith(' stdout ----'))
        || trimmed.startsWith('FAIL ['))
      && trimmed.toLowerCase().includes(needle)
    ) {
      start = i
      break
    }
  }
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    if (
      trimmed.startsWith('---- ')
      || trimmed.startsWith('FAIL [')
      || trimmed.startsWith('PASS [')
      || trimmed.startsWith('Summary [')
      || trimmed === 'failures:'
      || trimmed.startsWith('test result:')
    ) {
      end = i
      break
    }
  }
  return boundSlice(lines.slice(start, end))
}

function extractGoTestBlock(text, target) {
  const lines = normalizeLines(text)
  const needle = target.toLowerCase()
  let start = -1
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    if (
      (trimmed.startsWith('=== RUN') || trimmed.startsWith('--- FAIL:'))
      && trimmed.toLowerCase().includes(needle)
    ) {
      start = i
      break
    }
  }
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    if (trimmed.startsWith('=== RUN') || trimmed.startsWith('FAIL\t') || trimmed === 'FAIL' || trimmed === 'PASS') {
      end = i
      break
    }
    if (trimmed.startsWith('--- FAIL:') && !trimmed.toLowerCase().includes(needle)) {
      end = i
      break
    }
  }
  return boundSlice(lines.slice(start, end))
}

function findGitDiffFileRange(lines, pathTarget) {
  const needle = pathTarget.replaceAll('\\', '/').replace(/^\.\//, '')
  if (!needle) return null
  let range = null
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].startsWith('diff --git ')) continue
    if (range && range.end === lines.length) range.end = i
    // The a/ and b/ prefixes belong to the header. Repository paths themselves
    // may start with either name. Refuse ambiguous separators and quoted paths.
    if (!lines[i].startsWith('diff --git a/')) continue
    const paths = lines[i].slice('diff --git a/'.length).split(' b/')
    if (paths.length !== 2 || !paths.includes(needle)) continue
    if (range) return { error: 'Ambiguous Git path. Use a lines: selector.', reason: 'recall-ambiguous-path' }
    range = { start: i, end: lines.length }
  }
  return range
}

function extractGitDiffFile(text, pathTarget) {
  const lines = normalizeLines(text)
  const range = findGitDiffFileRange(lines, pathTarget)
  if (!range || range.error) return range
  return boundSlice(lines.slice(range.start, range.end))
}

function extractGitDiffHunk(text, spec) {
  const lastColon = spec.lastIndexOf(':')
  if (lastColon <= 0) return { error: 'Invalid hunk selector: expected "hunk:<path>:<1-based-index>".' }
  const pathTarget = spec.slice(0, lastColon).trim()
  const hunkNum = Number(spec.slice(lastColon + 1).trim())
  if (!pathTarget || !Number.isSafeInteger(hunkNum) || hunkNum < 1) {
    return { error: 'Invalid hunk selector: expected "hunk:<path>:<1-based-index>".' }
  }
  const lines = normalizeLines(text)
  const range = findGitDiffFileRange(lines, pathTarget)
  if (!range || range.error) return range
  const hunkStarts = []
  for (let i = range.start; i < range.end; i += 1) {
    if (lines[i].startsWith('@@ ') && lines[i].includes(' @@')) hunkStarts.push(i)
  }
  if (hunkNum > hunkStarts.length) return null
  const hStart = hunkStarts[hunkNum - 1]
  const hEnd = hunkStarts[hunkNum] ?? range.end
  return { text: boundSlice(lines.slice(hStart, hEnd), `[${pathTarget} hunk ${hunkNum}/${hunkStarts.length}]`) }
}

function extractGitCommit(text, hashTarget) {
  const needle = hashTarget.trim().toLowerCase()
  if (!needle) return null
  const lines = normalizeLines(text)
  let start = -1
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (line.startsWith('commit ') && line.slice('commit '.length).trim().toLowerCase().startsWith(needle)) {
      start = i
      break
    }
  }
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].startsWith('commit ')) {
      end = i
      break
    }
  }
  return boundSlice(lines.slice(start, end))
}

function extractDiagnosticsFile(record, pathTarget) {
  if (!normalizedPathForMatch(pathTarget)) return null
  const parts = [record.originalStdout, record.originalStderr].filter((part) => typeof part === 'string' && part.length > 0)
  const source = parts.length > 0 ? parts.join('\n') : (record.originalContent || '')
  const lines = normalizeLines(source)
  const kept = new Set()
  for (let i = 0; i < lines.length; i += 1) {
    if (!lineReferencesPath(lines[i], pathTarget)) continue
    const from = Math.max(0, i - 1)
    let to = Math.min(lines.length - 1, i + 6)
    for (let cursor = i + 1; cursor < lines.length && cursor <= i + 14; cursor += 1) {
      if (lines[cursor].trim() === '') {
        to = cursor
        break
      }
      to = cursor
    }
    for (let cursor = from; cursor <= to; cursor += 1) kept.add(cursor)
  }
  if (kept.size === 0) return null
  const sorted = [...kept].sort((a, b) => a - b)
  return boundSlice(sorted.map((idx) => lines[idx]))
}

function extractJestBlock(record, target) {
  const source = record.originalStderr?.includes('● ')
    ? record.originalStderr
    : (record.originalStdout ?? record.originalContent ?? '')
  const lines = normalizeLines(source)
  const needle = target.toLowerCase()
  let start = -1
  for (let i = 0; i < lines.length; i += 1) {
    const t = lines[i].trim()
    if (t.startsWith('● ') && t.toLowerCase().includes(needle)) {
      start = i
      break
    }
  }
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i += 1) {
    const t = lines[i].trim()
    if (t.startsWith('● ') || t.startsWith('FAIL ') || t.startsWith('PASS ') || t.startsWith('Test Suites:')) {
      end = i
      break
    }
  }
  return boundSlice(lines.slice(start, end))
}

function extractDotnetTestBlock(text, target) {
  const lines = normalizeLines(text)
  const needle = target.toLowerCase()
  let start = -1
  for (let i = 0; i < lines.length; i += 1) {
    const t = lines[i].trim()
    if (t.startsWith('Failed ') && t.toLowerCase().includes(needle)) {
      start = i
      break
    }
  }
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i += 1) {
    const t = lines[i].trim()
    if (t.startsWith('Failed ') || t.startsWith('Passed ') || t.startsWith('Failed!') || t.startsWith('Passed!')) {
      end = i
      break
    }
  }
  return boundSlice(lines.slice(start, end))
}

function extractGenericTestBlock(record, target) {
  const source = [record.originalStdout, record.originalStderr, record.originalContent].filter(Boolean).join('\n')
  const lines = normalizeLines(source)
  const needle = target.toLowerCase()
  const idx = lines.findIndex((line) => line.toLowerCase().includes(needle))
  if (idx < 0) return null
  const from = Math.max(0, idx - 1)
  const to = Math.min(lines.length, idx + 25)
  return boundSlice(lines.slice(from, to))
}

const TEST_EXTRACTORS = Object.freeze({
  'pytest-v1': (record, target) => extractPytestBlock(record.originalStdout || record.originalContent, target),
  'node-test-v1': (record, target) => extractNodeTestBlock(record.originalStdout || record.originalContent, target),
  'vitest-v1': (record, target) => extractVitestBlock(record, target),
  'cargo-test-v1': (record, target) => extractCargoTestBlock(
    (record.originalStdout?.includes('---- ') ? record.originalStdout : record.originalStderr) || record.originalContent,
    target,
  ),
  'go-test-v1': (record, target) => extractGoTestBlock(record.originalStdout || record.originalContent, target),
  'jest-v1': (record, target) => extractJestBlock(record, target),
  'js-e2e-test-v1': (record, target) => extractGenericTestBlock(record, target),
  'dotnet-test-v1': (record, target) => extractDotnetTestBlock(record.originalStdout || record.originalContent, target),
  'jvm-test-v1': (record, target) => extractGenericTestBlock(record, target),
})

export function selectDomainSlice(record, normalizedSelector) {
  if (normalizedSelector.startsWith('test:')) {
    const target = normalizedSelector.slice('test:'.length).trim()
    if (!target) return { ok: false, text: 'Invalid test selector: expected "test:<name>".' }
    const extractor = TEST_EXTRACTORS[record.filter] ?? extractGenericTestBlock
    const block = extractor(record, target)
    if (block === null) {
      return { ok: false, text: `No failure block matched "${target}". Try "grep:${target}" or "lines:1:120".` }
    }
    return { ok: true, text: block }
  }

  if (normalizedSelector.startsWith('file:')) {
    const target = normalizedSelector.slice('file:'.length).trim()
    if (!target) return { ok: false, text: 'Invalid file selector: expected "file:<path>".' }
    const block = record.filter === 'git-diff-v1'
      ? extractGitDiffFile(record.originalStdout ?? record.originalContent, target)
      : extractDiagnosticsFile(record, target)
    if (block === null) {
      return { ok: false, text: `No file section matched "${target}". Try "grep:${target}" or "lines:1:120".` }
    }
    if (block.error) return { ok: false, text: block.error, reason: block.reason }
    return { ok: true, text: block }
  }

  if (normalizedSelector.startsWith('hunk:')) {
    const spec = normalizedSelector.slice('hunk:'.length).trim()
    const result = extractGitDiffHunk(record.originalStdout ?? record.originalContent, spec)
    if (result === null) {
      return { ok: false, text: `No hunk matched "${spec}". Try "file:<path>" or "lines:1:120".` }
    }
    if (result.error) return { ok: false, text: result.error, reason: result.reason }
    return { ok: true, text: result.text }
  }

  if (normalizedSelector.startsWith('commit:')) {
    const target = normalizedSelector.slice('commit:'.length).trim()
    if (!target) return { ok: false, text: 'Invalid commit selector: expected "commit:<hash>".' }
    const block = extractGitCommit(record.originalStdout ?? record.originalContent, target)
    if (block === null) {
      return { ok: false, text: `No commit matched "${target}". Try "grep:${target}" or "lines:1:120".` }
    }
    return { ok: true, text: block }
  }

  return null
}

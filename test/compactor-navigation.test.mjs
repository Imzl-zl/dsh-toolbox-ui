import assert from 'node:assert/strict'
import test from 'node:test'
import { createWasmCompactor } from '../lib/compactor/wasm-host.js'
import { decodeNavigationDisplay } from '../test-support/release-evaluation/navigation-decoder.mjs'

function decodeNavigation(text, kind) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(eol)
  const trailing = text.endsWith(eol)
  if (trailing) lines.pop()
  assert.match(lines.shift(), kind === 'files' ? /^\[paths:/ : /^\[search:/)
  const output = []
  let prefix = null
  let joinWithColon = false
  for (const line of lines) {
    if (line.startsWith('@file ')) {
      prefix = line.slice('@file '.length)
      joinWithColon = true
      continue
    }
    if (line.startsWith('@dir ')) {
      prefix = line.slice('@dir '.length)
      joinWithColon = false
      continue
    }
    if (line === '@end') {
      prefix = null
      joinWithColon = false
      continue
    }
    if (prefix === null) {
      output.push(line)
      continue
    }
    if (kind === 'files') {
      output.push(prefix + line)
      continue
    }
    const marker = line.startsWith('> ') || line.startsWith('  ') ? line.slice(0, 2) : ''
    output.push(marker + prefix + (joinWithColon ? ':' : '') + line.slice(marker.length))
  }
  return output.join(eol) + (trailing ? eol : '')
}

function assertReversible(wasm, filter, stdout, variant, kind) {
  const result = wasm.transform({
    filter, tool: 'pwsh', stdout, stderr: '', exitCode: 0,
    ...(variant ? { variant } : {}),
  })
  assert.equal(result.decision, 'replace', result.diagnostics?.[0])
  assert.equal(result.facts?.lossless, true)
  assert.deepEqual(result.losses ?? [], [])
  assert.ok(Buffer.byteLength(result.streams.stdout) < Buffer.byteLength(stdout))
  assert.equal(decodeNavigation(result.streams.stdout, kind), stdout)
}

test('navigation filters are byte-reversible through the WASM host for search, columns, markers, and file lists', () => {
  const wasm = createWasmCompactor()
  try {
    const path = 'src/含 空格/module.ts'
    const search = Array.from({ length: 24 }, (_, line) => `${path}:${line + 1}:export const value_${line} = ${line}\n`).join('')
    assertReversible(wasm, 'search-paths-v1', search, undefined, 'search')

    const crlf = Array.from({ length: 24 }, (_, line) =>
      `C:\\repo\\src\\a.ts:${line + 1}:line ${line}\r\n`).join('')
    assertReversible(wasm, 'search-paths-v1', crlf, undefined, 'search')

    const column = Array.from({ length: 24 }, (_, line) =>
      `${path}:${line + 1}:7:text:${line}\n`).join('')
    assertReversible(wasm, 'search-paths-v1', column, 'column', 'search')

    const selectString = Array.from({ length: 24 }, (_, line) =>
      `${line % 2 === 0 ? '> ' : '  '}${path}:${line + 1}:match ${line}\n`).join('')
    assertReversible(wasm, 'search-paths-v1', selectString, 'select-string', 'search')

    const files = Array.from({ length: 24 }, (_, line) =>
      `lib/feature/模块-${String(line).padStart(2, '0')}.ts\n`).join('')
    assertReversible(wasm, 'file-list-v1', files, undefined, 'files')

    const noFinalNewline = files.slice(0, -1)
    assertReversible(wasm, 'file-list-v1', noFinalNewline, undefined, 'files')
  } finally {
    wasm.dispose()
  }
})

test('numbered grep preserves binary match notices verbatim outside path groups', () => {
  const wasm = createWasmCompactor()
  try {
    const transform = (stdout, variant) => wasm.transform({
      filter: 'search-paths-v1', tool: 'bash', stdout, stderr: '', exitCode: 0, variant,
    })
    for (const [variant, eol] of [[undefined, '\n'], ['column', '\r\n']]) {
      const rows = Array.from({ length: 12 }, (_, i) =>
        `packages/shared/widgets/index.ts:${i + 1}:${variant ? '7:' : ''}needle`).join(eol)
      const notice = 'Binary file packages/shared/widgets/图 标.bin matches'
      const stdout = [rows, notice, rows, notice].join(eol)
      const result = transform(stdout, variant)
      assert.equal(result.decision, 'replace', result.diagnostics?.[0])
      assert.equal(decodeNavigationDisplay(result.streams.stdout), stdout)
      assert.ok(result.streams.stdout.includes(`@end${eol}${notice}${eol}@file `))
      for (const invalid of ['Binary file  matches', 'Binary file a\0b matches',
        'Binary file bad:path matches', 'unknown diagnostic']) {
        assert.equal(transform(stdout.replace(notice, invalid), variant).decision, 'keep')
      }
    }
  } finally {
    wasm.dispose()
  }
})

test('search grouping never makes a two-space filename look like a Select-String marker', () => {
  const wasm = createWasmCompactor()
  try {
    const stdout = Array.from({ length: 15 }, (_, index) =>
      `client\\feature\\checkout\\components\\forms\\  case-${index}.js:1:foo\n`).join('')
    const result = wasm.transform({
      filter: 'search-paths-v1',
      tool: 'pwsh',
      stdout,
      stderr: '',
      exitCode: 0,
    })
    assert.equal(result.decision, 'replace', result.diagnostics?.[0])
    assert.equal(decodeNavigationDisplay(result.streams.stdout), stdout)
    assert.equal(result.streams.stdout.split('\n').some(line =>
      line.startsWith('  case-') || line.startsWith('> case-')), false)
  } finally {
    wasm.dispose()
  }
})

test('E2 common-ancestor grouping beats the pre-enhancement raw baseline for dispersed lists and searches', () => {
  const wasm = createWasmCompactor()
  try {
    const files = Array.from({ length: 24 }, (_, index) =>
      `src/modules/payments/components/${String.fromCharCode(97 + (index % 26))}${Math.floor(index / 26)}/index.ts`,
    ).join('\n') + '\n'
    // The old exact-prefix-only encoder emitted the header plus every raw
    // line (larger than input), so the filter kept this input unchanged.
    const oldFileBaseline = Buffer.byteLength(files)
    const parsedFiles = wasm.transform({
      filter: 'file-list-v1',
      tool: 'pwsh',
      stdout: files,
      stderr: '',
      exitCode: 0,
    })
    assert.equal(parsedFiles.decision, 'replace')
    assert.ok(Buffer.byteLength(parsedFiles.streams.stdout) <= oldFileBaseline * 0.5)
    assert.equal(decodeNavigation(parsedFiles.streams.stdout, 'files'), files)
    assert.match(parsedFiles.streams.stdout, /@dir src\/modules\/payments\/components\//)
    assert.match(parsedFiles.streams.stdout, /a0\/index\.ts/)

    const searches = Array.from({ length: 24 }, (_, index) => {
      const path = `src/modules/payments/components/${String.fromCharCode(97 + (index % 26))}${Math.floor(index / 26)}/index.ts`
      return `${path}:${index + 1}:export const value_${index} = ${index}\n`
    }).join('')
    const oldSearchBaseline = Buffer.byteLength(searches)
    const parsedSearch = wasm.transform({
      filter: 'search-paths-v1',
      tool: 'pwsh',
      stdout: searches,
      stderr: '',
      exitCode: 0,
    })
    assert.equal(parsedSearch.decision, 'replace')
    assert.ok(Buffer.byteLength(parsedSearch.streams.stdout) < oldSearchBaseline * 0.8)
    assert.equal(decodeNavigation(parsedSearch.streams.stdout, 'search'), searches)
    assert.match(parsedSearch.streams.stdout, /@dir src\/modules\/payments\/components\//)
  } finally {
    wasm.dispose()
  }
})

test('E2 shortens the fixed header without regressing exact-prefix grouping or medium searches', () => {
  const wasm = createWasmCompactor()
  try {
    const path = 'src/feature/module.ts'
    const stdout = Array.from({ length: 10 }, (_, line) =>
      `${path}:${line + 1}:export const value_${line} = ${line}\n`).join('')
    const result = wasm.transform({
      filter: 'search-paths-v1',
      tool: 'pwsh',
      stdout,
      stderr: '',
      exitCode: 0,
    })
    assert.equal(result.decision, 'replace')
    assert.equal(decodeNavigation(result.streams.stdout, 'search'), stdout)
    const oldHeader = '[search: @file sets the path until @end. Line numbers and text unchanged.]\n'
    const oldExactPrefix = `${oldHeader}@file ${path}\n${Array.from({ length: 10 }, (_, line) =>
      `${line + 1}:export const value_${line} = ${line}\n`).join('')}@end\n`
    assert.ok(
      Buffer.byteLength(result.streams.stdout) < Buffer.byteLength(oldExactPrefix),
      'medium search must be shorter than the previous exact-prefix encoding',
    )
    assert.match(result.streams.stdout, /^\[search: @file path:line; @dir prefix\+suffix; @end resets\]/)
  } finally {
    wasm.dispose()
  }
})

test('navigation filters keep ambiguous, mixed-marker, mixed-EOL, and reserved inputs unchanged', () => {
  const wasm = createWasmCompactor()
  try {
    const path = 'src/a.ts'
    const marked = Array.from({ length: 24 }, (_, line) =>
      `${line % 2 === 0 ? '> ' : '  '}${path}:${line + 1}:match ${line}\n`).join('')
    const ambiguous = Array.from({ length: 24 }, (_, line) => `dir/foo:1:2:text ${line}\n`).join('')
    const mixedEol = Array.from({ length: 24 }, (_, line) =>
      `${path}:${line + 1}:line ${line}${line % 2 === 0 ? '\r\n' : '\n'}`).join('')
    const reserved = Array.from({ length: 24 }, (_, line) => `@end:${line + 1}:line\n`).join('')
    for (const [stdout, variant] of [
      [marked, undefined],
      [ambiguous, undefined],
      [marked.replace('  src/a.ts:2:match 1\n', 'src/a.ts:2:match 1\n'), 'select-string'],
      [mixedEol, undefined],
      [reserved, undefined],
    ]) {
      const result = wasm.transform({
        filter: 'search-paths-v1', tool: 'pwsh', stdout, stderr: '', exitCode: 0,
        ...(variant ? { variant } : {}),
      })
      assert.equal(result.decision, 'keep')
    }
  } finally {
    wasm.dispose()
  }
})

test('dense-colon search lines stay unchanged without a quadratic parser path', () => {
  const wasm = createWasmCompactor()
  try {
    for (const repeated of [2_048, 4_096, 8_192]) {
      const stdout = `src/data.ts:1:${'a:'.repeat(repeated)}a\n`
      const result = wasm.transform({
        filter: 'search-paths-v1',
        tool: 'pwsh',
        stdout,
        stderr: '',
        exitCode: 0,
      })
      assert.equal(result.decision, 'keep')
    }
  } finally {
    wasm.dispose()
  }
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { createWasmCompactor } from '../lib/compactor/wasm-host.js'

function decodeNavigation(text, kind) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(eol)
  const trailing = text.endsWith(eol)
  if (trailing) lines.pop()
  assert.match(lines.shift(), kind === 'files' ? /^\[paths:/ : /^\[search:/)
  const output = []
  let prefix = null
  for (const line of lines) {
    if (line.startsWith('@file ')) {
      prefix = line.slice('@file '.length)
      continue
    }
    if (line.startsWith('@dir ')) {
      prefix = line.slice('@dir '.length)
      continue
    }
    if (line === '@end') {
      prefix = null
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
    output.push(marker + prefix + ':' + line.slice(marker.length))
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

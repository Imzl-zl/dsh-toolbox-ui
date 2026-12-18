import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { gzipSync } from 'node:zlib'
import { extractNpmTarball } from '../scripts/npm-tarball.mjs'

function archive(entries) {
  const blocks = []
  for (const { path, text } of entries) {
    const header = Buffer.alloc(512)
    header.write(path, 0, 100, 'utf8')
    header.write('0000644\0', 100, 8, 'ascii')
    header.write('0000000\0', 108, 8, 'ascii')
    header.write('0000000\0', 116, 8, 'ascii')
    header.write(`${Buffer.byteLength(text).toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
    header.write('00000000000\0', 136, 12, 'ascii')
    header.fill(0x20, 148, 156)
    header.write('0', 156, 1, 'ascii')
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    const body = Buffer.from(text)
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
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

test('npm tarball extraction writes a package and rejects path traversal before writing', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-npm-tarball-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const good = join(root, 'good.tgz')
  await writeFile(good, archive([{ path: 'package/lib/index.js', text: 'export default 1\n' }]))
  const extracted = await extractNpmTarball(good, join(root, 'extract-good'))
  assert.equal(await readFile(join(extracted, 'lib', 'index.js'), 'utf8'), 'export default 1\n')

  const bad = join(root, 'bad.tgz')
  await writeFile(bad, archive([{ path: 'package/../../escape.txt', text: 'escape' }]))
  await assert.rejects(
    extractNpmTarball(bad, join(root, 'extract-bad')),
    /路径穿越/,
  )
  assert.equal(await exists(join(root, 'escape.txt')), false)
})

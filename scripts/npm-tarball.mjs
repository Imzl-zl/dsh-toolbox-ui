import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { gunzipSync } from 'node:zlib'

function tarString(buffer, offset, length) {
  const end = buffer.indexOf(0, offset)
  return buffer
    .subarray(offset, end < 0 || end > offset + length ? offset + length : end)
    .toString('utf8')
}

export function readNpmTarball(path, buffer) {
  const entries = []
  for (let offset = 0; offset + 512 <= buffer.length;) {
    const header = buffer.subarray(offset, offset + 512)
    const name = tarString(header, 0, 100)
    if (!name) break
    const prefix = tarString(header, 345, 155)
    const entryPath = prefix ? `${prefix}/${name}` : name
    const size = Number.parseInt(tarString(header, 124, 12).trim() || '0', 8)
    const type = String.fromCharCode(header[156] || 0)
    const dataOffset = offset + 512
    if (!Number.isSafeInteger(size) || size < 0 || dataOffset + size > buffer.length) {
      throw new Error(`npm tarball 条目长度无效：${path}:${entryPath}`)
    }
    entries.push({ path: entryPath, type, data: buffer.subarray(dataOffset, dataOffset + size) })
    offset = dataOffset + Math.ceil(size / 512) * 512
  }
  if (entries.length === 0) throw new Error(`npm tarball 没有可读取条目：${path}`)
  return entries
}

export async function readNpmTarballArchive(archivePath) {
  const compressed = await readFile(archivePath)
  return readNpmTarball(archivePath, gunzipSync(compressed))
}

function safeTarPath(root, entryPath, archivePath) {
  if (!entryPath.startsWith('package/')) {
    throw new Error(`npm tarball 条目不在 package/ 下：${archivePath}:${entryPath}`)
  }
  const rel = entryPath.slice('package/'.length).replaceAll('\\', '/')
  if (!rel || isAbsolute(rel) || rel.split('/').includes('..')) {
    throw new Error(`npm tarball 条目发生路径穿越：${archivePath}:${entryPath}`)
  }
  const target = resolve(root, ...rel.split('/'))
  const checked = relative(root, target)
  if (!checked || checked === '..' || checked.startsWith(`..${sep}`) || isAbsolute(checked)) {
    throw new Error(`npm tarball 条目逃出解包目录：${archivePath}:${entryPath}`)
  }
  return target
}

export async function extractNpmTarball(archivePath, destination) {
  const entries = await readNpmTarballArchive(archivePath)
  const root = resolve(destination)
  await mkdir(root, { recursive: true })
  for (const entry of entries) {
    const target = safeTarPath(root, entry.path, archivePath)
    if (entry.type === '5') {
      await mkdir(target, { recursive: true })
      continue
    }
    if (entry.type !== '0' && entry.type !== '\0') {
      throw new Error(`npm tarball 包含不支持的条目类型 ${JSON.stringify(entry.type)}：${archivePath}:${entry.path}`)
    }
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, entry.data, { flag: 'wx' })
  }
  return root
}

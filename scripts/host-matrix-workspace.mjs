import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, open, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

const MARKER = '.dsh-host-matrix.json'
const LOCK = '.dsh-host-matrix.lock'
const MARKER_KIND = 'dsh-host-matrix-workspace'
const MARKER_SCHEMA = 1

function pathKey(value) {
  return process.platform === 'win32' ? value.toLowerCase() : value
}

function samePath(left, right) {
  return pathKey(resolve(left)) === pathKey(resolve(right))
}

async function assertRealDirectory(path, label) {
  const info = await lstat(path)
  if (info.isSymbolicLink()) throw new Error(`${label}不能是符号链接或 junction：${path}`)
  if (!info.isDirectory()) throw new Error(`${label}不是目录：${path}`)
  const actual = await realpath(path)
  if (!samePath(actual, path)) throw new Error(`${label}解析后改变了位置：${path} -> ${actual}`)
  return actual
}

async function assertRealParent(path) {
  const parent = dirname(path)
  const actual = await assertRealDirectory(parent, '目标父目录')
  if (!samePath(actual, parent)) throw new Error(`目标父目录解析后改变了位置：${parent} -> ${actual}`)
}

async function pathKind(path) {
  try {
    return await lstat(path)
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

function identityOf(input) {
  return {
    host: input.host,
    cordis: input.cordis,
    loader: input.loader,
    include: input.include,
  }
}

function sameIdentity(left, right) {
  return ['host', 'cordis', 'loader', 'include'].every((key) => left?.[key] === right[key])
}

async function readMarker(directory) {
  const markerPath = join(directory, MARKER)
  const info = await pathKind(markerPath)
  if (!info) return null
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new Error(`矩阵归属标记不是普通文件：${markerPath}`)
  }
  let marker
  try {
    marker = JSON.parse(await readFile(markerPath, 'utf8'))
  } catch (error) {
    throw new Error(`矩阵归属标记无法解析：${markerPath}`, { cause: error })
  }
  if (
    marker?.kind !== MARKER_KIND
    || marker.schema !== MARKER_SCHEMA
    || typeof marker.token !== 'string'
    || marker.token.length < 16
  ) {
    throw new Error(`目录带有无效的矩阵归属标记，拒绝接管：${directory}`)
  }
  return marker
}

async function writeMarker(directory, token, identity) {
  const marker = {
    kind: MARKER_KIND,
    schema: MARKER_SCHEMA,
    token,
    createdAt: new Date().toISOString(),
    identity,
  }
  await writeFile(join(directory, MARKER), `${JSON.stringify(marker, null, 2)}\n`, { flag: 'wx' })
}

async function acquireLock(directory, token) {
  const lockPath = join(directory, LOCK)
  let handle
  try {
    handle = await open(lockPath, 'wx')
  } catch (error) {
    if (error?.code === 'EEXIST') {
      throw new Error(
        `矩阵目录正由另一个进程使用，或上次异常退出留下了锁：${lockPath}。`
        + '确认没有矩阵进程后，只删除该锁文件，再用 --no-install 复用。',
      )
    }
    throw error
  }
  try {
    await handle.writeFile(`${JSON.stringify({ kind: `${MARKER_KIND}-lock`, token })}\n`)
  } finally {
    await handle.close()
  }
  return lockPath
}

async function releaseLock(session) {
  const lockPath = join(session.path, LOCK)
  const info = await pathKind(lockPath)
  if (!info) return
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(`矩阵锁不是普通文件：${lockPath}`)
  let lock
  try {
    lock = JSON.parse(await readFile(lockPath, 'utf8'))
  } catch (error) {
    throw new Error(`矩阵锁无法解析，拒绝删除：${lockPath}`, { cause: error })
  }
  if (lock?.kind !== `${MARKER_KIND}-lock` || lock.token !== session.token) {
    throw new Error(`矩阵锁归属已变化，拒绝删除：${lockPath}`)
  }
  await rm(lockPath)
}

async function assertNoLinksOrSpecialFiles(path, label) {
  const info = await lstat(path)
  if (info.isSymbolicLink()) throw new Error(`${label}包含符号链接或 junction，拒绝覆盖：${path}`)
  if (info.isDirectory()) {
    for (const name of await readdir(path)) {
      await assertNoLinksOrSpecialFiles(join(path, name), label)
    }
    return
  }
  if (!info.isFile()) throw new Error(`${label}包含特殊文件，拒绝覆盖：${path}`)
}

function managedPath(root, entry) {
  const target = resolve(root, entry)
  const rel = relative(root, target)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || resolve(root, rel) !== target) {
    throw new Error(`拒绝操作矩阵目录之外的路径：${entry}`)
  }
  const first = rel.split(sep)[0]
  if (first === MARKER || first === LOCK || first === 'node_modules') {
    throw new Error(`拒绝清理矩阵控制或依赖路径：${entry}`)
  }
  return target
}

export async function prepareMatrixDirectory({
  requestedDir,
  install,
  identity: rawIdentity,
}) {
  const identity = identityOf(rawIdentity)
  for (const [key, value] of Object.entries(identity)) {
    if (typeof value !== 'string' || !value) throw new Error(`矩阵目录身份缺少 ${key}`)
  }
  const token = randomUUID()

  if (!requestedDir) {
    if (!install) {
      throw new Error('新的临时矩阵目录不能使用 --no-install；--no-install 只复用已有归属标记的安装树')
    }
    const temporaryRoot = await realpath(tmpdir())
    await assertRealDirectory(temporaryRoot, '系统临时目录')
    const prefix = `dsh-host-matrix-${identity.host.replace(/[^a-zA-Z0-9._-]/g, '_')}-`
    const path = await mkdtemp(join(temporaryRoot, prefix))
    await writeMarker(path, token, identity)
    const lockPath = await acquireLock(path, token)
    return {
      path,
      realPath: await realpath(path),
      temporaryRoot,
      token,
      identity,
      external: false,
      ephemeral: true,
      cleanup: true,
      reused: false,
      lockPath,
    }
  }

  const path = resolve(requestedDir)
  const existing = await pathKind(path)
  let reused = false
  let sessionToken = token
  if (!existing) {
    await assertRealParent(path)
    try {
      await mkdir(path)
    } catch (error) {
      throw new Error(`无法独占创建矩阵目录：${path}`, { cause: error })
    }
    await writeMarker(path, token, identity)
  } else {
    await assertRealDirectory(path, '矩阵目录')
    const entries = await readdir(path)
    if (entries.length === 0) {
      if (!install) {
        throw new Error('--no-install 只能复用带归属标记、已安装依赖的矩阵目录；空目录不满足安全复用条件')
      }
      await writeMarker(path, token, identity)
    } else {
      if (install) {
        throw new Error(
          '拒绝覆盖已存在的外部矩阵目录。请使用新的空目录；'
          + '只有带匹配归属标记且已装好依赖的目录可用 --no-install 安全复用。',
        )
      }
      const marker = await readMarker(path)
      if (!marker) {
        throw new Error('拒绝对不属于本矩阵的外部目录使用 --no-install：缺少归属标记')
      }
      if (!sameIdentity(marker.identity, identity)) {
        throw new Error('拒绝复用宿主组合不同的矩阵目录；请为这条宿主腿使用新目录')
      }
      sessionToken = marker.token
      const modules = await pathKind(join(path, 'node_modules'))
      if (!modules || modules.isSymbolicLink() || !modules.isDirectory()) {
        throw new Error('--no-install 要求目录内有真实存在的 node_modules；安装未完成或已被替换')
      }
      const realModules = await realpath(join(path, 'node_modules'))
      if (!samePath(realModules, join(path, 'node_modules'))) {
        throw new Error('node_modules 解析到矩阵目录之外，拒绝复用')
      }
      reused = true
    }
  }

  const lockPath = await acquireLock(path, sessionToken)
  const marker = await readMarker(path)
  if (!marker || marker.token !== sessionToken || !sameIdentity(marker.identity, identity)) {
    throw new Error(`矩阵归属标记在加锁前发生变化，拒绝使用：${path}`)
  }
  return {
    path,
    realPath: await realpath(path),
    temporaryRoot: null,
    token: sessionToken,
    identity,
    external: true,
    ephemeral: false,
    cleanup: false,
    reused,
    lockPath,
  }
}

export async function resetMatrixPayload(session, entries) {
  if (!session?.path || !session?.token) throw new Error('缺少有效的矩阵目录会话')
  await assertSessionRoot(session)
  for (const entry of entries) {
    const target = managedPath(session.path, entry)
    const info = await pathKind(target)
    if (!info) continue
    await assertNoLinksOrSpecialFiles(target, '矩阵负载')
    await rm(target, { recursive: true })
  }
}

async function assertSessionRoot(session) {
  const info = await lstat(session.path)
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error(`矩阵清理目标不再是普通目录：${session.path}`)
  }
  const actual = await realpath(session.path)
  if (!samePath(actual, session.realPath)) {
    throw new Error(`矩阵清理目标解析后改变：${session.realPath} -> ${actual}`)
  }
  const marker = await readMarker(actual)
  if (!marker || marker.token !== session.token || !sameIdentity(marker.identity, session.identity)) {
    throw new Error(`矩阵归属标记已变化，拒绝操作：${actual}`)
  }
}

async function assertOwnedForCleanup(session) {
  await assertSessionRoot(session)
  const actual = session.realPath
  if (!samePath(dirname(actual), session.temporaryRoot) || !basename(actual).startsWith('dsh-host-matrix-')) {
    throw new Error(`矩阵清理目标不在本次创建的临时叶目录内：${actual}`)
  }
}

export async function finishMatrixDirectory(session, { success, keep = false }) {
  await assertSessionRoot(session)
  await releaseLock(session)
  if (session.cleanup && success && !keep) {
    await assertOwnedForCleanup(session)
    await rm(session.path, { recursive: true })
    return {
      path: session.realPath,
      outcome: 'removed',
      reason: '本次创建的临时安装树在成功后清理',
    }
  }
  const reason = !session.cleanup
    ? '外部目录默认保留'
    : !success
      ? '验证失败，保留现场'
      : '--keep 要求保留安装树'
  return { path: session.realPath, outcome: 'retained', reason }
}


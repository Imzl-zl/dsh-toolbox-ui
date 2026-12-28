import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

function git(root, args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`)
  return result.stdout
}

export function verifySnapshot(project, snapshotsRoot) {
  const root = resolve(snapshotsRoot, project.snapshotDirectory)
  const head = git(root, ['rev-parse', 'HEAD']).trim()
  if (head !== project.commit) {
    throw new Error(`snapshot ${project.id} is ${head}, expected frozen commit ${project.commit}`)
  }
  if (git(root, ['status', '--porcelain']).trim().length > 0) {
    throw new Error(`snapshot ${project.id} is not clean; evaluation must not run modified trees`)
  }
  const tree = git(root, ['rev-parse', 'HEAD^{tree}']).trim()
  const listing = git(root, ['ls-tree', '-r', '--name-only', '-z', 'HEAD'])
  const files = listing.split('\0').filter(Boolean)
  return {
    id: project.id,
    repository: project.repository,
    tag: project.tag,
    commit: project.commit,
    license: project.license,
    root,
    tree,
    fileListSHA256: createHash('sha256').update(listing).digest('hex'),
    fileCount: files.length,
  }
}

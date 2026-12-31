// The development baseline already runs directly in the CLI job.
import { spawnSync } from 'node:child_process'
import { DEVELOPMENT_BASELINE, SUPPORTED_HOSTS } from './host-presets.mjs'

const artifact = process.env.DSH_RELEASE_ARTIFACT
if (!artifact) throw new Error('Missing prepared release artifact')
for (const host of SUPPORTED_HOSTS) {
  if (host === DEVELOPMENT_BASELINE) continue
  const result = spawnSync(process.execPath, [
    'scripts/host-matrix.mjs', '--cli-only', '--host', host, '--artifact', artifact,
  ], { stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('Navigation verification failed on ' + host)
}

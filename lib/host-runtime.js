import { interpolate } from '@deepseek-ai/cordis-plugin-loader'
import { resolveDshHome, resolveAgentsHome } from '@deepseek-ai/dsh-home-paths'
import { realpathSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export function hostEntryConfig(entry, ctx = {}) {
  return interpolate(entry.fiber?.ctx ?? entry.ctx ?? ctx, entry.fiber?.config ?? entry.options.config ?? {})
}

export function skillProviderConfigs(ctx) {
  const entries = [...(ctx?.loader?.entries?.() ?? [])].filter(entry =>
    (entry.options?.name === '@deepseek-ai/dsh-skill-filesystem' || entry.moduleNamespace?.name === 'skill-filesystem')
    && !(typeof entry.disabled === 'boolean' ? entry.disabled : entry.options.disabled === true))
  return entries.length ? entries.map(entry => hostEntryConfig(entry, ctx)) : [{}]
}

export function skillHomeRoots(config, env = process.env) {
  return { dshHome: resolveDshHome(config.dshHome, env), agentsHome: resolveAgentsHome(config.agentsHome, env) }
}

function canonical(path) {
  try { return realpathSync(path) } catch { return path }
}

export function registeredSkillWorkspaces(ctx, requested) {
  if (!requested.length) return []
  const registry = ctx?.get?.('workspaceRegistry')
  const known = new Set(registry.list().map(record => canonical(record.path)))
  return [...new Set(requested.map(canonical))].map(path => {
    if (!known.has(path)) throw new Error('toolbox: project skill target is not a registered workspace')
    return path
  })
}

export function profilePatchPath(ctx) {
  // Entry.options.id is local to each Include tree; only the fully qualified
  // root id identifies the Host-owned configuration include.
  const includes = [...ctx.loader.entries()].filter(entry => entry.id === 'include' && entry.options?.name === 'cordis:include')
  if (includes.length !== 1) throw new Error('toolbox: exactly one Host root include is required')
  const { path } = hostEntryConfig(includes[0], ctx)
  const filename = path.startsWith('file:') ? fileURLToPath(path) : path
  if (!isAbsolute(filename)) throw new Error('toolbox: root include path must be absolute')
  return join(dirname(filename), 'cordis.patch.yml')
}

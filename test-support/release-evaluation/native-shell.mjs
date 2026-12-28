import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, relative, resolve } from 'node:path'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeRoot from '@deepseek-ai/dsh-tool-registry-native'
import SubprocessLocal from '@deepseek-ai/dsh-subprocess-local'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import * as ShellEnv from '@deepseek-ai/dsh-shell-env'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import PwshLocal from '@deepseek-ai/dsh-pwsh-local'
import BashLocal from '@deepseek-ai/dsh-bash-local'
import * as ToolPwsh from '@deepseek-ai/dsh-tool-pwsh'
import * as ToolBash from '@deepseek-ai/dsh-tool-bash'

function assertTemporaryDirectory(path) {
  const root = resolve(tmpdir())
  const target = resolve(path)
  const rel = relative(root, target)
  if (!rel || rel === '..' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`refusing to remove non-temporary evaluation directory: ${target}`)
  }
}

export async function createNativeShellRunner({ platform = process.platform, cwd, maxOutputBytes, timeoutMs }) {
  if (platform !== process.platform) {
    throw new Error(`native shell capture for ${platform} cannot run on ${process.platform}`)
  }
  if (platform !== 'win32' && platform !== 'linux' && platform !== 'darwin') {
    throw new Error(`unsupported release evaluation platform: ${platform}`)
  }
  const inheritedGitEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.startsWith('GIT_CONFIG_')),
  )
  for (const key of Object.keys(inheritedGitEnv)) delete process.env[key]
  const restoreGitEnv = () => {
    for (const [key, value] of Object.entries(inheritedGitEnv)) process.env[key] = value
  }
  let home
  try {
    home = await mkdtemp(resolve(tmpdir(), 'dsh-release-eval-home-'))
  } catch (error) {
    restoreGitEnv()
    throw error
  }
  const tool = platform === 'win32' ? 'pwsh' : 'bash'
  const ctx = new Context()
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeRoot)
    await ctx.plugin(SubprocessLocal)
    await ctx.plugin(FsLocal, { cwd })
    await ctx.plugin(ShellEnv, { dshHome: home })
    await ctx.plugin(WorkingDirectory, { defaultDirectory: cwd })
    if (platform === 'win32') {
      await ctx.plugin(PwshLocal, { cwd, maxOutputBytes, timeoutMs })
      await ctx.plugin(ToolPwsh, {})
    } else {
      await ctx.plugin(BashLocal, { cwd, maxOutputBytes, timeoutMs })
      await ctx.plugin(ToolBash, {})
    }
  } catch (error) {
    try { await ctx.fiber.dispose() } catch {}
    restoreGitEnv()
    assertTemporaryDirectory(home)
    await rm(home, { recursive: true, force: true })
    throw error
  }

  let sequence = 0
  return {
    tool,
    async capture(command) {
      const callId = `release-eval-${++sequence}`
      const batch = await ctx.tools.execute({
        calls: [{
          type: 'tool-call',
          id: callId,
          name: tool,
          arguments: JSON.stringify({ command }),
        }],
        signal: new AbortController().signal,
      })
      const entry = batch.results[0]
      if (!entry || entry.result === undefined) {
        throw new Error(`native shell returned no result for ${callId}`)
      }
      const result = entry.result
      return {
        exec: {
          name: tool,
          callId,
          arguments: { command },
          agent: { session: { id: 'release-evaluation' } },
        },
        result,
        decision: result.isError
          ? { kind: 'accept', content: result.content }
          : { kind: 'accept', content: structuredClone(result.content) },
      }
    },
    async close() {
      await ctx.fiber.dispose()
      restoreGitEnv()
      assertTemporaryDirectory(home)
      await rm(home, { recursive: true, force: true })
    },
  }
}

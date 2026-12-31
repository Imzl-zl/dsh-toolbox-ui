import { SUPPORTED_HOSTS } from '../scripts/host-presets.mjs'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { composeEntries, readProfilePatches as readHostProfilePatches } from '@deepseek-ai/dsh-app-boot'
import { legSkipReason } from '../test-support/host-leg.mjs'
import { decodeNavigationDisplay } from '../test-support/release-evaluation/navigation-decoder.mjs'
import ToolboxPlugin, { OutputCompactorGateway } from '../lib/index.js'
import { readCompactorConfig, readCompactorConfigFromPatch } from '../lib/compactor/config.js'
import { renderForegroundText } from '../lib/compactor/post-execute.js'
import { CompactorAuditLog } from '../lib/compactor/audit.js'
import { SUPPORTED_FILTERS, getFilterAdmission } from '../lib/compactor/registry.js'
import { CompactorSidecarStore } from '../lib/compactor/sidecar.js'
import { detectHostVersion } from '../lib/compactor/host-version.js'
import { createWasmCompactor } from '../lib/compactor/wasm-host.js'

const execFileAsync = promisify(execFile)

const SKIP_03 = legSkipReason('0.3', '真实 AgentLoop + dsh-tool-registry-native 与会话事件集成属于 0.3 契约')

function textResponse(text) {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 2 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function toolCallResponse(callId, name, args) {
  const argumentsJson = JSON.stringify(args)
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: callId, name, argumentsDelta: argumentsJson },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name, arguments: argumentsJson } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

class ScriptedAdapter extends LlmAdapter {
  requests = []
  constructor(script) { super(); this.script = script }
  async resolveModel(provider, model) { return { provider, id: model, name: model } }
  async * stream(options) {
    this.requests.push(structuredClone(options))
    const entry = this.script.shift()
    if (entry === undefined) throw new Error('ScriptedAdapter exhausted')
    for (const chunk of entry) yield chunk
  }
}

function samplePytestStdout() {
  const lines = [
    'FFFFFFFFFFFF                                                             [100%]',
    '================================== FAILURES ===================================',
  ]
  for (let index = 0; index < 12; index += 1) {
    const id = String(index).padStart(2, '0')
    lines.push(
      `_______________________________ test_failure_${id} _______________________________`,
      '',
      `    def test_failure_${id}():`,
      `        expected = ${index}`,
      `        context_line = "verbose context for ${id}"`,
      `>       assert expected == ${index + 1}, "failure-${id} unique assertion"`,
      `E       AssertionError: failure-${id} unique assertion`,
      `E       assert ${index} == ${index + 1}`,
      '',
      `tests\\test_failures.py:${index * 4 + 2}: AssertionError`,
    )
  }
  lines.push('=========================== short test summary info ===========================')
  for (let index = 0; index < 12; index += 1) {
    const id = String(index).padStart(2, '0')
    lines.push(`FAILED tests/test_failures.py::test_failure_${id} - AssertionError: failure-${id} u...`)
  }
  lines.push('12 failed in 0.28s', '')
  return lines.join('\r\n')
}

function registerFakePwsh(ctx, handler) {
  ctx.tools.register(defineTool({
    name: 'pwsh',
    description: 'Foreground pwsh fixture with canonical DSH value shape',
    parameters: {
      command: { type: 'string', required: true },
      description: { type: 'string' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          kind: { type: 'string', required: true },
          exitCode: { required: true, oneOf: [{ type: 'integer' }, { type: 'null' }] },
          signal: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
          timedOut: { type: 'boolean', required: true },
          aborted: { type: 'boolean', required: true },
          timeoutMs: { type: 'number', required: true },
          stdout: {
            type: 'object',
            required: true,
            additionalProperties: false,
            properties: {
              text: { type: 'string', required: true },
              truncated: { type: 'boolean', required: true },
              spillPath: { type: 'string' },
            },
          },
          stderr: {
            type: 'object',
            required: true,
            additionalProperties: false,
            properties: {
              text: { type: 'string', required: true },
              truncated: { type: 'boolean', required: true },
              spillPath: { type: 'string' },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderForegroundText(value, value.stdout.text, value.stderr.text) }],
    },
    async execute(args) {
      return handler(args)
    },
  }))
}

function renderHostForegroundText(value) {
  let body = value.stdout.text
  if (value.stderr.text.length > 0) {
    if (body.length > 0 && !body.endsWith('\n')) body += '\n'
    body += `[stderr]\n${value.stderr.text}`
  }
  if (body.length === 0) body = '(no output)'
  const markers = []
  if (value.timedOut) markers.push(`[timed out after ${value.timeoutMs}ms]`)
  if (value.stopped !== undefined) markers.push(`[stopped: ${value.stopped}]`)
  if (value.signal !== null && value.signal !== undefined) {
    markers.push(`[killed by signal: ${value.signal}]`)
  } else if (value.exitCode !== 0 && value.exitCode !== undefined) {
    markers.push(`[exit code: ${value.exitCode}]`)
  }
  if (markers.length > 0) {
    if (!body.endsWith('\n')) body += '\n'
    body += markers.join('\n')
  }
  return body
}

function registerHostShell(ctx, name, handler) {
  ctx.tools.register(defineTool({
    name,
    description: `Independent ${name} host renderer backed by a real shell process`,
    parameters: {
      command: { type: 'string', required: true },
      description: { type: 'string' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          kind: { type: 'string', required: true },
          exitCode: { required: true, oneOf: [{ type: 'integer' }, { type: 'null' }] },
          signal: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
          timedOut: { type: 'boolean', required: true },
          aborted: { type: 'boolean', required: true },
          timeoutMs: { type: 'number', required: true },
          stdout: {
            type: 'object',
            required: true,
            additionalProperties: false,
            properties: {
              text: { type: 'string', required: true },
              truncated: { type: 'boolean', required: true },
              spillPath: { type: 'string' },
            },
          },
          stderr: {
            type: 'object',
            required: true,
            additionalProperties: false,
            properties: {
              text: { type: 'string', required: true },
              truncated: { type: 'boolean', required: true },
              spillPath: { type: 'string' },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderHostForegroundText(value) }],
    },
    async execute(args) {
      return handler(args)
    },
  }))
}

async function makeRealCompactorHost(t, {
  compactorConfig = {},
  script = [],
  pwshHandler,
  nativeToolAllow,
  profileDir,
  inheritedCompactorConfig,
  upperCompactorConfig,
  sidecarOccupied = false,
  failRecallRegistration = false,
  shellTools = null,
  nativeShell,
  hostContext,
  createWasm,
}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-compactor-host-'))
  const sidecarDir = join(dir, 'sidecar')
  const auditFile = join(dir, 'audit.jsonl')
  const [{ default: SessionStore }, { default: PersistedSessionDataService }, NativeRoot] = await Promise.all([
    import('@deepseek-ai/dsh-session-store'),
    import('@deepseek-ai/dsh-session-data-persisted'),
    import('@deepseek-ai/dsh-tool-registry-native'),
  ])
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeRoot, nativeToolAllow === undefined ? undefined : { allow: nativeToolAllow })
  if (profileDir) {
    await mkdir(join(profileDir, 'home'), { recursive: true })
    await writeFile(
      join(profileDir, 'package.json'),
      JSON.stringify({ name: 'dsh-compactor-profile-test', version: '0.0.0', dsh: { profile: { bundles: [] } } }, null, 2),
    )
    const profileContext = {
      name: 'compactor-test',
      dir: profileDir,
      patchPath: join(profileDir, 'cordis.patch.yml'),
      installAnchor: profileDir,
      cwd: profileDir,
      home: join(profileDir, 'home'),
      startedBundles: [],
      overlays: [],
      overlayPaths: [],
    }
    if (upperCompactorConfig !== undefined) {
      const overlayPath = join(profileDir, 'compactor-overlay.yml')
      await writeFile(
        overlayPath,
        JSON.stringify([{ id: 'mcp-manager-ui', config: { compactor: upperCompactorConfig } }], null, 2),
      )
      profileContext.overlayPaths.push(overlayPath)
    }
    const baseInsert = {
      insert: [{
        id: 'mcp-manager-ui',
        name: 'dsh-toolbox-ui',
        ...(inheritedCompactorConfig === undefined
          ? {}
          : { config: { compactor: inheritedCompactorConfig } }),
      }],
    }
    const compositionApi = {
      loadProfileDirectory: () => ({ patches: [], layers: [] }),
      readProfilePatches: () => [baseInsert, ...readHostProfilePatches('dsh', profileContext)],
      composeEntries: layers => composeEntries(layers),
      reconcileProfilePatches: async () => [],
    }
    await ctx.plugin({
      name: 'compactor-profile-fixture',
      apply(inner) {
        inner.provide('profileContext', profileContext)
        inner.provide('loader', {
          entries: () => [{
            id: 'include',
            options: {
              id: 'include',
              name: 'cordis:include',
              config: { path: pathToFileURL(join(profileDir, 'cordis.yml')).href },
            },
          }],
          import: async () => compositionApi,
        })
      },
    })
  }
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
  if (nativeShell) {
    const shell = nativeShell.tool ?? (process.platform === 'win32' ? 'pwsh' : 'bash')
    assert.ok(shell === 'pwsh' || shell === 'bash', `unsupported native shell: ${shell}`)
    const [
      { default: SubprocessLocal },
      { default: FsLocal },
      ShellEnv,
      { default: WorkingDirectory },
      { default: PwshLocal },
      { default: BashLocal },
      ToolPwsh,
      ToolBash,
    ] = await Promise.all([
      import('@deepseek-ai/dsh-subprocess-local'),
      import('@deepseek-ai/dsh-fs-local'),
      import('@deepseek-ai/dsh-shell-env'),
      import('@deepseek-ai/dsh-working-directory'),
      import('@deepseek-ai/dsh-pwsh-local'),
      import('@deepseek-ai/dsh-bash-local'),
      import('@deepseek-ai/dsh-tool-pwsh'),
      import('@deepseek-ai/dsh-tool-bash'),
    ])
    await ctx.plugin(SubprocessLocal)
    await ctx.plugin(FsLocal, { cwd: dir })
    await ctx.plugin(ShellEnv, { dshHome: join(dir, 'home') })
    await ctx.plugin(WorkingDirectory, { defaultDirectory: dir })
    const shellConfig = { cwd: dir, ...nativeShell.config }
    if (shell === 'pwsh') {
      await ctx.plugin(PwshLocal, shellConfig)
      await ctx.plugin(ToolPwsh, {})
    } else {
      await ctx.plugin(BashLocal, shellConfig)
      await ctx.plugin(ToolBash, {})
    }
  } else if (shellTools) {
    for (const [name, handler] of Object.entries(shellTools)) registerHostShell(ctx, name, handler)
  } else {
    registerFakePwsh(ctx, pwshHandler)
  }
  if (sidecarOccupied) await writeFile(sidecarDir, 'occupied')
  if (failRecallRegistration) {
    const register = ctx.tools.register.bind(ctx.tools)
    ctx.tools.register = (definition) => {
      if (definition?.name === 'output_recall') {
        throw Object.assign(new Error('injected output_recall registration failure'), { code: 'ERR_RECALL_REGISTER' })
      }
      return register(definition)
    }
  }
  await ctx.plugin(OutputCompactorGateway, {
    compactor: compactorConfig,
    __compactorRuntime: {
      sidecar: { directory: sidecarDir },
      audit: { filePath: auditFile },
      ...(hostContext === undefined ? {} : { hostContext }),
      ...(createWasm === undefined ? {} : { createWasm }),
    },
  })
  const adapter = new ScriptedAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  const handle = await ctx.agents.create({
    sessionId: 'compactor-host-session',
    agentOptions: { provider: 'mock', model: 'model' },
    meta: { cwd: dir },
  })
  t.after(async () => {
    try { await handle.dispose() } catch {}
    try { await ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })
  return { dir, sidecarDir, auditFile, ctx, adapter, handle, agent: handle.agent, gateway: ctx.get('outputCompactor') }
}

async function compositionRowConfig(profileDir, inheritedCompactorConfig, upperCompactorConfig) {
  const profileContext = {
    name: 'compactor-test',
    dir: profileDir,
    patchPath: join(profileDir, 'cordis.patch.yml'),
    installAnchor: profileDir,
    cwd: profileDir,
    home: join(profileDir, 'home'),
    startedBundles: [],
    overlays: [],
    overlayPaths: upperCompactorConfig === undefined ? [] : [join(profileDir, 'compactor-overlay.yml')],
  }
  const baseInsert = {
    insert: [{
      id: 'mcp-manager-ui',
      name: 'dsh-toolbox-ui',
      ...(inheritedCompactorConfig === undefined
        ? {}
        : { config: { compactor: inheritedCompactorConfig } }),
    }],
  }
  const patches = [baseInsert, ...readHostProfilePatches('dsh', profileContext)]
  return composeEntries([patches]).find(row => row.id === 'mcp-manager-ui')
    ?? { id: 'mcp-manager-ui', name: 'dsh-toolbox-ui', config: {} }
}

async function runTurn(agent, text) {
  const ends = () => agent.session.snapshotEvents().filter((event) => event.type === 'turn/end').length
  const before = ends()
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  const deadline = Date.now() + 45_000
  while (ends() === before) {
    if (Date.now() > deadline) throw new Error('turn did not finish within 45s')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function decodeNavigationOutput(text) {
  const lines = text.split('\n')
  const out = []
  let prefix = null
  let joinWithColon = false
  let start = 0
  const header = lines[0]?.replace(/\r$/, '')
  const kind = header?.startsWith('[paths:') ? 'files' : 'search'
  if (header?.startsWith('[search:') || header?.startsWith('[paths:')) start = 1
  for (let index = start; index < lines.length; index += 1) {
    const rawLine = lines[index]
    const carriageReturn = rawLine.endsWith('\r') ? '\r' : ''
    const line = carriageReturn ? rawLine.slice(0, -1) : rawLine
    if (line.startsWith('@file ')) {
      prefix = line.slice(line.indexOf(' ') + 1)
      joinWithColon = true
      continue
    }
    if (line.startsWith('@dir ')) {
      prefix = line.slice(line.indexOf(' ') + 1)
      joinWithColon = false
      continue
    }
    if (line === '@end') {
      prefix = null
      joinWithColon = false
      continue
    }
    if (prefix === null) {
      out.push(rawLine)
      continue
    }
    if (kind === 'files') {
      out.push(`${prefix}${line}${carriageReturn}`)
      continue
    }
    const marker = line.startsWith('> ') || line.startsWith('  ') ? line.slice(0, 2) : ''
    out.push(`${marker}${prefix}${joinWithColon ? ':' : ''}${line.slice(marker.length)}${carriageReturn}`)
  }
  return out.join('\n')
}

test('ToolboxPlugin mounts MCP, Skills, and OutputCompactor as isolated sibling sub-plugins', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-toolbox-siblings-'))
  const patch = join(dir, 'cordis.patch.yml')
  await writeFile(patch, '- id: mcp-manager-ui\n  config:\n    toolSearch:\n      maxResults: 10\n')
  const ctx = new Context()
  t.after(async () => {
    try { await ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })
  await ctx.plugin({
    name: 'host-stub',
    apply(inner) {
      inner.provide('loader', {
        entries: () => [{ id: 'include', options: { id: 'include', name: 'cordis:include', config: { path: pathToFileURL(patch).href } } }],
      })
      inner.provide('tools', { schemas: () => [], register: () => () => {}, guard: () => () => {}, getAll: () => [] })
    },
  })
  // skills intentionally omitted: MCP and OutputCompactor must still activate cleanly.
  await ctx.plugin(ToolboxPlugin, {})
  assert.notEqual(ctx.get('toolboxMcp'), undefined)
  assert.notEqual(ctx.get('outputCompactor'), undefined)
  assert.equal(ctx.get('skillsManager'), undefined)

  const status = await ctx.get('outputCompactor').status()
  assert.equal(status.mode, 'off')
  assert.equal(status.recallToolRegistered, false)
  assert.equal(status.wasm.ready, true)
})

test('unadmitted navigation rules preserve active output while shadow and explicit evaluation still compare them', { skip: SKIP_03 }, async (t) => {
  const command = 'git ls-files src/feature'
  const raw = Array.from({ length: 16 }, (_, index) =>
    `src/feature/module-${String(index).padStart(2, '0')}.ts`).join('\n') + '\n'
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['file-list-v1'] },
    hostContext: { platform: 'linux', hostVersion: '0.3.0-rc.4' },
    script: [
      toolCallResponse('admission-active', 'pwsh', { command }),
      textResponse('active done'),
      toolCallResponse('admission-shadow', 'pwsh', { command }),
      textResponse('shadow done'),
      toolCallResponse('admission-eval', 'pwsh', { command }),
      textResponse('eval done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 0,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: raw, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })
  const outputs = () => fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)

  await runTurn(fixture.agent, 'inspect files with unadmitted active navigation')
  assert.deepEqual(outputs(), [raw])
  assert.ok(fixture.ctx.tools.get('output_recall'), 'Active keeps recovery available for every built-in capability')
  const activeStats = await fixture.gateway.stats()
  assert.equal(activeStats.replaced, 0)
  assert.equal(activeStats.byReason['filter-not-admitted'], 1)
  assert.equal(activeStats.sidecar.count, 0)
  const auditEntries = (await readFile(fixture.auditFile, 'utf8'))
    .trim()
    .split('\n')
    .map(line => JSON.parse(line))
  assert.equal(auditEntries.length, 1)
  assert.equal(auditEntries[0].decision, 'bypass')
  assert.equal(auditEntries[0].reason, 'filter-not-admitted')
  assert.deepEqual(auditEntries[0].attempted, [])
  assert.equal(auditEntries[0].adoptedFilter, null)
  assert.deepEqual(auditEntries[0].rejections, [{
    filter: 'file-list-v1',
    stage: 'admission',
    reason: 'filter-not-admitted',
    diagnostics: [],
  }])

  await fixture.gateway.updateSettings({ settings: { mode: 'shadow' } })
  await runTurn(fixture.agent, 'inspect files in shadow mode')
  assert.deepEqual(outputs(), [raw, raw])
  const shadowStats = await fixture.gateway.stats()
  assert.equal(shadowStats.shadowMatches, 1)
  assert.equal(shadowStats.byFilter['file-list-v1']?.shadowMatches, 1)
  assert.equal(shadowStats.byReason['filter-not-admitted'], 1)
  assert.equal(shadowStats.byMode.active.bypassBytesByReason['filter-not-admitted'], Buffer.byteLength(raw))
  assert.equal(shadowStats.byMode.shadow.bypassBytesByReason['filter-not-admitted'], undefined)
  assert.equal(shadowStats.shadowByAdmission.observationOnly.shadowSavedBytes, shadowStats.shadowSavedBytes)
  assert.equal(shadowStats.shadowByAdmission.admitted, undefined)
  assert.equal(shadowStats.sidecar.count, 0)

  await fixture.gateway.startEvaluation({ candidateFilters: ['terminal-clean-v1'], ttlMinutes: 1 })
  await runTurn(fixture.agent, 'evaluate files while production observes all built-ins')
  assert.deepEqual(outputs(), [raw, raw, raw])
  const evaluated = (await fixture.gateway.status()).evaluation
  assert.equal(evaluated.state, 'active')
  assert.equal(evaluated.evaluatedCalls, 1)
  assert.equal(evaluated.unevaluatedCalls, 0)
  assert.ok(evaluated.deltaBytes < 0, 'explicit evaluation compares a restricted candidate with the all-built-ins baseline')
})

test('one navigation rule admits its verified template while preserving an unverified source-tool template', { skip: SKIP_03 }, async (t) => {
  const raw = Array.from({ length: 24 }, (_, line) =>
    `src/modules/module-${String(line % 24).padStart(2, '0')}.ts:${line + 1}:export const value_${line} = ${line}`,
  ).join('\n') + '\n'
  const handler = () => ({
    kind: 'foreground',
    exitCode: 0,
    signal: null,
    timedOut: false,
    aborted: false,
    timeoutMs: 30_000,
    stdout: { text: raw, truncated: false },
    stderr: { text: '', truncated: false },
  })
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['search-paths-v1'] },
    hostContext: { platform: 'win32', hostVersion: '0.4.0-rc.1' },
    shellTools: { pwsh: handler, bash: handler },
    script: [
      toolCallResponse('partial-admitted', 'pwsh', {
        command: 'rg -n --no-heading --color never --sort path -F "export " src',
      }),
      toolCallResponse('partial-unadmitted', 'bash', {
        command: 'grep -nH -F -e "export " src/modules/module-00.ts',
      }),
      textResponse('partial admission done'),
    ],
  })

  await runTurn(fixture.agent, 'compare admitted and unadmitted templates in one rule')
  const results = fixture.agent.session.snapshotEvents()
    .filter(event => event.type === 'tool/result')
    .map(event => event.data.message.content[0].text)
  assert.equal(results.length, 2)
  assert.ok(Buffer.byteLength(results[0]) < Buffer.byteLength(raw))
  assert.equal(decodeNavigationOutput(results[0]), raw)
  assert.equal(results[1], raw)
  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 1)
  assert.equal(stats.byFilter['search-paths-v1']?.replaced, 1)
  assert.equal(stats.byReason['filter-not-admitted'], 1)
  assert.equal(stats.sidecar.count, 0)
  const audit = (await readFile(fixture.auditFile, 'utf8'))
    .trim()
    .split('\n')
    .map(line => JSON.parse(line))
  assert.equal(audit.length, 2)
  assert.equal(audit[1].reason, 'filter-not-admitted')
  assert.deepEqual(audit[1].attempted, [])
})

test('active navigation admission requires an exact verified host version and fails closed without one', { skip: SKIP_03 }, async (t) => {
  const command = 'git ls-files src/feature'
  const raw = Array.from({ length: 14 }, (_, index) =>
    `src/feature/module-${String(index).padStart(2, '0')}.ts`).join('\n') + '\n'
  const handler = () => ({
    kind: 'foreground',
    exitCode: 0,
    signal: null,
    timedOut: false,
    aborted: false,
    timeoutMs: 30_000,
    stdout: { text: raw, truncated: false },
    stderr: { text: '', truncated: false },
  })
  const versionMismatch = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['file-list-v1'] },
    hostContext: { platform: 'win32', hostVersion: '0.4.0-alpha.3' },
    script: [
      toolCallResponse('admission-version', 'pwsh', { command }),
      textResponse('done'),
    ],
    pwshHandler: handler,
  })
  const status = await versionMismatch.gateway.status()
  const spec = status.supportedFilterSpecs.find(entry => entry.id === 'file-list-v1')
  assert.equal(spec.admission.candidate, true)
  assert.equal(spec.admission.activeAllowed, false)
  assert.equal(spec.admission.recommendation, 'unknown')
  assert.equal(spec.admission.currentPlatform, 'win32')
  assert.equal(spec.admission.currentHostVersion, '0.4.0-alpha.3')
  assert.equal(spec.admission.verifiedVersion, null)
  assert.ok(spec.admission.verifiedVersions.includes('0.3.0-rc.4'))
  assert.ok(spec.admission.verifiedVersions.includes('0.4.0-rc.1'))
  await runTurn(versionMismatch.agent, 'inspect files on a different host version')
  const delivered = versionMismatch.agent.session.snapshotEvents()
    .find((event) => event.type === 'tool/result').data.message.content[0].text
  assert.equal(delivered, raw)
  const stats = await versionMismatch.gateway.stats()
  assert.equal(stats.replaced, 0)
  assert.equal(stats.byReason['filter-not-admitted'], 1)

  const unavailableVersion = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['file-list-v1'] },
    hostContext: { platform: 'win32', hostVersion: null },
  })
  const unavailableSpec = (await unavailableVersion.gateway.status()).supportedFilterSpecs
    .find(entry => entry.id === 'file-list-v1')
  assert.equal(unavailableSpec.admission.candidate, true)
  assert.equal(unavailableSpec.admission.activeAllowed, false)
  assert.equal(unavailableSpec.admission.recommendation, 'unknown')
  assert.equal(unavailableSpec.admission.currentHostVersion, null)
})

test('legacy filter lists no longer restrict Active while per-call admission still protects navigation', { skip: SKIP_03 }, async (t) => {
  const rawFiles = Array.from({ length: 16 }, (_, index) =>
    `src/feature/module-${String(index).padStart(2, '0')}.ts`).join('\n') + '\n'
  const rawSearch = Array.from({ length: 16 }, (_, index) =>
    `src/feature/module-${String(index).padStart(2, '0')}.ts:${index + 1}:export const value_${index} = ${index}`).join('\n') + '\n'
  const rawPytest = samplePytestStdout()
  const files = 'git ls-files src/feature'
  const search = 'rg -n -F "export " src/feature'
  const pytest = 'python -m pytest -q'
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['file-list-v1'] },
    hostContext: { platform: 'linux', hostVersion: '0.3.0-rc.4' },
    script: [
      toolCallResponse('entry-manual', 'pwsh', { command: files }),
      toolCallResponse('entry-search', 'pwsh', { command: search }),
      toolCallResponse('entry-legacy', 'pwsh', { command: pytest }),
      textResponse('active done'),
    ],
    pwshHandler: (args) => {
      if (args.command === files) {
        return {
          kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
          stdout: { text: rawFiles, truncated: false }, stderr: { text: '', truncated: false },
        }
      }
      if (args.command === search) {
        return {
          kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
          stdout: { text: rawSearch, truncated: false }, stderr: { text: '', truncated: false },
        }
      }
      if (args.command === pytest) {
        return {
          kind: 'foreground', exitCode: 1, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
          stdout: { text: rawPytest, truncated: false }, stderr: { text: '', truncated: false },
        }
      }
      throw new Error(`unexpected command: ${args.command}`)
    },
  })

  await runTurn(fixture.agent, 'run all built-ins from a legacy single-filter Active profile')

  const delivered = fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  assert.equal(delivered.length, 3)
  assert.equal(delivered[0], rawFiles, 'unadmitted file-list output must stay raw')
  assert.equal(delivered[1], rawSearch, 'unadmitted search output must stay raw')
  assert.ok(delivered[2].includes('recall: output_recall id='), delivered[2])
  assert.ok(delivered[2].includes('[exit code: 1]'))
  assert.ok(Buffer.byteLength(delivered[2]) < Buffer.byteLength(rawPytest))
  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 1, 'the legacy list must not exclude the legacy pytest rule')
  assert.equal(stats.byFilter['pytest-v1']?.replaced, 1)
  assert.equal(stats.byReason['filter-not-admitted'], 2)
})

test('inherited legacy filters are ignored for selection but Active still preserves raw output without admission', { skip: SKIP_03 }, async (t) => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-compactor-profile-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  await writeFile(join(profileDir, 'cordis.patch.yml'), '# inherited profile settings only\n[]\n')
  const inherited = { mode: 'active', filters: ['file-list-v1'] }
  const raw = Array.from({ length: 14 }, (_, index) =>
    `src/feature/module-${String(index).padStart(2, '0')}.ts`).join('\n') + '\n'
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: inherited,
    profileDir,
    inheritedCompactorConfig: inherited,
    hostContext: { platform: 'linux', hostVersion: '0.3.0-rc.4' },
    script: [
      toolCallResponse('inherited-admission', 'pwsh', { command: 'git ls-files src/feature' }),
      textResponse('done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 0,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: raw, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })
  const status = await fixture.gateway.status()
  assert.equal(status.mode, 'active')
  assert.deepEqual(status.filters, [...SUPPORTED_FILTERS])
  assert.equal(status.supportedFilterSpecs.find(entry => entry.id === 'file-list-v1').admission.activeAllowed, false)
  await runTurn(fixture.agent, 'run inherited navigation on an unknown host')
  const delivered = fixture.agent.session.snapshotEvents()
    .find((event) => event.type === 'tool/result').data.message.content[0].text
  assert.equal(delivered, raw)
  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 0)
  assert.equal(stats.byReason['filter-not-admitted'], 1)
})

test('gateway status reports admission from the installed host platform and version', { skip: SKIP_03 }, async (t) => {
  const fixture = await makeRealCompactorHost(t, { compactorConfig: { mode: 'off', filters: [] } })
  const status = await fixture.gateway.status()
  const hostVersion = detectHostVersion()
  for (const id of ['search-paths-v1', 'file-list-v1', 'pytest-v1']) {
    const spec = status.supportedFilterSpecs.find(entry => entry.id === id)
    assert.deepEqual(spec.admission, getFilterAdmission(id, { platform: process.platform, hostVersion }))
  }
})

test('settings reject legacy filter writes and lock mode updates with the saved settings snapshot', { skip: SKIP_03 }, async (t) => {
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'off', filters: ['pytest-v1'] },
  })
  const initial = (await fixture.gateway.settings()).settings
  await assert.rejects(
    fixture.gateway.updateSettings({ settings: { filters: ['pytest-v1', 'search-paths-v1'] } }),
    /filters 已由运行模式统一管理/,
  )
  await assert.rejects(
    fixture.gateway.updateSettings({
      settings: { mode: 'shadow' },
      expectedFilters: ['pytest-v1'],
    }),
    /filters 已由运行模式统一管理/,
  )
  await fixture.gateway.updateSettings({
    settings: { mode: 'shadow' },
    expectedSettings: initial,
  })
  await assert.rejects(
    fixture.gateway.updateSettings({
      settings: { mode: 'active' },
      expectedSettings: initial,
    }),
    error => error?.code === 'COMPACTOR_SETTINGS_CONFLICT',
  )
  const current = await fixture.gateway.settings()
  assert.equal(current.settings.mode, 'shadow')
  assert.deepEqual(current.settings.filters, [...SUPPORTED_FILTERS])
})

test('two live gateways refresh composition, reject stale mode writes, and clean legacy filters only on save', { skip: SKIP_03 }, async (t) => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-compactor-profile-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const patchFile = join(profileDir, 'cordis.patch.yml')
  await writeFile(patchFile, `# preserved comment
- id: mcp-manager-ui
  config:
    toolSearch:
      maxResults: 12
    compactor:
      mode: off
      filters:
        - pytest-v1
      recall:
        ttlHours: 48
`)
  const initial = readCompactorConfigFromPatch(await readFile(patchFile, 'utf8'))
  const first = await makeRealCompactorHost(t, { compactorConfig: initial, profileDir })
  const second = await makeRealCompactorHost(t, { compactorConfig: initial, profileDir })
  const initialSettings = (await first.gateway.settings()).settings

  await first.gateway.updateSettings({
    settings: { mode: 'shadow' },
    expectedSettings: initialSettings,
  })
  await assert.rejects(
    second.gateway.updateSettings({
      settings: { mode: 'active' },
      expectedSettings: initialSettings,
    }),
    error => error?.code === 'COMPACTOR_SETTINGS_CONFLICT',
  )

  const afterConflict = readCompactorConfigFromPatch(await readFile(patchFile, 'utf8'))
  assert.equal(afterConflict.mode, 'shadow')
  assert.deepEqual(afterConflict.filters, [...SUPPORTED_FILTERS])
  assert.equal(afterConflict.recall.ttlHours, 48)
  const firstPatch = await readFile(patchFile, 'utf8')
  assert.doesNotMatch(firstPatch, /filters:/, 'a real save removes the legacy list from this layer')

  const [secondStatus, secondSettings, secondStats] = await Promise.all([
    second.gateway.status(),
    second.gateway.settings(),
    second.gateway.stats(),
  ])
  assert.ok(secondStats.coverage)
  assert.equal(secondStatus.mode, 'off')
  assert.deepEqual(secondStatus.filters, [], 'status must report the Off runtime snapshot')
  assert.equal(secondStatus.runtimeMismatch, true)
  assert.equal(secondStatus.effectiveSettings.mode, 'shadow')
  assert.deepEqual(secondStatus.effectiveSettings.filters, [...SUPPORTED_FILTERS])
  assert.equal(secondSettings.settings.mode, 'shadow')
  assert.deepEqual(secondSettings.liveSettings.filters, [], 'refresh must expose the live snapshot separately from the composed config')
  assert.equal(secondSettings.configSource, 'composition')

  await second.gateway.syncLive()
  const syncedSnapshot = (await second.gateway.settings()).settings
  await second.gateway.updateSettings({
    settings: { recall: { ttlHours: 24 } },
    expectedSettings: syncedSnapshot,
  })
  const finalConfig = readCompactorConfigFromPatch(await readFile(patchFile, 'utf8'))
  assert.equal(finalConfig.mode, 'shadow')
  assert.deepEqual(finalConfig.filters, [...SUPPORTED_FILTERS])
  assert.equal(finalConfig.recall.ttlHours, 24)
  const finalPatch = await readFile(patchFile, 'utf8')
  assert.doesNotMatch(finalPatch, /filters:/)
  assert.match(finalPatch, /# preserved comment/)
  assert.match(finalPatch, /maxResults: 12/)
})

test('shared profile keeps stale mode or retention writes from overwriting another window', { skip: SKIP_03 }, async (t) => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-compactor-settings-intent-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const patchFile = join(profileDir, 'cordis.patch.yml')
  await writeFile(patchFile, `# shared intent
- id: mcp-manager-ui
  config:
    compactor:
      mode: off
      filters:
        - pytest-v1
      recall:
        ttlHours: 48
`)
  const initial = readCompactorConfigFromPatch(await readFile(patchFile, 'utf8'))
  const first = await makeRealCompactorHost(t, {
    compactorConfig: initial,
    profileDir,
    nativeToolAllow: ['pwsh', 'output_recall'],
  })
  const rawStdout = samplePytestStdout()
  const second = await makeRealCompactorHost(t, {
    compactorConfig: initial,
    profileDir,
    nativeToolAllow: ['pwsh', 'output_recall'],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 1,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: rawStdout, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })
  const snapshot = (await first.gateway.settings()).settings

  await first.gateway.updateSettings({
    settings: { mode: 'active' },
    expectedSettings: snapshot,
  })
  await assert.rejects(
    second.gateway.updateSettings({ settings: { filters: ['pytest-v1'] } }),
    /filters 已由运行模式统一管理/,
  )
  await assert.rejects(
    second.gateway.updateSettings({
      settings: { mode: 'shadow' },
      expectedSettings: snapshot,
    }),
    error => error?.code === 'COMPACTOR_SETTINGS_CONFLICT',
  )
  const afterConflict = readCompactorConfigFromPatch(await readFile(patchFile, 'utf8'))
  assert.equal(afterConflict.mode, 'active')
  assert.deepEqual(afterConflict.filters, [...SUPPORTED_FILTERS])
  assert.doesNotMatch(await readFile(patchFile, 'utf8'), /filters:/)

  const secondBeforeSync = await second.gateway.status()
  assert.equal(secondBeforeSync.mode, 'off')
  assert.equal(secondBeforeSync.recallToolRegistered, false)
  assert.equal(secondBeforeSync.runtimeMismatch, true)

  second.adapter.script.push(
    toolCallResponse('rule-only-before-sync', 'pwsh', { command: 'python -m pytest -q' }),
    textResponse('before sync done'),
  )
  await runTurn(second.agent, 'run pytest without implicitly activating')
  const beforeSyncOutput = second.agent.session.snapshotEvents()
    .find(event => event.type === 'tool/result').data.message.content[0].text
  assert.equal(beforeSyncOutput, `${rawStdout}[exit code: 1]`)
  const beforeSyncStats = await second.gateway.stats()
  assert.equal(beforeSyncStats.sidecar.count, 0)
  assert.equal(beforeSyncStats.coverage.currentRecords, 0)

  await second.gateway.syncLive()
  const synced = await second.gateway.settings()
  assert.equal(synced.liveSettings.mode, 'active')
  assert.deepEqual(synced.liveSettings.filters, [...SUPPORTED_FILTERS])
  assert.equal(synced.runtimeMismatch, false)

  const firstCurrent = (await first.gateway.settings()).settings
  await first.gateway.updateSettings({
    settings: { recall: { ttlHours: 24 } },
    expectedSettings: firstCurrent,
  })
  await assert.rejects(
    second.gateway.updateSettings({
      settings: { recall: { ttlHours: 12 } },
      expectedSettings: synced.settings,
    }),
    error => error?.code === 'COMPACTOR_SETTINGS_CONFLICT',
  )
  const finalConfig = readCompactorConfigFromPatch(await readFile(patchFile, 'utf8'))
  assert.equal(finalConfig.mode, 'active')
  assert.equal(finalConfig.recall.ttlHours, 24)
  assert.deepEqual(finalConfig.filters, [...SUPPORTED_FILTERS])
  const drifted = await second.gateway.status()
  assert.equal(drifted.liveSettings.mode, 'active')
  assert.equal(drifted.liveSettings.recall.ttlHours, 48)
  assert.equal(drifted.effectiveSettings.recall.ttlHours, 24)
  assert.equal(drifted.runtimeMismatch, true)
})

test('settings updates preserve values inherited from the complete profile composition', { skip: SKIP_03 }, async (t) => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-compactor-profile-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const patchFile = join(profileDir, 'cordis.patch.yml')
  await writeFile(patchFile, '# inherited profile settings only\n[]\n')
  const inherited = {
    mode: 'off',
    filters: ['pytest-v1'],
    recall: { ttlHours: 48 },
  }
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: inherited,
    profileDir,
    inheritedCompactorConfig: inherited,
  })

  await fixture.gateway.updateSettings({ settings: { mode: 'shadow' } })
  const persistedPatch = await readFile(patchFile, 'utf8')
  const persisted = readCompactorConfigFromPatch(persistedPatch)
  assert.equal(persisted.mode, 'shadow')
  assert.deepEqual(persisted.filters, [...SUPPORTED_FILTERS])
  assert.equal(persisted.recall.ttlHours, 48)
  assert.doesNotMatch(persistedPatch, /filters:/, 'saving our layer must not copy or retain legacy filters')
  const composed = readCompactorConfig((await compositionRowConfig(profileDir, inherited)).config)
  assert.equal(composed.mode, 'shadow')
  assert.deepEqual(composed.filters, [...SUPPORTED_FILTERS])
  assert.equal(composed.recall.ttlHours, 48)
})

test('settings reject a higher profile layer overriding the submitted config and roll back disk, tools, and the next call', { skip: SKIP_03 }, async (t) => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-compactor-profile-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const patchFile = join(profileDir, 'cordis.patch.yml')
  const originalPatch = '# original patch\n- id: mcp-manager-ui\n  config:\n    toolSearch:\n      maxResults: 12\n'
  await writeFile(patchFile, originalPatch)
  const upper = { mode: 'off', recall: { enabled: false } }
  const rawStdout = samplePytestStdout()
  let executions = 0
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'off', filters: [], recall: { enabled: false } },
    profileDir,
    upperCompactorConfig: upper,
    script: [
      toolCallResponse('after-override-rejection', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('done'),
    ],
    pwshHandler: () => {
      executions += 1
      return {
        kind: 'foreground', exitCode: 1, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
        stdout: { text: rawStdout, truncated: false }, stderr: { text: '', truncated: false },
      }
    },
  })
  const beforeSettings = await fixture.gateway.settings()
  assert.equal(beforeSettings.configSource, 'composition')
  assert.equal(beforeSettings.settings.mode, 'off')
  assert.equal(beforeSettings.settings.recall.enabled, false)

  await assert.rejects(
    fixture.gateway.updateSettings({
      settings: { mode: 'active' },
    }),
    /最终组合|更高层|覆盖/,
  )

  assert.equal(await readFile(patchFile, 'utf8'), originalPatch, 'failed composition validation must restore the patch byte for byte')
  const after = await fixture.gateway.settings()
  assert.equal(after.settings.mode, 'off')
  assert.equal(after.settings.recall.enabled, false)
  assert.deepEqual(after.settings.filters, [])
  assert.equal(after.liveSettings.mode, 'off')
  assert.equal(after.liveSettings.recall.enabled, false)
  assert.equal((await fixture.gateway.status()).recallToolRegistered, false)
  assert.equal(fixture.ctx.tools.get('output_recall', fixture.agent), undefined)

  await runTurn(fixture.agent, 'run pytest after upper-layer rejection')
  const delivered = fixture.agent.session.snapshotEvents()
    .find((event) => event.type === 'tool/result').data.message.content[0].text
  assert.equal(delivered, `${rawStdout}[exit code: 1]`)
  assert.equal(executions, 1)
})

test('settings distinguish explicit close, clear, restored defaults, and deleting our override over inherited Active', { skip: SKIP_03 }, async (t) => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-compactor-profile-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const patchFile = join(profileDir, 'cordis.patch.yml')
  await writeFile(patchFile, '# inherited Active only\n[]\n')
  const inherited = {
    mode: 'active',
    filters: ['pytest-v1'],
    recall: { ttlHours: 48 },
  }
  const rawStdout = samplePytestStdout()
  let executions = 0
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: inherited,
    profileDir,
    inheritedCompactorConfig: inherited,
    script: [
      toolCallResponse('restart-defaults', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('done'),
    ],
    pwshHandler: () => {
      executions += 1
      return {
        kind: 'foreground', exitCode: 1, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
        stdout: { text: rawStdout, truncated: false }, stderr: { text: '', truncated: false },
      }
    },
  })
  const effective = async () => readCompactorConfig((await compositionRowConfig(profileDir, inherited)).config)

  assert.equal((await effective()).mode, 'active')
  await fixture.gateway.updateSettings({ settings: { mode: 'off' } })
  let composed = await effective()
  assert.equal(composed.mode, 'off', 'explicit close must win over inherited Active')
  assert.deepEqual(composed.filters, [])
  assert.equal(composed.recall.ttlHours, 48)

  await assert.rejects(
    fixture.gateway.updateSettings({ settings: { filters: [] } }),
    /filters 已由运行模式统一管理/,
  )

  await fixture.gateway.updateSettings({ settings: { recall: { ttlHours: 72 } } })
  composed = await effective()
  assert.equal(composed.mode, 'off')
  assert.deepEqual(composed.filters, [])
  assert.deepEqual(composed.recall, {
    enabled: true,
    ttlHours: 72,
    maxTotalBytes: 32 * 1024 * 1024,
    maxEntryBytes: 256 * 1024,
  }, 'restoring all defaults must persist explicit defaults instead of deleting the override')

  const explicitDefaultsPatch = await readFile(patchFile, 'utf8')
  assert.match(explicitDefaultsPatch, /compactor:/, 'restored defaults are an explicit override, not an absent config')
  assert.doesNotMatch(explicitDefaultsPatch, /filters:/)
  const rpc = await fixture.gateway.settings()
  assert.deepEqual(rpc.settings, composed)
  assert.deepEqual(rpc.persistedSettings, composed)
  assert.deepEqual(rpc.liveSettings, composed)
  assert.equal((await fixture.gateway.status()).recallToolRegistered, false)

  await writeFile(patchFile, '[]\n')
  const afterDeletingOverride = await fixture.gateway.settings()
  assert.equal(afterDeletingOverride.settings.mode, 'active', 'deleting the override reveals inherited configuration')
  assert.equal(afterDeletingOverride.persistedSettings.mode, 'off')
  assert.equal(afterDeletingOverride.liveSettings.mode, 'off')
  assert.equal(afterDeletingOverride.configSource, 'composition')
  await writeFile(patchFile, explicitDefaultsPatch)

  const restarted = await makeRealCompactorHost(t, {
    compactorConfig: composed,
    profileDir,
    inheritedCompactorConfig: inherited,
    script: [
      toolCallResponse('restart-defaults', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('done'),
    ],
    pwshHandler: () => {
      executions += 1
      return {
        kind: 'foreground', exitCode: 1, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
        stdout: { text: rawStdout, truncated: false }, stderr: { text: '', truncated: false },
      }
    },
  })
  await runTurn(restarted.agent, 'run pytest after restart with restored defaults')
  const delivered = restarted.agent.session.snapshotEvents()
    .find((event) => event.type === 'tool/result').data.message.content[0].text
  assert.equal(delivered, `${rawStdout}[exit code: 1]`)
  assert.equal(executions, 1)
  await assert.rejects(stat(restarted.auditFile), err => err.code === 'ENOENT')
  await assert.rejects(stat(restarted.sidecarDir), err => err.code === 'ENOENT')
})

test('Shadow cache inspection failure rolls back the mode and keeps the next Active lossy call raw', { skip: SKIP_03 }, async (t) => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-compactor-profile-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const patchFile = join(profileDir, 'cordis.patch.yml')
  await writeFile(patchFile, `- id: mcp-manager-ui
  config:
    compactor:
      mode: active
      filters:
        - pytest-v1
`)
  const initial = readCompactorConfigFromPatch(await readFile(patchFile, 'utf8'))
  const raw = samplePytestStdout()
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: initial,
    profileDir,
    sidecarOccupied: true,
    script: [
      toolCallResponse('after-scan-failure', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 1,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: raw, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })

  await assert.rejects(fixture.gateway.updateSettings({ settings: { mode: 'shadow' } }), /ENOTDIR/)
  const current = await fixture.gateway.settings()
  assert.equal(current.settings.mode, 'active')
  assert.deepEqual(current.settings.filters, [...SUPPORTED_FILTERS])
  assert.equal(readCompactorConfigFromPatch(await readFile(patchFile, 'utf8')).mode, 'active')

  await runTurn(fixture.agent, 'run pytest after the failed mode update')
  const delivered = fixture.agent.session.snapshotEvents()
    .find((event) => event.type === 'tool/result').data.message.content[0].text
  assert.equal(delivered, `${raw}[exit code: 1]`)
  await fixture.gateway._audit.flush()
  const entries = (await readFile(fixture.auditFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.equal(entries.at(-1).reason, 'sidecar-capacity-unknown')
})

test('recall registration failure rolls back settings, tools, disk, and the next real call', { skip: SKIP_03 }, async (t) => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-compactor-profile-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const patchFile = join(profileDir, 'cordis.patch.yml')
  await writeFile(patchFile, `- id: mcp-manager-ui
  config:
    compactor:
      mode: off
      filters:
        - pytest-v1
`)
  const initial = readCompactorConfigFromPatch(await readFile(patchFile, 'utf8'))
  const raw = samplePytestStdout()
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: initial,
    profileDir,
    failRecallRegistration: true,
    script: [
      toolCallResponse('after-register-failure', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 1,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: raw, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })

  await assert.rejects(fixture.gateway.updateSettings({ settings: { mode: 'active' } }), /injected output_recall registration failure/)
  const current = await fixture.gateway.settings()
  assert.equal(current.settings.mode, 'off')
  assert.equal((await fixture.gateway.status()).recallToolRegistered, false)
  assert.equal(fixture.ctx.tools.get('output_recall', fixture.agent), undefined)
  assert.equal(readCompactorConfigFromPatch(await readFile(patchFile, 'utf8')).mode, 'off')

  await runTurn(fixture.agent, 'run pytest after registration rollback')
  const delivered = fixture.agent.session.snapshotEvents()
    .find((event) => event.type === 'tool/result').data.message.content[0].text
  assert.equal(delivered, `${raw}[exit code: 1]`)
  assert.equal(delivered.includes('output_recall'), false)
  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, null, 'an off-mode turn with no audit record is unsampled, not a measured zero')
  assert.equal(stats.coverage.currentRecords, 0)
})

test('background recall refresh failures are contained and exposed as diagnostics', { skip: SKIP_03 }, async (t) => {
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'off', filters: ['search-paths-v1'] },
  })
  const store = new CompactorSidecarStore({ directory: fixture.sidecarDir })
  await store.save({
    sessionId: 'compactor-host-session',
    callId: 'live-entry',
    tool: 'pwsh',
    filter: 'pytest-v1',
    templateId: 'pwsh:pytest',
    exitCode: 1,
    originalStdout: 'original\n',
    originalStderr: '',
    originalContent: 'original\n',
  })

  t.mock.timers.enable({ apis: ['setTimeout'] })
  await fixture.gateway.updateSettings({ settings: { mode: 'shadow' } })
  assert.equal((await fixture.gateway.status()).recallToolRegistered, true)

  await rm(fixture.sidecarDir, { recursive: true, force: true })
  await writeFile(fixture.sidecarDir, 'occupied')
  t.mock.timers.tick(60_000)
  t.mock.timers.reset()

  await rm(fixture.sidecarDir, { force: true })
  await mkdir(fixture.sidecarDir)
  const status = await fixture.gateway.status()
  assert.equal(status.recallToolRegistered, true)
  assert.equal(status.diagnostics[0]?.code, 'ENOTDIR')
  assert.equal(status.diagnostics[0]?.phase, 'availability')
})

test('lossy cleanup preserves the complete response without recovery, including shadow size limits', { skip: SKIP_03 }, async (t) => {
  const raw = 'waiting for worker pool readiness...\n'.repeat(140)
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['terminal-clean-v1'], recall: { enabled: false } },
    script: ['disabled', 'quota'].flatMap(id => [
      toolCallResponse(id, 'pwsh', { command: 'docker logs container-a' }), textResponse('done'),
    ]),
    pwshHandler: () => ({
      kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
      stdout: { text: raw, truncated: false }, stderr: { text: '', truncated: false },
    }),
  })
  assert.equal((await fixture.gateway.status()).mode, 'shadow', 'legacy recall-disabled Active projects to Shadow')
  await runTurn(fixture.agent, 'run without recall')
  const outputs = () => fixture.agent.session.snapshotEvents()
    .filter(e => e.type === 'tool/result').map(e => e.data.message.content[0].text)
  assert.deepEqual(outputs(), [raw])
  await fixture.gateway.updateSettings({ settings: { mode: 'shadow', recall: { maxEntryBytes: 4096 } } })
  await runTurn(fixture.agent, 'estimate with a small cache')
  assert.deepEqual(outputs(), [raw, raw])
  const stats = await fixture.gateway.stats()
  assert.equal(stats.shadowMatches, 1)
  assert.equal(stats.byReason['recall-disabled'], undefined)
  assert.equal(stats.byReason['sidecar-entry-too-large'], 1)
  assert.equal(stats.sidecar.count, 0)
})

test('mode change during commit cancels replacement, records no stale statistic, and exposes cleanup failure by code', { skip: SKIP_03 }, async (t) => {
  const raw = 'Build step finishing     \r\n'.repeat(80)
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['terminal-clean-v1'] },
    nativeToolAllow: ['pwsh', 'output_recall'],
    script: [
      toolCallResponse('call-cleanup-failure', 'pwsh', { command: 'docker logs container-a' }),
      textResponse('done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
      stdout: { text: raw, truncated: false }, stderr: { text: '', truncated: false },
    }),
  })
  const store = fixture.gateway._sidecar
  const originalSave = store.savePrepared.bind(store)
  let changed = false
  t.mock.method(store, 'savePrepared', async (prepared) => {
    const saved = await originalSave(prepared)
    if (!changed) {
      changed = true
      await fixture.gateway.updateSettings({ settings: { mode: 'shadow' } })
    }
    return saved
  })
  t.mock.method(store, 'discard', async () => {
    throw Object.assign(new Error('injected delete failure'), { code: 'EACCES' })
  })

  await runTurn(fixture.agent, 'run a command whose cleanup will fail')
  const delivered = fixture.agent.session.snapshotEvents()
    .find((event) => event.type === 'tool/result').data.message.content[0].text
  assert.equal(delivered, raw)
  const stats = await fixture.gateway.stats()
  assert.equal(stats.totalCalls, null)
  assert.equal(stats.replaced, null)
  assert.equal(stats.sidecar.count, 1)
  await assert.rejects(stat(fixture.auditFile), err => err.code === 'ENOENT')
  const status = await fixture.gateway.status()
  assert.ok(status.diagnostics.some(entry => entry.code === 'EACCES' && entry.phase === 'cleanup'))
})

test('shadow mode records audit metrics without changing model output or registering output_recall', { skip: SKIP_03 }, async (t) => {
  const rawStdout = samplePytestStdout()
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'shadow', filters: ['pytest-v1'] },
    script: [
      toolCallResponse('call-shadow', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 1,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: rawStdout, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })

  await runTurn(fixture.agent, 'run pytest')
  const firstTools = fixture.adapter.requests[0].tools.map((tool) => tool.name)
  assert.equal(firstTools.includes('output_recall'), false, 'shadow mode must not pay output_recall schema cost')

  const resultEvent = fixture.agent.session.snapshotEvents().find((event) => event.type === 'tool/result')
  const delivered = resultEvent.data.message.content[0].text
  assert.equal(delivered, `${rawStdout}[exit code: 1]`, 'shadow mode must leave model-visible output untouched')

  const stats = await fixture.gateway.stats()
  assert.equal(stats.shadowMatches, 1)
  assert.equal(stats.replaced, 0)
  const auditText = await readFile(fixture.auditFile, 'utf8')
  assert.equal(auditText.includes('failure-00 unique assertion'), false, 'audit log must never persist raw command output')
  const entry = JSON.parse(auditText)
  assert.equal(entry.activeAllowed, true)
  assert.equal(stats.shadowByAdmission.admitted.shadowSavedBytes, Buffer.byteLength(delivered) - entry.afterBytes)
  assert.equal(stats.shadowByAdmission.admitted.shadowSavedTokens, stats.shadowSavedTokens)

  // An earlier v3 record for this same filter carries no evidence of admission at the time.
  delete entry.activeAllowed
  await writeFile(fixture.auditFile + '.1', JSON.stringify(entry) + '\n')
  const restored = new CompactorAuditLog({ filePath: fixture.auditFile })
  await restored.flush()
  const mixed = restored.snapshot()
  assert.equal(mixed.shadowSavedBytes, stats.shadowSavedBytes * 2)
  assert.equal(mixed.shadowByAdmission.unknown.shadowSavedBytes, stats.shadowSavedBytes)
  assert.equal(mixed.shadowByAdmission.admitted.shadowMatches, 1)
  assert.equal(mixed.incompleteRecords, 0)
})

test('opt-in session evaluation in Shadow compares the same captured input without a second execution', { skip: SKIP_03 }, async (t) => {
  const rawStdout = samplePytestStdout()
  let executions = 0
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'shadow', filters: [] },
    script: [
      toolCallResponse('call-eval-1', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('done'),
      toolCallResponse('call-eval-2', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('done'),
    ],
    pwshHandler: () => {
      executions += 1
      return {
        kind: 'foreground',
        exitCode: 1,
        signal: null,
        timedOut: false,
        aborted: false,
        timeoutMs: 30_000,
        stdout: { text: rawStdout, truncated: false },
        stderr: { text: '', truncated: false },
      }
    },
  })

  const started = await fixture.gateway.startEvaluation({
    candidateFilters: ['terminal-clean-v1'],
    ttlMinutes: 1,
  })
  assert.equal(started.persisted, false)
  assert.equal(started.live, 'armed')
  assert.equal(started.evaluation.state, 'armed')

  await runTurn(fixture.agent, 'evaluate pytest once')
  assert.equal(executions, 1, 'evaluation must reuse the captured result and never execute the command again')
  const firstResult = fixture.agent.session.snapshotEvents().find((event) => event.type === 'tool/result')
  const delivered = firstResult.data.message.content[0].text
  assert.equal(delivered, `${rawStdout}[exit code: 1]`, 'Shadow evaluation must not change production output')

  const evaluated = await fixture.gateway.stats()
  assert.equal(evaluated.evaluation.state, 'active')
  assert.equal(evaluated.evaluation.evaluatedCalls, 1)
  assert.equal(evaluated.evaluation.unevaluatedCalls, 0)
  assert.equal(evaluated.evaluation.candidateFinalBytes, Buffer.byteLength(delivered))
  assert.ok(evaluated.evaluation.baselineFinalBytes < evaluated.evaluation.candidateFinalBytes)
  assert.ok(evaluated.evaluation.deltaBytes < 0)
  assert.equal(evaluated.sidecar.count, 0, 'evaluation must not persist original output in the sidecar cache')

  let auditText = ''
  try {
    auditText = await readFile(fixture.auditFile, 'utf8')
  } catch {}
  assert.equal(auditText.includes('failure-00 unique assertion'), false)

  const stopped = await fixture.gateway.stopEvaluation()
  assert.equal(stopped.live, 'stopped')
  await runTurn(fixture.agent, 'run pytest without evaluation')
  assert.equal(executions, 2, 'each real tool call still executes exactly once')
  const afterStop = await fixture.gateway.stats()
  assert.equal(afterStop.evaluation.state, 'stopped')
  assert.equal(afterStop.evaluation.evaluatedCalls, 0)
  assert.deepEqual(afterStop.evaluation.candidateFilters, [])
})

test('session evaluation binds the host-confirmed session and ignores other sessions without writing sidecars', { skip: SKIP_03 }, async (t) => {
  const rawStdout = samplePytestStdout()
  let targetExecutions = 0
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'shadow', filters: [] },
    script: [
      toolCallResponse('other-truncated', 'pwsh', { command: 'git ls-files' }),
      toolCallResponse('other-mcp-error', 'mcp__fixture__boom', {}),
      toolCallResponse('other-running-job', 'job_output', {}),
      textResponse('other done'),
      toolCallResponse('target-eval', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('target done'),
    ],
    pwshHandler: (args) => {
      if (args.command === 'git ls-files') {
        return {
          kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
          stdout: { text: 'src/a.ts\nsrc/b.ts\n', truncated: true },
          stderr: { text: '', truncated: false },
        }
      }
      if (args.command !== 'python -m pytest -q') throw new Error(`unexpected command: ${args.command}`)
      targetExecutions += 1
      return {
        kind: 'foreground', exitCode: 1, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
        stdout: { text: rawStdout, truncated: false },
        stderr: { text: '', truncated: false },
      }
    },
  })
  fixture.ctx.tools.register(defineTool({
    name: 'mcp__fixture__boom',
    description: 'MCP error fixture',
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
    },
    async execute() {
      throw new Error('mcp fixture failure')
    },
  }))
  fixture.ctx.tools.register(defineTool({
    name: 'job_output',
    description: 'Running job fixture',
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute() {
      return { kind: 'foreground', job: { status: 'running' }, text: 'job still running' }
    },
  }))

  const started = await fixture.gateway.startEvaluation({
    candidateFilters: ['terminal-clean-v1'],
    ttlMinutes: 1,
  })
  assert.equal(started.evaluation.state, 'armed')
  assert.equal(started.evaluation.sessionBound, true)
  assert.equal((await fixture.gateway.status()).evaluation.state, 'armed')

  const otherHandle = await fixture.ctx.agents.create({
    sessionId: 'compactor-other-session',
    agentOptions: { provider: 'mock', model: 'model' },
    meta: { cwd: fixture.dir },
  })
  t.after(async () => { try { await otherHandle.dispose() } catch {} })
  await runTurn(otherHandle.agent, 'run protected and unsupported calls in another session')
  await otherHandle.dispose()

  const afterOther = await fixture.gateway.stats()
  assert.equal(afterOther.evaluation.state, 'armed')
  assert.equal(afterOther.evaluation.observedCalls, 0)
  assert.equal(afterOther.evaluation.evaluatedCalls, 0)
  assert.equal(afterOther.evaluation.unevaluatedCalls, 0)
  await assert.rejects(stat(fixture.sidecarDir), err => err.code === 'ENOENT')

  await runTurn(fixture.agent, 'run the target pytest call')
  const delivered = fixture.agent.session.snapshotEvents()
    .find((event) => event.type === 'tool/result').data.message.content[0].text
  assert.equal(delivered, `${rawStdout}[exit code: 1]`)
  assert.equal(targetExecutions, 1)
  const afterTarget = await fixture.gateway.stats()
  assert.equal(afterTarget.evaluation.state, 'active')
  assert.equal(afterTarget.evaluation.observedCalls, 1)
  assert.equal(afterTarget.evaluation.evaluatedCalls, 1)
  assert.equal(afterTarget.evaluation.unevaluatedCalls, 0)
  assert.ok(afterTarget.evaluation.deltaBytes < 0)
  assert.equal(afterTarget.sidecar.count, 0)
  await assert.rejects(stat(fixture.sidecarDir), err => err.code === 'ENOENT')
})

test('switching Off stops evaluation and leaves pre-existing audit and sidecar bytes untouched', { skip: SKIP_03 }, async (t) => {
  const rawStdout = samplePytestStdout()
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'shadow', filters: [] },
    script: [
      toolCallResponse('target-existing-files', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground', exitCode: 1, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
      stdout: { text: rawStdout, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })
  const auditBytes = Buffer.from('{"existingAudit":true}\n')
  await writeFile(fixture.auditFile, auditBytes)
  await mkdir(fixture.sidecarDir, { recursive: true })
  const sidecarFile = join(fixture.sidecarDir, 'aaaaaaaaaaaaaaaa.json')
  const sidecarBytes = Buffer.from('{"existingSidecar":true}\n')
  await writeFile(sidecarFile, sidecarBytes)

  await fixture.gateway.startEvaluation({ candidateFilters: ['terminal-clean-v1'], ttlMinutes: 1 })
  await fixture.gateway.updateSettings({ settings: { mode: 'off' } })
  await runTurn(fixture.agent, 'run pytest after Off stopped evaluation')
  const stopped = await fixture.gateway.status()
  assert.equal(stopped.evaluation.state, 'stopped')
  assert.equal(stopped.evaluation.evaluatedCalls, 0)
  assert.equal((await readFile(fixture.auditFile)).equals(auditBytes), true)
  assert.equal((await readFile(sidecarFile)).equals(sidecarBytes), true)
})

test('session evaluation freezes baseline and recall at start and counts protected calls as unevaluated', { skip: SKIP_03 }, async (t) => {
  const rawPytest = samplePytestStdout()
  const rawJson = `${JSON.stringify(Array.from({ length: 20 }, (_, index) => ({
    id: index,
    state: index % 2 === 0 ? 'ready' : 'waiting',
    message: `row-${index}-${'q'.repeat(22)}`,
  })), null, 2)}\n`
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'shadow', filters: [], recall: { enabled: true } },
    script: [
      toolCallResponse('eval-protected-reader', 'pwsh', { command: 'cat data.json' }),
      toolCallResponse('eval-frozen-rules', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('done'),
    ],
    pwshHandler: (args) => {
      if (args.command === 'cat data.json') {
        return {
          kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
          stdout: { text: rawJson, truncated: false }, stderr: { text: '', truncated: false },
        }
      }
      if (args.command === 'python -m pytest -q') {
        return {
          kind: 'foreground', exitCode: 1, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
          stdout: { text: rawPytest, truncated: false }, stderr: { text: '', truncated: false },
        }
      }
      throw new Error(`unexpected command: ${args.command}`)
    },
  })

  await fixture.gateway.startEvaluation({ candidateFilters: ['terminal-clean-v1'], ttlMinutes: 1 })
  await fixture.gateway.updateSettings({
    settings: { mode: 'shadow', recall: { ttlHours: 1 } },
  })
  await runTurn(fixture.agent, 'evaluate frozen rules after changing configuration')
  const delivered = fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  assert.equal(delivered[0], rawJson, 'protected file reads must remain unavailable to evaluation and unchanged')
  assert.equal(delivered[1], `${rawPytest}[exit code: 1]`)

  const evaluation = (await fixture.gateway.status()).evaluation
  assert.equal(evaluation.state, 'active')
  assert.equal(evaluation.observedCalls, 2)
  assert.equal(evaluation.evaluatedCalls, 1)
  assert.equal(evaluation.unevaluatedCalls, 1)
  assert.equal(evaluation.unevaluatedByReason['protected-reader'], 1)
  assert.equal(evaluation.unevaluatedByReason['recall-disabled'], undefined)
  assert.ok(evaluation.deltaBytes < 0, 'baseline filters and recall must stay frozen from start')
  assert.ok(evaluation.baselineElapsedMs > 0)
  assert.equal(evaluation.candidateFactsChecked, 0)
  assert.equal(evaluation.candidateFactsFailed, 0)
  assert.equal((await fixture.gateway.stats()).sidecar.count, 0)
})

test('evaluation wasm failures remain isolated from production and are counted as unevaluated', { skip: SKIP_03 }, async (t) => {
  const rawPytest = samplePytestStdout()
  const rawAnsi = Array.from({ length: 12 }, (_, index) =>
    `\x1b[32mStep ${index}\x1b[0m   \r\n\r\n\r\n`).join('')
  const missingWasm = join(tmpdir(), `dsh-compactor-missing-eval-${process.pid}-${Date.now()}.wasm`)
  const instances = []
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['terminal-clean-v1'] },
    createWasm: () => {
      const wasm = instances.length === 0
        ? createWasmCompactor()
        : createWasmCompactor({ wasmPath: missingWasm })
      instances.push(wasm)
      return wasm
    },
    script: [
      toolCallResponse('fault-production-before', 'pwsh', { command: 'echo hi && docker logs container-a' }),
      textResponse('production before done'),
      toolCallResponse('fault-eval-1', 'pwsh', { command: 'python -m pytest -q' }),
      toolCallResponse('fault-eval-2', 'pwsh', { command: 'python -m pytest -q' }),
      toolCallResponse('fault-eval-3', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('evaluation done'),
      toolCallResponse('fault-production-after', 'pwsh', { command: 'echo hi && docker logs container-a' }),
      textResponse('production after done'),
    ],
    pwshHandler: (args) => {
      if (args.command === 'python -m pytest -q') {
        return {
          kind: 'foreground', exitCode: 1, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
          stdout: { text: rawPytest, truncated: false }, stderr: { text: '', truncated: false },
        }
      }
      if (args.command === 'echo hi && docker logs container-a') {
        return {
          kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
          stdout: { text: rawAnsi, truncated: false }, stderr: { text: '', truncated: false },
        }
      }
      throw new Error(`unexpected command: ${args.command}`)
    },
  })
  const outputs = () => fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)

  await runTurn(fixture.agent, 'run production cleanup before evaluation')
  assert.match(outputs()[0], /\[compacted terminal-clean-v1:/)
  assert.equal(instances.length, 1, 'production owns one wasm instance before evaluation starts')

  await fixture.gateway.startEvaluation({ candidateFilters: ['pytest-v1'], ttlMinutes: 1 })
  assert.equal(instances.length, 2, 'session evaluation must create an independent wasm instance')
  await runTurn(fixture.agent, 'run failing evaluations')
  assert.equal(outputs().length, 4)
  for (const text of outputs().slice(1)) {
    assert.match(text, /\[compacted pytest-v1:/, 'production must stay independent from evaluation faults')
  }
  const during = await fixture.gateway.status()
  assert.equal(during.evaluation.observedCalls, 3)
  assert.equal(during.evaluation.evaluatedCalls, 0)
  assert.equal(during.evaluation.unevaluatedCalls, 3)
  assert.equal(during.evaluation.unevaluatedByReason['evaluation-error'], 3)
  assert.match(during.evaluation.lastError, /wasm/)
  assert.equal(instances[1].status().degraded, true, 'repeated evaluation faults degrade only the evaluation instance')
  assert.equal(during.wasm.ready, true)
  assert.equal(during.wasm.degraded, false)
  assert.equal(during.wasm.consecutiveTraps, 0)

  await runTurn(fixture.agent, 'run production cleanup after evaluation failures')
  assert.match(outputs().at(-1), /\[compacted terminal-clean-v1:/)
  const after = await fixture.gateway.status()
  assert.equal(after.wasm.ready, true)
  assert.equal(after.wasm.degraded, false)
  assert.equal(after.wasm.consecutiveTraps, 0)
  assert.equal(instances[0].status().degraded, false)
})

test('active mode leaves pytest output intact when the current Agent cannot call output_recall', { skip: SKIP_03 }, async (t) => {
  const rawStdout = samplePytestStdout()
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['pytest-v1'] },
    nativeToolAllow: ['pwsh'],
    script: [
      toolCallResponse('call-restricted', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 1,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: rawStdout, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })

  await runTurn(fixture.agent, 'run pytest without recall permission')
  const visibleTools = fixture.adapter.requests[0].tools.map((tool) => tool.name)
  assert.deepEqual(visibleTools, ['pwsh'])

  const resultEvent = fixture.agent.session.snapshotEvents().find((event) => event.type === 'tool/result')
  const delivered = resultEvent.data.message.content[0].text
  assert.equal(delivered, `${rawStdout}[exit code: 1]`)
  assert.equal(delivered.includes('output_recall'), false)

  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 0)
  assert.equal(stats.byReason['recall-unavailable'], 1)
  assert.equal(stats.sidecar.count, 0)
})

test('active mode compacts pytest failures and serves targeted recall when the current Agent can call output_recall', { skip: SKIP_03 }, async (t) => {
  const rawStdout = samplePytestStdout()
  let capturedId
  const script = [
    toolCallResponse('call-pytest', 'pwsh', { command: 'python -m pytest -q' }),
  ]
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['pytest-v1'] },
    nativeToolAllow: ['pwsh', 'output_recall'],
    script,
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 1,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: rawStdout, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })

  // Drive a two-step turn where step 2 reads the recovery id from step 1's compacted tool result.
  const originalStream = fixture.adapter.stream.bind(fixture.adapter)
  fixture.adapter.stream = async function * (options) {
    if (fixture.adapter.requests.length === 1) {
      const toolMsg = options.messages.find((msg) => msg.role === 'tool')
      const text = toolMsg.content[0].text
      const match = /output_recall id=([0-9a-f]{16})/.exec(text)
      assert.ok(match, `expected recall hint in compacted output: ${text}`)
      capturedId = match[1]
      script.push(
        toolCallResponse('call-recall', 'output_recall', {
          id: capturedId,
          selector: 'test:tests/test_failures.py::test_failure_11',
        }),
        textResponse('done'),
      )
    }
    yield * originalStream(options)
  }

  await runTurn(fixture.agent, 'run pytest and inspect test_failure_11')
  const firstTools = fixture.adapter.requests[0].tools.map((tool) => tool.name)
  assert.deepEqual(firstTools.sort(), ['output_recall', 'pwsh'])

  const toolResults = fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message)
  assert.equal(toolResults.length, 2)

  const compacted = toolResults[0].content[0].text
  assert.equal(toolResults[0].isError, false)
  assert.ok(compacted.length < rawStdout.length)
  assert.ok(compacted.endsWith('[exit code: 1]'))
  for (let index = 0; index < 12; index += 1) {
    const id = String(index).padStart(2, '0')
    assert.ok(compacted.includes(`tests/test_failures.py::test_failure_${id}`))
  }

  const recalled = toolResults[1].content[0].text
  assert.match(recalled, /test_failure_11/)
  assert.match(recalled, /verbose context for 11/)
  assert.equal(recalled.includes('test_failure_00'), false, 'targeted selector returns only the requested failure block')

  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 1)
  assert.equal(stats.recalled, 1)
  assert.ok(stats.savedBytes > 1000)
  assert.ok(stats.savedTokens > 250)
  assert.equal(stats.daily.length, 14)
  assert.equal(stats.daily.at(-1).savedTokens, stats.savedTokens)
  assert.equal(stats.byCallType.replace.calls, 1)
  assert.equal(stats.byCallType.recall.calls, 1)
  assert.equal(stats.recallOutcomes.hit, 1)
  assert.equal(stats.byEstimator['utf16-4-v1'].calls, 2)

  const auditEntries = (await readFile(fixture.auditFile, 'utf8'))
    .trim()
    .split('\n')
    .map(line => JSON.parse(line))
  const replaceEntry = auditEntries.find(entry => entry.decision === 'replace')
  assert.equal(replaceEntry.schemaVersion, 3)
  assert.match(replaceEntry.configVersion, /^[0-9a-f]{12}$/)
  assert.equal(replaceEntry.ruleVersion, 'pytest-v1')
  assert.equal(replaceEntry.shape, 'pytest:python-module')
  assert.equal(replaceEntry.adoptedFilter, 'pytest-v1')
  assert.ok(Array.isArray(replaceEntry.rejections))
  const recallEntry = auditEntries.find(entry => entry.decision === 'recall')
  assert.equal(recallEntry.recallOutcome, 'hit')
  assert.equal(typeof recallEntry.requestBytes, 'number')
})

test('repeated call ids keep independent recoverable results in the same session', { skip: SKIP_03 }, async (t) => {
  const firstMarker = 'first-run test_failure_11 unique assertion'
  const secondMarker = 'second-run test_failure_11 unique assertion'
  const firstRaw = samplePytestStdout().replace('failure-11 unique assertion', firstMarker)
  const secondRaw = samplePytestStdout().replace('failure-11 unique assertion', secondMarker)
  let run = 0
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['pytest-v1'] },
    nativeToolAllow: ['pwsh', 'output_recall'],
    script: [
      toolCallResponse('repeated-call', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('first done'),
      toolCallResponse('repeated-call', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('second done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 1,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: run++ === 0 ? firstRaw : secondRaw, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })

  await runTurn(fixture.agent, 'run pytest once')
  await runTurn(fixture.agent, 'run pytest again with the same call id')
  const results = () => fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  const [firstCompacted, secondCompacted] = results()
  const firstId = /output_recall id=([0-9a-f]{16})/.exec(firstCompacted)?.[1]
  const secondId = /output_recall id=([0-9a-f]{16})/.exec(secondCompacted)?.[1]
  assert.ok(firstId)
  assert.ok(secondId)
  assert.notEqual(firstId, secondId, 'each replacement must have its own recall id')

  fixture.adapter.script.push(
    toolCallResponse('recall-first', 'output_recall', {
      id: firstId,
      selector: 'test:tests/test_failures.py::test_failure_11',
    }),
    toolCallResponse('recall-second', 'output_recall', {
      id: secondId,
      selector: 'test:tests/test_failures.py::test_failure_11',
    }),
    textResponse('recalls done'),
  )
  await runTurn(fixture.agent, 'recall both original results')

  const [firstRecall, secondRecall] = results().slice(2)
  assert.match(firstRecall, new RegExp(firstMarker))
  assert.equal(firstRecall.includes(secondMarker), false)
  assert.match(secondRecall, new RegExp(secondMarker))
  assert.equal(secondRecall.includes(firstMarker), false)
  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 2)
  assert.equal(stats.recalled, 2)
  assert.equal(stats.sidecar.count, 2)
})

test('capacity rejection keeps the new output intact without invalidating an earlier recall hint', { skip: SKIP_03 }, async (t) => {
  const recall = { enabled: true, ttlHours: 72, maxTotalBytes: 64 * 1024, maxEntryBytes: 64 * 1024 }
  const firstMarker = 'capacity-first test_failure_11 unique assertion'
  const secondMarker = 'capacity-second test_failure_11 unique assertion'
  const firstRaw = samplePytestStdout().replace('failure-11 unique assertion', firstMarker)
  const secondRaw = samplePytestStdout().replace('failure-11 unique assertion', secondMarker)
  let run = 0
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['pytest-v1'], recall },
    nativeToolAllow: ['pwsh', 'output_recall'],
    script: [
      toolCallResponse('capacity-first', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('first done'),
      toolCallResponse('capacity-second', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('second done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 1,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: run++ === 0 ? firstRaw : secondRaw, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })

  const filler = 'z'.repeat(57_000)
  const store = new CompactorSidecarStore({ directory: fixture.sidecarDir, getPolicy: () => recall })
  await store.save({
    sessionId: 'compactor-host-session',
    callId: 'existing-cache-entry',
    tool: 'pwsh',
    filter: 'terminal-clean-v1',
    templateId: 'docker:logs',
    exitCode: 0,
    originalStdout: filler,
    originalStderr: '',
    originalContent: filler,
  })

  await runTurn(fixture.agent, 'run first pytest')
  await runTurn(fixture.agent, 'run second pytest after capacity is nearly full')
  const results = () => fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  const [firstCompacted, secondDelivered] = results()
  const firstId = /output_recall id=([0-9a-f]{16})/.exec(firstCompacted)?.[1]
  assert.ok(firstId)
  assert.equal(secondDelivered, `${secondRaw}[exit code: 1]`)
  assert.equal(secondDelivered.includes('output_recall'), false)

  fixture.adapter.script.push(
    toolCallResponse('recall-before-capacity', 'output_recall', {
      id: firstId,
      selector: 'test:tests/test_failures.py::test_failure_11',
    }),
    textResponse('recall done'),
  )
  await runTurn(fixture.agent, 'recall the result stored before capacity was exhausted')
  assert.match(results()[2], new RegExp(firstMarker))

  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 1)
  assert.equal(stats.byReason['sidecar-capacity-exceeded'], 1)
  assert.equal(stats.recalled, 1)
  assert.ok(stats.sidecar.totalBytes <= recall.maxTotalBytes)
})

test('shadow capacity preflight is read-only and predicts the quota eviction Active performs under lock', { skip: SKIP_03 }, async (t) => {
  const recall = { enabled: true, ttlHours: 72, maxTotalBytes: 64 * 1024, maxEntryBytes: 64 * 1024 }
  const raw = '\n'.repeat(300)
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'shadow', filters: ['terminal-clean-v1'], recall },
    nativeToolAllow: ['pwsh', 'output_recall'],
    script: [
      toolCallResponse('shadow-eviction', 'pwsh', { command: 'docker logs container-a' }),
      textResponse('shadow done'),
      toolCallResponse('active-eviction', 'pwsh', { command: 'docker logs container-a' }),
      textResponse('active done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
      stdout: { text: raw, truncated: false }, stderr: { text: '', truncated: false },
    }),
  })
  await mkdir(fixture.sidecarDir, { recursive: true })
  const older = join(fixture.sidecarDir, 'aaaaaaaaaaaaaaaa.json')
  const newer = join(fixture.sidecarDir, 'bbbbbbbbbbbbbbbb.json')
  await writeFile(older, 'x'.repeat(40_000))
  await writeFile(newer, 'y'.repeat(40_000))
  const now = Date.now() / 1000
  await utimes(older, now - 3600, now - 3600)
  await utimes(newer, now, now)

  await runTurn(fixture.agent, 'shadow while quota cleanup is required')
  const outputs = () => fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  assert.equal(outputs()[0], raw, 'shadow must preserve output while only projecting quota cleanup')
  const shadowStats = await fixture.gateway.stats()
  assert.equal(shadowStats.shadowMatches, 1)
  assert.equal(shadowStats.replaced, 0)
  assert.equal(shadowStats.sidecar.count, 2)
  assert.equal(shadowStats.sidecar.totalBytes, 80_000)
  await stat(older)
  await stat(newer)
  assert.equal((await readdir(fixture.sidecarDir)).filter(name => /^[0-9a-f]{16}\.json$/.test(name)).length, 2)

  await fixture.gateway.updateSettings({ settings: { mode: 'active' } })
  await runTurn(fixture.agent, 'active with the same projected cleanup')
  const activeDelivered = outputs()[1]
  assert.match(activeDelivered, /\[compacted terminal-clean-v1:/)
  assert.match(activeDelivered, /output_recall id=[0-9a-f]{16}/)
  const activeStats = await fixture.gateway.stats()
  assert.equal(activeStats.replaced, 1)
  assert.equal(activeStats.savedBytes, shadowStats.shadowSavedBytes,
    'fixed occupancy: Shadow predicted bytes must match the Active result')
  assert.equal(activeStats.sidecar.count, 2)
  assert.ok(activeStats.sidecar.totalBytes <= recall.maxTotalBytes)
  await assert.rejects(stat(older), err => err.code === 'ENOENT')
  await stat(newer)
})

test('full sidecar capacity rejects the same 8400-byte input in Shadow and Active without writing', { skip: SKIP_03 }, async (t) => {
  const recall = { enabled: true, ttlHours: 72, maxTotalBytes: 64 * 1024, maxEntryBytes: 64 * 1024 }
  const raw = '\n'.repeat(8_400)
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'shadow', filters: ['terminal-clean-v1'], recall },
    nativeToolAllow: ['pwsh', 'output_recall'],
    script: [
      toolCallResponse('shadow-full', 'pwsh', { command: 'docker logs container-a' }),
      textResponse('shadow done'),
      toolCallResponse('active-full', 'pwsh', { command: 'docker logs container-a' }),
      textResponse('active done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
      stdout: { text: raw, truncated: false }, stderr: { text: '', truncated: false },
    }),
  })
  await mkdir(fixture.sidecarDir, { recursive: true })
  const existing = join(fixture.sidecarDir, 'cccccccccccccccc.json')
  await writeFile(existing, 'z'.repeat(63_257))

  await runTurn(fixture.agent, 'shadow when only 2279 bytes remain')
  const outputs = () => fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  assert.equal(outputs()[0], raw)
  const shadowStats = await fixture.gateway.stats()
  assert.equal(shadowStats.shadowMatches, 0)
  assert.equal(shadowStats.byReason['sidecar-capacity-exceeded'], 1)
  assert.equal(shadowStats.sidecar.count, 1)
  assert.equal(shadowStats.sidecar.totalBytes, 63_257)

  await fixture.gateway.updateSettings({ settings: { mode: 'active' } })
  await runTurn(fixture.agent, 'active when only 2279 bytes remain')
  assert.equal(outputs()[1], raw)
  const activeStats = await fixture.gateway.stats()
  assert.equal(activeStats.replaced, 0)
  assert.equal(activeStats.byReason['sidecar-capacity-exceeded'], 2)
  assert.equal(activeStats.sidecar.count, 1)
  assert.equal(activeStats.sidecar.totalBytes, 63_257)
  assert.equal((await readdir(fixture.sidecarDir)).filter(name => /^[0-9a-f]{16}\.json$/.test(name)).length, 1)
})

test('unreadable sidecar capacity is reported distinctly from a later disk write failure', { skip: SKIP_03 }, async (t) => {
  const raw = '\n'.repeat(300)
  const occupied = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'shadow', filters: ['terminal-clean-v1'], recall: { enabled: true } },
    script: [
      toolCallResponse('unknown-capacity', 'pwsh', { command: 'docker logs container-a' }),
      textResponse('done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
      stdout: { text: raw, truncated: false }, stderr: { text: '', truncated: false },
    }),
  })
  await writeFile(occupied.sidecarDir, 'occupied')
  await runTurn(occupied.agent, 'shadow when capacity cannot be inspected')
  const delivered = occupied.agent.session.snapshotEvents()
    .find((event) => event.type === 'tool/result').data.message.content[0].text
  assert.equal(delivered, raw)
  await occupied.gateway._audit.flush()
  const entries = (await readFile(occupied.auditFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.equal(entries.at(-1).decision, 'bypass')
  assert.equal(entries.at(-1).reason, 'sidecar-capacity-unknown')
  const rejection = entries.at(-1).rejections.find(item => item.reason === 'sidecar-capacity-unknown')
  assert.ok(rejection, 'capacity preflight failure must be recorded as its own rejection')
  assert.equal(rejection.stage, 'recovery')
  assert.deepEqual(rejection.diagnostics, ['ENOTDIR'])

  const diskFailure = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['terminal-clean-v1'], recall: { enabled: true } },
    nativeToolAllow: ['pwsh', 'output_recall'],
    script: [
      toolCallResponse('disk-failure', 'pwsh', { command: 'docker logs container-a' }),
      textResponse('done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
      stdout: { text: raw, truncated: false }, stderr: { text: '', truncated: false },
    }),
  })
  t.mock.method(diskFailure.gateway._sidecar, 'savePrepared', async () => {
    throw Object.assign(new Error('injected disk full'), { code: 'ENOSPC' })
  })
  await runTurn(diskFailure.agent, 'active when the final write fails')
  const failedDelivered = diskFailure.agent.session.snapshotEvents()
    .find((event) => event.type === 'tool/result').data.message.content[0].text
  assert.equal(failedDelivered, raw)
  const failureStats = await diskFailure.gateway.stats()
  assert.equal(failureStats.replaced, 0)
  assert.equal(failureStats.byReason['sidecar-save-failed'], 1)
  assert.equal(failureStats.byReason['sidecar-capacity-exceeded'], undefined)
  assert.equal(failureStats.byReason['sidecar-capacity-unknown'], undefined)
})

test('Active rechecks capacity under the directory lock after preflight passed', { skip: SKIP_03 }, async (t) => {
  const raw = '\n'.repeat(15_000)
  const recall = { enabled: true, ttlHours: 72, maxTotalBytes: 64 * 1024, maxEntryBytes: 64 * 1024 }
  let raceDir = null
  let seeded = false
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['terminal-clean-v1'], recall },
    nativeToolAllow: ['pwsh', 'output_recall'],
    createWasm: () => {
      const real = createWasmCompactor()
      return {
        ...real,
        transform(input) {
          const result = real.transform(input)
          if (!seeded && input.filter === 'terminal-clean-v1' && raceDir) {
            seeded = true
            mkdirSync(raceDir, { recursive: true })
            const older = join(raceDir, 'dddddddddddddddd.json')
            const newer = join(raceDir, 'eeeeeeeeeeeeeeee.json')
            writeFileSync(older, 'x'.repeat(40_000))
            writeFileSync(newer, 'y'.repeat(40_000))
            const now = Date.now() / 1000
            utimesSync(older, now - 3600, now - 3600)
            utimesSync(newer, now, now)
          }
          return result
        },
      }
    },
    script: [
      toolCallResponse('lock-recheck', 'pwsh', { command: 'docker logs container-a' }),
      textResponse('done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
      stdout: { text: raw, truncated: false }, stderr: { text: '', truncated: false },
    }),
  })
  raceDir = fixture.sidecarDir
  await runTurn(fixture.agent, 'active after concurrent cache fill')
  assert.equal(seeded, true)
  const delivered = fixture.agent.session.snapshotEvents()
    .find((event) => event.type === 'tool/result').data.message.content[0].text
  assert.equal(delivered, raw, 'a lock-time capacity rejection must preserve the original output')
  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 0)
  assert.equal(stats.byReason['sidecar-capacity-exceeded'], 1)
  assert.equal(stats.sidecar.count, 1, 'quota cleanup under the lock must keep the newest entry only')
  assert.equal(stats.sidecar.totalBytes, 40_000)
})

test('presentation cleanup preserves raw bytes without recall and recovers them when recall is enabled', { skip: SKIP_03 }, async (t) => {
  const raw = Array.from({ length: 24 }, (_, index) =>
    `\x1b[32mStep ${String(index).padStart(2, '0')}\x1b[0m   \r\n\r\n\r\n`).join('')
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['terminal-clean-v1'], recall: { enabled: false } },
    script: [
      toolCallResponse('presentation-without-recall', 'pwsh', { command: 'docker logs container-a' }),
      textResponse('disabled done'),
      toolCallResponse('presentation-with-recall', 'pwsh', { command: 'docker logs container-a' }),
      textResponse('enabled done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 0,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: raw, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })
  assert.equal((await fixture.gateway.status()).mode, 'shadow')

  await runTurn(fixture.agent, 'run without recall')
  await fixture.gateway.updateSettings({ settings: { mode: 'active' } })
  await runTurn(fixture.agent, 'run with recall')
  const results = () => fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  const [disabled, compacted] = results()
  assert.equal(disabled, raw)
  assert.equal(disabled.includes('output_recall'), false)
  const id = /output_recall id=([0-9a-f]{16})/.exec(compacted)?.[1]
  assert.ok(id)
  assert.ok(Buffer.byteLength(compacted) < Buffer.byteLength(raw))

  fixture.adapter.script.push(
    toolCallResponse('recall-presentation', 'output_recall', { id, selector: 'full' }),
    textResponse('recall done'),
  )
  await runTurn(fixture.agent, 'recall the exact original presentation')
  assert.equal(results()[2], raw)
  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 1)
  assert.equal(stats.recalled, 1)
  assert.equal(stats.sidecar.count, 1)
})

test('ambiguous column tables preserve raw bytes without recall and recover them when recall is enabled', { skip: SKIP_03 }, async (t) => {
  const widths = [12, 24, 10, 4]
  const row = cells => cells.map((cell, index) => cell.padEnd(widths[index])).join(' ')
  const raw = `${[
    row(['NAMESPACE', 'NAME', 'TYPE', 'AGE']),
    row(['prod', 'same', '', '01']),
    row(['prod', 'same', '-', '1']),
    row(['prod', 'two  spaces', 'x', '02']),
    ...Array.from({ length: 12 }, (_, index) =>
      row(['staging', `worker-${String(index).padStart(2, '0')}`, 'running', String(index + 3)])),
  ].join('\n')}\n`
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['kubectl-v1'], recall: { enabled: false } },
    script: [
      toolCallResponse('table-without-recall', 'pwsh', { command: 'kubectl get pods -A' }),
      textResponse('disabled done'),
      toolCallResponse('table-with-recall', 'pwsh', { command: 'kubectl get pods -A' }),
      textResponse('enabled done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 0,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: raw, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })
  assert.equal((await fixture.gateway.status()).mode, 'shadow')

  await runTurn(fixture.agent, 'run table without recall')
  await fixture.gateway.updateSettings({ settings: { mode: 'active' } })
  await runTurn(fixture.agent, 'run table with recall')
  const results = () => fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  const [disabled, compacted] = results()
  assert.equal(disabled, raw)
  assert.equal(disabled.includes('output_recall'), false)
  const id = /output_recall id=([0-9a-f]{16})/.exec(compacted)?.[1]
  assert.ok(id)
  assert.ok(Buffer.byteLength(compacted) < Buffer.byteLength(raw))

  fixture.adapter.script.push(
    toolCallResponse('recall-table', 'output_recall', { id, selector: 'full' }),
    textResponse('recall done'),
  )
  await runTurn(fixture.agent, 'recall the exact original table')
  assert.equal(results()[2], raw)
  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 1)
  assert.equal(stats.recalled, 1)
  assert.equal(stats.sidecar.count, 1)
})

test('active mode bypasses truncated outputs, pipes, remote exec hosts, and pre-execute denials', { skip: SKIP_03 }, async (t) => {
  const rawStdout = samplePytestStdout()
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['pytest-v1'] },
    script: [
      toolCallResponse('call-truncated', 'pwsh', { command: 'python -m pytest -q' }),
      toolCallResponse('call-pipe', 'pwsh', { command: 'python -m pytest -q | Select-Object -First 5' }),
      toolCallResponse('call-remote', 'pwsh', { command: 'python -m pytest -q --remote-host' }),
      toolCallResponse('call-denied', 'pwsh', { command: 'python -m pytest -q --denied' }),
      toolCallResponse('call-spill', 'pwsh', { command: 'python -m pytest -q --spill' }),
      textResponse('done'),
    ],
    pwshHandler: (args) => ({
      kind: 'foreground',
      exitCode: 1,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: {
        text: rawStdout,
        truncated: !args.command.includes('|') && !args.command.includes('--remote-host') && !args.command.includes('--spill'),
        ...(args.command.includes('--spill') ? { spillPath: '/tmp/compactor-spill.log' } : {}),
      },
      stderr: { text: '', truncated: false },
      ...(args.command.includes('--remote-host')
        ? { sandbox: { mode: 'workspace-write', denied: false, remote: true } }
        : {}),
    }),
  })

  fixture.ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name === 'pwsh' && String(exec.arguments?.command ?? '').includes('--denied')) {
      return { kind: 'deny', reason: 'policy denied' }
    }
    return next()
  })

  await runTurn(fixture.agent, 'run negative cases')
  const results = fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message)
  assert.equal(results.length, 5)
  assert.equal(results[0].content[0].text.includes('output_recall'), false, 'truncated output must bypass')
  assert.equal(results[1].content[0].text.includes('output_recall'), false, 'piped command must bypass')
  assert.equal(results[2].content[0].text.includes('output_recall'), false, 'remote exec-host output must bypass')
  assert.equal(results[3].isError, true, 'pre-execute denial remains error')
  assert.match(results[3].content[0].text, /policy denied/)
  assert.equal(results[4].content[0].text, `${rawStdout}[exit code: 1]`)
  const negativeStats = await fixture.gateway.stats()
  assert.equal(negativeStats.replaced, 0)
  assert.equal(negativeStats.byReason['truncated-output'], 1)
  assert.equal(negativeStats.byReason['shell-control-operator'], 1)
  assert.equal(negativeStats.byReason['remote-exec-host'], 1)
  assert.equal(negativeStats.byReason['spill-reference'], 1)
})

test('unknown shell syntax and binary output stay untouched in active and shadow with all filters enabled', { skip: SKIP_03 }, async (t) => {
  const jsonRaw = `${JSON.stringify(Array.from({ length: 20 }, (_, index) => ({
    id: index,
    state: index % 2 === 0 ? 'ready' : 'waiting',
    message: `row-${index}-${'x'.repeat(18)}`,
  })), null, 2)}\n`
  const binaryRaw = '\x1b[32mStep 1\x1b[0m   \r\n\r\n\r\nvalue\u0000tail\n'
  const commands = [
    'cat<file.json',
    'uv run cat example',
    'python3.11 -c "print(open(\'src/a.py\').read())"',
    'Get-ChildItem data.json | ForEach-Object { Get-Content $_ }',
    'Select-String -Path "C:\\$folder\\*.js" -Pattern foo | Out-String',
    'custom-cli --binary',
  ]
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: [...SUPPORTED_FILTERS] },
    script: [
      ...commands.map((command, index) => toolCallResponse(`f3-active-${index}`, 'pwsh', { command })),
      textResponse('active done'),
      ...commands.map((command, index) => toolCallResponse(`f3-shadow-${index}`, 'pwsh', { command })),
      textResponse('shadow done'),
    ],
    pwshHandler: (args) => ({
      kind: 'foreground',
      exitCode: 0,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: args.command.includes('--binary') ? binaryRaw : jsonRaw, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })

  await runTurn(fixture.agent, 'run protected active commands')
  await fixture.gateway.updateSettings({ settings: { mode: 'shadow' } })
  await runTurn(fixture.agent, 'run protected shadow commands')

  const delivered = fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  assert.equal(delivered.length, commands.length * 2)
  for (const [index, command] of commands.entries()) {
    const expected = command.includes('--binary') ? binaryRaw : jsonRaw
    assert.equal(delivered[index], expected, `active: ${command}`)
    assert.equal(delivered[index + commands.length], expected, `shadow: ${command}`)
  }
  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 0)
  assert.equal(stats.shadowMatches, 0)
  assert.equal(stats.sidecar.count, 0)
})

test('unknown read wrappers, compressed readers, dynamic evaluation, and dynamic Git variables stay raw with zero attempts in active and shadow', { skip: SKIP_03 }, async (t) => {
  const jsonRaw = `${JSON.stringify(Array.from({ length: 20 }, (_, index) => ({
    id: index,
    state: index % 2 === 0 ? 'ready' : 'waiting',
    message: `row-${index}-${'z'.repeat(32)}`,
  })), null, 2)}\n`
  const diffRaw = [
    'diff --git a/src/demo.js b/src/demo.js',
    'index 1111111..2222222 100644',
    '--- a/src/demo.js',
    '+++ b/src/demo.js',
    '@@ -1,50 +1,50 @@',
    ...Array.from({ length: 60 }, (_, index) => `-old line ${index} ${'x'.repeat(24)}`),
    ...Array.from({ length: 60 }, (_, index) => `+new line ${index} ${'y'.repeat(24)}`),
    '',
  ].join('\n')
  const commands = [
    { tool: 'bash', command: 'cat data.json', raw: jsonRaw, reason: 'protected-reader' },
    { tool: 'bash', command: 'cat DATA', raw: jsonRaw, reason: 'protected-reader' },
    { tool: 'bash', command: 'timeout 1 cat DATA', raw: jsonRaw, reason: 'ambiguous-command' },
    { tool: 'bash', command: 'zcat DATA', raw: jsonRaw, reason: 'ambiguous-command' },
    { tool: 'bash', command: 'timeout 1 cat data.json', raw: jsonRaw, reason: 'ambiguous-command' },
    { tool: 'bash', command: 'zcat data.json.gz', raw: jsonRaw, reason: 'ambiguous-command' },
    { tool: 'pwsh', command: 'iex "Get-Content data.json"', raw: jsonRaw, reason: 'ambiguous-command' },
    { tool: 'bash', command: 'git diff $fmt 5ccb926 fe5e7fc -- src/demo.js', raw: diffRaw, reason: 'ambiguous-command' },
    { tool: 'bash', command: 'tar -xOfDATA', raw: jsonRaw, reason: 'ambiguous-command' },
    { tool: 'bash', command: 'read-wrapper --file=DATA', raw: jsonRaw, reason: 'ambiguous-command' },
    { tool: 'bash', command: 'unknown-command', raw: jsonRaw, reason: 'ambiguous-command' },
    {
      tool: 'bash',
      command: 'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=diff.context GIT_CONFIG_VALUE_0=30 git diff 5ccb926 fe5e7fc -- src/demo.js',
      raw: diffRaw,
      reason: 'ambiguous-command',
    },
    {
      tool: 'bash',
      command: 'git diff \\--unified=30 5ccb926 fe5e7fc -- src/demo.js',
      raw: diffRaw,
      reason: 'ambiguous-command',
    },
    {
      tool: 'bash',
      command: 'git diff 5ccb926 fe5e7fc -- src/demo.js 2>&1',
      raw: diffRaw,
      reason: 'ambiguous-command',
    },
    {
      tool: 'pwsh',
      command: '$env:GIT_CONFIG_COUNT="1"; $env:GIT_CONFIG_KEY_0="diff.context"; $env:GIT_CONFIG_VALUE_0="30"; git diff 5ccb926 fe5e7fc -- src/demo.js',
      raw: diffRaw,
      reason: 'ambiguous-command',
    },
  ]
  const shellHandler = (args) => {
    const entry = commands.find(candidate => candidate.command === args.command)
    if (!entry) throw new Error(`unexpected command: ${args.command}`)
    return {
      kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
      stdout: { text: entry.raw, truncated: false }, stderr: { text: '', truncated: false },
    }
  }
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: [...SUPPORTED_FILTERS] },
    shellTools: { bash: shellHandler, pwsh: shellHandler },
    script: [
      ...commands.map((entry, index) => toolCallResponse(`wrapper-active-${index}`, entry.tool, { command: entry.command })),
      textResponse('active done'),
    ],
  })

  await runTurn(fixture.agent, 'run dynamic and wrapped readers in active mode')
  await fixture.gateway.updateSettings({ settings: { mode: 'shadow' } })
  fixture.adapter.script.push(
    ...commands.map((entry, index) => toolCallResponse(`wrapper-shadow-${index}`, entry.tool, { command: entry.command })),
    textResponse('shadow done'),
  )
  await runTurn(fixture.agent, 'run dynamic and wrapped readers in shadow mode')

  const delivered = fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  assert.equal(delivered.length, commands.length * 2)
  for (const [index, entry] of commands.entries()) {
    assert.equal(delivered[index], entry.raw, `active: ${entry.command}`)
    assert.equal(delivered[index + commands.length], entry.raw, `shadow: ${entry.command}`)
  }
  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 0)
  assert.equal(stats.shadowMatches, 0)
  assert.equal(stats.sidecar.count, 0)
  assert.equal(stats.byReason['protected-reader'], 2 * 2)
  assert.equal(stats.byReason['ambiguous-command'], (commands.length - 2) * 2)
  const auditEntries = (await readFile(fixture.auditFile, 'utf8'))
    .trim()
    .split('\n')
    .map(line => JSON.parse(line))
  assert.equal(auditEntries.length, commands.length * 2)
  for (const [index, entry] of auditEntries.entries()) {
    assert.equal(entry.decision, 'bypass')
    assert.equal(entry.reason, commands[index % commands.length].reason)
    assert.deepEqual(entry.attempted, [])
    assert.equal(entry.adoptedFilter, null)
  }
})

test('outputs over the host budget remain complete-by-policy and are never compacted', { skip: SKIP_03 }, async (t) => {
  const raw = Array.from({ length: 2400 }, (_, index) =>
    `src/feature/module-${String(index % 24).padStart(2, '0')}.ts:${index + 1}:export const value_${index} = ${index}`).join('\n') + '\n'
  assert.ok(Buffer.byteLength(raw) > 64_000)
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['search-paths-v1'] },
    hostContext: { platform: 'win32', hostVersion: '0.3.0-rc.4' },
    script: [
      toolCallResponse('call-big-truncated', 'pwsh', { command: 'rg -n -F needle src' }),
      textResponse('done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
      stdout: { text: raw, truncated: true, spillPath: '/tmp/compactor-big.log' },
      stderr: { text: '', truncated: false },
    }),
  })
  await runTurn(fixture.agent, 'inspect a large truncated output')
  const delivered = fixture.agent.session.snapshotEvents()
    .find((event) => event.type === 'tool/result').data.message.content[0].text
  assert.equal(delivered, raw)
  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 0)
  assert.equal(stats.savedBytes, 0)
  assert.equal(stats.rawBytes, Buffer.byteLength(raw))
  assert.equal(stats.byReason['truncated-output'], 1)
})

test('active mode routes package-manager alias pnpm test across candidate filters and serves commit: recall', { skip: SKIP_03 }, async (t) => {
  const vitestOut = [
    ' RUN  v4.1.8',
    ...Array.from({ length: 10 }, (_, i) => ` ✓ test/suite_${i}.test.ts (5 tests) 10ms`),
    ' Test Files  10 passed (10)',
    '      Tests  50 passed (50)',
    '   Duration  0.80s',
    '',
  ].join('\n')
  const gitLogOut = Array.from({ length: 6 }, (_, i) => [
    `commit ${String(i + 1).repeat(8)}89be0a5b35a34071661c50c70071e732`,
    `Author: Dev ${i} <dev${i}@example.com>`,
    'Date:   Mon Dec 21 19:48:45 2026 +0800',
    '',
    `    feat: commit ${i}`,
    '',
    ` src/f${i}.js | 20 ++++++++++----------`,
    ' 1 file changed, 10 insertions(+), 10 deletions(-)',
    '',
  ].join('\n')).join('\n')

  const script = [
    toolCallResponse('call-pnpm-test', 'pwsh', { command: 'pnpm test' }),
    toolCallResponse('call-git-log', 'pwsh', { command: 'git log -n 6' }),
  ]
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['node-test-v1', 'vitest-v1', 'git-log-v1'] },
    script,
    pwshHandler: (args) => ({
      kind: 'foreground',
      exitCode: 0,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: args.command.includes('git log') ? gitLogOut : vitestOut, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })

  const originalStream = fixture.adapter.stream.bind(fixture.adapter)
  fixture.adapter.stream = async function * (options) {
    if (fixture.adapter.requests.length === 2) {
      const toolMsgs = options.messages.filter((msg) => msg.role === 'tool')
      const logText = toolMsgs[1].content[0].text
      const match = /output_recall id=([0-9a-f]{16})/.exec(logText)
      assert.ok(match, `expected recall hint in git-log output: ${logText}`)
      script.push(
        toolCallResponse('call-recall-commit', 'output_recall', { id: match[1], selector: 'commit:44444444' }),
        toolCallResponse('call-explicit-stat', 'pwsh', { command: 'git log --stat -n 6' }),
        textResponse('done'),
      )
    }
    yield * originalStream(options)
  }

  await runTurn(fixture.agent, 'run pnpm test and inspect git log')
  const results = fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  assert.equal(results.length, 4)
  assert.match(results[0], /vitest: 50 passed \(10 files\) in 0\.80s/)
  assert.equal(results[3], gitLogOut, 'explicit stats must include the complete per-commit file list')
  assert.match(results[1], /git-log: 6 commits/)
  assert.match(results[2], /feat: commit 3/)
  assert.equal(results[2].includes('feat: commit 0'), false)

  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 2)
  assert.equal(stats.recalled, 1)
  assert.equal(stats.byFilter['vitest-v1']?.replaced, 1)
  assert.equal(stats.byFilter['git-log-v1']?.replaced, 1)
})

test('upgraded Active profiles select every built-in and still honor navigation host admission', { skip: SKIP_03 }, async (t) => {
  const shell = process.platform === 'win32' ? 'pwsh' : 'bash'
  const hostVersion = detectHostVersion()
  const navigationAdmitted = SUPPORTED_HOSTS.includes(hostVersion)
    || (process.platform === 'win32' && hostVersion === '0.3.0-rc.4')
  const oldBuiltins = SUPPORTED_FILTERS.filter(id => id !== 'search-paths-v1' && id !== 'file-list-v1')
  assert.equal(oldBuiltins.length, 28)
  const configs = [
    ['fresh-active', [...SUPPORTED_FILTERS]],
    ['legacy-28', oldBuiltins],
    ['legacy-subset', ['pytest-v1']],
    ['legacy-empty', []],
  ]

  const runProfile = async (name, filters) => {
    let result
    await t.test(name, async (subtest) => {
      const profileDir = await mkdtemp(join(tmpdir(), `dsh-compactor-upgrade-${name}-`))
      subtest.after(() => rm(profileDir, { recursive: true, force: true }))
      const patch = [
        '- id: mcp-manager-ui',
        '  config:',
        '    compactor:',
        '      mode: active',
        filters.length === 0
          ? '      filters: []'
          : `      filters:\n${filters.map(id => `        - ${id}`).join('\n')}`,
        '',
      ].join('\n')
      await writeFile(join(profileDir, 'cordis.patch.yml'), patch)
      const persisted = readCompactorConfigFromPatch(patch)
      const fixture = await makeRealCompactorHost(subtest, {
        compactorConfig: persisted,
        profileDir,
        nativeShell: { tool: shell, config: { maxOutputBytes: 256 * 1024, timeoutMs: 30_000 } },
        script: [
          toolCallResponse('upgrade-search', shell, {
            description: 'Search upgraded Active fixture without opening the client',
            command: 'rg -n --no-heading --color never --sort path -F needle src',
          }),
          toolCallResponse('upgrade-files', shell, {
            description: 'List upgraded Active fixture files without opening the client',
            command: 'rg --files --sort path src',
          }),
          textResponse('upgrade complete'),
        ],
      })

      for (let group = 0; group < 8; group += 1) {
        const directory = join(fixture.dir, 'src', `group-${String(group).padStart(2, '0')}`)
        await mkdir(directory, { recursive: true })
        for (let file = 0; file < 5; file += 1) {
          const lines = Array.from({ length: 6 }, (_, line) =>
            `export const needle_${group}_${file}_${line} = ${group * 1000 + file * 100 + line}`)
          await writeFile(
            join(directory, `module-${String(file).padStart(2, '0')}.js`),
            `${lines.join('\n')}\n`,
          )
        }
      }

      const rawSearch = (await execFileAsync('rg', [
        '-n', '--no-heading', '--color', 'never', '--sort', 'path', '-F', 'needle', 'src',
      ], { cwd: fixture.dir, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 })).stdout
      const rawFiles = (await execFileAsync('rg', [
        '--files', '--sort', 'path', 'src',
      ], { cwd: fixture.dir, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 })).stdout

      await runTurn(fixture.agent, 'run upgraded Active searches without opening the client')
      const delivered = fixture.agent.session.snapshotEvents()
        .filter((event) => event.type === 'tool/result')
        .map((event) => event.data.message.content[0].text)
      assert.equal(delivered.length, 2)
      await fixture.gateway.stats()
      const reasons = [...new Set((await readFile(fixture.auditFile, 'utf8'))
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line).reason)
        .filter(Boolean))]
      result = {
        search: delivered[0],
        files: delivered[1],
        rawSearch,
        rawFiles,
        reasons,
      }
    })
    return result
  }

  const results = {}
  for (const [name, filters] of configs) {
    results[name] = await runProfile(name, filters)
  }
  const fresh = results['fresh-active']
  const summary = Object.fromEntries(Object.entries(results).map(([name, result]) => [
    name,
    {
      searchBytes: Buffer.byteLength(result.search),
      rawSearchBytes: Buffer.byteLength(result.rawSearch),
      fileBytes: Buffer.byteLength(result.files),
      rawFileBytes: Buffer.byteLength(result.rawFiles),
      reasons: result.reasons,
    },
  ]))

  for (const name of ['legacy-28', 'legacy-subset', 'legacy-empty']) {
    assert.equal(results[name].search, fresh.search, `${name} must match fresh Active: ${JSON.stringify(summary)}`)
    assert.equal(results[name].files, fresh.files, `${name} must match fresh Active: ${JSON.stringify(summary)}`)
  }
  for (const [name, result] of Object.entries(results)) {
    if (navigationAdmitted) {
      assert.equal(decodeNavigationDisplay(result.search), result.rawSearch, `${name} search must decode exactly`)
      assert.equal(decodeNavigationDisplay(result.files), result.rawFiles, `${name} files must decode exactly`)
      assert.ok(
        Buffer.byteLength(result.search) < Buffer.byteLength(result.rawSearch),
        `${name} search must compact: ${JSON.stringify(summary[name])}`,
      )
      assert.ok(
        Buffer.byteLength(result.files) < Buffer.byteLength(result.rawFiles),
        `${name} files must compact: ${JSON.stringify(summary[name])}`,
      )
    } else {
      assert.equal(result.search, result.rawSearch, `${name} must preserve unadmitted search: ${JSON.stringify(summary[name])}`)
      assert.equal(result.files, result.rawFiles, `${name} must preserve unadmitted files: ${JSON.stringify(summary[name])}`)
      assert.ok(result.reasons.includes('filter-not-admitted'), `${name} must explain host admission: ${JSON.stringify(summary[name])}`)
    }
    assert.equal(result.search.includes('[exit code:'), false, `${name} must preserve exit code 0`)
    assert.equal(result.files.includes('[exit code:'), false, `${name} must preserve exit code 0`)
    assert.equal(result.reasons.includes('filter-disabled:search-paths-v1'), false)
    assert.equal(result.reasons.includes('filter-disabled:file-list-v1'), false)
  }
})

test('legacy recall-disabled Active stays visible Shadow across restart until the user selects Active', { skip: SKIP_03 }, async (t) => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-compactor-migrated-recall-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const patchFile = join(profileDir, 'cordis.patch.yml')
  const originalPatch = `- id: mcp-manager-ui
  config:
    compactor:
      mode: active
      filters:
        - pytest-v1
      recall:
        enabled: false
        ttlHours: 48
`
  await writeFile(patchFile, originalPatch)
  const raw = samplePytestStdout()

  const mount = async (name, script, run) => {
    await t.test(name, async (subtest) => {
      const config = readCompactorConfigFromPatch(await readFile(patchFile, 'utf8'))
      const fixture = await makeRealCompactorHost(subtest, {
        compactorConfig: config,
        profileDir,
        nativeToolAllow: ['pwsh', 'output_recall'],
        script,
        pwshHandler: () => ({
          kind: 'foreground',
          exitCode: 1,
          signal: null,
          timedOut: false,
          aborted: false,
          timeoutMs: 30_000,
          stdout: { text: raw, truncated: false },
          stderr: { text: '', truncated: false },
        }),
      })
      await run(fixture)
    })
  }

  await mount('first projected Shadow host', [
    toolCallResponse('migration-shadow-1', 'pwsh', { command: 'python -m pytest -q' }),
    textResponse('done'),
  ], async (fixture) => {
    const before = await fixture.gateway.status()
    assert.equal(before.mode, 'shadow')
    assert.equal(before.recall.enabled, false)
    assert.equal(before.recallToolRegistered, false)
    await fixture.gateway.syncLive()
    assert.equal(await readFile(patchFile, 'utf8'), originalPatch, 'startup and sync must not rewrite the profile')
    await runTurn(fixture.agent, 'run migrated Shadow without saving plaintext')
    const delivered = fixture.agent.session.snapshotEvents()
      .find(event => event.type === 'tool/result').data.message.content[0].text
    assert.equal(delivered, `${raw}[exit code: 1]`)
    const stats = await fixture.gateway.stats()
    assert.equal(stats.replaced, 0)
    assert.equal(stats.shadowMatches, 1)
    assert.equal(stats.sidecar.count, 0)
  })

  await mount('restart stays projected Shadow', [
    toolCallResponse('migration-shadow-2', 'pwsh', { command: 'python -m pytest -q' }),
    textResponse('done'),
  ], async (fixture) => {
    assert.equal((await fixture.gateway.status()).mode, 'shadow')
    assert.equal(await readFile(patchFile, 'utf8'), originalPatch)
    await runTurn(fixture.agent, 'restart still observes without saving')
    const delivered = fixture.agent.session.snapshotEvents()
      .find(event => event.type === 'tool/result').data.message.content[0].text
    assert.equal(delivered, `${raw}[exit code: 1]`)
    assert.equal((await fixture.gateway.stats()).sidecar.count, 0)

    await fixture.gateway.updateSettings({ settings: { mode: 'active' } })
    const activePatch = await readFile(patchFile, 'utf8')
    const active = readCompactorConfigFromPatch(activePatch)
    assert.equal(active.mode, 'active')
    assert.equal(active.recall.enabled, true)
    assert.equal(active.recall.ttlHours, 48)
    assert.deepEqual(active.filters, [...SUPPORTED_FILTERS])
    assert.doesNotMatch(activePatch, /filters:/, 'explicit Active saves authorization without a production subset')

    fixture.adapter.script.push(
      toolCallResponse('migration-active-1', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('active done'),
    )
    await runTurn(fixture.agent, 'explicit Active authorizes automatic recovery storage')
    const results = fixture.agent.session.snapshotEvents()
      .filter(event => event.type === 'tool/result')
      .map(event => event.data.message.content[0].text)
    assert.match(results.at(-1), /\[compacted pytest-v1:/)
    assert.equal((await fixture.gateway.stats()).sidecar.count, 1)
  })

  const explicitActivePatch = await readFile(patchFile, 'utf8')
  await mount('explicit Active survives restart', [
    toolCallResponse('migration-active-2', 'pwsh', { command: 'python -m pytest -q' }),
    textResponse('done'),
  ], async (fixture) => {
    const status = await fixture.gateway.status()
    assert.equal(status.mode, 'active')
    assert.equal(status.recallToolRegistered, true)
    await runTurn(fixture.agent, 'run Active after restart')
    const delivered = fixture.agent.session.snapshotEvents()
      .find(event => event.type === 'tool/result').data.message.content[0].text
    assert.match(delivered, /\[compacted pytest-v1:/)
    assert.equal((await fixture.gateway.stats()).sidecar.count, 1)
    assert.equal(await readFile(patchFile, 'utf8'), explicitActivePatch)
  })
})

test('closing and reopening during commit cannot revive an in-flight Active replacement', { skip: SKIP_03 }, async (t) => {
  const raw = samplePytestStdout()
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active' },
    nativeToolAllow: ['pwsh', 'output_recall'],
    script: [
      toolCallResponse('inflight-first', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('first done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 1,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: raw, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })
  const store = fixture.gateway._sidecar
  const originalSave = store.savePrepared.bind(store)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  let blockFirst = true
  t.mock.method(store, 'savePrepared', async (prepared) => {
    const saved = await originalSave(prepared)
    if (blockFirst) {
      blockFirst = false
      entered.resolve()
      await release.promise
    }
    return saved
  })

  const firstTurn = runTurn(fixture.agent, 'start an Active compaction')
  try {
    await entered.promise
    await fixture.gateway.updateSettings({ settings: { mode: 'off' } })
    await fixture.gateway.updateSettings({ settings: { mode: 'active' } })
  } finally {
    release.resolve()
  }
  await firstTurn
  const results = () => fixture.agent.session.snapshotEvents()
    .filter(event => event.type === 'tool/result')
    .map(event => event.data.message.content[0].text)
  assert.equal(results()[0], `${raw}[exit code: 1]`)
  const afterStale = await fixture.gateway.stats()
  assert.equal(afterStale.totalCalls, null, 'the cancelled request must not add a replacement statistic')
  assert.equal(afterStale.sidecar.count, 0, 'a cache entry written before the mode change must be discarded')

  fixture.adapter.script.push(
    toolCallResponse('inflight-fresh', 'pwsh', { command: 'python -m pytest -q' }),
    textResponse('fresh done'),
  )
  await runTurn(fixture.agent, 'run a new Active compaction after reopening')
  assert.match(results()[1], /\[compacted pytest-v1:/)
  const fresh = await fixture.gateway.stats()
  assert.equal(fresh.totalCalls, 1)
  assert.equal(fresh.replaced, 1)
  assert.equal(fresh.sidecar.count, 1)
})

test('a recall request that finishes after Off and re-open cannot return a late original or add statistics', { skip: SKIP_03 }, async (t) => {
  const raw = samplePytestStdout()
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active' },
    nativeToolAllow: ['pwsh', 'output_recall'],
    script: [
      toolCallResponse('recall-source', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('source done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 1,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: raw, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })
  await runTurn(fixture.agent, 'create one recoverable result')
  const firstText = fixture.agent.session.snapshotEvents()
    .find(event => event.type === 'tool/result').data.message.content[0].text
  const id = /output_recall id=([0-9a-f]{16})/.exec(firstText)?.[1]
  assert.ok(id)

  const store = fixture.gateway._sidecar
  const originalLookup = store.lookup.bind(store)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  let blockFirst = true
  t.mock.method(store, 'lookup', async (...args) => {
    const loaded = await originalLookup(...args)
    if (blockFirst) {
      blockFirst = false
      entered.resolve()
      await release.promise
    }
    return loaded
  })

  fixture.adapter.script.push(
    toolCallResponse('late-recall', 'output_recall', { id, selector: 'full' }),
    textResponse('late recall done'),
  )
  const lateTurn = runTurn(fixture.agent, 'request recall before closing')
  try {
    await entered.promise
    await fixture.gateway.updateSettings({ settings: { mode: 'off' } })
    await fixture.gateway.updateSettings({ settings: { mode: 'active' } })
  } finally {
    release.resolve()
  }
  await lateTurn
  const results = () => fixture.agent.session.snapshotEvents()
    .filter(event => event.type === 'tool/result')
    .map(event => event.data.message.content[0].text)
  assert.notEqual(results()[1], raw)
  assert.equal(results()[1].includes('failure-00 unique assertion'), false)
  assert.match(results()[1], /output compaction changed during this request/)
  await fixture.gateway._audit.flush()
  const entries = (await readFile(fixture.auditFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.equal(entries.length, 1, 'the stale recall must not add an audit statistic')
  assert.equal((await fixture.gateway.stats()).recalled, 0)

  fixture.adapter.script.push(
    toolCallResponse('fresh-recall', 'output_recall', { id, selector: 'full' }),
    textResponse('fresh recall done'),
  )
  await runTurn(fixture.agent, 'retry recall after Active is running again')
  assert.equal(results()[2], `${raw}[exit code: 1]`)
  assert.equal((await fixture.gateway.stats()).recalled, 1)
})

test('turning Off stops an armed evaluation and prevents in-flight evaluation work from reviving', { skip: SKIP_03 }, async (t) => {
  const raw = samplePytestStdout()
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'shadow' },
    script: [
      toolCallResponse('eval-inflight', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('inflight done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 1,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: raw, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })
  await fixture.gateway.startEvaluation({ candidateFilters: ['terminal-clean-v1'], ttlMinutes: 1 })

  const store = fixture.gateway._sidecar
  const originalInspect = store.inspectCapacity.bind(store)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  let blockFirst = true
  t.mock.method(store, 'inspectCapacity', async (...args) => {
    if (blockFirst) {
      blockFirst = false
      entered.resolve()
      await release.promise
    }
    return originalInspect(...args)
  })

  const turn = runTurn(fixture.agent, 'start a shadow evaluation')
  try {
    await entered.promise
    await fixture.gateway.updateSettings({ settings: { mode: 'off' } })
  } finally {
    release.resolve()
  }
  await turn
  const offStatus = await fixture.gateway.status()
  assert.equal(offStatus.mode, 'off')
  assert.equal(offStatus.evaluation.state, 'stopped')
  assert.equal(offStatus.evaluation.evaluatedCalls, 0)
  assert.equal(offStatus.recallToolRegistered, false)
  assert.equal((await fixture.gateway.stats()).totalCalls, null)
  await assert.rejects(
    fixture.gateway.startEvaluation({ candidateFilters: ['terminal-clean-v1'], ttlMinutes: 1 }),
    /关闭模式/,
  )

  await fixture.gateway.updateSettings({ settings: { mode: 'shadow' } })
  await fixture.gateway.startEvaluation({ candidateFilters: ['terminal-clean-v1'], ttlMinutes: 1 })
  fixture.adapter.script.push(
    toolCallResponse('eval-fresh', 'pwsh', { command: 'python -m pytest -q' }),
    textResponse('fresh evaluation done'),
  )
  await runTurn(fixture.agent, 'evaluate again only after explicit re-enable')
  assert.equal((await fixture.gateway.status()).evaluation.evaluatedCalls, 1)
})

test('Off immediately returns raw output, unregisters recall, and preserves existing cache without new statistics', { skip: SKIP_03 }, async (t) => {
  const raw = samplePytestStdout()
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active' },
    nativeToolAllow: ['pwsh', 'output_recall'],
    script: [
      toolCallResponse('off-before', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('before done'),
      toolCallResponse('off-after', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('after done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 1,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: raw, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })
  assert.equal(fixture.gateway.ownsTool('output_recall'), true, 'Active registers the recall tool before the first turn')
  assert.equal(fixture.gateway.ownsTool('pwsh'), false, 'ownership must not claim other tools')
  await runTurn(fixture.agent, 'compact once before closing')
  await fixture.gateway.updateSettings({ settings: { mode: 'off' } })
  assert.equal((await fixture.gateway.status()).recallToolRegistered, false)
  assert.equal(fixture.gateway.ownsTool('output_recall'), false, 'Off removes ownership together with registration')
  await runTurn(fixture.agent, 'run after closing')
  const delivered = fixture.agent.session.snapshotEvents()
    .filter(event => event.type === 'tool/result')
    .map(event => event.data.message.content[0].text)
  assert.match(delivered[0], /\[compacted pytest-v1:/)
  assert.equal(delivered[1], `${raw}[exit code: 1]`)
  const stats = await fixture.gateway.stats()
  assert.equal(stats.totalCalls, 1)
  assert.equal(stats.replaced, 1)
  assert.equal(stats.sidecar.count, 1)
})

test('real git grep and git ls-files outputs pass through DSH, WASM, and session rendering byte-reversibly', { skip: SKIP_03 }, async (t) => {
  const commands = {
    grep: 'git grep -n -F -e "export "',
    files: 'git ls-files',
    patch: 'git diff -p HEAD~1',
    stat: 'git log --stat -n 1',
    blob: 'git show HEAD:src/feature/module-00.ts',
    grepColumn: 'git grep -n --column -F -e "export "',
    tree: 'git ls-tree -r --name-only HEAD',
  }
  let repoDir
  const rawByCommand = new Map()
  const runGit = async (args) => {
    const result = await execFileAsync('git', args, { cwd: repoDir, encoding: 'utf8' })
    return result.stdout
  }
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: {
      mode: 'active',
      filters: ['search-paths-v1', 'file-list-v1', 'git-diff-v1', 'git-log-v1', 'terminal-clean-v1', 'json-toon-v1'],
    },
    hostContext: { platform: 'win32', hostVersion: '0.3.0-rc.4' },
    script: [
      toolCallResponse('call-real-grep', 'pwsh', { command: commands.grep }),
      toolCallResponse('call-real-files', 'pwsh', { command: commands.files }),
      toolCallResponse('call-real-patch', 'pwsh', { command: commands.patch }),
      toolCallResponse('call-real-stat', 'pwsh', { command: commands.stat }),
      toolCallResponse('call-real-blob', 'pwsh', { command: commands.blob }),
      toolCallResponse('call-real-grep-column', 'pwsh', { command: commands.grepColumn }),
      toolCallResponse('call-real-tree', 'pwsh', { command: commands.tree }),
      textResponse('done'),
    ],
    pwshHandler: async (args) => {
      let stdout
      if (args.command === commands.grep) stdout = await runGit(['grep', '-n', '-F', '-e', 'export '])
      else if (args.command === commands.files) stdout = await runGit(['ls-files'])
      else if (args.command === commands.patch) stdout = await runGit(['diff', '-p', 'HEAD~1'])
      else if (args.command === commands.stat) stdout = await runGit(['log', '--stat', '-n', '1'])
      else if (args.command === commands.blob) stdout = await runGit(['show', 'HEAD:src/feature/module-00.ts'])
      else if (args.command === commands.grepColumn) stdout = await runGit(['grep', '-n', '--column', '-F', '-e', 'export '])
      else if (args.command === commands.tree) stdout = await runGit(['ls-tree', '-r', '--name-only', 'HEAD'])
      else throw new Error(`unexpected command: ${args.command}`)
      rawByCommand.set(args.command, stdout)
      return {
        kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
        stdout: { text: stdout, truncated: false }, stderr: { text: '', truncated: false },
      }
    },
  })
  repoDir = fixture.dir
  await mkdir(join(repoDir, 'src', 'feature'), { recursive: true })
  for (let file = 0; file < 24; file += 1) {
    const name = `module-${String(file).padStart(2, '0')}.ts`
    const lines = Array.from({ length: 12 }, (_, line) =>
      `export const value_${String(file).padStart(2, '0')}_${String(line).padStart(2, '0')} = ${file * 100 + line}`)
    await writeFile(join(repoDir, 'src', 'feature', name), `${lines.join('\n')}\n`)
  }
  await execFileAsync('git', ['init', '-q'], { cwd: repoDir })
  await execFileAsync('git', ['config', 'user.email', 'compactor@example.test'], { cwd: repoDir })
  await execFileAsync('git', ['config', 'user.name', 'Compactor Test'], { cwd: repoDir })
  await execFileAsync('git', ['add', 'src'], { cwd: repoDir })
  await execFileAsync('git', ['commit', '-q', '-m', 'fixture'], { cwd: repoDir })
  await writeFile(
    join(repoDir, 'src', 'feature', 'module-00.ts'),
    `${await readFile(join(repoDir, 'src', 'feature', 'module-00.ts'), 'utf8')}export const later = true\n`,
  )
  await execFileAsync('git', ['add', 'src'], { cwd: repoDir })
  await execFileAsync('git', ['commit', '-q', '-m', 'second fixture commit'], { cwd: repoDir })

  await runTurn(fixture.agent, 'inspect a real git repository')
  const results = fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  assert.equal(results.length, 7)
  assert.match(results[0], /@file src\/feature\/module-00\.ts/)
  assert.match(results[1], /@dir src\/feature\//)
  assert.ok(Buffer.byteLength(results[0]) < Buffer.byteLength(rawByCommand.get(commands.grep)))
  assert.ok(Buffer.byteLength(results[1]) < Buffer.byteLength(rawByCommand.get(commands.files)))
  assert.equal(decodeNavigationOutput(results[0]), rawByCommand.get(commands.grep))
  assert.equal(decodeNavigationOutput(results[1]), rawByCommand.get(commands.files))
  assert.equal(results[2], rawByCommand.get(commands.patch), 'explicit patch requests must stay complete')
  assert.equal(results[3], rawByCommand.get(commands.stat), 'explicit file stats must stay complete')
  assert.equal(results[4], rawByCommand.get(commands.blob), 'git blob reads must stay protected')
  assert.equal(decodeNavigationOutput(results[5]), rawByCommand.get(commands.grepColumn))
  assert.equal(decodeNavigationOutput(results[6]), rawByCommand.get(commands.tree))
  assert.ok(fixture.ctx.tools.get('output_recall'), 'enabled lossy rules keep the recall tool available')
  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 4)
  assert.equal(stats.byFilter['search-paths-v1']?.replaced, 2)
  assert.equal(stats.byFilter['file-list-v1']?.replaced, 2)
  assert.equal(stats.byReason['git-diff-v1-bypass-flag'], 1)
  assert.equal(stats.byReason['git-log-v1-bypass-flag'], 1)
  assert.equal(stats.byReason['protected-reader'], 1)
  assert.equal(stats.sidecar.count, 0, 'protected lossy-rule outputs must not write a sidecar')
})

test('explicit git presentation options stay byte-identical while ordinary diffs still compact', { skip: SKIP_03 }, async (t) => {
  const commands = {
    binary: 'git diff --binary HEAD~1 HEAD',
    fullIndex: 'git diff --full-index HEAD~1 HEAD -- src/big.txt',
    abbrev: 'git diff --abbrev=40 HEAD~1 HEAD -- src/big.txt',
    context: 'git -c diff.context=30 diff HEAD~1 HEAD -- src/big.txt',
    copy: 'git diff -C -C HEAD~1 HEAD',
    decorate: 'git log --decorate -n 2',
    decoratedByConfig: 'git log -n 2',
    normal: 'git diff HEAD~1 HEAD -- src/big.txt',
  }
  const rawByCommand = new Map()
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['git-diff-v1', 'git-log-v1', 'terminal-clean-v1', 'json-toon-v1'] },
    script: [
      toolCallResponse('call-git-binary', 'pwsh', { command: commands.binary }),
      toolCallResponse('call-git-full-index', 'pwsh', { command: commands.fullIndex }),
      toolCallResponse('call-git-abbrev', 'pwsh', { command: commands.abbrev }),
      toolCallResponse('call-git-context', 'pwsh', { command: commands.context }),
      toolCallResponse('call-git-copy', 'pwsh', { command: commands.copy }),
      toolCallResponse('call-git-decorate', 'pwsh', { command: commands.decorate }),
      toolCallResponse('call-git-decorated-by-config', 'pwsh', { command: commands.decoratedByConfig }),
      toolCallResponse('call-git-normal', 'pwsh', { command: commands.normal }),
      textResponse('done'),
    ],
    pwshHandler: async (args) => {
      const runGit = gitArgs => execFileAsync('git', gitArgs, { cwd: repoDir, encoding: 'utf8' })
      let stdout
      if (args.command === commands.binary) stdout = (await runGit(['diff', '--binary', 'HEAD~1', 'HEAD'])).stdout
      else if (args.command === commands.fullIndex) stdout = (await runGit(['diff', '--full-index', 'HEAD~1', 'HEAD', '--', 'src/big.txt'])).stdout
      else if (args.command === commands.abbrev) stdout = (await runGit(['diff', '--abbrev=40', 'HEAD~1', 'HEAD', '--', 'src/big.txt'])).stdout
      else if (args.command === commands.context) stdout = (await runGit(['-c', 'diff.context=30', 'diff', 'HEAD~1', 'HEAD', '--', 'src/big.txt'])).stdout
      else if (args.command === commands.copy) stdout = (await runGit(['diff', '-C', '-C', 'HEAD~1', 'HEAD'])).stdout
      else if (args.command === commands.decorate) stdout = (await runGit(['log', '--decorate', '-n', '2'])).stdout
      else if (args.command === commands.decoratedByConfig) stdout = (await runGit(['log', '-n', '2'])).stdout
      else if (args.command === commands.normal) stdout = (await runGit(['diff', 'HEAD~1', 'HEAD', '--', 'src/big.txt'])).stdout
      else throw new Error(`unexpected command: ${args.command}`)
      rawByCommand.set(args.command, stdout)
      return {
        kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
        stdout: { text: stdout, truncated: false }, stderr: { text: '', truncated: false },
      }
    },
  })
  const repoDir = fixture.dir
  await mkdir(join(repoDir, 'src'), { recursive: true })
  const baseLines = Array.from({ length: 60 }, (_, index) => `line-${index}-${'a'.repeat(28)}`)
  const changedLines = baseLines.map((line, index) =>
    index >= 10 && index < 50 ? `changed-${index}-${'b'.repeat(28)}` : line)
  await writeFile(join(repoDir, 'src', 'big.txt'), `${baseLines.join('\n')}\n`)
  await writeFile(join(repoDir, 'blob.bin'), Buffer.from(Array.from({ length: 4096 }, (_, index) => (index * 37 + 11) % 256)))
  await execFileAsync('git', ['init', '-q'], { cwd: repoDir })
  await execFileAsync('git', ['config', 'user.email', 'compactor@example.test'], { cwd: repoDir })
  await execFileAsync('git', ['config', 'user.name', 'Compactor Test'], { cwd: repoDir })
  await execFileAsync('git', ['config', 'color.ui', 'false'], { cwd: repoDir })
  await execFileAsync('git', ['add', 'src', 'blob.bin'], { cwd: repoDir })
  await execFileAsync('git', ['commit', '-q', '-m', 'base'], { cwd: repoDir })
  await writeFile(join(repoDir, 'src', 'copy.txt'), `${baseLines.join('\n')}\n`)
  await writeFile(join(repoDir, 'src', 'big.txt'), `${changedLines.join('\n')}\n`)
  await writeFile(join(repoDir, 'blob.bin'), Buffer.from(Array.from({ length: 4096 }, (_, index) => (index * 53 + 7) % 256)))
  await execFileAsync('git', ['add', 'src', 'blob.bin'], { cwd: repoDir })
  await execFileAsync('git', ['commit', '-q', '-m', 'head'], { cwd: repoDir })
  await execFileAsync('git', ['config', 'log.decorate', 'short'], { cwd: repoDir })

  await runTurn(fixture.agent, 'compare git presentation requests')
  const results = fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  assert.equal(results.length, 8)
  assert.ok(Buffer.byteLength(rawByCommand.get(commands.binary)) > 2_048)
  assert.ok(Buffer.byteLength(rawByCommand.get(commands.fullIndex)) > 2_048)
  assert.ok(Buffer.byteLength(rawByCommand.get(commands.abbrev)) > 2_048)
  assert.ok(Buffer.byteLength(rawByCommand.get(commands.context)) > 2_048)
  assert.match(rawByCommand.get(commands.copy), /copy from src\/big\.txt/)
  assert.match(rawByCommand.get(commands.decorate), /\(HEAD -> /)
  assert.match(rawByCommand.get(commands.decoratedByConfig), /\(HEAD -> /)
  assert.equal(results[0], rawByCommand.get(commands.binary), 'explicit binary patches must stay complete')
  assert.equal(results[1], rawByCommand.get(commands.fullIndex), 'full-index output must stay complete')
  assert.equal(results[2], rawByCommand.get(commands.abbrev), 'explicit hash abbreviation must stay complete')
  assert.equal(results[3], rawByCommand.get(commands.context), 'global context presentation config must stay complete')
  assert.equal(results[4], rawByCommand.get(commands.copy), 'copy detection metadata must stay complete')
  assert.equal(results[5], rawByCommand.get(commands.decorate), 'explicit decorations must stay complete')
  assert.equal(results[6], rawByCommand.get(commands.decoratedByConfig), 'configured decorations must stay complete')
  assert.notEqual(results[7], rawByCommand.get(commands.normal), 'ordinary diffs must still compact')
  assert.match(results[7], /^git-diff: 1 files/)
  assert.ok(Buffer.byteLength(results[7]) < Buffer.byteLength(rawByCommand.get(commands.normal)))
  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 1)
  assert.equal(stats.byFilter['git-diff-v1']?.replaced, 1)
  assert.equal(stats.byReason['git-diff-v1-bypass-flag'], 5)
  assert.equal(stats.byReason['git-log-v1-bypass-flag'], 1)
  assert.equal(stats.sidecar.count, 1)
})

test('real Git paths with leading spaces, embedded separators, quotes, hash names, and renames recall their own hunks', { skip: SKIP_03 }, async (t) => {
  const repoDir = await mkdtemp(join(tmpdir(), 'dsh-compactor-git-paths-'))
  t.after(() => rm(repoDir, { recursive: true, force: true }))
  await execFileAsync('git', ['init', '-q'], { cwd: repoDir })
  await execFileAsync('git', ['config', 'user.email', 'compactor@example.test'], { cwd: repoDir })
  await execFileAsync('git', ['config', 'user.name', 'Compactor Test'], { cwd: repoDir })
  const files = [
    { path: '!first.js', marker: 'bang-marker' },
    { path: '#1', marker: 'hash-name-marker' },
    { path: 'foo.js', marker: 'root-marker' },
    { path: ' foo.js', marker: 'leading-marker' },
    { path: 'app b/foo.js', marker: 'embedded-marker' },
    { path: '中文.js', marker: 'quoted-marker' },
    { path: 'old name.js', marker: 'rename-marker', renameTo: 'new name.js' },
  ]
  const initialLines = Array.from({ length: 120 }, (_, index) => `old-${index}-${'o'.repeat(18)}`)
  const initial = `${initialLines.join('\n')}\n`
  const changed = marker => [
    `unique ${marker}`,
    ...Array.from({ length: 38 }, (_, index) => `new-${index}-${'n'.repeat(18)}`),
    `tail ${marker}`,
    '',
  ].join('\n')
  for (const file of files) {
    const target = join(repoDir, file.path)
    await mkdir(join(target, '..'), { recursive: true })
    await writeFile(target, initial)
  }
  await execFileAsync('git', ['add', '.'], { cwd: repoDir })
  await execFileAsync('git', ['commit', '-q', '-m', 'base paths'], { cwd: repoDir })
  for (const file of files) {
    if (file.renameTo) {
      await execFileAsync('git', ['mv', file.path, file.renameTo], { cwd: repoDir })
      const renamed = [
        ...initialLines.slice(0, 20),
        ...changed(file.marker).split('\n').filter(line => line !== ''),
        ...initialLines.slice(60),
        '',
      ].join('\n')
      await writeFile(join(repoDir, file.renameTo), renamed)
    } else {
      const updated = [
        ...initialLines.slice(0, 20),
        ...changed(file.marker).split('\n').filter(line => line !== ''),
        ...initialLines.slice(60),
        '',
      ].join('\n')
      await writeFile(join(repoDir, file.path), updated)
    }
  }
  const { stdout: diff } = await execFileAsync('git', ['diff', '-M', 'HEAD'], { cwd: repoDir, encoding: 'utf8' })
  assert.ok(Buffer.byteLength(diff) > 2_048)
  assert.match(diff, /rename from old name\.js/)
  assert.match(diff, /rename to new name\.js/)

  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['git-diff-v1'] },
    nativeToolAllow: ['pwsh', 'output_recall'],
    script: [
      toolCallResponse('git-path-diff', 'pwsh', { command: 'git diff -M HEAD' }),
      textResponse('diff done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 0,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: diff, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })
  await runTurn(fixture.agent, 'inspect every ambiguous Git path')
  const results = () => fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  const compacted = results()[0]
  const summaryPaths = [...compacted.matchAll(/^--- (.*?) \[/gm)].map(match => match[1])
  assert.deepEqual(
    [...summaryPaths].sort(),
    ['!first.js', '#1', ' foo.js', 'app b/foo.js', 'foo.js', 'new name.js', '中文.js'].sort(),
  )
  const id = /output_recall id=([0-9a-f]{16})/.exec(compacted)?.[1]
  assert.ok(id)
  const selectors = [...compacted.matchAll(/recall: (hunk:#\d+:\d+)/g)].map(match => match[1])
  assert.equal(selectors.length, files.length)
  assert.equal(new Set(selectors).size, files.length)

  fixture.adapter.script.push(
    ...selectors.map((selector, index) =>
      toolCallResponse(`git-path-recall-${index}`, 'output_recall', { id, selector })),
    textResponse('recalls done'),
  )
  await runTurn(fixture.agent, 'recall each Git hunk')
  const recalled = results().slice(1)
  assert.equal(recalled.length, files.length)
  const markers = files.map(file => file.marker)
  for (const text of recalled) {
    const matched = markers.filter(marker => text.includes(marker))
    assert.equal(matched.length, 1, `recall must identify one file, got ${JSON.stringify(matched)}`)
  }
  assert.deepEqual(new Set(recalled.flatMap(text => markers.filter(marker => text.includes(marker)))), new Set(markers))
})

test('colored Git diffs from explicit config and repository config recall every numbered file and hunk', { skip: SKIP_03 }, async (t) => {
  const commands = {
    explicit: 'git -c color.ui=always diff -M HEAD',
    configured: 'git diff -M HEAD',
  }
  const rawByCommand = new Map()
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['git-diff-v1'] },
    nativeToolAllow: ['pwsh', 'output_recall'],
    script: [
      toolCallResponse('colored-explicit', 'pwsh', { command: commands.explicit }),
      toolCallResponse('colored-configured', 'pwsh', { command: commands.configured }),
      textResponse('colored diffs done'),
    ],
    pwshHandler: async (args) => {
      const runGit = gitArgs => execFileAsync('git', gitArgs, { cwd: repoDir, encoding: 'utf8' })
      let stdout
      if (args.command === commands.explicit) stdout = (await runGit(['-c', 'color.ui=always', 'diff', '-M', 'HEAD'])).stdout
      else if (args.command === commands.configured) stdout = (await runGit(['diff', '-M', 'HEAD'])).stdout
      else throw new Error(`unexpected command: ${args.command}`)
      rawByCommand.set(args.command, stdout)
      return {
        kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
        stdout: { text: stdout, truncated: false }, stderr: { text: '', truncated: false },
      }
    },
  })
  const repoDir = fixture.dir
  await mkdir(join(repoDir, 'src'), { recursive: true })
  const firstBase = []
  const firstChanged = []
  for (let hunk = 1; hunk <= 4; hunk += 1) {
    for (let line = 1; line <= 30; line += 1) {
      firstBase.push(`old-${hunk}-${line}-${'o'.repeat(20)}`)
      firstChanged.push(line === 1
        ? `new-${hunk}-${line}-first-hunk-${hunk}-${'n'.repeat(16)}`
        : `new-${hunk}-${line}-${'n'.repeat(20)}`)
    }
    for (let line = 1; line <= 10; line += 1) {
      const context = `context-${hunk}-${line}-${'c'.repeat(20)}`
      firstBase.push(context)
      firstChanged.push(context)
    }
  }
  const hashBase = Array.from({ length: 60 }, (_, index) => `hash-old-${index}-${'a'.repeat(20)}`)
  const hashChanged = [
    ...hashBase.slice(0, 10),
    'hash-marker',
    ...Array.from({ length: 39 }, (_, index) => `hash-new-${index}-${'b'.repeat(20)}`),
    ...hashBase.slice(50),
  ]
  const renameBase = Array.from({ length: 120 }, (_, index) => `rename-old-${index}-${'r'.repeat(20)}`)
  const renameChanged = [
    ...renameBase.slice(0, 20),
    'rename-marker',
    ...Array.from({ length: 39 }, (_, index) => `rename-new-${index}-${'s'.repeat(20)}`),
    ...renameBase.slice(60),
  ]
  await writeFile(join(repoDir, '!first.js'), `${firstBase.join('\n')}\n`)
  await writeFile(join(repoDir, '#1'), `${hashBase.join('\n')}\n`)
  await writeFile(join(repoDir, 'old name.js'), `${renameBase.join('\n')}\n`)
  await execFileAsync('git', ['init', '-q'], { cwd: repoDir })
  await execFileAsync('git', ['config', 'user.email', 'compactor@example.test'], { cwd: repoDir })
  await execFileAsync('git', ['config', 'user.name', 'Compactor Test'], { cwd: repoDir })
  await execFileAsync('git', ['config', 'color.ui', 'always'], { cwd: repoDir })
  await execFileAsync('git', ['add', '.'], { cwd: repoDir })
  await execFileAsync('git', ['commit', '-q', '-m', 'colored base'], { cwd: repoDir })
  await writeFile(join(repoDir, '!first.js'), `${firstChanged.join('\n')}\n`)
  await writeFile(join(repoDir, '#1'), `${hashChanged.join('\n')}\n`)
  await execFileAsync('git', ['mv', 'old name.js', 'new name.js'], { cwd: repoDir })
  await writeFile(join(repoDir, 'new name.js'), `${renameChanged.join('\n')}\n`)

  await runTurn(fixture.agent, 'inspect colored git diffs')
  const results = () => fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  const firstCompacted = results()[0]
  const secondCompacted = results()[1]
  for (const raw of rawByCommand.values()) assert.ok(raw.includes('\x1b['), 'Git output must actually be colored')
  const summaryPaths = [...firstCompacted.matchAll(/^--- (.*?) \[/gm)].map(match => match[1])
  assert.deepEqual(summaryPaths, ['!first.js', '#1', 'new name.js'])
  const selectors = [...firstCompacted.matchAll(/recall: (hunk:#\d+:\d+)/g)].map(match => match[1])
  assert.deepEqual(selectors, [
    'hunk:#1:1', 'hunk:#1:2', 'hunk:#1:3', 'hunk:#1:4',
    'hunk:#2:1', 'hunk:#3:1',
  ])
  assert.deepEqual(
    [...secondCompacted.matchAll(/recall: (hunk:#\d+:\d+)/g)].map(match => match[1]),
    selectors,
  )
  const firstId = /output_recall id=([0-9a-f]{16})/.exec(firstCompacted)?.[1]
  const secondId = /output_recall id=([0-9a-f]{16})/.exec(secondCompacted)?.[1]
  assert.ok(firstId && secondId && firstId !== secondId)

  const expectedMarkers = new Map([
    ['hunk:#1:1', 'first-hunk-1'],
    ['hunk:#1:2', 'first-hunk-2'],
    ['hunk:#1:3', 'first-hunk-3'],
    ['hunk:#1:4', 'first-hunk-4'],
    ['hunk:#2:1', 'hash-marker'],
    ['hunk:#3:1', 'rename-marker'],
  ])
  fixture.adapter.script.push(
    ...selectors.map((selector, index) =>
      toolCallResponse(`colored-recall-${index}`, 'output_recall', { id: firstId, selector })),
    textResponse('colored recalls done'),
  )
  await runTurn(fixture.agent, 'recall every colored Git hunk')
  const recalled = results().slice(2)
  assert.equal(recalled.length, selectors.length)
  for (const [index, selector] of selectors.entries()) {
    const text = recalled[index]
    const marker = expectedMarkers.get(selector)
    assert.ok(text.includes(marker), `${selector} should include ${marker}`)
    for (const [otherSelector, otherMarker] of expectedMarkers) {
      if (otherSelector !== selector) {
        assert.equal(text.includes(otherMarker), false, `${selector} must not include ${otherMarker}`)
      }
    }
    assert.ok(text.includes('\x1b['), `${selector} should return the original colored lines`)
  }
  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 2)
  assert.equal(stats.sidecar.count, 2)
})

test('real colored Git log commits recall by displayed hashes and reject ambiguous shorthand prefixes', { skip: SKIP_03 }, async (t) => {
  const repoDir = await mkdtemp(join(tmpdir(), 'dsh-compactor-colored-log-'))
  t.after(() => rm(repoDir, { recursive: true, force: true }))
  const runGit = async (args) => execFileAsync('git', args, { cwd: repoDir, encoding: 'utf8' })
  const bodyFor = (index) => Array.from(
    { length: 10 },
    (_, line) => `body-${index}-line-${line}-${'x'.repeat(32)}`,
  ).join('\n')
  const commitSubject = (index, attempt) => `commit-marker-${index}${attempt === undefined ? '' : ` attempt-${attempt}`}`
  const commitMessage = (index, attempt) => `${commitSubject(index, attempt)}\n\n${bodyFor(index)}`
  await runGit(['init', '-q'])
  await runGit(['config', 'user.email', 'compactor@example.test'])
  await runGit(['config', 'user.name', 'Compactor Test'])
  await mkdir(join(repoDir, 'src'), { recursive: true })
  for (let index = 0; index < 5; index += 1) {
    await writeFile(join(repoDir, 'src', `commit-${index}.txt`), `marker-${index}\n`)
    await runGit(['add', '.'])
    await runGit(['commit', '-q', '-m', commitMessage(index)])
  }
  const listCommits = async () => (await runGit(['log', '-n', '5', '--format=%H%x00%s'])).stdout
    .trim()
    .split('\n')
    .map((line) => {
      const [hash, subject] = line.split('\0')
      return { hash, subject }
    })
  const sharedPrefix = (commits) => {
    for (let left = 0; left < commits.length; left += 1) {
      for (let right = left + 1; right < commits.length; right += 1) {
        let length = 0
        while (length < commits[left].hash.length && commits[left].hash[length] === commits[right].hash[length]) length += 1
        if (length > 0) return commits[left].hash.slice(0, Math.min(length, 7))
      }
    }
    return null
  }
  let commits = await listCommits()
  let ambiguousPrefix = sharedPrefix(commits)
  for (let attempt = 1; ambiguousPrefix === null && attempt <= 512; attempt += 1) {
    await runGit(['commit', '--amend', '-q', '--allow-empty', '-m', commitMessage(4, attempt)])
    commits = await listCommits()
    ambiguousPrefix = sharedPrefix(commits)
  }
  assert.ok(ambiguousPrefix, 'five real commits must expose a repeated displayed hash prefix')
  const logCommand = 'git -c color.ui=always log -n 5'
  const rawLog = (await runGit(['-c', 'color.ui=always', 'log', '-n', '5'])).stdout
  assert.ok(rawLog.includes('\x1b['), 'real Git log output must contain ANSI styling')

  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['git-log-v1'] },
    nativeToolAllow: ['pwsh', 'output_recall'],
    script: [
      toolCallResponse('colored-log', 'pwsh', {
        description: 'Inspect five real colored commits',
        command: logCommand,
      }),
      textResponse('colored log done'),
    ],
    pwshHandler: async (args) => {
      assert.equal(args.command, logCommand)
      const stdout = (await runGit(['-c', 'color.ui=always', 'log', '-n', '5'])).stdout
      return {
        kind: 'foreground',
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        timeoutMs: 30_000,
        stdout: { text: stdout, truncated: false },
        stderr: { text: '', truncated: false },
      }
    },
  })
  await runTurn(fixture.agent, 'inspect real colored git history')
  const results = () => fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  const compacted = results()[0]
  assert.match(compacted, /^git-log: 5 commits/)
  const displayedHashes = [...compacted.matchAll(/^([0-9a-f]{8}) \d{4} /gm)].map(match => match[1])
  assert.deepEqual(displayedHashes, commits.map(entry => entry.hash.slice(0, 8)))
  const id = /output_recall id=([0-9a-f]{16})/.exec(compacted)?.[1]
  assert.ok(id)

  fixture.adapter.script.push(
    ...displayedHashes.map((hash, index) =>
      toolCallResponse(`colored-log-recall-${index}`, 'output_recall', {
        id,
        selector: `commit:${hash}`,
      })),
    toolCallResponse('colored-log-ambiguous', 'output_recall', {
      id,
      selector: `commit:${ambiguousPrefix}`,
    }),
    textResponse('colored log recalls done'),
  )
  await runTurn(fixture.agent, 'recall each colored commit and reject an ambiguous prefix')
  const recalled = results().slice(1)
  assert.equal(recalled.length, displayedHashes.length + 1)
  const rawBlocks = rawLog
    .split(/(?=\x1b\[[0-9;]*mcommit [0-9a-f]{40})/)
    .filter(Boolean)
  assert.equal(rawBlocks.length, displayedHashes.length)
  const rawBlockByHash = new Map(rawBlocks.map((block) => {
    const firstLine = block.slice(0, block.indexOf('\n')).replace(/\x1b\[[0-9;]*m/g, '')
    const hash = /^commit ([0-9a-f]{40})/.exec(firstLine)?.[1]
    return [hash, block]
  }))
  for (const [index, hash] of displayedHashes.entries()) {
    assert.equal(recalled[index], rawBlockByHash.get(commits[index].hash), `commit:${hash} must return its exact colored block`)
    assert.match(recalled[index], /commit-marker-\d/)
    assert.ok(recalled[index].includes('\x1b['))
  }
  assert.match(recalled.at(-1), /^Ambiguous Git commit selector/)
  assert.ok(recalled.at(-1).includes(ambiguousPrefix))
  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 1)
  assert.equal(stats.byFilter['git-log-v1']?.replaced, 1)
  assert.equal(stats.recallOutcomes.hit, 5)
  assert.equal(stats.recallOutcomes['recall-ambiguous-commit'], 1)
  assert.equal(stats.sidecar.count, 1)
})

test('real rg, grep, and Select-String outputs reach the final session display through DSH', { skip: SKIP_03 }, async (t) => {
  const commandAvailable = async (file, args) => {
    try {
      await execFileAsync(file, args, { encoding: 'utf8' })
      return true
    } catch {
      return false
    }
  }
  const available = {
    rg: await commandAvailable('rg', ['--version']),
    grep: process.platform !== 'win32' && await commandAvailable('grep', ['--version']),
    pwsh: process.platform === 'win32' && await commandAvailable('pwsh', ['-NoProfile', '-Command', 'exit 0']),
  }
  const required = process.platform === 'win32' ? ['rg', 'pwsh'] : ['rg', 'grep']
  if (process.env.COMPACTOR_CLI_CI === '1') {
    for (const name of required) {
      if (!available[name]) throw new Error(`${name} is required by the compactor CLI workflow`)
    }
  }
  const commands = []
  if (available.rg) {
    commands.push({
      kind: 'search',
      command: 'rg -n --no-heading --color never --sort path -F "export " src/feature',
      run: cwd => execFileAsync('rg', ['-n', '--no-heading', '--color', 'never', '--sort', 'path', '-F', 'export ', 'src/feature'], { cwd, encoding: 'utf8' }),
    })
    commands.push({
      kind: 'files',
      command: 'rg --files --sort path src/feature',
      run: cwd => execFileAsync('rg', ['--files', '--sort', 'path', 'src/feature'], { cwd, encoding: 'utf8' }),
    })
  }
  if (available.grep) {
    commands.push({
      kind: 'search',
      command: 'grep -rnH -F -e "export " src/feature',
      run: cwd => execFileAsync('grep', ['-rnH', '-F', '-e', 'export ', 'src/feature'], { cwd, encoding: 'utf8' }),
    })
  }
  if (available.pwsh) {
    commands.push({
      kind: 'search',
      command: "Select-String -Path 'src/feature/*.ts' -Pattern 'export ' | Out-String -Width 400",
      run: cwd => execFileAsync('pwsh', ['-NoProfile', '-Command', "Select-String -Path 'src/feature/*.ts' -Pattern 'export ' | Out-String -Width 400"], { cwd, encoding: 'utf8' }),
    })
  }
  if (commands.length === 0) {
    t.skip('no real CLI search command is available on this host')
    return
  }

  let repoDir
  const rawByCommand = new Map()
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['search-paths-v1', 'file-list-v1'] },
    hostContext: { platform: 'win32', hostVersion: '0.3.0-rc.4' },
    script: [
      ...commands.map((entry, index) => toolCallResponse(`call-cli-${index}`, 'pwsh', { command: entry.command })),
      textResponse('done'),
    ],
    pwshHandler: async (args) => {
      const entry = commands.find(candidate => candidate.command === args.command)
      if (!entry) throw new Error(`unexpected command: ${args.command}`)
      const result = await entry.run(repoDir)
      rawByCommand.set(args.command, result.stdout)
      return {
        kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
        stdout: { text: result.stdout, truncated: false }, stderr: { text: '', truncated: false },
      }
    },
  })
  repoDir = fixture.dir
  await mkdir(join(repoDir, 'src', 'feature'), { recursive: true })
  for (let file = 0; file < 24; file += 1) {
    const name = `module-${String(file).padStart(2, '0')}.ts`
    const lines = Array.from({ length: 12 }, (_, line) =>
      `export const value_${String(file).padStart(2, '0')}_${String(line).padStart(2, '0')} = ${file * 100 + line}`)
    await writeFile(join(repoDir, 'src', 'feature', name), `${lines.join('\n')}\n`)
  }
  await execFileAsync('git', ['init', '-q'], { cwd: repoDir })
  await execFileAsync('git', ['config', 'user.email', 'compactor@example.test'], { cwd: repoDir })
  await execFileAsync('git', ['config', 'user.name', 'Compactor Test'], { cwd: repoDir })
  await execFileAsync('git', ['add', 'src'], { cwd: repoDir })
  await execFileAsync('git', ['commit', '-q', '-m', 'fixture'], { cwd: repoDir })

  await runTurn(fixture.agent, 'inspect real search tools')
  const results = fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  assert.equal(results.length, commands.length)
  for (let index = 0; index < commands.length; index += 1) {
    const raw = rawByCommand.get(commands[index].command)
    assert.ok(raw.length > 0, commands[index].command)
    assert.ok(Buffer.byteLength(results[index]) < Buffer.byteLength(raw), commands[index].command)
    assert.equal(decodeNavigationOutput(results[index]), raw, commands[index].command)
  }
  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, commands.length)
  assert.equal(stats.byFilter['search-paths-v1']?.replaced ?? 0, commands.filter(entry => entry.kind === 'search').length)
  assert.equal(stats.byFilter['file-list-v1']?.replaced ?? 0, commands.filter(entry => entry.kind === 'files').length)
})

test('real Bash and PowerShell host rendering survives the independent navigation decoder and preserves exit status', { skip: SKIP_03 }, async (t) => {
  const shell = process.env.COMPACTOR_HOST_SHELL || (process.platform === 'win32' ? 'pwsh' : 'bash')
  assert.ok(shell === 'pwsh' || shell === 'bash', `unsupported COMPACTOR_HOST_SHELL: ${shell}`)
  const commandAvailable = async (file, args) => {
    try {
      await execFileAsync(file, args, { encoding: 'utf8' })
      return true
    } catch {
      return false
    }
  }
  const available = {
    shell: await commandAvailable(shell, shell === 'pwsh'
      ? ['-NoProfile', '-Command', 'exit 0']
      : ['-c', 'exit 0']),
    rg: await commandAvailable('rg', ['--version']),
    grep: shell === 'pwsh' ? true : await commandAvailable('grep', ['--version']),
    git: await commandAvailable('git', ['--version']),
  }
  const required = shell === 'pwsh'
    ? ['shell', 'rg', 'git']
    : ['shell', 'rg', 'grep', 'git']
  if (process.env.COMPACTOR_CLI_CI === '1') {
    for (const name of required) {
      if (!available[name]) throw new Error(`${name} is required by the compactor host-rendering workflow`)
    }
  }
  if (required.some(name => !available[name])) {
    t.skip(`missing required real shell tooling: ${required.filter(name => !available[name]).join(', ')}`)
    return
  }

  const failureCommand = 'rg -n -F -e "definitely_missing" missing-dir'
  const commands = [
    {
      kind: 'search',
      command: 'rg -n --no-heading --color never --sort path -F "export " src/feature',
    },
    {
      kind: 'search',
      command: 'rg -n --column --no-heading --color never --sort path -F "export " src/feature',
    },
    ...(shell === 'pwsh'
      ? [{
          kind: 'search',
          command: "Select-String -Path 'src/feature/*.ts' -Pattern 'export ' -Context 0,1 | Out-String -Width 400",
        }]
      : [{
          kind: 'search',
          command: 'grep -r -n -H -F -e "export " src/feature',
        }]),
    {
      kind: 'files',
      command: 'git ls-files src/feature',
    },
    {
      kind: 'failure',
      command: failureCommand,
    },
  ]

  let fixture
  const rawByCommand = new Map()
  const handler = async (args) => {
    const entry = commands.find(candidate => candidate.command === args.command)
    if (!entry) throw new Error(`unexpected shell command: ${args.command}`)
    const shellArgs = shell === 'pwsh'
      ? ['-NoProfile', '-Command', entry.command]
      : ['-c', entry.command]
    let value
    try {
      const result = await execFileAsync(shell, shellArgs, { cwd: fixture.dir, encoding: 'utf8' })
      value = {
        kind: 'foreground',
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        timeoutMs: 30_000,
        stdout: { text: result.stdout, truncated: false },
        stderr: { text: result.stderr, truncated: false },
      }
    } catch (error) {
      value = {
        kind: 'foreground',
        exitCode: typeof error.code === 'number' ? error.code : 1,
        signal: null,
        timedOut: false,
        aborted: false,
        timeoutMs: 30_000,
        stdout: { text: String(error.stdout ?? ''), truncated: false },
        stderr: { text: String(error.stderr ?? error.message), truncated: false },
      }
    }
    rawByCommand.set(entry.command, value)
    return value
  }

  fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['search-paths-v1', 'file-list-v1'] },
    hostContext: { platform: 'win32', hostVersion: '0.3.0-rc.4' },
    shellTools: { [shell]: handler },
    script: [
      ...commands.map((entry, index) => toolCallResponse(`host-render-${index}`, shell, { command: entry.command })),
      textResponse('done'),
    ],
  })

  await mkdir(join(fixture.dir, 'src', 'feature'), { recursive: true })
  for (let file = 0; file < 24; file += 1) {
    const name = `module-${String(file).padStart(2, '0')}.ts`
    const lines = Array.from({ length: 12 }, (_, line) =>
      `export const value_${String(file).padStart(2, '0')}_${String(line).padStart(2, '0')} = ${file * 100 + line}`)
    await writeFile(join(fixture.dir, 'src', 'feature', name), `${lines.join('\n')}\n`)
  }
  await execFileAsync('git', ['init', '-q'], { cwd: fixture.dir })
  await execFileAsync('git', ['config', 'user.email', 'compactor@example.test'], { cwd: fixture.dir })
  await execFileAsync('git', ['config', 'user.name', 'Compactor Test'], { cwd: fixture.dir })
  await execFileAsync('git', ['add', 'src'], { cwd: fixture.dir })
  await execFileAsync('git', ['commit', '-q', '-m', 'fixture'], { cwd: fixture.dir })

  await runTurn(fixture.agent, 'inspect real shell-rendered navigation output')
  const results = fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  assert.equal(results.length, commands.length)

  for (let index = 0; index < commands.length; index += 1) {
    const command = commands[index]
    const rawValue = rawByCommand.get(command.command)
    assert.ok(rawValue, command.command)
    if (command.kind === 'failure') {
      const expected = renderHostForegroundText(rawValue)
      assert.equal(results[index], expected, 'failed shell output must remain byte-for-byte unchanged')
      assert.notEqual(rawValue.exitCode, 0)
      assert.match(results[index], new RegExp(`\\[exit code: ${rawValue.exitCode}\\]`))
      continue
    }
    const raw = rawValue.stdout.text
    assert.ok(raw.length > 0, command.command)
    assert.ok(Buffer.byteLength(results[index]) < Buffer.byteLength(raw), command.command)
    assert.equal(decodeNavigationOutput(results[index]), raw, command.command)
    if (command.command.includes('--column')) {
      assert.match(raw, /:\d+:\d+:/, 'column output must survive the independent decoder')
    }
    if (command.command.startsWith('Select-String')) {
      assert.match(raw, /^>/m, 'PowerShell context markers must be present and round-trip')
    }
  }

  const stats = await fixture.gateway.stats()
  const compacted = commands.filter(entry => entry.kind !== 'failure').length
  assert.equal(stats.replaced, compacted)
  assert.equal(stats.byFilter['search-paths-v1']?.replaced ?? 0, commands.filter(entry => entry.kind === 'search').length)
  assert.equal(stats.byFilter['file-list-v1']?.replaced ?? 0, 1)
})

test('native DSH shell Off-mode messages are the reference for stderr, nonzero exit, truncation, and spill', { skip: SKIP_03 }, async (t) => {
  const shell = process.platform === 'win32' ? 'pwsh' : 'bash'
  const commandAvailable = async (file, args) => {
    try {
      await execFileAsync(file, args, { encoding: 'utf8' })
      return true
    } catch {
      return false
    }
  }
  const available = {
    shell: await commandAvailable(shell, shell === 'pwsh'
      ? ['-NoProfile', '-Command', 'exit 0']
      : ['-c', 'exit 0']),
    git: await commandAvailable('git', ['--version']),
  }
  if (process.env.COMPACTOR_CLI_CI === '1') {
    for (const [name, usable] of Object.entries(available)) {
      if (!usable) throw new Error(`${name} is required by the compactor native shell workflow`)
    }
  }
  if (!available.shell || !available.git) {
    t.skip(`missing native shell tooling: ${Object.entries(available).filter(([, usable]) => !usable).map(([name]) => name).join(', ')}`)
    return
  }
  const inheritedGitConfigCount = process.env.GIT_CONFIG_COUNT
  if (inheritedGitConfigCount !== undefined) {
    delete process.env.GIT_CONFIG_COUNT
    t.after(() => { process.env.GIT_CONFIG_COUNT = inheritedGitConfigCount })
  }

  const commands = {
    medium: 'git diff --no-index medium-base.txt medium-head.txt',
    large: 'git diff --no-index large-base.txt large-head.txt',
    stderr: 'git status',
  }
  const writeSamples = async (dir) => {
    for (const [prefix, lineCount, changed] of [['medium', 70, 30], ['large', 200, 100]]) {
      const base = Array.from({ length: lineCount }, (_, index) => `base line ${index} ${'b'.repeat(20)}`)
      const head = base.map((line, index) => index >= 5 && index < 5 + changed
        ? `changed line ${index} ${'h'.repeat(20)}`
        : line)
      await writeFile(join(dir, `${prefix}-base.txt`), `${base.join('\n')}\n`)
      await writeFile(join(dir, `${prefix}-head.txt`), `${head.join('\n')}\n`)
    }
  }
  const run = async (mode) => {
    const fixture = await makeRealCompactorHost(t, {
      compactorConfig: mode === 'off'
        ? { mode: 'off', filters: [] }
        : { mode: 'active', filters: ['git-diff-v1', 'git-status-v1', 'terminal-clean-v1', 'json-toon-v1'] },
      nativeShell: { tool: shell, config: { maxOutputBytes: 4096, timeoutMs: 30_000 } },
      nativeToolAllow: mode === 'off' ? [shell] : [shell, 'output_recall'],
      script: [
        toolCallResponse('native-medium', shell, { description: 'Compare medium native diff sample', command: commands.medium }),
        toolCallResponse('native-large', shell, { description: 'Compare large native diff sample', command: commands.large }),
        toolCallResponse('native-stderr', shell, { description: 'Run native failing git status', command: commands.stderr }),
        textResponse('done'),
      ],
    })
    await writeSamples(fixture.dir)
    await runTurn(fixture.agent, 'compare native shell reference messages')
    const events = fixture.agent.session.snapshotEvents()
    const resultOf = (callId) => events
      .find((event) => event.type === 'tool/result' && event.data.message.toolCallId === callId)
      ?.data.message.content[0].text
    const results = {
      medium: resultOf('native-medium'),
      large: resultOf('native-large'),
      stderr: resultOf('native-stderr'),
    }
    for (const [name, text] of Object.entries(results)) assert.equal(typeof text, 'string', name)
    return { fixture, results }
  }

  const off = await run('off')
  const active = await run('active')

  assert.match(off.results.medium, /^diff --git /)
  assert.doesNotMatch(off.results.medium, /\[output truncated/)
  assert.match(off.results.medium, /\[exit code: 1\]$/)
  assert.match(active.results.medium, /^git-diff: 1 files/)
  assert.match(active.results.medium, /\[exit code: 1\]$/, 'nonzero exit status must survive compaction')
  assert.ok(Buffer.byteLength(active.results.medium) < Buffer.byteLength(off.results.medium))

  assert.equal(active.results.stderr, off.results.stderr, 'stderr-only failure must stay byte-for-byte unchanged')
  assert.match(off.results.stderr, /fatal: not a git repository/)
  assert.match(off.results.stderr, /^\[stderr\]\n/)
  assert.match(off.results.stderr, /\[exit code: [1-9]\d*\]$/)

  const notice = /\[output truncated; full output: ([^\]\r\n]+)\]/
  const offSpill = off.results.large.match(notice)?.[1]
  const activeSpill = active.results.large.match(notice)?.[1]
  assert.ok(offSpill, 'Off-mode reference must carry the native truncation notice')
  assert.ok(activeSpill, 'Active mode must keep the native truncation notice')
  const offSpillText = await readFile(offSpill, 'utf8')
  const activeSpillText = await readFile(activeSpill, 'utf8')
  assert.equal(activeSpillText, offSpillText, 'spill must contain the complete native output')
  assert.ok(Buffer.byteLength(offSpillText) > 4096)
  assert.equal(
    active.results.large.replace(activeSpill, '<spill>'),
    off.results.large.replace(offSpill, '<spill>'),
    'truncated native output must remain identical apart from the fresh spill path',
  )
  assert.match(active.results.large, /\[exit code: 1\]$/)

  const stats = await active.fixture.gateway.stats()
  assert.equal(stats.replaced, 1)
  assert.equal(stats.byFilter['git-diff-v1']?.replaced, 1)
  assert.equal(stats.byReason['truncated-output'], 1)
  assert.equal(stats.byReason['empty-stdout'], 1)
  assert.equal(stats.sidecar.count, 1)
})

test('installed native DSH shell executes every applicable navigation operation through the real final message', { skip: SKIP_03 }, async (t) => {
  const shell = process.platform === 'win32' ? 'pwsh' : 'bash'
  const commandAvailable = async (file, args) => {
    try {
      await execFileAsync(file, args, { encoding: 'utf8' })
      return true
    } catch {
      return false
    }
  }
  const available = {
    shell: await commandAvailable(shell, shell === 'pwsh'
      ? ['-NoProfile', '-Command', 'exit 0']
      : ['-c', 'exit 0']),
    rg: await commandAvailable('rg', ['--version']),
    grep: shell === 'pwsh' ? true : await commandAvailable('grep', ['--version']),
    git: await commandAvailable('git', ['--version']),
  }
  const required = shell === 'pwsh'
    ? ['shell', 'rg', 'git']
    : ['shell', 'rg', 'grep', 'git']
  if (process.env.COMPACTOR_CLI_CI === '1') {
    for (const name of required) {
      if (!available[name]) throw new Error(`${name} is required by the native navigation workflow`)
    }
  }
  if (required.some(name => !available[name])) {
    t.skip(`missing required native navigation tooling: ${required.filter(name => !available[name]).join(', ')}`)
    return
  }
  const inheritedGitConfigCount = process.env.GIT_CONFIG_COUNT
  if (inheritedGitConfigCount !== undefined) {
    delete process.env.GIT_CONFIG_COUNT
    t.after(() => { process.env.GIT_CONFIG_COUNT = inheritedGitConfigCount })
  }

  const commands = [
    {
      kind: 'search',
      templateId: 'rg:search',
      command: 'rg -n --no-heading --color never --sort path -F "export " src/modules',
    },
    {
      kind: 'search',
      templateId: 'git:grep',
      command: 'git grep -n -F "export " -- src/modules',
    },
    shell === 'pwsh'
      ? {
          kind: 'search',
          templateId: 'pwsh:select-string',
          command: "Select-String -Path 'src/modules/*/*.ts' -Pattern 'export ' | Out-String -Width 400",
        }
      : {
          kind: 'search',
          templateId: 'grep:search',
          command: 'grep -nH -F -e "export " src/modules/pay-*/index.ts',
        },
    {
      kind: 'files',
      templateId: 'git:ls-files',
      command: 'git ls-files',
    },
    {
      kind: 'files',
      templateId: 'git:ls-tree',
      command: 'git ls-tree -r --name-only HEAD',
    },
    {
      kind: 'files',
      templateId: 'rg:files',
      command: 'rg --files --sort path src/modules',
    },
  ]
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['search-paths-v1', 'file-list-v1'] },
    nativeShell: { tool: shell, config: { maxOutputBytes: 128 * 1024, timeoutMs: 30_000 } },
    nativeToolAllow: [shell],
    script: [
      ...commands.map((entry, index) =>
        toolCallResponse(`navigation-native-${index}`, shell, { description: `Navigation ${entry.templateId}`, command: entry.command })),
      textResponse('navigation done'),
    ],
  })
  for (let directory = 0; directory < 24; directory += 1) {
    const relative = join('src', 'modules', `pay-${String(directory).padStart(2, '0')}`)
    await mkdir(join(fixture.dir, relative), { recursive: true })
    const lines = Array.from({ length: 8 }, (_, line) =>
      `export const value_${directory}_${line} = ${directory * 100 + line}`)
    await writeFile(join(fixture.dir, relative, 'index.ts'), `${lines.join('\n')}\n`)
  }
  await execFileAsync('git', ['init', '-q'], { cwd: fixture.dir })
  await execFileAsync('git', ['config', 'user.email', 'compactor@example.test'], { cwd: fixture.dir })
  await execFileAsync('git', ['config', 'user.name', 'Compactor Test'], { cwd: fixture.dir })
  await execFileAsync('git', ['add', 'src'], { cwd: fixture.dir })
  await execFileAsync('git', ['commit', '-q', '-m', 'navigation fixture'], { cwd: fixture.dir })

  await runTurn(fixture.agent, 'exercise every applicable native navigation template')
  const results = fixture.agent.session.snapshotEvents()
    .filter(event => event.type === 'tool/result')
    .map(event => event.data.message.content[0].text)
  assert.equal(results.length, commands.length)
  for (const [index, entry] of commands.entries()) {
    const raw = shell === 'pwsh'
      ? (await execFileAsync('pwsh', ['-NoProfile', '-Command', entry.command], {
          cwd: fixture.dir,
          encoding: 'utf8',
        })).stdout
      : (await execFileAsync('bash', ['-c', entry.command], {
          cwd: fixture.dir,
          encoding: 'utf8',
        })).stdout
    assert.ok(Buffer.byteLength(raw) > 0, entry.command)
    assert.ok(Buffer.byteLength(results[index]) < Buffer.byteLength(raw), entry.command)
    assert.equal(decodeNavigationOutput(results[index]), raw, entry.command)
  }
  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, commands.length)
  assert.equal(stats.byFilter['search-paths-v1']?.replaced, 3)
  assert.equal(stats.byFilter['file-list-v1']?.replaced, 3)
  const status = await fixture.gateway.status()
  const admitted = status.supportedFilterSpecs.flatMap(spec => spec.admission.availableTemplates ?? [])
  for (const entry of commands) assert.ok(admitted.includes(entry.templateId), entry.templateId)
})

test('active mode applies terminal-clean-v1 on chained commands while protecting file readers and job_output finalizer boundaries', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-compactor-generic-'))
  const sidecarDir = join(dir, 'sidecar')
  const auditFile = join(dir, 'audit.jsonl')
  const genericRaw = Array.from({ length: 12 }, (_, index) =>
    `\x1b[32mStep ${index}\x1b[0m   \r\n\r\n\r\n`).join('')
  const [{ default: SessionStore }, { default: PersistedSessionDataService }, NativeRoot] = await Promise.all([
    import('@deepseek-ai/dsh-session-store'),
    import('@deepseek-ai/dsh-session-data-persisted'),
    import('@deepseek-ai/dsh-tool-registry-native'),
  ])
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeRoot)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})

  registerFakePwsh(ctx, (args) => ({
    kind: 'foreground',
    exitCode: 0,
    signal: null,
    timedOut: false,
    aborted: false,
    timeoutMs: 30_000,
    stdout: {
      text: args.command.includes('Get-Content')
        ? '\x1b[32mraw file content\x1b[0m\n\n\nline2\n'
        : genericRaw,
      truncated: false,
    },
    stderr: { text: '', truncated: false },
  }))
  ctx.tools.register(defineTool({
    name: 'job_output',
    description: 'Fake job_output fixture',
    parameters: { job_id: { type: 'string', required: true } },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', required: true },
          job: {
            type: 'object',
            required: true,
            additionalProperties: true,
            properties: { id: { type: 'string', required: true }, status: { type: 'string', required: true } },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `${value.text}\n[job ${value.job.id}: ${value.job.status}]` }],
    },
    async execute() {
      return {
        text: `Progress 10%\rProgress 50%\rProgress 100%\n${'waiting for worker pool readiness...\n'.repeat(16)}`,
        job: { id: 'job-1', status: 'completed' },
      }
    },
  }))
  await ctx.plugin(OutputCompactorGateway, {
    compactor: { mode: 'active', filters: ['terminal-clean-v1'] },
    __compactorRuntime: {
      sidecar: { directory: sidecarDir },
      audit: { filePath: auditFile },
    },
  })
  const adapter = new ScriptedAdapter([
    toolCallResponse('call-chain-ansi', 'pwsh', { command: 'echo hi && docker logs container-a' }),
    toolCallResponse('call-file-read', 'pwsh', { command: 'Get-Content README.md' }),
    toolCallResponse('call-job-out', 'job_output', { job_id: 'job-1' }),
    textResponse('done'),
  ])
  ctx.llm.registerAdapter(['mock'], adapter)
  const handle = await ctx.agents.create({
    sessionId: 'compactor-generic-session',
    agentOptions: { provider: 'mock', model: 'model' },
    meta: { cwd: dir },
  })
  t.after(async () => {
    try { await handle.dispose() } catch {}
    try { await ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })

  await runTurn(handle.agent, 'run generic cleanup tests')
  const results = handle.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  assert.equal(results.length, 3)
  // Presentation cleanup is lossy and must expose the original through recall.
  assert.ok(results[0].startsWith('Step 0\n\nStep 1\n'))
  assert.match(results[0], /\[compacted terminal-clean-v1:/)
  assert.match(results[0], /output_recall id=[0-9a-f]{16}/)
  // File reader is strictly untouched
  assert.equal(results[1], '\x1b[32mraw file content\x1b[0m\n\n\nline2\n')
  // job_output is consumed incrementally and finalized after this hook; keep its
  // default rendering intact so status lines cannot be lost by the host finalizer.
  const jobRaw = `Progress 10%\rProgress 50%\rProgress 100%\n${'waiting for worker pool readiness...\n'.repeat(16)}`
  assert.equal(results[2], `${jobRaw}\n[job job-1: completed]`)
  const stats = await ctx.get('outputCompactor').stats()
  assert.equal(stats.replaced, 1)
  assert.equal(stats.sidecar.count, 1)
  assert.equal(stats.byReason['job-output-protected'], 1)
})

test('large presentation cleanup pages a byte-exact full recovery through the real recall tool', { skip: SKIP_03 }, async (t) => {
  const raw = `${'Build step finishing     \r\n'.repeat(700)}尾部汉字🚨   `
  let capturedId = null
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['terminal-clean-v1'] },
    nativeToolAllow: ['pwsh', 'output_recall'],
    script: [
      toolCallResponse('call-large-clean', 'pwsh', { command: 'docker logs container-a' }),
    ],
    pwshHandler: () => ({
      kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30_000,
      stdout: { text: raw, truncated: false }, stderr: { text: '', truncated: false },
    }),
  })
  const originalStream = fixture.adapter.stream.bind(fixture.adapter)
  fixture.adapter.stream = async function * (options) {
    if (fixture.adapter.requests.length === 1) {
      const toolMsg = options.messages.find((msg) => msg.role === 'tool')
      const text = toolMsg.content[0].text
      assert.match(text, /\[compacted terminal-clean-v1:/)
      const match = /output_recall id=([0-9a-f]{16}) selector="full"/.exec(text)
      assert.ok(match, `expected a full-recovery hint, got: ${text}`)
      capturedId = match[1]
      fixture.adapter.script.push(toolCallResponse('large-recall-0', 'output_recall', {
        id: capturedId,
        selector: 'full',
      }))
    } else if (fixture.adapter.requests.length > 1) {
      const toolMsgs = options.messages.filter((msg) => msg.role === 'tool')
      const last = toolMsgs.at(-1)?.content?.[0]?.text ?? ''
      const continuation = /\n\[next: (page:\d+:full)\]$/.exec(last)
      if (continuation) {
        fixture.adapter.script.push(toolCallResponse(`large-recall-${fixture.adapter.requests.length}`, 'output_recall', {
          id: capturedId,
          selector: continuation[1],
        }))
      } else {
        fixture.adapter.script.push(textResponse('done'))
      }
    }
    yield * originalStream(options)
  }

  await runTurn(fixture.agent, 'run a large repeated progress log')
  const results = fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  assert.ok(results.length > 2)
  assert.ok(Buffer.byteLength(results[0]) < 200)
  assert.match(results[0], /selector="full"/)
  const pages = results.slice(1)
  assert.ok(pages.length > 1)
  let restored = ''
  for (const page of pages) {
    assert.ok(Buffer.byteLength(page) <= 16384, 'each recall response stays within 16 KiB')
    const continuation = /\n\[next: (page:\d+:full)\]$/.exec(page)
    restored += continuation ? page.slice(0, continuation.index) : page
  }
  assert.equal(Buffer.from(restored, 'utf8').equals(Buffer.from(raw, 'utf8')), true)
  assert.equal(restored, raw)
  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 1)
  assert.equal(stats.sidecar.count, 1)
  assert.equal(stats.byFilter['terminal-clean-v1']?.replaced, 1)
})

test('active mode applies lossless json-toon-v1 to mcp__* text JSON (preserving image blocks) and non-source shell JSON while never touching read or file readers', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-compactor-toon-'))
  const sidecarDir = join(dir, 'sidecar')
  const auditFile = join(dir, 'audit.jsonl')
  const [{ default: SessionStore }, { default: PersistedSessionDataService }, NativeRoot] = await Promise.all([
    import('@deepseek-ai/dsh-session-store'),
    import('@deepseek-ai/dsh-session-data-persisted'),
    import('@deepseek-ai/dsh-tool-registry-native'),
  ])
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeRoot)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})

  const uniformJson = JSON.stringify({
    total: 10,
    rows: Array.from({ length: 10 }, (_, i) => ({
      id: i + 1,
      name: `service_${i}`,
      status: i % 2 === 0 ? 'healthy' : 'degraded',
      region: 'us-east-1',
    })),
  })
  const fakeImageRef = { id: 'img-1', mediaType: 'image/png', sizeBytes: 128 }

  registerFakePwsh(ctx, () => ({
    kind: 'foreground',
    exitCode: 0,
    signal: null,
    timedOut: false,
    aborted: false,
    timeoutMs: 30_000,
    stdout: { text: `${uniformJson}\n`, truncated: false },
    stderr: { text: '', truncated: false },
  }))

  ctx.tools.register(defineTool({
    name: 'mcp__db__query',
    description: 'Fake MCP text JSON tool',
    parameters: { sql: { type: 'string', required: true } },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute() {
      return { text: uniformJson }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'mcp__ui__snapshot',
    description: 'Fake MCP mixed text + image tool',
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: () => [{ type: 'text', text: uniformJson }],
    },
    projectContent: () => [
      { type: 'text', text: uniformJson },
      { type: 'image', attachment: fakeImageRef },
    ],
    async execute() {
      return { content: [] }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'mcp__plain__status',
    description: 'Fake MCP non-JSON tool',
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute() {
      return 'plain status message, not json'
    },
  }))

  ctx.tools.register(defineTool({
    name: 'read',
    description: 'Fake read tool returning JSON source',
    parameters: { path: { type: 'string', required: true } },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute() {
      return uniformJson
    },
  }))

  await ctx.plugin(OutputCompactorGateway, {
    compactor: { mode: 'active', filters: ['gh-cli-v1', 'json-toon-v1'] },
    __compactorRuntime: {
      sidecar: { directory: sidecarDir },
      audit: { filePath: auditFile },
    },
  })

  const adapter = new ScriptedAdapter([
    toolCallResponse('call-mcp-json', 'mcp__db__query', { sql: 'select * from services' }),
    toolCallResponse('call-mcp-mixed', 'mcp__ui__snapshot', {}),
    toolCallResponse('call-mcp-plain', 'mcp__plain__status', {}),
    toolCallResponse('call-shell-json', 'pwsh', { command: 'gh pr list --json number,title' }),
    toolCallResponse('call-file-json', 'pwsh', { command: 'Get-Content data.json' }),
    toolCallResponse('call-read-json', 'read', { path: 'data.json' }),
    textResponse('done'),
    toolCallResponse('call-mcp-mixed-shadow', 'mcp__ui__snapshot', {}),
    textResponse('observed'),
  ])
  ctx.llm.registerAdapter(['mock'], adapter)
  const handle = await ctx.agents.create({
    sessionId: 'compactor-toon-session',
    agentOptions: { provider: 'mock', model: 'model' },
    meta: { cwd: dir },
  })
  t.after(async () => {
    try { await handle.dispose() } catch {}
    try { await ctx.fiber.dispose() } catch {}
    await rm(dir, { recursive: true, force: true })
  })

  await runTurn(handle.agent, 'run mcp and shell json toon tests')
  const results = handle.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message)
  assert.equal(results.length, 6)

  // 1. Pure text MCP JSON -> lossless TOON with zero recall hint
  assert.match(results[0].content[0].text, /rows\[10\]\{id,name,region,status\}:/)
  assert.equal(results[0].content[0].text.includes('output_recall'), false)

  // 2. Mixed MCP text + image -> text compacted to TOON, image block preserved verbatim
  assert.equal(results[1].content.length, 2)
  assert.match(results[1].content[0].text, /rows\[10\]\{id,name,region,status\}:/)
  assert.deepEqual(results[1].content[1], { type: 'image', attachment: fakeImageRef })

  // 3. Plain non-JSON MCP -> untouched
  assert.equal(results[2].content[0].text, 'plain status message, not json')

  // 4. Shell JSON (--json bypasses gh-cli-v1 -> routes to json-toon-v1) -> lossless TOON
  assert.match(results[3].content[0].text, /rows\[10\]\{id,name,region,status\}:/)

  // 5. File reader command -> strictly untouched
  assert.equal(results[4].content[0].text, `${uniformJson}\n`)

  // 6. Native read tool -> strictly untouched
  assert.equal(results[5].content[0].text, uniformJson)

  const stats = await ctx.get('outputCompactor').stats()
  assert.equal(stats.replaced, 3)
  assert.equal(stats.byFilter['json-toon-v1']?.replaced, 3)
  assert.equal(stats.sidecar.count, 0, 'lossless TOON must not write unnecessary sidecar files')

  const gateway = ctx.get('outputCompactor')
  await gateway.updateSettings({ settings: { mode: 'shadow' } })
  await runTurn(handle.agent, 'observe the same mixed MCP output')
  const observed = handle.agent.session.snapshotEvents().findLast(event => event.type === 'tool/result')
  assert.equal(observed.data.message.content[0].text, uniformJson)
  const shadow = await gateway.stats()
  assert.equal(shadow.shadowByAdmission.admitted.shadowSavedBytes,
    Buffer.byteLength(uniformJson) - Buffer.byteLength(results[1].content[0].text))
})

test('shared profile runtime mode stays distinct from saved intent and can be stopped explicitly', { skip: SKIP_03 }, async (t) => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-compactor-mode-drift-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const patchFile = join(profileDir, 'cordis.patch.yml')
  await writeFile(patchFile, `- id: mcp-manager-ui
  config:
    compactor:
      mode: active
      filters:
        - pytest-v1
`)
  const initial = readCompactorConfigFromPatch(await readFile(patchFile, 'utf8'))
  const first = await makeRealCompactorHost(t, {
    compactorConfig: initial,
    profileDir,
  })
  const rawStdout = samplePytestStdout()
  const second = await makeRealCompactorHost(t, {
    compactorConfig: initial,
    profileDir,
    nativeToolAllow: ['pwsh', 'output_recall'],
    script: [
      toolCallResponse('drift-before-stop', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('drift before stop done'),
      toolCallResponse('drift-after-stop', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('drift after stop done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 1,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: rawStdout, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })
  const outputs = () => second.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)

  await first.gateway.updateSettings({ settings: { mode: 'off' } })
  await runTurn(second.agent, 'run pytest while this instance still executes Active')
  assert.match(outputs()[0], /\[compacted pytest-v1:/)
  assert.match(outputs()[0], /output_recall id=[0-9a-f]{16}/)
  const beforeStop = await second.gateway.stats()
  assert.equal(beforeStop.sidecar.count, 1)

  const [runtimeStatus, savedSettings] = await Promise.all([
    second.gateway.status(),
    second.gateway.settings(),
  ])
  assert.equal(runtimeStatus.mode, 'active', 'status.mode must identify what the executor is actually running')
  assert.equal(runtimeStatus.liveSettings.mode, 'active')
  assert.equal(runtimeStatus.effectiveSettings.mode, 'off')
  assert.equal(runtimeStatus.runtimeMismatch, true)
  assert.equal(savedSettings.settings.mode, 'off')
  assert.equal(savedSettings.liveSettings.mode, 'active')
  assert.equal(savedSettings.runtimeMismatch, true)
  assert.equal(runtimeStatus.recallToolRegistered, true)

  await second.gateway.updateSettings({
    settings: { mode: 'off' },
  })
  await runTurn(second.agent, 'run pytest after explicitly stopping the drifted instance')
  assert.equal(outputs()[1], `${rawStdout}[exit code: 1]`)
  const afterStop = await second.gateway.stats()
  assert.equal(afterStop.sidecar.count, 1, 'stopping must prevent another cache entry and leave existing entries untouched')
  const stopped = await second.gateway.status()
  assert.equal(stopped.mode, 'off')
  assert.equal(stopped.liveSettings.mode, 'off')
  assert.equal(stopped.runtimeMismatch, false)
  assert.equal(stopped.recallToolRegistered, false)
})

test('shared profile exposes an explicit read-only sync that applies saved intent without rewriting the patch', { skip: SKIP_03 }, async (t) => {
  const profileDir = await mkdtemp(join(tmpdir(), 'dsh-compactor-mode-sync-'))
  t.after(() => rm(profileDir, { recursive: true, force: true }))
  const patchFile = join(profileDir, 'cordis.patch.yml')
  await writeFile(patchFile, `- id: mcp-manager-ui
  config:
    compactor:
      mode: active
      filters:
        - pytest-v1
`)
  const initial = readCompactorConfigFromPatch(await readFile(patchFile, 'utf8'))
  const first = await makeRealCompactorHost(t, {
    compactorConfig: initial,
    profileDir,
  })
  const rawStdout = samplePytestStdout()
  const second = await makeRealCompactorHost(t, {
    compactorConfig: initial,
    profileDir,
    script: [
      toolCallResponse('sync-before', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('sync before done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 1,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: rawStdout, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })

  await first.gateway.updateSettings({ settings: { mode: 'off' } })
  const patchBeforeSync = await readFile(patchFile, 'utf8')
  const synced = await second.gateway.syncLive()
  assert.equal(synced.persisted, false)
  assert.equal(synced.live, 'applied')
  assert.equal(synced.liveSettings.mode, 'off')
  assert.equal(synced.recallToolRegistered, false)
  assert.equal(await readFile(patchFile, 'utf8'), patchBeforeSync, 'syncing runtime state must not rewrite the profile patch')
  const afterSync = await second.gateway.status()
  assert.equal(afterSync.mode, 'off')
  assert.equal(afterSync.runtimeMismatch, false)

  await runTurn(second.agent, 'run pytest after syncing the saved Off state')
  const delivered = second.agent.session.snapshotEvents()
    .find((event) => event.type === 'tool/result').data.message.content[0].text
  assert.equal(delivered, `${rawStdout}[exit code: 1]`)
  const stats = await second.gateway.stats()
  assert.equal(stats.sidecar.count, 0)
  assert.equal(stats.coverage.currentRecords, 0)
  assert.equal(stats.totalCalls, null)
  assert.equal(stats.replaced, null)
})

test('evaluation stats, stop and restart are scoped to a uniquely confirmed live session and release clears its summary', { skip: SKIP_03 }, async (t) => {
  const rawStdout = samplePytestStdout()
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'shadow', filters: [] },
    script: [
      toolCallResponse('eval-owner-1', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('owner evaluation one'),
      toolCallResponse('eval-owner-2', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('owner evaluation two'),
    ],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 1,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: rawStdout, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })
  const sessionA = fixture.agent.session.id
  await fixture.gateway.startEvaluation({
    candidateFilters: ['pytest-v1'],
    ttlMinutes: 1,
  })
  await runTurn(fixture.agent, 'evaluate the owned session')
  assert.equal((await fixture.gateway.stats()).evaluation.evaluatedCalls, 1)

  const otherHandle = await fixture.ctx.agents.create({
    sessionId: 'compactor-other-evaluation-session',
    agentOptions: { provider: 'mock', model: 'model' },
    meta: { cwd: fixture.dir },
  })
  t.after(async () => { try { await otherHandle.dispose() } catch {} })

  const ambiguous = await fixture.gateway.stats()
  assert.ok(ambiguous.coverage, 'ordinary production statistics must remain available')
  assert.equal(ambiguous.evaluation, null)
  assert.deepEqual(ambiguous.evaluationAvailability, { available: false, reason: 'ambiguous-session' })
  await assert.rejects(fixture.gateway.stopEvaluation(), /无法确认评估目标会话/)
  await assert.rejects(fixture.gateway.startEvaluation({
    candidateFilters: ['pytest-v1'],
    ttlMinutes: 1,
  }), /无法确认评估目标会话/)
  await assert.rejects(fixture.gateway.startEvaluation({
    sessionId: otherHandle.agent.session.id,
    candidateFilters: ['pytest-v1'],
    ttlMinutes: 1,
  }), /未知字段.*sessionId/)
  await assert.rejects(fixture.gateway.startEvaluation({
    sessionId: sessionA,
    candidateFilters: ['pytest-v1'],
    ttlMinutes: 1,
  }), /未知字段.*sessionId/)
  await assert.rejects(fixture.gateway.stopEvaluation({ sessionId: sessionA }), /无法确认评估目标会话/)

  const forgedTarget = await fixture.gateway.stats({ sessionId: sessionA })
  assert.equal(forgedTarget.evaluation, null)
  assert.deepEqual(forgedTarget.evaluationAvailability, { available: false, reason: 'ambiguous-session' })
  const forgedOther = await fixture.gateway.status({ sessionId: otherHandle.agent.session.id })
  assert.equal(forgedOther.evaluation, null)
  assert.deepEqual(forgedOther.evaluationAvailability, { available: false, reason: 'ambiguous-session' })

  await otherHandle.dispose()
  const unique = await fixture.gateway.stats()
  assert.equal(unique.evaluationAvailability.available, true)
  assert.equal(unique.evaluation.state, 'active')
  assert.equal(unique.evaluation.evaluatedCalls, 1)
  const stopped = await fixture.gateway.stopEvaluation()
  assert.equal(stopped.evaluation.state, 'stopped')
  assert.equal(stopped.evaluation.evaluatedCalls, 0)
  assert.deepEqual(stopped.evaluation.candidateFilters, [])

  await fixture.gateway.startEvaluation({
    candidateFilters: ['pytest-v1'],
    ttlMinutes: 1,
  })
  await runTurn(fixture.agent, 'evaluate again before the session is released')
  assert.equal((await fixture.gateway.stats()).evaluation.evaluatedCalls, 1)
  await fixture.handle.dispose()

  const replacementHandle = await fixture.ctx.agents.create({
    sessionId: 'compactor-replacement-evaluation-session',
    agentOptions: { provider: 'mock', model: 'model' },
    meta: { cwd: fixture.dir },
  })
  t.after(async () => { try { await replacementHandle.dispose() } catch {} })
  const afterRelease = await fixture.gateway.stats()
  assert.equal(afterRelease.evaluationAvailability.available, true)
  assert.equal(afterRelease.evaluation.state, 'stopped')
  assert.equal(afterRelease.evaluation.evaluatedCalls, 0)
  assert.deepEqual(afterRelease.evaluation.candidateFilters, [])
  const restarted = await fixture.gateway.startEvaluation({
    candidateFilters: ['pytest-v1'],
    ttlMinutes: 1,
  })
  assert.equal(restarted.evaluation.state, 'armed')
})

test('stats resolves evaluation ownership after pending cache reads instead of returning stale summaries', { skip: SKIP_03 }, async (t) => {
  const rawStdout = samplePytestStdout()
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'shadow', filters: [] },
    script: [
      toolCallResponse('stale-stats-call', 'pwsh', { command: 'python -m pytest -q' }),
      textResponse('stale stats done'),
    ],
    pwshHandler: () => ({
      kind: 'foreground',
      exitCode: 1,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 30_000,
      stdout: { text: rawStdout, truncated: false },
      stderr: { text: '', truncated: false },
    }),
  })
  await fixture.gateway.startEvaluation({ candidateFilters: ['pytest-v1'], ttlMinutes: 1 })
  await runTurn(fixture.agent, 'evaluate one call before racing stats')
  assert.equal((await fixture.gateway.stats()).evaluation.evaluatedCalls, 1)

  const originalUsage = fixture.gateway._sidecar.usage.bind(fixture.gateway._sidecar)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  fixture.gateway._sidecar.usage = async () => {
    entered.resolve()
    await release.promise
    return originalUsage()
  }
  t.after(() => {
    fixture.gateway._sidecar.usage = originalUsage
    release.resolve()
  })

  const pending = fixture.gateway.stats()
  await entered.promise
  const otherHandle = await fixture.ctx.agents.create({
    sessionId: 'compactor-stale-summary-session',
    agentOptions: { provider: 'mock', model: 'model' },
    meta: { cwd: fixture.dir },
  })
  t.after(async () => {
    try { await otherHandle.dispose() } catch {}
  })
  release.resolve()
  const resolved = await pending
  assert.equal(resolved.evaluation, null, 'an ownership change during the read must hide the old summary')
  assert.deepEqual(resolved.evaluationAvailability, {
    available: false,
    reason: 'ambiguous-session',
  })
})

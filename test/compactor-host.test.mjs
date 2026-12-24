import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { legSkipReason } from '../test-support/host-leg.mjs'
import ToolboxPlugin, { OutputCompactorGateway } from '../lib/index.js'
import { renderForegroundText } from '../lib/compactor/post-execute.js'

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

async function makeRealCompactorHost(t, { compactorConfig = {}, script = [], pwshHandler }) {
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
  await ctx.plugin(NativeRoot)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
  registerFakePwsh(ctx, pwshHandler)
  await ctx.plugin(OutputCompactorGateway, {
    compactor: compactorConfig,
    __compactorRuntime: {
      sidecar: { directory: sidecarDir },
      audit: { filePath: auditFile },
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
  return { dir, sidecarDir, auditFile, ctx, adapter, agent: handle.agent, gateway: ctx.get('outputCompactor') }
}

async function runTurn(agent, text) {
  const ends = () => agent.session.snapshotEvents().filter((event) => event.type === 'turn/end').length
  const before = ends()
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  const deadline = Date.now() + 20_000
  while (ends() === before) {
    if (Date.now() > deadline) throw new Error('turn did not finish within 20s')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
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
})

test('active mode compacts pytest failures, preserves exit code, and serves targeted recall without full dump', { skip: SKIP_03 }, async (t) => {
  const rawStdout = samplePytestStdout()
  let capturedId
  const script = [
    toolCallResponse('call-pytest', 'pwsh', { command: 'python -m pytest -q' }),
  ]
  const fixture = await makeRealCompactorHost(t, {
    compactorConfig: { mode: 'active', filters: ['pytest-v1'] },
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
  assert.ok(firstTools.includes('output_recall'), 'active mode registers output_recall')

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
        truncated: !args.command.includes('|') && !args.command.includes('--remote-host'),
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
  assert.equal(results.length, 4)
  assert.equal(results[0].content[0].text.includes('output_recall'), false, 'truncated output must bypass')
  assert.equal(results[1].content[0].text.includes('output_recall'), false, 'piped command must bypass')
  assert.equal(results[2].content[0].text.includes('output_recall'), false, 'remote exec-host output must bypass')
  assert.equal(results[3].isError, true, 'pre-execute denial remains error')
  assert.match(results[3].content[0].text, /policy denied/)
  assert.equal((await fixture.gateway.stats()).replaced, 0)
  assert.equal((await fixture.gateway.stats()).byReason['remote-exec-host'], 1)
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
    toolCallResponse('call-git-log', 'pwsh', { command: 'git log --stat -n 6' }),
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
        textResponse('done'),
      )
    }
    yield * originalStream(options)
  }

  await runTurn(fixture.agent, 'run pnpm test and inspect git log')
  const results = fixture.agent.session.snapshotEvents()
    .filter((event) => event.type === 'tool/result')
    .map((event) => event.data.message.content[0].text)
  assert.equal(results.length, 3)
  assert.match(results[0], /vitest: 50 passed \(10 files\) in 0\.80s/)
  assert.match(results[1], /git-log: 6 commits/)
  assert.match(results[2], /feat: commit 3/)
  assert.equal(results[2].includes('feat: commit 0'), false)

  const stats = await fixture.gateway.stats()
  assert.equal(stats.replaced, 2)
  assert.equal(stats.recalled, 1)
  assert.equal(stats.byFilter['vitest-v1']?.replaced, 1)
  assert.equal(stats.byFilter['git-log-v1']?.replaced, 1)
})

test('active mode applies terminal-clean-v1 lossless zero-hint cleanup on chained commands and job_output while bypassing file readers', { skip: SKIP_03 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-compactor-generic-'))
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
        : '\x1b[32mStep 1\x1b[0m   \r\n\r\n\r\n\x1b[33mStep 2\x1b[0m\r\n',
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
    toolCallResponse('call-chain-ansi', 'pwsh', { command: 'echo hi && custom-cli --color' }),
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
  // Lossless ANSI/blank cleanup replaces without recall hint or sidecar write
  assert.equal(results[0], 'Step 1\n\nStep 2\n')
  assert.equal(results[0].includes('output_recall'), false)
  // File reader is strictly untouched
  assert.equal(results[1], '\x1b[32mraw file content\x1b[0m\n\n\nline2\n')
  // job_output cleans progress/repeats and preserves trailing job status line
  assert.match(results[2], /Progress 100%/)
  assert.match(results[2], /waiting for worker pool readiness\.\.\. \[×16\]/)
  assert.match(results[2], /\[job job-1: completed\]$/)
  assert.equal((await ctx.get('outputCompactor').stats()).replaced, 2)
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
})

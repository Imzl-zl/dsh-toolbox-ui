// S1 硬回归（0.2.2 腿）：完整网关 + 真 AgentLoop 下，按需部署的 MCP 首轮即可发现/调用。
//
// 这一条补的是此前从未覆盖过的组合：0.2.2 宿主（`dsh-tools` DEFINITIONS 形状）上
//   · 真 cordis Context + 真 Loader + 官方 mountRootInclude + 真 SystemPrompt/ToolRuntime
//   · 真 `dsh-tool-executor-native` / `dsh-tool-executor-ptc` + 真 AgentLoop
//   · 真 `McpManagerGateway`（lib/index.js 完整构造：installAgentRuntime + ToolSearch）
//   · 真 .dsh/mcp.json 按需项目 MCP，以及 profile patch 里的按需全局 MCP
//   · 真 mcp-client + 真 stdio MCP 子进程夹具
// 只有 LLM 适配器按宿主测试约定脚本化。
//
// 两种模式各两条：
//   · native：首轮 request/tools 不得声明未发现的按需工具；首轮 tool_search(select:...) 命中，
//     下一步声明出现（宿主写 tool-addition）且能真实调用返回 fixture nonce；
//   · ptc：首轮 request/tools 只有 run_code，tools:sdk 手册不得泄漏未发现的按需绑定，
//     目录段必须列出来源；同一 run_code 程序内 tool_search 后直接调用绑定返回 nonce。
//
// 按需项目 MCP 与按需全局 MCP 分开成用例：项目族考的是 0.2.2 上「注册不得被隐藏钩子扣留」，
// 全局族考的是候选集必须取本会话真实可见集（否则全局按需工具既藏不掉也搜不到）。
//
// 0.2.2 专有包（executor/ptc runtime）只在用例体内动态 import：
// 模块级静态 import 会让 0.3 腿在加载期 ERR_MODULE_NOT_FOUND，连"带理由 skip"都做不到。
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import LlmRuntime, { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountRootInclude, readProfilePatches } from '@deepseek-ai/dsh-app-boot'
import { pluginModuleUrl } from '../test-support/plugin-under-test.mjs'

const { McpManagerGateway } = await import(pluginModuleUrl('lib/index.js'))
import { legSkipReason } from '../test-support/host-leg.mjs'

const checkout = fileURLToPath(new URL('..', import.meta.url))
const TEST_TIMEOUT_MS = 60_000
const WAIT_MS = 15_000
const MCP_NAME = '@deepseek-ai/dsh-mcp-client'
const PROJECT_SERVER = 'projfixture'
const GLOBAL_SERVER = 'globfixture'
const SKIP_REASON = '整条链路只属于 0.2.2：真 dsh-tools definitions/resolve/schemas + 真 dsh-tool-executor-native/ptc + 真 SystemPrompt.assemble 声明承载；0.3 的注册集合/registry 语义由 test/tool-search-03-host.test.mjs 覆盖'

// 最小 stdio MCP 夹具：握手 + tools/list（一个 echo）+ tools/call 回 `marker:参数`。
// marker 由启动参数给定，用来区分全局与项目两条连接、并证明调用真的打到了子进程。
const FIXTURE_SERVER = `
const marker = process.argv[2] ?? 'fixture'
process.stdin.setEncoding('utf8')
let buffer = ''
const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n')
process.stdin.on('end', () => process.exit(0))
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, index)
    buffer = buffer.slice(index + 1)
    if (!line.trim()) continue
    const message = JSON.parse(line)
    if (message.method === 'initialize') {
      send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'search-02-fixture', version: '1.0.0' } } })
    } else if (message.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: message.id, result: { tools: [{
        name: 'echo',
        description: 'Echo text from the fixture server.',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
      }] } })
    } else if (message.method === 'tools/call') {
      send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: marker + ':' + String(message.params.arguments?.text ?? '') }] } })
    } else if (message.id !== undefined) {
      send({ jsonrpc: '2.0', id: message.id, result: {} })
    }
  }
})
`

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

class MockAdapter extends LlmAdapter {
  requests = []
  constructor(script) {
    super()
    this.script = script
  }
  async resolveModel(provider, model) {
    return { provider, id: model, name: model }
  }
  async * stream(options) {
    this.requests.push(options)
    const entry = this.script.shift()
    if (entry === undefined) throw new Error('MockAdapter: script exhausted')
    for (const chunk of entry) yield chunk
  }
}

function yamlQuote(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

/** profile patch：一条按需全局 MCP 条目（生产里就是 profile patch 里的 mcp 行）。 */
function globalMcpPatch(server, marker) {
  return [
    '- insert:',
    '  - id: mcp-globfixture',
    `    name: ${yamlQuote(MCP_NAME)}`,
    '    config:',
    '      transport: stdio',
    `      serverName: ${GLOBAL_SERVER}`,
    `      command: ${yamlQuote(process.execPath)}`,
    `      args: [ ${yamlQuote(server)}, ${yamlQuote(marker)} ]`,
    '      defer: true',
    '',
  ].join('\n')
}

async function waitFor(predicate, timeoutMs = WAIT_MS) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await predicate()
    if (value) return value
    if (Date.now() > deadline) return undefined
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/**
 * 0.2.2 的 `dsh-tool-executor-ptc` 需要宿主提供 `ptcRuntime` 服务（真实部署是独立的
 * runtime 包，这个矩阵里没有安装）。这里给一个只执行脚本化函数体的最小实现：
 * 它不认识工具、会话或我们的插件，只把 executor 交来的**真实 bindings** 暴露成 `tools`
 * 并在同一进程执行程序；绑定调用仍走宿主真实的 PTC 嵌套派发管线。
 */
function makeScriptedRuntime(PtcRuntime, workspaceDir) {
  return class ScriptedPtcRuntime extends PtcRuntime {
    get language() {
      return 'typescript'
    }
    get programFormat() {
      return 'function-body'
    }
    resolve(request) {
      return {
        ...request,
        cwd: request.cwd ?? workspaceDir,
        timeoutMs: request.timeoutMs === undefined ? 60_000 : request.timeoutMs,
      }
    }
    async run(spec) {
      const logs = []
      const namespace = spec.bindings.find((binding) => binding.global === 'tools')
      if (namespace === undefined) {
        return { logs, error: { kind: 'protocol', message: 'missing tools binding namespace' } }
      }
      const ToolCallError = class ToolCallError extends Error {
        constructor(message, toolName) {
          super(message)
          this.name = 'ToolCallError'
          this.toolName = toolName
        }
      }
      const bound = Object.create(null)
      for (const [name, call] of Object.entries(namespace.functions)) {
        bound[name] = async (args) => {
          try {
            return await call(args)
          } catch (error) {
            throw new ToolCallError(error?.message ?? String(error), name)
          }
        }
      }
      try {
        // 测试脚本里的程序是纯 JS 兼容的函数体；TS 类型标注不是本用例要验的东西。
        const program = new Function('tools', 'ToolCallError', `return (async () => {\n${spec.program}\n})()`)
        const value = await program(bound, ToolCallError)
        return { logs, ...(value === undefined ? {} : { value }) }
      } catch (error) {
        return { logs, error: { kind: 'exception', message: error?.message ?? String(error) } }
      }
    }
  }
}

/**
 * 起一个完整数据库形态的 0.2.2 宿主：真 Loader + 根 Include + 真提示词/工具/循环服务，
 * 最后挂上真 `McpManagerGateway`。profile patch 由用例给出（空数组或一条全局 MCP）。
 */
async function composeHost({ root, workspaceDir, profileDir, presentation, patchBody }) {
  // `dsh-session` 两代都有同名包但导出面不同（0.2.2 默认导出 SessionStore，0.3 没有默认导出）；
  // 放在用例体内动态加载，0.3 腿才能只加载文件并带理由 skip，而不是加载期失败。
  const { default: SessionStore } = await import('@deepseek-ai/dsh-session')
  const executor = await import(
    presentation === 'ptc' ? '@deepseek-ai/dsh-tool-executor-ptc' : '@deepseek-ai/dsh-tool-executor-native'
  )
  const PtcRuntime = presentation === 'ptc'
    ? (await import('@deepseek-ai/dsh-ptc-runtime')).PtcRuntime
    : undefined
  const baseConfig = join(profileDir, 'cordis.yml')
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const home = join(root, 'home')
  await mkdir(profileDir, { recursive: true })
  await mkdir(home, { recursive: true })
  await writeFile(baseConfig, '[]\n')
  await writeFile(patchPath, patchBody)
  await writeFile(join(profileDir, 'package.json'), JSON.stringify({ name: 'dsh-profile-test', version: '0.0.0' }, null, 2))

  const ctx = new Context()
  // 宿主自己的模块解析基准：项目连接的 dsh-scope/dsh-tools 身份核对要靠它。
  ctx.baseUrl = pathToFileURL(join(checkout, 'package.json')).href
  await ctx.plugin(Loader)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
  await ctx.plugin(ToolRuntime)
  if (presentation === 'ptc') {
    // 真实宿主由工作目录服务提供 `run_code` 的起始目录；矩阵里没有安装该服务，按
    // dsh-agent-loop-testkit 的同一最小契约提供（只读 session.header.cwd）。
    ctx.provide('workingDirectory', {
      defaultDirectory: workspaceDir,
      get: (session) => session?.header?.cwd ?? workspaceDir,
      ensure: async (agent) => agent?.session?.header?.cwd ?? workspaceDir,
    })
    await ctx.plugin(makeScriptedRuntime(PtcRuntime, workspaceDir))
  }
  await ctx.plugin(executor, {})
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })

  const profileContext = {
    name: 'test',
    dir: profileDir,
    patchPath,
    installAnchor: profileDir,
    cwd: profileDir,
    home,
    startedBundles: [],
    overlays: [],
    overlayPaths: [],
    telemetryDisabledEnv: undefined,
  }
  ctx.provide('profileContext', profileContext)
  await mountRootInclude(ctx, baseConfig, readProfilePatches('dsh', profileContext))
  await ctx.plugin(McpManagerGateway, {})
  return { ctx, patchPath, profileContext }
}

function createAdapter(script) {
  return new MockAdapter(script)
}

async function makeAgent(ctx, adapter, id, workspaceDir) {
  ctx.llm.registerAdapter(['mock'], adapter)
  return ctx.agentLoop.create(id, { provider: 'mock', model: 'mock' }, { cwd: workspaceDir })
}

/** 送一条用户消息并等到整轮结束；与 0.3 腿同一套「等 turn/end」写法（whenIdle 不认领消息）。 */
async function send(agent, text) {
  const ends = () => agent.session.snapshotEvents().filter((event) => event.type === 'turn/end').length
  const before = ends()
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  const deadline = Date.now() + 20_000
  while (ends() === before) {
    if (Date.now() > deadline) throw new Error('turn did not finish within 20s')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  const end = agent.session.snapshotEvents().filter((event) => event.type === 'turn/end').at(-1)
  assert.equal(end.data.reason.kind, 'completed', `turn 必须以 completed 结束：${JSON.stringify(end.data.reason)}`)
}

const eventsOf = (agent) => agent.session.snapshotEvents()
const resultOf = (agent, callId) => eventsOf(agent)
  .filter((event) => event.type === 'tool/result' && event.data.message?.toolCallId === callId)
  .map((event) => event.data)
  .at(-1)

function blocksText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter((block) => block?.type === 'text').map((block) => block.text).join('\n')
}

const systemTextOf = (request) => request.messages
  .filter((message) => message.role === 'system')
  .map((message) => blocksText(message.content))
  .join('\n')

/** 只取宿主渲染的 `tools:sdk` 手册段（从段标题到下一条插件追加段之前）；
 *  目录/能力线索里出现待发现工具的完整名字是预期行为，不是手册泄漏。 */
function sdkSectionOf(systemText) {
  const start = systemText.indexOf('## Writing code for run_code')
  if (start < 0) return ''
  const ends = ['## Deferred purpose hints', '## Deferred tool catalog']
    .map((marker) => systemText.indexOf(marker, start))
    .filter((index) => index > start)
  return systemText.slice(start, ends.length > 0 ? Math.min(...ends) : systemText.length)
}

const toolNamesOf = (request) => (request.tools ?? []).map((tool) => tool.name)

async function fixtureRoot(t, { projectDeferred = false, globalDeferred = false, marker = 'nonce' } = {}) {
  const root = await mkdtemp(join(checkout, '.tmp-search-02-'))
  const workspaceDir = join(root, 'workspace')
  const profileDir = join(root, 'profile')
  const server = join(root, 'fixture-server.mjs')
  await mkdir(join(workspaceDir, '.dsh'), { recursive: true })
  await writeFile(server, FIXTURE_SERVER)
  if (projectDeferred) {
    await writeFile(join(workspaceDir, '.dsh', 'mcp.json'), JSON.stringify({
      mcpServers: {
        [PROJECT_SERVER]: {
          command: process.execPath,
          args: [server, marker],
          defer: true,
        },
      },
    }, null, 2))
  }
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return { root, workspaceDir, profileDir, server, marker }
}

const PROJECT_TOOL = `mcp__${PROJECT_SERVER}__echo`
const GLOBAL_TOOL = `mcp__${GLOBAL_SERVER}__echo`

test('0.2.2 native：按需项目 MCP 首轮声明隐藏，tool_search(select:) 命中后下一步可真实调用', { skip: legSkipReason('0.2', SKIP_REASON), timeout: TEST_TIMEOUT_MS }, async (t) => {
  const fixture = await fixtureRoot(t, { projectDeferred: true, marker: 'projnonce' })
  const { ctx } = await composeHost({
    root: fixture.root,
    workspaceDir: fixture.workspaceDir,
    profileDir: fixture.profileDir,
    presentation: 'native',
    patchBody: '[]\n',
  })
  try {
    const adapter = createAdapter([
      toolCallResponse('search', 'tool_search', { query: `select:${PROJECT_TOOL}` }),
      toolCallResponse('call', PROJECT_TOOL, { text: 'native-project' }),
      textResponse('done'),
    ])
    const agent = await makeAgent(ctx, adapter, 's1-02-native-project', fixture.workspaceDir)
    await send(agent, 'load and call the deferred project tool')

    assert.deepEqual(toolNamesOf(adapter.requests[0]), ['tool_search'],
      `native 首轮 request/tools 不得声明未发现的按需项目工具：${JSON.stringify(toolNamesOf(adapter.requests[0]))}`)

    const search = resultOf(agent, 'search')
    assert.notEqual(search?.message?.isError, true,
      `首轮 tool_search(select:...) 必须命中按需项目 MCP：${JSON.stringify(search?.message?.content)}`)
    const body = JSON.parse(blocksText(search.message.content))
    assert.deepEqual(body.matches.map((match) => match.name), [PROJECT_TOOL], '命中项必须是按需项目 MCP 工具')
    assert.ok(body.discoveredTools.includes(PROJECT_TOOL), '搜索必须提交发现集')
    assert.ok(blocksText(search.message.content).includes('"parameters"'), '命中必须带回完整参数 schema')

    const nextTools = toolNamesOf(adapter.requests[1])
    assert.ok(nextTools.includes(PROJECT_TOOL), `发现后下一步声明必须出现该工具：${JSON.stringify(nextTools)}`)
    assert.ok(nextTools.includes('tool_search'), '搜索入口必须继续声明')
    const addition = eventsOf(agent).filter((event) => event.type === 'developer/message')
      .flatMap((event) => event.data.message.content)
      .find((block) => block.type === 'tool-addition' && block.toolName === PROJECT_TOOL)
    assert.ok(addition, '宿主必须写 tool-addition 记录这次新增声明')

    const call = resultOf(agent, 'call')
    assert.notEqual(call?.message?.isError, true, `发现后必须能真实调用：${JSON.stringify(call?.message?.content)}`)
    assert.ok(blocksText(call.message.content).includes('projnonce:native-project'), '调用必须打到 stdio fixture 并返回 nonce')
  } finally {
    await ctx.fiber.dispose()
  }
})

test('0.2.2 native：按需全局 MCP 首轮不泄漏声明，首轮即可搜索并真实调用', { skip: legSkipReason('0.2', SKIP_REASON), timeout: TEST_TIMEOUT_MS }, async (t) => {
  const fixture = await fixtureRoot(t, { marker: 'globnonce' })
  const { ctx } = await composeHost({
    root: fixture.root,
    workspaceDir: fixture.workspaceDir,
    profileDir: fixture.profileDir,
    presentation: 'native',
    patchBody: globalMcpPatch(fixture.server, fixture.marker),
  })
  try {
    assert.ok(await waitFor(() => ctx.get('tools').definitions().some((definition) => definition.name === GLOBAL_TOOL)),
      '前置：profile patch 里的全局 MCP 必须真的连上并注册工具')
    const adapter = createAdapter([
      toolCallResponse('search', 'tool_search', { query: `select:${GLOBAL_TOOL}` }),
      toolCallResponse('call', GLOBAL_TOOL, { text: 'native-global' }),
      textResponse('done'),
    ])
    const agent = await makeAgent(ctx, adapter, 's1-02-native-global', fixture.workspaceDir)
    await send(agent, 'load and call the deferred global tool')

    assert.deepEqual(toolNamesOf(adapter.requests[0]), ['tool_search'],
      `native 首轮 request/tools 不得声明未发现的按需全局工具：${JSON.stringify(toolNamesOf(adapter.requests[0]))}`)

    const search = resultOf(agent, 'search')
    assert.notEqual(search?.message?.isError, true,
      `首轮 tool_search(select:...) 必须命中按需全局 MCP：${JSON.stringify(search?.message?.content)}`)
    const body = JSON.parse(blocksText(search.message.content))
    assert.deepEqual(body.matches.map((match) => match.name), [GLOBAL_TOOL], '命中项必须是按需全局 MCP 工具')

    const nextTools = toolNamesOf(adapter.requests[1])
    assert.ok(nextTools.includes(GLOBAL_TOOL), `发现后下一步声明必须出现该全局工具：${JSON.stringify(nextTools)}`)
    const addition = eventsOf(agent).filter((event) => event.type === 'developer/message')
      .flatMap((event) => event.data.message.content)
      .find((block) => block.type === 'tool-addition' && block.toolName === GLOBAL_TOOL)
    assert.ok(addition, '宿主必须写 tool-addition 记录这次新增声明')

    const call = resultOf(agent, 'call')
    assert.notEqual(call?.message?.isError, true, `发现后必须能真实调用：${JSON.stringify(call?.message?.content)}`)
    assert.ok(blocksText(call.message.content).includes('globnonce:native-global'), '调用必须打到 stdio fixture 并返回 nonce')
  } finally {
    await ctx.fiber.dispose()
  }
})

test('0.2.2 ptc：按需项目 MCP 首轮手册隐藏、目录可见，同一 run_code 程序内搜索并调用返回 nonce', { skip: legSkipReason('0.2', SKIP_REASON), timeout: TEST_TIMEOUT_MS }, async (t) => {
  const fixture = await fixtureRoot(t, { projectDeferred: true, marker: 'projnonce' })
  const { ctx } = await composeHost({
    root: fixture.root,
    workspaceDir: fixture.workspaceDir,
    profileDir: fixture.profileDir,
    presentation: 'ptc',
    patchBody: '[]\n',
  })
  try {
    const program = [
      `const search = await tools.tool_search({ query: 'select:${PROJECT_TOOL}' })`,
      `const echo = await tools.${PROJECT_TOOL}({ text: 'ptc-project' })`,
      'return { search, echo }',
    ].join('\n')
    const adapter = createAdapter([
      toolCallResponse('ptc-run', 'run_code', { code: program, description: 'Search and call the deferred project tool' }),
      textResponse('done'),
    ])
    const agent = await makeAgent(ctx, adapter, 's1-02-ptc-project', fixture.workspaceDir)
    await send(agent, 'run a program that loads and calls the deferred project tool')

    assert.deepEqual(toolNamesOf(adapter.requests[0]), ['run_code'], 'PTC 首轮 request/tools 只声明 run_code')
    const systemText = systemTextOf(adapter.requests[0])
    assert.ok(systemText.includes('## Writing code for run_code'), '前置：首轮提示词里必须有宿主渲染的 tools:sdk 手册')
    assert.ok(systemText.includes('tool_search'), 'PTC 手册/引导必须保留程序内的搜索入口')
    const sdkText = sdkSectionOf(systemText)
    assert.ok(sdkText.length > 0, '前置：必须能定位到 tools:sdk 手册段')
    assert.equal(sdkText.includes(PROJECT_TOOL), false, '未发现的按需项目工具不得出现在 tools:sdk 手册里')
    assert.ok(systemText.includes(PROJECT_TOOL), '未发现的按需项目工具仍须以名字出现在目录/能力线索里')

    const run = resultOf(agent, 'ptc-run')
    assert.notEqual(run?.message?.isError, true, `run_code 首轮必须能搜索并调用按需项目工具：${JSON.stringify(run?.message?.content)}`)
    assert.ok(blocksText(run.message.content).includes('projnonce:ptc-project'), '同一程序内调用必须打到 fixture 并返回 nonce')

    const dispatches = eventsOf(agent).filter((event) => event.type === 'tool/ptc-dispatch')
    const searchDispatch = dispatches.find((event) => event.data.name === 'tool_search')
    assert.ok(searchDispatch, '程序内的 tool_search 必须经真实 PTC 嵌套派发执行')
    assert.notEqual(searchDispatch.data.isError, true, `程序内搜索失败：${JSON.stringify(searchDispatch.data.content)}`)
    const searched = JSON.parse(blocksText(searchDispatch.data.content))
    assert.ok(searched.matches.some((match) => match.name === PROJECT_TOOL), '程序内搜索必须命中按需项目 MCP 工具')
    const callDispatch = dispatches.find((event) => event.data.name === PROJECT_TOOL)
    assert.ok(callDispatch, '程序内的按需项目工具调用必须经真实 PTC 嵌套派发执行')
    assert.notEqual(callDispatch.data.isError, true, `程序内调用失败：${JSON.stringify(callDispatch.data.content)}`)
    assert.ok(blocksText(callDispatch.data.content).includes('projnonce:ptc-project'), '嵌套派发必须打到 fixture 并返回 nonce')
    assert.ok(systemText.includes(`### ${PROJECT_SERVER}`), '目录段必须按服务器分组告知存在按需项目 MCP 工具')
    assert.ok(toolNamesOf(adapter.requests[1]).includes('run_code'), '后续步骤仍只声明 run_code')
  } finally {
    await ctx.fiber.dispose()
  }
})

test('0.2.2 ptc：按需全局 MCP 首轮手册隐藏、目录可见，同一 run_code 程序内搜索并调用返回 nonce', { skip: legSkipReason('0.2', SKIP_REASON), timeout: TEST_TIMEOUT_MS }, async (t) => {
  const fixture = await fixtureRoot(t, { marker: 'globnonce' })
  const { ctx } = await composeHost({
    root: fixture.root,
    workspaceDir: fixture.workspaceDir,
    profileDir: fixture.profileDir,
    presentation: 'ptc',
    patchBody: globalMcpPatch(fixture.server, fixture.marker),
  })
  try {
    assert.ok(await waitFor(() => ctx.get('tools').definitions().some((definition) => definition.name === GLOBAL_TOOL)),
      '前置：profile patch 里的全局 MCP 必须真的连上并注册工具')
    const program = [
      `const search = await tools.tool_search({ query: 'select:${GLOBAL_TOOL}' })`,
      `const echo = await tools.${GLOBAL_TOOL}({ text: 'ptc-global' })`,
      'return { search, echo }',
    ].join('\n')
    const adapter = createAdapter([
      toolCallResponse('ptc-run', 'run_code', { code: program, description: 'Search and call the deferred global tool' }),
      textResponse('done'),
    ])
    const agent = await makeAgent(ctx, adapter, 's1-02-ptc-global', fixture.workspaceDir)
    await send(agent, 'run a program that loads and calls the deferred global tool')

    assert.deepEqual(toolNamesOf(adapter.requests[0]), ['run_code'], 'PTC 首轮 request/tools 只声明 run_code')
    const systemText = systemTextOf(adapter.requests[0])
    assert.ok(systemText.includes('## Writing code for run_code'), '前置：首轮提示词里必须有宿主渲染的 tools:sdk 手册')
    assert.ok(systemText.includes('tool_search'), 'PTC 手册/引导必须保留程序内的搜索入口')
    const sdkText = sdkSectionOf(systemText)
    assert.ok(sdkText.length > 0, '前置：必须能定位到 tools:sdk 手册段')
    assert.equal(sdkText.includes(GLOBAL_TOOL), false, '未发现的按需全局工具不得出现在 tools:sdk 手册里')
    assert.ok(systemText.includes(GLOBAL_TOOL), '未发现的按需全局工具仍须以名字出现在目录/能力线索里')

    const run = resultOf(agent, 'ptc-run')
    assert.notEqual(run?.message?.isError, true, `run_code 首轮必须能搜索并调用按需全局工具：${JSON.stringify(run?.message?.content)}`)
    assert.ok(blocksText(run.message.content).includes('globnonce:ptc-global'), '同一程序内调用必须打到 fixture 并返回 nonce')

    const dispatches = eventsOf(agent).filter((event) => event.type === 'tool/ptc-dispatch')
    const searchDispatch = dispatches.find((event) => event.data.name === 'tool_search')
    assert.ok(searchDispatch, '程序内的 tool_search 必须经真实 PTC 嵌套派发执行')
    assert.notEqual(searchDispatch.data.isError, true, `程序内搜索失败：${JSON.stringify(searchDispatch.data.content)}`)
    const searched = JSON.parse(blocksText(searchDispatch.data.content))
    assert.ok(searched.matches.some((match) => match.name === GLOBAL_TOOL), '程序内搜索必须命中按需全局 MCP 工具')
    const callDispatch = dispatches.find((event) => event.data.name === GLOBAL_TOOL)
    assert.ok(callDispatch, '程序内的按需全局工具调用必须经真实 PTC 嵌套派发执行')
    assert.notEqual(callDispatch.data.isError, true, `程序内调用失败：${JSON.stringify(callDispatch.data.content)}`)
    assert.ok(blocksText(callDispatch.data.content).includes('globnonce:ptc-global'), '嵌套派发必须打到 fixture 并返回 nonce')
    assert.ok(systemText.includes(`### ${GLOBAL_SERVER}`), '目录段必须按服务器分组告知存在按需全局 MCP 工具')
    assert.ok(toolNamesOf(adapter.requests[1]).includes('run_code'), '后续步骤仍只声明 run_code')
  } finally {
    await ctx.fiber.dispose()
  }
})

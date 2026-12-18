import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Tools from '@deepseek-ai/dsh-tools'
import { McpManagerGateway } from '../lib/index.js'
import { makeLegTest } from '../test-support/host-leg.mjs'

const on02 = makeLegTest(test, '0.2', '这条断言用的是 0.2 的条目 fiber ctx 作用域枚举；0.3 由 real-host-integration 覆盖同一契约')

// 回归（真机发现）：0.2.2 把 MCP 客户端的工具注册在**它自己的条目作用域**里，根的
// `tools.schemas()` 看不到。面板在没有存活会话时只读根视图 → MCP 工具整行缺失、
// 按需计数为 0，而策略其实已经要求延迟。真机表现：MCP 页写「全量」、工具页 36 常驻/0 按需，
// 同一进程里探针却拿到 `policy: deferred`。
on02('工具加载面板：没有会话时也必须列出 MCP 条目作用域里的工具', async () => {
  const rootSchemas = [{ name: 'read', description: 'read a file', parameters: {} }]
  const scopedSchemas = [{ name: 'mcp__fixture__review_lookup', description: 'fixture lookup', parameters: {} }]
  const entry = {
    options: { id: 'mcp-fixture', name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'fixture' } },
    disabled: false,
    // 0.2.2 的形状：条目自己的 fiber ctx 才看得到它注册的工具。
    fiber: { ctx: { tools: { schemas: () => scopedSchemas, getAll: () => scopedSchemas } } },
  }
  const ctx = {
    tools: { schemas: () => rootSchemas, getAll: () => rootSchemas },
    loader: { entries: () => [entry] },
    get: () => undefined,
  }
  const self = {
    ctx,
    globalToolLoading: { mode: 'legacy', groups: { fixture: 'deferred' }, tools: {} },
    liveAgents: [],
    toolSearchRuntime: { settings: { toolName: 'tool_search' } },
    loadingPolicy: McpManagerGateway.prototype.loadingPolicy,
    collectAvailableTools: McpManagerGateway.prototype.collectAvailableTools,
  }

  const view = await McpManagerGateway.prototype.toolLoadingSettings.call(self)
  const row = view.tools.find((tool) => tool.name === 'mcp__fixture__review_lookup')
  assert.ok(row, '无会话时也必须列出 MCP 作用域里的工具（否则面板显示的实际状态与策略相反）')
  assert.equal(row.owner, 'fixture', '归属按 serverName 判定')
  assert.equal(row.kind, 'mcp')
  assert.equal(row.policy, 'deferred', '组级策略必须在该行上体现')
  assert.equal(row.reason, 'global-group')
  // 根视图里的工具照常列出（不是二选一）。
  assert.ok(view.tools.some((tool) => tool.name === 'read'))
})

// 回归（真机发现）：插件升级或桌面端先开会话时，agent 在插件挂载前就已经存在，
// `agent/created` 事件不会再补发。只靠插件自己的 liveAgents 会漏掉这个会话，
// 面板只剩根作用域的 5 个工具（文件 1 / MCP 资源 3 / 代码与工作区 1）。
// 必须从宿主 `ctx.agents.list()` 把已存在的会话补回来。
on02('工具加载面板：插件加载前已存在的会话必须从宿主 agent 注册表补进来', async () => {
  const agentSchemas = [
    { name: 'read', description: 'read a file', parameters: {} },
    { name: 'edit', description: 'edit a file', parameters: {} },
    { name: 'pwsh', description: 'run a command', parameters: {} },
  ]
  const agent = {
    ctx: { tools: { schemas: () => agentSchemas, getAll: () => agentSchemas } },
    session: { header: { cwd: '/ws/a' } },
  }
  const rootSchemas = [
    { name: 'working_directory', description: 'cwd', parameters: {} },
    { name: 'list_mcp_resources', description: 'resources', parameters: {} },
  ]
  const ctx = {
    tools: { schemas: () => rootSchemas, getAll: () => rootSchemas },
    agents: { list: () => [agent] },
    loader: { entries: () => [] },
    get: () => undefined,
  }
  const self = {
    ctx,
    globalToolLoading: { mode: 'legacy', groups: {}, tools: {} },
    liveAgents: [],
    toolSearchRuntime: { settings: { toolName: 'tool_search' } },
    loadingPolicy: McpManagerGateway.prototype.loadingPolicy,
    collectAvailableTools: McpManagerGateway.prototype.collectAvailableTools,
  }

  const view = await McpManagerGateway.prototype.toolLoadingSettings.call(self)
  const names = view.tools.map((tool) => tool.name)
  assert.ok(names.includes('read'), '已存在会话里的 read 必须出现')
  assert.ok(names.includes('edit'), '已存在会话里的 edit 必须出现')
  assert.ok(names.includes('pwsh'), '已存在会话里的 pwsh 必须出现')
  assert.ok(names.includes('working_directory'), '根作用域的工具照常保留')
})

on02('设置读取必须保留宿主对非 lossless 参数的错误，不能以元数据成功绕过', async () => {
  const definition = { name: 'invalid_schema', description: 'invalid', parameters: { properties: { value: { const: 1n } } } }
  // 直接使用真宿主的投影函数作为 oracle，不重写它的 JSON 校验。
  const tools = { definitions: () => [definition], resolve() {}, schemas: Tools.prototype.schemas }
  let expected
  try { tools.schemas() } catch (error) { expected = error }
  assert.ok(expected, '真宿主必须拒绝这份不可无损序列化的参数')
  const self = {
    ctx: { tools, loader: { entries: () => [] }, get: () => undefined },
    globalToolLoading: { mode: 'legacy', groups: {}, tools: {} },
    loadingPolicy: McpManagerGateway.prototype.loadingPolicy,
    collectAvailableTools: McpManagerGateway.prototype.collectAvailableTools,
  }
  await assert.rejects(() => McpManagerGateway.prototype.toolLoadingSettings.call(self),
    (error) => error.constructor === expected.constructor && error.message === expected.message)
})

for (const project of [false, true]) {
on02(`工具设置只取一轮宿主元数据并保留${project ? '项目' : '全局'}继承、顺序和作用域`, async (t) => {
    const cwd = await mkdtemp(join(tmpdir(), 'dsh-policy-view-'))
    t.after(() => rm(cwd, { recursive: true, force: true }))
    const name = 'mcp__alpha__read'
    await mkdir(join(cwd, '.dsh'))
    await writeFile(join(cwd, '.dsh', 'mcp.json'), JSON.stringify({
      mcpServers: {}, toolLoading: { tools: { [name]: 'resident' } },
    }))
    let enumerations = 0, schemaCopies = 0
    const registry = (...names) => {
      const definitions = names.map((name) => ({ name, description: name, parameters: { type: 'object' } }))
      return { resolve() {}, definitions: () => definitions, schemas: () => { schemaCopies++; return structuredClone(definitions) } }
    }
    const entries = ['alpha', 'alpha__other'].map((serverName) => ({
      options: { name: '@deepseek-ai/dsh-mcp-client', config: { serverName, defer: false } },
      fiber: { ctx: { tools: registry('entry_only') } },
    }))
    const ambiguous = 'mcp__alpha__other__read'
    const agents = [
      { session: { header: { cwd } }, ctx: { tools: registry(name, 'same_project') } },
      { session: { header: { cwd: tmpdir() } }, ctx: { tools: registry('different_project') } },
    ]
    const ctx = {
      loader: { entries: () => { enumerations++; return entries } },
      tools: registry('tool_search', name, ambiguous),
      get: (key) => ({ agents: { list: () => agents }, workspaceRegistry: { list: () => [{ path: cwd }] } })[key],
    }
    const gateway = {
      ctx, globalToolLoading: { mode: 'legacy', groups: {}, tools: { [name]: 'deferred' } },
      customGroups: { readers: { tools: [name], policy: 'resident' } },
      toolSearchRuntime: { toolName: 'tool_search' },
      loadingPolicy: McpManagerGateway.prototype.loadingPolicy,
      collectAvailableTools: McpManagerGateway.prototype.collectAvailableTools,
    }
    const load = () => project
      ? McpManagerGateway.prototype.workspaceToolLoading.call(gateway, { wsPath: cwd })
      : McpManagerGateway.prototype.toolLoadingSettings.call(gateway)
    const view = await load()
    assert.deepEqual(view.tools.map((row) => row.name), project
      ? ['tool_search', name, ambiguous, 'same_project']
      : ['tool_search', name, 'entry_only', 'same_project', 'different_project'])
    const row = view.tools[1]
    assert.deepEqual(row, {
      name, owner: 'alpha', kind: 'mcp', description: name, protected: false,
      policy: project ? 'resident' : 'deferred', reason: project ? 'project-tool' : 'global-tool',
      inheritedPolicy: project ? 'deferred' : 'resident', inheritedReason: project ? 'global-tool' : 'user-group',
    })
    assert.equal(view.tools[0].protected, true)
    assert.deepEqual(view.groups, [{ owner: 'alpha', configured: 'inherit', inherited: 'resident' }])
    // 零复制会绕过上面的宿主错误校验；只要求每个原有来源投影一次，不按工具重读。
    assert.deepEqual({ enumerations, schemaCopies }, { enumerations: 1, schemaCopies: project ? 2 : 5 })

    // 同一个进程下一次读取就能看到新值，不等代次、TTL 或重连。
    gateway.globalToolLoading = { ...gateway.globalToolLoading, tools: {} }
    entries[0].options.config.defer = true
    const next = await load()
    assert.equal(next.groups[0].inherited, 'deferred')
    assert.equal(project ? next.tools[1].inheritedReason : next.tools[1].reason, 'user-group')
  })
}

test('工具设置枚举跳过子代理会话里的临时协议工具（structured_output 不成为普通可延迟项）', async () => {
  // 子代理的结构化输出协议由子代理运行时临时注册在子会话作用域；SessionHeader.origin 是
  // 宿主公开的分类字段，用它排除，不按工具名字猜测来源，也不影响顶层会话里的工具。
  const topAgent = {
    session: { header: {} },
    ctx: { tools: { schemas: () => [{ name: 'read', description: 'read a file', parameters: {} }] } },
  }
  const subagent = {
    session: { header: { origin: 'subagent' } },
    ctx: { tools: { schemas: () => [{ name: 'structured_output', description: 'Report final structured result.', parameters: {} }] } },
  }
  const ctx = {
    tools: { schemas: () => [] },
    loader: { entries: () => [] },
    get: (key) => (key === 'agents' ? { list: () => [topAgent, subagent] } : undefined),
  }
  const self = { ctx, liveAgents: [subagent], toolSearchRuntime: { toolName: 'tool_search' } }
  const names = McpManagerGateway.prototype.collectAvailableTools.call(self).map((tool) => tool.name)
  assert.ok(names.includes('read'), '顶层会话的工具照常列出')
  assert.equal(names.includes('structured_output'), false, '子代理一次性输出协议不得进入全局工具设置页')
})

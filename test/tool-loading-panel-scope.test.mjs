import test from 'node:test'
import assert from 'node:assert/strict'
import { McpManagerGateway } from '../lib/index.js'
import { readToolLoadingView } from '../lib/tool-loading-view.js'

test('工具设置枚举跳过子代理会话里的临时协议工具（structured_output 不成为普通可延迟项）', async () => {
  // 子代理的结构化输出协议由子代理运行时临时注册在子会话作用域；SessionHeader.origin 是
  // 宿主公开的分类字段，用它排除，不按工具名字猜测来源，也不影响顶层会话里的工具。
  const appRoot = {}
  const topAgent = {
    session: { header: {} },
    ctx: {
      [Symbol.for('cordis.root')]: appRoot,
      tools: { schemas: () => [{ name: 'read', description: 'read a file', parameters: {} }] },
    },
  }
  const subagent = {
    session: { header: { origin: 'subagent' } },
    ctx: {
      [Symbol.for('cordis.root')]: appRoot,
      tools: { schemas: () => [{ name: 'structured_output', description: 'Report final structured result.', parameters: {} }] },
    },
  }
  const ctx = {
    [Symbol.for('cordis.root')]: appRoot,
    tools: { schemas: () => [] },
    loader: { entries: () => [] },
    get: (key) => (key === 'agents' ? { list: () => [topAgent, subagent] } : undefined),
  }
  const self = { ctx, liveAgents: [subagent], toolSearchRuntime: { toolName: 'tool_search' } }
  const names = McpManagerGateway.prototype.collectAvailableTools.call(self).map((tool) => tool.name)
  assert.ok(names.includes('read'), '顶层会话的工具照常列出')
  assert.equal(names.includes('structured_output'), false, '子代理一次性输出协议不得进入全局工具设置页')
})

test('工具设置只把实际注册的本插件工具标为 toolbox，不按名称冒充来源', () => {
  const rows = [
    { name: 'output_recall', description: 'Read original output', parameters: {} },
    { name: 'third_party_tool', description: 'Unknown non-MCP tool', parameters: {} },
  ]
  const viewWith = (compactor) => {
    const ctx = {
      tools: { schemas: () => rows },
      loader: { entries: () => [] },
      get: (key) => (key === 'outputCompactor' ? compactor : undefined),
    }
    const self = {
      ctx,
      liveAgents: [],
      globalToolLoading: { mode: 'legacy', groups: {}, tools: {} },
      customGroups: {},
      toolSearchRuntime: { toolName: null },
      loadingPolicy: McpManagerGateway.prototype.loadingPolicy,
      collectAvailableTools() { return this.ctx.tools.schemas() },
    }
    return readToolLoadingView(self)
  }

  const owned = viewWith({ ownsTool: (name) => name === 'output_recall' }).tools
  assert.equal(owned.find((row) => row.name === 'output_recall').source, 'toolbox')
  assert.equal(owned.find((row) => row.name === 'output_recall').displayName, '回读原文')
  assert.equal(Object.hasOwn(owned.find((row) => row.name === 'third_party_tool'), 'source'), false)

  const foreign = viewWith(undefined).tools
  assert.equal(Object.hasOwn(foreign.find((row) => row.name === 'output_recall'), 'source'), false,
    '同名第三方工具不能因名字被猜成本插件工具')
})

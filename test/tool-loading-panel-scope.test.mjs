import test from 'node:test'
import assert from 'node:assert/strict'
import { McpManagerGateway } from '../lib/index.js'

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

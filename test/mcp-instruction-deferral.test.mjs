// issue #37：MCP 服务器说明跟随工具按需加载的**纯决策层**。
//
// 这里不碰宿主服务，只固化“什么时候可以遮”的判据。真正的遮罩/恢复由真 SystemPrompt 用例
// （test/tool-search-03-host.test.mjs）证明；本文件负责把每条保守分支钉死。
import assert from 'node:assert/strict'
import test from 'node:test'
import { deferredInstructionServers } from '../lib/tool-search-presentation.js'

/**
 * 造一份最小的呈现快照：`view.managedByServer` / `ownerOf` / `managed` 与发现集、可用集。
 * @param {{managed?: string[], resident?: string[], discovered?: string[], admitted?: string[], servers?: string[], requireDiscovery?: boolean}} input
 */
function snapshotOf({ managed = [], resident = [], discovered = [], admitted = [], servers = ['ctx7'], requireDiscovery = true } = {}) {
  const managedMap = new Map(managed.map((name) => [name, { name }]))
  const ownerOf = new Map()
  const managedByServer = new Map()
  for (const name of [...managed, ...resident]) {
    const server = servers.find((candidate) => name.startsWith(`mcp__${candidate}__`))
    if (server === undefined) continue
    ownerOf.set(name, server)
    if (!managedMap.has(name)) continue
    if (!managedByServer.has(server)) managedByServer.set(server, new Set())
    managedByServer.get(server).add(name)
  }
  return {
    config: { requireDiscovery },
    view: { managed: managedMap, ownerOf, managedByServer },
    state: { discovered: new Map(discovered.map((name) => [name, 1])) },
    activeDynamicSections: admitted,
    availableToolNames: new Set([...managed, ...resident]),
  }
}

test('全部入口按需且未发现时，服务器说明可以跟随遮罩', () => {
  const snapshot = snapshotOf({
    managed: ['mcp__ctx7__search', 'mcp__ctx7__docs'],
  })
  assert.deepEqual(deferredInstructionServers(snapshot), ['ctx7'])
})

test('只要有一个常驻工具或已发现工具，说明就保留', () => {
  assert.deepEqual(deferredInstructionServers(snapshotOf({
    managed: ['mcp__ctx7__search'],
    resident: ['mcp__ctx7__docs'],
  })), [], '常驻工具 ⇒ 说明常驻')
  assert.deepEqual(deferredInstructionServers(snapshotOf({
    managed: ['mcp__ctx7__search', 'mcp__ctx7__docs'],
    discovered: ['mcp__ctx7__docs'],
  })), [], '任一工具已发现 ⇒ 说明保留')
})

test('会话里已经准入过这段说明，不再重新遮（单调，LRU 淘汰不反口）', () => {
  assert.deepEqual(deferredInstructionServers(snapshotOf({
    managed: ['mcp__ctx7__search'],
    admitted: ['mcp:ctx7'],
  })), [])
  // 只追踪精确段名：`mcp:ctx7:tools` 是另一笔上下文，不算说明准入。
  assert.deepEqual(deferredInstructionServers(snapshotOf({
    managed: ['mcp__ctx7__search'],
    admitted: ['mcp:ctx7:tools'],
  })), ['ctx7'])
})

test('归属歧义（另一个服务器名是本名的前缀）时不猜，保留原文', () => {
  const snapshot = snapshotOf({ managed: ['mcp__ctx7__search'], servers: ['ctx7'] })
  // 同名前缀的第二个原因：`ownerOf` 里这个名字会被 uniqueOwner 判成歧义而不登记。
  snapshot.view.ownerOf.delete('mcp__ctx7__search')
  assert.deepEqual(deferredInstructionServers(snapshot), [])
})

test('本步没有该服务器的可见入口时不遮（没有可发现的东西）', () => {
  const snapshot = snapshotOf({ managed: [] })
  assert.deepEqual(deferredInstructionServers(snapshot), [])
})

test('requireDiscovery 关闭或视图不可用时一律不遮', () => {
  assert.deepEqual(deferredInstructionServers(snapshotOf({
    managed: ['mcp__ctx7__search'],
    requireDiscovery: false,
  })), [])
  assert.deepEqual(deferredInstructionServers({ config: { requireDiscovery: true }, view: {}, state: {}, availableToolNames: new Set() }), [])
  assert.deepEqual(deferredInstructionServers(undefined), [])
})

test('多台服务器分别判断：一台可遮、一台常驻，互不影响', () => {
  const snapshot = snapshotOf({
    servers: ['ctx7', 'deepwiki'],
    managed: ['mcp__ctx7__search', 'mcp__deepwiki__read'],
    resident: ['mcp__deepwiki__search'],
  })
  assert.deepEqual(deferredInstructionServers(snapshot), ['ctx7'])
})

test('非 MCP 工具（内置/插件）不参与服务器说明判定', () => {
  const snapshot = snapshotOf({ managed: ['mcp__ctx7__search'] })
  snapshot.availableToolNames.add('read_file')
  snapshot.view.ownerOf.set('read_file', 'ctx7')
  // 内置工具即使被错误归到服务器，也不带 `mcp__<server>__` 前缀 → 不影响“该服务器全部入口按需”的结论。
  assert.deepEqual(deferredInstructionServers(snapshot), ['ctx7'])
})

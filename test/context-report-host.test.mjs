// 宿主侧 `contextReport` 的**形状**用例。
//
// 为什么单独一条：`buildContextReport` 是纯函数，它的单测夹具直接把内层 breakdown
// （`{systemTokens, toolsTokens, messageTokens}`）传进去——那是**函数要的形状**，不是
// **宿主给的形状**。宿主 `contextBreakdown` 投影的 state 是
//
//   { systems, surfaceTokens, claim?, breakdown: { systemTokens, toolsTokens, messageTokens } }
//
// 两层。装配处（`lib/index.js` 的 `contextReportFor`）如果直接把 state 传下去，
// 纯函数读到的 `toolsTokens` 永远是 undefined，面板的「占上下文」就一直是 "—"，
// 而上面那组纯函数用例**全绿**——两边各自都"对"，错的是接缝。
//
// 2026-11-19 真机复现：面板工具卡显示「37 工具数 / — 占上下文 / 0 搜索次数」。
// 这条用例钉住接缝：喂**宿主真实形状**，断言报告里真的带上了工具定义的价格。
import assert from 'node:assert/strict'
import test from 'node:test'

import { McpManagerGateway } from '../lib/index.js'

/**
 * 一个足够真实的宿主 context：活会话 + tokenMeter + sessionProjections。
 * 只实现 `contextReportFor` 真正会读的那几个成员（多给的会掩盖真实依赖）。
 */
function fakeHost({ projectionState, measurement = null, pressure = null }) {
  const events = [
    { type: 'user/message', seq: 1, data: { message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } } },
    { type: 'assistant/message', seq: 2, turn: 1, data: { message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } } },
  ]
  const session = {
    id: 'session-shape',
    header: { cwd: '/ws' },
    snapshotEvents: () => events,
    requestContext: () => ({ provider: 'deepseek', model: 'm', contextWindow: 1000 }),
    requestHeader: () => ({ tools: [{ name: 'read' }, { name: 'pwsh' }] }),
  }
  const services = {
    agents: { list: () => [{ session }] },
    sessions: { list: () => [session] },
    tokenMeter: {
      measure: () => measurement,
      contextPressure: () => pressure,
    },
    sessionProjections: {
      // ⚠️ 这里刻意返回**投影 state**（宿主 `stateOf('contextBreakdown')` 的真实返回），
      // 不是内层 breakdown。
      stateOf: (_session, key) => (key === 'contextBreakdown' ? projectionState : undefined),
    },
  }
  return {
    ctx: {
      get: (name) => services[name],
      logger: { warn() {}, debug() {} },
    },
  }
}

const PROJECTION_STATE = {
  systems: [{ seq: 0, tokens: 120 }],
  surfaceTokens: 400,
  breakdown: { systemTokens: 120, toolsTokens: 77, messageTokens: 300 },
}

test('contextReport 读的是投影 state 里的 breakdown，工具定义的价格必须落到报告上', async () => {
  const { ctx } = fakeHost({ projectionState: PROJECTION_STATE })
  const report = await McpManagerGateway.prototype.contextReport.call({ ctx }, { sessionId: 'session-shape' })

  assert.equal(report.tools.total, 2, '工具数量来自请求头')
  assert.equal(report.tools.tokens, 77, '工具定义的价格来自投影 state 的 breakdown.toolsTokens（不是 state 顶层）')
  const toolsKind = report.kinds.find((kind) => kind.kind === 'tools')
  assert.equal(toolsKind.tokens, 77, '分类合计里也要有，客户端工具卡的「占上下文」就是读这个')
})

test('投影缺席时如实给 null，不把「没有」写成 0', async () => {
  const { ctx } = fakeHost({ projectionState: undefined })
  const report = await McpManagerGateway.prototype.contextReport.call({ ctx }, { sessionId: 'session-shape' })
  assert.equal(report.tools.tokens, null, '宿主没给价格时要如实为空')
  assert.equal(report.tools.total, 2, '没有价格不影响工具数量本身')
})

test('contextReport 带上所选存活 Agent 的实际 ToolSearch 加载与限制诊断', async () => {
  const { ctx } = fakeHost({ projectionState: PROJECTION_STATE })
  const agent = ctx.get('agents').list()[0]
  let asked
  const self = {
    ctx,
    catalogFacts: () => ({ budget: null, deferredServers: [], lastAssembly: null }),
    toolSearchRuntime: {
      loadStateFor: (selected) => {
        asked = selected
        return { state: 'managed', counts: { managed: 2, discovered: 1, deferred: 1 } }
      },
    },
  }
  const report = await McpManagerGateway.prototype.contextReport.call(self, { sessionId: 'session-shape' })
  assert.equal(asked.session, agent.session, '必须按所选会话对应的同一 Agent 会话读取状态')
  assert.equal(report.toolSearch.load.state, 'managed')
  assert.deepEqual(report.toolSearch.load.counts, { managed: 2, discovered: 1, deferred: 1 })
  assert.equal(report.toolSearch.workspace.phase, 'not-installed', '没有 Agent runtime 时明确报告未安装，不伪造接管成功')
})

test('contextReport 只保留当前 Cordis root 的同名会话并沿用同一个 Agent 取诊断', async () => {
  const rootKey = Symbol.for('cordis.root')
  const currentRoot = {}
  const foreignRoot = {}
  const currentSession = {
    id: 'shared-session',
    header: { cwd: '/current-root' },
    snapshotEvents: () => [],
  }
  const foreignSession = {
    id: 'shared-session',
    header: { cwd: '/foreign-root' },
    snapshotEvents: () => [],
  }
  const currentAgent = { session: currentSession, ctx: { [rootKey]: currentRoot } }
  const foreignAgent = { session: foreignSession, ctx: { [rootKey]: foreignRoot } }
  const ctx = {
    [rootKey]: currentRoot,
    get(name) {
      if (name === 'agents') return { list: () => [foreignAgent, currentAgent] }
      if (name === 'sessions') return { list: () => [] }
      return undefined
    },
    logger: { warn() {}, debug() {} },
  }
  let selected
  const self = {
    ctx,
    toolSearchRuntime: {
      loadStateFor: (agent) => {
        selected = agent
        return { state: 'managed' }
      },
    },
  }
  const report = await McpManagerGateway.prototype.contextReport.call(self, { sessionId: 'shared-session' })
  assert.equal(report.session.cwd, '/current-root')
  assert.equal(selected, currentAgent)
})

test('接缝：两个存活系统节点与三个输入桶都从宿主事实读出', async () => {
  // 两条会被"只报末条"和"少一个输入桶"同时骗过的真机反例，走宿主 `contextReport` 入口。
  const events = [
    { type: 'system/message', seq: 1, time: 1, surfaceOp: 'append', data: { message: { role: 'system', content: [{ type: 'text', text: 'x'.repeat(49) }] } } },
    { type: 'system/message', seq: 2, time: 2, surfaceOp: 'append', data: { message: { role: 'system', content: [{ type: 'text', text: 'y'.repeat(37) }] } } },
    { type: 'assistant/message', seq: 3, time: 3, data: { turn: 2, step: 1, message: { role: 'assistant', content: [] }, usage: { inputTokens: 100, cacheReadTokens: 100, cacheWriteTokens: 800, outputTokens: 20, totalTokens: 1020 } } },
  ]
  const session = {
    id: 'session-shape',
    header: { cwd: '/ws' },
    snapshotEvents: () => events,
    requestContext: () => ({ provider: 'deepseek', model: 'm', contextWindow: 4000 }),
    requestHeader: () => ({ tools: [] }),
  }
  const services = {
    agents: { list: () => [{ session }] },
    sessions: { list: () => [session] },
    tokenMeter: {
      measure: () => ({ surfaceTokens: 300, nodes: [{ seq: 1, tokens: 100 }, { seq: 2, tokens: 200 }] }),
      contextPressure: () => ({ pressureTokens: 1000, contextWindow: 4000 }),
    },
    sessionProjections: {
      stateOf: (_session, key) => (key === 'contextBreakdown'
        ? { systems: [{ seq: 1, tokens: 100 }, { seq: 2, tokens: 200 }], surfaceTokens: 300, breakdown: { systemTokens: 300, toolsTokens: 0, messageTokens: 0 } }
        : undefined),
    },
  }
  const ctx = { get: (name) => services[name], logger: { warn() {}, debug() {} } }
  const report = await McpManagerGateway.prototype.contextReport.call({ ctx }, { sessionId: 'session-shape' })

  const system = report.items.find((item) => item.id === 'system')
  assert.equal(system.tokens, 300, '100 + 200 两个存活节点必须报 300，不是 200')
  assert.equal(system.chars, 86, '49 + 37 两个存活节点的字符要累计')
  assert.equal(report.cache.prompt, 1000, '提示词规模含 cacheWrite：100 + 100 + 800')
  assert.equal(report.cache.cacheWrite, 800)
  assert.equal(report.cache.fresh, 900)
  assert.equal(report.kinds.find((kind) => kind.kind === 'system').tokens, 300, '图例与明细同源')
})

test('自动视图只在多会话总览跳过详情；默认、指定、单会话和空状态契约不变', async () => {
  const { ctx } = fakeHost({ projectionState: PROJECTION_STATE, pressure: { pressureTokens: 12, contextWindow: 100 } })
  const session = ctx.get('sessions').list()[0]
  const other = { ...session, id: 'recent', snapshotEvents: () => [
    { type: 'request/header', seq: 1, time: 42 }, { type: 'turn/start', seq: 2, time: 43 },
  ] }
  let sessions = [session, other]
  ctx.get('agents').list = () => sessions.map((session) => ({ session }))
  ctx.get('sessions').list = () => sessions
  let measures = 0
  ctx.get('tokenMeter').measure = () => { measures++; return null }
  const self = { ctx, catalogFacts: () => ({ budget: null, deferredServers: [], lastAssembly: null }) }
  const load = (payload) => McpManagerGateway.prototype.contextReport.call(self, payload)

  const full = await load({})
  assert.equal(full.session.id, other.id)
  assert.equal(measures, 1)
  const summary = await load({ view: 'auto' })
  assert.deepEqual(summary.sessions, full.sessions)
  assert.equal(measures, 1, '总览不应回放任何会话的节点价格')
  assert.equal(summary.view, 'overview')
  assert.ok(!Object.hasOwn(summary, 'items') && !Object.hasOwn(summary, 'catalog'))
  for (const [id, expected] of [[session.id, session.id], ['gone', other.id]]) {
    const detail = await load({ view: 'auto', sessionId: id })
    assert.equal(detail.session.id, expected)
    assert.equal(detail.tools.tokens, 77)
  }
  sessions = [session]
  const single = await load({ view: 'auto' })
  assert.equal(single.session.id, session.id)
  assert.equal(single.tools.tokens, 77)
  sessions = []
  const empty = await load({ view: 'auto' })
  assert.equal(empty.empty, true)
  assert.deepEqual(empty.sessions, [])
})

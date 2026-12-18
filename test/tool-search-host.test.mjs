import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chooseToolName, modeOfStep, warnOnce } from '../lib/tool-search-host.js'

// 0.3 只剩下两条宿主相关的小决策：工具名预检（前瞻护栏）与模式判定（声明里有没有 run_code）。
// 能力探测层已随 `modeFor`/`sdkSchemas`/`definitions` 一起删除。

const RECORD = []

/** ctx 替身：只做服务表，行为与 cordis 一致（`ctx.get` 缺服务返回 undefined，不抛）。 */
function fakeCtx({ services = {}, tools = {} } = {}) {
  const logged = []
  return {
    tools,
    logged,
    get(name) { return services[name] },
    logger: { warn: (message) => { logged.push(message); RECORD.push(message) }, error: () => {} },
  }
}

test('warnOnce: 同一个键只记一次，不同键各记各的', () => {
  const ctx = fakeCtx()
  assert.equal(warnOnce(ctx, 'a', '首条'), true)
  assert.equal(warnOnce(ctx, 'a', '重复'), false)
  assert.equal(warnOnce(ctx, 'b', '另一条'), true)
  assert.deepEqual(ctx.logged, ['mcp-manager: 首条', 'mcp-manager: 另一条'])
})

test('chooseToolName: 首选可用就拿首选，不标记改名', () => {
  const tools = { get: (name) => (name === 'other' ? { name } : undefined) }
  assert.deepEqual(chooseToolName(tools, 'tool_search', ['deferred_tool_search']), { name: 'tool_search', renamed: false })
})

test('chooseToolName: 首选被占 → 次选 + 标记改名', () => {
  const tools = { get: (name) => (name === 'tool_search' ? { name } : undefined) }
  assert.deepEqual(chooseToolName(tools, 'tool_search', ['deferred_tool_search', 'mcp_tool_search']),
    { name: 'deferred_tool_search', renamed: true })
})

test('chooseToolName: 全被占 → 抛错（明确失败，不静默装一个坏名字）', () => {
  const tools = { get: () => ({ name: 'taken' }) }
  assert.throws(() => chooseToolName(tools, 'tool_search', ['deferred_tool_search']), /tool_search/)
})

test('chooseToolName: 宿主没有 get（无法预检）→ 保留首选并记一次', () => {
  // 预检是**前瞻性**护栏：拿不到 get 时不能凭空换名——猜一个名字会让模型看不到它记熟的入口；
  // 保留首选，让宿主在注册时按它自己的重名规则报错。
  const ctx = fakeCtx({ tools: {} })
  assert.deepEqual(chooseToolName(ctx.tools, 'tool_search', ['deferred_tool_search'], { ctx }), { name: 'tool_search', renamed: false })
  assert.equal(ctx.logged.length, 1)
})

test('chooseToolName: names() 注册目录是占用真值，PTC root 下 get 看不到同名也要换名', () => {
  const tools = {
    names: () => ({ known: new Set(['tool_search', 'run_code', 'Read']) }),
    get: () => undefined,
  }
  assert.deepEqual(chooseToolName(tools, 'tool_search', ['deferred_tool_search', 'mcp_tool_search']),
    { name: 'deferred_tool_search', renamed: true })
  assert.deepEqual(chooseToolName(tools, 'free_tool', ['deferred_tool_search']), { name: 'free_tool', renamed: false })
})

test('chooseToolName: names() 全部占用时明确抛错，不回退到会撞名的首选', () => {
  const tools = {
    names: () => ({ known: ['tool_search', 'deferred_tool_search', 'mcp_tool_search'] }),
    get: () => undefined,
  }
  assert.throws(() => chooseToolName(tools, 'tool_search', ['deferred_tool_search', 'mcp_tool_search']), /无可用的工具名/)
})

test('modeOfStep: 声明里没有 run_code ⇒ native；只有 run_code ⇒ ptc', () => {
  // 0.3 的事实：一个步骤的声明集合由它选中的 root 决定。标准 native root 声明全部可见工具，
  // 标准 PTC root 只声明 run_code（绑定在 SDK 段里，不是声明）。所以这是确定事实，不用猜形状。
  assert.equal(modeOfStep([{ name: 'Read' }, { name: 'mcp__a__x' }]), 'native')
  assert.equal(modeOfStep([{ name: 'run_code' }]), 'ptc')
  assert.equal(modeOfStep([]), 'native', '空声明按 native，不猜')
  assert.equal(modeOfStep(undefined), 'native')
})

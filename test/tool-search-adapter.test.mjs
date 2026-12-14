import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { HOST_LEG } from '../test-support/host-leg.mjs'
import { installPresentationPort } from '../lib/tool-search-adapter.js'
import { TOOLS_SHAPE } from '../lib/host-generation.js'

// 呈现端口有**两个接入点**，由初始化边界判定的形状选（见 host-generation.js）：
//   · 0.3(registry)：`system-prompt/assemble` waterfall 的返回值就是最终结果；
//   · 0.2.2(definitions)：waterfall 载荷不含 tools，宿主随后把 provider-owned 声明贴回，所以
//     必须装饰 `systemPrompt.assemble` 的返回值（真实 0.2 宿主探针另见 .tasks 记录）。
//
// 真实宿主包只在用到它们的用例体内 `await import()`：0.2.2 线上不存在
// `dsh-session-store` / `dsh-session-data-persisted`，模块级静态 import 会让整个文件在加载期
// `ERR_MODULE_NOT_FOUND`——连"这一条用例不适用"都说不出来。

/** 最小 cordis waterfall：按注册顺序串联，`next()` 调到下一个处理器或宿主默认值。 */
function fakeCtx(hostAssembly = { sections: [{ name: 'host', text: 'HOST' }] }) {
  const listeners = new Set()
  const ctx = {
    on(event, handler) {
      if (event !== 'system-prompt/assemble') return () => {}
      listeners.add(handler)
      return () => listeners.delete(handler)
    },
    async assemble(context = {}) {
      const chain = [...listeners]
      let index = 0
      const next = async () => {
        const handler = chain[index]
        index += 1
        return handler === undefined ? hostAssembly : handler(hostAssembly, context, next)
      }
      return next()
    },
    listeners,
  }
  return ctx
}

/** 最小 systemPrompt 服务：只有 `assemble`（装饰桥需要的就是这个方法）。 */
function fakeServiceCtx() {
  const service = {
    async assemble(context = {}) {
      return {
        sections: [{ name: 'host', text: 'HOST' }],
        tools: [{ name: 'alpha' }, { name: 'beta' }],
        context,
      }
    },
  }
  const handlers = new Map()
  const ctx = {
    service,
    get: (name) => (name === 'systemPrompt' ? service : undefined),
    on: (event, handler) => {
      handlers.set(event, handler)
      return () => handlers.delete(event)
    },
    fire: (event, argument) => handlers.get(event)?.(argument),
  }
  return ctx
}

test('端口(0.3)：挂在 waterfall 上，present 拿到宿主解析后的 assembly 与上下文', async () => {
  const ctx = fakeCtx()
  const seen = []
  const port = installPresentationPort(ctx, async (assembly, context) => {
    seen.push({ assembly, agent: context.agent, toolStep: context.toolStep })
    return { ...assembly, sections: [...assembly.sections, { name: 'ours', text: 'OURS' }] }
  }, { shape: TOOLS_SHAPE.REGISTRY })
  assert.equal(port.status().attached, true)
  assert.equal(port.mechanism, 'assemble-waterfall')
  const agent = { id: 'a1' }
  const toolStep = { declarations: [] }
  const out = await ctx.assemble({ agent, toolStep })
  assert.deepEqual(out.sections.map((section) => section.name), ['host', 'ours'])
  assert.equal(seen.length, 1)
  assert.equal(seen[0].agent, agent)
  assert.equal(seen[0].toolStep, toolStep)
  // 没有 agent 的组装（诊断/非 step）不该被投影。
  await ctx.assemble({})
  assert.equal(seen.length, 1)
})

test('端口(0.3)：投影抛错时返回宿主原文并记诊断（绝不让组装失败）', async () => {
  const ctx = fakeCtx()
  const diagnostics = []
  installPresentationPort(ctx, async () => { throw new Error('boom') }, { onDiagnostic: (event) => diagnostics.push(event), shape: TOOLS_SHAPE.REGISTRY })
  const out = await ctx.assemble({ agent: { id: 'a' } })
  assert.deepEqual(out.sections.map((section) => section.name), ['host'])
  assert.ok(diagnostics.some((event) => event.code === 'PRESENTATION_THREW'))
})

test('端口(0.3)：dispose 摘掉监听器，之后不再改动组装', async () => {
  const ctx = fakeCtx()
  let calls = 0
  const port = installPresentationPort(ctx, async (assembly) => { calls += 1; return { ...assembly, sections: [] } }, { shape: TOOLS_SHAPE.REGISTRY })
  assert.equal(ctx.listeners.size, 1)
  port.dispose()
  assert.equal(ctx.listeners.size, 0)
  const out = await ctx.assemble({ agent: { id: 'a' } })
  assert.deepEqual(out.sections.map((section) => section.name), ['host'])
  assert.equal(calls, 0)
  assert.equal(port.status().attached, false)
  port.dispose()
})

test('端口(0.2.2)：装饰 assemble 返回值，改完能在卸载后恢复原样', async () => {
  const fake = fakeServiceCtx()
  const port = installPresentationPort(fake, async (assembly) => ({
    ...assembly,
    tools: assembly.tools.filter((tool) => tool.name !== 'beta'),
  }), { shape: TOOLS_SHAPE.DEFINITIONS })
  assert.equal(port.mechanism, 'assemble-decorator')
  assert.equal(port.status().kind, 'assemble-decorator')
  assert.equal(port.status().attached, true)

  const withAgent = await fake.service.assemble({ agent: { id: 'a' } })
  assert.deepEqual(withAgent.tools.map((tool) => tool.name), ['alpha'], '未发现的工具必须从最终声明里消失')
  // 没有 agent 的组装（诊断/非 step）不该被投影。
  const withoutAgent = await fake.service.assemble({})
  assert.deepEqual(withoutAgent.tools.map((tool) => tool.name), ['alpha', 'beta'])

  port.dispose()
  assert.equal(port.status().attached, false)
  const restored = await fake.service.assemble({ agent: { id: 'a' } })
  assert.deepEqual(restored.tools.map((tool) => tool.name), ['alpha', 'beta'], '卸载必须恢复宿主原本的 assemble')
})

test('端口(0.2.2)：服务晚到时 rebind 能补上；HMR 换服务后旧装饰解绑、新服务被装饰', async () => {
  const first = fakeServiceCtx()
  const port = installPresentationPort(first, async (assembly) => ({ ...assembly, tools: [] }), { shape: TOOLS_SHAPE.DEFINITIONS })
  assert.equal(port.status().attached, true)

  // HMR：ctx.get('systemPrompt') 换成另一个实例，internal/service 通知到达后应重新绑定。
  const second = { async assemble() { return { sections: [], tools: [{ name: 'gamma' }] } } }
  first.get = (name) => (name === 'systemPrompt' ? second : undefined)
  first.fire('internal/service', 'systemPrompt')
  assert.equal(port.status().attached, true)
  const after = await second.assemble({ agent: { id: 'a' } })
  assert.deepEqual(after.tools, [], '新服务实例必须同样被投影')
  port.dispose()
})

test('端口：未知形状当场失败（不在未知代次上装作隐藏生效）', () => {
  assert.throws(() => installPresentationPort(fakeCtx(), async (assembly) => assembly), /无法识别宿主提示词接入点/)
  assert.throws(() => installPresentationPort({}, async (assembly) => assembly, { shape: TOOLS_SHAPE.UNKNOWN }), /无法识别宿主提示词接入点/)
})

test('端口(0.3)：ctx 没有 on() 时立刻失败（装一半比不装更坏）', () => {
  assert.throws(() => installPresentationPort({}, async (assembly) => assembly, { shape: TOOLS_SHAPE.REGISTRY }), /没有 on/)
})

test('真实 SystemPrompt：注册段与 waterfall 段都进入同一次组装的结果', async () => {
  // 真实服务的最小组成按腿给（依赖链是实测出来的，不是照抄完整宿主）：
  //   · 0.3：SystemPrompt 注入 `sessionProjections` ← 注册表注入 `sessionData` ← 持久化数据服务。
  //     `LlmRuntime` / `SessionStore` **不在**这条链上，此前挂着只是让夹具"看起来更像完整宿主"；
  //   · 0.2.2：SystemPrompt 没有声明注入，单装即可（那两个包在这一代也不存在）。
  const { default: SystemPrompt } = await import('@deepseek-ai/dsh-system-prompt')
  const ctx = new Context()
  if (HOST_LEG === '0.3') {
    const { default: PersistedSessionDataService } = await import('@deepseek-ai/dsh-session-data-persisted')
    const { default: SessionProjectionRegistry } = await import('@deepseek-ai/dsh-session-projection')
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
  }
  await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
  ctx.systemPrompt.section({ name: 'fixture:guidance', order: 100, interpolate: false, text: 'GUIDE' })
  let sawGuidance = false
  let port
  await ctx.plugin(Object.assign((inner) => {
    port = installPresentationPort(inner, async (assembly) => {
      sawGuidance = assembly.sections.some((section) => section.name === 'fixture:guidance' && section.text === 'GUIDE')
      return { ...assembly, sections: [...assembly.sections, { name: 'fixture:catalog', order: 999, interpolate: false, text: 'CATALOG' }] }
    }, {
      // 接入点跟着这一腿的真实形状：0.2.2 在 waterfall 里改 tools 是无声无效的，真实接入点是装饰返回值。
      shape: HOST_LEG === '0.3' ? TOOLS_SHAPE.REGISTRY : TOOLS_SHAPE.DEFINITIONS,
    })
  }, { inject: ['systemPrompt'] }))
  try {
    const assembly = await ctx.systemPrompt.assemble({ agent: { id: 'a' } })
    assert.equal(sawGuidance, true, 'present 必须看到注册段（它决定"宿主保留了我们的引导吗"）')
    const names = assembly.sections.map((section) => section.name)
    assert.ok(names.includes('fixture:guidance'))
    assert.ok(names.includes('fixture:catalog'))
  } finally {
    port.dispose()
    await ctx.fiber.dispose()
  }
})

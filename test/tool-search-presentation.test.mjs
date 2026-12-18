import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deferredOf, maskSection, presentAssembly, shouldDeferComputerUseGuidance, visibleTools } from '../lib/tool-search-presentation.js'

// 0.3：追加段必须带显式 order（宿主做严格 JSON 校验，undefined 会让整轮失败）。
const OPTIONS = { guidanceSection: 'tool-search:guidance', catalogSection: 'tool-search:catalog', capabilitySection: 'tool-search:capabilities', catalogOrder: 150, capabilityOrder: 145 }

function snapshot({
  mode = 'native',
  managed = ['mcp__srv__a', 'mcp__srv__b'],
  discovered = [],
  requireDiscovery = true,
  cuaGuidanceState = 'pending',
  activeDynamicSections = [],
  availableToolNames,
} = {}) {
  return {
    mode,
    config: { toolName: 'tool_search', requireDiscovery },
    view: { managed: new Map(managed.map((name) => [name, { name }])), catalog: new Map() },
    state: { discovered: new Map(discovered.map((name, index) => [name, index])) },
    cuaGuidanceState,
    activeDynamicSections,
    ...(availableToolNames === undefined ? {} : { availableToolNames }),
  }
}

const handlers = (overrides = {}) => ({
  catalogText: (current) => `catalog:${[...current.view.managed.keys()].join(',')}`,
  ...overrides,
})

const assembly = () => ({
  sections: [{ name: 'persona', text: 'x' }, { name: 'tool-search:guidance', text: 'deferred tools exist' }],
  contexts: [],
})

test('CUA section is deferred only when every available CUA entry is deferred and undiscovered', () => {
  const onlyProgramTool = snapshot({
    managed: ['cua_run_code'],
    availableToolNames: new Set(['cua_run_code']),
  })
  assert.equal(shouldDeferComputerUseGuidance(onlyProgramTool), true)

  assert.equal(shouldDeferComputerUseGuidance(snapshot({
    managed: ['cua_run_code'],
    availableToolNames: new Set(['cua', 'cua_run_code']),
  })), false, '另一个常驻 CUA 入口存在时保留完整说明')
  assert.equal(shouldDeferComputerUseGuidance(snapshot({
    managed: ['cua_run_code'],
    discovered: ['cua_run_code'],
    availableToolNames: new Set(['cua_run_code']),
  })), false, '工具发现后说明必须恢复')
  assert.equal(shouldDeferComputerUseGuidance(snapshot({
    managed: ['cua_run_code'],
    availableToolNames: new Set(['cua_run_code']),
    requireDiscovery: false,
  })), false, '关闭发现守卫时不得隐藏操作说明')
  assert.equal(shouldDeferComputerUseGuidance(snapshot({
    managed: ['cua_run_code'],
    availableToolNames: new Set(['cua_run_code']),
    cuaGuidanceState: 'loaded',
  })), false, '完整说明首次进入本会话后不再因 LRU 重复注入')
  assert.equal(shouldDeferComputerUseGuidance(snapshot({
    managed: ['cua_run_code'],
    availableToolNames: new Set(['cua_run_code']),
    cuaGuidanceState: 'unknown',
  })), false, '投影读取失败不得当作尚未加载而新加遮罩')
  assert.equal(shouldDeferComputerUseGuidance(snapshot({
    managed: ['mcp__srv__a'],
    availableToolNames: new Set(['mcp__srv__a']),
  })), false, '没有 CUA 入口时不触碰任何 section')
})

test('deferredOf / visibleTools / maskSection：三处共用同一条集合语义', () => {
  const managed = new Map([['a', {}], ['b', {}]])
  const discovered = new Map([['a', 1]])
  assert.deepEqual([...deferredOf(managed, discovered)], ['b'])
  assert.deepEqual(visibleTools([{ name: 'a' }, { name: 'b' }, { name: 'c' }], managed, discovered).map((tool) => tool.name), ['a', 'c'])
  // 没有该段时原样返回（零干预必须可观察）
  const sections = [{ name: 'persona', text: 'x' }]
  assert.equal(maskSection(sections, 'tool-search:guidance'), sections)
  const masked = maskSection([...sections, { name: 'tool-search:guidance', text: 'y' }], 'tool-search:guidance')
  assert.equal(masked[1].text, '')
  assert.equal(masked[0], sections[0], '其余段对象保持原引用')
})

test('presentAssembly: managed=∅ 只清空引导段，不追加目录', async () => {
  const input = assembly()
  const output = await presentAssembly(input, snapshot({ managed: [] }), handlers(), OPTIONS)
  assert.notEqual(output, input)
  assert.equal(output.sections.length, 2)
  assert.equal(output.sections.find((section) => section.name === 'tool-search:guidance').text, '')
  assert.equal(output.sections.some((section) => section.name === 'tool-search:catalog'), false)
})

test('presentAssembly: managed 非空时即使全部已发现也保留引导与目录', async () => {
  const input = assembly()
  const output = await presentAssembly(input, snapshot({
    discovered: ['mcp__srv__a', 'mcp__srv__b'],
    activeDynamicSections: ['tool-search:catalog'],
  }), handlers({
    capabilityText: (current) => `capabilities:${[...current.view.managed.keys()].join(',')}`,
  }), OPTIONS)
  assert.equal(output.sections.find((section) => section.name === 'tool-search:guidance').text, 'deferred tools exist')
  assert.equal(output.sections.find((section) => section.name === 'tool-search:catalog')?.text, 'catalog:mcp__srv__a,mcp__srv__b')
  assert.equal(output.sections.find((section) => section.name === 'tool-search:capabilities')?.text, 'capabilities:mcp__srv__a,mcp__srv__b')
})

test('presentAssembly: 目录段按全量受管集生成且不插值；工具声明一根手指都不碰', async () => {
  // 0.3：工具声明是 provider-owned（改这里无声无效）。所以即使入参里带了 tools，
  // 也必须原样带出去——"改不动"要在这一层就看得见。
  const input = { ...assembly(), tools: [{ name: 'Read' }, { name: 'mcp__srv__a' }] }
  const output = await presentAssembly(input, snapshot({ discovered: ['mcp__srv__a'] }), handlers(), OPTIONS)
  assert.equal(output.tools, input.tools, 'tools 必须原样带出（不是复制、不是过滤）')
  const catalog = output.sections.find((section) => section.name === 'tool-search:catalog')
  assert.equal(catalog.text, 'catalog:mcp__srv__a,mcp__srv__b')
  assert.equal(catalog.interpolate, false, '目录正文嵌第三方描述：不许插值')
  // 输入不被就地修改
  assert.equal(input.sections.length, 2)
})

test('presentAssembly: PTC 才裁 SDK；裁剪失败必须沿用原文', async () => {
  const input = { ...assembly(), sections: [...assembly().sections, { name: 'tools:sdk', text: 'sdk-full' }] }
  const calls = []
  const trim = async (current, sections) => {
    calls.push({
      managed: [...current.view.managed.keys()],
      discovered: [...current.state.discovered.keys()],
      activeDynamicSections: [...current.activeDynamicSections],
    })
    return sections.map((section) => (section.name === 'tools:sdk' ? { ...section, text: 'sdk-trimmed' } : section))
  }
  const native = await presentAssembly(input, snapshot({ mode: 'native' }), handlers({ trimSdk: trim }), OPTIONS)
  assert.equal(calls.length, 0, 'native 没有可裁的手册段，不许调裁剪')
  assert.equal(native.sections.find((section) => section.name === 'tools:sdk').text, 'sdk-full')

  const ptc = await presentAssembly(input, snapshot({
    mode: 'ptc',
    discovered: ['mcp__srv__a'],
    activeDynamicSections: ['tools:sdk:discovered:mcp__srv__a'],
  }), handlers({ trimSdk: trim }), OPTIONS)
  assert.deepEqual(calls, [{
    managed: ['mcp__srv__a', 'mcp__srv__b'],
    discovered: ['mcp__srv__a'],
    activeDynamicSections: ['tools:sdk:discovered:mcp__srv__a'],
  }], '裁剪必须拿到完整快照（managed / discovered / activeDynamicSections）')
  assert.equal(ptc.sections.find((section) => section.name === 'tools:sdk').text, 'sdk-trimmed')

  const failing = await presentAssembly(input, snapshot({ mode: 'ptc' }), handlers({
    trimSdk: () => { throw new Error('renderer exploded') },
  }), OPTIONS)
  assert.equal(failing.sections.find((section) => section.name === 'tools:sdk').text, 'sdk-full')
})

test('presentAssembly: 能力线索与名字目录使用同一快照，前置展示且不激活', async () => {
  const input = assembly()
  const snap = snapshot({ discovered: ['mcp__srv__a'] })
  const before = [...snap.state.discovered]
  let observed
  const output = await presentAssembly(input, snap, handlers({
    capabilityText: (current, sections) => {
      observed = { current, sections }
      return `capabilities:${[...current.view.managed.keys()].join(',')}`
    },
  }), { ...OPTIONS, capabilitySection: 'tool-search:capabilities' })
  const cue = output.sections.find((section) => section.name === 'tool-search:capabilities')
  assert.ok(cue, '有按需定义时应提供能力入口，而非只有名字')
  assert.equal(observed.current, snap, '不重读另一份策略/定义')
  assert.equal(observed.sections, input.sections)
  assert.equal(cue.text, 'capabilities:mcp__srv__a,mcp__srv__b')
  assert.equal(cue.interpolate, false)
  assert.ok(output.sections.indexOf(cue) < output.sections.findIndex((section) => section.name === OPTIONS.catalogSection))
  assert.deepEqual([...snap.state.discovered], before, '能力说明不是发现工具')
})

test('presentAssembly: 曾 active 的目录与线索在 managed=∅ 时发一次显式空文本撤回', async () => {
  const input = assembly()
  const first = await presentAssembly(input, snapshot({
    managed: [],
    activeDynamicSections: ['tool-search:capabilities', 'tool-search:catalog', 'tools:sdk:discovered:a'],
  }), handlers({ capabilityText: () => 'capabilities' }), OPTIONS)
  const guidance = first.sections.find((section) => section.name === 'tool-search:guidance')
  assert.equal(guidance.text, '', 'managed=∅ 时引导段置空')
  const catalog = first.sections.find((section) => section.name === 'tool-search:catalog')
  const capability = first.sections.find((section) => section.name === 'tool-search:capabilities')
  assert.ok(catalog, '曾提交过目录时必须显式撤回')
  assert.equal(catalog.text, '')
  assert.equal(catalog.interpolate, false)
  assert.equal(catalog.order, OPTIONS.catalogOrder)
  assert.ok(capability, '曾提交过能力线索时必须显式撤回')
  assert.equal(capability.text, '')
  assert.equal(capability.interpolate, false)
  assert.equal(capability.order, OPTIONS.capabilityOrder)

  const second = await presentAssembly(input, snapshot({ managed: [], activeDynamicSections: [] }), handlers(), OPTIONS)
  assert.equal(second.sections.some((section) => section.name === 'tool-search:catalog'), false, '撤回提交后不再重复发')
  assert.equal(second.sections.some((section) => section.name === 'tool-search:capabilities'), false)
  assert.equal(second.sections.find((section) => section.name === 'tool-search:guidance').text, '')
})

test('presentAssembly: managed 非空但能力线索为空时仅在曾 active 时显式撤回', async () => {
  const input = assembly()
  const emptyCapability = handlers({ capabilityText: () => '' })
  const active = await presentAssembly(input, snapshot({
    activeDynamicSections: ['tool-search:capabilities', 'tool-search:catalog'],
  }), emptyCapability, OPTIONS)
  const withdrawn = active.sections.find((section) => section.name === 'tool-search:capabilities')
  assert.ok(withdrawn, '能力线索从非空变为空时必须显式撤回')
  assert.equal(withdrawn.text, '')
  assert.equal(withdrawn.interpolate, false)
  const catalog = active.sections.find((section) => section.name === 'tool-search:catalog')
  assert.equal(catalog.text, 'catalog:mcp__srv__a,mcp__srv__b', '目录仍按 managed 稳定输出')
  assert.equal(active.sections.find((section) => section.name === 'tool-search:guidance').text, 'deferred tools exist')

  const inactive = await presentAssembly(input, snapshot({ activeDynamicSections: ['tool-search:catalog'] }), emptyCapability, OPTIONS)
  assert.equal(inactive.sections.some((section) => section.name === 'tool-search:capabilities'), false, '未 active 过就不再发送')
})

test('presentAssembly: assembly 没有 sections 时原样放行并报诊断', async () => {
  const input = { contexts: [] }
  const diagnostics = []
  const output = await presentAssembly(input, snapshot(), handlers(), { ...OPTIONS, onDiagnostic: (event) => diagnostics.push(event) })
  assert.equal(output, input)
  assert.deepEqual(diagnostics.map((event) => event.code), ['ASSEMBLY_WITHOUT_SECTIONS'])
})

test('presentAssembly: 非空 catalog/capabilities 带 replacement 空串，撤回时不设 replacement', async () => {
  const input = assembly()
  const output = await presentAssembly(input, snapshot({
    activeDynamicSections: ['tool-search:catalog'],
  }), handlers({ capabilityText: () => 'capabilities' }), OPTIONS)
  const catalog = output.sections.find((section) => section.name === 'tool-search:catalog')
  const capability = output.sections.find((section) => section.name === 'tool-search:capabilities')
  assert.equal(catalog.replacement, '', '非空目录段必须静默对齐，避免 0.3 宿主插入默认替换提示')
  assert.equal(capability.replacement, '', '非空能力线索段必须静默对齐')

  const withdrawn = await presentAssembly(input, snapshot({
    managed: [],
    activeDynamicSections: ['tool-search:capabilities', 'tool-search:catalog'],
  }), handlers({ capabilityText: () => 'capabilities' }), OPTIONS)
  for (const name of ['tool-search:catalog', 'tool-search:capabilities']) {
    const section = withdrawn.sections.find((entry) => entry.name === name)
    assert.equal(section.text, '', `${name} 必须显式撤回`)
    assert.equal('replacement' in section, false, `${name} 撤回时不得设置 replacement，由宿主写入默认撤回提示`)
  }
})

test('presentAssembly: PTC→Native 切换仍撤回残留的单工具 SDK 段', async () => {
  const input = {
    ...assembly(),
    sections: [...assembly().sections, { name: 'tools:sdk', text: 'sdk-full', order: 5000 }],
  }
  const output = await presentAssembly(input, snapshot({
    mode: 'native',
    activeDynamicSections: ['tools:sdk:discovered:mcp__srv__a'],
  }), handlers(), OPTIONS)
  const withdrawal = output.sections.find((section) => section.name === 'tools:sdk:discovered:mcp__srv__a')
  assert.ok(withdrawal, '从 PTC 切到 Native 后必须撤回旧单工具 SDK 段')
  assert.equal(withdrawal.text, '')
  assert.equal(withdrawal.interpolate, false)
  assert.equal(withdrawal.order, 5001)
  assert.equal(
    withdrawal.replacement,
    'The deferred PTC SDK binding for "mcp__srv__a" no longer applies outside PTC mode.',
  )
})

test('presentAssembly: PTC 跳过拆段、回退单段或 trimSdk 抛错时统一撤回残留单工具 SDK 段', async () => {
  const baseInput = () => ({
    ...assembly(),
    sections: [...assembly().sections, { name: 'tools:sdk', text: 'sdk-full', order: 5000 }],
  })
  const snap = snapshot({
    mode: 'ptc',
    discovered: ['mcp__srv__a'],
    activeDynamicSections: ['tools:sdk:discovered:mcp__srv__a'],
  })
  const cases = [
    ['跳过拆段', handlers()],
    ['回退单段', handlers({ trimSdk: async (_snapshot, sections) => sections })],
    ['拆段抛错', handlers({ trimSdk: async () => { throw new Error('split exploded') } })],
  ]
  for (const [label, caseHandlers] of cases) {
    const diagnostics = []
    const output = await presentAssembly(baseInput(), snap, caseHandlers, {
      ...OPTIONS,
      onDiagnostic: (event) => diagnostics.push(event),
    })
    const withdrawal = output.sections.find((section) => section.name === 'tools:sdk:discovered:mcp__srv__a')
    assert.ok(withdrawal, `${label} 时必须兜底撤回 active 中的单工具 SDK 段`)
    assert.equal(withdrawal.text, '', `${label} 撤回正文必须为空`)
    assert.equal(withdrawal.interpolate, false)
    assert.equal(withdrawal.order, 5001)
    assert.equal(
      withdrawal.replacement,
      'The SDK binding for "mcp__srv__a" is now included in the base tools:sdk section; call it directly.',
      `${label} 时未走拆段成功路径，已发现工具仍在基础段中，话术必须指向基础 tools:sdk`,
    )
    if (label === '拆段抛错') {
      assert.ok(diagnostics.some((event) => event.code === 'SDK_TRIM_THREW'), '抛错仍要记录诊断')
    }
  }
})

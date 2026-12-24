import { test } from 'node:test'
import assert from 'node:assert/strict'
// 渲染器按测试腿来自不同包（0.3 = registry-ptc，0.2.2 = executor-ptc）：静态 import 会在
// 另一条腿上让整个文件加载失败。解析失败时这个模块自己以清楚的消息抛错，不会退化成 undefined。
import { renderToolsSdk } from '../test-support/host-renderer.mjs'
import { legSkipReason } from '../test-support/host-leg.mjs'
import { RUN_CODE_TOOL } from '../lib/tool-search-host.js'
import { createSdkRenderer, trimSdkText } from '../lib/tool-search-sdk.js'
import * as sdk from '../lib/tool-search-sdk.js'
import { TOOLS_SHAPE } from '../lib/host-generation.js'
import * as dshTools from '@deepseek-ai/dsh-tools'

// SDK 手册裁剪（两代共有）：宿主标准 PTC root 用 `renderToolsSdk(bindings, programFormat)` 渲染
// `tools:sdk`；我们按"已发现集合"重渲染子集。绑定本身不动（W0 E6 实测）。
//
// 核心不变量：先用**同一个**渲染器把全集重渲染一遍，与宿主段文本逐字节比。相等才裁；
// 不等就用原文——它检测的是"输入或后处理不一致"，不是版本漂移。

const schema = (name, extra = {}) => ({
  name,
  description: `${name} does work`,
  parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
  output: { type: 'object', properties: { ok: { type: 'boolean' } } },
  ...extra,
})

const SCHEMAS = [schema('alpha'), schema('mcp__srv__tool_a'), schema('mcp__srv__tool_b')]
const hostText = (schemas) => renderToolsSdk(schemas)

test('trimSdkText: 正常裁剪——删掉的名字不在结果里，保留的还在', () => {
  const full = hostText(SCHEMAS)
  const result = trimSdkText({
    hostText: full,
    schemas: SCHEMAS,
    drop: new Set(['mcp__srv__tool_a']),
    render: renderToolsSdk,
  })
  assert.equal(result.ok, true, `裁剪失败：${result.reason}`)
  assert.equal(result.dropped, 1)
  assert.equal(result.text.includes('mcp__srv__tool_a'), false, '被延迟的工具不得出现在手册里')
  assert.ok(result.text.includes('mcp__srv__tool_b'), '未延迟的工具必须留在手册里')
  assert.ok(result.text.includes('alpha'))
  assert.ok(result.text.length < full.length, '裁剪后体积必须真的更小')
})

test('trimSdkText: 前提自检失败就退回原文（不猜、不发坏文本）', () => {
  const tampered = hostText(SCHEMAS).replace('alpha', 'alphx')
  const result = trimSdkText({
    hostText: tampered,
    schemas: SCHEMAS,
    drop: new Set(['mcp__srv__tool_a']),
    render: renderToolsSdk,
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'premise-mismatch')
  assert.equal(result.text, undefined, '失败时不得给出文本——调用方用自己的原文')
})

test('trimSdkText: 没有可删的就报 no-drop（不做无谓的替换）', () => {
  const result = trimSdkText({
    hostText: hostText(SCHEMAS),
    schemas: SCHEMAS,
    drop: new Set(['not-visible-here']),
    render: renderToolsSdk,
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'no-drop')
})

test('trimSdkText: 拿不到 schema 或渲染器抛错都只报错不抛', () => {
  assert.equal(trimSdkText({ hostText: 'x', schemas: [], drop: new Set(), render: renderToolsSdk }).reason, 'no-schemas')
  assert.equal(trimSdkText({ hostText: 'x', schemas: undefined, drop: new Set(), render: renderToolsSdk }).reason, 'no-schemas')
  assert.equal(trimSdkText({ hostText: 'x', schemas: SCHEMAS, drop: new Set(), render: () => { throw new Error('boom') } }).reason, 'render-threw')
  assert.equal(trimSdkText({ hostText: 'x', schemas: SCHEMAS, drop: new Set(), render: undefined }).reason, 'render-threw')
})

test('trimSdkText: programFormat 必须真被转发（否则自检必失败）', () => {
  // 宿主 `sdkSection` 传的是 `runtime.programFormat`。不转发就会重渲染成另一种文本 →
  // 自检失败 → **静默退化成不裁**。用"把格式写进文本"的渲染器把这个差别放大。
  const render = (schemas, programFormat) => `${programFormat}|${schemas.map((entry) => entry.name).join(',')}`
  const replHostText = render(SCHEMAS, 'repl')

  const forwarded = trimSdkText({
    hostText: replHostText,
    schemas: SCHEMAS,
    drop: new Set(['alpha']),
    render,
    programFormat: 'repl',
  })
  assert.equal(forwarded.ok, true, `转发 programFormat 后必须通过自检：${forwarded.reason}`)
  assert.equal(forwarded.text, 'repl|mcp__srv__tool_a,mcp__srv__tool_b')

  const notForwarded = trimSdkText({ hostText: replHostText, schemas: SCHEMAS, drop: new Set(['alpha']), render })
  assert.equal(notForwarded.ok, false)
  assert.equal(notForwarded.reason, 'premise-mismatch', '不转发就必须在自检红，而不是悄悄发一份别的文本')
})

test('trimSdkText: cachedFullText 命中跳过全集渲染，失配时不再重跑渲染', () => {
  const calls = []
  const render = (list, format) => {
    calls.push(list.map((entry) => entry.name))
    return renderToolsSdk(list, format)
  }
  const full = renderToolsSdk(SCHEMAS)
  const result = trimSdkText({
    hostText: full,
    schemas: SCHEMAS,
    drop: new Set(['mcp__srv__tool_a']),
    render,
    cachedFullText: full,
  })
  assert.equal(result.ok, true, `裁剪失败：${result.reason}`)
  assert.deepEqual(calls, [['alpha', 'mcp__srv__tool_b']], '命中缓存全集时只渲染裁剪后的 kept 子集')

  const before = calls.length
  const mismatch = trimSdkText({
    hostText: full,
    schemas: SCHEMAS,
    drop: new Set(['alpha']),
    render,
    cachedFullText: `${full}!`,
  })
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.reason, 'premise-mismatch')
  assert.equal(calls.length, before, '缓存全集不匹配时必须直接判 premise-mismatch，不再重跑渲染')
})

test('createSdkRenderer: 用宿主 loader 解析渲染器，并提供 render / typeOf', async () => {
  const seen = []
  const ctx = { loader: { import: async (name) => { seen.push(name); return { renderToolsSdk, jsonSchemaToTs: (node) => `T:${node?.type ?? 'none'}` } } } }
  // 形状来自装配期的代次识别（0.3 = registry）；渲染器模块名由它决定，不再静态导入。
  const sdk = createSdkRenderer(ctx, { shape: TOOLS_SHAPE.REGISTRY })
  await sdk.ready
  assert.deepEqual(seen, ['@deepseek-ai/dsh-tool-registry-ptc'])
  assert.equal(sdk.status().state, 'ready')
  assert.equal(sdk.status().source, 'host-loader')
  assert.equal(sdk.render(SCHEMAS), hostText(SCHEMAS))
  assert.equal(sdk.typeOf({ type: 'object' }), 'T:object')
})

test('createSdkRenderer: loader 缺席时 0.3 形状退回本包依赖并如实标源（不假装走了宿主）', { skip: legSkipReason('0.3', 'loader 缺席时 0.3 形状退回的是**本包 devDependency** `dsh-tool-registry-ptc`；0.2.2 这一代根本没有这个包，也没有这条回退（设计要求：0.2 形状不回退）') }, async () => {
  const sdk = createSdkRenderer({}, { shape: TOOLS_SHAPE.REGISTRY })
  await sdk.ready
  const status = sdk.status()
  assert.equal(status.state, 'ready')
  assert.equal(status.source, 'plugin-dependency')
  assert.ok(status.reason.includes('host loader'))
  assert.ok(sdk.render(SCHEMAS).length > 0)
})

test('createSdkRenderer: 渲染器入口缺失时报 unsupported，调用方据此跳过裁剪', async () => {
  const sdk = createSdkRenderer({ loader: { import: async () => ({}) } }, { shape: TOOLS_SHAPE.REGISTRY })
  await sdk.ready
  assert.equal(sdk.status().state, 'unsupported')
  assert.equal(sdk.render(SCHEMAS), undefined)
})

test('RUN_CODE_TOOL 与宿主导出一致（常量只准有一个真源）', () => {
  assert.equal(RUN_CODE_TOOL, dshTools.RUN_CODE_NAME)
})

// ── 单工具 SDK 拆段（0.3 PTC 增量段）──
//
// 宿主协议是 section 级 append-only：基础 `tools:sdk` 必须字节锁定，每个已发现受管工具
// 单独产出 `tools:sdk:discovered:<name>`，淘汰/断连/转常驻时显式发空文本撤回。

const SPLIT_SKIP = legSkipReason('0.3', '拆段依赖 0.3 宿主 registry-ptc 的 TS declaration merging 布局；0.2.2 保持单段 trimSdkText')

const splitSchema = (name, extra = {}) => ({
  name,
  description: `${name} does work`,
  parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  output: { type: 'object', properties: { ok: { type: 'boolean' } } },
  ...extra,
})

const managedMap = (names) => new Map(names.map((name) => [name, { name }]))
const discoveredMap = (names) => new Map(names.map((name, index) => [name, index + 1]))

test('extractSdkToolFragment: 从宿主单工具渲染里提取当前格式的独立段', { skip: SPLIT_SKIP }, () => {
  const single = renderToolsSdk([splitSchema('mcp__srv__a')], 'function-body')
  const fragment = sdk.extractSdkToolFragment(single)
  assert.equal(typeof fragment, 'string')
  if (single.includes('interface ToolArgsMap {')) {
    assert.ok(fragment.startsWith('interface ToolArgsMap {\n'), '片段必须以 ToolArgsMap 开头')
    assert.ok(fragment.includes('\n}\n\ninterface ToolOutputMap {\n'), '两个接口之间必须是固定锚点')
    assert.ok(fragment.endsWith('\n}'), '片段必须以 ToolOutputMap 的闭合行结束')
    assert.ok(fragment.includes('mcp__srv__a:'), '片段必须保留该工具的声明成员')
    assert.equal(fragment.includes('## Writing code for run_code'), false, '片段不得包含手册前言')
    assert.equal(fragment.includes('type JsonValue'), false, '片段不得包含公共类型前言')
    assert.equal(fragment.includes('declare const tools'), false, '片段不得包含 tools 声明')
    assert.equal(fragment.includes('type ToolName'), false, '片段不得包含 ToolName 尾标记')
  } else {
    assert.ok(fragment.startsWith('Available `run_code` tool `mcp__srv__a`:'), '片段从该工具标题开始')
    assert.match(fragment, /```ts\ntools\.mcp__srv__a: \(args:/)
    assert.equal(fragment.includes('declare class Image'), false, '片段不得包含公共类型前言')
    assert.equal(fragment.includes('Program-only SDK bindings:'), false, '片段不得包含手册前言')
  }
})

test('extractSdkToolFragment: 锚点缺失、空块或尾部标记不匹配都返回 undefined', () => {
  assert.equal(sdk.extractSdkToolFragment('no interfaces here'), undefined)
  assert.equal(sdk.extractSdkToolFragment(''), undefined)
  const valid = [
    'interface ToolArgsMap {',
    '  a: { text: string };',
    '}',
    '',
    'interface ToolOutputMap {',
    '  a: { ok?: boolean };',
    '}',
    '',
    'type ToolName = keyof ToolOutputMap',
    '',
  ].join('\n')
  assert.equal(typeof sdk.extractSdkToolFragment(valid), 'string')
  const emptyArgs = valid.replace('  a: { text: string };\n', '')
  assert.equal(sdk.extractSdkToolFragment(emptyArgs), undefined, '空 ToolArgsMap 必须拒绝')
  const emptyOutput = valid.replace('  a: { ok?: boolean };\n', '')
  assert.equal(sdk.extractSdkToolFragment(emptyOutput), undefined, '空 ToolOutputMap 必须拒绝')
  const missingTail = valid.replace('type ToolName = keyof ToolOutputMap\n', '')
  assert.equal(sdk.extractSdkToolFragment(missingTail), undefined, '尾锚点不匹配必须拒绝')
  const extraBetween = valid.replace('\n\ninterface ToolOutputMap {', '\n// altered\ninterface ToolOutputMap {')
  assert.equal(sdk.extractSdkToolFragment(extraBetween), undefined, '锚点之间的内容必须严格匹配')
})

test('renderDiscoveredSdkSection: 输出标题与 fenced ts 代码块', () => {
  const single = [
    'interface ToolArgsMap {',
    '  a: {};',
    '}',
    '',
    'interface ToolOutputMap {',
    '  a: {};',
    '}',
    '',
    'type ToolName = keyof ToolOutputMap',
  ].join('\n')
  const text = sdk.renderDiscoveredSdkSection('mcp__srv__a', single)
  assert.equal(text, [
    'Loaded deferred SDK binding for `mcp__srv__a` (extends `ToolArgsMap` and `ToolOutputMap` above):',
    '',
    '```ts',
    'interface ToolArgsMap {\n  a: {};\n}\n\ninterface ToolOutputMap {\n  a: {};\n}',
    '```',
  ].join('\n'))
  assert.equal(sdk.SDK_DISCOVERED_PREFIX, 'tools:sdk:discovered:')
})

test('discoveredSdkWithdrawalNotice: 四种撤回原因各自给出准确话术，默认指向 tool_search', () => {
  const name = 'mcp__srv__a'
  assert.equal(
    sdk.discoveredSdkWithdrawalNotice({ name, reason: 'evicted' }),
    'The deferred SDK binding for "mcp__srv__a" is no longer loaded; call tool_search to load it again before calling it.',
  )
  assert.equal(
    sdk.discoveredSdkWithdrawalNotice({ name, reason: 'evicted', toolName: 'find_tools' }),
    'The deferred SDK binding for "mcp__srv__a" is no longer loaded; call find_tools to load it again before calling it.',
  )
  assert.equal(
    sdk.discoveredSdkWithdrawalNotice({ name, reason: 'merged-to-base' }),
    'The SDK binding for "mcp__srv__a" is now included in the base tools:sdk section; call it directly.',
  )
  assert.equal(
    sdk.discoveredSdkWithdrawalNotice({ name, reason: 'removed' }),
    'The deferred SDK binding for "mcp__srv__a" is no longer available in this session.',
  )
  assert.equal(
    sdk.discoveredSdkWithdrawalNotice({ name, reason: 'non-ptc' }),
    'The deferred PTC SDK binding for "mcp__srv__a" no longer applies outside PTC mode.',
  )
})

test('withdrawStaleDiscoveredSdkSections: 差集补撤按原因与顺序生成，幂等且无命中时零分配', () => {
  const sections = [
    { name: 'tools:sdk', order: 5000, text: 'base' },
    { name: 'tools:sdk:discovered:kept', order: 5001, text: 'live' },
  ]
  const context = {
    mode: 'ptc',
    requireDiscovery: true,
    splitActive: true,
    managed: new Map([['evicted', {}]]),
    availableNames: new Set(['kept', 'evicted', 'resident']),
    toolName: 'find_tools',
    sdkOrder: 5000,
  }
  assert.equal(
    sdk.withdrawStaleDiscoveredSdkSections(sections, ['tool-search:catalog'], context),
    sections,
    '没有 tools:sdk:discovered:* 活跃段时必须返回原引用',
  )
  const active = [
    'tools:sdk:discovered:resident',
    'tools:sdk:discovered:evicted',
    'tools:sdk:discovered:gone',
    'tools:sdk:discovered:kept',
    'tool-search:catalog',
  ]
  const result = sdk.withdrawStaleDiscoveredSdkSections(sections, active, context)
  assert.notEqual(result, sections)
  const withdrawals = result.slice(sections.length)
  assert.deepEqual(withdrawals.map((section) => section.name), [
    'tools:sdk:discovered:evicted',
    'tools:sdk:discovered:gone',
    'tools:sdk:discovered:resident',
  ])
  assert.deepEqual(withdrawals.map((section) => section.replacement), [
    'The deferred SDK binding for "evicted" is no longer loaded; call find_tools to load it again before calling it.',
    'The deferred SDK binding for "gone" is no longer available in this session.',
    'The SDK binding for "resident" is now included in the base tools:sdk section; call it directly.',
  ])
  for (const section of withdrawals) {
    assert.equal(section.text, '')
    assert.equal(section.interpolate, false)
    assert.equal(section.order, 5001)
  }
  const idempotent = sdk.withdrawStaleDiscoveredSdkSections(result, active, context)
  assert.equal(idempotent, result, '存活段与已构造撤回段都在场时必须返回原引用（幂等零分配）')

  const native = sdk.withdrawStaleDiscoveredSdkSections(sections, ['tools:sdk:discovered:evicted'], {
    ...context,
    mode: 'native',
  })
  assert.equal(
    native.at(-1).replacement,
    'The deferred PTC SDK binding for "evicted" no longer applies outside PTC mode.',
  )

  const noOrderContext = { ...context, sdkOrder: undefined }
  const orderedBySection = sdk.withdrawStaleDiscoveredSdkSections(
    [{ name: 'tools:sdk', order: 6000, text: 'base' }],
    ['tools:sdk:discovered:evicted'],
    noOrderContext,
  )
  assert.equal(orderedBySection.at(-1).order, 6001, '未显式给 sdkOrder 时必须紧随 tools:sdk 段的 order')
  const defaultOrder = sdk.withdrawStaleDiscoveredSdkSections(
    [{ name: 'persona', text: 'x' }],
    ['tools:sdk:discovered:evicted'],
    noOrderContext,
  )
  assert.equal(defaultOrder.at(-1).order, 5001, '既无 sdkOrder 也无 tools:sdk 段时回退 5001')
})

test('splitSdkSections: 基础段不含受管工具，每个已发现受管工具独立成段', { skip: SPLIT_SKIP }, () => {
  const schemas = [
    splitSchema('resident_probe'),
    splitSchema('tool_search'),
    splitSchema('mcp__srv__alpha'),
    splitSchema('mcp__srv__beta'),
    splitSchema('mcp__srv__gamma'),
  ]
  const managed = managedMap(['mcp__srv__alpha', 'mcp__srv__beta', 'mcp__srv__gamma'])
  const discovered = discoveredMap(['mcp__srv__alpha', 'mcp__srv__beta'])
  const hostText = renderToolsSdk(schemas, 'function-body')
  const result = sdk.splitSdkSections({
    hostText,
    schemas,
    managed,
    discovered,
    activeSections: [],
    render: renderToolsSdk,
    programFormat: 'function-body',
    sdkOrder: 5000,
    toolName: 'tool_search',
  })
  assert.equal(result.ok, true, `拆段失败：${result.reason}`)
  assert.equal(result.baseText, renderToolsSdk(schemas.filter((entry) => !managed.has(entry.name)), 'function-body'),
    '基础段必须逐字节等于宿主渲染的非受管子集')
  assert.equal(result.baseText.includes('mcp__srv__alpha'), false)
  assert.equal(result.baseText.includes('resident_probe'), true)
  assert.equal(result.baseText.includes('tool_search'), true)
  assert.deepEqual(result.sections.map((section) => section.name), [
    'tools:sdk:discovered:mcp__srv__alpha',
    'tools:sdk:discovered:mcp__srv__beta',
  ])
  for (const section of result.sections) {
    assert.equal(section.order, 5001)
    assert.equal(section.interpolate, false)
    assert.equal(section.replacement, '')
    const toolName = section.name.slice('tools:sdk:discovered:'.length)
    if (section.text.includes('interface ToolArgsMap {')) {
      assert.ok(section.text.includes('interface ToolOutputMap {'))
    } else {
      assert.ok(section.text.includes(`Available \`run_code\` tool \`${toolName}\`:`))
      assert.match(section.text, /```ts\ntools(?:\.|\[)/)
    }
    assert.equal(section.text.includes('mcp__srv__gamma'), false, '未发现的受管工具不得出现在任何段')
  }
  assert.equal(result.sections[0].text.includes('mcp__srv__beta'), false, '单工具段不得串入其它工具')
  assert.equal(result.sections[1].text.includes('mcp__srv__alpha'), false, '单工具段不得串入其它工具')
})

test('splitSdkSections: 特殊名称、Image 返回类型与含注释终止符的描述完整保留', { skip: SPLIT_SKIP }, () => {
  const schemas = [
    splitSchema('resident_probe'),
    splitSchema('my-tool', { description: 'Closes a comment */ inside prose.' }),
    splitSchema('mcp__srv__a'),
    splitSchema('read_image', { output: { type: 'object', properties: { path: { type: 'string' } } } }),
    splitSchema('cua', { output: { type: 'object', properties: { ok: { type: 'boolean' } } } }),
  ]
  const names = ['my-tool', 'mcp__srv__a', 'read_image', 'cua']
  const managed = managedMap(names)
  const result = sdk.splitSdkSections({
    hostText: renderToolsSdk(schemas, 'function-body'),
    schemas,
    managed,
    discovered: discoveredMap(names),
    activeSections: [],
    render: renderToolsSdk,
    programFormat: 'function-body',
    toolName: 'tool_search',
  })
  assert.equal(result.ok, true, `拆段失败：${result.reason}`)
  const byName = new Map(result.sections.map((section) => [section.name, section.text]))
  const myTool = byName.get('tools:sdk:discovered:my-tool')
  const sectioned = !renderToolsSdk(schemas, 'function-body').includes('interface ToolArgsMap {')
  assert.ok(sectioned ? myTool.includes('tools["my-tool"]') : myTool.includes('"my-tool":'),
    '非标识符名字必须保留当前宿主的带引号访问形式')
  assert.ok(myTool.includes('*/'), '描述中的原文必须保留')
  if (sectioned) assert.equal(myTool.includes('*\\/'), false, '0.4 不再把描述嵌进 JSDoc')
  else assert.ok(myTool.includes('*\\/'), '0.3 JSDoc 的宿主转义形式不得被破坏')
  assert.equal(myTool.includes('mcp__srv__a'), false)
  if (sectioned) {
    assert.ok(byName.get('tools:sdk:discovered:read_image').includes('Promise<Image>'), 'read_image 返回类型必须是 Image')
    assert.match(byName.get('tools:sdk:discovered:cua'), /Promise<Image \| /, 'cua 返回类型必须保留 Image 联合')
    assert.ok(byName.get('tools:sdk:discovered:mcp__srv__a').includes('tools.mcp__srv__a:'))
  } else {
    assert.ok(byName.get('tools:sdk:discovered:read_image').includes(': Image;'), 'read_image 返回类型必须是 Image')
    assert.match(byName.get('tools:sdk:discovered:cua'), /: Image \| /, 'cua 返回类型必须保留 Image 联合')
    assert.ok(byName.get('tools:sdk:discovered:mcp__srv__a').includes('mcp__srv__a:'))
  }
  assert.equal(result.sections.every((section) => section.order === 5001), true, '未给 sdkOrder 时默认紧随基础段')
  if (sectioned) {
    assert.equal(result.baseText.includes('Available `run_code` tool `my-tool`'), false)
    assert.equal(result.baseText.includes('Available `run_code` tool `read_image`'), false)
  } else {
    assert.equal(result.baseText.includes('"my-tool":'), false)
    assert.equal(result.baseText.includes('read_image:'), false)
  }
})

test('splitSdkSections: 淘汰/断连/转常驻时按原因生成撤回段', { skip: SPLIT_SKIP }, () => {
  const schemas = [splitSchema('resident_probe'), splitSchema('kept'), splitSchema('evicted')]
  const managed = managedMap(['kept', 'evicted'])
  const discovered = discoveredMap(['kept', 'resident_probe'])
  const activeSections = [
    'tools:sdk:discovered:kept',
    'tools:sdk:discovered:gone',
    'tools:sdk:discovered:resident_probe',
    'tools:sdk:discovered:evicted',
    'tool-search:catalog',
  ]
  const result = sdk.splitSdkSections({
    hostText: renderToolsSdk(schemas, 'function-body'),
    schemas,
    managed,
    discovered,
    activeSections,
    render: renderToolsSdk,
    programFormat: 'function-body',
    sdkOrder: 5000,
    toolName: 'tool_search',
  })
  assert.equal(result.ok, true, `拆段失败：${result.reason}`)
  const byName = new Map(result.sections.map((section) => [section.name, section]))
  const kept = byName.get('tools:sdk:discovered:kept')?.text ?? ''
  assert.ok(
    kept.includes('interface ToolArgsMap {') || kept.includes('Available `run_code` tool `kept`:'),
    '存活工具段必须包含当前宿主的完整声明',
  )
  const expectedReplacements = {
    gone: 'The deferred SDK binding for "gone" is no longer available in this session.',
    resident_probe: 'The SDK binding for "resident_probe" is now included in the base tools:sdk section; call it directly.',
    evicted: 'The deferred SDK binding for "evicted" is no longer loaded; call tool_search to load it again before calling it.',
  }
  for (const [withdrawn, replacement] of Object.entries(expectedReplacements)) {
    const section = byName.get(`tools:sdk:discovered:${withdrawn}`)
    assert.ok(section, `${withdrawn} 必须生成撤回段`)
    assert.equal(section.text, '')
    assert.equal(section.interpolate, false)
    assert.equal(section.order, 5001)
    assert.equal(section.replacement, replacement)
  }
  assert.equal([...byName.keys()].some((name) => name === 'tool-search:catalog'), false, '非 SDK 动态段不归拆段处理')
})

test('splitSdkSections: managed 为空时基础段移除搜索入口，并撤回残留的已发现工具段', { skip: SPLIT_SKIP }, () => {
  const schemas = [splitSchema('resident_probe'), splitSchema('tool_search'), splitSchema('mcp__srv__a')]
  const hostText = renderToolsSdk(schemas, 'function-body')
  const result = sdk.splitSdkSections({
    hostText,
    schemas,
    managed: new Map(),
    discovered: discoveredMap(['mcp__srv__a']),
    activeSections: ['tools:sdk:discovered:mcp__srv__a'],
    render: renderToolsSdk,
    programFormat: 'function-body',
    toolName: 'tool_search',
  })
  assert.equal(result.ok, true, `拆段失败：${result.reason}`)
  assert.equal(result.baseText, renderToolsSdk(schemas.filter((entry) => entry.name !== 'tool_search'), 'function-body'))
  assert.equal(result.baseText.includes('tool_search'), false, 'managed 为空时手册必须移除搜索入口')
  assert.equal(result.baseText.includes('mcp__srv__a'), true, '关闭 defer 后工具恢复为常驻绑定')
  const withdrawal = result.sections.find((section) => section.name === 'tools:sdk:discovered:mcp__srv__a')
  assert.ok(withdrawal)
  assert.equal(withdrawal.text, '')
  assert.equal(
    withdrawal.replacement,
    'The SDK binding for "mcp__srv__a" is now included in the base tools:sdk section; call it directly.',
  )

  const noSearch = sdk.splitSdkSections({
    hostText: renderToolsSdk([splitSchema('resident_probe')], 'function-body'),
    schemas: [splitSchema('resident_probe')],
    managed: new Map(),
    discovered: new Map(),
    activeSections: [],
    render: renderToolsSdk,
    programFormat: 'function-body',
    toolName: 'tool_search',
  })
  assert.equal(noSearch.ok, true, '搜索入口不在 schemas 时不应失败')
  assert.equal(noSearch.baseText, renderToolsSdk([splitSchema('resident_probe')], 'function-body'))
  assert.deepEqual(noSearch.sections, [])
})

test('splitSdkSections: 前提自检失败/无 schema/渲染抛错返回对应原因', () => {
  const schemas = [splitSchema('a'), splitSchema('b')]
  const render = (list, format) => `render:${format}:${list.map((entry) => entry.name).join(',')}`
  const hostText = render(schemas, 'function-body')
  const base = {
    schemas,
    managed: managedMap(['b']),
    discovered: discoveredMap(['b']),
    activeSections: [],
    render,
    programFormat: 'function-body',
    toolName: 'tool_search',
  }
  assert.equal(sdk.splitSdkSections({ ...base, hostText: `${hostText}!` }).reason, 'premise-mismatch')
  assert.equal(sdk.splitSdkSections({ ...base, hostText }).reason, 'split-unsupported',
    '前提通过但单工具输出不符合 0.3 布局时必须报告 split-unsupported')
  assert.equal(sdk.splitSdkSections({ ...base, schemas: [], hostText }).reason, 'no-schemas')
  assert.equal(sdk.splitSdkSections({ ...base, hostText, render: () => { throw new Error('boom') } }).reason, 'render-threw')
  assert.equal(sdk.splitSdkSections({ ...base, hostText, render: undefined }).reason, 'render-threw')
})

test('splitSdkSections: 非 TS / Python / 异构渲染器返回 split-unsupported，且 programFormat 被转发', () => {
  const schemas = [splitSchema('a'), splitSchema('b')]
  const seen = []
  const render = (list, format) => {
    seen.push({ names: list.map((entry) => entry.name), format })
    if (format === 'python') return `# python ${list.map((entry) => entry.name).join(',')}`
    if (list.length === 1) return 'interface ToolArgsMap {}\n\ninterface ToolOutputMap {}\n'
    return `ts:${list.map((entry) => entry.name).join(',')}`
  }
  const result = sdk.splitSdkSections({
    hostText: render(schemas, 'python'),
    schemas,
    managed: managedMap(['b']),
    discovered: discoveredMap(['b']),
    activeSections: [],
    render,
    programFormat: 'python',
    toolName: 'tool_search',
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'split-unsupported')
  assert.ok(seen.every((entry) => entry.format === 'python'), '所有渲染调用都必须转发 programFormat')
  const weird = sdk.splitSdkSections({
    hostText: render(schemas, 'function-body'),
    schemas,
    managed: managedMap(['b']),
    discovered: discoveredMap(['b']),
    activeSections: [],
    render,
    programFormat: 'function-body',
    toolName: 'tool_search',
  })
  assert.equal(weird.ok, false)
  assert.equal(weird.reason, 'split-unsupported')
})

test('splitSdkSections: cachedBase 命中跳过全集/基础渲染，renderDiscovered 接管单工具段', { skip: SPLIT_SKIP }, () => {
  const schemas = [splitSchema('resident_probe'), splitSchema('mcp__srv__kept')]
  const managed = managedMap(['mcp__srv__kept'])
  const discovered = discoveredMap(['mcp__srv__kept'])
  const programFormat = 'function-body'
  const hostText = renderToolsSdk(schemas, programFormat)
  const baseText = renderToolsSdk(schemas.filter((entry) => !managed.has(entry.name)), programFormat)
  const calls = []
  const render = (list, format) => {
    calls.push(list.map((entry) => entry.name))
    return renderToolsSdk(list, format)
  }
  const seen = []
  const result = sdk.splitSdkSections({
    hostText,
    schemas,
    managed,
    discovered,
    activeSections: [],
    render,
    programFormat,
    sdkOrder: 5000,
    toolName: 'tool_search',
    cachedBase: { fullText: hostText, baseText },
    renderDiscovered: (name) => {
      seen.push(name)
      return `SECTION:${name}`
    },
  })
  assert.equal(result.ok, true, `拆段失败：${result.reason}`)
  assert.equal(result.baseText, baseText)
  assert.deepEqual(calls, [], 'cachedBase 命中且单工具由钩子提供时不得重跑宿主渲染')
  assert.deepEqual(seen, ['mcp__srv__kept'])
  assert.equal(
    result.sections.find((section) => section.name === 'tools:sdk:discovered:mcp__srv__kept').text,
    'SECTION:mcp__srv__kept',
  )

  const mismatch = sdk.splitSdkSections({
    hostText,
    schemas,
    managed,
    discovered,
    activeSections: [],
    render,
    programFormat,
    sdkOrder: 5000,
    toolName: 'tool_search',
    cachedBase: { fullText: `${hostText}!`, baseText },
    renderDiscovered: () => 'unused',
  })
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.reason, 'premise-mismatch')
  assert.deepEqual(calls, [], '缓存原文不匹配时直接判 premise-mismatch，不再重跑全集渲染')

  const unsupported = sdk.splitSdkSections({
    hostText,
    schemas,
    managed,
    discovered,
    activeSections: [],
    render,
    programFormat,
    sdkOrder: 5000,
    toolName: 'tool_search',
    cachedBase: { fullText: hostText, baseText },
    renderDiscovered: () => null,
  })
  assert.equal(unsupported.ok, false)
  assert.equal(unsupported.reason, 'split-unsupported')
  assert.deepEqual(calls, [], '单工具钩子返回 null 时不得回退重跑宿主渲染')
})

test('splitSdkSections: 前提失配与拆段失败返回规范化文本供缓存回填', { skip: SPLIT_SKIP }, () => {
  const schemas = [splitSchema('resident_probe'), splitSchema('mcp__srv__kept')]
  const managed = managedMap(['mcp__srv__kept'])
  const discovered = discoveredMap(['mcp__srv__kept'])
  const programFormat = 'function-body'
  const canonicalFull = renderToolsSdk(schemas, programFormat)
  const canonicalBase = renderToolsSdk([schemas[0]], programFormat)

  const mismatch = sdk.splitSdkSections({
    hostText: `${canonicalFull}!`,
    schemas,
    managed,
    discovered,
    activeSections: [],
    render: renderToolsSdk,
    programFormat,
    sdkOrder: 5000,
    toolName: 'tool_search',
  })
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.reason, 'premise-mismatch')
  assert.equal(mismatch.fullText, canonicalFull, '前提失配必须带回规范化全集供缓存回填')
  assert.equal(mismatch.baseText, canonicalBase, '前提失配时同时带回基础段供缓存回填')

  if (canonicalFull.includes('Available `run_code` tool `resident_probe`:')) {
    const unsupported = sdk.splitSdkSections({
      hostText: canonicalFull,
      schemas,
      managed,
      discovered,
      activeSections: [],
      render: (list, format) => (
        list.length === 1 && list[0]?.name === 'mcp__srv__kept'
          ? '# unsupported single tool'
          : renderToolsSdk(list, format)
      ),
      programFormat,
      sdkOrder: 5000,
      toolName: 'tool_search',
    })
    assert.equal(unsupported.ok, true, '0.4 直接从权威原文拆段，不需要单工具重渲染')
    assert.equal(unsupported.baseText, canonicalBase)
  } else {
    const unsupported = sdk.splitSdkSections({
      hostText: canonicalFull,
      schemas,
      managed,
      discovered,
      activeSections: [],
      render: (list, format) => (
        list.length === 1 && list[0]?.name === 'mcp__srv__kept'
          ? '# unsupported single tool'
          : renderToolsSdk(list, format)
      ),
      programFormat,
      sdkOrder: 5000,
      toolName: 'tool_search',
    })
    assert.equal(unsupported.ok, false)
    assert.equal(unsupported.reason, 'split-unsupported')
    assert.equal(unsupported.fullText, canonicalFull)
    assert.equal(unsupported.baseText, canonicalBase)
  }
})

test('splitSdkSections: 0.4 的逐工具 fenced 布局无需 declaration maps 也能拆段', () => {
  const render04 = (list, programFormat = 'function-body') => {
    const preamble = [
      '```ts',
      'declare class Image { private constructor(); }',
      'declare function inspect(...values: unknown[]): void;',
      '```',
    ].join('\n')
    const sections = [...list]
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((entry) => [
        `Available \`run_code\` tool \`${entry.name}\`:`,
        '',
        entry.description,
        '```ts',
        `tools.${entry.name}: (args: { text: string }) => Promise<{ ok?: boolean }>`,
        '```',
      ].join('\n'))
    return [`render:${programFormat}`, preamble, ...sections].join('\n\n')
  }
  const schemas = [
    splitSchema('resident_probe'),
    splitSchema('mcp__srv__alpha'),
  ]
  const managed = managedMap(['mcp__srv__alpha'])
  const discovered = discoveredMap(['mcp__srv__alpha'])
  const result = sdk.splitSdkSections({
    hostText: render04(schemas),
    schemas,
    managed,
    discovered,
    activeSections: [],
    render: render04,
    programFormat: 'function-body',
    sdkOrder: 5000,
    toolName: 'tool_search',
  })
  assert.equal(result.ok, true, `0.4 布局拆段失败：${result.reason}`)
  assert.equal(result.baseText, render04(schemas.filter((entry) => !managed.has(entry.name))))
  const section = result.sections.find((entry) => entry.name === 'tools:sdk:discovered:mcp__srv__alpha')
  assert.ok(section)
  assert.match(section.text, /Loaded deferred SDK binding for `mcp__srv__alpha`/)
  assert.match(section.text, /Available `run_code` tool `mcp__srv__alpha`:/)
  assert.match(section.text, /tools\.mcp__srv__alpha: \(args:/)
  assert.equal(section.text.includes('resident_probe'), false)
  assert.equal(section.text.includes('interface ToolArgsMap'), false)
})

test('parseSectionedSdk: 按宿主排序拆出 preface、section 与真实签名', () => {
  const schemas = [
    splitSchema('mcp__srv__tool-b'),
    splitSchema('alpha'),
  ]
  const text = [
    'Program-only SDK bindings:',
    '',
    '```ts',
    'type JsonValue = unknown',
    '```',
    '',
    'Available `run_code` tool `alpha`:',
    '',
    'alpha does work',
    '```ts',
    'tools.alpha: (args: { q: string }) => Promise<{ ok?: boolean }>',
    '```',
    '',
    'Available `run_code` tool `mcp__srv__tool-b`:',
    '',
    'mcp__srv__tool-b does work',
    '```ts',
    'tools["mcp__srv__tool-b"]: (args: { q: string }) => Promise<{ ok?: boolean }>',
    '```',
  ].join('\n')
  const parsed = sdk.parseSectionedSdk(text, schemas)
  assert.ok(parsed)
  assert.equal(parsed.preamble, 'Program-only SDK bindings:\n\n```ts\ntype JsonValue = unknown\n```')
  assert.deepEqual([...parsed.sections.keys()], ['alpha', 'mcp__srv__tool-b'])
  assert.equal(parsed.signatures.get('alpha'), '(args: { q: string }) => Promise<{ ok?: boolean }>')
  assert.equal(parsed.signatures.get('mcp__srv__tool-b'), '(args: { q: string }) => Promise<{ ok?: boolean }>')
  assert.equal(
    sdk.parseSectionedSdk(text.replace('tool `alpha`', 'tool `beta`'), schemas),
    undefined,
    'heading 与 schema 顺序不一致必须拒绝，不能把签名挂错工具',
  )
})

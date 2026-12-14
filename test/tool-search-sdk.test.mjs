import { test } from 'node:test'
import assert from 'node:assert/strict'
// 渲染器按测试腿来自不同包（0.3 = registry-ptc，0.2.2 = executor-ptc）：静态 import 会在
// 另一条腿上让整个文件加载失败。解析失败时这个模块自己以清楚的消息抛错，不会退化成 undefined。
import { renderToolsSdk } from '../test-support/host-renderer.mjs'
import { legSkipReason } from '../test-support/host-leg.mjs'
import { RUN_CODE_TOOL } from '../lib/tool-search-host.js'
import { createSdkRenderer, trimSdkText } from '../lib/tool-search-sdk.js'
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

test('createSdkRenderer: 0.2 形状解析 0.2 的渲染器包，并按会话语言选函数', async () => {
  const seen = []
  const module = {
    renderToolsSdk: () => 'ts-handbook',
    renderToolsSdkPy: () => 'py-handbook',
    jsonSchemaToTs: () => 'TsType',
    jsonSchemaToPy: () => 'PyType',
  }
  const sdk = createSdkRenderer({ loader: { import: async (name) => { seen.push(name); return module } } }, { shape: TOOLS_SHAPE.DEFINITIONS })
  await sdk.ready
  assert.deepEqual(seen, ['@deepseek-ai/dsh-tool-executor-ptc'], '0.2 的 PTC 包里没有 registry 这个名字')
  assert.equal(sdk.render([], undefined, 'python'), 'py-handbook')
  assert.equal(sdk.render([], undefined, 'typescript'), 'ts-handbook')
  assert.equal(sdk.typeOf({ type: 'object' }, 'python'), 'PyType')
  assert.deepEqual(sdk.status().languages, ['typescript', 'python'], '旧语言行为不许静默删掉')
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

test('createSdkRenderer: 0.2 形状在 loader 缺席时明确 unsupported（本包没有那两份渲染器）', async () => {
  const sdk = createSdkRenderer({}, { shape: TOOLS_SHAPE.DEFINITIONS })
  await sdk.ready
  assert.equal(sdk.status().state, 'unsupported')
  assert.equal(sdk.render(SCHEMAS), undefined)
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

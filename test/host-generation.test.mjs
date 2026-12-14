// 代次识别的契约：判据是**公开能力集合**，不是版本号。
//
// 两条受支持的真实形状各来自一个真实安装树（0.2.2-rc.5 / 0.3.0-rc.1 的 `dsh-tools`），
// 所以这里用"该代真实存在的成员"构造夹具——成员名写错，这条会红。
//
// 0.2.1 那一代（`presentAs`/`modeFor`/`sdkSchemas`）已随支持窗口收窄退出承诺，但它**仍在
// 夹具里**：它的作用从"第三个受支持形状"变成"必须被明确拒绝的旧宿主"——一台真机上的 0.2.1
// 会走进这个分支，报错要说得清是这个原因，而不是一句"无法识别"。
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  HOST_GENERATION,
  TOOLS_SHAPE,
  detectHostGeneration,
  detectToolsShape,
  nativeHidingOf,
  ptcRendererModules,
  requireHostGeneration,
} from '../lib/host-generation.js'

const service = (...names) => Object.fromEntries(names.map((name) => [name, () => undefined]))

// 0.3.0-rc.1：getAll + setRoot + include，没有 definitions/resolve/schemas
const tools03 = service('get', 'getAll', 'register', 'restrict', 'guard', 'setRoot', 'include')
// 0.2.2-rc.5：definitions + resolve + schemas，没有 getAll
const tools022 = service('get', 'definitions', 'resolve', 'schemas', 'register', 'restrict', 'guard')
// 0.2.1-rc.5：presentAs + modeFor + sdkSchemas（0.2.2 已删除）——**不在支持窗口内**
const tools021 = { ...service('get', 'schemas', 'register', 'guard'), presentAs: () => undefined, modeFor: () => 'native', sdkSchemas: () => [] }

test('detectToolsShape：两个受支持形状各自识别，且各映射到一个宿主代次', () => {
  const modern = detectToolsShape(tools03)
  assert.equal(modern.shape, TOOLS_SHAPE.REGISTRY)
  assert.equal(modern.generation, HOST_GENERATION.DSH_03)
  assert.equal(modern.members.definitions, false, '0.3 没有 definitions')

  const definitions = detectToolsShape(tools022)
  assert.equal(definitions.shape, TOOLS_SHAPE.DEFINITIONS)
  assert.equal(definitions.generation, HOST_GENERATION.DSH_02)
})

test('0.2.1 的呈现面被明确拒绝，而不是被当成某个受支持形状', () => {
  // 支持窗口是 >=0.2.2-rc.4：那一代没有 definitions/resolve/schemas，所以既不匹配 registry
  // 也不匹配 definitions。旧实现在这里给出第三种形状 `presentation`，于是整个包里背着三代
  // 互斥的适配代码，而没有任何受支持腿会跑到它。
  const legacy = detectToolsShape(tools021)
  assert.equal(legacy.shape, TOOLS_SHAPE.UNKNOWN)
  assert.equal(legacy.generation, HOST_GENERATION.UNKNOWN)
  // 报错必须点名原因与出路：用户看到的是"为什么我的 0.2.1 装不上了"。
  assert.match(legacy.reason, /0\.2\.1/)
  assert.match(legacy.reason, /1\.16\.4/)
  // 成员快照仍如实记录看到的面（诊断用），只是它不再换来一个"受支持"的判定。
  assert.equal(legacy.members.presentAs, true)
  assert.equal(legacy.members.definitions, false)
})

test('detectToolsShape：识别不出或多个形状并存时都报 unknown，绝不猜一个', () => {
  const empty = detectToolsShape(service('get', 'register'))
  assert.equal(empty.shape, TOOLS_SHAPE.UNKNOWN)
  assert.equal(empty.generation, HOST_GENERATION.UNKNOWN)

  const both = detectToolsShape({ ...tools03, ...tools022 })
  assert.equal(both.shape, TOOLS_SHAPE.UNKNOWN)
  assert.match(both.reason, /同时出现多套/)
})

test('requireHostGeneration：未知宿主显式抛错（装一半比不装更坏）', () => {
  const ctx = { get: () => service('get', 'register') }
  assert.throws(() => requireHostGeneration(ctx), /无法识别宿主代次/)
  // 0.2.1 的宿主同样在这里被拦住：装配处拿到的是一个带原因的失败，不是半套适配。
  assert.throws(() => requireHostGeneration({ get: () => tools021 }), /0\.2\.1/)
  const known = requireHostGeneration({ get: () => tools03 })
  assert.equal(known.generation, HOST_GENERATION.DSH_03)
  assert.equal(detectHostGeneration({}).generation, HOST_GENERATION.UNKNOWN, '没有 tools 服务同样是未知')
})

test('ptcRendererModules：渲染器包按代次分流（0.2 根本没有 registry 那个包）', () => {
  assert.deepEqual(ptcRendererModules(TOOLS_SHAPE.REGISTRY), ['@deepseek-ai/dsh-tool-registry-ptc'])
  assert.deepEqual(ptcRendererModules(TOOLS_SHAPE.DEFINITIONS), ['@deepseek-ai/dsh-tool-executor-ptc'])
  assert.deepEqual(ptcRendererModules(TOOLS_SHAPE.UNKNOWN), [])
})

test('nativeHidingOf：两代各自说明"靠什么真的藏住声明"', () => {
  assert.equal(nativeHidingOf(TOOLS_SHAPE.REGISTRY).mechanism, 'registry-declarations')
  // 0.2.2：waterfall 改不动 tools，靠装饰 assemble 的返回值——机制必须如实写出来。
  assert.equal(nativeHidingOf(TOOLS_SHAPE.DEFINITIONS).mechanism, 'assemble-decorator')
  assert.equal(nativeHidingOf(TOOLS_SHAPE.UNKNOWN).state, 'unsupported')
})

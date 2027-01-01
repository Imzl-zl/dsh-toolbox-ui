import { test } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import {
  PROJECTION_KEY,
  activeEntries,
  admitCall,
  collectionOf,
  createState,
  discover,
  discoveryProjection,
  evict,
  foldEvent,
  projectionBound,
  promise,
  recordSuccessfulUse,
  seed,
  snapshotCollections,
  sizeOf,
  versionOf,
} from '../lib/tool-search-state.js'
import * as stateModule from '../lib/tool-search-state.js'

// 发现集状态：LRU（`Map<name, tick>`，B7）+ 投影 fold（C4）。
// 这里的每个数字都能在 DECISIONS §2.1 的验算表里找到对应行；`evict` 的三步收敛
// 是"最多踢一半"这条上限唯一真正生效的场景，所以它必须被钉住。

const names = (prefix, count) => Array.from({ length: count }, (_, index) => `${prefix}${index}`)
const used = (state, name, identity) => {
  assert.equal(admitCall(state, name, identity), true)
  assert.equal(recordSuccessfulUse(state, name, identity), true)
}

test('discover: 新名字按顺序播种 tick，重复发现不改 tick', () => {
  const state = createState()
  assert.deepEqual(discover(state, ['a', 'b']), ['a', 'b'])
  assert.equal(sizeOf(state), 2)
  // 已有的名字再次出现不算新发现（execute 用它决定"本次新增了哪些"）。
  assert.deepEqual(discover(state, ['b', 'c']), ['c'])
  assert.equal(sizeOf(state), 3)
  // 同一次里重复的名字只算一次。
  assert.deepEqual(discover(state, ['d', 'd']), ['d'])
  assert.equal(sizeOf(state), 4)
})

test('snapshotCollections: 分离基础与额外保护、按当前身份过滤且不泄露逻辑序号', () => {
  const state = createState()
  const entries = (names) => names.map((name) => ({ name, identity: `id:${name}` }))
  discover(state, entries(['a', 'b']))
  promise(state, entries(['a', 'b']), 2, 'step')
  assert.equal(admitCall(state, 'a', 'id:a'), true)
  assert.equal(recordSuccessfulUse(state, 'a', 'id:a'), true)
  discover(state, entries(['c']))
  promise(state, entries(['c']), 2, 'step')
  evict(state, 2, 1, new Map([['a', 'id:a'], ['b', 'id:b'], ['c', 'id:c']]))

  const current = new Map([['a', 'id:a'], ['b', 'id:b'], ['c', 'id:c']])
  assert.deepEqual(snapshotCollections(state, current), {
    base: [{ name: 'c', identity: 'id:c' }, { name: 'b', identity: 'id:b' }],
    protected: [{ name: 'a', identity: 'id:a' }],
  })
  assert.equal(Object.hasOwn(snapshotCollections(state, current).protected[0], 'lastUsed'), false)
  assert.equal(collectionOf(state, 'a', 'id:a'), 'protected')
  assert.equal(collectionOf(state, 'b', 'id:b'), 'base')
  assert.equal(collectionOf(state, 'b', 'id:wrong'), null)

  assert.deepEqual(snapshotCollections(state, new Map([['c', 'id:c'], ['a', 'id:wrong']])), {
    base: [{ name: 'c', identity: 'id:c' }],
    protected: [],
  })
})

test('admitCall: 只刷新已发现的，未发现的不被顺手加进去', () => {
  const state = createState()
  discover(state, ['a', 'b', 'c'])
  const before = versionOf(state)
  admitCall(state, 'a')
  admitCall(state, 'ghost')
  assert.equal(sizeOf(state), 3, 'admitCall 不得扩大发现集')
  assert.equal(versionOf(state), before, 'admitCall 不改成员，目录文本缓存键不该失效')
  // a 原本最旧；被守卫放行之后 evict(2) 必须踢 b 而不是 a。
  assert.deepEqual(evict(state, 2), ['b'], '被 admitCall 过的名字必须活过淘汰')
  assert.deepEqual([...state.discovered.keys()].sort(), ['a', 'c'])
})

test('evict: DECISIONS §2.1 的收敛表（21→踢 1 / 31→踢 11 / 100→50→25→20）', () => {
  // 21 个、cap 20：deficit 1、k=10 → 踢 1（与旧 FIFO 行为相同）。
  const c21 = createState()
  discover(c21, names('t', 21))
  assert.equal(evict(c21, 20).length, 1)
  assert.equal(sizeOf(c21), 20)

  // 31 个、cap 20：deficit 11、k=15 → 踢 11（一步到 cap）。
  const c31 = createState()
  discover(c31, names('t', 31))
  assert.equal(evict(c31, 20).length, 11)
  assert.equal(sizeOf(c31), 20)

  // 100 个、cap 20：deficit(80) > 一半(50) → 一半上限真正生效，三步收敛。
  const c100 = createState()
  discover(c100, names('t', 100))
  assert.equal(evict(c100, 20).length, 50)
  assert.equal(sizeOf(c100), 50)
  assert.equal(evict(c100, 20).length, 25)
  assert.equal(sizeOf(c100), 25)
  assert.equal(evict(c100, 20).length, 5, '最后一步只需踢到 cap 为止，不许多踢')
  assert.equal(sizeOf(c100), 20)
  // 已在 cap 以内：不动，也不返名字。
  assert.deepEqual(evict(c100, 20), [])
})

test('evict: 刚发现的一批永远排在最新端（B8 播种的验收）', () => {
  // 一次 select: 8 个、之后再也不碰。纯 LRU 会把这批按"最近使用"一起排到最旧端并同时踢掉；
  // B8 在**发现时**就播种 lastUsed，所以它们一定比之前发现的更"新"——而且要比
  // 过去用过几次的旧工具还新（这才是"发现即播种"与"按插入序排队"的区别）。
  const state = createState()
  discover(state, names('old', 12))
  admitCall(state, 'old0')
  admitCall(state, 'old1')
  const batch = names('batch', 8)
  discover(state, batch)
  assert.equal(sizeOf(state), 20, '正好等于上限，不该淘汰')
  assert.deepEqual(evict(state, 20), [])

  discover(state, ['one-more'])
  const removed = evict(state, 20)
  assert.equal(removed.length, 1, 'deficit 1 → 只踢 1')
  // 最冷的是 old2：old0/old1 被用过（更新），batch 与 one-more 是刚发现的（更新）。
  assert.deepEqual(removed, ['old2'], '踢的是最冷的，不是刚发现的一批，也不是插入序最靠前的')
  for (const name of batch) assert.equal(state.discovered.has(name), true, `${name} 必须存活`)
})

test('evict: 返回被淘汰的名字，且淘汰后版本号前进（目录文本要重算）', () => {
  const state = createState()
  discover(state, ['a', 'b', 'c'])
  const before = versionOf(state)
  assert.deepEqual(evict(state, 2), ['a'])
  assert.notEqual(versionOf(state), before, '成员变了，目录文本缓存键必须变')
  assert.deepEqual([...state.discovered.keys()].sort(), ['b', 'c'])
})

test('弹性保护：只为因容量淘汰的已用项占用额外名额，无压力不补满', () => {
  const state = createState()
  discover(state, ['a', 'b', 'c'])
  assert.equal(sizeOf(state), 3, '没有容量压力时不得预占额外名额')
  used(state, 'a')
  used(state, 'b')
  discover(state, ['d'])
  assert.deepEqual(evict(state, 2, 2), ['c', 'a'])
  assert.deepEqual([...state.discovered.keys()].sort(), ['b', 'd'])
  assert.deepEqual([...state.protected.keys()], ['a'])
  assert.deepEqual(activeEntries(state).map((entry) => entry.name).sort(), ['a', 'b', 'd'])
  assert.equal(sizeOf(state), 3)
})

test('弹性保护：名额满时按最近成功使用替换，未用项和更早保护项退出', () => {
  const state = createState()
  discover(state, ['a', 'b', 'c'])
  used(state, 'a')
  used(state, 'b')
  discover(state, ['d'])
  assert.deepEqual(evict(state, 2, 1), ['c', 'a'])
  assert.deepEqual([...state.protected.keys()], ['a'])
  discover(state, ['e'])
  assert.deepEqual(evict(state, 2, 1), ['b'])
  assert.deepEqual([...state.discovered.keys()].sort(), ['d', 'e'])
  assert.deepEqual([...state.protected.keys()], ['b'], '最近调用的 b 取代较早的 a')
  assert.equal(activeEntries(state).some((entry) => entry.name === 'a'), false)
})

test('弹性保护：0 关闭，重搜回到基础集合会释放名额，换身份不继承使用证据', () => {
  const off = createState()
  discover(off, ['a', 'b', 'c'])
  used(off, 'a')
  used(off, 'b')
  used(off, 'c')
  discover(off, ['d'])
  evict(off, 2, 0)
  assert.equal(activeEntries(off).some((entry) => entry.name === 'a'), false)

  const state = createState()
  const identityEntries = (names) => names.map((name) => ({ name, identity: `identity:${name}` }))
  discover(state, identityEntries(['a', 'b', 'c']))
  used(state, 'a', 'identity:a')
  discover(state, identityEntries(['d']))
  evict(state, 2, 1)
  assert.deepEqual(discover(state, identityEntries(['a'])), [], '回到基础不算新发现')
  assert.equal(state.protected.size, 0, '再次进入基础集合必须释放额外名额')
  assert.equal(state.discovered.get('a').lastUsed > 0, true)

  const replaced = createState()
  discover(replaced, identityEntries(['a', 'b', 'c']))
  used(replaced, 'a', 'identity:a')
  discover(replaced, identityEntries(['d']))
  evict(replaced, 2, 1)
  discover(replaced, [{ name: 'a', identity: 'identity:new' }])
  assert.equal(replaced.protected.has('a'), false)
  assert.equal(replaced.discovered.get('a').lastUsed, undefined, '同名新契约不得继承旧调用证据')
})

test('守卫放行刷新基础 LRU 并兑现承诺；成功结果只记录使用证据，不清除后续新承诺', () => {
  const state = createState()
  const entries = [
    { name: 'a', identity: 'identity:a' },
    { name: 'b', identity: 'identity:b' },
  ]
  discover(state, entries)
  promise(state, entries, 20)

  assert.equal(admitCall(state, 'a', 'identity:a'), true)
  assert.equal(state.promised.has('a'), false, '守卫放行兑现第一次搜索承诺')
  promise(state, [{ name: 'a', identity: 'identity:a' }], 20)
  const baseTick = state.discovered.get('a').tick
  assert.equal(state.promised.has('a'), true, '再次搜索建立新承诺')

  assert.equal(recordSuccessfulUse(state, 'a', 'identity:a'), true)
  assert.equal(state.promised.has('a'), true, '旧调用成功不得清掉后来建立的新承诺')
  assert.equal(state.discovered.get('a').tick, baseTick, '成功结果不得再次刷新基础 LRU')
  assert.ok(state.discovered.get('a').lastUsed > baseTick, '成功结果留下近期使用证据')
})

test('额外保护关闭时，失败调用仍按守卫放行刷新基础 LRU，保持原淘汰顺序', () => {
  const state = createState()
  discover(state, ['a', 'b'])
  promise(state, ['a', 'b'], 2)
  admitCall(state, 'b')
  discover(state, ['c'])
  promise(state, ['c'], 2)

  assert.deepEqual(evict(state, 2, 0), ['b'])
  assert.deepEqual([...state.discovered.keys()].sort(), ['a', 'c'])
})

test('额外保护先核验当前受管身份，再按最近成功使用排序', () => {
  const state = createState()
  const entries = (names) => names.map((name) => ({ name, identity: `identity:${name}` }))
  discover(state, entries(['a', 'b']))
  promise(state, entries(['a', 'b']), 2)
  used(state, 'a', 'identity:a')
  discover(state, entries(['c']))
  promise(state, entries(['c']), 2)
  assert.deepEqual(evict(state, 2, 1, new Map(entries(['a', 'b', 'c']).map((entry) => [entry.name, entry.identity]))), ['a'])

  used(state, 'b', 'identity:b')
  discover(state, entries(['d']))
  promise(state, entries(['d']), 2)
  const admitted = new Map(entries(['a', 'c', 'd']).map((entry) => [entry.name, entry.identity]))
  evict(state, 2, 1, admitted)

  assert.deepEqual([...state.protected.keys()], ['a'], '已失去资格的较新 b 不得挤掉仍有效的 a')
  assert.equal(stateModule.hasActiveIdentity(state, 'a', 'identity:a'), true)
  assert.equal(stateModule.hasActiveIdentity(state, 'a', 'identity:wrong'), false)
})

test('同一步内多次搜索的承诺取并集，不因单批上限互相淘汰', () => {
  const state = createState()
  const step = { declarations: [] }
  discover(state, ['a', 'b'])
  promise(state, ['a', 'b'], 2, step)
  discover(state, ['c'])
  promise(state, ['c'], 2, step)
  evict(state, 2, 0)

  assert.deepEqual([...state.promised.keys()].sort(), ['a', 'b', 'c'])
  assert.deepEqual([...state.discovered.keys()].sort(), ['a', 'b', 'c'])
})

test('seed: 按发现顺序播种，最旧的先被淘汰', () => {
  // 恢复时 lastUsed 按 SEED 顺序给（C4：不持久化 lastUsed，自愈靠用一次刷新）。
  const state = createState()
  seed(state, ['x', 'y', 'z'])
  assert.equal(sizeOf(state), 3)
  assert.deepEqual(evict(state, 2), ['x'], '播种顺序就是新旧顺序')
  // 播种后 tick 不能从 0 重新开始，否则新发现的会比恢复的还"旧"。
  discover(state, ['new'])
  assert.deepEqual(evict(state, 2), ['y'])
  assert.deepEqual([...state.discovered.keys()].sort(), ['new', 'z'])
})

test('versionOf: 只有成员变化才前进（守卫放行不算）', () => {
  const state = createState()
  const v0 = versionOf(state)
  discover(state, ['a'])
  const v1 = versionOf(state)
  assert.notEqual(v1, v0)
  discover(state, ['a'])
  assert.equal(versionOf(state), v1, '没有新名字就不算变化')
  admitCall(state, 'a')
  assert.equal(versionOf(state), v1, '守卫放行不算成员变化')
})

// ── 投影 fold（C4 / v2 协议 / F18–F20）──

const v1 = (value) => ({ protocol: 'dsh-tool-search/v1', ...value })
const v2 = (orderedNames) => ({ protocol: 'dsh-tool-search/v2', discoverySnapshot: { orderedNames } })
const entry = (name, identity = `identity:${name}`) => ({ name, identity })
const v3 = (orderedEntries) => ({ protocol: 'dsh-tool-search/v3', discoverySnapshot: { orderedEntries } })

/** `tool/result` 的真实载荷形状（dsh-session types.d.ts:374）。 */
const toolResult = (value, { isError = false, meta = undefined, seq = 1 } = {}) => ({
  type: 'tool/result',
  seq,
  time: 0,
  data: {
    turn: 0,
    step: 0,
    ...(meta === undefined ? {} : { meta }),
    message: {
      role: 'tool',
      toolCallId: 'c1',
      isError,
      source: { kind: 'tool', callId: 'c1' },
      content: [{ type: 'text', text: JSON.stringify(value) }],
    },
  },
})

/** `tool/ptc-dispatch` 的真实载荷形状（dsh-tools types.d.ts:17 / :58）。 */
const ptcDispatch = (name, value, { isError = false, seq = 2 } = {}) => ({
  type: 'tool/ptc-dispatch',
  seq,
  time: 0,
  data: {
    parentCallId: 'p1',
    subCallId: 'p1:ptc:0',
    name,
    arguments: {},
    isError,
    content: [{ type: 'text', text: JSON.stringify(value) }],
  },
})

const OPTS = { toolName: 'tool_search', max: 100 }
const init = () => ({ entries: [], activeSections: [] })

test('foldEvent: native 的 tool/result 与 PTC 的 tool/ptc-dispatch 都识别（v3 身份快照）', () => {
  // PTC 下搜索发生在程序内部，只留 tool/ptc-dispatch 事件（它不在 surface 事件集里，
  // 所以 deriveMessages 看不到它——这正是要用投影的原因，F18）。
  const fromNative = foldEvent(init(), toolResult(v3([entry('mcp__a__x')])), OPTS)
  assert.deepEqual(fromNative.entries, [entry('mcp__a__x')])
  assert.equal(fromNative.protocol, 'dsh-tool-search/v3')

  const fromPtc = foldEvent(init(), ptcDispatch('tool_search', v3([entry('mcp__a__y')])), OPTS)
  assert.deepEqual(fromPtc.entries, [entry('mcp__a__y')])
})

test('foldEvent: v3 是替换快照——顺序和身份保留、空数组清空', () => {
  const first = foldEvent(init(), toolResult(v3([entry('b'), entry('a')]), { seq: 1 }), OPTS)
  assert.deepEqual(first.entries, [entry('b'), entry('a')], '顺序是 LRU 事实，读侧不许重排')
  // 替换：丢掉的不再出现，新增的进末尾。
  const second = foldEvent(first, toolResult(v3([entry('a'), entry('c')]), { seq: 2 }), OPTS)
  assert.deepEqual(second.entries, [entry('a'), entry('c')])
  // 空快照 = 明确清空（这是 v1 做不到、也是"淘汰后恢复"唯一正确的表达）。
  const cleared = foldEvent(second, toolResult(v3([]), { seq: 3 }), OPTS)
  assert.deepEqual(cleared.entries, [], '空快照必须清空，不能保留旧集合')
  // 已经空了再收到空快照：同一引用（宿主按引用判变化）。
  assert.equal(foldEvent(cleared, toolResult(v3([]), { seq: 4 }), OPTS), cleared)
})

test('foldEvent: 结构化 meta 优先于模型可读正文', () => {
  // 正文是给模型看的投影（可能被渲染器改写）；恢复种子必须读宿主一等公民的 meta。
  const event = toolResult(v3([entry('from-text')]), { meta: v3([entry('from-meta')]) })
  const state = foldEvent(init(), event, OPTS)
  assert.deepEqual(state.entries, [entry('from-meta')])
})

test('foldEvent: v1/v2 名字快照仍可解析，但没有定义身份时不获得发现权限', () => {
  const initial = init()
  const first = foldEvent(initial, toolResult(v1({ allDiscoveredTools: ['a'] }), { seq: 1 }), OPTS)
  assert.equal(first, initial)
  const old = foldEvent(init(), toolResult(v2(['legacy'])), OPTS)
  assert.deepEqual(old.entries, [])
})

test('foldEvent: 别人的工具结果、错误结果、别的 protocol 一律不认', () => {
  const state = init()
  assert.equal(foldEvent(state, ptcDispatch('other_tool', v2(['x'])), OPTS), state)
  assert.equal(foldEvent(state, toolResult(v2(['x']), { isError: true })), state)
  assert.equal(foldEvent(state, ptcDispatch('tool_search', v2(['x']), { isError: true }), OPTS), state)
  assert.equal(foldEvent(state, toolResult({ protocol: 'someone-else/v1', allDiscoveredTools: ['x'] })), state)
  assert.equal(foldEvent(state, toolResult('not json at all')), state)
  assert.equal(foldEvent(state, { type: 'assistant/message', seq: 3, time: 0, data: {} }), state)
})

test('foldEvent: 损坏的 v3 快照不覆盖现有状态，只报诊断', () => {
  const first = foldEvent(init(), toolResult(v3([entry('a')]), { seq: 1 }), OPTS)
  const diagnostics = []
  const broken = [
    { protocol: 'dsh-tool-search/v3' },
    { protocol: 'dsh-tool-search/v3', discoverySnapshot: {} },
    { protocol: 'dsh-tool-search/v3', discoverySnapshot: { orderedEntries: [{ name: 'a', identity: 1 }] } },
  ]
  for (const value of broken) {
    assert.equal(foldEvent(first, toolResult(value, { seq: 2 }), { ...OPTS, onDiagnostic: (event) => diagnostics.push(event) }), first)
  }
  assert.equal(diagnostics.length, broken.length)
  assert.ok(diagnostics.every((event) => event.code === 'DISCOVERY_SNAPSHOT_INVALID'))
})

test('foldEvent: 重复/过期 seq 幂等（单调事件序号决定覆盖顺序）', () => {
  const withSeq = (value, seq) => ({ ...toolResult(value), seq })
  const first = foldEvent(init(), withSeq(v3([entry('a')]), 5), OPTS)
  assert.deepEqual(first.entries, [entry('a')])
  assert.equal(foldEvent(first, withSeq(v3([entry('b')]), 5), OPTS), first, '同一个 seq 不重放')
  assert.equal(foldEvent(first, withSeq(v3([entry('b')]), 4), OPTS), first, '更旧的 seq 不覆盖')
  const newer = foldEvent(first, withSeq(v3([entry('b')]), 6), OPTS)
  assert.deepEqual(newer.entries, [entry('b')])
})

test('foldEvent: 没有变化时返回**同一个引用**（注册表按引用变化通知）', () => {
  // 宿主文档：未关心的新事件必须返回同一引用，否则每次事件都会产生下游工作。
  const first = foldEvent(init(), toolResult(v3([entry('a')]), { seq: 1 }), OPTS)
  assert.equal(foldEvent(first, toolResult(v3([entry('a')]), { seq: 2 }), OPTS), first)
  assert.equal(foldEvent(first, toolResult(v1({ discoveredTools: ['a'] }), { seq: 3 })), first, 'v1 重复同样不换引用')
})

test('foldEvent: 结果按 max 从旧到新剪枝（状态必须有界）', () => {
  const opts = { toolName: 'tool_search', max: 3 }
  const state = foldEvent(
    init(),
    toolResult(v3(['a', 'b', 'c', 'd', 'e'].map((name) => entry(name))), { seq: 1 }),
    opts,
  )
  assert.deepEqual(state.entries, [entry('c'), entry('d'), entry('e')], '只留最新的 max 个，旧的先丢')
  // 一次事件里塞进超过 max 的名字同样被剪。
  const bulk = foldEvent(init(), toolResult(v3([entry('1'), entry('2'), entry('3'), entry('4')])), opts)
  assert.deepEqual(bulk.entries, [entry('2'), entry('3'), entry('4')])
})

test('foldEvent: apply 恒返回状态对象（写成 undefined 会把状态设成 undefined）', () => {
  const projection = discoveryProjection({ z, toolName: 'tool_search', max: 100 })
  for (const event of [
    { type: 'turn/start', seq: 1, time: 0, data: {} },
    toolResult('garbage'),
    { type: 'tool/ptc-dispatch', seq: 2, time: 0 },
    null,
  ]) {
    const out = projection.apply(projection.init({}, 0), event)
    assert.equal(typeof out, 'object')
    assert.ok(out !== null, 'apply 不得返回 null')
    assert.ok(Array.isArray(out.entries), 'apply 返回值必须带 entries 数组')
  }
})

test('discoveryProjection: 定义面符合宿主契约，状态是纯 JSON', () => {
  const projection = discoveryProjection({ z, toolName: 'tool_search', max: 100 })
  assert.equal(projection.key, PROJECTION_KEY)
  // 折叠语义或状态形状变更必须前进版本，旧持久化行才会作废并从头折叠。
  assert.equal(projection.stateVersion, 7)
  assert.equal(projection.wire, undefined, '内部投影不暴露给客户端（无 wire 重载）')
  assert.equal(typeof projection.init, 'function')
  assert.equal(typeof projection.apply, 'function')
  // stateSchema 是宿主的两处校验入口：从持久化行恢复时 parse 一次。
  assert.deepEqual(
    projection.stateSchema.parse({ entries: [entry('a')], activeSections: [] }),
    { entries: [entry('a')], activeSections: [] },
  )
  assert.deepEqual(
    projection.stateSchema.parse({
      protocol: 'dsh-tool-search/v3',
      entries: [entry('a')],
      seq: 7,
      activeSections: ['tool-search:catalog'],
    }),
    { protocol: 'dsh-tool-search/v3', entries: [entry('a')], seq: 7, activeSections: ['tool-search:catalog'] },
  )
  assert.throws(() => projection.stateSchema.parse({ entries: [entry('a')] }), 'activeSections 是纯 JSON 必填字段')
  assert.throws(() => projection.stateSchema.parse({ entries: 'nope', activeSections: [] }))
  assert.throws(() => projection.stateSchema.parse({ entries: [], activeSections: 'tool-search:catalog' }))
  // 空日志的初始状态必须是可 JSON 往返的（宿主按纯 JSON 持久化）。
  const state = projection.init({}, 0)
  assert.deepEqual(state.activeSections, [], '初始活跃动态段集合为空')
  assert.equal('cuaGuidanceLoaded' in state, false)
  assert.deepEqual(JSON.parse(JSON.stringify(state)), state)
})

// ── 活跃动态段折叠（append-only section 撤回真值）──

const systemEvent = ({ sections, content, reset = false, seq = 10 }) => ({
  type: 'system/message',
  seq,
  time: 0,
  data: {
    turn: 0,
    step: 0,
    message: {
      role: 'system',
      content,
      source: {
        kind: 'system-prompt',
        ...(reset ? { reset: true } : {}),
        sections,
      },
    },
  },
})

test('isManagedDynamicSection: 追踪 ToolSearch 动态段与 CUA 指引的实际准入状态', () => {
  const isManaged = stateModule.isManagedDynamicSection
  assert.equal(typeof isManaged, 'function')
  for (const name of [
    'tool-search:catalog',
    'tool-search:capabilities',
    'tools:sdk:discovered:mcp__srv__a',
    'computer-use:dsh-cua',
    'mcp:srv',
  ]) assert.equal(isManaged(name), true, `${name} 必须在追踪集合内`)
  for (const name of [
    'tool-search:guidance',
    'tools:sdk',
    // 官方 on-demand 加载器的工具清单段与“一台服务器的说明段”是两笔上下文。
    'mcp:srv:tools',
    'mcp-resource-servers',
    'mcp:',
    'persona',
    '',
    undefined,
    null,
    42,
  ]) assert.equal(isManaged(name), false, `${String(name)} 不在追踪集合内`)
})

test('foldEvent: MCP 服务器说明的准入也是单调事实（空文本撤回、retired 移除、reset 清空）', () => {
  const opts = { toolName: 'tool_search', max: 100 }
  let state = { protocol: 'dsh-tool-search/v3', entries: [], activeSections: [] }
  const mcpSection = (text, extra = {}) => systemEvent({
    seq: extra.seq ?? 1,
    sections: [{ name: 'mcp:srv', state: extra.state ?? 'active', contentIndex: 0 }],
    content: [{ type: 'text', text }],
  })
  state = stateModule.foldEvent(state, mcpSection('Original instructions'), opts)
  assert.deepEqual(state.activeSections, ['mcp:srv'], '非空说明进入准入集合')
  // 工具发现、LRU 淘汰都不改写准入（LRU 不会把说明重新遮回去）。
  state = stateModule.foldEvent(state, toolResult(v3([]), { seq: 2 }), opts)
  assert.deepEqual(state.activeSections, ['mcp:srv'])
  // 空文本 = 撤回；再出现 = 重新准入；retired 与 reset 各自清除。
  state = stateModule.foldEvent(state, mcpSection('', { seq: 3 }), opts)
  assert.deepEqual(state.activeSections, [], '空文本必须撤回准入事实')
  state = stateModule.foldEvent(state, mcpSection('Original instructions', { seq: 4 }), opts)
  assert.deepEqual(state.activeSections, ['mcp:srv'])
  state = stateModule.foldEvent(state, mcpSection('', { seq: 5, state: 'retired' }), opts)
  assert.deepEqual(state.activeSections, [])
  state = stateModule.foldEvent(state, mcpSection('Original instructions', { seq: 6 }), opts)
  state = stateModule.foldEvent(state, systemEvent({
    seq: 7,
    reset: true,
    sections: [{ name: 'tool-search:catalog', state: 'active', contentIndex: 0 }],
    content: [{ type: 'text', text: 'catalog' }],
  }), opts)
  assert.deepEqual(state.activeSections, ['tool-search:catalog'], 'reset 只保留本份组装里的段')
  // 工具清单段 `mcp:srv:tools` 不属于说明准入。
  state = stateModule.foldEvent(state, systemEvent({
    seq: 8,
    sections: [{ name: 'mcp:srv:tools', state: 'active', contentIndex: 0 }],
    content: [{ type: 'text', text: 'tools catalog' }],
  }), opts)
  assert.deepEqual(state.activeSections, ['tool-search:catalog'])
})

test('foldEvent: CUA 准入只由当前有效 activeSections 表达，发现不改写、撤回与重建清除', () => {
  const opts = { toolName: 'tool_search', max: 100 }
  let state = { protocol: 'dsh-tool-search/v3', entries: [], activeSections: [] }
  state = stateModule.foldEvent(state, systemEvent({
    seq: 1,
    sections: [{ name: 'computer-use:dsh-cua', state: 'active', contentIndex: 0 }],
    content: [{ type: 'text', text: 'Full CUA guidance' }],
  }), opts)
  assert.equal(state.activeSections.includes('computer-use:dsh-cua'), true)
  assert.equal('cuaGuidanceLoaded' in state, false, '不得再维持第二份准入事实')

  state = stateModule.foldEvent(state, toolResult(v3([entry('cua_run_code')]), { seq: 2 }), opts)
  assert.equal(state.activeSections.includes('computer-use:dsh-cua'), true, '工具发现不清除已提交的当前说明')

  state = stateModule.foldEvent(state, systemEvent({
    seq: 3,
    sections: [{ name: 'computer-use:dsh-cua', state: 'active', contentIndex: 0 }],
    content: [{ type: 'text', text: '' }],
  }), opts)
  assert.equal(state.activeSections.includes('computer-use:dsh-cua'), false, 'explicit withdrawal clears current admission')

  state = stateModule.foldEvent(state, systemEvent({
    seq: 4,
    reset: true,
    sections: [{ name: 'tools:sdk', state: 'active', contentIndex: 0 }],
    content: [{ type: 'text', text: 'SDK without CUA guidance' }],
  }), opts)
  assert.equal(state.activeSections.includes('computer-use:dsh-cua'), false)
  assert.equal('cuaGuidanceLoaded' in state, false)
})

test('foldActiveSections: append 记入、空文本撤回移出、retired 移出、reset 清空重建', () => {
  const prev = { entries: [], activeSections: [] }
  const appended = systemEvent({
    seq: 1,
    sections: [
      { name: 'tool-search:guidance', state: 'active', contentIndex: 0 },
      { name: 'tool-search:capabilities', state: 'active', contentIndex: 1 },
      { name: 'tool-search:catalog', state: 'active', contentIndex: 2 },
      { name: 'tools:sdk:discovered:foo', state: 'active', contentIndex: 3 },
    ],
    content: [
      { type: 'text', text: 'Some tools are deferred' },
      { type: 'text', text: '## Deferred purpose hints' },
      { type: 'text', text: '## Deferred tool catalog' },
      { type: 'text', text: 'Loaded deferred SDK binding for `foo`' },
    ],
  })
  const first = stateModule.foldActiveSections(prev, appended)
  assert.deepEqual(prev.activeSections, [], '不得就地修改输入状态')
  assert.deepEqual(first.activeSections, [
    'tool-search:capabilities',
    'tool-search:catalog',
    'tools:sdk:discovered:foo',
  ], '只记录受管动态段并按确定性顺序排列')
  assert.equal(first.seq, 1, '折叠可按总日志 seq 单调前进')
  assert.equal(first.activeSections.includes('tool-search:guidance'), false)

  const withdrawn = systemEvent({
    seq: 2,
    sections: [
      { name: 'tool-search:catalog', state: 'active', contentIndex: 0 },
      { name: 'tool-search:capabilities', state: 'retired', noticeIndex: [1] },
    ],
    content: [
      { type: 'text', text: '   ' },
      { type: 'text', text: 'The earlier instructions from tool-search:capabilities no longer apply.' },
    ],
  })
  const second = stateModule.foldActiveSections(first, withdrawn)
  assert.deepEqual(second.activeSections, ['tools:sdk:discovered:foo'], '空文本与 retired 都必须移出')

  const retired = systemEvent({
    seq: 3,
    sections: [{ name: 'tools:sdk:discovered:foo', state: 'retired', noticeIndex: [0] }],
    content: [{ type: 'text', text: 'retired' }],
  })
  const third = stateModule.foldActiveSections(second, retired)
  assert.deepEqual(third.activeSections, [])

  const reset = systemEvent({
    seq: 4,
    reset: true,
    sections: [
      { name: 'tool-search:catalog', state: 'active', contentIndex: 0 },
      { name: 'tools:sdk:discovered:bar', state: 'active', contentIndex: 1 },
    ],
    content: [
      { type: 'text', text: 'catalog' },
      { type: 'text', text: 'bar' },
    ],
  })
  const seeded = stateModule.foldActiveSections({ ...third, activeSections: ['tools:sdk:discovered:foo'] }, reset)
  assert.deepEqual(seeded.activeSections, ['tool-search:catalog', 'tools:sdk:discovered:bar'], 'reset 必须从空集重建')

  const resetEmpty = systemEvent({ seq: 5, reset: true, sections: [], content: [] })
  const cleared = stateModule.foldActiveSections(seeded, resetEmpty)
  assert.deepEqual(cleared.activeSections, [], 'reset 后没有任何受管段时必须清空')
})

test('foldActiveSections: 无变化、非受管段与无关事件返回完全相同的 state 引用', () => {
  const prev = { entries: [entry('mcp__a__x')], activeSections: ['tool-search:catalog'] }
  const same = systemEvent({
    seq: 2,
    sections: [{ name: 'tool-search:catalog', state: 'active', contentIndex: 0 }],
    content: [{ type: 'text', text: 'catalog again' }],
  })
  assert.equal(stateModule.foldActiveSections(prev, same), prev, '活跃集合未变必须返回原引用')
  const unmanaged = systemEvent({
    seq: 2,
    sections: [{ name: 'tool-search:guidance', state: 'active', contentIndex: 0 }],
    content: [{ type: 'text', text: 'changed guidance' }],
  })
  assert.equal(stateModule.foldActiveSections(prev, unmanaged), prev, '非受管段变化必须零工作')
  const legacy = { type: 'system/message', seq: 2, time: 0, data: { message: { source: { kind: 'system-prompt' } } } }
  assert.equal(stateModule.foldActiveSections(prev, legacy), prev, '无 sections 元数据的旧消息必须零工作')
  const unrelated = { type: 'turn/start', seq: 2, time: 0, data: { turn: 1 } }
  assert.equal(stateModule.foldActiveSections(prev, unrelated), prev)
  const stale = systemEvent({
    seq: 1,
    sections: [{ name: 'tools:sdk:discovered:foo', state: 'active', contentIndex: 0 }],
    content: [{ type: 'text', text: 'foo' }],
  })
  const sequenced = { ...prev, seq: 5 }
  assert.equal(stateModule.foldActiveSections(sequenced, stale), sequenced, '过期 seq 必须幂等')
})

test('foldEvent: system/message 与 v3 发现快照交错时互不覆盖、恢复完整', () => {
  const projection = discoveryProjection({ z, toolName: 'tool_search', max: 100 })
  let state = projection.init({}, 0)
  state = foldEvent(state, toolResult(v3([entry('mcp__a__x')]), { seq: 1 }), OPTS)
  assert.deepEqual(state.entries, [entry('mcp__a__x')])
  assert.deepEqual(state.activeSections, [])
  state = foldEvent(state, systemEvent({
    seq: 2,
    sections: [
      { name: 'tool-search:catalog', state: 'active', contentIndex: 0 },
      { name: 'tools:sdk:discovered:foo', state: 'active', contentIndex: 1 },
    ],
    content: [
      { type: 'text', text: 'catalog' },
      { type: 'text', text: 'foo' },
    ],
  }), OPTS)
  assert.deepEqual(state.entries, [entry('mcp__a__x')], 'system/message 不得覆盖发现集')
  assert.equal(state.protocol, 'dsh-tool-search/v3', '协议字段必须保留')
  assert.deepEqual(state.activeSections, ['tool-search:catalog', 'tools:sdk:discovered:foo'])
  state = foldEvent(state, ptcDispatch('tool_search', v3([entry('mcp__a__y')]), { seq: 3 }), OPTS)
  assert.deepEqual(state.entries, [entry('mcp__a__y')])
  assert.deepEqual(state.activeSections, ['tool-search:catalog', 'tools:sdk:discovered:foo'], '发现快照不得覆盖活跃段')
  state = foldEvent(state, systemEvent({
    seq: 4,
    sections: [{ name: 'tools:sdk:discovered:foo', state: 'active', contentIndex: 0 }],
    content: [{ type: 'text', text: '' }],
  }), OPTS)
  assert.deepEqual(state.entries, [entry('mcp__a__y')])
  assert.deepEqual(state.activeSections, ['tool-search:catalog'])
  // 旧状态即使缺 activeSections，经 system/message 更新后也必须带齐 schema 字段。
  const legacy = { protocol: 'dsh-tool-search/v3', entries: [entry('mcp__a__z')], seq: 5 }
  const updated = foldEvent(legacy, systemEvent({
    seq: 6,
    sections: [{ name: 'tool-search:catalog', state: 'active', contentIndex: 0 }],
    content: [{ type: 'text', text: 'catalog' }],
  }), OPTS)
  assert.deepEqual(updated.entries, [entry('mcp__a__z')])
  assert.equal(updated.protocol, 'dsh-tool-search/v3')
  assert.deepEqual(updated.activeSections, ['tool-search:catalog'])
})

test('projectionBound: 有界剪枝的上限公式', () => {
  // max(maxDiscovered*4, 100)：常态由默认 20 决定 → 100；调大到 40 → 160。
  assert.equal(projectionBound(20), 100)
  assert.equal(projectionBound(40), 160)
  assert.equal(projectionBound(1), 100, '下限 100：太小的上限会让恢复集比运行集还小')
})

test('promise: 已返回给模型的工具在未被使用前不进淘汰候选', () => {
  const state = createState()
  discover(state, ['a', 'b', 'c'])
  promise(state, ['a', 'b', 'c'], 20)
  // 模型真的调用了 b：它离开"已承诺未使用"集合，只剩 LRU 冷热。
  admitCall(state, 'b')
  // 上限压到 2：唯一可淘汰的是刚被用过的 b（a/c 仍被保护）。
  assert.deepEqual(evict(state, 2), ['b'])
  assert.deepEqual([...state.discovered.keys()].sort(), ['a', 'c'])
  // 再压到 1：没有可淘汰的（全在保护集里），宁可暂时超限也不收回刚给出去的 schema。
  assert.deepEqual(evict(state, 1), [])
  assert.deepEqual([...state.discovered.keys()].sort(), ['a', 'c'])
})

test('promise: 本批返回的旧工具也必须被保护（混合批次自洽）', () => {
  // 复现过的缺陷：cap=2 时先加载 a、b，再 select:a,c → c 是新发现，触发淘汰；
  // 旧实现按"本批新增数"当保护下限，a 作为最旧项被淘汰，结果同一条结果里
  // instruction 说"直接调"，调用却被守卫拒。
  const state = createState()
  discover(state, ['a', 'b'])
  promise(state, ['a', 'b'], 2)
  admitCall(state, 'a')
  admitCall(state, 'b')
  const fresh = discover(state, ['c'])
  assert.deepEqual(fresh, ['c'])
  promise(state, ['a', 'c'], 2)
  const removed = evict(state, 2)
  assert.equal(removed.includes('a'), false, '本批返回过的 a 不得被本次淘汰')
  assert.deepEqual([...state.discovered.keys()].sort(), ['a', 'c'])
})

test('promise: 保护集自身有界，超上限时先丢最旧的承诺', () => {
  const state = createState()
  discover(state, ['a', 'b', 'c'])
  promise(state, ['a', 'b'], 2)
  promise(state, ['c'], 2)
  assert.equal(state.promised.has('a'), false, '承诺集不得超过上限，最旧的承诺先释放')
  assert.equal(state.promised.has('c'), true)
})

test('promise: 未发现的名字不进保护集（守卫本来就会拒它）', () => {
  const state = createState()
  discover(state, ['a'])
  promise(state, ['a', 'ghost'], 20)
  assert.deepEqual([...state.promised.keys()], ['a'])
})

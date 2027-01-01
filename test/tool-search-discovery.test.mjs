import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDiscoveryStore, RESTORE_PENDING } from '../lib/tool-search-discovery.js'

const store = (options = {}) => createDiscoveryStore({ maxDiscovered: 20, restore: () => undefined, ...options })
const entries = (names) => names.map((name) => ({ name, identity: `identity:${name}` }))
const used = (discovery, agent, name, identity = `identity:${name}`) => {
  assert.equal(discovery.admitCall(agent, name, identity), true)
  assert.equal(discovery.recordSuccessfulUse(agent, name, identity), true)
}
const admitted = (...names) => new Map(entries(names).map((entry) => [entry.name, entry.identity]))

test('发现集按 agent 隔离：共享库存/策略不等于共享已发现集合', () => {
  // 用户报告过"A 会话搜到 15 个工具，别的工作区也变了"。这是最直接的回归：
  // 同一个 store（= 同一个 root/service 实例）下，两个 agent 的发现集必须互不可见。
  const discovery = store()
  const a = { id: 'agent-a' }
  const b = { id: 'agent-b' }
  discovery.discover(a, entries(['mcp__srv__x', 'mcp__srv__y']))
  assert.deepEqual(discovery.snapshot(a), ['mcp__srv__x', 'mcp__srv__y'])
  assert.deepEqual(discovery.snapshot(b), [], 'B 没有搜索过，就一个都不该发现')
  assert.equal(discovery.size(b), 0)
  // B 自己搜索只影响 B
  discovery.discover(b, entries(['mcp__srv__z']))
  assert.deepEqual(discovery.snapshot(a), ['mcp__srv__x', 'mcp__srv__y'])
  assert.deepEqual(discovery.snapshot(b), ['mcp__srv__z'])
})

test('恢复种子只在首次接触 agent 时用一次（有序替换，不是增量叠加）', () => {
  const seeds = new Map([['a', entries(['old-1', 'old-2'])]])
  const discovery = store({ maxDiscovered: 3, restore: (agent) => seeds.get(agent.id) })
  const agent = { id: 'a' }
  assert.deepEqual(discovery.snapshot(agent), ['old-1', 'old-2'])
  // 之后的搜索是增量提交；再次取 state 不会重新播种（否则被淘汰的名字会复活）。
  discovery.discover(agent, entries(['new-1']))
  assert.deepEqual(discovery.snapshot(agent), ['old-1', 'old-2', 'new-1'])
  discovery.discover(agent, entries(['new-2']))
  // 淘汰走显式提交（与 runtime 一致），cap 3 淘汰最旧（old-1），恢复种子不会把它带回来。
  discovery.evict(agent)
  assert.equal(discovery.size(agent), 3)
  assert.deepEqual(discovery.snapshot(agent), ['old-2', 'new-1', 'new-2'])
})

test('peekCollections 是纯读取：不触发恢复，恢复后与正常集合快照一致', () => {
  let restores = 0
  const discovery = store({
    restore: () => {
      restores += 1
      return entries(['base', 'extra'])
    },
  })
  const agent = { id: 'peek' }
  assert.equal(discovery.peekCollections(agent, admitted('base', 'extra')), null)
  assert.equal(restores, 0)
  const regular = discovery.collections(agent, admitted('base', 'extra'))
  assert.deepEqual(regular, {
    base: [{ name: 'extra', identity: 'identity:extra' }, { name: 'base', identity: 'identity:base' }],
    protected: [],
  })
  assert.equal(restores, 1)
  assert.deepEqual(discovery.peekCollections(agent, admitted('base', 'extra')), regular)
})

test('恢复读取暂时失败时不固化空集，后续 stateFor 会重试同一来源', () => {
  let reads = 0
  const discovery = store({
    restore: () => {
      reads += 1
      return reads === 1 ? RESTORE_PENDING : entries(['restored'])
    },
  })
  const agent = { id: 'retry' }
  assert.deepEqual(discovery.snapshot(agent), [])
  assert.deepEqual(discovery.snapshot(agent), ['restored'])
  assert.equal(reads, 2)
  discovery.snapshot(agent)
  assert.equal(reads, 2, '成功恢复后不再重复播种')
})

test('恢复未完成时禁止提交；恢复后旧发现保留，新发现排到热端', () => {
  let reads = 0
  const discovery = store({
    maxDiscovered: 3,
    restore: () => {
      reads += 1
      return reads < 3 ? RESTORE_PENDING : entries(['old-1', 'old-2'])
    },
  })
  const agent = { id: 'merge' }
  assert.deepEqual(discovery.snapshot(agent), [], '读取允许返回未恢复的临时视图')
  assert.throws(
    () => discovery.commit(agent, entries(['new-1']), 1),
    (error) => error.code === 'DISCOVERY_RESTORE_PENDING' && error.retryable === true,
    '恢复未完成时提交必须显式失败，不能生成替换快照',
  )
  assert.deepEqual(discovery.snapshot(agent), ['old-1', 'old-2'])
  const committed = discovery.commit(agent, entries(['new-1']), 1)
  assert.deepEqual(committed.discoveredNow, ['new-1'])
  assert.deepEqual(committed.entries.map((entry) => entry.name), ['old-1', 'old-2', 'new-1'])
  assert.equal(committed.size, 3)
  discovery.admitCall(agent, 'new-1', 'identity:new-1')
  const next = discovery.commit(agent, entries(['new-2']), 1)
  assert.deepEqual(next.entries.map((entry) => entry.name), ['old-2', 'new-1', 'new-2'],
    '新提交保持热端，已兑现承诺进入正常淘汰')
})

test('恢复失败后的零命中提交不得用空快照覆盖原有发现记录', () => {
  let reads = 0
  const discovery = store({
    maxDiscovered: 5,
    restore: () => {
      reads += 1
      return reads === 1 ? RESTORE_PENDING : entries(['kept'])
    },
  })
  const agent = { id: 'zero-hit' }
  assert.throws(() => discovery.commit(agent, [], 0), /no discovery was committed/)
  const recovered = discovery.commit(agent, [], 0)
  assert.deepEqual(recovered.entries.map((entry) => entry.name), ['kept'])
  assert.deepEqual(recovered.discoveredNow, [])
})

test('恢复种子受运行期上限约束（上游有界上限比 maxDiscovered 大，不能借恢复超预算）', () => {
  const discovery = store({ maxDiscovered: 2, restore: () => entries(['1', '2', '3', '4']) })
  assert.deepEqual(discovery.snapshot({ id: 'a' }), ['3', '4'], '保留最新的这一段')
})

test('承诺保护：刚交给模型的工具不因下一次登录式淘汰被收回，直到真的被调用', () => {
  const discovery = store({ maxDiscovered: 2 })
  const agent = { id: 'a' }
  discovery.discover(agent, entries(['t1']))
  discovery.claim(agent, entries(['t1']))
  // 直接调用一次不相关的工具都不会淘汰它；只有下一次"发现提交"才会触发收敛。
  discovery.discover(agent, entries(['t2']))
  discovery.claim(agent, entries(['t2']))
  discovery.evict(agent)
  assert.deepEqual(discovery.snapshot(agent), ['t1', 't2'], '未使用的承诺不得被淘汰')
  // 真的用了 t1：承诺兑现，LRU 也刷新，此时它才回到可淘汰池。
  discovery.admitCall(agent, 't1', 'identity:t1')
  discovery.discover(agent, entries(['t3']))
  discovery.claim(agent, entries(['t3']))
  discovery.evict(agent)
  assert.deepEqual(discovery.snapshot(agent), ['t2', 't3'], 't2 仍被承诺保护；t1 已兑现承诺，是最冷的那个，先被淘汰')
})

test('admitCall 只刷新已发现的工具：把一次性试探记成热点是错的', () => {
  const discovery = store()
  const agent = { id: 'a' }
  discovery.discover(agent, entries(['a', 'b']))
  assert.equal(discovery.admitCall(agent, 'ghost', 'identity:ghost'), false)
  assert.deepEqual(discovery.snapshot(agent), ['a', 'b'])
  discovery.admitCall(agent, 'a', 'identity:a')
  assert.deepEqual(discovery.snapshot(agent), ['b', 'a'], 'LRU 顺序跟着使用走')
})

test('evict 的 cap 抬到本批长度：一次 select 超过上限时不得淘汰本批', () => {
  const discovery = store({ maxDiscovered: 2 })
  const agent = { id: 'a' }
  const batch = entries(['1', '2', '3'])
  const fresh = discovery.discover(agent, batch)
  discovery.claim(agent, batch)
  discovery.evict(agent, fresh.length)
  assert.deepEqual(discovery.snapshot(agent), ['1', '2', '3'], '本批在自己的结果里必须全部可用')
  // 下一批按正常上限回落：promise 保护最近 2 个，最旧的 1 被淘汰。
  discovery.discover(agent, entries(['4']))
  discovery.claim(agent, entries(['4']))
  discovery.evict(agent, 1)
  assert.equal(discovery.size(agent), 2)
  assert.deepEqual(discovery.snapshot(agent), ['3', '4'])
})

test('弹性保护只活在当前运行期，恢复快照不携带额外名额', () => {
  const first = store({ maxDiscovered: 2, extraProtection: 1 })
  const agent = { id: 'persist-base-only' }
  first.commit(agent, entries(['a', 'b']), 2)
  used(first, agent, 'a')
  used(first, agent, 'b')
  const committed = first.commit(agent, entries(['c']), 1)
  assert.deepEqual(committed.entries.map((entry) => entry.name), ['b', 'c'])
  assert.deepEqual(first.snapshot(agent), ['a', 'b', 'c'], '当前运行期仍可调用额外保护项')
  assert.equal(committed.size, 3)

  const second = store({
    maxDiscovered: 2,
    extraProtection: 1,
    restore: () => committed.entries,
  })
  const restored = { id: 'restored' }
  assert.deepEqual(second.snapshot(restored), ['b', 'c'], '重装不得从保护恢复额外权限')
})

test('collections 分离两组、按当前 managed 身份过滤，恢复未完成返回 null', () => {
  const discovery = store({ maxDiscovered: 2, extraProtection: 1 })
  const agent = { id: 'separate' }
  discovery.commit(agent, entries(['a', 'b']), 2, { admitted: admitted('a', 'b') })
  used(discovery, agent, 'a')
  used(discovery, agent, 'b')
  discovery.commit(agent, entries(['c']), 1, { admitted: admitted('a', 'b', 'c') })

  assert.deepEqual(discovery.collections(agent, admitted('a', 'b', 'c')), {
    base: [{ name: 'c', identity: 'identity:c' }, { name: 'b', identity: 'identity:b' }],
    protected: [{ name: 'a', identity: 'identity:a' }],
  })
  assert.deepEqual(discovery.collections(agent, admitted('c')), {
    base: [{ name: 'c', identity: 'identity:c' }],
    protected: [],
  })
  const rawBefore = discovery.rawCollections(agent)
  assert.deepEqual(rawBefore, {
    base: [{ name: 'c', identity: 'identity:c' }, { name: 'b', identity: 'identity:b' }],
    protected: [{ name: 'a', identity: 'identity:a' }],
  })
  assert.equal(discovery.collectionOf(agent, 'a', 'identity:a'), 'protected')
  assert.equal(discovery.collectionOf(agent, 'b', 'identity:b'), 'base')
  discovery.reconcile(agent, new Map([
    ['a', { identity: 'identity:changed' }],
    ['b', { identity: 'identity:b' }],
    ['c', { identity: 'identity:c' }],
  ]), new Set(['a', 'b', 'c']))
  assert.deepEqual(discovery.rawCollections(agent), {
    base: [{ name: 'c', identity: 'identity:c' }, { name: 'b', identity: 'identity:b' }],
    protected: [],
  }, '未按新资格过滤的 before 能看到刚被 reconcile 移出的旧身份')

  let reads = 0
  const pending = store({
    restore: () => {
      reads += 1
      return reads === 1 ? RESTORE_PENDING : entries(['kept'])
    },
  })
  assert.equal(pending.collections({ id: 'pending' }, new Map()), null)
  assert.deepEqual(pending.collections({ id: 'pending' }, new Map([['kept', 'identity:kept']])), {
    base: [{ name: 'kept', identity: 'identity:kept' }],
    protected: [],
  })
  let rawReads = 0
  const pendingRaw = store({
    restore: () => {
      rawReads += 1
      return rawReads === 1 ? RESTORE_PENDING : entries(['kept'])
    },
  })
  assert.equal(pendingRaw.rawCollections({ id: 'pending-raw' }), null)
})

test('权限撤回、身份变化或转常驻会释放额外保护，基础项的暂时缺席仍按原契约保留', () => {
  const discovery = store({ maxDiscovered: 2, extraProtection: 1 })
  const agent = { id: 'reconcile-protected' }
  discovery.commit(agent, entries(['a', 'b']), 2)
  used(discovery, agent, 'a')
  used(discovery, agent, 'b')
  discovery.commit(agent, entries(['c']), 1)
  assert.deepEqual(discovery.snapshot(agent), ['a', 'b', 'c'])

  const changed = new Map([
    ['a', { identity: 'identity:new' }],
    ['b', { identity: 'identity:b' }],
    ['c', { identity: 'identity:c' }],
  ])
  discovery.reconcile(agent, changed, new Set(['a', 'b', 'c']))
  assert.deepEqual(discovery.snapshot(agent), ['b', 'c'], '保护项换身份后不得保留')

  const retry = store({ maxDiscovered: 2, extraProtection: 1 })
  const retryAgent = { id: 'reconcile-managed' }
  retry.commit(retryAgent, entries(['a', 'b']), 2)
  used(retry, retryAgent, 'a')
  used(retry, retryAgent, 'b')
  retry.commit(retryAgent, entries(['c']), 1)
  retry.reconcile(retryAgent, new Map([
    ['a', { identity: 'identity:a' }],
    ['b', { identity: 'identity:b' }],
    ['c', { identity: 'identity:c' }],
  ]), new Set(['b', 'c']))
  assert.deepEqual(retry.snapshot(retryAgent), ['b', 'c'], '转常驻后释放额外名额')

  retry.reconcile(retryAgent, new Map([['b', { identity: 'identity:b' }]]), new Set(['b']))
  assert.deepEqual(retry.snapshot(retryAgent), ['b', 'c'], '基础项暂时不在当前准入时仍保留原发现证据')
})

test('保护项重新进入基础集合时即使没有新发现，也报告活跃集合变化', () => {
  const discovery = store({ maxDiscovered: 2, extraProtection: 1 })
  const agent = { id: 'reenter' }
  const all = admitted('a', 'b', 'c')
  discovery.commit(agent, entries(['a', 'b']), 2, { admitted: all })
  used(discovery, agent, 'a')
  discovery.commit(agent, entries(['c']), 1, { admitted: all })
  assert.deepEqual(discovery.snapshot(agent).sort(), ['a', 'b', 'c'])

  const committed = discovery.commit(agent, entries(['a']), 1, { admitted: all })
  assert.deepEqual(committed.discoveredNow, [], '重入基础集合不算真正新增')
  assert.equal(committed.activeChanged, true, 'b 被淘汰必须驱动注册/呈现重新同步')
  assert.deepEqual(discovery.snapshot(agent).sort(), ['a', 'c'])
  assert.equal(discovery.hasActiveIdentity(agent, 'a', 'identity:a'), true,
    '基础集合和保护集合共用同一个身份查询入口')
  assert.equal(discovery.hasActiveIdentity(agent, 'a', 'identity:wrong'), false)
})

test('同一步多次搜索保留已交付工具的并集，跨步零命中不触发收敛', () => {
  const discovery = store({ maxDiscovered: 2, extraProtection: 0 })
  const agent = { id: 'parallel-search' }
  const firstStep = { declarations: [] }
  const secondStep = { declarations: [] }
  discovery.commit(agent, entries(['a', 'b']), 2, { step: firstStep })
  discovery.commit(agent, entries(['c']), 1, { step: firstStep })
  assert.deepEqual(discovery.snapshot(agent).sort(), ['a', 'b', 'c'])

  const miss = discovery.commit(agent, [], 0, { step: secondStep })
  assert.equal(miss.activeChanged, false)
  assert.deepEqual(miss.entries, entries(['a', 'b', 'c']))

  discovery.commit(agent, entries(['d']), 1, { step: secondStep })
  assert.deepEqual(discovery.snapshot(agent).sort(), ['c', 'd'])
})

test('提交时按当前受管身份过滤保护候选，失去资格的近期使用项不能占名额', () => {
  const discovery = store({ maxDiscovered: 2, extraProtection: 1 })
  const agent = { id: 'eligibility' }
  const all = admitted('a', 'b', 'c', 'd')
  discovery.commit(agent, entries(['a', 'b']), 2, { admitted: all })
  used(discovery, agent, 'a')
  discovery.commit(agent, entries(['c']), 1, { admitted: all })
  used(discovery, agent, 'b')

  discovery.commit(agent, entries(['d']), 1, { admitted: admitted('a', 'c', 'd') })
  assert.equal(discovery.hasActiveIdentity(agent, 'a', 'identity:a'), true)
  assert.equal(discovery.hasActiveIdentity(agent, 'b', 'identity:b'), false)
  assert.deepEqual(discovery.snapshot(agent).sort(), ['a', 'c', 'd'])
})


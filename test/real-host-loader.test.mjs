import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync } from 'node:fs'
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { pluginModuleUrl } from '../test-support/plugin-under-test.mjs'
import {
  createLoaderHost,
  FIXTURE_SERVER,
  FIXTURE_SERVER_ENV_PROBE,
  MCP_NAME,
  TEST_TIMEOUT_MS,
  waitFor,
} from '../test-support/loader-host.mjs'
import { toolList, toolNames, toolNamed } from '../test-support/tool-read.mjs'

const { DEFAULTS } = await import(pluginModuleUrl('lib/tool-search-runtime.js'))
const { readToolSearchSettingsFromPatch } = await import(pluginModuleUrl('lib/tool-search-settings.js'))
const { readManagedMcpServers } = await import(pluginModuleUrl('lib/mcp-config.js'))

// 这一组用例打的是 **O1 的生产形状**：真 cordis Context + 真 Loader + **官方 mountRootInclude**
// 挂的根 Include + 真 ToolRuntime + 真 mcp-client 连**真 stdio 子进程**。
//
// 为什么不能用手写夹具：条目的生命周期契约（谁建、谁删、删除时宿主的卸载钩子会写什么）
// 全在 loader 与 include 内部，桩上给 loader 补一个 create/remove 只能证明"插件调用了它"。
// 前两轮用真金白银换来的教训就在 docs/mcp-tool-search-design.md §12.1：夹具全绿、真宿主炸。

test('real loader host: add() applies the new row through the profile composition, so the server connects without a host restart', { timeout: TEST_TIMEOUT_MS }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-o1-add-'))
  const server = join(root, 'fixture-server.mjs')
  const sentinel = join(root, 'beta-exited')
  await writeFile(server, FIXTURE_SERVER)
  // 开局：patch 里只有 fixture 一台，根 Include 按 profile 组合把它挂起来（= 生产形状）。
  const host = await createLoaderHost(
    `- insert:\n    - id: mcp-fixture\n      name: '${MCP_NAME}'\n      config:\n        transport: stdio\n        serverName: fixture\n        command: ${process.execPath}\n        args: [ '${server}', '${join(root, 'fixture-exited')}' ]\n`,
  )
  try {
    const connected = await waitFor(() => host.toolNames().includes('mcp__fixture__echo'))
    assert.ok(connected, '前置条件：patch 行里的条目必须真的连上')

    const result = await host.manager.add({ name: 'beta', transport: 'stdio', command: process.execPath, args: [server, sentinel] })
    // 结构化结果：盘上与运行中**同一事实**，两半都要如实报。
    assert.equal(result.persisted, 'applied', 'add 必须报"盘上已写"')
    assert.equal(result.live, 'applied', 'add 必须报"运行中已生效"（not skipped/failed）')
    assert.match(result.note, /开始连接/)
    assert.doesNotMatch(result.note, /重启后生效/, '连上了就不该再让用户重启')

    // 1. 组合应用之后条目在 loader 里，且 id 与 patch 行一致（resolveManagedEntry 靠它认人）。
    const created = host.entries().filter((entry) => entry.options.config?.serverName === 'beta')
    assert.equal(created.length, 1, 'add 必须让条目真的进 loader')
    assert.equal(created[0].options.id, 'mcp-beta', '条目 id 必须与 patch 行一致（resolveManagedEntry 靠它认人）')

    // 2. 工具真的进了活视图（不需要重启进程）。
    assert.ok(
      await waitFor(() => host.toolNames().includes('mcp__beta__echo')),
      'add 之后新服务器的工具必须立刻可见',
    )

    // 3. 面板必须把它认成"自己管的、连上了"——否则用户既不能改也不能卸。
    const row = (await host.manager.list()).servers.find((server) => server.serverName === 'beta')
    assert.equal(row.managed, true, 'patch 行里的条目不得被划成 external')
    assert.equal(row.phase, 'connected')
    assert.equal(row.toolCount, 1)

    // 4. 只有一份配置行，而且 **base 配置一个字节都不该动**：reconcile 走的是 include 的
    //    patch 层，不是把已应用树写回 cordis.yml（那会造成下次启动 base 一份 + insert 一份）。
    assert.equal((await readFile(host.patch, 'utf8').then((text) => text.match(/serverName: beta/g) || [])).length, 1)
    assert.equal(await readFile(host.baseConfig, 'utf8'), '[]\n', '应用 patch 不得把行烙进 base 配置')
  } finally {
    await host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})

test('real loader host: patch 行由 profile 组合挂载，base 配置全程不被写回', { timeout: TEST_TIMEOUT_MS }, async () => {
  // 这条守的是 rc.5（loader 1.0.6）的一个真实陷阱：插件卸载时 `entry.parent.tree.write()`
  // 对 include 子树条目就是 `Include.write()`，写的是**已应用树**（base + patch 行）。于是
  // "删一台服务器"可能把兄弟服务器的 patch 行烙进 base 配置，下次启动重复插入。
  // 断言方向：任何一次行变更之后，base 都还是原样。
  const root = await mkdtemp(join(tmpdir(), 'dsh-o1-rootwrite-'))
  const server = join(root, 'fixture-server.mjs')
  await writeFile(server, FIXTURE_SERVER)
  const host = await createLoaderHost(
    `- insert:\n    - id: mcp-fixture\n      name: '${MCP_NAME}'\n      config:\n        transport: stdio\n        serverName: fixture\n        command: ${process.execPath}\n        args: [ '${server}', '${join(root, 'fixture-exited')}' ]\n`,
  )
  try {
    assert.ok(await waitFor(() => host.toolNames().includes('mcp__fixture__echo')), '前置条件：条目必须真的连上')
    assert.equal(await readFile(host.baseConfig, 'utf8'), '[]\n')

    await host.manager.setDisabled('fixture', true)
    assert.equal(await readFile(host.baseConfig, 'utf8'), '[]\n', '禁用不得写回 base 配置')
    await host.manager.setDisabled('fixture', false)
    assert.equal(await readFile(host.baseConfig, 'utf8'), '[]\n', '启用不得写回 base 配置')
    await host.manager.add({ name: 'extra', transport: 'stdio', command: process.execPath, args: [server, join(root, 'extra-exited')] })
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(await readFile(host.baseConfig, 'utf8'), '[]\n', '新增不得写回 base 配置')
    await host.manager.removeServer('extra')
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(await readFile(host.baseConfig, 'utf8'), '[]\n', '移除不得把其余 patch 行烙进 base 配置')
  } finally {
    await host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})

test('real loader host: removeServer() stops the live entry and its stdio subprocess', { timeout: TEST_TIMEOUT_MS }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-o1-remove-'))
  const server = join(root, 'fixture-server.mjs')
  const sentinel = join(root, 'fixture-exited')
  await writeFile(server, FIXTURE_SERVER)
  const host = await createLoaderHost(
    `- insert:\n    - id: mcp-fixture\n      name: '${MCP_NAME}'\n      config:\n        transport: stdio\n        serverName: fixture\n        command: ${process.execPath}\n        args: [ '${server}', '${sentinel}' ]\n`,
  )
  try {
    assert.ok(await waitFor(() => host.toolNames().includes('mcp__fixture__echo')), '前置条件：条目必须真的连上')
    assert.equal(existsSync(sentinel), false, '前置条件：子进程还活着')

    const result = await host.manager.removeServer('fixture')
    assert.match(result.note, /停止运行中的连接/)

    assert.equal(host.entries().some((entry) => entry.options.id === 'mcp-fixture'), false, 'loader 条目必须被移除')
    assert.equal(host.toolNames().includes('mcp__fixture__echo'), false, '工具必须从活视图里消失')
    assert.ok(await waitFor(() => existsSync(sentinel)), 'stdio 子进程必须退出（哨兵文件为证）')
    assert.doesNotMatch(await readFile(host.patch, 'utf8'), /serverName: fixture/, 'patch 行也要删掉')
  } finally {
    await host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})

test('real loader host: add() rolls the patch back when the loader entry fails to start', { timeout: TEST_TIMEOUT_MS }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-o1-rollback-'))
  // 真实失败：failOnStartupError + 一起来就退出的启动命令 → mcp-client 的 apply 抛出
  // （dsh-mcp-client/lib/index.js：`if (outcome.error !== void 0 && config.failOnStartupError) throw`）。
  // 用一个真存在的二进制（node）而不是不存在的路径：后者在 Windows 上会让 cmd.exe
  // 往测试输出里喷一行 "is not recognized"，而这里要的只是"连接建立不起来"。
  const host = await createLoaderHost('[]\n')
  try {
    const before = await readFile(host.patch, 'utf8')
    await assert.rejects(
      () => host.manager.add({
        name: 'broken',
        transport: 'stdio',
        command: process.execPath,
        args: ['--eval', 'process.exit(3)'],
        failOnStartupError: true,
      }),
      /initial connection or tool synchronization failed/,
    )
    assert.equal(await readFile(host.patch, 'utf8'), before, 'create 失败必须把 patch 写回原样（不留半套状态）')
    assert.equal(
      host.entries().some((entry) => entry.options.config?.serverName === 'broken'),
      false,
      '失败的条目不得留在 loader 里',
    )
  } finally {
    await host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})

test('real loader host: env expressions are evaluated for the live entry, not passed through as literal text', { timeout: TEST_TIMEOUT_MS }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-o1-env-'))
  const server = join(root, 'fixture-server.mjs')
  const dump = join(root, 'env-dump.txt')
  await writeFile(server, FIXTURE_SERVER_ENV_PROBE)
  // 环境变量表达式是**生产契约**（`${VAR}` 必须求值，不能原样透传给子进程）。期望值必须来自
  // 进程环境本身，而不是复述实现或依赖某台机器恰好有 HOME：
  // 旧写法用 `${HOME}` + `process.env.HOME.replace(...)`，在 Windows 上 HOME 未定义，
  // 断言先炸在测试自己身上——那是环境依赖，不是被测行为。这里用测试专有的随机变量：
  // 值由本进程环境给（边界输入），子进程 dump 出来（真实结果），随机串让"原样透传"无从蒙对。
  const marker = randomUUID()
  process.env.DSH_TEST_ENV_MARKER = marker
  const host = await createLoaderHost('[]\n')
  try {
    // 归一化把 `${VAR}` 变成内部 `!!js (process.env.VAR ?? "")`。
    await host.manager.add({
      name: 'withenv',
      transport: 'stdio',
      command: process.execPath,
      args: [server, join(root, 'unused'), dump],
      env: { MARKER: '${DSH_TEST_ENV_MARKER}' },
    })
    assert.ok(await waitFor(() => existsSync(dump)), '新服务器必须真的连上')
    assert.match(await readFile(dump, 'utf8'), new RegExp(`MARKER=${marker}`),
      'env 表达式必须被求值：loader 只对 { __jsExpr } 求值，raw 字符串原样透传给子进程')
  } finally {
    delete process.env.DSH_TEST_ENV_MARKER
    await host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})

test('real loader host: installBuiltins() appends live loader entries for the selected builtins', { timeout: TEST_TIMEOUT_MS }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-o1-builtins-'))
  const host = await createLoaderHost('[]\n')
  try {
    const result = await host.manager.installBuiltins({ ids: ['exa'] })
    assert.deepEqual(result.added, ['exa'])
    assert.equal(result.live, 'applied', '内置条目必须由组合真的挂起来（不是只写盘）')
    assert.match(result.note, /开始连接/)

    // 追加的条目必须真的进 loader（旧行为只写盘，点完"安装"连不上也没工具）。
    const created = host.entries().filter((entry) => entry.options.config?.serverName === 'exa')
    assert.equal(created.length, 1, 'installBuiltins 必须在 loader 里创建条目')
    assert.equal(created[0].options.id, 'mcp-exa', '条目 id 必须与 patch 行一致')
    // 行的归属由 profile 组合决定（include 子树），插件不再自己在 loader 根部造条目。
    const includeTree = host.ctx.loader.resolve('include').subtree
    assert.ok([...includeTree.entries()].includes(created[0]), '条目必须由 include 组合持有（不是插件手搭的根条目）')
    assert.equal(created[0].options.config.url, 'https://mcp.exa.ai/mcp')

    // 连接本身不在这里断言（要打真实网络）：连什么、怎么连由 add 那条用例的真夹具覆盖，
    // 这条只钉"条目进了 loader"这件新发生的事。
    assert.match(await readFile(host.patch, 'utf8'), /serverName: exa/)
  } finally {
    await host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})

// 真实安装形态（`dsh plugin add` → 进 bundles）：那条 insert 住在**包自己的** cordis.patch.yml
// （bundle 层），用户 profile 的 patch 里根本没有我们这条。早期实现要求它存在，于是主安装路径下
// 行内单台延迟开关（1.8.1）：面板行上那颗「延迟 / 全量」芯片直接调 setDefer。
// 这条钉三件真机才有的事：① 只改被点的那一台（不误伤旁边那台）；② 磁盘上新值、内存活条目
// 也同步（deferServersOf 读的是 entry.options.config.defer，只写盘不改内存 = 改了不生效）；
// ③ 名字对不上时必须**报错**，不能静默 no-op。
test('real loader host: 单台延迟开关只改那一台，并同步内存活条目', { timeout: TEST_TIMEOUT_MS }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-o1-setdefer-'))
  const server = join(root, 'fixture-server.mjs')
  await writeFile(server, FIXTURE_SERVER)
  const patchBody = [
    '- insert:',
    '  - id: mcp-alpha',
    `    name: '${MCP_NAME}'`,
    '    config:',
    '      transport: stdio',
    '      serverName: alpha',
    `      command: ${process.execPath}`,
    `      args: [ '${server}', '${join(root, 'alpha-exited')}' ]`,
    '  - id: mcp-beta',
    `    name: '${MCP_NAME}'`,
    '    config:',
    '      transport: stdio',
    '      serverName: beta',
    `      command: ${process.execPath}`,
    `      args: [ '${server}', '${join(root, 'beta-exited')}' ]`,
    '      defer: true',
    '',
  ].join('\n')
  const host = await createLoaderHost(patchBody)
  try {
    await waitFor(() => host.toolNames().includes('mcp__beta__echo'))
    const deferOf = async (name) => (await host.manager.list()).servers.find((row) => row.serverName === name)?.deferConfigured
    assert.equal(await deferOf('beta'), 'deferred', '前置：beta 的 legacy defer:true 让它默认延迟')
    assert.equal(await deferOf('alpha'), 'resident', '前置：alpha 没写 defer，默认常驻')

    const result = await host.manager.setDefer({ name: 'alpha', defer: true })
    assert.equal(result.changed, 1, '只该改一台')
    assert.match(result.note, /alpha/)

    // ① 盘上：alpha 的组级值落盘，beta 的旧 defer 一个字节不动（它只是读侧输入）。
    //    用**生产解析器**读回来，断言的是“面板读到的配置”，不是 YAML 文本长什么样。
    const written = await readFile(host.patch, 'utf8')
    const parsedRows = readManagedMcpServers(written).servers
    assert.equal(parsedRows.find((row) => row.name === 'alpha').defer, undefined, '旧 defer 不该再被服务器级开关写入')
    assert.equal(parsedRows.find((row) => row.name === 'beta').defer, true, 'beta 的旧 defer 必须原样保留')
    assert.match(written, /groups:\n\s+alpha: deferred/)
    assert.equal(await deferOf('alpha'), 'deferred')
    assert.equal(await deferOf('beta'), 'deferred', 'beta 本来就在延迟，不该被这次操作带成别的值')

    // ② 内存活策略同步：loadingPolicy 读的是 globalToolLoading，不是 entry.options.config.defer。
    //    只写盘不改内存 = 运行中的会话读旧值（这条不变量在 1.8 曾以旧字段验证过）。
    assert.equal(host.manager.globalToolLoading.groups.alpha, 'deferred')

    // ③ 名字不存在：明确报错，不静默 no-op。
    await assert.rejects(host.manager.setDefer({ name: 'ghost', defer: true }), /没有这个 MCP/)
    // 反向再切回来，别把 beta 一起带走。
    await host.manager.setDefer({ name: 'alpha', defer: false })
    assert.equal(await deferOf('alpha'), 'resident')
    assert.equal(await deferOf('beta'), 'deferred')
  } finally {
    await host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})

// 面板保存必然失败——而 `call()` 不抛错，失败还被 UI 当成成功（真机点一次才发现）。
test('real loader host: 插件按 bundle 安装（patch 里没有自己的条目）时，保存追加 id 定向覆盖并当场生效', { timeout: TEST_TIMEOUT_MS }, async () => {
  const patchBody = [
    '# 用户自己的 patch：只有别的插件的配置',
    '- id: ui-settings-general',
    '  name: "@deepseek-ai/dsh-client-ui-settings-general"',
    '  config:',
    '    welcomeNoticeVersion: 2026-09-28.1',
    '',
  ].join('\n')
  const host = await createLoaderHost(patchBody)
  try {
    const registered = () => toolList(host.tools).find((schema) => schema.name === 'tool_search')
    assert.match(registered().parameters.properties.max_results.description, /\(1-10\)/)

    const saved = await host.manager.updateToolSearchSettings({ settings: { maxResults: 6 } })
    // 目录预算写**字面** undefined：跟 DEFAULTS 比等于自己跟自己比，默认值哪天被改回数字也测不出来。
    assert.deepEqual(saved.settings, {
      maxResults: 6,
      maxCatalogChars: undefined,
      maxDiscovered: DEFAULTS.maxDiscovered,
      extraProtection: DEFAULTS.extraProtection,
    })

    const written = await readFile(host.patch, 'utf8')
    assert.match(written, /welcomeNoticeVersion/, '别人的条目不受影响')
    assert.match(written, /- id: mcp-manager-ui/, '必须追加一条 id 定向覆盖（宿主的 patch 语义会把它合并进 bundle 层那条）')
    assert.doesNotMatch(written, /name: dsh-toolbox-ui/, '不能 insert 第二个插件实例——那会把面板挂两遍')
    assert.deepEqual(
      readToolSearchSettingsFromPatch(written, { name: 'dsh-toolbox-ui', id: 'mcp-manager-ui' }),
      { maxResults: 6 },
    )
    assert.match(registered().parameters.properties.max_results.description, /\(1-6\)/, '同一进程里当场生效')
  } finally {
    await host.cleanup()
  }
})

// ── C2：延迟加载参数（面板表单 → 插件自己的 patch 行 → 运行中生效）──
//
// 为什么必须在这一组里：C2 的落点是**插件自己那条 patch 条目的 config**，而"改配置怎么生效"
// 完全取决于真实 loader 的形状——patch 文件不会被热加载，所以"只写盘"等于改了没反应。
// 夹具里给一个假 loader 只能证明"插件调用了写盘函数"，那正是设计文档 §12.1 记过的坑。
// 这一条覆盖的是**手写 insert 条目**的形态（条目就在用户 patch 里）。
// 变更型 RPC 的共同结果契约：写盘事实与运行中事实分开报。面板据此显示"已保存但未生效"，
// 所以这组字段不是装饰——缺一个就分不清"写了没生效"与"根本没写"。
// 这里逐个真调（真 loader + 真 mcp-client），断言在**真实返回形状**上，而不是 describe 一份文档。
test('每个变更型 RPC 都返回 persisted / live / diagnostics', { timeout: TEST_TIMEOUT_MS }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-o1-results-'))
  const server = join(root, 'fixture-server.mjs')
  const sentinel = join(root, 'a-exited')
  await writeFile(server, FIXTURE_SERVER)
  const host = await createLoaderHost(
    `- insert:\n    - id: mcp-a\n      name: '${MCP_NAME}'\n      config:\n        transport: stdio\n        serverName: a\n        command: ${process.execPath}\n        args: [ '${server}', '${sentinel}' ]\n`,
  )
  const assertResult = (label, result, expected) => {
    assert.ok(['applied', 'unchanged', 'rolled-back', 'failed'].includes(result.persisted), `${label}.persisted=${result.persisted}`)
    assert.ok(['applied', 'unchanged', 'skipped', 'failed'].includes(result.live), `${label}.live=${result.live}`)
    assert.ok(Array.isArray(result.diagnostics), `${label}.diagnostics 必须是数组`)
    for (const entry of result.diagnostics) {
      assert.equal(typeof entry.code, 'string', `${label} 的诊断必须带 code`)
      assert.equal(typeof entry.message, 'string', `${label} 的诊断必须带 message`)
    }
    // 只验"值在枚举内"是不够的：返回 failed 也能过。调用点给了期望值就必须逐字命中。
    if (expected !== undefined) {
      assert.equal(result.persisted, expected.persisted, `${label}.persisted 必须是 ${expected.persisted}`)
      assert.equal(result.live, expected.live, `${label}.live 必须是 ${expected.live}`)
    }
    // note 是可选的人类文案（读类字段不需要）；三字段才是契约。
  }
  try {
    assert.ok(await waitFor(() => host.toolNames().includes('mcp__a__echo')), '前置条件：行必须真的连上')
    assertResult('add', await host.manager.add({ name: 'b', transport: 'stdio', command: process.execPath, args: [server, join(root, 'b-exited')] }), { persisted: 'applied', live: 'applied' })
    assertResult('disable', await host.manager.disable('b'), { persisted: 'applied', live: 'applied' })
    assertResult('enable', await host.manager.enable('b'), { persisted: 'applied', live: 'applied' })
    // 这条 update 只带 `directTools`（映射成 disabled:false，而服务器刚被启用），连接字段一字未改，
    // 所以盘上无变化（unchanged），运行中的遮罩照样应用（applied）。
    assertResult('update', await host.manager.update({ name: 'b', transport: 'stdio', command: process.execPath, args: [server, join(root, 'b-exited')], directTools: true }), { persisted: 'unchanged', live: 'applied' })
    assertResult('setDefer', await host.manager.setDefer({ name: 'b', defer: true }), { persisted: 'applied', live: 'applied' })
    assertResult('setDeferAll', await host.manager.setDeferAll({ defer: false }), { persisted: 'applied', live: 'applied' })
    // 重连不改配置：盘上 unchanged，运行中确实重建了连接。
    assertResult('reconnect', await host.manager.reconnect('b'), { persisted: 'unchanged', live: 'applied' })
    assertResult('importJson', await host.manager.importJson({ mode: 'merge', json: { mcpServers: {} } }))
    assertResult('updateToolSearchSettings', await host.manager.updateToolSearchSettings({ settings: { maxResults: 12 } }), { persisted: 'applied', live: 'applied' })
    // 同一份值再存一次：盘上不该再写（persisted=unchanged），运行值已经等于目标（live=unchanged）。
    // 这条比"字段齐全"更硬：它钉住的是这两个字段的**语义**，而不只是形状。
    const repeatSettings = await host.manager.updateToolSearchSettings({ settings: { maxResults: 12 } })
    assert.equal(repeatSettings.persisted, 'unchanged', '内容没变的保存不得再写一次盘')
    assert.equal(repeatSettings.live, 'unchanged', '运行值已等于目标时必须报 unchanged，而不是 applied')
    assertResult('updateToolLoadingSettings', await host.manager.updateToolLoadingSettings({ policy: { tools: { read: 'deferred' } } }))
    const repeatPolicy = await host.manager.updateToolLoadingSettings({ policy: { tools: { read: 'deferred' } } })
    assert.equal(repeatPolicy.live, 'unchanged', '策略没变的保存同样不得报"已生效"')
    // 自定义分组与策略是**两个兄弟键**：各写各的，互不重置。
    // 回归：MCP 芯片走 writablePolicy 整份重写 toolLoading，分组若塞在里面会被抹掉。
    assertResult('updateToolLoadingSettings(customGroups)', await host.manager.updateToolLoadingSettings({
      customGroups: { 分组: { policy: 'deferred', tools: ['read'] } },
    }))
    const withGroups = await host.manager.toolLoadingSettings()
    assert.deepEqual(withGroups.customGroups, { 分组: { policy: 'deferred', tools: ['read'] } })
    assert.deepEqual(withGroups.policy.tools, { read: 'deferred' }, '写分组不得重置策略')
    assertResult('updateToolLoadingSettings(policy)', await host.manager.updateToolLoadingSettings({ policy: { tools: { read: 'resident' } } }))
    const afterPolicy = await host.manager.toolLoadingSettings()
    assert.deepEqual(afterPolicy.customGroups, { 分组: { policy: 'deferred', tools: ['read'] } }, '写策略不得抹掉分组')
    assertResult('removeServer', await host.manager.removeServer('b'))
  } finally {
    await host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})

test('real loader host: 面板改延迟参数 → 写进 plugin patch 并当场重装运行时（不重启）', { timeout: TEST_TIMEOUT_MS }, async () => {
  // 行必须连**真**夹具服务器：只写 `command: node` 时子进程会把 MCP 的 stdin 当脚本读，
  // 于是它既不握手也不退出——rc.1 的 mcp-client 在 dispose 时会等子进程收尾，测试就在
  // cleanup 上卡到超时（rc.5 那边恰好提前失败，所以没暴露）。夹具必须是能握手的进程。
  const root = await mkdtemp(join(tmpdir(), 'dsh-o1-settings-'))
  const server = join(root, 'fixture-server.mjs')
  await writeFile(server, FIXTURE_SERVER)
  const patchBody = [
    '# profile patch：注释必须原样保留',
    '- insert:',
    '  - id: mcp-manager-ui',
    '    name: dsh-toolbox-ui',
    '  - id: mcp-filesystem',
    "    name: '@deepseek-ai/dsh-mcp-client'",
    '    config:',
    '      transport: stdio',
    '      serverName: fs',
    `      command: ${process.execPath}`,
    `      args: [ '${server}', '${join(root, 'fs-exited')}' ]`,
    '',
  ].join('\n')
  const host = await createLoaderHost(patchBody)
  try {
    const DEFAULT_SETTINGS = {
      maxResults: DEFAULTS.maxResults,
      maxCatalogChars: DEFAULTS.maxCatalogChars,
      maxDiscovered: DEFAULTS.maxDiscovered,
      extraProtection: DEFAULTS.extraProtection,
    }
    const registered = () => toolList(host.tools).find((schema) => schema.name === 'tool_search')

    // 1) 读：没有配置时就是默认值（面板照这个渲染）。
    const initial = await host.manager.toolSearchSettings()
    assert.deepEqual(initial.settings, DEFAULT_SETTINGS)
    assert.deepEqual(initial.defaults, DEFAULT_SETTINGS)
    assert.deepEqual(initial.limits, {
      maxResults: { min: 1 },
      maxCatalogChars: { min: 1 },
      maxDiscovered: { min: 1 },
      extraProtection: { min: 0, max: 4 },
    }, '面板的输入范围必须随设置一起由宿主元数据提供')
    assert.match(registered().parameters.properties.max_results.description, new RegExp(`\\(1-${DEFAULTS.maxResults}\\)`))

    // 2) 写：三个都改，落盘是稀疏的（都≠默认，所以三个都写）。
    const saved = await host.manager.updateToolSearchSettings({ settings: { maxResults: 25, maxCatalogChars: 120, maxDiscovered: 25 } })
    assert.deepEqual(saved.settings, {
      maxResults: 25,
      maxCatalogChars: 120,
      maxDiscovered: 25,
      extraProtection: DEFAULTS.extraProtection,
    })
    const written = await readFile(host.patch, 'utf8')
    assert.match(written, /# profile patch：注释必须原样保留/, '注释不得被写丢')
    assert.match(written, /serverName: fs/, '别的条目一个字都不该动')
    assert.deepEqual(readToolSearchSettingsFromPatch(written, { name: 'dsh-toolbox-ui' }), {
      maxResults: 25,
      maxCatalogChars: 120,
      maxDiscovered: 25,
    })

    // 3) 生效：**同一个宿主进程**里注册的工具定义已换成新上限。
    //    这是 C2 的核心断言——只写盘不重装的话，运行值已是 25 而模型看到的上限还是 10，
    //    也就是"文件对了、行为没变"。
    assert.match(registered().parameters.properties.max_results.description, /\(1-25\)/,
      '改完参数后模型可见的工具定义必须跟着变：否则面板说生效了、模型看到的还是旧上限')
    assert.equal(toolList(host.tools).filter((schema) => schema.name === 'tool_search').length, 1,
      '重装不得留下两份 tool_search（先拆后装）')

    // 4) 回到默认 → 键被删掉，而不是写回 10/300/20。
    const reset = await host.manager.updateToolSearchSettings({ settings: DEFAULT_SETTINGS })
    assert.deepEqual(reset.settings, DEFAULT_SETTINGS)
    assert.doesNotMatch(await readFile(host.patch, 'utf8'), /toolSearch/, '等于默认的值不得落盘（将来调默认值才不会被老数字钉住）')
    assert.match(registered().parameters.properties.max_results.description, new RegExp(`\\(1-${DEFAULTS.maxResults}\\)`))

    // 5) 非法值：明确报错，且**盘上不动**（先校验再写）。
    const before = await readFile(host.patch, 'utf8')
    await assert.rejects(host.manager.updateToolSearchSettings({ settings: { maxResults: 0 } }), /maxResults/)
    assert.equal(await readFile(host.patch, 'utf8'), before, '非法值不得写进配置')
  } finally {
    await host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})

test('real loader host: a settings reload waits for the old discovery projection to release', { timeout: TEST_TIMEOUT_MS }, async () => {
  const host = await createLoaderHost('- insert:\n  - id: mcp-manager-ui\n    name: dsh-toolbox-ui\n')
  const releasing = Promise.withResolvers()
  const release = Promise.withResolvers()
  let registered = 0
  let update
  try {
    host.ctx.provide('sessionProjections', {
      async register() {
        const first = ++registered === 1
        return {
          stateOf: () => undefined,
          async dispose() { if (first) { releasing.resolve(); await release.promise } },
        }
      },
    })
    // The first save installs the projection service in the already running gateway.
    await host.manager.updateToolSearchSettings({ settings: { maxResults: 11 } })
    assert.equal(registered, 1)
    update = host.manager.updateToolSearchSettings({ settings: { maxResults: 12 } })
    await releasing.promise
    assert.equal(registered, 1, 'do not register the same key while the previous disposer is pending')
    release.resolve()
    const saved = await update
    assert.equal(saved.live, 'applied')
    assert.equal(registered, 2)
    assert.equal(saved.settings.maxResults, 12)
  } finally {
    release.resolve()
    await update?.catch(() => {})
    await host.cleanup()
  }
})

test('real loader host: 工具加载面板读到的是真实工具与理由（不是空列表）', { timeout: TEST_TIMEOUT_MS }, async () => {
  // 面板读的是"当前进程可见的工具 + 每个工具的决策"。这里曾经有一个真实缺陷：
  // 读取时没有 agent，决策回退成空工具表，于是面板永远显示"当前没有可管理的工具"。
  const patchBody = '- insert:\n  - id: mcp-manager-ui\n    name: dsh-toolbox-ui\n'
  const host = await createLoaderHost(patchBody)
  try {
    host.tools.register({
      name: 'read',
      description: 'read a file',
      parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object', additionalProperties: true }, render: (_a, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute() { return { ok: true }; },
    })

    const view = await host.manager.toolLoadingSettings()
    assert.equal(view.policy.mode, 'legacy', '面板不再写整体模式：legacy = MCP 仍由每台服务器自己的开关决定')
    assert.ok(view.tools.length >= 2, `必须列出真实工具（实际 ${view.tools.length}）`)
    const read = view.tools.find((row) => row.name === 'read')
    assert.ok(read, '注册过的工具要出现在列表里')
    assert.equal(read.kind, 'builtin', '非 MCP 工具归到 builtin 组')
    assert.equal(read.policy, 'resident', '默认常驻')
    assert.equal(read.reason, 'default-resident')
    assert.equal(view.tools.find((row) => row.name === 'tool_search').reason, 'protected', '搜索入口永远受保护')

    // 逐个把它点成"可搜索"：这才是这个功能唯一的开关。
    await host.manager.updateToolLoadingSettings({ policy: { tools: { read: 'deferred' } } })
    const after = await host.manager.toolLoadingSettings()
    assert.equal(after.tools.find((row) => row.name === 'read').policy, 'deferred')
    assert.equal(after.tools.find((row) => row.name === 'read').reason, 'global-tool')
    assert.equal(after.tools.find((row) => row.name === 'read').inheritedPolicy, read.policy, '删除本层覆盖后的结果必须与原始默认决策一致')

    // 再点回常驻：显式 resident 覆盖。
    await host.manager.updateToolLoadingSettings({ policy: { tools: { read: 'resident' } } })
    const back = await host.manager.toolLoadingSettings()
    assert.equal(back.tools.find((row) => row.name === 'read').policy, 'resident')
  } finally {
    await host.cleanup()
  }
})

test('real loader host: 插件加载前已存在的会话由宿主 agent 注册表补进来', { timeout: TEST_TIMEOUT_MS }, async () => {
  const host = await createLoaderHost('[]\n')
  try {
    // 真 scope：插件的"已存在会话"枚举按 **agent 作用域**读工具，假对象上的
    // ctx.tools.schemas 不是产品读面（0.3 也没有 schemas）。这里造一个真 scope，
    // 把 read 真的注册进去——这样这条用例证明的是"宿主注册表里的会话能被补进来"，
    // 而不是"假对象上的方法被调到"。
    const { createScope } = await import('@deepseek-ai/dsh-scope')
    let agentScope
    await host.ctx.plugin(Object.assign((inner) => { agentScope = createScope(inner, { preexistingSession: 1 }) }, { inject: ['tools'] }))
    agentScope.ctx.tools.register({
      name: 'read',
      description: 'read a file',
      parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object' }, render: () => [] },
      execute: async () => ({}),
    })
    const agent = { ctx: agentScope.ctx, session: { header: { cwd: host.root } } }
    // 模拟「插件已经加载，但会话早于插件」：没有 agent/created 事件，只有宿主注册表。
    host.ctx.provide('agents', { list: () => [agent] })
    const view = await host.manager.toolLoadingSettings()
    assert.ok(view.tools.some((row) => row.name === 'read'), '宿主注册表里的已存在会话必须被枚举到')
  } finally {
    await host.cleanup()
  }
})

test('real loader host: 拼错的参数键拒绝而不是被静默当成"恢复默认"', { timeout: TEST_TIMEOUT_MS }, async () => {
  // 加载期的 config schema 一直是 strict 的（拼错键当场报错），而保存走的 RPC 载荷
  // 只按已知键摘值——于是 `maxResutls` 这种拼写会**静默**变成 {}，把用户此前的设置
  // 一并当作"回默认"写掉。同一条配置的两条入口必须用同一套严格口径。
  const patchBody = '- insert:\n  - id: mcp-manager-ui\n    name: dsh-toolbox-ui\n'
  const host = await createLoaderHost(patchBody)
  try {
    await host.manager.updateToolSearchSettings({ settings: { maxResults: 30 } })
    const before = await readFile(host.patch, 'utf8')

    await assert.rejects(host.manager.updateToolSearchSettings({ settings: { maxResutls: 25 } }), /maxResutls/)
    await assert.rejects(host.manager.updateToolSearchSettings({ settings: { threshold: 15 } }), /threshold/)
    await assert.rejects(host.manager.updateToolSearchSettings({}), /settings/)
    await assert.rejects(host.manager.updateToolSearchSettings({ settings: [] }), /settings/)

    assert.equal(await readFile(host.patch, 'utf8'), before, '被拒的保存一个字都不该写')
    assert.equal((await host.manager.toolSearchSettings()).settings.maxResults, 30, '运行值也必须保持不变')
  } finally {
    await host.cleanup()
  }
})

test('real loader host: 并发保存后，运行值与盘上配置一致（不得只生效一半）', { timeout: TEST_TIMEOUT_MS }, async () => {
  // 复现过的缺陷：`live` 快照在等写锁之前取，锁后仍拿它判断 changed。两个标签页几乎同时
  // 保存时，后来的那次可能用过期快照判出"没变化"，于是盘上写成了 B，运行时却停在 A。
  const patchBody = '- insert:\n  - id: mcp-manager-ui\n    name: dsh-toolbox-ui\n'
  const host = await createLoaderHost(patchBody)
  try {
    const registered = () => toolList(host.tools).find((schema) => schema.name === 'tool_search')
    await Promise.all([
      host.manager.updateToolSearchSettings({ settings: { maxResults: 25 } }),
      host.manager.updateToolSearchSettings({ settings: { maxResults: 7 } }),
    ])

    const persisted = readToolSearchSettingsFromPatch(await readFile(host.patch, 'utf8'), { name: 'dsh-toolbox-ui' })
    // 不钉"哪一次最后写"（那是调度顺序，不是我们要的性质）：钉的是三方一致。
    assert.ok(persisted.maxResults === 25 || persisted.maxResults === 7, `盘上必须是两次保存之一，实际：${persisted.maxResults}`)
    const live = (await host.manager.toolSearchSettings()).settings.maxResults
    assert.equal(live, persisted.maxResults, '运行值必须等于盘上的值')
    assert.match(registered().parameters.properties.max_results.description, new RegExp(`\\(1-${persisted.maxResults}\\)`),
      '模型可见的上限也必须等于盘上的值')
  } finally {
    await host.cleanup()
  }
})

test('real loader host: update() 只改 disabled 时必须真的停掉条目，而不是只翻遮罩', { timeout: TEST_TIMEOUT_MS }, async () => {
  // 复现过的缺陷：`touchesConnection` 只比 `MANAGED_CONFIG_FIELDS`（mcp-client 的 config 字段），
  // 而 `disabled` 是 loader 条目的**外壳**字段，不在那份清单里。于是"禁用一台服务器"被判成
  // "纯遮罩变更"，走进 applyLive 分支：盘上写了 `disabled: true`，运行中的条目照旧启用、
  // 工具照旧可见，还回一句"立即生效"——盘上与运行中直接相反。
  const root = await mkdtemp(join(tmpdir(), 'dsh-disabled-'))
  const server = join(root, 'fixture-server.mjs')
  const sentinel = join(root, 'fixture-exited')
  await writeFile(server, FIXTURE_SERVER)
  const host = await createLoaderHost(
    `- insert:\n    - id: mcp-fixture\n      name: '${MCP_NAME}'\n      config:\n        transport: stdio\n        serverName: fixture\n        command: ${process.execPath}\n        args: [ '${server}', '${sentinel}' ]\n`,
  )
  try {
    assert.ok(await waitFor(() => host.toolNames().includes('mcp__fixture__echo')), '前置条件：fixture 必须真的连上')

    const result = await host.manager.update({
      name: 'fixture', transport: 'stdio', command: process.execPath, args: [server, sentinel], disabled: true,
    })
    assert.equal(result.persisted, 'applied', '禁用必须写进 profile patch')

    const live = host.entries().filter((entry) => entry.options.config?.serverName === 'fixture')
    assert.equal(live.length, 1, '条目仍然该在，只是被禁用')
    assert.equal(live[0].disabled, true,
      '盘上写了 disabled，运行中的条目也必须被禁用（否则"立即生效"是假话）')
    assert.equal(host.toolNames().includes('mcp__fixture__echo'), false, '被禁用的服务器不得再提供工具')
  } finally {
    await host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})

test('real loader host: 只翻延迟遮罩时，不得把「盘上已改、尚未重载」的条目热应用进来', { timeout: TEST_TIMEOUT_MS }, async () => {
  // 复现过的缺陷：`commitProfilePatches` 在写盘之前就解析组合 API，而解析会跑一次真 reconcile
  // （`probeComposition` 用它辨认"拿到的是不是宿主那一份模块实例"）。于是"翻一个布尔位"这种
  // 明确不改变行生命周期的操作，会把盘上还没重载的外部改动顺带应用掉——可能顺带重启
  // mcp-client（冷启动分钟级），而用户只是点了一下延迟开关。
  const root = await mkdtemp(join(tmpdir(), 'dsh-defermask-'))
  const server = join(root, 'fixture-server.mjs')
  await writeFile(server, FIXTURE_SERVER)
  const alphaExited = join(root, 'alpha-exited')
  const betaExited = join(root, 'beta-exited')
  const host = await createLoaderHost(
    `- insert:\n    - id: mcp-alpha\n      name: '${MCP_NAME}'\n      config:\n        transport: stdio\n        serverName: alpha\n        command: ${process.execPath}\n        args: [ '${server}', '${alphaExited}' ]\n`,
  )
  try {
    assert.ok(await waitFor(() => host.toolNames().includes('mcp__alpha__echo')), '前置条件：alpha 必须真的连上')

    // 外部改动：直接往 patch 追加一台 beta，不经过插件、也不触发重载。
    await appendFile(host.patch,
      `    - id: mcp-beta\n      name: '${MCP_NAME}'\n      config:\n        transport: stdio\n        serverName: beta\n        command: ${process.execPath}\n        args: [ '${server}', '${betaExited}' ]\n`)
    const betaEntries = () => host.entries().filter((entry) => entry.options.config?.serverName === 'beta')
    assert.equal(betaEntries().length, 0, '前置条件：外部改动此刻还没生效')

    const result = await host.manager.setDeferAll({ defer: true })
    assert.equal(result.live, 'applied', '延迟开关本身要立即生效')

    assert.equal(betaEntries().length, 0,
      '翻遮罩不改变任何条目的生命周期：不得把外部改动热应用进来')
  } finally {
    await host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})

test('real loader host: 组级开关遇到逐工具覆盖时如实报出例外，不假装整台都变了', { timeout: TEST_TIMEOUT_MS }, async () => {
  // 芯片只管“整台默认”（组级）。逐工具覆盖在它之上，所以整台切了之后仍可能有工具不跟随：
  // 这不是失败，但必须当场说清楚（诊断码 + note），否则用户会以为按钮没生效。
  const root = await mkdtemp(join(tmpdir(), 'dsh-governed-'))
  const server = join(root, 'fixture-server.mjs')
  const sentinel = join(root, 'fixture-exited')
  await writeFile(server, FIXTURE_SERVER)
  const host = await createLoaderHost(
    `- insert:\n    - id: mcp-fixture\n      name: '${MCP_NAME}'\n      config:\n        transport: stdio\n        serverName: fixture\n        command: ${process.execPath}\n        args: [ '${server}', '${sentinel}' ]\n`,
  )
  try {
    assert.ok(await waitFor(() => host.toolNames().includes('mcp__fixture__echo')), '前置条件：fixture 必须真的连上')
    // 工具页给这台留下一个逐工具例外（整台常驻，但这个工具按需）。
    await host.manager.updateToolLoadingSettings({ policy: { groups: { fixture: 'resident' }, tools: { 'mcp__fixture__echo': 'deferred' } } })

    const result = await host.manager.setDefer({ name: 'fixture', defer: true })
    assert.equal(result.persisted, 'applied', '组级开关本身照样写盘')
    assert.ok(
      (result.diagnostics ?? []).some((entry) => entry.code === 'DEFER_HAS_TOOL_OVERRIDES'),
      '必须报出“仍有工具被单独设置”，而不是只说已切换',
    )
    assert.match(result.note ?? '', /单独设置/, 'note 必须说清例外还在')

    const row = (await host.manager.list()).servers.find((item) => item.serverName === 'fixture')
    assert.equal(row.deferConfigured, 'deferred', '组级默认已改成延迟')
    assert.equal(row.deferOverrides, 1, '逐工具例外的条数必须如实下发')
  } finally {
    await host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})

test('real loader host: 整体方案为全部常驻时 setDefer 明确拒绝，不静默写一条不生效的配置', { timeout: TEST_TIMEOUT_MS }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-locked-'))
  const server = join(root, 'fixture-server.mjs')
  const sentinel = join(root, 'fixture-exited')
  await writeFile(server, FIXTURE_SERVER)
  const host = await createLoaderHost(
    `- insert:\n    - id: mcp-fixture\n      name: '${MCP_NAME}'\n      config:\n        transport: stdio\n        serverName: fixture\n        command: ${process.execPath}\n        args: [ '${server}', '${sentinel}' ]\n`,
  )
  try {
    assert.ok(await waitFor(() => host.toolNames().includes('mcp__fixture__echo')), '前置条件：fixture 必须真的连上')
    await host.manager.updateToolLoadingSettings({ policy: { mode: 'all-resident' } })
    const before = await readFile(host.patch, 'utf8')
    await assert.rejects(
      host.manager.setDefer({ name: 'fixture', defer: true }),
      /全部常驻/,
      '锁定态必须拒绝并说明原因',
    )
    assert.equal(await readFile(host.patch, 'utf8'), before, '拒绝时一个字节都不该改')
  } finally {
    await host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})


test('real loader host: setDefer 写组级策略（toolLoading.groups），不再写旧 defer，且立即生效', { timeout: TEST_TIMEOUT_MS }, async () => {
  // 语义收敛的端到端：芯片只改“整台默认”（组级），旧 defer 只作为读侧输入。
  // 判据两头都要：盘上是 groups、没有新的 defer；运行中的行立刻读出新值。
  const root = await mkdtemp(join(tmpdir(), 'dsh-group-defer-'))
  const server = join(root, 'fixture-server.mjs')
  await writeFile(server, FIXTURE_SERVER)
  const host = await createLoaderHost(
    `- insert:\n    - id: mcp-fixture\n      name: '${MCP_NAME}'\n      config:\n        transport: stdio\n        serverName: fixture\n        command: ${process.execPath}\n        args: [ '${server}', '${join(root, 'fixture-exited')}' ]\n`,
  )
  try {
    assert.ok(await waitFor(() => host.toolNames().includes('mcp__fixture__echo')), '前置条件：fixture 必须真的连上')
    const before = (await host.manager.list()).servers.find((row) => row.serverName === 'fixture')
    assert.equal(before.deferConfigured, 'resident', '默认（legacy + 没有 defer）是常驻')

    const outcome = await host.manager.setDefer({ name: 'fixture', defer: true })
    assert.equal(outcome.persisted, 'applied')
    assert.equal(outcome.live, 'applied')

    const patchText = await readFile(host.patch, 'utf8')
    assert.match(patchText, /toolLoading:/)
    assert.match(patchText, /groups:/)
    assert.match(patchText, /fixture: deferred/)
    assert.doesNotMatch(patchText, /defer:/, '旧 defer 不应再由服务器级开关产生')

    // 同一次写入之后，运行中的视图必须已经变了（策略是活值，不重连、不重启）。
    const after = await waitFor(async () => {
      const row = (await host.manager.list()).servers.find((item) => item.serverName === 'fixture')
      return row?.deferEffective === 'deferred' ? row : null
    })
    assert.ok(after, '组级延迟必须在运行中立即生效')
    assert.equal(after.deferConfigured, 'deferred')

    // 关回去：写 resident，不删旧字段，也不把 groups 搞成一半。
    await host.manager.setDefer({ name: 'fixture', defer: false })
    const back = (await host.manager.list()).servers.find((row) => row.serverName === 'fixture')
    assert.equal(back.deferConfigured, 'resident')
    assert.equal(back.deferEffective, 'resident')
  } finally {
    await host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})

test('real loader host: home patch 覆盖了同一 id 的 config 时，add 必须回滚并说清被覆盖', { timeout: TEST_TIMEOUT_MS }, async () => {
  // 这条是"整份 config 深比较"的端到端验收，也是 1.10 审查里指出的缺口：
  // 以前只有桩验证，真 home 层从没跑过。判据与官方配置编辑器一致（config-editor:137-140）。
  const root = await mkdtemp(join(tmpdir(), 'dsh-override-'))
  const server = join(root, 'fixture-server.mjs')
  await writeFile(server, FIXTURE_SERVER)
  const host = await createLoaderHost(
    `- insert:\n    - id: mcp-fixture\n      name: '${MCP_NAME}'\n      config:\n        transport: stdio\n        serverName: fixture\n        command: ${process.execPath}\n        args: [ '${server}', '${join(root, 'fixture-exited')}' ]\n`,
  )
  try {
    assert.ok(await waitFor(() => host.toolNames().includes('mcp__fixture__echo')), '前置条件：fixture 必须真的连上')
    // 更高层（home patch）把即将新增的那一行整份 config 改掉。
    await writeFile(join(host.root, 'home', 'cordis.patch.yml'),
      "- id: mcp-beta\n  config:\n    serverName: beta\n    env:\n      A: 'overridden'\n")

    await assert.rejects(
      host.manager.add({ name: 'beta', transport: 'stdio', command: process.execPath, args: [server, join(root, 'beta-exited')] }),
      (error) => {
        assert.match(error.message, /与本次写入不一致/)
        return true
      },
    )
    const patchText = await readFile(host.patch, 'utf8')
    assert.doesNotMatch(patchText, /mcp-beta/, '判定不过必须把已写的那一行回滚掉')
  } finally {
    await host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})

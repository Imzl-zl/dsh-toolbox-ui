import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { parse as parseYaml } from 'yaml'
import { SUPPORTED_HOSTS } from '../scripts/host-presets.mjs'
import {
  RELEASE_TAGS,
  buildRelease,
  compareEvidence,
  compareSnapshots,
  extractToolNames,
  parseCatalogMarkdown,
  stripComments,
  summarizeSnapshots,
} from '../scripts/update-host-tool-manifest.mjs'

const snapshot = JSON.parse(await readFile(new URL('../test/fixtures/host-tool-names.json', import.meta.url), 'utf8'))
const clientSource = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')

function loadClientTables() {
  const marker = 'exports.inject = pluginInject;'
  const instrumented = clientSource.replace(
    marker,
    `${marker}\nexports.__builtinSync = { BUILTIN_LABELS, BUILTIN_CATEGORY, BUILTIN_CATEGORY_LABELS };`,
  )
  assert.notEqual(instrumented, clientSource, 'client export marker must stay current')
  const react = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useCallback: (fn) => fn,
    useEffect() {},
    useMemo: (fn) => fn(),
    useRef: (value) => ({ current: value }),
    useState: (value) => [value, () => {}],
  }
  let client
  vm.runInNewContext(instrumented, {
    console,
    document: { querySelector: () => null, createElement: () => ({ dataset: {} }) },
    navigator: {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setInterval,
    setTimeout,
    clearInterval,
    clearTimeout,
    window: { __ModuleLoader__: { load(definition) { client = definition.factory(() => react) } } },
  })
  return client.__builtinSync
}

test('host tool manifest snapshot: 结构稳定、有序、自洽且覆盖完整支持窗口', () => {
  assert.equal(snapshot.schema, 1)
  assert.equal(snapshot.sourceRepository, 'deepseek-ai/deepseek-harness')
  assert.deepEqual(snapshot.releases.map((release) => release.tag), RELEASE_TAGS)
  for (const version of SUPPORTED_HOSTS) {
    assert.ok(snapshot.releases.some((entry) => entry.version === version && entry.tag === `dsh-v${version}`),
      `缺少受支持宿主 ${version} 的工具快照`)
  }
  const seenCommits = new Set()
  const union = new Set()
  for (const release of snapshot.releases) {
    assert.match(release.version, /^\d+\.\d+\.\d+(?:-(?:alpha|rc)\.\d+)?$/, `${release.tag} 版本`)
    assert.match(release.commit, /^[0-9a-f]{40}$/, `${release.tag} 提交 SHA`)
    assert.equal(seenCommits.has(release.commit), false, `${release.tag} 提交不得重复`)
    seenCommits.add(release.commit)
    assert.equal(release.catalogFile, 'docs/tool-catalog.md')
    assert.equal(release.packages.length > 0, true, `${release.tag} 必须有包映射`)
    for (const row of release.packages) {
      assert.match(row.package, /^@[a-z0-9._-]+\/[a-z0-9._-]+$/)
      assert.ok(row.names.length > 0, `${row.package} 必须有模型名`)
      assert.deepEqual(row.names, [...row.names].sort(), `${row.package} 模型名有序`)
      assert.deepEqual(row.aliases, [...row.aliases].sort(), `${row.package} 别名有序`)
      assert.equal(new Set(row.names).size, row.names.length)
      assert.deepEqual(Object.keys(row.schemas ?? {}), row.names, `${row.package} 每个模型名都必须有 schema 摘要`)
      for (const digest of Object.values(row.schemas ?? {})) assert.match(digest, /^[0-9a-f]{64}$/)
    }
    const expectedNames = [...new Set([
      ...release.packages.flatMap((row) => [...row.names, ...row.aliases]),
      ...release.supplements.filter((entry) => entry.role === 'tool').flatMap((entry) => entry.names),
    ])].sort()
    assert.deepEqual(release.names, expectedNames, `${release.tag} names 必须由包映射、别名与补充工具名派生`)
    assert.equal(release.names.some((name) => release.reviewedExclusions.some((entry) => entry.name === name)), false,
      `${release.tag} 已审查例外不得进入正常工具名册`)
    for (const supplement of release.supplements) {
      assert.ok(supplement.names.length > 0, `${supplement.package} 必须解析出名字`)
      assert.ok(supplement.sources.length > 0, `${supplement.package} 必须记录源码证据`)
      assert.deepEqual(supplement.sources, [...supplement.sources].sort())
      if (supplement.role === 'reviewed-exclusion') assert.ok(supplement.reason?.trim(), '已审查例外必须有理由')
    }
    for (const name of release.names) union.add(name)
  }
  assert.deepEqual(snapshot.supported.names, [...union].sort(), 'supported.names 必须是所有发行版工具的并集')
  assert.deepEqual(snapshot.supported.reviewedExclusions.map((entry) => entry.name), ['structured_output'])
  assert.ok(snapshot.supported.supplementalNames.includes('cua'))
  assert.ok(snapshot.supported.supplementalNames.includes('cua_run_code'))
  assert.ok(snapshot.supported.supplementalNames.includes('timeline_tree'))
  // CUA 包在窗口内迁移过目录：证据路径必须随版本变化，且仍按包名定位到同一包。
  const cuaSources = snapshot.releases.map((release) => release.supplements.find((entry) => entry.package === '@deepseek-ai/dsh-cua')?.sources ?? [])
  assert.ok(cuaSources[0].every((path) => path.startsWith('packages/experimental/cua/')))
  assert.ok(cuaSources.at(-1).some((path) => path.startsWith('packages/computer-use/cua/')))
})

test('client 内置工具表与宿主证据快照双向一致，且不包含已审查例外', () => {
  const { BUILTIN_LABELS, BUILTIN_CATEGORY, BUILTIN_CATEGORY_LABELS } = loadClientTables()
  const uiNames = Object.keys(BUILTIN_LABELS)
  const snapshotNames = snapshot.supported.names
  const missingInUI = snapshotNames.filter((name) => !Object.hasOwn(BUILTIN_LABELS, name))
  const extraInUI = uiNames.filter((name) => !snapshotNames.includes(name))
  assert.deepEqual(missingInUI, [], `界面缺少有宿主证据的工具名：${missingInUI.join(', ')}`)
  assert.deepEqual(extraInUI, [], `界面包含了没有宿主证据的工具名：${extraInUI.join(', ')}`)
  for (const name of snapshotNames) {
    assert.ok(Object.hasOwn(BUILTIN_CATEGORY, name), `${name} 缺少用途分类`)
    assert.ok(Object.hasOwn(BUILTIN_CATEGORY_LABELS, BUILTIN_CATEGORY[name]), `${name} 的分类标签必须存在`)
    assert.ok(typeof BUILTIN_LABELS[name] === 'string' && BUILTIN_LABELS[name] !== '', `${name} 必须有中文短名`)
  }
  for (const exclusion of snapshot.supported.reviewedExclusions) {
    assert.equal(Object.hasOwn(BUILTIN_LABELS, exclusion.name), false, `${exclusion.name} 是已审查例外，不得进入普通内置名册`)
    assert.equal(snapshotNames.includes(exclusion.name), false)
  }
})

test('manifest 差异检查：缺名、别名漂移、包迁移、补充源变化都会报告', () => {
  const baseline = JSON.parse(JSON.stringify(snapshot))
  const targetRelease = JSON.parse(JSON.stringify(snapshot.releases.at(-1)))
  // 漏一个名字、改一个别名、把工具换到另一个提供包、改补充来源路径。
  targetRelease.names = targetRelease.names.filter((name) => name !== 'web_fetch')
  const moving = targetRelease.packages.find((row) => row.names.includes('document_render'))
  moving.names = moving.names.filter((name) => name !== 'document_render')
  const hostRow = targetRelease.packages.find((row) => row.package === '@deepseek-ai/dsh-plugin-manager')
  hostRow.names.push('document_render')
  hostRow.names.sort()
  const subagentRow = targetRelease.packages.find((row) => row.package === '@deepseek-ai/dsh-tool-subagent')
  subagentRow.aliases = ['subagent_fork']
  const cua = targetRelease.supplements.find((entry) => entry.package === '@deepseek-ai/dsh-cua')
  cua.sources = ['packages/computer-use/cua/src/index.ts']
  const webRow = targetRelease.packages.find((row) => row.names.includes('web_search'))
  webRow.schemas.web_search = '0'.repeat(64)
  const diff = compareEvidence(baseline, targetRelease)
  assert.equal(diff.clean, false)
  assert.ok(diff.removedNames.includes('web_fetch'))
  assert.ok(diff.packageMigrations.some((entry) => entry.name === 'document_render' && entry.to.includes('@deepseek-ai/dsh-plugin-manager')))
  assert.ok(diff.aliasChanges.some((entry) => entry.package === '@deepseek-ai/dsh-tool-subagent'))
  assert.ok(diff.supplementChanges.some((entry) => entry.package === '@deepseek-ai/dsh-cua'))
  assert.ok(diff.schemaChanges.some((entry) => entry.name === 'web_search' && entry.package === '@deepseek-ai/dsh-tool-web' && entry.change === 'changed'))
  // 增加名字同样会被发现。
  const added = JSON.parse(JSON.stringify(snapshot.releases.at(-1)))
  added.names.push('brand_new_tool')
  added.packages[0].names.push('brand_new_tool')
  assert.ok(compareEvidence(baseline, added).addedNames.includes('brand_new_tool'))
  // 未修改时 clean（同一发行版本的证据与其自身比较）。
  const lastRelease = snapshot.releases.at(-1)
  assert.equal(compareEvidence(lastRelease, lastRelease).clean, true)
  assert.equal(compareEvidence(snapshot, snapshot.releases.at(-1)).clean, false, '跨版本并集与单一发行版本存在历史名称差异是预期事实')
})

test('目录解析器拒绝缺表头、列数错、标题与模型名不一致；提取器忽略注释', () => {
  const valid = [
    '| Tool package | Model-visible names | Requires | Writes / affects | Shipped aliases | Deployment note |',
    '| --- | --- | --- | --- | --- | --- |',
    '| `@deepseek-ai/dsh-tool-demo` | `demo_a`, `demo_b` | `ctx.tools` | `tool/call` | `demo_alias` | note |',
    '',
    '## `@deepseek-ai/dsh-tool-demo`',
    '',
    '### `demo_a`',
    '```json',
    '{"type":"object","properties":{"a":{"type":"string"}}}',
    '```',
    '',
    '### `demo_b`',
    '```json',
    '{"type":"object","properties":{"b":{"type":"number"}}}',
    '```',
  ].join('\n')
  const parsed = parseCatalogMarkdown(valid)
  assert.equal(parsed.packages.length, 1)
  assert.equal(parsed.packages[0].package, '@deepseek-ai/dsh-tool-demo')
  assert.deepEqual(parsed.packages[0].names, ['demo_a', 'demo_b'])
  assert.deepEqual(parsed.packages[0].aliases, ['demo_alias'])
  assert.deepEqual(Object.keys(parsed.packages[0].schemas), ['demo_a', 'demo_b'])
  for (const digest of Object.values(parsed.packages[0].schemas)) assert.match(digest, /^[0-9a-f]{64}$/)
  assert.deepEqual(parsed.names, ['demo_a', 'demo_b'])
  assert.throws(() => parseCatalogMarkdown('no table here'), /缺少 Tool Package Map/)
  assert.throws(() => parseCatalogMarkdown(valid.replace('| `@deepseek-ai/dsh-tool-demo` | `demo_a`, `demo_b` | `ctx.tools` | `tool/call` | `demo_alias` | note |', '| `@deepseek-ai/dsh-tool-demo` | `demo_a` |')), /列/)
  assert.throws(() => parseCatalogMarkdown(valid.replace('### `demo_b`', '### `demo_other`')), /不一致/)
  assert.throws(() => parseCatalogMarkdown(valid.replace('`demo_a`, `demo_b`', '`demo_a`')), /不一致/)
  assert.throws(() => parseCatalogMarkdown(valid.replace('```json', '```text')), /缺少 JSON Schema/)

  const commented = `
    // const old: ToolDefinition = { name: 'commented_out' }
    /* name: 'also_commented' */
    const tool: ToolDefinition = { name: 'live_tool' }
    const registry = new PtcToolRegistry(consumer, { name: 'live_registry' })
    export const STRUCTURED_OUTPUT_TOOL = 'structured_output'
    childCtx.tools.register({ name: STRUCTURED_OUTPUT_TOOL })
  `
  assert.equal(commented.includes('commented_out'), true)
  assert.deepEqual(extractToolNames(commented, 'tool-definition'), ['live_tool'])
  assert.deepEqual(extractToolNames(commented, 'ptc-registry'), ['live_registry'])
  assert.deepEqual(extractToolNames(commented, 'structured-identifier'), ['structured_output'])
  assert.equal(stripComments("const url = 'https://example.test//keep'; // drop\nconst next = 1").includes('https://example.test//keep'), true)
})

test('AST 提取器只读取真实定义上的直接静态 name，并支持导入别名与局部常量', () => {
  const source = `
    import { defineTool as makeTool, PtcToolRegistry as Registry } from './sdk'
    const PRIMARY = 'alias_tool'
    const OPTIONS = { name: PRIMARY }
    const unrelated = { name: 'other_setting' }
    const nested = { name: 'outer_tool', config: { name: 'nested_not_a_tool' } }
    const dynamic = { name: 'ignored_dynamic_object' }
    const example = "defineTool({ name: 'template_example' })"
    makeTool({ name: PRIMARY, description: nested })
    makeTool(OPTIONS)
    const typed: ToolDefinition = { name: \`typed_tool\` }
    type LocalDefinition = ToolDefinition
    const typedAlias: LocalDefinition = { ['name']: 'computed_tool' }
    new Registry(consumer, { name: 'registry_tool', nested: unrelated })
  `
  assert.deepEqual(extractToolNames(source, 'tool-definition'), ['alias_tool', 'typed_tool', 'computed_tool'])
  assert.deepEqual(extractToolNames(source, 'ptc-registry'), ['registry_tool'])
  assert.throws(
    () => extractToolNames("import { defineTool as makeTool } from './sdk'; makeTool({ name: getToolName() })", 'tool-definition'),
    /动态表达式/,
  )
  assert.throws(
    () => extractToolNames("const options = { name: 'x' }; defineTool({ ...options })", 'tool-definition'),
    /展开对象/,
  )
  const structured = `
    export const STRUCTURED_OUTPUT_TOOL = 'structured_output'
    const example = "childCtx.tools.register({ name: STRUCTURED_OUTPUT_TOOL })"
    unrelated({ name: 'other_setting' })
    childCtx.tools.register({ name: STRUCTURED_OUTPUT_TOOL, schema: {} })
  `
  assert.deepEqual(extractToolNames(structured, 'structured-identifier'), ['structured_output'])
})

test('快照结构比较覆盖聚合字段、标签顺序与重复、schema 和补充来源', () => {
  const stored = JSON.parse(JSON.stringify(snapshot))
  assert.deepEqual(compareSnapshots(stored, snapshot), [])
  stored.sourceRepository = 'someone/else'
  stored.supported.catalogNames = stored.supported.catalogNames.filter((name) => name !== 'web_search')
  stored.releases.push(JSON.parse(JSON.stringify(stored.releases[0])))
  stored.releases.reverse()
  stored.releases.find((release) => release.tag === 'dsh-v0.3.0-rc.4').packages[0].schemas[
    stored.releases.find((release) => release.tag === 'dsh-v0.3.0-rc.4').packages[0].names[0]
  ] = '0'.repeat(64)
  const cua = stored.releases.find((release) => release.tag === 'dsh-v0.3.0-rc.4')
    .supplements.find((entry) => entry.package === '@deepseek-ai/dsh-cua')
  cua.sources = ['packages/computer-use/cua/src/renamed.ts']
  const problems = compareSnapshots(stored, snapshot).join('\n')
  assert.match(problems, /snapshot\.sourceRepository 值变化/)
  assert.match(problems, /snapshot\.supported\.catalogNames/)
  assert.match(problems, /snapshot\.releases 快照中重复出现 tag:dsh-v0\.2\.2-rc\.4/)
  assert.match(problems, /snapshot\.releases 顺序变化/)
  assert.match(problems, /schemas/)
  assert.match(problems, /supplements\[supplement:@deepseek-ai\/dsh-cua:tool\]\.sources/)
})

test('补充来源消失或无法解析时生成失败（不静默接受空来源）', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-host-manifest-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'docs'), { recursive: true })
  await mkdir(join(dir, 'packages', 'other', 'demo', 'src'), { recursive: true })
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-root', version: '0.3.0-rc.9' }, null, 2))
  await writeFile(join(dir, 'docs', 'tool-catalog.md'), [
    '| Tool package | Model-visible names | Requires | Writes / affects | Shipped aliases | Deployment note |',
    '| --- | --- | --- | --- | --- | --- |',
    '| `@deepseek-ai/dsh-tool-demo` | `demo_a` | - | - | - | - |',
    '',
    '## `@deepseek-ai/dsh-tool-demo`',
    '',
    '### `demo_a`',
    '```json',
    '{"type":"object","properties":{}}',
    '```',
  ].join('\n'))
  await writeFile(join(dir, 'packages', 'other', 'demo', 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-tool-demo' }))
  await writeFile(join(dir, 'packages', 'other', 'demo', 'src', 'index.ts'), 'export const x = 1\n')
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' })
  git(['init', '-q'])
  git(['config', 'core.autocrlf', 'false'])
  git(['add', '.'])
  git(['-c', 'user.name=manifest-test', '-c', 'user.email=manifest-test@example.com', 'commit', '-qm', 'fixture'])
  await assert.rejects(() => Promise.resolve().then(() => buildRelease(dir, 'HEAD', { allowNonTag: true })), /补充来源缺失/)
  // 标签与源码版本不一致必须拒绝。
  git(['tag', 'dsh-v0.3.0-rc.8'])
  await assert.rejects(() => Promise.resolve().then(() => buildRelease(dir, 'dsh-v0.3.0-rc.8')), /标签与源码版本不匹配/)
})

test('已审查补充工具在上游删除后从该版本证据中消失，不伪装成仍在注册', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-host-manifest-optional-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'docs'), { recursive: true })
  for (const path of ['packages/demo/src', 'packages/cua/src', 'packages/subagent/src']) {
    await mkdir(join(dir, path), { recursive: true })
  }
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-root', version: '0.4.0-alpha.1' }))
  await writeFile(join(dir, 'docs', 'tool-catalog.md'), [
    '| Tool package | Model-visible names | Requires | Writes / affects | Shipped aliases | Deployment note |',
    '| --- | --- | --- | --- | --- | --- |',
    '| `@deepseek-ai/dsh-tool-demo` | `demo_a` | - | - | - | - |',
    '',
    '## `@deepseek-ai/dsh-tool-demo`',
    '',
    '### `demo_a`',
    '```json',
    '{"type":"object","properties":{}}',
    '```',
  ].join('\n'))
  await writeFile(join(dir, 'packages', 'demo', 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-tool-demo' }))
  await writeFile(join(dir, 'packages', 'demo', 'src', 'index.ts'), 'export const x = 1\n')
  await writeFile(join(dir, 'packages', 'cua', 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-cua' }))
  await writeFile(join(dir, 'packages', 'cua', 'src', 'index.ts'), "defineTool({ name: 'cua' })\n")
  await writeFile(join(dir, 'packages', 'subagent', 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-subagent' }))
  await writeFile(join(dir, 'packages', 'subagent', 'src', 'index.ts'), 'export const structuredOutputWasRemoved = true\n')
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' })
  git(['init', '-q'])
  git(['config', 'core.autocrlf', 'false'])
  git(['add', '.'])
  git(['-c', 'user.name=manifest-test', '-c', 'user.email=manifest-test@example.com', 'commit', '-qm', 'fixture'])
  const release = buildRelease(dir, 'HEAD', { allowNonTag: true })
  assert.deepEqual(release.reviewedExclusions, [])
  assert.deepEqual(release.supplements.map((entry) => [entry.package, entry.names]), [['@deepseek-ai/dsh-cua', ['cua']]])
})

test('退休版本之前补充工具抽取失败仍显式报错，不能借 optional 吞掉解析回归', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-host-manifest-before-retirement-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'docs'), { recursive: true })
  for (const path of ['packages/demo/src', 'packages/cua/src', 'packages/subagent/src']) {
    await mkdir(join(dir, path), { recursive: true })
  }
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-root', version: '0.3.0-rc.9' }))
  await writeFile(join(dir, 'docs', 'tool-catalog.md'), [
    '| Tool package | Model-visible names | Requires | Writes / affects | Shipped aliases | Deployment note |',
    '| --- | --- | --- | --- | --- | --- |',
    '| `@deepseek-ai/dsh-tool-demo` | `demo_a` | - | - | - | - |',
    '',
    '## `@deepseek-ai/dsh-tool-demo`',
    '',
    '### `demo_a`',
    '```json',
    '{"type":"object","properties":{}}',
    '```',
  ].join('\n'))
  await writeFile(join(dir, 'packages', 'demo', 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-tool-demo' }))
  await writeFile(join(dir, 'packages', 'demo', 'src', 'index.ts'), 'export const x = 1\n')
  await writeFile(join(dir, 'packages', 'cua', 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-cua' }))
  await writeFile(join(dir, 'packages', 'cua', 'src', 'index.ts'), "defineTool({ name: 'cua' })\n")
  await writeFile(join(dir, 'packages', 'subagent', 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-subagent' }))
  await writeFile(join(dir, 'packages', 'subagent', 'src', 'index.ts'), 'export const structuredOutputWasRemoved = true\n')
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' })
  git(['init', '-q'])
  git(['config', 'core.autocrlf', 'false'])
  git(['add', '.'])
  git(['-c', 'user.name=manifest-test', '-c', 'user.email=manifest-test@example.com', 'commit', '-qm', 'fixture'])
  await assert.rejects(
    () => Promise.resolve().then(() => buildRelease(dir, 'HEAD', { allowNonTag: true })),
    /补充来源无法解析出工具名.*dsh-subagent/,
  )
})

test('manifest CLI 用 0/1/2 区分 clean、drift、error，并在错误时仍写报告', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-host-manifest-cli-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'docs'), { recursive: true })
  for (const path of ['packages/demo/src', 'packages/cua/src', 'packages/subagent/src']) {
    await mkdir(join(dir, path), { recursive: true })
  }
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-root', version: '0.3.0-rc.9' }))
  await writeFile(join(dir, 'docs', 'tool-catalog.md'), [
    '| Tool package | Model-visible names | Requires | Writes / affects | Shipped aliases | Deployment note |',
    '| --- | --- | --- | --- | --- | --- |',
    '| `@deepseek-ai/dsh-tool-demo` | `demo_a` | - | - | - | - |',
    '',
    '## `@deepseek-ai/dsh-tool-demo`',
    '',
    '### `demo_a`',
    '```json',
    '{"type":"object","properties":{}}',
    '```',
  ].join('\n'))
  await writeFile(join(dir, 'packages', 'demo', 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-tool-demo' }))
  await writeFile(join(dir, 'packages', 'demo', 'src', 'index.ts'), 'export const x = 1\n')
  await writeFile(join(dir, 'packages', 'cua', 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-cua' }))
  await writeFile(join(dir, 'packages', 'cua', 'src', 'index.ts'), "defineTool({ name: 'cua' })\n")
  await writeFile(join(dir, 'packages', 'subagent', 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-subagent' }))
  await writeFile(join(dir, 'packages', 'subagent', 'src', 'index.ts'), [
    "export const STRUCTURED_OUTPUT_TOOL = 'structured_output'",
    'childCtx.tools.register({ name: STRUCTURED_OUTPUT_TOOL })',
    '',
  ].join('\n'))
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' })
  git(['init', '-q'])
  git(['config', 'core.autocrlf', 'false'])
  git(['add', '.'])
  git(['-c', 'user.name=manifest-test', '-c', 'user.email=manifest-test@example.com', 'commit', '-qm', 'fixture'])
  const tag = 'dsh-v0.3.0-rc.9'
  git(['tag', tag])
  const release = buildRelease(dir, tag)
  const fixture = {
    schema: 1,
    sourceRepository: 'deepseek-ai/deepseek-harness',
    generatedBy: 'scripts/update-host-tool-manifest.mjs',
    releases: [release],
    supported: summarizeSnapshots([release]),
  }
  const snapshotPath = join(dir, 'snapshot.json')
  const reportPath = join(dir, 'drift.md')
  const script = join(process.cwd(), 'scripts', 'update-host-tool-manifest.mjs')
  const run = (ref) => spawnSync(process.execPath, [
    script, '--source', dir, '--ref', ref, '--snapshot', snapshotPath, '--label', 'fixture', '--report', reportPath,
  ], { encoding: 'utf8', timeout: 30000 })
  await writeFile(snapshotPath, JSON.stringify(fixture, null, 2))
  const clean = run(tag)
  assert.equal(clean.status, 0, clean.stderr)
  assert.match(await readFile(reportPath, 'utf8'), /Status: `clean`/)

  const originalCommit = fixture.releases[0].commit
  fixture.releases[0].commit = '0'.repeat(40)
  await writeFile(snapshotPath, JSON.stringify(fixture, null, 2))
  const retagged = run(tag)
  assert.equal(retagged.status, 1, retagged.stderr)
  const retagReport = await readFile(reportPath, 'utf8')
  assert.match(retagReport, /Status: `drift`/)
  assert.match(retagReport, /Commit changed: commit 变化 0{40} → /)
  fixture.releases[0].commit = originalCommit

  fixture.releases[0].names = fixture.releases[0].names.filter((name) => name !== 'demo_a')
  fixture.releases[0].packages[0].names = fixture.releases[0].packages[0].names.filter((name) => name !== 'demo_a')
  await writeFile(snapshotPath, JSON.stringify(fixture, null, 2))
  const drift = run(tag)
  assert.equal(drift.status, 1, drift.stderr)
  assert.match(await readFile(reportPath, 'utf8'), /Status: `drift`/)
  assert.match(await readFile(reportPath, 'utf8'), /demo_a/)

  const failure = run('refs/tags/dsh-v0.3.0-missing')
  assert.equal(failure.status, 2, failure.stderr)
  const errorReport = await readFile(reportPath, 'utf8')
  assert.match(errorReport, /Status: `error`/)
  assert.match(errorReport, /无法解析 git 引用/)
})

test('upstream drift 工作流不被 || true 吞错，且两类清单检查都发布明确报告和缺失告警', async () => {
  const workflow = parseYaml(await readFile(new URL('../.github/workflows/upstream-drift.yml', import.meta.url), 'utf8'))
  const npmSteps = workflow.jobs.npm.steps
  const npmCheck = npmSteps.find((step) => step.id === 'manifest-drift')
  const npmRuntime = npmSteps.find((step) => step.id === 'runtime-tests')
  const npmSummary = npmSteps.find((step) => step.name === 'Publish drift summary')
  assert.ok(npmCheck?.continue_on_error ?? npmCheck?.['continue-on-error'])
  assert.match(npmCheck.run, /update-host-tool-manifest\.mjs/)
  assert.match(npmCheck.run, /status=\$\?/)
  assert.match(npmCheck.run, /Manifest drift command failed without writing a report/)
  assert.doesNotMatch(npmCheck.run, /\|\|\s*true/)
  assert.ok(npmSteps.indexOf(npmCheck) < npmSteps.indexOf(npmRuntime), '清单检查不得阻断后续运行时回归')
  assert.equal(npmSummary.env.MANIFEST_OUTCOME, '${{ steps.manifest-drift.outcome }}')
  assert.match(npmSummary.run, /Manifest drift report is missing/)

  const sourceSteps = workflow.jobs['source-head'].steps
  const install = sourceSteps.find((step) => step.name === 'Install manifest checker dependencies')
  const sourceCheck = sourceSteps.find((step) => step.id === 'manifest-drift')
  assert.match(install.run, /pnpm install --frozen-lockfile --ignore-scripts/)
  assert.ok(sourceSteps.indexOf(install) < sourceSteps.indexOf(sourceCheck))
  assert.match(sourceCheck.run, /--report host-tool-manifest-drift\.md/)
  assert.match(sourceCheck.run, /status=\$\?/)
  assert.doesNotMatch(sourceCheck.run, /\|\|\s*true/)
  const sourceSummary = sourceSteps.find((step) => step.name === 'Publish source HEAD drift summary')
  assert.equal(sourceSummary.env.MANIFEST_OUTCOME, '${{ steps.manifest-drift.outcome }}')
  assert.match(sourceSummary.run, /Manifest drift report is missing/)
})

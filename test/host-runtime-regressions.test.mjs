import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { SkillRegistry } from '@deepseek-ai/dsh-skill'
import { SkillsManagerGateway } from '../lib/index.js'
import { resolveSkillReference } from '../lib/skills-registry.js'
import { createLoaderHost, FIXTURE_SERVER, waitFor } from '../test-support/loader-host.mjs'

const require = createRequire(import.meta.url)

test('real Host keeps nested include local ids separate when listing and writing the root profile', { timeout: 20_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-nested-profile-'))
  const nestedBase = join(root, 'nested.yml')
  const nestedPatch = join(root, 'cordis.patch.yml')
  const server = join(root, 'fixture-server.mjs')
  await writeFile(nestedBase, '[]\n')
  await writeFile(nestedPatch, '[]\n')
  await writeFile(server, FIXTURE_SERVER)
  const initialPatch = JSON.stringify([{ insert: [{ id: 'include', name: 'cordis:include', config: { path: pathToFileURL(nestedBase).href } }] }])
  let host
  try {
    host = await createLoaderHost(initialPatch, { profileParent: join(import.meta.dirname, '..') })
    assert.ok(await waitFor(() => host.entries().some(entry => entry.id === 'include:include')))
    const includes = host.entries().filter(entry => entry.options.name === 'cordis:include')
    assert.deepEqual(includes.map(entry => entry.id).sort(), ['include', 'include:include'])
    assert.deepEqual(includes.map(entry => entry.options.id), ['include', 'include'])
    assert.deepEqual((await host.manager.list()).servers, [])
    const added = await host.manager.add({ name: 'nested-safe', transport: 'stdio', command: process.execPath, args: [server, join(root, 'exited')] })
    assert.equal(added.persisted, 'applied')
    assert.ok(await waitFor(() => host.toolNames().includes('mcp__nested-safe__echo')))
    assert.match(await host.readPatch(), /serverName: nested-safe/)
    assert.equal(await readFile(nestedBase, 'utf8'), '[]\n')
    assert.equal(await readFile(nestedPatch, 'utf8'), '[]\n')
    await host.manager.removeServer('nested-safe')
    assert.equal((await host.manager.list()).servers.some(row => row.name === 'nested-safe'), false)
  } finally {
    if (host) await host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})

test('real file URL filesystem provider keeps configured targets and supports skill detail and mutation', { timeout: 20_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-file-url-provider-'))
  const custom = join(root, 'custom')
  const directory = join(custom, 'url-skill')
  const skillPath = join(directory, 'SKILL.md')
  await mkdir(directory, { recursive: true })
  await writeFile(skillPath, '---\nname: url-skill\ndescription: File URL provider regression.\n---\n\nSkill body.\n')
  const ctx = new Context()
  try {
    await ctx.plugin(Loader)
    await ctx.plugin(SkillRegistry)
    await ctx.plugin({ name: 'skills-test-owner', inject: ['loader'], async apply(ownerCtx) {
      await ownerCtx.plugin(SkillsManagerGateway)
    } })
    const config = { includeDefaultRoots: false, customSkillDirs: [custom], watch: false }
    const moduleUrl = pathToFileURL(require.resolve('@deepseek-ai/dsh-skill-filesystem')).href
    await ctx.loader.create({ id: 'url-provider', name: moduleUrl, config })
    await ctx.loader.await()
    assert.equal(ctx.loader.resolve('url-provider').fiber.state, 2)
    const manager = ctx.get('skillsManager')
    const { skills } = await manager.list({ workspaces: [] })
    assert.equal(skills.length, 1)
    const row = skills[0]
    assert.equal(row.name, 'url-skill')
    const reference = await resolveSkillReference(ctx, row)
    assert.equal(reference.path, skillPath)
    const { targets } = await manager.skillTargets({ workspaces: [] })
    assert.deepEqual(targets.map(target => target.root), [custom])
    const detail = await manager.detail(row)
    assert.ok(JSON.stringify(detail).includes('Skill body.'))
    const result = await manager.setModelInvocable({ ...row, modelInvocable: false })
    assert.equal(result.persisted, 'applied')
    assert.match(await readFile(skillPath, 'utf8'), /disable-model-invocation: true/)
  } finally {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

// 回归：根 include 的 config 带着整棵组合补丁（`patches`），每行的 `!!js` 只在自己 fiber 的
// 作用域里成立。定位 profile patch 时若把整份 include config 求值一次，就会替别的行执行它们的
// 表达式（真机上是 `ctx.webStartup.host`），撞上 include 未声明的注入，MCP 列表整条读不出来。
test('locating the profile patch resolves only the include path, inside the owning row scopes', { timeout: 20_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-include-scope-'))
  const startup = join(root, 'startup-stub.mjs')
  const consumer = join(root, 'consumer-stub.mjs')
  await writeFile(startup, "export const name = 'web-startup-stub'\nexport function apply(ctx) { ctx.provide('webStartup', { host: '127.0.0.1' }) }\n")
  await writeFile(consumer, "export const name = 'web-consumer-stub'\nexport const inject = ['webStartup']\nexport function apply() {}\n")
  const patch = [
    '- insert:',
    '    - id: web-startup-stub',
    `      name: ${JSON.stringify(pathToFileURL(startup).href)}`,
    '    - id: web-consumer-stub',
    `      name: ${JSON.stringify(pathToFileURL(consumer).href)}`,
    '      inject: [webStartup]',
    '      config:',
    '        host: !!js ctx.webStartup.host',
    '',
  ].join('\n')
  let host
  try {
    host = await createLoaderHost(patch, { profileParent: join(import.meta.dirname, '..') })
    const consumerEntry = await waitFor(() => host.entries().find(entry => entry.id === 'web-consumer-stub'))
    assert.ok(consumerEntry, '消费行必须真的激活')
    assert.equal(consumerEntry.fiber.config.host, '127.0.0.1')
    // 这一步走 profilePatchPath → 读 profile patch；整树求值时它会抛
    // `cannot get property "webStartup" without inject`。
    assert.deepEqual((await host.manager.list()).servers, [])
  } finally {
    if (host) await host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})

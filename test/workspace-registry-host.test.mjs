import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { Context } from '@deepseek-ai/cordis'
import { SkillRegistry } from '@deepseek-ai/dsh-skill'
import * as SkillFilesystem from '@deepseek-ai/dsh-skill-filesystem'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'

import { HOSTS, workspaceEntityShape } from '../scripts/host-presets.mjs'
import { pluginModuleUrl, pluginRoot } from '../test-support/plugin-under-test.mjs'

const require = createRequire(import.meta.url)
const installedHostVersion = JSON.parse(
  await readFile(require.resolve('@deepseek-ai/dsh-tools/package.json'), 'utf8'),
).version
const declaredHostVersion = process.env.DSH_HOST_MATRIX_BASELINE || installedHostVersion
assert.equal(installedHostVersion, declaredHostVersion, 'the matrix leg must actually use its declared DSH host')
assert.ok(Object.hasOwn(HOSTS, installedHostVersion), `unsupported DSH host under test: ${installedHostVersion}`)
const entityShape = workspaceEntityShape(installedHostVersion)

const { McpManagerGateway, SkillsManagerGateway } = await import(pluginModuleUrl('lib/index.js'))
const { skillTargetsView } = await import(pluginModuleUrl('lib/skills-registry.js'))
const { readWorkspaceRegistry } = await import(pluginModuleUrl('lib/workspace-registry.js'))

test('matrix leg uses the declared host and the exact release artifact', async () => {
  const workspaceVersion = JSON.parse(
    await readFile(require.resolve('@deepseek-ai/dsh-workspace/package.json'), 'utf8'),
  ).version
  assert.equal(workspaceVersion, installedHostVersion)
  if (process.env.DSH_RELEASE_ARTIFACT_SHA256 !== undefined) {
    assert.match(process.env.DSH_RELEASE_ARTIFACT_SHA256, /^[a-f0-9]{64}$/i)
    assert.ok(process.env.DSH_RELEASE_PLUGIN_ROOT, 'release plugin root must accompany the artifact digest')
    assert.equal(pluginRoot, process.env.DSH_RELEASE_PLUGIN_ROOT)
  }
})

async function createRealWorkspaceHost(t, { withSkills = false } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'dsh-toolbox-workspace-host-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const projectA = join(base, 'project-a')
  const projectB = join(base, 'project-b')
  const fakeHome = join(base, 'home')
  await Promise.all([
    mkdir(join(projectA, '.git'), { recursive: true }),
    mkdir(join(projectA, '.dsh', 'skills'), { recursive: true }),
    mkdir(join(projectA, '.agents', 'skills'), { recursive: true }),
    mkdir(join(projectB, '.git'), { recursive: true }),
    mkdir(join(projectB, '.dsh', 'skills'), { recursive: true }),
    mkdir(join(projectB, '.agents', 'skills'), { recursive: true }),
    mkdir(fakeHome, { recursive: true }),
  ])
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(base, 'storage') })
  await ctx.plugin(StorageDomain, { backend: 'json', routes: {} })
  const sessionSnapshots = []
  ctx.provide('sessionPersistence', {
    list: async () => sessionSnapshots,
    stat: async (id) => sessionSnapshots.find((snapshot) => snapshot.header.id === id),
    capabilities: () => ({ delete: false }),
  })
  ctx.provide('loader', {
    entries: () => [{
      id: 'skill-filesystem',
      options: {
        id: 'skill-filesystem',
        name: '@deepseek-ai/dsh-skill-filesystem',
        config: {
          dshHome: join(fakeHome, '.dsh'),
          agentsHome: join(fakeHome, '.agents'),
          includeDefaultRoots: true,
        },
      },
      disabled: false,
    }],
  })
  if (withSkills) {
    await ctx.plugin(SkillRegistry)
    const skillFiber = ctx.plugin({
      apply: SkillFilesystem.apply,
      inject: SkillFilesystem.inject,
      name: SkillFilesystem.name,
      Config: SkillFilesystem.Config,
    }, {
      dshHome: join(fakeHome, '.dsh'),
      agentsHome: join(fakeHome, '.agents'),
      includeDefaultRoots: true,
      watch: false,
    })
    await skillFiber
  }
  const fiber = await ctx.plugin(WorkspaceRegistry, {})
  await fiber.await()
  const workspaceA = await ctx.workspaceRegistry.create(projectA, 'Project A')
  const workspaceB = await ctx.workspaceRegistry.create(projectB, 'Project B')
  t.after(async () => {
    await ctx.fiber.dispose()
  })
  return {
    base,
    ctx,
    projectA,
    projectB,
    workspaceA,
    workspaceB,
    addSession(id, cwd, createdAt = Date.now()) {
      const header = { id, cwd, createdAt }
      sessionSnapshots.push({ header })
      return header
    },
  }
}

test('the selected real WorkspaceRegistry exposes both projects and their skill targets', async (t) => {
  const host = await createRealWorkspaceHost(t)
  await writeFile(join(host.projectA, '.dsh', 'mcp.json'), JSON.stringify({
    mcpServers: { alpha: { command: 'node' } },
  }))
  await writeFile(join(host.projectB, '.dsh', 'mcp.json'), JSON.stringify({
    mcpServers: { beta: { command: 'node' } },
  }))

  const entities = host.ctx.workspaceRegistry.list()
  assert.equal(entities.length, 2)
  let expectedPaths
  if (entityShape === 'path') {
    assert.ok(entities.every((entity) => 'path' in entity),
      '0.3 workspace entities expose their registered directory through path')
    assert.deepEqual(new Set(entities.map((entity) => entity.path)), new Set([host.projectA, host.projectB]))
    expectedPaths = entities.map((entity) => entity.path)
    assert.equal(host.ctx.workspaceRegistry.environments, undefined,
      '0.3 hosts do not expose the later environment projection')
  } else {
    assert.ok(entities.every((entity) => typeof entity.defaultEnvironmentId === 'string'))
    expectedPaths = entities.map((entity) => host.ctx.workspaceRegistry.environments
      .mainDirectory(entity.defaultEnvironmentId))
    assert.deepEqual(new Set(expectedPaths), new Set([host.projectA, host.projectB]))
  }

  const listed = await McpManagerGateway.prototype.listWorkspaces.call({ ctx: host.ctx })
  assert.equal(listed.ok, true)
  assert.deepEqual(listed.workspaces.map((workspace) => workspace.path), expectedPaths)
  assert.deepEqual(listed.workspaces.map((workspace) => workspace.name), entities.map((entity) => entity.title))
  assert.deepEqual(listed.workspaces.map((workspace) => workspace.serverCount), [1, 1])
  assert.deepEqual(listed.workspaces.map((workspace) => workspace.sharedConfig), [false, false])
  assert.notEqual(listed.workspaces[0].key, listed.workspaces[1].key)

  const { targets } = await skillTargetsView(host.ctx, { workspaces: expectedPaths })
  const projectTargets = targets.filter((target) => target.scope === 'project')
  assert.equal(projectTargets.length, 4)
  assert.deepEqual(new Set(projectTargets.map((target) => target.projectPath)), new Set(expectedPaths))
})

test('the shared reader preserves registry order while accepting legacy path records beside environment entities', async (t) => {
  const host = await createRealWorkspaceHost(t)
  const legacy = join(host.base, 'legacy-project')
  await mkdir(legacy)
  const mixedCtx = Object.create(host.ctx)
  mixedCtx.get = (name) => (name === 'workspaceRegistry'
    ? {
        list: () => [
          { id: 'environment-id', title: 'Environment', defaultEnvironmentId: 'environment-1' },
          { id: 'legacy-id', title: 'Legacy', path: legacy },
        ],
        environments: {
          mainDirectory(id) {
            assert.equal(id, 'environment-1')
            return host.projectA
          },
        },
      }
    : host.ctx.get(name))

  const snapshot = readWorkspaceRegistry(mixedCtx)
  assert.deepEqual(snapshot.records.map((record) => record.title), ['Environment', 'Legacy'])
  assert.deepEqual(snapshot.records.map((record) => record.sourceShape), ['environment', 'path'])
  assert.deepEqual(
    snapshot.records.map((record) => record.key),
    ['workspace:environment-id', 'workspace:legacy-id'],
  )
})

test('the real WorkspaceRegistry keeps independent project MCP mutations and rejects unregistered paths', async (t) => {
  const host = await createRealWorkspaceHost(t)
  const gateway = { ctx: host.ctx }
  const call = (method, payload) => McpManagerGateway.prototype[method].call(gateway, payload)

  await call('addWorkspaceServer', {
    wsPath: host.projectA,
    spec: { name: 'shared', transport: 'stdio', command: 'project-a-v1' },
  })
  await call('addWorkspaceServer', {
    wsPath: host.projectB,
    spec: { name: 'shared', transport: 'stdio', command: 'project-b-v1' },
  })

  const readConfig = async (project) => JSON.parse(await readFile(join(project, '.dsh', 'mcp.json'), 'utf8'))
  assert.equal((await readConfig(host.projectA)).mcpServers.shared.command, 'project-a-v1')
  assert.equal((await readConfig(host.projectB)).mcpServers.shared.command, 'project-b-v1')

  await call('updateWorkspaceServer', {
    wsPath: host.projectA,
    spec: { name: 'shared', transport: 'stdio', command: 'project-a-v2' },
  })
  assert.equal((await readConfig(host.projectA)).mcpServers.shared.command, 'project-a-v2')
  assert.equal((await readConfig(host.projectB)).mcpServers.shared.command, 'project-b-v1')

  await call('removeWorkspaceServer', { wsPath: host.projectB, name: 'shared' })
  assert.deepEqual((await readConfig(host.projectB)).mcpServers, {})
  assert.equal((await readConfig(host.projectA)).mcpServers.shared.command, 'project-a-v2')

  const listed = await call('listWorkspaces', {})
  assert.deepEqual(
    Object.fromEntries(listed.workspaces.map((workspace) => [workspace.name, workspace.serverCount])),
    { 'Project A': 1, 'Project B': 0 },
  )

  const unregistered = join(host.base, 'unregistered')
  await mkdir(unregistered)
  await assert.rejects(
    call('addWorkspaceServer', {
      wsPath: unregistered,
      spec: { name: 'must-not-write', transport: 'stdio', command: 'node' },
    }),
    (error) => error?.code === 'WORKSPACE_NOT_REGISTERED',
  )

  await host.ctx.workspaceRegistry.delete(host.workspaceA.id)
  await assert.rejects(
    call('addWorkspaceServer', {
      wsPath: host.projectA,
      spec: { name: 'after-unregister', transport: 'stdio', command: 'node' },
    }),
    (error) => error?.code === 'WORKSPACE_NOT_REGISTERED',
  )
  await call('addWorkspaceServer', {
    wsPath: host.projectB,
    spec: { name: 'remaining-project', transport: 'stdio', command: 'project-b-after-a-unregistered' },
  })
  assert.equal((await readConfig(host.projectB)).mcpServers['remaining-project'].command, 'project-b-after-a-unregistered')
})

test('the real WorkspaceRegistry installs, disables and restores identical project skills independently', async (t) => {
  const host = await createRealWorkspaceHost(t, { withSkills: true })
  const source = join(host.base, 'same-skill.md')
  const skillText = '---\nname: same-skill\ndescription: shared fixture skill\n---\n\nProject skill body.\n'
  await writeFile(source, skillText)
  const call = (method, payload) => SkillsManagerGateway.prototype[method].call({ ctx: host.ctx }, payload)
  const target = (project) => ({
    source: 'project-agents',
    root: join(project, '.agents', 'skills'),
    projectPath: project,
    entry: 'same-skill.md',
  })

  for (const project of [host.projectA, host.projectB]) {
    const imported = await call('importSkill', {
      ...target(project),
      type: 'file',
      path: source,
    })
    assert.equal(imported.name, 'same-skill')
    assert.equal(imported.live, 'applied', 'a real SkillRegistry must invalidate its live catalog')
  }
  const aSkill = join(host.projectA, '.agents', 'skills', 'same-skill.md')
  const bSkill = join(host.projectB, '.agents', 'skills', 'same-skill.md')
  assert.equal(await readFile(aSkill, 'utf8'), skillText)
  assert.equal(await readFile(bSkill, 'utf8'), skillText)

  await call('setEnabled', { ...target(host.projectB), enabled: false })
  assert.equal(await readFile(aSkill, 'utf8'), skillText)
  assert.match(await readFile(bSkill, 'utf8'), /disable-model-invocation: true/)
  assert.match(await readFile(bSkill, 'utf8'), /user-invocable: false/)

  const listed = await call('list', { workspaces: [host.projectA, host.projectB] })
  const projectRows = listed.skills.filter((row) => row.name === 'same-skill')
  assert.equal(projectRows.length, 2)
  const byProject = new Map(projectRows.map((row) => [row.cwd, row]))
  assert.equal(byProject.get(host.projectA).enabled, true)
  assert.equal(byProject.get(host.projectB).enabled, false)

  await call('setEnabled', { ...target(host.projectB), enabled: true })
  assert.equal(await readFile(aSkill, 'utf8'), skillText)
  assert.equal(await readFile(bSkill, 'utf8'), skillText)
})

test('main-directory changes keep old session ownership but never authorize writes to its old cwd', {
  skip: entityShape === 'path'
    ? '0.3 workspace entities expose only path; independent unregister is covered without the environment projection'
    : false,
}, async (t) => {
  const host = await createRealWorkspaceHost(t)
  const gateway = { ctx: host.ctx }
  const call = (method, payload) => McpManagerGateway.prototype[method].call(gateway, payload)
  host.addSession('old-session', host.projectB, 1)
  await host.workspaceB.attachSession('old-session')
  assert.deepEqual(host.workspaceB.sessionIds, ['old-session'])

  const moved = join(host.base, 'project-b-moved')
  const attached = join(host.base, 'project-b-attached')
  await mkdir(moved)
  await mkdir(attached)
  await host.ctx.workspaceRegistry.environments.setResources(host.workspaceB.defaultEnvironmentId, [
    { kind: 'dir', path: moved },
    { kind: 'dir', path: attached },
  ])
  assert.equal(
    host.ctx.workspaceRegistry.environments.mainDirectory(host.workspaceB.defaultEnvironmentId),
    moved,
  )
  const movedList = await call('listWorkspaces', {})
  assert.deepEqual(movedList.workspaces.map((workspace) => workspace.path), [moved, host.projectA])
  assert.equal(movedList.workspaces.some((workspace) => workspace.path === attached), false)
  assert.deepEqual(host.workspaceB.sessionIds, ['old-session'], 'moving the default environment keeps prior session ownership')
  assert.equal(host.workspaceB.getSessionHeaders()[0].cwd, host.projectB)

  await assert.rejects(
    call('addWorkspaceServer', {
      wsPath: host.projectB,
      spec: { name: 'old-session-is-not-authorization', transport: 'stdio', command: 'node' },
    }),
    (error) => error?.code === 'WORKSPACE_NOT_REGISTERED',
  )
  await assert.rejects(
    call('addWorkspaceServer', {
      wsPath: attached,
      spec: { name: 'attached-is-not-main', transport: 'stdio', command: 'node' },
    }),
    (error) => error?.code === 'WORKSPACE_NOT_REGISTERED',
    'only the environment main directory is the MCP project root; additional resources are not implicit authorization',
  )
  await call('addWorkspaceServer', {
    wsPath: moved,
    spec: { name: 'moved-project', transport: 'stdio', command: 'node' },
  })

  host.addSession('new-session', moved, 2)
  await host.workspaceB.attachSession('new-session')
  assert.deepEqual(host.workspaceB.sessionIds, ['new-session', 'old-session'])
  assert.deepEqual(host.workspaceB.getSessionHeaders().map((header) => header.cwd), [moved, host.projectB])

  // 两个标题解析到同一个主目录：共享配置必须显式标出，但行键仍按各自稳定的 workspace id 分开。
  await call('addWorkspaceServer', {
    wsPath: moved,
    spec: { name: 'second', transport: 'stdio', command: 'node' },
  })
  await writeFile(join(host.projectA, '.dsh', 'mcp.json'), JSON.stringify({
    mcpServers: { shared: { command: 'node' } },
  }))
  await host.ctx.workspaceRegistry.environments.setResources(host.workspaceB.defaultEnvironmentId, [
    { kind: 'dir', path: host.projectA },
  ])
  const collocated = await call('listWorkspaces', {})
  assert.equal(collocated.ok, true)
  assert.deepEqual(collocated.workspaces.map((workspace) => workspace.name), ['Project B', 'Project A'])
  assert.deepEqual(collocated.workspaces.map((workspace) => workspace.path), [host.projectA, host.projectA])
  assert.deepEqual(collocated.workspaces.map((workspace) => workspace.sharedConfig), [true, true])
  assert.deepEqual(collocated.workspaces.map((workspace) => workspace.serverCount), [1, 1])
  assert.equal(new Set(collocated.workspaces.map((workspace) => workspace.key)).size, 2)

  await host.ctx.workspaceRegistry.delete(host.workspaceB.id)
  const afterDelete = await call('listWorkspaces', {})
  assert.equal(afterDelete.ok, true)
  assert.equal(afterDelete.workspaces.length, 1)
  assert.equal(afterDelete.workspaces[0].name, 'Project A')
  assert.equal(afterDelete.workspaces[0].sharedConfig, false)
  for (const stale of [host.projectB, moved]) {
    await assert.rejects(
      call('getWorkspaceView', { wsPath: stale }),
      (error) => error?.code === 'WORKSPACE_NOT_REGISTERED',
      `deleted or replaced main directory ${stale} must stop authorizing project access`,
    )
  }
})

test('an unresolved default environment is a contextual list failure, never a fallback to the old path', async (t) => {
  const host = await createRealWorkspaceHost(t)
  const brokenRegistry = {
    list: () => [{
      id: 'broken-environment',
      title: 'Broken environment',
      // Deliberately retain a valid legacy field: it must not mask a broken default environment.
      path: host.projectA,
      defaultEnvironmentId: 'environment-that-does-not-exist',
    }],
    environments: {
      mainDirectory() {
        throw new Error('default environment is unavailable')
      },
    },
  }
  const brokenCtx = Object.create(host.ctx)
  brokenCtx.get = (name) => (name === 'workspaceRegistry' ? brokenRegistry : host.ctx.get(name))
  brokenCtx.logger = host.ctx.logger

  assert.throws(
    () => readWorkspaceRegistry(brokenCtx),
    (error) => error?.code === 'WORKSPACE_ENVIRONMENT_UNRESOLVED' && error.cause instanceof Error,
    'the environment projection error must keep its code and cause',
  )
  const listed = await McpManagerGateway.prototype.listWorkspaces.call({ ctx: brokenCtx })
  assert.equal(listed.ok, false)
  assert.deepEqual(listed.workspaces, [])
  assert.equal(listed.error.code, 'WORKSPACE_ENVIRONMENT_UNRESOLVED')
  assert.equal(listed.error.retryable, true)
  assert.ok(listed.revision, 'failure and success need distinct revisions so late refresh results cannot mask recovery')
})

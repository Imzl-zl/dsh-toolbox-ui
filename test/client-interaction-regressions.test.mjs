import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { renderClient } from '../scripts/build-client.mjs'
import { createHookRenderer } from '../test-support/hook-renderer.mjs'

// Drive the real client source and callbacks. Only React, time and the Host connection are fixtures.
const source = renderClient()
const marker = 'exports.inject = pluginInject;'
assert.equal(source.split(marker).length, 2)
const instrumented = source.replace(marker, `${marker}
exports.audit = { McpTab, ScopeTabs, ServerList, GlobalServerList, Toggle, EyeToggle, Notice, SkillsPanel, SkillRow, SkillDetailPane };`)

function* nodes(tree) {
  if (Array.isArray(tree)) { for (const child of tree) yield* nodes(child); return }
  if (!tree || typeof tree !== 'object') return
  yield tree
  yield* nodes(tree.children ?? [])
}
function find(tree, predicate, message = 'expected element is present') {
  const result = [...nodes(tree)].find(predicate)
  assert.ok(result, message)
  return result
}
const hasClass = (node, cls) => node.props?.className?.split(' ').includes(cls)
const ofType = (tree, type) => find(tree, (node) => node.type === type)
const waitFor = () => new Promise((resolve) => setImmediate(resolve))

function fixture() {
  const renderer = createHookRenderer()
  const timeouts = []
  const polls = new Set()
  const document = {
    visibilityState: 'visible', querySelector: () => null,
    addEventListener() {}, removeEventListener() {},
  }
  const timer = {
    timeout(fn, ms) {
      const task = { fn, ms, cancelled: false }
      timeouts.push(task)
      return () => { task.cancelled = true }
    },
    interval(fn) {
      const poll = { fn }
      polls.add(poll)
      return () => polls.delete(poll)
    },
  }
  let client
  vm.runInNewContext(instrumented, {
    document, setTimeout, clearTimeout, localStorage: { getItem: () => null },
    window: { __ModuleLoader__: { load(definition) { client = definition.factory(() => renderer) } } },
  })
  const render = (component, props) => renderer.__render(component, props)
  const settle = async (component, props) => {
    await renderer.__settle()
    return render(component, props)
  }
  const mount = (component, props) => { render(component, props); return settle(component, props) }
  return { ...client.audit, render, settle, mount, timer, timeouts, polls, unmount: renderer.__unmount }
}

const wsPath = '/audit/project'
const server = (serverName, scope) => ({ serverName, scope, transport: 'stdio', enabled: true, status: 'connected', phase: 'connected', managed: true, toolCount: 1 })
const globalRow = server('global-only', 'global')
const projectRow = server('project-only', 'workspace')
const skill = (name) => ({ name, source: 'user-dsh', root: '/audit/skills', entry: name, kind: 'bundle', enabled: true })
const hubEntry = (slug) => ({
  source: 'skillhub', slug, name: 'skill-' + slug, summary: '', owner: 'fixture',
  downloads: 1, stars: 0, installs: 0, verified: false, requiresApiKey: false,
  version: '1.0.0', pageUrl: 'https://skillhub.invalid/' + slug,
})
function mcpPanel(fx) {
  const calls = []
  return {
    calls,
    props: {
      timer: fx.timer, floating: true, onClose() {},
      remotes: {
        skills: async () => ({ ok: true, skills: [] }),
        async mcp(method, args) {
        calls.push({ method, args })
        if (method === 'listWorkspaces') return { ok: true, workspaces: [{ path: wsPath, name: 'Project', serverCount: 1 }], revision: 'workspaces-1' }
        if (method === 'list') return { ok: true, servers: [globalRow], revision: 'global-1' }
        if (method === 'getWorkspaceView') return { ok: true, servers: [projectRow], global: [], revision: 'project-1' }
        if (method === 'tools') return { ok: true, tools: [] }
        if (method === 'disable' || method === 'updateHint') return { ok: true }
        assert.fail(`unexpected RPC ${method}`)
        },
      },
    },
  }
}

test('a dirty global write cannot refresh a project using the previous scope callback', async (t) => {
  const fx = fixture()
  const { props, calls } = mcpPanel(fx)
  const global = await fx.mount(fx.McpTab, props)
  t.after(() => fx.unmount(fx.McpTab))
  const list = ofType(global, fx.ServerList)
  await list.props.onToggle(list.props.servers[0])
  const refresh = fx.timeouts.find((task) => task.ms === 250)
  assert.ok(refresh, 'a completed write schedules a list read')
  ofType(global, fx.ScopeTabs).props.onSelect(wsPath)
  let project = await fx.settle(fx.McpTab, props)
  assert.equal(ofType(project, fx.ScopeTabs).props.active, wsPath)
  assert.equal(ofType(project, fx.ServerList).props.servers[0]?.serverName, projectRow.serverName)
  const start = calls.length
  if (!refresh.cancelled) await refresh.fn()
  project = await fx.settle(fx.McpTab, props)
  assert.equal(ofType(project, fx.ServerList).props.servers[0]?.serverName, projectRow.serverName)
  assert.ok(calls.slice(start).every(({ method }) => method !== 'list'), 'old refresh cannot issue a global read')
})

test('file selection sends the actual document to the current skill target', async (t) => {
  const fx = fixture()
  const target = { source: 'user-dsh', root: '/audit/skills', scope: 'user', writable: true }
  const requests = []
  const props = { workspaces: [], async call(method, args) {
    if (method === 'skillTargets') return { ok: true, targets: [target] }
    if (method === 'list') return { ok: true, skills: [] }
    if (method === 'importSkill') { requests.push(args); return { ok: true } }
    return { ok: true, categories: [] }
  } }
  const tree = await fx.mount(fx.SkillsPanel, props)
  t.after(() => fx.unmount(fx.SkillsPanel))
  const chooser = find(tree, (node) => node.type === 'input' && node.props.type === 'file')
  const content = '---\nname: local-audit\ndescription: Local file fixture\n---\n'
  const file = new File([content], 'local-audit.md', { type: 'text/markdown' })
  const input = { value: file.name, files: [file] }
  assert.doesNotThrow(() => chooser.props.onChange({ target: input }))
  await fx.settle(fx.SkillsPanel, props)
  assert.equal(input.value, '', 'choosing the same file again must work')
  assert.equal(requests.length, 1)
  assert.equal(requests[0].content, await file.text())
  assert.equal(requests[0].source, target.source)
  assert.equal(requests[0].root, target.root)
})

test('a late skill detail response cannot replace the new selection body', async (t) => {
  const fx = fixture()
  const skills = [skill('alpha'), skill('beta')]
  const pending = new Map()
  const props = { workspaces: [], async call(method, args) {
    if (method === 'list') return { ok: true, skills }
    if (method === 'detail') return new Promise((resolve) => pending.set(args.name, resolve))
    return { ok: true, targets: [] }
  } }
  const tree = await fx.mount(fx.SkillsPanel, props)
  t.after(() => fx.unmount(fx.SkillsPanel))
  const second = find(tree, (node) => node.type === fx.SkillRow && node.props.row.name === skills[1].name)
  second.props.onSelect(second.props.row)
  const firstBody = { content: 'alpha document' }
  const secondBody = { content: 'beta document' }
  assert.ok(pending.has(skills[0].name) && pending.has(skills[1].name))
  pending.get(skills[1].name)({ ok: true, skill: secondBody })
  let detail = ofType(await fx.settle(fx.SkillsPanel, props), fx.SkillDetailPane)
  assert.equal(detail.props.body.text, secondBody.content)
  pending.get(skills[0].name)({ ok: true, skill: firstBody })
  detail = ofType(await fx.settle(fx.SkillsPanel, props), fx.SkillDetailPane)
  assert.equal(detail.props.row.name, skills[1].name)
  assert.equal(detail.props.body.text, secondBody.content)
})

test('an existing skill selection reloads its pending detail when the RPC source changes', async (t) => {
  const fx = fixture()
  const selected = skill('alpha')
  const initial = Promise.withResolvers()
  const fresh = Promise.withResolvers()
  const requests = []
  const call = (body) => async (method, args) => {
    if (method === 'list') return { ok: true, skills: [selected] }
    if (method === 'detail') { requests.push(args); return body.promise }
    return { ok: true, targets: [] }
  }
  const props = { workspaces: [], call: call(initial) }
  await fx.mount(fx.SkillsPanel, props)
  t.after(() => fx.unmount(fx.SkillsPanel))
  assert.equal(requests.length, 1)
  const reconnected = { ...props, call: call(fresh) }
  await fx.mount(fx.SkillsPanel, reconnected)
  assert.equal(requests.length, 2, 'the existing selection should load from the new source')
  const content = 'new source document'
  fresh.resolve({ ok: true, skill: { content } })
  await fx.settle(fx.SkillsPanel, reconnected)
  initial.resolve({ ok: true, skill: { content: 'old source document' } })
  const detail = ofType(await fx.settle(fx.SkillsPanel, reconnected), fx.SkillDetailPane)
  assert.equal(detail.props.row.name, selected.name)
  assert.equal(detail.props.body.text, content)
})

test('late skill list and target responses cannot restore a superseded workspace revision', async (t) => {
  const fx = fixture()
  const listPending = []
  const targetPending = []
  const summaries = []
  const entry = hubEntry('late-response')
  const freshTarget = {
    source: 'project-agents', root: '/audit/fresh/.agents/skills', projectPath: '/audit/fresh',
    scope: 'project', writable: true,
  }
  const staleTarget = {
    source: 'project-agents', root: '/audit/stale/.agents/skills', projectPath: '/audit/stale',
    scope: 'project', writable: true,
  }
  const call = (method) => {
    if (method === 'list') return new Promise((resolve) => listPending.push(resolve))
    if (method === 'skillTargets') return new Promise((resolve) => targetPending.push(resolve))
    if (method === 'skillHubSearch') return Promise.resolve({ ok: true, total: 1, skills: [entry] })
    if (method === 'skillHubCategories') return Promise.resolve({ ok: true, labels: {} })
    return Promise.resolve({ ok: true })
  }
  let props = {
    call, workspaces: ['/audit/fresh'], workspaceRevision: 'revision-1',
    mode: 'manage', onSummary: (info) => summaries.push(info),
  }
  fx.render(fx.SkillsPanel, props)
  await fx.settle(fx.SkillsPanel, props)
  t.after(() => fx.unmount(fx.SkillsPanel))
  assert.equal(listPending.length, 1)
  assert.equal(targetPending.length, 1)

  props = { ...props, workspaceRevision: 'revision-2' }
  fx.render(fx.SkillsPanel, props)
  await fx.settle(fx.SkillsPanel, props)
  assert.equal(listPending.length, 2, 'a revision change starts a new list request')
  assert.equal(targetPending.length, 2, 'a revision change starts a new target request')

  listPending[1]({ ok: true, skills: [skill('fresh')] })
  targetPending[1]({ ok: true, targets: [freshTarget] })
  await fx.settle(fx.SkillsPanel, props)
  listPending[0]({ ok: true, skills: [skill('stale')] })
  targetPending[0]({ ok: true, targets: [staleTarget] })
  await fx.settle(fx.SkillsPanel, props)

  let tree = fx.render(fx.SkillsPanel, props)
  assert.deepEqual(
    [...nodes(tree)].filter((node) => node.type === fx.SkillRow).map((node) => node.props.row.name),
    ['fresh'],
    'the late old list must not replace the latest rows',
  )
  assert.equal(summaries.at(-1)?.count, 1, 'the summary must also stay owned by the latest request')

  props = { ...props, mode: 'market' }
  fx.render(fx.SkillsPanel, props)
  await fx.settle(fx.SkillsPanel, props)
  tree = fx.render(fx.SkillsPanel, props)
  const card = find(tree, (node) => node.props?.entry?.slug === entry.slug && typeof node.props.onInstall === 'function')
  card.props.onInstall(card.props.entry)
  await fx.settle(fx.SkillsPanel, props)
  const modal = find(fx.render(fx.SkillsPanel, props), (node) => Array.isArray(node.props?.scopeOptions)
    && typeof node.props?.onConfirm === 'function')
  assert.deepEqual(
    [...modal.props.scopeOptions].map((option) => option.root),
    [freshTarget.root],
    'the late old target request must not restore a stale install location',
  )
})

test('a same-revision skill retry invalidates an earlier list response', async (t) => {
  const fx = fixture()
  const pending = []
  const summaries = []
  const call = async (method) => {
    if (method === 'list') return new Promise((resolve) => pending.push(resolve))
    if (method === 'skillTargets') return { ok: true, targets: [] }
    if (method === 'skillHubSearch') return { ok: true, total: 0, skills: [] }
    if (method === 'skillHubCategories') return { ok: true, labels: {} }
    return { ok: true }
  }
  const props = {
    call, workspaces: ['/audit/retry'], workspaceRevision: 'same-revision',
    onSummary: (info) => summaries.push(info),
  }
  const tree = await fx.mount(fx.SkillsPanel, props)
  t.after(() => fx.unmount(fx.SkillsPanel))
  const refresh = find(tree, (node) => typeof node.props?.onRefresh === 'function'
    && String(node.props?.text).includes('个技能'))
  refresh.props.onRefresh()
  await fx.settle(fx.SkillsPanel, props)
  assert.equal(pending.length, 2, 'manual refresh must issue a new request even with the same revision')

  pending[1]({ ok: true, skills: [skill('new')] })
  await fx.settle(fx.SkillsPanel, props)
  pending[0]({ ok: true, skills: [skill('old')] })
  const treeAfter = await fx.settle(fx.SkillsPanel, props)
  assert.deepEqual(
    [...nodes(treeAfter)].filter((node) => node.type === fx.SkillRow).map((node) => node.props.row.name),
    ['new'],
  )
  assert.equal(summaries.at(-1)?.count, 1)
})

test('a failed target refresh clears writable candidates instead of rebuilding them from old rows', async (t) => {
  const fx = fixture()
  const project = {
    ...skill('project-copy'), source: 'project-agents', scope: 'project',
    cwd: '/audit/retained', root: '/audit/retained/.agents/skills',
  }
  const globalTarget = {
    source: 'user-agents', scope: 'global', root: '/audit/global/.agents/skills', writable: true,
  }
  const projectTarget = {
    source: 'project-agents', scope: 'project', root: project.root,
    projectPath: project.cwd, writable: true,
  }
  const entry = hubEntry('target-failure')
  let failTargets = false
  const call = async (method) => {
    if (method === 'list') return { ok: true, skills: [project] }
    if (method === 'skillTargets') return failTargets
      ? { ok: false, error: 'workspace registry unavailable' }
      : { ok: true, targets: [globalTarget, projectTarget] }
    if (method === 'skillHubSearch') return { ok: true, total: 1, skills: [entry] }
    if (method === 'skillHubCategories') return { ok: true, labels: {} }
    return { ok: true }
  }
  let props = { call, workspaces: [project.cwd], workspaceRevision: 'r1', mode: 'market' }
  const openModal = async () => {
    fx.render(fx.SkillsPanel, props)
    await fx.settle(fx.SkillsPanel, props)
    const tree = fx.render(fx.SkillsPanel, props)
    const card = find(tree, (node) => node.props?.entry?.slug === entry.slug
      && typeof node.props.onInstall === 'function')
    card.props.onInstall(card.props.entry)
    await fx.settle(fx.SkillsPanel, props)
    return find(fx.render(fx.SkillsPanel, props), (node) => Array.isArray(node.props?.scopeOptions)
      && typeof node.props?.onConfirm === 'function')
  }
  const first = await openModal()
  t.after(() => fx.unmount(fx.SkillsPanel))
  assert.equal([...first.props.scopeOptions].length, 2)

  failTargets = true
  props = { ...props, workspaceRevision: 'r2' }
  const failed = await openModal()
  assert.deepEqual(
    [...failed.props.scopeOptions],
    [],
    'after target discovery fails, old rows must not recreate a writable project target',
  )
})

test('a late shell skills probe cannot overwrite a newer panel summary', async (t) => {
  const fx = fixture()
  const { props } = mcpPanel(fx)
  const lateProbe = Promise.withResolvers()
  props.remotes.skills = async (method) => {
    if (method === 'list') return lateProbe.promise
    if (method === 'skillTargets') return { ok: true, targets: [] }
    if (method === 'skillHubSearch') return { ok: true, total: 0, skills: [] }
    if (method === 'skillHubCategories') return { ok: true, labels: {} }
    return { ok: true }
  }
  let tree = await fx.mount(fx.McpTab, props)
  t.after(() => fx.unmount(fx.McpTab))
  find(tree, (node) => node.type === 'button' && node.props?.key === 'skills').props.onClick()
  tree = await fx.settle(fx.McpTab, props)
  const panel = find(tree, (node) => node.type === fx.SkillsPanel)
  assert.ok(panel, 'the panel must mount before the old probe resolves')
  panel.props.onSummary({ state: 'ready', count: 1, error: '', scopeTabs: [] })
  tree = await fx.settle(fx.McpTab, props)

  lateProbe.resolve({ ok: false, error: 'late probe failure' })
  tree = await fx.settle(fx.McpTab, props)
  assert.ok(![...nodes(tree)].some((node) => node.type === fx.Notice && node.props?.key === 'skills-down'),
    'the newer panel summary must keep the service ready')
  assert.ok([...nodes(tree)].some((node) => String(node.props?.className).includes('dsh-mcp-seg-count')
    && String(node.props?.children) === '1'), 'the latest panel count must remain visible')
})

test('shared workspace titles keep stable keys and a changed main directory locks until reselected', async (t) => {
  const fx = fixture()
  let workspaces = [
    { key: 'workspace:alpha', path: '/audit/shared', name: 'Alpha', serverCount: 1, sharedConfig: true },
    { key: 'workspace:beta', path: '/audit/shared', name: 'Beta', serverCount: 1, sharedConfig: true },
  ]
  const viewPaths = []
  const props = {
    timer: fx.timer, floating: true, onClose() {},
    remotes: {
      skills: async () => ({ ok: true, skills: [], targets: [] }),
      async mcp(method, args) {
        if (method === 'listWorkspaces') return { ok: true, workspaces, revision: JSON.stringify(workspaces) }
        if (method === 'list') return { ok: true, servers: [globalRow], revision: 'global-1' }
        if (method === 'getWorkspaceView') {
          viewPaths.push(args.wsPath)
          return { ok: true, servers: [projectRow], global: [], revision: 'project-1' }
        }
        if (method === 'tools' || method === 'updateHint') return { ok: true, tools: [] }
        return { ok: true }
      },
    },
  }
  let tree = await fx.mount(fx.McpTab, props)
  t.after(() => fx.unmount(fx.McpTab))
  let tabs = ofType(tree, fx.ScopeTabs)
  assert.deepEqual(
    [...tabs.props.tabs].map((tab) => tab.key),
    ['global', 'workspace:alpha', 'workspace:beta'],
    'shared physical roots must remain distinct by stable workspace key',
  )
  tabs.props.onSelect('workspace:beta')
  tree = await fx.settle(fx.McpTab, props)
  assert.equal(ofType(tree, fx.ScopeTabs).props.active, 'workspace:beta')
  assert.equal(find(tree, (node) => hasClass(node, 'dsh-mcp-ws-body')).props['data-ws-path'], '/audit/shared')
  assert.ok(find(tree, (node) => node.type === fx.Notice && node.props?.key === 'workspace-shared-config'))

  workspaces = [
    { key: 'workspace:beta', path: '/audit/moved', name: 'Beta', serverCount: 1, sharedConfig: false },
    { key: 'workspace:alpha', path: '/audit/shared', name: 'Alpha', serverCount: 1, sharedConfig: false },
  ]
  const refresh = [...nodes(tree)].find((node) => node.props?.children === '刷新' && typeof node.props.onClick === 'function')
  assert.ok(refresh, 'refresh action must be available')
  await refresh.props.onClick()
  tree = await fx.settle(fx.McpTab, props)
  assert.equal(ofType(tree, fx.ScopeTabs).props.active, 'workspace:beta', 'the selected key stays selected')
  assert.ok(find(tree, (node) => node.type === fx.Notice && node.props?.key === 'workspace-selection-invalid'),
    'the same key with a different path must be treated as an invalid selection')
  const header = find(tree, (node) => hasClass(node, 'dsh-mcp-head-actions'))
  assert.equal(find(header, (node) => node.props?.children === '添加项目 MCP').props.disabled, true,
    'project write actions must be disabled while the selected path is stale')
  assert.equal(find(header, (node) => node.props?.children === '导出').props.disabled, true)

  ofType(tree, fx.ScopeTabs).props.onSelect('workspace:beta')
  tree = await fx.settle(fx.McpTab, props)
  assert.equal(find(tree, (node) => hasClass(node, 'dsh-mcp-ws-body')).props['data-ws-path'], '/audit/moved')
  assert.equal(viewPaths.at(-1), '/audit/moved', 'reselection explicitly authorizes the new main directory')
  assert.ok(![...nodes(tree)].some((node) => node.type === fx.Notice && node.props?.key === 'workspace-selection-invalid'))
})

test('skills do not re-fetch because an unchanged workspace list was polled', async (t) => {
  const fx = fixture()
  const { props } = mcpPanel(fx)
  const opened = await fx.mount(fx.McpTab, props)
  t.after(() => fx.unmount(fx.McpTab))
  const tick = [...fx.polls][0]
  assert.ok(tick, 'the active MCP face has a polling timer')
  find(opened, (node) => node.type === 'button' && node.props?.key === 'skills').props.onClick()
  const skillsProps = ofType(await fx.settle(fx.McpTab, props), fx.SkillsPanel).props
  tick.fn()
  const nextProps = ofType(await fx.settle(fx.McpTab, props), fx.SkillsPanel).props
  assert.strictEqual(nextProps.workspaces, skillsProps.workspaces, 'identical workspace paths must not trigger dependent reads')
})

test('the background MCP face does not poll its view while skills are open', async (t) => {
  const fx = fixture()
  const { props, calls } = mcpPanel(fx)
  const opened = await fx.mount(fx.McpTab, props)
  t.after(() => fx.unmount(fx.McpTab))
  find(opened, (node) => node.type === 'button' && node.props?.key === 'skills').props.onClick()
  await fx.settle(fx.McpTab, props)
  const start = calls.length
  for (const poll of fx.polls) poll.fn()
  await waitFor()
  assert.ok(calls.slice(start).every(({ method }) => method !== 'list' && method !== 'getWorkspaceView'))
})

test('an explicit MCP retry still works from another face with polling paused', async (t) => {
  const fx = fixture()
  const { props } = mcpPanel(fx)
  const fallback = props.remotes.mcp
  let reads = 0
  props.remotes.mcp = async (method, args) => {
    if (method === 'list' && ++reads === 1) return { ok: false, error: 'fixture offline' }
    return fallback(method, args)
  }
  const opened = await fx.mount(fx.McpTab, props)
  t.after(() => fx.unmount(fx.McpTab))
  find(opened, (node) => node.type === 'button' && node.props?.key === 'skills').props.onClick()
  const skills = await fx.settle(fx.McpTab, props)
  const error = find(skills, (node) => node.type === fx.Notice && node.props.key === 'load-failed')
  const retry = error.props.actions.find((action) => action.props.key === 'retry')
  await retry.props.onClick()
  const recovered = await fx.settle(fx.McpTab, props)
  assert.equal(reads, 2, 'explicit retry reads MCP even when background polling is paused')
  assert.ok(![...nodes(recovered)].some((node) => node.type === fx.Notice && node.props.key === 'load-failed'))
})

test('scope controls, including overflow, are native keyboard buttons', async (t) => {
  const fx = fixture()
  const scopes = [{ key: 'global', label: 'Global' }, { key: wsPath, label: 'Long project label for overflow' }]
  const selections = []
  const props = { tabs: scopes, active: 'global', onSelect: (scope) => selections.push(scope) }
  let tree = fx.render(fx.ScopeTabs, props)
  t.after(() => fx.unmount(fx.ScopeTabs))
  find(tree, (node) => hasClass(node, 'dsh-mcp-tabs')).props.ref.current = { clientWidth: 150 }
  tree = await fx.settle(fx.ScopeTabs, props)
  const active = find(tree, (node) => node.props?.key === 'global')
  assert.equal(active.type, 'button')
  assert.equal(active.props['aria-pressed'], true)
  const more = find(tree, (node) => hasClass(node, 'more'))
  assert.equal(more.type, 'button')
  assert.equal(more.props['aria-expanded'], false)
  more.props.onClick({ stopPropagation() {} })
  tree = fx.render(fx.ScopeTabs, props)
  const hidden = find(tree, (node) => node.props?.key === wsPath)
  assert.equal(hidden.type, 'button')
  hidden.props.onClick({ stopPropagation() {} })
  assert.deepEqual(selections, [wsPath])
})

test('leaving the scopes overflow by keyboard dismisses it without pulling focus back', async (t) => {
  const fx = fixture()
  const props = { tabs: [{ key: 'global', label: 'Global' }, { key: wsPath, label: 'Long label for overflow' }], active: 'global', onSelect() {} }
  let tree = fx.render(fx.ScopeTabs, props)
  t.after(() => fx.unmount(fx.ScopeTabs))
  find(tree, (node) => hasClass(node, 'dsh-mcp-tabs')).props.ref.current = { clientWidth: 128 }
  tree = await fx.settle(fx.ScopeTabs, props)
  find(tree, (node) => hasClass(node, 'more')).props.onClick()
  tree = fx.render(fx.ScopeTabs, props)
  assert.ok([...nodes(tree)].some((node) => node.props?.key === wsPath))
  const next = {}
  tree.props.onBlur?.({ currentTarget: { contains: () => false }, relatedTarget: next })
  tree = fx.render(fx.ScopeTabs, props)
  assert.ok(![...nodes(tree)].some((node) => node.props?.key === wsPath))
  assert.equal(find(tree, (node) => hasClass(node, 'more')).props['aria-expanded'], false)
})

test('list rows keep selection separate from the MCP and skill switches', () => {
  const fx = fixture()
  for (const [row, Control] of [
    [find(fx.ServerList({ servers: [globalRow] }), (node) => hasClass(node, 'dsh-mcp-item')), fx.Toggle],
    [find(fx.render(fx.GlobalServerList, { servers: [globalRow] }), (node) => hasClass(node, 'dsh-mcp-item')), fx.EyeToggle],
    [fx.SkillRow({ row: skill('alpha'), onToggle() {} }), fx.Toggle],
  ]) {
    assert.notEqual(row.props.role, 'button', 'wrapping two actions in a button hides the child semantics')
    assert.equal(row.props.onKeyDown, undefined, 'row cannot cancel a descendant button default action')
    const control = ofType(row, Control)
    const pick = find(row, (node) => node.type === 'button' && node.props?.['aria-pressed'] !== undefined)
    assert.ok(![...nodes(pick)].includes(control), 'selection and switch are independent controls')
  }
})

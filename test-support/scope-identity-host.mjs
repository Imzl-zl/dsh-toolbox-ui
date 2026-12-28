// Real package trees, Loader, ToolRuntime and MCP. Copies live below the checkout
// so their unchanged external imports resolve through its installed node_modules.
import assert from 'node:assert/strict'
import { copyFile, cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { pluginModuleUrl } from './plugin-under-test.mjs'

const { installAgentRuntime } = await import(pluginModuleUrl('lib/workspace-runtime.js'))

const require = createRequire(import.meta.url)
const checkout = dirname(dirname(fileURLToPath(import.meta.url)))
const SCOPE = '@deepseek-ai/dsh-scope'
const TOOLS = '@deepseek-ai/dsh-tools'
const MCP = '@deepseek-ai/dsh-mcp-client'

async function packageDirectory(resolver, name) {
  let directory = dirname(resolver.resolve(name))
  for (;;) {
    try {
      if (JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')).name === name) return directory
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    const parent = dirname(directory)
    if (parent === directory) throw new Error(`Cannot locate installed package ${name}`)
    directory = parent
  }
}

async function copyPackage(root, name) {
  const source = dirname(require.resolve(`${name}/package.json`))
  const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'))
  const target = join(root, 'node_modules', ...name.split('/'))
  await mkdir(target, { recursive: true })
  await cp(join(source, 'lib'), join(target, 'lib'), { recursive: true })
  await copyFile(join(source, 'package.json'), join(target, 'package.json'))
  assert.deepEqual(await readFile(join(target, manifest.main)), await readFile(join(source, manifest.main)), `${name} must remain unmodified`)
  // A pnpm package's peers are not necessarily visible from the checkout root.
  // Preserve their original physical identities; only scope is deliberately
  // replaced by the scenario's copied package tree below.
  const original = createRequire(join(source, 'package.json'))
  for (const dependency of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies })) {
    if ([SCOPE, TOOLS, MCP].includes(dependency)) continue
    let installed
    try {
      installed = original.resolve(dependency)
    } catch (error) {
      if (error.code === 'MODULE_NOT_FOUND' && manifest.peerDependenciesMeta?.[dependency]?.optional) continue
      throw error
    }
    try {
      if (require.resolve(dependency) === installed) continue
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error
    }
    const link = join(target, 'node_modules', ...dependency.split('/'))
    await mkdir(dirname(link), { recursive: true })
    await symlink(await packageDirectory(original, dependency), link, process.platform === 'win32' ? 'junction' : 'dir')
  }
  return target
}

/** 'local' is the plugin's installed package; 'duplicate' is an unchanged copy. */
export async function createScopeIdentityHost({ loaderScope = 'local', mcpScope = loaderScope, toolsScope = loaderScope, synchronousFailure = false, mcpConditionalExports = false } = {}) {
  const root = await realpath(await mkdtemp(join(checkout, '.tmp-scope-identity-')))
  const agentScopes = []
  const projectScopeFibers = []
  const scopeFibers = []
  const mcpFibers = []
  const requests = []
  let ctx
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST') { response.writeHead(405); response.end(); return }
    let body = ''
    for await (const chunk of request) body += chunk
    const message = JSON.parse(body)
    requests.push({ path: request.url, method: message.method })
    if (message.id === undefined) { response.writeHead(202); response.end(); return }
    let result = {}
    if (message.method === 'initialize') result = {
      protocolVersion: message.params.protocolVersion,
      capabilities: { tools: {} }, serverInfo: { name: 'scope-identity-fixture', version: '1.0.0' },
    }
    if (message.method === 'tools/list') result = { tools: [{
      name: 'echo', description: 'Echo from this project.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    }] }
    if (message.method === 'tools/call') result = { content: [{ type: 'text', text: `${request.url}:${message.params.arguments?.text ?? ''}` }] }
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
  })
  async function cleanup() {
    try {
      for (const scope of agentScopes) await scope.dispose()
      await ctx?.fiber.dispose()
    } finally {
      server.closeAllConnections()
      if (server.listening) await new Promise(resolve => server.close(resolve))
      assert.equal(await realpath(root), root)
      assert.equal(dirname(root).toLowerCase(), checkout.toLowerCase())
      assert.ok(basename(root).startsWith('.tmp-scope-identity-'))
      await rm(root, { recursive: true, force: true })
    }
  }
  try {
    await writeFile(join(root, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
    if (loaderScope === 'duplicate') await copyPackage(root, SCOPE)
    for (const [name, peer] of [[MCP, mcpScope], [TOOLS, toolsScope]]) {
      const conditionalMcp = name === MCP && mcpConditionalExports
      if (peer === 'local' && !conditionalMcp) continue
      const packageRoot = await copyPackage(root, name)
      if (loaderScope !== 'duplicate' && peer !== 'local') await copyPackage(packageRoot, SCOPE)
      if (conditionalMcp) {
        const manifestPath = join(packageRoot, 'package.json')
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
        manifest.exports = { '.': { import: './lib/index.js', require: './require-only.mjs', default: './lib/index.js' } }
        await writeFile(manifestPath, JSON.stringify(manifest, null, 2))
        await writeFile(join(packageRoot, 'require-only.mjs'), 'export const apply = () => {};\n')
      }
    }
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    ctx = new Context()
    ctx.baseUrl = pathToFileURL(join(root, 'package.json')).href
    // The floor Loader's native import resolves relative to its own package,
    // not baseUrl. Copy it too so both Loader generations import this host tree.
    const loaderPackage = await copyPackage(root, '@deepseek-ai/cordis-plugin-loader')
    const { default: HostLoader } = await import(pathToFileURL(join(loaderPackage, 'lib/index.js')).href)
    await ctx.plugin(HostLoader)
    // Optional native addons may expose internals even without a Node flag.
    // Select both real Loader paths deliberately: default native; flag v2.
    if (!process.execArgv.includes('--expose-internals')) ctx.loader.internal = undefined
    const scopeModule = await ctx.loader.import(SCOPE)
    const toolsModule = await ctx.loader.import(TOOLS)
    const mcpEntry = createRequire(pathToFileURL(join(root, 'package.json'))).resolve(MCP)
    const mcpScopeModule = await import(pathToFileURL(createRequire(mcpEntry).resolve(SCOPE)).href)
    ctx.provide('systemPrompt', { tools() {}, section() {}, getSectionOrder() { return 0 } })
    await ctx.plugin(toolsModule.default)
    // 0.3 的真实组合里一定有工具注册根；缺了它 tools.getAll() 会抛 TOOL_REGISTRY_UNAVAILABLE。
    // 0.2 腿没有这个包（那一代由 tool-executor-native 提供注册根），只在包存在时挂。
    try {
      const NativeRoot = await import('@deepseek-ai/dsh-tool-registry-native')
      await ctx.plugin(NativeRoot)
    } catch (error) {
      if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error
    }
    const tools = ctx.get('tools')
    assert.ok(tools, 'real ToolRuntime must activate')
    ctx.on('internal/plugin', fiber => {
      if (fiber.uid === null) return
      if (fiber.runtime?.callback?.name === 'scope') {
        scopeFibers.push(fiber)
        if (fiber.parent.fiber === ctx.fiber) projectScopeFibers.push(fiber)
      }
      if (fiber.runtime?.name === 'mcp-client') {
        mcpFibers.push(fiber)
        if (synchronousFailure) throw new Error('scope fixture: synchronous MCP publication failure')
      }
    }, { global: true })
    ctx.provide('agents', {})
    installAgentRuntime(ctx)
    const wsA = join(root, 'ws-a')
    const wsB = join(root, 'ws-b')
    const url = `http://127.0.0.1:${server.address().port}`
    for (const [workspace, suffix] of [[wsA, '/a'], [wsB, '/b']]) {
      await mkdir(join(workspace, '.dsh'), { recursive: true })
      await writeFile(join(workspace, '.dsh', 'mcp.json'), JSON.stringify({ mcpServers: { fixture: {
        url: url + suffix, failOnStartupError: true, startupTimeoutMs: 1500, readyTimeoutMs: 3000,
        closeTimeoutMs: 1000, reconnect: { enabled: false },
      } } }))
    }
    return {
      ctx, tools, scopeModule, mcpScopeModule, toolsModule, wsA, wsB, requests, projectScopeFibers, scopeFibers, mcpFibers, cleanup,
      async createAgent(workspace = wsA) {
        let complete
        const ready = new Promise(resolve => { complete = resolve })
        ctx.inject(['tools'], toolCtx => {
          const key = { index: agentScopes.length }
          const scope = scopeModule.createScope(toolCtx, key)
          agentScopes.push(scope)
          complete({ key, scope })
        })
        const created = await ready
        const agent = { ctx: created.scope.ctx, session: { header: { cwd: workspace } } }
        await ctx.serial(ctx, 'agent/created', { agent, source: 'startup' })
        return { ...created, agent }
      },
    }
  } catch (error) {
    await cleanup()
    throw error
  }
}

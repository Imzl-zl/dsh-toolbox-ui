import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { extractNpmTarball, readNpmTarballArchive } from '../scripts/npm-tarball.mjs'

const execFileAsync = promisify(execFile)
const projectRoot = new URL('..', import.meta.url)
// 版本号只有一处真源（package.json）：这里断言的是"打包产物带着**仓库当前**的版本"，
// 而不是"等于某个写死的字符串"。写死过一次，bump 版本时就变成第三个真源。
const projectManifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const dshHostPackages = [
  '@deepseek-ai/dsh-agent',
  '@deepseek-ai/dsh-agent-loop',
  '@deepseek-ai/dsh-app-boot',
  '@deepseek-ai/dsh-atomic-write',
  '@deepseek-ai/dsh-mcp-client',
  '@deepseek-ai/dsh-scope',
  '@deepseek-ai/dsh-skill',
  '@deepseek-ai/dsh-home-paths',
  '@deepseek-ai/dsh-tools',
  '@deepseek-ai/dsh-typert-protocol',
]
// 支持窗口：DSH 0.3.0-rc.3 起并显式覆盖 0.4.0-alpha.1（与 package-contract 的窗口常量同义）。
const COMPAT_WINDOW = '>=0.3.0-rc.3 <0.4.0-0 || >=0.4.0-alpha.1 <0.5.0-0'

async function npmPack(packDir) {
  const cwd = fileURLToPath(projectRoot)
  const args = ['pack', '--json', '--pack-destination', packDir]
  if (process.platform !== 'win32') return execFileAsync('npm', args, { cwd, windowsHide: true })
  return execFileAsync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'npm', ...args], { cwd, windowsHide: true })
}

async function linkPackage(nodeModules, name) {
  const source = await realpath(new URL(`../node_modules/${name}`, import.meta.url))
  const target = join(nodeModules, ...name.split('/'))
  await mkdir(dirname(target), { recursive: true })
  await symlink(source, target, process.platform === 'win32' ? 'junction' : 'dir')
}

test('packed artifact resolves required DSH peers from the host fallback', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-mcp-artifact-'))
  try {
    let archivePath = process.env.DSH_RELEASE_ARTIFACT
    if (archivePath) {
      archivePath = await realpath(archivePath)
      const expected = process.env.DSH_RELEASE_ARTIFACT_SHA256
      if (expected) {
        const actual = createHash('sha256').update(await readFile(archivePath)).digest('hex')
        assert.equal(actual, expected, 'each host leg must consume the exact release artifact bytes')
      }
    } else {
      const packDir = join(root, 'pack')
      await mkdir(packDir)
      const { stdout } = await npmPack(packDir)
      const [{ filename }] = JSON.parse(stdout)
      archivePath = join(packDir, filename)
    }
    const entries = await readNpmTarballArchive(archivePath)
    const profileModules = join(root, 'profiles', 'web', 'node_modules')
    const packageRoot = join(profileModules, 'dsh-toolbox-ui')
    await extractNpmTarball(archivePath, packageRoot)

    const packedManifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'))
    assert.equal(packedManifest.version, projectManifest.version)
    assert.equal(packedManifest.engines?.dsh, COMPAT_WINDOW)
    for (const name of dshHostPackages) {
      assert.equal(packedManifest.dependencies?.[name], undefined)
      assert.equal(packedManifest.optionalDependencies?.[name], undefined)
      assert.equal(packedManifest.peerDependencies?.[name], COMPAT_WINDOW)
      assert.notEqual(packedManifest.peerDependenciesMeta?.[name]?.optional, true)
    }
    const packedText = entries
      .filter((entry) => /\.(?:js|json|md|ya?ml)$/.test(entry.path))
      .map((entry) => entry.data.toString('utf8'))
      .join('\n')
    assert.doesNotMatch(packedText, /(?:0\.1\.0-)?rc\.6/)

    // 发布体积：markdown 文档随包（使用者能读到设计与安装说明），但截图不随包。
    // npm 页面上的图片来自 raw.githubusercontent（实测 5/5 张图正常渲染），
    // 把 956KB 截图带进 tarball 属于白付。
    const paths = entries.map((entry) => entry.path)
    assert.equal(paths.some((path) => path.startsWith('package/docs/images/')), false, '截图不得随包发布')
    assert.ok(paths.includes('package/docs/design.md'), 'docs/design.md 应在包里')
    assert.ok(paths.includes('package/docs/installation.md'), 'docs/installation.md 应在包里')
    assert.ok(paths.includes('package/docs/json-import.md'), 'docs/json-import.md 应在包里')
    // 技能能力面的使用说明：装了插件的用户要能从包里读到它，而不是只能上网找。
    assert.ok(paths.includes('package/docs/skills.md'), 'docs/skills.md 应在包里')
    for (const language of ['en', 'zh', 'ru']) {
      const locale = `locale/${language}.json`
      assert.ok(paths.includes(`package/${locale}`), `${locale} 应在包里`)
      const { meta } = JSON.parse(await readFile(join(packageRoot, locale), 'utf8'))
      assert.ok(paths.includes(`package/${meta.detail}`), `${meta.detail} 应在包里`)
    }
    // scripts/ 与 test/ 是开发期的契约闸门（主题判据 + 令牌清单 + 全部用例），不随包发布：
    // 使用者装到的是预构建的 lib/，跑不到也用不上这些。反过来，plugin 的发布体积一旦混进
    // 它们，说明 files 字段被人放宽了，顺带会把开发期才需要的依赖关系带进用户环境。
    assert.equal(paths.some((path) => path.startsWith('package/scripts/')), false, 'scripts/ 不得随包发布')
    assert.equal(paths.some((path) => path.startsWith('package/test/')), false, 'test/ 不得随包发布')
    // 客户端分片是**构建输入**（源），随包发布的只有拼好的单文件产物：
    // 两份都进 tarball 等于让使用者同时看到"哪份是真的"这个问题。
    assert.equal(paths.some((path) => path.startsWith('package/lib/client/')), false, 'lib/client/ 分片不得随包发布')
    assert.ok(paths.includes('package/lib/client.js'), '单文件客户端产物必须在包里')
    // 输出精简的预编译 WASM 与校验清单必须随包发布，而 Rust 源码与 target 构建产物不得进 tarball。
    assert.ok(paths.includes('package/lib/compactor/core.wasm'), 'lib/compactor/core.wasm 必须在包里')
    assert.ok(paths.includes('package/lib/compactor/core.wasm.json'), 'lib/compactor/core.wasm.json 必须在包里')
    assert.equal(paths.some((path) => path.startsWith('package/crates/')), false, 'crates/ 不得随包发布')

    const hostModules = join(root, 'profiles', 'node_modules')
    await linkPackage(profileModules, 'yaml')
    await linkPackage(profileModules, 'zod')
    // 与 yaml / zod 一样是插件自己声明的运行期依赖（Codex 的 config.toml 是 TOML）：
    // 打包产物必须能从 profile 的 node_modules 解析到它，否则插件加载即失败。
    await linkPackage(profileModules, 'smol-toml')
    await linkPackage(profileModules, 'import-meta-resolve')
    for (const name of dshHostPackages) await linkPackage(hostModules, name)
    // 不在 dsh-* 命名空间（版本线不同），但同样从宿主机层解析：
    // reveal 用它把 `!!js` 配置节点求值成有效运行值。真实 DSH_HOME 的
    // profiles/node_modules 里带这个包，已实测确认。
    await linkPackage(hostModules, '@deepseek-ai/cordis-plugin-loader')

    const entry = await import(`${pathToFileURL(join(packageRoot, 'lib', 'index.js')).href}?artifact`)
    assert.equal(typeof entry.default, 'function')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

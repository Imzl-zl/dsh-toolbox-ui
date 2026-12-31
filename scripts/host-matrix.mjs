#!/usr/bin/env node
// 宿主矩阵：把本仓库的**源码**复制到一棵独立安装树里，装上指定的那一代 DSH 宿主包，
// 然后在它里面跑全量用例。腿清单在 `scripts/host-presets.mjs`（唯一一份）。
//
// 为什么不在仓库自己的 node_modules 上换版本：
//   · `pnpm-lock.yaml` 被 `test/package-contract.test.mjs` 当作"开发基线"的唯一证据，
//     CI 里改一次版本就会把那条断言变成假的；
//   · 各腿必须能并行、互不影响，且**跑在真实安装出来的依赖树**上（junction 复用会掩盖解析问题）。
//
// 用法：
//   node scripts/host-matrix.mjs --host 0.3.0-rc.5
//   node scripts/host-matrix.mjs --host 0.3.0-rc.5 --dir D:/tmp/matrix-rc5 --no-install
//   node scripts/host-matrix.mjs --host 0.4.0-rc.1 --keep           # 保留安装树（排障用）
//   node scripts/host-matrix.mjs --host 0.3.0-rc.5 --artifact ./dsh-toolbox-ui-2.1.0.tgz
//
// 不传 --dir 时每次用 mkdtemp 创建独占临时树，仅成功后清理本次创建且归属校验通过的叶目录。
// --dir 指向的外部目录始终保留；非空目录只有在带匹配归属标记、同一宿主组合且已有真实
// node_modules 时，才允许用 --no-install 复用。缺少标记或组合不符时拒绝接管。
// --artifact 把同一个 tgz 解包到该腿并注入 DSH_RELEASE_ARTIFACT* / DSH_RELEASE_PLUGIN_ROOT，
// 供制品入口与真实会话用例逐腿加载；三腿必须传同一文件，绝不按腿重新打包。
import { createHash } from 'node:crypto'
import { cp, lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { HOSTS, matrixDevDependencies } from './host-presets.mjs'
import { finishMatrixDirectory, prepareMatrixDirectory, resetMatrixPayload } from './host-matrix-workspace.mjs'
import { extractNpmTarball } from './npm-tarball.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

// 宿主腿清单与依赖面规则住在 `scripts/host-presets.mjs`（无副作用模块，用例与 CI 都从那里读）。
// 这里只负责：判定参数、复制源码树、装依赖、在该树里跑全量用例。
// 只复制跑测试需要的东西。`node_modules` / `.git` 不复制（安装树自己装）。
// `test-support` 是测试夹具（不是测试用例本身）：放在 `test/` 之外，`node --test` 才不会把
// 它们当成测试文件执行——它们没有断言，跑起来只会白占时间并虚高计数。
const COPY = [
  'lib', 'test', 'test-support', 'scripts', 'docs', 'locale', '.github',
  'cordis.patch.yml', 'README.md', 'README.en.md', 'README.ru.md', 'LICENSE',
]

function parseArgs(argv) {
  const args = { keep: false, install: true }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '--keep') args.keep = true
    else if (token === '--cli-only') args.cliOnly = true
    else if (token === '--no-install') args.install = false
    else if (token === '--host') args.host = argv[++index]
    else if (token === '--dir') args.dir = argv[++index]
    else if (token === '--cordis') args.cordis = argv[++index]
    else if (token === '--loader') args.loader = argv[++index]
    else if (token === '--include') args.include = argv[++index]
    else if (token === '--timeout') args.timeout = argv[++index]
    else if (token === '--artifact') {
      const value = argv[++index]
      if (!value) throw new Error('--artifact 需要一个 tgz 文件路径')
      args.artifact = value
    }
    else throw new Error(`未知参数：${token}`)
  }
  return args
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', shell: process.platform === 'win32', ...options })
  if (result.error) throw result.error
  return result.status ?? 1
}

const args = parseArgs(process.argv.slice(2))
async function main() {
  const host = args.host
  if (!host) throw new Error('必须给 --host <版本>（例如 0.3.0-rc.5、0.4.0-rc.1 或 0.4.0-rc.2）')
  const preset = HOSTS[host]
  if (!preset) throw new Error(`未知宿主版本 ${host}；已知：${Object.keys(HOSTS).join(' / ')}`)
  const cordis = args.cordis ?? preset.cordis
  const loader = args.loader ?? preset.loader
  const include = args.include ?? preset.include
  let releaseArtifact
  if (args.artifact) {
    const requested = await realpath(args.artifact)
    const info = await lstat(requested)
    if (!info.isFile() || info.isSymbolicLink()) {
      throw new Error(`--artifact 必须是单个普通文件：${args.artifact}`)
    }
    const bytes = await readFile(requested)
    releaseArtifact = {
      path: requested,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }
  }
  let status = 1
  let session
  let failure
  try {
    session = await prepareMatrixDirectory({
      requestedDir: args.dir,
      install: args.install,
      identity: { host, cordis, loader, include },
    })
    console.log(JSON.stringify({
      dir: session.path,
      realDir: session.realPath,
      host,
      cordis,
      loader,
      include,
      install: args.install,
      external: session.external,
      reused: session.reused,
      owned: true,
      artifact: releaseArtifact,
    }))

    // 先清掉本工具管理的负载，确保复用 --no-install 目录时旧源码文件不会留下。
    // 归属标记、锁和 node_modules 不在这个列表里。
    await resetMatrixPayload(session, [...COPY, 'package.json', 'pnpm-workspace.yaml', '.release-artifact'])
    for (const name of COPY) {
      await cp(join(ROOT, name), join(session.path, name), { recursive: true, force: true })
    }
    // package.json：把开发基线的版本换成这一腿的目标版本（其余字段原样），并把 `files` 之外的东西
    // 也带上——测试要读它来断言窗口与脚本。所有 dsh-* 如何钉到本腿的规则只有一份，
    // 在 `scripts/host-presets.mjs` 的 `matrixDevDependencies` 里。
    const manifest = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'))
    manifest.devDependencies = matrixDevDependencies(manifest.devDependencies, host)
    manifest.devDependencies['@deepseek-ai/cordis'] = cordis
    manifest.devDependencies['@deepseek-ai/cordis-plugin-loader'] = loader
    manifest.devDependencies['@deepseek-ai/cordis-plugin-include'] = include
    manifest.devDependencies = Object.fromEntries(Object.entries(manifest.devDependencies).sort(([left], [right]) => left.localeCompare(right)))
    await writeFile(join(session.path, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    // pnpm 的供应链策略与仓库一致（不复制 lock：这一腿自己解一份）。
    // 缺失或不可读时必须显式失败，不能再被 catch 吞成另一套安装策略。
    await cp(join(ROOT, 'pnpm-workspace.yaml'), join(session.path, 'pnpm-workspace.yaml'))

    if (args.install) {
      const installStatus = run('pnpm', ['install', '--no-frozen-lockfile'], { cwd: session.path })
      status = installStatus
      if (installStatus !== 0) {
        console.error(`✖ pnpm install 失败（退出码 ${installStatus}）`)
      }
    }

    if (status !== 0 && args.install) {
      // 安装失败不再继续测试，但继续走统一收尾路径：保留现场并释放本次锁。
    } else {
      const artifactEnv = {}
      if (releaseArtifact) {
        const artifactRoot = await extractNpmTarball(
          releaseArtifact.path,
          join(session.path, '.release-artifact', 'package'),
        )
        const afterExtract = createHash('sha256').update(await readFile(releaseArtifact.path)).digest('hex')
        if (afterExtract !== releaseArtifact.sha256) {
          throw new Error(`发行制品在解包期间发生变化：${releaseArtifact.path}`)
        }
        const [packedManifest, repositoryManifest] = await Promise.all([
          readFile(join(artifactRoot, 'package.json'), 'utf8').then(JSON.parse),
          readFile(join(ROOT, 'package.json'), 'utf8').then(JSON.parse),
        ])
        if (
          packedManifest.name !== repositoryManifest.name
          || packedManifest.version !== repositoryManifest.version
        ) {
          throw new Error(
            `发行制品与当前候选不一致：${packedManifest.name}@${packedManifest.version}`
            + ` != ${repositoryManifest.name}@${repositoryManifest.version}`,
          )
        }
        artifactEnv.DSH_RELEASE_ARTIFACT = releaseArtifact.path
        artifactEnv.DSH_RELEASE_ARTIFACT_SHA256 = releaseArtifact.sha256
        artifactEnv.DSH_RELEASE_PLUGIN_ROOT = artifactRoot
      }
      const env = {
        ...process.env,
        ...artifactEnv,
        // 这一腿断言的宿主代次：测试用它在**加载期**断言"跑到的确实是目标那一代"，
        // 而不是靠 skip 把另一代的用例跳过去（见 test/tool-search-real-host.test.mjs）。
        DSH_EXPECT_STEP_TOOLSET: preset.stepToolset,
        // package.json 的开发基线在这一腿里就是 host：让契约用例断言"它等于本腿目标"，
        // 而不是硬编码 0.2.1-rc.5（那样这一腿必红，只能靠跳过它变绿）。
        DSH_HOST_MATRIX_BASELINE: host,
        // cordis / loader 的开发基线同样按本腿实际装的那一代报给用例：漏了这两个，
        // 契约用例会拿默认的 ~4.0.5 / ~1.0.6 去比 ~4.1.0 / ~1.1.0，两条断言必红（真踩过）。
        DSH_HOST_MATRIX_CORDIS: cordis,
        DSH_HOST_MATRIX_LOADER: loader,
        DSH_HOST_MATRIX_INCLUDE: include,
        // 安装树里的宿主包是完整元包，lockfile 与"只声明自己用到的那些"不是一回事；
        // 这一条在矩阵腿里按已知容忍处理，但**原因写在报告里**（见 docs/design.md）。
        DSH_HOST_MATRIX: '1',
      }
      const timeout = args.timeout ? ['--test-timeout=' + args.timeout] : ['--test-timeout=60000']
      const tests = args.cliOnly ? ['test/compactor-host.test.mjs', 'test/compactor-routing.test.mjs'] : []
      status = run(process.execPath, ['--test', ...timeout, ...tests], { cwd: session.path, env })
    }
  } catch (error) {
    failure = error
  } finally {
    if (session) {
      try {
        const outcome = await finishMatrixDirectory(session, { success: status === 0 && !failure, keep: args.keep })
        console.log(JSON.stringify(outcome))
      } catch (error) {
        failure ??= error
        status = 1
      }
    }
  }
  if (failure) {
    console.error(failure?.stack || String(failure))
    return 1
  }
  return status
}

process.exitCode = await main()

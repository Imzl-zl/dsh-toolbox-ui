// 宿主矩阵的腿清单——**唯一**的一份。
// Note: 每个支持的宿主 minor 代次只留一条代表腿（下界 + 当前基线），不堆叠同代旧 RC
// —— .agents/notes/implemented/2026-12-07-upstream-drift-and-host-window-policy.md
//
// 为什么单独成模块：这份表原本写在 `scripts/host-matrix.mjs` 的模块顶层，而那个文件被 import
// 就会真的跑一遍安装（顶层有副作用），所以用例读不到它；`.github/workflows/ci.yml` 于是手抄了
// 一份宿主列表和每腿的 cordis/loader/include，两处漏一处的结果是**少跑一腿而 CI 依旧全绿**。
// 搬到无副作用的模块后：
//   · `scripts/host-matrix.mjs` 从这里取每腿的依赖面（`matrixDevDependencies`）；
//   · `test/package-contract.test.mjs` 断言 ci.yml 的 matrix 与本表的键一一对应。
// 新增宿主版本时改**两处**：这里加一条，ci.yml 的 matrix 加一行（用例会拦住只改一处）。
//
// 字段含义：
//   generation —— 该腿属于哪一代宿主**包面**（`GENERATION_SURFACE` 的键）。同一代的几个 RC
//     共用一套"哪些包存在"，所以差异只写一次。
//   cordis / loader / include —— 该腿按目标宿主自己声明的 `dependencies` 换掉这三代
//     （宿主破坏性大多不在 dsh-* 的 API 面上，而在 cordis / loader 的重构里，见
//     docs/design.md §版本范围）；
//   stepToolset —— 该代宿主是否已有 step-owned toolSet（`1`）。矩阵腿用它给
//     `DSH_EXPECT_STEP_TOOLSET`，用例在**加载期**断言跑到的确实是目标那一代，
//     不靠 skip 把另一代跳过去。

/** dsh-* 开发依赖的命名空间。矩阵腿对**所有**这类包负责，不挑着管。 */
export const DSH_PACKAGE_PREFIX = '@deepseek-ai/dsh-'

/**
 * 每一代**专有**的 dsh-* 包：这一代发布了、另一代没有的那些。
 *
 * 为什么必须显式列出（两条都是真踩过的红灯）：
 *   · 0.2.2 侧的 `dsh-tool-executor-{native,ptc}` 是这一代的 step-owned toolSet 执行器，
 *     `tool-search-awareness` / `tool-search-capability-cues` 直接 import 它们搭"真 executor"
 *     夹具，所以要装；0.3 把它们换成了 `dsh-tool-registry-{native,ptc}`，`dsh-tool-executor-*`
 *     在 0.3 线上**根本没有发布版本**，混装就是 ERR_PNPM_NO_MATCHING_VERSION。
 *   · 0.3 侧的 `dsh-tool-registry-*` / `dsh-session-store` / `dsh-session-data-persisted`
 *     在 0.2.2 线上不存在。早先矩阵只重钉了 12 个宿主包，剩下 19 个 0.3 包的版本原样
 *     留在 0.2.2 的树里——那棵树既不是 0.2.2 也不是 0.3，测出来的绿灯不能代表任何一代。
 *
 * 两侧对称声明（而不是各写一份 only/absent）：这样同一条规则既能"删掉别的代的包"，也能
 * "把本代的包补回来"——从一个已经被收敛过的基线（矩阵树里的 package.json 就是）出发仍然幂等。
 */
const GENERATION_ONLY = Object.freeze({
  '0.2.2': Object.freeze([
    '@deepseek-ai/dsh-tool-executor-native',
    '@deepseek-ai/dsh-tool-executor-ptc',
  ]),
  '0.3': Object.freeze([
    '@deepseek-ai/dsh-session-data-persisted',
    '@deepseek-ai/dsh-session-store',
    '@deepseek-ai/dsh-tool-registry-native',
    '@deepseek-ai/dsh-tool-registry-ptc',
  ]),
})

/** 只在部分代次存在的执行器包全集：矩阵腿没声明装它，就必须从依赖面里删掉（不能混装）。 */
export const EXECUTOR_PACKAGES = GENERATION_ONLY['0.2.2']

/** 0.3 开发基线（与 package.json 的 devDependencies 与 CI 主腿一致）。 */
export const DEVELOPMENT_BASELINE = '0.3.0-rc.4'

export const HOSTS = {
  // 支持窗口的下限：0.2.2 的第一个 RC。与 rc.5 是同一套 cordis `~4.1.0` / loader `~1.1.0`，
  // 因此共用同一份适配实现与同一套包面。
  '0.2.2-rc.4': {
    generation: '0.2.2', cordis: '~4.1.0', loader: '~1.1.0', include: '~1.1.0', stepToolset: '1',
  },
  '0.2.2-rc.5': {
    generation: '0.2.2', cordis: '~4.1.0', loader: '~1.1.0', include: '~1.1.0', stepToolset: '1',
  },
  // 0.3 是主验证目标：注册集合 + ToolStep 那一代。宿主自身声明 cordis ~4.2.1 / loader·include ~1.2.1。
  '0.3.0-rc.4': {
    generation: '0.3', cordis: '4.2.1', loader: '1.2.1', include: '1.2.1', stepToolset: '1',
  },
}

/**
 * 一条矩阵腿的 devDependencies。
 *
 * 规则只有两条，且**对所有 `@deepseek-ai/dsh-*` 生效**（不挑着管——挑着管就会漏，漏了就是
 * 上一节说的混装）：
 *   1. 别的代专有的包从依赖面里删掉；
 *   2. 其余全部钉到该腿的 `host`，再补上本代专有的包。
 *
 * 纯函数、幂等（对已经收敛过的基线再调用一次结果不变）。`scripts/host-matrix.mjs` 与
 * `test/package-contract.test.mjs` 用的是同一份实现——依赖面的规则只住在这里。
 * @param {Record<string, string>} devDependencies - 开发基线的 devDependencies。
 * @param {string} host - 腿的宿主版本（必须是 {@link HOSTS} 的键）。
 * @returns {Record<string, string>} 按字母序排列的该腿 devDependencies。
 */
export function matrixDevDependencies(devDependencies, host) {
  const preset = HOSTS[host]
  if (!preset) throw new Error(`未知宿主版本 ${host}；已知：${Object.keys(HOSTS).join(' / ')}`)
  const mine = GENERATION_ONLY[preset.generation]
  if (mine === undefined) throw new Error(`宿主 ${host} 声明的代次 ${preset.generation} 没有包面定义`)
  const foreign = new Set(Object.entries(GENERATION_ONLY)
    .filter(([generation]) => generation !== preset.generation)
    .flatMap(([, names]) => names))
  const next = {}
  for (const [name, version] of Object.entries(devDependencies)) {
    if (!name.startsWith(DSH_PACKAGE_PREFIX)) {
      next[name] = version
      continue
    }
    if (foreign.has(name)) continue
    next[name] = host
  }
  for (const name of mine) next[name] = host
  return Object.fromEntries(Object.entries(next).sort(([left], [right]) => left.localeCompare(right)))
}

/**
 * 一条腿的依赖面里必须满足的不变量（用例与脚本共用同一个判据，避免各写一遍）。
 * @param {Record<string, string>} devDependencies - {@link matrixDevDependencies} 的结果
 * @param {string} host
 * @returns {string[]} 违规项（空数组 = 合规）
 */
export function matrixDependencyViolations(devDependencies, host) {
  const preset = HOSTS[host]
  if (preset === undefined) return [`未知宿主版本 ${host}`]
  const mine = GENERATION_ONLY[preset.generation] ?? []
  const foreign = new Map(Object.entries(GENERATION_ONLY)
    .filter(([generation]) => generation !== preset.generation)
    .flatMap(([generation, names]) => names.map((name) => [name, generation])))
  const violations = []
  for (const [name, version] of Object.entries(devDependencies)) {
    if (!name.startsWith(DSH_PACKAGE_PREFIX)) continue
    const owner = foreign.get(name)
    if (owner !== undefined) {
      violations.push(`${name} 是 ${owner} 代专有的包，${host} 这一代没有发布，不能留在依赖面里`)
      continue
    }
    if (version !== host) violations.push(`${name} 钉在 ${version}，本腿宿主是 ${host}`)
  }
  for (const name of mine) {
    if (!Object.hasOwn(devDependencies, name)) violations.push(`${name} 是 ${preset.generation} 代专有的包，本腿必须装`)
  }
  return violations
}

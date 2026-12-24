// 宿主矩阵的腿清单——**唯一**的一份。
// Note: 当前窗口保留下界、0.3 线最后验证点与 0.4-alpha 当前基线三条腿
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
//   cordis / loader / include —— 该腿按目标宿主自己声明的 `dependencies` 换掉这三个包
//     （宿主破坏性大多不在 dsh-* 的 API 面上，而在 cordis / loader 的重构里，见
//     docs/design.md §版本范围）；
//   stepToolset —— 该宿主是否已有 step-owned toolSet（`1`）。矩阵腿用它给
//     `DSH_EXPECT_STEP_TOOLSET`，用例在**加载期**断言跑到的确实是目标那一代，
//     不靠 skip 把另一代跳过去。

/** dsh-* 开发依赖的命名空间。矩阵腿对**所有**这类包负责，不挑着管。 */
export const DSH_PACKAGE_PREFIX = '@deepseek-ai/dsh-'

/** 当前开发基线（与 package.json 的 devDependencies 与 CI 主腿一致）。 */
export const DEVELOPMENT_BASELINE = '0.4.0-alpha.1'

export const HOSTS = {
  // 支持窗口下限：root allow 过滤开始出现的版本，宿主声明 cordis 4.2.1 / loader·include 1.2.1。
  '0.3.0-rc.3': {
    cordis: '4.2.1', loader: '1.2.1', include: '1.2.1', stepToolset: '1',
  },
  // 0.3 线最后一个验证点：注册集合 + ToolStep，仍有 ralph/workflow 与 structured_output。
  '0.3.0-rc.5': {
    cordis: '4.2.1', loader: '1.2.1', include: '1.2.1', stepToolset: '1',
  },
  // 当前开发基线：Cordis / Loader / Include 一起进入 alpha.3 预发布线。
  '0.4.0-alpha.1': {
    cordis: '4.2.2-alpha.3', loader: '1.2.2-alpha.3', include: '1.2.2-alpha.3', stepToolset: '1',
  },
}

/**
 * 一条矩阵腿的 devDependencies。
 *
 * 当前受支持宿主共用同一套 `dsh-*` 包面，所以规则只有一条：**所有** `@deepseek-ai/dsh-*`
 * 都钉到该腿的 `host`。包缺失由安装阶段显式失败，不再维护一份容易漂移的代次包清单。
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
  const next = {}
  for (const [name, version] of Object.entries(devDependencies)) {
    next[name] = name.startsWith(DSH_PACKAGE_PREFIX) ? host : version
  }
  return Object.fromEntries(Object.entries(next).sort(([left], [right]) => left.localeCompare(right)))
}

/**
 * 一条腿的依赖面里必须满足的不变量（用例与脚本共用同一个判据，避免各写一遍）。
 * @param {Record<string, string>} devDependencies - {@link matrixDevDependencies} 的结果
 * @param {string} host
 * @returns {string[]} 违规项（空数组 = 合规）
 */
export function matrixDependencyViolations(devDependencies, host) {
  if (HOSTS[host] === undefined) return [`未知宿主版本 ${host}`]
  const violations = []
  for (const [name, version] of Object.entries(devDependencies)) {
    if (!name.startsWith(DSH_PACKAGE_PREFIX)) continue
    if (version !== host) violations.push(`${name} 钉在 ${version}，本腿宿主是 ${host}`)
  }
  return violations
}

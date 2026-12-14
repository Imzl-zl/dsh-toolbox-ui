# 验收报告：同一个 2.x 候选同时兼容 DSH 0.3.0-rc.1 与 0.2.2-rc.5

> 本文件只写**做过什么、验了什么、没验什么**，不写计划。计划与问题台账在 [PLAN](<PLAN.md#3-剩余问题台账>)，
> 逐项证据在 [STATUS](<STATUS.md>)。


生成时间：2026-12-14 晨（第 20/21 轮）。此文件与 [STATUS](<STATUS.md>)、[PLAN](<PLAN.md>)、[HANDOFF](<HANDOFF.md>) 一起构成可审核的交付说明；代码本身保持未提交。

## 1. 被验收的东西（一个制品、一个版本）

| 项 | 值 |
| --- | --- |
| 包 | `dsh-toolbox-ui` |
| 版本 | `2.0.0-rc.1` |
| 制品 | `D:\sudy\dsh-verify\artifacts\dsh-toolbox-ui-2.0.0-rc.1.tgz`（仓库外） |
| 大小 | 839966 字节 |
| 完整性 | `sha512-4eNjhrOczamClveeP1KgePpl1YzKohKTqE0/mMb1QNM9xuGxxXuB3o8tg44jdol2NNePi1u44wV6UC/tX/xv2w==` |
| 运行时 | Node v26.14.0 |
| 声明窗口 | `@deepseek-ai/dsh-*` peers `>=0.2.1-rc.5 <0.4.0`；`cordis` `>=4.0.5 <4.3.0`；`cordis-plugin-loader` `>=1.0.6 <1.3.0`；`engines.dsh` 同窗口 |

**三条腿装的是同一个文件**：三个隔离树的 `pnpm-lock.yaml` 里 `dsh-toolbox-ui@file:` 的 integrity 与上表逐字节相同。

## 2. 精确组合（每条腿实际装了什么）

| 腿 | DSH | cordis | loader | include | 工具根 | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| L1 上界 | `0.3.0-rc.1` | `4.2.0` | `1.2.0` | `1.2.0` | `dsh-tool-registry-native` | 另装 CLI `@deepseek-ai/dsh@0.3.0-rc.1`（真实用户安装路径） |
| L2 主目标 | `0.2.2-rc.5` | `4.1.0` | `1.1.0` | `1.1.0` | `dsh-tool-executor-native` / `-ptc` | 含 `dsh-app-boot`/`dsh-api-gateway` 等完整栈 |
| L3 下限 | `0.2.1-rc.5` | `4.0.5` | `1.0.6` | `1.0.10` | `dsh-tool-executor-native`（该代无 registry 包） | `dsh-home-paths` 用 `0.2.2-rc.5`（宿主自身 peer 冲突，与插件无关） |

三棵树都在仓库外（`D:\sudy\dsh-verify\`）——放仓库内会因 Node 向上解析走到仓库自己的 `node_modules` 而假绿。

## 3. 已实现（产品侧）

1. **一个入口、按宿主代次分流**：`lib/host-generation.js` 用公开能力判定代次（`getAll` → 0.3；`definitions+resolve+schemas` → 0.2.2；`presentAs|modeFor|sdkSchemas` → 0.2.1），同时出现两套能力时**拒绝猜**并抛错。
2. **两代差异被关在两个有界实现里**：0.3 走 `Host/instance.handle`，0.2 走 `fiber` 句柄（`mcp-connection-host.js` / `mcp-connection-fiber.js`）；MCP 客户端模块、PTC 渲染器、目录读面、声明遮罩机制全部按代次**懒加载**，共用入口没有静态导入任何只在一代存在的名字。
3. **共享面不复制**：UI/RPC 契约（57 方法）、索引与发现状态、加载策略、项目共享与隔离开关、技能授权/许可全部一份；`lib/tool-catalog.js` 是唯一的工具读面适配层。
4. **关闭确认三态**：confirmed / 明确未确认（阻断替换）/ unknown（记录来源，视为已拆解不阻断）。
5. **面板读数的时序**：两个异步入口在读数前 `await` 目录就绪；会话工具按 `agent.ctx` 的 scope key 读（不是 agent 对象）。

## 4. 已验（按腿列证据）

### 4.1 三条腿共同验过的

| 项目 | 证据 |
| --- | --- |
| 同包加载（无 `SyntaxError`、无缺导出） | `load-gate.mjs`（L2）、`probe-021.mjs`（L3）、`probe-03.mjs`（L1） |
| 目录读面（按代次取到同一份定义） | `probe-02-catalog.mjs` / `probe-021.mjs` / `probe-03.mjs` |
| 声明遮罩（隐藏后下一步声明出现，dispose 复原） | L2 `probe-02-hiding.mjs`（decorator：`before=alpha,beta → after=alpha → dispose`）；L3 `probe-021.mjs`（waterfall 同形）；L1 `probe-03.mjs`（registry 声明） |
| 搜索 → 下一步声明 → **真实 MCP 调用** | L2 `probe-02-loop.mjs`（`srv:nonce-42`） |
| 隐藏但可调用（隐藏 ≠ 不可用） | L2 loop 探针的 hidden 分支（`srv:nonce-hidden`） |
| 连接后端与共享池 | L2 `probe-02-pool-runtime.mjs`；L3 `probe-021-pool.mjs`（含 unknown 关闭后重连） |
| SDK 渲染边界（宿主渲染器、TS+Py 一致、裁剪前提） | L2 `probe-02-sdk.mjs`；L3 `probe-021.mjs` 的 sdk 段 |

### 4.2 只在某一条腿上验过的

| 项目 | 腿 | 说明 |
| --- | --- | --- |
| 完整网关挂载（`toolboxMcp`/`tool_search`/`toolSearchSettings`/`projectConnections` + 诚实报错） | L2 | 0.2 的 RPC 面全量；L1 走 registry 路径只验目录与端口 |
| 真实 profile + 浏览器（面板挂载、更新说明、添加/删除 stdio MCP、工具页、空态） | L2 + L1 | 两套隔离 profile 各起一个真实 `dsh web`（`:62601` / `:62602`），同套操作在两腿上完成；服务已停、端口已关、patch 无残留 |

### 4.3 回归门禁（源码树，L1 宿主）

`node --test --test-timeout=60000` = **1425 tests / 1374 pass / 0 fail / 51 skipped**。
51 条 skip 全部带理由：5 条面板 0.2 契约按腿归属、1 条 0.2.1 的 `both` 模式、其余为 0.2 时代的 `requires a step-owned host admission` 等能力守卫。

生成物一致：`contract:check` 57 方法、`client:check` 12 分片 / 10796 行。

## 5. 未验（明确缺口，不当作已通过）

| 缺口 | 为什么没做 | 要补需要什么 |
| --- | --- | --- |
| **PTC 真程序执行**（L1/L2/L3 都没跑真实 `run_code` 程序） | 机制已验（SDK 文本边界、隐藏后仍注册可调用），但跑真程序要给 0.2 侧补齐 `NodePtcRuntime` 的 `fs/subprocess/sandbox/sandboxPolicy`（dsh-base 级一整套服务） | 授权"长安装 + 新依赖" |
| **R6 会话级**（加载策略 → 模型真实搜索/调用、技能授权/许可拒绝、上下文统计有数据） | 隔离 profile 没有 API key，起不了真实会话 | 临时 API key（涉及计费/凭据） |
| **R6 项目级**（两套同名项目的共享连接在真实 profile 里） | 同上，需要真实会话 | 同上 |
| **CI 0.3 腿整腿执行** | `scripts/host-matrix.mjs` 会建隔离树并整腿跑全量（多宿主扫库，长操作） | 授权长操作（本地无费用） |

## 6. 明确不做

1. **不出 1.x 线**：用户已否决"按宿主分两条插件线"，本任务只出一个制品。
2. **不为 `>=0.4.0` 背书**：窗口写的是 `<0.4.0`，未来 RC 不在承诺内。
3. **不发布、不推送、不提交**：工作树保持未提交、可审核（当前 66 项改动）。
4. **不改视觉**：没有重做 UI；客户端只加了逐工具策略字段的展示。
5. **不做全量 TS 迁移**、不引入 0.3-only 的静态依赖。

## 7. 回退

1. **代码**：仓库工作树未提交 → `git checkout -- .` 回到 `6efefa25`；再删新增的**未跟踪代码/测试**文件（9 个）：
   `lib/host-generation.js`、`lib/host-step.js`、`lib/host-mcp-servers.js`、`lib/mcp-connection-fiber.js`、`lib/mcp-connection-host.js`、`lib/tool-catalog.js`、
   `test-support/tool-read.mjs`、`test-support/host-leg.mjs`、
   `test/host-generation.test.mjs`、`test/host-mcp-servers.test.mjs`、`test/mcp-connection-host.test.mjs`、`test/tool-catalog-host.test.mjs`、`test/tool-search-03-host.test.mjs`。
   `.tasks/` 与 `.agents/` 是台账，回退时可保留供审核。
2. **制品**：把旧 tgz 装回即可（`pnpm add <旧 tgz>`）；三棵隔离树（`D:\sudy\dsh-verify\h02`、`h021`、`h03`）与两套 profile（`home02`、`home03`）都在仓库外，可整目录删除。
3. **真实 profile**：若装过本插件，`dsh plugin --profile <p> remove dsh-toolbox-ui` 后检查 `cordis.patch.yml` 无残留（R6 两腿已按此清理过）。
4. **副作用**：本任务全程没有改过任何真实 Desktop / 活动 profile / 会话库；探针进程与端口均已回收。

## 8. 变更清单（供审核；工作树未提交）

**新增 · 接缝（6 个 lib 文件）**：`host-generation.js`（代次判定）、`host-step.js`（步骤声明读法）、`tool-catalog.js`（按代次的唯一工具读面）、`mcp-connection-host.js`（0.3 Host 挂载/退休）、`mcp-connection-fiber.js`（0.2 fiber 挂载/退休）、`host-mcp-servers.js`。

**修改 · 产品（13 个）**：`lib/index.js`、`lib/workspace-runtime.js`、`lib/tool-search-{adapter,presentation,runtime,sdk,host}.js`、`lib/mcp-registry.js`、`lib/mcp-rows.js`、`lib/host-state.js`、`lib/context-report.js`、`lib/whats-new.js`、`lib/client.js` + `lib/client/{15,20,50}*.js`（逐工具策略展示，无视觉重做）。

**修改 · 元数据/文档（6 个）**：`package.json`（`2.0.0-rc.1`、peers/engines 双代窗口）、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`README.md`、`README.en.md`、`docs/installation.md`。

**修改 · 工程（3 个）**：`.github/workflows/ci.yml`（矩阵加 0.3 腿）、`scripts/host-presets.mjs`（`0.3.0-rc.1` 预设）、`lib/whats-new.js` 的版本条目。

**新增 · 测试（7 个）**：`test-support/tool-read.mjs`（按宿主读面取工具）、`test-support/host-leg.mjs`（按腿归属）、`test/{host-generation,host-mcp-servers,mcp-connection-host,tool-catalog-host,tool-search-03-host}.test.mjs`。

**修改 · 测试（26 个）**：真宿主四件套、scope 两族、`tool-*-scope`/`tool-loading-*`、`host-import`、`workspace-runtime`、`tool-search-*`、`package-*`、`context-report*`、`client-i18n` 等（详见 `git status`）。

**删除（1 个）**：`test/tool-search-rc22-host.test.mjs`（其依赖的 `probeHost` / `detectToolsGeneration` 已不存在，替换为 host-generation 单测 + 03-host/real-host 两腿用例）。


---

生成时间：2026-12-14 晨（第 20/21 轮）。此文件与 [STATUS](<STATUS.md>)、[PLAN](<PLAN.md>)、[HANDOFF](<HANDOFF.md>) 一起构成可审核的交付说明；代码本身保持未提交。

## 9. 2026-12-14 更新（本节覆盖 §4.2 与 §5 的对应行）

### 9.1 新增已验证（真实头像会话，用户本机 magpie 网关）

| 场景 | 0.2.2-rc.5 | 0.3.0-rc.1 |
| --- | --- | --- |
| 标准模式：tool_search → 真实 MCP 调用 | r6:r7-on-02（14s / 3 步） | r6:r7-on-03（21s / 3 步） |
| **PTC 模式：run_code 程序内 search + 调用** | **r6:r7-ptc-02**（24s / 3 步） | **r6:r7-ptc-03**（36s / 4 步） |

因此原 §5 的「PTC 真程序执行」与「R6 会话级」两项**不再是缺口**。复现命令见 NEW-SESSION-PROMPT.md。

### 9.2 剩余缺口（更新后）

| 缺口 | 状态 |
| --- | --- |
| 0.3 客户端 React #185（打字时 1–2 条 subscriber failed） | **未修**：插件 profile 复现、无插件对照不出现；不可稳定复现，需按运行时栈定位（见 NEW-SESSION-PROMPT 第 1 项） |
| CI 0.3 腿整腿（host-matrix） | 未执行 |
| R6 项目级（两套同名项目的共享连接，profile 级） | 未执行（服务级已有） |

### 9.3 隔离环境清单（可整目录删除）

- home-npx02（0.2.2 profile，含 r7-probe）、home-npx03（0.3 profile，含 r7-probe）、home-npx03-ctrl（0.3 干净对照），均在 `D:\sudy\dsh-verify\`。
- CLI：0.2.2 在 `D:\sudy\dsh-verify\npm-cache\_npx\63d4cff42d507497\node_modules\@deepseek-ai\dsh\lib\bin.js`；0.3 在 `D:\sudy\dsh-verify\h03\node_modules\@deepseek-ai\dsh\lib\bin.js`。
- 两个 web 实例与 3426/3427 端口均已关闭，无残留 node 进程；真实 Desktop（:3080）未被操作。

---

## 10. 2026-12-14 上午（第 27 轮）：3 件事的收口

### 10.1 新制品（同一版本号，内容已变）

| 项 | 值 |
| --- | --- |
| 制品 | `D:\sudy\dsh-verify\artifacts\dsh-toolbox-ui-2.0.0-rc.1.tgz`（仓库外） |
| 大小 | **840913** 字节（旧：839966，留档为 `dsh-toolbox-ui-2.0.0-rc.1.prev-185fix.tgz`） |
| 完整性 | `sha512-pFQNH3t57KKWVKYTgJjiqCAdSOn0DMr494vVHajT9p4OrGODKMjebtQP1vDR0IL/56g+ybHT6eHUh02APJZ2Dg==` |

三棵隔离树（h02 / h021 / h03）都 `pnpm add <这个 tgz> --ignore-workspace --offline` 重装后，三份 `pnpm-lock.yaml` 里
`dsh-toolbox-ui@file:` 的 `resolution.integrity` 与上表逐字节相同；**9 个探针全绿**
（h03 `load-gate`+`probe-03`；h02 `load-gate-all`+catalog/hiding/loop/pool/pool-runtime/sdk/gateway；
h021 `load-gate`+`probe-021`+`-sdk`+`-pool`）。

### 10.2 CI 的 0.3 腿：第一次跑就是红的，根因在**矩阵脚本**，已修

- **原症状**：`node scripts/host-matrix.mjs --host 0.3.0-rc.1` 在 pnpm install 阶段
  `ERR_PNPM_NO_MATCHING_VERSION: No matching version found for @deepseek-ai/dsh-tool-executor-ptc@0.3.0-rc.1`。
  这条腿此前**只配置、从未执行**，所以一直没露头。
- **根因**：脚本按 `preset.stepToolset === '1'` 推导"要装 `dsh-tool-executor-{native,ptc}`"。0.2.2 与 0.3
  都有 step-owned toolSet，但 0.3 把执行器换成了 `dsh-tool-registry-{native,ptc}`，
  `dsh-tool-executor-*` 在 0.3 线上根本没有发布版本。
- **修法（结构性，不是特例补丁）**：把"每条腿装什么"收进 `scripts/host-presets.mjs` 的
  `executors` 字段与 `matrixDevDependencies(devDependencies, host)` **纯函数**（宿主包钉版本、执行器按腿装/删、
  未声明的执行器一律删除），`host-matrix.mjs` 只调用它；新增回归用例
  *each host leg pins its own executor surface instead of deriving it from the generation flag*，
  钉住"0.2.2 = 两个执行器、0.3 = 空"，以及"0.3 腿必须把它们从依赖面里删掉"。
- **结果**：`pnpm install` 10.9s + 整腿套件 **1426 tests / 1375 pass / 0 fail / 51 skipped**（首轮 26.5s；
  换新制品后重跑同数、19.9s）。

### 10.3 R6 项目级（profile 级证据，0.3 profile + 新制品）

环境：8 个**同名项目**（目录 basename 都是 `proj`，路径不同），每个项目的 `.dsh/mcp.json` 里
都有一台**同名** stdio MCP `appProbe`，各带不同哨兵（alpha-71 / beta-93 / gamma-55 / delta-11 / epsilon-22 …）。
项目由 profile 的 `storages/workspace.json` 注册（9 个工作区），全部在仓库外 `D:\sudy\dsh-verify\r6-projects\`。

| 断言 | 证据 |
| --- | --- |
| 同名项目彼此独立、同名服务器不串味 | alpha 会话回执 `alpha-71:share-A1`、`alpha-71:share-A2`；beta 会话回执 `beta-93:iso-beta`；gamma `gamma-55`、delta `delta-11`、epsilon `epsilon-22`（各自 session projcache 里可查） |
| **同一个项目两个会话共用一条连接** | 面板 → 项目作用域 `…\alpha\proj`：`appProbe` 行显示 **「已连接 · 2 个会话在用 · 4 工具」**，详情 **「2 个会话共用」**、配置来源「项目配置 `.dsh/mcp.json`（可编辑，本项目会话共享一份连接）」；连接诊断三条同名连接分别是 `refs 2 / 会话 2`、`refs 1 / 会话 1`、`refs 1 / 会话 1` |
| 同名条目被**如实点名**而不是误归属 | 每条诊断下面一行「同名条目多条：`…\alpha\proj`、`…\beta\proj`」（列出其它同名 owner） |
| 作用域选择器按**路径**区分同名项目 | 7 个 `proj 1` tab 全部存在，`description` 是各自绝对路径 |
| PTC 会话内的项目级调用 | 切 PTC 预设 → 新会话 → run_code 程序里 tool_search + 调用，回执 **`alpha-71:ptc-alpha`** |

截图（浏览器现场）：`/tmp` 之外未落盘；对话快照与 DOM 快照见本节文字与 `STATUS.md` 第 23 轮表格。

### 10.4 React #185：抓到了完整栈与**环**，判定在宿主，不在本插件；我们只删掉自己那一笔

**两次复现（旧制品一次、新制品一次）都拿到同一份栈**（`get_console_message` + 页面侧 `console.error` 包装）：

```
Error: Minified React error #185
  at getRootForUpdatedFiber            (react-dom-client)
  at enqueueConcurrentRenderForLane    (react-dom-client)
  at forceStoreRerender                (react-dom-client, useSyncExternalStore 的 handleStoreChange)
  at notifySubscribers                 (client-store: [client-store] subscriber failed)
  at Object.set                        (createSnapshotStore.set)
  at SessionInputShell.publish         (dsh-client-ui-conversation)
  at SessionInputShell.run
  at SessionInputShell.dispatchRun
```

即：**抛错点在宿主的输入框 store 上**，订阅者是 React 自己的 store 桥；栈里没有一帧来自 `dsh-toolbox-ui`。

**环在哪里**：在 `packages/client/store/lib/index.js:122`（`createSnapshotStore.set`）挂 logpoint 记录每次 set 的栈，
#185 发生前的最后 40 次 set 只有两种签名、交替出现 19 + 18 次：

```
set ← ShortcutRegistry.refreshFixedLabels ← ShortcutRegistry.refreshLabels ← …
set ← ShortcutRegistry.refreshLabels      ← … ← LocaleRuntime.publish
```

**干净 profile 同样有这个 fanout**：`home-npx03-ctrl`（无插件）一次页面启动的前 354 次 set 里，
`LocaleRuntime.register` 137 次、`LocaleRuntime.publish` 137 次、`ShortcutRegistry.refreshLabels` 246 次、
`ShortcutRegistry.refreshFixedLabels` 123 次——**启动期上百次语言注册 → 快捷键目录 store 置值** 是宿主自身的行为，
与本插件无关。装插件的 profile 只比它多一次命名空间注册（每个插件都有一次）。

**因此**：#185 是宿主客户端的嵌套更新风暴（locale fanout × 快捷键目录 store × uSES `forceStoreRerender`），
在启动/新建会话/切预设这类时序上偶发越界 50 次；打字/发送只是它被观察到的时刻。我们**不能**改宿主代码，
也不应假装"修好了"。

**本轮做了我们该做的那一点**：删掉本插件**唯一**在 React 提交阶段写宿主 store 的路径。
`ensureLocaleWired()`（`McpOverlay` / `McpFooterAction` 两个挂载 effect 里重试 `locale.register`）已删除；
迟到 provide 改走 cordis 生命周期 `wireLocaleWhenAvailable(ctx)` → `ctx.inject(['locale'], …)`；
locale 接线也移到 `apply` 的 `await` 之前（不再落在 RPC 回来之后的任意提交窗口）。
回归闸：`client-i18n` 的
*"a locale service that appears after apply() is picked up through ctx.inject, never from a component mount"*
断言"迟到 provide 由 ctx.inject 补接、幂等"，并且 `assert.doesNotMatch(clientSource, /ensureLocaleWired/)`。

**没做到的**：不能声称"#185 不再出现"。新制品下仍复现了一次（正是这次抓环的那次）；
同一操作在干净 profile 上 2 次未复现、在插件 profile 上 5 次未复现——它是时序性的，不能靠"多试几次没出现"当结论。

### 10.5 未验 / 外因（更新 §5/§9.2）

| 项 | 状态 |
| --- | --- |
| CI 0.3 腿整腿 | **已绿**（§10.2）；0.2.1 / 0.2.2 两条腿本轮未重跑 |
| R6 项目级 | **已做**（§10.3，0.3 profile） |
| R6 项目级的 0.2.2 腿 | 未做（服务级证据在 h02 `probe-02-pool-runtime`；profile 级只做了 0.3） |
| React #185 | **外因**：宿主客户端嵌套更新风暴，栈与环证据见 §10.4；本插件侧已无可写的提交阶段 store 写入 |

### 10.6 本轮变更清单（未提交）

- `scripts/host-presets.mjs`：`executors` 按腿声明 + `HOST_PACKAGES` / `matrixDevDependencies`（单一实现）。
- `scripts/host-matrix.mjs`：删掉按 `stepToolset` 推导执行器的分支，改调 `matrixDevDependencies`。
- `test/package-contract.test.mjs`：+1 用例（执行器面按腿声明 + 0.3 腿必须删干净）。
- `lib/client/20-locale.js`：删 `localeProbeCtx`/`ensureLocaleWired`，加 `wireLocaleWhenAvailable`（`ctx.inject`）。
- `lib/client/90-contribution.js`：`wireLocale` 移到 `await` 之前；删 overlay 的挂载期补接；`inject` 常量改名 `pluginInject`（避免分片依赖扫描把 `ctx.inject` 当后置符号）。
- `lib/client/70-shell.js`：删侧栏入口的挂载期补接。
- `lib/client.js`：由 `client:write` 重新生成（12 分片 / 10818 行）。
- `test/client-i18n.test.mjs`：迟到 locale 用例改为 `ctx.inject` 形态 + 挂载期入口回归闸。
- 15 个客户端测试的导出标记 `exports.inject = inject;` → `exports.inject = pluginInject;`。

---

## 11. 2026-12-14 下午（第 28 轮）：支持窗口收窄到最近三个版本 + 三条腿全绿收口

本节**覆盖** §1、§2、§4.3、§5、§9.2、§10.5 里与"0.2.1 仍受支持""制品是旧的"有关的结论。

### 11.1 支持窗口：`>=0.2.2-rc.4 <0.4.0`

| 项 | 旧 | 新 |
| --- | --- | --- |
| `@deepseek-ai/dsh-*` peers / `engines.dsh` | `>=0.2.1-rc.5 <0.4.0` | **`>=0.2.2-rc.4 <0.4.0`** |
| `@deepseek-ai/cordis` | `>=4.0.5 <4.3.0` | **`>=4.1.0 <4.3.0`** |
| `@deepseek-ai/cordis-plugin-loader` | `>=1.0.6 <1.3.0` | **`>=1.1.0 <1.3.0`** |
| 覆盖的宿主 | 0.2.1 / 0.2.2 / 0.3 | **0.2.2-rc.4 / 0.2.2-rc.5 / 0.3.0-rc.1** |

`0.2.1-rc.5` 及更早**不再支持**：npm 上的 `1.16.4` 一直在，那批用户继续用它。同一个包名、同一个版本、同一份 `.tgz`，插件初始化时按宿主公开能力自动选适配层——**不拆插件线**。

### 11.2 rc.4 与 rc.5 是同一代（本条把"共用一份 0.2.2 适配层"从推断变成证据）

两棵隔离安装树（`D:\sudy\dsh-verify\rc45\a` = rc.4、`b` = rc.5，同一个 cordis 4.1.0 / loader 1.1.0 / include 1.1.0）实测：

- `dsh-tools` / `dsh-mcp-client` / `dsh-tool-executor-native` / `dsh-tool-executor-ptc` 的运行时导出、default 原型方法集、`.d.ts` 签名**完全一致**；
- 这四个包 `lib/` 下 **141 个文件（.js + .d.ts + .map）SHA256 逐字节相同**；全量 32 个已装 `@deepseek-ai/*` 包的 `lib/` 也全部相同；
- 两版本 tarball 的 `dist.integrity` 不同，差异只在 `package.json` 的 `version` / `peerDependencies` / `dependencies` 版本串里；
- 用两代真实 `renderToolsSdk` 渲染同一份 `tools:sdk` 手册，输出**逐字节相同**（8270 字节，SHA256 `C063600E…78D0033`）。

结论：`0.2.2-rc.5` 对这四个包是**纯版本号发布、零代码改动**，rc.4 与 rc.5 共用同一份 0.2.2 适配层。证据留在 `D:\sudy\dsh-verify\rc45\{probe-a,probe-b,smoke-a,smoke-b}.json|txt` 与 `REPORT.md`。

### 11.3 删掉的 0.2.1 专有代码（不再有任何腿会跑到）

| 文件 | 删除的东西 | 为什么 |
| --- | --- | --- |
| `lib/host-generation.js` | `TOOLS_SHAPE.PRESENTATION` 形状、`presentAs/modeFor/sdkSchemas` 识别分支、`ptcRendererModules`/`nativeHidingOf` 的 presentation 分支 | 那一代的呈现面 0.2.2 已删除；留着就是三代互斥代码里没有腿的一代 |
| `lib/host-generation.js` | 新增：认出旧宿主时**报错点名**（"0.2.1 或更早… 请继续用 1.16.4"） | 真机上 0.2.1 用户看到的是"为什么装不上"，不是一句"无法识别" |
| `lib/host-step.js` | `modeForOf()`（0.2.1 的 `tools.modeFor`） | 同上；0.2.2 与 0.3 都没有这个方法 |
| `lib/tool-search-presentation.js` | `mode === 'both'` 的两行判断（此前还是**重复两行**） | `both` 只存在于 0.2.1 的呈现面语义 |
| `lib/tool-search-adapter.js` | waterfall 分支里的 `PRESENTATION` 形状 | 0.2.2 走装饰桥、0.3 走 waterfall，没有第三种 |
| `lib/mcp-connection-fiber.js` | `fiber-state` 兜底（`FIBER_STATE` → 连接态映射、`fiberStateHandle`、`closure(): unknown` 来源） | 0.2.2 有 `connectionStatusOf`；从 fiber 状态猜连接态是第二套真相源。缺它现在**当场报错** |
| `lib/tool-catalog.js` | 本地 `losslessSnapshot()` 投影（0.2.1 没有 `projectToolSchema`）、`schemas()+get()` 组合读法 | 0.2.2 与 0.3 都导出 `projectToolSchema`。自己搓一份投影等于绕过宿主的 lossless 校验 |

### 11.4 修掉的四个产品 Bug（都是 0.2.2 腿上的真红灯）

| # | 根因 | 修法 | 出口 |
| --- | --- | --- | --- |
| 1 | **0.2.2 的 PTC 被判成 native**：`modeOf()` 从 `declarationsOf(step)` 判 `run_code`，而 0.2.2 的 `ResolvedToolSet.view()` 只给**准入的业务工具**，`run_code` 在 `assembly.tools` 里 → PTC 会话下 `tools:sdk` 手册**一字未裁**、守卫给原生话术 | `modeOf(scope, step, assemblyTools)`：装配路径按 `assembly.tools` 里有没有 `run_code` 判，并按 agent 记住（0.3 仍按 `ToolStep.declarations` / `getAll`） | `tool-search-capability-cues` 的两条 PTC 用例（手册裁剪 + 签名） |
| 2 | **0.2.2 丢了步骤级准入**：`viewFor`/`sdkSchemasFor`/`candidatesFor` 没接步骤句柄，也没与 `step.view(agent)` 求交集 → `when: () => false` 的工具混进目录/能力线索，且`browse` 游标在准入集合变了之后还能继续翻 | 三处透传 `step`（`candidatesFor(agent, step)` / `definitions(agent, step)`），用 `admittedNames()` 求交集；**准入集合进 `viewRevision`**（它逐回合变、也不派发 `tools/change`，代次盖不住）；读不出来时 fail-open（"不知道"≠"一个都不准入"） | `capability cues … step-owned toolSet` + `browse cursors … current admitted catalog` |
| 3 | **0.2.2 面板枚举不到条目/会话作用域里的工具**：`collectAvailableTools()` 只用 `catalog.scopeOf(...)`，scope key 读不出来（目录未就绪 / 无 loader 的夹具）就整条跳过 → 面板显示"全量/0 按需"，与策略相反 | 新增 `tool-catalog.scopeSchemas(context)`：① scope key → 宿主解析；② 载体自己的 `tools.schemas()`（0.2 的条目/会话作用域各持一份）；③ 把 agent 原样交给宿主读面。`collectAvailableTools` 只调这一处 | `tool-loading-panel-scope` 全 5 条 + `real-host-loader` 的"插件加载前已存在的会话" |
| 4 | **预发布版本比较把 `2.0.0-rc.1` 算成大于 `2.0.0`**（按 `.` 切割再 `parseInt`） → 装 RC 的用户永远收不到正式版更新提示 | `compareVersions` 改为 SemVer §11 优先级（核心三段 + 预发布段：数字 < 字母、数字按数值、前缀更短更低）；**非 SemVer 拒绝比较**（registry 给出怪字符串时宁可不提示） | `update-hint` 新增 2 条用例（15 个版本的全序链 + 非 SemVer 不提示）；同时修掉"`DSH_MCP_MANAGER_DISABLE_UPDATE_CHECK` 不还原导致后面用例假绿"的测试卫生缺陷 |

### 11.5 CI 三腿矩阵与依赖面（两条真红灯的结构性修法）

- **矩阵腿**：`0.2.1-rc.5` → **`0.2.2-rc.4`**；`ci.yml` 的 matrix 与 `scripts/host-presets.mjs` 仍是"两处各一行、用例钉住一一对应"。
- **依赖面**：`matrixDevDependencies()` 改为**对所有 `@deepseek-ai/dsh-*` 生效**，规则两条且幂等：别的代专有的包删掉、其余钉到本腿 `host`、本代专有的包补回来。
  - 0.2.2 专有：`dsh-tool-executor-{native,ptc}`；0.3 专有：`dsh-tool-registry-{native,ptc}`、`dsh-session-store`、`dsh-session-data-persisted`。
  - 为什么必须对称声明：早先只重钉 12 个宿主包，0.2.2 腿混装 19 个 `0.3.0-rc.1` 的包——那棵树既不是 0.2.2 也不是 0.3。
  - 新增硬断言：任意腿的 devDependencies 里**不得存在版本不等于该腿 host 的 `@deepseek-ai/dsh-*`**，也不得残留别代专有包；并钉住"rc.4 与 rc.5 的依赖面只差版本号""幂等""从任一腿基线都能算回另一腿"。
- **`upstream-drift.yml`**：包集改为**按目标版本逐个探活**（`metadata(name, true)`）+ 把该代没有的包从一次性检出里删掉；否则 0.3-only 的包会把 0.2.x 通道整条拖红。`test/package-contract.test.mjs` 加结构断言防回潮。
- **跨代夹具**：新增 `test-support/host-renderer.mjs`（按腿解析 PTC 渲染器，候选来自 `lib/host-generation.ptcRendererModules`）；7 个测试文件里"0.2.2 线上不存在的包"改为用例体内动态 import；纯 0.3 契约用例按腿带**明确理由** skip（`legSkipReason` / `makeLegTest`）。0.2.2 腿共 6 条按腿 skip，其余 107 条真实通过。

### 11.6 发布流程安全化

`release.yml` 的渠道判定收敛到**一处** `case "$version" in *-*)`：

| tag 版本 | npm dist-tag | GitHub Release |
| --- | --- | --- |
| 含 `-`（`2.0.0-rc.1`） | `next` | `--prerelease` |
| 不含 `-`（`2.0.0`） | `latest` | 正式 |

理由：`latest` 必须留给仍停在 0.2.1 及更早宿主上的 `1.16.4` 用户；RC 覆盖 `latest` 会把稳定用户自动升到 RC。
新增 `test/release-workflow.test.mjs`：两条分支都真实存在、判定只有一处、把判定值代回 publish 与 `gh release create` 的真实 run 文本、`needs: verify`（复用 ci.yml）与两道 dry_run 闸门仍在。

### 11.7 文档与发布文案（中英一致，全部进这一版）

- `.github/release-notes/v2.0.0-rc.1.md`：删掉"PTC 未验/无真实会话"（两项已验，附回执 `r6:r7-on-02/03`、`r6:r7-ptc-02/03`）；补俄语本地化；写清三个宿主版本与"0.2.1 及更早留在 1.16.4"；如实标注 0.3 边界（项目 MCP 注册级隐藏、全局 MCP 只走守卫、PTC 两端都裁手册、React #185 为宿主自身且**不能声称已消除**）。
- `lib/whats-new.js`：`2.0.0-rc.1` 补 6 条中英等价条目。
- `README.md` / `README.en.md` / `docs/installation{, .en}.md` / `docs/design{, .en}.md`：窗口、徽章、`^1.x`/`1.16.4`/`<0.3.0` 全部对齐；`docs/installation.en.md` 已纳入 `package-contract` 的文档一致性断言（原来只查中文那份）。

### 11.8 最终门禁（全绿，2026-12-14 17:0x，版本已经是正式版 **2.0.0**）

| 门禁 | 结果 |
| --- | --- |
| `npm run contract:check` | ✔ 57 个方法 |
| `npm run client:check` | ✔ 12 分片 / 10818 行 |
| `npm test`（仓库本地 0.3 基线） | **1430 tests / 1380 pass / 0 fail / 50 skipped** |
| `node scripts/host-matrix.mjs --host 0.2.2-rc.4` | **1430 / 1413 / 0 fail / 17 skipped**（退出码 0） |
| `node scripts/host-matrix.mjs --host 0.2.2-rc.5` | **1430 / 1413 / 0 fail / 17 skipped**（退出码 0） |
| `node scripts/host-matrix.mjs --host 0.3.0-rc.1` | **1430 / 1380 / 0 fail / 50 skipped**（退出码 0） |
| `npm pack --dry-run` | 77 files / 846 kB 级 / 无 test、无 `.tasks`、无 `.tmp`、无 lockfile |

三条腿的 skip 全部带理由（按腿归属的代次契约 + `tool-search-real-host` 的 11 条 legacy 守卫），没有一条是"因为加载不了所以跳过"。

**并发跑会撞出两条假红（记一笔，不是产品问题）**：同时并行跑两套以上全量时，`skills-file-ops` 的两条上传用例会比**全机 tmpdir** 的快照（`dsh-skill-upload-*`），另一套套件的暂存目录会串进来。单跑（CI 每条腿独立 VM、本地一次一套）不触发；隔离树里连跑 3 次 `skills-file-ops` 全绿。因此 CI 与本地串行都安全，本轮只在"我自己四套并发"时踩到。

### 11.9 制品

| 项 | 值 |
| --- | --- |
| 制品 | `D:\sudy\dsh-verify\artifacts\dsh-toolbox-ui-2.0.0.tgz`（仓库外） |
| 大小 | **847576** 字节 |
| 完整性 | `sha512-ktlZy2lmgrbXPMzAYCElKXP/wU+tqFPllFD9Prx6On8EXHJsG3LJ9aU7Un+VIkcLY8dUKBKzUsi8fThAZDl9uA==` |
| SHA256 | `183ACD5669A2F6F4C287487A59068461F5CC08E1C433E45AADE83599BF5B88A3` |
| 同一 `.tgz` 三宿主复验 | 见 §11.10（rc.1 时做过完整一轮）+ §11.14（2.0.0 的字节与加载复验） |

旧制品留档：`…2.0.0-rc.1.prev-before-stable.tgz`（846484 字节，本轮修 Bug 前）、`…prev-20261213.tgz`、`…prev-185fix.tgz`。

### 11.10 同一 `.tgz` 的三宿主隔离复验

同一个文件（sha512 `xbTYwIil5NjlfSFH7hnTgvT5dm7iyqt6Q2b99oRW6Yl0cbsgHdvedZo4vnUruD++8tkENlXvv7I1g9kceQ1GIg==`）装进三棵**仓库外**隔离树（`D:\sudy\dsh-verify\art\v0224` / `v0225` / `v03`），每棵树 `pnpm install --ignore-workspace` 装的是同一个 `file:` tgz：

| 树 | 宿主 | cordis / loader / include | lock 里的 integrity |
| --- | --- | --- | --- |
| v0224 | 0.2.2-rc.4 | 4.1.0 / 1.1.0 / 1.1.0 | 与上表逐字节相同 |
| v0225 | 0.2.2-rc.5 | 4.1.0 / 1.1.0 / 1.1.0 | 同上 |
| v03 | 0.3.0-rc.1 | 4.2.0 / 1.2.0 / 1.2.0 | 同上 |

附加身份证据：三棵树里的 `lib/index.js` 与 `lib/tool-search-runtime.js` 的 sha256 各自相同——装进去的是同一批字节。

**加载关卡与既有探针（全部退出码 0）**

| 探针 | v0224 / v0225 | v03 |
| --- | --- | --- |
| `load-gate` / `load-gate-all` | `LOAD OK`；59 模块只有 `client.js` 的 `window is not defined`（预期），无 `SyntaxError`、无缺导出 | 同左 |
| 目录读面 | `dsh-0.2 / definitions`，定义身份 `===` 保持 | `dsh-0.3 / registry`，`ready:true` |
| 声明遮罩 | `before alpha,beta → after alpha`，`mechanism=assemble-decorator`，dispose 后恢复 | `assemble-waterfall`，`probe:catalog` 段真的进了 assembly |
| 端到端闭环 | MCP connected → `after install: ['tool_search']` → 真实 MCP 调用 | — |
| 连接池 | mount → scope tools → `closeConfirmed:true`；池 `ready/refs 1` → 清理后 `[]` | — |
| SDK 边界 | `source=host-loader`，TS/Py 与宿主渲染逐字节相等（2105/2252 字符），`trim ok dropped 1` | — |
| gateway | 挂载成功、`tool_search registered: true`、默认值 `maxResults 10 / maxDiscovered 20` | — |

**核心 Bug 的制品级证据：0.2.2 的 PTC 手册真的被裁了**（新探针 `probe-ptc-trim.mjs`，夹具同 `tool-search-capability-cues`，只把 import 换成安装包路径；两棵 0.2.2 树数字完全相同，5/5 PASS）

| 断言 | 实测 |
| --- | --- |
| `tools:sdk` 段仍在（没有整段删掉） | 段存在，1956 字符非空 |
| 段里 `run_code` 仍在 | 出现 2 次 |
| 未发现的业务工具已从手册消失 | **2483 → 1956 字符（省 527）**，`mcp__cue__probe` 出现 0 次 |
| 发现之后签名回到手册 | `discoveredTools=[mcp__cue__probe]`，文本 2238 字符，名字出现 2 次 |
| native 遮罩仍生效 | `assembly.tools=[tool_search]`，3 个受管工具残留 0 个 |

**负向对照（证明这条断言会红，不是摆设）**：同一探针跑在**上一份制品**（`…prev-20261213.tgz`，`modeOf(scope, declarations)`）的 0.2.2-rc.5 临时树上 → 退出码 1，断言 3 FAIL：`2483 → 2805` 字符，三个未发现工具名全部还在。也就是说本版修的正是"0.2.2 的 PTC 被判成 native、手册一字未裁"。

**过程纠错（记一笔）**：第一次跑探针时 shell 的 cwd 落在主树，探针经 `process.cwd()` 向上解析命中了**仓库自己的** `node_modules`——`load-gate` 照样打印 `LOAD OK`，但加载的不是树里那份（典型假绿）。全部结果已改为 `cwd = 各树根目录` 重跑，上表数字都来自重跑。

### 11.11 真实 `dsh web` 进程（三条腿各一个，钉版本 CLI + 隔离 `DSH_HOME`）

> §11.10 的隔离树是"装进库、跑探针"；本节才是**真进程**：钉版本的 CLI 起 `dsh web`，浏览器点面板、真模型会话。

| 腿 | CLI（钉版本） | `DSH_HOME` | 端口 |
| --- | --- | --- | --- |
| 0.2.2-rc.4 | `npm-cache\_npx\ce97ecef3c2766c7\…\dsh\lib\bin.js`（npx `@deepseek-ai/dsh@0.2.2-rc.4`） | `home-npx0224`（新建） | 62801 |
| 0.2.2-rc.5 | `npm-cache\_npx\63d4cff42d507497\…`（沿用上一轮） | `home-npx02`（沿用） | 62802 |
| 0.3.0-rc.1 | `h03\node_modules\@deepseek-ai\dsh\lib\bin.js` | `home-npx03`（沿用） | 62803 |

三套 profile 都用 `dsh plugin --profile web add <同一个 tgz>` 重装；三棵树里 `lib/tool-search-runtime.js` 的 sha256 与制品内文件**逐字节相同**（`71FBE1A7…`）。浏览器（chrome-devtools，每腿一个隔离 context）逐腿确认：

- 悬浮入口「打开工具箱面板」存在且可点开 → `扩展中心`（MCP / 技能 / 工具 / 上下文）；
- 工具页读到**真实宿主工具**：rc.4 **46**、rc.5 **46**、0.3 **41**（可设置/常驻/按需/受保护四栏 + 按用途分组 + `MCP 服务器` 组里的项目连接 `exa 2`）；
- 控制台无 JS 错误（只有一条 a11y `issue`：表单元素缺 id/name）。

**真模型会话**（本机网关 `http://127.0.0.1:3425/v1`，模型 `free-gpt/gpt-6-astra`「福利」，密钥随便填即可）：

| 腿 | 预设 | 回执 |
| --- | --- | --- |
| 0.2.2-rc.4 | PTC 模式 | `inside a run_code program, call the SDK binding by exact name…` + `tools["mcp__exa__web_search_exa"](args) => Promise<{…}>`（两条签名） |
| 0.2.2-rc.5 | PTC 模式 | 同上（同样两条签名） |
| 0.3.0-rc.1 | PTC 模式 | 同上（同样两条签名） |

这条回执是本版 Bug 1 的**进程级**证据：修复前 0.2.2 上 `modeOf` 判成 native，话术会是「按名字直接调用」且**不带返回类型签名**。

**同时发现一处既有粗糙（未修，记录）**：新会话的**第一轮**里 `tool_search` 可能报
`no MCP server is set to deferred loading in this session; every tool is already available — call it directly`，
而同一时刻面板已显示该项目的 `exa`「已连接 · 1 个会话在用 · 5 工具 / 按需加载（2 个工具经 tool_search 搜索）」——即项目连接尚未进到插件的运行期连接池时，运行期说成"全都已可用"，是**误导性文案**，下一轮就恢复。与本次四个 Bug 无关（判据在连接池，不在模式），但值得后续把"还没挂上"与"没有延迟服务器"分开报。

### 11.12 本轮自己踩的坑（如实记录）
1. **pnpm store 硬链接污染**：为定位 rc.5 的上面那处差异，我直接改写了 `home-npx0224` 里那份**已安装**的 `lib/tool-search-runtime.js` 加诊断行。node_modules 里的文件与 pnpm store 是硬链接，就地写会把 store 里那份一起改掉，于是其他几条腿的同一文件也变成"带诊断行的版本"。已用制品内原文件覆盖回三套 profile 与 `art/v*` 三棵树，并逐一用 sha256 核对（`art/neg0225` 是**故意**装着上一份制品的负向对照树，MISMATCH 是正确的）；另做一次全新安装（`D:\sudy\dsh-verify\store-check`）确认**从制品装出来的就是制品字节**，store 本身没有被污染。
2. 真实 profile 全程只用 `DSH_HOME` 指到仓库外隔离家目录；用户真实工作区 `.dsh/mcp.json` 只读过一次（105 字节），收尾复核**未变**。三条 `dsh web` 已全部停止，端口 62801/62802/62803 已关。

### 11.13 第 29 轮：修掉"首轮谎报全部可用"，版本转正式 2.0.0

**现象**（真机，2.0.0-rc.1）：新会话第一轮的 PTC 会话里 `tool_search` 报
`no MCP server is set to deferred loading in this session; every tool is already available — call it directly`，
而同一时刻面板显示该项目 `exa`「已连接 · 5 工具 / 按需加载（2 个工具经 tool_search 搜索）」。下一轮又能正常搜到。

**根因（是我第 28 轮改出来的回归，不是既有缺陷）**。用独立诊断包（拷出 `lib/` 改，不动 store）在隔离 profile 里复现首轮，拿到：

```
[DIAG-own ] ws-ptc / exa → own:5（含 mcp__exa__web_search_exa / web_fetch_exa）
[DIAG-cand] 首轮步骤快照 admitted:34，候选 12 → 收窄后 3，mcp:[]      ← 两条 exa 工具被整批剔除
[DIAG-cand] 后续轮 admitted:36，收窄后 5，mcp 里有两条 exa            ← 又能搜到
```

0.2.2 的 `ResolvedToolSet.view(agent)` 是**步骤开始时的快照**。项目 MCP 若在快照之后才把工具注册上来
（新建会话第一步、远端服务器仍在连接），第 28 轮加的"候选 ∩ 步骤准入"会把**整台服务器的工具**从受管集里抹掉，
`managed = ∅`，于是走了那句"所有工具都已可用"——一句假话，模型会据此直接调用本步并不准入的工具。

**修法**（两处，都在 `lib/tool-search-runtime.js`）：

1. **受管集用全量候选**（"哪些工具按需"是配置事实），**只有呈现面**（目录 / 能力线索 / 搜索 / 浏览）按准入收窄。
   视图缓存仍按 `revision`（其中含准入集合），所以同一个 revision 内的收窄结果不会串。
2. 把"没有按需工具"拆成**三种说法**，新增纯函数 `deferredUnavailableMessage()`：目录读不出来 / 本步快照里还没有
   （服务器仍在连接，**下一步或下一条消息**会重新解析工具集）/ 真的没有按需服务器。只有第三种才允许说
   "every tool is already available"。

**证据**：

| 层级 | 结果 |
| --- | --- |
| 单元 | `deferredUnavailableMessage` 三分支各一条断言（`tool-search-runtime` 87/87） |
| 0.2.2 腿 | `1430 / 1413 / 0 fail`（rc.4 与 rc.5 各一次，串行） |
| 0.3 腿 | `1430 / 1380 / 0 fail` |
| 本地 | `1430 / 1380 / 0 fail / 50 skipped` |
| **真进程** | 2.0.0 装进隔离 profile，新建会话第一轮 PTC 实测返回：`the deferred tools configured for this project are not available in this step yet …; retry on the next step — the next message re-resolves the tool set`——不再是那句"都已可用"；同一时刻面板显示 `exa 已连接 · 5 工具 / 按需加载 2 个`，更新卡显示 **v2.0.0 的更新** |

**版本转正式**：`2.0.0-rc.1` → **`2.0.0`**（package.json、whats-new 最新条目、release notes 改名 `v2.0.0.md`、
六份文档的版本串与安装命令）。发布渠道随版本号自动变：不带 `-` → `npm publish --tag latest` + 正式 Release。
release notes 里已写明后果：仍停在 `0.2.1` 及更早宿主上的用户应显式留在 `1.16.4`，直接 `update` 会被宿主兼容闸门拒绝并保持原版本。

**制品**：`dsh-toolbox-ui-2.0.0.tgz` = 847576 字节，`sha512-ktlZy2lm…`；另做一次全新安装，树内 `lib/tool-search-runtime.js`
与 `lib/index.js` 与 tgz 内容逐字节相同，`load-gate-all` 除预期的 `client.js window is not defined` 外全绿。

### 11.14 明确不做 / 仍然不承诺

1. **不出 1.x 线、不拆插件线**：一个包名、一个版本、一份制品。
2. **不为 `>=0.4.0` 背书**，也不为 0.2.1 及更早的宿主背书（停留在 `1.16.4`）。
3. **不声称 React #185 已消除**（宿主客户端的嵌套更新风暴；本插件侧唯一那笔提交阶段写宿主 store 的路径已删）。
4. **未提交、未推送、未发布**：工作树保持可审核状态。


# 当前准确现状与最终验收记录

更新：2026-12-14 · **状态：正式版 `2.0.0` 已发布并合并入 `main`——commit `4003a19`（PR #25 合并为 `73816a7`）、tag `v2.0.0`、npm `dsh-toolbox-ui@2.0.0`（`latest`）、GitHub Release `v2.0.0`；发版前 S1–S5 修复、回归、本地门禁、三腿矩阵与双代真机四组合验收全部通过。**

### 发布记录（2026-12-14）

- **npm**：`dsh-toolbox-ui@2.0.0` 已发布，`dist-tags.latest = 2.0.0`；tarball integrity 与本地打包一致（`sha512-rkQdk06ni8LEJVYBAeZ0sLc+1rEPmP0+RuKBgU1KYFTaqzF5A7Bzupp+jZNv74kYTv25UtZGz+L2HQc3jTdiLA==`）；由 `release.yml` trusted publishing（OIDC + provenance）发布。
- **GitHub Release**：<https://github.com/Imzl-zl/dsh-toolbox-ui/releases/tag/v2.0.0>（非 pre-release）。
- **分支**：`feat/dsh-0.3-adaptation` 经 PR #25（CI + 三腿矩阵全绿）合并入 `main`（`73816a7`），标签 `v2.0.0` 指向 `4003a19`；已清理已合并的本地/远端旧分支 `feature/tool-grouping`、`fix/workspace-registry-error-boundary`、`fix/esm-conditional-resolution`、`release/1.16.2`，远端仅保留 `main`；`feat/russian-localization` 仍被只读主工作树 `D:\sudy\github\dsh-toolbox-ui` 检出，未动该工作树，留待手动切换后删除。
- **仓库保护规则**：`main` 的 ruleset 更新了过期的必过检查 `host-matrix (0.2.1-rc.5)` → 现行 `test` + `host-matrix (0.2.2-rc.4 / 0.2.2-rc.5 / 0.3.0-rc.1)`。

---

## 1. 工作现场

| 对象 | 路径 / 版本 | 状态 |
|---|---|---|
| **实施工作树（唯一写目录）** | `D:\sudy\github\dsh-toolbox-ui-0.3`（分支 `feat/dsh-0.3-adaptation`，HEAD `6efefa2`） | 全部修复与新增回归测试留在未提交工作树；未 commit/tag/push/reset/clean |
| 主工作树（只读） | `D:\sudy\github\dsh-toolbox-ui` | 未触碰；其他 `.tasks/*` / `.ai-memory/*` 原样保留 |
| DSH 参考源码（只读） | `D:\sudy\github\deepseek-harness`（`0.3.0-rc.1`） | 只读，未修改 |
| 支持窗口 | `>=0.2.2-rc.4 <0.4.0`（`0.2.2-rc.4` / `0.2.2-rc.5` / `0.3.0-rc.1`） | 三腿矩阵全绿 |
| 当前 `package.json` 版本 | `2.0.0`（正式版） | 与 whats-new、`v2.0.0.md` release notes 及本次 `.tgz` 一致，无需再改版本号 |
| **本次重新 pack 的制品** | `D:\sudy\dsh-verify\artifacts\dsh-toolbox-ui-2.0.0.tgz`（859,267 bytes） | npm integrity `sha512-rkQdk06ni8LEJVYBAeZ0sLc+1rEPmP0+RuKBgU1KYFTaqzF5A7Bzupp+jZNv74kYTv25UtZGz+L2HQc3jTdiLA==`；SHA512 hex `AE441D934EA78BC2C425560101E674B0B73ED6B10F98FD3E46E281814D4A6054DAAB317903B073BA9A7E8D936FEF89184EFDB952D646CFE2F61D07378D37622C`；旧 `2.0.0.tgz` 备份为 `dsh-toolbox-ui-2.0.0.prev-audit-20261214.tgz` |
| 真机验收环境（仓库外） | `D:\sudy\dsh-verify\audit-20261214\` | 两个新隔离 `DSH_HOME`（`homes/h02` 用 0.2.2-rc.5 CLI，`homes/h03` 用 0.3.0-rc.1 CLI），同一 `.tgz` 安装；未触碰用户真实 Desktop/profile |

---

## 2. 本轮完成项与证据

### S1（A1/A3/B3）：双代隐藏边界、候选集真值、目录预热与 `own()`

- `lib/index.js`：`setToolVisibility` 只在 0.3（`TOOLS_SHAPE.REGISTRY`）挂接；0.2.2 项目 MCP 全量注册，隐藏由 `assemble-decorator` + `tools:sdk` 裁剪 + `guard` 承担。
- `modeOf` 只缓存权威步骤观测（0.2.2 `assembly.tools` / 0.3 `ToolStep.declarations`），无步骤试探不写死；`viewFor` 删除重复 `buildToolSearchView`，改用轻量 `partitionSchemas` 判据；`deferredUnavailableMessage` 去掉 `for this project` 写死文案。
- `toolCandidatesFor`：0.2.2 用 `definitions(agent, step)`；0.3 PTC 用 `definitions(agent)`；0.3 Native 用可见集 ∪ 本插件隐藏/未注册的项目定义 ∪ 有效继承层 denied 定义（过滤 workspace exclude）。
- `lib/tool-catalog.js`：有 `ctx.loader.import` 且 scope 模块未就绪时 `own()` 返回 `UNSUPPORTED`，不回退本地 `localScopeParentOf`；新增 `inheritedDefinitions(viewer)` 辅助（未就绪返回 `undefined`）；网关构造、`installAgentRuntime`、`installToolSearchRuntime` 预热 `toolCatalogFor(ctx)`；`agent/created` 串行监听内 await 目录 ready。
- 回归：新增 `test/tool-search-02-host.test.mjs`（0.2.2 真网关 + 真 AgentLoop Native/PTC 首轮按需项目/全局 MCP，4 条；0.3 腿带理由 skip）、`test/tool-search-03-boundaries.test.mjs`（0.3 workspace exclude + Preset restrict + AgentToolRegistry 条件工具 Native/PTC + PTC `tools:sdk` 成功裁剪，2 条）。
  - 修复前 red：在旧 `lib/` 矩阵树实跑 0.3 boundary 为 2 fail（Native 泄漏未发现全局工具；PTC `premise-mismatch` 不裁剪）；0.2.2 旧 lib 下 s1-02 四条全 fail（native 项目/全局、ptc 项目/全局），日志 `D:\sudy\dsh-verify\s1-02-red-baseline.log`。
- 复跑：本地 0.3 腿 2 pass；三腿矩阵全绿；真机 0.2.2 Native/PTC 与 0.3 Native/PTC 均闭环（见 §3）。

### S2（A2/A4）：0.3 Native 继承层 restrict 真隐藏与统一热同步

- 实测确认 DSH 0.3 `agent.ctx.tools.restrict({ deny })` 可在 Native 上真隐藏继承层工具且不阻断 `guard`，因此 `nativeHiding` 保持 `ready`（未启用回退拆分）。
- `lib/workspace-runtime.js`：per-agent 独立 `toolSearchRestrictDisposer` + `toolSearchDenied`（与 workspace exclude 的 restrict 分离取交集；PTC 观察到即释放）；新增 `resyncAllLiveAgents(ctx, { agent, wsPath })` 单一同步出口，接到 6 处策略写入口（`updateToolLoadingSettings` / `setWorkspaceToolLoading` / `applyProjectDefer` / `applyGlobalDefer` / `update` 只翻 defer / `updateToolSearchSettings` 重装）；`syncToolSearchRestrict` 在 `agent/created`、`syncWorkspaceForAgent`、`reconcileWorkspaceRestricts`、发现提交与投影就绪时对齐。
- `lib/tool-search-runtime.js`：`isVisibleFor` / `deferredWorkFor` 在 `projectionPort.pending` 时 fail-open/0 且不读/不毒化恢复种子；投影 `onProjectionReady` 回调触发 `resyncAllLiveAgents`。
- 回归：新增 `test/tool-search-03-native-hide.test.mjs`（2 条）验证：① 步骤 1 `request.tools` 不含按需全局工具；盲调经 pre-execute 命中 `tools.guard` 返回自愈提示且 `approval` 零调用；搜索后 `tool-addition` + 下一步声明 + 真实调用返回 nonce；workspace exclude 与独立 restrict 均不被解除。② 运行中 `setWorkspaceToolLoading` 按需↔常驻双向立即生效；`updateToolSearchSettings` 重装后存活会话与投影一致。`test/tool-search-runtime.test.mjs` 新增 pending 不毒化种子与 `onProjectionReady` 回调用例。

### S3（A5/B4/B5/B8）：宿主管辖 MCP 闭环、前端/三语/热重载

- 统一全局服务器名真值：`lib/workspace-runtime.js` 的 `knownGlobalMcpNames` = loader 条目 ∪ `hostMcpServerNames`，用于 `denyForExclude` 与 `getWorkspaceView` restrictError 判定；`lib/tool-search-config.js` 的 `serverDeferTable` / `combinedGlobalEntries` 纳入宿主管辖服务器（`defer: undefined`）；`lib/tool-loading-view.js` 工具页分组使用合并口径。
- `setDefer` 先解析 `wsPath`，仅全局（`!wsPath`）才 `rejectHostManaged`，项目同名 MCP 可正常写 `.dsh/mcp.json`。
- `externalConflictNames`（预览/导入共用）与 `appendSelectedBuiltinMcpServers` / `installBuiltins` 拦截宿主管辖同名冲突并提示。
- `lib/host-mcp-servers.js`：`{ available, absent, error, rows }`（`error` 为 `{code, detail}|null`，区分缺失/`list()` 抛错/非数组）；行带 `configured`、`lastErrorCode`、原始 `lastError`；`mergeHostRows` 透传 host 摘要。
- 前端：`lib/client/50-mcp-panels.js` / `70-shell.js` / `20-locale.js` / `15-locale-ru.js` 渲染 `hostShadowed`、`host.error`、`configured === false`、`toolListReasonCode`；错误/原因全部走三语词典；列表与详情不再把 `origin: 'host'` / `transport: '?'` 标成 `stdio`；`wireLocale` 的 `ctx.effect` 清理回调复位 `localeWired`/`localeT`/`localeActive`；`lib/client.js` 已用 `npm run client:write` 重建（`client:check` 通过：12 分片 / 10928 行）。
- 回归：新增 `test/host-mcp-wiring.test.mjs`（2 条，0.3 专属带理由 skip 0.2.2）：项目 exclude 真 deny 宿主管辖工具、`getWorkspaceView.host`、工具页归属；同名项目 setDefer 不误拒（全局仍拒）、import 预览冲突、installBuiltins 拦截并提示；`test/host-mcp-servers.test.mjs`、`test/client-i18n.test.mjs`、`detail-panes` 等更新守门。

### S4（B1/B2/B6/B7/B9）：连接生命周期、墓碑统计、上传测试隔离

- B1：`waitForConnectionReady` 用 `active` + 幂等 `stop()` 在 `finally` 覆盖超时/abort/正常终态释放 `onChange`，迟到回调不重入。
- B2：`retireSharedConnection` 的 `beginDispose` 用 `try/finally` 保证 `hosted.dispose()` 抛错仍执行 `scoped.dispose()`；`.finally` 清空 `cell.disposing`；`projectConnectionsView` 对 `cell.blocked` 如实报告 `state: "blocked"` 与 `blockReason`。
- B6：核实 0.2.2 `connectionStatusOf(fiber).closure()` 真实契约（激活前 `undefined`；存活期 `{closeConfirmed:false}`；释放后 `{closeConfirmed:true}`，无 `'unknown'`）；`closeIsConfirmed` 只对 `undefined` 视同已关，其余必须 `closeConfirmed === true` 且无 `cleanupError`；移除 `mcp-connection-fiber.js` 的 `'unknown'` 兜底与 0.2.1 注释；旧 unknown 放行测试替换为新契约。
- B7：`lib/context-report.js` 过滤 0.3 压缩/重建写入的空内容（`content: []`）`system/message` 替换墓碑（有/无 measurement 两条路径），补回归。
- B9：`importSkill` 可选 `stagingDir`（默认 `tmpdir()`，不进 RPC wire），上传测试各用隔离临时根并断言归零。
- 回归：`test/workspace-runtime.test.mjs` 新增 B1×2、B2×2、B6×2；新增 `test/connection-lifecycle.test.mjs`（5 条跨代 adapter + 2 条 0.2 真契约，0.3 腿带理由 skip；在隔离真 0.2.2-rc.5 树 7/7 pass）；上下文/技能测试更新。

### S5（C3）：文档/注释/更新说明收口

- `docs/design.md` / `docs/design.en.md`：连接状态语义改为官方结构化状态句柄（`current()/onChange()/closure()`）与收紧后的确认语义；修正第 164 行误写的 `modeFor`（改为 0.2.2 `assembly.tools`/步骤准入、0.3 `ToolStep.declarations` + 目录 `definitions(agent)`）；更新 0.3 隐藏边界（项目注册级 + 继承层 per-agent restrict）。
- `lib/tool-search-{host,adapter,presentation,runtime}.js` 顶部过期注释更新（去掉 0.2.1 `presentAs/modeFor/sdkSchemas`、`rc.5/rc.1`、`mode both` 等过期表述）。
- `lib/whats-new.js` 与 `.github/release-notes/v2.0.0.md` 同步：新增 0.3 Native 真隐藏、0.2.2 首轮死锁修复、策略热更新/宿主管辖 MCP 闭环条目，更新关闭确认/墓碑文案与真机验证证据；`whats-new.test.mjs` 通过。
- `docs-parity` / `tasks-spec-integrity` / `docs` 相关用例全绿。

---

## 3. 最终门禁与真机验收

### 本地门禁（在 `D:\sudy\github\dsh-toolbox-ui-0.3`）

- `npm run contract:check`：通过（57 个方法）。
- `npm run client:check`：通过（12 分片 / 10928 行）。
- `npm test`：**1460 tests / 1404 pass / 0 fail / 56 skipped**（skip 为按腿归属的 0.2 专属契约）。

### 三腿宿主矩阵（`scripts/host-matrix.mjs`，复用隔离安装树 `--no-install`）

| 腿 | 结果 | 日志 |
|---|---|---|
| `0.2.2-rc.4` | 1460 tests / 1437 pass / 0 fail / 23 skipped | `D:\sudy\dsh-verify\audit-matrix-0224.log` |
| `0.2.2-rc.5` | 1460 tests / 1437 pass / 0 fail / 23 skipped | `D:\sudy\dsh-verify\audit-matrix-0225-b.log` |
| `0.3.0-rc.1` | 1460 tests / 1404 pass / 0 fail / 56 skipped | `D:\sudy\dsh-verify\audit-matrix-03.log` |

### 双代隔离 `dsh web` 真机四组合（真实模型 GPT-6 Astra + 真 stdio MCP fixture）

环境：`D:\sudy\dsh-verify\audit-20261214\`（隔离 `DSH_HOME`：`homes/h02` = 0.2.2-rc.5 CLI，`homes/h03` = 0.3.0-rc.1 CLI；同一新制品 `sha512` 见 §1；浏览器隔离上下文 `audit-2026` / `audit-2026-03`）。结构化会话证据：`real-machine-evidence.json`（由真实 `session.v4.jsonl.zstd` 解压核对）。

| 组合 | 首步声明 / 手册 | 首轮闭环回执 |
|---|---|---|
| **0.2.2 Native**（标准模式，ws02） | 首步 `request.tools` 35 项，不含 `mcp__proj02__echo`、`mcp__glob02__echo` | 首轮 `tool_search(select:)` 命中 → 宿主 `tool-addition` → 下一步声明并调用成功：`p02:native02` / `g02:glob02` |
| **0.2.2 PTC**（ws02） | 首步只声明 `run_code`；首轮 `tools:sdk` 不含两个按需 MCP 工具 | 同一 `run_code` 程序内两次 `tool_search` + 两次真实调用均成功：`p02:ptc02` / `g02:ptcglob02` |
| **0.3.0 Native**（标准模式，ws03） | 首步 `request.tools` 37 项，不含 `mcp__proj03__echo`、`mcp__glob03__echo`（仅常驻 `mcp__hostmgd__echo` 在内） | 首轮搜索 → `tool-addition` → 下一步声明并真实调用：`p03:native03` / `g03:glob03` |
| **0.3.0 PTC**（ws03exclude） | 首步只声明 `run_code`；首轮 `tools:sdk` 真裁剪，不含 `mcp__proj03__echo` 与 `mcp__glob03__echo`（含 `tool_search`；常驻 `hostmgd` 在册） | 同一 `run_code` 内 `tool_search` + `mcp__proj03__echo` 成功返回 `p03e:ptc03`；被 `exclude` 的 `mcp__glob03__echo` 搜索 `found:false` |

浏览器面板检查（0.3 页面，三语切换）：中/俄/英三语下扩展中心面板未见漏翻；`hostmgd` 行显示「宿主管辖 / Host-managed / Под управлением хоста」只读开关、1 工具，详情显示「宿主侧配置（本面板不可见）」，**未误标 stdio**；`glob03` 自有行正常显示 `stdio`；两代页面（0.2.2 与 0.3）控制台均无 error/warn 消息（`list_console_messages` 返回 none）；服务 stdout/stderr 无插件报错（仅 Node `stripTypeScriptTypes` 实验性警告）。

---

## 4. 仍存外部限制（如实）

1. **0.3 客户端偶发 React #185** 仍是宿主自身 locale fanout × 快捷键目录 × uSES 嵌套更新；本轮四组会话与三语切换未复现，但**不能声称已消除**。
2. **`0.4` 未验证**：支持窗口上限 `<0.4.0` 只表达这一点。
3. **真机四组合使用 0.2.2-rc.5 与 0.3.0-rc.1**；`0.2.2-rc.4` 已通过三腿矩阵全量（1437 pass / 0 fail），未额外起真机 profile。
4. **`rejectHostManaged` 的服务端错误 message 仍是中文**：经 RPC 调用层只透传 `error.message` 丢弃 `error.code`，未在本次 B5 指定范围（`host-mcp-servers.js` 原因/`index.js` 宿主管辖工具清单原因）内；正常面板对宿主管辖行隐藏写操作不会触发；如需彻底三语化需调用层透传错误 code。
5. **真实模型验收依赖本机测试网关 `http://127.0.0.1:3425/v1`**（本轮确认在线；隔离 profile 使用环境变量 `MAGPIE_GATEWAY_KEY` 占位）；未触碰用户真实 `~/.dsh` / Desktop。
6. **发版版本：正式版 `2.0.0` 已发布**（`package.json`、whats-new、`v2.0.0.md` 与制品一致；tag `v2.0.0` 推送触发 `release.yml`，CI + 三腿矩阵全绿后完成 npm 发布与 GitHub Release 创建）。

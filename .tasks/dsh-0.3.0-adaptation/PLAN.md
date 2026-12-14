# dsh-toolbox-ui 2.0.0：发版前缺陷审计与收口落地方案

日期：2026-12-14 · 实施树：`D:\sudy\github\dsh-toolbox-ui-0.3`（分支 `feat/dsh-0.3-adaptation`）  
状态：**审计完成，存在 P0/P1 阻断缺陷，当前版本禁止提交、打 tag 或发布**。

> 分工：本文是唯一的缺陷台账与修复方案；架构不变量见 [DESIGN.md](DESIGN.md)，当前现场与已验基线见 [STATUS.md](STATUS.md)，新会话入口见 [NEW-SESSION-PROMPT.md](NEW-SESSION-PROMPT.md)。历史第 1–29 轮过程文档已归档到 `archive/`。

---

## 1. 总结论：不是「小瑕疵」，而是 5 个设计/架构缺陷 + 9 个实现细节缺陷

前序 29 轮已经打通单包双代加载、两代三腿依赖矩阵、真实浏览器与模型会话及统计修复，但对核心代码逐行审计后发现：

1. **第 29 轮对「0.2.2 PTC 首轮漏掉 `exa` 工具」的根因判断错了**。那不是「远端 MCP 还在连接导致步骤快照滞后」，而是本插件在 **0.2.2 上错误启用了 0.3 专用的注册级隐藏钩子 `setToolVisibility`**，在 `agent/created` 阶段把已经连上（`own:5`）的按需项目工具自己跳过了未注册。
2. 同一个根因在 **0.2.2 标准模式（Native）** 下不是「首轮报错、下一轮好」，而是**永久死锁**：按需项目 MCP 永远不会被注册进会话作用域 → 永远不进 `ResolvedToolSet.view(agent)` → 永远被 `viewFor()` 剔除 → 目录不列、`tool_search` 永远搜不到。之所以 1430 个测试和前序真机测试都没抓到，是因为现有测试没有通过完整网关在 0.2.2 Native 上跑「按需项目 MCP」，而第 28/29 轮真机只测了 PTC 预设。
3. **0.3 标准模式（Native）** 下全局 MCP 与内置按需工具目前「只守卫、不隐藏」，结果是 `request.tools` 仍发全量 Schema、系统提示词还多塞目录段（Token 不降反增）、模型见 Schema 直调又被 `guard` 拒绝，而 `capabilities().nativeHiding` 却仍上报 `ready`。对照 DSH 0.3 源码已证实：`agent.ctx.tools.restrict({ deny })` 可在 0.3 Native 上实现真正的继承层声明隐藏且不阻断 `tools.guard` 自愈提示。
4. **`toolCandidatesFor` 仍读无作用域全局全集 `definitions(undefined)`**（旧 P1 实际未闭环），同时破坏了 `exclude`/Preset 权限隔离、`AgentToolRegistry` 条件工具隔离，并在存在 `exclude`/Preset/条件工具时直接导致 0.3 PTC 手册裁剪因 `premise-mismatch` 静默失效。
5. **`ctx.mcpManager`（宿主管辖 MCP）与连接生命周期**还存在多处半接线与资源/状态泄漏（项目屏蔽静默无效、同名项目 `setDefer` 被误拒、导入/内置安装漏拦截、`hostShadowed` 与故障诊断前端零渲染、`onChange` 监听泄漏、`blocked` 连接永久显示 `disposing` 等）。

---

## 2. 设计 / 架构问题（A1–A5，必须结构性修复）

### A1（P0 阻断）：0.2.2 误启用 0.3 的注册级隐藏 + `modeOf` 早期误判 + `viewFor` 注释与实现自相矛盾

**源码证据：**
- `lib/index.js:577` 无条件调用 `setToolVisibility(ctx, (agent, name) => this.toolSearchRuntime.isVisibleFor(agent, name))`，未区分宿主代次（注释第 575 行自己写着「0.3：native 的声明就是注册集合」）。
- `lib/workspace-runtime.js:689-694` 在 `syncSessionProjectTools()` 里按 `visibility(agent, name)` 跳过 `agentTools.register(def)`。
- `lib/tool-search-runtime.js:909-929` 的 `modeOf()` 在 0.2.2 上无 `assemblyTools` 时（即 `agent/created` 阶段）无 `ctx.tools.getAll`，直接回退 `'native'`。
- `lib/tool-search-runtime.js:972-1006` 的 `viewFor()` 注释与第 29 轮报告声称「受管集用全量候选、只收窄呈现面」，但第 991 行 `view` 仍是用收窄后的 `schemas` 构建的，第 995 行只额外白建了一整份 BM25 索引取 `.managed.size` 去换报错文案。

**故障链：**
1. **0.2.2 PTC 首轮**：`agent/created` 时 `exa` 已连上（`own:5`），`syncSessionProjectTools` 问 `isVisibleFor` → `modeOf` 误判为 `'native'` → 跳过注册 2 个按需工具 → 步骤 1 `tools.resolve()` 快照只有 34 个工具（缺这 2 个）→ 首轮 `tool_search` 失败。步骤 1 `assemble()` 看到 `run_code` 后把 `assembledMode` 改成 `'ptc'`，后续 `tools/change` 才把那 2 个工具补注册上去，所以步骤 2 变成 36。若步骤 1 到步骤 2 之间没有 `tools/change`，PTC 也会卡死。
2. **0.2.2 Native 永久死锁**：`modeOf` 始终是 `'native'` → 按需项目工具永不注册 → 永不进 `ResolvedToolSet.view(agent)` → `admitted` 始终不含它们 → 目录与 `tool_search` 永远看不见它们；同时 `tools.guard` 也永远打不到（因为未注册的工具在 0.2.2 直接 `UNKNOWN_TOOL`）。

**修复方案：**
1. **按代次隔离隐藏落点（唯一真值）**：
   - **0.2.2（`TOOLS_SHAPE.DEFINITIONS`）**：隐藏完全由 `assemble-decorator`（`declarationMask: true`）+ `tools:sdk` 裁剪 + `tools.guard` 承担；**禁止**在 0.2.2 上注册 `setToolVisibility`（或明确只对 `host.shape === TOOLS_SHAPE.REGISTRY` 挂接）。0.2.2 的项目 MCP 工具在 `syncSessionProjectTools` 中全量注册进 `agent.ctx.tools`。
   - **0.3（`TOOLS_SHAPE.REGISTRY`）**：Native 项目工具由 `setToolVisibility` + `syncSessionProjectTools` 做注册级隐藏；Native 继承工具见 A2；PTC 全部保持注册、只裁 `tools:sdk`。
2. **修正 `modeOf` 缓存边界**：
   - `assembledMode` **只**缓存权威步骤事实（0.2.2 的 `assemblyTools` 数组、0.3 的 `ToolStep.declarations`），绝不把无步骤期调用 `ctx.tools.getAll(scope)` 的试探结果永久写死进 `assembledMode`（避免在 0.3 Preset 晚挂 PTC root 时把 Agent 永久毒化成 `'native'`）。
3. **清理 `viewFor` 的重复建索引补丁**：
   - 删除第 994–1005 行对全量候选再次调用 `buildToolSearchView()`（重复构建 BM25 索引）的代码。
   - 若确实发生**真实晚连**（如 `readyTimeoutMs` 耗尽，服务器在步骤 1 快照后才连上），用轻量 O(N) 的 `partitionSchemas`（不建 BM25 索引）或检查「是否有已配置的按需服务器尚无任何工具进入本步准入」来区分真没配按需 vs 尚未就绪。
   - 修正 `deferredUnavailableMessage()`（`lib/tool-search-runtime.js:211`）：去掉写死的 `"configured for this project"`，用中性表述覆盖全局与项目按需服务器。

---

### A2（P1 阻断）：0.3 Native 全局 MCP 与内置按需工具「只守卫、不隐藏」，Token 净增且能力状态失实

**源码证据与宿主真值：**
- 现状：`lib/host-generation.js:166-175` 与 `lib/tool-search-runtime.js:1538-1544` 对 0.3 无条件上报 `nativeHiding: { state: 'ready', mechanism: 'registry-declarations' }`，但 0.3 Native 下只有项目 MCP 走注册级隐藏；全局 Loader MCP、`ctx.mcpManager` 服务器、用户设成按需的内置工具全部留在 `request.tools` 里，同时系统提示词还多加目录段，导致 Token 净增且「请求给了完整 Schema、调用却被 guard 拒绝」。
- DSH 0.3 源码核验：
  - `packages/core/tools/src/index.ts:273-321`：`agent.ctx.tools.restrict({ deny })` 仅屏蔽继承层工具（豁免 Agent 自己的项目工具注册），支持任意工具名（不必先存在），且多条 `restrict()` 取交集（独立 disposer，解除本插件的 ToolSearch `restrict` 绝不放宽 `workspace exclude` 或宿主/Preset 的限制）。
  - `packages/core/agent-loop/src/agent.ts:146`：每个 Agent 的作用域是 `createScope(loopCtx, this)`，子 Agent 不挂在父 Agent 作用域下，不产生父→子隐藏串味。
  - `packages/core/tools/src/index.ts:558-575` 与 `packages/core/tools/src/pipeline.ts:198-200, 305-345`：对被 `restrict({ deny })` 的工具，`root.get()` 与 `this.registered()` 均为 `undefined` → `reject()` 返回 `undefined` → `pipeline.prepare()` **仍执行 `tools.checkGuards(exec)`**，自愈拒绝文案完整保留！
  - `packages/mcp/mcp-client/src/server-context.ts:35`：`mcp:<server>` 使用说明通过 `systemPrompt.section()` 注册，不受 `tools.restrict` 影响，仍正常呈现。

**修复方案（先小关卡实测，再接入生产）：**
1. **在 0.3 真实 `agent-loop` 集成测试中先验证两条边界**：
   - ① `agent.ctx.tools.restrict({ deny: ['mcp__global__echo'] })` 后，步骤 1 `request.tools` 确实不含 `mcp__global__echo`；若模型猜名直调，`tools.guard` 确实返回 `"tool ... is deferred; call tool_search..."`（注意验证无 `tools/pre-execute` 异常触发审批）；`tool_search` 发现后更新/撤销该工具的 deny，步骤 2 `request.tools` 出现它且宿主写 `tool-addition`，调用真实返回 nonce。
   - ② 同部署有 `workspace exclude` 或 Preset `restrict` 时，发现流程绝不解除别人的 `deny`/`allow`。
2. **生产接入（仅 0.3 Native，绝不触碰 PTC）**：
   - 在 `workspace-runtime.js`（或独立小模块）为每个存活的 0.3 **Native** Agent 维护一条独立的 `toolSearchRestrictDisposer` + `toolSearchDenied` 集合（与 `state.restrictDisposer` 完全分离）。
   - 仅当 `host.shape === TOOLS_SHAPE.REGISTRY` 且 `modeOf(agent) === 'native'` 时应用；一旦观测到该 Agent 为 `'ptc'`，立刻释放 `toolSearchRestrictDisposer`（保证 PTC 绑定永远完整，支持同程序搜索后直调）。
   - `toolSearchDenied` 只包含「本插件策略判为 deferred 且未 discovered、属于继承层、且未在 `workspace exclude` 里」的工具名。
   - 卸载/HMR 时随 `agentWorkspaceStates` 一并释放。
3. **回退保护**：若步骤 1 实测发现 DSH 0.3 存在未预见的宿主硬限制（例如某内置 `pre-execute` 审批在 `definition === undefined` 时强行弹窗），则**明确不强上 `restrict`**，改为将 `nativeHiding` 拆为分来源结构 `{ project: 'ready', inherited: 'guard-only' }`，并在客户端「工具」页与 MCP 详情页如实提示用户，绝不允许继续伪报 `state: 'ready'`。

---

### A3（P1 阻断）：`toolCandidatesFor` 用 `definitions(undefined)` 破坏作用域/权限/条件工具权威，且导致 0.3 PTC 手册裁剪静默失效

**源码证据：**
- `lib/index.js:65-71`：`toolCandidatesFor(ctx, agent, step)` 读 `toolCatalogFor(ctx).definitions(undefined, step)` + `workspaceConnectionDefinitions(ctx, wsPath)`。
- `D:\sudy\github\deepseek-harness\packages\core\tools\src\agent-tools.ts:28-33`：`AgentToolRegistry.getAll(undefined)` 返回所有已注册条件工具，而 `getAll(agent)` 只返回添加给该 Agent 的子集。
- `lib/tool-search-runtime.js:1079`：`sdkSchemasFor` 复用 `candidateDefinitions(agent, step)`；`lib/tool-search-sdk.js:118`：`trimSdkText` 要求 `render(schemas) === hostText`。只要 Agent 有任何 `workspace exclude`、Preset `restrict`、Preset/Agent 私有工具或 `AgentToolRegistry` 条件工具，两边集合不等 → `premise-mismatch` → **整场 PTC 会话 `tools:sdk` 一字不裁**！

**修复方案（按两代 + 两种模式给出唯一真值）：**
- **0.2.2（Native 与 PTC）**：直接以 `toolCatalogFor(ctx).definitions(agent, step)` 为候选集（A1 去掉 0.2.2 注册扣留后，项目工具已在 `agent` 作用域内，`definitions(agent, step)` 精确包含全局 + Preset + 项目 − `exclude`/restrict − `when:false`）。
- **0.3 PTC**：直接以 `toolCatalogFor(ctx).definitions(agent)` 为候选集（PTC 下不扣留项目注册、不挂 ToolSearch `restrict`，独立目录 scope 的 `NativeToolRegistry.getAll(agent)` 精确等于宿主 `PtcToolRegistry.bindings(agent)`！）。
- **0.3 Native**：
  1. 先取 `toolCatalogFor(ctx).definitions(agent)`（天然遵守宿主/Preset `restrict`、`workspace exclude`、同 scope 遮蔽与 `AgentToolRegistry` 条件工具）；
  2. 并入**仅被本插件自己隐藏的**两批工具：
     - 项目层：`workspaceConnectionDefinitions(ctx, wsPath)` 中当前未注册进 `agent` 的那批（按 `definition.name` 补齐，已存在同名则保留 `agent` 层胜出者）；
     - 继承层（配合 A2）：本插件 `toolSearchDenied` 集合中**仍然存在于宿主有效继承层（`definitions(scopeParentOf(agent))` 且不在 `workspace exclude`）**的那些定义（如果全局工具被移除或被新加入 `exclude`，自动淘汰出 `toolSearchDenied`）。
- **收益**：彻底闭合旧 P1；同时修复 0.3 PTC 在含 `exclude`/Preset/条件工具时的 `premise-mismatch` 问题。

---

### A4（P1）：0.3 策略热更新 / 重装 / 会话恢复与注册集合失步

**源码证据：**
- 策略写入口未触发 `resyncAgentProjections`（及 A2 的 `restrict` 同步）：
  - `lib/index.js:1082-1098` (`updateToolLoadingSettings`)
  - `lib/index.js:1142` (`setWorkspaceToolLoading`)
  - `lib/index.js:799` (`update` 仅翻 `defer`)
  - `lib/index.js:1197-1200` (`updateToolSearchSettings` 重装运行时)
  - `lib/mcp-write-paths.js:89` (`applyProjectDefer`) & `:135` (`applyGlobalDefer`)
- `lib/tool-search-runtime.js:1586-1604`：`isVisibleFor(agent, name)` 与 `deferredWorkFor(agent)` 在 `projectionPort.pending === true` 时同步调用 `stateFor(agent)`，把临时空种子固化为 `restored: true`，导致恢复会话永久丢失历史发现集（与第 840 行注释及第 1424 行 `guard` 的防护自相矛盾）。

**修复方案：**
1. 新增单一同步出口 `resyncAllLiveAgents(ctx)`（内部同步所有存活 Agent 的 `syncSessionProjectTools` 与 0.3 Native 的 `syncToolSearchRestrict`；支持传单个 `agent` 或 `wsPath` 缩小范围）。
2. 在全部 6 处策略写入口与运行时重装成功后调用 `resyncAllLiveAgents(ctx)`。
3. `isVisibleFor` 与 `deferredWorkFor` 严格遵守与 `guard` 同一条不变量：`projectionPort.pending` 为真时不调用 `stateFor(agent)`（`isVisibleFor` 暂按 fail-open 返回 `true` 或不缓存恢复态，并在 `projectionPort.ready.then(() => resyncAllLiveAgents(ctx))` 完成后立刻补齐一次对齐）。

---

### A5（P1）：`ctx.mcpManager`（宿主管辖 MCP）接入半截，存在越权漏拦、屏蔽静默失效与 UI 吞错

**源码证据：**
- `lib/tool-search-config.js:27` (`serverDeferTable`) 与 `lib/workspace-runtime.js:1275` (`denyForExclude`) 只读 `allMcpEntries(ctx)`，无视 `hostMcpServerNames(ctx)`。
  - 后果 1：`lib/tool-loading-view.js:41` 把 `ctx.mcpManager` 的全部工具从全局「工具」页静默丢弃；ToolSearch 无法归属其工具（不能按服务器分组、不能 `+<server>` 搜索）。
  - 后果 2：`lib/index.js:1364` 在项目页把 `mcpManager` 服务器渲染为可点击「屏蔽」的全局行，用户点了写入 `.dsh/mcp.json` 的 `exclude`，UI 显示「已在此项目屏蔽」，但 `denyForExclude` **完全不生成任何 deny 项**——静默失效！
- `lib/index.js:860` (`setDefer`) 在解析 `wsPath` 之前就调 `rejectHostManaged`，导致**项目 MCP 与宿主 `mcpManager` 同名时，合法的项目级 `setDefer` 被误拒**（`HOST_MANAGED_READ_ONLY`）。
- `lib/mcp-import-plan.js:92-104` (`externalConflictNames`) 与 `lib/index.js:696-738` (`installBuiltins`) 未查 `hostMcpServerNames(ctx)`，可绕过 `add()` 的拦截写出冲突 Loader 条目。
- `lib/host-mcp-servers.js:152` 算出了 `hostShadowed`、`lib/index.js:224` 下发了 `host: { available, reason }`，但 `lib/client/*.js` **零处消费**——同类重名被静默隐藏，`mcpManager.list()` 抛错被静默吞成空。
- `lib/host-mcp-servers.js:103-128` 忽略 `view.configured === false`（宿主保留的 cleanup 失败记录）。

**修复方案：**
1. **全局服务器名统一口径**：`knownGlobalMcpNames(ctx)` = `allMcpEntries` ∪ `hostMcpServerNames(ctx)`（区分 `owned` 可写与 `host` 只读）：
   - `denyForExclude` 消费完整全局服务器名，让项目页对宿主管辖 MCP 的「屏蔽」真正生效；同时 `getWorkspaceView` 第 1370 行检查 `restrictError` 是否过期也改用同一来源。
   - `serverDeferTable` / `serverNamesOf` 纳入宿主管辖服务器（`defer: undefined` 跟随策略），使其工具在「工具」页和 ToolSearch 目录正确归属到对应服务器分组；若 0.3 Native 已落地 A2，则用户甚至能在「工具」页对其配置按需加载（改的是本插件的 `toolLoading` 策略，不改宿主连接配置）；MCP 列表行仍保持 `readOnly: true` 不可修改连接/启停。
2. **补齐所有写入口守卫并修正 `setDefer` 作用域**：
   - `setDefer` 先解析 `wsPath`，**仅在 `!wsPath`（全局）时调用 `rejectHostManaged`**。
   - `externalConflictNames`（覆盖 `previewImport` / `importJson` / `previewImportSource` / `importSource`）与 `installBuiltins` 纳入 `hostMcpServerNames(ctx)`，冲突时明确跳过并提示原因。
3. **区分 `mcpManager` 缺席 vs 读取失败，并接入 UI**：
   - `hostMcpServers(ctx)` 返回 `{ available, absent, error, rows }`，区分「旧宿主/精简组合没有 `mcpManager`（正常 `absent: true`）」与「`mcpManager` 存在但 `list()` 抛错（`error` 非空）」。
   - `row.configured = view.configured !== false`；对 `configured === false` 的清理残留行标示「已移除但释放失败」。
   - `lib/client/50-mcp-panels.js` 真实渲染：① 自有行上的 `hostShadowed` 警告徽标/详情说明；② `host.error` 非空时的诊断提示条；③ `configured === false` 状态说明。

---

## 3. 实现细节与边界缺陷（B1–B9）

| ID | 级别 | 位置 | 根因 | 修复方案 |
|---|---|---|---|---|
| **B1** | P1 | `lib/workspace-runtime.js:1416-1446` (`waitForConnectionReady`) | 超时或 `signal.abort` 赢得 `Promise.race` 后，`handle.onChange` 的 `off()` 从不调用 → 监听器泄漏。 | 将 `let off` 提至外层，在 `finally` 中幂等 `try { off?.() } catch {}`，并加 `done` 标记防止迟到回调重入。 |
| **B2** | P1 | `lib/workspace-runtime.js:493-520, 844` (`retireSharedConnection` / `projectConnectionsView`) | `cell.blocked` 置位后未清空 `cell.disposing`，且 `projectConnectionsView` 只看 `cell.disposing` → 阻塞连接永久显示 `state: "disposing"`；`hosted.dispose()` 抛错时跳过 `entry.scoped.dispose()` 导致 scope 泄漏。 | `.finally(() => { cell.disposing = undefined })`；`projectConnectionsView` 在 `cell.blocked` 时返回 `state: "blocked", blockReason: cell.blocked.reason`；`beginDispose` 使用 `try { closeResult = await hosted.dispose() } finally { await entry.scoped.dispose().catch(...) }` 确保不漏 scope（保留原 `hosted.dispose` 异常用于标 blocked）。 |
| **B3** | P1 | `lib/tool-catalog.js:52-67, 173-188` | ① `own()` 在 `state.scopeModule` 未就绪前退回 `localScopeParentOf`，违反跨模块 Symbol 身份不变量；② `toolCatalogFor` 懒创建，导致启动早期 `tools/change` 漏记且首读必然未就绪。 | ① 仅在 `typeof ctx?.loader?.import !== 'function'`（纯单测无 loader 假宿主）时允许 `localScopeParentOf`，有 loader 但 `scopeModule` 未就绪一律返回 `UNSUPPORTED`；② 在 `McpManagerGateway` 构造、`installAgentRuntime`、`installToolSearchRuntime` 装配时主动调用一次 `toolCatalogFor(ctx)` 预热。 |
| **B4** | P2 | `lib/client/50-mcp-panels.js:115` | 列表页 `s.transport === 'http' ? 'HTTP' : 'stdio'` 把宿主管辖行（`transport: '?'`）全部错标成 `stdio`。 | `s.origin === 'host' || s.transport === '?'` 时不渲染 `stdio` 徽标（由紧随其后的「宿主管辖」徽标标识）。 |
| **B5** | P2 | `lib/host-mcp-servers.js:49-56`, `lib/index.js:605` | 宿主管辖错误原因与 `toolListReason` 硬编码中文，英文/俄语界面绕过 `t()` 显示乱语言中文。 | 对应词条加入 `20-locale.js`（EN）与 `15-locale-ru.js`（RU），客户端渲染 `server.toolListReason` / `lastError` 时经 `t()` 翻译（或传结构化 code 由客户端映射），并由 `client-i18n.test.mjs` 守门。 |
| **B6** | P2 | `lib/mcp-connection-fiber.js:58`, `lib/workspace-runtime.js:506, 535, 1435` | 0.2.1 已移除，但仍留 `closeConfirmed: 'unknown'` 放行分支与 0.2.1 注释；0.2.2 上拿不到 `closure()` 会被当 `'unknown'` 放行，削弱 P3 阻塞不变量。 | 核对 0.2.2 `connectionStatusOf(fiber).closure()` 实测契约；`handle` 存在但 `closure()` 无有效 `closeConfirmed: true` 时视为未确认（阻断替换），仅在从未激活注册连接（`undefined`）时视同已关；清理全部 0.2.1 过期注释。 |
| **B7** | P2 | `lib/context-report.js:375-393, 474-499` | 0.3 压缩/重建时写入 `content: []` 的空 `system/message` 替换墓碑，`survivingSystemEntries` 将其算进存活数，导致 `systemItem.count` 偏大。 | 无 `measurement` 重放路径跳过 `chars === 0` 且内容为空数组的替换墓碑（或仅计非空存活节点，若全空则保留 0），补 0.3 压缩重建回归用例。 |
| **B8** | P2 | `lib/client/20-locale.js:1005, 1023` | 模块级 `localeWired` 在 HMR `ctx.effect` 卸载后不复位，同页面重载插件不会重新接线。 | 在 `wireLocale` 的 `ctx.effect` 清理函数中复位 `localeWired = false; localeT = null; localeActive = null;`。 |
| **B9** | P2 | `test/skills-file-ops.test.mjs:1155-1219` + `lib/skills-file-ops.js:628` | 两条上传测试扫描全机 `os.tmpdir()` 的 `dsh-skill-upload-*`，并发跑多套套件互相干扰报假红。 | `importSkill` 支持可选的 `stagingDir`（默认 `tmpdir()`，不进 RPC wire），测试传入各自独立临时根并断言该根归零；消除全机并发串扰同时不弱化清理断言。 |

---

## 4. 发版、外部约束与文档收口（C1–C4）

- **C1（发版渠道）**：**严禁以当前未修复的 `2.0.0` 制品发版**。修完 A1–A5 + B1–B9 并完成双代真机验证后，**推荐先发布 `2.0.0-rc.1`（`--tag next` + GitHub prerelease）**，避免在 DSH 0.2.2/0.3.0 仍处 RC 期时用 `latest` 弹窗干扰停在 0.2.1 的 `1.16.4` 用户；是否升正式 `2.0.0` 上 `latest` 待维护者在验收通过后显式拍板。
- **C2（0.3 客户端 React #185）**：前序已抓到完整宿主栈（`SessionInputShell.publish → store.set → forceStoreRerender`）与启动期 `LocaleRuntime.publish → ShortcutRegistry.refreshLabels` 环，并正确删掉本插件的挂载期 `ensureLocaleWired()`。维持诚实边界（不宣称已消除，不加防抖/`setTimeout` 假补丁），仅顺手补 B8。
- **C3（随包文档与源码注释清理）**：
  - 修正 `docs/design.md` 与 `docs/design.en.md` 中过期的两处矛盾：① 连接状态语义仍写「`dsh-mcp-client` 不暴露状态事件、靠工具数 + fiber 拼」；② 第 164 行错写「0.2.2 用 `ctx.tools.modeFor(agent)`」（与第 168 行自相矛盾）。
  - 清理 `lib/tool-search-{host,adapter,presentation,runtime}.js` 顶部残留的 0.2.1 `modeFor`/`both`/`rc.5 vs rc.1` 过期注释。
  - 同步更新 `lib/whats-new.js` 与 `.github/release-notes/v<version>.md`（如实反映 0.3 Native 隐藏结论与修复内容）。
- **C4（任务文档清理）**：本轮已完成（归档历史 4 份文档、删除过期 `HANDOFF.md`、收敛为 4 份现行文档、修复笔记死链与主树指针）。

---

## 5. 分片实施路线（S1–S5，按依赖顺序执行）

> 纪律：先写失败回归（真入口、不 mock 内部模块），再做最小结构修复；改完 `lib/client/*.js` 必跑 `npm run client:write && npm run client:check`，改 RPC 契约必跑 `npm run contract:write && npm run contract:check`。

| 切片 | 覆盖项 | 核心改动文件 | 必须通过的出口证据 |
|---|---|---|---|
| **S1：双代隐藏边界 + 候选集真值 + 预热** | A1、A3、B3 | `lib/index.js`、`lib/tool-search-runtime.js`、`lib/tool-catalog.js`、`lib/workspace-runtime.js` | **新增两条硬回归**：① **0.2.2 腿**完整网关 + `installAgentRuntime` + `AgentLoop`：Native 与 PTC **首轮**均能搜到并调用按需项目 MCP（修复前两条必红）；② **0.3 腿**：含 `workspace exclude`、Preset `restrict` 与 `AgentToolRegistry` 条件工具的 Native/PTC 测试，验证不泄漏禁止/未添加工具且 **PTC `tools:sdk` 成功裁剪（无 `premise-mismatch`）**。 |
| **S2：0.3 Native 全局/继承工具隐藏 + 策略/恢复同步** | A2、A4 | `lib/workspace-runtime.js`、`lib/tool-search-runtime.js`、`lib/index.js`、`lib/mcp-write-paths.js`、`lib/host-generation.js` | **新增三条硬回归（0.3 腿）**：① Native 全局 MCP 设按需后，步骤 1 `request.tools` 不含它、盲调仍拿 `guard` 自愈提示、`tool_search` 后步骤 2 `request.tools` 出现它并调用成功且不解除 `workspace exclude`；② 运行中切「按需↔常驻」/重装参数立刻同步存活会话；③ `projectionPort.pending` 时调用 `isVisibleFor` 不毒化恢复种子。 |
| **S3：`ctx.mcpManager` 闭环 + UI/i18n** | A5、B4、B5、B8 | `lib/host-mcp-servers.js`、`lib/tool-search-config.js`、`lib/workspace-runtime.js`、`lib/mcp-import-plan.js`、`lib/index.js`、`lib/client/{15,20,50}*.js`、`lib/client.js` | 回归覆盖：宿主管辖 MCP 项目级 `exclude` 真生效；同名项目 `setDefer` 不被误拒；`importJson`/`installBuiltins` 拦截同名冲突；`hostShadowed` 与 `mcpManager.list()` 报错在前端可见；列表不再错标 `stdio`；三语词典全齐；HMR `localeWired` 复位。 |
| **S4：连接生命周期、统计墓碑与测试并发隔离** | B1、B2、B6、B7、B9 | `lib/workspace-runtime.js`、`lib/mcp-connection-fiber.js`、`lib/context-report.js`、`lib/skills-file-ops.js`、`test/skills-file-ops.test.mjs` | 回归覆盖：`waitForConnectionReady` 超时/abort 后 `onChange` 监听数为 0；`retire` 失败后 `cell.disposing === undefined` 且 `projectConnectionsView` 报 `state: "blocked"`；0.3 压缩空系统墓碑不虚增 `count`；`skills-file-ops` 并发两进程跑全绿。 |
| **S5：文档/注释收口、三腿全量矩阵、同制品真机复验** | C1、C3 | `docs/design{,.en}.md`、核心注释、`package.json`（按维护者确认版本）、`lib/whats-new.js`、`.github/release-notes/*` | ① `contract:check` + `client:check` + 本地 `npm test` 0 fail；② `host-matrix.mjs` 三腿（`0.2.2-rc.4` / `0.2.2-rc.5` / `0.3.0-rc.1`）全 0 fail；③ 同一 `.tgz` 装进 0.2.2 与 0.3 两个隔离 `dsh web` profile，**实跑 4 种组合（0.2.2 Native / 0.2.2 PTC / 0.3 Native / 0.3 PTC）首轮即命中按需项目 MCP + 全局 MCP**，附真实请求/日志/浏览器证据。**停在未提交可审核工作树，不提交、不推送、不发版。** |

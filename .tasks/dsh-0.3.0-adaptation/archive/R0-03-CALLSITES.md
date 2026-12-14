# R0-03 宿主代次调用点地图（只读分析）

分析对象：`D:\sudy\github\dsh-toolbox-ui-0.3`（分支 `feat/dsh-0.3-adaptation`，HEAD `6efefa2`，version 1.16.4）。
用途：为"两个薄宿主实现 + 共用业务"提供职责 → 符号 → 文件:行号 → 需要宿主提供什么 的对位表。
本文**没有改任何源码**，只写这一个文件。

代次口径：

| 简称 | 实物 | 位置 |
| --- | --- | --- |
| **0.3** | DSH `0.3.0-rc.1`（cordis 4.2.0 / loader 1.2.0） | `node_modules/@deepseek-ai/*`（含 `src/*.ts`）、`lib/types/*.d.ts` |
| **0.2** | DSH `0.2.2-rc.5`（cordis 4.1.0 / loader 1.1.0） | `.tmp-review/dsh-russian-research-20261213-0050/matrix-final-0.2.2-rc.5/{lib,node_modules}` |
| 0.2.1 | 只说形状（`presentAs`/`modeFor`/`sdkSchemas`），**未核实物** | — |

---

## 0. 快照与读法（先读这一节）

### 0.1 行号锚定的快照

分析期间工作树**正在被并行修改**（同一 fs，别的会话在落"两薄实现"）。本文所有行号锚定下表这一份内容，改动后请按"符号"列 grep 重定位，不要按行号盲改。

| 文件 | 字节 | mtime | sha256(前16) |
| --- | ---: | --- | --- |
| `lib/host-generation.js` | 7056 | 21:15:44 | `2DA318DA08752A72` |
| `lib/mcp-connection-host.js` | 5985 | 21:11:44 | `C0F4E99D43E146F6` |
| `lib/tool-search-sdk.js` | 6353 | 21:13:30 | `70957E6D46523006` |
| `lib/tool-search-runtime.js` | 92175 | 21:14:25 | `719404FBA85D59F1` |
| `lib/tool-search-presentation.js` | 8374 | 18:09:22 | `9F619EF7C1292051` |
| `lib/tool-search-adapter.js` | 1987 | 17:41:55 | `570D3F72CF96470C` |
| `lib/tool-catalog.js` | 8543 | 16:59:12 | `D7D915CC96791CB9` |
| `lib/workspace-runtime.js` | 94281 | 18:49:11 | `E144FC373732F060` |
| `lib/index.js` | 120640 | 18:49:11 | `F50BDCEF5ADDBB0D` |
| `lib/mcp-rows.js` | 11689 | 18:22:12 | `E02F684E31EC457B` |
| `lib/host-mcp-servers.js` | 7762 | 18:23:20 | `991662B1DCDA5527` |
| `lib/tool-search-host.js` | 5914 | 17:04:06 | `1FB6B706E6C1EE0D` |

### 0.2 分析期间的现场漂移（会影响本文结论的部分）

| 时间 | 变化 | 对本任务的含义 |
| --- | --- | --- |
| 21:09（起始） | `mcp-connection-host.js:13` = `import { McpClientHost } from "@deepseek-ai/dsh-mcp-client"`；`tool-search-sdk.js:13` = `import * as localPtc from '@deepseek-ai/dsh-tool-registry-ptc'` | 即任务里提到的两处"共用文件顶层 import 0.3-only 值" |
| 21:11:00 | **新增** `lib/host-generation.js`（151 行）：`HOST_GENERATION` / `TOOLS_SHAPE` / `detectToolsShape` / `requireHostGeneration` / `ptcRendererModules` | 代次识别有了落点；不再是"散落探测" |
| 21:11:44 | `mcp-connection-host.js` 去掉静态 Host 导入，改为 `HostClass` **注入**（:33），注释指向一个**尚不存在**的 `mcp-connection-fiber.js`（0.2 侧实现，实测 `Test-Path` = False） | 该函数现在是代次中立的薄壳，但缺 0.2 实现文件 |
| 21:13:30 | `tool-search-sdk.js` 去掉静态 PTC 包导入，改为 `ptcRendererModules(shape)` + `ctx.loader.import`；仅在 0.3 形状下保留 `import('@deepseek-ai/dsh-tool-registry-ptc')` 兜底（:59） | PTC 渲染器已是双代懒解析 |
| 21:14:25 | `tool-search-runtime.js` 接入 `requireHostGeneration`（:751）与 `createSdkRenderer(ctx,{shape})`（:763），`capabilities()` 的 `generation` 改读真实判定（:1444），SDK 裁剪显式下发 `language`（:1044） | 步骤/PTC 两条边界已开始收口 |

> 结论先行：**任务里"已知两处 0.3-only 顶层静态 import"在本文快照中已经不存在**；但 0.3-only 的**值/成员**仍硬写在共用文件里（见 §3.3，`workspace-runtime.js:242` 是新的头号残留）。若你的依据是 21:09 之前的树，以 §3.3 为准而不是以"第 13 行"为准。

---

## 1. 静态导入面（`lib/**` 全部 `@deepseek-ai/*` 与动态 import）

### 1.1 静态 `import`

`lib/client.js` 与 `lib/client/*.js` **没有**任何 `@deepseek-ai/*` 静态导入（浏览器侧只出现包名字符串，见 §1.4）。

| 文件:行 | 符号 | 包 | 两代结论 | 依据 / 备注 |
| --- | --- | --- | --- | --- |
| `index.js:4` | `TypertRemoteService` | `dsh-typert-protocol` | **两代都有** | 0.2 与 0.3 的 `lib/index.js` 导出表都含该名 |
| `index.js:22`、`host-runtime.js:1`、`mcp-projection.js:12` | `interpolate` | `cordis-plugin-loader` | **两代都有** | loader 1.2.0 / 1.1.0 都导出 `interpolate`（语义差异未逐条比对） |
| `index.js:23`、`workspace-runtime.js:4`、`patch-store.js:16`、`skills-file-ops.js:16` | `withFileLock, writeFileAtomic` | `dsh-atomic-write` | **两代都有** | 0.3 多导出 `FileLockError`，本插件未用 |
| `remote-wiring.js:18` | `Remote` | `dsh-typert-protocol` | **两代都有** | 同上 |
| `host-runtime.js:2` | `resolveDshHome, resolveAgentsHome` | `dsh-home-paths` | **两代都有** | 两代导出表一致 |
| `tool-catalog.js:23` | `scopeParentOf` | `dsh-scope` | **两代都有** | 0.2 `dsh-scope` 导出 `{createScope, scopeOf, scopeParentOf, scopeChainOf, carrierKeyOf, isScopeCarrier, scopeTarget, …}`；**但 scope key 是模块实例私有 symbol，必须用宿主那一份**（见 §3.3 风险 R-2） |
| `tool-catalog.js:24` | `projectToolSchema` | `dsh-tools` | **两代都有** | 0.2 `dsh-tools` 运行期导出表含 `projectToolSchema`（已核 0.2 `lib/index.js` `export {…, projectToolSchema, …}`） |
| ~~`mcp-connection-host.js:13`~~ | ~~`McpClientHost`~~ | ~~`dsh-mcp-client`~~ | **仅 0.3**（**已移除**） | 0.2 `dsh-mcp-client` 导出 `{Config, apply, inject, name, probeServer, connectionStatusOf, createMcpToolDefinition, assertTemplateSyntax, resolveReconnectPolicy}`，**无** `McpClientHost` → 静态 named import 在 0.2 是**链接期 SyntaxError** |
| ~~`tool-search-sdk.js:13`~~ | ~~`* as localPtc`~~ | ~~`dsh-tool-registry-ptc`~~ | **仅 0.3**（**已移除**） | 0.2 没有这个**包**（对应 `dsh-tool-executor-ptc`）→ 静态 import 在 0.2 是**解析期 MODULE_NOT_FOUND** |

### 1.2 动态 `import()` / `loader.import()`（代次相关）

| 文件:行 | 形态 | 解析的是什么 | 两代结论 |
| --- | --- | --- | --- |
| `tool-catalog.js:82` → `:190` | `ctx.loader.import("@deepseek-ai/dsh-scope")` | 宿主那份 scope 模块（`createScope/scopeOf/scopeParentOf`） | **两代都有** |
| `tool-catalog.js:83` → `:190` | `ctx.loader.import("@deepseek-ai/dsh-tools/pipeline")` | 取 `pipeline.NativeToolRegistry`（`:89`） | 子路径**两代都有**，但 **`NativeToolRegistry` 仅 0.3**：0.2 `pipeline.js` 只导出 `{ToolExecutionPipeline, executeToolBatch, toolErrorMessage}` |
| `workspace-runtime.js:187` | `ctx.loader.import("@deepseek-ai/dsh-scope")` | 同一份带缓存的 scope 模块 | **两代都有** |
| `workspace-runtime.js:238`、`:249` | `ctx.loader.import(mcpUrl/toolsUrl/peerUrls)` | 按 `resolveHostModule` 得到的**绝对 URL** 加载宿主模块 | **两代都有**（包名同） |
| `workspace-runtime.js:262` | `ctx.loader.import(MCP_NAME)` | `@deepseek-ai/dsh-mcp-client` | 包名两代都有；**其中的 `McpClientHost` 仅 0.3**（`:242` 取值） |
| `host-generation.js:135-142` | 返回**包名数组**，由 `tool-search-sdk.js:41` 逐个 `loader.import` | 0.3→`dsh-tool-registry-ptc`；0.2.2→`dsh-tool-executor-ptc`；0.2.1→`dsh-tools` 包根 | **按代次分支**（正确落点） |
| `tool-search-sdk.js:41` | `ctx.loader.import(name)` | 宿主那份 `renderToolsSdk`/`jsonSchemaToTs` | **两代都有，包不同** |
| `tool-search-sdk.js:59` | `import('@deepseek-ai/dsh-tool-registry-ptc')`（裸字面量） | loader 缺席时的 0.3 兜底 | **仅 0.3**（已用 `shape === REGISTRY` 守卫，不会在 0.2 执行） |
| `profile-composition.js:57`、`:60` | `loader.import(API_PACKAGE)` / `import(API_PACKAGE)`；`API_PACKAGE='@deepseek-ai/dsh-app-boot'`（`:26`） | 宿主 `dsh-app-boot` 入口 | **两代都有** |

### 1.3 「间接代次事实」：包名字符串常量（不是 import，但同样绑代次）

| 文件:行 | 常量 | 值 | 说明 |
| --- | --- | --- | --- |
| `tool-catalog.js:27-29` | `SCOPE_MODULE` / `TOOLS_MODULE` / `PIPELINE_MODULE` | `dsh-scope` / `dsh-tools` / `dsh-tools/pipeline` | 子路径稳定，成员不稳（见 §1.2） |
| `mcp-config.js:12`、`mcp-registry.js:6` | `MCP_PLUGIN_NAME` / `MCP_NAME` | `@deepseek-ai/dsh-mcp-client` | 两代同名 |
| `host-runtime.js:39` | 字面量 | `@deepseek-ai/dsh-skill-filesystem` / `moduleNamespace?.name === 'skill-filesystem'` | 依赖 loader entry 的 `moduleNamespace`（弱私有面） |
| `update-hint.js:63` | `startsWith("@deepseek-ai/")` | 宿主 scope 判定 | 两代一致 |

### 1.4 client 侧

`lib/client/15-locale-ru.js:99`、`lib/client/20-locale.js:121,962`、`lib/client/70-shell.js:136,1487`、`lib/client/90-contribution.js:281` 只出现**包名字符串**（文案/注释），无 import → 客户端不是代次边界。

---

## 2. 六类职责的调用点

### 2.1 目录与 schema 投影

| 动作 | 符号 | 文件:行 | 从宿主取的到底是什么 |
| --- | --- | --- | --- |
| 目录入口（每 app root 一份） | `toolCatalogFor` | `tool-catalog.js:45-60` | `rootContextOf(ctx)` 作键；`ctx.effect` 做卸载归属（`:53-57`） |
| 变更计数 | `ctx.on("tools/change")` | `tool-catalog.js:78` | 只当 revision 计数，**不解析载荷**（载荷本身没有信息） |
| 建目录 scope | `createScope`（宿主 dsh-scope） | `tool-catalog.js:82,88,99` | scope key = 模块实例私有 symbol |
| 建目录 registry | `new NativeToolRegistry()`（0.3 pipeline） | `tool-catalog.js:83,89,100` | 0.3-only 运行时类 |
| 注入注册集合 | `scope.ctx.tools.setRoot(registry)` | `tool-catalog.js:102` | 宿主的 `setRoot` 把 `ctx.tools` 注册集合作为 inclusion 交给 root |
| 目录就绪/降级 | `state.ready` / `state.degraded` | `tool-catalog.js:108-113` | 宿主 loader 或 pipeline 不可用 → degraded，不伪装空目录 |
| 定义读取 | `definitions(viewer)` | `tool-catalog.js:115-121` | 正常走 registry；退回 `ctx.get("tools").getAll(viewer)`（`:117`）——**0.2 没有 `getAll`，此处会返回 `[]`** |
| 归属差分 | `own(scopeKey)` | `tool-catalog.js:126-131` | `scopeParentOf(scopeKey)`（宿主那份）+ 两次可见集合差分 |
| lossless 投影 | `projectToolSchema(def, true)` | `tool-catalog.js:137-144` | 宿主导出函数；malformed 抛错并记账（`:141`） |
| scope key 读取 | `scopeOf(context)` | `tool-catalog.js:167` | 宿主那份 `scopeOf`；未就绪返回 undefined |
| 模块解析 | `importHostModule` | `tool-catalog.js:186-194` | 只要 `ctx.loader.import` |
| 项目连接自己的工具 | `workspaceConnectionDefinitions` | `workspace-runtime.js:652-663` | 遍历共享连接桶，`catalog.own(entry.scopeKey)`（`:660`） |
| 全局可见快照 | `globalToolSchemas` | `workspace-runtime.js:1161-1170` | `catalog.schemas(undefined)` + revision 缓存 |
| 工具清单 | `toolInventoryOf` | `workspace-runtime.js:1171-1179` | 上面那份 schema 数组交给纯函数 `mcp-registry.toolInventory`（`mcp-registry.js:30-49`） |
| 候选集（策略输入） | `toolCandidatesFor` | `index.js:109-115` | 全局 `definitions(undefined)` ∪ 本项目 `workspaceConnectionDefinitions` |
| 面板枚举 | `collectAvailableTools` | `index.js:952-989` | `globalToolSchemas`（`:969`）+ 每条 loader entry 的 `entry.fiber.ctx` 作用域（`:974`，**私有面**）+ 每个存活 agent（`:984`） |
| RPC 工具清单 | `tools(payload)` | `index.js:675-690` | 项目：`workspaceToolSchemas`（`:683,689`）；全局：`toolInventoryOf`（`:685`） |
| 宿主管辖行工具数 | `hostMcpServers` | `host-mcp-servers.js:66-130`（`:96` 用 `catalog.definitions(undefined)`） | `ctx.get('mcpManager').list()`（`:69,85`）+ 唯一归属计数 |

### 2.2 步骤与准入

| 动作 | 符号 | 文件:行 | 从宿主取的到底是什么 |
| --- | --- | --- | --- |
| 装配期代次判定 | `requireHostGeneration(ctx)` | `tool-search-runtime.js:751`（实现 `host-generation.js:119-125`） | tools 服务的**能力集合**（`getAll+setRoot` / `definitions+resolve+schemas` / `presentAs|modeFor|sdkSchemas`），未知即抛错 |
| 模式判定（有步骤） | `modeOf(scope, declarations)` | `tool-search-runtime.js:884-898` | `ToolStep.declarations`：含 `run_code` ⇒ `ptc`，否则 `native` |
| 模式判定（无步骤） | 同上 `:893` | `tool-search-runtime.js:893` | `ctx.tools.getAll(scope)` 的形状（0.3-only 读法） |
| 声明→模式 | `modeOfStep(declarations)` | `tool-search-host.js:105-108` | 只认 `declarations` 里的名字，`RUN_CODE_TOOL`（`:93`） |
| 视图取数 | `viewFor(agent, declarations)` | `tool-search-runtime.js:910-938` | 优先 `resolved.candidatesFor(agent)`（`:914-916`），否则 `toolCatalogFor(ctx).definitions(agent)` |
| guard 的准入 | `execution.toolStep?.declarations` | `tool-search-runtime.js:1338` | `ToolExecution.toolStep`（0.3 `dsh-tools/src/contracts.ts:267`） |
| 组装上下文里的步骤 | `context.toolStep` | `tool-search-runtime.js:1400`（同 `:1365-1368`、`:1412,1417`） | `AssembleContext.toolStep`（0.3 由 `dsh-tools/src/index.ts:20-24` 做模块增强；0.2 是 `toolSet?: ResolvedToolSet`） |
| 步骤级一次性事实 | `hostPresentedSteps`（`WeakMap<toolStep,…>`） | `tool-search-runtime.js:1133-1136` | 以宿主步骤对象作键，跨 assemble↔guard 传"本步是否还该声称延迟生效"（`:1337`） |
| 工具代次 | `toolsGenerationOf(ctx)` | `workspace-runtime.js:1143-1147` | `HostState.generation.active` + `epoch`；无订阅时返回 `undefined`＝不可信 |
| 代次推进 | `noteToolsChanged` | `workspace-runtime.js:1279-1295`（订阅在 `:1493`） | `tools/change` 无载荷 → 合并成一轮重算 |
| 装配接线 | `toolsGeneration` thunk | `index.js:128` | 把上面那份代次交给视图 revision |

### 2.3 Native 呈现同步（隐藏 / 恢复 / guard）

| 动作 | 符号 | 文件:行 | 从宿主取的到底是什么 |
| --- | --- | --- | --- |
| 提示词接入点 | `installPresentationPort` | `tool-search-adapter.js:19-41`（`:23` waterfall，`:32` `{prepend:true}`） | 只拿 `system-prompt/assemble` 的 `(assembly, context, next)`；`:25` 要求 `context.agent` |
| 组装投影 | `presentAssembly` | `tool-search-presentation.js:95-137` | `assembly.sections`（`:101`）；`:99` 强制 `catalogOrder` 为有限数；`:100` `mode==='both'` 原样放行（0.2-only 模式）；`:111` 清引导段；`:118,121` 追加段（`order` 必填）；`:125-134` 仅 ptc 裁 `tools:sdk` |
| 待展示集合 | `deferredOf` / `visibleTools` / `maskSection` | `tool-search-presentation.js:46-52,62-64,72-75` | 纯函数，无宿主 |
| 隐藏判据（native 声明=注册集合） | `isVisibleFor(agent,name)` | `tool-search-runtime.js:1497-1506` | 只用策略视图 + 发现集；PTC 恒 `true`（隐藏只发生在 SDK 文本） |
| 可见性钩子登记 | `setToolVisibility(ctx, fn)` | `workspace-runtime.js:639-641` | 写进 `HostState.toolVisibility`，供投影层读 |
| 投影时过滤 | `syncSessionProjectTools` | `workspace-runtime.js:589-636`（判据 `:604-605`，注册 `:619`） | `agentCtx.tools.register(def)`：0.3 的原生"声明"就是注册集合 |
| 发现后立即对齐 | `resyncAgentProjections` | `workspace-runtime.js:644-648` | 被 `index.js:131` 的 `onDiscoveryCommitted` 调用 |
| 接线 | `setToolVisibility(...)` | `index.js:576` | 闭包读最新的 `toolSearchRuntime` |
| guard | `ctx.tools.guard(...)` | `tool-search-runtime.js:1333-1345` | 同步裁决；`:1337` 依 `hostPresentedSteps`；`:1344` `guardDecision` |
| 搜索工具注册 | `ctx.tools.register(searchTool)` | `tool-search-runtime.js:1331` | 注册即"常驻声明" |

### 2.4 PTC SDK

| 动作 | 符号 | 文件:行 | 从宿主取的到底是什么 |
| --- | --- | --- | --- |
| 代次 → 渲染器包名 | `ptcRendererModules(shape)` | `host-generation.js:135-142` | 0.3 `dsh-tool-registry-ptc`；0.2.2 `dsh-tool-executor-ptc`；0.2.1 再退 `dsh-tools` 包根 |
| 渲染器解析 | `createSdkRenderer(ctx,{shape})` | `tool-search-sdk.js:26-69`（`:41` loader 解析，`:59` 0.3 兜底） | 宿主那份 `renderToolsSdk` / `renderToolsSdkPy` / `jsonSchemaToTs` / `jsonSchemaToPy` |
| 渲染/取型 | `render` / `typeOf`（带 `language`） | `tool-search-sdk.js:71-85` | 语言由调用方按宿主 PTC 运行时给，模块不假设 TS |
| 装配期创建 | `const sdk = createSdkRenderer(ctx,{shape: host.shape})` | `tool-search-runtime.js:763` | 形状来自一次性判定 |
| 绑定集合 | `sdkSchemasFor(agent, view)` | `tool-search-runtime.js:992-1014` | 候选集去掉 `run_code`，**不是** `getAll()`（PTC root 只给 `run_code`） |
| 剪手册 | `trimSdkSections` | `tool-search-runtime.js:1028-1061` | 段名 `tools:sdk`（`:73`）+ `ctx.get('ptcRuntime')`（`:1032`）+ `programFormat`（`:1041`）+ `language`（`:1044`） |
| 纯判定 | `trimSdkText` | `tool-search-sdk.js:113-125` | 前提自检 `render(全集)===宿主原文` |
| 结果签名 | `signatureSource` | `tool-search-runtime.js:1071-1093` | `ptcRuntime.language`（`:1072-1073`）、`output.schema`；Python 走 `-> T`（`:1089-1091`） |
| 能力上报 | `capabilities().ptcSdk/signatures` | `tool-search-runtime.js:1438-1456`（`ptcRuntime` 在 `:1440`） | 语言/程序格式/渲染器状态分项报，不写 `supported:true` |

### 2.5 MCP 生命周期

| 动作 | 符号 | 文件:行 | 从宿主取的到底是什么 |
| --- | --- | --- | --- |
| 挂载 Host（薄壳） | `createHostedConnection({HostClass,…})` | `mcp-connection-host.js:33-51` | `HostClass` 由代次实现注入（`:33-34`）；`ctx.isolate('mcpClientHost', label)`（`:39`）；`host.validate()`（`:42`）/`host.mount()`（`:43`）→ `{ready, dispose}`（`:44-50`） |
| 状态词表换算 | `phaseCodeOf(state)` | `mcp-connection-host.js:63-74` | `McpConnectionStatus.state` → fiber 代号（0/1/2/3/4） |
| 状态句柄归一 | `connectionStatusOf(handle)` | `mcp-connection-host.js:85-109` | `handle.current()`（`:89`）→ `{state,connected,phase,lastError,reason,toolCount,attempt}` |
| loader 身份 API 版本 | `resolveHostModule` | `workspace-runtime.js:221-228` | `ctx.loader.internal.version` 的 `v1`/`v2` 两套解析签名 |
| 连接身份校验 | `prepareConnectionContext` | `workspace-runtime.js:230-259` | `scopeMod.scopeOf(connectionCtx)`（`:232,251-252`）；`resolvedMcp.McpClientHost`（`:242`，**0.3-only**）；tools 服务构造器（`:246`）；必要时 `mcpScope.createScope`（`:256`） |
| 建连接 | `createSharedConnection` | `workspace-runtime.js:261-309` | `createScope`（`:266`）、`createHostedConnection`（`:279-285`）、entry 带 `statusHandle`（`:295`）、`hosted.ready` 落到状态句柄（`:299-306`） |
| 释放 | `retireSharedConnection` | `workspace-runtime.js:427-449` | `entry.scoped.dispose()`（`:437`）→ `disposing` 占位（`:445`）→ 返回 promise（`:448`）；**关闭结果未消费**（P3） |
| 空转回收 | `releaseSharedConnection` / `armIdleRetire` | `workspace-runtime.js:419-424` / `403-416` | 纯插件策略（refs 计数 + 计时器） |
| 拿引用 | `acquireSharedConnection` | `workspace-runtime.js:355-382` | 纯插件状态机（`pending`/`disposing` 串行化） |
| 终态判定 | `isDeadConnection` | `workspace-runtime.js:335-345` | `entryIsActive`（`:336`）+ `hadTools`（`:337`）+ 年龄（`:338`）+ 读取结果（`:343-344`） |
| 激活判定（连接） | `entryIsActive` / `entryConnection` | `workspace-runtime.js:113-119` / `122-124` | **只读状态句柄**（`current().state ∈ connected/failed/closed`） |
| 激活判定（loader 条目） | `loaderEntryActive` | `workspace-runtime.js:135-137` | `entry.fiber.state === 2`（**私有面**，见 §7） |
| 就绪等待 | `waitForConnectionReady` | `workspace-runtime.js:1306-1326`（race 在 `:1321`） | 只等 `entry.ready`（= 激活完成），**不听 `statusHandle.onChange`**（P5） |
| 面板状态 | `workspaceConnectionStatus` | `workspace-runtime.js:710-727` | `phaseCodeOf(state)`（`:720`）+ 原始 `connectionState`（`:723`）+ schema 读取（`:714`） |
| 跨连接诊断 | `projectConnectionsView` | `workspace-runtime.js:738-782`（`:770,773`） | 同上映射 + refs/idle/configStale |
| 连接工具视图 | `readConnectionTools` | `workspace-runtime.js:839-866` | 代次哨兵 `ctx.tools.get(name, scope)`（`:850`）+ `catalog.own(scopeKey)`（`:872`） |
| 行状态映射 | `PHASE_TEXT` / `summarize` / `summarizeWorkspaceRow` | `mcp-rows.js:17` / `:28-58`（`:31`） / `:66-110`（`:78,93`） | 全局行读 `entry.fiber.state`；项目行读 `conn.fiberState`（**同一套代号**，来源不同） |
| 状态终判 | `deriveMcpPhase` | `mcp-observability.js:81-91` | 工具数 + phase 词表；纯函数 |
| 宿主管辖只读源 | `hostMcpServers` | `host-mcp-servers.js:66-130` | `ctx.get('mcpManager').list()`（`:69,73-85`）、`status.state/reason/toolCount`；缺席即 `available:false`（`:80-81`）；写操作守卫 `rejectHostManaged`（`:162-169`） |
| 会话挂载点 | `installAgentRuntime` | `workspace-runtime.js:1425-1501` | `agent/created`（`:1477`）串行监听、`tools/change`（`:1493`）、`ctx.effect`（`:1474`） |

### 2.6 提示词提交（sections / complete）

| 动作 | 符号 | 文件:行 | 从宿主取的到底是什么 |
| --- | --- | --- | --- |
| 唯一提交入口 | `ctx.on('system-prompt/assemble', …, {prepend:true})` | `tool-search-adapter.js:23-32` | waterfall 的 `(assembly, context, next)`；`:24` 先 `await next()` 再投影 |
| 失败边界 | `try/catch → onDiagnostic('PRESENTATION_THREW')` | `tool-search-adapter.js:26-31` | 投影永远不否决组装 |
| 段序常量 | `GUIDANCE/CAPABILITY/CATALOG_SECTION_ORDER` | `tool-search-runtime.js:703,706,707`（段名 `:709,711`；`promptSection` `:713`） | 0.3 必填 `order`（`tool-search-presentation.js:99,118-121`） |
| 引导段注册 | `systemPrompt.section(guidanceSection)` | `tool-search-runtime.js:1350-1352` → `:1353-1357` | 必须**注册**进宿主提示词才会进入 `systemUpdates`（事后改数组无效） |
| complete 权威的探针 | "引导段是否还在" | `tool-search-runtime.js:1406-1414` | 0.3：`complete` 段在 waterfall 之后被宿主**恢复**为唯一段（`dsh-system-prompt/src/index.ts:35-37,689-692`）⇒ 我们只能观测"自己的段没了"，并如实降级（`:1409,1412`） |
| 投影落地 | `presentAssembly` | `tool-search-presentation.js:95-137` | 只改 `sections`；`:136` 返回新 assembly，未改动时返回**原引用**（`:135`） |

---

## 3. 共用 vs 代次专有

### 3.1 逐职责切分

| 职责 | 同代次无关（可留共用） | 必须换实现（代次专有） |
| --- | --- | --- |
| **目录与 schema 投影** | 缓存/revision（`tool-catalog.js:74-78,169-175`）、归属差分的**算法**（`:123-131`）、lossless 投影调用（`:137-144`）、`toolInventory` 归属规则（`mcp-registry.js:30-49`）、`toolCandidatesFor` 合并（`index.js:109-115`） | 目录**怎么读**：0.3 = 独立 scope + `setRoot(NativeToolRegistry)`（`tool-catalog.js:81-113`）；0.2 = `tools.definitions(scope[,toolSet])`／`tools.schemas(scope)`（0.2 `workspace-runtime.js:799-805,833,869,1104,1126`）。`getAll`、`setRoot`、`NativeToolRegistry`、`scopeParentOf` 的**实例身份**都是 0.3 侧 |
| **步骤与准入** | 全部策略：`guardDecision`（`tool-search-runtime.js:300`）、revision 指纹（`:343`）、视图构建（`:371`）、目录/文案（`:632,952-985`）、`modeOfStep` 的**判定规则**（`tool-search-host.js:105-108`） | **不透明步骤句柄**：0.3 `ToolStep`（`getAll` 捕获、`declarations`、`declares()` 身份比较；`dsh-tools/src/step.ts:15-47`）；0.2 `ResolvedToolSet`（`resolve()` 产出、`view(agent)`、`declarations`）——`tool-search-runtime.js:884-898,1338,1400` 目前只认 0.3 形状；0.2 对照 `matrix-final …/tool-search-runtime.js:934,1407,1226` |
| **Native 呈现同步** | `deferredOf/visibleTools/maskSection`（`tool-search-presentation.js:46-75`）、sections 追加与顺序（`:112-123`）、`isVisibleFor` 的策略部分（`tool-search-runtime.js:1497-1506`）、发现后对齐时机（`index.js:131`） | 接入点：0.3 只有 `system-prompt/assemble` waterfall 且**改 `tools` 无效**（`tool-search-adapter.js:1-11,23-32`）；0.2 有"legacy waterfall 能改 tools"与"modern 需装饰 assemble 返回"两条路（0.2 树 `lib/tool-search-adapter.js:28` 的 `CORDIS_ORIGINAL`、`:45-56` 的 `detectToolsGeneration`）。真正让"未发现=未注册"生效的是 `agentCtx.tools.register`（`workspace-runtime.js:619`）——0.2 的等价物是 restrict/呈现，不是注册集合 |
| **PTC SDK** | `trimSdkText`（`tool-search-sdk.js:113-125`）、`sdkSchemasFor` 的取数口径（`runtime:992-1014`）、签名文案（`runtime:1084-1092`）、语言选择（`:71-85`） | 渲染器**包与导出名**（`host-generation.js:135-142`）、语言集合（0.3 仅 TS；0.2 有 Py）、绑定来源（0.3 用标准 PTC root 的 `bindings`，`run_code` 是唯一声明） |
| **MCP 生命周期** | 共享池/引用/空闲/串行化（`workspace-runtime.js:355-382,403-424,455-481,484-534`）、行状态词表与 `deriveMcpPhase`（`mcp-rows.js:17,53,93`；`mcp-observability.js:81-91`）、诊断表与视图（`workspace-runtime.js:99-108,986-1035,738-782`）、宿主 manager 只读（`host-mcp-servers.js`） | **挂载与状态源**：0.3 = `McpClientHost`（`mcp-connection-host.js:33-51`）+ `statusHandle.current()/onChange()/closure()`；0.2 = `connectionCtx.plugin({apply, inject, name, Config}, config)`（0.2 `workspace-runtime.js:249`）+ `fiber.state`（0.2 `:113,652,699`）。`phaseCodeOf` 是两者的**归一化点**，`connectionStatusOf` 目前只吃 0.3 句柄 |
| **提示词提交** | 段文本、段名、顺序、去重/预算、`complete` 的观测与降级（`runtime:1406-1414`）、"投影不许否决组装"（`adapter:26-31`） | **提交时机**：0.3 waterfall 只给 sections 且 `complete` 由宿主恢复；0.2 的 legacy/modern 两条接入路径（见上）。0.2 若走装饰桥，需要 `Symbol.for('cordis.original')` 与 descriptor 保存/恢复——0.3 不需要 |

### 3.2 「共用文件顶层 import 0.3-only 值」的现状

| 位置 | 现状 | 证据 |
| --- | --- | --- |
| `mcp-connection-host.js`（原 `:13`） | **已清**：无 `@deepseek-ai` import，`HostClass` 由参数注入（`:33`） | 本文快照文件头 `:14-17` 注释 + 全文无 import 行（§1.1 扫描结果） |
| `tool-search-sdk.js`（原 `:13`） | **已清**：只 `import './host-generation.js'`（`:17`） | 同上 |
| `tool-catalog.js:24` `dsh-tools` 的 `projectToolSchema` | 不是 0.3-only（0.2 也导出），**但**它是"包根同名、成员语义可能漂移"的静态依赖 | 0.2 `dsh-tools/lib/index.js` 导出表 |
| `tool-catalog.js:23` `dsh-scope` 的 `scopeParentOf` | 两代都有，**但**在 0.2 上拿到的是**本包依赖那份**（`:127` 的 `?? scopeParentOf`）⇒ 与宿主 scope key 不同源时静默错判 | `tool-catalog.js:20-21` 注释自述；`:127` 兜底 |
| `lib/**` 其余静态 import | 全部两代可加载（§1.1） | — |

### 3.3 仍然存在的「隐式 0.3 依赖」（按危险度）

| # | 位置 | 依赖什么 | 在 0.2 上的表现 |
| --- | --- | --- | --- |
| D-1 | `workspace-runtime.js:242`（`resolvedMcp.McpClientHost`）+ `:243` 的 mismatch 抛错 | 0.3 才有 Host 类 | 项目 MCP **整条路径抛错**（"MCP host" mismatch）。这是当前最关键残留：静态 import 拔掉了，断言还在 |
| D-2 | `tool-catalog.js:83,89`（`pipeline.NativeToolRegistry`） | 0.3-only 运行时类 | `degraded=true`（`:90-93`），随后 `definitions()` 退 `ctx.get('tools').getAll()`（`:117`）——0.2 **没有 `getAll`** ⇒ 返回 `[]` ⇒ 目录空、面板"0 工具"（P1 的放大形态） |
| D-3 | `tool-search-runtime.js:893`（`ctx.tools.getAll(scope)`） | 0.3-only 读法 | `modeOf` 走 catch 恒返 `'native'`（`:895-897`）⇒ 0.2 的 PTC 会话被判成 native（`isVisibleFor` 会去隐藏工具、SDK 不裁） |
| D-4 | `tool-search-runtime.js:1400`（`context.toolStep`） | 0.2 的组装上下文给的是 `toolSet` | `toolStep` 恒 undefined ⇒ `modeOf` 退 remembered/形状推断；`hostPresentedSteps` 永远不写（`:1412,1417` 的守卫失效）⇒ "complete 段丢掉引导"这件事在 0.2 上**无法被观测到** |
| D-5 | `workspace-runtime.js:295,299-306,720,723`（`statusHandle`） | 0.3 状态句柄 | 无句柄 ⇒ `connectionStatusOf` 恒 `unknown` ⇒ `entryIsActive` 恒 false（`:117-118`）⇒ `isDeadConnection` 永不成立（`:336`）、`scopeVerdict` 永不结算（`:912`） |
| D-6 | `tool-search-runtime.js:1522`（`generation: '0.3'` 字面量） | 硬编码代次 | `capabilities()` 已改读 `host.generation`（`:1444`），但运行时对象自身的 `generation` 仍撒谎 |
| D-7 | `tool-catalog.js:127`（本包 `scopeParentOf` 兜底） | 模块实例身份 | 与宿主 scope key 不同源时静默错判归属（应显式 unsupported） |
| D-8 | `mcp-connection-fiber.js`（被 `mcp-connection-host.js:16-17` 引用） | 0.2 侧实现 | **文件不存在** ⇒ 0.2 连接路径没有落点 |

### 3.4 `dsh-tools/pipeline` 的 `ToolStep`/`NativeToolRegistry` 到底在哪被取用

| 符号 | 取用点 | 形态 |
| --- | --- | --- |
| `NativeToolRegistry` | `tool-catalog.js:89`（唯一一处）；模块名常量 `:29` | `ctx.loader.import("@deepseek-ai/dsh-tools/pipeline")` → 取成员（**懒解析**，不是顶层 import） |
| `ToolStep`（类） | **插件从不 import**。只以**实例**身份出现：`tool-search-runtime.js:1400`（`context.toolStep`）、`:1338`（`execution.toolStep`）、`:1133`（WeakMap 键） | 宿主构造并随 `AssembleContext.toolStep`（`dsh-tools/src/index.ts:20-24`）与 `ToolExecution.toolStep`（`contracts.ts:267`）下发 |
| `ToolStep.declarations` | `tool-search-runtime.js:886`（→ `tool-search-host.js:105-108` 读 `name`） | 只读数组，不判 `declares()`（`declares()` 供宿主 `get()` 用） |
| `AgentToolRegistry` | **插件从不取用** | — |

> 也就是说：**`pipeline` 子路径只为一件事被解析——造一个不在任何 Agent 祖先链上的目录 registry**。这也是 0.2 侧最可能没有等价物的点（0.2 目录是 `definitions()/schemas()` 直接读，不需要自建 scope）。

---

## 4. P1–P10 台账对位（当前行号，非 PLAN 旧号）

PLAN 的锚点在本文快照中**恰好仍成立**（已逐条核对）；下表补上"真正要动的那几行"，因为台账锚点只是入题处。

| ID | PLAN 锚点（现行号） | 真正的落点（现行号） | 备注 |
| --- | --- | --- | --- |
| **P1** 无 scope 库存被当 Agent 有效能力 | 候选集 `index.js:109-115`；视图 `tool-search-runtime.js:910-938` | `tool-search-runtime.js:914-916`（candidatesFor 优先）→ `index.js:109-115`；`workspace-runtime.js:652-663`（项目候选=own 差分）；`tool-catalog.js:115-121`（退货路径会让"读不到"变成空集）；`index.js:952-989`（面板枚举吃同一集合） | 0.2 侧没有 `getAll/setRoot`，`definitions(scope)` 的语义也不同 → 这条必须先决定"有效能力"在两代各由谁回答 |
| **P2** Native 全局隐藏未接 | 项目重投射 `workspace-runtime.js:644-648`；sections `tool-search-presentation.js:95-137` | 判据本体 `tool-search-runtime.js:1497-1506`；钩子 `workspace-runtime.js:639-641`；投影过滤 `:589-636`（判据 `:604-605`，注册 `:619`）；接线 `index.js:576,131`；guard `tool-search-runtime.js:1333-1345` | "guard 拒绝 ≠ 定义被移除"在代码里就是：`:1344` 的拒绝不改变 `:619` 的注册集合 |
| **P3** 退休吞错后删池 | 退休 `workspace-runtime.js:427-449` | `:437`（`scoped.dispose()` 的返回值被 `beginDispose` 的 `try/catch` 吞）、`:445`（`disposing` 无论结果都 `finally` 删 cell）、`:448`（promise 交回但不判 `closeConfirmed`）；宿主真值 `dsh-mcp-client/src/host.ts:101-104`（`dispose()` → `connectionStatusIn(fiber)?.closure()`）+ `src/status.ts:24,58`（`closure()` / `closeResult = {closeConfirmed:true}`） | 要消费的是 `closure().closeConfirmed`，插件目前**一次都没读**（全库 grep 无 `closure(`） |
| **P4** 空集/曾有工具/年龄当终态 | 终态判断 `workspace-runtime.js:334-345` | `:334`（年龄常量 5s）、`:336`（`entryIsActive`）、`:337`（`hadTools`）、`:343-344`（读不到≠空集）；状态源 `:113-119` | 换成 state/reason 判据时，`entryIsActive`（`:117`）就是唯一改点 |
| **P5** readyTimeout 只等首次尝试 | 等待 `workspace-runtime.js:1306-1326` | `:1321`（`Promise.race([entry.ready,…])`）；预算 `:1302-1305`；调用 `:504-508`（`readyDeadline`）+ `:520`；`entry.ready` 定义 `:299-306` | 要接的是 `statusHandle.onChange`（`dsh-mcp-client/src/status.ts:32`）里 `state==='connected'`，不是 `ready`（= 激活结束） |
| P6 PTC 未验真 | 用例 `test/tool-search-03-host.test.mjs` | `tool-search-sdk.js:26-69` + `tool-search-runtime.js:1028-1061`（剪）/`:1071-1093`（签名） | 本文只做静态对位，不冒充运行证据 |
| P7 失败/skip 归类 | — | 见 §5 测试清单 | 同上 |
| P8 manifest 只锁 0.3 | — | `package.json:43-56`（peer `0.3.0-rc.1`）、`:116-118`（`engines.dsh`） | 单包准入要一起动 |
| P9 manager 缺席/同名/全量写拒绝 | 来源 `lib/host-mcp-servers.js` | `:66-130`（缺席即 `available:false`）、`:162-169`（`HOST_MANAGED_READ_ONLY`） | 0.2 无 `mcpManager` → 恒缺席，属"明确 N/A" |
| P10 入口两代加载未完成 | — | §1、§3.2、§3.3 | 本文的主要结论面 |

---

## 5. 风险清单

### 5.1 把某职责塞进"薄适配"会牵连多少共用文件

| 职责 | 会被牵动的共用文件 | 数量 | 说明 |
| --- | --- | ---: | --- |
| 目录与 schema 投影 | `tool-catalog.js`、`workspace-runtime.js`、`index.js`、`mcp-registry.js`、`host-mcp-servers.js`、`tool-search-runtime.js`、`host-generation.js` | 7 | 最贵的一刀：`own()` 的差分归属在 0.2 可能根本不可实现，接口必须允许"明确 unsupported"而不是空集 |
| 步骤与准入 | `tool-search-runtime.js`、`tool-search-host.js`、`index.js`、`workspace-runtime.js`、`tool-search-adapter.js` | 5 | 只有 `runtime:884-898/1338/1400` 与 `adapter` 的 context 出口要动；策略层一行不改 |
| Native 呈现同步 | `tool-search-presentation.js`、`tool-search-adapter.js`、`tool-search-runtime.js`、`workspace-runtime.js`、`index.js` | 5 | `presentation.js` 已经代次中立（`:100` 的 `both` 就是 0.2 遗留），不需要拆；要拆的是"接入点"和"隐藏生效方式" |
| PTC SDK | `tool-search-sdk.js`、`tool-search-runtime.js`、`host-generation.js` | 3 | 已基本收口（懒解析 + `language` 显式下发）；剩 0.2 的 Py 路径实跑 |
| MCP 生命周期 | `workspace-runtime.js`、`mcp-connection-host.js`、`mcp-connection-fiber.js`（**待建**）、`mcp-rows.js`、`mcp-observability.js`、`host-mcp-servers.js`、`index.js` | 7 | 最大面：共享池与状态词表绝对共用，只有"挂载+状态源"和"关闭确认"两处换实现 |
| 提示词提交 | `tool-search-adapter.js`、`tool-search-presentation.js`、`tool-search-runtime.js` | 3 | 0.2 若走装饰桥，`adapter` 会从 41 行变成上百行（0.2 那份 14KB 就是先例）；`presentation/runtime` 不动 |

### 5.2 会受影响的测试文件

| 职责 | 测试文件 |
| --- | --- |
| 目录与 schema | `tool-catalog-host.test.mjs`、`host-mcp-servers.test.mjs`、`tool-search-03-host.test.mjs`、`workspace-runtime.test.mjs`、`tool-details-scope.test.mjs`、`tool-search-real-host.test.mjs`、`real-host-integration.test.mjs`、`real-scope-identity.test.mjs`、`tool-search-wiring.test.mjs`、`package-contract.test.mjs` |
| 步骤与准入 | `tool-search-runtime.test.mjs`、`tool-search-host.test.mjs`、`tool-search-adapter.test.mjs`、`tool-search-03-host.test.mjs`、`tool-search-real-host.test.mjs`、`tool-search-awareness.test.mjs`、`tool-search-capability-cues.test.mjs`、`tool-discovery-generic-hints.test.mjs`、`tool-search-settings.test.mjs`、`real-host-loader.test.mjs` |
| Native 呈现 | `tool-search-presentation.test.mjs`、`tool-search-adapter.test.mjs`、`tool-search-rc22-host.test.mjs`、`workspace-runtime.test.mjs`、`scope-chain-inheritance.test.mjs`、`tool-details-scope.test.mjs`、`tool-loading-panel.test.mjs`、`tool-loading-panel-scope.test.mjs` |
| PTC SDK | `tool-search-sdk.test.mjs`、`tool-search-runtime.test.mjs`、`tool-search-03-host.test.mjs`、`tool-search-real-host.test.mjs` |
| MCP 生命周期 | `mcp-connection-host.test.mjs`、`workspace-runtime.test.mjs`、`mcp-observability.test.mjs`、`mcp-value-boundary.test.mjs`、`host-mcp-servers.test.mjs`、`real-host-integration.test.mjs`、`real-scope-identity.test.mjs`、`host-import.test.mjs`、`tool-search-real-host.test.mjs`、`package-contract.test.mjs` |
| 提示词提交 | `tool-search-adapter.test.mjs`、`tool-search-presentation.test.mjs`、`tool-search-runtime.test.mjs`、`tool-search-rc22-host.test.mjs`、`tool-search-real-host.test.mjs` |
| 入口/导入面（横切） | `package-contract.test.mjs`（按形状读装配点）、`loader-compat.test.mjs`、`host-context.test.mjs`、`module-boundaries.test.mjs`、`package-artifact.test.mjs`、`upgrade.test.mjs` |

### 5.3 其他风险

| 风险 | 证据 | 后果 |
| --- | --- | --- |
| 行号漂移（本文最大操作风险） | 分析 6 分钟内 4 个文件被改（§0.2） | 按行改必冲突；只能按符号 |
| `mcp-connection-fiber.js` 不存在但已被注释引用 | `mcp-connection-host.js:16-17`；`Test-Path` False | 0.2 连接路径当前是**空承诺** |
| 两条"激活判定"极易被合并 | `workspace-runtime.js:113-119` vs `:135-137`，注释 `:126-133` 已警告 | 合并会让"让位检测"对连接条目/loader 条目给出相反答案 |
| `fiber` 私有面被当状态源 | `mcp-rows.js:31,42`、`workspace-runtime.js:136`、`index.js:206,616,618,664,974`、`host-runtime.js:21,23`、`mcp-log.js:34` | 0.2/0.3 的 `Entry.fiber` 形状一致，但这是 loader 内部对象；0.3 的 Host 路径已能提供结构化状态，项目行最好逐步从这套上迁出 |
| `dsh-tools/pipeline` 成员随代次增删 | 0.3 有 `NativeToolRegistry/ToolStep/AgentToolRegistry/ToolEntries`；0.2 只有 3 个导出 | 任何"顺手多取一个成员"都会在 0.2 变 undefined |
| scope 模块身份 | `tool-catalog.js:20-21,127`；`workspace-runtime.js:232,251-252` | 用错那份 `dsh-scope` ⇒ scope key 互不相认，表现为"工具对所有项目可见"（`:915` 的诊断文案） |

---

## 6. 共用层必须保持的最小接口形状（建议，供 R1 定稿）

| 边界 | 最小形状 | 必须保留的语义 |
| --- | --- | --- |
| 目录 | `{ ready, definitions(viewer), schemas(viewer), project(def), own(scopeKey) → def[] \| UNSUPPORTED, scopeOf(ctx) → key \| undefined, revision(), facts(), dispose() }` | 定义**身份**原样（`===` 判定归属）、malformed 抛错不吞、"读不到"≠"空集"、`own` 允许显式 unsupported |
| 步骤/准入 | 不透明手柄 `{ displayMode() → 'native'\|'ptc'\|'both', declarations() → {name}[] }`，由代次实现把 `ToolStep` / `ResolvedToolSet` 包起来 | 业务层永不出现 `ToolStep`/`toolSet` 名字；手柄可作为 WeakMap 键（`hostPresentedSteps`） |
| 呈现 | `present(assembly, context) → assembly`（未改返回原引用）+ `sections` 段操作 | 只碰 sections；`order` 有限；`complete` 情形只降级不补段 |
| PTC | `{ ready, render(schemas, format?, language?), typeOf(schema, language?), status() }` + `trimSdkText` 纯函数 | 渲染器来自宿主那份模块；前提自检失败即放弃裁剪 |
| MCP 连接 | 归一化句柄 `{ current() → {state,connected,lastError,reason,toolCount,attempt}, onChange(cb) → off, closure() → {closeConfirmed}, dispose() → Promise<closeResult> }` + `phaseCodeOf` | 状态是**唯一**真相源；`closeConfirmed` 必须能到达退休路径；无句柄时给 `unknown` 而不是伪造 `connecting` |
| 提示词提交 | `installPort(ctx, present) → {dispose, status:{kind,attached}}` | 接入点由代次实现选；失败一律回宿主原文 |

---

## 7. 私有面审计（仅作审计对象，不作设计依据）

| 私有面 | 插件是否触碰 | 位置 |
| --- | --- | --- |
| `ToolsService.roots` / `registrations` / `hosts` / `includedRoots` | **不触碰**（全库无 `ctx.tools.roots` / `.registrations` 读法） | — |
| `ToolStep.entries` / `declares()` | 只读公开 `declarations`；**不用** `declares()` | `tool-search-runtime.js:886`、`tool-search-host.js:106` |
| tool registry 的 `bindingEntries` | **不触碰** | — |
| cordis `Fiber`（`Entry.fiber`） | **触碰**：`entry.fiber.state` 当激活判据；`entry.fiber.ctx` 当作用域；`entry.fiber.config` 当配置叶子；`entry.fiber.restart()` 当重连；`message.fiber.deref()` 当日志归属 | `workspace-runtime.js:136`；`index.js:206,616,618,664,974`；`host-runtime.js:21,23`；`mcp-log.js:34`；`mcp-rows.js:31,42` |
| `Entry.moduleNamespace.name` | **触碰**（skill-filesystem 识别） | `host-runtime.js:39` |
| `ctx.plugin()` 返回的 fiber | **触碰**（只 `await fiber.await()`，作目录就绪信号，并命名 `generation`） | `tool-catalog.js:98-107` |
| `loader.internal`（v1/v2 解析签名） | **触碰**（宿主 loader 内部 API） | `workspace-runtime.js:221-228` |

> 结论：工具注册表的私有面（`roots/registrations/bindingEntries`）**没有**被读，这点满足 DESIGN §4 的硬约束；真正的私有限依赖集中在 **loader `Entry.fiber`** 与 **`loader.internal`** 上。

---

## 8. 复核用的最小命令集（只读）

```powershell
# 代次真值：两代 tools 服务的公开面
Select-String -LiteralPath <nm>\dsh-tools\lib\index.js -Pattern '^export \{'
Select-String -LiteralPath <nm>\dsh-tools\lib\pipeline.js -Pattern '^export'
Select-String -LiteralPath <nm>\dsh-mcp-client\lib\index.js -Pattern '^export'
# 组装上下文的步骤字段（0.3 ToolStep / 0.2 toolSet）
Select-String -LiteralPath <nm>\dsh-tools\src\index.ts -Pattern 'interface AssembleContext' -Context 0,4
# 关闭确认契约（P3）
Select-String -LiteralPath <nm>\dsh-mcp-client\src\status.ts -Pattern 'closure\(|closeResult'
```

`<nm>` 分别取 `D:\sudy\github\dsh-toolbox-ui-0.3\node_modules\@deepseek-ai`（0.3）与
`D:\sudy\github\dsh-toolbox-ui\.tmp-review\dsh-russian-research-20261213-0050\matrix-final-0.2.2-rc.5\node_modules\@deepseek-ai`（0.2）。

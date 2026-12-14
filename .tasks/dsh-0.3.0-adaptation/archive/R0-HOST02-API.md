# R0-HOST02 DSH 0.2 宿主公开接口事实报告（只读侦察）

对象：`@deepseek-ai/*` **0.2.2-rc.5**（下限对照 **0.2.1-rc.5**）。本文只回答"宿主到底给了什么"，不改任何产品源码。
本文是 `R0-03-CALLSITES.md` 的补位：那份文档把 0.2.1 标为"只说形状、未核实物"，**本文已实读 0.2.1 实物**（含 `lib/index.js` 与 `lib/types/*.d.ts`）。

---

## 0. 读法与现场

### 0.1 路径别名（下文所有 `文件:行号` 按此展开）

| 别名 | 绝对路径 | 备注 |
| --- | --- | --- |
| `[22T]` | `D:\sudy\dsh-verify\h02\node_modules\@deepseek-ai\dsh-tools` | 0.2.2，**带 `src/*.ts`** |
| `[21T]` | `…\matrix-final-0.2.1-rc.5\node_modules\@deepseek-ai\dsh-tools` | 0.2.1，只有 `lib/index.js` + `lib/types/*.d.ts` |
| `[22SP]` | `…\dsh-verify\h02\node_modules\.pnpm\@deepseek-ai+dsh-system-pro_d89483ab4a3082342f74d550d5532ef2\node_modules\@deepseek-ai\dsh-system-prompt` | 未 hoist 到 h02 顶层，只在 `.pnpm` |
| `[21SP]` | `…\matrix-final-0.2.1-rc.5\node_modules\.pnpm\@deepseek-ai+dsh-system-pro_009e14004478f30ebb86e8dbc95b35ec\node_modules\@deepseek-ai\dsh-system-prompt` | 同上 |
| `[22PTC]` | `…\h02\node_modules\.pnpm\@deepseek-ai+dsh-tool-execu_3faa4b2a6cc1ec0272206a09df3742ff\node_modules\@deepseek-ai\dsh-tool-executor-ptc` | PTC 执行器（0.2.1 **不存在此包**） |
| `[22RT]` | `…\h02\node_modules\.pnpm\@deepseek-ai+dsh-ptc-runtim_bb766d06ea30eab979d9f989b99036f6\node_modules\@deepseek-ai\dsh-ptc-runtime` | `language` / `programFormat` 的来源 |
| `[22MCP]` / `[21MCP]` | `…\dsh-mcp-client`（两树同名目录） | 0.2.2 带 `src/*.ts` |
| `[22LOOP]` | `D:\sudy\dsh-verify\h02\node_modules\@deepseek-ai\dsh-agent-loop` | 0.2.2 带 `src/*.ts` |
| `[22AGENT]` | `D:\sudy\dsh-verify\h02\node_modules\@deepseek-ai\dsh-agent` | `assembleContextFor` |
| `[22SCOPE]` | `D:\sudy\dsh-verify\h02\node_modules\@deepseek-ai\dsh-scope` | `ScopeKey` / `ScopedLayers` |
| `[CORDIS]` | `D:\sudy\dsh-verify\h02\node_modules\@deepseek-ai\cordis` | 4.1.0（0.2.1 是 4.0.5） |
| `[22PLUG]` | `…\matrix-final-0.2.2-rc.5\lib` | 0.2 时代已跑通的**本插件**实现（只作"当时怎么用"的参照） |

### 0.2 版本核对（先确认我读的是你以为的那份）

- `[22T]/package.json` → `0.2.2-rc.5`；`[22SP]` → `0.2.2-rc.5`；`[22MCP]` → `0.2.2-rc.5`
- `[21T]/package.json` → `0.2.1-rc.5`；`[21SP]` → `0.2.1-rc.5`；`[21MCP]` → `0.2.1-rc.5`
- 0.2.2 树里 `dsh-llm` / `dsh-system-prompt` / `dsh-ptc-runtime` / 两个 tool-executor 都只在 `.pnpm`（`h02/package.json` 的 devDependencies 没有它们，它们是 peer/传递依赖）。

### 0.3 我实际跑过的运行时探测（`node --input-type=module -e`，cwd=`D:\sudy\dsh-verify\h02`，只读）

1. `ToolsService.prototype` 自有成员（0.2.2 真值）：
   `["checkGuards","constructor","definitions","executable","execute","get","guard","register","resolve","restrict","schemas","selectExecutor","setExecutor","view"]`
2. `dsh-tools` 根导出（0.2.2）**没有** `renderToolsSdk` / `renderToolsSdkPy` / `jsonSchemaToTs` / `jsonSchemaToPy`（四个 SDK 渲染函数已搬去 `dsh-tool-executor-ptc`）；对照：`projectToolSchema`、`RUN_CODE_NAME`、`ToolActivationError` 等**在**。
3. `dsh-tool-executor-ptc` 根导出：`["CodeResetFailedError","CodeRunFailedError","Config","PtcExecutor","apply","inject","jsonSchemaToPy","jsonSchemaToTs","name","renderToolsSdk","renderToolsSdkPy"]`
4. `dsh-mcp-client` 根导出：`["Config","ReconnectSchema","SERVER_NAME_PATTERN","apply","assertTemplateSyntax","connectionStatusOf","createMcpToolDefinition","inject","name","probeServer","resolveReconnectPolicy"]`
5. `ToolsService.Config({ mode: "ptc" })` → **抛错** `$.mode expected nullable but got ptc`；`Config({})` → `{}`。
6. **0.2.2 的 `system-prompt/assemble` waterfall 载荷实测**：`Object.keys(assembly)` = `["sections","contexts","variables"]`（**没有 `tools`**）；回调里返回 `{...a, tools: [], sections: [替换]}` 后，最终 `tools` 仍是 `["alpha","beta"]`，而 `sections` 的替换**生效**。

---

## 1. ToolsService 成员矩阵（问题 1）

### 1.1 逐成员对照

`✓` = 存在且公开；`(p)` = 存在但 d.ts 标 `private`（运行时仍在原型上）；`—` = 不存在。

| 成员 | 0.2.2-rc.5 | 0.2.1-rc.5 | 0.2.2 签名 / 说明 | 证据 `文件:行号` |
| --- | --- | --- | --- | --- |
| `register` | ✓ | ✓ | `register(definition: ToolDefinition, options?: ToolRegistrationOptions): () => void` | 22: `[22T]/src/index.ts:128`；21: `[21T]/lib/index.js:2974`（**单参**：`register(definition)`，`layer.tools.insert(name, definition)` @2982） |
| `restrict` | ✓ | ✓ | `restrict(filter: ToolRestriction): () => void` | 22: `[22T]/src/index.ts:162`；21: `[21T]/lib/index.js:2991` |
| `guard` | ✓ | ✓ | `guard(guard: ToolGuard): () => void`（0.2.2 的 `ToolGuard` 可返回 `string \| ToolGuardDenial`） | 22: `[22T]/src/index.ts:384`、`[22T]/src/contracts.ts:410-418`；21: `[21T]/lib/index.js:3017`（`ToolGuard` 只返回 `string \| undefined`，`[21T]/lib/types/index.d.ts:522`） |
| `get` | ✓ | ✓ | 22: `get(name, scope?: ScopeKey, toolSet?: ResolvedToolSet): ToolDefinition \| undefined`；21: `get(name, scope?: ScopeKey)` | 22: `[22T]/src/index.ts:239`；21: `[21T]/lib/index.js:3091`、`[21T]/lib/types/index.d.ts:691` |
| `getAll` | — | — | **两代都不存在**（运行时原型无、21 编译产物 grep 零命中） | 探测 1 + `[21T]/lib/index.js` |
| `definitions` | ✓ | — | `definitions(scope?: ScopeKey, toolSet?: ResolvedToolSet): readonly ToolDefinition[]` | 22: `[22T]/src/index.ts:305`；21: 无（`[21T]/lib/types/index.d.ts` 全文无该成员） |
| `schemas` | ✓ | ✓ | 22: `schemas(scope?: ScopeKey, toolSet?: ResolvedToolSet): ToolSchema[]`；21: `schemas(scope?: ScopeKey): ToolSchema[]` | 22: `[22T]/src/index.ts:316`；21: `[21T]/lib/index.js:3119`、`…/index.d.ts:712` |
| `view` | (p) | (p) | `view(scope?: ScopeKey): ToolView`（`{visible, registrations, knownNames, restrictableNames}`）；两代都是私有，运行时可用 | 22: `[22T]/src/index.ts:199`（`private view`）、`ToolView` @`51-60`；21: `[21T]/lib/index.js:3063-3080`、`…/index.d.ts:681` |
| `executable` | ✓ | — | `executable(name, scope?, toolSet?): ToolDefinition \| undefined`（无 toolSet 时**带 `when` 的工具一律视为不可用**） | 22: `[22T]/src/index.ts:251-255`；21: 无（等价职责在私有 `resolveExecution`，`[21T]/lib/index.js:3107`） |
| `resolve` | ✓ | — | `async resolve(ctx: ToolActivationContext): Promise<ResolvedToolSet>` | 22: `[22T]/src/index.ts:264`；21: 无 |
| `setExecutor` | ✓ | — | `setExecutor(executor: ToolExecutor): () => void`（每 scope 只能一个） | 22: `[22T]/src/index.ts:325-350`；21: 无（0.2.1 把执行器内建在 registry 里） |
| `presentAs` | — | ✓ | `presentAs(mode: 'native'\|'ptc'): () => void`（**只能 scoped ctx 调用**） | 21: `[21T]/lib/index.js:2911-2927`（scoped 断言 @2913）、`…/index.d.ts:610` |
| `modeFor` | — | (p) | `modeFor(scope?: ScopeKey): ToolPresentationMode` | 21: `[21T]/lib/index.js:2862-2869`、`…/index.d.ts:588` |
| `sdkSchemas` | — | (p) | `sdkSchemas(scope?): ToolSdkSchema[]`（**排除 `run_code`**） | 21: `[21T]/lib/index.js:3123-3133`、`…/index.d.ts:714` |
| `checkGuards` | ✓ | — | `checkGuards(exec: ToolExecution): ToolGuardDenial \| undefined` | 22: `[22T]/src/index.ts:393`；21 对应私有 `guardReason`，`[21T]/lib/index.js:3024` |
| `execute` | ✓ | ✓ | **语义全变**：22 `execute(input: ToolBatchInput): Promise<ToolBatchResult>`（**整批**，委托给选中的 executor）vs 21 `execute(exec: ToolExecutionInput): Promise<ToolExecutionResult>`（**单条调用**过 pipeline） | 22: `[22T]/src/index.ts:375-377`、`[22T]/src/executor.ts:85`；21: `[21T]/lib/types/index.d.ts:766`、`[21T]/lib/index.js`（pipeline 内联） |
| `executionMode` | — | ✓ | `executionMode(exec: ToolExecutionInput): ToolExecutionMode`（parallel/exclusive 分类） | 21: `[21T]/lib/types/index.d.ts:724`、`[21T]/lib/index.js:3153`；22 移到 `[22T]/lib/pipeline.js`（`ToolExecutionPipeline`，`[22T]/lib/types/pipeline.d.ts:35` + `executeToolBatch` @158） |
| `Config` | ✓（**收口**） | ✓（有 mode） | 22: `{ mode: z.never(), maxParallelSubCalls: z.never() }` —— 传 `mode` **直接报错**（探测 5）；21: `{ mode: 'native'\|'ptc' = native, maxParallelSubCalls: 10 }` | 22: `[22T]/src/index.ts:101-104`；21: `[21T]/lib/index.js:2762-2765`、`…/index.d.ts:483-503` |
| `tools/change` 事件 | ✓ | ✓ | 注册/注销/受限变化时发出（**不按 scope 过滤**） | 22: `[22T]/src/index.ts:106`；21: `[21T]/lib/types/index.d.ts:102` |

### 1.2 一句话结论

0.2.2 把 **"呈现模式 + PTC + run_code 传输 + SDK 渲染"整套从 registry 里摘走了**，换成可插拔的 `ToolExecutor`（`setExecutor`），registry 退化为"注册表 + 可见性解析 + 步骤准入"。0.2.1 的 `presentAs/modeFor/sdkSchemas` 在 0.2.2 **不存在**（不是改了签名，是删了）。

---

## 2. "某 Agent 的有效工具集"怎么取（问题 2）

### 2.1 0.2.2 的公开入口

首选 `tools.definitions(scope, toolSet)`（`[22T]/src/index.ts:305-307`）：

- `toolSet === undefined` → `[...view(scope).visible]`（**只看注册表**，`when` 条件不参与）
- 给了 `toolSet` → `[...toolSet.view(scope)]`（**本步骤真正准入的集合**）

次选 `tools.schemas(scope, toolSet)`（同参数、深拷贝过的 model-facing 字段，`[22T]/src/index.ts:316-318` + `projectToolSchema(definition, true)`）。

### 2.2 `scope` 到底要什么

- `ScopeKey` 的**类型**只是 `object`（`[22SCOPE]/src/index.ts:15`）。
- **实际喂 Agent**：Agent 实例**本身**就是 scope key —— `[22LOOP]/src/agent.ts:148` `this.scope = createScope(loopCtx, this)`，`[22LOOP]/src/agent.ts:150` `this.ctx = this.scope.ctx`。所以 `tools.definitions(agent)` 合法。
- 0.2 插件实测也是这么用的：`[22PLUG]/tool-search-runtime.js:939` `agentTools.definitions(agent, toolSet)`、`:945` `agentTools.schemas(agent)`。

### 2.3 "无 scope 全集" vs "某 Agent 可见"——**真的不同**

`view()` 的算法（`[22T]/src/index.ts:199-227`）：

| 输入 | 结果 | 机制 |
| --- | --- | --- |
| `scope = undefined` | **全局层全集，restriction 完全不参与** | `chainLayers(undefined)` 返回 `[]`（`[22SCOPE]/src/store.ts:192-199`，`scopeChainOf(undefined)=[]`），`peek(undefined)=undefined`（`:180-183`）；`layers.every(...)` 对空数组恒真（`[22T]/src/index.ts:214`） |
| `scope = agentA` | 全局 + 祖先层合并 → 逐层 `admits()` 过滤 → **再加本层注册（不受自己 restriction 影响）** | `[22T]/src/index.ts:200-226`；`admits` @`:79-85` |

含义（对插件很关键）：**`ctx.tools.schemas()` 得到的是"整个部署注册了什么"，不是"某个 agent 看得见什么"。** 若某 agent 上 `restrict({deny:[...]})` 生效，`schemas()` 仍会列出那些工具，必须传 `scope` 才对得上。

同一结论在 0.2.1 成立（`[21T]/lib/index.js:3063-3080` 同一套），且 0.2.1 的 `view` 在 `mode !== 'native'` 时**额外塞入 `run_code`**（`:3075`），所以 0.2.1 的 `schemas(scope)` 在 ptc 下会多出 `run_code`；0.2.2 的 `schemas()` **永远不会**含 `run_code`（它由 executor 的 `describe()` 提供，见 §4.1）。

---

## 3. 步骤准入：`ResolvedToolSet`（问题 3）

### 3.1 形状

```ts
// [22T]/src/contracts.ts:128-137
interface ResolvedToolSet {
  dispose(): void
  view(scope: ScopeKey | undefined): ReadonlyMap<string, ToolDefinition>
}
```

- `view(scope)` **只对"恰好那个 agent"返回内容**；别的 scope 一律空 Map；`dispose()` 之后**也返回空 Map**（`[22T]/src/index.ts:284-295`，`closed || scope !== agent → empty`）。
- 它还会用**当前** registry 视图二次校验（`current.visible.get(name) === definition && current.registrations.get(name) === view.registrations.get(name)`，`:289-291`），所以"步骤中途注册表变了 → 旧准入项自动失效"，且**已移除的注册无法被迟到的条件结果复活**（docstring `:260-262`）。

### 3.2 谁在何时创建 / 销毁

| 阶段 | 动作 | 证据 |
| --- | --- | --- |
| step 准备 | `await ctx.tools.resolve({ agent, modelSelection, signal })` | `[22LOOP]/src/agent.ts:298` |
| 立刻用于组装 | `systemPrompt.assemble({ ...assembleContextFor(this, signal), modelSelection, toolSet })` | `[22LOOP]/src/agent.ts:300` |
| 失败/reject | `toolSet.dispose()` | `[22LOOP]/src/agent.ts:315`、`:320` |
| 步骤结束 | `decision.toolSet.dispose()` | `[22LOOP]/src/agent.ts:398` |
| 整批调度 | `tools.execute({ calls, signal, agent, log:{turn,step}, maxParallelToolCalls, toolSet: decision.toolSet })` | `[22LOOP]/src/agent.ts:596-599` |

`ToolActivationContext` = `{ agent, modelSelection, signal }`（`[22T]/src/contracts.ts:106-113`）。`when` 抛错不会被当成"不可用"，而是 `ToolActivationError('TOOL_ACTIVATION_FAILED')` 让**整步准备失败**（`:270-278`、`:140-150`）。

### 3.3 插件能不能从一次真实请求里拿到"本步骤已声明的工具集合"

**能**，三条入口，都通过 `AssembleContext`（可被模块增补的上下文对象，不是 waterfall 载荷）：

| 入口 | 载荷位置 | 证据 |
| --- | --- | --- |
| `systemPrompt.tools(provider)` | `provider(context)` 的 `context.toolSet` | 增补：`[22T]/src/index.ts:18-23`（`interface AssembleContext { toolSet?: ResolvedToolSet }`）；调用点 `[22SP]/src/index.ts:648` |
| `systemPrompt.section({ text })` | `text(context)` 的 `context.toolSet` | `[22SP]/src/index.ts:669`；`ToolsService.setExecutor` 自己就这么读（`[22T]/src/index.ts:337-340`） |
| `system-prompt/assemble` waterfall | 回调**第 2 个参数** `context.toolSet` | `[22SP]/src/index.ts:684-687`（`waterfall(target, 'system-prompt/assemble', assembly, context, next)`） |

另外 `ToolBatchInput.toolSet`（`[22T]/src/executor.ts:37`）与 `ToolExecutionInput.toolSet`（`[22T]/src/contracts.ts:190`）让 **guard / execute** 也能看到（`exec.toolSet`），0.2 插件正是这么用的：`[22PLUG]/tool-search-runtime.js:1219`、`:1349-1350`。

0.2 实测用法（可直接复用）：`toolSet.view(agent)` 取准入 Map（`[22PLUG]/tool-search-runtime.js:1420`、`tool-search-sdk.js:87`）。

⚠️ 限制：`toolSet` 只在**那一步**活着。想在 guard 之外、下一轮再读同一份准入，必须重新 `resolve()`。

---

## 4. 工具呈现 / 提示词（问题 4）

### 4.1 0.2.2：模型可见工具清单由谁提供

**由 `ToolsService` 注册的、唯一一个 `systemPrompt.tools()` provider 提供，但它只是转发给"当前 scope 选中的 executor"**：

```ts
// [22T]/src/index.ts:113-117
ctx.systemPrompt.tools(({ scope, toolSet }) => {
  const executor = this.selectExecutor(scope)
  const description = executor.describe(this.definitions(scope, toolSet))
  return { ...description, knownNames: description.knownNames ?? [...this.view(scope).knownNames] }
})
```

- `ToolModelInput = Pick<ToolProviderResult,'schemas'|'knownNames'>`（`[22T]/src/executor.ts:10`）。
- 结论：**插件再加一个 `systemPrompt.tools()` 是"追加"，不是"替换"**；要改模型看到的清单，要么换/包 executor（`setExecutor`，每 scope 只能一个，`[22T]/src/index.ts:328` 会抛），要么在 waterfall 之后的返回对象上动手（见 4.2），要么用 `restrict` / `guard`。
- native executor 的 `describe` 就是回全量；PTC executor 的 `describe` 只回 `run_code`（`[22PTC]/src/index.ts:47-49`）。

### 4.2 `system-prompt/assemble` waterfall 的真实载荷

| 项 | 0.2.2-rc.5 | 0.2.1-rc.5 |
| --- | --- | --- |
| 载荷类型 | `PromptPresentation` = `{ sections, contexts, variables }` —— **无 `tools`** | `PromptAssembly` = `{ sections, contexts, tools, variables }` —— **有 `tools`** |
| 证据 | `[22SP]/src/index.ts:125-129`（接口）、`:676-683`（构造）、`:684-687`（waterfall 调用） | `[21SP]/lib/types/index.d.ts:110-120`（接口）、`[21SP]/lib/index.js:384-397`（构造，`tools:` @395）、`:398`（waterfall 调用） |
| 返回值语义 | **部分权威**：`sections/contexts/variables` 生效，`tools` 被宿主覆盖 | **完全权威**：`return transformed` 直接作为结果 |
| `tools` 覆盖点 | `[22SP]/src/index.ts:688` `return { ...transformed, tools }`（以及 `:690-695`）—— `tools` 在 spread **之后**，插件返回值里的 `tools` 被丢弃 | `[21SP]/lib/index.js:399` `if (completeSection === void 0 && !runtimeContextSuppressed) return transformed`（无覆盖） |
| 实测 | 探测 6：载荷 keys 只有 `sections/contexts/variables`；返回 `tools: []` **无效**，`sections` 替换生效 | 未跑（仅静态：无 0.2.1 可运行隔离树）——形状由 `lib/index.js:395/399` 唯一确定，**可信度高** |
| `systemUpdates` | **未发现**该字段（两代都没有）。最接近的是 `SystemPrompt.refreshContext(assembly, context)`（刷新 runtime-context，`[22SP]/src/index.ts:589`）与 `suppressRuntimeContext()`（`:537`）；docstring 明说"**Sections, tools, and interpolation variables retain the accepted assembly; their providers and waterfall do not rerun**"（`:583-584`） | 同 |

**核心结论（会决定 0.3 实现方式）**：*在 0.2.2 的 `system-prompt/assemble` waterfall 里改 `tools` 是**静默无效**的*；`sections`（因此 `tools:sdk` 手册文本）有效。
注意 `[22PLUG]/tool-search-presentation.js:5-6` 与 `tool-search-adapter.js:5-12` 的**注释把 rc 号写反了**：它们把"waterfall 带 tools"叫 `rc.5`、把"waterfall 不带 tools"叫 `rc.1`；按实物，**带 tools 的是 0.2.1-rc.5，不带的是 0.2.2-rc.5**。它的**能力探测**（`detectToolsGeneration`，`tool-search-adapter.js:45-56`）是对的，只有文字标签反了——0.3 移植时别照抄标签。

### 4.3 0.2.1 的 `presentAs` / `modeFor` 语义

| 项 | 语义 | 证据 |
| --- | --- | --- |
| `presentAs(mode)` | 只能从 **scoped ctx（`agent.ctx`）** 调用，否则抛（"a context-global presentation is the `mode` config field"）。在**本 scope 层**写 `layer.mode`，**每 scope 只能声明一次**（重复抛 "one composition selects one presentation"）。`mode !== 'native'` 时**顺带把 `tools:ptc-only` 与 `tools:sdk` 两个 section 注册到本 ctx**。返回的 disposer 会撤 layer.mode 并连带撤这两个 section。 | `[21T]/lib/index.js:2911-2927`（scoped 断言 @2913、唯一性 @2916、section 注册 @2922-2925） |
| `modeFor(scope)` | 沿 scope 链**由近到远**取第一个 `layer.mode`，都没有则用部署默认 `defaultMode`（= `tools` 行的 `mode` 配置）。**private**。 | `[21T]/lib/index.js:2862-2869` |
| 组合效果 | `view()` 在 `modeFor(scope) !== 'native'` 时把 `run_code` 塞进 visible（`:3075`）；`wireSchemas()` 在 ptc 下把 schemas **过滤成只剩 `run_code`**（`:2935-2943`）——这就是 0.2.1 的"模式折叠"，模型侧只看得到 `run_code`。 | `[21T]/lib/index.js:3075`、`:2932-2944` |
| 0.2.1 有官方 "filter" 吗 | 没有；`presentAs` 是"整段折叠"，不是"逐工具过滤"。 | 全表 |

0.2.1 的 `collapseSection`/`sdkSection` 是 registry 自己注册的（`[21T]/lib/index.js:2803-2806` 部署默认；`2823-2854` 两个 section 实现），section 名与 order 与 0.2.2 保持一致：`tools:ptc-only` @ `PTC_ONLY`、`tools:sdk` @ `TOOLS_SDK`（`collapseSection` @2825-2826、`sdkSection` @2842-2843）。

---

## 5. PTC SDK（`tools:sdk`）谁渲染（问题 5）

| 问题 | 0.2.2-rc.5 | 0.2.1-rc.5 |
| --- | --- | --- |
| 谁渲染 `tools:sdk` | **`PtcExecutor`**（`dsh-tool-executor-ptc`）：`sections` 数组第二条 | **`ToolRuntime` 自己**（`sdkSection()`） |
| 证据 | `[22PTC]/src/index.ts:35-38`（`{ name:'tools:sdk', order: getSectionOrder('TOOLS_SDK'), text: tools => this.renderSdk(tools), interpolate:false }`） | `[21T]/lib/index.js:2840-2855` |
| 渲染函数来自哪个包 | **`@deepseek-ai/dsh-tool-executor-ptc` 根导出**（`renderToolsSdk` / `renderToolsSdkPy` / `jsonSchemaToTs` / `jsonSchemaToPy`） | **`@deepseek-ai/dsh-tools` 根导出**（`[21T]/lib/types/index.d.ts:28-29`） |
| 证据 | `[22PTC]/src/index.ts:10-11`（import）、`:18-21` `SDK_RENDERERS`、`:99-100`（re-export）；`[22T]` 根**不再有**这四个（探测 2） | `SDK_RENDERERS` 内联 @`[21T]/lib/index.js:2615-2618`；`render(this.sdkSchemas(context.scope), runtime.programFormat)` @`:2848-2852` |
| 语言从哪来 | `requirePtcRuntime(ctx).language`；`SDK_RENDERERS[language]` 取不到时**没有显式守卫**，会在组装那一刻 `render is not a function`（TypeError） | `requirePtcRuntime(mode).language`，并有**显式** throw：`dsh-tools: no SDK renderer for <lang>` |
| 输入 schema 形状 | `ToolSdkSchema = { ...ToolSchema(name/description/parameters/deferLoading), output: JsonSchemaNode }`；构造式：`{ ...projectToolSchema(definition, false), output: definition.output.schema }` | `sdkSchemas(scope)` 返回同类形状：`{ ...schemaOf(definition, true), output }`（`[21T]/lib/index.js:3123-3132`） |
| 证据（输入） | `ToolSdkSchema` @`[22PTC]/src/ts-types.ts:14-17`（`readonly output: JsonSchemaNode` @16）、`renderToolsSdk(schemas, programFormat = 'function-body')` @`:313`、`jsonSchemaToTs(schema, indent = 0)` @`:241`；组装点 `[22PTC]/src/index.ts:54-57`；`projectToolSchema(definition, detachParameters: boolean)` @`[22T]/src/schema.ts:641` | 同一形状族：`sdkSchemas` @`[21T]/lib/index.js:3123-3132`（`{ ...schemaOf(definition, true), output }`） |
| `programFormat` 从哪来 | `runtime.programFormat`（**不是** config 字段）：`PtcProgramFormat = 'function-body' \| 'repl' \| 'script'`，基类 getter 默认 `'function-body'` | 同（`:2852`） |
| 证据 | `[22PTC]/src/index.ts:52-57`；`[22RT]/src/index.ts:126`（`get programFormat(): PtcProgramFormat { return 'function-body' }`）、`[22RT]/src/types.ts:12` | 同 |
| `run_code` 是否进 SDK | **不进**（executor 只把 `definitions(scope, toolSet)` 传下去，`run_code` 不属于注册表） | 不进（`sdkSchemas` 显式 `.filter(name !== RUN_CODE_NAME)`，`:3124`） |
| `tools:sdk` 的 order | `TOOLS_SDK = 5000`（`[22SP]/src/index.ts:166`；`getSectionOrder(name)` @`:501-503`） | 同值：`[21SP]/lib/types/index.d.ts:146`（`readonly TOOLS_SDK: 5000`），`getSectionOrder` @`:256` |
| `tools:ptc-only` 提示语段 | order `PTC_ONLY = 800`（`[22SP]/src/index.ts:141`），文案常量 `[22PTC]/src/index.ts:16` | 同值：`[21SP]/lib/types/index.d.ts:124`（`readonly PTC_ONLY: 800`）；文案 `[21T]/lib/index.js:2614` 同一句 |

**给 0.3 的实操点**：0.2.2 上"重新渲染 SDK（裁掉未发现工具）"的合法路径是**替换 `assembly.sections` 里 `name === 'tools:sdk'` 那一段 `text`**（section 名与 order 都稳定），渲染器必须 `import` `@deepseek-ai/dsh-tool-executor-ptc`（0.2 插件就是这么做的：`[22PLUG]/tool-search-sdk.js:51`、`:61`、`loadRenderers`）。

---

## 6. MCP 连接生命周期（问题 6）

### 6.1 导出逐一作用（0.2.2）

| 导出 | 作用 | 证据 |
| --- | --- | --- |
| `name` | 插件名 `"mcp-client"`（loader 诊断用） | `[22MCP]/src/index.ts:40` |
| `inject` | `['tools']` | `[22MCP]/src/index.ts:43` |
| `Config` | `z.union([stdio, streamable-http])`；stdio 分支字段：`transport/serverName/command/args/env/cwd/toolCallTimeoutMs/startupTimeoutMs?/closeTimeoutMs/expandTemplates/failOnStartupError/maxInstructionBytes?/reconnect?` | `[22MCP]/src/index.ts:161-190` |
| `apply` | **async**；`await connection.ready`（首次连接 + 首次工具同步）之后才返回，所以 **fiber 激活时工具已经可用**。`failOnStartupError: true` 时启动失败**抛错 → Cordis 回滚整个 fiber**；`false`（默认）时**只记日志**、fiber 照常激活（此刻可能**零工具**），后续交给重连 / 等凭据策略 | `[22MCP]/src/index.ts:203-262`（`await connection.ready` @259、条件抛错 @260-261、注释 @254-258） |
| `connectionStatusOf(fiber)` | 读该 fiber 的**稳定状态句柄**（跨 reload 保留，dispose 后仍可读最后状态）；也有 `connectionStatusIn`（内部同款，`status.ts`） | `[22MCP]/src/index.ts:67-69`；`[22MCP]/src/status.ts` `McpConnectionStatusHandle` / `cellsByFiber` WeakMap |
| `probeServer(ctx, config, options?)` | **一次性探活**：连接→读 serverInfo→列工具→关闭；**不注册任何工具、不占用 serverName、不落盘**；失败按阶段（`connect` / `list`）返回而非抛（除非法参数/坏模板/缺 credentials provider） | `[22MCP]/lib/types/probe.d.ts`（`McpProbeOptions`、`McpProbeResult`）；`[22MCP]/src/types.ts` `McpProbeSuccess/Failure` |
| `resolveReconnectPolicy(config?, path)` | 把 raw `reconnect` 归一化成冻结的 `Required<ReconnectConfig>`，**所有默认与边界重判**；配错 → **该实例加载即失败** | `[22MCP]/src/connection.ts:36-48`；`apply` 第一行就调（`[22MCP]/src/index.ts:207`） |
| `assertTemplateSyntax(value, where)` | 校验 `${credential:REF}` 模板语法（配置写入期用），不含取值 | `[22MCP]/lib/types/templates.d.ts`（`credentialRefsIn` / `resolveTemplateString` 同族） |

`ReconnectSchema` 是额外导出（`[22MCP]/src/index.ts:151-156`），供 `dsh-mcp-manager` 复用同一套字段/默认/边界。

### 6.2 没有 `McpClientHost` 时怎么自己挂一个连接

**标准做法（0.2 插件已在生产用的那条路）**：

```js
// [22PLUG]/workspace-runtime.js:249
fiber = connectionCtx.plugin({ apply: mcpClient.apply, inject: mcpClient.inject, name: mcpClient.name, Config: mcpClient.Config }, clientConfig)
```

要点：

1. **`connectionCtx` 必须带你要的作用域 tag**。mcp-client 用 `scopeOf(ctx) ?? ctx.root` 做 `serverName` 唯一性登记（`[22MCP]/src/index.ts:213`），工具也注册进 `scopeOf(ctx)` 那一层。所以先 `createScope(ctx, scopeKey)` 拿到 `scoped.ctx` 再 `plugin`；0.2 插件还额外校验 `scopeOf(connectionCtx) === scopeKey` 与「宿主 `dsh-scope` 模块身份一致」（`[22PLUG]/workspace-runtime.js:207-232`，注释解释了为什么要查模块身份：`createScope` 造的作用域必须被**宿主的** `ToolsService` 认得）。
2. **返回值是 `Fiber & PromiseLike<Fiber>`**（`[CORDIS]/lib/types/registry.d.ts:198`）。可以 `await fiber`，等价 `await fiber.await()`；`fiber.await()` **会重抛启动错误**（`[CORDIS]/lib/types/fiber.d.ts:202`）。0.2 插件就是这么等启动结果的（`[22PLUG]/workspace-runtime.js:263-270`）。
3. **如何判"已连接 / 失败 / 重试中"**：`connectionStatusOf(fiber).current()` 给出六态 discriminated union（`[22MCP]/src/types.ts`）：

   | `state` | 含义 | 附带字段 |
   | --- | --- | --- |
   | `connecting` | 尝试中 | `attempt`（本次故障里已连续失败的次数） |
   | `connected` | 已连接且**当前工具代次已注册** | `toolCount`、`connectedAt` |
   | `reconnecting` | 等退避 | `attempt`、`maxAttempts`、`nextRetryAtMs`、`lastError` |
   | `failed` | 停止自动重连 | `reason: 'gave-up' \| 'reconnect-disabled' \| 'unclosed-generation'`、`lastError?` |
   | `waiting-credentials` | 等凭据 | `lastError` |
   | `closed` | 已关 | `result: McpCloseResult` |
   还有 `onChange(cb): () => void` 订阅（同步按发布序，回调抛错被吞并记日志）；`closure(): McpCloseResult` 独立于连接状态。
4. **可等待的 teardown / 关闭确认**：**有**。
   - `fiber.dispose()` 返回 `Promise<void>`，**settle 即清理完成**（`[CORDIS]/lib/types/fiber.d.ts:110`；cordis 会 await 该 fiber 下所有 effect）。
   - mcp-client 的关闭本身是 effect：`ctx.effect(() => dispose, 'mcp-client.connection')`，`dispose = () => stopping ??= connection.dispose()`（`[22MCP]/src/index.ts:242-251`），并在 `internal/plugin` 卸载事件上提前 `dispose()`（`:247-250`）以释放还在等待回包的启动请求。
   - 关闭**确认度的独立读数**：`McpCloseResult = { closeConfirmed: boolean; cleanupError?: string }`；`handle.closure()` 给"最新一代的清理结果"（未关完时 `closeConfirmed:false`）。下次加载时若上一代没关干净会**直接抛** `previous connection cleanup is incomplete; restart the Host`（`[22MCP]/src/index.ts:238-240`）。
   - 关闭预算 `closeTimeoutMs`（默认 5000）。
5. **工具在该 scope 如何注册**：mcp-client 自己调 `ctx.tools.register(definition)`（`[22MCP]/src/tools.ts:177`），公共名固定 `mcp__<serverName>__<rawName>`（`[22MCP]/src/tools.ts:92`、`:139`）。因此**工具落在 plugin 的 scope 层里**——你不需要自己注册，只需要在目标 scope 里挂 plugin。换新代次时会先注销旧代次再注册新代次（`[22MCP]/src/tools.ts` 头部注释 + `:176-184`）。
6. **注意 `serverName` 是 scope-local 的**（0.2.2）：同一个 `serverName` 可以在**另一个 agent scope** 里复用，但同一 scope 内重复直接抛（`[22MCP]/src/index.ts:59`、`:219-223`）。0.2.1 是**进程内**唯一（`[21MCP]/lib/types/index.d.ts` 注释 "unique across live mcp-client instances"）。

### 6.3 "读这个连接注册了哪些工具"

两代都能用 `ctx.tools.schemas(scopeKey)` 再按 `mcp__<serverName>__` 前缀过滤（0.2 插件：`[22PLUG]/workspace-runtime.js:828-843`）。0.2.2 另可直接 `connectionStatusOf(fiber).current()` 的 `toolCount` 当廉价哨兵（但 `toolCount` 只给数量）。

**"已进入终态"的经验判据（0.2 插件在用的，可直接复用）**：`fiber.state === ACTIVE`（apply 已结束）**且** 这条连接**曾经有过**工具 **且** 现在该命名空间工具数为 0 **且** 连接存活 > 5s。理由：mcp-client 耗尽 `maxAttempts` 后会**注销全部工具并停止重连**，所以"有过、现在没了"才是终态指纹；一个本来就零工具的服务器不该每次挂载都拆掉重建（`[22PLUG]/workspace-runtime.js:288-309`）。

---

## 7. 工具注册与隐藏（问题 7）

### 7.1 注册进哪个 scope

`ctx.tools.register(def, opts?)` 用 `scopeOf(this.ctx)` 决定层（`[22T]/src/index.ts:148-152` → `[22SCOPE]/src/store.ts:231-247`）：**ctx 带 scope tag 就进那个 scope 层，否则进全局层**。名字重复：同层抛（错误文案会提示"for a per-agent variant, register through that agent's `agent.ctx`"，`[22T]/src/index.ts:68-70`）；跨层是**遮蔽**（近的赢，`:219-225`）。

### 7.2 各种"隐藏"手段到底哪个真生效

| 手段 | 0.2.2 是否生效 | 细节 / 证据 |
| --- | --- | --- |
| **`tools.restrict({allow,deny})`（唯一的官方 filter）** | ✅ **真生效**（从声明、查找、调度三处同时摘掉） | 只能 scoped ctx（`[22T]/src/index.ts:164-166`）；只能命名**当前已存在的名字**，未知名**抛错**（`:179-183`，"tools.restrict() names unknown global tool ..."）；只能约束**继承来的**（global + 祖先）层，**本 scope 自己的注册豁免**（`[22T]/src/index.ts:219-225` + docstring `:191-196`；0.2.1 同一语义在 `[21T]/lib/types/index.d.ts:665-671`）；不能命名 `run_code`（`:176-178`）。可见性统一从 `view.visible` 出去，所以 `definitions()`、`schemas()`、`get()`、`executable()`、`describe()` 全部跟着变 |
| **`presentAs('ptc')`** | ❌ **0.2.2 不存在**（0.2.1 才有，且是"整段折叠成 run_code"，不是逐工具过滤） | §1.1、§4.3 |
| **重渲染 SDK 手册** | ✅ 但只影响**手册文本**，不影响 `tools` 声明数组 | 在 0.2.2 只能改 `assembly.sections` 里 `tools:sdk` 的 `text`（§4.2/§5）；`assembly.tools` 在 waterfall 里改不动 |
| **waterfall 里过滤 `tools`** | ❌ 0.2.2 静默无效 / ✅ 0.2.1 有效 | §4.2（含实测） |
| **`guard`（执行期拒绝）** | ✅ 但**模型看得见** | `guard` 只在 pipeline 里拒绝调用（`[22T]/src/index.ts:384-401`），不改清单。0.2 插件用它给"未发现的延迟工具"返回带指引的拒绝（`[22PLUG]/tool-search-runtime.js:1345`、注释 `:7`） |
| **`tools.register` 的 `when` 条件** | ✅ **0.2.2 新能力，且是"真隐藏"** | `when` 在 `resolve()` 里被求值，false 的工具**既不进声明也不进调度**（`[22T]/src/contracts.ts:116-125`）；但**注意**：`executable(name, scope)` 在**没有** `toolSet` 时把**带 `when` 的工具一律视为不可用**（`[22T]/src/index.ts:251-255`），所以别拿它当"有没有注册"的判据 |
| **`setExecutor` 自造 executor** | ✅ 最彻底（`describe` 想回什么就回什么） | 但每 scope 只能一个（`[22T]/src/index.ts:328` 抛 "Only one tool executor may be registered in each scope"），且要自己实现整批执行 |
| **`assembly.tools` 后处理（装饰 `systemPrompt.assemble`）** | ✅ 有效，但**不是宿主公开 hook** | 0.2 插件的做法：`Object.defineProperty(target,'assemble',{value: wrapper})`，用 `Symbol.for('cordis.original')` 解包 Cordis 服务代理（`[22PLUG]/tool-search-adapter.js:28`、`:147-175`、`:75-78`）。它把这一层明确定性为"兼容桥，不是公开 hook"（`:14-23`），并自报诊断码 `PRESENTATION_CHAINED` / `PRESENTATION_REPLACED` / `PRESENTATION_SERVICE_UNAVAILABLE` |

### 7.3 0.2 时代"未发现工具"实际怎么藏（可复用结论）

`[22PLUG]/tool-search-presentation.js` 的不变量很干净：`V = A − (M − D)`（只在 **A = 宿主已发声明** 上摘掉「策略选为延迟 且 本 agent 尚未发现」的那些），可用作 0.3 的规格：

- 摘 `tools`：`visibleTools()` @`:62-64`（黑名单，刻意不用白名单，免得误删别人的 provider 工具，注释 `:55-56`）
- 没有可搜的东西时**连搜索入口一起摘**（`:111-114`）、并清空引导段 `maskSection()` @`:72-75`
- 追加目录段/能力段（`:117-126`）
- `mode === 'ptc'` 时裁 `tools:sdk`（`:128-137`），**裁剪失败必须回退原文**（`:133-136`，注释 "少签名的手册比不裁更坏"）
- **零干预时返回原 assembly 引用**（`:138-139`），宿主按引用判变化
- 契约破损（`assembly.tools` 不是数组）→ 原样放行 + 诊断 `ASSEMBLY_WITHOUT_TOOLS`（`:97-102`）

`restrict` 的**时序坑**（0.3 必须保留这个处理）：因为 `restrict` 只能命名**当前已知**的工具，MCP 还在异步注册时算出来的 deny 一定不全，所以必须在 **`tools/change` 之后重算**；0.2 插件的注释把这点写死了：`[22PLUG]/workspace-runtime.js:1156-1160`（"`restrict()` 是作用域层上的登记…MCP 仍在异步注册时可能还看不到，所以 `tools/change` 到达后也要重算"），并且**失败时不记 key**（`:1146-1154`，避免"以为已应用"导致永久补不上）。

---

## 8. 0.2.1 ↔ 0.2.2 差异清单（只列影响本插件的）（问题 8）

### 8.1 legacy 归属（**先纠正一处**）

**legacy = 0.2.1-rc.5；modern = 0.2.2-rc.5。**

能力指纹（与 0.2 插件 `detectToolsGeneration` 完全一致）：

| 代次 | 指纹 | 证据 |
| --- | --- | --- |
| legacy / 0.2.1 | `tools.presentAs` \|\| `tools.sdkSchemas` \|\| `tools.modeFor`；`system-prompt/assemble` 载荷**带 `tools`** | `[21T]/lib/index.js:2911/3123/2862`；`[21SP]/lib/index.js:395` |
| modern / 0.2.2 | `tools.resolve` && `tools.definitions`；载荷**不带 `tools`**，工具由 `systemPrompt.tools(provider)` + executor 提供 | `[22T]/src/index.ts:264/305`；`[22SP]/src/index.ts:125-129/688` |

⚠️ `[22PLUG]/tool-search-adapter.js:5-12`、`tool-search-presentation.js:5-6`、`tool-search-runtime.js:896` 的**散文把 rc 号写反**（称 legacy 为 "rc.5"、modern 为 "rc.1"）。代码判定是对的，文字标签是错的。

### 8.2 影响本插件的差异（目录 / 步骤 / 呈现 / SDK / 连接）

| # | 维度 | 0.2.1-rc.5 | 0.2.2-rc.5 | 对本插件的处置 | 证据 |
| --- | --- | --- | --- | --- | --- |
| D1 | 呈现模式 | `tools` 行 `mode: 'native'\|'ptc'`（默认 native）+ per-scope `presentAs` | `mode` **已删**（`z.never()`，传值报错）；模式 = "选了哪个 executor" | 0.3 不能再读写 `mode` 配置；不要写 `mode: ptc` | `[21T]/lib/index.js:2762-2765` vs `[22T]/src/index.ts:101-104` + 探测 5 |
| D2 | PTC 归属 | 内建在 `dsh-tools`（`run_code` transport、`SDK_RENDERERS`、`sdkSection`、`collapseSection`） | 全部搬到 **`dsh-tool-executor-ptc`**，通过 `setExecutor` 挂载 | 判定"是否 PTC"不能再问 `modeFor`；要问"选中 executor 的 `describe()` 是否只回 `run_code`"或读 assembly 形状 | `[21T]/lib/index.js:2614-2618/2803-2806/2840-2855` vs `[22PTC]/src/index.ts:35-58/112-114` |
| D3 | SDK 渲染器位置 | `@deepseek-ai/dsh-tools` 根导出 | `@deepseek-ai/dsh-tool-executor-ptc` 根导出（dsh-tools 已无） | import 目标必须换；旧路径会得到 `undefined` 而不是报错 → 要显式校验 | §5、探测 2/3 |
| D4 | 步骤准入 | **不存在**（`ToolSet`/`toolSet` 全无；assembly 只带 `scope`+`signal`） | `tools.resolve()` → `ResolvedToolSet`；经 `AssembleContext.toolSet` / `ToolBatchInput.toolSet` / `ToolExecutionInput.toolSet` 三路下发 | 0.2.1 上只能"注册表视图"，没有步骤概念；0.3 若是 0.2.2 语义，**必须**用 `toolSet.view(agent)` 才能与宿主声明一致 | `[21T]/lib/index.js` 全文无 `toolSet`；`[22T]/src/contracts.ts:128-137/190` |
| D5 | 声明读取 API | `schemas(scope)`（ptc 下**含** `run_code`，`:3075`） | `definitions(scope, toolSet)` + `schemas(scope, toolSet)`（**永不**含 `run_code`） | 0.3 的"取清单"要按 `definitions` 走；旧 `schemas(scope)` 在 0.2.1 ptc 下会多一个 `run_code` 需过滤 | `[21T]/lib/index.js:3075/3119` vs `[22T]/src/index.ts:305-318` |
| D6 | waterfall 权限 | 载荷含 `tools`，返回值即最终 → **可过滤 tools** | 载荷无 `tools`，`tools` 被宿主贴回 → **过滤无效**；只能改 `sections` | 0.3 在 0.2.2 上做"从模型可见面移除"只有三条路：`restrict` / `when` / 装饰 `systemPrompt.assemble` | §4.2（含实测） |
| D7 | 条件注册 | 无 | `register(def, { when })`，false 时**声明与调度同时摘除**（"真隐藏"） | 0.2.2 上"未发现"最干净的表达就是 `when`；但**注意** `executable()` 无 `toolSet` 时把带 `when` 的工具当不可用 | `[21T]/lib/index.js:2974`（单参）vs `[22T]/src/index.ts:128` + `[22T]/src/contracts.ts:116-125` |
| D8 | 执行入口 | `tools.execute(exec: ToolExecutionInput)` 单条（registry 自带 pipeline，`executionMode` 公开） | `tools.execute(input: ToolBatchInput)` 整批（委托 executor；`executionMode` 消失，pipeline 移到 `dsh-tools/pipeline`） | 任何"直接调 tools.execute 单条"的代码在 0.2.2 完全不成立 | `[21T]/lib/types/index.d.ts:724/766` vs `[22T]/src/executor.ts:85`、`[22T]/lib/types/pipeline.d.ts:35/158` |
| D9 | `ToolGuard` 返回 | `string \| undefined` | `string \| ToolGuardDenial \| undefined`（可带 `info` 结构化身份） | 旧守卫代码不变即可；新代码可返回 `{reason, info}` | `[21T]/lib/types/index.d.ts:522` vs `[22T]/src/contracts.ts:410-418` |
| D10 | 错误类型 | `ToolNotFoundError`（无第 2 参） | 多 `reachableFrom` 参数，用于"名字可见但只能经 run_code 到达" | 0.2 插件不依赖该文案；0.3 若断言文案需放宽 | `[21T]/lib/types/index.d.ts:397-405` vs `[22T]/src/contracts.ts:292-308` |
| D11 | MCP 连接：观测性 | **无** `connectionStatusOf`、无 `status.d.ts`、无 `probeServer`、无 `assertTemplateSyntax`、无 `credentials/`、`deadline/`、`diagnostic/`、`generation/` | 全部**新增**；状态六态 + `closure()` + `onChange` | 0.2.1 上只能靠 `fiber.state` + `tools.schemas(scope)` 推状态；0.3 应优先走 `connectionStatusOf` | `[21MCP]/lib/types/` 文件清单（仅 `index/connection/server-context/tools/transport`）vs `[22MCP]/lib/types/`（含 `status/probe/templates/credentials/deadline/diagnostic/generation/types`） |
| D12 | MCP 连接：配置字段 | 无 `startupTimeoutMs` / `closeTimeoutMs` / `expandTemplates`；`serverName` **进程内**唯一 | 三者都有；`serverName` **scope 内**唯一；新 peer（可选）`@deepseek-ai/dsh-credentials` | 0.3 写配置时不能带 0.2.1 不认的字段（反之 0.2.1 的"全局唯一"假设在多 agent 场景下要自己防撞） | `[21MCP]/lib/types/index.d.ts:25-79` vs `[22MCP]/src/index.ts:74-190`、`[22MCP]/src/index.ts:59/213-233` |
| D13 | MCP 连接：启动语义 | `apply` async，`failOnStartupError` 才抛 | 同，但多了"上一代没关干净就拒载"（`unclosed-generation`/启动拒绝） | 0.3 的"重连/重挂"路径要处理这个失败态 | `[22MCP]/src/index.ts:238-240/254-262` |
| D14 | `systemPrompt` 其他 | `section`@250 / `getSectionOrder`@256 / `getContextOrder`@262 / `context`@269 / `suppressRuntimeContext`@276 / `tools`@284 / `variable`@293 / `refreshContext`@304 / `assemble`@314 —— 与 0.2.2 **同构** | 同（0.2.2 只是把 waterfall 载荷拆成 `PromptPresentation`（无 `tools`），并在 waterfall 之后贴回 `tools`） | 差异**只在 waterfall 载荷**（D6），方法面无需改 | `[21SP]/lib/types/index.d.ts:250-314` vs `[22SP]/src/index.ts:482-696` |
| D15 | cordis | 4.0.5 | 4.1.0（`Fiber & PromiseLike<Fiber>`、`FiberState`、`symbols.original`） | 0.2.1 上 `await fiber` 语义未核（**未确认**）；两代都可用 `fiber.state` | `[21MCP]`/`[22MCP]` package.json peer `~4.0.5` vs `~4.1.0` |

---

## 9. 明确"未确认"的点（别当事实用）

1. **0.2.1 的 `system-prompt/assemble` 未做运行时验证**——只做了静态（`[21SP]/lib/index.js:395/399`）。0.2.1 树里 cordis 是 4.0.5，与 h02 的 4.1.0 混跑会破坏模块身份，故未跑。结论"载荷带 tools 且返回值权威"由源码结构唯一确定，但**没有实测背书**。
2. **0.2.1 的 `connectionStatusOf` / `probeServer`** 确认**不存在**（`[21MCP]/lib/types/` 无对应声明文件、`index.d.ts` 无该导出）；但 0.2.1 是否在别处以别的名字暴露连接态，**未穷举**。
3. **`systemUpdates`**：在 0.2.1/0.2.2 的 `dsh-system-prompt` 与 `dsh-tools` 中**均未发现**该字段/概念。若你手里的 0.2.2 文档提过，可能来自更外层（session/request header），**本报告未覆盖**。
4. **0.3 宿主（0.3.0-rc.1）的对应接口**：本报告**不涉及**，见 `R0-03-CALLSITES.md`；本文只给 0.2 侧的真相基线。
5. **`tools.view()` 是 private**：0.2.2 源码 `private view`（`[22T]/src/index.ts:199`），运行时在原型上（探测 1）。用它属于"私有面"，与 0.2 插件的自我约束一致（`[22PLUG]/tool-search-host.js:4-11`：`modeFor`/`sdkSchemas` 都是 private，靠 feature-detect）。
6. **`Agent` 与 `ScopeKey` 的类型关系**：`ScopeKey = object`（`[22SCOPE]/src/index.ts:15`），Agent 是 `createScope(loopCtx, agent)` 的 key（`[22LOOP]/src/agent.ts:148`），故 `definitions(agent)` 成立；但 `Agent` 类型本身**并未** `implements ScopeKey` 的显式声明（**未见**），属结构性兼容。

---

## 10. 给 0.3 适配的落点（只写有证据的）

| 需求 | 0.2.2 上唯一可行解 | 备注 |
| --- | --- | --- |
| 取"某 agent 看得见的工具" | `tools.definitions(agent)` / `tools.schemas(agent)`；步骤内加 `toolSet` | `schemas()` 无 scope = 全局全集，**不是** agent 视图 |
| 取"本步已声明集合" | `AssembleContext.toolSet`（tools provider / section text / waterfall 第 2 参）或 `exec.toolSet` | `toolSet.view()` 必须传 exact agent |
| 从模型可见面移除 | ①`restrict({deny})`（只能已存在名、只能继承层、须在 `tools/change` 后重算）②`register(def,{when})` ③装饰 `systemPrompt.assemble` 后处理 `tools` | waterfall 里改 `tools` **无效** |
| 裁 SDK 手册 | 替换 `assembly.sections` 中 `name==='tools:sdk'` 的 `text`，用 `@deepseek-ai/dsh-tool-executor-ptc` 的 `renderToolsSdk(Py)` | 渲染器**不在** dsh-tools |
| 判断 PTC | 看选中 executor 的 `describe()` 是否只回 `run_code`（native executor 回全量） | `modeFor` 已不存在 |
| 挂 MCP 连接 | `createScope` → `scopeKey` → `scoped.ctx.plugin({apply,inject,name,Config}, cfg)` → `await fiber`；状态 `connectionStatusOf(fiber)`；关 `await fiber.dispose()` + `closure().closeConfirmed` | 工具自动进该 scope；`serverName` scope 内唯一 |

---

**报告边界**：本次只写这一个文件；未修改任何产品源码；未在仓库里跑 pnpm/node 安装；只在 `D:\sudy\dsh-verify\h02` 下跑过只读 `node -e` 探测。

# W0 结论：DSH 0.3.0-rc.1 公开接入可行性

状态：**基础机制 Go，不是产品验收通过**。日期 2026-12-13。现场：node v26.14.0；项目工作树 `feat/dsh-0.3-adaptation`；DSH 只读参考 `bb6cdc3`。

2026-12-13 收口说明：以下保留当时原型事实。后续产品装配尚有 Agent 有效候选、Native 全局隐藏、MCP 关闭确认及 PTC 真实程序执行缺口，W0 不替代它们的验收；“PTC 同程序可保留”是机制结论，不是程序执行已经通过。当前目标已纠正为同一个最新版插件兼容 DSH 0.2/0.3，内部薄适配、同制品双宿主验收；本文只记录 0.3 机制，不限制整个包只支持 0.3，见 [当前计划](<PLAN.md>) 与 [准确状态](<STATUS.md>)。

证据脚本：[`.tmp-w0/w0.mjs`](../../.tmp-w0/w0.mjs)（gitignored，可重跑：`node .tmp-w0/w0.mjs`）。组成是真实 0.3 制品（`@deepseek-ai/dsh*@0.3.0-rc.1`、cordis 4.2.0），只有 LLM 适配器按宿主测试约定脚本化，无 API key、无收费调用。

## 1. 制品与模块身份（E1）

| 检查 | 结果 |
| --- | --- |
| npm `dist-tag` | `latest`=`0.2.2-rc.5`（旧 Desktop），**`next`=`0.3.0-rc.1`**。`npx @deepseek-ai/dsh` 会装到旧宿主，必须显式钉版本 |
| `@deepseek-ai/dsh-tools` 运行时出口 | `ToolStep`/`NativeToolRegistry`/`AgentToolRegistry`/`ToolEntries`/`ToolExecutionPipeline` 只在 `./pipeline` |
| 包根同名出口 | 运行时为 `undefined`（type-only）——机械替换 `schemas/definitions` 为 `getAll` 会踩空 |
| Cordis 物理身份 | 宿主侧与各 peer 解析到同一 realpath（`@deepseek-ai/cordis@4.2.0`） |
| dsh-scope 物理身份 | 同上，单一 realpath |

## 2. 目录：独立目录 scope 的 Native root（E2）— 源码候选已实跑通过

做法：`createScope(ctx, ownKey)`（不设 parent，不在任何真实 Agent 祖先链上）→ 在该 scope `ctx.tools.setRoot(new NativeToolRegistry())` → 直接 `registry.getAll(agent)` 读取。

实测结论：

- 目录结果与真实 Agent 的可见集合**逐项同身份**（`===`），顺序一致，含 3 类真实条件：同 scope 遮蔽、`tools.restrict({deny})`、`AgentToolRegistry` 条件工具。
- 真实 Agent 的 `getAll` 在目录 root 装载前后逐项相同，`ToolStep.capture()` 声明集合不变。
- **装载期间跑真实回合**：工具调用仍走真实 Agent root，结果无 `UNKNOWN_TOOL`。
- 目录 root 自己的直接注册不会进入真实 Agent 视图；读取不产生 inclusion cycle。
- 目录 scope 卸载后真实 Agent 视图不变。
- 目录 scope key 不在 Agent 的 `scopeChainOf` 链上。

由此可行的是：**目录 source = 自有独立 scope 的 Native root + 直接调用 `getAll(agentScopeKey)`**。不是 `ctx.tools.getAll(agent)`（在 PTC root 下只返回 `run_code`）。

## 3. 自有 MCP 与官方 manager 共存（E3）

- 官方 `ctx.mcpManager` 在根 ctx 创建自己的 `mcpClientHost`，`list()` 只列它自己的条目。
- 根上 `new McpClientHost(ctx)` 抛“重复服务”。
- **只换 `createScope` 不隔离服务标签同样抛重复服务**——`createScope` 本身不隔离 Cordis 服务，方案判断得到实测确认。
- 在自有 scope 上 `ctx.isolate('mcpClientHost', Symbol(...))` 后每个连接一份 Host：两个项目同时挂同名 `serverName: 'proj'` 成功，工具公共名相同但**定义对象不同**（`echo:A` / `echo:B`），状态 `connected`，关闭 `closeConfirmed`。
- 同一 scope 内重名 `serverName` 仍互斥（`ready` 拒绝，文案 `already in use`）。

## 4. 文本与请求（E4）

- 注册的 `systemPrompt.section()` 文本、以及 `system-prompt/assemble` waterfall 转换后的文本，都进入**真实请求**的 system 消息与 Session `system/message` 事件。
- waterfall 里把 `tools` 清空**无效**：工具声明由 `ToolsService` 的 provider 决定，`assembly.tools` 来自 provider 而非 waterfall。
- 请求里的工具清单与 `ToolStep.capture()` 声明集合一致。
- 注册 `complete` 段后，waterfall 追加的段被宿主丢弃（宿主最终提示词权威）。

## 5. 步骤准入与 PTC 时机（E5 + E6）

Native（真实 loop）：

- 模型响应期间新注册的工具，本步骤调用返回 `UNKNOWN_TOOL`；**下一步**请求才声明它，下一步可正常调用。
- 根因：`ToolsService.execute()` 以 `ToolStep.declares(entry)`（身份相等）准入；声明集合在步骤开始时捕获。

标准 PTC：

- 直接条目只有 `run_code`；`run_code` 不能当目录。
- 步骤绑定在组装时 pin：`bindings(agentScope, toolStep)` 第一次读取后固定，之后新注册的 binding 不进入该 step 的 bindings/SDK；`bindings(agentScope)` 活值能看到。
- 真实 PTC 组成的请求：SDK 段确实进入 system 文本；`request.tools` 只有 `run_code`。

**E6（关键修正）：** PTC 的"模型可见面"是 `tools:sdk` 这段**文本**，而绑定在步骤开始时已全部固定。在 `system-prompt/assemble` waterfall 里按"已发现集合"重新渲染该段（用宿主导出的 `renderToolsSdk(schemas, programFormat)`）后：真实 PTC 请求里只出现已发现的工具，未发现的工具不出现在 SDK 文本中，但两个注册/绑定都还在。

因此：

- **PTC 的"搜索后同一程序可调"可以保留**：工具照常注册（步骤快照里可绑定），SDK 只展示已发现集合，搜索工具本身作为 binding 返回 schema，程序随后即可调用。
- **Native 的"搜索后可用"本来就是下一步**：模型拿到搜索结果后必然在下一个 assistant 步骤才发调用；1.x 与 0.3 在这一点的模型可见时机一致。唯一的差别是 0.3 会拒绝"模型猜一个从未声明的名字"这种调用——那是宿主刻意收紧的准入，不是产品承诺。
- 保存 PTC 同程序能力不需要替换 root、不需要私有 API；用到的都是公开出口（`systemPrompt/assemble` 事件、`renderToolsSdk`、`Text` 段字段保留）。

## 6. 对实施的直接影响

| 切片 | 结论 |
| --- | --- |
| W1 目录 | 用 E2 路线；`projectToolSchema(definition, true)` 保留 lossless 错误边界 |
| W1 MCP 列表 | 无会话也能读：`tools.getAll(connectionScopeKey)`；自有实例状态用 `McpClientHost` 的 `ready` handle |
| W2 ToolSearch | Native：注册集合驱动 + 宿主 `tool-addition/removal`（下一步声明）；PTC：保留全部绑定、按已发现集合重渲染 `tools:sdk`（同程序可用） |
| W2 PTC | 同程序承诺保留；不再需要旧 `sdkSchemas`/`modeFor` 私有面 |
| W3 manager | `ctx.mcpManager.list()` 只读来源可行；写入一律拒绝 |
| W5 准入 | `engines.dsh` 必须精确 `0.3.0-rc.1`；不能只写 `^0.2.x` 旧范围 |

## 7. 未验证 / 明确不做

- 未跑真实程序执行（PTC 同程序调用结果的运行时实证）——需 `dsh-ptc-runtime-node`，留到 W2。
- 未验证宿主的 `systemUpdates` 重试/压缩重建路径（W2）。
- 未启动真实 `dsh` profile 与浏览器（W5）。
- 不修改 DSH 源码、不替换真实 Agent/preset 的 execution root、不占全局 PTC initializer。

# 单包双代兼容架构边界（DSH 0.2.2 / 0.3.0）

更新：2026-12-14 · 支持窗口：`>=0.2.2-rc.4 <0.4.0`（覆盖 `0.2.2-rc.4`、`0.2.2-rc.5`、`0.3.0-rc.1`；`0.2.1` 及更早留在 npm `1.16.4`）。

> 本文件只描述最终目标结构与不变量；待修缺陷与实施切片见 [PLAN.md](PLAN.md)，现状见 [STATUS.md](STATUS.md)。

---

## 1. 总体分层

一个包名 `dsh-toolbox-ui`、一个 2.x 版本、一份 `.tgz` 制品。UI、RPC（57 方法）、搜索索引、统一加载策略、发现状态、技能授权与项目共享池全部共用；两代宿主差异收敛在 6 个有界接缝模块内：

```text
dsh-toolbox-ui@2.x（单一发布制品）
├─ 共用业务层：UI / RPC / 索引 / 策略 / 发现状态 / 技能 / 项目共享池状态机
└─ 宿主边界层（初始化时按公开能力判定一次，专有模块懒加载）：
   ├─ lib/host-generation.js       代次判定（REGISTRY=0.3 / DEFINITIONS=0.2.2 / 其余报错）
   ├─ lib/host-step.js             不透明步骤句柄（0.3 ToolStep / 0.2.2 ResolvedToolSet）
   ├─ lib/tool-catalog.js          唯一只读工具目录与 lossless Schema 投影（装配期预热）
   ├─ lib/tool-search-adapter.js   提示词呈现端口（0.3 waterfall / 0.2.2 assemble-decorator）
   ├─ lib/tool-search-sdk.js       PTC SDK 渲染器按代懒加载（dsh-tool-registry-ptc / dsh-tool-executor-ptc）
   ├─ lib/mcp-connection-host.js   0.3 官方 McpClientHost 挂载与状态归一
   ├─ lib/mcp-connection-fiber.js  0.2.2 ctx.plugin + connectionStatusOf(fiber) 挂载与状态归一
   └─ lib/host-mcp-servers.js      0.3 ctx.mcpManager 只读来源（0.2.2 明确 absent）
```

---

## 2. 两代隐藏机制与候选集真值矩阵（核心不变量）

**绝对禁止跨代混用隐藏机制**（把 0.3 的注册扣留挂到 0.2.2 上是 A1 死锁的根因）：

| 维度 | DSH 0.2.2（`DEFINITIONS`） | DSH 0.3.0（`REGISTRY`） |
|---|---|---|
| **项目 MCP 工具投射** | **全量注册**进 `agent.ctx.tools`（不挂 `setToolVisibility`） | **Native**：按 `isVisibleFor` 注册/撤销；**PTC**：全量注册（保证同程序绑定） |
| **Native 声明隐藏落点** | `assemble-decorator`（`declarationMask: true`），从 `assembly.tools` 黑名单摘除 `managed − discovered` | **项目层**：注册集合控制；**继承层（全局/内置）**：per-agent 独立 `agent.ctx.tools.restrict({ deny })` disposer（与 `workspace exclude` 分离、取交集） |
| **PTC 隐藏落点** | 全量保留绑定；仅重渲染裁剪 `tools:sdk` 文本（支持 TS / Python） | 全量保留绑定（绝不挂 ToolSearch `restrict`）；仅重渲染裁剪 `tools:sdk` 文本（TS） |
| **候选集真值** | `catalog.definitions(agent, step)`（天然遵守 `exclude`/restrict/`when` 与项目作用域） | **PTC**：`catalog.definitions(agent)`；**Native**：`catalog.definitions(agent)` ∪ 本插件扣留的项目定义 ∪ 本插件 `toolSearchDenied` 中仍有效的继承定义 |
| **模式判定 `modeOf`** | `assembly.tools` 含 `run_code` → `ptc`，否则 `native`；仅缓存权威观测，不写死无步骤猜测 | `ToolStep.declarations` 含 `run_code` → `ptc`；无步骤时实时查 `ctx.tools.getAll(agent)` 但不写死缓存 |
| **策略热更新 / 发现提交** | 视图按 `revision` 下一次组装自动自愈 | 除视图自愈外，同步调用 `resyncAllLiveAgents` 对齐项目注册与 Native `toolSearchRestrict` |

---

## 3. 目录与模块身份不变量

1. **装配期预热**：`toolCatalogFor(ctx)` 在网关构造、`installAgentRuntime`、`installToolSearchRuntime` 装配期主动初始化，确保不漏启动早期 `tools/change` 且尽量早于首次同步读取就绪。
2. **跨模块 Symbol 身份**：`dsh-scope` 的 scope key 是模块私有 Symbol。凡宿主存在 `ctx.loader.import` 时，`catalog.own(scopeKey)` 绝不退回本包 `localScopeParentOf`（未就绪时必须返回 `UNSUPPORTED`，而不是拿错误模块实例静默判错归属）。
3. **lossless 校验不旁路**：两代均导出 `projectToolSchema(definition, true)`，绝不自建投影绕过 Malformed Schema 校验。

---

## 4. MCP 连接生命周期与 `ctx.mcpManager` 边界

1. **统一状态源**：两代项目连接均消费官方结构化句柄 `{ current(), onChange(), closure() }`。
   - `waitForConnectionReady` 必须在 `finally` 释放 `onChange` 订阅，超时或取消绝不泄漏监听。
   - `retireSharedConnection` 消费关闭结果：`closeConfirmed !== true || cleanupError !== undefined` 时标 `cell.blocked`、清空 `cell.disposing`、阻止自动重建，并在 `projectConnectionsView` 中如实报告 `state: "blocked"`；仅手动重连可解除；`entry.scoped.dispose()` 在 `finally` 幂等执行，防止 scope 泄漏。
2. **`ctx.mcpManager`（只读来源）**：
   - 区分 `absent: true`（0.2.2 或精简组合无此服务）与 `error`（服务存在但 `list()` 抛错，UI 必须显式提示）。
   - 写操作守卫覆盖全部全局写入口（`add`、`update`、`setDisabled`、`reconnect`、`removeServer`、全局 `setDefer`、`importJson`/`importSource`、`installBuiltins`），但**绝不拦截项目作用域（带 `wsPath`）的同名服务器操作**。
   - 全局服务器名统一口径（`allMcpEntries` ∪ `hostMcpServerNames`）服务于项目 `exclude`（`denyForExclude`）、ToolSearch 归属与「工具」页分组，避免「UI 显示已屏蔽、实际未拦截」的静默失配。
   - 自有行与宿主行同名时保留自有行并向 UI 展示 `hostShadowed` 提示；`configured === false` 的宿主清理残留行明确标示状态。

---

## 5. 客户端与统计边界

1. **客户端 i18n 与生命周期**：所有宿主侧给前端展示的状态/原因文本均走词典 `t()`（中/英/俄三语齐备）；`wireLocale` 在 `apply` 的首个 `await` 前接线，迟到走 `ctx.inject(['locale'])`，卸载时复位 `localeWired`；绝不在 React 组件挂载 effect 里写宿主 store。
2. **0.3 客户端偶发 React #185**：已定位为宿主自身 `LocaleRuntime.publish → ShortcutRegistry.refreshLabels → store.set` 嵌套更新风暴，不属于本插件缺陷；保持诚实说明，不加脆弱绕过。
3. **上下文统计**：系统提示词按存活节点合计（过滤 0.3 压缩/重建产生的空内容 `content: []` 替换墓碑）；提示词规模统一按 `input + cacheRead + cacheWrite` 计算。

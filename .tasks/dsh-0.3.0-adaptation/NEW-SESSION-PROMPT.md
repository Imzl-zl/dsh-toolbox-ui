# 新会话实施提示词（dsh-toolbox-ui 2.0.0 审计缺陷收口）

复制下方代码块全部内容到新会话即可开始实施。

```text
请在这个新会话中，直接基于既有未提交工作树实施 dsh-toolbox-ui 2.0.0 发版前审计缺陷的修复、回归测试与双代真机验收；不要重新写方案或泛泛审查。

先完整读取以下三份现行文档（它们是唯一真值，旧文档已归档到 archive/）：
@"D:\sudy\github\dsh-toolbox-ui-0.3\.tasks\dsh-0.3.0-adaptation\PLAN.md"
@"D:\sudy\github\dsh-toolbox-ui-0.3\.tasks\dsh-0.3.0-adaptation\DESIGN.md"
@"D:\sudy\github\dsh-toolbox-ui-0.3\.tasks\dsh-0.3.0-adaptation\STATUS.md"

工作现场与红线：
- 唯一可写代码树：D:\sudy\github\dsh-toolbox-ui-0.3（分支 feat/dsh-0.3-adaptation，基线 HEAD 6efefa2，直接续接未提交改动，严禁 git reset / git clean）。
- 主工作树 D:\sudy\github\dsh-toolbox-ui 与 DSH 参考源码 D:\sudy\github\deepseek-harness 只读，严禁修改，严禁删除任何其他未跟踪任务或记忆目录。
- 严禁触碰用户现用 Desktop 或真实 profile；所有隔离树/临时家目录放在仓库外 D:\sudy\dsh-verify\；不要就地修改 pnpm 安装树里的硬链接文件。
- 全程不要 git commit、git tag、git push、merge 或 npm publish；停在可审核的未提交工作树与最终验收报告。
- PowerShell 禁止使用 $home/$host/$pid/$pwd 等只读自动变量；批量改文件前注意保留未跟踪文件。
- 注意 test/tasks-spec-integrity.test.mjs 会扫描 lib/test/scripts/docs 中的 D1/D2... 编号，写源码注释与随包文档时不要引入未在 SPEC 注册的 D<数字> 编号。

按 PLAN.md 的 S1 → S5 顺序推进（每个切片先写能复现缺陷的失败回归，再做最小结构修复）：

1. S1（P0/P1 核心边界 — A1、A3、B3）：
   - 取消 0.2.2 上错误的注册级隐藏：setToolVisibility 仅在 0.3（TOOLS_SHAPE.REGISTRY）挂接；0.2.2 项目 MCP 工具全量投射，隐藏统一走 assemble-decorator / tools:sdk / guard。
   - modeOf 只缓存权威步骤观测（0.2.2 assemblyTools、0.3 ToolStep.declarations），不再把无步骤期猜测写死进 assembledMode。
   - 清理 viewFor 里重复调用 buildToolSearchView（白建两次 BM25 索引）的补丁；真正晚连时的诚实提示改轻量判据，并修正 deferredUnavailableMessage 去掉写死的 "for this project"。
   - 修正 toolCandidatesFor：0.2.2 走 catalog.definitions(agent, step)；0.3 PTC 走 catalog.definitions(agent)（消除 exclude/Preset/AgentToolRegistry 导致的 tools:sdk premise-mismatch）；0.3 Native 走 catalog.definitions(agent) ∪ 本插件自己隐藏的项目与继承工具定义。
   - 修复 tool-catalog.js：有 ctx.loader.import 时，scopeModule 未就绪前 own() 必须返回 UNSUPPORTED，绝不回退插件本地 localScopeParentOf；在网关构造、installAgentRuntime、installToolSearchRuntime 预热 toolCatalogFor(ctx)。
   - 先补两条必红回归再修：① 0.2.2 完整网关 + installAgentRuntime + AgentLoop 的 Native 与 PTC 首轮按需项目 MCP 搜索并真实调用；② 0.3 含 workspace exclude + Preset restrict + AgentToolRegistry 条件工具的 Native/PTC 测试（断言不泄漏且 PTC tools:sdk 成功裁剪）。

2. S2（P1 — A2、A4）：
   - 先用真实 0.3 agent-loop 集成测试验证：仅对 0.3 Native Agent（绝不触碰 PTC）挂独立 per-agent agent.ctx.tools.restrict({ deny }) disposer（与 workspace exclude 分离取交集），确认：① 步骤 1 request.tools 真的不含未发现的全局 MCP/内置按需工具；② 盲调仍命中 tools.guard 返回自愈提示且不误触发审批；③ tool_search 发现后步骤 2 出现 tool-addition 且调用返回 nonce；④ 不解除 workspace exclude 或其他 restrict。若实测遇到 DSH 0.3 硬阻碍，立刻按 PLAN A2 回退条款将 nativeHiding 拆成明确分来源状态并在 UI 标示，不伪报 ready。
   - 新增统一同步出口 resyncAllLiveAgents(ctx)，接到全部 6 处策略写入口（updateToolLoadingSettings / setWorkspaceToolLoading / applyProjectDefer / applyGlobalDefer / update 只翻 defer / updateToolSearchSettings 重装）。
   - 修复 isVisibleFor 与 deferredWorkFor：projectionPort.pending 为真时不调用 stateFor(agent)（防止永久毒化恢复种子），在 projectionPort.ready 后补对齐。

3. S3（P1/P2 — A5、B4、B5、B8）：
   - 统一全局 MCP 服务器名真值（allMcpEntries ∪ hostMcpServerNames）：让 denyForExclude（项目页屏蔽宿主管辖 MCP）、ToolSearch 归属与「工具」页分组都正确识别 ctx.mcpManager 服务器。
   - 修复 setDefer 作用域顺序：先解析 wsPath，仅在全局（!wsPath）时调 rejectHostManaged，不误拒与宿主同名的项目 MCP。
   - 在 externalConflictNames（覆盖 JSON/来源导入与预览）和 installBuiltins 中补充 hostMcpServerNames 冲突拦截。
   - hostMcpServers 区分 absent 与 list() 报错，保留 view.configured === false 清理残留标记；前端 50-mcp-panels.js 真实渲染 hostShadowed、host.error 与 configured===false，修复列表页将 transport:'?' 错标为 stdio 的缺陷（B4）。
   - 把 host-mcp-servers.js 与 index.js:605 的硬编码中文错误/原因迁入中/英/俄三语词典经 t() 渲染（B5），并在 20-locale.js 的 ctx.effect 卸载回调里复位 localeWired（B8）。修改客户端分片后运行 npm run client:write && npm run client:check。

4. S4（P1/P2 — B1、B2、B6、B7、B9）：
   - waitForConnectionReady 在 finally 幂等释放 handle.onChange 订阅（B1）。
   - retireSharedConnection 在 finally 清空 cell.disposing、确保 scoped.dispose() 不泄漏；projectConnectionsView 如实暴露 state: "blocked" 与 blockReason（B2）。
   - 核实 0.2.2 connectionStatusOf(fiber).closure() 契约，收紧 B6 未确认关闭分支并清除 0.2.1 过期注释。
   - context-report.js 的 survivingSystemEntries 过滤 0.3 压缩/重建产生的空内容替换墓碑并补回归（B7）。
   - skills-file-ops 上传测试改用隔离临时根替代扫描全机 os.tmpdir()，消除多套件并发假红（B9）。

5. S5（收口与真机验收 — C1、C3）：
   - 修正 docs/design.md、docs/design.en.md 中的过期矛盾（连接状态语义、第 164 行误写的 modeFor）以及 lib/tool-search-*.js 顶部过期注释；同步 lib/whats-new.js 与 release notes。
   - 跑全套本地门禁（contract:check、client:check、npm test）及三腿宿主矩阵（0.2.2-rc.4 / 0.2.2-rc.5 / 0.3.0-rc.1，跑多腿矩阵前先说明预计耗时）。
   - 重新 pack 同一份 .tgz，装进仓库外隔离的 0.2.2 与 0.3 两个真实 dsh web profile（使用隔离 DSH_HOME，不碰用户现用 Desktop），在浏览器与真实模型会话里跑通 4 组首轮闭环：
     · 0.2.2 标准模式（Native）：按需项目 MCP + 全局 MCP 首轮即搜到并调用
     · 0.2.2 PTC 模式：按需项目 MCP 首轮 run_code 内搜索并调用
     · 0.3.0 标准模式（Native）：按需项目 MCP + 全局 MCP 首轮声明真隐藏、搜索后下一步声明并调用
     · 0.3.0 PTC 模式：按需项目 MCP（含 exclude）首轮 tools:sdk 真裁剪 + run_code 内调用
     以及浏览器面板检查宿主管辖 MCP 展示、无 stdio 误标、三语无漏翻、无新增控制台错误。
   - 结束时更新 STATUS.md 并给出清晰交付报告（已修项与证据、仍存外部限制、制品 sha512、建议发版版本 2.0.0-rc.1 vs 2.0.0 供我确认），绝不擅自 commit/tag/push/publish。
```

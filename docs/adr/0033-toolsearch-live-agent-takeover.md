# 插件重装后重新接管存活 Agent

正常重装与第二轮异常路径均已实施，包括配置损坏、候选读取失败、迟到服务、并发销毁和失败重试。只接管前已被宿主捕获的快照仍属于宿主公开后置接口缺失的边界，见下。

## 问题

完整卸载插件会释放每 Agent 的 Native `tools.restrict` 并删除工作区 Agent 记录。旧实现的新代只订阅未来的 `agent/created`，同步入口也只遍历已被删除的内存表，因此同一存活 Agent 的下一次请求可以重新声明按需工具和项目排除项。用户现场还出现过 27 → 174 个声明工具的放量，但一次工具总数变化本身不能判定根因；隔离真实宿主重装才确认了限制丢失路径。第三方限制在本地复现中仍被拒绝，问题不是“所有限制都消失”。

代次重叠还暴露了两个独立竞态：旧代的 `tools/change` 监听仍推进共享代次，使新代发出的自有写入被误判成外部变化；新代复用旧代 state 时没有替换旧 disposer，旧代退出后仍可能带走新限制。异步建连期间还要求首个有效快照不先泄漏项目工具。

## 决定

Agent 接管只走公开接口和一个幂等入口：

- ToolSearch 策略、发现投影 provider 与 Native 可见性钩子先安装，再安装 Agent runtime。后者在同一个 generation 内**先订阅 `agent/created`，再枚举 `agents.list()`**；`ctx.inject(['agents'])` 处理服务迟到。创建事件与枚举命中的同一 Agent 共享同一个挂载 promise，不重复挂载。
- 接管异步步骤在完成和提交前复核 generation、Agent state 归属与存活性。state 记录创建它的 generation；新代接管旧 state 时释放旧 disposer，再按当前策略重新挂载。旧代清理只释放自己拥有的 state，旧监听在非当前代不再参与工具代次推进。
- `resyncAllLiveAgents` 会接管尚未登记但仍由公开注册表列出的 Agent，而不是只遍历旧表。MCP Gateway 的 `Service.init` 等待发现投影和首次接管完成，确保插件已就绪后第一个新请求快照使用当前策略。
- 接管不包装或改写宿主的 `agents.create/resume`，也不修改 AgentLoop。诊断读取 `toolSearchRestrictionDiagnosticsFor(ctx, agent)`，分别报告接管阶段、最近成功/失败原因、deny 数、项目排除数、workspace 路径与证据 stale 状态。

## 备选

- **包装宿主创建/恢复服务并提前挂限制。** 能缩短部分时序，但会侵入宿主 API、漏掉插件安装前已经存活的 Agent，并依赖不同宿主版本的对象赋值语义；本插件只允许使用公开事件和注册表，因此不采用。
- **卸载时保留全部 Agent state，或不做旧代清理。** 看似最不容易丢限制，但旧 disposer 会引用失效作用域，新代无法区分所有权，最终会释放新代的限制或留下无法回收的项目连接。
- **只重发目录和提示词，下一次工具变化再补 restrict。** 模型会看到搜索指引，但首轮声明仍可能包含整批未发现 schema；这正是要修复的可观察行为，不能算生效。

## 后果

[Native 宿主测试](../../test/tool-search-03-native-hide.test.mjs)在有效配置下验证了完整重装。rc.1 修复前首个重装请求重新声明了 `mcp__globaly__kept` 和 `mcp__globalx__blocked`，修复后声明差集为空。独立的 `global_secret` 始终拒绝。同一存活会话还验证了盲调被 guard 拒绝且不触发审批，重新搜索后下一步能够声明并真实调用。晚装插件、已发现项恢复、运行中新增工具有单独用例。代次重叠用例安装工作区运行时并注入固定策略，验证了限制登记，尚未覆盖新 Gateway 的下一次真实请求。存活 Agent 上的重装也不能证明宿主恢复入口的全部顺序。

首次激活要等待发现投影和初始枚举产生的接管任务。创建监听将异常记入日志，避免单个 MCP 否决会话创建。复核时在 rc.1 上复现了两个例外。项目 JSON 损坏时，挂载跳过了全局限制同步，状态仍可能显示 `adopted`。已应用限制后短暂读不到 Native 候选时，也可能按空集释放限制。排查时应对照实际请求与限制状态。

第二轮已把接管、项目配置、挂载结果与限制分别记账：配置损坏仍先同步独立全局策略，并以 `failed/project-config-invalid` 报告；修复后的重同步会重试。候选不可读保留已有 deny，替换限制先挂新限制再释放旧限制；旧 disposer 释放失败仍由所有者保留，下轮同步/卸载重试。异步任务在代次与 Agent 销毁边界后不再发布，迟到 `agents` 注入进入该代 readiness。真实 rc.1 回归覆盖首个新请求声明、`request/header`、盲调 guard、审批和恢复后的真实调用。

只读核对宿主发行标签 `dsh-v0.4.0-rc.2`（提交 `29eacede0b60be1d4943f53ab40854d55a207ffd`）确认，请求先执行 `ToolStep.capture`，再 `systemPrompt.assemble`，最后进入 `agent/pre-step`。因此插件就绪后新建/恢复的首个新快照可以修复，但并发请求若在接管完成前已被宿主捕获，插件没有公开后置接口改写该快照；这条在途窗口保留为宿主时序限制，不用改快照、猜目标名单或清空会话来绕过。

发版前故障注入复核又补齐了两条边界：workspace exclude 与 ToolSearch restrict 现在共用同一个限制槽（active disposer、retired 重试队列、key/denied/basis 同步清空），避免“释放失败后重试成功，但同 key 命中把实际未挂载报告成 applied”；事务内捕获的外部 `tools/change` 由所有 resync 出口统一排空 dirty 标记，并由事件监听在合并批次前推进工具代次。

第二轮发版前复核把可见性同步收敛为一个 per-Agent 完整事务：所有触发入口都走 `recomputeAgentToolVisibility`，证据过期时先撤下本插件限制读取宿主真实准入，失败则恢复原限制并保留 stale，成功才提交新限制；搜索入口在候选证据过期时先触发同一事务再继续执行，因此恢复读取不依赖下一次外部注册事件。项目配置读取只在 exclude 规则实际变化时再用同一入口对齐，不再额外调用独立同步。插件卸载时，完全释放成功的 state 仍删除；释放失败的 active/retired 句柄与所属 Agent 记录保留，随后由新代接管或 Agent 销毁效果继续重试。见 [`workspace-runtime.test.mjs`](../../test/workspace-runtime.test.mjs) 与 [`tool-search-03-native-hide.test.mjs`](../../test/tool-search-03-native-hide.test.mjs)。

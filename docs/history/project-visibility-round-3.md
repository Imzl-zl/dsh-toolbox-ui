# 第三轮项目级配置与输出精简复审记录

> **历史记录，停止执行。** 以下“已修复”仅限当时样本，行号指当时工作树。当前行为只以 [ADR 0026](../adr/0026-output-compactor-evidence-and-rollout.md)、[ADR 0029](../adr/0029-release-by-real-effect-and-correctness.md)、[ADR 0030](../adr/0030-compactor-mode-owns-builtins.md)与[输出精简设计](../output-compactor-design.md)为准。

2026-12-27 复审，2026-12-28 实施收口。H1–H3 与输出精简 S1、F1–F4 均已在工作树实施并通过定向回归；它们是两个独立验收批次，五版真实安装矩阵与发布收益验收仍未运行。本文保留下面的原始反例与验收要求。

## 2026-12-28 实施记录

**H1–H3 已在工作树实施，尚待五版实机安装矩阵单独验收。** H1 让共享读取器通过公开注册表同时投影旧 `path` 与新 `defaultEnvironmentId` 主目录；根因与取舍见 [ADR 0028](../adr/0028-workspace-entity-projection-and-list-failures.md)。MCP 与 Skill 使用同一授权快照，显式项目读写及 Skill 列表/目标共用规则，写入在排队前、锁内读取前和提交前重新授权；列表故障返回结构化可重试错误，与真实空列表分开。两个临时项目中的独立 MCP/Skill 操作、主目录迁移、附加目录拒绝、旧会话归属、共享配置稳定键、注销、坏环境和未登记路径均由真实 RC.1 `WorkspaceRegistry` 回归覆盖。

H2 将工作区列表与 MCP 主列表独立 settle，失败与真实空列表都带 revision；旧请求晚到不能覆盖新状态，MCP/Skill 均显示三语重试诊断，失效的已选项目或安装目标保持原作用域并禁止操作。H3 已按 [ADR 0027](../adr/0027-pin-five-dsh-prereleases.md) 固定五个宿主、Cordis `4.3.0` 与 Loader/Include `1.3.0`，并迁移全部 `agentLoop.create` 到 `ctx.agents.create`。

**输出精简第三轮也已在工作树实施，尚待发布证据。** 各项都先保留失败反例再修复，保留现有共享规划器、事务、缓存、审计和 WASM 架构：

- S1 将真实运行态与保存意图分开。刷新不再把别的网关保存的 Off 当成当前实例已停用；面板可显式停用或只读同步。同步在 patch 写事务锁内读取并应用，返回结果仍存在 `runtimeMismatch` 时，客户端按失败处理而不提示成功。
- F1 只从宿主 `agents.list()` 唯一确认评估所属会话；无活会话、多会话或归属不一均隐藏详情并拒绝启动/停止。客户端不能再传 `sessionId` 覆盖归属，停止、到期、释放会清空汇总与候选，面板在归属类错误后也保守隐藏旧详情。
- F2 把“来源可确认”作为单命令和管道的共同前提；`cat DATA`、`timeout 1 cat DATA`、`zcat DATA` 等无扩展名和未知包装读取在 Active/Shadow 中逐字节保持不变，零尝试、零旁存。
- F3 统一保护 Git 全局与子命令呈现参数；真实仓库覆盖 `--abbrev=40`、全局 `-c diff.context=30`、`-C/--find-copies`、`--decorate`、仓库配置的 `log.decorate` 与强制分页参数。Rust 对未建模的 copy 元数据和提交装饰头显式保留原文，普通 diff 与已验证的着色正例仍精简。
- F4 让着色 Git log 按展示哈希定位原始 ANSI 块；真实 `output_recall` 逐一回读 5 个提交，并对重复短前缀返回三语歧义错误。

已运行的定向证据：

- H1 组合套件 **154/154**，其中真实宿主文件包含两个临时项目的公开 `WorkspaceRegistry` 回归。`test/workspace-registry-host.test.mjs` 只使用临时项目、公开宿主 API 与项目配置，不读取宿主内部存储。
- H2 `panel-chrome`、`skills-client`、`client-i18n` **106/106**；`client:check` 通过（13 分片 / 14,041 行）。
- H3 包与文档契约 **80/80**、真实宿主工具搜索 **31/31**、Loader/Include 宿主集成 **22/22**；`contract:check`（65 方法）与 `client:check` 通过。
- 输出精简组合套件 **158/158**（host、core、client、recovery、routing、navigation、client-i18n）；Rust 单测 **77/77**。额外真入口回归覆盖多会话评估伪造输入、共享网关同步残余漂移、客户端旧评估状态清理，以及真实 Git copy/decorate 保护。
- 制品、发布与矩阵辅助测试 **23/23**；`contract:check`、`client:check`、`wasm:check`、`git diff --check` 与 ADR 取代检查通过。

定向运行无失败。未运行全量测试、五版真实安装矩阵、真实浏览器、Linux/macOS 实机、大批量评测或付费模型验证；未修改真实 Desktop 安装或用户 profile。发布门槛仍未满足，保持输出精简默认关闭。

## 宿主回归

**已经定位到工作区实体变化。** 本机 Desktop 是 DSH `0.4.0-rc.1`，安装的插件是 v2.3.0。Desktop 的 `workspace-registry.js`、`workspace-runtime.js` 和 `index.js` 与标签及工作树一致。Web profile 链接到工作树，Desktop 使用独立安装副本。只改仓库后需要用候选制品另验 Desktop。

只读统计显示本机登记了 23 个工作区，23 个默认环境都能解析出不同的主目录，0 条记录含旧 `path`。没有检查各项目配置内容。对照[官方变更](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-rc.1)和五版 npm 发行代码，`0.3` 的两个 RC 提供 `workspace.path`，三个目标 `0.4` 版本提供 `defaultEnvironmentId`。本机 `@deepseek-ai/dsh-api-workspace-controller/lib/index.js` 的 `workspaceView` 用 `registry.environments.mainDirectory(workspace.defaultEnvironmentId)` 生成返回给宿主界面的路径。插件读到的是投影前的实体。

[共享读取器](../../lib/workspace-registry.js#L64)逐条验证 `record.path`，第一条就会抛出 `WORKSPACE_REGISTRY_INVALID`。[导航层](../../lib/workspace-runtime.js#L1248)按 [ADR 0013](../adr/0013-workspace-registry-boundary.md) 告警并返回空数组。[MCP 网关](../../lib/index.js#L1370)将它作为正常列表返回，[外壳](../../lib/client/70-shell.js#L314)同时把空路径列表传给 [Skill 面板](../../lib/client/70-shell.js#L1213)。项目写入和安装目标校验则直接失败。这里没有经过输出精简逻辑。

**隔离复现。** 用 Desktop 随附 Cordis、Storage、JSON 后端、Domain 和 WorkspaceRegistry，空会话持久化列表，临时建两个不同项目，各写一条测试 MCP。真实注册表按 `create` → `list` 返回两个实体。以下对照只改变交给插件的记录形状。

| 交给插件的输入 | MCP 网关列出的项目 | 项目 MCP 授权 | 项目 Skill 目标 |
| --- | --- | --- | --- |
| 原始 RC.1 实体 | 0 | 注册表无效 | 注册表无效 |
| 仅在实验中投影为标题和宿主主目录 | 2，各 1 条 MCP | 两个登记目录通过，未登记目录拒绝 | 4，两个项目各有两种根 |

实验覆盖宿主注册表和插件读取、授权入口。写入、真实 UI 与跨版本安装仍需验证。现有[项目夹具](../../test/workspace-host.test.mjs#L42)主动填入 `path`，[技能夹具](../../test/skills-host.test.mjs#L133)也使用旧记录，所以旧测试全绿时仍会漏掉故障。

### H1　恢复项目发现与独立配置

1. 先把上述失败固化在真实宿主集成测试中。使用临时目录，接入当前宿主对应的工作区和存储开发依赖。先在 RC.1 复现，再用 rc.4 对照。不要给新实体手填 `path`，不要在业务代码中解析宿主存储文件。
2. 在 [workspace-registry.js](../../lib/workspace-registry.js) 一次性生成供列表与授权共用的规范化记录。按公开能力处理两种实体，保留标题、顺序和路径，防止类实例的 getter 在展开时丢失。新形状下解析失败必须带错误码与原因，不得改用旧字段、当前目录、附加资源或客户端自报路径。沿用现有按路径落盘语义，同一主目录的多个标题要标明共享配置，避免重复选择键。
3. 核查 [MCP 提交](../../lib/workspace-runtime.js#L1264)、[Skill 目录](../../lib/host-runtime.js#L69)和 [Skill 列表](../../lib/index.js#L1735)。目前 Skill 先查询项目再核验目标，改为在首次项目查询前校验，列表与目标共用本次快照。保留无项目请求不读注册表、Skill 沿用宿主项目根查找、MCP 写 `.dsh/mcp.json` 的语义。写入时重新确认目标仍有效，不能用旧列表授权。
4. 在两个临时项目里分别增删同名 MCP、安装和停用同名 Skill，重开后核对磁盘、面板与实际会话工具。A 的变更不得影响 B 或全局。再测同名不同目录、同目录不同标题、附加目录、主目录变更、注销、坏环境和未登记路径。按[会话挂载入口](../../lib/workspace-runtime.js#L1877)核对旧会话原 cwd 与新会话新主目录，不把旧会话当成写入授权。

### H2　区分空列表和读取失败

保留导航告警和严格授权。让列表结果携带可识别的故障状态，纳入刷新判定。[现有外壳](../../lib/client/70-shell.js#L314)只处理 `wsRes.ok` 成功分支，还要覆盖 RPC 失败、旧请求晚到、相同空数组从失败变为成功。MCP、Skill 都要显示可重试的三语诊断，正常空注册表显示引导。故障时全局仍可用，已选择项目失效时禁止把用户操作改投全局。

验收用 [workspace-runtime](../../test/workspace-runtime.test.mjs#L2442)、[panel-chrome](../../test/panel-chrome.test.mjs)、[skills-client](../../test/skills-client.test.mjs) 和隔离的真实界面。连续失败只告警一次，修复后手动刷新即可恢复两页。若改变 ADR 0013 的降级语义，按仓库规则记录替代关系。

### H3　只交付指定五版

版本及配套依赖见 [ADR 0027](../adr/0027-pin-five-dsh-prereleases.md)。建议先用 RC.1 作开发基线。现有 [presets](../../scripts/host-presets.mjs) 仍含 alpha.1，且 [包契约](../../test/package-contract.test.mjs#L153) 明确接受额外版本并拒绝 RC.1 自带的 Cordis 4.3.0 和 Loader 1.3.0。

- 由预设清单派生或校验精确版本并集。同步 `package.json`、pnpm 锁与豁免、宿主诊断、[CI](../../.github/workflows/ci.yml#L151)、[制品测试](../../test/package-artifact.test.mjs#L30)、发布说明与多语言兼容文档。分别验证宿主兼容函数和 npm 默认 semver。五版必须接受，另测 `0.3.0-rc.3`、`0.4.0-alpha.1`、`0.4.0-beta.1`、`0.4.0-rc.2`、正式版和后续补丁被拒绝。保留历史工具证据与独立漂移监测。
- [工具搜索宿主测试](../../test/tool-search-03-host.test.mjs#L294) 的 294、903、927 行仍调用 `agentLoop.create`。发行源码确认三个目标 0.4 版均已移除它。五版共用 `ctx.agents.create` 并释放句柄，参照[现有宿主测试](../../test/compactor-host.test.mjs#L364)。用真实创建、会话隔离和卸载验证，避免跳过整版。
- [发布流程](../../.github/workflows/release.yml#L33)复用 CI。五版分别安装，使用同一个 tgz，核对加载的宿主版本、项目发现和配置回读。Web 与 Desktop 分别验收，真实用户 profile 不参与实验。支持某宿主不会自动开放[导航规则](../../lib/compactor/registry.js#L12)的 Active 资格。

## 输出精简复审范围

对照 `5ccb926`（v2.3.0）、`fe5e7fc` 与复审开始时的工作树，含未跟踪的 `evaluation.js` 和 `host-version.js`。依据 [ADR 0026](../adr/0026-output-compactor-evidence-and-rollout.md) 和[第二轮实施记录](output-compactor-round-2.md#本轮实施记录)。两轮历史记录保留，以下是本轮重新打开的具体路径。

值得保留的是共享的 [planCompaction](../../lib/compactor/plan-compaction.js)、补丁事务内的组合校验、独立评估 WASM、旁存锁内复核和最终消息对照。优先解决界面显示与实际执行不一致、命令识别与原文恢复规则分散的问题。无需为本轮重写网关或另开一套匹配器。

## Standards

### S1　高风险 · 关闭界面与实际运行模式分离（原 R2）

两个真实网关共享临时 profile，初始 Active，启用 pytest 和召回。A 改 Off，B 执行面板的三次刷新查询，`status().mode` 与 `settings().settings.mode` 都为 Off，`settings().liveSettings.mode` 仍为 Active。B 的下一次 pytest 结果带召回提示，目录新增 1 条原文缓存。此处复用宿主测试的脚本化响应，无外部模型调用。

[网关](../../lib/compactor/index.js#L291)区分运行与组合配置，[面板](../../lib/client/85-compactor-face.js#L509)只取 `settings`，[点击同值](../../lib/client/85-compactor-face.js#L563)又提前返回。按项目“一处事实”和 R2 对两种状态的要求，运行标识取执行器实际值，保存意图单列。出现差异时要能显式停用或同步，失败保留真实状态与诊断。扩展[双网关回归](../../test/compactor-host.test.mjs#L749)，验证刷新、点击停用和下一次最终消息、工具注册、缓存增量，保留并发修改保护。

## Spec

### F1　高风险 · 评估归属没有贯穿 RPC（原 R4）

[第二轮 R4](output-compactor-round-2.md#spec) 要求查询、停止和采样均校验归属。实测 A 采样一次后显式查询 B 会拒绝，无参查询却返回 1，无参停止成功，B 随后仍读到 1。B 也能直接启动并覆盖 A。这里泄露的是评估汇总，未发现跨会话读取原文。

[评估器](../../lib/compactor/evaluation.js#L133)只检查显式 ID，[契约](../../lib/rpc-contract.js#L110)与[面板](../../lib/client/85-compactor-face.js#L703)实际无参停止，`stats` 也走无参查询。统一由宿主确认评估目标，身份不确定时隐藏评估详情并拒绝停止或覆盖，普通统计仍可用。停止、到期和释放后清除本次汇总与候选。用两个会话经真实面板调用验证，保留 Off 模式不写生产审计的回归。

### F2　高风险 · 包装读取无扩展名文件仍被改写（原 R5）

[ADR 0026](../adr/0026-output-compactor-evidence-and-rollout.md#一次工具调用的处理顺序) 要求可能读取源码的包装保持原样。用 `JSON.stringify(Array.from({length:30}, (_, id) => ({id, status:'ok', message:'new event'})), null, 2)` 生成输入，仅把命令当作匹配字符串。`cat DATA` 和 `timeout 1 cat data.json` 放行，`timeout 1 cat DATA` 与 `zcat DATA` 却被 TOON 从 2,092 B 改为 555 B。

[路径启发式](../../lib/compactor/matcher.js#L479)漏掉无扩展名，且[通用分支](../../lib/compactor/matcher.js#L569)只在多阶段时要求已知来源。把来源可确认作为单命令和管道共用的前置条件。用 Active 和 Shadow 验证受保护输入逐字节不变、零变换、零旁存，保留已支持的测试命令、静态管道和 MCP JSON 正例。

### F3　高风险 · 显式 Git 呈现仍会被摘要（原 R6）

按 ADR 0026 的 Git 呈现保护，无法确认的参数应保留原文。将以下真实 Git stdout 交给 Active 规划器与随包 WASM，启用召回。第一条输入 13,969 B，摘要丢失完整 index 行。第二条输入 26,737 B，显式指定的大段上下文也被摘要。

```sh
git diff --abbrev=40 5ccb926 fe5e7fc -- lib/compactor/matcher.js
git -c diff.context=30 diff 5ccb926 fe5e7fc -- lib/compactor/matcher.js
```

[白名单](../../lib/compactor/matcher.js#L127)放行 `--abbrev=`，[子命令定位](../../lib/compactor/matcher.js#L698)跳过全局参数后直接匹配 diff/log。统一检查全局与子命令呈现参数，只保留可证明安全的组合。正式测试用临时仓库生成 stdout，验证最终展示和缓存，保留普通 diff 和已支持的着色对照。

### F4　高风险 · 着色 Git 日志的提交回读失败（原 R7）

ADR 0026 要求有损摘要能定位原文。取 `git -c color.ui=always log -n 5 fe5e7fc` 的 stdout，按普通 `git log -n 5 fe5e7fc` 匹配，模拟仓库默认着色。用展示的 5 个短哈希执行 `commit:` 选择，着色命中 0/5，无色 5/5。

[规划器](../../lib/compactor/plan-compaction.js#L109)跳过占位提示，[提交定位](../../lib/compactor/selectors.js#L388)仍要求原行以 `commit ` 开头。复用可映射到原始行的清理逻辑，对摘要中的实际哈希验证唯一性。无法准确定位就保留原展示。回归应走真实 `output_recall`，核对每个提交的唯一正文、着色原文和歧义拒绝。

## 实施和发布验收

1. **先恢复项目功能。** H1 → H2 → H3。H1 可先补齐 RC.1 定向测试所需的依赖。H3 前不宣称五版兼容。若要单独发布宿主修复，先从 v2.3.0 隔离验证，避免把当前未验收的精简候选带入补丁。
2. **再处理输出精简。** S1 与 F1 先打通面板、RPC 和真实执行，F2–F4 再覆盖保护与回读。各项先保留失败反例，再做修复。生成物和短检查见[工具速查](../../tools.md)。未经用户同意不做全量、矩阵、批量或付费操作。
3. **最后收集发布证据。** 历史全量曾记录 44 项失败，尚未复测，不能当成当前失败数。按 [ADR 0026 发布验收](../adr/0026-output-compactor-evidence-and-rollout.md#发布验收) 冻结独立留出任务，比较同配置 v2.3.0 与候选的最终展示，保留失败、放行和零收益项。合计至少减少 15%，两族均为正，至少两个独立项目为正，任务无新增错误。旧 8.10% 无同配置基线。按原要求另报性能、三语浏览器、跨平台 CI、安装回退和未执行的模型验证。

**复审当时证据边界（历史）。** Windows、Node 26.14.0，仓库依赖为 DSH `0.4.0-alpha.1`。工作区、Skill、精简及 CLI 定向测试 18 项，文档和包契约 78 项，共 96 通过、无跳过。RPC、客户端、随包 WASM 校验通过。另用 Desktop 自带 Node 24.22.3 和 RC.1 注册表做了上述隔离实验。上述新反例后来已按实施记录固化并修复；五版当时只核对了发行代码与清单，未跑完整安装矩阵、全量、真实浏览器、线上 CI 或收益评测。

**复审汇总**　Standards 1 组，最高风险为关闭后仍写缓存。Spec 4 组，最高风险包括评估归属缺口与受保护内容被替换。宿主项目回归单列在 H1–H3。

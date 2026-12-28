# 当前交接

2026-12-28 · **2.4.0 候选包已生成，本地验证通过，尚未发布。** 唯一执行入口为[发版计划](docs/plans/project-visibility-and-release.md)。旧三轮在 [docs/history/](docs/history/)，仅作反例与历史记录。不要执行 `.tasks/` 旧提示。项目决策见 [ADR 0026](docs/adr/0026-output-compactor-evidence-and-rollout.md)、[0027](docs/adr/0027-pin-five-dsh-prereleases.md)、[0028](docs/adr/0028-workspace-entity-projection-and-list-failures.md)、[0029](docs/adr/0029-release-by-real-effect-and-correctness.md)。

## 起点和优先动作

- 基线 `v2.3.0` / `5ccb926`，本轮包含 `fe5e7fc` 与全部既有工作树及未跟踪实现；候选版本为 `2.4.0`。保留用户改动，不重置、不丢弃。发布分支 `release/v2.4.0` 已推送 `8bb88ae` + UI 用户化 `2bb9621` / `35a2612` / `5f3a33b` 并创建 PR #47，最新 head 为 `5f3a33b`。
- 固定[独立对照任务与答案口径](docs/plans/project-visibility-and-release.md#独立对照与验收口径)已完成，Windows RC.1 的 45 题独立对照通过（整体增量 24.18%），见[实测](docs/plans/project-visibility-and-release.md#输出精简实测)。下一步：等 PR #47 的 CI（同提交五版宿主矩阵 + 三平台真实 CLI）通过 → 合并 → 打 `v2.4.0` 标签跑发布工作流 → 核对 npm 与 GitHub Release → 从公开源装精确版本到全新隔离环境复验。UI 重做、重打包与隔离 Web 复测见下。
- 完成条件统一见[候选验收和发版](docs/plans/project-visibility-and-release.md#候选验收和发版)。验收按 ADR 0029 只看真实生效与正确性（逐字节可逆、事实零新增错误、保护输入和退出状态不变），不设自造的百分比、项目数、RTK 重叠率或固定耗时分位门槛。

## 当前证据

- **2026-12-28 用户否决开发式精简页 → 新 UI 已重做、提交并隔离 Web 实测**　用户明确要求：内置就是内置，统计就是统计，不要把规则、过滤器、评估器、估算器、准入、引擎版本等开发细节显示给普通用户，后端能力不能丢。`lib/client/85-compactor-face.js` 重写为四块：运行模式（关闭 / 只观察 / 开启精简，文案落到“保持原始输出 / 看看能省多少 / 自动精简并保留原文”）、当前模式对应的节省（开启精简为实际减少、节省 Token、回读后净节省；只观察为预计可减少、预计节省 Token、预计精简次数，互不混用）、单一近 14 天趋势、原文回读卡（保留条数 / 占用空间 / 需要时可回读原文开关 / 清理缓存）。首次切到只观察或开启精简时自动把 `status.supportedFilters` 全量写入 `filters`，已有自定义选择不覆盖；同模式重复点击不写盘；关闭保留规则集合。后端规则注册、评估 RPC、估算与审计均未删除，仅不再占用界面。三语文案与 `whats-new` / 发布说明 / README / 设计文档同步；旧 UI 专用词条已从 EN/RU 字典删除（剩 1064 条 / 196 带占位符，无死词条）；旧开发面板的 28 条 CSS 规则已清理，统计条改为 3 列。提交 `2bb9621`（重做）、`35a2612`（未回读时用人话）、`5f3a33b`（CSS 清理与 3 列统计）。重写后的 `test/compactor-client.test.mjs` 13/13 通过（隐藏内部规则、自动启用内置规则、已有选择保留、实际与预计分离、缺数据不猜、回读清理、冲突刷新、漂移与同步、引擎降级人话提示）；`test/client-i18n.test.mjs` 19/19；最终提交本地 `npm test` **1704/1704 通过（0 失败、0 跳过，24.97 秒）**，`cargo test` 77/77，`contract:check`（65 方法）、`client:check`（13 分片 / 13023 行）、`wasm:check`（30 过滤器）与 `git diff --check` 通过。**隔离 Web 实测（同一临时 profile，DSH `0.4.0-rc.1`，最终包 SHA-256 `ccc5647c…`）**：页面只剩“运行模式 / 实际节省（或预计节省）/ 近 14 天趋势 / 原文回读”四块；点「只观察」后切为预计节省（预计可减少 1.6 KB、约可缩减 37%、命中 1 次、418 预计节省 Token、1 预计精简次数），点「开启精简」后切为实际节省（实际减少 1.6 KB、缩减 49% · 精简 1 次、418 节省 Token、回读后净节省 1.6 KB、未回读原文），开关 `需要时可回读原文` 有“已关闭/已开启原文回读”提示并持久化，切回关闭后刷新页面与重启服务均保持“关闭”；`document.body.innerText` 实测不含 `pytest-v1|search-paths-v1|file-list-v1|过滤器|评估|估算器|WASM|output_recall|Shadow`，截图确认 3 列统计与趋势卡布局正常。
- **定版后的统一全量实跑通过**　Windows，Node 26.14.0，DSH `0.4.0-rc.1`。2.4.0 定版并更新三语文档、发布说明与 ADR 后，`npm test` **1722/1722 通过，0 失败、0 跳过，23.80 秒**；`cargo test` **77/77 通过**；定向发布契约、文档、更新提示、制品与工作流测试 95/95；`pnpm install --frozen-lockfile` 与 `git diff --check` 通过。六项 Skill 注册表和两项客户端失败均包含在最终通过中，未削弱断言或绕过生产授权。
- **生成物与静态门禁通过**　`npm run client:check`（13 分片 / 14407 行）、`npm run wasm:check`（358351 字节、30 过滤器、SHA-256 `9a74ea02c80c…`）、`npm run contract:check`（65 方法）及 `git diff --check` 均通过。全量套件包含真实宿主、Include/Loader、客户端、WASM、Git、回读、配置、恢复与包制品回归。
- **隔离 Web 真机通过一轮完整闭环**　Windows / DSH `0.4.0-rc.1`，`dsh web` 使用临时 `DSH_HOME`、`DSH_AGENTS_HOME`；第二个单会话实例另设隔离 `USERPROFILE`。验收包 `...\Temp\dsh-toolbox-web-20261228-195918\release\dsh-toolbox-ui-2.3.0.tgz`，SHA-256 `78D23D6E164C5758419DB278B4F03B51C2DCEF0F8B65A85EFE166D3D424D07D0`。模型为本地 `http://127.0.0.1:3425/v1` 的商汤小浣熊渠道 `raccoon/sn-deepseek-v4-1-flash-1214`。
  - 项目 A/B 均含同名 `shared` MCP 和 `same-skill`：面板显示同名独立目标，技能正文分别读到 `ALPHA_SKILL_MARKER`/`BETA_SKILL_MARKER`；新建项目会话后真实模型调用 `mcp__shared__echo` 分别返回 `MARKER_A:LIVE_WEB_PROJECT_A` 与 `MARKER_B:LIVE_WEB_PROJECT_B`。
  - 搜索 Active：`rg -n --sort path "NAV_ACTIONABLE_LINE" nav-demo` 的 24 条结果从 3408 B 压到 1733 B（49%）；用独立解码器还原后与真实 `rg` stdout **逐字节一致**。面板记录 1 次调用、减少 1.6 KB、418 token。
  - 测试 Active：`node --test --test-isolation=none fail-demo/feature.test.mjs` 的 12 个断言失败从 13334 B 精简到 2803 B（约 79%），保留全部失败位置与根因。模型按提示只调用 `output_recall id=dcfaafd50313b84c selector=test:failure-07`，未重跑命令，取回原始 `AssertionError`、actual/expected、栈和文件路径。面板计入回读后：3 次精简、原文召回 1 次、实际减少 12.4 KB、回读 1.1 KB、净减少 11.4 KB、平均缩减 72%、节省 3.2K token，审计成功 4 次、0 失败。
  - 会话评估从 Off 启动，候选为两条推荐规则；真实调用后显示已评估 1 次、同输入差额 1.6 KB，停止后详情清空，生产模式仍 Off、0/30、0 审计、0 旁存。
  - 从面板添加规则后执行“撤销本次添加”恢复到 0/30；正式启用后重启同 profile 仍为 Active、2/30 且审计保留；切回 Off 后真实搜索恢复完整路径，后续调用不增长统计/旁存，并注销 `output_recall`。中、英、俄切换后 `MCP/Skills/Tools/Slim/Context` 对应文案均更新。
- **精简页评估卡 UI 整改与隔离 Web 复核**　“本会话同输入评估”不再平铺 30 个内部过滤器 ID，默认只显示“已选 N 项：正式规则名”摘要，候选收进默认折叠的“自定义对比”，展开后按分类显示正式名称与说明；无法确认评估会话时不渲染候选选择；“节省最多的规则”标签同步显示正式名称。临时隔离 Web（`...\Temp\dsh-toolbox-web-ui-20261228-204951`，端口 14327，`DSH_HOME`/`DSH_AGENTS_HOME` 均为临时目录，验证包 SHA-256 `02e59dbcb011904508330ec029fe261bb512cea3e6f5d28055f0994ea00dc062`）实测默认折叠、展开分组、勾选联动摘要与恢复，全程无内部 ID 可见；验证后已关闭标签页与进程。该包只用于本轮 UI 复测，版本仍是 `2.3.0`。
- **独立精简对照（Windows）通过**　冻结快照 `...\Temp\dsh-toolbox-release-snapshots`（httpx/client_golang/zustand），`dsh-release-eval-20261228-211658\report.md`：45 题，v2.3.0 → 候选 Active 最终展示 325464 → 246782 B，整体增量 **24.18%**，搜索 23.81%、清单 30.08%，httpx 22.96%、client-golang 25.76% 为正（2 个），zustand −1.21%（小输出被阈值拒绝，负收益计入）；15 题采用导航，独立解码 **15/15 逐字节一致**，工具答案完整、零事实回退，热路径耗时增量 0.10 ms。评测器修复：基线整树解包并挂接依赖、可逆还原以原展示为基准、Select-String 大小写不敏感、`rg --files` 跳过隐藏文件、git-log 无路径命令。
- **RTK 对照（Windows）参考结果（不阻断）**　`dsh-rtk-eval-20261228-211809\rtk-report.md`：39 题，RTK 1.4.0 有效 11、候选有效 20、双方都有效 7，相对覆盖 63.64%（grep 40.00%、find 66.67%、git-log 100%）。4 道 RTK-only 全在 zustand（3×搜索 3074→2948 B 约 4.1%，1×`rg --files` 319→287 B 约 10%）；候选搜索阈值 15% 拒绝前者（Rust 实际压缩 3074→2727 B = 11.3%），清单被 80 B 下限拒绝。**2026-12-28 用户决定：相对覆盖只作能力参考、不作发版硬门槛**（正确且真实有用即可）；未改分母、未降阈值。
- **最终候选 tgz（提交 `5f3a33b`）**　`...\Temp\dsh-toolbox-2.4.0-candidate-20261228-release\artifact\dsh-toolbox-ui-2.4.0.tgz`，1,134,156 B，SHA-256 `ccc5647cb16d6ad8493f367fe6f7edac1b6a2b9cdaccce35655cb76e667ac1dd`，`prepare-release-artifact` 校验为 `dsh-toolbox-ui@2.4.0`（101 个文件）；隔离 Web 复测就是装的这个包。此前 `...-candidate-20261228`、`...-candidate-20261228-ui`、`...-candidate-20261228-final` 三个目录的包均已被后续提交取代，不得再用；线上发布由 tag 触发的 CI 重新打包，需按发布后 SRI 核对。
- **未执行**　PR #47 的同提交 CI（五版宿主矩阵、三平台真实 CLI）结果、合并与打标签后的线上发布工作流、隔离 Desktop、升级和回退、npm/GitHub Release 与线上包安装复验。没有修改真实安装或用户 profile。

## 候选签收记录

| 证据 | 当前状态 | 完成后记录 |
| --- | --- | --- |
| 候选身份 | 未封版 | 提交、版本、环境、包 SHA-256、工作流与制品位置 |
| H1–H3、S1–S4、F1–F6 | 本地代码与回归通过，矩阵未签收 | 定版后全量 1722/1722、Rust 77/77；待同一 tgz 的五版与三平台流程 |
| E1–E4 | 部分实机通过，未签收 | Windows 单会话 Web 的开启、收益、失败定位、回读、评估、撤销和关闭已实测；三平台逐格、E2 对照与独立验收仍缺 |
| 独立验收 | 部分执行，Windows 通过 | Windows 精简对照通过（24.18% / 搜索 23.81% / 清单 30.08%，逐字节与事实通过）；RTK 参考：候选有效 20、RTK 11、双方 7（63.64%），按用户决定不作硬门槛；三平台其余结果待跑 |
| R1–R3 | 候选已建，未全部签收 | 版本、文档、生成物、全量、Rust、制品与既有 Windows Web 已验；最终 Web、同包五版、三平台、Desktop、升级回退仍缺 |
| R4 | 未发布 | 授权范围、审批提交、标签、npm 完整性与渠道、GitHub Release、线上包复验 |

## 新会话提示词

```text
请直接实施 docs/plans/project-visibility-and-release.md，目标是一个同时修好宿主兼容、精简明显强于 v2.3.0、可直接进入正式发布流程的版本。先读 AGENTS.md、memory.md、tools.md 和 ADR 0026–0028，检查工作树及未跟踪文件，保护已有实现和用户改动。只认这一份计划，不执行历史方案，不另开优化轮次。

先固定基线、独立任务、答案与通过线。处理 H1 中六项注册表夹具失败，不能绕过生产授权。按 H1 和 E1 在 RC.1 用候选 tgz 跑通两个项目同名 MCP/Skill 隔离、重启回读和真实 Shell 的 rg 搜索。修 H2、H3 及两条客户端失败，再修 S1–S4、F1–F6，保留每个反例。把 E1–E4 做到真实用户能从面板明确开启、获得实际节省、准确找文件和行号、查失败、回读、撤销并关闭。必须做七种导航的逐组合准入和 E2 新算法，不能只改版本白名单、降低阈值或用 Shadow 代替 Active。

按计划用两版自己的回调和 WASM 对比最终展示，计入失败、放行、回读和重复操作。验收以真实效果与正确性为准：ADR 0026 有效性（整体至少再少 15%、两族为正、至少两项目为正）、采用的可逆输出逐字节一致、事实零新增错误；不再使用自造的加严百分比、RTK 重叠率或 p95 硬门槛（2026-12-28 用户决定：社区没有这些标准，只要真实有效、不出错即可）。未过就定位修复并复测，不改分母。达标就停止扩功能。

完成 R1–R4 中授权范围内的全部工作，包括版本与三语说明、更新提示、发布稿、生成物、同包矩阵、真机及升级回退。长耗时、全量、矩阵、批量或付费步骤先统一估时估费并按协作规则取得同意，等待期间继续独立工作。只用隔离环境，外部推送、PR、标签和发布须有明确授权。完成后更新同一计划和 memory.md 的签收记录，给出候选包位置、摘要、证据和准确结论。仍有阻断就列明具体失败与未完成项，不把计划写完当作产品可发布。
```

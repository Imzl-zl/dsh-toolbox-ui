# 当前交接

## v2.6.0 已发布（2027-01-01）

**v2.6.0 已发布**到 npm（`latest`，带 provenance）与 [GitHub Releases](https://github.com/Imzl-zl/dsh-toolbox-ui/releases/tag/v2.6.0)。发布 tag `v2.6.0` 指向提交 `ff4d864`；流水线 [53076782810](https://github.com/Imzl-zl/dsh-toolbox-ui/actions/runs/53076782810) 的 Linux 全量、三版宿主矩阵和 Ubuntu/macOS/Windows CLI 全部通过。首次流水线因宿主测试混用源码/制品会话模块和系统临时目录别名失败，已分别在 `ff4d864` 修正；npm integrity 为 `sha512-8UeitpkExLwjflprNTlGAihaw9eeZYrwnbwR2RhhkoIC/9iIiwIul7707WjgBCknwZ2dq5pzL1UAnFJ28HvI3w==`。现行取舍见 [ADR 0041](docs/adr/0041-session-call-log.md)。
- 日志先显示当前会话最新请求，首字与首 Token 分列，可切换「只看请求」。悬浮预览只保留两组占用数和容量条。日志页传 `includeInventory: false` 跳过工具名单，切到工具页立即按同一游标取名单。缺输出量但输入三项齐全时仍可算缓存命中率。
- 折叠详情按展开挂载，空增量复用原列表，空闲轮询从 1 秒逐步调至 3 秒。宿主直接用条目修订号生成增量，保留游标过期与淘汰重置语义。历史压缩流只读计时所需的片段前缀。
- 文案已收短：缓存、输出和计时缺失只显示「无缓存数据 / 无输出用量 / 无计时数据」；空状态只保留短标题，工具搜索不再铺陈说明。
- 定向 **139/139**，全量 **1893/1893**；`client:check`、`contract:check`、`wasm:check`、`git diff --check` 通过。DSH `0.4.0-rc.2` Web 隔离 profile 已验证当前会话请求页、工具页、旧长文案清理与 Esc 关闭。GitHub Release 正文已改写为具体优化项、前后数据和验证口径；npm 制品保持已发布的 2.6.0 内容。
- 已知口径边界：适配器未给缓存读写时只显示 Token 桶；历史请求缺完整起止时间时保持未知；历史工具搜索的后续调用无法还原，保持未知。断网保留最后已取得快照。

## v2.5.0 已发布（2026-12-31）

**v2.5.0 已发布**到 npm（`latest`，带 provenance）与 [GitHub Releases](https://github.com/Imzl-zl/dsh-toolbox-ui/releases/tag/v2.5.0)。本版为 ToolSearch 加入按需弹性保护与按需别名索引，并把发现状态、调用放行、成功使用证据和分步承诺拆成明确事件。

- 发布 tag `v2.5.0` 指向提交 `25446b8`（tag 对象 `7316d73`）；release 流水线 [52892251228](https://github.com/Imzl-zl/dsh-toolbox-ui/actions/runs/52892251228) 第 3 次尝试成功。第 1 次已完成 npm 发布但 GitHub Release API 返回瞬时 `HTTP 500`；第 2 次在 npm 仍显示 staged 时返回 `E409`；待 `2.5.0` 可查询后第 3 次核对 SRI、跳过重复发布并成功创建 GitHub Release。npm 版本 integrity 为 `sha512-8gpkOt0zZNrJzmQM6GRzkkRXB8eq6WjP0xhGOXPRH+sy0FDy6hgJ0Ulm/C0IT/cqxKWaSlkQh/u447TK5hC3MA==`。
- 本地全量 `npm test`：**1829/1829**。同一本地候选 `dsh-toolbox-ui-2.5.0.tgz`（SHA-256 `32633c7d417d66febb843a96a4739226affe877551211013f9b4b854338d9e06`）完成三版隔离宿主矩阵：`0.3.0-rc.5` **1828 pass + 1 宿主能力 skip**，`0.4.0-rc.1` / `0.4.0-rc.2` 各 **1829/1829**，全部 0 fail。
- Tag CI 只打包一次并使用 Linux 制品（SHA-256 `a93ed4fa8d9ff114d47f4037a83401c2a88acb45ab5080baec0ceb166c05818c`）完成全量测试、三版宿主矩阵和 Ubuntu/macOS/Windows 真实 CLI；`contract:check`、`client:check`、`wasm:check` 与 `git diff --check` 通过。
- 发现状态：基础 LRU、守卫放行、成功使用证据、搜索承诺、额外保护分别建模；保护项重入基础集合以 `activeChanged` 触发声明同步；同一步并行搜索按承诺并集保留；保护候选先核验当前受管身份再按最近成功使用排序；完整目录不可读时统一查询基础/保护活跃身份。
- 恢复了一个在 `0.3.0-rc.5` 矩阵才暴露的代码层接口缺口：呈现快照收窄时漏掉 `version`，导致旧宿主单段 SDK 回退缓存不失效。修复由发现模块提供完整 `{discovered, version}` 呈现快照，并新增不依赖测试宿主代次的回归；不是旧宿主补丁或缓存兜底。
- 设置与界面：预览和保存共用解析；空值按宿主默认预览但不落盘，显式 `0` 与非法值一致；范围由宿主 RPC 元数据提供；问号不再进入 `label`，输入通过显式 `for/id` 关联，提示框避让视口底部并跟随滚动/缩放。
- 发布后补全 GitHub Release 的“淘汰算法”章节，明确基础 LRU、批次承诺、额外保护候选资格与排序、guard 放行/成功使用/失败结果四类事件；npm 制品与 tag 未改变。
- 索引性能：768 工具、935 查询、6 轮基线与候选交错测量中，逐字公开名中位/P95 为 `0.854/1.972ms → 0.00081/0.00386ms`；别名 P95 `2.618 → 2.145ms`；关键词中位 `1.362 → 1.366ms`（约 `+0.33%`），未见稳定回退。
- 验证边界：真实 Native/PTC 调用链覆盖直接复用、并行搜索、保护项重入、目录资格变化和设置读写；未执行付费模型独立任务对照，因此发布说明只承诺行为与确定性调用结果，不承诺账单或总任务成本下降。

## v2.4.3 已发布（2026-12-30）

**v2.4.3 已发布**到 npm（`latest`，带 provenance）与 GitHub Releases；现行契约见[设计](docs/mcp-tool-search-design.md)，本轮细节见[修复记录](docs/agents/toolsearch-plan.md)。

- 发布流水线：tag 工作流 **52782319080** 成功（`test`、三版宿主矩阵通过；`release` 完成 npm 发布与 GitHub Release 创建）。发布 tag `v2.4.3` 指向提交 `d5ed1f1`（tag 对象 `5ce7759`）；发布后立即以提交 `35fb6e7` 恢复 main CI 的完整三平台 CLI 门禁。
- 已知发布边界：发布时 GitHub-hosted macOS arm64 runner 容量不足，任务排队 15 分钟被平台取消且从未执行；本 tag 验证临时跳过 CLI matrix。同一制品的 Ubuntu/Windows 真实 CLI 已在发布前 CI 运行 52771134563 通过，compactor 核心相对 v2.4.2 没有改动；后续 tag 已恢复完整三平台门禁。

- 定义身份与恢复：v3 快照逐项绑定当前契约；投影瞬态读取失败保持未恢复并重试；完整性快照仍由状态层唯一解析。
- 运行与恢复：默认入口等待工具目录、发现投影与首次存活 Agent 接管；限制同步以统一 slot 管理 active/retired disposer，先挂新后释旧，释放重试成功后才清 key；事务内外部 `tools/change` 由所有 resync 出口排空。每个 Agent 只通过 `recomputeAgentToolVisibility` 提交可见性：证据过期时先撤限制读宿主真实准入，失败恢复旧限制并保留 stale；搜索入口会先触发同一事务再继续，恢复不依赖下一次注册事件。插件卸载时释放失败的句柄与所属 Agent 记录移交给新代或 Agent 销毁继续重试。
- 发现与说明：投影恢复完成前禁止搜索提交，零命中不会覆盖旧发现；发现、承诺、淘汰与本次 v3 替换快照由发现状态层一次提交，恢复完成通知网关重新对齐可见性。同一 Agent 的异步说明观察按递增序号提交，说明缓存与引导保留状态共用一个提交点。
- guard 与准入：视图不可读且工具代次不可信时，按当前策略分类并用 `get()`/绑定注册表验证当前定义身份，受管但无法证明的调用失败关闭；搜索入口保持准入/未准入/未知三态；complete persona 的 native 搜索入口会被撤掉。
- 查询与呈现：精确解析按逐字公开名、大小写兼容公开名、owner 限定名、裸名的顺序确定身份，再应用 `+server` 约束；完整身份与来源冲突直接无匹配，不回退 BM25 也不借用其他来源同裸名。browse 只做普通词过滤；v3 结果继续进入上下文统计；用途首段在后续 Markdown 结构前结束。
- 兼容范围：发布矩阵收敛为 `0.3.0-rc.5`、`0.4.0-rc.1`、`0.4.0-rc.2`；安装准入改为 `>=0.3.0-rc.5 <0.4.0-0 || >=0.4.0-rc.1`，后续版本不再写死为不兼容，Cordis/Loader peer 前向开放。见 [ADR 0037](docs/adr/0037-forward-open-dsh-admission.md)。
- 本地验证：全量 `npm test` **1796/1796**；同一 `dsh-toolbox-ui-2.4.3.tgz`（SHA-256 `3961be2596ad8a6619e77adb69e8531397669d08d17b565cf123bd7c95e58ffa`）完成三版隔离矩阵：`0.3.0-rc.5` 1795 pass + 1 宿主能力 skip，`0.4.0-rc.1` / `0.4.0-rc.2` 各 1796 pass，均 0 fail。`contract:check`、`client:check`、`wasm:check`、`git diff --check` 通过；临时安装树已清理。

## ToolSearch · 第二轮确定性修复已完成

现行行为、根因与验证证据集中在[第二轮修复记录](docs/agents/toolsearch-plan.md)和[现行设计](docs/mcp-tool-search-design.md)。本轮没有待执行项。

- 已修复 MCP 说明跨 Agent 复用、退休文本缓存与发现后能力段改写；接管失败可重试，未知候选不撤销有效限制，disposer 释放失败保留所有权；报告与工具页按当前 Cordis root 取数；发现状态绑定定义身份并使用 v3 投影；精确解析统一权威 owner、完整裸名与合法连接写法。长期取舍见 ADR [0033](docs/adr/0033-toolsearch-live-agent-takeover.md)、[0034](docs/adr/0034-toolsearch-evidence-loading-and-bounded-metadata.md)、[0035](docs/adr/0035-toolsearch-stable-source-cues.md)、[0036](docs/adr/0036-toolsearch-definition-bound-discovery.md)。
- 开发树 Node 26.14.0 / DSH `0.4.0-rc.1` / Cordis 4.3.0 最终定向 **370/370** 通过；独立安装树 DSH `0.4.0-rc.2` 同范围 **370/370** 通过；失败与跳过均为 0。另有契约/文档/模块边界 **83/83** 和真实资源归属 **1/1** 通过。本轮没有运行完整六版矩阵或全量套件。
- [ADR 0034](docs/adr/0034-toolsearch-evidence-loading-and-bounded-metadata.md) 保留 16 工具样例的回执、完整正文、来源声明和全部工具声明 UTF-16 长度；第二轮新增的 `admin__read` 与 `+alpha read` 对照只按明确范围报告匹配/候选 JSON。没有付费模型对照、首次正确调用率或跨任务总成本结论，生产排序仍为 BM25。版本仍为 2.4.2。
- 兼容边界：旧 v1/v2 名字快照和无投影正文不恢复发现权限；同契约换对象可恢复，无法证明 provider 的非 MCP 工具只能证明契约变化；宿主在接管前已捕获的快照不能由公开接口重写。详见修复记录。

## v2.4.1 发布记录

2026-12-29 · **v2.4.1 已发布。** 输出精简的顶部“关闭 / 只观察 / 开启精简”是唯一日常控制；现有模式自动使用完整内置注册表，旧筛选列表不再限制生产匹配。旧 Active 且明确禁用原文保存时投影为“只观察”，只有用户主动开启精简才授权必要原文暂存。

### 已发布内容

- 模式、配置和执行：关闭立即停止处理、统计、会话评估和回读；开启/观察从同一完整注册表取候选，仍保留来源、平台、宿主版本、命令语义、完整性、保真和恢复条件准入。异步提交与回读复核配置代次和会话，开→关→开不会复活旧结果。
- 回读与统计：`output_recall` 仍按会话隔离，支持精确失败名、Git 完整范围与分页；回读后净节省允许为负并显示“回读后多用”。
- 工具页：当前实际注册的本插件工具由宿主按注册归属标记；`output_recall` 独立显示在“工具箱插件 / 本插件”，不再落入“其他插件与未识别 / 未分组”。未知来源不按名字猜测。
- 宿主工具证据：快照覆盖 11 个历史发行标签、102 个工具名。`0.3.0-rc.4 → 0.4.0-rc.1` 移除 `ralph` / `workflow`、迁移 `change_host` / `list_host` 包并记录 16 条 schema 变化；`0.4.0-alpha.1 → alpha.2` 只有两条会话查询 schema 变化，之后到 rc.1 无新增、移除、改名、别名、包迁移或补充源变化。

### 发布与验证

- PR #48 合并到 `main`，合并提交 `391161c`。标签 `v2.4.1` 触发 release 工作流并成功发布到 npm 与 GitHub Releases。当时 npm `latest` 为 `2.4.1`。
- 发布时全量 `npm test`：**1722/1722 通过**；Rust **78/78**；`contract:check`、`client:check`、`wasm:check` 与 `git diff --check` 通过。
- 清理旧任务目录后全量 `npm test`：**1714/1714 通过**；删除的 8 项仅检查已废弃的 `.tasks` 三件套格式，不涉及产品行为。
- PR CI 全部通过：Linux 全量、五版宿主矩阵，以及 Ubuntu / macOS / Windows 真实 CLI。五版矩阵同一制品五腿均 0 失败；0.3 两腿各 1 项按宿主能力跳过。

## 文档与事实来源

- 长期决策只写入 `docs/adr/`。当前输出精简行为见 [ADR 0030](docs/adr/0030-compactor-mode-owns-builtins.md) 与[输出精简设计](docs/output-compactor-design.md)。
- 协作流程：`Protect main` 对普通协作者保留 PR 与必需检查，仓库管理员有直推旁路；个人维护不必自己开 PR，正式发布仍只由版本标签工作流门禁。见 [ADR 0031](docs/adr/0031-admin-direct-main-push.md)。
- 生成、契约、矩阵和定向验证命令见 `tools.md`；CI 是发布验证入口。
- MCP 市场核实数据位于 `scripts/data/mcp-servers/`。旧 `.tasks/` 任务提示、执行计划、草稿、日志与一次性脚本已删除；历史复盘只在 `docs/history/` 保留，不能当作执行清单。

## 现行边界

- 两个独立宿主共用 profile 时没有跨进程主动通知；另一实例刷新或同步前仍按自己的运行态执行，过期写入会被拒绝且不会覆盖对方配置。
- 导航规则继续按逐调用宿主准入执行；`0.3.0-rc.5` 上的导航规则在 Active 下保留原文，其余已内置能力正常参与。

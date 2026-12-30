# ToolSearch 第二轮修复记录

**确定性实施项已完成，无待执行任务。** 本页保留第二轮根因、落地范围、验证证据与未验证边界；后续工作应另立规格。现行行为见[设计要求](../mcp-tool-search-design.md)，长期取舍见 ADR 0033–0036，交接状态见[memory](../../memory.md)。

## 发版前复核补丁

发版前故障注入与语义复核补齐了以下边界，未另立新方案：

- guard 在完整视图不可读且工具代次变化/不可信时，不再沿用缓存授权；它按当前策略分类工具，用当前定义重算身份，同一身份仍可调用，同名新契约或无法证明的受管定义失败关闭。
- workspace exclude 与 ToolSearch restrict 共用一个限制槽实现；释放失败重试成功会清空旧 key，同一 deny 会重新挂载。事务内的额外 `tools/change` 会在直接 resync 或 flush 的 depth 归零处补一轮。
- complete persona 且 native root 曾准入搜索入口时撤掉 `tool_search`；v3 协议只由状态层判定，上下文统计在 meta 与正文回退路径均可计入。
- `+server` 与另一来源的完整公开名/`owner.bare` 冲突时直接无匹配；裸词仍按该来源做关键词检索。browse 改为普通词过滤，用途首段在后续 Markdown 结构处终止。
- 第三轮审查复核把工具可见性收口为 per-Agent 完整重算事务：`tools/change` 事件同步刷新证据，失败保留旧限制并维持 `evidenceStale`；项目配置只在 exclude 实际变化时再走同一事务；搜索入口（`refreshToolSearchEvidence`）会先补一次过期证据再继续，恢复不再依赖下一次外部注册。
- 精确解析按“逐字公开名 → 大小写兼容公开名 → owner 限定名 → 裸名”确定身份，再应用 `+server` 约束；完整公开名或 owner 限定名冲突直接无匹配，不再借用其他来源同裸名或回退 BM25。
- 发现状态层新增 `commit` 与 `onRestore`：恢复待定时禁止写入并返回可重试错误，搜索、承诺、淘汰与本次 v3 快照一次提交；恢复完成后通知网关重新对齐可见性，投影读取故障期间的零命中搜索不会覆盖旧发现。
- 插件卸载时仅移交确实释放失败的 active/retired disposer 与所属 Agent 记录，新代接管、下一次同步或 Agent 销毁继续重试；完全释放的旧 state 仍删除。
- 同一 Agent 的 MCP 说明异步观察按递增序号提交，说明缓存与引导保留状态共用一个提交点，晚到的旧观察不能覆盖新结果。
- 宿主准入策略改为实测三腿（`0.3.0-rc.5`、`0.4.0-rc.1`、`0.4.0-rc.2`）加前向开放范围 `>=0.3.0-rc.5 <0.4.0-0 || >=0.4.0-rc.1`；移除 rc.4 与 alpha 腿，后续兼容版本不再被版本范围写死拒绝。决策见 [ADR 0037](../adr/0037-forward-open-dsh-admission.md)。

## 复核基线

起点为 `d9ef226` 加当时未提交的第一轮工作树。开发树实际环境为 Node 26.14.0、DSH `0.4.0-rc.1`、Cordis 4.3.0；目标隔离树为同版 Node、DSH `0.4.0-rc.2`、Cordis 4.3.0。开发锁与开发 `node_modules` 未改。

## 已完成

| 范围 | 根因 | 修复与证据 |
| --- | --- | --- |
| P0-A 说明隔离与稳定段 | 遮罩前原文缓存按服务器名全局共享；空段、退休通知和宿主撤回无法区分；长说明恢复可见会按可见性删除用途例，改写 `tool-search:capabilities` | 原文缓存改为 Agent 所有；只从当前作用域完整组装取证，退休/非本插件遮罩的空段清证据；provider 变化先观察原文再重算遮罩。用途例只由同一原文能否完整进入组头决定，不再随发现显隐改写。决定见 [ADR 0035](../adr/0035-toolsearch-stable-source-cues.md)。 |
| P0-B 接管、限制与竞态 | 配置错误跳过全局限制却按 state 报告 adopted；候选读失败被压成空集并释放 deny；旧限制释放/替换失败丢 disposer；销毁、旧代和迟到服务可回写状态 | 接管、项目配置、挂载结果、限制分别记账；配置错误仍同步全局策略并报告 `failed/project-config-invalid`，修复后重同步重试。候选返回 ready/empty/waiting/unavailable/failed 状态，未知保留限制。先挂新限制再退休旧限制，失败 disposer 留在所有者待重试。异步任务复核代次与存活性，迟到 `agents` 注入更新该代 readiness。见 [ADR 0033](../adr/0033-toolsearch-live-agent-takeover.md)。 |
| P0-C 宿主与 Agent 归属 | Gateway 合并进程级 Agent 表，再按 sessionId 首次匹配；诊断二次按 ID 查找 | 存活 Agent 枚举、工具页、报告和诊断共用当前 app root 入口；报告保留实际选中的 Agent 并直接交给诊断。删除未导入且无消费者的限制诊断闭包。 |
| P0-D 同名新契约 | 发现、v1/v2 快照和投影只保存名字；同名替换、换来源会继承旧授权 | 每项身份包含名称、完整说明、输入/输出 schema 与可证明 owner；逐项校验并在当前视图失效时移除，不动暂时不可见项。v3 meta/投影保存有序 `{name, identity}`，投影版本 7；v1/v2 与无投影正文名字失败关闭。见 [ADR 0036](../adr/0036-toolsearch-definition-bound-discovery.md)。 |
| P1-E 精确解析与回执 | 用最后一个 `__`、任意后缀和 `score === Infinity` 猜身份；`+server` 漏分流；去重后丢歧义；成功项进入近名；离线实验复制字段抽取 | 公共解析器按权威 owner 生成公开名、完整裸名、`owner.bare`/`owner bare` 别名，覆盖关键词、`+server` 与 `select`。排序分数只负责 BM25；精确证据显式。批次保留去重前来源事实、请求顺序、完整候选窗口与失败映射；成功/已发现项不进入未加载候选。生产 `schemaText` 由离线实验复用。 |

### 覆盖边界

- 同一 Cordis root 不能稳定并装两份 Gateway（服务键与投影键均按 root 唯一）。因此代次重叠层用公开 provider 契约验证 disposer 所有权与旧代清理后的下一请求；真实 Gateway 顺序完整重装由独立宿主用例覆盖，旧代异步接管由 `workspace-runtime` 可控异步点覆盖。没有把固定 deny 当作完整 Gateway 证明。
- DSH rc.1 宿主在接管前已捕获的请求快照仍无法由公开后置接口改写，见 ADR 0033；验证从就绪后的首个新快照开始。
- 非 MCP 工具若没有公开稳定 provider 标识，只能证明契约/名称变化，不能证明同契约换了来源。
- 没有付费模型调用、真实多来源留出任务；第二轮当时没有运行完整六版矩阵，后续发版前验证见下。不对模型准确率、首次正确调用率或任务总成本作结论。

## 验证记录

开发树 rc.1 的最终定向批次共 **370/370 通过，0 失败，0 跳过**：

| 批次 | 通过 |
| --- | ---: |
| `tool-search-03-native-hide` + `context-report-host` | 29 |
| `tool-search-03-host` + `tool-search-03-boundaries` | 33 |
| `tool-search-discovery` + `tool-search-state` + `tool-search-projections` | 42 |
| `tool-search-index` + `tool-search-index-generic` + `tool-search-runtime` + `tool-search-browse` | 181 |
| `workspace-runtime` | 85 |

独立 `0.4.0-rc.2` 安装树运行同一组 11 个文件，加 `tool-search-03-boundaries`，共 **370/370 通过，0 失败，0 跳过**。树由目标版本重装依赖，隔离 `DSH_HOME`、`DSH_AGENTS_HOME` 与 profile，运行后已删除。

补充验证：`package-contract`、`docs-parity`、`module-boundaries` 合批 83/83；真实项目 MCP 资源归属用例 1/1；`tool-search-index-field-eval.mjs` 正常打印对照。离线脚本只验证自造词面分布，不调用模型。

发版前最终验证（第二轮结束时）：完整 `npm test` **1787/1787**；29 个直接相关文件 **670/670**；同一 `2.4.3` 候选 tgz 的六版隔离矩阵全部 0 失败（两个 0.3 腿各 1 项宿主能力 skip，其余腿 0 skip）。

审查后第三轮发版验证：全量 `npm test` **1796/1796**；ToolSearch/工作区定向 16 文件 **474/474**；真实 Native 宿主 **30/30**（新增候选读取单次/持续失败后搜索恢复、卸载释放失败重装所有权、投影读取失败零命中不覆盖旧发现、大小写精确同名与来源冲突）；契约/文档/生成物相关 **101/101**；RPC/client/WASM/`git diff --check` 通过。同一 `dsh-toolbox-ui-2.4.3.tgz`（SHA-256 `3961be2596ad8a6619e77adb69e8531397669d08d17b565cf123bd7c95e58ffa`）完成三版隔离矩阵：`0.3.0-rc.5` 1795 pass + 1 宿主能力 skip，`0.4.0-rc.1` / `0.4.0-rc.2` 各 1796 pass，均 0 fail。详见 [memory](../../memory.md)。

发布：tag `v2.4.3` 的流水线 [52782319080](https://github.com/Imzl-zl/dsh-toolbox-ui/actions/runs/52782319080) 已发布 npm `2.4.3`（`latest`）与 GitHub Release。发布时 GitHub-hosted macOS arm64 runner 容量不足，任务排队 15 分钟被平台取消且未执行；tag 验证临时跳过 CLI matrix（同一制品此前已在 Ubuntu/Windows 真实 CLI 通过），main 以 `35fb6e7` 恢复完整三平台门禁。

最初回归先以 RED 固化：运行时 5 项覆盖跨 Agent 说明、撤回文本、同名新契约、权威精确名和 select 混合回执，`tool-discovery-source-boundaries` 1 项覆盖用途段改写，工作区 3 项覆盖配置损坏、视图失败和销毁竞态；修复后对应断言全部转绿。

### 精确查询对照口径

同一四工具合成库存（alpha 的 `admin__read`、`read`、`read_store` 与 beta 的 `read`，描述都含 read）中，审查基线实际观察到 `read` 先声明了 `admin__read`，`admin__read` / `+alpha read` 分别完整加载 4 / 3 项。修复后的真实注册入口与宿主用例只完整加载：

| 输入 | 当前完整项 | 当前只读候选 | 完整项数 |
| --- | --- | --- | ---: |
| `read`, `max_results=1` | `mcp__alpha__read` | beta `read`、alpha `read_store`、alpha `admin__read` | 1（旧实现选错定义） |
| `admin__read` | alpha `admin__read` | alpha `read`、alpha `read_store`、beta `read` | 4 → 1 |
| `+alpha read` | alpha `read` | alpha `read_store`、alpha `admin__read` | 3 → 1 |

在相同库存上只投影 `{matches, alsoMatching}`（UTF-16 `JSON.stringify().length`，不含 `instruction`、schema 签名或隐藏 meta）：`admin__read` 的旧形态全量匹配投影为 526，当前完整项加轻量候选为 307；`+alpha read` 为 394 → 264。`read` 的旧实现是否完整加载错定义不影响其完整项数量，故不拿字符下降作结论。审查记录只保存了上述旧完整项数量，没有当时的逐字回执，未伪造旧正文长度；这些数字不包含真实 token、缓存或全任务成本。

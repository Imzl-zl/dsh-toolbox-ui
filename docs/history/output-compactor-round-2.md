# 输出精简第二轮复审与修复记录

> **第二轮历史记录，停止执行。** 本轮样本与修复见[实施记录](#本轮实施记录)，后续事实见[第三轮](project-visibility-round-3.md)。当前行为只以 [ADR 0026](../adr/0026-output-compactor-evidence-and-rollout.md)、[ADR 0029](../adr/0029-release-by-real-effect-and-correctness.md)、[ADR 0030](../adr/0030-compactor-mode-owns-builtins.md)与[输出精简设计](../output-compactor-design.md)为准。

本轮对照[第一轮记录](output-compactor-follow-up.md)和 [ADR 0026](../adr/0026-output-compactor-evidence-and-rollout.md)，检查 `fe5e7fc` 之后的未提交工作树，含未跟踪的 `evaluation.js`。行号指第二轮复审时的工作树。发布收益基线仍为 `5ccb926`（v2.3.0）。

## Standards

### R1　阻断 · 保存成功与最终组合配置相反（S1、S2）

**已复现。** 在临时 profile 上运行真实 Cordis 网关，用宿主 `composeEntries` 组合文件和额外覆盖层。上层固定 `off`、召回关闭，提交 `active`、召回开启，网关返回 `live: applied` 并注册召回工具，重新组合仍是 `off / false`。反向测试中，从继承的 Active 恢复全部默认值，稀疏写入得到空补丁，重读仍是 Active。

[网关 L108–118](../../lib/compactor/index.js#L108) 写前读取组合，写后传的是字符串 `expect: 'present'`，随后直接应用 `nextConfig`。[事务 L249–278、410–416](../../lib/profile-composition.js#L249) 期望对象，未给配置时只确认条目存在。[序列化 L85–105、129–133](../../lib/compactor/config.js#L85) 又会移除显式默认值。违反事务约定中“被上层覆盖必须回滚”的要求。

**修复与验收。** 在现有补丁锁和回滚边界内重新组合，校验有效的精简设置与用户意图一致，再提交内存、工具与定时器。区分显式关闭、清空、恢复默认与删除覆盖。用真实组合函数覆盖上下层冲突、继承与重启，断言磁盘、RPC、工具集合和下一次实际调用一致。不能生效时明确失败并恢复旧状态。

### R2　阻断 · 同一个窗口刷新后仍然冲突（S1）

**已复现。** A、B 共用一个临时补丁。A 增加搜索，B 加清单被拒。B 按[面板刷新 L454–475](../../lib/client/85-compactor-face.js#L454) 调用 `status/settings/stats`，仍只拿到 pytest，再提交仍冲突。[读接口 L60–89](../../lib/compactor/index.js#L60) 仅看旧内存。[原测试 L439–455](../../test/compactor-host.test.mjs#L439) 手读文件并新建两个网关，跳过了真实刷新动作。

**修复与验收。** 让手动刷新和冲突处理使用 R1 的权威快照，区分持久化配置和当前生效状态。保留过期提交拒绝。两个网关全程不重建，B 刷新后只追加自己的项，A 再撤销时保留 B 的项、模式和召回设置。

### R3　待补 · 清理失败无诊断（S3）

**静态确认，沿袭旧逻辑。** [保存后复查 L298–305](../../lib/compactor/post-execute.js#L298) 在配置改变或工具不可用时用 `.catch(() => {})` 吞掉丢弃失败，可能留下未交付的明文。另有[过期读取 L355–382](../../lib/compactor/sidecar.js#L355) 在锁外删除，清空和配额清理却持锁。违反项目对显式失败和清理结果可信的要求。

**修复与验收。** 仍向用户返回原展示，单列清理失败及错误码，不记录正文。让过期删除和清空使用一致的互斥与计数规则。注入删除失败，验证状态可见。并发读取过期项和清空，核对磁盘与删除数。

## Spec

### R4　阻断 · “仅本会话”被其他会话抢占，关闭模式写审计（F7）

**已复现。** [面板 L643、795](../../lib/client/85-compactor-face.js#L643) 只发送规则和时限。[评估器 L104–142](../../lib/compactor/evaluation.js#L104) 允许任意先到的有效会话绑定。启动后让 B 先发截断的 `git ls-files`，再发 A 的正常请求，结果只接受 B。临时审计文件实际多出一条 `off / bash / truncated-output`，含会话及调用哈希，未见正文。[回调 L145–191、237–245](../../lib/compactor/post-execute.js#L145) 在关闭模式返回前走了生产审计。

**修复与验收。** 按 ADR 0026 L85、176，在启动时由宿主确认目标会话，状态查询、停止与采样均检查归属。无法确认时明确提示不可用。让生产审计与评估汇总各自按模式执行。B 的截断、MCP 错误和运行中任务不能抢占或污染 A。Off 下空目录不生成审计与旁存，已有文件字节不变。A 正常调用只执行一次。

### R5　阻断 · 包装读取和动态参数仍能触发替换（F3、F4）

**已复现。** 真实回调接收同一份合成 JSON，Active 开全部规则、关闭召回。普通 `cat data.json` 保持 2,183 B，`timeout 1 cat data.json`、`zcat data.json.gz` 和 PowerShell 的 `iex "Get-Content data.json"` 均变为 509 B。命令仅用作匹配输入。用真实 Git 的 `-W` 输出模拟 Bash 变量 `git diff $fmt …`，规划器将 28,933 B 改为 5,144 B。

[匹配器 L539–563、1061–1073](../../lib/compactor/matcher.js#L539) 对单阶段通用命令依赖排除列表，严格字面量复查仅用于导航。按 ADR L81、93 将可证明的语法、安全来源和输出形状作为所有候选的共同前置条件。未知读取包装、动态变量和参数展开直接保留，勿逐个补命令黑名单。通过两种模式的真实回调验证原文不变、零尝试、无提示、无旁存。保留已支持的静态管道和普通测试命令正例。

### R6　阻断 · 显式 Git 补丁仍会被摘要（F5）

**已复现。** 在本仓库将以下真实 Git stdout 交给随包 WASM 和 Active 规划器，召回可用。第一条从 131,330 B 变为 187 B，丢失 `GIT binary patch`。第二条从 13,969 B 变为 9,106 B，丢失完整 index。

```sh
git diff --binary 5ccb926 fe5e7fc -- lib/compactor/core.wasm
git diff --full-index 5ccb926 fe5e7fc -- lib/compactor/matcher.js
```

[Git 参数规则 L119–134、660–689](../../lib/compactor/matcher.js#L119) 将两项列为安全参数，也未对 diff/log 的全局呈现选项执行与导航等效的复查。按 ADR L15、110 收紧普通展示准入。保护显式补丁、完整索引和无法确认的呈现。在足以触发摘要的仓库上开启相关有损规则，逐字节比较最终消息，另用普通 diff 证明正例仍生效。

### R7　阻断 · 回读会错读旧文件或失效（F2、F5）

- 旧 v2 样本按顺序包含 `!first` 与字面文件名 `#1`，旧提示 `hunk:#1:1` 成功返回了第一个文件的内容。[选择器 L273–325](../../lib/compactor/selectors.js#L273) 把所有版本的 `#数字` 都当序号。
- 真实 `git -c color.ui=always diff 5ccb926 fe5e7fc -- lib/compactor/matcher.js` 从 16,954 B 变为 9,106 B，提示 `hunk:#1:4` 未命中。同一 diff 无颜色时命中。[Rust L294、360](../../crates/compactor-core/src/filters/git_diff_v1.rs#L294) 清理后编号，JS 在带 ANSI 的原文按行首定位。仓库配置也可开启颜色。
- 一条 `src/other.ts` 诊断的代码框含 `// check at app.js:7:4`，`file:app.js` 误报命中。[诊断提取 L108–124、354–375](../../lib/compactor/selectors.js#L108) 用邻近文字猜测路径。

**修复与验收。** 按 ADR L94、99 保持旧版本的路径语义，新记录明确区分编号和字面路径。摘要和回读共用同一份可核验的原文区间，无法定位就放行。诊断只认已支持格式的位置字段。对每一条提示验证对应路径和独有标记，含旧缓存重启、默认着色、文件名冲突、真实重命名和正文提及路径。

### R8　待补 · 大段展示清理无法逐字节取回（F4）

**已复现。** 未知命令的 `'Build step finishing     \r\n'.repeat(700)` 从 18,900 B 变为 139 B。[旁存选择 L114–178](../../lib/compactor/sidecar.js#L114) 在分页前拒绝 `full` 和 `page:0:full`，`lines:` 又把 CRLF 归一化。旁存本身仍有原文。现有设计明确限制单次 `full`，问题在于缺少能完整恢复大段原文的可用通道。

**修复与验收。** 先按 R5 放行未知形状。对已知展示清理样本，保留单次 16 KiB 上限。若没有逐字节恢复通道就保留原文。需要支持大样本时再提供原文续读，验证跨页 UTF-8、CRLF、尾空格和无末尾换行，拼回后与原展示字节相等。

### R9　阻断 · 准入只影响推荐，无法约束 Active（S4）

**已复现。** 在独立 Node 子进程中模拟 `process.platform = 'linux'`，`file-list-v1` 资格为 `unknown`。通过实际回调和随包 WASM，Active 仍将合成的 `git ls-files` 从 1,070 B 缩为 396 B。此为策略探针，未在 Linux 实机运行。[注册表 L12–16、81–97](../../lib/compactor/registry.js#L81) 对 Windows 固定推荐 rc.4，仅比较平台。[面板 L329–336、782–791](../../lib/client/85-compactor-face.js#L329) 只检查验证版本非空。[规划器 L34–45](../../lib/compactor/plan-compaction.js#L34) 未检查准入。

**修复与验收。** 按 ADR L70、85、113 逐项区分候选、允许主动应用和推荐。对两条新增导航规则，由网关按操作、当前平台、宿主版本与已有证据给出统一结果，供生产决策和面板共用。未知项可显式评估或 Shadow，主动模式保留原文。手填配置、全选、分类、单选和升级继承都要验证。不要因旧规则缺新字段而误停全部存量规则。

### R10　待补 · 评估改变生产故障状态，覆盖数失真（F7）

**已复现。** [网关 L34–46](../../lib/compactor/index.js#L34) 让评估和生产共用有状态的 WASM 实例。以缺失 WASM 文件注入故障，三次评估后同一实例从正常计数变为 `degraded: true`，三次仍全部记为已评估。单独传 `cat data.json` 也记作已评估。[评估器 L111–119、153–218](../../lib/compactor/evaluation.js#L153) 在首个事件时才冻结基线，而面板在点击时已选好候选。期间改配置会改变比较口径。

**修复与验收。** 按 ADR L176 隔离评估故障状态，启动时从同一快照冻结两套规则，保护、超限和执行失败单列。记录双方耗时及事实检查结果。分别验证启动后改配置、50 次与 8 MiB 边界、到期和停止。超过预算后不再做转换，区分观测次数和实际评估次数。评估故障不能改变下一次正常调用。

### R11　待补 · 估算器仍混算，缺失回读可能高报净收益（F7）

**合成 v3 事件已复现。** [汇总 L375–437、478–495、676–719](../../lib/compactor/audit.js#L375) 虽按估算器分桶，总计和每日曲线仍直接相加。两条 Active 分别省 5 个 `utf16-4-v1`、15 个 `bytes-4-v1`，总计和当日均显示 20。再加入请求 24 B、响应 60 B、缺 Token 字段的回读，整条被跳过，显示回读 0 B、净省 120 B。按可用字节计算是 36 B，若无法归属应显示未知。

**修复与验收。** 按 ADR L199–200 分指标判断完整性。字节按实际成本计算，Token 按估算器分列，混合窗口不给单一总计。缺字段时按受影响的模式、日期与指标标记未知。用混合 JSONL 验证轮转、重启、净负值和无样本。检查 RPC、三语面板与图表同口径。

### R12　待补 · Shadow 未核对剩余容量（S3、F7）

**已复现。** 临时目录已占 63,257 / 65,536 B。同一份 8,400 B 输入，Shadow 预测省 8,268 B，Active 以 `sidecar-capacity-exceeded` 放行。[规划器 L50–73](../../lib/compactor/plan-compaction.js#L50) 只检查单条上限，[写入 L292–317](../../lib/compactor/sidecar.js#L292) 才核算已有占用。

**修复与验收。** 按 ADR L73、85 复用同一容量计算，Shadow 只读预检、不得写入或淘汰。Active 锁内重新核对。固定占用时预测与实际一致，无法确认剩余容量时明确标注，区分预检可知的不足与未来磁盘故障。

### R13　验收缺口 · 现有测试仍允许关键错误通过（F8）

- [宿主夹具 L138–206、1676–1746](../../test/compactor-host.test.mjs#L138) 执行真实进程并经 AgentLoop，但由测试注册工具和渲染器，截断写死为 false，失败期望复用同一渲染器。补一组原生 DSH Shell 对照，用关闭模式的真实消息作参照，覆盖 stderr、非零退出、实际截断及 spill。
- [Git 保护测试 L1332–1350](../../test/compactor-host.test.mjs#L1332) 只开导航规则。开启对应有损规则后再比最终消息。[重命名测试 L1451–1459、1491–1508](../../test/compactor-host.test.mjs#L1451) 在 `git mv` 后用工作树对索引的 `git diff -M`，看不到已暂存的重命名。保留足够相似行，使用 `git diff -M HEAD`，先断言有 `rename from/to`，再逐条核对提示与原文件的映射。
- [Windows CLI 作业 L126–136](../../.github/workflows/ci.yml#L126) 强制检查 pwsh，却仅运行 host 文件。[AST 测试 L91–97](../../test/compactor-routing.test.mjs#L91) 在 routing 文件，找不到 pwsh 会跳过。把它纳入 Windows 必测路径，缺工具必须失败。按 ADR L211、219 为七项操作核对成功、稀疏、失败、未知及受保护样本清单。

## 第二轮执行顺序

| 批次 | 交付及验证入口 | 完成条件 |
| --- | --- | --- |
| 1　配置与会话 | R1、R2、R4，先扩展 `compactor-host` 的共享 profile 和双会话用例，再接面板 | 上层覆盖会回滚，原窗口能刷新重试，Off 评估不产生落盘记录，其他会话无法参与 |
| 2　原文与恢复 | R5、R6、R7、R8、R3，走 `compactor-routing`、`compactor-host`、`compactor-recovery` | 受保护输入逐字节相同，每条提示命中唯一原文，清理失败可见 |
| 3　准入与计量 | R9、R10、R11、R12，走 `compactor-core`、`compactor-client`、`client-i18n` 及宿主调用 | 资格未知不主动替换，评估不影响生产，回读成本、覆盖和预测可复算 |
| 4　发布证据 | R13，固定同一候选提交和制品，补三语真实浏览器、原生宿主、升级回退、平台 CI 和独立留出对照 | 下列发布门槛均有证据，失败项保留并定位到具体操作 |

每批先在现有真实入口复现，修复后保留反例，再按[工具速查](../../tools.md)更新受影响的契约、客户端和 WASM 生成物。

**可选优化。** [面板刷新](../../lib/client/85-compactor-face.js#L463) 并行请求 status 和 stats，两者都在同一目录锁下读取缓存用量。可让一次刷新共享一次用量快照。另测接近配额时逐文件扫描与锁等待对 p95 的影响，有数据再决定是否优化。保留跨进程容量校验。

## 验收与证据边界

- 本次在 Windows、Node 26.14.0、DSH rc.4 上抽跑 8 个现有定向用例，8 个通过，0 跳过。另用临时 profile、临时审计和旁存、合成工具结果、真实 Git stdout 和随包 WASM 复现上文反例。探针未提交为测试。没有访问私人会话。
- 发布前按 [ADR 0026 L215–229](../adr/0026-output-compactor-evidence-and-rollout.md#发布验收) 冻结独立项目、版本、许可、校验值、任务和标准答案。调参用过的样本归入回归集。对 v2.3.0 和候选比较同输入、同等配置下的最终展示。当前会话的两套规则使用同一版核心，不能代替跨版本对照。
- 增量按 `(Σ基线最终展示 B − Σ候选最终展示 B) / Σ基线最终展示 B` 计算，保留放行、失败和零收益。合计至少 15%，搜索和清单各自为正，至少两个独立项目为正，任务无新增错误。分平台、项目和操作报告。64 KiB 内新增热路径 p95 建议不超过 5 ms，另报冷启动、峰值内存、WASM 和包体增量。
- 本轮未跑全量、三腿宿主矩阵、跨平台实机 CI、真实浏览器、跨版本安装回退或批量收益评测。长耗时或付费动作执行前先估时、估费并取得同意。真实模型结果单列，首版离线准入不依赖付费 API。

**复审汇总**　Standards 共 3 组，最严重的是配置与最终组合相反。Spec 共 10 组，最严重的是会话评估越界和回读成功却返回了错误文件。

## 本轮实施记录

### 批次 1　配置与会话（R1、R2、R4）

- **R1 已修复并验证。** 网关保存时在补丁锁内以显式完整配置写入，再通过宿主真实 `readProfilePatches` + `composeEntries` 校验 `compactor` 的有效设置与提交意图一致，失败时由既有事务边界回滚磁盘且不提交内存、召回工具和定时器。新增回归覆盖上层固定 `off`/关闭召回时提交 `active`/开启召回被拒并回滚、下一次真实调用与工具集合不变；继承 Active 时显式关闭、清空过滤器、恢复默认值均生效且重启后仍为默认；删除本地覆盖后重新组合会如实暴露继承配置，并与 `persistedSettings`/`liveSettings` 区分。
- **R2 已修复并验证。** 网关 `status`/`settings` 返回完整组合的权威有效配置、持久化配置与当前运行期配置三层快照；面板冲突时先重新读取 `status`/`settings`/`stats` 再保留错误提示。两个全程不重建的真实网关共用 profile：冲突方刷新后重试只追加自己的过滤器，另一方刷新后撤销自己的添加仍保留对方的过滤器、模式和召回设置。
- **R4 已修复并验证。** 启动评估时由宿主从运行中会话确认唯一目标（多会话需显式 `sessionId`，否则明确不可用）；评估器的查询、停止与采样检查目标归属。Off 模式评估不再写生产审计或旁存；另一会话的截断输出、MCP 错误和运行中任务既不抢占也不污染目标会话，目标调用只执行一次。空目录不生成审计/旁存，已有文件字节保持不变。
- **验证。** `compactor-host`、`compactor-core`、`compactor-client`、`profile-composition`、`package-contract` 定向共 138 通过、1 跳过（缺少真实 `rg` 的宿主渲染腿）；`contract:check`、`client:check`、`wasm:check`、`git diff --check` 通过。客户端产物已按分片重建。
- **未通过/未执行。** 本批次没有已复现的未通过项。完整 Windows/Linux/macOS 宿主矩阵、Linux/macOS 实机、真实浏览器与全量 `npm test` 未执行，仍按发布门槛保留。

### 批次 2　原文与恢复（R5、R6、R7、R8、R3）

- **R5 已修复并验证。** 匹配器在候选解析前统一拒绝动态变量/参数展开，并只豁免静态无展开的良性前缀语句；通用兜底还拒绝路径样参数和动态求值程序，未知读取包装不再依赖命令黑名单。新增真实宿主 Active/Shadow 回归覆盖 `timeout 1 cat data.json`、`zcat data.json.gz`、PowerShell `iex "Get-Content data.json"` 与 Bash 动态 `git diff $fmt`：原文逐字节一致、审计尝试列表为空、无回读提示、旁存为零；既有静态管道、测试命令与普通 diff 正例保留。
- **R6 已修复并验证。** Git 展示白名单移除 `--binary` 与 `--full-index`，显式补丁和完整索引改为放行。真实临时仓库中两条显式输出与 Git stdout 逐字节一致，普通 diff 仍生成摘要并写入旁存。
- **R7 已修复并验证。** 选择器按记录版本保持旧 v2 的字面路径语义，新 v3 记录使用明确的编号语义；ANSI 与 CRLF 原文按 Rust 清理规则建立行映射，回读返回原始着色行；规划器在替换前逐条验证摘要中的具体提示能唯一定位，否则保留原文；诊断 `file:` 只接受支持的位置字段。真实仓库回归覆盖默认着色与显式 `-c color.ui=always`、`hunk:#1:4` 等多 hunk、`!first`/`#1` 文件名冲突、真实 `git mv` 重命名后的 `git diff -M HEAD` 与 `rename from/to`，逐条提示验证唯一标记；旧 v2 重启缓存与代码框正文提及路径均有反例。
- **R8 已修复并验证。** 展示清理改用 `full` 作为恢复提示，`full`/`page:N:full` 通过既有 16 KiB 响应预算分页；真实 `output_recall` 回调拼接大量 CRLF、尾空格、UTF-8 与无末尾换行的原文后逐字节相等，展示清理仍保留单次响应上限。
- **R3 已修复并验证。** 保存后复查触发的丢弃失败不再吞掉：仍返回原展示，审计拒绝列表单列 `sidecar-discard-failed` 与错误码，状态诊断显示清理阶段错误且不记录正文。过期删除改在目录锁内执行并与清空/配额共用实际删除计数；注入删除失败验证状态与磁盘保留，并发过期读取和清空合计只删除一次。
- **验证。** `compactor-host`、`compactor-recovery`、`compactor-core`、`compactor-routing`、`compactor-client`、`profile-composition`、`package-contract` 定向共 167 通过、1 跳过（缺少真实 `rg` 的宿主渲染腿）；`contract:check`、`client:check`、`wasm:check`、`client-i18n`、`docs-parity`、`git diff --check` 通过。本批次未改 Rust，WASM 校验沿用现有生成物。
- **未通过/未执行。** 本批次没有已复现的未通过项。全量 `npm test`、Windows/Linux/macOS 宿主矩阵、Linux/macOS 实机、真实浏览器、批量收益评测与付费模型测试未执行；R9–R13 仍未实施。

### 批次 3　准入与计量（R9、R10、R11、R12）

- **R9 已修复并验证。** 注册表按候选、主动允许与推荐三态输出，并结合当前平台、通过安装包读取的宿主版本和完整证据统一判定；旧 28 项规则保持可用。网关在启动时固定准入上下文，状态、设置、生产规划与显式评估共用同一判断；Active 对未准入规则在调用 WASM 前拒绝并记录 `filter-not-admitted`，Shadow 与显式评估仍可比较。面板按网关字段校验证据完整性，展示候选、准入、主动模式与宿主版本状态，未知规则仍允许配置但主动模式保留原文。真实宿主与客户端回归覆盖当前平台、其他平台、版本不匹配、宿主版本不可读、旧规则、手填配置、全选、分类、单选、继承配置以及面板标签。
- **R10 已修复并验证。** 评估器保持独立的 WASM 实例，在停止、到期、重新启动与释放时清理；启动时冻结候选、基线、召回与准入快照。未匹配、保护、宿主超限、WASM 异常和事实检查失败分别计数，只有完成双方比较才进入已评估；超过 50 次调用或 8 MiB 输入预算后不再触发转换，并保留观测次数、实际评估次数与耗时/事实统计。注入评估 WASM 故障只让评估实例降级，不改变生产实例的就绪状态与下一次真实调用。
- **R11 已修复并验证。** 审计按指标、模式、日期和桶分别维护完整性，不再因缺字段跳过整条记录：缺回读请求字节只让请求与净收益未知，已返回字节仍计入；缺 Token 只影响 Token 指标与对应估算器，字节成本、净收益符号和召回计数保留；混合估算器的顶层与每日单一 Token 总计为 `null`，按估算器分列，并由 `metrics` 与 `incompleteByField`/`incompleteByMode` 标明可用范围。面板与图表消费同一口径，混合或缺失日期不画合并柱，改为分列或未知；`byFilter`、原因字节与保护字节遇 `null` 不再转成真实 0。回归覆盖轮转、重启、混合估算器、缺实测字段、缺失回读成本、负净收益、空审计及三语词典（英文 1178 键、241 个带占位符词条）。
- **R12 已修复并验证。** 旁存把过期与配额淘汰抽成同一纯投影，写入锁内与只读预检共用；`inspectCapacity` 只读取目录并预测剩余容量，无法读取时返回独立的容量未知结果。规划器对需要旁存的计划要求容量快照：Shadow 与显式评估用只读快照检查，Active 在提交锁内再次核对；已知不足、无法确认容量、单条超限与最终写盘失败使用不同原因。真实宿主回归覆盖：占用 63,257 / 65,536 B 时 Shadow 与 Active 都对 8,400 B 输入记录 `sidecar-capacity-exceeded` 且不写入；两个 40,000 B 旧项下 Shadow 只预测淘汰而不删除或落盘，Active 实际淘汰后预测与实测节省字节一致；容量目录不可读记录 `sidecar-capacity-unknown` 与诊断错误码，后续注入写入 `ENOSPC` 记录 `sidecar-save-failed`；预检通过后并发填满缓存，Active 在目录锁内以 `sidecar-capacity-exceeded` 保留原文并只留下最新旧项。
- **验证。** `compactor-host`、`compactor-recovery`、`compactor-core`、`compactor-routing`、`compactor-client`、`client-i18n`、`profile-composition`、`package-contract`、`docs-parity` 定向共 226 通过、1 跳过（缺少真实 `rg` 的宿主渲染腿）；`contract:check`、`client:check`、`wasm:check`、`git diff --check` 通过。客户端产物重建为 13 分片 / 13720 行。批次 1 的 138/1 与批次 2 的 167/1 记录保留。
- **未通过/未执行。** 本批次没有已复现的未通过项。R13（批次 4）尚未实施；全量 `npm test`、Windows/Linux/macOS 宿主矩阵、Linux/macOS 实机、真实浏览器、批量收益评测与付费模型测试未执行。

### 批次 4　验收缺口（R13）

- **R13 已修复并验证。** 原生 DSH Shell 对照不再复用测试自注册的伪渲染器：开发依赖加入了原生 `dsh-tool-pwsh` / `dsh-tool-bash`、两种本地执行器、本机子进程、Shell 环境、工作目录、文件系统和相关宿主包，并同步了锁文件；真实宿主用例直接挂载这些原生插件，经真实 AgentLoop 以 Off 模式的最终消息为参照。覆盖 `git status` 的 stderr 与非零退出保持逐字节不变；普通且带非零退出的 `git diff --no-index` 在 Active 下被压缩且保留退出码；超过原生 4096 字节上限的 diff 产生真实 `[output truncated; full output: …]` 与 spill 文件，完整原文在 spill 中、Active 最终消息除新 spill 路径外与 Off 相同，并分别记录 `truncated-output`、`empty-stdout` 与一次真实压缩。
- **R13 已修复并验证（续）。** Git 保护用例在开启 `git-diff-v1`、`git-log-v1`、`terminal-clean-v1` 和 `json-toon-v1` 后仍逐字节比对最终消息，显式补丁、日志 stat 与 blob 保持原样且不写旁存；相邻普通 diff 用例继续证明正例可压缩并保留回读。Windows 真实 CLI 作业现在同时必测 `compactor-host.test.mjs` 与 `compactor-routing.test.mjs`；`COMPACTOR_CLI_CI=1` 下 Windows 缺少 `pwsh` 会直接报错而不是跳过，已用剔除 `pwsh` 的 PATH 实测得到明确失败。七项注册表操作新增可执行样本清单测试，逐一核对成功、稀疏、失败、未知、受保护五类样本：前两类必须路由且成功样本可逆、稀疏样本保留（`insufficient-path-gain`），失败样本保留（`non-clean-output`），未知与受保护样本不得进入格式变换；清单键必须与注册表的七项验证操作完全一致。
- **验证。** `compactor-host`、`compactor-recovery`、`compactor-core`、`compactor-routing`、`compactor-client`、`client-i18n`、`profile-composition`、`package-contract`、`docs-parity` 定向共 228 通过、1 跳过（缺少真实 `rg` 的宿主渲染腿）；`npm ls --depth=0`、`contract:check`、`client:check`、`wasm:check`、`git diff --check` 通过。本批次未改 Rust 与客户端分片，沿用现有生成物。
- **未通过/未执行。** 没有已复现的未通过项。原生 Shell 对照仅在本机 Windows 实际执行；Linux/macOS 的 bash 原生路径未在实机执行。GitHub Actions 尚未实际运行，三腿宿主矩阵、全量 `npm test`、真实浏览器、批量收益评测与付费模型测试未执行；ADR 0026 的独立留出项目、v2.3.0 同配置最终展示对比与发布验收门槛仍未满足，候选保持 2.3.0、默认关闭。

# 输出精简第一轮复审与修复记录

> **第一轮历史记录，停止执行。** 后续事实见[第二轮](output-compactor-round-2.md)和[第三轮](project-visibility-round-3.md)。当前行为只以 [ADR 0026](../adr/0026-output-compactor-evidence-and-rollout.md)、[ADR 0029](../adr/0029-release-by-real-effect-and-correctness.md)、[ADR 0030](../adr/0030-compactor-mode-owns-builtins.md)与[输出精简设计](../output-compactor-design.md)为准。

审查范围为 `5ccb926`（v2.3.0）到 `fe5e7fc`，共 43 个文件。复审开始时没有额外工作树改动。以下行号均指 `fe5e7fc`，需求出处为 [ADR 0026](../adr/0026-output-compactor-evidence-and-rollout.md)。复审轮次只修订了文档；后续修复进度记录在文末，未列出的反例仍按原结论处理。

**结论**　保留候选状态。七种导航操作已有入口，两个新过滤器能通过现有独立解码样例。复审发现可读错原文、回读不可达、受保护内容被替换和配置回滚失效等反例。先修这些问题，再评价收益。默认保持关闭，需要观察时用 Shadow。不要据面板的“已验证”字样推荐全面启用。

## 验证边界

- Windows，Node 26.14.0，实际加载的 `@deepseek-ai/dsh-tools` 为 `0.3.0-rc.4`。清单开发基线为 `0.4.0-alpha.1`，CI 用 Node 24，本地结果不能代表其余环境。
- 设置 `COMPACTOR_CLI_CI=1`，六个 `test/compactor-*.test.mjs` 加 `client-i18n`、`theme-contract` 共 **81 通过、0 跳过**。RPC、客户端和随包 WASM 三项检查通过。Windows 分支实际跑 Git、rg、pwsh，GNU grep 留待 Linux 分支验证。
- 补充探针使用真实 Cordis、DSH AgentLoop、脚本化模型响应、前台工具夹具和随包 WASM。Git 指定格式取本仓库真实 stdout，表格和性能反例为合成输入。探针未写入正式测试，下一轮先将失败行为固化。没有重跑全量、三腿矩阵或付费任务。
- 下列 **阻断** 表示存在错误结果、配置或性能风险，**待补** 表示规格或验收证据不完整。部分问题从 v2.3.0 延续至今，已在相应条目中标明。

## Standards

### S1　阻断 · 配置写入读错了快照

[网关](../../lib/compactor/index.js) L86–109 在补丁锁内读了磁盘，校验 `expectedFilters` 和合并时却取 `this._config`。两个网关共享同一 profile，起初均选 pytest。A 添加搜索，B 用旧快照添加清单，两次都报告成功，磁盘只剩 pytest 和清单。现有 [宿主测试](../../test/compactor-host.test.mjs) L244 只覆盖同一网关。违反 ADR 0026 L74 的并发更新约束。

在现有补丁事务内识别持久化版本和当前有效配置，拒绝过期提交，保留其他字段与继承设置。用两个真实网关验证添加、撤销、切换模式及另一个窗口关闭召回，刷新后重试只能合并自己的改动。

### S2　阻断 · 保存失败后内存仍生效

[网关](../../lib/compactor/index.js) L107–117 先赋值再同步工具。[扫描缓存](../../lib/compactor/sidecar.js) L247–256 遇到非目录会抛错。用普通文件占住测试缓存路径，从 off 切换为 active 加导航规则，RPC 报 `ENOTDIR` 并回滚磁盘，`settings()` 仍返回 active。[定时同步](../../lib/compactor/recall-tool.js) L98–104 也缺少异常处理。违反 [现有提交事务](../../lib/profile-composition.js) 的回滚约定。

把设置、工具注册和定时器作为一次生效操作。注入扫描及注册失败，核对磁盘、RPC、下一次真实调用和工具集合都保留旧状态。后台失败必须有诊断，不能导致未捕获异常。

### S3　阻断 · 缓存总量与清空结果不可信

[缓存](../../lib/compactor/sidecar.js) L25–29、213–244、286–353 只比较单条大小与上限，清理由后续保存触发。总量设 65,536 B，连续三次各约 40,700 B 的重复日志，实测落盘 126,252 B。停止写入后没有定时清理。读取目录或删除失败还可能报告零占用或清空成功。节流是已有行为，当前 v2 预检仍未处理累计占用。见 ADR 0026 L98 和仓库的显式错误要求。

让写入和清理共享容量判断，计入已有文件和并发写入，按既定配额淘汰或保留原展示。只将确实不存在视为空目录，部分失败需回报。验证串行、并发、停写、删除失败及并发清空，检查实际文件总量与已返回提示的可读性。

### S4　待补 · 界面把可逆性当作验收状态

[注册表](../../lib/compactor/registry.js) L39–40 只给新规则标 `reversible`。[面板](../../lib/client/85-compactor-face.js) L583–587、785 直接列为“已验证”，未读取操作、平台或推荐资格。显式 Git 格式又未列入 L225–235 的保护集合，单次 `git log --stat` 会被列作“优化机会”。违背 ADR 0026 L50、70、85 的规则准入和统计约定。

从网关提供操作、平台、验证版本与推荐状态，资格未知时明确显示未知。保护、拒绝和可优化原因应有统一分类，只有明确可优化的项才能进入机会列表。验证缺能力字段的旧端、显式格式、宿主保护和三语呈现。

## Spec

### F1　阻断 · 全局注册不能证明当前 Agent 能回读

ADR 0026 L85 要求“确认召回工具可用，再替换”。[网关](../../lib/compactor/index.js) L42、[注册管理](../../lib/compactor/recall-tool.js) L117 与 [回调](../../lib/compactor/post-execute.js) L160–178 只确认有注册句柄。

在 [真实宿主夹具](../../test/compactor-host.test.mjs) L151 为 NativeRoot 传 `{ allow: ['pwsh'] }`，重放 L325 的 Active pytest。实测状态仍报告已注册，模型只收到 pwsh，工具结果却缩成 2,031 个字符并带召回提示。实际调用报 `unknown tool "output_recall"`。

**先做这一项。** 在真实执行作用域确认该 Agent 可调用本插件的召回工具。验证受限组保持完整结果、无提示、无旁存，审计能解释原因。对照组允许两项工具，必须能用提示取回 `test_failure_11` 的独有断言。保留权限和工具可见性边界，不得自动放开工具。

### F2　阻断 · 重复调用 ID 覆盖历史原文

ADR 0026 L73、94 要求旧有损结果能在原会话恢复。[缓存](../../lib/compactor/sidecar.js) L17–18、67、218–219、276–277 延续旧实现，以会话和模型调用 ID 决定唯一文件。真实 AgentLoop 同一会话两轮都发 `repeated-call`，只改变断言内容。两条提示 ID 相同，用第一条提示读出第二轮标记。

每一次保存都要独立定位，禁止覆盖另一份有效结果。保留旧格式只读、会话归属和过期校验。覆盖串行与并发重号、乱序完成、设置变化后丢弃、跨会话拒绝和重启后按两条旧提示分别回读。

### F3　阻断 · 未知 Shell 语法仍进入通用处理

ADR 0026 L81 要求“保护优先于可选过滤器和通用清理”。[匹配器](../../lib/compactor/matcher.js) L182–187、383–402、822–839、873–888 在解析失败后仍按空白拆分尝试通用规则。Active 关召回，用 `cat<file.json` 与 20 行同构 JSON，规划器经随包 WASM 将 1,592 B 改为 262 B。`uv run cat example`、版本化 Python、`Get-ChildItem data.json | ForEach-Object { Get-Content $_ }` 也能命中。PowerShell 双引号路径 `"C:\$folder\*.js"` 的反斜杠还会吞掉变量起始符。

让语法解析明确区分已确认输入和无法确认输入。未知管道、重定向、包装读取、动态展开和二进制在选择候选前直接保留。PowerShell 的两个静态模板以真实 AST 和 CLI 作离线对照。全部过滤器开启时复测相同反例，覆盖 Shadow 与 Active，并保留合法命令的正例。

### F4　阻断 · 展示清理和表格存在不可逆替换

ADR 0026 L93 要求“会丢事实或原文的处理遵循有损策略”。[规划器](../../lib/compactor/plan-compaction.js) L27–40、65–67 在算出是否需要恢复之后才给清理结果标注 `presentation`。[终端清理](../../crates/compactor-core/src/filters/terminal_clean_v1.rs) 仍把删行尾空格、合并空行和换行转换算为无损。召回关闭时未知命令输出从 36 B 变 15 B，未写旁存。

另以六行定宽 `NAME / TYPE / AGE` 表格对照，TYPE 留空和字面 `-` 经 [列解析与渲染](../../crates/compactor-core/src/primitives/column_table.rs) L128–173 得到完全相同的文本，两者均报无损。解析器早已存在，本次 [注册表](../../lib/compactor/registry.js) 又将 `kubectl-v1` 标为恒无损。

在规划前统一确定变换等级和恢复要求。未知形状直接放行，语义不唯一的表格不能承诺无损。测试逐项核对空值、连字符、重复空格、ANSI、CRLF、末行及数字等价性，召回关闭时不得交付不可恢复的结果。

### F5　阻断 · Git 显式输出和精确定位仍会出错

ADR 0026 L15、99、110 要求保留显式格式，拒绝路径歧义。

- [参数识别](../../lib/compactor/matcher.js) L6、29–37 只保护部分格式。用 `git diff -W 5ccb926 fe5e7fc -- lib/compactor/matcher.js` 的真实 stdout 经 Active 规划，28,933 B 变约 5.3 KB。`git diff -u`、`git log --dirstat -n 3 fe5e7fc`、`--raw`、`--compact-summary` 也能被摘要。按可证实的普通展示形式准入，不明参数保留全文。
- [Rust 提示](../../crates/compactor-core/src/filters/git_diff_v1.rs) L51–54、164 按最后一个 ` b/` 拆并裁剪空白，[JS 选择器](../../lib/compactor/selectors.js) L189–202、217、370、383 则拆所有分隔符并裁剪输入。真实 Git 仓库同时修改 `foo.js`、` foo.js`（首字符为空格）和 `app b/foo.js`，三条提示同名，第二个文件的请求读到第一个，第三个无法定位。诊断里的 `my app.js:7:4` 也可能误中 `file:app.js`。

在摘要生成和回读之间使用同一套无歧义定位规则。真实 Git 中逐条执行提示，校验各自独有内容，无法唯一定位就整份保留。加入重命名、大小写、引号、行尾空格和诊断正文仅提到路径的反例。

### F6　阻断 · 搜索长行会同步阻塞宿主

ADR 0026 L72 要求“单次顺序扫描”。[路径解析](../../crates/compactor-core/src/primitives/path_runs.rs) L34–100 对每个冒号都用 `valid_path` 重扫完整前缀，最坏时间复杂度为 O(n²)。随包 WASM 接收 `'src/data.ts:1:' + 'a:'.repeat(n) + 'a\n'`，n 为 2,048、4,096、8,192 时，约 4、8、16 KiB 分别耗时 64、156、651 ms，最终均保持原文。这是本机单次退化样本，不能当 p95。

行号和列号共用单次扫描，保留多解拒绝、盘符和正文原字节。用输入翻倍时的扫描工作量检查复杂度，另对普通样本和长行按同硬件 v2.3.0 基线测热路径。不要靠放宽宿主预算或脆弱的单次计时断言通过。

### F7　待补 · 统计不能证明候选相对基线的收益

ADR 0026 L75、174–176、199–200 要求“旧版本单列，不伪造缺失字段”和当前会话同输入比较。[审计](../../lib/compactor/audit.js) L135–178 把旧替换合入新汇总，旧回读在版本计数前已入桶，缺少参数成本按零算。[面板](../../lib/client/85-compactor-face.js) L603–611 缺回读字节时推导净收益。旧端仅给 8,400 B 节省、15 次回读，会显示回读 0 B。现有 Shadow 只计算当前配置，没有同输入双版本对照。

分开旧版、估算器、模式与调用类型，缺数据展示未知。用混合 JSONL 验证重启、轮转、负收益、零次与未采样的区别。补规则及配置版本、形状、实际采用项、拒绝详情、回读结果分布与写入结果。净字节保留明确成本边界。会话评估需主动选择、有时限、只在内存同输入比较、无二次执行或正文持久化，未评估单列。

### F8　待补 · 跨平台与发布证据

ADR 0026 L117、139、211–229 要求七项逐项验证，含稀疏、错误、未知及受保护样本。[宿主用例](../../test/compactor-host.test.mjs) L86–154、188–211、647–741 运行真实 CLI 和 AgentLoop，但两平台都用 pwsh 夹具，并复用插件渲染器，固定成功、空 stderr 和未截断。真实 PowerShell 只跑无上下文的第一种管道，宿主用例中的解码器不会把命中标记放回路径前。另有 [WASM 级解码测试](../../test/compactor-navigation.test.mjs)，尚未覆盖这条链路。

补真实宿主 Bash / PowerShell 渲染对照，统一独立解码测试，逐项检查路径、列、标记、顺序、退出状态与最终消息。将受保护请求也在相关有损规则开启时验证。保留 [CI](../../.github/workflows/ci.yml) 必测命令缺失即失败，补 PowerShell AST、macOS/BSD grep、三语浏览器交互、升级回退、同提交宿主矩阵与包内容核对。

## 第一轮执行顺序

| 顺序 | 交付范围 | 结束条件 | 状态 |
| --- | --- | --- | --- |
| 1　可恢复性 | F1 → F2，随后 S3 | 受限 Agent 不改写，同号调用各读各的，失败与超限有可观察结果。先把 F1 从失败测到通过。 | 已完成；宿主、恢复、路由 30/30 |
| 2　配置一致性 | S1、S2 | 两个网关共用真实文件，旧提交被拒，故障回滚后下一次调用与磁盘一致。 | 已完成；宿主、恢复、组合 45/45 |
| 3　原文和事实保护 | F3、F4、F5 | 每个反例都走真实回调。受保护输入字节一致，所有展示的定位提示都能准确回读。 | 已完成；精简五组 58/58，Rust 73/73 |
| 4　导航与准入 | F6、S4、F7 | 长行扫描线性，操作和平台资格可追溯，统计能够区分未知、零值和真实成本。 | 已完成；精简七组 103/103，Rust 75/75，生成物检查通过 |
| 5　验证与发布判断 | F8 和 [发布验收](../adr/0026-output-compactor-evidence-and-rollout.md#发布验收) | 逐平台、逐族出具结果。未达标保持观察，不发版。 | 部分完成。已补宿主渲染、macOS CI 配置与包内容检查，其余证据转入后续计划 |

### 第一阶段修复记录

- F1：`recallAvailable` 改为用宿主 `ctx.tools.get(name, agent)` 校验当前 Agent 能解析到本插件的召回定义。真实 `AgentLoop` + 仅允许 `pwsh` 的 `NativeRoot` 保持完整 pytest 输出、无旁存、无提示，审计记录 `recall-unavailable`；显式允许 `pwsh` 与 `output_recall` 的对照组按提示读回 `test_failure_11` 独有断言。
- F2：新缓存记录使用每次保存独立的 16 位十六进制 ID，记录格式升至 v3；旧 v1/v2 哈希 ID 保持只读兼容。跨进程目录锁串行化写入，目标 ID 已存在时明确失败；真实宿主同会话、同调用 ID 的两轮结果分别保存并分别回读。
- S3：容量核算与写入共用同一目录锁，计入已有文件并原子淘汰过期或超限旧项；剩余空间不足时拒绝新保存并保留原展示，不返回不可达提示。目录读取、清空和删除只忽略真实 `ENOENT`，其它失败直接报告；并发清空按锁报告真实删除数。
- 验证：`node --test --test-timeout=60000 test/compactor-host.test.mjs test/compactor-recovery.test.mjs test/compactor-routing.test.mjs` 为 30 通过、0 跳过；`git diff --check` 通过。宿主真实执行、其他平台与发布验收尚未完成。

### 第二阶段修复记录

- S1：补丁事务内按完整 profile 组合读取当前有效配置；组合不可用时明确回退到该 profile patch 的当前值。`expectedFilters` 和部分更新都基于该快照，不再使用网关的旧内存副本。两个真实宿主共享同一 patch 时，旧提交被拒；新建刷新后的宿主可重试添加、撤销，另一个窗口关闭召回时仍保留当前 mode、filters、recall TTL 和无关配置。
- S2：内存配置与召回工具/定时器由同一 `_applyLiveConfig` 提交。扫描或注册失败发生在状态变更前，旧配置、旧工具和旧定时器保持；磁盘由既有 `commitPatch` 回滚。后台 60 秒刷新失败被捕获并以 `{code, message, phase, at}` 写入 `status().diagnostics`，不再产生未捕获异常。
- 验证：`node --test --test-timeout=60000 test/compactor-host.test.mjs test/compactor-recovery.test.mjs test/profile-composition.test.mjs` 为 45 通过、0 跳过；覆盖共享真实 patch、继承配置、扫描失败、注册失败、下一次真实调用、后台刷新诊断和既有 profile 回滚契约。`git diff --check` 通过。

### 第三阶段修复记录

- F3：匹配器区分 PowerShell 与 POSIX 转义；重定向、未知管道、包装器/版本化解释器、脚本块读取和动态展开在选择候选前放行。NUL 输出在回调进入过滤器前记为 `binary-output`。全部过滤器开启的 Active/Shadow 真实回调保持原文；`cat<file.json`、`uv run cat`、版本化 Python、`ForEach-Object { Get-Content $_ }` 和 `"C:\$folder\*.js"` 均有回归；两种静态 `Select-String` 模板另由真实 PowerShell AST 对照，合法简单链和 `pytest | Select-Object -Last` 保持可处理。
- F4：注册表为 `terminal-clean-v1` 声明 `presentation`，为 `kubectl`、`docker`、`gh`、包管理表格路径声明 `lossy`；规划器先按等级要求召回，再计算提示后的最终大小。Rust 展示清理不再报无损，列分类表不再报恒无损；空值与字面 `-`、重复空格、前导零、ANSI、CRLF、行尾空白和末行变化都要求旁存。召回关闭保留原文，开启后可 `full` 恢复逐字节原文。
- F5：Git diff/log 改为保守参数白名单，`-W`、`-u`、`--raw`、`--dirstat`、`--compact-summary` 和未知格式参数全部放行。Rust 按 Git 头规则解析前导空格、` b/`、引号和 rename 路径；生成提示改为稳定的 `file:#n` / `hunk:#n:m`，JS 回读支持序号与精确路径选择器。真实仓库同时包含普通、前导空格、含 ` b/`、中文引号和 rename 路径，逐个提示都只回读各自 hunk；诊断正文仅提到路径时不再误命中 `file:`。
- 验证：`node --test --test-timeout=60000 test/compactor-core.test.mjs test/compactor-host.test.mjs test/compactor-recovery.test.mjs test/compactor-routing.test.mjs test/compactor-navigation.test.mjs` 为 58 通过、0 跳过；`cargo test --manifest-path crates/compactor-core/Cargo.toml` 73 通过；`npm run wasm:check` 通过（351,251 B，30 filters）；`git diff --check` 通过。

### 第四阶段修复记录

- F6：`path_runs` 改为单次扫描状态机，行号、列号与路径共享扫描，保留多解拒绝、盘符和原字节。Rust 线性工作量测试与 WASM 长行回归通过；同一硬件、单次中位样本下，普通样本由 0.060 降到 0.044 ms，2/4/8K 冒号长行由 30.3/118.3/470.7 降到 0.23/0.20/0.39 ms。该结果不是 p95，v2.3.0 没有这两个新过滤器。
- S4：网关在 `supportedFilterSpecs[].admission` 提供操作、平台、当前平台、验证版本和推荐状态。面板只把字段完整、平台匹配且明确推荐的规则列入“已验证”；旧端缺字段和 Linux 等未验证平台显示“资格未知”，不提供推荐添加。保护、拒绝、可优化与未知原因统一分类，只有显式可优化原因进入机会列表；显式 Git 格式和二进制输出不再被当成机会，过时的 `kubectl` 无损文案已修正，三语文案同步。
- F7：审计记录升至 v3，按 schema 版本、估算器、模式、调用类型和形状分列；v1/v2 与轮转日志只进入旧版桶，不混入当前分母。缺字段记录单列为不完整，零样本返回未知而非零；净字节缺回读请求成本时保持未知，允许负收益。事件补充配置版本、规则版本、形状、候选/实际过滤器、尝试列表、逐候选拒绝明细、耗时和回读结果分布；运行时展示审计写入成功与失败数。面板移除自行推导净收益，并分别显示旧版本、缺字段、未采样和回读结果。
- 会话评估通过显式 RPC 启动，仅驻留内存并绑定首个会话，默认 30 分钟、最长 60 分钟，最多 50 次或 8 MiB。它对同一份已捕获输入分别运行基线与候选规划，不调用工具、不调用模型、不写旁存或正文；未支持、受保护、超预算、过期与错误单列。真实 `AgentLoop` 回归确认一条工具调用只执行一次，停止后不再采样。
- 验证：`node --test --test-timeout=60000 test/compactor-core.test.mjs test/compactor-client.test.mjs test/client-i18n.test.mjs test/compactor-host.test.mjs test/compactor-recovery.test.mjs test/compactor-routing.test.mjs test/compactor-navigation.test.mjs` 为 103 通过、0 跳过；`cargo test --manifest-path crates/compactor-core/Cargo.toml` 为 75 通过；`npm run wasm:check`、`contract:check`、`client:check` 与 `git diff --check` 通过。全量、宿主矩阵、Linux/macOS 实机、真实浏览器和付费模型验证仍未执行。

### 第五阶段修复记录（部分完成）

- 真实宿主渲染：新增独立于插件的 foreground 渲染器与统一导航解码器，经真实 `AgentLoop`、DSH 工具、WASM 和最终会话消息验证 `rg`、`grep`、`Select-String`、`git ls-files`、列号、上下文标记、顺序与失败退出状态。本机 Windows PowerShell 分支通过，另用 Git Bash + GNU grep 强制走 Bash 分支也通过；两者都只执行一次真实命令。
- CI 与跨平台：`compactor-cli` 矩阵增加 macOS，macOS 安装并核对 ripgrep，Linux/macOS 核对 `bash`、`grep`、`git`、`rg`，Windows 核对 `pwsh`、`git`、`rg`；真实 CLI 用例在 `COMPACTOR_CLI_CI=1` 下缺任一必测命令即失败。macOS/BSD grep 与 Linux CI 腿尚未在本机执行。
- 包与升级：真实 `npm pack` 检查确认会话评估模块、宿主 Typert 和客户端描述符进入 tarball，WASM 与清单仍在包内，开发分片和 Rust 源码不在包内；包契约抓出并修复了 S2 内部方法 `_applyLiveConfig` 未登记的问题。既有升级判定、本地链接保护、失败文案和回滚提示用例通过；未执行真实跨版本安装/回退矩阵。
- 剩余发布证据：三语真实浏览器交互、Linux/macOS 实机结果、同提交三腿宿主矩阵、全量测试、独立项目同配置 v2.3.0 最终展示对照、至少 15% 增量与每族正收益、真实模型对照均未完成。发布条件仍不满足。

每项先在现有测试入口复现，再改实现并保留反例。Rust 变更重建 WASM，客户端改分片，RPC 契约变化先生成契约，具体命令见 [工具速查](../../tools.md)。只改进度时更新本表及 [交接](../../memory.md)。出现新的架构取舍才维护 ADR。

**验收口径**　历史安装包实验的 8.10% 是对超 64,000 B 输入按零收益计算的敏感性分析。既有记录没有逐项给出 v2.3.0 同配置最终展示，无法据此计算正式增量。先冻结独立项目、版本、许可、校验值、任务、答案和通过线。用同一输入计算 `(Σ基线最终展示 B − Σ候选最终展示 B) / Σ基线最终展示 B`，放行、失败、零收益均保留，按平台、项目和规则族拆分。沿用合计至少 15%、每族为正、至少两个项目为正、任务无新增错误的条件，另报 64 KiB 内新增 p95、冷启动、峰值内存与包增量。用来调参的样本转为回归集。全量、矩阵、批量评测或付费对照前按仓库要求先说明时间和费用并取得同意。

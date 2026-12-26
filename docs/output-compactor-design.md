# Output Compactor 设计：单包超级插件内的独立命令输出压缩能力

> 状态：**设计方案（待评审）**。确认采纳并开始实现前，重大取舍将按仓库协作约定另行记录到 `docs/adr/`。

## 1. 定位与结论

`dsh-toolbox-ui` 的目标形态是**单一 npm 包、一次安装、多能力并存的超级插件**。命令输出压缩（`Output Compactor`）与 MCP 管理、ToolSearch、Skills 属于**同包内相互解耦的平级能力**：

- **ToolSearch** 管“工具定义（schema）是否常驻模型上下文”；
- **Output Compactor** 管“命令执行结果进入下一轮模型请求前的体积”；
- 两者正交、可线性叠加，不共享业务状态或运行时。

**架构结论：**

1. **不拆独立 npm 包，不耦合进 `McpManagerGateway`。** 把 `lib/index.js` 顶层抽薄为组合根，让 MCP、Skills、Output Compactor 作为平级 Cordis 子插件挂载，各自隔离依赖与故障。
2. **只走 `tools/post-execute`，不做执行前命令重写。** DSH 0.2.2 与 0.3 均明确排除前置参数改写；后置路径不改变权限、审批、沙箱、shell 语义与副作用。
3. **自研纯 Rust → WASM 压缩核心，不依赖外部 RTK 二进制。** 预编译 `.wasm` 随本包发布，用户零 Rust / 外部 CLI 依赖，无网络、无遥测、无子进程启动开销。
4. **默认关闭、先跑影子记录（shadow）、按过滤器白名单逐项放行。** 任何有损压缩必须配原文旁存与按范围（selector）召回，解析不确定时原样保留。

---

## 2. 前期可行性实测依据（已验证基线）

前期在真实 Cordis 4.2.1 + DSH `0.3.0-rc.4`（及 `0.2.2-rc.4` 源码契约核对）+ Windows PowerShell `7.7.0` + 固定版本 `rtk 1.4.0`（commit `53db0fe8`）与真实 Magpie 模型路由上完成了端到端验证，关键事实直接决定本设计：

### 2.1 宿主执行链路与不可逾越边界

- **执行前改写不可透明实现**：`dsh-tools` 的 `PreToolDecision` 明确注释排除输入改写，`tools/execute` 收到的是 `deepFreeze` 后的参数；即便外层套包装工具（如 `pwsh_rtk_pre`），也会让权限/审批看到改写后的命令，同时把实际执行命令从 Session `tool/call` 中隐藏，破坏审计与回放语义。
- **执行后改写是一等能力**：`tools/post-execute` 位于工具 `execute()` 与 `tool/result` 落盘之间，支持通过 `PostToolDecision` 返回 `{ kind: 'accept', content }` 替换模型可见内容，且发生在 0.2.2-rc.4 与 0.3.0-rc.4 的同一管线位置。
- **结构化结果在落盘后即丢弃**：`ToolExecutionSuccess.value`（含 `stdout`/`stderr` 的 `text`/`truncated`/`spillPath`、`exitCode`、`signal`、`timedOut`、`sandbox`）在 `post-execute` 时可读，但**不会写入 Session 日志**；Session `tool/result` 只持久化最终 `message`。因此替换 `content` 后，原文必须由插件自行旁存，否则不可恢复。
- **DSH 自身已有流截断上限**：`dsh-pwsh-local` / `dsh-bash-local` 默认每流内存上限约 64 KB，超出后 DSH 会先截断并给出 `spillPath`。已截断输出不应再做二次有损压缩。
- **非 UTF-8 / 二进制边界**：DSH 收集器进入 JS 前已把无效字节解码为 `U+FFFD`，压缩器对二进制输出只能 bypass。

### 2.2 ToolSearch × 输出压缩的四格实测（24 个大型 MCP 工具夹具）

采用 DSH 自身 `@deepseek-ai/dsh-token-meter` 对捕获的真实 `GenerateOptions` 请求计量（第二轮请求总 token，含工具定义 + 系统段 + 历史 + 工具结果）：

| 负载 | 原始 | 仅 ToolSearch | 仅输出压缩（含 `recall` schema +93） | 两者合用 | 压缩净变化 | 合计节省 |
|---|---:|---:|---:|---:|---:|---:|
| `git log --stat -n 20` | 14,974 | 2,756 | 13,922 | 1,704 | +1,052 | 13,270 |
| `pytest`（12 失败） | 15,019 | 2,801 | 14,300 | 2,082 | +719 | 12,937 |
| 压缩 JSON（120 行） | 18,163 | 5,945 | 13,928 | 1,710 | +4,235 | 16,453 |
| ANSI 日志（80 错误） | 15,146 | 2,928 | 13,990 | 1,772 | +1,156 | 13,374 |
| `rg` 空输出 / PowerShell 引号管道 | 13,775 / 13,845 | 1,557 / 1,627 | 13,868 / 13,938 | 1,650 / 1,720 | -93 | 12,125 |

7 组全部满足 `合计节省 = ToolSearch 节省 (12,218) + 压缩净变化`，证实两者完全正交。同时也暴露了固定工具 schema 成本（+93 token/轮）：无收益负载会净亏。

### 2.3 上游 RTK 过滤器暴露的真实失败模式与召回成本

- **静默丢事实**：`rtk json` 把 17,589 B 压成 278 B 只留第 1 行；`rtk pipe -f git-log` 把 20 条提交压成 1 条；`rtk pipe -f log` 把 80 个唯一错误码压成 7 个且残留 ANSI；`rtk pipe -f pytest` 把 12 个失败截成 10 个，并错误打印 `+14 more failures`。它们全都保持原退出码返回，极易导致模型静默答错。
- **全文召回会反转净收益**：真实 `dsh headless` + Magpie 模型配对实测 `pytest` 12 失败：
  - **摘要任务**（问失败总数 + `test_failure_00` 断言）：未触发召回，provider 总 tokens **15,164 → 14,387（-777，-5.1%）**，答对。
  - **全量枚举任务**（列出全部 12 个失败名）：模型因缺失 2 个名字主动调用全文 `rtk_recall` 后答对，但调用次数 2 → 3，provider 总 tokens **15,589 → 23,488（+7,899，+50.7%）**。
- **因此**：压缩器必须做到“关键事实不丢（如全部失败节点名与精确计数）+ 召回按局部 selector 返回（而非整段全文回灌）”。

### 2.4 Rust → WASM 最小验证（实测）

在本机 Rust `1.99.1`（`wasm32-unknown-unknown`）上验证了纯 `cdylib`、无 WASI、无 `wasm-bindgen`、线性内存 JSON ABI 方案：

- Release 产物（`opt-level = "z"`, `lto = true`, `panic = "abort"`, `strip = true`）：**58,948 bytes**；
- Node ESM `new WebAssembly.Module` + `Instance` 同步初始化：**~0.34 ms**；
- 1,000 次最小 JSON 编解码往返：**~4.3 ms**（对比单次 `rtk.exe` 子进程 53–83 ms，消除进程启动开销与跨平台二进制分发难题）。

---

## 3. 超级插件整体架构演进（怎么在现有仓库落得优雅）

现有仓库的 4 个结构瓶颈已经定位：
1. `lib/index.js`（125 KB）里 `McpManagerGateway` 既做组合根又做业务服务，且亲自 `ctx.plugin(SkillsManagerGateway, {})`；
2. `toolboxMcp` 命名空间已塞入 45 个方法，根 `Config` 直接绑定 `ToolSearchConfigSchema`；
3. `lib/` 58 个文件平铺，缺少能力目录边界；
4. `lib/client/90-contribution.js` 与 `70-shell.js` 用 `call` / `callSkills` 显式透传，多加能力就要一路改 props。

**演进原则：不做推倒重写，新能力严格走新范式，只把根抽薄一小步。**

### 3.1 薄组合根 + 平级能力子插件

`cordis.patch.yml` 保持单条不变（`id: mcp-manager-ui`、`name: dsh-toolbox-ui`，满足 `test/package-contract.test.mjs` 与 `test/package-rename.test.mjs`）：

```text
lib/index.js（薄组合根：默认导出 ToolboxPlugin）
  ├─ static Config = ToolboxConfigSchema          // 汇总各能力顶级键，继续 .strict().default({})
  ├─ 无重型 static inject                          // 不因某一能力缺依赖拖死整包
  └─ apply(ctx, config):
       ├─ ctx.plugin(McpManagerGateway, config)         // inject: ['loader', 'tools']
       ├─ ctx.plugin(SkillsManagerGateway, {})          // inject: ['skills']
       └─ ctx.plugin(OutputCompactorGateway, config)    // inject: ['tools']
```

- **向后兼容**：`lib/index.js` 仍具名导出 `McpManagerGateway`、`SkillsManagerGateway`、`checkForUpdate`、`summarizeWorkspaceRow`，现有直接按类名挂载的集成测试无需大改；默认导出切为薄组合根后，新增能力天然平级。
- **故障隔离**：任何能力的 `inject` 未满足、WASM 加载异常或配置损坏，都只停在自己的 Cordis fiber 内，绝不影响 MCP / ToolSearch / Skills。

### 3.2 目录与依赖方向

老文件暂不整体搬家，避免无收益的大范围 diff；新能力从第一行起落在独立目录：

```text
crates/
  └─ compactor-core/           # 纯 Rust 核心（无 DSH/Cordis/FS/网络/环境依赖）
       ├─ Cargo.toml
       ├─ Cargo.lock
       └─ src/
            ├─ lib.rs          # 线性内存 ABI（alloc / transform / dealloc）
            ├─ protocol.rs     # Request / Response / Fact / Loss / Diagnostic
            └─ filters/
                 ├─ mod.rs     # 版本化过滤器注册表
                 └─ pytest_v1.rs
lib/
  ├─ index.js                  # 薄组合根（仅装配平级子插件）
  ├─ toolbox-config.js         # 聚合根 Config schema（组合 toolSearch/toolLoading/customGroups/compactor）
  ├─ compactor/                # Output Compactor 独立能力模块（禁止 import mcp-* / tool-search-* / skills-*）
  │    ├─ index.js             # OutputCompactorGateway（Cordis 子插件 + TypertRemoteService）
  │    ├─ config.js            # CompactorConfigSchema + 读写 patch 键（复用 patch-store 写锁）
  │    ├─ wasm-host.js         # 同步加载 core.wasm、内存边界、trap 恢复与熔断
  │    ├─ matcher.js           # 严格命令模板匹配（仅简单命令，控制符直接 bypass）
  │    ├─ post-execute.js      # tools/post-execute 接入、结构化值校验与 DSH 渲染还原
  │    ├─ sidecar.js           # 原文旁存（session/call 隔离、TTL、容量配额、原子写）
  │    ├─ recall-tool.js       # 按需注册 output_recall 工具与 selector 解析
  │    ├─ audit.js             # 轻量审计日志（不存正文，仅计量与诊断）
  │    └─ core.wasm            # 预编译产物（随 npm 包发布，CI 用 wasm:check 校验）
  └─ client/
       └─ 85-compactor-face.js # 独立 UI 面分片（仅经 RPC 与 outputCompactor 通信）
scripts/
  └─ build-wasm.mjs            # --write 构建并写入 core.wasm；--check 校验版本与 SHA-256
```

**强制单向依赖规则（用测试守住）：**

```text
共享基座（host-* / patch-store / rpc-contract / remote-wiring）
      ▲
各平级能力（MCP / ToolSearch / Skills / Compactor）   ← 能力之间禁止互相 import
      ▲
薄组合根（lib/index.js） & 客户端外壳（lib/client/70-shell.js）
```

未来若 `contextReport` 需要展示压缩累计节省量，只通过 `ctx.get('outputCompactor')?.stats()` 读取只读快照，不在 `context-report.js` 里 import `lib/compactor/`。

### 3.3 配置、RPC 契约与客户端外壳的最小通用化

1. **配置分块、写盘归一**：
   - 在 `lib/toolbox-config.js` 中把根 schema 声明为 `{ toolSearch?, toolLoading?, customGroups?, compactor? }.strict().default({})`。
   - `compactor` 子块形态：
     ```yaml
     compactor:
       mode: off | shadow | active        # 默认 off
       filters:                           # 显式白名单，默认 []
         - pytest-v1
       recall:
         enabled: true                    # active 且启用旁存时才注册 output_recall
         ttlHours: 72
         maxTotalBytes: 33554432          # 32 MiB
         maxEntryBytes: 262144            # 256 KiB
     ```
   - 写回 `cordis.patch.yml` 复用现有 `lib/patch-store.js` 的 `withPatchWrite` 锁与原子写，且只触碰 `config.compactor`，绝不改写兄弟键。
2. **RPC 契约扩展（`lib/rpc-contract.js` + `scripts/rpc-contract.mjs`）**：
   - 把 `scripts/rpc-contract.mjs` 里写死的二元判断 `service === MCP_SERVICE ? 'mv' : 'mvs'` 改为单工厂 `inv(service, method, params, resultSym)`，天然支持任意数量命名空间。
   - 在 `lib/rpc-contract.js` 的 `NAMESPACES` 中追加 `{ service: 'outputCompactor', methods: COMPACTOR_METHODS }`，继续自动生成 `lib/typert.js` 和 `lib/client.js` descriptor 段，继续受 `contract:check` 与第四面原型测试守卫。
   - 首批只暴露最小必要方法：`status`、`settings`、`updateSettings`（`mutating: true`）、`stats`、`clearSidecar`（`mutating: true`）。
3. **客户端外壳去 prop 透传**：
   - 把 `lib/client/90-contribution.js` → `70-shell.js` 逐层透传的 `call`、`callSkills` 收敛为一个 `remotes` 对象（`{ mcp, skills, compactor }`），保留组件内部最小改动。
   - 新面板分片 `85-compactor-face.js` 按 `scripts/build-client.mjs` 的 `PARTS` 与 `PART_FORWARD_REFS` 机制接入 `ABILITY_TABS`，继续满足 `client:check` 和 `test/client-parts-deps.test.mjs`。

---

## 4. Output Compactor 核心设计细节

### 4.1 TS 薄适配层职责（`lib/compactor/`）

只做宿主接线、策略与安全护栏，不写复杂文本解析：

1. **工具与结果准入**：
   - 仅处理 `exec.name === 'pwsh'`（及后续明确纳入的 `'bash'`），且只认符合 DSH 前台结构化结果形状的对象：`!result.isError && value?.kind === 'foreground'`；
   - 满足以下任一条件立即 bypass：`value.timedOut`、`value.aborted`、`value.signal !== null`、`value.stopped !== undefined`、`value.sandbox?.denied`、`value.sandbox?.runnerFailed`、`value.stdout.truncated`、`value.stderr.truncated`、`content` 非单文本块、空输出、或 `renderRoundtrip(value) !== originalContent`（避免误伤其他上游 `post-execute` 监听器已经改写过的结果）。
2. **严格命令模板匹配（`matcher.js`）**：
   - 先做词法级安全扫描：凡含未引号包裹的 `|`、`;`、`&&`、`||`、`>`、`<`、`$()`、反引号、换行或未闭合引号，直接返回 `bypass:shell-control-operator`；
   - 只按注册表精确匹配程序与允许参数形态（如 `pytest ...` / `python -m pytest ...`），**绝不根据输出正文猜命令**（避免把 `cat test.log` 误当 `pytest`）；
   - 匹配成功后仅把 `filterId`（如 `pytest-v1`）和原始流传给 WASM 核心。
3. **双门保护**：
   - **影子模式（`shadow`）**：跑完匹配 + WASM 核心 + 审计记录，但始终原样返回 `decision`，零模型风险；
   - **激活模式（`active`）**：
     1. 核心必须返回 `decision === 'replace'` 且回显同一 `protocol` / `filter`；
     2. 适配层用原 `value` 的退出码/状态标记重新拼装最终文本（核心不得篡改 `[exit code: N]` 或 `isError`）；
     3. 加上召回提示行后的总 UTF-8 字节必须**严格小于**原始字节，否则放弃替换（`bypass:not-smaller-with-hint`）；
     4. **先写旁存成功再替换**：旁存写入失败直接放弃替换，绝不产出不可恢复的有损结果。
4. **WASM 容错与资源边界（`wasm-host.js`）**：
   - 单次输入硬上限（例如 256 KB，高于 DSH 默认 64 KB 内存窗但防恶意放大）；
   - 捕获所有 `WebAssembly.RuntimeError` / trap：记录诊断、丢弃并懒重建坏掉的 WASM 实例、当次调用原样放行原文；连续 trap 超过阈值则自动熔断到 `degraded` 并在状态面板显式报错。

### 4.2 纯 Rust/WASM 核心协议（`crates/compactor-core/`）

- **线性内存 ABI**：仅导出 `memory`、`alloc(len) -> ptr`、`transform(ptr, len) -> u64(out_ptr << 32 | out_len)`、`dealloc(ptr, len)`，不引入 WASI、不依赖 `wasm-bindgen`。
- **协议固定带版本号**：
  ```json
  // Request (protocol = 1)
  {
    "protocol": 1,
    "filter": "pytest-v1",
    "tool": "pwsh",
    "stdout": "...",
    "stderr": "...",
    "exitCode": 1
  }
  // Response (protocol = 1)
  {
    "protocol": 1,
    "filter": "pytest-v1",
    "decision": "replace",
    "streams": { "stdout": "...", "stderr": "..." },
    "facts": { "failed": 12, "passed": 0, "nodeCount": 12 },
    "losses": [
      { "kind": "traceback-context", "count": 12, "selectorHint": "test:<nodeid>" }
    ],
    "diagnostics": []
  }
  ```
- **核心硬不变量**：
  - 纯函数、确定性、无 I/O、无全局可变状态；
  - 所有解析器线性时间（禁止可能灾难性回溯的正则）；
  - 宁可 `keep` 绝不猜测：任何汇总计数与明细条数对不上、格式无法识别、或压缩后未变小，统一返回 `{ decision: "keep", diagnostics: [...] }`。

### 4.3 首个过滤器规格：`pytest-v1`

直接针对前期实测中 RTK 的缺陷设定硬约束：

- **必须 100% 保留**：
  - 汇总计数（`failed / passed / skipped / errors / xfailed`）；
  - **全部**失败/出错测试的节点 ID（不截断成前 10 个，彻底消除 `+14 more failures` 类计数错误）；
  - 每条失败的文件路径与行号（`file:line`）及首要 `E ` 断言/异常行；
  - 收集阶段错误（`ERROR collecting ...`）直接 `keep` 原文或保留完整错误段。
- **允许折叠**：
  - 每个失败块内冗长的源码上下文行、重复的框架栈帧、已通过测试的进度点；
  - 仅在折叠真实发生且总字节变小时返回 `replace`，并在末尾给出精准召回提示：
    `[compacted pytest-v1: 5020B -> 1480B; recall details via output_recall(id=..., selector="test:<name>" | "lines:<start>:<count>" | "grep:<text>")]`
- **交叉校验门**：汇总行声明的 `failed` 数必须等于解析出的失败节点数；不等即返回 `keep` + `diagnostic: count-mismatch`。

### 4.4 审计记录、原文旁存与按范围召回

数据存放遵循 `@deepseek-ai/dsh-home-paths` 分类约定（`dshPath('state', 'dsh-toolbox-ui', ...)` 与 `dshPath('cache', 'dsh-toolbox-ui', ...)`），绝不写进插件安装目录或工作区仓库：

- **审计记录（`state/dsh-toolbox-ui/compactor-audit.jsonl`）**：
  - 只记元数据，**绝不落盘命令行原文或输出正文**：`ts`、`sessionHash`、`callIdHash`、`tool`、`templateId`、`filter`、`mode`、`decision`、`reason`、`rawBytes`、`afterBytes`、`elapsedMs`、`recalled`。
  - 按大小轮转，提供 `stats` 聚合给面板展示（按过滤器统计命中率、节省字节、召回率、bypass 原因分布）。
- **原文旁存（`cache/dsh-toolbox-ui/compactor-sidecar/<id>.json`）**：
  - 仅在 `active` 且确实替换时写入；`id = sha256(sessionId + '\0' + callId).slice(0, 16)`；
  - 仅同 `sessionId` 可读，杜绝跨会话串读；
  - 原子写（复用 `@deepseek-ai/dsh-atomic-write`），权限 `0o600`；
  - 受 `ttlHours`、`maxEntryBytes`、`maxTotalBytes` 三重限制，启动与写入时按 LRU/过期清理，并提供一键清空 RPC。
- **按需召回工具（`output_recall`）**：
  - **只在 `mode === 'active'` 且有至少一个过滤器启用时才注册**——关闭或 `shadow` 模式下零工具 schema 成本（消除每轮 +93 token 空转税）；
  - **一等 selector 参数**，避免把全文直接灌回上下文：
    - `selector: "test:<nodeid>"` — 只返回该失败测试的完整原始块；
    - `selector: "lines:<start>:<count>"` — 返回原始输出指定行区间（带单次上限，如 200 行）；
    - `selector: "grep:<pattern>"` — 返回匹配行及前后少量上下文；
    - `selector: "tail:<n>"` — 返回尾部 N 行；
    - `selector: "full"` — 仅当原文小于安全阈值时允许，否则提示改用局部 selector。
  - 旁存缺失/过期/跨机时明确返回“原文已不可用，仅在安全可重跑时再执行原命令”，绝不静默伪造或自动重跑。

---

## 5. 宿主兼容与边界行为矩阵

| 场景 | 行为 |
|---|---|
| DSH `0.3.0-rc.3` / `0.3.0-rc.5` / `0.4.0-alpha.1` | 按结构化 `value` 形状动态判定，不写版本号分支；`tools/post-execute` 与输出形状在三条宿主腿上一致，宿主矩阵共用一套适配 |
| 非零退出码 | 保留原 `exitCode` 与 `[exit code: N]`，不转成 `isError: true` |
| 超时 / 取消 / 信号 / 沙箱拒绝 / 流截断 | 全部直接 bypass，保留原 spill 路径与提示 |
| 后台 job / 远程执行主机 / 未知 shell 工具 | 首版全部 bypass |
| PowerShell 管道、变量、引号、Unicode 路径 | 模板匹配器含控制符则 bypass；已引号路径仅在白名单模板精确解析后放行 |
| 其他插件已注册 `tools/post-execute` | 先 `await next()`，再做 `renderRoundtrip` 核对；若前序监听器已改动 `content` 或 `block`，直接透传不覆盖 |
| Session 回放 / 恢复 / Fork | 回放稳定显示最终 `tool/result`；同机同 Session 恢复可召回；Fork 默认不继承父会话旁存 |
| 插件热重载 / 卸载 | Cordis `effect` 自动释放监听器、注销 `output_recall`、释放 WASM 实例 |
| 关闭功能 | 不再注册 `output_recall`，不挂压缩逻辑，零运行期开销 |

---

## 6. 分阶段实施计划与退出门

1. **阶段 1：薄组合根 + 配置/RPC 基座（零用户可见行为变化）**
   - 抽薄 `lib/index.js` 为组合根，挂载现有 `McpManagerGateway` 与 `SkillsManagerGateway`；
   - 泛化 `scripts/rpc-contract.mjs` 为多命名空间单工厂，补 `lib/toolbox-config.js`；
   - **验收门**：现有全量 `npm test`、`contract:check`、`client:check` 及宿主矩阵三腿全绿。
2. **阶段 2：纯 Rust 核心 `crates/compactor-core` + `pytest-v1` + WASM 构建闸门**
   - 实现协议 v1、`pytest-v1`、黄金样本测试、随机字节/ANSI/截断 fuzz；
   - 落地 `scripts/build-wasm.mjs --write / --check` 与 `lib/compactor/core.wasm`；
   - **验收门**：`cargo test` 全绿，WASM 体积与 64 KB 样本延迟达标（目标 < 2 ms/次），CI 核验产物一致。
3. **阶段 3：`OutputCompactorGateway` 影子模式（`shadow`）**
   - 接入 `tools/post-execute`、命令模板匹配、审计记录与只读状态 RPC，**不修改模型可见内容、不注册 `output_recall`**；
   - 在真实 Cordis 0.2.2/0.3 上跑完整负向与正向语料（含权限拒绝、截断、二进制、PowerShell 引号/管道、副作用计数）；
   - **验收门**：零误匹配、零异常透出、零权限/副作用回归。
4. **阶段 4：激活模式（`active`）+ 旁存 + selector 召回 + 真实模型留出验证**
   - 启用 `pytest-v1` 替换、原子旁存与按需注册的 `output_recall(selector)`；
   - 用真实模型同时跑摘要任务、全量失败枚举任务、单测细节排查任务，比较 provider usage 与任务正确率；
   - **验收门**：摘要与枚举任务零召回即答对、单测排查局部召回后总 provider tokens 仍低于基线。
5. **阶段 5：独立 UI 面（`85-compactor-face.js`）与后续过滤器扩张**
   - 面板提供开关（关闭 / 仅记录 / 启用）、白名单过滤器列表、节省与召回统计、旁存清空；
   - 后续按同一门控逐个评估 `vitest-v1` / `cargo-test-v1` / `git-log-v1`；通用 JSON 采样与泛化日志明确延后。

---

## 7. 明确不做

- 不做执行前命令改写、`rtk init`、shell hook、PATH 修改或外部二进制下载；
- 不做透明包装工具顶替 `pwsh`/`bash`；
- 不对任意命令、未知格式、截断输出或二进制数据做猜测式压缩；
- 不把命令行原文或输出正文写进审计日志；
- 不在未通过留出验证前默认开启任何过滤器。

## 8. 已收敛的产品默认值与命名建议

按现有面板设计（`lib/client/40-shared-ui.js:728`）与主流 CLI/Agent 压缩器的实践，以下口径已确认：

1. **默认模式：`off`**。安装或升级后零行为变化；面板提供三档切换：`关闭` / `仅记录（Shadow）` / `启用`。
2. **原文旁存**：采用 DSH 标准缓存目录 `~/.dsh/cache/dsh-toolbox-ui/compactor/`，`0o600` 权限、按 `sessionId` 隔离，默认 TTL `72h`、总容量上限 `32 MiB`、单条上限 `256 KiB`，超限按 LRU 淘汰，面板提供一键清空。
3. **首批范围**：本地前台 `pwsh` + `bash`，首版先验证并交付 `pytest-v1` 完整闭环，稳定后再按相同留出门控逐项扩展 `vitest` / `cargo test` / `git log` / `tsc`。
4. **UI 位置与命名**：作为 `ABILITY_TABS` 独立能力 Tab，放在 `工具` 之后、`上下文` 之前（遵循现有“前面动手配置、最后一格「上下文」看读数”的布局秩序）：
   - 布局：`MCP | 技能 | 工具 | 精简 | 上下文`；
   - 中文 Tab：**`精简`**（页内标题：**`输出精简`**），英文 Tab：**`Slim`**（页内标题：**`Output Slim`**）；
   - 不直接命名为 `RTK`（避免与上游 `rtk-ai/rtk` 品牌及外部 `rtk.exe` 混淆），页内说明可标注为“RTK 风格命令输出精简，内置 Rust/WASM，无需安装外部 CLI”。

---

## 9. 阶段演进记录与“结果驱动”扩展调研（2026-12-23）

### 9.1 已落地基线（12 个零丢事实 Shell 语义过滤器）

- **跨层单一真源**：`crates/compactor-core` 导出 `manifest()`，经 `scripts/build-wasm.mjs` 写入并校验 `lib/compactor/core.wasm.json`，与 `lib/compactor/registry.js` 及客户端 `COMPACTOR_FILTER_META` 通过测试锁死逐字段一致。
- **过滤器集合（3 组 12 项）**：
  - 测试运行器（5）：`pytest-v1`、`node-test-v1`、`vitest-v1`、`cargo-test-v1`、`go-test-v1`；
  - Git（3）：`git-diff-v1`（≤2 KB 小 diff 保留、lockfile 单行折叠、大 hunk 保留全部路径/hunk 头/精确增删数）、`git-log-v1`、`git-status-v1`；
  - 类型与静态检查（4）：`tsc-v1`、`eslint-v1`、`ruff-v1`、`cargo-check-v1`。
- **实测体积与性能**：`lib/compactor/core.wasm` **209,301 bytes**（纯 Rust、零 `regex`），60.9 KB 样本延迟 **p50 1.78 ms / p95 2.90 ms**；`@deepseek-ai/dsh-token-meter` 真实 CLI 样本（含召回提示行）全部正净收益（核心高频项节省 **46%–88%**）。
- **全量校验**：`cargo test`（69/69）、`npm test`（1,548/1,548）、`wasm:check` / `client:check` / `contract:check` 全绿；同一个 `npm pack` tgz 在 `host-matrix` 的 `0.3.0-rc.3`、`0.3.0-rc.5`、`0.4.0-alpha.1` 三条隔离腿上各跑出 1,548/1,548、0 skip。

### 9.2 本机真实会话分布与源码对照核查

- **全工具字节分布（300 会话抽样）**：`read` 51.4%（165.9 MB）、`pwsh` 19.0%（61.4 MB）、`grep` 6.0%（19.2 MB）、`mcp__*` ~9%+（27+ MB）、`job_output` 2.8%（9.0 MB）、`web_fetch` 0.9%（2.8 MB）。
- **Shell 内部形态分布（350 会话，25,822 次调用 / 65.4 MB）**：
  - 单条简单命令占 17.8% 字节（其中 12 过滤器目标族占 11.0%）；
  - 其余 82%+ 为链式/管道/多行脚本，其中 **~55% 来自模型手工拼 `| Select-Object -First/Last` / `head` / `tail`**，另有一批属于“无害前置（`cd`/`Set-Location`/`$env:`）+ 单目标命令”。
- **对照 `D:\sudy\github\rtk`（v0.49.0）**：
  - 不能直接集成其二进制（DSH 禁止 `pre-execute` 参数改写、`engine/` 为 BUSL-1.1 许可、跨平台分发与 53–83 ms 子进程开销）；
  - 其最新 `posthook.rs` + `TERM_CHAIN` 验证了双层思路：**命令语义层 + 命令无关的通用终端净化层（ANSI / `\r` 进度条 / 相邻重复行 `[×N]` / base64 折叠）**。
- **对照 `D:\sudy\github\deepseek-harness`（DSH 0.3）**：
  - `packages/core/tools/src/pipeline.ts` 确认**全部工具**（`pwsh`/`bash`/`grep`/`job_output`/`web_fetch`/`mcp__*`/`read`）在进入模型上下文前均经过 `tools/post-execute`；
  - 宿主内置 `compaction-tool-result-pruner` 只在历史上下文超预算时对旧工具结果做头尾硬截断，与插件在**当轮即时**做结构化/无损精简完全正交。

### 9.3 已落地双层升级（Layer 1 语义层 + Layer 2 通用终端兜底）

1. **Shell Layer 1 增强**：`lib/compactor/matcher.js` 支持零输出无害前置拆包（`cd`/`Set-Location`/`Push-Location`、`$env:K=...`/`export K=...`、编码首选项、Unix 行首 `KEY=VAL` 与尾部 `2>&1` + 唯一目标命令）；`lib/compactor/sidecar.js` 的 `prune()` 升级为节流（每 25 次写入或 60s）+ 单飞后台异步清理。
2. **Shell Layer 2 兜底（`terminal-clean-v1`）**：第 13 个过滤器，覆盖所有未命中 Layer 1 的链式/管道/多行脚本与未枚举 CLI，并严格绕开文件读取命令（`Get-Content`/`cat`/`head`/`tail`/`sed`/`awk`/`type` 等）、可能读取源码的解释器包装与 `read` 工具；仅执行客观净化（剥 ANSI、折叠 `\r` 进度覆盖、连续重复行 `[×N]`、超长 base64 折叠、合并多余空行与行尾空白）。当本次清洗 100% 无损（仅 ANSI/空白清理）时跳过旁存与召回提示行，实现零额外开销净省。后台 `job_output` 自 [ADR 0026](adr/0026-output-compactor-evidence-and-rollout.md) 起改为完全保护、不改写：宿主在增量消费与 `finalizeContent` 阶段仍会追加或转换状态尾注，插件改写会破坏最终状态。

### 9.4 Phase 2 路线图：TOON 无损表格化（面向 MCP / API 均匀对象数组 JSON）

- **问题定位**：本机 200 会话实测表明，对 MCP 工具返回的大 JSON 仅做 `JSON.stringify` 去缩进只能省 ~3%；真正高压缩率（35%–55%）且 **100% 信息无损** 的方向是借鉴 RTK `engine` 的 **TOON（Token-Oriented Object Notation）无损表格化**——针对包含大量同构对象数组的 JSON（例如数据库查询行、Issue/PR 列表、服务器/节点清单），将重复出现数百遍的对象键名提取为一行表头（`[N]{col1,col2,...}:`），逐行输出紧凑值。
- **准入与安全约束（待 Phase 2 实现与留出模型验证）**：
  - 仅适用于 `mcp__*`（及后续显式允许的 JSON API 工具），**绝不作用于 `read` 源码文件或配置文件**；
  - 严格类型守门：仅当数组元素同构、标量/扁平字段占比高、无精度丢失（大整数/特殊字符转义可精确还原）且换算后 `TokenMeter` 净节省超过阈值时才触发，否则原样 `keep`；
  - 作为独立可开关白名单项（如 `json-toon-v1`）上线前，必须经真实模型留出测试验证下游提取字段准确率与零额外召回反亏。

# 交接

## 当前基线

- 分支 `main`，基线 `5ccb926`（v2.3.0）；v2.4.0 候选改动在当前**未提交工作树**中，尚未提交、推送或发版。
- 方案与验收门槛见 [ADR 0026](docs/adr/0026-output-compactor-evidence-and-rollout.md)；本文件只记录工作树实际状态。
- 运行时支持窗口沿用 [ADR 0023](docs/adr/0023-support-dsh-rc3-through-04-alpha.md)；宿主矩阵清单仍以 `scripts/host-presets.mjs` 和 `.github/workflows/ci.yml` 为唯一来源。

## 工作树已实现（未提交）

- 过滤器 28 → 30：新增可逆规则 `search-paths-v1`、`file-list-v1`（分类 `navigation`），覆盖 `rg`/`git grep`/`grep`/`Select-String` 与 `git ls-files`/`git ls-tree -r --name-only`/`rg --files`；显式 Git 补丁/统计/日志保持原样；`json-toon-v1`、`kubectl-v1` 标记恒无损。
- 统一 `lib/compactor/plan-compaction.js`：Shadow 与 Active 共用候选选择、渲染和缓存容量预检；召回关闭或不可用时禁止有损替换；命中 `input-exceeds` 后不再尝试同尺寸候选。
- 原文缓存单份存储（`version: 2`，只存 `originalContent` 与流区间），旧格式只读兼容；16 KiB 召回上限与 `page:` 分页；Git 路径精确召回，选择器切片不再删除末行尾随空格。
- 审计 `schemaVersion: 2`：`estimator`、主动/影子分开的字节与每日桶、`bypassBytesByReason`、回读字节与参数开销、`netSavedBytes`、审计读写错误计数。
- 精简面板：一键添加已验证可逆规则（并集合并 + `expectedFilters` 并发保护）、撤销本次添加、主动/影子独立统计与曲线、回读后净收益、规则贡献、保护放行与优化机会、加载/异常/空状态及三语；清空缓存后同步 `recallToolRegistered`。
- 暗色主题：`--tb-ink-2 #AFBDD0`、`--tb-ink-3 #9AAAC2`，面板辅助文字 12px 下限。
- CI 增加 Ubuntu/Windows 的 `compactor-cli` 短流程（真实 Git/rg/grep 临时项目经 DSH 回调与随包 WASM）。

## 验证状态

- JS 定向 81/81：core、host、client、recovery、routing、navigation、client-i18n、theme-contract；Rust `cargo test` 73/73。
- `contract:check`（62 方法）、`client:check`（13 分片 / 13,176 行）、`wasm:check`（347,880 B，30 filters）、`git diff --check` 通过。
- 全量 `npm test`：1,550 项中 1,506 通过、44 失败，失败全部来自本机 Windows 沙箱无法创建 symlink/junction（EPERM）与路径大小写差异，无精简相关失败；`test/docs-parity.test.mjs`、`test/package-contract.test.mjs` 77/77。
- `npm pack --dry-run`：98 files / 1,119,046 B 打包体积 / 3,222,895 B 解包体积，包含 `path-commands.js`、`plan-compaction.js` 与新 WASM；版本号仍为 2.3.0。
- 未验证：GitHub Actions 实际运行、Linux/macOS 实机、三条 DSH 宿主矩阵重跑、真实浏览器视觉验收、真实模型任务对照。

## 证据与限制

- 公开安装包实验（Windows 本地，经 `tools/post-execute` 回调，未启动真实 DSH 进程）：Flask/Cobra/Vite 回归组 95,107 → 67,674 B（28.84%）；FastAPI/Go 标准库/Zod 独立组 169,576 → 125,458 B（26.02%）。把超过 64,000 B 的输入按零收益保守计并保留分母后，整体仅 8.10%，低于 15% 目标，不能宣称全面达标。
- 宿主超过输出预算、带 `truncated` 或 spill 引用的输出一律保护放行；`job_output` 完全保护、不改写。
- 下一步：先用 Shadow 收集独立留出样本；补 Linux/macOS 实机与宿主矩阵；达到门槛前保持候选状态，不发布、不建议全面启用。

## 工作树与历史

- `.tasks/` 中的任务状态和提示词是历史流水，不作为当前交接真源；当前状态以本文件、代码、CI 和发布说明为准。

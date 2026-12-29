# 工具速查

- 全量测试与真实 Web 验证：按 [README](README.md#开发) 在仓库根运行 `npm test` 和 `dsh web`。`npm test` 含真实宿主集成与 stdio MCP 子进程。
- RPC 契约：编辑单一来源 `lib/rpc-contract.js`，运行 `npm run contract:write` 后执行 `npm run contract:check`。`lib/typert.js` 和 `lib/client.js` 的契约段是生成物，不得手改；`lib/index.js` 的宿主方法装配由同一检查校验。
- 客户端产物：编辑 `lib/client/*.js` 分片，运行 `npm run client:write` 后执行 `npm run client:check`。`lib/client.js` 是拼装产物，不得直接手改。
- 输出精简核心在 `crates/compactor-core/`。改 Rust 后使用带 `wasm32-unknown-unknown` 目标的 Rust 工具链运行 `npm run wasm:write`，再执行 `npm run wasm:check`。不要手改 `lib/compactor/core.wasm` 或 `core.wasm.json`。检查会比对清单与随包二进制、执行 ABI 自检，不会重编源码。
- 宿主矩阵：在仓库根运行 `node scripts/host-matrix.mjs --host <版本>`，每腿使用独立安装树。可用版本与依赖面以 `scripts/host-presets.mjs` 为唯一清单，并同步 `.github/workflows/ci.yml`。候选验证需对每版传入同一个 `--artifact <tgz>`，确认实际加载路径；宿主版本与支持边界见 [ADR 0027](docs/adr/0027-pin-five-dsh-prereleases.md)。

## 项目级配置定向验证

在隔离的 `DSH_HOME` 和 `DSH_AGENTS_HOME` 中运行。先检查已有工作区发现、MCP 授权和项目技能用例。

```sh
node --test --test-timeout=60000 --test-name-pattern="listWorkspaces enumerates|registered workspace|project must be registered|project request|workspaceRegistry|canonical project targets|merges project skills|workspace registry failure" test/workspace-host.test.mjs test/workspace-runtime.test.mjs test/host-write-boundaries.test.mjs test/skills-host.test.mjs
```

这些用例覆盖旧形状或故障夹具。真实 RC.1 注册表的项目发现、授权、主目录迁移与旧会话归属另由临时目录回归覆盖：

```sh
node --test --test-timeout=60000 test/workspace-registry-host.test.mjs
```

该命令不读取真实 Desktop profile。两个 0.3 RC 的实体只有旧路径接口。当前这份 RC.1 测试还会直接访问环境接口，不能原样用作旧版通过证明。五个目标已写入[宿主预设](scripts/host-presets.mjs)，由 CI 的 `host-matrix` 作业在隔离安装树逐腿执行；版本清单与范围见 [ADR 0027](docs/adr/0027-pin-five-dsh-prereleases.md)。

## Skill、工作区界面与发版定向验证

第一组查服务端写入和市场边界。第二组查请求归属、共享目标及组件接线。第三组验证发布资料、工作流和矩阵准备逻辑。按涉及的改动逐组执行。

```sh
node --test --test-timeout=60000 test/skills-file-ops.test.mjs test/skills-registry.test.mjs test/skills-write-revalidation.test.mjs test/skills-host.test.mjs test/skillhub-install.test.mjs test/host-write-boundaries.test.mjs
node --test --test-timeout=60000 test/client-hooks.test.mjs test/skills-client.test.mjs test/client-interaction-regressions.test.mjs test/panel-chrome.test.mjs test/tool-loading-panel-scope.test.mjs
node --test --test-timeout=60000 test/docs-parity.test.mjs test/package-contract.test.mjs test/package-artifact.test.mjs test/release-workflow.test.mjs test/whats-new.test.mjs test/host-matrix-workspace.test.mjs
```

这些都是源码树内的定向回归。真正随包的入口、五版安装和原生 Shell 由 `.github/workflows/ci.yml` 的 `compactor-cli` 与 `host-matrix` 作业验证。

## 输出精简定向验证

先按涉及的入口选取测试。以下命令覆盖当前精简、三语与主题用例，直接使用随包 WASM。

```sh
node --test --test-timeout=60000 test/compactor-host.test.mjs test/compactor-recovery.test.mjs test/compactor-routing.test.mjs test/compactor-core.test.mjs test/compactor-navigation.test.mjs test/compactor-client.test.mjs test/client-i18n.test.mjs test/theme-contract.test.mjs
```

对齐 [compactor-cli](.github/workflows/ci.yml) 时在命令环境设置 `COMPACTOR_CLI_CI=1`，强制检查平台所需 CLI，并把 `compactor-routing.test.mjs` 纳入必测路径；Windows 缺少 pwsh 时直接失败。Windows、Linux、macOS 均用 Git 和 rg，Windows 另用 pwsh，Linux 与 macOS 另用 grep 和 Bash。真实 CLI 经前台夹具进入 AgentLoop 的验证与原生宿主 Shell 实测分开保留：后者的 `compactor-host` 对照直接挂载 `@deepseek-ai/dsh-tool-pwsh` / `@deepseek-ai/dsh-tool-bash`、执行器、Shell 环境和工作目录服务，以关闭模式消息作参照；七项导航操作的成功、稀疏、失败、未知和受保护样本清单在 `compactor-routing.test.mjs` 中校验。

全量测试、宿主矩阵或大批量评测前按协作规则先说明耗时及费用并取得同意。

## 候选发版对照

独立任务与计分口径固定在 [release-evaluation manifest](test-support/release-evaluation/manifest.json)，运行器和公开项目快照准备命令见 [说明](test-support/release-evaluation/README.md)。每个平台跑 3 个项目、45 条原生 DSH Shell 任务，并分别经 v2.3.0 与候选的回调和 WASM 计算最终展示；RTK 1.4.0 对照使用同一目录里的 39 条固定 grep、find 与 git-log 任务。首版完全离线，不调用付费模型，也不设置自造百分比、RTK 重叠率或固定耗时分位门槛。正式运行前仍须按协作规则说明预计耗时和资源消耗并取得同意；单平台默认运行约 1–3 分钟，性能分布建议每个输入至少重复 10 次。

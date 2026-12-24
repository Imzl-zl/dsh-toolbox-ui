# 交接

## 当前基线

- 开发分支为 `feat/dsh-04-alpha-compat`，基线叠在未合并的 PR #43 `feat/output-compactor`（`2599977`）上；主工作树 `main` 未修改。
- 支持窗口为 `>=0.3.0-rc.3 <0.4.0-0 || >=0.4.0-alpha.1 <0.5.0-0`；开发基线与 lockfile 为 `0.4.0-alpha.1`，矩阵清单在 `scripts/host-presets.mjs` 和 CI 中，覆盖 `0.3.0-rc.3`、`0.3.0-rc.5`、`0.4.0-alpha.1`。决策见 [ADR 0023](docs/adr/0023-support-dsh-rc3-through-04-alpha.md)。
- 0.4-alpha 契约适配按能力探测：`getRegistration()/registered()`、两种 `renderToolsSdk` 布局、可选 `projectBindingSchema`、`assistant/attempt` 的 finish-closed usage 折叠；关联服务先取 `remote:<ns>` 再兼容旧点号名。
- 验证状态：`cargo test` 69/69；`wasm:check` / `client:check` / `contract:check` 通过；`npm test` 1,548/1,548；同一个 `npm pack` tgz（96 files / 1,088,622 B，SHA-256 `1fdd94eb864529264b551fbe084a641a7b9dfd87220c2c1121713981041e9d26`）在三条矩阵腿各 1,548/1,548、0 skip。
- 工具清单快照保留历史发行证据（8 个标签、102 个工具名）：rc.3/rc.5 仍含 `ralph`/`workflow`/`structured_output`，alpha.1 删除它们并把 `change_host`/`list_host` 迁到 `@deepseek-ai/dsh-exec-host-policy`；因此当前 UI 名册不删旧名。

## 工作树与历史

- 本轮改动仍未提交、未推送；PR #43 开始时为 OPEN，因此没有直接改动 `main` 或 `feat/output-compactor`。
- `.tasks/` 中的任务状态和提示词是历史流水，不作为当前交接真源；当前状态以本文件、代码、CI 和发布说明为准。

# 上游漂移分层信号与宿主单代单腿窗口

Status: implemented

宿主窗口、当时矩阵取值及“未来由插件主版本切代”的条款已被[单包双代](0016-single-package-two-host-generations.md)取代；上游漂移通道分层策略仍生效。以下保留当时的决策与证据。

## Problem

每周运行的上游漂移工作流把已承诺的支持通道（`baseline`、`latest`、`next`）和仍在高频重构的预览通道（`alpha`、`source HEAD`）放在同一阻断语义下，且无条件要求旧包 `@deepseek-ai/dsh-tool-executor-{native,ptc}`。上游 `0.2.3-alpha` 重构工具注册表后，定时工作流连续多周在装包阶段直接失败，既看不到真实测试差异，又制造持续红灯噪音。同时，宿主矩阵和 `pnpm-workspace.yaml` 仍残留同代旧 RC（`0.2.2-rc.3`）以及已退出支持面的 `0.1.x` / `0.2.0` 排外条目。

## Decision

[上游漂移流程](../../.github/workflows/upstream-drift.yml) 按渠道分离信号：命中 `baseline`、`latest`、`next` 的目标保持阻断失败，仅命中 `alpha` 的目标与 `source HEAD` 设为 `continue-on-error: true` 并输出 Job Summary 与 warning；工具包按目标代次动态探测 `dsh-tool-executor-*` 或 `dsh-tool-registry-*`，并在跨代安装时从一次性工作区清除旧代残留。[宿主预设清单](../../scripts/host-presets.mjs) 与 CI 矩阵遵循「每个支持的宿主 minor 代次只留一条代表腿」原则（当时保留支持下限 `0.2.1-rc.5` 与开发基线 `0.2.2-rc.5`），移去同代旧 RC `0.2.2-rc.3` 和硬编码 `npm-rc` 腿；`pnpm-workspace.yaml` 只保留当前矩阵腿涉及的预发布豁免。未来上游破坏性新代进入 `next`（如 `0.2.3-rc.1`）时，由 `next` 阻断红灯触发适配，并通过插件主版本切代淘汰旧代，避免同时维护三代宿主分支；该切代政策已由 0016 改为单包双代。

## Alternatives considered

- 在 `alpha.4` 阶段立刻实现第三代 `ToolRegistry` 适配可以消除预警，但上游仍在密集修改工具注册表与 `environmentMode`，过早适配返工率高，且现网已被 `@deepseek-ai/cordis <4.2.0` 的 peer 上界保护。
- 将 `alpha` / `source HEAD` 拆到纯手动触发的工作流能彻底止噪，但会失去每周自动探路和汇总上游差距的能力。
- 保留 `0.2.2-rc.3` 矩阵腿覆盖历史 RC 更保守，但同一 minor 代次内服务面与 Cordis/Loader 相同，会随每个 RC 线性膨胀 CI 算力与排外清单。

## Consequences

- 已支持/候选通道回归仍第一时间红灯报警；`0.2.3-alpha` 与 `source HEAD` 每周照常跑进完整测试并报告真实差异，不再造成告警疲劳。
- CI 矩阵从 3 腿收口为 2 腿，消除手工硬编码的 `npm-rc` 与历史 `0.1.x`/`0.2.0` 排外垃圾。
- `alpha` 预警不会主动发失败邮件，需在进入 `next` 阻断前按需查看 Job Summary；同代中间 RC（如 `0.2.2-rc.3`）不再单独跑独立矩阵腿。

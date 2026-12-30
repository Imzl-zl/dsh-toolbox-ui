# 将 DSH 0.4.0-rc.2 加入已验证宿主

已实施。本决定取代 [ADR 0027](0027-pin-five-dsh-prereleases.md) 中仅限五版的范围条款，保留逐版验证和单一制品的要求。

## 问题

[Issue #51](https://github.com/Imzl-zl/dsh-toolbox-ui/issues/51) 报告 Desktop 升级后工具箱无法打开。已发布的 2.4.1 在 `engines.dsh` 中只列到 `0.4.0-rc.1`，宿主在加载插件前就拒绝了 rc.2。报告者补齐版本声明后在 macOS 上验证了 MCP、技能和工具页。[PR #52 的六版矩阵](https://github.com/Imzl-zl/dsh-toolbox-ui/actions/runs/52615122146)通过了同一制品的安装测试。

## 决定与代价

保留原有五版，增加 `0.4.0-rc.2`。它与 rc.1 使用相同的 Cordis 和 Loader 组合，开发基线仍为 rc.1。发行标签的工具快照对比未发现名称、别名、所属包或参数结构变化。

放宽到后续全部 RC 可以减少更新清单的次数，但无法保证下一版的宿主接口与配套依赖仍兼容。继续逐版准入，每个新增版本多运行一项隔离安装测试，用户升级宿主后可能需要等待新版插件。输出精简仍按 [ADR 0026](0026-output-compactor-evidence-and-rollout.md) 独立验证，rc.2 不沿用 rc.1 的导航规则准入结果。

精确准入与拒绝后续版本的条款已由 [ADR 0037](0037-forward-open-dsh-admission.md) 取代。

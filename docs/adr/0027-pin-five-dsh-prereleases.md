# 下一版只支持五个指定的 DSH 预发布版本

Status: accepted（声明、预设、CI 与契约已在工作树实施；五版实机安装矩阵待验收。取代 [0024](0024-raise-dsh-floor-to-rc4.md) 的范围条款。）

## 问题

原来的范围允许后续多个 DSH 版本，CI 只验证三个版本。Desktop `0.4.0-rc.1` 在 DSH 范围内，但随附的 Cordis 与 Loader 超过插件 peer 上界。宿主工具仍有 `getAll`，工作区实体却已不再提供 `path`。原矩阵的项目测试用旧形状代替宿主实体，漏掉了项目列表回归。

## 决定

下一版按维护者指定的五版收口。2026-12-27 核对 [DSH 发布记录](https://github.com/deepseek-ai/deepseek-harness/releases) 与 [npm 发行清单](https://registry.npmjs.org/@deepseek-ai/dsh)，将“后面两个 alpha”按当时最后发布的两个 0.4 alpha 固定下来。表中依赖是各版 DSH 的声明范围，实际安装版本要另行核实。

| DSH | Cordis | Loader 与 Include | 宿主项目主目录 |
| --- | --- | --- | --- |
| `0.3.0-rc.4` | `~4.2.1` | `~1.2.1` | `workspace.path` |
| `0.3.0-rc.5` | `~4.2.1` | `~1.2.1` | `workspace.path` |
| `0.4.0-alpha.2` | `~4.2.2-alpha.4` | `~1.2.2-alpha.4` | 默认环境主目录 |
| `0.4.0-alpha.3` | `~4.2.2-alpha.4` | `~1.2.2-alpha.4` | 默认环境主目录 |
| `0.4.0-rc.1` | `~4.3.0` | `~1.3.0` | 默认环境主目录 |

下一版的 `engines.dsh`、所有 DSH peer 和发布验证矩阵使用同一组精确版本。实施后取代 [0024](0024-raise-dsh-floor-to-rc4.md) 的版本范围、配套 peer 上界与矩阵条款。继续沿用单包与同一制品验收。上游漂移监测不自动扩大支持范围，输出精简规则的准入证据仍按 [0026](0026-output-compactor-evidence-and-rollout.md) 单独验证。

## 备选与代价

保留连续范围可以减少后续更新清单的次数，但也会放行明确排除的 `0.4.0-alpha.1` 和未经指定的正式版或下一批预发布。五版逐一声明需要多跑两次隔离宿主验证，后续增加版本也需要显式更新与验证。当前只有源码、锁文件和契约的定向验证，尚无五版安装矩阵全部通过的结论。

仅限五版的范围条款已由 [ADR 0032](0032-admit-dsh-04-rc2.md) 取代。

逐版精确准入与拒绝后续版本的条款已由 [ADR 0037](0037-forward-open-dsh-admission.md) 取代。

# 工作区注册表与 canonical path 由低层模块统一拥有

Status: implemented

## Problem

技能目标在 `host-runtime.js` 独立读取 `workspaceRegistry` 并自行 `realpath`，项目 MCP 写入则在 `workspace-runtime.js` 维护另一套 service lookup、数据读取、canonical path 和严格授权规则。非空技能项目请求遇到缺失 registry 时会对 `undefined.list()` 产生 TypeError；两套规则还可能对同一项目路径作出不同判断。

## Decision

新增 `lib/workspace-registry.js` 作为低层共享边界，统一服务获取、registry 数据校验、登记路径读取与绝对路径规范化。`workspace-runtime.js` 与 `host-runtime.js` 只依赖该模块，不彼此反向依赖。严格授权投影会在 registry 缺失、读取失败或数据损坏时抛出带上下文和 `cause` 的错误；工作区列表在同一读取器外层告警并降级为空列表。技能目标的空请求先行短路，不触碰 registry。

## Alternatives considered

- 继续在技能目标里单独捕获 `registry.list()` 错误：改动更小，也能把当前 TypeError 换成可读错误；但会继续保留第二份服务读取和路径等价规则，未来仍可能与项目 MCP 授权分叉。
- 让 `host-runtime.js` 复用 `workspace-runtime.js`：可以直接调用既有授权函数；但 `workspace-runtime` 是项目运行时/写入层，已被 `index.js` 等较高层消费，让低层技能 Host helper 依赖它会反转依赖方向并扩大职责耦合。
- 在 `workspace-runtime.js` 保留 registry 真源并导出给技能层：复用当前代码的理由很强；但它仍把 registry 归属放在 MCP workspace runtime 内，技能层需要导入带项目运行时职责的模块，无法为两个消费者提供真正窄、无环的边界。

## Consequences

- registry service lookup 和 canonical path 只有一个实现；技能目标与项目 MCP 写入共享同一授权真源。故障不会被静默转成“未注册”，列表的宽松行为只存在于显式导航投影。
- 多了一个低层模块和调用依赖，改动涉及 workspace 与技能两侧；严格记录校验也意味着损坏的 registry 会让列表显示为空并告警，而不是部分显示记录。

工作区实体形状、显式项目授权与列表故障语义已由[工作区实体投影、统一授权与可重试列表故障](0028-workspace-entity-projection-and-list-failures.md)取代。

# 俄罗斯语界面回退与内容语言分离

Status: implemented

## Problem

插件 UI 已按 DSH Host 的 locale fallback chain 解析文案，但 MCP 市场、技能市场和 whats-new 使用另一套两语言内容字段。共用 `localeIsEnglish()` 导致 ru/ja/es/fr/de/pt 等非中文 locale 的 UI 回退到英文、内容却仍落到中文。Issue #17 的 Russian 请求还显示：仅新增词典不足以让俄语用户获得一致界面。

## Decision

宿主继续拥有语言目录与当前偏好；插件只为已有 `ru` id 注册自己的 namespace dictionary，不重复调用 `addLanguage`。UI 专用 `localeIsEnglish()` 保持不变；新增 `localeIsChinese()` 只在 active 缺失或主语言为 zh 时返回 true。内容按其实际数据契约选择中文或英文/发布方原文：中文/无 locale 维持旧默认 wire 行为，已选择的其它语言取英文/原文。俄语字典放在独立 bundle part，并与 EN_DICT 的 778 个 key 一一对应。

## Alternatives considered

- 只添加 RU_DICT：用户已经请求俄语且 Host fallback 可自然补英文缺键，这条路径更小；但它会留下英文 UI + 中文市场的已存在回退缺陷，不能形成完整用户体验。
- 将 `localeIsEnglish()` 改成“非中文”：可以少加一个谓词；但会把 UI `t()` 的自带英文回退逻辑与 content 的两字段选择混在一起，稍后加第三种 UI 字典时会产生不同职责冲突。
- 每个市场/更新面分别判断 `active === 'ru'`：改动局部、可控制各自行为；但会复制语言策略，且当前 ja/es/fr/de/pt 同样受错配影响。统一的“仅中文选中文内容”覆盖这一类数据契约。
- 将 `zh` 与 `en` 数据全改成 Host `LocalizedText`/任意语言对象：更通用，但市场字段来源于已有的双语静态目录与发布方原文，迁移会扩大 schema、catalog generator 与包接口，超出这次可验证的用户问题。
- 依赖现有 DSH 社区 RU locale bundle：覆盖 Host 多个界面而且能免去本插件字典的字节成本；但本插件不能要求用户再安装一个外部 bundle 才看见自己的界面，而且仍需修正双语市场内容的错配。

## Consequences

- 收益：俄语词典可由 Host `ru → en` 回退；非中文用户不再看到英文 UI 配中文市场/更新说明；中文和无 locale 的旧行为由测试保持；RU part 778/778 key、170 个 placeholder key 和 5 个明确 literal/标点例外可机械验证。
- 代价：新增约 84 KB 的 RU source part；生成后的 `lib/client.js` 相对 v1.16.4 实测增加 89,509 bytes（+13.45%）；翻译需要随新增 UI key 持续人工维护。当前 `t()` 只替换简单命名占位符，没有 ICU 复数规则，52 个 `{count}` 字符串使用了不依赖复杂词尾变换的表达；翻译仍需俄语母语者校对，尤其长错误说明与窄宽度布局。老宿主没有 `ru` 目录时可能只显示英文回退。

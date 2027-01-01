<p align="center">
  <img src="docs/images/logo.svg" width="104" height="104" alt="dsh-toolbox-ui">
</p>

<h1 align="center">dsh-toolbox-ui</h1>

<p align="center">DeepSeek Harness 的一站式工具箱<br><b>MCP</b> · <b>技能</b> · <b>工具加载</b> · <b>输出精简</b> · <b>上下文</b> · <b>调用记录</b></p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-toolbox-ui"><img src="https://img.shields.io/npm/v/dsh-toolbox-ui" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/dsh-toolbox-ui"><img src="https://img.shields.io/npm/dm/dsh-toolbox-ui" alt="npm downloads"></a>
  <a href="https://github.com/Imzl-zl/dsh-toolbox-ui/actions/workflows/ci.yml"><img src="https://github.com/Imzl-zl/dsh-toolbox-ui/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/npm/l/dsh-toolbox-ui" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/DSH-3%20verified%20hosts-blue" alt="DSH: 3 verified hosts">
</p>

<p align="center"><b>中文</b> | <a href="README.en.md">English</a> | <a href="README.ru.md">Русский</a></p>

<p align="center">
  <img src="docs/images/overview.png" width="920" alt="dsh-toolbox-ui 在 DeepSeek Harness 中打开工具页">
</p>

<p align="center"><sub>同一份插件同时用于 DeepSeek Harness Web 与桌面端。一个不打断当前对话的浮层，管理配置、工具、技能、上下文和请求记录。</sub></p>

> 把分散在配置文件、工具注册表、上下文统计和运行日志里的信息，收进一个随手可开的面板。

## 为什么用它

- **一个入口，六个工作面。** MCP、技能、工具加载、输出精简、上下文和调用记录都在同一个面板里切换，不需要在多个插件页面之间跳转。
- **贴近真实使用。** 全局与项目双作用域，写盘即生效；连接跟配置走，不跟会话走。密钥默认遮罩，导入前先预览，未知数据不会被伪装成 0。
- **为日常使用控制开销。** 调用记录只渲染展开的详情，空闲轮询会退避，日志页不查询工具名单；ToolSearch 和输出精简都在宿主侧完成，不要求额外部署模型或服务。
- **默认跟随宿主。** 使用 DSH 的语言、明暗主题、权限与连接状态；插件不另造语言开关，不改变命令、审批或沙箱行为。

## 界面

### 工具与 ToolSearch

![工具页](docs/images/tools-overview.png)

搜索设置固定在页面顶部：单次返回数、基础保留、额外保护和目录上限都在这里调整。内置工具按用途分组，MCP 工具按服务器分组，每个工具可以单独设为常驻或按需加载。

### MCP 市场

![MCP 市场](docs/images/mcp-market.png)

内置 48 个逐条核实过的服务，按用途分类，支持搜索、免密钥筛选和排序。每条都说明免费额度、需要准备的密钥或参数；已配置的服务会直接识别并跳过。

### 调用记录

<p align="center">
  <img src="docs/images/call-log.png" width="420" alt="当前会话的调用记录面板">
</p>

输入栏旁的图标打开当前会话的请求与工具记录。首屏固定显示最新请求的首字、首 Token、总耗时、缓存命中、输入、输出和速度；可以只看请求、展开详情，工具占用则在悬浮入口直接查看。

### 输出精简

![输出精简](docs/images/compactor-slim.png)

顶部只有「关闭 / 只观察 / 开启精简」三个模式。开启后自动使用完整内置能力，只观察会估算收益但不改模型输出，原文回读与缓存清理也在这里完成。

## 核心能力

| 模块 | 你可以做什么 |
|---|---|
| **MCP** | 查看连接状态、传输方式、参数和已注册工具；启停、重连、添加、编辑、移除；从本机其他客户端导入并预览；在全局和项目之间搬运配置；从市场直接安装。 |
| **ToolSearch** | 让模型先看到工具名目录，搜索后再加载完整参数 schema。支持关键词、`select:<名字>`、`browse` 只读浏览；基础保留默认 20，额外保护默认 4，可设为 0 关闭。 |
| **技能** | 查看真实作用域与同名遮蔽，启停、删除、读正文和诊断；切换模型自动调用；从 skillhub.cn 浏览和安装技能。 |
| **输出精简** | 对搜索结果、文件清单、测试与构建输出做可逆精简；同构 JSON 转 TOON；按范围回读原文；区分实际节省和只观察的预计节省。 |
| **上下文** | 首屏看总量、缓存和工具占用；按系统提示词、工具定义、工具结果、附件和会话内容拆分；看每轮趋势、按工具合计和工具搜索记录。 |
| **调用记录** | 当前会话的实时请求、工具执行、工具搜索、保护复用、精简和原文回读都在一条时间线上；最新请求置顶，支持展开详情与只看请求。 |

## 安装

```sh
# 推荐：npm 安装；之后 dsh plugin update 可在 ^2.x 内升级
dsh plugin --profile web add dsh-toolbox-ui@^2.6.0

# 或固定 GitHub release tag
dsh plugin --profile web add github:Imzl-zl/dsh-toolbox-ui#v2.6.0
```

安装后重启 `dsh web`。卸载：

```sh
dsh plugin --profile web remove dsh-toolbox-ui
```

升级到最新 2.x：

```sh
dsh plugin --profile web update dsh-toolbox-ui
```

> 不要把 `mcp-manager-ui` 手工写进 profile 的 `cordis.patch.yml`、Agent preset 或额外的 `--patch` 文件；插件命令已经完成装配，重复写入会明确报错。旧版本迁移与完整升级说明见[安装与升级](docs/installation.md)。

## 快速开始

1. 打开右下角悬浮按钮，或点击侧栏底部「工具箱」。
2. 在顶部选择 **MCP / 技能 / 工具 / 精简 / 上下文**，按需调整；按 Esc 或「关闭」收起面板。
3. 管理项目配置时，在 MCP 页切换到项目作用域；保存后当前会话立即对齐。

**两个作用域**

| 作用域 | 存储位置 | 谁可见 | 生效时机 |
|---|---|---|---|
| 全局 | 当前 DSH profile 的 `cordis.patch.yml` | 所有项目 | DSH 热加载，通常立即生效 |
| 项目 | 项目根目录的 `.dsh/mcp.json` | 只该项目会话 | **写盘即生效**，无需重开会话或重启 Host |

`serverName` 按作用域判重：不同项目之间、全局与项目之间可以同名，各自独立连接；同一作用域内不能重名。连接跟配置走，不跟会话走，最后一个会话结束后连接进入空闲等待，下一次会话直接复用。

## 效果

同一套 MCP，只切换 ToolSearch：

| 场景 | 工具定义 | 已用上下文 |
|---|---:|---:|
| 未启用 ToolSearch | 89.9K | 115K |
| 启用 ToolSearch | 9.4K | 21.3K |

工具定义减少 **80.5K（-89.5%）**，已用上下文减少 **93.7K（-81.5%）**。这是固定工具集的宿主实测，用于说明工具定义占用，不代表所有任务的账单变化。

调用记录在同一份 11 条记录的 DSH 会话中，折叠状态下面板 DOM 从 **413 降到 237**，折叠详情从 **11 份降到 0 份**；连续无变化时轮询从 **1 秒退避到 3 秒**，空闲增量响应从 **326 个字符降到 199 个字符**。

## 兼容性

| 项目 | 支持与验证范围 |
|---|---|
| DeepSeek Harness | 安装准入 `>=0.3.0-rc.5 <0.4.0-0 || >=0.4.0-rc.1`；发布矩阵验证 `0.3.0-rc.5`、`0.4.0-rc.1`、`0.4.0-rc.2`。当前开发基线为 `0.4.0-rc.1`。 |
| Cordis / Loader | `@deepseek-ai/cordis` `>=4.2.1`；`@deepseek-ai/cordis-plugin-loader` `>=1.2.1` |
| Node.js | 使用 DSH 自带或明确支持的运行时 |
| 平台 | Windows、Linux、macOS；三平台 CLI 与真实 Shell 验证使用同一份发布制品 |

`engines.dsh` 与 DSH peer 使用同一准入范围。后续版本不会被提前写死为不兼容，仍由运行时能力检测和每周漂移测试校验；已知不兼容的旧版本保留在 npm 历史版本中。

## 开发

```sh
npm test        # 全量测试，包含真实 Cordis / 宿主 / MCP 集成与 stdio 子进程
dsh web         # 启动 Web 做真实操作验证

npm run client:write      # 从 lib/client/*.js 生成 lib/client.js
npm run contract:write    # 从 lib/rpc-contract.js 生成契约产物
npm run client:check      # 校验客户端产物
npm run contract:check    # 校验 RPC 契约
```

修改客户端分片后不要直接编辑 `lib/client.js`；修改 RPC 契约后不要手改 `lib/typert.js`。生成物边界见 [tools.md](tools.md)。

## 文档

- [安装与升级](docs/installation.md) · [English](docs/installation.en.md)
- [技能管理](docs/skills.md) · [English](docs/skills.en.md)
- [JSON 导入](docs/json-import.md) · [English](docs/json-import.en.md)
- [项目级 MCP 生命周期](docs/project-mcp-lifecycle.md) · [English](docs/project-mcp-lifecycle.en.md)
- [设计与限制](docs/design.md) · [English](docs/design.en.md)
- [输出精简设计与限制](docs/output-compactor-design.md)
- [ToolSearch 设计](docs/mcp-tool-search-design.md)

## 友情链接

<p align="center">
  <a href="https://linux.do/" title="LINUX DO"><img src="docs/images/linux-do-logo.svg" alt="LINUX DO" width="44" height="44"></a><br>
  <a href="https://linux.do/">LINUX DO</a>
</p>

## 已知边界

- 原生 `read`、无法确认来源的读取包装、显式 Git 格式和环境覆盖保持原文；输出精简不会修改命令、权限、审批或沙箱。
- 适配器没有提供缓存读写时，只显示已知的 Token 桶，不把缺失值当成 0；历史请求缺少完整起止时间时，首字、首 Token 和总耗时保持未知。
- 原文回读需要有效的本地旁存；旧的有损过滤器没有旁存时无法恢复。旁存为本地明文，可在精简页清理。
- 调用记录只读取当前 Cordis root 的存活会话，不恢复已结束会话，也不跨会话复用数据。

## License

[MIT](LICENSE)

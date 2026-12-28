// ── 文案层（locale） ────────────────────────────────────────────────────
//
// 面板的每一句用户可见文案都走这里的 t()。两种语言：源码里的中文字面量是**基准**
// （zh），英文表是它的镜像（en）。
//
// 为什么用「中文字面量当 key」而不是另起一套符号键（'mcp.add.title' 之类）：
//   1. 改动面最小——650 处调用点不需要为取名字再想一遍，替换的是 t('中文') 而不是
//      t(KEY)，键与文案永远不可能对不上（符号键最容易出的错就是改文案忘了改键）。
//   2. 不会漏——哪天新增一句没进英文表，界面上直接显示中文原文，是**看得见的**缺口；
//      符号键漏了则显示 'mcp.some.key'，同样看得见，但中文原文至少还是可读的。
//   3. 拼接句（'已连接 · ' + refs + ' 个会话在用'）在中文里语序固定，英文里未必；
//      所以带参数的句子用 {n} 占位符写成**一条**键，而不是把碎片拼起来。
//
// ctx.locale 不在时会退化成恒等函数（语言包插件缺失、或宿主没挂 dsh-client-locale），
// 面板照常显示中文——**绝不因为翻译层缺席而白屏**。
const LOCALE_NS = 'dsh-toolbox-ui';

/** 英文词典：键是源码里的中文字面量（含 {占位符}），值是英文。 */
const EN_DICT = {
  "搜索与文件": "Search and files",
  "合并搜索路径": "Group search results by file",
  "支持 rg、git grep、grep 和 Select-String。按文件合并连续命中，保留行号、标记和正文。": "Group consecutive hits from rg, git grep, grep and Select-String. Keep line numbers, markers and text.",
  "合并清单目录": "Group files by directory",
  "支持 git ls-files、git ls-tree 和 rg --files。相邻文件共用目录前缀，保留全部路径和顺序。": "Share directory prefixes in git ls-files, git ls-tree and rg --files. Keep every path in its original order.",
  // 内置工具别名：API 名保持不变，表里存中文原文，渲染时经 t() 求值。
  '切换工作目录': 'Change working directory',
  '读取文件': 'Read file',
  '写入文件': 'Write file',
  '编辑文件': 'Edit file',
  '查看图片': 'View image',
  '应用补丁': 'Apply patch',
  '结构化编辑': 'Structured editing',
  '查找文件': 'Find files',
  '搜索文件内容': 'Search file contents',
  '转换文档': 'Convert document',
  '重算表格': 'Recalculate spreadsheet',
  '渲染文档': 'Render document',
  '运行命令': 'Run command',
  '打开终端': 'Open terminal',
  '向终端发送': 'Send to terminal',
  '读取终端': 'Read terminal',
  '发送终端信号': 'Signal terminal',
  '关闭终端': 'Close terminal',
  '列出终端': 'List terminals',
  '列出用户终端': 'List user terminals',
  '读取用户终端': 'Read user terminal',
  '网页搜索': 'Search web',
  '抓取网页': 'Fetch webpage',
  '浏览器操作': 'Browser action',
  '提取网页数据': 'Extract webpage data',
  '打开网页': 'Open webpage',
  '观察页面': 'Observe page',
  '网页截图': 'Screenshot webpage',
  '管理标签页': 'Manage tabs',
  '列出 MCP 资源': 'List MCP resources',
  '列出资源模板': 'List resource templates',
  '读取 MCP 资源': 'Read MCP resource',
  '待办清单': 'Todo list',
  '查看当前目标': 'View current goal',
  '创建持续目标': 'Create persistent goal',
  '更新目标': 'Update goal',
  '退出计划模式': 'Exit plan mode',
  '列出后台任务': 'List background jobs',
  '读取任务输出': 'Read job output',
  '停止后台任务': 'Stop background job',
  '委派子任务': 'Delegate subtask',
  '带上下文委派': 'Delegate with context',
  '列出子代理模型': 'List subagent models',
  '给子代理发消息': 'Message subagent',
  '列出子代理': 'List subagents',
  '中断子代理': 'Interrupt subagent',
  '等待子代理': 'Wait for subagent',
  '编排多代理': 'Orchestrate agents',
  '创建团队任务': 'Create team task',
  '查看团队任务': 'View team task',
  '列出团队任务': 'List team tasks',
  '更新团队任务': 'Update team task',
  '按别名委派': 'Delegate by alias',
  '加载技能': 'Load skill',
  '向用户提问': 'Ask user',
  '交付文件': 'Deliver files',
  '提议操作': 'Propose action',
  '创建定时任务': 'Create scheduled task',
  '列出定时任务': 'List scheduled tasks',
  '查看定时任务': 'View scheduled task',
  '编辑定时任务': 'Edit scheduled task',
  '代码导航': 'Navigate code',
  '创建工作树': 'Create worktree',
  '进入工作树': 'Enter worktree',
  '退出工作树': 'Exit worktree',
  '加载工作区依赖': 'Load workspace dependencies',
  '列出工作区': 'List workspaces',
  '管理插件': 'Manage plugins',
  '插件市场': 'Plugin market',
  '列出 Cordis 条目': 'List Cordis entries',
  '查询 Cordis 条目': 'Query Cordis entries',
  '检查 Cordis 接口': 'Inspect Cordis interfaces',
  '运行代码': 'Run code',
  '列出会话': 'List sessions',
  '搜索会话': 'Search sessions',
  '追踪会话': 'Trace session',
  '读取会话事件': 'Read session event',
  '搜索会话事件': 'Search session events',
  '追踪会话事件': 'Trace session event',
  '循环任务': 'Recurring task',
  '操作桌面': 'Operate desktop',
  '运行桌面脚本': 'Run desktop script',
  '切换执行主机': 'Switch execution host',
  '列出执行主机': 'List execution hosts',
  '发送会话消息': 'Send session message',
  '查看聊天记录': 'View chat history',
  '查看成员': 'View members',
  '读取消息': 'Read message',
  '读取消息文件': 'Read message file',
  '查看消息图片': 'View message image',
  '回复消息': 'Reply to message',
  '发送消息': 'Send message',
  '发送文件': 'Send file',
  '创建或选择任务树': 'Create or select task tree',
  '更新任务': 'Update task',
  '查看待处理任务': 'View pending tasks',
  '读取计划与报告': 'Read plan and report',
  '回复任务讨论': 'Reply to task discussion',
  // —— 作用域与来源标签 ——
  '项目 · .dsh/skills': 'Project · .dsh/skills',
  '项目 · .agents/skills': 'Project · .agents/skills',
  '自定义目录': 'Custom directory',
  '全局 · .dsh/skills': 'Global · .dsh/skills',
  '全局 · .agents/skills': 'Global · .agents/skills',
  '内置（只读）': 'Built-in (read-only)',
  '项目': 'Project',
  '项目 {name}': 'Project {name}',
  // —— 通用 ——
  '全部': 'All',
  '全部作用域（{count}）': 'All scopes ({count})',
  '••••••（保留原值）': '•••••• (keep existing value)',
  '取消': 'Cancel',
  '关闭': 'Close',
  '保存': 'Save',
  '保存中…': 'Saving…',
  '添加': 'Add',
  '编辑': 'Edit',
  '移除': 'Remove',
  '启用': 'Enable',
  '停用': 'Disable',
  '重试': 'Retry',
  '重试中…': 'Retrying…',
  '刷新': 'Refresh',
  '刷新中…': 'Refreshing…',
  '加载中…': 'Loading…',
  '安装': 'Install',
  '安装中…': 'Installing…',
  '复制': 'Copy',
  '复制 JSON': 'Copy JSON',
  '复制失败': 'Copy failed',
  '已复制到剪贴板': 'Copied to clipboard',
  '已复制 JSON 到剪贴板': 'JSON copied to clipboard',
  '复制失败，请手动全选复制': 'Copy failed — select all and copy manually',
  '下载文件': 'Download file',
  '排序': 'Sort',
  '默认顺序': 'Default order',
  '按名称': 'By name',
  '名称': 'Name',
  '按状态': 'By status',
  '状态': 'Status',
  '位置': 'Location',
  '来源': 'Source',
  '许可': 'License',
  '文档': 'Docs',
  '页面': 'Page',
  '概览': 'Overview',
  '诊断': 'Diagnostics',
  '技能正文': 'Skill body',
  '详情分区': 'Detail sections',
  '必填': 'Required',
  '可选': 'Optional',
  '可选值：{values}': 'Allowed values: {values}',
  '默认值：{value}': 'Default: {value}',
  '收起参数': 'Hide arguments',
  '查看参数': 'Show arguments',
  '收起原始 JSON': 'Hide raw JSON',
  '查看原始 JSON': 'Show raw JSON',
  // —— 页面骨架 ——
  '扩展中心': 'Extension Center',
  '工具箱': 'Toolbox',
  '工具箱面板': 'Toolbox panel',
  '工具箱面板（可拖拽移动）': 'Toolbox panel (drag to move)',
  '打开工具箱面板': 'Open the Toolbox panel',
  '能力层': 'Ability layer',
  '模式': 'Mode',
  '入口': 'Entry points',
  '入口显示：{mode}': 'Entry points: {mode}',
  '悬浮按钮 + 侧栏入口': 'Floating button + sidebar entry',
  '仅悬浮按钮': 'Floating button only',
  '仅侧栏入口': 'Sidebar entry only',
  '技能': 'Skills',
  '已安装': 'Installed',
  '发现市场': 'Market',
  // —— 连接与运行状态 ——
  '挂载失败': 'Mount failed',
  '作用域隔离失败': 'Scope isolation failed',
  '作用域故障': 'Scope fault',
  '已禁用': 'Disabled',
  '状态未知': 'Status unknown',
  '连接中…': 'Connecting…',
  '连接失败': 'Connection failed',
  '尚未建立连接（新会话自动挂载）': 'Not connected yet (mounted automatically by a new session)',
  '已连接': 'Connected',
  '已停止': 'Stopped',
  '失败': 'Failed',
  '已连接 · {refs} 个会话在用{tools}': 'Connected · in use by {refs} session(s){tools}',
  '已连接 · 当前无会话使用（连接保留，下次直接用）{tools}': 'Connected · no session using it (connection kept for next time){tools}',
  ' · {count} 工具': ' · {count} tool(s)',
  '{count} 工具': '{count} tool(s)',
  '{count} 个工具': '{count} tool(s)',
  '{count} 个会话共用': 'shared by {count} session(s)',
  '（宿主没有给出原因）': '(the Host gave no reason)',
  '宿主 MCP 读取失败': 'Could not read MCP from the Host',
  'skills 服务未就绪': 'skills service not ready',
  '宿主 skills 服务未就绪，技能面已降级': 'The Host skills service is not ready; the skills pane is degraded',
  '未取到 remote.skillsManager（{reason}）。技能面不可用，MCP 面不受影响。':
    'remote.skillsManager is unavailable ({reason}). The skills pane is unusable; the MCP pane is unaffected.',
  '原因未知': 'reason unknown',
  '排查': 'Troubleshoot',
  '检查宿主是否挂载并启用了 @deepseek-ai/dsh-skill': 'Check that the Host mounts and enables @deepseek-ai/dsh-skill',
  'MCP 配置读取失败': 'Could not read the MCP configuration',
  '加载失败': 'Loading failed',
  // —— 作用域与项目 ——
  '全局': 'Global',
  '全局（当前 profile）': 'Global (current profile)',
  '全局配置': 'Global configuration',
  '宿主管辖 · 只读': 'Host-managed · read-only',
  '宿主的 MCP 管理器（只读）': 'The host MCP manager (read-only)',
  '宿主侧决定': 'Decided by the host',
  '宿主管辖': 'Host-managed',
  '由 DSH 的 MCP 管理器管辖': 'Managed by the DSH MCP manager',
  '此 MCP 由 DSH 的 MCP 管理器管辖（profile / 其它插件 / 设置页）。本面板只读：连接、启停与配置请在宿主侧修改；这里只显示它的状态与工具数。': 'This MCP server is managed by the DSH MCP manager (profile / another plugin / Settings). This panel is read-only: change its connection, enablement, and configuration on the host side; only its status and tool count are shown here.',
  '宿主侧配置（本面板不可见）': 'Configured on the host side (not visible here)',
  '宿主管辖，只读': 'Host-managed, read-only',
  '由 DSH 的 MCP 管理器管辖，本面板只读': 'Managed by the DSH MCP manager; this panel is read-only',
  '宿主配置': 'Host configuration',
  // —— 宿主管辖 MCP 的结构化 code / 状态文案（host-mcp-servers.js 只传 code + 原始 detail）——
  '同名宿主管辖': 'Also host-managed',
  '另有一个同名的宿主管辖 MCP 服务器，由 DSH 的 MCP 管理器挂载。本面板这一行可正常编辑；要改宿主管辖的那条，请到宿主侧（profile / 其它插件 / 设置页）。': 'There is also a host-managed MCP server with the same name, mounted by the DSH MCP manager. This panel can edit your row normally; to change the host-managed one, use the host side (profile / another plugin / Settings).',
  '已移除但释放失败': 'Removed but release failed',
  '此服务器已从宿主配置中移除，但宿主未能确认清理完成；它只是残留记录，会在宿主完成清理或重启后消失。': 'This server was removed from the host configuration, but the host could not confirm cleanup. It is only a leftover record and will disappear after the host completes cleanup or restarts.',
  '读取宿主管辖的 MCP 清单失败': 'Could not read the host-managed MCP list',
  '宿主 mcpManager.list() 返回了无效结果': 'The host mcpManager.list() returned an invalid result',
  '该服务器由宿主的 MCP 管理器管辖，本面板只读，不读取它的工具定义': 'This server is managed by the host MCP manager; this panel is read-only and does not read its tool definitions',
  '缺少凭据': 'Missing credentials',
  'MCP 重连次数用尽，连接已放弃': 'MCP reconnect attempts exhausted; connection abandoned',
  '连接已断开（未启用自动重连）': 'Connection closed (automatic reconnect is disabled)',
  '上一代连接未确认关闭，已阻止替换': 'The previous connection generation was not confirmed closed; replacement was blocked',
  '插件激活失败': 'Plugin activation failed',
  '关闭未确认或本地清理失败': 'Close not confirmed or local cleanup failed',
  '项目配置': 'Project configuration',
  '选择左侧的一个 MCP': 'Select an MCP on the left',
  '这里会显示它的连接配置、已注册的工具，以及连接失败时的诊断。':
    'Its connection settings, registered tools, and connection-failure diagnostics appear here.',
  '选择左侧的一个技能': 'Select a skill on the left',
  '这里会显示它的位置与调用权限、SKILL.md 正文，以及遮蔽或校验失败时的诊断。':
    'Its location, invocation permissions, SKILL.md body, and any shadowing or validation diagnostics appear here.',
  '没有匹配的 MCP': 'No matching MCP',
  '没有全局 MCP': 'No global MCP',
  '没有匹配的全局 MCP': 'No matching global MCP',
  '没有发现技能。检查宿主是否挂载了 dsh-skill 内置插件。':
    'No skills found. Check that the Host mounts the dsh-skill built-in plugin.',
  '没有匹配的技能': 'No matching skills',
  '搜索 MCP…': 'Search MCP…',
  '搜索全局 MCP…': 'Search global MCP…',
  '搜索技能…': 'Search skills…',
  '搜索服务、用途或提供方…': 'Search services, purposes, or providers…',
  '搜索 skillhub.cn（回车）': 'Search skillhub.cn (press Enter)',
  '搜索 MCP 服务': 'Search MCP services',
  '搜索技能': 'Search skills',
  '按分类浏览': 'Browse by category',
  '按传输过滤': 'Filter by transport',
  '按状态过滤': 'Filter by status',
  '排序方式': 'Sort order',
  '全部传输': 'All transports',
  '全部状态': 'All statuses',
  // —— MCP 列表操作 ——
  '添加 MCP': 'Add MCP',
  '添加项目 MCP': 'Add project MCP',
  '编辑 MCP': 'Edit MCP',
  '导入 MCP': 'Import MCP',
  '导入 MCP（{scope}）': 'Import MCP ({scope})',
  '导出项目 MCP': 'Export project MCP',
  '{chars} 字符': '{chars} chars',
  '重新读取最近日志': 'Reload recent logs',
  '查看最近日志': 'Show recent logs',
  '没有采集到日志': 'No log records captured',
  '最新的在最前（宿主只保留最近 12 条）': 'Newest first (the host keeps the last 12 records)',
  '读取日志失败': 'Failed to read logs',
  '没有可写入的技能位置': 'No writable skill location',
  '从本机选择技能文件（.md 或压缩包）导入到当前落点': 'Pick a skill file (.md or an archive) from this machine and import it into the current destination',
  '选择要导入的技能文件': 'Choose a skill file to import',
  '导入本机技能': 'Import local skill',
  '引用未归还：refs {refs} > 会话 {sessions}': 'Reference leaked: refs {refs} > sessions {sessions}',
  '连接是旧配置建的（写盘后重载未完成）': 'Connection was created from an older config (reload after write has not finished)',
  '读不出当前配置：{reason}': 'Cannot read the current config: {reason}',
  '作用域故障：{reason}': 'Scope failure: {reason}',
  '同名条目多条：{names}': 'Multiple entries share the same name: {names}',
  '{name}  refs {refs} / 会话 {sessions}': '{name}  refs {refs} / sessions {sessions}',
  '读取连接诊断失败': 'Failed to read connection diagnostics',
  '每条项目共享连接的引用与配置状态（排障用）': 'Refs and config state of each project shared connection (for troubleshooting)',
  '收起连接诊断': 'Hide connection diagnostics',
  '没有活动的项目连接': 'No active project connections',
  '连接诊断': 'Connection diagnostics',
  '导出全局 MCP': 'Export global MCP',
  '导出全局': 'Export global',
  '导出全局层的 MCP 配置（JSON，可备份或迁移）。注意：面板添加过的条目已是实际值，可能含明文凭据': 'Export the global-layer MCP config (JSON, for backup or migration). Note: entries added through the panel are already resolved values, so they may contain plaintext credentials',
  '这是全局层的完整配置。⚠️ 字面写入的凭据会原样出现在这里，请按密钥对待。!!js 表达式保留源码；展示和导出不会把它求值为实际值。': 'This is the full global configuration. ⚠️ Literal credentials appear here verbatim; treat this as a secret. !!js expressions retain their source, and display/export does not evaluate them.',
  '格式与 .dsh/mcp.json 一致：可以放进目标工作区的 .dsh/mcp.json，或用「导入 MCP」粘贴回来（粘贴到全局层就是同名更新）。全局层没有 exclude（那是项目屏蔽全局 MCP 的字段）。': 'Same format as .dsh/mcp.json: drop it into a target workspace\'s .dsh/mcp.json, or paste it back through "Import MCP" (pasting into the global layer updates by name). The global layer has no exclude (that field means "this project hides these global MCPs").',
  '复制项目 MCP': 'Copy project MCP',
  '复制项目 MCP 到另一个工作区': 'Copy project MCP to another workspace',
  '导出': 'Export',
  '复制到…': 'Copy to…',
  '排序 MCP': 'Sort MCP',
  '排序技能': 'Sort skills',
  '更多操作': 'More actions',
  '刷新列表': 'Refresh list',
  '重连': 'Reconnect',
  '重连本项目共享连接（拆掉旧连接并按当前配置重建，不影响其他会话）':
    'Reconnect this project’s shared connection (tear down the old one and rebuild from the current config; other sessions are unaffected)',
  '导出本项目的 MCP 配置（JSON，可备份、跨机器迁移或分享）':
    'Export this project’s MCP configuration (JSON — back up, migrate across machines, or share)',
  '把本项目的 MCP 复制到另一个已注册的工作区':
    'Copy this project’s MCP into another registered workspace',

  // —— 第二批：由面板其余文案补全（见 README 的开发说明）——
  'npx 或 C:\\path\\to\\bin.exe': "npx or C:\\path\\to\\bin.exe",
  '.dsh/skills': ".dsh/skills",
  '.agents/skills': ".agents/skills",
  '项目 {name} · {detail}': "Project {name} · {detail}",
  'Filesystem · 本地文件读写': "Filesystem · Local file read/write",
  'Memory · 知识图谱记忆': "Memory · Knowledge graph memory",
  'Sequential Thinking · 分步推理': "Sequential Thinking · Step-by-step reasoning",
  'Time · 时区时间工具（需 uvx）': "Time · Time zone & time tools (requires uvx)",
  'Git · 版本控制（需 uvx）': "Git · Version control (requires uvx)",
  '目标工作区当前有 {count} 个 MCP': "Target workspace currently has {count} MCP servers",
  '新增：{names}': "Added: {names}",
  '、': ", ",
  // 裸拼接的中文标点也走词典：英文排版用 ASCII（': ' 带尾随空格；括号走 '（{name}）' 整句）。
  '：': ": ",
  '覆盖同名：{names}': "Overwrite same name: {names}",
  '跳过同名（保留目标原配置）：{names}': "Skip same name (keep target config): {names}",
  '没有要写入的条目': "No entries to write",
  '{total} 个服务 · {on} 启用{suffix}': "{total} servers · {on} enabled{suffix}",
  ' · {count} 失败': " · {count} failed",
  '{total} 个技能 · {on} 已启用{suffix}': "{total} skills · {on} enabled{suffix}",
  ' · {count} 已停用': " · {count} disabled",
  '：已启用': ": Enabled",
  '：已禁用': ": Disabled",
  '禁用': "Disable",
  '来自其他配置层，只读': "From another config layer, read-only",
  '已屏蔽：': "Blocked: ",
  '可见：': "Visible: ",
  '已在此项目屏蔽，点击恢复可见': "Blocked in this project, click to restore visibility",
  '在此项目可见，点击屏蔽': "Visible in this project, click to block",
  '已屏蔽': "Blocked",
  '复制 {label}': "Copy {label}",
  '隐藏 {label}': "Hide {label}",
  '显示 {label}': "Show {label}",
  '显示/隐藏 {label}': "Show/hide {label}",
  '此 MCP 由全局配置提供。要改它的连接配置，请切到「全局」标签页；在这里只能决定它对本项目是否可见。': "This MCP is provided by the global config. To change its connection settings, switch to the \"Global\" tab; here you can only decide whether it is visible to this project.",
  '以下项目也定义了同名 serverName：{names}。DSH 0.1.5 起各注册作用域可独立使用同名；更早的版本按全进程唯一判定，同名会导致其中一份启动失败。': "The following projects also define an MCP with the same serverName: {names}. Since DSH 0.1.5, each registration scope can use the same name independently; earlier versions required process-wide uniqueness, so a duplicate name caused one of them to fail to start.",
  '工具命名与其他 serverName 前缀重叠，无法可靠判断归属；请避免在 serverName 中使用双下划线。': "Tool names overlap with the prefixes of other serverNames, so ownership cannot be determined reliably; avoid using double underscores in serverName.",
  'serverName 同名冲突': "Duplicate serverName",
  '已在此项目屏蔽': "Blocked in this project",
  '在此项目可见': "Visible in this project",
  '来自 mcp-client 最近日志': "From recent mcp-client logs",
  '连接信息': "Connection info",
  '传输': "Transport",
  '命令': "Command",
  '参数': "Args",
  '工作目录': "Working directory",
  '是': "Yes",
  '配置来源': "Config source",
  '{base}，另有 {count} 条同名条目由其他配置层提供（{ids}）': "{base}, plus {count} other same-named entries from another config layer ({ids})",
  '同一 serverName 在 loader 里还有 {count} 条条目，由其他配置层提供（{items}）。mcp-client 在连接期按作用域判重，同名条目里只有一条能连上；本面板只能编辑/移除属于当前 profile 的那条。': "The same serverName also exists as {count} more loader entries owned by other config layers ({items}). mcp-client rejects duplicates per registration scope at connect time, so only one of them can connect; this panel can only edit/remove the entry owned by the current profile.",
  '（已禁用）': " (disabled)",
  '项目配置 .dsh/mcp.json（可编辑，本项目会话共享一份连接）': "Project config .dsh/mcp.json (editable, sessions in this project share one connection)",
  '当前 Web profile（可编辑）': "Current Web profile (editable)",
  '其他 bundle / Agent（只读）': "Other bundles / Agents (read-only)",
  '调用超时': "Invocation timeout",
  '启动失败策略': "Startup failure policy",
  '阻止插件启动': "Block plugin startup",
  '记录错误并继续': "Log error and continue",
  '自动重连': "Auto-reconnect",
  '{min}–{max} ms，最多 {attempts} 次': "{min}–{max} ms, up to {attempts} attempts",
  '环境变量': "Env vars",
  '环境变量 {name}': "Env var {name}",
  '工具（{count}）': "Tools ({count})",
  '工具归属存在命名歧义': "Tool ownership is ambiguous",
  '尚无会话持有该项目连接，或连接尚未就绪': "No session holds a connection for this project yet, or the connection is not ready",
  '暂无工具': "No tools yet",
  '未检测到配置层冲突或工具归属歧义。': "No config layer conflicts or tool ownership ambiguity detected.",
  '请填写 MCP 名称': "Please enter an MCP name",
  '隐藏原值：': "Hide original value: ",
  '显示原值：': "Show original value: ",
  '从预设模板快速填充（可选，命令需本机 npx/uvx）': "Quick-fill from a preset template (optional, command requires local npx/uvx)",
  '选择预设模板': "Select preset template",
  '— 选择预设 —': "— Select preset —",
  'MCP 名称（唯一标识，不可改）': "MCP name (unique ID, cannot be changed)",
  '传输类型': "Transport type",
  'HTTP（远程）': "HTTP (remote)",
  'stdio（本地进程）': "stdio (local process)",
  '参数（每行一个，原样传给进程）': "Args (one per line, passed to the process as-is)",
  '工作目录 cwd（可选）': "Working directory cwd (optional)",
  'Headers（可选）': "Headers (optional)",
  '环境变量（可选，值写 !!js process.env.KEY 引用密钥）': "Env vars (optional, use !!js process.env.KEY as the value to reference a secret)",
  'Bearer … 或 !!js process.env.KEY': "Bearer … or !!js process.env.KEY",
  '删除此项': "Delete this entry",
  '删除 {name}': "Delete {name}",
  '配置项': "Config entries",
  '+ 添加': "+ Add",
  '运行策略': "Runtime policy",
  '工具调用超时（毫秒）': "Tool invocation timeout (ms)",
  '首次连接失败时阻止插件启动': "Block plugin startup on initial connection failure",
  '不支持的配置值': "Unsupported configuration value",
  '全局配置（在此只读）': "Global configuration (read-only here)",
  '项目配置 .dsh/mcp.json（当前面板只读）': "Project .dsh/mcp.json (read-only in this panel)",
  '当前 Web profile（当前面板只读）': "Current Web profile (read-only in this panel)",
  '请选择新的布尔值': "Choose the new boolean value",
  '请为字段 {field} 提供新值，或恢复保留原值': "Provide a new value for {field}, or preserve the original value again",
  '数字字段必须填写有效数字': "Numeric fields require valid numbers",
  '表达式（原值已隐藏）': "Expression (original value hidden)",
  '表达式配置（未求值）': "Expression configuration (not evaluated)",
  '此配置只读，不能在这里保存': "This configuration is read-only and cannot be saved here",
  '无法识别传输类型，不能安全编辑': "The transport type is not recognized; editing is unsafe",
  '部分配置值不受当前面板支持，请在源配置中修正': "Some values are unsupported by this panel; correct them in the source configuration",
  '配置值缺少可编辑的类型信息，请刷新后重试': "Configuration values lack editable type information; refresh and try again",
  '字段 {field} 使用表达式，展示时不求值；保留时不改原文': "Field {field} uses an expression; displaying does not evaluate it, and preserving keeps its source unchanged",
  '字段 {field} 的值不受当前面板支持': "The value of field {field} is unsupported by this panel",
  '保留现有表达式：{field}': "Preserve the existing expression: {field}",
  '此字段保留原值；取消保留后按下方新值替换': "This field preserves its original value; uncheck to replace it with the new value below",
  '否': "No",
  // —— ToolSearch 延迟加载 ——
  // 主按钮（过滤器行那一颗）：ToolSearch 上线时只加了中文——英文界面下**主按钮显示中文**，
  // 而当时 parity 只覆盖表驱动标签，调用点上的字面量没人核对。新增词条必须同时过
  // test/client-i18n.test.mjs 的"调用点 parity"（它同时守缺英文与死词条两个方向）。
  '全部延迟': "Defer all",
  '取消全部延迟': "Undefer all",
  '延迟': "Deferred",
  // 行内单台开关（组级默认，两种状态都渲染、都可点）
  '全量': "Resident",
  '该服务器不属于本插件的配置，延迟开关要回到它自己的作用域里改': "This server is not configured by this plugin; switch deferral where it is configured",
  '整台默认按需：模型通过工具搜索按需加载。点击把整台设为全量常驻。': "This server defaults to on-demand tool search. Click to make the whole server fully resident.",
  '整台默认常驻：工具每轮都在上下文里。点击把整台切到按需加载。': "This server defaults to fully resident. Click to make the whole server load on demand.",
  '（另有 {count} 个工具在「工具」页单独设置，仍按那里生效）': " ({count} tool(s) are overridden on the Tools page and still follow that setting)",
  '{count} 个工具在「工具」页被单独设置，仍按那里生效': "{count} tool(s) are overridden on the Tools page and still follow that setting",
  '{count} 单独设置': "{count} overridden",
  'ToolSearch 总开关生效中（所有工具常驻），服务器级开关不生效': "The ToolSearch master switch is on (all tools resident); the server-level switch has no effect",
  'ToolSearch 总开关（DSH_MCP_TOOL_SEARCH=off）生效中：所有工具常驻，本页设置暂不生效；关掉开关后设置会恢复。': "The ToolSearch master switch (DSH_MCP_TOOL_SEARCH=off) is active: all tools are resident and settings here have no effect until it is turned off; your settings are kept.",
  '当前整体方案为「全部常驻」（配置里写的），服务器级开关不生效': "The overall plan is All resident (set in the config); the server-level switch has no effect",
  '已把 {name} 的默认加载方式设为延迟': "{name} now defaults to on-demand",
  '已把 {name} 的默认加载方式设为全量': "{name} now defaults to fully resident",
  '已把全部 MCP 的默认加载方式设为延迟': "All MCP servers now default to on-demand",
  '已把全部 MCP 的默认加载方式设为全量': "All MCP servers now default to fully resident",
  // 详情页摘要：这里显示逐工具的**实际**分布，与芯片的组级默认分开。
  // ⚠️ 这个键在下面「统一工具加载策略」那一段也出现过（"Loading mode"）——对象字面量里
  // 重复键会**静默**取后一个，而 i18n 用例看不到（它只比对键集合）。同一个中文原文只能有
  // 一条译文，所以收在这里写一次：读的时候一律是 "Loading mode"。
  '加载方式': "Loading mode",
  '按需加载（{count} 个工具可通过工具搜索加载）': "On demand ({count} tool(s) can load via tool search)",
  '全量常驻（{count} 个工具每轮都在上下文里）': "Fully resident ({count} tool(s) in context every turn)",
  '混合（{total} 个中 {resident} 个常驻 / {deferred} 个按需）{extra}': "Mixed ({resident} resident / {deferred} on demand out of {total}){extra}",
  '；{count} 个工具在「工具」页单独设置': "; {count} tool(s) overridden on the Tools page",
  '整台设为延迟（尚无工具）': "Server defaults to on-demand (no tools yet)",
  '整台设为全量（尚无工具）': "Server defaults to fully resident (no tools yet)",
  '加载方式（延迟 / 全量）在服务器列表的芯片与「工具」页里改；这里只管连接与超时。': "Loading (deferred / resident) is set from the chip in the server list and the Tools page; this form only covers connection and timeouts.",
  // 批量按钮的 title：它写的是每台服务器的组级默认，不是逐工具策略。
  '把当前 Web profile 的所有 MCP 的默认加载方式设为延迟（{count} 个）：模型通过工具搜索按需加载；「工具」页的单独设置仍生效': "Make all {count} MCP servers in the current Web profile default to on-demand: the model loads them via tool search; per-tool overrides on the Tools page still apply",
  '把当前 Web profile 的所有 MCP 的默认加载方式设为全量（{count} 个）；「工具」页的单独设置仍生效': "Make all {count} MCP servers in the current Web profile default to fully resident; per-tool overrides on the Tools page still apply",
  '把该项目的所有 MCP 的默认加载方式设为延迟（{count} 个）：模型通过工具搜索按需加载；「工具」页的单独设置仍生效': "Make all {count} MCP servers in this project default to on-demand: the model loads them via tool search; per-tool overrides on the Tools page still apply",
  '把该项目的所有 MCP 的默认加载方式设为全量（{count} 个）；「工具」页的单独设置仍生效': "Make all {count} MCP servers in this project default to fully resident; per-tool overrides on the Tools page still apply",
  // —— 工具页 v2：按服务器分组 + 三态（跟随/常驻/按需） ——
  '跟随服务器': "Follow the server",
  '跟随全局': "Follow global",
  '宿主默认': "Host default",
  '（未单独设置）': " (not set separately)",
  '整台：{value}{follow}': "Server default: {value}{follow}",
  '整台默认在 MCP 列表的芯片上改；这里只显示结果': "The server default is changed by the chip on the MCP list; this only shows the result",
  '整体方案为「全部常驻」（配置里写的）：本页的逐工具设置会保留，但此刻不生效。': "The overall plan is All resident (set in the config): per-tool settings here are kept but have no effect right now.",
  '{source}（{value}）': "{source} ({value})",
  '不单独设置这个工具：使用上一级的决定（当前：{value}）': "Leave this tool unset: use the parent decision (currently: {value})",
  '不跟随上一级设置': "Does not follow the parent setting",
  '单独设置': "Overridden",
  '有覆盖': "Overridden",
  // —— 工具页 v3：自定义分组 + 批量（DESIGN §16/§18）——
  '我的分组': "My groups",
  '未分组': "Ungrouped",
  '+ 新建分组': "+ New group",
  '新建分组': "New group",
  '重命名分组': "Rename group",
  '重命名': "Rename",
  '删除分组': "Delete group",
  '删除': "Delete",
  '确定': "OK",
  '分组名称': "Group name",
  '例如：表格工具': "For example: spreadsheet tools",
  '组名不能为空': "The group name cannot be empty",
  '组名已存在': "That group name already exists",
  '分组是全局的；切到「全局」作用域里改': "Groups are global; switch to the Global scope to change them",
  '分组操作': "Group actions",
  '整组加载方式': "Group loading mode",
  '跟随宿主默认': "Follow the host default",
  '跟随': "Follow",
  '跟随分组「{name}」': "Follow group \u201c{name}\u201d",
  '不单独设置这个分组：成员跟随宿主默认': "Leave this group unset: members follow the host default",
  '把选中的 {count} 个加进来': "Add the {count} selected",
  '加入选中的 {count} 个': "Add the {count} selected",
  '还没有工具：勾选上面的工具后点「加入分组」': "No tools yet: select tools above, then choose Add to group",
  '{count} 个在自定义分组里': "{count} in custom groups",
  '这些工具已归入自定义分组，去「我的分组」里管理': "These tools live in custom groups; manage them under My groups",
  '{count} 个工具将回到「未分组」并跟随宿主默认；它们自己的逐工具设置不受影响。': "{count} tools will return to Ungrouped and follow the host default; their per-tool settings are untouched.",
  '批量设置': "Bulk settings",
  '匹配 {count} 个': "{count} matching",
  '已选 {count} 个 · 共匹配 {total} 个': "{count} selected \u00b7 {total} matching",
  '设为常驻': "Set resident",
  '设为按需': "Set on demand",
  '存为分组': "Save as group",
  '撤销这一步': "Undo this step",
  '清空选择': "Clear selection",
  '加入分组': "Add to group",
  '加入分组…': "Add to group\u2026",
  '新建分组…': "New group\u2026",
  '选择 {name}': "Select {name}",
  '选择这一组的全部工具': "Select every tool in this group",
  '没有可设置的工具。': "No tools to configure.",
  '没有匹配的工具': "No matching tools",
  '其他工具': "Other tools",

  '只看 {name}': "Showing {name} only",
  '只看这台': "Only this server",
  '显示全部': "Show all",
  '未归属': "Unassigned",
  '全部常驻': "All resident",
  '全部按需': "All on demand",
  '{resident} 常驻 / {deferred} 按需': "{resident} resident / {deferred} on demand",
  '{policy} · {count} 个单独设置': "{policy} · {count} overridden",
  '搜索设置': "Search settings",
  '搜索设置是全局配置；切到「全局」作用域里改。': "Search settings are global; switch to the Global scope to change them.",
  '作用域': "Scope",
  '更多作用域（{count}）': 'More scopes ({count})',
  // —— 工具页的分区/分类（内置按用途分组）——
  '类型': "Type",
  '按类型筛选': "Filter by type",
  '内置': "Built-in",
  '其他': "Other",
  'MCP 服务器': "MCP servers",
  '内置工具（按用途）': "Built-in tools (by purpose)",
  '其他插件与未识别': "Other plugins and unrecognised",
  '文件': "Files",
  '命令与终端': "Commands and terminals",
  '桌面操作': "Desktop control",
  '网络': "Web",
  'MCP 资源': "MCP resources",
  '任务与后台': "Tasks and background jobs",
  '子代理与团队': "Subagents and teams",
  '消息': "Messages",
  '技能与交互': "Skills and interaction",
  '定时': "Schedules",
  '代码与工作区': "Code and workspace",
  '宿主与插件': "Host and plugins",
  '其他内置': "Other built-ins",
  '按宿主已知工具名归类，实际来源以当前部署为准。': "Built-in tools are grouped by known host tool names; the actual source depends on the current deployment.",
  '按服务器 / 用途分组': "Grouped by server / purpose",

  '在工具页管理': "Manage on the Tools page",
  '加载方式（整台默认与逐工具）在「工具」页按服务器分组管理；这里显示已注册的工具与参数。': "Loading (server default and per tool) is managed by server groups on the Tools page; this view shows registered tools and their parameters.",
  // —— C2：延迟加载参数表单 ——
  // —— 统一工具加载策略（表驱动文案走 localized()，这里只收 t() 的调用点）——
  '工具': "Tools",
  // '加载方式' 已在上面的详情页摘要里登记（同一原文只能一条译文），这里不再重复。

  '放弃修改': "Discard changes",
  '保存已完成，但重新读取失败：{error}': "Saved, but reloading failed: {error}",
  '已保存工具加载策略': "Tool loading policy saved",
  '目录上限': "Catalog limit",
  '目录上限需要一个正整数': "The catalog limit needs a positive whole number.",
  // —— 工具加载页（第三个能力面）——
  '工具加载': "Tool loading",

  '可设置': "Configurable",
  '常驻': "Resident",
  '按需': "On demand",
  '每轮都在上下文里': "In context every turn",
  '搜索命中后加载': "Loaded after a search hit",
  '受保护': "Protected",
  '已改 {count} 项': "{count} changed",
  '已改 {count} 项 + 参数': "{count} changed + settings",
  '参数已修改': "Settings changed",
  '未保存，保存后下一次请求生效': "Unsaved; applies to the next request after saving",

  '目录默认全部列出，只有工具特别多时才需要设上限。': "The catalog lists all tools by default; cap it only when there are very many.",
  '参数已保存': "Settings saved",
  '最多字符数': "Maximum characters",
  '按名称或用途搜索': "Search by name or purpose",
  '按加载策略筛选': "Filter by loading policy",
  '没有匹配的工具。': "No matching tools.",
  '正在读取…': "Loading…",
  '默认': "Default",
  '断开后自动重连': "Auto-reconnect after disconnect",
  '首次延迟 ms': "Initial delay ms",
  '最大延迟 ms': "Max delay ms",
  '最大尝试次数': "Max attempts",
  '读取 MCP 目录失败': "Failed to read MCP directory",
  '移除失败：{name}': "Remove failed: {name}",
  '已移除 {names}': "Removed {names}",
  '安装 MCP 失败': "Failed to install MCP",
  '已配置': "Configured",
  '需密钥': "Needs secret",
  '需连接信息': "Needs connection info",
  '免密钥': "No secret needed",
  '全局已装': "Installed globally",
  '需填参数': "Needs args",
  '安装后需编辑，替换 {names}': "Edit after install, replace {names}",
  '密钥：{names}': "Secrets: {names}",
  '连接：{names}': "Connections: {names}",
  '已写入{scope}': "Written to {scope}",
  '本项目配置': "This project's config",
  '需先填参数': "Parameters required first",
  '全局已装 · 可加一份项目副本': "Installed globally · you can add a project copy",
  '可直接安装': "Ready to install",
  '打开官方文档': "Open official docs",
  'MCP 发现市场': "MCP discovery marketplace",
  '安装到': "Install to",
  '安装到哪个作用域': "Which scope to install to",
  '内置 MCP 目录': "Built-in MCP catalog",
  '正在读取目录…': "Reading catalog…",
  '{total} 个服务 · 已配置 {installed} 个 · 装入{scope}': "{total} services · {installed} configured · installing to {scope}",
  '本项目 {name}': "This project {name}",
  '未配置优先': "Unconfigured first",
  '只要免密钥': "Keyless only",
  '显示 {visible} / {total}': "Showing {visible} / {total}",
  '读取目录失败': "Failed to read catalog",
  '移除失败': "Failed to remove",
  '安装失败': "Failed to install",
  '没有匹配的服务，换个关键词或分类试试': "No matching services — try another keyword or category",
  '目录是空的': "The catalog is empty",
  '收录 ≠ 背书。': "Listing ≠ endorsement.",
  '内置目录只保证「命令与协议形态已核对」，不审查服务端行为。装上之前请确认来源可信——尤其是需要密钥或连接信息的那些。': "The built-in catalog only guarantees that the command and protocol shape have been verified; it does not audit server behavior. Before installing, make sure the source is trustworthy — especially for those that need keys or connection details.",
  '读取本机客户端配置失败': "Failed to read local client config",
  '这条配置里没有可导入的 MCP': "No importable MCP in this config",
  '预览失败': "Preview failed",
  'JSON 解析失败': "JSON parse failed",
  '导入失败': "Import failed",
  '替换会删除{scope}': "Replacing will delete {scope}",
  '该项目': "this project",
  '当前 Web profile': "Current Web profile",
  '{warning}中未出现在 JSON 里的 MCP。确认继续？': "MCP in {warning} that do not appear in the JSON. Continue anyway?",
  '{warning}中未出现在这份来源里的 MCP。确认继续？': "MCP in {warning} that do not appear in this source. Continue anyway?",
  '无': "None",
  '更新：{names}': "Update: {names}",
  '移除：{names}': "Remove: {names}",
  '提示：{warning}': "Note: {warning}",
  '项目级': "Project-level",
  '没检测到这个项目的项目级 MCP 配置（.mcp.json / .codex/config.toml / .pi/mcp.json / opencode.json 等），可在下面手动粘贴': "No project-level MCP config detected for this project (.mcp.json / .codex/config.toml / .pi/mcp.json / opencode.json, etc.) — you can paste it manually below",
  '没检测到本机客户端的全局 MCP 配置（~/.claude.json / ~/.codex/config.toml / ~/.config/opencode/opencode.json 等），可在下面手动粘贴': "No global MCP config detected for local clients (~/.claude.json / ~/.codex/config.toml / ~/.config/opencode/opencode.json, etc.) — you can paste it manually below",
  '导入 MCP{scope}': "Import MCP {scope}",
  '（{name}）': " ({name})",
  '从本机客户端导入{layer}配置（只读，不修改它们的文件）': "Import {layer} config from local clients (read-only, their files are not modified)",
  '正在扫描本机客户端配置…': "Scanning local client configs…",
  '{count} 个 MCP：{names}': "{count} MCP: {names}",
  '没有可导入的 MCP': "No importable MCP",
  '含需掩码字段：{names}（导入后在详情页可用眼睛查看）': "Contains fields to mask: {names} (after importing, view them on the details page with the eye icon)",
  '环境变量未设置：{names}（导入后该处会得到空值）': "Environment variables not set: {names} (after importing, those will be empty)",
  '{count} 条提示，导入时逐条列出': "{count} notes, listed one by one during import",
  '或粘贴 JSON：支持 Claude/Cursor/Cline/Roo 的 mcpServers、VS Code 的 servers，以及单个 MCP 对象': "Or paste JSON: supports Claude/Cursor/Cline/Roo mcpServers, VS Code servers, and a single MCP object",
  '合并（同名更新）': "Merge (update by name)",
  '替换该项目': "Replace this project",
  '替换当前 Profile': "Replace current profile",
  '取消选择来源': "Clear selected source",
  '导入中…': "Importing…",
  '确认从来源导入': "Confirm import from source",
  '解析中…': "Parsing…",
  '预览': "Preview",
  '确认导入': "Confirm import",
  '解析并预览': "Parse and preview",
  '导出失败': "Export failed",
  '已开始下载 {filename}': "Download started: {filename}",
  '下载失败：{error}（可改用「复制 JSON」）': "Download failed: {error} (you can use \"Copy JSON\" instead)",
  '导出项目 MCP{scope}': "Export project MCP {scope}",
  '正在读取项目配置…': "Reading project config…",
  '共 {count} 个 MCP{suffix}': "{count} MCP total{suffix}",
  '，含 exclude（{names}）': ", including exclude ({names})",
  '这是完整配置：字面写死的凭据（URL 里的 token、字面 header / env 值）会原样出现在这里，请按密钥对待。用 ${VAR} 引用的位置保持引用写法，不会被解析成明文。': "This is the complete config: hardcoded credentials (tokens in URLs, literal header / env values) appear here verbatim, so treat them as secrets. Places that reference ${VAR} keep the reference form and are not resolved to plaintext.",
  '格式与 .dsh/mcp.json 一致：可以直接放进目标工作区的 .dsh/mcp.json，或用「导入 MCP」粘贴回来（粘贴只读取 mcpServers，exclude 需要手动设）。': "The format matches .dsh/mcp.json: you can drop it straight into the target workspace's .dsh/mcp.json, or paste it back via \"Import MCP\" (pasting only reads mcpServers; exclude must be set manually).",
  '无法预览目标工作区': "Cannot preview the target workspace",
  '源：{source}。复制在宿主内完成，配置与凭据不会经过浏览器。': "Source: {source}. Copying happens inside the Host; config and credentials never pass through the browser.",
  '目标工作区': "Target workspace",
  '选择目标工作区…': "Select target workspace…",
  '{name}（{count} 个 MCP）{suffix}': "{name} ({count} MCP){suffix}",
  ' · 配置无效': " · invalid config",
  '没有其他已注册的工作区：先在 DSH 里打开另一个项目，它会出现在顶部标签页里。': "No other registered workspaces: open another project in DSH first and it will appear in the top tabs.",
  '要复制的 MCP（{selected}/{total}）': "MCP to copy ({selected}/{total})",
  '全不选': "Deselect all",
  '全选': "Select all",
  '目标已有同名条目时按下方选择处理': "When the target already has an entry with the same name, apply the choice below",
  '跳过目标同名': "Skip same-name in target",
  '覆盖目标同名': "Overwrite same-name in target",
  '写入结果预览': "Write result preview",
  '正在读取目标工作区配置…': "Reading target workspace config…",
  '选择已变化，正在按当前选择重算…': "Selection changed, recalculating for the current selection…",
  '等预览算出当前选择的结果': "Wait for the preview to compute the current selection",
  '复制中…': "Copying…",
  '已刷新项目 MCP，共 {count} 个': "Project MCP refreshed, {count} total",
  '已刷新，共 {count} 个 MCP': "Refreshed, {count} MCP total",
  '{method} 成功': "{method} succeeded",
  '{method} 失败': "{method} failed",
  '已启用 ': "Enabled ",
  '已禁用 ': "Disabled ",
  '已重连 {name}': "Reconnected {name}",
  '已请求重连 {name}': "Reconnect requested for {name}",
  '确认移除 MCP「{name}」？将从{scope}中删除。': "Remove MCP \"{name}\"? It will be deleted from {scope}.",
  '当前 Web profile 配置': "Current Web profile config",
  '已屏蔽 {name}，对运行中的会话立即生效': "Blocked {name}, effective immediately for running sessions",
  '已取消屏蔽 {name}，对运行中的会话立即生效': "Unblocked {name}, effective immediately for running sessions",
  '该 MCP 来自其他配置层，配置只读，无法查看具体值': "This MCP comes from another config layer; its config is read-only, so specific values can't be viewed",
  '读取配置失败': "Failed to read config",
  '已保存 {name}': "Saved {name}",
  '已添加 {name}': "Added {name}",
  '保存失败': "Save failed",
  '添加失败': "Add failed",
  '已导入 MCP': "MCP imported",
  '已安装所选 MCP': "Selected MCP installed",
  '已复制': "Copied",
  '调用失败': "Invocation failed",
  '（配置无效：{error}）': "(Invalid config: {error})",
  '技能服务未连接': "Skill service not connected",
  '{count} 个项目 MCP 未能挂载到会话': "{count} project MCPs could not be mounted to the session",
  '。首个原因：{reason}　点开对应条目查看每一条的具体错误。': ". First reason: {reason} Click the corresponding entry to see the specific error for each one.",
  '　本项目当前有 {count} 个会话在运行。': " This project currently has {count} running sessions.",
  '{count} 个项目 MCP 的工具无法隔离（会出现在所有项目的会话里）': "Tools of {count} project MCPs can't be isolated (they will appear in sessions of all projects)",
  '屏蔽未能写入会话作用域': "Blocking could not be written to session scope",
  '正在升级到 v{version}…': "Upgrading to v{version}…",
  '已升级到 v{version}，重启宿主后生效': "Upgraded to v{version}; takes effect after the Host restarts",
  '升级失败：{text}': "Upgrade failed: {text}",
  '本地链接安装，无法一键升级{suffix}': "Local link install, one-click upgrade unavailable{suffix}",
  '（当前 v{version}）': "(current v{version})",
  '新版本 v{version} 可用': "New version v{version} available",
  '宿主代码在进程内执行，不重启等于没升级。': "Host code runs in-process, so not restarting is the same as not upgrading.",
  '升级由官方 pluginManager 执行，装完需要重启宿主。': "The upgrade is performed by the official pluginManager; the Host must be restarted afterwards.",
  '升级由官方 pluginManager 执行，装完需要重启宿主': "The upgrade is performed by the official pluginManager; the Host must be restarted afterwards",
  '升级': "Upgrade",
  '看这次改了什么': "See what changed",
  '查看更新方式': "View update method",
  '本版本内不再提示': "Don't show again in this version",
  '写入当前 Web profile 的 MCP 配置，所有项目共享': "Write MCP config to the current Web profile, shared by all projects",
  '{path}（.dsh/mcp.json，只对该项目的会话生效）': "{path} (.dsh/mcp.json, effective only for this project's sessions)",
  '还没有项目 MCP。点上方「添加项目 MCP」，或去「发现市场」安装。': "No project MCP yet. Use \"Add project MCP\" above, or install one from \"Discover marketplace\".",
  '共享的全局 MCP': "Shared global MCP",
  '项目 MCP': "Project MCP",
  '此项目还没有 MCP': "This project has no MCP yet",
  'MCP 来源': "MCP source",
  '全局共享': "Shared global",
  '搜索参数需要正整数': "Search settings must be positive whole numbers",
  '已显示 {shown} / 共 {total} 条': "Showing {shown} of {total}",
  '正在连接 skills 服务…': "Connecting to the skills service…",
  '{visible}/{total} 可见': "{visible}/{total} visible",
  '新版本与当前 DSH 不兼容，未升级。': "The new version is incompatible with the current DSH; not upgraded.",
  '该包没有声明组合包，不能作为插件安装。': "This package does not declare a bundle package, so it cannot be installed as a plugin.",
  '版本号不合法，未升级。': "Invalid version number; not upgraded.",
  '无法确定要升级哪个包，未升级。': "Cannot determine which package to upgrade; not upgraded.",
  '在 profile 里找不到这个插件，未升级。': "This plugin was not found in the profile; not upgraded.",
  '宿主正在停止，未升级；请重启后再试。': "The Host is stopping; not upgraded. Please restart and try again.",
  '该包正在被使用，未升级。': "This package is in use; not upgraded.",
  '构建授权已过期，未升级；请重试。': "Build authorization has expired; not upgraded. Please try again.",
  '当前 profile 由应用托管，不允许在这里改动。': "The current profile is managed by the application and cannot be modified here.",
  '这一项无法被单独改动（随 DSH 提供）。': "This item cannot be modified individually (it ships with DSH).",
  '错误码 {code}': "Error code {code}",
  'pnpm 退出码 {code}': "pnpm exit code {code}",
  '升级失败（{bits}）：': "Upgrade failed ({bits}):",
  '，': ", ",
  '升级失败：': "Upgrade failed:",
  '升级失败（{bits}）。': "Upgrade failed ({bits}).",
  '升级失败。': "Upgrade failed.",
  '本次更新内容': "What's in this update",
  'v{version} 的更新': "What's new in v{version}",
  '这些变化你可能想知道': "These changes may be of interest",
  '知道了': "Got it",
  '已让位给另一个 MCP 管理插件': "Yielded to another MCP management plugin",
  '检测到 {name} 已挂载，本面板不再注册入口，以免两个面板互相遮挡、同时改写同一份配置。': "Detected that {name} is already mounted, so this panel no longer registers an entry, to avoid the two panels covering each other and both rewriting the same config.",
  '另一个 MCP 管理插件': "Another MCP management plugin",
  '卸载其中一个后重启 DSH 即可恢复。': "Uninstall one of them and restart DSH to restore.",
  '旧机制停用': "Legacy mechanism disabled",
  '已停用': "Disabled",
  '模型不会自动调用它': "The model will not invoke it automatically",
  '模型不用': "Not model-invocable",
  '你不能用 /名字 手动调用它': "You cannot invoke it manually with /name",
  '不可手调': "Not user-invocable",
  '模型只会收到「{scope}」那一份': "The model will only receive the \"{scope}\" copy",
  '被遮蔽': "Shadowed",
  '另有 {names}': "Plus {names}",
  '同名 {count} 份': "{count} with the same name",
  '：已停用': ": disabled",
  '内置技能只读': "Built-in skills are read-only",
  '面板没能定位这条技能的目录（技能目录可能是符号链接），因此读不到它的调用权限——文件本身可能是好的': "The panel could not locate this skill's directory (the skill directory may be a symlink), so its invocation permissions could not be read — the file itself may be fine",
  'SKILL.md 的 frontmatter 读不出来（宿主会跳过这条技能），无法判断它的调用权限': "The SKILL.md frontmatter cannot be read (the Host will skip this skill), so its invocation permissions cannot be determined",
  '（加载中…）': "(Loading…)",
  '读取失败': "Read failed",
  '宿主未返回原因': "Host returned no reason",
  '（无正文）': "(No body)",
  '内置只读': "Built-in, read-only",
  '已启用': "Enabled",
  '模型可调用': "Model-invocable",
  '模型不可调用': "Not model-invocable",
  '调用权限未知': "Invocation permission unknown",
  '用户不可调用': "Not user-invocable",
  '这是旧版启停机制（改名成 .disabled）留下的条目；恢复后请用新的停用方式': "This entry was left behind by the old enable/disable mechanism (renaming to .disabled); after restoring it, use the new way to disable it",
  '旧机制残留': "Legacy mechanism leftover",
  '删除技能': "Delete skill",
  '技能属性': "Skill properties",
  '（未报告）': "(Not reported)",
  '旧机制停用（SKILL.md.disabled）——点「启用」把它改回来': "Disabled by the old mechanism (SKILL.md.disabled) — click \"Enable\" to change it back",
  '已停用（disable-model-invocation: true + user-invocable: false）': "Disabled (disable-model-invocation: true + user-invocable: false)",
  '未知（读不到这个文件）': "Unknown (cannot read this file)",
  '模型自动调用': "Model auto-invocation",
  '{name}：允许模型自动调用': "{name}: allow model auto-invocation",
  '写入 SKILL.md 的 disable-model-invocation。宿主用文件监听盯技能根，改动约 0.25 秒就生效（实测中位数 246ms），不必重启': "Writes disable-model-invocation in SKILL.md. The Host watches the skill root with a file watcher, so changes take effect in about 0.25 seconds (measured median 246ms) — no restart needed",
  '允许': "Allow",
  '禁止': "Forbid",
  '未知': "Unknown",
  '用户可调用': "User-invocable",
  '{name}：允许用户手动调用': "{name}: allow manual user invocation",
  '写入 SKILL.md 的 user-invocable：关掉后你就不能用 /名字 手动调用它（模型仍可自动调用）。与上面那个一起关掉就是「已停用」': "Writes user-invocable in SKILL.md: turning it off means you can no longer invoke it manually with /name (the model can still auto-invoke it). Turning it off together with the one above makes it \"Disabled\"",
  '同名遮蔽': "Same-name shadowing",
  '实际生效': "Actually in effect",
  '来自 {scope}，模型只会收到那一份；本行是另一个作用域里的副本。': "Comes from {scope}; the model only receives that one. This row is the copy in another scope.",
  '未检测到跨作用域同名遮蔽，本份已进入模型目录。': "No cross-scope same-name shadowing detected; this copy is in the model catalog.",
  '安装 {name}': "Install {name}",
  '上游未提供许可信息': "Upstream provided no license information",
  '上游页面': "Upstream page",
  '外部源（skillhub.cn）': "External source (skillhub.cn)",
  '本插件未核验': "Not verified by this plugin",
  '只做来源披露，不做许可判定、不做安全审查': "Source disclosure only; no license determination and no security review",
  '发布方': "Publisher",
  '已认证{suffix}': "Verified{suffix}",
  '：{name}': ": {name}",
  '未提供认证信息': "No verification information provided",
  '安全扫描': "Security scan",
  '上游未提供扫描结论': "Upstream provided no scan conclusion",
  '运行前提': "Requirements",
  '需要 API Key': "API Key required",
  '不需要 API Key': "No API Key required",
  '它会带来什么': "What it brings",
  '进入模型上下文': "Enters the model context",
  '技能正文会作为指令注入会话': "The skill body is injected into the session as instructions",
  '可执行片段': "Executable content",
  '上游未提供清单，本插件未核验：正文可能引用 scripts/ 等可执行文件': "Upstream provided no manifest and this plugin did not verify it: the body may reference executables such as scripts/",
  '含 scripts/ 目录': "Contains a scripts/ directory",
  '无 scripts/ 目录': "No scripts/ directory",
  '工具权限': "Tool permissions",
  '上游未提供，本插件未核验': "Not provided by upstream, not verified by this plugin",
  '未声明': "Undeclared",
  '　安装时创建': " Created at install time",
  '没有可写入的技能目录': "No writable skill directory",
  '宿主报告的作用域都是只读的（例如只有内置技能）。装不了任何位置——先确认 DSH 的用户级技能目录存在且可写。': "Every scope reported by the Host is read-only (for example, only built-in skills). Nothing can be installed anywhere — first make sure the DSH user-level skill directory exists and is writable.",
  '我知道这是外部来源、本插件未做核验，愿意自行承担安装后的风险。': "I understand this is an external source that this plugin has not verified, and I accept the risk of installing it.",
  '先勾选上面的确认': "Check the confirmation above first",
  '确认并安装': "Confirm and install",
  '未知发布者': "Unknown publisher",
  '下载 {count}': "Download {count}",
  '（上游未提供说明）': "(No description provided by upstream)",
  '已认证': "Verified",
  '需 API Key': "API Key required",
  '本地已有同名技能': "A skill with the same name already exists locally",
  '来自 skillhub.cn': "From skillhub.cn",
  '在 skillhub.cn 上查看': "View on skillhub.cn",
  '搜索失败': "Search failed",
  '确认删除技能「{name}」？{target}会从磁盘移除，不可撤销。': "Delete skill \"{name}\"? {target} will be removed from disk and cannot be undone.",
  '整个目录（含 scripts/references）': "The entire directory (including scripts/references)",
  '该文件': "That file",
  '技能面板': "Skills panel",
  '技能发现市场': "Skill discovery marketplace",
  'skillhub.cn（外部源）': "skillhub.cn (external source)",
  '正在搜索…': "Searching…",
  '已显示 {shown} / 共 {total} 条 · 装入{scope}': "Showing {shown} of {total} · Install into {scope}",
  '当前宿主进程还没有外部源接口': "The current Host process does not yet have the external source interface",
  '面板已更新，但这个正在运行的宿主进程是在更新之前启动的，所以它不认识 skillHubSearch。重启宿主（dsh 进程）后即可使用。': "The panel has been updated, but this running Host process was started before the update, so it does not recognize skillHubSearch. Restart the Host (the dsh process) to use it.",
  '连接 skillhub.cn 失败': "Failed to connect to skillhub.cn",
  '没有匹配的外部技能。': "No matching external skills.",
  '加载更多失败': "Failed to load more",
  '加载更多': "Load more",
  '外部源，本插件未核验。': "External source, not verified by this plugin.",
  'skillhub.cn 上的技能由任何人发布，条目里没有许可信息；安装前会把上游给的发布方认证与安全扫描结论摆出来，但那不等于本插件的审查结论。收录 ≠ 背书。': "Skills on skillhub.cn are published by anyone, and listings carry no license information; before installation, the publisher verification and security scan conclusions provided by upstream are shown, but those are not this plugin's own review conclusions. Listed ≠ endorsed.",
  'MCP 市场服务未连接（面板仍可用）': "MCP marketplace service not connected (the panel still works)",
  '技能服务未连接（需要宿主挂载 dsh-skill）': "Skill service not connected (requires the Host to mount dsh-skill)",

  // —— 上下文观测面 ——
  // 键全部是**中文原文**：t() 的查表口径就是"原文字符串 → 译文"，不引入 key 常量，
  // 这样漏翻时界面上仍是能读的中文，而不是一个 `context.used` 占位符。
  '上下文': "Context",
  '上下文读取失败': "Failed to read the context",
  '已用上下文': "Context used",
  '提示词缓存': "Prompt cache",
  '新增 {fresh}': "{fresh} new",
  // 这三条经 CONTEXT_KIND_LABELS / CONTEXT_KINDS 两张表到达（渲染点 t(CONTEXT_KIND_LABELS[kind])）。
  // 源码扫描看不见 `t(表[键])`，所以它们必须同时登记进 client-i18n 的可达集，
  // 否则会被判成"死词条"——那是扫描器的视角盲区，不是词条真的没人用。
  '工具结果': "Tool results",
  '工具定义': "Tool definitions",
  '会话内容': "Conversation",
  '附件': "Attachments",
  '构成视图': "Composition view",
  '块图': "Blocks",
  '网格': "Grid",
  '没有可画的内容': "Nothing to draw",
  '最近的工具搜索': "Recent tool searches",
  '关键词': "Keyword",
  '剩余空间': "Free space",
  '系统提示词': "System prompt",
  '接近上限': "Near the limit",
  '偏高': "Elevated",
  '健康': "Healthy",
  // '未知' 已在上面登记过（--mcp-mut 那一段），同一原文只留一条。
  '正在读取上下文…': "Reading the context…",
  '还没有可排布的上下文内容': "No context content to lay out yet",
  '这一类还没有内容': "Nothing in this category yet",
  '未知会话': "Unknown session",
  '会话': "Session",
  '命中': "cached",
  '整场 {percent}': "Session-wide {percent}",
  '{label}：{size} {unit}': "{label}: {size} {unit}",
  '第 {turn} 轮：{size} token（缓存命中 {cache}）': "Turn {turn}: {size} tokens ({cache} cached)",
  '第 {turn} 轮': "Turn {turn}",
  // ⚠️ 不要给 'token' 建条目：中英同形，词典里放一条"译文与原文相同"的键会被
  // client-i18n 的死键检查判成无效条目（它守的正是"这条译了等于没译"）。
  // 单位里的 token 由渲染处直接用字面量，只有中文的「字符」才需要翻译。
  '字符': "characters",
  '已用上下文 {percent}': "Context used {percent}",

  // —— 工具页的目录体检卡（默认收起的那一行）——
  '目录': "Catalog",
  '{names} 的工具按需搜索': "Tools from {names} are searched on demand",
  ' 等 {count} 台': " and {count} total",
  '{chars} 字符／轮': "{chars} chars / turn",
  '截掉 {count} 个': "{count} cut",
  '截掉的只能靠关键词碰运气；到「工具」页把「目录上限」调大就能全部列出。': "Cut tools can only be guessed by keyword. Raise \"Catalog limit\" on the Tools tab to list them all.",
  // 块图列内的短名：窄列（四十来像素）放得下两个汉字。「图例/筛选器/明细」仍用全名。
  // 「工具」这条在上面（能力层页签）已经有了，不再重复登记。
  '系统': "System",
  '剩余': "Free",

  '现在没有会话在运行': "No session is running",
  '还没有会话发出过请求': "No session has sent a request yet",
  '跑起来之后，这里会显示每个会话占用了多少上下文。': "Once sessions are running, this shows how much context each one uses.",

  '{count} 个会话正在运行': "{count} sessions running",
  '← 全部会话': "← All sessions",
  '生成中': "generating",
  '还没有数据': "No data yet",
  ' · {count} 次请求': " · {count} request(s)",




  // —— 上下文面：全部用"人话"，不用内部名词（目录预算 / 延迟服务器 / token-meter / 遍历）
  '已用 {percent} · 还剩 {free}': "{percent} used · {free} left",
  ' · 大约还能发 {count} 条': " · about {count} more message(s) fit",
  '上下文被谁占着': "What is holding the context",
  '每格 {size}，共 {count} 格': "{size} per cell, {count} cells",
  '工具数': "Tools",
  '占上下文': "Context share",
  '搜索次数': "Searches",
  '按名 {byName} · 关键词 {byKeyword}': "{byName} by name · {byKeyword} by keyword",
  // 明细行的副标题：宿主只给 count，措辞在这里——所以英文界面不会漏出「3 条消息」。
  '其余 {count} 项': "{count} more",
  '未知工具': "Unknown tool",
  '{count} 条消息': "{count} messages",
  '{count} 轮': "{count} turns",
  '{count} 个工具的 schema': "{count} tool schemas",
  '读取失败，正在重试': "Read failed, retrying",
  '明细': "Details",
  '按分类筛选': "Filter by category",
  '每轮用掉多少': "How much each turn used",
  // 趋势标题行的两个绝对量：只说"峰值"与"最新"，不放"约"字——它们就是宿主报的原值。
  '峰值 {peak} · 最新 {latest}': "Peak {peak} · latest {latest}",
  '按名': "By name",
  '（空）': "(empty)",
  '这是上一轮的读数，本轮还在生成': "Numbers from the previous turn; this one is still generating",
  '这是最近一轮的读数': "Numbers from the latest turn",
  '{turns} 轮': "{turns} turn(s)",
  '更新中': "updating",
  '单次返回数': "Results per search",
  '模型搜一次最多拿回几个工具。调小可能漏掉要用的那个，调大每次多占一点上下文。默认 10。': "How many tools one search returns. Smaller may miss the one you need; larger costs a little context each time. Default 10.",
  '发现工具上限': "Discovered tool limit",
  '搜到过的工具会留在手边直接用。超了就先淘汰最久没用的。默认 20。': "Tools found by search stay on hand for direct use. Past the cap, the least recently used one is dropped. Default 20.",

  // —— 输出精简面（「精简」能力层）——
  '精简': "Slim",
  '输出精简': "Output Slim",
  '输出精简服务未连接': "Output Slim service not connected",
  '读取输出精简状态失败': "Failed to read Output Slim status",
  '读取输出精简配置失败': "Failed to read Output Slim settings",
  '读取输出精简统计失败': "Failed to read Output Slim statistics",
  '已刷新输出精简状态': "Refreshed Output Slim status",
  '保存输出精简配置失败': "Failed to save Output Slim settings",
  '{message} · 提示：{detail}': "{message} · Note: {detail}",
  '已切换为「{mode}」': "Switched to \"{mode}\"",
  '已启用过滤器 {name}': "Enabled filter {name}",
  '已关闭过滤器 {name}': "Disabled filter {name}",
  '已开启原文旁存与召回': "Enabled original output sidecar and recall",
  '已关闭原文旁存与召回': "Disabled original output sidecar and recall",
  '清空原文旁存失败': "Failed to clear sidecar cache",
  '已清空 {count} 条原文缓存': "Cleared {count} cached original output(s)",
  '零介入 · 零开销': "Zero interception · zero overhead",
  '试跑统计 · 不改输出': "Dry-run stats · output unchanged",
  '精简白名单 · 旁存原文': "Compact allowlist · keep originals",
  '默认状态，零介入、零额外工具定义开销。': "Default state: no interception and zero extra tool-schema overhead.",
  '仅记录（Shadow）': "Shadow only",
  '试跑匹配与精简并统计收益，不改动模型看到的输出。': "Run matching and compaction to measure savings without modifying what the model sees.",
  '精简白名单命令的输出，原文按需旁存并支持范围召回。': "Compact whitelisted command outputs, with optional session sidecar and targeted recall.",
  'Pytest 失败摘要': "Pytest failure summary",
  '保留全部失败节点名与精确计数，折叠冗长栈帧与通过进度；解析存疑自动回退原文。': "Keeps 100% of failed node IDs and exact counts while folding verbose tracebacks and progress; falls back to raw output if parsing is uncertain.",
  '测试运行器': "Test runners",
  'Git 版本控制': "Git",
  '类型与静态检查': "Types & linters",
  'Node 测试摘要': "Node test summary",
  '保留全部失败用例名、位置与断言要点，折叠通过列表与内部栈帧；计数不符自动回退原文。': "Preserves every failing test name, location, and assertion summary while folding passing lines and internal frames; falls back on count mismatch.",
  'Vitest 测试摘要': "Vitest test summary",
  '保留全部失败用例与文件/测试计数，折叠代码框与通过文件列表；未捕获错误自动回退原文。': "Preserves every failing test and file/test count while folding code frames and passing files; falls back when unhandled errors appear.",
  'Cargo 测试摘要': "Cargo test summary",
  '兼容 cargo test 与 cargo nextest，保留全部失败测试名与 panic 位置，折叠编译进度与通过用例；保留全部编译器告警。': "Supports both cargo test and cargo nextest; preserves every failing test name and panic location while folding build progress and passing tests, keeping all compiler warnings.",
  'Jest 测试摘要': "Jest test summary",
  '保留全部失败用例名、定位与断言要点，折叠通过套件与代码框；计数不符自动回退原文。': "Preserves every failing test name, location, and assertion while folding passing suites and code frames; falls back on count mismatch.",
  'Playwright / Mocha 摘要': "Playwright / Mocha summary",
  '覆盖 Playwright 与 Mocha 测试，保留全部失败用例与关键断言/超时线索，折叠通过列表与内部栈帧。': "Covers Playwright and Mocha tests; preserves every failing case and key assertion/timeout clues while folding passing lists and internal frames.",
  '.NET 测试摘要': ".NET test summary",
  '适用于 dotnet test，保留全部失败用例、错误说明与源码行号，折叠还原/编译与框架栈帧。': "Applies to dotnet test; preserves every failing test, error message, and source line while folding restore/build and framework stack frames.",
  'Maven / Gradle 测试摘要': "Maven / Gradle test summary",
  '仅精简 Maven Surefire 与 Gradle 结构化测试汇总及失败段，保留全部失败/错误项，绝不截断普通日志。': "Compacts only structured Maven Surefire and Gradle test summaries and failure sections, keeping every failure/error without truncating general logs.",
  'Go 测试摘要': "Go test summary",
  '保留全部失败包与用例诊断，折叠冗长的 RUN/PASS 进度行；构建失败自动回退原文。': "Preserves all failing packages and test diagnostics while folding verbose RUN/PASS lines; falls back on build failures.",
  'Git Diff 分层精简': "Tiered Git diff",
  '小 diff 原样放行；自动折叠 lockfile，保留全部变更路径、hunk 头与精确增删行数。': "Keeps small diffs untouched, folds lockfiles to one line, and preserves every changed path, hunk header, and exact +/- line counts.",
  'Git Log 提交摘要': "Git log summary",
  '保留每条提交哈希、日期、作者、主题与变更汇总，折叠正文与柱状图；带补丁参数自动放行。': "Preserves every commit hash, date, author, subject, and stat summary while folding bodies and diffstat bars; bypasses patch formats.",
  'Git Status 去套话': "Git status compact",
  '保留分支信息与全部暂存/未暂存/未跟踪路径，零截断，仅去除提示套话。': "Preserves branch info and every staged, unstaged, and untracked path without truncation, stripping only boilerplate hints.",
  'TypeScript 诊断摘要': "TypeScript diagnostics",
  '保留全部 file:line:col TS 错误码与说明，折叠彩色源码框；错误计数不符自动回退原文。': "Preserves every file:line:col TS error code and message while folding pretty code frames; falls back on count mismatch.",
  'ESLint 诊断摘要': "ESLint diagnostics",
  '保留全部行列、级别、规则名与说明，严格校验错误/告警总数，折叠排版空白与修复提示。': "Preserves every line:col, severity, rule ID, and message with exact problem/error/warning verification while stripping padding and fix hints.",
  'Ruff 诊断摘要': "Ruff diagnostics",
  '保留全部规则码与定位信息，折叠多行 ASCII 源码框与修复提示；计数不符自动回退原文。': "Preserves every rule code and location while folding multi-line ASCII code frames and fix hints; falls back on count mismatch.",
  'Cargo 编译检查摘要': "Cargo check diagnostics",
  '适用于 cargo check/clippy/build，保留全部 error/warning 与定位，折叠编译进度与源码框。': "Applies to cargo check/clippy/build; preserves every error/warning and location while folding build progress and code frames.",
  '包管理与构建': "Packages & builds",
  '容器与云原生': "Containers & cloud",
  '结构化数据': "Structured data",
  'Mypy / Pyright 类型诊断': "Mypy / Pyright diagnostics",
  '覆盖 mypy、pyright 与 basedpyright，保留全部错误/告警与定位，严格校验计数并折叠源码片段与说明。': "Covers mypy, pyright, and basedpyright; preserves every error/warning and location with exact count checks while folding snippets and notes.",
  'Biome / Oxlint 诊断': "Biome / Oxlint diagnostics",
  '覆盖 biome check/lint 与 oxlint，保留全部规则码、行列与消息，折叠盒绘代码框与修复提示。': "Covers biome check/lint and oxlint; preserves every rule ID, location, and message while folding box-drawn code frames and help hints.",
  'Go 静态检查与编译诊断': "Go lint & build diagnostics",
  '覆盖 golangci-lint、go vet 与 go build，保留全部 file:line:col 诊断与规则名，折叠代码片段。': "Covers golangci-lint, go vet, and go build; preserves every file:line:col diagnostic and linter name while folding code snippets.",
  'C/C++ 与 .NET 编译诊断': "C/C++ & .NET build diagnostics",
  '覆盖 dotnet build、gcc/clang、cmake 与 make，去重并保留全部 error/warning 与定位，折叠进度与下划线。': "Covers dotnet build, gcc/clang, cmake, and make; deduplicates and keeps every error/warning and location while folding progress and carets.",
  '包管理安装与审计摘要': "Package install & audit summary",
  '覆盖 npm/pnpm/yarn/bun/pip/uv 的 install/ci/sync/audit/outdated，去除下载进度条，保留全部告警、漏洞与版本表。': "Covers npm/pnpm/yarn/bun/pip/uv install/ci/sync/audit/outdated; strips download progress while preserving all warnings, vulnerabilities, and outdated tables.",
  '前端构建产物摘要': "Web bundler summary",
  '覆盖 vite、next、webpack 与 tsup 构建输出，折叠模块转换进度，保留全部产物包体积、路由与告警。': "Covers vite, next, webpack, and tsup builds; folds transform progress while keeping all bundle sizes, routes, and warnings.",
  'Docker 表格与构建摘要': "Docker tables & build summary",
  '覆盖 docker ps/images/compose ps/build，紧凑对齐全部行零丢列，折叠 BuildKit 缓存与传输进度。': "Covers docker ps/images/compose ps/build; compacts every row with zero dropped columns and folds BuildKit cache/transfer progress.",
  'Kubernetes / Helm 表格': "Kubernetes / Helm tables",
  '覆盖 kubectl get/events 与 helm list，紧凑对齐资源字段；展示空白会改变，启用后需要旁存原文才能逐字节恢复。': "Covers kubectl get/events and helm list with compact resource fields; display whitespace changes, so Active mode requires the original-output cache for byte-for-byte recovery.",
  'GitHub CLI 摘要': "GitHub CLI summary",
  '覆盖 gh pr/issue/run 的 list/view/checks，紧凑排版全部条目与元数据，自动放行 --json/--jq。': "Covers gh pr/issue/run list/view/checks; compacts every entry and metadata block while automatically bypassing --json/--jq.",
  'Terraform Plan 摘要': "Terraform plan summary",
  '去除刷新状态与套话说明，保留全部资源变更动作、Plan 汇总计数与告警/错误诊断。': "Strips state-refresh chatter and boilerplate while keeping every planned resource action, Plan summary count, and warning/error diagnostic.",
  'TOON 无损表格化（JSON / MCP）': "Lossless TOON tables (JSON / MCP)",
  '将纯文本 mcp__* 与非源码 Shell JSON 中的均匀对象数组转为严格可逆无损的 TOON 表格，保留图片块且不触碰文件读取。': "Converts uniform object arrays in text mcp__* and non-source shell JSON outputs into strictly reversible lossless TOON tables, preserving image blocks and never touching file reads.",
  '已启用分类「{category}」（{count} 项）': "Enabled category \"{category}\" ({count} filters)",
  '已关闭分类「{category}」': "Disabled category \"{category}\"",
  '搜索过滤器…': "Search filters…",
  '搜索过滤器': "Search filters",
  '已启用 {enabled} / {total}': "{enabled} / {total} enabled",
  '折叠全部': "Collapse all",
  '展开全部': "Expand all",
  '未找到匹配「{query}」的过滤器。': "No filters matched \"{query}\".",
  '一键切换分类 {category}': "Toggle category {category}",
  '点击关闭分类 {category}': "Click to disable category {category}",
  '点击启用分类 {category}': "Click to enable category {category}",
  '当前筛选显示 {shown} / {total} 项': "Showing {shown} / {total} matching filters",
  '累计节省 Token': "Tokens saved",
  '{bytes} · 平均缩减 {rate}': "{bytes} · Avg {rate} saved",
  '每日节省 Token（近 {days} 天）': "Daily tokens saved (last {days} days)",
  '实际节省': "Active saved",
  '影子预估': "Shadow est.",
  '今日 {today} · 峰值 {peak}': "Today {today} · Peak {peak}",
  '近 {days} 天每日节省 Token 柱状图': "Daily tokens saved bar chart for the last {days} days",
  '{date}：节省 {tokens} token（精简 {replaced} 次 · {bytes}）': "{date}: saved {tokens} tokens ({replaced} compacted · {bytes})",
  '{date}：影子预估可省 {tokens} token（命中 {shadow} 次）': "{date}: shadow est. {tokens} tokens ({shadow} matched)",
  '{date}：0 token': "{date}: 0 tokens",
  '今天 ({date})': "Today ({date})",
  '通用净化': "Generic cleanup",
  '通用终端净化（兜底）': "Generic terminal cleanup (fallback)",
  '兜底链式命令、管道、多行脚本与未枚举 CLI（保护文件读取和后台 job_output）；剥 ANSI、折叠进度条、合并重复行并折叠超长 base64。': "Fallback for chained commands, pipes, multiline scripts, and unlisted CLIs (protects file readers and background job_output); strips ANSI, collapses progress lines, dedups repeated lines, and elides long base64 blobs.",
  '已启用全部 {count} 个过滤器': "Enabled all {count} filters",
  '已关闭全部过滤器': "Disabled all filters",
  '当前尚未启用任何白名单过滤器：勾选下方过滤器后，仅记录模式才会开始统计试跑收益。': "No allowlisted filters are enabled yet: enable filters below so Shadow mode can start measuring dry-run savings.",
  '启用全部过滤器': "Enable all filters",
  '全部启用': "Enable all",
  '全部关闭': "Disable all",
  '召回率 {rate}': "Recall rate {rate}",
  '核心降级': "Core degraded",
  'WASM v{version} 就绪': "WASM v{version} ready",
  'WASM 就绪': "WASM ready",
  '核心未就绪': "Core not ready",
  '内置 Rust/WASM 核心的命令与结构化输出精简，无需安装外部 CLI。只在工具执行后精简输出，不改写原始命令。': "Built-in Rust/WASM command and structured-output compaction with no external CLI required. Compacts outputs only after tool execution without rewriting commands.",
  '输出精简状态不可用': "Output Slim status unavailable",
  'WASM 压缩核心已熔断降级': "WASM compaction core tripped to degraded mode",
  '命令输出已自动原样放行（{reason}）。': "Command outputs pass through unmodified ({reason}).",
  '命令输出已自动原样放行。': "Command outputs pass through unmodified.",
  '运行模式': "Mode",
  '已注册 output_recall': "output_recall registered",
  '未注册召回工具': "Recall tool not registered",
  '当前尚未启用任何白名单过滤器：请先在下方打开至少一项过滤器，才会开始精简并按需注册 output_recall。': "No whitelisted filter is enabled yet: switch on at least one filter below to start compacting and register output_recall on demand.",
  '过滤器白名单': "Filter whitelist",
  '作用工具：{tools}': "Tools: {tools}",
  '命中 {calls} · 精简 {replaced} · 影子 {shadow} · 节省 {saved}': "Matched {calls} · compacted {replaced} · shadow {shadow} · saved {saved}",
  '切换过滤器 {name}': "Toggle filter {name}",
  '点击关闭 {name}': "Click to disable {name}",
  '点击启用 {name}': "Click to enable {name}",
  '运行统计': "Runtime stats",
  '共观察 {count} 次调用': "{count} call(s) observed",
  '已精简': "Compacted",
  '影子命中 {count}': "{count} shadow hit(s)",
  '原样放行': "Passed through",
  '原文召回': "Recalled",
  '暂无调用统计': "No calls recorded yet",
  '回读命中': "Recall hit",
  '选区未命中': "Selector miss",
  '选区被拒绝': "Selector rejected",
  '数据未知': "Data unknown",
  '调用样本未知': "Call sample unknown",
  '回读成本数据未知': "Recall cost unknown",
  '当前版本尚未采样': "No samples for the current version yet",
  '旧版本记录 {count} 条，未并入当前统计': "{count} legacy record(s) are kept separate from current statistics",
  '当前记录缺少字段 {count} 条，相关指标已标记未知': "{count} current record(s) are missing fields; the affected metrics are marked unknown",
  '估算器：{items}': "Estimators: {items}",
  '按估算器分列：{items}': "Split by estimator: {items}",
  '主动 {tokens} token': "Active {tokens} tokens",
  '主动 Token 未知': "Active tokens unknown",
  '影子 {tokens} token': "Shadow {tokens} tokens",
  '影子 Token 未知': "Shadow tokens unknown",
  '调用类型：{items}': "Call types: {items}",
  '回读结果：{items}': "Recall outcomes: {items}",
  '审计写入：成功 {succeeded} · 失败 {failed}': "Audit writes: {succeeded} succeeded · {failed} failed",
  '{date}：未采样': "{date}: not sampled",
  '{date}：按估算器分列：{items}': "{date}: split by estimator: {items}",
  '{date}：Token 数据未知': "{date}: token data unknown",
  '本会话同输入评估': "Same-input evaluation for this session",
  '未开启': "Off",
  '已准备，将在当前会话下一次受支持调用时绑定（至 {time}）': "Armed; binds on the next supported call in the current session (until {time})",
  '评估中（至 {time}）· 已评估 {evaluated} · 未评估 {unevaluated} · 同输入差额 {bytes}': "Evaluating (until {time}) · evaluated {evaluated} · unevaluated {unevaluated} · same-input delta {bytes}",
  '评估已过期': "Evaluation expired",
  '评估推荐规则': "Evaluate recommended rules",
  '停止评估': "Stop evaluation",
  '启动本会话评估失败': "Failed to start this session evaluation",
  '停止本会话评估失败': "Failed to stop this session evaluation",
  '已启动本会话评估': "Session evaluation started",
  '已停止本会话评估': "Session evaluation stopped",
  '当前无法确认评估所属会话，评估详情已隐藏；普通统计仍可用。': "The evaluation session cannot be confirmed; evaluation details are hidden while regular statistics remain available.",
  '运行状态与保存设置不一致': "Runtime and saved settings differ",
  '当前实例仍按「{live}」执行，已保存设置为「{saved}」。请显式停用当前运行或同步已保存设置。': "This instance is still running in \"{live}\", while the saved setting is \"{saved}\". Explicitly disable the current runtime or sync the saved settings.",
  '当前实例的运行过滤器或召回设置与已保存设置不同。请显式同步已保存设置。': "This instance's runtime filters or recall settings differ from the saved settings. Explicitly sync the saved settings.",
  '停用当前运行': "Disable current runtime",
  '同步已保存设置': "Sync saved settings",
  '同步已保存设置失败': "Failed to sync saved settings",
  '已同步运行设置': "Runtime settings synced",
  '原文旁存与召回': "Sidecar cache & recall",
  '清空中…': "Clearing…",
  '清空旁存': "Clear cache",
  '允许按范围召回原文': "Allow targeted recall of original output",
  '精简前按会话把原文旁存到本地缓存，并按需注册 output_recall；关闭后不写旁存、不注册召回工具。': "Save original output per session before compacting and register output_recall on demand; when off, no sidecar is written and no recall tool is registered.",
  '当前缓存：{count} 条': "Cached: {count} item(s)",
  '占用空间：{used} / {limit}': "Used: {used} / {limit}",
  '保留 {hours} 小时': "TTL {hours}h",
  '单条上限 {size}': "Max entry {size}",
  '未知原因': "Unknown reason",
  '保护': "Protected",
  '拒绝': "Rejected",
  '可优化': "Optimizable",
  '未知': "Unknown",
  '推荐': "Recommended",
  '资格未知': "Admission unknown",
  '候选：{status}': "Candidate: {status}",
  '可评估': "Evaluable",
  '不可评估': "Not evaluable",
  '准入：{status}': "Admission: {status}",
  '主动模式：{status}': "Active mode: {status}",
  '保留原文': "Keep original",
  '操作：{operations}': "Operations: {operations}",
  '平台：{platforms}': "Platforms: {platforms}",
  '平台：{platforms}（当前 {current}）': "Platforms: {platforms} (current {current})",
  '当前平台：{current}': "Current platform: {current}",
  '验证版本：{version}': "Verified version: {version}",
  '当前宿主版本：{version}': "Current host version: {version}",
  '规则未获主动准入': "Rule lacks active admission",
  '文件读取保护': "File read protected",
  '命令语义不明确': "Ambiguous command",
  '复合命令或重定向': "Compound command or redirection",
  '远端执行宿主': "Remote execution host",
  '输出已截断': "Output truncated",
  '工具执行失败': "Tool execution failed",
  '二进制输出': "Binary output",
  '展示格式无法可靠还原': "Display format cannot be reconstructed reliably",
  '已关闭召回': "Recall disabled",
  '超出单条缓存上限': "Cache entry too large",
  '原文缓存容量不足': "Original-output cache capacity exceeded",
  '原文缓存容量未知': "Original-output cache capacity unknown",
  '无明显收益': "Insufficient savings",
  '显式格式要求': "Requested output format",
  '过滤器未启用': "Filter not enabled",
  '过滤器已在其他窗口更新，请刷新后重试': "Filters changed in another window. Refresh and retry.",
  '已添加可逆规则，运行模式不变': "Reversible rules added. Mode unchanged.",
  '已撤销本次添加': "Addition undone",
  '正在读取输出精简状态…': "Reading Output Slim status…",
  '审计读写异常 {count} 次，统计可能不完整': "{count} audit read/write error(s). Statistics may be incomplete.",
  '已验证的可逆规则': "Verified reversible rules",
  '合并搜索和文件清单的重复路径，保留完整内容。添加后可选择仅记录或启用。': "Group repeated paths in search results and file lists without losing content. Choose Shadow or Active after adding.",
  '添加可逆规则': "Add reversible rules",
  '撤销本次添加': "Undo addition",
  '已选择过滤器，请明确选择仅预估或启用。': "Filters selected. Explicitly choose Shadow or Active.",
  '仅预估': "Estimate only",
  '节省量按工具文本估算，约 4 字符/token。缩减率包含启用模式下的放行结果，回读另计。': "Savings are estimated from tool text at about 4 characters/token. The reduction rate includes passed-through results in Active mode. Recall is counted separately.",
  '实际减少字节': "Bytes actually reduced",
  '整体缩减 {rate} · 精简 {count} 次': "Overall reduction {rate} · {count} compacted",
  '尚无主动模式输入': "No Active-mode input yet",
  '影子预估减少字节': "Bytes predicted by Shadow",
  '相对影子输入 {rate} · 命中 {count} 次': "Of Shadow input {rate} · {count} hit(s)",
  '尚无影子模式输入': "No Shadow-mode input yet",
  '回读后净收益': "Net benefit after recall",
  '回读成本按返回文本和参数估算，不含工具定义与模型请求封装开销。': "Recall cost is estimated from returned text and serialized arguments; tool definitions and model request framing are excluded.",
  '回读后净减少 {bytes}': "Net reduction after recall {bytes}",
  '回读后净增加 {bytes}': "Net increase after recall {bytes}",
  '回读 {bytes} · 未命中 {count} 次': "Recall {bytes} · {count} miss(es)",
  '每日影子预估（近 {days} 天）': "Daily Shadow estimate (last {days} days)",
  '影子今日 {today} · 峰值 {peak}': "Shadow today {today} · peak {peak}",
  '近 {days} 天每日影子预估柱状图': "Daily Shadow estimate bar chart for the last {days} days",
  '暂无每日统计': "No daily statistics yet",
  '节省最多的规则': "Top saving rules",
  '{filter} · 减少 {bytes} · {count} 次': "{filter} · reduced {bytes} · {count} time(s)",
  '暂无规则贡献': "No rule contributions yet",
  '未处理输出': "Unprocessed output",
  '按放行字节排序': "Sorted by passed-through bytes",
  '保护放行 {count} 次 · {bytes}': "Protected pass-through: {count} · {bytes}",
  '暂无未处理输出': "No unprocessed output yet",
  '优化机会：{reason} · {bytes}': "Optimization opportunity: {reason} · {bytes}",
  '包含 spill 引用': "Contains a spill reference",
  '后台任务输出保护': "Background job output protected",
  '后台任务尚未结束': "Background job still running",
  '展示格式不可转换': "Display format is not transformable",
  '没有匹配的命令规则': "No matching command rule",
  '不满足安全格式': "Does not match a safe output shape",
  '路径匹配不唯一': "Path match is ambiguous",
  '提交哈希前缀不唯一': "Commit hash prefix is ambiguous",
  'JSON 不适用或未达阈值': "JSON is unsupported or below the savings threshold",
  '输出为空': "Output is empty",
  '原文缓存写入失败': "Failed to write the original-output cache",
  '精简设置已变更': "Compaction settings changed",
  '过滤结果未通过安全校验': "Filter output failed the safety check",
  '缺少可信会话标识': "Trusted session identifier is missing",
  '原文缓存格式无效': "Original-output cache record is invalid",
  '原文不可用': "Original output is unavailable",
  '原文已过期': "Original output has expired",
  '回读范围过大': "Recall range is too large",
  '输出超过精简上限': "Output exceeds the compaction limit",
  'WASM 核心异常': "WASM core error",
  '项目列表读取失败': "Could not load projects",
  '无法读取宿主工作区列表，项目级 MCP 和技能暂时不可用；全局配置仍可使用。请重试。': "The host workspace list could not be read, so project MCP and skills are temporarily unavailable. Global settings still work. Please retry.",
  '尚未登记项目': "No projects registered yet",
  '先在 DSH 中打开项目，再点刷新；已登记项目会显示在这里。': "Open a project in DSH, then refresh; registered projects will appear here.",
  '所选项目已不可用': "Selected project is unavailable",
  '所选项目不在当前已登记列表中。操作仍锁定在该项目，不会改投全局；请刷新或切回全局。': "The selected project is no longer registered. Actions remain scoped to that project and will not be redirected globally; refresh or switch back to Global.",
  '所选安装目标已不可用': "Selected install target is unavailable",
  '所选项目已不在已登记列表中。不会自动改为全局，请重新选择安装目标。': "The selected project is no longer registered. It will not automatically switch to Global; choose another install target.",
  '（共享配置）': " (shared config)",
  '与其他项目标题共享同一配置目录': " Shares the same config directory with another project title",
  '多个项目标题共享同一配置目录': "Multiple project titles share one config directory",
  '切换这些标题会读写同一份项目 MCP 和技能配置；复制目标已排除共享根。': "Switching between these titles reads and writes the same project MCP and skill configuration; the shared root is excluded from copy targets.",
  '评估候选组合': "Evaluation candidate set",
  '评估候选 {name}': "Evaluation candidate {name}",
  '已选 {count} 项：{names}': "Selected {count}: {names}",
  '已选 {count} 项': "Selected {count}",
  '自定义对比': "Custom comparison",
  '收起自定义对比': "Hide custom comparison",
  '请选择至少一项可评估规则。': "Select at least one evaluable rule.",
  '所选组合与当前运行态相同，请增删至少一项再评估。': "The selected set matches the current runtime state. Add or remove at least one rule before evaluating.",
  '将比较所选组合与当前运行态；评估不会修改保存配置或运行模式。': "Compares the selected set with the current runtime state; evaluation does not change saved settings or the runtime mode.",
  '当前可用操作：{operations}': "Available operations: {operations}",
  '未覆盖操作：{operations}': "Uncovered operations: {operations}",
  '无法确认当前设置快照，请刷新后重试': "Could not confirm the current settings snapshot. Refresh and retry.",
  '输出精简设置已在其他窗口更新，请刷新后同步或切换': "Output compaction settings changed in another window. Refresh, then explicitly sync or switch.",

}

/** EN_DICT 里有没有这条键（中文原文 → 英文译文的查表存在性判断）。 */
const dictHas = (key) => Object.prototype.hasOwnProperty.call(EN_DICT, key);

/**
 * 中文「词典」：恒等映射（键就是中文原文本身）。
 *
 * 为什么必须注册它：宿主按 **active → fallback 链** 查命名空间，而英文是每条链的
 * 终点（`LocaleRuntime.fallbackChain` 末尾强制追加 `FALLBACK_LOCALE='en'`，
 * 见 deepseek-harness 的 packages/client/locale）。只注册 en 那一份时，中文模式下
 * 链是 ['zh','en']：zh 未命中 → **落到 en 命中** → 整片面板变英文（真机事故：
 * DSH 设中文，面板除了走数据的分类标签全是英文）。平台的 register 契约也要求
 * 双语平衡（"every shipped locale is required"）——单语言注册双语命名空间是违规用法。
 * 中文这份恒等，正是「我们的中文就是原文本身」的诚实表达。
 */
const ZH_DICT = Object.fromEntries(Object.keys(EN_DICT).map((key) => [key, key]));

/**
 * 把一个中文字面量渲染成**当前语言**的文案。
 *
 * 唯一判据是 locale 服务报的 active 语言：
 *   · active === 'en' 且 EN_DICT 有这条 → 英文；
 *   · 其他一律返回中文原文。
 *
 * ⚠️ 这里**刻意不做**「EN_DICT 无条件兜底」。曾经写成「locale 服务不在时也出英文」，
 * 结果是测试里（以真 bundle 渲染但不装 locale 服务）全部文案变英文、28 个断言中文的
 * 用例集体失败——而那 28 个断言是对的：**没有 locale 服务 = 没有语言切换能力 = 原文**。
 * 英文不是默认值，它是被显式选中的语言；把英文当兜底等于替用户改了他的语言设置。
 *
 * @param {string} zh - 源码里的中文字面量（带 {占位符} 时用 vars 填充）。
 * @param {object} [vars] - 占位符取值；未提供的占位符原样留在文案里（便于发现漏填）。
 * @returns {string}
 */
let localeT = null;
/** 当前 active 语言是否为英文。由 apply 接线时更新（见文件末尾）。
 *  BCP 47 用连字符、部分宿主/老配置用下划线（en_US），两种分隔符都切。 */
let localeActive = null;
const localeIsEnglish = () => typeof localeActive === 'string' && localeActive.toLowerCase().split(/[-_]/)[0] === 'en';
// Note: the Host owns language selection; content's two-variant fallback is separate — see .agents/notes/implemented/2026-12-13-russian-localization-content-fallback.md
// Content has a two-variant contract (zh + English/original): an absent/unresolved active locale keeps the existing Chinese default.
const localeIsChinese = () => typeof localeActive !== 'string' || localeActive.toLowerCase().split(/[-_]/)[0] === 'zh';
/**
 * 送给**宿主**的语言标记（市场条目的文案用）。中文或语言服务未就绪时不传；
 * 其余已选语言都请求英文字段，作为中文目录条目的 source-language 版本。
 *
 * 为什么中文仍给 undefined 而不是 'zh'：宿主 `pickLocalized` 的默认分支就是中文优先，
 * 不传字段 = 走默认 = 与改前逐字节一致；无 locale 服务也继续保留这条默认语义。
 */
const contentLocale = () => (localeIsChinese() ? undefined : 'en');

/**
 * 从目录条目里取一条**随语言变**的文案（label / summary / access / vendor）。
 *
 * 目录是随插件发下来的静态数据，每条只有中文原文 + 可选的 `*En` 字段
 * （由 scripts/build-catalog.mjs 从英文副本生成）。所以这里不是 t() 那种「查词典」，
 * 而是「同一份数据里挑一种写法」。
 *
 * ⚠️ 中文（含 locale 服务缺席时的默认）返回**原字段**，与改前逐字节一致。
 * 非中文侧缺少英文副本就回落中文，绝不返回空串（宁可显示中文，也不要一张空卡片）。
 *
 * @param {object} item - MCP_CATALOG 的一项。
 * @param {string} field - 字段基名（label / summary / access / vendor）。
 * @returns {string}
 */
function pickCatalogText(item, field) {
  const zh = item?.[field]
  if (localeIsChinese()) return zh ?? '';
  const en = item?.[`${field}En`]
  return (typeof en === 'string' && en.trim() !== '') ? en : (zh ?? '');
}

function t(zh, vars) {
  let out = zh;
  // 宿主词典优先：它登记了这条就用它（语言包可以覆盖本 bundle 自带的译法）。
  if (localeT) {
    const hit = localeT(zh);
    // 语言包没登记这条键时 bind() 返回键本身——那不代表「翻译成中文」，
    // 而是「这条没翻」，此时才轮到自带表。
    if (typeof hit === 'string' && hit !== zh) out = hit;
  }
  // 自带表只在 active 明确是英文时生效。**不能**当成无条件兜底：
  // 没有 locale 服务 = 没有语言切换能力 = 原文（中文），英文必须是被显式选中的语言。
  if (out === zh && localeIsEnglish() && dictHas(zh)) out = EN_DICT[zh];
  if (vars === undefined) return out;
  return out.replace(/\{(\w+)\}/g, (whole, name) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole);
}

/**
 * 取一条**本地化内容值**的当前语言文本。DSH 的 LocalizedText 形状：
 * `string | { en, ...locale }`（见宿主 `@deepseek-ai/dsh-package-manifest`，
 * 它配 resolveText 的回落链解析包文案）。内容只有中文与英文/发布方原文两种：中文或
 * 未解析的 active locale 取 zh，其余已选择语言取 en；没有语言服务仍保持原文。UI 词典走 t()，规则独立。
 *
 * 使用者是**数据**（whats-new 的条目），不是界面文案：那些走 t() + namespace 字典。
 * @param {string|{zh?:string,en?:string}|undefined} value - 本地化内容值。
 * @returns {string}
 */
function localized(value) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  return localeIsChinese() ? (value.zh ?? value.en ?? '') : (value.en ?? value.zh ?? '');
}

// ── 当前语言版本：让 effect 依赖能感知语言切换 ──────────────────────────────
// 组件渲染时直接读 localeActive 就够了（宿主每个 outlet 在语言切换时都会重渲染），
// 但 **effect 依赖不行**：切语言不会改变任何 props/state，依赖里没有它，
// 「按语言重新拉取」这类 effect 就不会跑（真机表现：切英文后技能市场的描述与
// 分类名停在中文，要等下次搜索/重挂才变）。所以给语言一个版本号 store，
// readActive 在语言真变时 bump，组件用 useLocaleVersion() 把它列进依赖。
function createLocaleVersion() {
  let version = 0;
  const listeners = new Set();
  return {
    get: () => version,
    bump: () => {
      version += 1;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
const localeVersion = createLocaleVersion();
const useLocaleVersion = () => {
  const [version, setVersion] = useState(localeVersion.get());
  useEffect(() => localeVersion.subscribe(() => setVersion(localeVersion.get())), []);
  return version;
};

/** 文案层是否已接上线（探到服务且 register/bind 成功）。 */
let localeWired = false;

/**
 * 把面板的词典接到宿主的 locale 服务上。探不到服务就原样返回 false（调用方决定
 * 是否挂等待）。任何异常都按「没接上」处理——翻译层接不上不得挡住面板（fail-open），
 * 退化成中文原文。
 *
 * 注册**中、英、俄三份**词典（见 ZH_DICT 的注释：只注册 en 会让中文模式整片变英文，
 * 因为宿主把英文设为每条回落链的终点）。
 * @param {object} ctx - 插件 apply 的 cordis 上下文（或 `ctx.inject` 给出的作用域）。
 * @returns {boolean} 是否接上了。
 */
function wireLocale(ctx) {
  try {
    const locale = typeof ctx?.get === 'function' ? ctx.get('locale') : null;
    if (!locale || typeof locale.register !== 'function' || typeof locale.bind !== 'function') return false;
    // Host 已拥有 ru 语言定义（fallback=en）；本插件只注册 namespace 字典，不能重复 addLanguage。
    // ctx.effect 保证插件卸载时词典随之注销（否则 HMR 重载会因 (ns, locale) 重复占用而抛错）。
    // 清理回调同时复位模块级接线状态：localeWired 不复位时，同页 HMR 重载后
    // `wireLocaleWhenAvailable` 会误以为已接线而不再重新绑定；localeT / localeActive 不复位
    // 则残留旧词典绑定与旧语言快照（模块级变量跨 reload 存活）。
    ctx.effect(() => {
      const disposeDictionary = locale.register(LOCALE_NS, { zh: ZH_DICT, en: EN_DICT, ru: RU_DICT });
      return () => {
        try {
          if (typeof disposeDictionary === 'function') disposeDictionary();
        } finally {
          localeWired = false;
          localeT = null;
          localeActive = null;
        }
      };
    }, 'dsh-toolbox-ui: dictionaries');
    // bind 的返回值必须验一次：宿主若返回非函数，下面每次渲染调 localeT(zh) 都会抛，
    // 而整段接线在 try 里——异常会被 catch 吞掉、面板无声退化。这里挡在接线处，
    // 坏 bind 按「没有语言包」处理（退回自带表/中文原文），不留定时炸弹。
    const bound = locale.bind(LOCALE_NS);
    localeT = typeof bound === 'function' ? bound : null;
    // 记录 active 语言。用订阅而不是只读一次：用户在设置里切语言时不能要求重开面板。
    // getLocale() 缺失（老宿主）时不订阅，active 保持 null → t() 恒等回中文，
    // 面板在该宿主上就是纯中文——这是没有语言服务时唯一诚实的表现。
    if (typeof locale.getLocale === 'function' && typeof locale.subscribe === 'function') {
      const readActive = () => {
        const next = locale.getLocale()?.active ?? null;
        // 只在语言**真变**时 bump：宿主每次发布（含我们自己注册词典）都会通知订阅者，
        // 无脑 bump 会让市场的 effect 白拉一遍。
        if (next === localeActive) return;
        localeActive = next;
        localeVersion.bump();
      };
      readActive();
      ctx.effect(() => locale.subscribe(readActive), 'dsh-toolbox-ui: locale subscription');
    }
    localeWired = true;
    return true;
  } catch {
    // 刻意吞掉：翻译层接不上不得挡住面板（fail-open），退化成中文原文。
    localeT = null;
    localeActive = null;
    return false;
  }
}

/**
 * apply 时 locale 服务还没 provide（桌面壳给它挂了原生桥，它的 apply 要先 await）时的**唯一**
 * 补接路径：用 cordis 自己的 `ctx.inject` 等那个服务，绝不在 React 里重试。
 *
 * 为什么不能在组件挂载时补接（2026-12-14 实测教训）：`locale.register` 会 publish 一次
 * 语言快照 → 宿主 `ShortcutRegistry.refreshLabels` → 快捷键目录 store 置值 → 每个 outlet 的
 * `useLocaleRevision` 订阅者 `forceStoreRerender`。在**提交阶段**（被动 effect 挂载）里做这件事，
 * 就是往 React 的嵌套更新计数器上记一笔；0.3 的启动期本来就有上百次语言注册（每个插件的
 * namespace 各一次），再叠上几笔就可能越过 50 次上限，报出一个与现场毫无关系的
 * `[client-store] subscriber failed: React error #185`。宿主的 fanout 我们改不了，
 * 但我们**不能**在提交阶段往里加笔——补接必须走生命周期。
 * @param {object} ctx - 插件 apply 的 cordis 上下文。
 * @returns {boolean} 是否挂上了等待（已接上或宿主不支持 inject 时返回 false）。
 */
function wireLocaleWhenAvailable(ctx) {
  if (localeWired) return false;
  if (typeof ctx?.inject !== 'function') return false;
  ctx.inject(['locale'], (scope) => {
    if (localeWired) return;
    wireLocale(scope);
  });
  return true;
}

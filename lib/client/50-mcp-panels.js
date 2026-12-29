// ── 列表底栏：统计与排序（纯函数）──────────────────────────────────────
//
// 为什么不写在组件里：这些推导（「几个启用」「几个失败」「排序后第一条是谁」）正是最容易
// 算错的部分，而组件内部的闭包在 node 里跑不起来，只能靠钉源码文本——那种测试证明不了
// 数字对不对。抽到模块作用域后可以直接以普通函数调用。
//
// 数字只统计**当前已取到的那一批行**（当前作用域），不跨作用域求和：外壳拿不到跨作用域的
// 全量（见 ABILITY_TABS 那边的注释），编一个总数比不显示更糟。

function countRows(rows, predicate) {
  let n = 0;
  for (const row of Array.isArray(rows) ? rows : []) if (predicate(row)) n += 1;
  return n;
}

// 宿主侧结构化 code → 词典中文源文。宿主不再下发中文默认文案（B5）：
//   · hostMcpServers 的 host.error.code / row.lastErrorCode
//   · index.js status() 的 toolListReasonCode
// 表是**数据**（键是 code，值是词典键），t() 只在渲染时求值；这些表驱动的 t(值)
// 在 client-i18n 的源码扫描里看不见，已显式登记进可达集（HOST_MCP_CODE_LABELS）。
const HOST_MCP_CODE_LABELS = {
  HOST_MCP_LIST_FAILED: '读取宿主管辖的 MCP 清单失败',
  HOST_MCP_LIST_INVALID: '宿主 mcpManager.list() 返回了无效结果',
  HOST_MCP_TOOL_LIST_UNAVAILABLE: '该服务器由宿主的 MCP 管理器管辖，本面板只读，不读取它的工具定义',
  HOST_MCP_CREDENTIALS_MISSING: '缺少凭据',
  HOST_RECONNECT_GAVE_UP: 'MCP 重连次数用尽，连接已放弃',
  HOST_RECONNECT_DISABLED: '连接已断开（未启用自动重连）',
  HOST_UNCLOSED_GENERATION: '上一代连接未确认关闭，已阻止替换',
  HOST_LOAD_FAILED: '插件激活失败',
  HOST_CLEANUP_FAILED: '关闭未确认或本地清理失败',
};
const hostCodeLabel = (code) => (typeof code === 'string' && Object.prototype.hasOwnProperty.call(HOST_MCP_CODE_LABELS, code) ? t(HOST_MCP_CODE_LABELS[code]) : null);
const withCodeDetail = (label, detail) => {
  if (typeof detail !== 'string' || detail.trim() === '') return label;
  return label + t('：') + detail;
};
/** 把宿主结构化错误（{code, detail}）或旧字符串文案渲染成当前语言的诊断文本。 */
const hostCodeText = (code, detail) => {
  const label = hostCodeLabel(code);
  if (label) return withCodeDetail(label, detail);
  if (typeof detail === 'string' && detail.trim() !== '') return detail;
  return t('宿主 MCP 读取失败');
};
/** 宿主行的硬错误：有 code 时按词条翻译并拼接原始 detail；没有 code 时原样显示宿主原文。 */
const hostRowErrorText = (server) => {
  const label = hostCodeLabel(server?.lastErrorCode);
  if (label) return withCodeDetail(label, server.lastError);
  return typeof server?.lastError === 'string' && server.lastError !== '' ? server.lastError : null;
};
/** 传输徽标：宿主管辖（transport:'?'）与未知传输不冒充 stdio（B4）。 */
const transportBadge = (server) => {
  if (server?.origin === 'host' || server?.transport === '?') return null;
  return h(Badge, { cls: server?.transport === 'http' ? 't-http' : 't-stdio' }, server?.transport === 'http' ? 'HTTP' : 'stdio');
};
const hostConfiguredBadge = (server) => (server?.origin === 'host' && server.configured === false
  ? h(Badge, { cls: 's-err', title: t('此服务器已从宿主配置中移除，但宿主未能确认清理完成；它只是残留记录，会在宿主完成清理或重启后消失。') }, t('已移除但释放失败'))
  : null);
const hostShadowedBadge = (server) => (server?.hostShadowed === true
  ? h(Badge, { cls: 's-err', title: t('另有一个同名的宿主管辖 MCP 服务器，由 DSH 的 MCP 管理器挂载。本面板这一行可正常编辑；要改宿主管辖的那条，请到宿主侧（profile / 其它插件 / 设置页）。') }, t('同名宿主管辖'))
  : null);
const hostDiagnosticBar = (host) => (host && host.error
  ? h('div', { className: 'dsh-mcp-log warn', role: 'status' }, hostCodeText(host.error.code, host.error.detail))
  : null);

/**
 * 一行的状态档位，只用于排序：有问题的排前面。
 *
 * 0 失败 / 1 连接中 / 2 正常 / 3 停用。与 Dot 的 phase 取值域一致（deriveMcpPhase），
 * 但**不是同一件事**：Dot 要的是一个颜色，排序要的是一个全序，所以这里把 unknowns 归到 3。
 */
function mcpStatusRank(row) {
  const s = row || {};
  if (s.mountFailed === true || s.scopeFailed === true) return 0;
  if (s.enabled === false) return 3;
  const status = s.status || s.phase || 'stopped';
  if (status === 'failed') return 0;
  if (status === 'loading' || status === 'waiting') return 1;
  if (status === 'connected') return 2;
  return 3;
}

const mcpStatsText = (rows) => {
  const list = Array.isArray(rows) ? rows : [];
  const on = countRows(list, (s) => s && s.enabled !== false);
  const bad = countRows(list, (s) => mcpStatusRank(s) === 0);
  return t('{total} 个服务 · {on} 启用{suffix}', { total: list.length, on, suffix: bad ? t(' · {count} 失败', { count: bad }) : '' });
};

const skillStatsText = (rows) => {
  const list = Array.isArray(rows) ? rows : [];
  const off = countRows(list, (r) => r && r.enabled === false);
  return t('{total} 个技能 · {on} 已启用{suffix}', { total: list.length, on: list.length - off, suffix: off ? t(' · {count} 已停用', { count: off }) : '' });
};

/**
 * 一键「全部延迟」的状态判定。
 *
 * `includeWorkspace` 决定**这次一键的范围**：全局作用域只数当前 profile 能改的全局行
 * （项目行的 defer 写在 <项目>/.dsh/mcp.json，不该被扫进来）；项目作用域打开它，
 * 于是一次翻转的就是这个项目自己的所有 MCP。两个作用域各一次写入、各写各的文件。
 */
const deferAllState = (rows, { includeWorkspace = false } = {}) => {
  const list = (Array.isArray(rows) ? rows : []).filter((s) => s && s.managed === true && (includeWorkspace || s.scope !== 'workspace'));
  // 按钮写的是**组级默认**，所以这里也数组级默认（不是逐工具分布）：否则一台“3 个工具被单独
  // 设为常驻、其余按需”的服务器会让按钮显示“部分延迟”而永远无法一键归一。
  const deferred = countRows(list, (s) => (s.deferConfigured ?? (s.defer === true ? 'deferred' : 'resident')) === 'deferred');
  return { total: list.length, deferred, all: list.length > 0 && deferred === list.length };
};

/**
 * 稳定排序：同键的行保持**宿主返回的原始顺序**。
 *
 * 直接 `Array.prototype.sort` 在 V8 上现在也是稳定的，但这里显式带上下标，是因为比较
 * 函数里会出现大量 0（同一状态、同一作用域），依赖引擎实现等于把「列表顺序会不会突然
 * 变」交给运行时版本决定——而顺序突变在面板里看起来像「数据被改了」。
 */
function stableSort(rows, compare) {
  return (Array.isArray(rows) ? rows : [])
    .map((row, index) => ({ row, index }))
    .sort((a, b) => compare(a.row, b.row) || a.index - b.index)
    .map((item) => item.row);
}

const byName = (pick) => (a, b) => String(pick(a) || '').localeCompare(String(pick(b) || ''), 'zh-Hans-CN');

/** MCP 列表排序。键只有默认/名称/状态——作用域维度的理由见 SORT_KEYS 的注释。 */
function sortServers(rows, key) {
  if (key === 'name') return stableSort(rows, byName((s) => s.serverName));
  if (key === 'status') return stableSort(rows, (a, b) => mcpStatusRank(a) - mcpStatusRank(b));
  return Array.isArray(rows) ? rows : [];
}

/** 技能列表排序。已停用排在**前面**：那是需要你处理的那一批。 */
function sortSkills(rows, key) {
  if (key === 'name') return stableSort(rows, byName((r) => r.name));
  if (key === 'status') return stableSort(rows, (a, b) => Number(a.enabled === false ? 0 : 1) - Number(b.enabled === false ? 0 : 1));
  return Array.isArray(rows) ? rows : [];
}

const ServerList = ({ servers, total, selected, query, onQuery, onSelect, onToggle, onToggleDefer, busy, transportFilter, statusFilter, onTransportFilter, onStatusFilter, embedded, workspace, emptyHint, footer, toolbarAction, host }) => {
  const count = total === undefined ? servers.length : total;
  // 门分两道。控件本身（搜索 + 两个过滤 select）在条目少时藏起来，把高度让给列表——
  // 但**一键动作不跟着藏**：项目作用域是 embedded，而它恰恰是延迟开关的第二个写入口
  // （.dsh/mcp.json）。曾经整行共用一个门，项目 MCP ≤6 时「全部延迟」直接不渲染，
  // "唯一入口"在项目小列表下不存在。
  const showControls = !embedded || count > CONTROLS_THRESHOLD;
  const showToolbar = showControls || Boolean(toolbarAction);
  // mountFailed / scopeFailed / wsSub 现在在模块作用域（纯函数，可被测试直接调用）。
  // 项目 MCP 的 status 与全局同一个取值域（deriveMcpPhase）：connected / failed / loading /
  // stopped / disabled / unknown。状态点因此直接复用，不再需要为项目行特例。
  const dotPhase = (s) => (mountFailed(s) || scopeFailed(s) ? 'failed' : s.status || s.phase);
  const toggleLocked = (s) => busy || !s.managed || (s.scope !== 'workspace' && !s.enabled && s.phase !== 'stopped');
  return h('div', { className: 'dsh-mcp-side' + (embedded ? ' embedded' : '') },
    showControls ? h('div', { className: 'dsh-mcp-search' }, h(Icon, { d: ICONS.search }), h('input', { placeholder: t('搜索 MCP…'), value: query, onChange: (e) => onQuery(e.target.value) })) : null,
    showToolbar ? h('div', { className: 'dsh-mcp-filters' + (showControls ? '' : ' bare') },
      showControls ? h(Select, {
        value: transportFilter,
        'aria-label': t('按传输过滤'),
        options: [
          { value: 'all', label: t('全部传输') },
          { value: 'http', label: 'HTTP' },
          { value: 'stdio', label: 'stdio' },
        ],
        onChange: (e) => onTransportFilter(e.target.value),
      }) : null,
      showControls ? h(Select, {
        value: statusFilter,
        'aria-label': t('按状态过滤'),
        options: [
          { value: 'all', label: t('全部状态') },
          ...(workspace ? [] : [
            { value: 'connected', label: t('已连接') },
            { value: 'failed', label: t('失败') },
          ]),
          { value: 'disabled', label: t('已禁用') },
        ],
        onChange: (e) => onStatusFilter(e.target.value),
      }) : null,
      // 全局动作（「全部延迟」）放在过滤器行右侧：这一行原本只有两个 select、右边大片空白，
      // 而它**必须**在列表第一屏可见——曾经它在列表底栏（footer），服务器一多就滚出视野，
      // 用户原话是「我都没注意到，差点以为没有这个功能」。
      // 主按钮 + 闪电图标，与底栏那个纯文字按钮的视觉重量差一个量级。
      toolbarAction ? h('button', {
        type: 'button',
        className: 'dsh-mcp-defer-all',
        disabled: toolbarAction.disabled === true,
        title: toolbarAction.title,
        onClick: toolbarAction.onClick,
      }, h(Icon, { d: ICONS.zap }), toolbarAction.label) : null,
    ) : null,
    hostDiagnosticBar(host),
    h('div', { className: 'dsh-mcp-list' },
      servers.length === 0
        ? h('div', { className: 'dsh-mcp-empty-list' }, count === 0 && emptyHint ? emptyHint : t('没有匹配的 MCP'))
        : servers.map((s) =>
            h('div', { key: s.serverName, className: 'dsh-mcp-item' + (selected === s.serverName ? ' sel' : ''), onClick: () => onSelect(s.serverName) },
              h('div', { className: 'dsh-mcp-item-main' },
                h('div', { className: 'dsh-mcp-item-name-row' },
                  h(Dot, { phase: dotPhase(s) }),
                  rowSelectButton(s.serverName, selected === s.serverName, () => onSelect(s.serverName)),
                ),
                h('div', { className: 'dsh-mcp-item-sub' },
                  transportBadge(s),
                  // 宿主管辖的服务器：列出来、标只读，绝不假装是我们自己的。
                  s.origin === 'host' ? h(Badge, { title: t('由 DSH 的 MCP 管理器管辖，本面板只读') }, t('宿主管辖')) : null,
                  hostConfiguredBadge(s),
                  hostShadowedBadge(s),
                  h('span', { className: 'dsh-mcp-item-meta' }, s.scope === 'workspace' ? wsSub(s) : t('{count} 工具', { count: s.toolCount })),
                  // 延迟开关：**两种状态都渲染**，点一下只改“整台默认”（组级），不必进「编辑」框。
                  // 逐工具覆盖比它高，所以另有「N 覆盖」徽标把例外摆出来——否则用户会以为
                  // 整台切了、却看见部分工具没跟着变。
                  h(DeferChip, {
                    on: s.deferLocked ? false : ((s.deferConfigured ?? (s.defer === true ? 'deferred' : 'resident')) === 'deferred'),
                    overrides: s.deferOverrides ?? 0,
                    locked: s.deferLocked ?? null,
                    // 只读行（宿主管辖）没有任何我们可写的配置：开关置灰而不是"点了没反应"。
                    interactive: s.managed === true && s.readOnly !== true && !busy,
                    onClick: () => onToggleDefer(s),
                  }),
                  (s.deferOverrides ?? 0) > 0 ? h(Badge, { title: t('{count} 个工具在「工具」页被单独设置，仍按那里生效', { count: s.deferOverrides }) }, t('{count} 单独设置', { count: s.deferOverrides })) : null,
                  mountFailed(s) ? h(Badge, { cls: 's-err' }, t('挂载失败')) : null,
                  scopeFailed(s) ? h(Badge, { cls: 's-err' }, t('作用域故障')) : null,
                ),
              ),
              h(Toggle, { on: s.enabled, disabled: toggleLocked(s) || s.readOnly === true, label: s.serverName + (s.enabled ? t('：已启用') : t('：已禁用')), title: s.readOnly === true ? t('宿主管辖，只读') : s.managed ? (s.enabled ? t('禁用') : t('启用')) : t('来自其他配置层，只读'), onChange: () => onToggle(s) }),
            ),
          ),
    ),
    // 底栏（统计 + 排序/刷新）由调用方给：同一张卡片在全局与项目两种布局下都要有底栏，
    // 但文案与可用动作不同（项目作用域没有连接态）。放在 .dsh-mcp-list 之后、卡片之内。
    footer || null,
  );
};

// 可见性按钮：与「启用」滑块刻意用不同控件——滑块表示启用状态，眼睛表示在本项目是否可见。
const EyeToggle = ({ hidden, disabled, onChange, label }) =>
  h('button', {
    type: 'button',
    className: 'dsh-mcp-eye' + (hidden ? ' off' : ''),
    disabled,
    'aria-pressed': !hidden,
    'aria-label': (hidden ? t('已屏蔽：') : t('可见：')) + label,
    title: hidden ? t('已在此项目屏蔽，点击恢复可见') : t('在此项目可见，点击屏蔽'),
    onClick: (e) => { e.stopPropagation(); onChange(!hidden); },
  }, h(Icon, { d: ICONS[hidden ? 'eyeOff' : 'eye'], size: 15 }));

// 延迟开关芯片：**状态即按钮**。它显示的是**组级默认**（项目组 > 全局组 > 旧 defer > 模式），
// 不是逐工具分布——逐工具例外由旁边的「N 单独设置」徽标表达。
//
// 为什么不是开关：右侧那颗 Toggle 是「启用/禁用」（关掉 = 该服务器不加载、工具全没）。
// 延迟只是“工具放不放常驻上下文”，两者外观一致会让人以为关掉延迟等于关掉服务器。
// 与眼睛（可见性）同一条教训：后果不同的控件必须长得不一样。
//
// 锁定（总开关 off / 整体方案为全部常驻）时只展示不可点，并把原因写在 title 里——
// 能点却没效果是最难排查的反馈。
const DeferChip = ({ on, overrides = 0, locked = null, interactive, onClick }) => {
  const label = on ? t('延迟') : t('全量');
  const lockTitle = locked === 'master-switch'
    ? t('ToolSearch 总开关生效中（所有工具常驻），服务器级开关不生效')
    : locked === 'all-resident'
      ? t('当前整体方案为「全部常驻」（配置里写的），服务器级开关不生效')
      : null;
  const base = on
    ? t('整台默认按需：模型通过工具搜索按需加载。点击把整台设为全量常驻。')
    : t('整台默认常驻：工具每轮都在上下文里。点击把整台切到按需加载。');
  const title = (lockTitle || base) + (overrides > 0 ? t('（另有 {count} 个工具在「工具」页单独设置，仍按那里生效）', { count: overrides }) : '');
  const icon = h(Icon, { d: ICONS.zap, size: 11 });
  if (!interactive || lockTitle) {
    return h('span', {
      className: 'dsh-mcp-chip sm ro' + (on ? ' sel' : ''),
      title: lockTitle || t('该服务器不属于本插件的配置，延迟开关要回到它自己的作用域里改'),
    }, icon, label);
  }
  return h('button', {
    type: 'button',
    className: 'dsh-mcp-chip sm' + (on ? ' sel' : ''),
    'aria-pressed': on,
    'aria-label': title,
    title,
    // 芯片只设置加载方式，不同时选择父行。
    onClick: (e) => { e.stopPropagation(); onClick(); },
  }, icon, label);
};

// 项目 tab 中的「全局 MCP（可屏蔽）」列表：配置只读，可点选查看详情，可切换本项目可见性。
// 搜索框置于滚动列表之外，避免随列表滚走。
const GlobalServerList = ({ servers, exclude, onToggleExclude, onSelect, selected, busy, host }) => {
  const [q, setQ] = useState('');
  const hidden = new Set(exclude || []);
  const query = (q || '').toLowerCase();
  const list = query ? servers.filter((s) => s.serverName.toLowerCase().includes(query)) : servers;
  return h(React2.Fragment, null,
    servers.length > CONTROLS_THRESHOLD ? h('div', { className: 'dsh-mcp-global-search' }, h(Icon, { d: ICONS.search }), h('input', { placeholder: t('搜索全局 MCP…'), value: q, onChange: (e) => setQ(e.target.value) })) : null,
    hostDiagnosticBar(host),
    h('div', { className: 'dsh-mcp-global-list' },
      servers.length === 0
        ? h('div', { className: 'dsh-mcp-empty-list' }, t('没有全局 MCP'))
        : list.length === 0
          ? h('div', { className: 'dsh-mcp-empty-list' }, t('没有匹配的全局 MCP'))
          : list.map((s) => {
              const isHidden = hidden.has(s.serverName);
              return h('div', {
                key: s.serverName,
                className: 'dsh-mcp-item' + (selected === s.serverName ? ' sel' : '') + (isHidden ? ' muted' : ''),
                onClick: () => onSelect(s.serverName),
              },
                h('div', { className: 'dsh-mcp-item-main' },
                  h('div', { className: 'dsh-mcp-item-name-row' },
                    h(Dot, { phase: s.status || s.phase }),
                    rowSelectButton(s.serverName, selected === s.serverName, () => onSelect(s.serverName)),
                  ),
                  h('div', { className: 'dsh-mcp-item-sub' },
                    transportBadge(s),
                    s.origin === 'host' ? h(Badge, { title: t('由 DSH 的 MCP 管理器管辖，本面板只读') }, t('宿主管辖')) : null,
                    hostConfiguredBadge(s),
                    hostShadowedBadge(s),
                    h('span', { className: 'dsh-mcp-item-meta' }, t('{count} 工具', { count: s.toolCount })),
                    isHidden ? h(Badge, { cls: 's-off' }, t('已屏蔽')) : null,
                  ),
                ),
                // 眼睛 = 可见性，与项目 MCP 的启用滑块在语义与外观上都区分开。
                h(EyeToggle, { hidden: isHidden, disabled: busy, label: s.serverName, onChange: (next) => onToggleExclude(s.serverName, next) }),
              );
            }),
    ),
  );
};

/**
 * 详情页签的公共构造。各能力面必须长得一样、行为一样，所以规则只写在这里。
 *
 * 刻意做成**普通函数而不是组件**：组件节点在假 React 树里不会被展开（测试收集到的
 * 只有 `{ type: DetailTab, props }`），于是「页签文案与计数正确」这类断言只能空转。
 * 直接返回元素则让两个能力面的页签在测试里都是可见的。
 */
const detailTab = (tab, onTab, id, label, count) => h('button', {
  key: id,
  type: 'button',
  role: 'tab',
  'aria-selected': tab === id,
  className: 'dsh-mcp-tab' + (tab === id ? ' sel' : ''),
  onClick: () => { if (onTab) onTab(id); },
}, label, count ? h('span', { className: 'dsh-mcp-tab-count' }, String(count)) : null);

/** 非当前页签的卡片不参与布局——只渲染当前页会让别处的文本断言失去意义，所以是隐藏而非卸载。 */
const detailPaneOff = (tab, id) => (tab === id ? '' : ' dsh-mcp-pane-off');

// 详情页的加载方式一句话：由**逐工具实际结果**（deferEffective）决定，与芯片的组级默认分开：
// 芯片回答“整台默认怎么走”，这里回答“模型实际看到多少”。两者不同时正好说明存在逐工具覆盖。
const deferSummaryText = (server) => {
  const configured = server.deferConfigured ?? (server.defer === true ? 'deferred' : 'resident');
  const total = server.toolCountForDefer ?? 0;
  const deferred = server.deferredCount ?? 0;
  const overrides = server.deferOverrides ?? 0;
  const extra = overrides > 0 ? t('；{count} 个工具在「工具」页单独设置', { count: overrides }) : '';
  if (server.deferEffective === 'mixed') {
    return t('混合（{total} 个中 {resident} 个常驻 / {deferred} 个按需）{extra}', { total, resident: total - deferred, deferred, extra });
  }
  if (total === 0) {
    return (configured === 'deferred' ? t('整台设为延迟（尚无工具）') : t('整台设为全量（尚无工具）')) + extra;
  }
  return (server.deferEffective === 'deferred'
    ? t('按需加载（{count} 个工具可通过工具搜索加载）', { count: total })
    : t('全量常驻（{count} 个工具每轮都在上下文里）', { count: total })) + extra;
};

const ServerDetail = ({ server, tools, onToggle, onReconnect, onEdit, onRemove, busy, onReveal, revealed, onCopy, excluded, onToggleExclude, emptyTitle, emptyActions, tab = 'overview', onTab, onOpenToolLoading, recentLogs = null, onLoadRecentLogs }) => {
  if (!server)
    return h('div', { className: 'dsh-mcp-detail' }, h('div', { className: 'dsh-mcp-d-empty' },
      h('b', null, emptyTitle || t('选择左侧的一个 MCP')),
      emptyTitle ? null : h('span', null, t('这里会显示它的连接配置、已注册的工具，以及连接失败时的诊断。')),
      emptyActions ? h('div', { className: 'dsh-mcp-d-actions' }, ...emptyActions) : null));
  const env = server.env || {};
  const headers = server.headers || {};
  const envKeys = Object.keys(env);
  const headerKeys = Object.keys(headers);
  const revealId = (field, key) => server.serverName + ':' + field + (key !== undefined ? ':' + key : '');
  const revealedValue = (field, key) => {
    const r = revealed[revealId(field, key)];
    if (!r || r.value === undefined) return undefined;
    return Array.isArray(r.value) ? r.value.join(' ') : String(r.value);
  };
  // 项目 MCP 由会话挂载，管理面板不持有其连接：状态保持中性，除非它确实挂载失败过
  // （workspaceServerView 不产生 lastError，此处的 lastError 只会来自挂载失败）。
  const isWorkspace = server.scope === 'workspace';
  // 项目行的两类失败是两回事，由 Host 分开标记，不再用“lastError 存在”去反推：
  //   mountFailed  = 我们自己 setup 阶段挂不上（serverName 冲突/启动失败）
  //   status=failed = 连接已建但 mcp-client 报错/重连耗尽（工具被注销）
  //   scopeFailed  = 工具注册到了全局层而不是共享作用域层（dsh-scope 两份模块实例）
  const mountFailed = isWorkspace && server.mountFailed === true;
  const scopeFailed = isWorkspace && server.scopeFailed === true;
  // 宿主管辖的服务器：由 DSH 的 MCP 管理器挂载，本面板只有读的能力。
  const isHost = server.origin === 'host';
  // 在项目 tab 里查看的全局 MCP：配置属于全局作用域，此处只读，仅能切换本项目可见性。
  const isForeign = server.foreign === 'global';
  const editRestriction = configEditingProblem(server);
  const sourceLabel = isHost ? t('宿主的 MCP 管理器（只读）')
    : isForeign ? t('全局配置（在此只读）')
    : isWorkspace ? editRestriction ? t('项目配置 .dsh/mcp.json（当前面板只读）') : t('项目配置 .dsh/mcp.json（可编辑，本项目会话共享一份连接）')
      : server.managed ? editRestriction ? t('当前 Web profile（当前面板只读）') : t('当前 Web profile（可编辑）') : t('其他 bundle / Agent（只读）');
  const status = mountFailed ? 'failed' : server.status || server.phase || 'stopped';
  const statusCls = server.enabled ? (status === 'connected' ? 's-on' : status === 'failed' ? 's-err' : '') : 's-off';
  const statusText = !server.enabled
    ? t('已禁用')
    : mountFailed
      ? t('挂载失败')
      : scopeFailed
        ? t('作用域隔离失败')
        : isWorkspace
          // 项目行的 status 与全局同一个取值域（deriveMcpPhase），只是文案不同。
          // 这里只说**连接**那一半事实（"在不在"）；"几个会话在用"由详情页的连接信息与列表行的
          // 副文案给出——两者刻意不合并，见 wsSub 的注释。
          // stopped 在项目语境里意为「这条共享连接尚未建立」（新会话挂载时才建）。
        ? (status === 'connected' ? t('已连接') : status === 'failed' ? t('连接失败') : status === 'unknown' ? t('状态未知') : status === 'loading' ? t('连接中…') : t('尚未建立连接（新会话自动挂载）'))
        : status === 'connected' ? t('已连接') : status === 'failed' ? t('连接失败') : status === 'unknown' ? t('状态未知') : status === 'loading' || status === 'waiting' ? t('连接中…') : t('已停止');
  const mut = (v) => {
    const visible = displayValue(v);
    return typeof visible === 'string' && visible.length > 90 ? visible.slice(0, 88) + '…' : visible;
  };
  const RevealBtn = ({ field, keyName, label, fallback }) => {
    // 眼睛（以及点开后的复制）只属于**被掩码的值**。明文值（如无凭据的 URL）本来就摆在眼前，
    // 给它配一个只会让人以为还藏了东西，而点下去其实什么也不变。
    const masked = fallback === REDACTED_VALUE;
    const state = revealed[revealId(field, keyName)];
    const shown = revealedValue(field, keyName) !== undefined ? revealedValue(field, keyName) : mut(fallback);
    const revealedNow = state?.value !== undefined;
    return h('span', { className: 'dsh-mcp-secret' },
      h('span', { className: 'dsh-mcp-secret-value', title: shown }, shown),
      revealedNow ? h('button', { type: 'button', className: 'dsh-mcp-secret-btn', title: t('复制 {label}', { label }), 'aria-label': t('复制 {label}', { label }), onClick: () => onCopy(shown) }, h(Icon, { d: ICONS.copy })) : null,
      masked ? h('button', { type: 'button', className: 'dsh-mcp-secret-btn', disabled: state?.pending, title: revealedNow ? t('隐藏 {label}', { label }) : t('显示 {label}', { label }), 'aria-label': t('显示/隐藏 {label}', { label }), onClick: () => onReveal(server, field, keyName) }, state?.pending ? '…' : h(Icon, { d: ICONS[revealedNow ? 'eyeOff' : 'eye'] })) : null,
    );
  };
  const RevealRow = ({ field, keyName, label }) =>
    h('div', { className: 'dsh-mcp-secret-row' },
      h('b', null, keyName),
      h(RevealBtn, { field, keyName, label, fallback: String(env[keyName] ?? headers[keyName] ?? '') }),
    );
  // 详情页签：只把**已经取到的**卡片分组，不新增任何取数。MCP 规范继续扩字段时，
  // 新卡片进对应页签即可，右侧不会变成一条无限长的下拉。
  //
  // 硬错误（server.lastError）刻意不进页签：它是「为什么这行是红的」的直接答案，
  // 藏到一次点击后面等于把诊断成本转嫁给最需要它的人。
  const diagBlocks = [
    configEntries(server).length ? h(ConfigValueNotes, { key: 'config-values', server }) : null,
    server.hostShadowed === true ? h('div', { className: 'dsh-mcp-log warn' }, t('另有一个同名的宿主管辖 MCP 服务器，由 DSH 的 MCP 管理器挂载。本面板这一行可正常编辑；要改宿主管辖的那条，请到宿主侧（profile / 其它插件 / 设置页）。')) : null,
    isHost && server.configured === false ? h('div', { className: 'dsh-mcp-log warn' }, t('此服务器已从宿主配置中移除，但宿主未能确认清理完成；它只是残留记录，会在宿主完成清理或重启后消失。')) : null,
    isHost ? h('div', { className: 'dsh-mcp-log warn' }, t('此 MCP 由 DSH 的 MCP 管理器管辖（profile / 其它插件 / 设置页）。本面板只读：连接、启停与配置请在宿主侧修改；这里只显示它的状态与工具数。')) : null,
    isForeign ? h('div', { className: 'dsh-mcp-log warn' }, t('此 MCP 由全局配置提供。要改它的连接配置，请切到「全局」标签页；在这里只能决定它对本项目是否可见。')) : null,
    // 同名在 DSH 0.1.5 起是合法配置（官方按注册作用域隔离），所以只有这份连接真的失败时才
    // 把它摆成原因；成功时不刷屏，更不把一条好连接说成冲突。
    isWorkspace && server.duplicateOwners?.length && status === 'failed' ? h('div', { className: 'dsh-mcp-log warn' }, t('以下项目也定义了同名 serverName：{names}。DSH 0.1.5 起各注册作用域可独立使用同名；更早的版本按全进程唯一判定，同名会导致其中一份启动失败。', { names: server.duplicateOwners.join(t('、')) })) : null,
    // 全局层的同名条目：**说清是谁**，否则这一行看起来只是"坏了"，而用户没有任何线索。
    // 关键事实有两个——(1) 本行仍然可编辑（身份按 id，不按名字）；(2) 另一条不归本 profile，
    // 要改它得去它自己的配置层，删掉本行之后它通常要重启宿主才会重新尝试连接。
    server.duplicates?.length
      ? h('div', { className: 'dsh-mcp-log warn' },
        t('同一 serverName 在 loader 里还有 {count} 条条目，由其他配置层提供（{items}）。mcp-client 在连接期按作用域判重，同名条目里只有一条能连上；本面板只能编辑/移除属于当前 profile 的那条。', {
          count: server.duplicates.length,
          items: server.duplicates.map((other) => other.id + (other.disabled ? t('（已禁用）') : '')).join(t('、')),
        }))
      : null,
    server.toolCountAmbiguous ? h('div', { className: 'dsh-mcp-log warn' }, t('工具命名与其他 serverName 前缀重叠，无法可靠判断归属；请避免在 serverName 中使用双下划线。')) : null,
  ].filter(Boolean);
  const paneOff = (id) => detailPaneOff(tab, id);
  const tabBtn = (id, label, count) => detailTab(tab, onTab, id, label, count);
  return h('div', { className: 'dsh-mcp-detail' },
    h('div', { className: 'dsh-mcp-d-head' },
      h('div', { className: 'dsh-mcp-d-title' },
        h('div', { className: 'dsh-mcp-d-name' }, server.serverName),
        h('div', { className: 'dsh-mcp-d-meta' },
          h(Dot, { phase: status }),
          h(Badge, { cls: statusCls + ' dot' }, statusText),
          isHost
            ? h(Badge, { title: t('由 DSH 的 MCP 管理器管辖') }, t('宿主管辖'))
            : transportBadge(server),
          h(Badge, { cls: isWorkspace ? 'scope-ws' : '' }, isHost ? t('宿主配置') : isWorkspace ? t('项目配置') : t('全局配置')),
          hostConfiguredBadge(server),
          hostShadowedBadge(server),
          isWorkspace ? null : h(Badge, null, t('{count} 个工具', { count: server.toolCount })),
          isWorkspace && server.refs > 0 ? h(Badge, null, t('{count} 个会话共用', { count: server.refs })) : null,
          isWorkspace && server.duplicateOwners?.length && status === 'failed' ? h(Badge, { cls: 's-err' }, t('serverName 同名冲突')) : null,
        ),
      ),
      // 操作栏槽位：[主行为] + [次要行为] + [⋯ 更多]。
      // 主行为 = 启停（最高频、也是唯一会改状态的动作）；「重连」与「移除」收进 ⋯，
      // 于是以后再加动作有确定去处，头部不会因此换行（真机窄屏下 6 个按钮要两行起步）。
      actionBar({
        primary: isHost
          ? h('span', { className: 'dsh-mcp-d-scope-hint' }, t('宿主管辖 · 只读'))
          : isForeign
          ? h(React2.Fragment, null,
              h('span', { className: 'dsh-mcp-d-scope-hint' }, excluded ? t('已在此项目屏蔽') : t('在此项目可见')),
              h(EyeToggle, { hidden: excluded, disabled: busy, label: server.serverName, onChange: (next) => onToggleExclude(server.serverName, next) }),
            )
          : h(Btn, {
            cls: 'primary',
            icon: server.enabled ? 'pause' : 'play',
            onClick: () => onToggle(server),
            disabled: busy || !server.managed,
            title: server.managed ? (server.enabled ? t('禁用') : t('启用')) : t('来自其他配置层，只读'),
            children: server.enabled ? t('停用') : t('启用'),
          }),
        secondary: isHost || isForeign ? null : h(Btn, { icon: 'edit', onClick: () => onEdit(server), disabled: busy || !server.managed || !!configEditingProblem(server), title: configEditingProblem(server) || t('编辑'), children: t('编辑') }),
        more: isHost || isForeign ? [] : [
          {
            key: 'reconnect',
            icon: 'refresh',
            label: t('重连'),
            title: isWorkspace ? t('重连本项目共享连接（拆掉旧连接并按当前配置重建，不影响其他会话）') : t('重连'),
            disabled: busy || !server.enabled || !server.managed,
            onSelect: () => onReconnect(server),
          },
          { key: 'sep', separator: true },
          { key: 'remove', icon: 'trash', label: t('移除'), danger: true, disabled: busy || !server.managed, onSelect: () => onRemove(server) },
        ],
      }),
    ),
    hostRowErrorText(server) ? h('div', { className: 'dsh-mcp-log', title: t('来自 mcp-client 最近日志') }, hostRowErrorText(server)) : null,
    h('div', { className: 'dsh-mcp-tabs', role: 'tablist', 'aria-label': t('详情分区') },
      tabBtn('overview', t('概览')),
      tabBtn('tools', t('工具'), tools.length),
      tabBtn('diag', t('诊断'), diagBlocks.length),
    ),
    h('div', { className: 'dsh-mcp-d-body' },
    h('div', { className: 'dsh-mcp-card' + paneOff('overview') },
      h('h4', null, t('连接信息')),
      server.managed && !isForeign && editRestriction ? h('div', { className: 'dsh-mcp-log warn', role: 'status' }, editRestriction) : null,
      h('div', { className: 'dsh-mcp-kv' },
        h('b', null, t('传输')), h('span', null, isHost || server.configKnown === false ? t('宿主侧配置（本面板不可见）') : server.transport === 'http' ? 'Streamable HTTP' : 'stdio'),
        server.url ? h('b', null, 'URL') : null, server.url ? h(RevealBtn, { field: 'url', label: 'URL', fallback: server.url }) : null,
        server.command ? h('b', null, t('命令')) : null, server.command ? h('span', null, mut(server.command)) : null,
        server.args && server.args.length ? h('b', null, t('参数')) : null, server.args && server.args.length ? h(RevealBtn, { field: 'args', label: t('参数'), fallback: server.args.map(mut).join(' ') }) : null,
        server.cwd ? h('b', null, t('工作目录')) : null, server.cwd ? h('span', null, mut(server.cwd)) : null,
        h('b', null, t('启用')), h('span', null, server.enabled ? t('是') : t('否')),
        // 「可不可编辑」只看 managed（= 本 profile 有没有这一条），同名与否只是附加事实。
        // 原来 conflict 优先并写成「冲突，只读」，等于把"别人也有一条"读成"你的这条也锁了"。
        h('b', null, t('配置来源')), h('span', null,
          server.conflict
            ? t('{base}，另有 {count} 条同名条目由其他配置层提供（{ids}）', {
              base: sourceLabel,
              count: Math.max(1, server.duplicates?.length ?? 0),
              ids: (server.duplicates ?? []).map((other) => other.id).join(t('、')) || t('未知'),
            })
            : sourceLabel),
        server.toolCallTimeoutMs !== undefined || server.configValues?.toolCallTimeoutMs ? h('b', null, t('调用超时')) : null,
        server.toolCallTimeoutMs !== undefined || server.configValues?.toolCallTimeoutMs ? h('span', null, configSourceText(server, 'toolCallTimeoutMs', server.toolCallTimeoutMs + ' ms')) : null,
        h('b', null, t('启动失败策略')), h('span', null, isHost ? t('宿主侧决定') : configSourceText(server, 'failOnStartupError', server.failOnStartupError ? t('阻止插件启动') : t('记录错误并继续'))),
        h('b', null, t('加载方式')), h('span', null, isHost ? t('宿主侧决定') : deferSummaryText(server)),
        server.reconnect || server.configValues?.reconnect ? h('b', null, t('自动重连')) : null,
        server.reconnect || server.configValues?.reconnect ? h('span', null, configSourceText(server, 'reconnect', server.reconnect?.enabled === false ? t('关闭') : t('{min}–{max} ms，最多 {attempts} 次', { min: server.reconnect?.initialDelayMs ?? 500, max: server.reconnect?.maxDelayMs ?? 30000, attempts: server.reconnect?.maxAttempts ?? 10 }))) : null,
        headerKeys.length || server.configValues?.headers ? h('b', null, t('请求头')) : null,
        headerKeys.length ? h('div', { className: 'dsh-mcp-secret-list' }, headerKeys.map((k) => h(RevealRow, { key: k, field: 'headers', keyName: k, label: t('请求头 {name}', { name: k }) }))) : server.configValues?.headers ? h('span', null, configSourceText(server, 'headers', '')) : null,
        envKeys.length || server.configValues?.env ? h('b', null, t('环境变量')) : null,
        envKeys.length ? h('div', { className: 'dsh-mcp-secret-list' }, envKeys.map((k) => h(RevealRow, { key: k, field: 'env', keyName: k, label: t('环境变量 {name}', { name: k }) }))) : server.configValues?.env ? h('span', null, configSourceText(server, 'env', '')) : null,
      ),
    ),
    h('div', { className: 'dsh-mcp-card' + paneOff('tools') },
      h('div', { className: 'dsh-mcp-tools-head' },
        h('h4', null, t('工具（{count}）', { count: tools.length })),
        !isHost && onOpenToolLoading ? h(Btn, { cls: 'sm', onClick: () => onOpenToolLoading(server), children: t('在工具页管理') }) : null,
      ),
      // 加载方式不在这张卡片里重复：全局面板按服务器分组管它，那里同时能看到逐工具例外。
      h('div', { className: 'dsh-mcp-d-note' }, t('加载方式（整台默认与逐工具）在「工具」页按服务器分组管理；这里显示已注册的工具与参数。')),
      h('div', { className: 'dsh-mcp-tools' },
        tools.length === 0
          ? h('div', { className: 'dsh-mcp-empty-list' }, server.toolListUnavailable ? hostCodeText(server.toolListReasonCode, server.toolListReason) : server.toolCountAmbiguous ? t('工具归属存在命名歧义') : server.scope === 'workspace' ? t('尚无会话持有该项目连接，或连接尚未就绪') : t('暂无工具'))
          : tools.map((t) => h(ToolRow, { key: t.name, tool: t })),
      ),
    ),
    h('div', { className: 'dsh-mcp-d-diag' + paneOff('diag') },
      diagBlocks.length
        ? diagBlocks
        : h('div', { className: 'dsh-mcp-d-note' }, t('未检测到配置层冲突或工具归属歧义。')),
      // 最近日志（R12）：宿主已采集 12 条，这里按需取一次。为什么不做成页签：
      // 页签数已经参与「诊断 (N)」的计数，为一个可选的排障面板再加一页会让那个数字
      // 变成两件事（冲突数 + 有没有日志）——那正是"同一个数字两种含义"的老毛病。
      h('div', { className: 'dsh-mcp-source-detail' },
        onLoadRecentLogs
          ? h(Btn, { cls: 'sm ghost', onClick: onLoadRecentLogs, children: recentLogs ? t('重新读取最近日志') : t('查看最近日志') })
          : null,
        recentLogs && recentLogs.error ? h('div', { className: 'dsh-mcp-log' }, recentLogs.error) : null,
        recentLogs && recentLogs.logs
          ? (recentLogs.logs.length === 0
            ? h('div', null, t('没有采集到日志'))
            : h('div', { className: 'dsh-mcp-log', title: t('最新的在最前（宿主只保留最近 12 条）') }, ...recentLogLines(recentLogs.logs).map((line, index) => h('div', { key: String(index) }, line))))
          : null,
      ),
    ),
    ),
  );
};

/**
 * 详情页签的状态宿主。
 *
 * 为什么要有这一层：ServerDetail / SkillDetail 都是**纯函数**——测试直接以普通函数
 * 调用它们来校验渲染出的文本，函数体里放 useState 会在那种调用下抛 "Invalid hook
 * call"。所以页签状态放在这个薄包装里，详情组件只收 tab / onTab：
 * 不给 props 时默认第一页，且所有页内容照样全部渲染、只用 class 关掉非当前的，
 * 于是「详情必须画出正文」这类断言在分页之后依然成立。
 */
const ServerDetailPane = (props) => {
  const [tab, setTab] = useState('overview');
  // 换一台 server 就回到概览：上一台的页签选择对新的一台没有意义。
  const key = props.server ? props.server.serverName + ':' + (props.server.scope || '') : '';
  useEffect(() => { setTab('overview'); }, [key]);
  // 最近日志（R12）：宿主一直在采 12 条，但只有 lastError 被用上。**点击才取**——
  // 单条最多 2000 字符，12 条最坏 24KB/服务器，那是详情该付的钱，不是列表轮询该付的。
  // null = 还没取；{ logs } 或 { error } 表示取过了。换一台就清空（上一台的日志对新的一台没意义）。
  const [recentLogs, setRecentLogs] = useState(null);
  useEffect(() => { setRecentLogs(null); }, [key]);
  const loadRecentLogs = () => {
    if (!props.server || typeof props.call !== 'function') return;
    const name = props.server.serverName;
    void (async () => {
      try {
        const res = await props.call('status', name);
        if (!res || res.ok !== true) { setRecentLogs({ error: (res && res.error) || t('读取日志失败') }); return; }
        setRecentLogs({ logs: Array.isArray(res.server && res.server.recentLogs) ? res.server.recentLogs : [] });
      } catch (error) {
        setRecentLogs({ error: String((error && error.message) || error) });
      }
    })();
  };
  return h(ServerDetail, { ...props, tab, onTab: setTab, recentLogs, onLoadRecentLogs: loadRecentLogs });
};

const AddEditModal = ({ open, onClose, onSubmit, busy, initial, onRevealValue, revealEpoch, scope, scopeName }) => {
  const [name, setName] = useState('');
  const [transport, setTransport] = useState('http');
  const [url, setUrl] = useState('');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [cwd, setCwd] = useState('');
  const [toolCallTimeoutMs, setToolCallTimeoutMs] = useState('60000');
  const [failOnStartupError, setFailOnStartupError] = useState(false);
  const [reconnectEnabled, setReconnectEnabled] = useState(true);
  const [initialDelayMs, setInitialDelayMs] = useState('500');
  const [maxDelayMs, setMaxDelayMs] = useState('30000');
  const [maxAttempts, setMaxAttempts] = useState('10');
  const [headers, setHeaders] = useState([{ k: '', v: '' }]);
  const [envs, setEnvs] = useState([{ k: '', v: '' }]);
  const [error, setError] = useState('');
  const [revealBusy, setRevealBusy] = useState('');
  const [editRevealed, setEditRevealed] = useState({});
  const editRevealGeneration = useRef(0);
  const editing = !!initial;
  const [preservedFields, setPreservedFields] = useState([]);
  const [dirtyFields, setDirtyFields] = useState([]);
  const markDirty = (field) => setDirtyFields((previous) => previous.includes(field) ? previous : [...previous, field]);
  const changeValue = (field, setter) => (event) => { markDirty(field); setter(event.target.value); };
  const changeChecked = (field, setter) => (event) => { markDirty(field); setter(event.target.checked); };
  const editingProblem = configEditingProblem(initial);
  const isKept = (field) => preservedFields.includes(field)
    && (!initial?.configValues?.[field]?.transports || initial.configValues[field].transports.includes(transport));
  const preserveControl = (field) => initial?.configValues?.[field]?.kind === 'expression' && initial.configValues[field].preservable
    ? h('label', { className: 'dsh-mcp-check' }, h('input', {
        type: 'checkbox', name: 'preserve:' + field, checked: isKept(field), 'aria-label': t('保留现有表达式：{field}', { field }),
        onChange: (event) => setPreservedFields((previous) => event.target.checked ? [...new Set([...previous, field])] : previous.filter((name) => name !== field)),
      }), t('保留现有表达式：{field}', { field })) : null;
  const keptNotice = (field) => isKept(field) ? h('div', { className: 'dsh-mcp-d-note' }, t('此字段保留原值；取消保留后按下方新值替换')) : null;
  const preserveOrEdit = (field, content) => h(React.Fragment, null, preserveControl(field), isKept(field) ? keptNotice(field) : content);
  const booleanEditor = (field, value, setter, label) => initial?.configValues?.[field]?.kind === 'expression'
    ? h('div', { className: 'dsh-mcp-field' }, h('label', null, label), h(Select, {
      value: value === undefined ? '' : String(value),
      'aria-label': label,
      options: [
        { value: '', label: t('请选择新的布尔值') },
        { value: 'true', label: 'true' },
        { value: 'false', label: 'false' },
      ],
      onChange: (event) => {
        if (!['true', 'false'].includes(event.target.value)) { setError(t('请选择新的布尔值')); return; }
        markDirty(field); setter(event.target.value === 'true');
      },
    }))
    : h('label', { className: 'dsh-mcp-check' }, h('input', { name: field, type: 'checkbox', checked: value, onChange: changeChecked(field, setter) }), label);
  const applyPreset = (id) => {
    const preset = MCP_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    setName(preset.serverName);
    setTransport(preset.transport);
    setUrl('');
    setCommand(preset.command || '');
    setArgs((preset.args || []).join('\n'));
    setCwd('');
    setHeaders([{ k: '', v: '' }]);
    setEnvs([{ k: '', v: '' }]);
    setError('');
  };
  useEffect(() => {
    clearRevealState(editRevealGeneration, setEditRevealed, setRevealBusy);
  }, [revealEpoch]);
  useEffect(() => {
    editRevealGeneration.current += 1;
    if (!open) return;
    setDirtyFields([]);
    setPreservedFields(initial ? configEntries(initial).filter(([, state]) => state?.kind === 'expression' && state.preservable).map(([field]) => field) : []);
    if (initial) {
      setName(initial.serverName);
      setTransport(initial.transport === 'http' ? 'http' : 'stdio');
      setUrl(toFormValue(initial.url || ''));
      setCommand(toFormValue(initial.command ?? ''));
      setArgs(Array.isArray(initial.args) ? initial.args.map(toFormValue).join('\n') : '');
      setCwd(toFormValue(initial.cwd ?? ''));
      setToolCallTimeoutMs(initial.configValues?.toolCallTimeoutMs?.kind === 'expression' ? '' : String(initial.toolCallTimeoutMs ?? 60000));
      setFailOnStartupError(initial.configValues?.failOnStartupError?.kind === 'expression' ? undefined : initial.failOnStartupError === true);
      const reconnectExpression = initial.configValues?.reconnect?.kind === 'expression';
      setReconnectEnabled(reconnectExpression ? undefined : initial.reconnect?.enabled !== false);
      setInitialDelayMs(reconnectExpression ? '' : String(initial.reconnect?.initialDelayMs ?? 500));
      setMaxDelayMs(reconnectExpression ? '' : String(initial.reconnect?.maxDelayMs ?? 30000));
      setMaxAttempts(reconnectExpression ? '' : String(initial.reconnect?.maxAttempts ?? 10));
      const hd = Object.keys(initial.headers || {}).map((k) => ({ k, originalKey: k, v: toFormValue(initial.headers[k]) }));
      setHeaders(hd.length ? hd : [{ k: '', v: '' }]);
      const ev = Object.keys(initial.env || {}).map((k) => ({ k, originalKey: k, v: toFormValue(initial.env[k]) }));
      setEnvs(ev.length ? ev : [{ k: '', v: '' }]);
    } else {
      setName(''); setTransport('http'); setUrl(''); setCommand(''); setArgs(''); setCwd('');
      setToolCallTimeoutMs('60000'); setFailOnStartupError(false); setReconnectEnabled(true);
      setInitialDelayMs('500'); setMaxDelayMs('30000'); setMaxAttempts('10');
      setHeaders([{ k: '', v: '' }]); setEnvs([{ k: '', v: '' }]);
    }
    setError('');
    setRevealBusy('');
    setEditRevealed({});
  }, [open, initial]);
  if (!open) return null;
  const kv = (rows, setRows, i, field, v) => {
    markDirty(transport === 'http' ? 'headers' : 'env');
    const next = rows.slice();
    const row = { ...next[i], [field]: v };
    if (field === 'k' && isPreservedValue(row.v) && v !== row.originalKey) row.v = '';
    next[i] = row;
    setRows(next);
  };
  const addRow = (rows, setRows) => setRows([...rows, { k: '', v: '' }]);
  const delRow = (rows, setRows, i) => { if (rows[i]?.k || rows[i]?.v) markDirty(transport === 'http' ? 'headers' : 'env'); setRows(rows.filter((_, x) => x !== i)); };
  const editRevealId = (field, key) => (initial?.serverName || 'new') + ':' + field + (key !== undefined ? ':' + key : '');
  const formatRevealedValue = (value) => Array.isArray(value)
    ? value.join('\n')
    : value && typeof value === 'object'
      ? Object.entries(value).map(([key, item]) => `${key}=${typeof item === 'object' ? JSON.stringify(item) : String(item)}`).join('\n')
      : String(value ?? '');
  // 输入框里显示的哨兵要按语言给（英文界面下不该冒出中文「保留原值」），但**只换显示**：
  // 值本身仍是 PRESERVED_VALUE_LABEL，提交时 fromFormValue 才认得出它。见哨兵的注释。
  const visibleEditValue = (field, key, fallback) => {
    const shown = Object.hasOwn(editRevealed, editRevealId(field, key)) ? editRevealed[editRevealId(field, key)] : fallback;
    return isPreservedValue(shown) ? preservedView() : shown;
  };
  const hideEditReveal = (field, key) => setEditRevealed((prev) => {
    const next = { ...prev };
    delete next[editRevealId(field, key)];
    return next;
  });
  const toggleEditReveal = async (field, key) => {
    if (!editing || !initial) return;
    const id = editRevealId(field, key);
    if (Object.hasOwn(editRevealed, id)) { hideEditReveal(field, key); return; }
    const generation = editRevealGeneration.current;
    setRevealBusy(id); setError('');
    try {
      const value = await onRevealValue(initial, field, key);
      if (generation !== editRevealGeneration.current) return;
      setEditRevealed((prev) => ({ ...prev, [id]: formatRevealedValue(value) }));
    } catch (e) {
      if (generation !== editRevealGeneration.current) return;
      setError(String(e?.message || e));
    } finally {
      if (generation === editRevealGeneration.current) setRevealBusy('');
    }
  };
  const submit = () => {
    if (editingProblem) { setError(editingProblem); return; }
    const unconfirmed = configEntries(initial).find(([field, state]) => state?.kind === 'expression' && state.preservable
      && (!state.transports || state.transports.includes(transport)) && !isKept(field) && !dirtyFields.includes(field));
    if (unconfirmed) return setError(t('请为字段 {field} 提供新值，或恢复保留原值', { field: unconfirmed[0] }));
    const n = (name || '').trim();
    if (!n) return setError(t('请填写 MCP 名称'));
    const spec = { name: n, transport };
    const preserved = new Set();
    const shouldWrite = (field) => {
      const sourcePresent = initial && (Object.hasOwn(initial, field) && initial[field] !== undefined || initial.configValues?.[field]?.kind === 'expression');
      if (isKept(field) || sourcePresent && !dirtyFields.includes(field)) { preserved.add(field); return false; }
      return !initial || dirtyFields.includes(field);
    };
    if (transport === 'http') {
      if (shouldWrite('url')) spec.url = fromFormValue(url.trim());
      if (shouldWrite('headers')) {
        const hd = {};
        headers.forEach((row) => { if (row.k.trim()) setOwn(hd, row.k.trim(), fromFormValue(row.v)); });
        if (Object.keys(hd).length) spec.headers = hd;
      }
    } else {
      if (shouldWrite('command')) spec.command = command.trim();
      if (shouldWrite('args')) {
        const parts = args.split(/\r?\n/).map((value) => fromFormValue(value.trim())).filter(Boolean);
        if (parts.length) spec.args = parts;
      }
      if (shouldWrite('cwd') && cwd.trim()) spec.cwd = cwd.trim();
      if (shouldWrite('env')) {
        const ev = {};
        envs.forEach((row) => { if (row.k.trim()) setOwn(ev, row.k.trim(), fromFormValue(row.v)); });
        if (Object.keys(ev).length) spec.env = ev;
      }
    }
    // Only convert the draft to lossless JSON numbers here. Field/range rules remain in Host admission.
    const numericDraft = (value) => value.trim() === '' ? undefined : Number(value);
    const numeric = {};
    if (shouldWrite('toolCallTimeoutMs')) numeric.toolCallTimeoutMs = numericDraft(toolCallTimeoutMs);
    if (shouldWrite('reconnect')) {
      numeric.initialDelayMs = numericDraft(initialDelayMs);
      numeric.maxDelayMs = numericDraft(maxDelayMs);
      numeric.maxAttempts = numericDraft(maxAttempts);
    }
    if (Object.values(numeric).some((value) => !Number.isFinite(value))) return setError(t('数字字段必须填写有效数字'));
    if (shouldWrite('toolCallTimeoutMs')) spec.toolCallTimeoutMs = numeric.toolCallTimeoutMs;
    if (shouldWrite('failOnStartupError')) {
      if (typeof failOnStartupError !== 'boolean') return setError(t('请选择新的布尔值'));
      spec.failOnStartupError = failOnStartupError;
    }
    if (shouldWrite('reconnect') && typeof reconnectEnabled !== 'boolean') return setError(t('请选择新的布尔值'));
    if (shouldWrite('reconnect')) spec.reconnect = { enabled: reconnectEnabled, initialDelayMs: numeric.initialDelayMs, maxDelayMs: numeric.maxDelayMs, maxAttempts: numeric.maxAttempts };
    // Lifecycle state is not a configuration source value. Host preserves unprovided disabled/defer.
    if (initial) {
      for (const key of ['idleTimeoutMs', 'readyTimeoutMs']) if (initial[key] !== undefined && shouldWrite(key)) spec[key] = initial[key];
    }
    if (preserved.size) spec.preserveFields = [...preserved];
    onSubmit(spec, setError);
  };
  const kvRows = transport === 'http' ? headers : envs;
  const setKvRows = transport === 'http' ? setHeaders : setEnvs;
  const revealIcon = (id, label, onClick) => {
    const shown = Object.hasOwn(editRevealed, id);
    return h('button', { type: 'button', className: 'dsh-mcp-btn dsh-mcp-inline-icon', disabled: revealBusy === id, title: (shown ? t('隐藏原值：') : t('显示原值：')) + label, 'aria-label': (shown ? t('隐藏原值：') : t('显示原值：')) + label, onClick }, revealBusy === id ? '…' : h(Icon, { d: ICONS[shown ? 'eyeOff' : 'eye'] }));
  };
  return h('div', { className: 'dsh-mcp-overlay', onClick: (e) => e.target === e.currentTarget && onClose() },
    h(Dialog, { label: editing ? t('编辑 MCP') : t('添加 MCP'), onClose },
      h('h3', null, (editing ? t('编辑 MCP') : t('添加 MCP')) + (scope !== 'global' && scopeName ? t('（{name}）', { name: scopeName }) : '')),
      !editing ? h('div', { className: 'dsh-mcp-field' },
        h('label', null, t('从预设模板快速填充（可选，命令需本机 npx/uvx）')),
        h(Select, {
          value: '',
          'aria-label': t('选择预设模板'),
          placeholder: t('— 选择预设 —'),
          options: [
            { value: '', label: t('— 选择预设 —') },
            ...MCP_PRESETS.map((p) => ({ value: p.id, label: t(p.label) })),
          ],
          onChange: (e) => applyPreset(e.target.value),
        }),
      ) : null,
      h('div', { className: 'dsh-mcp-field' },
        h('label', null, t('MCP 名称（唯一标识，不可改）')),
        h('input', { value: name, disabled: editing, onChange: (e) => setName(e.target.value), placeholder: 'my-server' }),
      ),
      h('div', { className: 'dsh-mcp-field' },
        h('label', null, t('传输类型')),
        h('div', { className: 'dsh-mcp-radio-row' },
          h('label', { className: transport === 'http' ? 'sel' : '' }, h('input', { type: 'radio', checked: transport === 'http', onChange: () => setTransport('http') }), t('HTTP（远程）')),
          h('label', { className: transport === 'stdio' ? 'sel' : '' }, h('input', { type: 'radio', checked: transport === 'stdio', onChange: () => setTransport('stdio') }), t('stdio（本地进程）')),
        ),
      ),
      transport === 'http'
        ? h('div', { className: 'dsh-mcp-field' },
            h('label', null, 'URL'), preserveControl('url'), keptNotice('url'),
            h('div', { className: 'dsh-mcp-input-action' },
              h('input', { name: 'url', disabled: isKept('url'), value: visibleEditValue('url', undefined, url), onChange: (e) => { hideEditReveal('url'); markDirty('url'); setUrl(e.target.value); }, placeholder: 'https://example.com/mcp' }),
              editing && isPreservedValue(url) ? revealIcon('url', 'URL', () => toggleEditReveal('url')) : null,
            ),
          )
        : h('div', null,
            h('div', { className: 'dsh-mcp-field' }, h('label', null, t('命令')), preserveControl('command'), keptNotice('command'), h('input', { name: 'command', disabled: isKept('command'), value: command, onChange: changeValue('command', setCommand), placeholder: t('npx 或 C:\\path\\to\\bin.exe') })),
            h('div', { className: 'dsh-mcp-field' },
              h('label', null, t('参数（每行一个，原样传给进程）')), preserveControl('args'), keptNotice('args'),
              h('div', { className: 'dsh-mcp-input-action' },
                h('textarea', { name: 'args', disabled: isKept('args'), rows: 4, value: visibleEditValue('args', undefined, args), onChange: (e) => { hideEditReveal('args'); markDirty('args'); setArgs(e.target.value); }, placeholder: '-y\nmcp-server@latest' }),
                editing && isPreservedValue(args) ? revealIcon('args', t('参数'), () => toggleEditReveal('args')) : null,
              ),
            ),
            h('div', { className: 'dsh-mcp-field' }, h('label', null, t('工作目录 cwd（可选）')), preserveControl('cwd'), keptNotice('cwd'), h('input', { name: 'cwd', disabled: isKept('cwd'), value: cwd, onChange: changeValue('cwd', setCwd), placeholder: 'C:\\path\\to\\workspace' })),
          ),
      h('div', { className: 'dsh-mcp-field' },
        h('label', null, transport === 'http' ? t('Headers（可选）') : t('环境变量（可选，值写 !!js process.env.KEY 引用密钥）')),
        preserveControl(transport === 'http' ? 'headers' : 'env'), keptNotice(transport === 'http' ? 'headers' : 'env'),
        isKept(transport === 'http' ? 'headers' : 'env') ? null : kvRows.map((row, i) => {
          const field = transport === 'http' ? 'headers' : 'env';
          const originalKey = row.originalKey || row.k;
          const id = editRevealId(field, originalKey);
          return h('div', { key: i, className: 'dsh-mcp-kv-edit' },
            h('input', { placeholder: transport === 'http' ? 'Authorization' : 'API_KEY', value: row.k, onChange: (e) => { hideEditReveal(field, originalKey); kv(kvRows, setKvRows, i, 'k', e.target.value); } }),
            h('input', { placeholder: transport === 'http' ? t('Bearer … 或 !!js process.env.KEY') : 'value', value: visibleEditValue(field, originalKey, row.v), onChange: (e) => { hideEditReveal(field, originalKey); kv(kvRows, setKvRows, i, 'v', e.target.value); } }),
            h('div', { className: 'dsh-mcp-kv-row-actions' },
              editing && isPreservedValue(row.v) ? revealIcon(id, row.k, () => toggleEditReveal(field, originalKey)) : null,
              h('button', { type: 'button', className: 'dsh-mcp-kv-del', onClick: () => delRow(kvRows, setKvRows, i), title: t('删除此项'), 'aria-label': t('删除 {name}', { name: row.k || t('配置项') }) }, h(Icon, { d: ICONS.x })),
            ),
          );
        }),
        isKept(transport === 'http' ? 'headers' : 'env') ? null : h('div', { className: 'dsh-mcp-kv-add' }, h(Btn, { onClick: () => addRow(kvRows, setKvRows), children: t('+ 添加') })),
      ),
      h('div', { className: 'dsh-mcp-card dsh-mcp-advanced' },
        h('h4', null, t('运行策略')),
        h('div', { className: 'dsh-mcp-field' }, h('label', null, t('工具调用超时（毫秒）')), preserveOrEdit('toolCallTimeoutMs', h('input', { name: 'toolCallTimeoutMs', type: 'number', min: 1, value: toolCallTimeoutMs, onChange: changeValue('toolCallTimeoutMs', setToolCallTimeoutMs) }))),
        preserveOrEdit('failOnStartupError', booleanEditor('failOnStartupError', failOnStartupError, setFailOnStartupError, t('首次连接失败时阻止插件启动'))),
        // 加载方式不在这里重复：服务器列表的芯片改“整台默认”，「工具」页改逐工具。
        // 同一件事只留一个写入口，编辑框里只说明去哪儿改。
        h('div', { className: 'dsh-mcp-d-note' }, t('加载方式（延迟 / 全量）在服务器列表的芯片与「工具」页里改；这里只管连接与超时。')),
        preserveControl('reconnect'), keptNotice('reconnect'),
        isKept('reconnect') ? null : booleanEditor('reconnect', reconnectEnabled, setReconnectEnabled, t('断开后自动重连')),
        isKept('reconnect') ? null : h('div', { className: 'dsh-mcp-number-grid' },
          h('div', { className: 'dsh-mcp-field' }, h('label', null, t('首次延迟 ms')), h('input', { name: 'reconnect.initialDelayMs', type: 'number', min: 1, step: 'any', value: initialDelayMs, onChange: changeValue('reconnect', setInitialDelayMs) })),
          h('div', { className: 'dsh-mcp-field' }, h('label', null, t('最大延迟 ms')), h('input', { name: 'reconnect.maxDelayMs', type: 'number', min: 1, step: 'any', value: maxDelayMs, onChange: changeValue('reconnect', setMaxDelayMs) })),
          h('div', { className: 'dsh-mcp-field' }, h('label', null, t('最大尝试次数')), h('input', { name: 'reconnect.maxAttempts', type: 'number', min: 1, value: maxAttempts, onChange: changeValue('reconnect', setMaxAttempts) })),
        ),
      ),
      error || editingProblem ? h('div', { className: 'dsh-mcp-d-err' }, error || editingProblem) : null,
      h('div', { className: 'dsh-mcp-modal-actions' },
        h(Btn, { onClick: onClose, children: t('取消') }),
        h(Btn, { cls: 'primary', onClick: submit, disabled: busy || !!editingProblem, children: busy ? t('保存中…') : (editing ? t('保存') : t('添加')) }),
      ),
    ),
  );
};

// 「MCP 市场」：目录的浏览与安装入口。
//
// 与旧的「内置 MCP」对话框的区别是它成了**主要入口**：搜索框是主操作，分类 chips 让用户
// 按用途找而不是按名字找，卡片直接可装，不再需要先勾选再确认。多选保留着——批量装同一类
// （比如把搜索类一次装齐）仍然比一个个点快。
//
// 数据来自 Host 的 builtins RPC，**分类标签也在那里**：这个文件是预构建 bundle，不 import
// Host 模块，所以 lib/mcp-catalog.js 的常量在这里读不到——Host 已把 categoryLabel 带在每条
// 目上。分类的**顺序**取目录里的首次出现序，而生成器已按 CATEGORY_ORDER 重排了目录，所以这里
// 取到的就是产品定的顺序；客户端不再维护一份顺序表：否则加一个分类要记得改两个文件。
/**
 * MCP 发现市场 —— **内联视图**，不再是浮层。
 *
 * 为什么改：从前它是个 1080×820 的弹窗（.dsh-mcp-modal.dsh-mcp-market），而技能面的市场
 * 是内联的。同一个「发现市场」在两个能力面里是两种形态、两个入口（一个按钮弹窗、
 * 一个模式切换），用户得分别学一遍。现在两边都是第二行「发现市场」模式下的内联网格，
 * 共用同一批原语（.dsh-mcp-chips / .dsh-mcp-grid / .dsh-mcp-mcard）。
 *
 * 逐条安装，不做多选批量：多选那套（全选 / 安装选中）与技能面、与原型都不一致，
 * 而且它把一个「看见就能装」的动作变成了「先勾再确认」两步。
 */
/**
 * 把目录条目对齐到**当前作用域**的「已配置」语义。
 *
 * 为什么必须有这一步：Host 的目录是按**全局 effective 配置**标 `installed` 的，
 * 而面板有全局与项目两种作用域。第一版只在项目作用域里**补** true、从不改成 false，
 * 于是切到某个项目后：全局装过的服务被显示成「已写入本项目配置」并给一个「移除」按钮
 * （那个项目其实一条配置都没有，按钮点下去只会报错）——真机上就是这么表现的：
 * 药丸写着 0 个 MCP，市场里却有 11 个「已配置」。
 *
 * 两种作用域的含义本来就不同，所以这里明确二分：
 *   全局：Host 报什么就是什么（就是当前 profile 的配置）。
 *   项目：**只有该项目自己的配置算数**；全局装过但本项目没有的，标成
 *         `globallyInstalled` 让卡片说清楚「全局已装，可以再装一份项目副本」，
 *         而不是假装它已经在这个项目里。
 *
 * 纯函数：目录映射是「同一份数据在两种作用域下两种含义」这类最容易错的地方，
 * 抽出来才能直接断言，而不是只在真机上看一眼。
 */
function catalogForScope(items, { isWorkspace, knownNames } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (!isWorkspace) return list;
  const names = new Set((Array.isArray(knownNames) ? knownNames : [])
    .map((entry) => entry?.serverName)
    .filter((name) => typeof name === 'string' && name !== ''));
  return list.map((item) => (names.has(item.name)
    ? { ...item, installed: true, installedAs: [item.name], globallyInstalled: item.installed === true }
    // installed:false 是**判定**，不是「不知道」：本项目确实没有这一条。
    : { ...item, installed: false, installedAs: undefined, globallyInstalled: item.installed === true }));
}

/**
 * 安装目标：优先用宿主报的**全部**位置（`skillTargets`，含还没建的），
 * 拿不到就退回「实际发现」的候选。
 *
 * 为什么要两条路：`skillTargets` 是新方法，老宿主没有它——那时 `call` 返回 `{ok:false}`，
 * 面板必须退回原来的行为（只列已经在用的位置），而不是把「安装到」变成空的。
 * 为什么新方法才是正解：观察 ≠ 能力。「`~/.dsh/skills` 里还没有技能」不代表不能往里装，
 * 而按发现派生的候选永远列不出这种位置（用户的原话：「用户没有选择的权力？」）。
 *
 * @param {object[]} targets - 宿主 skillTargets 的结果（{source, root, scope, writable, exists, projectPath}）。
 * @param {object[]} discovered - skillScopeOptions(rows) 的退路。
 * @returns {{ source, label, scope, root, writable, exists, pending }[]}
 */
function skillTargetOptions(targets, discovered) {
  const host = (Array.isArray(targets) ? targets : []).filter((target) => typeof target?.source === 'string' && typeof target?.root === 'string')
  if (host.length === 0) return Array.isArray(discovered) ? discovered : []
  return host
    // 标签复用同一套（SCOPE_LABELS + 项目名），不另起一份文案。
    // projectPath 是原始工作区路径，用来补出「项目 easyStory」里的名字。
    .map((target) => ({
      id: installTargetId(target),
      source: target.source,
      label: skillScopeLabel({ source: target.source, cwd: target.projectPath }),
      scope: target.scope === 'project' ? 'project' : 'global',
      root: target.root,
      // wire 上的目标引用（source + root + projectPath）：服务端拿自己算出的目标集合核对。
      projectPath: target.projectPath,
      // 只用于**过滤**掉只读位置（服务端仍会独立判定一次，不接受载荷里的 writable）。
      writable: target.writable !== false,
      // exists=false：目录还没建。**照样可装**（宿主 importSkill 会 mkdir -p），
      // 但要在选项里说清楚，别让人以为选了个坏位置。
      exists: target.exists !== false,
      pending: target.exists === false,
    }))
    // 展示顺序：**全局在前、项目在后**（用户级是默认视角，与作用域药丸同一套语义），
    // 组内按宿主 rank。这是**面板的**呈现顺序，与宿主返回的顺序（纯 rank）故意不同：
    // host 的 rank 是「谁被优先采纳」，不是「用户先看到谁」。
    .sort((left, right) => {
      if (left.scope !== right.scope) return left.scope === 'global' ? -1 : 1
      return sourceRank(left.source) - sourceRank(right.source)
    })
}

/**
 * 区分「宿主没提供这个接口」与「上游失败」。
 *
 * 为什么必须分开：新版面板在老宿主进程上跑时，`skillHubSearch` 这个 endpoint 根本不存在，
 * wire 直接 404。把它显示成「skillhub.cn 不可用」是**误报**——上游一次都没被访问过，
 * 用户会去查网络/上游，而真正要做的是重启宿主加载新版插件。
 *
 * 判据取自 wire 的实际形状（真机抓到过）：
 *   client api: skillsManager/skillHubSearch failed: transport failure for
 *   /api/skillsManager/skillHubSearch: HTTP 404
 * 也就是「transport failure」/「HTTP 404」这两个网关用词。这里没有更好的办法：
 * 网关不暴露能力自省（没有 methods() 之类的公开面），所以只能按这两个标记分类。
 * 分类错了最坏只是措辞不对（两条路径都不会假装成功）。
 *
 * @param {string} message - callSkills 返回的 error 原文。
 * @returns {'missing' | 'upstream'}
 */
function classifyHubError(message) {
  const text = String(message || '');
  return /transport failure|HTTP 404/i.test(text) ? 'missing' : 'upstream';
}

// These are the exact tokens written to args, not translated descriptions.
const itemPlaceholders = (item) => item.placeholders || [];

const McpMarketView = ({ call, busy, setBusy, onInstalled, scope, scopeKey, scopeName, scopeOptions, onScope, knownNames }) => {
  const isWorkspace = scope !== 'global' && scope !== undefined;
  const loadGeneration = useRef(0);
  const [catalog, setCatalog] = useState([]);
  const [loading, setLoading] = useState(false);
  // 错误卡片带**来源**而不是一句通用标题：这个面板里三种动作（读目录 / 安装 / 移除）都会往这里
  // 写，一律写成「读取目录失败」时，一次移除失败看起来像目录坏了（真机就是这么误导的），
  // 旁边那个「重试」其实只是重新读一次目录，跟用户想重试的那件事也不是同一件。
  const [error, setError] = useState(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [sort, setSort] = useState('default');
  const [onlyKeyless, setOnlyKeyless] = useState(false);

  // ⚠️ 目录的重载键必须是「作用域 + 该作用域当前的 serverName 集合」，不能只是「是不是项目」。
  // 真机实测两处都错在这一条上：
  //   1) 全局 ↔ 项目：`servers` 是**异步**到的。切过去的那一帧目录已经重载、而名字还是上一
  //      个作用域的，于是全局装过的条目被算成「本项目已配置」（实测显示「已配置 9 个」
  //      并给 9 个「移除」按钮，而那个项目一条配置都没有）。
  //   2) 项目 ↔ 项目：isWorkspace 不变 → loadCatalog 身份不变 → **目录根本不重载**，
  //      卡片停在上一个项目的已配置状态。
  // 把名字集合压成一个字符串进依赖，两处一起解决：名字到位后自动重算一次，
  // 而字符串相同就不会因为数组换了引用而空转。
  const knownNamesKey = (Array.isArray(knownNames) ? knownNames : [])
    .map((server) => server?.serverName)
    .filter((name) => typeof name === 'string' && name !== '')
    .sort()
    .join('|');

  const loadCatalog = useCallback(async () => {
    const generation = ++loadGeneration.current;
    setLoading(true); setError('');
    try {
      const res = await call('builtins');
      if (!res?.ok) throw new Error(res?.error || t('读取 MCP 目录失败'));
      if (generation !== loadGeneration.current) return;
      // 项目作用域：「已配置」必须以**这个项目自己的配置**为准，不能用 Host 那份
      // 全局 effective 的标记（理由与后果见 catalogForScope 的注释）。
      setCatalog(catalogForScope(res.builtins, { isWorkspace, knownNames }));
    } catch (e) {
      if (generation === loadGeneration.current) setError({ title: t('读取目录失败'), message: String(e?.message || e) });
    } finally {
      if (generation === loadGeneration.current) setLoading(false);
    }
  }, [call, isWorkspace, knownNames, knownNamesKey]);
  // 挂载即加载（市场模式才渲染这个组件），换作用域重新加载一遍：已配置状态是按作用域算的。
  useEffect(() => {
    setCatalog([]); setError(null);
    loadCatalog();
  }, [loadCatalog]);

  // 分类按目录里的首次出现顺序排列；标签取条目自带的 categoryLabel。
  const categoryCounts = new Map();
  for (const item of catalog) {
    const key = item.category || 'other';
    const entry = categoryCounts.get(key) || { label: pickCatalogText(item, 'categoryLabel') || key, count: 0 };
    entry.count += 1;
    categoryCounts.set(key, entry);
  }
  const categories = [...categoryCounts.keys()];

  // 「需不需要密钥」是用户最先要判断的事之一：免密的可以立刻装来试，要 Key 的得先申请。
  const needsKey = (item) => Array.isArray(item.envKeys) && item.envKeys.length > 0;
  // 连接参数（Redis 的 HOST/PORT、ClickHouse 的 HOST/USER）不是密钥，但同样要用户先准备，
  // 所以「只要免密钥」这个筛选项把它们也排除掉——否则 Redis 会被当成装上就能用。
  const needsConfig = (item) => Array.isArray(item.configKeys) && item.configKeys.length > 0;
  // 参数里含 <占位符>：装完要去编辑里替换，否则拿占位符当真实路径启动。
  // Show the exact token installed in args, never the translated display-only
  // placeholder: otherwise the user is instructed to replace a token that is absent.
  const needsArgs = (item) => Array.isArray(item.placeholders) && item.placeholders.length > 0;
  const readyToRun = (item) => !needsKey(item) && !needsConfig(item) && !needsArgs(item);

  const filtered = catalog.filter((item) => {
    if (category !== 'all' && (item.category || 'other') !== category) return false;
    if (onlyKeyless && !readyToRun(item)) return false;
    if (!query.trim()) return true;
    // 两种语言都进搜索域：英文界面下用户可能按中文名找，反之亦然。
    const haystack = [item.label, item.labelEn, item.id, item.name, item.summary, item.summaryEn, item.vendor, item.vendorEn, item.access, item.accessEn]
      .filter(Boolean).join(' ').toLowerCase();
    return haystack.includes(query.trim().toLowerCase());
  });
  const visible = sort === 'installed'
    ? [...filtered].sort((a, b) => Number(a.installed || false) - Number(b.installed || false))
    : sort === 'name'
      ? [...filtered].sort((a, b) => String(a.label).localeCompare(String(b.label), 'zh-Hans-CN'))
      : filtered;

  const remove = async (item) => {
    setBusy(true); setError(null);
    try {
      // Host 的移除是单数 RPC、按 serverName 定位。一条目录项可能以多个名字装过（用户改过名），
      // 所以逐个移除；任一失败都如实报出来——静默跳过会让「移除」看着成功、实际留下半条配置。
      const names = item.installedAs && item.installedAs.length ? item.installedAs : [item.name];
      const notes = [];
      for (const name of names) {
        // 两个方法的 wire 形状**不同**，不能照着写成一个对象：
        //   removeWorkspaceServer 收一个 payload（wire `payload`），传对象；
        //   removeServer 收**标量 name**（wire `name`），传字符串。
        // 客户端代理按位置把实参映射到 `parameters[i].wire`（dsh-api-gateway 的
        // ClientRemote.invoke），所以 `removeServer({ name })` 到宿主就是 `{ name: { name } }`，
        // 被 name 的 String codec 拦下——真机报 `wire field "name" failed boundary validation`，
        // 「移除」永远失败（而面板把这条错误显示成「读取目录失败」，更像目录坏了）。
        const res = isWorkspace
          ? await call('removeWorkspaceServer', { wsPath: scope, name })
          : await call('removeServer', name);
        if (!res?.ok) throw new Error(res?.error || t('移除失败：{name}', { name }));
        // 宿主那句 note 里带着「还剩下几条同名条目、要重启宿主才会重连」——直接覆盖成
        // 「已移除 xxx」会把这唯一的线索丢掉，用户随后仍然看到失败日志，只会以为没删掉。
        if (typeof res.note === 'string' && res.note.trim() !== '') notes.push(res.note);
      }
      onInstalled({ note: notes.length ? notes.join('；') : t('已移除 {names}', { names: names.join(t('、')) }) });
      await loadCatalog();
    } catch (e) {
      setError({ title: t('移除失败'), message: String(e?.message || e) });
    } finally {
      setBusy(false);
    }
  };
  const install = async (ids) => {
    if (!ids || !ids.length) return;
    setBusy(true); setError(null);
    try {
      const res = isWorkspace
        ? await call('installWorkspaceBuiltins', { wsPath: scope, ids })
        : await call('installBuiltins', { ids });
      if (!res?.ok) throw new Error(res?.error || t('安装 MCP 失败'));
      onInstalled(res);
      await loadCatalog();
    } catch (e) {
      setError({ title: t('安装失败'), message: String(e?.message || e) });
    } finally {
      setBusy(false);
    }
  };

  const installedCount = catalog.filter((item) => item.installed).length;
  const cardOf = (item) => {
    const http = item.transport === 'streamable-http';
    const catVis = MARKET_CATEGORY_VISUALS[item.category] || { icon: 'box', tone: 'neutral' };
    const iconName = item.installed ? 'check' : catVis.icon;
    const iconTone = item.installed ? 'ok' : catVis.tone;
    // 与技能面的市场卡片同一个原语（.dsh-mcp-mcard）：
    //   左边一个按类别着色的中性几何图标块（绝不伪造第三方品牌 logo）/ 名字 + 来源 / 一句说明 / 标签 / 底栏。
    return h('div', {
      key: item.id,
      className: 'dsh-mcp-mcard' + (item.installed ? ' installed' : ''),
    },
      h('div', { className: 'dsh-mcp-mcard-top' },
        h('div', { className: 'dsh-mcp-mcard-icon tone-' + iconTone }, h(Icon, { d: ICONS[iconName], size: 16 })),
        h('div', { className: 'dsh-mcp-mcard-main' },
          h('div', { className: 'dsh-mcp-mcard-name' }, pickCatalogText(item, 'label')),
          h('div', { className: 'dsh-mcp-mcard-meta' },
            item.vendor ? h('span', null, pickCatalogText(item, 'vendor')) : null,
            h('span', null, http ? 'streamable-http' : 'stdio'),
          ),
        ),
      ),
      h('div', { className: 'dsh-mcp-mcard-desc', title: pickCatalogText(item, 'summary') }, pickCatalogText(item, 'summary')),
      h('div', { className: 'dsh-mcp-mcard-tags' },
        item.categoryLabel ? h(Badge, null, pickCatalogText(item, 'categoryLabel')) : null,
        item.installed
          ? h(Badge, { cls: 's-on' }, t('已配置'))
          : (needsKey(item)
            ? h(Badge, null, t('需密钥'))
            : needsConfig(item)
              // 连接参数与密钥分开说：Redis / ClickHouse 是本机服务，标成「需密钥」会让人
              // 以为要去申请账号。
              ? h(Badge, null, t('需连接信息'))
              : h(Badge, { cls: 's-off' }, t('免密钥'))),
        // 项目作用域下：全局装过、但这个项目没有。说清楚而不是假装它已在这个项目里——
        // 装一份项目副本是完全合理的动作，用户需要知道「全局那份还在」。
        !item.installed && item.globallyInstalled ? h(Badge, { cls: 's-lock' }, t('全局已装')) : null,
        // 含 <占位符> 的条目（如 filesystem 的「允许访问的目录」）装完**不能直接用**：
        // 拿占位符当真实参数启动一定失败。这里如实标出来，别让用户以为装完就好了。
        needsArgs(item) ? h(Badge, { cls: 's-err' }, t('需填参数')) : null,
      ),
      h('div', { className: 'dsh-mcp-mcard-access', title: pickCatalogText(item, 'access') }, pickCatalogText(item, 'access')),
      needsArgs(item)
        ? h('div', { className: 'dsh-mcp-mcard-note' }, t('安装后需编辑，替换 {names}', { names: itemPlaceholders(item).join(t('、')) }))
        : null,
      // 把要填的变量名直接写出来。只说「需密钥」等于没说——用户知道要申请，却不知道
      // 填进哪个名字（ClickHouse 要 4 个变量，Redis 要 HOST/PORT）。
      needsKey(item) || needsConfig(item)
        ? h('div', { className: 'dsh-mcp-mcard-vars' },
            needsKey(item) ? h('span', null, t('密钥：{names}', { names: item.envKeys.join(t('、')) })) : null,
            needsConfig(item) ? h('span', null, t('连接：{names}', { names: item.configKeys.join(t('、')) })) : null,
          )
        : null,
      h('div', { className: 'dsh-mcp-mcard-foot' },
        h('span', { className: 'dsh-mcp-mcard-stat' + (needsArgs(item) ? ' err' : '') },
          item.installed
            ? t('已写入{scope}', { scope: isWorkspace ? t('本项目配置') : t('全局配置') })
            : (needsArgs(item)
              ? t('需先填参数')
              : (!item.installed && item.globallyInstalled ? t('全局已装 · 可加一份项目副本') : t('可直接安装')))),
        h('div', { className: 'dsh-mcp-mcard-actions' },
          item.installed
            ? h(Btn, { cls: 'danger sm', disabled: busy, onClick: () => remove(item), children: t('移除') })
            : h(Btn, { cls: 'primary sm', disabled: busy, onClick: () => install([item.id]), children: t('安装') }),
          item.homepage
            ? h('a', {
              className: 'dsh-mcp-btn sm',
              href: item.homepage,
              target: '_blank',
              rel: 'noreferrer',
              title: t('打开官方文档'),
              children: t('文档'),
            })
            : null,
        ),
      ),
    );
  };

  return h('div', { className: 'dsh-mcp-market-view', role: 'region', 'aria-label': t('MCP 发现市场') },
    h('div', { className: 'dsh-mcp-market-toolbar' },
      h('div', { className: 'dsh-mcp-market-head' },
        h('div', { className: 'dsh-mcp-chips', role: 'tablist', 'aria-label': t('按分类浏览') },
          h('button', {
            type: 'button', role: 'tab', 'aria-selected': category === 'all',
            className: 'dsh-mcp-chip' + (category === 'all' ? ' sel' : ''),
            onClick: () => setCategory('all'),
          }, t('全部'), h('span', { className: 'dsh-mcp-chip-count' }, catalog.length)),
          categories.map((key) => h('button', {
            key, type: 'button', role: 'tab', 'aria-selected': category === key,
            className: 'dsh-mcp-chip' + (category === key ? ' sel' : ''),
            onClick: () => setCategory(key),
          }, categoryCounts.get(key).label, h('span', { className: 'dsh-mcp-chip-count' }, categoryCounts.get(key).count))),
        ),
        h('div', { className: 'dsh-mcp-market-tools' },
          h('div', { className: 'dsh-mcp-search' },
            h(Icon, { d: ICONS.search }),
            h('input', {
              type: 'search',
              placeholder: t('搜索服务、用途或提供方…'),
              value: query,
              'aria-label': t('搜索 MCP 服务'),
              onChange: (e) => setQuery(e.target.value),
            }),
          ),
          // 「安装到」：市场模式下**唯一**的作用域入口（已安装模式用药丸，两者写同一份 state）。
          // 原型有这一项，第一版漏了——结果是「装到哪」只在脚注里用一行小字说，
          // 而用户真正需要的是在按「安装」之前能改它。
          h('div', { className: 'dsh-mcp-market-scope' },
            h('span', null, t('安装到')),
            h(Select, {
              value: scopeKey ?? scope,
              'aria-label': t('安装到哪个作用域'),
              options: scopeOptions.map((option) => ({ value: option.key, label: option.label, title: option.title })),
              onChange: (e) => onScope(e.target.value),
            }),
          ),
        ),
      ),
    ),
    // 目录说明：装到哪里是这一屏最要紧的事实（写错作用域等于装了个用不上的服务）。
    h('div', { className: 'dsh-mcp-market-section' },
      h('b', null, t('内置 MCP 目录')),
      h('span', null, loading
        ? t('正在读取目录…')
        : t('{total} 个服务 · 已配置 {installed} 个 · 装入{scope}', { total: catalog.length, installed: installedCount, scope: isWorkspace ? t('本项目 {name}', { name: scopeName }) : t('全局配置') })),
    ),
    h('div', { className: 'dsh-mcp-market-filters' },
      h('div', { className: 'dsh-mcp-market-sort' }, t('排序'),
        h(Select, {
          value: sort,
          'aria-label': t('排序方式'),
          options: [
            { value: 'default', label: t('默认') },
            { value: 'installed', label: t('未配置优先') },
            { value: 'name', label: t('名称') },
          ],
          onChange: (e) => setSort(e.target.value),
        }),
      ),
      h('label', null,
        h('input', { type: 'checkbox', checked: onlyKeyless, onChange: (e) => setOnlyKeyless(e.target.checked) }),
        t('只要免密钥'),
      ),
      h('span', null, t('显示 {visible} / {total}', { visible: visible.length, total: catalog.length })),
    ),
    h('div', { className: 'dsh-mcp-grid' },
      error
        ? h(Notice, {
          tone: 'err', icon: 'warn', title: error.title, children: error.message,
          actions: [h(Btn, { key: 'retry', cls: 'sm', disabled: loading || busy, onClick: loadCatalog, children: loading ? t('重试中…') : t('重试') })],
        })
        : null,
      !error && !loading && !visible.length
        ? h('div', { className: 'dsh-mcp-market-empty' }, catalog.length ? t('没有匹配的服务，换个关键词或分类试试') : t('目录是空的'))
        : null,
      visible.map(cardOf),
    ),
    h('div', { className: 'dsh-skills-note' },
      h('b', null, t('收录 ≠ 背书。')),
      t('内置目录只保证「命令与协议形态已核对」，不审查服务端行为。装上之前请确认来源可信——尤其是需要密钥或连接信息的那些。'),
    ),
  );
};

const sourceImportNames = (row) => (row.entries || []).filter((entry) => !entry.error).map((entry) => entry.name);
// 只在界面上提示「这条来源带了会被掩码的字段」。具体值一律留在 Host：Host 只给字段名。
const sourceMaskedFields = (row) => [...new Set((row.entries || []).flatMap((entry) => entry.maskedFields || []))];
// 环境变量名不算秘密（值才是），但缺值会让导入后的那个位置变成空字符串，得先说。
const sourceMissingEnv = (row) => [...new Set((row.entries || []).flatMap((entry) => entry.missingEnv || []))];

const JsonImportModal = ({ open, onClose, call, busy, setBusy, onImported, scope, scopeName }) => {
  const isWorkspace = scope !== 'global' && scope !== undefined;
  const [text, setText] = useState('');
  const [mode, setMode] = useState('merge');
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const [sources, setSources] = useState([]);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [sourcesError, setSourcesError] = useState('');
  const [source, setSource] = useState(null);
  const [sourcePreview, setSourcePreview] = useState(null);
  const clearSource = () => { setSource(null); setSourcePreview(null); };
  // 项目标签同时决定「扫哪些项目级来源」与「写到哪个项目」，与粘贴路径的分工一致。
  // 注意：这个对象每次渲染都是新的，**不能**进 useCallback 的依赖——那会让 loadSources
  // 每渲染换一次身份、扫描无限重跑。loadSources 里按 isWorkspace/scope 原值重建一份。
  const scopePayload = isWorkspace ? { wsPath: scope } : {};
  const loadSources = useCallback(async () => {
    setSourcesLoading(true); setSourcesError('');
    try {
      const res = await call('scanImportSources', isWorkspace ? { wsPath: scope } : {});
      if (!res?.ok) throw new Error(res?.error || t('读取本机客户端配置失败'));
      setSources(res.sources || []);
    } catch (e) { setSourcesError(String(e?.message || e)); }
    finally { setSourcesLoading(false); }
  }, [call, isWorkspace, scope]);
  useEffect(() => { if (open) { setPreview(null); setError(''); } }, [open]);
  useEffect(() => {
    if (!open) { setSources([]); setSourcesError(''); clearSource(); return; }
    loadSources();
  }, [open, loadSources]);
  if (!open) return null;
  // 选中来源后，来源导入优先于粘贴内容：两者不会同时在生效状态。
  const pickSource = async (row) => {
    const names = sourceImportNames(row);
    if (row.error || !names.length) { setError(row.error || t('这条配置里没有可导入的 MCP')); return; }
    setBusy(true); setError(''); setPreview(null); clearSource();
    try {
      const res = await call('previewImportSource', { sourceId: row.sourceId, scope: row.scope, names, ...scopePayload });
      if (!res?.ok) throw new Error(res?.error || t('预览失败'));
      setSource(row); setSourcePreview(res);
    } catch (e) { setError(String(e?.message || e)); }
    finally { setBusy(false); }
  };
  const runPreview = async () => {
    setBusy(true); setError(''); clearSource();
    try {
      const res = isWorkspace
        ? await call('previewWorkspaceImport', { wsPath: scope, json: text, mode })
        : await call('previewImport', { json: text, mode });
      if (!res?.ok) throw new Error(res?.error || t('JSON 解析失败'));
      setPreview(res);
    } catch (e) { setError(String(e?.message || e)); }
    finally { setBusy(false); }
  };
  // 两条导入流程（粘贴 / 本机来源）只有「确认文案」与「调哪个 RPC」不同：把
  // 确认 → busy → RPC → 报错或收尾的骨架收在一处，避免两处各写一遍、改一处漏一处。
  const submitImport = async (confirmMessage, run) => {
    if (confirmMessage && !confirm(confirmMessage)) return;
    setBusy(true); setError('');
    try {
      const res = await run();
      if (!res?.ok) throw new Error(res?.error || t('导入失败'));
      onImported(res);
      onClose();
    } catch (e) { setError(String(e?.message || e)); }
    finally { setBusy(false); }
  };
  const replaceWarning = t('替换会删除{scope}', { scope: isWorkspace ? t('该项目') : t('当前 Web profile') });
  const applyImport = async () => {
    if (!preview) return runPreview();
    // 同名冲突不再让整批失败：Host 会跳过那几条并在预览的提示里写明，用户按需处理。
    return submitImport(
      mode === 'replace' ? t('{warning}中未出现在 JSON 里的 MCP。确认继续？', { warning: replaceWarning }) : '',
      () => (isWorkspace
        ? call('importWorkspaceJson', { wsPath: scope, json: text, mode })
        : call('importJson', { json: text, mode })),
    );
  };
  const applySourceImport = async () => {
    if (!source || !sourcePreview) return;
    return submitImport(
      mode === 'replace' ? t('{warning}中未出现在这份来源里的 MCP。确认继续？', { warning: replaceWarning }) : '',
      // 送出的是来源标识 + 条目名 + 预览时的内容指纹；路径与凭据都留在 Host 重算。
      () => call('importSource', {
        sourceId: source.sourceId,
        scope: source.scope,
        names: sourceImportNames(source),
        mode,
        contentHash: sourcePreview.contentHash,
        ...scopePayload,
      }),
    );
  };
  const activePreview = sourcePreview?.preview || preview;
  const summary = activePreview ? [
    t('新增：{names}', { names: activePreview.added?.join(', ') || t('无') }),
    t('更新：{names}', { names: activePreview.updated?.join(', ') || t('无') }),
    mode === 'replace' ? t('移除：{names}', { names: activePreview.removed?.join(', ') || t('无') }) : null,
    // 被跳过的同名条目（其他配置层占用、或来源里重名）由 Host 放进 warnings，这里只渲染一处，
    // 免得同一件事既显示"冲突"又显示"提示"。
    ...(activePreview.warnings || []).map((warning) => t('提示：{warning}', { warning })),
  ].filter(Boolean).join('\n') : '';
  // 来源列表已按当前层过滤（Host 侧保证）：全局标签只有全局来源，项目标签只有该项目的来源，
  // 所以行上不需要「（项目）」后缀，也不再需要用户自己判断「这一行会导到哪儿去」。
  const layerLabel = isWorkspace ? t('项目级') : t('全局');
  const layerHint = isWorkspace
    ? t('没检测到这个项目的项目级 MCP 配置（.mcp.json / .codex/config.toml / .pi/mcp.json / opencode.json 等），可在下面手动粘贴')
    : t('没检测到本机客户端的全局 MCP 配置（~/.claude.json / ~/.codex/config.toml / ~/.config/opencode/opencode.json 等），可在下面手动粘贴');
  return h('div', { className: 'dsh-mcp-overlay', onClick: (e) => e.target === e.currentTarget && onClose() },
    h(Dialog, { label: t('导入 MCP'), onClose },
      h('h3', null, t('导入 MCP{scope}', { scope: isWorkspace && scopeName ? t('（{name}）', { name: scopeName }) : '' })),
      h('div', { className: 'dsh-mcp-field dsh-mcp-source-box' },
        h('label', null, t('从本机客户端导入{layer}配置（只读，不修改它们的文件）', { layer: layerLabel })),
        sourcesLoading ? h('div', { className: 'dsh-mcp-source-detail' }, t('正在扫描本机客户端配置…')) : null,
        sourcesError ? h('div', { className: 'dsh-mcp-d-err' }, sourcesError) : null,
        !sourcesLoading && !sourcesError && !sources.length
          ? h('div', { className: 'dsh-mcp-source-detail' }, layerHint)
          : null,
        sources.length ? h('div', { className: 'dsh-mcp-source-list' }, sources.map((row) => {
          const names = sourceImportNames(row);
          const masked = sourceMaskedFields(row);
          const missingEnv = sourceMissingEnv(row);
          const detail = row.error || (names.length ? t('{count} 个 MCP：{names}', { count: names.length, names: names.join(', ') }) : t('没有可导入的 MCP'));
          return h('button', {
            key: row.key,
            type: 'button',
            className: 'dsh-mcp-source-row' + (source?.key === row.key ? ' sel' : ''),
            disabled: busy || !!row.error || !names.length,
            title: row.displayPath,
            onClick: () => pickSource(row),
          },
            h('span', { className: 'dsh-mcp-source-head' },
              h('span', { className: 'dsh-mcp-source-name' }, row.label),
              h('code', { className: 'dsh-mcp-source-path' }, row.displayPath),
            ),
            h('span', { className: 'dsh-mcp-source-detail' }, detail),
            masked.length ? h('span', { className: 'dsh-mcp-source-note' }, t('含需掩码字段：{names}（导入后在详情页可用眼睛查看）', { names: masked.join(t('、')) })) : null,
            missingEnv.length ? h('span', { className: 'dsh-mcp-source-warn' }, t('环境变量未设置：{names}（导入后该处会得到空值）', { names: missingEnv.join(t('、')) })) : null,
            row.warnings?.length ? h('span', { className: 'dsh-mcp-source-warn' }, t('{count} 条提示，导入时逐条列出', { count: row.warnings.length })) : null,
          );
        })) : null,
      ),
      h('div', { className: 'dsh-mcp-field' },
        h('label', null, t('或粘贴 JSON：支持 Claude/Cursor/Cline/Roo 的 mcpServers、VS Code 的 servers，以及单个 MCP 对象')),
        h('textarea', { className: 'dsh-mcp-import-json', value: text, onChange: (e) => { setText(e.target.value); setPreview(null); clearSource(); }, placeholder: '{\n  "mcpServers": {\n    "example": { "command": "npx", "args": ["-y", "example-mcp"] }\n  }\n}' }),
      ),
      h('div', { className: 'dsh-mcp-radio-row' },
        h('label', { className: mode === 'merge' ? 'sel' : '' }, h('input', { type: 'radio', checked: mode === 'merge', onChange: () => { setMode('merge'); setPreview(null); } }), t('合并（同名更新）')),
        h('label', { className: mode === 'replace' ? 'sel' : '' }, h('input', { type: 'radio', checked: mode === 'replace', onChange: () => { setMode('replace'); setPreview(null); } }), isWorkspace ? t('替换该项目') : t('替换当前 Profile')),
      ),
      summary ? h('div', { className: 'dsh-mcp-card dsh-mcp-import-preview' }, summary) : null,
      error ? h('div', { className: 'dsh-mcp-d-err' }, error) : null,
      h('div', { className: 'dsh-mcp-modal-actions' },
        h(Btn, { onClick: onClose, children: t('取消') }),
        source ? h(Btn, { onClick: () => { clearSource(); setError(''); }, disabled: busy, children: t('取消选择来源') }) : null,
        source
          ? h(Btn, { cls: 'primary', onClick: applySourceImport, disabled: busy || !sourcePreview, children: busy ? t('导入中…') : t('确认从来源导入') })
          : h(Btn, { onClick: runPreview, disabled: busy || !text.trim(), children: busy ? t('解析中…') : t('预览') }),
        source ? null : h(Btn, { cls: 'primary', onClick: applyImport, disabled: busy || !text.trim(), children: preview ? t('确认导入') : t('解析并预览') }),
      ),
    ),
  );
};

// ── 导出项目配置 ─────────────────────────────────────────────────────────
// 只读快照，写入目标不在这里发生：拿到 JSON 的用户可以自己决定放进哪个工作区、或备份起来。
// 与「复制到…」的分工：这个功能把配置**给你**（可跨机器、可分享、可存档），凭据因此会经过浏览器；
// 同机搬运不需要这一点，用复制即可（那条路凭据不出 Host）。
const WorkspaceExportModal = ({ open, onClose, call, scope, scopeName }) => {  const [state, setState] = useState({ phase: 'loading' });
  const [note, setNote] = useState('');
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setState({ phase: 'loading' });
    setNote('');
    (async () => {
      try {
        // 两个数据源、同一个形状：项目层读 <工作区>/.dsh/mcp.json，全局层读 profile patch 里的
        // managed 条目。客户端只需要知道"问哪个方法"，其余字段（count/excluded/json）含义一致。
        const res = scope === 'global'
          ? await call('exportGlobalJson')
          : await call('exportWorkspaceJson', { wsPath: scope });
        if (cancelled) return;
        if (!res?.ok) throw new Error(res?.error || t('导出失败'));
        setState({ phase: 'ready', data: res });
      } catch (e) {
        if (!cancelled) setState({ phase: 'error', error: String(e?.message || e) });
      }
    })();
    return () => { cancelled = true; };
  }, [open, call, scope]);
  if (!open) return null;
  const data = state.phase === 'ready' ? state.data : null;
  // excluded 可能缺席（HMR 期间新旧代次短暂重叠）：只读它自己的字段，不让一次 undefined
  // 把整个面板打崩——面板崩了用户连重载都点不到。
  const excluded = data && Array.isArray(data.excluded) ? data.excluded : [];
  const json = data ? data.json : '';
  const download = () => {
    const filename = exportFileName(data.name);
    try {
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      setNote(t('已开始下载 {filename}', { filename }));
    } catch (e) {
      setNote(t('下载失败：{error}（可改用「复制 JSON」）', { error: String(e?.message || e) }));
    }
  };
  return h('div', { className: 'dsh-mcp-overlay', onClick: (e) => e.target === e.currentTarget && onClose() },
    h(Dialog, { label: t('导出项目 MCP'), onClose },
      h('h3', null, scope === 'global'
        ? t('导出全局 MCP')
        : t('导出项目 MCP{scope}', { scope: scopeName ? t('（{name}）', { name: scopeName }) : '' })),
      state.phase === 'loading' ? h('div', { className: 'dsh-mcp-source-detail' }, t('正在读取项目配置…')) : null,
      state.phase === 'error' ? h('div', { className: 'dsh-mcp-d-err' }, state.error) : null,
      data ? h(React2.Fragment, null,
        h('div', { className: 'dsh-mcp-field' },
          h('label', null, t('共 {count} 个 MCP{suffix}', { count: data.count, suffix: excluded.length ? t('，含 exclude（{names}）', { names: excluded.join(t('、')) }) : '' })),
          h('textarea', { className: 'dsh-mcp-import-json', readOnly: true, value: json, onFocus: (e) => e.target.select() }),
        ),
        h('div', { className: 'dsh-mcp-log warn' }, scope === 'global'
          // ⚠️ 全局层的警告**不能**照抄项目层：patch 里存的是**求值后**的实际值
          // （toMcpClientConfig 用 evaluateEnvExpression），所以面板添加过的 env/header 在这里
          // 已经是明文，导出只能如实给出；而手写的 `!!js process.env.X` 仍会被转回 `${X}`。
          // 两条路混在同一份文件里，所以文案必须把这两种情况都说出来。
          ? t('这是全局层的完整配置。⚠️ 字面写入的凭据会原样出现在这里，请按密钥对待。!!js 表达式保留源码；展示和导出不会把它求值为实际值。')
          : t('这是完整配置：字面写死的凭据（URL 里的 token、字面 header / env 值）会原样出现在这里，请按密钥对待。用 ${VAR} 引用的位置保持引用写法，不会被解析成明文。')),
        h('div', { className: 'dsh-mcp-source-detail' }, scope === 'global'
          ? t('格式与 .dsh/mcp.json 一致：可以放进目标工作区的 .dsh/mcp.json，或用「导入 MCP」粘贴回来（粘贴到全局层就是同名更新）。全局层没有 exclude（那是项目屏蔽全局 MCP 的字段）。')
          : t('格式与 .dsh/mcp.json 一致：可以直接放进目标工作区的 .dsh/mcp.json，或用「导入 MCP」粘贴回来（粘贴只读取 mcpServers，exclude 需要手动设）。')),
      ) : null,
      note ? h('div', { className: 'dsh-mcp-source-detail' }, note) : null,
      h('div', { className: 'dsh-mcp-modal-actions' },
        h(Btn, { onClick: onClose, children: t('关闭') }),
        data ? h(Btn, { onClick: () => copyText(json).then((ok) => setNote(ok ? t('已复制 JSON 到剪贴板') : t('复制失败，请手动全选复制'))), children: t('复制 JSON') }) : null,
        data ? h(Btn, { cls: 'primary', onClick: download, children: t('下载文件') }) : null,
      ),
    ),
  );
};


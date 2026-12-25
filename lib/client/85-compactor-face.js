// ── 输出精简面（「精简」能力层）──────────────────────────────────────────────
//
// 只经 outputCompactor RPC 命名空间读写宿主状态，不耦合 MCP / ToolSearch / Skills。
// 常量表只存中文原文，渲染点过 t()（满足 test/client-i18n.test.mjs）。

const COMPACTOR_MODE_OPTIONS = [
  {
    id: 'off',
    label: '关闭',
    description: '零介入 · 零开销',
    about: '默认状态，零介入、零额外工具定义开销。',
  },
  {
    id: 'shadow',
    label: '仅记录（Shadow）',
    description: '试跑统计 · 不改输出',
    about: '试跑匹配与精简并统计收益，不改动模型看到的输出。',
  },
  {
    id: 'active',
    label: '启用',
    description: '精简白名单 · 旁存原文',
    about: '精简白名单命令的输出，原文按需旁存并支持范围召回。',
  },
];

const COMPACTOR_CATEGORY_ORDER = ['test', 'git', 'diagnostics', 'build', 'cloud', 'data', 'generic'];

const COMPACTOR_CATEGORY_LABELS = {
  test: '测试运行器',
  git: 'Git 版本控制',
  diagnostics: '类型与静态检查',
  build: '包管理与构建',
  cloud: '容器与云原生',
  data: '结构化数据',
  generic: '通用净化',
};

const COMPACTOR_FILTER_META = {
  'pytest-v1': {
    category: 'test',
    label: 'Pytest 失败摘要',
    description: '保留全部失败节点名与精确计数，折叠冗长栈帧与通过进度；解析存疑自动回退原文。',
  },
  'node-test-v1': {
    category: 'test',
    label: 'Node 测试摘要',
    description: '保留全部失败用例名、位置与断言要点，折叠通过列表与内部栈帧；计数不符自动回退原文。',
  },
  'vitest-v1': {
    category: 'test',
    label: 'Vitest 测试摘要',
    description: '保留全部失败用例与文件/测试计数，折叠代码框与通过文件列表；未捕获错误自动回退原文。',
  },
  'cargo-test-v1': {
    category: 'test',
    label: 'Cargo 测试摘要',
    description: '兼容 cargo test 与 cargo nextest，保留全部失败测试名与 panic 位置，折叠编译进度与通过用例；保留全部编译器告警。',
  },
  'go-test-v1': {
    category: 'test',
    label: 'Go 测试摘要',
    description: '保留全部失败包与用例诊断，折叠冗长的 RUN/PASS 进度行；构建失败自动回退原文。',
  },
  'jest-v1': {
    category: 'test',
    label: 'Jest 测试摘要',
    description: '保留全部失败用例名、定位与断言要点，折叠通过套件与代码框；计数不符自动回退原文。',
  },
  'js-e2e-test-v1': {
    category: 'test',
    label: 'Playwright / Mocha 摘要',
    description: '覆盖 Playwright 与 Mocha 测试，保留全部失败用例与关键断言/超时线索，折叠通过列表与内部栈帧。',
  },
  'dotnet-test-v1': {
    category: 'test',
    label: '.NET 测试摘要',
    description: '适用于 dotnet test，保留全部失败用例、错误说明与源码行号，折叠还原/编译与框架栈帧。',
  },
  'jvm-test-v1': {
    category: 'test',
    label: 'Maven / Gradle 测试摘要',
    description: '仅精简 Maven Surefire 与 Gradle 结构化测试汇总及失败段，保留全部失败/错误项，绝不截断普通日志。',
  },
  'git-diff-v1': {
    category: 'git',
    label: 'Git Diff 分层精简',
    description: '小 diff 原样放行；自动折叠 lockfile，保留全部变更路径、hunk 头与精确增删行数。',
  },
  'git-log-v1': {
    category: 'git',
    label: 'Git Log 提交摘要',
    description: '保留每条提交哈希、日期、作者、主题与变更汇总，折叠正文与柱状图；带补丁参数自动放行。',
  },
  'git-status-v1': {
    category: 'git',
    label: 'Git Status 去套话',
    description: '保留分支信息与全部暂存/未暂存/未跟踪路径，零截断，仅去除提示套话。',
  },
  'tsc-v1': {
    category: 'diagnostics',
    label: 'TypeScript 诊断摘要',
    description: '保留全部 file:line:col TS 错误码与说明，折叠彩色源码框；错误计数不符自动回退原文。',
  },
  'eslint-v1': {
    category: 'diagnostics',
    label: 'ESLint 诊断摘要',
    description: '保留全部行列、级别、规则名与说明，严格校验错误/告警总数，折叠排版空白与修复提示。',
  },
  'ruff-v1': {
    category: 'diagnostics',
    label: 'Ruff 诊断摘要',
    description: '保留全部规则码与定位信息，折叠多行 ASCII 源码框与修复提示；计数不符自动回退原文。',
  },
  'cargo-check-v1': {
    category: 'diagnostics',
    label: 'Cargo 编译检查摘要',
    description: '适用于 cargo check/clippy/build，保留全部 error/warning 与定位，折叠编译进度与源码框。',
  },
  'python-types-v1': {
    category: 'diagnostics',
    label: 'Mypy / Pyright 类型诊断',
    description: '覆盖 mypy、pyright 与 basedpyright，保留全部错误/告警与定位，严格校验计数并折叠源码片段与说明。',
  },
  'js-lint-v1': {
    category: 'diagnostics',
    label: 'Biome / Oxlint 诊断',
    description: '覆盖 biome check/lint 与 oxlint，保留全部规则码、行列与消息，折叠盒绘代码框与修复提示。',
  },
  'go-diag-v1': {
    category: 'diagnostics',
    label: 'Go 静态检查与编译诊断',
    description: '覆盖 golangci-lint、go vet 与 go build，保留全部 file:line:col 诊断与规则名，折叠代码片段。',
  },
  'native-build-v1': {
    category: 'diagnostics',
    label: 'C/C++ 与 .NET 编译诊断',
    description: '覆盖 dotnet build、gcc/clang、cmake 与 make，去重并保留全部 error/warning 与定位，折叠进度与下划线。',
  },
  'pkg-manager-v1': {
    category: 'build',
    label: '包管理安装与审计摘要',
    description: '覆盖 npm/pnpm/yarn/bun/pip/uv 的 install/ci/sync/audit/outdated，去除下载进度条，保留全部告警、漏洞与版本表。',
  },
  'web-build-v1': {
    category: 'build',
    label: '前端构建产物摘要',
    description: '覆盖 vite、next、webpack 与 tsup 构建输出，折叠模块转换进度，保留全部产物包体积、路由与告警。',
  },
  'docker-v1': {
    category: 'cloud',
    label: 'Docker 表格与构建摘要',
    description: '覆盖 docker ps/images/compose ps/build，紧凑对齐全部行零丢列，折叠 BuildKit 缓存与传输进度。',
  },
  'kubectl-v1': {
    category: 'cloud',
    label: 'Kubernetes / Helm 表格',
    description: '覆盖 kubectl get/events 与 helm list，去除固定列宽空白填充，100% 无损保留每一行资源字段。',
  },
  'gh-cli-v1': {
    category: 'cloud',
    label: 'GitHub CLI 摘要',
    description: '覆盖 gh pr/issue/run 的 list/view/checks，紧凑排版全部条目与元数据，自动放行 --json/--jq。',
  },
  'terraform-v1': {
    category: 'cloud',
    label: 'Terraform Plan 摘要',
    description: '去除刷新状态与套话说明，保留全部资源变更动作、Plan 汇总计数与告警/错误诊断。',
  },
  'json-toon-v1': {
    category: 'data',
    label: 'TOON 无损表格化（JSON / MCP）',
    description: '将纯文本 mcp__* 与非源码 Shell JSON 中的均匀对象数组转为严格可逆无损的 TOON 表格，保留图片块且不触碰文件读取。',
  },
  'terminal-clean-v1': {
    category: 'generic',
    label: '通用终端净化（兜底）',
    description: '兜底链式命令、管道、多行脚本、未枚举 CLI 与后台 job_output（绕开文件读取）；剥 ANSI、折叠进度条、合并重复行并折叠超长 base64。',
  },
};

function formatCompactorBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1) + ' MB';
  if (bytes >= 1024) return (bytes / 1024).toFixed(bytes >= 100 * 1024 ? 0 : 1) + ' KB';
  return String(Math.round(bytes)) + ' B';
}

function formatCompactorTokens(tokens) {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens < 0) return '—';
  if (tokens >= 1000000) return (tokens / 1000000).toFixed(tokens >= 10000000 ? 0 : 1) + 'M';
  if (tokens >= 1000) return (tokens / 1000).toFixed(tokens >= 100000 ? 0 : 1) + 'K';
  return String(Math.round(tokens));
}

function formatCompactorShortDate(isoDate) {
  if (typeof isoDate !== 'string') return '';
  const parts = isoDate.split('-');
  return parts.length === 3 ? parts[1] + '-' + parts[2] : isoDate;
}

function compactorSavingsRate(rawBytes, savedBytes) {
  if (typeof rawBytes !== 'number' || rawBytes <= 0 || typeof savedBytes !== 'number' || savedBytes <= 0) return null;
  const pct = Math.min(100, Math.round((savedBytes / rawBytes) * 100));
  return pct + '%';
}

function compactorRecallRate(replaced, recalled) {
  if (typeof replaced !== 'number' || replaced <= 0 || typeof recalled !== 'number' || recalled < 0) return null;
  const pct = Math.round((recalled / replaced) * 100);
  return pct + '%';
}

function useCompactorState({ call, flash }) {
  const [status, setStatus] = useState(null);
  const [settings, setSettings] = useState(null);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState('');
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const load = useCallback(async (notify = false) => {
    if (typeof call !== 'function') {
      if (!mountedRef.current) return;
      setLoading(false);
      setError(t('输出精简服务未连接'));
      return;
    }
    setLoading(true);
    try {
      const [statusRes, settingsRes, statsRes] = await Promise.all([
        call('status'),
        call('settings'),
        call('stats'),
      ]);
      if (!mountedRef.current) return;
      if (!statusRes?.ok) throw new Error(statusRes?.error || t('读取输出精简状态失败'));
      if (!settingsRes?.ok) throw new Error(settingsRes?.error || t('读取输出精简配置失败'));
      if (!statsRes?.ok) throw new Error(statsRes?.error || t('读取输出精简统计失败'));
      setStatus(statusRes);
      setSettings(settingsRes.settings || null);
      setStats(statsRes);
      setError('');
      if (notify && flash) flash(t('已刷新输出精简状态'));
    } catch (err) {
      if (!mountedRef.current) return;
      setError(String(err?.message || err));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [call, flash]);

  useEffect(() => { load(false); }, [load]);

  const applySettings = useCallback(async (patch, successMessage) => {
    if (typeof call !== 'function') return;
    setSaving(true);
    setError('');
    try {
      const res = await call('updateSettings', { settings: patch });
      if (!mountedRef.current) return;
      if (!res?.ok) throw new Error(res?.error || t('保存输出精简配置失败'));
      if (res.settings) setSettings(res.settings);
      setStatus((prev) => (prev ? {
        ...prev,
        mode: res.settings?.mode ?? prev.mode,
        filters: Array.isArray(res.settings?.filters) ? res.settings.filters : prev.filters,
        recallToolRegistered: typeof res.recallToolRegistered === 'boolean' ? res.recallToolRegistered : prev.recallToolRegistered,
      } : prev));
      const diag = Array.isArray(res.diagnostics) && res.diagnostics.length > 0 ? res.diagnostics[0] : '';
      if (flash) flash(diag ? t('{message} · 提示：{detail}', { message: successMessage, detail: diag }) : successMessage, diag ? 'warn' : 'ok');
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = String(err?.message || err);
      setError(msg);
      if (flash) flash(msg, 'err');
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }, [call, flash]);

  const setMode = useCallback((nextMode) => {
    if (!nextMode || nextMode === (settings?.mode ?? status?.mode)) return;
    const option = COMPACTOR_MODE_OPTIONS.find((item) => item.id === nextMode);
    applySettings({ mode: nextMode }, t('已切换为「{mode}」', { mode: t(option ? option.label : nextMode) }));
  }, [settings, status, applySettings]);

  const toggleFilter = useCallback((filterId, enabled) => {
    const current = Array.isArray(settings?.filters) ? settings.filters : [];
    const next = enabled
      ? (current.includes(filterId) ? current : [...current, filterId])
      : current.filter((item) => item !== filterId);
    applySettings(
      { filters: next },
      enabled ? t('已启用过滤器 {name}', { name: filterId }) : t('已关闭过滤器 {name}', { name: filterId }),
    );
  }, [settings, applySettings]);

  const setAllFilters = useCallback((nextFilters) => {
    const list = Array.isArray(nextFilters) ? nextFilters : [];
    applySettings(
      { filters: list },
      list.length > 0
        ? t('已启用全部 {count} 个过滤器', { count: list.length })
        : t('已关闭全部过滤器'),
    );
  }, [applySettings]);

  const toggleCategoryFilters = useCallback((categoryLabel, ids, enabled) => {
    const current = Array.isArray(settings?.filters) ? settings.filters : [];
    const idSet = new Set(ids);
    const next = enabled
      ? [...current, ...ids.filter((id) => !current.includes(id))]
      : current.filter((id) => !idSet.has(id));
    applySettings(
      { filters: next },
      enabled
        ? t('已启用分类「{category}」（{count} 项）', { category: categoryLabel, count: ids.length })
        : t('已关闭分类「{category}」', { category: categoryLabel }),
    );
  }, [settings, applySettings]);

  const toggleRecall = useCallback((enabled) => {
    applySettings(
      { recall: { enabled } },
      enabled ? t('已开启原文旁存与召回') : t('已关闭原文旁存与召回'),
    );
  }, [applySettings]);

  const clearSidecar = useCallback(async () => {
    if (typeof call !== 'function') return;
    setClearing(true);
    setError('');
    try {
      const res = await call('clearSidecar');
      if (!mountedRef.current) return;
      if (!res?.ok) throw new Error(res?.error || t('清空原文旁存失败'));
      if (res.sidecar) {
        setStatus((prev) => (prev ? { ...prev, sidecar: res.sidecar } : prev));
        setStats((prev) => (prev ? { ...prev, sidecar: res.sidecar } : prev));
      }
      if (flash) flash(t('已清空 {count} 条原文缓存', { count: res.removed ?? 0 }));
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = String(err?.message || err);
      setError(msg);
      if (flash) flash(msg, 'err');
    } finally {
      if (mountedRef.current) setClearing(false);
    }
  }, [call, flash]);

  return {
    status,
    settings,
    stats,
    loading,
    saving,
    clearing,
    error,
    load,
    setMode,
    toggleFilter,
    setAllFilters,
    toggleCategoryFilters,
    toggleRecall,
    clearSidecar,
  };
}

const CompactorFace = ({ call, flash }) => {
  const {
    status,
    settings,
    stats,
    loading,
    saving,
    clearing,
    error,
    load,
    setMode,
    toggleFilter,
    setAllFilters,
    toggleCategoryFilters,
    toggleRecall,
    clearSidecar,
  } = useCompactorState({ call, flash });
  const [searchQuery, setSearchQuery] = useState('');
  // 所有过滤器分类默认折叠：首屏只展示 7 行分类头，用户按需展开或搜索自动展开。
  const [openGroups, setOpenGroups] = useState({});

  const activeMode = settings?.mode ?? status?.mode ?? 'off';
  const enabledFilters = Array.isArray(settings?.filters) ? settings.filters : (Array.isArray(status?.filters) ? status.filters : []);
  const supportedFilters = Array.isArray(status?.supportedFilters) && status.supportedFilters.length > 0
    ? status.supportedFilters
    : Object.keys(COMPACTOR_FILTER_META);
  const specById = {};
  if (Array.isArray(status?.supportedFilterSpecs)) {
    for (const spec of status.supportedFilterSpecs) {
      if (spec && typeof spec.id === 'string') specById[spec.id] = spec;
    }
  }
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const categoryOrder = Array.isArray(status?.supportedCategories) && status.supportedCategories.length > 0
    ? status.supportedCategories
    : COMPACTOR_CATEGORY_ORDER;
  const groupedFilters = categoryOrder.map((category) => {
    const ids = supportedFilters.filter((filterId) => {
      const cat = specById[filterId]?.category ?? COMPACTOR_FILTER_META[filterId]?.category ?? 'test';
      return cat === category;
    });
    const visibleIds = normalizedQuery
      ? ids.filter((filterId) => {
        const meta = COMPACTOR_FILTER_META[filterId];
        const catLabel = t(COMPACTOR_CATEGORY_LABELS[category] ?? category);
        const haystack = [
          filterId,
          meta ? meta.label : '',
          meta ? t(meta.label) : '',
          meta ? meta.description : '',
          meta ? t(meta.description) : '',
          catLabel,
        ].join(' ').toLowerCase();
        return haystack.includes(normalizedQuery);
      })
      : ids;
    return { category, ids, visibleIds };
  }).filter((group) => group.ids.length > 0 && (!normalizedQuery || group.visibleIds.length > 0));
  const shownCount = groupedFilters.reduce((sum, group) => sum + group.visibleIds.length, 0);
  const allGroupsOpen = groupedFilters.length > 0 && groupedFilters.every((g) => openGroups[g.category] === true);
  const toggleGroupOpen = (category) => {
    setOpenGroups((prev) => ({ ...prev, [category]: !prev[category] }));
  };
  const setAllGroupsOpen = (open) => {
    const next = {};
    for (const cat of categoryOrder) next[cat] = open;
    setOpenGroups(next);
  };
  const allEnabled = supportedFilters.length > 0 && supportedFilters.every((id) => enabledFilters.includes(id));
  const anyEnabled = enabledFilters.length > 0;
  const supportedTools = Array.isArray(status?.supportedTools) && status.supportedTools.length > 0
    ? status.supportedTools
    : ['pwsh', 'bash', 'job_output', 'mcp__*'];
  const recallPolicy = settings?.recall ?? { enabled: true, ttlHours: 72, maxTotalBytes: 32 * 1024 * 1024, maxEntryBytes: 256 * 1024 };
  const sidecar = stats?.sidecar ?? status?.sidecar ?? { count: 0, totalBytes: 0, directory: '' };
  const wasm = status?.wasm ?? null;
  const recallRegistered = status?.recallToolRegistered === true;

  const totalCalls = stats?.totalCalls ?? 0;
  const replaced = stats?.replaced ?? 0;
  const shadowMatches = stats?.shadowMatches ?? 0;
  const bypassed = stats?.bypassed ?? 0;
  const recalled = stats?.recalled ?? 0;
  const rawBytes = stats?.rawBytes ?? 0;
  const savedBytes = stats?.savedBytes ?? 0;
  const savedTokens = typeof stats?.savedTokens === 'number'
    ? stats.savedTokens
    : Math.round(savedBytes / 4);
  const shadowSavedTokens = typeof stats?.shadowSavedTokens === 'number' ? stats.shadowSavedTokens : 0;
  const daily = Array.isArray(stats?.daily) ? stats.daily : [];
  const dailyPeak = daily.reduce((max, day) => Math.max(max, day.savedTokens ?? 0, day.shadowSavedTokens ?? 0), 0);
  const todayEntry = daily.length > 0 ? daily[daily.length - 1] : null;
  const todayTokens = (todayEntry?.savedTokens ?? 0) > 0
    ? todayEntry.savedTokens
    : (todayEntry?.shadowSavedTokens ?? 0);
  const hasAnyDailyTokens = dailyPeak > 0;
  const hasShadowDaily = daily.some((day) => (day.shadowSavedTokens ?? 0) > 0);
  const savingsPct = compactorSavingsRate(rawBytes, savedBytes);
  const recallPct = compactorRecallRate(replaced, recalled);
  const byFilter = stats?.byFilter && typeof stats.byFilter === 'object' ? stats.byFilter : {};
  const byReason = stats?.byReason && typeof stats.byReason === 'object' ? Object.entries(stats.byReason) : [];

  const wasmBadge = wasm?.degraded
    ? h(Badge, { cls: 's-err', title: wasm.lastError || '' }, t('核心降级'))
    : wasm?.ready
      ? h(Badge, { cls: 's-ok', title: wasm.sha256 ? 'sha256 ' + wasm.sha256.slice(0, 12) : '' },
        wasm.version ? t('WASM v{version} 就绪', { version: wasm.version }) : t('WASM 就绪'))
      : (loading ? h(Badge, null, t('加载中…')) : h(Badge, { cls: 's-warn' }, t('核心未就绪')));

  return h('div', { className: 'dsh-mcp-compactor' },
    h('div', { className: 'dsh-mcp-compactor-head' },
      h('div', { className: 'dsh-mcp-compactor-title-wrap' },
        h('div', { className: 'dsh-mcp-compactor-title' },
          t('输出精简'),
          h(HintMarker, { text: t('内置 Rust/WASM 核心的命令与结构化输出精简，无需安装外部 CLI。只在工具执行后精简输出，不改写原始命令。') }),
        ),
      ),
      h('div', { className: 'dsh-mcp-compactor-head-right' },
        wasmBadge,
        h(Btn, { cls: 'sm', icon: 'refresh', onClick: () => load(true), disabled: loading || saving, children: loading ? t('刷新中…') : t('刷新') }),
      ),
    ),

    error
      ? h(Notice, {
        tone: 'err',
        icon: 'warn',
        title: t('输出精简状态不可用'),
        children: error,
        actions: [h(Btn, { key: 'retry', cls: 'sm', onClick: () => load(false), disabled: loading, children: t('重试') })],
      })
      : null,

    wasm?.degraded
      ? h(Notice, {
        tone: 'warn',
        icon: 'warn',
        title: t('WASM 压缩核心已熔断降级'),
        children: wasm.lastError
          ? t('命令输出已自动原样放行（{reason}）。', { reason: wasm.lastError })
          : t('命令输出已自动原样放行。'),
      })
      : null,

    h('div', { className: 'dsh-mcp-compactor-card' },
      h('div', { className: 'dsh-mcp-compactor-card-head' },
        h('div', { className: 'dsh-mcp-compactor-card-title' }, t('运行模式')),
        h(Badge, { cls: recallRegistered ? 's-ok' : '' },
          recallRegistered ? t('已注册 output_recall') : t('未注册召回工具')),
      ),
      h('div', { className: 'dsh-mcp-compactor-modes', role: 'radiogroup', 'aria-label': t('运行模式') },
        COMPACTOR_MODE_OPTIONS.map((option) => {
          const selected = activeMode === option.id;
          return h('button', {
            key: option.id,
            type: 'button',
            role: 'radio',
            'aria-checked': selected,
            title: t(option.about),
            className: 'dsh-mcp-compactor-mode' + (selected ? ' sel' : ''),
            disabled: saving || loading,
            onClick: () => setMode(option.id),
          },
            h('span', { className: 'dsh-mcp-compactor-mode-name' }, t(option.label)),
            h('span', { className: 'dsh-mcp-compactor-mode-desc' }, t(option.description)),
          );
        }),
      ),
      activeMode !== 'off' && enabledFilters.length === 0
        ? h('div', { className: 'dsh-mcp-compactor-note-row' },
          h('div', { className: 'dsh-mcp-compactor-note' },
            activeMode === 'active'
              ? t('当前尚未启用任何白名单过滤器：请先在下方打开至少一项过滤器，才会开始精简并按需注册 output_recall。')
              : t('当前尚未启用任何白名单过滤器：勾选下方过滤器后，仅记录模式才会开始统计试跑收益。')),
          h(Btn, {
            cls: 'sm',
            disabled: saving || loading || supportedFilters.length === 0,
            onClick: () => setAllFilters(supportedFilters),
            children: t('启用全部过滤器'),
          }),
        )
        : null,
    ),

    h('div', { className: 'dsh-mcp-compactor-card' },
      h('div', { className: 'dsh-mcp-compactor-card-head' },
        h('div', { className: 'dsh-mcp-compactor-card-title' },
          t('运行统计'),
          h(HintMarker, { text: t('按 DSH TokenMeter 同口径估算（约 4 字符/token），持久化于本地审计日志，重启保留。') }),
        ),
        h('div', { className: 'dsh-mcp-compactor-card-meta' }, t('共观察 {count} 次调用', { count: totalCalls })),
      ),
      h('div', { className: 'dsh-mcp-compactor-stats-strip' },
        h('div', { className: 'dsh-mcp-ctx-stat' },
          h('div', { className: 'dsh-mcp-ctx-stat-value' }, formatCompactorTokens(savedTokens)),
          h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('累计节省 Token')),
          h('div', { className: 'dsh-mcp-ctx-stat-note' },
            savingsPct
              ? t('{bytes} · 平均缩减 {rate}', { bytes: formatCompactorBytes(savedBytes), rate: savingsPct })
              : (shadowSavedTokens > 0
                ? t('影子预估可省 {tokens} token', { tokens: formatCompactorTokens(shadowSavedTokens) })
                : formatCompactorBytes(savedBytes))),
        ),
        h('div', { className: 'dsh-mcp-ctx-stat' },
          h('div', { className: 'dsh-mcp-ctx-stat-value' }, String(replaced)),
          h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('已精简')),
          shadowMatches > 0 ? h('div', { className: 'dsh-mcp-ctx-stat-note' }, t('影子命中 {count}', { count: shadowMatches })) : null,
        ),
        h('div', { className: 'dsh-mcp-ctx-stat' },
          h('div', { className: 'dsh-mcp-ctx-stat-value' }, String(bypassed)),
          h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('原样放行')),
        ),
        h('div', { className: 'dsh-mcp-ctx-stat' },
          h('div', { className: 'dsh-mcp-ctx-stat-value' }, String(recalled)),
          h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('原文召回')),
          recallPct ? h('div', { className: 'dsh-mcp-ctx-stat-note' }, t('召回率 {rate}', { rate: recallPct })) : null,
        ),
      ),
      daily.length > 0
        ? h('div', { className: 'dsh-mcp-compactor-chart' },
          h('div', { className: 'dsh-mcp-compactor-chart-head' },
            h('div', { className: 'dsh-mcp-compactor-chart-title-wrap' },
              h('span', { className: 'dsh-mcp-compactor-chart-title' }, t('每日节省 Token（近 {days} 天）', { days: daily.length })),
              hasShadowDaily
                ? h('span', { className: 'dsh-mcp-compactor-chart-legend' },
                  h('span', { className: 'dsh-mcp-compactor-legend-item' },
                    h('span', { className: 'dsh-mcp-compactor-legend-dot is-active' }),
                    t('实际节省'),
                  ),
                  h('span', { className: 'dsh-mcp-compactor-legend-item' },
                    h('span', { className: 'dsh-mcp-compactor-legend-dot is-shadow' }),
                    t('影子预估'),
                  ),
                )
                : null,
            ),
            h('span', { className: 'dsh-mcp-compactor-card-meta' },
              t('今日 {today} · 峰值 {peak}', {
                today: formatCompactorTokens(todayTokens),
                peak: formatCompactorTokens(dailyPeak),
              }),
            ),
          ),
          h('div', {
            className: 'dsh-mcp-compactor-chart-bars' + (hasAnyDailyTokens ? '' : ' is-empty'),
            role: 'img',
            'aria-label': t('近 {days} 天每日节省 Token 柱状图', { days: daily.length }),
          },
            daily.map((day) => {
              const activeTok = day.savedTokens ?? 0;
              const shadowTok = day.shadowSavedTokens ?? 0;
              const value = activeTok > 0 ? activeTok : shadowTok;
              const isShadowOnly = activeTok === 0 && shadowTok > 0;
              const heightPct = hasAnyDailyTokens && value > 0
                ? Math.max(8, Math.round((value / dailyPeak) * 100))
                : 0;
              const tip = activeTok > 0
                ? t('{date}：节省 {tokens} token（精简 {replaced} 次 · {bytes}）', {
                  date: day.date,
                  tokens: formatCompactorTokens(activeTok),
                  replaced: day.replaced ?? 0,
                  bytes: formatCompactorBytes(day.savedBytes ?? 0),
                })
                : (shadowTok > 0
                  ? t('{date}：影子预估可省 {tokens} token（命中 {shadow} 次）', {
                    date: day.date,
                    tokens: formatCompactorTokens(shadowTok),
                    shadow: day.shadowMatches ?? 0,
                  })
                  : t('{date}：0 token', { date: day.date }));
              return h('span', {
                key: day.date,
                className: 'dsh-mcp-compactor-bar-slot',
                title: tip,
              },
                heightPct > 0
                  ? h('span', {
                    className: 'dsh-mcp-compactor-bar-fill' + (isShadowOnly ? ' is-shadow' : ''),
                    style: { height: heightPct + '%' },
                  })
                  : h('span', { className: 'dsh-mcp-compactor-bar-empty' }),
              );
            }),
          ),
          h('div', { className: 'dsh-mcp-compactor-chart-axis' },
            h('span', null, formatCompactorShortDate(daily[0].date)),
            daily.length >= 6
              ? h('span', null, formatCompactorShortDate(daily[Math.floor(daily.length / 2)].date))
              : null,
            h('span', null, t('今天 ({date})', { date: formatCompactorShortDate(daily[daily.length - 1].date) })),
          ),
        )
        : null,
      byReason.length > 0
        ? h('div', { className: 'dsh-mcp-compactor-reasons' },
          byReason
            .sort((left, right) => right[1] - left[1])
            .slice(0, 8)
            .map(([reason, count]) => h('span', { key: reason, className: 'dsh-mcp-compactor-reason' }, reason + ' ×' + count)),
        )
        : h('div', { className: 'dsh-mcp-compactor-note' }, t('暂无调用统计')),
    ),

    h('div', { className: 'dsh-mcp-compactor-card' },
      h('div', { className: 'dsh-mcp-compactor-card-head' },
        h('div', { className: 'dsh-mcp-compactor-filter-head' },
          h('div', { className: 'dsh-mcp-compactor-card-title' }, t('过滤器白名单')),
          h('div', { className: 'dsh-mcp-compactor-card-meta' }, t('作用工具：{tools}', { tools: supportedTools.join(' · ') })),
        ),
        h('div', { className: 'dsh-mcp-compactor-actions' },
          h(Btn, {
            cls: 'sm',
            disabled: saving || loading || allEnabled,
            onClick: () => setAllFilters(supportedFilters),
            children: t('全部启用'),
          }),
          h(Btn, {
            cls: 'sm',
            disabled: saving || loading || !anyEnabled,
            onClick: () => setAllFilters([]),
            children: t('全部关闭'),
          }),
        ),
      ),
      h('div', { className: 'dsh-mcp-compactor-toolbar' },
        h('input', {
          type: 'search',
          className: 'dsh-mcp-compactor-search',
          value: searchQuery,
          placeholder: t('搜索过滤器…'),
          'aria-label': t('搜索过滤器'),
          onChange: (event) => setSearchQuery(event?.target?.value ?? ''),
        }),
        h('div', { className: 'dsh-mcp-compactor-actions' },
          h('span', { className: 'dsh-mcp-compactor-card-meta' },
            t('已启用 {enabled} / {total}', { enabled: enabledFilters.length, total: supportedFilters.length }),
          ),
          h(Btn, {
            cls: 'sm',
            disabled: groupedFilters.length === 0,
            onClick: () => setAllGroupsOpen(!allGroupsOpen),
            children: allGroupsOpen ? t('折叠全部') : t('展开全部'),
          }),
        ),
      ),
      groupedFilters.length === 0
        ? h('div', { className: 'dsh-mcp-compactor-note' }, t('未找到匹配「{query}」的过滤器。', { query: searchQuery.trim() }))
        : h('div', { className: 'dsh-mcp-compactor-filters' },
          groupedFilters.map(({ category, ids, visibleIds }) => {
            const groupEnabled = ids.filter((id) => enabledFilters.includes(id)).length;
            const groupAllOn = ids.length > 0 && groupEnabled === ids.length;
            const catLabel = t(COMPACTOR_CATEGORY_LABELS[category] ?? category);
            const isOpen = Boolean(normalizedQuery) || openGroups[category] === true;
            return h('div', { key: category, className: 'dsh-mcp-compactor-group' },
              h('div', { className: 'dsh-mcp-compactor-group-head' },
                h('button', {
                  type: 'button',
                  className: 'dsh-mcp-compactor-group-btn',
                  'aria-expanded': isOpen,
                  onClick: () => toggleGroupOpen(category),
                },
                  h(Caret, { open: isOpen }),
                  h('span', { className: 'dsh-mcp-compactor-group-title' }, catLabel),
                  h('span', { className: 'dsh-mcp-compactor-card-meta' }, groupEnabled + ' / ' + ids.length),
                ),
                h(Toggle, {
                  on: groupAllOn,
                  disabled: saving || loading,
                  label: t('一键切换分类 {category}', { category: catLabel }),
                  title: groupAllOn
                    ? t('点击关闭分类 {category}', { category: catLabel })
                    : t('点击启用分类 {category}', { category: catLabel }),
                  onChange: (next) => toggleCategoryFilters(catLabel, ids, next),
                }),
              ),
              isOpen
                ? h('div', { className: 'dsh-mcp-compactor-grid' },
                  visibleIds.map((filterId) => {
                    const meta = COMPACTOR_FILTER_META[filterId];
                    const checked = enabledFilters.includes(filterId);
                    const bucket = byFilter[filterId];
                    return h('div', { key: filterId, className: 'dsh-mcp-compactor-filter' },
                      h('div', { className: 'dsh-mcp-compactor-filter-info' },
                        h('div', { className: 'dsh-mcp-compactor-filter-head' },
                          h('span', { className: 'dsh-mcp-compactor-filter-id' }, filterId),
                          meta ? h('span', { className: 'dsh-mcp-compactor-filter-label' }, t(meta.label)) : null,
                          meta ? h(HintMarker, { text: t(meta.description) }) : null,
                        ),
                        bucket
                          ? h('div', { className: 'dsh-mcp-compactor-filter-stat' },
                            t('命中 {calls} · 精简 {replaced} · 影子 {shadow} · 节省 {saved}', {
                              calls: bucket.calls ?? 0,
                              replaced: bucket.replaced ?? 0,
                              shadow: bucket.shadowMatches ?? 0,
                              saved: formatCompactorBytes(bucket.savedBytes ?? 0),
                            }))
                          : null,
                      ),
                      h(Toggle, {
                        on: checked,
                        disabled: saving || loading,
                        label: t('切换过滤器 {name}', { name: filterId }),
                        title: checked ? t('点击关闭 {name}', { name: filterId }) : t('点击启用 {name}', { name: filterId }),
                        onChange: (next) => toggleFilter(filterId, next),
                      }),
                    );
                  }),
                )
                : null,
            );
          }),
        ),
      normalizedQuery
        ? h('div', { className: 'dsh-mcp-compactor-card-meta' }, t('当前筛选显示 {shown} / {total} 项', { shown: shownCount, total: supportedFilters.length }))
        : null,
    ),

    h('div', { className: 'dsh-mcp-compactor-card' },
      h('div', { className: 'dsh-mcp-compactor-card-head' },
        h('div', { className: 'dsh-mcp-compactor-card-title' }, t('原文旁存与召回')),
        h(Btn, {
          cls: 'sm',
          icon: 'trash',
          disabled: clearing || loading || (sidecar.count ?? 0) === 0,
          onClick: clearSidecar,
          children: clearing ? t('清空中…') : t('清空旁存'),
        }),
      ),
      h('div', { className: 'dsh-mcp-compactor-sidecar-row' },
        h('div', { className: 'dsh-mcp-compactor-filter-info' },
          h('div', { className: 'dsh-mcp-compactor-card-title' },
            t('允许按范围召回原文'),
            h(HintMarker, { text: t('精简前按会话把原文旁存到本地缓存，并按需注册 output_recall；关闭后不写旁存、不注册召回工具。') }),
          ),
        ),
        h(Toggle, {
          on: recallPolicy.enabled === true,
          disabled: saving || loading,
          label: t('允许按范围召回原文'),
          onChange: (next) => toggleRecall(next),
        }),
      ),
      h('div', { className: 'dsh-mcp-compactor-sidecar-meta' },
        h('span', null, t('当前缓存：{count} 条', { count: sidecar.count ?? 0 })),
        h('span', null, t('占用空间：{used} / {limit}', { used: formatCompactorBytes(sidecar.totalBytes ?? 0), limit: formatCompactorBytes(recallPolicy.maxTotalBytes) })),
        h('span', null, t('保留 {hours} 小时', { hours: recallPolicy.ttlHours })),
        h('span', null, t('单条上限 {size}', { size: formatCompactorBytes(recallPolicy.maxEntryBytes) })),
      ),
      sidecar.directory
        ? h('div', { className: 'dsh-mcp-compactor-path', title: sidecar.directory }, sidecar.directory)
        : null,
    ),
  );
};

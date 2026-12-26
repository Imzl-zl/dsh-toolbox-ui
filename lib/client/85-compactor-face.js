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

const COMPACTOR_CATEGORY_ORDER = ['navigation', 'test', 'git', 'diagnostics', 'build', 'cloud', 'data', 'generic'];

const COMPACTOR_CATEGORY_LABELS = {
  navigation: '搜索与文件',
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
    description: '兜底链式命令、管道、多行脚本与未枚举 CLI（保护文件读取和后台 job_output）；剥 ANSI、折叠进度条、合并重复行并折叠超长 base64。',
  },
  'search-paths-v1': {
    category: 'navigation',
    label: '合并搜索路径',
    description: '支持 rg、git grep、grep 和 Select-String。按文件合并连续命中，保留行号、标记和正文。',
  },
  'file-list-v1': {
    category: 'navigation',
    label: '合并清单目录',
    description: '支持 git ls-files、git ls-tree 和 rg --files。相邻文件共用目录前缀，保留全部路径和顺序。',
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
  if (typeof rawBytes !== 'number' || rawBytes <= 0 || typeof savedBytes !== 'number' || savedBytes < 0) return null;
  const pct = Math.min(100, Math.round((savedBytes / rawBytes) * 100));
  return pct + '%';
}

function compactorRecallRate(replaced, recalled) {
  if (typeof replaced !== 'number' || replaced <= 0 || typeof recalled !== 'number' || recalled < 0) return null;
  const pct = Math.round((recalled / replaced) * 100);
  return pct + '%';
}

const COMPACTOR_PROTECTED_REASONS = new Set([
  'protected-reader',
  'ambiguous-command',
  'shell-control-operator',
  'remote-exec-host',
  'truncated-output',
  'spill-reference',
  'job-output-protected',
  'job-incomplete',
  'tool-error',
]);

function compactorSignedBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '—';
  return bytes < 0 ? '+' + formatCompactorBytes(Math.abs(bytes)) : formatCompactorBytes(bytes);
}

function compactorReasonLabel(reason) {
  if (typeof reason !== 'string' || reason.length === 0) return t('未知原因');
  if (reason === 'protected-reader') return t('文件读取保护');
  if (reason === 'ambiguous-command') return t('命令语义不明确');
  if (reason === 'shell-control-operator') return t('复合命令或重定向');
  if (reason === 'remote-exec-host') return t('远端执行宿主');
  if (reason === 'truncated-output') return t('输出已截断');
  if (reason === 'spill-reference') return t('包含 spill 引用');
  if (reason === 'job-output-protected') return t('后台任务输出保护');
  if (reason === 'job-incomplete') return t('后台任务尚未结束');
  if (reason === 'tool-error') return t('工具执行失败');
  if (reason === 'renderer-roundtrip-mismatch') return t('展示格式无法可靠还原');
  if (reason === 'non-transformable-outcome') return t('展示格式不可转换');
  if (reason === 'no-matching-template') return t('没有匹配的命令规则');
  if (reason === 'non-clean-output') return t('不满足安全格式');
  if (reason === 'ambiguous-path-output' || reason === 'recall-ambiguous-path') return t('路径匹配不唯一');
  if (reason === 'not-json' || reason === 'invalid-json' || reason === 'duplicate-json-key'
    || reason === 'no-uniform-table' || reason === 'insufficient-toon-gain') {
    return t('JSON 不适用或未达阈值');
  }
  if (reason === 'empty-output' || reason === 'empty-stdout') return t('输出为空');
  if (reason === 'recall-disabled') return t('已关闭召回');
  if (reason === 'sidecar-entry-too-large') return t('超出单条缓存上限');
  if (reason === 'sidecar-save-failed') return t('原文缓存写入失败');
  if (reason === 'recovery-settings-changed') return t('精简设置已变更');
  if (reason === 'unexpected-lossy-output') return t('过滤结果未通过安全校验');
  if (reason === 'sidecar-session-required' || reason === 'recall-session-required') return t('缺少可信会话标识');
  if (reason === 'sidecar-invalid-record' || reason === 'recall-invalid-record') return t('原文缓存格式无效');
  if (reason === 'recall-unavailable') return t('原文不可用');
  if (reason === 'recall-expired') return t('原文已过期');
  if (reason === 'recall-selector-too-large') return t('回读范围过大');
  if (reason.startsWith('input-exceeds')) return t('输出超过精简上限');
  if (reason.startsWith('wasm-')) return t('WASM 核心异常');
  if (
    reason === 'not-smaller-with-hint'
    || reason === 'not-smaller'
    || reason === 'insufficient-path-gain'
    || reason === 'no-token-gain'
    || reason === 'no-cleaning-gain'
    || reason === 'core-kept-raw'
  ) return t('无明显收益');
  if (reason === 'git-diff-v1-bypass-flag' || reason === 'git-log-v1-bypass-flag') {
    return t('显式格式要求');
  }
  if (reason.startsWith('filter-disabled:')) return t('过滤器未启用');
  return reason;
}

function useCompactorState({ call, flash }) {
  const [status, setStatus] = useState(null);
  const [settings, setSettings] = useState(null);
  const [stats, setStats] = useState(null);
  const [addedFilters, setAddedFilters] = useState([]);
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

  const applySettings = useCallback(async (patch, successMessage, options = {}) => {
    if (typeof call !== 'function') return null;
    setSaving(true);
    setError('');
    try {
      const payload = { settings: patch };
      if (Object.prototype.hasOwnProperty.call(options, 'expectedFilters')) {
        payload.expectedFilters = options.expectedFilters;
      }
      const res = await call('updateSettings', payload);
      if (!mountedRef.current) return null;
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
      return res;
    } catch (err) {
      if (!mountedRef.current) return null;
      const raw = String(err?.message || err);
      const msg = raw === '过滤器已在其他窗口更新，请刷新后重试'
        ? t('过滤器已在其他窗口更新，请刷新后重试')
        : raw;
      setError(msg);
      if (flash) flash(msg, 'err');
      return null;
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
      { expectedFilters: current },
    );
  }, [settings, applySettings]);

  const setAllFilters = useCallback((nextFilters) => {
    const current = Array.isArray(settings?.filters) ? settings.filters : [];
    const list = Array.isArray(nextFilters) ? nextFilters : [];
    applySettings(
      { filters: list },
      list.length > 0
        ? t('已启用全部 {count} 个过滤器', { count: list.length })
        : t('已关闭全部过滤器'),
      { expectedFilters: current },
    );
  }, [settings, applySettings]);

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
      { expectedFilters: current },
    );
  }, [settings, applySettings]);

  const addRecommendedFilters = useCallback(async (recommendedIds) => {
    const current = Array.isArray(settings?.filters) ? settings.filters : [];
    const ids = Array.isArray(recommendedIds) ? recommendedIds : [];
    const toAdd = ids.filter((id) => !current.includes(id));
    if (toAdd.length === 0) return false;
    const res = await applySettings(
      { filters: [...current, ...toAdd] },
      t('已添加可逆规则，运行模式不变'),
      { expectedFilters: current },
    );
    if (!res) return false;
    setAddedFilters(toAdd);
    return true;
  }, [settings, applySettings]);

  const undoAddedFilters = useCallback(async () => {
    const current = Array.isArray(settings?.filters) ? settings.filters : [];
    const remove = new Set(addedFilters);
    const next = current.filter((id) => !remove.has(id));
    if (next.length === current.length) {
      setAddedFilters([]);
      return false;
    }
    const res = await applySettings(
      { filters: next },
      t('已撤销本次添加'),
      { expectedFilters: current },
    );
    if (!res) return false;
    setAddedFilters([]);
    return true;
  }, [settings, addedFilters, applySettings]);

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
        setStatus((prev) => (prev ? {
          ...prev,
          sidecar: res.sidecar,
          ...(typeof res.recallToolRegistered === 'boolean'
            ? { recallToolRegistered: res.recallToolRegistered }
            : {}),
        } : prev));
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
    addedFilters,
    loading,
    saving,
    clearing,
    error,
    load,
    setMode,
    toggleFilter,
    setAllFilters,
    toggleCategoryFilters,
    addRecommendedFilters,
    undoAddedFilters,
    toggleRecall,
    clearSidecar,
  };
}

const CompactorFace = ({ call, flash }) => {
  const {
    status,
    settings,
    stats,
    addedFilters,
    loading,
    saving,
    clearing,
    error,
    load,
    setMode,
    toggleFilter,
    setAllFilters,
    toggleCategoryFilters,
    addRecommendedFilters,
    undoAddedFilters,
    toggleRecall,
    clearSidecar,
  } = useCompactorState({ call, flash });
  const [searchQuery, setSearchQuery] = useState('');
  // 所有过滤器分类默认折叠，用户按需展开或搜索自动展开。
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
  const reversibleIds = [...new Set(
    (Array.isArray(status?.supportedFilterSpecs) ? status.supportedFilterSpecs : [])
      .filter((spec) => spec?.reversible === true && typeof spec.id === 'string' && supportedFilters.includes(spec.id))
      .map((spec) => spec.id),
  )];
  const missingReversible = reversibleIds.filter((id) => !enabledFilters.includes(id));
  const canUndoAdded = addedFilters.some((id) => enabledFilters.includes(id));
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
  const shadowRawBytes = stats?.shadowRawBytes ?? 0;
  const shadowSavedBytes = stats?.shadowSavedBytes ?? 0;
  const recallBytes = stats?.recallBytes ?? 0;
  const recallRequestBytes = typeof stats?.recallRequestBytes === 'number' ? stats.recallRequestBytes : 0;
  const recallCostBytes = recallBytes + recallRequestBytes;
  const recallMisses = stats?.recallMisses ?? 0;
  const netSavedBytes = typeof stats?.netSavedBytes === 'number' ? stats.netSavedBytes : savedBytes - recallCostBytes;
  const savedTokens = typeof stats?.savedTokens === 'number' ? stats.savedTokens : null;
  const daily = Array.isArray(stats?.daily) ? stats.daily : [];
  const todayEntry = daily.length > 0 ? daily[daily.length - 1] : null;
  const activeToday = todayEntry?.savedTokens ?? 0;
  const activePeak = daily.reduce((max, day) => Math.max(max, day.savedTokens ?? 0), 0);
  const shadowToday = todayEntry?.shadowSavedTokens ?? 0;
  const shadowPeak = daily.reduce((max, day) => Math.max(max, day.shadowSavedTokens ?? 0), 0);
  const hasActiveDaily = daily.some(day => (day.activeCalls ?? 0) > 0 || (day.savedTokens ?? 0) > 0);
  const hasShadowDaily = daily.some(day => (day.shadowCalls ?? 0) > 0 || (day.shadowSavedTokens ?? 0) > 0);
  const savingsPct = compactorSavingsRate(rawBytes, savedBytes);
  const shadowSavingsPct = compactorSavingsRate(shadowRawBytes, shadowSavedBytes);
  const recallPct = compactorRecallRate(replaced, recalled);
  const byFilter = stats?.byFilter && typeof stats.byFilter === 'object' ? stats.byFilter : {};
  const bypassBytesByReason = stats?.bypassBytesByReason && typeof stats.bypassBytesByReason === 'object'
    ? stats.bypassBytesByReason
    : {};
  const reasonEntries = (stats?.byReason && typeof stats.byReason === 'object' ? Object.entries(stats.byReason) : [])
    .map(([reason, count]) => ({
      reason,
      count: Number(count) || 0,
      bytes: Number(bypassBytesByReason[reason] ?? 0) || 0,
    }))
    .filter((entry) => entry.count > 0)
    .sort((left, right) => right.bytes - left.bytes || right.count - left.count);
  const protectedReasons = reasonEntries.filter((entry) => COMPACTOR_PROTECTED_REASONS.has(entry.reason));
  const protectedCount = protectedReasons.reduce((sum, entry) => sum + entry.count, 0);
  const protectedBytes = protectedReasons.reduce((sum, entry) => sum + entry.bytes, 0);
  const opportunity = reasonEntries.find((entry) => !COMPACTOR_PROTECTED_REASONS.has(entry.reason) && entry.bytes > 0) ?? null;
  const filterContributions = Object.entries(byFilter)
    .map(([filter, bucket]) => ({
      filter,
      replaced: Number(bucket?.replaced) || 0,
      savedBytes: Number(bucket?.savedBytes) || 0,
    }))
    .filter((entry) => entry.replaced > 0 || entry.savedBytes > 0)
    .sort((left, right) => right.savedBytes - left.savedBytes || right.replaced - left.replaced)
    .slice(0, 5);
  const auditErrors = (Number(stats?.auditReadErrors) || 0) + (Number(stats?.auditWriteErrors) || 0);

  const renderDailyChart = ({ shadow, title, meta, ariaLabel, peak, valueOf, tipOf }) => {
    const hasValues = peak > 0;
    return h('div', { className: 'dsh-mcp-compactor-chart' },
      h('div', { className: 'dsh-mcp-compactor-chart-head' },
        h('div', { className: 'dsh-mcp-compactor-chart-title-wrap' },
          h('span', { className: 'dsh-mcp-compactor-chart-title' }, title),
          h('span', { className: 'dsh-mcp-compactor-chart-legend' },
            h('span', { className: 'dsh-mcp-compactor-legend-item' },
              h('span', { className: 'dsh-mcp-compactor-legend-dot ' + (shadow ? 'is-shadow' : 'is-active') }),
              shadow ? t('影子预估') : t('实际节省'),
            ),
          ),
        ),
        h('span', { className: 'dsh-mcp-compactor-card-meta' }, meta),
      ),
      h('div', {
        className: 'dsh-mcp-compactor-chart-bars' + (hasValues ? '' : ' is-empty'),
        role: 'img',
        'aria-label': ariaLabel,
      },
        daily.map((day) => {
          const value = valueOf(day);
          const heightPct = hasValues && value > 0
            ? Math.max(8, Math.round((value / peak) * 100))
            : 0;
          return h('span', {
            key: day.date,
            className: 'dsh-mcp-compactor-bar-slot',
            title: tipOf(day),
          },
            heightPct > 0
              ? h('span', {
                className: 'dsh-mcp-compactor-bar-fill' + (shadow ? ' is-shadow' : ''),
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
    );
  };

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

    loading && !status
      ? h(Notice, {
        tone: 'info',
        icon: 'refresh',
        title: t('正在读取输出精简状态…'),
      })
      : null,

    auditErrors > 0
      ? h(Notice, {
        tone: 'warn',
        icon: 'warn',
        title: t('审计读写异常 {count} 次，统计可能不完整', { count: auditErrors }),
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
      reversibleIds.length > 0
        ? h('div', { className: 'dsh-mcp-compactor-note-row' },
          h('div', { className: 'dsh-mcp-compactor-filter-info' },
            h('div', { className: 'dsh-mcp-compactor-card-title' }, t('已验证的可逆规则')),
            h('div', { className: 'dsh-mcp-compactor-note' },
              t('合并搜索和文件清单的重复路径，保留完整内容。添加后可选择仅记录或启用。')),
          ),
          h('div', { className: 'dsh-mcp-compactor-actions' },
            h(Btn, {
              cls: 'sm',
              disabled: saving || loading || missingReversible.length === 0,
              onClick: () => addRecommendedFilters(reversibleIds),
              children: t('添加可逆规则'),
            }),
            addedFilters.length > 0
              ? h(Btn, {
                cls: 'sm',
                disabled: saving || loading || !canUndoAdded,
                onClick: undoAddedFilters,
                children: t('撤销本次添加'),
              })
              : null,
          ),
        )
        : null,
      activeMode === 'off' && enabledFilters.length > 0
        ? h('div', { className: 'dsh-mcp-compactor-note-row' },
          h('div', { className: 'dsh-mcp-compactor-note' },
            t('已选择过滤器，请明确选择仅预估或启用。')),
          h('div', { className: 'dsh-mcp-compactor-actions' },
            h(Btn, {
              cls: 'sm',
              disabled: saving || loading,
              onClick: () => setMode('shadow'),
              children: t('仅预估'),
            }),
            h(Btn, {
              cls: 'sm',
              disabled: saving || loading,
              onClick: () => setMode('active'),
              children: t('启用'),
            }),
          ),
        )
        : null,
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
          h(HintMarker, { text: t('节省量按工具文本估算，约 4 字符/token。缩减率包含启用模式下的放行结果，回读另计。') }),
        ),
        h('div', { className: 'dsh-mcp-compactor-card-meta' }, t('共观察 {count} 次调用', { count: totalCalls })),
      ),
      h('div', { className: 'dsh-mcp-compactor-stats-strip' },
        h('div', { className: 'dsh-mcp-ctx-stat' },
          h('div', { className: 'dsh-mcp-ctx-stat-value' }, formatCompactorBytes(savedBytes)),
          h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('实际减少字节')),
          h('div', { className: 'dsh-mcp-ctx-stat-note' },
            savingsPct
              ? t('整体缩减 {rate} · 精简 {count} 次', { rate: savingsPct, count: replaced })
              : (replaced > 0 ? t('已精简') + ' ' + replaced : t('尚无主动模式输入'))),
        ),
        h('div', { className: 'dsh-mcp-ctx-stat' },
          h('div', { className: 'dsh-mcp-ctx-stat-value' }, formatCompactorBytes(shadowSavedBytes)),
          h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('影子预估减少字节')),
          h('div', { className: 'dsh-mcp-ctx-stat-note' },
            shadowSavingsPct
              ? t('相对影子输入 {rate} · 命中 {count} 次', { rate: shadowSavingsPct, count: shadowMatches })
              : (shadowMatches > 0 ? t('影子命中 {count}', { count: shadowMatches }) : t('尚无影子模式输入'))),
        ),
        h('div', { className: 'dsh-mcp-ctx-stat' },
          h('div', { className: 'dsh-mcp-ctx-stat-value' }, compactorSignedBytes(netSavedBytes)),
          h('div', { className: 'dsh-mcp-ctx-stat-label' },
            t('回读后净收益'),
            h(HintMarker, { text: t('回读成本按返回文本和参数估算，不含工具定义与模型请求封装开销。') }),
          ),
          h('div', { className: 'dsh-mcp-ctx-stat-note' },
            netSavedBytes >= 0
              ? t('回读后净减少 {bytes}', { bytes: formatCompactorBytes(netSavedBytes) })
              : t('回读后净增加 {bytes}', { bytes: formatCompactorBytes(Math.abs(netSavedBytes)) }),
            ' · ',
            t('回读 {bytes} · 未命中 {count} 次', {
              bytes: formatCompactorBytes(recallCostBytes),
              count: recallMisses,
            }),
          ),
        ),
        h('div', { className: 'dsh-mcp-ctx-stat' },
          h('div', { className: 'dsh-mcp-ctx-stat-value' }, formatCompactorTokens(savedTokens)),
          h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('累计节省 Token')),
          h('div', { className: 'dsh-mcp-ctx-stat-note' },
            savingsPct
              ? t('{bytes} · 平均缩减 {rate}', { bytes: formatCompactorBytes(savedBytes), rate: savingsPct })
              : formatCompactorBytes(savedBytes)),
        ),
      ),
      h('div', { className: 'dsh-mcp-compactor-sidecar-meta' },
        h('span', null, t('已精简') + ' ' + replaced),
        h('span', null, t('影子命中 {count}', { count: shadowMatches })),
        h('span', null, t('原样放行') + ' ' + bypassed),
        h('span', null, t('原文召回') + ' ' + recalled),
        recallPct ? h('span', null, t('召回率 {rate}', { rate: recallPct })) : null,
      ),
      totalCalls === 0
        ? h('div', { className: 'dsh-mcp-compactor-note' }, t('暂无调用统计'))
        : null,
      daily.length > 0 && (hasActiveDaily || hasShadowDaily)
        ? h('div', { className: 'dsh-mcp-compactor-filters' },
          hasActiveDaily
            ? renderDailyChart({
              shadow: false,
              title: t('每日节省 Token（近 {days} 天）', { days: daily.length }),
              meta: t('今日 {today} · 峰值 {peak}', {
                today: formatCompactorTokens(activeToday),
                peak: formatCompactorTokens(activePeak),
              }),
              ariaLabel: t('近 {days} 天每日节省 Token 柱状图', { days: daily.length }),
              peak: activePeak,
              valueOf: (day) => day.savedTokens ?? 0,
              tipOf: (day) => (day.savedTokens ?? 0) > 0
                ? t('{date}：节省 {tokens} token（精简 {replaced} 次 · {bytes}）', {
                  date: day.date,
                  tokens: formatCompactorTokens(day.savedTokens ?? 0),
                  replaced: day.replaced ?? 0,
                  bytes: formatCompactorBytes(day.savedBytes ?? 0),
                })
                : t('{date}：0 token', { date: day.date }),
            })
            : null,
          hasShadowDaily
            ? renderDailyChart({
              shadow: true,
              title: t('每日影子预估（近 {days} 天）', { days: daily.length }),
              meta: t('影子今日 {today} · 峰值 {peak}', {
                today: formatCompactorTokens(shadowToday),
                peak: formatCompactorTokens(shadowPeak),
              }),
              ariaLabel: t('近 {days} 天每日影子预估柱状图', { days: daily.length }),
              peak: shadowPeak,
              valueOf: (day) => day.shadowSavedTokens ?? 0,
              tipOf: (day) => (day.shadowSavedTokens ?? 0) > 0
                ? t('{date}：影子预估可省 {tokens} token（命中 {shadow} 次）', {
                  date: day.date,
                  tokens: formatCompactorTokens(day.shadowSavedTokens ?? 0),
                  shadow: day.shadowMatches ?? 0,
                })
                : t('{date}：0 token', { date: day.date }),
            })
            : null,
        )
        : h('div', { className: 'dsh-mcp-compactor-note' }, t('暂无每日统计')),
    ),

    h('div', { className: 'dsh-mcp-compactor-card' },
      h('div', { className: 'dsh-mcp-compactor-card-head' },
        h('div', { className: 'dsh-mcp-compactor-card-title' }, t('节省最多的规则')),
      ),
      filterContributions.length > 0
        ? h('div', { className: 'dsh-mcp-compactor-reasons' },
          filterContributions.map((entry) => h('span', {
            key: entry.filter,
            className: 'dsh-mcp-compactor-reason',
            title: entry.filter,
          }, t('{filter} · 减少 {bytes} · {count} 次', {
            filter: entry.filter,
            bytes: formatCompactorBytes(entry.savedBytes),
            count: entry.replaced,
          }))),
        )
        : h('div', { className: 'dsh-mcp-compactor-note' }, t('暂无规则贡献')),
      h('div', { className: 'dsh-mcp-compactor-card-head' },
        h('div', { className: 'dsh-mcp-compactor-card-title' },
          t('未处理输出'),
          h(HintMarker, { text: t('按放行字节排序') }),
        ),
        protectedCount > 0 && protectedBytes > 0
          ? h('span', { className: 'dsh-mcp-compactor-card-meta' },
            t('保护放行 {count} 次 · {bytes}', {
              count: protectedCount,
              bytes: formatCompactorBytes(protectedBytes),
            }))
          : null,
      ),
      reasonEntries.length > 0
        ? h('div', { className: 'dsh-mcp-compactor-reasons' },
          reasonEntries.slice(0, 10).map((entry) => h('span', {
            key: entry.reason,
            className: 'dsh-mcp-compactor-reason',
            title: entry.reason,
          }, compactorReasonLabel(entry.reason) + ' ×' + entry.count
            + (entry.bytes > 0 ? ' · ' + formatCompactorBytes(entry.bytes) : ''))),
        )
        : h('div', { className: 'dsh-mcp-compactor-note' }, t('暂无未处理输出')),
      opportunity
        ? h('div', { className: 'dsh-mcp-compactor-note' },
          t('优化机会：{reason} · {bytes}', {
            reason: compactorReasonLabel(opportunity.reason),
            bytes: formatCompactorBytes(opportunity.bytes),
          }))
        : null,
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

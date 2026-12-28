// ── 输出精简面（「精简」能力层）──────────────────────────────────────────────
//
// 只经 outputCompactor RPC 命名空间读写宿主状态，不耦合 MCP / ToolSearch / Skills。
// 这是给普通用户的面：只展示模式、节省、趋势与原文回读。内部规则、评估器与估算器
// 仍由宿主提供并自动工作，不在界面上出现。
// 常量表只存中文原文，渲染点过 t()（满足 test/client-i18n.test.mjs）。

const COMPACTOR_MODE_OPTIONS = [
  {
    id: 'off',
    label: '关闭',
    description: '保持原始输出',
    about: '不处理工具输出，也不改写任何内容。',
  },
  {
    id: 'shadow',
    label: '只观察',
    description: '看看能省多少',
    about: '不改模型看到的输出，只记录预计能节省多少。',
  },
  {
    id: 'active',
    label: '开启精简',
    description: '自动精简并保留原文',
    about: '自动精简已支持的输出；需要时可按范围回读原文。',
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
    description: '覆盖 kubectl get/events 与 helm list，紧凑对齐资源字段；展示空白会改变，启用后需要旁存原文才能逐字节恢复。',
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

function compactorNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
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

function compactorSignedBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '—';
  return bytes < 0 ? '+' + formatCompactorBytes(Math.abs(bytes)) : formatCompactorBytes(bytes);
}

function compactorSettingsSnapshot(value) {
  const recall = value?.recall;
  if (!value || !Array.isArray(value.filters) || !recall
    || typeof recall.enabled !== 'boolean'
    || !Number.isFinite(recall.ttlHours)
    || !Number.isFinite(recall.maxTotalBytes)
    || !Number.isFinite(recall.maxEntryBytes)) return null;
  return {
    mode: value.mode,
    filters: [...value.filters],
    recall: {
      enabled: recall.enabled,
      ttlHours: recall.ttlHours,
      maxTotalBytes: recall.maxTotalBytes,
      maxEntryBytes: recall.maxEntryBytes,
    },
  };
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
  const readSequence = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      readSequence.current += 1;
    };
  }, []);

  const load = useCallback(async (notify = false) => {
    const sequence = ++readSequence.current;
    if (typeof call !== 'function') {
      if (!mountedRef.current || sequence !== readSequence.current) return;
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
      if (!mountedRef.current || sequence !== readSequence.current) return;
      if (!statusRes?.ok) throw new Error(statusRes?.error || t('读取输出精简状态失败'));
      if (!settingsRes?.ok) throw new Error(settingsRes?.error || t('读取输出精简配置失败'));
      if (!statsRes?.ok) throw new Error(statsRes?.error || t('读取输出精简统计失败'));
      setStatus(statusRes);
      setSettings(settingsRes.settings || null);
      setStats(statsRes);
      setError('');
      if (notify && flash) flash(t('已刷新输出精简状态'));
    } catch (err) {
      if (!mountedRef.current || sequence !== readSequence.current) return;
      setError(String(err?.message || err));
    } finally {
      if (mountedRef.current && sequence === readSequence.current) setLoading(false);
    }
  }, [call, flash]);

  useEffect(() => { load(false); }, [load]);

  const applySnapshotResponse = useCallback((res) => {
    if (res?.settings) setSettings(res.settings);
    setStatus((prev) => {
      if (!prev) return prev;
      const live = res?.liveSettings;
      const nextMode = live?.mode ?? res?.settings?.mode ?? prev.mode;
      const nextFilters = Array.isArray(live?.filters)
        ? live.filters
        : (Array.isArray(res?.settings?.filters) ? res.settings.filters : prev.filters);
      return {
        ...prev,
        mode: nextMode,
        filters: nextFilters,
        recall: live?.recall ?? res?.settings?.recall ?? prev.recall,
        effectiveSettings: res?.effectiveSettings ?? res?.settings ?? prev.effectiveSettings,
        liveSettings: live ?? prev.liveSettings,
        runtimeMismatch: typeof res?.runtimeMismatch === 'boolean' ? res.runtimeMismatch : prev.runtimeMismatch,
        recallToolRegistered: typeof res?.recallToolRegistered === 'boolean'
          ? res.recallToolRegistered
          : prev.recallToolRegistered,
      };
    });
  }, []);

  const applySettings = useCallback(async (patch, successMessage) => {
    if (typeof call !== 'function') return null;
    const expectedSettings = compactorSettingsSnapshot(settings);
    if (!expectedSettings) {
      const message = t('无法确认当前设置快照，请刷新后重试');
      setError(message);
      if (flash) flash(message, 'err');
      return null;
    }
    setSaving(true);
    setError('');
    try {
      const res = await call('updateSettings', { settings: patch, expectedSettings });
      if (!mountedRef.current) return null;
      if (!res?.ok) throw new Error(res?.error || t('保存输出精简配置失败'));
      applySnapshotResponse(res);
      const diag = Array.isArray(res.diagnostics) && res.diagnostics.length > 0 ? res.diagnostics[0] : '';
      if (flash) flash(diag ? t('{message} · 提示：{detail}', { message: successMessage, detail: diag }) : successMessage, diag ? 'warn' : 'ok');
      return res;
    } catch (err) {
      const raw = String(err?.message || err);
      const conflictMessage = raw === '过滤器已在其他窗口更新，请刷新后重试'
        ? t('过滤器已在其他窗口更新，请刷新后重试')
        : raw === '输出精简设置已在其他窗口更新，请刷新后同步或切换'
          ? t('输出精简设置已在其他窗口更新，请刷新后同步或切换')
          : '';
      const conflict = conflictMessage !== '';
      if (conflict) await load(false);
      if (!mountedRef.current) return null;
      const msg = conflict ? conflictMessage : raw;
      setError(msg);
      if (flash) flash(msg, 'err');
      return null;
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }, [call, flash, load, applySnapshotResponse, settings]);

  const setMode = useCallback((nextMode) => {
    if (!nextMode) return;
    const savedMode = settings?.mode ?? status?.effectiveSettings?.mode ?? status?.mode ?? 'off';
    const liveMode = status?.liveSettings?.mode ?? status?.mode ?? settings?.mode ?? 'off';
    const currentFilters = Array.isArray(settings?.filters) ? settings.filters : [];
    const supportedFilters = Array.isArray(status?.supportedFilters) ? status.supportedFilters : [];
    const needsBuiltins = nextMode !== 'off' && currentFilters.length === 0 && supportedFilters.length > 0;
    if (nextMode === savedMode && nextMode === liveMode && !needsBuiltins) return;
    const option = COMPACTOR_MODE_OPTIONS.find((item) => item.id === nextMode);
    const patch = needsBuiltins
      ? { mode: nextMode, filters: [...supportedFilters] }
      : { mode: nextMode };
    applySettings(patch, t('已切换为「{mode}」', { mode: t(option ? option.label : nextMode) }));
  }, [settings, status, applySettings]);

  const syncLiveSettings = useCallback(async () => {
    if (typeof call !== 'function') return null;
    setSaving(true);
    setError('');
    try {
      const res = await call('syncLive');
      if (!mountedRef.current) return null;
      if (!res?.ok) throw new Error(res?.error || t('同步已保存设置失败'));
      applySnapshotResponse(res);
      if (res.runtimeMismatch === true) throw new Error(t('同步已保存设置失败'));
      if (flash) flash(t('已同步运行设置'));
      return res;
    } catch (err) {
      if (!mountedRef.current) return null;
      const msg = String(err?.message || err);
      setError(msg);
      if (flash) flash(msg, 'err');
      return null;
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }, [call, flash, applySnapshotResponse]);

  const toggleRecall = useCallback((enabled) => {
    applySettings(
      { recall: { enabled } },
      enabled ? t('已开启原文回读') : t('已关闭原文回读'),
    );
  }, [applySettings]);

  const clearSidecar = useCallback(async () => {
    if (typeof call !== 'function') return;
    setClearing(true);
    setError('');
    try {
      const res = await call('clearSidecar');
      if (!mountedRef.current) return;
      if (!res?.ok) throw new Error(res?.error || t('清理原文缓存失败'));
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
      if (flash) flash(t('已清理 {count} 条原文缓存', { count: res.removed ?? 0 }));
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
    syncLiveSettings,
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
    syncLiveSettings,
    toggleRecall,
    clearSidecar,
  } = useCompactorState({ call, flash });

  const liveSettings = status?.liveSettings ?? null;
  const savedSettingsView = settings ?? status?.effectiveSettings ?? null;
  const activeMode = liveSettings?.mode ?? status?.mode ?? settings?.mode ?? 'off';
  const savedMode = settings?.mode ?? status?.effectiveSettings?.mode ?? activeMode;
  const settingsSignature = (value) => value && typeof value === 'object'
    ? JSON.stringify({
      mode: value.mode ?? null,
      filters: Array.isArray(value.filters) ? value.filters : [],
      recall: value.recall ?? null,
    })
    : '';
  const runtimeMismatch = status?.runtimeMismatch === true
    || (liveSettings !== null && savedSettingsView !== null
      && settingsSignature(liveSettings) !== settingsSignature(savedSettingsView));
  const compactorModeLabel = (mode) => t(
    (COMPACTOR_MODE_OPTIONS.find((option) => option.id === mode) || { label: mode }).label,
  );
  const recallPolicy = settings?.recall ?? status?.recall
    ?? { enabled: true, ttlHours: 72, maxTotalBytes: 32 * 1024 * 1024, maxEntryBytes: 256 * 1024 };
  const sidecar = stats?.sidecar ?? status?.sidecar ?? { count: 0, totalBytes: 0, directory: '' };
  const wasm = status?.wasm ?? null;
  const shadowView = activeMode === 'shadow';

  const statsData = stats ?? {};
  const totalCalls = compactorNumber(statsData.totalCalls);
  const replaced = compactorNumber(statsData.replaced);
  const shadowMatches = compactorNumber(statsData.shadowMatches);
  const recalled = compactorNumber(statsData.recalled);
  const rawBytes = compactorNumber(statsData.rawBytes);
  const savedBytes = compactorNumber(statsData.savedBytes);
  const shadowRawBytes = compactorNumber(statsData.shadowRawBytes);
  const shadowSavedBytes = compactorNumber(statsData.shadowSavedBytes);
  const shadowSavedTokens = compactorNumber(statsData.shadowSavedTokens);
  const recallBytes = compactorNumber(statsData.recallBytes);
  const recallRequestBytes = compactorNumber(statsData.recallRequestBytes);
  const recallCostBytes = recallBytes !== null && recallRequestBytes !== null
    ? recallBytes + recallRequestBytes
    : (recallBytes !== null ? recallBytes : null);
  const netSavedBytes = compactorNumber(statsData.netSavedBytes);
  const savedTokens = compactorNumber(statsData.savedTokens);
  const savingsPct = compactorSavingsRate(rawBytes, savedBytes);
  const shadowSavingsPct = compactorSavingsRate(shadowRawBytes, shadowSavedBytes);
  const recallPct = compactorRecallRate(replaced, recalled);
  const auditErrors = (Number(statsData.auditReadErrors) || 0) + (Number(statsData.auditWriteErrors) || 0);

  const daily = Array.isArray(statsData.daily) ? statsData.daily : [];
  const todayEntry = daily.length > 0 ? daily[daily.length - 1] : null;
  const activeToday = compactorNumber(todayEntry?.savedTokens);
  const activeValues = daily.map((day) => compactorNumber(day.savedTokens)).filter((value) => value !== null);
  const activePeak = activeValues.length > 0 ? Math.max(...activeValues) : null;
  const shadowToday = compactorNumber(todayEntry?.shadowSavedTokens);
  const shadowValues = daily.map((day) => compactorNumber(day.shadowSavedTokens)).filter((value) => value !== null);
  const shadowPeak = shadowValues.length > 0 ? Math.max(...shadowValues) : null;
  const hasActiveDaily = daily.some((day) => day.observed !== false
    && ((compactorNumber(day.activeCalls) ?? 0) > 0
      || (compactorNumber(day.savedTokens) ?? 0) > 0
      || (Array.isArray(day.metrics?.activeEstimators) && day.metrics.activeEstimators.length > 0)));
  const hasShadowDaily = daily.some((day) => day.observed !== false
    && ((compactorNumber(day.shadowCalls) ?? 0) > 0
      || (compactorNumber(day.shadowSavedTokens) ?? 0) > 0
      || (Array.isArray(day.metrics?.shadowEstimators) && day.metrics.shadowEstimators.length > 0)));

  const renderDailyChart = () => {
    const peak = shadowView ? shadowPeak : activePeak;
    const hasValues = peak > 0;
    const today = shadowView ? shadowToday : activeToday;
    const valueOf = (day) => (shadowView
      ? (compactorNumber(day.shadowSavedTokens) ?? 0)
      : (compactorNumber(day.savedTokens) ?? 0));
    const tipOf = (day) => {
      if (day.observed === false) return t('{date}：未采样', { date: day.date });
      if (shadowView) {
        const tokens = compactorNumber(day.shadowSavedTokens);
        if (tokens === null) return t('{date}：未采样', { date: day.date });
        return tokens > 0
          ? t('{date}：预计可省 {tokens} token（命中 {shadow} 次）', {
            date: day.date,
            tokens: formatCompactorTokens(tokens),
            shadow: day.shadowMatches ?? '—',
          })
          : t('{date}：0 token', { date: day.date });
      }
      const tokens = compactorNumber(day.savedTokens);
      if (tokens === null) return t('{date}：未采样', { date: day.date });
      return tokens > 0
        ? t('{date}：节省 {tokens} token（精简 {replaced} 次 · {bytes}）', {
          date: day.date,
          tokens: formatCompactorTokens(tokens),
          replaced: day.replaced ?? '—',
          bytes: formatCompactorBytes(day.savedBytes),
        })
        : t('{date}：0 token', { date: day.date });
    };
    return h('div', { className: 'dsh-mcp-compactor-chart' },
      h('div', { className: 'dsh-mcp-compactor-chart-head' },
        h('div', { className: 'dsh-mcp-compactor-chart-title-wrap' },
          h('span', { className: 'dsh-mcp-compactor-chart-title' },
            shadowView
              ? t('每日预计节省 Token（近 {days} 天）', { days: daily.length })
              : t('每日节省 Token（近 {days} 天）', { days: daily.length })),
          h('span', { className: 'dsh-mcp-compactor-chart-legend' },
            h('span', { className: 'dsh-mcp-compactor-legend-item' },
              h('span', { className: 'dsh-mcp-compactor-legend-dot ' + (shadowView ? 'is-shadow' : 'is-active') }),
              shadowView ? t('预计节省') : t('实际节省'),
            ),
          ),
        ),
        h('span', { className: 'dsh-mcp-compactor-card-meta' },
          shadowView
            ? t('今日预计 {today} · 峰值 {peak}', {
              today: formatCompactorTokens(shadowToday),
              peak: formatCompactorTokens(shadowPeak),
            })
            : t('今日 {today} · 峰值 {peak}', {
              today: formatCompactorTokens(activeToday),
              peak: formatCompactorTokens(activePeak),
            })),
      ),
      h('div', {
        className: 'dsh-mcp-compactor-chart-bars' + (hasValues ? '' : ' is-empty'),
        role: 'img',
        'aria-label': shadowView
          ? t('近 {days} 天每日预计节省 Token 柱状图', { days: daily.length })
          : t('近 {days} 天每日节省 Token 柱状图', { days: daily.length }),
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
                className: 'dsh-mcp-compactor-bar-fill' + (shadowView ? ' is-shadow' : ''),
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

  return h('div', { className: 'dsh-mcp-compactor' },
    h('div', { className: 'dsh-mcp-compactor-head' },
      h('div', { className: 'dsh-mcp-compactor-title-wrap' },
        h('div', { className: 'dsh-mcp-compactor-title' },
          t('输出精简'),
          h(HintMarker, { text: t('在工具执行后精简输出，原始内容会保留，需要时可以按需回读。不改写命令，也不需要安装外部工具。') }),
        ),
      ),
      h('div', { className: 'dsh-mcp-compactor-head-right' },
        h(Btn, {
          cls: 'sm',
          icon: 'refresh',
          onClick: () => load(true),
          disabled: loading || saving,
          children: loading ? t('刷新中…') : t('刷新'),
        }),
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

    runtimeMismatch
      ? h(Notice, {
        tone: 'warn',
        icon: 'warn',
        title: t('运行状态与保存设置不一致'),
        children: activeMode !== savedMode
          ? t('当前实例仍按「{live}」执行，已保存设置为「{saved}」。请显式停用当前运行或同步已保存设置。', {
            live: compactorModeLabel(activeMode),
            saved: compactorModeLabel(savedMode),
          })
          : t('当前实例的运行设置与已保存设置不同。请显式同步已保存设置。'),
        actions: [
          activeMode !== 'off'
            ? h(Btn, {
              key: 'stop-live',
              cls: 'sm',
              disabled: saving || loading,
              onClick: () => setMode('off'),
              children: t('停用当前运行'),
            })
            : null,
          h(Btn, {
            key: 'sync-live',
            cls: 'sm',
            disabled: saving || loading,
            onClick: syncLiveSettings,
            children: t('同步已保存设置'),
          }),
        ],
      })
      : null,

    wasm?.degraded
      ? h(Notice, {
        tone: 'warn',
        icon: 'warn',
        title: t('暂时无法精简'),
        children: t('输出会保持原样，工具仍可正常使用。'),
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
        title: t('部分统计可能不准确'),
        children: t('有 {count} 次统计记录写入失败，保存的记录可能不完整。', { count: auditErrors }),
      })
      : null,

    h('div', { className: 'dsh-mcp-compactor-card' },
      h('div', { className: 'dsh-mcp-compactor-card-head' },
        h('div', { className: 'dsh-mcp-compactor-card-title' }, t('运行模式')),
        h('span', { className: 'dsh-mcp-compactor-card-meta' }, t('保存后立即生效')),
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
      h('div', { className: 'dsh-mcp-compactor-note' },
        t('开启后会自动识别并精简受支持的命令、测试与构建输出，无需手动配置。')),
    ),

    h('div', { className: 'dsh-mcp-compactor-card' },
      h('div', { className: 'dsh-mcp-compactor-card-head' },
        h('div', { className: 'dsh-mcp-compactor-card-title' }, shadowView ? t('预计节省') : t('实际节省')),
        totalCalls !== null && totalCalls > 0
          ? h('span', { className: 'dsh-mcp-compactor-card-meta' }, t('共观察 {count} 次调用', { count: totalCalls }))
          : null,
      ),
      shadowView
        ? h('div', { className: 'dsh-mcp-compactor-stats-strip' },
          h('div', { className: 'dsh-mcp-ctx-stat' },
            h('div', { className: 'dsh-mcp-ctx-stat-value' }, formatCompactorBytes(shadowSavedBytes)),
            h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('预计可减少')),
            h('div', { className: 'dsh-mcp-ctx-stat-note' },
              shadowSavedBytes === null
                ? t('数据未知')
                : shadowSavingsPct
                  ? t('约可缩减 {rate} · 命中 {count} 次', { rate: shadowSavingsPct, count: shadowMatches ?? '—' })
                  : t('命中 {count} 次', { count: shadowMatches ?? '—' })),
          ),
          h('div', { className: 'dsh-mcp-ctx-stat' },
            h('div', { className: 'dsh-mcp-ctx-stat-value' }, formatCompactorTokens(shadowSavedTokens)),
            h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('预计节省 Token')),
            h('div', { className: 'dsh-mcp-ctx-stat-note' }, t('按输出文本估算')),
          ),
          h('div', { className: 'dsh-mcp-ctx-stat' },
            h('div', { className: 'dsh-mcp-ctx-stat-value' }, shadowMatches === null ? '—' : String(shadowMatches)),
            h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('预计精简次数')),
            h('div', { className: 'dsh-mcp-ctx-stat-note' }, t('未改动模型看到的输出')),
          ),
        )
        : h('div', { className: 'dsh-mcp-compactor-stats-strip' },
          h('div', { className: 'dsh-mcp-ctx-stat' },
            h('div', { className: 'dsh-mcp-ctx-stat-value' }, formatCompactorBytes(savedBytes)),
            h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('实际减少')),
            h('div', { className: 'dsh-mcp-ctx-stat-note' },
              savedBytes === null
                ? t('数据未知')
                : replaced !== null && replaced > 0
                  ? (savingsPct
                    ? t('缩减 {rate} · 精简 {count} 次', { rate: savingsPct, count: replaced })
                    : t('已精简 {count} 次', { count: replaced }))
                  : t('还没有精简过输出')),
          ),
          h('div', { className: 'dsh-mcp-ctx-stat' },
            h('div', { className: 'dsh-mcp-ctx-stat-value' }, formatCompactorTokens(savedTokens)),
            h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('节省 Token')),
            h('div', { className: 'dsh-mcp-ctx-stat-note' },
              savedTokens === null ? t('数据未知') : t('按输出文本估算')),
          ),
          h('div', { className: 'dsh-mcp-ctx-stat' },
            h('div', { className: 'dsh-mcp-ctx-stat-value' }, compactorSignedBytes(netSavedBytes)),
            h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('回读后净节省')),
            h('div', { className: 'dsh-mcp-ctx-stat-note' },
              netSavedBytes === null
                ? t('数据未知')
                : recalled !== null && recalled > 0
                  ? (recallCostBytes !== null
                    ? t('回读 {count} 次 · 回读 {bytes}', { count: recalled, bytes: formatCompactorBytes(recallCostBytes) })
                    : t('回读 {count} 次', { count: recalled }))
                  : (recallPct ? t('召回率 {rate}', { rate: recallPct }) : t('未回读原文'))),
          ),
        ),
      daily.length > 0 && (shadowView ? hasShadowDaily : hasActiveDaily)
        ? renderDailyChart()
        : h('div', { className: 'dsh-mcp-compactor-note' }, t('还没有可显示的每日趋势')),
    ),

    h('div', { className: 'dsh-mcp-compactor-card' },
      h('div', { className: 'dsh-mcp-compactor-card-head' },
        h('div', { className: 'dsh-mcp-compactor-card-title' }, t('原文回读')),
        h('span', { className: 'dsh-mcp-compactor-card-meta' },
          t('已保留 {count} 条 · {bytes}', { count: sidecar.count ?? 0, bytes: formatCompactorBytes(sidecar.totalBytes ?? 0) })),
      ),
      h('div', { className: 'dsh-mcp-compactor-sidecar-row' },
        h('div', { className: 'dsh-mcp-compactor-filter-info' },
          h('div', { className: 'dsh-mcp-compactor-card-title' }, t('需要时可回读原文')),
          h('div', { className: 'dsh-mcp-compactor-note' }, t('精简前的原文会暂时保留，需要时可以按范围取回。')),
        ),
        h(Toggle, {
          on: recallPolicy.enabled === true,
          disabled: saving || loading,
          label: t('需要时可回读原文'),
          onChange: (next) => toggleRecall(next),
        }),
      ),
      h('div', { className: 'dsh-mcp-compactor-sidecar-meta' },
        h('span', null, t('已保留 {count} 条', { count: sidecar.count ?? 0 })),
        h('span', null, t('占用空间 {bytes}', { bytes: formatCompactorBytes(sidecar.totalBytes ?? 0) })),
        h(Btn, {
          cls: 'sm',
          icon: 'trash',
          disabled: clearing || loading || (sidecar.count ?? 0) === 0,
          onClick: clearSidecar,
          children: clearing ? t('清理中…') : t('清理缓存'),
        }),
      ),
    ),
  );
};

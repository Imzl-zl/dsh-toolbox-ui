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

function formatCompactorClock(isoDate) {
  if (typeof isoDate !== 'string') return '—';
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return '—';
  return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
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

function compactorSameFilterSet(left, right) {
  const leftSet = new Set(Array.isArray(left) ? left : []);
  const rightSet = new Set(Array.isArray(right) ? right : []);
  if (leftSet.size !== rightSet.size) return false;
  for (const value of leftSet) if (!rightSet.has(value)) return false;
  return true;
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
  'binary-output',
]);

const COMPACTOR_REJECTED_REASONS = new Set([
  'renderer-roundtrip-mismatch',
  'non-transformable-outcome',
  'non-run-flag',
  'vitest-watch-bypass',
  'unsupported-tool',
  'recall-disabled',
  'recall-unavailable',
  'recall-expired',
  'recall-session-required',
  'recall-invalid-record',
  'recall-selector-too-large',
  'recall-ambiguous-path',
  'recall-ambiguous-commit',
  'sidecar-session-required',
  'sidecar-entry-too-large',
  'sidecar-save-failed',
  'sidecar-capacity-exceeded',
  'sidecar-capacity-unknown',
  'sidecar-invalid-record',
  'recovery-settings-changed',
  'unexpected-lossy-output',
  'duplicate-json-key',
  'invalid-json',
  'insufficient-toon-gain',
  'not-smaller-with-hint',
  'not-smaller',
  'insufficient-path-gain',
  'no-token-gain',
  'no-cleaning-gain',
  'filter-not-admitted',
  'core-kept-raw',
]);

const COMPACTOR_OPPORTUNITY_REASONS = new Set([
  'no-matching-template',
  'not-json',
  'non-clean-output',
  'no-uniform-table',
]);

function compactorReasonCategory(reason) {
  if (typeof reason !== 'string' || reason.length === 0) return 'unknown';
  if (COMPACTOR_PROTECTED_REASONS.has(reason) || reason.startsWith('input-exceeds')) return 'protected';
  if (
    COMPACTOR_REJECTED_REASONS.has(reason)
    || reason.endsWith('-bypass-flag')
    || reason.startsWith('filter-disabled:')
    || reason.startsWith('wasm-')
  ) return 'rejected';
  if (COMPACTOR_OPPORTUNITY_REASONS.has(reason)) return 'opportunity';
  return 'unknown';
}

function compactorReasonCategoryLabel(category) {
  if (category === 'protected') return t('保护');
  if (category === 'rejected') return t('拒绝');
  if (category === 'opportunity') return t('可优化');
  return t('未知');
}

function compactorAdmission(spec) {
  const raw = spec?.admission;
  if (!raw || typeof raw !== 'object') {
    return {
      candidate: null,
      activeAllowed: null,
      recommendation: 'unknown',
      operations: [],
      availableOperations: [],
      availableTemplates: [],
      missingOperations: [],
      platforms: [],
      verifiedVersion: null,
      verifiedVersions: [],
      currentPlatform: null,
      currentHostVersion: null,
    };
  }
  const strings = (value) => (Array.isArray(value)
    ? value.filter((item) => typeof item === 'string' && item.length > 0)
    : []);
  const operations = strings(raw.operations);
  const availableOperations = strings(raw.availableOperations);
  const availableTemplates = strings(raw.availableTemplates);
  const missingOperations = strings(raw.missingOperations);
  const platforms = Array.isArray(raw.platforms)
    ? raw.platforms.filter((item) => typeof item === 'string' && item.length > 0)
    : [];
  const currentPlatform = typeof raw.currentPlatform === 'string' && raw.currentPlatform.length > 0
    ? raw.currentPlatform
    : null;
  const verifiedVersion = typeof raw.verifiedVersion === 'string' && raw.verifiedVersion.length > 0
    ? raw.verifiedVersion
    : null;
  const verifiedVersions = strings(raw.verifiedVersions);
  const currentHostVersion = typeof raw.currentHostVersion === 'string' && raw.currentHostVersion.length > 0
    ? raw.currentHostVersion
    : null;
  const candidate = typeof raw.candidate === 'boolean' ? raw.candidate : null;
  const activeAllowed = typeof raw.activeAllowed === 'boolean' ? raw.activeAllowed : null;
  const coversCurrentVersion = currentHostVersion !== null
    && (verifiedVersions.length > 0
      ? verifiedVersions.includes(currentHostVersion)
      : verifiedVersion !== null && verifiedVersion === currentHostVersion);
  const recommendation = raw.recommendation === 'recommended'
    && candidate === true
    && activeAllowed === true
    && (availableOperations.length > 0 || operations.length > 0)
    && platforms.length > 0
    && currentPlatform !== null
    && platforms.includes(currentPlatform)
    && currentHostVersion !== null
    && coversCurrentVersion
    ? 'recommended'
    : 'unknown';
  return {
    candidate,
    activeAllowed,
    recommendation,
    operations,
    availableOperations,
    availableTemplates,
    missingOperations,
    platforms,
    verifiedVersion,
    verifiedVersions,
    currentPlatform,
    currentHostVersion,
  };
}

function compactorAdmissionLabel(spec) {
  const admission = compactorAdmission(spec);
  const status = admission.recommendation === 'recommended' ? t('推荐') : t('资格未知');
  const candidateLabel = admission.candidate === true
    ? t('可评估')
    : admission.candidate === false
      ? t('不可评估')
      : t('未知');
  const activeLabel = admission.activeAllowed === true
    ? t('允许')
    : admission.activeAllowed === false
      ? t('保留原文')
      : t('未知');
  const parts = [
    t('候选：{status}', { status: candidateLabel }),
    t('准入：{status}', { status }),
    t('主动模式：{status}', { status: activeLabel }),
  ];
  if (admission.availableOperations.length > 0) {
    parts.push(t('当前可用操作：{operations}', { operations: admission.availableOperations.join(' · ') }));
  } else if (admission.operations.length > 0) {
    parts.push(t('操作：{operations}', { operations: admission.operations.join(' · ') }));
  }
  if (admission.missingOperations.length > 0) {
    parts.push(t('未覆盖操作：{operations}', { operations: admission.missingOperations.join(' · ') }));
  }
  if (admission.platforms.length > 0) {
    parts.push(admission.currentPlatform
      ? t('平台：{platforms}（当前 {current}）', {
        platforms: admission.platforms.join(' · '),
        current: admission.currentPlatform,
      })
      : t('平台：{platforms}', { platforms: admission.platforms.join(' · ') }));
  } else if (admission.currentPlatform) {
    parts.push(t('当前平台：{current}', { current: admission.currentPlatform }));
  }
  if (admission.verifiedVersions.length > 0) {
    parts.push(t('验证版本：{version}', { version: admission.verifiedVersions.join(' · ') }));
  } else if (admission.verifiedVersion) {
    parts.push(t('验证版本：{version}', { version: admission.verifiedVersion }));
  }
  if (admission.currentHostVersion) {
    parts.push(t('当前宿主版本：{version}', { version: admission.currentHostVersion }));
  }
  return parts.join(' · ');
}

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
  if (reason === 'binary-output') return t('二进制输出');
  if (reason === 'renderer-roundtrip-mismatch') return t('展示格式无法可靠还原');
  if (reason === 'non-transformable-outcome') return t('展示格式不可转换');
  if (reason === 'filter-not-admitted') return t('规则未获主动准入');
  if (reason === 'no-matching-template') return t('没有匹配的命令规则');
  if (reason === 'non-clean-output') return t('不满足安全格式');
  if (reason === 'ambiguous-path-output' || reason === 'recall-ambiguous-path') return t('路径匹配不唯一');
  if (reason === 'recall-ambiguous-commit') return t('提交哈希前缀不唯一');
  if (reason === 'not-json' || reason === 'invalid-json' || reason === 'duplicate-json-key'
    || reason === 'no-uniform-table' || reason === 'insufficient-toon-gain') {
    return t('JSON 不适用或未达阈值');
  }
  if (reason === 'empty-output' || reason === 'empty-stdout') return t('输出为空');
  if (reason === 'recall-disabled') return t('已关闭召回');
  if (reason === 'sidecar-entry-too-large') return t('超出单条缓存上限');
  if (reason === 'sidecar-capacity-exceeded') return t('原文缓存容量不足');
  if (reason === 'sidecar-capacity-unknown') return t('原文缓存容量未知');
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

function compactorRecallOutcomeLabel(outcome) {
  if (outcome === 'hit') return t('回读命中');
  if (outcome === 'selector-miss') return t('选区未命中');
  if (outcome === 'selector-rejected') return t('选区被拒绝');
  if (outcome === 'recall-expired' || outcome === 'expired') return t('原文已过期');
  if (outcome === 'recall-unavailable') return t('原文不可用');
  if (outcome === 'recall-session-required') return t('缺少可信会话标识');
  if (outcome === 'recall-invalid-record') return t('原文缓存格式无效');
  if (outcome === 'recall-selector-too-large') return t('回读范围过大');
  if (outcome === 'recall-ambiguous-path') return t('路径匹配不唯一');
  if (outcome === 'recall-ambiguous-commit') return t('提交哈希前缀不唯一');
  return outcome || t('未知');
}

function useCompactorState({ call, flash }) {
  const [status, setStatus] = useState(null);
  const [settings, setSettings] = useState(null);
  const [stats, setStats] = useState(null);
  const [evaluation, setEvaluation] = useState(null);
  const [evaluationAvailability, setEvaluationAvailability] = useState({ available: true, reason: null });
  const [addedFilters, setAddedFilters] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState('');
  const mountedRef = useRef(true);
  const readSequence = useRef(0);
  const evaluationEpoch = useRef(0);
  const savingSequence = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      readSequence.current += 1;
      evaluationEpoch.current += 1;
    };
  }, []);

  const load = useCallback(async (notify = false) => {
    const sequence = ++readSequence.current;
    const ownedEvaluationEpoch = ++evaluationEpoch.current;
    if (typeof call !== 'function') {
      if (!mountedRef.current || sequence !== readSequence.current) return;
      setLoading(false);
      setError(t('输出精简服务未连接'));
      setEvaluation(null);
      setEvaluationAvailability({ available: false, reason: 'unconfirmed' });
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
      if (evaluationEpoch.current === ownedEvaluationEpoch) {
        const availability = statsRes.evaluationAvailability
          ?? statusRes.evaluationAvailability
          ?? { available: true, reason: null };
        setEvaluationAvailability(availability);
        setEvaluation(availability?.available === false
          ? null
          : (statsRes.evaluation ?? statusRes.evaluation ?? null));
      }
      setError('');
      if (notify && flash) flash(t('已刷新输出精简状态'));
    } catch (err) {
      if (!mountedRef.current || sequence !== readSequence.current) return;
      setError(String(err?.message || err));
      if (evaluationEpoch.current === ownedEvaluationEpoch) {
        setEvaluation(null);
        setEvaluationAvailability({ available: false, reason: 'unconfirmed' });
      }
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

  const applySettings = useCallback(async (patch, successMessage, options = {}) => {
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
      const payload = { settings: patch, expectedSettings };
      if (Object.prototype.hasOwnProperty.call(options, 'expectedFilters')) {
        payload.expectedFilters = options.expectedFilters;
      }
      const res = await call('updateSettings', payload);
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
    if (nextMode === savedMode && nextMode === liveMode) return;
    const option = COMPACTOR_MODE_OPTIONS.find((item) => item.id === nextMode);
    applySettings({ mode: nextMode }, t('已切换为「{mode}」', { mode: t(option ? option.label : nextMode) }));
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

  const startEvaluation = useCallback(async (candidateFilters) => {
    if (typeof call !== 'function') return null;
    readSequence.current += 1;
    setLoading(false);
    const epoch = ++evaluationEpoch.current;
    const savingOwnership = ++savingSequence.current;
    setSaving(true);
    setError('');
    try {
      const res = await call('startEvaluation', { candidateFilters, ttlMinutes: 30 });
      if (!mountedRef.current || epoch !== evaluationEpoch.current) return null;
      if (!res?.ok) throw new Error(res?.error || t('启动本会话评估失败'));
      setEvaluation(res.evaluation ?? null);
      setEvaluationAvailability(res.evaluationAvailability ?? { available: true, reason: null });
      if (flash) flash(t('已启动本会话评估'));
      return res;
    } catch (err) {
      if (!mountedRef.current || epoch !== evaluationEpoch.current) return null;
      setEvaluation(null);
      setEvaluationAvailability({ available: false, reason: 'unconfirmed' });
      const msg = String(err?.message || err);
      setError(msg);
      if (flash) flash(msg, 'err');
      return null;
    } finally {
      if (mountedRef.current && savingOwnership === savingSequence.current) setSaving(false);
    }
  }, [call, flash]);

  const stopEvaluation = useCallback(async () => {
    if (typeof call !== 'function') return null;
    readSequence.current += 1;
    setLoading(false);
    const epoch = ++evaluationEpoch.current;
    const savingOwnership = ++savingSequence.current;
    setSaving(true);
    setError('');
    try {
      const res = await call('stopEvaluation');
      if (!mountedRef.current || epoch !== evaluationEpoch.current) return null;
      if (!res?.ok) throw new Error(res?.error || t('停止本会话评估失败'));
      setEvaluation(res.evaluation ?? null);
      setEvaluationAvailability(res.evaluationAvailability ?? { available: true, reason: null });
      if (flash) flash(t('已停止本会话评估'));
      return res;
    } catch (err) {
      if (!mountedRef.current || epoch !== evaluationEpoch.current) return null;
      setEvaluation(null);
      setEvaluationAvailability({ available: false, reason: 'unconfirmed' });
      const msg = String(err?.message || err);
      setError(msg);
      if (flash) flash(msg, 'err');
      return null;
    } finally {
      if (mountedRef.current && savingOwnership === savingSequence.current) setSaving(false);
    }
  }, [call, flash]);

  return {
    status,
    settings,
    stats,
    evaluation,
    evaluationAvailability,
    addedFilters,
    loading,
    saving,
    clearing,
    error,
    load,
    setMode,
    syncLiveSettings,
    toggleFilter,
    setAllFilters,
    toggleCategoryFilters,
    addRecommendedFilters,
    undoAddedFilters,
    toggleRecall,
    clearSidecar,
    startEvaluation,
    stopEvaluation,
  };
}

const CompactorFace = ({ call, flash }) => {
  const {
    status,
    settings,
    stats,
    evaluation,
    evaluationAvailability,
    addedFilters,
    loading,
    saving,
    clearing,
    error,
    load,
    setMode,
    syncLiveSettings,
    toggleFilter,
    setAllFilters,
    toggleCategoryFilters,
    addRecommendedFilters,
    undoAddedFilters,
    toggleRecall,
    clearSidecar,
    startEvaluation,
    stopEvaluation,
  } = useCompactorState({ call, flash });
  const [searchQuery, setSearchQuery] = useState('');
  // 所有过滤器分类默认折叠，用户按需展开或搜索自动展开。
  const [openGroups, setOpenGroups] = useState({});
  const [evaluationCandidateChoice, setEvaluationCandidateChoice] = useState([]);
  const [evaluationCandidateTouched, setEvaluationCandidateTouched] = useState(false);
  const [evaluationCustomOpen, setEvaluationCustomOpen] = useState(false);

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
  const recommendedIds = [...new Set(
    (Array.isArray(status?.supportedFilterSpecs) ? status.supportedFilterSpecs : [])
      .filter((spec) => spec?.reversible === true
        && typeof spec.id === 'string'
        && supportedFilters.includes(spec.id)
        && compactorAdmission(spec).recommendation === 'recommended')
      .map((spec) => spec.id),
  )];
  const missingRecommended = recommendedIds.filter((id) => !enabledFilters.includes(id));
  const evaluationCandidateIds = [...new Set(
    (Array.isArray(status?.supportedFilterSpecs) ? status.supportedFilterSpecs : [])
      .filter((spec) => compactorAdmission(spec).candidate === true
        && typeof spec.id === 'string'
        && supportedFilters.includes(spec.id))
      .map((spec) => spec.id),
  )];
  const evaluationCandidateGroups = categoryOrder
    .map((category) => ({
      category,
      ids: evaluationCandidateIds.filter((filterId) => (
        specById[filterId]?.category ?? COMPACTOR_FILTER_META[filterId]?.category ?? 'test'
      ) === category),
    }))
    .filter((group) => group.ids.length > 0);
  const evaluationCandidates = (evaluationCandidateTouched ? evaluationCandidateChoice : recommendedIds)
    .filter((id) => evaluationCandidateIds.includes(id));
  const evaluationCandidateSummary = evaluationCandidates.length === 0
    ? null
    : evaluationCandidates.length <= 3
      ? t('已选 {count} 项：{names}', {
        count: evaluationCandidates.length,
        names: evaluationCandidates
          .map((filterId) => {
            const meta = COMPACTOR_FILTER_META[filterId];
            return meta ? t(meta.label) : filterId;
          })
          .join(t('、')),
      })
      : t('已选 {count} 项', { count: evaluationCandidates.length });
  const liveFilterSet = Array.isArray(liveSettings?.filters)
    ? liveSettings.filters
    : (Array.isArray(status?.filters) ? status.filters : enabledFilters);
  const evaluationDiffersFromLive = evaluationCandidates.length > 0
    && !compactorSameFilterSet(evaluationCandidates, liveFilterSet);
  const evaluationAvailable = evaluationAvailability?.available !== false;
  const evaluationState = evaluation?.state ?? 'off';
  const evaluationDelta = compactorNumber(evaluation?.deltaBytes);
  const evaluationNote = !evaluationAvailable
    ? t('当前无法确认评估所属会话，评估详情已隐藏；普通统计仍可用。')
    : evaluationState === 'armed'
    ? t('已准备，将在当前会话下一次受支持调用时绑定（至 {time}）', {
      time: formatCompactorClock(evaluation?.expiresAt),
    })
    : evaluationState === 'active'
      ? t('评估中（至 {time}）· 已评估 {evaluated} · 未评估 {unevaluated} · 同输入差额 {bytes}', {
        time: formatCompactorClock(evaluation?.expiresAt),
        evaluated: evaluation?.evaluatedCalls ?? 0,
        unevaluated: evaluation?.unevaluatedCalls ?? 0,
        bytes: compactorSignedBytes(evaluationDelta),
      })
      : evaluationState === 'expired'
        ? t('评估已过期')
        : evaluationState === 'stopped'
          ? t('已停止')
          : t('未开启');
  const canUndoAdded = addedFilters.some((id) => enabledFilters.includes(id));
  const toggleEvaluationCandidate = (filterId, enabled) => {
    const selected = new Set(evaluationCandidates);
    if (enabled) selected.add(filterId);
    else selected.delete(filterId);
    setEvaluationCandidateChoice(evaluationCandidateIds.filter((id) => selected.has(id)));
    setEvaluationCandidateTouched(true);
  };
  const supportedTools = Array.isArray(status?.supportedTools) && status.supportedTools.length > 0
    ? status.supportedTools
    : ['pwsh', 'bash', 'job_output', 'mcp__*'];
  const recallPolicy = settings?.recall ?? { enabled: true, ttlHours: 72, maxTotalBytes: 32 * 1024 * 1024, maxEntryBytes: 256 * 1024 };
  const sidecar = stats?.sidecar ?? status?.sidecar ?? { count: 0, totalBytes: 0, directory: '' };
  const wasm = status?.wasm ?? null;
  const recallRegistered = status?.recallToolRegistered === true;

  const totalCalls = compactorNumber(stats?.totalCalls);
  const replaced = compactorNumber(stats?.replaced);
  const shadowMatches = compactorNumber(stats?.shadowMatches);
  const bypassed = compactorNumber(stats?.bypassed);
  const recalled = compactorNumber(stats?.recalled);
  const rawBytes = compactorNumber(stats?.rawBytes);
  const savedBytes = compactorNumber(stats?.savedBytes);
  const shadowRawBytes = compactorNumber(stats?.shadowRawBytes);
  const shadowSavedBytes = compactorNumber(stats?.shadowSavedBytes);
  const recallBytes = compactorNumber(stats?.recallBytes);
  const recallRequestBytes = compactorNumber(stats?.recallRequestBytes);
  const recallCostBytes = recallBytes !== null && recallRequestBytes !== null
    ? recallBytes + recallRequestBytes
    : null;
  const recallMisses = compactorNumber(stats?.recallMisses);
  const netSavedBytes = compactorNumber(stats?.netSavedBytes);
  const savedTokens = compactorNumber(stats?.savedTokens);
  const metrics = stats?.metrics && typeof stats.metrics === 'object' ? stats.metrics : null;
  const byEstimator = stats?.byEstimator && typeof stats.byEstimator === 'object' ? stats.byEstimator : {};
  const activeEstimatorNames = Array.isArray(metrics?.activeEstimators)
    ? metrics.activeEstimators.filter((name) => typeof name === 'string')
    : Object.keys(byEstimator);
  const activeEstimatorsMixed = activeEstimatorNames.length > 1;
  const tokenCardValue = activeEstimatorsMixed ? null : savedTokens;
  const activeEstimatorBreakdown = activeEstimatorNames
    .map((name) => {
      const value = compactorNumber(byEstimator[name]?.savedTokens);
      return name + ' ' + (value === null ? t('未知') : formatCompactorTokens(value));
    })
    .join(' · ');
  const daily = Array.isArray(stats?.daily) ? stats.daily : [];
  const todayEntry = daily.length > 0 ? daily[daily.length - 1] : null;
  const activeToday = compactorNumber(todayEntry?.savedTokens);
  const activeValues = daily.map(day => compactorNumber(day.savedTokens)).filter(value => value !== null);
  const activePeak = activeValues.length > 0 ? Math.max(...activeValues) : null;
  const shadowToday = compactorNumber(todayEntry?.shadowSavedTokens);
  const shadowValues = daily.map(day => compactorNumber(day.shadowSavedTokens)).filter(value => value !== null);
  const shadowPeak = shadowValues.length > 0 ? Math.max(...shadowValues) : null;
  const hasActiveDaily = daily.some(day => day.observed !== false
    && ((compactorNumber(day.activeCalls) ?? 0) > 0
      || (compactorNumber(day.savedTokens) ?? 0) > 0
      || (Array.isArray(day.metrics?.activeEstimators) && day.metrics.activeEstimators.length > 0)));
  const hasShadowDaily = daily.some(day => day.observed !== false
    && ((compactorNumber(day.shadowCalls) ?? 0) > 0
      || (compactorNumber(day.shadowSavedTokens) ?? 0) > 0
      || (Array.isArray(day.metrics?.shadowEstimators) && day.metrics.shadowEstimators.length > 0)));
  const statsObserved = typeof stats?.coverage?.currentRecords === 'number'
    ? stats.coverage.currentRecords > 0
    : totalCalls !== null;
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
      category: compactorReasonCategory(reason),
      count: compactorNumber(count) ?? 0,
      bytes: Object.prototype.hasOwnProperty.call(bypassBytesByReason, reason)
        ? compactorNumber(bypassBytesByReason[reason])
        : null,
    }))
    .filter((entry) => entry.count > 0)
    .sort((left, right) => (right.bytes ?? -1) - (left.bytes ?? -1) || right.count - left.count);
  const protectedReasons = reasonEntries.filter((entry) => entry.category === 'protected');
  const protectedCount = protectedReasons.reduce((sum, entry) => sum + entry.count, 0);
  const protectedBytes = protectedReasons.length > 0 && protectedReasons.every((entry) => entry.bytes !== null)
    ? protectedReasons.reduce((sum, entry) => sum + entry.bytes, 0)
    : null;
  const opportunity = reasonEntries.find((entry) => entry.category === 'opportunity' && entry.bytes > 0) ?? null;
  const filterContributions = Object.entries(byFilter)
    .map(([filter, bucket]) => ({
      filter,
      replaced: compactorNumber(bucket?.replaced) ?? 0,
      savedBytes: compactorNumber(bucket?.savedBytes),
    }))
    .filter((entry) => entry.replaced > 0 || (entry.savedBytes !== null && entry.savedBytes > 0))
    .sort((left, right) => (right.savedBytes ?? -1) - (left.savedBytes ?? -1)
      || right.replaced - left.replaced)
    .slice(0, 5);
  const auditErrors = (Number(stats?.auditReadErrors) || 0) + (Number(stats?.auditWriteErrors) || 0);
  const estimatorItems = Object.entries(byEstimator)
    .filter(([, bucket]) => (compactorNumber(bucket?.calls) ?? 0) > 0)
    .map(([name, bucket]) => {
      const parts = [name + ' ×' + bucket.calls];
      if (Object.prototype.hasOwnProperty.call(bucket, 'savedTokens')) {
        const active = compactorNumber(bucket.savedTokens);
        parts.push(active === null
          ? t('主动 Token 未知')
          : t('主动 {tokens} token', { tokens: formatCompactorTokens(active) }));
      }
      if (Object.prototype.hasOwnProperty.call(bucket, 'shadowSavedTokens')) {
        const shadow = compactorNumber(bucket.shadowSavedTokens);
        parts.push(shadow === null
          ? t('影子 Token 未知')
          : t('影子 {tokens} token', { tokens: formatCompactorTokens(shadow) }));
      }
      return parts.join(' · ');
    })
    .join(' · ');
  const callTypeItems = Object.entries(stats?.byCallType && typeof stats.byCallType === 'object' ? stats.byCallType : {})
    .filter(([, bucket]) => (compactorNumber(bucket?.calls) ?? 0) > 0)
    .map(([name, bucket]) => name + ' ×' + bucket.calls)
    .join(' · ');
  const recallOutcomeItems = Object.entries(stats?.recallOutcomes && typeof stats.recallOutcomes === 'object'
    ? stats.recallOutcomes
    : {})
    .filter(([, count]) => (compactorNumber(count) ?? 0) > 0)
    .map(([outcome, count]) => compactorRecallOutcomeLabel(outcome) + ' ×' + count)
    .join(' · ');
  const legacyRecords = compactorNumber(stats?.legacy?.records) ?? compactorNumber(stats?.legacyRecords);
  const incompleteRecords = compactorNumber(stats?.incompleteRecords);
  const auditWriteSuccess = compactorNumber(stats?.auditWrites?.succeeded);
  const auditWriteFailed = compactorNumber(stats?.auditWrites?.failed);

  const dailyEstimatorItems = (day, shadow) => {
    const buckets = day?.byEstimator && typeof day.byEstimator === 'object' ? day.byEstimator : {};
    const metricNames = day?.metrics?.[shadow ? 'shadowEstimators' : 'activeEstimators'];
    const names = Array.isArray(metricNames) ? metricNames : Object.keys(buckets);
    const callField = shadow ? 'shadowCalls' : 'activeCalls';
    const tokenField = shadow ? 'shadowSavedTokens' : 'savedTokens';
    return names
      .filter((name) => typeof name === 'string' && buckets[name] && typeof buckets[name] === 'object')
      .filter((name) => {
        const calls = compactorNumber(buckets[name][callField]);
        return calls === null || calls > 0;
      })
      .map((name) => {
        const value = compactorNumber(buckets[name][tokenField]);
        return name + ' ' + (value === null ? t('未知') : formatCompactorTokens(value));
      })
      .join(' · ');
  };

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
          : t('当前实例的运行过滤器或召回设置与已保存设置不同。请显式同步已保存设置。'),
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
      recommendedIds.length > 0
        ? h('div', { className: 'dsh-mcp-compactor-note-row' },
          h('div', { className: 'dsh-mcp-compactor-filter-info' },
            h('div', { className: 'dsh-mcp-compactor-card-title' }, t('已验证的可逆规则')),
            h('div', { className: 'dsh-mcp-compactor-note' },
              t('合并搜索和文件清单的重复路径，保留完整内容。添加后可选择仅记录或启用。')),
          ),
          h('div', { className: 'dsh-mcp-compactor-actions' },
            h(Btn, {
              cls: 'sm',
              disabled: saving || loading || missingRecommended.length === 0,
              onClick: () => addRecommendedFilters(recommendedIds),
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
      h('div', { className: 'dsh-mcp-compactor-note-row' },
        h('div', { className: 'dsh-mcp-compactor-filter-info' },
          h('div', { className: 'dsh-mcp-compactor-card-title' }, t('本会话同输入评估')),
          evaluationAvailable && evaluationCandidateSummary
            ? h('div', { className: 'dsh-mcp-compactor-eval-summary' }, evaluationCandidateSummary)
            : null,
          h('div', { className: 'dsh-mcp-compactor-note' }, evaluationNote),
          h('div', { className: 'dsh-mcp-compactor-note' },
            evaluationCandidates.length === 0
              ? t('请选择至少一项可评估规则。')
              : !evaluationDiffersFromLive
                ? t('所选组合与当前运行态相同，请增删至少一项再评估。')
                : t('将比较所选组合与当前运行态；评估不会修改保存配置或运行模式。')),
          evaluationAvailable && evaluationCandidateIds.length > 0
            ? h('div', { className: 'dsh-mcp-compactor-eval-custom' },
              h('button', {
                type: 'button',
                className: 'dsh-mcp-compactor-eval-toggle',
                'aria-expanded': evaluationCustomOpen,
                onClick: () => setEvaluationCustomOpen((open) => !open),
              },
                h(Caret, { open: evaluationCustomOpen }),
                h('span', null, evaluationCustomOpen ? t('收起自定义对比') : t('自定义对比')),
              ),
              evaluationCustomOpen
                ? h('div', {
                  className: 'dsh-mcp-compactor-eval-options',
                  role: 'group',
                  'aria-label': t('评估候选组合'),
                },
                  evaluationCandidateGroups.map(({ category, ids }) => h('div', {
                    key: category,
                    className: 'dsh-mcp-compactor-eval-group',
                  },
                    h('div', { className: 'dsh-mcp-compactor-eval-group-title' },
                      t(COMPACTOR_CATEGORY_LABELS[category] ?? category)),
                    h('div', { className: 'dsh-mcp-compactor-eval-group-items' },
                      ids.map((filterId) => {
                        const meta = COMPACTOR_FILTER_META[filterId];
                        const label = meta ? t(meta.label) : filterId;
                        return h('span', { key: filterId, className: 'dsh-mcp-compactor-eval-candidate' },
                          h('label', { className: 'dsh-mcp-compactor-eval-candidate-label' },
                            h('input', {
                              type: 'checkbox',
                              checked: evaluationCandidates.includes(filterId),
                              disabled: saving || loading,
                              'aria-label': t('评估候选 {name}', { name: label }),
                              onChange: (event) => toggleEvaluationCandidate(filterId, event.target.checked === true),
                            }),
                            h('span', null, label),
                          ),
                          meta ? h(HintMarker, { text: t(meta.description) }) : null,
                        );
                      }),
                    ),
                  )),
                )
                : null,
            )
            : null,
        ),
        h('div', { className: 'dsh-mcp-compactor-actions' },
          !evaluationAvailable
            ? h(Btn, {
              cls: 'sm',
              disabled: true,
              children: t('评估推荐规则'),
            })
            : evaluationState === 'armed' || evaluationState === 'active'
            ? h(Btn, {
              cls: 'sm',
              disabled: saving || loading,
              onClick: stopEvaluation,
              children: t('停止评估'),
            })
            : h(Btn, {
              cls: 'sm',
              disabled: saving || loading || !evaluationDiffersFromLive,
              onClick: () => startEvaluation(evaluationCandidates),
              children: t('评估推荐规则'),
            }),
        ),
      ),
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
        h('div', { className: 'dsh-mcp-compactor-card-meta' },
          totalCalls === null
            ? t('调用样本未知')
            : t('共观察 {count} 次调用', { count: totalCalls })),
      ),
      h('div', { className: 'dsh-mcp-compactor-stats-strip' },
        h('div', { className: 'dsh-mcp-ctx-stat' },
          h('div', { className: 'dsh-mcp-ctx-stat-value' }, formatCompactorBytes(savedBytes)),
          h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('实际减少字节')),
          h('div', { className: 'dsh-mcp-ctx-stat-note' },
            savedBytes === null
              ? t('数据未知')
              : savingsPct
                ? t('整体缩减 {rate} · 精简 {count} 次', { rate: savingsPct, count: replaced })
                : (replaced !== null && replaced > 0 ? t('已精简') + ' ' + replaced : t('尚无主动模式输入'))),
        ),
        h('div', { className: 'dsh-mcp-ctx-stat' },
          h('div', { className: 'dsh-mcp-ctx-stat-value' }, formatCompactorBytes(shadowSavedBytes)),
          h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('影子预估减少字节')),
          h('div', { className: 'dsh-mcp-ctx-stat-note' },
            shadowSavedBytes === null
              ? t('数据未知')
              : shadowSavingsPct
                ? t('相对影子输入 {rate} · 命中 {count} 次', { rate: shadowSavingsPct, count: shadowMatches })
                : (shadowMatches !== null && shadowMatches > 0
                  ? t('影子命中 {count}', { count: shadowMatches })
                  : t('尚无影子模式输入'))),
        ),
        h('div', { className: 'dsh-mcp-ctx-stat' },
          h('div', { className: 'dsh-mcp-ctx-stat-value' }, compactorSignedBytes(netSavedBytes)),
          h('div', { className: 'dsh-mcp-ctx-stat-label' },
            t('回读后净收益'),
            h(HintMarker, { text: t('回读成本按返回文本和参数估算，不含工具定义与模型请求封装开销。') }),
          ),
          h('div', { className: 'dsh-mcp-ctx-stat-note' },
            netSavedBytes === null
              ? t('数据未知')
              : (netSavedBytes >= 0
                ? t('回读后净减少 {bytes}', { bytes: formatCompactorBytes(netSavedBytes) })
                : t('回读后净增加 {bytes}', { bytes: formatCompactorBytes(Math.abs(netSavedBytes)) }))
                + ' · '
                + (recallCostBytes !== null
                  ? t('回读 {bytes} · 未命中 {count} 次', {
                    bytes: formatCompactorBytes(recallCostBytes),
                    count: recallMisses ?? '—',
                  })
                  : t('回读成本数据未知')),
          ),
        ),
        h('div', { className: 'dsh-mcp-ctx-stat' },
          h('div', { className: 'dsh-mcp-ctx-stat-value' }, formatCompactorTokens(tokenCardValue)),
          h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('累计节省 Token')),
          h('div', { className: 'dsh-mcp-ctx-stat-note' },
            tokenCardValue === null
              ? (activeEstimatorsMixed && activeEstimatorBreakdown
                ? t('按估算器分列：{items}', { items: activeEstimatorBreakdown })
                : t('数据未知'))
              : savingsPct
                ? t('{bytes} · 平均缩减 {rate}', { bytes: formatCompactorBytes(savedBytes), rate: savingsPct })
                : formatCompactorBytes(savedBytes)),
        ),
      ),
      h('div', { className: 'dsh-mcp-compactor-sidecar-meta' },
        h('span', null, t('已精简') + ' ' + (replaced ?? '—')),
        h('span', null, t('影子命中 {count}', { count: shadowMatches ?? '—' })),
        h('span', null, t('原样放行') + ' ' + (bypassed ?? '—')),
        h('span', null, t('原文召回') + ' ' + (recalled ?? '—')),
        recallPct ? h('span', null, t('召回率 {rate}', { rate: recallPct })) : null,
      ),
      totalCalls === 0
        ? h('div', { className: 'dsh-mcp-compactor-note' }, t('暂无调用统计'))
        : null,
      totalCalls === null
        ? h('div', { className: 'dsh-mcp-compactor-note' }, t('当前版本尚未采样'))
        : null,
      legacyRecords !== null && legacyRecords > 0
        ? h('div', { className: 'dsh-mcp-compactor-note' },
          t('旧版本记录 {count} 条，未并入当前统计', { count: legacyRecords }))
        : null,
      incompleteRecords !== null && incompleteRecords > 0
        ? h('div', { className: 'dsh-mcp-compactor-note' },
          t('当前记录缺少字段 {count} 条，相关指标已标记未知', { count: incompleteRecords }))
        : null,
      estimatorItems
        ? h('div', { className: 'dsh-mcp-compactor-note' }, t('估算器：{items}', { items: estimatorItems }))
        : null,
      callTypeItems
        ? h('div', { className: 'dsh-mcp-compactor-note' }, t('调用类型：{items}', { items: callTypeItems }))
        : null,
      recallOutcomeItems
        ? h('div', { className: 'dsh-mcp-compactor-note' }, t('回读结果：{items}', { items: recallOutcomeItems }))
        : null,
      auditWriteSuccess !== null && auditWriteFailed !== null
        ? h('div', { className: 'dsh-mcp-compactor-note' },
          t('审计写入：成功 {succeeded} · 失败 {failed}', {
            succeeded: auditWriteSuccess,
            failed: auditWriteFailed,
          }))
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
              valueOf: (day) => compactorNumber(day.savedTokens) ?? 0,
              tipOf: (day) => {
                if (day.observed === false || (compactorNumber(day.savedTokens) === null
                  && compactorNumber(day.activeCalls) === 0)) {
                  return t('{date}：未采样', { date: day.date });
                }
                const tokens = compactorNumber(day.savedTokens);
                if (tokens === null) {
                  const items = dailyEstimatorItems(day, false);
                  return items
                    ? t('{date}：按估算器分列：{items}', { date: day.date, items })
                    : t('{date}：Token 数据未知', { date: day.date });
                }
                return tokens > 0
                  ? t('{date}：节省 {tokens} token（精简 {replaced} 次 · {bytes}）', {
                    date: day.date,
                    tokens: formatCompactorTokens(tokens),
                    replaced: day.replaced ?? '—',
                    bytes: formatCompactorBytes(day.savedBytes),
                  })
                  : t('{date}：0 token', { date: day.date });
              },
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
              valueOf: (day) => compactorNumber(day.shadowSavedTokens) ?? 0,
              tipOf: (day) => {
                if (day.observed === false || (compactorNumber(day.shadowSavedTokens) === null
                  && compactorNumber(day.shadowCalls) === 0)) {
                  return t('{date}：未采样', { date: day.date });
                }
                const tokens = compactorNumber(day.shadowSavedTokens);
                if (tokens === null) {
                  const items = dailyEstimatorItems(day, true);
                  return items
                    ? t('{date}：按估算器分列：{items}', { date: day.date, items })
                    : t('{date}：Token 数据未知', { date: day.date });
                }
                return tokens > 0
                  ? t('{date}：影子预估可省 {tokens} token（命中 {shadow} 次）', {
                    date: day.date,
                    tokens: formatCompactorTokens(tokens),
                    shadow: day.shadowMatches ?? '—',
                  })
                  : t('{date}：0 token', { date: day.date });
              },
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
          filterContributions.map((entry) => {
            const meta = COMPACTOR_FILTER_META[entry.filter];
            return h('span', {
              key: entry.filter,
              className: 'dsh-mcp-compactor-reason',
              title: entry.filter,
            }, t('{filter} · 减少 {bytes} · {count} 次', {
              filter: meta ? t(meta.label) : entry.filter,
              bytes: entry.savedBytes === null ? t('数据未知') : formatCompactorBytes(entry.savedBytes),
              count: entry.replaced,
            }));
          }),
        )
        : h('div', { className: 'dsh-mcp-compactor-note' }, t('暂无规则贡献')),
      h('div', { className: 'dsh-mcp-compactor-card-head' },
        h('div', { className: 'dsh-mcp-compactor-card-title' },
          t('未处理输出'),
          h(HintMarker, { text: t('按放行字节排序') }),
        ),
        protectedCount > 0
          ? h('span', { className: 'dsh-mcp-compactor-card-meta' },
            t('保护放行 {count} 次 · {bytes}', {
              count: protectedCount,
              bytes: protectedBytes === null ? t('数据未知') : formatCompactorBytes(protectedBytes),
            }))
          : null,
      ),
      reasonEntries.length > 0
        ? h('div', { className: 'dsh-mcp-compactor-reasons' },
          reasonEntries.slice(0, 10).map((entry) => h('span', {
            key: entry.reason,
            className: 'dsh-mcp-compactor-reason',
            title: entry.reason,
          }, compactorReasonCategoryLabel(entry.category) + ' · ' + compactorReasonLabel(entry.reason) + ' ×' + entry.count
            + (entry.bytes === null
              ? ' · ' + t('数据未知')
              : (entry.bytes > 0 ? ' · ' + formatCompactorBytes(entry.bytes) : '')))),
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
                        h('div', { className: 'dsh-mcp-compactor-note' },
                          compactorAdmissionLabel(specById[filterId])),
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

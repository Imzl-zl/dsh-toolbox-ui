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

function compactorBypassSummary(totals) {
  const groups = new Map();
  const labelFor = (reason) => {
    if (reason === 'filter-not-admitted') return t('当时环境不支持');
    if (reason === 'protected-reader') return t('保留文件原文');
    if (reason === 'ambiguous-command' || reason === 'shell-control-operator') return t('命令含义不明确');
    if (reason.startsWith('sidecar-') || reason.startsWith('recall-')) return t('无法保留或回读原文');
    if (['no-token-gain', 'not-smaller-with-hint', 'not-smaller', 'no-cleaning-gain',
      'insufficient-path-gain', 'insufficient-toon-gain'].includes(reason)) return t('节省太少');
    if (reason === 'tool-error') return t('工具执行出错');
    if (reason === 'not-json' || reason === 'no-uniform-table') return t('输出格式不适用');
    return t('其他原因');
  };
  for (const [reason, bytes] of Object.entries(totals ?? {})) {
    const label = labelFor(reason);
    const previous = groups.get(label);
    groups.set(label, previous === null || compactorNumber(bytes) === null ? null : (previous ?? 0) + bytes);
  }
  return [...groups]
    .sort(([, a], [, b]) => (b ?? -1) - (a ?? -1))
    .slice(0, 3)
    .map(([label, bytes]) => label + ' ' + formatCompactorBytes(bytes))
    .join(' · ');
}

function compactorSettingsSnapshot(value) {
  const recall = value?.recall;
  if (!value || !recall
    || typeof recall.enabled !== 'boolean'
    || !Number.isFinite(recall.ttlHours)
    || !Number.isFinite(recall.maxTotalBytes)
    || !Number.isFinite(recall.maxEntryBytes)) return null;
  return {
    mode: value.mode,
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
      return {
        ...prev,
        mode: nextMode,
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
      const conflictMessage = raw === '输出精简设置已在其他窗口更新，请刷新后同步或切换'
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
    clearSidecar,
  } = useCompactorState({ call, flash });

  const liveSettings = status?.liveSettings ?? null;
  const savedSettingsView = settings ?? status?.effectiveSettings ?? null;
  const activeMode = liveSettings?.mode ?? status?.mode ?? settings?.mode ?? 'off';
  const savedMode = settings?.mode ?? status?.effectiveSettings?.mode ?? activeMode;
  const settingsSignature = (value) => value && typeof value === 'object'
    ? JSON.stringify({
      mode: value.mode ?? null,
      recall: value.recall ?? null,
    })
    : '';
  const runtimeMismatch = status?.runtimeMismatch === true
    || (liveSettings !== null && savedSettingsView !== null
      && settingsSignature(liveSettings) !== settingsSignature(savedSettingsView));
  const compactorModeLabel = (mode) => t(
    (COMPACTOR_MODE_OPTIONS.find((option) => option.id === mode) || { label: mode }).label,
  );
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
  const shadowBreakdown = statsData.shadowByAdmission;
  const bypassSummary = compactorBypassSummary(statsData.byMode?.[shadowView ? 'shadow' : 'active']?.bypassBytesByReason);
  const recallBytes = compactorNumber(statsData.recallBytes);
  const recallRequestBytes = compactorNumber(statsData.recallRequestBytes);
  const recallCostBytes = recallBytes !== null && recallRequestBytes !== null
    ? recallBytes + recallRequestBytes
    : (recallBytes !== null ? recallBytes : null);
  const netSavedBytes = compactorNumber(statsData.netSavedBytes);
  const savedTokens = compactorNumber(statsData.savedTokens);
  const savingsPct = compactorSavingsRate(rawBytes, savedBytes);
  const shadowSavingsPct = compactorSavingsRate(shadowRawBytes, shadowSavedBytes);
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
            h('div', { className: 'dsh-mcp-ctx-stat-value' },
              netSavedBytes === null ? '—' : formatCompactorBytes(Math.abs(netSavedBytes))),
            h('div', { className: 'dsh-mcp-ctx-stat-label' },
              netSavedBytes !== null && netSavedBytes < 0 ? t('回读后多用') : t('回读后净节省')),
            h('div', { className: 'dsh-mcp-ctx-stat-note' },
              netSavedBytes === null
                ? t('数据未知')
                : recalled !== null && recalled > 0
                  ? (recallCostBytes !== null
                    ? t('回读 {count} 次 · 回读 {bytes}', { count: recalled, bytes: formatCompactorBytes(recallCostBytes) })
                    : t('回读 {count} 次', { count: recalled }))
                  : t('未回读原文')),
          ),
        ),
      shadowView && shadowMatches > 0
        ? h('div', { className: 'dsh-mcp-compactor-note' },
          t('预计节省与趋势包含全部观察结果，实际节省还取决于原文回读等条件。'),
          ' ',
          [
            shadowBreakdown?.admitted && t('当时环境支持 {bytes}', {
              bytes: formatCompactorBytes(shadowBreakdown.admitted.shadowSavedBytes),
            }),
            shadowBreakdown?.observationOnly && t('仅供观察 {bytes}', {
              bytes: formatCompactorBytes(shadowBreakdown.observationOnly.shadowSavedBytes),
            }),
            (!shadowBreakdown || shadowBreakdown.unknown) && t('支持情况未知 {bytes}', {
              bytes: formatCompactorBytes(shadowBreakdown ? shadowBreakdown.unknown.shadowSavedBytes : shadowSavedBytes),
            }),
          ].filter(Boolean).join(' · '))
        : null,
      bypassSummary
        ? h('div', { className: 'dsh-mcp-compactor-note' },
          t('未精简的主要原因（按原文大小）'), ' · ', bypassSummary)
        : null,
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

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { AppUpdateCard } from '../components/AppUpdateCard';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { DailyPlanEditor } from '../components/DailyPlanEditor';
import { DefaultDailyPlanEditor } from '../components/DefaultDailyPlanEditor';
import { DictionaryStatusCard } from '../components/DictionaryStatusCard';
import { buildDiagnosticsText, readSafeEnvironmentInfo } from '../components/diagnostics';
import {
  describeError,
  describeImportError,
  formatCount,
  formatShortDate,
} from '../components/format';
import { InlineMessage } from '../components/InlineMessage';
import { LearningRecordsExportPanel } from '../components/LearningRecordsExportPanel';
import { NavBar } from '../components/NavBar';
import { ProgressBar } from '../components/ProgressBar';
import { SegmentedControl } from '../components/SegmentedControl';
import { useToast } from '../components/Toast';
import { useSpeech, type Accent } from '../hooks/speech';
import { useAppUpdates } from '../hooks/useAppUpdates';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { useSettings } from '../hooks/useSettings';
import { useStoragePersistence } from '../hooks/useStoragePersistence';
import { useStudyRefresh } from '../hooks/useStudyRefresh';
import { appRelease } from '../pwa/release';
import { isBackupReminderDue } from '../services/backup';
import { getDailyRecallPlan } from '../services/daily-recall-plan';
import { getDailySpellingPlan } from '../services/spelling-sessions';
import type { AppSettings } from '../types';
import { DataBackupSettings } from './DataBackupSettings';
import styles from './SettingsPage.module.css';

const WIDE_QUERY = '(min-width: 960px)';
const DARK_SCHEME_QUERY = '(prefers-color-scheme: dark)';
const DEFAULT_WIDE_PANEL = 'rules' as const;

type PanelId = 'rules' | 'sound' | 'appearance' | 'backup' | 'export' | 'dictionary' | 'about' | 'all';

const VALID_PANELS = new Set<PanelId>([
  'rules',
  'sound',
  'appearance',
  'backup',
  'export',
  'dictionary',
  'about',
  'all',
]);

interface SettingsNavState {
  fromSettingsIndex?: boolean;
  fromAppBeforeSettings?: boolean;
  directDeepLink?: boolean;
  fallbackToHome?: boolean;
}

const THEME_OPTIONS: ReadonlyArray<{ value: AppSettings['theme']; label: string }> = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
];

const ACCENT_OPTIONS: ReadonlyArray<{ value: Accent; label: string }> = [
  { value: 'en-GB', label: '英音 (en-GB)' },
  { value: 'en-US', label: '美音 (en-US)' },
];

const RETENTION_PERCENTS: readonly number[] = Array.from({ length: 16 }, (_, i) => 80 + i);
const DAY_BOUNDARY_SLOTS: readonly number[] = Array.from({ length: 48 }, (_, i) => i * 30);

function formatBoundaryTime(minutes: number): string {
  const safe = Math.max(0, Math.min(1439, Math.floor(minutes)));
  const h = String(Math.floor(safe / 60)).padStart(2, '0');
  const m = String(safe % 60).padStart(2, '0');
  return `${h}:${m}`;
}

function useMediaMatches(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false,
  );

  useLayoutEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(query);
    setMatches(media.matches);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', onChange);
      return () => media.removeEventListener('change', onChange);
    }
    if (typeof media.addListener === 'function') {
      media.addListener(onChange);
      return () => media.removeListener(onChange);
    }
    return undefined;
  }, [query]);

  return matches;
}

function SoundSettingsPanel({
  settings,
  settingsError,
  saving,
  onAccentChange,
}: {
  settings: AppSettings | null;
  settingsError: unknown;
  saving: boolean;
  onAccentChange: (accent: Accent) => Promise<void>;
}) {
  const speech = useSpeech(15_000);
  const speakingRef = useRef(false);
  speakingRef.current = speech.speakingAccent !== null;

  useEffect(() => {
    return () => {
      if (speakingRef.current && typeof window !== 'undefined' && window.speechSynthesis) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // Ignore browser speech cancellation failures on unmount.
        }
      }
    };
  }, []);

  const currentAccent: Accent = settings?.pronunciation ?? 'en-GB';
  const localVoices = speech.getLocalVoices(currentAccent);
  const accentLabel = currentAccent === 'en-GB' ? '英音' : '美音';

  return (
    <section className={styles.section} aria-label="发音设置">
      <h2 className={styles.sectionTitle}>发音</h2>
      <Card className={styles.cardBody}>
        {settingsError ? (
          <InlineMessage tone="error">无法读取发音设置，请稍后重试或重新打开页面。</InlineMessage>
        ) : !settings ? (
          <p className={styles.subtext}>正在读取发音设置…</p>
        ) : (
          <>
            <SegmentedControl
              aria-label="发音口音偏好"
              options={ACCENT_OPTIONS}
              value={currentAccent}
              disabled={saving}
              onChange={(value) => {
                speech.clearError();
                void onAccentChange(value);
              }}
            />

            <div className={styles.rowBetween}>
              <span className={styles.subtext}>
                {!speech.supported
                  ? '当前浏览器不支持语音朗读'
                  : localVoices.length > 0
                    ? `本机可用的本地${accentLabel}语音：${localVoices.length} 个`
                    : `未找到本地${accentLabel}语音，可在系统语音设置中安装后重试`}
              </span>
              <Button
                variant="secondary"
                compact
                disabled={!speech.supported}
                onClick={() => {
                  speech.speak('Hello, WordFlow', currentAccent);
                }}
              >
                {speech.speakingAccent ? '试听中…' : '试听'}
              </Button>
            </div>

            {speech.error && <InlineMessage tone="warning">{speech.error}</InlineMessage>}
          </>
        )}
      </Card>
    </section>
  );
}

export function SettingsPage() {
  const { settings, error: settingsError, update } = useSettings();
  const { progress, view, retry, ensureLocalEntryCount, retryLocalEntryCount } = useDictionaryStatus();
  const speech = useSpeech();
  const storagePersistence = useStoragePersistence();
  const { showToast } = useToast();
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const updates = useAppUpdates();
  const location = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const isWide = useMediaMatches(WIDE_QUERY);
  const systemDark = useMediaMatches(DARK_SCHEME_QUERY);

  const [editing, setEditing] = useState(false);
  const [editingDefaultPlan, setEditingDefaultPlan] = useState(false);
  const [planSummary, setPlanSummary] = useState('读取中…');
  const [planFailed, setPlanFailed] = useState(false);
  const revision = useRef(0);

  const [diagnosticsPreviewOpen, setDiagnosticsPreviewOpen] = useState(false);
  const [diagnosticsFallbackOpen, setDiagnosticsFallbackOpen] = useState(false);
  const diagnosticsTextRef = useRef<HTMLTextAreaElement>(null);
  const showDiagnosticsText = diagnosticsPreviewOpen || diagnosticsFallbackOpen;

  const refreshPlan = useCallback(() => {
    const id = ++revision.current;
    setPlanFailed(false);
    void Promise.all([getDailyRecallPlan(), getDailySpellingPlan()]).then(
      ([recall, spell]) => {
        if (id !== revision.current) return;
        if (recall.studyDate !== spell.studyDate) {
          setPlanSummary('学习日已切换，点击查看');
          return;
        }
        const spellText = spell.spellingTarget > 0 ? String(spell.spellingTarget) : '未设';
        setPlanSummary(
          `新词 ${recall.targets.newWordTarget} · 复习上限 ${recall.targets.reviewTarget} · 拼写 ${spellText}`,
        );
      },
      () => {
        if (id !== revision.current) return;
        setPlanFailed(true);
        setPlanSummary('读取失败，点击重试');
      },
    );
  }, []);

  useStudyRefresh(refreshPlan);

  useEffect(() => {
    if (view.localReady) {
      ensureLocalEntryCount();
    }
  }, [view.localReady, view.activeVersion, ensureLocalEntryCount]);

  const currentTheme = settings?.theme ?? 'system';
  const currentAccent: Accent = settings?.pronunciation ?? 'en-GB';
  const currentRetention = settings?.desiredRetention ?? 0.9;
  const currentBoundaryMinutes = settings?.dayBoundaryMinutes ?? 240;
  const currentReviewAcross = settings?.reviewAcrossWordbooks ?? false;

  const accentLabel = currentAccent === 'en-GB' ? '英音' : '美音';
  const localVoices = speech.getLocalVoices(currentAccent);

  const retentionValue = Number(currentRetention.toFixed(4));
  const retentionOptions = RETENTION_PERCENTS.map((pct) => {
    const val = Number((pct / 100).toFixed(2));
    return {
      value: val,
      label: pct === 90 ? '90%（默认）' : `${pct}%`,
    };
  });
  const hasExactRetention = retentionOptions.some(
    (opt) => Math.abs(opt.value - retentionValue) < 1e-6,
  );
  const effectiveRetentionOptions = hasExactRetention
    ? retentionOptions
    : [
        ...retentionOptions,
        {
          value: retentionValue,
          label: `${(retentionValue * 100).toFixed(1)}%`,
        },
      ].sort((a, b) => a.value - b.value);

  const hasExactBoundary = DAY_BOUNDARY_SLOTS.includes(currentBoundaryMinutes);
  const boundaryOptions = (
    hasExactBoundary
      ? DAY_BOUNDARY_SLOTS
      : [...DAY_BOUNDARY_SLOTS, currentBoundaryMinutes].sort((a, b) => a - b)
  ).map((mins) => ({
    value: mins,
    label: mins === 240 ? '04:00（默认 · 凌晨 4 点）' : formatBoundaryTime(mins),
  }));

  const handleThemeChange = async (theme: AppSettings['theme']) => {
    if (!settings || saving || savingRef.current || theme === settings.theme) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await update({ theme });
    } catch (err: unknown) {
      showToast(describeError(err));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleAccentChange = async (pronunciation: Accent) => {
    if (!settings || saving || savingRef.current || pronunciation === settings.pronunciation) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await update({ pronunciation });
    } catch (err: unknown) {
      showToast(describeError(err));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleRetentionChange = async (desiredRetention: number) => {
    if (!settings || saving || savingRef.current) return;
    if (!Number.isFinite(desiredRetention) || desiredRetention < 0.8 || desiredRetention > 0.95) {
      showToast('期望记忆保持率须在 80% 至 95% 之间');
      return;
    }
    if (Math.abs(desiredRetention - settings.desiredRetention) < 1e-9) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await update({ desiredRetention });
      showToast(`期望记忆保持率已设为 ${Math.round(desiredRetention * 100)}%`);
    } catch (err: unknown) {
      showToast(describeError(err));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleBoundaryChange = async (dayBoundaryMinutes: number) => {
    if (!settings || saving || savingRef.current) return;
    if (!Number.isSafeInteger(dayBoundaryMinutes) || dayBoundaryMinutes < 0 || dayBoundaryMinutes > 1439) {
      showToast('学习日切换时间须在 00:00 至 23:59 之间');
      return;
    }
    if (dayBoundaryMinutes === settings.dayBoundaryMinutes) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await update({ dayBoundaryMinutes });
      showToast(`学习日切换时间已设为 ${formatBoundaryTime(dayBoundaryMinutes)}`);
    } catch (err: unknown) {
      showToast(describeError(err));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleReviewAcrossToggle = async () => {
    if (!settings || saving || savingRef.current) return;
    const nextValue = !settings.reviewAcrossWordbooks;
    savingRef.current = true;
    setSaving(true);
    try {
      await update({ reviewAcrossWordbooks: nextValue });
      showToast(nextValue ? '已开启复习所有单词本的到期单词' : '已切换为仅复习当前单词本');
    } catch (err: unknown) {
      showToast(describeError(err));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const dictBaseUrl = `${import.meta.env.BASE_URL.replace(/\/$/, '')}/dict/`;

  let localStatusText = '本地不可用';
  if (view.checking) localStatusText = '正在检查…';
  else if (view.localReady) localStatusText = '本地可用';
  else if (view.storageUnknown) localStatusText = '暂时无法确认';

  let updateStatusText = '尚未检查更新';
  if (view.firstImport) {
    updateStatusText =
      progress.totalEntries > 0
        ? `正在导入：${formatCount(progress.completedEntries)} / ${formatCount(progress.totalEntries)} 词条（第 ${progress.completedShards}/${progress.totalShards} 片）`
        : '正在获取词典清单…';
  } else if (view.updatingNewVersion) {
    updateStatusText =
      progress.totalEntries > 0
        ? `正在后台更新：${formatCount(progress.completedEntries)} / ${formatCount(progress.totalEntries)} 词条`
        : '正在后台更新词典…';
  } else if (view.updating) {
    updateStatusText = '正在检查更新…';
  } else if (view.upToDate) {
    updateStatusText = '已是最新（当前版本已激活）';
  } else if (view.updateFailed) {
    updateStatusText = '更新检查失败（本地词典仍可正常使用）';
  } else if (view.firstImportFailed) {
    updateStatusText = '首次初始化失败';
  } else if (view.superseded) {
    updateStatusText = '其他页面已完成更新';
  }

  let dictSummaryText = '本地不可用';
  let dictSummaryTone: 'normal' | 'warning' | 'danger' = 'normal';
  if (view.checking) {
    dictSummaryText = '正在检查…';
  } else if (view.storageUnknown) {
    dictSummaryText = '暂时无法确认';
    dictSummaryTone = 'danger';
  } else if (view.firstImport) {
    dictSummaryText =
      progress.totalEntries > 0
        ? `导入中 ${Math.round((progress.completedEntries / progress.totalEntries) * 100)}%`
        : '正在导入…';
  } else if (view.firstImportFailed) {
    dictSummaryText = '首次初始化失败';
    dictSummaryTone = 'danger';
  } else if (view.localReady) {
    const countSuffix =
      view.knownTotalEntries !== null ? ` · ${formatCount(view.knownTotalEntries)} 词条` : '';
    if (view.updatingNewVersion) {
      dictSummaryText =
        view.knownTotalEntries !== null
          ? `本地可用（${formatCount(view.knownTotalEntries)} 词条）· 更新中`
          : '本地可用 · 更新中';
    } else if (view.updateFailed) {
      dictSummaryText = `本地可用${countSuffix} · 更新检查失败`;
      dictSummaryTone = 'warning';
    } else if (view.superseded) {
      dictSummaryText = `本地可用${countSuffix} · 他页已更新`;
    } else if (view.knownTotalEntries !== null) {
      dictSummaryText = `本地可用 · ${formatCount(view.knownTotalEntries)} 词条`;
    } else if (view.localEntryCountStatus === 'error') {
      dictSummaryText = '本地可用 · 词条数读取失败';
      dictSummaryTone = 'warning';
    } else {
      dictSummaryText = '本地可用';
    }
  } else {
    dictSummaryTone = 'warning';
  }

  let backupSummaryText = '读取中…';
  let backupSummaryTone: 'normal' | 'warning' | 'danger' = 'normal';
  if (settingsError) {
    backupSummaryText = '读取失败';
    backupSummaryTone = 'danger';
  } else if (settings) {
    if (settings.lastBackupAt === null) {
      backupSummaryText = '尚未确认备份';
      backupSummaryTone = 'warning';
    } else if (isBackupReminderDue(settings)) {
      backupSummaryText = `需备份 · 上次 ${formatShortDate(settings.lastBackupAt)}`;
      backupSummaryTone = 'warning';
    } else {
      backupSummaryText = `已确认 · ${formatShortDate(settings.lastBackupAt)}`;
    }
  }

  const rulesSummaryText = settingsError
    ? '读取失败'
    : !settings
      ? '读取中…'
      : `保持率 ${Math.round(settings.desiredRetention * 100)}% · ${formatBoundaryTime(settings.dayBoundaryMinutes)}${settings.reviewAcrossWordbooks ? ' · 跨词本' : ''}`;

  const defaultPlanSummaryText = settingsError
    ? '读取失败'
    : !settings
      ? '读取中…'
      : settings.defaultDailyTargets === null
        ? '系统默认（20 / 100 / 0）'
        : `新词 ${settings.defaultDailyTargets.newWordTarget} · 复习上限 ${settings.defaultDailyTargets.reviewTarget} · 拼写 ${settings.defaultDailyTargets.spellingTarget}`;

  const soundSummaryText = settingsError
    ? '读取失败'
    : !settings
      ? '读取中…'
      : !speech.supported
        ? `${accentLabel} · 不可用`
        : localVoices.length === 0
          ? `${accentLabel} · 无本地语音`
          : accentLabel;

  const appearanceSummaryText = settingsError
    ? '读取失败'
    : !settings
      ? '读取中…'
      : THEME_OPTIONS.find((item) => item.value === settings.theme)?.label ?? '跟随系统';

  const aboutSummaryText = updates.pending
    ? '有新版本'
    : updates.checking === 'failed'
      ? `${appRelease.version} · 检查失败`
      : appRelease.version;
  const aboutSummaryTone: 'normal' | 'warning' | 'danger' = updates.pending
    ? 'warning'
    : updates.checking === 'failed'
      ? 'warning'
      : 'normal';

  type GroupItem = {
    id: 'plan' | 'defaultPlan' | Exclude<PanelId, 'all'>;
    label: string;
    value: string;
    tone?: 'normal' | 'warning' | 'danger';
  };

  const groups: ReadonlyArray<{ name: string; items: readonly GroupItem[] }> = [
    {
      name: '学习',
      items: [
        { id: 'plan', label: '每日计划（仅今天）', value: planSummary, tone: planFailed ? 'danger' : 'normal' },
        { id: 'defaultPlan', label: '每日默认计划', value: defaultPlanSummaryText, tone: settingsError ? 'danger' : 'normal' },
        { id: 'rules', label: '学习规则', value: rulesSummaryText, tone: settingsError ? 'danger' : 'normal' },
        { id: 'sound', label: '发音', value: soundSummaryText, tone: settingsError ? 'danger' : 'normal' },
        { id: 'appearance', label: '外观', value: appearanceSummaryText, tone: settingsError ? 'danger' : 'normal' },
      ],
    },
    {
      name: '数据',
      items: [
        { id: 'backup', label: '备份与恢复', value: backupSummaryText, tone: backupSummaryTone },
        { id: 'export', label: '导出学习记录', value: 'CSV / JSON' },
        { id: 'dictionary', label: '离线词典', value: dictSummaryText, tone: dictSummaryTone },
      ],
    },
    {
      name: '软件',
      items: [{ id: 'about', label: '关于 WordFlow', value: aboutSummaryText, tone: aboutSummaryTone }],
    },
  ];

  const requested = params.get('panel');
  const panel: PanelId | null =
    requested && VALID_PANELS.has(requested as PanelId) ? (requested as PanelId) : null;
  const effectivePanel: PanelId | null = panel ?? (isWide ? DEFAULT_WIDE_PANEL : null);
  const show = (id: Exclude<PanelId, 'all'>) => effectivePanel === id || effectivePanel === 'all';
  const navState = (location.state as SettingsNavState | null) ?? null;

  const select = (id: 'plan' | 'defaultPlan' | PanelId) => {
    if (id === 'plan') {
      setEditing(true);
      if (planFailed) refreshPlan();
      return;
    }
    if (id === 'defaultPlan') {
      setEditingDefaultPlan(true);
      return;
    }
    if (isWide && panel === null && id === DEFAULT_WIDE_PANEL) {
      window.scrollTo(0, 0);
      return;
    }
    if (panel === id) {
      window.scrollTo(0, 0);
      return;
    }
    const isDirectDeepLink =
      navState?.directDeepLink === true || (Boolean(panel) && location.key === 'default');
    const nextState: SettingsNavState = {
      fromSettingsIndex: navState?.fromSettingsIndex === true || (!isWide && !panel),
      fromAppBeforeSettings:
        navState?.fromAppBeforeSettings === true ||
        (isWide && !panel && location.key !== 'default' && navState?.fallbackToHome !== true),
      directDeepLink: isDirectDeepLink,
      fallbackToHome: navState?.fallbackToHome === true && !panel ? true : undefined,
    };
    setParams(
      { panel: id },
      {
        replace: isWide || Boolean(panel),
        state: nextState,
      },
    );
    window.scrollTo(0, 0);
  };

  const handleBack = panel
    ? () => {
        const shouldFallbackHome =
          navState?.directDeepLink === true ||
          navState?.fallbackToHome === true ||
          location.key === 'default';
        if (!isWide) {
          if (navState?.fromSettingsIndex === true) {
            void navigate(-1);
          } else {
            setParams(
              {},
              {
                replace: true,
                state: shouldFallbackHome ? { fallbackToHome: true } : undefined,
              },
            );
          }
          return;
        }
        if (navState?.fromAppBeforeSettings === true || navState?.fromSettingsIndex === true) {
          void navigate(-1);
        } else {
          setParams(
            {},
            {
              replace: true,
              state: shouldFallbackHome ? { fallbackToHome: true } : undefined,
            },
          );
        }
      }
    : navState?.fallbackToHome === true
      ? () => {
          void navigate('/', { replace: true });
        }
      : undefined;

  const diagnosticsText = useMemo(
    () =>
      buildDiagnosticsText({
        appVersion: appRelease.version,
        buildSha: appRelease.build,
        updates,
        dictionary: { view, progress },
        storagePersistence: storagePersistence.status,
        environment: readSafeEnvironmentInfo(),
      }),
    [updates, view, progress, storagePersistence.status],
  );

  async function copyDiagnostics() {
    setDiagnosticsFallbackOpen(false);
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error('clipboard-unavailable');
      }
      await navigator.clipboard.writeText(diagnosticsText);
      showToast('已复制结构化诊断信息');
    } catch {
      setDiagnosticsFallbackOpen(true);
      showToast('无法自动复制，请手动选择下方诊断文本复制。');
    }
  }

  const resolvedThemeLabel =
    currentTheme === 'system'
      ? `跟随系统（当前生效：${systemDark ? '深色' : '浅色'}）`
      : currentTheme === 'dark'
        ? '深色（不随系统切换）'
        : '浅色（不随系统切换）';

  return (
    <>
      <NavBar title="设置" onBack={handleBack} />
      <div className={styles.page}>
        <nav
          aria-label="设置分类"
          className={[styles.categories, panel && !isWide ? styles.categoriesHiddenMobile : '']
            .filter(Boolean)
            .join(' ')}
        >
          {groups.map((group) => (
            <section key={group.name} className={styles.group}>
              <h2>{group.name}</h2>
              {group.items.map((item) => {
                const isActive = item.id !== 'plan' && item.id !== 'defaultPlan' && effectivePanel === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={[styles.categoryRow, isActive ? styles.categoryRowActive : '']
                      .filter(Boolean)
                      .join(' ')}
                    onClick={() => select(item.id)}
                    aria-current={isActive ? 'page' : undefined}
                  >
                    <strong>{item.label}</strong>
                    <span
                      className={[
                        styles.rowValue,
                        item.tone === 'warning'
                          ? styles.valueWarning
                          : item.tone === 'danger'
                            ? styles.valueDanger
                            : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    >
                      {item.value}
                    </span>
                    <span className={styles.chevron} aria-hidden="true">
                      〉
                    </span>
                  </button>
                );
              })}
            </section>
          ))}
          <div className={styles.expandAllRow}>
            <Button
              variant="plain"
              aria-current={effectivePanel === 'all' ? 'page' : undefined}
              onClick={() => select('all')}
            >
              展开全部设置
            </Button>
          </div>
        </nav>

        {editing && (
          <DailyPlanEditor
            initial="newWordTarget"
            onClose={() => setEditing(false)}
            onPartialSaved={() => {
              refreshPlan();
            }}
            onSaved={() => {
              setEditing(false);
              refreshPlan();
            }}
          />
        )}

        {editingDefaultPlan && (
          <DefaultDailyPlanEditor
            onClose={() => setEditingDefaultPlan(false)}
            onSaved={() => {
              refreshPlan();
            }}
          />
        )}

        {effectivePanel && (
          <div className={styles.details}>
            {Boolean(settingsError) && effectivePanel === 'all' && (
              <InlineMessage tone="error">{describeError(settingsError)}</InlineMessage>
            )}

            {show('rules') && (
              <section className={styles.section} aria-label="学习规则">
                <h2 className={styles.sectionTitle}>学习规则</h2>
                <Card className={styles.cardBody}>
                  {settingsError ? (
                    <InlineMessage tone="error">无法读取学习规则，请稍后重试或重新打开页面。</InlineMessage>
                  ) : !settings ? (
                    <p className={styles.subtext}>正在读取学习规则…</p>
                  ) : (
                    <>
                      <div className={styles.settingBlock}>
                        <div className={styles.settingRow}>
                          <label htmlFor="settings-retention" className={styles.settingLabel}>
                            FSRS 期望记忆保持率
                          </label>
                          <select
                            id="settings-retention"
                            aria-label="FSRS 期望记忆保持率"
                            className={styles.settingSelect}
                            value={String(retentionValue)}
                            disabled={saving}
                            onChange={(event) => void handleRetentionChange(Number(event.target.value))}
                          >
                            {effectiveRetentionOptions.map((opt) => (
                              <option key={opt.value} value={String(opt.value)}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <p className={styles.subtext}>
                          可选 80% 至 95%（默认 90%）。保持率越高，复习间隔越短。调整后对后续评分生效，不会立即重排已有卡片的到期时间。
                        </p>
                      </div>

                      <div className={styles.divider} />

                      <div className={styles.settingBlock}>
                        <div className={styles.settingRow}>
                          <label htmlFor="settings-day-boundary" className={styles.settingLabel}>
                            学习日切换时间
                          </label>
                          <select
                            id="settings-day-boundary"
                            aria-label="学习日切换时间"
                            className={styles.settingSelect}
                            value={String(currentBoundaryMinutes)}
                            disabled={saving}
                            onChange={(event) => void handleBoundaryChange(Number(event.target.value))}
                          >
                            {boundaryOptions.map((opt) => (
                              <option key={opt.value} value={String(opt.value)}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <p className={styles.subtext}>
                          默认凌晨 04:00。「今天」、到期判断与每日计划均按此设备本地时间切换；已保存的历史记录保留原学习日。
                        </p>
                      </div>

                      <div className={styles.divider} />

                      <div className={styles.settingBlock}>
                        <div className={styles.settingRow}>
                          <span className={styles.settingLabel}>复习所有单词本的到期单词</span>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={currentReviewAcross}
                            aria-label="复习所有单词本的到期单词"
                            disabled={saving}
                            className={[
                              styles.switchTrack,
                              currentReviewAcross ? styles.switchTrackOn : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                            onClick={() => void handleReviewAcrossToggle()}
                          >
                            <span className={styles.switchThumb} aria-hidden="true" />
                          </button>
                        </div>
                        <p className={styles.subtext}>
                          开启后，日常背诵会纳入所有现存单词本中已到期的复习词（新词仍仅从当前单词本选取）。切换范围会保留原范围未完成会话的断点。
                        </p>
                      </div>
                    </>
                  )}
                </Card>
              </section>
            )}

            {show('sound') && (
              <SoundSettingsPanel
                settings={settings}
                settingsError={settingsError}
                saving={saving}
                onAccentChange={handleAccentChange}
              />
            )}

            {show('appearance') && (
              <section className={styles.section} aria-label="外观设置">
                <h2 className={styles.sectionTitle}>外观</h2>
                <Card className={styles.cardBody}>
                  {settingsError ? (
                    <InlineMessage tone="error">无法读取外观设置，请稍后重试或重新打开页面。</InlineMessage>
                  ) : !settings ? (
                    <p className={styles.subtext}>正在读取外观设置…</p>
                  ) : (
                    <>
                      <SegmentedControl
                        aria-label="主题模式"
                        options={THEME_OPTIONS}
                        value={currentTheme}
                        disabled={saving}
                        onChange={(value) => void handleThemeChange(value)}
                      />
                      <p className={styles.subtext}>当前设置：{resolvedThemeLabel}</p>
                    </>
                  )}
                </Card>
              </section>
            )}

            {show('backup') && <DataBackupSettings />}

            {show('export') && (
              <section className={styles.section} aria-label="导出学习记录">
                <h2 className={styles.sectionTitle}>导出学习记录</h2>
                <LearningRecordsExportPanel />
              </section>
            )}

            {show('dictionary') && (
              <section className={styles.section} aria-label="离线词典">
                <h2 className={styles.sectionTitle}>离线词典</h2>
                {view.localReady && <DictionaryStatusCard />}
                <Card className={styles.cardBody}>
                  <div className={styles.infoList}>
                    <div className={styles.infoItem}>
                      <span className={styles.infoLabel}>本地状态</span>
                      <span className={styles.infoValue}>{localStatusText}</span>
                    </div>

                    {view.activeVersion && (
                      <div className={styles.infoItem}>
                        <span className={styles.infoLabel}>当前版本</span>
                        <span className={styles.infoValue}>{view.activeVersion}</span>
                      </div>
                    )}

                    {view.localReady && (
                      <div className={styles.infoItem}>
                        <span className={styles.infoLabel}>词条数量</span>
                        <span className={styles.infoValue}>
                          {view.knownTotalEntries !== null
                            ? `${formatCount(view.knownTotalEntries)} 条`
                            : view.localEntryCountStatus === 'loading'
                              ? '正在统计…'
                              : view.localEntryCountStatus === 'error'
                                ? '数量读取失败'
                                : '数量未知'}
                        </span>
                      </div>
                    )}

                    <div className={styles.infoItem}>
                      <span className={styles.infoLabel}>更新状态</span>
                      <span className={styles.infoValue}>{updateStatusText}</span>
                    </div>
                  </div>

                  {(view.firstImport || view.updatingNewVersion) && (
                    <ProgressBar
                      value={progress.completedEntries}
                      max={progress.totalEntries}
                      label="词典导入进度"
                    />
                  )}

                  {view.updateFailed && view.updateError && (
                    <InlineMessage tone="warning">
                      <span>{describeImportError(view.updateError.code)}（本地词典仍可正常使用）</span>
                      <span className={styles.rawDetail}>{view.updateError.message}</span>
                    </InlineMessage>
                  )}

                  {view.firstImportFailed && view.firstImportError && (
                    <InlineMessage tone="error">
                      <span>{describeImportError(view.firstImportError.code)}</span>
                      <span className={styles.rawDetail}>{view.firstImportError.message}</span>
                    </InlineMessage>
                  )}

                  {view.storageUnknown && view.storageError && (
                    <InlineMessage tone="error">
                      <span>{describeImportError(view.storageError.code)}</span>
                      <span className={styles.rawDetail}>{view.storageError.message}</span>
                    </InlineMessage>
                  )}

                  {view.localReady && view.localEntryCountStatus === 'error' && (
                    <InlineMessage tone="warning">
                      <span>
                        无法读取当前本地词典词条数量
                        {view.localEntryCountError ? `（${view.localEntryCountError.message}）` : ''}
                        ，不影响正常查词。
                      </span>
                    </InlineMessage>
                  )}

                  {view.cleanupError && (
                    <InlineMessage tone="info">
                      旧版词典清理未完成，不影响正常查词，下次更新时会自动重试。
                    </InlineMessage>
                  )}

                  <div className={styles.linkList}>
                    <Button
                      variant="secondary"
                      busy={view.running}
                      onClick={() => void retry()}
                    >
                      {view.localReady ? '检查更新' : '重试导入'}
                    </Button>
                    {view.localReady && view.localEntryCountStatus === 'error' && (
                      <Button
                        variant="plain"
                        onClick={() => retryLocalEntryCount()}
                      >
                        重新读取数量
                      </Button>
                    )}
                  </div>
                </Card>
              </section>
            )}

            {show('dictionary') && (
              <section className={styles.section} aria-label="关于词典">
                <h2 className={styles.sectionTitle}>词典来源与许可</h2>
                <Card className={styles.cardBody}>
                  <p className={styles.subtext}>
                    词典数据来自 ECDICT（skywind3000/ECDICT）基础版，修订 bc015ed，采用 MIT 许可证，
                    Copyright (c) 2025 Linwei。
                  </p>
                  <p className={styles.subtext}>
                    ECDICT 只有一个音标字段，界面不区分英美音标；不提供例句和短语，可在「我的笔记」中自行添加。
                  </p>
                  <div className={styles.linkList}>
                    <a
                      href={`${dictBaseUrl}SOURCE.md`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={styles.docLink}
                    >
                      来源说明
                    </a>
                    <a
                      href={`${dictBaseUrl}ECDICT-LICENSE.txt`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={styles.docLink}
                    >
                      MIT 许可证
                    </a>
                    <a
                      href={`${dictBaseUrl}processing-report.json`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={styles.docLink}
                    >
                      处理报告
                    </a>
                  </div>
                </Card>
              </section>
            )}

            {show('about') && (
              <section className={styles.section} aria-label="关于 WordFlow">
                <h2 className={styles.sectionTitle}>关于 WordFlow</h2>
                <AppUpdateCard />

                <Card className={styles.cardBody}>
                  <div className={styles.infoList}>
                    <div className={styles.infoItem}>
                      <span className={styles.infoLabel}>应用名称</span>
                      <span className={styles.infoValue}>WordFlow</span>
                    </div>
                    <div className={styles.infoItem}>
                      <span className={styles.infoLabel}>应用版本</span>
                      <span className={styles.infoValue}>{appRelease.version}</span>
                    </div>
                    <div className={styles.infoItem}>
                      <span className={styles.infoLabel}>WordFlow 应用许可证</span>
                      <span className={styles.infoValue}>MIT 许可证 · Copyright (c) 2026 qingse138</span>
                    </div>
                    <div className={styles.infoItem}>
                      <span className={styles.infoLabel}>内置词典数据许可证</span>
                      <span className={styles.infoValue}>
                        ECDICT 基础版（修订 bc015ed）· MIT 许可证 · Copyright (c) 2025 Linwei
                      </span>
                    </div>
                  </div>
                  <p className={styles.subtext}>
                    学习数据（词本、背诵、拼写、巩固、笔记与设置）仅保存在当前设备的本地浏览器（IndexedDB）中，不包含云端同步或账号体系。更换设备前请先在「备份与恢复」中保存完整备份。
                  </p>
                </Card>

                <Card className={styles.cardBody}>
                  <div className={styles.settingBlock}>
                    <span className={styles.settingLabel}>结构化诊断信息</span>
                    <p className={styles.subtext}>
                      仅包含版本、构建标识、离线资源、词典版本与存储状态等运行信息，不包含个人笔记、词本、学习记录或备份内容，不会自动上传。
                    </p>
                  </div>
                  <div className={styles.linkList}>
                    <Button variant="secondary" compact onClick={() => void copyDiagnostics()}>
                      复制诊断信息
                    </Button>
                    <Button
                      variant="plain"
                      compact
                      aria-expanded={showDiagnosticsText}
                      onClick={() => {
                        setDiagnosticsPreviewOpen((open) => !open);
                        if (showDiagnosticsText) setDiagnosticsFallbackOpen(false);
                      }}
                    >
                      {showDiagnosticsText ? '收起诊断内容' : '查看纯文本诊断内容'}
                    </Button>
                    {showDiagnosticsText && (
                      <Button
                        variant="plain"
                        compact
                        onClick={() => {
                          diagnosticsTextRef.current?.focus();
                          diagnosticsTextRef.current?.select();
                        }}
                      >
                        全选诊断文本
                      </Button>
                    )}
                  </div>
                  {diagnosticsFallbackOpen && (
                    <InlineMessage tone="warning">
                      无法自动写入剪贴板，请手动选择下方纯文本并复制。
                    </InlineMessage>
                  )}
                  {showDiagnosticsText && (
                    <textarea
                      ref={diagnosticsTextRef}
                      readOnly
                      aria-label="结构化纯文本诊断信息"
                      className={styles.diagnosticsTextarea}
                      value={diagnosticsText}
                      rows={12}
                    />
                  )}
                </Card>
              </section>
            )}
          </div>
        )}
      </div>
    </>
  );
}

import { DictionaryStatusCard } from '../components/DictionaryStatusCard';
import { useRef, useState, useCallback } from 'react';
import { AppUpdateCard } from '../components/AppUpdateCard';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import {
  describeError,
  describeImportError,
  formatCount,
} from '../components/format';
import { InlineMessage } from '../components/InlineMessage';
import { useSearchParams, useLocation, useNavigate } from 'react-router';
import { NavBar } from '../components/NavBar';
import { DailyPlanEditor } from '../components/DailyPlanEditor';
import { useStudyRefresh } from '../hooks/useStudyRefresh';
import { useAppUpdates } from '../hooks/useAppUpdates';
import { appRelease } from '../pwa/release';
import { getDailyRecallPlan } from '../services/daily-recall-plan';
import { getDailySpellingPlan } from '../services/spelling-sessions';
import { ProgressBar } from '../components/ProgressBar';
import { SegmentedControl } from '../components/SegmentedControl';
import { useToast } from '../components/Toast';
import { useSpeech, type Accent } from '../hooks/speech';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { useSettings } from '../hooks/useSettings';
import type { AppSettings } from '../types';
import { DataBackupSettings } from './DataBackupSettings';
import styles from './SettingsPage.module.css';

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

export function SettingsPage() {
  const { settings, error: settingsError, update } = useSettings();
  const { progress, view, retry } = useDictionaryStatus();
  const speech = useSpeech();
  const { showToast } = useToast();
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const updates = useAppUpdates();
  const location = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState(false);
  const [summary, setSummary] = useState('读取中…');
  const revision = useRef(0);
  const refreshPlan = useCallback(() => {
    const id = ++revision.current;
    void Promise.all([getDailyRecallPlan(), getDailySpellingPlan()]).then(([recall, spell]) => {
      if (id !== revision.current) return;
      setSummary(recall.studyDate === spell.studyDate
        ? `新词 ${recall.targets.newWordTarget} · 复习上限 ${recall.targets.reviewTarget} · 拼写 ${spell.spellingTarget}`
        : '重新查看今日计划');
    }, () => { if (id === revision.current) setSummary('读取失败，点击重试'); });
  }, []);
  useStudyRefresh(refreshPlan);
  const currentTheme = settings?.theme ?? 'system';
  const currentAccent: Accent = settings?.pronunciation ?? 'en-GB';
  const currentRetention = settings?.desiredRetention ?? 0.9;
  const currentBoundaryMinutes = settings?.dayBoundaryMinutes ?? 240;
  const currentReviewAcross = settings?.reviewAcrossWordbooks ?? false;
  const localVoices = speech.getLocalVoices(currentAccent);
  const accentLabel = currentAccent === 'en-GB' ? '英音' : '美音';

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
    label:
      mins === 240
        ? '04:00（默认 · 凌晨 4 点）'
        : formatBoundaryTime(mins),
  }));

  const handleThemeChange = async (theme: AppSettings['theme']) => {
    if (saving || savingRef.current || theme === settings?.theme) return;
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
    if (saving || savingRef.current || pronunciation === settings?.pronunciation) return;
    savingRef.current = true;
    setSaving(true);
    speech.clearError();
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
    if (saving || savingRef.current || desiredRetention === settings?.desiredRetention) return;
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
    if (saving || savingRef.current || dayBoundaryMinutes === settings?.dayBoundaryMinutes) return;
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

  let localStatusText = '未就绪';
  if (view.checking) localStatusText = '正在检查…';
  else if (view.localReady) localStatusText = '可用';
  else if (view.storageUnknown) localStatusText = '读取失败';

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
    updateStatusText = '已是最新';
  } else if (view.updateFailed) {
    updateStatusText = '更新检查失败（本地词典仍可正常使用）';
  } else if (view.firstImportFailed) {
    updateStatusText = '首次导入失败';
  } else if (view.superseded) {
    updateStatusText = '另一标签页已更新词典';
  }

  const groups = [
    { name: '学习', items: [
      ['plan', '每日计划', summary],
      ['rules', '学习规则', `保持率 ${Math.round(currentRetention * 100)}% · ${formatBoundaryTime(currentBoundaryMinutes)}`],
      ['sound', '发音', accentLabel],
      ['appearance', '外观', THEME_OPTIONS.find(item => item.value === currentTheme)?.label],
    ] },
    { name: '数据', items: [
      ['backup', '备份与恢复', settingsError ? '读取失败' : !settings ? '读取中…' : settings.lastBackupAt ? '已确认备份' : '尚未确认备份'],
      ['dictionary', '离线词典', localStatusText],
    ] },
    { name: '软件', items: [['about', '关于 WordFlow', updates.pending ? '有新版本' : appRelease.version]] },
  ] as const;
  const requested = params.get('panel');
  const panel = requested === 'all' || groups.some(group => group.items.some(([id]) => id !== 'plan' && id === requested))
    ? requested : null;
  const show = (id: string) => panel === id || panel === 'all';
  const select = (id: string) => {
    if (id === 'plan') { setEditing(true); return; }
    setParams({ panel: id }, {
      replace: !!panel,
      state: { fromSettingsIndex: !panel || location.state?.fromSettingsIndex === true },
    });
    window.scrollTo(0, 0);
  };
  const diagnostics = useRef<HTMLDivElement>(null);
  async function copyInfo() {
    try {
      await navigator.clipboard.writeText(diagnostics.current?.innerText ?? '');
      showToast('已复制页面信息');
    } catch { showToast('无法自动复制，请长按文字手动复制。'); }
  }
  return <>
    <NavBar title="设置" onBack={panel ? () => {
      if (location.state?.fromSettingsIndex === true) void navigate(-1);
      else setParams({}, { replace: true });
    } : undefined} />
    <div className={styles.page}>
      <div className={panel ? styles.categories : styles.index}>
        {groups.map(group => <section key={group.name} className={styles.group}>
          <h2>{group.name}</h2>
          {group.items.map(([id, label, value]) => <button key={id} onClick={() => select(id)}
            aria-current={panel === id ? 'page' : undefined}>
            <strong>{label}</strong><span>{value}</span> 〉
          </button>)}
        </section>)}
        <Button variant="plain" onClick={() => select('all')}>展开全部设置</Button>
      </div>
      {editing && <DailyPlanEditor initial="newWordTarget" onClose={() => setEditing(false)}
        onPartialSaved={() => { refreshPlan(); }}
        onSaved={() => { setEditing(false); refreshPlan(); }} />}
      <div className={styles.details} ref={diagnostics}>
      {show('about') && <AppUpdateCard />}
      {show('backup') && <DataBackupSettings />}

      {Boolean(settingsError) && (
        <InlineMessage tone="error">{describeError(settingsError)}</InlineMessage>
      )}

      {show('appearance') && <section className={styles.section} aria-label="外观设置">
        <h2 className={styles.sectionTitle}>外观</h2>
        <Card className={styles.cardBody}>
          <SegmentedControl
            aria-label="主题模式"
            options={THEME_OPTIONS}
            value={currentTheme}
            disabled={!settings || saving}
            onChange={(value) => void handleThemeChange(value)}
          />
        </Card>
      </section>}

      {show('sound') && <section className={styles.section} aria-label="发音设置">
        <h2 className={styles.sectionTitle}>发音</h2>
        <Card className={styles.cardBody}>
          <SegmentedControl
            aria-label="发音口音偏好"
            options={ACCENT_OPTIONS}
            value={currentAccent}
            disabled={!settings || saving}
            onChange={(value) => void handleAccentChange(value)}
          />

          <div className={styles.rowBetween}>
            <span className={styles.subtext}>
              {!speech.supported
                ? '当前浏览器不支持语音朗读'
                : localVoices.length > 0
                  ? `本机可用的本地${accentLabel}语音：${localVoices.length} 个`
                  : `未找到本地${accentLabel}语音`}
            </span>
            <Button
              variant="secondary"
              compact
              disabled={!speech.supported}
              onClick={() => {
                speech.speak('Hello, WordFlow', currentAccent);
              }}
            >
              试听
            </Button>
          </div>

          {speech.error && <InlineMessage tone="warning">{speech.error}</InlineMessage>}
        </Card>
      </section>}

      {show('rules') && <section className={styles.section} aria-label="学习设置">
        <h2 className={styles.sectionTitle}>学习</h2>
        <Card className={styles.cardBody}>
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
                disabled={!settings || saving}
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
                disabled={!settings || saving}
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
                disabled={!settings || saving}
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
        </Card>
      </section>}

      {show('dictionary') && <section className={styles.section} aria-label="离线词典">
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

            {view.knownTotalEntries !== null && (
              <div className={styles.infoItem}>
                <span className={styles.infoLabel}>词条数量</span>
                <span className={styles.infoValue}>
                  {formatCount(view.knownTotalEntries)} 条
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

          {view.cleanupError && (
            <InlineMessage tone="info">
              旧版词典清理未完成，不影响正常查词，下次更新时会自动重试。
            </InlineMessage>
          )}

          <div>
            <Button
              variant="secondary"
              busy={view.running}
              onClick={() => void retry()}
            >
              {view.localReady ? '检查更新' : '重试导入'}
            </Button>
          </div>
        </Card>
      </section>}

      {show('dictionary') && <section className={styles.section} aria-label="关于词典">
        <h2 className={styles.sectionTitle}>关于词典</h2>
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
      </section>}
      {(panel === 'about' || panel === 'dictionary' || panel === 'backup') &&
        <Button variant="plain" onClick={() => void copyInfo()}>复制页面信息</Button>}
      </div>
    </div>
  </>;
}

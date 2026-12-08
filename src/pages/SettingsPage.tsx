import { useRef, useState } from 'react';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import {
  describeError,
  describeImportError,
  formatCount,
} from '../components/format';
import { InlineMessage } from '../components/InlineMessage';
import { LargeTitle } from '../components/LargeTitle';
import { ProgressBar } from '../components/ProgressBar';
import { SegmentedControl } from '../components/SegmentedControl';
import { useToast } from '../components/Toast';
import { useSpeech, type Accent } from '../hooks/speech';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { useSettings } from '../hooks/useSettings';
import type { AppSettings } from '../types';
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

export function SettingsPage() {
  const { settings, error: settingsError, update } = useSettings();
  const { progress, view, retry } = useDictionaryStatus();
  const speech = useSpeech();
  const { showToast } = useToast();
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const currentTheme = settings?.theme ?? 'system';
  const currentAccent: Accent = settings?.pronunciation ?? 'en-GB';
  const localVoices = speech.getLocalVoices(currentAccent);
  const accentLabel = currentAccent === 'en-GB' ? '英音' : '美音';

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

  return (
    <div className={styles.page}>
      <LargeTitle title="设置" />

      {Boolean(settingsError) && (
        <InlineMessage tone="error">{describeError(settingsError)}</InlineMessage>
      )}

      <section className={styles.section} aria-label="外观设置">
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
      </section>

      <section className={styles.section} aria-label="发音设置">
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
      </section>

      <section className={styles.section} aria-label="离线词典">
        <h2 className={styles.sectionTitle}>离线词典</h2>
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
      </section>

      <section className={styles.section} aria-label="关于词典">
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
      </section>
    </div>
  );
}

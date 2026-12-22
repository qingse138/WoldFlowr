import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { BackupFileActions } from '../components/BackupFileActions';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { formatCount, formatDateTime } from '../components/format';
import { InlineMessage } from '../components/InlineMessage';
import { StoragePersistence } from '../components/StoragePersistence';
import { useToast } from '../components/Toast';
import { useAppUpdates } from '../hooks/useAppUpdates';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { useSettings } from '../hooks/useSettings';
import {
  BackupError,
  confirmBackupSaved,
  exportBackup,
  isBackupReminderDue,
  prepareRestore,
  restoreBackup,
  validateBackup,
} from '../services/backup';
import { DataGenerationError } from '../services/data-generation';
import type { BackupFile, BackupTables, RestorePreparation, ValidatedBackup } from '../types/backup';
import styles from './DataBackupSettings.module.css';

const TABLE_LABELS: ReadonlyArray<readonly [keyof BackupTables, string]> = [
  ['wordbooks', '单词本'],
  ['wordbookMembers', '词本成员'],
  ['customWords', '自定义词条'],
  ['wordNotes', '个人笔记'],
  ['recallCards', '背诵卡片'],
  ['recallReviews', '背诵评分'],
  ['spellingCards', '拼写卡片'],
  ['spellingReviews', '拼写评分'],
  ['dailyPlans', '每日计划'],
  ['learningSessions', '学习会话'],
  ['consolidationSessions', '巩固轮次'],
  ['consolidationRatings', '巩固评分'],
  ['settings', '应用设置'],
];

const RESTORE_STEPS = [
  '选择文件',
  '校验预览',
  '保存保护备份',
  '确认替换',
  '恢复结果',
] as const;

type Draft =
  | { kind: 'backup'; attemptId: number; file: BackupFile }
  | {
      kind: 'restore';
      fileName: string;
      backup: ValidatedBackup;
      preparation?: RestorePreparation;
      protectionAttemptId?: number;
    };

type RestoreOutcome = {
  syncWarning: boolean;
};

type GenerationLockState = null | 'generation-changed' | 'generation-unavailable';

function parsePositiveReminderDays(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const days = Number(trimmed);
  return Number.isSafeInteger(days) && days >= 1 ? days : null;
}

export function DataBackupSettings() {
  const { settings, error: settingsError, update } = useSettings();
  const generation = useDataGeneration();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const updates = useAppUpdates();
  const fileInput = useRef<HTMLInputElement>(null);
  const running = useRef(false);
  const aliveRef = useRef(true);
  const backupAttemptSeqRef = useRef(0);
  const protectionAttemptSeqRef = useRef(0);
  const generationLockRef = useRef<GenerationLockState>(null);

  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [message, setMessage] = useState<{ tone: 'error' | 'info' | 'warning'; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [generationLock, setGenerationLock] = useState<GenerationLockState>(null);
  const [restoreOutcome, setRestoreOutcome] = useState<RestoreOutcome | null>(null);
  const [reminderInput, setReminderInput] = useState<string | null>(null);
  const [reminderBaseDays, setReminderBaseDays] = useState<number | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const protection = draft?.kind === 'restore' ? draft.preparation : undefined;
  const preview = draft?.kind === 'restore' ? draft.backup.preview : null;
  const disabled = busy || updates.applying || generationLock !== null;

  let backupTime = '正在读取上次备份时间…';
  if (settingsError) backupTime = '无法读取上次备份时间。';
  else if (settings) {
    backupTime = settings.lastBackupAt === null
      ? '尚无已确认保存的备份。'
      : `上次备份：${formatDateTime(settings.lastBackupAt)}（已确认保存）`;
  }

  const reminderDue = settings ? isBackupReminderDue(settings) : null;
  let reminderStatusText = '正在读取提醒状态…';
  let reminderStatusTone: 'neutral' | 'warning' | 'ok' = 'neutral';
  if (settingsError) {
    reminderStatusText = '暂时无法确认备份提醒状态';
  } else if (settings) {
    if (reminderDue) {
      reminderStatusText = settings.lastBackupAt === null
        ? `尚未备份 · 提醒间隔每 ${settings.backupReminderDays} 天`
        : `已到备份提醒 · 每 ${settings.backupReminderDays} 天提醒`;
      reminderStatusTone = 'warning';
    } else {
      reminderStatusText = `提醒正常 · 每 ${settings.backupReminderDays} 天提醒`;
      reminderStatusTone = 'ok';
    }
  }

  let activeRestoreStep = 0;
  if (restoreOutcome) activeRestoreStep = 4;
  else if (confirming) activeRestoreStep = 3;
  else if (protection) activeRestoreStep = 2;
  else if (draft?.kind === 'restore') activeRestoreStep = 1;

  async function run(action: () => Promise<void>, failure: string) {
    if (disabled || running.current || generationLockRef.current !== null) return;
    running.current = true;
    setBusy(true);
    setMessage(null);
    try {
      await action();
    } catch (error) {
      if (!aliveRef.current) return;
      if (error instanceof DataGenerationError) {
        const nextLock: GenerationLockState =
          generationLockRef.current === 'generation-changed' ? 'generation-changed' : error.code;
        generationLockRef.current = nextLock;
        setGenerationLock(nextLock);
        setDraft(null);
        setConfirming(false);
        setMessage({ tone: 'error', text: error.message });
      } else {
        setMessage({
          tone: 'error',
          text: error instanceof BackupError ? error.message : failure,
        });
      }
    } finally {
      running.current = false;
      if (aliveRef.current) {
        setBusy(false);
      }
    }
  }

  function openBackup(selectedFile: File) {
    void run(async () => {
      setRestoreOutcome(null);
      setConfirming(false);
      setDraft(null);
      const text = await selectedFile.text();
      const validated = await validateBackup(text);
      if (!aliveRef.current) return;
      setDraft({ kind: 'restore', fileName: selectedFile.name, backup: validated });
    }, '无法读取备份文件，请重新选择文件。');
  }

  function handleReminderInputChange(nextRaw: string) {
    if (!settings) {
      setReminderInput(nextRaw);
      return;
    }
    const baseDays = reminderBaseDays ?? settings.backupReminderDays;
    const hasCrossTabConflict = settings.backupReminderDays !== baseDays;
    const parsed = parsePositiveReminderDays(nextRaw);

    // Exit dirty draft immediately when reverting to the current persisted value
    // (or when resolving a cross-tab conflict by matching the latest persisted value).
    if (parsed !== null && parsed === settings.backupReminderDays && (!hasCrossTabConflict || reminderInput !== null)) {
      setReminderInput(null);
      setReminderBaseDays(null);
      return;
    }

    if (reminderInput === null) {
      setReminderBaseDays(settings.backupReminderDays);
    }
    setReminderInput(nextRaw);
  }

  function saveReminder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings || disabled || reminderInput === null || generationLockRef.current !== null) return;
    const days = parsePositiveReminderDays(reminderInput);
    if (days === null) {
      setMessage({ tone: 'error', text: '请输入大于 0 的整数天数。' });
      return;
    }
    if (days === settings.backupReminderDays) {
      setReminderInput(null);
      setReminderBaseDays(null);
      setMessage({ tone: 'info', text: '备份提醒间隔未变化，无需保存。' });
      return;
    }
    void run(async () => {
      await update({ backupReminderDays: days });
      if (!aliveRef.current) return;
      setReminderInput(null);
      setReminderBaseDays(null);
      setMessage({ tone: 'info', text: `备份提醒已设为每 ${days} 天。` });
    }, '无法保存备份提醒设置，请重试。');
  }

  function confirmRestore() {
    if (draft?.kind !== 'restore' || !draft.preparation) return;
    const { backup, fileName, preparation } = draft;
    void run(async () => {
      try {
        const result = await restoreBackup(preparation, true);
        if (!aliveRef.current) return;
        if (result.status === 'confirmation-expired') {
          const nextAttemptId = ++protectionAttemptSeqRef.current;
          setDraft({
            kind: 'restore',
            fileName,
            backup,
            preparation: result.preparation,
            protectionAttemptId: nextAttemptId,
          });
          setMessage({
            tone: 'warning',
            text: '当前数据在确认期间已变化。原确认已失效，请保存新生成的保护备份并重新确认。',
          });
        } else {
          setDraft(null);
          setRestoreOutcome({ syncWarning: Boolean(result.syncWarning) });
          if (result.syncWarning) {
            showToast('备份已恢复。部分页面同步异常，请重新打开其他 WordFlow 页面。');
          }
        }
      } catch (error) {
        if (aliveRef.current && !(error instanceof DataGenerationError)) {
          setDraft({ kind: 'restore', fileName, backup });
        }
        throw error;
      } finally {
        if (aliveRef.current) {
          setConfirming(false);
        }
      }
    }, '恢复失败，恢复前的数据已保留。可重新生成保护备份后重试。');
  }

  const crossTabReminderChanged =
    reminderInput !== null &&
    reminderBaseDays !== null &&
    settings !== null &&
    settings.backupReminderDays !== reminderBaseDays;

  return (
    <section className={styles.section} aria-label="数据备份与恢复">
      <h2 className={styles.sectionTitle}>备份与恢复</h2>

      <Card className={styles.cardBody}>
        <div className={styles.summaryBox}>
          <p className={styles.summaryTime} role={settingsError ? 'alert' : 'status'}>
            {backupTime}
          </p>
          <span
            className={[
              styles.statusBadge,
              reminderStatusTone === 'warning'
                ? styles.badgeWarning
                : reminderStatusTone === 'ok'
                  ? styles.badgeOk
                  : styles.badgeNeutral,
            ].join(' ')}
          >
            {reminderStatusText}
          </span>
        </div>

        {generationLock === 'generation-changed' && (
          <div className={styles.expiredBox}>
            <p className={styles.subtext}>
              当前页面持有的旧数据代次已失效，不能继续提交备份确认、恢复或设置修改。请重新加载页面并核对当前数据后再操作。
            </p>
            <div>
              <Button variant="secondary" onClick={() => window.location.reload()}>
                重新加载页面
              </Button>
            </div>
          </div>
        )}

        {generationLock === 'generation-unavailable' && (
          <div className={styles.unavailableBox}>
            <p className={styles.subtext}>
              当前无法确认本地数据代次，暂不允许执行备份确认、恢复或设置写入。请关闭旧版 WordFlow 页面，更新或重新加载页面后重试。
            </p>
            <div>
              <Button variant="secondary" onClick={() => window.location.reload()}>
                重新加载页面
              </Button>
            </div>
          </div>
        )}

        <div className={styles.divider} />

        <div className={styles.areaBlock}>
          <div className={styles.areaHeader}>
            <h3 className={styles.areaTitle}>导出完整备份</h3>
            <p className={styles.subtext}>
              导出本机全部 13 张用户数据表的 JSON 文件。生成或下载文件后，需手动确认才会记录备份时间。
            </p>
          </div>
          <div className={styles.actionRow}>
            <Button
              disabled={disabled}
              onClick={() =>
                void run(async () => {
                  setRestoreOutcome(null);
                  setConfirming(false);
                  setDraft(null);
                  const exported = await exportBackup();
                  if (!aliveRef.current) return;
                  const attemptId = ++backupAttemptSeqRef.current;
                  setDraft({ kind: 'backup', attemptId, file: exported });
                }, '无法生成完整备份，请重试。')
              }
            >
              完整备份
            </Button>
            <Button
              variant="plain"
              compact
              onClick={() => void navigate('/settings?panel=export')}
            >
              导出学习记录（非备份）
            </Button>
          </div>

          {draft?.kind === 'backup' && (
            <div className={styles.flowPanel}>
              <p className={styles.flowLead}>
                完整备份快照已生成。请先将文件保存到安全位置（如系统「文件」App 或云盘），确认保存无误后再点击确认按钮。
              </p>
              <BackupFileActions
                key={`backup:${draft.attemptId}`}
                backup={draft.file}
                disabled={disabled}
                savedLabel="我已保存完整备份"
                onSaved={() => {
                  const targetFile = draft.file;
                  void run(async () => {
                    await confirmBackupSaved(targetFile, true);
                    if (!aliveRef.current) return;
                    setDraft(null);
                    setMessage({ tone: 'info', text: '已记录你确认保存的备份时间。' });
                  }, '无法记录备份时间，请重试。');
                }}
              />
              <div>
                <Button
                  variant="plain"
                  compact
                  disabled={disabled}
                  onClick={() => {
                    setDraft(null);
                    setMessage(null);
                  }}
                >
                  取消本次操作
                </Button>
              </div>
            </div>
          )}
        </div>

        <div className={styles.divider} />

        <div className={styles.areaBlock}>
          <div className={styles.areaHeader}>
            <h3 className={styles.areaTitle}>从备份文件恢复</h3>
            <p className={styles.subtext}>
              预览与生成保护备份不会改写现有数据；全量替换前需先保存当前数据的保护备份并二次确认。
            </p>
          </div>

          <ol className={styles.steps} aria-label="恢复步骤">
            {RESTORE_STEPS.map((label, index) => {
              const stepState =
                index < activeRestoreStep
                  ? 'done'
                  : index === activeRestoreStep
                    ? 'active'
                    : 'upcoming';
              return (
                <li
                  key={label}
                  className={[
                    styles.stepItem,
                    stepState === 'done'
                      ? styles.stepDone
                      : stepState === 'active'
                        ? styles.stepActive
                        : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  aria-current={stepState === 'active' ? 'step' : undefined}
                >
                  <span className={styles.stepIndex} aria-hidden="true">
                    {index + 1}
                  </span>
                  <span>{label}</span>
                </li>
              );
            })}
          </ol>

          <div className={styles.actionRow}>
            <Button
              variant="secondary"
              disabled={disabled}
              onClick={() => fileInput.current?.click()}
            >
              选择备份文件恢复
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept=".json,application/json"
              hidden
              aria-label="备份文件"
              onChange={(event) => {
                const selected = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (selected) openBackup(selected);
              }}
            />
          </div>

          {preview && draft?.kind === 'restore' && (
            <div className={styles.flowPanel}>
              <div className={styles.previewHeader}>
                <strong>恢复预览</strong>
                <span className={styles.fileName}>{draft.fileName}</span>
              </div>

              <dl className={styles.infoList}>
                <div className={styles.infoItem}>
                  <dt className={styles.infoLabel}>备份时间</dt>
                  <dd className={styles.backupValue}>{formatDateTime(preview.exportedAt)}</dd>
                </div>
                <div className={styles.infoItem}>
                  <dt className={styles.infoLabel}>数据版本</dt>
                  <dd className={styles.backupValue}>
                    格式 v{preview.formatVersion} · 数据库 v{preview.databaseVersion}
                  </dd>
                </div>
                <div className={styles.infoItem}>
                  <dt className={styles.infoLabel}>应用版本</dt>
                  <dd className={styles.backupValue}>{preview.appVersion}</dd>
                </div>
                <div className={styles.infoItem}>
                  <dt className={styles.infoLabel}>单词本</dt>
                  <dd className={styles.backupValue}>{preview.counts.wordbooks} 本</dd>
                </div>
                <div className={styles.infoItem}>
                  <dt className={styles.infoLabel}>学习记录</dt>
                  <dd className={styles.backupValue}>
                    {preview.counts.recallReviews} 条背诵 · {preview.counts.spellingReviews} 条拼写
                    {preview.includesConsolidation && ` · ${preview.counts.consolidationRatings} 条今日巩固`}
                  </dd>
                </div>
              </dl>

              <details className={styles.tableCountsDetails} open>
                <summary className={styles.tableCountsSummary}>
                  各逻辑表数据数量（共 13 张表）
                </summary>
                <dl className={styles.tableCountsGrid}>
                  {TABLE_LABELS.map(([key, label]) => (
                    <div key={key} className={styles.tableCountItem}>
                      <dt className={styles.tableCountLabel}>{label}</dt>
                      <dd className={styles.tableCountValue}>{formatCount(preview.counts[key])}</dd>
                    </div>
                  ))}
                </dl>
              </details>

              <InlineMessage tone="warning">
                恢复将替换此设备的全部词本、学习记录、断点及其他用户数据。
              </InlineMessage>

              {!preview.includesConsolidation && (
                <InlineMessage tone="warning">
                  此版本备份缺少今日巩固会话和评分。全量恢复会清空本机这两项数据，保护备份会保留它们。
                </InlineMessage>
              )}

              {!protection ? (
                <div className={styles.actionRow}>
                  <Button
                    variant="secondary"
                    disabled={disabled}
                    onClick={() =>
                      void run(async () => {
                        const nextPrep = await prepareRestore(draft.backup, generation);
                        if (!aliveRef.current) return;
                        const nextAttemptId = ++protectionAttemptSeqRef.current;
                        setDraft({
                          ...draft,
                          preparation: nextPrep,
                          protectionAttemptId: nextAttemptId,
                        });
                      }, '无法生成当前数据的保护备份，请重试。')
                    }
                  >
                    生成恢复前保护备份
                  </Button>
                </div>
              ) : (
                <div className={styles.protectionBox}>
                  <p className={styles.flowLead}>
                    请先保存当前数据的保护备份。保护备份仅用于防止恢复中断或误操作，与普通完整备份分开管理。
                  </p>
                  <BackupFileActions
                    key={`protection:${draft.protectionAttemptId ?? 0}`}
                    backup={protection.protectionBackup}
                    disabled={disabled}
                    savedLabel="我已保存保护备份"
                    onSaved={() => setConfirming(true)}
                  />
                </div>
              )}

              <div>
                <Button
                  variant="plain"
                  compact
                  disabled={disabled}
                  onClick={() => {
                    setDraft(null);
                    setConfirming(false);
                    setMessage(null);
                  }}
                >
                  取消本次操作
                </Button>
              </div>
            </div>
          )}

          {restoreOutcome && (
            <InlineMessage tone={restoreOutcome.syncWarning ? 'warning' : 'info'}>
              {restoreOutcome.syncWarning
                ? '备份已恢复，数据已成功提交。部分其他页面同步异常，请重新打开其他 WordFlow 页面，无需重复执行恢复。'
                : '备份已恢复，全部用户数据已替换并重新加载。'}
            </InlineMessage>
          )}
        </div>

        {message && <InlineMessage tone={message.tone}>{message.text}</InlineMessage>}

        <div className={styles.divider} />

        <form className={styles.areaBlock} noValidate onSubmit={saveReminder}>
          <label htmlFor="backup-reminder-days" className={styles.areaTitle}>
            备份提醒间隔（天）
          </label>
          <p className={styles.subtext}>
            尚无已确认备份或距上次确认超过设定天数时，将在学习首页提醒备份（默认 7 天）。
          </p>
          <div className={styles.reminderRow}>
            <input
              id="backup-reminder-days"
              type="number"
              inputMode="numeric"
              min="1"
              step="1"
              className={styles.numberInput}
              value={reminderInput ?? (settings ? String(settings.backupReminderDays) : '')}
              placeholder={settings ? undefined : '读取中…'}
              disabled={!settings || disabled}
              onChange={(event) => handleReminderInputChange(event.target.value)}
            />
            <div className={styles.actionRow}>
              <Button
                type="submit"
                variant="secondary"
                disabled={!settings || disabled || reminderInput === null}
              >
                保存提醒间隔
              </Button>
              {reminderInput !== null && (
                <Button
                  type="button"
                  variant="plain"
                  disabled={disabled}
                  onClick={() => {
                    setReminderInput(null);
                    setReminderBaseDays(null);
                    setMessage(null);
                  }}
                >
                  取消
                </Button>
              )}
            </div>
          </div>
          {crossTabReminderChanged && settings && (
            <p className={styles.subtext} role="status">
              其他页面已将提醒间隔更新为每 {settings.backupReminderDays} 天。可继续保存当前输入，或点击取消采用最新值。
            </p>
          )}
        </form>

        <div className={styles.divider} />

        <StoragePersistence />
      </Card>

      <ConfirmDialog
        open={confirming}
        title="确认全量替换当前数据"
        description="你已确认保存保护备份。继续将用所选文件替换此设备的所有用户数据，包括词本、学习记录和会话断点。"
        confirmLabel="确认替换并恢复"
        danger
        busy={disabled}
        onCancel={() => setConfirming(false)}
        onConfirm={confirmRestore}
      />
    </section>
  );
}

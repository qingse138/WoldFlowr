import { useRef, useState, type FormEvent } from 'react';
import { BackupFileActions } from '../components/BackupFileActions';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { formatDateTime } from '../components/format';
import { InlineMessage } from '../components/InlineMessage';
import { StoragePersistence } from '../components/StoragePersistence';
import { useToast } from '../components/Toast';
import { useAppUpdates } from '../hooks/useAppUpdates';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { useSettings } from '../hooks/useSettings';
import {
  BackupError, confirmBackupSaved, exportBackup, prepareRestore, restoreBackup, validateBackup,
} from '../services/backup';
import { DataGenerationError } from '../services/data-generation';
import type { BackupFile, RestorePreparation, ValidatedBackup } from '../types/backup';
import styles from './SettingsPage.module.css';

type Draft =
  | { kind: 'backup'; file: BackupFile }
  | { kind: 'restore'; backup: ValidatedBackup; preparation?: RestorePreparation };

export function DataBackupSettings() {
  const { settings, error: settingsError, update } = useSettings();
  const generation = useDataGeneration();
  const { showToast } = useToast();
  const updates = useAppUpdates();
  const fileInput = useRef<HTMLInputElement>(null);
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [message, setMessage] = useState<{ tone: 'error' | 'info' | 'warning'; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [reminderInput, setReminderInput] = useState<string | null>(null);
  const protection = draft?.kind === 'restore' ? draft.preparation : undefined;
  const file = draft?.kind === 'backup' ? draft.file : protection?.protectionBackup;
  const preview = draft?.kind === 'restore' ? draft.backup.preview : null;
  const disabled = busy || updates.applying;
  let backupTime = '正在读取上次备份时间…';
  if (settingsError) backupTime = '无法读取上次备份时间。';
  else if (settings) backupTime = settings.lastBackupAt === null
    ? '尚无已确认保存的备份。'
    : `上次备份：${formatDateTime(settings.lastBackupAt)}（已确认保存）`;

  async function run(action: () => Promise<void>, failure: string) {
    if (disabled || running.current) return;
    running.current = true;
    setBusy(true);
    setMessage(null);
    try {
      await action();
    } catch (error) {
      setMessage({ tone: 'error', text: error instanceof BackupError || error instanceof DataGenerationError
        ? error.message : failure });
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  function openBackup(file: File) {
    void run(async () => {
      setDraft(null);
      setDraft({ kind: 'restore', backup: await validateBackup(await file.text()) });
    }, '无法读取备份文件，请重新选择文件。');
  }

  function saveReminder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const days = Number(reminderInput);
    if (!Number.isSafeInteger(days) || days < 1) {
      setMessage({ tone: 'error', text: '请输入大于 0 的整数天数。' });
      return;
    }
    void run(async () => {
      await update({ backupReminderDays: days });
      setReminderInput(null);
      setMessage({ tone: 'info', text: `备份提醒已设为每 ${days} 天。` });
    }, '无法保存备份提醒设置，请重试。');
  }

  function confirmRestore() {
    if (draft?.kind !== 'restore' || !draft.preparation) return;
    const { backup, preparation } = draft;
    void run(async () => {
      try {
        const result = await restoreBackup(preparation, true);
        if (result.status === 'confirmation-expired') {
          setDraft({ kind: 'restore', backup, preparation: result.preparation });
          setMessage({ tone: 'warning', text: '当前数据在确认期间已变化。请保存新生成的保护备份并重新确认。' });
        } else if (result.syncWarning) {
          showToast('备份已恢复。部分页面同步异常，请重新打开其他 WordFlow 页面。');
        }
      } catch (error) {
        setDraft({ kind: 'restore', backup });
        throw error;
      } finally {
        setConfirming(false);
      }
    }, '恢复失败，恢复前的数据已保留。可重新生成保护备份后重试。');
  }

  return (
    <section className={styles.section} aria-label="数据备份与恢复">
      <h2 className={styles.sectionTitle}>数据备份与恢复</h2>
      <Card className={styles.cardBody}>
        <p role={settingsError ? 'alert' : 'status'}>{backupTime}</p>
        <div className={styles.linkList}>
          <Button disabled={disabled} onClick={() => void run(async () => {
            setDraft(null);
            setDraft({ kind: 'backup', file: await exportBackup() });
          }, '无法生成完整备份，请重试。')}>完整备份</Button>
          <Button variant="secondary" disabled={disabled} onClick={() => fileInput.current?.click()}>选择备份文件恢复</Button>
          <input ref={fileInput} type="file" accept=".json,application/json" hidden aria-label="备份文件"
            onChange={event => {
              const selected = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (selected) openBackup(selected);
            }}
          />
        </div>

        {preview && (
          <div className={styles.settingBlock}>
            <strong>恢复预览</strong>
            <dl className={styles.infoList}>
              <div className={styles.infoItem}><dt className={styles.infoLabel}>备份时间</dt>
                <dd className={styles.backupValue}>{formatDateTime(preview.exportedAt)}</dd></div>
              <div className={styles.infoItem}><dt className={styles.infoLabel}>数据版本</dt>
                <dd className={styles.backupValue}>格式 v{preview.formatVersion} · 数据库 v{preview.databaseVersion}</dd></div>
              <div className={styles.infoItem}><dt className={styles.infoLabel}>应用版本</dt>
                <dd className={styles.backupValue}>{preview.appVersion}</dd></div>
              <div className={styles.infoItem}><dt className={styles.infoLabel}>单词本</dt>
                <dd className={styles.backupValue}>{preview.counts.wordbooks} 本</dd></div>
              <div className={styles.infoItem}><dt className={styles.infoLabel}>学习记录</dt>
                <dd className={styles.backupValue}>{preview.counts.recallReviews} 条背诵 · {preview.counts.spellingReviews} 条拼写
                  {preview.includesConsolidation && ` · ${preview.counts.consolidationRatings} 条今日巩固`}</dd></div>
            </dl>
            <InlineMessage tone="warning">恢复将替换此设备的全部词本、学习记录、断点及其他用户数据。</InlineMessage>
            {!preview.includesConsolidation && <InlineMessage tone="warning">
              此版本备份缺少今日巩固会话和评分。全量恢复会清空本机这两项数据，保护备份会保留它们。
            </InlineMessage>}
          </div>
        )}
        {draft?.kind === 'restore' && !protection && (
          <div>
            <Button variant="secondary" disabled={disabled} onClick={() => void run(async () => {
              setDraft({ ...draft, preparation: await prepareRestore(draft.backup, generation) });
            }, '无法生成当前数据的保护备份，请重试。')}>生成恢复前保护备份</Button>
          </div>
        )}
        {file && (
          <>
            <p>{protection ? '请先保存当前数据的保护备份。' : '备份已生成，请保存文件。'}</p>
            <BackupFileActions key={file.filename} backup={file} disabled={disabled}
              savedLabel={protection ? '我已保存保护备份' : '我已保存完整备份'}
              onSaved={() => {
                if (protection) setConfirming(true);
                else void run(async () => {
                  await confirmBackupSaved(file, true);
                  setDraft(null);
                  setMessage({ tone: 'info', text: '已记录你确认保存的备份时间。' });
                }, '无法记录备份时间，请重试。');
              }}
            />
          </>
        )}
        {draft && <div><Button variant="plain" disabled={disabled} onClick={() => {
          setDraft(null);
          setMessage(null);
        }}>取消本次操作</Button></div>}
        {message && <InlineMessage tone={message.tone}>{message.text}</InlineMessage>}

        <div className={styles.divider} />
        <form className={styles.settingBlock} onSubmit={saveReminder}>
          <label htmlFor="backup-reminder-days">备份提醒间隔（天）</label>
          <div className={styles.settingRow}>
            <input id="backup-reminder-days" type="number" min="1" step="1" required
              className={styles.settingSelect} value={reminderInput ?? settings?.backupReminderDays ?? 7}
              disabled={!settings || disabled} onChange={event => setReminderInput(event.target.value)}
            />
            <Button type="submit" variant="secondary" disabled={!settings || disabled || reminderInput === null}>保存提醒间隔</Button>
          </div>
        </form>
        <StoragePersistence />
      </Card>
      <ConfirmDialog open={confirming} title="确认全量替换当前数据"
        description="你已确认保存保护备份。继续将用所选文件替换此设备的所有用户数据，包括词本、学习记录和会话断点。"
        confirmLabel="确认替换并恢复" danger busy={disabled}
        onCancel={() => setConfirming(false)} onConfirm={confirmRestore}
      />
    </section>
  );
}

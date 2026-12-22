import { useEffect, useRef, useState } from 'react';
import type { BackupFile } from '../types/backup';
import { Button } from './Button';
import { formatDateTime } from './format';
import { InlineMessage } from './InlineMessage';
import styles from './BackupFileActions.module.css';

function downloadFile(file: File) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give WebKit a chance to start reading the blob.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function BackupFileActions({
  backup,
  disabled,
  savedLabel,
  onSaved,
}: {
  backup: BackupFile;
  disabled: boolean;
  savedLabel: string;
  onSaved: () => void;
}) {
  const [message, setMessage] = useState<string | null>(null);
  const [delivered, setDelivered] = useState(false);
  const [offerDownload, setOfferDownload] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const aliveRef = useRef(true);
  const backupRef = useRef(backup);
  const saveSeqRef = useRef(0);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      saveSeqRef.current++;
    };
  }, []);

  useEffect(() => {
    if (backupRef.current !== backup) {
      backupRef.current = backup;
      saveSeqRef.current++;
      running.current = false;
      setBusy(false);
      setDelivered(false);
      setMessage(null);
      setOfferDownload(false);
    }
  }, [backup]);

  async function save(forceDownload = false) {
    if (disabled || running.current) return;
    const seq = ++saveSeqRef.current;
    const targetBackup = backup;
    running.current = true;
    setBusy(true);
    setMessage(null);
    setDelivered(false);
    const isCurrent = () =>
      aliveRef.current && seq === saveSeqRef.current && backupRef.current === targetBackup;
    try {
      const file = new File([targetBackup.text], targetBackup.filename, { type: 'application/json' });
      if (!forceDownload && navigator.share && navigator.canShare?.({ files: [file] })) {
        // No asynchronous work before share() so the click's activation is still available.
        await navigator.share({ files: [file] });
        if (!isCurrent()) return;
        setMessage('分享窗口已关闭。请确认文件已保存到安全位置，再点击下方确认按钮。');
      } else {
        downloadFile(file);
        if (!isCurrent()) return;
        setMessage('已发起下载。请确认文件已保存到安全位置，再点击下方确认按钮。');
      }
      setDelivered(true);
    } catch (error) {
      if (!isCurrent()) return;
      setOfferDownload(true);
      setMessage(
        error instanceof DOMException && error.name === 'AbortError'
          ? '分享已取消或没有可用的分享目标。可再次分享或改用下载。'
          : '未能传送备份文件，请重试或改用下载。',
      );
    } finally {
      if (isCurrent()) {
        running.current = false;
        setBusy(false);
      }
    }
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.fileMeta}>
        <span className={styles.fileName}>{backup.filename}</span>
        <span className={styles.fileTime}>快照生成时间：{formatDateTime(backup.exportedAt)}</span>
      </div>
      <div className={styles.actions}>
        <Button variant="secondary" disabled={disabled} busy={busy} onClick={() => void save()}>
          保存备份文件
        </Button>
        {offerDownload && (
          <Button variant="plain" disabled={disabled || busy} onClick={() => void save(true)}>
            改用下载
          </Button>
        )}
      </div>
      {message && <InlineMessage tone="info">{message}</InlineMessage>}
      {delivered && (
        <div className={styles.confirmRow}>
          <Button disabled={disabled || busy} onClick={onSaved}>
            {savedLabel}
          </Button>
        </div>
      )}
    </div>
  );
}

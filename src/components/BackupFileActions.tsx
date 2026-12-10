import { useState } from 'react';
import type { BackupFile } from '../types/backup';
import { Button } from './Button';
import { InlineMessage } from './InlineMessage';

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

export function BackupFileActions({ backup, disabled, savedLabel, onSaved }: {
  backup: BackupFile;
  disabled: boolean;
  savedLabel: string;
  onSaved: () => void;
}) {
  const [message, setMessage] = useState<string | null>(null);
  const [delivered, setDelivered] = useState(false);
  const [offerDownload, setOfferDownload] = useState(false);
  const [busy, setBusy] = useState(false);

  async function save(forceDownload = false) {
    setBusy(true);
    setMessage(null);
    setDelivered(false);
    try {
      const file = new File([backup.text], backup.filename, { type: 'application/json' });
      if (!forceDownload && navigator.share && navigator.canShare?.({ files: [file] })) {
        // No asynchronous work before share() so the click's activation is still available.
        await navigator.share({ files: [file] });
        setMessage('分享窗口已关闭。请检查文件是否已保存到安全位置。');
      } else {
        downloadFile(file);
        setMessage('已发起下载。请检查文件是否已保存到安全位置。');
      }
      setDelivered(true);
    } catch (error) {
      setOfferDownload(true);
      setMessage(error instanceof DOMException && error.name === 'AbortError'
        ? '分享已取消或没有可用的分享目标。可再次分享或下载。'
        : '未能传送备份文件，请重试或改用下载。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div>
        <Button variant="secondary" disabled={disabled} busy={busy} onClick={() => void save()}>保存备份文件</Button>
        {offerDownload && <Button variant="plain" disabled={disabled || busy} onClick={() => void save(true)}>改用下载</Button>}
      </div>
      {message && <InlineMessage tone="info">{message}</InlineMessage>}
      {delivered && (
        <div><Button disabled={disabled || busy} onClick={onSaved}>{savedLabel}</Button></div>
      )}
    </>
  );
}

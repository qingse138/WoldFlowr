import { useEffect, useRef, useState } from 'react';
import { formatByteSize } from '../lib/export-format';
import type { Timestamp } from '../types';
import type { ExportMimeType } from '../types/export';
import { Button } from './Button';
import { formatDateTime } from './format';
import { InlineMessage } from './InlineMessage';
import styles from './ExportFileActions.module.css';

export interface ExportableFile {
  /** Monotonic identity so same-name different-content files never share delivery state. */
  readonly attemptId: number;
  readonly filename: string;
  readonly mimeType: ExportMimeType;
  readonly content: string;
  readonly byteLength: number;
  readonly exportedAt: Timestamp;
}

function triggerBlobDownload(content: string, filename: string, mimeType: ExportMimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Keep the Object URL alive long enough for WebKit/mobile browsers to start reading the blob.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/**
 * Pure read-only browser file delivery component for independent data exports.
 * Never calls confirmBackupSaved or writes any user data.
 */
export function ExportFileActions({
  file,
  disabled = false,
  canDeliver,
}: {
  file: ExportableFile;
  disabled?: boolean;
  /** Synchronous eligibility guard checked inside the click event before creating a Blob or calling navigator.share. */
  canDeliver?: () => boolean;
}) {
  const [statusMessage, setStatusMessage] = useState<{
    tone: 'info' | 'warning';
    text: string;
  } | null>(null);
  const [offerDownload, setOfferDownload] = useState(false);
  const [busy, setBusy] = useState(false);

  const runningRef = useRef(false);
  const aliveRef = useRef(true);
  const attemptIdRef = useRef(file.attemptId);
  const seqRef = useRef(0);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const canDeliverRef = useRef(canDeliver);
  canDeliverRef.current = canDeliver;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (attemptIdRef.current !== file.attemptId) {
      attemptIdRef.current = file.attemptId;
      seqRef.current += 1;
      runningRef.current = false;
      setBusy(false);
      setOfferDownload(false);
      setStatusMessage(null);
    }
  }, [file.attemptId]);

  const supportsFileShare = (() => {
    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
      return false;
    }
    if (typeof navigator.canShare !== 'function') {
      return false;
    }
    try {
      const probe = new File([''], file.filename, { type: file.mimeType });
      return Boolean(navigator.canShare({ files: [probe] }));
    } catch {
      return false;
    }
  })();

  function deliver(forceDownload = false) {
    if (disabledRef.current || runningRef.current) return;
    if (canDeliverRef.current && !canDeliverRef.current()) return;

    const seq = ++seqRef.current;
    const target = file;
    const isCurrent = () =>
      aliveRef.current && seq === seqRef.current && attemptIdRef.current === target.attemptId;

    runningRef.current = true;
    setBusy(true);
    setStatusMessage(null);

    let sharePromise: Promise<void> | null = null;
    try {
      if (!forceDownload && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        const shareFile = new File([target.content], target.filename, { type: target.mimeType });
        if (navigator.canShare?.({ files: [shareFile] })) {
          // Invoke navigator.share synchronously within the click gesture so transient user activation is preserved.
          sharePromise = navigator.share({ files: [shareFile] });
        }
      }

      if (!sharePromise) {
        triggerBlobDownload(target.content, target.filename, target.mimeType);
        if (isCurrent()) {
          runningRef.current = false;
          setBusy(false);
          setStatusMessage({
            tone: 'info',
            text: '浏览器已开始处理文件下载。请留意浏览器下载列表或系统「文件」App（最终保存结果由浏览器控制）。',
          });
        }
        return;
      }
    } catch (error: unknown) {
      if (isCurrent()) {
        runningRef.current = false;
        setBusy(false);
        setOfferDownload(true);
        const isAbort = error instanceof DOMException && error.name === 'AbortError';
        setStatusMessage(
          isAbort
            ? {
                tone: 'info',
                text: '已取消系统分享。文件仍保留在当前页面，可再次分享或改用下载。',
              }
            : {
                tone: 'warning',
                text: '未能打开系统分享，已保留生成的文件。请重试分享或改用下载。',
              },
        );
      }
      return;
    }

    void sharePromise.then(
      () => {
        if (!isCurrent()) return;
        runningRef.current = false;
        setBusy(false);
        setOfferDownload(true);
        setStatusMessage({
          tone: 'info',
          text: '系统分享窗口已关闭。若已完成保存，可在目标应用查看；如需本地副本，也可改用下载。',
        });
      },
      (error: unknown) => {
        if (!isCurrent()) return;
        runningRef.current = false;
        setBusy(false);
        setOfferDownload(true);
        const isAbort = error instanceof DOMException && error.name === 'AbortError';
        setStatusMessage(
          isAbort
            ? {
                tone: 'info',
                text: '已取消系统分享。文件仍保留在当前页面，可再次分享或改用下载。',
              }
            : {
                tone: 'warning',
                text: '未能打开系统分享，已保留生成的文件。请重试分享或改用下载。',
              },
        );
      },
    );
  }

  return (
    <div className={styles.wrap} data-export-attempt={file.attemptId}>
      <div className={styles.fileMeta}>
        <span className={styles.fileName}>{file.filename}</span>
        <span className={styles.fileDetails}>
          大小：{formatByteSize(file.byteLength)} · 生成于 {formatDateTime(file.exportedAt)}
        </span>
      </div>
      <div className={styles.actions}>
        <Button
          variant="primary"
          disabled={disabled}
          busy={busy}
          onClick={() => deliver(false)}
        >
          {supportsFileShare ? '分享或保存文件' : '下载导出文件'}
        </Button>
        {offerDownload && (
          <Button
            variant="secondary"
            disabled={disabled || busy}
            onClick={() => deliver(true)}
          >
            改用下载
          </Button>
        )}
      </div>
      {statusMessage && <InlineMessage tone={statusMessage.tone}>{statusMessage.text}</InlineMessage>}
    </div>
  );
}

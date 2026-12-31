import { createPortal } from 'react-dom';
import { useRef } from 'react';
import type { SingleRecallPreview } from '../services/recall-reset';
import { Button } from './Button';
import { Sheet } from './Sheet';
import styles from './RecallResetSheet.module.css';

export type RecallDialog =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | { phase: 'ready' | 'saving'; preview: SingleRecallPreview; notice?: string };

export function RecallResetSheet({ dialog, word, onClose, onRetry, onConfirm }: {
  dialog: RecallDialog;
  word: string;
  onClose: () => void;
  onRetry: () => void;
  onConfirm: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const saving = dialog.phase === 'saving';
  const preview = 'preview' in dialog ? dialog.preview : null;
  return createPortal(
    <div className={styles.layer}>
      <Sheet open title="重置背诵状态" busy={saving} initialFocus={cancel} onClose={onClose}>
        <div className={styles.content}>
          <button type="button" ref={cancel} className={styles.cancel} disabled={saving} onClick={onClose}>取消</button>
          <strong>确定重置「{word}」的背诵状态？</strong>
          {dialog.phase === 'loading' && <p role="status">正在核对影响范围…</p>}
          {dialog.phase === 'error' && <p role="alert">{dialog.message}</p>}
          {'notice' in dialog && dialog.notice && <p role="alert">{dialog.notice}</p>}
          {preview && (
            <>
              <small>{preview.wordId}</small>
              {preview.hasCard ? (
                <>
                  <p>将清除该词的背诵进度和复习排程。此操作不能直接撤销。</p>
                  {preview.wordbooks.length ? (
                    <div>
                      <p>以下 {preview.wordbooks.length} 个词本共享该进度</p>
                      <ul>{preview.wordbooks.map(book => <li key={book.id}>{book.name}</li>)}</ul>
                    </div>
                  ) : <p>该词目前不属于任何词本。重置不会将它加入词本。</p>}
                  <p>将从 {preview.affectedSessions} 个活跃背诵会话中移除 {preview.pendingItems} 项未评分待办。</p>
                  <p>已完成的评分、历史记录和学习时长保留。拼写进度及笔记不受影响。</p>
                </>
              ) : <p>当前没有可重置的背诵状态。</p>}
            </>
          )}
          {dialog.phase === 'error' && <Button variant="secondary" onClick={onRetry}>重新核对</Button>}
          {preview?.hasCard && (
            <Button variant="danger" busy={saving} onClick={onConfirm}
              onKeyDown={event => { if (event.repeat) event.preventDefault(); }}>
              确认重置背诵状态
            </Button>
          )}
        </div>
      </Sheet>
    </div>, document.body,
  );
}

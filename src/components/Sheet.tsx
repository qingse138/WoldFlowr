import { useId, useRef, type ReactNode, type RefObject } from 'react';
import { useModalLayer } from '../hooks/useModalLayer';
import { IconButton } from './IconButton';
import styles from './Sheet.module.css';

export function Sheet({
  open,
  title,
  busy = false,
  onClose,
  initialFocus,
  children,
}: {
  open: boolean;
  title: string;
  busy?: boolean;
  onClose: () => void;
  initialFocus?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const titleId = useId();

  const panel = useRef<HTMLDivElement>(null);
  useModalLayer(panel, { open, busy, onClose, initialFocus });

  if (!open) {
    return null;
  }

  return (
    <div
      className={styles.backdrop}
      onClick={(event) => {
        if (!busy && event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={styles.panel}
      >
        <div className={styles.header}>
          <h2 id={titleId} className={styles.title}>
            {title}
          </h2>
          <IconButton
            icon="close"
            tone="subtle"
            aria-label="关闭"
            disabled={busy}
            onClick={() => {
              if (!busy) {
                onClose();
              }
            }}
          />
        </div>
        <div className={styles.body}>{children}</div>
      </div>
    </div>
  );
}

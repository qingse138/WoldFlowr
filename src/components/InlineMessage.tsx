import type { ReactNode } from 'react';
import { Icon } from './Icon';
import styles from './InlineMessage.module.css';

export type MessageTone = 'info' | 'warning' | 'error';

export function InlineMessage({
  tone = 'info',
  children,
  className,
}: {
  tone?: MessageTone;
  children: ReactNode;
  className?: string;
}) {
  const iconName = tone === 'info' ? 'info' : 'warning';
  const iconClass =
    tone === 'info' ? styles.infoIcon : tone === 'warning' ? styles.warningIcon : styles.errorIcon;

  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={[styles.message, styles[tone], className].filter(Boolean).join(' ')}
    >
      <Icon name={iconName} size={18} className={`${styles.icon} ${iconClass}`} />
      <div className={styles.body}>{children}</div>
    </div>
  );
}

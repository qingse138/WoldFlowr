import type { ReactNode } from 'react';
import styles from './Tag.module.css';

export type TagTone = 'default' | 'primary' | 'warning' | 'danger';

export function Tag({
  children,
  tone = 'default',
  className,
}: {
  children: ReactNode;
  tone?: TagTone;
  className?: string;
}) {
  return (
    <span className={[styles.tag, styles[tone], className].filter(Boolean).join(' ')}>
      {children}
    </span>
  );
}

import type { ReactNode } from 'react';
import styles from './LargeTitle.module.css';

export function LargeTitle({
  title,
  trailing,
}: {
  title: string;
  trailing?: ReactNode;
}) {
  return (
    <header className={styles.header}>
      <h1 className={styles.title}>{title}</h1>
      {trailing && <div className={styles.trailing}>{trailing}</div>}
    </header>
  );
}

import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import styles from './EmptyState.module.css';

export function EmptyState({
  icon,
  title,
  description,
  actions,
}: {
  icon: IconName;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className={styles.empty}>
      <div className={styles.iconWrap}>
        <Icon name={icon} size={26} />
      </div>
      <h2 className={styles.title}>{title}</h2>
      {description && <p className={styles.description}>{description}</p>}
      {actions && <div className={styles.actions}>{actions}</div>}
    </div>
  );
}

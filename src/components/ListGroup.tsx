import type { ReactNode } from 'react';
import { Icon } from './Icon';
import styles from './ListGroup.module.css';

export function ListGroup({
  title,
  footer,
  children,
  className,
}: {
  title?: string;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={[styles.section, className].filter(Boolean).join(' ')}>
      {title && <h2 className={styles.header}>{title}</h2>}
      <div className={styles.group}>{children}</div>
      {footer && <div className={styles.footer}>{footer}</div>}
    </section>
  );
}

export interface ListRowProps {
  title: ReactNode;
  subtitle?: ReactNode;
  leading?: ReactNode;
  trailing?: ReactNode;
  chevron?: boolean;
  danger?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
}

export function ListRow({
  title,
  subtitle,
  leading,
  trailing,
  chevron = false,
  danger = false,
  onClick,
  disabled = false,
  className,
}: ListRowProps) {
  const inner = (
    <>
      {leading && <span className={styles.leading}>{leading}</span>}
      <span className={styles.content}>
        <span className={[styles.title, danger ? styles.dangerTitle : ''].filter(Boolean).join(' ')}>
          {title}
        </span>
        {subtitle && <span className={styles.subtitle}>{subtitle}</span>}
      </span>
      {(trailing || chevron) && (
        <span className={styles.trailing}>
          {trailing}
          {chevron && <Icon name="chevronRight" size={18} />}
        </span>
      )}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        className={[styles.row, styles.interactive, className].filter(Boolean).join(' ')}
      >
        {inner}
      </button>
    );
  }

  return <div className={[styles.row, className].filter(Boolean).join(' ')}>{inner}</div>;
}

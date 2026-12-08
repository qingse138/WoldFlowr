import type { HTMLAttributes, ReactNode } from 'react';
import styles from './Card.module.css';

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  variant?: 'default' | 'hero';
  flat?: boolean;
  children: ReactNode;
}

export function Card({
  variant = 'default',
  flat = false,
  className,
  children,
  ...props
}: CardProps) {
  return (
    <div
      className={[
        styles.card,
        variant === 'hero' ? styles.hero : '',
        flat ? styles.flat : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...props}
    >
      {children}
    </div>
  );
}

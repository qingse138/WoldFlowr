import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Spinner } from './Spinner';
import styles from './Button.module.css';

export type ButtonVariant = 'primary' | 'secondary' | 'plain' | 'danger' | 'dangerTint';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  fullWidth?: boolean;
  compact?: boolean;
  busy?: boolean;
  children: ReactNode;
}

export function Button({
  variant = 'primary',
  fullWidth = false,
  compact = false,
  busy = false,
  disabled,
  type = 'button',
  className,
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={[
        styles.button,
        styles[variant],
        fullWidth ? styles.fullWidth : '',
        compact ? styles.compact : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...props}
    >
      {busy && <Spinner size={16} />}
      <span>{children}</span>
    </button>
  );
}

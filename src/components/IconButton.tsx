import type { ButtonHTMLAttributes } from 'react';
import { Icon, type IconName } from './Icon';
import styles from './IconButton.module.css';

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  icon: IconName;
  'aria-label': string;
  size?: number;
  tone?: 'primary' | 'subtle' | 'danger';
}

export function IconButton({
  icon,
  size = 21,
  tone = 'primary',
  type = 'button',
  className,
  ...props
}: IconButtonProps) {
  return (
    <button
      type={type}
      className={[
        styles.iconButton,
        tone === 'subtle' ? styles.subtle : '',
        tone === 'danger' ? styles.danger : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...props}
    >
      <Icon name={icon} size={size} />
    </button>
  );
}

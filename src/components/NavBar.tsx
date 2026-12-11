import type { ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { Icon } from './Icon';
import styles from './NavBar.module.css';

export function NavBar({
  title,
  center,
  fallbackPath = '/',
  showBack = true,
  backLabel = '返回',
  onBack,
  trailing,
}: {
  title?: string;
  center?: ReactNode;
  fallbackPath?: string;
  showBack?: boolean;
  backLabel?: string;
  onBack?: () => void;
  trailing?: ReactNode;
}) {
  const navigate = useNavigate();
  const location = useLocation();

  const handleBack = () => {
    if (location.key !== 'default') {
      void navigate(-1);
    } else {
      void navigate(fallbackPath, { replace: true });
    }
  };

  return (
    <header className={styles.bar}>
      <div className={styles.inner}>
        {showBack && (
          <button
            type="button"
            className={styles.backButton}
            aria-label={backLabel}
            onClick={onBack ?? handleBack}
          >
            <Icon name="chevronLeft" size={22} />
            {!center && <span>{backLabel}</span>}
          </button>
        )}
        <div className={styles.center}>
          {center ?? (title ? <h1 className={styles.title}>{title}</h1> : null)}
        </div>
        {trailing && <div className={styles.trailing}>{trailing}</div>}
      </div>
    </header>
  );
}

import { useEffect } from 'react';
import { Outlet, useLocation } from 'react-router';
import { TabBar } from './TabBar';
import styles from './AppLayout.module.css';

const TOP_LEVEL_PATHS = new Set(['/', '/books', '/settings']);

export function AppLayout() {
  const location = useLocation();
  const isTopLevel = TOP_LEVEL_PATHS.has(location.pathname);

  useEffect(() => {
    if (typeof window.scrollTo === 'function') {
      window.scrollTo(0, 0);
    }
  }, [location.pathname]);

  return (
    <div className={styles.shell}>
      <TabBar visibleOnMobile={isTopLevel} />
      <main className={[styles.main, isTopLevel ? styles.withTabBar : ''].filter(Boolean).join(' ')}>
        <Outlet />
      </main>
    </div>
  );
}

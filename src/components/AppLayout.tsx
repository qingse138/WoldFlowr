import { useEffect } from 'react';
import { Outlet, useLocation } from 'react-router';
import { useAppUpdates } from '../hooks/useAppUpdates';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { TabBar } from './TabBar';
import styles from './AppLayout.module.css';

const TOP_LEVEL_PATHS = new Set(['/', '/books', '/spelling', '/statistics', '/settings']);

export function AppLayout() {
  const location = useLocation();
  const isTopLevel = TOP_LEVEL_PATHS.has(location.pathname);
  const focused = /^\/(study(?:\/[^/]+)?|(?:spelling|consolidation)\/[^/]+)\/?$/.test(location.pathname);
  const updates = useAppUpdates();
  const { view: dictionary } = useDictionaryStatus();
  const notice = !updates.online && !dictionary.checking && !dictionary.localReady
    ? '请联网完成首次初始化，下载离线词典后即可离线查词。'
    : updates.pending && !updates.deferred && location.pathname !== '/settings'
      ? '有新版本。完成手头操作后，可在设置中更新。'
      : null;

  useEffect(() => {
    if (typeof window.scrollTo === 'function') {
      window.scrollTo(0, 0);
    }
  }, [location.pathname]);

  return (
    <div className={styles.shell}>
      {!focused && <TabBar visibleOnMobile={isTopLevel} />}
      <main data-focus-mode={focused || undefined} className={[focused ? styles.focus : styles.main, isTopLevel ? styles.withTabBar : ''].filter(Boolean).join(' ')}>
        {notice && <p className={styles.notice} role="status">{notice}</p>}
        <Outlet />
      </main>
    </div>
  );
}

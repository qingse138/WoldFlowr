import { useEffect } from 'react';
import { Link, Outlet, useLocation } from 'react-router';
import { useAppUpdates } from '../hooks/useAppUpdates';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { TabBar } from './TabBar';
import styles from './AppLayout.module.css';

const TOP_LEVEL_PATHS = new Set(['/', '/books', '/spelling', '/statistics']);

export function AppLayout() {
  const location = useLocation();
  const isTopLevel = TOP_LEVEL_PATHS.has(location.pathname);
  const focused = /^\/(study(?:\/[^/]+)?|(?:spelling|consolidation)\/[^/]+)\/?$/.test(location.pathname);
  const updates = useAppUpdates();
  const { view: dictionary } = useDictionaryStatus();
  const offlineInitNotice = !updates.online && !dictionary.checking && !dictionary.localReady;
  const updateNotice = !offlineInitNotice && updates.pending && !updates.deferred && location.pathname !== '/settings';

  useEffect(() => {
    if (typeof window.scrollTo === 'function') {
      window.scrollTo(0, 0);
    }
  }, [location.pathname]);

  return (
    <div className={styles.shell}>
      {!focused && <TabBar visibleOnMobile={isTopLevel} />}
      <main data-focus-mode={focused || undefined} className={[focused ? styles.focus : styles.main, isTopLevel ? styles.withTabBar : ''].filter(Boolean).join(' ')}>
        {offlineInitNotice && (
          <p className={styles.notice} role="status">
            请联网完成首次初始化，下载离线词典后即可离线查词。
          </p>
        )}
        {updateNotice && (
          <p className={styles.notice} role="status">
            <span>有新版本。完成手头操作后，可在设置中更新。</span>
            {!focused && (
              <Link to="/settings?panel=about" className={styles.noticeLink}>
                前往更新设置
              </Link>
            )}
          </p>
        )}
        <Outlet />
      </main>
    </div>
  );
}

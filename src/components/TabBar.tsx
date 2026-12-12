import { NavLink, useLocation } from 'react-router';
import { Icon, type IconName } from './Icon';
import { spellingFromHome, spellingPath, type SpellingSetupLocation } from './spelling-ui';
import styles from './TabBar.module.css';

interface TabItem {
  to: string;
  label: string;
  icon: IconName;
  end?: boolean;
}

const TABS: readonly TabItem[] = [
  { to: '/', label: '首页', icon: 'home', end: true },
  { to: '/books', label: '单词本', icon: 'book' },
  { to: spellingPath, label: '拼写', icon: 'edit' },
  { to: '/statistics', label: '统计', icon: 'clock' },
  { to: '/settings', label: '设置', icon: 'gear' },
];

export function TabBar({ visibleOnMobile }: { visibleOnMobile: boolean }) {
  const { pathname, state } = useLocation();
  const inSpellingRound = pathname.startsWith(`${spellingPath}/`);
  const spellingState: SpellingSetupLocation | undefined = inSpellingRound
    ? { entry: (state as SpellingSetupLocation | null)?.entry }
    : pathname === '/' ? spellingFromHome : undefined;
  return (
    <nav
      aria-label="主导航"
      className={[styles.nav, visibleOnMobile ? '' : styles.hiddenMobile].filter(Boolean).join(' ')}
    >
      <div className={styles.brand}>
        <span className={styles.brandMark} aria-hidden="true">
          W
        </span>
        <span className={styles.brandName}>WordFlow</span>
      </div>
      <div className={styles.list}>
        {TABS.map((tab) => (
          <NavLink
            key={tab.to}
            to={tab.to}
            state={tab.to === spellingPath ? spellingState : undefined}
            replace={tab.to === spellingPath && inSpellingRound}
            onClick={event => { if (tab.to === spellingPath && pathname === spellingPath) event.preventDefault(); }}
            end={tab.end}
            className={({ isActive }) =>
              [styles.item, isActive ? styles.itemActive : ''].filter(Boolean).join(' ')
            }
          >
            <Icon name={tab.icon} size={22} />
            <span>{tab.label}</span>
          </NavLink>
        ))}
      </div>
    </nav>
  );
}

import { NavLink } from 'react-router';
import { Icon, type IconName } from './Icon';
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
  { to: '/settings', label: '设置', icon: 'gear' },
];

export function TabBar({ visibleOnMobile }: { visibleOnMobile: boolean }) {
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

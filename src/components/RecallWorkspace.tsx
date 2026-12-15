import { useRef, useState, type ReactNode } from 'react';
import { ResponsivePanel } from './ResponsivePanel';
import { Button } from './Button';
import { getWordSpelling } from '../lib/word-identity';
import type { WordId } from '../types';
import styles from './StudyPractice.module.css';

export function RecallWorkspace({ answered, current, children, onExit, total }: {
  answered: WordId[];
  current: WordId;
  total: number;
  children: ReactNode;
  onExit: () => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const prior = [...new Set(answered)].reverse();
  function close() {
    setOpen(false);
  }
  return <div className={styles.workspace}>
    <div className={styles.lesson}>
      <header className={styles.lessonHeader}>
        <Button variant="plain" compact aria-label="返回首页" onClick={onExit}>‹ 退出</Button>
        <span>已答 {answered.length} / {total}</span>
        <button ref={trigger} className={styles.toggle} onClick={() => open ? close() : setOpen(true)}
          aria-expanded={open}>{open ? '收起词表' : '词表'}</button>
      </header>
      {children}
    </div>
    {open && <>
      <div data-panel-scrim="" className={styles.scrim} onClick={close} />
      <ResponsivePanel className={styles.roundList} label="本轮词表" trigger={trigger} onClose={close}>
        <div className={styles.progressTop}><h2>本轮词表</h2>
          <Button variant="plain" compact onClick={close}>关闭</Button>
        </div>
        <h3>当前</h3><strong>{getWordSpelling(current)}</strong>
        <h3>已答过的词 · {prior.length}</h3>
        <ul>{prior.map(id => <li key={id}>{getWordSpelling(id)}</li>)}</ul>
      </ResponsivePanel>
    </>}
  </div>;
}

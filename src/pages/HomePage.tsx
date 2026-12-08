import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { DictionaryStatusCard } from '../components/DictionaryStatusCard';
import { EmptyState } from '../components/EmptyState';
import {
  bookImportPath,
  bookPath,
  describeError,
  formatCount,
} from '../components/format';
import { Icon } from '../components/Icon';
import { InlineMessage } from '../components/InlineMessage';
import { Sheet } from '../components/Sheet';
import { TextField } from '../components/TextField';
import { useToast } from '../components/Toast';
import { WordbookPicker } from '../components/WordbookPicker';
import { useWordbooks } from '../hooks/useWordbooks';
import {
  createWordbook,
  getWordbookStats,
  type WordbookStats,
} from '../services/wordbooks';
import styles from './HomePage.module.css';

export function HomePage() {
  const navigate = useNavigate();
  const { books, active, loading, error: booksError, refresh, selectActive } = useWordbooks();
  const { showToast } = useToast();

  const [stats, setStats] = useState<WordbookStats | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);

  const activeId = active?.id ?? null;

  useEffect(() => {
    if (!activeId) {
      setStats(null);
      setStatsError(null);
      return;
    }

    let alive = true;
    void getWordbookStats(activeId).then(
      (result) => {
        if (alive) {
          setStats(result);
          setStatsError(null);
        }
      },
      (err: unknown) => {
        if (alive) {
          setStats(null);
          setStatsError(describeError(err));
        }
      },
    );

    return () => {
      alive = false;
    };
  }, [activeId, books]);

  const handleCreateFirstBook = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      setCreateError('请输入单词本名称');
      return;
    }
    if (creating || creatingRef.current) {
      return;
    }
    creatingRef.current = true;
    setCreating(true);
    setCreateError(null);
    try {
      const created = await createWordbook(trimmed);
      await refresh();
      setNewName('');
      setCreateOpen(false);
      showToast(`已创建「${created.name}」`);
    } catch (err: unknown) {
      setCreateError(describeError(err));
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  };

  return (
    <div className={styles.page}>
      <header className={styles.topBar}>
        {active ? (
          <>
            <span className={styles.topCaption}>当前单词本</span>
            <button
              type="button"
              className={styles.bookSwitcher}
              aria-label={`切换当前单词本：${active.name}`}
              onClick={() => setPickerOpen(true)}
            >
              <span className={styles.bookSwitcherName}>{active.name}</span>
              <Icon name="chevronDown" size={20} className={styles.bookSwitcherIcon} />
            </button>
          </>
        ) : (
          <h1 className={styles.brandTitle}>WordFlow</h1>
        )}
      </header>

      <button
        type="button"
        className={styles.searchTrigger}
        onClick={() => void navigate('/search')}
      >
        <Icon name="search" size={20} className={styles.searchIcon} />
        <span>查单词</span>
      </button>

      {Boolean(booksError) && (
        <InlineMessage tone="error">{describeError(booksError)}</InlineMessage>
      )}

      {!loading && active && (
        <Card variant="hero" className={styles.heroCard}>
          <div className={styles.heroTop}>
            <span className={styles.heroName}>{active.name}</span>
          </div>

          <div>
            <div className={styles.heroCountWrap}>
              <span className={styles.heroCount}>
                {stats ? formatCount(stats.total) : '…'}
              </span>
              <span className={styles.heroUnit}>个单词</span>
            </div>
            {stats && (
              <p className={styles.heroStats}>
                已学习 {formatCount(stats.learned)} · 未学习 {formatCount(stats.unlearned)}
              </p>
            )}
            {statsError && <p className={styles.heroStats}>{statsError}</p>}
          </div>

          <div className={styles.heroActions}>
            <button
              type="button"
              className={`${styles.heroBtn} ${styles.heroBtnPrimary}`}
              onClick={() => void navigate(bookPath(active.id))}
            >
              查看单词
            </button>
            <button
              type="button"
              className={`${styles.heroBtn} ${styles.heroBtnGhost}`}
              onClick={() => void navigate(bookImportPath(active.id))}
            >
              导入单词
            </button>
          </div>
        </Card>
      )}

      {!loading && !active && (
        <EmptyState
          icon="book"
          title="还没有单词本"
          description="创建你的第一个单词本，即可导入考研词表或在查词时收集单词。"
          actions={
            <Button onClick={() => setCreateOpen(true)}>新建单词本</Button>
          }
        />
      )}

      <DictionaryStatusCard />

      <WordbookPicker
        open={pickerOpen}
        title="切换当前单词本"
        selectedId={active?.id}
        onSelect={async (book) => {
          await selectActive(book.id);
          showToast(`已切换为「${book.name}」`);
        }}
        onClose={() => setPickerOpen(false)}
        footerAction={
          <Button
            variant="secondary"
            fullWidth
            onClick={() => {
              setPickerOpen(false);
              void navigate('/books');
            }}
          >
            管理单词本
          </Button>
        }
      />

      <Sheet
        open={createOpen}
        title="新建单词本"
        onClose={() => {
          if (!creating) {
            setCreateOpen(false);
            setCreateError(null);
          }
        }}
      >
        <form
          className={styles.createForm}
          onSubmit={(event) => void handleCreateFirstBook(event)}
        >
          <TextField
            label="单词本名称"
            placeholder="例如：考研核心词"
            value={newName}
            onChange={(event) => {
              setNewName(event.target.value);
              if (createError) setCreateError(null);
            }}
            error={createError ?? undefined}
            autoFocus
            disabled={creating}
          />
          <Button type="submit" fullWidth busy={creating} disabled={!newName.trim()}>
            创建单词本
          </Button>
        </form>
      </Sheet>
    </div>
  );
}

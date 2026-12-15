import { useEffect, useMemo, useRef, useState } from 'react';
import { getWordbookStats, type WordbookStats } from '../services/wordbooks';
import type { Wordbook, WordbookId } from '../types';
import { Button } from './Button';
import { formatCount } from './format';
import { Icon } from './Icon';
import { SearchField } from './SearchField';
import { Sheet } from './Sheet';
import { Tag } from './Tag';
import styles from './WordbookBrowserSheet.module.css';

const SEARCH_THRESHOLD = 5;
const STATS_BATCH_SIZE = 8;

type BookStatState =
  | { status: 'loading' }
  | { status: 'ready'; stats: WordbookStats }
  | { status: 'error' };

export function WordbookBrowserSheet({
  open,
  books,
  activeId,
  browsingId,
  onSelectBook,
  onCreateNew,
  onClose,
}: {
  open: boolean;
  books: readonly Wordbook[];
  activeId: WordbookId | null;
  browsingId: WordbookId | null;
  onSelectBook: (book: Wordbook) => void;
  onCreateNew: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [statsMap, setStatsMap] = useState<Record<WordbookId, BookStatState>>({});
  const [retryTick, setRetryTick] = useState(0);
  const firstOptionRef = useRef<HTMLButtonElement>(null);
  const loadSeqRef = useRef(0);

  const showSearch = books.length >= SEARCH_THRESHOLD;
  const effectiveQuery = showSearch ? query.trim() : '';

  useEffect(() => {
    if (!showSearch && query !== '') {
      setQuery('');
    }
  }, [showSearch, query]);

  useEffect(() => {
    const seq = ++loadSeqRef.current;
    if (!open) {
      setQuery('');
      return;
    }
    if (books.length === 0) {
      setStatsMap({});
      return;
    }

    let alive = true;
    const targetIds = new Set(books.map((book) => book.id));
    setStatsMap((previous) => {
      const initial: Record<WordbookId, BookStatState> = {};
      for (const book of books) {
        const existing = previous[book.id];
        initial[book.id] = existing?.status === 'ready' ? existing : { status: 'loading' };
      }
      return initial;
    });

    const loadStats = async () => {
      for (let i = 0; i < books.length; i += STATS_BATCH_SIZE) {
        if (!alive || seq !== loadSeqRef.current) return;
        const batch = books.slice(i, i + STATS_BATCH_SIZE);
        await Promise.all(
          batch.map(async (book) => {
            let entry: BookStatState;
            try {
              const stats = await getWordbookStats(book.id);
              entry = { status: 'ready', stats };
            } catch {
              entry = { status: 'error' };
            }
            if (!alive || seq !== loadSeqRef.current) return;
            setStatsMap((previous) => {
              const next: Record<WordbookId, BookStatState> = {};
              for (const [id, value] of Object.entries(previous)) {
                if (targetIds.has(id)) {
                  next[id] = value;
                }
              }
              if (targetIds.has(book.id)) {
                next[book.id] = entry;
              }
              return next;
            });
          }),
        );
      }
    };

    void loadStats();
    return () => {
      alive = false;
    };
  }, [open, books, retryTick]);

  const filteredBooks = useMemo(() => {
    if (!effectiveQuery) return books;
    const lower = effectiveQuery.toLowerCase();
    return books.filter((book) => book.name.toLowerCase().includes(lower));
  }, [books, effectiveQuery]);

  const hasStatsError = useMemo(
    () => books.some((book) => statsMap[book.id]?.status === 'error'),
    [books, statsMap],
  );

  return (
    <Sheet
      open={open}
      title="选择浏览单词本"
      initialFocus={showSearch ? undefined : firstOptionRef}
      onClose={onClose}
    >
      <div className={styles.body}>
        <p className={styles.hint}>
          切换浏览词本仅查看词表，不会改变首页和学习中的当前学习词本。
        </p>

        {showSearch && (
          <div className={styles.searchWrap}>
            <SearchField
              value={query}
              onChange={setQuery}
              placeholder="搜索单词本名称"
              aria-label="搜索单词本"
            />
            {effectiveQuery && (
              <p className={styles.searchCount} role="status">
                共找到 {formatCount(filteredBooks.length)} / {formatCount(books.length)} 本
              </p>
            )}
          </div>
        )}

        {hasStatsError && (
          <div className={styles.errorBanner} role="alert">
            <span>部分单词本进度读取失败，仍可直接切换浏览。</span>
            <Button
              variant="plain"
              compact
              onClick={() => setRetryTick((tick) => tick + 1)}
            >
              重新读取进度
            </Button>
          </div>
        )}

        {books.length === 0 ? (
          <div className={styles.empty}>
            <p>还没有单词本，请先新建单词本。</p>
          </div>
        ) : filteredBooks.length > 0 ? (
          <div className={styles.list} role="listbox" aria-label="浏览单词本列表">
            {filteredBooks.map((book, index) => {
              const isActive = activeId === book.id;
              const isBrowsing = browsingId === book.id;
              const state = statsMap[book.id];
              return (
                <button
                  key={book.id}
                  ref={index === 0 ? firstOptionRef : undefined}
                  type="button"
                  role="option"
                  aria-selected={isBrowsing}
                  className={[styles.item, isBrowsing ? styles.itemSelected : '']
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => {
                    onSelectBook(book);
                    onClose();
                  }}
                >
                  <span className={styles.itemMain}>
                    <span className={styles.titleRow}>
                      <span className={styles.name}>{book.name}</span>
                      {isActive && <Tag tone="primary">当前学习本</Tag>}
                      {isBrowsing && <Tag>正在浏览</Tag>}
                    </span>
                    {state?.status === 'ready' ? (
                      <span className={styles.meta}>
                        共 {formatCount(state.stats.total)} 词 · 背诵{' '}
                        {formatCount(state.stats.learned)} / {formatCount(state.stats.total)} · 拼写{' '}
                        {formatCount(state.stats.practiced)} / {formatCount(state.stats.total)}
                      </span>
                    ) : state?.status === 'error' ? (
                      <span className={styles.metaError}>进度读取失败</span>
                    ) : (
                      <span className={styles.meta}>正在读取进度…</span>
                    )}
                  </span>
                  {isBrowsing && <Icon name="check" size={18} className={styles.check} />}
                </button>
              );
            })}
          </div>
        ) : (
          <div className={styles.empty}>
            <p>没有匹配「{effectiveQuery}」的单词本</p>
            <Button variant="secondary" compact onClick={() => setQuery('')}>
              清空搜索
            </Button>
          </div>
        )}

        <div className={styles.footer}>
          <Button
            variant="secondary"
            fullWidth
            onClick={() => {
              onClose();
              onCreateNew();
            }}
          >
            <Icon name="plus" size={16} />
            新建单词本
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

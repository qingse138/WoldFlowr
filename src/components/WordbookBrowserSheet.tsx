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
  const [statsMap, setStatsMap] = useState<Record<WordbookId, WordbookStats>>({});
  const firstOptionRef = useRef<HTMLButtonElement>(null);

  const showSearch = books.length >= SEARCH_THRESHOLD;

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    if (books.length === 0) {
      setStatsMap({});
      return;
    }

    let alive = true;
    const loadStats = async () => {
      const next: Record<WordbookId, WordbookStats> = {};
      for (let i = 0; i < books.length; i += STATS_BATCH_SIZE) {
        if (!alive) return;
        const batch = books.slice(i, i + STATS_BATCH_SIZE);
        const results = await Promise.all(
          batch.map(async (book) => {
            try {
              const stat = await getWordbookStats(book.id);
              return [book.id, stat] as const;
            } catch {
              return null;
            }
          }),
        );
        if (!alive) return;
        for (const entry of results) {
          if (entry) {
            next[entry[0]] = entry[1];
          }
        }
        setStatsMap({ ...next });
      }
    };

    void loadStats();
    return () => {
      alive = false;
    };
  }, [open, books]);

  const trimmedQuery = query.trim();
  const filteredBooks = useMemo(() => {
    if (!trimmedQuery) return books;
    const lower = trimmedQuery.toLowerCase();
    return books.filter((book) => book.name.toLowerCase().includes(lower));
  }, [books, trimmedQuery]);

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
            {trimmedQuery && (
              <p className={styles.searchCount} role="status">
                共找到 {formatCount(filteredBooks.length)} / {formatCount(books.length)} 本
              </p>
            )}
          </div>
        )}

        {filteredBooks.length > 0 ? (
          <div className={styles.list} role="listbox" aria-label="浏览单词本列表">
            {filteredBooks.map((book, index) => {
              const isActive = activeId === book.id;
              const isBrowsing = browsingId === book.id;
              const stat = statsMap[book.id];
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
                    <span className={styles.meta}>
                      {stat
                        ? `共 ${formatCount(stat.total)} 词 · 背诵 ${formatCount(stat.learned)} / ${formatCount(stat.total)} · 拼写 ${formatCount(stat.practiced)} / ${formatCount(stat.total)}`
                        : '正在读取进度…'}
                    </span>
                  </span>
                  {isBrowsing && <Icon name="check" size={18} className={styles.check} />}
                </button>
              );
            })}
          </div>
        ) : (
          <div className={styles.empty}>
            <p>没有匹配「{trimmedQuery}」的单词本</p>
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

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useWordbooks } from '../hooks/useWordbooks';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { trackAppWrite } from '../lib/app-writes';
import type { DataGeneration } from '../services/data-generation';
import { createWordbook } from '../services/wordbooks';
import type { Wordbook, WordbookId } from '../types';
import { Button } from './Button';
import { describeError } from './format';
import { Icon } from './Icon';
import { SearchField } from './SearchField';
import { Sheet } from './Sheet';
import { Tag } from './Tag';
import { TextField } from './TextField';
import styles from './WordbookPicker.module.css';

const SEARCH_THRESHOLD = 5;

export function WordbookPicker({
  open,
  title,
  subtitle,
  selectedId,
  excludeId,
  emptyHint = '还没有可选的单词本，请在下方新建。',
  allowCreate = true,
  footerAction,
  onCreated,
  onSelect,
  onClose,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  selectedId?: WordbookId | null;
  excludeId?: WordbookId;
  emptyHint?: string;
  allowCreate?: boolean;
  footerAction?: ReactNode;
  /** Optional owner of post-commit refresh, selection and recovery (import only). */
  onCreated?: (book: Wordbook, generation: DataGeneration) => Promise<void>;
  onSelect: (book: Wordbook) => void | Promise<void>;
  onClose: () => void;
}) {
  const generation = useDataGeneration();
  const { books, active, refresh } = useWordbooks();
  const [searchQuery, setSearchQuery] = useState('');
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const [selectingId, setSelectingId] = useState<WordbookId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const firstOption = useRef<HTMLButtonElement>(null);
  const busyRef = useRef(false);
  const aliveRef = useRef(true);

  const busy = Boolean(selectingId) || creating;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (open) {
      void refresh();
    } else {
      setSearchQuery('');
      setError(null);
    }
  }, [open, refresh]);

  const visibleBooks = useMemo(
    () => (excludeId ? books.filter((book) => book.id !== excludeId) : books),
    [books, excludeId],
  );
  const showSearch = visibleBooks.length >= SEARCH_THRESHOLD;
  const effectiveSearch = showSearch ? searchQuery.trim() : '';

  useEffect(() => {
    if (!showSearch && searchQuery !== '') {
      setSearchQuery('');
    }
  }, [showSearch, searchQuery]);

  const filteredBooks = useMemo(() => {
    if (!effectiveSearch) return visibleBooks;
    const lower = effectiveSearch.toLowerCase();
    return visibleBooks.filter((book) => book.name.toLowerCase().includes(lower));
  }, [visibleBooks, effectiveSearch]);

  const handleClose = () => {
    if (busy || busyRef.current) {
      return;
    }
    onClose();
  };

  const handleSelect = trackAppWrite(async (book: Wordbook) => {
    if (selectingId || creating || busyRef.current) {
      return;
    }
    busyRef.current = true;
    setSelectingId(book.id);
    setError(null);
    try {
      await onSelect(book);
      if (aliveRef.current) {
        onClose();
      }
    } catch (err: unknown) {
      if (aliveRef.current) {
        setError(describeError(err));
      }
    } finally {
      busyRef.current = false;
      if (aliveRef.current) {
        setSelectingId(null);
      }
    }
  });

  const handleCreate = trackAppWrite(async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      setError('请输入单词本名称');
      return;
    }
    if (creating || selectingId || busyRef.current) {
      return;
    }
    busyRef.current = true;
    setCreating(true);
    setError(null);
    try {
      const created = await createWordbook(trimmed, generation);
      if (onCreated) {
        if (aliveRef.current) setNewName('');
        await onCreated(created, generation);
        return;
      }
      await refresh();
      if (aliveRef.current) {
        setNewName('');
      }
      await onSelect(created);
      if (aliveRef.current) {
        onClose();
      }
    } catch (err: unknown) {
      if (aliveRef.current) {
        setError(describeError(err));
      }
    } finally {
      busyRef.current = false;
      if (aliveRef.current) {
        setCreating(false);
      }
    }
  });

  return (
    <Sheet
      initialFocus={showSearch ? undefined : firstOption}
      open={open}
      title={title}
      busy={busy}
      onClose={handleClose}
    >
      {subtitle && <p className={styles.subtitle}>{subtitle}</p>}

      {showSearch && (
        <SearchField
          value={searchQuery}
          onChange={(next) => {
            if (!busy) setSearchQuery(next);
          }}
          placeholder="搜索目标单词本"
          aria-label="搜索单词本"
        />
      )}

      {filteredBooks.length > 0 ? (
        <div className={styles.list} role="listbox" aria-label={title}>
          {filteredBooks.map((book, index) => {
            const isActive = active?.id === book.id;
            const isSelected = selectedId === book.id;
            return (
              <button
                key={book.id}
                ref={index === 0 ? firstOption : undefined}
                type="button"
                role="option"
                aria-selected={isSelected}
                disabled={busy}
                className={styles.item}
                onClick={() => void handleSelect(book)}
              >
                <span className={styles.itemMain}>
                  <span className={styles.name}>{book.name}</span>
                  {isActive && <Tag tone="primary">当前</Tag>}
                </span>
                {isSelected && <Icon name="check" size={18} className={styles.check} />}
              </button>
            );
          })}
        </div>
      ) : visibleBooks.length > 0 && effectiveSearch ? (
        <div className={styles.empty}>
          <p>没有匹配「{effectiveSearch}」的单词本</p>
          <Button
            variant="secondary"
            compact
            disabled={busy}
            onClick={() => setSearchQuery('')}
          >
            清空搜索
          </Button>
        </div>
      ) : (
        <div className={styles.empty}>{emptyHint}</div>
      )}

      {allowCreate && (
        <form className={styles.createSection} onSubmit={(event) => void handleCreate(event)}>
          <div className={styles.createRow}>
            <TextField
              label="新建单词本"
              placeholder="输入单词本名称，如 考研核心"
              value={newName}
              onChange={(event) => {
                setNewName(event.target.value);
                if (error) setError(null);
              }}
              disabled={busy}
              className={styles.createInput}
            />
            <Button type="submit" busy={creating} disabled={!newName.trim() || busy}>
              创建
            </Button>
          </div>
          {error && (
            <p role="alert" style={{ color: 'var(--danger)', fontSize: 'var(--text-caption)' }}>
              {error}
            </p>
          )}
        </form>
      )}

      {!allowCreate && error && (
        <p role="alert" style={{ color: 'var(--danger)', fontSize: 'var(--text-caption)' }}>
          {error}
        </p>
      )}

      {footerAction && <div className={styles.footer}>{footerAction}</div>}
    </Sheet>
  );
}

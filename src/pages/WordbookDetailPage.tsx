import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EmptyState } from '../components/EmptyState';
import {
  bookImportPath,
  briefTranslation,
  describeError,
  formatCount,
  wordPath,
} from '../components/format';
import { Icon } from '../components/Icon';
import { IconButton } from '../components/IconButton';
import { InlineMessage } from '../components/InlineMessage';
import { ListRow } from '../components/ListGroup';
import { NavBar } from '../components/NavBar';
import { SearchField } from '../components/SearchField';
import { Sheet } from '../components/Sheet';
import { Spinner } from '../components/Spinner';
import { Tag } from '../components/Tag';
import { TextField } from '../components/TextField';
import { useToast } from '../components/Toast';
import { WordbookPicker } from '../components/WordbookPicker';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { useWordbooks } from '../hooks/useWordbooks';
import {
  copyWordbook,
  copyWordbookWords,
  deleteWordbook,
  getWordbook,
  getWordbookStats,
  listWordbookWords,
  moveWordbookWords,
  removeWordbookWords,
  renameWordbook,
  WordbookError,
  type WordbookStats,
  type WordbookWordItem,
} from '../services/wordbooks';
import type { Wordbook, WordId } from '../types';
import styles from './WordbookDetailPage.module.css';

const PAGE_SIZE = 50;
const SEARCH_BATCH_SIZE = 500;
const MAX_SEARCH_DISPLAY = 200;

function isUnmatchedItem(item: WordbookWordItem): boolean {
  if (item.detail.dictionary) return false;
  if (briefTranslation(item.detail)) return false;
  if (item.detail.custom?.definition?.trim()) return false;
  return true;
}

export function WordbookDetailPage() {
  const { bookId } = useParams();
  return <WordbookDetail key={bookId} bookId={bookId} />;
}

function WordbookDetail({ bookId }: { bookId: string | undefined }) {
  const navigate = useNavigate();
  const { view } = useDictionaryStatus();
  const { active, refresh, selectActive } = useWordbooks();
  const { showToast } = useToast();

  const [book, setBook] = useState<Wordbook | null>(null);
  const [stats, setStats] = useState<WordbookStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [items, setItems] = useState<WordbookWordItem[]>([]);
  const [totalItems, setTotalItems] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearch = useDebouncedValue(searchQuery, 250);
  const trimmedSearch = searchQuery.trim() === '' ? '' : debouncedSearch.trim();
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchMatches, setSearchMatches] = useState<WordbookWordItem[]>([]);
  const [searchMatchTotal, setSearchMatchTotal] = useState(0);
  const searchSeqRef = useRef(0);

  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<WordId>>(new Set());

  const [menuOpen, setMenuOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [copyingBook, setCopyingBook] = useState(false);
  const [deleteBookOpen, setDeleteBookOpen] = useState(false);
  const [deletingBook, setDeletingBook] = useState(false);

  const [transferMode, setTransferMode] = useState<'copy' | 'move' | null>(null);
  const [pendingMoveTarget, setPendingMoveTarget] = useState<Wordbook | null>(null);
  const [removeConfirmOpen, setRemoveConfirmOpen] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);

  const loadSeqRef = useRef(0);
  const moreSeqRef = useRef(0);
  const loadingMoreLockRef = useRef<symbol | null>(null);
  const refreshingRef = useRef(false);
  const renamingRef = useRef(false);
  const copyingBookRef = useRef(false);
  const deletingBookRef = useRef(false);
  const batchBusyRef = useRef(false);
  const aliveRef = useRef(true);
  const activeVersionRef = useRef<string | null>(view.activeVersion);
  activeVersionRef.current = view.activeVersion;
  const loadedVersionRef = useRef<{ bookId: string; version: string | null } | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const loadBookAndPage = useCallback(async (id: string) => {
    const seq = ++loadSeqRef.current;
    moreSeqRef.current += 1;
    loadingMoreLockRef.current = null;
    setLoadingMore(false);
    setLoading(true);
    setNotFound(false);
    setError(null);
    try {
      const found = await getWordbook(id);
      if (!aliveRef.current || seq !== loadSeqRef.current) return;
      if (!found) {
        setBook(null);
        setNotFound(true);
        setLoading(false);
        return;
      }
      const versionAtFetch = activeVersionRef.current;
      const [bookStats, firstPage] = await Promise.all([
        getWordbookStats(id),
        listWordbookWords(id, { offset: 0, limit: PAGE_SIZE }),
      ]);
      if (!aliveRef.current || seq !== loadSeqRef.current) return;
      loadedVersionRef.current = { bookId: id, version: versionAtFetch };
      setBook(found);
      setStats(bookStats);
      setItems(firstPage.items);
      setTotalItems(firstPage.total);
      setLoading(false);
    } catch (err: unknown) {
      if (!aliveRef.current || seq !== loadSeqRef.current) return;
      if (err instanceof WordbookError && err.code === 'wordbook-not-found') {
        setBook(null);
        setNotFound(true);
      } else {
        setError(describeError(err));
      }
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!bookId) {
      setNotFound(true);
      setLoading(false);
      return;
    }
    void loadBookAndPage(bookId);
  }, [bookId, loadBookAndPage]);

  // Refresh the loaded prefix before allowing another page to be appended.
  useEffect(() => {
    if (
      !bookId ||
      !book ||
      book.id !== bookId ||
      loading ||
      loadingMore ||
      loadingMoreLockRef.current !== null ||
      batchBusy ||
      deletingBook
    ) {
      setRefreshing(false);
      return;
    }
    const last = loadedVersionRef.current;
    if (!last || last.bookId !== bookId || last.version === view.activeVersion) {
      setRefreshing(false);
      return;
    }

    const seq = ++loadSeqRef.current;
    refreshingRef.current = true;
    setRefreshing(true);
    let active = true;
    const targetBookId = bookId;
    const targetVersion = view.activeVersion;
    const desiredCount = Math.max(PAGE_SIZE, items.length);

    const runSilentRefresh = async () => {
      const reloaded: WordbookWordItem[] = [];
      let total = 0;
      let offset = 0;
      while (offset < desiredCount) {
        const batchLimit = Math.min(SEARCH_BATCH_SIZE, desiredCount - offset);
        const page = await listWordbookWords(targetBookId, { offset, limit: batchLimit });
        if (!active || seq !== loadSeqRef.current) {
          return;
        }
        total = page.total;
        reloaded.push(...page.items);
        offset += page.items.length;
        if (page.items.length === 0 || offset >= total) {
          break;
        }
      }
      if (!active || seq !== loadSeqRef.current) {
        return;
      }
      loadedVersionRef.current = { bookId: targetBookId, version: targetVersion };
      setItems(reloaded);
      setTotalItems(total);
    };

    void runSilentRefresh()
      .catch(() => {
        // Keep the loaded page available if a background refresh fails.
      })
      .finally(() => {
        if (active) {
          refreshingRef.current = false;
          setRefreshing(false);
        }
      });

    return () => {
      active = false;
      refreshingRef.current = false;
    };
  }, [
    bookId,
    book,
    view.activeVersion,
    loading,
    loadingMore,
    batchBusy,
    deletingBook,
    items.length,
  ]);

  useEffect(() => {
    const seq = ++searchSeqRef.current;
    if (!bookId || !trimmedSearch || !book || loading) {
      setSearchLoading(false);
      setSearchMatches([]);
      setSearchMatchTotal(0);
      return;
    }

    const qLower = trimmedSearch.toLowerCase();
    setSearchLoading(true);

    const runSearch = async () => {
      const matched: WordbookWordItem[] = [];
      let offset = 0;
      let total = 0;
      do {
        const page = await listWordbookWords(bookId, {
          offset,
          limit: SEARCH_BATCH_SIZE,
        });
        if (!aliveRef.current || seq !== searchSeqRef.current) return;
        total = page.total;
        for (const item of page.items) {
          const wordMatch = item.detail.word.toLowerCase().includes(qLower);
          const transMatch = briefTranslation(item.detail).toLowerCase().includes(qLower);
          if (wordMatch || transMatch) {
            matched.push(item);
          }
        }
        offset += page.items.length;
        if (page.items.length === 0) break;
      } while (offset < total);

      if (!aliveRef.current || seq !== searchSeqRef.current) return;
      setSearchMatchTotal(matched.length);
      setSearchMatches(matched.slice(0, MAX_SEARCH_DISPLAY));
      setSearchLoading(false);
    };

    void runSearch().catch((err: unknown) => {
      if (!aliveRef.current || seq !== searchSeqRef.current) return;
      setError(describeError(err));
      setSearchLoading(false);
    });
  }, [bookId, book, loading, trimmedSearch, view.activeVersion]);

  const handleLoadMore = async () => {
    if (
      !bookId ||
      !book ||
      book.id !== bookId ||
      loadingMore ||
      refreshingRef.current ||
      loadingMoreLockRef.current !== null ||
      items.length >= totalItems
    ) {
      return;
    }

    const targetBookId = bookId;
    const expectedLoadSeq = loadSeqRef.current;
    const moreSeq = ++moreSeqRef.current;
    const token = Symbol('load-more');
    loadingMoreLockRef.current = token;
    setLoadingMore(true);
    const offset = items.length;

    try {
      const next = await listWordbookWords(targetBookId, {
        offset,
        limit: PAGE_SIZE,
      });
      if (
        !aliveRef.current ||
        loadSeqRef.current !== expectedLoadSeq ||
        moreSeqRef.current !== moreSeq
      ) {
        return;
      }
      setItems((prev) => {
        const seen = new Set(prev.map((entry) => entry.detail.wordId));
        const uniqueNext = next.items.filter((entry) => !seen.has(entry.detail.wordId));
        return [...prev, ...uniqueNext];
      });
      setTotalItems(next.total);
    } catch (err: unknown) {
      if (
        aliveRef.current &&
        loadSeqRef.current === expectedLoadSeq &&
        moreSeqRef.current === moreSeq
      ) {
        showToast(describeError(err));
      }
    } finally {
      if (loadingMoreLockRef.current === token) {
        loadingMoreLockRef.current = null;
      }
      if (
        aliveRef.current &&
        loadSeqRef.current === expectedLoadSeq &&
        moreSeqRef.current === moreSeq
      ) {
        setLoadingMore(false);
      }
    }
  };

  const handleSetActive = async () => {
    if (!book) return;
    setMenuOpen(false);
    try {
      await selectActive(book.id);
      showToast(`已将「${book.name}」设为当前单词本`);
    } catch (err: unknown) {
      showToast(describeError(err));
    }
  };

  const handleRenameSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!book || renaming || renamingRef.current) return;
    const trimmed = renameValue.trim();
    if (!trimmed) {
      setRenameError('请输入单词本名称');
      return;
    }
    renamingRef.current = true;
    setRenaming(true);
    setRenameError(null);
    const targetBookId = book.id;
    try {
      const updated = await renameWordbook(targetBookId, trimmed);
      await refresh();
      if (!aliveRef.current) return;
      setBook(updated);
      setRenameOpen(false);
      showToast('已重命名单词本');
    } catch (err: unknown) {
      if (aliveRef.current) {
        setRenameError(describeError(err));
      }
    } finally {
      renamingRef.current = false;
      if (aliveRef.current) {
        setRenaming(false);
      }
    }
  };

  const handleCopyBook = async () => {
    if (!book || copyingBook || copyingBookRef.current) return;
    copyingBookRef.current = true;
    setCopyingBook(true);
    setMenuOpen(false);
    try {
      const copied = await copyWordbook(book.id);
      await refresh();
      if (aliveRef.current) {
        showToast(`已复制为「${copied.name}」`);
      }
    } catch (err: unknown) {
      if (aliveRef.current) {
        showToast(describeError(err));
      }
    } finally {
      copyingBookRef.current = false;
      if (aliveRef.current) {
        setCopyingBook(false);
      }
    }
  };

  const handleDeleteBook = async () => {
    if (!book || deletingBook || deletingBookRef.current) return;
    deletingBookRef.current = true;
    setDeletingBook(true);
    const targetBookName = book.name;
    try {
      await deleteWordbook(book.id);
      await refresh();
      if (!aliveRef.current) return;
      setDeleteBookOpen(false);
      showToast(`已删除「${targetBookName}」`);
      void navigate('/books', { replace: true });
    } catch (err: unknown) {
      if (aliveRef.current) {
        showToast(describeError(err));
        setDeleteBookOpen(false);
      }
    } finally {
      deletingBookRef.current = false;
      if (aliveRef.current) {
        setDeletingBook(false);
      }
    }
  };

  const visibleItems = trimmedSearch ? searchMatches : items;

  const toggleItem = (wordId: WordId) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(wordId)) {
        next.delete(wordId);
      } else {
        next.add(wordId);
      }
      return next;
    });
  };

  const allVisibleSelected =
    visibleItems.length > 0 &&
    visibleItems.every((item) => selectedIds.has(item.detail.wordId));

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(visibleItems.map((item) => item.detail.wordId)));
    }
  };

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedIds(new Set());
  };

  const handleTransferTargetPicked = async (destination: Wordbook) => {
    if (!book || selectedIds.size === 0 || batchBusy || batchBusyRef.current) return;

    if (transferMode === 'move') {
      setPendingMoveTarget(destination);
      return;
    }

    if (transferMode === 'copy') {
      batchBusyRef.current = true;
      setBatchBusy(true);
      const sourceBookId = book.id;
      try {
        const res = await copyWordbookWords(sourceBookId, destination.id, [...selectedIds]);
        if (aliveRef.current) {
          showToast(
            res.alreadyInDestination > 0
              ? `已复制 ${res.added} 个，${res.alreadyInDestination} 个已存在`
              : `已复制 ${res.added} 个单词到「${destination.name}」`,
          );
        }
        if (aliveRef.current) {
          exitSelectMode();
          await Promise.all([loadBookAndPage(sourceBookId), refresh()]);
        } else {
          await refresh();
        }
      } catch (err: unknown) {
        if (aliveRef.current) {
          showToast(describeError(err));
        }
      } finally {
        batchBusyRef.current = false;
        if (aliveRef.current) {
          setBatchBusy(false);
        }
      }
    }
  };

  const handleConfirmMove = async () => {
    if (!book || !pendingMoveTarget || selectedIds.size === 0 || batchBusy || batchBusyRef.current) {
      return;
    }
    batchBusyRef.current = true;
    setBatchBusy(true);
    const sourceBookId = book.id;
    const destBook = pendingMoveTarget;
    try {
      const res = await moveWordbookWords(sourceBookId, destBook.id, [...selectedIds]);
      const parts = [`已移动 ${res.added} 个到「${destBook.name}」`];
      if (res.alreadyInDestination > 0) {
        parts.push(`${res.alreadyInDestination} 个目标本已存在`);
      }
      parts.push(`已从本单词本移出 ${res.removed} 个`);
      if (aliveRef.current) {
        showToast(parts.join('，'));
      }
      if (aliveRef.current) {
        setPendingMoveTarget(null);
        exitSelectMode();
        await Promise.all([loadBookAndPage(sourceBookId), refresh()]);
      } else {
        await refresh();
      }
    } catch (err: unknown) {
      if (aliveRef.current) {
        showToast(describeError(err));
        setPendingMoveTarget(null);
      }
    } finally {
      batchBusyRef.current = false;
      if (aliveRef.current) {
        setBatchBusy(false);
      }
    }
  };

  const handleConfirmRemove = async () => {
    if (!book || selectedIds.size === 0 || batchBusy || batchBusyRef.current) return;
    batchBusyRef.current = true;
    setBatchBusy(true);
    const sourceBookId = book.id;
    const sourceBookName = book.name;
    try {
      const res = await removeWordbookWords(sourceBookId, [...selectedIds]);
      if (aliveRef.current) {
        showToast(`已从「${sourceBookName}」移出 ${res.removed} 个单词`);
      }
      if (aliveRef.current) {
        setRemoveConfirmOpen(false);
        exitSelectMode();
        await Promise.all([loadBookAndPage(sourceBookId), refresh()]);
      } else {
        await refresh();
      }
    } catch (err: unknown) {
      if (aliveRef.current) {
        showToast(describeError(err));
        setRemoveConfirmOpen(false);
      }
    } finally {
      batchBusyRef.current = false;
      if (aliveRef.current) {
        setBatchBusy(false);
      }
    }
  };

  if (loading) {
    return (
      <>
        <NavBar title="单词本" fallbackPath="/books" />
        <div className={styles.page}>
          <div className={styles.loadingWrap}>
            <Spinner size={20} />
            <span>正在加载单词本…</span>
          </div>
        </div>
      </>
    );
  }

  if (notFound || !book) {
    return (
      <>
        <NavBar title="单词本" fallbackPath="/books" />
        <div className={styles.page}>
          <EmptyState
            icon="book"
            title="单词本不存在"
            description="该单词本可能已被删除。"
            actions={
              <Button variant="secondary" onClick={() => void navigate('/books', { replace: true })}>
                返回单词本列表
              </Button>
            }
          />
        </div>
      </>
    );
  }

  const isCurrentActive = active?.id === book.id;

  return (
    <>
      <NavBar
        title={book.name}
        fallbackPath="/books"
        trailing={
          <IconButton
            icon="more"
            aria-label="单词本更多操作"
            onClick={() => setMenuOpen(true)}
          />
        }
      />

      <div className={styles.page}>
        {error && <InlineMessage tone="error">{error}</InlineMessage>}

        {stats && (
          <Card>
            <div className={styles.statsGrid}>
              <div className={styles.statBox}>
                <span className={styles.statValue}>{formatCount(stats.total)}</span>
                <span className={styles.statLabel}>全部单词</span>
              </div>
              <div className={styles.statBox}>
                <span className={styles.statValue}>{formatCount(stats.learned)}</span>
                <span className={styles.statLabel}>已学习</span>
              </div>
              <div className={styles.statBox}>
                <span className={styles.statValue}>{formatCount(stats.unlearned)}</span>
                <span className={styles.statLabel}>未学习</span>
              </div>
            </div>
          </Card>
        )}

        {totalItems > 0 && (
          <div className={styles.actionRow}>
            <Button
              fullWidth
              onClick={() => void navigate(bookImportPath(book.id))}
            >
              导入单词
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                if (selectMode) {
                  exitSelectMode();
                } else {
                  setSelectMode(true);
                }
              }}
            >
              {selectMode ? '完成' : '选择'}
            </Button>
          </div>
        )}

        {totalItems > 0 && (
          <SearchField
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder="在本单词本中搜索单词或释义"
            aria-label="搜索单词本成员"
          />
        )}

        {selectMode && (
          <div className={styles.selectHeader}>
            <span className={styles.selectCount}>已选 {selectedIds.size}</span>
            <div className={styles.selectHeaderBtns}>
              <Button variant="plain" compact onClick={toggleSelectAllVisible}>
                {allVisibleSelected ? '取消全选' : '全选已显示'}
              </Button>
              <Button variant="plain" compact onClick={exitSelectMode}>
                取消
              </Button>
            </div>
          </div>
        )}

        {trimmedSearch && !searchLoading && (
          <p className={styles.searchSummary}>
            共匹配 {formatCount(searchMatchTotal)} 条
            {searchMatchTotal > MAX_SEARCH_DISPLAY ? `（仅显示前 ${MAX_SEARCH_DISPLAY} 条）` : ''}
          </p>
        )}

        {totalItems === 0 ? (
          <EmptyState
            icon="book"
            title="这个单词本还没有单词"
            description="可以批量导入词表，或在查词时把单词加入本单词本。"
            actions={
              <>
                <Button onClick={() => void navigate(bookImportPath(book.id))}>
                  导入单词
                </Button>
                <Button variant="secondary" onClick={() => void navigate('/search')}>
                  去查词
                </Button>
              </>
            }
          />
        ) : searchLoading ? (
          <div className={styles.loadingWrap}>
            <Spinner size={18} />
            <span>正在筛选…</span>
          </div>
        ) : visibleItems.length === 0 ? (
          <EmptyState
            icon="search"
            title="没有匹配的单词"
            description="尝试更换关键词或清空搜索。"
          />
        ) : (
          <div className={styles.listCard}>
            {visibleItems.map((item) => {
              const id = item.detail.wordId;
              const checked = selectedIds.has(id);
              const brief = briefTranslation(item.detail);
              const unmatched = isUnmatchedItem(item);

              return (
                <button
                  key={id}
                  type="button"
                  role={selectMode ? 'checkbox' : undefined}
                  aria-checked={selectMode ? checked : undefined}
                  className={styles.memberRow}
                  onClick={() => {
                    if (selectMode) {
                      toggleItem(id);
                    } else {
                      void navigate(wordPath(id));
                    }
                  }}
                >
                  {selectMode && (
                    <span
                      className={[styles.checkbox, checked ? styles.checkboxChecked : '']
                        .filter(Boolean)
                        .join(' ')}
                      aria-hidden="true"
                    >
                      {checked && <Icon name="check" size={14} />}
                    </span>
                  )}
                  <span className={styles.memberMain}>
                    <span className={styles.memberTop}>
                      <span className={styles.word}>{item.detail.word}</span>
                      {unmatched && <Tag tone="warning">未匹配</Tag>}
                    </span>
                    {brief && <span className={styles.translation}>{brief}</span>}
                  </span>
                  {!selectMode && (
                    <Icon name="chevronRight" size={18} className={styles.chevron} />
                  )}
                </button>
              );
            })}
          </div>
        )}

        {!trimmedSearch && items.length < totalItems && (
          <div className={styles.loadMoreWrap}>
            <Button
              variant="secondary"
              busy={loadingMore || refreshing}
              onClick={() => void handleLoadMore()}
            >
              加载更多（已显示 {formatCount(items.length)} / {formatCount(totalItems)}）
            </Button>
          </div>
        )}

        {selectMode && (
          <div className={styles.stickyBar} role="toolbar" aria-label="批量成员操作">
            <Button
              variant="secondary"
              compact
              disabled={selectedIds.size === 0 || batchBusy}
              onClick={() => setTransferMode('copy')}
            >
              复制到…
            </Button>
            <Button
              variant="secondary"
              compact
              disabled={selectedIds.size === 0 || batchBusy}
              onClick={() => setTransferMode('move')}
            >
              移动到…
            </Button>
            <Button
              variant="dangerTint"
              compact
              disabled={selectedIds.size === 0 || batchBusy}
              onClick={() => setRemoveConfirmOpen(true)}
            >
              移出
            </Button>
          </div>
        )}
      </div>

      <Sheet open={menuOpen} title={book.name} onClose={() => setMenuOpen(false)}>
        <div className={styles.menuList}>
          {!isCurrentActive && (
            <ListRow
              title="设为当前单词本"
              leading={<Icon name="check" size={18} />}
              onClick={() => void handleSetActive()}
            />
          )}
          <ListRow
            title="重命名"
            leading={<Icon name="edit" size={18} />}
            onClick={() => {
              setMenuOpen(false);
              setRenameValue(book.name);
              setRenameError(null);
              setRenameOpen(true);
            }}
          />
          <ListRow
            title="复制单词本"
            leading={<Icon name="copy" size={18} />}
            disabled={copyingBook}
            onClick={() => void handleCopyBook()}
          />
          <ListRow
            title="导入单词"
            leading={<Icon name="file" size={18} />}
            onClick={() => {
              setMenuOpen(false);
              void navigate(bookImportPath(book.id));
            }}
          />
          <ListRow
            title="删除单词本"
            danger
            leading={<Icon name="trash" size={18} />}
            onClick={() => {
              setMenuOpen(false);
              setDeleteBookOpen(true);
            }}
          />
        </div>
      </Sheet>

      <Sheet
        open={renameOpen}
        title="重命名单词本"
        onClose={() => {
          if (!renaming) {
            setRenameOpen(false);
            setRenameError(null);
          }
        }}
      >
        <form className={styles.renameForm} onSubmit={(e) => void handleRenameSubmit(e)}>
          <TextField
            label="新名称"
            value={renameValue}
            onChange={(e) => {
              setRenameValue(e.target.value);
              if (renameError) setRenameError(null);
            }}
            error={renameError ?? undefined}
            autoFocus
            disabled={renaming}
          />
          <Button type="submit" fullWidth busy={renaming} disabled={!renameValue.trim()}>
            保存名称
          </Button>
        </form>
      </Sheet>

      <WordbookPicker
        open={transferMode !== null}
        title={transferMode === 'move' ? '移动到其他单词本' : '复制到其他单词本'}
        excludeId={book.id}
        emptyHint="需要另一个单词本才能操作，可在下方直接新建。"
        onSelect={handleTransferTargetPicked}
        onClose={() => setTransferMode(null)}
      />

      <ConfirmDialog
        open={pendingMoveTarget !== null}
        title="移动单词"
        description={
          pendingMoveTarget
            ? `将所选 ${selectedIds.size} 个单词移动到「${pendingMoveTarget.name}」？将从「${book.name}」移出，学习记录、笔记和其他单词本不受影响。`
            : ''
        }
        confirmLabel="确认移动"
        busy={batchBusy}
        onConfirm={() => void handleConfirmMove()}
        onCancel={() => setPendingMoveTarget(null)}
      />

      <ConfirmDialog
        open={removeConfirmOpen}
        title={`从「${book.name}」移出 ${selectedIds.size} 个单词？`}
        description="仅移出当前单词本的成员关系。学习记录、笔记、自定义词条和其他单词本不受影响。"
        confirmLabel="移出"
        danger
        busy={batchBusy}
        onConfirm={() => void handleConfirmRemove()}
        onCancel={() => setRemoveConfirmOpen(false)}
      />

      <ConfirmDialog
        open={deleteBookOpen}
        title={`删除「${book.name}」？`}
        description={`将移除其中 ${formatCount(stats?.total ?? totalItems)} 个单词的成员关系。单词的学习记录、笔记和自定义词条都会保留，其他单词本不受影响。此操作无法撤销。`}
        confirmLabel="删除单词本"
        danger
        busy={deletingBook}
        onConfirm={() => void handleDeleteBook()}
        onCancel={() => setDeleteBookOpen(false)}
      />
    </>
  );
}

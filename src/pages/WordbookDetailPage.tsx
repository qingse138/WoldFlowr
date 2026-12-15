import { useDataGeneration } from '../hooks/useDataGeneration';
import { trackAppWrite } from '../lib/app-writes';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { Button } from '../components/Button';
import { ResponsivePanel } from '../components/ResponsivePanel';
import { useStudyRefresh } from '../hooks/useStudyRefresh';
import { getDataGeneration } from '../services/data-generation';
import { WordDetail } from './WordDetailPage';
import { ProgressBar } from '../components/ProgressBar';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EmptyState } from '../components/EmptyState';
import {
  bookImportPath,
  describeError,
  formatCount,
  isWordId,
  formatShortDate,
  spellingStatusLabel,
  studyPath,
} from '../components/format';
import { Icon } from '../components/Icon';
import { IconButton } from '../components/IconButton';
import { InlineMessage } from '../components/InlineMessage';
import { ListRow } from '../components/ListGroup';
import { NavBar } from '../components/NavBar';
import { SearchField } from '../components/SearchField';
import { Sheet } from '../components/Sheet';
import { Spinner } from '../components/Spinner';
import { spellingPath, type SpellingSetupLocation } from '../components/spelling-ui';
import { Tag } from '../components/Tag';
import { TextField } from '../components/TextField';
import { useToast } from '../components/Toast';
import { WordbookPicker } from '../components/WordbookPicker';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { useWordbooks } from '../hooks/useWordbooks';
import { getWordSpelling } from '../lib/word-identity';
import {
  listLearningWords,
  type LearningWordFilter,
  type LearningWordListItem,
  type LearningWordListPage,
  type LearningWordSort,
} from '../services/learning-word-list';
import { RecallError } from '../services/recall-queue';
import {
  previewRecallReset,
  RecallResetError,
  resetWordRecall,
  type RecallResetPreview,
} from '../services/recall-reset';
import {
  startRecallSession,
  startSelectedRecallSession,
} from '../services/recall-sessions';
import {
  copyWordbook,
  copyWordbookWords,
  deleteWordbook,
  getWordbook,
  getWordbookStats,
  moveWordbookWords,
  removeWordbookWords,
  renameWordbook,
  WordbookError,
  type WordbookStats,
} from '../services/wordbooks';
import type { Wordbook, WordId } from '../types';
import styles from './WordbookDetailPage.module.css';

const PAGE_SIZE = 50;
const REFRESH_BATCH_SIZE = 500;
const NO_SELECTION: ReadonlySet<WordId> = new Set();
type SelectedStudyAction = 'selected' | 'early' | 'spelling';

const selectedStudyLabels: Record<SelectedStudyAction, string> = {
  selected: '开始指定词学习',
  early: '开始提前复习',
  spelling: '打开所选单词的拼写设置',
};

interface WordListQuery {
  bookId: string;
  search: string;
  filter: LearningWordFilter;
  sort: LearningWordSort;
  direction: 'asc' | 'desc';
}

type WordListResult = { query: WordListQuery } & (
  | { page: LearningWordListPage; error?: never }
  | { page?: never; error: string }
);

function readListPage({ bookId, ...options }: WordListQuery, offset: number, limit: number) {
  return listLearningWords(bookId, { ...options, offset, limit });
}

async function readListPrefix(query: WordListQuery, count: number, isCurrent: () => boolean) {
  const first = await readListPage(query, 0, Math.min(count, REFRESH_BATCH_SIZE));
  if (first.items.length >= Math.min(count, first.total)) return first;

  const items = [...first.items];
  const seen = new Set(items.map((item) => item.wordId));
  while (isCurrent() && items.length > 0 && items.length < Math.min(count, first.total)) {
    const offset = items.length - 1;
    const next = await readListPage(query, offset, Math.min(count - offset, REFRESH_BATCH_SIZE));
    const [boundary, ...added] = next.items;
    if (next.total !== first.total || boundary?.wordId !== items[offset].wordId ||
        added.length === 0 || added.some((item) => seen.has(item.wordId))) {
      // The result changed between transactions. Start again with one fresh page.
      return isCurrent() ? readListPage(query, 0, PAGE_SIZE) : first;
    }
    for (const item of added) seen.add(item.wordId);
    items.push(...added);
  }
  return { total: first.total, items };
}

const FILTER_OPTIONS: ReadonlyArray<{ value: LearningWordFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'learned', label: '已学习' },
  { value: 'unlearned', label: '未学习' },
  { value: 'due', label: '待复习' },
  { value: 'mastered', label: '已熟练' },
  { value: 'unpracticed', label: '未拼写' },
  { value: 'practiced', label: '已拼写' },
  { value: 'spellingIncorrect', label: '拼写错误' },
];

const SORT_OPTIONS: ReadonlyArray<{ value: LearningWordSort; label: string }> = [
  { value: 'importOrder', label: '导入顺序' },
  { value: 'alphabetical', label: '字母顺序' },
  { value: 'learnedAt', label: '学习时间' },
  { value: 'dueAt', label: '下次复习时间' },
  { value: 'familiarity', label: '熟练程度' },
];

const VALID_FILTERS = new Set<string>(FILTER_OPTIONS.map((opt) => opt.value));

function parseFilterParam(raw: string | null): LearningWordFilter {
  if (raw && VALID_FILTERS.has(raw)) {
    return raw as LearningWordFilter;
  }
  return 'all';
}

function recallStatusTag(status: LearningWordListItem['recallStatus']) {
  switch (status) {
    case 'unlearned':
      return <Tag>未学习</Tag>;
    case 'learning':
      return <Tag tone="primary">学习中</Tag>;
    case 'mastered':
      return <Tag tone="primary">复习阶段</Tag>;
  }
}

function MemberDetail({ bookId, wordId, onClose }: { bookId: string; wordId: WordId; onClose: () => void }) {
  const generation = useDataGeneration();
  const { refresh } = useWordbooks();
  const [status, setStatus] = useState<'loading' | 'valid' | 'invalid' | 'error'>('loading');
  const revision = useRef(0);
  useEffect(() => () => { revision.current++; }, []);
  const verify = useCallback(async () => {
    const id = ++revision.current;
    void refresh();
    try {
      // This existing read-only preview checks the exact (book, word) key, even
      // for unlearned words. Only consume missing, never retain a reset intent.
      const { missing } = await previewRecallReset(bookId, [wordId]);
      const matches = !missing.length && await getDataGeneration() === generation;
      if (revision.current === id) setStatus(matches ? 'valid' : 'invalid');
    } catch (error) {
      if (revision.current === id) setStatus(error instanceof WordbookError && error.code === 'wordbook-not-found'
        ? 'invalid' : 'error');
    }
  }, [bookId, wordId, generation, refresh]);
  useStudyRefresh(verify);
  if (status === 'valid') return <WordDetail validWordId={wordId} onClose={onClose} />;
  return <>
    <NavBar title="词条详情" onBack={onClose} />
    <div className={styles.page}>
      {status === 'loading' ? <p role="status">正在核对词本成员…</p> :
        status === 'invalid' ? <p role="alert">来源词本或成员已失效，请返回词表重新选择。</p> :
          <><p role="alert">无法核对词本成员。</p><Button onClick={() => void verify()}>重新读取</Button></>}
    </div>
  </>;
}

export function WordbookDetailPage() {
  const { bookId } = useParams();
  return <WordbookDetail key={bookId} bookId={bookId} />;
}

export function WordbookDetail({ bookId, embedded = false }: { bookId: string | undefined; embedded?: boolean }) {
  const generation = useDataGeneration();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { state } = useLocation();
  const detailTrigger = useRef<HTMLButtonElement>(null);
  const source = searchParams.get('book');
  const selectedWord = (embedded ? source === bookId : !source || source === bookId)
    ? searchParams.get('word') ?? undefined : undefined;
  const detailId = isWordId(selectedWord) ? selectedWord : null;
  function showDetail(id: WordId) {
    const params = new URLSearchParams(searchParams);
    if (embedded && bookId) params.set('book', bookId);
    params.set('word', id);
    setSearchParams(params, { replace: !!detailId, state: { fromList: !detailId || state?.fromList } });
  }
  function closeDetail() {
    if (state?.fromList) { void navigate(-1); return; }
    const params = new URLSearchParams(searchParams);
    params.delete('word');
    setSearchParams(params, { replace: true });
  }
  const { view } = useDictionaryStatus();
  const { books, active, refresh, selectActive } = useWordbooks();
  const { showToast } = useToast();

  const [book, setBook] = useState<Wordbook | null>(null);
  const [stats, setStats] = useState<WordbookStats | null>(null);
  const [loadingBook, setLoadingBook] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [listResult, setListResult] = useState<WordListResult | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearch = useDebouncedValue(searchQuery, 200);
  const trimmedSearch = searchQuery.trim();
  const searchPending = trimmedSearch !== '' && trimmedSearch !== debouncedSearch.trim();
  const filter = parseFilterParam(searchParams.get('filter'));
  const [sort, setSort] = useState<LearningWordSort>('importOrder');
  const [direction, setDirection] = useState<'asc' | 'desc'>('asc');
  const query = useMemo<WordListQuery | null>(
    () => bookId ? { bookId, search: trimmedSearch, filter, sort, direction } : null,
    [bookId, trimmedSearch, filter, sort, direction],
  );
  const queryRef = useRef(query);
  queryRef.current = query;

  const currentResult = listResult?.query === query ? listResult : null;
  const page = currentResult?.page;
  const items = page?.items ?? [];
  const totalItems = page?.total ?? 0;
  const listLoading = !currentResult;
  const hasPage = Boolean(page);
  const listReady = hasPage && !searchPending && !refreshing;

  const [selectMode, setSelectMode] = useState(false);
  const [selection, setSelection] = useState<{ query: WordListQuery; ids: ReadonlySet<WordId> } | null>(null);
  const selectedIds = selection?.query === query && page ? selection.ids : NO_SELECTION;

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

  const [pendingStudyAction, setPendingStudyAction] = useState<SelectedStudyAction | null>(
    null,
  );
  const [resetPreview, setResetPreview] = useState<RecallResetPreview | null>(null);
  const [resetNotice, setResetNotice] = useState<string | null>(null);
  const [resetBusy, setResetBusy] = useState(false);
  const hasSelection = selectedIds.size > 0;
  const canBatch = listReady && hasSelection && !batchBusy && !resetBusy;
  const resetTargetsVisible = resetPreview?.wordbookId === query?.bookId &&
    resetPreview?.wordIds.every((wordId) => selectedIds.has(wordId));

  const bookSeqRef = useRef(0);
  const loadSeqRef = useRef(0);
  const moreSeqRef = useRef(0);
  const loadingMoreLockRef = useRef<symbol | null>(null);
  const refreshingRef = useRef(false);
  const renamingRef = useRef(false);
  const copyingBookRef = useRef(false);
  const deletingBookRef = useRef(false);
  const batchBusyRef = useRef(false);
  const resetBusyRef = useRef(false);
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

  const clearSelection = useCallback(() => {
    setSelection(null);
    setTransferMode(null);
    setPendingMoveTarget(null);
    setRemoveConfirmOpen(false);
    setPendingStudyAction(null);
    setResetPreview(null);
    setResetNotice(null);
  }, []);

  useEffect(() => {
    clearSelection();
  }, [query, clearSelection]);

  const handleSelectFilter = (next: LearningWordFilter) => {
    if (next === filter) return;
    const params = new URLSearchParams(searchParams);
    if (next === 'all') {
      params.delete('filter');
    } else {
      params.set('filter', next);
    }
    setSearchParams(params, { replace: true, state });
  };

  const applyListPage = useCallback((target: WordListQuery, nextPage: LearningWordListPage) => {
    setListResult({ query: target, page: nextPage });
    setSelection((previous) => {
      if (previous?.query !== target) return previous;
      const ids = new Set(nextPage.items.filter(({ wordId }) => previous.ids.has(wordId)).map(({ wordId }) => wordId));
      return ids.size === previous.ids.size ? previous : { query: target, ids };
    });
  }, []);

  const applyListFailure = useCallback((target: WordListQuery, err: unknown) => {
    clearSelection();
    if (err instanceof WordbookError && err.code === 'wordbook-not-found') {
      setBook(null);
      setNotFound(true);
    } else {
      setListResult({ query: target, error: describeError(err) });
    }
  }, [clearSelection]);

  const loadBookMeta = useCallback(async (id: string) => {
    const seq = ++bookSeqRef.current;
    setLoadingBook(true);
    setNotFound(false);
    setError(null);
    try {
      const found = await getWordbook(id);
      if (!aliveRef.current || seq !== bookSeqRef.current) return null;
      if (!found) {
        setBook(null);
        setStats(null);
        setNotFound(true);
        setLoadingBook(false);
        return null;
      }
      const bookStats = await getWordbookStats(id);
      if (!aliveRef.current || seq !== bookSeqRef.current) return null;
      setBook(found);
      setStats(bookStats);
      setLoadingBook(false);
      return found;
    } catch (err: unknown) {
      if (!aliveRef.current || seq !== bookSeqRef.current) return null;
      if (err instanceof WordbookError && err.code === 'wordbook-not-found') {
        setBook(null);
        setStats(null);
        setNotFound(true);
      } else {
        setError(describeError(err));
      }
      setLoadingBook(false);
      return null;
    }
  }, []);

  const loadFirstPage = useCallback(
    async (target: WordListQuery) => {
      const seq = ++loadSeqRef.current;
      const isCurrent = () => aliveRef.current && seq === loadSeqRef.current && target === queryRef.current;
      moreSeqRef.current += 1;
      loadingMoreLockRef.current = null;
      setLoadingMore(false);
      setListResult(null);
      const versionAtFetch = activeVersionRef.current;
      try {
        const nextPage = await readListPage(target, 0, PAGE_SIZE);
        if (!isCurrent()) return;
        loadedVersionRef.current = { bookId: target.bookId, version: versionAtFetch };
        applyListPage(target, nextPage);
      } catch (err: unknown) {
        if (isCurrent()) applyListFailure(target, err);
      }
    },
    [applyListFailure, applyListPage],
  );

  useEffect(() => {
    if (!bookId) {
      setNotFound(true);
      setLoadingBook(false);
      return;
    }
    void loadBookMeta(bookId);
  }, [bookId, loadBookMeta]);

  useEffect(() => {
    if (!query || book?.id !== query.bookId || searchPending) {
      return;
    }
    void loadFirstPage(query);
  }, [query, book, searchPending, loadFirstPage]);

  // Silently refresh currently loaded rows when active dictionary version changes,
  // preserving selection and blocking load-more until refreshed.
  useEffect(() => {
    if (
      !query ||
      book?.id !== query.bookId ||
      loadingBook ||
      !hasPage ||
      loadingMore ||
      loadingMoreLockRef.current !== null ||
      batchBusy ||
      deletingBook ||
      resetBusy
    ) {
      setRefreshing(false);
      return;
    }
    const last = loadedVersionRef.current;
    if (!last || last.bookId !== query.bookId || last.version === view.activeVersion) {
      setRefreshing(false);
      return;
    }

    const seq = ++loadSeqRef.current;
    refreshingRef.current = true;
    setRefreshing(true);
    let activeEffect = true;
    const targetVersion = view.activeVersion;
    const desiredCount = Math.max(PAGE_SIZE, items.length);
    const isCurrent = () =>
      activeEffect && aliveRef.current && seq === loadSeqRef.current && query === queryRef.current;

    void readListPrefix(query, desiredCount, isCurrent)
      .then((nextPage) => {
        if (!isCurrent()) return;
        loadedVersionRef.current = { bookId: query.bookId, version: targetVersion };
        applyListPage(query, nextPage);
      })
      .catch((err: unknown) => {
        if (isCurrent()) applyListFailure(query, err);
      })
      .finally(() => {
        if (activeEffect) {
          refreshingRef.current = false;
          setRefreshing(false);
        }
      });

    return () => {
      activeEffect = false;
      refreshingRef.current = false;
    };
  }, [
    query,
    book,
    view.activeVersion,
    loadingBook,
    hasPage,
    loadingMore,
    batchBusy,
    deletingBook,
    resetBusy,
    items.length,
    applyListFailure,
    applyListPage,
  ]);

  const reloadBookAndCurrentList = useCallback(
    async (id: string) => {
      const target = queryRef.current;
      const [bookStats] = await Promise.all([
        getWordbookStats(id),
        target?.bookId === id ? loadFirstPage(target) : undefined,
      ]);
      if (aliveRef.current) {
        setStats(bookStats);
      }
    },
    [loadFirstPage],
  );

  const handleLoadMore = async () => {
    if (
      !query ||
      !listReady ||
      loadingMore ||
      batchBusyRef.current ||
      resetBusyRef.current ||
      refreshingRef.current ||
      loadingMoreLockRef.current !== null ||
      items.length === 0 ||
      items.length >= totalItems
    ) {
      return;
    }

    const expectedLoadSeq = loadSeqRef.current;
    const moreSeq = ++moreSeqRef.current;
    const isCurrent = () => aliveRef.current && query === queryRef.current &&
      loadSeqRef.current === expectedLoadSeq && moreSeqRef.current === moreSeq;
    const token = Symbol('load-more');
    loadingMoreLockRef.current = token;
    setLoadingMore(true);
    const offset = items.length;

    try {
      let nextPage: LearningWordListPage;
      if (query.filter === 'due') {
        // New arrivals may be ordered before the old offset as time advances.
        nextPage = await readListPrefix(query, items.length + PAGE_SIZE, isCurrent);
      } else {
        const next = await readListPage(query, offset, PAGE_SIZE);
        if (!isCurrent()) return;
        const seen = new Set(items.map((item) => item.wordId));
        nextPage = next.total !== totalItems || next.items.length === 0 ||
          next.items.some((item) => seen.has(item.wordId))
          ? await readListPrefix(query, items.length + PAGE_SIZE, isCurrent)
          : { total: next.total, items: [...items, ...next.items] };
      }
      if (isCurrent()) applyListPage(query, nextPage);
    } catch (err: unknown) {
      if (isCurrent()) applyListFailure(query, err);
    } finally {
      if (loadingMoreLockRef.current === token) {
        loadingMoreLockRef.current = null;
      }
      if (isCurrent()) {
        setLoadingMore(false);
      }
    }
  };

  const handleSetActive = trackAppWrite(async () => {
    if (!book) return;
    setMenuOpen(false);
    try {
      await selectActive(book.id);
      showToast(`已将「${book.name}」设为当前单词本`);
    } catch (err: unknown) {
      showToast(describeError(err));
    }
  });

  const handleRenameSubmit = trackAppWrite(async (event: FormEvent) => {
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
      const updated = await renameWordbook(targetBookId, trimmed, generation);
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
  });

  const handleCopyBook = trackAppWrite(async () => {
    if (!book || copyingBook || copyingBookRef.current) return;
    copyingBookRef.current = true;
    setCopyingBook(true);
    setMenuOpen(false);
    try {
      const copied = await copyWordbook(book.id, undefined, generation);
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
  });

  const handleDeleteBook = trackAppWrite(async () => {
    if (!book || deletingBook || deletingBookRef.current) return;
    deletingBookRef.current = true;
    setDeletingBook(true);
    const targetBookName = book.name;
    try {
      await deleteWordbook(book.id, generation);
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
  });

  const toggleItem = (wordId: WordId) => {
    if (!query || !listReady || batchBusy || resetBusy) return;
    setSelection((previous) => {
      const ids = new Set(previous?.query === query ? previous.ids : NO_SELECTION);
      if (ids.has(wordId)) {
        ids.delete(wordId);
      } else {
        ids.add(wordId);
      }
      return { query, ids };
    });
  };

  const allVisibleSelected =
    items.length > 0 && items.every((item) => selectedIds.has(item.wordId));

  const toggleSelectAllVisible = () => {
    if (!query || !listReady || batchBusy || resetBusy) return;
    setSelection(allVisibleSelected ? null : { query, ids: new Set(items.map((item) => item.wordId)) });
  };

  const exitSelectMode = () => {
    setSelectMode(false);
    clearSelection();
  };

  const runStudyForSelection = trackAppWrite(async (mode: SelectedStudyAction, switchFirst: boolean) => {
    if (!book || !canBatch || batchBusyRef.current || resetBusyRef.current) return;
    batchBusyRef.current = true;
    setBatchBusy(true);
    const targetBookId = book.id;
    const ids = [...selectedIds];
    try {
      if (switchFirst) {
        await selectActive(targetBookId);
        if (!aliveRef.current || query !== queryRef.current) return;
      }
      if (mode === 'spelling') {
        const state: SpellingSetupLocation = { entry: { from: 'wordbook', wordbookId: targetBookId, generation, wordIds: ids } };
        setPendingStudyAction(null);
        exitSelectMode();
        void navigate(spellingPath, { state });
        return;
      }
      const session =
        mode === 'selected'
          ? await startSelectedRecallSession(targetBookId, ids, generation)
          : await startRecallSession(targetBookId, ids, generation);
      if (!aliveRef.current || query !== queryRef.current) return;
      setPendingStudyAction(null);
      if (!session) {
        showToast(
          mode === 'early'
            ? '所选单词中没有可提前复习的词（仅已学习且尚未到期的词可提前复习；未学或已到期词请用「学习所选」）'
            : '所选单词当前无可学习项',
        );
        return;
      }
      exitSelectMode();
      void navigate(studyPath(session.session.id));
    } catch (err: unknown) {
      if (!aliveRef.current || query !== queryRef.current) return;
      setPendingStudyAction(null);
      if (err instanceof RecallError && err.code === 'book-changed') {
        setPendingStudyAction(mode);
      } else {
        showToast(describeError(err));
      }
    } finally {
      batchBusyRef.current = false;
      if (aliveRef.current) {
        setBatchBusy(false);
      }
    }
  });

  const triggerStudyAction = (mode: SelectedStudyAction) => {
    if (!book || !canBatch || batchBusyRef.current || resetBusyRef.current) return;
    if (active?.id !== book.id) {
      setPendingStudyAction(mode);
      return;
    }
    void runStudyForSelection(mode, false);
  };

  const handleOpenResetPreview = async () => {
    if (!book || !canBatch || batchBusyRef.current || resetBusyRef.current) return;
    batchBusyRef.current = true;
    setBatchBusy(true);
    const targetBookId = book.id;
    const ids = [...selectedIds];
    try {
      const preview = await previewRecallReset(targetBookId, ids);
      if (!aliveRef.current || query !== queryRef.current) return;
      if (preview.affected.length === 0) {
        showToast(
          preview.unchanged > 0
            ? `所选 ${preview.unchanged} 个单词均未产生背诵记录，无需重置`
            : '所选单词中没有可重置的背诵记录',
        );
        return;
      }
      setResetNotice(null);
      setResetPreview(preview);
    } catch (err: unknown) {
      if (aliveRef.current && query === queryRef.current) {
        showToast(describeError(err));
      }
    } finally {
      batchBusyRef.current = false;
      if (aliveRef.current) {
        setBatchBusy(false);
      }
    }
  };

  const handleConfirmReset = trackAppWrite(async () => {
    if (!resetPreview || !resetTargetsVisible || !canBatch || batchBusyRef.current || resetBusyRef.current) return;
    resetBusyRef.current = true;
    setResetBusy(true);
    setResetNotice(null);
    const targetBookId = resetPreview.wordbookId;
    const currentPreview = resetPreview;

    try {
      const result = await resetWordRecall({
        wordbookId: currentPreview.wordbookId,
        wordIds: currentPreview.wordIds,
        confirmation: currentPreview.confirmation,
        confirmed: true,
      }, generation);
      if (!aliveRef.current) return;
      if (query === queryRef.current) {
        setResetPreview(null);
        setResetNotice(null);
        exitSelectMode();
      }
      const summary =
        result.removedPending > 0
          ? `已重置 ${result.reset} 个单词的背诵状态，并移除 ${result.removedPending} 项会话待办`
          : `已重置 ${result.reset} 个单词的背诵状态`;
      showToast(summary);
      await Promise.all([reloadBookAndCurrentList(targetBookId), refresh()]);
    } catch (err: unknown) {
      if (!aliveRef.current || query !== queryRef.current) return;
      if (err instanceof RecallResetError && err.code === 'preview-changed') {
        try {
          const updatedPreview = await previewRecallReset(
            targetBookId,
            currentPreview.wordIds,
          );
          if (!aliveRef.current || query !== queryRef.current) return;
          if (updatedPreview.affected.length === 0) {
            setResetPreview(null);
            showToast('所选单词已无需重置，已刷新词表');
            await reloadBookAndCurrentList(targetBookId);
          } else {
            setResetPreview(updatedPreview);
            setResetNotice(
              '所选单词的学习状态、共享单词本或会话待办已发生变化，已重新读取最新影响范围，请核对后再次确认。',
            );
          }
        } catch (refreshErr: unknown) {
          if (aliveRef.current && query === queryRef.current) {
            setResetPreview(null);
            showToast(describeError(refreshErr));
          }
        }
      } else {
        setResetNotice(describeError(err));
      }
    } finally {
      resetBusyRef.current = false;
      if (aliveRef.current) {
        setResetBusy(false);
      }
    }
  });

  const handleTransferTargetPicked = trackAppWrite(async (destination: Wordbook) => {
    if (!book || !canBatch || batchBusyRef.current || resetBusyRef.current) return;

    if (transferMode === 'move') {
      setPendingMoveTarget(destination);
      return;
    }

    if (transferMode === 'copy') {
      batchBusyRef.current = true;
      setBatchBusy(true);
      const sourceBookId = book.id;
      try {
        const res = await copyWordbookWords(sourceBookId, destination.id, [...selectedIds], generation);
        if (aliveRef.current) {
          showToast(
            res.alreadyInDestination > 0
              ? `已复制 ${res.added} 个，${res.alreadyInDestination} 个已存在`
              : `已复制 ${res.added} 个单词到「${destination.name}」`,
          );
        }
        if (aliveRef.current) {
          if (query === queryRef.current) exitSelectMode();
          await Promise.all([reloadBookAndCurrentList(sourceBookId), refresh()]);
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
  });

  const handleConfirmMove = trackAppWrite(async () => {
    if (!book || !pendingMoveTarget || !canBatch || batchBusyRef.current || resetBusyRef.current) {
      return;
    }
    batchBusyRef.current = true;
    setBatchBusy(true);
    const sourceBookId = book.id;
    const destBook = pendingMoveTarget;
    try {
      const res = await moveWordbookWords(sourceBookId, destBook.id, [...selectedIds], generation);
      const parts = [`已移动 ${res.added} 个到「${destBook.name}」`];
      if (res.alreadyInDestination > 0) {
        parts.push(`${res.alreadyInDestination} 个目标本已存在`);
      }
      parts.push(`已从本单词本移出 ${res.removed} 个`);
      if (aliveRef.current) {
        showToast(parts.join('，'));
      }
      if (aliveRef.current) {
        if (query === queryRef.current) {
          setPendingMoveTarget(null);
          exitSelectMode();
        }
        await Promise.all([reloadBookAndCurrentList(sourceBookId), refresh()]);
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
  });

  const handleConfirmRemove = trackAppWrite(async () => {
    if (!book || !canBatch || batchBusyRef.current || resetBusyRef.current) return;
    batchBusyRef.current = true;
    setBatchBusy(true);
    const sourceBookId = book.id;
    const sourceBookName = book.name;
    try {
      const res = await removeWordbookWords(sourceBookId, [...selectedIds], generation);
      if (aliveRef.current) {
        showToast(`已从「${sourceBookName}」移出 ${res.removed} 个单词`);
      }
      if (aliveRef.current) {
        if (query === queryRef.current) {
          setRemoveConfirmOpen(false);
          exitSelectMode();
        }
        await Promise.all([reloadBookAndCurrentList(sourceBookId), refresh()]);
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
  });

  const bookNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of books) {
      map.set(b.id, b.name);
    }
    if (book) {
      map.set(book.id, book.name);
    }
    return map;
  }, [books, book]);

  const affectedOtherBooks = useMemo(() => {
    if (!resetPreview || !book) return [];
    const otherIds = new Set<string>();
    for (const row of resetPreview.affected) {
      for (const wbId of row.wordbookIds) {
        if (wbId !== book.id) {
          otherIds.add(wbId);
        }
      }
    }
    return [...otherIds].map((id) => bookNameById.get(id) ?? id);
  }, [resetPreview, book, bookNameById]);

  if (loadingBook) {
    return (
      <>
        {!embedded && <NavBar title="单词本" fallbackPath="/books" />}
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
        {!embedded && <NavBar title="单词本" fallbackPath="/books" />}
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
  const bookTotal = stats?.total ?? 0;
  const isFiltered = Boolean(trimmedSearch) || filter !== 'all';

  return (
    <>
      <div className={detailId ? styles.split : undefined}>
        <div className={embedded ? styles.embedded : styles.listPane}>
        {!embedded && <NavBar title={book.name} fallbackPath="/books"
          trailing={<IconButton icon="more" aria-label="单词本更多操作" onClick={() => setMenuOpen(true)} />} />}
      <div className={styles.page}>
        {error && <InlineMessage tone="error">{error}</InlineMessage>}
        <div>
          <div className={styles.summary}>
            {embedded ? (
              <>
                {(books.length > 1 || !isCurrentActive) && <strong className={styles.currentBook}>
                  {isCurrentActive ? book.name : '仅浏览 · ' + book.name}
                </strong>}
                {stats && <div className={styles.bookProgress}>
                  <ProgressBar value={stats.learned} max={stats.total || 1} label="学习进度" />
                </div>}
                <IconButton icon="more" aria-label="单词本更多操作" onClick={() => setMenuOpen(true)} />
              </>
            ) : (
              <>
                <strong>{isCurrentActive ? '当前学习词本' : '仅浏览'}</strong>
                {stats && <span>已学习 {formatCount(stats.learned)} / {formatCount(stats.total)} 词</span>}
              </>
            )}
          </div>
          {!embedded && stats && <ProgressBar value={stats.learned} max={stats.total || 1} label="学习进度" />}
        </div>

        {bookTotal > 0 && (
          <>
            <div className={styles.actionRow}>
              <Button
                variant="secondary"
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
                disabled={batchBusy || resetBusy}
              >
                {selectMode ? '完成' : '选择'}
              </Button>
            </div>

            <SearchField
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="在本单词本中搜索单词或释义"
              aria-label="搜索单词本成员"
            />

            <div className={styles.filterScroll} role="group" aria-label="词表状态筛选">
              {FILTER_OPTIONS.map((opt) => {
                const activeFilter = filter === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={activeFilter}
                    className={[
                      styles.filterChip,
                      activeFilter ? styles.filterChipActive : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    onClick={() => handleSelectFilter(opt.value)}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <div className={styles.sortRow}>
              <div className={styles.sortSelectWrap}>
                <label htmlFor="wordlist-sort-select" className={styles.sortLabel}>
                  排序
                </label>
                <select
                  id="wordlist-sort-select"
                  aria-label="排序方式"
                  className={styles.sortSelect}
                  value={sort}
                  onChange={(event) => setSort(event.target.value as LearningWordSort)}
                >
                  {SORT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                className={styles.directionBtn}
                aria-label={`切换排序方向：当前${direction === 'asc' ? '升序' : '降序'}`}
                onClick={() => setDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
              >
                {direction === 'asc' ? '升序 ↑' : '降序 ↓'}
              </button>
            </div>
          </>
        )}

        {selectMode && (
          <div className={styles.selectHeader}>
            <span className={styles.selectCount}>已选 {selectedIds.size}</span>
            <div className={styles.selectHeaderBtns}>
              <Button
                variant="plain"
                compact
                disabled={!listReady || items.length === 0 || batchBusy || resetBusy}
                onClick={toggleSelectAllVisible}
              >
                {allVisibleSelected ? '取消全选' : '全选已显示'}
              </Button>
              <Button variant="plain" compact disabled={batchBusy || resetBusy} onClick={exitSelectMode}>
                取消
              </Button>
            </div>
          </div>
        )}

        {bookTotal > 0 && isFiltered && page && (
          <p className={styles.searchSummary}>共匹配 {formatCount(totalItems)} 条</p>
        )}

        {bookTotal === 0 ? (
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
        ) : listLoading ? (
          <div className={styles.loadingWrap}>
            <Spinner size={18} />
            <span>正在加载词表…</span>
          </div>
        ) : currentResult?.error ? (
          <>
            <InlineMessage tone="error">{currentResult.error}</InlineMessage>
            <div className={styles.loadMoreWrap}>
              <Button variant="secondary" onClick={() => { if (query) void loadFirstPage(query); }}>
                重试加载词表
              </Button>
            </div>
          </>
        ) : items.length === 0 ? (
          <EmptyState
            icon="search"
            title="没有匹配的单词"
            description="尝试更换关键词、调整状态筛选或清空搜索。"
            actions={
              isFiltered ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setSearchQuery('');
                    handleSelectFilter('all');
                  }}
                >
                  重置筛选与搜索
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className={styles.listCard}>
            {items.map((item) => {
              const id = item.wordId;
              const checked = selectedIds.has(id);
              const unmatched = !item.translation;

              return (
                <button
                  key={id}
                  type="button"
                  role={selectMode ? 'checkbox' : undefined}
                  aria-checked={selectMode ? checked : undefined}
                  disabled={selectMode && (!listReady || batchBusy || resetBusy)}
                  className={styles.memberRow}
                  onClick={event => {
                    if (selectMode) {
                      toggleItem(id);
                    } else {
                      detailTrigger.current = event.currentTarget;
                      showDetail(id);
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
                      <span className={styles.word}>{item.word}</span>
                      {unmatched && <Tag tone="warning">未匹配</Tag>}
                    </span>
                    {item.translation && (
                      <span className={styles.translation}>{item.translation}</span>
                    )}
                    <span className={styles.metaRow}>
                      {recallStatusTag(item.recallStatus)}
                      {item.isDue && <Tag tone="warning">待复习</Tag>}
                      <Tag>{spellingStatusLabel(item.spellingStatus)}</Tag>
                      {item.nextReviewAt !== null && (
                        <span className={styles.dueText}>
                          下次复习 {formatShortDate(item.nextReviewAt)}
                        </span>
                      )}
                    </span>
                  </span>
                  {!selectMode && (
                    <Icon name="chevronRight" size={18} className={styles.chevron} />
                  )}
                </button>
              );
            })}
          </div>
        )}

        {bookTotal > 0 && page && items.length < totalItems && (
          <div className={styles.loadMoreWrap}>
            <Button
              variant="secondary"
              busy={loadingMore || refreshing}
              disabled={!listReady || batchBusy || resetBusy}
              onClick={() => void handleLoadMore()}
            >
              加载更多（已显示 {formatCount(items.length)} / {formatCount(totalItems)}）
            </Button>
          </div>
        )}

        {selectMode && (
          <div className={styles.stickyBar} role="toolbar" aria-label="批量成员操作">
            <Button
              compact
              disabled={!canBatch}
              onClick={() => triggerStudyAction('selected')}
            >
              学习所选
            </Button>
            <Button
              variant="secondary"
              compact
              disabled={!canBatch}
              onClick={() => triggerStudyAction('early')}
            >
              提前复习
            </Button>
            <Button variant="secondary" compact disabled={!canBatch} onClick={() => triggerStudyAction('spelling')}>
              拼写所选
            </Button>
            <Button
              variant="secondary"
              compact
              disabled={!canBatch}
              onClick={() => setTransferMode('copy')}
            >
              复制到…
            </Button>
            <Button
              variant="secondary"
              compact
              disabled={!canBatch}
              onClick={() => setTransferMode('move')}
            >
              移动到…
            </Button>
            <Button
              variant="dangerTint"
              compact
              disabled={!canBatch}
              onClick={() => void handleOpenResetPreview()}
            >
              重置背诵
            </Button>
            <Button
              variant="dangerTint"
              compact
              disabled={!canBatch}
              onClick={() => setRemoveConfirmOpen(true)}
            >
              移出
            </Button>
          </div>
        )}
      </div>

        </div>
        {detailId && <ResponsivePanel className={styles.detail} label="词条详情" key={detailId}
          trigger={detailTrigger} onClose={closeDetail}>
          <MemberDetail bookId={book.id} wordId={detailId} onClose={closeDetail} />
        </ResponsivePanel>}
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
          {bookTotal > 0 && (
            <ListRow
              title="选择单词提前复习"
              leading={<Icon name="clock" size={18} />}
              onClick={() => {
                setMenuOpen(false);
                setSelectMode(true);
                handleSelectFilter('learned');
                showToast('请勾选已学习且未到期的单词，再点击底部「提前复习」');
              }}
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

      <Sheet
        open={Boolean(resetTargetsVisible)}
        title="确认重置背诵状态"
        onClose={() => {
          if (!resetBusy) {
            setResetPreview(null);
            setResetNotice(null);
          }
        }}
      >
        {resetPreview && (
          <div className={styles.resetDialogBody}>
            {resetNotice && <InlineMessage tone="warning">{resetNotice}</InlineMessage>}

            <p className={styles.resetSummary}>
              将清除 <strong>{formatCount(resetPreview.affected.length)}</strong> 个单词的当前背诵进度与复习排程，恢复为未学习状态。
              {resetPreview.unchanged > 0
                ? `（另有 ${formatCount(resetPreview.unchanged)} 个未学习单词无需重置）`
                : ''}
            </p>

            <ul className={styles.resetWordList} aria-label="将重置的单词">
              {resetPreview.affected.map(({ wordId }) => (
                <li key={wordId}>{getWordSpelling(wordId)}</li>
              ))}
            </ul>

            {affectedOtherBooks.length > 0 ? (
              <InlineMessage tone="warning">
                共享单词本同步受影响：所选单词同时存在于「{affectedOtherBooks.join('」、「')}」，重置会同步清除这些单词本共享的背诵进度。
              </InlineMessage>
            ) : (
              <p className={styles.resetDetailLine}>
                受影响单词本：仅当前单词本「{book.name}」。
              </p>
            )}

            <p className={styles.resetDetailLine}>
              受影响的活跃会话待办：
              {resetPreview.pendingItems > 0
                ? `将从进行中的背诵会话移除 ${formatCount(resetPreview.pendingItems)} 项未评分待办。`
                : '0 项（不影响进行中的会话队列）。'}
            </p>

            {resetPreview.missing.length > 0 && (
              <p className={styles.resetDetailLine}>
                注：有 {formatCount(resetPreview.missing.length)} 个所选单词已不在当前单词本中，已自动跳过。
              </p>
            )}

            <InlineMessage tone="info">
              数据保留说明：历史评分流水、当日已完成统计、拼写状态与拼写记录、个人笔记及自定义释义均完整保留。
            </InlineMessage>

            <div className={styles.resetActions}>
              <Button
                variant="danger"
                fullWidth
                busy={resetBusy}
                disabled={!listReady}
                onClick={() => void handleConfirmReset()}
              >
                确认重置背诵状态
              </Button>
              <Button
                variant="secondary"
                fullWidth
                disabled={resetBusy}
                onClick={() => {
                  setResetPreview(null);
                  setResetNotice(null);
                }}
              >
                取消
              </Button>
            </div>
          </div>
        )}
      </Sheet>

      <WordbookPicker
        open={transferMode !== null && hasSelection}
        title={transferMode === 'move' ? '移动到其他单词本' : '复制到其他单词本'}
        excludeId={book.id}
        emptyHint="需要另一个单词本才能操作，可在下方直接新建。"
        onSelect={handleTransferTargetPicked}
        onClose={() => setTransferMode(null)}
      />

      <ConfirmDialog
        open={pendingStudyAction !== null && hasSelection}
        title={pendingStudyAction === 'spelling' ? '切换当前单词本并设置拼写？' : '切换当前单词本并开始学习？'}
        description={`「${book.name}」目前不是当前学习单词本。确认后将把它设为当前单词本并${selectedStudyLabels[pendingStudyAction ?? 'selected']}（原单词本的未完成断点会保留）。`}
        confirmLabel="切换并开始"
        busy={batchBusy}
        onConfirm={() => {
          if (pendingStudyAction) {
            void runStudyForSelection(pendingStudyAction, true);
          }
        }}
        onCancel={() => setPendingStudyAction(null)}
      />

      <ConfirmDialog
        open={pendingMoveTarget !== null && hasSelection}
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
        open={removeConfirmOpen && hasSelection}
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

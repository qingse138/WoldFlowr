import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { Button } from '../components/Button';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EmptyState } from '../components/EmptyState';
import {
  bookImportPath,
  describeError,
  formatCount,
  formatPercent,
  formatShortDate,
  isWordId,
  spellingStatusLabel,
  studyPath,
} from '../components/format';
import { Icon } from '../components/Icon';
import { IconButton } from '../components/IconButton';
import { InlineMessage } from '../components/InlineMessage';
import { ListRow } from '../components/ListGroup';
import { NavBar } from '../components/NavBar';
import { ProgressBar } from '../components/ProgressBar';
import { ResponsivePanel } from '../components/ResponsivePanel';
import { SearchField } from '../components/SearchField';
import { Sheet } from '../components/Sheet';
import { spellingPath, type SpellingSetupLocation } from '../components/spelling-ui';
import { Spinner } from '../components/Spinner';
import { SpellingResetSheet } from '../components/SpellingResetSheet';
import { Tag } from '../components/Tag';
import { TextField } from '../components/TextField';
import { useToast } from '../components/Toast';
import { WordbookExportSheet } from '../components/WordbookExportSheet';
import { WordbookPicker } from '../components/WordbookPicker';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { useStudyRefresh } from '../hooks/useStudyRefresh';
import { useWordbooks } from '../hooks/useWordbooks';
import { trackAppWrite } from '../lib/app-writes';
import { getWordSpelling } from '../lib/word-identity';
import {
  DataGenerationError,
  getDataGeneration,
  type DataGeneration,
} from '../services/data-generation';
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
  previewSpellingReset,
  resetSpellingState,
  SpellingResetError,
  type SpellingResetPreview,
} from '../services/spelling-reset';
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
  type WordbookTransferResult,
} from '../services/wordbooks';
import type { Wordbook, WordbookId, WordId } from '../types';
import { WordDetail } from './WordDetailPage';
import styles from './WordbookDetailPage.module.css';

const PAGE_SIZE = 50;
const REFRESH_BATCH_SIZE = 500;
const NO_SELECTION: ReadonlySet<WordId> = new Set();
type SelectedStudyAction = 'selected' | 'early' | 'spelling';

interface WordListQuery {
  bookId: string;
  search: string;
  filter: LearningWordFilter;
  sort: LearningWordSort;
  direction: 'asc' | 'desc';
}

interface SelectionState {
  query: WordListQuery;
  ids: ReadonlySet<WordId>;
  epoch: number;
}

interface BatchIntentBase {
  sourceBookId: WordbookId;
  query: WordListQuery;
  wordIds: WordId[];
  generation: DataGeneration;
  selectionEpoch: number;
}

interface TransferIntent extends BatchIntentBase {
  mode: 'copy' | 'move';
}

interface PendingMoveIntent extends BatchIntentBase {
  destination: Wordbook;
}

interface RemoveIntent extends BatchIntentBase {}

interface StudyIntent extends BatchIntentBase {
  mode: SelectedStudyAction;
}

interface ResetIntent extends BatchIntentBase {
  preview: RecallResetPreview;
}

const selectedStudyLabels: Record<SelectedStudyAction, string> = {
  selected: '开始指定词学习',
  early: '开始提前复习',
  spelling: '打开所选单词的拼写设置',
};

type WordListResult = { query: WordListQuery } & (
  | { page: LearningWordListPage; error?: never }
  | { page?: never; error: string }
);

type VerifiedWordbookReload =
  | { kind: 'ok'; stats: WordbookStats; page: LearningWordListPage | null; versionAtFetch: string | null }
  | { kind: 'generation-changed' }
  | { kind: 'generation-unavailable'; message: string }
  | { kind: 'read-error'; message: string };

type WordbookSpellingPostCommitState =
  | { kind: 'verifying'; bookId: WordbookId }
  | { kind: 'generation-unavailable'; bookId: WordbookId; message: string }
  | { kind: 'reload-failed'; bookId: WordbookId; message: string };

type WordbookSpellingRestoredMode = 'pre-commit' | 'post-commit';

async function readVerifiedWordbookAfterReset(
  targetBookId: WordbookId,
  targetQuery: WordListQuery | null,
  expectedGeneration: DataGeneration,
  versionAtFetch: string | null,
): Promise<VerifiedWordbookReload> {
  try {
    const genBefore = await getDataGeneration();
    if (genBefore !== expectedGeneration) {
      return { kind: 'generation-changed' };
    }
  } catch (err: unknown) {
    if (err instanceof DataGenerationError && err.code === 'generation-changed') {
      return { kind: 'generation-changed' };
    }
    return { kind: 'generation-unavailable', message: describeError(err) };
  }

  let bookStats: WordbookStats;
  let nextPage: LearningWordListPage | null;
  try {
    [bookStats, nextPage] = await Promise.all([
      getWordbookStats(targetBookId),
      targetQuery?.bookId === targetBookId ? readListPage(targetQuery, 0, PAGE_SIZE) : Promise.resolve(null),
    ]);
  } catch (err: unknown) {
    try {
      const genAfterError = await getDataGeneration();
      if (genAfterError !== expectedGeneration) {
        return { kind: 'generation-changed' };
      }
    } catch (genErr: unknown) {
      if (genErr instanceof DataGenerationError && genErr.code === 'generation-changed') {
        return { kind: 'generation-changed' };
      }
      return { kind: 'generation-unavailable', message: describeError(genErr) };
    }
    return { kind: 'read-error', message: describeError(err) };
  }

  try {
    const genAfter = await getDataGeneration();
    if (genAfter !== expectedGeneration) {
      return { kind: 'generation-changed' };
    }
  } catch (err: unknown) {
    if (err instanceof DataGenerationError && err.code === 'generation-changed') {
      return { kind: 'generation-changed' };
    }
    return { kind: 'generation-unavailable', message: describeError(err) };
  }

  return { kind: 'ok', stats: bookStats, page: nextPage, versionAtFetch };
}

function sameWordIdSet(wordIds: readonly WordId[], selected: ReadonlySet<WordId>): boolean {
  if (wordIds.length !== selected.size) return false;
  for (const id of wordIds) {
    if (!selected.has(id)) return false;
  }
  return true;
}

function formatCopyToast(destinationName: string, res: WordbookTransferResult): string {
  if (res.added === 0 && res.alreadyInDestination === 0 && res.missing > 0) {
    return `所选 ${formatCount(res.missing)} 个词条已不在来源词本中，实际复制 0 个`;
  }
  const parts: string[] = [];
  if (res.added > 0) {
    parts.push(`已复制 ${formatCount(res.added)} 个单词到「${destinationName}」`);
  } else {
    parts.push(`已复制到「${destinationName}」：新增 0 个`);
  }
  if (res.alreadyInDestination > 0) {
    parts.push(`${formatCount(res.alreadyInDestination)} 个目标本已存在`);
  }
  if (res.missing > 0) {
    parts.push(`另有 ${formatCount(res.missing)} 个已不在来源词本中`);
  }
  return parts.join('，');
}

function formatMoveToast(destinationName: string, res: WordbookTransferResult): string {
  if (res.added === 0 && res.alreadyInDestination === 0 && res.removed === 0 && res.missing > 0) {
    return `所选 ${formatCount(res.missing)} 个词条已不在来源词本中，实际移动 0 个`;
  }
  const parts = [`已移动 ${formatCount(res.added)} 个到「${destinationName}」`];
  if (res.alreadyInDestination > 0) {
    parts.push(`${formatCount(res.alreadyInDestination)} 个目标本已存在`);
  }
  parts.push(`已从本单词本移出 ${formatCount(res.removed)} 个`);
  if (res.missing > 0) {
    parts.push(`另有 ${formatCount(res.missing)} 个已不在来源词本中`);
  }
  return parts.join('，');
}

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
    if (
      next.total !== first.total ||
      boundary?.wordId !== items[offset].wordId ||
      added.length === 0 ||
      added.some((item) => seen.has(item.wordId))
    ) {
      // The result changed between transactions. Start again with one fresh page.
      return isCurrent() ? readListPage(query, 0, PAGE_SIZE) : first;
    }
    for (const item of added) seen.add(item.wordId);
    items.push(...added);
  }
  return { total: first.total, items };
}

const PRIMARY_FILTERS: ReadonlyArray<{
  value: Extract<LearningWordFilter, 'all' | 'learned' | 'unlearned'>;
  label: string;
}> = [
  { value: 'all', label: '全部' },
  { value: 'learned', label: '已学习' },
  { value: 'unlearned', label: '未学习' },
];

const SECONDARY_RECALL_FILTERS: ReadonlyArray<{
  value: Extract<LearningWordFilter, 'due' | 'mastered'>;
  label: string;
}> = [
  { value: 'due', label: '待复习' },
  { value: 'mastered', label: '已熟练' },
];

const SECONDARY_SPELLING_FILTERS: ReadonlyArray<{
  value: Extract<LearningWordFilter, 'unpracticed' | 'practiced' | 'spellingIncorrect'>;
  label: string;
}> = [
  { value: 'unpracticed', label: '未拼写' },
  { value: 'practiced', label: '已拼写' },
  { value: 'spellingIncorrect', label: '拼写错误' },
];

const ALL_FILTERS: ReadonlyArray<{ value: LearningWordFilter; label: string }> = [
  ...PRIMARY_FILTERS,
  ...SECONDARY_RECALL_FILTERS,
  ...SECONDARY_SPELLING_FILTERS,
];

const FILTER_LABELS = new Map<LearningWordFilter, string>(
  ALL_FILTERS.map((opt) => [opt.value, opt.label]),
);

const SECONDARY_FILTER_SET = new Set<LearningWordFilter>([
  'due',
  'mastered',
  'unpracticed',
  'practiced',
  'spellingIncorrect',
]);

const SORT_OPTIONS: ReadonlyArray<{ value: LearningWordSort; label: string }> = [
  { value: 'importOrder', label: '导入顺序' },
  { value: 'alphabetical', label: '字母顺序' },
  { value: 'learnedAt', label: '学习时间' },
  { value: 'dueAt', label: '下次复习时间' },
  { value: 'familiarity', label: '熟练程度' },
];

const VALID_FILTERS = new Set<string>(ALL_FILTERS.map((opt) => opt.value));

function parseFilterParam(raw: string | null): LearningWordFilter {
  if (raw && VALID_FILTERS.has(raw)) {
    return raw as LearningWordFilter;
  }
  return 'all';
}

function getExactFilterCount(stats: WordbookStats | null, filter: LearningWordFilter): number | null {
  if (!stats) return null;
  switch (filter) {
    case 'all':
      return stats.total;
    case 'learned':
      return stats.learned;
    case 'unlearned':
      return stats.unlearned;
    case 'unpracticed':
      return stats.unpracticed;
    case 'practiced':
      return stats.practiced;
    case 'due':
    case 'mastered':
    case 'spellingIncorrect':
      // WordbookStats does not expose these counts; never fabricate counts from current page items.
      return null;
  }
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

function MemberDetail({
  bookId,
  wordId,
  onClose,
  onSpellingReset,
}: {
  bookId: string;
  wordId: WordId;
  onClose: () => void;
  onSpellingReset?: () => void;
}) {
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
      const matches = !missing.length && (await getDataGeneration()) === generation;
      if (revision.current === id) setStatus(matches ? 'valid' : 'invalid');
    } catch (error) {
      if (revision.current === id) {
        setStatus(
          error instanceof WordbookError && error.code === 'wordbook-not-found' ? 'invalid' : 'error',
        );
      }
    }
  }, [bookId, wordId, generation, refresh]);
  useStudyRefresh(verify);
  if (status === 'valid') {
    return <WordDetail validWordId={wordId} onClose={onClose} onSpellingReset={onSpellingReset} />;
  }
  return (
    <>
      <NavBar title="词条详情" onBack={onClose} />
      <div className={styles.page}>
        {status === 'loading' ? (
          <p role="status">正在核对词本成员…</p>
        ) : status === 'invalid' ? (
          <p role="alert">来源词本或成员已失效，请返回词表重新选择。</p>
        ) : (
          <>
            <p role="alert">无法核对词本成员。</p>
            <Button onClick={() => void verify()}>重新读取</Button>
          </>
        )}
      </div>
    </>
  );
}

export function WordbookDetailPage() {
  const { bookId } = useParams();
  return <WordbookDetail key={bookId} bookId={bookId} />;
}

export function WordbookDetail({
  bookId,
  embedded = false,
}: {
  bookId: string | undefined;
  embedded?: boolean;
}) {
  const generation = useDataGeneration();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { state } = useLocation();
  const detailTrigger = useRef<HTMLButtonElement>(null);
  const savedScrollYRef = useRef<number | null>(null);
  const previousDetailIdRef = useRef<WordId | null>(null);
  const secondaryFiltersId = useId();

  const source = searchParams.get('book');
  const selectedWord = (embedded ? source === bookId : !source || source === bookId)
    ? (searchParams.get('word') ?? undefined)
    : undefined;
  const detailId = isWordId(selectedWord) ? selectedWord : null;

  function showDetail(id: WordId) {
    if (!detailId) {
      savedScrollYRef.current = window.scrollY;
    }
    const params = new URLSearchParams(searchParams);
    if (embedded && bookId) params.set('book', bookId);
    params.set('word', id);
    setSearchParams(params, { replace: !!detailId, state: { fromList: !detailId || state?.fromList } });
  }

  function closeDetail() {
    if (state?.fromList) {
      void navigate(-1);
      return;
    }
    const params = new URLSearchParams(searchParams);
    params.delete('word');
    setSearchParams(params, { replace: true });
  }

  useEffect(() => {
    const prev = previousDetailIdRef.current;
    previousDetailIdRef.current = detailId;
    if (prev && !detailId && savedScrollYRef.current !== null) {
      const targetY = savedScrollYRef.current;
      savedScrollYRef.current = null;
      if (window.matchMedia?.('(max-width: 959px)').matches) {
        requestAnimationFrame(() => {
          if (Math.abs(window.scrollY - targetY) > 1) {
            window.scrollTo(0, targetY);
          }
        });
      }
    }
  }, [detailId]);

  const { view } = useDictionaryStatus();
  const {
    books,
    active,
    loading: booksLoading,
    error: booksError,
    refresh,
    selectActive,
  } = useWordbooks();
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
  const isSecondaryFilterActive = SECONDARY_FILTER_SET.has(filter);
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(() => SECONDARY_FILTER_SET.has(filter));
  const [sort, setSort] = useState<LearningWordSort>('importOrder');
  const [direction, setDirection] = useState<'asc' | 'desc'>('asc');

  useEffect(() => {
    if (isSecondaryFilterActive) {
      setMoreFiltersOpen(true);
    }
  }, [isSecondaryFilterActive]);

  const query = useMemo<WordListQuery | null>(
    () => (bookId ? { bookId, search: trimmedSearch, filter, sort, direction } : null),
    [bookId, trimmedSearch, filter, sort, direction],
  );

  const currentResult = listResult?.query === query ? listResult : null;
  const page = currentResult?.page;
  const items = page?.items ?? [];
  const totalItems = page?.total ?? 0;
  const listLoading = !currentResult;
  const hasPage = Boolean(page);
  const listReady = hasPage && !searchPending && !refreshing && !loadingMore;

  const [selectMode, setSelectMode] = useState(false);
  const [selection, setSelection] = useState<SelectionState | null>(null);
  const activeSelection = selection?.query === query && page ? selection : null;
  const selectedIds = activeSelection?.ids ?? NO_SELECTION;

  const [menuOpen, setMenuOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [settingActive, setSettingActive] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [copyingBook, setCopyingBook] = useState(false);
  const [deleteBookOpen, setDeleteBookOpen] = useState(false);
  const [deletingBook, setDeletingBook] = useState(false);

  const [transferIntent, setTransferIntent] = useState<TransferIntent | null>(null);
  const [pendingMove, setPendingMove] = useState<PendingMoveIntent | null>(null);
  const [removeIntent, setRemoveIntent] = useState<RemoveIntent | null>(null);
  const [studyIntent, setStudyIntent] = useState<StudyIntent | null>(null);
  const [resetIntent, setResetIntent] = useState<ResetIntent | null>(null);
  const [resetNotice, setResetNotice] = useState<string | null>(null);
  const [spellingResetIntent, setSpellingResetIntent] = useState<BatchIntentBase | null>(null);
  const [spellingResetPreview, setSpellingResetPreview] = useState<SpellingResetPreview | null>(null);
  const [spellingResetPreviewLoading, setSpellingResetPreviewLoading] = useState(false);
  const [spellingResetPreviewError, setSpellingResetPreviewError] = useState<string | null>(null);
  const [spellingResetNotice, setSpellingResetNotice] = useState<string | null>(null);
  const [spellingResetRestoredMode, setSpellingResetRestoredMode] =
    useState<WordbookSpellingRestoredMode | null>(null);
  const [spellingResetGenUnavailable, setSpellingResetGenUnavailable] = useState<string | null>(null);
  const [spellingResetBusy, setSpellingResetBusy] = useState(false);
  const [spellingResetPostCommit, setSpellingResetPostCommit] =
    useState<WordbookSpellingPostCommitState | null>(null);
  const [recheckingAfterReset, setRecheckingAfterReset] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);

  const bookRef = useRef<Wordbook | null>(book);
  bookRef.current = book;
  const queryRef = useRef<WordListQuery | null>(query);
  queryRef.current = query;
  const generationRef = useRef<DataGeneration>(generation);
  generationRef.current = generation;
  const listReadyRef = useRef(listReady);
  listReadyRef.current = listReady;
  const selectionEpochRef = useRef(0);
  const selectionStateRef = useRef<SelectionState | null>(activeSelection);
  if (selectionStateRef.current?.query !== query) {
    selectionStateRef.current = activeSelection;
  }

  const bookSeqRef = useRef(0);
  const syncSeqRef = useRef(0);
  const loadSeqRef = useRef(0);
  const moreSeqRef = useRef(0);
  const loadingMoreLockRef = useRef<symbol | null>(null);
  const refreshingRef = useRef(false);
  const settingActiveRef = useRef(false);
  const renamingRef = useRef(false);
  const copyingBookRef = useRef(false);
  const deletingBookRef = useRef(false);
  const batchBusyRef = useRef(false);
  const resetBusyRef = useRef(false);
  const spellingResetBusyRef = useRef(false);
  const spellingResetPreviewLoadingRef = useRef(false);
  const spellingResetPreviewRef = useRef<SpellingResetPreview | null>(null);
  const spellingResetRestoredModeRef = useRef<WordbookSpellingRestoredMode | null>(null);
  const spellingResetGenUnavailableRef = useRef<string | null>(null);
  const spellingResetPostCommitRef = useRef<WordbookSpellingPostCommitState | null>(null);
  const spellingResetPreviewSeqRef = useRef(0);
  const spellingResetOpSeqRef = useRef(0);
  const spellingResetActiveOpSeqRef = useRef<number | null>(null);
  const spellingResetRecheckSeqRef = useRef(0);
  const spellingResetVerifySeqRef = useRef(0);
  const bookVisitSeqRef = useRef(0);
  const queryVisitSeqRef = useRef(0);
  const aliveRef = useRef(true);
  const activeVersionRef = useRef<string | null>(view.activeVersion);
  activeVersionRef.current = view.activeVersion;
  const loadedVersionRef = useRef<{ bookId: string; version: string | null } | null>(null);
  const prevBooksRef = useRef(books);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      bookVisitSeqRef.current += 1;
      queryVisitSeqRef.current += 1;
      spellingResetPreviewSeqRef.current += 1;
      spellingResetRecheckSeqRef.current += 1;
      spellingResetPreviewLoadingRef.current = false;
      spellingResetPreviewRef.current = null;
    };
  }, []);

  const enterSpellingRestoredTerminal = useCallback((mode: WordbookSpellingRestoredMode) => {
    if (spellingResetRestoredModeRef.current === 'post-commit') return;
    spellingResetRestoredModeRef.current = mode;
    spellingResetPreviewSeqRef.current += 1;
    spellingResetPreviewLoadingRef.current = false;
    spellingResetPreviewRef.current = null;
    spellingResetGenUnavailableRef.current = null;
    spellingResetPostCommitRef.current = null;
    setSpellingResetRestoredMode(mode);
    setSpellingResetPreview(null);
    setSpellingResetPreviewLoading(false);
    setSpellingResetPreviewError(null);
    setSpellingResetNotice(null);
    setSpellingResetGenUnavailable(null);
    setSpellingResetPostCommit(null);
    setRecheckingAfterReset(false);
    if (mode === 'post-commit') {
      setSpellingResetIntent(null);
    }
  }, []);

  const invalidatePendingIntents = useCallback(() => {
    spellingResetPreviewSeqRef.current += 1;
    spellingResetPreviewLoadingRef.current = false;
    spellingResetPreviewRef.current = null;
    spellingResetGenUnavailableRef.current = null;
    setTransferIntent(null);
    setPendingMove(null);
    setRemoveIntent(null);
    setStudyIntent(null);
    setResetIntent(null);
    setResetNotice(null);
    setSpellingResetIntent(null);
    setSpellingResetPreview(null);
    setSpellingResetPreviewLoading(false);
    setSpellingResetPreviewError(null);
    setSpellingResetNotice(null);
    setSpellingResetGenUnavailable(null);
  }, []);

  const commitSelection = useCallback(
    (
      next: { query: WordListQuery; ids: ReadonlySet<WordId> } | null,
      options?: { invalidateIntents?: boolean },
    ) => {
      const nextEpoch = ++selectionEpochRef.current;
      const nextState: SelectionState | null =
        next && next.ids.size > 0 ? { query: next.query, ids: next.ids, epoch: nextEpoch } : null;
      selectionStateRef.current = nextState;
      setSelection(nextState);
      if (options?.invalidateIntents !== false) {
        invalidatePendingIntents();
      }
    },
    [invalidatePendingIntents],
  );

  const isListStableNow = useCallback(
    () =>
      listReadyRef.current &&
      loadingMoreLockRef.current === null &&
      !refreshingRef.current,
    [],
  );

  const isIntentCurrent = useCallback(
    (intent: BatchIntentBase | null, options?: { allowInFlight?: boolean }): boolean => {
      if (!intent || !aliveRef.current) return false;
      const liveBook = bookRef.current;
      const liveQuery = queryRef.current;
      const liveSelection = selectionStateRef.current;
      if (!liveBook || !liveQuery || !liveSelection) return false;
      if (!options?.allowInFlight && !isListStableNow()) return false;
      return (
        intent.sourceBookId === liveBook.id &&
        intent.sourceBookId === liveQuery.bookId &&
        intent.query === liveQuery &&
        liveSelection.query === liveQuery &&
        intent.generation === generationRef.current &&
        intent.selectionEpoch === liveSelection.epoch &&
        sameWordIdSet(intent.wordIds, liveSelection.ids)
      );
    },
    [isListStableNow],
  );

  const captureCurrentBatchIntent = useCallback((): BatchIntentBase | null => {
    const liveBook = bookRef.current;
    const liveQuery = queryRef.current;
    const liveSelection = selectionStateRef.current;
    if (
      !liveBook ||
      !liveQuery ||
      !liveSelection ||
      liveSelection.query !== liveQuery ||
      liveBook.id !== liveQuery.bookId ||
      liveSelection.ids.size === 0 ||
      !isListStableNow()
    ) {
      return null;
    }
    return {
      sourceBookId: liveBook.id,
      query: liveQuery,
      wordIds: [...liveSelection.ids],
      generation: generationRef.current,
      selectionEpoch: liveSelection.epoch,
    };
  }, [isListStableNow]);

  const clearSelection = useCallback(() => {
    commitSelection(null);
  }, [commitSelection]);

  useEffect(() => {
    queryVisitSeqRef.current += 1;
    commitSelection(null);
  }, [query, commitSelection]);

  useEffect(() => {
    bookVisitSeqRef.current += 1;
    spellingResetRecheckSeqRef.current += 1;
    spellingResetVerifySeqRef.current += 1;
    spellingResetActiveOpSeqRef.current = null;
    spellingResetBusyRef.current = false;
    setSpellingResetBusy(false);
    setSelectMode(false);
    invalidatePendingIntents();
    if (spellingResetRestoredModeRef.current === null) {
      spellingResetPostCommitRef.current = null;
      setSpellingResetPostCommit(null);
      setRecheckingAfterReset(false);
    }
  }, [bookId, invalidatePendingIntents]);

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

  const applyListPage = useCallback(
    (target: WordListQuery, nextPage: LearningWordListPage) => {
      setListResult({ query: target, page: nextPage });
      const previous = selectionStateRef.current;
      if (!previous || previous.query !== target) return;
      const nextIds = new Set(
        nextPage.items.filter(({ wordId }) => previous.ids.has(wordId)).map(({ wordId }) => wordId),
      );
      if (nextIds.size !== previous.ids.size) {
        commitSelection(nextIds.size > 0 ? { query: target, ids: nextIds } : null);
      }
    },
    [commitSelection],
  );

  const applyListFailure = useCallback(
    (target: WordListQuery, err: unknown) => {
      commitSelection(null);
      if (err instanceof WordbookError && err.code === 'wordbook-not-found') {
        setBook(null);
        setStats(null);
        setListResult(null);
        setSelectMode(false);
        setMenuOpen(false);
        setRenameOpen(false);
        setDeleteBookOpen(false);
        setNotFound(true);
      } else {
        setListResult({ query: target, error: describeError(err) });
      }
    },
    [commitSelection],
  );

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
      const isCurrent = () =>
        aliveRef.current && seq === loadSeqRef.current && target === queryRef.current;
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

  const runPostCommitVerifyForQuery = useCallback(
    async (target: WordListQuery) => {
      const startBookVisit = bookVisitSeqRef.current;
      const startQueryVisit = queryVisitSeqRef.current;
      const verifySeq = ++spellingResetVerifySeqRef.current;
      const loadSeq = ++loadSeqRef.current;
      const expectedGen = generationRef.current;
      const versionAtFetch = activeVersionRef.current;

      moreSeqRef.current += 1;
      loadingMoreLockRef.current = null;
      setLoadingMore(false);
      setListResult(null);

      const verified = await readVerifiedWordbookAfterReset(
        target.bookId,
        target,
        expectedGen,
        versionAtFetch,
      );

      if (verified.kind === 'generation-changed') {
        if (aliveRef.current) enterSpellingRestoredTerminal('post-commit');
        return;
      }

      if (
        !aliveRef.current ||
        startBookVisit !== bookVisitSeqRef.current ||
        startQueryVisit !== queryVisitSeqRef.current ||
        verifySeq !== spellingResetVerifySeqRef.current ||
        queryRef.current !== target ||
        spellingResetRestoredModeRef.current !== null
      ) {
        return;
      }

      if (verified.kind === 'generation-unavailable') {
        const nextState: WordbookSpellingPostCommitState = {
          kind: 'generation-unavailable',
          bookId: target.bookId,
          message: verified.message,
        };
        spellingResetPostCommitRef.current = nextState;
        setSpellingResetPostCommit(nextState);
        setListResult({ query: target, error: verified.message });
        return;
      }

      if (verified.kind === 'read-error') {
        const nextState: WordbookSpellingPostCommitState = {
          kind: 'reload-failed',
          bookId: target.bookId,
          message: verified.message,
        };
        spellingResetPostCommitRef.current = nextState;
        setSpellingResetPostCommit(nextState);
        setListResult({ query: target, error: verified.message });
        return;
      }

      // Confirmed same generation before & after read for the new query:
      // resolve verifying state, apply latest stats & list, and restore legal reset entry without stale toast.
      spellingResetPostCommitRef.current = null;
      setSpellingResetPostCommit(null);
      setStats(verified.stats);
      if (verified.page && loadSeq === loadSeqRef.current) {
        loadedVersionRef.current = { bookId: target.bookId, version: verified.versionAtFetch };
        applyListPage(target, verified.page);
      }
      void refresh();
    },
    [applyListPage, enterSpellingRestoredTerminal, refresh],
  );

  const loadedBookId = book?.id ?? null;

  useEffect(() => {
    if (!bookId) {
      setNotFound(true);
      setLoadingBook(false);
      return;
    }
    void loadBookMeta(bookId);
  }, [bookId, loadBookMeta]);

  useEffect(() => {
    if (!query || loadedBookId !== query.bookId || searchPending) {
      return;
    }
    if (spellingResetRestoredModeRef.current !== null) {
      return;
    }
    // NEW-P2-2 (NB-18): When query changes while post-commit verification is in flight,
    // hand off read-only generation + stats + list verification to the new query so
    // `verifying` always converges safely without clearing generation protection early.
    if (
      spellingResetPostCommitRef.current?.kind === 'verifying' &&
      spellingResetPostCommitRef.current.bookId === query.bookId
    ) {
      void runPostCommitVerifyForQuery(query);
      return;
    }
    void loadFirstPage(query);
  }, [query, loadedBookId, searchPending, loadFirstPage, runPostCommitVerifyForQuery]);

  // Synchronize cross-tab renames and deletions reflected by useWordbooks() refreshes
  // without causing reload loops or false positives during loading/errors.
  useEffect(() => {
    if (books === prevBooksRef.current) return;
    prevBooksRef.current = books;
    if (!bookId || booksLoading || booksError) return;

    const matched = books.find((item) => item.id === bookId) ?? null;
    if (matched) {
      if (notFound) {
        void loadBookMeta(bookId);
        return;
      }
      setBook((prev) =>
        prev && prev.id === matched.id && prev.name !== matched.name ? matched : prev,
      );
      return;
    }

    if (bookRef.current?.id !== bookId) return;
    const seq = ++syncSeqRef.current;
    void getWordbook(bookId)
      .then((found) => {
        if (!aliveRef.current || seq !== syncSeqRef.current) return;
        if (!found) {
          commitSelection(null);
          setSelectMode(false);
          setMenuOpen(false);
          setRenameOpen(false);
          setDeleteBookOpen(false);
          setListResult(null);
          setStats(null);
          setBook(null);
          setNotFound(true);
        } else {
          setBook((prev) =>
            prev && prev.id === found.id && prev.name !== found.name ? found : prev,
          );
        }
      })
      .catch(() => {
        // Ignore transient verification read errors; never falsely mark a book as deleted.
      });
  }, [books, booksLoading, booksError, bookId, notFound, loadBookMeta, commitSelection]);

  // Silently refresh currently loaded rows when active dictionary version changes,
  // preserving valid selection, invalidating intents if selection shrinks, and blocking
  // load-more and batch actions until refreshed.
  useEffect(() => {
    if (
      !query ||
      loadedBookId !== query.bookId ||
      loadingBook ||
      !hasPage ||
      loadingMore ||
      loadingMoreLockRef.current !== null ||
      batchBusy ||
      deletingBook ||
      resetBusy ||
      spellingResetBusy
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
    listReadyRef.current = false;
    invalidatePendingIntents();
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
    loadedBookId,
    view.activeVersion,
    loadingBook,
    hasPage,
    loadingMore,
    batchBusy,
    deletingBook,
    resetBusy,
    spellingResetBusy,
    items.length,
    applyListFailure,
    applyListPage,
    invalidatePendingIntents,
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

  const handleRetryPostResetReload = async () => {
    const currentPostCommit = spellingResetPostCommitRef.current;
    if (
      !currentPostCommit ||
      currentPostCommit.kind === 'verifying' ||
      recheckingAfterReset ||
      spellingResetRestoredModeRef.current !== null
    ) {
      return;
    }
    const targetBookId = currentPostCommit.bookId;
    const startBookVisit = bookVisitSeqRef.current;
    const startQuery = queryRef.current;
    const startQueryVisit = queryVisitSeqRef.current;
    const recheckSeq = ++spellingResetRecheckSeqRef.current;
    spellingResetVerifySeqRef.current += 1;
    const loadSeqBefore = ++loadSeqRef.current;
    moreSeqRef.current += 1;
    loadingMoreLockRef.current = null;

    setRecheckingAfterReset(true);
    try {
      const verified = await readVerifiedWordbookAfterReset(
        targetBookId,
        startQuery?.bookId === targetBookId ? startQuery : null,
        generationRef.current,
        activeVersionRef.current,
      );
      if (verified.kind === 'generation-changed') {
        if (aliveRef.current) enterSpellingRestoredTerminal('post-commit');
        return;
      }
      if (
        !aliveRef.current ||
        startBookVisit !== bookVisitSeqRef.current ||
        recheckSeq !== spellingResetRecheckSeqRef.current ||
        bookRef.current?.id !== targetBookId ||
        spellingResetRestoredModeRef.current !== null
      ) {
        return;
      }
      if (verified.kind === 'generation-unavailable') {
        const nextState: WordbookSpellingPostCommitState = {
          kind: 'generation-unavailable',
          bookId: targetBookId,
          message: verified.message,
        };
        spellingResetPostCommitRef.current = nextState;
        setSpellingResetPostCommit(nextState);
        return;
      }
      if (verified.kind === 'read-error') {
        const nextState: WordbookSpellingPostCommitState = {
          kind: 'reload-failed',
          bookId: targetBookId,
          message: verified.message,
        };
        spellingResetPostCommitRef.current = nextState;
        setSpellingResetPostCommit(nextState);
        return;
      }
      spellingResetPostCommitRef.current = null;
      setSpellingResetPostCommit(null);
      setStats(verified.stats);
      if (
        verified.page &&
        startQuery &&
        startQueryVisit === queryVisitSeqRef.current &&
        queryRef.current === startQuery &&
        loadSeqBefore === loadSeqRef.current
      ) {
        loadedVersionRef.current = { bookId: startQuery.bookId, version: verified.versionAtFetch };
        applyListPage(startQuery, verified.page);
      }
      void refresh();
      showToast('已重新核对最新拼写状态');
    } finally {
      if (
        aliveRef.current &&
        startBookVisit === bookVisitSeqRef.current &&
        recheckSeq === spellingResetRecheckSeqRef.current
      ) {
        setRecheckingAfterReset(false);
      }
    }
  };

  // Silently sync stats and loaded list when returning to foreground from another tab/page
  // (e.g. after another tab resets spelling state), without disrupting active selection/modals.
  useEffect(() => {
    if (!bookId || loadedBookId !== bookId) return;
    let sameTickScheduled = false;
    const onForeground = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (sameTickScheduled) return;
      sameTickScheduled = true;
      queueMicrotask(() => {
        sameTickScheduled = false;
      });
      if (
        selectMode ||
        menuOpen ||
        renameOpen ||
        exportOpen ||
        deleteBookOpen ||
        batchBusyRef.current ||
        resetBusyRef.current ||
        spellingResetBusyRef.current ||
        spellingResetRestoredModeRef.current !== null ||
        spellingResetPostCommitRef.current !== null ||
        deletingBookRef.current ||
        refreshingRef.current ||
        loadingMoreLockRef.current !== null
      ) {
        return;
      }
      const target = queryRef.current;
      if (!target || target.bookId !== bookId) return;
      const desiredCount = Math.max(PAGE_SIZE, items.length);
      const startBookVisit = bookVisitSeqRef.current;
      const seq = ++loadSeqRef.current;
      const versionAtFetch = activeVersionRef.current;
      const expectedGen = generationRef.current;
      const isCurrent = () =>
        aliveRef.current &&
        startBookVisit === bookVisitSeqRef.current &&
        seq === loadSeqRef.current &&
        target === queryRef.current &&
        spellingResetRestoredModeRef.current === null;
      void Promise.all([
        getWordbookStats(bookId),
        readListPrefix(target, desiredCount, isCurrent),
      ])
        .then(async ([bookStats, nextPage]) => {
          const liveGen = await getDataGeneration();
          if (liveGen !== expectedGen || !isCurrent()) return;
          setStats(bookStats);
          loadedVersionRef.current = { bookId: target.bookId, version: versionAtFetch };
          applyListPage(target, nextPage);
        })
        .catch(() => {
          // Ignore transient foreground refresh errors; existing list remains intact.
        });
    };
    window.addEventListener('focus', onForeground);
    window.addEventListener('pageshow', onForeground);
    document.addEventListener('visibilitychange', onForeground);
    return () => {
      window.removeEventListener('focus', onForeground);
      window.removeEventListener('pageshow', onForeground);
      document.removeEventListener('visibilitychange', onForeground);
    };
  }, [
    bookId,
    loadedBookId,
    selectMode,
    menuOpen,
    renameOpen,
    exportOpen,
    deleteBookOpen,
    items.length,
    applyListPage,
  ]);

  const handleLoadMore = async () => {
    if (
      !query ||
      !isListStableNow() ||
      loadingMore ||
      batchBusyRef.current ||
      resetBusyRef.current ||
      spellingResetBusyRef.current ||
      items.length === 0 ||
      items.length >= totalItems
    ) {
      return;
    }

    const expectedLoadSeq = loadSeqRef.current;
    const moreSeq = ++moreSeqRef.current;
    const isCurrent = () =>
      aliveRef.current &&
      query === queryRef.current &&
      loadSeqRef.current === expectedLoadSeq &&
      moreSeqRef.current === moreSeq;
    const token = Symbol('load-more');
    loadingMoreLockRef.current = token;
    listReadyRef.current = false;
    invalidatePendingIntents();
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
        nextPage =
          next.total !== totalItems ||
          next.items.length === 0 ||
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
    if (!book || settingActive || settingActiveRef.current) return;
    settingActiveRef.current = true;
    setSettingActive(true);
    setMenuOpen(false);
    try {
      await selectActive(book.id);
      if (aliveRef.current) {
        showToast(`已将「${book.name}」设为当前学习本`);
      }
    } catch (err: unknown) {
      if (aliveRef.current) {
        showToast(describeError(err));
      }
    } finally {
      settingActiveRef.current = false;
      if (aliveRef.current) {
        setSettingActive(false);
      }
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
    const liveQuery = queryRef.current;
    if (
      !liveQuery ||
      !isListStableNow() ||
      batchBusyRef.current ||
      resetBusyRef.current ||
      spellingResetBusyRef.current
    ) {
      return;
    }
    const prev = selectionStateRef.current;
    const ids = new Set(prev?.query === liveQuery ? prev.ids : NO_SELECTION);
    if (ids.has(wordId)) {
      ids.delete(wordId);
    } else {
      ids.add(wordId);
    }
    commitSelection(ids.size > 0 ? { query: liveQuery, ids } : null);
  };

  const allVisibleSelected =
    items.length > 0 && items.every((item) => selectedIds.has(item.wordId));

  const selectAllLoaded = () => {
    const liveQuery = queryRef.current;
    if (
      !liveQuery ||
      !isListStableNow() ||
      items.length === 0 ||
      batchBusyRef.current ||
      resetBusyRef.current ||
      spellingResetBusyRef.current
    ) {
      return;
    }
    commitSelection({ query: liveQuery, ids: new Set(items.map((item) => item.wordId)) });
  };

  const clearSelectedOnly = () => {
    if (
      !isListStableNow() ||
      batchBusyRef.current ||
      resetBusyRef.current ||
      spellingResetBusyRef.current
    ) {
      return;
    }
    commitSelection(null);
  };

  const exitSelectMode = () => {
    if (batchBusyRef.current || resetBusyRef.current || spellingResetBusyRef.current) return;
    setSelectMode(false);
    clearSelection();
  };

  const openTransferPicker = (mode: 'copy' | 'move') => {
    if (batchBusyRef.current || resetBusyRef.current || spellingResetBusyRef.current) return;
    const base = captureCurrentBatchIntent();
    if (!base) return;
    invalidatePendingIntents();
    setTransferIntent({ ...base, mode });
  };

  const openRemoveConfirm = () => {
    if (batchBusyRef.current || resetBusyRef.current || spellingResetBusyRef.current) return;
    const base = captureCurrentBatchIntent();
    if (!base) return;
    invalidatePendingIntents();
    setRemoveIntent(base);
  };

  const runStudyForSelection = trackAppWrite(
    async (intent: StudyIntent, switchFirst: boolean) => {
      if (batchBusyRef.current || resetBusyRef.current || spellingResetBusyRef.current) return;
      if (!isIntentCurrent(intent)) {
        invalidatePendingIntents();
        showToast('所选词条或词表状态已变化，操作未执行，请重新确认');
        return;
      }
      batchBusyRef.current = true;
      setBatchBusy(true);
      const { sourceBookId, wordIds, mode, generation: intentGen, query: intentQuery } = intent;
      try {
        if (switchFirst) {
          await selectActive(sourceBookId);
          if (!aliveRef.current || queryRef.current !== intentQuery) return;
        }
        if (mode === 'spelling') {
          const locationState: SpellingSetupLocation = {
            entry: { from: 'wordbook', wordbookId: sourceBookId, generation: intentGen, wordIds },
          };
          setStudyIntent(null);
          setSelectMode(false);
          clearSelection();
          void navigate(spellingPath, { state: locationState });
          return;
        }
        const session =
          mode === 'selected'
            ? await startSelectedRecallSession(sourceBookId, wordIds, intentGen)
            : await startRecallSession(sourceBookId, wordIds, intentGen);
        if (!aliveRef.current || queryRef.current !== intentQuery) return;
        setStudyIntent(null);
        if (!session) {
          showToast(
            mode === 'early'
              ? '所选单词中没有可提前复习的词（仅已学习且尚未到期的词可提前复习；未学或已到期词请用「学习所选」）'
              : '所选单词当前无可学习项',
          );
          return;
        }
        setSelectMode(false);
        clearSelection();
        void navigate(studyPath(session.session.id));
      } catch (err: unknown) {
        if (!aliveRef.current || queryRef.current !== intentQuery) return;
        setStudyIntent(null);
        if (err instanceof RecallError && err.code === 'book-changed') {
          if (isIntentCurrent(intent, { allowInFlight: true })) {
            setStudyIntent(intent);
          }
        } else {
          showToast(describeError(err));
        }
      } finally {
        batchBusyRef.current = false;
        if (aliveRef.current) {
          setBatchBusy(false);
        }
      }
    },
  );

  const triggerStudyAction = (mode: SelectedStudyAction) => {
    if (batchBusyRef.current || resetBusyRef.current || spellingResetBusyRef.current) return;
    const base = captureCurrentBatchIntent();
    if (!base) return;
    const intent: StudyIntent = { ...base, mode };
    if (active?.id !== base.sourceBookId) {
      invalidatePendingIntents();
      setStudyIntent(intent);
      return;
    }
    void runStudyForSelection(intent, false);
  };

  const handleOpenResetPreview = async () => {
    if (batchBusyRef.current || resetBusyRef.current || spellingResetBusyRef.current) return;
    const base = captureCurrentBatchIntent();
    if (!base) return;
    batchBusyRef.current = true;
    setBatchBusy(true);
    try {
      const preview = await previewRecallReset(base.sourceBookId, base.wordIds);
      if (!aliveRef.current) return;
      if (!isIntentCurrent(base)) {
        invalidatePendingIntents();
        return;
      }
      if (preview.affected.length === 0) {
        showToast(
          preview.unchanged > 0
            ? `所选 ${preview.unchanged} 个单词均未产生背诵记录，无需重置`
            : '所选单词中没有可重置的背诵记录',
        );
        return;
      }
      invalidatePendingIntents();
      setResetNotice(null);
      setResetIntent({ ...base, preview });
    } catch (err: unknown) {
      if (aliveRef.current && queryRef.current === base.query) {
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
    if (batchBusyRef.current || resetBusyRef.current || spellingResetBusyRef.current) return;
    if (!resetIntent || !isIntentCurrent(resetIntent)) {
      invalidatePendingIntents();
      showToast('所选词条或词表状态已变化，重置未执行，请重新确认');
      return;
    }
    resetBusyRef.current = true;
    setResetBusy(true);
    setResetNotice(null);
    const currentIntent = resetIntent;
    const currentPreview = currentIntent.preview;
    const targetBookId = currentIntent.sourceBookId;

    try {
      const result = await resetWordRecall(
        {
          wordbookId: currentPreview.wordbookId,
          wordIds: currentPreview.wordIds,
          confirmation: currentPreview.confirmation,
          confirmed: true,
        },
        currentIntent.generation,
      );
      if (!aliveRef.current) return;
      if (queryRef.current === currentIntent.query) {
        setResetIntent(null);
        setResetNotice(null);
        setSelectMode(false);
        clearSelection();
      }
      const summary =
        result.removedPending > 0
          ? `已重置 ${result.reset} 个单词的背诵状态，并移除 ${result.removedPending} 项会话待办`
          : `已重置 ${result.reset} 个单词的背诵状态`;
      showToast(summary);
      await Promise.all([reloadBookAndCurrentList(targetBookId), refresh()]);
    } catch (err: unknown) {
      if (!aliveRef.current || queryRef.current !== currentIntent.query) return;
      if (err instanceof RecallResetError && err.code === 'preview-changed') {
        try {
          const updatedPreview = await previewRecallReset(targetBookId, currentPreview.wordIds);
          if (!aliveRef.current) return;
          if (!isIntentCurrent(currentIntent, { allowInFlight: true })) {
            invalidatePendingIntents();
            return;
          }
          if (updatedPreview.affected.length === 0) {
            setResetIntent(null);
            showToast('所选单词已无需重置，已刷新词表');
            await reloadBookAndCurrentList(targetBookId);
          } else {
            setResetIntent({ ...currentIntent, preview: updatedPreview });
            setResetNotice(
              '所选单词的学习状态、共享单词本或会话待办已发生变化，已重新读取最新影响范围，请核对后再次确认。',
            );
          }
        } catch (refreshErr: unknown) {
          if (aliveRef.current && queryRef.current === currentIntent.query) {
            setResetIntent(null);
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

  const loadSpellingResetPreview = useCallback(
    async (
      intent: BatchIntentBase,
      options?: { keepExistingPreview?: boolean; throwOnError?: boolean },
    ) => {
      if (spellingResetRestoredModeRef.current !== null) return null;
      const seq = ++spellingResetPreviewSeqRef.current;
      const startBookVisit = bookVisitSeqRef.current;
      const startQueryVisit = queryVisitSeqRef.current;
      // Synchronous NB-9 guard before first await: block any same-tick confirm click while preview is loading.
      spellingResetPreviewLoadingRef.current = true;
      spellingResetPreviewRef.current = null;
      spellingResetGenUnavailableRef.current = null;
      setSpellingResetPreviewLoading(true);
      setSpellingResetPreviewError(null);
      setSpellingResetGenUnavailable(null);
      if (!options?.keepExistingPreview) {
        setSpellingResetPreview(null);
      }
      try {
        const preview = await previewSpellingReset({
          source: { kind: 'wordbook', wordbookId: intent.sourceBookId },
          wordIds: intent.wordIds,
          expectedGeneration: intent.generation,
        });
        if (
          !aliveRef.current ||
          seq !== spellingResetPreviewSeqRef.current ||
          startBookVisit !== bookVisitSeqRef.current ||
          startQueryVisit !== queryVisitSeqRef.current ||
          spellingResetRestoredModeRef.current !== null ||
          !isIntentCurrent(intent, { allowInFlight: true })
        ) {
          return null;
        }
        spellingResetPreviewRef.current = preview;
        setSpellingResetPreview(preview);
        return preview;
      } catch (err: unknown) {
        if (
          !aliveRef.current ||
          seq !== spellingResetPreviewSeqRef.current ||
          startBookVisit !== bookVisitSeqRef.current ||
          startQueryVisit !== queryVisitSeqRef.current ||
          spellingResetRestoredModeRef.current !== null ||
          !isIntentCurrent(intent, { allowInFlight: true })
        ) {
          if (options?.throwOnError) throw err;
          return null;
        }
        if (err instanceof DataGenerationError && err.code === 'generation-changed') {
          if (!options?.throwOnError) {
            enterSpellingRestoredTerminal('pre-commit');
          }
        } else if (err instanceof DataGenerationError && err.code === 'generation-unavailable') {
          spellingResetPreviewRef.current = null;
          spellingResetGenUnavailableRef.current = err.message;
          setSpellingResetGenUnavailable(err.message);
          setSpellingResetPreview(null);
          setSpellingResetNotice(null);
          setSpellingResetPreviewError(null);
        } else if (err instanceof WordbookError && err.code === 'wordbook-not-found') {
          invalidatePendingIntents();
          setBook(null);
          setStats(null);
          setListResult(null);
          setSelectMode(false);
          setNotFound(true);
          void refresh();
        } else {
          spellingResetPreviewRef.current = null;
          setSpellingResetPreview(null);
          setSpellingResetPreviewError(describeError(err));
        }
        if (options?.throwOnError) {
          throw err;
        }
        return null;
      } finally {
        if (
          seq === spellingResetPreviewSeqRef.current &&
          startBookVisit === bookVisitSeqRef.current &&
          startQueryVisit === queryVisitSeqRef.current
        ) {
          spellingResetPreviewLoadingRef.current = false;
          if (aliveRef.current) {
            setSpellingResetPreviewLoading(false);
          }
        }
      }
    },
    [enterSpellingRestoredTerminal, invalidatePendingIntents, isIntentCurrent, refresh],
  );

  const handleOpenSpellingResetPreview = () => {
    if (
      batchBusyRef.current ||
      resetBusyRef.current ||
      spellingResetBusyRef.current ||
      spellingResetRestoredModeRef.current !== null ||
      spellingResetPostCommitRef.current !== null
    ) {
      return;
    }
    const base = captureCurrentBatchIntent();
    if (!base) return;
    invalidatePendingIntents();
    setSpellingResetIntent(base);
    setSpellingResetNotice(null);
    setSpellingResetGenUnavailable(null);
    setSpellingResetPreviewError(null);
    void loadSpellingResetPreview(base);
  };

  const handleCloseSpellingReset = () => {
    if (spellingResetBusyRef.current) return;
    spellingResetPreviewSeqRef.current += 1;
    spellingResetPreviewLoadingRef.current = false;
    spellingResetPreviewRef.current = null;
    spellingResetGenUnavailableRef.current = null;
    setSpellingResetIntent(null);
    setSpellingResetPreview(null);
    setSpellingResetPreviewLoading(false);
    setSpellingResetPreviewError(null);
    setSpellingResetNotice(null);
    setSpellingResetGenUnavailable(null);
  };

  const handleConfirmSpellingReset = trackAppWrite(async () => {
    // Synchronous NB-9 + P1-1 guard checked before any await.
    if (
      batchBusyRef.current ||
      resetBusyRef.current ||
      spellingResetBusyRef.current ||
      spellingResetPreviewLoadingRef.current ||
      spellingResetRestoredModeRef.current !== null ||
      spellingResetGenUnavailableRef.current !== null ||
      spellingResetPostCommitRef.current !== null ||
      !spellingResetPreviewRef.current ||
      !spellingResetPreviewRef.current.canReset
    ) {
      return;
    }
    const currentIntent = spellingResetIntent;
    const currentPreview = spellingResetPreviewRef.current;
    if (!currentIntent || !isIntentCurrent(currentIntent)) {
      invalidatePendingIntents();
      showToast('所选词条或词表状态已变化，重置未执行，请重新确认');
      return;
    }

    const opSeq = ++spellingResetOpSeqRef.current;
    const startBookVisit = bookVisitSeqRef.current;
    const startQueryVisit = queryVisitSeqRef.current;

    const isSameBookVisit = () =>
      aliveRef.current &&
      bookVisitSeqRef.current === startBookVisit &&
      bookRef.current?.id === currentIntent.sourceBookId;

    const isSameQueryVisit = () =>
      isSameBookVisit() &&
      queryVisitSeqRef.current === startQueryVisit &&
      queryRef.current === currentIntent.query;

    spellingResetActiveOpSeqRef.current = opSeq;
    spellingResetBusyRef.current = true;
    setSpellingResetBusy(true);
    setSpellingResetNotice(null);

    let result;
    try {
      result = await resetSpellingState(
        {
          source: currentPreview.source,
          wordIds: currentPreview.wordIds,
          confirmation: currentPreview.confirmation,
          confirmed: true,
        },
        currentIntent.generation,
      );
    } catch (err: unknown) {
      try {
        if (!isSameQueryVisit() || spellingResetRestoredModeRef.current !== null) return;
        if (err instanceof DataGenerationError && err.code === 'generation-changed') {
          enterSpellingRestoredTerminal('pre-commit');
        } else if (err instanceof DataGenerationError && err.code === 'generation-unavailable') {
          spellingResetPreviewRef.current = null;
          spellingResetGenUnavailableRef.current = err.message;
          setSpellingResetGenUnavailable(err.message);
          setSpellingResetPreview(null);
          setSpellingResetNotice(null);
          setSpellingResetPreviewError(null);
        } else if (err instanceof WordbookError && err.code === 'wordbook-not-found') {
          invalidatePendingIntents();
          setBook(null);
          setStats(null);
          setListResult(null);
          setSelectMode(false);
          setNotFound(true);
          void refresh();
        } else if (
          err instanceof SpellingResetError &&
          (err.code === 'preview-changed' ||
            err.code === 'active-session-conflict' ||
            err.code === 'no-resettable-words')
        ) {
          const updatedPreview = await loadSpellingResetPreview(currentIntent, {
            keepExistingPreview: false,
          });
          if (!isSameQueryVisit() || spellingResetRestoredModeRef.current !== null || !updatedPreview) {
            return;
          }
          if (!isIntentCurrent(currentIntent, { allowInFlight: true })) {
            invalidatePendingIntents();
            return;
          }
          if (updatedPreview.blockingActiveSessions.length > 0) {
            setSpellingResetNotice(
              '检测到新的未完成拼写轮次包含目标待答词，本次重置未执行。',
            );
          } else if (updatedPreview.resettableCount === 0) {
            setSpellingResetNotice('所选单词当前已无需要重置的拼写状态，本次未执行写入。');
          } else {
            setSpellingResetNotice(
              '所选单词的拼写状态、共享单词本或活跃轮次已发生变化，已重新读取最新影响范围，请核对后再次确认。',
            );
          }
        } else {
          setSpellingResetNotice(
            `重置未提交：${describeError(err)}。本地数据未发生部分修改，可核对后重试。`,
          );
        }
      } finally {
        if (spellingResetActiveOpSeqRef.current === opSeq) {
          spellingResetActiveOpSeqRef.current = null;
          spellingResetBusyRef.current = false;
          if (aliveRef.current) {
            setSpellingResetBusy(false);
          }
        }
      }
      return;
    }

    // Write has committed successfully in `currentIntent.generation`.
    // P2-2 (NB-7): Strictly isolate ALL side effects by (sourceBookId, query, bookVisitSeq, queryVisitSeq, opSeq, generation).
    if (spellingResetActiveOpSeqRef.current === opSeq) {
      spellingResetActiveOpSeqRef.current = null;
      spellingResetBusyRef.current = false;
      if (aliveRef.current) {
        setSpellingResetBusy(false);
      }
    }

    if (!isSameBookVisit() || !isSameQueryVisit()) {
      // User already switched wordbook, switched A -> B -> A, changed search/filter/sort, or unmounted.
      // Do NOT show stale Toast, do NOT clear new page's selection/errors, and do NOT mutate new page state!
      return;
    }

    if (spellingResetRestoredModeRef.current !== null) {
      return;
    }

    // Close the confirmation dialog & exit current selection immediately so committed reset cannot be resubmitted.
    spellingResetPreviewSeqRef.current += 1;
    spellingResetPreviewLoadingRef.current = false;
    spellingResetPreviewRef.current = null;
    setSpellingResetIntent(null);
    setSpellingResetPreview(null);
    setSpellingResetNotice(null);
    setSpellingResetPreviewError(null);
    setSelectMode(false);
    clearSelection();

    // P1-1 (NB-5): Verify persisted generation BOTH before and after read-only reload
    // BEFORE showing any success Toast, calling refresh(), or updating React state!
    const verifyingState: WordbookSpellingPostCommitState = {
      kind: 'verifying',
      bookId: currentIntent.sourceBookId,
    };
    spellingResetPostCommitRef.current = verifyingState;
    setSpellingResetPostCommit(verifyingState);

    const verifySeq = ++spellingResetVerifySeqRef.current;
    const loadSeqBefore = ++loadSeqRef.current;
    moreSeqRef.current += 1;
    loadingMoreLockRef.current = null;
    const verified = await readVerifiedWordbookAfterReset(
      currentIntent.sourceBookId,
      currentIntent.query,
      currentIntent.generation,
      activeVersionRef.current,
    );

    if (verified.kind === 'generation-changed') {
      if (aliveRef.current) enterSpellingRestoredTerminal('post-commit');
      return;
    }

    if (
      !isSameQueryVisit() ||
      verifySeq !== spellingResetVerifySeqRef.current ||
      spellingResetRestoredModeRef.current !== null
    ) {
      return;
    }
    if (verified.kind === 'generation-unavailable') {
      const nextState: WordbookSpellingPostCommitState = {
        kind: 'generation-unavailable',
        bookId: currentIntent.sourceBookId,
        message: verified.message,
      };
      spellingResetPostCommitRef.current = nextState;
      setSpellingResetPostCommit(nextState);
      return;
    }
    if (verified.kind === 'read-error') {
      const nextState: WordbookSpellingPostCommitState = {
        kind: 'reload-failed',
        bookId: currentIntent.sourceBookId,
        message: verified.message,
      };
      spellingResetPostCommitRef.current = nextState;
      setSpellingResetPostCommit(nextState);
      return;
    }

    // Type E: Confirmed same generation before & after read on the same visit!
    spellingResetPostCommitRef.current = null;
    setSpellingResetPostCommit(null);
    setStats(verified.stats);
    if (
      verified.page &&
      isSameQueryVisit() &&
      loadSeqBefore === loadSeqRef.current
    ) {
      loadedVersionRef.current = {
        bookId: currentIntent.query.bookId,
        version: verified.versionAtFetch,
      };
      applyListPage(currentIntent.query, verified.page);
    }
    void refresh();
    showToast(`已重置 ${formatCount(result.resetCount)} 个单词的拼写状态`);
  });

  const handleTransferTargetPicked = trackAppWrite(async (destination: Wordbook) => {
    if (batchBusyRef.current || resetBusyRef.current || spellingResetBusyRef.current) return;
    if (!transferIntent || !isIntentCurrent(transferIntent)) {
      invalidatePendingIntents();
      showToast('所选词条或词表状态已变化，操作未执行，请重新确认');
      return;
    }

    if (destination.id === transferIntent.sourceBookId) {
      showToast('目标单词本不能与来源单词本相同');
      return;
    }

    if (transferIntent.mode === 'move') {
      const nextMove: PendingMoveIntent = {
        sourceBookId: transferIntent.sourceBookId,
        query: transferIntent.query,
        wordIds: transferIntent.wordIds,
        generation: transferIntent.generation,
        selectionEpoch: transferIntent.selectionEpoch,
        destination,
      };
      setPendingMove(nextMove);
      return;
    }

    batchBusyRef.current = true;
    setBatchBusy(true);
    const { sourceBookId, wordIds, generation: intentGen, query: intentQuery } = transferIntent;
    try {
      const res = await copyWordbookWords(sourceBookId, destination.id, wordIds, intentGen);
      if (aliveRef.current) {
        showToast(formatCopyToast(destination.name, res));
      }
      if (aliveRef.current) {
        if (queryRef.current === intentQuery) {
          setSelectMode(false);
          clearSelection();
        }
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
  });

  const handleConfirmMove = trackAppWrite(async () => {
    if (batchBusyRef.current || resetBusyRef.current || spellingResetBusyRef.current) return;
    if (!pendingMove || !isIntentCurrent(pendingMove)) {
      invalidatePendingIntents();
      showToast('所选词条或词表状态已变化，移动未执行，请重新确认');
      return;
    }
    batchBusyRef.current = true;
    setBatchBusy(true);
    const {
      sourceBookId,
      wordIds,
      destination: destBook,
      generation: intentGen,
      query: intentQuery,
    } = pendingMove;
    try {
      const res = await moveWordbookWords(sourceBookId, destBook.id, wordIds, intentGen);
      if (aliveRef.current) {
        showToast(formatMoveToast(destBook.name, res));
      }
      if (aliveRef.current) {
        if (queryRef.current === intentQuery) {
          setPendingMove(null);
          setSelectMode(false);
          clearSelection();
        }
        await Promise.all([reloadBookAndCurrentList(sourceBookId), refresh()]);
      } else {
        await refresh();
      }
    } catch (err: unknown) {
      if (aliveRef.current) {
        showToast(describeError(err));
        setPendingMove(null);
      }
    } finally {
      batchBusyRef.current = false;
      if (aliveRef.current) {
        setBatchBusy(false);
      }
    }
  });

  const handleConfirmRemove = trackAppWrite(async () => {
    if (batchBusyRef.current || resetBusyRef.current || spellingResetBusyRef.current) return;
    if (!removeIntent || !isIntentCurrent(removeIntent)) {
      invalidatePendingIntents();
      showToast('所选词条或词表状态已变化，移出未执行，请重新确认');
      return;
    }
    batchBusyRef.current = true;
    setBatchBusy(true);
    const { sourceBookId, wordIds, generation: intentGen, query: intentQuery } = removeIntent;
    const sourceBookName = bookRef.current?.name ?? '';
    try {
      const res = await removeWordbookWords(sourceBookId, wordIds, intentGen);
      if (aliveRef.current) {
        showToast(`已从「${sourceBookName}」移出 ${res.removed} 个单词`);
      }
      if (aliveRef.current) {
        if (queryRef.current === intentQuery) {
          setRemoveIntent(null);
          setSelectMode(false);
          clearSelection();
        }
        await Promise.all([reloadBookAndCurrentList(sourceBookId), refresh()]);
      } else {
        await refresh();
      }
    } catch (err: unknown) {
      if (aliveRef.current) {
        showToast(describeError(err));
        setRemoveIntent(null);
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

  const activeResetPreview = resetIntent?.preview ?? null;

  const affectedOtherBooks = useMemo(() => {
    if (!activeResetPreview || !book) return [];
    const otherIds = new Set<string>();
    for (const row of activeResetPreview.affected) {
      for (const wbId of row.wordbookIds) {
        if (wbId !== book.id) {
          otherIds.add(wbId);
        }
      }
    }
    return [...otherIds].map((id) => bookNameById.get(id) ?? id);
  }, [activeResetPreview, book, bookNameById]);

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

  const hasSelection = selectedIds.size > 0;
  const anyBatchBusy = batchBusy || resetBusy || spellingResetBusy;
  const canBatch = listReady && hasSelection && !anyBatchBusy;
  const transferPickerOpen =
    !pendingMove && isIntentCurrent(transferIntent, { allowInFlight: batchBusy });
  const moveConfirmOpen = isIntentCurrent(pendingMove, { allowInFlight: batchBusy });
  const removeConfirmOpen = isIntentCurrent(removeIntent, { allowInFlight: batchBusy });
  const studyConfirmOpen = isIntentCurrent(studyIntent, { allowInFlight: batchBusy });
  const resetDialogOpen = isIntentCurrent(resetIntent, { allowInFlight: resetBusy });
  const spellingResetDialogOpen = isIntentCurrent(spellingResetIntent, {
    allowInFlight: spellingResetBusy || spellingResetPreviewLoading,
  });

  const isCurrentActive = active?.id === book.id;
  const bookTotal = stats?.total ?? 0;
  const isFiltered = Boolean(trimmedSearch) || filter !== 'all';
  const recallPercent = stats
    ? formatPercent(stats.total ? (stats.learned * 100) / stats.total : 0, stats.learned)
    : '0%';
  const spellingPercent = stats
    ? formatPercent(stats.total ? (stats.practiced * 100) / stats.total : 0, stats.practiced)
    : '0%';
  const secondaryFilterLabel = isSecondaryFilterActive
    ? `筛选：${FILTER_LABELS.get(filter) ?? ''}`
    : '更多筛选';

  return (
    <>
      <div className={detailId ? styles.split : undefined}>
        <div className={embedded ? styles.embedded : styles.listPane}>
          {!embedded && (
            <NavBar
              title={book.name}
              fallbackPath="/books"
              trailing={
                <>
                  <IconButton
                    icon="search"
                    aria-label="查单词"
                    onClick={() => void navigate('/search')}
                  />
                  <IconButton
                    icon="more"
                    aria-label="单词本更多操作"
                    onClick={() => setMenuOpen(true)}
                  />
                </>
              }
            />
          )}

          <div className={styles.page}>
            {error && <InlineMessage tone="error">{error}</InlineMessage>}
            {spellingResetRestoredMode === 'post-commit' ? (
              <InlineMessage tone="error">
                <div className={styles.inlineRetryRow}>
                  <span>
                    数据已恢复，刚才提交的重置可能已被恢复覆盖。请重新打开页面并核对当前数据。
                  </span>
                  <Button
                    variant="secondary"
                    compact
                    onClick={() => void navigate('/', { replace: true })}
                  >
                    重新打开首页
                  </Button>
                </div>
              </InlineMessage>
            ) : spellingResetRestoredMode === 'pre-commit' ? (
              <InlineMessage tone="error">
                <div className={styles.inlineRetryRow}>
                  <span>
                    数据已恢复，旧操作未执行。请重新打开页面并核对当前数据。
                  </span>
                  <Button
                    variant="secondary"
                    compact
                    onClick={() => void navigate('/', { replace: true })}
                  >
                    重新打开首页
                  </Button>
                </div>
              </InlineMessage>
            ) : spellingResetPostCommit?.kind === 'verifying' &&
              spellingResetPostCommit.bookId === book.id ? (
              <InlineMessage tone="info">
                <span>正在核对最新拼写状态…</span>
              </InlineMessage>
            ) : spellingResetPostCommit?.kind === 'generation-unavailable' &&
              spellingResetPostCommit.bookId === book.id ? (
              <InlineMessage tone="warning">
                <div className={styles.inlineRetryRow}>
                  <span>
                    重置已提交，但暂时无法核实当前数据代次（{spellingResetPostCommit.message}
                    ）。请勿重复重置，请关闭旧版页面或点击右侧进行只读核对。
                  </span>
                  <Button
                    variant="secondary"
                    compact
                    busy={recheckingAfterReset}
                    onClick={() => void handleRetryPostResetReload()}
                  >
                    重新核对状态
                  </Button>
                </div>
              </InlineMessage>
            ) : spellingResetPostCommit?.kind === 'reload-failed' &&
              spellingResetPostCommit.bookId === book.id ? (
              <InlineMessage tone="warning">
                <div className={styles.inlineRetryRow}>
                  <span>
                    重置已提交，当前状态暂时无法重新读取（{spellingResetPostCommit.message}
                    ）。请勿重复重置，点击右侧进行只读重新核对。
                  </span>
                  <Button
                    variant="secondary"
                    compact
                    busy={recheckingAfterReset}
                    onClick={() => void handleRetryPostResetReload()}
                  >
                    重新核对状态
                  </Button>
                </div>
              </InlineMessage>
            ) : null}

            <section className={styles.overviewCard} aria-label="词本进度概览">
              <div className={styles.statusRow}>
                <div className={styles.statusMeta}>
                  {isCurrentActive ? (
                    <Tag tone="primary">当前学习词本</Tag>
                  ) : (
                    <Tag tone="warning">{embedded ? `仅浏览 · ${book.name}` : '仅浏览'}</Tag>
                  )}
                  {stats && (
                    <span className={styles.totalCount}>共 {formatCount(stats.total)} 词</span>
                  )}
                  {!isCurrentActive && active && (
                    <span className={styles.activeHint}>当前学习本：{active.name}</span>
                  )}
                </div>
                <div className={styles.statusActions}>
                  {!isCurrentActive && (
                    <Button
                      variant="secondary"
                      compact
                      busy={settingActive}
                      disabled={settingActive || deletingBook}
                      onClick={() => void handleSetActive()}
                    >
                      设为当前学习本
                    </Button>
                  )}
                  {embedded && (
                    <IconButton
                      icon="more"
                      aria-label="单词本更多操作"
                      onClick={() => setMenuOpen(true)}
                    />
                  )}
                </div>
              </div>

              {stats && (
                <div className={styles.progressGrid}>
                  <div className={styles.progressItem}>
                    <div className={styles.progressHead}>
                      <span>背诵进度</span>
                      <span>
                        {formatCount(stats.learned)} / {formatCount(stats.total)}（{recallPercent}）
                      </span>
                    </div>
                    <ProgressBar value={stats.learned} max={stats.total || 1} label="背诵进度" />
                  </div>
                  <div className={styles.progressItem}>
                    <div className={styles.progressHead}>
                      <span>拼写进度</span>
                      <span>
                        {formatCount(stats.practiced)} / {formatCount(stats.total)}（{spellingPercent}）
                      </span>
                    </div>
                    <ProgressBar value={stats.practiced} max={stats.total || 1} label="拼写进度" />
                  </div>
                </div>
              )}
            </section>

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
                    disabled={anyBatchBusy}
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

                <div className={styles.filterSection} role="group" aria-label="词表状态筛选">
                  <div className={styles.primaryFilterBar}>
                    {PRIMARY_FILTERS.map((opt) => {
                      const activeFilter = filter === opt.value;
                      const count = getExactFilterCount(stats, opt.value);
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={activeFilter}
                          className={[
                            styles.primaryFilterBtn,
                            activeFilter ? styles.primaryFilterBtnActive : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          onClick={() => handleSelectFilter(opt.value)}
                        >
                          <span>{opt.label}</span>
                          {count !== null && (
                            <>
                              {' '}
                              <span className={styles.filterCount}>{formatCount(count)}</span>
                            </>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  <div className={styles.controlsRow}>
                    <button
                      type="button"
                      className={[
                        styles.moreFilterBtn,
                        isSecondaryFilterActive ? styles.moreFilterBtnActive : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      aria-expanded={moreFiltersOpen}
                      aria-controls={secondaryFiltersId}
                      onClick={() => setMoreFiltersOpen((prev) => !prev)}
                    >
                      <span>{secondaryFilterLabel}</span>
                      <Icon
                        name="chevronDown"
                        size={15}
                        className={[
                          styles.moreChevron,
                          moreFiltersOpen ? styles.moreChevronOpen : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      />
                    </button>

                    <div className={styles.sortCluster}>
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
                  </div>

                  {moreFiltersOpen && (
                    <div id={secondaryFiltersId} className={styles.secondaryFilterPanel}>
                      <div className={styles.secondaryGroup}>
                        <span className={styles.secondaryLabel}>背诵</span>
                        <div className={styles.secondaryChips}>
                          {SECONDARY_RECALL_FILTERS.map((opt) => {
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
                      </div>

                      <div className={styles.secondaryGroup}>
                        <span className={styles.secondaryLabel}>拼写</span>
                        <div className={styles.secondaryChips}>
                          {SECONDARY_SPELLING_FILTERS.map((opt) => {
                            const activeFilter = filter === opt.value;
                            const count = getExactFilterCount(stats, opt.value);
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
                                <span>{opt.label}</span>
                                {count !== null && (
                                  <>
                                    {' '}
                                    <span className={styles.chipCount}>{formatCount(count)}</span>
                                  </>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}

            {selectMode && (
              <div className={styles.selectHeader} role="region" aria-label="批量选择控制">
                <div className={styles.selectTopRow}>
                  <div className={styles.selectStatus}>
                    <strong className={styles.selectCount}>已选 {formatCount(selectedIds.size)}</strong>
                    <span className={styles.selectScope}>
                      已加载 {formatCount(items.length)} / 共 {formatCount(totalItems)} 项
                    </span>
                  </div>
                  <div className={styles.selectHeaderBtns}>
                    <Button
                      variant="plain"
                      compact
                      disabled={!listReady || items.length === 0 || allVisibleSelected || anyBatchBusy}
                      onClick={selectAllLoaded}
                    >
                      全选当前已加载
                    </Button>
                    <Button
                      variant="plain"
                      compact
                      disabled={!listReady || selectedIds.size === 0 || anyBatchBusy}
                      onClick={clearSelectedOnly}
                    >
                      清空选择
                    </Button>
                    <Button
                      variant="plain"
                      compact
                      disabled={anyBatchBusy}
                      onClick={exitSelectMode}
                    >
                      取消
                    </Button>
                  </div>
                </div>
                {page && items.length < totalItems && (
                  <p className={styles.selectRangeNote}>
                    全选仅作用于当前已加载的 {formatCount(items.length)} 项，尚未加载的{' '}
                    {formatCount(totalItems - items.length)} 项不会被自动纳入批量操作。
                  </p>
                )}
              </div>
            )}

            {bookTotal > 0 && isFiltered && page && (
              <p className={styles.searchSummary} role="status">
                <span>共匹配 {formatCount(totalItems)} 条</span>
                {trimmedSearch && (
                  <span className={styles.searchScopeHint}>
                    {' '}
                    · 当前搜索结果（上方分类数字为全本统计）
                  </span>
                )}
              </p>
            )}

            {bookTotal === 0 ? (
              <EmptyState
                icon="book"
                title="这个单词本还没有单词"
                description="可以手动添加或批量导入词表，或在查词时把单词加入本单词本。"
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
                  <Button
                    variant="secondary"
                    onClick={() => {
                      if (query) void loadFirstPage(query);
                    }}
                  >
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
                      disabled={selectMode && (!listReady || anyBatchBusy)}
                      className={styles.memberRow}
                      onClick={(event) => {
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
                  disabled={!listReady || anyBatchBusy}
                  onClick={() => void handleLoadMore()}
                >
                  加载更多（已显示 {formatCount(items.length)} / {formatCount(totalItems)}）
                </Button>
              </div>
            )}

            {selectMode && (
              <div className={styles.stickyBar} role="toolbar" aria-label="批量成员操作">
                <div className={styles.stickyContext}>
                  来源词本：「{book.name}」 · 已选 {formatCount(selectedIds.size)} 项
                </div>
                <div className={styles.stickyGrid}>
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
                  <Button
                    variant="secondary"
                    compact
                    disabled={!canBatch}
                    onClick={() => triggerStudyAction('spelling')}
                  >
                    拼写所选
                  </Button>
                  <Button
                    variant="secondary"
                    compact
                    disabled={!canBatch}
                    onClick={() => openTransferPicker('copy')}
                  >
                    复制到…
                  </Button>
                  <Button
                    variant="secondary"
                    compact
                    disabled={!canBatch}
                    onClick={() => openTransferPicker('move')}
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
                    disabled={
                      !canBatch ||
                      spellingResetRestoredMode !== null ||
                      spellingResetPostCommit !== null
                    }
                    onClick={handleOpenSpellingResetPreview}
                  >
                    重置拼写
                  </Button>
                  <Button
                    variant="dangerTint"
                    compact
                    disabled={!canBatch}
                    onClick={openRemoveConfirm}
                  >
                    移出
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>

        {detailId && (
          <ResponsivePanel
            className={styles.detail}
            label="词条详情"
            key={detailId}
            trigger={detailTrigger}
            onClose={closeDetail}
          >
            <MemberDetail
              bookId={book.id}
              wordId={detailId}
              onClose={closeDetail}
              onSpellingReset={() => {
                const targetBookId = book.id;
                const startBookVisit = bookVisitSeqRef.current;
                const startQuery = queryRef.current;
                const startQueryVisit = queryVisitSeqRef.current;
                const loadSeqBefore = ++loadSeqRef.current;
                moreSeqRef.current += 1;
                loadingMoreLockRef.current = null;
                void readVerifiedWordbookAfterReset(
                  targetBookId,
                  startQuery?.bookId === targetBookId ? startQuery : null,
                  generationRef.current,
                  activeVersionRef.current,
                ).then((verified) => {
                  if (aliveRef.current && verified.kind === 'generation-changed') {
                    enterSpellingRestoredTerminal('post-commit');
                    return;
                  }
                  if (
                    !aliveRef.current ||
                    startBookVisit !== bookVisitSeqRef.current ||
                    bookRef.current?.id !== targetBookId ||
                    spellingResetRestoredModeRef.current !== null ||
                    verified.kind !== 'ok'
                  ) {
                    return;
                  }
                  setStats(verified.stats);
                  if (
                    verified.page &&
                    startQuery &&
                    startQueryVisit === queryVisitSeqRef.current &&
                    queryRef.current === startQuery &&
                    loadSeqBefore === loadSeqRef.current
                  ) {
                    loadedVersionRef.current = {
                      bookId: startQuery.bookId,
                      version: verified.versionAtFetch,
                    };
                    applyListPage(startQuery, verified.page);
                  }
                  void refresh();
                });
              }}
            />
          </ResponsivePanel>
        )}
      </div>

      <Sheet open={menuOpen} title={book.name} onClose={() => setMenuOpen(false)}>
        <div className={styles.menuList}>
          {!isCurrentActive && (
            <ListRow
              title="设为当前学习本"
              leading={<Icon name="check" size={18} />}
              disabled={settingActive}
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
            title="导入单词"
            subtitle="手动添加单个单词、批量粘贴或导入文件"
            leading={<Icon name="file" size={18} />}
            onClick={() => {
              setMenuOpen(false);
              void navigate(bookImportPath(book.id));
            }}
          />
          <ListRow
            title="导出单词本"
            subtitle="导出为 TXT 纯词表或 CSV 表格（仅供查看或归档）"
            leading={<Icon name="download" size={18} />}
            onClick={() => {
              setMenuOpen(false);
              setExportOpen(true);
            }}
          />
          <ListRow
            title="新建自定义词条"
            subtitle="词典未收录的单词可自行编写释义"
            leading={<Icon name="plus" size={18} />}
            onClick={() => {
              setMenuOpen(false);
              void navigate('/custom/new');
            }}
          />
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

      <WordbookExportSheet
        open={exportOpen}
        wordbookId={book.id}
        wordbookName={book.name}
        isActiveWordbook={isCurrentActive}
        onClose={() => setExportOpen(false)}
      />

      <Sheet
        open={renameOpen}
        title="重命名单词本"
        busy={renaming}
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
        open={resetDialogOpen}
        title="确认重置背诵状态"
        busy={resetBusy}
        onClose={() => {
          if (!resetBusy) {
            setResetIntent(null);
            setResetNotice(null);
          }
        }}
      >
        {activeResetPreview && (
          <div className={styles.resetDialogBody}>
            {resetNotice && <InlineMessage tone="warning">{resetNotice}</InlineMessage>}

            <p className={styles.resetSummary}>
              将清除 <strong>{formatCount(activeResetPreview.affected.length)}</strong> 个单词的当前背诵进度与复习排程，恢复为未学习状态。
              {activeResetPreview.unchanged > 0
                ? `（另有 ${formatCount(activeResetPreview.unchanged)} 个未学习单词无需重置）`
                : ''}
            </p>

            <ul className={styles.resetWordList} aria-label="将重置的单词">
              {activeResetPreview.affected.map(({ wordId }) => (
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
              {activeResetPreview.pendingItems > 0
                ? `将从进行中的背诵会话移除 ${formatCount(activeResetPreview.pendingItems)} 项未评分待办。`
                : '0 项（不影响进行中的会话队列）。'}
            </p>

            {activeResetPreview.missing.length > 0 && (
              <p className={styles.resetDetailLine}>
                注：有 {formatCount(activeResetPreview.missing.length)} 个所选单词已不在当前单词本中，已自动跳过。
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
                  setResetIntent(null);
                  setResetNotice(null);
                }}
              >
                取消
              </Button>
            </div>
          </div>
        )}
      </Sheet>

      <SpellingResetSheet
        open={spellingResetDialogOpen}
        mode="batch"
        sourceBookName={book.name}
        loadingPreview={spellingResetPreviewLoading}
        preview={spellingResetPreview}
        previewError={spellingResetPreviewError}
        generationExpired={spellingResetRestoredMode !== null}
        generationUnavailableMessage={spellingResetGenUnavailable}
        notice={spellingResetNotice}
        busy={spellingResetBusy}
        confirmDisabled={!listReady}
        onRetryPreview={() => {
          if (spellingResetIntent) {
            void loadSpellingResetPreview(spellingResetIntent);
          }
        }}
        onReloadPreviewAfterAbandon={async () => {
          if (!spellingResetIntent) return;
          const prevResettableIds = spellingResetPreview?.resettableWordIds ?? null;
          const prevMissingCount = spellingResetPreview?.missingCount ?? null;
          const updated = await loadSpellingResetPreview(spellingResetIntent, {
            keepExistingPreview: false,
            throwOnError: true,
          });
          if (!updated) return;
          const scopeChanged =
            prevResettableIds !== null &&
            (updated.resettableWordIds.length !== prevResettableIds.length ||
              updated.resettableWordIds.some((id, idx) => id !== prevResettableIds[idx]) ||
              updated.missingCount !== prevMissingCount);
          if (updated.blockingActiveSessions.length > 0) {
            setSpellingResetNotice(
              '已放弃所选拼写轮次，但仍有其他未完成的拼写轮次包含目标单词，需全部处理后才能重置。',
            );
          } else if (updated.resettableCount === 0) {
            setSpellingResetNotice(
              '已放弃所选拼写轮次。重新核对后，所选单词当前已无需要重置的拼写状态。',
            );
          } else if (scopeChanged) {
            setSpellingResetNotice(
              '已放弃所选拼写轮次。重新核对发现目标单词或词本成员已发生变化，请仔细核对最新影响范围后再次确认是否重置拼写状态。',
            );
          } else {
            setSpellingResetNotice(
              '已放弃所选拼写轮次，并已重新核对影响范围。请再次确认是否重置拼写状态。',
            );
          }
        }}
        onBlockingSessionResolvedExternally={() => {
          if (spellingResetIntent) {
            void loadSpellingResetPreview(spellingResetIntent);
          }
        }}
        onAbandonGenerationChanged={() => {
          // Lock outer reset sheet without unmounting it so nested AbandonSessionSheet
          // stays visible to show its exact restore notice.
          enterSpellingRestoredTerminal('pre-commit');
        }}
        onConfirm={() => void handleConfirmSpellingReset()}
        onClose={handleCloseSpellingReset}
      />

      <WordbookPicker
        open={transferPickerOpen}
        title={transferIntent?.mode === 'move' ? '移动到其他单词本' : '复制到其他单词本'}
        subtitle={
          transferIntent
            ? `来源词本：「${book.name}」· 已选 ${formatCount(transferIntent.wordIds.length)} 个单词`
            : undefined
        }
        excludeId={book.id}
        emptyHint="需要另一个单词本才能操作，可在下方直接新建。"
        onSelect={handleTransferTargetPicked}
        onClose={() => setTransferIntent(null)}
      />

      <ConfirmDialog
        open={studyConfirmOpen}
        title={
          studyIntent?.mode === 'spelling' ? '切换当前单词本并设置拼写？' : '切换当前单词本并开始学习？'
        }
        description={`「${book.name}」目前不是当前学习单词本。确认后将把它设为当前单词本并${selectedStudyLabels[studyIntent?.mode ?? 'selected']}（原单词本的未完成断点会保留）。`}
        confirmLabel="切换并开始"
        busy={batchBusy}
        onConfirm={() => {
          if (studyIntent) {
            void runStudyForSelection(studyIntent, true);
          }
        }}
        onCancel={() => setStudyIntent(null)}
      />

      <ConfirmDialog
        open={moveConfirmOpen}
        title="移动单词"
        description={
          pendingMove
            ? `将所选 ${formatCount(pendingMove.wordIds.length)} 个单词从「${book.name}」移动到「${pendingMove.destination.name}」？移动后会从来源词本移出，学习记录、笔记和其他单词本不受影响。`
            : ''
        }
        confirmLabel="确认移动"
        busy={batchBusy}
        onConfirm={() => void handleConfirmMove()}
        onCancel={() => {
          setPendingMove(null);
        }}
      />

      <ConfirmDialog
        open={removeConfirmOpen}
        title={`从「${book.name}」移出 ${formatCount(removeIntent?.wordIds.length ?? 0)} 个单词？`}
        description="仅移出当前单词本的成员关系。学习记录、笔记、自定义词条和其他单词本不受影响。"
        confirmLabel="移出"
        danger
        busy={batchBusy}
        onConfirm={() => void handleConfirmRemove()}
        onCancel={() => setRemoveIntent(null)}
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

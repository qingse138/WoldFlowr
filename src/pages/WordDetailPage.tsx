import { RecallResetSheet, type RecallDialog } from '../components/RecallResetSheet';
import { previewSingleRecallReset, resetSingleRecall, RecallResetError } from '../services/recall-reset';
import { useCallback, useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EmptyState } from '../components/EmptyState';
import {
  customEditPath,
  describeError,
  formatCount,
  formatDateTime,
  isWordId,
  recallRatingLabel,
  spellingStatusLabel,
  splitLines,
  tagLabel,
} from '../components/format';
import { InlineMessage } from '../components/InlineMessage';
import { NavBar } from '../components/NavBar';
import { PronounceButtons } from '../components/PronounceButtons';
import { SegmentedControl } from '../components/SegmentedControl';
import { SpellingResetSheet } from '../components/SpellingResetSheet';
import { Spinner } from '../components/Spinner';
import { Tag } from '../components/Tag';
import { TextArea } from '../components/TextField';
import { useToast } from '../components/Toast';
import { WordbookPicker } from '../components/WordbookPicker';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { useSettings } from '../hooks/useSettings';
import { useWordbooks } from '../hooks/useWordbooks';
import { trackAppWrite } from '../lib/app-writes';
import { now } from '../lib/clock';
import { spellingMasteryStreak } from '../lib/spelling';
import {
  DataGenerationError,
  getDataGeneration,
  type DataGeneration,
} from '../services/data-generation';
import {
  deleteCustomWord,
  deleteWordNote,
  DictionaryError,
  getWordDetails,
  saveWordNote,
  type WordDetails,
} from '../services/dictionary';
import {
  previewSpellingReset,
  resetSpellingState,
  SpellingResetError,
  type SpellingResetPreview,
} from '../services/spelling-reset';
import type { AbandonSessionResult } from '../services/session-abandon';
import {
  getWordLearningHistory,
  type WordLearningHistory,
} from '../services/word-learning-history';
import {
  addWordbookWords,
  getActiveWordbook,
  listWordbooksForWord,
  WordbookError,
  type WordWordbookMembership,
} from '../services/wordbooks';
import type {
  FsrsCardState,
  FsrsMemoryState,
  SpellingReview,
  SpellingStatus,
  Timestamp,
  Wordbook,
  WordId,
  WordNote,
} from '../types';
import styles from './WordDetailPage.module.css';

const HISTORY_PAGE_SIZE = 20;
const FIRST_HISTORY_PAGE = { offset: 0, limit: HISTORY_PAGE_SIZE };
const OTHER_HISTORY_PAGE = { limit: 1 };
const spellingRatingLabels: Record<SpellingReview['rating'], string> = {
  Again: '拼错',
  Hard: '提示后拼对',
  Good: '无提示拼对',
};

type RecallState = RecallDialog | { phase: 'checking' } |
  { phase: 'unverified'; message: string } | { phase: 'restored'; message: string } | null;

type HistoryKind = 'recall' | 'spelling';
type HistoryFilter = 'all' | 'recall' | 'spelling';

interface HistoryRow {
  id: string;
  label: string;
  task?: string;
  reviewedAt: SpellingReview['reviewedAt'];
  studyDate: SpellingReview['studyDate'];
}

type VerifiedNoteRead =
  | { kind: 'ok'; note: WordNote | null }
  | { kind: 'generation-changed' }
  | { kind: 'generation-unavailable'; message: string }
  | { kind: 'read-error'; message: string };

type VerifiedWordHistoryRead =
  | { kind: 'ok'; history: WordLearningHistory }
  | { kind: 'generation-changed' }
  | { kind: 'generation-unavailable'; message: string }
  | { kind: 'read-error'; message: string };

type PostCommitSpellingState =
  | { kind: 'verifying' }
  | { kind: 'generation-unavailable'; message: string }
  | { kind: 'reload-failed'; message: string };

type SpellingResetRestoredMode = 'pre-commit' | 'post-commit';

type NoteConflictState =
  | { kind: 'read-failed'; message: string }
  | { kind: 'loaded'; note: WordNote | null };

type MembershipsState =
  | { kind: 'loading' }
  | { kind: 'ready'; items: WordWordbookMembership[] }
  | { kind: 'error'; message: string }
  | { kind: 'generation-changed'; message: string };

function cloneNote(note: WordNote | null): WordNote | null {
  return note ? { ...note, examples: [...note.examples] } : null;
}

function isValidTimestamp(value: Timestamp | null | undefined): value is Timestamp {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function sameNoteSnapshot(left: WordNote | null, right: WordNote | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.wordId !== right.wordId ||
    left.text !== right.text ||
    left.updatedAt !== right.updatedAt ||
    left.examples.length !== right.examples.length
  ) {
    return false;
  }
  return left.examples.every((item, index) => item === right.examples[index]);
}

function sameExamples(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((item, index) => item === right[index]);
}

async function readVerifiedLatestNote(
  targetWordId: WordId,
  targetGeneration: DataGeneration,
): Promise<VerifiedNoteRead> {
  let latestDetails: Awaited<ReturnType<typeof getWordDetails>>;
  try {
    // Always verify persisted generation sequentially after business read.
    latestDetails = await getWordDetails(targetWordId);
  } catch (err: unknown) {
    return { kind: 'read-error', message: describeError(err) };
  }
  try {
    const liveGeneration = await getDataGeneration();
    if (liveGeneration !== targetGeneration) {
      return { kind: 'generation-changed' };
    }
  } catch (err: unknown) {
    if (err instanceof DataGenerationError && err.code === 'generation-changed') {
      return { kind: 'generation-changed' };
    }
    return { kind: 'generation-unavailable', message: describeError(err) };
  }
  return { kind: 'ok', note: cloneNote(latestDetails?.note ?? null) };
}

async function readVerifiedWordHistory(
  targetWordId: WordId,
  expectedGeneration: DataGeneration,
): Promise<VerifiedWordHistoryRead> {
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

  let freshHistory: WordLearningHistory;
  try {
    freshHistory = await getWordLearningHistory(targetWordId, {
      recall: FIRST_HISTORY_PAGE,
      spelling: FIRST_HISTORY_PAGE,
    });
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

  return { kind: 'ok', history: freshHistory };
}

function wordDetailConflictMessage(latest: WordNote | null, expected: WordNote | null): string {
  if (latest === null) {
    return '笔记已在其他页面被删除，已保留当前草稿。点击「加载最新笔记」确认后再继续编辑。';
  }
  if (expected === null) {
    return '该词条已在其他页面新建笔记，已保留当前草稿且未覆盖他页内容。请先加载最新笔记后再重新编辑。';
  }
  return '笔记已在其他页面修改，已保留当前草稿且未覆盖他页更改。请先加载最新笔记后再重新编辑。';
}

function extendHistory<T>(
  previous: { items: T[] },
  next: { total: number; items: T[] },
  fromStart: boolean,
) {
  return fromStart ? next : { total: next.total, items: [...previous.items, ...next.items] };
}

function spellingStatusTone(status: SpellingStatus): 'default' | 'primary' | 'warning' {
  switch (status) {
    case 'mastered':
    case 'correct':
      return 'primary';
    case 'incorrect':
      return 'warning';
    case 'unpracticed':
      return 'default';
  }
}

function spellingSubmissionMeta(item: SpellingReview): string | undefined {
  if (!item.submission) return undefined;
  const sourceLabel = item.submission.source === 'daily' ? '每日拼写' : '主动练习';
  const hintCount = item.submission.hintsUsed.length;
  return hintCount > 0 ? `${sourceLabel} · 提示 ${hintCount} 次` : sourceLabel;
}

function FsrsDetailsGrid({ fsrs, includeLapses = false }: { fsrs: FsrsCardState; includeLapses?: boolean }) {
  return (
    <div className={styles.fsrsGrid}>
      <div className={styles.fsrsItem}>
        <span className={styles.fieldLabel}>稳定性 (Stability)</span>
        <span className={styles.metricVal}>{fsrs.stability.toFixed(2)} 天</span>
      </div>
      <div className={styles.fsrsItem}>
        <span className={styles.fieldLabel}>难度 (Difficulty)</span>
        <span className={styles.metricVal}>{fsrs.difficulty.toFixed(2)}</span>
      </div>
      <div className={styles.fsrsItem}>
        <span className={styles.fieldLabel}>FSRS 状态</span>
        <span className={styles.metricVal}>{fsrsStateLabel(fsrs.state)}</span>
      </div>
      <div className={styles.fsrsItem}>
        <span className={styles.fieldLabel}>累计评分次数</span>
        <span className={styles.metricVal}>{formatCount(fsrs.reps)}</span>
      </div>
      {includeLapses && (
        <div className={styles.fsrsItem}>
          <span className={styles.fieldLabel}>遗忘次数</span>
          <span className={styles.metricVal}>{formatCount(fsrs.lapses)}</span>
        </div>
      )}
      <div className={styles.fsrsItem}>
        <span className={styles.fieldLabel}>计划间隔</span>
        <span className={styles.metricVal}>{formatCount(fsrs.scheduledDays)} 天</span>
      </div>
      <div className={styles.fsrsItem}>
        <span className={styles.fieldLabel}>距上次间隔</span>
        <span className={styles.metricVal}>{formatCount(fsrs.elapsedDays)} 天</span>
      </div>
    </div>
  );
}

function HistoryList({
  title,
  moreLabel,
  rows,
  total,
  busy,
  error,
  onLoadMore,
  disabled,
}: {
  title: string;
  moreLabel: string;
  rows: HistoryRow[];
  total: number;
  busy: boolean;
  error: string | null;
  onLoadMore: () => void;
  disabled: boolean;
}) {
  return (
    <section className={styles.historyBlock} aria-label={title}>
      <h3 className={styles.historyTitle}>
        {title}（共 {formatCount(total)} 条）
      </h3>
      {rows.length === 0 ? (
        <p className={styles.emptyHint}>暂无{title}。</p>
      ) : (
        <>
          <ul className={styles.historyList}>
            {rows.map((row) => (
              <li key={row.id} className={styles.historyRow}>
                <div className={styles.historyMain}>
                  <span className={styles.historyRating}>{row.label}</span>
                  {row.task && <span className={styles.historyTask}>{row.task}</span>}
                </div>
                <div className={styles.historyMeta}>
                  <span>{formatDateTime(row.reviewedAt)}</span>
                  <span>学习日 {row.studyDate}</span>
                </div>
              </li>
            ))}
          </ul>
          {error && (
            <InlineMessage tone="error">
              <div className={styles.inlineRetryRow}>
                <span>加载更多失败：{error}</span>
                <Button variant="secondary" compact busy={busy} disabled={disabled} onClick={onLoadMore}>
                  重试加载
                </Button>
              </div>
            </InlineMessage>
          )}
          {rows.length < total && (
            <div className={styles.historyMoreWrap}>
              <Button variant="secondary" compact busy={busy} disabled={disabled} onClick={onLoadMore}>
                {moreLabel}（已显示 {formatCount(rows.length)} / {formatCount(total)}）
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function fsrsStateLabel(state: FsrsMemoryState): string {
  switch (state) {
    case 'new':
      return '未学习 (new)';
    case 'learning':
      return '学习中 (learning)';
    case 'review':
      return '复习阶段 (review)';
    case 'relearning':
      return '重学中 (relearning)';
  }
}

function historySourceLabel(
  item: WordLearningHistory['recall']['items'][number],
): string {
  const base =
    item.task === 'new'
      ? '新学'
      : item.task === 'earlyReview'
        ? '提前复习'
        : '到期复习';
  if (item.source === 'selected') {
    return `${base} · 指定词`;
  }
  return base;
}

function renderMeaningLine(line: string, index: number, className: string) {
  const match = /^([a-z]{1,5}\.)\s+(.+)$/i.exec(line);
  if (match) {
    return (
      <p key={`${index}-${line}`} className={className}>
        <span className={styles.posPrefix}>{match[1]}</span>
        <span>{match[2]}</span>
      </p>
    );
  }
  return (
    <p key={`${index}-${line}`} className={className}>
      {line}
    </p>
  );
}

// WebKit does not focus buttons on pointer activation. Give the dialog a
// reliable return target for both pointer and keyboard entry.
function openDialog(open: () => void) {
  return (event: MouseEvent<HTMLButtonElement>) => {
    event.currentTarget.focus({ preventScroll: true });
    open();
  };
}

export function WordDetailPage() {
  const { wordId: rawWordId } = useParams();
  const wordId = isWordId(rawWordId) ? rawWordId : null;
  return <WordDetail key={wordId ?? 'invalid'} validWordId={wordId} />;
}

export function WordDetail({
  validWordId,
  onClose,
  hideNavBar = false,
  onSpellingReset,
  onSessionAbandoned,
}: {
  validWordId: WordId | null;
  onClose?: () => void;
  hideNavBar?: boolean;
  onSpellingReset?: () => void;
  onSessionAbandoned?: (result: AbandonSessionResult) => void;
}) {
  const generation = useDataGeneration();
  const navigate = useNavigate();
  const location = useLocation();
  const { settings } = useSettings();
  const { view } = useDictionaryStatus();
  const { active, refresh: refreshWordbooks } = useWordbooks();
  const { showToast } = useToast();

  const [details, setDetails] = useState<WordDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [history, setHistory] = useState<WordLearningHistory | null>(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyLoadingMore, setHistoryLoadingMore] = useState({ recall: false, spelling: false });
  const [historyMoreError, setHistoryMoreError] = useState<{
    recall: string | null;
    spelling: string | null;
  }>({ recall: null, spelling: null });
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all');
  const [fsrsExpanded, setFsrsExpanded] = useState(false);
  const [spellingFsrsExpanded, setSpellingFsrsExpanded] = useState(false);

  const [addingActive, setAddingActive] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const addingActiveRef = useRef(false);

  const [memberships, setMemberships] = useState<MembershipsState>({ kind: 'loading' });
  const membershipSeqRef = useRef(0);
  const membershipInFlightWordRef = useRef<WordId | null>(null);
  const membershipPendingRefreshWordRef = useRef<WordId | null>(null);

  const [deleteCustomOpen, setDeleteCustomOpen] = useState(false);
  const [deletingCustom, setDeletingCustom] = useState(false);
  const [customDeleteError, setCustomDeleteError] = useState<string | null>(null);
  const deletingCustomRef = useRef(false);

  const [editingNote, setEditingNote] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [examplesText, setExamplesText] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [noteConflict, setNoteConflict] = useState<NoteConflictState | null>(null);
  const [noteGenerationExpired, setNoteGenerationExpired] = useState(false);
  const [noteToDelete, setNoteToDelete] = useState<WordNote | null>(null);
  const [deletingNote, setDeletingNote] = useState(false);
  const noteActionRef = useRef(false);
  const noteAtEditRef = useRef<WordNote | null>(null);

  const [recall, setRecall] = useState<RecallState>(null);
  const recallRef = useRef<RecallState>(null);
  const spellDialogRef = useRef(false);
  const [spellingResetOpen, setSpellingResetOpen] = useState(false);
  const [spellingResetPreview, setSpellingResetPreview] = useState<SpellingResetPreview | null>(null);
  const [spellingResetLoading, setSpellingResetLoading] = useState(false);
  const [spellingResetError, setSpellingResetError] = useState<string | null>(null);
  const [spellingResetNotice, setSpellingResetNotice] = useState<string | null>(null);
  const [spellingResetRestoredMode, setSpellingResetRestoredMode] =
    useState<SpellingResetRestoredMode | null>(null);
  const [spellingResetGenUnavailable, setSpellingResetGenUnavailable] = useState<string | null>(null);
  const [spellingResetBusy, setSpellingResetBusy] = useState(false);
  const [spellingResetPostCommit, setSpellingResetPostCommit] =
    useState<PostCommitSpellingState | null>(null);
  const [recheckingSpellingAfterReset, setRecheckingSpellingAfterReset] = useState(false);
  const spellingResetBusyRef = useRef(false);
  const spellingResetPreviewLoadingRef = useRef(false);
  const spellingResetPreviewRef = useRef<SpellingResetPreview | null>(null);
  const spellingResetRestoredModeRef = useRef<SpellingResetRestoredMode | null>(null);
  const spellingResetGenUnavailableRef = useRef<string | null>(null);
  const spellingResetPostCommitRef = useRef<PostCommitSpellingState | null>(null);
  const spellingResetSessionSeqRef = useRef(0);
  const spellingResetPreviewSeqRef = useRef(0);
  const spellingResetOpSeqRef = useRef(0);
  const spellingResetActiveOpSeqRef = useRef<number | null>(null);
  const wordVisitSeqRef = useRef(0);

  const aliveRef = useRef(true);
  const currentWordIdRef = useRef<WordId | null>(validWordId);
  currentWordIdRef.current = validWordId;
  const noteSessionSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const historySeqRef = useRef(0);
  const historyMoreLocksRef = useRef(new Set<HistoryKind>());
  const historyMoreSeqRef = useRef<Record<HistoryKind, number>>({ recall: 0, spelling: 0 });
  const historyPageSeqRef = useRef(0);
  const latestCardPageRef = useRef(0);
  const editingNoteRef = useRef(false);
  editingNoteRef.current = editingNote;
  const activeVersionRef = useRef<string | null>(view.activeVersion);
  activeVersionRef.current = view.activeVersion;
  const loadedSnapshotRef = useRef<{ wordId: WordId; version: string | null } | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      wordVisitSeqRef.current += 1;
      historySeqRef.current += 1;
      noteSessionSeqRef.current += 1;
      spellingResetSessionSeqRef.current += 1;
      spellingResetPreviewSeqRef.current += 1;
      spellingResetPreviewLoadingRef.current = false;
      spellingResetPreviewRef.current = null;
      membershipSeqRef.current += 1;
      membershipInFlightWordRef.current = null;
      membershipPendingRefreshWordRef.current = null;
    };
  }, []);

  const loadDetails = useCallback(async (id: WordId) => {
    const seq = ++detailSeqRef.current;
    const versionAtFetch = activeVersionRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const result = await getWordDetails(id);
      if (!aliveRef.current || seq !== detailSeqRef.current) return;
      loadedSnapshotRef.current = { wordId: id, version: versionAtFetch };
      setDetails(result);
    } catch (err: unknown) {
      if (!aliveRef.current || seq !== detailSeqRef.current) return;
      if (err instanceof DictionaryError && err.code === 'INVALID_INPUT') {
        setDetails(null);
      } else {
        setLoadError(describeError(err));
      }
    } finally {
      if (aliveRef.current && seq === detailSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  const loadMemberships = useCallback(
    async (id: WordId, options?: { silent?: boolean; coalesce?: boolean }) => {
      if (options?.coalesce && membershipInFlightWordRef.current === id) {
        // Bound concurrent foreground invalidations to at most one trailing follow-up read
        // instead of dropping a real cross-tab update while a stale read is in flight.
        membershipPendingRefreshWordRef.current = id;
        return;
      }
      const seq = ++membershipSeqRef.current;
      membershipInFlightWordRef.current = id;
      if (membershipPendingRefreshWordRef.current === id) {
        membershipPendingRefreshWordRef.current = null;
      }
      if (!options?.silent) {
        setMemberships({ kind: 'loading' });
      }
      try {
        const result = await listWordbooksForWord(id, generation);
        if (!aliveRef.current || seq !== membershipSeqRef.current || currentWordIdRef.current !== id) {
          return;
        }
        setMemberships({ kind: 'ready', items: result.wordbooks });
      } catch (err: unknown) {
        if (!aliveRef.current || seq !== membershipSeqRef.current || currentWordIdRef.current !== id) {
          return;
        }
        if (err instanceof DataGenerationError && err.code === 'generation-changed') {
          membershipPendingRefreshWordRef.current = null;
          setMemberships({ kind: 'generation-changed', message: err.message });
        } else {
          setMemberships({ kind: 'error', message: describeError(err) });
        }
      } finally {
        if (seq === membershipSeqRef.current) {
          membershipInFlightWordRef.current = null;
          if (
            aliveRef.current &&
            currentWordIdRef.current === id &&
            membershipPendingRefreshWordRef.current === id
          ) {
            membershipPendingRefreshWordRef.current = null;
            void loadMemberships(id, { silent: true, coalesce: true });
          }
        }
      }
    },
    [generation],
  );

  const resetHistoryPaginationState = useCallback(() => {
    historyMoreLocksRef.current.clear();
    historyMoreSeqRef.current = { recall: 0, spelling: 0 };
    latestCardPageRef.current = ++historyPageSeqRef.current;
    setHistoryLoadingMore({ recall: false, spelling: false });
    setHistoryMoreError({ recall: null, spelling: null });
  }, []);

  const advanceHistorySeq = useCallback(() => {
    const nextSeq = ++historySeqRef.current;
    resetHistoryPaginationState();
    return nextSeq;
  }, [resetHistoryPaginationState]);

  const loadHistory = useCallback(
    async (id: WordId, options?: { silent?: boolean }) => {
      const visitSeq = wordVisitSeqRef.current;
      const seq = advanceHistorySeq();
      if (!options?.silent) {
        setHistoryLoading(true);
        setHistoryError(null);
      }
      try {
        const first = await getWordLearningHistory(id, {
          recall: FIRST_HISTORY_PAGE,
          spelling: FIRST_HISTORY_PAGE,
        });
        if (options?.silent) {
          // Never write cross-generation data into a stale page on silent foreground refresh.
          const liveGen = await getDataGeneration();
          if (liveGen !== generation) {
            return;
          }
        }
        if (
          !aliveRef.current ||
          visitSeq !== wordVisitSeqRef.current ||
          seq !== historySeqRef.current ||
          currentWordIdRef.current !== id
        ) {
          return;
        }
        if (options?.silent && spellingResetRestoredModeRef.current !== null) {
          return;
        }
        setHistory(first);
        if (options?.silent) {
          setHistoryError(null);
        }
      } catch (err: unknown) {
        if (
          !aliveRef.current ||
          visitSeq !== wordVisitSeqRef.current ||
          seq !== historySeqRef.current ||
          currentWordIdRef.current !== id
        ) {
          return;
        }
        if (!options?.silent) {
          setHistoryError(describeError(err));
        }
      } finally {
        if (
          !options?.silent &&
          aliveRef.current &&
          visitSeq === wordVisitSeqRef.current &&
          seq === historySeqRef.current
        ) {
          setHistoryLoading(false);
        }
      }
    },
    [generation, advanceHistorySeq],
  );

  const handleLoadMoreHistory = async (kind: HistoryKind) => {
    if (
      !validWordId ||
      !history ||
      historyLoading ||
      recallRef.current !== null ||
      spellingResetRestoredModeRef.current !== null ||
      historyMoreLocksRef.current.has(kind) ||
      history[kind].items.length >= history[kind].total
    ) {
      return;
    }
    const visitSeq = wordVisitSeqRef.current;
    const seq = historySeqRef.current;
    const pageSeq = ++historyPageSeqRef.current;
    const current = history[kind];
    historyMoreLocksRef.current.add(kind);
    historyMoreSeqRef.current[kind] = pageSeq;
    setHistoryLoadingMore((prev) => ({ ...prev, [kind]: true }));
    setHistoryMoreError((prev) => ({ ...prev, [kind]: null }));
    try {
      const options = { recall: OTHER_HISTORY_PAGE, spelling: OTHER_HISTORY_PAGE };
      let next = await getWordLearningHistory(validWordId, {
        ...options,
        [kind]: { offset: current.items.length, limit: HISTORY_PAGE_SIZE },
      });
      if (
        !aliveRef.current ||
        visitSeq !== wordVisitSeqRef.current ||
        seq !== historySeqRef.current ||
        historyMoreSeqRef.current[kind] !== pageSeq ||
        spellingResetRestoredModeRef.current !== null
      ) {
        return;
      }
      const known = new Set(current.items.map(({ id }) => id));
      const historyChanged =
        next[kind].total !== current.total || next[kind].items.some(({ id }) => known.has(id));
      if (historyChanged) {
        // A concurrent rating can shift the offset. Reload this history from its newest row.
        next = await getWordLearningHistory(validWordId, { ...options, [kind]: FIRST_HISTORY_PAGE });
        if (
          !aliveRef.current ||
          visitSeq !== wordVisitSeqRef.current ||
          seq !== historySeqRef.current ||
          historyMoreSeqRef.current[kind] !== pageSeq ||
          spellingResetRestoredModeRef.current !== null
        ) {
          return;
        }
      }
      const updateCards = pageSeq > latestCardPageRef.current;
      if (updateCards) latestCardPageRef.current = pageSeq;
      setHistory((prev) => {
        if (!prev) return prev;
        const pages =
          kind === 'recall'
            ? { recall: extendHistory(prev.recall, next.recall, historyChanged) }
            : { spelling: extendHistory(prev.spelling, next.spelling, historyChanged) };
        const cards = updateCards
          ? { recallCard: next.recallCard, spellingCard: next.spellingCard }
          : {};
        return { ...prev, ...cards, ...pages };
      });
    } catch (err: unknown) {
      if (
        aliveRef.current &&
        visitSeq === wordVisitSeqRef.current &&
        seq === historySeqRef.current &&
        historyMoreSeqRef.current[kind] === pageSeq &&
        spellingResetRestoredModeRef.current === null
      ) {
        const message = describeError(err);
        setHistoryMoreError((prev) => ({ ...prev, [kind]: message }));
        showToast(message);
      }
    } finally {
      if (
        aliveRef.current &&
        visitSeq === wordVisitSeqRef.current &&
        seq === historySeqRef.current &&
        historyMoreSeqRef.current[kind] === pageSeq
      ) {
        historyMoreLocksRef.current.delete(kind);
        setHistoryLoadingMore((prev) => ({ ...prev, [kind]: false }));
      }
    }
  };

  useEffect(() => {
    // Advance visit & history sequence so any late resolve/reject/finally from a prior word visit
    // (including A -> B -> A) is strictly isolated and cannot contaminate the new visit.
    wordVisitSeqRef.current += 1;
    advanceHistorySeq();
    recallRef.current = null;
    setRecall(null);
    noteSessionSeqRef.current += 1;
    noteActionRef.current = false;
    noteAtEditRef.current = null;
    setEditingNote(false);
    setNoteText('');
    setExamplesText('');
    setSavingNote(false);
    setNoteError(null);
    setNoteConflict(null);
    setNoteGenerationExpired(false);
    setNoteToDelete(null);
    setDeletingNote(false);

    spellingResetSessionSeqRef.current += 1;
    spellingResetPreviewSeqRef.current += 1;
    spellingResetActiveOpSeqRef.current = null;
    spellingResetBusyRef.current = false;
    spellingResetPreviewLoadingRef.current = false;
    spellingResetPreviewRef.current = null;
    spellingResetGenUnavailableRef.current = null;
    spellingResetPostCommitRef.current = null;
    spellDialogRef.current = false;
    setSpellingResetOpen(false);
    setSpellingResetPreview(null);
    setSpellingResetLoading(false);
    setSpellingResetError(null);
    setSpellingResetNotice(null);
    setSpellingResetGenUnavailable(null);
    setSpellingResetBusy(false);
    setSpellingResetPostCommit(null);
    setRecheckingSpellingAfterReset(false);
    setSpellingFsrsExpanded(false);
    setFsrsExpanded(false);

    membershipSeqRef.current += 1;
    membershipInFlightWordRef.current = null;
    membershipPendingRefreshWordRef.current = null;

    if (validWordId) {
      void loadDetails(validWordId);
      void loadHistory(validWordId);
      void loadMemberships(validWordId);
    } else {
      setMemberships({ kind: 'ready', items: [] });
      setLoading(false);
      setHistoryLoading(false);
    }
  }, [validWordId, loadDetails, loadHistory, loadMemberships, advanceHistorySeq]);

  // Refresh wordbook memberships when active wordbook changes in this page
  // or when returning to foreground from another tab/page, without touching note drafts.
  const prevActiveIdRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const nextActiveId = active?.id ?? null;
    if (prevActiveIdRef.current === undefined) {
      prevActiveIdRef.current = nextActiveId;
      return;
    }
    if (prevActiveIdRef.current !== nextActiveId) {
      prevActiveIdRef.current = nextActiveId;
      if (validWordId) {
        void loadMemberships(validWordId, { silent: true, coalesce: true });
      }
    }
  }, [active?.id, validWordId, loadMemberships]);

  useEffect(() => {
    if (!validWordId) return;
    let sameTickScheduled = false;
    const onForeground = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (sameTickScheduled) return;
      sameTickScheduled = true;
      queueMicrotask(() => {
        sameTickScheduled = false;
      });
      if (spellingResetRestoredModeRef.current !== null) return;
      void loadMemberships(validWordId, { silent: true, coalesce: true });
      if (
        !recallRef.current &&
        !spellingResetBusyRef.current &&
        spellingResetPostCommitRef.current === null &&
        historyMoreLocksRef.current.size === 0
      ) {
        void loadHistory(validWordId, { silent: true });
      }
    };
    window.addEventListener('focus', onForeground);
    window.addEventListener('pageshow', onForeground);
    document.addEventListener('visibilitychange', onForeground);
    return () => {
      window.removeEventListener('focus', onForeground);
      window.removeEventListener('pageshow', onForeground);
      document.removeEventListener('visibilitychange', onForeground);
    };
  }, [validWordId, loadMemberships, loadHistory]);

  // Silently refresh builtin dictionary fields when active dictionary version changes,
  // without resetting or overwriting in-progress note editing.
  useEffect(() => {
    if (!validWordId || loading || savingNote || deletingNote || deletingCustom) {
      return;
    }
    const last = loadedSnapshotRef.current;
    if (!last || last.wordId !== validWordId || last.version === view.activeVersion) {
      return;
    }

    const seq = ++detailSeqRef.current;
    const targetVersion = view.activeVersion;
    void getWordDetails(validWordId).then(
      (result) => {
        if (!aliveRef.current || seq !== detailSeqRef.current) return;
        if (!result && editingNoteRef.current) return;
        loadedSnapshotRef.current = { wordId: validWordId, version: targetVersion };
        setDetails((prev) => {
          if (!result) return result;
          if (editingNoteRef.current && prev && prev.wordId === result.wordId) {
            return { ...result, note: prev.note };
          }
          return result;
        });
      },
      () => {
        // Ignore silent background refresh errors; existing loaded details remain intact.
      },
    );
  }, [validWordId, view.activeVersion, loading, editingNote, savingNote, deletingNote, deletingCustom]);

  const handleAddToBook = trackAppWrite(async (book: Wordbook) => {
    const targetDetails = details;
    if (!targetDetails) return;
    const result = await addWordbookWords(book.id, [targetDetails.wordId], generation);
    if (!aliveRef.current || currentWordIdRef.current !== targetDetails.wordId) return;
    void loadMemberships(targetDetails.wordId, { silent: true, coalesce: true });
    if (result.added > 0) {
      showToast(`已加入「${book.name}」`);
    } else {
      showToast(`已在「${book.name}」中`);
    }
  });

  const handleAddActive = trackAppWrite(async () => {
    const targetBook = active;
    const targetDetails = details;
    if (!targetBook || !targetDetails || addingActive || addingActiveRef.current) return;
    addingActiveRef.current = true;
    setAddingActive(true);
    try {
      const liveActive = await getActiveWordbook();
      const liveGeneration = await getDataGeneration();
      if (liveGeneration !== generation) {
        if (aliveRef.current) {
          showToast(new DataGenerationError('generation-changed').message);
        }
        return;
      }
      if (!liveActive) {
        if (aliveRef.current) {
          void refreshWordbooks();
          showToast('当前没有选中的单词本，本次未写入。');
        }
        return;
      }
      if (liveActive.id !== targetBook.id) {
        if (aliveRef.current) {
          void refreshWordbooks();
          showToast(
            `当前单词本已切换为「${liveActive.name}」，本次未写入「${targetBook.name}」，请确认后重试。`,
          );
        }
        return;
      }
      const result = await addWordbookWords(targetBook.id, [targetDetails.wordId], generation);
      if (aliveRef.current && currentWordIdRef.current === targetDetails.wordId) {
        void loadMemberships(targetDetails.wordId, { silent: true, coalesce: true });
        showToast(result.added > 0 ? `已加入「${targetBook.name}」` : `已在「${targetBook.name}」中`);
      }
    } catch (err: unknown) {
      if (!aliveRef.current) return;
      if (err instanceof WordbookError && err.code === 'wordbook-not-found') {
        void refreshWordbooks();
      }
      showToast(describeError(err));
    } finally {
      addingActiveRef.current = false;
      if (aliveRef.current) {
        setAddingActive(false);
      }
    }
  });

  const handleConfirmDeleteCustom = trackAppWrite(async () => {
    if (!details || deletingCustomRef.current || noteActionRef.current) return;
    deletingCustomRef.current = true;
    detailSeqRef.current += 1;
    setDeletingCustom(true);
    setCustomDeleteError(null);
    const targetWordId = details.wordId;
    try {
      const deleted = await deleteCustomWord(targetWordId, generation);
      if (!aliveRef.current) return;
      setDeleteCustomOpen(false);
      if (deleted) {
        const refreshed = await getWordDetails(targetWordId);
        if (!aliveRef.current) return;
        if (!refreshed) {
          showToast('已删除自定义词条');
          if (onClose) onClose();
          else if (location.key !== 'default') {
            void navigate(-1);
          } else {
            void navigate('/search', { replace: true });
          }
          return;
        }
        setDetails(refreshed);
        showToast('已删除自定义词条');
      }
    } catch (err: unknown) {
      if (!aliveRef.current) return;
      setDeleteCustomOpen(false);
      const message = describeError(err);
      setCustomDeleteError(message);
      showToast(message);
    } finally {
      deletingCustomRef.current = false;
      if (aliveRef.current) {
        setDeletingCustom(false);
      }
    }
  });

  const enterSpellingRestoredTerminal = useCallback((mode: SpellingResetRestoredMode) => {
    // Terminal highest-priority state: once post-commit or pre-commit restore is confirmed,
    // never allow late errors, generation-unavailable, or normal refreshes to overwrite it.
    if (spellingResetRestoredModeRef.current === 'post-commit') return;
    spellingResetRestoredModeRef.current = mode;
    spellingResetPreviewLoadingRef.current = false;
    spellingResetPreviewRef.current = null;
    spellingResetGenUnavailableRef.current = null;
    spellingResetPostCommitRef.current = null;
    setSpellingResetRestoredMode(mode);
    setSpellingResetPreview(null);
    setSpellingResetLoading(false);
    setSpellingResetNotice(null);
    setSpellingResetError(null);
    setSpellingResetGenUnavailable(null);
    setSpellingResetPostCommit(null);
    setRecheckingSpellingAfterReset(false);
    if (mode === 'post-commit') {
      spellingResetSessionSeqRef.current += 1;
      spellingResetPreviewSeqRef.current += 1;
      spellDialogRef.current = false;
      setSpellingResetOpen(false);
    }
  }, []);

  const loadSingleSpellingResetPreview = useCallback(
    async (
      targetWordId: WordId,
      options?: { keepExistingPreview?: boolean; throwOnError?: boolean },
    ) => {
      if (spellingResetRestoredModeRef.current !== null) return null;
      const visitSeq = wordVisitSeqRef.current;
      const sessionSeq = spellingResetSessionSeqRef.current;
      const previewSeq = ++spellingResetPreviewSeqRef.current;
      // Synchronous NB-9 guard before first await: block any same-tick confirm click while preview is loading.
      spellingResetPreviewLoadingRef.current = true;
      spellingResetGenUnavailableRef.current = null;
      if (!options?.keepExistingPreview) {
        spellingResetPreviewRef.current = null;
        setSpellingResetPreview(null);
      } else {
        // Even if UI keeps old preview text visible, invalidate confirmation token synchronously until verified!
        spellingResetPreviewRef.current = null;
      }
      setSpellingResetLoading(true);
      setSpellingResetError(null);
      setSpellingResetGenUnavailable(null);
      try {
        const preview = await previewSpellingReset({
          source: { kind: 'word' },
          wordIds: [targetWordId],
          expectedGeneration: generation,
        });
        if (
          !aliveRef.current ||
          visitSeq !== wordVisitSeqRef.current ||
          sessionSeq !== spellingResetSessionSeqRef.current ||
          previewSeq !== spellingResetPreviewSeqRef.current ||
          currentWordIdRef.current !== targetWordId ||
          spellingResetRestoredModeRef.current !== null
        ) {
          return null;
        }
        spellingResetPreviewRef.current = preview;
        setSpellingResetPreview(preview);
        return preview;
      } catch (err: unknown) {
        if (
          !aliveRef.current ||
          visitSeq !== wordVisitSeqRef.current ||
          sessionSeq !== spellingResetSessionSeqRef.current ||
          previewSeq !== spellingResetPreviewSeqRef.current ||
          currentWordIdRef.current !== targetWordId ||
          spellingResetRestoredModeRef.current !== null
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
          setSpellingResetError(null);
        } else {
          spellingResetPreviewRef.current = null;
          setSpellingResetPreview(null);
          setSpellingResetError(describeError(err));
        }
        if (options?.throwOnError) {
          throw err;
        }
        return null;
      } finally {
        if (
          visitSeq === wordVisitSeqRef.current &&
          sessionSeq === spellingResetSessionSeqRef.current &&
          previewSeq === spellingResetPreviewSeqRef.current
        ) {
          spellingResetPreviewLoadingRef.current = false;
          if (aliveRef.current) {
            setSpellingResetLoading(false);
          }
        }
      }
    },
    [generation, enterSpellingRestoredTerminal],
  );

  function changeRecall(next: RecallState) {
    recallRef.current = next;
    setRecall(next);
  }

  function closeRecall() {
    if (recallRef.current?.phase === 'saving') return;
    changeRecall(null);
  }

  async function previewRecall(id: WordId, notice?: string) {
    const loadingState = { phase: 'loading' } as const;
    changeRecall(loadingState);
    const current = () => aliveRef.current && currentWordIdRef.current === id && recallRef.current === loadingState;
    try {
      const preview = await previewSingleRecallReset(id, generation);
      if (!current()) return;
      changeRecall({ phase: 'ready', preview, notice });
      if (!preview.hasCard) void loadHistory(id, { silent: true });
    } catch (err) {
      if (!current()) return;
      if (err instanceof DataGenerationError && err.code === 'generation-changed') {
        changeRecall({ phase: 'restored', message: err.message });
      } else {
        changeRecall({ phase: 'error', message: describeError(err) });
      }
    }
  }

  async function verifyRecall(id: WordId) {
    const checking = { phase: 'checking' } as const;
    changeRecall(checking);
    advanceHistorySeq();
    const result = await readVerifiedWordHistory(id, generation);
    if (!aliveRef.current || currentWordIdRef.current !== id || recallRef.current !== checking) return;
    if (result.kind === 'generation-changed') {
      changeRecall({ phase: 'restored', message: '数据已恢复，已提交的背诵重置可能已被恢复覆盖。请重新打开页面核对。' });
    } else if (result.kind !== 'ok') {
      changeRecall({ phase: 'unverified', message: result.kind === 'generation-unavailable'
        ? '背诵重置已提交，暂时无法核实数据代次。' : '背诵重置已提交，最新状态尚未核实。' });
    } else {
      // Ratings are append-only within a generation. Keep loaded pages unless offsets shifted.
      const fresh = result.history;
      setHistory(previous => ({
        ...fresh,
        recall: previous?.recall.total === fresh.recall.total ? previous.recall : fresh.recall,
        spelling: previous?.spelling.total === fresh.spelling.total ? previous.spelling : fresh.spelling,
      }));
      setHistoryError(null);
      if (!result.history.recallCard) setFsrsExpanded(false);
      changeRecall(null);
      // Embedded wordbook details provide a verified list + stats refresh via this existing callback.
      if (onSpellingReset) onSpellingReset();
      else void refreshWordbooks();
      void loadMemberships(id, { silent: true, coalesce: true });
      showToast(result.history.recallCard ? '背诵重置已提交，当前已有新的背诵进度。' : '已重置背诵状态，历史记录已保留。');
    }
  }

  async function confirmRecall() {
    const state = recallRef.current;
    if (state?.phase !== 'ready' || !state.preview.hasCard || state !== recall) return;
    const { wordId } = state.preview;
    const saving = { ...state, phase: 'saving' } as const;
    changeRecall(saving);
    const current = () => aliveRef.current && currentWordIdRef.current === wordId && recallRef.current === saving;
    try {
      await resetSingleRecall({ ...state.preview, confirmed: true });
    } catch (err) {
      if (!current()) return;
      if (err instanceof DataGenerationError && err.code === 'generation-changed') {
        changeRecall({ phase: 'restored', message: err.message });
      } else if (err instanceof RecallResetError && err.code === 'preview-changed') {
        await previewRecall(wordId, '影响范围已变化，本次未重置。请核对最新信息后重新确认。');
      } else {
        changeRecall({ phase: 'error', message: err instanceof DataGenerationError ? err.message : '背诵重置未完成，请重新核对。' });
      }
      return;
    }
    if (current()) await verifyRecall(wordId);
  }

  const handleOpenSpellingReset = () => {
    if (recallRef.current) return;
    if (
      !details ||
      spellingResetBusyRef.current ||
      spellingResetRestoredModeRef.current !== null ||
      spellingResetPostCommitRef.current !== null
    ) {
      return;
    }
    spellingResetSessionSeqRef.current += 1;
    spellingResetPreviewRef.current = null;
    spellingResetGenUnavailableRef.current = null;
    spellDialogRef.current = true;
    setSpellingResetOpen(true);
    setSpellingResetNotice(null);
    setSpellingResetGenUnavailable(null);
    setSpellingResetError(null);
    void loadSingleSpellingResetPreview(details.wordId);
  };

  const handleCloseSpellingReset = () => {
    if (spellingResetBusyRef.current) return;
    spellingResetSessionSeqRef.current += 1;
    spellingResetPreviewSeqRef.current += 1;
    spellingResetPreviewLoadingRef.current = false;
    spellingResetPreviewRef.current = null;
    spellingResetGenUnavailableRef.current = null;
    spellDialogRef.current = false;
    setSpellingResetOpen(false);
    setSpellingResetPreview(null);
    setSpellingResetLoading(false);
    setSpellingResetError(null);
    setSpellingResetNotice(null);
    setSpellingResetGenUnavailable(null);
  };

  const handleConfirmSpellingReset = trackAppWrite(async () => {
    // Synchronous NB-9 + P1-1 guard checked before any await.
    if (
      !details ||
      spellingResetBusyRef.current ||
      spellingResetPreviewLoadingRef.current ||
      spellingResetRestoredModeRef.current !== null ||
      spellingResetGenUnavailableRef.current !== null ||
      spellingResetPostCommitRef.current !== null ||
      recallRef.current !== null ||
      !spellingResetPreviewRef.current ||
      !spellingResetPreviewRef.current.canReset
    ) {
      return;
    }

    const targetWordId = details.wordId;
    const targetWordLabel = details.word;
    const currentPreview = spellingResetPreviewRef.current;
    const visitSeq = wordVisitSeqRef.current;
    const sessionSeq = spellingResetSessionSeqRef.current;
    const opSeq = ++spellingResetOpSeqRef.current;

    const isSameVisit = () =>
      aliveRef.current &&
      visitSeq === wordVisitSeqRef.current &&
      currentWordIdRef.current === targetWordId;

    spellingResetActiveOpSeqRef.current = opSeq;
    spellingResetBusyRef.current = true;
    setSpellingResetBusy(true);
    setSpellingResetNotice(null);

    try {
      await resetSpellingState(
        {
          source: currentPreview.source,
          wordIds: currentPreview.wordIds,
          confirmation: currentPreview.confirmation,
          confirmed: true,
        },
        generation,
      );
    } catch (err: unknown) {
      try {
        if (
          !isSameVisit() ||
          sessionSeq !== spellingResetSessionSeqRef.current ||
          spellingResetRestoredModeRef.current !== null
        ) {
          return;
        }
        if (err instanceof DataGenerationError && err.code === 'generation-changed') {
          enterSpellingRestoredTerminal('pre-commit');
        } else if (err instanceof DataGenerationError && err.code === 'generation-unavailable') {
          spellingResetPreviewRef.current = null;
          spellingResetGenUnavailableRef.current = err.message;
          setSpellingResetGenUnavailable(err.message);
          setSpellingResetPreview(null);
          setSpellingResetNotice(null);
          setSpellingResetError(null);
        } else if (
          err instanceof SpellingResetError &&
          (err.code === 'preview-changed' ||
            err.code === 'active-session-conflict' ||
            err.code === 'no-resettable-words')
        ) {
          const updatedPreview = await loadSingleSpellingResetPreview(targetWordId, {
            keepExistingPreview: false,
          });
          if (
            !isSameVisit() ||
            sessionSeq !== spellingResetSessionSeqRef.current ||
            spellingResetRestoredModeRef.current !== null ||
            !updatedPreview
          ) {
            return;
          }
          if (updatedPreview.blockingActiveSessions.length > 0) {
            setSpellingResetNotice(
              '检测到未完成的拼写轮次包含该词待答任务，本次重置未执行。',
            );
          } else if (updatedPreview.resettableCount === 0) {
            setSpellingResetNotice('该词当前已无需要重置的拼写状态，本次未执行写入。');
            void loadHistory(targetWordId, { silent: true });
          } else {
            setSpellingResetNotice(
              '该词的拼写状态、所属单词本或活跃轮次已发生变化，已重新读取最新影响范围，请核对后再次确认。',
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
          if (isSameVisit() && sessionSeq === spellingResetSessionSeqRef.current) {
            setSpellingResetBusy(false);
          }
        }
      }
      return;
    }

    // Write has committed successfully in `generation`.
    // P1-1 (NB-5): Verify persisted generation BOTH before and after read-only reload
    // BEFORE showing any success Toast, notifying parent, or applying reloaded data to React state.
    if (spellingResetActiveOpSeqRef.current === opSeq) {
      spellingResetActiveOpSeqRef.current = null;
      spellingResetBusyRef.current = false;
    }
    if (!isSameVisit()) {
      // User already switched away (A -> B or A -> B -> A) or unmounted while write was in flight.
      // Do not show stale toast or mutate the new visit's UI state.
      return;
    }

    // Close the confirmation sheet immediately so the already-committed write cannot be resubmitted.
    if (sessionSeq === spellingResetSessionSeqRef.current) {
      spellingResetSessionSeqRef.current += 1;
      spellingResetPreviewSeqRef.current += 1;
      spellingResetPreviewLoadingRef.current = false;
      spellingResetPreviewRef.current = null;
      setSpellingResetBusy(false);
      spellDialogRef.current = false;
      setSpellingResetOpen(false);
      setSpellingResetPreview(null);
      setSpellingResetNotice(null);
      setSpellingResetError(null);
    }

    if (spellingResetRestoredModeRef.current !== null) {
      return;
    }

    // Enter verifying post-commit state so reset button stays disabled until generation + read settle.
    const verifyingState: PostCommitSpellingState = { kind: 'verifying' };
    spellingResetPostCommitRef.current = verifyingState;
    setSpellingResetPostCommit(verifyingState);

    const histSeq = advanceHistorySeq();
    const verified = await readVerifiedWordHistory(targetWordId, generation);

    if (verified.kind === 'generation-changed') {
      // Type B: Full restore occurred after commit. Highest priority terminal state; NO success toast, NO G+1 state!
      if (aliveRef.current) enterSpellingRestoredTerminal('post-commit');
      return;
    }

    if (
      !isSameVisit() ||
      histSeq !== historySeqRef.current ||
      spellingResetRestoredModeRef.current !== null
    ) {
      return;
    }
    if (verified.kind === 'generation-unavailable') {
      // Type C: Committed, but generation cannot currently be verified. Read-only recheck only; never claim restored!
      const nextState: PostCommitSpellingState = {
        kind: 'generation-unavailable',
        message: verified.message,
      };
      spellingResetPostCommitRef.current = nextState;
      setSpellingResetPostCommit(nextState);
      return;
    }
    if (verified.kind === 'read-error') {
      // Type D: Committed in same generation, business reload failed. Preserve committed semantics & read-only retry.
      const nextState: PostCommitSpellingState = {
        kind: 'reload-failed',
        message: verified.message,
      };
      spellingResetPostCommitRef.current = nextState;
      setSpellingResetPostCommit(nextState);
      return;
    }

    // Type E: Confirmed same generation before & after read! Safe to update UI, notify parent, and show toast.
    spellingResetPostCommitRef.current = null;
    setSpellingResetPostCommit(null);
    setHistory(verified.history);
    setHistoryError(null);
    if (verified.history.spellingCard === null) {
      setSpellingFsrsExpanded(false);
    }
    onSpellingReset?.();
    void loadMemberships(targetWordId, { silent: true, coalesce: true });
    showToast(
      verified.history.spellingCard === null
        ? `已重置「${targetWordLabel}」的拼写状态`
        : `已提交「${targetWordLabel}」的拼写重置，当前已同步最新拼写状态`,
    );
  });

  const handleRecheckSpellingAfterReset = async () => {
    if (
      !validWordId ||
      recheckingSpellingAfterReset ||
      spellingResetRestoredModeRef.current !== null
    ) {
      return;
    }
    const targetWordId = validWordId;
    const visitSeq = wordVisitSeqRef.current;
    const histSeq = advanceHistorySeq();
    setRecheckingSpellingAfterReset(true);
    try {
      const verified = await readVerifiedWordHistory(targetWordId, generation);
      if (verified.kind === 'generation-changed') {
        if (aliveRef.current) enterSpellingRestoredTerminal('post-commit');
        return;
      }
      if (
        !aliveRef.current ||
        visitSeq !== wordVisitSeqRef.current ||
        histSeq !== historySeqRef.current ||
        currentWordIdRef.current !== targetWordId ||
        spellingResetRestoredModeRef.current !== null
      ) {
        return;
      }
      if (verified.kind === 'generation-unavailable') {
        const nextState: PostCommitSpellingState = {
          kind: 'generation-unavailable',
          message: verified.message,
        };
        spellingResetPostCommitRef.current = nextState;
        setSpellingResetPostCommit(nextState);
        return;
      }
      if (verified.kind === 'read-error') {
        const nextState: PostCommitSpellingState = {
          kind: 'reload-failed',
          message: verified.message,
        };
        spellingResetPostCommitRef.current = nextState;
        setSpellingResetPostCommit(nextState);
        return;
      }
      spellingResetPostCommitRef.current = null;
      setSpellingResetPostCommit(null);
      setHistory(verified.history);
      setHistoryError(null);
      if (verified.history.spellingCard === null) {
        setSpellingFsrsExpanded(false);
      }
      onSpellingReset?.();
      void loadMemberships(targetWordId, { silent: true, coalesce: true });
      showToast('已重新核对最新拼写状态');
    } finally {
      if (
        aliveRef.current &&
        visitSeq === wordVisitSeqRef.current &&
        histSeq === historySeqRef.current
      ) {
        setRecheckingSpellingAfterReset(false);
      }
    }
  };

  const startEditNote = () => {
    if (!details || noteActionRef.current || deletingCustomRef.current) return;
    noteSessionSeqRef.current += 1;
    noteAtEditRef.current = cloneNote(details.note);
    setNoteText(details.note?.text ?? '');
    setExamplesText((details.note?.examples ?? []).join('\n'));
    setNoteError(null);
    setNoteConflict(null);
    setNoteGenerationExpired(false);
    setEditingNote(true);
  };

  const cancelEditNote = () => {
    if (savingNote) return;
    noteSessionSeqRef.current += 1;
    setEditingNote(false);
    setNoteError(null);
    setNoteConflict(null);
    setNoteGenerationExpired(false);
  };

  const handleLoadLatestNote = () => {
    if (noteConflict?.kind !== 'loaded' || savingNote || noteGenerationExpired) return;
    const latest = cloneNote(noteConflict.note);
    noteAtEditRef.current = latest;
    setNoteText(latest?.text ?? '');
    setExamplesText((latest?.examples ?? []).join('\n'));
    setDetails((prev) => (prev ? { ...prev, note: latest } : prev));
    setNoteConflict(null);
    setNoteError(null);
  };

  const resolveEditNoteConflict = async (
    targetWordId: WordId,
    expectedNote: WordNote | null,
    action: 'save' | 'delete',
    isStaleSession: () => boolean,
  ) => {
    const verified = await readVerifiedLatestNote(targetWordId, generation);
    if (isStaleSession()) return;
    if (verified.kind === 'generation-changed') {
      setNoteConflict(null);
      setNoteGenerationExpired(true);
      setNoteError(new DataGenerationError('generation-changed').message);
      return;
    }
    if (verified.kind === 'generation-unavailable') {
      setNoteConflict({ kind: 'read-failed', message: verified.message });
      setNoteError(
        action === 'delete'
          ? `笔记已在其他页面修改，本次删除未生效，且无法核实当前数据代次：${verified.message}。已保留原笔记与当前草稿，未执行写入，请重试只读核对。`
          : `笔记已在其他页面变更，本次保存未生效，且无法核实当前数据代次：${verified.message}。已保留原笔记与当前草稿，未执行写入，请重试只读核对。`,
      );
      return;
    }
    if (verified.kind === 'read-error') {
      setNoteConflict({ kind: 'read-failed', message: verified.message });
      setNoteError(
        action === 'delete'
          ? `笔记已在其他页面修改，本次删除未生效，且重新读取失败：${verified.message}。已保留原笔记与当前草稿，未执行写入，请重试只读核对。`
          : `笔记已在其他页面变更，本次保存未生效，且重新读取最新笔记失败：${verified.message}。已保留原笔记与当前草稿，未执行写入，请重试只读核对。`,
      );
      return;
    }
    if (sameNoteSnapshot(verified.note, expectedNote)) {
      setNoteConflict(null);
      setNoteError('笔记刚才在其他页面发生过变更，当前已重新核对最新状态，已保留草稿，请确认后再次保存。');
      return;
    }
    setNoteConflict({ kind: 'loaded', note: verified.note });
    setDetails((prev) =>
      prev && prev.wordId === targetWordId ? { ...prev, note: verified.note } : prev,
    );
    setNoteError(wordDetailConflictMessage(verified.note, expectedNote));
  };

  const handleRetryNoteConflictRead = async () => {
    if (!details || noteActionRef.current || noteGenerationExpired || noteConflict?.kind !== 'read-failed') {
      return;
    }
    const targetWordId = details.wordId;
    const expectedNote = noteAtEditRef.current;
    const sessionSeq = noteSessionSeqRef.current;
    const isStaleSession = () =>
      !aliveRef.current ||
      sessionSeq !== noteSessionSeqRef.current ||
      currentWordIdRef.current !== targetWordId;

    noteActionRef.current = true;
    setSavingNote(true);
    setNoteError(null);
    try {
      const verified = await readVerifiedLatestNote(targetWordId, generation);
      if (isStaleSession()) return;
      if (verified.kind === 'generation-changed') {
        setNoteConflict(null);
        setNoteGenerationExpired(true);
        setNoteError(new DataGenerationError('generation-changed').message);
        return;
      }
      if (verified.kind === 'generation-unavailable') {
        setNoteConflict({ kind: 'read-failed', message: verified.message });
        setNoteError(
          `无法核实当前数据代次：${verified.message}。已保留原笔记与当前草稿，未执行写入，请稍后重试。`,
        );
        return;
      }
      if (verified.kind === 'read-error') {
        setNoteConflict({ kind: 'read-failed', message: verified.message });
        setNoteError(
          `重新读取最新笔记失败：${verified.message}。已保留原笔记与当前草稿，未执行写入，请稍后重试。`,
        );
        return;
      }
      if (sameNoteSnapshot(verified.note, expectedNote)) {
        setNoteConflict(null);
        setNoteError(null);
        showToast('已核对最新笔记，可继续保存');
        return;
      }
      setNoteConflict({ kind: 'loaded', note: verified.note });
      setDetails((prev) => (prev && prev.wordId === targetWordId ? { ...prev, note: verified.note } : prev));
      setNoteError(wordDetailConflictMessage(verified.note, expectedNote));
    } finally {
      if (sessionSeq === noteSessionSeqRef.current) {
        noteActionRef.current = false;
        if (aliveRef.current) {
          setSavingNote(false);
        }
      }
    }
  };

  const handleSaveNote = trackAppWrite(async (event: FormEvent) => {
    event.preventDefault();
    if (!details || noteActionRef.current || deletingCustomRef.current || noteGenerationExpired || noteConflict !== null) {
      return;
    }

    const trimmedText = noteText.trim();
    const cleanExamples = splitLines(examplesText);
    const isBlank = trimmedText.length === 0 && cleanExamples.length === 0;

    const targetWordId = details.wordId;
    const expectedNote = noteAtEditRef.current;

    // Zero writes when nothing actually changed.
    const origText = expectedNote?.text.trim() ?? '';
    const origExamples = expectedNote?.examples.map((item) => item.trim()).filter(Boolean) ?? [];
    if (trimmedText === origText && sameExamples(cleanExamples, origExamples)) {
      setNoteError(null);
      setEditingNote(false);
      return;
    }

    if (isBlank && !expectedNote) {
      setNoteError(null);
      setEditingNote(false);
      return;
    }

    const sessionSeq = noteSessionSeqRef.current;
    const isStaleSession = () =>
      !aliveRef.current ||
      sessionSeq !== noteSessionSeqRef.current ||
      currentWordIdRef.current !== targetWordId;

    noteActionRef.current = true;
    detailSeqRef.current += 1;
    setSavingNote(true);
    setNoteError(null);
    setNoteConflict(null);

    try {
      if (isBlank && expectedNote) {
        const deleted = await deleteWordNote(targetWordId, expectedNote, generation);
        if (isStaleSession()) return;
        if (!deleted) {
          await resolveEditNoteConflict(targetWordId, expectedNote, 'delete', isStaleSession);
          return;
        }
        setDetails((prev) =>
          prev && prev.wordId === targetWordId ? { ...prev, note: null } : prev,
        );
        setEditingNote(false);
        showToast('已删除笔记');
        return;
      }

      // Pre-write freshness & generation verification (business read first, then persisted generation).
      // Any verification read failure keeps the original note & user draft intact and blocks writes.
      // When verified unchanged, proceed with the confirmed transactional save even if the page unmounted
      // mid-flight, while suppressing all UI state updates/toasts if the note session is no longer active.
      const verified = await readVerifiedLatestNote(targetWordId, generation);
      if (verified.kind === 'generation-changed') {
        if (!isStaleSession()) {
          setNoteConflict(null);
          setNoteGenerationExpired(true);
          setNoteError(new DataGenerationError('generation-changed').message);
        }
        return;
      }
      if (verified.kind === 'generation-unavailable') {
        if (!isStaleSession()) {
          setNoteConflict({ kind: 'read-failed', message: verified.message });
          setNoteError(
            `无法核实当前数据代次：${verified.message}。已保留原笔记与当前草稿，未执行写入，请点击「重新读取最新笔记」进行只读核对。`,
          );
        }
        return;
      }
      if (verified.kind === 'read-error') {
        if (!isStaleSession()) {
          setNoteConflict({ kind: 'read-failed', message: verified.message });
          setNoteError(
            `当前无法读取最新笔记：${verified.message}。已保留原笔记与当前草稿，未执行写入，请点击「重新读取最新笔记」进行只读核对。`,
          );
        }
        return;
      }
      if (!sameNoteSnapshot(verified.note, expectedNote)) {
        if (!isStaleSession()) {
          setNoteConflict({ kind: 'loaded', note: verified.note });
          setDetails((prev) =>
            prev && prev.wordId === targetWordId ? { ...prev, note: verified.note } : prev,
          );
          setNoteError(wordDetailConflictMessage(verified.note, expectedNote));
        }
        return;
      }

      const saved = await saveWordNote(
        targetWordId,
        {
          text: trimmedText,
          examples: cleanExamples,
        },
        generation,
        expectedNote,
      );
      if (isStaleSession()) return;
      setDetails((prev) =>
        prev && prev.wordId === targetWordId ? { ...prev, note: saved } : prev,
      );
      setEditingNote(false);
      showToast('笔记已保存');
    } catch (err: unknown) {
      if (!isStaleSession()) {
        if (err instanceof DictionaryError && err.code === 'NOTE_CHANGED') {
          await resolveEditNoteConflict(targetWordId, expectedNote, 'save', isStaleSession);
        } else if (err instanceof DataGenerationError && err.code === 'generation-changed') {
          setNoteConflict(null);
          setNoteGenerationExpired(true);
          setNoteError(err.message);
        } else if (err instanceof DataGenerationError && err.code === 'generation-unavailable') {
          setNoteConflict(null);
          setNoteError(`无法核实当前数据代次：${err.message}。已保留原笔记与当前草稿，未执行写入。`);
        } else {
          setNoteError(`笔记保存失败：${describeError(err)}。草稿已保留，可重试保存。`);
        }
      }
    } finally {
      if (sessionSeq === noteSessionSeqRef.current) {
        noteActionRef.current = false;
        if (aliveRef.current) {
          setSavingNote(false);
        }
      }
    }
  });

  const handleDeleteNote = trackAppWrite(async () => {
    if (!noteToDelete || noteActionRef.current || deletingCustomRef.current) return;
    const targetWordId = noteToDelete.wordId;
    const sessionSeq = noteSessionSeqRef.current;
    const isStaleSession = () =>
      !aliveRef.current ||
      sessionSeq !== noteSessionSeqRef.current ||
      currentWordIdRef.current !== targetWordId;

    noteActionRef.current = true;
    detailSeqRef.current += 1;
    setDeletingNote(true);
    setNoteError(null);
    try {
      const deleted = await deleteWordNote(targetWordId, noteToDelete, generation);
      if (isStaleSession()) return;
      if (!deleted) {
        setNoteToDelete(null);
        setEditingNote(false);
        const verified = await readVerifiedLatestNote(targetWordId, generation);
        if (isStaleSession()) return;
        if (verified.kind === 'generation-changed') {
          setNoteGenerationExpired(true);
          setNoteError(new DataGenerationError('generation-changed').message);
          return;
        }
        if (verified.kind === 'generation-unavailable') {
          setNoteError(
            `笔记已在其他页面修改，本次删除未生效，且无法核实当前数据代次：${verified.message}。已保留原笔记展示，请刷新后重试。`,
          );
          return;
        }
        if (verified.kind === 'read-error') {
          setNoteError(`笔记已在其他页面修改，且重新读取失败：${verified.message}`);
          return;
        }
        setDetails((prev) =>
          prev && prev.wordId === targetWordId ? { ...prev, note: verified.note } : prev,
        );
        setNoteError(
          verified.note === null
            ? '笔记已在其他页面被删除。'
            : '笔记已在其他页面修改。请查看最新内容后重新操作。',
        );
        return;
      }
      setDetails((prev) =>
        prev && prev.wordId === targetWordId ? { ...prev, note: null } : prev,
      );
      setNoteToDelete(null);
      setEditingNote(false);
      showToast('已删除笔记');
    } catch (err: unknown) {
      if (!isStaleSession()) {
        if (err instanceof DataGenerationError && err.code === 'generation-changed') {
          setNoteGenerationExpired(true);
          setNoteError(err.message);
        } else if (err instanceof DataGenerationError && err.code === 'generation-unavailable') {
          setNoteError(`无法核实当前数据代次：${err.message}。`);
        } else {
          setNoteError(describeError(err));
        }
        setNoteToDelete(null);
      }
    } finally {
      if (sessionSeq === noteSessionSeqRef.current) {
        noteActionRef.current = false;
        if (aliveRef.current) {
          setDeletingNote(false);
        }
      }
    }
  });

  if (loading) {
    return (
      <>
        {!hideNavBar && <NavBar onBack={onClose} title="词条详情" fallbackPath="/search" />}
        <div className={`${styles.page} ${hideNavBar ? styles.pageEmbedded : ''}`}>
          <div className={styles.loadingWrap}>
            <Spinner size={20} />
            <span>正在加载词条…</span>
          </div>
        </div>
      </>
    );
  }

  if (loadError) {
    return (
      <>
        {!hideNavBar && <NavBar onBack={onClose} title="词条详情" fallbackPath="/search" />}
        <div className={`${styles.page} ${hideNavBar ? styles.pageEmbedded : ''}`}>
          <InlineMessage tone="error">{loadError}</InlineMessage>
          {validWordId && (
            <Button variant="secondary" onClick={() => void loadDetails(validWordId)}>
              重试
            </Button>
          )}
        </div>
      </>
    );
  }

  if (!details) {
    return (
      <>
        {!hideNavBar && <NavBar onBack={onClose} title="词条详情" fallbackPath="/search" />}
        <div className={`${styles.page} ${hideNavBar ? styles.pageEmbedded : ''}`}>
          <EmptyState
            icon="search"
            title="找不到这个词条"
            description="该词条可能已被删除，或标识格式不正确。"
            actions={
              <Button
                variant="secondary"
                onClick={() => {
                  if (onClose) onClose();
                  else if (location.key !== 'default') {
                    void navigate(-1);
                  } else {
                    void navigate('/search', { replace: true });
                  }
                }}
              >
                返回
              </Button>
            }
          />
        </div>
      </>
    );
  }

  const dict = details.dictionary;
  const custom = details.custom;
  const note = details.note;
  const recallUnverified = recall?.phase === 'checking' || recall?.phase === 'unverified' || recall?.phase === 'restored';
  const recallCard = history?.recallCard ?? null;
  const spellingCard = history?.spellingCard ?? null;
  const currentTimeMs = +now();

  const headerPhonetic = custom?.phonetic?.trim() || dict?.phonetic || '';
  const hasTags =
    Boolean(dict?.tags.length) ||
    Boolean(dict && dict.collins > 0) ||
    Boolean(dict?.oxford);

  const dictTranslations = dict ? splitLines(dict.translation) : [];
  const dictDefinitions = dict ? splitLines(dict.definition) : [];
  const dictPos = dict?.partOfSpeech.trim() ?? '';
  const dictInflections = dict?.inflections ?? [];
  const hasDictCoreMeaning =
    dictTranslations.length > 0 || dictDefinitions.length > 0 || Boolean(dictPos);
  const hasDictSupplemental = dictInflections.length > 0 || hasTags;

  const customTranslations = custom ? splitLines(custom.translation) : [];
  const customDefinitions = custom?.definition ? splitLines(custom.definition) : [];
  const customPhonetic = custom?.phonetic?.trim() ?? '';
  const customPos = custom?.partOfSpeech?.trim() ?? '';
  const customHasAnyField =
    customTranslations.length > 0 ||
    customDefinitions.length > 0 ||
    Boolean(customPhonetic) ||
    Boolean(customPos);

  const hasNoteRecord = note !== null;
  const noteExamples = note?.examples.filter((example) => example.trim()) ?? [];
  const hasNoteContent = Boolean(
    note && (note.text.trim().length > 0 || noteExamples.length > 0),
  );

  // Recall card derived state (strictly from RecallCard contract)
  const hasLearnedRecallCard = Boolean(recallCard && recallCard.firstLearnedAt !== null);
  const hasValidRecallDue = Boolean(
    hasLearnedRecallCard && recallCard && isValidTimestamp(recallCard.fsrs.dueAt),
  );
  const isRecallDue = Boolean(
    hasValidRecallDue && recallCard && recallCard.fsrs.dueAt <= currentTimeMs,
  );

  // Spelling card derived state (strictly from SpellingCard contract & spellingMasteryStreak)
  const spellingStatus: SpellingStatus = spellingCard?.status ?? 'unpracticed';
  const hasPracticedSpellingCard = Boolean(spellingCard && spellingCard.status !== 'unpracticed');
  const hasValidSpellingDue = Boolean(
    hasPracticedSpellingCard && spellingCard && isValidTimestamp(spellingCard.fsrs.dueAt),
  );
  const isSpellingDue = Boolean(
    hasValidSpellingDue && spellingCard && spellingCard.fsrs.dueAt <= currentTimeMs,
  );
  const spellingStreak = spellingCard
    ? Math.max(0, spellingCard.consecutiveFirstTryWithoutHints)
    : 0;
  const spellingMasteryProgress =
    spellingStatus === 'mastered'
      ? spellingMasteryStreak
      : Math.min(spellingStreak, spellingMasteryStreak);

  const totalHistoryCount = (history?.recall.total ?? 0) + (history?.spelling.total ?? 0);
  const historyFilterOptions = [
    { value: 'all' as const, label: `全部 (${formatCount(totalHistoryCount)})` },
    { value: 'recall' as const, label: `背诵 (${formatCount(history?.recall.total ?? 0)})` },
    { value: 'spelling' as const, label: `拼写 (${formatCount(history?.spelling.total ?? 0)})` },
  ];

  return (
    <>
      {!hideNavBar && <NavBar onBack={onClose} fallbackPath="/search" />}

      <div className={`${styles.page} ${hideNavBar ? styles.pageEmbedded : ''}`}>
        {/* Layer 1: Word, phonetic, pronunciation */}
        <section className={styles.heroBlock} aria-label="单词概览">
          <div className={styles.wordHeadRow}>
            <h1 className={styles.word}>{details.word}</h1>
            {custom && <Tag tone="primary">自定义</Tag>}
          </div>

          {headerPhonetic && (
            <div className={styles.phoneticRow}>
              <span className={styles.phoneticText}>/{headerPhonetic}/</span>
            </div>
          )}

          <PronounceButtons
            word={details.word}
            preferredAccent={settings?.pronunciation ?? 'en-GB'}
          />
        </section>

        {/* Layer 2 & Layer 3: Core meanings (custom first, then builtin) + supplemental inflections & tags */}
        <Card className={styles.sectionCard} role="region" aria-label="核心释义">
          {custom && (
            <div className={styles.meaningGroup}>
              <div className={styles.sectionHead}>
                <h2 className={styles.sectionTitle}>自定义释义</h2>
                <div className={styles.headActions}>
                  <Button
                    variant="plain"
                    compact
                    onClick={() => void navigate(customEditPath(details.wordId))}
                  >
                    编辑
                  </Button>
                  <Button
                    variant="dangerTint"
                    compact
                    onClick={openDialog(() => setDeleteCustomOpen(true))}
                  >
                    删除自定义词条
                  </Button>
                </div>
              </div>

              {customHasAnyField ? (
                <div className={styles.meaningFields}>
                  {customTranslations.length > 0 && (
                    <div className={styles.fieldBlock}>
                      <span className={styles.fieldLabel}>中文释义</span>
                      <div className={styles.lines}>
                        {customTranslations.map((line, i) => (
                          <p key={`${i}-${line}`} className={styles.line}>
                            {line}
                          </p>
                        ))}
                      </div>
                    </div>
                  )}
                  {customPos && (
                    <div className={styles.fieldBlock}>
                      <span className={styles.fieldLabel}>词性</span>
                      <p className={styles.line}>{customPos}</p>
                    </div>
                  )}
                  {customDefinitions.length > 0 && (
                    <div className={styles.fieldBlock}>
                      <span className={styles.fieldLabel}>英文释义</span>
                      <div className={styles.lines}>
                        {customDefinitions.map((line, i) => (
                          <p key={`${i}-${line}`} className={styles.enLine}>
                            {line}
                          </p>
                        ))}
                      </div>
                    </div>
                  )}
                  {customPhonetic && customPhonetic !== headerPhonetic && (
                    <div className={styles.fieldBlock}>
                      <span className={styles.fieldLabel}>自定义音标</span>
                      <p className={styles.line}>/{customPhonetic}/</p>
                    </div>
                  )}
                </div>
              ) : (
                <p className={styles.emptyHint}>尚未填写自定义释义。</p>
              )}

              {customDeleteError && (
                <InlineMessage tone="error">{customDeleteError}</InlineMessage>
              )}
            </div>
          )}

          {dict && hasDictCoreMeaning && (
            <div
              className={`${styles.meaningGroup} ${custom ? styles.meaningGroupDivided : ''}`}
            >
              {custom && <h2 className={styles.subGroupTitle}>内置词典释义</h2>}
              <div className={styles.meaningFields}>
                {dictTranslations.length > 0 && (
                  <div className={styles.fieldBlock}>
                    <h3 className={styles.fieldLabel}>中文释义</h3>
                    <div className={styles.lines}>
                      {dictTranslations.map((line, i) => renderMeaningLine(line, i, styles.line))}
                    </div>
                  </div>
                )}

                {dictPos && (
                  <div className={styles.fieldBlock}>
                    <h3 className={styles.fieldLabel}>词性</h3>
                    <p className={styles.line}>{dictPos}</p>
                  </div>
                )}

                {dictDefinitions.length > 0 && (
                  <div className={styles.fieldBlock}>
                    <h3 className={styles.fieldLabel}>英文释义</h3>
                    <div className={styles.lines}>
                      {dictDefinitions.map((line, i) => renderMeaningLine(line, i, styles.enLine))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {!dict && !custom && (
            <div className={styles.meaningGroup}>
              <p className={styles.emptyHint}>暂无释义</p>
              <div className={styles.inlineActions}>
                <Button
                  variant="secondary"
                  compact
                  onClick={() => void navigate(customEditPath(details.wordId))}
                >
                  添加释义
                </Button>
              </div>
            </div>
          )}

          {/* Layer 3: Inflections, exam tags & dictionary supplemental info */}
          {dict && hasDictSupplemental && (
            <div
              className={`${styles.supplementalBlock} ${
                custom || hasDictCoreMeaning ? styles.meaningGroupDivided : ''
              }`}
            >
              {dictInflections.length > 0 && (
                <div className={styles.fieldBlock}>
                  <h3 className={styles.fieldLabel}>词形变化</h3>
                  <div className={styles.inflections}>
                    {dictInflections.map((item, idx) => (
                      <span
                        key={`${item.label}-${item.form}-${idx}`}
                        className={styles.inflectionChip}
                      >
                        <span className={styles.inflectionLabel}>{item.label}：</span>
                        <span className={styles.inflectionForm}>{item.form}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {hasTags && (
                <div className={styles.fieldBlock}>
                  <h3 className={styles.fieldLabel}>词典标签</h3>
                  <div className={styles.tagsRow}>
                    {dict.tags.map((tag) => (
                      <Tag key={tag} tone={tag.toLowerCase() === 'ky' ? 'primary' : 'default'}>
                        {tagLabel(tag)}
                      </Tag>
                    ))}
                    {dict.collins > 0 && <Tag>柯林斯 {dict.collins} 星</Tag>}
                    {dict.oxford && <Tag>牛津核心词</Tag>}
                  </div>
                </div>
              )}
            </div>
          )}
        </Card>

        {/* Layer 4: Personal notes & custom examples */}
        <Card className={styles.sectionCard} role="region" aria-label="我的笔记">
          <div className={styles.sectionHead}>
            <h2 className={styles.sectionTitle}>我的笔记</h2>
            {!editingNote && (
              <Button variant="plain" compact onClick={startEditNote}>
                {hasNoteContent ? '编辑' : '添加笔记'}
              </Button>
            )}
          </div>

          {noteError && <InlineMessage tone="error">{noteError}</InlineMessage>}

          {editingNote ? (
            <form className={styles.noteForm} onSubmit={(e) => void handleSaveNote(e)}>
              <TextArea
                label="笔记"
                placeholder="记录助记方法、搭配或易混点…"
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                disabled={savingNote || noteGenerationExpired}
              />
              <TextArea
                label="我的例句（每行一句）"
                placeholder="每行输入一条自己的例句"
                value={examplesText}
                onChange={(e) => setExamplesText(e.target.value)}
                disabled={savingNote || noteGenerationExpired}
              />
              <div className={styles.inlineActions}>
                {noteConflict?.kind === 'read-failed' ? (
                  <Button
                    key="note-retry-read"
                    type="button"
                    busy={savingNote}
                    disabled={noteGenerationExpired}
                    onClick={() => void handleRetryNoteConflictRead()}
                  >
                    重新读取最新笔记
                  </Button>
                ) : noteConflict?.kind === 'loaded' ? (
                  <Button
                    key="note-load-latest"
                    type="button"
                    disabled={savingNote || noteGenerationExpired}
                    onClick={handleLoadLatestNote}
                  >
                    加载最新笔记
                  </Button>
                ) : (
                  <Button
                    key="note-submit"
                    type="submit"
                    busy={savingNote}
                    disabled={noteGenerationExpired}
                  >
                    保存笔记
                  </Button>
                )}
                <Button
                  type="button"
                  variant="secondary"
                  disabled={savingNote}
                  onClick={cancelEditNote}
                >
                  取消
                </Button>
              </div>
            </form>
          ) : hasNoteContent && note ? (
            <>
              {note.text.trim() && (
                <div className={styles.fieldBlock}>
                  <span className={styles.fieldLabel}>笔记</span>
                  <p className={styles.noteText}>{note.text}</p>
                </div>
              )}
              {noteExamples.length > 0 && (
                <div className={styles.fieldBlock}>
                  <span className={styles.fieldLabel}>我的例句</span>
                  <ul className={styles.examples}>
                    {noteExamples.map((example, idx) => (
                      <li key={`${idx}-${example}`} className={styles.exampleItem}>
                        {example}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className={styles.noteFootRow}>
                {isValidTimestamp(note.updatedAt) && (
                  <span className={styles.noteUpdated}>
                    更新于 {formatDateTime(note.updatedAt)}
                  </span>
                )}
                <Button
                  variant="dangerTint"
                  compact
                  disabled={savingNote || deletingNote}
                  onClick={openDialog(() => setNoteToDelete(cloneNote(note)))}
                >
                  删除笔记
                </Button>
              </div>
            </>
          ) : hasNoteRecord ? (
            <>
              <p className={styles.emptyHint}>
                存在一条空白笔记记录，清理后即可解除对词条的笔记引用。
              </p>
              <div className={styles.inlineActions}>
                <Button
                  variant="dangerTint"
                  compact
                  disabled={savingNote || deletingNote}
                  onClick={openDialog(() => setNoteToDelete(cloneNote(note)))}
                >
                  清理空白笔记
                </Button>
              </div>
            </>
          ) : (
            <p className={styles.emptyHint}>还没有笔记，可以记录助记法或自己的例句。</p>
          )}
        </Card>

        {/* Layer 5 & Layer 6: Recall & Spelling status + collapsible FSRS + paginated history */}
        <Card className={styles.sectionCard} role="region" aria-label="学习记录">
          <div className={styles.sectionHead}>
            <h2 className={styles.sectionTitle}>学习记录</h2>
          </div>

          {historyLoading ? (
            <div className={styles.loadingInline}>
              <Spinner size={16} />
              <span>正在加载学习记录…</span>
            </div>
          ) : historyError ? (
            <InlineMessage tone="error">
              <div className={styles.inlineRetryRow}>
                <span>{historyError}</span>
                {validWordId && (
                  <Button
                    variant="secondary"
                    compact
                    onClick={() => void loadHistory(validWordId)}
                  >
                    重新读取
                  </Button>
                )}
              </div>
            </InlineMessage>
          ) : (
            history && (
              <>
                {/* Layer 5: Side-by-side Recall & Spelling learning status */}
                <div className={styles.statusCardsGrid}>
                  {/* Recall Status Panel */}
                  <section className={styles.statusPanel} aria-label="背诵学习状态">
                    <div className={styles.statusPanelHead}>
                      <h3 className={styles.statusPanelTitle}>背诵状态</h3>
                      <div className={styles.statusTags}>
                        {recallUnverified ? <Tag tone="warning">待核对</Tag> : hasLearnedRecallCard && recallCard ? (
                          <>
                            {recallCard.fsrs.state === 'review' ? (
                              <Tag tone="primary">已进入复习阶段</Tag>
                            ) : recallCard.fsrs.state === 'relearning' ? (
                              <Tag tone="warning">重学巩固中</Tag>
                            ) : recallCard.fsrs.state === 'learning' ? (
                              <Tag tone="primary">学习阶段</Tag>
                            ) : (
                              <Tag>未学习</Tag>
                            )}
                            {isRecallDue && <Tag tone="warning">待复习</Tag>}
                          </>
                        ) : (
                          <Tag>未学习</Tag>
                        )}
                      </div>
                    </div>

                    {recallUnverified ? null : hasLearnedRecallCard && recallCard ? (
                      <>
                        {recallCard.fsrs.state === 'review' && (
                          <p className={styles.statusHint}>
                            该词已进入间隔复习阶段，将按记忆曲线定期安排复习，并非永久免复习。
                          </p>
                        )}

                        <div className={styles.metricsGrid}>
                          <div className={styles.metricCell}>
                            <span className={styles.fieldLabel}>下次复习</span>
                            <span className={styles.metricVal}>
                              {hasValidRecallDue ? formatDateTime(recallCard.fsrs.dueAt) : '—'}
                            </span>
                          </div>
                          <div className={styles.metricCell}>
                            <span className={styles.fieldLabel}>上次复习</span>
                            <span className={styles.metricVal}>
                              {isValidTimestamp(recallCard.fsrs.lastReviewAt)
                                ? formatDateTime(recallCard.fsrs.lastReviewAt)
                                : '—'}
                            </span>
                          </div>
                          <div className={styles.metricCell}>
                            <span className={styles.fieldLabel}>首次学习</span>
                            <span className={styles.metricVal}>
                              {isValidTimestamp(recallCard.firstLearnedAt)
                                ? formatDateTime(recallCard.firstLearnedAt)
                                : '—'}
                            </span>
                          </div>
                          <div className={styles.metricCell}>
                            <span className={styles.fieldLabel}>学习次数</span>
                            <span className={styles.metricVal}>
                              {formatCount(recallCard.learningCount)}
                            </span>
                          </div>
                          <div className={styles.metricCell}>
                            <span className={styles.fieldLabel}>复习次数</span>
                            <span className={styles.metricVal}>
                              {formatCount(recallCard.reviewCount)}
                            </span>
                          </div>
                          <div className={styles.metricCell}>
                            <span className={styles.fieldLabel}>遗忘次数</span>
                            <span className={styles.metricVal}>
                              {formatCount(recallCard.fsrs.lapses)}
                            </span>
                          </div>
                        </div>

                        <div className={styles.fsrsDisclosure}>
                          <button
                            type="button"
                            className={styles.fsrsToggle}
                            aria-expanded={fsrsExpanded}
                            onClick={() => setFsrsExpanded((prev) => !prev)}
                          >
                            <span>{fsrsExpanded ? '收起 FSRS 记忆参数' : '展开 FSRS 记忆参数'}</span>
                          </button>

                          {fsrsExpanded && <FsrsDetailsGrid fsrs={recallCard.fsrs} />}
                        </div>
                      </>
                    ) : (
                      <p className={styles.emptyHint}>
                        {history.recall.total > 0
                          ? `当前背诵状态为未学习（进度曾重置），保留 ${formatCount(history.recall.total)} 条历史背诵记录。`
                          : '该词当前尚未开始背诵学习。'}
                      </p>
                    )}
                    <div className={styles.spellingResetRow}>
                      {recall?.phase === 'checking' ? <p role="status">背诵重置已提交，正在核对最新状态…</p>
                        : recall?.phase === 'restored' || recall?.phase === 'unverified' ? (
                          <div role="alert">
                            <p>{recall.message}</p>
                            {recall.phase === 'unverified' && (
                              <Button variant="secondary" compact onClick={() => {
                                if (recallRef.current === recall) void verifyRecall(details.wordId);
                              }}>重新核对背诵状态</Button>
                            )}
                          </div>
                        ) : recallCard ? (
                          <Button variant="dangerTint" compact
                            disabled={spellingResetOpen || spellingResetBusy || !!spellingResetPostCommit || !!spellingResetRestoredMode}
                            onClick={openDialog(() => {
                              if (!recallRef.current && !spellDialogRef.current && !spellingResetPostCommitRef.current &&
                                  !spellingResetBusyRef.current && !spellingResetRestoredModeRef.current &&
                                  !pickerOpen && !deleteCustomOpen && !noteToDelete) void previewRecall(details.wordId);
                            })}>重置背诵状态</Button>
                        ) : <p className={styles.emptyHint}>暂无可重置的背诵状态。</p>}
                    </div>
                  </section>

                  {/* Spelling Status Panel */}
                  <section className={styles.statusPanel} aria-label="拼写学习状态">
                    <div className={styles.statusPanelHead}>
                      <h3 className={styles.statusPanelTitle}>拼写状态</h3>
                      <div className={styles.statusTags}>
                        <Tag tone={spellingStatusTone(spellingStatus)}>
                          {spellingStatusLabel(spellingStatus)}
                        </Tag>
                        {isSpellingDue && <Tag tone="warning">已到期</Tag>}
                      </div>
                    </div>

                    {hasPracticedSpellingCard && spellingCard ? (
                      <>
                        <p className={styles.statusHint}>
                          {spellingStatus === 'mastered'
                            ? '已达成拼写熟练，仍会按独立拼写 FSRS 排程定期复习。'
                            : spellingStatus === 'incorrect'
                              ? `最近一次拼写错误，连续无提示次数已归零，需连续 ${spellingMasteryStreak} 次无提示拼对达成熟练。`
                              : spellingStreak === 0
                                ? `最近一次在提示后拼对，连续无提示次数已归零，需连续 ${spellingMasteryStreak} 次无提示拼对达成熟练。`
                                : `再连续无提示拼对 ${formatCount(Math.max(1, spellingMasteryStreak - spellingStreak))} 次即可达成拼写熟练。`}
                        </p>

                        <div className={styles.metricsGrid}>
                          <div className={styles.metricCell}>
                            <span className={styles.fieldLabel}>下次拼写复习</span>
                            <span className={styles.metricVal}>
                              {hasValidSpellingDue
                                ? formatDateTime(spellingCard.fsrs.dueAt)
                                : '暂无有效排程'}
                            </span>
                          </div>
                          <div className={styles.metricCell}>
                            <span className={styles.fieldLabel}>上次拼写</span>
                            <span className={styles.metricVal}>
                              {isValidTimestamp(spellingCard.fsrs.lastReviewAt)
                                ? formatDateTime(spellingCard.fsrs.lastReviewAt)
                                : '—'}
                            </span>
                          </div>
                          <div className={styles.metricCell}>
                            <span className={styles.fieldLabel}>连续无提示拼对</span>
                            <span className={styles.metricVal}>
                              {formatCount(spellingStreak)} 次
                            </span>
                          </div>
                          <div className={styles.metricCell}>
                            <span className={styles.fieldLabel}>熟练进度</span>
                            <span className={styles.metricVal}>
                              {formatCount(spellingMasteryProgress)} / {spellingMasteryStreak}
                              {spellingStatus === 'mastered' ? '（已熟练）' : ''}
                            </span>
                          </div>
                        </div>

                        <div className={styles.fsrsDisclosure}>
                          <button
                            type="button"
                            className={styles.fsrsToggle}
                            aria-expanded={spellingFsrsExpanded}
                            onClick={() => setSpellingFsrsExpanded((prev) => !prev)}
                          >
                            <span>
                              {spellingFsrsExpanded ? '收起拼写 FSRS 参数' : '展开拼写 FSRS 参数'}
                            </span>
                          </button>

                          {spellingFsrsExpanded && (
                            <FsrsDetailsGrid fsrs={spellingCard.fsrs} includeLapses />
                          )}
                        </div>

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
                        ) : spellingResetPostCommit?.kind === 'verifying' ? (
                          <div className={styles.loadingInline} role="status">
                            <Spinner size={16} />
                            <span>正在核对最新拼写状态…</span>
                          </div>
                        ) : spellingResetPostCommit?.kind === 'generation-unavailable' ? (
                          <InlineMessage tone="warning">
                            <div className={styles.inlineRetryRow}>
                              <span>
                                重置已提交，但暂时无法核实当前数据代次（
                                {spellingResetPostCommit.message}
                                ）。请勿重复重置，请关闭旧版页面或点击右侧进行只读核对。
                              </span>
                              <Button
                                variant="secondary"
                                compact
                                busy={recheckingSpellingAfterReset}
                                onClick={() => void handleRecheckSpellingAfterReset()}
                              >
                                重新核对状态
                              </Button>
                            </div>
                          </InlineMessage>
                        ) : spellingResetPostCommit?.kind === 'reload-failed' ? (
                          <InlineMessage tone="warning">
                            <div className={styles.inlineRetryRow}>
                              <span>
                                重置已提交，当前状态暂时无法重新读取（
                                {spellingResetPostCommit.message}
                                ）。请勿重复重置，点击右侧重新核对。
                              </span>
                              <Button
                                variant="secondary"
                                compact
                                busy={recheckingSpellingAfterReset}
                                onClick={() => void handleRecheckSpellingAfterReset()}
                              >
                                重新核对状态
                              </Button>
                            </div>
                          </InlineMessage>
                        ) : (
                          <div className={styles.spellingResetRow}>
                            <Button
                              variant="dangerTint"
                              compact
                              disabled={spellingResetBusy || !!recall}
                              onClick={openDialog(handleOpenSpellingReset)}
                            >
                              重置拼写状态
                            </Button>
                          </div>
                        )}
                      </>
                    ) : (
                      <>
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
                        ) : spellingResetPostCommit?.kind === 'generation-unavailable' ? (
                          <InlineMessage tone="warning">
                            <div className={styles.inlineRetryRow}>
                              <span>
                                重置已提交，但暂时无法核实当前数据代次（
                                {spellingResetPostCommit.message}
                                ）。请勿重复重置，请关闭旧版页面或点击右侧进行只读核对。
                              </span>
                              <Button
                                variant="secondary"
                                compact
                                busy={recheckingSpellingAfterReset}
                                onClick={() => void handleRecheckSpellingAfterReset()}
                              >
                                重新核对状态
                              </Button>
                            </div>
                          </InlineMessage>
                        ) : spellingResetPostCommit?.kind === 'reload-failed' ? (
                          <InlineMessage tone="warning">
                            <div className={styles.inlineRetryRow}>
                              <span>
                                重置已提交，当前状态暂时无法重新读取（
                                {spellingResetPostCommit.message}
                                ）。请勿重复重置，点击右侧重新核对。
                              </span>
                              <Button
                                variant="secondary"
                                compact
                                busy={recheckingSpellingAfterReset}
                                onClick={() => void handleRecheckSpellingAfterReset()}
                              >
                                重新核对状态
                              </Button>
                            </div>
                          </InlineMessage>
                        ) : null}
                        <p className={styles.emptyHint}>
                          {history.spelling.total > 0
                            ? `当前无有效拼写卡片状态（未拼写，当前进度已重置），仍保留 ${formatCount(history.spelling.total)} 条历史拼写记录。`
                            : `该词尚未进行拼写练习。连续 ${spellingMasteryStreak} 次无提示一次拼对后达成拼写熟练。`}
                        </p>
                      </>
                    )}
                  </section>
                </div>

                {/* Layer 6: Paginated Recall & Spelling History */}
                <div className={styles.historySection}>
                  <div className={styles.historyHeader}>
                    <h3 className={styles.sectionTitle}>详细学习记录</h3>
                    {totalHistoryCount > 0 && (
                      <SegmentedControl
                        options={historyFilterOptions}
                        value={historyFilter}
                        onChange={setHistoryFilter}
                        aria-label="筛选学习记录类型"
                      />
                    )}
                  </div>

                  {(historyFilter === 'all' || historyFilter === 'recall') && (
                    <HistoryList
                      title="历史背诵记录"
                      moreLabel="加载更多历史记录"
                      rows={history.recall.items.map((item) => ({
                        ...item,
                        label: `${recallRatingLabel(item.rating)} (${item.rating})`,
                        task: historySourceLabel(item),
                      }))}
                      total={history.recall.total}
                      busy={historyLoadingMore.recall}
                      error={historyMoreError.recall}
                      disabled={recallUnverified}
                      onLoadMore={() => void handleLoadMoreHistory('recall')}
                    />
                  )}
                  {(historyFilter === 'all' || historyFilter === 'spelling') && (
                    <HistoryList
                      title="历史拼写记录"
                      moreLabel="加载更多拼写记录"
                      rows={history.spelling.items.map((item) => ({
                        ...item,
                        label: `${spellingRatingLabels[item.rating]} (${item.rating})`,
                        task: spellingSubmissionMeta(item),
                      }))}
                      total={history.spelling.total}
                      busy={historyLoadingMore.spelling}
                      error={historyMoreError.spelling}
                      disabled={recallUnverified}
                      onLoadMore={() => void handleLoadMoreHistory('spelling')}
                    />
                  )}
                </div>
              </>
            )
          )}
        </Card>

        {/* Wordbook Memberships */}
        <Card className={styles.sectionCard} role="region" aria-label="所属单词本">
          <div className={styles.sectionHead}>
            <h2 className={styles.sectionTitle}>所属单词本</h2>
            {memberships.kind === 'ready' && memberships.items.length > 0 && (
              <span className={styles.membershipCount}>
                共 {formatCount(memberships.items.length)} 本
              </span>
            )}
          </div>

          {memberships.kind === 'loading' ? (
            <div className={styles.loadingInline}>
              <Spinner size={16} />
              <span>正在读取所属单词本…</span>
            </div>
          ) : memberships.kind === 'generation-changed' ? (
            <InlineMessage tone="error">{memberships.message}</InlineMessage>
          ) : memberships.kind === 'error' ? (
            <InlineMessage tone="error">
              <div className={styles.inlineRetryRow}>
                <span>读取所属单词本失败：{memberships.message}</span>
                {validWordId && (
                  <Button
                    variant="secondary"
                    compact
                    onClick={() => void loadMemberships(validWordId)}
                  >
                    重新读取
                  </Button>
                )}
              </div>
            </InlineMessage>
          ) : memberships.items.length === 0 ? (
            <p className={styles.emptyHint}>尚未加入任何单词本。</p>
          ) : (
            <ul className={styles.membershipList}>
              {memberships.items.map((item) => (
                <li key={item.wordbookId} className={styles.membershipItem}>
                  <span className={styles.membershipName}>{item.name}</span>
                  {item.isActive && <Tag tone="primary">当前学习本</Tag>}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className={styles.bottomActions}>
          {onClose ? (
            <Button variant="secondary" fullWidth onClick={openDialog(() => setPickerOpen(true))}>
              加入其他单词本…
            </Button>
          ) : active ? (
            <>
              <Button fullWidth busy={addingActive} onClick={() => void handleAddActive()}>
                加入「{active.name}」
              </Button>
              <Button
                variant="secondary"
                fullWidth
                onClick={openDialog(() => setPickerOpen(true))}
              >
                加入其他单词本…
              </Button>
            </>
          ) : (
            <Button fullWidth onClick={openDialog(() => setPickerOpen(true))}>
              加入单词本…
            </Button>
          )}
        </div>
      </div>

      <WordbookPicker
        open={pickerOpen}
        title="选择目标单词本"
        onSelect={handleAddToBook}
        onClose={() => setPickerOpen(false)}
      />

      <ConfirmDialog
        open={deleteCustomOpen}
        title="删除自定义词条"
        description={
          dict
            ? `确定删除「${details.word}」的自定义释义吗？删除后将显示词典释义。`
            : `确定删除自定义词条「${details.word}」吗？若该词仍被单词本、笔记或学习记录引用，将保留词条以保护数据。`
        }
        confirmLabel="删除"
        danger
        busy={deletingCustom}
        onConfirm={() => void handleConfirmDeleteCustom()}
        onCancel={() => setDeleteCustomOpen(false)}
      />

      <ConfirmDialog
        open={noteToDelete !== null}
        title="删除笔记"
        description={`确定删除「${details.word}」的个人笔记和例句吗？此操作无法撤销。`}
        confirmLabel="删除"
        danger
        busy={deletingNote}
        onConfirm={() => void handleDeleteNote()}
        onCancel={() => setNoteToDelete(null)}
      />

      {recall && recall.phase !== 'checking' && recall.phase !== 'restored' && recall.phase !== 'unverified' && (
        <RecallResetSheet dialog={recall} word={details.word} onClose={closeRecall}
          onRetry={() => { if (recallRef.current === recall) void previewRecall(details.wordId); }}
          onConfirm={() => void confirmRecall()} />
      )}
      <SpellingResetSheet
        open={spellingResetOpen}
        mode="single"
        wordLabel={details.word}
        loadingPreview={spellingResetLoading}
        preview={spellingResetPreview}
        previewError={spellingResetError}
        generationExpired={spellingResetRestoredMode !== null}
        generationUnavailableMessage={spellingResetGenUnavailable}
        notice={spellingResetNotice}
        busy={spellingResetBusy}
        onRetryPreview={() => {
          if (details) {
            void loadSingleSpellingResetPreview(details.wordId);
          }
        }}
        onReloadPreviewAfterAbandon={async (result) => {
          onSessionAbandoned?.(result);
          const prevResettableCount = spellingResetPreview?.resettableCount ?? null;
          const updated = await loadSingleSpellingResetPreview(details.wordId, {
            keepExistingPreview: false,
            throwOnError: true,
          });
          if (!updated) return;
          if (updated.blockingActiveSessions.length > 0) {
            setSpellingResetNotice(
              '已放弃所选拼写轮次，但仍有其他未完成的拼写轮次包含该词，需全部处理后才能重置。',
            );
          } else if (updated.resettableCount === 0) {
            setSpellingResetNotice('已放弃所选拼写轮次。重新核对后，该词已无需要重置的拼写状态。');
            void loadHistory(details.wordId, { silent: true });
          } else if (
            prevResettableCount !== null &&
            updated.resettableCount !== prevResettableCount
          ) {
            setSpellingResetNotice(
              '已放弃所选拼写轮次，重新核对发现目标状态已变化，请核对最新影响范围后再次确认是否重置拼写状态。',
            );
          } else {
            setSpellingResetNotice(
              '已放弃所选拼写轮次，并已重新核对影响范围。请再次确认是否重置拼写状态。',
            );
          }
        }}
        onBlockingSessionResolvedExternally={() => {
          void loadSingleSpellingResetPreview(details.wordId);
        }}
        onAbandonGenerationChanged={() => {
          // Lock outer reset sheet without unmounting it so nested AbandonSessionSheet
          // remains visible to present its exact pre-commit/post-commit restore notice.
          enterSpellingRestoredTerminal('pre-commit');
        }}
        onConfirm={() => void handleConfirmSpellingReset()}
        onClose={handleCloseSpellingReset}
      />
    </>
  );
}

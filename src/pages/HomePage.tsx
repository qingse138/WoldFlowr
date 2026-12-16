import { PageTools } from '../components/PageTools';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { trackAppWrite } from '../lib/app-writes';
import { now } from '../lib/clock';
import { studyDateAt } from '../lib/study-day';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { DictionaryStatusCard } from '../components/DictionaryStatusCard';
import { EmptyState } from '../components/EmptyState';
import {
  bookImportPath,
  bookPath,
  describeError,
  formatCount,
  formatDateTime,
  formatPercent,
  studyPath,
} from '../components/format';
import { Icon } from '../components/Icon';
import { consolidationFromHome, consolidationPath } from '../components/consolidation-ui';
import { DailyPlanEditor, type PlanField } from '../components/DailyPlanEditor';
import { ReviewForecast } from '../components/ReviewForecast';
import { InlineMessage } from '../components/InlineMessage';
import { Sheet } from '../components/Sheet';
import { TextField } from '../components/TextField';
import { useToast } from '../components/Toast';
import { WordbookPicker } from '../components/WordbookPicker';
import { useSettings } from '../hooks/useSettings';
import { useWordbooks } from '../hooks/useWordbooks';
import { isBackupReminderDue } from '../services/backup';
import {
  getConsolidationCandidates,
  listResumableConsolidationSessions,
} from '../services/consolidation-sessions';
import { DataGenerationError, getDataGeneration, type DataGeneration } from '../services/data-generation';
import {
  getHomeLearningData,
  listResumableRecallSessions,
  type HomeLearningData,
  type ResumableRecallSession,
} from '../services/home-learning';
import { RecallError } from '../services/recall-queue';
import { getRecallSession, startRecallSession } from '../services/recall-sessions';
import { getSettings } from '../services/settings';
import { createWordbook, WordbookError } from '../services/wordbooks';
import type { StudyDate, WordbookId } from '../types';
import styles from './HomePage.module.css';

type HomeQuery = { wordbookId: WordbookId | null; blocked: boolean };
type HomeSnapshot = {
  query: HomeQuery;
  data: HomeLearningData;
  resumable: ResumableRecallSession[];
  resumeError: string | null;
};
type HomeRequest = {
  query: HomeQuery;
  readAgain: boolean;
  promise: Promise<HomeLearningData | null>;
};
type ConsolidationQuery = {
  wordbookId: WordbookId | null;
  blocked: boolean;
  generation: DataGeneration;
  dayBoundary: number | undefined;
};
type ConsolidationRequest = {
  query: ConsolidationQuery;
  readAgain: boolean;
  promise: Promise<void>;
};
type ConsolidationStatus =
  | {
      kind: 'loading';
      query: ConsolidationQuery;
    }
  | {
      kind: 'ready';
      query: ConsolidationQuery;
      studyDate: StudyDate;
      candidateCount: number;
      todayResumableCount: number;
      pastResumableCount: number;
    }
  | {
      kind: 'error';
      query: ConsolidationQuery;
      message: string;
      reopen?: boolean;
    };

const MAX_CONSOLIDATION_MISMATCH_RETRIES = 2;

function formatConsolidationSummary(status: Extract<ConsolidationStatus, { kind: 'ready' }>): string {
  const { candidateCount, todayResumableCount, pastResumableCount } = status;
  if (candidateCount === 0 && todayResumableCount === 0 && pastResumableCount === 0) {
    return '今天还没有可巩固的单词';
  }
  const parts: string[] = [];
  if (candidateCount > 0) {
    parts.push(`可巩固 ${formatCount(candidateCount)} 词`);
  }
  if (todayResumableCount > 0) {
    parts.push('有未完成的巩固轮次');
  }
  if (pastResumableCount > 0) {
    parts.push('有往日未完成的巩固断点');
  }
  return parts.join(' · ');
}

const HOME_REFRESH_INTERVAL_MS = 30_000;
async function withSettingsRetry<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (err: unknown) {
    if (err instanceof RecallError && err.code === 'settings-changed') {
      return operation();
    }
    throw err;
  }
}

export function HomePage() {
  const generation = useDataGeneration();
  const navigate = useNavigate();
  const { settings } = useSettings();
  const { active: currentBook, loading, error: booksError, refresh, selectActive } = useWordbooks();
  const { showToast } = useToast();

  const [snapshot, setSnapshot] = useState<HomeSnapshot | null>(null);
  const [readError, setReadError] = useState<{ query: HomeQuery; message: string } | null>(null);
  const [pendingQuery, setPendingQuery] = useState<HomeQuery | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [switchingBook, setSwitchingBook] = useState(false);
  const switchingBookRef = useRef(false);
  const [startingStudy, setStartingStudy] = useState(false);
  const startingStudyRef = useRef(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);

  const [editing, setEditing] = useState<PlanField | null>(null);
  const [consolidation, setConsolidation] = useState<ConsolidationStatus | null>(null);

  const activeId = currentBook?.id ?? null;
  const retention = settings?.desiredRetention;
  const dayBoundary = settings?.dayBoundaryMinutes;
  const reviewAcross = settings?.reviewAcrossWordbooks;
  const homeQuery = useMemo<HomeQuery>(
    () => ({ wordbookId: activeId, blocked: loading || switchingBook }),
    [activeId, loading, switchingBook, retention, dayBoundary, reviewAcross],
  );
  const consolidationQuery = useMemo<ConsolidationQuery>(
    () => ({ wordbookId: activeId, blocked: loading || switchingBook, generation, dayBoundary }),
    [activeId, loading, switchingBook, generation, dayBoundary],
  );
  const queryRef = useRef(homeQuery);
  queryRef.current = homeQuery;
  const consolidationQueryRef = useRef(consolidationQuery);
  consolidationQueryRef.current = consolidationQuery;
  const requestRef = useRef<HomeRequest | null>(null);
  const consolidationRequestRef = useRef<ConsolidationRequest | null>(null);
  const daySyncGuardRef = useRef<string | null>(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      consolidationRequestRef.current = null;
    };
  }, []);

  const fetchConsolidationStatus = useCallback(
    (mode: 'refresh' | 'invalidate' = 'refresh'): Promise<void> => {
      const query = consolidationQueryRef.current;
      const targetBookId = query.wordbookId;
      if (!aliveRef.current || query.blocked || switchingBookRef.current || !targetBookId) {
        consolidationRequestRef.current = null;
        if (aliveRef.current) setConsolidation(null);
        return Promise.resolve();
      }

      if (mode === 'invalidate') {
        setConsolidation({ kind: 'loading', query });
      }

      const pending = consolidationRequestRef.current;
      if (pending?.query === query) {
        if (mode === 'invalidate') pending.readAgain = true;
        return pending.promise;
      }

      const ownsQuery = (): boolean =>
        aliveRef.current &&
        consolidationRequestRef.current === request &&
        consolidationQueryRef.current === query &&
        !switchingBookRef.current;

      if (mode === 'refresh') {
        setConsolidation((previous) =>
          previous && previous.query === query && previous.kind === 'ready'
            ? previous
            : { kind: 'loading', query },
        );
      }

      const request: ConsolidationRequest = {
        query,
        readAgain: false,
        promise: Promise.resolve().then(async () => {
          let mismatchRetries = 0;
          try {
            while (ownsQuery()) {
              request.readAgain = false;
              const [candidates, sessions] = await Promise.all([
                getConsolidationCandidates(),
                listResumableConsolidationSessions(),
              ]);
              // Post-read context & generation verification (captures silent restore / concurrent book switch).
              const [liveSettings, liveGeneration] = await Promise.all([
                getSettings(),
                getDataGeneration(),
              ]);
              if (!ownsQuery()) return;
              if (request.readAgain) continue;

              if (candidates.generation !== query.generation || liveGeneration !== query.generation) {
                throw new DataGenerationError('generation-changed');
              }

              const bookMismatch =
                candidates.wordbookId !== targetBookId ||
                liveSettings.activeWordbookId !== targetBookId;
              const foreignSessionDetected = sessions.some(
                (session) => session.wordbookId !== targetBookId,
              );
              const boundaryChanged =
                query.dayBoundary !== undefined &&
                liveSettings.dayBoundaryMinutes !== query.dayBoundary;
              const expectedStudyDate = studyDateAt(now(), liveSettings.dayBoundaryMinutes);
              const studyDateStale = candidates.studyDate !== expectedStudyDate;

              let futureSessionDetected = false;
              let todayResumableCount = 0;
              let pastResumableCount = 0;
              if (!foreignSessionDetected) {
                for (const session of sessions) {
                  if (session.studyDate > candidates.studyDate) {
                    futureSessionDetected = true;
                    break;
                  }
                  if (session.studyDate === candidates.studyDate) {
                    todayResumableCount += 1;
                  } else {
                    pastResumableCount += 1;
                  }
                }
              }

              if (
                bookMismatch ||
                foreignSessionDetected ||
                boundaryChanged ||
                futureSessionDetected ||
                studyDateStale
              ) {
                setConsolidation({ kind: 'loading', query });
                if (bookMismatch) {
                  await refresh();
                  if (!ownsQuery()) return;
                }
                if (request.readAgain) continue;
                if (mismatchRetries < MAX_CONSOLIDATION_MISMATCH_RETRIES) {
                  mismatchRetries += 1;
                  continue;
                }
                const missingBook =
                  candidates.wordbookId === null || liveSettings.activeWordbookId === null;
                setConsolidation({
                  kind: 'error',
                  query,
                  message: missingBook
                    ? '当前单词本已不存在，请刷新核对'
                    : futureSessionDetected || boundaryChanged || studyDateStale
                      ? '学习日上下文已变化，请重试'
                      : '当前词本状态已变化，请重试',
                });
                return;
              }

              setConsolidation({
                kind: 'ready',
                query,
                studyDate: candidates.studyDate,
                candidateCount: candidates.items.length,
                todayResumableCount,
                pastResumableCount,
              });
              return;
            }
          } catch (err: unknown) {
            if (!ownsQuery()) return;
            if (err instanceof DataGenerationError) {
              setConsolidation({
                kind: 'error',
                query,
                message: '数据已恢复，请重新打开首页核对',
                reopen: true,
              });
              return;
            }
            setConsolidation({
              kind: 'error',
              query,
              message: describeError(err),
            });
          } finally {
            if (consolidationRequestRef.current === request) {
              consolidationRequestRef.current = null;
            }
          }
        }),
      };

      consolidationRequestRef.current = request;
      return request.promise;
    },
    [refresh],
  );

  const fetchHomeData = useCallback((mode: 'refresh' | 'invalidate' = 'refresh') => {
    const query = queryRef.current;
    if (!aliveRef.current || query.blocked || switchingBookRef.current) return Promise.resolve(null);
    if (mode === 'invalidate') {
      setSnapshot(null);
      setReadError(null);
    }
    const pending = requestRef.current;
    if (pending?.query === query) {
      if (mode === 'invalidate') pending.readAgain = true;
      return pending.promise;
    }

    const ownsQuery = (): boolean =>
      aliveRef.current && requestRef.current === request &&
      queryRef.current === query && !switchingBookRef.current;
    setPendingQuery(query);
    const request: HomeRequest = {
      query,
      readAgain: false,
      promise: Promise.resolve().then(async () => {
        try {
          while (ownsQuery()) {
            request.readAgain = false;
            const [home, sessions] = await Promise.allSettled([
              withSettingsRetry(getHomeLearningData),
              listResumableRecallSessions(),
            ]);
            if (!ownsQuery()) return null;
            // Coalesce foreground invalidations into one fresh read after this one finishes.
            if (request.readAgain) continue;

            if (home.status === 'rejected') {
              setSnapshot(null);
              setReadError({ query, message: describeError(home.reason) });
              return null;
            }
            const data = home.value;
            if ((data.wordbook?.id ?? null) !== query.wordbookId) {
              setSnapshot(null);
              await refresh();
              if (request.readAgain) continue;
              return null;
            }
            setReadError(null);
            setSnapshot({
              query,
              data,
              resumable: sessions.status === 'fulfilled' ? sessions.value : [],
              resumeError: sessions.status === 'rejected' ? describeError(sessions.reason) : null,
            });
            return data;
          }
          return null;
        } finally {
          if (requestRef.current === request) {
            requestRef.current = null;
            if (aliveRef.current) setPendingQuery((previous) => previous === query ? null : previous);
          }
        }
      }),
    };
    requestRef.current = request;
    return request.promise;
  }, [refresh]);

  useEffect(() => {
    void fetchHomeData();
  }, [homeQuery, fetchHomeData]);

  useEffect(() => {
    void fetchConsolidationStatus();
  }, [consolidationQuery, fetchConsolidationStatus]);

  useEffect(() => {
    const pollIfVisible = () => {
      if (document.visibilityState === 'visible') {
        void fetchHomeData();
        void fetchConsolidationStatus('refresh');
      }
    };
    const refreshOnReturn = () => {
      if (document.visibilityState === 'visible') {
        void fetchHomeData('invalidate');
        void fetchConsolidationStatus('invalidate');
      }
    };
    const timer = window.setInterval(pollIfVisible, HOME_REFRESH_INTERVAL_MS);
    document.addEventListener('visibilitychange', refreshOnReturn);
    window.addEventListener('pageshow', refreshOnReturn);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshOnReturn);
      window.removeEventListener('pageshow', refreshOnReturn);
    };
  }, [fetchHomeData, fetchConsolidationStatus]);

  const currentSnapshot = snapshot?.query === homeQuery ? snapshot : null;
  const homeData = currentSnapshot?.data ?? null;
  const homeError = readError?.query === homeQuery ? readError.message : null;
  const active = homeData?.wordbook ?? currentBook;
  const homeReady = Boolean(homeData) && pendingQuery !== homeQuery && !homeQuery.blocked;
  const canUseHomeData = () => homeReady && !switchingBookRef.current && requestRef.current?.query !== homeQuery;

  const matchedConsolidation =
    consolidation && consolidation.query === consolidationQuery ? consolidation : null;
  const homeStudyDate = homeData?.plan.studyDate ?? null;
  const consStudyDate = matchedConsolidation?.kind === 'ready' ? matchedConsolidation.studyDate : null;
  const consolidationOlderThanHome = Boolean(
    homeStudyDate && consStudyDate && consStudyDate < homeStudyDate,
  );
  const homeOlderThanConsolidation = Boolean(
    homeStudyDate && consStudyDate && homeStudyDate < consStudyDate,
  );

  useEffect(() => {
    if (consolidationOlderThanHome && homeStudyDate && consStudyDate) {
      const key = `cons:${homeStudyDate}:${consStudyDate}`;
      if (daySyncGuardRef.current !== key) {
        daySyncGuardRef.current = key;
        void fetchConsolidationStatus('invalidate');
      }
      return;
    }
    if (homeOlderThanConsolidation && homeStudyDate && consStudyDate) {
      const key = `home:${homeStudyDate}:${consStudyDate}`;
      if (daySyncGuardRef.current !== key) {
        daySyncGuardRef.current = key;
        void fetchHomeData('invalidate');
      }
      return;
    }
    if (homeStudyDate && consStudyDate && homeStudyDate === consStudyDate) {
      daySyncGuardRef.current = null;
    }
  }, [
    consolidationOlderThanHome,
    homeOlderThanConsolidation,
    homeStudyDate,
    consStudyDate,
    fetchConsolidationStatus,
    fetchHomeData,
  ]);

  const currentConsolidation =
    matchedConsolidation && !consolidationOlderThanHome ? matchedConsolidation : null;
  const consolidationSummaryText =
    currentConsolidation?.kind === 'ready'
      ? formatConsolidationSummary(currentConsolidation)
      : currentConsolidation?.kind === 'error'
        ? currentConsolidation.reopen
          ? '数据已恢复，请重新打开首页'
          : currentConsolidation.message === '当前单词本已不存在，请刷新核对'
            ? '当前单词本已不存在'
            : '状态读取失败'
        : '正在读取巩固状态…';
  const showConsolidationRetry =
    currentConsolidation?.kind === 'error' && !currentConsolidation.reopen;
  const hasResumeCard = Boolean(
    currentSnapshot && (currentSnapshot.resumable.length > 0 || currentSnapshot.resumeError),
  );
  const handleSelectBook = trackAppWrite(async (bookId: WordbookId) => {
    switchingBookRef.current = true;
    setSwitchingBook(true);
    try {
      const selected = await selectActive(bookId);
      if (aliveRef.current) showToast(`已切换为「${selected.name}」`);
    } finally {
      switchingBookRef.current = false;
      if (aliveRef.current) setSwitchingBook(false);
    }
  });

  const handleCreateFirstBook = trackAppWrite(async (event: FormEvent) => {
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
      const created = await createWordbook(trimmed, generation);
      await refresh();
      if (!aliveRef.current) return;
      setNewName('');
      setCreateOpen(false);
      showToast(`已创建「${created.name}」`);
    } catch (err: unknown) {
      if (aliveRef.current) {
        setCreateError(describeError(err));
      }
    } finally {
      creatingRef.current = false;
      if (aliveRef.current) {
        setCreating(false);
      }
    }
  });

  const progress = homeData?.progress ?? null;
  const plan = homeData?.plan ?? null;
  const available = homeData?.available ?? null;
  // Reset words can retain today's credit. Only split the new queue when all
  // unlearned members must fit, or the queue cannot contain any repeats.
  const ambiguous = available && plan && progress && progress.unlearned > plan.remaining.new &&
    available.new > plan.remaining.new;
  const fresh = available && progress ? (ambiguous ? available.new : Math.min(available.new, progress.unlearned)) : null;
  const repeats = available && fresh !== null ? available.new - fresh : 0;
  const continuation = homeData?.continuation ?? null;
  const action = homeData?.action ?? 'none';

  const progressWidth =
    progress && progress.total > 0 ? Math.min(100, Math.max(0, progress.percent)) : 0;

  let statusBanner: string | null = null;
  if (continuation?.state === 'awaiting-continuation') {
    statusBanner = '上次会话还剩最后 1 词待继续巩固';
  } else if (continuation?.state === 'ready') {
    statusBanner = '上次会话未完成，可从断点继续';
  } else if (
    plan &&
    available &&
    ((plan.remaining.new === 0 && available.new > 0) ||
      (plan.remaining.review === 0 && available.review > 0))
  ) {
    statusBanner = ambiguous ? '今日目标已满，仍有可学习的任务' : '今日目标已满，仍有已学词到期可继续巩固';
  }

  let ctaLabel = !homeData && !homeError ? '正在读取任务…' : '暂无任务';
  if (action === 'continue') {
    ctaLabel = '继续背词';
  } else if (action === 'start') {
    ctaLabel = '开始背词';
  }

  const handleStudyAction = trackAppWrite(async () => {
    const bookId = homeData?.wordbook?.id;
    if (!bookId || !canUseHomeData() || startingStudyRef.current) return;
    startingStudyRef.current = true;
    setStartingStudy(true);
    const ownsAction = () =>
      aliveRef.current && queryRef.current === homeQuery && !switchingBookRef.current;
    try {
      const view = continuation
        ? await withSettingsRetry(() => getRecallSession(continuation.sessionId, generation))
        : await withSettingsRetry(() => startRecallSession(bookId, undefined, generation));
      if (view?.state === 'book-changed' || view?.state === 'book-deleted') {
        throw new RecallError('book-changed');
      }
      if (!ownsAction()) return;
      if (view) {
        void navigate(studyPath(view.session.id));
      } else {
        showToast('当前暂无可学任务');
        void fetchHomeData('invalidate');
      }
    } catch (err: unknown) {
      if (!aliveRef.current) return;
      if ((err instanceof RecallError && err.code === 'book-changed') ||
          (err instanceof WordbookError && err.code === 'wordbook-not-found')) {
        showToast(describeError(err));
        void fetchHomeData('invalidate');
      } else if (ownsAction()) {
        showToast(describeError(err));
      }
    } finally {
      startingStudyRef.current = false;
      if (aliveRef.current) setStartingStudy(false);
    }
  });

  return (
    <div className={[styles.page, hasResumeCard ? styles.pageWide : ''].filter(Boolean).join(' ')}>
      <header className={styles.row}>
        {active ? <button type="button" className={styles.bookSwitcher} disabled={switchingBook}
          aria-label={`切换当前单词本：${active.name}`} onClick={() => setPickerOpen(true)}>
          <span>{active.name}</span><Icon name="chevronDown" size={20} />
        </button> : <h1>WordFlow</h1>}
        <PageTools />
      </header>

      {Boolean(booksError) && (
        <InlineMessage tone="error">{describeError(booksError)}</InlineMessage>
      )}

      {!loading && active && (
        <div className={hasResumeCard ? styles.mainGrid : styles.mainSingle}>
        <section className={styles.today}>
          <div className={styles.row}>
            <h1>今天</h1>
            <Button variant="plain" compact disabled={!homeReady} onClick={() => setEditing('newWordTarget')}>调整计划</Button>
          </div>
          <button className={styles.number} disabled={!homeReady} aria-label="修改今日新词计划"
            onClick={() => setEditing('newWordTarget')}>
            <strong>{fresh !== null ? formatCount(fresh) : '…'}</strong>{ambiguous ? '个新词任务可学' : '个新词可学'}
            {repeats > 0 && <span>到期巩固 {repeats}</span>}
          </button>
          <button className={styles.review} disabled={!homeReady} aria-label="修改今日复习计划"
            onClick={() => setEditing('reviewTarget')}>
            当前可复习 {available ? formatCount(available.review) : '…'} 词
          </button>
          {plan && (
            <p className={styles.planSummary}>
              <span>
                今日新词 {formatCount(plan.completed.new)} / {formatCount(plan.targets.newWordTarget)}（剩余 {formatCount(plan.remaining.new)}）
              </span>
              <span aria-hidden="true">·</span>
              <span>
                复习上限 {formatCount(plan.completed.review)} / {formatCount(plan.targets.reviewTarget)}（剩余 {formatCount(plan.remaining.review)}）
              </span>
            </p>
          )}
          {homeData && <ReviewForecast home={homeData} />}
          {homeError && <InlineMessage tone="error">{homeError}
            <Button variant="plain" disabled={pendingQuery === homeQuery} onClick={() => void fetchHomeData()}>重新读取</Button>
          </InlineMessage>}
          {statusBanner && <p>{statusBanner}</p>}
          <Button fullWidth className={styles.start} disabled={!homeReady || startingStudy || action === 'none'}
            aria-busy={startingStudy || undefined} onClick={() => void handleStudyAction()}>{ctaLabel}</Button>
          <div className={styles.consolidateRow}>
            <button
              type="button"
              className={styles.consolidate}
              onClick={() => void navigate(consolidationPath, { state: consolidationFromHome })}
            >
              <span className={styles.consolidateMain}>
                <span className={styles.consolidateTitle}>今日巩固</span>
                <span
                  className={
                    currentConsolidation?.kind === 'error'
                      ? styles.consolidateSummaryError
                      : styles.consolidateSummary
                  }
                >
                  {consolidationSummaryText}
                </span>
              </span>
              <Icon name="chevronRight" size={18} />
            </button>
            {showConsolidationRetry && (
              <Button
                variant="plain"
                compact
                className={styles.consolidateRetry}
                aria-label="重试读取今日巩固状态"
                onClick={() => void fetchConsolidationStatus('invalidate')}
              >
                重试
              </Button>
            )}
          </div>
          <button className={styles.progress} aria-label="词表" disabled={!homeReady}
            onClick={() => { if (canUseHomeData()) void navigate(bookPath(active.id)); }}>
            <span className={styles.row}>
              <span>{progress && <>已学习 {formatCount(progress.learned)} / 总数 {formatCount(progress.total)}</>}</span>
              <span>{progress && formatPercent(progress.percent, progress.learned)}</span>
              <b>查看词表 ›</b>
            </span>
            <span className={styles.track} role="progressbar" aria-label="单词本学习进度" aria-valuemin={0}
              aria-valuemax={progress?.total ?? 0} aria-valuenow={progress?.learned ?? 0}>
              <span style={{ width: `${progressWidth}%` }} />
            </span>
          </button>
        </section>

        {hasResumeCard && currentSnapshot && (
          <Card className={styles.resumeCard}>
            <section aria-labelledby="custom-recall-resume">
              <h2 id="custom-recall-resume" className={styles.resumeTitle}>未完成的自选学习</h2>
              {currentSnapshot.resumeError && (
                <InlineMessage tone="error">
                  读取自选学习断点失败。{currentSnapshot.resumeError}
                </InlineMessage>
              )}
              <ul className={styles.resumeList}>
                {currentSnapshot.resumable.map((saved) => {
                  const label = saved.source === 'selected' ? '指定词学习' : '提前复习';
                  const pending = saved.pending.new + saved.pending.review + saved.pending.earlyReview;
                  return (
                    <li key={saved.sessionId} className={styles.resumeRow}>
                      <div className={styles.resumeCopy}>
                        <strong>{label} · {saved.wordbookName}</strong>
                        <span>
                          {formatCount(pending)} 词待继续 · {formatDateTime(saved.updatedAt)}
                          {saved.wordbookId !== active?.id ? ' · 需切回原单词本' : ''}
                        </span>
                      </div>
                      <Button
                        variant="secondary"
                        aria-label={`继续${label} · ${saved.wordbookName}`}
                        disabled={!homeReady}
                        onClick={() => {
                          if (canUseHomeData()) void navigate(studyPath(saved.sessionId));
                        }}
                      >
                        继续
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </section>
          </Card>
        )}
        </div>
      )}

      {!loading && active && progress && progress.total === 0 && (
        <Card className={styles.emptyBookGuide}>
          <div className={styles.emptyBookCopy}>
            <p className={styles.emptyBookTitle}>当前单词本还没有单词</p>
            <p className={styles.emptyBookDesc}>导入词表或查词添加后即可开始每日背诵。</p>
          </div>
          <Button
            variant="secondary"
            compact
            disabled={!homeReady}
            onClick={() => {
              if (canUseHomeData()) void navigate(bookImportPath(active.id));
            }}
          >
            导入单词
          </Button>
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

      {settings && isBackupReminderDue(settings) && (
        <InlineMessage tone="info">
          {settings.lastBackupAt === null ? '尚无已确认保存的备份。' : '已超过设定的备份提醒间隔。'}
          {' '}<Link to="/settings?panel=backup">前往设置备份</Link>
        </InlineMessage>
      )}
      <DictionaryStatusCard alertsOnly />

      <WordbookPicker
        open={pickerOpen}
        title="切换当前单词本"
        selectedId={active?.id}
        onSelect={(book) => handleSelectBook(book.id)}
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

      {editing && (
        <DailyPlanEditor
          initial={editing}
          recall={homeData?.plan}
          onClose={() => setEditing(null)}
          onPartialSaved={() => {
            void fetchHomeData('invalidate');
          }}
          onSaved={() => {
            setEditing(null);
            void fetchHomeData('invalidate');
          }}
        />
      )}
    </div>
  );
}

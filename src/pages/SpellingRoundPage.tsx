import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { AbandonSessionSheet } from '../components/AbandonSessionSheet';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { formatCount, formatDuration } from '../components/format';
import { InlineMessage } from '../components/InlineMessage';
import { ProgressBar } from '../components/ProgressBar';
import { ResponsivePanel } from '../components/ResponsivePanel';
import { Sheet } from '../components/Sheet';
import { Tag } from '../components/Tag';
import {
  describeSpellingError,
  formatSpellingAccuracy,
  hintLabels,
  promptLabels,
  reopenSpellingHome,
  spellingPath,
  spellingRatingLabels,
  spellingRoundPath,
  type SpellingSetupLocation,
} from '../components/spelling-ui';
import practice from '../components/StudyPractice.module.css';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { useStudyRefresh, type StudyRefreshState } from '../hooks/useStudyRefresh';
import { DataGenerationError, type DataGeneration } from '../services/data-generation';
import { getActiveDictionaryVersion } from '../services/dictionary-init';
import {
  createSpellingRequestId,
  getSpellingHint,
  getSpellingRoundReview,
  getSpellingRoundSnapshot,
  leaveSpellingSession,
  resumeSpellingSession,
  SpellingError,
  startSpellingSession,
  submitSpellingAnswer,
  type SpellingRoundReview,
  type SpellingRoundSnapshot,
  type SpellingSessionView,
} from '../services/spelling-sessions';
import type { StudyDate, WordbookId, WordId } from '../types';
import type { SpellingPrompt } from '../types/spelling';
import { SpellingAnswerFeedback, SpellingQuestionCard } from './SpellingPresentation';
import { WordDetail } from './WordDetailPage';
import styles from './SpellingPage.module.css';

type FeedbackReference = {
  sessionId: string;
  generation: DataGeneration;
  operationId: string;
};

type RoundLocation = Pick<SpellingSetupLocation, 'entry'> & { feedback?: FeedbackReference };

function feedbackStorageKey(id: string): string {
  return `wordflow:spelling-feedback:${id}`;
}

function restoreFeedbackReference(reference: FeedbackReference | undefined, id: string, generation: DataGeneration) {
  if (reference?.sessionId !== id || reference.generation !== generation || typeof reference.operationId !== 'string') return null;
  const locator = { sessionId: id, generation, operationId: reference.operationId };
  try {
    return window.sessionStorage.getItem(feedbackStorageKey(id)) === JSON.stringify(locator) ? locator : null;
  } catch {
    return null;
  }
}

function storeFeedbackReference(id: string, reference: FeedbackReference | null) {
  try {
    const key = feedbackStorageKey(id);
    if (reference) window.sessionStorage.setItem(key, JSON.stringify(reference));
    else window.sessionStorage.removeItem(key);
  } catch {
    // Keep in-page feedback usable even if the browser blocks tab storage.
  }
}

type Write = {
  key: string;
  exits?: boolean;
  submitsAnswer?: boolean;
  run: () => Promise<void>;
};
type Notice = { kind: 'retry'; message: string; write: Write }
  | { kind: 'conflict'; message: string; synced: boolean }
  | { kind: 'saved'; submitsAnswer: boolean }
  | { kind: 'expired'; message: string };

function checkpoint(view: SpellingSessionView | undefined): string {
  return view?.current?.operationId ?? `${view?.state}:${view?.session.position}`;
}

type MistakeRetryIntent = {
  requestId: string;
  sessionId: string;
  wordbookId: WordbookId;
  studyDate: StudyDate;
  generation: DataGeneration;
  prompt: SpellingPrompt;
  wordIds: WordId[];
};

function sameWordIds(left: readonly WordId[], right: readonly WordId[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function getPracticeableIds(review: SpellingRoundReview, prompt: SpellingPrompt): WordId[] {
  return review.mistakes
    .filter(item => (prompt === 'dictation' ? item.canPracticeWithDictation : item.canPracticeWithTranslation))
    .map(item => item.wordId);
}

function isMistakeIntentValidForReview(
  intent: MistakeRetryIntent,
  sessionId: string,
  review: SpellingRoundReview,
): boolean {
  if (
    intent.sessionId !== sessionId ||
    intent.wordbookId !== review.wordbookId ||
    intent.studyDate !== review.currentStudyDate ||
    intent.generation !== review.generation ||
    !review.wordbookExists ||
    !review.isActiveWordbook
  ) {
    return false;
  }
  const currentIds = getPracticeableIds(review, intent.prompt);
  return currentIds.length > 0 && sameWordIds(intent.wordIds, currentIds);
}

function sameMistakeIntent(
  intent: MistakeRetryIntent | null,
  sessionId: string,
  review: SpellingRoundReview,
  prompt: SpellingPrompt,
  wordIds: readonly WordId[],
): boolean {
  if (!intent) return false;
  return (
    intent.sessionId === sessionId &&
    intent.wordbookId === review.wordbookId &&
    intent.studyDate === review.currentStudyDate &&
    intent.generation === review.generation &&
    intent.prompt === prompt &&
    sameWordIds(intent.wordIds, wordIds)
  );
}

export function SpellingRoundPage() {
  const { sessionId = '' } = useParams();
  return <SpellingRound key={sessionId} id={sessionId} />;
}

function SpellingRound({ id }: { id: string }) {
  const generation = useDataGeneration();
  const { state, pathname } = useLocation();
  const location = state as RoundLocation | null;
  const navigate = useNavigate();
  const { view: dictionary } = useDictionaryStatus();
  const [snapshot, setSnapshot] = useState<SpellingRoundSnapshot | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [reading, setReading] = useState(true);
  const [writing, setWriting] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [abandonOpen, setAbandonOpen] = useState(false);
  const [answeredSheetOpen, setAnsweredSheetOpen] = useState(false);
  const [mistakesSheetOpen, setMistakesSheetOpen] = useState(false);
  const [detailWordId, setDetailWordId] = useState<WordId | null>(null);
  const [roundReview, setRoundReview] = useState<SpellingRoundReview | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [mistakeRetryBusy, setMistakeRetryBusy] = useState(false);
  const [mistakeRetryError, setMistakeRetryError] = useState<string | null>(null);
  const [mistakeRetryPending, setMistakeRetryPending] = useState<MistakeRetryIntent | null>(null);
  const listTrigger = useRef<HTMLButtonElement>(null);
  const active = useRef(true);
  const locked = useRef(false);
  const pendingRefresh = useRef(false);
  const readSequence = useRef(0);
  const reviewSequence = useRef(0);
  const readingRef = useRef(true);
  const readErrorRef = useRef<string | null>(null);
  const reviewLoadingRef = useRef(false);
  const reviewErrorRef = useRef<string | null>(null);
  const roundReviewRef = useRef<SpellingRoundReview | null>(null);
  roundReviewRef.current = roundReview;
  const listOpenRef = useRef(false);
  listOpenRef.current = listOpen;
  const inFlightMistakeRetryRef = useRef<{ intent: MistakeRetryIntent; epoch: number; runSeq: number } | null>(null);
  const mistakeRetryPendingRef = useRef<MistakeRetryIntent | null>(null);
  const mistakeRetryEpoch = useRef(0);
  const mistakeRetryRunSeq = useRef(0);
  const [loadedDictVersion, setLoadedDictVersion] = useState<string | null | undefined>(undefined);
  const handledDictVersionRef = useRef<string | null | undefined>(undefined);
  const feedbackReference = useRef<FeedbackReference | null | undefined>(undefined);
  if (feedbackReference.current === undefined) {
    feedbackReference.current = restoreFeedbackReference(location?.feedback, id, generation);
  }
  const view = snapshot?.view;
  const busy = reading || writing;
  const expired = notice?.kind === 'expired';
  const expiredRef = useRef(expired);
  expiredRef.current = expired;
  const blocked = busy || Boolean(readError) || expired;
  const shownFeedback = readError ? null : snapshot?.feedback;
  const savedAwaitingRead = notice?.kind === 'saved';

  const invalidateMistakeRetry = useCallback(() => {
    mistakeRetryEpoch.current++;
    inFlightMistakeRetryRef.current = null;
    mistakeRetryPendingRef.current = null;
    setMistakeRetryPending(null);
    setMistakeRetryError(null);
    setMistakeRetryBusy(false);
  }, []);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      readSequence.current++;
      reviewSequence.current++;
      mistakeRetryEpoch.current++;
      inFlightMistakeRetryRef.current = null;
      mistakeRetryPendingRef.current = null;
    };
  }, []);

  const loadRoundReview = useCallback(async (preAllocatedSeq?: number) => {
    if (expiredRef.current) return;
    const seq = preAllocatedSeq ?? ++reviewSequence.current;
    reviewLoadingRef.current = true;
    reviewErrorRef.current = null;
    setReviewLoading(true);
    setReviewError(null);
    try {
      const next = await getSpellingRoundReview(id, generation);
      if (!active.current || seq !== reviewSequence.current) return;
      roundReviewRef.current = next;
      setRoundReview(next);
      reviewErrorRef.current = null;
      setReviewError(null);

      // Validate both in-flight launch intent and retryable pending intent outside React state updaters.
      const inFlight = inFlightMistakeRetryRef.current;
      const pending = mistakeRetryPendingRef.current;
      const inFlightInvalid = inFlight !== null && !isMistakeIntentValidForReview(inFlight.intent, id, next);
      const pendingInvalid = pending !== null && !isMistakeIntentValidForReview(pending, id, next);
      if (inFlightInvalid || pendingInvalid) {
        invalidateMistakeRetry();
      }
    } catch (error) {
      if (!active.current || seq !== reviewSequence.current) return;
      if (error instanceof DataGenerationError && error.code === 'generation-changed') {
        expiredRef.current = true;
        pendingRefresh.current = false;
        invalidateMistakeRetry();
        setNotice({ kind: 'expired', message: error.message });
        setSnapshot(null);
        roundReviewRef.current = null;
        setRoundReview(null);
        feedbackReference.current = null;
        storeFeedbackReference(id, null);
        readErrorRef.current = null;
        setReadError(null);
      } else {
        const message = describeSpellingError(error);
        reviewErrorRef.current = message;
        setReviewError(message);
      }
    } finally {
      if (seq === reviewSequence.current) {
        reviewLoadingRef.current = false;
        if (active.current) {
          setReviewLoading(false);
        }
      }
    }
  }, [id, generation, invalidateMistakeRetry]);

  const read = useCallback(async () => {
    const request = ++readSequence.current;
    const reference = feedbackReference.current;
    pendingRefresh.current = false;
    readingRef.current = true;
    setReading(true);
    setNotice(current => current?.kind === 'conflict' && current.synced ? { ...current, synced: false } : current);
    let dictVersionAtStart: string | null = null;
    try {
      dictVersionAtStart = await getActiveDictionaryVersion().catch(() => null);
      const next = await getSpellingRoundSnapshot(id, generation, reference?.operationId);
      if (request !== readSequence.current) return;
      setLoadedDictVersion(dictVersionAtStart);
      const nextFeedback = reference === feedbackReference.current ? next.feedback : null;
      if (reference === feedbackReference.current) {
        setSnapshot(next);
        if (reference && !next.feedback) {
          feedbackReference.current = null;
          storeFeedbackReference(id, null);
        }
      } else {
        setSnapshot({ ...next, feedback: null });
      }
      readErrorRef.current = null;
      setReadError(null);
      setNotice(current => {
        if (current?.kind === 'saved') return null;
        if (current?.kind === 'conflict') return { ...current, synced: true };
        if (current?.kind === 'retry' && current.write.key !== checkpoint(next.view)) {
          return { kind: 'conflict', message: '本轮断点已变化，原操作无法重试。', synced: true };
        }
        return current;
      });

      // Seamlessly chain review refresh before releasing readingRef so there is zero gap
      // between snapshot completion and review eligibility verification (P1-2).
      const nextPendingReconciliation =
        next.view.state === 'completed' && next.summary?.session.status === 'active';
      const nextSummaryVisible = Boolean(!nextFeedback && next.summary && !nextPendingReconciliation);
      if (nextSummaryVisible || next.view.state === 'abandoned' || listOpenRef.current) {
        const reviewSeq = ++reviewSequence.current;
        reviewLoadingRef.current = true;
        reviewErrorRef.current = null;
        setReviewLoading(true);
        setReviewError(null);
        void loadRoundReview(reviewSeq);
      }
    } catch (error) {
      if (request !== readSequence.current) return;
      if (error instanceof DataGenerationError && error.code === 'generation-changed') {
        expiredRef.current = true;
        pendingRefresh.current = false;
        invalidateMistakeRetry();
        setNotice({ kind: 'expired', message: error.message });
        setSnapshot(null);
        roundReviewRef.current = null;
        setRoundReview(null);
        feedbackReference.current = null;
        storeFeedbackReference(id, null);
        readErrorRef.current = null;
        setReadError(null);
      } else {
        setLoadedDictVersion(prev => (prev === undefined ? dictVersionAtStart : prev));
        const message = describeSpellingError(error);
        readErrorRef.current = message;
        setReadError(message);
      }
    } finally {
      if (request === readSequence.current) {
        readingRef.current = false;
        if (active.current) setReading(false);
      }
    }
  }, [id, generation, invalidateMistakeRetry, loadRoundReview]);

  const refresh = useCallback(() => {
    if (expiredRef.current || expired) return;
    if (locked.current) {
      pendingRefresh.current = true;
      return;
    }
    void read();
  }, [read, expired]);

  const refreshState: StudyRefreshState = view
    ? view.state === 'ready' || view.state === 'quota-reached' || view.state === 'completed' || view.state === 'abandoned'
      ? { status: 'ready', wordbookId: view.session.wordbookId, studyDate: view.currentStudyDate }
      : view.state === 'book-deleted'
        ? { status: 'ready', studyDate: view.currentStudyDate }
        : { status: 'unmatched' }
    : readError
      ? { status: 'unmatched' }
      : { status: 'loading' };
  useStudyRefresh(refresh, refreshState);

  useEffect(() => {
    if (dictionary.checking || expired) return;
    if (loadedDictVersion === undefined) return;
    if (loadedDictVersion === dictionary.activeVersion) {
      handledDictVersionRef.current = dictionary.activeVersion;
      return;
    }
    if (handledDictVersionRef.current === dictionary.activeVersion) return;
    handledDictVersionRef.current = dictionary.activeVersion;
    refresh();
  }, [dictionary.checking, dictionary.activeVersion, loadedDictVersion, expired, refresh]);

  function saveFeedbackReference(reference: FeedbackReference | null) {
    feedbackReference.current = reference;
    storeFeedbackReference(id, reference);
    const state: RoundLocation = { entry: location?.entry, feedback: reference ?? undefined };
    void navigate(pathname, { replace: true, state });
  }

  function continueAfterFeedback() {
    saveFeedbackReference(null);
    const willShowSummary = Boolean(snapshot?.summary && !pendingReconciliation);
    if (willShowSummary) {
      const reviewSeq = ++reviewSequence.current;
      reviewLoadingRef.current = true;
      reviewErrorRef.current = null;
      setReviewLoading(true);
      setReviewError(null);
      void loadRoundReview(reviewSeq);
    }
    setSnapshot(current => current && { ...current, feedback: null });
  }

  async function write(action: Write) {
    if (locked.current || expiredRef.current || expired) return;
    locked.current = true;
    readSequence.current++;
    setReading(false);
    setWriting(true);
    setNotice(null);
    let exited = false;
    try {
      await action.run();
      if (!active.current) return;
      if (action.exits) {
        exited = true;
      } else {
        setNotice({ kind: 'saved', submitsAnswer: action.submitsAnswer === true });
        await read();
      }
    } catch (error) {
      if (!active.current) return;
      if (error instanceof DataGenerationError && error.code === 'generation-changed') {
        expiredRef.current = true;
        pendingRefresh.current = false;
        invalidateMistakeRetry();
        setNotice({ kind: 'expired', message: error.message });
        setSnapshot(null);
        roundReviewRef.current = null;
        setRoundReview(null);
        feedbackReference.current = null;
        storeFeedbackReference(id, null);
        readErrorRef.current = null;
        setReadError(null);
      } else if (error instanceof SpellingError &&
        (error.code === 'stale-operation' || error.code === 'quota-reached' || error.code === 'session-not-found')) {
        setNotice({ kind: 'conflict', message: error.code === 'session-not-found'
          ? '找不到该拼写轮次，本次操作未生效。' : describeSpellingError(error), synced: false });
        await read();
      } else {
        setNotice({ kind: 'retry', message: `保存失败，可重试。 ${describeSpellingError(error)}`, write: action });
      }
    } finally {
      locked.current = false;
      if (active.current) setWriting(false);
      if (pendingRefresh.current && active.current && !exited && !expiredRef.current) {
        pendingRefresh.current = false;
        void read();
      }
    }
  }

  function backToSetup(repeat = false) {
    feedbackReference.current = null;
    storeFeedbackReference(id, null);
    const request = repeat ? view?.session.spelling?.request : null;
    const state: SpellingSetupLocation = { entry: location?.entry, training: request && view ? {
      request, generation: view.generation, wordbookId: view.session.wordbookId,
    } : undefined };
    void navigate(spellingPath, { replace: true, state });
  }

  function exit() {
    if (!view || view.state === 'abandoned' || readError || expired) {
      backToSetup();
      return;
    }
    void write({ key: checkpoint(view), exits: true, run: async () => {
      await leaveSpellingSession(id, view.generation);
      if (active.current) backToSetup();
    } });
  }

  const summary = snapshot?.summary;
  const isAbandoned = view?.state === 'abandoned';
  const pendingReconciliation = view?.state === 'completed' && summary?.session.status === 'active';
  const isSummaryVisible = Boolean(!shownFeedback && summary && !pendingReconciliation && !isAbandoned);
  const canAbandonActiveRound = Boolean(
    view && view.session.status === 'active' && !isAbandoned && !expired && !readError,
  );
  const completionLabel = view?.state === 'completed' ? '查看总结' : '继续下一题';
  const staleNotice = notice?.kind === 'conflict';

  const stopActiveSpeech = () => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore speech synthesis cancellation errors on unsupported environments.
      }
    }
  };

  const openAbandonSheet = (event?: React.MouseEvent<HTMLButtonElement>) => {
    event?.currentTarget.focus({ preventScroll: true });
    if (!canAbandonActiveRound || writing || locked.current) return;
    setAbandonOpen(true);
  };

  const closeList = () => setListOpen(false);
  const openList = () => {
    setListOpen(true);
    if (!expiredRef.current && view) {
      const reviewSeq = ++reviewSequence.current;
      reviewLoadingRef.current = true;
      reviewErrorRef.current = null;
      setReviewLoading(true);
      setReviewError(null);
      void loadRoundReview(reviewSeq);
    }
  };

  async function startMistakeRetry(targetPrompt: SpellingPrompt, targetWordIds: WordId[]) {
    const currentReview = roundReviewRef.current;
    if (
      !currentReview ||
      inFlightMistakeRetryRef.current !== null ||
      locked.current ||
      expiredRef.current ||
      expired ||
      readingRef.current ||
      readErrorRef.current !== null ||
      reviewLoadingRef.current ||
      reviewErrorRef.current !== null ||
      !currentReview.wordbookExists ||
      !currentReview.isActiveWordbook ||
      targetWordIds.length === 0
    ) {
      return;
    }

    const latestPracticeableIds = getPracticeableIds(currentReview, targetPrompt);
    if (!sameWordIds(latestPracticeableIds, targetWordIds)) {
      return;
    }

    const existingPending = mistakeRetryPendingRef.current;
    const intent: MistakeRetryIntent = sameMistakeIntent(
      existingPending,
      id,
      currentReview,
      targetPrompt,
      targetWordIds,
    )
      ? existingPending!
      : {
          requestId: createSpellingRequestId(),
          sessionId: id,
          wordbookId: currentReview.wordbookId,
          studyDate: currentReview.currentStudyDate,
          generation: currentReview.generation,
          prompt: targetPrompt,
          wordIds: [...targetWordIds],
        };

    const myEpoch = mistakeRetryEpoch.current;
    const myRunSeq = ++mistakeRetryRunSeq.current;
    inFlightMistakeRetryRef.current = { intent, epoch: myEpoch, runSeq: myRunSeq };
    setMistakeRetryBusy(true);
    setMistakeRetryError(null);
    try {
      const nextView = await startSpellingSession(
        {
          prompt: intent.prompt,
          selection: 'manual',
          wordIds: intent.wordIds,
          requestId: intent.requestId,
          wordbookId: intent.wordbookId,
          studyDate: intent.studyDate,
        },
        intent.generation,
      );
      if (!active.current || myEpoch !== mistakeRetryEpoch.current) return;
      if (nextView) {
        mistakeRetryPendingRef.current = null;
        setMistakeRetryPending(null);
        setMistakesSheetOpen(false);
        feedbackReference.current = null;
        storeFeedbackReference(id, null);
        void navigate(spellingRoundPath(nextView.session.id), { replace: true, state: { entry: location?.entry } });
      } else {
        mistakeRetryPendingRef.current = null;
        setMistakeRetryPending(null);
        setMistakeRetryError('当前没有可重练的错词，请重新核对本轮错词状态。');
        void loadRoundReview();
      }
    } catch (error) {
      if (!active.current || myEpoch !== mistakeRetryEpoch.current) return;
      if (error instanceof DataGenerationError && error.code === 'generation-changed') {
        expiredRef.current = true;
        pendingRefresh.current = false;
        invalidateMistakeRetry();
        setNotice({ kind: 'expired', message: error.message });
        setSnapshot(null);
        roundReviewRef.current = null;
        setRoundReview(null);
        feedbackReference.current = null;
        storeFeedbackReference(id, null);
        readErrorRef.current = null;
        setReadError(null);
      } else if (error instanceof SpellingError && error.code !== 'settings-changed') {
        mistakeRetryPendingRef.current = null;
        setMistakeRetryPending(null);
        setMistakeRetryError(describeSpellingError(error));
        void read();
      } else {
        mistakeRetryPendingRef.current = intent;
        setMistakeRetryPending(intent);
        setMistakeRetryError(`启动错词重练失败，可重试。 ${describeSpellingError(error)}`);
      }
    } finally {
      if (inFlightMistakeRetryRef.current?.runSeq === myRunSeq) {
        inFlightMistakeRetryRef.current = null;
        if (active.current) setMistakeRetryBusy(false);
      }
    }
  }

  const progressText = view
    ? isAbandoned
      ? '已放弃的拼写轮次'
      : isSummaryVisible
        ? '拼写总结'
        : `${Math.min(view.session.position + Number(view.state === 'ready' && !shownFeedback), view.session.queue.length)} / ${view.session.queue.length} 题`
    : '拼写练习';

  const mistakes = roundReview?.mistakes ?? [];
  const defaultRetryPrompt: SpellingPrompt = roundReview?.prompt ?? 'translation';
  const defaultPracticeableIds = mistakes
    .filter(item => defaultRetryPrompt === 'dictation' ? item.canPracticeWithDictation : item.canPracticeWithTranslation)
    .map(item => item.wordId);
  const dictationPracticeableIds = mistakes
    .filter(item => item.canPracticeWithDictation)
    .map(item => item.wordId);
  const removedMistakeCount = mistakes.filter(item => roundReview?.wordbookExists && !item.inWordbook).length;
  const unresolvedMistakeCount = mistakes.filter(item => item.inWordbook && !item.resolved).length;
  const missingTranslationMistakeCount =
    defaultRetryPrompt === 'translation'
      ? mistakes.filter(item => item.inWordbook && item.resolved && !item.canPracticeWithTranslation).length
      : 0;
  const currentUnansweredWordId = view?.state === 'ready' && !shownFeedback ? view.current.wordId : null;

  return <div className={practice.workspace}>
    <div className={practice.lesson}>
      <header className={practice.lessonHeader}>
        <Button compact variant="plain" aria-label="退出练习" disabled={busy || savedAwaitingRead || notice?.kind === 'retry'} onClick={exit}>‹ 退出</Button>
        <span className={practice.lessonHeaderProgress}>{progressText}</span>
        {view && !isSummaryVisible && !isAbandoned ? (
          <button
            ref={listTrigger}
            type="button"
            className={practice.toggle}
            onClick={() => (listOpen ? closeList() : openList())}
            aria-expanded={listOpen}
          >
            {listOpen ? '收起词表' : '已答'}
          </button>
        ) : (
          <span className={practice.lessonHeaderSpacer} aria-hidden="true" />
        )}
      </header>
      <div className={`${practice.page} ${styles.round}`}>
      {notice && notice.kind !== 'saved' && <InlineMessage tone="error">
        {notice.message}{staleNotice && notice.synced && !reading && !readError && ' 已同步最新进度。'}
      </InlineMessage>}
      {notice?.kind === 'retry' && <div className={styles.actions}>
        <Button variant="secondary" disabled={blocked} onClick={() => void write(notice.write)}>重试保存</Button>
        <Button variant="plain" disabled={busy} onClick={() => { setNotice(null); refresh(); }}>取消重试</Button>
      </div>}
      {readError && <>
        <InlineMessage tone="error">{notice?.kind === 'saved' ? `操作已保存，断点读取失败。 ${readError}` : readError}</InlineMessage>
        <Button variant="secondary" busy={busy} onClick={refresh}>重新读取断点</Button>
      </>}
      {expired && <Button onClick={reopenSpellingHome}>重新打开首页</Button>}
      {!view && reading && !readError && <p className={practice.loadingWrap} role="status">正在读取拼写断点…</p>}
      {view && !isAbandoned && <section className={practice.progressSection} aria-label="本轮拼写进度">
        <ProgressBar value={view.session.position} max={view.session.queue.length} label="本轮拼写进度" />
        {view.state !== 'completed' && view.session.studyDate !== view.currentStudyDate &&
          <InlineMessage tone="info">正在续练 {view.session.studyDate} 的轮次。新评分计入 {view.currentStudyDate}。</InlineMessage>}
      </section>}
      {!shownFeedback && isAbandoned && summary && <Card className={styles.stack}>
        <h2 className={styles.heading}>本轮拼写已放弃</h2>
        <InlineMessage tone="info">
          该拼写轮次已结束，无法继续原轮次作答。放弃前已提交的评分与历史记录均已完整保留。
        </InlineMessage>
        {summary.scoredCount > 0 ? (
          <>
            <p>已真实评分 {summary.scoredCount} 题 · {summary.uniqueWordCount} 个不同单词</p>
            <p>正确率 {formatSpellingAccuracy(summary.accuracy, summary.correctCount, summary.scoredCount)}
              {' · '}有效用时 {formatDuration(summary.activeDurationMs)}</p>
            <ul className={styles.ratings}>
              {Object.entries(summary.ratings).map(([rating, count]) => <li key={rating}>
                {spellingRatingLabels[rating as keyof typeof spellingRatingLabels]}：{count}
              </li>)}
            </ul>

            <section className={styles.reviewSection} aria-label="本轮已答与错词记录">
              <h3 className={styles.subHeading}>本轮已答与错词</h3>
              {reviewError ? (
                <div className={styles.stack}>
                  <InlineMessage tone="error">本轮记录读取失败：{reviewError}</InlineMessage>
                  <Button variant="secondary" compact disabled={reviewLoading} onClick={() => void loadRoundReview()}>
                    重新读取本轮记录
                  </Button>
                </div>
              ) : reviewLoading && !roundReview ? (
                <p role="status" className={styles.reviewHint}>正在读取本轮已答与错词记录…</p>
              ) : roundReview ? (
                <div className={styles.stack}>
                  {roundReview.uniqueMistakeWordCount === 0 ? (
                    <p className={styles.reviewHint}>本轮已答题目均未拼错。</p>
                  ) : (
                    <>
                      <p className={styles.reviewSummaryText}>
                        本轮拼错 {formatCount(roundReview.uniqueMistakeWordCount)} 个单词
                        {roundReview.totalMistakeReviewCount > roundReview.uniqueMistakeWordCount
                          ? `（共 ${formatCount(roundReview.totalMistakeReviewCount)} 次拼错）`
                          : ''}
                      </p>

                      {!roundReview.wordbookExists ? (
                        <InlineMessage tone="warning">
                          原单词本已删除，可继续查看本轮历史记录，无法直接重练错词。
                        </InlineMessage>
                      ) : !roundReview.isActiveWordbook ? (
                        <InlineMessage tone="warning">
                          当前学习词本已切换（原词本：{roundReview.wordbookName ?? '原词本'}）。可继续查看本轮历史，如需重练错词请先切回原词本。
                        </InlineMessage>
                      ) : defaultPracticeableIds.length < roundReview.uniqueMistakeWordCount ? (
                        <InlineMessage tone="info">
                          本轮错词共 {formatCount(roundReview.uniqueMistakeWordCount)} 个，当前可按
                          {promptLabels[defaultRetryPrompt]}重练 {formatCount(defaultPracticeableIds.length)} 个
                          （{[
                            removedMistakeCount > 0 ? `${formatCount(removedMistakeCount)} 个已移出原词本` : '',
                            unresolvedMistakeCount > 0 ? `${formatCount(unresolvedMistakeCount)} 个词条无法解析` : '',
                            missingTranslationMistakeCount > 0 ? `${formatCount(missingTranslationMistakeCount)} 个缺少中文释义` : '',
                          ].filter(Boolean).join('、')}，已排除）。
                        </InlineMessage>
                      ) : null}

                      {mistakeRetryError && (
                        <InlineMessage tone="error">{mistakeRetryError}</InlineMessage>
                      )}
                    </>
                  )}

                  <div className={styles.actions}>
                    {roundReview.answered.length > 0 && (
                      <Button
                        variant="secondary"
                        disabled={blocked || mistakeRetryBusy}
                        onClick={() => setAnsweredSheetOpen(true)}
                      >
                        查看已答单词（{formatCount(roundReview.totalReviewCount)}）
                      </Button>
                    )}

                    {roundReview.uniqueMistakeWordCount > 0 && (
                      <Button
                        variant="secondary"
                        disabled={blocked || mistakeRetryBusy}
                        onClick={() => setMistakesSheetOpen(true)}
                      >
                        查看本轮错词（{formatCount(roundReview.uniqueMistakeWordCount)}）
                      </Button>
                    )}

                    {roundReview.uniqueMistakeWordCount > 0 &&
                      roundReview.wordbookExists &&
                      roundReview.isActiveWordbook &&
                      defaultPracticeableIds.length > 0 && (
                        <Button
                          busy={mistakeRetryBusy}
                          disabled={blocked || reading || reviewLoading || Boolean(reviewError) || mistakeRetryBusy}
                          onClick={() => void startMistakeRetry(defaultRetryPrompt, defaultPracticeableIds)}
                        >
                          {sameMistakeIntent(mistakeRetryPending, id, roundReview, defaultRetryPrompt, defaultPracticeableIds)
                            ? `重试重练本轮错词（${formatCount(defaultPracticeableIds.length)} 词）`
                            : `重练本轮错词（${formatCount(defaultPracticeableIds.length)} 词）`}
                        </Button>
                      )}

                    {roundReview.uniqueMistakeWordCount > 0 &&
                      roundReview.wordbookExists &&
                      roundReview.isActiveWordbook &&
                      defaultRetryPrompt === 'translation' &&
                      dictationPracticeableIds.length > defaultPracticeableIds.length && (
                        <Button
                          variant="secondary"
                          busy={mistakeRetryBusy}
                          disabled={blocked || reading || reviewLoading || Boolean(reviewError) || mistakeRetryBusy}
                          onClick={() => void startMistakeRetry('dictation', dictationPracticeableIds)}
                        >
                          改用英文听写重练（{formatCount(dictationPracticeableIds.length)} 词）
                        </Button>
                      )}

                    {mistakeRetryPending && (
                      <Button
                        variant="plain"
                        disabled={mistakeRetryBusy}
                        onClick={() => {
                          invalidateMistakeRetry();
                          void loadRoundReview();
                        }}
                      >
                        取消重试
                      </Button>
                    )}
                  </div>
                </div>
              ) : null}
            </section>
          </>
        ) : (
          <p>本轮在放弃前尚未提交任何评分记录。</p>
        )}
        <div className={styles.actions}>
          <Button variant="secondary" disabled={blocked || mistakeRetryBusy} onClick={() => backToSetup()}>返回拼写</Button>
          <Button variant="plain" disabled={blocked || mistakeRetryBusy} onClick={() => void navigate('/')}>返回首页</Button>
        </div>
      </Card>}
      {shownFeedback ? <SpellingAnswerFeedback key={shownFeedback.review.id}
        result={shownFeedback} disabled={blocked} nextLabel={completionLabel} onNext={continueAfterFeedback} />
        : !(notice?.kind === 'saved' && notice.submitsAnswer) && view?.state === 'ready' && <SpellingQuestionCard key={view.current.operationId}
          question={view.current} disabled={blocked || notice?.kind === 'retry'} timerPaused={abandonOpen}
          onHint={kind => {
            const operation = { sessionId: id, operationId: view.current.operationId };
            void write({ key: checkpoint(view), run: async () => {
              const hint = await getSpellingHint(operation, kind, view.generation);
              if (active.current) setSnapshot({
                view: { ...view, current: { ...view.current, hintsUsed: hint.hintsUsed } }, summary: null, feedback: null,
              });
            } });
          }}
          onSubmit={(answer, activeDurationMs) => {
            const input = { sessionId: id, operationId: view.current.operationId, answer, activeDurationMs };
            void write({ key: checkpoint(view), submitsAnswer: true, run: async () => {
              await submitSpellingAnswer(input, view.generation);
              if (active.current) saveFeedbackReference({
                sessionId: input.sessionId, generation: view.generation, operationId: input.operationId,
              });
            } });
          }} />}
      {!shownFeedback && view?.state === 'book-changed' && <Card className={styles.stack}>
        <InlineMessage tone="warning">
          当前单词本已切换。原断点已保留，请到<Link to="/">首页</Link>切回原词本后继续。
        </InlineMessage>
        {canAbandonActiveRound && (
          <div className={styles.actions}>
            <Button variant="dangerTint" disabled={blocked} onClick={openAbandonSheet}>
              放弃此轮练习
            </Button>
          </div>
        )}
      </Card>}
      {!shownFeedback && view?.state === 'quota-reached' && <Card className={styles.stack}>
        <InlineMessage tone="warning">
          今日拼写额度已用完。可调整目标，或在新的学习日继续此轮。
        </InlineMessage>
        {canAbandonActiveRound && (
          <div className={styles.actions}>
            <Button variant="dangerTint" disabled={blocked} onClick={openAbandonSheet}>
              放弃此轮练习
            </Button>
          </div>
        )}
      </Card>}
      {!shownFeedback && pendingReconciliation && <Card className={styles.stack}>
        <h2 className={styles.heading}>本轮已无可练习的单词</h2>
        <p>剩余词已移出词本，或已超出当前轮次可用范围。已保存的评分会计入总结。</p>
        <div className={styles.actions}>
          <Button disabled={blocked || notice?.kind === 'retry'} onClick={() => void write({
            key: checkpoint(view), run: async () => { await resumeSpellingSession(id, view.generation); },
          })}>结束本轮并查看总结</Button>
          {canAbandonActiveRound && (
            <Button variant="dangerTint" disabled={blocked || notice?.kind === 'retry'} onClick={openAbandonSheet}>
              放弃此轮练习
            </Button>
          )}
        </div>
      </Card>}
      {isSummaryVisible && summary && <Card className={styles.stack}>
        <h2 className={styles.heading}>拼写总结</h2>
        {view?.state === 'book-deleted' && <InlineMessage tone="warning">原单词本已删除，已提交的评分仍保留。</InlineMessage>}
        <p>已评分 {summary.scoredCount} 题 · {summary.uniqueWordCount} 个不同单词</p>
        <p>正确率 {formatSpellingAccuracy(summary.accuracy, summary.correctCount, summary.scoredCount)}
          {' · '}有效用时 {formatDuration(summary.activeDurationMs)}</p>
        <ul className={styles.ratings}>
          {Object.entries(summary.ratings).map(([rating, count]) => <li key={rating}>
            {spellingRatingLabels[rating as keyof typeof spellingRatingLabels]}：{count}
          </li>)}
        </ul>

        <section className={styles.reviewSection} aria-label="本轮错词">
          <h3 className={styles.subHeading}>本轮错词</h3>
          {reviewError ? (
            <div className={styles.stack}>
              <InlineMessage tone="error">本轮错词读取失败：{reviewError}</InlineMessage>
              <Button variant="secondary" compact disabled={reviewLoading} onClick={() => void loadRoundReview()}>
                重新读取本轮错词
              </Button>
            </div>
          ) : reviewLoading && !roundReview ? (
            <p role="status" className={styles.reviewHint}>正在读取本轮错词记录…</p>
          ) : roundReview && roundReview.uniqueMistakeWordCount === 0 ? (
            <p className={styles.reviewHint}>本轮零拼错，全部答对！</p>
          ) : roundReview ? (
            <div className={styles.stack}>
              <p className={styles.reviewSummaryText}>
                本轮拼错 {formatCount(roundReview.uniqueMistakeWordCount)} 个单词
                {roundReview.totalMistakeReviewCount > roundReview.uniqueMistakeWordCount
                  ? `（共 ${formatCount(roundReview.totalMistakeReviewCount)} 次拼错）`
                  : ''}
              </p>

              {!roundReview.wordbookExists ? (
                <InlineMessage tone="warning">
                  原单词本已删除，可继续查看本轮错词历史，无法直接重练。
                </InlineMessage>
              ) : !roundReview.isActiveWordbook ? (
                <InlineMessage tone="warning">
                  当前学习词本已切换（原词本：{roundReview.wordbookName ?? '原词本'}）。如需重练本轮错词，请先切回原词本。
                </InlineMessage>
              ) : defaultPracticeableIds.length < roundReview.uniqueMistakeWordCount ? (
                <InlineMessage tone="info">
                  本轮错词共 {formatCount(roundReview.uniqueMistakeWordCount)} 个，当前可按
                  {promptLabels[defaultRetryPrompt]}重练 {formatCount(defaultPracticeableIds.length)} 个
                  （{[
                    removedMistakeCount > 0 ? `${formatCount(removedMistakeCount)} 个已移出原词本` : '',
                    unresolvedMistakeCount > 0 ? `${formatCount(unresolvedMistakeCount)} 个词条无法解析` : '',
                    missingTranslationMistakeCount > 0 ? `${formatCount(missingTranslationMistakeCount)} 个缺少中文释义` : '',
                  ].filter(Boolean).join('、')}，已排除）。
                </InlineMessage>
              ) : null}

              {mistakeRetryError && (
                <InlineMessage tone="error">{mistakeRetryError}</InlineMessage>
              )}

              <div className={styles.actions}>
                <Button
                  variant="secondary"
                  disabled={blocked || mistakeRetryBusy}
                  onClick={() => setMistakesSheetOpen(true)}
                >
                  查看本轮错词（{formatCount(roundReview.uniqueMistakeWordCount)}）
                </Button>

                {roundReview.wordbookExists && roundReview.isActiveWordbook && defaultPracticeableIds.length > 0 && (
                  <Button
                    busy={mistakeRetryBusy}
                    disabled={blocked || reading || reviewLoading || Boolean(reviewError) || mistakeRetryBusy}
                    onClick={() => void startMistakeRetry(defaultRetryPrompt, defaultPracticeableIds)}
                  >
                    {sameMistakeIntent(mistakeRetryPending, id, roundReview, defaultRetryPrompt, defaultPracticeableIds)
                      ? `重试重练本轮错词（${formatCount(defaultPracticeableIds.length)} 词）`
                      : `重练本轮错词（${formatCount(defaultPracticeableIds.length)} 词）`}
                  </Button>
                )}

                {roundReview.wordbookExists &&
                  roundReview.isActiveWordbook &&
                  defaultRetryPrompt === 'translation' &&
                  dictationPracticeableIds.length > defaultPracticeableIds.length && (
                    <Button
                      variant="secondary"
                      busy={mistakeRetryBusy}
                      disabled={blocked || reading || reviewLoading || Boolean(reviewError) || mistakeRetryBusy}
                      onClick={() => void startMistakeRetry('dictation', dictationPracticeableIds)}
                    >
                      改用英文听写重练（{formatCount(dictationPracticeableIds.length)} 词）
                    </Button>
                  )}

                {mistakeRetryPending && (
                  <Button
                    variant="plain"
                    disabled={mistakeRetryBusy}
                    onClick={() => {
                      invalidateMistakeRetry();
                      void loadRoundReview();
                    }}
                  >
                    取消重试
                  </Button>
                )}
              </div>
            </div>
          ) : null}
        </section>

        <div className={styles.actions}>
          <Button disabled={blocked || mistakeRetryBusy} onClick={() => backToSetup(true)}>开始新一轮</Button>
          <Button variant="secondary" disabled={blocked || mistakeRetryBusy} onClick={() => backToSetup()}>返回拼写</Button>
          {view?.state === 'book-deleted' && canAbandonActiveRound && (
            <Button variant="dangerTint" disabled={blocked || mistakeRetryBusy} onClick={openAbandonSheet}>
              放弃此轮练习
            </Button>
          )}
        </div>
      </Card>}
      </div>
    </div>

    {view && !isSummaryVisible && !isAbandoned && listOpen && (
      <>
        <div data-panel-scrim="" className={practice.scrim} onClick={closeList} />
        <ResponsivePanel
          className={practice.roundList}
          label="本轮已答词表"
          trigger={listTrigger}
          onClose={closeList}
        >
          <div className={practice.progressTop}>
            <h2>本轮已答词表</h2>
            <Button variant="plain" compact onClick={closeList}>
              关闭
            </Button>
          </div>

          {reviewError ? (
            <div className={styles.stack}>
              <InlineMessage tone="error">已答词表读取失败：{reviewError}</InlineMessage>
              <Button variant="secondary" compact disabled={reviewLoading} onClick={() => void loadRoundReview()}>
                重新读取
              </Button>
            </div>
          ) : reviewLoading && !roundReview ? (
            <p role="status" className={practice.roundListHint}>正在读取本轮已答词表…</p>
          ) : !roundReview || roundReview.answered.length === 0 ? (
            <p className={practice.roundListHint}>
              本轮还没有已提交的答题记录。提交答案后会显示在这里。
            </p>
          ) : (
            <>
              <p className={practice.roundListHint}>
                已真实提交 {formatCount(roundReview.totalReviewCount)} 次 ·{' '}
                {formatCount(roundReview.uniqueAnsweredCount)} 个不同单词
              </p>
              <ul className={practice.answeredList} aria-label="本轮已答记录">
                {[...roundReview.answered].reverse().map(item => {
                  const maskedAsCurrent = currentUnansweredWordId === item.wordId;
                  return (
                    <li key={item.reviewId} className={practice.answeredItem}>
                      <div className={practice.answeredItemHead}>
                        <span className={practice.answeredWord}>
                          {maskedAsCurrent
                            ? '当前待答词（提交后可查看）'
                            : item.word ?? '词条内容暂不可用'}
                        </span>
                        <div className={practice.badges}>
                          <Tag tone={item.rating === 'Again' ? 'warning' : 'primary'}>
                            {item.rating === 'Again' ? '拼错' : item.rating === 'Hard' ? '提示后对' : '无提示对'}
                          </Tag>
                          {!maskedAsCurrent && (
                            <Button
                              variant="plain"
                              compact
                              onClick={() => setDetailWordId(item.wordId)}
                            >
                              查看词条
                            </Button>
                          )}
                        </div>
                      </div>
                      {!maskedAsCurrent && (
                        <>
                          <p className={practice.roundListHint}>
                            {[
                              item.prompt ? promptLabels[item.prompt] : '',
                              item.hintsUsed.length > 0
                                ? `使用提示：${item.hintsUsed.map(h => hintLabels[h]).join('、')}`
                                : '未使用提示',
                              !item.inWordbook ? '已移出原词本（保留历史）' : '',
                              !item.resolved ? '词条缺失（保留评分历史）' : '',
                            ].filter(Boolean).join(' · ')}
                          </p>
                          {item.translation && (
                            <p className={practice.briefMeaning}>{item.translation}</p>
                          )}
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          <p className={practice.roundListHint}>未作答题目不会在此提前展示。</p>
          {canAbandonActiveRound && (
            <div className={practice.roundListDangerZone}>
              <Button
                variant="dangerTint"
                fullWidth
                disabled={writing || expired}
                onClick={openAbandonSheet}
              >
                放弃此轮练习
              </Button>
              <p className={practice.roundListHint}>
                普通退出会保留断点；仅在不再继续此轮时选择放弃，已提交评分会保留。
              </p>
            </div>
          )}
        </ResponsivePanel>
      </>
    )}

    <Sheet
      open={answeredSheetOpen}
      title="本轮已答单词"
      onClose={() => setAnsweredSheetOpen(false)}
    >
      {roundReview && roundReview.answered.length > 0 ? (
        <div className={styles.stack}>
          <p className={styles.reviewHint}>
            共真实提交 {formatCount(roundReview.totalReviewCount)} 次 ·{' '}
            {formatCount(roundReview.uniqueAnsweredCount)} 个不同单词。不展示错误拼写输入原文。
          </p>
          <ul className={practice.answeredList} aria-label="已放弃轮次已答单词列表">
            {roundReview.answered.map(item => (
              <li key={item.reviewId} className={practice.answeredItem}>
                <div className={practice.answeredItemHead}>
                  <span className={practice.answeredWord}>
                    {item.word ?? '词条内容暂不可用'}
                  </span>
                  <div className={practice.badges}>
                    <Tag tone={item.rating === 'Again' ? 'warning' : 'primary'}>
                      {item.rating === 'Again' ? '拼错' : item.rating === 'Hard' ? '提示后对' : '无提示对'}
                    </Tag>
                    <Button
                      variant="plain"
                      compact
                      onClick={() => setDetailWordId(item.wordId)}
                    >
                      查看词条
                    </Button>
                  </div>
                </div>
                <p className={practice.roundListHint}>
                  {[
                    item.prompt ? promptLabels[item.prompt] : '',
                    item.hintsUsed.length > 0
                      ? `使用提示：${item.hintsUsed.map(h => hintLabels[h]).join('、')}`
                      : '未使用提示',
                    !item.inWordbook ? '已移出原词本（保留历史）' : '',
                    !item.resolved ? '词条缺失（保留评分历史）' : '',
                  ].filter(Boolean).join(' · ')}
                </p>
                {item.translation && (
                  <p className={practice.briefMeaning}>{item.translation}</p>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className={styles.reviewHint}>本轮没有已提交的答题记录。</p>
      )}
    </Sheet>

    <Sheet
      open={mistakesSheetOpen}
      title="本轮错词"
      onClose={() => setMistakesSheetOpen(false)}
    >
      {roundReview && roundReview.mistakes.length > 0 ? (
        <div className={styles.stack}>
          <p className={styles.reviewHint}>
            共 {formatCount(roundReview.uniqueMistakeWordCount)} 个错词（共{' '}
            {formatCount(roundReview.totalMistakeReviewCount)} 次拼错）。不默认展示错误拼写输入。
          </p>
          <ul className={practice.answeredList} aria-label="本轮错词列表">
            {roundReview.mistakes.map(item => (
              <li key={item.wordId} className={practice.answeredItem}>
                <div className={practice.answeredItemHead}>
                  <span className={practice.answeredWord}>
                    {item.word ?? '词条内容暂不可用'}
                  </span>
                  <div className={practice.badges}>
                    <Tag tone="warning">拼错 {formatCount(item.againCount)} 次</Tag>
                    {item.latestRating !== 'Again' && (
                      <Tag tone="primary">后续答对</Tag>
                    )}
                    {!item.inWordbook && (
                      <Tag>已移出原词本</Tag>
                    )}
                    <Button
                      variant="plain"
                      compact
                      onClick={() => setDetailWordId(item.wordId)}
                    >
                      查看词条
                    </Button>
                  </div>
                </div>
                {item.phonetic && (
                  <p className={practice.roundListHint}>/{item.phonetic}/</p>
                )}
                {item.translation ? (
                  <p className={practice.briefMeaning}>{item.translation}</p>
                ) : !item.resolved ? (
                  <p className={practice.roundListHint}>词条内容暂不可用（保留评分历史）。</p>
                ) : (
                  <p className={practice.roundListHint}>暂无中文释义。</p>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className={styles.reviewHint}>本轮没有拼错单词。</p>
      )}
    </Sheet>

    <Sheet
      open={detailWordId !== null}
      title="词条详情"
      onClose={() => setDetailWordId(null)}
    >
      {detailWordId && (
        <WordDetail
          validWordId={detailWordId}
          hideNavBar
          onSessionAbandoned={(result) => {
            if (result.kind === 'spelling' && result.sessionId === id) {
              stopActiveSpeech();
              feedbackReference.current = null;
              storeFeedbackReference(id, null);
              setListOpen(false);
              void read();
            }
          }}
          onClose={() => setDetailWordId(null)}
        />
      )}
    </Sheet>

    <AbandonSessionSheet
      target={abandonOpen ? { kind: 'spelling', sessionId: id } : null}
      expectedGeneration={view?.generation ?? generation}
      canSubmitNow={() => !locked.current}
      inFlightWriteMessage="当前有评分或提示操作正在保存，请稍候完成后再放弃。"
      onAbandoned={async () => {
        stopActiveSpeech();
        feedbackReference.current = null;
        storeFeedbackReference(id, null);
        setListOpen(false);
        const next = await getSpellingRoundSnapshot(id, generation);
        if (!active.current) return;
        setSnapshot(next);
        readErrorRef.current = null;
        setReadError(null);
        setNotice(null);
        const reviewSeq = ++reviewSequence.current;
        reviewLoadingRef.current = true;
        reviewErrorRef.current = null;
        setReviewLoading(true);
        setReviewError(null);
        void loadRoundReview(reviewSeq);
      }}
      onSessionResolvedExternally={() => {
        void read();
      }}
      onGenerationChanged={() => {
        expiredRef.current = true;
        pendingRefresh.current = false;
        invalidateMistakeRetry();
        setNotice({ kind: 'expired', message: new DataGenerationError('generation-changed').message });
        setSnapshot(null);
        roundReviewRef.current = null;
        setRoundReview(null);
        feedbackReference.current = null;
        storeFeedbackReference(id, null);
        readErrorRef.current = null;
        setReadError(null);
      }}
      onClose={() => setAbandonOpen(false)}
    />
  </div>;
}

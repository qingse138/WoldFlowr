import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { formatDuration } from '../components/format';
import { InlineMessage } from '../components/InlineMessage';
import { ProgressBar } from '../components/ProgressBar';
import {
  describeSpellingError, formatSpellingAccuracy, reopenSpellingHome, spellingPath, spellingRatingLabels, type SpellingSetupLocation,
} from '../components/spelling-ui';
import practice from '../components/StudyPractice.module.css';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { useStudyRefresh, type StudyRefreshState } from '../hooks/useStudyRefresh';
import { DataGenerationError, type DataGeneration } from '../services/data-generation';
import { getActiveDictionaryVersion } from '../services/dictionary-init';
import {
  getSpellingHint, getSpellingRoundSnapshot, leaveSpellingSession, resumeSpellingSession,
  SpellingError, submitSpellingAnswer, type SpellingRoundSnapshot, type SpellingSessionView,
} from '../services/spelling-sessions';
import { SpellingAnswerFeedback, SpellingQuestionCard } from './SpellingPresentation';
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
  const active = useRef(true);
  const locked = useRef(false);
  const pendingRefresh = useRef(false);
  const readSequence = useRef(0);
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

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; readSequence.current++; };
  }, []);

  const read = useCallback(async () => {
    const request = ++readSequence.current;
    const reference = feedbackReference.current;
    pendingRefresh.current = false;
    setReading(true);
    setNotice(current => current?.kind === 'conflict' && current.synced ? { ...current, synced: false } : current);
    let dictVersionAtStart: string | null = null;
    try {
      dictVersionAtStart = await getActiveDictionaryVersion().catch(() => null);
      const next = await getSpellingRoundSnapshot(id, generation, reference?.operationId);
      if (request !== readSequence.current) return;
      setLoadedDictVersion(dictVersionAtStart);
      if (reference === feedbackReference.current) {
        setSnapshot(next);
        if (reference && !next.feedback) {
          feedbackReference.current = null;
          storeFeedbackReference(id, null);
        }
      } else {
        setSnapshot({ ...next, feedback: null });
      }
      setReadError(null);
      setNotice(current => {
        if (current?.kind === 'saved') return null;
        if (current?.kind === 'conflict') return { ...current, synced: true };
        if (current?.kind === 'retry' && current.write.key !== checkpoint(next.view)) {
          return { kind: 'conflict', message: '本轮断点已变化，原操作无法重试。', synced: true };
        }
        return current;
      });
    } catch (error) {
      if (request !== readSequence.current) return;
      if (error instanceof DataGenerationError && error.code === 'generation-changed') {
        expiredRef.current = true;
        pendingRefresh.current = false;
        setNotice({ kind: 'expired', message: error.message });
        setSnapshot(null);
        feedbackReference.current = null;
        storeFeedbackReference(id, null);
        setReadError(null);
      } else {
        setLoadedDictVersion(prev => (prev === undefined ? dictVersionAtStart : prev));
        setReadError(describeSpellingError(error));
      }
    } finally {
      if (request === readSequence.current) setReading(false);
    }
  }, [id, generation]);

  const refresh = useCallback(() => {
    if (expiredRef.current || expired) return;
    if (locked.current) {
      pendingRefresh.current = true;
      return;
    }
    void read();
  }, [read, expired]);

  const refreshState: StudyRefreshState = view
    ? view.state === 'ready' || view.state === 'quota-reached'
      ? { status: 'ready', wordbookId: view.session.wordbookId, studyDate: view.currentStudyDate }
      : view.state === 'completed' || view.state === 'book-deleted'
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
        setNotice({ kind: 'expired', message: error.message });
        setSnapshot(null);
        feedbackReference.current = null;
        storeFeedbackReference(id, null);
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
    if (!view || readError || expired) {
      backToSetup();
      return;
    }
    void write({ key: checkpoint(view), exits: true, run: async () => {
      await leaveSpellingSession(id, view.generation);
      if (active.current) backToSetup();
    } });
  }

  const summary = snapshot?.summary;
  const pendingReconciliation = view?.state === 'completed' && summary?.session.status === 'active';
  const completionLabel = view?.state === 'completed' ? '查看总结' : '继续下一题';
  const staleNotice = notice?.kind === 'conflict';

  const progressText = view
    ? !shownFeedback && summary && !pendingReconciliation
      ? '拼写总结'
      : `${Math.min(view.session.position + Number(view.state === 'ready' && !shownFeedback), view.session.queue.length)} / ${view.session.queue.length} 题`
    : '拼写练习';

  return <div className={practice.workspace}>
    <div className={practice.lesson}>
      <header className={practice.lessonHeader}>
        <Button compact variant="plain" aria-label="退出练习" disabled={busy || savedAwaitingRead || notice?.kind === 'retry'} onClick={exit}>‹ 退出</Button>
        <span className={practice.lessonHeaderProgress}>{progressText}</span>
        <span className={practice.lessonHeaderSpacer} aria-hidden="true" />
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
      {view && <section className={practice.progressSection} aria-label="本轮拼写进度">
        <ProgressBar value={view.session.position} max={view.session.queue.length} label="本轮拼写进度" />
        {view.state !== 'completed' && view.session.studyDate !== view.currentStudyDate &&
          <InlineMessage tone="info">正在续练 {view.session.studyDate} 的轮次。新评分计入 {view.currentStudyDate}。</InlineMessage>}
      </section>}
      {shownFeedback ? <SpellingAnswerFeedback key={shownFeedback.review.id}
        result={shownFeedback} disabled={blocked} nextLabel={completionLabel} onNext={continueAfterFeedback} />
        : !(notice?.kind === 'saved' && notice.submitsAnswer) && view?.state === 'ready' && <SpellingQuestionCard key={view.current.operationId}
          question={view.current} disabled={blocked || notice?.kind === 'retry'}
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
      {!shownFeedback && view?.state === 'book-changed' && <InlineMessage tone="warning">
        当前单词本已切换。原断点已保留，请到<Link to="/">首页</Link>切回原词本后继续。
      </InlineMessage>}
      {!shownFeedback && view?.state === 'quota-reached' && <InlineMessage tone="warning">
        今日拼写额度已用完。可调整目标，或在新的学习日继续此轮。
      </InlineMessage>}
      {!shownFeedback && pendingReconciliation && <Card className={styles.stack}>
        <h2 className={styles.heading}>本轮已无可练习的单词</h2>
        <p>剩余词已移出词本，或已超出当前轮次可用范围。已保存的评分会计入总结。</p>
        <Button disabled={blocked || notice?.kind === 'retry'} onClick={() => void write({
          key: checkpoint(view), run: async () => { await resumeSpellingSession(id, view.generation); },
        })}>结束本轮并查看总结</Button>
      </Card>}
      {!shownFeedback && summary && !pendingReconciliation && <Card className={styles.stack}>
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
        <div className={styles.actions}>
          <Button disabled={blocked} onClick={() => backToSetup(true)}>开始新一轮</Button>
          <Button variant="secondary" disabled={blocked} onClick={() => backToSetup()}>返回拼写</Button>
        </div>
      </Card>}
      </div>
    </div>
  </div>;
}

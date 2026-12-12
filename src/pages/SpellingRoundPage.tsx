import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { formatDuration } from '../components/format';
import { InlineMessage } from '../components/InlineMessage';
import { NavBar } from '../components/NavBar';
import { ProgressBar } from '../components/ProgressBar';
import {
  describeSpellingError, reopenSpellingHome, spellingPath, spellingRatingLabels, type SpellingSetupLocation,
} from '../components/spelling-ui';
import practice from '../components/StudyPractice.module.css';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { useStudyRefresh } from '../hooks/useStudyRefresh';
import { DataGenerationError, getDataGeneration, type DataGeneration } from '../services/data-generation';
import {
  getSpellingHint, getSpellingSession, getSpellingSummary, leaveSpellingSession, resumeSpellingSession,
  SpellingError, submitSpellingAnswer, type SpellingSessionView, type SpellingSummary,
} from '../services/spelling-sessions';
import { SpellingAnswerFeedback, SpellingQuestionCard, type SpellingFeedback } from './SpellingPresentation';
import styles from './SpellingPage.module.css';

type RoundLocation = Pick<SpellingSetupLocation, 'entry'> & {
  feedback?: { generation: DataGeneration; result: SpellingFeedback };
};

type Snapshot = { view: SpellingSessionView; summary: SpellingSummary | null };
type Write = {
  key: string;
  exits?: boolean;
  run: () => Promise<void>;
};
type Notice = { kind: 'retry'; message: string; write: Write }
  | { kind: 'conflict'; message: string; synced: boolean }
  | { kind: 'saved'; message: string }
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
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [feedback, setFeedback] = useState(location?.feedback?.generation === generation &&
    location.feedback.result.review.sessionId === id ? location.feedback.result : null);
  const [feedbackJustSaved, setFeedbackJustSaved] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [reading, setReading] = useState(true);
  const [writing, setWriting] = useState(false);
  const active = useRef(true);
  const locked = useRef(false);
  const readSequence = useRef(0);
  const view = snapshot?.view;
  const busy = reading || writing;
  const expired = notice?.kind === 'expired';
  const blocked = busy || Boolean(readError) || expired;
  const shownFeedback = feedback && !expired && (feedbackJustSaved ||
    (view && feedback.review.submission && view.session.position > feedback.review.submission.position)) ? feedback : null;

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; readSequence.current++; };
  }, []);

  const read = useCallback(async () => {
    const request = ++readSequence.current;
    setReading(true);
    try {
      const next = await getSpellingSession(id);
      if (next.generation !== generation) throw new DataGenerationError('generation-changed');
      const summary = next.state === 'completed' || next.state === 'book-deleted' ? await getSpellingSummary(id) : null;
      if (summary && await getDataGeneration() !== generation) throw new DataGenerationError('generation-changed');
      if (request !== readSequence.current) return;
      setSnapshot({ view: next, summary });
      setReadError(null);
      setNotice(current => {
        if (current?.kind === 'saved') return null;
        if (current?.kind === 'conflict') return { ...current, synced: true };
        if (current?.kind === 'retry' && current.write.key !== checkpoint(next)) {
          return { kind: 'conflict', message: '本轮断点已变化，原操作无法重试。', synced: true };
        }
        return current;
      });
    } catch (error) {
      if (request !== readSequence.current) return;
      if (error instanceof DataGenerationError && error.code === 'generation-changed') {
        setNotice({ kind: 'expired', message: error.message });
        setSnapshot(null);
        setFeedback(null);
        setReadError(null);
      } else {
        setReadError(describeSpellingError(error));
      }
    } finally {
      if (request === readSequence.current) setReading(false);
    }
  }, [id, generation]);

  const refresh = useCallback(() => {
    if (!locked.current && !expired) void read();
  }, [read, expired, dictionary.activeVersion]);
  useStudyRefresh(refresh);

  function saveFeedback(result: SpellingFeedback | null) {
    setFeedback(result);
    setFeedbackJustSaved(result !== null);
    const state: RoundLocation = { entry: location?.entry, feedback: result ? { generation, result } : undefined };
    void navigate(pathname, { replace: true, state });
  }

  async function write(action: Write) {
    if (locked.current || expired) return;
    locked.current = true;
    readSequence.current++;
    setReading(false);
    setWriting(true);
    setNotice(null);
    try {
      await action.run();
      if (!active.current) return;
      if (!action.exits) {
        setNotice({ kind: 'saved', message: '操作已保存。' });
        await read();
      }
    } catch (error) {
      if (!active.current) return;
      if (error instanceof DataGenerationError && error.code === 'generation-changed') {
        setNotice({ kind: 'expired', message: error.message });
        setSnapshot(null);
        setFeedback(null);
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
    }
  }

  function backToSetup(repeat = false) {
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

  return <>
    <NavBar title="拼写练习" showBack={false} trailing={
      <Button compact variant="plain" disabled={busy || notice?.kind === 'retry'} onClick={exit}>退出练习</Button>
    } />
    <div className={practice.page}>
      {notice && notice.kind !== 'saved' && <InlineMessage tone="error">
        {notice.message}{staleNotice && notice.synced && ' 已同步最新进度。'}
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
        <p>{Math.min(view.session.position + Number(view.state === 'ready' && !shownFeedback), view.session.queue.length)}
          {' / '}{view.session.queue.length} 题</p>
        <ProgressBar value={view.session.position} max={view.session.queue.length} label="本轮拼写进度" />
        {view.state !== 'completed' && view.session.studyDate !== view.currentStudyDate &&
          <InlineMessage tone="info">正在续练 {view.session.studyDate} 的轮次。新评分计入 {view.currentStudyDate}。</InlineMessage>}
      </section>}
      {shownFeedback ? <SpellingAnswerFeedback key={shownFeedback.review.id}
        result={shownFeedback} disabled={blocked} nextLabel={completionLabel} onNext={() => saveFeedback(null)} />
        : view?.state === 'ready' && <SpellingQuestionCard key={view.current.operationId}
          question={view.current} disabled={blocked || notice?.kind === 'retry'}
          onHint={kind => {
            const operation = { sessionId: id, operationId: view.current.operationId };
            void write({ key: checkpoint(view), run: async () => {
              const hint = await getSpellingHint(operation, kind, view.generation);
              if (active.current) setSnapshot({ view: { ...view, current: { ...view.current, hintsUsed: hint.hintsUsed } }, summary: null });
            } });
          }}
          onSubmit={(answer, activeDurationMs) => {
            const input = { sessionId: id, operationId: view.current.operationId, answer, activeDurationMs };
            void write({ key: checkpoint(view), run: async () => {
              const result = await submitSpellingAnswer(input, view.generation);
              if (active.current) saveFeedback(result);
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
        <p>正确率 {summary.accuracy === null ? '暂无' : `${Math.round(summary.accuracy * 100)}%`}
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
  </>;
}

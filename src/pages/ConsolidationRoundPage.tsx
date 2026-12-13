import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import {
  consolidationNotice, consolidationPath, describeConsolidationError, orderLabels, selectionLabels,
} from '../components/consolidation-ui';
import { formatCount, wordPath } from '../components/format';
import { InlineMessage } from '../components/InlineMessage';
import { NavBar } from '../components/NavBar';
import { ProgressBar } from '../components/ProgressBar';
import { StudyCard } from '../components/StudyCard';
import { StudyRatingButtons } from '../components/StudyRatingButtons';
import styles from '../components/StudyPractice.module.css';
import { Tag } from '../components/Tag';
import { useStudyRefresh } from '../hooks/useStudyRefresh';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { usePresentationTimer } from '../hooks/usePresentationTimer';
import { useSettings } from '../hooks/useSettings';
import {
  ConsolidationError, getConsolidationSession, rateConsolidation, resumeConsolidationSession, type ConsolidationView,
} from '../services/consolidation-sessions';
import { DataGenerationError } from '../services/data-generation';
import { getWordDetails, type WordDetails } from '../services/dictionary';
import type { RecallRating } from '../types';
import { ConsolidationSummary } from './ConsolidationSummary';

type ReadyView = Extract<ConsolidationView, { state: 'ready' }>;

function checkpointKey(view: ConsolidationView) {
  if (view.state === 'ready') return view.current.operationId;
  if (view.state === 'awaiting-continuation') return `continue:${view.continuationOperationId}`;
  return view.state;
}

type CheckpointWrite = { checkpoint: string; run: () => Promise<unknown> };
type WriteError =
  | { kind: 'checkpoint'; checkpoint: string; message: string }
  | { kind: 'stale-operation'; synchronized: boolean };

export function ConsolidationRoundPage() {
  const { sessionId } = useParams();
  return sessionId ? <ConsolidationRound key={sessionId} id={sessionId} /> : null;
}

function ConsolidationRound({ id }: { id: string }) {
  const navigate = useNavigate();
  const { state } = useLocation();
  const generation = useDataGeneration();
  const [view, setView] = useState<ConsolidationView | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<WriteError | null>(null);
  // The initial checkpoint read starts in an effect. Keep the exit control stable until it settles.
  const [busy, setBusy] = useState(true);
  const locked = useRef(false);
  const refreshQueued = useRef(false);
  const savedAwaitingRead = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const refresh = useCallback(async (write?: CheckpointWrite): Promise<void> => {
    if (locked.current) {
      if (!write) refreshQueued.current = true;
      return;
    }
    locked.current = true;
    setBusy(true);
    try {
      if (write) {
        setWriteError(null);
        try {
          await write.run();
          savedAwaitingRead.current = true;
        } catch (reason) {
          if (reason instanceof DataGenerationError) throw reason;
          if (alive.current) {
            setWriteError(reason instanceof ConsolidationError && reason.code === 'stale-operation'
              ? { kind: 'stale-operation', synchronized: false }
              : { kind: 'checkpoint', checkpoint: write.checkpoint, message: describeConsolidationError(reason) });
          }
        }
      }
      const next = await getConsolidationSession(id);
      if (next.generation !== generation) throw new DataGenerationError('generation-changed');
      savedAwaitingRead.current = false;
      if (alive.current) {
        setView(next);
        setReadError(null);
        setWriteError(previous => {
          if (previous?.kind === 'stale-operation') {
            return previous.synchronized ? previous : { ...previous, synchronized: true };
          }
          return previous?.checkpoint === checkpointKey(next) ? previous : null;
        });
      }
    } catch (reason) {
      if (alive.current) {
        setView(null);
        const message = describeConsolidationError(reason);
        setReadError(savedAwaitingRead.current && !(reason instanceof DataGenerationError)
          ? `操作已保存。重新读取断点失败。${message}` : message);
      }
    } finally {
      locked.current = false;
      if (alive.current) setBusy(false);
      if (refreshQueued.current && alive.current) {
        refreshQueued.current = false;
        void refresh();
      }
    }
  }, [generation, id]);

  useStudyRefresh(refresh);

  function writeCheckpoint(view: ConsolidationView, run: CheckpointWrite['run']) {
    void refresh({ checkpoint: checkpointKey(view), run });
  }

  const exit = () => void navigate(consolidationPath, { replace: true, state });

  return (
    <>
      <NavBar title="今日巩固" showBack={false} trailing={
        <Button variant="plain" compact disabled={busy} onClick={exit}>退出练习</Button>
      } />
      <div className={view?.state === 'ready' ? `${styles.page} ${styles.focusPage} ${styles.consolidation}` : styles.page}>
        {writeError?.kind === 'checkpoint' && <InlineMessage tone="error">{writeError.message}</InlineMessage>}
        {writeError?.kind === 'stale-operation' && (
          <InlineMessage tone="error">
            {writeError.synchronized && view
              ? '本轮进度已变化，本次操作未生效，已同步最新进度。'
              : '本轮进度已变化，本次操作未生效。'}
          </InlineMessage>
        )}
        {readError && <InlineMessage tone="error">{readError}</InlineMessage>}
        {!view && (readError
          ? <Button variant="secondary" busy={busy} onClick={() => void refresh()}>重新读取断点</Button>
          : <p role="status" className={styles.loadingWrap}>正在读取巩固断点…</p>)}
        {view && view.state !== 'completed' && <>
          <p className={styles.remainingRow}>
            {view.session.studyDate} · {selectionLabels[view.session.selection]} · {orderLabels[view.session.order]}
          </p>
          {view.session.studyDate !== view.currentStudyDate && (
            <InlineMessage tone="info">正在续练往日轮次。新评分计入 {view.currentStudyDate}。</InlineMessage>
          )}
        </>}
        {view?.state === 'ready' && <ConsolidationPresentation
          key={view.current.operationId}
          view={view}
          busy={busy}
          onRate={(rating, activeDurationMs) => writeCheckpoint(view, () => rateConsolidation({
            sessionId: id, operationId: view.current.operationId, rating, activeDurationMs,
          }, view.generation))}
        />}
        {view?.state === 'awaiting-continuation' && (
          <Card className={styles.stateCard}>
            <h2 className={styles.stateTitle}>还有 1 个单词待巩固</h2>
            <p className={styles.stateDesc}>准备好后再继续练习这个词。</p>
            <Button busy={busy} onClick={() => writeCheckpoint(view, () =>
              resumeConsolidationSession(id, view.generation, view.continuationOperationId))}>
              继续巩固
            </Button>
          </Card>
        )}
        {view?.state === 'no-pending-words' && (
          <Card className={styles.stateCard}>
            <h2 className={styles.stateTitle}>本轮已无可练习的单词</h2>
            <p className={styles.stateDesc}>剩余单词已移出词本或背诵状态已变化。已提交的评分仍保留。</p>
            <Button busy={busy} onClick={() => writeCheckpoint(view, () => resumeConsolidationSession(id, view.generation))}>
              结束本轮并查看总结
            </Button>
          </Card>
        )}
        {view?.state === 'book-changed' && (
          <InlineMessage tone="warning">当前单词本已切换。原断点已保留，请回到<Link to="/">首页</Link>切回原词本后续练。</InlineMessage>
        )}
        {(view?.state === 'completed' || view?.state === 'book-deleted') && (
          <ConsolidationSummary view={view} busy={busy} refresh={refresh} onStartNewRound={() => setWriteError(null)} />
        )}
        {view?.state !== 'ready' && <p className={styles.remainingRow}>{consolidationNotice}</p>}
      </div>
    </>
  );
}

function ConsolidationPresentation({ view, busy, onRate }: {
  view: ReadyView;
  busy: boolean;
  onRate: (rating: RecallRating, activeDurationMs: number) => void;
}) {
  const { view: dictionary } = useDictionaryStatus();
  const { settings } = useSettings();
  const navigate = useNavigate();
  const [revealed, setRevealed] = useState(false);
  const [details, setDetails] = useState<{ data: WordDetails | null } | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { current, session } = view;
  const timer = usePresentationTimer({ operationId: current.operationId, paused: busy || Boolean(detailError) });

  useEffect(() => {
    let alive = true;
    void getWordDetails(current.wordId).then(data => {
      if (alive) {
        setDetails({ data });
        setDetailError(null);
      }
    }, reason => {
      if (alive) setDetailError(describeConsolidationError(reason));
    });
    return () => { alive = false; };
  }, [attempt, current.wordId, dictionary.activeVersion]);

  return (
    <>
      <section className={styles.progressSection} aria-label="本轮巩固进度">
        <div className={styles.progressTop}>
          <div className={styles.badges}>
            {current.tasks.map(task => <Tag key={task}>{selectionLabels[task]}</Tag>)}
            {session.repeating.includes(current.wordId) && <Tag tone="warning">重复练习</Tag>}
          </div>
          <span className={styles.progressFraction}>剩余 {formatCount(session.pending.length)} 词</span>
        </div>
        <ProgressBar value={session.snapshot.length - session.pending.length} max={session.snapshot.length} label="本轮巩固进度" />
      </section>
      <StudyCard
        wordText={details?.data?.word ?? current.word}
        accent={settings?.pronunciation ?? 'en-GB'}
        details={details?.data ?? null}
        detailError={detailError}
        isDetailReady={details !== null}
        isRevealed={revealed}
        revealCard={!revealed && !busy && !detailError ? () => setRevealed(true) : undefined}
        retryDetails={() => setAttempt(value => value + 1)}
        openWord={() => void navigate(wordPath(current.wordId))}
      />
      {revealed && details && !detailError && <StudyRatingButtons busy={busy} onRate={rating =>
        onRate(rating, timer.snapshotAndPause())} />}
    </>
  );
}

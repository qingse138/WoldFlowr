import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { AbandonSessionSheet } from '../components/AbandonSessionSheet';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import {
  consolidationNotice, consolidationPath, describeConsolidationError, orderLabels, selectionLabels,
} from '../components/consolidation-ui';
import { formatCount, formatDuration, recallRatingLabel, wordPath } from '../components/format';
import { InlineMessage } from '../components/InlineMessage';
import { ProgressBar } from '../components/ProgressBar';
import { ResponsivePanel } from '../components/ResponsivePanel';
import { StudyCard } from '../components/StudyCard';
import { StudyRatingButtons } from '../components/StudyRatingButtons';
import styles from '../components/StudyPractice.module.css';
import { Tag } from '../components/Tag';
import { getWordSpelling } from '../lib/word-identity';
import { useStudyRefresh, type StudyRefreshState } from '../hooks/useStudyRefresh';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { usePresentationTimer } from '../hooks/usePresentationTimer';
import { useSettings } from '../hooks/useSettings';
import {
  ConsolidationError,
  getConsolidationRoundReview,
  getConsolidationSession,
  getConsolidationSummary,
  rateConsolidation,
  resumeConsolidationSession,
  type ConsolidationRoundReview,
  type ConsolidationView,
} from '../services/consolidation-sessions';
import { DataGenerationError } from '../services/data-generation';
import { getWordDetails, type WordDetails } from '../services/dictionary';
import type { RecallRating } from '../types';
import { ConsolidationSummary } from './ConsolidationSummary';
import pageStyles from './ConsolidationPage.module.css';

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

type ReviewErrorState =
  | { kind: 'generation-changed'; message: string }
  | { kind: 'generation-unavailable'; message: string }
  | { kind: 'error'; message: string };

function reopenConsolidationHome() {
  window.history.replaceState(null, '', '#/');
  window.location.reload();
}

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
  const [listOpen, setListOpen] = useState(false);
  const [abandonOpen, setAbandonOpen] = useState(false);
  const [revealedOpId, setRevealedOpId] = useState<string | null>(null);
  const [roundReview, setRoundReview] = useState<ConsolidationRoundReview | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState<ReviewErrorState | null>(null);
  const [abandonedSummary, setAbandonedSummary] = useState<Awaited<ReturnType<typeof getConsolidationSummary>> | null>(null);
  const [abandonedSummaryError, setAbandonedSummaryError] = useState<string | null>(null);
  const [abandonedSummaryAttempt, setAbandonedSummaryAttempt] = useState(0);
  const reviewSeqRef = useRef(0);
  const reviewExpiredRef = useRef(false);
  const listTrigger = useRef<HTMLButtonElement>(null);
  const locked = useRef(false);
  const refreshQueued = useRef(false);
  const savedAwaitingRead = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      reviewSeqRef.current += 1;
    };
  }, []);

  const loadRoundReview = useCallback(async () => {
    if (reviewExpiredRef.current) return;
    const seq = ++reviewSeqRef.current;
    setReviewLoading(true);
    setReviewError(null);
    try {
      const next = await getConsolidationRoundReview(id, generation);
      if (!alive.current || reviewExpiredRef.current || seq !== reviewSeqRef.current) return;
      setRoundReview(next);
      setReviewError(null);
    } catch (reason) {
      if (!alive.current || reviewExpiredRef.current || seq !== reviewSeqRef.current) return;
      if (reason instanceof DataGenerationError && reason.code === 'generation-changed') {
        reviewExpiredRef.current = true;
        setRoundReview(null);
        setReviewError({ kind: 'generation-changed', message: reason.message });
      } else if (reason instanceof DataGenerationError && reason.code === 'generation-unavailable') {
        setRoundReview(null);
        setReviewError({
          kind: 'generation-unavailable',
          message: `无法核实本地数据代次：${reason.message}。请稍后重试。`,
        });
      } else {
        setReviewError({ kind: 'error', message: describeConsolidationError(reason) });
      }
    } finally {
      if (alive.current && seq === reviewSeqRef.current) {
        setReviewLoading(false);
      }
    }
  }, [id, generation]);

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

  const refreshState: StudyRefreshState = view
    ? view.state === 'ready' || view.state === 'awaiting-continuation' || view.state === 'no-pending-words'
      ? { status: 'ready', wordbookId: view.session.wordbookId, studyDate: view.currentStudyDate }
      : view.state === 'completed' || view.state === 'abandoned' || view.state === 'book-deleted'
        ? { status: 'ready', studyDate: view.currentStudyDate }
        : { status: 'unmatched' }
    : readError
      ? { status: 'unmatched' }
      : { status: 'loading' };
  useStudyRefresh(refresh, refreshState);

  function writeCheckpoint(view: ConsolidationView, run: CheckpointWrite['run']) {
    void refresh({ checkpoint: checkpointKey(view), run });
  }

  const exit = () => void navigate(consolidationPath, { replace: true, state });

  const isReady = view?.state === 'ready';
  const isAbandoned = view?.state === 'abandoned';
  const canAbandonActiveRound = Boolean(
    view &&
      view.session.completedAt === null &&
      view.session.abandonedAt === undefined &&
      !readError,
  );
  const currentOpId = isReady ? view.current.operationId : null;
  const currentRevealed = Boolean(currentOpId && revealedOpId === currentOpId);
  const sessionPosition = view?.session.position ?? null;
  const sessionUpdatedAt = view?.session.updatedAt ?? null;

  useEffect(() => {
    if ((!isReady || !listOpen) && !isAbandoned) return;
    void loadRoundReview();
  }, [isReady, listOpen, isAbandoned, sessionPosition, sessionUpdatedAt, loadRoundReview]);

  useEffect(() => {
    if (!isAbandoned) {
      setAbandonedSummary(null);
      setAbandonedSummaryError(null);
      return;
    }
    let mounted = true;
    setAbandonedSummaryError(null);
    void getConsolidationSummary(id).then(
      data => {
        if (mounted) setAbandonedSummary(data);
      },
      reason => {
        if (mounted) setAbandonedSummaryError(describeConsolidationError(reason));
      },
    );
    return () => {
      mounted = false;
    };
  }, [isAbandoned, id, sessionUpdatedAt, abandonedSummaryAttempt]);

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
    if (!canAbandonActiveRound || busy || locked.current) return;
    setAbandonOpen(true);
  };

  const closeList = () => setListOpen(false);
  const upcomingWords = isReady ? view.session.pending.slice(1) : [];
  const exitedCount = isReady
    ? Math.max(0, view.session.snapshot.length - view.session.pending.length)
    : 0;
  const headerProgress = isReady
    ? `剩余 ${formatCount(view.session.pending.length)} / ${formatCount(view.session.snapshot.length)} 词`
    : view?.state === 'abandoned'
      ? '已放弃的巩固轮次'
      : view?.state === 'completed' || view?.state === 'book-deleted'
        ? '巩固总结'
        : '今日巩固';

  return (
    <div className={styles.workspace}>
      <div className={styles.lesson}>
        <header className={styles.lessonHeader}>
          <Button variant="plain" compact aria-label="退出练习" disabled={busy} onClick={exit}>
            ‹ 退出
          </Button>
          <span className={styles.lessonHeaderProgress}>{headerProgress}</span>
          {isReady ? (
            <button
              ref={listTrigger}
              type="button"
              className={styles.toggle}
              onClick={() => (listOpen ? closeList() : setListOpen(true))}
              aria-expanded={listOpen}
            >
              {listOpen ? '收起词表' : '词表'}
            </button>
          ) : (
            <span className={styles.lessonHeaderSpacer} aria-hidden="true" />
          )}
        </header>
        <div className={isReady ? `${styles.page} ${styles.focusPage} ${styles.consolidation}` : `${styles.page} ${styles.consolidationPage}`}>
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
        {view && view.state !== 'completed' && view.state !== 'abandoned' && <>
          <p className={styles.remainingRow}>
            {view.session.studyDate} · {selectionLabels[view.session.selection]} · {orderLabels[view.session.order]}
          </p>
          {view.session.studyDate !== view.currentStudyDate && (
            <InlineMessage tone="info">正在续练往日轮次。新评分计入 {view.currentStudyDate}。</InlineMessage>
          )}
        </>}
        {view?.state === 'abandoned' && (
          <Card className={pageStyles.stack}>
            <h2 className={pageStyles.heading}>本轮巩固已放弃</h2>
            <p className={styles.remainingRow}>
              {view.session.studyDate} · {selectionLabels[view.session.selection]} · {orderLabels[view.session.order]}
            </p>
            <InlineMessage tone="info">
              该巩固轮次已结束，无法继续评分。放弃前已提交的评分与历史记录均已完整保留。
            </InlineMessage>

            {abandonedSummaryError ? (
              <div className={pageStyles.stack}>
                <InlineMessage tone="error">{abandonedSummaryError}</InlineMessage>
                <Button variant="secondary" compact onClick={() => setAbandonedSummaryAttempt(v => v + 1)}>
                  重新读取本轮统计
                </Button>
              </div>
            ) : !abandonedSummary ? (
              <p role="status" className={pageStyles.reviewHint}>正在读取本轮已保存记录…</p>
            ) : abandonedSummary.scoredCount === 0 ? (
              <p className={pageStyles.reviewHint}>本轮在放弃前尚未提交任何评分记录。</p>
            ) : (
              <>
                <dl className={pageStyles.metrics}>
                  <div><dt>已练单词</dt><dd>{formatCount(abandonedSummary.uniqueWordCount)} 词</dd></div>
                  <div><dt>评分次数</dt><dd>{formatCount(abandonedSummary.scoredCount)} 次</dd></div>
                  <div><dt>有效用时</dt><dd>{formatDuration(abandonedSummary.activeDurationMs)}</dd></div>
                </dl>
                <dl className={pageStyles.stack}>
                  {(['Again', 'Hard', 'Good', 'Easy'] as const).map(rating => (
                    <div className={pageStyles.row} key={rating}>
                      <dt>{recallRatingLabel(rating)}</dt>
                      <dd>{formatCount(abandonedSummary.ratings[rating])} 次</dd>
                    </div>
                  ))}
                </dl>

                <section className={pageStyles.reviewSection} aria-label="本轮已练习词表">
                  <h3 className={pageStyles.subHeading}>
                    本轮已练习词表
                    {roundReview && reviewError?.kind !== 'generation-changed'
                      ? `（${formatCount(roundReview.uniqueWordCount)} 词 · ${formatCount(roundReview.scoredCount)} 次评分）`
                      : ''}
                  </h3>
                  {reviewError?.kind === 'generation-changed' ? (
                    <div className={pageStyles.stack}>
                      <InlineMessage tone="error">{reviewError.message}</InlineMessage>
                      <Button variant="secondary" compact onClick={reopenConsolidationHome}>
                        重新打开首页
                      </Button>
                    </div>
                  ) : reviewError ? (
                    <div className={pageStyles.stack}>
                      <InlineMessage tone="error">
                        {reviewError.kind === 'generation-unavailable'
                          ? reviewError.message
                          : `已练习词表读取失败：${reviewError.message}`}
                      </InlineMessage>
                      <Button variant="secondary" compact disabled={reviewLoading} onClick={() => void loadRoundReview()}>
                        重新读取词表
                      </Button>
                    </div>
                  ) : reviewLoading && !roundReview ? (
                    <p role="status" className={pageStyles.reviewHint}>正在读取本轮已练习词表…</p>
                  ) : roundReview && roundReview.words.length > 0 ? (
                    <ul className={pageStyles.reviewList} aria-label="已放弃巩固已练习单词">
                      {roundReview.words.map(item => (
                        <li key={item.wordId} className={pageStyles.reviewItem}>
                          <div className={pageStyles.practicedItemHead}>
                            <strong className={pageStyles.practicedWord}>
                              {item.word ?? '词条内容暂不可用'}
                            </strong>
                            <div className={pageStyles.practicedBadges}>
                              <Tag tone={item.latestRating === 'Again' ? 'warning' : 'default'}>
                                最近：{recallRatingLabel(item.latestRating)}
                              </Tag>
                            </div>
                          </div>
                          <p className={pageStyles.reviewHint}>
                            共评分 {formatCount(item.ratingCount)} 次
                            {item.translation ? ` · ${item.translation}` : !item.resolved ? ' · 词条内容缺失（保留评分历史）' : ''}
                          </p>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </section>
              </>
            )}

            <div className={pageStyles.summaryActions}>
              <Button variant="secondary" fullWidth onClick={exit}>返回今日巩固</Button>
              <Button variant="plain" fullWidth onClick={() => void navigate('/')}>返回首页</Button>
            </div>
          </Card>
        )}
        {view?.state === 'ready' && <ConsolidationPresentation
          key={view.current.operationId}
          view={view}
          busy={busy}
          timerPaused={abandonOpen}
          onRevealed={setRevealedOpId}
          onRate={(rating, activeDurationMs) => writeCheckpoint(view, () => rateConsolidation({
            sessionId: id, operationId: view.current.operationId, rating, activeDurationMs,
          }, view.generation))}
        />}
        {view?.state === 'awaiting-continuation' && (
          <Card className={styles.stateCard}>
            <h2 className={styles.stateTitle}>还有 1 个单词待巩固</h2>
            <p className={styles.stateDesc}>准备好后再继续练习这个词。</p>
            <div className={styles.stateActions}>
              <Button fullWidth busy={busy} onClick={() => writeCheckpoint(view, () =>
                resumeConsolidationSession(id, view.generation, view.continuationOperationId))}>
                继续巩固
              </Button>
              {canAbandonActiveRound && (
                <Button variant="dangerTint" fullWidth disabled={busy} onClick={openAbandonSheet}>
                  放弃此轮练习
                </Button>
              )}
            </div>
          </Card>
        )}
        {view?.state === 'no-pending-words' && (
          <Card className={styles.stateCard}>
            <h2 className={styles.stateTitle}>本轮已无可练习的单词</h2>
            <p className={styles.stateDesc}>剩余单词已移出词本或背诵状态已变化。已提交的评分仍保留。</p>
            <div className={styles.stateActions}>
              <Button fullWidth busy={busy} onClick={() => writeCheckpoint(view, () => resumeConsolidationSession(id, view.generation))}>
                结束本轮并查看总结
              </Button>
              {canAbandonActiveRound && (
                <Button variant="dangerTint" fullWidth disabled={busy} onClick={openAbandonSheet}>
                  放弃此轮练习
                </Button>
              )}
            </div>
          </Card>
        )}
        {view?.state === 'book-changed' && (
          <Card className={styles.stateCard}>
            <InlineMessage tone="warning">当前单词本已切换。原断点已保留，请回到<Link to="/">首页</Link>切回原词本后续练。</InlineMessage>
            {canAbandonActiveRound && (
              <div className={styles.stateActions}>
                <Button variant="dangerTint" fullWidth disabled={busy} onClick={openAbandonSheet}>
                  放弃此轮练习
                </Button>
              </div>
            )}
          </Card>
        )}
        {(view?.state === 'completed' || view?.state === 'book-deleted') && (
          <>
            <ConsolidationSummary view={view} busy={busy} refresh={refresh} onStartNewRound={() => setWriteError(null)} />
            {view.state === 'book-deleted' && canAbandonActiveRound && (
              <Button variant="dangerTint" fullWidth disabled={busy} onClick={openAbandonSheet}>
                放弃此轮练习
              </Button>
            )}
          </>
        )}
        {view?.state !== 'ready' && <p className={styles.remainingRow}>{consolidationNotice}</p>}
        </div>
      </div>
      {isReady && listOpen && (
        <>
          <div data-panel-scrim="" className={styles.scrim} onClick={closeList} />
          <ResponsivePanel
            className={styles.roundList}
            label="本轮巩固词表"
            trigger={listTrigger}
            onClose={closeList}
          >
            <div className={styles.progressTop}>
              <h2>本轮巩固词表</h2>
              <Button variant="plain" compact onClick={closeList}>
                关闭
              </Button>
            </div>
            <h3>当前</h3>
            <div className={styles.currentWordItem}>
              <strong>{view.current.word}</strong>
              <Tag tone="primary">{currentRevealed ? '已翻面' : '当前待答'}</Tag>
            </div>
            {!currentRevealed && (
              <p className={styles.roundListHint}>当前卡片翻面后才显示释义。</p>
            )}

            <h3>
              已练习
              {roundReview && reviewError?.kind !== 'generation-changed'
                ? ` · ${formatCount(roundReview.uniqueWordCount)} 词（共 ${formatCount(roundReview.scoredCount)} 次评分）`
                : ''}
            </h3>
            {reviewError?.kind === 'generation-changed' ? (
              <div className={pageStyles.stack}>
                <InlineMessage tone="error">{reviewError.message}</InlineMessage>
                <Button variant="secondary" compact onClick={reopenConsolidationHome}>
                  重新打开首页
                </Button>
              </div>
            ) : reviewError ? (
              <div className={styles.briefErrorRow}>
                <span className={styles.briefErrorText}>
                  {reviewError.kind === 'generation-unavailable'
                    ? reviewError.message
                    : `已练习词表读取失败：${reviewError.message}`}
                </span>
                <Button variant="plain" compact disabled={reviewLoading} onClick={() => void loadRoundReview()}>
                  重试
                </Button>
              </div>
            ) : !roundReview && reviewLoading ? (
              <p className={styles.roundListHint} role="status">正在读取已练习词表…</p>
            ) : !roundReview || roundReview.words.length === 0 ? (
              <p className={styles.roundListHint}>本轮还没有已提交的评分记录。</p>
            ) : (
              <ul className={styles.answeredList} aria-label="本轮已练习单词">
                {roundReview.words.map((item) => {
                  const maskedCurrent = item.wordId === view.current.wordId && !currentRevealed;
                  const needsRepeat = item.inPending || item.isRepeating;
                  return (
                    <li key={item.wordId} className={styles.answeredItem}>
                      <div className={pageStyles.practicedItemHead}>
                        <span className={pageStyles.practicedWord}>
                          {item.word ?? '词条内容暂不可用'}
                        </span>
                        <div className={pageStyles.practicedBadges}>
                          <Tag tone={item.latestRating === 'Again' ? 'warning' : 'default'}>
                            最近：{recallRatingLabel(item.latestRating)}
                          </Tag>
                          {needsRepeat && <Tag tone="warning">已练过 · 仍需重复</Tag>}
                        </div>
                      </div>
                      <p className={styles.roundListHint}>
                        已评分 {formatCount(item.ratingCount)} 次
                        {!item.resolved ? ' · 词条内容缺失（保留评分历史）' : ''}
                      </p>
                      {maskedCurrent ? (
                        <p className={styles.roundListHint}>
                          当前卡片未翻面，翻面后可查看释义。
                        </p>
                      ) : item.translation ? (
                        <p className={styles.briefMeaning}>{item.translation}</p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}

            <h3>待继续练习 · {formatCount(upcomingWords.length)}</h3>
            {upcomingWords.length === 0 ? (
              <p className={styles.roundListHint}>当前为本轮最后一个待练词。</p>
            ) : (
              <ul className={styles.answeredList}>
                {upcomingWords.map((wordId) => (
                  <li key={wordId} className={styles.answeredItem}>
                    <div className={styles.answeredItemHead}>
                      <span className={styles.answeredWord}>{getWordSpelling(wordId)}</span>
                      {view.session.repeating.includes(wordId) && (
                        <Tag tone="warning">重复练习</Tag>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {exitedCount > 0 && (
              <>
                <h3>已退出待办 · {formatCount(exitedCount)}</h3>
                <p className={styles.roundListHint}>
                  包含已完成评分或因成员/背诵状态变更从待办移出的原快照词条。
                </p>
              </>
            )}
            {canAbandonActiveRound && (
              <div className={styles.roundListDangerZone}>
                <Button
                  variant="dangerTint"
                  fullWidth
                  disabled={busy}
                  onClick={openAbandonSheet}
                >
                  放弃此轮练习
                </Button>
                <p className={styles.roundListHint}>
                  普通退出会保留断点；仅在不再继续此轮时选择放弃，已提交评分会保留。
                </p>
              </div>
            )}
          </ResponsivePanel>
        </>
      )}

      <AbandonSessionSheet
        target={abandonOpen ? { kind: 'consolidation', sessionId: id } : null}
        expectedGeneration={view?.generation ?? generation}
        canSubmitNow={() => !locked.current}
        inFlightWriteMessage="当前有评分或继续操作正在保存，请稍候完成后再放弃。"
        onAbandoned={async () => {
          stopActiveSpeech();
          setListOpen(false);
          const next = await getConsolidationSession(id);
          if (!alive.current) return;
          if (next.generation !== generation) {
            throw new DataGenerationError('generation-changed');
          }
          setView(next);
          setReadError(null);
          setWriteError(null);
        }}
        onSessionResolvedExternally={() => {
          void refresh();
        }}
        onGenerationChanged={() => {
          reviewExpiredRef.current = true;
          setView(null);
          setRoundReview(null);
          setReadError(new DataGenerationError('generation-changed').message);
        }}
        onClose={() => setAbandonOpen(false)}
      />
    </div>
  );
}

function ConsolidationPresentation({ view, busy, timerPaused = false, onRevealed, onRate }: {
  view: ReadyView;
  busy: boolean;
  timerPaused?: boolean;
  onRevealed: (operationId: string) => void;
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
  const timer = usePresentationTimer({ operationId: current.operationId, paused: busy || Boolean(detailError) || timerPaused });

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
        revealCard={!revealed && !busy && !detailError ? () => {
          setRevealed(true);
          onRevealed(current.operationId);
        } : undefined}
        retryDetails={() => setAttempt(value => value + 1)}
        openWord={() => void navigate(wordPath(current.wordId))}
      />
      {revealed && details && !detailError && <StudyRatingButtons busy={busy} onRate={rating =>
        onRate(rating, timer.snapshotAndPause())} />}
    </>
  );
}

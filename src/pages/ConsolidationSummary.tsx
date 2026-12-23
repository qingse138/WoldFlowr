import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { Button } from '../components/Button';
import buttonStyles from '../components/Button.module.css';
import { Card } from '../components/Card';
import {
  consolidationPath, describeConsolidationError, orderLabels, selectionLabels,
} from '../components/consolidation-ui';
import { formatCount, formatDuration, recallRatingLabel } from '../components/format';
import { InlineMessage } from '../components/InlineMessage';
import practice from '../components/StudyPractice.module.css';
import { useConsolidationLaunch } from '../hooks/useConsolidationLaunch';
import { useSettings } from '../hooks/useSettings';
import {
  getConsolidationRoundReview,
  getConsolidationSummary,
  startConsolidationSession,
  startNewConsolidationRound,
  type ConsolidationRoundReview,
  type ConsolidationView,
} from '../services/consolidation-sessions';
import { DataGenerationError } from '../services/data-generation';
import { Tag } from '../components/Tag';
import styles from './ConsolidationPage.module.css';

type SummaryReviewError =
  | { kind: 'generation-changed'; message: string }
  | { kind: 'generation-unavailable'; message: string }
  | { kind: 'error'; message: string };

function reopenConsolidationHome() {
  window.history.replaceState(null, '', '#/');
  window.location.reload();
}

export function ConsolidationSummary({ view, busy, refresh, onStartNewRound }: {
  view: ConsolidationView;
  busy: boolean;
  refresh: () => void;
  onStartNewRound: () => void;
}) {
  const { settings } = useSettings();
  const { state } = useLocation();
  const navigate = useNavigate();
  const { id, studyDate, wordbookId, selection, order, updatedAt } = view.session;
  const { generation, currentStudyDate } = view;
  const [summary, setSummary] = useState<Awaited<ReturnType<typeof getConsolidationSummary>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [review, setReview] = useState<ConsolidationRoundReview | null>(null);
  const [reviewError, setReviewError] = useState<SummaryReviewError | null>(null);
  const [reviewLoading, setReviewLoading] = useState(true);
  const [reviewAttempt, setReviewAttempt] = useState(0);
  const [wordsExpanded, setWordsExpanded] = useState(false);
  const reviewExpiredRef = useRef(false);
  const reviewSeqRef = useRef(0);
  const launch = useConsolidationLaunch(refresh);

  useEffect(() => {
    let alive = true;
    setError(null);
    void getConsolidationSummary(id).then(data => {
      if (alive) setSummary(data);
    }, reason => {
      if (alive) setError(describeConsolidationError(reason));
    });
    return () => { alive = false; };
  }, [id, updatedAt, attempt]);

  useEffect(() => {
    if (reviewExpiredRef.current) return;
    let alive = true;
    const seq = ++reviewSeqRef.current;
    setReviewLoading(true);
    setReviewError(null);
    void getConsolidationRoundReview(id, generation).then(data => {
      if (!alive || reviewExpiredRef.current || seq !== reviewSeqRef.current) return;
      setReview(data);
      setReviewLoading(false);
    }, reason => {
      if (!alive || reviewExpiredRef.current || seq !== reviewSeqRef.current) return;
      if (reason instanceof DataGenerationError && reason.code === 'generation-changed') {
        reviewExpiredRef.current = true;
        setReview(null);
        setWordsExpanded(false);
        setReviewError({ kind: 'generation-changed', message: reason.message });
      } else if (reason instanceof DataGenerationError && reason.code === 'generation-unavailable') {
        setReview(null);
        setWordsExpanded(false);
        setReviewError({
          kind: 'generation-unavailable',
          message: `无法核实本地数据代次：${reason.message}。请稍后重试。`,
        });
      } else {
        setReviewError({ kind: 'error', message: describeConsolidationError(reason) });
      }
      setReviewLoading(false);
    });
    return () => { alive = false; };
  }, [id, updatedAt, generation, reviewAttempt]);

  const canStart = settings?.activeWordbookId === wordbookId;
  return (
    <Card className={styles.stack}>
      <h2 className={styles.heading}>巩固练习总结</h2>
      <p className={practice.remainingRow}>{studyDate} · {selectionLabels[selection]} · {orderLabels[order]}</p>
      {view.state === 'book-deleted' && (
        <InlineMessage tone="warning">起始单词本已删除，以下是本轮已保存的评分。</InlineMessage>
      )}
      {error && <>
        <InlineMessage tone="error">{error}</InlineMessage>
        <Button variant="secondary" onClick={() => setAttempt(value => value + 1)}>重新读取总结</Button>
      </>}
      {!summary && !error && <p role="status">正在读取巩固练习总结…</p>}
      {summary && <>
        <dl className={styles.metrics}>
          <div><dt>练习单词</dt><dd>{formatCount(summary.uniqueWordCount)} 词</dd></div>
          <div><dt>评分次数</dt><dd>{formatCount(summary.scoredCount)} 次</dd></div>
          <div><dt>有效用时</dt><dd>{formatDuration(summary.activeDurationMs)}</dd></div>
        </dl>
        <dl className={styles.stack}>
          {(['Again', 'Hard', 'Good', 'Easy'] as const).map(rating => (
            <div className={styles.row} key={rating}>
              <dt>{recallRatingLabel(rating)}</dt><dd>{formatCount(summary.ratings[rating])} 次</dd>
            </div>
          ))}
        </dl>
      </>}
      <section className={styles.reviewSection} aria-label="本轮已练习词表">
        <div className={styles.row}>
          <h3 className={styles.subHeading}>
            本轮已练习词表
            {review && reviewError?.kind !== 'generation-changed'
              ? `（${formatCount(review.uniqueWordCount)} 词 · ${formatCount(review.scoredCount)} 次评分）`
              : ''}
          </h3>
          {review && review.words.length > 0 && reviewError?.kind !== 'generation-changed' && (
            <Button
              variant="plain"
              compact
              aria-expanded={wordsExpanded}
              onClick={() => setWordsExpanded(open => !open)}
            >
              {wordsExpanded ? '收起列表' : '查看详情'}
            </Button>
          )}
        </div>
        {reviewError?.kind === 'generation-changed' ? (
          <div className={styles.stack}>
            <InlineMessage tone="error">{reviewError.message}</InlineMessage>
            <Button variant="secondary" compact onClick={reopenConsolidationHome}>
              重新打开首页
            </Button>
          </div>
        ) : reviewError ? (
          <div className={styles.stack}>
            <InlineMessage tone="error">
              {reviewError.kind === 'generation-unavailable'
                ? reviewError.message
                : `已练习词表读取失败：${reviewError.message}`}
            </InlineMessage>
            <Button variant="secondary" compact onClick={() => setReviewAttempt(v => v + 1)}>
              重新读取词表
            </Button>
          </div>
        ) : reviewLoading && !review ? (
          <p role="status" className={styles.reviewHint}>正在读取本轮已练习词表…</p>
        ) : !review || review.words.length === 0 ? (
          <p className={styles.reviewHint}>本轮没有已保存的评分记录。</p>
        ) : wordsExpanded ? (
          <ul className={styles.reviewList}>
            {review.words.map(item => (
              <li key={item.wordId} className={styles.reviewItem}>
                <div className={styles.practicedItemHead}>
                  <strong className={styles.practicedWord}>{item.word ?? '词条内容暂不可用'}</strong>
                  <div className={styles.practicedBadges}>
                    <Tag tone={item.latestRating === 'Again' ? 'warning' : 'default'}>
                      最近：{recallRatingLabel(item.latestRating)}
                    </Tag>
                  </div>
                </div>
                <p className={styles.reviewHint}>
                  共评分 {formatCount(item.ratingCount)} 次
                  {item.translation ? ` · ${item.translation}` : !item.resolved ? ' · 词条内容缺失（保留评分历史）' : ''}
                </p>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
      {launch.error && <InlineMessage tone="error">{launch.error}</InlineMessage>}
      <div className={styles.summaryActions}>
        {view.state === 'completed' && (canStart || launch.retrying) && (
          <Button fullWidth busy={launch.busy} disabled={busy || launch.blocked} onClick={() => {
            onStartNewRound();
            void launch.launch(requestId => studyDate === currentStudyDate
              ? startNewConsolidationRound(id, generation, requestId)
              : startConsolidationSession({ wordbookId, studyDate: currentStudyDate, selection, order }, generation, requestId));
          }}>
            {launch.retrying ? '重试开始新一轮' : '开始新一轮'}
          </Button>
        )}
        <Link
          to={consolidationPath}
          replace
          state={state}
          className={`${buttonStyles.button} ${buttonStyles.secondary} ${buttonStyles.fullWidth} ${styles.linkButton}`}
        >
          返回今日巩固
        </Link>
        <Button variant="secondary" fullWidth onClick={() => void navigate('/')}>
          返回首页
        </Button>
      </div>
    </Card>
  );
}

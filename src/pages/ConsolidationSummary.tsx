import { useEffect, useState } from 'react';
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
  getConsolidationSummary, startConsolidationSession, startNewConsolidationRound, type ConsolidationView,
} from '../services/consolidation-sessions';
import styles from './ConsolidationPage.module.css';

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

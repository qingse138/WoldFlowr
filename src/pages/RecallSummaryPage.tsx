import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { EmptyState } from '../components/EmptyState';
import { consolidationPath } from '../components/consolidation-ui';
import {
  describeError,
  formatCount,
  formatDuration,
  recallRatingLabel,
  studyPath,
} from '../components/format';
import { spellingPath } from '../components/spelling-ui';
import { Icon } from '../components/Icon';
import { InlineMessage } from '../components/InlineMessage';
import { NavBar } from '../components/NavBar';
import { Spinner } from '../components/Spinner';
import { Tag } from '../components/Tag';
import {
  getHomeLearningData,
  type HomeLearningData,
} from '../services/home-learning';
import { RecallError } from '../services/recall-queue';
import {
  getRecallSessionSummary,
  type RecallSessionSummary,
} from '../services/recall-summary';
import { getWordbook } from '../services/wordbooks';
import type { RecallRating } from '../types';
import styles from './RecallSummaryPage.module.css';

const RATING_ROWS: ReadonlyArray<{
  rating: RecallRating;
  tone: 'again' | 'hard' | 'good' | 'easy';
}> = [
  { rating: 'Again', tone: 'again' },
  { rating: 'Hard', tone: 'hard' },
  { rating: 'Good', tone: 'good' },
  { rating: 'Easy', tone: 'easy' },
];

function sourceLabel(source: RecallSessionSummary['source']): string {
  switch (source) {
    case 'daily':
      return '日常学习';
    case 'selected':
      return '指定词学习';
    case 'earlyReview':
      return '主动提前复习';
  }
}

function stateBadgeLabel(state: RecallSessionSummary['state']): string {
  switch (state) {
    case 'completed':
      return '本轮队列已完成';
    case 'awaiting-continuation':
      return '待继续巩固';
    case 'ready':
      return '会话未完成';
    case 'book-changed':
      return '已切换单词本';
    case 'scope-changed':
      return '复习范围已变更';
    case 'book-deleted':
      return '起始单词本已删除';
  }
}

export function RecallSummaryPage() {
  const { sessionId } = useParams();
  const navigate = useNavigate();

  const [summary, setSummary] = useState<RecallSessionSummary | null>(null);
  const [homeData, setHomeData] = useState<HomeLearningData | null>(null);
  const [originBookExists, setOriginBookExists] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadSeqRef = useRef(0);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const loadSummary = useCallback(async (id: string) => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setNotFound(false);
    setError(null);
    try {
      const [sessionSummary, home] = await Promise.all([
        getRecallSessionSummary(id),
        getHomeLearningData().catch(() => null),
      ]);
      const originBook = await getWordbook(sessionSummary.wordbookId).catch(() => undefined);
      if (!aliveRef.current || seq !== loadSeqRef.current) return;
      setSummary(sessionSummary);
      setHomeData(home);
      setOriginBookExists(originBook === undefined ? null : originBook !== null);
    } catch (err: unknown) {
      if (!aliveRef.current || seq !== loadSeqRef.current) return;
      if (err instanceof RecallError && err.code === 'session-not-found') {
        setSummary(null);
        setNotFound(true);
      } else {
        setError(describeError(err));
      }
    } finally {
      if (aliveRef.current && seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!sessionId) {
      setNotFound(true);
      setLoading(false);
      return;
    }
    void loadSummary(sessionId);
  }, [sessionId, loadSummary]);

  if (loading) {
    return (
      <>
        <NavBar title="学习总结" fallbackPath="/" />
        <div className={styles.page}>
          <div className={styles.loadingWrap}>
            <Spinner size={20} />
            <span>正在生成学习总结…</span>
          </div>
        </div>
      </>
    );
  }

  if (error) {
    return (
      <>
        <NavBar title="学习总结" fallbackPath="/" />
        <div className={styles.page}>
          <InlineMessage tone="error">{error}</InlineMessage>
          <div className={styles.actions}>
            {sessionId && (
              <Button onClick={() => void loadSummary(sessionId)}>重试</Button>
            )}
            <Button variant="secondary" onClick={() => void navigate('/')}>
              返回首页
            </Button>
          </div>
        </div>
      </>
    );
  }

  if (notFound || !summary) {
    return (
      <>
        <NavBar title="学习总结" fallbackPath="/" />
        <div className={styles.page}>
          <EmptyState
            icon="warning"
            title="找不到该学习总结"
            description="对应的背诵会话不存在，请返回首页。"
            actions={
              <Button onClick={() => void navigate('/')}>返回首页</Button>
            }
          />
        </div>
      </>
    );
  }

  const totalRatings =
    summary.ratings.Again +
    summary.ratings.Hard +
    summary.ratings.Good +
    summary.ratings.Easy;

  const totalPending =
    summary.pending.new + summary.pending.review + summary.pending.earlyReview;

  const todayPlanRemaining =
    summary.todayPlan.remaining.new + summary.todayPlan.remaining.review;

  const isSessionCompleted = summary.state === 'completed';
  const originBookDeleted = summary.state === 'book-deleted' || originBookExists === false;
  const isOtherBook =
    !originBookDeleted &&
    (summary.state === 'book-changed' ||
      (homeData?.wordbook !== null &&
        homeData?.wordbook !== undefined &&
        homeData.wordbook.id !== summary.wordbookId));
  const isHistoricalDay = summary.studyDate !== summary.todayPlan.studyDate;
  const canResumeSession = summary.state === 'ready' || summary.state === 'awaiting-continuation';
  const hasImmediateNextWork =
    canResumeSession || (!originBookDeleted && Boolean(homeData && homeData.action !== 'none'));

  const primaryActionLabel =
    canResumeSession || (isSessionCompleted && !isOtherBook && !isHistoricalDay)
      ? '继续学习'
      : '学习当前任务';

  let followUpContextNote: string | null = null;
  if (originBookDeleted || isOtherBook || isHistoricalDay) {
    const reasons: string[] = [];
    if (originBookDeleted) {
      reasons.push('本轮起始单词本已删除');
    } else if (isOtherBook) {
      reasons.push('本轮属于其他单词本');
    }
    if (isHistoricalDay) {
      reasons.push(`本轮属于历史学习日（${summary.studyDate}）`);
    }
    const activeBookHint = homeData?.wordbook
      ? `当前单词本「${homeData.wordbook.name}」`
      : '当前所选单词本';
    if (hasImmediateNextWork && !canResumeSession) {
      followUpContextNote = `${reasons.join('，')}。下方「${primaryActionLabel}」、「今日巩固」和「拼写练习」均指向${activeBookHint}与当前学习日（${summary.todayPlan.studyDate}），不会自动切换回原词本；「今日巩固」和「拼写练习」仅前往对应页面，不会自动开始新轮次。`;
    } else {
      followUpContextNote = `${reasons.join('，')}。下方「今日巩固」和「拼写练习」仅前往对应页面，均指向${activeBookHint}与当前学习日（${summary.todayPlan.studyDate}），不会自动切换词本或开始新轮次。`;
    }
  }

  const continueTargetPath = canResumeSession
    ? studyPath(summary.sessionId)
    : homeData?.action === 'continue' && homeData.continuation
      ? studyPath(homeData.continuation.sessionId)
      : studyPath();

  let completionExplanation: string;
  if (originBookDeleted) {
    completionExplanation =
      '起始单词本已删除，本轮会话无法恢复。已提交的评分与用时仍保留，可返回首页从现有单词本开始学习。';
  } else if (summary.state === 'book-changed') {
    completionExplanation =
      '本轮会话的断点、已提交评分和用时均已保存，切回起始单词本后可恢复。';
  } else if (summary.state === 'scope-changed') {
    completionExplanation =
      '本轮会话的断点、已提交评分和用时均已保存，恢复原复习范围后可继续。';
  } else if (canResumeSession) {
    completionExplanation =
      '本轮会话尚未全部结束，已提交的评分与用时均已保存，可随时继续或返回首页。';
  } else if (todayPlanRemaining > 0 || (homeData && homeData.action !== 'none')) {
    completionExplanation =
      '本轮会话队列已完成，但当天学习计划仍有剩余额度或存在可继续巩固的词条；处于学习步长中的单词在到期后也会继续复习。';
  } else {
    completionExplanation =
      '本轮会话队列已完成，今日新词与复习计划目标均已达成。尚未到期的后续学习步长仍会按记忆曲线在之后到期巩固，并非永久完成。';
  }

  return (
    <>
      <NavBar title="学习总结" fallbackPath="/" />

      <div className={styles.page}>
        <Card variant="hero" className={styles.heroCard}>
          <div className={styles.heroHeader}>
            <div className={styles.heroBadges}>
              <span className={styles.heroBadge}>{sourceLabel(summary.source)}</span>
              <span className={styles.heroBadge}>{stateBadgeLabel(summary.state)}</span>
            </div>
            <Icon name={isSessionCompleted ? 'check' : 'clock'} size={24} />
          </div>

          <h1 className={styles.heroTitle}>
            {isSessionCompleted ? '本轮学习完成' : '学习会话小结'}
          </h1>
          <p className={styles.heroDesc}>{completionExplanation}</p>

          <div className={styles.metricStrip}>
            <div className={styles.metricItem}>
              <span className={styles.metricValue}>
                {formatCount(summary.newLearned)}
              </span>
              <span className={styles.metricLabel}>本轮新学</span>
            </div>
            <div className={styles.metricItem}>
              <span className={styles.metricValue}>
                {formatCount(summary.reviewed)}
              </span>
              <span className={styles.metricLabel}>
                {summary.earlyReviewed > 0
                  ? `本轮复习（含提前 ${formatCount(summary.earlyReviewed)}）`
                  : '本轮复习'}
              </span>
            </div>
            <div className={styles.metricItem}>
              <span className={styles.metricValue}>
                {formatDuration(summary.activeDurationMs)}
              </span>
              <span className={styles.metricLabel}>前台用时</span>
            </div>
          </div>
        </Card>

        <Card className={styles.sectionCard} role="region" aria-label="评分分布">
          <div className={styles.sectionHead}>
            <h2 className={styles.sectionTitle}>本轮评分分布</h2>
            <span className={styles.sectionMeta}>共 {formatCount(totalRatings)} 次评分</span>
          </div>

          <div className={styles.ratingList}>
            {RATING_ROWS.map(({ rating, tone }) => {
              const count = summary.ratings[rating];
              const pct = totalRatings > 0 ? Math.round((count / totalRatings) * 100) : 0;
              return (
                <div key={rating} className={styles.ratingRow}>
                  <div className={styles.ratingHead}>
                    <span className={styles.ratingName}>
                      {recallRatingLabel(rating)} ({rating})
                    </span>
                    <span className={styles.ratingCount}>
                      {formatCount(count)} 次
                      {totalRatings > 0 ? ` · ${pct}%` : ''}
                    </span>
                  </div>
                  <div className={styles.barTrack}>
                    <div
                      className={`${styles.barFill} ${styles[tone]}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </Card>

        <Card className={styles.sectionCard} role="region" aria-label="未完成任务与今日计划">
          <div className={styles.sectionHead}>
            <h2 className={styles.sectionTitle}>未完成任务与今日计划</h2>
            <Tag>{summary.todayPlan.studyDate}</Tag>
          </div>

          <div className={styles.planBlock}>
            <div className={styles.planRow}>
              <span className={styles.planLabel}>本轮未完成待办</span>
              <span className={styles.planValue}>
                {totalPending > 0
                  ? `新词 ${formatCount(summary.pending.new)} · 复习 ${formatCount(summary.pending.review)}${summary.pending.earlyReview > 0 ? ` · 提前复习 ${formatCount(summary.pending.earlyReview)}` : ''}`
                  : '0'}
                {totalPending === 0 && isSessionCompleted && '（本轮队列已全部完成）'}
              </span>
            </div>

            <div className={styles.planRow}>
              <span className={styles.planLabel}>今日新词计划</span>
              <span className={styles.planValue}>
                已完成 {formatCount(summary.todayPlan.completed.new)} / 目标{' '}
                {formatCount(summary.todayPlan.targets.newWordTarget)}（剩余计划{' '}
                {formatCount(summary.todayPlan.remaining.new)}）
              </span>
            </div>

            <div className={styles.planRow}>
              <span className={styles.planLabel}>今日复习计划</span>
              <span className={styles.planValue}>
                已完成 {formatCount(summary.todayPlan.completed.review)} / 目标{' '}
                {formatCount(summary.todayPlan.targets.reviewTarget)}（剩余计划{' '}
                {formatCount(summary.todayPlan.remaining.review)}）
              </span>
            </div>

            {summary.todayPlan.completed.earlyReview > 0 && (
              <div className={styles.planRow}>
                <span className={styles.planLabel}>今日提前复习</span>
                <span className={styles.planValue}>
                  已完成 {formatCount(summary.todayPlan.completed.earlyReview)} 词
                </span>
              </div>
            )}

            {homeData && (homeData.available.new > 0 || homeData.available.review > 0) && (
              <div className={styles.planRow}>
                <span className={styles.planLabel}>当前立即可学</span>
                <span className={styles.planValue}>
                  新词 {formatCount(homeData.available.new)} · 复习{' '}
                  {formatCount(homeData.available.review)}
                </span>
              </div>
            )}
          </div>
        </Card>

        {followUpContextNote && (
          <InlineMessage tone="info">{followUpContextNote}</InlineMessage>
        )}

        <div className={styles.actions}>
          {hasImmediateNextWork && (
            <Button
              fullWidth
              onClick={() => void navigate(continueTargetPath)}
            >
              {primaryActionLabel}
            </Button>
          )}
          <div className={styles.followUpRow}>
            <Button
              variant="secondary"
              fullWidth
              onClick={() => void navigate(consolidationPath)}
            >
              今日巩固
            </Button>
            <Button
              variant="secondary"
              fullWidth
              onClick={() => void navigate(spellingPath)}
            >
              拼写练习
            </Button>
          </div>
          <Button
            variant={hasImmediateNextWork ? 'secondary' : 'primary'}
            fullWidth
            onClick={() => void navigate('/')}
          >
            返回首页
          </Button>
        </div>
      </div>
    </>
  );
}

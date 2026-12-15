import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import {
  bookPath,
  formatCount,
  formatDateTime,
  formatDuration,
  formatPercent,
  recallRatingLabel,
} from '../components/format';
import { Icon } from '../components/Icon';
import { ProgressBar } from '../components/ProgressBar';
import { SegmentedControl } from '../components/SegmentedControl';
import { spellingRatingLabels } from '../components/spelling-ui';
import type { LearningStatisticsSnapshot } from '../services/learning-statistics';
import type { RecallRating, SpellingRating, StudyDate } from '../types';
import {
  buildDateWindow,
  dayMetricSummary,
  formatAccuracyWithSample,
  formatCompactCount,
  formatDurationStatus,
  formatShortStudyDate,
  isRangeEmpty,
  RANGE_LABELS,
  RECALL_RATINGS,
  RECORDS_TAB_OPTIONS,
  SPELLING_RATINGS,
  summarizeConsolidationAdditive,
  WINDOW_DAYS,
  type ForecastMode,
  type RecordsTab,
} from './statistics-utils';
import styles from './StatisticsPage.module.css';
import { StatisticsTrend } from './StatisticsTrend';

type MetricPair = readonly [label: string, value: ReactNode];

function MetricList({ values }: { values: readonly MetricPair[] }) {
  return (
    <dl className={styles.metrics}>
      {values.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{typeof value === 'number' ? formatCount(value) : value}</dd>
        </div>
      ))}
    </dl>
  );
}

function RatingBars({
  items,
  total,
}: {
  items: ReadonlyArray<{ key: string; label: string; count: number; tone?: 'danger' | 'warning' | 'primary' | 'strong' }>;
  total: number;
}) {
  return (
    <div className={styles.ratingBars}>
      {items.map(item => {
        const ratio = total > 0 ? Math.round((item.count * 1000) / total) / 10 : 0;
        return (
          <div key={item.key} className={styles.ratingBarRow}>
            <div className={styles.ratingBarHead}>
              <span>{item.label}</span>
              <span className={styles.ratingBarValue}>
                {formatCount(item.count)} 次{total > 0 ? `（${ratio}%）` : ''}
              </span>
            </div>
            <div className={styles.ratingTrack} aria-hidden="true">
              <div
                className={[styles.ratingFill, item.tone ? styles[`tone_${item.tone}`] : '']
                  .filter(Boolean)
                  .join(' ')}
                style={{ width: total > 0 ? `${Math.max(item.count > 0 ? 2 : 0, (item.count * 100) / total)}%` : '0%' }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function recallRatingItems(ratings: Record<RecallRating, number>) {
  const tones: Record<RecallRating, 'danger' | 'warning' | 'primary' | 'strong'> = {
    Again: 'danger',
    Hard: 'warning',
    Good: 'primary',
    Easy: 'strong',
  };
  return RECALL_RATINGS.map(rating => ({
    key: rating,
    label: recallRatingLabel(rating),
    count: ratings[rating],
    tone: tones[rating],
  }));
}

function spellingRatingItems(ratings: Record<SpellingRating, number>) {
  const tones: Record<SpellingRating, 'danger' | 'warning' | 'primary'> = {
    Again: 'danger',
    Hard: 'warning',
    Good: 'primary',
  };
  return SPELLING_RATINGS.map(rating => ({
    key: rating,
    label: spellingRatingLabels[rating],
    count: ratings[rating],
    tone: tones[rating],
  }));
}

/* -------------------------------------------------------------------------- */
/* 1. 详细记录 (Records Subview)                                                */
/* -------------------------------------------------------------------------- */

export function StatisticsRecordsView({
  data,
  tab,
  onTabChange,
  pageOffset,
  onPageOffsetChange,
  selectedDate,
  hideTitle = false,
  showZeroConsolidation: controlledShowZero,
  onShowZeroConsolidationChange,
}: {
  data: LearningStatisticsSnapshot;
  tab: RecordsTab;
  onTabChange: (tab: RecordsTab) => void;
  pageOffset: number;
  onPageOffsetChange: (offset: number) => void;
  selectedDate: StudyDate | null;
  hideTitle?: boolean;
  showZeroConsolidation?: boolean;
  onShowZeroConsolidationChange?: (show: boolean) => void;
}) {
  const { history } = data;
  const { recall, spelling, time } = history;
  const windowData = buildDateWindow(history, pageOffset, WINDOW_DAYS);
  const windowSummaries = windowData.days.map(dayMetricSummary);
  const emptyRange = isRangeEmpty(history);
  const consolidationTotals = summarizeConsolidationAdditive(history.days);
  const recordedConsolidationDays = history.days
    .filter(day => day.consolidation.scoredCount > 0)
    .slice()
    .reverse();

  const [localShowZero, setLocalShowZero] = useState(false);
  const showZeroConsolidation = controlledShowZero ?? localShowZero;
  const setShowZeroConsolidation = onShowZeroConsolidationChange ?? setLocalShowZero;
  const shouldAutoExpandSelected =
    selectedDate !== null &&
    (recordedConsolidationDays.some(day => day.studyDate === selectedDate) ||
      selectedDate !== history.through);

  const [expandedConsolidation, setExpandedConsolidation] = useState<ReadonlySet<StudyDate>>(() => {
    const initial = new Set<StudyDate>();
    if (shouldAutoExpandSelected && selectedDate) initial.add(selectedDate);
    if (
      recordedConsolidationDays[0] &&
      (!selectedDate || !recordedConsolidationDays.some(day => day.studyDate === selectedDate))
    ) {
      initial.add(recordedConsolidationDays[0].studyDate);
    }
    return initial;
  });

  useEffect(() => {
    setExpandedConsolidation(prev => {
      const next = new Set(prev);
      let changed = false;
      if (shouldAutoExpandSelected && selectedDate && !next.has(selectedDate)) {
        next.add(selectedDate);
        changed = true;
      }
      if (next.size === 0 && recordedConsolidationDays[0]) {
        next.add(recordedConsolidationDays[0].studyDate);
        changed = true;
      }
      return changed ? next : prev;
    });
  }, [
    history.range,
    history.from,
    history.through,
    selectedDate,
    shouldAutoExpandSelected,
    recordedConsolidationDays.length,
  ]);

  const toggleConsolidationDate = (studyDate: StudyDate) => {
    setExpandedConsolidation(prev => {
      const next = new Set(prev);
      if (next.has(studyDate)) next.delete(studyDate);
      else next.add(studyDate);
      return next;
    });
  };

  const consolidationList = showZeroConsolidation
    ? windowSummaries
        .slice()
        .reverse()
        .map(day => ({ studyDate: day.studyDate, consolidation: day.consolidation }))
    : recordedConsolidationDays.map(day => ({ studyDate: day.studyDate, consolidation: day.consolidation }));

  const recallDurationText = formatDurationStatus(
    time.recallMs,
    recall.scoredCount,
    time.recallScoresWithoutDailyTime,
  );
  const spellingDurationText = formatDurationStatus(
    time.spellingMs,
    spelling.scoredCount,
    time.spellingScoresWithoutDailyTime,
  );

  return (
    <div className={styles.subviewStack}>
      <div className={styles.subviewHeader}>
        {!hideTitle && <h2>详细记录</h2>}
        <p className={styles.muted}>
          {RANGE_LABELS[history.range]} · {history.from} 至 {history.through}
        </p>
      </div>

      {emptyRange && (
        <p role="status" className={styles.emptyBanner}>
          所选范围暂无学习记录
        </p>
      )}

      <SegmentedControl
        aria-label="详细记录分类"
        options={RECORDS_TAB_OPTIONS}
        value={tab}
        onChange={onTabChange}
      />

      {tab === 'recall' && (
        <>
          <Card className={styles.stack}>
            <h3>背诵区间汇总</h3>
            <p className={styles.muted}>
              按所选区间内单词去重统计，不可用每日去重数简单相加。复习合计包含提前复习。
            </p>
            <MetricList
              values={[
                ['去重评分词数', recall.uniqueWordCount],
                ['评分次数', recall.scoredCount],
                ['新学词数', recall.newWordCount],
                ['复习词数', recall.reviewedWordCount],
                ['复习次数', recall.reviewCount],
                ['提前复习词数', recall.earlyReviewedWordCount],
                ['提前复习次数', recall.earlyReviewCount],
                ['有效时长', recallDurationText],
              ]}
            />
            <p className={styles.muted}>
              所选范围内缺少可按日归属时长的背诵评分：{formatCount(time.recallScoresWithoutDailyTime)} 次。
            </p>
            <h4>评分分布</h4>
            <RatingBars items={recallRatingItems(recall.ratings)} total={recall.scoredCount} />
          </Card>

          <Card className={styles.stack}>
            <div className={styles.sectionHead}>
              <h3>逐日背诵明细</h3>
              <span className={styles.muted}>
                {windowData.start} 至 {windowData.end}
              </span>
            </div>
            {windowData.needsPagination && (
              <div className={styles.pagination} role="group" aria-label="逐日背诵翻页">
                <Button
                  variant="secondary"
                  compact
                  disabled={!windowData.hasEarlier}
                  onClick={() => onPageOffsetChange(pageOffset + WINDOW_DAYS)}
                >
                  更早日期
                </Button>
                <span className={styles.pageLabel}>
                  第 {windowData.pageIndex}/{windowData.totalPages} 段
                </span>
                <Button
                  variant="secondary"
                  compact
                  disabled={!windowData.hasNewer}
                  onClick={() => onPageOffsetChange(Math.max(0, pageOffset - WINDOW_DAYS))}
                >
                  较新日期
                </Button>
              </div>
            )}
            <p className={styles.muted}>
              按每天去重词数展示，单题前台有效时长上限 60 秒。「未知」表示当天有评分但缺少可按日归属时长。
            </p>
            <StatisticsTrend
              label="每日学习数量"
              columns={[{ label: '背诵新学' }, { label: '背诵复习' }, { label: '拼写' }]}
              selectedDate={selectedDate}
              rows={windowSummaries.map(day => ({
                studyDate: day.studyDate,
                values: [day.newWords, day.reviewedWords, day.spellingWords],
              }))}
            />
            <StatisticsTrend
              label="每日有效时长"
              columns={[
                { label: '背诵', duration: true },
                { label: '拼写', duration: true },
              ]}
              selectedDate={selectedDate}
              rows={windowSummaries.map(day => ({
                studyDate: day.studyDate,
                values: [day.recallDurationMs, day.spellingDurationMs],
                partial: [day.missingRecall > 0, day.missingSpelling > 0],
              }))}
            />
          </Card>
        </>
      )}

      {tab === 'spelling' && (
        <>
          <Card className={styles.stack}>
            <h3>拼写区间汇总</h3>
            <p className={styles.muted}>
              拼写正确率按「提示后正确 + 无提示正确」占全部拼写评分次数计算，并附实际样本量；无评分时显示暂无数据。
            </p>
            <MetricList
              values={[
                ['拼写词数', spelling.uniqueWordCount],
                ['拼写次数', spelling.scoredCount],
                ['拼对次数', spelling.correctCount],
                [
                  '正确率',
                  formatAccuracyWithSample(spelling.accuracy, spelling.correctCount, spelling.scoredCount),
                ],
                ['有效时长', spellingDurationText],
              ]}
            />
            <p className={styles.muted}>
              所选范围内缺少可按日归属时长的拼写评分：{formatCount(time.spellingScoresWithoutDailyTime)} 次。
            </p>
            <h4>评分分布</h4>
            <RatingBars items={spellingRatingItems(spelling.ratings)} total={spelling.scoredCount} />
          </Card>

          <Card className={styles.stack}>
            <div className={styles.sectionHead}>
              <h3>逐日拼写明细</h3>
              <span className={styles.muted}>
                {windowData.start} 至 {windowData.end}
              </span>
            </div>
            {windowData.needsPagination && (
              <div className={styles.pagination} role="group" aria-label="逐日拼写翻页">
                <Button
                  variant="secondary"
                  compact
                  disabled={!windowData.hasEarlier}
                  onClick={() => onPageOffsetChange(pageOffset + WINDOW_DAYS)}
                >
                  更早日期
                </Button>
                <span className={styles.pageLabel}>
                  第 {windowData.pageIndex}/{windowData.totalPages} 段
                </span>
                <Button
                  variant="secondary"
                  compact
                  disabled={!windowData.hasNewer}
                  onClick={() => onPageOffsetChange(Math.max(0, pageOffset - WINDOW_DAYS))}
                >
                  较新日期
                </Button>
              </div>
            )}
            <div className={styles.dayCardList} aria-label="每日拼写明细列表">
              {windowSummaries
                .slice()
                .reverse()
                .map(day => (
                  <article
                    key={day.studyDate}
                    data-selected={selectedDate === day.studyDate || undefined}
                    className={[
                      styles.dayRecordCard,
                      day.spellingScores === 0 ? styles.dayRecordMuted : '',
                      selectedDate === day.studyDate ? styles.dayRecordHighlighted : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    <div className={styles.dayRecordTop}>
                      <time dateTime={day.studyDate}>{day.studyDate}</time>
                      <span className={styles.dayRecordBadge}>
                        {day.spellingScores > 0
                          ? `${formatCount(day.spellingWords)} 词 · ${formatCount(day.spellingScores)} 次`
                          : '无记录'}
                      </span>
                    </div>
                    <div className={styles.dayRecordMeta}>
                      <span>
                        正确率：
                        {formatAccuracyWithSample(
                          day.spellingAccuracy,
                          day.spellingCorrect,
                          day.spellingScores,
                        )}
                      </span>
                      <span>时长：{day.spellingDurationText}</span>
                    </div>
                  </article>
                ))}
            </div>
          </Card>
        </>
      )}

      {tab === 'consolidation' && (
        <>
          <Card className={styles.stack}>
            <h3>今日巩固区间概览</h3>
            <p className={styles.muted}>
              今日巩固独立于背诵 FSRS 与拼写记录。轮次按当天已有评分的轮次计数，跨日续练可出现在多个学习日；每日去重词数与轮次见下方逐日卡片。
            </p>
            <MetricList
              values={[
                ['有记录天数', `${formatCount(consolidationTotals.activeDays)} 天`],
                ['评分次数', consolidationTotals.scoredCount],
                ['有效时长', formatDuration(consolidationTotals.activeDurationMs)],
              ]}
            />
            <h4>区间评分分布</h4>
            <RatingBars
              items={recallRatingItems(consolidationTotals.ratings)}
              total={consolidationTotals.scoredCount}
            />
          </Card>

          <Card className={styles.stack}>
            <div className={styles.sectionHead}>
              <h3>按日期查看巩固记录</h3>
              <button
                type="button"
                className={styles.toggleChip}
                aria-pressed={showZeroConsolidation}
                onClick={() => setShowZeroConsolidation(!showZeroConsolidation)}
              >
                {showZeroConsolidation ? '仅看有记录日期' : '显示无记录日期'}
              </button>
            </div>

            {showZeroConsolidation && windowData.needsPagination && (
              <div className={styles.pagination} role="group" aria-label="巩固日期翻页">
                <Button
                  variant="secondary"
                  compact
                  disabled={!windowData.hasEarlier}
                  onClick={() => onPageOffsetChange(pageOffset + WINDOW_DAYS)}
                >
                  更早日期
                </Button>
                <span className={styles.pageLabel}>
                  {windowData.start} 至 {windowData.end}
                </span>
                <Button
                  variant="secondary"
                  compact
                  disabled={!windowData.hasNewer}
                  onClick={() => onPageOffsetChange(Math.max(0, pageOffset - WINDOW_DAYS))}
                >
                  较新日期
                </Button>
              </div>
            )}

            {consolidationList.length === 0 ? (
              <p role="status" className={styles.muted}>
                所选范围内暂无今日巩固记录。可点击右上角「显示无记录日期」查询零记录日期。
              </p>
            ) : (
              <div className={styles.accordionList} aria-label="今日巩固每日记录">
                {consolidationList.map(({ studyDate, consolidation }) => {
                  const hasRecords = consolidation.scoredCount > 0;
                  const expanded = expandedConsolidation.has(studyDate);
                  return (
                    <article
                      key={studyDate}
                      data-selected={selectedDate === studyDate || undefined}
                      className={[
                        styles.accordionCard,
                        !hasRecords ? styles.accordionMuted : '',
                        selectedDate === studyDate ? styles.dayRecordHighlighted : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    >
                      <button
                        type="button"
                        className={styles.accordionTrigger}
                        aria-expanded={expanded}
                        onClick={() => toggleConsolidationDate(studyDate)}
                      >
                        <span className={styles.accordionTitle}>
                          <time dateTime={studyDate}>{studyDate}</time>
                          <span className={styles.accordionSummary}>
                            {hasRecords
                              ? `${formatCount(consolidation.uniqueWordCount)} 词 · ${formatCount(
                                  consolidation.scoredCount,
                                )} 次 · ${formatCount(consolidation.roundCount)} 轮 · ${formatDuration(
                                  consolidation.activeDurationMs,
                                )}`
                              : '0 次评分 · 无记录'}
                          </span>
                        </span>
                        <Icon
                          name="chevronDown"
                          size={18}
                          className={expanded ? styles.chevronOpen : styles.chevronClosed}
                        />
                      </button>
                      {expanded && (
                        <div className={styles.accordionBody}>
                          <MetricList
                            values={[
                              ['评分次数', consolidation.scoredCount],
                              ['去重词数', consolidation.uniqueWordCount],
                              ['涉及轮次', consolidation.roundCount],
                              ['有效时长', formatDuration(consolidation.activeDurationMs)],
                            ]}
                          />
                          <div className={styles.ratingPills}>
                            {RECALL_RATINGS.map(rating => (
                              <span key={rating} className={styles.ratingPill}>
                                {recallRatingLabel(rating)} {formatCount(consolidation.ratings[rating])}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. 各词本进度 (Books Progress Subview)                                       */
/* -------------------------------------------------------------------------- */

export function StatisticsBooksView({
  data,
  hideTitle = false,
}: {
  data: LearningStatisticsSnapshot;
  hideTitle?: boolean;
}) {
  const { current, wordbooks } = data;
  const globalRecallPercent = formatPercent(
    current.total ? (current.learned * 100) / current.total : 0,
    current.learned,
  );
  const globalSpellingPercent = formatPercent(
    current.total ? (current.practiced * 100) / current.total : 0,
    current.practiced,
  );

  return (
    <div className={styles.subviewStack}>
      <div className={styles.subviewHeader}>
        {!hideTitle && <h2>各词本进度</h2>}
        <p className={styles.muted}>
          当前词库按单词全局去重，与各词本独立进度分开展示。点击进入词表仅浏览，不会改变当前学习词本。
        </p>
      </div>

      <Card className={styles.stack}>
        <div className={styles.sectionHead}>
          <h3>全局去重学习进度</h3>
          <span className={styles.muted}>共 {formatCount(current.total)} 词</span>
        </div>
        {current.total === 0 ? (
          <p className={styles.muted}>当前词库暂无单词成员。</p>
        ) : (
          <>
            <div className={styles.progressBlock}>
              <div className={styles.progressHead}>
                <span>背诵进度 {globalRecallPercent}</span>
                <span className={styles.muted}>
                  已学 {formatCount(current.learned)} · 未学 {formatCount(current.unlearned)} · 熟练{' '}
                  {formatCount(current.recallMastered)}
                </span>
              </div>
              <ProgressBar value={current.learned} max={current.total} label="全局去重背诵进度" />
            </div>
            <div className={styles.progressBlock}>
              <div className={styles.progressHead}>
                <span>拼写进度 {globalSpellingPercent}</span>
                <span className={styles.muted}>
                  已拼写 {formatCount(current.practiced)} · 未拼写 {formatCount(current.unpracticed)}
                </span>
              </div>
              <ProgressBar value={current.practiced} max={current.total} label="全局去重拼写进度" />
              <p className={styles.muted}>
                拼写错误 {formatCount(current.spelling.incorrect)} · 拼写正确{' '}
                {formatCount(current.spelling.correct)} · 拼写熟练{' '}
                {formatCount(current.spelling.mastered)}
              </p>
            </div>
          </>
        )}
      </Card>

      <Card className={styles.stack}>
        <h3>单词本明细</h3>
        {wordbooks.length === 0 ? (
          <p className={styles.muted}>暂无单词本。</p>
        ) : (
          <div className={styles.bookList}>
            {wordbooks.map(book => {
              const recallProgress = formatPercent(
                book.total ? (book.learned * 100) / book.total : 0,
                book.learned,
              );
              const spellingProgress = formatPercent(
                book.total ? (book.practiced * 100) / book.total : 0,
                book.practiced,
              );
              return (
                <article key={book.id} className={styles.bookCard}>
                  <div className={styles.bookHead}>
                    <div className={styles.bookTitleGroup}>
                      <h4>{book.name}</h4>
                      <span className={styles.muted}>{formatCount(book.total)} 个当前成员</span>
                    </div>
                    <Link
                      to={bookPath(book.id)}
                      className={styles.bookLink}
                      aria-label={`进入「${book.name}」词表`}
                    >
                      查看词表
                      <Icon name="chevronRight" size={16} />
                    </Link>
                  </div>
                  {book.total === 0 ? (
                    <p className={styles.muted}>词本暂无单词。</p>
                  ) : (
                    <>
                      <div className={styles.progressBlock}>
                        <div className={styles.progressHead}>
                          <span>背诵进度 {recallProgress}</span>
                          <span className={styles.muted}>
                            已学 {formatCount(book.learned)} · 未学 {formatCount(book.unlearned)} · 熟练{' '}
                            {formatCount(book.recallMastered)}
                          </span>
                        </div>
                        <ProgressBar value={book.learned} max={book.total} label={`${book.name}背诵进度`} />
                      </div>
                      <div className={styles.progressBlock}>
                        <div className={styles.progressHead}>
                          <span>拼写进度 {spellingProgress}</span>
                          <span className={styles.muted}>
                            已拼写 {formatCount(book.practiced)} · 未拼写 {formatCount(book.unpracticed)}
                          </span>
                        </div>
                        <ProgressBar
                          value={book.practiced}
                          max={book.total}
                          label={`${book.name}拼写进度`}
                        />
                        <p className={styles.muted}>
                          错误 {formatCount(book.spelling.incorrect)} · 正确{' '}
                          {formatCount(book.spelling.correct)} · 熟练 {formatCount(book.spelling.mastered)}
                        </p>
                      </div>
                    </>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. 复习预测 (Forecast Subview)                                               */
/* -------------------------------------------------------------------------- */

const FORECAST_WINDOW_OPTIONS: ReadonlyArray<{ value: '7d' | '30d'; label: string }> = [
  { value: '7d', label: '未来 7 天' },
  { value: '30d', label: '未来 30 天' },
];

const FORECAST_MODE_OPTIONS: ReadonlyArray<{ value: ForecastMode; label: string }> = [
  { value: 'all', label: '合计' },
  { value: 'recall', label: '背诵' },
  { value: 'spelling', label: '拼写' },
];

export interface ForecastUiState {
  horizon: '7d' | '30d';
  mode: ForecastMode;
  selectedDay: StudyDate | null;
  showTable: boolean;
}

export function StatisticsForecastView({
  data,
  hideTitle = false,
  uiState,
  onUiStateChange,
}: {
  data: LearningStatisticsSnapshot;
  hideTitle?: boolean;
  uiState?: ForecastUiState;
  onUiStateChange?: (patch: Partial<ForecastUiState>) => void;
}) {
  const { forecast, readAt } = data;
  const { dueNow, overdue, laterToday, days } = forecast;
  const [localState, setLocalState] = useState<ForecastUiState>({
    horizon: '7d',
    mode: 'all',
    selectedDay: null,
    showTable: false,
  });
  const state = uiState ?? localState;
  const updateState = (patch: Partial<ForecastUiState>) => {
    if (onUiStateChange) onUiStateChange(patch);
    else setLocalState(prev => ({ ...prev, ...patch }));
  };
  const { horizon, mode, selectedDay, showTable } = state;

  const visibleDays = days.slice(0, horizon === '7d' ? 7 : 30);
  const activeDay = visibleDays.find(day => day.studyDate === selectedDay) ?? visibleDays[0];

  const chartRef = useRef<HTMLDivElement>(null);
  const [scrollCue, setScrollCue] = useState({ left: false, right: false, scrollable: false });

  const updateScrollCue = useCallback(() => {
    const node = chartRef.current;
    if (!node) return;
    const maxScroll = node.scrollWidth - node.clientWidth;
    setScrollCue({
      scrollable: maxScroll > 2,
      left: node.scrollLeft > 2,
      right: maxScroll - node.scrollLeft > 2,
    });
  }, []);

  useEffect(() => {
    updateScrollCue();
    const node = chartRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateScrollCue);
    observer.observe(node);
    return () => observer.disconnect();
  }, [horizon, mode, updateScrollCue]);

  const seriesValues = visibleDays.map(day => {
    if (mode === 'recall') return day.recall;
    if (mode === 'spelling') return day.spelling;
    return day.recall + day.spelling;
  });
  const peak = Math.max(1, ...seriesValues);
  const hasAnyFutureDue = seriesValues.some(value => value > 0);

  return (
    <div className={styles.subviewStack}>
      <div className={styles.subviewHeader}>
        {!hideTitle && <h2>复习预测</h2>}
        <p className={styles.muted}>
          基准时间：{formatDateTime(readAt)}。以当前词库成员已学/已拼写卡片排程计算；已到期包含逾期（到期学习日早于今天）。实际学习会改变预测结果，不受每日计划上限限制。
        </p>
      </div>

      <div className={styles.duePair}>
        <Card className={styles.stack}>
          <h3>背诵到期</h3>
          <MetricList
            values={[
              ['已到期', dueNow.recall],
              ['其中逾期', overdue.recall],
              ['今天稍后', laterToday.recall],
            ]}
          />
        </Card>
        <Card className={styles.stack}>
          <h3>拼写到期</h3>
          <MetricList
            values={[
              ['已到期', dueNow.spelling],
              ['其中逾期', overdue.spelling],
              ['今天稍后', laterToday.spelling],
            ]}
          />
        </Card>
      </div>

      <Card className={styles.stack}>
        <div className={styles.sectionHead}>
          <h3>未来复习压力分布</h3>
          <span className={styles.muted}>
            {horizon === '7d' ? '明日起 7 个学习日' : '明日起 30 个学习日'}
          </span>
        </div>

        <div className={styles.forecastControls}>
          <SegmentedControl
            aria-label="预测时间范围"
            options={FORECAST_WINDOW_OPTIONS}
            value={horizon}
            onChange={value => updateState({ horizon: value })}
          />
          <SegmentedControl
            aria-label="预测模式"
            options={FORECAST_MODE_OPTIONS}
            value={mode}
            onChange={value => updateState({ mode: value })}
          />
        </div>

        {mode === 'all' && (
          <div className={styles.legendRow} aria-hidden="true">
            <span className={styles.legendItem}>
              <i className={styles.legendRecall} />
              背诵
            </span>
            <span className={styles.legendItem}>
              <i className={styles.legendSpelling} />
              拼写
            </span>
          </div>
        )}

        <div
          className={styles.chartFrame}
          data-fade-left={scrollCue.left || undefined}
          data-fade-right={scrollCue.right || undefined}
        >
          <div
            className={[
              styles.chart,
              horizon === '7d' ? styles.chartCompact : styles.chartWide,
            ].join(' ')}
            ref={chartRef}
            onScroll={updateScrollCue}
            role="group"
            aria-label="未来待复习柱状图"
          >
            {visibleDays.map((day, index) => {
              const totalValue = seriesValues[index];
              const isSelected = activeDay?.studyDate === day.studyDate;
              const barHeight = totalValue > 0 ? Math.max(6, Math.round((84 * totalValue) / peak)) : 2;
              const recallHeight =
                mode === 'all' && totalValue > 0
                  ? Math.round((barHeight * day.recall) / totalValue)
                  : mode === 'recall'
                    ? barHeight
                    : 0;
              const spellingHeight =
                mode === 'all' && totalValue > 0
                  ? Math.max(0, barHeight - recallHeight)
                  : mode === 'spelling'
                    ? barHeight
                    : 0;

              return (
                <button
                  key={day.studyDate}
                  type="button"
                  className={styles.barButton}
                  aria-pressed={isSelected}
                  aria-label={`${day.studyDate} 预计到期 背诵 ${day.recall} 词 拼写 ${day.spelling} 词`}
                  onClick={() => updateState({ selectedDay: day.studyDate })}
                >
                  <span className={styles.barCap}>{formatCompactCount(totalValue)}</span>
                  <span className={styles.barTrack} aria-hidden="true">
                    {totalValue === 0 ? (
                      <span className={`${styles.barFill} ${styles.barZero}`} style={{ height: '2px' }} />
                    ) : mode === 'all' ? (
                      <span className={styles.barStack} style={{ height: `${barHeight}px` }}>
                        {spellingHeight > 0 && (
                          <span
                            className={styles.barSpellingSegment}
                            style={{ height: `${spellingHeight}px` }}
                          />
                        )}
                        {recallHeight > 0 && (
                          <span
                            className={styles.barRecallSegment}
                            style={{ height: `${recallHeight}px` }}
                          />
                        )}
                      </span>
                    ) : (
                      <span
                        className={[
                          styles.barFill,
                          mode === 'spelling' ? styles.barSpellingFill : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        style={{ height: `${barHeight}px` }}
                      />
                    )}
                  </span>
                  <span className={styles.barDate}>{formatShortStudyDate(day.studyDate)}</span>
                </button>
              );
            })}
          </div>
        </div>

        {(scrollCue.scrollable || horizon === '30d') && (
          <p className={styles.scrollHint}>
            左右滑动查看未来 {horizon === '7d' ? 7 : 30} 天分布，点击日期查看具体预测数量
          </p>
        )}

        {!hasAnyFutureDue && (
          <p className={styles.muted}>
            未来 {horizon === '7d' ? 7 : 30} 天暂无预计到期任务。
          </p>
        )}

        {activeDay && (
          <div className={styles.selectedDayCard} aria-live="polite">
            <div className={styles.selectedDayHead}>
              <strong>{activeDay.studyDate}</strong>
              <span className={styles.muted}>
                合计预计 {formatCount(activeDay.recall + activeDay.spelling)} 词
              </span>
            </div>
            <p className={styles.selectedDaySummary}>
              背诵预计到期 {formatCount(activeDay.recall)} 词 · 拼写预计到期{' '}
              {formatCount(activeDay.spelling)} 词
            </p>
          </div>
        )}

        <div className={styles.exactDataSection}>
          <Button
            variant="secondary"
            compact
            aria-expanded={showTable}
            onClick={() => updateState({ showTable: !showTable })}
          >
            {showTable
              ? '收起精确逐日预测表'
              : `查看精确逐日预测表（${horizon === '7d' ? '前 7 天' : '完整 30 天'}）`}
          </Button>
          {showTable && (
            <StatisticsTrend
              label="每日待复习预测"
              columns={[{ label: '背诵' }, { label: '拼写' }]}
              rows={visibleDays.map(day => ({
                studyDate: day.studyDate,
                values: [day.recall, day.spelling],
              }))}
            />
          )}
        </div>
      </Card>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. 累计学习历史 (Cumulative History Subview)                                  */
/* -------------------------------------------------------------------------- */

export function StatisticsHistoryView({
  data,
  hideTitle = false,
}: {
  data: LearningStatisticsSnapshot;
  hideTitle?: boolean;
}) {
  const { current, history, lifetime, streak, studyDate } = data;
  const allTimeAllocatableRecall =
    history.range === 'all'
      ? formatDurationStatus(
          history.time.recallMs,
          history.recall.scoredCount,
          history.time.recallScoresWithoutDailyTime,
        )
      : null;

  return (
    <div className={styles.subviewStack}>
      <div className={styles.subviewHeader}>
        {!hideTitle && <h2>累计学习历史</h2>}
        <p className={styles.muted}>当前学习日 {studyDate}</p>
      </div>

      <Card className={styles.scopeNotice}>
        <h3>统计口径区分</h3>
        <ul className={styles.scopeList}>
          <li>
            <strong>累计历史</strong>：保留全部存留评分，包括已移出单词、已删除词本和已重置背诵卡的历史记录，不受上方时间范围切换影响。
          </li>
          <li>
            <strong>当前词本成员</strong>：仅统计现存单词本中的去重成员当前状态（共{' '}
            {formatCount(current.total)} 词，已学 {formatCount(current.learned)} · 已拼写{' '}
            {formatCount(current.practiced)}），详见「各词本进度」。
          </li>
          <li>
            <strong>所选时间范围</strong>：当前顶部选择为「{RANGE_LABELS[history.range]}」（
            {history.from} 至 {history.through}），详见「统计总览」与「详细记录」。
          </li>
        </ul>
      </Card>

      <Card className={styles.stack}>
        <h3>连续学习</h3>
        <MetricList
          values={[
            ['当前连续学习', `${formatCount(streak.current)} 天`],
            ['最长连续学习', `${formatCount(streak.longest)} 天`],
            ['累计有效学习日', `${formatCount(streak.activeDays)} 天`],
            ['最后有效学习日', streak.lastStudyDate ?? '暂无'],
          ]}
        />
        <p className={styles.muted}>
          每天至少完成一次背诵或拼写有效评分计为一个学习日；今日巩固独立统计，不计入连续学习天数。
        </p>
      </Card>

      <Card className={styles.stack}>
        <h3>累计背诵历史</h3>
        <MetricList
          values={[
            ['累计已学去重词数', lifetime.recall.uniqueWordCount],
            ['累计新学词数', lifetime.recall.newWordCount],
            ['累计复习词数', lifetime.recall.reviewedWordCount],
            ['累计评分次数', lifetime.recall.scoredCount],
            ['累计复习次数', lifetime.recall.reviewCount],
            ['累计提前复习词数', lifetime.recall.earlyReviewedWordCount],
            ['累计提前复习次数', lifetime.recall.earlyReviewCount],
          ]}
        />
        <h4>累计背诵评分分布</h4>
        <RatingBars items={recallRatingItems(lifetime.recall.ratings)} total={lifetime.recall.scoredCount} />
      </Card>

      <Card className={styles.stack}>
        <h3>累计拼写历史</h3>
        <MetricList
          values={[
            ['累计拼写去重词数', lifetime.spelling.uniqueWordCount],
            ['累计拼写次数', lifetime.spelling.scoredCount],
            ['累计拼对次数', lifetime.spelling.correctCount],
            [
              '累计正确率',
              formatAccuracyWithSample(
                lifetime.spelling.accuracy,
                lifetime.spelling.correctCount,
                lifetime.spelling.scoredCount,
              ),
            ],
          ]}
        />
        <h4>累计拼写评分分布</h4>
        <RatingBars
          items={spellingRatingItems(lifetime.spelling.ratings)}
          total={lifetime.spelling.scoredCount}
        />
      </Card>

      <Card className={styles.stack}>
        <h3>历史时长与未归属说明</h3>
        <MetricList
          values={[
            ['累计逐题拼写有效时长', formatDuration(lifetime.spelling.activeDurationMs)],
            ...(allTimeAllocatableRecall !== null
              ? [['全部时间可按日归属背诵时长', allTimeAllocatableRecall] as const]
              : []),
            ['未按日归属背诵会话时长', formatDuration(lifetime.unallocatedRecallMs)],
            ['未按日归属拼写会话时长', formatDuration(lifetime.unallocatedSpellingMs)],
          ]}
        />
        <p className={styles.muted}>
          背诵跨日会话、记录不完整的历史会话，以及旧版拼写仅有会话累计时长时计入「未按日归属」项，不伪造或估算到具体学习日。
          {history.range !== 'all' &&
            ' 如需查看全库可按日归属的背诵时长及缺失时长评分次数，可在顶部切换时间范围为「全部」。'}
        </p>
        {history.range === 'all' && (
          <p className={styles.muted}>
            全库缺少可按日归属时长的评分：背诵 {formatCount(history.time.recallScoresWithoutDailyTime)}{' '}
            次，拼写 {formatCount(history.time.spellingScoresWithoutDailyTime)} 次。
          </p>
        )}
      </Card>
    </div>
  );
}

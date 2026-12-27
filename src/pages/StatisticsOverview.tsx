import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { formatCount, formatDuration } from '../components/format';
import { Icon } from '../components/Icon';
import { SegmentedControl } from '../components/SegmentedControl';
import type { LearningStatisticsSnapshot } from '../services/learning-statistics';
import type { StudyDate } from '../types';
import {
  buildDateWindow,
  dayMetricSummary,
  formatAccuracyWithSample,
  formatCompactCount,
  formatShortStudyDate,
  isRangeEmpty,
  METRIC_OPTIONS,
  RANGE_LABELS,
  rangeDurationStatus,
  summarizeConsolidationAdditive,
  VIEW_TITLES,
  WINDOW_DAYS,
  type RecordsTab,
  type StatisticsMetric,
  type StatisticsView,
} from './statistics-utils';
import styles from './StatisticsPage.module.css';

export type TrendPosition = { windowKey: string; width: number; left: number };

export interface StatisticsOverviewProps {
  trendPosition?: RefObject<TrendPosition | null>;
  data: LearningStatisticsSnapshot;
  metric: StatisticsMetric;
  onMetricChange: (metric: StatisticsMetric) => void;
  selectedDate: StudyDate | null;
  onSelectDate: (date: StudyDate) => void;
  pageOffset: number;
  onPageOffsetChange: (offset: number) => void;
  activeView: StatisticsView | null;
  isWide: boolean;
  onOpenView: (view: StatisticsView, options?: { tab?: RecordsTab; date?: StudyDate }) => void;
  onExportRecords?: () => void;
}

export function StatisticsOverview({
  trendPosition,
  data,
  metric,
  onMetricChange,
  selectedDate,
  onSelectDate,
  pageOffset,
  onPageOffsetChange,
  activeView,
  isWide,
  onOpenView,
  onExportRecords,
}: StatisticsOverviewProps) {
  const { current, forecast, history, streak, wordbooks } = data;
  const { recall, spelling } = history;
  const windowData = buildDateWindow(history, pageOffset, WINDOW_DAYS);
  const summaries = windowData.days.map(dayMetricSummary);
  const selected =
    summaries.find(day => day.studyDate === selectedDate) ?? summaries[summaries.length - 1];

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

  const windowKey = `${windowData.start}/${windowData.end}/${selected.studyDate}`;
  useLayoutEffect(() => {
    const node = chartRef.current;
    if (!node) return;
    let width = node.clientWidth;
    function revealSelection(chart: HTMLDivElement) {
      if (!chart.clientWidth || chart.scrollWidth <= chart.clientWidth) return;
      const bar = chart.querySelector('button[aria-pressed="true"]');
      if (!bar) return;
      const left = chart.getBoundingClientRect().left + chart.clientLeft;
      const right = left + chart.clientWidth;
      const bounds = bar.getBoundingClientRect();
      if (bounds.left < left || bounds.right > right) {
        chart.scrollLeft += (bounds.left + bounds.right - left - right) / 2;
      }
    }
    const saved = trendPosition?.current;
    if (saved?.windowKey === windowKey && saved.width === width) {
      if (node.scrollLeft !== saved.left) node.scrollLeft = saved.left;
    } else {
      revealSelection(node);
    }
    updateScrollCue();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      if (width === node.clientWidth) return;
      width = node.clientWidth;
      revealSelection(node);
      updateScrollCue();
    });
    observer?.observe(node);
    return () => {
      observer?.disconnect();
      if (trendPosition) trendPosition.current = { windowKey, width, left: node.scrollLeft };
    };
  }, [windowKey, trendPosition, updateScrollCue]);

  const points = summaries.map(day => {
    switch (metric) {
      case 'new':
        return day.newWords;
      case 'review':
        return day.reviewedWords;
      case 'spelling':
        return day.spellingWords;
      case 'time':
        return day.durationMs;
    }
  });
  const peak = Math.max(1, ...points.map(value => value ?? 0));
  const metricLabel = METRIC_OPTIONS.find(option => option.value === metric)?.label ?? '新学';
  const hasUnknownTimeInWindow = summaries.some(day => day.durationMs === null);
  const hasPartialTimeInWindow = summaries.some(day => day.durationMs !== null && day.missingTotal > 0);
  const emptyRange = isRangeEmpty(history);

  const consolidationTotals = summarizeConsolidationAdditive(history.days);
  const dueNowTotal = forecast.dueNow.recall + forecast.dueNow.spelling;
  const laterTodayTotal = forecast.laterToday.recall + forecast.laterToday.spelling;

  const entries: Array<{
    id: StatisticsView;
    title: string;
    summary: string;
    detail: string;
  }> = [
    {
      id: 'records',
      title: VIEW_TITLES.records,
      summary: `背诵 ${formatCount(recall.scoredCount)} · 拼写 ${formatCount(spelling.scoredCount)} · 巩固 ${formatCount(consolidationTotals.scoredCount)}`,
      detail: '区间去重明细、评分分布、拼写正确率与逐日记录',
    },
    {
      id: 'books',
      title: VIEW_TITLES.books,
      summary: `共 ${formatCount(wordbooks.length)} 本 · ${formatCount(current.total)} 词`,
      detail: '全局去重进度与各词本背诵、拼写状态',
    },
    {
      id: 'forecast',
      title: VIEW_TITLES.forecast,
      summary: `已到期 ${formatCount(dueNowTotal)} · 稍后 ${formatCount(laterTodayTotal)}`,
      detail: '背诵与拼写到期统计及未来 7 / 30 天预测',
    },
    {
      id: 'history',
      title: VIEW_TITLES.history,
      summary: `连续 ${formatCount(streak.current)} 天 · 最长 ${formatCount(streak.longest)} 天`,
      detail: '累计背诵、拼写、连续天数与历史时长说明',
    },
  ];

  return (
    <div className={styles.overviewColumn}>
      <section className={styles.summaryCard} aria-label="区间摘要">
        <div className={styles.rangeMeta}>
          <span className={styles.rangeCaption}>
            {RANGE_LABELS[history.range]} · {history.from} 至 {history.through}
          </span>
          <span className={styles.streakBadge}>连续学习 {formatCount(streak.current)} 天</span>
        </div>
        <dl className={styles.summaryGrid}>
          <div className={styles.summaryItem}>
            <dt>新学</dt>
            <dd>{formatCount(recall.newWordCount)} 词</dd>
          </div>
          <div className={styles.summaryItem}>
            <dt>复习</dt>
            <dd>{formatCount(recall.reviewedWordCount)} 词</dd>
          </div>
          <div className={styles.summaryItem}>
            <dt>拼写</dt>
            <dd>{formatCount(spelling.uniqueWordCount)} 词</dd>
          </div>
          <div className={styles.summaryItem}>
            <dt>有效时长</dt>
            <dd>{rangeDurationStatus(history)}</dd>
          </div>
        </dl>
        <p className={styles.summaryFootnote}>
          以上词数为所选区间按单词去重结果（复习含提前复习）；连续学习以每日背诵或拼写有效评分计。
        </p>
        {emptyRange && (
          <p role="status" className={styles.emptyBanner}>
            所选范围暂无学习记录
          </p>
        )}
      </section>

      <Card className={styles.trendCard}>
        <section className={styles.stack} aria-label="学习趋势">
          <div className={styles.sectionHead}>
            <h2>学习趋势</h2>
            <span className={styles.muted}>按学习日去重</span>
          </div>

          <SegmentedControl
            aria-label="趋势指标"
            options={METRIC_OPTIONS}
            value={metric}
            onChange={onMetricChange}
          />

          {windowData.needsPagination && (
            <div className={styles.pagination} role="group" aria-label="趋势日期翻页">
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
                <span className={styles.pageCounter}>
                  （第 {windowData.pageIndex}/{windowData.totalPages} 段）
                </span>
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

          <div
            className={styles.chartFrame}
            data-fade-left={scrollCue.left || undefined}
            data-fade-right={scrollCue.right || undefined}
          >
            <div
              className={[
                styles.chart,
                windowData.days.length <= 7 ? styles.chartCompact : styles.chartWide,
              ].join(' ')}
              ref={chartRef}
              onScroll={updateScrollCue}
            >
              {summaries.map((day, index) => {
                const value = points[index];
                const isSelected = selected.studyDate === day.studyDate;
                const isUnknown = metric === 'time' && value === null;
                const accessibleValue = metric === 'time' ? day.durationText : `${value} 词`;
                const capText =
                  metric === 'time' ? day.compactDuration : formatCompactCount(value ?? 0);
                const barHeight = isUnknown
                  ? 18
                  : value && value > 0
                    ? Math.max(6, Math.round((84 * value) / peak))
                    : 2;
                return (
                  <button
                    key={day.studyDate}
                    type="button"
                    className={styles.barButton}
                    aria-pressed={isSelected}
                    aria-label={`${day.studyDate} ${metricLabel} ${accessibleValue}`}
                    onClick={() => onSelectDate(day.studyDate)}
                  >
                    <span className={styles.barCap}>{capText}</span>
                    <span className={styles.barTrack} aria-hidden="true">
                      <span
                        className={[
                          styles.barFill,
                          isUnknown ? styles.barUnknown : '',
                          value === 0 ? styles.barZero : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        style={{ height: `${barHeight}px` }}
                      />
                    </span>
                    <span className={styles.barDate}>{formatShortStudyDate(day.studyDate)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {(scrollCue.scrollable || windowData.days.length > 7) && (
            <p className={styles.scrollHint}>
              左右滑动查看本段 {windowData.days.length} 天，点击日期查看当日详情
            </p>
          )}

          {metric === 'time' && (hasUnknownTimeInWindow || hasPartialTimeInWindow) && (
            <p className={styles.muted}>
              {hasUnknownTimeInWindow && '「未知」表示当天有评分但缺少可按日归属时长，不等同于 0 秒。'}
              {hasPartialTimeInWindow && '带「+」表示当天仅部分评分有可按日归属时长。'}
            </p>
          )}

          <div className={styles.selectedDayCard} aria-live="polite">
            <div className={styles.selectedDayHead}>
              <strong>{selected.studyDate}</strong>
              <button
                type="button"
                className={styles.inlineLink}
                onClick={() =>
                  onOpenView('records', {
                    tab:
                      selected.consolidation.scoredCount > 0 &&
                      selected.recallScores === 0 &&
                      selected.spellingScores === 0
                        ? 'consolidation'
                        : metric === 'spelling'
                          ? 'spelling'
                          : 'recall',
                    date: selected.studyDate,
                  })
                }
              >
                查看详细记录
                <Icon name="chevronRight" size={16} />
              </button>
            </div>
            <p className={styles.selectedDaySummary}>
              新学 {formatCount(selected.newWords)} 词 · 复习 {formatCount(selected.reviewedWords)} 词 · 拼写{' '}
              {formatCount(selected.spellingWords)} 词 · 时长 {selected.durationText}
            </p>
            <dl className={styles.selectedDayGrid}>
              <div>
                <dt>背诵</dt>
                <dd>
                  新学 {formatCount(selected.newWords)} · 复习 {formatCount(selected.reviewedWords)}
                  {selected.recallScores > 0 ? `（${formatCount(selected.recallScores)} 次评分）` : ''}
                </dd>
              </div>
              <div>
                <dt>拼写</dt>
                <dd>
                  {selected.spellingScores > 0
                    ? `${formatCount(selected.spellingWords)} 词 · ${formatAccuracyWithSample(
                        selected.spellingAccuracy,
                        selected.spellingCorrect,
                        selected.spellingScores,
                      )}`
                    : '0 词 · 暂无数据'}
                </dd>
              </div>
              <div>
                <dt>今日巩固</dt>
                <dd>
                  {selected.consolidation.scoredCount > 0
                    ? `${formatCount(selected.consolidation.uniqueWordCount)} 词 · ${formatCount(
                        selected.consolidation.scoredCount,
                      )} 次 · ${formatCount(selected.consolidation.roundCount)} 轮 · ${formatDuration(
                        selected.consolidation.activeDurationMs,
                      )}`
                    : '无记录'}
                </dd>
              </div>
              <div>
                <dt>有效时长</dt>
                <dd>
                  背诵 {selected.recallDurationText} · 拼写 {selected.spellingDurationText}
                </dd>
              </div>
            </dl>
          </div>
        </section>
      </Card>

      <nav className={styles.entryList} aria-label="统计详情分类">
        {entries.map(entry => {
          const isCurrent = isWide && activeView === entry.id;
          return (
            <button
              key={entry.id}
              type="button"
              className={styles.entryRow}
              aria-current={isCurrent ? 'page' : undefined}
              onClick={() => onOpenView(entry.id)}
            >
              <span className={styles.entryMain}>
                <span className={styles.entryTitle}>{entry.title}</span>
                <span className={styles.entryDetail}>{entry.detail}</span>
              </span>
              <span className={styles.entryTrailing}>
                <span className={styles.entrySummary}>{entry.summary}</span>
                <Icon name="chevronRight" size={18} />
              </span>
            </button>
          );
        })}
        {onExportRecords && (
          <button
            type="button"
            className={styles.entryRow}
            onClick={onExportRecords}
          >
            <span className={styles.entryMain}>
              <span className={styles.entryTitle}>导出学习记录</span>
              <span className={styles.entryDetail}>
                导出背诵、拼写与今日巩固记录（CSV / JSON，仅供查看或归档）
              </span>
            </span>
            <span className={styles.entryTrailing}>
              <Icon name="download" size={18} />
            </span>
          </button>
        )}
      </nav>
    </div>
  );
}

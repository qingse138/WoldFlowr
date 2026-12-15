import { formatCount, formatDuration } from '../components/format';
import { addStudyDays } from '../lib/study-day';
import type { LearningStatisticsSnapshot, StatisticsRange } from '../services/learning-statistics';
import type { RecallRating, SpellingRating, StudyDate } from '../types';

export type StatisticsView = 'records' | 'books' | 'forecast' | 'history';
export type StatisticsMetric = 'new' | 'review' | 'spelling' | 'time';
export type RecordsTab = 'recall' | 'spelling' | 'consolidation';
export type ForecastMode = 'all' | 'recall' | 'spelling';

export const WINDOW_DAYS = 14;

export const RANGE_LABELS: Record<StatisticsRange, string> = {
  '7d': '最近 7 天',
  '30d': '最近 30 天',
  '90d': '最近 90 天',
  all: '全部时间',
};

export const RANGE_OPTIONS: ReadonlyArray<{ value: StatisticsRange; label: string }> = [
  { value: '7d', label: '7天' },
  { value: '30d', label: '30天' },
  { value: '90d', label: '90天' },
  { value: 'all', label: '全部' },
];

export const VIEW_TITLES: Record<StatisticsView, string> = {
  records: '详细记录',
  books: '各词本进度',
  forecast: '复习预测',
  history: '累计学习历史',
};

export const METRIC_OPTIONS: ReadonlyArray<{ value: StatisticsMetric; label: string }> = [
  { value: 'new', label: '新学' },
  { value: 'review', label: '复习' },
  { value: 'spelling', label: '拼写' },
  { value: 'time', label: '时长' },
];

export const RECORDS_TAB_OPTIONS: ReadonlyArray<{ value: RecordsTab; label: string }> = [
  { value: 'recall', label: '背诵' },
  { value: 'spelling', label: '拼写' },
  { value: 'consolidation', label: '今日巩固' },
];

export const RECALL_RATINGS: readonly RecallRating[] = ['Again', 'Hard', 'Good', 'Easy'];
export const SPELLING_RATINGS: readonly SpellingRating[] = ['Again', 'Hard', 'Good'];

const percentFormatter = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });

export function parseStatisticsRange(value: string | null): StatisticsRange {
  return value && Object.hasOwn(RANGE_LABELS, value) ? (value as StatisticsRange) : '7d';
}

export function parseStatisticsView(value: string | null): StatisticsView | null {
  return value && Object.hasOwn(VIEW_TITLES, value) ? (value as StatisticsView) : null;
}

export function parseStatisticsMetric(value: string | null): StatisticsMetric {
  if (value === 'new' || value === 'review' || value === 'spelling' || value === 'time') return value;
  return 'new';
}

export function parseRecordsTab(value: string | null): RecordsTab {
  if (value === 'recall' || value === 'spelling' || value === 'consolidation') return value;
  return 'recall';
}

export function parseStudyDateParam(value: string | null): StudyDate | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [y, m, d] = value.split('-').map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() + 1 !== m ||
    check.getUTCDate() !== d
  ) {
    return null;
  }
  return value as StudyDate;
}

export function resolveSelectedDate(
  from: StudyDate,
  through: StudyDate,
  date: StudyDate | null,
): StudyDate {
  if (date && date >= from && date <= through) return date;
  return through;
}

export function formatAccuracyWithSample(
  accuracy: number | null,
  correctCount: number,
  scoredCount: number,
): string {
  if (accuracy === null || scoredCount === 0) return '暂无数据';
  return `${percentFormatter.format(accuracy)}（${formatCount(correctCount)}/${formatCount(scoredCount)} 次）`;
}

export function dailyDuration(knownMs: number, count: number, missing: number): number | null {
  return count > 0 && count === missing ? null : knownMs;
}

export function formatDurationStatus(knownMs: number, count: number, missing: number): string {
  const duration = dailyDuration(knownMs, count, missing);
  if (duration === null) return '未知';
  return (missing > 0 ? '已知 ' : '') + formatDuration(duration);
}

/** Compact single-line duration label for chart bar caps so narrow columns never wrap awkwardly. */
export function formatCompactDuration(knownMs: number, count: number, missing: number): string {
  const duration = dailyDuration(knownMs, count, missing);
  if (duration === null) return '未知';
  const safeMs = Math.max(0, Math.floor(duration));
  const suffix = missing > 0 ? '+' : '';
  if (safeMs === 0) return `0秒${suffix}`;
  const totalSeconds = Math.max(1, Math.round(safeMs / 1000));
  if (totalSeconds < 60) return `${totalSeconds}秒${suffix}`;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (hours > 0) return minutes > 0 ? `${hours}时${minutes}分${suffix}` : `${hours}时${suffix}`;
  return `${minutes}分${suffix}`;
}

export function formatCompactCount(count: number): string {
  if (count >= 10_000) {
    return `${(count / 10_000).toFixed(1).replace(/\.0$/, '')}万`;
  }
  return formatCount(count);
}

export function formatShortStudyDate(studyDate: StudyDate): string {
  return studyDate.slice(5).replace('-', '/');
}

export function countInclusiveStudyDays(from: StudyDate, through: StudyDate): number {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = through.split('-').map(Number);
  const diff = Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000);
  return Math.max(1, diff + 1);
}

export function offsetForStudyDate(
  from: StudyDate,
  through: StudyDate,
  date: StudyDate | null,
  windowSize = WINDOW_DAYS,
): number {
  if (!date || date > through || date < from) return 0;
  const daysFromEnd = countInclusiveStudyDays(date, through) - 1;
  return Math.floor(daysFromEnd / windowSize) * windowSize;
}

export type HistoryDay = LearningStatisticsSnapshot['history']['days'][number];
export interface WindowDay {
  studyDate: StudyDate;
  data: HistoryDay | undefined;
}

export interface DateWindow {
  start: StudyDate;
  end: StudyDate;
  days: WindowDay[];
  totalDays: number;
  pageIndex: number;
  totalPages: number;
  hasEarlier: boolean;
  hasNewer: boolean;
  needsPagination: boolean;
}

export function buildDateWindow(
  history: LearningStatisticsSnapshot['history'],
  offset: number,
  windowSize = WINDOW_DAYS,
): DateWindow {
  const { days, from, through } = history;
  const totalDays = countInclusiveStudyDays(from, through);
  const needsPagination = totalDays > windowSize;
  const safeOffset = needsPagination ? Math.max(0, Math.min(offset, Math.max(0, totalDays - 1))) : 0;
  const pageEnd = addStudyDays(through, -safeOffset);
  const end = pageEnd < from ? from : pageEnd;
  const earliest = addStudyDays(end, 1 - windowSize);
  const start = earliest < from ? from : earliest;
  const byDate = new Map(days.map(row => [row.studyDate, row]));
  const shown: WindowDay[] = [];
  for (let date = start; date < end; date = addStudyDays(date, 1)) {
    shown.push({ studyDate: date, data: byDate.get(date) });
  }
  shown.push({ studyDate: end, data: byDate.get(end) });
  const totalPages = Math.max(1, Math.ceil(totalDays / windowSize));
  const pageIndex = Math.min(totalPages, Math.floor(safeOffset / windowSize) + 1);
  return {
    start,
    end,
    days: shown,
    totalDays,
    pageIndex,
    totalPages,
    hasEarlier: start > from,
    hasNewer: safeOffset > 0,
    needsPagination,
  };
}

export function dayMetricSummary(day: WindowDay) {
  const data = day.data;
  const newWords = data?.recall.newWordCount ?? 0;
  const reviewedWords = data?.recall.reviewedWordCount ?? 0;
  const recallScores = data?.recall.scoredCount ?? 0;
  const spellingWords = data?.spelling.uniqueWordCount ?? 0;
  const spellingScores = data?.spelling.scoredCount ?? 0;
  const spellingCorrect = data?.spelling.correctCount ?? 0;
  const spellingAccuracy = data?.spelling.accuracy ?? null;
  const missingRecall = data?.recallScoresWithoutDailyTime ?? 0;
  const missingSpelling = data?.spellingScoresWithoutDailyTime ?? 0;
  const missingTotal = missingRecall + missingSpelling;
  const totalScores = recallScores + spellingScores;
  const recallMs = data?.recallActiveMs ?? 0;
  const spellingMs = data?.spelling.activeDurationMs ?? 0;
  const totalMs = recallMs + spellingMs;
  const durationMs = dailyDuration(totalMs, totalScores, missingTotal);
  const recallDurationMs = dailyDuration(recallMs, recallScores, missingRecall);
  const spellingDurationMs = dailyDuration(spellingMs, spellingScores, missingSpelling);
  const consolidation = data?.consolidation;
  return {
    studyDate: day.studyDate,
    newWords,
    reviewedWords,
    recallScores,
    spellingWords,
    spellingScores,
    spellingCorrect,
    spellingAccuracy,
    missingRecall,
    missingSpelling,
    missingTotal,
    totalScores,
    durationMs,
    recallDurationMs,
    spellingDurationMs,
    durationText: formatDurationStatus(totalMs, totalScores, missingTotal),
    compactDuration: formatCompactDuration(totalMs, totalScores, missingTotal),
    recallDurationText: formatDurationStatus(recallMs, recallScores, missingRecall),
    spellingDurationText: formatDurationStatus(spellingMs, spellingScores, missingSpelling),
    consolidation: {
      scoredCount: consolidation?.scoredCount ?? 0,
      uniqueWordCount: consolidation?.uniqueWordCount ?? 0,
      roundCount: consolidation?.roundCount ?? 0,
      activeDurationMs: consolidation?.activeDurationMs ?? 0,
      ratings: consolidation?.ratings ?? { Again: 0, Hard: 0, Good: 0, Easy: 0 },
    },
  };
}

export function rangeDurationStatus(history: LearningStatisticsSnapshot['history']): string {
  const { recall, spelling, time } = history;
  const missing = time.recallScoresWithoutDailyTime + time.spellingScoresWithoutDailyTime;
  return formatDurationStatus(time.recallMs + time.spellingMs, recall.scoredCount + spelling.scoredCount, missing);
}

/**
 * Aggregates ONLY strictly additive consolidation fields across the selected range.
 * Never sums daily uniqueWordCount or daily roundCount because words and rounds can span days.
 */
export function summarizeConsolidationAdditive(days: readonly HistoryDay[]) {
  const ratings: Record<RecallRating, number> = { Again: 0, Hard: 0, Good: 0, Easy: 0 };
  let activeDays = 0;
  let scoredCount = 0;
  let activeDurationMs = 0;
  for (const day of days) {
    const c = day.consolidation;
    if (c.scoredCount > 0) activeDays++;
    scoredCount += c.scoredCount;
    activeDurationMs += c.activeDurationMs;
    for (const r of RECALL_RATINGS) ratings[r] += c.ratings[r];
  }
  return { activeDays, scoredCount, activeDurationMs, ratings };
}

export function isRangeEmpty(history: LearningStatisticsSnapshot['history']): boolean {
  return (
    history.recall.scoredCount === 0 &&
    history.spelling.scoredCount === 0 &&
    history.days.every(day => day.consolidation.scoredCount === 0)
  );
}

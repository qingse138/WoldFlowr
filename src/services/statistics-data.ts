import type { WordFlowDatabase } from '../db/database';
import { addStudyDays, studyDateAt } from '../lib/study-day';
import type { StudyDate } from '../types';
import { createConsolidationService } from './consolidation-sessions';
import { readDataGeneration } from './data-generation';
import { readAppSettings } from './settings';
import { emptyHistoryDay, learningStreak, readStudyHistory } from './statistics-history';
import { readMemberProgress } from './statistics-progress';

const rangeLengths = { '7d': 7, '30d': 30, '90d': 90 } as const;
export type StatisticsRange = keyof typeof rangeLengths | 'all';

export function readStatisticsSnapshot(database: WordFlowDatabase, range: StatisticsRange, clock: () => Date) {
  return database.transaction('r!', [database.runtimeState, database.settings, database.wordbooks, database.wordbookMembers,
    database.recallCards, database.spellingCards, database.recallReviews, database.spellingReviews, database.learningSessions,
    database.consolidationRatings], async () => {
    const [generation, settings] = await Promise.all([readDataGeneration(database), readAppSettings(database)]);
    const at = clock();
    const boundary = settings.dayBoundaryMinutes;
    const studyDate = studyDateAt(at, boundary);
    const length = range === 'all' ? null : rangeLengths[range];
    const rangeDays = length === null ? [] : Array.from({ length }, (_, index) => addStudyDays(studyDate, index + 1 - length));
    const start = rangeDays[0];
    const { getConsolidationDailyStats } = createConsolidationService(database, clock);
    const [progress, history, consolidationDays] = await Promise.all([
      readMemberProgress(database, at, studyDate, boundary),
      readStudyHistory(database, start, studyDate),
      getConsolidationDailyStats(start ?? '0000-01-01', range === 'all' ? '9999-12-31' : studyDate),
    ]);

    const consolidation = new Map(consolidationDays.map(day => [day.studyDate, day]));
    const historyDays = new Map(history.days.map(day => [day.studyDate, day]));
    const dates = range === 'all'
      ? [...new Set([studyDate, ...history.dates, ...consolidation.keys()])].sort()
      : rangeDays;
    const days = dates.map(date => ({ ...(historyDays.get(date) ?? emptyHistoryDay(date)),
      consolidation: consolidation.get(date) ?? emptyConsolidationDay(date) }));
    const time = days.reduce((total, row) => {
      total.recallMs += row.recallActiveMs;
      total.spellingMs += row.spelling.activeDurationMs;
      total.recallScoresWithoutDailyTime += row.recallScoresWithoutDailyTime;
      total.spellingScoresWithoutDailyTime += row.spellingScoresWithoutDailyTime;
      return total;
    }, { recallMs: 0, spellingMs: 0, recallScoresWithoutDailyTime: 0, spellingScoresWithoutDailyTime: 0 });

    return {
      generation, studyDate, readAt: +at, ...progress,
      lifetime: { ...history.lifetime, unallocatedRecallMs: history.unallocatedRecallMs, unallocatedSpellingMs: history.unallocatedSpellingMs },
      streak: learningStreak(history.dates, studyDate),
      history: { range, from: dates[0], through: dates[dates.length - 1], days, ...history.selected, time },
    };
  });
}

function emptyConsolidationDay(studyDate: StudyDate) {
  return { studyDate, scoredCount: 0, uniqueWordCount: 0, roundCount: 0, activeDurationMs: 0,
    ratings: { Again: 0, Hard: 0, Good: 0, Easy: 0 } };
}

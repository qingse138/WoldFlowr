import { liveQuery } from 'dexie';
import { db } from '../db/instance';
import { now } from '../lib/clock';
import { readStatisticsSnapshot, type StatisticsRange } from './statistics-data';

export type { StatisticsRange } from './statistics-data';
export type LearningStatisticsSnapshot = Awaited<ReturnType<typeof readStatisticsSnapshot>>;

export async function getLearningStatistics(range: StatisticsRange = '7d'): Promise<LearningStatisticsSnapshot> {
  if (range !== '7d' && range !== '30d' && range !== '90d' && range !== 'all') {
    throw new RangeError('Invalid learning statistics range.');
  }
  return readStatisticsSnapshot(db, range, now);
}

export function subscribeLearningStatistics(
  range: StatisticsRange,
  onSnapshot: (snapshot: LearningStatisticsSnapshot) => void,
  onError: (reason: unknown) => void,
): () => void {
  const subscription = liveQuery(() => getLearningStatistics(range)).subscribe({ next: onSnapshot, error: onError });
  return () => subscription.unsubscribe();
}

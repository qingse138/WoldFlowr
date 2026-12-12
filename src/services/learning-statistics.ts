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
  const subscription = liveQuery(async () => {
    try {
      return { state: 'ready', data: await getLearningStatistics(range) } as const;
    } catch (reason) {
      // Deliver database aborts as results so liveQuery can still discard queries it cancelled.
      return { state: 'error', reason } as const;
    }
  }).subscribe({
    next(result) {
      if (result.state === 'ready') onSnapshot(result.data);
      else onError(result.reason);
    },
    error: onError,
  });
  return () => subscription.unsubscribe();
}

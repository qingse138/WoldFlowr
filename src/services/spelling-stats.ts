import { Dexie } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { isStudyDate } from '../lib/study-day';
import type { SpellingReview, SpellingStatus, StudyDate, WordbookId, WordId } from '../types';
import { SpellingError } from './spelling-queue';
import { spellingReviewTally, type SpellingReviewTotals } from './spelling-tally';
import { orderedWordbookMembers, requireWordbook } from './wordbook-data';

export type { SpellingReviewTotals } from './spelling-tally';

export interface SpellingStatisticsOptions {
  wordbookId?: WordbookId;
  from?: StudyDate;
  through?: StudyDate;
}

export interface SpellingStatistics extends SpellingReviewTotals {
  statuses: Record<SpellingStatus, number>;
  days: Array<SpellingReviewTotals & { studyDate: StudyDate }>;
}

export function summarizeSpellingReviews(reviews: readonly SpellingReview[]) {
  const tally = spellingReviewTally();
  for (const row of reviews) tally.add(row);
  return tally.totals();
}

export function createSpellingStatisticsService(database: WordFlowDatabase) {
  function getSpellingStatistics({ wordbookId, from, through }: SpellingStatisticsOptions = {}): Promise<SpellingStatistics> {
    if ([from, through].some(day => day !== undefined && !isStudyDate(day)) ||
        (from && through && from > through)) throw new SpellingError('invalid-input');
    return database.transaction('r', [database.wordbooks, database.wordbookMembers, database.spellingCards, database.spellingReviews],
      async () => {
        if (wordbookId !== undefined) await requireWordbook(database, wordbookId);
        const members = wordbookId === undefined
          ? await database.wordbookMembers.orderBy('wordId').uniqueKeys()
          : (await orderedWordbookMembers(database, wordbookId).primaryKeys()).map(([, id]) => id);
        const memberIds = new Set(members as WordId[]);
        const statuses: Record<SpellingStatus, number> = { unpracticed: memberIds.size, incorrect: 0, correct: 0, mastered: 0 };
        const cards = wordbookId === undefined ? database.spellingCards.toCollection()
          : database.spellingCards.where('wordId').anyOf([...memberIds]);
        await cards.each(card => {
          if (card.status === 'unpracticed') return;
          if (memberIds.has(card.wordId)) statuses.unpracticed--;
          statuses[card.status]++;
        });

        const tally = spellingReviewTally();
        const days = new Map<StudyDate, ReturnType<typeof spellingReviewTally>>();
        await database.spellingReviews.where('studyDate').between(from ?? Dexie.minKey, through ?? Dexie.maxKey, true, true)
          .each(row => {
            if (wordbookId !== undefined && !memberIds.has(row.wordId)) return;
            tally.add(row);
            const day = days.get(row.studyDate) ?? spellingReviewTally();
            day.add(row);
            days.set(row.studyDate, day);
          });
        return { statuses, ...tally.totals(), days: [...days].map(([studyDate, day]) => ({ studyDate, ...day.totals() })) };
      });
  }
  return { getSpellingStatistics };
}

export const { getSpellingStatistics } = createSpellingStatisticsService(db);

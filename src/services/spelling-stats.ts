import { Dexie } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { isStudyDate } from '../lib/study-day';
import type { SpellingRating, SpellingReview, SpellingStatus, StudyDate, WordbookId, WordId } from '../types';
import { SpellingError } from './spelling-queue';
import { orderedWordbookMembers, requireWordbook } from './wordbook-data';

export interface SpellingStatisticsOptions {
  wordbookId?: WordbookId;
  from?: StudyDate;
  through?: StudyDate;
}

export interface SpellingReviewTotals {
  ratings: Record<SpellingRating, number>;
  scoredCount: number;
  correctCount: number;
  uniqueWordCount: number;
  activeDurationMs: number;
  accuracy: number | null;
}

export interface SpellingStatistics extends SpellingReviewTotals {
  statuses: Record<SpellingStatus, number>;
  days: Array<SpellingReviewTotals & { studyDate: StudyDate }>;
}

function reviewTally() {
  const words = new Set<WordId>();
  const ratings: Record<SpellingRating, number> = { Again: 0, Hard: 0, Good: 0 };
  let activeDurationMs = 0;

  return {
    add(row: SpellingReview) {
      words.add(row.wordId);
      ratings[row.rating]++;
      activeDurationMs += row.submission?.activeDurationMs ?? 0;
    },
    totals(): SpellingReviewTotals {
      const correctCount = ratings.Hard + ratings.Good;
      const scoredCount = correctCount + ratings.Again;
      return { ratings, scoredCount, correctCount, uniqueWordCount: words.size, activeDurationMs,
        accuracy: scoredCount === 0 ? null : correctCount / scoredCount };
    },
  };
}

export function summarizeSpellingReviews(reviews: readonly SpellingReview[]) {
  const tally = reviewTally();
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

        const tally = reviewTally();
        const days = new Map<StudyDate, ReturnType<typeof reviewTally>>();
        await database.spellingReviews.where('studyDate').between(from ?? Dexie.minKey, through ?? Dexie.maxKey, true, true)
          .each(row => {
            if (wordbookId !== undefined && !memberIds.has(row.wordId)) return;
            tally.add(row);
            const day = days.get(row.studyDate) ?? reviewTally();
            day.add(row);
            days.set(row.studyDate, day);
          });
        return { statuses, ...tally.totals(), days: [...days].map(([studyDate, day]) => ({ studyDate, ...day.totals() })) };
      });
  }
  return { getSpellingStatistics };
}

export const { getSpellingStatistics } = createSpellingStatisticsService(db);

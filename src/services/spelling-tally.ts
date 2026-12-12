import type { SpellingRating, SpellingReview, WordId } from '../types';

export interface SpellingReviewTotals {
  ratings: Record<SpellingRating, number>;
  scoredCount: number;
  correctCount: number;
  uniqueWordCount: number;
  activeDurationMs: number;
  accuracy: number | null;
}

/** Internal accumulator shared by spelling and cross-training statistics. */
export function spellingReviewTally() {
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

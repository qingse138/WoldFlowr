import type { FsrsCardState, RecallCard, RecallReview, RecallTask, WordId } from '../types';

export const defaultRetention = 0.9;
export const defaultRecallTargets = Object.freeze({ newWordTarget: 20, reviewTarget: 100 });
export const consolidationGap = 3;

export function validRetention(value: unknown): value is number {
  return typeof value === 'number' && value >= 0.8 && value <= 0.95;
}

/** Every valid rating counts on its card; daily quotas count distinct words within each task. */
export function scoredRecallCard(previous: RecallCard | undefined, review: RecallReview, fsrs: FsrsCardState): RecallCard {
  return { wordId: review.wordId, fsrs, firstLearnedAt: previous?.firstLearnedAt ?? review.reviewedAt,
    learningCount: (previous?.learningCount ?? 0) + Number(review.task === 'new'),
    reviewCount: (previous?.reviewCount ?? 0) + Number(review.task !== 'new') };
}

export function recallDayProgress(rows: readonly Pick<RecallReview, 'wordId' | 'task'>[]) {
  const done: Record<RecallTask, Set<WordId>> = { new: new Set(), review: new Set(), earlyReview: new Set() };
  for (const row of rows) done[row.task].add(row.wordId);
  return { done, completed: { new: done.new.size, review: done.review.size, earlyReview: done.earlyReview.size } };
}

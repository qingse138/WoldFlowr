import type { AppSettings, FsrsCardState, LearningScope, RecallCard, RecallReview, RecallTask, Timestamp, WordId } from '../types';

export const defaultRetention = 0.9;
export const defaultRecallTargets = Object.freeze({ newWordTarget: 20, reviewTarget: 100 });
export const consolidationGap = 3;
export const selectedRecallIdPrefix = 'selected-recall:';
export const earlyRecallIdPrefix = 'early-recall:';
export const maxRecallPresentationMs = 60_000;

export type RecallSource = 'daily' | 'selected' | 'earlyReview';
export type RecallStatus = 'unlearned' | 'learning' | 'mastered';

export function recallSource(sessionId: string, task?: RecallTask): RecallSource {
  if (sessionId.startsWith(selectedRecallIdPrefix)) return 'selected';
  return task === 'earlyReview' || sessionId.startsWith(earlyRecallIdPrefix) ? 'earlyReview' : 'daily';
}

export function dailyRecallScope(settings: Pick<AppSettings, 'reviewAcrossWordbooks'>): LearningScope {
  return settings.reviewAcrossWordbooks ? 'allWordbooks' : 'wordbook';
}

export function hasLearnedRecall(card: RecallCard | null | undefined): card is RecallCard & { firstLearnedAt: Timestamp } {
  return card?.firstLearnedAt != null;
}

export function recallStatus(card: RecallCard | null | undefined): RecallStatus {
  if (!hasLearnedRecall(card)) return 'unlearned';
  return card.fsrs.state === 'review' ? 'mastered' : 'learning';
}

export function isRecallDue(card: RecallCard | null | undefined, at: Timestamp): boolean {
  return hasLearnedRecall(card) && card.fsrs.dueAt <= at;
}

export function selectedRecallTask(card: RecallCard | undefined, at: Timestamp): RecallTask {
  if (!hasLearnedRecall(card)) return 'new';
  return isRecallDue(card, at) ? 'review' : 'earlyReview';
}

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

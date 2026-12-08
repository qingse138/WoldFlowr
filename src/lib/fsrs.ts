import { DefaultScheduler, Rating, State, type DefaultSchedulerCard } from 'ts-fsrs';
import type { FsrsCardState, FsrsMemoryState, RecallRating, WordId } from '../types';

import { defaultRetention, validRetention } from './recall-policy';

type DateCard = DefaultSchedulerCard<'FSRS-6'>;
const states = {
  new: State.New, learning: State.Learning, review: State.Review, relearning: State.Relearning,
} as const;
const names: Record<DateCard['state'], FsrsMemoryState> = {
  [State.New]: 'new', [State.Learning]: 'learning', [State.Review]: 'review', [State.Relearning]: 'relearning',
};
const ratings = { Again: Rating.Again, Hard: Rating.Hard, Good: Rating.Good, Easy: Rating.Easy } as const;
const ratingNames = { [Rating.Again]: 'Again', [Rating.Hard]: 'Hard', [Rating.Good]: 'Good', [Rating.Easy]: 'Easy' } as const;

function restoreCard(wordId: WordId, saved: FsrsCardState): DateCard {
  const { state, reps, lapses, scheduledDays, stability, difficulty } = saved;
  return {
    cardId: wordId, state: states[state], reps, lapses, scheduledDays, stability, difficulty,
    scheduleStatus: state === 'relearning' ? 'learning' : state,
    learningStep: saved.learningSteps, dueAt: new Date(saved.dueAt),
    lastReviewAt: saved.lastReviewAt === null ? null : new Date(saved.lastReviewAt),
  };
}

function saveCard(card: DateCard, elapsedDays: number): FsrsCardState {
  return {
    state: names[card.state], reps: card.reps, lapses: card.lapses, scheduledDays: card.scheduledDays,
    difficulty: card.difficulty, stability: card.stability, learningSteps: card.learningStep, elapsedDays,
    lastReviewAt: card.lastReviewAt?.getTime() ?? null, dueAt: card.dueAt.getTime(),
  };
}

/** Await outside IndexedDB transactions. All per-card operations are synchronous and take an explicit time. */
export async function createFsrsAdapter(desiredRetention = defaultRetention) {
  if (!validRetention(desiredRetention)) throw new RangeError('Retention must be between 0.80 and 0.95.');
  const scheduler = await DefaultScheduler({ version: 'FSRS-6', desiredRetention, enableFuzz: false });

  function elapsed(saved: FsrsCardState, at: Date) {
    return saved.lastReviewAt === null ? 0 : Math.max(0, scheduler.chrono.difference(new Date(saved.lastReviewAt), at));
  }

  return {
    newCard(wordId: WordId, at: Date) {
      return saveCard(scheduler.newCard({ cardId: wordId, now: at }), 0);
    },
    review(wordId: WordId, saved: FsrsCardState, rating: RecallRating, at: Date) {
      const result = scheduler.review({ card: restoreCard(wordId, saved), grade: ratings[rating], now: at });
      return saveCard(result.card, elapsed(saved, at));
    },
    preview(wordId: WordId, saved: FsrsCardState, at: Date) {
      return Array.from(scheduler.preview({ card: restoreCard(wordId, saved), now: at }), ({ grade, card }) =>
        ({ rating: ratingNames[grade], fsrs: saveCard(card, elapsed(saved, at)) }));
    },
    retrievability(saved: FsrsCardState, at: Date): number | null {
      if (saved.lastReviewAt === null || saved.state === 'new') return null;
      return scheduler.model.forgettingCurve({ stability: saved.stability, difficulty: saved.difficulty }, elapsed(saved, at));
    },
  };
}

export type FsrsAdapter = Awaited<ReturnType<typeof createFsrsAdapter>>;

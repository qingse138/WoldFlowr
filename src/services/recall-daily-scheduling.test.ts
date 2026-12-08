import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { createFsrsAdapter } from '../lib/fsrs';
import { createWordId } from '../lib/word-identity';
import type { RecallRating, WordId } from '../types';
import { createDailyRecallPlanService } from './daily-recall-plan';
import { createHomeLearningService } from './home-learning';
import { createRecallQueueService } from './recall-queue';
import { createRecallResetService } from './recall-reset';
import { createRecallSessionService, type RecallSessionView } from './recall-sessions';
import { createRecallSummaryService } from './recall-summary';
import { createSettingsService } from './settings';
import { appendWordbookMembers } from './wordbook-data';
import { createWordbookService } from './wordbooks';

const fresh = createWordId('fresh');
const spare = createWordId('spare');
const old = createWordId('old');
const otherOld = createWordId('other-old');

describe('daily recall scheduling', () => {
  let database: WordFlowDatabase;
  let at: Date;
  let book: string;
  let books: ReturnType<typeof createWordbookService>;
  let plans: ReturnType<typeof createDailyRecallPlanService>;
  let sessions: ReturnType<typeof createRecallSessionService>;
  let getRecallQueue: ReturnType<typeof createRecallQueueService>['getRecallQueue'];
  let getHomeLearningData: ReturnType<typeof createHomeLearningService>['getHomeLearningData'];
  let getRecallSessionSummary: ReturnType<typeof createRecallSummaryService>['getRecallSessionSummary'];
  const clock = () => at;

  beforeEach(async () => {
    at = new Date(2026, 11, 8, 12);
    database = new WordFlowDatabase('recall-daily-scheduling-' + crypto.randomUUID());
    books = createWordbookService(database);
    plans = createDailyRecallPlanService(database, clock);
    sessions = createRecallSessionService(database, clock);
    ({ getRecallQueue } = createRecallQueueService(database, clock));
    ({ getHomeLearningData } = createHomeLearningService(database, clock));
    ({ getRecallSessionSummary } = createRecallSummaryService(database, clock));
    book = (await books.createWordbook('Main')).id;
  });

  afterEach(() => database.delete());

  function ready(view: RecallSessionView | null) {
    if (view?.state !== 'ready') throw new Error('Expected a ready recall session, got ' + view?.state);
    return view;
  }

  function score(view: RecallSessionView | null, rating: RecallRating) {
    const { session, current } = ready(view);
    return sessions.rateRecall({ sessionId: session.id, operationId: current.operationId, rating });
  }

  async function cardFor(wordId: WordId) {
    const card = await database.recallCards.get(wordId);
    if (!card) throw new Error('Expected a recall card for ' + wordId);
    return card;
  }

  async function seedReview(wordId: WordId, dueAt = +at) {
    const adapter = await createFsrsAdapter();
    const learned = new Date(+at - 86_400_000);
    const fsrs = adapter.review(wordId, adapter.newCard(wordId, learned), 'Easy', learned);
    await database.recallCards.add({ wordId, firstLearnedAt: +learned, learningCount: 1, reviewCount: 0,
      fsrs: { ...fsrs, dueAt } });
  }

  async function reset(wordId: WordId) {
    const resets = createRecallResetService(database, clock);
    const preview = await resets.previewRecallReset(book, [wordId]);
    return resets.resetWordRecall({ ...preview, confirmed: true });
  }

  it.each(['Hard', 'Good'] as const)('keeps a new word rated %s in the new task at each due step', async (rating) => {
    await appendWordbookMembers(database, book, [fresh, spare, old]);
    await seedReview(old);
    await plans.updateDailyRecallPlan({ newWordTarget: 1, reviewTarget: 0 });
    const first = await score(await sessions.startRecallSession(book), rating);
    expect(first.task).toBe('new');
    expect((await sessions.getRecallSession(first.sessionId)).state).toBe('completed');

    const steps: RecallRating[] = rating === 'Hard' ? ['Good', 'Good'] : ['Hard', 'Good'];
    for (const nextRating of steps) {
      const { fsrs } = await cardFor(fresh);
      expect(fsrs.state).toBe('learning');
      expect(fsrs.dueAt).toBeGreaterThan(+at);
      at = new Date(fsrs.dueAt - 1);
      expect((await getRecallQueue(book)).items).toEqual([]);
      expect(await getHomeLearningData()).toMatchObject({ available: { new: 0, review: 0 }, action: 'none' });

      at = new Date(fsrs.dueAt);
      expect((await getRecallQueue(book)).items).toEqual([{ wordId: fresh, task: 'new' }]);
      expect(await getHomeLearningData()).toMatchObject({
        plan: { completed: { new: 1, review: 0 }, remaining: { new: 0, review: 0 } },
        available: { new: 1, review: 0 }, action: 'start',
      });
      const next = ready(await sessions.startRecallSession(book));
      expect(next.current).toMatchObject({ wordId: fresh, task: 'new' });
      expect(await getRecallSessionSummary(next.session.id)).toMatchObject({
        newLearned: 0, reviewed: 0, pending: { new: 1, review: 0 },
      });
      expect((await score(next, nextRating)).task).toBe('new');
      expect(await getRecallSessionSummary(next.session.id)).toMatchObject({
        state: 'completed', newLearned: 1, reviewed: 0, ratings: { [nextRating]: 1 },
        pending: { new: 0, review: 0 }, todayPlan: { completed: { new: 1, review: 0 } },
      });
    }
    expect(await cardFor(fresh)).toMatchObject({ fsrs: { state: 'review', reps: 3 }, learningCount: 3, reviewCount: 0 });
    expect(await database.recallReviews.where('wordId').equals(fresh).count()).toBe(3);
    expect((await getRecallQueue(book)).items).toEqual([]);
  });

  it('offers a paid review in both a saved checkpoint and a fresh queue when a lapse is due again', async () => {
    const other = (await books.createWordbook('Other')).id;
    await appendWordbookMembers(database, book, [old]);
    await appendWordbookMembers(database, other, [old, otherOld]);
    await seedReview(old);
    await seedReview(otherOld, +at + 1);
    await plans.updateDailyRecallPlan({ newWordTarget: 0, reviewTarget: 1 });
    await books.setActiveWordbook(other);
    const saved = ready(await sessions.startRecallSession(other));
    expect(saved.current).toMatchObject({ wordId: old, task: 'review' });
    await books.setActiveWordbook(book);
    const first = await score(await sessions.startRecallSession(book), 'Again');
    expect(first.task).toBe('review');
    const { fsrs } = await cardFor(old);
    expect(fsrs.state).toBe('relearning');
    expect(await getHomeLearningData()).toMatchObject({
      available: { new: 0, review: 0 }, action: 'continue',
      continuation: { sessionId: first.sessionId, state: 'awaiting-continuation', pending: { review: 1 } },
    });

    at = new Date(fsrs.dueAt);
    await books.setActiveWordbook(other);
    expect((await getRecallQueue(other)).items).toEqual([{ wordId: old, task: 'review' }]);
    expect(await getHomeLearningData()).toMatchObject({
      available: { new: 0, review: 1 }, action: 'continue',
      continuation: { sessionId: saved.session.id, state: 'ready', pending: { review: 1 } },
      plan: { completed: { new: 0, review: 1 }, remaining: { new: 0, review: 0 } },
    });
    expect(await getRecallSessionSummary(saved.session.id)).toMatchObject({ state: 'ready', pending: { review: 1 } });
    const restored = ready(await sessions.startRecallSession(other));
    expect(restored.session.id).toBe(saved.session.id);
    expect((await score(restored, 'Good')).task).toBe('review');
    expect(await getRecallSessionSummary(saved.session.id)).toMatchObject({
      state: 'completed', newLearned: 0, reviewed: 1, ratings: { Good: 1 }, pending: { review: 0 },
      todayPlan: { completed: { new: 0, review: 1 } },
    });
    expect(await database.recallReviews.where('wordId').equals(old).count()).toBe(2);
    expect(await getHomeLearningData()).toMatchObject({ available: { new: 0, review: 0 }, action: 'none' });
  });

  it('preserves paid new work after a book switch and requires membership in the configured due scope', async () => {
    const other = (await books.createWordbook('Other')).id;
    await appendWordbookMembers(database, book, [fresh, spare]);
    await plans.updateDailyRecallPlan({ newWordTarget: 1, reviewTarget: 0 });
    await score(await sessions.startRecallSession(book), 'Good');
    at = new Date((await cardFor(fresh)).fsrs.dueAt);
    await books.setActiveWordbook(other);
    expect((await getRecallQueue(other)).items).toEqual([]);
    await books.copyWordbookWords(book, other, [fresh]);
    expect((await getRecallQueue(other)).items).toEqual([{ wordId: fresh, task: 'new' }]);
    await books.removeWordbookWords(other, [fresh]);

    await createSettingsService(database).updateSettings({ reviewAcrossWordbooks: true });
    expect((await getRecallQueue(other)).items).toEqual([{ wordId: fresh, task: 'new' }]);
    expect(await getHomeLearningData()).toMatchObject({ available: { new: 1, review: 0 }, action: 'start' });
    const followUp = ready(await sessions.startRecallSession(other));
    expect(followUp.current).toMatchObject({ wordId: fresh, task: 'new' });
    expect((await score(followUp, 'Good')).task).toBe('new');
    expect((await plans.getDailyRecallPlan()).completed).toEqual({ new: 1, review: 0, earlyReview: 0 });
  });

  it('reclassifies prior-day short steps as ordinary review work against the next day’s allowance', async () => {
    at = new Date(2026, 11, 8, 3, 56);
    await appendWordbookMembers(database, book, [fresh]);
    await plans.updateDailyRecallPlan({ newWordTarget: 1, reviewTarget: 0 });
    const first = await score(await sessions.startRecallSession(book), 'Good');
    expect(first.studyDate).toBe('2026-12-07');
    at = new Date((await cardFor(fresh)).fsrs.dueAt);
    const plan = await plans.updateDailyRecallPlan({ newWordTarget: 0, reviewTarget: 0 });
    expect(plan).toMatchObject({ studyDate: '2026-12-08', completed: { new: 0, review: 0 } });
    expect((await getRecallQueue(book)).items).toEqual([]);

    await plans.updateDailyRecallPlan({ reviewTarget: 1 });
    expect((await getRecallQueue(book)).items).toEqual([{ wordId: fresh, task: 'review' }]);
    const second = await score(await sessions.startRecallSession(book), 'Hard');
    expect(second).toMatchObject({ studyDate: '2026-12-08', task: 'review' });
    at = new Date((await cardFor(fresh)).fsrs.dueAt);
    expect(await getHomeLearningData()).toMatchObject({
      plan: { completed: { new: 0, review: 1 }, remaining: { new: 0, review: 0 } },
      available: { new: 0, review: 1 }, action: 'start',
    });
    expect((await score(await sessions.startRecallSession(book), 'Good')).task).toBe('review');
    expect((await plans.getDailyRecallPlan()).completed).toEqual({ new: 0, review: 1, earlyReview: 0 });
  });

  it('reclassifies a saved scheduled step at the study-day boundary and rejects its old presentation', async () => {
    at = new Date(2026, 11, 8, 3, 44);
    await appendWordbookMembers(database, book, [fresh]);
    await plans.updateDailyRecallPlan({ newWordTarget: 1, reviewTarget: 0 });
    await score(await sessions.startRecallSession(book), 'Good');
    at = new Date((await cardFor(fresh)).fsrs.dueAt);
    const saved = ready(await sessions.startRecallSession(book));
    expect(saved.current).toMatchObject({ wordId: fresh, task: 'new' });

    at = new Date(2026, 11, 8, 4);
    await plans.updateDailyRecallPlan({ newWordTarget: 0, reviewTarget: 1 });
    expect(await getHomeLearningData()).toMatchObject({
      available: { new: 0, review: 1 }, action: 'continue',
      continuation: { sessionId: saved.session.id, pending: { new: 0, review: 1 } },
    });
    await expect(score(saved, 'Good')).rejects.toMatchObject({ code: 'stale-operation' });
    const restored = ready(await sessions.startRecallSession(book));
    expect(restored.session.id).toBe(saved.session.id);
    expect((await score(restored, 'Good')).task).toBe('review');
  });

  it('charges review allowance for short steps originating from selected or early sessions', async () => {
    await appendWordbookMembers(database, book, [fresh, old]);
    await seedReview(old, +at + 60_000);
    await plans.updateDailyRecallPlan({ newWordTarget: 0, reviewTarget: 0 });
    expect((await score(await sessions.startSelectedRecallSession(book, [fresh]), 'Good')).task).toBe('new');
    expect((await score(await sessions.startRecallSession(book, [old]), 'Again')).task).toBe('earlyReview');
    expect(await cardFor(fresh)).toMatchObject({ fsrs: { state: 'learning' }, reviewCount: 0 });
    expect(await cardFor(old)).toMatchObject({ fsrs: { state: 'relearning' }, reviewCount: 1 });
    at = new Date(Math.max((await cardFor(fresh)).fsrs.dueAt, (await cardFor(old)).fsrs.dueAt));

    expect((await getRecallQueue(book)).items).toEqual([]);
    expect(await getHomeLearningData()).toMatchObject({
      plan: { completed: { new: 0, review: 0, earlyReview: 1 } }, available: { new: 0, review: 0 }, action: 'none',
    });
    await plans.updateDailyRecallPlan({ reviewTarget: 1 });
    expect((await getRecallQueue(book)).items).toHaveLength(1);
    await plans.updateDailyRecallPlan({ reviewTarget: 2 });
    expect((await getRecallQueue(book)).items).toEqual(expect.arrayContaining([
      { wordId: old, task: 'review' }, { wordId: fresh, task: 'review' },
    ]));
  });

  it('preserves ordinary new attribution when an explicit review increments the card’s review count', async () => {
    await appendWordbookMembers(database, book, [fresh]);
    await plans.updateDailyRecallPlan({ newWordTarget: 1, reviewTarget: 0 });
    await score(await sessions.startRecallSession(book), 'Good');
    at = new Date(+at + 1);
    expect((await score(await sessions.startSelectedRecallSession(book, [fresh]), 'Hard')).task).toBe('earlyReview');
    const { fsrs, reviewCount } = await cardFor(fresh);
    expect(fsrs.state).toBe('learning');
    expect(reviewCount).toBe(1);

    at = new Date(fsrs.dueAt);
    expect((await getRecallQueue(book)).items).toEqual([{ wordId: fresh, task: 'new' }]);
    expect((await score(await sessions.startRecallSession(book), 'Good')).task).toBe('new');
    expect((await plans.getDailyRecallPlan()).completed).toEqual({ new: 1, review: 0, earlyReview: 1 });
  });

  it.each([0, 1])('rechecks a saved Again repeat after a different session scores with a %i ms gap', async (gap) => {
    const other = (await books.createWordbook('Other')).id;
    await appendWordbookMembers(database, book, [fresh]);
    await books.copyWordbookWords(book, other, [fresh]);
    await plans.updateDailyRecallPlan({ newWordTarget: 1, reviewTarget: 0 });
    const first = await score(await sessions.startRecallSession(book), 'Again');
    const saved = ready(await sessions.resumeRecallSession(first.sessionId));
    at = new Date(+at + gap);
    await books.setActiveWordbook(other);
    await score(await sessions.startSelectedRecallSession(other, [fresh]), 'Good');
    expect((await cardFor(fresh)).fsrs).toMatchObject({ state: 'learning' });
    await books.setActiveWordbook(book);

    expect(await getHomeLearningData()).toMatchObject({ action: 'none', continuation: null });
    await expect(score(saved, 'Good')).rejects.toMatchObject({ code: 'stale-operation' });
    expect(await sessions.getRecallSession(first.sessionId)).toMatchObject({ state: 'completed' });
    expect(await database.recallReviews.where('wordId').equals(fresh).count()).toBe(2);
  });

  it('lets a reset paid new word be learned again without admitting an unpaid reset at zero allowance', async () => {
    await appendWordbookMembers(database, book, [fresh, spare]);
    await plans.updateDailyRecallPlan({ newWordTarget: 1, reviewTarget: 0 });
    const first = await score(await sessions.startRecallSession(book), 'Good');
    const explicit = await score(await sessions.startSelectedRecallSession(book, [spare]), 'Easy');
    await reset(fresh);
    await reset(spare);

    expect(await getHomeLearningData()).toMatchObject({
      progress: { learned: 0, unlearned: 2 }, action: 'start', available: { new: 1, review: 0 },
      plan: { completed: { new: 1, review: 0 }, remaining: { new: 0, review: 0 } },
    });
    expect((await getRecallQueue(book)).items).toEqual([{ wordId: fresh, task: 'new' }]);
    at = new Date(+at + 1);
    const restored = await score(await sessions.startRecallSession(book), 'Good');
    expect(restored).toMatchObject({ wordId: fresh, task: 'new' });
    expect(await database.recallReviews.get(first.id)).toEqual(first);
    expect(await database.recallReviews.get(explicit.id)).toEqual(explicit);
    expect(await database.recallReviews.count()).toBe(3);
    expect(await getHomeLearningData()).toMatchObject({
      progress: { learned: 1, unlearned: 1 }, available: { new: 0, review: 0 }, action: 'none',
      plan: { completed: { new: 1, review: 0 }, remaining: { new: 0, review: 0 } },
    });
  });

  it('uses the new-word allowance when a reset word had only counted as review', async () => {
    await appendWordbookMembers(database, book, [old]);
    await seedReview(old);
    await plans.updateDailyRecallPlan({ newWordTarget: 0, reviewTarget: 1 });
    expect((await score(await sessions.startRecallSession(book), 'Good')).task).toBe('review');
    await reset(old);

    expect((await getRecallQueue(book)).items).toEqual([]);
    await plans.updateDailyRecallPlan({ newWordTarget: 1 });
    expect((await getRecallQueue(book)).items).toEqual([{ wordId: old, task: 'new' }]);
    expect((await score(await sessions.startRecallSession(book), 'Good')).task).toBe('new');
    expect((await plans.getDailyRecallPlan()).completed).toEqual({ new: 1, review: 1, earlyReview: 0 });
  });

  it.each([0, 1])('keeps a reset card relearned by selection outside daily-new work with a %i ms gap', async (gap) => {
    await appendWordbookMembers(database, book, [fresh]);
    await plans.updateDailyRecallPlan({ newWordTarget: 1, reviewTarget: 0 });
    await score(await sessions.startRecallSession(book), 'Good');
    await reset(fresh);
    at = new Date(+at + gap);
    await score(await sessions.startSelectedRecallSession(book, [fresh]), 'Good');
    at = new Date((await cardFor(fresh)).fsrs.dueAt);

    expect((await getRecallQueue(book)).items).toEqual([]);
    await plans.updateDailyRecallPlan({ reviewTarget: 1 });
    expect((await getRecallQueue(book)).items).toEqual([{ wordId: fresh, task: 'review' }]);
    expect((await plans.getDailyRecallPlan()).completed).toEqual({ new: 1, review: 0, earlyReview: 0 });
  });
});

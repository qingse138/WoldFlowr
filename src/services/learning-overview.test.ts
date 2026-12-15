import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { createFsrsAdapter } from '../lib/fsrs';
import { createWordId } from '../lib/word-identity';
import type { RecallRating, RecallReview } from '../types';
import { createDailyRecallPlanService } from './daily-recall-plan';
import { createHomeLearningService } from './home-learning';
import { createRecallSessionService, type RecallSessionView } from './recall-sessions';
import { createRecallSummaryService } from './recall-summary';
import { createSettingsService } from './settings';
import { createWordLearningHistoryService } from './word-learning-history';
import { appendWordbookMembers } from './wordbook-data';
import { createWordbookService } from './wordbooks';

const [fresh, due, future, foreign, orphan] = ['fresh', 'due', 'future', 'foreign', 'orphan'].map(createWordId);

describe('learning overview, summaries and word history', () => {
  let database: WordFlowDatabase;
  let at: Date;
  let books: ReturnType<typeof createWordbookService>;
  let sessions: ReturnType<typeof createRecallSessionService>;
  let bookId: string;
  const clock = () => at;

  beforeEach(async () => {
    at = new Date(2026, 11, 8, 3, 59);
    database = new WordFlowDatabase(crypto.randomUUID());
    books = createWordbookService(database);
    sessions = createRecallSessionService(database, clock);
    bookId = (await books.createWordbook('Main')).id;
  });

  afterEach(async () => { await database.delete(); });

  async function seedLearned(wordId: typeof due, dueAt: number, rating: RecallRating = 'Easy') {
    const adapter = await createFsrsAdapter();
    const learned = new Date(+at - 86_400_000);
    const scheduled = adapter.review(wordId, adapter.newCard(wordId, learned), rating, learned);
    await database.recallCards.put({ wordId, firstLearnedAt: +learned,
      fsrs: { ...scheduled, dueAt }, learningCount: 1, reviewCount: 0 });
  }

  async function score(view: RecallSessionView | null, rating: RecallRating, activeDurationMs = 1500) {
    if (view?.state !== 'ready') throw new Error('Expected a ready session.');
    return sessions.rateRecall({ sessionId: view.session.id, operationId: view.current.operationId, rating, activeDurationMs });
  }

  it('binds the forecast to one clock sample, generation, live scope and local day boundary', async () => {
    let ticks = 0;
    const { getHomeReviewForecast } = createHomeLearningService(database, () => {
      ticks++;
      return at;
    });
    const other = await books.createWordbook('Other');
    await appendWordbookMembers(database, bookId, [fresh, due, future]);
    await appendWordbookMembers(database, other.id, [due, foreign]);
    await appendWordbookMembers(database, 'deleted', [orphan]);
    await Promise.all([seedLearned(due, +at), seedLearned(future, +at + 59_999),
      seedLearned(foreign, +at + 60_000), seedLearned(orphan, +at - 1)]);
    await createDailyRecallPlanService(database, clock).updateDailyRecallPlan({ reviewTarget: 0 });
    const snapshot = { generation: 0, wordbookId: bookId, scope: 'wordbook', readAt: +at,
      studyDate: '2026-12-07', dayBoundaryMinutes: 240, dueNow: 1, laterToday: 1 };
    expect(await getHomeReviewForecast()).toEqual(snapshot);
    expect(ticks).toBe(1);
    const settings = createSettingsService(database);
    await settings.updateSettings({ reviewAcrossWordbooks: true });
    expect(await getHomeReviewForecast()).toEqual({ ...snapshot, scope: 'allWordbooks' });
    await settings.updateSettings({ dayBoundaryMinutes: 300 });
    await database.runtimeState.put({ id: 'generation', value: 2 });
    expect(await getHomeReviewForecast()).toEqual({ ...snapshot, scope: 'allWordbooks',
      dayBoundaryMinutes: 300, generation: 2, laterToday: 2 });
    expect(ticks).toBe(3);
    await database.wordbooks.clear();
    expect(await getHomeReviewForecast()).toMatchObject({ wordbookId: null, dueNow: 0, laterToday: 0 });
  });

  it('reports current-book progress independently from eligible work and cross-book availability', async () => {
    const { getHomeLearningData } = createHomeLearningService(database, clock);
    const other = await books.createWordbook('Other');
    await appendWordbookMembers(database, bookId, [fresh, due, future]);
    await appendWordbookMembers(database, other.id, [due, foreign]);
    await Promise.all([seedLearned(due, +at), seedLearned(future, +at + 1, 'Good'),
      seedLearned(foreign, +at - 1), seedLearned(orphan, +at - 1)]);
    expect(await getHomeLearningData()).toMatchObject({ wordbook: { id: bookId },
      progress: { total: 3, learned: 2, unlearned: 1, mastered: 1, due: 1 },
      plan: { remaining: { new: 20, review: 100 } }, available: { new: 1, review: 1 }, action: 'start' });
    await createSettingsService(database).updateSettings({ reviewAcrossWordbooks: true });
    expect(await getHomeLearningData()).toMatchObject({ progress: { due: 1 }, available: { new: 1, review: 2 } });
    await books.deleteWordbook(other.id);
    expect((await getHomeLearningData()).available).toEqual({ new: 1, review: 1 });
    await books.deleteWordbook(bookId);
    expect(await getHomeLearningData()).toMatchObject({ wordbook: null, progress: { total: 0, percent: 0 },
      available: { new: 0, review: 0 }, continuation: null, action: 'none' });
  });

  it('offers an actionable paused checkpoint at zero quota and ignores one emptied by membership changes', async () => {
    const { getHomeLearningData } = createHomeLearningService(database, clock);
    await appendWordbookMembers(database, bookId, [fresh]);
    const first = await score(await sessions.startRecallSession(bookId), 'Again');
    await createDailyRecallPlanService(database, clock).updateDailyRecallPlan({ newWordTarget: 0 });
    expect(await getHomeLearningData()).toMatchObject({ plan: { completed: { new: 1 }, remaining: { new: 0 } },
      available: { new: 0, review: 0 }, action: 'continue', continuation: { sessionId: first.sessionId,
        state: 'awaiting-continuation', pending: { new: 1 } } });

    await createSettingsService(database).updateSettings({ reviewAcrossWordbooks: true });
    expect((await getHomeLearningData()).continuation).toBeNull();
    await createSettingsService(database).updateSettings({ reviewAcrossWordbooks: false });
    await books.removeWordbookWords(bookId, [fresh]);
    const saved = await database.learningSessions.get(first.sessionId);
    expect(await getHomeLearningData()).toMatchObject({ action: 'none', continuation: null });
    expect(await database.learningSessions.get(first.sessionId)).toEqual(saved);
  });

  it('counts a repeated word once, keeps every rating and retains session time across the day boundary', async () => {
    const { getRecallSessionSummary } = createRecallSummaryService(database, clock);
    await appendWordbookMembers(database, bookId, [fresh]);
    const first = await score(await sessions.startRecallSession(bookId), 'Again', 2000);
    const sessionId = first.sessionId;
    expect(await getRecallSessionSummary(sessionId)).toMatchObject({ source: 'daily', state: 'awaiting-continuation',
      newLearned: 1, reviewed: 0, ratings: { Again: 1, Hard: 0, Good: 0, Easy: 0 }, activeDurationMs: 2000,
      pending: { new: 1, review: 0, earlyReview: 0 } });
    at = new Date(2026, 11, 8, 4);
    const last = await score(await sessions.resumeRecallSession(sessionId), 'Good', 120_000);
    expect(last.studyDate).toBe('2026-12-08');
    expect(await getRecallSessionSummary(sessionId)).toMatchObject({ studyDate: '2026-12-07', state: 'completed',
      newLearned: 1, reviewed: 0, ratings: { Again: 1, Hard: 0, Good: 1, Easy: 0 }, activeDurationMs: 62_000,
      pending: { new: 0, review: 0 }, todayPlan: { studyDate: '2026-12-08', completed: { new: 1 } } });
  });

  it('includes selected and early reviews in actual summaries while keeping daily quota progress separate', async () => {
    const { getRecallSessionSummary } = createRecallSummaryService(database, clock);
    await appendWordbookMembers(database, bookId, [due, future]);
    await seedLearned(due, +at);
    await seedLearned(future, +at + 5000);
    const first = await score(await sessions.startSelectedRecallSession(bookId, [due, future]), 'Good');
    await score(await sessions.getRecallSession(first.sessionId), 'Easy');
    await books.deleteWordbook(bookId);
    expect(await getRecallSessionSummary(first.sessionId)).toMatchObject({ source: 'selected', state: 'completed',
      reviewed: 2, earlyReviewed: 1, newLearned: 0, activeDurationMs: 3000,
      todayPlan: { completed: { review: 0, earlyReview: 1 } } });
    await expect(getRecallSessionSummary('none')).rejects.toMatchObject({ code: 'session-not-found' });
  });

  it('reads newest-first paged history by exact identity after the source book is deleted', async () => {
    const { getWordLearningHistory } = createWordLearningHistoryService(database);
    const base: RecallReview = { id: 'a', wordId: due, sessionId: 'legacy', task: 'new', rating: 'Good',
      studyDate: '2026-12-07', reviewedAt: +at };
    await database.recallReviews.bulkAdd([base,
      { ...base, id: 'b', sessionId: 'legacy-early', task: 'earlyReview', reviewedAt: +at + 1 },
      { ...base, id: 'c', sessionId: 'selected-recall:record', task: 'review', reviewedAt: +at + 1 },
      { ...base, id: 'd', wordId: future, reviewedAt: +at + 2 },
    ]);
    const spelling = { id: 'spell-log', wordId: due, sessionId: 'spell', studyDate: base.studyDate,
      reviewedAt: +at, rating: 'Hard' } as const;
    await database.spellingReviews.add(spelling);
    await books.deleteWordbook(bookId);
    const first = await getWordLearningHistory(due, { recall: { limit: 2 } });
    expect(first.recall.total).toBe(3);
    expect(first.recall.items.map(({ id, source }) => [id, source])).toEqual([['c', 'selected'], ['b', 'earlyReview']]);
    expect(first.spelling).toEqual({ total: 1, items: [spelling] });
    expect(await getWordLearningHistory(due, { recall: { offset: 2 }, spelling: { offset: 1 } })).toEqual({
      recallCard: null, spellingCard: null,
      recall: { total: 3, items: [{ ...base, source: 'daily' }] }, spelling: { total: 1, items: [] },
    });
    await expect(getWordLearningHistory(due, { spelling: { limit: 0 } })).rejects.toMatchObject({ code: 'invalid-input' });
  });

  it('lists active selected and earlyReview checkpoints read-only, classifying cross-book sessions and excluding completed/deleted/emptied ones', async () => {
    const { listResumableRecallSessions } = createHomeLearningService(database, clock);
    const other = await books.createWordbook('Secondary');
    await appendWordbookMembers(database, bookId, [fresh, due, future]);
    await appendWordbookMembers(database, other.id, [foreign]);
    await Promise.all([seedLearned(due, +at), seedLearned(future, +at + 60_000)]);

    // Daily session should not appear in custom/early resumable list
    await sessions.startRecallSession(bookId);

    const selected = await sessions.startSelectedRecallSession(bookId, [fresh, due]);
    at = new Date(+at + 1000);
    const early = await sessions.startRecallSession(bookId, [future]);
    await books.setActiveWordbook(other.id);
    at = new Date(+at + 1000);
    const otherSelected = await sessions.startSelectedRecallSession(other.id, [foreign]);
    if (!selected || !early || !otherSelected) throw new Error('expected sessions');

    // Active book is `other`, so `otherSelected` is ready and `bookId` sessions are book-changed
    const listed = await listResumableRecallSessions();
    expect(listed.map((item) => [item.sessionId, item.source, item.wordbookName, item.state])).toEqual([
      [otherSelected.session.id, 'selected', 'Secondary', 'ready'],
      [early.session.id, 'earlyReview', 'Main', 'book-changed'],
      [selected.session.id, 'selected', 'Main', 'book-changed'],
    ]);

    // Complete otherSelected -> excluded
    await score(otherSelected, 'Good');
    expect((await listResumableRecallSessions()).map((item) => item.sessionId)).toEqual([
      early.session.id,
      selected.session.id,
    ]);

    // Advance past future's dueAt so earlyReview becomes invalid/emptied -> excluded read-only without mutating DB
    const earlyBefore = await database.learningSessions.get(early.session.id);
    at = new Date(+at + 120_000);
    expect((await listResumableRecallSessions()).map((item) => item.sessionId)).toEqual([
      selected.session.id,
    ]);
    expect(await database.learningSessions.get(early.session.id)).toEqual(earlyBefore);

    // Delete Main book -> excluded
    await books.deleteWordbook(bookId);
    expect(await listResumableRecallSessions()).toEqual([]);
  });
});

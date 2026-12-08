import { Dexie } from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import * as fsrsModule from '../lib/fsrs';
import { createWordId } from '../lib/word-identity';
import type { RecallRating } from '../types';
import { createDailyRecallPlanService } from './daily-recall-plan';
import { createRecallSessionService, type RecallSessionView } from './recall-sessions';
import { createSettingsService } from './settings';
import { createWordbookService } from './wordbooks';
import { appendWordbookMembers } from './wordbook-data';

const ids = 'abcdef'.split('').map(createWordId);
let at: Date;
let one: WordFlowDatabase;
let two: WordFlowDatabase;
let service: ReturnType<typeof createRecallSessionService>;
let book: string;
beforeEach(async () => {
  at = new Date('2026-12-08T03:58:00');
  one = new WordFlowDatabase('recall-session-test');
  two = new WordFlowDatabase(one.name);
  service = createRecallSessionService(one, () => at);
  book = (await createWordbookService(one).createWordbook('A')).id;
});
afterEach(async () => {
  vi.restoreAllMocks();
  two.close();
  await one.delete();
});

function ready(view: RecallSessionView | null) {
  if (view?.state !== 'ready') throw new Error('Expected ready session, received ' + view?.state);
  return view;
}
async function start(count: number) {
  await appendWordbookMembers(one, book, ids.slice(0, count));
  return ready(await service.startRecallSession(book));
}
function request(view: ReturnType<typeof ready>, rating: RecallRating = 'Good') {
  return { sessionId: view.session.id, operationId: view.current.operationId, rating, activeDurationMs: 500 };
}

describe('recall outside the daily plan', () => {
  it('honors selection order and the actual task type while both daily quotas are zero', async () => {
    await appendWordbookMembers(one, book, ids.slice(0, 4));
    await seedLearned(ids[1], +at);
    await seedLearned(ids[2]);
    const plans = createDailyRecallPlanService(one, () => at);
    await plans.updateDailyRecallPlan({ newWordTarget: 0, reviewTarget: 0 });

    const first = ready(await service.startSelectedRecallSession(book, [ids[2], ids[0], ids[2], ids[1], ids[4]]));
    expect(first.source).toBe('selected');
    expect(first.session.queue).toEqual([
      { wordId: ids[2], task: 'earlyReview' }, { wordId: ids[0], task: 'new' }, { wordId: ids[1], task: 'review' },
    ]);
    let view: RecallSessionView = first;
    for (const task of ['earlyReview', 'new', 'review']) {
      const active = ready(view);
      expect((await service.rateRecall(request(active))).task).toBe(task);
      view = await service.getRecallSession(first.session.id);
    }
    expect(view).toMatchObject({ state: 'completed', source: 'selected' });
    expect((await plans.getDailyRecallPlan()).completed).toEqual({ new: 0, review: 0, earlyReview: 1 });
    expect(await service.startRecallSession(book)).toBeNull();
    await plans.updateDailyRecallPlan({ newWordTarget: 1 });
    const ordinary = ready(await service.startRecallSession(book));
    expect(ordinary.source).toBe('daily');
    expect(ordinary.current.wordId).toBe(ids[3]);
    expect((await one.recallCards.get(ids[0]))?.firstLearnedAt).toBe(+at);
  });

  it('reclassifies an unscored selection if it becomes due, keeps wordbook scope and caps scored duration once', async () => {
    await appendWordbookMembers(one, book, [ids[0]]);
    await seedLearned(ids[0], +at + 1000);
    const selected = ready(await service.startSelectedRecallSession(book, [ids[0]]));
    expect(selected.current.task).toBe('earlyReview');
    await createSettingsService(two).updateSettings({ reviewAcrossWordbooks: true });
    at = new Date(+at + 1000);
    await expect(service.rateRecall(request(selected))).rejects.toMatchObject({ code: 'stale-operation' });
    const restored = ready(await createRecallSessionService(two, () => at).getRecallSession(selected.session.id));
    expect(restored.source).toBe('selected');
    expect(restored.current.task).toBe('review');
    const score = { ...request(restored), activeDurationMs: 123_000 };
    const review = await service.rateRecall(score);
    expect(await service.rateRecall(score)).toEqual(review);
    expect((await service.getRecallSession(selected.session.id)).session.activeDurationMs).toBe(60_000);
  });

  it('resumes the daily checkpoint even if a newer selected or early session is active', async () => {
    const ordinary = await start(2);
    await appendWordbookMembers(one, book, [ids[2]]);
    await seedLearned(ids[2]);
    at = new Date(+at + 1000);
    const selected = ready(await service.startSelectedRecallSession(book, [ids[1]]));
    const early = ready(await service.startRecallSession(book, [ids[2]]));
    expect(early.source).toBe('earlyReview');
    expect((await service.startRecallSession(book))?.session.id).toBe(ordinary.session.id);
    await createWordbookService(two).removeWordbookWords(book, [ids[1]]);
    expect(await service.getRecallSession(selected.session.id)).toMatchObject({ state: 'completed', source: 'selected' });
  });
});
async function seedLearned(wordId = ids[0], dueAt = +at + 3600000) {
  const adapter = await fsrsModule.createFsrsAdapter();
  const before = new Date(+at - 86400000);
  const fsrs = adapter.review(wordId, adapter.newCard(wordId, before), 'Easy', before);
  await one.recallCards.put({ wordId, fsrs: { ...fsrs, dueAt }, firstLearnedAt: +before, learningCount: 1, reviewCount: 0 });
}

describe('recall sessions and consolidation', () => {
  it('checkpoints after each rating, inserts Again behind three other words and closes only after Good', async () => {
    let view = await start(5);
    const id = view.session.id;
    const order = [];
    for (const grade of ['Again', 'Easy', 'Good', 'Hard', 'Hard', 'Good'] as const) {
      order.push(view.current.wordId);
      await service.rateRecall(request(view, grade));
      view = ready(await service.getRecallSession(id));
    }
    expect(order).toEqual([ids[0], ids[1], ids[2], ids[3], ids[0], ids[4]]);
    expect(view.current.wordId).toBe(ids[0]);
    await service.rateRecall(request(view));
    expect(await service.getRecallSession(id)).toMatchObject({ state: 'completed', current: null,
      session: { status: 'completed', position: 7, completedAt: +at, activeDurationMs: 3500 } });
    expect(await one.recallReviews.count()).toBe(7);
    expect(await one.recallCards.get(ids[0])).toMatchObject({ firstLearnedAt: +at, learningCount: 3, fsrs: { reps: 3 } });
  });

  it('shortens the gap when necessary and never automatically shows the last word twice', async () => {
    let view = await start(2);
    const id = view.session.id;
    await service.rateRecall(request(view, 'Again'));
    view = ready(await service.getRecallSession(id));
    expect(view.current.wordId).toBe(ids[1]);
    await service.rateRecall(request(view));
    view = ready(await service.getRecallSession(id));
    expect(view.current.wordId).toBe(ids[0]);
    await service.rateRecall(request(view, 'Hard'));
    one.close();
    await one.open();
    expect(await service.startRecallSession(book)).toMatchObject({ state: 'awaiting-continuation', current: null,
      session: { id, status: 'active', position: 3 } });
    view = ready(await service.resumeRecallSession(id));
    await service.rateRecall(request(view, 'Again'));
    expect((await service.getRecallSession(id)).state).toBe('awaiting-continuation');
    view = ready(await service.resumeRecallSession(id));
    await service.rateRecall(request(view, 'Easy'));
    expect((await service.getRecallSession(id)).state).toBe('completed');
  });

  it('preserves a lone Again across reopen and uses the actual rating day', async () => {
    const view = await start(1);
    const first = await service.rateRecall(request(view, 'Again'));
    at = new Date('2026-12-08T04:01:00');
    const later = createRecallSessionService(two, () => at);
    const paused = await later.startRecallSession(book);
    expect(paused).toMatchObject({ state: 'awaiting-continuation', session: { id: view.session.id, studyDate: first.studyDate } });
    const next = ready(await later.resumeRecallSession(view.session.id));
    const second = await later.rateRecall(request(next, 'Good'));
    expect([first.studyDate, second.studyDate]).toEqual(['2026-12-07', '2026-12-08']);
    expect((await later.getRecallSession(view.session.id)).state).toBe('completed');
  });

  it('prunes removed members without consuming a position or accepting an old token', async () => {
    const first = await start(3);
    await one.wordbookMembers.delete([book, ids[0]]);
    await expect(service.rateRecall(request(first))).rejects.toMatchObject({ code: 'stale-operation' });
    let view = ready(await service.getRecallSession(first.session.id));
    expect(view.current.wordId).toBe(ids[1]);
    expect(view.session.position).toBe(0);
    await service.rateRecall(request(view, 'Again'));
    await one.wordbookMembers.delete([book, ids[1]]);
    view = ready(await service.getRecallSession(view.session.id));
    expect(view.session.queue.map(item => item.wordId)).toEqual([ids[1], ids[2]]);
    await service.rateRecall(request(view));
    expect((await service.getRecallSession(view.session.id)).state).toBe('completed');
    expect(await one.recallCards.get(ids[1])).toBeDefined();
  });

  it('starts the next available word if the entire old checkpoint lost its members', async () => {
    const old = await start(1);
    await one.wordbookMembers.delete([book, ids[0]]);
    await appendWordbookMembers(one, book, [ids[1]]);
    const current = ready(await service.startRecallSession(book));
    expect(current.current.wordId).toBe(ids[1]);
    expect(current.session.id).not.toBe(old.session.id);
    expect((await service.getRecallSession(old.session.id)).state).toBe('completed');
  });

  it('keeps the starting book on switch, resumes on return, and reports deletion', async () => {
    const view = await start(1);
    const books = createWordbookService(one);
    const other = await books.createWordbook('B');
    await books.setActiveWordbook(other.id);
    expect((await service.getRecallSession(view.session.id)).state).toBe('book-changed');
    await expect(service.rateRecall(request(view))).rejects.toMatchObject({ code: 'stale-operation' });
    expect(await service.startRecallSession(other.id)).toBeNull();
    await books.setActiveWordbook(book);
    expect((await service.startRecallSession(book))?.session.id).toBe(view.session.id);
    await books.deleteWordbook(book);
    expect((await service.resumeRecallSession(view.session.id)).state).toBe('book-deleted');
    await expect(service.rateRecall(request(view))).rejects.toMatchObject({ code: 'stale-operation' });
    expect(await one.recallReviews.count()).toBe(0);
  });

  it('retains a cross-book review while another live book owns it, excluding foreign new members', async () => {
    const other = await createWordbookService(one).createWordbook('B');
    await appendWordbookMembers(one, book, [ids[0]]);
    await appendWordbookMembers(one, other.id, ids.slice(0, 2));
    await seedLearned(ids[0], +at);
    await createSettingsService(one).updateSettings({ reviewAcrossWordbooks: true });
    const view = ready(await service.startRecallSession(book));
    expect(view.session.queue).toEqual([{ wordId: ids[0], task: 'review' }]);
    await one.wordbookMembers.delete([book, ids[0]]);
    expect(ready(await service.getRecallSession(view.session.id)).current.wordId).toBe(ids[0]);
    await one.wordbookMembers.delete([other.id, ids[0]]);
    expect((await service.getRecallSession(view.session.id)).state).toBe('completed');
  });

  it('uses a separate early session and rejects an early request that has since become due', async () => {
    await appendWordbookMembers(one, book, ids.slice(0, 2));
    await seedLearned();
    const early = ready(await service.startRecallSession(book, [ids[0]]));
    const normal = ready(await service.startRecallSession(book));
    expect(normal.session.id).not.toBe(early.session.id);
    expect(normal.current.wordId).toBe(ids[1]);
    const scored = await service.rateRecall(request(early, 'Good'));
    expect(scored.task).toBe('earlyReview');
    const next = ready(await service.startRecallSession(book, [ids[0]]));
    at = new Date((await one.recallCards.get(ids[0]))!.fsrs.dueAt);
    await expect(service.rateRecall(request(next))).rejects.toMatchObject({ code: 'stale-operation' });
    expect(await one.recallReviews.count()).toBe(1);
  });

  it('keeps scoped checkpoints separate when the cross-book setting changes', async () => {
    const local = await start(1);
    await createSettingsService(one).updateSettings({ reviewAcrossWordbooks: true });
    expect((await service.getRecallSession(local.session.id)).state).toBe('scope-changed');
    await expect(service.rateRecall(request(local))).rejects.toMatchObject({ code: 'stale-operation' });
    const crossBook = ready(await service.startRecallSession(book));
    expect(crossBook.session.id).not.toBe(local.session.id);
    await createSettingsService(one).updateSettings({ reviewAcrossWordbooks: false });
    expect(ready(await service.startRecallSession(book)).session.id).toBe(local.session.id);
  });
});

describe('atomic recall scoring', () => {
  it('serializes concurrent starts, double clicks and exact retries across database connections', async () => {
    await appendWordbookMembers(one, book, ids.slice(0, 2));
    const other = createRecallSessionService(two, () => at);
    const [a, b] = await Promise.all([service.startRecallSession(book), other.startRecallSession(book)]);
    expect(ready(a).current.operationId).toBe(ready(b).current.operationId);
    const input = request(ready(a));
    const results = await Promise.all([service.rateRecall(input), other.rateRecall(input), service.rateRecall(input)]);
    expect(results[1]).toEqual(results[0]);
    expect(await service.rateRecall(input)).toEqual(results[0]);
    expect(await one.learningSessions.get(input.sessionId)).toMatchObject({ position: 1, activeDurationMs: 500 });
    expect((await one.recallCards.get(ids[0]))?.fsrs.reps).toBe(1);
    expect(await one.recallReviews.count()).toBe(1);
  });

  it('only commits the winning grade in a conflict, including on a completed session', async () => {
    const view = await start(1);
    const other = createRecallSessionService(two, () => at);
    const results = await Promise.allSettled([service.rateRecall(request(view, 'Good')), other.rateRecall(request(view, 'Easy'))]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(r => r.status === 'rejected')).toMatchObject({ reason: { code: 'stale-operation' } });
    expect(await one.recallReviews.count()).toBe(1);
    expect((await service.getRecallSession(view.session.id)).state).toBe('completed');
  });

  it('invalidates competing presentations of the same learned card even when both are still eligible', async () => {
    await seedLearned();
    await appendWordbookMembers(one, book, [ids[0]]);
    const other = createRecallSessionService(two, () => at);
    const a = ready(await service.startRecallSession(book, [ids[0]]));
    const b = ready(await other.startRecallSession(book, [ids[0]]));
    const results = await Promise.allSettled([service.rateRecall(request(a, 'Easy')), other.rateRecall(request(b, 'Easy'))]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(r => r.status === 'rejected')).toMatchObject({ reason: { code: 'stale-operation' } });
    expect((await one.recallCards.get(ids[0]))?.reviewCount).toBe(1);
  });

  it('rejects an old retention preview and a stale request when another task consumes the daily allowance', async () => {
    const view = await start(2);
    await createSettingsService(one).updateSettings({ desiredRetention: 0.95 });
    await expect(service.rateRecall(request(view))).rejects.toMatchObject({ code: 'stale-operation' });
    const fresh = ready(await service.getRecallSession(view.session.id));
    await one.dailyPlans.put({ studyDate: view.session.studyDate, newWordTarget: 1, reviewTarget: 100, spellingTarget: 0 });
    await one.recallReviews.put({ id: 'other', wordId: ids[5], sessionId: 'elsewhere', reviewedAt: +at,
      studyDate: view.session.studyDate, task: 'new', rating: 'Again' });
    await expect(service.rateRecall(request(fresh))).rejects.toMatchObject({ code: 'stale-operation' });
    expect((await service.getRecallSession(view.session.id)).state).toBe('completed');
    expect(await one.recallCards.count()).toBe(0);
  });

  it('prepares FSRS outside the transaction and detects a settings change during initialization', async () => {
    const view = await start(1);
    const original = fsrsModule.createFsrsAdapter;
    vi.spyOn(fsrsModule, 'createFsrsAdapter').mockImplementationOnce(async retention => {
      expect(Dexie.currentTransaction).toBeNull();
      await createSettingsService(two).updateSettings({ desiredRetention: 0.8 });
      return original(retention);
    });
    await expect(service.rateRecall(request(view))).rejects.toMatchObject({ code: 'settings-changed' });
    expect(await two.recallCards.count()).toBe(0);
    expect(await two.recallReviews.count()).toBe(0);
    expect(await two.learningSessions.get(view.session.id)).toEqual(view.session);
    const fresh = ready(await service.getRecallSession(view.session.id));
    await service.rateRecall(request(fresh));
    expect((await two.recallCards.get(ids[0]))?.fsrs.reps).toBe(1);
  });

  it('rolls back the card and review when the final checkpoint write fails, then accepts the same retry', async () => {
    const view = await start(1);
    vi.spyOn(one.learningSessions, 'put').mockRejectedValueOnce(new Error('checkpoint failure'));
    await expect(service.rateRecall(request(view))).rejects.toThrow('checkpoint failure');
    expect(await two.recallCards.count()).toBe(0);
    expect(await two.recallReviews.count()).toBe(0);
    expect(await two.learningSessions.get(view.session.id)).toEqual(view.session);
    await service.rateRecall(request(view));
    expect(await two.recallReviews.count()).toBe(1);
  });

  it('rolls back membership reconciliation and an existing card when the review insert fails', async () => {
    await appendWordbookMembers(one, book, ids.slice(0, 2));
    await seedLearned(ids[0], +at);
    await seedLearned(ids[1], +at);
    const view = ready(await service.startRecallSession(book));
    const originalCard = await two.recallCards.get(view.current.wordId);
    await two.wordbookMembers.delete([book, view.session.queue[1].wordId]);
    vi.spyOn(one.recallReviews, 'add').mockRejectedValueOnce(new Error('review failure'));
    await expect(service.rateRecall(request(view))).rejects.toThrow('review failure');
    expect(await two.recallCards.get(view.current.wordId)).toEqual(originalCard);
    expect(await two.recallReviews.count()).toBe(0);
    expect(await two.learningSessions.get(view.session.id)).toEqual(view.session);
    await service.rateRecall(request(view));
    expect(await two.learningSessions.get(view.session.id)).toMatchObject({ status: 'completed', position: 1 });
  });

  it('does not touch spelling tables or accept a spelling session ID', async () => {
    const view = await start(1);
    const wordId = ids[0];
    const fsrs = (await fsrsModule.createFsrsAdapter()).newCard(wordId, at);
    const spelling = { wordId, fsrs, status: 'unpracticed' as const, consecutiveFirstTryWithoutHints: 0 };
    const spellingSession = { ...view.session, id: 'spell', mode: 'spelling' as const,
      spellingMode: 'manual' as const, queue: [wordId] };
    const spellingReview = { id: 'previous', wordId, sessionId: 'spell', reviewedAt: +at,
      rating: 'Good' as const, studyDate: view.session.studyDate };
    await one.spellingCards.put(spelling);
    await one.spellingReviews.put(spellingReview);
    await one.learningSessions.add(spellingSession);
    await expect(service.rateRecall({ ...request(view), sessionId: 'spell' })).rejects.toMatchObject({ code: 'session-not-found' });
    await service.rateRecall(request(view, 'Again'));
    expect(await one.spellingCards.toArray()).toEqual([spelling]);
    expect(await one.spellingReviews.toArray()).toEqual([spellingReview]);
    expect(await one.learningSessions.get('spell')).toEqual(spellingSession);
  });
});

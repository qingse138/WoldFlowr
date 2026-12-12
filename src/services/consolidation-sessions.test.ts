import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { hasAppWrites } from '../lib/app-writes';
import { createWordId } from '../lib/word-identity';
import type { RecallRating } from '../types';
import type { ConsolidationRating } from '../types/consolidation';
import { createBackupService } from './backup';
import { createConsolidationService, type ConsolidationView } from './consolidation-sessions';
import { createDailyRecallPlanService } from './daily-recall-plan';
import { createRecallSessionService } from './recall-sessions';
import { createWordbookService } from './wordbooks';

function current(view: ConsolidationView | null) {
  if (view?.state !== 'ready') throw new Error(`Expected an active presentation, got ${view?.state}`);
  return view.current;
}

describe('independent consolidation practice', () => {
  let database: WordFlowDatabase;
  let service: ReturnType<typeof createConsolidationService>;
  let time: Date;
  let bookId: string;
  const words = ['alpha', 'bravo', 'charlie', 'delta', 'echo'].map(createWordId);
  const studyDate = '2026-12-10';
  const clock = () => time;

  async function learn(indices: number[]) {
    const recall = createRecallSessionService(database, clock);
    let view = await recall.startSelectedRecallSession(bookId, indices.map(index => words[index]));
    while (view?.state === 'ready') {
      await recall.rateRecall({ sessionId: view.session.id, operationId: view.current.operationId, rating: 'Easy' });
      view = await recall.getRecallSession(view.session.id);
    }
  }

  beforeEach(async () => {
    database = new WordFlowDatabase(crypto.randomUUID());
    time = new Date(2026, 11, 11, 3, 58);
    service = createConsolidationService(database, clock);
    const wordbooks = createWordbookService(database);
    bookId = (await wordbooks.createWordbook('test')).id;
    await database.wordbookMembers.bulkAdd(words.map((wordId, position) => ({ wordbookId: bookId, wordId, position })));
  });

  afterEach(async () => { await database.delete(); });

  async function start() {
    const view = await service.startConsolidationSession({ studyDate, wordbookId: bookId }, 0);
    if (!view) throw new Error('Missing consolidation session');
    return view;
  }

  function score(view: ConsolidationView, rating: RecallRating, activeDurationMs = 50) {
    return service.rateConsolidation({ sessionId: view.session.id, operationId: current(view).operationId, rating, activeDurationMs },
      view.generation);
  }

  it('handles spaced repeats and unlimited rounds without altering FSRS, either ledger or daily progress', async () => {
    await learn([0, 1, 2, 3, 4]);
    const recalled = await database.recallCards.get(words[0]);
    if (!recalled) throw new Error('Missing seeded recall card');
    await database.spellingCards.add({ wordId: recalled.wordId, fsrs: recalled.fsrs, status: 'correct',
      consecutiveFirstTryWithoutHints: 1 });
    await database.spellingReviews.add({ id: 'spell', wordId: recalled.wordId, sessionId: 'prior-spelling', studyDate,
      reviewedAt: +clock(), rating: 'Good' });
    const daily = createDailyRecallPlanService(database, clock);
    await daily.updateDailyRecallPlan({ newWordTarget: 0, reviewTarget: 0 });
    const plan = await daily.getDailyRecallPlan();
    const unaffected = [database.recallCards, database.recallReviews, database.learningSessions, database.dailyPlans,
      database.spellingCards, database.spellingReviews];
    const before = await Promise.all(unaffected.map(table => table.toArray()));

    let view = await start();
    const id = view.session.id;
    const next = async () => { view = await service.getConsolidationSession(id); return current(view).wordId; };
    const order = [current(view).wordId];
    await score(view, 'Again', 100_000);
    for (let index = 0; index < 3; index++) {
      order.push(await next());
      await score(view, 'Good');
    }
    order.push(await next());
    expect(order).toEqual([words[0], words[1], words[2], words[3], words[0]]);
    await score(view, 'Hard');
    expect(await next()).toBe(words[4]);
    await score(view, 'Hard');
    expect(await next()).toBe(words[0]);
    await score(view, 'Easy');
    expect(await service.getConsolidationSession(id)).toMatchObject({ state: 'completed', current: null });
    expect(await service.getConsolidationSummary(id)).toMatchObject({ scoredCount: 7, uniqueWordCount: 5,
      ratings: { Again: 1, Hard: 2, Good: 3, Easy: 1 }, activeDurationMs: 60_300 });
    expect(await service.getConsolidationDailyStats(studyDate, studyDate)).toEqual([{
      studyDate, roundCount: 1, scoredCount: 7, uniqueWordCount: 5, ratings: { Again: 1, Hard: 2, Good: 3, Easy: 1 },
      activeDurationMs: 60_300,
    }]);

    let previous = id;
    for (let round = 0; round < 3; round++) {
      let fresh = await service.startNewConsolidationRound(previous, 0);
      if (!fresh) throw new Error('Missing repeated round');
      expect(fresh.session.id).not.toBe(previous);
      expect(fresh.session.snapshot).toHaveLength(5);
      previous = fresh.session.id;
      while (fresh.state === 'ready') {
        await score(fresh, 'Easy');
        fresh = await service.getConsolidationSession(previous);
      }
      expect(fresh.state).toBe('completed');
    }
    expect(await Promise.all(unaffected.map(table => table.toArray()))).toEqual(before);
    expect(await daily.getDailyRecallPlan()).toEqual(plan);
  });

  it('resumes a lone word explicitly, retains the original day and never grants new candidate eligibility', async () => {
    await learn([0]);
    const view = await start();
    const id = view.session.id;
    await score(view, 'Again');
    time = new Date(2026, 11, 11, 4, 0);
    expect((await service.getConsolidationCandidates()).items).toEqual([]);
    await expect(service.startConsolidationSession({ wordbookId: bookId, studyDate }, 0))
      .rejects.toMatchObject({ code: 'study-date-changed' });
    database.close();
    await database.open();
    expect((await service.listResumableConsolidationSessions()).map(row => row.id)).toEqual([id]);
    const paused = await service.resumeConsolidationSession(id, 0);
    expect(paused).toMatchObject({ state: 'awaiting-continuation', currentStudyDate: '2026-12-11', session: { studyDate } });
    if (paused.state !== 'awaiting-continuation') throw new Error('Missing pause state');
    await expect(service.rateConsolidation({ sessionId: id, operationId: paused.continuationOperationId, rating: 'Good' }, 0))
      .rejects.toMatchObject({ code: 'stale-operation' });
    const resumed = await service.resumeConsolidationSession(id, 0, paused.continuationOperationId);
    expect(current(await service.getConsolidationSession(id))).toEqual(current(resumed));
    expect(await score(resumed, 'Good')).toMatchObject({ studyDate: '2026-12-11', sessionId: id });
    expect((await service.getConsolidationCandidates()).items).toEqual([]);
    await expect(service.startNewConsolidationRound(id, 0)).rejects.toMatchObject({ code: 'study-date-changed' });
    expect((await service.getConsolidationDailyStats(studyDate, '2026-12-11')).map(row => row.studyDate))
      .toEqual([studyDate, '2026-12-11']);
  });

  it.each([999, 1000, 1001, 1999, 2000, 2001])('aggregates %i nonconsecutive same-day scores across batches and date edges', async count => {
    const ratings = ['Again', 'Hard', 'Good', 'Easy'] as const;
    function row(day: string, index: number): ConsolidationRating {
      return { id: `${index * 13 + 7}-${day}`, studyDate: day, wordId: createWordId(`word${index % 7}`),
        sessionId: `round-${index % 3}`, position: index, rating: ratings[index % 4],
        activeDurationMs: 5 + index % 2, ratedAt: Date.UTC(2028, 0, 1) - index };
    }
    await database.consolidationRatings.bulkAdd([
      ...Array.from({ length: count }, (_, i) => row('2028-02-29', i)),
      row('2028-02-28', 3), row('2028-03-01', 3),
      ...Array.from({ length: 2_100 }, (_, i) => row(i % 2 ? '2028-02-27' : '2028-03-02', i)),
    ]);
    const middle = { studyDate: '2028-02-29', scoredCount: count, uniqueWordCount: 7, roundCount: 3,
      activeDurationMs: 5 * count + Math.floor(count / 2),
      ratings: { Again: Math.floor((count + 3) / 4), Hard: Math.floor((count + 2) / 4),
        Good: Math.floor((count + 1) / 4), Easy: Math.floor(count / 4) } };
    const edge = { scoredCount: 1, uniqueWordCount: 1, roundCount: 1, activeDurationMs: 6,
      ratings: { Again: 0, Hard: 0, Good: 0, Easy: 1 } };
    expect(await service.getConsolidationDailyStats('2028-02-29', '2028-02-29')).toEqual([middle]);
    time = new Date(2027, 11, 31);
    expect(await service.getConsolidationDailyStats('2028-02-28', '2028-03-01')).toEqual([
      { studyDate: '2028-02-28', ...edge }, middle, { studyDate: '2028-03-01', ...edge },
    ]);
  });

  it('keeps the initial snapshot when learning changes and skips removed or reset entries', async () => {
    await learn([0, 1, 2]);
    const view = await start();
    const id = view.session.id;
    await learn([3, 4]);
    await database.wordbookMembers.delete([bookId, words[0]]);
    await database.recallCards.delete(words[1]);
    await expect(score(view, 'Good')).rejects.toMatchObject({ code: 'stale-operation' });
    const resumed = await service.resumeConsolidationSession(id, 0);
    expect(resumed.session.snapshot.map(row => row.wordId)).toEqual(words.slice(0, 3));
    expect(resumed.session.pending).toEqual([words[2]]);
    await score(resumed, 'Good');
    const next = await service.startNewConsolidationRound(id, 0);
    expect(next?.session.snapshot.map(row => row.wordId)).toEqual(words.slice(2));
  });

  it('converges concurrent starts and replays an existing request after scoring or rollover', async () => {
    await learn([0, 1]);
    const input = { studyDate, wordbookId: bookId, order: 'random' as const };
    const requestId = crypto.randomUUID();
    const peer = new WordFlowDatabase(database.name);
    try {
      const other = createConsolidationService(peer, clock);
      const [one, two] = await Promise.all([
        service.startConsolidationSession(input, 0, requestId),
        other.startConsolidationSession({ ...input }, 0, requestId),
      ]);
      expect(one).toEqual(two);
      if (!one) throw new Error('No consolidation session');
      await score(one, 'Again');
      await score(await service.getConsolidationSession(one.session.id), 'Good');
      time = new Date(2026, 11, 11, 4, 0);
      await expect(other.startConsolidationSession(input, 0, requestId)).resolves.toMatchObject({
        state: 'ready', currentStudyDate: '2026-12-11', session: { id: one.session.id, position: 2 },
      });
      await expect(other.startConsolidationSession({ ...input, selection: 'review' }, 0, requestId))
        .rejects.toMatchObject({ code: 'request-conflict' });
      expect(await database.consolidationSessions.count()).toBe(1);
      await database.runtimeState.put({ id: 'generation', value: 1 });
      await expect(other.startConsolidationSession(input, 0, requestId)).rejects.toMatchObject({ code: 'generation-changed' });
    } finally {
      peer.close();
    }
  });

  it('gives an occupied request precedence over round-active for a different source', async () => {
    await learn([0]);
    const first = await start();
    await score(first, 'Good');
    const requestId = crypto.randomUUID();
    const second = await service.startNewConsolidationRound(first.session.id, 0, requestId);
    if (!second) throw new Error('No successor');
    await expect(service.startNewConsolidationRound(second.session.id, 0, requestId))
      .rejects.toMatchObject({ code: 'request-conflict' });
    await expect(service.startNewConsolidationRound(second.session.id, 0, crypto.randomUUID()))
      .rejects.toMatchObject({ code: 'round-active' });
    await expect(service.startNewConsolidationRound(second.session.id, 0)).rejects.toMatchObject({ code: 'round-active' });
    expect(await service.startNewConsolidationRound(first.session.id, 0, requestId)).toEqual(second);
    expect(await database.consolidationSessions.toCollection().primaryKeys()).toEqual([first.session.id, second.session.id].sort());
    await database.runtimeState.put({ id: 'generation', value: 1 });
    await expect(service.startNewConsolidationRound(second.session.id, 0, requestId))
      .rejects.toMatchObject({ code: 'generation-changed' });
  });

  it('replays successor creation by request and preserves keyed sessions in a v4 restore', async () => {
    await learn([0]);
    const first = await start();
    await score(first, 'Good');
    const requestId = crypto.randomUUID();
    const [one, two] = await Promise.all([
      service.startNewConsolidationRound(first.session.id, 0, requestId),
      service.startNewConsolidationRound(first.session.id, 0, requestId),
    ]);
    expect(one).toEqual(two);
    if (!one) throw new Error('No successor');
    await score(one, 'Easy');
    await expect(service.startNewConsolidationRound(one.session.id, 0, requestId)).rejects.toMatchObject({ code: 'request-conflict' });
    await expect(service.startConsolidationSession({ wordbookId: bookId, studyDate }, 0, requestId))
      .rejects.toMatchObject({ code: 'request-conflict' });
    const second = await service.startNewConsolidationRound(one.session.id, 0, crypto.randomUUID());
    expect(second?.session.id).not.toBe(one.session.id);
    const backup = createBackupService(database, clock);
    const file = await backup.exportBackup();
    const incoming = await backup.validateBackup(file.text);
    const target = new WordFlowDatabase(crypto.randomUUID());
    try {
      const restore = createBackupService(target, clock);
      const preparation = await restore.prepareRestore(await restore.validateBackup(file.text));
      await restore.restoreBackup(preparation, true);
      expect(incoming.preview.counts).toMatchObject({ consolidationSessions: 3, consolidationRatings: 2 });
      await expect(createConsolidationService(target, clock).startNewConsolidationRound(first.session.id, 1, requestId))
        .resolves.toMatchObject({ state: 'completed', session: { id: one.session.id } });
    } finally {
      await target.delete();
    }
  });

  it('preserves the three-word gap after a planned intervening word is removed when another word is still available', async () => {
    await learn([0, 1, 2, 3, 4]);
    const started = await start();
    const id = started.session.id;
    await score(started, 'Again');
    const first = await service.getConsolidationSession(id);
    expect(current(first).wordId).toBe(words[1]);
    await score(first, 'Good');
    await database.wordbookMembers.delete([bookId, words[2]]);
    const second = await service.getConsolidationSession(id);
    expect(current(second).wordId).toBe(words[3]);
    await score(second, 'Good');
    const third = await service.getConsolidationSession(id);
    expect(current(third).wordId).toBe(words[4]);
    await score(third, 'Good');
    expect(current(await service.getConsolidationSession(id)).wordId).toBe(words[0]);
  });

  it('serializes concurrent scores by operation, rolls back failures and rejects stale generations', async () => {
    await learn([0, 1]);
    const view = await start();
    const id = view.session.id;
    const peer = new WordFlowDatabase(database.name);
    try {
      const other = createConsolidationService(peer, clock);
      const input = { sessionId: id, operationId: current(view).operationId, rating: 'Good' as const, activeDurationMs: 550 };
      const first = service.rateConsolidation(input, 0);
      expect(hasAppWrites()).toBe(true);
      const [one, two] = await Promise.all([first, other.rateConsolidation({ ...input, activeDurationMs: 900 }, 0)]);
      expect(one).toEqual(two);
      await expect(other.rateConsolidation({ ...input, rating: 'Easy' }, 0)).rejects.toMatchObject({ code: 'stale-operation' });
      expect(await database.consolidationRatings.count()).toBe(1);
      const pending = await other.getConsolidationSession(id);

      const put = IDBObjectStore.prototype.put;
      const failure = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
        if (this.name === database.consolidationSessions.name) throw new Error('checkpoint write failed');
        return put.call(this, value, key);
      });
      try {
        await expect(score(pending, 'Good')).rejects.toThrow('checkpoint write failed');
      } finally {
        failure.mockRestore();
      }
      expect(await peer.consolidationRatings.count()).toBe(1);
      expect(await other.getConsolidationSession(id)).toEqual(pending);
      await database.runtimeState.put({ id: 'generation', value: 1 });
      await expect(score(pending, 'Good')).rejects.toMatchObject({ code: 'generation-changed' });
      await expect(other.rateConsolidation(input, 0)).rejects.toMatchObject({ code: 'generation-changed' });
      expect(await peer.consolidationRatings.count()).toBe(1);
      expect(hasAppWrites()).toBe(false);
    } finally {
      peer.close();
    }
  });
});

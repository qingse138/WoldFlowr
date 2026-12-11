import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { hasAppWrites } from '../lib/app-writes';
import * as fsrsAdapter from '../lib/fsrs';
import { studyDateAt } from '../lib/study-day';
import { createConsolidationService } from './consolidation-sessions';
import { createDictionaryService } from './dictionary';
import { createRecallSessionService } from './recall-sessions';
import { createSettingsService } from './settings';
import {
  createSpellingRequestId, createSpellingSessionService, type SpellingSessionView, type StartSpelling, type SubmitSpelling,
} from './spelling-sessions';
import { createSpellingStatisticsService } from './spelling-stats';
import { createWordbookService } from './wordbooks';

const alpha = 'word:v1:Alpha';
const bravo = 'word:v1:bravo';
const charlie = 'word:v1:charlie';
let database: WordFlowDatabase;
let service: ReturnType<typeof createSpellingSessionService>;
let books: ReturnType<typeof createWordbookService>;
let bookId: string;
let time: Date;
const clock = () => time;

beforeEach(async () => {
  database = new WordFlowDatabase(crypto.randomUUID());
  service = createSpellingSessionService(database, clock);
  time = new Date(2026, 11, 11, 3, 58);
  books = createWordbookService(database);
  bookId = (await books.createWordbook('Spelling')).id;
  const words = [alpha, bravo, charlie] as const;
  await database.wordbookMembers.bulkAdd(words.map((wordId, position) => ({ wordId, wordbookId: bookId, position })));
});
afterEach(async () => { await database.delete(); });

function manual(...wordIds: Array<typeof alpha | typeof bravo | typeof charlie>): StartSpelling {
  return { requestId: createSpellingRequestId(), wordbookId: bookId, studyDate: studyDateAt(time),
    selection: 'manual', prompt: 'dictation', wordIds };
}

function ready(view: SpellingSessionView | null) {
  if (view?.state !== 'ready') throw new Error(`Expected a question, got ${view?.state}`);
  return view;
}

function answer(view: ReturnType<typeof ready>, value: string, activeDurationMs = 500): SubmitSpelling {
  return { sessionId: view.session.id, operationId: view.current.operationId, answer: value, activeDurationMs };
}

it('rejects a replay whose saved checkpoint has not advanced', async () => {
  const view = ready(await service.startSpellingSession(manual(alpha, bravo), 0));
  const input = answer(view, 'Alpha');
  const { review } = await service.submitSpellingAnswer(input, 0);
  await database.learningSessions.put(view.session);
  await expect(service.submitSpellingAnswer(input, 0)).rejects.toMatchObject({ code: 'stale-operation' });
  expect(await database.learningSessions.get(view.session.id)).toEqual(view.session);
  expect(await database.spellingReviews.toArray()).toEqual([review]);
});

it('rejects both replay and request reuse when a new review has lost its session', async () => {
  const request = manual(alpha, bravo);
  const view = ready(await service.startSpellingSession(request, 0));
  const input = answer(view, 'Alpha');
  const { review } = await service.submitSpellingAnswer(input, 0);
  await database.learningSessions.delete(view.session.id);
  await expect(service.submitSpellingAnswer(input, 0)).rejects.toMatchObject({ code: 'stale-operation' });
  await expect(service.startSpellingSession(request, 0)).rejects.toMatchObject({ code: 'request-conflict' });
  expect(await database.learningSessions.count()).toBe(0);
  expect(await database.spellingReviews.toArray()).toEqual([review]);
  expect(await database.spellingCards.get(alpha)).toMatchObject({ fsrs: { reps: 1 } });
});

it('checks both statistics endpoints against the real calendar and supports an inclusive single day', async () => {
  const { getSpellingStatistics } = createSpellingStatisticsService(database);
  for (const date of ['2026-02-29', '2026-02-31', '2028-02-30', '2026-04-31', '2026-13-01', '2026-01-00']) {
    expect(() => getSpellingStatistics({ from: date })).toThrow(expect.objectContaining({ code: 'invalid-input' }));
    expect(() => getSpellingStatistics({ through: date })).toThrow(expect.objectContaining({ code: 'invalid-input' }));
  }
  expect(() => getSpellingStatistics({ from: '2028-03-01', through: '2028-02-29' }))
    .toThrow(expect.objectContaining({ code: 'invalid-input' }));
  time = new Date(2028, 1, 29, 12);
  const leap = ready(await service.startSpellingSession(manual(alpha), 0));
  await service.submitSpellingAnswer(answer(leap, 'Alpha'), 0);
  time = new Date(2028, 2, 1, 12);
  const march = ready(await service.startSpellingSession(manual(bravo), 0));
  await service.submitSpellingAnswer(answer(march, 'bravo'), 0);
  expect(await getSpellingStatistics({ from: '2028-02-29', through: '2028-02-29' }))
    .toMatchObject({ scoredCount: 1, days: [{ studyDate: '2028-02-29', scoredCount: 1 }] });
  expect(await getSpellingStatistics({ from: '2026-02-28', through: '2028-04-30' })).toMatchObject({ scoredCount: 2 });
});

it('uses independent FSRS and ledgers, and handles three consecutive unassisted answers and both resets', async () => {
  await createSettingsService(database).updateSettings({ desiredRetention: 0.85, pronunciation: 'en-US' });
  const recall = createRecallSessionService(database, clock);
  const originalRecall = await recall.startSelectedRecallSession(bookId, [alpha, bravo]);
  if (originalRecall?.state !== 'ready') throw new Error('No recall session');
  await recall.rateRecall({ sessionId: originalRecall.session.id, operationId: originalRecall.current.operationId, rating: 'Good' });
  const cons = createConsolidationService(database, clock);
  const consolidation = await cons.startConsolidationSession({ wordbookId: bookId, studyDate: studyDateAt(time) }, 0);
  if (consolidation?.state !== 'ready') throw new Error('No consolidation session');
  await cons.rateConsolidation({ sessionId: consolidation.session.id, operationId: consolidation.current.operationId, rating: 'Again' }, 0);
  await service.updateDailySpellingPlan(2, studyDateAt(time), 0);
  const unaffected = [database.recallCards, database.recallReviews, database.dailyPlans,
    database.consolidationSessions, database.consolidationRatings];
  const before = await Promise.all(unaffected.map(table => table.toArray()));
  const recallCheckpoint = await database.learningSessions.get(originalRecall.session.id);
  const adapter = await fsrsAdapter.createFsrsAdapter(0.85);
  let fsrs = adapter.newCard(alpha, time);

  for (let streak = 1; streak <= 3; streak++) {
    const view = ready(await service.startSpellingSession(manual(alpha), 0));
    expect(view.current.prompt).toEqual({ kind: 'dictation', pronunciation: { wordId: alpha, accent: 'en-US' }, fallback: null });
    const result = await service.submitSpellingAnswer(answer(view, '  ALPHA  '), view.generation);
    fsrs = adapter.review(alpha, fsrs, 'Good', time);
    expect(result).toMatchObject({ review: { rating: 'Good' }, comparison: { correct: true } });
    expect(await database.spellingCards.get(alpha)).toEqual({ wordId: alpha, fsrs,
      consecutiveFirstTryWithoutHints: streak, status: streak < 3 ? 'correct' : 'mastered' });
    expect(await service.getSpellingSession(view.session.id)).toMatchObject({ state: 'completed' });
    time = new Date(+time + 1000);
  }
  const hinted = ready(await service.startSpellingSession(manual(alpha), 0));
  expect(await service.getSpellingHint(answer(hinted, 'alpha'), 'partial-letters', 0))
    .toMatchObject({ hintsUsed: ['partial-letters'] });
  expect((await service.submitSpellingAnswer(answer(hinted, 'alpha'), 0)).review.rating).toBe('Hard');
  expect(await database.spellingCards.get(alpha)).toMatchObject({ status: 'correct', consecutiveFirstTryWithoutHints: 0 });
  const good = ready(await service.startSpellingSession(manual(alpha), 0));
  await service.submitSpellingAnswer(answer(good, 'alpha'), 0);
  const wrong = ready(await service.startSpellingSession(manual(alpha), 0));
  expect((await service.submitSpellingAnswer(answer(wrong, 'alpa'), 0)).review.rating).toBe('Again');
  expect(await database.spellingCards.get(alpha)).toMatchObject({ status: 'incorrect', consecutiveFirstTryWithoutHints: 0 });
  expect(await createSpellingStatisticsService(database).getSpellingStatistics({ wordbookId: bookId, from: studyDateAt(time) }))
    .toMatchObject({ scoredCount: 6, correctCount: 5, accuracy: 5 / 6, activeDurationMs: 3000,
      ratings: { Again: 1, Hard: 1, Good: 4 }, uniqueWordCount: 1, statuses: { incorrect: 1, unpracticed: 2 } });
  expect(await Promise.all(unaffected.map(table => table.toArray()))).toEqual(before);
  expect(await database.learningSessions.get(originalRecall.session.id)).toEqual(recallCheckpoint);
  expect(await service.getDailySpellingPlan()).toMatchObject({ completed: 0 });
});

it('deduplicates concurrent starts and scores and persists hints across connections and reopen', async () => {
  const peerDb = new WordFlowDatabase(database.name);
  const peer = createSpellingSessionService(peerDb, clock);
  try {
    const request = manual(alpha, bravo, alpha);
    const [first, duplicate] = await Promise.all([service.startSpellingSession(request, 0), peer.startSpellingSession(request, 0)]);
    const view = ready(first);
    expect(duplicate).toEqual(first);
    expect(view.session.queue).toEqual([alpha, bravo]);
    expect(await database.learningSessions.count()).toBe(1);
    await expect(peer.startSpellingSession({ ...request, prompt: 'translation' }, 0)).rejects.toMatchObject({ code: 'request-conflict' });
    const input = answer(view, 'alpha', 100_000);
    await service.getSpellingHint(input, 'first-letter', 0);
    await service.getSpellingHint(input, 'length', 0);
    expect(await service.getSpellingHint(input, 'first-letter', 0)).toMatchObject({ hintsUsed: ['first-letter', 'length'] });
    await service.leaveSpellingSession(view.session.id, 0);
    database.close();
    await database.open();
    expect((await peer.resumeSpellingSession(view.session.id, 0)).current).toMatchObject({
      operationId: view.current.operationId, hintsUsed: ['first-letter', 'length'],
    });
    const [score, retry] = await Promise.all([service.submitSpellingAnswer(input, 0), peer.submitSpellingAnswer(input, 0)]);
    expect(score).toEqual(retry);
    expect(score.review).toMatchObject({ rating: 'Hard', submission: { activeDurationMs: 60_000 } });
    expect(await database.spellingReviews.toArray()).toEqual([score.review]);
    expect(await database.spellingCards.get(alpha)).toMatchObject({ fsrs: { reps: 1 } });
    await expect(peer.submitSpellingAnswer({ ...input, answer: 'wrong' }, 0)).rejects.toMatchObject({ code: 'stale-operation' });
    expect(await peer.submitSpellingAnswer({ ...input, answer: '  ALPHA  ' }, 0)).toEqual(score);
    expect(await service.getSpellingSummary(view.session.id)).toMatchObject({
      scoredCount: 1, activeDurationMs: 60_000, session: { position: 1, spelling: { hintsUsed: [] } },
    });
    const restarted = await service.startSpellingSession({ ...request, requestId: createSpellingRequestId() }, 0);
    expect(restarted?.session.id).not.toBe(view.session.id);
    expect((await service.listResumableSpellingSessions()).sessions.map(row => row.id)).toEqual(
      expect.arrayContaining([view.session.id, restarted?.session.id]));
  } finally {
    peerDb.close();
  }
});

it('rolls back the card, review and checkpoint on scoring failure and rejects writes from a stale generation', async () => {
  const view = ready(await service.startSpellingSession(manual(alpha), 0));
  const input = answer(view, 'alpha');
  const fail = () => {
    expect(hasAppWrites()).toBe(true);
    throw new Error('checkpoint failed');
  };
  database.learningSessions.hook('updating', fail);
  await expect(service.submitSpellingAnswer(input, 0)).rejects.toThrow('checkpoint failed');
  database.learningSessions.hook('updating').unsubscribe(fail);
  expect(hasAppWrites()).toBe(false);
  expect(await database.spellingCards.count()).toBe(0);
  expect(await database.spellingReviews.count()).toBe(0);
  expect(await database.learningSessions.get(view.session.id)).toEqual(view.session);

  await database.runtimeState.put({ id: 'generation', value: 1 });
  const errors = await Promise.allSettled([
    service.submitSpellingAnswer(input, 0), service.getSpellingHint(input, 'length', 0), service.startSpellingSession(manual(bravo), 0),
    service.resumeSpellingSession(view.session.id, 0), service.leaveSpellingSession(view.session.id, 0),
  ]);
  expect(errors).toEqual(errors.map(() => expect.objectContaining({ status: 'rejected', reason: expect.objectContaining({ code: 'generation-changed' }) })));
  expect(await database.spellingCards.count()).toBe(0);
  expect(await database.learningSessions.get(view.session.id)).toEqual(view.session);
  expect((await service.submitSpellingAnswer(input, 1)).review.rating).toBe('Good');
});

it('uses the actual scoring day across the boundary and prevents parallel daily sessions from overspending quota', async () => {
  const dateBefore = studyDateAt(time);
  await service.updateDailySpellingPlan(2, dateBefore, 0);
  const start = (studyDate: string) => service.startSpellingSession({
    requestId: createSpellingRequestId(), selection: 'daily', prompt: 'dictation', wordbookId: bookId, studyDate,
  }, 0);
  const round = ready(await start(dateBefore));
  const peer = ready(await start(dateBefore));
  await service.submitSpellingAnswer(answer(round, 'alpha'), 0);
  expect(await service.getDailySpellingPlan()).toMatchObject({ completed: 1, remaining: 1 });
  await expect(service.submitSpellingAnswer(answer(peer, 'alpha'), 0)).rejects.toMatchObject({ code: 'stale-operation' });
  const next = ready(await service.getSpellingSession(round.session.id));
  expect(next.current.wordId).toBe(bravo);
  time = new Date(2026, 11, 11, 4, 0);
  const dateAfter = studyDateAt(time);
  expect(dateAfter).not.toBe(dateBefore);
  await expect(start(dateBefore)).rejects.toMatchObject({ code: 'study-date-changed' });
  expect(await service.resumeSpellingSession(round.session.id, 0)).toMatchObject({ state: 'quota-reached' });
  await service.updateDailySpellingPlan(1, dateAfter, 0);
  expect(await service.resumeSpellingSession(round.session.id, 0)).toMatchObject({
    state: 'ready', current: { operationId: next.current.operationId }, session: { studyDate: dateBefore },
  });
  const newDayOther = ready(await start(dateAfter));
  expect(newDayOther.current.wordId).toBe(bravo);
  expect((await service.submitSpellingAnswer(answer(next, 'bravo'), 0)).review.studyDate).toBe(dateAfter);
  expect(await service.getDailySpellingPlan()).toMatchObject({ completed: 1, remaining: 0 });
  await expect(service.submitSpellingAnswer(answer(newDayOther, 'bravo'), 0)).rejects.toMatchObject({ code: 'stale-operation' });
  const manualRound = ready(await service.startSpellingSession(manual(charlie), 0));
  expect((await service.submitSpellingAnswer(answer(manualRound, 'charlie'), 0)).review.rating).toBe('Good');
  expect(await service.getDailySpellingPlan()).toMatchObject({ completed: 1, remaining: 0 });
  expect(await database.spellingReviews.orderBy('studyDate').toArray()).toMatchObject([
    { studyDate: dateBefore }, { studyDate: dateAfter }, { studyDate: dateAfter },
  ]);
});

it('rejects stale retention during scheduler setup and schedules a same-intent retry under current settings', async () => {
  const view = ready(await service.startSpellingSession(manual(alpha), 0));
  let release!: () => void;
  let signalEntered!: () => void;
  const pause = new Promise<void>(resolve => { release = resolve; });
  const entered = new Promise<void>(resolve => { signalEntered = resolve; });
  const original = fsrsAdapter.createFsrsAdapter;
  const spy = vi.spyOn(fsrsAdapter, 'createFsrsAdapter').mockImplementationOnce(async retention => {
    signalEntered();
    await pause;
    return original(retention);
  });
  try {
    const input = answer(view, 'alpha');
    const scoring = service.submitSpellingAnswer(input, 0);
    const rejected = expect(scoring).rejects.toMatchObject({ code: 'settings-changed' });
    await entered;
    await createSettingsService(database).updateSettings({ desiredRetention: 0.95 });
    release();
    await rejected;
    expect(await database.spellingCards.count()).toBe(0);
    expect(await database.spellingReviews.count()).toBe(0);
    expect(await database.learningSessions.get(view.session.id)).toEqual(view.session);
    await service.submitSpellingAnswer(input, 0);
    const adapter = await original(0.95);
    expect((await database.spellingCards.get(alpha))?.fsrs).toEqual(
      adapter.review(alpha, adapter.newCard(alpha, time), 'Good', time));
  } finally {
    release();
    spy.mockRestore();
  }
});

it('resumes only the origin book, advances past removed members and keeps shared history on book deletion', async () => {
  const view = ready(await service.startSpellingSession(manual(alpha, bravo, charlie), 0));
  await service.submitSpellingAnswer(answer(view, 'alpha'), 0);
  const old = ready(await service.getSpellingSession(view.session.id));
  await service.getSpellingHint(answer(old, 'bravo'), 'length', 0);
  const other = await books.createWordbook('Other');
  await database.wordbookMembers.add({ wordId: alpha, wordbookId: other.id, position: 0 });
  await books.setActiveWordbook(other.id);
  expect(await service.getSpellingSession(view.session.id)).toMatchObject({ state: 'book-changed' });
  expect((await service.listResumableSpellingSessions()).sessions).toEqual([]);
  const shared = ready(await service.startSpellingSession({ ...manual(alpha), wordbookId: other.id }, 0));
  await service.submitSpellingAnswer(answer(shared, 'alpha'), 0);
  expect(await database.spellingCards.get(alpha)).toMatchObject({ consecutiveFirstTryWithoutHints: 2, fsrs: { reps: 2 } });
  await books.setActiveWordbook(bookId);
  await books.removeWordbookWords(bookId, [bravo]);
  await expect(service.submitSpellingAnswer(answer(old, 'bravo'), 0)).rejects.toMatchObject({ code: 'stale-operation' });
  expect(await service.resumeSpellingSession(view.session.id, 0)).toMatchObject({
    state: 'ready', current: { wordId: charlie, hintsUsed: [] }, session: { queue: [alpha, bravo, charlie], position: 2 },
  });
  await books.deleteWordbook(bookId);
  expect(await service.getSpellingSession(view.session.id)).toMatchObject({ state: 'book-deleted', session: { position: 2 } });
  expect(await service.getSpellingSummary(view.session.id)).toMatchObject({ scoredCount: 1 });
  expect(await database.spellingReviews.count()).toBe(2);
});

it('returns real translation prompts and falls back to dictation when a saved prompt loses its translation', async () => {
  const dictionary = createDictionaryService(database);
  await dictionary.saveCustomWord({ word: 'Alpha', translation: ' 首行释义\n后续释义 ' });
  const view = ready(await service.startSpellingSession({ ...manual(alpha, bravo), prompt: 'translation' }, 0));
  expect(view.session.queue).toEqual([alpha]);
  expect(view.current.prompt).toEqual({ kind: 'translation', translation: '首行释义' });
  await dictionary.saveCustomWord({ word: 'Alpha', translation: '' });
  expect((await service.getSpellingSession(view.session.id)).current).toMatchObject({
    prompt: { kind: 'dictation', fallback: 'translation-unavailable', pronunciation: { wordId: alpha } },
  });
  expect((await service.submitSpellingAnswer(answer(view, 'Alpha'), 0)).review.rating).toBe('Good');
});

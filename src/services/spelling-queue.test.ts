import { afterEach, beforeEach, expect, it } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { createFsrsAdapter } from '../lib/fsrs';
import { spellingOperationId } from '../lib/spelling';
import { createDailyRecallPlanService } from './daily-recall-plan';
import { createDictionaryService } from './dictionary';
import { createRecallSessionService } from './recall-sessions';
import { createSettingsService } from './settings';
import { createSpellingQueueService } from './spelling-queue';
import { createWordImportService } from './word-import';
import { createWordbookService } from './wordbooks';

const apple = 'word:v1:Apple';
const pear = 'word:v1:pear';
const plum = 'word:v1:plum';
const kiwi = 'word:v1:kiwi';
const fig = 'word:v1:fig';
const today = '2026-12-11';
const at = new Date('2026-12-11T04:00:00');
const clock = () => at;
let database: WordFlowDatabase;
let bookId: string;
let queue: ReturnType<typeof createSpellingQueueService>;

beforeEach(async () => {
  database = new WordFlowDatabase('spelling-queue-test');
  queue = createSpellingQueueService(database, clock, () => 0);
  bookId = (await createWordbookService(database).createWordbook('Spelling')).id;
  await createWordImportService(database).importWords(bookId, ['Apple', 'pear', 'plum', 'kiwi', 'fig']);
  await createDictionaryService(database).saveCustomWord({ word: 'Apple', translation: '苹果' });
  await createDictionaryService(database).saveCustomWord({ word: 'plum', translation: '李子' });
});
afterEach(async () => { await database.delete(); });

it('selects due first, then new words, and leaves a future card out even with room', async () => {
  const adapter = await createFsrsAdapter();
  const earlier = new Date('2026-12-09T04:00:00');
  await database.spellingCards.bulkAdd([
    { wordId: kiwi, fsrs: adapter.review(kiwi, adapter.newCard(kiwi, earlier), 'Again', earlier),
      status: 'incorrect', consecutiveFirstTryWithoutHints: 0 },
    { wordId: fig, fsrs: adapter.review(fig, adapter.newCard(fig, at), 'Good', at),
      status: 'correct', consecutiveFirstTryWithoutHints: 1 },
  ]);
  expect(await queue.getDailySpellingPlan()).toMatchObject({ spellingTarget: 0, remaining: 0 });
  await queue.updateDailySpellingPlan(2, today, 0);
  expect((await queue.getSpellingCandidates({ selection: 'daily', prompt: 'dictation' })).wordIds).toEqual([kiwi, apple]);
  expect(await queue.getSpellingCandidates({ selection: 'daily', prompt: 'translation' })).toMatchObject({
    wordIds: [apple, plum], unavailableWordIds: [kiwi, pear],
  });
  await queue.updateDailySpellingPlan(8, today, 0);
  expect((await queue.getSpellingCandidates({ selection: 'daily', prompt: 'dictation' })).wordIds).toEqual([kiwi, apple, pear, plum]);
});

it('supports all explicit selections independently of quota and prompt', async () => {
  const recall = createRecallSessionService(database, clock);
  const opened = await recall.startSelectedRecallSession(bookId, [apple, plum], 0);
  if (opened?.state !== 'ready') throw new Error('No recall presentation');
  await recall.rateRecall({ sessionId: opened.session.id, operationId: opened.current.operationId, rating: 'Good' });
  const second = await recall.getRecallSession(opened.session.id);
  if (second.state !== 'ready') throw new Error('No second recall presentation');
  await recall.rateRecall({ sessionId: opened.session.id, operationId: second.current.operationId, rating: 'Good' });
  expect((await queue.getSpellingCandidates({ selection: 'randomLearned', prompt: 'dictation', limit: 1 })).wordIds).toEqual([plum]);
  expect((await queue.getSpellingCandidates({ selection: 'randomLearned', prompt: 'translation' })).wordIds).toEqual([plum, apple]);
  const adapter = await createFsrsAdapter();
  const earlier = new Date(+at - 300_000);
  await database.spellingCards.bulkAdd([
    { wordId: apple, fsrs: adapter.review(apple, adapter.newCard(apple, earlier), 'Again', earlier),
      status: 'incorrect', consecutiveFirstTryWithoutHints: 0 },
    { wordId: kiwi, fsrs: adapter.review(kiwi, adapter.newCard(kiwi, at), 'Again', at),
      status: 'incorrect', consecutiveFirstTryWithoutHints: 0 },
  ]);
  expect((await queue.getSpellingCandidates({ selection: 'unpracticed', prompt: 'dictation' })).wordIds).toEqual([pear, plum, fig]);
  expect((await queue.getSpellingCandidates({ selection: 'incorrect', prompt: 'dictation' })).wordIds).toEqual([kiwi, apple]);
  expect(await queue.getSpellingCandidates({ selection: 'manual', prompt: 'translation',
    wordIds: [plum, pear, plum, 'word:v1:missing', apple] })).toMatchObject({
    wordIds: [plum, apple], unavailableWordIds: [pear], plan: { remaining: 0 },
  });
  expect((await queue.getSpellingCandidates({ selection: 'manual', prompt: 'dictation', wordIds: [] })).wordIds).toEqual([]);
});

it('updates only the spelling target and counts distinct ordinary daily reviews regardless of session', async () => {
  await createSettingsService(database).updateSettings({ defaultDailyTargets: { newWordTarget: 17, reviewTarget: 26, spellingTarget: 4 } });
  const makeRow = (sessionId: string, wordId: typeof apple | typeof pear, source: 'daily' | 'selected') => ({
    id: spellingOperationId(sessionId, 0), sessionId, wordId, rating: 'Again' as const, reviewedAt: +at, studyDate: today,
    submission: { position: 0, source, answer: '', hintsUsed: [], activeDurationMs: 0 },
  });
  await database.spellingReviews.bulkAdd([makeRow('one', apple, 'daily'), makeRow('two', apple, 'daily'),
    makeRow('selected', pear, 'selected')]);
  const before = await createDailyRecallPlanService(database, clock).getDailyRecallPlan();
  expect(await queue.updateDailySpellingPlan(0, today, 0)).toMatchObject({ completed: 1, remaining: 0 });
  expect(await database.dailyPlans.get(today)).toEqual({ studyDate: today, newWordTarget: 17, reviewTarget: 26, spellingTarget: 0 });
  expect(await createDailyRecallPlanService(database, clock).getDailyRecallPlan()).toEqual(before);
  expect(await database.spellingReviews.count()).toBe(3);
  await expect(queue.updateDailySpellingPlan(2, '2026-12-10', 0)).rejects.toMatchObject({ code: 'study-date-changed' });
  await expect(queue.updateDailySpellingPlan(2, today, 1)).rejects.toMatchObject({ code: 'generation-changed' });
});

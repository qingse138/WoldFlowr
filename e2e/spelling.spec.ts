import { expect, type Page } from '@playwright/test';
import type { SubmitSpelling } from '../src/services/spelling-sessions';
import type { BackupTables } from '../src/types/backup';
import { buildRealDictFixture } from './dict-fixture';
import { test } from './pwa-server';
import { beginSpelling, createBook, rateFirstWord, readLearningData, software } from './pwa-ui';

function score(page: Page, input: SubmitSpelling, generation: number) {
  return page.evaluate(({ input, generation }) => window.wordFlowSpellingTest.submitSpellingAnswer(input, generation),
    { input, generation });
}

test('真实 IndexedDB 离线拼写、关闭后找回提示、双页重试及事务回滚', async ({ pages, page, context, spellingHarness }) => {
  pages.dictionary = buildRealDictFixture();
  await page.goto(pages.url + '#/settings?panel=about');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(pages.url + '#/');
  await createBook(page);
  await page.goto(pages.url + '#/');
  await rateFirstWord(page);
  await page.goto(pages.url + '#/settings?panel=about');
  await page.addScriptTag({ content: spellingHarness });
  await page.evaluate(async () => {
    const service = window.wordFlowSpellingTest;
    const { studyDate, generation } = await service.getDailySpellingPlan();
    await service.updateDailySpellingPlan(2, studyDate, generation);
  });
  const before = await readLearningData(page);
  await context.setOffline(true);

  const { view, request } = await beginSpelling(page, { selection: 'daily', prompt: 'dictation' });
  const id = view.session.id;
  expect(view.session.queue).toEqual(['word:v1:abandon', 'word:v1:ability']);
  const input = { sessionId: id, operationId: view.current.operationId, answer: '  ABANDON  ', activeDurationMs: 77_000 };
  expect(await page.evaluate(({ input, generation }) => window.wordFlowSpellingTest.getSpellingHint(input, 'first-letter', generation),
    { input, generation: view.generation })).toMatchObject({ hint: { letters: [{ letter: 'a', index: 0 }] } });
  await page.close();

  const reopen = async () => {
    const newPage = await context.newPage();
    await newPage.goto(pages.url + '#/settings?panel=about');
    await expect(software(newPage).getByText(/构建 pwa-old/)).toBeVisible();
    expect(await newPage.evaluate(() => navigator.onLine)).toBe(false);
    await newPage.addScriptTag({ content: spellingHarness });
    return newPage;
  };
  const offline = await reopen();
  const peer = await reopen();
  expect(await offline.evaluate(id => window.wordFlowSpellingTest.getSpellingSession(id), id)).toMatchObject({
    state: 'ready', current: { operationId: input.operationId, hintsUsed: ['first-letter'] },
  });
  expect(await peer.evaluate(({ request, generation }) => window.wordFlowSpellingTest.startSpellingSession(request, generation),
    { request, generation: view.generation })).toMatchObject({ session: { id } });
  const [first, duplicate] = await Promise.all([score(offline, input, view.generation), score(peer, input, view.generation)]);
  expect(first).toEqual(duplicate);
  expect(first).toMatchObject({ review: { rating: 'Hard', submission: { activeDurationMs: 60_000, hintsUsed: ['first-letter'] } },
    comparison: { correct: true } });
  expect((await readLearningData(peer)).stores.spellingReviews).toEqual([first.review]);
  await peer.close();
  await offline.close();

  const final = await reopen();
  const resumable = await final.evaluate(() => window.wordFlowSpellingTest.listResumableSpellingSessions());
  expect(resumable.sessions).toMatchObject([{ id, position: 1, activeDurationMs: 60_000 }]);
  const continued = await final.evaluate(({ id, generation }) => window.wordFlowSpellingTest.resumeSpellingSession(id, generation),
    { id, generation: resumable.generation });
  if (continued.state !== 'ready') throw new Error('Expected next offline presentation');
  expect(continued.current).toMatchObject({ wordId: 'word:v1:ability', hintsUsed: [] });
  const secondInput = { sessionId: id, answer: 'abilty', operationId: continued.current.operationId, activeDurationMs: 350 };
  const priorToFailure = await readLearningData(final);
  await final.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name !== 'user4_learningSessions') return original.call(this, value, key);
      IDBObjectStore.prototype.put = original;
      // Fail the last write on its existing primary key after the other stores have accepted their writes.
      const insertion = this.add(value, key);
      insertion.addEventListener('error', () => Reflect.set(window, 'spellingTestWriteFailure', insertion.error?.name));
      return insertion;
    };
  });
  await expect(score(final, secondInput, continued.generation)).rejects.toThrow();
  expect(await final.evaluate(() => Reflect.get(window, 'spellingTestWriteFailure'))).toBe('ConstraintError');
  expect(await readLearningData(final)).toEqual(priorToFailure);
  const second = await score(final, secondInput, continued.generation);
  expect(second.review.rating).toBe('Again');
  expect(second.comparison.characters).toContainEqual({ kind: 'missing', expected: 'i', expectedIndex: 4 });
  expect(await final.evaluate(id => window.wordFlowSpellingTest.getSpellingSummary(id), id)).toMatchObject({
    scoredCount: 2, activeDurationMs: 60_350, ratings: { Again: 1, Hard: 1, Good: 0 }, session: { status: 'completed' },
  });
  expect(await final.evaluate(() => window.wordFlowSpellingTest.getDailySpellingPlan()))
    .toMatchObject({ completed: 2, remaining: 0 });
  const after = await readLearningData(final);
  const { spellingCards, spellingReviews, learningSessions, ...otherStores } = after.stores as unknown as BackupTables;
  expect(spellingCards).toEqual([
    expect.objectContaining({ wordId: 'word:v1:abandon', status: 'correct', fsrs: expect.objectContaining({ reps: 1, state: 'learning' }) }),
    expect.objectContaining({ wordId: 'word:v1:ability', status: 'incorrect', fsrs: expect.objectContaining({ reps: 1, state: 'learning' }) }),
  ]);
  expect(spellingReviews).toEqual(expect.arrayContaining([first.review, second.review]));
  expect(spellingReviews).toHaveLength(2);
  expect(learningSessions.filter(row => row.mode === 'spelling')).toHaveLength(1);
  expect({ ...after, stores: { ...otherStores, spellingCards: [], spellingReviews: [],
    learningSessions: learningSessions.filter(row => row.mode === 'recall') } }).toEqual(before);
});

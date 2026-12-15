import { expect, type Page } from '@playwright/test';
import type { ScoreConsolidation } from '../src/services/consolidation-sessions';
import { buildRealDictFixture } from './dict-fixture';
import { test } from './pwa-server';
import { createBook, rateFirstWord, readLearningData, software } from './pwa-ui';

function rate(page: Page, input: ScoreConsolidation, generation: number) {
  return page.evaluate(({ input, generation }) => window.wordFlowConsolidationTest.rateConsolidation(input, generation),
    { input, generation });
}

test('真实 IndexedDB 离线巩固、跨页评分与关闭后续练', async ({ page, pages, context, consolidationHarness }) => {
  pages.dictionary = buildRealDictFixture();
  await page.goto(pages.url + '#/settings?panel=about');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(pages.url + '#/');
  await createBook(page);
  await page.goto(pages.url + '#/');
  await rateFirstWord(page);
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^熟练/ }).click();
  await expect.poll(async () => (await readLearningData(page)).stores.recallReviews.length).toBe(2);
  await page.goto(pages.url + '#/settings?panel=about');
  await page.addScriptTag({ content: consolidationHarness });
  await context.setOffline(true);

  const plan = await page.evaluate(() => window.wordFlowConsolidationTest.updateDailyRecallPlan({ newWordTarget: 0, reviewTarget: 0 }));
  expect(plan).toMatchObject({ targets: { newWordTarget: 0, reviewTarget: 0 }, completed: { new: 2, review: 0 } });
  const before = await readLearningData(page);
  const request = await page.evaluate(async () => {
    const service = window.wordFlowConsolidationTest;
    const { wordbookId, studyDate, generation } = await service.getConsolidationCandidates();
    if (!wordbookId) throw new Error('No active book');
    return { input: { wordbookId, studyDate }, generation, requestId: crypto.randomUUID() };
  });
  const peer = await context.newPage();
  await peer.goto(pages.url + '#/settings?panel=about');
  await expect(software(peer).getByText(/构建 pwa-old/)).toBeVisible();
  await peer.addScriptTag({ content: consolidationHarness });
  const [opened, replay] = await Promise.all([page, peer].map(tab => tab.evaluate(({ input, generation, requestId }) =>
    window.wordFlowConsolidationTest.startConsolidationSession(input, generation, requestId), request)));
  expect(replay).toEqual(opened);
  expect((await readLearningData(peer)).stores.consolidationSessions).toHaveLength(1);
  if (opened?.state !== 'ready') throw new Error('No consolidation presentation');
  expect(opened.current.word).toBe('abandon');
  expect(opened.session.snapshot).toHaveLength(2);
  const id = opened.session.id;

  expect(await peer.evaluate(id => window.wordFlowConsolidationTest.getConsolidationSession(id), id)).toEqual(opened);
  const input = { sessionId: id, operationId: opened.current.operationId, rating: 'Again' as const, activeDurationMs: 350 };
  const scores = await Promise.all([rate(page, input, opened.generation), rate(peer, input, opened.generation)]);
  expect(scores[0]).toEqual(scores[1]);
  expect((await readLearningData(peer)).stores.consolidationRatings).toEqual([scores[0]]);
  await peer.close();
  await page.close();

  const offline = await context.newPage();
  await offline.goto(pages.url + '#/settings?panel=about');
  await expect(software(offline).getByText(/构建 pwa-old/)).toBeVisible();
  expect(await offline.evaluate(() => navigator.onLine)).toBe(false);
  await offline.addScriptTag({ content: consolidationHarness });
  const saved = await offline.evaluate(() => window.wordFlowConsolidationTest.listResumableConsolidationSessions());
  expect(saved).toMatchObject([{ id, position: 1, activeDurationMs: 350 }]);
  const resumed = await offline.evaluate(({ id, generation }) => window.wordFlowConsolidationTest.resumeConsolidationSession(id, generation),
    { id, generation: opened.generation });
  if (resumed.state !== 'ready') throw new Error('No offline continuation');
  expect(resumed.current.word).toBe('ability');
  await rate(offline, { sessionId: id, operationId: resumed.current.operationId, rating: 'Good', activeDurationMs: 200 }, resumed.generation);
  const repeated = await offline.evaluate(id => window.wordFlowConsolidationTest.getConsolidationSession(id), id);
  if (repeated.state !== 'ready') throw new Error('The Again word did not repeat');
  expect(repeated.current.word).toBe('abandon');
  await rate(offline, { sessionId: id, operationId: repeated.current.operationId, rating: 'Easy', activeDurationMs: 150 }, repeated.generation);
  const summary = await offline.evaluate(id => window.wordFlowConsolidationTest.getConsolidationSummary(id), id);
  expect(summary).toMatchObject({ scoredCount: 3, uniqueWordCount: 2, activeDurationMs: 700, ratings: { Again: 1, Hard: 0, Good: 1, Easy: 1 } });
  expect(summary.session.completedAt).not.toBeNull();
  const newRound = await offline.evaluate(({ id, generation }) => window.wordFlowConsolidationTest.startNewConsolidationRound(id, generation),
    { id, generation: repeated.generation });
  expect(newRound).toMatchObject({ state: 'ready', session: { position: 0, studyDate: opened.session.studyDate } });
  expect(newRound?.session.id).not.toBe(id);
  expect(await offline.evaluate(() => window.wordFlowConsolidationTest.getDailyRecallPlan())).toEqual(plan);
  const after = await readLearningData(offline);
  const { consolidationRatings, consolidationSessions, ...otherStores } = after.stores;
  expect(consolidationRatings).toHaveLength(3);
  expect(consolidationSessions).toHaveLength(2);
  expect({ ...after, stores: { ...otherStores, consolidationRatings: [], consolidationSessions: [] } }).toEqual(before);
});

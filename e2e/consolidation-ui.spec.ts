import { expect, type Locator, type Page } from '@playwright/test';
import type { ConsolidationRating, ConsolidationSession } from '../src/types/consolidation';
import { buildRealDictFixture } from './dict-fixture';
import { test } from './pwa-server';
import { beginSpelling, createBook, rateFirstWord, readLearningData, software } from './pwa-ui';

async function openConsolidation(page: Page) {
  await page.goto(new URL('#/', page.url()).href);
  await page.getByRole('button', { name: /^今日巩固/ }).click();
}

async function answer(page: Page, rating: string) {
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: rating, exact: true }).click();
}

async function rapidClicks(button: Locator) {
  await expect(button).toBeEnabled();
  await button.evaluate((element: HTMLButtonElement) => {
    element.click();
    element.click();
  });
}

async function assertNoHorizontalOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
}

test('首页巩固完整流程、快速连点、离线重开和背诵拼写数据隔离', async ({ page, context, pages, spellingHarness }) => {
  pages.dictionary = buildRealDictFixture();
  await context.addInitScript(() => { Math.random = () => 0; });
  await page.clock.setFixedTime(new Date('2026-12-10T13:00:00'));
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(pages.url + '#/settings');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(new URL('#/', page.url()).href);
  await createBook(page);
  await openConsolidation(page);
  await expect(page.getByText('今日还没有可巩固的单词。', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: '开始练习' })).toBeDisabled();

  await page.goto(new URL('#/', page.url()).href);
  await rateFirstWord(page);
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^熟练/ }).click();
  await expect(page.getByRole('heading', { name: '学习总结' })).toBeVisible();
  await page.goto(new URL('#/', page.url()).href);
  await page.getByRole('button', { name: '词表', exact: true }).click();
  await page.getByRole('button', { name: '选择', exact: true }).click();
  await page.getByRole('checkbox', { name: /ability/ }).click();
  await page.getByRole('button', { name: '提前复习', exact: true }).click();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^熟练/ }).click();
  await expect(page.getByRole('heading', { name: '学习总结' })).toBeVisible();

  await page.addScriptTag({ content: spellingHarness });
  const spelling = await beginSpelling(page, { selection: 'manual', prompt: 'dictation', wordIds: ['word:v1:abandon'] });
  await page.evaluate(({ view }) => window.wordFlowSpellingTest.submitSpellingAnswer({ sessionId: view.session.id,
    operationId: view.current.operationId, answer: 'abandon' }, view.generation), spelling);
  const before = await readLearningData(page);
  expect(before.stores.spellingCards).toHaveLength(1);
  expect(before.stores.spellingReviews).toHaveLength(1);

  await openConsolidation(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByText(/不影响正常 FSRS 复习计划/)).toBeVisible();
  await expect(page.getByRole('radio', { name: '今日新学 2 词' })).toBeVisible();
  await expect(page.getByRole('radio', { name: '今日复习 1 词' })).toBeVisible();
  await expect(page.getByRole('radio', { name: '今日全部单词 2 词' })).toBeChecked();
  await assertNoHorizontalOverflow(page);
  await page.getByRole('radio', { name: '随机顺序' }).check();
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name !== 'user3_consolidationSessions') return add.call(this, value, key);
      IDBObjectStore.prototype.add = add;
      Reflect.set(window, 'failedConsolidationId', value.id);
      throw new DOMException('Injected one-time session write failure', 'QuotaExceededError');
    };
  });
  await page.getByRole('button', { name: '开始练习' }).click();
  const retry = page.getByRole('button', { name: '重试开始练习' });
  await expect(retry).toBeEnabled();
  expect((await readLearningData(page)).stores.consolidationSessions).toHaveLength(0);
  await rapidClicks(retry);
  await expect(page.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '英音朗读 ability' })).toBeVisible();
  const initialId = await page.evaluate(() => Reflect.get(window, 'failedConsolidationId'));
  expect(initialId).toEqual(expect.any(String));
  expect((await readLearningData(page)).stores.consolidationSessions).toMatchObject([{ id: initialId }]);
  const roundUrl = page.url();
  await page.getByRole('button', { name: '显示释义' }).click();
  await expect(page.getByRole('region', { name: '词条释义' }).getByText('中文释义')).toBeVisible();
  await rapidClicks(page.getByRole('button', { name: '不认识', exact: true }));
  await expect(page.getByRole('heading', { name: 'abandon', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '退出练习' }).click();
  await expect(page.getByRole('heading', { name: '未完成的练习' })).toBeVisible();
  await page.close();

  await context.setOffline(true);
  const offline = await context.newPage();
  await offline.clock.setFixedTime(new Date('2026-12-10T13:00:00'));
  await offline.goto(pages.url + '#/consolidation');
  expect(await offline.evaluate(() => navigator.onLine)).toBe(false);
  await offline.getByRole('button', { name: '继续练习' }).click();
  await expect(offline).toHaveURL(roundUrl);
  await expect(offline.getByRole('heading', { name: 'abandon', exact: true })).toBeVisible();
  await answer(offline, '认识');
  await expect(offline.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
  await answer(offline, '模糊');
  await expect(offline.getByRole('button', { name: '继续巩固' })).toBeVisible();
  await expect(offline.getByRole('button', { name: '显示释义' })).toHaveCount(0);
  await offline.reload();
  await rapidClicks(offline.getByRole('button', { name: '继续巩固' }));
  await answer(offline, '熟练');
  await expect(offline.getByRole('heading', { name: '巩固练习总结' })).toBeVisible();
  await expect(offline.getByText('4 次', { exact: true })).toBeVisible();
  await expect(offline.getByText('1 次', { exact: true })).toHaveCount(4);
  await assertNoHorizontalOverflow(offline);
  await rapidClicks(offline.getByRole('button', { name: '开始新一轮' }));
  await expect(offline.getByRole('button', { name: '显示释义' })).toBeVisible();
  await expect(offline).not.toHaveURL(roundUrl);
  const after = await readLearningData(offline);
  const { consolidationRatings, consolidationSessions, ...otherStores } = after.stores;
  expect(consolidationSessions).toHaveLength(2);
  expect((consolidationRatings as ConsolidationRating[]).sort((a, b) => a.position - b.position).map(row => row.rating))
    .toEqual(['Again', 'Good', 'Hard', 'Easy']);
  expect({ ...after, stores: { ...otherStores, consolidationRatings: [], consolidationSessions: [] } }).toEqual(before);
  await openConsolidation(offline);
  await offline.getByRole('radio', { name: '今日复习 1 词' }).check();
  await offline.getByRole('button', { name: '开始练习' }).click();
  await expect(offline.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
  await expect(offline.getByRole('progressbar', { name: '本轮巩固进度' })).toHaveAttribute('aria-valuemax', '1');
});

test('跨学习日保留原断点，切换词本后暂停，候选为零仍可续练', async ({ page, context, pages }) => {
  pages.dictionary = buildRealDictFixture();
  await page.clock.setFixedTime(new Date('2026-12-10T13:00:00'));
  await page.goto(pages.url + '#/settings');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(new URL('#/', page.url()).href);
  await createBook(page);
  await page.goto(new URL('#/', page.url()).href);
  await rateFirstWord(page);
  await openConsolidation(page);
  await page.getByRole('radio', { name: '今日新学 1 词' }).check();
  await page.getByRole('button', { name: '开始练习' }).click();
  await expect(page.getByRole('heading', { name: 'abandon', exact: true })).toBeVisible();
  const roundUrl = page.url();

  const peer = await context.newPage();
  await peer.goto(pages.url + '#/');
  await peer.getByRole('button', { name: '切换当前单词本：手机测试词本' }).click();
  await peer.getByRole('textbox', { name: '新建单词本' }).fill('空词本');
  await peer.getByRole('button', { name: '创建', exact: true }).click();
  await expect(peer.getByRole('button', { name: '切换当前单词本：空词本' })).toBeVisible();
  await page.bringToFront();
  await expect(page.getByText(/当前单词本已切换。原断点已保留/)).toBeVisible();
  await expect(page.getByRole('button', { name: '显示释义' })).toHaveCount(0);
  await page.getByRole('button', { name: '退出练习' }).click();
  await expect(page.getByText('空词本 · 学习日 2026-12-10')).toBeVisible();
  await expect(page.getByRole('button', { name: '继续练习' })).toHaveCount(0);
  await peer.close();
  await page.goto(new URL('#/', page.url()).href);
  await page.getByRole('button', { name: '切换当前单词本：空词本' }).click();
  await page.getByRole('option', { name: /手机测试词本/ }).click();
  await expect(page.getByRole('button', { name: '切换当前单词本：手机测试词本' })).toBeVisible();
  await page.clock.setFixedTime(new Date('2026-12-11T04:01:00'));
  await openConsolidation(page);
  await expect(page.getByText('手机测试词本 · 学习日 2026-12-11')).toBeVisible();
  await expect(page.getByRole('radio', { name: '今日全部单词 0 词' })).toBeChecked();
  await expect(page.getByRole('button', { name: '开始练习' })).toBeDisabled();
  await page.getByRole('button', { name: '继续练习' }).click();
  await expect(page).toHaveURL(roundUrl);
  await expect(page.getByText('正在续练往日轮次。新评分计入 2026-12-11。')).toBeVisible();
  await answer(page, '认识');
  await expect(page.getByRole('heading', { name: '巩固练习总结' })).toBeVisible();
  await page.getByRole('button', { name: '开始新一轮' }).click();
  await expect(page.getByText('所选范围当前没有可练习的单词。')).toBeVisible();
  const { stores } = await readLearningData(page);
  expect(stores.consolidationSessions as ConsolidationSession[]).toMatchObject([{ studyDate: '2026-12-10', selection: 'new' }]);
  expect(stores.consolidationRatings as ConsolidationRating[]).toMatchObject([{ studyDate: '2026-12-11', rating: 'Good' }]);
});

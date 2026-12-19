import { expect, type Locator, type Page } from '@playwright/test';
import type { ConsolidationRating, ConsolidationSession } from '../src/types/consolidation';
import { buildRealDictFixture } from './dict-fixture';
import { test } from './pwa-server';
import { beginSpelling, createBook, lockStore, rateFirstWord, readLearningData, releaseStore, software } from './pwa-ui';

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

async function seedOneConsolidationWord(page: Page, url: string) {
  await page.clock.setFixedTime(new Date('2026-12-10T13:00:00'));
  await page.goto(url + '#/settings?panel=about');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(url + '#/');
  await createBook(page);
  await page.goto(url + '#/');
  await rateFirstWord(page);
  await openConsolidation(page);
  await page.getByRole('button', { name: '开始练习' }).click();
  await expect(page.getByRole('heading', { name: 'abandon', exact: true })).toBeVisible();
  return page.url();
}

async function openRoundInTwoPages(first: Page, second: Page, url: string) {
  const roundUrl = await seedOneConsolidationWord(first, url);
  await second.clock.setFixedTime(new Date('2026-12-10T13:00:00'));
  await second.goto(roundUrl);
  await expect(second.getByRole('heading', { name: 'abandon', exact: true })).toBeVisible();
  for (const page of [first, second]) {
    await page.getByRole('button', { name: '显示释义' }).click();
    await expect(page.getByRole('button', { name: '不认识', exact: true })).toBeEnabled();
  }
  await first.getByRole('button', { name: '不认识', exact: true }).click();
  await expect(first.getByRole('button', { name: '继续巩固' })).toBeEnabled();
}

async function submitFromOldPresentation(page: Page, rating: string) {
  // Bringing this tab forward would refresh its old presentation before submission.
  const button = page.getByRole('button', { name: rating, exact: true });
  await expect(button).toBeEnabled();
  await button.evaluate((element: HTMLButtonElement) => {
    if (element.disabled) throw new Error('Expected the original presentation to be actionable');
    element.click();
  });
}

const conflictMessage = '本轮进度已变化，本次操作未生效';
const synchronizedConflict = `${conflictMessage}，已同步最新进度。`;

for (const failRead of [false, true]) {
  test(`跨页过期评分保留反馈${failRead ? '（首次重读失败）' : '（直接同步）'}`, async ({ page, context, pages }) => {
    pages.dictionary = buildRealDictFixture();
    const peer = await context.newPage();
    await openRoundInTwoPages(page, peer, pages.url);
    const before = await readLearningData(page);
    expect(Object.keys(before.stores)).toHaveLength(13);
    expect(before.stores.consolidationRatings).toMatchObject([{ position: 0, rating: 'Again', wordId: 'word:v1:abandon' }]);
    expect(before.stores.consolidationSessions).toMatchObject([{ position: 1, continuedWordId: null }]);

    const conflict = peer.getByRole('alert').filter({ hasText: conflictMessage });
    if (failRead) {
      await peer.evaluate(() => {
        const get = IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get = function (key) {
          if (this.name === 'user3_consolidationSessions' && this.transaction.mode === 'readonly') {
            throw new DOMException('Injected checkpoint read failure after conflict', 'UnknownError');
          }
          return get.call(this, key);
        };
        Reflect.set(window, 'allowConsolidationRead', () => { IDBObjectStore.prototype.get = get; });
      });
    }
    await submitFromOldPresentation(peer, '熟练');
    if (failRead) {
      const retryRead = peer.getByRole('button', { name: '重新读取断点' });
      await expect(retryRead).toBeEnabled();
      await expect(conflict).toContainText(conflictMessage);
      await expect(conflict).not.toContainText('已同步最新进度');
      await expect(peer.getByText(/操作已保存/)).toHaveCount(0);
      expect(await readLearningData(peer)).toEqual(before);
      await peer.evaluate(() => { Reflect.get(window, 'allowConsolidationRead')(); });
      await retryRead.click();
    }

    const continuation = peer.getByRole('button', { name: '继续巩固' });
    await expect(continuation).toBeEnabled();
    await expect(conflict).toHaveText(synchronizedConflict);
    await lockStore(peer, 'consolidationSessions');
    try {
      await peer.bringToFront();
      await peer.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(continuation).toBeDisabled();
      await expect(conflict).toHaveText(synchronizedConflict);
    } finally {
      await releaseStore(peer);
    }
    await expect(continuation).toBeEnabled();
    await expect(conflict).toHaveText(synchronizedConflict);
    expect(await readLearningData(peer)).toEqual(before);

    await continuation.click();
    await expect(peer.getByRole('button', { name: '显示释义' })).toBeEnabled();
    await expect(conflict).toHaveCount(0);
    const after = await readLearningData(peer);
    expect(after.stores.consolidationRatings).toEqual(before.stores.consolidationRatings);
    expect(after.stores.consolidationSessions).toMatchObject([{ position: 1, continuedWordId: 'word:v1:abandon' }]);
  });
}

test('同档评分可安全重放，数据代次变化后拒绝旧题评分', async ({ page, context, pages }) => {
  pages.dictionary = buildRealDictFixture();
  const peer = await context.newPage();
  await openRoundInTwoPages(page, peer, pages.url);
  const afterFirstRating = await readLearningData(page);
  await submitFromOldPresentation(peer, '不认识');
  const continuation = peer.getByRole('button', { name: '继续巩固' });
  await expect(continuation).toBeEnabled();
  await expect(peer.getByRole('alert')).toHaveCount(0);
  expect(await readLearningData(peer)).toEqual(afterFirstRating);

  await continuation.click();
  await peer.getByRole('button', { name: '显示释义' }).click();
  const beforeGenerationChange = await readLearningData(peer);
  const nextGeneration = beforeGenerationChange.generation! + 1;
  // Emulate a completed restore with no notification to the older page.
  await page.evaluate(generation => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('WordFlow');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('runtimeState3', 'readwrite');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
      tx.objectStore('runtimeState3').put({ id: 'generation', value: generation });
    };
  }), nextGeneration);
  await submitFromOldPresentation(peer, '熟练');
  const staleGeneration = peer.getByRole('alert').filter({ hasText: '数据已恢复，旧操作未执行' });
  await expect(staleGeneration).toBeVisible();
  await expect(peer.getByRole('button', { name: '熟练', exact: true })).toHaveCount(0);
  await expect(peer.getByText(conflictMessage, { exact: false })).toHaveCount(0);
  await peer.getByRole('button', { name: '重新读取断点' }).click();
  await expect(staleGeneration).toBeVisible();
  expect(await readLearningData(peer)).toEqual({ ...beforeGenerationChange, generation: nextGeneration });
});

test('待提交评分遇前台补读与存储失败时保留提示，并由用户重试', async ({ page, pages }) => {
  pages.dictionary = buildRealDictFixture();
  await seedOneConsolidationWord(page, pages.url);
  const before = await readLearningData(page);
  await page.getByRole('button', { name: '显示释义' }).click();
  const rate = page.getByRole('button', { name: '认识', exact: true });
  await expect(rate).toBeEnabled();
  await lockStore(page, 'consolidationSessions');
  try {
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, key) {
        if (this.name !== 'user3_consolidationSessions') return put.call(this, value, key);
        IDBObjectStore.prototype.put = put;
        Reflect.set(window, 'consolidationCheckpointWriteFailed', true);
        throw new DOMException('Injected checkpoint write failure after rating insert', 'QuotaExceededError');
      };
    });
    await rate.click();
    await expect(rate).toBeDisabled();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  } finally {
    await releaseStore(page);
  }
  await expect(rate).toBeEnabled();
  expect(await page.evaluate(() => Reflect.get(window, 'consolidationCheckpointWriteFailed'))).toBe(true);
  const alert = page.getByRole('alert').filter({ hasText: '操作失败，请稍后重试' });
  await expect(alert).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(rate).toBeEnabled();
  await expect(alert).toBeVisible();
  const afterFailure = await readLearningData(page);
  expect(afterFailure.stores.consolidationRatings).toEqual([]);
  expect(afterFailure.stores.consolidationSessions).toEqual(before.stores.consolidationSessions);

  // Fail the read after the explicit retry commits. The score remains visible in IndexedDB.
  await page.evaluate(() => {
    const { put, get } = IDBObjectStore.prototype;
    let failRead = false;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === 'user3_consolidationSessions') failRead = true;
      return put.call(this, value, key);
    };
    IDBObjectStore.prototype.get = function (key) {
      if (failRead && this.name === 'user3_consolidationSessions' && this.transaction.mode === 'readonly') {
        throw new DOMException('Injected checkpoint read failure', 'UnknownError');
      }
      return get.call(this, key);
    };
    Reflect.set(window, 'allowConsolidationRead', () => Object.assign(IDBObjectStore.prototype, { put, get }));
  });
  await rate.click();
  await expect(page.getByRole('alert').filter({ hasText: '操作已保存。重新读取断点失败。' })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: /^操作失败/ })).toHaveCount(0);
  const committed = await readLearningData(page);
  expect(committed.stores.consolidationRatings).toMatchObject([{ position: 0, rating: 'Good' }]);
  expect(committed.stores.consolidationSessions).toMatchObject([{ position: 1 }]);
  await page.evaluate(() => { Reflect.get(window, 'allowConsolidationRead')(); });
  await page.getByRole('button', { name: '重新读取断点' }).click();
  await expect(page.getByRole('heading', { name: '巩固练习总结' })).toBeVisible();
  expect(await readLearningData(page)).toEqual(committed);
});

test('巩固新建、反复进出断点、总结及直达链接均可返回首页', async ({ page, context, pages }) => {
  pages.dictionary = buildRealDictFixture();
  const roundUrl = await seedOneConsolidationWord(page, pages.url);
  const initial = await readLearningData(page);
  const exit = () => page.getByRole('button', { name: '退出练习' }).click();
  const resume = () => page.getByRole('button', { name: '继续练习', exact: true }).click();
  const back = () => page.getByRole('button', { name: '返回', exact: true }).click();
  await exit();
  for (let index = 0; index < 2; index++) {
    await resume();
    await expect(page).toHaveURL(roundUrl);
    await exit();
  }
  await back();
  await expect(page).toHaveURL(pages.url + '#/');
  expect(await readLearningData(page)).toEqual(initial);

  await page.getByRole('button', { name: /^今日巩固/ }).click();
  await resume();
  await answer(page, '认识');
  await expect(page.getByRole('heading', { name: '巩固练习总结' })).toBeVisible();
  await page.getByRole('link', { name: '返回今日巩固' }).click();
  await back();
  await expect(page).toHaveURL(pages.url + '#/');

  const direct = await context.newPage();
  await direct.clock.setFixedTime(new Date('2026-12-10T13:00:00'));
  await direct.goto(pages.url + '#/settings?panel=about');
  await direct.goto(roundUrl);
  await expect(direct.getByRole('heading', { name: '巩固练习总结' })).toBeVisible();
  await direct.getByRole('button', { name: '开始新一轮' }).click();
  await expect(direct.getByRole('heading', { name: 'abandon', exact: true })).toBeVisible();
  await expect(direct).not.toHaveURL(roundUrl);
  const newRoundUrl = direct.url();
  const afterNewRound = await readLearningData(direct);
  expect(afterNewRound.stores.consolidationSessions).toHaveLength(2);
  expect(afterNewRound.stores.consolidationRatings).toHaveLength(1);
  await direct.getByRole('button', { name: '退出练习' }).click();
  await direct.getByRole('button', { name: '返回', exact: true }).click();
  await expect(direct).toHaveURL(pages.url + '#/');
  await direct.goto(newRoundUrl);
  await direct.getByRole('button', { name: '退出练习' }).click();
  await direct.getByRole('button', { name: '返回', exact: true }).click();
  await expect(direct).toHaveURL(pages.url + '#/');
  expect(await readLearningData(direct)).toEqual(afterNewRound);
});

test('首页巩固完整流程、快速连点、离线重开和背诵拼写数据隔离', async ({ page, context, pages, spellingHarness }) => {
  pages.dictionary = buildRealDictFixture();
  await context.addInitScript(() => { Math.random = () => 0; });
  await page.clock.setFixedTime(new Date('2026-12-10T13:00:00'));
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(pages.url + '#/settings?panel=about');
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
  const continueButton = offline.getByRole('button', { name: '继续巩固' });
  // The real click waits for actionability after reload and delivers a second click in the same event turn.
  await continueButton.evaluate((button: HTMLButtonElement) => {
    button.addEventListener('click', () => button.click(), { capture: true, once: true });
  });
  await continueButton.click();
  await expect(offline.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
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
  await page.goto(pages.url + '#/settings?panel=about');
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
  await expect(page.getByRole('button', { name: '切换词本' })).toContainText('空词本');
  await expect(page.getByText('学习日 2026-12-10')).toBeVisible();
  await expect(page.getByRole('button', { name: '继续练习' })).toHaveCount(0);
  await peer.close();
  await page.goto(new URL('#/', page.url()).href);
  await page.getByRole('button', { name: '切换当前单词本：空词本' }).click();
  await page.getByRole('option', { name: /手机测试词本/ }).click();
  await expect(page.getByRole('button', { name: '切换当前单词本：手机测试词本' })).toBeVisible();
  await page.clock.setFixedTime(new Date('2026-12-11T04:01:00'));
  await openConsolidation(page);
  await expect(page.getByRole('button', { name: '切换词本' })).toContainText('手机测试词本');
  await expect(page.getByText('学习日 2026-12-11')).toBeVisible();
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

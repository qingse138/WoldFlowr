import { expandSpellingOptions } from './pwa-ui';
import { readFile } from 'node:fs/promises';
import { expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { buildRealDictFixture } from './dict-fixture';
import { test, type PagesFixture } from './pwa-server';
import { createBook, lockStore, rateFirstWord, readLearningData, releaseStore, software } from './pwa-ui';

const day = '2026-12-10';
const nextDay = '2026-12-11';
const timeOn = (date: string) => new Date(`${date}T13:00:00`);
const start = (page: Page) => page.getByRole('button', { name: '开始练习', exact: true });
const submit = (page: Page) => page.getByRole('button', { name: '提交答案', exact: true });
const answer = (page: Page) => page.getByRole('textbox', { name: '拼写答案' });
const continueRound = (page: Page) => page.getByRole('button', { name: '继续拼写 第 1 轮' });
const exit = (page: Page) => page.getByRole('button', { name: '退出练习' }).click();
const feedback = (page: Page) => page.getByLabel('答案反馈');
const setup = (page: Page, pages: PagesFixture) => page.goto(pages.url + '#/spelling');

async function seed(page: Page, pages: PagesFixture) {
  pages.dictionary = buildRealDictFixture();
  await page.clock.setFixedTime(timeOn(day));
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(pages.url + '#/');
  await createBook(page);
  const { stores } = await readLearningData(page);
  const book = stores.wordbooks[0] as { id: string; name: string };
  return { book, bookUrl: `${pages.url}#/books/${encodeURIComponent(book.id)}` };
}

async function setGoal(page: Page, target: number) {
  await page.getByRole('button', { name: '编辑每日拼写目标' }).click();
  await page.getByRole('spinbutton', { name: '每日拼写目标' }).fill(String(target));
  await page.getByRole('button', { name: '保存计划' }).click();
  if (target === 0) {
    await expect(page.getByText(/未设每日目标/)).toBeVisible();
  } else {
    await expect(page.getByText(new RegExp(`已完成 \\d+ / ${target} 词`))).toBeVisible();
  }
}

async function chooseManual(page: Page, word: RegExp) {
  await expandSpellingOptions(page);
  await page.getByLabel('选词范围').selectOption('manual');
  await page.getByRole('checkbox', { name: word }).check();
  await expect(page.getByText('已选 1 词', { exact: true })).toBeVisible();
}

async function score(page: Page, text: string, rating: string) {
  await answer(page).fill(text);
  await submit(page).click();
  await expect(feedback(page).getByRole('heading', { name: new RegExp(`^${rating}`) })).toBeVisible();
}

async function backgroundClick(button: Locator) {
  await expect(button).toBeEnabled();
  await button.evaluate((element: HTMLButtonElement) => {
    if (element.disabled) throw new Error('Expected the original presentation to be actionable');
    element.click();
  });
}

test('日计划、逐字符反馈、提示刷新与退出、离线续练及全表隔离', async ({ page, context, pages, consolidationHarness }) => {
  await seed(page, pages);
  await page.goto(pages.url + '#/');
  await page.getByRole('button', { name: '修改今日新词计划' }).click();
  const recallPlan = page.getByRole('dialog', { name: '每日计划' });
  await recallPlan.getByLabel('今日新词目标').fill('7');
  await recallPlan.getByRole('button', { name: '保存计划' }).click();
  await expect(recallPlan).toHaveCount(0);
  await rateFirstWord(page);
  await page.addScriptTag({ content: consolidationHarness });
  await page.evaluate(async () => {
    const { getConsolidationCandidates, startConsolidationSession, rateConsolidation } = window.wordFlowConsolidationTest;
    const { wordbookId, studyDate, generation } = await getConsolidationCandidates();
    if (!wordbookId) throw new Error('Missing test wordbook');
    const view = await startConsolidationSession({ wordbookId, studyDate }, generation);
    if (view?.state !== 'ready') throw new Error('Missing consolidation question');
    await rateConsolidation({ sessionId: view.session.id, operationId: view.current.operationId, rating: 'Good' }, generation);
  });
  const baseline = await readLearningData(page);
  await page.goto(pages.url + '#/');
  await page.getByRole('link', { name: '拼写', exact: true }).click();
  await expect(page.getByRole('button', { name: '切换词本' })).toContainText('手机测试词本');
  await expect(start(page)).toBeDisabled();
  await setGoal(page, 2);
  const configured = await readLearningData(page);
  expect(baseline.stores.dailyPlans).toEqual([{
    studyDate: day, newWordTarget: 7, reviewTarget: 100, spellingTarget: 0,
  }]);
  expect(configured.stores.dailyPlans).toEqual([{
    studyDate: day, newWordTarget: 7, reviewTarget: 100, spellingTarget: 2,
  }]);
  await expect(page.getByText('可练习 2 词')).toBeVisible();
  await start(page).click();
  await expect(page.getByRole('heading', { name: '根据中文释义拼写' })).toBeVisible();
  const round = page.url();
  await expect(page.getByText('abandon', { exact: true })).toHaveCount(0);
  await answer(page).fill('abaxdozzz');
  await submit(page).evaluate((button: HTMLButtonElement) => {
    button.addEventListener('click', () => button.click(), { once: true });
  });
  await submit(page).click();
  await expect(feedback(page).getByRole('heading', { name: /^Again/ })).toBeVisible();
  await expect(feedback(page).getByText('abaxdozzz', { exact: true })).toBeVisible();
  await expect(feedback(page).getByText('abandon', { exact: true })).toBeVisible();
  for (const kind of ['match', 'incorrect', 'extra']) await expect(feedback(page).locator(`[data-kind="${kind}"]`).first()).toBeVisible();
  await expect(feedback(page).getByText('暂无中文释义')).toHaveCount(0);
  await expect(submit(page)).toHaveCount(0);
  const once = await readLearningData(page);
  expect(once.stores.spellingReviews).toHaveLength(1);
  await page.reload();
  await expect(feedback(page).getByRole('heading', { name: /^Again/ })).toBeVisible();
  expect(await readLearningData(page)).toEqual(once);
  await page.getByRole('button', { name: '继续下一题' }).click();
  for (const hint of ['首字母', '单词长度', '部分字母']) await page.getByRole('button', { name: hint, exact: true }).click();
  await expect(page.getByText('单词长度：7 个字符')).toBeVisible();
  await expect(page.getByText(/部分字母：第 1 位 a/)).toBeVisible();
  await page.reload();
  await expect(page.getByText('首字母：a')).toBeVisible();
  await expect(page.getByText(/部分字母：第 1 位 a/)).toBeVisible();
  await exit(page);
  await expect(continueRound(page)).toBeEnabled();
  expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await page.close();
  await context.setOffline(true);
  const offline = await context.newPage();
  await offline.clock.setFixedTime(timeOn(day));
  await setup(offline, pages);
  expect(await offline.evaluate(() => navigator.onLine)).toBe(false);
  await continueRound(offline).click();
  await expect(offline).toHaveURL(round);
  await expect(offline.getByText('单词长度：7 个字符')).toBeVisible();
  await score(offline, ' ABILITY ', 'Hard');
  await expect(feedback(offline).getByText('ABILITY', { exact: true })).toBeVisible();
  await offline.getByRole('button', { name: '查看总结' }).click();
  await expect(offline.getByRole('heading', { name: '拼写总结' })).toBeVisible();
  await expect(offline.getByText(/正确率 50%/)).toBeVisible();
  expect(await offline.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(offline.viewportSize()!.width);
  const end = await readLearningData(offline);
  expect(end.version).toBe(40);
  expect(end.generation).toBe(baseline.generation);
  expect(Object.keys(end.stores)).toHaveLength(13);
  for (const name of Object.keys(end.stores)) {
    if (!['spellingCards', 'spellingReviews', 'learningSessions'].includes(name)) {
      expect(end.stores[name], name).toEqual(configured.stores[name]);
    }
  }
  expect(end.stores.learningSessions.filter(row => (row as { mode: string }).mode === 'recall')).toEqual(baseline.stores.learningSessions);
  expect(end.stores.spellingReviews).toEqual(expect.arrayContaining([
    expect.objectContaining({ rating: 'Again', submission: expect.objectContaining({ answer: 'abaxdozzz', source: 'daily' }) }),
    expect.objectContaining({ rating: 'Hard', submission: expect.objectContaining({ answer: ' ABILITY ',
      hintsUsed: ['first-letter', 'length', 'partial-letters'], source: 'daily' }) }),
  ]));
  await offline.getByRole('button', { name: '返回拼写' }).click();
  await expect(offline.getByText('已完成 2 / 2 词', { exact: false })).toBeVisible();
  await expect(start(offline)).toBeDisabled();
});

test('两种题型与五种选词范围可组合，数量上限和完整词表批量走同一服务', async ({ page, pages }) => {
  const { book, bookUrl } = await seed(page, pages);
  await page.goto(pages.url + '#/');
  await rateFirstWord(page);
  await setup(page, pages);
  await setGoal(page, 2);
  await chooseManual(page, /^abandon/);
  await start(page).click();
  await score(page, '', 'Again');
  await expect(feedback(page).locator('[data-kind="missing"]')).toHaveCount(7);
  await exit(page);

  for (const prompt of ['translation', 'dictation']) {
    for (const selection of ['daily', 'randomLearned', 'unpracticed', 'incorrect', 'manual']) {
      await expandSpellingOptions(page);
      await page.getByLabel('出题方式').selectOption(prompt);
      await page.getByLabel('练习数量上限').fill('1');
      if (selection === 'manual') await chooseManual(page, /^ability/);
      else await page.getByLabel('选词范围').selectOption(selection);
      await expect(page.getByText('可练习 1 词')).toBeVisible();
      await start(page).click();
      await expect(answer(page)).toBeEnabled();
      await expect(page.getByText('1 / 1 题', { exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: prompt === 'dictation' ? '听发音拼写' : '根据中文释义拼写' })).toBeVisible();
      expect((await readLearningData(page)).stores.learningSessions).toContainEqual(expect.objectContaining({
        wordbookId: book.id,
        position: 0,
        queue: [expect.stringMatching(/^word:v1:(abandon|ability)$/)],
        spelling: expect.objectContaining({ request: expect.objectContaining({ prompt, selection, limit: 1 }) }),
      }));
      await exit(page);
      await expect(page.getByRole('heading', { name: '单词拼写', exact: true })).toBeVisible();
    }
  }

  await page.goto(bookUrl);
  await page.getByRole('button', { name: '选择', exact: true }).click();
  await page.getByRole('checkbox', { name: /^ability/ }).click();
  await page.getByRole('checkbox', { name: /^abandon/ }).click();
  await page.getByRole('button', { name: '拼写所选' }).click();
  await expect(page.getByLabel('选词范围')).toHaveValue('manual');
  await expect(page.getByText('已选 2 词')).toBeVisible();
  await start(page).click();
  await score(page, 'ability', 'Good');
  await page.getByRole('button', { name: '继续下一题' }).click();
  await score(page, 'abandon', 'Good');
  await page.getByRole('button', { name: '查看总结' }).click();
  await page.getByRole('button', { name: '返回拼写' }).click();
  await page.getByRole('button', { name: '返回', exact: true }).click();
  await expect(page).toHaveURL(bookUrl);
});

test('三次 Good 达到熟练，确认下一题与总结后新一轮沿用训练选项', async ({ page, pages }) => {
  const baseline = await seed(page, pages);
  await page.goto(pages.url + '#/');
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '拼写', exact: true }).click();
  const entryLength = await page.evaluate(() => history.length);
  await chooseManual(page, /^abandon/);
  for (let round = 1; round <= 3; round++) {
    await start(page).click();
    await score(page, 'abandon', 'Good');
    await page.getByRole('button', { name: '查看总结' }).click();
    await expect(page.getByText('Good（无提示正确）：1', { exact: true })).toBeVisible();
    const data = await readLearningData(page);
    expect(data.stores.spellingCards).toMatchObject([{
      wordId: 'word:v1:abandon', consecutiveFirstTryWithoutHints: round, status: round === 3 ? 'mastered' : 'correct',
      fsrs: { reps: round },
    }]);
    expect(data.stores.spellingReviews).toHaveLength(round);
    expect(data.stores.learningSessions).toHaveLength(round);
    if (round < 3) {
      await page.getByRole('button', { name: '开始新一轮' }).click();
      await expect(page.getByLabel('选词范围')).toHaveValue('manual');
      await expect(page.getByRole('checkbox', { name: /^abandon/ })).toBeChecked();
    }
  }
  await page.getByRole('button', { name: '返回拼写' }).click();
  expect(await page.evaluate(() => history.length)).toBe(entryLength);
  await page.getByRole('link', { name: '学习', exact: true }).click();
  await expect(page).toHaveURL(pages.url + '#/');
  await page.goto(baseline.bookUrl);
  await expect(page.getByText('拼写熟练', { exact: true })).toBeVisible();
});

test('并发提示与评分安全合并，迟到异答冲突在前台刷新后仍可见', async ({ page, context, pages }) => {
  await seed(page, pages);
  await setup(page, pages);
  await chooseManual(page, /^abandon/);
  await start(page).click();
  await expect(answer(page)).toBeEnabled();
  const peer = await context.newPage();
  await peer.clock.setFixedTime(timeOn(day));
  await peer.goto(page.url());
  const a = page.getByRole('button', { name: '首字母', exact: true });
  const b = peer.getByRole('button', { name: '单词长度', exact: true });
  await Promise.all([backgroundClick(a), backgroundClick(b)]);
  await expect(page.getByText('首字母：a')).toBeVisible();
  await expect(peer.getByText('单词长度：7 个字符')).toBeVisible();
  await expect.poll(async () => {
    const stored = (await readLearningData(page)).stores.learningSessions[0] as { spelling: { hintsUsed: string[] } };
    return [...stored.spelling.hintsUsed].sort();
  }).toEqual(['first-letter', 'length']);
  const late = await context.newPage();
  await late.clock.setFixedTime(timeOn(day));
  await late.goto(page.url());
  await answer(late).fill('a different answer');
  await answer(peer).fill(' ABANDON ');
  await answer(page).fill('abandon');
  await Promise.all([backgroundClick(submit(page)), backgroundClick(submit(peer))]);
  await expect(feedback(page).getByRole('heading', { name: /^Hard/ })).toBeVisible();
  await expect(feedback(peer).getByRole('heading', { name: /^Hard/ })).toBeVisible();
  const saved = await readLearningData(page);
  expect(saved.stores.spellingReviews).toHaveLength(1);
  await backgroundClick(submit(late));
  const conflict = late.getByRole('alert').filter({ hasText: '本次操作未生效' });
  await expect(conflict).toContainText('已同步最新进度');
  await late.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(late.getByRole('heading', { name: '拼写总结' })).toBeVisible();
  await expect(conflict).toBeVisible();
  expect(await readLearningData(late)).toEqual(saved);
});

test('普通保存失败可以重试，已保存后的断点读取失败只重新读取', async ({ page, pages }) => {
  await seed(page, pages);
  await setup(page, pages);
  await chooseManual(page, /^abandon/);
  await start(page).click();
  await answer(page).fill('abandon');
  const before = await readLearningData(page);
  await lockStore(page, 'learningSessions');
  try {
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, key) {
        if (this.name !== 'user4_learningSessions') return put.call(this, value, key);
        IDBObjectStore.prototype.put = put;
        throw new DOMException('Injected spelling checkpoint write failure', 'QuotaExceededError');
      };
    });
    await submit(page).click();
    await expect(submit(page)).toBeDisabled();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  } finally {
    await releaseStore(page);
  }
  const retry = page.getByRole('button', { name: '重试保存' });
  const writeFailure = page.getByRole('alert').filter({ hasText: /^保存失败/ });
  await expect(retry).toBeEnabled();
  await expect(writeFailure).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(retry).toBeEnabled();
  await expect(writeFailure).toBeVisible();
  expect(await readLearningData(page)).toEqual(before);

  await page.evaluate(() => {
    const { put, get } = IDBObjectStore.prototype;
    let failed = false;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === 'user4_learningSessions') failed = true;
      return put.call(this, value, key);
    };
    IDBObjectStore.prototype.get = function (key) {
      if (failed && this.name === 'user4_learningSessions' && this.transaction.mode === 'readonly') {
        throw new DOMException('Injected spelling checkpoint read failure', 'UnknownError');
      }
      return get.call(this, key);
    };
    Reflect.set(window, 'allowSpellingRead', () => Object.assign(IDBObjectStore.prototype, { put, get }));
  });
  await retry.click();
  await expect(page.getByRole('alert').filter({ hasText: '操作已保存，断点读取失败' })).toBeVisible();
  await expect(feedback(page)).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  await expect(submit(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: '退出练习' })).toBeDisabled();
  const committed = await readLearningData(page);
  expect(committed.stores.spellingReviews).toHaveLength(1);
  expect(committed.stores.learningSessions).toMatchObject([{ position: 1, status: 'completed' }]);
  await page.evaluate(() => Reflect.get(window, 'allowSpellingRead')());
  await page.getByRole('button', { name: '重新读取断点' }).click();
  await expect(feedback(page).getByRole('heading', { name: /^Good/ })).toBeVisible();
  await page.getByRole('button', { name: '查看总结' }).click();
  await expect(page.getByRole('heading', { name: '拼写总结' })).toBeVisible();
  expect(await readLearningData(page)).toEqual(committed);
});

test('新建失败后以同一请求重试，连点、退出和续练均只保留一个断点', async ({ page, pages }) => {
  await seed(page, pages);
  await setup(page, pages);
  await chooseManual(page, /^abandon/);
  const before = await readLearningData(page);
  const historyLength = await page.evaluate(() => history.length);
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name !== 'user4_learningSessions') return add.call(this, value, key);
      IDBObjectStore.prototype.add = add;
      Reflect.set(window, 'failedSpellingCreationId', value.id);
      throw new DOMException('Injected spelling creation failure', 'UnknownError');
    };
  });
  await start(page).click();
  const retry = page.getByRole('button', { name: '重试保存' });
  await expect(retry).toBeEnabled();
  expect(await readLearningData(page)).toEqual(before);
  const id = await page.evaluate(() => Reflect.get(window, 'failedSpellingCreationId') as string);
  expect(id).toMatch(/^spelling:/);
  await retry.evaluate((button: HTMLButtonElement) => {
    button.addEventListener('click', () => button.click(), { once: true });
  });
  await retry.click();
  await expect(answer(page)).toBeEnabled();
  const roundUrl = page.url();
  expect((await readLearningData(page)).stores.learningSessions).toMatchObject([{ id, position: 0 }]);
  await exit(page);
  await continueRound(page).click();
  await expect(page).toHaveURL(roundUrl);
  expect(await page.evaluate(() => history.length)).toBe(historyLength);
  expect((await readLearningData(page)).stores.learningSessions).toMatchObject([{ id, position: 0 }]);
});

async function restoreIdenticalBackup(page: Page) {
  const panel = page.getByRole('region', { name: '数据备份与恢复' });
  const save = panel.getByRole('button', { name: '保存备份文件' });
  await panel.getByRole('button', { name: '完整备份', exact: true }).click();
  const exported = page.waitForEvent('download');
  await save.click();
  const buffer = await readFile(await (await exported).path());
  const chosen = page.waitForEvent('filechooser');
  await panel.getByRole('button', { name: '选择备份文件恢复' }).click();
  await (await chosen).setFiles({ name: 'wordflow-backup.json', mimeType: 'application/json', buffer });
  await panel.getByRole('button', { name: '生成恢复前保护备份' }).click();
  const protection = page.waitForEvent('download');
  await save.click();
  await (await protection).path();
  await panel.getByRole('button', { name: '我已保存保护备份' }).click();
  await page.getByRole('button', { name: '确认替换并恢复' }).click();
  await expect(page.getByText(/学习数据已重新加载|部分页面同步异常/)).toBeVisible();
}

for (const suppressBroadcast of [false, true]) {
  test(`真实全量恢复后旧拼写意图失效（${suppressBroadcast ? '无广播' : '有广播'}）`, async ({ page, context, pages }) => {
    await seed(page, pages);
    await setup(page, pages);
    await chooseManual(page, /^abandon/);
    await start(page).click();
    await answer(page).fill('abandon');
    const before = await readLearningData(page);
    const restorer = await context.newPage();
    await restorer.clock.setFixedTime(timeOn(day));
    await restorer.addInitScript(suppress => {
      Object.defineProperty(navigator, 'canShare', { value: () => false });
      if (!suppress) return;
      const postMessage = BroadcastChannel.prototype.postMessage;
      BroadcastChannel.prototype.postMessage = function (message) {
        if (this.name !== 'wordflow:data-restore') postMessage.call(this, message);
      };
    }, suppressBroadcast);
    await restorer.goto(pages.url + '#/settings?panel=all');
    await restoreIdenticalBackup(restorer);
    if (suppressBroadcast) {
      await backgroundClick(submit(page));
      await expect(page.getByRole('alert').filter({ hasText: '数据已恢复，旧操作未执行' })).toBeVisible();
      await expect(submit(page)).toHaveCount(0);
      await page.getByRole('button', { name: '重新打开首页' }).click();
    }
    await expect(page).toHaveURL(pages.url + '#/');
    await expect(page.getByRole('link', { name: '拼写', exact: true })).toBeEnabled();
    expect(await readLearningData(page)).toEqual({ ...before, generation: before.generation! + 1 });
    await page.getByRole('link', { name: '拼写', exact: true }).click();
    await continueRound(page).click();
    await expect(answer(page)).toHaveValue('');
    await score(page, 'abandon', 'Good');
    expect((await readLearningData(page)).stores.spellingReviews).toHaveLength(1);
  });
}

test('跨日续练、额度变化、切本、移除成员及删除原词本', async ({ page, context, pages }) => {
  const { book, bookUrl } = await seed(page, pages);
  await setup(page, pages);
  await setGoal(page, 2);
  await start(page).click();
  await expect(answer(page)).toBeEnabled();
  const roundUrl = page.url();
  const peer = await context.newPage();
  await peer.clock.setFixedTime(timeOn(day));
  await setup(peer, pages);
  await setGoal(peer, 0);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText(/^今日拼写额度已用完/)).toBeVisible();
  await expect(submit(page)).toHaveCount(0);
  await exit(page);
  await expect(page).toHaveURL(pages.url + '#/spelling');
  await page.clock.setFixedTime(timeOn(nextDay));
  await page.reload();
  await setGoal(page, 2);
  await continueRound(page).click();
  await expect(page).toHaveURL(roundUrl);
  await expect(page.getByText(`正在续练 ${day} 的轮次。新评分计入 ${nextDay}。`)).toBeVisible();
  await score(page, 'abandon', 'Good');
  await page.getByRole('button', { name: '继续下一题' }).click();

  await peer.goto(pages.url + '#/books');
  await peer.getByRole('button', { name: '新建单词本' }).click();
  await peer.getByLabel('单词本名称').fill('另一本');
  await peer.getByRole('button', { name: '创建单词本' }).click();
  await expect(peer.getByText('另一本', { exact: true })).toBeVisible();
  await setup(peer, pages);
  await peer.getByRole('button', { name: '切换词本' }).click();
  await peer.getByRole('option', { name: /^另一本/ }).click();
  await expect(peer.getByRole('button', { name: '切换词本' })).toContainText('另一本');
  const switched = await readLearningData(page);
  expect(Object.keys(switched.stores)).toHaveLength(13);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText(/^当前单词本已切换/)).toBeVisible();
  await expect(submit(page)).toHaveCount(0);
  expect(await readLearningData(page)).toEqual(switched);

  await peer.getByRole('button', { name: '切换词本' }).click();
  await peer.getByRole('option', { name: new RegExp(`^${book.name}`) }).click();
  await expect(peer.getByRole('button', { name: '切换词本' })).toContainText(book.name);
  await peer.goto(bookUrl);
  await peer.getByRole('button', { name: '选择', exact: true }).click();
  await peer.getByRole('checkbox', { name: /^ability/ }).click();
  await peer.getByRole('button', { name: '移出', exact: true }).click();
  await peer.getByRole('dialog').getByRole('button', { name: '移出', exact: true }).click();
  await expect(peer.getByRole('checkbox', { name: /^ability/ })).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByRole('button', { name: '结束本轮并查看总结' }).click();
  await expect(page.getByRole('heading', { name: '拼写总结' })).toBeVisible();

  await page.getByRole('button', { name: '返回拼写' }).click();
  await chooseManual(page, /^abandon/);
  await start(page).click();
  await expect(answer(page)).toBeEnabled();
  await peer.getByRole('button', { name: '单词本更多操作' }).click();
  await peer.getByText('删除单词本', { exact: true }).click();
  await peer.getByRole('dialog').getByRole('button', { name: '删除单词本' }).click();
  await expect(peer).toHaveURL(pages.url + '#/books');
  const deleted = await readLearningData(page);
  expect(Object.keys(deleted.stores)).toHaveLength(13);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText(/原单词本已删除/)).toBeVisible();
  const afterDeleteRead = await readLearningData(page);
  expect(afterDeleteRead).toEqual(deleted);
  const { stores } = afterDeleteRead;
  expect(stores.spellingReviews).toMatchObject([{ studyDate: nextDay, rating: 'Good' }]);
  expect(stores.learningSessions).toEqual(expect.arrayContaining([
    expect.objectContaining({ wordbookId: book.id, studyDate: day, position: 2, status: 'completed' }),
    expect.objectContaining({ wordbookId: book.id, studyDate: nextDay, position: 0, status: 'active' }),
  ]));
});

test('释义缺失回退为听写，处理无语音、启动失败和播放后异步错误', async ({ page, pages }) => {
  await page.addInitScript(() => {
    const synth = new EventTarget();
    Object.assign(synth, {
      cancel() {},
      getVoices() {
        if (!Reflect.get(window, 'wordFlowHasVoices')) return [];
        return ['en-GB', 'en-US'].map(lang => ({ voiceURI: lang, lang, localService: true, default: true }));
      },
      speak(utterance: SpeechSynthesisUtterance) {
        if (Reflect.get(window, 'wordFlowAudioMode') === 'throw') throw new Error('Injected speech start failure');
        Reflect.set(window, 'wordFlowSpoken', { text: utterance.text, lang: utterance.lang });
        Reflect.set(window, 'wordFlowEndPlayback', (error: boolean) => {
          if (error) utterance.onerror?.call(utterance, { error: 'audio-busy' } as SpeechSynthesisErrorEvent);
          else utterance.onend?.call(utterance, new Event('end') as SpeechSynthesisEvent);
        });
      },
    });
    class Utterance {
      constructor(readonly text: string) {}
    }
    Object.defineProperties(window, {
      speechSynthesis: { configurable: true, value: synth },
      SpeechSynthesisUtterance: { configurable: true, value: Utterance },
    });
  });
  await seed(page, pages);
  await setup(page, pages);
  await chooseManual(page, /^abandon/);
  await start(page).click();
  await expect(page.getByRole('heading', { name: '根据中文释义拼写' })).toBeVisible();
  // Simulate a dictionary update dropping a translation after this session queued it.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('WordFlow');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('dictionary', 'readwrite');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
      const store = tx.objectStore('dictionary');
      const read = store.get(['e2e-fixture-1', 'word:v1:abandon']);
      read.onsuccess = () => {
        if (!read.result) { tx.abort(); return; }
        store.put({ ...read.result, translation: '' });
      };
    };
  }));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText(/中文释义当前不可用/)).toBeVisible();
  await expect(page.getByText('abandon', { exact: true })).toHaveCount(0);
  const before = await readLearningData(page);
  const playback = page.getByRole('button', { name: '播放发音', exact: true });
  const retry = page.getByRole('button', { name: '重试发音' });
  const speechError = page.getByRole('alert').filter({ hasText: '发音失败，请稍后重试' });
  expect(await page.evaluate(() => Reflect.get(window, 'wordFlowSpoken') ?? null)).toBeNull();
  await playback.click();
  await expect(page.getByRole('alert').filter({ hasText: '本机没有可用的英音' })).toBeVisible();
  await page.evaluate(() => {
    Reflect.set(window, 'wordFlowHasVoices', true);
    window.speechSynthesis.dispatchEvent(new Event('voiceschanged'));
    Reflect.set(window, 'wordFlowAudioMode', 'throw');
  });
  await retry.click();
  await expect(speechError).toBeVisible();
  await page.evaluate(() => Reflect.set(window, 'wordFlowAudioMode', 'play'));
  await retry.click();
  await expect(speechError).toHaveCount(0);
  await expect(playback).toBeDisabled();
  expect(await page.evaluate(() => Reflect.get(window, 'wordFlowSpoken'))).toEqual({ text: 'abandon', lang: 'en-GB' });
  await page.evaluate(() => Reflect.get(window, 'wordFlowEndPlayback')(true));
  await expect(speechError).toBeVisible();
  await expect(retry).toBeEnabled();
  await retry.click();
  await page.evaluate(() => Reflect.get(window, 'wordFlowEndPlayback')(false));
  await expect(playback).toBeEnabled();
  await expect(speechError).toHaveCount(0);
  expect(await readLearningData(page)).toEqual(before);

  await score(page, 'abandon', 'Good');
  await expect(feedback(page).getByText('暂无中文释义')).toBeVisible();
  await page.getByRole('button', { name: '查看总结' }).click();
  await page.getByRole('button', { name: '开始新一轮' }).click();
  await expect(page.getByText('1 词缺少中文释义，可切换为英文听写。')).toBeVisible();
  await expect(start(page)).toBeDisabled();
  await page.goto(pages.url + '#/settings?panel=all');
  await page.getByRole('radio', { name: '美音 (en-US)' }).click();
  await expect(page.getByText('本机可用的本地美音语音：1 个')).toBeVisible();
  await setup(page, pages);
  await chooseManual(page, /^abandon/);
  await expandSpellingOptions(page);
  await page.getByLabel('出题方式').selectOption('dictation');
  await start(page).click();
  await playback.click();
  expect(await page.evaluate(() => Reflect.get(window, 'wordFlowSpoken'))).toEqual({ text: 'abandon', lang: 'en-US' });
  await page.evaluate(() => Reflect.get(window, 'wordFlowEndPlayback')(false));
  await expect(playback).toBeEnabled();
  expect((await readLearningData(page)).stores.spellingReviews).toHaveLength(1);
});

async function startDailyRound(page: Page, pages: PagesFixture, words = ['abandon', 'ability']) {
  const { bookUrl } = await seed(page, pages);
  if (words.length > 2) {
    await page.goto(bookUrl);
    await page.getByRole('button', { name: '导入单词', exact: true }).click();
    await page.getByRole('radio', { name: '批量粘贴' }).click();
    await page.getByLabel('粘贴单词列表').fill(words.slice(2).join(' '));
    await page.getByRole('button', { name: '开始导入' }).click();
    await expect(page.getByText('其中 2 个匹配词典')).toBeVisible();
  }
  await setup(page, pages);
  await setGoal(page, words.length);
  await start(page).click();
  await expect(answer(page)).toBeEnabled();
}

async function openPeer(context: BrowserContext, page: Page) {
  const peer = await context.newPage();
  await peer.clock.setFixedTime(timeOn(day));
  await peer.goto(page.url());
  return peer;
}

test('已完成轮次切本或删本仅清除反馈，切回时原页面只显示总结', async ({ page, context, pages, spellingHarness }) => {
  const { book, bookUrl } = await seed(page, pages);
  await setup(page, pages);
  await chooseManual(page, /^abandon/);
  await start(page).click();
  await score(page, 'abandon', 'Good');
  const reference = await page.evaluate(() => history.state.usr.feedback as {
    sessionId: string; generation: number; operationId: string;
  });
  const peer = await openPeer(context, page);
  await peer.goto(pages.url + '#/books');
  await peer.getByRole('button', { name: '新建单词本' }).click();
  await peer.getByLabel('单词本名称').fill('另一本');
  await peer.getByRole('button', { name: '创建单词本' }).click();
  await expect(peer.getByText('另一本', { exact: true })).toBeVisible();
  await setup(peer, pages);
  await peer.addScriptTag({ content: spellingHarness });

  async function readSnapshot() {
    const before = await readLearningData(page);
    expect(Object.keys(before.stores)).toHaveLength(13);
    expect(before.generation).toBe(reference.generation);
    const snapshot = await peer.evaluate(({ sessionId, generation, operationId }) =>
      window.wordFlowSpellingTest.getSpellingRoundSnapshot(sessionId, generation, operationId), reference);
    expect(await readLearningData(page)).toEqual(before);
    expect(snapshot.view.state).toBe('completed');
    expect(snapshot.view.session).toEqual(before.stores.learningSessions[0]);
    return snapshot;
  }

  async function switchBook(name: string) {
    await peer.getByRole('button', { name: '切换词本' }).click();
    await peer.getByRole('option', { name: new RegExp(`^${name}`) }).click();
    await expect(peer.getByRole('button', { name: '切换词本' })).toContainText(name);
  }

  async function reloadSummary() {
    const before = await readLearningData(page);
    await page.reload();
    await expect(page.getByRole('heading', { name: '拼写总结' })).toBeVisible();
    await expect(page.getByText(/正确率 100%/)).toBeVisible();
    await expect(feedback(page)).toHaveCount(0);
    expect(await readLearningData(page)).toEqual(before);
  }

  const original = await readLearningData(page);
  const normal = await readSnapshot();
  expect(normal.feedback?.review).toEqual(original.stores.spellingReviews[0]);
  expect(normal.summary).toMatchObject({ scoredCount: 1, accuracy: 1, ratings: { Good: 1 } });
  await page.reload();
  await expect(feedback(page).getByRole('heading', { name: /^Good/ })).toBeVisible();
  expect(await readLearningData(page)).toEqual(original);

  await switchBook('另一本');
  expect(await readSnapshot()).toEqual({ ...normal, feedback: null });
  await reloadSummary();
  await switchBook(book.name);
  expect(await readSnapshot()).toEqual(normal);
  await reloadSummary();
  expect(await page.evaluate(id => sessionStorage.getItem(`wordflow:spelling-feedback:${id}`), reference.sessionId)).toBeNull();

  await peer.goto(bookUrl);
  await peer.getByRole('button', { name: '单词本更多操作' }).click();
  await peer.getByText('删除单词本', { exact: true }).click();
  await peer.getByRole('dialog').getByRole('button', { name: '删除单词本' }).click();
  await expect(peer).toHaveURL(pages.url + '#/books');
  const deleted = await readLearningData(page);
  expect(deleted.stores.wordbooks).not.toContainEqual(expect.objectContaining({ id: book.id }));
  expect(deleted.stores.spellingReviews).toEqual(original.stores.spellingReviews);
  expect(deleted.stores.learningSessions).toEqual(original.stores.learningSessions);
  expect(await readSnapshot()).toEqual({ ...normal, feedback: null });
  await reloadSummary();

  // Isolate the existence check with a test-only active ID that points to the deleted book.
  await peer.evaluate(id => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('WordFlow');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('user4_settings', 'readwrite');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
      const settings = tx.objectStore('user4_settings');
      const get = settings.get('app');
      get.onsuccess = () => settings.put({ ...get.result, activeWordbookId: id });
    };
  }), book.id);
  expect(await readSnapshot()).toEqual({ ...normal, feedback: null });
});

test('反馈刷新只显示本页真实评分，其他页面完成下一题后显示总结', async ({ page, context, pages }) => {
  await startDailyRound(page, pages);
  await score(page, ' ABANDON ', 'Good');
  const first = await readLearningData(page);
  expect(Object.keys(first.stores)).toHaveLength(13);
  await page.reload();
  await expect(feedback(page).getByRole('heading', { name: /^Good/ })).toBeVisible();
  await expect(feedback(page).getByText('ABANDON', { exact: true })).toBeVisible();
  expect(await readLearningData(page)).toEqual(first);

  const peer = await openPeer(context, page);
  await score(peer, 'zzz', 'Again');
  const finished = await readLearningData(peer);
  await page.reload();
  await expect(page.getByRole('heading', { name: '拼写总结' })).toBeVisible();
  await expect(feedback(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: '查看总结' })).toHaveCount(0);
  await expect(page.getByText(/正确率 50%/)).toBeVisible();
  expect(await readLearningData(page)).toEqual(finished);

  await peer.reload();
  await expect(feedback(peer).getByText('zzz', { exact: true })).toBeVisible();
  await peer.getByRole('button', { name: '查看总结' }).click();
  await peer.reload();
  await expect(peer.getByRole('heading', { name: '拼写总结' })).toBeVisible();
  await expect(feedback(peer)).toHaveCount(0);
  expect(await readLearningData(peer)).toEqual(finished);
});

test('历史记录中的答案与评分无效，也不能指向另一页已保存的真实操作', async ({ page, context, pages }) => {
  await startDailyRound(page, pages);
  await score(page, 'oops', 'Again');
  const first = await readLearningData(page);
  await page.evaluate(() => {
    const state = history.state;
    Object.assign(state.usr.feedback, { result: { review: { rating: 'Good', submission: { answer: 'fake' } } } });
    history.replaceState(state, '');
  });
  await page.reload();
  await expect(feedback(page).getByRole('heading', { name: /^Again/ })).toBeVisible();
  await expect(feedback(page).getByText('oops', { exact: true })).toBeVisible();
  expect(await readLearningData(page)).toEqual(first);

  const peer = await openPeer(context, page);
  await score(peer, 'ability', 'Good');
  const operationId = await peer.evaluate(() => history.state.usr.feedback.operationId as string);
  const finished = await readLearningData(peer);
  await page.evaluate(operationId => {
    const state = history.state;
    state.usr.feedback.operationId = operationId;
    history.replaceState(state, '');
  }, operationId);
  await page.reload();
  await expect(page.getByRole('heading', { name: '拼写总结' })).toBeVisible();
  await expect(feedback(page)).toHaveCount(0);
  expect(await readLearningData(page)).toEqual(finished);
});

test('四题轮次重放第一题只同步第四题，按流水位置判断且不重复评分', async ({ page, context, pages }) => {
  await startDailyRound(page, pages, ['abandon', 'ability', 'able', 'about']);
  await answer(page).fill(' ABANDON ');
  const peer = await openPeer(context, page);
  for (const [index, word] of ['abandon', 'ability', 'able'].entries()) {
    await peer.clock.setFixedTime(new Date(`${day}T1${3 - index}:00:00`));
    await score(peer, word, 'Good');
    await peer.getByRole('button', { name: '继续下一题' }).click();
  }
  const advanced = await readLearningData(peer);
  expect(Object.keys(advanced.stores)).toHaveLength(13);
  expect(advanced.stores.learningSessions).toMatchObject([{ position: 3 }]);
  expect(advanced.stores.spellingReviews).toHaveLength(3);
  await backgroundClick(submit(page));
  await expect(page.getByText('4 / 4 题', { exact: true })).toBeVisible();
  await expect(answer(page)).toHaveValue('');
  await expect(submit(page)).toBeEnabled();
  await expect(feedback(page)).toHaveCount(0);
  expect(await readLearningData(page)).toEqual(advanced);
});

for (const mutation of ['delete', 'change-session'] as const) {
  test(`真实评分${mutation === 'delete' ? '不存在' : '与会话不匹配'}时安全放弃历史反馈`, async ({ page, pages }) => {
    await startDailyRound(page, pages);
    await score(page, 'abandon', 'Good');
    await page.evaluate(mutation => new Promise<void>((resolve, reject) => {
      const id = history.state.usr.feedback.operationId as string;
      const open = indexedDB.open('WordFlow');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('user4_spellingReviews', 'readwrite');
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => { db.close(); reject(tx.error); };
        const store = tx.objectStore('user4_spellingReviews');
        const request = store.get(id);
        request.onsuccess = () => {
          if (!request.result) { tx.abort(); return; }
          if (mutation === 'delete') store.delete(id);
          else store.put({ ...request.result, sessionId: 'unrelated-session' });
        };
      };
    }), mutation);
    const original = await readLearningData(page);
    expect(Object.keys(original.stores)).toHaveLength(13);
    await page.reload();
    await expect(submit(page)).toBeEnabled();
    await expect(feedback(page)).toHaveCount(0);
    expect(await readLearningData(page)).toEqual(original);
  });
}

test('实际整库恢复后同一会话的旧历史反馈随代次失效', async ({ page, context, pages }) => {
  await startDailyRound(page, pages);
  await score(page, 'abandon', 'Good');
  const before = await readLearningData(page);
  const restorer = await context.newPage();
  await restorer.clock.setFixedTime(timeOn(day));
  await restorer.addInitScript(() => {
    Object.defineProperty(navigator, 'canShare', { value: () => false });
    const post = BroadcastChannel.prototype.postMessage;
    BroadcastChannel.prototype.postMessage = function (data) {
      if (this.name !== 'wordflow:data-restore') post.call(this, data);
    };
  });
  await restorer.goto(pages.url + '#/settings?panel=all');
  await restoreIdenticalBackup(restorer);
  await page.reload();
  await expect(submit(page)).toBeEnabled();
  await expect(page.getByText('2 / 2 题', { exact: true })).toBeVisible();
  await expect(feedback(page)).toHaveCount(0);
  expect(Object.keys(before.stores)).toHaveLength(13);
  expect(await readLearningData(page)).toEqual({ ...before, generation: before.generation! + 1 });
});

test('冲突已同步后再次前台读取失败撤销同步文案，仅重读恢复', async ({ page, context, pages }) => {
  await startDailyRound(page, pages);
  const peer = await openPeer(context, page);
  await answer(peer).fill('wrong');
  await score(page, 'abandon', 'Good');
  await backgroundClick(submit(peer));
  const conflict = peer.getByRole('alert').filter({ hasText: '本次操作未生效' });
  await expect(conflict).toContainText('已同步最新进度');
  await expect(submit(peer)).toBeEnabled();
  const first = await readLearningData(peer);
  expect(first.stores.learningSessions).toMatchObject([{ position: 1 }]);
  expect(first.stores.spellingReviews).toHaveLength(1);
  await page.getByRole('button', { name: '继续下一题' }).click();
  await score(page, 'ability', 'Good');
  const completed = await readLearningData(page);
  expect(completed.stores.learningSessions).toMatchObject([{ position: 2 }]);
  expect(completed.stores.spellingReviews).toHaveLength(2);

  await lockStore(peer, 'learningSessions');
  try {
    await peer.evaluate(() => {
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (key) {
        if (this.name === 'user4_learningSessions' && this.transaction.mode === 'readonly') {
          throw new DOMException('Cannot read the new checkpoint', 'UnknownError');
        }
        return get.call(this, key);
      };
      Reflect.set(window, 'allowSpellingRead', () => { IDBObjectStore.prototype.get = get; });
      window.dispatchEvent(new Event('focus'));
    });
    await expect(conflict).not.toContainText('已同步最新进度');
    await expect(submit(peer)).toBeDisabled();
  } finally {
    await releaseStore(peer);
  }
  const reread = peer.getByRole('button', { name: '重新读取断点' });
  await expect(reread).toBeEnabled();
  await expect(conflict).not.toContainText('已同步最新进度');
  await expect(submit(peer)).toBeDisabled();
  expect(Object.keys(completed.stores)).toHaveLength(13);
  expect(await readLearningData(peer)).toEqual(completed);

  await peer.evaluate(() => Reflect.get(window, 'allowSpellingRead')());
  await reread.click();
  await expect(conflict).toContainText('已同步最新进度');
  await expect(peer.getByRole('heading', { name: '拼写总结' })).toBeVisible();
  await expect(submit(peer)).toHaveCount(0);
  expect(await readLearningData(peer)).toEqual(completed);
});

test('听写无终止回调时超时解锁，迟到回调与离页计时不干扰新发音', async ({ page, pages }) => {
  await page.addInitScript(() => {
    const calls: SpeechSynthesisUtterance[] = [];
    let canceled = 0;
    const synth = Object.assign(new EventTarget(), {
      cancel() { canceled++; },
      getVoices: () => ['en-GB', 'en-US'].map(lang => ({ voiceURI: lang, lang, default: true, localService: true })),
      speak(utterance: SpeechSynthesisUtterance) { calls.push(utterance); },
    });
    class Utterance {
      constructor(readonly text: string) {}
    }
    Object.defineProperties(window, {
      speechSynthesis: { configurable: true, value: synth },
      SpeechSynthesisUtterance: { configurable: true, value: Utterance },
    });
    Reflect.set(window, 'speechTestState', () => ({ canceled, accents: calls.map(call => call.lang) }));
    Reflect.set(window, 'speechTestEmit', (index: number, error: string | null) => {
      const utterance = calls[index];
      if (error) utterance.onerror?.call(utterance, { error } as SpeechSynthesisErrorEvent);
      else utterance.onend?.call(utterance, new Event('end') as SpeechSynthesisEvent);
    });
  });
  await seed(page, pages);
  await setup(page, pages);
  await chooseManual(page, /^abandon/);
  await expandSpellingOptions(page);
  await page.getByLabel('出题方式').selectOption('dictation');
  await start(page).click();
  await page.clock.install({ time: timeOn(day) });
  const original = await readLearningData(page);
  const playback = page.getByRole('button', { name: '播放发音', exact: true });
  const emit = (index: number, error: string | null) =>
    page.evaluate(([index, error]) => Reflect.get(window, 'speechTestEmit')(index, error), [index, error] as const);
  const speechState = () => page.evaluate(() => Reflect.get(window, 'speechTestState')());

  for (const [index, error] of ['canceled', 'interrupted', null].entries()) {
    await playback.click();
    await emit(index, error);
    await expect(playback).toBeEnabled();
    await expect(page.getByRole('alert')).toHaveCount(0);
  }
  await playback.click();
  await expect(playback).toBeDisabled();
  await page.clock.fastForward(10_000);
  await expect(playback).toBeDisabled();
  await page.clock.fastForward(5_000);
  await expect(page.getByRole('alert')).toContainText('未收到发音结束确认');
  await expect(playback).toBeEnabled();
  expect(await speechState()).toMatchObject({ canceled: 4, accents: ['en-GB', 'en-GB', 'en-GB', 'en-GB'] });
  await playback.click();
  await emit(3, 'audio-busy');
  await expect(playback).toBeDisabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await emit(4, 'audio-busy');
  await expect(page.getByRole('alert')).toContainText('发音失败');
  await page.getByRole('button', { name: '重试发音' }).click();

  await exit(page);
  await expect(continueRound(page)).toBeEnabled();
  expect(Object.keys(original.stores)).toHaveLength(13);
  expect(await readLearningData(page)).toEqual(original);
  await page.goto(pages.url + '#/word/word%3Av1%3Aability');
  await page.getByRole('button', { name: '美音朗读 ability' }).click();
  const detailPlayback = await speechState();
  expect(detailPlayback.accents.at(-1)).toBe('en-US');
  await page.clock.fastForward(20_000);
  await emit(5, 'audio-busy');
  expect(await speechState()).toEqual(detailPlayback);
  await expect(page.getByText(/发音失败|未收到发音结束确认/)).toHaveCount(0);
  await emit(6, null);
  expect(await readLearningData(page)).toEqual(original);

  await page.goto(pages.url + '#/');
  await page.getByRole('button', { name: '开始背词' }).click();
  const recall = page.getByRole('button', { name: '英音朗读 abandon' });
  await expect(recall).toBeEnabled();
  const recallBeforeAudio = await readLearningData(page);
  await recall.click();
  await emit(7, 'audio-busy');
  await expect(page.getByText(/发音失败/)).toBeVisible();
  await recall.click();
  await emit(8, null);
  await expect(page.getByText(/发音失败/)).toHaveCount(0);
  expect(await readLearningData(page)).toEqual(recallBeforeAudio);
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^熟练/ }).click();
  await expect(page.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();

  await page.goto(pages.url + '#/');
  await page.getByRole('button', { name: /^今日巩固/ }).click();
  await start(page).click();
  const consolidation = page.getByRole('button', { name: '美音朗读 abandon' });
  await expect(consolidation).toBeEnabled();
  const consolidationBeforeAudio = await readLearningData(page);
  await consolidation.click();
  await emit(9, 'interrupted');
  await consolidation.click();
  await emit(10, null);
  await expect(page.getByText(/发音失败|未收到发音结束确认/)).toHaveCount(0);
  expect(await readLearningData(page)).toEqual(consolidationBeforeAudio);
});

test('数量上限的无效原生输入不能提交，修正及真正留空正常创建', async ({ page, pages }) => {
  await seed(page, pages);
  await setup(page, pages);
  await expandSpellingOptions(page);
  await page.getByLabel('选词范围').selectOption('unpracticed');
  await expect(start(page)).toBeEnabled();
  const limit = page.getByLabel('练习数量上限');
  const error = page.getByRole('alert').filter({ hasText: '请输入正整数' });
  const original = await readLearningData(page);
  expect(Object.keys(original.stores)).toHaveLength(13);

  for (const text of ['1e', '2e-']) {
    await limit.fill('');
    await limit.pressSequentially(text);
    expect(await limit.evaluate((input: HTMLInputElement) => ({ value: input.value, bad: input.validity.badInput })))
      .toEqual({ value: '', bad: true });
    await expect(error).toBeVisible();
    await expect(start(page)).toBeDisabled();
    await limit.evaluate((input: HTMLInputElement) => input.form?.requestSubmit());
    expect(await readLearningData(page)).toEqual(original);
  }
  for (const text of ['-1', '1.5', '0', '9007199254740992']) {
    await limit.fill(text);
    await expect(error).toBeVisible();
    await expect(start(page)).toBeDisabled();
    await limit.evaluate((input: HTMLInputElement) => input.form?.requestSubmit());
    expect(await readLearningData(page)).toEqual(original);
  }

  await limit.fill('1');
  await expect(error).toHaveCount(0);
  await start(page).click();
  await expect(page.getByText('1 / 1 题', { exact: true })).toBeVisible();
  await exit(page);
  await expandSpellingOptions(page);
  await page.getByLabel('选词范围').selectOption('unpracticed');
  await expect(limit).toHaveValue('');
  await expect(error).toHaveCount(0);
  await start(page).click();
  await expect(page.getByText('1 / 2 题', { exact: true })).toBeVisible();
  const after = await readLearningData(page);
  expect(after.stores.learningSessions).toHaveLength(2);
  expect(after.stores.learningSessions).toEqual(expect.arrayContaining([
    expect.objectContaining({ queue: ['word:v1:abandon'], spelling: { request: expect.objectContaining({ limit: 1 }), hintsUsed: [] } }),
    expect.objectContaining({ queue: ['word:v1:abandon', 'word:v1:ability'], spelling: { request: expect.objectContaining({ limit: null }), hintsUsed: [] } }),
  ]));
  expect({ ...after.stores, learningSessions: [] }).toEqual(original.stores);
  expect(after.generation).toBe(original.generation);
});

import { readFile } from 'node:fs/promises';
import { expect, type Locator, type Page } from '@playwright/test';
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
  await page.goto(pages.url + '#/settings');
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
  await page.getByRole('button', { name: '保存目标' }).click();
  await expect(page.getByText(new RegExp(`已完成 \\d+ / ${target} 词`))).toBeVisible();
}

async function chooseManual(page: Page, word: RegExp) {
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
  const recallPlan = page.getByRole('dialog', { name: '修改今日新词目标' });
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
  await page.getByRole('button', { name: /^单词拼写/ }).click();
  await expect(page.getByText('当前词本：手机测试词本')).toBeVisible();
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
  expect(end.version).toBe(30);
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
  await page.getByRole('button', { name: '返回', exact: true }).click();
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
        if (this.name !== 'user3_learningSessions') return put.call(this, value, key);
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
      if (this.name === 'user3_learningSessions') failed = true;
      return put.call(this, value, key);
    };
    IDBObjectStore.prototype.get = function (key) {
      if (failed && this.name === 'user3_learningSessions' && this.transaction.mode === 'readonly') {
        throw new DOMException('Injected spelling checkpoint read failure', 'UnknownError');
      }
      return get.call(this, key);
    };
    Reflect.set(window, 'allowSpellingRead', () => Object.assign(IDBObjectStore.prototype, { put, get }));
  });
  await retry.click();
  await expect(page.getByRole('alert').filter({ hasText: '操作已保存，断点读取失败' })).toBeVisible();
  await expect(feedback(page).getByRole('heading', { name: /^Good/ })).toBeVisible();
  await expect(retry).toHaveCount(0);
  await expect(submit(page)).toHaveCount(0);
  const committed = await readLearningData(page);
  expect(committed.stores.spellingReviews).toHaveLength(1);
  expect(committed.stores.learningSessions).toMatchObject([{ position: 1, status: 'completed' }]);
  await page.evaluate(() => Reflect.get(window, 'allowSpellingRead')());
  await page.getByRole('button', { name: '重新读取断点' }).click();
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
      if (this.name !== 'user3_learningSessions') return add.call(this, value, key);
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
    await restorer.goto(pages.url + '#/settings');
    await restoreIdenticalBackup(restorer);
    if (suppressBroadcast) {
      await backgroundClick(submit(page));
      await expect(page.getByRole('alert').filter({ hasText: '数据已恢复，旧操作未执行' })).toBeVisible();
      await expect(submit(page)).toHaveCount(0);
      await page.getByRole('button', { name: '重新打开首页' }).click();
    }
    await expect(page).toHaveURL(pages.url + '#/');
    await expect(page.getByRole('button', { name: /^单词拼写/ })).toBeEnabled();
    expect(await readLearningData(page)).toEqual({ ...before, generation: before.generation! + 1 });
    await page.getByRole('button', { name: /^单词拼写/ }).click();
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
  await expect(peer.getByText('当前词本：另一本')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText(/^当前单词本已切换/)).toBeVisible();
  await expect(submit(page)).toHaveCount(0);

  await peer.getByRole('button', { name: '切换词本' }).click();
  await peer.getByRole('option', { name: new RegExp(`^${book.name}`) }).click();
  await expect(peer.getByText(`当前词本：${book.name}`)).toBeVisible();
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
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText(/原单词本已删除/)).toBeVisible();
  const { stores } = await readLearningData(page);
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
  await page.goto(pages.url + '#/settings');
  await page.getByRole('radio', { name: '美音 (en-US)' }).click();
  await expect(page.getByText('本机可用的本地美音语音：1 个')).toBeVisible();
  await setup(page, pages);
  await chooseManual(page, /^abandon/);
  await page.getByLabel('出题方式').selectOption('dictation');
  await start(page).click();
  await playback.click();
  expect(await page.evaluate(() => Reflect.get(window, 'wordFlowSpoken'))).toEqual({ text: 'abandon', lang: 'en-US' });
  await page.evaluate(() => Reflect.get(window, 'wordFlowEndPlayback')(false));
  await expect(playback).toBeEnabled();
  expect((await readLearningData(page)).stores.spellingReviews).toHaveLength(1);
});

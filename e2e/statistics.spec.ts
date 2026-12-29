import { readFile } from 'node:fs/promises';
import { expect, type Page } from '@playwright/test';
import { buildRealDictFixture } from './dict-fixture';
import { test } from './pwa-server';
import { beginConsolidation, createBook, expandSpellingOptions, rateFirstWord, readLearningData, software } from './pwa-ui';
import {
  armStatisticsRead, clearStatisticsFault, installStatisticsReadControl, readStatisticsTrace, releaseStatisticsRead,
  waitForStatisticsRead,
} from './statistics-read-control';

const fixedTime = new Date('2028-02-29T13:00:00');
const rangeOptionLabels = { '7d': '7天', '30d': '30天', '90d': '90天', all: '全部' } as const;
type RangeKey = keyof typeof rangeOptionLabels;

const nav = (page: Page) => page.getByRole('navigation', { name: '主导航' });

async function leaveSettingsIfNavHidden(page: Page) {
  if (await nav(page).isVisible()) return;
  if (page.url().includes('panel=')) {
    await page.getByRole('button', { name: '返回' }).click();
    await expect(page).not.toHaveURL(/panel=/);
  }
  if (!(await nav(page).isVisible())) {
    await page.getByRole('button', { name: '返回' }).click();
  }
  await expect(nav(page)).toBeVisible();
}

async function openTabFromSettings(page: Page, tab: '学习' | '统计') {
  await leaveSettingsIfNavHidden(page);
  const link = nav(page).getByRole('link', { name: tab });
  if ((await link.getAttribute('aria-current')) !== 'page') {
    await link.click();
  }
}
const dataPanel = (page: Page) => page.getByRole('region', { name: '数据备份与恢复' });
const overview = (page: Page) => page.getByRole('region', { name: '区间摘要' });
const trend = (page: Page) => page.getByRole('region', { name: '学习趋势' });
const entries = (page: Page) => page.getByRole('navigation', { name: '统计详情分类' });
const rangeGroup = (page: Page) => page.getByRole('radiogroup', { name: '时间范围' });
const refresh = (page: Page) => page.getByRole('button', { name: '重新读取' });

async function selectRange(page: Page, range: RangeKey) {
  await rangeGroup(page).getByRole('radio', { name: rangeOptionLabels[range] }).click();
}

async function expectRange(page: Page, range: RangeKey) {
  await expect(rangeGroup(page).getByRole('radio', { name: rangeOptionLabels[range] })).toHaveAttribute('aria-checked', 'true');
}

async function expectCounts(page: Page, newWords: number, reviewWords: number, spellingWords: number) {
  const n = newWords.toLocaleString('zh-CN');
  const r = reviewWords.toLocaleString('zh-CN');
  const s = spellingWords.toLocaleString('zh-CN');
  await expect(trend(page).getByText(`新学 ${n} 词 · 复习 ${r} 词 · 拼写 ${s} 词`)).toBeVisible();
}

async function expectLoading(page: Page, range: RangeKey) {
  await expectRange(page, range);
  await expect(page.getByText('正在读取学习统计…')).toBeVisible();
  await expect(overview(page)).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
}

async function expectReadError(page: Page) {
  await expect(page.getByRole('alert')).toContainText('读取学习统计失败');
  await expect(page.getByText('正在读取学习统计…')).toHaveCount(0);
  await expect(overview(page)).toHaveCount(0);
  await expect(refresh(page)).toBeEnabled();
}

async function seedOrClearRecall(page: Page, seed: boolean) {
  await page.evaluate(seed => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('WordFlow');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('user4_recallReviews', 'readwrite');
      const reviews = tx.objectStore('user4_recallReviews');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
      if (seed) reviews.add({ id: 'audit-score', studyDate: '2028-02-29', reviewedAt: Date.now(),
        wordId: 'word:v1:abandon', sessionId: 'historical-session', task: 'new', rating: 'Again' });
      else reviews.delete('audit-score');
    };
  }), seed);
}

async function downloadBackup(page: Page) {
  const download = page.waitForEvent('download');
  await dataPanel(page).getByRole('button', { name: '保存备份文件' }).click();
  const path = await (await download).path();
  if (!path) throw new Error('Missing the downloaded backup');
  return readFile(path);
}

async function restoreStatisticsBackup(page: Page, buffer: Buffer) {
  const chooser = page.waitForEvent('filechooser');
  await dataPanel(page).getByRole('button', { name: '选择备份文件恢复' }).click();
  await (await chooser).setFiles({ name: 'wordflow-backup.json', mimeType: 'application/json', buffer });
  await dataPanel(page).getByRole('button', { name: '生成恢复前保护备份' }).click();
  await downloadBackup(page);
  await dataPanel(page).getByRole('button', { name: '我已保存保护备份' }).click();
  await page.getByRole('button', { name: '确认替换并恢复' }).click();
  await expect(page.getByText('已恢复备份，学习数据已重新加载。')).toBeVisible();
}

test('统计入口、空数据、范围切换、深色显示与读取失败重试保持全表一致', async ({ page, pages }) => {
  pages.dictionary = buildRealDictFixture();
  await page.addInitScript(() => {
    const transaction = IDBDatabase.prototype.transaction;
    let fail = false;
    IDBDatabase.prototype.transaction = function (names, mode, options) {
      const stores = new Set(typeof names === 'string' ? [names] : names);
      if (fail && mode === 'readonly' && stores.has('user4_consolidationRatings') && stores.has('user4_recallReviews')) {
        throw new DOMException('Injected statistics read failure', 'UnknownError');
      }
      return transaction.call(this, names, mode, options);
    };
    Object.assign(window, { failStatisticsRead: (value: boolean) => { fail = value; } });
  });
  await page.clock.setFixedTime(fixedTime);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await openTabFromSettings(page, '学习');
  const baseline = await readLearningData(page);
  await nav(page).getByRole('link', { name: '统计' }).click();
  await expect(page.getByRole('heading', { name: '学习统计' })).toBeVisible();
  await expect(overview(page).getByText('所选范围暂无学习记录')).toBeVisible();
  await expectRange(page, '7d');
  // 7-day range must not render disabled pagination controls.
  await expect(trend(page).getByRole('button', { name: '更早日期' })).toHaveCount(0);
  await expectCounts(page, 0, 0, 0);

  await selectRange(page, '90d');
  await expect(overview(page).getByText(/2027-12-02 至 2028-02-29/)).toBeVisible();
  await selectRange(page, 'all');
  await expect(overview(page).getByText(/2028-02-29 至 2028-02-29/)).toBeVisible();

  // Verify unscored spelling shows "暂无数据" (never fake 0%) in Detailed Records and History.
  await entries(page).getByRole('button', { name: /^详细记录/ }).click();
  await page.getByRole('radiogroup', { name: '详细记录分类' }).getByRole('radio', { name: '拼写' }).click();
  await expect(page.getByText('暂无数据', { exact: true })).toBeVisible();
  if (page.viewportSize()!.width < 960) {
    await page.getByRole('button', { name: '统计总览' }).click();
  }
  await entries(page).getByRole('button', { name: /^累计学习历史/ }).click();
  await expect(page.getByText('暂无数据', { exact: true })).toBeVisible();
  if (page.viewportSize()!.width < 960) {
    await page.getByRole('button', { name: '统计总览' }).click();
  }

  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(await readLearningData(page)).toEqual(baseline);
  await nav(page).getByRole('link', { name: '学习' }).click();

  await page.evaluate(() => { Reflect.get(window, 'failStatisticsRead')(true); });
  await nav(page).getByRole('link', { name: '统计' }).click();
  await expect(page.getByRole('alert')).toContainText('读取学习统计失败');
  await page.evaluate(() => { Reflect.get(window, 'failStatisticsRead')(false); });
  await refresh(page).click();
  await expect(overview(page).getByText('所选范围暂无学习记录')).toBeVisible();
  expect(await readLearningData(page)).toEqual(baseline);
});

test('跨页评分、全量恢复、离线重开均刷新对应快照并保留全表隔离', async ({ page, context, pages, consolidationHarness }) => {
  pages.dictionary = buildRealDictFixture();
  await page.clock.setFixedTime(fixedTime);
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await openTabFromSettings(page, '学习');
  await createBook(page);

  await page.goto(pages.url + '#/settings?panel=all');
  await dataPanel(page).getByRole('button', { name: '完整备份', exact: true }).click();
  const initial = await downloadBackup(page);
  const baseline = await readLearningData(page);
  expect(Object.keys(baseline.stores)).toHaveLength(13);
  const stats = await context.newPage();
  await installStatisticsReadControl(stats);
  await stats.clock.setFixedTime(fixedTime);
  await stats.goto(pages.url + '#/statistics');
  await expectCounts(stats, 0, 0, 0);
  expect(await readLearningData(stats)).toEqual(baseline);

  await page.goto(pages.url + '#/');
  const lastRead = (await readStatisticsTrace(stats)).at(-1)!.id;
  await armStatisticsRead(stats, 'abort', true);
  await rateFirstWord(page);
  const afterRecall = await readLearningData(page);
  expect(afterRecall.stores.recallReviews).toHaveLength(1);
  await waitForStatisticsRead(stats, lastRead, { range: '7d', outcome: 'abort' });
  await expectReadError(stats);
  expect(await readLearningData(stats)).toEqual(afterRecall);
  await clearStatisticsFault(stats);
  await refresh(stats).click();
  await expectCounts(stats, 1, 0, 0);

  await page.goto(pages.url + '#/');
  const round = await beginConsolidation(page, consolidationHarness);
  if (round.state !== 'ready') throw new Error('Expected a ready consolidation presentation');
  await page.evaluate(async ({ session, generation, current }) => {
    await window.wordFlowConsolidationTest.rateConsolidation({ sessionId: session.id, operationId: current.operationId,
      rating: 'Good', activeDurationMs: 3_000 }, generation);
  }, round);
  await expect(trend(stats).getByText('1 词 · 1 次 · 1 轮 · 3秒')).toBeVisible();
  await expectCounts(stats, 1, 0, 0);

  await page.goto(pages.url + '#/spelling');
  await expandSpellingOptions(page);
  await page.getByLabel('选词范围').selectOption('manual');
  await page.getByRole('checkbox', { name: /^abandon/ }).check();
  await page.getByRole('button', { name: '开始练习', exact: true }).click();
  await page.getByRole('textbox', { name: '拼写答案' }).fill('abandon');
  await page.getByRole('button', { name: '提交答案' }).click();
  await expect(page.getByLabel('答案反馈').getByRole('heading', { name: /^Good/ })).toBeVisible();
  await expectCounts(stats, 1, 0, 1);
  await expect(trend(stats).getByText('100%（1/1 次）')).toBeVisible();

  // Inspect Detailed Records -> Consolidation accordion & Spelling sample size before restore.
  await entries(stats).getByRole('button', { name: /^详细记录/ }).click();
  await stats.getByRole('radiogroup', { name: '详细记录分类' }).getByRole('radio', { name: '拼写' }).click();
  await expect(stats.getByText('100%（1/1 次）').first()).toBeVisible();
  await stats.getByRole('radiogroup', { name: '详细记录分类' }).getByRole('radio', { name: '今日巩固' }).click();
  await expect(stats.getByLabel('今日巩固每日记录').getByText('1 词 · 1 次 · 1 轮 · 3秒')).toBeVisible();
  await expect(stats.getByLabel('今日巩固每日记录').getByText('认识 1', { exact: true })).toBeVisible();

  const scored = await readLearningData(page);
  expect(scored.stores.recallReviews).toHaveLength(1);
  expect(scored.stores.spellingReviews).toHaveLength(1);
  expect(scored.stores.consolidationRatings).toHaveLength(1);
  expect(await readLearningData(stats)).toEqual(scored);

  await page.goto(pages.url + '#/settings?panel=all');
  await restoreStatisticsBackup(page, initial);
  await expect(stats.getByText(/所选范围内暂无今日巩固记录/)).toBeVisible();
  if (stats.viewportSize()!.width < 960) {
    await stats.getByRole('button', { name: '统计总览' }).click();
  }
  await expectCounts(stats, 0, 0, 0);
  expect(await readLearningData(stats)).toEqual({ ...baseline, generation: 1 });

  expect(await stats.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await stats.close();
  await context.setOffline(true);
  const offline = await context.newPage();
  await offline.clock.setFixedTime(fixedTime);
  await offline.goto(pages.url + '#/statistics');
  await expectCounts(offline, 0, 0, 0);
  await entries(offline).getByRole('button', { name: /^各词本进度/ }).click();
  await expect(offline.getByRole('heading', { name: '手机测试词本' })).toBeVisible();
  expect(await readLearningData(offline)).toEqual({ ...baseline, generation: 1 });
});

for (const fault of ['abort', 'unknown'] as const) {
  test(`P2-1 真实统计事务首次失败及手动重读 (${fault})`, async ({ page, pages }) => {
    pages.dictionary = buildRealDictFixture();
    await installStatisticsReadControl(page);
    await page.clock.setFixedTime(fixedTime);
    await page.goto(pages.url + '#/settings?panel=all');
    await expect(software(page).getByText('可完整离线使用')).toBeVisible();
    await seedOrClearRecall(page, true);
    await leaveSettingsIfNavHidden(page);
    const baseline = await readLearningData(page);
    expect(baseline).toMatchObject({ version: 40, generation: 0 });
    expect(Object.keys(baseline.stores)).toHaveLength(13);

    await armStatisticsRead(page, fault, true);
    await nav(page).getByRole('link', { name: '统计' }).click();
    await waitForStatisticsRead(page, 0, { range: '7d', outcome: fault });
    await expectReadError(page);
    expect(await readLearningData(page)).toEqual(baseline);
    const last = (await readStatisticsTrace(page)).at(-1)!.id;
    await clearStatisticsFault(page);
    await refresh(page).click();
    await waitForStatisticsRead(page, last, { range: '7d', outcome: 'complete' });
    await expectCounts(page, 1, 0, 0);
    await expect(refresh(page)).toBeEnabled();
    expect(await readLearningData(page)).toEqual(baseline);
  });
}

test('P2-1 已有统计后中止、故障期间离页、迟到错误及重新进入', async ({ page, pages }) => {
  pages.dictionary = buildRealDictFixture();
  await installStatisticsReadControl(page);
  await page.clock.setFixedTime(fixedTime);
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await seedOrClearRecall(page, true);
  await leaveSettingsIfNavHidden(page);
  const baseline = await readLearningData(page);
  await nav(page).getByRole('link', { name: '统计' }).click();
  await expectCounts(page, 1, 0, 0);

  const start = (await readStatisticsTrace(page)).at(-1)!.id;
  await armStatisticsRead(page, 'abort');
  await refresh(page).click();
  const failed = await waitForStatisticsRead(page, start, { range: '7d', outcome: 'abort' });
  await expectReadError(page);
  expect(await readLearningData(page)).toEqual(baseline);
  await refresh(page).click();
  const recovered = await waitForStatisticsRead(page, failed.id, { range: '7d', outcome: 'complete' });
  await expectCounts(page, 1, 0, 0);

  await armStatisticsRead(page, 'hold-abort');
  await refresh(page).click();
  const held = await waitForStatisticsRead(page, recovered.id, { range: '7d', outcome: 'abort' });
  await expectLoading(page, '7d');
  await page.getByRole('button', { name: '设置' }).click();
  await page.getByRole('button', { name: '展开全部设置' }).click();
  await expect(page.getByRole('heading', { name: '设置' })).toBeVisible();
  await releaseStatisticsRead(page, held.id);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await readLearningData(page)).toEqual(baseline);
  await openTabFromSettings(page, '统计');
  await expectCounts(page, 1, 0, 0);
  await expect(refresh(page)).toBeEnabled();
  expect(await readLearningData(page)).toEqual(baseline);
});

test('P2-2 快速范围往返、刷新重叠和浏览器后退前进保持读取身份', async ({ page, pages }) => {
  pages.dictionary = buildRealDictFixture();
  await installStatisticsReadControl(page);
  await page.clock.setFixedTime(fixedTime);
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await openTabFromSettings(page, '统计');
  await expectCounts(page, 0, 0, 0);
  const baseline = await readLearningData(page);
  const first = (await readStatisticsTrace(page)).at(-1)!;
  await armStatisticsRead(page, 'hold-complete');
  await selectRange(page, '30d');
  const old = await waitForStatisticsRead(page, first.id, { range: '30d', outcome: 'complete', generation: 0, scores: 0 });
  await expectLoading(page, '30d');
  expect(await readLearningData(page)).toEqual(baseline);
  await seedOrClearRecall(page, true);
  const scored = await readLearningData(page);
  expect(scored).toEqual({ ...baseline, stores: { ...baseline.stores, recallReviews: [expect.objectContaining({ id: 'audit-score' })] } });
  await armStatisticsRead(page, 'hold-complete');
  await selectRange(page, '7d');
  const again = await waitForStatisticsRead(page, old.id, { range: '7d', outcome: 'complete', generation: 0, scores: 1 });
  await expectLoading(page, '7d');
  await releaseStatisticsRead(page, again.id);
  await expectCounts(page, 1, 0, 0);
  await releaseStatisticsRead(page, old.id);
  await expectCounts(page, 1, 0, 0);
  expect(await readLearningData(page)).toEqual(scored);

  await armStatisticsRead(page, 'hold-abort');
  await refresh(page).click();
  const refreshRead = await waitForStatisticsRead(page, again.id, { range: '7d', outcome: 'abort' });
  await page.evaluate(() => { location.hash = '/statistics?range=30d'; });
  const next = await waitForStatisticsRead(page, refreshRead.id, { range: '30d', outcome: 'complete' });
  await expectCounts(page, 1, 0, 0);
  await releaseStatisticsRead(page, refreshRead.id);
  await expect(page.getByRole('alert')).toHaveCount(0);

  await armStatisticsRead(page, 'hold-complete');
  await page.evaluate(() => history.back());
  const back = await waitForStatisticsRead(page, next.id, { range: '7d', outcome: 'complete', generation: 0, scores: 1 });
  await expectLoading(page, '7d');
  await releaseStatisticsRead(page, back.id);
  await expectCounts(page, 1, 0, 0);
  await armStatisticsRead(page, 'hold-complete');
  await page.evaluate(() => history.forward());
  const forward = await waitForStatisticsRead(page, back.id, { range: '30d', outcome: 'complete', generation: 0, scores: 1 });
  await expectLoading(page, '30d');
  await releaseStatisticsRead(page, forward.id);
  await expectCounts(page, 1, 0, 0);

  for (let i = 0; i < 3; i++) {
    await page.getByRole('button', { name: '设置' }).click();
    await page.getByRole('button', { name: '展开全部设置' }).click();
    await expect(overview(page)).toHaveCount(0);
    const count = (await readStatisticsTrace(page)).length;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    expect((await readStatisticsTrace(page)).length).toBe(count);
    await openTabFromSettings(page, '统计');
    await expectCounts(page, 1, 0, 0);
    expect((await readStatisticsTrace(page)).length).toBe(count + 1);
    expect(await readLearningData(page)).toEqual(scored);
  }
});

for (const broadcast of [true, false]) {
  test(`P2-2 7→30→7 与真实全量恢复交错 (${broadcast ? '有' : '无'}恢复广播)`, async ({ page, context, pages }) => {
    pages.dictionary = buildRealDictFixture();
    if (!broadcast) await page.addInitScript(() => {
      const post = BroadcastChannel.prototype.postMessage;
      BroadcastChannel.prototype.postMessage = function (value) {
        if (this.name !== 'wordflow:data-restore') post.call(this, value);
      };
    });
    await page.clock.setFixedTime(fixedTime);
    await page.goto(pages.url + '#/settings?panel=all');
    await expect(software(page).getByText('可完整离线使用')).toBeVisible();
    await seedOrClearRecall(page, true);
    await dataPanel(page).getByRole('button', { name: '完整备份', exact: true }).click();
    const file = await downloadBackup(page);
    const incoming = await readLearningData(page);
    await seedOrClearRecall(page, false);
    const before = await readLearningData(page);
    expect(before.stores.recallReviews).toHaveLength(0);
    expect(incoming.stores.recallReviews).toHaveLength(1);

    const stats = await context.newPage();
    await installStatisticsReadControl(stats);
    await stats.clock.setFixedTime(fixedTime);
    await stats.goto(pages.url + '#/statistics');
    await expectCounts(stats, 0, 0, 0);
    const first = (await readStatisticsTrace(stats)).at(-1)!;
    await armStatisticsRead(stats, 'hold-complete', true);
    await selectRange(stats, '30d');
    const old = await waitForStatisticsRead(stats, first.id, { range: '30d', outcome: 'complete', generation: 0, scores: 0 });
    await expectLoading(stats, '30d');
    expect(await readLearningData(stats)).toEqual(before);
    await restoreStatisticsBackup(page, file);
    const restored = { ...incoming, generation: 1 };
    expect(await readLearningData(stats)).toEqual(restored);
    await selectRange(stats, '7d');
    const latest = await waitForStatisticsRead(stats, old.id, { range: '7d', outcome: 'complete', generation: 1, scores: 1 });
    await expectLoading(stats, '7d');
    await clearStatisticsFault(stats);
    await releaseStatisticsRead(stats, latest.id);
    await expectCounts(stats, 1, 0, 0);
    await releaseStatisticsRead(stats, old.id);
    await expectCounts(stats, 1, 0, 0);
    await expect(stats.getByRole('alert')).toHaveCount(0);
    expect(await readLearningData(stats)).toEqual(restored);
  });
}

test('大词本和大量历史仍可读取，查询前后 13 张用户表与代次一致', async ({ page, pages, browserName }, testInfo) => {
  test.setTimeout(120_000);
  const memberCount = browserName === 'webkit' ? 1_000 : 6_000;
  pages.dictionary = buildRealDictFixture();
  await page.clock.setFixedTime(fixedTime);
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.evaluate(async memberCount => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('WordFlow');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => resolve(open.result);
    });
    function seed(stores: string[], write: (tx: IDBTransaction) => void) {
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(stores, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        write(tx);
      });
    }
    try {
      const wordbookId = 'statistics-performance';
      const createdAt = new Date('2028-02-29T12:00:00').getTime();
      await seed(['user4_wordbooks'], tx => { tx.objectStore('user4_wordbooks').add({ id: wordbookId, name: '大量历史词本', createdAt }); });
      for (let start = 0; start < memberCount; start += 250) {
        await seed(['user4_wordbookMembers', 'user4_recallReviews'], tx => {
          const members = tx.objectStore('user4_wordbookMembers');
          const reviews = tx.objectStore('user4_recallReviews');
          for (let index = start; index < start + 250; index++) {
            const wordId = `word:v1:word${index}`;
            members.add({ wordbookId, wordId, position: index });
            for (let repeat = 0; repeat < 4; repeat++) {
              reviews.add({ id: `review-${index}-${repeat}`, sessionId: `legacy-${Math.floor(index / 20)}`, wordId,
                task: 'review', rating: 'Good', studyDate: '2028-02-29', reviewedAt: createdAt + 1000 * index + repeat });
            }
          }
        });
      }
    } finally {
      db.close();
    }
  }, memberCount);

  await leaveSettingsIfNavHidden(page);
  const baseline = await readLearningData(page);
  const started = performance.now();
  await nav(page).getByRole('link', { name: '统计' }).click();
  await expectCounts(page, 0, memberCount, 0);
  const elapsed = Math.round(performance.now() - started);
  testInfo.annotations.push({ type: 'statistics-render-ms', description: String(elapsed) });
  expect(elapsed).toBeLessThan(15_000);
  await entries(page).getByRole('button', { name: /^各词本进度/ }).click();
  await expect(page.getByRole('heading', { name: '大量历史词本' })).toBeVisible();
  expect(baseline.stores.recallReviews).toHaveLength(4 * memberCount);
  expect(await readLearningData(page)).toEqual(baseline);
});

test('P2-3 同规模混合流水在 5 秒内呈现，今日巩固跨批完整', async ({ page, pages }, testInfo) => {
  // WebKit prepares the native fixture separately from the measured page read.
  test.setTimeout(240_000);
  pages.dictionary = buildRealDictFixture();
  await page.clock.setFixedTime(fixedTime);
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  const preparation = performance.now();
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('WordFlow');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const studyDate = '2028-02-29';
    const now = Date.now();
    const history = Array.from({ length: 1_000 }, (_, index) => ({
      id: `r${index * 13 + 1}`, wordId: `word:v1:w${index * 13}`, studyDate, sessionId: `s${index}`,
      rating: ['Again', 'Hard', 'Good'][index % 3], reviewedAt: index,
    }));
    const seed: Array<[string, unknown[]]> = [
      ['wordbooks', [{ id: 'a', name: '混合流水 A', createdAt: now }, { id: 'b', name: '混合流水 B', createdAt: now }]],
      ['wordbookMembers', history.flatMap(({ wordId }, position) => ['a', 'b'].map(wordbookId => ({ wordId, wordbookId, position })))],
      ['recallReviews', history.map((row, index) => ({ ...row, task: ['new', 'review', 'earlyReview'][index % 3] }))],
      ['spellingReviews', history],
      ['consolidationRatings', history.flatMap(({ id, wordId, sessionId, reviewedAt }, index) => [0, 1].map(position => ({
        id: `${id}-${position}`, wordId, sessionId, position, studyDate, ratedAt: reviewedAt,
        activeDurationMs: 100, rating: ['Again', 'Hard', 'Good', 'Easy'][(2 * index + position) % 4],
      })))],
      ['learningSessions', history.map(({ sessionId }) => ({ id: sessionId, mode: 'recall', position: 1, studyDate, activeDurationMs: 100 }))],
      ['recallCards', history.map(({ wordId }) => ({ wordId, firstLearnedAt: 10, fsrs: { state: 'review', dueAt: now } }))],
      ['spellingCards', history.map(({ wordId }) => ({ wordId, status: 'mastered', fsrs: { dueAt: now + 10 } }))],
    ];
    try {
      for (const [name, rows] of seed) {
        for (let offset = 0; offset < rows.length; offset += 400) {
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(`user4_${name}`, 'readwrite');
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
            const table = tx.objectStore(`user4_${name}`);
            for (const row of rows.slice(offset, offset + 400)) table.add(row);
          });
        }
      }
    } finally { db.close(); }
  });
  testInfo.annotations.push({ type: 'statistics-mixed-preparation-ms', description: String(Math.round(performance.now() - preparation)) });
  const baseline = await readLearningData(page);
  expect(baseline).toMatchObject({ version: 40, generation: 0 });
  expect(baseline.stores.wordbookMembers).toHaveLength(2_000);
  expect(baseline.stores.recallReviews).toHaveLength(1_000);
  expect(baseline.stores.spellingReviews).toHaveLength(1_000);
  expect(baseline.stores.consolidationRatings).toHaveLength(2_000);
  const started = performance.now();
  await page.evaluate(() => { location.hash = '/statistics?range=all'; });
  await expectCounts(page, 334, 666, 1_000);
  const rendered = Math.round(performance.now() - started);
  testInfo.annotations.push({ type: 'statistics-mixed-render-ms', description: String(rendered) });
  expect(rendered).toBeLessThan(5_000);
  await expect(trend(page).getByText('1,000 词 · 2,000 次 · 1,000 轮 · 3分 20秒')).toBeVisible();
  await entries(page).getByRole('button', { name: /^详细记录/ }).click();
  await page.getByRole('radiogroup', { name: '详细记录分类' }).getByRole('radio', { name: '今日巩固' }).click();
  const consPanel = page.getByLabel('今日巩固每日记录');
  await expect(consPanel.getByText('不认识 500', { exact: true })).toBeVisible();
  await expect(consPanel.getByText('模糊 500', { exact: true })).toBeVisible();
  await expect(consPanel.getByText('认识 500', { exact: true })).toBeVisible();
  await expect(consPanel.getByText('熟练 500', { exact: true })).toBeVisible();
  if (page.viewportSize()!.width < 960) {
    await page.getByRole('button', { name: '统计总览' }).click();
  }
  await entries(page).getByRole('button', { name: /^各词本进度/ }).click();
  await expect(page.getByRole('heading', { name: '混合流水 B' })).toBeVisible();
  expect(await readLearningData(page)).toEqual(baseline);
});

test('统计子视图深链接、浏览器往返、各词本不切换当前本与五种视口无横向溢出', async ({ page, pages }) => {
  pages.dictionary = buildRealDictFixture();
  await page.clock.setFixedTime(fixedTime);
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await openTabFromSettings(page, '学习');
  await createBook(page);

  // Seed a second wordbook so we can verify browsing it from Statistics does not alter activeWordbookId.
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('WordFlow');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['user4_wordbooks', 'user4_wordbookMembers'], 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        tx.objectStore('user4_wordbooks').add({ id: 'second-book', name: '备选词本', createdAt: Date.now() + 1 });
        tx.objectStore('user4_wordbookMembers').add({ wordbookId: 'second-book', wordId: 'word:v1:abandon', position: 0 });
      });
    } finally {
      db.close();
    }
  });
  const baseline = await readLearningData(page);

  // Deep link to Forecast subview and return cleanly to Overview.
  await page.goto(pages.url + '#/statistics?range=30d&view=forecast');
  await expect(page.getByText(/基准时间：2028-02-29 13:00/)).toBeVisible();
  if (page.viewportSize()!.width < 960) {
    await page.getByRole('button', { name: '统计总览' }).click();
    await expectRange(page, '30d');
  }

  // Enter Books subview and navigate to second-book word list without changing activeWordbookId.
  await entries(page).getByRole('button', { name: /^各词本进度/ }).click();
  await page.getByRole('link', { name: '进入「备选词本」词表' }).click();
  await expect(page.getByRole('heading', { name: '备选词本' })).toBeVisible();
  expect(await readLearningData(page)).toEqual(baseline);

  // Browser back returns to statistics Books subview.
  await page.goBack();
  await expect(page.getByRole('heading', { name: '全局去重学习进度' })).toBeVisible();

  // Check zero page-level horizontal overflow across all 5 required viewports and all subviews.
  const viewports: Array<[number, number]> = [
    [320, 568],
    [390, 844],
    [820, 1180],
    [1180, 820],
    [1440, 900],
  ];
  for (const [width, height] of viewports) {
    await page.setViewportSize({ width, height });
    for (const hash of [
      '#/statistics?range=7d',
      '#/statistics?range=30d&view=records',
      '#/statistics?range=30d&view=records&tab=consolidation',
      '#/statistics?range=7d&view=books',
      '#/statistics?range=7d&view=forecast',
      '#/statistics?range=7d&view=history',
    ]) {
      await page.goto(pages.url + hash);
      await expect(page.getByText('正在读取学习统计…')).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }

  expect(await readLearningData(page)).toEqual(baseline);
});

test('PR #18 审查修复：返回保留范围、趋势翻页日期同步、宽屏历史栈与触控尺寸保持全表零写入', async ({ page, context, pages }) => {
  pages.dictionary = buildRealDictFixture();
  await page.clock.setFixedTime(fixedTime);
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();

  // Seed multi-day recall + consolidation data on 2028-02-28 and 2028-02-15.
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('WordFlow');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const now = new Date('2028-02-29T13:00:00').getTime();
    const dayMs = 86_400_000;
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['user4_recallReviews', 'user4_consolidationRatings'], 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        tx.objectStore('user4_recallReviews').add({
          id: 'rev-28',
          wordId: 'word:v1:abandon',
          sessionId: 'legacy',
          task: 'new',
          rating: 'Good',
          studyDate: '2028-02-28',
          reviewedAt: now - dayMs,
        });
        tx.objectStore('user4_recallReviews').add({
          id: 'rev-15',
          wordId: 'word:v1:ability',
          sessionId: 'legacy',
          task: 'new',
          rating: 'Easy',
          studyDate: '2028-02-15',
          reviewedAt: now - 14 * dayMs,
        });
        tx.objectStore('user4_consolidationRatings').add({
          id: 'cons-15',
          sessionId: 'cs-15',
          wordId: 'word:v1:ability',
          position: 0,
          rating: 'Good',
          studyDate: '2028-02-15',
          ratedAt: now - 14 * dayMs,
          activeDurationMs: 5_000,
        });
      });
    } finally {
      db.close();
    }
  });
  const baseline = await readLearningData(page);

  // P2-1: Narrow screen range change inside subviews is preserved when returning to overview.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(pages.url + '#/statistics?range=7d');
  await expectRange(page, '7d');
  await entries(page).getByRole('button', { name: /^详细记录/ }).click();
  await selectRange(page, '30d');
  await expect(page.getByText(/最近 30 天/)).toBeVisible();
  await page.getByRole('button', { name: '统计总览' }).click();
  await expectRange(page, '30d');

  await entries(page).getByRole('button', { name: /^累计学习历史/ }).click();
  await page.getByRole('button', { name: /切换至「全部」/ }).click();
  await expect(page.getByText(/全部时间可按日归属背诵时长/)).toBeVisible();
  await page.getByRole('button', { name: '统计总览' }).click();
  await expectRange(page, 'all');

  // P2-1 deep link: fresh tab directly on subview returns cleanly to in-app overview.
  const deepTab = await context.newPage();
  await deepTab.setViewportSize({ width: 390, height: 844 });
  await deepTab.clock.setFixedTime(fixedTime);
  await deepTab.goto(pages.url + '#/statistics?range=90d&view=forecast');
  await expect(deepTab.getByText(/基准时间：2028-02-29 13:00/)).toBeVisible();
  await deepTab.getByRole('button', { name: '统计总览' }).click();
  await expectRange(deepTab, '90d');
  await expect(trend(deepTab)).toBeVisible();
  await deepTab.close();

  // P2-2: Paging in 90d syncs URL date, selected bar, detail card, Detailed Records, and copied link.
  await selectRange(page, '90d');
  await trend(page).getByRole('button', { name: '2028-02-28 新学 1 词' }).click();
  await expect(page).toHaveURL(/date=2028-02-28/);
  await trend(page).getByRole('button', { name: '更早日期' }).click();
  await expect(page).toHaveURL(/date=2028-02-15/);
  await expect(trend(page).getByRole('button', { name: '2028-02-15 新学 1 词' })).toHaveAttribute('aria-pressed', 'true');
  await trend(page).getByRole('button', { name: '查看详细记录' }).click();
  await expect(page).toHaveURL(/view=records/);
  await expect(page).toHaveURL(/date=2028-02-15/);
  await expect(page.getByText('2028-02-02 至 2028-02-15')).toBeVisible();
  await expect(
    page.getByRole('table', { name: '每日学习数量' }).getByRole('row', { name: /^2028-02-15 / }),
  ).toHaveAttribute('data-selected', 'true');

  // Reopen copied link in a fresh tab and verify exact date + window restoration.
  const copiedUrl = page.url();
  const reopen = await context.newPage();
  await reopen.setViewportSize({ width: 390, height: 844 });
  await reopen.clock.setFixedTime(fixedTime);
  await reopen.goto(copiedUrl);
  await expect(reopen.getByText('2028-02-02 至 2028-02-15')).toBeVisible();
  await expect(
    reopen.getByRole('table', { name: '每日学习数量' }).getByRole('row', { name: /^2028-02-15 / }),
  ).toHaveAttribute('data-selected', 'true');
  await reopen.close();

  // Invalid date in URL falls back cleanly to 2028-02-29.
  await page.goto(pages.url + '#/statistics?range=7d&date=2028-02-30');
  await expect(trend(page).getByRole('button', { name: '2028-02-29 新学 0 词' })).toHaveAttribute('aria-pressed', 'true');

  // P3-1: Narrow -> enter detail -> expand to wide -> switch right panels (no history bloat) -> shrink -> back to overview.
  await page.goto(pages.url + '#/statistics?range=7d');
  await entries(page).getByRole('button', { name: /^详细记录/ }).click();
  await expect(page).toHaveURL(/view=records/);
  const historyLen = await page.evaluate(() => history.length);

  await page.setViewportSize({ width: 1180, height: 820 });
  await entries(page).getByRole('button', { name: /^各词本进度/ }).click();
  await expect(page).toHaveURL(/view=books/);
  await entries(page).getByRole('button', { name: /^复习预测/ }).click();
  await expect(page).toHaveURL(/view=forecast/);
  await entries(page).getByRole('button', { name: /^累计学习历史/ }).click();
  await expect(page).toHaveURL(/view=history/);
  expect(await page.evaluate(() => history.length)).toBe(historyLen);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '统计总览' }).click();
  await expect(trend(page)).toBeVisible();
  await expectRange(page, '7d');

  // P3-1 touch target sizes >= 44px and zero horizontal overflow on 320x568.
  await page.setViewportSize({ width: 320, height: 568 });
  const inlineBox = await trend(page).getByRole('button', { name: '查看详细记录' }).boundingBox();
  expect(inlineBox?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  await page.goto(pages.url + '#/statistics?range=7d&view=records&tab=consolidation');
  const toggleBox = await page.getByRole('button', { name: '显示无记录日期' }).boundingBox();
  expect(toggleBox?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  // Zero accidental writes across all 13 user logical tables and generation.
  expect(await readLearningData(page)).toEqual(baseline);
});

async function chartPosition(page: Page, date: string) {
  const selected = trend(page).getByRole('button', { name: new RegExp(`^${date} `), pressed: true });
  await expect(selected).toHaveCount(1);
  await expect(trend(page).getByText(date, { exact: true })).toBeVisible();
  return selected.evaluate(button => {
    const chart = button.parentElement!;
    const { left, right } = button.getBoundingClientRect();
    const start = chart.getBoundingClientRect().left + chart.clientLeft;
    const end = start + chart.clientWidth;
    return {
      date: button.getAttribute('aria-label')!.split(' ')[0],
      start, end, left, right, scrollLeft: chart.scrollLeft,
      overflow: chart.scrollWidth - chart.clientWidth,
      visible: left >= start - 0.5 && right <= end + 0.5,
    };
  });
}

test('8D-1 CE-14/16/17/18 趋势首载、翻页、手动滚动及刷新只读', async ({ page, pages }) => {
  pages.dictionary = buildRealDictFixture();
  await installStatisticsReadControl(page);
  await page.clock.setFixedTime(fixedTime);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  const baseline = await readLearningData(page);
  expect(Object.keys(baseline.stores)).toHaveLength(13);
  await openTabFromSettings(page, '统计');
  const today = '2028-02-29';
  const initial = await chartPosition(page, today);
  console.log('7d', initial);
  expect.soft(initial.visible).toBe(true);
  await selectRange(page, '90d');
  await expect(overview(page).getByText(/2027-12-02 至 2028-02-29/)).toBeVisible();
  const long = await chartPosition(page, today);
  console.log('90d', long);
  expect(long.overflow).toBeGreaterThan(0);
  expect(long.visible).toBe(true);

  const selected = trend(page).getByRole('button', { pressed: true });
  const chart = selected.locator('..');
  await chart.evaluate(node => node.scrollIntoView({ block: 'center' }));
  const before = await page.evaluate(() => ({ y: scrollY, length: history.length, url: location.href }));
  expect(before.y).toBeGreaterThan(0);
  await chart.evaluate(node => { node.scrollLeft = 24; });
  await expect.poll(() => chart.evaluate(node => node.scrollLeft)).toBe(24);
  await expect(chart.locator('..')).toHaveAttribute('data-fade-right', 'true');
  expect((await chartPosition(page, today)).visible).toBe(false);
  const last = (await readStatisticsTrace(page)).at(-1)!.id;
  await armStatisticsRead(page, 'hold-complete');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const pending = await waitForStatisticsRead(page, last, { range: '90d', outcome: 'complete' });
  await expectLoading(page, '90d');
  await releaseStatisticsRead(page, pending.id);
  await expect(refresh(page)).toBeEnabled();
  expect((await chartPosition(page, today)).scrollLeft).toBe(24);
  expect(await page.evaluate(() => ({ y: scrollY, length: history.length, url: location.href }))).toEqual(before);
  await trend(page).getByRole('button', { name: '更早日期' }).click();
  await expect(page).toHaveURL(/date=2028-02-15/);
  expect((await chartPosition(page, '2028-02-15')).visible).toBe(true);
  await trend(page).getByRole('button', { name: '查看详细记录' }).click();
  await expect(page.getByRole('table', { name: '每日学习数量' }).getByRole('row', { name: /^2028-02-15 / }))
    .toHaveAttribute('data-selected', 'true');
  await page.getByRole('button', { name: '统计总览' }).click();
  await selectRange(page, 'all');
  await expect(overview(page).getByText(/2028-02-29 至 2028-02-29/)).toBeVisible();
  expect(await chartPosition(page, today)).toMatchObject({ visible: true, overflow: 0, scrollLeft: 0 });
  expect(await readLearningData(page)).toEqual(baseline);
});

test('8D-1 CE-15/18 历史深链接、跨年、闰日、无记录、越界和宽窄切换', async ({ page, pages }) => {
  pages.dictionary = buildRealDictFixture();
  await page.clock.setFixedTime(fixedTime);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  const baseline = await readLearningData(page);
  for (const [range, date, expected] of [
    ['30d', '2028-02-23', '2028-02-23'],
    ['90d', '2027-12-02', '2027-12-02'],
    ['90d', '2027-12-31', '2027-12-31'],
    ['90d', '2028-02-30', '2028-02-29'],
    ['30d', '2027-01-01', '2028-02-29'],
  ]) {
    await page.goto(pages.url + `#/statistics?range=${range}&date=${date}`);
    await expectRange(page, range as RangeKey);
    if (date === '2028-02-30') await expect(page).not.toHaveURL(/date=/);
    else await expect(page).toHaveURL(new RegExp('date=' + expected));
    const position = await chartPosition(page, expected);
    console.log(range, date, position);
    expect(position.visible).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    expect(await readLearningData(page)).toEqual(baseline);
  }
  await page.reload();
  expect((await chartPosition(page, '2028-02-29')).visible).toBe(true);
  for (const width of [820, 1180, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(async () => (await chartPosition(page, '2028-02-29')).visible).toBe(true);
    const resized = await chartPosition(page, '2028-02-29');
    expect(resized.scrollLeft).toBe(resized.overflow);
  }
  expect(await readLearningData(page)).toEqual(baseline);
});

async function readingPosition(page: Page) {
  return page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>('section[aria-label="学习趋势"] button[aria-pressed=true]');
    const chart = bar?.parentElement;
    const rect = bar?.getBoundingClientRect();
    const frame = chart?.getBoundingClientRect();
    const active = document.activeElement;
    return {
      y: scrollY, height: document.documentElement.scrollHeight, x: chart?.scrollLeft ?? null,
      bar: rect ? [rect.left, rect.top, rect.right, rect.bottom] : null,
      frame: frame ? [frame.left, frame.right] : null,
      url: location.href, length: history.length,
      focus: active?.getAttribute('aria-label') ?? active?.tagName,
    };
  });
}

async function positionTrend(page: Page) {
  const bar = trend(page).getByRole('button', { pressed: true });
  await expect(bar).toBeVisible();
  await bar.evaluate(node => {
    const rect = node.getBoundingClientRect();
    window.scrollTo({ top: scrollY + rect.top + (rect.height - innerHeight) / 2, behavior: 'instant' });
    node.parentElement!.scrollLeft = 27;
  });
  const pos = await readingPosition(page);
  expect(pos.y).toBeGreaterThan(0);
  expect(pos.x).toBe(await bar.evaluate(node => Math.min(27, node.parentElement!.scrollWidth - node.parentElement!.clientWidth)));
  return pos;
}

async function holdRefresh(page: Page, trigger: 'focus' | 'visibilitychange' | 'pageshow' | 'manual', abort = false) {
  const after = (await readStatisticsTrace(page)).at(-1)!.id;
  await armStatisticsRead(page, abort ? 'hold-abort' : 'hold-complete');
  if (trigger === 'manual') await refresh(page).evaluate((button: HTMLButtonElement) => button.click());
  else await page.evaluate(type => {
    (type === 'visibilitychange' ? document : window).dispatchEvent(new Event(type));
  }, trigger);
  const held = await waitForStatisticsRead(page, after, { range: '90d', outcome: abort ? 'abort' : 'complete' });
  await expectLoading(page, '90d');
  return held.id;
}

test.describe('PR30 统计阅读位置', () => {
  test.beforeEach(async ({ page, pages }) => {
    pages.dictionary = buildRealDictFixture();
    await installStatisticsReadControl(page);
    await page.clock.setFixedTime(fixedTime);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto(pages.url + '#/settings?panel=all');
    await expect(software(page).getByText('可完整离线使用')).toBeVisible();
    await page.goto(pages.url + '#/statistics?range=90d');
    await expectCounts(page, 0, 0, 0);
  });

  test('SR-1/2/3 非零阅读位置在前台和手动读取期间保持', async ({ page }) => {
    const baseline = await readLearningData(page);
    expect(Object.keys(baseline.stores)).toHaveLength(13);
    for (const type of ['focus', 'pageshow', 'visibilitychange', 'manual'] as const) {
      const before = await positionTrend(page);
      expect(before.x).toBe(27);
      const id = await holdRefresh(page, type);
      const during = await readingPosition(page);
      await releaseStatisticsRead(page, id);
      await expect(refresh(page)).toBeEnabled();
      const after = await readingPosition(page);
      console.log('SR', type, JSON.stringify({ before, during, after }));
      expect(during).toEqual(before);
      expect(after).toEqual(before);
      expect(await readLearningData(page)).toEqual(baseline);
    }
  });


  test('SR-4/9/12 合并前台请求，保留读取中的键盘滚动，内容缩短时自然夹紧', async ({ page }) => {
    const baseline = await readLearningData(page);
    const before = await positionTrend(page);
    const count = (await readStatisticsTrace(page)).length;
    const id = await holdRefresh(page, 'focus');
    await page.evaluate(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('pageshow'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.keyboard.press('End');
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(before.height - 568);
    const during = await readingPosition(page);
    expect(during.y).toBeGreaterThan(before.y);
    await releaseStatisticsRead(page, id);
    await expectCounts(page, 0, 0, 0);
    const after = await readingPosition(page);
    console.log('SR4', JSON.stringify({ before, during, after }));
    expect(after).toEqual(during);
    expect(await readStatisticsTrace(page)).toHaveLength(count + 1);
    expect(await readLearningData(page)).toEqual(baseline);

    await seedOrClearRecall(page, true);
    const scored = await readLearningData(page);
    expect(scored).toEqual({ ...baseline, stores: { ...baseline.stores, recallReviews: [expect.objectContaining({ id: 'audit-score' })] } });
    const pending = await holdRefresh(page, 'pageshow');
    const held = await readingPosition(page);
    expect(held).toEqual(after);
    await releaseStatisticsRead(page, pending);
    await expectCounts(page, 1, 0, 0);
    const shorter = await readingPosition(page);
    console.log('SR9', JSON.stringify({ before: after, during: held, after: shorter }));
    expect(shorter.height).toBeLessThan(held.height);
    expect(shorter.y).toBe(shorter.height - 568);
    expect(shorter.x).toBe(held.x);
    expect(await readLearningData(page)).toEqual(scored);
  });

  test('SR-5 中止后清除业务内容，原位置可见错误和只读重试', async ({ page }) => {
    const baseline = await readLearningData(page);
    const before = await positionTrend(page);
    const id = await holdRefresh(page, 'focus', true);
    const during = await readingPosition(page);
    expect(during).toEqual(before);
    await releaseStatisticsRead(page, id);
    await expectReadError(page);
    await expect(page.getByRole('alert')).toBeInViewport();
    const retry = page.getByRole('button', { name: '重试统计读取' });
    await expect(retry).toBeInViewport();
    const error = await readingPosition(page);
    expect(error).toEqual({ ...before, x: null, bar: null, frame: null });
    expect(await readLearningData(page)).toEqual(baseline);
    await armStatisticsRead(page, 'hold-complete');
    await retry.click();
    const pending = await waitForStatisticsRead(page, id, { range: '90d', outcome: 'complete' });
    await expectLoading(page, '90d');
    const retrying = await readingPosition(page);
    expect(retrying.y).toBe(before.y);
    await releaseStatisticsRead(page, pending.id);
    await expectCounts(page, 0, 0, 0);
    const after = await readingPosition(page);
    console.log('SR5', JSON.stringify({ before, during, error, retrying, after }));
    expect(after).toEqual(before);
    expect(await readLearningData(page)).toEqual(baseline);
  });

  test('SR-6/7/8 范围、日期、子视图和离页隔离旧成功与旧错误', async ({ page, pages }) => {
    const baseline = await readLearningData(page);
    for (const abort of [false, true]) {
      const before = await positionTrend(page);
      const id = await holdRefresh(page, 'focus', abort);
      const during = await readingPosition(page);
      expect(during).toEqual(before);
      await rangeGroup(page).getByRole('radio', { name: '30天' }).evaluate((button: HTMLButtonElement) => button.click());
      await expectRange(page, '30d');
      await expectCounts(page, 0, 0, 0);
      const next = await positionTrend(page);
      await page.evaluate(() => scrollBy(0, 93));
      const newer = await readingPosition(page);
      expect(newer.y).toBe(next.y + 93);
      await releaseStatisticsRead(page, id);
      await expectCounts(page, 0, 0, 0);
      const after = await readingPosition(page);
      console.log('SR7', abort, JSON.stringify({ before, during, after }));
      expect(after).toEqual(newer);
      await expect(page.getByRole('alert')).toHaveCount(0);
      await rangeGroup(page).getByRole('radio', { name: '90天' }).evaluate((button: HTMLButtonElement) => button.click());
      await expectRange(page, '90d');
      await expectCounts(page, 0, 0, 0);
    }
    const before = await positionTrend(page);
    const id = await holdRefresh(page, 'pageshow');
    await page.evaluate(() => { location.hash = '/statistics?range=90d&view=records&date=2028-02-15'; });
    await expect(page.getByRole('button', { name: '统计总览' })).toBeVisible();
    await releaseStatisticsRead(page, id);
    await expect(page.getByRole('table', { name: '每日学习数量' }).getByRole('row', { name: /^2028-02-15 / }))
      .toHaveAttribute('data-selected', 'true');
    expect((await readingPosition(page)).y).toBe(0);
    await page.getByRole('button', { name: '统计总览' }).click();
    expect((await chartPosition(page, '2028-02-15')).visible).toBe(true);
    await positionTrend(page);
    const late = await holdRefresh(page, 'focus', true);
    await page.goto(pages.url + '#/settings?panel=all');
    await expect(software(page).getByText('可完整离线使用')).toBeVisible();
    await expect(page.getByText(/^存储持久化：(已获批|未获批|浏览器不支持|无法确认)$/)).toBeVisible();
    await page.evaluate(() => scrollTo(0, 123));
    const other = await readingPosition(page);
    expect(other.y).toBe(123);
    await releaseStatisticsRead(page, late);
    expect(await readingPosition(page)).toEqual(other);
    await expect(trend(page)).toHaveCount(0);
    await expect(page.getByRole('table', { name: '每日学习数量' })).toHaveCount(0);
    await page.goto(before.url);
    expect((await chartPosition(page, '2028-02-29')).visible).toBe(true);
    expect((await readingPosition(page)).y).not.toBe(before.y);
    expect(await readLearningData(page)).toEqual(baseline);
  });

  test('SR-10 五种视口、焦点和选中日期，读取中跨断点不恢复旧位置', async ({ page }) => {
    const baseline = await readLearningData(page);
    for (const width of [320, 390, 820, 1180, 1440]) {
      await page.setViewportSize({ width, height: 568 });
      await expect.poll(async () => (await chartPosition(page, '2028-02-29')).visible).toBe(true);
      const bar = trend(page).getByRole('button', { pressed: true });
      await bar.focus();
      const before = await positionTrend(page);
      const probe = await bar.evaluateHandle(button => {
        const section = button.closest('section')!;
        const chart = button.parentElement!.getBoundingClientRect();
        const other = Array.from(button.parentElement!.querySelectorAll('button[aria-pressed=false]'))
          .map(node => node.getBoundingClientRect()).find(rect => rect.left >= chart.left && rect.right <= chart.right)!;
        const state = { x: other.left + other.width / 2, y: other.top + other.height / 2, clicks: 0 };
        section.addEventListener('click', () => { state.clicks++; });
        return state;
      });
      const id = await holdRefresh(page, 'focus');
      const hidden = page.locator('[inert][aria-hidden=true] section[aria-label="学习趋势"]');
      await expect(hidden).toHaveCount(1);
      await expect(hidden).toBeHidden();
      await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
      await page.keyboard.press('Enter');
      const point = await probe.jsonValue();
      await page.mouse.click(point.x, point.y);
      expect((await probe.jsonValue()).clicks).toBe(0);
      const during = await readingPosition(page);
      await releaseStatisticsRead(page, id);
      await expect(refresh(page)).toBeEnabled();
      const after = await readingPosition(page);
      console.log('SR10', width, JSON.stringify({ before, during, after }));
      // The old chart is inert while pending. Focus must not move to a different control.
      expect(during).toEqual({ ...before, focus: 'BODY' });
      expect(after).toEqual(before);
      await expect(bar).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      // Restore the selected column to the visible area for the next viewport.
      await bar.evaluate(node => node.scrollIntoView({ inline: 'nearest', block: 'center' }));
    }
    const selected = trend(page).getByRole('button', { pressed: true });
    await selected.focus();
    await positionTrend(page);
    const withFocus = await holdRefresh(page, 'focus');
    await refresh(page).focus();
    await expect(refresh(page)).toBeFocused();
    await releaseStatisticsRead(page, withFocus);
    await expect(refresh(page)).toBeEnabled();
    await expect(refresh(page)).toBeFocused();
    await positionTrend(page);
    const id = await holdRefresh(page, 'focus');
    await page.setViewportSize({ width: 320, height: 568 });
    await expect(overview(page)).toHaveCount(0);
    await releaseStatisticsRead(page, id);
    expect((await chartPosition(page, '2028-02-29')).visible).toBe(true);
    expect(await readLearningData(page)).toEqual(baseline);
  });

  test('SR-11 详细记录刷新与总览前进后退保留各自导航语义', async ({ page }) => {
    const baseline = await readLearningData(page);
    const before = await positionTrend(page);
    await trend(page).getByRole('button', { name: '查看详细记录' }).evaluate((button: HTMLButtonElement) => button.click());
    const back = page.getByRole('button', { name: '统计总览' });
    await expect(back).toBeVisible();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    await page.evaluate(() => scrollTo(0, 234));
    const detail = await readingPosition(page);
    expect(detail.y).toBe(234);
    expect(detail.length).toBe(before.length + 1);
    const last = (await readStatisticsTrace(page)).at(-1)!.id;
    await armStatisticsRead(page, 'hold-complete');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const pending = await waitForStatisticsRead(page, last, { range: '90d', outcome: 'complete' });
    const during = await readingPosition(page);
    await releaseStatisticsRead(page, pending.id);
    await expect(refresh(page)).toBeEnabled();
    const after = await readingPosition(page);
    console.log('SR11', JSON.stringify({ before: detail, during, after }));
    expect(during).toEqual(detail);
    expect(after).toEqual(detail);
    // Leave detail at its top so native history restoration and a fresh detail entry agree.
    await page.evaluate(() => scrollTo(0, 0));
    await page.evaluate(() => history.back());
    await expect(trend(page)).toBeVisible();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(before.y);
    await page.evaluate(() => history.forward());
    await expect(back).toBeVisible();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    await back.click();
    await expect(trend(page)).toBeVisible();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(before.y);
    expect(page.url()).toBe(before.url);
    expect(await page.evaluate(() => history.length)).toBe(detail.length);
    expect(await readLearningData(page)).toEqual(baseline);
  });
});


async function foregroundBatch(page: Page) {
  await page.bringToFront();
  await page.evaluate(() => {
    if (document.hidden) throw new Error('Expected a foreground statistics page');
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

for (const scenario of ['RF-1', 'RF-2', 'RF-9'] as const) {
  test('R2 ' + scenario + ' 在途跨页正式评分与前台事件收敛', async ({ page, pages, context }) => {
    pages.dictionary = buildRealDictFixture();
    const peer = await context.newPage();
    await peer.clock.setFixedTime(fixedTime);
    await peer.goto(pages.url + '#/settings?panel=all');
    await expect(software(peer).getByText('可完整离线使用')).toBeVisible();
    await openTabFromSettings(peer, '学习');
    await createBook(peer);
    await peer.goto(pages.url + '#/');
    await installStatisticsReadControl(page);
    await page.clock.setFixedTime(fixedTime);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.bringToFront();
    await page.goto(pages.url + '#/statistics?range=90d');
    await expectCounts(page, 0, 0, 0);
    const baseline = await readLearningData(page);
    expect(Object.keys(baseline.stores)).toHaveLength(13);
    const start = (await readStatisticsTrace(page)).length;
    const before = await positionTrend(page);
    const id = await holdRefresh(page, 'focus', scenario !== 'RF-2');
    expect(await readingPosition(page)).toEqual(before);
    expect(await readLearningData(page)).toEqual(baseline);
    await rateFirstWord(peer);
    let scored = await readLearningData(peer);
    expect(scored.stores.recallReviews).toHaveLength(1);
    await foregroundBatch(page);
    if (scenario === 'RF-9') await armStatisticsRead(page, 'hold-abort');
    await releaseStatisticsRead(page, id);
    if (scenario === 'RF-9') {
      const next = await waitForStatisticsRead(page, id, { range: '90d', outcome: 'abort' });
      await expectLoading(page, '90d');
      expect(await readLearningData(page)).toEqual(scored);
      await peer.getByRole('button', { name: '显示释义' }).click();
      await peer.getByRole('button', { name: /^熟练/ }).click();
      await expect(peer.getByText('本轮学习完成')).toBeVisible();
      scored = await readLearningData(peer);
      expect(scored.stores.recallReviews).toHaveLength(2);
      await foregroundBatch(page);
      await releaseStatisticsRead(page, next.id);
    }
    await expect(refresh(page)).toBeEnabled();
    console.log(scenario, 'after release', (await readStatisticsTrace(page)).slice(start),
      await page.getByRole('alert').allTextContents());
    await expectCounts(page, scenario === 'RF-9' ? 2 : 1, 0, 0);
    const reads = (await readStatisticsTrace(page)).slice(start);
    console.log(scenario, 'settled', JSON.stringify(reads));
    if (scenario !== 'RF-2') {
      expect(reads.map(r => r.outcome)).toEqual(scenario === 'RF-9'
        ? ['abort', 'abort', 'complete'] : ['abort', 'complete']);
    }
    expect(await readLearningData(page)).toEqual(scored);
  });
}

test('R2 RF-3 无写入跨越学习日，90 天窗口与默认高亮同步', async ({ page, pages }) => {
  pages.dictionary = buildRealDictFixture();
  await installStatisticsReadControl(page);
  await page.clock.setFixedTime(new Date(2028, 2, 1, 3, 59));
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  const baseline = await readLearningData(page);
  await page.goto(pages.url + '#/statistics?range=90d');
  await expect(overview(page).getByText(/2027-12-02 至 2028-02-29/)).toBeVisible();
  expect((await chartPosition(page, '2028-02-29')).visible).toBe(true);
  const before = await positionTrend(page);
  const start = (await readStatisticsTrace(page)).length;
  const id = await holdRefresh(page, 'focus');
  await page.clock.setFixedTime(new Date(2028, 2, 1, 4, 1));
  await foregroundBatch(page);
  expect(await readingPosition(page)).toEqual(before);
  await releaseStatisticsRead(page, id);
  await expect(refresh(page)).toBeEnabled();
  console.log('RF-3', (await readStatisticsTrace(page)).slice(start), await overview(page).innerText());
  await expect(overview(page).getByText(/2027-12-03 至 2028-03-01/)).toBeVisible();
  expect((await chartPosition(page, '2028-03-01')).visible).toBe(true);
  expect((await readStatisticsTrace(page)).slice(start).map(r => r.outcome)).toEqual(['complete', 'complete']);
  expect(await readLearningData(page)).toEqual(baseline);
});


test('R2 RF-8/13/14/15 尾随重读保持布局、焦点隔离与用户滚动，失败后停止', async ({ page, pages }) => {
  pages.dictionary = buildRealDictFixture();
  await installStatisticsReadControl(page);
  await page.clock.setFixedTime(fixedTime);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  const baseline = await readLearningData(page);
  await page.goto(pages.url + '#/statistics?range=90d');
  await expectCounts(page, 0, 0, 0);
  for (const abort of [false, true]) {
    const selected = trend(page).getByRole('button', { pressed: true });
    await selected.focus();
    const before = await positionTrend(page);
    const start = (await readStatisticsTrace(page)).length;
    const id = await holdRefresh(page, 'focus', true);
    await foregroundBatch(page);
    await armStatisticsRead(page, abort ? 'hold-abort' : 'hold-complete');
    await releaseStatisticsRead(page, id);
    const tail = await waitForStatisticsRead(page, id, { range: '90d', outcome: abort ? 'abort' : 'complete' });
    await expectLoading(page, '90d');
    await expect(page.locator('[inert][aria-hidden=true] section[aria-label="学习趋势"]')).toHaveCount(1);
    await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
    expect(await readingPosition(page)).toEqual({ ...before, focus: 'BODY' });
    await page.keyboard.press('End');
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(before.height - 568);
    const during = await readingPosition(page);
    await releaseStatisticsRead(page, tail.id);
    if (abort) {
      await expectReadError(page);
      await expect(page.getByRole('alert')).toBeInViewport();
      expect(await readStatisticsTrace(page)).toHaveLength(start + 2);
      await page.getByRole('button', { name: '重试统计读取' }).click();
    }
    await expectCounts(page, 0, 0, 0);
    const after = await readingPosition(page);
    console.log('RF-13', abort, JSON.stringify({ before, during, after }));
    expect(after).toEqual({ ...during, focus: abort ? 'BODY' : before.focus });
    expect(await readStatisticsTrace(page)).toHaveLength(start + (abort ? 3 : 2));
    expect(await readLearningData(page)).toEqual(baseline);
  }
});

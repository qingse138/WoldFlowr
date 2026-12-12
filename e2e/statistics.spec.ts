import { readFile } from 'node:fs/promises';
import { expect, type Page } from '@playwright/test';
import { buildRealDictFixture } from './dict-fixture';
import { test } from './pwa-server';
import { beginConsolidation, createBook, rateFirstWord, readLearningData, software } from './pwa-ui';

const fixedTime = new Date('2028-02-29T13:00:00');
const nav = (page: Page) => page.getByRole('navigation', { name: '主导航' });
const dataPanel = (page: Page) => page.getByRole('region', { name: '数据备份与恢复' });
const dayRow = (page: Page, tableName: string, day: string) =>
  page.getByRole('table', { name: tableName }).getByRole('row', { name: new RegExp(`^${day}`) });

async function downloadBackup(page: Page) {
  const download = page.waitForEvent('download');
  await dataPanel(page).getByRole('button', { name: '保存备份文件' }).click();
  const path = await (await download).path();
  if (!path) throw new Error('Missing the downloaded backup');
  return readFile(path);
}

test('统计入口、空数据、范围切换、深色显示与读取失败重试保持全表一致', async ({ page, pages }) => {
  pages.dictionary = buildRealDictFixture();
  await page.addInitScript(() => {
    const transaction = IDBDatabase.prototype.transaction;
    let fail = false;
    IDBDatabase.prototype.transaction = function (names, mode, options) {
      const stores = new Set(typeof names === 'string' ? [names] : names);
      if (fail && mode === 'readonly' && stores.has('user3_consolidationRatings') && stores.has('user3_recallReviews')) {
        throw new DOMException('Injected statistics read failure', 'UnknownError');
      }
      return transaction.call(this, names, mode, options);
    };
    Object.assign(window, { failStatisticsRead: (value: boolean) => { fail = value; } });
  });
  await page.clock.setFixedTime(fixedTime);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(pages.url + '#/settings');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await nav(page).getByRole('link', { name: '首页' }).click();
  const baseline = await readLearningData(page);
  await page.getByRole('button', { name: /^学习统计/ }).click();
  await expect(page.getByRole('heading', { name: '学习统计' })).toBeVisible();
  await expect(page.getByText('所选范围暂无学习记录')).toBeVisible();
  await expect(page.getByText('暂无数据', { exact: true }).first()).toBeVisible();
  await expect(page.getByLabel('时间范围')).toHaveValue('7d');
  await expect(dayRow(page, '每日学习数量', '2028-02-29').getByRole('cell')).toHaveText(['0', '0', '0']);
  await page.getByLabel('时间范围').selectOption('90d');
  await expect(page.getByText('2027-12-02 至 2028-02-29', { exact: true }).first()).toBeVisible();
  await page.getByLabel('时间范围').selectOption('all');
  await expect(page.getByText('2028-02-29 至 2028-02-29', { exact: true }).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(await readLearningData(page)).toEqual(baseline);
  await nav(page).getByRole('link', { name: '首页' }).click();

  await page.evaluate(() => { Reflect.get(window, 'failStatisticsRead')(true); });
  await nav(page).getByRole('link', { name: '统计' }).click();
  await expect(page.getByRole('alert')).toContainText('读取学习统计失败');
  await page.evaluate(() => { Reflect.get(window, 'failStatisticsRead')(false); });
  await page.getByRole('button', { name: '重新读取' }).click();
  await expect(page.getByText('所选范围暂无学习记录')).toBeVisible();
  expect(await readLearningData(page)).toEqual(baseline);
});

test('跨页评分、全量恢复、离线重开均刷新对应快照并保留全表隔离', async ({ page, context, pages, consolidationHarness }) => {
  pages.dictionary = buildRealDictFixture();
  await page.clock.setFixedTime(fixedTime);
  await page.goto(pages.url + '#/settings');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await nav(page).getByRole('link', { name: '首页' }).click();
  await createBook(page);

  await page.goto(pages.url + '#/settings');
  await dataPanel(page).getByRole('button', { name: '完整备份', exact: true }).click();
  const initial = await downloadBackup(page);
  const baseline = await readLearningData(page);
  expect(Object.keys(baseline.stores)).toHaveLength(13);
  const stats = await context.newPage();
  await stats.clock.setFixedTime(fixedTime);
  await stats.goto(pages.url + '#/statistics');
  const counts = (target: Page) => dayRow(target, '每日学习数量', '2028-02-29').getByRole('cell');
  await expect(counts(stats)).toHaveText(['0', '0', '0']);
  expect(await readLearningData(stats)).toEqual(baseline);

  await page.goto(pages.url + '#/');
  await rateFirstWord(page);
  await expect(counts(stats)).toHaveText(['1', '0', '0']);
  await page.goto(pages.url + '#/');
  const round = await beginConsolidation(page, consolidationHarness);
  if (round.state !== 'ready') throw new Error('Expected a ready consolidation presentation');
  await page.evaluate(async ({ session, generation, current }) => {
    await window.wordFlowConsolidationTest.rateConsolidation({ sessionId: session.id, operationId: current.operationId,
      rating: 'Good', activeDurationMs: 3_000 }, generation);
  }, round);
  const consolidation = dayRow(stats, '今日巩固每日统计', '2028-02-29').getByRole('cell');
  await expect(consolidation).toHaveText(['1', '1', '1', '3秒', '0', '0', '1', '0']);
  await expect(counts(stats)).toHaveText(['1', '0', '0']);
  await page.goto(pages.url + '#/spelling');
  await page.getByLabel('选词范围').selectOption('manual');
  await page.getByRole('checkbox', { name: /^abandon/ }).check();
  await page.getByRole('button', { name: '开始练习', exact: true }).click();
  await page.getByRole('textbox', { name: '拼写答案' }).fill('abandon');
  await page.getByRole('button', { name: '提交答案' }).click();
  await expect(page.getByLabel('答案反馈').getByRole('heading', { name: /^Good/ })).toBeVisible();
  await expect(counts(stats)).toHaveText(['1', '0', '1']);
  await expect(stats.getByText('100%', { exact: true }).first()).toBeVisible();
  const scored = await readLearningData(page);
  expect(scored.stores.recallReviews).toHaveLength(1);
  expect(scored.stores.spellingReviews).toHaveLength(1);
  expect(scored.stores.consolidationRatings).toHaveLength(1);
  expect(await readLearningData(stats)).toEqual(scored);

  await page.goto(pages.url + '#/settings');
  const chooser = page.waitForEvent('filechooser');
  await dataPanel(page).getByRole('button', { name: '选择备份文件恢复' }).click();
  await (await chooser).setFiles({ name: 'wordflow-backup.json', mimeType: 'application/json', buffer: initial });
  await dataPanel(page).getByRole('button', { name: '生成恢复前保护备份' }).click();
  await downloadBackup(page);
  await dataPanel(page).getByRole('button', { name: '我已保存保护备份' }).click();
  await page.getByRole('button', { name: '确认替换并恢复' }).click();
  await expect(page.getByText('已恢复备份，学习数据已重新加载。')).toBeVisible();
  await expect(counts(stats)).toHaveText(['0', '0', '0']);
  await expect(consolidation).toHaveText(['0', '0', '0', '0秒', '0', '0', '0', '0']);
  expect(await readLearningData(stats)).toEqual({ ...baseline, generation: 1 });

  expect(await stats.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await stats.close();
  await context.setOffline(true);
  const offline = await context.newPage();
  await offline.clock.setFixedTime(fixedTime);
  await offline.goto(pages.url + '#/statistics');
  await expect(counts(offline)).toHaveText(['0', '0', '0']);
  await expect(offline.getByRole('heading', { name: '手机测试词本' })).toBeVisible();
  expect(await readLearningData(offline)).toEqual({ ...baseline, generation: 1 });
});

test('大词本和大量历史仍可读取，查询前后 13 张用户表与代次一致', async ({ page, pages, browserName }, testInfo) => {
  test.setTimeout(120_000);
  const memberCount = browserName === 'webkit' ? 1_000 : 6_000;
  pages.dictionary = buildRealDictFixture();
  await page.clock.setFixedTime(fixedTime);
  await page.goto(pages.url + '#/settings');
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
      await seed(['user3_wordbooks'], tx => { tx.objectStore('user3_wordbooks').add({ id: wordbookId, name: '大量历史词本', createdAt }); });
      for (let start = 0; start < memberCount; start += 250) {
        await seed(['user3_wordbookMembers', 'user3_recallReviews'], tx => {
          const members = tx.objectStore('user3_wordbookMembers');
          const reviews = tx.objectStore('user3_recallReviews');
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

  const baseline = await readLearningData(page);
  const started = performance.now();
  await nav(page).getByRole('link', { name: '统计' }).click();
  await expect(page.getByRole('heading', { name: '大量历史词本' })).toBeVisible();
  const elapsed = Math.round(performance.now() - started);
  testInfo.annotations.push({ type: 'statistics-render-ms', description: String(elapsed) });
  expect(elapsed).toBeLessThan(15_000);
  await expect(dayRow(page, '每日学习数量', '2028-02-29').getByRole('cell')).toHaveText(['0', memberCount.toLocaleString('zh-CN'), '0']);
  expect(baseline.stores.recallReviews).toHaveLength(4 * memberCount);
  expect(await readLearningData(page)).toEqual(baseline);
});

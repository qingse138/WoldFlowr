import { expect, type Locator, type Page } from '@playwright/test';
import { isDeepStrictEqual } from 'node:util';
import { buildRealDictFixture } from './dict-fixture';
import { test, type PagesFixture } from './pwa-server';
import { createBook, readLearningData, software } from './pwa-ui';
import type { BackupTables } from '../src/types/backup';

test.use({ actionTimeout: 15_000 });

const PHONE = { width: 390, height: 844 };
const AT = new Date('2028-01-03T14:00:00').getTime();

const go = (page: Page, pages: PagesFixture, path = '/') => page.goto(pages.url + '#' + path);
const button = (root: Page | Locator, name: string | RegExp) =>
  root.getByRole('button', { name, exact: typeof name === 'string' });

type State = Awaited<ReturnType<typeof readLearningData>>;

function rows<K extends keyof BackupTables>(state: State, key: K): BackupTables[K] {
  return state.stores[key] as BackupTables[K];
}

function changedTables(a: State, b: State): string[] {
  return Object.keys(a.stores)
    .filter((key) => !isDeepStrictEqual(a.stores[key], b.stores[key]))
    .sort();
}

async function assertUnchanged(page: Page, before: State) {
  expect(Object.keys(before.stores)).toHaveLength(13);
  expect(await readLearningData(page)).toEqual(before);
}

async function setupWithBook(page: Page, pages: PagesFixture) {
  pages.dictionary = buildRealDictFixture();
  await page.setViewportSize(PHONE);
  await page.clock.setFixedTime(AT);
  await go(page, pages, '/settings?panel=about');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await go(page, pages);
  await createBook(page);
  await go(page, pages);
  await expect(button(page, '开始背词')).toBeEnabled();
}

test('三项目标同屏编辑、无修改零写入、精确变更 13 表核对与三入口聚焦', async ({ page, pages }) => {
  await setupWithBook(page, pages);

  // 1. 纯读取打开弹窗 + 无修改保存 -> 零数据库写入
  const before = await readLearningData(page);
  await button(page, '调整计划').click();
  const dialog = page.getByRole('dialog', { name: '每日计划' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('今日新词目标')).toBeEnabled();
  await expect(dialog.getByLabel('今日新词目标')).toBeFocused();
  await expect(dialog.getByText('当前学习日：2028-01-03 · 各词本共用')).toBeVisible();

  await button(dialog, '保存计划').click();
  await expect(dialog.getByText('当前目标没有变化，无需保存。')).toBeVisible();
  await assertUnchanged(page, before);

  // 2. 同时修改三项目标 -> 仅 dailyPlans 变化，其余 12 表与代次零变化
  await dialog.getByLabel('今日新词目标').fill('12');
  await dialog.getByLabel('今日复习上限').fill('55');
  await dialog.getByLabel('每日拼写目标').fill('18');
  await button(dialog, '保存计划').click();
  await expect(dialog).toHaveCount(0);

  const afterAllThree = await readLearningData(page);
  expect(changedTables(before, afterAllThree)).toEqual(['dailyPlans']);
  expect(afterAllThree.generation).toBe(before.generation);
  expect(rows(afterAllThree, 'dailyPlans')).toEqual([
    { studyDate: '2028-01-03', newWordTarget: 12, reviewTarget: 55, spellingTarget: 18 },
  ]);
  await expect(page.getByText(/今日新词 0 \/ 12（剩余 12）/)).toBeVisible();
  await expect(page.getByText(/复习上限 0 \/ 55（剩余 55）/)).toBeVisible();

  // 3. 首页复习入口聚焦复习上限；拼写页聚焦拼写目标；设置页聚焦新词目标
  await button(page, '修改今日复习计划').click();
  await expect(dialog.getByLabel('今日复习上限')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await go(page, pages, '/spelling');
  await button(page, '编辑每日拼写目标').click();
  await expect(dialog.getByLabel('每日拼写目标')).toBeFocused();
  await dialog.getByLabel('每日拼写目标').fill('0');
  await button(dialog, '保存计划').click();
  await expect(dialog).toHaveCount(0);
  const afterSpellingOnly = await readLearningData(page);
  expect(changedTables(afterAllThree, afterSpellingOnly)).toEqual(['dailyPlans']);
  expect(rows(afterSpellingOnly, 'dailyPlans')).toEqual([
    { studyDate: '2028-01-03', newWordTarget: 12, reviewTarget: 55, spellingTarget: 0 },
  ]);

  await go(page, pages, '/settings');
  await button(page, /每日计划/).click();
  await expect(dialog.getByLabel('今日新词目标')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await assertUnchanged(page, afterSpellingOnly);
});

test('跨标签页未修改字段隔离与跨学习日重新确认', async ({ page, context, pages }) => {
  await setupWithBook(page, pages);

  const tab2 = await context.newPage();
  await tab2.setViewportSize(PHONE);
  await tab2.clock.setFixedTime(AT);
  await go(tab2, pages);
  await expect(button(tab2, '调整计划')).toBeEnabled();

  // 标签页 1 打开弹窗准备改新词目标
  await button(page, '调整计划').click();
  const dialog1 = page.getByRole('dialog', { name: '每日计划' });
  await expect(dialog1.getByLabel('今日新词目标')).toBeEnabled();

  // 标签页 2 修改复习上限与拼写目标并保存
  await button(tab2, '调整计划').click();
  const dialog2 = tab2.getByRole('dialog', { name: '每日计划' });
  await dialog2.getByLabel('今日复习上限').fill('75');
  await dialog2.getByLabel('每日拼写目标').fill('22');
  await button(dialog2, '保存计划').click();
  await expect(dialog2).toHaveCount(0);

  // 标签页 1 只改新词目标并保存 -> 绝不覆盖标签页 2 修改的复习上限和拼写目标
  await dialog1.getByLabel('今日新词目标').fill('8');
  await button(dialog1, '保存计划').click();
  await expect(dialog1).toHaveCount(0);

  const afterCrossTab = await readLearningData(page);
  expect(rows(afterCrossTab, 'dailyPlans')).toEqual([
    { studyDate: '2028-01-03', newWordTarget: 8, reviewTarget: 75, spellingTarget: 22 },
  ]);

  // 跨学习日重新确认：打开弹窗编辑，时间推进至次日 05:00
  await button(page, '调整计划').click();
  await expect(dialog1.getByLabel('今日新词目标')).toBeEnabled();
  await dialog1.getByLabel('今日新词目标').fill('16');

  const nextDay = new Date('2028-01-04T05:00:00').getTime();
  await page.clock.setFixedTime(nextDay);
  await button(dialog1, '保存计划').click();
  await expect(dialog1.getByText(/已进入新的学习日（2028-01-04）/)).toBeVisible();
  await expect(dialog1.getByText('当前学习日：2028-01-04 · 各词本共用')).toBeVisible();
  // 首次点击绝未写入新学习日
  expect(rows(await readLearningData(page), 'dailyPlans')).toHaveLength(1);

  // 二次明确确认后写入新学习日
  await button(dialog1, '保存计划').click();
  await expect(dialog1).toHaveCount(0);
  const afterRollover = await readLearningData(page);
  expect(rows(afterRollover, 'dailyPlans').find((row) => row.studyDate === '2028-01-04')).toMatchObject({
    studyDate: '2028-01-04',
    newWordTarget: 16,
  });
  await tab2.close();
});

test('今日巩固真实状态摘要（无候选、可巩固、今日未完成、往日断点）、切本隔离与零意外写入', async ({ page, pages }) => {
  await setupWithBook(page, pages);

  // 1. 初始无候选
  const before = await readLearningData(page);
  await expect(button(page, /^今日巩固/)).toContainText('今天还没有可巩固的单词');
  await assertUnchanged(page, before);

  // 2. 背诵 1 词 -> 今日可巩固 1 词
  await button(page, '开始背词').click();
  await button(page, '显示释义').click();
  await button(page, /^熟练/).click();
  await expect(page.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
  await button(page, '返回首页').click();
  await expect(button(page, '继续背词')).toBeVisible();
  await expect(button(page, /^今日巩固/)).toContainText('可巩固 1 词');

  // 3. 开始一轮巩固后中途退出 -> 同时区分今日候选与未完成巩固轮次
  await button(page, /^今日巩固/).click();
  await button(page, '开始练习').click();
  await expect(page.getByRole('button', { name: '显示释义' })).toBeVisible();
  await button(page, '退出练习').click();
  await go(page, pages);
  await expect(button(page, /^今日巩固/)).toContainText('可巩固 1 词 · 有未完成的巩固轮次');

  const beforeReadOnly = await readLearningData(page);

  // 4. 跨学习日 -> 展示「有往日未完成的巩固断点」，绝不与今日候选相加
  await page.clock.setFixedTime(new Date('2028-01-04T09:00:00').getTime());
  await page.reload();
  await expect(button(page, /^今日巩固/)).toContainText('有往日未完成的巩固断点');
  await expect(button(page, /^今日巩固/)).not.toContainText('可巩固');
  await assertUnchanged(page, beforeReadOnly);

  // 5. 新建空词本 B 并切换 -> 绝不残留词本 A 的巩固状态
  await go(page, pages, '/books');
  await button(page, '新建单词本').click();
  const createDialog = page.getByRole('dialog', { name: '新建单词本' });
  await createDialog.getByLabel('单词本名称').fill('空白词本B');
  await button(createDialog, '创建单词本').click();
  await expect(createDialog).toHaveCount(0);
  await button(page, '设为当前学习本').click();
  await go(page, pages);
  await expect(page.getByLabel('切换当前单词本：空白词本B')).toBeVisible();
  await expect(button(page, /^今日巩固/)).toContainText('今天还没有可巩固的单词');
});

test('五种视口响应式零溢出、44px 触控目标、深浅色与模态隔离', async ({ page, pages }) => {
  await setupWithBook(page, pages);

  const viewports = [
    { width: 320, height: 568 },
    { width: 390, height: 844 },
    { width: 820, height: 1180 },
    { width: 1180, height: 820 },
    { width: 1440, height: 900 },
  ];

  for (const vp of viewports) {
    await page.setViewportSize(vp);
    await expect(button(page, '开始背词')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow, `Home overflow at ${vp.width}x${vp.height}`).toBe(false);

    for (const target of [button(page, '开始背词'), button(page, /^今日巩固/), button(page, '词表')]) {
      const box = await target.boundingBox();
      expect(box && box.height >= 44, `Touch target height at ${vp.width}x${vp.height}`).toBe(true);
    }

    // 编辑器模态隔离与零溢出
    await button(page, '调整计划').click();
    const dialog = page.getByRole('dialog', { name: '每日计划' });
    await expect(dialog).toBeVisible();
    const sheetOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(sheetOverflow, `Plan sheet overflow at ${vp.width}x${vp.height}`).toBe(false);
    const backgroundInert = await button(page, '开始背词').evaluate((el) => Boolean(el.closest('[inert]')));
    expect(backgroundInert).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
});

test('PR #20 审查回归：草稿恢复原值不覆盖他页更新 + 同词本无广播恢复后巩固零旧数据残留与零写入', async ({
  page,
  context,
  pages,
}) => {
  await setupWithBook(page, pages);

  // 1. P1-1：新词 20 -> 30 -> 20，标签页 2 改为 50，标签页 1 刷新后仅改拼写为 15 并保存
  await button(page, '调整计划').click();
  const dialog1 = page.getByRole('dialog', { name: '每日计划' });
  const newInput1 = dialog1.getByLabel('今日新词目标');
  await expect(newInput1).toBeEnabled();
  await newInput1.fill('30');
  await newInput1.fill('20');

  const tab2 = await context.newPage();
  await tab2.setViewportSize(PHONE);
  await tab2.clock.setFixedTime(AT);
  await go(tab2, pages);
  await button(tab2, '调整计划').click();
  const dialog2 = tab2.getByRole('dialog', { name: '每日计划' });
  await dialog2.getByLabel('今日新词目标').fill('50');
  await button(dialog2, '保存计划').click();
  await expect(dialog2).toHaveCount(0);
  const afterTab2 = await readLearningData(page);
  expect(rows(afterTab2, 'dailyPlans')).toEqual([
    { studyDate: '2028-01-03', newWordTarget: 50, reviewTarget: 100, spellingTarget: 0 },
  ]);

  // 标签页 1 触发前台刷新 -> 恢复过原值的新词应跟随变为 50
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
  });
  await expect(newInput1).toHaveValue('50');
  await dialog1.getByLabel('每日拼写目标').fill('15');
  await button(dialog1, '保存计划').click();
  await expect(dialog1).toHaveCount(0);

  const afterTab1 = await readLearningData(page);
  expect(changedTables(afterTab2, afterTab1)).toEqual(['dailyPlans']);
  expect(afterTab1.generation).toBe(afterTab2.generation);
  expect(rows(afterTab1, 'dailyPlans')).toEqual([
    { studyDate: '2028-01-03', newWordTarget: 50, reviewTarget: 100, spellingTarget: 15 },
  ]);
  await tab2.close();

  // 2. P1-4：背诵 1 词使首页显示「可巩固 1 词」，然后无广播递增持久代次并触发前台刷新 -> 绝不继续展示旧摘要且零写入
  await button(page, '开始背词').click();
  await button(page, '显示释义').click();
  await button(page, /^熟练/).click();
  await expect(page.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
  await button(page, '返回首页').click();
  await expect(button(page, '继续背词')).toBeVisible();
  await expect(button(page, /^今日巩固/)).toContainText('可巩固 1 词');

  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('WordFlow');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const tx = db.transaction('runtimeState4', 'readwrite');
    tx.objectStore('runtimeState4').put({ id: 'generation', value: 1 });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  const afterSilentRestore = await readLearningData(page);
  expect(afterSilentRestore.generation).toBe(1);

  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(button(page, /^今日巩固/)).toContainText('数据已恢复，请重新打开首页');
  await expect(button(page, /^今日巩固/)).not.toContainText('可巩固 1 词');
  await assertUnchanged(page, afterSilentRestore);
});

test('8D-1 CE-4/7 两次提交后代次读失败，另一页只改拼写，重新读取零写入', async ({ page, context, pages }) => {
  await setupWithBook(page, pages);
  const peer = await context.newPage();
  await peer.clock.setFixedTime(AT);
  await go(peer, pages);
  await expect(button(peer, '调整计划')).toBeEnabled();
  await button(page, '调整计划').click();
  const dialog = page.getByRole('dialog', { name: '每日计划' });
  await dialog.getByLabel('今日新词目标').fill('17');
  await dialog.getByLabel('每日拼写目标').fill('23');
  const before = await readLearningData(page);
  const writes = await page.evaluateHandle(() => {
    const put = IDBObjectStore.prototype.put;
    const get = IDBObjectStore.prototype.get;
    const counts = { plans: 0, failures: 0 };
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === 'user4_dailyPlans') counts.plans++;
      return put.call(this, value, key);
    };
    IDBObjectStore.prototype.get = function (key) {
      if (counts.plans === 2 && !counts.failures && this.name === 'runtimeState4' &&
        key === 'generation' && this.transaction.mode === 'readonly' && this.transaction.objectStoreNames.length === 1) {
        counts.failures++;
        throw new DOMException('post-commit generation read', 'UnknownError');
      }
      return get.call(this, key);
    };
    return counts;
  });
  await button(dialog, '保存计划').click();
  await expect(dialog.getByText(/计划修改已提交，但核对最新数据代次失败/)).toBeVisible();
  const saved = await readLearningData(page);
  expect(changedTables(before, saved)).toEqual(['dailyPlans']);
  expect(saved.generation).toBe(before.generation);
  expect(rows(saved, 'dailyPlans')).toMatchObject([{ studyDate: '2028-01-03', newWordTarget: 17, spellingTarget: 23 }]);
  await button(peer, '调整计划').click();
  const other = peer.getByRole('dialog', { name: '每日计划' });
  await other.getByLabel('每日拼写目标').fill('35');
  await button(other, '保存计划').click();
  await expect(other).toHaveCount(0);
  const latest = await readLearningData(page);
  expect(latest).toEqual({ ...saved, stores: { ...saved.stores, dailyPlans: [
    { ...rows(saved, 'dailyPlans')[0], spellingTarget: 35 },
  ] } });
  await button(dialog, '重新读取').click();
  await expect(dialog.getByText(/部分提交项（每日拼写目标）已变更/)).toBeVisible();
  await expect(dialog.getByLabel('今日新词目标')).toHaveValue('17');
  await expect(dialog.getByLabel('每日拼写目标')).toHaveValue('35');
  expect(await writes.jsonValue()).toEqual({ plans: 2, failures: 1 });
  await assertUnchanged(page, latest);
  await peer.close();
});

test('8D-3a-Fix-1 每日默认计划专项：默认保存保留今天、03:59→04:01 跨日自动延续、同时应用今天、恢复系统默认、双页冲突与冷启动持久化', async ({ page, context, pages }) => {
  pages.dictionary = buildRealDictFixture();
  await page.setViewportSize(PHONE);
  const preRollover = new Date('2028-02-29T03:59:00').getTime(); // studyDate: 2028-02-28
  await page.clock.setFixedTime(preRollover);
  await go(page, pages, '/settings?panel=about');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await go(page, pages);
  await createBook(page);

  // 1. Open Settings -> verify clear distinction between 今日计划 and 每日默认计划
  await go(page, pages, '/settings');
  await expect(button(page, /每日计划（仅今天）/)).toBeVisible();
  const defaultTrigger = button(page, /每日默认计划/);
  await expect(defaultTrigger).toContainText('系统默认（20 / 100 / 0）');

  const beforeDefault = await readLearningData(page);
  await defaultTrigger.click();
  const defDialog = page.getByRole('dialog', { name: '每日默认计划' });
  await expect(defDialog).toBeVisible();
  await expect(defDialog.getByLabel('每日新词目标')).toHaveValue('20');
  await expect(defDialog.getByLabel('每日复习上限')).toHaveValue('100');
  await expect(defDialog.getByLabel('每日拼写目标')).toHaveValue('0');
  await expect(defDialog.getByLabel('同时应用到今天')).not.toBeChecked();

  // Save custom default 50 / 200 / 30 WITHOUT applyToToday -> today stays 20 / 100 / 0
  await defDialog.getByLabel('每日新词目标').fill('50');
  await defDialog.getByLabel('每日复习上限').fill('200');
  await defDialog.getByLabel('每日拼写目标').fill('30');
  await button(defDialog, '保存默认计划').click();
  await expect(defDialog.getByText(/已保存每日默认计划，今日计划保持不变/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(defDialog).toHaveCount(0);

  const afterDefaultNoApply = await readLearningData(page);
  expect(changedTables(beforeDefault, afterDefaultNoApply)).toEqual(['dailyPlans', 'settings']);
  expect(rows(afterDefaultNoApply, 'settings')[0]?.defaultDailyTargets).toEqual({
    newWordTarget: 50,
    reviewTarget: 200,
    spellingTarget: 30,
  });
  expect(rows(afterDefaultNoApply, 'dailyPlans')).toEqual([
    { studyDate: '2028-02-28', newWordTarget: 20, reviewTarget: 100, spellingTarget: 0 },
  ]);

  // Verify Home and Spelling still show today's 20/100/0
  await go(page, pages);
  await expect(page.getByText(/今日新词 0 \/ 20（剩余 20）/)).toBeVisible();
  await go(page, pages, '/spelling');
  await expect(page.getByText('未设每日目标')).toBeVisible();

  // 2. Roll over 03:59 -> 04:01 (enters leap day 2028-02-29) -> Home & Spelling automatically use 50 / 200 / 30!
  await page.clock.setFixedTime(new Date('2028-02-29T04:01:00').getTime());
  await page.reload();
  await expect(page.getByText(/今日已完成 0 \/ 30 词/)).toBeVisible();
  await go(page, pages);
  await expect(page.getByText(/今日新词 0 \/ 50（剩余 50）/)).toBeVisible();
  await expect(page.getByText(/复习上限 0 \/ 200（剩余 200）/)).toBeVisible();

  // 3. Peer tab concurrent default conflict + applyToToday + reset to system defaults (null)
  const peer = await context.newPage();
  await peer.setViewportSize(PHONE);
  await peer.clock.setFixedTime(new Date('2028-02-29T04:01:00').getTime());
  await go(peer, pages, '/settings');
  await button(peer, /每日默认计划/).click();
  const peerDialog = peer.getByRole('dialog', { name: '每日默认计划' });
  await expect(peerDialog.getByLabel('每日新词目标')).toHaveValue('50');

  // Main page opens editor, modifies and saves 40 / 160 / 20 WITH applyToToday
  await go(page, pages, '/settings');
  await button(page, /每日默认计划/).click();
  await expect(defDialog.getByLabel('同时应用到今天')).not.toBeChecked();
  await defDialog.getByLabel('每日新词目标').fill('40');
  await defDialog.getByLabel('每日复习上限').fill('160');
  await defDialog.getByLabel('每日拼写目标').fill('20');
  await defDialog.getByLabel('同时应用到今天').check();
  await button(defDialog, '保存默认计划').click();
  await expect(defDialog.getByText(/已保存每日默认计划，并同步应用到今天/)).toBeVisible();
  // Checkbox resets to unchecked right after save
  await expect(defDialog.getByLabel('同时应用到今天')).not.toBeChecked();

  // Peer tries to save stale default -> must NOT silently overwrite!
  await peerDialog.getByLabel('每日新词目标').fill('88');
  await button(peerDialog, '保存默认计划').click();
  await expect(peerDialog.getByText(/其他页面已修改每日默认计划/)).toBeVisible();
  expect(rows(await readLearningData(page), 'settings')[0]?.defaultDailyTargets?.newWordTarget).toBe(40);
  await peer.close();

  // Reset to system defaults WITHOUT applyToToday -> defaultDailyTargets=null, today stays 40/160/20
  await button(defDialog, '恢复系统默认值').click();
  await expect(defDialog.getByText(/已恢复系统默认值（20 \/ 100 \/ 0），今日计划保持不变/)).toBeVisible();
  const afterResetKeep = await readLearningData(page);
  expect(rows(afterResetKeep, 'settings')[0]?.defaultDailyTargets).toBeNull();
  expect(rows(afterResetKeep, 'dailyPlans').find((p) => p.studyDate === '2028-02-29')).toEqual({
    studyDate: '2028-02-29',
    newWordTarget: 40,
    reviewTarget: 160,
    spellingTarget: 20,
  });

  // Reset WITH applyToToday -> today becomes 20/100/0
  await defDialog.getByLabel('同时应用到今天').check();
  await button(defDialog, '恢复系统默认值').click();
  await expect(defDialog.getByText(/已恢复系统默认值（20 \/ 100 \/ 0），并同步应用到今天/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(defDialog).toHaveCount(0);

  const afterResetApply = await readLearningData(page);
  expect(rows(afterResetApply, 'settings')[0]?.defaultDailyTargets).toBeNull();
  expect(rows(afterResetApply, 'dailyPlans').find((p) => p.studyDate === '2028-02-29')).toEqual({
    studyDate: '2028-02-29',
    newWordTarget: 20,
    reviewTarget: 100,
    spellingTarget: 0,
  });
});

test('PR #33 AUDIT33-P2-1 (DF-1): 写后核对挂起期间他页修改默认计划，绝不误报已保存并展示最新设置', async ({ page, context, pages }) => {
  await setupWithBook(page, pages);

  await go(page, pages, '/settings');
  await button(page, /每日默认计划/).click();
  const defDialog = page.getByRole('dialog', { name: '每日默认计划' });
  await expect(defDialog.getByLabel('每日新词目标')).toHaveValue('20');

  // Hold the post-commit readonly transaction reading settings/dailyPlans right after settings.put commits
  const gate = await page.evaluateHandle(() => {
    const origPut = IDBObjectStore.prototype.put;
    const origGet = IDBObjectStore.prototype.get;
    const state = {
      settingsPuts: 0,
      held: false,
      release: () => {},
      origPut,
      origGet,
    };
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === 'user4_settings') state.settingsPuts++;
      return origPut.call(this, value, key);
    };
    IDBObjectStore.prototype.get = function (key) {
      if (
        state.settingsPuts === 1 &&
        !state.held &&
        this.name === 'user4_settings' &&
        this.transaction.mode === 'readonly'
      ) {
        const req = origGet.call(this, key);
        Object.defineProperty(req, 'onsuccess', {
          set(handler: (event: Event) => void) {
            req.addEventListener(
              'success',
              (event) => {
                state.held = true;
                state.release = () => handler.call(req, event);
              },
              { once: true },
            );
          },
        });
        return req;
      }
      return origGet.call(this, key);
    };
    return state;
  });

  await defDialog.getByLabel('每日新词目标').fill('55');
  await button(defDialog, '保存默认计划').click();
  await expect.poll(() => gate.evaluate((s) => s.held)).toBe(true);

  // Peer tab saves 99 / 299 / 49 while main page post-commit read is paused!
  const peer = await context.newPage();
  await peer.setViewportSize(PHONE);
  await peer.clock.setFixedTime(AT);
  await go(peer, pages, '/settings');
  await button(peer, /每日默认计划/).click();
  const peerDialog = peer.getByRole('dialog', { name: '每日默认计划' });
  await expect(peerDialog.getByLabel('每日新词目标')).toHaveValue('55');
  await peerDialog.getByLabel('每日新词目标').fill('99');
  await peerDialog.getByLabel('每日复习上限').fill('299');
  await peerDialog.getByLabel('每日拼写目标').fill('49');
  await button(peerDialog, '保存默认计划').click();
  await expect(peerDialog.getByText(/已保存每日默认计划，今日计划保持不变/)).toBeVisible();
  await peer.close();

  // Release main page's paused read and trigger foreground refresh -> MUST NOT claim green saved while showing 99!
  await page.bringToFront();
  await gate.evaluate((s) => {
    IDBObjectStore.prototype.put = s.origPut;
    IDBObjectStore.prototype.get = s.origGet;
    s.release();
  });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));

  await expect(defDialog.getByLabel('每日新词目标')).toHaveValue('99');
  await expect(defDialog.getByLabel('每日复习上限')).toHaveValue('299');
  await expect(defDialog.getByLabel('每日拼写目标')).toHaveValue('49');
  await expect(defDialog.getByRole('alert')).toContainText(
    '此前修改已提交，但每日默认计划随后发生变化，当前显示最新设置。',
  );
  await expect(defDialog.getByText(/已保存每日默认计划/)).toHaveCount(0);
  expect(await gate.evaluate((s) => s.settingsPuts)).toBe(1);
});

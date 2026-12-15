import { expect, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { buildRealDictFixture } from './dict-fixture';
import { test, type PagesFixture } from './pwa-server';
import { createBook, lockStore, readLearningData, releaseStore, software } from './pwa-ui';
import type { BackupTables } from '../src/types/backup';

test.use({ actionTimeout: 15_000 });

const at = new Date('2028-02-10T10:00:00').getTime();
const go = (page: Page, pages: PagesFixture, path = '/') => page.goto(pages.url + '#' + path);
const button = (root: Page | Locator, name: string | RegExp) =>
  root.getByRole('button', { name, exact: typeof name === 'string' });

type State = Awaited<ReturnType<typeof readLearningData>>;

function rows<K extends keyof BackupTables>(state: State, key: K): BackupTables[K] {
  return state.stores[key] as BackupTables[K];
}

function changedTables(a: State, b: State) {
  return Object.keys(a.stores)
    .filter((key) => !isDeepStrictEqual(a.stores[key], b.stores[key]))
    .sort();
}

async function expectZeroWrites(page: Page, before: State) {
  expect(Object.keys(before.stores)).toHaveLength(13);
  expect(await readLearningData(page)).toEqual(before);
}

async function setupWithFixture(page: Page, pages: PagesFixture) {
  pages.dictionary = buildRealDictFixture();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(at);
  await go(page, pages, '/settings?panel=about');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await go(page, pages);
  await createBook(page);
  await go(page, pages);
}

async function seedManyBooksAndWords(
  page: Page,
  options: { extraBooks: number; mainBookWordCount: number },
) {
  await page.evaluate(
    ({ extraBooks, mainBookWordCount, baseTime }) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('WordFlow');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(
            ['user3_wordbooks', 'user3_wordbookMembers', 'user3_recallCards', 'user3_spellingCards'],
            'readwrite',
          );
          tx.onabort = () => reject(tx.error);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          const booksStore = tx.objectStore('user3_wordbooks');
          const membersStore = tx.objectStore('user3_wordbookMembers');
          const recallStore = tx.objectStore('user3_recallCards');
          const spellingStore = tx.objectStore('user3_spellingCards');

          const req = booksStore.getAll();
          req.onsuccess = () => {
            const main = req.result[0];
            for (let i = 1; i <= extraBooks; i++) {
              const id = `wb-extra-${String(i).padStart(2, '0')}`;
              booksStore.put({
                id,
                name: i === extraBooks ? '考研翻译专题' : `拓展词本 ${String(i).padStart(2, '0')}`,
                createdAt: baseTime + i * 1000,
              });
              membersStore.put({ wordbookId: id, wordId: 'word:v1:ability', position: 0 });
            }

            // Populate main book up to mainBookWordCount (keeping abandon/ability at 0, 1)
            for (let i = 2; i < mainBookWordCount; i++) {
              const wordId = `word:v1:item${String(i + 1).padStart(2, '0')}`;
              membersStore.put({ wordbookId: main.id, wordId, position: i });
            }

            // Seed recall & spelling states on abandon / ability for filter testing
            recallStore.put({
              wordId: 'word:v1:abandon',
              firstLearnedAt: baseTime - 86_400_000,
              learningCount: 1,
              reviewCount: 0,
              fsrs: {
                state: 'learning',
                dueAt: baseTime - 60_000,
                lastReviewAt: baseTime - 86_400_000,
                stability: 1,
                difficulty: 5,
                elapsedDays: 1,
                scheduledDays: 0,
                learningSteps: 0,
                reps: 1,
                lapses: 0,
              },
            });
            recallStore.put({
              wordId: 'word:v1:ability',
              firstLearnedAt: baseTime - 86_400_000,
              learningCount: 1,
              reviewCount: 1,
              fsrs: {
                state: 'review',
                dueAt: baseTime + 5 * 86_400_000,
                lastReviewAt: baseTime - 86_400_000,
                stability: 6,
                difficulty: 4,
                elapsedDays: 1,
                scheduledDays: 5,
                learningSteps: 0,
                reps: 2,
                lapses: 0,
              },
            });
            spellingStore.put({
              wordId: 'word:v1:abandon',
              status: 'incorrect',
              consecutiveFirstTryWithoutHints: 0,
              fsrs: {
                state: 'learning',
                dueAt: baseTime + 60_000,
                lastReviewAt: baseTime - 60_000,
                stability: 0.5,
                difficulty: 6,
                elapsedDays: 0,
                scheduledDays: 0,
                learningSteps: 0,
                reps: 1,
                lapses: 0,
              },
            });
          };
        };
      }),
    { ...options, baseTime: at },
  );
}

test('多词本紧凑选择器、搜索、统计进非当前本均零写入，显式设为当前学习本仅修改 settings', async ({ page, pages }) => {
  await setupWithFixture(page, pages);
  await seedManyBooksAndWords(page, { extraBooks: 10, mainBookWordCount: 4 });

  await go(page, pages, '/books');
  await expect(button(page, '切换浏览单词本：手机测试词本')).toBeVisible();
  await expect(page.getByText('当前学习词本', { exact: true })).toBeVisible();
  // Even with 11 books, word list is immediately visible on first screen without scrolling past a flat list
  await expect(button(page, /^abandon/)).toBeInViewport();

  const beforeBrowse = await readLearningData(page);
  const mainBookId = rows(beforeBrowse, 'settings')[0].activeWordbookId!;

  // Open browsing selector -> search among 11 books -> browse 考研翻译专题
  await button(page, '切换浏览单词本：手机测试词本').click();
  const sheet = page.getByRole('dialog', { name: '选择浏览单词本' });
  await sheet.getByLabel('搜索单词本').fill('翻译');
  await expect(sheet.getByText('共找到 1 / 11 本')).toBeVisible();
  await sheet.getByRole('option', { name: /考研翻译专题/ }).click();

  await expect(button(page, '切换浏览单词本：考研翻译专题')).toBeVisible();
  await expect(page.getByText('仅浏览 · 考研翻译专题')).toBeVisible();
  await expect(page.getByText('当前学习本：手机测试词本')).toBeVisible();
  await expect(button(page, '设为当前学习本')).toBeVisible();

  // Browser back/forward works cleanly across browsing switches
  await page.goBack();
  await expect(button(page, '切换浏览单词本：手机测试词本')).toBeVisible();
  await page.goForward();
  await expect(button(page, '切换浏览单词本：考研翻译专题')).toBeVisible();

  // Navigate from Statistics -> Books subview -> non-active wordbook
  await go(page, pages, '/statistics?view=books');
  await page.getByRole('link', { name: '进入「考研翻译专题」词表' }).click();
  await expect(page.getByRole('heading', { name: '考研翻译专题', exact: true })).toBeVisible();
  await expect(page.getByText('仅浏览', { exact: true })).toBeVisible();
  await expect(page.getByText('当前学习本：手机测试词本')).toBeVisible();

  // Pure browsing & statistics deep-link MUST NOT write to any of the 13 tables or generation
  await expectZeroWrites(page, beforeBrowse);
  expect(rows(await readLearningData(page), 'settings')[0].activeWordbookId).toBe(mainBookId);

  // Explicit "设为当前学习本" writes ONLY settings
  await button(page, '设为当前学习本').click();
  await expect(page.getByText('当前学习词本', { exact: true })).toBeVisible();
  await expect(button(page, '设为当前学习本')).toHaveCount(0);

  const afterSwitch = await readLearningData(page);
  expect(afterSwitch.generation).toBe(beforeBrowse.generation);
  expect(changedTables(beforeBrowse, afterSwitch)).toEqual(['settings']);
  expect(rows(afterSwitch, 'settings')[0].activeWordbookId).toBe('wb-extra-10');
});

test('八种筛选计数准确性、全本与搜索区分、深链接、手机词条返回滚动恢复与删除词本安全回退', async ({ page, pages }) => {
  await setupWithFixture(page, pages);
  await seedManyBooksAndWords(page, { extraBooks: 2, mainBookWordCount: 55 });

  await go(page, pages, '/books');
  await expect(button(page, /^abandon/)).toBeVisible();

  const filterGroup = page.getByRole('group', { name: '词表状态筛选' });
  await expect(filterGroup.getByRole('button', { name: /^全部\s+55$/ })).toBeVisible();
  await expect(filterGroup.getByRole('button', { name: /^已学习\s+2$/ })).toBeVisible();
  await expect(filterGroup.getByRole('button', { name: /^未学习\s+53$/ })).toBeVisible();

  // Secondary filters: no fabricated counts for due/mastered/spellingIncorrect
  await button(filterGroup, '更多筛选').click();
  await expect(filterGroup.getByRole('button', { name: '待复习', exact: true })).toHaveText('待复习');
  await expect(filterGroup.getByRole('button', { name: '已熟练', exact: true })).toHaveText('已熟练');
  await expect(filterGroup.getByRole('button', { name: '拼写错误', exact: true })).toHaveText('拼写错误');
  await expect(filterGroup.getByRole('button', { name: /^未拼写\s+54$/ })).toBeVisible();
  await expect(filterGroup.getByRole('button', { name: /^已拼写\s+1$/ })).toBeVisible();

  await filterGroup.getByRole('button', { name: '待复习', exact: true }).click();
  await expect(page.getByText('共匹配 1 条', { exact: true })).toBeVisible();
  await expect(button(page, /^abandon/)).toBeVisible();

  await filterGroup.getByRole('button', { name: '拼写错误', exact: true }).click();
  await expect(page.getByText('共匹配 1 条', { exact: true })).toBeVisible();

  // Switch back to all and search -> global filter count remains 55 while search shows 1
  await filterGroup.getByRole('button', { name: /^全部\s+55$/ }).click();
  await page.getByLabel('搜索单词本成员').fill('item30');
  await expect(page.getByText('共匹配 1 条', { exact: true })).toBeVisible();
  await expect(page.getByText(/当前搜索结果（上方分类数字为全本统计）/)).toBeVisible();
  await expect(filterGroup.getByRole('button', { name: /^全部\s+55$/ })).toBeVisible();
  await page.getByLabel('清除搜索').click();

  // Scroll down on mobile -> open item25 detail -> return -> verify scroll position restored
  const targetRow = button(page, /^item25/);
  await targetRow.scrollIntoViewIfNeeded();
  const scrollBefore = await page.evaluate(() => window.scrollY);
  expect(scrollBefore).toBeGreaterThan(200);
  const beforeDetail = await readLearningData(page);
  await targetRow.click();
  const detailDialog = page.getByRole('dialog', { name: '词条详情' });
  await expect(detailDialog.getByRole('heading', { name: 'item25', exact: true })).toBeVisible();
  await button(detailDialog, '返回').click();
  await expect(detailDialog).toHaveCount(0);
  await expect.poll(async () => page.evaluate(() => Math.abs(window.scrollY - 0))).toBeGreaterThan(150);
  const scrollAfter = await page.evaluate(() => window.scrollY);
  expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThan(80);
  await expectZeroWrites(page, beforeDetail);

  // Deep link with secondary filter (?filter=due) auto-expands secondary filter panel
  const mainBookId = rows(beforeDetail, 'wordbooks')[0].id;
  await go(page, pages, `/books/${encodeURIComponent(mainBookId)}?filter=due`);
  await expect(page.getByRole('button', { name: '筛选：待复习' })).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('button', { name: '待复习', exact: true })).toHaveAttribute('aria-pressed', 'true');

  // Delete non-active browsing book -> safely falls back to active book
  await go(page, pages, '/books?book=wb-extra-02');
  await expect(button(page, '切换浏览单词本：考研翻译专题')).toBeVisible();
  await button(page, '单词本更多操作').click();
  await button(page.getByRole('dialog'), '删除单词本').click();
  await button(page.getByRole('dialog', { name: '删除「考研翻译专题」？' }), '删除单词本').click();
  await expect(button(page, '切换浏览单词本：手机测试词本')).toBeVisible();
  await expect(page.getByText('当前学习词本', { exact: true })).toBeVisible();
});

test('批量全选仅作用于当前已加载项、清空选择、切本/筛选隔离及复制/移动/移出/重置实际作用范围', async ({ page, pages }) => {
  await setupWithFixture(page, pages);
  await seedManyBooksAndWords(page, { extraBooks: 2, mainBookWordCount: 55 });

  await go(page, pages, '/books');
  await expect(button(page, /^abandon/)).toBeVisible();

  await button(page, '选择').click();
  await expect(page.getByText(/全选仅作用于当前已加载的 50 项，尚未加载的 5 项不会被自动纳入/)).toBeVisible();
  await button(page, '全选当前已加载').click();
  await expect(page.getByText('已选 50', { exact: true })).toBeVisible();

  // Copy 50 loaded items to wb-extra-01 (which already has ability -> 49 added, total 50, NEVER 55!)
  const beforeCopy = await readLearningData(page);
  await button(page, '复制到…').click();
  const copyDialog = page.getByRole('dialog', { name: '复制到其他单词本' });
  await expect(copyDialog.getByText('来源词本：「手机测试词本」· 已选 50 个单词')).toBeVisible();
  await copyDialog.getByRole('option', { name: /拓展词本 01/ }).click();
  await expect(page.getByRole('status').filter({ hasText: /已复制 49 个/ })).toBeVisible();

  const afterCopy = await readLearningData(page);
  expect(changedTables(beforeCopy, afterCopy)).toEqual(['wordbookMembers']);
  expect(rows(afterCopy, 'wordbookMembers').filter((m) => m.wordbookId === 'wb-extra-01')).toHaveLength(50);

  // Select abandon, clear selection, re-select abandon, then change filter -> selection MUST be cleared
  await button(page, '选择').click();
  await page.getByRole('checkbox', { name: /^abandon/ }).click();
  await expect(page.getByText('已选 1', { exact: true })).toBeVisible();
  await button(page, '清空选择').click();
  await expect(page.getByText('已选 0', { exact: true })).toBeVisible();

  await page.getByRole('checkbox', { name: /^abandon/ }).click();
  await expect(page.getByText('已选 1', { exact: true })).toBeVisible();
  await page.getByRole('group', { name: '词表状态筛选' }).getByRole('button', { name: /^未学习\s+53$/ }).click();
  await expect(page.getByText('已选 0', { exact: true })).toBeVisible();

  // Switch browsing book while in select mode -> select mode & selection reset completely
  await page.getByRole('checkbox', { name: /^item03/ }).click();
  await expect(page.getByText('已选 1', { exact: true })).toBeVisible();
  await button(page, '切换浏览单词本：手机测试词本').click();
  await page.getByRole('dialog', { name: '选择浏览单词本' }).getByRole('option', { name: /考研翻译专题/ }).click();
  await expect(button(page, '切换浏览单词本：考研翻译专题')).toBeVisible();
  await expect(page.getByRole('toolbar', { name: '批量成员操作' })).toHaveCount(0);

  // Switch back to main book, reset recall on abandon ONLY (ability recallCard & abandon spellingCard stay intact)
  await button(page, '切换浏览单词本：考研翻译专题').click();
  await page.getByRole('dialog', { name: '选择浏览单词本' }).getByRole('option', { name: /手机测试词本/ }).click();
  await expect(button(page, /^abandon/)).toBeVisible();
  const beforeReset = await readLearningData(page);
  await button(page, '选择').click();
  await page.getByRole('checkbox', { name: /^abandon/ }).click();
  await button(page, '重置背诵').click();
  const resetDialog = page.getByRole('dialog', { name: '确认重置背诵状态' });
  await expect(resetDialog.getByText('abandon')).toBeVisible();
  await button(resetDialog, '确认重置背诵状态').click();
  await expect(resetDialog).toHaveCount(0);
  const afterReset = await readLearningData(page);
  expect(rows(afterReset, 'recallCards').map((c) => c.wordId)).toEqual(['word:v1:ability']);
  expect(rows(afterReset, 'spellingCards').map((c) => c.wordId)).toEqual(['word:v1:abandon']);
  expect(afterReset.generation).toBe(beforeReset.generation);
});

function isolateRestoreBroadcast() {
  const Native = window.BroadcastChannel;
  window.BroadcastChannel = class extends Native {
    constructor(name: string) {
      super(name === 'wordflow:data-restore' ? name + ':isolated' : name);
    }
  };
}

const disableShare = () => Object.defineProperty(navigator, 'canShare', { value: () => false });

test('完整恢复后无广播旧标签页的词本写入操作全部被持久代次拒绝且 13 表零变更', async ({ page, context, pages }) => {
  test.setTimeout(120_000);
  await page.addInitScript(disableShare);
  await setupWithFixture(page, pages);
  await seedManyBooksAndWords(page, { extraBooks: 1, mainBookWordCount: 3 });

  // Export valid backup at generation 0
  await go(page, pages, '/settings?panel=backup');
  const backupPanel = page.getByRole('region', { name: '数据备份与恢复' });
  await button(backupPanel, '完整备份').click();
  const [downloadEvent] = await Promise.all([
    page.waitForEvent('download'),
    button(backupPanel, '保存备份文件').click(),
  ]);
  const backupBuffer = await readFile((await downloadEvent.path())!);

  // Open an isolated old tab browsing non-active book at generation 0
  const staleTab = await context.newPage();
  await staleTab.addInitScript(isolateRestoreBroadcast);
  await staleTab.clock.setFixedTime(at);
  await go(staleTab, pages, '/books?book=wb-extra-01');
  await expect(button(staleTab, '设为当前学习本')).toBeVisible();

  // Perform real full restore in main tab -> generation becomes 1
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    button(backupPanel, '选择备份文件恢复').click(),
  ]);
  await chooser.setFiles({ name: 'wb-restore.json', mimeType: 'application/json', buffer: backupBuffer });
  await button(backupPanel, '生成恢复前保护备份').click();
  const [protDownload] = await Promise.all([
    page.waitForEvent('download'),
    button(backupPanel, '保存备份文件').click(),
  ]);
  await protDownload.path();
  await button(backupPanel, '我已保存保护备份').click();
  await button(page, '确认替换并恢复').click();
  await expect.poll(async () => (await readLearningData(page)).generation).toBe(1);

  const restoredSnapshot = await readLearningData(page);

  // Stale tab attempts "设为当前学习本" -> rejected, zero writes
  await button(staleTab, '设为当前学习本').click();
  await expect(staleTab.getByText(/数据已恢复，旧操作未执行/)).toBeVisible();
  await expectZeroWrites(page, restoredSnapshot);

  // Stale tab attempts batch remove -> rejected, zero writes
  await button(staleTab, '选择').click();
  await staleTab.getByRole('checkbox', { name: /^ability/ }).click();
  await button(staleTab, '移出').click();
  await button(staleTab.getByRole('dialog'), '移出').click();
  await expect(staleTab.getByText(/数据已恢复，旧操作未执行/).first()).toBeVisible();
  await expectZeroWrites(page, restoredSnapshot);
});

test('五种视口（320×568 至 1440×900）与深色模式零横向溢出、44px 触控及宽窄转换隔离', async ({ page, pages }) => {
  await setupWithFixture(page, pages);
  await seedManyBooksAndWords(page, { extraBooks: 12, mainBookWordCount: 15 });

  const viewports = [
    { width: 320, height: 568 },
    { width: 390, height: 844 },
    { width: 820, height: 1180 },
    { width: 1180, height: 820 },
    { width: 1440, height: 900 },
  ];

  await go(page, pages, '/books');
  await expect(button(page, /^abandon/)).toBeVisible();
  const before = await readLearningData(page);

  for (const vp of viewports) {
    await page.setViewportSize(vp);
    await expect(button(page, '切换浏览单词本：手机测试词本')).toBeVisible();
    const metrics = await page.evaluate(() => {
      const overflow = document.documentElement.scrollWidth > window.innerWidth;
      const smallButtons: Array<{ label: string; height: number }> = [];
      document.querySelectorAll('main button').forEach((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 1 || rect.height <= 1) return;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') return;
        if (rect.height < 43.5) {
          smallButtons.push({
            label: (el.getAttribute('aria-label') || el.textContent || '').trim(),
            height: Math.round(rect.height * 10) / 10,
          });
        }
      });
      return { overflow, smallButtons };
    });
    expect(metrics.overflow, `No horizontal overflow at ${vp.width}x${vp.height}`).toBe(false);
    expect(metrics.smallButtons, `All buttons >= 44px at ${vp.width}x${vp.height}`).toEqual([]);
  }

  // Dark mode + wide/narrow conversion while word detail is open
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await button(page, /^abandon/).click();
  await expect(page.getByRole('complementary', { name: '词条详情' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.setViewportSize({ width: 390, height: 844 });
  const modalDetail = page.getByRole('dialog', { name: '词条详情' });
  await expect(modalDetail).toBeVisible();
  await expect(modalDetail).toHaveAttribute('aria-modal', 'true');
  await page.keyboard.press('Escape');
  await expect(modalDetail).toHaveCount(0);

  await expectZeroWrites(page, before);
});

test('P1-1 生产 PWA：分页锁定期间禁止选区与批量提交、选区收缩仅复制剩余项，且 missing > 0 如实提示并校验 13 表', async ({ page, pages }) => {
  await setupWithFixture(page, pages);
  await seedManyBooksAndWords(page, { extraBooks: 1, mainBookWordCount: 55 });

  // Under unlearned filter there are 53 words (item03..item55), so first page loads 50 and 3 remain
  await go(page, pages, '/books?filter=unlearned');
  await expect(button(page, /^item03/)).toBeVisible();

  await button(page, '选择').click();
  await page.getByRole('checkbox', { name: /^item03/ }).click();
  await page.getByRole('checkbox', { name: /^item04/ }).click();
  await expect(page.getByText('已选 2', { exact: true })).toBeVisible();

  // Simulate another tab learning item03 in user3_recallCards before page 2 reads,
  // then hold wordbookMembers store lock so pagination read stays deterministically in flight
  await page.evaluate((baseTime) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('WordFlow');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(['user3_recallCards'], 'readwrite');
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.objectStore('user3_recallCards').put({
        wordId: 'word:v1:item03',
        firstLearnedAt: baseTime,
        learningCount: 1,
        reviewCount: 0,
        fsrs: {
          state: 'learning',
          dueAt: baseTime + 600_000,
          lastReviewAt: baseTime,
          stability: 1,
          difficulty: 5,
          elapsedDays: 0,
          scheduledDays: 0,
          learningSteps: 1,
          reps: 1,
          lapses: 0,
        },
      });
    };
  }), at);

  await lockStore(page, 'wordbookMembers');
  await button(page, /加载更多（已显示 50 \/ 53）/).click();

  // While pagination is in flight, checkboxes, select-all, clear and all 7 batch actions MUST be disabled
  await expect(page.getByRole('checkbox', { name: /^item05/ })).toBeDisabled();
  await expect(button(page, '全选当前已加载')).toBeDisabled();
  await expect(button(page, '清空选择')).toBeDisabled();
  for (const label of ['学习所选', '提前复习', '拼写所选', '复制到…', '移动到…', '重置背诵', '移出']) {
    await expect(button(page, label)).toBeDisabled();
  }

  await releaseStore(page);

  // Prefix re-read detects total 52 !== 53 -> drops item03 and shrinks selection to 1 (item04 ONLY)
  await expect(page.getByText('已选 1', { exact: true })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /^item03/ })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: /^item04/ })).toHaveAttribute('aria-checked', 'true');

  const beforeCopy = await readLearningData(page);
  await button(page, '复制到…').click();
  const copyDialog = page.getByRole('dialog', { name: '复制到其他单词本' });
  await expect(copyDialog.getByText('来源词本：「手机测试词本」· 已选 1 个单词')).toBeVisible();
  await copyDialog.getByRole('option', { name: /考研翻译专题/ }).click();
  await expect(page.getByRole('status').filter({ hasText: /已复制 1 个单词到「考研翻译专题」/ })).toBeVisible();

  const afterCopy = await readLearningData(page);
  expect(afterCopy.generation).toBe(beforeCopy.generation);
  expect(changedTables(beforeCopy, afterCopy)).toEqual(['wordbookMembers']);
  const destWords = rows(afterCopy, 'wordbookMembers')
    .filter((m) => m.wordbookId === 'wb-extra-01')
    .map((m) => m.wordId)
    .sort();
  expect(destWords).toEqual(['word:v1:ability', 'word:v1:item04']);

  // Move with external member deletion right before confirmation -> reports missing > 0 and exact moved count
  await button(page, '选择').click();
  await page.getByRole('checkbox', { name: /^item05/ }).click();
  await page.getByRole('checkbox', { name: /^item06/ }).click();
  await button(page, '移动到…').click();
  const movePicker = page.getByRole('dialog', { name: '移动到其他单词本' });
  await movePicker.getByRole('option', { name: /考研翻译专题/ }).click();
  const moveConfirm = page.getByRole('dialog', { name: '移动单词' });
  await expect(moveConfirm).toBeVisible();

  const mainBookId = rows(afterCopy, 'settings')[0].activeWordbookId!;
  await page.evaluate((bookId) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('WordFlow');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(['user3_wordbookMembers'], 'readwrite');
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.objectStore('user3_wordbookMembers').delete([bookId, 'word:v1:item05']);
    };
  }), mainBookId);

  const beforeMove = await readLearningData(page);
  await button(moveConfirm, '确认移动').click();
  await expect(
    page.getByRole('status').filter({ hasText: /已移动 1 个到「考研翻译专题」.*已从本单词本移出 1 个.*另有 1 个已不在来源词本中/ }),
  ).toBeVisible();

  const afterMove = await readLearningData(page);
  expect(afterMove.generation).toBe(beforeMove.generation);
  expect(changedTables(beforeMove, afterMove)).toEqual(['wordbookMembers']);
  const destAfterMove = rows(afterMove, 'wordbookMembers')
    .filter((m) => m.wordbookId === 'wb-extra-01')
    .map((m) => m.wordId)
    .sort();
  expect(destAfterMove).toEqual(['word:v1:ability', 'word:v1:item04', 'word:v1:item06']);
});

test('P2-1 & P2-3 生产 PWA：跨标签页改名/删本同步、5→4 阈值清空旧搜索与零误切学习本', async ({ page, context, pages }) => {
  await setupWithFixture(page, pages);
  // 1 main + 4 extra = 5 total books (exact search threshold)
  await seedManyBooksAndWords(page, { extraBooks: 4, mainBookWordCount: 4 });
  await page.reload();

  await go(page, pages, '/books?book=wb-extra-04');
  await expect(button(page, '切换浏览单词本：考研翻译专题')).toBeVisible();
  await expect(page.getByText('仅浏览 · 考研翻译专题')).toBeVisible();

  const initialState = await readLearningData(page);
  const activeBookId = rows(initialState, 'settings')[0].activeWordbookId!;

  // Enter select mode and select ability so sticky bar displays source book name
  await button(page, '选择').click();
  await page.getByRole('checkbox', { name: /^ability/ }).click();
  await expect(page.getByText('来源词本：「考研翻译专题」 · 已选 1 项')).toBeVisible();

  // Tab B renames wb-extra-04
  const tabB = await context.newPage();
  await tabB.clock.setFixedTime(at);
  await go(tabB, pages, '/books?book=wb-extra-04');
  await button(tabB, '单词本更多操作').click();
  await button(tabB.getByRole('dialog'), '重命名').click();
  const renameDialog = tabB.getByRole('dialog', { name: '重命名单词本' });
  await renameDialog.getByLabel('新名称').fill('考研翻译同步名');
  await button(renameDialog, '保存名称').click();
  await expect(renameDialog).toHaveCount(0);

  // Back in Tab A: open browser selector (5 books -> search visible), verify rename synced & test empty search clear
  await button(page, '切换浏览单词本：考研翻译专题').click();
  const sheet = page.getByRole('dialog', { name: '选择浏览单词本' });
  await expect(sheet.getByRole('option', { name: /考研翻译同步名/ })).toBeVisible();
  await sheet.getByLabel('搜索单词本').fill('无此词本');
  await expect(sheet.getByText('没有匹配「无此词本」的单词本')).toBeVisible();
  await button(sheet, '清空搜索').click();
  await expect(sheet.getByRole('option')).toHaveCount(5);

  // Filter down to 考研翻译同步名, then close and verify detail & sticky bar synced without changing activeWordbookId
  await sheet.getByLabel('搜索单词本').fill('考研翻译同步名');
  await expect(sheet.getByRole('option')).toHaveCount(1);
  await button(sheet, '关闭').click();

  await expect(button(page, '切换浏览单词本：考研翻译同步名')).toBeVisible();
  await expect(page.getByText('仅浏览 · 考研翻译同步名')).toBeVisible();
  await expect(page.getByText('来源词本：「考研翻译同步名」 · 已选 1 项')).toBeVisible();
  expect(rows(await readLearningData(page), 'settings')[0].activeWordbookId).toBe(activeBookId);

  // Tab B deletes wb-extra-04 -> total books drops 5 -> 4
  await button(tabB, '单词本更多操作').click();
  await button(tabB.getByRole('dialog'), '删除单词本').click();
  await button(tabB.getByRole('dialog', { name: '删除「考研翻译同步名」？' }), '删除单词本').click();
  await expect(button(tabB, '切换浏览单词本：手机测试词本')).toBeVisible();

  // Tab A opens selector -> 5->4 hides search AND shows all 4 remaining books; closing shows explicit notFound and clears batch bar
  await button(page, '切换浏览单词本：考研翻译同步名').click();
  const sheetAfterDelete = page.getByRole('dialog', { name: '选择浏览单词本' });
  await expect(sheetAfterDelete.getByLabel('搜索单词本')).toHaveCount(0);
  await expect(sheetAfterDelete.getByRole('option')).toHaveCount(4);
  await button(sheetAfterDelete, '关闭').click();

  await expect(page.getByText('单词本不存在', { exact: true })).toBeVisible();
  await expect(page.getByRole('toolbar', { name: '批量成员操作' })).toHaveCount(0);
  expect(rows(await readLearningData(page), 'settings')[0].activeWordbookId).toBe(activeBookId);
});

test('P3-1、P3-3 & P3-4 生产 PWA：WordbookPicker 提交中防关闭、在途切页不拉回及 0 本并发建本正确浏览', async ({ page, context, pages }) => {
  await setupWithFixture(page, pages);
  await seedManyBooksAndWords(page, { extraBooks: 1, mainBookWordCount: 3 });

  // 1. P3-1: WordbookPicker busy close protection (Escape, backdrop click, close button)
  await go(page, pages, '/books');
  await expect(button(page, /^abandon/)).toBeVisible();
  await button(page, '选择').click();
  await page.getByRole('checkbox', { name: /^abandon/ }).click();
  await button(page, '复制到…').click();
  const picker = page.getByRole('dialog', { name: '复制到其他单词本' });
  await expect(picker).toBeVisible();

  const beforeCopy = await readLearningData(page);
  await lockStore(page, 'wordbookMembers');
  await picker.getByRole('option', { name: /考研翻译专题/ }).click();

  await expect(button(picker, '关闭')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(picker).toBeVisible();
  await page.mouse.click(8, 8);
  await expect(picker).toBeVisible();

  await releaseStore(page);
  await expect(picker).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: /已复制 1 个单词到「考研翻译专题」/ })).toBeVisible();
  const afterCopy = await readLearningData(page);
  expect(changedTables(beforeCopy, afterCopy)).toEqual(['wordbookMembers']);

  // 2. P3-4: Navigating to another book while createWordbook is in flight must NOT yank user back
  await button(page, '新建单词本').click();
  const createDialog = page.getByRole('dialog', { name: '新建单词本' });
  await createDialog.getByLabel('单词本名称').fill('在途新词本');
  await lockStore(page, 'wordbooks');
  await button(createDialog, '创建单词本').click();
  await expect(button(createDialog, '关闭')).toBeDisabled();

  await page.evaluate(() => {
    window.location.hash = '#/books?book=wb-extra-01';
  });
  await expect(button(page, '切换浏览单词本：考研翻译专题')).toBeVisible();

  await releaseStore(page);
  await expect(createDialog).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: '已创建「在途新词本」' })).toBeVisible();
  await expect(button(page, '切换浏览单词本：考研翻译专题')).toBeVisible();

  // 3. P3-3: Concurrent first-book creation from 0-book state browses own newly created book
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('WordFlow');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(['user3_wordbooks', 'user3_wordbookMembers', 'user3_settings'], 'readwrite');
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.objectStore('user3_wordbooks').clear();
      tx.objectStore('user3_wordbookMembers').clear();
      const settingsStore = tx.objectStore('user3_settings');
      const req = settingsStore.getAll();
      req.onsuccess = () => {
        for (const s of req.result) {
          settingsStore.put({ ...s, activeWordbookId: null });
        }
      };
    };
  }));

  const tabA = await context.newPage();
  await tabA.clock.setFixedTime(at);
  await go(tabA, pages, '/books');
  await expect(tabA.getByText('还没有单词本', { exact: true })).toBeVisible();
  await button(tabA, '新建单词本').click();
  const tabADialog = tabA.getByRole('dialog', { name: '新建单词本' });
  await tabADialog.getByLabel('单词本名称').fill('本页首本');

  // Tab B creates a wordbook first -> becomes activeWordbookId
  const tabB = await context.newPage();
  await tabB.clock.setFixedTime(at);
  await go(tabB, pages, '/books');
  await button(tabB, '新建单词本').click();
  const tabBDialog = tabB.getByRole('dialog', { name: '新建单词本' });
  await tabBDialog.getByLabel('单词本名称').fill('并发首本');
  await button(tabBDialog, '创建单词本').click();
  await expect(button(tabB, '切换浏览单词本：并发首本')).toBeVisible();

  // Tab A now submits -> must browse 本页首本 (NOT 并发首本) while keeping 并发首本 as active
  await button(tabADialog, '创建单词本').click();
  await expect(button(tabA, '切换浏览单词本：本页首本')).toBeVisible();
  await expect(tabA.getByText('仅浏览 · 本页首本')).toBeVisible();
  await expect(tabA.getByText('当前学习本：并发首本')).toBeVisible();
});

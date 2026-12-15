// Run after npm run build. Captures real production-build screenshots of the refined Wordbooks & Word List UI.
import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { preview } from 'vite';

const folder = 'docs/screenshots/wordbook-refinement';
await mkdir(folder, { recursive: true });

const server = await preview({ preview: { host: '127.0.0.1', port: 4384, strictPort: true } });
const browser = await chromium.launch();

try {
  const base = server.resolvedUrls.local[0] + '#/';
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: 'zh-CN',
    colorScheme: 'light',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(25_000);

  const fixedTime = new Date('2028-02-29T13:00:00');
  await page.clock.setFixedTime(fixedTime);

  const go = async (hash) => {
    await page.goto(base + hash);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(160);
  };

  const capture = async (name, width, height) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(160);
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth, `Horizontal overflow on ${name} at ${width}x${height}`).toBeLessThanOrEqual(width);
    await page.screenshot({ path: `${folder}/${width}x${height}-${name}.png` });
    console.log(`${width}x${height}-${name}.png`);
  };

  // Wait for real bundled ECDICT to initialize offline so real translations/phonetics render
  await go('settings?panel=about');
  await expect(page.getByText('可完整离线使用')).toBeVisible({ timeout: 120_000 });

  const seedBooks = async (extraCount) => {
    await page.evaluate(
      async ({ extraCount, nowMs }) => {
        const db = await new Promise((resolve, reject) => {
          const open = indexedDB.open('WordFlow');
          open.onsuccess = () => resolve(open.result);
          open.onerror = () => reject(open.error);
        });
        const dayMs = 86_400_000;
        const bookA = 'book-kaoyan-core';
        const bookB = 'book-reading-notes';
        const baseWords = [
          'purpose', 'evidence', 'perspective', 'essential', 'explore', 'maintain',
          'consider', 'practice', 'reason', 'expand', 'review', 'decide',
          'abandon', 'ability', 'academic', 'achieve', 'adapt', 'adequate',
          'advocate', 'affect', 'allocate', 'alter', 'ambiguous', 'analyze',
          'annual', 'anticipate', 'apparent', 'approach', 'appropriate', 'approximate',
          'arbitrary', 'aspect', 'assess', 'assign', 'assist', 'assume',
          'assure', 'attach', 'attain', 'attitude', 'attribute', 'authority',
          'available', 'aware', 'benefit', 'brief', 'capable', 'capacity',
          'category', 'cease', 'challenge', 'channel', 'chapter', 'circumstance',
          'clarify',
        ];
        const wordsA = baseWords.map((w) => `word:v1:${w}`);
        const wordsB = ['purpose', 'evidence', 'adapt', 'retain', 'focus', 'steady'].map((w) => `word:v1:${w}`);

        const wordbooks = [
          { id: bookA, name: '考研英语核心高频', createdAt: nowMs - 20 * dayMs },
          { id: bookB, name: '真题阅读生词本', createdAt: nowMs - 15 * dayMs },
        ];
        const extraNames = [
          '英语一长难句词汇', '写作高分替换词', '翻译高频术语', '完形填空易混词',
          '新题型过渡衔接词', '四级查漏补缺', '六级核心拓展', '经济学人精读',
          '学术论文常用动词', '冲刺错词专项',
        ];
        for (let i = 0; i < extraCount; i++) {
          wordbooks.push({
            id: `book-extra-${String(i + 1).padStart(2, '0')}`,
            name: extraNames[i] ?? `专题词本 ${i + 1}`,
            createdAt: nowMs - (14 - i) * dayMs,
          });
        }

        const wordbookMembers = [
          ...wordsA.map((wordId, position) => ({ wordbookId: bookA, wordId, position })),
          ...wordsB.map((wordId, position) => ({ wordbookId: bookB, wordId, position })),
        ];
        for (let i = 0; i < extraCount; i++) {
          const wbId = `book-extra-${String(i + 1).padStart(2, '0')}`;
          wordsB.slice(0, 3).forEach((wordId, position) => {
            wordbookMembers.push({ wordbookId: wbId, wordId, position });
          });
        }

        const recallCards = [
          // 6 learned: 2 due (learning), 4 mastered (future due)
          ...wordsA.slice(0, 2).map((wordId) => ({
            wordId,
            firstLearnedAt: nowMs - 2 * dayMs,
            learningCount: 1,
            reviewCount: 0,
            fsrs: {
              state: 'learning',
              dueAt: nowMs - 60_000,
              lastReviewAt: nowMs - 2 * dayMs,
              stability: 1.2,
              difficulty: 5.5,
              elapsedDays: 2,
              scheduledDays: 0,
              learningSteps: 0,
              reps: 1,
              lapses: 0,
            },
          })),
          ...wordsA.slice(2, 16).map((wordId, idx) => ({
            wordId,
            firstLearnedAt: nowMs - (10 - (idx % 5)) * dayMs,
            learningCount: 1,
            reviewCount: 2,
            fsrs: {
              state: 'review',
              dueAt: nowMs + (idx + 1) * dayMs,
              lastReviewAt: nowMs - dayMs,
              stability: 5 + idx * 0.5,
              difficulty: 4.5,
              elapsedDays: 2,
              scheduledDays: 5,
              learningSteps: 0,
              reps: 3,
              lapses: 0,
            },
          })),
        ];

        const spellingCards = [
          {
            wordId: wordsA[0],
            status: 'incorrect',
            consecutiveFirstTryWithoutHints: 0,
            fsrs: {
              state: 'learning',
              dueAt: nowMs + 60_000,
              lastReviewAt: nowMs - 60_000,
              stability: 0.5,
              difficulty: 6,
              elapsedDays: 0,
              scheduledDays: 0,
              learningSteps: 0,
              reps: 1,
              lapses: 0,
            },
          },
          ...wordsA.slice(1, 9).map((wordId, idx) => ({
            wordId,
            status: idx < 4 ? 'mastered' : 'correct',
            consecutiveFirstTryWithoutHints: idx < 4 ? 3 : 1,
            fsrs: {
              state: 'review',
              dueAt: nowMs + (idx + 2) * dayMs,
              lastReviewAt: nowMs - dayMs,
              stability: 4 + idx,
              difficulty: 4.2,
              elapsedDays: 1,
              scheduledDays: 4,
              learningSteps: 0,
              reps: idx < 4 ? 3 : 1,
              lapses: 0,
            },
          })),
        ];

        const settings = [{
          id: 'app',
          activeWordbookId: bookA,
          reviewAcrossWordbooks: false,
          defaultDailyTargets: { newWordTarget: 20, reviewTarget: 100, spellingTarget: 10 },
          desiredRetention: 0.9,
          dayBoundaryMinutes: 240,
          pronunciation: 'en-GB',
          theme: 'system',
          backupReminderDays: 7,
          lastBackupAt: nowMs - dayMs,
        }];

        const wordNotes = [{
          wordId: wordsA[0],
          text: '常考短语：on purpose（故意地）、for the purpose of（为了……）。',
          examples: ['The primary purpose of this study is to examine long-term memory.'],
          updatedAt: nowMs - dayMs,
        }];

        const stores = [
          'user3_settings', 'user3_wordbooks', 'user3_wordbookMembers',
          'user3_recallCards', 'user3_spellingCards', 'user3_wordNotes',
        ];
        await new Promise((resolve, reject) => {
          const tx = db.transaction(stores, 'readwrite');
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
          stores.forEach((s) => tx.objectStore(s).clear());
          settings.forEach((r) => tx.objectStore('user3_settings').put(r));
          wordbooks.forEach((r) => tx.objectStore('user3_wordbooks').put(r));
          wordbookMembers.forEach((r) => tx.objectStore('user3_wordbookMembers').put(r));
          recallCards.forEach((r) => tx.objectStore('user3_recallCards').put(r));
          spellingCards.forEach((r) => tx.objectStore('user3_spellingCards').put(r));
          wordNotes.forEach((r) => tx.objectStore('user3_wordNotes').put(r));
        });
        db.close();
      },
      { extraCount, nowMs: fixedTime.getTime() },
    );
  };

  // 1. Few wordbooks (2 books) across all 5 viewports
  await seedBooks(0);
  await page.reload();
  await go('books');
  await expect(page.getByRole('button', { name: '切换浏览单词本：考研英语核心高频' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^purpose/ })).toBeVisible();
  await capture('few-books', 320, 568);
  await capture('few-books', 390, 844);
  await capture('few-books', 820, 1180);
  await capture('few-books', 1180, 820);
  await capture('few-books', 1440, 900);

  // 2. Browsing non-active wordbook (explicit distinction + "设为当前学习本")
  await go('books?book=book-reading-notes');
  await expect(page.getByRole('button', { name: '设为当前学习本' })).toBeVisible();
  await capture('browsing-non-active', 390, 844);
  await capture('browsing-non-active', 1440, 900);

  // 3. Expanded filters + Search distinguishing global count vs search count
  await go('books');
  await expect(page.getByRole('button', { name: /^purpose/ })).toBeVisible();
  await page.getByRole('button', { name: '更多筛选' }).click();
  await expect(page.getByRole('button', { name: '待复习', exact: true })).toBeVisible();
  await capture('filters-expanded', 390, 844);
  await capture('filters-expanded', 820, 1180);

  await page.getByLabel('搜索单词本成员').fill('persp');
  await expect(page.getByText('共匹配 1 条', { exact: true })).toBeVisible();
  await capture('search-distinct', 390, 844);
  await page.getByLabel('清除搜索').click();
  await page.getByRole('button', { name: '更多筛选' }).click();

  // 4. Batch selection: select all currently loaded (50 / 55) with scope note & sticky bar
  await page.getByRole('button', { name: '选择', exact: true }).click();
  await page.getByRole('button', { name: '全选当前已加载', exact: true }).click();
  await expect(page.getByText('已选 50', { exact: true })).toBeVisible();
  await capture('batch-select', 320, 568);
  await capture('batch-select', 390, 844);
  await capture('batch-select', 1440, 900);
  await page.getByRole('button', { name: '完成', exact: true }).click();

  // 5. Word detail: mobile overlay + tablet/desktop split view
  await page.getByRole('button', { name: /^purpose/ }).click();
  await expect(page.getByRole('heading', { name: 'purpose', exact: true })).toBeVisible();
  await capture('word-detail', 390, 844);
  await capture('word-detail-split', 1180, 820);
  await capture('word-detail-split', 1440, 900);

  // 6. Many wordbooks (12 books): first screen STILL shows word list + selector has search & scroll
  await seedBooks(10);
  await page.reload();
  await go('books');
  await expect(page.getByRole('button', { name: '切换浏览单词本：考研英语核心高频' })).toBeVisible();
  await expect(page.getByText('共 12 本')).toBeVisible();
  await capture('many-books-list', 390, 844);

  await page.getByRole('button', { name: '切换浏览单词本：考研英语核心高频' }).click();
  await expect(page.getByRole('dialog', { name: '选择浏览单词本' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: '选择浏览单词本' }).getByLabel('搜索单词本', { exact: true })).toBeVisible();
  await page.waitForTimeout(200);
  await capture('many-books-selector', 390, 844);
  await capture('many-books-selector', 1440, 900);
  await page.keyboard.press('Escape');

  // 7. Dark mode screenshots (phone list, phone batch, desktop split)
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await capture('dark-books', 390, 844);

  await page.getByRole('button', { name: '选择', exact: true }).click();
  await page.getByRole('button', { name: '全选当前已加载', exact: true }).click();
  await expect(page.getByText('已选 50', { exact: true })).toBeVisible();
  await capture('dark-batch', 390, 844);
  await page.getByRole('button', { name: '完成', exact: true }).click();

  await page.getByRole('button', { name: /^purpose/ }).click();
  await expect(page.getByRole('heading', { name: 'purpose', exact: true })).toBeVisible();
  await capture('dark-detail-split', 1440, 900);

  expect(errors).toEqual([]);
  console.log('ALL 22 SCREENSHOTS CAPTURED CLEANLY!');
} finally {
  await browser.close();
  await server.close();
}

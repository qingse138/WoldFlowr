// Run after npm run build. Captures real production-build screenshots for Phase 5 Batch 3 (Home & Daily Plan Refinement).
import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { preview } from 'vite';

const folder = 'docs/screenshots/home-plan-refinement';
await mkdir(folder, { recursive: true });

const server = await preview({ preview: { host: '127.0.0.1', port: 4386, strictPort: true } });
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

  const fixedTime = new Date('2028-02-29T14:00:00');
  const nowMs = fixedTime.getTime();
  await page.clock.setFixedTime(fixedTime);

  const go = async (hash = '') => {
    await page.goto(base + hash);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(180);
  };

  const reloadHome = async () => {
    await page.goto(base);
    await page.reload();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(220);
  };

  const capture = async (name, width, height) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(180);
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth, `Horizontal overflow on ${name} at ${width}x${height}`).toBeLessThanOrEqual(width);
    await page.screenshot({ path: `${folder}/${width}x${height}-${name}.png` });
    console.log(`${width}x${height}-${name}.png`);
  };

  // Initialize offline dictionary once
  await go('settings?panel=about');
  await expect(page.getByText('可完整离线使用')).toBeVisible({ timeout: 120_000 });

  const seedState = async (mode) => {
    await page.evaluate(
      async ({ mode, nowMs }) => {
        const db = await new Promise((resolve, reject) => {
          const open = indexedDB.open('WordFlow');
          open.onsuccess = () => resolve(open.result);
          open.onerror = () => reject(open.error);
        });
        const dayMs = 86_400_000;
        const bookA = 'book-kaoyan-core';
        const bookB = 'book-reading-notes';
        const wordsA = [
          'abandon', 'ability', 'academic', 'achieve', 'adapt', 'adequate',
          'advocate', 'affect', 'allocate', 'alter', 'ambiguous', 'analyze',
        ].map((w) => `word:v1:${w}`);
        const wordsB = ['purpose', 'evidence', 'perspective'].map((w) => `word:v1:${w}`);

        const stores = [
          'user3_customWords', 'user3_wordNotes', 'user3_wordbooks', 'user3_wordbookMembers',
          'user3_recallCards', 'user3_recallReviews', 'user3_spellingCards', 'user3_spellingReviews',
          'user3_dailyPlans', 'user3_learningSessions', 'user3_settings',
          'user3_consolidationSessions', 'user3_consolidationRatings',
        ];
        const tx = db.transaction(stores, 'readwrite');
        for (const name of stores) tx.objectStore(name).clear();

        tx.objectStore('user3_wordbooks').put({ id: bookA, name: '考研英语核心高频', createdAt: nowMs - 20 * dayMs });
        tx.objectStore('user3_wordbooks').put({ id: bookB, name: '真题阅读生词本', createdAt: nowMs - 10 * dayMs });
        wordsA.forEach((wordId, i) => {
          tx.objectStore('user3_wordbookMembers').put({
            wordbookId: bookA,
            wordId,
            position: i,
          });
        });
        wordsB.forEach((wordId, i) => {
          tx.objectStore('user3_wordbookMembers').put({
            wordbookId: bookB,
            wordId,
            position: i,
          });
        });

        tx.objectStore('user3_settings').put({
          id: 'app',
          activeWordbookId: bookA,
          theme: mode === 'dark' ? 'dark' : 'light',
          pronunciationAccent: 'en-US',
          desiredRetention: 0.9,
          dayBoundaryMinutes: 240,
          reviewAcrossWordbooks: true,
          backupReminderDays: 7,
          lastBackupAt: nowMs - dayMs,
        });

        if (mode === 'no-task') {
          tx.objectStore('user3_dailyPlans').put({
            studyDate: '2028-02-29',
            newWordTarget: 0,
            reviewTarget: 0,
            spellingTarget: 0,
          });
        } else {
          tx.objectStore('user3_dailyPlans').put({
            studyDate: '2028-02-29',
            newWordTarget: 20,
            reviewTarget: 100,
            spellingTarget: 15,
          });
        }

        const makeCard = (wordId, dueOffsetMs, state = 'review') => ({
          wordId,
          fsrs: {
            state,
            dueAt: nowMs + dueOffsetMs,
            stability: 5,
            difficulty: 4,
            elapsedDays: 1,
            scheduledDays: 3,
            learningSteps: 0,
            reps: 2,
            lapses: 0,
            lastReviewAt: nowMs - dayMs,
          },
          firstLearnedAt: nowMs - 2 * dayMs,
          updatedAt: nowMs - dayMs,
        });

        // 2 learned cards: 1 due later today, 1 already reviewed
        tx.objectStore('user3_recallCards').put(makeCard(wordsA[0], 2 * 3600_000, 'review'));
        tx.objectStore('user3_recallCards').put(makeCard(wordsA[1], 3 * dayMs, 'review'));

        if (mode === 'consolidatable' || mode === 'consolidation-unfinished' || mode === 'wide-with-resume' || mode === 'dark') {
          // 3 words learned today -> 3 consolidation candidates
          for (let i = 2; i < 5; i++) {
            tx.objectStore('user3_recallCards').put({
              wordId: wordsA[i],
              fsrs: {
                state: 'review',
                dueAt: nowMs + 4 * dayMs,
                stability: 4,
                difficulty: 4,
                elapsedDays: 0,
                scheduledDays: 4,
                learningSteps: 0,
                reps: 1,
                lapses: 0,
                lastReviewAt: nowMs - 30 * 60_000,
              },
              firstLearnedAt: nowMs - 30 * 60_000,
              updatedAt: nowMs - 30 * 60_000,
            });
            tx.objectStore('user3_recallReviews').put({
              id: `["recall-v1","seed-session",${i},"${wordsA[i]}","new"]`,
              sessionId: 'seed-session',
              wordId: wordsA[i],
              task: 'new',
              rating: 'Easy',
              studyDate: '2028-02-29',
              reviewedAt: nowMs - 30 * 60_000 + i * 1000,
              activeDurationMs: 2500,
            });
          }
        }

        if (mode === 'consolidation-unfinished') {
          tx.objectStore('user3_consolidationSessions').put({
            id: 'consolidation:seed-today',
            wordbookId: bookA,
            studyDate: '2028-02-29',
            selection: 'all',
            order: 'wordbook',
            snapshot: [
              { wordId: wordsA[2], tasks: ['new'], firstLearnedAt: nowMs - 30 * 60_000 },
              { wordId: wordsA[3], tasks: ['new'], firstLearnedAt: nowMs - 30 * 60_000 },
            ],
            pending: [wordsA[3]],
            repeating: [],
            position: 1,
            lastWordId: wordsA[2],
            continuedWordId: null,
            startedAt: nowMs - 15 * 60_000,
            updatedAt: nowMs - 10 * 60_000,
            completedAt: null,
            activeDurationMs: 3200,
          });
        }

        if (mode === 'wide-with-resume' || mode === 'dark') {
          // Will create a genuine selected-word recall session via UI below
        }

        await new Promise((resolve, reject) => {
          tx.oncomplete = resolve;
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
        db.close();
      },
      { mode, nowMs },
    );
  };

  // 1. 首页正常状态（多视口：320 / 390 / 820 / 1180 / 1440）
  await seedState('normal');
  await reloadHome();
  await expect(page.getByText('今天还没有可巩固的单词')).toBeVisible();
  await expect(page.getByText('已学习 2 / 总数 12')).toBeVisible();
  await capture('home-normal', 320, 568);
  await capture('home-normal', 390, 844);
  await capture('home-normal', 820, 1180);
  await capture('home-normal', 1180, 820);
  await capture('home-normal', 1440, 900);

  // 2. 无任务状态
  await seedState('no-task');
  await reloadHome();
  await expect(page.getByRole('button', { name: '暂无任务' })).toBeDisabled();
  await capture('home-no-task', 390, 844);

  // 3. 可巩固状态
  await seedState('consolidatable');
  await reloadHome();
  await expect(page.getByText('可巩固 3 词')).toBeVisible();
  await capture('home-consolidatable', 390, 844);

  // 4. 未完成巩固状态
  await seedState('consolidation-unfinished');
  await reloadHome();
  await expect(page.getByText('可巩固 3 词 · 有未完成的巩固轮次')).toBeVisible();
  await capture('home-consolidation-unfinished', 390, 844);

  // 5. 三项目标编辑器（320 / 390 / 1180）
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '调整计划' }).click();
  const dialog = page.getByRole('dialog', { name: '每日计划' });
  await expect(dialog.getByLabel('今日新词目标')).toBeEnabled();
  await capture('plan-editor', 320, 568);
  await capture('plan-editor', 390, 844);
  await capture('plan-editor', 1180, 820);

  // 6. 部分保存失败状态（第一个背诵事务成功，第二个拼写事务失败）
  await page.setViewportSize({ width: 390, height: 844 });
  await dialog.getByLabel('今日新词目标').fill('25');
  await dialog.getByLabel('今日复习上限').fill('80');
  await dialog.getByLabel('每日拼写目标').fill('30');
  await page.evaluate(() => {
    const originalPut = IDBObjectStore.prototype.put;
    let planPutCount = 0;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'user3_dailyPlans') {
        planPutCount += 1;
        if (planPutCount === 2) {
          IDBObjectStore.prototype.put = originalPut;
          throw new DOMException('模拟拼写计划写入失败', 'QuotaExceededError');
        }
      }
      return originalPut.apply(this, args);
    };
  });
  await dialog.getByRole('button', { name: '保存计划' }).click();
  await expect(dialog.getByText(/已保存：今日新词目标、今日复习上限/)).toBeVisible();
  await expect(dialog.getByText(/未保存：每日拼写目标/)).toBeVisible();
  await capture('plan-editor-partial-failure', 390, 844);
  await page.keyboard.press('Escape');

  const createSelectedResumeViaUI = async () => {
    await go('books');
    await page.getByRole('button', { name: '选择' }).click();
    await page.getByRole('checkbox', { name: /^adequate\b/ }).check();
    await page.getByRole('checkbox', { name: /^advocate\b/ }).check();
    await page.getByRole('button', { name: '学习所选' }).click();
    await expect(page.getByRole('button', { name: '显示释义' })).toBeVisible();
    await page.getByRole('button', { name: '返回首页' }).click();
    await expect(page.getByText('未完成的自选学习')).toBeVisible();
  };

  // 7. 宽屏带未完成自选任务双栏布局（1180 / 1440）
  await seedState('wide-with-resume');
  await reloadHome();
  await createSelectedResumeViaUI();
  await capture('home-wide-resume', 1180, 820);
  await capture('home-wide-resume', 1440, 900);

  // 8. 深色模式（390 首页、390 编辑器、1440 宽屏双栏）
  await seedState('dark');
  await reloadHome();
  await createSelectedResumeViaUI();
  await expect(page.getByText('可巩固 3 词')).toBeVisible();
  await capture('home-dark', 390, 844);
  await capture('home-dark-wide', 1440, 900);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '调整计划' }).click();
  await expect(page.getByRole('dialog', { name: '每日计划' }).getByLabel('今日新词目标')).toBeEnabled();
  await capture('plan-editor-dark', 390, 844);

  expect(errors, 'No uncaught page errors during screenshot capture').toEqual([]);
  console.log('All screenshots captured cleanly.');
} finally {
  await browser.close();
  await server.httpServer.close();
}

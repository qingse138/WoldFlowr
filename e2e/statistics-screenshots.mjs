// Run after npm run build. Captures real production-build screenshots of the refined Statistics Center.
import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { preview } from 'vite';

const folder = 'docs/screenshots/statistics-refinement';
await mkdir(folder, { recursive: true });

const server = await preview({ preview: { host: '127.0.0.1', port: 4383, strictPort: true } });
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
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(20000);

  const fixedTime = new Date('2028-02-29T13:00:00');
  await page.clock.setFixedTime(fixedTime);

  const go = async hash => {
    await page.goto(base + hash);
    await expect(page.getByText('正在读取学习统计…')).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(150);
  };

  const capture = async (name, width, height, fullPage = false) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth, `Horizontal overflow on ${name} at ${width}x${height}`).toBeLessThanOrEqual(width);
    await page.screenshot({ path: `${folder}/${width}x${height}-${name}.png`, fullPage });
    console.log(`${width}x${height}-${name}.png`);
  };

  // Initialize DB & capture empty state first.
  await go('statistics?range=7d');
  await expect(page.getByText('所选范围暂无学习记录')).toBeVisible();
  await capture('empty-overview', 390, 844);
  await capture('empty-overview', 1440, 900);

  // Seed realistic multi-day study records into IndexedDB (no fake production defaults in app code).
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('WordFlow');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const now = new Date('2028-02-29T13:00:00').getTime();
    const dayMs = 86_400_000;
    const bookA = 'book-core';
    const bookB = 'book-reading';
    const wordsA = [
      'purpose', 'evidence', 'perspective', 'essential', 'explore', 'maintain',
      'consider', 'practice', 'reason', 'expand', 'review', 'decide',
    ].map(w => `word:v1:${w}`);
    const wordsB = ['purpose', 'evidence', 'adapt', 'steady', 'retain', 'focus'].map(w => `word:v1:${w}`);
    const fsrsBase = {
      state: 'review',
      stability: 6,
      difficulty: 5,
      elapsedDays: 2,
      scheduledDays: 6,
      learningSteps: 0,
      reps: 3,
      lapses: 0,
      lastReviewAt: now - dayMs,
    };

    const seed = {
      settings: [{
        id: 'app',
        activeWordbookId: bookA,
        reviewAcrossWordbooks: false,
        defaultDailyTargets: { newWordTarget: 20, reviewTarget: 100, spellingTarget: 10 },
        desiredRetention: 0.9,
        dayBoundaryMinutes: 240,
        pronunciation: 'en-GB',
        theme: 'system',
        backupReminderDays: 7,
        lastBackupAt: now - dayMs,
      }],
      wordbooks: [
        { id: bookA, name: '考研核心词汇', createdAt: now - 10 * dayMs },
        { id: bookB, name: '精读生词本', createdAt: now - 5 * dayMs },
      ],
      wordbookMembers: [
        ...wordsA.map((wordId, position) => ({ wordbookId: bookA, wordId, position })),
        ...wordsB.map((wordId, position) => ({ wordbookId: bookB, wordId, position })),
      ],
      recallCards: [
        { wordId: wordsA[0], firstLearnedAt: now - 5 * dayMs, learningCount: 2, reviewCount: 3, fsrs: { ...fsrsBase, dueAt: now - dayMs } },
        { wordId: wordsA[1], firstLearnedAt: now - 4 * dayMs, learningCount: 1, reviewCount: 2, fsrs: { ...fsrsBase, dueAt: now - 2 * 3_600_000 } },
        { wordId: wordsA[2], firstLearnedAt: now - 3 * dayMs, learningCount: 1, reviewCount: 2, fsrs: { ...fsrsBase, dueAt: now + 3 * 3_600_000 } },
        { wordId: wordsA[3], firstLearnedAt: now - 3 * dayMs, learningCount: 1, reviewCount: 1, fsrs: { ...fsrsBase, dueAt: now + dayMs } },
        { wordId: wordsA[4], firstLearnedAt: now - 2 * dayMs, learningCount: 1, reviewCount: 1, fsrs: { ...fsrsBase, dueAt: now + dayMs } },
        { wordId: wordsA[5], firstLearnedAt: now - 2 * dayMs, learningCount: 1, reviewCount: 1, fsrs: { ...fsrsBase, dueAt: now + 2 * dayMs } },
        { wordId: wordsA[6], firstLearnedAt: now - dayMs, learningCount: 1, reviewCount: 0, fsrs: { ...fsrsBase, state: 'learning', dueAt: now + 2 * dayMs } },
        { wordId: wordsA[7], firstLearnedAt: now - dayMs, learningCount: 1, reviewCount: 0, fsrs: { ...fsrsBase, state: 'learning', dueAt: now + 4 * dayMs } },
        { wordId: wordsA[8], firstLearnedAt: now, learningCount: 1, reviewCount: 0, fsrs: { ...fsrsBase, state: 'learning', dueAt: now + 6 * dayMs } },
        { wordId: wordsB[2], firstLearnedAt: now - 2 * dayMs, learningCount: 1, reviewCount: 1, fsrs: { ...fsrsBase, dueAt: now + 11 * dayMs } },
      ],
      spellingCards: [
        { wordId: wordsA[0], status: 'mastered', consecutiveFirstTryWithoutHints: 3, fsrs: { ...fsrsBase, dueAt: now + 3 * dayMs } },
        { wordId: wordsA[1], status: 'correct', consecutiveFirstTryWithoutHints: 2, fsrs: { ...fsrsBase, dueAt: now + 2 * dayMs } },
        { wordId: wordsA[2], status: 'correct', consecutiveFirstTryWithoutHints: 1, fsrs: { ...fsrsBase, dueAt: now + 2 * 3_600_000 } },
        { wordId: wordsA[3], status: 'incorrect', consecutiveFirstTryWithoutHints: 0, fsrs: { ...fsrsBase, dueAt: now - dayMs } },
        { wordId: wordsA[4], status: 'correct', consecutiveFirstTryWithoutHints: 1, fsrs: { ...fsrsBase, dueAt: now + 5 * dayMs } },
      ],
      learningSessions: [
        { id: 's-25', wordbookId: bookA, scope: 'wordbook', mode: 'recall', queue: [{ wordId: wordsA[0], task: 'new' }, { wordId: wordsA[1], task: 'new' }], position: 2, status: 'completed', studyDate: '2028-02-25', startedAt: now - 4 * dayMs, updatedAt: now - 4 * dayMs, completedAt: now - 4 * dayMs, activeDurationMs: 42_000 },
        { id: 's-26', wordbookId: bookA, scope: 'wordbook', mode: 'recall', queue: [{ wordId: wordsA[2], task: 'new' }, { wordId: wordsA[3], task: 'new' }, { wordId: wordsA[0], task: 'review' }], position: 3, status: 'completed', studyDate: '2028-02-26', startedAt: now - 3 * dayMs, updatedAt: now - 3 * dayMs, completedAt: now - 3 * dayMs, activeDurationMs: 68_000 },
        { id: 's-27', wordbookId: bookA, scope: 'wordbook', mode: 'recall', queue: [{ wordId: wordsA[4], task: 'new' }, { wordId: wordsA[5], task: 'new' }, { wordId: wordsA[1], task: 'review' }, { wordId: wordsA[2], task: 'earlyReview' }], position: 4, status: 'completed', studyDate: '2028-02-27', startedAt: now - 2 * dayMs, updatedAt: now - 2 * dayMs, completedAt: now - 2 * dayMs, activeDurationMs: 95_000 },
        { id: 's-28', wordbookId: bookA, scope: 'wordbook', mode: 'recall', queue: [{ wordId: wordsA[6], task: 'new' }, { wordId: wordsA[7], task: 'new' }, { wordId: wordsA[3], task: 'review' }], position: 3, status: 'completed', studyDate: '2028-02-28', startedAt: now - dayMs, updatedAt: now - dayMs, completedAt: now - dayMs, activeDurationMs: 76_000 },
        { id: 's-29', wordbookId: bookA, scope: 'wordbook', mode: 'recall', queue: [{ wordId: wordsA[8], task: 'new' }, { wordId: wordsA[0], task: 'review' }, { wordId: wordsA[4], task: 'review' }], position: 3, status: 'completed', studyDate: '2028-02-29', startedAt: now - 300_000, updatedAt: now - 60_000, completedAt: now - 60_000, activeDurationMs: 84_000 },
        { id: 's-cross', wordbookId: bookB, scope: 'wordbook', mode: 'recall', queue: [{ wordId: wordsB[2], task: 'new' }], position: 1, status: 'completed', studyDate: '2028-02-20', startedAt: now - 9 * dayMs, updatedAt: now - 8 * dayMs, completedAt: now - 8 * dayMs, activeDurationMs: 52_000 },
      ],
      recallReviews: [
        { id: 'rr-1', wordId: wordsA[0], sessionId: 's-25', task: 'new', rating: 'Good', studyDate: '2028-02-25', reviewedAt: now - 4 * dayMs },
        { id: 'rr-2', wordId: wordsA[1], sessionId: 's-25', task: 'new', rating: 'Easy', studyDate: '2028-02-25', reviewedAt: now - 4 * dayMs + 1000 },
        { id: 'rr-3', wordId: wordsA[2], sessionId: 's-26', task: 'new', rating: 'Good', studyDate: '2028-02-26', reviewedAt: now - 3 * dayMs },
        { id: 'rr-4', wordId: wordsA[3], sessionId: 's-26', task: 'new', rating: 'Hard', studyDate: '2028-02-26', reviewedAt: now - 3 * dayMs + 1000 },
        { id: 'rr-5', wordId: wordsA[0], sessionId: 's-26', task: 'review', rating: 'Easy', studyDate: '2028-02-26', reviewedAt: now - 3 * dayMs + 2000 },
        { id: 'rr-6', wordId: wordsA[4], sessionId: 's-27', task: 'new', rating: 'Good', studyDate: '2028-02-27', reviewedAt: now - 2 * dayMs },
        { id: 'rr-7', wordId: wordsA[5], sessionId: 's-27', task: 'new', rating: 'Again', studyDate: '2028-02-27', reviewedAt: now - 2 * dayMs + 1000 },
        { id: 'rr-8', wordId: wordsA[1], sessionId: 's-27', task: 'review', rating: 'Good', studyDate: '2028-02-27', reviewedAt: now - 2 * dayMs + 2000 },
        { id: 'rr-9', wordId: wordsA[2], sessionId: 's-27', task: 'earlyReview', rating: 'Easy', studyDate: '2028-02-27', reviewedAt: now - 2 * dayMs + 3000 },
        { id: 'rr-10', wordId: wordsA[6], sessionId: 's-28', task: 'new', rating: 'Good', studyDate: '2028-02-28', reviewedAt: now - dayMs },
        { id: 'rr-11', wordId: wordsA[7], sessionId: 's-28', task: 'new', rating: 'Hard', studyDate: '2028-02-28', reviewedAt: now - dayMs + 1000 },
        { id: 'rr-12', wordId: wordsA[3], sessionId: 's-28', task: 'review', rating: 'Good', studyDate: '2028-02-28', reviewedAt: now - dayMs + 2000 },
        { id: 'rr-13', wordId: wordsA[8], sessionId: 's-29', task: 'new', rating: 'Good', studyDate: '2028-02-29', reviewedAt: now - 200_000 },
        { id: 'rr-14', wordId: wordsA[0], sessionId: 's-29', task: 'review', rating: 'Easy', studyDate: '2028-02-29', reviewedAt: now - 150_000 },
        { id: 'rr-15', wordId: wordsA[4], sessionId: 's-29', task: 'review', rating: 'Good', studyDate: '2028-02-29', reviewedAt: now - 100_000 },
      ],
      spellingReviews: [
        // 10 scores: 6 Good + 2 Hard + 2 Again => 80%（8/10 次）
        ...['Good', 'Good', 'Good', 'Hard', 'Again'].map((rating, i) => ({
          id: `sp-28-${i}`,
          wordId: wordsA[i],
          sessionId: 'sp-sess-28',
          rating,
          studyDate: '2028-02-28',
          reviewedAt: now - dayMs + i * 5000,
          submission: { prompt: 'translation', source: 'daily', position: i, answer: 'test', hintsUsed: rating === 'Hard' ? ['first-letter'] : [], activeDurationMs: 4_000 },
        })),
        ...['Good', 'Good', 'Good', 'Hard', 'Again'].map((rating, i) => ({
          id: `sp-29-${i}`,
          wordId: wordsA[i],
          sessionId: 'sp-sess-29',
          rating,
          studyDate: '2028-02-29',
          reviewedAt: now - 50_000 + i * 5000,
          submission: { prompt: 'translation', source: 'daily', position: i, answer: 'test', hintsUsed: rating === 'Hard' ? ['first-letter'] : [], activeDurationMs: 5_000 },
        })),
      ],
      consolidationRatings: [
        { id: 'cr-1', sessionId: 'cs-1', wordId: wordsA[4], position: 0, rating: 'Good', studyDate: '2028-02-27', ratedAt: now - 2 * dayMs + 9000, activeDurationMs: 6_000 },
        { id: 'cr-2', sessionId: 'cs-1', wordId: wordsA[5], position: 1, rating: 'Easy', studyDate: '2028-02-27', ratedAt: now - 2 * dayMs + 15000, activeDurationMs: 5_000 },
        { id: 'cr-3', sessionId: 'cs-2', wordId: wordsA[8], position: 0, rating: 'Again', studyDate: '2028-02-29', ratedAt: now - 40_000, activeDurationMs: 7_000 },
        { id: 'cr-4', sessionId: 'cs-2', wordId: wordsA[0], position: 1, rating: 'Easy', studyDate: '2028-02-29', ratedAt: now - 30_000, activeDurationMs: 4_000 },
        { id: 'cr-5', sessionId: 'cs-2', wordId: wordsA[4], position: 2, rating: 'Good', studyDate: '2028-02-29', ratedAt: now - 20_000, activeDurationMs: 5_000 },
      ],
    };

    try {
      const storeNames = Object.keys(seed).map(name => `user3_${name}`);
      await new Promise((resolve, reject) => {
        const tx = db.transaction(storeNames, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        for (const [name, rows] of Object.entries(seed)) {
          const store = tx.objectStore(`user3_${name}`);
          for (const row of rows) store.put(row);
        }
      });
    } finally {
      db.close();
    }
  });

  // 1. Overview across all 5 target viewports.
  await page.reload();
  await go('statistics?range=7d');
  await expect(page.getByText('连续学习 5 天')).toBeVisible();
  await capture('overview', 320, 568);
  await capture('overview', 390, 844);
  await capture('overview', 820, 1180);
  await capture('overview', 1180, 820);
  await capture('overview', 1440, 900);

  // 2. Subview 1: Detailed Records (Recall, Spelling with sample size, Consolidation cards).
  await go('statistics?range=7d&view=records');
  await capture('records-recall', 390, 844);
  await go('statistics?range=7d&view=records&tab=spelling');
  await expect(page.getByText('80%（8/10 次）')).toBeVisible();
  await capture('records-spelling', 390, 844);
  await capture('records-spelling', 1180, 820);
  await go('statistics?range=7d&view=records&tab=consolidation');
  await capture('records-consolidation', 390, 844);
  await capture('records-consolidation', 820, 1180);
  await capture('records-consolidation', 1440, 900);

  // 3. Subview 2: Books Progress.
  await go('statistics?range=7d&view=books');
  await expect(page.getByText('考研核心词汇')).toBeVisible();
  await capture('books', 390, 844);
  await capture('books', 820, 1180);
  await capture('books', 1440, 900);

  // 4. Subview 3: Forecast.
  await go('statistics?range=7d&view=forecast');
  await expect(page.getByRole('heading', { name: '未来复习压力分布' })).toBeVisible();
  await capture('forecast', 390, 844);
  await capture('forecast', 820, 1180);
  await capture('forecast', 1180, 820);
  await capture('forecast', 1440, 900);

  // 5. Subview 4: Cumulative History.
  await go('statistics?range=7d&view=history');
  await expect(page.getByRole('heading', { name: '统计口径区分' })).toBeVisible();
  await capture('history', 390, 844);
  await capture('history', 1440, 900);

  // 6. Dark mode across mobile and desktop.
  await page.emulateMedia({ colorScheme: 'dark' });
  await go('statistics?range=7d');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await capture('dark-overview', 390, 844);
  await capture('dark-overview', 1440, 900);
  await go('statistics?range=7d&view=records&tab=consolidation');
  await capture('dark-records-consolidation', 390, 844);
  await go('statistics?range=7d&view=forecast');
  await capture('dark-forecast', 390, 844);
  await capture('dark-forecast', 1440, 900);

  expect(errors).toEqual([]);
  console.log('All statistics screenshots captured with 0 page errors.');
} finally {
  await browser.close();
  await server.close();
}

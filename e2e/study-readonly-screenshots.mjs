// Run after npm run build. Captures production-build screenshots for Phase 5 Batch 8B (Read-Only Core Interfaces).
import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { preview } from 'vite';

const folder = 'docs/screenshots/study-readonly-interfaces';
await mkdir(folder, { recursive: true });

const server = await preview({ preview: { host: '127.0.0.1', port: 4392, strictPort: true } });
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

  const fixedTime = new Date('2028-02-20T14:30:00');
  await page.clock.setFixedTime(fixedTime);

  const go = async (hash = '') => {
    await page.goto(base + hash);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(220);
  };

  const capture = async (name, width, height, options = {}) => {
    await page.setViewportSize({ width, height });
    if (options.colorScheme) {
      await page.emulateMedia({ colorScheme: options.colorScheme });
    }
    if (!options.keepScroll) {
      await page.evaluate(() => window.scrollTo(0, 0));
    }
    await page.waitForTimeout(220);
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth, `Horizontal overflow on ${name} at ${width}x${height}`).toBeLessThanOrEqual(width);
    await page.screenshot({
      path: `${folder}/${width}x${height}-${name}.png`,
      fullPage: options.fullPage ?? false,
    });
    console.log(`${width}x${height}-${name}.png`);
  };

  // 1. Wait for offline dictionary ready
  await go('settings?panel=about');
  await expect(page.getByText('可完整离线使用')).toBeVisible({ timeout: 120_000 });

  // 2. Capture local offline dictionary entry count across viewports & dark mode
  await go('settings?panel=dictionary');
  await expect(page.getByText(/38,243 条/)).toBeVisible();
  await capture('dictionary-count', 320, 568);
  await capture('dictionary-count', 390, 844);
  await capture('dictionary-count', 820, 1180);
  await capture('dictionary-count', 1180, 820);
  await capture('dictionary-count', 1440, 900);
  await capture('dictionary-count-dark', 390, 844, { colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });

  // 3. Create 2 wordbooks for multi-membership, spelling & consolidation
  await go('books');
  await page.getByRole('button', { name: /新建.*词本/ }).first().click();
  let createDialog = page.getByRole('dialog', { name: '新建单词本' });
  await createDialog.getByLabel('单词本名称').fill('8B 合成核心词本');
  await createDialog.getByRole('button', { name: /创建/ }).click();
  await expect(createDialog).toHaveCount(0);

  await page.getByRole('button', { name: '导入单词' }).click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill('abandon, ability, academic');
  await page.getByRole('button', { name: '开始导入' }).click();
  await expect(page.getByText('导入结果')).toBeVisible();

  await go('books');
  await page.getByRole('button', { name: /新建.*词本/ }).first().click();
  createDialog = page.getByRole('dialog', { name: '新建单词本' });
  await createDialog.getByLabel('单词本名称').fill('8B 合成高频词本');
  await createDialog.getByRole('button', { name: /创建/ }).click();
  await expect(createDialog).toHaveCount(0);

  // Add abandon to second wordbook -> multi-membership screenshot
  await go('word/word%3Av1%3Aabandon');
  await page.getByRole('button', { name: '加入其他单词本…' }).click();
  const picker = page.getByRole('dialog', { name: '选择目标单词本' });
  await picker.getByRole('option', { name: /8B 合成高频词本/ }).click();
  const membershipRegion = page.getByRole('region', { name: '所属单词本' });
  await expect(membershipRegion.getByText('8B 合成高频词本')).toBeVisible();
  await membershipRegion.scrollIntoViewIfNeeded();
  await capture('word-multi-wordbooks', 390, 844, { keepScroll: true });
  await capture('word-multi-wordbooks', 1180, 820, { keepScroll: true });
  await capture('word-multi-wordbooks-dark', 390, 844, { keepScroll: true, colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });

  // Unassigned word screenshot
  await go('word/word%3Av1%3Aaccept');
  const unassignedRegion = page.getByRole('region', { name: '所属单词本' });
  await expect(unassignedRegion.getByText('尚未加入任何单词本。')).toBeVisible();
  await unassignedRegion.scrollIntoViewIfNeeded();
  await capture('word-no-wordbook', 390, 844, { keepScroll: true });

  // 4. Consolidation: recall 2 words, start consolidation, repeat abandon -> screenshot consolidation list
  await go('');
  await page.getByRole('button', { name: '开始背词' }).click();
  await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^认识/ }).click();
  await expect(page.getByRole('heading', { name: 'ability' })).toBeVisible();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^认识/ }).click();

  await go('consolidation');
  await page.getByRole('button', { name: '开始练习' }).click();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^不认识/ }).click();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^认识/ }).click();
  await page.getByRole('button', { name: '词表' }).click();
  await expect(page.getByText(/已练习 · 2 词/)).toBeVisible();
  await capture('consolidation-practiced-list', 320, 568);
  await capture('consolidation-practiced-list', 390, 844);
  await capture('consolidation-practiced-list', 820, 1180);
  await capture('consolidation-practiced-list', 1180, 820);
  await capture('consolidation-practiced-list', 1440, 900);
  await capture('consolidation-practiced-list-dark', 390, 844, { colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });

  // 5. Spelling: start 3-word round, mistake abandon, answer ability -> capture answered list & summary mistakes
  await go('spelling');
  await page.getByRole('button', { name: '编辑每日拼写目标' }).click();
  await page.getByRole('spinbutton', { name: '每日拼写目标' }).fill('3');
  await page.getByRole('button', { name: '保存计划' }).click();
  await expect(page.getByText(/今日已完成 0 \/ 3 词/)).toBeVisible();
  await page.getByRole('button', { name: '开始练习', exact: true }).click();

  await page.getByRole('textbox', { name: '拼写答案' }).fill('wrong1');
  await page.getByRole('button', { name: '提交答案' }).click();
  await page.getByRole('button', { name: '继续下一题' }).click();

  await page.getByRole('textbox', { name: '拼写答案' }).fill('wrong2');
  await page.getByRole('button', { name: '提交答案' }).click();
  await page.getByRole('button', { name: '继续下一题' }).click();

  // Open answered list before finishing question 3
  await page.getByRole('button', { name: '已答' }).click();
  await expect(page.getByText(/已真实提交 2 次/)).toBeVisible();
  await capture('spelling-answered-list', 390, 844);
  await capture('spelling-answered-list', 1180, 820);
  await capture('spelling-answered-list-dark', 390, 844, { colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByLabel('本轮已答词表').getByRole('button', { name: '关闭' }).click();

  // Finish question 3 -> summary mistakes
  await page.getByRole('textbox', { name: '拼写答案' }).fill('academic');
  await page.getByRole('button', { name: '提交答案' }).click();
  await page.getByRole('button', { name: '查看总结' }).click();
  await expect(page.getByText(/本轮拼错 2 个单词/)).toBeVisible();
  await capture('spelling-summary-mistakes', 320, 568);
  await capture('spelling-summary-mistakes', 390, 844);
  await capture('spelling-summary-mistakes', 820, 1180);
  await capture('spelling-summary-mistakes', 1440, 900);
  await capture('spelling-summary-mistakes-dark', 390, 844, { colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });

  // Remove ability from wordbook to capture partial retryable mistakes state
  const summaryUrl = page.url();
  await go('books');
  await page.getByRole('button', { name: '选择' }).click();
  await page.getByRole('checkbox', { name: /ability/ }).check();
  await page.getByRole('button', { name: /移出/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: /移出/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.goto(summaryUrl);
  await expect(page.getByText(/当前可按中文释义拼写重练 1 个/)).toBeVisible();
  await capture('spelling-mistakes-partial-retry', 390, 844);

  // Switch active wordbook to capture unavailable retry state
  await go('books');
  await page.getByRole('button', { name: /切换浏览单词本|8B 合成核心词本/ }).first().click();
  await page.getByRole('dialog').getByText('8B 合成高频词本').click();
  await page.getByRole('button', { name: '设为当前学习本' }).click();
  await page.goto(summaryUrl);
  await expect(page.getByText(/当前学习词本已切换/)).toBeVisible();
  await capture('spelling-mistakes-book-changed', 390, 844);

  expect(errors, `Page errors: ${errors.join('; ')}`).toEqual([]);
  console.log('All 8B screenshots captured cleanly.');
} finally {
  await browser.close();
  server.httpServer.close();
}

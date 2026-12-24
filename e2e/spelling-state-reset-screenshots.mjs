// Run after npm run build. Captures production-build screenshots for Phase 5 Batch 8C-1 (Spelling State Reset).
import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { preview } from 'vite';

const folder = 'docs/screenshots/spelling-state-reset';
await mkdir(folder, { recursive: true });

const server = await preview({ preview: { host: '127.0.0.1', port: 4393, strictPort: true } });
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

  const fixedTime = new Date('2028-02-24T10:30:00');
  await page.clock.install({ time: fixedTime });

  const go = async (hash = '') => {
    await page.goto(base + hash);
    await page.evaluate(() => document.fonts.ready);
    await page.clock.fastForward(4_000);
    await page.waitForTimeout(180);
  };

  const capture = async (name, width, height, options = {}) => {
    await page.setViewportSize({ width, height });
    if (options.colorScheme) {
      await page.emulateMedia({ colorScheme: options.colorScheme });
    }
    if (!options.keepScroll) {
      await page.evaluate(() => window.scrollTo(0, 0));
    }
    await page.clock.fastForward(4_000);
    await page.waitForTimeout(180);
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

  // 2. Create 2 wordbooks with shared words
  await go('books');
  await page.getByRole('button', { name: /新建.*词本/ }).first().click();
  let createDialog = page.getByRole('dialog', { name: '新建单词本' });
  await createDialog.getByLabel('单词本名称').fill('8C-1 核心拼写词本');
  await createDialog.getByRole('button', { name: /创建/ }).click();
  await expect(createDialog).toHaveCount(0);

  await page.getByRole('button', { name: '导入单词' }).click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill('abandon, ability, academic, accept');
  await page.getByRole('button', { name: '开始导入' }).click();
  await expect(page.getByText('导入结果')).toBeVisible();

  await go('books');
  await page.getByRole('button', { name: /新建.*词本/ }).first().click();
  createDialog = page.getByRole('dialog', { name: '新建单词本' });
  await createDialog.getByLabel('单词本名称').fill('8C-1 考研高频共享本');
  await createDialog.getByRole('button', { name: /创建/ }).click();
  await expect(createDialog).toHaveCount(0);

  await page.getByRole('button', { name: '导入单词' }).click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill('abandon, ability');
  await page.getByRole('button', { name: '开始导入' }).click();
  await expect(page.getByText('导入结果')).toBeVisible();

  // 3. Complete spelling practice for abandon, ability, academic (leave accept unpracticed)
  await go('books');
  await page.getByRole('button', { name: /切换浏览单词本/ }).click();
  await page.getByRole('dialog', { name: '选择浏览单词本' }).getByRole('option', { name: /8C-1 核心拼写词本/ }).click();

  await go('spelling');
  await page.getByRole('button', { name: '编辑每日拼写目标' }).click();
  await page.getByRole('spinbutton', { name: '每日拼写目标' }).fill('3');
  await page.getByRole('button', { name: '保存计划' }).click();
  await expect(page.getByText(/今日已完成 0 \/ 3 词/)).toBeVisible();
  await page.getByRole('button', { name: '开始练习', exact: true }).click();

  await page.getByRole('textbox', { name: '拼写答案' }).fill('abandon');
  await page.getByRole('button', { name: '提交答案' }).click();
  await page.getByRole('button', { name: '继续下一题' }).click();

  await page.getByRole('textbox', { name: '拼写答案' }).fill('abillity');
  await page.getByRole('button', { name: '提交答案' }).click();
  await page.getByRole('button', { name: '继续下一题' }).click();

  await page.getByRole('textbox', { name: '拼写答案' }).fill('academic');
  await page.getByRole('button', { name: '提交答案' }).click();
  await page.getByRole('button', { name: '查看总结' }).click();
  await expect(page.getByRole('heading', { name: '拼写总结' })).toBeVisible();

  // 4. Capture Wordbook batch reset entry across viewports & dark mode
  await go('books');
  await page.getByRole('button', { name: '选择' }).click();
  await page.getByRole('checkbox', { name: /abandon/ }).check();
  await page.getByRole('checkbox', { name: /ability/ }).check();
  await page.getByRole('checkbox', { name: /accept/ }).check();
  await capture('batch-entry', 320, 568);
  await capture('batch-entry', 390, 844);
  await capture('batch-entry', 820, 1180);
  await capture('batch-entry', 1180, 820);
  await capture('batch-entry', 1440, 900);
  await capture('batch-entry-dark', 390, 844, { colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });

  // 5. Capture Multi-word batch confirmation + shared wordbook impact
  await page.getByRole('button', { name: '重置拼写' }).click();
  const batchDialog = page.getByRole('dialog', { name: '批量重置拼写状态' });
  await expect(batchDialog.getByText('确定重置这 2 个单词的拼写状态？')).toBeVisible();
  await capture('batch-shared-confirm', 320, 568);
  await capture('batch-shared-confirm', 390, 844);
  await capture('batch-shared-confirm', 820, 1180);
  await capture('batch-shared-confirm', 1180, 820);
  await capture('batch-shared-confirm', 1440, 900);
  await capture('batch-shared-confirm-dark', 390, 844, { colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });
  await batchDialog.getByRole('button', { name: '取消' }).click();

  // 6. Capture Zero valid targets (accept only)
  await page.getByRole('button', { name: '清空选择' }).click();
  await page.getByRole('checkbox', { name: /accept/ }).check();
  await page.getByRole('button', { name: '重置拼写' }).click();
  await expect(page.getByRole('dialog', { name: '批量重置拼写状态' }).getByText('所选单词无需重置拼写状态')).toBeVisible();
  await capture('no-target', 390, 844);
  await page.keyboard.press('Escape');

  // 7. Capture WordDetail entry & single-word confirmation
  await go('word/word%3Av1%3Aabandon');
  const spellingPanel = page.getByRole('region', { name: '拼写学习状态' });
  await expect(spellingPanel.getByRole('button', { name: '重置拼写状态' })).toBeVisible();
  await spellingPanel.scrollIntoViewIfNeeded();
  await capture('detail-entry', 390, 844, { keepScroll: true });
  await capture('detail-entry', 1180, 820, { keepScroll: true });
  await capture('detail-entry-dark', 390, 844, { keepScroll: true, colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });

  await spellingPanel.getByRole('button', { name: '重置拼写状态' }).click();
  const singleDialog = page.getByRole('dialog', { name: '重置拼写状态' });
  await expect(singleDialog.getByText('确定重置「abandon」的拼写状态？')).toBeVisible();
  await capture('single-confirm', 390, 844);
  await capture('single-confirm-dark', 390, 844, { colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });

  // 8. Simulate conflict re-confirmation (another tab practices abandon before confirm)
  const bgPage = await context.newPage();
  await bgPage.goto(base + 'books');
  await bgPage.getByRole('button', { name: '选择' }).click();
  await bgPage.getByRole('checkbox', { name: /abandon/ }).check();
  await bgPage.getByRole('button', { name: '拼写所选' }).click();
  await expect(bgPage.getByText(/可练习 1 词/)).toBeVisible();
  await bgPage.getByRole('button', { name: '开始练习', exact: true }).click();
  await bgPage.getByRole('textbox', { name: '拼写答案' }).fill('abandon');
  await bgPage.getByRole('button', { name: '提交答案' }).click();
  await bgPage.getByRole('button', { name: '查看总结' }).click();
  await bgPage.close();

  await singleDialog.getByRole('button', { name: '确认重置拼写状态' }).click();
  await expect(singleDialog.getByText(/已重新读取最新影响范围/)).toBeVisible();
  await capture('conflict-reconfirm', 390, 844);

  // Confirm reset -> capture after-reset unpracticed state with retained history
  await singleDialog.getByRole('button', { name: '确认重置拼写状态' }).click();
  await expect(singleDialog).toHaveCount(0);
  await expect(page.getByText(/未拼写.*仍保留 2 条历史拼写记录/)).toBeVisible();
  await spellingPanel.scrollIntoViewIfNeeded();
  await capture('after-reset-history', 390, 844, { keepScroll: true });
  await capture('after-reset-history-dark', 390, 844, { keepScroll: true, colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });

  // 9. Start active spelling session on academic -> capture active-session-blocked state
  await go('books');
  await page.getByRole('button', { name: '选择' }).click();
  await page.getByRole('checkbox', { name: /academic/ }).check();
  await page.getByRole('button', { name: '拼写所选' }).click();
  await expect(page.getByText(/可练习 1 词/)).toBeVisible();
  await page.getByRole('button', { name: '开始练习', exact: true }).click();
  await expect(page.getByText('根据中文释义拼写')).toBeVisible();

  await go('word/word%3Av1%3Aacademic');
  await page.getByRole('button', { name: '重置拼写状态' }).click();
  await expect(page.getByRole('dialog', { name: '重置拼写状态' }).getByText('存在进行中的拼写轮次，暂不能重置')).toBeVisible();
  await capture('active-session-blocked', 390, 844);
  await capture('active-session-blocked-dark', 390, 844, { colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.keyboard.press('Escape');

  // 10. Remove academic from origin book without advancing active session cursor -> capture NB-1 removed-member blocked state
  await go('books');
  await page.getByRole('button', { name: '选择' }).click();
  await page.getByRole('checkbox', { name: /academic/ }).check();
  await page.getByRole('button', { name: '移出' }).click();
  await page.getByRole('dialog', { name: /移出/ }).getByRole('button', { name: '移出' }).click();
  await expect(page.getByText('academic')).toHaveCount(0);

  await go('word/word%3Av1%3Aacademic');
  await page.getByRole('button', { name: '重置拼写状态' }).click();
  await expect(
    page.getByRole('dialog', { name: '重置拼写状态' }).getByText(/即使该单词已经移出原词本，也需要先处理该轮次/),
  ).toBeVisible();
  await capture('active-session-removed-member-blocked', 390, 844);
  await capture('active-session-removed-member-blocked-dark', 390, 844, { colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });

  expect(errors, `Unexpected page errors: ${errors.join('; ')}`).toEqual([]);
  console.log('ALL SPELLING STATE RESET SCREENSHOTS CAPTURED SUCCESSFULLY');
} finally {
  await browser.close();
  server.httpServer.close();
}

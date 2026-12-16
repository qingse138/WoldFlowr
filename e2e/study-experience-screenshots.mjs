// Run after npm run build. Captures real production-build screenshots for Phase 5 Batch 4 (Study Experience Refinement).
import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { preview } from 'vite';

const folder = 'docs/screenshots/study-experience-refinement';
await mkdir(folder, { recursive: true });

const server = await preview({ preview: { host: '127.0.0.1', port: 4387, strictPort: true } });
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
  await page.clock.setFixedTime(fixedTime);

  const go = async (hash = '') => {
    await page.goto(base + hash);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(200);
  };

  const capture = async (name, width, height) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(200);
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth, `Horizontal overflow on ${name} at ${width}x${height}`).toBeLessThanOrEqual(width);
    await page.screenshot({ path: `${folder}/${width}x${height}-${name}.png` });
    console.log(`${width}x${height}-${name}.png`);
  };

  // 1. Initialize offline dictionary once
  await go('settings?panel=about');
  await expect(page.getByText('可完整离线使用')).toBeVisible({ timeout: 120_000 });

  // 2. Create two wordbooks via real UI
  await go('books');
  await page.getByRole('button', { name: /新建.*词本/ }).first().click();
  const createDialog = page.getByRole('dialog', { name: '新建单词本' });
  await createDialog.getByLabel('单词本名称').fill('考研英语核心高频');
  await createDialog.getByRole('button', { name: /创建/ }).click();
  await expect(createDialog).toHaveCount(0);

  await page.getByRole('button', { name: '导入单词' }).click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill('abandon, ability, academic, achieve, adapt');
  await page.getByRole('button', { name: '开始导入' }).click();
  await expect(page.getByText('导入结果')).toBeVisible();

  await go('books');
  await page.getByRole('button', { name: /新建.*词本/ }).first().click();
  const createDialog2 = page.getByRole('dialog', { name: '新建单词本' });
  await createDialog2.getByLabel('单词本名称').fill('真题阅读生词本');
  await createDialog2.getByRole('button', { name: /创建/ }).click();
  await expect(createDialog2).toHaveCount(0);

  // Switch back to primary book
  await go('');
  await expect(page.getByRole('button', { name: '开始背词' })).toBeEnabled();

  // 3. Recall: start round, answer 2 words, then capture front, revealed, quick note, round list (390/1180/1440), dark mode
  await page.getByRole('button', { name: '开始背词' }).click();
  await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();
  await capture('recall-front', 320, 568);
  await capture('recall-front', 390, 844);

  await page.getByRole('button', { name: '显示释义' }).click();
  await expect(page.getByRole('button', { name: /^认识/ })).toBeVisible();
  await capture('recall-revealed', 390, 844);

  // Quick note sheet
  await page.getByRole('button', { name: '添加笔记' }).click();
  const noteDialog = page.getByRole('dialog', { name: /我的笔记/ });
  await noteDialog.getByLabel('笔记').fill('考研高频动词：放弃，抛弃');
  await noteDialog.getByLabel('我的例句（每行一句）').fill('Never abandon your goal.');
  await capture('recall-quick-note', 390, 844);
  await noteDialog.getByRole('button', { name: '保存笔记' }).click();
  await expect(noteDialog).toHaveCount(0);

  // Score abandon (Good) & ability (Good) -> now on academic
  await page.getByRole('button', { name: /^认识/ }).click();
  await expect(page.getByRole('heading', { name: 'ability' })).toBeVisible();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^认识/ }).click();
  await expect(page.getByRole('heading', { name: 'academic' })).toBeVisible();

  // Open round list on phone (drawer) and wide (side panel)
  await page.getByRole('button', { name: '词表' }).click();
  await expect(page.getByRole('dialog', { name: '本轮词表' })).toBeVisible();
  await expect(page.getByText(/放弃/)).toBeVisible();
  await capture('recall-round-list-drawer', 390, 844);

  await page.getByRole('button', { name: '关闭' }).click();
  await page.setViewportSize({ width: 1180, height: 820 });
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: '词表' }).click();
  await expect(page.getByRole('complementary', { name: '本轮词表' })).toBeVisible();
  await capture('recall-wide-round-list', 1180, 820);
  await capture('recall-wide-round-list', 1440, 900);

  // Dark mode capture on wide recall
  await page.emulateMedia({ colorScheme: 'dark' });
  await capture('recall-wide-dark', 1180, 820);
  await page.emulateMedia({ colorScheme: 'light' });

  // Finish remaining 3 words to reach RecallSummaryPage
  await page.getByRole('button', { name: '关闭' }).click();
  await page.getByRole('button', { name: /^认识/ }).click();
  await expect(page.getByRole('heading', { name: 'achieve' })).toBeVisible();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^认识/ }).click();
  await expect(page.getByRole('heading', { name: 'adapt' })).toBeVisible();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^熟练/ }).click();

  await expect(page.getByText('本轮学习完成')).toBeVisible();
  await capture('recall-summary', 390, 844);
  await capture('recall-summary', 820, 1180);

  // 4. Consolidation: selection page + round page + round list + summary
  await page.getByRole('button', { name: '今日巩固' }).click();
  await expect(page.getByRole('button', { name: '切换词本' })).toBeVisible();
  await capture('consolidation-home', 390, 844);

  await page.getByRole('button', { name: '开始练习' }).click();
  await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();
  await page.getByRole('button', { name: '词表' }).click();
  await capture('consolidation-wide-round', 1180, 820);
  await page.getByRole('button', { name: '关闭' }).click();

  // Complete 5 words in consolidation
  for (const w of ['abandon', 'ability', 'academic', 'achieve', 'adapt']) {
    await expect(page.getByRole('heading', { name: w })).toBeVisible();
    await page.getByRole('button', { name: '显示释义' }).click();
    await page.getByRole('button', { name: /^熟练/ }).click();
  }
  await expect(page.getByRole('heading', { name: '巩固练习总结' })).toBeVisible();
  await capture('consolidation-summary', 390, 844);

  // 5. Spelling: home (target=0), round question, feedback, summary
  await go('spelling');
  await expect(page.getByText('未设每日目标')).toBeVisible();
  await capture('spelling-home-zero-target', 390, 844);

  await page.getByRole('button', { name: '编辑每日拼写目标' }).click();
  const planDialog = page.getByRole('dialog', { name: '每日计划' });
  await planDialog.getByLabel('每日拼写目标').fill('2');
  await planDialog.getByRole('button', { name: '保存计划' }).click();
  await expect(planDialog).toHaveCount(0);

  await page.getByRole('button', { name: '开始练习' }).click();
  await expect(page.getByLabel('拼写答案')).toBeVisible();
  await capture('spelling-question', 390, 844);
  await capture('spelling-question', 820, 1180);
  await capture('spelling-question', 1440, 900);

  await page.getByLabel('拼写答案').fill('abandon');
  await page.getByRole('button', { name: '提交答案' }).click();
  await expect(page.getByRole('region', { name: '答案反馈' })).toBeVisible();
  await capture('spelling-feedback', 390, 844);
  await page.getByRole('button', { name: '继续下一题' }).click();

  await page.getByLabel('拼写答案').fill('abilty');
  await page.getByRole('button', { name: '提交答案' }).click();
  await expect(page.getByRole('region', { name: '答案反馈' })).toBeVisible();
  await page.getByRole('button', { name: '查看总结' }).click();
  await expect(page.getByRole('heading', { name: '拼写总结' })).toBeVisible();
  await capture('spelling-summary', 390, 844);

  await page.emulateMedia({ colorScheme: 'dark' });
  await capture('spelling-summary-dark', 390, 844);
  await page.emulateMedia({ colorScheme: 'light' });

  expect(errors).toEqual([]);
  console.log('All study experience screenshots captured with 0 page errors and 0 horizontal overflow.');
} finally {
  await browser.close();
  server.httpServer.close();
}

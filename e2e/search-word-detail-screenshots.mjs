// Run after npm run build. Captures real production-build screenshots for Phase 5 Batch 5 (Search & Word Detail Refinement).
import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { preview } from 'vite';

const folder = 'docs/screenshots/search-word-detail-refinement';
await mkdir(folder, { recursive: true });

const server = await preview({ preview: { host: '127.0.0.1', port: 4388, strictPort: true } });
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
    await page.waitForTimeout(220);
  };

  const capture = async (name, width, height, options = {}) => {
    await page.setViewportSize({ width, height });
    if (options.scrollToSelector) {
      await page.locator(options.scrollToSelector).scrollIntoViewIfNeeded();
    } else {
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

  // 1. Initialize offline dictionary
  await go('settings?panel=about');
  await expect(page.getByText('可完整离线使用')).toBeVisible({ timeout: 120_000 });

  // 2. Create two wordbooks and import words via real UI
  await go('books');
  await page.getByRole('button', { name: /新建.*词本/ }).first().click();
  let dialog = page.getByRole('dialog', { name: '新建单词本' });
  await dialog.getByLabel('单词本名称').fill('考研核心词本');
  await dialog.getByRole('button', { name: /创建/ }).click();
  await expect(dialog).toHaveCount(0);

  await page.getByRole('button', { name: '导入单词' }).click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill('abandon, ability, academic');
  await page.getByRole('button', { name: '开始导入' }).click();
  await expect(page.getByText('导入结果')).toBeVisible();

  await go('books');
  await page.getByRole('button', { name: /新建.*词本/ }).first().click();
  dialog = page.getByRole('dialog', { name: '新建单词本' });
  await dialog.getByLabel('单词本名称').fill('真题阅读拓展');
  await dialog.getByRole('button', { name: /创建/ }).click();
  await expect(dialog).toHaveCount(0);

  // 3. Perform 1 recall rating + 1 unhinted correct spelling on abandon so detail page shows real data
  await go('');
  await page.getByRole('button', { name: '开始背词' }).click();
  await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^熟练/ }).click();
  await expect(page.getByRole('heading', { name: 'ability' })).toBeVisible();

  await go('spelling');
  await page.getByRole('button', { name: '调整选项' }).click();
  await page.getByLabel('选词范围').selectOption('unpracticed');
  await page.getByRole('button', { name: '开始练习' }).click();
  await page.getByLabel('拼写答案').fill('abandon');
  await page.getByRole('button', { name: '提交答案' }).click();
  await expect(page.getByRole('heading', { name: /Good（无提示正确）/ })).toBeVisible();

  // Add personal note to abandon
  await go('word/word%3Av1%3Aabandon');
  await page.getByRole('button', { name: '添加笔记' }).click();
  await page.getByLabel('笔记', { exact: true }).fill('考研核心高频动词：放弃；抛弃；放任');
  await page.getByLabel('我的例句（每行一句）').fill('Never abandon your long-term plan.\nHe abandoned the project midway.');
  await page.getByRole('button', { name: '保存笔记' }).click();
  await expect(page.getByText('Never abandon your long-term plan.')).toBeVisible();

  // 4. SearchPage captures across 320, 390, 820, 1440 + dark mode
  await go('search?q=abandon');
  await expect(page.getByRole('region', { name: '完全匹配' })).toBeVisible();
  await capture('search-results', 320, 568);
  await capture('search-results', 390, 844);
  await capture('search-results', 820, 1180);
  await capture('search-results', 1440, 900);

  await page.emulateMedia({ colorScheme: 'dark' });
  await capture('search-results-dark', 390, 844);
  await page.emulateMedia({ colorScheme: 'light' });

  // 5. WordDetailPage captures: top layers + learning/spelling metrics & expanded spelling FSRS & history
  await go('word/word%3Av1%3Aabandon');
  await expect(page.getByRole('heading', { level: 1, name: 'abandon' })).toBeVisible();
  await expect(page.getByRole('region', { name: '拼写学习状态' })).toBeVisible();

  await capture('word-detail-top', 320, 568);
  await capture('word-detail-top', 390, 844);
  await capture('word-detail-top', 1440, 900);

  // Expand spelling FSRS to showcase complete spelling card metrics & history
  await page.getByRole('button', { name: '展开拼写 FSRS 参数' }).click();
  await expect(page.getByRole('region', { name: '拼写学习状态' }).getByText('稳定性 (Stability)')).toBeVisible();

  await capture('word-detail-spelling-history', 390, 844, {
    scrollToSelector: '[aria-label="学习记录"]',
  });
  await capture('word-detail-spelling-history', 820, 1180, {
    scrollToSelector: '[aria-label="学习记录"]',
  });
  await capture('word-detail-spelling-history', 1180, 820, {
    scrollToSelector: '[aria-label="学习记录"]',
  });
  await capture('word-detail-spelling-history', 1440, 900, {
    scrollToSelector: '[aria-label="学习记录"]',
  });

  await page.emulateMedia({ colorScheme: 'dark' });
  await capture('word-detail-dark', 390, 844);
  await capture('word-detail-spelling-dark', 1180, 820, {
    scrollToSelector: '[aria-label="学习记录"]',
  });
  await page.emulateMedia({ colorScheme: 'light' });

  // 6. WordDetail inside Wordbook split view (1180x820)
  await page.setViewportSize({ width: 1180, height: 820 });
  await go('books');
  await page.getByRole('button', { name: /^abandon/ }).first().click();
  await expect(page.getByRole('complementary', { name: '词条详情' })).toBeVisible();
  await capture('wordbook-split-detail', 1180, 820);

  // 7. CustomWordEditorPage with target wordbook picker & non-active selection
  await go('custom/new?word=pragmatism');
  await page.getByLabel('音标（选填）').fill("ˈpræɡmətɪzəm");
  await page.getByLabel('词性（选填）').fill('n.');
  await page.getByLabel('中文释义（选填）').fill('实用主义；务实态度');
  await page.getByRole('button', { name: '选择其他单词本…' }).click();
  await expect(page.getByRole('dialog', { name: '选择目标单词本' })).toBeVisible();
  await capture('custom-word-target-picker', 390, 844);

  await page.getByRole('dialog', { name: '选择目标单词本' }).getByRole('option', { name: /真题阅读拓展/ }).click();
  await expect(page.getByText('同时加入目标单词本「真题阅读拓展」')).toBeVisible();
  await capture('custom-word-other-target', 390, 844);
  await capture('custom-word-other-target', 1440, 900);

  await page.emulateMedia({ colorScheme: 'dark' });
  await capture('custom-word-other-target-dark', 390, 844);
  await page.emulateMedia({ colorScheme: 'light' });

  expect(errors).toEqual([]);
  console.log('All Batch 5 screenshots captured with 0 page errors and 0 horizontal overflow.');
} finally {
  await browser.close();
  server.httpServer.close();
}

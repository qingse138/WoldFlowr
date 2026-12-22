// Run after npm run build. Captures production-build screenshots for Phase 5 Batch 7 (Independent Data Export).
import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { preview } from 'vite';

const folder = 'docs/screenshots/independent-data-export';
await mkdir(folder, { recursive: true });

const server = await preview({ preview: { host: '127.0.0.1', port: 4390, strictPort: true } });
const browser = await chromium.launch();

try {
  const base = server.resolvedUrls.local[0] + '#/';
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: 'zh-CN',
    colorScheme: 'light',
    acceptDownloads: true,
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => false });
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(25_000);

  const fixedTime = new Date('2028-02-15T14:30:00');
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
    } else if (!options.keepScroll) {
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

  // 1. Initialize offline dictionary & synthetic test data via real UI
  await go('settings?panel=about');
  await expect(page.getByText('可完整离线使用')).toBeVisible({ timeout: 120_000 });

  await go('books');
  await page.getByRole('button', { name: /新建.*词本/ }).first().click();
  let createDialog = page.getByRole('dialog', { name: '新建单词本' });
  await createDialog.getByLabel('单词本名称').fill('考研核心合成词本');
  await createDialog.getByRole('button', { name: /创建/ }).click();
  await expect(createDialog).toHaveCount(0);

  await page.getByRole('button', { name: '导入单词' }).click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill('abandon, ability, academic, accept, access, account');
  await page.getByRole('button', { name: '开始导入' }).click();
  await expect(page.getByText('导入结果')).toBeVisible();

  // Add a personal note on abandon for privacy warning screenshot
  await go('word/word%3Av1%3Aabandon');
  await page.getByRole('button', { name: '添加笔记' }).click();
  await page.getByLabel('笔记', { exact: true }).fill('合成测试助记：a- + bandon 放弃');
  await page.getByRole('button', { name: '保存笔记' }).click();
  await expect(page.getByRole('button', { name: '删除笔记' })).toBeVisible();

  // Create an empty wordbook for empty-state export screenshot
  await go('books');
  await page.getByRole('button', { name: '新建单词本' }).click();
  createDialog = page.getByRole('dialog', { name: '新建单词本' });
  await createDialog.getByLabel('单词本名称').fill('空白测试词本');
  await createDialog.getByRole('button', { name: /创建/ }).click();
  await expect(createDialog).toHaveCount(0);

  // Create synthetic recall, spelling, and consolidation records
  await go('');
  await page.getByRole('button', { name: '开始背词' }).click();
  await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^熟练/ }).click();
  await expect(page.getByRole('heading', { name: 'ability' })).toBeVisible();

  await go('spelling');
  await page.getByRole('button', { name: '编辑每日拼写目标' }).click();
  await page.getByRole('spinbutton', { name: '每日拼写目标' }).fill('2');
  await page.getByRole('button', { name: '保存计划' }).click();
  await expect(page.getByText(/已完成 \d+ \/ 2 词/)).toBeVisible();
  await page.getByRole('button', { name: '开始练习', exact: true }).click();
  await page.getByRole('textbox', { name: '拼写答案' }).fill('abandon');
  await page.getByRole('button', { name: '提交答案', exact: true }).click();
  await expect(page.getByLabel('答案反馈')).toBeVisible();

  await go('consolidation');
  await page.getByRole('button', { name: '开始练习', exact: true }).click();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: '认识', exact: true }).click();
  await expect(page.getByText(/巩固完成|本轮总结|开始新一轮/)).toBeVisible();

  // 2. Wordbook export entry (management menu)
  await go('books');
  await page.getByRole('button', { name: '单词本更多操作' }).click();
  await expect(page.getByRole('button', { name: /导出单词本/ })).toBeVisible();
  await capture('wordbook-export-entry', 390, 844);

  // 3. Wordbook TXT export & preview
  await page.getByRole('button', { name: /导出单词本/ }).click();
  const wbDialog = page.getByRole('dialog', { name: '导出单词本' });
  await expect(wbDialog.getByLabel('TXT 导出预览')).toBeVisible();
  await capture('wordbook-txt-preview', 320, 568);
  await capture('wordbook-txt-preview', 390, 844);
  await capture('wordbook-txt-preview', 820, 1180);

  // 4. Wordbook CSV field selection & privacy reminder
  await wbDialog.getByRole('radio', { name: 'CSV 表格' }).click();
  await expect(wbDialog.getByRole('table', { name: 'CSV 导出预览' })).toBeVisible();
  await capture('wordbook-csv-fields', 390, 844);

  await wbDialog.getByRole('checkbox', { name: '个人笔记' }).check();
  const privacyMsg = wbDialog.getByText(/导出文件为本地明文/);
  await expect(privacyMsg).toBeVisible();
  await privacyMsg.scrollIntoViewIfNeeded();
  await capture('wordbook-csv-privacy-warning', 390, 844, { keepScroll: true });
  await capture('wordbook-csv-privacy-warning', 1180, 820, { keepScroll: true });

  // Generate CSV file -> delivery UI (mobile + wide + dark)
  await wbDialog.getByRole('button', { name: '生成 CSV 文件' }).click();
  await expect(wbDialog.getByRole('region', { name: '已生成的单词本导出文件' })).toBeVisible();
  await wbDialog.getByRole('region', { name: '已生成的单词本导出文件' }).scrollIntoViewIfNeeded();
  await capture('wordbook-file-delivery', 390, 844, { keepScroll: true });
  await capture('wordbook-file-delivery', 1440, 900, { keepScroll: true });

  await page.emulateMedia({ colorScheme: 'dark' });
  await capture('wordbook-export-dark', 390, 844, { keepScroll: true });
  await page.emulateMedia({ colorScheme: 'light' });

  // 5. Empty wordbook export state
  await wbDialog.getByRole('button', { name: '关闭' }).first().click();
  await page.getByRole('button', { name: /切换浏览单词本/ }).click();
  await page.getByRole('dialog', { name: '选择浏览单词本' }).getByRole('option', { name: /空白测试词本/ }).click();
  await page.getByRole('button', { name: '单词本更多操作' }).click();
  await page.getByRole('button', { name: /导出单词本/ }).click();
  await expect(page.getByRole('dialog', { name: '导出单词本' }).getByText(/暂无可导出的词条/)).toBeVisible();
  await capture('wordbook-empty-state', 390, 844);

  // 5B. Unresolved historical WordId warning & opt-in state (synthetic member not in dict/customWords)
  await page.getByRole('dialog', { name: '导出单词本' }).getByRole('button', { name: '关闭' }).first().click();
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('WordFlow');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction(['user3_wordbooks', 'user3_wordbookMembers'], 'readwrite');
    const books = await new Promise((resolve, reject) => {
      const req = tx.objectStore('user3_wordbooks').getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const target = books.find((b) => b.name === '考研核心合成词本');
    if (target) {
      tx.objectStore('user3_wordbookMembers').put({
        wordbookId: target.id,
        wordId: 'word:v1:syntheticMissingHistoricalEntry',
        position: 999,
      });
    }
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await page.getByRole('button', { name: /切换浏览单词本/ }).click();
  await page.getByRole('dialog', { name: '选择浏览单词本' }).getByRole('option', { name: /考研核心合成词本/ }).click();
  await page.getByRole('button', { name: '单词本更多操作' }).click();
  await page.getByRole('button', { name: /导出单词本/ }).click();
  await expect(page.getByRole('dialog', { name: '导出单词本' }).getByText(/无法解析 1 词/)).toBeVisible();
  await capture('wordbook-unresolved-warning', 390, 844);

  // 6. Learning records export in Settings (module + date range + CSV result + JSON result + error state)
  await go('settings?panel=export');
  const recRegion = page.getByRole('region', { name: '导出学习记录' });
  await expect(recRegion.getByRole('table', { name: '学习记录 CSV 预览' })).toBeVisible();
  await capture('records-export-options', 320, 568);
  await capture('records-export-options', 390, 844);
  await capture('records-export-options', 820, 1180);
  await capture('records-export-wide', 1180, 820);
  await capture('records-export-wide', 1440, 900);

  // Generate CSV result
  await recRegion.getByRole('button', { name: '生成 CSV 文件' }).click();
  const recResult = recRegion.getByRole('region', { name: '已生成的学习记录导出文件' });
  await expect(recResult).toBeVisible();
  await recResult.getByRole('button', { name: '下载导出文件' }).scrollIntoViewIfNeeded();
  await capture('records-csv-generated', 390, 844, { keepScroll: true });
  await capture('records-csv-generated', 1440, 900, { keepScroll: true });

  // Switch to JSON & generate JSON result
  await recRegion.getByRole('radio', { name: 'JSON 结构化记录' }).click();
  await expect(recRegion.getByLabel('学习记录 JSON 预览')).toBeVisible();
  await recRegion.getByRole('button', { name: '生成 JSON 文件' }).click();
  await expect(recRegion.getByRole('region', { name: '已生成的学习记录导出文件' })).toBeVisible();
  await capture('records-json-generated', 390, 844, { fullPage: true });

  // Dark mode (mobile + wide)
  await page.emulateMedia({ colorScheme: 'dark' });
  await capture('records-export-dark', 390, 844);
  await capture('records-export-wide-dark', 1440, 900);
  await page.emulateMedia({ colorScheme: 'light' });

  // Custom date error state
  await recRegion.getByRole('radio', { name: '自定义' }).click();
  await recRegion.getByLabel('开始日期').fill('2028-02-20');
  await recRegion.getByLabel('结束日期').fill('2028-02-10');
  await expect(recRegion.getByText('开始日期不能晚于结束日期。')).toBeVisible();
  await capture('records-date-error', 390, 844);

  // Statistics shortcut entry
  await go('statistics');
  await expect(page.getByRole('button', { name: /导出学习记录/ })).toBeVisible();
  await page.getByRole('button', { name: /导出学习记录/ }).scrollIntoViewIfNeeded();
  await capture('statistics-export-shortcut', 390, 844, { keepScroll: true });

  expect(errors, `Unexpected page errors: ${errors.join('; ')}`).toEqual([]);
  console.log('ALL_SCREENSHOTS_OK');
} finally {
  await browser.close();
  server.httpServer.close();
}

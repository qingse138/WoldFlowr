// Run after npm run build. Captures production-build screenshots for Phase 5 Batch 8 (8D-3a-Fix-1):
// Daily Default Plan Editor & Import Draft Leave-Page Guard across 5 viewports + dark mode.
import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { preview } from 'vite';

const folder = 'docs/screenshots/default-plan-import-guard';
await mkdir(folder, { recursive: true });

const server = await preview({ preview: { host: '127.0.0.1', port: 4391, strictPort: true } });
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

  await page.clock.setFixedTime(new Date('2028-02-29T14:00:00'));

  const go = async (hash = '') => {
    await page.goto(base + hash);
    await page.evaluate(() => document.fonts.ready);
  };

  const capture = async (name, width, height) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth, `Horizontal overflow on ${name} at ${width}x${height}`).toBeLessThanOrEqual(width);
    await page.screenshot({ path: `${folder}/${width}x${height}-${name}.png` });
    console.log(`${width}x${height}-${name}.png`);
  };

  // Initialize offline dictionary & create a wordbook via real UI
  await go('settings?panel=about');
  await expect(page.getByText('可完整离线使用')).toBeVisible({ timeout: 120_000 });

  await go('books');
  await page.getByRole('button', { name: '新建单词本' }).click();
  const createDlg = page.getByRole('dialog', { name: '新建单词本' });
  await createDlg.getByLabel('单词本名称').fill('考研核心高频');
  await createDlg.getByRole('button', { name: '创建单词本' }).click();
  await expect(createDlg).toHaveCount(0);
  // Advance fixed clock past toast auto-dismissal so no transient toast covers screenshots
  await page.clock.fastForward(4_000);
  await expect(page.getByRole('status').filter({ hasText: '已创建' })).toHaveCount(0);

  // 1. Settings page showing 今日计划 & 每日默认计划
  await go('settings');
  await expect(page.getByRole('button', { name: /每日默认计划/ })).toBeVisible();
  await capture('settings-entries', 390, 844);
  await capture('settings-entries', 1440, 900);

  // 2. Open DefaultDailyPlanEditor across all 5 viewports
  await page.getByRole('button', { name: /每日默认计划/ }).click();
  const defDlg = page.getByRole('dialog', { name: '每日默认计划' });
  await expect(defDlg).toBeVisible();
  await expect(defDlg.getByLabel('每日新词目标')).toHaveValue('20');
  for (const [w, h] of [
    [320, 568],
    [390, 844],
    [820, 1180],
    [1180, 820],
    [1440, 900],
  ]) {
    await capture('default-plan-editor', w, h);
  }

  // 3. Input error state
  await defDlg.getByLabel('每日新词目标').fill('-5');
  await defDlg.getByRole('button', { name: '保存默认计划' }).click();
  await expect(defDlg.getByText(/请先修正标红的输入项后再保存/)).toBeVisible();
  await capture('default-plan-error', 390, 844);

  // 4. Check "同时应用到今天" & save success state
  await defDlg.getByLabel('每日新词目标').fill('50');
  await defDlg.getByLabel('每日复习上限').fill('200');
  await defDlg.getByLabel('每日拼写目标').fill('30');
  await defDlg.getByLabel('同时应用到今天').check();
  await capture('default-plan-apply-today', 390, 844);
  await defDlg.getByRole('button', { name: '保存默认计划' }).click();
  await expect(defDlg.getByText(/已保存每日默认计划，并同步应用到今天/)).toBeVisible();
  await capture('default-plan-saved', 390, 844);

  // 5. Reset to system defaults state
  await defDlg.getByRole('button', { name: '恢复系统默认值' }).click();
  await expect(defDlg.getByText(/已恢复系统默认值（20 \/ 100 \/ 0）/)).toBeVisible();
  await capture('default-plan-reset', 390, 844);

  await page.keyboard.press('Escape');
  await expect(defDlg).toHaveCount(0);

  // 6. Import draft leave-page confirmation across 5 viewports + continue editing
  await go('books');
  await page.getByRole('button', { name: '导入单词' }).click();
  await expect(page.getByRole('radio', { name: '文件' })).toBeVisible();
  await page.getByRole('radio', { name: '文件' }).click();
  await page.getByLabel('选择导入文件').setInputFiles({
    name: 'kaoyan.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Word;Meaning\nabandon;放弃\nability;能力\n', 'utf8'),
  });
  await page.getByRole('radio', { name: '分号' }).click();
  await expect(page.getByText(/共 2 行数据 · 识别到 2 个单词/)).toBeVisible();

  await page.getByRole('button', { name: '返回' }).click();
  const guardDlg = page.getByRole('dialog', { name: '尚有未导入的内容' });
  await expect(guardDlg).toBeVisible();
  for (const [w, h] of [
    [320, 568],
    [390, 844],
    [820, 1180],
    [1180, 820],
    [1440, 900],
  ]) {
    await capture('import-leave-guard', w, h);
  }

  // Continue editing preserves CSV preview & controls
  await guardDlg.getByRole('button', { name: '继续编辑' }).click();
  await expect(guardDlg).toHaveCount(0);
  await expect(page.getByText('kaoyan.csv')).toBeVisible();
  await capture('import-continue-editing', 390, 844);

  // Leave cleanly to switch theme to dark
  await page.getByRole('button', { name: '返回' }).click();
  await guardDlg.getByRole('button', { name: '放弃并离开' }).click();
  await expect(guardDlg).toHaveCount(0);

  // 7. Dark mode screenshots (Default plan editor + Import leave guard)
  await go('settings?panel=appearance');
  await page.getByRole('radio', { name: '深色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await go('settings');
  await page.getByRole('button', { name: /每日默认计划/ }).click();
  await expect(defDlg).toBeVisible();
  await capture('dark-default-plan-editor', 390, 844);
  await capture('dark-default-plan-editor', 1440, 900);
  await page.keyboard.press('Escape');

  await go('books');
  await page.getByRole('button', { name: '导入单词' }).click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill('abandon ability academic');
  await page.getByRole('button', { name: '返回' }).click();
  await expect(guardDlg).toBeVisible();
  await capture('dark-import-leave-guard', 390, 844);
  await capture('dark-import-leave-guard', 1440, 900);

  expect(errors).toEqual([]);
  console.log('All screenshots captured cleanly with 0 page errors and 0 horizontal overflow.');
} finally {
  await browser.close();
  server.httpServer.close();
}

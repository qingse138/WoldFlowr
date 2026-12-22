// Run after npm run build. Captures real production-build screenshots for Phase 5 Batch 6 (Settings & Data Management Refinement).
import { chromium, expect } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';
import { preview } from 'vite';

const folder = 'docs/screenshots/settings-data-management-refinement';
await mkdir(folder, { recursive: true });

const server = await preview({ preview: { host: '127.0.0.1', port: 4389, strictPort: true } });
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
    Object.defineProperty(navigator, 'canShare', { value: () => false });
  });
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
  const createDialog = page.getByRole('dialog', { name: '新建单词本' });
  await createDialog.getByLabel('单词本名称').fill('合成测试词本');
  await createDialog.getByRole('button', { name: /创建/ }).click();
  await expect(createDialog).toHaveCount(0);

  await page.getByRole('button', { name: '导入单词' }).click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill('abandon, ability, academic');
  await page.getByRole('button', { name: '开始导入' }).click();
  await expect(page.getByText('导入结果')).toBeVisible();

  // One recall rating for synthetic backup records
  await go('');
  await page.getByRole('button', { name: '开始背词' }).click();
  await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^熟练/ }).click();
  await expect(page.getByRole('heading', { name: 'ability' })).toBeVisible();

  // 2. Settings Home (Mobile 320, 390, 820 + Wide split 1180, 1440 + Dark)
  await go('settings');
  await expect(page.getByRole('button', { name: /^学习规则/ })).toBeVisible();
  await capture('settings-home', 320, 568);
  await capture('settings-home', 390, 844);
  await capture('settings-home', 820, 1180);
  await capture('settings-wide-split', 1180, 820);
  await capture('settings-wide-split', 1440, 900);

  await page.emulateMedia({ colorScheme: 'dark' });
  await capture('settings-home-dark', 390, 844);
  await capture('settings-wide-split-dark', 1440, 900);
  await page.emulateMedia({ colorScheme: 'light' });

  // 3. Learning Rules (mobile + wide)
  await go('settings?panel=rules');
  await expect(page.getByRole('region', { name: '学习规则' })).toBeVisible();
  await capture('settings-rules', 390, 844);

  // 4. Sound & Appearance
  await go('settings?panel=sound');
  await expect(page.getByRole('region', { name: '发音设置' })).toBeVisible();
  await capture('settings-sound', 390, 844);

  await go('settings?panel=appearance');
  await expect(page.getByRole('region', { name: '外观设置' })).toBeVisible();
  await capture('settings-appearance', 390, 844);

  // 5. Backup summary, export, restore preview (13 tables), protection backup, final dangerous confirm
  await go('settings?panel=backup');
  const backupRegion = page.getByRole('region', { name: '数据备份与恢复' });
  await expect(backupRegion).toBeVisible();
  await capture('backup-summary', 390, 844);
  await capture('backup-summary', 1440, 900);

  // Export full backup
  await page.setViewportSize({ width: 390, height: 844 });
  await backupRegion.getByRole('button', { name: '完整备份', exact: true }).click();
  await expect(backupRegion.getByRole('button', { name: '保存备份文件' })).toBeVisible();
  await capture('backup-export', 390, 844, { fullPage: true });

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    backupRegion.getByRole('button', { name: '保存备份文件' }).click(),
  ]);
  const backupBuffer = await readFile(await download.path());
  await backupRegion.getByRole('button', { name: '我已保存完整备份' }).click();
  await expect(backupRegion.getByText(/^上次备份：.*（已确认保存）$/)).toBeVisible();

  // Load backup file -> preview with 13-table breakdown
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    backupRegion.getByRole('button', { name: '选择备份文件恢复' }).click(),
  ]);
  await chooser.setFiles({
    name: 'wordflow-synthetic-backup.json',
    mimeType: 'application/json',
    buffer: backupBuffer,
  });
  await expect(backupRegion.getByText('恢复预览')).toBeVisible();
  await expect(backupRegion.getByText('各逻辑表数据数量（共 13 张表）')).toBeVisible();
  await capture('restore-preview', 390, 844, { fullPage: true });
  await capture('restore-preview', 1180, 820, { fullPage: true });

  // Generate protection backup
  await page.setViewportSize({ width: 390, height: 844 });
  await backupRegion.getByRole('button', { name: '生成恢复前保护备份' }).click();
  await expect(backupRegion.getByRole('button', { name: '保存备份文件' })).toBeVisible();
  await capture('restore-protection', 390, 844, { scrollToSelector: 'button:has-text("保存备份文件")' });

  // Deliver protection backup -> open final danger confirmation dialog
  await Promise.all([
    page.waitForEvent('download'),
    backupRegion.getByRole('button', { name: '保存备份文件' }).click(),
  ]);
  await backupRegion.getByRole('button', { name: '我已保存保护备份' }).click();
  await expect(page.getByRole('dialog', { name: '确认全量替换当前数据' })).toBeVisible();
  await capture('restore-final-confirm', 390, 844, { keepScroll: true });

  await page.emulateMedia({ colorScheme: 'dark' });
  await capture('restore-final-confirm-dark', 390, 844, { keepScroll: true });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByRole('dialog', { name: '确认全量替换当前数据' }).getByRole('button', { name: '取消' }).click();

  // 6. Offline Dictionary
  await go('settings?panel=dictionary');
  await expect(page.getByRole('region', { name: '离线词典' })).toBeVisible();
  await capture('settings-dictionary', 390, 844, { fullPage: true });
  await capture('settings-dictionary', 1440, 900);

  // 7. About WordFlow, Software Update & Structured Diagnostics
  await go('settings?panel=about');
  const aboutRegion = page.getByRole('region', { name: '关于 WordFlow' });
  await expect(aboutRegion).toBeVisible();
  await capture('settings-about-update', 390, 844, { fullPage: true });
  await capture('settings-about-update', 1440, 900);

  // Expand structured plain-text diagnostics
  await aboutRegion.getByRole('button', { name: '查看纯文本诊断内容' }).click();
  await expect(aboutRegion.getByLabel('结构化纯文本诊断信息')).toBeVisible();
  await capture('settings-diagnostics', 390, 844, {
    scrollToSelector: 'textarea[aria-label="结构化纯文本诊断信息"]',
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await capture('settings-diagnostics-dark', 390, 844, {
    scrollToSelector: 'textarea[aria-label="结构化纯文本诊断信息"]',
  });
  await page.emulateMedia({ colorScheme: 'light' });

  expect(errors).toEqual([]);
  console.log('All Batch 6 screenshots captured with 0 page errors and 0 horizontal overflow.');
} finally {
  await browser.close();
  server.httpServer.close();
}

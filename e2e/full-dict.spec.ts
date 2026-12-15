import { expect, test } from '@playwright/test';
import { screenshotPath } from './screenshots';

test('真实全量 38,243 词 ECDICT 导入与模糊查词验证（Edge）', async ({ page }, testInfo) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto('');

  // Capture mid-import progress if still running
  const importingTitle = page.getByText('正在准备离线词典');
  const readyTitle = page.getByText(/离线词典可用.*38,243 词条/);
  await expect(importingTitle.or(readyTitle).first()).toBeVisible();
  if (await importingTitle.isVisible()) {
    await page.screenshot({ path: screenshotPath(testInfo, 'edge-full-dict-progress.png') });
  }

  // Wait up to 120s for full 38,243 dictionary import
  await page.goto('#/settings?panel=dictionary');
  await expect(readyTitle).toBeVisible({ timeout: 120_000 });
  await page.goto('#/');

  await page.getByRole('button', { name: /查单词/ }).click();
  await page.getByLabel('查词输入框').fill('dictinoary');
  await expect(page.getByText('拼写相近')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('dictionary').first()).toBeVisible({ timeout: 20_000 });

  expect(pageErrors).toEqual([]);
});

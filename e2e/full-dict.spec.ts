import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const SCREENSHOT_DIR = join(process.cwd(), 'docs', 'screenshots', 'phase1-ui');
mkdirSync(SCREENSHOT_DIR, { recursive: true });

test('真实全量 38,243 词 ECDICT 导入与模糊查词验证（Edge）', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto('');

  // Capture mid-import progress if still running
  const importingTitle = page.getByText('正在准备离线词典');
  try {
    await importingTitle.waitFor({ state: 'visible', timeout: 5_000 });
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'edge-full-dict-progress.png') });
  } catch {
    // Fast machines may finish before screenshot
  }

  // Wait up to 120s for full 38,243 dictionary import
  await expect(page.getByText(/离线词典可用.*38,243 词条/)).toBeVisible({ timeout: 120_000 });

  await page.getByRole('button', { name: /查单词/ }).click();
  await page.getByLabel('查词输入框').fill('dictinoary');
  await expect(page.getByText('拼写相近')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('dictionary').first()).toBeVisible({ timeout: 20_000 });

  expect(pageErrors).toEqual([]);
});

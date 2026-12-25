// Run after npm run build. Captures production-build screenshots for Phase 5 Batch 8C-2b.
import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { preview } from 'vite';

const folder = 'docs/screenshots/session-abandon-ui';
await mkdir(folder, { recursive: true });

const server = await preview({ preview: { host: '127.0.0.1', port: 4394, strictPort: true } });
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

  // 2. Create 3 wordbooks: primary, secondary (non-active), and one to delete for abnormal breakpoint
  const createAndImport = async (bookName, words) => {
    await go('books');
    await page.getByRole('button', { name: /新建.*词本/ }).first().click();
    const dlg = page.getByRole('dialog', { name: '新建单词本' });
    await dlg.getByLabel('单词本名称').fill(bookName);
    await dlg.getByRole('button', { name: /创建/ }).click();
    await expect(dlg).toHaveCount(0);
    await page.getByRole('button', { name: '导入单词' }).click();
    await page.getByRole('radio', { name: '批量粘贴' }).click();
    await page.getByLabel('粘贴单词列表').fill(words);
    await page.getByRole('button', { name: '开始导入' }).click();
    await expect(page.getByText('导入结果')).toBeVisible();
  };

  await createAndImport('8C-2b 考研高频核心词本', 'abandon, ability, academic, accept');
  await createAndImport('8C-2b 真题精读副词本', 'abandon, ability');
  await createAndImport('8C-2b 临时待删词本', 'abandon');

  // Switch to temporary book, set active, and start spelling session
  await go('books');
  await page.getByRole('button', { name: /切换浏览单词本/ }).click();
  await page.getByRole('dialog', { name: '选择浏览单词本' }).getByRole('option', { name: /8C-2b 临时待删词本/ }).click();
  await page.getByRole('button', { name: '设为当前学习本' }).click();
  await page.getByRole('button', { name: '选择' }).click();
  await page.getByRole('checkbox', { name: /abandon/ }).check();
  await page.getByRole('button', { name: '拼写所选' }).click();
  await expect(page.getByText(/可练习 1 词/)).toBeVisible();
  await page.getByRole('button', { name: '开始练习', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '拼写答案' })).toBeVisible();

  // Delete temporary book -> leaves a book-deleted residual spelling session!
  await go('books');
  await page.getByRole('button', { name: /更多操作/ }).click();
  await page.getByRole('button', { name: '删除单词本' }).click();
  const delConfirm = page.getByRole('dialog', { name: /删除「8C-2b 临时待删词本」/ });
  await delConfirm.getByRole('button', { name: '删除单词本' }).click();
  await expect(delConfirm).toHaveCount(0);

  // Switch to secondary book & create an active non-current spelling session
  await go('books');
  await page.getByRole('button', { name: /切换浏览单词本/ }).click();
  await page.getByRole('dialog', { name: '选择浏览单词本' }).getByRole('option', { name: /8C-2b 真题精读副词本/ }).click();
  await page.getByRole('button', { name: '设为当前学习本' }).click();
  await page.getByRole('button', { name: '选择' }).click();
  await page.getByRole('checkbox', { name: /abandon/ }).check();
  await page.getByRole('checkbox', { name: /ability/ }).check();
  await page.getByRole('button', { name: '拼写所选' }).click();
  await page.getByRole('button', { name: '开始练习', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '拼写答案' })).toBeVisible();

  // Switch back to primary book
  await go('books');
  await page.getByRole('button', { name: /切换浏览单词本/ }).click();
  await page.getByRole('dialog', { name: '选择浏览单词本' }).getByRole('option', { name: /8C-2b 考研高频核心词本/ }).click();
  await page.getByRole('button', { name: '设为当前学习本' }).click();

  // Complete a 2-word recall session for consolidation candidates
  await go('');
  await page.getByRole('button', { name: '开始背词' }).click();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^认识/ }).click();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^认识/ }).click();

  // Start consolidation session, rate abandon Again -> repeating pending!
  await go('consolidation');
  await page.getByRole('button', { name: '开始练习' }).click();
  await expect(page).toHaveURL(/#\/consolidation\/.+/);
  const csSessionId = decodeURIComponent(page.url().split('/consolidation/')[1] ?? '');
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^不认识/ }).click();
  await expect(page.getByRole('heading', { name: 'ability' })).toBeVisible();

  // Create active spelling session in primary book: score abandon WRONG (Again) + ability RIGHT (Good), pause on academic
  await go('books');
  await page.getByRole('button', { name: '选择' }).click();
  await page.getByRole('checkbox', { name: /abandon/ }).check();
  await page.getByRole('checkbox', { name: /ability/ }).check();
  await page.getByRole('checkbox', { name: /academic/ }).check();
  await page.getByRole('button', { name: '拼写所选' }).click();
  await page.getByRole('button', { name: '开始练习', exact: true }).click();
  await expect(page).toHaveURL(/#\/spelling\/.+/);
  const spSessionId = decodeURIComponent(page.url().split('/spelling/')[1] ?? '');
  await page.getByRole('textbox', { name: '拼写答案' }).fill('abandn');
  await page.getByRole('button', { name: '提交答案' }).click();
  await page.getByRole('button', { name: '继续下一题' }).click();
  await page.getByRole('textbox', { name: '拼写答案' }).fill('ability');
  await page.getByRole('button', { name: '提交答案' }).click();
  await page.getByRole('button', { name: '继续下一题' }).click();
  await expect(page.getByText('3 / 3 题')).toBeVisible();

  // 3. Capture Spelling Unfinished Management across 5 viewports + dark mode (includes active + non-active + deleted book!)
  await go('spelling');
  await page.getByRole('button', { name: '管理未完成练习' }).click();
  const spManage = page.getByRole('dialog', { name: '管理未完成拼写练习' });
  await expect(spManage.getByText('共 3 轮未完成练习')).toBeVisible();
  await capture('spelling-management', 320, 568);
  await capture('spelling-management', 390, 844);
  await capture('spelling-management', 820, 1180);
  await capture('spelling-management', 1180, 820);
  await capture('spelling-management', 1440, 900);
  await capture('spelling-management-dark', 390, 844, { colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });

  // 4. Capture Dangerous Abandon Confirmation across 5 viewports + dark mode (also verify Cancel focused & button >= 44px)
  await spManage.getByRole('button', { name: '放弃此轮' }).first().click();
  const spConfirm = page.getByRole('dialog', { name: '放弃这轮拼写练习？' });
  const confirmBtn = spConfirm.getByRole('button', { name: '确认放弃' });
  await expect(confirmBtn).toBeEnabled();
  await expect(spConfirm.getByRole('button', { name: '取消' })).toBeFocused();
  const confirmBox = await confirmBtn.boundingBox();
  expect(confirmBox?.height ?? 0).toBeGreaterThanOrEqual(44);

  await capture('abandon-confirm', 320, 568);
  await capture('abandon-confirm', 390, 844);
  await capture('abandon-confirm', 820, 1180);
  await capture('abandon-confirm', 1180, 820);
  await capture('abandon-confirm', 1440, 900);
  await capture('abandon-confirm-dark', 390, 844, { colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });

  // 5. Capture Conflict Notice (preview-changed) by requesting a hint on a background tab before confirm!
  const bgPage = await context.newPage();
  await bgPage.goto(base + `spelling/${encodeURIComponent(spSessionId)}`);
  await bgPage.getByRole('button', { name: '首字母', exact: true }).click();
  await expect(bgPage.getByText(/首字母：a/)).toBeVisible();
  await bgPage.close();

  // Clicking confirm with stale preview triggers server-side preview-changed rejection & re-verification!
  await confirmBtn.click();
  await expect(spConfirm.getByText(/旧确认已失效|已重新核对最新信息/)).toBeVisible();
  await capture('abandon-conflict', 390, 844);

  // Confirm abandon so we can capture Abandoned Spelling + Mistake Retry view!
  await expect(spConfirm.getByRole('button', { name: '确认放弃' })).toBeEnabled();
  await spConfirm.getByRole('button', { name: '确认放弃' }).click();
  await expect(spConfirm).toHaveCount(0);

  // 6. Capture Abandoned Spelling History & Mistake Retry
  await go(`spelling/${encodeURIComponent(spSessionId)}`);
  await expect(page.getByRole('heading', { name: '本轮拼写已放弃' })).toBeVisible();
  await expect(page.getByRole('button', { name: '重练本轮错词（1 词）' })).toBeVisible();
  await capture('abandoned-spelling-history', 320, 568);
  await capture('abandoned-spelling-history', 390, 844);
  await capture('abandoned-spelling-history', 1440, 900);
  await capture('abandoned-spelling-history-dark', 390, 844, { colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });

  // 7. Capture Consolidation Management (with repeating pending) & Abandoned Consolidation History
  await go('consolidation');
  await page.getByRole('button', { name: '管理未完成练习' }).click();
  const csManage = page.getByRole('dialog', { name: '管理未完成今日巩固' });
  await expect(csManage.getByText(/重复待办 1 词/)).toBeVisible();
  await capture('consolidation-management', 390, 844);
  await capture('consolidation-management', 1180, 820);
  await capture('consolidation-management-dark', 390, 844, { colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });

  await csManage.getByRole('button', { name: '放弃此轮' }).click();
  const csConfirm = page.getByRole('dialog', { name: '放弃这轮今日巩固？' });
  await csConfirm.getByRole('button', { name: '确认放弃' }).click();
  await expect(csConfirm).toHaveCount(0);

  await go(`consolidation/${encodeURIComponent(csSessionId)}`);
  await expect(page.getByRole('heading', { name: '本轮巩固已放弃' })).toBeVisible();
  await expect(page.getByText('abandon')).toBeVisible();
  await capture('abandoned-consolidation-history', 390, 844);
  await capture('abandoned-consolidation-history-dark', 390, 844, { colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });

  // 8. Capture 8C-1 Spelling Reset Blocked Linkage & Nested Modal (WordDetail -> SpellingResetSheet -> AbandonSessionSheet)
  // Notice abandon is still blocked by the active session in 8C-2b 真题精读副词本!
  await go('word/word%3Av1%3Aabandon');
  await page.getByRole('button', { name: '重置拼写状态' }).click();
  const resetDialog = page.getByRole('dialog', { name: '重置拼写状态' });
  await expect(resetDialog.getByText('存在进行中的拼写轮次，暂不能重置')).toBeVisible();
  await expect(resetDialog.getByRole('button', { name: /放弃此轮/ })).toBeVisible();
  await capture('reset-blocked-linkage', 390, 844);
  await capture('reset-blocked-linkage', 1180, 820);
  await capture('reset-blocked-linkage-dark', 390, 844, { colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });

  // Nested modal: open AbandonSessionSheet on top of SpellingResetSheet
  await resetDialog.getByRole('button', { name: /放弃此轮/ }).click();
  await expect(page.getByRole('dialog', { name: '放弃这轮拼写练习？' }).getByRole('button', { name: '确认放弃' })).toBeEnabled();
  await capture('nested-modal-reset-abandon', 390, 844);
  await capture('nested-modal-reset-abandon', 1180, 820);

  expect(errors, `Unexpected page errors: ${errors.join('; ')}`).toEqual([]);
  console.log('ALL 8C-2B SESSION ABANDON UI SCREENSHOTS CAPTURED SUCCESSFULLY');
} finally {
  await browser.close();
  server.httpServer.close();
}

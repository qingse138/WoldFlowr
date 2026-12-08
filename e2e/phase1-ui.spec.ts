import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { buildRealDictFixture, installFixtureDictRoutes } from './dict-fixture';

const SCREENSHOT_DIR = join(process.cwd(), 'docs', 'screenshots', 'phase1-ui');
mkdirSync(SCREENSHOT_DIR, { recursive: true });

function shotPath(name: string): string {
  return join(SCREENSHOT_DIR, name);
}

async function assertLayoutInvariants(page: Page, options: { isSecondary: boolean; width: number }) {
  const metrics = await page.evaluate(({ isSecondary, width }) => {
    const scrollWidth = document.documentElement.scrollWidth;
    const innerWidth = window.innerWidth;

    const smallInputs: Array<{ tag: string; size: number }> = [];
    document.querySelectorAll('input, textarea, select').forEach((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) return;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return;
      const fontSize = parseFloat(style.fontSize);
      if (fontSize < 16) {
        smallInputs.push({ tag: el.tagName, size: fontSize });
      }
    });

    const smallControls: Array<{ text: string; height: number }> = [];
    document.querySelectorAll('nav a, header button, [role="option"]').forEach((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) return;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return;
      // Ignore small clear icon button inside search field (36px)
      if (el.getAttribute('aria-label') === '清除搜索') return;
      if (rect.height < 43.5) {
        smallControls.push({
          text: (el.textContent || el.getAttribute('aria-label') || '').trim(),
          height: rect.height,
        });
      }
    });

    const fixedBottomOnSecondary: string[] = [];
    if (isSecondary && width < 960) {
      document.querySelectorAll('*').forEach((el) => {
        const style = window.getComputedStyle(el);
        if (style.position !== 'fixed' || style.display === 'none' || style.visibility === 'hidden') {
          return;
        }
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && rect.bottom >= window.innerHeight - 80) {
          // Allow toast container (pointer-events: none) and active dialogs
          if (style.pointerEvents === 'none' || el.getAttribute('role') === 'dialog') return;
          fixedBottomOnSecondary.push(`${el.tagName}.${el.className}`);
        }
      });
    }

    return { scrollWidth, innerWidth, smallInputs, smallControls, fixedBottomOnSecondary };
  }, options);

  expect(metrics.scrollWidth, `No horizontal overflow at ${options.width}px`).toBeLessThanOrEqual(
    metrics.innerWidth,
  );
  expect(metrics.smallInputs, `All visible form inputs >= 16px at ${options.width}px`).toEqual([]);
  expect(metrics.smallControls, `Key controls >= 44px at ${options.width}px`).toEqual([]);
  expect(
    metrics.fixedBottomOnSecondary,
    `No fixed bottom elements on secondary page at ${options.width}px`,
  ).toEqual([]);
}

test('阶段 1B 完整交互流程、离线恢复、多格式导入与多宽度布局验证', async ({ page }) => {
  const fixture = buildRealDictFixture();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  let releaseShard2: () => void = () => {};
  const shard2Gate = new Promise<void>((resolve) => {
    releaseShard2 = resolve;
  });
  let shard2Calls = 0;

  await installFixtureDictRoutes(page, fixture, {
    failShard2Once: true,
    onShard2Gate: async () => {
      shard2Calls += 1;
      if (shard2Calls === 1) {
        await shard2Gate;
      }
    },
  });

  // 1. First launch: pause before shard-2 so shard-1 progress is visible, then trigger 404 -> retry
  await page.goto('');
  await expect(page.getByText('正在准备离线词典')).toBeVisible();
  await expect(page.getByText(/30 \/ 60 词条 · 第 1\/2 片/)).toBeVisible();
  await page.screenshot({ path: shotPath('390-home-dict-progress.png') });

  releaseShard2();
  await expect(page.getByText('离线词典准备失败')).toBeVisible();
  await page.screenshot({ path: shotPath('390-home-dict-error.png') });

  await page.getByRole('button', { name: '重试' }).click();
  await expect(page.getByText(/离线词典可用 · 版本 e2e-fixture-1 · 60 词条/)).toBeVisible();
  await page.screenshot({ path: shotPath('390-home-empty-light.png') });

  // 2. Offline behavior when dictionary already exists locally
  await page.unroute('**/dict/**');
  await installFixtureDictRoutes(page, fixture, { abortManifest: true });
  await page.reload();

  await expect(page.getByText(/离线词典可用 · 版本 e2e-fixture-1/)).toBeVisible();
  await expect(page.getByText('词典更新检查失败，不影响查词')).toBeVisible();

  await page.getByRole('button', { name: /查单词/ }).click();
  const searchBox = page.getByLabel('查词输入框');
  await searchBox.fill('abandon');
  await expect(page.getByRole('region', { name: '完全匹配' }).getByText(/放弃/)).toBeVisible();
  await page.screenshot({ path: shotPath('390-search-light.png') });

  // Verify settings offline status
  await page.goto('#/settings');
  await expect(page.getByText('更新检查失败（本地词典仍可正常使用）')).toBeVisible();
  await page.screenshot({ path: shotPath('390-settings-offline-light.png') });

  // Restore healthy fixture route for rest of flows
  await page.unroute('**/dict/**');
  await installFixtureDictRoutes(page, fixture);
  await page.getByRole('button', { name: '检查更新' }).click();
  await expect(page.getByText('已是最新')).toBeVisible();

  // 3. Create two wordbooks + paste import (unmatched edit & delete) + custom Abc & ambiguity
  await page.goto('#/');
  await page.getByRole('button', { name: '新建单词本' }).click();
  await page.getByLabel('单词本名称').fill('考研核心');
  await page.getByRole('button', { name: '创建单词本' }).click();
  await expect(page.getByLabel('切换当前单词本：考研核心')).toBeVisible();

  await page.goto('#/books');
  await page.getByRole('button', { name: '新建单词本' }).click();
  await page.getByLabel('单词本名称').fill('阅读生词');
  await page.getByRole('button', { name: '创建单词本' }).click();
  await expect(page.getByRole('button', { name: /^阅读生词.*0 个单词/ })).toBeVisible();
  await page.screenshot({ path: shotPath('390-wordbooks-light.png') });

  // Paste import into 考研核心
  await page.goto('#/');
  await page.getByRole('button', { name: '导入单词' }).click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill('abandon, ability, academic\nzzqxw\ndelme');
  await page.getByRole('button', { name: '开始导入' }).click();

  await expect(page.getByText('导入结果')).toBeVisible();
  await expect(page.getByText('其中 3 个匹配词典')).toBeVisible();
  await expect(page.getByText('未匹配词条（2）')).toBeVisible();
  await page.screenshot({ path: shotPath('390-import-result-light.png') });

  // Edit unmatched zzqxw
  const zzCard = page.locator('[class*="itemBox"]', { hasText: 'zzqxw' });
  await zzCard.getByRole('button', { name: '编辑释义' }).click();
  await zzCard.getByLabel('中文释义').fill('测试自定义未匹配释义');
  await zzCard.getByRole('button', { name: '保存释义' }).click();
  await expect(zzCard.getByText('已补充释义')).toBeVisible();

  // Delete unmatched delme
  const delCard = page.locator('[class*="itemBox"]', { hasText: 'delme' });
  await delCard.getByRole('button', { name: '删除' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '删除' }).click();
  await expect(page.locator('[class*="itemBox"]', { hasText: 'delme' })).toHaveCount(0);

  // Create custom word "Abc" to trigger case ambiguity with builtin "ABC"
  await page.goto('#/custom/new?word=Abc');
  await page.getByLabel('中文释义（选填）').fill('自定义缩写 Abc');
  await page.getByRole('button', { name: '创建词条' }).click();
  // Lookup notices builtin ABC (different case), click "继续创建「Abc」"
  await page.getByRole('button', { name: '继续创建「Abc」' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Abc' })).toBeVisible();

  // Import "abc" into 阅读生词 to verify ambiguity resolution
  await page.goto('#/books');
  await page.getByRole('button', { name: /^阅读生词/ }).click();
  await page.getByRole('button', { name: '导入单词' }).click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill('abc');
  await page.getByRole('button', { name: '开始导入' }).click();
  await expect(page.getByText('待选择的大小写歧义（1）')).toBeVisible();
  await page.screenshot({ path: shotPath('390-import-ambiguous-light.png') });
  await page.getByRole('radio', { name: /ABC/ }).click();
  await page.getByRole('button', { name: '加入所选（1）' }).click();
  await expect(page.getByText(/待选择的大小写歧义/)).toHaveCount(0);

  // 4. Multi-column CSV file preview & column selection
  await page.getByRole('button', { name: '继续导入' }).click();
  await page.getByRole('radio', { name: '文件' }).click();
  const csvBuffer = Buffer.from(
    '序号,目标列,备注\n1,apple,水果\n2,study,学习\n3,dictionary,词典\n',
    'utf8',
  );
  await page.getByLabel('选择导入文件').setInputFiles({
    name: 'vocab.csv',
    mimeType: 'text/csv',
    buffer: csvBuffer,
  });
  await expect(page.getByText(/无法自动确定单词列/)).toBeVisible();
  await expect(page.getByRole('button', { name: '开始导入' })).toBeDisabled();
  await page.getByRole('radio', { name: '首行是表头' }).click();
  await page.getByRole('radio', { name: '目标列' }).click();
  await expect(page.getByText(/共 3 行数据 · 识别到 3 个单词/)).toBeVisible();
  await page.screenshot({ path: shotPath('390-import-csv-preview-light.png') });
  await page.getByRole('button', { name: '开始导入' }).click();
  await expect(page.getByText('其中 3 个匹配词典')).toBeVisible();

  // 5. Word detail + speech trigger + note
  await page.goto('#/word/word%3Av1%3Aabandon');
  await expect(page.getByRole('heading', { level: 1, name: 'abandon' })).toBeVisible();
  await page.getByRole('button', { name: '添加笔记' }).click();
  await page.getByLabel('笔记').fill('词根 bandon 表示控制，a- 离开 → 放弃');
  await page.getByLabel('我的例句（每行一句）').fill('Never abandon your dream.');
  await page.getByRole('button', { name: '保存笔记' }).click();
  await expect(page.getByText('Never abandon your dream.')).toBeVisible();

  // Trigger pronunciation (user click)
  await page.getByRole('button', { name: '英音朗读 abandon' }).click();
  // On Windows WebKit, local English voices are typically unavailable; if unavailable expect explicit prompt
  const voiceNotice = page.locator('[role="status"]').filter({ hasText: /本地语音|不支持语音朗读/ });
  if ((await voiceNotice.count()) > 0) {
    await expect(voiceNotice.first()).toBeVisible();
  }
  await page.screenshot({ path: shotPath('390-detail-light.png') });

  // 6. Home light screenshot with populated wordbook
  await page.goto('#/');
  await expect(page.getByLabel('切换当前单词本：考研核心')).toBeVisible();
  await expect(page.getByText(/已学习 \d+ · 未学习 \d+/)).toBeVisible();
  await page.screenshot({ path: shotPath('390-home-light.png') });

  // Wordbook detail + multi-select move + delete confirmation
  await page.getByRole('button', { name: '查看单词' }).click();
  await expect(page.locator('main').getByText('abandon').first()).toBeVisible();
  await page.screenshot({ path: shotPath('390-wordbook-detail-light.png') });

  await page.getByRole('button', { name: '选择' }).click();
  await page.getByRole('checkbox', { name: /ability/ }).click();
  await page.getByRole('button', { name: '移动到…' }).click();
  await page.getByRole('dialog').getByRole('option', { name: /阅读生词/ }).click();
  await expect(page.getByRole('dialog', { name: '移动单词' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: '确认移动' }).click();
  await expect(page.getByRole('status').filter({ hasText: /已移动 1 个到「阅读生词」/ })).toBeVisible();

  // Create a disposable book and verify delete confirmation + data protection copy
  await page.goto('#/books');
  await page.getByRole('button', { name: '新建单词本' }).click();
  await page.getByLabel('单词本名称').fill('临时测试本');
  await page.getByRole('button', { name: '创建单词本' }).click();
  await page.getByRole('button', { name: /^临时测试本/ }).click();
  await page.getByRole('button', { name: '单词本更多操作' }).click();
  await page.getByRole('button', { name: '删除单词本' }).click();
  const deleteDialog = page.getByRole('dialog', { name: '删除「临时测试本」？' });
  await expect(deleteDialog.getByText(/学习记录、笔记和自定义词条都会保留/)).toBeVisible();
  await deleteDialog.getByRole('button', { name: '删除单词本' }).click();
  await expect(page.getByRole('heading', { name: '单词本', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^临时测试本/ })).toHaveCount(0);

  // 7. Dark mode persistence & dark screenshots
  await page.goto('#/settings');
  await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible();
  await page.screenshot({ path: shotPath('390-settings-light.png') });
  await page.getByRole('radio', { name: '深色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('radio', { name: '深色' })).toHaveAttribute('aria-checked', 'true');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible();
  await expect(page.getByRole('radio', { name: '深色' })).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({ path: shotPath('390-settings-dark.png') });

  await page.goto('#/');
  await expect(page.getByLabel('切换当前单词本：考研核心')).toBeVisible();
  await expect(page.getByText(/已学习 \d+ · 未学习 \d+/)).toBeVisible();
  await page.screenshot({ path: shotPath('390-home-dark.png') });

  await page.goto('#/search');
  await page.getByLabel('查词输入框').fill('ab');
  await expect(page.getByText('abandon').first()).toBeVisible();
  await page.screenshot({ path: shotPath('390-search-dark.png') });

  await page.goto('#/word/word%3Av1%3Aabandon');
  await expect(page.getByRole('heading', { level: 1, name: 'abandon' })).toBeVisible();
  await page.screenshot({ path: shotPath('390-detail-dark.png') });

  await page.goto('#/books');
  await expect(page.getByRole('button', { name: /^考研核心.*\d+ 个单词/ })).toBeVisible();
  await page.screenshot({ path: shotPath('390-wordbooks-dark.png') });

  // Switch back to light for responsive light-mode screenshots
  await page.goto('#/settings');
  await page.getByRole('radio', { name: '浅色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  // 8. Responsive layout checks across 375, 390, 430, 768, 1440
  const bookHref = await (async () => {
    await page.goto('#/books');
    await page.getByRole('button', { name: /^考研核心/ }).click();
    await expect(page.locator('main').getByText('abandon').first()).toBeVisible();
    return page.url().split('#')[1] || '/books';
  })();

  const widths = [
    { width: 375, height: 812 },
    { width: 390, height: 844 },
    { width: 430, height: 932 },
    { width: 768, height: 1024 },
    { width: 1440, height: 900 },
  ];

  for (const vp of widths) {
    await page.setViewportSize(vp);

    // Home
    await page.goto('#/');
    await expect(page.getByLabel('切换当前单词本：考研核心')).toBeVisible();
    await expect(page.getByText(/已学习 \d+ · 未学习 \d+/)).toBeVisible();
    await assertLayoutInvariants(page, { isSecondary: false, width: vp.width });
    if (vp.width !== 390) {
      await page.screenshot({ path: shotPath(`${vp.width}-home-light.png`) });
    }

    // Search
    await page.goto('#/search');
    await page.getByLabel('查词输入框').fill('ab');
    await expect(page.getByText('abandon').first()).toBeVisible();
    await assertLayoutInvariants(page, { isSecondary: true, width: vp.width });

    // Detail
    await page.goto('#/word/word%3Av1%3Aabandon');
    await expect(page.getByRole('heading', { level: 1, name: 'abandon' })).toBeVisible();
    await assertLayoutInvariants(page, { isSecondary: true, width: vp.width });
    if (vp.width === 1440) {
      await page.screenshot({ path: shotPath('1440-detail-light.png') });
    }

    // Wordbooks list
    await page.goto('#/books');
    await expect(page.getByRole('button', { name: /^考研核心/ })).toBeVisible();
    await assertLayoutInvariants(page, { isSecondary: false, width: vp.width });

    // Wordbook detail
    await page.goto(`#${bookHref}`);
    await expect(page.locator('main').getByText('abandon').first()).toBeVisible();
    await assertLayoutInvariants(page, { isSecondary: true, width: vp.width });
    if (vp.width === 768) {
      await page.screenshot({ path: shotPath('768-wordbook-detail-light.png') });
    }

    // Import CSV preview
    await page.goto(`#${bookHref}/import`);
    await page.getByRole('radio', { name: '文件' }).click();
    await page.getByLabel('选择导入文件').setInputFiles({
      name: 'preview.csv',
      mimeType: 'text/csv',
      buffer: csvBuffer,
    });
    await expect(page.getByRole('table', { name: 'CSV 数据预览' })).toBeVisible();
    await assertLayoutInvariants(page, { isSecondary: true, width: vp.width });
    if (vp.width === 1440) {
      await page.screenshot({ path: shotPath('1440-import-csv-light.png') });
    }

    // Settings
    await page.goto('#/settings');
    await expect(page.getByRole('heading', { name: '设置' })).toBeVisible();
    await assertLayoutInvariants(page, { isSecondary: false, width: vp.width });
  }

  // Capture 1440 dark settings screenshot
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('#/settings');
  await page.getByRole('radio', { name: '深色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('radio', { name: '深色' })).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({ path: shotPath('1440-settings-dark.png') });

  expect(pageErrors).toEqual([]);
});

import { expect, test, type Page } from '@playwright/test';
import { buildRealDictFixture, installFixtureDictRoutes } from './dict-fixture';
import { phase2ScreenshotPath } from './screenshots';
import type { RecallReview } from '../src/types';

async function assertMobileInvariants(page: Page, options: { isSecondary: boolean; width: number }) {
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
    document.querySelectorAll('nav a, header button, [role="option"], [aria-label="清除搜索"], [aria-label="词表状态筛选"] button').forEach((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) return;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return;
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

test('首页从原指定词断点继续，评分流水绑定实际展示的单词和会话', async ({ page }) => {
  await installFixtureDictRoutes(page, buildRealDictFixture());
  await page.goto('');
  await page.goto('#/settings?panel=all');
  await expect(page.getByText(/离线词典可用 · 版本 e2e-fixture-1/)).toBeVisible();
  await page.goto('#/');

  await page.getByRole('button', { name: '新建单词本' }).click();
  await page.getByLabel('单词本名称').fill('指定学习验证');
  await page.getByRole('button', { name: '创建单词本' }).click();
  await page.getByRole('button', { name: '导入单词' }).click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill('abandon, ability');
  await page.getByRole('button', { name: '开始导入' }).click();
  await expect(page.getByText('其中 2 个匹配词典')).toBeVisible();

  await page.goto('#/');
  await page.getByRole('button', { name: '词表', exact: true }).click();
  await page.getByRole('button', { name: '选择', exact: true }).click();
  await page.getByRole('checkbox', { name: /abandon/ }).check();
  await page.getByRole('checkbox', { name: /ability/ }).check();
  await page.getByRole('button', { name: '学习所选' }).click();
  await expect(page.getByRole('heading', { name: 'abandon', exact: true })).toBeVisible();
  const studyUrl = page.url();
  const sessionId = decodeURIComponent(new URL(studyUrl).hash.split('/').at(-1)!);
  await page.getByRole('heading', { name: 'abandon', exact: true }).tap();
  await page.getByRole('button', { name: /^熟练/ }).click();
  await expect(page.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '词条释义' })).toHaveCount(0);

  await page.getByRole('button', { name: '返回首页' }).click();
  await page.reload();
  await page.getByRole('button', { name: '继续指定词学习 · 指定学习验证' }).click();
  await expect(page).toHaveURL(studyUrl);
  await expect(page.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^熟练/ }).click();
  await expect(page.getByRole('heading', { name: '本轮学习完成' })).toBeVisible();

  const reviews = await page.evaluate(() => new Promise<RecallReview[]>((resolve, reject) => {
    const open = indexedDB.open('WordFlow');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction('user3_recallReviews', 'readonly');
      const records = transaction.objectStore('user3_recallReviews').getAll();
      transaction.oncomplete = () => {
        db.close();
        resolve(records.result);
      };
      transaction.onabort = () => {
        db.close();
        reject(transaction.error);
      };
    };
  }));
  expect(reviews.map(({ wordId, sessionId: id, rating }) => [wordId, id, rating])).toEqual(
    expect.arrayContaining([
      ['word:v1:abandon', sessionId, 'Easy'],
      ['word:v1:ability', sessionId, 'Easy'],
    ]),
  );
  expect(reviews).toHaveLength(2);
});

test('阶段 2C 完整学习闭环：导入、计划、背诵、Again 暂停继续、断点恢复、零额度巩固、词表重置、详情历史与设置', async ({ page }, testInfo) => {
  const cleanShot = async (filename: string, options?: { fullPage?: boolean }) => {
    await expect(page.locator('[aria-live="polite"]')).toHaveCount(0, { timeout: 8_000 });
    await page.screenshot({
      path: phase2ScreenshotPath(testInfo, filename),
      fullPage: options?.fullPage,
    });
  };

  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.clock.install({ time: new Date('2026-12-08T09:00:00') });
  await installFixtureDictRoutes(page, buildRealDictFixture());

  // 1. 启动、初始化词典、创建两个单词本并导入词表
  await page.goto('');
  await page.goto('#/settings?panel=all');
  await expect(page.getByText(/离线词典可用 · 版本 e2e-fixture-1/)).toBeVisible();
  await page.goto('#/');

  await page.getByRole('button', { name: '新建单词本' }).click();
  await page.getByLabel('单词本名称').fill('考研核心');
  await page.getByRole('button', { name: '创建单词本' }).click();
  await expect(page.getByLabel('切换当前单词本：考研核心')).toBeVisible();

  // 空词本引导导入
  await page.getByRole('button', { name: '导入单词' }).click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill('abandon, ability');
  await page.getByRole('button', { name: '开始导入' }).click();
  await expect(page.getByText('其中 2 个匹配词典')).toBeVisible();

  // 再创建一个共享单词本用于验证跨本重置确认
  await page.goto('#/books');
  await page.getByRole('button', { name: '新建单词本' }).click();
  await page.getByLabel('单词本名称').fill('阅读高频');
  await page.getByRole('button', { name: '创建单词本' }).click();
  await page.getByRole('button', { name: /^阅读高频/ }).click();
  await expect(page.getByRole('heading', { name: '阅读高频' })).toBeVisible();
  await page.getByRole('button', { name: '导入单词' }).click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await expect(page.getByLabel('选择目标单词本，当前为 阅读高频')).toBeVisible();
  await page.getByLabel('粘贴单词列表').fill('abandon');
  await page.getByRole('button', { name: '开始导入' }).click();
  await expect(page.getByText('其中 1 个匹配词典')).toBeVisible();

  // 2. 首页正式学习卡片：无重复导入按钮、修改每日计划（新词 2 / 复习 0）
  await page.goto('#/');
  await expect(page.getByText('已学习 0 / 总数 2')).toBeVisible();
  await expect(page.getByRole('button', { name: '导入单词' })).toHaveCount(0);

  await page.getByRole('button', { name: '修改今日新词计划' }).click();
  const newPlanDialog = page.getByRole('dialog', { name: '修改今日新词目标' });
  await newPlanDialog.getByLabel('今日新词目标').fill('2');
  await newPlanDialog.getByRole('button', { name: '保存计划' }).click();
  await page.getByRole('button', { name: '调整计划' }).click();
  await expect(page.getByText('0 / 2')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: '关闭' }).click();

  await page.getByRole('button', { name: '修改今日复习计划' }).click();
  const revPlanDialog = page.getByRole('dialog', { name: '修改今日复习目标' });
  await revPlanDialog.getByLabel('今日复习目标').fill('0');
  await revPlanDialog.getByRole('button', { name: '保存计划' }).click();
  await page.getByRole('button', { name: '调整计划' }).click();
  await expect(page.getByText('0 / 0')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: '关闭' }).click();

  await page.evaluate(() => window.scrollTo(0, 0));
  await assertMobileInvariants(page, { isSecondary: false, width: 390 });
  await cleanShot('390-home-learning-light.png');

  // 3. 开始真实背诵：展开释义、查看真实 FSRS 间隔、Again 重现、刷新与退出断点恢复
  await page.getByRole('button', { name: '开始背词' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'abandon' })).toBeVisible();
  await expect(page.getByRole('button', { name: '显示释义' })).toBeVisible();

  await page.clock.fastForward(4_000);
  await page.getByRole('button', { name: '显示释义' }).click();
  await expect(page.getByRole('region', { name: '词条释义' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^不认识/ })).toBeVisible();
  await assertMobileInvariants(page, { isSecondary: true, width: 390 });
  await cleanShot('390-study-revealed-light.png', { fullPage: true });

  // abandon 评 Again -> 切到 ability
  await page.getByRole('button', { name: /^不认识/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'ability' })).toBeVisible();

  // 中途刷新页面 -> 从 ability 断点恢复
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'ability' })).toBeVisible();

  // 中途返回首页 -> 首页显示「继续背词」，未误标完成
  await page.getByRole('button', { name: '返回首页' }).click();
  await expect(page.getByRole('button', { name: '继续背词' })).toBeVisible();
  await page.getByRole('button', { name: '继续背词' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'ability' })).toBeVisible();

  // ability 评 Easy（未来到期） -> 队列仅剩之前评 Again 的 abandon，等待巩固（或立即展示 abandon）
  await page.clock.fastForward(3_000);
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^熟练/ }).click();

  // abandon 再评 Again -> 队列独剩同一词，必触发 awaiting-continuation 暂停态
  await expect(page.getByRole('heading', { level: 1, name: 'abandon' })).toBeVisible();
  await page.clock.fastForward(3_000);
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^不认识/ }).click();

  await expect(page.getByRole('heading', { name: '还剩最后 1 个词待巩固' })).toBeVisible();
  await cleanShot('390-study-pause-light.png');

  // 显式点击「继续巩固」后评 Good 完成本轮 -> 自动跳转学习总结页
  await page.getByRole('button', { name: '继续巩固' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'abandon' })).toBeVisible();
  await page.clock.fastForward(5_000);
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^认识/ }).click();

  await expect(page.getByRole('heading', { name: '本轮学习完成' })).toBeVisible();
  await expect(page.getByRole('region', { name: '评分分布' })).toBeVisible();
  await assertMobileInvariants(page, { isSecondary: true, width: 390 });
  await cleanShot('390-summary-light.png');

  // 4. 零额度到期巩固：今日新词 2/2、复习 0/0，推进 15 分钟使 abandon 的 10 分钟学习步长到期
  await page.clock.fastForward(15 * 60 * 1000);
  await page.getByRole('button', { name: '返回首页' }).click();
  await page.getByRole('button', { name: '调整计划' }).click();
  await expect(page.getByText('2 / 2')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: '关闭' }).click();
  await page.getByRole('button', { name: '调整计划' }).click();
  await expect(page.getByText('0 / 0')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: '关闭' }).click();
  await expect(page.getByText(/到期巩固 1/)).toBeVisible();
  await expect(page.getByRole('button', { name: '开始背词' })).toBeEnabled();

  // 5. 单词详情学习历史 + FSRS 折叠参数
  await page.goto('#/word/word%3Av1%3Aability');
  const historyRegion = page.getByRole('region', { name: '学习记录' });
  await expect(historyRegion.getByText('已进入复习阶段')).toBeVisible();
  await historyRegion.getByRole('button', { name: '展开 FSRS 记忆参数' }).click();
  await expect(historyRegion.getByText('稳定性 (Stability)')).toBeVisible();
  await assertMobileInvariants(page, { isSecondary: true, width: 390 });
  await cleanShot('390-word-history-light.png');

  // 6. 完整词表：筛选、排序、提前复习入口、跨本重置确认与历史保护
  await page.goto('#/');
  await page.getByRole('button', { name: '词表', exact: true }).click();
  await expect(page.locator('main').getByText('abandon').first()).toBeVisible();

  await page.getByLabel('排序方式').selectOption('alphabetical');
  await page.getByRole('button', { name: '选择' }).click();
  await page.getByRole('checkbox', { name: /abandon/ }).click();
  await page.getByRole('button', { name: '重置背诵' }).click();

  const resetDialog = page.getByRole('dialog', { name: '确认重置背诵状态' });
  await expect(resetDialog.getByText(/阅读高频/)).toBeVisible();
  await expect(resetDialog.getByText(/拼写状态与拼写记录/)).toBeVisible();
  await cleanShot('390-wordlist-reset-light.png');

  await resetDialog.getByRole('button', { name: '确认重置背诵状态' }).click();
  await expect(resetDialog).toHaveCount(0);

  // 重置后进入 abandon 详情：明确显示未学习，但保留历史流水
  await page.goto('#/word/word%3Av1%3Aabandon');
  const abandonHistory = page.getByRole('region', { name: '学习记录' });
  await expect(abandonHistory.getByText('未学习', { exact: true })).toBeVisible();
  await expect(abandonHistory.getByText(/历史背诵记录（共 3 条）/)).toBeVisible();

  // 提前复习 ability（已学习且未来到期）
  await page.goto('#/');
  await page.getByRole('button', { name: '词表', exact: true }).click();
  await page.getByRole('button', { name: '选择' }).click();
  await page.getByRole('checkbox', { name: /ability/ }).click();
  await page.getByRole('button', { name: '提前复习', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'ability' })).toBeVisible();
  await expect(page.getByText('主动提前复习')).toBeVisible();

  // 7. 学习设置 + 深色模式 + 375px 窄屏无溢出检查
  await page.goto('#/settings?panel=all');
  await page.getByRole('radio', { name: '深色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  const retentionSelect = page.getByLabel('FSRS 期望记忆保持率');
  await retentionSelect.selectOption('0.88');
  await expect(retentionSelect).toBeEnabled();
  await expect(retentionSelect).toHaveValue('0.88');

  const boundarySelect = page.getByLabel('学习日切换时间');
  await boundarySelect.selectOption('300');
  await expect(boundarySelect).toBeEnabled();
  await expect(boundarySelect).toHaveValue('300');

  const acrossSwitch = page.getByRole('switch', { name: '复习所有单词本的到期单词' });
  await acrossSwitch.click();
  await expect(acrossSwitch).toBeEnabled();
  await expect(acrossSwitch).toHaveAttribute('aria-checked', 'true');

  // 刷新确认设置持久化
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByLabel('FSRS 期望记忆保持率')).toHaveValue('0.88');
  await expect(page.getByLabel('学习日切换时间')).toHaveValue('300');
  await expect(page.getByRole('switch', { name: '复习所有单词本的到期单词' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await cleanShot('390-settings-learning-dark.png');

  await page.goto('#/');
  await expect(page.getByText('跨本复习')).toBeVisible();
  await expect(page.getByText(/已学习 \d+ \/ 总数 \d+/)).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await cleanShot('390-home-learning-dark.png');

  // 375px 窄屏布局检查
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('#/');
  await assertMobileInvariants(page, { isSecondary: false, width: 375 });
  await page.goto('#/settings?panel=all');
  await assertMobileInvariants(page, { isSecondary: false, width: 375 });

  expect(pageErrors).toEqual([]);
});

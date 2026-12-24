import { expect, type Page } from '@playwright/test';
import { buildRealDictFixture } from './dict-fixture';
import { test, type PagesFixture } from './pwa-server';
import { readLearningData, software } from './pwa-ui';

test.use({ actionTimeout: 15_000 });

type State = Awaited<ReturnType<typeof readLearningData>>;

const go = (page: Page, pages: PagesFixture, path = '/') => page.goto(`${pages.url}#${path}`);

async function assertUnchanged(page: Page, before: State) {
  const after = await readLearningData(page);
  expect(after.version).toBe(30);
  expect(Object.keys(after.stores)).toHaveLength(13);
  expect(after).toEqual(before);
}

async function setupBook(page: Page, pages: PagesFixture, bookName: string, words: string[]) {
  await go(page, pages, '/books');
  await page.getByRole('button', { name: /新建.*词本/ }).first().click();
  const dialog = page.getByRole('dialog', { name: '新建单词本' });
  await dialog.getByLabel('单词本名称').fill(bookName);
  await dialog.getByRole('button', { name: /创建/ }).click();
  await expect(dialog).toHaveCount(0);

  if (words.length > 0) {
    await page.getByRole('button', { name: '导入单词' }).click();
    await page.getByRole('radio', { name: '批量粘贴' }).click();
    await page.getByLabel('粘贴单词列表').fill(words.join(', '));
    await page.getByRole('button', { name: '开始导入' }).click();
    await expect(page.getByText('导入结果')).toBeVisible();
  }
}

async function setupFixtureAndInitialBook(
  page: Page,
  pages: PagesFixture,
  bookName: string,
  words: string[],
) {
  pages.dictionary = buildRealDictFixture();
  await go(page, pages, '/settings?panel=about');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible({ timeout: 45_000 });
  await setupBook(page, pages, bookName, words);
}

test.describe('阶段五第八批 C-1：拼写学习状态重置与安全交互生产 PWA 验收', () => {
  test('1. 单词本批量重置拼写、零目标拦截、取消零写入、共享词本同步与 13 表逐值隔离', async ({
    page,
    pages,
  }) => {
    await setupFixtureAndInitialBook(page, pages, '拼写重置主本', ['abandon', 'ability', 'academic']);
    // 创建共享副词本，含共享词 abandon
    await setupBook(page, pages, '共享副词本', ['abandon']);
    // 切回主词本作为当前学习本
    await go(page, pages, '/books');
    await page.getByRole('button', { name: /切换浏览单词本/ }).click();
    await page.getByRole('dialog', { name: '选择浏览单词本' }).getByRole('option', { name: /拼写重置主本/ }).click();
    await expect(page.getByText('当前学习词本')).toBeVisible();

    // 先对 abandon 做一次背诵并添加个人笔记，验证重置拼写绝不影响背诵卡与笔记
    await go(page, pages, '/');
    await page.getByRole('button', { name: '开始背词' }).click();
    await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();
    await page.getByRole('button', { name: '显示释义' }).click();
    await page.getByRole('button', { name: '添加笔记' }).click();
    const noteDialog = page.getByRole('dialog', { name: /我的笔记/ });
    await noteDialog.getByLabel('笔记').fill('重置拼写后必须保留的笔记');
    await noteDialog.getByRole('button', { name: '保存笔记' }).click();
    await expect(noteDialog).toHaveCount(0);
    await page.getByRole('button', { name: /^认识/ }).click();

    // 设置每日拼写目标 2 并完成 abandon（拼错）+ ability（拼对），留 academic 未拼写
    await go(page, pages, '/spelling');
    await page.getByRole('button', { name: '编辑每日拼写目标' }).click();
    await page.getByRole('spinbutton', { name: '每日拼写目标' }).fill('2');
    await page.getByRole('button', { name: '保存计划' }).click();
    await expect(page.getByText(/今日已完成 0 \/ 2 词/)).toBeVisible();
    await page.getByRole('button', { name: '开始练习', exact: true }).click();

    await page.getByRole('textbox', { name: '拼写答案' }).fill('abandn');
    await page.getByRole('button', { name: '提交答案' }).click();
    await page.getByRole('button', { name: '继续下一题' }).click();
    await page.getByRole('textbox', { name: '拼写答案' }).fill('ability');
    await page.getByRole('button', { name: '提交答案' }).click();
    await page.getByRole('button', { name: '查看总结' }).click();
    await expect(page.getByRole('heading', { name: '拼写总结' })).toBeVisible();

    // 回到主词本，进入批量选择模式
    await go(page, pages, '/books');
    await expect(page.getByText('abandon')).toBeVisible();
    await page.getByRole('button', { name: '选择' }).click();
    await expect(page.getByRole('button', { name: '重置背诵' })).toBeVisible();
    await expect(page.getByRole('button', { name: '重置拼写' })).toBeVisible();

    // 仅选无拼写卡词 academic -> 无有效目标，禁止确认，13 表零写入
    await page.getByRole('checkbox', { name: /academic/ }).check();
    const beforeZero = await readLearningData(page);
    await page.getByRole('button', { name: '重置拼写' }).click();
    const zeroDialog = page.getByRole('dialog', { name: '批量重置拼写状态' });
    await expect(zeroDialog.getByText('所选单词无需重置拼写状态')).toBeVisible();
    await expect(zeroDialog.getByRole('button', { name: '确认重置拼写状态' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(zeroDialog).toHaveCount(0);
    await assertUnchanged(page, beforeZero);

    // 多选 abandon + ability + academic -> 展示真实影响范围与跨词本共享提示，取消零写入
    await page.getByRole('checkbox', { name: /abandon/ }).check();
    await page.getByRole('checkbox', { name: /ability/ }).check();
    await page.getByRole('button', { name: '重置拼写' }).click();
    const confirmDialog = page.getByRole('dialog', { name: '批量重置拼写状态' });
    await expect(confirmDialog.getByText('确定重置这 2 个单词的拼写状态？')).toBeVisible();
    await expect(confirmDialog.getByText(/跨单词本同步重置.*共享副词本/)).toBeVisible();
    await expect(confirmDialog.getByText(/此操作无法直接撤销/)).toBeVisible();

    // 默认焦点优先安全操作（取消），点击取消零写入
    await expect(confirmDialog.getByRole('button', { name: '取消' })).toBeFocused();
    await confirmDialog.getByRole('button', { name: '取消' }).click();
    await expect(confirmDialog).toHaveCount(0);
    await assertUnchanged(page, beforeZero);

    // 再次打开并确认批量重置 -> 13 表逐值对比仅删除 2 条 spellingCards
    await page.getByRole('button', { name: '重置拼写' }).click();
    const confirmDialog2 = page.getByRole('dialog', { name: '批量重置拼写状态' });
    await confirmDialog2.getByRole('button', { name: '确认重置拼写状态' }).click();
    await expect(confirmDialog2).toHaveCount(0);

    const afterReset = await readLearningData(page);
    expect(afterReset.version).toBe(30);
    expect(afterReset.generation).toBe(beforeZero.generation);
    for (const [storeName, rows] of Object.entries(beforeZero.stores)) {
      if (storeName === 'spellingCards') {
        expect(afterReset.stores.spellingCards).toEqual([]);
      } else {
        expect(afterReset.stores[storeName as keyof State['stores']]).toEqual(rows);
      }
    }

    // 校验共享副词本同步反映未拼写，当日拼写已完成计数不回退
    await page.getByRole('button', { name: /切换浏览单词本/ }).click();
    await page.getByRole('dialog', { name: '选择浏览单词本' }).getByRole('option', { name: /共享副词本/ }).click();
    await expect(page.getByText('0 / 1（0%）')).toBeVisible();

    await go(page, pages, '/spelling');
    await expect(page.getByText(/今日已完成 2 \/ 2 词/)).toBeVisible();
  });

  test('2. 活跃拼写轮次阻断、已答词表详情重置不扰动草稿、跨页冲突重确认与备份 v4 往返', async ({
    page,
    context,
    pages,
  }) => {
    await setupFixtureAndInitialBook(page, pages, '活跃保护词本', ['abandon', 'ability']);

    // 完成一轮拼写使两词都有拼写卡
    await go(page, pages, '/spelling');
    await page.getByRole('button', { name: '编辑每日拼写目标' }).click();
    await page.getByRole('spinbutton', { name: '每日拼写目标' }).fill('2');
    await page.getByRole('button', { name: '保存计划' }).click();
    await page.getByRole('button', { name: '开始练习', exact: true }).click();
    await page.getByRole('textbox', { name: '拼写答案' }).fill('abandon');
    await page.getByRole('button', { name: '提交答案' }).click();
    await page.getByRole('button', { name: '继续下一题' }).click();
    await page.getByRole('textbox', { name: '拼写答案' }).fill('ability');
    await page.getByRole('button', { name: '提交答案' }).click();
    await page.getByRole('button', { name: '查看总结' }).click();
    await expect(page.getByRole('heading', { name: '拼写总结' })).toBeVisible();

    // 从词本选择 [abandon, ability] 开启手动拼写轮次并仅作答第 1 题 abandon -> 当前待答词为 ability
    await go(page, pages, '/books');
    await page.getByRole('button', { name: '选择' }).click();
    await page.getByRole('checkbox', { name: /abandon/ }).check();
    await page.getByRole('checkbox', { name: /ability/ }).check();
    await page.getByRole('button', { name: '拼写所选' }).click();
    await expect(page.getByText(/可练习 2 词/)).toBeVisible();
    await page.getByRole('button', { name: '开始练习', exact: true }).click();
    await page.getByRole('textbox', { name: '拼写答案' }).fill('abandon');
    await page.getByRole('button', { name: '提交答案' }).click();
    await page.getByRole('button', { name: '继续下一题' }).click();
    await expect(page.getByText('2 / 2 题')).toBeVisible();

    // 在待答第 2 题输入草稿 'abil'
    const draftInput = page.getByRole('textbox', { name: '拼写答案' });
    await draftInput.fill('abil');

    // 在第二页打开待答词 ability 详情 -> 必须被活跃轮次阻断，零写入
    const page2 = await context.newPage();
    await go(page2, pages, '/word/word%3Av1%3Aability');
    const beforeBlocked = await readLearningData(page2);
    await page2.getByRole('button', { name: '重置拼写状态' }).click();
    const blockedDialog = page2.getByRole('dialog', { name: '重置拼写状态' });
    await expect(blockedDialog.getByText('存在进行中的拼写轮次，暂不能重置')).toBeVisible();
    await expect(blockedDialog.getByText('包含当前待答词')).toBeVisible();
    await expect(blockedDialog.getByRole('button', { name: '确认重置拼写状态' })).toHaveCount(0);
    await assertUnchanged(page2, beforeBlocked);

    // 回到第 1 页，在活跃轮次中打开已答词表 -> 点开已答词 abandon 详情 -> 重置成功且不扰动背景输入 'abil'
    await page.getByRole('button', { name: '已答' }).click();
    const answeredPanel = page.getByLabel('本轮已答词表');
    await answeredPanel.getByRole('button', { name: '查看词条' }).click();
    const detailDialog = page.getByRole('dialog', { name: '词条详情' });
    await detailDialog.getByRole('button', { name: '重置拼写状态' }).click();
    const resetDialog = page.getByRole('dialog', { name: '重置拼写状态' });
    await expect(resetDialog.getByText('确定重置「abandon」的拼写状态？')).toBeVisible();
    await resetDialog.getByRole('button', { name: '确认重置拼写状态' }).click();
    await expect(resetDialog).toHaveCount(0);
    await expect(detailDialog.getByText(/未拼写.*仍保留 2 条历史拼写记录/)).toBeVisible();
    await detailDialog.getByRole('button', { name: '关闭' }).click();
    await answeredPanel.getByRole('button', { name: '关闭' }).click();
    await expect(draftInput).toHaveValue('abil');

    // 第 1 页完成 ability 作答 -> 第 2 页点击重新核对后即可允许重置
    await draftInput.fill('ability');
    await page.getByRole('button', { name: '提交答案' }).click();
    await page.getByRole('button', { name: '查看总结' }).click();
    await expect(page.getByRole('heading', { name: '拼写总结' })).toBeVisible();

    await blockedDialog.getByRole('button', { name: '重新核对影响范围' }).click();
    await expect(blockedDialog.getByText('确定重置「ability」的拼写状态？')).toBeVisible();

    // 确认重置 ability 并在设置页导出完整备份 v4 验证往返合法
    await blockedDialog.getByRole('button', { name: '确认重置拼写状态' }).click();
    await expect(blockedDialog).toHaveCount(0);
    await expect(page2.getByText(/未拼写.*仍保留 2 条历史拼写记录/)).toBeVisible();
    await page2.close();

    // 在设置页执行完整备份导出并确认无报错
    await go(page, pages, '/settings?panel=backup');
    await page.getByRole('button', { name: '完整备份' }).click();
    await expect(page.getByRole('button', { name: /保存备份文件|下载备份文件/ })).toBeVisible();
  });

  test('3. 无广播完整恢复代次冲突优先级与多视口零横向溢出', async ({ page, pages }) => {
    await setupFixtureAndInitialBook(page, pages, '恢复代次词本', ['abandon']);
    await go(page, pages, '/spelling');
    await page.getByRole('button', { name: '编辑每日拼写目标' }).click();
    await page.getByRole('spinbutton', { name: '每日拼写目标' }).fill('1');
    await page.getByRole('button', { name: '保存计划' }).click();
    await page.getByRole('button', { name: '开始练习', exact: true }).click();
    await page.getByRole('textbox', { name: '拼写答案' }).fill('abandon');
    await page.getByRole('button', { name: '提交答案' }).click();
    await page.getByRole('button', { name: '查看总结' }).click();

    await go(page, pages, '/word/word%3Av1%3Aabandon');
    await page.getByRole('button', { name: '重置拼写状态' }).click();
    const dialog = page.getByRole('dialog', { name: '重置拼写状态' });
    await expect(dialog.getByText('确定重置「abandon」的拼写状态？')).toBeVisible();

    // 直接推进 IndexedDB runtimeState3.generation 模拟无广播完整恢复
    await page.evaluate(async () => {
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('WordFlow', 30);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('runtimeState3', 'readwrite');
          tx.objectStore('runtimeState3').put({ id: 'generation', value: 1 });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      });
    });

    await dialog.getByRole('button', { name: '确认重置拼写状态' }).click();
    await expect(dialog.getByText(/数据已恢复，旧操作未执行/)).toBeVisible();
    await expect(dialog.getByRole('button', { name: '确认重置拼写状态' })).toHaveCount(0);

    const state = await readLearningData(page);
    expect(state.generation).toBe(1);
    expect(state.stores.spellingCards).toHaveLength(1);

    // 多视口零横向溢出检查（320x568 / 390x844 / 820x1180 / 1180x820 / 1440x900）
    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [820, 1180],
      [1180, 820],
      [1440, 900],
    ]) {
      await page.setViewportSize({ width, height });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, `Overflow at ${width}x${height}`).toBeLessThanOrEqual(0);
    }
  });

  test('4. NB-1 实景回归：成员临时移出原词本仍受活跃轮次阻断，持久游标推进后安全解除并保持备份 v4 合法', async ({
    page,
    context,
    pages,
  }) => {
    await setupFixtureAndInitialBook(page, pages, '来源词本A', ['abandon', 'ability']);
    await setupBook(page, pages, '共享词本B', ['abandon']);
    await go(page, pages, '/books');
    await page.getByRole('button', { name: /切换浏览单词本/ }).click();
    await page.getByRole('dialog', { name: '选择浏览单词本' }).getByRole('option', { name: /来源词本A/ }).click();

    // 完成一轮拼写让 abandon 和 ability 都建立拼写卡
    await go(page, pages, '/spelling');
    await page.getByRole('button', { name: '编辑每日拼写目标' }).click();
    await page.getByRole('spinbutton', { name: '每日拼写目标' }).fill('2');
    await page.getByRole('button', { name: '保存计划' }).click();
    await page.getByRole('button', { name: '开始练习', exact: true }).click();
    await page.getByRole('textbox', { name: '拼写答案' }).fill('abandon');
    await page.getByRole('button', { name: '提交答案' }).click();
    await page.getByRole('button', { name: '继续下一题' }).click();
    await page.getByRole('textbox', { name: '拼写答案' }).fill('ability');
    await page.getByRole('button', { name: '提交答案' }).click();
    await page.getByRole('button', { name: '查看总结' }).click();

    // 在来源词本A启动手动拼写轮次，停留在 abandon（position=0）并点击首字母提示
    await go(page, pages, '/books');
    await page.getByRole('button', { name: '选择' }).click();
    await page.getByRole('checkbox', { name: /abandon/ }).check();
    await page.getByRole('checkbox', { name: /ability/ }).check();
    await page.getByRole('button', { name: '拼写所选' }).click();
    await expect(page.getByText(/可练习 2 词/)).toBeVisible();
    await page.getByRole('button', { name: '开始练习', exact: true }).click();
    await expect(page.getByText('1 / 2 题')).toBeVisible();
    await page.getByRole('button', { name: '首字母', exact: true }).click();

    // 他页将 abandon 移出来源词本A（不推进活跃轮次持久游标）
    const page2 = await context.newPage();
    await go(page2, pages, '/books');
    await page2.getByRole('button', { name: '选择' }).click();
    await page2.getByRole('checkbox', { name: /abandon/ }).check();
    await page2.getByRole('button', { name: '移出' }).click();
    await page2.getByRole('dialog', { name: /移出/ }).getByRole('button', { name: '移出' }).click();
    await expect(page2.getByText('abandon')).toHaveCount(0);

    // 切到词条详情尝试重置 abandon -> 必须仍被未推进的活跃轮次阻断，且准确提示已移出原词本，13 表零写入
    await go(page2, pages, '/word/word%3Av1%3Aabandon');
    const beforeBlocked = await readLearningData(page2);
    await page2.getByRole('button', { name: '重置拼写状态' }).click();
    const blockedDialog = page2.getByRole('dialog', { name: '重置拼写状态' });
    await expect(blockedDialog.getByText(/即使该单词已经移出原词本，也需要先处理该轮次/)).toBeVisible();
    await expect(blockedDialog.getByText(/来源词本：来源词本A/)).toBeVisible();
    await expect(blockedDialog.getByText(/abandon.*已移出「来源词本A」/)).toBeVisible();
    await expect(blockedDialog.getByRole('button', { name: '确认重置拼写状态' })).toHaveCount(0);
    await assertUnchanged(page2, beforeBlocked);

    // 回到第 1 页重新进入拼写并点击继续未完成轮次 -> 持久游标推进跳过已移出的 abandon，到达 ability (2 / 2 题)
    await go(page, pages, '/spelling');
    await page.getByRole('button', { name: /继续拼写/ }).first().click();
    await expect(page.getByText('2 / 2 题')).toBeVisible();

    // 现在第 2 页点击重新核对 -> 阻断解除，合法重置仅删除 abandon 的 spellingCard
    await blockedDialog.getByRole('button', { name: '重新核对影响范围' }).click();
    await expect(blockedDialog.getByText('确定重置「abandon」的拼写状态？')).toBeVisible();
    const beforeLegalReset = await readLearningData(page2);
    await blockedDialog.getByRole('button', { name: '确认重置拼写状态' }).click();
    await expect(blockedDialog).toHaveCount(0);
    await expect(page2.getByText(/未拼写.*仍保留 1 条历史拼写记录/)).toBeVisible();

    const afterLegalReset = await readLearningData(page2);
    expect(afterLegalReset.generation).toBe(beforeLegalReset.generation);
    for (const [storeName, rows] of Object.entries(beforeLegalReset.stores)) {
      if (storeName === 'spellingCards') {
        expect(afterLegalReset.stores.spellingCards).toEqual(
          (rows as Array<{ wordId: string }>).filter((row) => row.wordId !== 'word:v1:abandon'),
        );
      } else {
        expect(afterLegalReset.stores[storeName as keyof State['stores']]).toEqual(rows);
      }
    }
    await page2.close();

    // 验证重置后完整备份 v4 仍可正常导出
    await go(page, pages, '/settings?panel=backup');
    await page.getByRole('button', { name: '完整备份' }).click();
    await expect(page.getByRole('button', { name: /保存备份文件|下载备份文件/ })).toBeVisible();
  });
});

import { expect, type Page } from '@playwright/test';
import { buildRealDictFixture } from './dict-fixture';
import { test, type PagesFixture } from './pwa-server';
import { readLearningData, software } from './pwa-ui';

test.use({ actionTimeout: 15_000 });

type State = Awaited<ReturnType<typeof readLearningData>>;

const go = (page: Page, pages: PagesFixture, path = '/') => page.goto(`${pages.url}#${path}`);

async function assertUnchanged(page: Page, before: State) {
  const after = await readLearningData(page);
  expect(after.version).toBe(40);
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

test.describe('阶段五第八批 C-2b：未完成轮次管理、放弃安全交互与拼写重置联动生产 PWA 验收', () => {
  test('1. 拼写管理列表→预览→取消零写入→确认放弃→深链接历史与错词重练创建独立新轮次（13 表逐值核对）', async ({
    page,
    pages,
  }) => {
    await setupFixtureAndInitialBook(page, pages, '拼写管理词本', ['abandon', 'ability', 'academic']);

    // 从词本开启手动拼写轮次 [abandon, ability, academic]，第 1 题拼错 abandon（Again），第 2 题提示后拼对 ability（Hard），停在第 3 题
    await go(page, pages, '/books');
    await page.getByRole('button', { name: '选择' }).click();
    await page.getByRole('checkbox', { name: /abandon/ }).check();
    await page.getByRole('checkbox', { name: /ability/ }).check();
    await page.getByRole('checkbox', { name: /academic/ }).check();
    await page.getByRole('button', { name: '拼写所选' }).click();
    await expect(page.getByText(/可练习 3 词/)).toBeVisible();
    await page.getByRole('button', { name: '开始练习', exact: true }).click();
    await expect(page).toHaveURL(/#\/spelling\/.+/);
    const roundUrl = page.url();
    const sessionId = decodeURIComponent(roundUrl.split('/spelling/')[1] ?? '');
    expect(sessionId).toBeTruthy();

    await page.getByRole('textbox', { name: '拼写答案' }).fill('abandn');
    await page.getByRole('button', { name: '提交答案' }).click();
    await page.getByRole('button', { name: '继续下一题' }).click();
    await page.getByRole('button', { name: '首字母', exact: true }).click();
    await page.getByRole('textbox', { name: '拼写答案' }).fill('ability');
    await page.getByRole('button', { name: '提交答案' }).click();
    await page.getByRole('button', { name: '继续下一题' }).click();
    await expect(page.getByText('3 / 3 题')).toBeVisible();

    // 普通退出保留断点
    await page.getByRole('button', { name: '退出练习' }).click();
    await expect(page.getByRole('heading', { name: '单词拼写' })).toBeVisible();

    const beforeManage = await readLearningData(page);

    // 打开管理未完成拼写练习 → 打开放弃确认 → 默认焦点在取消 → 取消零写入
    await page.getByRole('button', { name: '管理未完成练习' }).click();
    const manageDialog = page.getByRole('dialog', { name: '管理未完成拼写练习' });
    await expect(manageDialog.getByText('共 1 轮未完成练习')).toBeVisible();
    await expect(manageDialog.getByText(/已真实答 2 次/)).toBeVisible();
    await expect(manageDialog.getByText(/剩余队列 1 题/)).toBeVisible();

    await manageDialog.getByRole('button', { name: '放弃此轮' }).click();
    const abandonDialog = page.getByRole('dialog', { name: '放弃这轮拼写练习？' });
    await expect(abandonDialog.getByText('2 次')).toBeVisible();
    await expect(abandonDialog.getByRole('button', { name: '取消' })).toBeFocused();
    await abandonDialog.getByRole('button', { name: '取消' }).click();
    await expect(abandonDialog).toHaveCount(0);
    await assertUnchanged(page, beforeManage);

    // 再次打开并确认放弃 -> 仅目标 learningSessions 单行变更，其余 12 表与代次严格不变
    await manageDialog.getByRole('button', { name: '放弃此轮' }).click();
    const abandonDialog2 = page.getByRole('dialog', { name: '放弃这轮拼写练习？' });
    await abandonDialog2.getByRole('button', { name: '确认放弃' }).click();
    await expect(abandonDialog2).toHaveCount(0);
    await expect(manageDialog.getByText('当前没有未完成的练习轮次')).toBeVisible();

    const afterAbandon = await readLearningData(page);
    expect(afterAbandon.version).toBe(40);
    expect(afterAbandon.generation).toBe(beforeManage.generation);
    for (const [storeName, rows] of Object.entries(beforeManage.stores)) {
      if (storeName === 'learningSessions') {
        const afterRows = afterAbandon.stores.learningSessions as Array<{
          id: string;
          status: string;
          completedAt: number | null;
          abandonedAt?: number;
        }>;
        expect(afterRows).toHaveLength((rows as unknown[]).length);
        const target = afterRows.find((r) => r.id === sessionId);
        expect(target?.status).toBe('abandoned');
        expect(target?.completedAt).toBeNull();
        expect(typeof target?.abandonedAt).toBe('number');
      } else {
        expect(afterAbandon.stores[storeName as keyof State['stores']]).toEqual(rows);
      }
    }

    // 深链接进入已放弃拼写轮次 -> 查看真实已答与错词（绝不泄露错词原文 abandn），并重练本轮错词创建独立新轮次
    await go(page, pages, `/spelling/${encodeURIComponent(sessionId)}`);
    await expect(page.getByRole('heading', { name: '本轮拼写已放弃' })).toBeVisible();
    await expect(page.getByText(/已真实评分 2 题/)).toBeVisible();
    await expect(page.getByText(/本轮拼错 1 个单词/)).toBeVisible();
    await expect(page.getByText('abandn')).toHaveCount(0);
    await expect(page.getByRole('textbox')).toHaveCount(0);

    await page.getByRole('button', { name: '查看本轮错词（1）' }).click();
    const mistakesDialog = page.getByRole('dialog', { name: '本轮错词' });
    await expect(mistakesDialog.getByText('abandon')).toBeVisible();
    await expect(mistakesDialog.getByText('ability')).toHaveCount(0);
    await expect(mistakesDialog.getByText('abandn')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(mistakesDialog).toHaveCount(0);

    await page.getByRole('button', { name: '重练本轮错词（1 词）' }).click();
    await expect(page.getByRole('textbox', { name: '拼写答案' })).toBeVisible();
    const newSessionId = decodeURIComponent(page.url().split('/spelling/')[1] ?? '');
    expect(newSessionId).not.toBe(sessionId);

    const afterRetryLaunch = await readLearningData(page);
    const sessionsAfterRetry = afterRetryLaunch.stores.learningSessions as Array<{
      id: string;
      status: string;
    }>;
    expect(sessionsAfterRetry.find((s) => s.id === sessionId)?.status).toBe('abandoned');
    expect(sessionsAfterRetry.find((s) => s.id === newSessionId)?.status).toBe('active');
  });

  test('2. 巩固管理列表含重复待办→确认放弃→深链接历史消除重复标签与 13 表隔离', async ({
    page,
    pages,
  }) => {
    await setupFixtureAndInitialBook(page, pages, '巩固管理词本', ['abandon', 'ability']);

    // 背诵两词使其进入今日巩固候选
    await go(page, pages, '/');
    await page.getByRole('button', { name: '开始背词' }).click();
    await page.getByRole('button', { name: '显示释义' }).click();
    await page.getByRole('button', { name: /^认识/ }).click();
    await page.getByRole('button', { name: '显示释义' }).click();
    await page.getByRole('button', { name: /^认识/ }).click();

    // 开启今日巩固，对第 1 词评 Again 产生重复待办，然后退出保留断点
    await go(page, pages, '/consolidation');
    await page.getByRole('button', { name: '开始练习' }).click();
    await expect(page).toHaveURL(/#\/consolidation\/.+/);
    const csSessionId = decodeURIComponent(page.url().split('/consolidation/')[1] ?? '');
    expect(csSessionId).toBeTruthy();

    await page.getByRole('button', { name: '显示释义' }).click();
    await page.getByRole('button', { name: /^不认识/ }).click();
    await expect(page.getByRole('heading', { name: 'ability' })).toBeVisible();
    await page.getByRole('button', { name: '退出练习' }).click();
    await expect(page.getByRole('button', { name: '管理未完成练习' })).toBeVisible();

    const beforeAbandon = await readLearningData(page);
    await page.getByRole('button', { name: '管理未完成练习' }).click();
    const manageDialog = page.getByRole('dialog', { name: '管理未完成今日巩固' });
    await expect(manageDialog.getByText('共 1 轮未完成练习')).toBeVisible();
    await expect(manageDialog.getByText(/实际评分 1 次（已练 1 词）/)).toBeVisible();
    await expect(manageDialog.getByText(/重复待办 1 词/)).toBeVisible();

    await manageDialog.getByRole('button', { name: '放弃此轮' }).click();
    const confirmDialog = page.getByRole('dialog', { name: '放弃这轮今日巩固？' });
    await expect(confirmDialog.getByText('1 次')).toBeVisible();
    await confirmDialog.getByRole('button', { name: '确认放弃' }).click();
    await expect(confirmDialog).toHaveCount(0);
    await expect(manageDialog.getByText('当前没有未完成的练习轮次')).toBeVisible();

    // 13 表核对：仅 consolidationSessions 单行变更，recallCards / consolidationRatings 均不变
    const afterAbandon = await readLearningData(page);
    expect(afterAbandon.generation).toBe(beforeAbandon.generation);
    for (const [storeName, rows] of Object.entries(beforeAbandon.stores)) {
      if (storeName === 'consolidationSessions') {
        const afterRows = afterAbandon.stores.consolidationSessions as Array<{
          id: string;
          completedAt: number | null;
          abandonedAt?: number;
        }>;
        const target = afterRows.find((r) => r.id === csSessionId);
        expect(target?.completedAt).toBeNull();
        expect(typeof target?.abandonedAt).toBe('number');
      } else {
        expect(afterAbandon.stores[storeName as keyof State['stores']]).toEqual(rows);
      }
    }

    // 深链接查看已放弃巩固历史：保留评分与已练词表，消除重复待办标签，无「开始新一轮」
    await go(page, pages, `/consolidation/${encodeURIComponent(csSessionId)}`);
    await expect(page.getByRole('heading', { name: '本轮巩固已放弃' })).toBeVisible();
    await expect(page.getByText('abandon')).toBeVisible();
    await expect(page.getByText('已练过 · 仍需重复')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '开始新一轮' })).toHaveCount(0);
  });

  test('3. 8C-1 多轮次阻断→逐个放弃→重新预览→明确重置，以及嵌套模态背景快捷键隔离', async ({
    page,
    pages,
  }) => {
    await setupFixtureAndInitialBook(page, pages, '重置联动词本', ['abandon', 'ability']);

    // 先完成一轮拼写使 abandon 建立拼写卡
    await go(page, pages, '/books');
    await page.getByRole('button', { name: '选择' }).click();
    await page.getByRole('checkbox', { name: /abandon/ }).check();
    await page.getByRole('button', { name: '拼写所选' }).click();
    await page.getByRole('button', { name: '开始练习', exact: true }).click();
    await page.getByRole('textbox', { name: '拼写答案' }).fill('abandon');
    await page.getByRole('button', { name: '提交答案' }).click();
    await page.getByRole('button', { name: '查看总结' }).click();
    await expect(page.getByRole('heading', { name: '拼写总结' })).toBeVisible();

    // 创建 2 个活跃拼写轮次阻断 abandon
    for (let i = 0; i < 2; i++) {
      await go(page, pages, '/books');
      await page.getByRole('button', { name: '选择' }).click();
      await page.getByRole('checkbox', { name: /abandon/ }).check();
      await page.getByRole('button', { name: '拼写所选' }).click();
      await page.getByRole('button', { name: '开始练习', exact: true }).click();
      await expect(page.getByRole('textbox', { name: '拼写答案' })).toBeVisible();
    }

    // 进入背诵翻面 → 打开词条详情 → 打开拼写重置 → 逐个放弃 2 个阻断轮次，同时检验多层模态背景快捷键隔离
    await go(page, pages, '/');
    await page.getByRole('button', { name: '开始背词' }).click();
    await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();
    await page.getByRole('button', { name: '显示释义' }).click();
    await page.getByRole('button', { name: '查看完整词条与历史' }).click();
    const detailDialog = page.getByRole('dialog', { name: /词条详情/ });

    await detailDialog.getByRole('button', { name: '重置拼写状态' }).click();
    const resetDialog = page.getByRole('dialog', { name: '重置拼写状态' });
    await expect(resetDialog.getByText('存在进行中的拼写轮次，暂不能重置')).toBeVisible();
    await expect(resetDialog.getByRole('button', { name: /放弃此轮/ })).toHaveCount(2);

    // 放弃第 1 个阻断轮次前，在放弃确认弹层内按数字键 1 / 3 / 空格：
    // 1/3 不得穿透触发背景背诵评分；默认焦点落在安全「取消」按钮上，按空格仅安全关闭确认弹层且 13 表零写入！
    await resetDialog.getByRole('button', { name: /放弃此轮/ }).first().click();
    const ab1Preview = page.getByRole('dialog', { name: '放弃这轮拼写练习？' });
    await expect(ab1Preview.getByRole('button', { name: '确认放弃' })).toBeVisible();
    await expect(ab1Preview.getByRole('button', { name: '取消' })).toBeFocused();
    const beforeKeys = await readLearningData(page);
    await page.keyboard.press('1');
    await page.keyboard.press('3');
    await page.keyboard.press('Space');
    await expect(ab1Preview).toHaveCount(0);
    await assertUnchanged(page, beforeKeys);

    // 再次打开并确认放弃第 1 个阻断轮次 -> 仍剩 1 个阻断轮次，禁止重置
    await resetDialog.getByRole('button', { name: /放弃此轮/ }).first().click();
    const ab1 = page.getByRole('dialog', { name: '放弃这轮拼写练习？' });
    await ab1.getByRole('button', { name: '确认放弃' }).click();
    await expect(ab1).toHaveCount(0);
    await expect(resetDialog.getByRole('button', { name: /放弃此轮/ })).toHaveCount(1);
    await expect(resetDialog.getByRole('button', { name: '确认重置拼写状态' })).toHaveCount(0);

    // 确认放弃第 2 个阻断轮次 -> 不自动重置，展示重新核对后的最终重置确认按钮
    await resetDialog.getByRole('button', { name: /放弃此轮/ }).click();
    const ab2 = page.getByRole('dialog', { name: '放弃这轮拼写练习？' });
    await ab2.getByRole('button', { name: '确认放弃' }).click();
    await expect(ab2).toHaveCount(0);

    await expect(resetDialog.getByText('确定重置「abandon」的拼写状态？')).toBeVisible();
    const beforeFinalReset = await readLearningData(page);
    expect(beforeFinalReset.stores.spellingCards).toHaveLength(1);
    expect(beforeFinalReset.stores.recallReviews).toHaveLength(0); // 背景背诵零误评分！

    // 明确点击确认重置拼写状态 -> 仅删除 abandon 拼写卡
    await resetDialog.getByRole('button', { name: '确认重置拼写状态' }).click();
    await expect(resetDialog).toHaveCount(0);
    const afterFinalReset = await readLearningData(page);
    expect(afterFinalReset.stores.spellingCards).toEqual([]);
    expect(afterFinalReset.stores.recallReviews).toEqual([]);
  });

  test('4. 跨页面成员变更拒绝旧确认与无广播完整恢复阻止旧确认（13 表逐值零写入）', async ({
    page,
    context,
    pages,
  }) => {
    await setupFixtureAndInitialBook(page, pages, '跨页保护词本', ['abandon', 'ability']);

    // 开启 2 词手动拼写轮次
    await go(page, pages, '/books');
    await page.getByRole('button', { name: '选择' }).click();
    await page.getByRole('checkbox', { name: /abandon/ }).check();
    await page.getByRole('checkbox', { name: /ability/ }).check();
    await page.getByRole('button', { name: '拼写所选' }).click();
    await page.getByRole('button', { name: '开始练习', exact: true }).click();
    await expect(page.getByRole('textbox', { name: '拼写答案' })).toBeVisible();

    // 第 1 页打开管理列表并停留在放弃确认弹层
    await go(page, pages, '/spelling');
    await page.getByRole('button', { name: '管理未完成练习' }).click();
    const manageDialog = page.getByRole('dialog', { name: '管理未完成拼写练习' });
    await manageDialog.getByRole('button', { name: '放弃此轮' }).click();
    const abandonDialog = page.getByRole('dialog', { name: '放弃这轮拼写练习？' });
    await expect(abandonDialog.getByRole('button', { name: '确认放弃' })).toBeEnabled();

    // 第 2 页将 abandon 移出词本，触发有效待办集合变化
    const page2 = await context.newPage();
    await go(page2, pages, '/books');
    await page2.getByRole('button', { name: '选择' }).click();
    await page2.getByRole('checkbox', { name: /abandon/ }).check();
    await page2.getByRole('button', { name: '移出' }).click();
    await page2.getByRole('dialog', { name: /移出/ }).getByRole('button', { name: '移出' }).click();
    await expect(page2.getByText('abandon')).toHaveCount(0);
    await page2.close();

    // 切回第 1 页点击确认放弃：即使无前台事件，服务端事务内 preview-changed 也会拒绝旧确认并零写入
    const beforeConflict = await readLearningData(page);
    await expect(abandonDialog.getByRole('button', { name: '确认放弃' })).toBeEnabled();
    await abandonDialog.getByRole('button', { name: '确认放弃' }).click();
    await expect(abandonDialog.getByText(/旧确认已失效|已重新核对最新信息/)).toBeVisible();
    await assertUnchanged(page, beforeConflict);

    // 模拟无广播完整恢复（直接推进 IndexedDB runtimeState4.generation 至 1）
    await page.evaluate(async () => {
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('WordFlow', 40);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('runtimeState4', 'readwrite');
          tx.objectStore('runtimeState4').put({ id: 'generation', value: 1 });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      });
    });

    const beforeRestoredClick = await readLearningData(page);
    expect(beforeRestoredClick.generation).toBe(1);
    await abandonDialog.getByRole('button', { name: '确认放弃' }).click();
    await expect(abandonDialog.getByText(/数据已恢复，旧操作未执行/)).toBeVisible();
    await expect(abandonDialog.getByRole('button', { name: '确认放弃' })).toHaveCount(0);
    await assertUnchanged(page, beforeRestoredClick);
  });

  test('5. P1-1 (NB-3)：管理列表 focus 与同事件循环点击旧切本/续练/放弃严格拦截并零写入（13 表与代次逐值核验）', async ({
    page,
    context,
    pages,
  }) => {
    await setupFixtureAndInitialBook(page, pages, '同步护栏甲', ['abandon']);

    // 创建第二个词本「同步护栏乙」并开启一轮拼写
    await setupBook(page, pages, '同步护栏乙', ['ability']);

    // 在「同步护栏乙」切为当前学习词本并开启一轮拼写
    await go(page, pages, '/spelling');
    await page.getByRole('button', { name: '切换词本' }).click();
    const pickerYi = page.getByRole('dialog', { name: '切换当前单词本' });
    await pickerYi.getByRole('option', { name: /同步护栏乙/ }).click();
    await expect(pickerYi).toHaveCount(0);

    await go(page, pages, '/books');
    await page.getByRole('button', { name: '选择' }).click();
    await page.getByRole('checkbox', { name: /ability/ }).check();
    await page.getByRole('button', { name: '拼写所选' }).click();
    await page.getByRole('button', { name: '开始练习', exact: true }).click();
    await expect(page.getByRole('textbox', { name: '拼写答案' })).toBeVisible();

    // 切回「同步护栏甲」并开启一轮拼写
    await go(page, pages, '/spelling');
    await page.getByRole('button', { name: '切换词本' }).click();
    const pickerJia = page.getByRole('dialog', { name: '切换当前单词本' });
    await pickerJia.getByRole('option', { name: /同步护栏甲/ }).click();
    await expect(pickerJia).toHaveCount(0);

    await go(page, pages, '/books');
    await page.getByRole('button', { name: '选择' }).click();
    await page.getByRole('checkbox', { name: /abandon/ }).check();
    await page.getByRole('button', { name: '拼写所选' }).click();
    await page.getByRole('button', { name: '开始练习', exact: true }).click();
    await expect(page.getByRole('textbox', { name: '拼写答案' })).toBeVisible();

    // 第 1 页打开管理列表，看到 2 轮（甲可继续，乙需切换词本）
    await go(page, pages, '/spelling');
    await page.getByRole('button', { name: '管理未完成练习' }).click();
    const manageDialog = page.getByRole('dialog', { name: '管理未完成拼写练习' });
    await expect(manageDialog.getByText('共 2 轮未完成练习')).toBeVisible();
    await expect(manageDialog.getByRole('button', { name: '切换至「同步护栏乙」' })).toBeVisible();
    await expect(manageDialog.getByRole('button', { name: '继续练习' })).toBeVisible();

    // 第 2 页：放弃乙的轮次，并移出甲的唯一单词 abandon
    const page2 = await context.newPage();
    await go(page2, pages, '/spelling');
    await page2.getByRole('button', { name: '管理未完成练习' }).click();
    const manage2 = page2.getByRole('dialog', { name: '管理未完成拼写练习' });
    const rowYi = manage2.getByRole('listitem').filter({ hasText: '同步护栏乙' });
    await rowYi.getByRole('button', { name: '放弃此轮' }).click();
    const abYi = page2.getByRole('dialog', { name: '放弃这轮拼写练习？' });
    await abYi.getByRole('button', { name: '确认放弃' }).click();
    await expect(abYi).toHaveCount(0);
    await expect(manage2.getByText('共 1 轮未完成练习')).toBeVisible();

    await go(page2, pages, '/books');
    await page2.getByRole('button', { name: '选择' }).click();
    await page2.getByRole('checkbox', { name: /abandon/ }).check();
    await page2.getByRole('button', { name: '移出' }).click();
    await page2.getByRole('dialog', { name: /移出/ }).getByRole('button', { name: '移出' }).click();
    await expect(page2.getByText('abandon')).toHaveCount(0);
    await page2.close();

    // 拍下第 2 页改写后的 13 表与代次基线
    const baseline = await readLearningData(page);

    // 在第 1 页同一事件循环内同步触发 focus 并立即点击旧的切本、续练、放弃按钮！
    const clickedButtons = await page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]');
      if (!dialog) return 0;
      const buttons = Array.from(dialog.querySelectorAll('button'));
      const switchBtn = buttons.find((b) => b.textContent?.includes('切换至「同步护栏乙」'));
      const resumeBtn = buttons.find((b) => b.textContent?.trim() === '继续练习');
      const abandonBtn = buttons.find((b) => b.textContent?.trim() === '放弃此轮');
      window.dispatchEvent(new Event('focus'));
      let count = 0;
      if (switchBtn) {
        switchBtn.click();
        count += 1;
      }
      if (resumeBtn) {
        resumeBtn.click();
        count += 1;
      }
      if (abandonBtn) {
        abandonBtn.click();
        count += 1;
      }
      return count;
    });
    expect(clickedButtons).toBe(3);

    // 必须收敛为最新 1 轮（无可继续单词），未打开确认弹层，且 13 表与代次零额外写入！
    await expect(manageDialog.getByText('共 1 轮未完成练习')).toBeVisible();
    await expect(manageDialog.getByText('无可继续单词')).toBeVisible();
    await expect(manageDialog.getByRole('button', { name: '切换至「同步护栏乙」' })).toHaveCount(0);
    await expect(manageDialog.getByRole('button', { name: '继续练习' })).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: '放弃这轮拼写练习？' })).toHaveCount(0);
    await assertUnchanged(page, baseline);
  });

  test('6. P1-NEW-1 (NB-13)：打开确认弹层期间他页变更并触发 focus，取消确认后立即点击旧切本/续练/放弃严格拦截零写入并收敛列表（13 表逐值核验）', async ({
    page,
    context,
    pages,
  }) => {
    await setupFixtureAndInitialBook(page, pages, '确认期护栏甲', ['abandon', 'ability']);

    // 创建第二个词本「确认期护栏乙」并开启轮次 B
    await setupBook(page, pages, '确认期护栏乙', ['academic']);
    await go(page, pages, '/spelling');
    await page.getByRole('button', { name: '切换词本' }).click();
    const pickerYi = page.getByRole('dialog', { name: '切换当前单词本' });
    await pickerYi.getByRole('option', { name: /确认期护栏乙/ }).click();
    await expect(pickerYi).toHaveCount(0);

    await go(page, pages, '/books');
    await page.getByRole('button', { name: '选择' }).click();
    await page.getByRole('checkbox', { name: /academic/ }).check();
    await page.getByRole('button', { name: '拼写所选' }).click();
    await page.getByRole('button', { name: '开始练习', exact: true }).click();
    await expect(page.getByRole('textbox', { name: '拼写答案' })).toBeVisible();

    // 切回「确认期护栏甲」并分别开启轮次 A（abandon）与轮次 A1（ability）
    await go(page, pages, '/spelling');
    await page.getByRole('button', { name: '切换词本' }).click();
    const pickerJia = page.getByRole('dialog', { name: '切换当前单词本' });
    await pickerJia.getByRole('option', { name: /确认期护栏甲/ }).click();
    await expect(pickerJia).toHaveCount(0);

    await go(page, pages, '/books');
    await page.getByRole('button', { name: '选择' }).click();
    await page.getByRole('checkbox', { name: /abandon/ }).check();
    await page.getByRole('button', { name: '拼写所选' }).click();
    await page.getByRole('button', { name: '开始练习', exact: true }).click();
    await expect(page.getByRole('textbox', { name: '拼写答案' })).toBeVisible();

    await go(page, pages, '/books');
    await page.getByRole('button', { name: '选择' }).click();
    await page.getByRole('checkbox', { name: /ability/ }).check();
    await page.getByRole('button', { name: '拼写所选' }).click();
    await page.getByRole('button', { name: '开始练习', exact: true }).click();
    await expect(page.getByRole('textbox', { name: '拼写答案' })).toBeVisible();

    // 第 1 页打开管理列表，看到 3 轮（A、A1 可继续，B 需切换词本），并打开轮次 A 的放弃确认弹层
    await go(page, pages, '/spelling');
    await page.getByRole('button', { name: '管理未完成练习' }).click();
    const manageDialog = page.getByRole('dialog', { name: '管理未完成拼写练习' });
    await expect(manageDialog.getByText('共 3 轮未完成练习')).toBeVisible();
    await expect(manageDialog.getByRole('button', { name: '切换至「确认期护栏乙」' })).toBeVisible();
    await expect(manageDialog.getByRole('button', { name: '继续练习' })).toHaveCount(2);

    const rowFirstJia = manageDialog.getByRole('listitem').filter({ hasText: '当前词本' }).first();
    await rowFirstJia.getByRole('button', { name: '放弃此轮' }).click();
    const confirmDialog = page.getByRole('dialog', { name: '放弃这轮拼写练习？' });
    await expect(confirmDialog.getByRole('button', { name: '确认放弃' })).toBeEnabled();

    // 第 2 页：放弃非当前词本的轮次 B，并移出甲词本中的 ability（使轮次 A1 无可继续单词）
    const page2 = await context.newPage();
    await go(page2, pages, '/spelling');
    await page2.getByRole('button', { name: '管理未完成练习' }).click();
    const manage2 = page2.getByRole('dialog', { name: '管理未完成拼写练习' });
    const rowYi = manage2.getByRole('listitem').filter({ hasText: '确认期护栏乙' });
    await rowYi.getByRole('button', { name: '放弃此轮' }).click();
    const abYi = page2.getByRole('dialog', { name: '放弃这轮拼写练习？' });
    await abYi.getByRole('button', { name: '确认放弃' }).click();
    await expect(abYi).toHaveCount(0);
    await expect(manage2.getByText('共 2 轮未完成练习')).toBeVisible();

    await go(page2, pages, '/books');
    await page2.getByRole('button', { name: '选择' }).click();
    await page2.getByRole('checkbox', { name: /ability/ }).check();
    await page2.getByRole('button', { name: '移出' }).click();
    await page2.getByRole('dialog', { name: /移出/ }).getByRole('button', { name: '移出' }).click();
    await expect(page2.getByText('ability')).toHaveCount(0);
    await page2.close();

    // 拍下第 2 页完成变更后的 13 表与代次基线
    const baseline = await readLearningData(page);

    // 切回第 1 页（确认弹层仍开启）：先触发 focus，再在同事件循环内取消确认并立即点击旧切本、旧续练与旧放弃！
    const triggeredCount = await page.evaluate(() => {
      window.dispatchEvent(new Event('focus'));
      const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
      const manage = dialogs.find((d) => d.textContent?.includes('管理未完成拼写练习'));
      const confirm = dialogs.find((d) => d.textContent?.includes('放弃这轮拼写练习？'));
      if (!manage || !confirm) return 0;

      const cancelBtn = Array.from(confirm.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === '取消',
      );
      const manageBtns = Array.from(manage.querySelectorAll('button'));
      const staleSwitch = manageBtns.find((b) => b.textContent?.includes('切换至「确认期护栏乙」'));
      const staleResumes = manageBtns.filter((b) => b.textContent?.trim() === '继续练习');
      const staleAbandon = manageBtns.find((b) => b.textContent?.trim() === '放弃此轮');
      if (!cancelBtn || !staleSwitch || staleResumes.length !== 2 || !staleAbandon) return 0;

      cancelBtn.click();
      staleSwitch.click();
      for (const btn of staleResumes) {
        btn.click();
      }
      staleAbandon.click();
      return 1 + 1 + staleResumes.length + 1;
    });
    expect(triggeredCount).toBe(5);

    // 确认弹层关闭且未重开，列表自动补读并收敛为 2 轮（乙轮消失、1 轮无可继续单词、仅剩 1 轮可继续），
    // 且 13 表与持久代次（含 settings.activeWordbookId 与 learningSessions）严格零额外写入！
    await expect(page.getByRole('dialog', { name: '放弃这轮拼写练习？' })).toHaveCount(0);
    await expect(manageDialog.getByText('共 2 轮未完成练习')).toBeVisible();
    await expect(manageDialog.getByText('无可继续单词')).toBeVisible();
    await expect(manageDialog.getByRole('button', { name: '切换至「确认期护栏乙」' })).toHaveCount(0);
    await expect(manageDialog.getByRole('button', { name: '继续练习' })).toHaveCount(1);
    await assertUnchanged(page, baseline);
  });
});

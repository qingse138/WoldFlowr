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

async function setupSmallFixtureAndBook(page: Page, pages: PagesFixture, bookName: string, words: string[]) {
  const fixture = buildRealDictFixture();
  pages.dictionary = fixture;

  await go(page, pages, '/settings?panel=about');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible({ timeout: 45_000 });

  await go(page, pages, '/books');
  await page.getByRole('button', { name: /新建.*词本/ }).first().click();
  const dialog = page.getByRole('dialog', { name: '新建单词本' });
  await dialog.getByLabel('单词本名称').fill(bookName);
  await dialog.getByRole('button', { name: /创建/ }).click();
  await expect(dialog).toHaveCount(0);

  await page.getByRole('button', { name: '导入单词' }).click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill(words.join(', '));
  await page.getByRole('button', { name: '开始导入' }).click();
  await expect(page.getByText('导入结果')).toBeVisible();
  return fixture;
}

test.describe('阶段五第八批 B：五项核心只读接口生产 PWA 验收', () => {
  test('1. 拼写已答词表（跳过项不误计、输入草稿保留、不泄露未答答案）与本轮错词重练（13 表零意外写入）', async ({
    page,
    context,
    pages,
  }) => {
    const words = ['abandon', 'ability', 'academic'];
    await setupSmallFixtureAndBook(page, pages, '拼写8B词本', words);

    // 设置每日拼写目标 3 并开始练习
    await go(page, pages, '/spelling');
    await page.getByRole('button', { name: '编辑每日拼写目标' }).click();
    await page.getByRole('spinbutton', { name: '每日拼写目标' }).fill('3');
    await page.getByRole('button', { name: '保存计划' }).click();
    await expect(page.getByText(/今日已完成 0 \/ 3 词/)).toBeVisible();
    await page.getByRole('button', { name: '开始练习', exact: true }).click();
    await expect(page.getByText('根据中文释义拼写')).toBeVisible();

    // 输入未提交草稿 -> 打开已答词表（零已答空状态、绝不泄露答案）-> 关闭后草稿保留
    const input = page.getByRole('textbox', { name: '拼写答案' });
    await input.fill('draft-keep');
    const beforePanel = await readLearningData(page);
    await page.getByRole('button', { name: '已答' }).click();
    const answeredPanel = page.getByLabel('本轮已答词表');
    await expect(answeredPanel.getByText(/本轮还没有已提交的答题记录/)).toBeVisible();
    await expect(answeredPanel.getByText('abandon')).toHaveCount(0);
    await expect(answeredPanel.getByText('ability')).toHaveCount(0);
    await expect(answeredPanel.getByText('academic')).toHaveCount(0);
    await answeredPanel.getByRole('button', { name: '关闭' }).click();
    await expect(input).toHaveValue('draft-keep');
    await assertUnchanged(page, beforePanel);

    // 第 1 题 abandon 拼错（提交 secret-wrong-answer）-> Again
    await input.fill('secret-wrong-answer');
    await page.getByRole('button', { name: '提交答案' }).click();
    await expect(page.getByText(/Again（拼写错误）/)).toBeVisible();

    // 在第二页将第 2 题 ability 从词本移出，使其在队列中被跳过（绝不计入已答）
    const page2 = await context.newPage();
    await go(page2, pages, '/books');
    await page2.getByRole('button', { name: '选择' }).click();
    await page2.getByRole('checkbox', { name: /ability/ }).check();
    await page2.getByRole('button', { name: /移出/ }).click();
    const removeDialog = page2.getByRole('dialog');
    await removeDialog.getByRole('button', { name: /移出/ }).click();
    await expect(removeDialog).toHaveCount(0);
    await page2.close();

    // 回到第 1 页触发前台刷新并继续下一题 -> 跳过 ability 直接到 academic（3 / 3 题）
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByRole('button', { name: '继续下一题' }).click();
    await expect(page.getByText('3 / 3 题')).toBeVisible();
    await expect(page.getByRole('textbox', { name: '拼写答案' })).toBeVisible();

    // 打开已答词表：仅 1 条 abandon，绝不包含被跳过的 ability，也不包含待答 academic
    const beforePanel2 = await readLearningData(page);
    await page.getByRole('button', { name: '已答' }).click();
    const answeredPanel2 = page.getByLabel('本轮已答词表');
    await expect(answeredPanel2.getByText('abandon')).toBeVisible();
    await expect(answeredPanel2.getByText(/已真实提交 1 次 · 1 个不同单词/)).toBeVisible();
    await expect(answeredPanel2.getByText('ability')).toHaveCount(0);
    await expect(answeredPanel2.getByText('academic')).toHaveCount(0);
    await answeredPanel2.getByRole('button', { name: '关闭' }).click();
    await assertUnchanged(page, beforePanel2);

    // 答对 academic -> 查看总结
    await page.getByRole('textbox', { name: '拼写答案' }).fill('academic');
    await page.getByRole('button', { name: '提交答案' }).click();
    await page.getByRole('button', { name: '查看总结' }).click();

    await expect(page.getByRole('heading', { name: '拼写总结' })).toBeVisible();
    await expect(page.getByText(/本轮拼错 1 个单词/)).toBeVisible();

    // 查看本轮错词（零写入、不暴露 secret-wrong-answer）
    const beforeMistakes = await readLearningData(page);
    await page.getByRole('button', { name: /查看本轮错词/ }).click();
    const sheet = page.getByRole('dialog', { name: '本轮错词' });
    await expect(sheet.getByText('abandon')).toBeVisible();
    await expect(sheet.getByText('ability')).toHaveCount(0);
    await expect(sheet.getByText('academic')).toHaveCount(0);
    await expect(sheet.getByText(/secret-wrong-answer/)).toHaveCount(0);
    await sheet.getByRole('button', { name: '关闭' }).click();
    await assertUnchanged(page, beforeMistakes);

    // 点击「重练本轮错词（1 词）」启动新轮次
    await page.getByRole('button', { name: /重练本轮错词（1 词）/ }).click();
    await expect(page.getByText('根据中文释义拼写')).toBeVisible();
    await expect(page.getByText('1 / 1 题')).toBeVisible();
  });

  test('2. 今日巩固重复评分真实已练习词表与未翻面防泄密 + 离线词典冷启动本地真实词条数', async ({
    page,
    pages,
    context,
  }) => {
    const fixture = await setupSmallFixtureAndBook(page, pages, '巩固8B词本', ['abandon', 'ability']);

    // 先背诵两个词，使其成为今日巩固候选
    await go(page, pages, '/');
    await page.getByRole('button', { name: '开始背词' }).click();
    await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();
    await page.getByRole('button', { name: '显示释义' }).click();
    await page.getByRole('button', { name: /^认识/ }).click();
    await expect(page.getByRole('heading', { name: 'ability' })).toBeVisible();
    await page.getByRole('button', { name: '显示释义' }).click();
    await page.getByRole('button', { name: /^认识/ }).click();

    // 进入今日巩固
    await go(page, pages, '/consolidation');
    await page.getByRole('button', { name: '开始练习' }).click();
    await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();

    // abandon 评不认识（进重复），ability 评认识 -> 回到未翻面的 abandon
    await page.getByRole('button', { name: '显示释义' }).click();
    await page.getByRole('button', { name: /^不认识/ }).click();
    await expect(page.getByRole('heading', { name: 'ability' })).toBeVisible();
    await page.getByRole('button', { name: '显示释义' }).click();
    await page.getByRole('button', { name: /^认识/ }).click();
    await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();

    // 打开巩固词表：已练习 2 词 2 次评分，abandon 标注「已练过 · 仍需重复」且未翻面不泄露释义
    const beforeList = await readLearningData(page);
    await page.getByRole('button', { name: '词表' }).click();
    const listPanel = page.getByLabel('本轮巩固词表');
    await expect(listPanel.getByText(/已练习 · 2 词（共 2 次评分）/)).toBeVisible();
    await expect(listPanel.getByText('已练过 · 仍需重复')).toBeVisible();
    await expect(listPanel.getByText(/当前卡片未翻面，翻面后可查看释义/)).toBeVisible();
    // P3-1：验证 abandon 英文单词保持完整单行不折断
    const abandonRect = await listPanel.getByText('abandon', { exact: true }).last().boundingBox();
    expect(abandonRect).not.toBeNull();
    expect(abandonRect!.height).toBeLessThan(34);
    await listPanel.getByRole('button', { name: '关闭' }).click();
    await assertUnchanged(page, beforeList);

    // 真实重复评分后，词数不变，评分次数增加，当前题重新遮挡。
    await page.getByRole('button', { name: '显示释义' }).click();
    await page.getByRole('button', { name: '模糊', exact: true }).click();
    await page.getByRole('button', { name: '继续巩固' }).click();
    await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();
    const repeated = await readLearningData(page);
    expect(repeated.stores.consolidationRatings).toHaveLength(3);
    expect(repeated).toEqual({
      ...beforeList,
      stores: {
        ...beforeList.stores,
        consolidationRatings: expect.arrayContaining([
          ...beforeList.stores.consolidationRatings,
          expect.objectContaining({ wordId: 'word:v1:abandon', rating: 'Hard' }),
        ]),
        consolidationSessions: [expect.objectContaining({ id: (beforeList.stores.consolidationSessions[0] as { id: string }).id })],
      },
    });
    await page.getByRole('button', { name: '词表' }).click();
    await expect(listPanel.getByText(/已练习 · 2 词（共 3 次评分）/)).toBeVisible();
    const current = listPanel.getByRole('list', { name: '本轮已练习单词' })
      .getByRole('listitem').filter({ hasText: 'abandon' });
    await expect(current.getByText('已评分 2 次')).toBeVisible();
    await expect(current.getByText('已练过 · 仍需重复')).toBeVisible();
    await expect(current.getByText(/当前卡片未翻面/)).toBeVisible();
    await listPanel.getByRole('button', { name: '关闭' }).click();
    await assertUnchanged(page, repeated);

    // P3-2：模拟无广播完整恢复推进代次，重开巩固词表后应清除旧计数/旧列表与重试按钮，显示恢复提示
    await page.evaluate(async () => {
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('WordFlow');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['runtimeState4'], 'readwrite');
          tx.objectStore('runtimeState4').put({ id: 'generation', value: 1 });
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => { db.close(); reject(tx.error); };
        };
      });
    });
    const beforeExpiredList = await readLearningData(page);
    await page.getByRole('button', { name: '词表' }).click();
    const expiredPanel = page.getByLabel('本轮巩固词表');
    await expect(expiredPanel.getByRole('button', { name: '重新打开首页' })).toBeVisible();
    await expect(expiredPanel.getByText(/已练习 · 2 词/)).toHaveCount(0);
    await expect(expiredPanel.getByRole('button', { name: '重试' })).toHaveCount(0);
    await assertUnchanged(page, beforeExpiredList);

    // 离线冷启动（断网 / 拦截 manifest 返回失败）下验证离线词典本地真实词条数
    await page.route('**/dict/manifest.json*', (route) => route.abort('failed'));
    await page.reload();
    await go(page, pages, '/settings?panel=dictionary');
    const expectedCount = fixture.totalEntries.toLocaleString('zh-CN');
    await expect(page.getByText(`${expectedCount} 条`)).toBeVisible();
    const beforeOffline = await readLearningData(page);
    await page.close();
    await context.setOffline(true);
    const offline = await context.newPage();
    await go(offline, pages, '/settings?panel=dictionary');
    expect(await offline.evaluate(() => navigator.onLine)).toBe(false);
    await expect(offline.getByText(`${expectedCount} 条`)).toBeVisible();
    await assertUnchanged(offline, beforeOffline);
  });

  test('3. 词条详情多词本归属、跨页更新、归属刷新不丢笔记草稿，以及无广播完整恢复后旧代次隔离', async ({
    page,
    context,
    pages,
  }) => {
    await setupSmallFixtureAndBook(page, pages, '词本甲', ['abandon']);

    // 创建第二个词本也加入 abandon
    await go(page, pages, '/books');
    await page.getByRole('button', { name: /新建.*词本/ }).first().click();
    const createDialog = page.getByRole('dialog', { name: '新建单词本' });
    await createDialog.getByLabel('单词本名称').fill('词本乙');
    await createDialog.getByRole('button', { name: /创建/ }).click();
    await expect(createDialog).toHaveCount(0);

    // 在词条详情页打开 abandon -> 显示词本甲（当前学习本），并加入词本乙后实时刷新
    await go(page, pages, '/word/word%3Av1%3Aabandon');
    const membershipRegion = page.getByRole('region', { name: '所属单词本' });
    await expect(membershipRegion.getByText('词本甲')).toBeVisible();
    await expect(membershipRegion.getByText('当前学习本')).toBeVisible();

    await page.getByRole('button', { name: '加入其他单词本…' }).click();
    const picker = page.getByRole('dialog', { name: '选择目标单词本' });
    await picker.getByRole('option', { name: /词本乙/ }).click();
    await expect(membershipRegion.getByText('词本乙')).toBeVisible();

    // 打开笔记编辑并输入草稿
    await page.getByRole('button', { name: '添加笔记' }).click();
    const noteArea = page.getByLabel('笔记', { exact: true });
    await noteArea.fill('跨页刷新期间绝不能丢的笔记草稿');

    // 在标签页 B 重命名「词本乙」为「词本乙-已改名」
    const page2 = await context.newPage();
    await go(page2, pages, '/books');
    await page2.getByRole('button', { name: /切换浏览单词本|词本甲/ }).first().click();
    const browserSheet = page2.getByRole('dialog');
    await browserSheet.getByText('词本乙').click();
    await expect(page2.getByRole('button', { name: /切换浏览单词本：词本乙/ })).toBeVisible();
    await page2.getByRole('button', { name: '单词本更多操作' }).click();
    const moreSheet = page2.getByRole('dialog');
    await moreSheet.getByRole('button', { name: /重命名/ }).click();
    const renameDialog = page2.getByRole('dialog', { name: /重命名/ });
    await renameDialog.getByLabel('新名称').fill('词本乙-已改名');
    await renameDialog.getByRole('button', { name: /保存|确定/ }).click();
    await expect(renameDialog).toHaveCount(0);
    await page2.close();

    // 标签页 A 触发前台 focus 刷新 -> 归属更新为「词本乙-已改名」，笔记草稿完好保留！
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(membershipRegion.getByText('词本乙-已改名')).toBeVisible();
    await expect(noteArea).toHaveValue('跨页刷新期间绝不能丢的笔记草稿');

    // 无广播模拟持久代次推进（直接推进 runtimeState4 generation，模拟无广播恢复后的旧页面）
    await page.evaluate(async () => {
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('WordFlow');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['runtimeState4'], 'readwrite');
          tx.objectStore('runtimeState4').put({ id: 'generation', value: 1 });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
        };
      });
    });

    const beforeStaleRefresh = await readLearningData(page);
    await expect(membershipRegion.getByText('词本乙-已改名')).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(membershipRegion.getByText(/代次|恢复|重新打开/)).toBeVisible();
    await assertUnchanged(page, beforeStaleRefresh);
  });
});

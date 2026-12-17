import { expect, type Locator, type Page } from '@playwright/test';
import { isDeepStrictEqual } from 'node:util';
import { buildRealDictFixture } from './dict-fixture';
import { test, type PagesFixture } from './pwa-server';
import { readLearningData, software } from './pwa-ui';
import type { BackupTables } from '../src/types/backup';

test.use({ actionTimeout: 15_000 });

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1180, height: 820 };
const AT = new Date('2028-01-03T14:00:00').getTime();

const go = (page: Page, pages: PagesFixture, path = '/') => page.goto(pages.url + '#' + path);
const button = (root: Page | Locator, name: string | RegExp) =>
  root.getByRole('button', { name, exact: typeof name === 'string' });

type State = Awaited<ReturnType<typeof readLearningData>>;

function rows<K extends keyof BackupTables>(state: State, key: K): BackupTables[K] {
  return state.stores[key] as BackupTables[K];
}

function changedTables(a: State, b: State): string[] {
  return Object.keys(a.stores)
    .filter((key) => !isDeepStrictEqual(a.stores[key], b.stores[key]))
    .sort();
}

async function assertUnchanged(page: Page, before: State) {
  expect(Object.keys(before.stores)).toHaveLength(13);
  expect(await readLearningData(page)).toEqual(before);
}

async function createNamedBook(page: Page, pages: PagesFixture, name: string, words: string) {
  await go(page, pages, '/books');
  const createBtn = page.getByRole('button', { name: /新建.*词本/ }).first();
  await createBtn.click();
  const dialog = page.getByRole('dialog', { name: '新建单词本' });
  await dialog.getByLabel('单词本名称').fill(name);
  await dialog.getByRole('button', { name: /创建/ }).click();
  await expect(dialog).toHaveCount(0);

  if (words.trim()) {
    await page.getByRole('button', { name: '导入单词' }).click();
    await page.getByRole('radio', { name: '批量粘贴' }).click();
    await page.getByLabel('粘贴单词列表').fill(words);
    await page.getByRole('button', { name: '开始导入' }).click();
    await expect(page.getByText('导入结果')).toBeVisible();
  }
}

async function setupBookWithWords(page: Page, pages: PagesFixture, name = '测试本', words = 'abandon, ability, academic') {
  pages.dictionary = buildRealDictFixture();
  await page.setViewportSize(PHONE);
  await page.clock.setFixedTime(AT);
  await go(page, pages, '/settings?panel=about');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await createNamedBook(page, pages, name, words);
  await go(page, pages);
  await expect(button(page, '开始背词')).toBeEnabled();
}

test('背诵：快捷键防误评、窄屏抽屉隔离、轻量笔记仅写 wordNotes、重复当前词隔离与总结页零写入导航', async ({
  page,
  pages,
}) => {
  await setupBookWithWords(page, pages, '背诵主本', 'abandon, ability, academic');

  await button(page, '开始背词').click();
  await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();

  // 1. 未翻面按数字键 1-4 -> 零写入
  const beforeKeys = await readLearningData(page);
  await page.keyboard.press('3');
  await page.keyboard.press('4');
  await assertUnchanged(page, beforeKeys);

  // 2. 窄屏词表抽屉打开时按空格与数字 -> 零翻面、零写入
  await button(page, '词表').click();
  const drawer = page.getByRole('dialog', { name: '本轮词表' });
  await expect(drawer).toBeVisible();
  await page.keyboard.press('Space');
  await page.keyboard.press('3');
  await expect(button(page, /^认识/)).toHaveCount(0);
  await assertUnchanged(page, beforeKeys);
  await button(drawer, '关闭').click();
  await expect(drawer).toHaveCount(0);

  // 3. 切宽屏保留当前状态；关闭抽屉后焦点回到「词表」按钮，blur 后按空格翻面 -> 添加笔记（只修改 wordNotes，不推进队列）
  await page.setViewportSize(DESKTOP);
  await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Space');
  await expect(button(page, /^认识/)).toBeVisible();

  const beforeNote = await readLearningData(page);
  await button(page, '添加笔记').click();
  const noteDialog = page.getByRole('dialog', { name: /我的笔记/ });
  await expect(noteDialog).toBeVisible();
  await noteDialog.getByLabel('笔记').fill('考研高频放弃助记');
  await noteDialog.getByLabel('我的例句（每行一句）').fill('Never abandon your dream.');
  // 在笔记输入期间按数字键不触发评分
  await page.keyboard.press('3');
  await button(noteDialog, '保存笔记').click();
  await expect(noteDialog).toHaveCount(0);
  await expect(page.getByText('考研高频放弃助记')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();

  const afterNote = await readLearningData(page);
  expect(changedTables(beforeNote, afterNote)).toEqual(['wordNotes']);
  expect(afterNote.generation).toBe(beforeNote.generation);
  expect(rows(afterNote, 'wordNotes')).toHaveLength(1);
  expect(rows(afterNote, 'wordNotes')[0].text).toBe('考研高频放弃助记');
  expect(rows(afterNote, 'wordNotes')[0].examples).toEqual(['Never abandon your dream.3']);

  // 4. 快捷键 1(Again) -> ability(3) -> academic(3) -> abandon 重现为当前词
  await page.keyboard.press('1');
  await expect(page.getByRole('heading', { name: 'ability' })).toBeVisible();
  await page.keyboard.press('Space');
  await expect(button(page, /^认识/)).toBeVisible();
  await page.keyboard.press('3');
  await expect(page.getByRole('heading', { name: 'academic' })).toBeVisible();
  await page.keyboard.press('Space');
  await expect(button(page, /^认识/)).toBeVisible();
  await page.keyboard.press('3');
  await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();

  // 5. 打开宽屏词表：当前重复词 abandon 未翻面隔离；已答词展示简短释义与词条弹层，全程零写入
  const beforeList = await readLearningData(page);
  await button(page, '词表').click();
  const sidePanel = page.getByRole('complementary', { name: '本轮词表' });
  await expect(sidePanel).toBeVisible();
  await expect(sidePanel.getByText('正在作答本词，翻面后可查看释义与词条。')).toBeVisible();
  await expect(sidePanel.getByText(/能力/)).toBeVisible();

  await sidePanel.getByRole('button', { name: '查看词条' }).first().click();
  const detailSheet = page.getByRole('dialog', { name: /词条详情/ });
  await expect(detailSheet).toBeVisible();
  await button(detailSheet, '关闭').click();
  await expect(detailSheet).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();
  await assertUnchanged(page, beforeList);

  // 6. 完成 abandon -> 总结页验证「今日巩固」「拼写练习」纯导航零写入
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Space');
  await expect(button(page, /^认识/)).toBeVisible();
  await page.keyboard.press('3');
  await expect(page.getByText('本轮学习完成')).toBeVisible();

  const beforeNav = await readLearningData(page);
  await button(page, '今日巩固').click();
  await expect(page.getByRole('heading', { name: '今日巩固' })).toBeVisible();
  await assertUnchanged(page, beforeNav);
});

test('拼写：目标为0文案、统一词本切换、左上角安全退出、反馈续练、样本量口径与表隔离', async ({
  page,
  pages,
}) => {
  await setupBookWithWords(page, pages, '拼写本', 'abandon, ability');

  await go(page, pages, '/spelling');
  await expect(page.getByText('未设每日目标')).toBeVisible();
  await expect(button(page, '切换词本')).toBeVisible();

  // 设置每日拼写目标为 2
  await button(page, '编辑每日拼写目标').click();
  const planDialog = page.getByRole('dialog', { name: '每日计划' });
  await planDialog.getByLabel('每日拼写目标').fill('2');
  await button(planDialog, '保存计划').click();
  await expect(planDialog).toHaveCount(0);
  await expect(page.getByText('今日已完成 0 / 2 词')).toBeVisible();

  // 开始练习并左上角安全退出 -> 保留断点
  await button(page, '开始练习').click();
  await expect(page.getByLabel('拼写答案')).toBeVisible();
  await expect(button(page, '退出练习')).toBeEnabled();
  await button(page, '退出练习').click();
  await expect(page.getByText('未完成的练习')).toBeVisible();

  // 续练并完成 1 对 1 错 -> 总结页展示 50%（答对 1 / 共 2 题）
  await button(page, '继续拼写 第 1 轮').click();
  await page.getByLabel('拼写答案').fill('abandon');
  await button(page, '提交答案').click();
  await expect(page.getByRole('region', { name: '答案反馈' })).toBeVisible();
  await button(page, '继续下一题').click();

  await page.getByLabel('拼写答案').fill('wrong');
  await button(page, '提交答案').click();
  await expect(page.getByRole('region', { name: '答案反馈' })).toBeVisible();
  await button(page, '查看总结').click();

  await expect(page.getByRole('heading', { name: '拼写总结' })).toBeVisible();
  await expect(page.getByText(/正确率 50%（答对 1 \/ 共 2 题）/)).toBeVisible();

  // 核对背诵与巩固表零污染
  const state = await readLearningData(page);
  expect(rows(state, 'recallCards')).toHaveLength(0);
  expect(rows(state, 'recallReviews')).toHaveLength(0);
  expect(rows(state, 'consolidationSessions')).toHaveLength(0);
  expect(rows(state, 'consolidationRatings')).toHaveLength(0);
  expect(rows(state, 'spellingReviews')).toHaveLength(2);
});

test('今日巩固：切本失效旧上下文、统一顶栏与安全词表、总结按钮及严格 FSRS 隔离', async ({
  page,
  pages,
}) => {
  await setupBookWithWords(page, pages, '巩固本A', 'abandon, ability');
  await createNamedBook(page, pages, '巩固本B', 'academic');

  // 回到首页（当前学习本仍为巩固本A），完成 2 词背诵
  await go(page, pages);
  await expect(button(page, '开始背词')).toBeEnabled();

  await button(page, '开始背词').click();
  await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();
  await button(page, '显示释义').click();
  await button(page, /^认识/).click();
  await expect(page.getByRole('heading', { name: 'ability' })).toBeVisible();
  await button(page, '显示释义').click();
  await button(page, /^认识/).click();
  await expect(page.getByText('本轮学习完成')).toBeVisible();

  // 进入今日巩固并验证切本切换候选
  await button(page, '今日巩固').click();
  await expect(button(page, '切换词本')).toBeVisible();
  await expect(page.getByText('2 词').first()).toBeVisible();

  await button(page, '切换词本').click();
  const cPicker = page.getByRole('dialog', { name: '切换当前单词本' });
  await cPicker.getByRole('option', { name: /巩固本B/ }).click();
  await expect(page.getByText('今日还没有可巩固的单词。背诵评分后即可在这里练习。')).toBeVisible();

  await button(page, '切换词本').click();
  const cPicker2 = page.getByRole('dialog', { name: '切换当前单词本' });
  await cPicker2.getByRole('option', { name: /巩固本A/ }).click();
  await expect(page.getByText('2 词').first()).toBeVisible();

  const beforeConsolidation = await readLearningData(page);
  await button(page, '开始练习').click();
  await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();
  await expect(button(page, '退出练习')).toBeVisible();

  // 展开巩固词表 -> 零写入，且不泄露释义
  const beforeListOpen = await readLearningData(page);
  await button(page, '词表').click();
  const cDrawer = page.getByRole('dialog', { name: '本轮巩固词表' });
  await expect(cDrawer).toBeVisible();
  await expect(cDrawer.getByText('ability')).toBeVisible();
  await expect(cDrawer.getByText(/能力/)).toHaveCount(0);
  await assertUnchanged(page, beforeListOpen);
  await button(cDrawer, '关闭').click();

  // 完成巩固 2 词 -> 总结页按钮齐全，且 recallCards / recallReviews 完全不变
  await button(page, '显示释义').click();
  await button(page, /^认识/).click();
  await expect(page.getByRole('heading', { name: 'ability' })).toBeVisible();
  await button(page, '显示释义').click();
  await button(page, /^熟练/).click();

  await expect(page.getByRole('heading', { name: '巩固练习总结' })).toBeVisible();
  await expect(button(page, '开始新一轮')).toBeVisible();
  await expect(page.getByRole('link', { name: '返回今日巩固' })).toBeVisible();
  await expect(button(page, '返回首页')).toBeVisible();

  const afterConsolidation = await readLearningData(page);
  expect(changedTables(beforeConsolidation, afterConsolidation)).toEqual([
    'consolidationRatings',
    'consolidationSessions',
  ]);
  expect(rows(afterConsolidation, 'consolidationRatings')).toHaveLength(2);
});

test('PR #21 定向复验：巩固总结次级按钮样式一致、背诵总结异本主按钮文案及零写入核验', async ({
  page,
  pages,
}) => {
  await setupBookWithWords(page, pages, '原词本', 'abandon');
  await createNamedBook(page, pages, '目标词本', 'ability');

  // 1. 完成「原词本」1 词背诵并进入总结
  await go(page, pages);
  await button(page, '开始背词').click();
  await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();
  await button(page, '显示释义').click();
  await button(page, /^熟练/).click();
  await expect(page.getByText('本轮学习完成')).toBeVisible();
  const summaryHash = new URL(page.url()).hash;

  // 2. 完成今日巩固并核验「返回今日巩固」与「返回首页」视觉样式（背景与文字色）完全一致
  await button(page, '今日巩固').click();
  await button(page, '开始练习').click();
  await expect(page.getByRole('heading', { name: 'abandon' })).toBeVisible();
  await button(page, '显示释义').click();
  await button(page, /^熟练/).click();
  await expect(page.getByRole('heading', { name: '巩固练习总结' })).toBeVisible();

  const backConsolidation = page.getByRole('link', { name: '返回今日巩固' });
  const backHome = button(page, '返回首页');
  const [linkStyle, btnStyle] = await Promise.all([
    backConsolidation.evaluate((el) => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, color: s.color, radius: s.borderRadius };
    }),
    backHome.evaluate((el) => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, color: s.color, radius: s.borderRadius };
    }),
  ]);
  expect(linkStyle).toEqual(btnStyle);

  // 3. 切换当前学习本为「目标词本」，重新打开「原词本」已完成总结 -> 主按钮为「学习当前任务」，零写入
  await button(page, '返回首页').click();
  await button(page, /切换当前单词本/).click();
  const homePicker = page.getByRole('dialog', { name: '切换当前单词本' });
  await homePicker.getByRole('option', { name: /目标词本/ }).click();
  await expect(homePicker).toHaveCount(0);

  const beforeSummary = await readLearningData(page);
  await page.goto(pages.url + summaryHash);
  await expect(page.getByText('本轮学习完成')).toBeVisible();
  await expect(button(page, '学习当前任务')).toBeVisible();
  await expect(button(page, '继续学习')).toHaveCount(0);
  await expect(
    page.getByText(/「学习当前任务」、「今日巩固」和「拼写练习」均指向当前单词本「目标词本」/),
  ).toBeVisible();
  await assertUnchanged(page, beforeSummary);
});

import { expandSpellingOptions } from './pwa-ui';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { expect, type Page } from '@playwright/test';
import type { BackupTables } from '../src/types/backup';
import { canonicalBackupJson } from '../src/services/backup-format';
import { buildRealDictFixture } from './dict-fixture';
import { deployedSpellingUiDist, deployedStatisticsDist, test, type PagesFixture } from './pwa-server';
import { applyUpdate, checkUpdate, confirmUpdate, createBook, readLearningData, software } from './pwa-ui';
import { installSpeechEngine } from './speech-engine';
import { installStatisticsReadControl, readStatisticsTrace, waitForStatisticsRead } from './statistics-read-control';

test.use({ actionTimeout: 15_000 });

const firstDay = '2028-02-29';
const dueDay = '2028-04-15';
const nextDay = '2028-04-16';
const setTime = (page: Page, date: string, time = '13:00:00') =>
  page.clock.setFixedTime(new Date(`${date}T${time}`));
const go = (page: Page, pages: PagesFixture, route = '/') => page.goto(`${pages.url}#${route}`);
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true });
const panel = (page: Page) => page.getByRole('region', { name: '数据备份与恢复' });
const spellStart = (page: Page) => button(page, '开始练习');
const feedback = (page: Page) => page.getByLabel('答案反馈');
const id = (word: string) => `word:v1:${word}`;

type Snapshot = Awaited<ReturnType<typeof readLearningData>>;
function rows<K extends keyof BackupTables>(snapshot: Snapshot, name: K): BackupTables[K] {
  return snapshot.stores[name] as BackupTables[K];
}

function expectTransition(before: Snapshot, after: Snapshot, tables: Array<keyof BackupTables>, mode?: 'recall' | 'spelling') {
  expect(after.version).toBe(40);
  expect(after.generation).toBe(before.generation);
  expect(Object.keys(after.stores)).toHaveLength(13);
  const changed = Object.keys(after.stores).filter(name => !isDeepStrictEqual(after.stores[name], before.stores[name]));
  expect(changed.sort()).toEqual([...tables].sort());
  if (mode) {
    expect(rows(after, 'learningSessions').filter(session => session.mode !== mode))
      .toEqual(rows(before, 'learningSessions').filter(session => session.mode !== mode));
  }
}

async function rate(page: Page, rating: string) {
  await button(page, '显示释义').click();
  await button(page, new RegExp(`^${rating}`)).click();
}

async function spell(page: Page, answer: string, rating: string) {
  await page.getByRole('textbox', { name: '拼写答案' }).fill(answer);
  await button(page, '提交答案').click();
  await expect(feedback(page).getByRole('heading', { name: new RegExp(`^${rating}`) })).toBeVisible();
}

async function setRecallGoal(page: Page, kind: '新词' | '复习', value: number) {
  await button(page, `修改今日${kind}计划`).click();
  const dialog = page.getByRole('dialog', { name: '每日计划' });
  await dialog.getByLabel(kind === '新词' ? '今日新词目标' : '今日复习上限').fill(String(value));
  await dialog.getByRole('button', { name: '保存计划' }).click();
  await expect(dialog).toHaveCount(0);
}

async function setSpellingGoal(page: Page, value: number) {
  await button(page, '编辑每日拼写目标').click();
  await page.getByRole('spinbutton', { name: '每日拼写目标' }).fill(String(value));
  await button(page, '保存计划').click();
  await expect(page.getByRole('spinbutton', { name: '每日拼写目标' })).toHaveCount(0);
}

async function selectMember(page: Page, pages: PagesFixture, book: string, word: string) {
  await go(page, pages, `/books/${encodeURIComponent(book)}`);
  await button(page, '选择').click();
  await page.getByRole('checkbox', { name: new RegExp(`^${word}\\b`) }).check();
}

async function download(page: Page) {
  const save = panel(page).getByRole('button', { name: '保存备份文件' });
  await expect(save).toBeEnabled();
  const [file] = await Promise.all([page.waitForEvent('download', { timeout: 20_000 }), save.click()]);
  const path = await file.path();
  if (!path) throw new Error('Missing WordFlow backup download');
  return readFile(path);
}

async function prepareRestore(page: Page, file: Buffer) {
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: '选择备份文件恢复' }).click();
  await (await chooser).setFiles({ name: 'wordflow-backup.json', mimeType: 'application/json', buffer: file });
  await panel(page).getByRole('button', { name: '生成恢复前保护备份' }).click();
  const protection = await download(page);
  await panel(page).getByRole('button', { name: '我已保存保护备份' }).click();
  return protection;
}

const confirmRestore = (page: Page) =>
  page.getByRole('dialog', { name: '确认全量替换当前数据' }).getByRole('button', { name: '确认替换并恢复' }).click();

function expectBackup(file: Buffer, expected: Snapshot) {
  const { integrity, ...payload } = JSON.parse(file.toString('utf8'));
  expect(payload).toMatchObject({ format: 'wordflow-backup', formatVersion: 5, databaseVersion: 4 });
  expect(Object.keys(payload.tables).sort()).toEqual(Object.keys(expected.stores).sort());
  expect(payload.counts).toEqual(Object.fromEntries(Object.entries(expected.stores).map(([key, value]) => [key, value.length])));
  expect(payload.tables).toEqual(JSON.parse(JSON.stringify(expected.stores, (key, value) =>
    ['definition', 'phonetic', 'partOfSpeech'].includes(key) && value === undefined ? null : value)));
  expect(integrity).toEqual({ algorithm: 'SHA-256', sha256: createHash('sha256').update(canonicalBackupJson(payload)).digest('hex') });
}

test('4B 正式页面贯通词本、三个学习模块、跨页统计、全量恢复及跨日离线续练', async ({ page, pages, context }, testInfo) => {
  test.setTimeout(210_000);
  pages.dictionary = buildRealDictFixture();
  await installSpeechEngine(context);
  await context.addInitScript(() => Object.defineProperty(navigator, 'canShare', { value: () => false }));
  await setTime(page, firstDay);
  await go(page, pages, '/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await go(page, pages);
  const empty = await readLearningData(page);
  expect(empty.generation).toBe(0);
  await createBook(page);
  const first = await readLearningData(page);
  expectTransition(empty, first, ['wordbooks', 'wordbookMembers', 'settings']);
  const [main] = rows(first, 'wordbooks');

  await go(page, pages, '/books');
  await button(page, '新建单词本').click();
  await page.getByLabel('单词本名称').fill('组合验收共享词本');
  await button(page, '创建单词本').click();
  await expect(button(page, '切换浏览单词本：组合验收共享词本')).toBeVisible();
  await button(page, '导入单词').click();
  await page.getByRole('radio', { name: '批量粘贴' }).check();
  await page.getByLabel('粘贴单词列表').fill('abandon, zzqxw');
  await button(page, '开始导入').click();
  const custom = page.getByRole('group', { name: '未匹配词条 zzqxw' });
  await custom.getByRole('button', { name: '编辑释义' }).click();
  await custom.getByLabel('中文释义').fill('组合验收自定义释义');
  await custom.getByRole('button', { name: '保存释义' }).click();
  await expect(custom.getByText('已补充释义')).toBeVisible();
  const second = await readLearningData(page);
  expectTransition(first, second, ['wordbooks', 'wordbookMembers', 'customWords']);
  const peer = rows(second, 'wordbooks').find(book => book.id !== main.id)!;
  expect(rows(second, 'wordbookMembers').filter(member => member.wordId === id('abandon')).map(member => member.wordbookId).sort())
    .toEqual([main.id, peer.id].sort());
  expect(rows(second, 'customWords')).toMatchObject([{ id: id('zzqxw'), translation: '组合验收自定义释义' }]);

  await go(page, pages, '/search');
  await page.getByLabel('查词输入框').fill('abandon');
  await button(page, /^abandon\b/).first().click();
  await expect(heading(page, 'abandon')).toBeVisible();
  await expect(page.getByText('中文释义', { exact: true }).first()).toBeVisible();
  await button(page, '添加笔记').click();
  await page.getByRole('textbox', { name: '笔记', exact: true }).fill('4B 组合用例个人笔记');
  await button(page, '保存笔记').click();
  await expect(button(page, '删除笔记')).toBeVisible();
  await expect(page.getByText('4B 组合用例个人笔记', { exact: true })).toBeVisible();
  const noted = await readLearningData(page);
  expectTransition(second, noted, ['wordNotes']);
  expect(rows(noted, 'wordNotes')).toMatchObject([{ wordId: id('abandon'), text: '4B 组合用例个人笔记' }]);

  await go(page, pages);
  await setRecallGoal(page, '新词', 2);
  await setRecallGoal(page, '复习', 1);
  await go(page, pages, '/spelling');
  await setSpellingGoal(page, 2);
  const planned = await readLearningData(page);
  expectTransition(noted, planned, ['dailyPlans']);
  expect(rows(planned, 'dailyPlans')).toEqual([{ studyDate: firstDay, newWordTarget: 2, reviewTarget: 1, spellingTarget: 2 }]);

  await go(page, pages);
  await button(page, '开始背词').click();
  await expect(heading(page, 'abandon')).toBeVisible();
  const recallUrl = page.url();
  const ready = await readLearningData(page);
  expectTransition(planned, ready, ['learningSessions']);
  const stats = await context.newPage();
  await installStatisticsReadControl(stats);
  await setTime(stats, firstDay);
  await go(stats, pages, '/statistics?view=books');
  await expect(stats.getByRole('heading', { name: '全局去重学习进度' })).toBeVisible();
  await rate(page, '熟练');
  await expect(heading(page, 'ability')).toBeVisible();
  const learned = await readLearningData(page);
  expectTransition(ready, learned, ['recallCards', 'recallReviews', 'learningSessions'], 'recall');
  expect(rows(learned, 'recallReviews')).toMatchObject([{ wordId: id('abandon'), studyDate: firstDay, task: 'new', rating: 'Easy' }]);
  await expect(stats.getByRole('progressbar', { name: `${peer.name}背诵进度` })).toHaveAttribute('aria-valuenow', '1');
  expect(await readLearningData(stats)).toEqual(learned);

  await go(page, pages, '/spelling');
  await spellStart(page).click();
  await expect(heading(page, '根据中文释义拼写')).toBeVisible();
  const spellingReady = await readLearningData(page);
  expectTransition(learned, spellingReady, ['learningSessions'], 'spelling');
  await spell(page, 'abandno', 'Again');
  const miss = await readLearningData(page);
  expectTransition(spellingReady, miss, ['spellingCards', 'spellingReviews', 'learningSessions'], 'spelling');
  expect(rows(miss, 'spellingCards')).toMatchObject([{ wordId: id('abandon'), status: 'incorrect' }]);
  await button(page, '继续下一题').click();
  await button(page, '首字母').click();
  await expect(page.getByText('首字母：a', { exact: true })).toBeVisible();
  const hinted = await readLearningData(page);
  expectTransition(miss, hinted, ['learningSessions'], 'spelling');
  await button(page, '退出练习').click();

  const recall = await context.newPage();
  await setTime(recall, firstDay);
  await recall.goto(recallUrl);
  await expect(heading(recall, 'ability')).toBeVisible();
  expect(await readLearningData(recall)).toEqual(hinted);
  await rate(recall, '熟练');
  await expect(heading(recall, '学习总结')).toBeVisible();
  const recalled = await readLearningData(recall);
  expectTransition(hinted, recalled, ['recallCards', 'recallReviews', 'learningSessions'], 'recall');
  await recall.close();

  await button(page, /^继续拼写 第 1 轮/).click();
  await expect(page.getByText('首字母：a', { exact: true })).toBeVisible();
  await spell(page, ' ABILITY ', 'Hard');
  const spelled = await readLearningData(page);
  expectTransition(recalled, spelled, ['spellingCards', 'spellingReviews', 'learningSessions'], 'spelling');
  expect(rows(spelled, 'spellingReviews')).toContainEqual(expect.objectContaining({
    wordId: id('ability'), studyDate: firstDay, rating: 'Hard',
    submission: expect.objectContaining({ answer: ' ABILITY ', hintsUsed: ['first-letter'], source: 'daily' }),
  }));
  await button(page, '查看总结').click();
  await expect(heading(page, '拼写总结')).toBeVisible();
  await button(page, '返回拼写').click();
  await setSpellingGoal(page, 1);
  await expect(page.getByText(/已完成 2 \/ 1 词/)).toBeVisible();
  await go(page, pages);
  await setRecallGoal(page, '新词', 1);
  await button(page, '调整计划').click();
  await expect(page.getByRole('dialog').getByText('已完成 2 · 当前目标 1')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: '关闭' }).click();
  const reduced = await readLearningData(page);
  expectTransition(spelled, reduced, ['dailyPlans']);
  expect(rows(reduced, 'dailyPlans')).toEqual([{ studyDate: firstDay, newWordTarget: 1, reviewTarget: 1, spellingTarget: 1 }]);

  await setTime(page, dueDay);
  await setTime(stats, dueDay);
  await page.reload();
  await stats.reload();
  expect(rows(reduced, 'recallCards').every(card => card.fsrs.dueAt < +new Date(`${dueDay}T13:00:00`))).toBe(true);
  await setRecallGoal(page, '复习', 1);
  const duePlan = await readLearningData(page);
  expectTransition(reduced, duePlan, ['dailyPlans']);
  await button(page, '开始背词').click();
  const dueHeading = page.getByRole('heading', { level: 1, name: /^(abandon|ability)$/ });
  await expect(dueHeading).toBeVisible();
  const dueWord = await dueHeading.innerText();
  expect(dueWord).toBe('abandon');
  const dueReady = await readLearningData(page);
  expectTransition(duePlan, dueReady, ['learningSessions'], 'recall');
  await rate(page, '熟练');
  await expect(heading(page, '学习总结')).toBeVisible();
  const due = await readLearningData(page);
  expectTransition(dueReady, due, ['recallCards', 'recallReviews', 'learningSessions'], 'recall');
  expect(rows(due, 'recallReviews')).toContainEqual(expect.objectContaining({ wordId: id(dueWord), studyDate: dueDay, task: 'review' }));

  await selectMember(page, pages, main.id, dueWord);
  await button(page, '提前复习').click();
  await expect(heading(page, dueWord)).toBeVisible();
  const earlyReady = await readLearningData(page);
  expectTransition(due, earlyReady, ['learningSessions'], 'recall');
  await rate(page, '熟练');
  await expect(heading(page, '学习总结')).toBeVisible();
  const early = await readLearningData(page);
  expectTransition(earlyReady, early, ['recallCards', 'recallReviews', 'learningSessions'], 'recall');
  expect(rows(early, 'recallReviews')).toContainEqual(expect.objectContaining({ wordId: id(dueWord), studyDate: dueDay, task: 'earlyReview' }));

  await selectMember(page, pages, main.id, dueWord);
  await button(page, '学习所选').click();
  await expect(heading(page, dueWord)).toBeVisible();
  const selectedUrl = page.url();
  const selected = await readLearningData(page);
  expectTransition(early, selected, ['learningSessions'], 'recall');
  await go(page, pages, '/consolidation');
  await button(page, '开始练习').click();
  await expect(heading(page, dueWord)).toBeVisible();
  const consolidationReady = await readLearningData(page);
  expectTransition(selected, consolidationReady, ['consolidationSessions']);
  await rate(page, '不认识');
  await expect(button(page, '继续巩固')).toBeVisible();
  const consolidated = await readLearningData(page);
  expectTransition(consolidationReady, consolidated, ['consolidationRatings', 'consolidationSessions']);
  expect(rows(consolidated, 'consolidationRatings')).toMatchObject([{ wordId: id(dueWord), studyDate: dueDay, rating: 'Again' }]);
  expect(rows(consolidated, 'consolidationSessions')[0].repeating).toEqual([id(dueWord)]);

  await go(page, pages, '/spelling');
  await expandSpellingOptions(page);
  await page.getByLabel('出题方式').selectOption('dictation');
  await expandSpellingOptions(page);
  await page.getByLabel('选词范围').selectOption('incorrect');
  await spellStart(page).click();
  await expect(heading(page, '听发音拼写')).toBeVisible();
  const dictationUrl = page.url();
  const live = await readLearningData(page);
  expectTransition(consolidated, live, ['learningSessions'], 'spelling');
  expect(rows(live, 'learningSessions')).toContainEqual(expect.objectContaining({
    mode: 'spelling', status: 'active', queue: [id('abandon')],
  }));
  await button(page, '播放发音').click();
  expect(await page.evaluate(() => window.wordFlowTestSpeech.active?.text)).toBe('abandon');
  await page.evaluate(() => window.wordFlowTestSpeech.finish(0));
  expect(await readLearningData(page)).toEqual(live);

  if (stats.viewportSize()!.width < 960) {
    await button(stats, '统计总览').click();
  }
  await stats.getByRole('radiogroup', { name: '时间范围' }).getByRole('radio', { name: '全部' }).click();
  await expect(stats.getByRole('region', { name: '区间摘要' })).toBeVisible();
  await stats.getByRole('navigation', { name: '统计详情分类' }).getByRole('button', { name: /^详细记录/ }).click();
  await stats.getByRole('radiogroup', { name: '详细记录分类' }).getByRole('radio', { name: '今日巩固' }).click();
  await expect(stats.getByLabel('今日巩固每日记录').getByRole('button', { name: new RegExp(dueDay) }))
    .toContainText('1 次');
  await button(stats, '重新读取').click();
  await expect(stats.getByLabel('今日巩固每日记录').getByRole('button', { name: new RegExp(dueDay) }))
    .toContainText('1 次');
  if (stats.viewportSize()!.width < 960) {
    await button(stats, '统计总览').click();
  }
  await stats.getByRole('navigation', { name: '统计详情分类' }).getByRole('button', { name: /^各词本进度/ }).click();
  await expect(stats.getByRole('heading', { name: '全局去重学习进度' })).toBeVisible();
  expect(await readLearningData(stats)).toEqual(live);

  await go(page, pages, '/settings?panel=all');
  await button(page, '完整备份').click();
  const file = await download(page);
  expectBackup(file, live);
  expect(await readLearningData(page)).toEqual(live);

  await go(page, pages, '/spelling');
  const lastRead = (await readStatisticsTrace(stats)).at(-1)!.id;
  await button(page, '切换词本').click();
  await page.getByRole('option', { name: new RegExp(`^${peer.name}`) }).click();
  await expect(page.getByRole('button', { name: '切换词本' })).toContainText(peer.name);
  await waitForStatisticsRead(stats, lastRead, { outcome: 'complete' });
  const switched = await readLearningData(stats);
  expectTransition(live, switched, ['settings']);
  expect(rows(switched, 'settings')).toMatchObject([{ activeWordbookId: peer.id }]);
  await button(page, '切换词本').click();
  await page.getByRole('option', { name: new RegExp(`^${main.name}`) }).click();
  await expect(page.getByRole('button', { name: '切换词本' })).toContainText(main.name);
  expect(await readLearningData(page)).toEqual(live);

  const oldStudy = await context.newPage();
  await setTime(oldStudy, dueDay);
  await oldStudy.goto(selectedUrl);
  await expect(heading(oldStudy, dueWord)).toBeVisible();
  await button(oldStudy, '显示释义').click();
  await selectMember(page, pages, main.id, 'abandon');
  await button(page, '重置背诵').click();
  const reset = page.getByRole('dialog', { name: '确认重置背诵状态' });
  await expect(reset.getByText(new RegExp(peer.name))).toBeVisible();
  await reset.getByRole('button', { name: '确认重置背诵状态' }).click();
  await expect(reset).toHaveCount(0);
  await expect(stats.getByRole('progressbar', { name: `${peer.name}背诵进度` })).toHaveAttribute('aria-valuenow', '0');
  const resetData = await readLearningData(page);
  expectTransition(live, resetData, ['recallCards', 'learningSessions'], 'recall');
  expect(rows(resetData, 'learningSessions')).toContainEqual(expect.objectContaining({
    id: decodeURIComponent(selectedUrl.split('/').at(-1)!), status: 'completed', position: 0, queue: [],
  }));
  await go(page, pages, `/books/${encodeURIComponent(peer.id)}`);
  await button(page, '单词本更多操作').click();
  await button(page, '删除单词本').click();
  await page.getByRole('dialog', { name: /^删除「/ }).getByRole('button', { name: '删除单词本' }).click();
  await expect(heading(stats, peer.name)).toHaveCount(0);
  const deleted = await readLearningData(page);
  expectTransition(resetData, deleted, ['wordbooks', 'wordbookMembers']);

  await go(page, pages, '/settings?panel=all');
  const protection = await prepareRestore(page, file);
  expectBackup(protection, deleted);
  expect(await readLearningData(page)).toEqual(deleted);
  await confirmRestore(page);
  await expect(page.getByText('已恢复备份，学习数据已重新加载。')).toBeVisible();
  await expect(oldStudy).toHaveURL(pages.url + '#/');
  await expect(stats.getByRole('progressbar', { name: `${peer.name}背诵进度` })).toHaveAttribute('aria-valuenow', '1');
  const restored = await readLearningData(stats);
  expect(restored).toEqual({ ...live, generation: 1 });

  expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await stats.close();
  await oldStudy.close();
  await page.close();
  await context.setOffline(true);
  const offline = await context.newPage();
  await setTime(offline, nextDay, '04:01:00');
  await offline.goto(selectedUrl);
  await expect(heading(offline, dueWord)).toBeVisible();
  const afterOpen = await readLearningData(offline);
  expect(afterOpen).toEqual(restored);
  await rate(offline, '熟练');
  await expect(heading(offline, '学习总结')).toBeVisible();
  const offlineRecall = await readLearningData(offline);
  expectTransition(afterOpen, offlineRecall, ['recallCards', 'recallReviews', 'learningSessions'], 'recall');
  expect(rows(offlineRecall, 'recallReviews')).toContainEqual(expect.objectContaining({ wordId: id(dueWord), studyDate: nextDay, task: 'earlyReview' }));

  await offline.goto(dictationUrl);
  await spell(offline, 'abandon', 'Good');
  const offlineSpelling = await readLearningData(offline);
  expectTransition(offlineRecall, offlineSpelling, ['spellingCards', 'spellingReviews', 'learningSessions'], 'spelling');
  expect(rows(offlineSpelling, 'spellingReviews')).toContainEqual(expect.objectContaining({ wordId: id('abandon'), studyDate: nextDay, rating: 'Good' }));
  await go(offline, pages, '/consolidation');
  await button(offline, '继续练习').click();
  await button(offline, '继续巩固').click();
  const resumed = await readLearningData(offline);
  expectTransition(offlineSpelling, resumed, ['consolidationSessions']);
  await rate(offline, '认识');
  await expect(heading(offline, '巩固练习总结')).toBeVisible();
  const end = await readLearningData(offline);
  expectTransition(resumed, end, ['consolidationRatings', 'consolidationSessions']);
  expect(rows(end, 'consolidationRatings')).toContainEqual(expect.objectContaining({ wordId: id(dueWord), studyDate: nextDay, rating: 'Good' }));
  expect(rows(end, 'consolidationSessions')).toMatchObject([{ studyDate: dueDay, position: 2, pending: [] }]);
  expect(rows(end, 'dailyPlans')).toEqual(rows(live, 'dailyPlans'));
  await go(offline, pages, '/word/' + encodeURIComponent(id('abandon')));
  await expect(offline.getByText('4B 组合用例个人笔记')).toBeVisible();
  await go(offline, pages, '/statistics');
  await expect(offline.getByRole('region', { name: '区间摘要' })).toBeVisible();
  expect(await offline.evaluate(() => navigator.onLine)).toBe(false);
  expect(await readLearningData(offline)).toEqual(end);
  await context.setOffline(false);
  await go(offline, pages, '/settings?panel=all');
  await expect(software(offline).getByText('可完整离线使用')).toBeVisible();
  expect(await offline.evaluate(() => navigator.onLine)).toBe(true);
  expect(await readLearningData(offline)).toEqual(end);

  await testInfo.attach('13-table-and-generation-checkpoints', {
    contentType: 'application/json',
    body: JSON.stringify({ planned, learned, spelled, early, live, resetData, deleted, restored, offlineRecall, offlineSpelling, end }, null, 2),
  });
});

test('4B 同库两页：异种评分、真实失败回滚、已保存仅重读及旧题失效', async ({ page, pages, context }, testInfo) => {
  test.setTimeout(150_000);
  pages.dictionary = buildRealDictFixture();
  await setTime(page, firstDay);
  await go(page, pages, '/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await go(page, pages);
  await createBook(page);
  const [main] = rows(await readLearningData(page), 'wordbooks');
  await go(page, pages, '/books');
  await button(page, '新建单词本').click();
  await page.getByLabel('单词本名称').fill('跨页对照词本');
  await button(page, '创建单词本').click();
  await go(page, pages);
  await button(page, '开始背词').click();
  await button(page, '显示释义').click();
  const recallUrl = page.url();
  const session = rows(await readLearningData(page), 'learningSessions').find(row => row.mode === 'recall')!;
  const peer = await context.newPage();
  await setTime(peer, firstDay);
  await go(peer, pages, '/spelling');
  await expandSpellingOptions(peer);
  await peer.getByLabel('选词范围').selectOption('manual');
  await peer.getByRole('checkbox', { name: /^abandon\b/ }).check();
  await spellStart(peer).click();
  await expect(heading(peer, '根据中文释义拼写')).toBeVisible();
  const mirror = await context.newPage();
  await setTime(mirror, firstDay);
  await mirror.goto(recallUrl);
  await button(mirror, '显示释义').click();

  const before = await readLearningData(page);
  await page.evaluate(() => {
    const { put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === 'user4_learningSessions') {
        IDBObjectStore.prototype.put = put;
        throw new DOMException('4B injected recall write failure', 'QuotaExceededError');
      }
      return put.call(this, value, key);
    };
  });
  await button(page, /^熟练/).click();
  await expect(page.getByRole('alert')).toHaveText('操作失败，请稍后重试');
  expect(await readLearningData(page)).toEqual(before);
  await spell(peer, 'abandon', 'Good');
  const spelled = await readLearningData(peer);
  expectTransition(before, spelled, ['spellingCards', 'spellingReviews', 'learningSessions'], 'spelling');

  await page.evaluate(sessionId => {
    const { put, get } = IDBObjectStore.prototype;
    let scored = false;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === 'user4_learningSessions' && value.id === sessionId) scored = true;
      return put.call(this, value, key);
    };
    IDBObjectStore.prototype.get = function (key) {
      if (scored && this.name === 'user4_learningSessions' && key === sessionId) {
        Object.assign(IDBObjectStore.prototype, { put, get });
        throw new DOMException('4B injected post-commit recall read failure', 'UnknownError');
      }
      return get.call(this, key);
    };
  }, session.id);
  await button(page, /^熟练/).click();
  await expect(page.getByText(/本次评分已保存，但重新读取会话失败/)).toBeVisible();
  await expect(button(page, /^熟练/)).toBeDisabled();
  const committed = await readLearningData(page);
  expectTransition(spelled, committed, ['recallCards', 'recallReviews', 'learningSessions'], 'recall');
  expect(rows(committed, 'recallReviews')).toMatchObject([{ wordId: id('abandon'), rating: 'Easy', sessionId: session.id }]);
  await button(mirror, /^熟练/).click();
  await expect(heading(mirror, 'ability')).toBeVisible();
  expect(await readLearningData(mirror)).toEqual(committed);
  await mirror.close();
  await button(page, '重新读取会话').click();
  await expect(heading(page, 'ability')).toBeVisible();
  expect(await readLearningData(page)).toEqual(committed);

  await button(page, '显示释义').click();
  await go(peer, pages, '/spelling');
  await button(peer, '切换词本').click();
  await peer.getByRole('option', { name: /^跨页对照词本/ }).click();
  await expect(peer.getByRole('button', { name: '切换词本' })).toContainText('跨页对照词本');
  const switched = await readLearningData(peer);
  expectTransition(committed, switched, ['settings']);
  await button(page, /^熟练/).click();
  await expect(heading(page, '当前单词本已切换')).toBeVisible();
  expect(await readLearningData(page)).toEqual(switched);

  await button(peer, '切换词本').click();
  await peer.getByRole('option', { name: new RegExp(`^${main.name}`) }).click();
  await expect(peer.getByRole('button', { name: '切换词本' })).toContainText(main.name);
  await page.reload();
  await button(page, '显示释义').click();
  const beforeRemove = await readLearningData(page);
  await selectMember(peer, pages, main.id, 'ability');
  await button(peer, '移出').click();
  await peer.getByRole('dialog').getByRole('button', { name: '移出', exact: true }).click();
  await expect(peer.getByRole('checkbox', { name: /^ability\b/ })).toHaveCount(0);
  const removed = await readLearningData(peer);
  expectTransition(beforeRemove, removed, ['wordbookMembers']);
  await button(page, /^熟练/).click();
  await expect(heading(page, '学习总结')).toBeVisible();
  const reconciled = await readLearningData(page);
  expectTransition(removed, reconciled, ['learningSessions'], 'recall');
  expect(rows(reconciled, 'learningSessions').find(row => row.id === session.id)).toMatchObject({
    status: 'completed', position: 1, queue: [{ wordId: id('abandon'), task: 'new' }],
  });

  await selectMember(page, pages, main.id, 'abandon');
  await button(page, '提前复习').click();
  await button(page, '显示释义').click();
  const beforeReset = await readLearningData(page);
  await selectMember(peer, pages, main.id, 'abandon');
  await button(peer, '重置背诵').click();
  const reset = peer.getByRole('dialog', { name: '确认重置背诵状态' });
  await reset.getByRole('button', { name: '确认重置背诵状态' }).click();
  await expect(reset).toHaveCount(0);
  const resetData = await readLearningData(peer);
  expectTransition(beforeReset, resetData, ['recallCards', 'learningSessions'], 'recall');
  await button(page, /^熟练/).click();
  await expect(heading(page, '学习总结')).toBeVisible();
  const end = await readLearningData(page);
  expect(end).toEqual(resetData);
  expect(rows(end, 'recallReviews')).toEqual(rows(committed, 'recallReviews'));
  await testInfo.attach('cross-tab-13-table-checkpoints', {
    contentType: 'application/json', body: JSON.stringify({ before, spelled, committed, switched, removed, reconciled, resetData, end }, null, 2),
  });
});

test('4B 实际 3B 与 4A Pages 产物经同库兼容更新，保留仍在学习的旧页面', async ({ page, pages, context }) => {
  test.skip(!deployedSpellingUiDist || !deployedStatisticsDist, 'Requires archived 3B and 4A Pages artifacts');
  test.setTimeout(150_000);
  pages.dictionary = buildRealDictFixture();
  pages.release = 'deployed-3b';
  await setTime(page, firstDay);
  await go(page, pages, '/settings?panel=all');
  await expect(software(page).getByText(/构建 9f6881d9a4617019d436e4ee092afb884428394a/)).toBeVisible();
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await go(page, pages);
  await createBook(page);
  await go(page, pages, '/spelling');
  await page.getByLabel('选词范围').selectOption('manual');
  await page.getByRole('checkbox', { name: /^abandon\b/ }).check();
  await spellStart(page).click();
  await spell(page, 'abandon', 'Good');
  await go(page, pages);
  await button(page, '开始学习').click();
  await rate(page, '熟练');
  await expect(heading(page, 'ability')).toBeVisible();
  await button(page, '显示释义').click();
  const oldScript = await page.locator('script[type=module]').getAttribute('src');
  const oldData = await readLearningData(page);
  expect(oldData).toMatchObject({ version: 30, generation: 0 });
  expect(rows(oldData, 'spellingReviews')).toHaveLength(1);
  expect(rows(oldData, 'recallReviews')).toHaveLength(1);

  const updater = await context.newPage();
  await setTime(updater, firstDay);
  await go(updater, pages, '/settings?panel=all');
  // 3B -> 4A is a compatible v3 -> v3 update: the old 3B tab stays live and can continue offline.
  pages.release = 'deployed-4a';
  await checkUpdate(updater).click();
  await expect(applyUpdate(updater)).toBeEnabled();
  await confirmUpdate(updater);
  await expect(software(updater).getByText(/构建 8f23eb4d51bf62e5035c4e598bf8c051aacaeb3f/)).toBeVisible({ timeout: 30_000 });
  expect(await readLearningData(updater)).toEqual(oldData);
  await go(updater, pages, '/statistics');
  await expect(heading(updater, '未来 30 天待复习')).toBeVisible();
  expect(await readLearningData(updater)).toEqual(oldData);

  await context.setOffline(true);
  expect(await page.evaluate(async src => (await fetch(src!)).ok, oldScript)).toBe(true);
  await button(page, /^熟练/).click();
  await expect(heading(page, '学习总结')).toBeVisible();
  const scoredV3 = await readLearningData(page);
  expect(scoredV3).toMatchObject({ version: 30, generation: 0 });
  expect(rows(scoredV3, 'recallReviews')).toHaveLength(2);
  await go(updater, pages, '/statistics');
  await expect(heading(updater, '未来 30 天待复习')).toBeVisible();
  expect(await readLearningData(updater)).toEqual(scoredV3);

  // 4A (v3) -> pwa-new (v4) requires cutover: waits while old 3B page is open, migrates cleanly once closed.
  await context.setOffline(false);
  await go(updater, pages, '/settings?panel=all');
  pages.release = 'pwa-new';
  await checkUpdate(updater).click();
  await expect(applyUpdate(updater)).toBeEnabled();
  await confirmUpdate(updater);
  await expect(updater.getByRole('alert')).toContainText('关闭其他 WordFlow 页面', { timeout: 30_000 });
  await page.close();
  await expect(software(updater).getByText(/构建 pwa-new/)).toBeVisible({ timeout: 30_000 });
  const migrated = await readLearningData(updater);
  expect(migrated).toEqual({ ...scoredV3, version: 40 });
  await go(updater, pages, '/statistics');
  await expect(updater.getByRole('region', { name: '区间摘要' })).toBeVisible();
  expect(await readLearningData(updater)).toEqual(migrated);
});

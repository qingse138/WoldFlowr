import { expect, type Locator, type Page } from '@playwright/test';
import { isDeepStrictEqual } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import { buildRealDictFixture } from './dict-fixture';
import { test, type PagesFixture } from './pwa-server';
import { createBook, lockStore, readLearningData, releaseStore, software } from './pwa-ui';
import type { BackupTables } from '../src/types/backup';

test.use({ actionTimeout: 15_000 });
const phone = { width: 390, height: 844 };
const wide = { width: 1180, height: 820 };
const at = new Date('2028-01-03T14:00:00').getTime();
const go = (page: Page, pages: PagesFixture, path = '/') => page.goto(pages.url + '#' + path);
const button = (root: Page | Locator, name: string | RegExp) =>
  root.getByRole('button', { name, exact: typeof name === 'string' });
type State = Awaited<ReturnType<typeof readLearningData>>;
function rows<K extends keyof BackupTables>(state: State, key: K): BackupTables[K] {
  return state.stores[key] as BackupTables[K];
}
function changed(a: State, b: State) {
  return Object.keys(a.stores).filter(key => !isDeepStrictEqual(a.stores[key], b.stores[key])).sort();
}
async function unchanged(page: Page, before: State) {
  expect(Object.keys(before.stores)).toHaveLength(13);
  expect(await readLearningData(page)).toEqual(before);
}
async function setup(page: Page, pages: PagesFixture) {
  pages.dictionary = buildRealDictFixture();
  await page.setViewportSize(phone);
  await page.clock.setFixedTime(at);
  await go(page, pages, '/settings?panel=about');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await go(page, pages);
  await createBook(page);
  await go(page, pages);
}

test('UI-P1-1 背诵抽屉隔离背景评分，关闭后只写入一次', async ({ page, pages }) => {
  await setup(page, pages);
  await button(page, '开始背词').click();
  await button(page, '显示释义').click();
  const rate = button(page, /^熟练/);
  const open = button(page, '词表');
  const drawer = page.getByRole('dialog', { name: '本轮词表' });
  const hiddenRate = await rate.elementHandle();
  const before = await readLearningData(page);
  await open.click();
  await expect(drawer).toBeFocused();
  await expect(drawer).toHaveAttribute('aria-modal', 'true');
  await page.keyboard.press('Shift+Tab');
  await expect(button(drawer, '关闭')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(open).toBeFocused();
  const afterKeys = await readLearningData(page);
  expect(afterKeys).toEqual(before);
  await open.click();
  for (const key of ['Tab', 'Tab', 'Shift+Tab', 'Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    await expect(button(drawer, '关闭')).toBeFocused();
  }
  expect(await hiddenRate.evaluate(node => {
    (node as HTMLElement).focus();
    return !!node.closest('[inert]') && node !== document.activeElement;
  })).toBe(true);
  await page.keyboard.press('Enter');
  await expect(open).toBeFocused();
  await open.click();
  await page.setViewportSize(wide);
  await expect(page.getByRole('complementary', { name: '本轮词表' })).toBeVisible();
  await rate.focus();
  await expect(rate).toBeFocused();
  await page.setViewportSize(phone);
  await expect(drawer).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  await open.click();
  if (test.info().project.use.hasTouch) await page.touchscreen.tap(20, 780);
  else await page.mouse.click(20, 780);
  await expect(open).toBeFocused();
  await expect(page.getByRole('heading', { name: 'abandon', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '词条释义' })).toBeVisible();
  const afterAttempts = await readLearningData(page);
  expect(Object.keys(before.stores)).toHaveLength(13);
  expect(afterAttempts).toEqual(before);
  await rate.click();
  await expect(page.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
  const after = await readLearningData(page);
  await writeFile(test.info().outputPath('drawer.json'), JSON.stringify({ before, afterKeys, afterAttempts, after }));
  expect(changed(before, after)).toEqual(['learningSessions', 'recallCards', 'recallReviews']);
  expect(after.generation).toBe(before.generation);
  const session = rows(before, 'learningSessions')[0];
  const reviews = rows(after, 'recallReviews');
  expect(reviews).toMatchObject([{ sessionId: session.id, wordId: 'word:v1:abandon', rating: 'Easy' }]);
  expect(JSON.parse(reviews[0].id).slice(0, 5)).toEqual(['recall-v1', session.id, 0, 'word:v1:abandon', 'new']);
  expect(rows(after, 'learningSessions')).toMatchObject([{ id: session.id, position: 1 }]);
  await button(page, '返回首页').click();
  await button(page, /^今日巩固/).click();
  await button(page, '开始练习').click();
  await button(page, '显示释义').click();
  await expect(button(page, '熟练')).toBeVisible();
  const independent = await readLearningData(page);
  await expect(button(page, '词表')).toHaveCount(1);
  await button(page, '词表').click();
  await expect(page.getByRole('dialog', { name: '本轮巩固词表' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '本轮巩固词表' })).toHaveCount(0);
  await unchanged(page, independent);
});

test('UI-P1-1 词条覆盖层隔离背景，宽度切换保留笔记草稿、筛选和触发位置', async ({ page, pages }) => {
  await setup(page, pages);
  await go(page, pages, '/books');
  const search = page.getByLabel('搜索单词本成员');
  await search.fill('aban');
  await button(page, /^未学习\s+2$/).click();
  const row = button(page, /^abandon/);
  await expect(button(page, /^ability/)).toHaveCount(0);
  const before = await readLearningData(page);
  await row.click();
  const dialog = page.getByRole('dialog', { name: '词条详情' });
  await expect(dialog).toBeFocused();
  const add = button(dialog, '添加笔记');
  await expect(add).toBeVisible();
  for (const key of ['Shift+Tab', 'Tab', 'Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    expect(await dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
  }
  await add.click();
  const note = page.getByLabel('笔记', { exact: true });
  await note.fill('草稿保留');
  await page.setViewportSize(wide);
  await expect(page.getByRole('complementary', { name: '词条详情' })).toBeVisible();
  await expect(note).toBeFocused();
  await search.focus();
  await expect(search).toBeFocused();
  await page.setViewportSize(phone);
  await expect(dialog).toBeFocused();
  await expect(note).toHaveValue('草稿保留');
  await page.keyboard.press('Escape');
  await expect(row).toBeFocused();
  await expect(search).toHaveValue('aban');
  await expect(button(page, /^未学习\s+2$/)).toHaveAttribute('aria-pressed', 'true');
  await row.click();
  await expect(button(dialog, '添加笔记')).toBeVisible();
  await button(dialog, '返回').click();
  await expect(row).toBeFocused();
  await unchanged(page, before);
});

const backupPanel = (page: Page) => page.getByRole('region', { name: '数据备份与恢复' });
async function download(page: Page) {
  const [file] = await Promise.all([page.waitForEvent('download'), button(backupPanel(page), '保存备份文件').click()]);
  return readFile(await file.path());
}
async function backup(page: Page, pages: PagesFixture) {
  await go(page, pages, '/settings?panel=backup');
  await button(backupPanel(page), '完整备份').click();
  return download(page);
}
async function restore(page: Page, pages: PagesFixture, file: Buffer) {
  await go(page, pages, '/settings?panel=backup');
  const generation = (await readLearningData(page)).generation!;
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(backupPanel(page), '选择备份文件恢复').click()]);
  await chooser.setFiles({ name: 'ui-check.json', mimeType: 'application/json', buffer: file });
  await button(backupPanel(page), '生成恢复前保护备份').click();
  await download(page);
  await button(backupPanel(page), '我已保存保护备份').click();
  await button(page, '确认替换并恢复').click();
  await expect.poll(async () => (await readLearningData(page)).generation).toBe(generation + 1);
  await expect(page.getByText('已恢复备份，学习数据已重新加载。')).toBeVisible();
}
function isolateRestore() {
  const Native = window.BroadcastChannel;
  window.BroadcastChannel = class extends Native {
    constructor(name: string) { super(name === 'wordflow:data-restore' ? name + ':isolated' : name); }
  };
}
const disableShare = () => Object.defineProperty(navigator, 'canShare', { value: () => false });
const foreground = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('pageshow')));

test('UI-P2-1 正常广播和无广播完整恢复后三次轮询，旧计划仍被拒绝', async ({ page, context, pages }) => {
  test.setTimeout(150_000);
  await page.addInitScript(disableShare);
  await setup(page, pages);
  await go(page, pages, '/settings?panel=rules');
  const toggle = page.getByRole('switch', { name: /复习所有/ });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  const file = await backup(page, pages);
  const notified = await context.newPage();
  const silent = await context.newPage();
  const old = await context.newPage();
  await silent.addInitScript(isolateRestore);
  await old.addInitScript(isolateRestore);
  await old.clock.setFixedTime(at);
  for (const observer of [notified, silent]) {
    await observer.clock.install({ time: at });
    await go(observer, pages);
    await expect(observer.getByText(/跨本复习 · 已到期/)).toBeVisible();
  }
  await go(old, pages);
  await button(old, '调整计划').click();
  const dialog = old.getByRole('dialog');
  await dialog.getByLabel('今日新词目标').fill('67');
  await restore(page, pages, file);
  const restored = await readLearningData(page);
  expect(restored.generation).toBe(1);
  await button(dialog, '保存计划').click();
  await expect(dialog.getByRole('alert')).toContainText('数据已恢复，旧操作未执行');
  await unchanged(page, restored);
  const reopen = silent.getByRole('link', { name: '在新页面打开首页' });
  for (let i = 0; i < 3; i++) {
    for (const observer of [notified, silent]) {
      await observer.clock.runFor(30_001);
      const status = observer === silent ? reopen : observer.getByText(/跨本复习 · 已到期 0 词/);
      await expect(status).toBeVisible();
      await foreground(observer);
      await expect(status).toBeVisible();
      await expect(observer.getByText('正在读取到期安排…')).toHaveCount(0);
    }
  }
  const [fresh] = await Promise.all([context.waitForEvent('page'), reopen.click()]);
  await expect(fresh.getByText(/跨本复习 · 已到期 0 词/)).toBeVisible();
  await expect(dialog.getByLabel('今日新词目标')).toHaveValue('67');
  await unchanged(page, restored);
});

test('UI-P3-1 零额度的当日重置词仍可作为新词进入，正常重复卡仍显示到期', async ({ page, pages }) => {
  await setup(page, pages);
  await button(page, '开始背词').click();
  await button(page, '显示释义').click();
  await button(page, /^认识/).click();
  await expect(page.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
  await button(page, '返回首页').click();
  await page.clock.setFixedTime(at + 15 * 60_000);
  await foreground(page);
  await expect(page.getByText(/已到期 1 词/)).toBeVisible();
  await expect(page.getByText('到期巩固 1')).toBeVisible();
  await button(page, '调整计划').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('今日新词目标').fill('0');
  await button(dialog, '保存计划').click();
  await expect(dialog).toHaveCount(0);
  await go(page, pages, '/books');
  await button(page, '选择').click();
  await page.getByRole('checkbox', { name: /^abandon/ }).check();
  await button(page, '重置背诵').click();
  await button(dialog, '确认重置背诵状态').click();
  await expect(page.getByText(/已重置/).first()).toBeVisible();
  const reset = await readLearningData(page);
  expect(rows(reset, 'recallCards')).toHaveLength(0);
  expect(rows(reset, 'dailyPlans')).toMatchObject([{ newWordTarget: 0 }]);
  await go(page, pages);
  await expect(page.getByText(/已到期 0 词 · 今天稍后预计到期 0 词/)).toBeVisible();
  await expect(page.getByText(/到期巩固|已学词到期/)).toHaveCount(0);
  await expect(button(page, '修改今日新词计划')).toContainText('1');
  await unchanged(page, reset);
  await button(page, /开始背词|继续背词/).click();
  await expect(page.getByRole('heading', { name: 'abandon', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '学习进度' }).getByText('新词', { exact: true })).toBeVisible();
});

test('UI-P3-2 直接打开设置、切分类再缩窄、正常前进后退', async ({ page, pages }) => {
  pages.dictionary = buildRealDictFixture();
  await page.setViewportSize(wide);
  await go(page, pages, '/settings?panel=rules');
  await button(page, /^发音/).click();
  await page.setViewportSize(phone);
  await expect(page.getByRole('region', { name: '发音设置' })).toBeVisible();
  await button(page, '返回').click();
  await expect(page).toHaveURL(pages.url + '#/settings');
  await button(page, /^学习规则/).click();
  await page.setViewportSize(wide);
  await button(page, /^外观/).click();
  await page.setViewportSize({ width: 375, height: 500 });
  await button(page, '返回').click();
  await expect(page).toHaveURL(pages.url + '#/settings');
  await page.goForward();
  await expect(page.getByRole('region', { name: '外观设置' })).toBeVisible();
  await page.goBack();
  await expect(button(page, /^学习规则/)).toBeVisible();
});

test('UI-P2-3 词条绑定来源本，切本、移出、删除、恢复和旧链接均不自动加入', async ({ page, context, pages }) => {
  test.setTimeout(150_000);
  await setup(page, pages);
  await page.setViewportSize(wide);
  await go(page, pages, '/books');
  const first = rows(await readLearningData(page), 'wordbooks')[0];
  await button(page, /^abandon/).click();
  const panel = page.getByRole('complementary', { name: '词条详情' });
  await expect(panel.getByRole('heading', { name: 'abandon' })).toBeVisible();
  const original = page.url();
  expect(new URLSearchParams(original.split('?')[1]).get('book')).toBe(first.id);
  await page.goBack();
  await expect(panel).toHaveCount(0);
  await page.goForward();
  await expect(panel.getByRole('heading', { name: 'abandon' })).toBeVisible();

  const peer = await context.newPage();
  await peer.addInitScript(disableShare);
  await peer.clock.setFixedTime(at);
  await go(peer, pages, '/books');
  await button(peer, '新建单词本').click();
  await peer.getByLabel('单词本名称').fill('第二本');
  await button(peer, '创建单词本').click();
  await expect(button(peer, '切换浏览单词本：第二本')).toBeVisible();
  const second = peer.url();
  await button(peer, '导入单词').click();
  await peer.getByRole('radio', { name: '批量粘贴' }).check();
  await peer.getByLabel('粘贴单词列表').fill('ability, apple');
  await button(peer, '开始导入').click();
  await expect(peer.getByText('其中 2 个匹配词典')).toBeVisible();
  await peer.goto(second);
  await button(peer, '单词本更多操作').click();
  await button(peer.getByRole('dialog'), '设为当前学习本').click();
  await expect(peer.getByText('当前学习词本', { exact: true })).toBeVisible();
  const file = await backup(peer, pages);
  const switched = await readLearningData(peer);
  await page.reload();
  await expect(panel.getByRole('heading', { name: 'abandon' })).toBeVisible();
  await expect(page.getByText('仅浏览 · 手机测试词本')).toBeVisible();
  await expect(button(page, /^apple/)).toHaveCount(0);
  await expect(button(panel, '加入「第二本」')).toHaveCount(0);
  await button(panel, '加入其他单词本…').click();
  await expect(page.getByRole('dialog').getByRole('option', { name: /^第二本/ })).toBeVisible();
  await button(page.getByRole('dialog'), '关闭').click();
  await button(page, /^ability/).click();
  await expect(panel.getByRole('heading', { name: 'ability' })).toBeVisible();
  await expect(page.getByText('仅浏览 · 手机测试词本')).toBeVisible();
  await go(page, pages, '/books?word=word%3Av1%3Aabandon');
  await expect(page.getByText(/此链接缺少来源词本/)).toBeVisible();
  await expect(panel).toHaveCount(0);
  await go(page, pages, '/word/word%3Av1%3Aabandon');
  await expect(button(page, '加入「第二本」')).toBeVisible();
  await unchanged(peer, switched);

  const book = '/books/' + encodeURIComponent(first.id);
  await go(peer, pages, book);
  await button(peer, '选择').click();
  await peer.getByRole('checkbox', { name: /^abandon/ }).check();
  await button(peer, '移出').click();
  await button(peer.getByRole('dialog'), '移出').click();
  await expect.poll(async () => rows(await readLearningData(peer), 'wordbookMembers').length).toBe(3);
  const removed = await readLearningData(peer);
  await page.goto(original);
  await expect(panel.getByText(/来源词本或成员已失效/)).toBeVisible();
  await unchanged(peer, removed);
  await button(peer, '单词本更多操作').click();
  await button(peer, '删除单词本').click();
  await button(peer.getByRole('dialog'), '删除单词本').click();
  await expect.poll(async () => rows(await readLearningData(peer), 'wordbooks').length).toBe(1);
  const deleted = await readLearningData(peer);
  await page.reload();
  await expect(page.getByText('单词本不存在', { exact: true })).toBeVisible();
  await expect(panel).toHaveCount(0);
  await unchanged(peer, deleted);
  await restore(peer, pages, file);
  const restored = await readLearningData(peer);
  expect(restored.stores).toEqual(switched.stores);
  await expect(panel.getByRole('heading', { name: 'abandon' })).toBeVisible();
  await expect(page.getByText('仅浏览 · 手机测试词本')).toBeVisible();
  await unchanged(peer, restored);
});

function expectedForecast(state: State, time: number) {
  const settings = rows(state, 'settings')[0];
  const boundary = settings.dayBoundaryMinutes ?? 240;
  const end = new Date(time);
  end.setHours(0, boundary, 0, 0);
  if (+end <= time) end.setDate(end.getDate() + 1);
  const all = settings.reviewAcrossWordbooks;
  const live = new Set(rows(state, 'wordbooks').map(row => row.id));
  const members = new Set(rows(state, 'wordbookMembers')
    .filter(row => live.has(row.wordbookId) && (all || row.wordbookId === settings.activeWordbookId))
    .map(row => row.wordId));
  const cards = rows(state, 'recallCards').filter(card => members.has(card.wordId) && card.firstLearnedAt != null);
  const due = cards.filter(card => card.fsrs.dueAt <= time).length;
  const later = cards.filter(card => card.fsrs.dueAt > time && card.fsrs.dueAt < +end).length;
  return (all ? '跨本复习' : '本词本') + ' · 已到期 ' + due + ' 词 · 今天稍后预计到期 ' + later + ' 词';
}

// Clone a real rating in the isolated browser database. Equal due times deliberately
// straddle both historical page boundaries. No test service is shipped in the app.
async function denseFixture(page: Page, count: number, atBoundary = false, start = 0) {
  await page.evaluate(({ count, time, atBoundary, start }) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('WordFlow');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(['user4_recallCards', 'user4_wordbookMembers', 'user4_wordbooks'], 'readwrite');
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => resolve();
      db.close();
      const cards = tx.objectStore('user4_recallCards');
      const members = tx.objectStore('user4_wordbookMembers');
      const book = tx.objectStore('user4_wordbooks');
      const card = cards.get('word:v1:abandon');
      const first = book.getAll();
      first.onsuccess = () => {
        const main = first.result.find(row => row.name === '手机测试词本').id;
        book.put({ id: 'test-second', name: '第二本', createdAt: time });
        book.put({ id: 'test-empty', name: '空本', createdAt: time });
        for (let i = start; i < count; i++) {
          const wordId = 'word:v1:zzforecast' + String(i).padStart(4, '0');
          cards.put({ ...card.result, wordId, fsrs: { ...card.result.fsrs, dueAt: time + (atBoundary && i === 1 ? 3_600_000 : 60_000) } });
          members.put({ wordId, wordbookId: main, position: i + 3 });
          if (!i) members.put({ wordId, wordbookId: 'test-second', position: 1 });
        }
        const wordId = 'word:v1:apple';
        cards.put({ ...card.result, wordId, fsrs: { ...card.result.fsrs, dueAt: time } });
        members.put({ wordId, wordbookId: 'test-second', position: 2 });
      };
    };
  }), { count, time: at, atBoundary, start });
}

test('UI-P2-2 固定数据库独立复算相同到期时间、500/1000 边界、跨本去重和空本', async ({ page, pages }) => {
  test.setTimeout(480_000);
  await page.addInitScript(installProbe, false);
  await setup(page, pages);
  async function compare(time = at) {
    const state = await readLearningData(page);
    await expect(page.getByText(expectedForecast(state, time), { exact: true })).toBeVisible({ timeout: 45_000 });
    await unchanged(page, state);
  }
  await compare();
  await button(page, '开始背词').click();
  await button(page, '显示释义').click();
  await button(page, /^熟练/).click();
  await expect(page.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
  await button(page, '返回首页').click();
  // Seed between visits so fixture writes cannot contend with a periodic refresh
  // of the previous book size on slower IndexedDB implementations.
  let previous = 0;
  for (const count of [499, 500, 501, 999, 1000, 1001]) {
    await go(page, pages, '/settings?panel=rules');
    await expect(page.getByLabel('学习日切换时间')).toBeVisible();
    await denseFixture(page, count, false, previous);
    previous = count;
    await go(page, pages);
    await compare();
    const elapsed = await page.evaluate(() => window.forecastProbe.elapsed.at(-1));
    expect(elapsed).toBeDefined();
    console.log('Forecast transaction (members due later, ms)', count, elapsed);
  }
  await go(page, pages, '/settings?panel=rules');
  await page.clock.setFixedTime(at + 60_000);
  await go(page, pages);
  await compare(at + 60_000);
  await button(page, /切换当前单词本/).click();
  await page.getByRole('option', { name: '空本', exact: true }).click();
  await expect(button(page, /切换当前单词本：空本/)).toBeVisible();
  await compare(at + 60_000);
  await go(page, pages, '/settings?panel=rules');
  const toggle = page.getByRole('switch', { name: /复习所有/ });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await go(page, pages);
  await compare(at + 60_000);
});

// Defer delivery only after native completion. A blocked native transaction would
// prevent the other tab's writes and make a restore race impossible.
type Probe = { hold?: () => void; elapsed: number[]; fail?: boolean; arm?: boolean };
declare global { interface Window { forecastProbe: Probe } }
function installProbe(arm: boolean) {
  const probe: Probe = window.forecastProbe = { elapsed: [], arm };
  const native = IDBDatabase.prototype.transaction;
  const completion = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete')!;
  const stores = ['runtimeState4', 'user4_settings', 'user4_wordbooks', 'user4_wordbookMembers', 'user4_recallCards'];
  IDBDatabase.prototype.transaction = function (...args) {
    const tx = native.apply(this, args);
    if (tx.mode !== 'readonly' || tx.objectStoreNames.length !== stores.length ||
        !stores.every(key => tx.objectStoreNames.contains(key))) return tx;
    const start = performance.now();
    if (probe.fail) {
      probe.fail = false;
      queueMicrotask(() => tx.abort());
    }
    Object.defineProperty(tx, 'oncomplete', {
      configurable: true,
      get: () => completion.get!.call(tx),
      set: callback => completion.set!.call(tx, callback && ((event: Event) => {
        probe.elapsed.push(Math.round((performance.now() - start) * 10) / 10);
        if (probe.arm) {
          probe.arm = false;
          probe.hold = () => callback.call(tx, event);
        } else callback.call(tx, event);
      })),
    });
    return tx;
  };
}

test('UI-P2-2 只读预测交付期间评分、时钟、日界、移出、切本和无广播恢复', async ({ page, context, pages }) => {
  test.setTimeout(300_000);
  await page.addInitScript(disableShare);
  await setup(page, pages);
  await page.clock.setFixedTime(at - 14 * 86400_000);
  await foreground(page);
  await button(page, '开始背词').click();
  await button(page, '显示释义').click();
  await button(page, /^熟练/).click();
  await expect(page.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
  await button(page, '显示释义').click();
  await button(page, /^熟练/).click();
  await expect(page.getByRole('heading', { name: '学习总结' })).toBeVisible();
  await button(page, '返回首页').click();
  await page.clock.setFixedTime(at);
  await go(page, pages, '/settings?panel=rules');
  // Run the historical 501-card case on Chromium. WebKit repeats the same
  // delivery races on the batched branch, with dense boundaries covered above.
  await denseFixture(page, test.info().project.name === 'pwa-webkit' ? 65 : 501, true);
  const file = await backup(page, pages);
  const observer = await context.newPage();
  await observer.addInitScript(isolateRestore);
  await observer.addInitScript(installProbe, true);
  await observer.clock.setFixedTime(at);
  await go(observer, pages);
  let time = at;
  const label = observer.getByText(/本词本 · 已到期/);
  async function hold() {
    await expect.poll(() => observer.evaluate(() => !!window.forecastProbe.hold), { timeout: 60_000 }).toBe(true);
    return readLearningData(page);
  }
  const release = () => observer.evaluate(() => {
    window.forecastProbe.hold!();
    delete window.forecastProbe.hold;
  });
  async function arm() {
    await observer.evaluate(() => { window.forecastProbe.arm = true; });
    await foreground(observer);
    return hold();
  }
  async function check(before: State, nextTime = time) {
    const after = await readLearningData(page);
    const oldText = expectedForecast(before, time);
    const newText = expectedForecast(after, nextTime);
    expect(oldText).not.toBe(newText);
    await release();
    // Live settings changes may already have superseded the paused read.
    await expect(label).toBeVisible({ timeout: 60_000 });
    expect([oldText, newText]).toContain(await label.innerText());
    time = nextTime;
    await foreground(observer);
    await expect(label).toHaveText(newText, { timeout: 60_000 });
    await unchanged(page, after);
  }
  const initial = await hold();
  await go(page, pages);
  await button(page, /开始背词|继续背词/).click();
  await expect(page.getByRole('heading', { name: 'abandon', exact: true })).toBeVisible();
  await button(page, '显示释义').click();
  await button(page, /^熟练/).click();
  await expect.poll(async () => rows(await readLearningData(page), 'recallReviews')
    .filter(row => row.wordId === 'word:v1:abandon').length).toBe(2);
  await check(initial);

  const crossing = await arm();
  await observer.clock.setFixedTime(at + 60_000);
  await check(crossing, at + 60_000);
  await observer.clock.setFixedTime(at);
  time = at;
  const removed = await arm();
  await go(page, pages, '/books');
  await page.getByLabel('搜索单词本成员').fill('zzforecast0000');
  await button(page, '选择').click();
  await page.getByRole('checkbox', { name: /^zzforecast0000/ }).check();
  await button(page, '移出').click();
  await button(page.getByRole('dialog'), '移出').click();
  await expect.poll(async () => rows(await readLearningData(page), 'wordbookMembers').length)
    .toBe(rows(removed, 'wordbookMembers').length - 1);
  await check(removed);

  const shifted = await arm();
  await go(page, pages, '/settings?panel=rules');
  await page.getByLabel('学习日切换时间').selectOption('900');
  await expect.poll(async () => rows(await readLearningData(page), 'settings')[0].dayBoundaryMinutes).toBe(900);
  await check(shifted);

  const switched = await arm();
  await go(page, pages);
  await button(page, /切换当前单词本/).click();
  await page.getByRole('option', { name: '第二本', exact: true }).click();
  await expect(button(page, /切换当前单词本：第二本/)).toBeVisible();
  await check(switched);
  await observer.evaluate(() => { window.forecastProbe.fail = true; });
  await foreground(observer);
  await expect(observer.getByText('到期预测暂时不可用')).toBeVisible();
  await expect(button(observer, '开始背词')).toBeEnabled();
  await foreground(observer);
  await expect(label).toHaveText(expectedForecast(await readLearningData(page), time));
  const prior = await arm();
  await restore(page, pages, file);
  const restored = await readLearningData(page);
  expect(restored.generation).toBe(prior.generation! + 1);
  await release();
  await expect(observer.getByRole('link', { name: '在新页面打开首页' })).toBeVisible();
  await expect(label).toHaveCount(0);
  await go(page, pages);
  await expect(page.getByText(expectedForecast(restored, time))).toBeVisible({ timeout: 60_000 });
  await unchanged(page, restored);
});

async function focusInside(dialog: Locator) {
  expect(await dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
}

async function cycle(page: Page, dialog: Locator) {
  await focusInside(dialog);
  for (const key of ['Tab', 'Shift+Tab']) {
    const start = await page.evaluateHandle(() => document.activeElement);
    let wrapped = false;
    for (let i = 0; i < 12 && !wrapped; i++) {
      await page.keyboard.press(key);
      await focusInside(dialog);
      wrapped = await start.evaluate(el => el === document.activeElement);
    }
    expect(wrapped).toBe(true);
    await start.dispose();
  }
}

test('UI-P1-1 嵌套选择器隔离笔记草稿，关闭后只按明确操作保存和加入', async ({ page, pages }) => {
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    let committed = 0;
    Object.defineProperty(window, 'notePuts', { get: () => committed });
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'user4_wordNotes') this.transaction.addEventListener('complete', () => committed++);
      return put.apply(this, args);
    };
  });
  const puts = () => page.evaluate(() => Reflect.get(window, 'notePuts'));
  await setup(page, pages);
  await page.setViewportSize(wide);
  await go(page, pages, '/books');
  await button(page, '新建单词本').click();
  await page.getByLabel('单词本名称').fill('目标本');
  await button(page, '创建单词本').click();
  await expect(button(page, '切换浏览单词本：目标本')).toBeVisible();
  await button(page, '切换浏览单词本：目标本').click();
  await page.getByRole('dialog', { name: '选择浏览单词本' }).getByRole('option', { name: /手机测试词本/ }).click();
  await button(page, /^abandon/).click();
  const panel = page.locator('aside[aria-label="词条详情"]');
  const trigger = button(panel, '加入其他单词本…');
  const picker = page.getByRole('dialog', { name: '选择目标单词本' });
  const search = page.getByLabel('搜索单词本成员');
  const note = page.getByLabel('笔记', { exact: true });
  const text = '仍在另一个模态之后的草稿';
  await button(panel, '添加笔记').click();
  await note.fill(text);
  const save = button(panel, '保存笔记');
  const hiddenSave = await save.elementHandle();
  const before = await readLearningData(page);
  expect(Object.keys(before.stores)).toHaveLength(13);
  await trigger.press('Enter');
  await expect(picker).toBeVisible();
  await focusInside(picker);
  for (const key of ['Shift+Tab', 'Shift+Tab', 'Space']) {
    await page.keyboard.press(key);
    await focusInside(picker);
  }
  const afterKeys = await readLearningData(page);
  expect(afterKeys).toEqual(before);
  expect(await puts()).toBe(0);
  await cycle(page, picker);
  const blocked = async () => {
    expect(await hiddenSave.evaluate(el => {
      (el as HTMLElement).focus();
      return el !== document.activeElement && !!el.closest('[inert]');
    })).toBe(true);
    await focusInside(picker);
  };
  await blocked();
  await panel.focus();
  await focusInside(picker);
  await page.setViewportSize(phone);
  await expect(panel).toHaveAttribute('aria-modal', 'true');
  await blocked();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(note).toHaveValue(text);
  expect(await search.evaluate(el => !!el.closest('[inert]'))).toBe(true);
  await trigger.click();
  await cycle(page, picker);
  await page.setViewportSize(wide);
  await expect(panel).toHaveAttribute('role', 'complementary');
  await blocked();
  await button(picker, '关闭').click();
  await expect(trigger).toBeFocused();
  await expect(page.locator('[inert]')).toHaveCount(0);
  await search.focus();
  await expect(search).toBeFocused();
  await expect(note).toHaveValue(text);
  await trigger.press('Enter');
  await expect(picker).toBeVisible();
  if (test.info().project.use.hasTouch) await page.touchscreen.tap(10, 10);
  else await page.mouse.click(10, 10);
  await expect(trigger).toBeFocused();
  const afterAttempts = await readLearningData(page);
  expect(afterAttempts).toEqual(before);
  expect(await puts()).toBe(0);
  await save.click();
  await expect(button(panel, '删除笔记')).toBeVisible();
  const saved = await readLearningData(page);
  expect(await puts()).toBe(1);
  expect(changed(before, saved)).toEqual(['wordNotes']);
  expect(saved.generation).toBe(before.generation);
  expect(rows(saved, 'wordNotes')).toEqual([{ wordId: 'word:v1:abandon', text, examples: [], updatedAt: at }]);
  await trigger.press('Enter');
  await picker.getByRole('option', { name: /^目标本/ }).click();
  await expect(picker).toHaveCount(0);
  await expect(trigger).toBeFocused();
  const joined = await readLearningData(page);
  expect(changed(saved, joined)).toEqual(['wordbookMembers']);
  const members = rows(saved, 'wordbookMembers');
  const target = rows(saved, 'wordbooks').find(row => row.name === '目标本')!;
  expect(rows(joined, 'wordbookMembers')).toHaveLength(members.length + 1);
  expect(rows(joined, 'wordbookMembers')).toEqual(expect.arrayContaining([...members,
    expect.objectContaining({ wordId: 'word:v1:abandon', wordbookId: target.id })]));
  expect(joined.generation).toBe(before.generation);
  await writeFile(test.info().outputPath('nested.json'), JSON.stringify({ before, afterKeys, afterAttempts,
    saved, joined, notePuts: await puts() }));
});

test('UI-P1-1 嵌套删除确认只关闭顶层，忙碌时不接受 Escape 或遮罩关闭', async ({ page, pages }) => {
  await setup(page, pages);
  await go(page, pages, '/custom/new?word=zzmodal');
  await page.getByLabel('单词', { exact: true }).fill('zzmodal');
  await page.getByLabel('中文释义（选填）').fill('模态验证');
  await page.getByRole('checkbox', { name: /同时加入当前单词本/ }).check();
  await button(page, '创建词条').click();
  await expect(page.getByRole('heading', { name: 'zzmodal', exact: true })).toBeVisible();
  await go(page, pages, '/books');
  const row = button(page, /^zzmodal/);
  await row.click();
  const panel = page.locator('aside[aria-label="词条详情"]');
  await button(panel, '添加笔记').click();
  await page.getByLabel('笔记', { exact: true }).fill('保留');
  await button(panel, '保存笔记').click();
  const remove = button(panel, '删除笔记');
  await expect(remove).toBeVisible();
  const before = await readLearningData(page);
  for (const name of ['删除笔记', '删除自定义词条']) {
    const trigger = button(panel, name);
    const dialog = page.getByRole('dialog', { name, exact: true });
    await trigger.press('Enter');
    await expect(button(dialog, '取消')).toBeFocused();
    await cycle(page, dialog);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(panel).toHaveAttribute('aria-modal', 'true');
    await page.setViewportSize(wide);
    await trigger.click();
    await expect(button(dialog, '取消')).toBeFocused();
    await cycle(page, dialog);
    await page.setViewportSize(phone);
    await expect(panel).toHaveAttribute('aria-modal', 'true');
    await button(dialog, '取消').click();
    await expect(trigger).toBeFocused();
    await unchanged(page, before);
  }
  await remove.press('Enter');
  const dialog = page.getByRole('dialog', { name: '删除笔记' });
  await lockStore(page, 'wordNotes');
  try {
    await button(dialog, '删除').click();
    await expect(button(dialog, '取消')).toBeDisabled();
    await page.keyboard.press('Escape');
    await page.mouse.click(10, 10);
    await page.keyboard.press('Tab');
    await expect(dialog).toBeVisible();
    await focusInside(dialog);
  } finally {
    await releaseStore(page);
  }
  await expect(button(panel, '添加笔记')).toBeVisible();
  await expect(panel).toBeFocused();
  const deleted = await readLearningData(page);
  expect(changed(before, deleted)).toEqual(['wordNotes']);
  expect(rows(deleted, 'wordNotes')).toHaveLength(0);
  expect(deleted.generation).toBe(before.generation);
  await page.keyboard.press('Escape');
  await expect(row).toBeFocused();
  await expect(page.locator('[inert]')).toHaveCount(0);
});

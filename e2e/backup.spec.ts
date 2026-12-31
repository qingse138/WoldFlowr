import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import type { BackupTables } from '../src/types/backup';
import { canonicalBackupJson } from '../src/services/backup-format';
import { buildRealDictFixture } from './dict-fixture';
import { deployedBackupDist, deployedConsolidationDist, deployedDist, legacyDist, test } from './pwa-server';
import { applyUpdate, beginConsolidation, beginSpelling, checkUpdate, confirmUpdate, createBook, importTestWords, lockStore, rateFirstWord,
  readLearningData, releaseStore, software } from './pwa-ui';

const panel = (page: Page) => page.getByRole('region', { name: '数据备份与恢复' });
const restoreDialog = (page: Page) => page.getByRole('dialog', { name: '确认全量替换当前数据' });
const finalConfirm = (page: Page) => restoreDialog(page).getByRole('button', { name: '确认替换并恢复' });
const savedTime = (page: Page) => panel(page).getByText(/^上次备份：/);

async function disableFileShare(page: Page) {
  await page.addInitScript(() => Object.defineProperty(navigator, 'canShare', { value: () => false }));
}

async function downloadBackup(page: Page): Promise<Buffer> {
  const event = page.waitForEvent('download');
  await panel(page).getByRole('button', { name: '保存备份文件' }).click();
  const file = await event;
  expect(file.suggestedFilename()).toMatch(/^wordflow-(backup|before-restore)-.+\.json$/);
  const path = await file.path();
  if (!path) throw new Error('Missing downloaded backup');
  return readFile(path);
}

async function exportFile(page: Page) {
  await panel(page).getByRole('button', { name: '完整备份', exact: true }).click();
  return downloadBackup(page);
}

async function loadFile(page: Page, buffer: Buffer) {
  const chooser = page.waitForEvent('filechooser');
  await panel(page).getByRole('button', { name: '选择备份文件恢复' }).click();
  await (await chooser).setFiles({ name: 'wordflow-backup.json', mimeType: 'application/json', buffer });
}

async function prepareProtection(page: Page) {
  await panel(page).getByRole('button', { name: '生成恢复前保护备份' }).click();
  await expect(panel(page).getByRole('button', { name: '我已保存保护备份' })).toHaveCount(0);
  return downloadBackup(page);
}

async function acknowledgeProtection(page: Page) {
  await panel(page).getByRole('button', { name: '我已保存保护备份' }).click();
  await expect(restoreDialog(page)).toBeVisible();
}

async function writeRows(page: Page, rows: Partial<BackupTables>) {
  await page.evaluate(values => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('WordFlow');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const prefix = db.version < 20 ? '' : db.version < 30 ? 'user2_' : db.version < 40 ? 'user3_' : 'user4_';
      const names = Object.keys(values).map(name => prefix + name);
      const tx = db.transaction(names, 'readwrite');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
      Object.values(values).forEach((records, i) => {
        for (const record of records) tx.objectStore(names[i]).put(record);
      });
    };
  }), rows);
}

function readLocalResources(page: Page) {
  return page.evaluate(async () => {
    const dictionary = await new Promise<unknown[]>((resolve, reject) => {
      const open = indexedDB.open('WordFlow');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const names = ['dictionary', 'dictionaryImports'];
        const tx = db.transaction(names, 'readonly');
        const rows = names.map(name => tx.objectStore(name).getAll());
        tx.oncomplete = () => { db.close(); resolve(rows.map(request => request.result)); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
    });
    const shell = (await caches.keys()).filter(name => name.startsWith('wordflow-shell:')).sort();
    const shellKeys = await Promise.all(shell.map(async name => (await (await caches.open(name)).keys()).map(key => key.url).sort()));
    return { dictionary, shell, shellKeys, controller: navigator.serviceWorker.controller?.scriptURL };
  });
}

async function seedAdditionalBackupRows(page: Page) {
  const started = (await readLearningData(page)).stores as unknown as BackupTables;
  const [book] = started.wordbooks;
  const [review] = started.recallReviews;
  const [card] = started.recallCards;
  const { wordId, reviewedAt, studyDate } = review;
  const spellingId = 'spelling-checkpoint';
  await writeRows(page, {
    customWords: [{ id: 'word:v1:Notebook', word: 'Notebook', normalizedWord: 'notebook', translation: '笔记本' }],
    wordNotes: [{ wordId, text: '原设备笔记', examples: ['Example.'], updatedAt: reviewedAt }],
    dailyPlans: [{ studyDate, newWordTarget: 3, reviewTarget: 40, spellingTarget: 4 }],
    spellingCards: [{ wordId, fsrs: card.fsrs, status: 'correct', consecutiveFirstTryWithoutHints: 1 }],
    spellingReviews: [{ id: 'spelling-review', wordId, sessionId: spellingId, studyDate, reviewedAt, rating: 'Good' }],
    learningSessions: [{ id: spellingId, mode: 'spelling', spellingMode: 'manual', studyDate, startedAt: reviewedAt,
      updatedAt: reviewedAt, activeDurationMs: 10, completedAt: null, status: 'active', scope: 'wordbook',
      wordbookId: book.id, queue: [wordId, 'word:v1:ability'], position: 1 }],
  });
}

test('真实 IndexedDB：文件导出、全新设备预览及 13 张表逐项恢复', async ({ pages, page, browser, consolidationHarness }) => {
  pages.dictionary = buildRealDictFixture();
  await disableFileShare(page);
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(pages.url + '#/');
  await createBook(page);
  await page.goto(pages.url + '#/');
  await rateFirstWord(page);
  const studyUrl = page.url();
  const round = await beginConsolidation(page, consolidationHarness);
  await page.evaluate(({ session, current, generation }) => window.wordFlowConsolidationTest.rateConsolidation({
    sessionId: session.id, operationId: current.operationId, activeDurationMs: 770, rating: 'Again',
  }, generation), round);

  await seedAdditionalBackupRows(page);
  await page.goto(pages.url + '#/settings?panel=all');
  const before = await readLearningData(page);
  expect(Object.values(before.stores).map(rows => rows.length)).toHaveLength(13);
  expect(Object.values(before.stores).every(rows => rows.length > 0)).toBe(true);
  const file = await exportFile(page);
  expect(JSON.parse(file.toString()).tables).toEqual(before.stores);
  await expect(savedTime(page)).toHaveCount(0);
  await panel(page).getByRole('button', { name: '我已保存完整备份' }).click();
  await expect(savedTime(page)).toBeVisible();

  const fresh = await browser.newContext();
  try {
    const receiver = await fresh.newPage();
    await disableFileShare(receiver);
    await receiver.goto(pages.url + '#/settings?panel=all');
    await expect(software(receiver).getByText('可完整离线使用')).toBeVisible();
    const empty = await readLearningData(receiver);
    expect(Object.values(empty.stores).every(rows => rows.length === 0)).toBe(true);
    const resources = await readLocalResources(receiver);
    await receiver.evaluate(async url => {
      await (await caches.open('unrelated-cache')).put(url, new Response('unchanged'));
    }, pages.url + 'test/sentinel');
    await loadFile(receiver, file.subarray(0, file.length - 7));
    await expect(panel(receiver).getByRole('alert')).toContainText(/截断|损坏|不完整/);
    await loadFile(receiver, file);
    await expect(panel(receiver).getByText('格式 v5 · 数据库 v4')).toBeVisible();
    await expect(panel(receiver).getByText('1 条背诵 · 1 条拼写 · 1 条今日巩固')).toBeVisible();
    const protection = await prepareProtection(receiver);
    expect(JSON.parse(protection.toString()).tables).toEqual(empty.stores);
    await acknowledgeProtection(receiver);
    await restoreDialog(receiver).getByRole('button', { name: '取消', exact: true }).click();
    expect(await readLearningData(receiver)).toEqual(empty);
    await acknowledgeProtection(receiver);
    await finalConfirm(receiver).click();
    await expect(receiver.getByText('已恢复备份，学习数据已重新加载。')).toBeVisible();
    expect(await readLearningData(receiver)).toEqual({ ...before, generation: 1 });
    expect(await readLocalResources(receiver)).toEqual(resources);
    expect(await receiver.evaluate(async url => (await (await caches.open('unrelated-cache')).match(url))?.text(),
      pages.url + 'test/sentinel')).toBe('unchanged');
    await receiver.goto(studyUrl);
    await expect(receiver.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
    await receiver.addScriptTag({ content: consolidationHarness });
    expect(await receiver.evaluate(id => window.wordFlowConsolidationTest.getConsolidationSession(id), round.session.id))
      .toMatchObject({ state: 'awaiting-continuation', generation: 1, session: { activeDurationMs: 770 } });
  } finally {
    await fresh.close();
  }
});

test('真实 IndexedDB：确认过期后以新保护备份重试，恢复期间禁止更新，跨构建保留数据', async ({ pages, page, context }) => {
  pages.dictionary = buildRealDictFixture();
  await disableFileShare(page);
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(pages.url + '#/');
  await createBook(page);
  await page.goto(pages.url + '#/');
  await rateFirstWord(page);
  const studyUrl = page.url();
  await page.goto(pages.url + '#/settings?panel=all');
  const before = await readLearningData(page);
  const file = await exportFile(page);
  await loadFile(page, file);
  await prepareProtection(page);
  await acknowledgeProtection(page);

  const observer = await context.newPage();
  await observer.goto(studyUrl);
  await expect(observer.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
  const locker = await context.newPage();
  await locker.goto(new URL('/outside', pages.url).href);
  const [settings] = before.stores.settings as BackupTables['settings'];
  await writeRows(locker, { settings: [{ ...settings, theme: 'dark', backupReminderDays: 21 }] });
  const changed = await readLearningData(locker);
  await page.bringToFront();
  await finalConfirm(page).click();
  await expect(panel(page).getByText(/当前数据在确认期间已变化/)).toBeVisible();
  expect(await readLearningData(page)).toEqual(changed);
  await expect(panel(page).getByRole('button', { name: '我已保存保护备份' })).toHaveCount(0);
  expect(JSON.parse((await downloadBackup(page)).toString()).tables).toEqual(changed.stores);

  pages.release = 'pwa-new';
  await checkUpdate(page).click();
  await expect(applyUpdate(page)).toBeEnabled();
  await acknowledgeProtection(page);
  await lockStore(locker, 'wordbooks');
  try {
    await finalConfirm(page).click();
    await expect(applyUpdate(page)).toBeDisabled();
    await expect(software(page).getByText(/请等待保存、导入或恢复完成/)).toBeVisible();
    await expect(software(page).getByText(/构建 pwa-old/)).toBeVisible();
  } finally {
    await releaseStore(locker);
  }
  await expect(page.getByText('已恢复备份，学习数据已重新加载。')).toBeVisible();
  await expect(observer).toHaveURL(pages.url + '#/');
  await expect(observer.getByRole('button', { name: '继续背词', exact: true })).toBeVisible();
  expect(await readLearningData(page)).toEqual({ ...before, generation: 1 });
  await confirmUpdate(page);
  await expect(software(page).getByText(/构建 pwa-new/)).toBeVisible();
  expect(await readLearningData(page)).toEqual({ ...before, generation: 1 });
  await page.goto(studyUrl);
  await expect(page.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
});

test('真实 IndexedDB：v4 文件全量恢复拼写断点和提示并隔离旧代次', async ({ pages, page, spellingHarness }) => {
  pages.dictionary = buildRealDictFixture();
  await disableFileShare(page);
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(pages.url + '#/');
  await createBook(page);
  await page.goto(pages.url + '#/settings?panel=all');
  await page.addScriptTag({ content: spellingHarness });

  const { view } = await beginSpelling(page, { prompt: 'translation', selection: 'manual',
    wordIds: ['word:v1:abandon', 'word:v1:ability'] });
  const id = view.session.id;
  expect(view.current.prompt).toMatchObject({ kind: 'translation' });
  await page.evaluate(({ view, id }) => window.wordFlowSpellingTest.submitSpellingAnswer({
    sessionId: id, operationId: view.current.operationId, answer: 'abandon', activeDurationMs: 213,
  }, view.generation), { view, id });
  const pending = await page.evaluate(id => window.wordFlowSpellingTest.getSpellingSession(id), id);
  if (pending.state !== 'ready') throw new Error('Expected second spelling prompt');
  const input = { sessionId: id, operationId: pending.current.operationId, answer: 'ability' };
  await page.evaluate(({ input, generation }) => window.wordFlowSpellingTest.getSpellingHint(input, 'length', generation),
    { input, generation: pending.generation });

  const before = await readLearningData(page);
  const file = await exportFile(page);
  expect(JSON.parse(file.toString())).toMatchObject({ formatVersion: 5, databaseVersion: 4, tables: before.stores });
  const { integrity, ...payload } = JSON.parse(file.toString()) as {
    integrity: { algorithm: string; sha256: string }; tables: BackupTables; counts: Record<keyof BackupTables, number>;
  };
  payload.tables.learningSessions = payload.tables.learningSessions.filter(session => session.id !== id);
  payload.counts.learningSessions = payload.tables.learningSessions.length;
  const sha256 = createHash('sha256').update(canonicalBackupJson(payload)).digest('hex');
  await loadFile(page, Buffer.from(JSON.stringify({ ...payload, integrity: { ...integrity, sha256 } })));
  await expect(panel(page).getByRole('alert')).toContainText('拼写答案、评分或操作标识与断点不符');
  await expect(panel(page).getByRole('button', { name: '生成恢复前保护备份' })).toHaveCount(0);
  expect(await readLearningData(page)).toEqual(before);

  await loadFile(page, file);
  await expect(panel(page).getByText('格式 v5 · 数据库 v4')).toBeVisible();
  await prepareProtection(page);
  await acknowledgeProtection(page);
  await finalConfirm(page).click();
  await expect(page.getByText('已恢复备份，学习数据已重新加载。')).toBeVisible();
  expect(await readLearningData(page)).toEqual({ ...before, generation: 1 });
  const stale = await page.evaluate(async ({ input, generation }) => {
    try {
      await window.wordFlowSpellingTest.submitSpellingAnswer(input, generation);
      return 'unexpected-success';
    } catch (error) {
      return (error as { code: string }).code;
    }
  }, { input, generation: pending.generation });
  expect(stale).toBe('generation-changed');
  const resumed = await page.evaluate(id => window.wordFlowSpellingTest.resumeSpellingSession(id, 1), id);
  expect(resumed).toMatchObject({ state: 'ready', session: { position: 1 }, current: { hintsUsed: ['length'] } });
  const scored = await page.evaluate(input => window.wordFlowSpellingTest.submitSpellingAnswer(input, 1), input);
  expect(scored.review.rating).toBe('Hard');
  expect((await readLearningData(page)).stores.spellingCards).toMatchObject([
    { wordId: 'word:v1:abandon', fsrs: { reps: 1 }, consecutiveFirstTryWithoutHints: 1 },
    { wordId: 'word:v1:ability', fsrs: { reps: 1 }, consecutiveFirstTryWithoutHints: 0 },
  ]);
});

test('正式 2H 旧页面拒绝覆盖或导出已有 3A 拼写记录的同一数据库', async ({ pages, page, context, spellingHarness }) => {
  test.skip(!deployedConsolidationDist, 'Requires the deployed d790364 dist via WORDFLOW_D790364_DIST');
  pages.dictionary = buildRealDictFixture();
  pages.release = 'deployed-d790364';
  await disableFileShare(page);
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText(/构建 d790364/)).toBeVisible();
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(pages.url + '#/');
  await createBook(page);
  await page.goto(pages.url + '#/settings?panel=all');
  const oldFile = await exportFile(page);
  expect(JSON.parse(oldFile.toString())).toMatchObject({ formatVersion: 3, databaseVersion: 3 });
  await loadFile(page, oldFile);
  await prepareProtection(page);
  await acknowledgeProtection(page);

  const newer = await context.newPage();
  await newer.goto(pages.url + '#/settings?panel=all');
  await expect(software(newer).getByText(/构建 d790364/)).toBeVisible();
  pages.release = 'pwa-new';
  await checkUpdate(newer).click();
  await expect(applyUpdate(newer)).toBeEnabled();
  await confirmUpdate(newer);
  await expect(newer.getByRole('alert')).toContainText('关闭其他 WordFlow 页面');
  await page.close();
  await expect(software(newer).getByText(/构建 pwa-new/)).toBeVisible();
  await loadFile(newer, oldFile);
  await expect(panel(newer).getByText('格式 v3 · 数据库 v3')).toBeVisible();
  await newer.addScriptTag({ content: spellingHarness });
  const { view } = await beginSpelling(newer, { selection: 'manual', prompt: 'dictation',
    wordIds: ['word:v1:abandon', 'word:v1:ability'] });
  await newer.evaluate(view => window.wordFlowSpellingTest.submitSpellingAnswer({
    sessionId: view.session.id, operationId: view.current.operationId, answer: 'abandon',
  }, view.generation), view);
  const before = await readLearningData(newer);
  expect(before.version).toBe(40);
  expect(before.stores.spellingReviews).toHaveLength(1);

  const bypass = await context.newPage();
  const oldIndex = new URL('/outside', pages.url).href;
  await bypass.route(oldIndex, route => route.fulfill({ path: join(deployedConsolidationDist!, 'index.html') }));
  await bypass.route(pages.url + 'assets/*', route => route.fulfill({
    path: join(deployedConsolidationDist!, 'assets', basename(new URL(route.request().url()).pathname)),
  }));
  await bypass.goto(oldIndex + '#/settings?panel=all');
  await expect(bypass.getByRole('alert')).toBeVisible();
  await expect(panel(bypass)).toHaveCount(0);
  expect(await readLearningData(newer)).toEqual(before);
  await bypass.close();
});

test('真实 IndexedDB：最后一张表的约束失败回滚所有清空和写入', async ({ pages, page, consolidationHarness }) => {
  pages.dictionary = buildRealDictFixture();
  await disableFileShare(page);
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(pages.url + '#/');
  await createBook(page);
  await page.goto(pages.url + '#/');
  await rateFirstWord(page);
  const round = await beginConsolidation(page, consolidationHarness);
  await page.evaluate(({ session, current, generation }) => window.wordFlowConsolidationTest.rateConsolidation({
    sessionId: session.id, operationId: current.operationId, activeDurationMs: 770, rating: 'Good',
  }, generation), round);
  await page.goto(pages.url + '#/settings?panel=all');
  const file = await exportFile(page);
  const snapshot = await readLearningData(page);
  const [book] = snapshot.stores.wordbooks as BackupTables['wordbooks'];
  await writeRows(page, { wordbooks: [{ ...book, name: '恢复失败前的本地书名' }] });
  const before = await readLearningData(page);
  await loadFile(page, file);
  await prepareProtection(page);
  await acknowledgeProtection(page);

  await page.evaluate(() => {
    const { add, clear } = IDBObjectStore.prototype;
    const cleared: string[] = [];
    Reflect.set(window, 'restoreClearedStores', cleared);
    IDBObjectStore.prototype.clear = function () {
      cleared.push(this.name);
      return clear.call(this);
    };
    IDBObjectStore.prototype.add = function (value, key) {
      const result = add.call(this, value, key);
      // The second request uses the same real IndexedDB key.
      return this.name === 'user4_consolidationRatings' ? add.call(this, value, key) : result;
    };
  });
  await finalConfirm(page).click();
  await expect(panel(page).getByRole('alert')).toContainText('恢复前的数据已保留');
  expect(await page.evaluate(() => Reflect.get(window, 'restoreClearedStores'))).toEqual([
    'customWords', 'wordNotes', 'wordbooks', 'wordbookMembers', 'recallCards', 'recallReviews',
    'spellingCards', 'spellingReviews', 'dailyPlans', 'learningSessions', 'settings', 'consolidationSessions', 'consolidationRatings',
  ].map(name => 'user4_' + name));
  expect(await readLearningData(page)).toEqual(before);
});

test('先前 8ef536f 软件产物的用户数据升级后可完整备份', async ({ pages, page }) => {
  test.skip(!legacyDist, 'Requires the audited 8ef536f dist via WORDFLOW_8EF536F_DIST');
  pages.dictionary = buildRealDictFixture();
  pages.release = 'legacy-8ef536f';
  await disableFileShare(page);
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText(/构建 8ef536f/)).toBeVisible();
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  await page.goto(pages.url + '#/');
  await createBook(page);
  await page.goto(pages.url + '#/');
  await rateFirstWord(page, true);
  const studyUrl = page.url();
  await page.goto(pages.url + '#/settings?panel=all');
  const before = await readLearningData(page);
  pages.release = 'pwa-new';
  await checkUpdate(page).click();
  await expect(applyUpdate(page)).toBeEnabled();
  await confirmUpdate(page);
  await expect(software(page).getByText(/构建 pwa-new/)).toBeVisible();
  expect(await readLearningData(page)).toEqual({ ...before, version: 40, generation: 0 });
  expect(JSON.parse((await exportFile(page)).toString()).tables).toEqual(before.stores);
  await page.goto(studyUrl);
  await expect(page.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
});

test('分享取消及分享返回均等待用户确认，持久化与可调整提醒正确显示', async ({ pages, page }) => {
  pages.dictionary = buildRealDictFixture();
  await page.addInitScript(() => {
    let shares = 0;
    let persistent = false;
    Object.defineProperties(navigator, {
      canShare: { value: (data: ShareData) => data.files?.[0].name.endsWith('.json') },
      share: { value: async ({ files }: ShareData) => {
        if (!navigator.userActivation.isActive || !files?.length) throw new Error('Missing user activation or file');
        if (++shares === 1) throw new DOMException('Canceled in test', 'AbortError');
      } },
      storage: { value: { persisted: async () => persistent, persist: async () => { persistent = true; return true; } } },
    });
  });
  const time = +new Date('2026-12-10T12:00:00Z');
  await page.clock.setFixedTime(new Date(time));
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(panel(page).getByText('存储持久化：未获批')).toBeVisible();
  await panel(page).getByRole('button', { name: '申请持久存储' }).click();
  await expect(panel(page).getByText('存储持久化：已获批')).toBeVisible();
  await panel(page).getByRole('spinbutton', { name: '备份提醒间隔（天）' }).fill('2');
  await panel(page).getByRole('button', { name: '保存提醒间隔' }).click();
  await expect(panel(page).getByText('备份提醒已设为每 2 天。')).toBeVisible();
  await panel(page).getByRole('button', { name: '完整备份', exact: true }).click();

  const save = panel(page).getByRole('button', { name: '保存备份文件' });
  const ack = panel(page).getByRole('button', { name: '我已保存完整备份' });
  await save.click();
  await expect(panel(page).getByText(/分享已取消/)).toBeVisible();
  await expect(ack).toHaveCount(0);
  await expect(savedTime(page)).toHaveCount(0);
  await save.click();
  await expect(panel(page).getByText(/分享窗口已关闭/)).toBeVisible();
  await expect(savedTime(page)).toHaveCount(0);
  await ack.click();
  await expect(savedTime(page)).toBeVisible();

  await page.goto(pages.url + '#/');
  await expect(page.getByRole('link', { name: '前往设置备份' })).toHaveCount(0);
  await page.clock.setFixedTime(new Date(time + 2 * 86_400_000 + 1));
  await page.reload();
  await expect(page.getByText('已超过设定的备份提醒间隔。')).toBeVisible();
});

async function disableRestoreBroadcast(page: Page) {
  await page.addInitScript(() => {
    const post = BroadcastChannel.prototype.postMessage;
    BroadcastChannel.prototype.postMessage = function (value) {
      if (this.name !== 'wordflow:data-restore') post.call(this, value);
    };
  });
}

async function traceTransactions(page: Page) {
  // Dexie binds the native transaction method when it opens the connection.
  await page.addInitScript(() => {
    const transact = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (names, access, options) {
      const tx = transact.call(this, names, access, options);
      const filter = Reflect.get(window, 'userTransactionFilter') as { table: string; mode: IDBTransactionMode } | undefined;
      if (this.name === 'WordFlow' && filter && tx.mode === filter.mode && tx.objectStoreNames.contains(filter.table)) {
        Reflect.set(window, 'observedUserTransaction', true);
      }
      return tx;
    };
  });
}

async function observeTransaction(page: Page, table: string, mode: IDBTransactionMode) {
  await page.evaluate(filter => {
    Reflect.set(window, 'userTransactionFilter', filter);
    Reflect.set(window, 'observedUserTransaction', false);
  }, { table, mode });
}

const awaitTransaction = (page: Page) =>
  expect.poll(() => page.evaluate(() => Reflect.get(window, 'observedUserTransaction'))).toBe(true);
const staleNotice = /数据已恢复，旧操作未执行/;

async function openDelete(page: Page, bookUrl: string) {
  await page.goto(bookUrl);
  await page.getByRole('button', { name: '单词本更多操作' }).click();
  await page.getByRole('button', { name: '删除单词本' }).click();
  await expect(page.getByRole('dialog', { name: /^删除「/ })).toBeVisible();
}

const confirmDelete = (page: Page) =>
  page.getByRole('dialog', { name: /^删除「/ }).getByRole('button', { name: '删除单词本' }).click();

const deleteConfirmation = (page: Page) =>
  page.getByRole('dialog', { name: /^删除「/ }).getByRole('button', { name: '删除单词本' });

async function clickDuringLock(button: Locator) {
  // The native keepalive transaction makes pointer hit-testing slow in WebKit.
  // Click the same enabled DOM button without waiting for a paint.
  await button.evaluate((element: HTMLButtonElement) => {
    if (element.disabled) throw new Error('The action must be enabled before clicking');
    element.click();
  });
}

async function authorizeRestore(page: Page, file: Buffer) {
  await loadFile(page, file);
  await prepareProtection(page);
  await acknowledgeProtection(page);
}

for (const kind of ['删除词本', '背诵评分', '写入设置'] as const) {
  test(`禁用恢复广播时，同一写锁后排队的旧操作被拒绝：${kind}`, async ({ pages, page, context }) => {
    test.setTimeout(120_000);
    pages.dictionary = buildRealDictFixture();
    await traceTransactions(page);
    await disableRestoreBroadcast(page);
    await disableFileShare(page);
    await page.goto(pages.url + '#/settings?panel=all');
    await expect(software(page).getByText('可完整离线使用')).toBeVisible();
    await page.goto(pages.url + '#/');
    await createBook(page);
    await page.goto(pages.url + '#/');
    await rateFirstWord(page);
    const studyUrl = page.url();
    await page.goto(pages.url + '#/settings?panel=all');
    const before = await readLearningData(page);
    const [book] = before.stores.wordbooks as BackupTables['wordbooks'];
    const file = await exportFile(page);
    await authorizeRestore(page, file);

    const other = await context.newPage();
    await traceTransactions(other);
    if (kind === '删除词本') {
      await openDelete(other, pages.url + '#/books/' + book.id);
      await observeTransaction(other, 'user4_wordbooks', 'readwrite');
    } else if (kind === '背诵评分') {
      await other.goto(studyUrl);
      await other.getByRole('button', { name: '显示释义' }).click();
      await observeTransaction(other, 'user4_settings', 'readonly');
    } else {
      await other.goto(pages.url + '#/settings?panel=all');
      await panel(other).getByLabel('备份提醒间隔（天）').fill('21');
      await observeTransaction(other, 'user4_settings', 'readwrite');
    }

    const locker = await context.newPage();
    await locker.goto(new URL('/outside', pages.url).href);
    await observeTransaction(page, 'user4_wordbooks', 'readwrite');
    const oldAction = kind === '删除词本' ? deleteConfirmation(other) : kind === '背诵评分'
      ? other.getByRole('button', { name: /^熟练/ })
      : panel(other).getByRole('button', { name: '保存提醒间隔' });
    await expect(oldAction).toBeEnabled();
    await lockStore(locker, 'wordbooks');
    try {
      await clickDuringLock(finalConfirm(page));
      await awaitTransaction(page);
      await clickDuringLock(oldAction);
      await awaitTransaction(other);
    } finally {
      await releaseStore(locker);
    }
    await Promise.all([
      expect(other.getByText(staleNotice)).toBeVisible(),
      expect(page.getByText('已恢复备份，学习数据已重新加载。')).toBeVisible(),
    ]);
    expect(await readLearningData(page)).toEqual({ ...before, generation: 1 });
  });
}

test('恢复前打开的删除确认与两次恢复之间导出的文件都保留原代次', async ({ pages, page, context }) => {
  pages.dictionary = buildRealDictFixture();
  await disableRestoreBroadcast(page);
  await disableFileShare(page);
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(pages.url + '#/');
  await createBook(page);
  await page.goto(pages.url + '#/settings?panel=all');
  const before = await readLearningData(page);
  const [book] = before.stores.wordbooks as BackupTables['wordbooks'];
  const file = await exportFile(page);
  const other = await context.newPage();
  await disableFileShare(other);
  await openDelete(other, pages.url + '#/books/' + book.id);

  await page.bringToFront();
  await authorizeRestore(page, file);
  await finalConfirm(page).click();
  await expect(page.getByText('已恢复备份，学习数据已重新加载。')).toBeVisible();
  await other.bringToFront();
  await confirmDelete(other);
  await expect(other.getByText(staleNotice)).toBeVisible();
  expect(await readLearningData(page)).toEqual({ ...before, generation: 1 });
  await other.goto(pages.url + '#/settings?panel=all');
  await other.reload(); // Bind the next export to generation 1.
  await exportFile(other);

  await page.bringToFront();
  await authorizeRestore(page, file);
  await finalConfirm(page).click();
  await expect.poll(async () => (await readLearningData(page)).generation).toBe(2);
  await other.bringToFront();
  await panel(other).getByRole('button', { name: '我已保存完整备份' }).click();
  await expect(panel(other).getByRole('alert')).toContainText(staleNotice);
  expect(await readLearningData(page)).toEqual({ ...before, generation: 2 });
});

async function traceOpens(page: Page, failVersionListing = false) {
  await page.addInitScript(failListing => {
    const trace: string[] = [];
    Reflect.set(window, 'wordFlowDatabaseTrace', trace);
    if (failListing) {
      IDBFactory.prototype.databases = async () => {
        trace.push('databases:failed');
        throw new DOMException('Injected failure in database enumeration', 'UnknownError');
      };
    }
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (name, version) {
      const request = version === undefined ? open.call(this, name) : open.call(this, name, version);
      if (name !== 'WordFlow') return request;
      trace.push(`request:${version ?? 'latest'}`);
      request.addEventListener('error', () => trace.push(`error:${request.error?.name}`));
      request.addEventListener('upgradeneeded', event => trace.push(`upgrade:${event.oldVersion}:${event.newVersion}`));
      request.addEventListener('success', () => {
        const conn = request.result;
        trace.push(`open:${conn.version}`);
        conn.addEventListener('versionchange', event => trace.push(`versionchange:${event.oldVersion}:${event.newVersion}`));
      });
      return request;
    };
    const close = IDBDatabase.prototype.close;
    IDBDatabase.prototype.close = function () {
      if (this.name === 'WordFlow') trace.push(`close:${this.version}`);
      return close.call(this);
    };
  }, failVersionListing);
}

function databaseTrace(page: Page) {
  return page.evaluate(() => Reflect.get(window, 'wordFlowDatabaseTrace') as string[]);
}

async function queueV1BookWrite(page: Page, book: BackupTables['wordbooks'][number]) {
  await page.evaluate(value => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('WordFlow', 10);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      db.onversionchange = () => db.close();
      const transaction = db.transaction('wordbooks', 'readwrite');
      const write = transaction.objectStore('wordbooks').put(value);
      const committed = new Promise<void>((done, failed) => {
        transaction.oncomplete = () => { db.close(); done(); };
        transaction.onabort = () => { db.close(); failed(write.error ?? transaction.error); };
      });
      Reflect.set(window, 'queuedV1BookWrite', committed);
      resolve();
    };
  }), book);
}

function makeV1File(stores: Record<string, unknown[]>) {
  const tables = Object.fromEntries(Object.entries(stores).filter(([name]) => !name.startsWith('consolidation')));
  const payload = { format: 'wordflow-backup', formatVersion: 1, databaseVersion: 1, appVersion: '0.2.0',
    exportedAt: +new Date('2026-12-10T12:00:00Z'),
    counts: Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, rows.length])), tables };
  const sha256 = createHash('sha256').update(canonicalBackupJson(payload)).digest('hex');
  return Buffer.from(JSON.stringify({ ...payload, integrity: { algorithm: 'SHA-256', sha256 } }));
}

test('部署版 c68e674 双页升级等待，保留仍在学习的旧页及排队写入，失败回滚后再原子迁移', async ({ pages, page, context }) => {
  test.skip(!deployedDist, 'Requires deployed Pages artifact via WORDFLOW_C68E674_DIST');
  test.setTimeout(150_000);
  pages.dictionary = buildRealDictFixture();
  pages.release = 'deployed-c68e674';
  await traceTransactions(page);
  await traceOpens(page);
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText(/构建 c68e674/)).toBeVisible();
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(pages.url + '#/');
  await createBook(page);
  await page.goto(pages.url + '#/');
  await rateFirstWord(page, true);
  const before = await readLearningData(page);
  expect(before).toMatchObject({ version: 10, generation: null });
  const [book] = before.stores.wordbooks as BackupTables['wordbooks'];
  const renamed = { ...book, name: '升级排队中的旧写入' };
  await page.goto(pages.url + '#/books/' + book.id);
  await page.getByRole('button', { name: '单词本更多操作' }).click();
  await page.getByRole('button', { name: '重命名', exact: true }).click();
  await page.getByLabel('新名称').fill(renamed.name);

  const updater = await context.newPage();
  await traceOpens(updater);
  await disableFileShare(updater);
  await updater.addInitScript(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name === 'runtimeState' && sessionStorage.getItem('failGenerationMigration') === 'yes') {
        sessionStorage.removeItem('failGenerationMigration');
        throw new Error('Injected failure in generation initialization');
      }
      return add.call(this, value, key);
    };
  });
  await updater.goto(pages.url + '#/settings?panel=all');
  await updater.evaluate(() => sessionStorage.setItem('failGenerationMigration', 'yes'));
  pages.release = 'pwa-new';
  await checkUpdate(updater).click();
  await expect(applyUpdate(updater)).toBeEnabled();
  // The other old tab cannot answer worker messages. Its native transactions
  // and the genuine old update entry point still run as usual.
  await page.evaluate(() => { ServiceWorker.prototype.postMessage = () => undefined; });

  const locker = await context.newPage();
  await locker.goto(new URL('/outside', pages.url).href);
  await observeTransaction(page, 'wordbooks', 'readwrite');
  await page.evaluate(() => { Reflect.get(window, 'wordFlowDatabaseTrace').length = 0; });
  await lockStore(locker, 'wordbooks');
  try {
    await clickDuringLock(page.getByRole('button', { name: '保存名称' }));
    await awaitTransaction(page);
    const reloaded = updater.waitForEvent('domcontentloaded');
    await clickDuringLock(applyUpdate(updater));
    await clickDuringLock(updater.getByRole('dialog', { name: '确认更新 WordFlow' })
      .getByRole('button', { name: '已保存，更新' }));
    await reloaded;
    await expect(updater.getByRole('alert')).toContainText('关闭其他 WordFlow 页面');
    await expect(panel(updater)).toHaveCount(0);
    expect(await databaseTrace(updater)).not.toContain('request:40');
    expect(await databaseTrace(page)).not.toContain('versionchange:10:40');
  } finally {
    await releaseStore(locker);
  }
  expect(await readLearningData(locker)).toEqual({ ...before, stores: { ...before.stores, wordbooks: [renamed] } });
  await page.goto(pages.url + '#/books');
  await page.getByRole('button', { name: '新建单词本' }).click();
  await page.getByLabel('单词本名称').fill('等待升级期间的词本');
  await page.getByRole('button', { name: '创建单词本' }).click();
  await page.getByRole('button', { name: /^等待升级期间的词本/ }).click({ timeout: 15_000 });
  await importTestWords(page);
  await page.goto(pages.url + '#/');
  await page.getByRole('button', { name: '继续学习', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^熟练/ }).click();
  await expect.poll(async () => (await readLearningData(locker)).stores.recallReviews.length).toBe(2);
  const lastV1 = await readLearningData(locker);
  expect(lastV1).toMatchObject({ version: 10, generation: null });
  expect(lastV1.stores.wordbooks).toHaveLength(2);
  expect(lastV1.stores.wordbookMembers).toHaveLength(4);

  const reopened = await context.newPage();
  await traceOpens(reopened);
  await context.setOffline(true);
  await reopened.goto(pages.url + '#/settings?panel=all');
  await expect(reopened.getByRole('alert')).toContainText('关闭其他 WordFlow 页面');
  expect(await databaseTrace(reopened)).not.toContain('request:40');
  await reopened.close();
  await context.setOffline(false);

  const lastQueued = { ...renamed, name: '迁移前最后排队的写入' };
  const expected = { ...lastV1.stores, wordbooks: (lastV1.stores.wordbooks as BackupTables['wordbooks'])
    .map(row => row.id === lastQueued.id ? lastQueued : row) };
  await lockStore(locker, 'wordbooks');
  try {
    await queueV1BookWrite(locker, lastQueued);
    await page.close();
    await expect.poll(() => databaseTrace(updater)).toContain('request:40');
  } finally {
    await releaseStore(locker);
  }
  await locker.evaluate(() => Reflect.get(window, 'queuedV1BookWrite'));
  await expect(updater.getByRole('alert')).toContainText('本地数据库暂时无法打开');
  expect(await readLearningData(locker)).toEqual({ ...lastV1, stores: expected });

  await updater.reload();
  await expect(software(updater).getByText(/构建 pwa-new/)).toBeVisible();
  expect(await readLearningData(updater)).toEqual({ version: 40, generation: 0, stores: expected });
  expect(Object.values((await readLearningData(locker, true)).stores).every(rows => rows.length === 0)).toBe(true);
  expect(JSON.parse((await exportFile(updater)).toString()).tables).toEqual(expected);
  const file = makeV1File(before.stores);
  await authorizeRestore(updater, file);
  await finalConfirm(updater).click();
  await expect(updater.getByText('已恢复备份，学习数据已重新加载。')).toBeVisible();
  const restored = { version: 40, generation: 1, stores: before.stores };
  expect(await readLearningData(updater)).toEqual(restored);

  // Bypass the service worker using the genuine cached old HTML and assets.
  // Opening the newer native version must still fail to write any user row.
  const bypass = await context.newPage();
  await traceOpens(bypass);
  const oldIndex = new URL('/outside', pages.url).href;
  await bypass.route(oldIndex, route => route.fulfill({ path: join(deployedDist!, 'index.html') }));
  await bypass.route(pages.url + 'assets/*', route => route.fulfill({
    path: join(deployedDist!, 'assets', basename(new URL(route.request().url()).pathname)),
  }));
  await bypass.goto(oldIndex + '#/');
  await bypass.getByRole('button', { name: '新建单词本' }).click();
  await bypass.getByLabel('单词本名称').fill('不得保存到旧表');
  await bypass.getByRole('button', { name: '创建单词本' }).click();
  await expect(bypass.getByRole('alert')).toBeVisible();
  await expect.poll(() => databaseTrace(bypass)).toEqual(expect.arrayContaining([
    'request:10', 'error:VersionError', 'request:latest', 'open:40',
  ]));
  expect(Object.values((await readLearningData(locker, true)).stores).every(rows => rows.length === 0)).toBe(true);
  expect(await readLearningData(updater)).toEqual(restored);
  await bypass.close();

  const offline = await context.newPage();
  await context.setOffline(true);
  await offline.goto(pages.url + '#/settings?panel=all');
  await expect(software(offline).getByText(/构建 pwa-new/)).toBeVisible();
  expect(await readLearningData(offline)).toEqual(restored);

  const oldCache = await offline.evaluate(async () => {
    for (const name of await caches.keys()) {
      if (!name.startsWith('wordflow-shell:')) continue;
      const cache = await caches.open(name);
      if ((await cache.keys()).some(key => key.url.endsWith('/index-Ck8fKpyA.js'))) return name;
    }
  });
  expect(oldCache).toBeTruthy();
  await offline.evaluate(async old => {
    for (const name of await caches.keys()) if (name.startsWith('wordflow-shell:') && name !== old) await caches.delete(name);
  }, oldCache);
  await offline.close();
  const repaired = await context.newPage();
  await expect(repaired.goto(pages.url + '#/settings?panel=all')).rejects.toThrow();
  await context.setOffline(false);
  await repaired.goto(pages.url + '#/settings?panel=all');
  await expect(software(repaired).getByText(/构建 pwa-new/)).toBeVisible();
  expect(await readLearningData(repaired)).toEqual(restored);
});

test('正式 2G 构建的退出、迁移、旧文件恢复与旧页面隔离', async ({ pages, page, context, consolidationHarness }) => {
  test.skip(!deployedBackupDist, 'Requires the deployed 2G artifact via WORDFLOW_2FC2A99_DIST');
  pages.dictionary = buildRealDictFixture();
  pages.release = 'deployed-2fc2a99';
  await disableFileShare(page);
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(pages.url + '#/');
  await createBook(page);
  await page.goto(pages.url + '#/');
  await rateFirstWord(page, true);
  const studyUrl = page.url();
  await page.goto(pages.url + '#/settings?panel=all');
  const v2File = await exportFile(page);
  const source = await readLearningData(page);
  expect(source.version).toBe(20);
  expect(JSON.parse(v2File.toString())).toMatchObject({ formatVersion: 2, databaseVersion: 2 });
  expect(JSON.parse(v2File.toString()).tables).not.toHaveProperty('consolidationSessions');
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('WordFlowSchemaCutover', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('policy');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('policy', 'readwrite');
      tx.objectStore('policy').put({ sealed: true, legacyNavigations: [] }, 'user-data');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }));

  const old = await context.newPage();
  await old.goto(studyUrl);
  await expect(old.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
  await traceOpens(page);
  pages.release = 'pwa-new';
  await checkUpdate(page).click();
  await expect(applyUpdate(page)).toBeEnabled();
  await confirmUpdate(page);
  await expect(page.getByRole('alert')).toContainText('关闭其他 WordFlow 页面');
  expect(await databaseTrace(page)).not.toContain('request:40');
  await old.getByRole('button', { name: '显示释义' }).click();
  await old.getByRole('button', { name: /^熟练/ }).click();
  await expect.poll(async () => (await readLearningData(old)).stores.recallReviews.length).toBe(2);
  const lastV2 = await readLearningData(old);
  expect(lastV2.version).toBe(20);
  await old.close();
  await expect(software(page).getByText(/构建 pwa-new/)).toBeVisible();
  expect(await readLearningData(page)).toEqual({ ...lastV2, version: 40 });

  const round = await beginConsolidation(page, consolidationHarness);
  await page.evaluate(({ session, current, generation }) => window.wordFlowConsolidationTest.rateConsolidation({
    sessionId: session.id, operationId: current.operationId, rating: 'Again', activeDurationMs: 400,
  }, generation), round);
  const beforeRestore = await readLearningData(page);
  expect(beforeRestore.stores.consolidationRatings).toHaveLength(1);
  const bypass = await context.newPage();
  const oldIndex = new URL('/outside', pages.url).href;
  await bypass.route(oldIndex, route => route.fulfill({ path: join(deployedBackupDist!, 'index.html') }));
  await bypass.route(pages.url + 'assets/*', route => route.fulfill({
    path: join(deployedBackupDist!, 'assets', basename(new URL(route.request().url()).pathname)),
  }));
  await bypass.goto(oldIndex + '#/settings?panel=all');
  await expect(bypass.getByRole('alert')).toBeVisible();
  await expect(panel(bypass)).toHaveCount(0);
  expect(await readLearningData(page)).toEqual(beforeRestore);
  await bypass.close();

  await loadFile(page, v2File);
  await expect(panel(page).getByText('格式 v2 · 数据库 v2')).toBeVisible();
  await expect(panel(page).getByText(/全量恢复会清空本机这两项数据/)).toBeVisible();
  const protection = await prepareProtection(page);
  expect(JSON.parse(protection.toString()).tables).toEqual(beforeRestore.stores);
  await acknowledgeProtection(page);
  await finalConfirm(page).click();
  const restored = { ...source, version: 40, generation: 1 };
  await expect.poll(() => readLearningData(page)).toEqual(restored);
  expect(await page.evaluate(async ({ session, current, generation }) => {
    try {
      await window.wordFlowConsolidationTest.rateConsolidation({
        sessionId: session.id, operationId: current.operationId, rating: 'Again',
      }, generation);
      return 'accepted';
    } catch (error) {
      return error instanceof Error && 'code' in error ? error.code : 'unexpected-error';
    }
  }, round)).toBe('generation-changed');

  const fallback = await page.evaluate(async scope => {
    const history = await caches.open(`wordflow-shell-history:${scope}`);
    const descriptors = await Promise.all((await history.keys()).map(async key => (await history.match(key))?.json()));
    const v2 = descriptors.find(entry => entry?.dataVersion === 2);
    if (!v2 || !await caches.has(v2.name)) throw new Error('Missing cached 2G build');
    for (const name of await caches.keys()) {
      if (name.startsWith(`wordflow-shell:${scope}:`) && name !== v2.name) await caches.delete(name);
    }
    return v2.name;
  }, pages.url);
  expect(fallback).toBeTruthy();
  const reopened = await context.newPage();
  await context.setOffline(true);
  await expect(reopened.goto(pages.url + '#/settings?panel=all')).rejects.toThrow();
  await context.setOffline(false);
  await reopened.goto(pages.url + '#/settings?panel=all');
  await expect(software(reopened).getByText(/构建 pwa-new/)).toBeVisible();
  expect(await readLearningData(reopened)).toEqual(restored);
});

for (const source of [
  { release: 'deployed-c68e674', artifact: deployedDist, version: 10 },
  { release: 'deployed-2fc2a99', artifact: deployedBackupDist, version: 20 },
] as const) {
  test(`P2-1 数据库枚举持续失败时升级正式原生版本 ${source.version}`, async ({ pages, page, context }) => {
    test.skip(!source.artifact, `Requires the deployed ${source.release} artifact`);
    pages.dictionary = buildRealDictFixture();
    pages.release = source.release;
    await page.goto(pages.url + '#/settings?panel=all');
    await expect(software(page).getByText('可完整离线使用')).toBeVisible();
    await page.goto(pages.url + '#/');
    await createBook(page);
    await page.goto(pages.url + '#/');
    await rateFirstWord(page, true);
    await seedAdditionalBackupRows(page);

    const old = await context.newPage();
    await old.goto(pages.url + '#/settings?panel=all');
    await expect(software(old).getByText('可完整离线使用')).toBeVisible();
    if (source.version === 20) {
      await old.evaluate(() => new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('WordFlow', 20);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('runtimeState', 'readwrite');
          tx.objectStore('runtimeState').put({ id: 'generation', value: 7 });
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onabort = () => { db.close(); reject(tx.error); };
        };
      }));
    }
    const before = await readLearningData(old);
    expect(before).toMatchObject({ version: source.version, generation: source.version === 20 ? 7 : null });
    expect(Object.entries(before.stores).filter(([name]) => !name.startsWith('consolidation')))
      .toHaveLength(11);
    expect(Object.entries(before.stores).every(([name, rows]) => name.startsWith('consolidation') || rows.length > 0)).toBe(true);
    const { dictionary } = await readLocalResources(old);
    expect(dictionary.every(rows => Array.isArray(rows) && rows.length > 0)).toBe(true);

    await page.goto(pages.url + '#/settings?panel=all');
    await traceOpens(page, true);
    pages.release = 'pwa-new';
    await checkUpdate(page).click();
    await expect(applyUpdate(page)).toBeEnabled();
    await confirmUpdate(page);
    await expect(page.getByRole('alert')).toContainText('关闭其他 WordFlow 页面');
    const waiting = await databaseTrace(page);
    expect(waiting).toContain('databases:failed');
    expect(waiting.filter(event => event.startsWith('request:'))).toEqual([]);
    expect(await readLearningData(old)).toEqual(before);
    await old.close();

    await expect(software(page).getByText(/构建 pwa-new/)).toBeVisible();
    const trace = await databaseTrace(page);
    expect(trace).toContain(`open:${source.version}`);
    expect(trace).toContain(`upgrade:${source.version}:40`);
    expect(trace.indexOf(`close:${source.version}`)).toBeGreaterThan(trace.indexOf(`open:${source.version}`));
    expect(trace.indexOf(`close:${source.version}`)).toBeLessThan(trace.indexOf('request:40'));
    expect(await readLearningData(page)).toEqual({ ...before, version: 40, generation: before.generation ?? 0 });
    expect((await readLocalResources(page)).dictionary).toEqual(dictionary);
  });
}

test('P2-1 数据库枚举失败时可初始化空库，并离线重新打开现有 v4', async ({ pages, page, context }) => {
  pages.dictionary = buildRealDictFixture();
  await traceOpens(page, true);
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  const initial = await databaseTrace(page);
  expect(initial).toContain('databases:failed');
  expect(initial).toContain('upgrade:0:1');
  expect(initial).toContain('error:AbortError');
  expect(initial.indexOf('error:AbortError')).toBeLessThan(initial.indexOf('request:40'));
  expect(initial).toContain('upgrade:0:40');
  expect(initial).not.toContain('open:1');
  const empty = await readLearningData(page);
  expect(empty).toMatchObject({ version: 40, generation: 0 });
  expect(Object.values(empty.stores).every(rows => rows.length === 0)).toBe(true);
  await page.goto(pages.url + '#/');
  await createBook(page);
  const before = await readLearningData(page);
  const { dictionary } = await readLocalResources(page);
  await context.setOffline(true);
  await page.goto(pages.url + '#/settings?panel=all');
  await page.reload();
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  const reopened = await databaseTrace(page);
  expect(reopened).toContain('databases:failed');
  expect(reopened).toContain('request:latest');
  expect(reopened).toContain('open:40');
  expect(reopened.some(event => event.startsWith('upgrade:'))).toBe(false);
  expect(await readLearningData(page)).toEqual(before);
  expect((await readLocalResources(page)).dictionary).toEqual(dictionary);
});

test('P2-1 数据库枚举失败且 v2 物理结构无法识别时保留原库', async ({ pages, page }) => {
  await page.goto(new URL('/outside', pages.url).href);
  const row = { id: 'unknown-layout', name: 'a record in an unsupported layout' };
  await page.evaluate(value => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('WordFlow', 20);
    open.onupgradeneeded = () => open.result.createObjectStore('wordbooks', { keyPath: 'id' }).add(value);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => { open.result.close(); resolve(); };
  }), row);
  await traceOpens(page, true);
  await page.goto(pages.url + '#/settings?panel=all');
  await expect.poll(() => databaseTrace(page)).toContain('close:20');
  await expect(page.getByRole('alert')).toContainText('暂时无法确认本地数据可安全升级');
  expect(await databaseTrace(page)).not.toContain('request:40');
  const preserved = await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('WordFlow');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('wordbooks', 'readonly');
      const get = tx.objectStore('wordbooks').getAll();
      tx.oncomplete = () => { db.close(); resolve({ version: db.version, names: [...db.objectStoreNames], rows: get.result }); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }));
  expect(preserved).toEqual({ version: 20, names: ['wordbooks'], rows: [row] });
});

async function recallFixture(page: Page, url: string) {
  await disableFileShare(page);
  await disableRestoreBroadcast(page);
  await page.goto(url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(url + '#/');
  await createBook(page);
  await page.goto(url + '#/');
  await rateFirstWord(page);
  return (await readLearningData(page)).stores as unknown as BackupTables;
}

const recallAction = (page: Page) => page.getByRole('button', { name: '重置背诵状态', exact: true });
const recallDialog = (page: Page) => page.getByRole('dialog', { name: '重置背诵状态' });
const confirmRecall = (page: Page) => recallDialog(page).getByRole('button', { name: '确认重置背诵状态' });

test('DEC-02 real scoring, shared card, silent full restore, two tabs and orphan reset', async ({ page, pages, context }) => {
  pages.dictionary = buildRealDictFixture();
  const original = await recallFixture(page, pages.url);
  const target = pages.url + '#/word/word%3Av1%3Aabandon';
  const peer = await context.newPage();
  await peer.goto(target);
  await recallAction(peer).click();
  await expect(confirmRecall(peer)).toBeEnabled();
  await page.goto(pages.url + '#/settings?panel=all');
  const file = await exportFile(page);
  await authorizeRestore(page, file);
  await finalConfirm(page).click();
  await expect.poll(async () => (await readLearningData(peer)).generation).toBe(1);
  const restored = await readLearningData(peer);
  await confirmRecall(peer).click();
  await expect(peer.getByText(/数据已恢复，旧操作未执行/).first()).toBeVisible();
  expect(await readLearningData(peer)).toEqual(restored);
  await peer.reload();
  await recallAction(peer).click();
  await expect(confirmRecall(peer)).toBeEnabled();

  await page.goto(pages.url + '#/books');
  await page.getByRole('button', { name: '新建单词本' }).click();
  await page.getByLabel('单词本名称').fill('第二个共享词本');
  await page.getByRole('button', { name: '创建单词本' }).click();
  await expect(page.getByRole('button', { name: '切换浏览单词本：第二个共享词本', exact: true })).toBeVisible();
  await importTestWords(page);
  const shared = await readLearningData(page);
  await confirmRecall(peer).click();
  await expect(recallDialog(peer).getByText(/影响范围已变化/)).toBeVisible();
  await expect(recallDialog(peer).getByText('第二个共享词本')).toBeVisible();
  await expect(recallDialog(peer).getByText('手机测试词本')).toBeVisible();
  expect(await readLearningData(peer)).toEqual(shared);
  await page.goto(target);
  await recallAction(page).click();
  await confirmRecall(page).click();
  await expect(page.getByText(/暂无可重置的背诵状态/)).toBeVisible();
  await confirmRecall(peer).click();
  await expect(recallDialog(peer).getByText('当前没有可重置的背诵状态。')).toBeVisible();
  await expect(confirmRecall(peer)).toHaveCount(0);
  expect(await readLearningData(page)).toEqual({ ...shared, stores: { ...shared.stores, recallCards: [] } });
  await peer.close();

  await page.goto(pages.url + '#/settings?panel=all');
  await authorizeRestore(page, file);
  await finalConfirm(page).click();
  await expect.poll(async () => (await readLearningData(page)).generation).toBe(2);
  await page.goto(pages.url + '#/books');
  await page.getByRole('button', { name: '选择', exact: true }).click();
  await page.getByRole('checkbox', { name: /abandon/ }).check();
  await page.getByRole('button', { name: '移出' }).click();
  await page.getByRole('dialog', { name: /移出/ }).getByRole('button', { name: '移出' }).click();
  await expect.poll(async () => (await readLearningData(page)).stores.wordbookMembers.length).toBe(1);
  const orphan = await readLearningData(page);
  expect(orphan.stores.recallCards).toEqual(original.recallCards);
  await page.goto(target);
  await recallAction(page).click();
  await expect(recallDialog(page).getByText(/目前不属于任何词本/)).toBeVisible();
  await confirmRecall(page).click();
  await expect(page.getByText(/保留 1 条历史背诵记录/)).toBeVisible();
  expect(await readLearningData(page)).toEqual({ ...orphan, stores: { ...orphan.stores, recallCards: [] } });
});

test('DEC-02 long identity and shared list, focus, keyboard, five widths and both themes', async ({ page, pages }, info) => {
  pages.dictionary = buildRealDictFixture();
  const original = await recallFixture(page, pages.url);
  const word = 'antidisestablishmentarianism'.repeat(3);
  const id = `word:v1:${word}` as const;
  const books = Array.from({ length: 12 }, (_, i) => ({ ...original.wordbooks[0], id: 'shared' + i,
    name: '长词本名称' + i + 'LongWordbook'.repeat(4) }));
  await writeRows(page, {
    customWords: [{ id, word, normalizedWord: word, translation: '长单词' }],
    recallCards: [{ ...original.recallCards[0], wordId: id }],
    wordbooks: books, wordbookMembers: books.map(book => ({ wordbookId: book.id, wordId: id, position: 0 })),
  });
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(pages.url + '#/word/' + encodeURIComponent(id));
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const baseline = await readLearningData(page);
    for (const width of [320, 390, 820, 1180, 1440]) {
      await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
      await recallAction(page).click();
      const dialog = recallDialog(page);
      await expect(dialog.getByRole('listitem')).toHaveCount(12);
      const cancel = dialog.getByRole('button', { name: '取消' });
      await expect(cancel).toBeFocused();
      await expect(cancel).toBeInViewport({ ratio: 0.95 });
      expect(await dialog.evaluate(el => document.documentElement.scrollWidth <= innerWidth &&
        [el, ...el.querySelectorAll('*')].every(n => n.scrollWidth <= n.clientWidth + 1 || !n.clientWidth))).toBe(true);
      await page.screenshot({ path: info.outputPath(`recall-${theme}-${width}.png`) });
      await page.keyboard.press('Tab');
      await expect(confirmRecall(page)).toBeFocused();
      await confirmRecall(page).click({ trial: true });
      await expect(confirmRecall(page)).toBeInViewport({ ratio: 0.95 });
      await page.screenshot({ path: info.outputPath(`actions-${theme}-${width}.png`) });
      await page.keyboard.press('Escape');
      await expect(recallAction(page)).toBeFocused();
    }
    expect(await readLearningData(page)).toEqual(baseline);
  }
});

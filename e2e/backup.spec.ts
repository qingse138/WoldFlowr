import { readFile } from 'node:fs/promises';
import { expect, type Page } from '@playwright/test';
import type { BackupTables } from '../src/types/backup';
import { buildRealDictFixture } from './dict-fixture';
import { legacyDist, test } from './pwa-server';
import { applyUpdate, checkUpdate, confirmUpdate, createBook, lockStore, rateFirstWord,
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
      const tx = db.transaction(Object.keys(values), 'readwrite');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
      for (const [name, records] of Object.entries(values)) {
        for (const record of records) tx.objectStore(name).put(record);
      }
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

test('真实 IndexedDB：文件导出、全新设备预览及 11 张表逐项恢复', async ({ pages, page, browser }) => {
  pages.dictionary = buildRealDictFixture();
  await disableFileShare(page);
  await page.goto(pages.url + '#/settings');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(pages.url + '#/');
  await createBook(page);
  await page.goto(pages.url + '#/');
  await rateFirstWord(page);
  const studyUrl = page.url();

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
  await page.goto(pages.url + '#/settings');
  const before = await readLearningData(page);
  expect(Object.values(before.stores).map(rows => rows.length)).toHaveLength(11);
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
    await receiver.goto(pages.url + '#/settings');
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
    await expect(panel(receiver).getByText('格式 v1 · 数据库 v1')).toBeVisible();
    await expect(panel(receiver).getByText('1 条背诵 · 1 条拼写')).toBeVisible();
    const protection = await prepareProtection(receiver);
    expect(JSON.parse(protection.toString()).tables).toEqual(empty.stores);
    await acknowledgeProtection(receiver);
    await restoreDialog(receiver).getByRole('button', { name: '取消', exact: true }).click();
    expect(await readLearningData(receiver)).toEqual(empty);
    await acknowledgeProtection(receiver);
    await finalConfirm(receiver).click();
    await expect(receiver.getByText('已恢复备份，学习数据已重新加载。')).toBeVisible();
    expect(await readLearningData(receiver)).toEqual(before);
    expect(await readLocalResources(receiver)).toEqual(resources);
    expect(await receiver.evaluate(async url => (await (await caches.open('unrelated-cache')).match(url))?.text(),
      pages.url + 'test/sentinel')).toBe('unchanged');
    await receiver.goto(studyUrl);
    await expect(receiver.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
  } finally {
    await fresh.close();
  }
});

test('真实 IndexedDB：确认过期后以新保护备份重试，恢复期间禁止更新，跨构建保留数据', async ({ pages, page, context }) => {
  pages.dictionary = buildRealDictFixture();
  await disableFileShare(page);
  await page.goto(pages.url + '#/settings');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(pages.url + '#/');
  await createBook(page);
  await page.goto(pages.url + '#/');
  await rateFirstWord(page);
  const studyUrl = page.url();
  await page.goto(pages.url + '#/settings');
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
  await expect(observer.getByRole('button', { name: '继续学习', exact: true })).toBeVisible();
  expect(await readLearningData(page)).toEqual(before);
  await confirmUpdate(page);
  await expect(software(page).getByText(/构建 pwa-new/)).toBeVisible();
  expect(await readLearningData(page)).toEqual(before);
  await page.goto(studyUrl);
  await expect(page.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
});

test('真实 IndexedDB：最后一张表的约束失败回滚所有清空和写入', async ({ pages, page }) => {
  pages.dictionary = buildRealDictFixture();
  await disableFileShare(page);
  await page.goto(pages.url + '#/settings');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(pages.url + '#/');
  await createBook(page);
  await page.goto(pages.url + '#/settings');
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
      return this.name === 'settings' ? add.call(this, value, key) : result;
    };
  });
  await finalConfirm(page).click();
  await expect(panel(page).getByRole('alert')).toContainText('恢复前的数据已保留');
  expect(await page.evaluate(() => Reflect.get(window, 'restoreClearedStores'))).toEqual([
    'customWords', 'wordNotes', 'wordbooks', 'wordbookMembers', 'recallCards', 'recallReviews',
    'spellingCards', 'spellingReviews', 'dailyPlans', 'learningSessions', 'settings',
  ]);
  expect(await readLearningData(page)).toEqual(before);
});

test('先前 8ef536f 软件产物的用户数据升级后可完整备份', async ({ pages, page }) => {
  test.skip(!legacyDist, 'Requires the audited 8ef536f dist via WORDFLOW_8EF536F_DIST');
  pages.dictionary = buildRealDictFixture();
  pages.release = 'legacy-8ef536f';
  await disableFileShare(page);
  await page.goto(pages.url + '#/settings');
  await expect(software(page).getByText(/构建 8ef536f/)).toBeVisible();
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  await page.goto(pages.url + '#/');
  await createBook(page);
  await page.goto(pages.url + '#/');
  await rateFirstWord(page);
  const studyUrl = page.url();
  await page.goto(pages.url + '#/settings');
  const before = await readLearningData(page);
  pages.release = 'pwa-new';
  await checkUpdate(page).click();
  await expect(applyUpdate(page)).toBeEnabled();
  await confirmUpdate(page);
  await expect(software(page).getByText(/构建 pwa-new/)).toBeVisible();
  expect(await readLearningData(page)).toEqual(before);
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
  await page.goto(pages.url + '#/settings');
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

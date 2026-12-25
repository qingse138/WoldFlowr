import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { userTableNames } from '../src/db/database';
import type { BackupTables } from '../src/types/backup';
import { buildRealDictFixture } from './dict-fixture';
import { deployedV3BaselineDist, test, type PagesFixture } from './pwa-server';
import {
  applyUpdate,
  checkUpdate,
  confirmUpdate,
  createBook,
  expandSpellingOptions,
  lockStore,
  rateFirstWord,
  readLearningData,
  releaseStore,
  software,
} from './pwa-ui';

const panel = (page: Page) => page.getByRole('region', { name: '数据备份与恢复' });

async function disableFileShare(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'canShare', { value: () => false });
  });
}

async function traceOpens(page: Page, failVersionListing = false) {
  await page.addInitScript((failListing) => {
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
      request.addEventListener('upgradeneeded', (event) => trace.push(`upgrade:${event.oldVersion}:${event.newVersion}`));
      request.addEventListener('success', () => {
        const conn = request.result;
        trace.push(`open:${conn.version}`);
        conn.addEventListener('versionchange', (event) => trace.push(`versionchange:${event.oldVersion}:${event.newVersion}`));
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

async function traceTransactions(page: Page) {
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
  await page.evaluate((filter) => {
    Reflect.set(window, 'userTransactionFilter', filter);
    Reflect.set(window, 'observedUserTransaction', false);
  }, { table, mode });
}

const awaitTransaction = (page: Page) =>
  expect.poll(() => page.evaluate(() => Reflect.get(window, 'observedUserTransaction'))).toBe(true);

async function clickDuringLock(button: Locator) {
  await button.evaluate((element: HTMLButtonElement) => {
    if (element.disabled) throw new Error('The action must be enabled before clicking');
    element.click();
  });
}

async function readLocalResources(page: Page) {
  return page.evaluate(() => new Promise<{ dictionary: unknown[][] }>((resolve, reject) => {
    const open = indexedDB.open('WordFlow');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const names = ['dictionary', 'dictionaryMeta'].filter((name) => db.objectStoreNames.contains(name));
      const tx = db.transaction(names, 'readonly');
      const requests = names.map((name) => tx.objectStore(name).getAll());
      tx.oncomplete = () => {
        db.close();
        resolve({ dictionary: requests.map((req) => req.result) });
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error);
      };
    };
  }));
}

async function setV3Generation(page: Page, value: number) {
  await page.evaluate((gen) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('WordFlow', 30);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('runtimeState3', 'readwrite');
      tx.objectStore('runtimeState3').put({ id: 'generation', value: gen });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }), value);
}

async function readCutoverPolicy(page: Page) {
  return page.evaluate(() => new Promise<{ sealedVersion?: number; sealed?: boolean; legacyNavigations?: string[] } | null>((resolve, reject) => {
    const open = indexedDB.open('WordFlowSchemaCutover');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains('policy')) {
        db.close();
        resolve(null);
        return;
      }
      const tx = db.transaction('policy', 'readonly');
      const req = tx.objectStore('policy').get('user-data');
      tx.oncomplete = () => { db.close(); resolve((req.result as { sealedVersion?: number; sealed?: boolean; legacyNavigations?: string[] }) ?? null); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }));
}

async function verifyRetiredV3Stores(page: Page) {
  const report = await page.evaluate((names) => new Promise<{
    counts: Record<string, number>;
    runtimeCount: number;
    blockedErrors: Record<string, string>;
  }>((resolve, reject) => {
    const open = indexedDB.open('WordFlow');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const v3Stores = [...names.map((n) => `user3_${n}`), 'runtimeState3'];
      const tx = db.transaction(v3Stores, 'readonly');
      const countReqs = new Map(v3Stores.map((store) => [store, tx.objectStore(store).count()]));
      tx.oncomplete = () => {
        const counts = Object.fromEntries(names.map((n) => [n, countReqs.get(`user3_${n}`)!.result]));
        const runtimeCount = countReqs.get('runtimeState3')!.result;
        const blockedErrors: Record<string, string> = {};
        const probes: Array<[string, Record<string, unknown>]> = [
          ['runtimeState3', { id: 'generation', value: 99 }],
          ['user3_learningSessions', { id: 'forged-v3-session', mode: 'spelling', status: 'active' }],
          ['user3_consolidationSessions', { id: 'forged-v3-cons', completedAt: null }],
          ['user3_wordbooks', { id: 'forged-v3-book', name: 'blocked' }],
        ];
        for (const [storeName, value] of probes) {
          const writeTx = db.transaction(storeName, 'readwrite');
          try {
            writeTx.objectStore(storeName).put(value);
            blockedErrors[storeName] = 'unexpected-success';
          } catch (error) {
            blockedErrors[storeName] = error instanceof Error ? error.name : String(error);
          }
          try { writeTx.abort(); } catch { /* already aborted */ }
        }
        db.close();
        resolve({ counts, runtimeCount, blockedErrors });
      };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }), userTableNames);
  expect(report.runtimeCount).toBe(0);
  expect(Object.values(report.counts).every((n) => n === 0)).toBe(true);
  for (const [storeName, errName] of Object.entries(report.blockedErrors)) {
    expect(errName, `Retired store ${storeName} must reject inline-key writes`).toBe('DataError');
  }
}

async function exportFile(page: Page) {
  await panel(page).getByRole('button', { name: '完整备份', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    panel(page).getByRole('button', { name: '保存备份文件' }).click(),
  ]);
  const path = await download.path();
  if (!path) throw new Error('Missing backup download path');
  return readFile(path);
}

/**
 * Seeds a realistic full v3 (native 30) workspace using the genuine 7906c4a UI:
 * wordbook + members + note + recall card/review/plan/session + active unfinished
 * spelling session (1/2 answered) + active unfinished consolidation session (Again repeating).
 */
async function seedV3BaselineWorkspace(page: Page, pages: PagesFixture, generation = 5) {
  pages.dictionary = buildRealDictFixture();
  pages.release = 'deployed-7906c4a';
  await page.clock.setFixedTime(new Date('2028-02-29T13:00:00'));
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText(/构建 7906c4a/)).toBeVisible({ timeout: 30_000 });
  await expect(software(page).getByText('可完整离线使用')).toBeVisible({ timeout: 30_000 });

  await page.goto(pages.url + '#/');
  await createBook(page);

  // Add a user note on abandon
  await page.goto(pages.url + '#/word/word%3Av1%3Aabandon');
  await page.getByRole('button', { name: '添加笔记' }).click();
  await page.getByRole('textbox', { name: '笔记', exact: true }).fill('v3 到 v4 保留的真实笔记');
  await page.getByRole('button', { name: '保存笔记' }).click();
  await expect(page.getByRole('button', { name: '删除笔记' })).toBeVisible();
  await expect(page.getByText('v3 到 v4 保留的真实笔记')).toBeVisible();

  // Recall 1 word so recallCards, recallReviews, dailyPlans, learningSessions (recall) are populated
  await page.goto(pages.url + '#/');
  await rateFirstWord(page);

  // Start a 2-word spelling session and answer 1 word (leaves active unfinished spelling round at position 1/2)
  await page.goto(pages.url + '#/spelling');
  await expandSpellingOptions(page);
  await page.getByLabel('选词范围').selectOption('manual');
  await page.getByRole('checkbox', { name: /^abandon\b/ }).check();
  await page.getByRole('checkbox', { name: /^ability\b/ }).check();
  await page.getByRole('button', { name: '开始练习', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '拼写答案' })).toBeVisible();
  await page.getByRole('textbox', { name: '拼写答案' }).fill('abandon');
  await page.getByRole('button', { name: '提交答案' }).click();
  await expect(page.getByLabel('答案反馈').getByRole('heading', { name: /^Good/ })).toBeVisible();
  const spellingUrl = page.url();

  // Start a consolidation session and rate abandon as Again (leaves active unfinished consolidation round with repeating & awaiting-continuation)
  await page.goto(pages.url + '#/consolidation');
  await page.getByRole('button', { name: '开始练习', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'abandon', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^不认识/ }).click();
  await expect(page.getByRole('heading', { name: '还有 1 个单词待巩固' })).toBeVisible();
  const consolidationUrl = page.url();

  if (generation > 0) {
    await setV3Generation(page, generation);
    // Reload so the mounted React DataGenerationProvider binds to the persisted non-zero generation.
    await page.goto(pages.url + '#/settings?panel=all');
    await page.reload();
    await expect(software(page).getByText(/构建 7906c4a/)).toBeVisible();
  }

  const snapshot = await readLearningData(page);
  const resources = await readLocalResources(page);
  expect(snapshot).toMatchObject({ version: 30, generation });
  expect(snapshot.stores.wordbooks).toHaveLength(1);
  expect(snapshot.stores.wordbookMembers).toHaveLength(2);
  expect(snapshot.stores.wordNotes).toHaveLength(1);
  expect(snapshot.stores.recallCards).toHaveLength(1);
  expect(snapshot.stores.recallReviews).toHaveLength(1);
  expect(snapshot.stores.spellingCards).toHaveLength(1);
  expect(snapshot.stores.spellingReviews).toHaveLength(1);
  expect(snapshot.stores.learningSessions).toHaveLength(2);
  expect(snapshot.stores.consolidationSessions).toHaveLength(1);
  expect(snapshot.stores.consolidationRatings).toHaveLength(1);
  expect(resources.dictionary.every((rows) => Array.isArray(rows) && rows.length > 0)).toBe(true);

  return { spellingUrl, consolidationUrl, snapshot, resources };
}

test('PWA-12 无旧客户端时从 7906c4a 单页升级至 v4，保留 13 表、非零代次、词典并可导出 v5 备份', async ({ page, pages }) => {
  test.skip(!deployedV3BaselineDist, 'Requires the deployed 7906c4a dist via WORDFLOW_7906C4A_DIST');
  test.setTimeout(150_000);
  await disableFileShare(page);
  const { snapshot: before, resources } = await seedV3BaselineWorkspace(page, pages, 5);

  await page.goto(pages.url + '#/settings?panel=all');
  await traceOpens(page);
  pages.release = 'pwa-new';
  await checkUpdate(page).click();
  await expect(applyUpdate(page)).toBeEnabled();
  await confirmUpdate(page);

  await expect(software(page).getByText(/构建 pwa-new/)).toBeVisible({ timeout: 30_000 });
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);

  const after = await readLearningData(page);
  expect(after).toEqual({ ...before, version: 40, generation: 5 });
  expect(await readLocalResources(page)).toEqual(resources);
  await verifyRetiredV3Stores(page);

  const exported = await exportFile(page);
  const parsed = JSON.parse(exported.toString('utf8'));
  expect(parsed).toMatchObject({ format: 'wordflow-backup', formatVersion: 5, databaseVersion: 4 });
  expect(Object.keys(parsed.tables).sort()).toEqual(Object.keys(after.stores).sort());
  expect(parsed.counts).toEqual(Object.fromEntries(Object.entries(after.stores).map(([k, v]) => [k, v.length])));
});

test('PWA-1/2/3/4/9 双页 7906c4a 迁移等待、在途写事务不丢失、刷新重开保持等待、旧导航与旧壳回退拦截及退出后自动迁移', async ({
  page,
  pages,
  context,
}) => {
  test.skip(!deployedV3BaselineDist, 'Requires the deployed 7906c4a dist via WORDFLOW_7906C4A_DIST');
  test.setTimeout(180_000);
  await traceTransactions(page);
  await traceOpens(page);
  const { snapshot: before, resources } = await seedV3BaselineWorkspace(page, pages, 3);
  const [book] = before.stores.wordbooks as BackupTables['wordbooks'];
  const renamedName = '7906c4a 在途写事务词本';

  // Prepare an in-flight v3 write on the old 7906c4a page
  await page.goto(pages.url + '#/books/' + book.id);
  await page.getByRole('button', { name: '单词本更多操作' }).click();
  await page.getByRole('button', { name: '重命名', exact: true }).click();
  await page.getByLabel('新名称').fill(renamedName);

  // Open second tab (updater) on 7906c4a and stage pwa-new
  const updater = await context.newPage();
  await traceOpens(updater);
  await updater.clock.setFixedTime(new Date('2028-02-29T13:00:00'));
  await updater.goto(pages.url + '#/settings?panel=all');
  await expect(software(updater).getByText(/构建 7906c4a/)).toBeVisible();
  pages.release = 'pwa-new';
  await checkUpdate(updater).click();
  await expect(applyUpdate(updater)).toBeEnabled();

  // PWA-1 & PWA-2: Lock user3_wordbooks, start in-flight v3 rename in old tab AND trigger v4 cutover in updater
  const locker = await context.newPage();
  await locker.goto(new URL('/outside', pages.url).href);
  await observeTransaction(page, 'user3_wordbooks', 'readwrite');
  await page.evaluate(() => { Reflect.get(window, 'wordFlowDatabaseTrace').length = 0; });
  await lockStore(locker, 'wordbooks');
  try {
    await clickDuringLock(page.getByRole('button', { name: '保存名称' }));
    await awaitTransaction(page);
    const reloaded = updater.waitForEvent('domcontentloaded');
    await clickDuringLock(applyUpdate(updater));
    await clickDuringLock(
      updater.getByRole('dialog', { name: '确认更新 WordFlow' }).getByRole('button', { name: '已保存，更新' }),
    );
    await reloaded;
    await expect(updater.getByRole('alert')).toContainText('关闭其他 WordFlow 页面');
    await expect(panel(updater)).toHaveCount(0);
    expect(await databaseTrace(updater)).not.toContain('request:40');
    expect(await databaseTrace(page)).not.toContain('versionchange:30:40');
  } finally {
    await releaseStore(locker);
  }

  // Verify the in-flight v3 write was NOT silently lost and DB remained native v30
  await expect.poll(async () => ((await readLearningData(locker)).stores.wordbooks as BackupTables['wordbooks'])[0]?.name)
    .toBe(renamedName);
  const afterInFlight = await readLearningData(locker);
  expect(afterInFlight).toMatchObject({ version: 30, generation: 3 });

  // Old 7906c4a tab can also continue normal v3 operations while updater waits
  await page.goto(pages.url + '#/word/word%3Av1%3Aability');
  await page.getByRole('button', { name: '添加笔记' }).click();
  await page.getByRole('textbox', { name: '笔记', exact: true }).fill('等待迁移期间补充的 v3 笔记');
  await page.getByRole('button', { name: '保存笔记' }).click();
  await expect(page.getByRole('button', { name: '删除笔记' })).toBeVisible();
  await expect(page.getByText('等待迁移期间补充的 v3 笔记')).toBeVisible();
  const lastV3 = await readLearningData(locker);
  expect(lastV3.version).toBe(30);
  expect(lastV3.stores.wordNotes).toHaveLength(2);

  // PWA-9: Reload waiting tab AND open a fresh tab while old tab is still open -> both safely stay waiting
  await updater.reload();
  await expect(updater.getByRole('alert')).toContainText('关闭其他 WordFlow 页面');
  expect(await databaseTrace(updater)).not.toContain('request:40');

  const reopened = await context.newPage();
  await traceOpens(reopened);
  await reopened.clock.setFixedTime(new Date('2028-02-29T13:00:00'));
  await reopened.goto(pages.url + '#/settings?panel=all');
  await expect(reopened.getByRole('alert')).toContainText('关闭其他 WordFlow 页面');
  expect(await databaseTrace(reopened)).not.toContain('request:40');
  await updater.close();

  // PWA-4 (Part 1): Interleaved navigation inside old tab keeps cutover safely waiting until old tab exits
  await page.goto(pages.url + '#/books');
  await expect(reopened.getByRole('alert')).toContainText('关闭其他 WordFlow 页面');
  expect((await readLearningData(locker)).version).toBe(30);

  // PWA-3: Closing old 7906c4a tab allows automatic migration v30 -> v40 preserving all 13 tables & generation
  await page.close();
  await expect(software(reopened).getByText(/构建 pwa-new/)).toBeVisible({ timeout: 30_000 });
  const migrated = await readLearningData(reopened);
  expect(migrated).toEqual({ ...lastV3, version: 40, generation: 3 });
  expect(await readLocalResources(reopened)).toEqual(resources);
  await verifyRetiredV3Stores(reopened);

  // PWA-4 (Part 2): Old 7906c4a shell fallback cannot bypass committed v4 cutover when v4 shell cache is missing offline
  const oldV3Cache = await reopened.evaluate(async (scope) => {
    const history = await caches.open(`wordflow-shell-history:${scope}`);
    const descriptors = await Promise.all((await history.keys()).map(async (key) => (await history.match(key))?.json()));
    const v3 = descriptors.find((entry) => entry?.dataVersion === 3);
    if (!v3 || !await caches.has(v3.name)) throw new Error('Missing cached 7906c4a v3 shell');
    for (const name of await caches.keys()) {
      if (name.startsWith(`wordflow-shell:${scope}:`) && name !== v3.name) await caches.delete(name);
    }
    return v3.name;
  }, pages.url);
  expect(oldV3Cache).toBeTruthy();

  const fallbackBlocked = await context.newPage();
  await context.setOffline(true);
  await expect(fallbackBlocked.goto(pages.url + '#/settings?panel=all')).rejects.toThrow();
  await context.setOffline(false);
  await fallbackBlocked.goto(pages.url + '#/settings?panel=all');
  await expect(software(fallbackBlocked).getByText(/构建 pwa-new/)).toBeVisible({ timeout: 30_000 });
  expect(await readLearningData(fallbackBlocked)).toEqual(migrated);
  await locker.close();
});

test('PWA-5/6/7/11 迁移后主动放弃拼写与巩固轮次，旧 7906c4a 禁止访问、复活评分或恢复，新版离线重启只读兜底', async ({
  page,
  pages,
  context,
  spellingHarness,
}) => {
  test.skip(!deployedV3BaselineDist, 'Requires the deployed 7906c4a dist via WORDFLOW_7906C4A_DIST');
  test.setTimeout(180_000);
  await disableFileShare(page);
  const { snapshot: beforeV3 } = await seedV3BaselineWorkspace(page, pages, 4);

  // Upgrade cleanly from 7906c4a (v30) -> pwa-new (v40)
  await page.goto(pages.url + '#/settings?panel=all');
  pages.release = 'pwa-new';
  await checkUpdate(page).click();
  await expect(applyUpdate(page)).toBeEnabled();
  await confirmUpdate(page);
  await expect(software(page).getByText(/构建 pwa-new/)).toBeVisible({ timeout: 30_000 });
  const migrated = await readLearningData(page);
  expect(migrated).toEqual({ ...beforeV3, version: 40, generation: 4 });

  // Use real v4 session-abandon service to abandon both the active spelling and consolidation rounds
  await page.addScriptTag({ content: spellingHarness });
  const abandonedIds = await page.evaluate(async () => {
    const svc = window.wordFlowSpellingTest;
    const spList = await svc.listUnfinishedSpellingSessions();
    const csList = await svc.listUnfinishedConsolidationSessions();
    if (spList.sessions.length !== 1 || csList.sessions.length !== 1) {
      throw new Error(`Unexpected unfinished counts: sp=${spList.sessions.length}, cs=${csList.sessions.length}`);
    }
    const spId = spList.sessions[0].sessionId;
    const csId = csList.sessions[0].sessionId;

    const spPreview = await svc.previewAbandonSession({ kind: 'spelling', sessionId: spId });
    await svc.abandonSpellingSession({
      kind: 'spelling',
      sessionId: spId,
      confirmation: spPreview.confirmation,
      confirmed: true,
    }, spPreview.generation);

    const csPreview = await svc.previewAbandonSession({ kind: 'consolidation', sessionId: csId });
    await svc.abandonConsolidationSession({
      kind: 'consolidation',
      sessionId: csId,
      confirmation: csPreview.confirmation,
      confirmed: true,
    }, csPreview.generation);

    return { spId, csId };
  });

  const v4AfterAbandon = await readLearningData(page);
  expect(v4AfterAbandon.version).toBe(40);
  expect(v4AfterAbandon.generation).toBe(4);
  const abandonedSp = (v4AfterAbandon.stores.learningSessions as BackupTables['learningSessions'])
    .find((row) => row.id === abandonedIds.spId);
  const abandonedCs = (v4AfterAbandon.stores.consolidationSessions as BackupTables['consolidationSessions'])
    .find((row) => row.id === abandonedIds.csId);
  expect(abandonedSp).toMatchObject({ status: 'abandoned', completedAt: null, position: 1 });
  expect(abandonedSp && 'abandonedAt' in abandonedSp ? abandonedSp.abandonedAt : null).toBeGreaterThan(0);
  expect(abandonedCs).toMatchObject({ completedAt: null, continuedWordId: null });
  expect(abandonedCs?.abandonedAt).toBeGreaterThan(0);

  // PWA-5 / PWA-6 / PWA-7: Serve genuine 7906c4a HTML & assets bypassing SW and attempt DB access,
  // resurrecting abandoned spelling/consolidation rounds, and accessing backup/restore.
  const bypass = await context.newPage();
  const oldIndex = new URL('/outside', pages.url).href;
  await bypass.route(oldIndex, (route) => route.fulfill({ path: join(deployedV3BaselineDist!, 'index.html') }));
  await bypass.route(pages.url + 'assets/*', (route) => route.fulfill({
    path: join(deployedV3BaselineDist!, 'assets', basename(new URL(route.request().url()).pathname)),
  }));

  // PWA-5: old build tries to open home / workspace
  await bypass.goto(oldIndex + '#/');
  await expect(bypass.getByRole('alert')).toBeVisible();
  await expect(bypass.getByRole('button', { name: '开始背词' })).toHaveCount(0);

  // PWA-6: old build tries to open and score abandoned spelling & consolidation rounds
  await bypass.goto(`${oldIndex}#/spelling/${encodeURIComponent(abandonedIds.spId)}`);
  await expect(bypass.getByRole('alert')).toBeVisible();
  await expect(bypass.getByRole('textbox', { name: '拼写答案' })).toHaveCount(0);

  await bypass.goto(`${oldIndex}#/consolidation/${encodeURIComponent(abandonedIds.csId)}`);
  await expect(bypass.getByRole('alert')).toBeVisible();
  await expect(bypass.getByRole('button', { name: '显示释义' })).toHaveCount(0);

  // PWA-7: old build tries to open backup & restore settings
  await bypass.goto(oldIndex + '#/settings?panel=all');
  await expect(bypass.getByRole('alert')).toBeVisible();
  await expect(panel(bypass)).toHaveCount(0);
  await bypass.close();

  // Verify v4 data is 100% untouched and no parallel v3 dataset was created
  expect(await readLearningData(page)).toEqual(v4AfterAbandon);
  await verifyRetiredV3Stores(page);

  // PWA-11: Offline cold reopen of upgraded v4 build preserves data and renders read-only abandoned fallbacks
  await page.close();
  await context.setOffline(true);
  const offline = await context.newPage();
  await traceOpens(offline);
  await offline.clock.setFixedTime(new Date('2028-02-29T13:00:00'));
  await offline.goto(pages.url + '#/settings?panel=all');
  await expect(software(offline).getByText(/构建 pwa-new/)).toBeVisible({ timeout: 30_000 });
  await expect(software(offline).getByText('可完整离线使用')).toBeVisible();
  const offlineTrace = await databaseTrace(offline);
  expect(offlineTrace).toContain('open:40');
  expect(offlineTrace.some((entry) => entry.startsWith('upgrade:'))).toBe(false);

  // Verify offline deep-links to abandoned spelling & consolidation sessions render safe read-only fallback with zero writes
  await offline.goto(`${pages.url}#/spelling/${encodeURIComponent(abandonedIds.spId)}`);
  await expect(offline.getByRole('heading', { name: '本轮拼写已放弃' })).toBeVisible();
  await expect(offline.getByRole('textbox', { name: '拼写答案' })).toHaveCount(0);

  await offline.goto(`${pages.url}#/consolidation/${encodeURIComponent(abandonedIds.csId)}`);
  await expect(offline.getByRole('heading', { name: '本轮巩固已放弃' })).toBeVisible();
  await expect(offline.getByRole('button', { name: '显示释义' })).toHaveCount(0);

  expect(await readLearningData(offline)).toEqual(v4AfterAbandon);
});

test('PWA-8/10 SW 通信不可用时安全暂停，许可授予后迁移发生 QuotaExceededError 原子回滚且重试无死锁', async ({
  page,
  pages,
  context,
}) => {
  test.skip(!deployedV3BaselineDist, 'Requires the deployed 7906c4a dist via WORDFLOW_7906C4A_DIST');
  test.setTimeout(180_000);
  const { snapshot: beforeV3, resources } = await seedV3BaselineWorkspace(page, pages, 2);

  // Install & activate pwa-new SW while old 7906c4a page keeps the DB at native v30
  const stager = await context.newPage();
  await stager.clock.setFixedTime(new Date('2028-02-29T13:00:00'));
  await stager.goto(pages.url + '#/settings?panel=all');
  await expect(software(stager).getByText(/构建 7906c4a/)).toBeVisible();
  pages.release = 'pwa-new';
  await checkUpdate(stager).click();
  await expect(applyUpdate(stager)).toBeEnabled();
  await confirmUpdate(stager);
  await expect(stager.getByRole('alert')).toContainText('关闭其他 WordFlow 页面');

  // Close stager first, then close old page -> 0 old clients remain, pwa-new SW is active, DB is still native v30
  await stager.close();
  await page.close();

  const outside = await context.newPage();
  await outside.goto(new URL('/outside', pages.url).href);
  expect(await readLearningData(outside)).toEqual(beforeV3);

  // PWA-8: Service Worker communication failure during cutover check -> safely pauses with unavailable alert, never opens v40
  const swFault = await context.newPage();
  await traceOpens(swFault);
  await swFault.addInitScript(() => {
    ServiceWorker.prototype.postMessage = () => {
      throw new Error('Injected SW communication failure');
    };
  });
  await swFault.goto(pages.url + '#/settings?panel=all');
  await expect(swFault.getByRole('alert')).toContainText('暂时无法确认本地数据可安全升级');
  expect(await databaseTrace(swFault)).not.toContain('request:40');
  expect(await readLearningData(outside)).toEqual(beforeV3);
  await swFault.close();

  // PWA-10: Permit granted (sealedVersion = 4), but upgrade:30:40 throws QuotaExceededError at runtimeState4 write
  // -> full atomic rollback leaves v30 intact, and reloading without the fault succeeds cleanly without deadlock.
  const migPage = await context.newPage();
  await traceOpens(migPage);
  await migPage.clock.setFixedTime(new Date('2028-02-29T13:00:00'));
  await migPage.addInitScript(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name === 'runtimeState4' && sessionStorage.getItem('wordflow_v4_quota_injected') !== 'done') {
        sessionStorage.setItem('wordflow_v4_quota_injected', 'done');
        throw new DOMException('Injected QuotaExceededError during v4 migration', 'QuotaExceededError');
      }
      return add.call(this, value, key);
    };
  });

  await migPage.goto(pages.url + '#/settings?panel=all');
  await expect(migPage.getByRole('alert')).toContainText('本地数据库暂时无法打开');
  const failedTrace = await databaseTrace(migPage);
  expect(failedTrace).toContain('upgrade:30:40');

  // Permit was sealed to v4 AND the failed upgrade atomically rolled back leaving v30 completely intact
  const policyAfterFail = await readCutoverPolicy(outside);
  expect(policyAfterFail).toMatchObject({ sealedVersion: 4, sealed: true });
  expect(await readLearningData(outside)).toEqual(beforeV3);

  // Reloading after the transient fault clears must recover immediately without deadlock
  await migPage.reload();
  await expect(software(migPage).getByText(/构建 pwa-new/)).toBeVisible({ timeout: 30_000 });
  await expect(software(migPage).getByText('可完整离线使用')).toBeVisible();
  expect(await readLearningData(migPage)).toEqual({ ...beforeV3, version: 40, generation: 2 });
  expect(await readLocalResources(migPage)).toEqual(resources);
  await verifyRetiredV3Stores(migPage);
  await outside.close();
});

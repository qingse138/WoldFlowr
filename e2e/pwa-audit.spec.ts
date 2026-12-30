import { expect, type BrowserContext, type Page } from '@playwright/test';
import { readShellStatus, type ShellStatus } from '../src/pwa/protocol';
import { buildRealDictFixture } from './dict-fixture';
import { test, type PagesFixture, type Release } from './pwa-server';
import { applyUpdate, checkUpdate, confirmUpdate, createBook, lockStore, rateFirstWord, readLearningData, releaseStore, software } from './pwa-ui';

const checkFailure = /无法完成软件更新检查|新版应用资源下载或校验失败/;
const offlineReady = '可完整离线使用';
const iconsPath = 'icons/wordflow-192.png';

async function openShell(page: Page, pages: PagesFixture) {
  pages.dictionary ??= buildRealDictFixture();
  await page.goto(pages.url + '#/settings?panel=about');
  await expect(software(page).getByText(offlineReady, { exact: true })).toBeVisible();
}

async function publishRelease(page: Page, pages: PagesFixture, release: Release) {
  pages.release = release;
  await checkUpdate(page).click();
  await expect(applyUpdate(page)).toBeEnabled();
  await confirmUpdate(page);
  await expect(software(page).getByText(`WordFlow 0.2.0 · 构建 ${release}`, { exact: true })).toBeVisible();
}

async function outsidePage(context: BrowserContext, pages: PagesFixture) {
  const other = await context.newPage();
  await other.goto(new URL('/outside', pages.url).href);
  return other;
}

function shellCaches(page: Page) {
  return page.evaluate(async () => (await caches.keys()).filter((name) => name.startsWith('wordflow-shell:')));
}

function activeShellStatus(page: Page, url: string) {
  return page.evaluate(async ({ scope, type }) => {
    const reg = await navigator.serviceWorker.getRegistration(scope);
    if (reg?.active?.state !== 'activated' || reg.waiting) return null;
    return await new Promise<ShellStatus | null>((resolve) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => { channel.port1.close(); resolve(null); }, 2_000);
      channel.port1.onmessage = (event) => {
        clearTimeout(timer);
        channel.port1.close();
        resolve(event.data);
      };
      reg.active!.postMessage({ type }, [channel.port2]);
    });
  }, { scope: url, type: readShellStatus });
}

async function firstFsrsChunk(page: Page) {
  const [name] = await shellCaches(page);
  const chunk = await page.evaluate(async (cacheName) => {
    const cache = await caches.open(cacheName);
    return (await cache.keys()).find((request) => request.url.includes('/fsrs-6-'))?.url;
  }, name);
  expect(chunk).toBeDefined();
  return chunk!;
}

test('审查回归：首次安装失败后手动检查可重新注册', async ({ pages, page }) => {
  pages.dictionary = buildRealDictFixture();
  pages.assetOverride = { path: iconsPath, body: Promise.resolve(null) };
  await page.goto(pages.url + '#/settings?panel=about');
  await expect(software(page).getByText(checkFailure)).toBeVisible();
  await expect(software(page).getByText('当前已是最新版本。')).toHaveCount(0);
  await expect(software(page).getByText(offlineReady)).toHaveCount(0);
  expect(await page.evaluate(() => navigator.serviceWorker.controller === null)).toBe(true);

  pages.assetOverride = null;
  pages.requests.length = 0;
  await checkUpdate(page).click();
  await expect(software(page).getByText(offlineReady)).toBeVisible();
  await expect(software(page).getByText('当前已是最新版本。')).toBeVisible();
  expect(pages.requests).toContain('/WoldFlowr/sw.js');
});

test('审查回归：连续两次更新后旧页面仍能离线加载 FSRS 并评分', async ({ pages, page, context }) => {
  await openShell(page, pages);
  const oldChunk = await firstFsrsChunk(page);
  const updater = await context.newPage();
  await openShell(updater, pages);
  await updater.goto(pages.url + '#/');
  await createBook(updater);
  await updater.goto(pages.url + '#/settings?panel=about');
  await publishRelease(updater, pages, 'pwa-new');
  await publishRelease(updater, pages, 'pwa-latest');

  await expect(software(page).getByText(/构建 pwa-old/)).toBeVisible();
  expect(await shellCaches(page)).toHaveLength(3);
  await context.setOffline(true);
  await page.goto(pages.url + '#/');
  await rateFirstWord(page);
  expect(await page.evaluate(async (url) => Object.keys(await import(url)).length, oldChunk)).toBeGreaterThan(0);
  expect((await readLearningData(page)).stores.recallReviews).toMatchObject([{ wordId: 'word:v1:abandon', rating: 'Easy' }]);
});

test('审查回归：HTTP 200 的错误 web manifest 不能完成安装', async ({ pages, page }) => {
  pages.dictionary = buildRealDictFixture();
  pages.assetOverride = { path: 'manifest.webmanifest', body: Promise.resolve('partial') };
  await page.goto(pages.url + '#/settings?panel=about');
  await expect(software(page).getByText(checkFailure)).toBeVisible();
  await expect(software(page).getByText(offlineReady)).toHaveCount(0);
  expect(await page.evaluate(async () =>
    Boolean(await caches.match('/WoldFlowr/manifest.webmanifest')),
  )).toBe(false);
  pages.assetOverride = null;
  await checkUpdate(page).click();
  await expect(software(page).getByText(offlineReady)).toBeVisible();
  expect(await page.evaluate(async () =>
    (await (await caches.match('/WoldFlowr/manifest.webmanifest'))?.json())?.name,
  )).toBe('WordFlow');
});

test('审查回归：等待缓存丢失后自然激活，离线启动完整旧版并可联网修复', async ({ pages, page, context }) => {
  await openShell(page, pages);
  const previous = await shellCaches(page);
  pages.release = 'pwa-new';
  await checkUpdate(page).click();
  await expect(applyUpdate(page)).toBeEnabled();
  const awaiting = (await shellCaches(page)).find((name) => !previous.includes(name))!;
  expect(await page.evaluate((name) => caches.delete(name), awaiting)).toBe(true);

  const outside = await outsidePage(context, pages);
  await context.setOffline(true);
  await page.close();
  await expect.poll(() => activeShellStatus(outside, pages.url), { timeout: 30_000 }).toEqual({
    build: 'pwa-old', ready: true, targetBuild: 'pwa-new', targetReady: false,
  });

  const reopened = await context.newPage();
  await reopened.goto(pages.url + '#/settings?panel=about');
  await expect(software(reopened).getByText(/WordFlow .*构建 pwa-old/)).toBeVisible();
  await expect(software(reopened).getByText(/备用构建 pwa-old/)).toBeVisible();
  await expect(software(reopened).getByText(offlineReady)).toBeVisible();
  await context.setOffline(false);
  await expect(applyUpdate(reopened)).toBeEnabled();
  await confirmUpdate(reopened);
  await expect(software(reopened).getByText(/WordFlow .*构建 pwa-new/)).toBeVisible();
  await expect(software(reopened).getByText(offlineReady)).toBeVisible();

  // With no WordFlow client left, a later natural activation can collect old A.
  pages.release = 'pwa-latest';
  await checkUpdate(reopened).click();
  await expect(applyUpdate(reopened)).toBeEnabled();
  await reopened.close();
  await expect.poll(() => activeShellStatus(outside, pages.url), { timeout: 30_000 })
    .toMatchObject({ build: 'pwa-latest', ready: true, targetReady: true });
  const remaining = await shellCaches(outside);
  expect(remaining).toHaveLength(2);
  expect(remaining).not.toContain(previous[0]);
});

test('审查回归：词本创建与查词快捷加入在离开页面后仍受保护', async ({ pages, page, context }) => {
  await openShell(page, pages);
  pages.release = 'pwa-new';
  await checkUpdate(page).click();
  await expect(applyUpdate(page)).toBeEnabled();
  await page.goto(pages.url + '#/word/word%3Av1%3Aabandon');
  await page.getByRole('button', { name: '加入单词本…' }).click();
  await page.getByLabel('新建单词本', { exact: true }).fill('待保存的词本');
  const locker = await outsidePage(context, pages);
  await lockStore(locker, 'wordbooks');
  try {
    await page.getByRole('button', { name: '创建', exact: true }).click();
    await page.goto(pages.url + '#/settings?panel=about');
    await expect(applyUpdate(page)).toBeDisabled();
    await expect(software(page).getByText(/请等待保存、导入或恢复完成/)).toBeVisible();
  } finally {
    await releaseStore(locker);
  }
  await expect(applyUpdate(page)).toBeEnabled();
  const created = await readLearningData(page);
  expect(created.stores.wordbooks).toMatchObject([{ name: '待保存的词本' }]);
  expect(created.stores.wordbookMembers).toMatchObject([{ wordId: 'word:v1:abandon' }]);

  await page.goto(pages.url + '#/search');
  await page.getByLabel('查词输入框').fill('ability');
  const add = page.getByRole('region', { name: '完全匹配' }).getByRole('button', { name: /将 ability 加入/ });
  await expect(add).toBeEnabled();
  await lockStore(locker, 'wordbookMembers');
  try {
    await add.click();
    await page.goto(pages.url + '#/settings?panel=about');
    await expect(applyUpdate(page)).toBeDisabled();
  } finally {
    await releaseStore(locker);
  }
  await expect(applyUpdate(page)).toBeEnabled();
  const before = await readLearningData(page);
  expect(before.stores.wordbookMembers).toMatchObject([
    { wordId: 'word:v1:abandon' },
    { wordId: 'word:v1:ability' },
  ]);
  await confirmUpdate(page);
  await expect(software(page).getByText(/构建 pwa-new/)).toBeVisible();
  expect(await readLearningData(page)).toEqual(before);
});

test('补充回归：恢复背诵会话的隐式断点写回完成前禁用更新', async ({ pages, page, context }) => {
  await openShell(page, pages);
  await page.goto(pages.url + '#/');
  await createBook(page);
  await page.goto(pages.url + '#/');
  await rateFirstWord(page);
  const study = page.url();
  await page.goto(pages.url + '#/settings?panel=about');
  pages.release = 'pwa-new';
  await checkUpdate(page).click();
  await expect(applyUpdate(page)).toBeEnabled();
  const [{ id: bookId }] = (await readLearningData(page)).stores.wordbooks as Array<{ id: string }>;
  await page.evaluate((id) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('WordFlow');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('user4_wordbookMembers', 'readwrite');
      tx.objectStore('user4_wordbookMembers').delete([id, 'word:v1:ability']);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }), bookId);
  const locker = await outsidePage(context, pages);
  await lockStore(locker, 'learningSessions');
  try {
    await page.goto(study);
    await expect(page.getByText('正在准备学习会话…')).toBeVisible();
    await page.goto(pages.url + '#/settings?panel=about');
    await expect(applyUpdate(page)).toBeDisabled();
  } finally {
    await releaseStore(locker);
  }
  await expect(applyUpdate(page)).toBeEnabled();
  const before = await readLearningData(page);
  expect(before.stores.learningSessions).toMatchObject([{ status: 'completed', position: 1 }]);
  await confirmUpdate(page);
  await expect(software(page).getByText(/构建 pwa-new/)).toBeVisible();
  expect(await readLearningData(page)).toEqual(before);
});

test('审查回归：安装超过界面等待时间，完成后仍自动提示', async ({ pages, page }) => {
  await openShell(page, pages);
  let release!: (body: Buffer) => void;
  const bytes = await (await page.request.get(new URL(iconsPath, pages.url).href)).body();
  const response = new Promise<Buffer>((resolve) => { release = resolve; });
  pages.assetOverride = { path: iconsPath, body: response };
  pages.release = 'pwa-new';
  try {
    await checkUpdate(page).click();
    await expect(software(page).getByText(/资源仍在后台准备/)).toBeVisible({ timeout: 30_000 });
    await expect(applyUpdate(page)).toHaveCount(0);
  } finally {
    release(bytes);
    pages.assetOverride = null;
  }
  await expect(applyUpdate(page)).toBeEnabled();
  await expect(software(page).getByText(checkFailure)).toHaveCount(0);
});

test('审查回归：同源根作用域不会遮蔽 WordFlow 自己的注册', async ({ pages, page }) => {
  pages.dictionary = buildRealDictFixture();
  await page.goto(new URL('/outside', pages.url).href);
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/parent-sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
  });
  await page.goto(pages.url + '#/settings?panel=about');
  await expect(software(page).getByText(offlineReady)).toBeVisible();
  const actual = await page.evaluate(async (scope) => ({
    registration: (await navigator.serviceWorker.getRegistration(scope))?.scope,
    controller: navigator.serviceWorker.controller?.scriptURL,
    count: (await navigator.serviceWorker.getRegistrations()).length,
  }), pages.url);
  expect(actual).toEqual({ registration: pages.url, controller: pages.url + 'sw.js', count: 2 });
});

test('审查回归：B 安装失败不会抢占 A，启用 C 后 A 仍可进入背诵', async ({ pages, page, context }) => {
  await openShell(page, pages);
  const oldCache = await shellCaches(page);
  const updater = await context.newPage();
  await openShell(updater, pages);
  await updater.goto(pages.url + '#/');
  await createBook(updater);
  await updater.goto(pages.url + '#/settings?panel=about');
  pages.assetOverride = { path: iconsPath, body: Promise.resolve(null) };
  pages.release = 'pwa-new';
  await checkUpdate(updater).click();
  await expect(software(updater).getByText(checkFailure)).toBeVisible();
  expect(await shellCaches(page)).toEqual(oldCache);
  await context.setOffline(true);
  await updater.reload();
  await expect(software(updater).getByText(/构建 pwa-old/)).toBeVisible();
  await expect(software(updater).getByText(offlineReady)).toBeVisible();

  pages.assetOverride = null;
  pages.release = 'pwa-latest';
  await context.setOffline(false);
  await publishRelease(updater, pages, 'pwa-latest');
  expect(await shellCaches(page)).toHaveLength(2);
  await context.setOffline(true);
  await page.goto(pages.url + '#/study');
  await expect(page.getByRole('heading', { name: 'abandon', exact: true })).toBeVisible();
});

test('8D-1 CE-8/11/13 导入页离开后保留创建写保护，完成后不导航、不切本、不导入', async ({ pages, page, context }) => {
  await page.clock.setFixedTime(new Date('2028-02-29T13:00:00'));
  await openShell(page, pages);
  await page.goto(pages.url + '#/');
  await createBook(page);
  const before = await readLearningData(page);
  expect(Object.keys(before.stores)).toHaveLength(13);
  const original = before.stores.wordbooks[0] as { id: string };
  const importUrl = pages.url + '#/books/' + original.id + '/import';
  await page.goto(pages.url + '#/settings?panel=about');
  pages.release = 'pwa-new';
  await checkUpdate(page).click();
  await expect(applyUpdate(page)).toBeEnabled();
  const picker = page.getByRole('dialog', { name: '选择导入目标单词本' });
  const open = async (name: string) => {
    await page.goto(importUrl);
    await page.getByRole('button', { name: /选择目标单词本，当前为 手机测试词本/ }).click();
    await picker.getByLabel('新建单词本', { exact: true }).fill(name);
  };
  await open('离页创建');
  const locker = await outsidePage(context, pages);
  await lockStore(locker, 'wordbooks');
  try {
    await picker.getByRole('button', { name: '创建', exact: true }).click();
    await expect(picker.getByRole('button', { name: '关闭' })).toBeDisabled();
    await page.goto(pages.url + '#/settings?panel=about');
    await expect(applyUpdate(page)).toBeDisabled();
    await expect(software(page).getByText(/请等待保存、导入或恢复完成/)).toBeVisible();
  } finally {
    await releaseStore(locker);
  }
  await expect(applyUpdate(page)).toBeEnabled();
  await expect(page).toHaveURL(/#\/settings\?panel=about/);
  const verifyCreated = async (baseline: typeof before, name: string) => {
    const after = await readLearningData(page);
    const { wordbooks, ...other } = after.stores;
    expect(after).toEqual({ ...baseline, stores: { ...baseline.stores, wordbooks } });
    expect(wordbooks).toHaveLength(baseline.stores.wordbooks.length + 1);
    expect(wordbooks).toEqual(expect.arrayContaining([...baseline.stores.wordbooks, expect.objectContaining({ name })]));
    expect(other.settings).toEqual(before.stores.settings);
    return after;
  };
  const away = await verifyCreated(before, '离页创建');
  await open('正常创建');
  await picker.getByRole('button', { name: '创建', exact: true }).click();
  await expect(page.getByRole('button', { name: /选择目标单词本，当前为 正常创建/ })).toBeVisible();
  const active = await verifyCreated(away, '正常创建');
  const target = (active.stores.wordbooks as { id: string; name: string }[]).find(book => book.name === '正常创建')!;
  expect(page.url()).toBe(pages.url + '#/books/' + target.id + '/import');
});

test('PR30 IR-1/5/6/9/13 建本成功后代次读取失败，只读重核选择准确 ID', async ({ page, pages }) => {
  await page.clock.setFixedTime(new Date('2028-02-29T13:00:00'));
  await openShell(page, pages);
  await page.goto(pages.url + '#/');
  await createBook(page);
  const before = await readLearningData(page);
  expect(Object.keys(before.stores)).toHaveLength(13);
  const original = before.stores.wordbooks[0] as { id: string; name: string };
  const url = pages.url + '#/books/' + original.id + '/import';
  await page.goto(pages.url + '#/books');
  await page.goto(url);
  await page.getByRole('button', { name: /选择目标单词本/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('新建单词本', { exact: true }).fill(original.name);
  const calls = await page.evaluateHandle(() => {
    const add = IDBObjectStore.prototype.add;
    const get = IDBObjectStore.prototype.get;
    const counts = { creates: 0, checks: 0 };
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name === 'user4_wordbooks') counts.creates++;
      return add.call(this, value, key);
    };
    IDBObjectStore.prototype.get = function (key) {
      if (counts.creates && this.name === 'runtimeState4' && key === 'generation' &&
          this.transaction.mode === 'readonly' && this.transaction.objectStoreNames.length === 1) {
        if (++counts.checks <= 2) throw new DOMException('injected verification failure', 'UnknownError');
      }
      return get.call(this, key);
    };
    return counts;
  });
  await dialog.getByRole('button', { name: '创建', exact: true }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  const committed = await readLearningData(page);
  const created = (committed.stores.wordbooks as typeof original[]).find(book => book.id !== original.id)!;
  expect(created.name).toBe(original.name);
  expect(committed).toEqual({ ...before, stores: { ...before.stores, wordbooks: expect.arrayContaining([original, created]) } });
  expect(committed.stores.wordbooks).toHaveLength(2);
  console.log('IR-1', await dialog.getByRole('alert').innerText(), await calls.jsonValue());
  expect(await dialog.getByRole('alert').innerText()).toContain('已创建');
  await expect(dialog.getByLabel('新建单词本', { exact: true })).toHaveCount(0);
  const retry = dialog.getByRole('button', { name: '重新核对并选择' });
  await retry.click();
  await expect(retry).toBeEnabled();
  expect(await calls.jsonValue()).toEqual({ creates: 1, checks: 2 });
  expect(await readLearningData(page)).toEqual(committed);
  expect(page.url()).toBe(url);
  await retry.click();
  await expect(page).toHaveURL(pages.url + '#/books/' + created.id + '/import');
  await expect(page.getByRole('button', { name: /选择目标单词本/ })).toBeVisible();
  // Two failed reads, then the successful retry checks both sides of the ID lookup plus final pre-navigation verification.
  expect(await calls.jsonValue()).toEqual({ creates: 1, checks: 5 });
  expect(await readLearningData(page)).toEqual(committed);
});


for (const manual of [false, true]) {
  test('R2 ' + (manual ? 'DR-2' : 'DR-1') + '/3/11 最后核对期间删除目标，保留 CSV 并恢复原本', async ({ page, context, pages }) => {
    await page.clock.setFixedTime(new Date('2028-02-29T13:00:00'));
    await openShell(page, pages);
    await page.goto(pages.url + '#/');
    await createBook(page);
    const before = await readLearningData(page);
    expect(Object.keys(before.stores)).toHaveLength(13);
    const a = before.stores.wordbooks[0] as { id: string; name: string };
    const pathA = pages.url + '#/books/' + a.id + '/import';
    await page.goto(pages.url + '#/books');
    await page.goto(pathA);
    await page.getByRole('radio', { name: '文件' }).click();
    await page.getByLabel('选择导入文件').setInputFiles({
      name: 'proof.csv', mimeType: 'text/csv', buffer: Buffer.from('Word\nbanana'),
    });
    const preview = async () => {
      await expect(page.getByText('proof.csv', { exact: true })).toBeVisible();
      await expect(page.getByRole('cell', { name: 'banana' })).toBeVisible();
      await expect(page.getByText(/识别到 1 个单词/)).toBeVisible();
      await expect(page.getByRole('button', { name: '开始导入' })).toBeEnabled();
    };
    await preview();
    await page.getByRole('button', { name: /选择目标单词本/ }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('新建单词本', { exact: true }).fill('待删除');
    // Delay delivery of the last readonly result, leaving the IDB transaction free to finish.
    const gate = await page.evaluateHandle(manual => {
      const add = IDBObjectStore.prototype.add;
      const get = IDBObjectStore.prototype.get;
      const state = { creates: 0, reads: 0, held: false, release: () => {} };
      IDBObjectStore.prototype.add = function (value, key) {
        if (this.name === 'user4_wordbooks') state.creates++;
        return add.call(this, value, key);
      };
      IDBObjectStore.prototype.get = function (key) {
        if (state.creates && this.name === 'runtimeState4' && key === 'generation' &&
            this.transaction.mode === 'readonly' && this.transaction.objectStoreNames.length === 1) {
          state.reads++;
          if (manual && state.reads === 1) throw new DOMException('retry', 'UnknownError');
          if (state.reads === (manual ? 3 : 2)) {
            const req = get.call(this, key);
            Object.defineProperty(req, 'onsuccess', { set(handler: (event: Event) => void) {
              req.addEventListener('success', event => {
                state.held = true;
                state.release = () => handler.call(req, event);
              }, { once: true });
            } });
            return req;
          }
        }
        return get.call(this, key);
      };
      return state;
    }, manual);
    await dialog.getByRole('button', { name: '创建', exact: true }).click();
    if (manual) await dialog.getByRole('button', { name: '重新核对并选择' }).click();
    await expect.poll(() => gate.evaluate(state => state.held)).toBe(true);
    const created = await readLearningData(page);
    const b = (created.stores.wordbooks as typeof a[]).find(book => book.id !== a.id)!;
    expect(b.name).toBe('待删除');
    expect(created.stores.wordbooks).toHaveLength(2);
    expect(created).toEqual({ ...before, stores: { ...before.stores, wordbooks: expect.arrayContaining([a, b]) } });
    const peer = await context.newPage();
    await peer.goto(pages.url + '#/books?book=' + b.id);
    await expect(peer.getByRole('button', { name: '切换浏览单词本：待删除' })).toBeVisible();
    await peer.getByRole('button', { name: '单词本更多操作' }).click();
    await peer.getByRole('dialog').getByRole('button', { name: '删除单词本' }).click();
    await peer.getByRole('dialog', { name: '删除「待删除」？' }).getByRole('button', { name: '删除单词本' }).click();
    await expect(peer.getByRole('button', { name: '切换浏览单词本：手机测试词本' })).toBeVisible();
    const deleted = await readLearningData(peer);
    expect(deleted).toEqual(before);
    await page.bringToFront();
    await gate.evaluate(state => state.release());
    await expect(page.getByText('目标词本已不可用')).toBeVisible();
    expect(page.url()).toBe(pathA);
    expect(await readLearningData(page)).toEqual(deleted);
    const restoreDraft = page.getByRole('button', { name: '返回原目标并保留草稿' });
    await expect(restoreDraft).toBeVisible();
    await restoreDraft.click();
    await expect(page).toHaveURL(pathA);
    await preview();
    await expect(page.getByText('可新增 1 个单词，目标已有 0 个')).toBeVisible();
    const counts = await gate.evaluate(({ creates, reads }) => ({ creates, reads }));
    console.log('DR', manual, page.url(), counts);
    expect(counts).toEqual({ creates: 1, reads: manual ? 5 : 4 });
    expect(await readLearningData(page)).toEqual(deleted);
  });
}

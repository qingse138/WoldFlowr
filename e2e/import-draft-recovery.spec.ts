import { expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { buildRealDictFixture } from './dict-fixture';
import { test, type PagesFixture } from './pwa-server';
import { createBook, readLearningData, software } from './pwa-ui';

const offlineReady = '可完整离线使用';

function isolateRestoreBroadcast() {
  const Native = window.BroadcastChannel;
  window.BroadcastChannel = class extends Native {
    constructor(name: string) {
      super(name === 'wordflow:data-restore' ? name + ':isolated' : name);
    }
  };
}

const disableShare = () => Object.defineProperty(navigator, 'canShare', { value: () => false });

async function openShell(page: Page, pages: PagesFixture) {
  pages.dictionary ??= buildRealDictFixture();
  await page.goto(pages.url + '#/settings?panel=about');
  await expect(software(page).getByText(offlineReady, { exact: true })).toBeVisible();
}

test('8D-2b FINAL-P3-1: 无草稿创建目标后最后 G0 延迟交付期间无广播完整恢复（保留 B.id 且改名），阻止旧授权导航且 13 表零变更', async ({ page, context, pages }) => {
  await page.addInitScript(isolateRestoreBroadcast);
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
  await expect(page.getByRole('button', { name: /选择目标单词本，当前为 手机测试词本/ })).toBeVisible();

  // No CSV, no paste text, no manual word!
  await page.getByRole('button', { name: /选择目标单词本，当前为 手机测试词本/ }).click();
  const dialog = page.getByRole('dialog', { name: '选择导入目标单词本' });
  await dialog.getByLabel('新建单词本', { exact: true }).fill('乙本');

  // Hold the 2nd readonly generation read (G0) inside verifyCreated right before enterTarget
  const gate = await page.evaluateHandle(() => {
    const origAdd = IDBObjectStore.prototype.add;
    const origGet = IDBObjectStore.prototype.get;
    const state = { creates: 0, reads: 0, held: false, release: () => {}, origAdd, origGet };
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name === 'user4_wordbooks') state.creates++;
      return origAdd.call(this, value, key);
    };
    IDBObjectStore.prototype.get = function (key) {
      if (
        state.creates &&
        this.name === 'runtimeState4' &&
        key === 'generation' &&
        this.transaction.mode === 'readonly' &&
        this.transaction.objectStoreNames.length === 1
      ) {
        state.reads++;
        if (state.reads === 2) {
          const req = origGet.call(this, key);
          Object.defineProperty(req, 'onsuccess', {
            set(handler: (event: Event) => void) {
              req.addEventListener(
                'success',
                (event) => {
                  state.held = true;
                  state.release = () => handler.call(req, event);
                },
                { once: true },
              );
            },
          });
          return req;
        }
      }
      return origGet.call(this, key);
    };
    return state;
  });

  await dialog.getByRole('button', { name: '创建', exact: true }).click();
  await expect.poll(() => gate.evaluate((s) => s.held)).toBe(true);

  const afterCreate = await readLearningData(page);
  const b = (afterCreate.stores.wordbooks as Array<{ id: string; name: string }>).find((book) => book.id !== a.id)!;
  expect(b.name).toBe('乙本');

  // Peer tab renames B, exports full backup, and runs real silent full restore -> generation becomes 1 keeping B.id!
  const peer = await context.newPage();
  await peer.addInitScript(disableShare);
  await peer.clock.setFixedTime(new Date('2028-02-29T13:00:00'));
  await peer.goto(pages.url + '#/books?book=' + b.id);
  await expect(peer.getByRole('button', { name: '切换浏览单词本：乙本' })).toBeVisible();
  await peer.getByRole('button', { name: '单词本更多操作' }).click();
  await peer.getByRole('dialog').getByRole('button', { name: '重命名' }).click();
  const renameDialog = peer.getByRole('dialog', { name: '重命名单词本' });
  await renameDialog.getByLabel('新名称').or(renameDialog.getByLabel('单词本名称')).fill('恢复后乙本');
  await renameDialog.getByRole('button', { name: '保存' }).click();
  await expect(peer.getByRole('button', { name: '切换浏览单词本：恢复后乙本' })).toBeVisible();

  await peer.goto(pages.url + '#/settings?panel=backup');
  const backupPanel = peer.getByRole('region', { name: '数据备份与恢复' });
  await backupPanel.getByRole('button', { name: '完整备份' }).click();
  const [dl] = await Promise.all([
    peer.waitForEvent('download'),
    backupPanel.getByRole('button', { name: '保存备份文件' }).click(),
  ]);
  const backupBuf = await readFile((await dl.path())!);

  const [chooser] = await Promise.all([
    peer.waitForEvent('filechooser'),
    backupPanel.getByRole('button', { name: '选择备份文件恢复' }).click(),
  ]);
  await chooser.setFiles({ name: 'p31-restore.json', mimeType: 'application/json', buffer: backupBuf });
  await backupPanel.getByRole('button', { name: '生成恢复前保护备份' }).click();
  const [protDl] = await Promise.all([
    peer.waitForEvent('download'),
    backupPanel.getByRole('button', { name: '保存备份文件' }).click(),
  ]);
  await protDl.path();
  await backupPanel.getByRole('button', { name: '我已保存保护备份' }).click();
  await peer.getByRole('button', { name: '确认替换并恢复' }).click();
  await expect.poll(async () => (await readLearningData(peer)).generation).toBe(1);

  const restoredSnapshot = await readLearningData(peer);
  expect((restoredSnapshot.stores.wordbooks as Array<{ id: string; name: string }>).find((x) => x.id === b.id)?.name).toBe('恢复后乙本');

  // Release delayed G0 read on stale page -> MUST block navigation to B and show restore terminal state!
  await page.bringToFront();
  await gate.evaluate((s) => {
    IDBObjectStore.prototype.add = s.origAdd;
    IDBObjectStore.prototype.get = s.origGet;
    s.release();
  });

  await expect(page.getByText(/数据已恢复，先前创建的词本可能已被覆盖/)).toBeVisible();
  await expect(page.getByRole('link', { name: /在新页面重新打开单词本/ })).toBeVisible();
  await expect(page.getByRole('button', { name: '重新核对并选择' })).toHaveCount(0);
  expect(page.url()).toBe(pathA);
  expect(await readLearningData(page)).toEqual(restoredSnapshot);
  await peer.close();
});

test('8D-2b FINAL-P3-2 & F-1..F-13: CSV 切列与同名换文件在途解析零旧计数残留，清除文件与正式导入一致', async ({ page, context, pages }) => {
  await page.clock.setFixedTime(new Date('2028-02-29T13:00:00'));
  await openShell(page, pages);
  await page.goto(pages.url + '#/');
  await createBook(page); // creates 手机测试词本 with abandon, ability

  const before = await readLearningData(page);
  const a = before.stores.wordbooks[0] as { id: string; name: string };
  const pathA = pages.url + '#/books/' + a.id + '/import';

  await page.goto(pages.url + '#/books');
  await page.goto(pathA);
  await page.getByRole('radio', { name: '文件' }).click();
  await page.getByLabel('选择导入文件').setInputFiles({
    name: 'proof.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('列甲;列乙\nabandon;apple'),
  });
  await page.getByRole('radio', { name: '分号' }).click();
  await page.getByRole('radio', { name: '首行是表头' }).click();
  await page.getByRole('radio', { name: '列乙' }).click();
  await expect(page.getByText(/共 1 行数据 · 识别到 1 个单词/)).toBeVisible();

  // Trigger draft recovery
  await page.getByRole('button', { name: /选择目标单词本/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('新建单词本', { exact: true }).fill('待删本');
  const gate = await page.evaluateHandle(() => {
    const origAdd = IDBObjectStore.prototype.add;
    const origGet = IDBObjectStore.prototype.get;
    const state = { creates: 0, reads: 0, held: false, release: () => {}, origAdd, origGet };
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name === 'user4_wordbooks') state.creates++;
      return origAdd.call(this, value, key);
    };
    IDBObjectStore.prototype.get = function (key) {
      if (
        state.creates &&
        this.name === 'runtimeState4' &&
        key === 'generation' &&
        this.transaction.mode === 'readonly' &&
        this.transaction.objectStoreNames.length === 1
      ) {
        state.reads++;
        if (state.reads === 2) {
          const req = origGet.call(this, key);
          Object.defineProperty(req, 'onsuccess', {
            set(handler: (event: Event) => void) {
              req.addEventListener(
                'success',
                (event) => {
                  state.held = true;
                  state.release = () => handler.call(req, event);
                },
                { once: true },
              );
            },
          });
          return req;
        }
      }
      return origGet.call(this, key);
    };
    return state;
  });
  await dialog.getByRole('button', { name: '创建', exact: true }).click();
  await expect.poll(() => gate.evaluate((s) => s.held)).toBe(true);
  const created = await readLearningData(page);
  const b = (created.stores.wordbooks as Array<{ id: string; name: string }>).find((x) => x.id !== a.id)!;

  const peer = await context.newPage();
  await peer.goto(pages.url + '#/books?book=' + b.id);
  await expect(peer.getByRole('button', { name: '切换浏览单词本：待删本' })).toBeVisible();
  await peer.getByRole('button', { name: '单词本更多操作' }).click();
  await peer.getByRole('dialog').getByRole('button', { name: '删除单词本' }).click();
  await peer.getByRole('dialog', { name: '删除「待删本」？' }).getByRole('button', { name: '删除单词本' }).click();
  await expect(peer.getByRole('button', { name: '切换浏览单词本：手机测试词本' })).toBeVisible();
  await peer.close();

  await page.bringToFront();
  await gate.evaluate((s) => {
    IDBObjectStore.prototype.add = s.origAdd;
    IDBObjectStore.prototype.get = s.origGet;
    s.release();
  });
  await expect(page.getByText('目标词本已不可用')).toBeVisible();
  const baseline = await readLearningData(page);

  // Hold the File.prototype.arrayBuffer parse for the NEXT CSV column switch AND hold the old draft check IDB result!
  const control = await page.evaluateHandle(() => {
    const origArrayBuffer = Blob.prototype.arrayBuffer;
    const state = {
      holdParse: false,
      parseHeld: false,
      releaseParse: () => {},
      origArrayBuffer,
    };
    Blob.prototype.arrayBuffer = function () {
      const real = origArrayBuffer.call(this);
      if (state.holdParse) {
        state.holdParse = false;
        return new Promise<ArrayBuffer>((resolve, reject) => {
          state.parseHeld = true;
          state.releaseParse = () => {
            real.then(resolve, reject);
          };
        });
      }
      return real;
    };
    return state;
  });

  await page.getByRole('button', { name: '返回原目标并保留草稿' }).click();
  await expect(page.getByText('可新增 1 个单词，目标已有 0 个')).toBeVisible();

  // Switch column 列乙 (apple, addable 1) -> 列甲 (abandon, existing 1) while holding new file parse
  await control.evaluate((s) => { s.holdParse = true; });
  await page.getByRole('radio', { name: '列甲' }).click();
  await expect.poll(() => control.evaluate((s) => s.parseHeld)).toBe(true);
  await expect(page.getByText('正在解析文件…')).toBeVisible();
  // ZERO stale member count visible during parse!
  await expect(page.getByText(/可新增/)).toHaveCount(0);

  await control.evaluate((s) => {
    Blob.prototype.arrayBuffer = s.origArrayBuffer;
    s.releaseParse();
  });
  await expect(page.getByText('可新增 0 个单词，目标已有 1 个')).toBeVisible();
  expect(await readLearningData(page)).toEqual(baseline);

  // Replace with same-name, same-length, same-word-count CSV (Word\nability -> existing 1 vs Word\napple01 -> addable 1)
  await page.getByLabel('选择导入文件').setInputFiles({
    name: 'same.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Word\nability'),
  });
  await expect(page.getByText('可新增 0 个单词，目标已有 1 个')).toBeVisible();

  await page.getByLabel('选择导入文件').setInputFiles({
    name: 'same.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Word\napple01'),
  });
  await expect(page.getByText('可新增 1 个单词，目标已有 0 个')).toBeVisible();

  // Clear file -> zero residual preview or count
  await page.getByRole('button', { name: '清除文件' }).click();
  await expect(page.getByText('same.csv')).toHaveCount(0);
  await expect(page.getByText(/可新增/)).toHaveCount(0);
  expect(await readLearningData(page)).toEqual(baseline);

  // Re-select and perform official import -> matches preview (0 added, 1 duplicate)
  await page.getByLabel('选择导入文件').setInputFiles({
    name: 'final.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Word\nabandon'),
  });
  await expect(page.getByText('可新增 0 个单词，目标已有 1 个')).toBeVisible();
  await page.getByRole('button', { name: '开始导入' }).click();
  await expect(page.getByText('导入结果')).toBeVisible();
  const dupBox = page.getByText('重复跳过').locator('..');
  await expect(dupBox.getByText('1', { exact: true })).toBeVisible();
  expect(await readLearningData(page)).toEqual(baseline);
});

test('8D-2b PERF-1 & 5 视口/深色模式: 大批量草稿单事务核对、零溢出与按钮可达', async ({ page, context, pages }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  // Instrument cross-table preview transactions before Dexie opens (coverage.md E316)
  await page.addInitScript(() => {
    const origTx = IDBDatabase.prototype.transaction;
    const state = { enabled: false, previewTxCount: 0 };
    (window as unknown as { __e2eTxProbe: typeof state }).__e2eTxProbe = state;
    IDBDatabase.prototype.transaction = function (storeNames, mode, options) {
      if (state.enabled) {
        const names = Array.isArray(storeNames) ? storeNames : [storeNames];
        if (
          (mode === 'readonly' || mode === undefined) &&
          names.includes('user4_recallReviews') &&
          names.includes('user4_wordbookMembers')
        ) {
          state.previewTxCount++;
        }
      }
      return origTx.call(this, storeNames, mode, options);
    };
  });

  await page.clock.setFixedTime(new Date('2028-02-29T13:00:00'));
  await openShell(page, pages);
  await page.goto(pages.url + '#/');
  await createBook(page);

  const before = await readLearningData(page);
  const a = before.stores.wordbooks[0] as { id: string; name: string };
  const pathA = pages.url + '#/books/' + a.id + '/import';

  // Upload 500-word CSV (2 existing: abandon, ability + 498 new words)
  const words500 = ['Word', 'abandon', 'ability', ...Array.from({ length: 498 }, (_, i) => `batchword${i}`)];
  await page.goto(pages.url + '#/books');
  await page.goto(pathA);
  await page.getByRole('radio', { name: '文件' }).click();
  await page.getByLabel('选择导入文件').setInputFiles({
    name: 'batch-500.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(words500.join('\n')),
  });
  await expect(page.getByText(/共 500 行数据 · 识别到 500 个单词/)).toBeVisible();

  // Trigger draft recovery
  await page.getByRole('button', { name: /选择目标单词本/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('新建单词本', { exact: true }).fill('批量待删');
  const gate = await page.evaluateHandle(() => {
    const origAdd = IDBObjectStore.prototype.add;
    const origGet = IDBObjectStore.prototype.get;
    const state = { creates: 0, reads: 0, held: false, release: () => {}, origAdd, origGet };
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name === 'user4_wordbooks') state.creates++;
      return origAdd.call(this, value, key);
    };
    IDBObjectStore.prototype.get = function (key) {
      if (
        state.creates &&
        this.name === 'runtimeState4' &&
        key === 'generation' &&
        this.transaction.mode === 'readonly' &&
        this.transaction.objectStoreNames.length === 1
      ) {
        state.reads++;
        if (state.reads === 2) {
          const req = origGet.call(this, key);
          Object.defineProperty(req, 'onsuccess', {
            set(handler: (event: Event) => void) {
              req.addEventListener(
                'success',
                (event) => {
                  state.held = true;
                  state.release = () => handler.call(req, event);
                },
                { once: true },
              );
            },
          });
          return req;
        }
      }
      return origGet.call(this, key);
    };
    return state;
  });
  await dialog.getByRole('button', { name: '创建', exact: true }).click();
  await expect.poll(() => gate.evaluate((s) => s.held)).toBe(true);
  const created = await readLearningData(page);
  const b = (created.stores.wordbooks as Array<{ id: string; name: string }>).find((x) => x.id !== a.id)!;

  const peer = await context.newPage();
  await peer.goto(pages.url + '#/books?book=' + b.id);
  await expect(peer.getByRole('button', { name: '切换浏览单词本：批量待删' })).toBeVisible();
  await peer.getByRole('button', { name: '单词本更多操作' }).click();
  await peer.getByRole('dialog').getByRole('button', { name: '删除单词本' }).click();
  await peer.getByRole('dialog', { name: '删除「批量待删」？' }).getByRole('button', { name: '删除单词本' }).click();
  await expect(peer.getByRole('button', { name: '切换浏览单词本：手机测试词本' })).toBeVisible();
  await peer.close();

  await page.bringToFront();
  await gate.evaluate((s) => {
    IDBObjectStore.prototype.add = s.origAdd;
    IDBObjectStore.prototype.get = s.origGet;
    s.release();
  });
  await expect(page.getByText('目标词本已不可用')).toBeVisible();
  const baseline = await readLearningData(page);

  await page.evaluate(() => {
    const p = (window as unknown as { __e2eTxProbe: { enabled: boolean; previewTxCount: number } }).__e2eTxProbe;
    p.previewTxCount = 0;
    p.enabled = true;
  });

  await page.getByRole('button', { name: '返回原目标并保留草稿' }).click();
  await expect(page.getByText('可新增 498 个单词，目标已有 2 个')).toBeVisible();
  const previewTxCount = await page.evaluate(() => {
    const p = (window as unknown as { __e2eTxProbe: { enabled: boolean; previewTxCount: number } }).__e2eTxProbe;
    p.enabled = false;
    return p.previewTxCount;
  });
  expect(previewTxCount).toBe(1);
  expect(await readLearningData(page)).toEqual(baseline);

  // Verify 5 required viewports + dark mode for zero horizontal overflow & button reachability
  const viewports = [
    { width: 320, height: 568 },
    { width: 390, height: 844 },
    { width: 820, height: 1180 },
    { width: 1180, height: 820 },
    { width: 1440, height: 900 },
  ];
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const vp of viewports) {
      await page.setViewportSize(vp);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `Overflow at ${vp.width}x${vp.height} (${scheme})`).toBeLessThanOrEqual(0);
      const clearBtn = page.getByRole('button', { name: '清除文件' });
      await expect(clearBtn).toBeVisible();
      const box = await clearBtn.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width + 1);
      await expect(page.getByText('可新增 498 个单词，目标已有 2 个')).toBeVisible();
    }
  }
  expect(pageErrors).toEqual([]);
});

test('8D-2b P2-1 / C-16 / C-20: 真实非空历史评分表下跳扫有界、首键取消立即停扫并放行他页改名且零额外写入', async ({ page, context, pages }) => {
  const pageErrors: string[] = [];
  const unhandled: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  let triggerResolve: (() => void) | null = null;
  await page.exposeFunction('__e2eReviewKeyHit', () => {
    if (triggerResolve) {
      const fn = triggerResolve;
      triggerResolve = null;
      fn();
    }
  });
  // Install IDB transaction & review cursor probe via addInitScript before Dexie opens
  await page.addInitScript(() => {
    const origTx = IDBDatabase.prototype.transaction;
    const origIdxOpen = IDBIndex.prototype.openKeyCursor;
    const origAbort = AbortController.prototype.abort;
    const state = {
      enabled: false,
      triggerOnFirstKey: false,
      holdSecondKey: false,
      triggered: false,
      abortedAtCount: null as number | null,
      oldTxAborted: false,
      previewTxCount: 0,
      reviewCursorOpens: 0,
      reviewKeyCallbacks: 0,
      reviewGetAllCalls: 0,
      reviewKeysAfterAbort: 0,
      unhandled: [] as string[],
      reset(trigger: boolean, holdSecond = false) {
        this.enabled = true;
        this.triggerOnFirstKey = trigger;
        this.holdSecondKey = holdSecond;
        this.triggered = false;
        this.abortedAtCount = null;
        this.oldTxAborted = false;
        this.previewTxCount = 0;
        this.reviewCursorOpens = 0;
        this.reviewKeyCallbacks = 0;
        this.reviewGetAllCalls = 0;
        this.reviewKeysAfterAbort = 0;
      },
    };
    const origGetAll = IDBIndex.prototype.getAll;
    const origContinue = IDBCursor.prototype.continue;
    IDBCursor.prototype.continue = function (...args) {
      const storeName = (this.source as IDBIndex)?.objectStore?.name;
      const tx = (this.source as IDBIndex)?.objectStore?.transaction;
      if (
        state.enabled &&
        state.holdSecondKey &&
        state.abortedAtCount === null &&
        tx &&
        previewTxs.has(tx) &&
        (storeName === 'user4_recallReviews' || storeName === 'user4_spellingReviews')
      ) {
        // Keep the active readonly IDBTransaction open with a harmless readonly probe read
        // until Playwright delivers the file replacement and real AbortController.abort() fires.
        const keepAlive = () => {
          if (!state.enabled || !state.holdSecondKey || state.abortedAtCount !== null) return;
          try {
            const ping = tx.objectStore('runtimeState4').get('generation');
            ping.onsuccess = keepAlive;
            ping.onerror = (ev) => {
              ev.preventDefault();
              ev.stopPropagation();
            };
          } catch {
            // Transaction already aborted by real signal.abort() -> tx.abort()!
          }
        };
        keepAlive();
        return;
      }
      return origContinue.apply(this, args);
    };
    AbortController.prototype.abort = function (...args) {
      if (state.enabled && state.triggered && state.abortedAtCount === null) {
        state.abortedAtCount = state.reviewKeyCallbacks;
      }
      return origAbort.apply(this, args);
    };
    window.addEventListener('unhandledrejection', (ev) => {
      state.unhandled.push(String(ev.reason));
    });
    const previewTxs = new WeakSet<IDBTransaction>();
    IDBDatabase.prototype.transaction = function (storeNames, mode, options) {
      const tx = origTx.call(this, storeNames, mode, options);
      const names = Array.isArray(storeNames) ? storeNames : [storeNames];
      if (
        state.enabled &&
        (mode === 'readonly' || mode === undefined) &&
        names.includes('user4_recallReviews') &&
        names.includes('user4_spellingReviews') &&
        names.includes('user4_wordbookMembers')
      ) {
        state.previewTxCount++;
        previewTxs.add(tx);
        tx.addEventListener('abort', () => {
          if (state.enabled) state.oldTxAborted = true;
        });
      }
      return tx;
    };
    IDBIndex.prototype.getAll = function (...args) {
      const req = origGetAll.apply(this, args);
      const storeName = this.objectStore?.name;
      const tx = this.objectStore?.transaction;
      if (
        state.enabled &&
        tx &&
        previewTxs.has(tx) &&
        (storeName === 'user4_recallReviews' || storeName === 'user4_spellingReviews')
      ) {
        state.reviewGetAllCalls++;
      }
      return req;
    };
    IDBIndex.prototype.openKeyCursor = function (...args) {
      const req = origIdxOpen.apply(this, args);
      const storeName = this.objectStore?.name;
      const tx = this.objectStore?.transaction;
      if (
        state.enabled &&
        tx &&
        previewTxs.has(tx) &&
        (storeName === 'user4_recallReviews' || storeName === 'user4_spellingReviews')
      ) {
        state.reviewCursorOpens++;
        req.addEventListener('success', () => {
          if (!state.enabled || !req.result) return;
          state.reviewKeyCallbacks++;
          if (state.abortedAtCount !== null) state.reviewKeysAfterAbort++;
          if (state.triggerOnFirstKey && !state.triggered) {
            state.triggered = true;
            void (window as unknown as { __e2eReviewKeyHit: () => Promise<void> }).__e2eReviewKeyHit();
          }
        });
      }
      return req;
    };
    (window as unknown as { __e2eHistProbe: typeof state }).__e2eHistProbe = state;
  });

  await page.clock.setFixedTime(new Date('2028-02-29T13:00:00'));
  await openShell(page, pages);
  await page.goto(pages.url + '#/');
  await createBook(page);

  // Create a second wordbook B for peer rename concurrency checks
  await page.goto(pages.url + '#/books');
  await page.getByRole('button', { name: '新建单词本' }).click();
  await page.getByRole('dialog').getByLabel('单词本名称').fill('并发改名目标');
  await page.getByRole('dialog').getByRole('button', { name: '创建' }).click();
  await expect(page.getByRole('button', { name: '切换浏览单词本：并发改名目标' })).toBeVisible();

  const initial = await readLearningData(page);
  const books = initial.stores.wordbooks as Array<{ id: string; name: string }>;
  const bookA = books.find((b) => b.name === '手机测试词本')!;
  const bookB = books.find((b) => b.name === '并发改名目标')!;
  const pathA = pages.url + '#/books/' + bookA.id + '/import';

  // Enter recovered-draft mode on bookA first
  await page.goto(pathA);
  await page.getByRole('radio', { name: '文件' }).click();
  await page.getByLabel('选择导入文件').setInputFiles({
    name: 'seed-draft.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Word\nability\n'),
  });
  await expect(page.getByText(/共 1 行数据 · 识别到 1 个单词/)).toBeVisible();

  await page.getByRole('button', { name: /选择目标单词本/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('新建单词本', { exact: true }).fill('历史待删临时本');
  const gate = await page.evaluateHandle(() => {
    const origAdd = IDBObjectStore.prototype.add;
    const origGet = IDBObjectStore.prototype.get;
    const state = { creates: 0, reads: 0, held: false, release: () => {}, origAdd, origGet };
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name === 'user4_wordbooks') state.creates++;
      return origAdd.call(this, value, key);
    };
    IDBObjectStore.prototype.get = function (key) {
      if (
        state.creates &&
        this.name === 'runtimeState4' &&
        key === 'generation' &&
        this.transaction.mode === 'readonly' &&
        this.transaction.objectStoreNames.length === 1
      ) {
        state.reads++;
        if (state.reads === 2) {
          const req = origGet.call(this, key);
          Object.defineProperty(req, 'onsuccess', {
            set(handler: (event: Event) => void) {
              req.addEventListener(
                'success',
                (event) => {
                  state.held = true;
                  state.release = () => handler.call(req, event);
                },
                { once: true },
              );
            },
          });
          return req;
        }
      }
      return origGet.call(this, key);
    };
    return state;
  });
  await dialog.getByRole('button', { name: '创建', exact: true }).click();
  await expect.poll(() => gate.evaluate((s) => s.held)).toBe(true);
  const created = await readLearningData(page);
  const tempBook = (created.stores.wordbooks as Array<{ id: string; name: string }>).find(
    (x) => x.name === '历史待删临时本',
  )!;

  const peer = await context.newPage();
  await peer.goto(pages.url + '#/books?book=' + tempBook.id);
  await expect(peer.getByRole('button', { name: '切换浏览单词本：历史待删临时本' })).toBeVisible();
  await peer.getByRole('button', { name: '单词本更多操作' }).click();
  await peer.getByRole('dialog').getByRole('button', { name: '删除单词本' }).click();
  await peer.getByRole('dialog', { name: '删除「历史待删临时本」？' }).getByRole('button', { name: '删除单词本' }).click();
  await expect(peer.getByRole('button', { name: '切换浏览单词本：手机测试词本' })).toBeVisible();

  await page.bringToFront();
  await gate.evaluate((s) => {
    IDBObjectStore.prototype.add = s.origAdd;
    IDBObjectStore.prototype.get = s.origGet;
    s.release();
  });
  await expect(page.getByText('目标词本已不可用')).toBeVisible();
  await page.getByRole('button', { name: '返回原目标并保留草稿' }).click();
  await expect(page.getByText('可新增 0 个单词，目标已有 1 个')).toBeVisible();

  // Seed 600 recallReviews + 600 spellingReviews (1,200 total rows across a..z + HistReviewOnly)
  await peer.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('WordFlow');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction(['user4_recallReviews', 'user4_spellingReviews'], 'readwrite');
    const rStore = tx.objectStore('user4_recallReviews');
    const sStore = tx.objectStore('user4_spellingReviews');
    const baseTs = 1700000000000;
    for (let i = 0; i < 599; i++) {
      const ch = String.fromCharCode(97 + (i % 26));
      const wid = `word:v1:${ch}histword${String(i).padStart(4, '0')}`;
      rStore.put({
        id: `e2e-rr-${i}`,
        wordId: wid,
        sessionId: 'e2e-hist-r',
        studyDate: '2026-01-01',
        reviewedAt: baseTs + i * 1000,
        task: 'review',
        rating: 'Good',
      });
      sStore.put({
        id: `e2e-sr-${i}`,
        wordId: wid,
        sessionId: 'e2e-hist-s',
        studyDate: '2026-01-01',
        reviewedAt: baseTs + i * 1000 + 500,
        rating: 'Good',
      });
    }
    // Review-only historical WordId (no card/note/member/dict/custom)
    rStore.put({
      id: 'e2e-rr-only',
      wordId: 'word:v1:HistReviewOnly',
      sessionId: 'e2e-hist-r',
      studyDate: '2026-01-01',
      reviewedAt: baseTs + 999_000,
      task: 'review',
      rating: 'Good',
    });
    sStore.put({
      id: 'e2e-sr-only',
      wordId: 'word:v1:SpellHistOnly',
      sessionId: 'e2e-hist-s',
      studyDate: '2026-01-01',
      reviewedAt: baseTs + 999_500,
      rating: 'Good',
    });
    await new Promise<void>((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  });

  // Helper to rename bookB via peer page's real IDB write transaction
  async function peerRenameBookB(newName: string) {
    await peer.evaluate(
      async ({ id, name }) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open('WordFlow');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const tx = db.transaction(['runtimeState4', 'user4_wordbooks'], 'readwrite');
        const book = await new Promise<{ id: string; name: string; createdAt: number } | undefined>((res, rej) => {
          const r = tx.objectStore('user4_wordbooks').get(id);
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error);
        });
        if (book) tx.objectStore('user4_wordbooks').put({ ...book, name });
        await new Promise<void>((res, rej) => {
          tx.oncomplete = () => res();
          tx.onerror = () => rej(tx.error);
        });
        db.close();
      },
      { id: bookB.id, name: newName },
    );
  }

  // Phase A (C-16): 260 unmatched a..z + 2 history-only identities; concurrent peer rename succeeds & cursor scan is bounded!
  const beforePhaseA = await readLearningData(page);
  const wordsPhaseA = [
    'Word',
    'histreviewonly',
    'spellhistonly',
    ...Array.from({ length: 260 }, (_, j) => `${String.fromCharCode(97 + (j % 26))}-never-e2e-${j}`),
  ];
  await page.evaluate(() => (window as unknown as { __e2eHistProbe: { reset: (t: boolean) => void } }).__e2eHistProbe.reset(true));
  const hitPhaseA = new Promise<void>((resolve) => { triggerResolve = resolve; });
  const uploadA = page.getByLabel('选择导入文件').setInputFiles({
    name: 'hist-phase-a.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(wordsPhaseA.join('\n')),
  });
  await hitPhaseA;
  const renameA = peerRenameBookB('已并发改名');
  await uploadA;
  await expect(page.getByText('可新增 262 个单词，目标已有 0 个')).toBeVisible();
  await renameA;

  const statsA = await page.evaluate(() => {
    const p = (window as unknown as { __e2eHistProbe: Record<string, unknown> }).__e2eHistProbe;
    p.enabled = false;
    return {
      previewTxCount: p.previewTxCount as number,
      reviewCursorOpens: p.reviewCursorOpens as number,
      reviewKeyCallbacks: p.reviewKeyCallbacks as number,
      unhandled: p.unhandled as string[],
    };
  });
  expect(statsA.previewTxCount).toBe(1);
  expect(statsA.reviewCursorOpens).toBe(2);
  // Bounded jumping cursor visits far fewer keys than the 1,200 seeded review rows!
  expect(statsA.reviewKeyCallbacks).toBeLessThanOrEqual(120);
  expect(statsA.unhandled).toEqual([]);

  const afterPhaseA = await readLearningData(page);
  const expectedAfterA = structuredClone(beforePhaseA);
  (expectedAfterA.stores.wordbooks as Array<{ id: string; name: string }>).find((b) => b.id === bookB.id)!.name = '已并发改名';
  expect(afterPhaseA).toEqual(expectedAfterA);

  // Phase B (C-20): Enter review cursor on large unmatched CSV, immediately cancel by replacing with `abandon` CSV + peer rename!
  const wordsPhaseB = [
    'Word',
    ...Array.from({ length: 260 }, (_, j) => `${String.fromCharCode(97 + (j % 26))}-cancel-e2e-${j}`),
  ];
  await page.evaluate(() => (window as unknown as { __e2eHistProbe: { reset: (t: boolean, h?: boolean) => void } }).__e2eHistProbe.reset(true, true));
  const hitPhaseB = new Promise<void>((resolve) => { triggerResolve = resolve; });
  const uploadB = page.getByLabel('选择导入文件').setInputFiles({
    name: 'hist-phase-b.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(wordsPhaseB.join('\n')),
  });
  await hitPhaseB;
  const replaceB = page.getByLabel('选择导入文件').setInputFiles({
    name: 'hist-replace-abandon.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Word\nabandon\n'),
  });
  const renameB = peerRenameBookB('取消后改名');
  await uploadB;
  await replaceB;
  await expect(page.getByText('可新增 0 个单词，目标已有 1 个')).toBeVisible();
  await renameB;

  const statsB = await page.evaluate(() => {
    const p = (window as unknown as { __e2eHistProbe: Record<string, unknown> }).__e2eHistProbe;
    p.enabled = false;
    return {
      triggered: p.triggered as boolean,
      abortedAtCount: p.abortedAtCount as number | null,
      oldTxAborted: p.oldTxAborted as boolean,
      reviewKeysAfterAbort: p.reviewKeysAfterAbort as number,
      unhandled: p.unhandled as string[],
    };
  });
  expect(statsB.triggered).toBe(true);
  expect(statsB.abortedAtCount).not.toBeNull();
  expect(statsB.oldTxAborted).toBe(true);
  expect(statsB.reviewKeysAfterAbort).toBeLessThanOrEqual(4);
  unhandled.push(...statsB.unhandled);

  const afterPhaseB = await readLearningData(page);
  const expectedAfterB = structuredClone(expectedAfterA);
  (expectedAfterB.stores.wordbooks as Array<{ id: string; name: string }>).find((b) => b.id === bookB.id)!.name = '取消后改名';
  expect(afterPhaseB).toEqual(expectedAfterB);

  // Phase C (P2-NEW-1 high-hit adaptive batching + P2-NEW-2 AB\uFFFFZ Unicode parity in real production PWA!):
  // Seed AB\uFFFFZ directly into bookA members (exact U-1 fixture) without creating a customWord.
  await peer.evaluate(async (bookAId) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('WordFlow');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction(['user4_wordbookMembers'], 'readwrite');
    tx.objectStore('user4_wordbookMembers').put({
      wordbookId: bookAId,
      wordId: 'word:v1:AB\uFFFFZ',
      position: 999,
    });
    await new Promise<void>((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  }, bookA.id);
  const beforePhaseC = await readLearningData(page);

  // Upload 200 UPPERCASE history-hitting words + ab\uFFFFz (existing in bookA via U-1!)
  const wordsPhaseC = [
    'Word',
    'ab\uFFFFz',
    ...Array.from({ length: 200 }, (_, j) => `${String.fromCharCode(97 + (j % 26))}histword${String(j).padStart(4, '0')}`.toUpperCase()),
  ];
  await page.evaluate(() => (window as unknown as { __e2eHistProbe: { reset: (t: boolean) => void } }).__e2eHistProbe.reset(true));
  const hitPhaseC = new Promise<void>((resolve) => { triggerResolve = resolve; });
  const uploadC = page.getByLabel('选择导入文件').setInputFiles({
    name: 'hist-phase-c-highhit-unicode.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(wordsPhaseC.join('\n')),
  });
  await hitPhaseC;
  const renameC = peerRenameBookB('高命中并发改名');
  await uploadC;
  // ab\uFFFFz matches word:v1:AB\uFFFFZ -> existing 1; 200 uppercase review-only hits -> addable 200!
  await expect(page.getByText('可新增 200 个单词，目标已有 1 个')).toBeVisible();
  await renameC;

  const statsC = await page.evaluate(() => {
    const p = (window as unknown as { __e2eHistProbe: Record<string, unknown> }).__e2eHistProbe;
    p.enabled = false;
    return {
      previewTxCount: p.previewTxCount as number,
      reviewKeyCallbacks: p.reviewKeyCallbacks as number,
      reviewGetAllCalls: p.reviewGetAllCalls as number,
      unhandled: p.unhandled as string[],
    };
  });
  expect(statsC.previewTxCount).toBe(1);
  // Adaptive high-hit switches to bounded getAll instead of 400+ serial cursor callbacks!
  expect(statsC.reviewKeyCallbacks).toBeLessThanOrEqual(80);
  expect(statsC.reviewGetAllCalls).toBeGreaterThanOrEqual(2);
  unhandled.push(...statsC.unhandled);

  const afterPhaseC = await readLearningData(page);
  const expectedAfterC = structuredClone(beforePhaseC);
  (expectedAfterC.stores.wordbooks as Array<{ id: string; name: string }>).find((b) => b.id === bookB.id)!.name = '高命中并发改名';
  expect(afterPhaseC).toEqual(expectedAfterC);

  await peer.close();
  expect(unhandled).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('8D-2b P2-A PM7: 单字符前缀 U+FFFF 与非 BMP+U+FFFF 成员在生产 PWA 预览与正式导入完全一致且零重复占位', async ({ page, pages }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await openShell(page, pages);
  await page.goto(pages.url + '#/');
  await createBook(page);

  const initial = await readLearningData(page);
  const bookA = initial.stores.wordbooks[0] as { id: string; name: string };
  const seededIds = ['word:v1:A\uFFFFb', 'word:v1:A\uFFFF', 'word:v1:\u{1F600}\uFFFFZ'];

  // Clear sample words from createBook and seed ONLY member-only Unicode identities (zero customWords/cards/dict)
  await page.evaluate(
    async ({ bookId, wordIds }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('WordFlow');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction(['user4_wordbookMembers'], 'readwrite');
      const store = tx.objectStore('user4_wordbookMembers');
      store.clear();
      wordIds.forEach((wordId, idx) => {
        store.put({ wordbookId: bookId, wordId, position: idx });
      });
      await new Promise<void>((res, rej) => {
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      });
      db.close();
    },
    { bookId: bookA.id, wordIds: seededIds },
  );

  const baseline = await readLearningData(page);
  expect(baseline.stores.customWords).toEqual([]);
  expect(
    (baseline.stores.wordbookMembers as Array<{ wordId: string }>).map((m) => m.wordId).sort(),
  ).toEqual([...seededIds].sort());

  // 1. Exact PM7 counterexample: upload 2-line CSV (`Word\na\uFFFFb`) and enter recovered-draft preview on bookA
  await page.goto(pages.url + '#/books');
  await page.goto(pages.url + '#/books/' + bookA.id + '/import');
  await page.getByRole('radio', { name: '文件' }).click();
  await page.getByLabel('选择导入文件').setInputFiles({
    name: 'pm7.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Word\na\uFFFFb\n', 'utf8'),
  });
  await expect(page.getByText(/共 1 行数据 · 识别到 1 个单词/)).toBeVisible();

  // Enter recovered-draft mode (target disappears during verifyCreated -> return to bookA with draft preserved)
  await page.getByRole('button', { name: /选择目标单词本/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('新建单词本', { exact: true }).fill('PM7临时本');
  const gate = await page.evaluateHandle(() => {
    const origAdd = IDBObjectStore.prototype.add;
    const origGet = IDBObjectStore.prototype.get;
    const state = { creates: 0, reads: 0, held: false, release: () => {}, origAdd, origGet };
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name === 'user4_wordbooks') state.creates++;
      return origAdd.call(this, value, key);
    };
    IDBObjectStore.prototype.get = function (key) {
      if (
        state.creates &&
        this.name === 'runtimeState4' &&
        key === 'generation' &&
        this.transaction.mode === 'readonly' &&
        this.transaction.objectStoreNames.length === 1
      ) {
        state.reads++;
        if (state.reads === 2) {
          const req = origGet.call(this, key);
          Object.defineProperty(req, 'onsuccess', {
            set(handler: (event: Event) => void) {
              req.addEventListener(
                'success',
                (event) => {
                  state.held = true;
                  state.release = () => handler.call(req, event);
                },
                { once: true },
              );
            },
          });
          return req;
        }
      }
      return origGet.call(this, key);
    };
    return state;
  });
  await dialog.getByRole('button', { name: '创建', exact: true }).click();
  await expect.poll(() => gate.evaluate((s) => s.held)).toBe(true);
  // Delete the temporary book so verifyCreated triggers recovered-draft mode without keeping any extra book
  await page.evaluate(async (keepId) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('WordFlow');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction(['user4_wordbooks'], 'readwrite');
    const store = tx.objectStore('user4_wordbooks');
    const all = await new Promise<Array<{ id: string }>>((res, rej) => {
      const r = store.getAll();
      r.onsuccess = () => res(r.result as Array<{ id: string }>);
      r.onerror = () => rej(r.error);
    });
    for (const b of all) {
      if (b.id !== keepId) store.delete(b.id);
    }
    await new Promise<void>((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  }, bookA.id);
  await gate.evaluate((s) => {
    IDBObjectStore.prototype.add = s.origAdd;
    IDBObjectStore.prototype.get = s.origGet;
    s.release();
  });
  await expect(page.getByText('目标词本已不可用')).toBeVisible();
  await page.getByRole('button', { name: '返回原目标并保留草稿' }).click();

  // Recovered-draft preview must recognize existing `word:v1:A\uFFFFb` (addable 0, existing 1) with zero writes
  await expect(page.getByText('可新增 0 个单词，目标已有 1 个')).toBeVisible();
  expect(await readLearningData(page)).toEqual(baseline);

  // Also test replacing CSV while in recovered-draft mode with `a\uFFFF` + `😀\uFFFFz`
  await page.getByLabel('选择导入文件').setInputFiles({
    name: 'pm7-extra.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Word\na\uFFFF\n\u{1F600}\uFFFFz\n', 'utf8'),
  });
  await expect(page.getByText('可新增 0 个单词，目标已有 2 个')).toBeVisible();
  expect(await readLearningData(page)).toEqual(baseline);

  // Switch back to exact PM7 CSV (`a\uFFFFb`) and submit official import
  await page.getByLabel('选择导入文件').setInputFiles({
    name: 'pm7-submit.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Word\na\uFFFFb\n', 'utf8'),
  });
  await expect(page.getByText('可新增 0 个单词，目标已有 1 个')).toBeVisible();
  await page.getByRole('button', { name: '开始导入', exact: true }).click();
  await expect(page.getByRole('heading', { name: '导入结果' })).toBeVisible();
  const boxes = page.locator('[class*="summaryBox"]');
  await expect(boxes.nth(0)).toContainText('0');
  await expect(boxes.nth(0)).toContainText('成功加入');
  await expect(boxes.nth(1)).toContainText('1');
  await expect(boxes.nth(1)).toContainText('重复跳过');
  await expect(boxes.nth(2)).toContainText('0');
  await expect(boxes.nth(2)).toContainText('未匹配词典');

  // Database must remain 100% identical to baseline: no duplicate lowercase WordId, no placeholder customWord!
  expect(await readLearningData(page)).toEqual(baseline);

  // 2. Also submit `a\uFFFF` + `😀\uFFFFz` via official import and confirm zero extra placeholders
  await page.getByRole('button', { name: '继续导入', exact: true }).click();
  await page.getByRole('radio', { name: '文件' }).click();
  await page.getByLabel('选择导入文件').setInputFiles({
    name: 'pm7-extra-submit.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Word\na\uFFFF\n\u{1F600}\uFFFFz\n', 'utf8'),
  });
  await expect(page.getByText(/共 2 行数据 · 识别到 2 个单词/)).toBeVisible();
  await page.getByRole('button', { name: '开始导入', exact: true }).click();
  await expect(page.getByRole('heading', { name: '导入结果' })).toBeVisible();
  await expect(boxes.nth(0)).toContainText('0');
  await expect(boxes.nth(1)).toContainText('2');
  expect(await readLearningData(page)).toEqual(baseline);
  expect(pageErrors).toEqual([]);
});

test('8D-3a-Fix-1 导入草稿离页保护专项：浏览器前进/后退历史栈稳定、CSV 解析参数与输入完整保留、目标切换不误拦截、歧义保护与 13 表零写入', async ({ page, pages }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.clock.setFixedTime(new Date('2028-02-29T13:00:00'));
  await openShell(page, pages);
  await page.goto(pages.url + '#/');
  await createBook(page);

  // Create a second wordbook B so we can verify target switch preserves draft without leave prompt
  await page.goto(pages.url + '#/books');
  await page.getByRole('button', { name: '新建单词本' }).click();
  const createDlg = page.getByRole('dialog', { name: '新建单词本' });
  await createDlg.getByLabel('单词本名称').fill('目标本乙');
  await createDlg.getByRole('button', { name: '创建单词本' }).click();
  await expect(createDlg).toHaveCount(0);

  const baseline = await readLearningData(page);
  const allBooks = baseline.stores.wordbooks as Array<{ id: string; name: string }>;
  const bookA = allBooks.find((b) => b.name === '手机测试词本')!;
  const bookB = allBooks.find((b) => b.name === '目标本乙')!;
  const importPathA = pages.url + '#/books/' + bookA.id + '/import';
  const importPathB = pages.url + '#/books/' + bookB.id + '/import';

  // Build real browser history: #/books -> #/books/A/import -> #/search -> Back to #/books/A/import
  await page.goto(pages.url + '#/books');
  await expect(page.getByRole('button', { name: '导入单词' })).toBeVisible();
  await page.getByRole('button', { name: '导入单词' }).click();
  await expect(page).toHaveURL(importPathA);
  await expect(page.getByRole('button', { name: /选择目标单词本，当前为 手机测试词本/ })).toBeVisible();

  // IG-1: Empty import page leaves immediately via Back without any confirm dialog
  await page.goBack();
  await expect(page).toHaveURL(pages.url + '#/books');
  await expect(page.getByRole('dialog', { name: '尚有未导入的内容' })).toHaveCount(0);

  // Navigate forward to import, then push /search so forward stack also exists, then goBack to import
  await page.goForward();
  await expect(page).toHaveURL(importPathA);
  await page.goto(pages.url + '#/search');
  await expect(page).toHaveURL(pages.url + '#/search');
  await page.goBack();
  await expect(page).toHaveURL(importPathA);

  const historyLenBefore = await page.evaluate(() => window.history.length);

  // IG-5 & IG-6: Select CSV file + configure encoding, delimiter, header, column
  await page.getByRole('radio', { name: '文件' }).click();
  await page.getByLabel('选择导入文件').setInputFiles({
    name: 'guard.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('ColA;ColB\nabandon;apple\nability;banana\n', 'utf8'),
  });
  await expect(page.getByText('guard.csv')).toBeVisible();
  await page.getByLabel('文件编码').selectOption('gb18030');
  await page.getByRole('radio', { name: '分号' }).click();
  await page.getByRole('radio', { name: '首行是表头' }).click();
  await page.getByRole('radio', { name: 'ColB' }).click();
  await expect(page.getByText(/共 2 行数据 · 识别到 2 个单词/)).toBeVisible();

  // IG-13: Browser Back -> triggers confirm dialog with default focus on "继续编辑"; cancel keeps history.length stable!
  await page.goBack();
  const guardDialog = page.getByRole('dialog', { name: '尚有未导入的内容' });
  await expect(guardDialog).toBeVisible();
  await expect(guardDialog.getByRole('button', { name: '继续编辑' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(guardDialog).toHaveCount(0);

  await expect(page).toHaveURL(importPathA);
  expect(await page.evaluate(() => window.history.length)).toBe(historyLenBefore);
  // All CSV parsing parameters & file preserved intact!
  await expect(page.getByText('guard.csv')).toBeVisible();
  await expect(page.getByLabel('文件编码')).toHaveValue('gb18030');
  await expect(page.getByRole('radio', { name: '分号' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('radio', { name: '首行是表头' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('radio', { name: 'ColB' })).toHaveAttribute('aria-checked', 'true');

  // IG-14: Browser Forward -> triggers confirm dialog; cancel keeps history.length AND forward entry intact!
  await page.goForward();
  await expect(guardDialog).toBeVisible();
  await guardDialog.getByRole('button', { name: '继续编辑' }).click();
  await expect(guardDialog).toHaveCount(0);
  await expect(page).toHaveURL(importPathA);
  expect(await page.evaluate(() => window.history.length)).toBe(historyLenBefore);

  // IG-19: Switching target wordbook A -> B preserves draft WITHOUT leave confirm!
  await page.getByRole('button', { name: /选择目标单词本，当前为 手机测试词本/ }).click();
  const picker = page.getByRole('dialog', { name: '选择导入目标单词本' });
  await picker.getByRole('option', { name: '目标本乙' }).click();
  await expect(page).toHaveURL(importPathB);
  await expect(page.getByText('guard.csv')).toBeVisible();
  await expect(page.getByRole('dialog', { name: '尚有未导入的内容' })).toHaveCount(0);

  // Confirming leave on Browser Forward navigates ONCE to #/search with ZERO DB writes!
  await page.goForward();
  await expect(guardDialog).toBeVisible();
  await guardDialog.getByRole('button', { name: '放弃并离开' }).click();
  await expect(page).toHaveURL(pages.url + '#/search');
  expect(await readLearningData(page)).toEqual(baseline);

  // Back from #/search to import (fresh empty page) then Back again to #/books -> zero prompt!
  await page.goBack();
  await expect(page).toHaveURL(importPathB);
  await page.goBack();
  await expect(page).toHaveURL(pages.url + '#/books');
  await expect(page.getByRole('dialog', { name: '尚有未导入的内容' })).toHaveCount(0);
  expect(await readLearningData(page)).toEqual(baseline);
  expect(pageErrors).toEqual([]);
});

test('PR #33 导航保护专项 (NG-1..NG-19, NG-22, NG-23, NG-25, NG-30): 连续双后退与无 idx 条目双端 5 轮稳定、多步前进后退与非导入页回归', async ({ page, pages }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.clock.setFixedTime(new Date('2028-02-29T13:00:00'));
  await openShell(page, pages);
  await page.goto(pages.url + '#/');
  await createBook(page);

  const baseline = await readLearningData(page);
  const bookA = (baseline.stores.wordbooks as Array<{ id: string; name: string }>)[0]!;
  const importHash = `#/books/${bookA.id}/import`;
  const importUrl = pages.url + importHash;
  const guardDialog = page.getByRole('dialog', { name: '尚有未导入的内容' });

  // NG-1 (AUDIT33-P1-1): 5 independent consecutive rounds of rapid double-back on Chromium & WebKit!
  for (let round = 1; round <= 5; round++) {
    await page.goto(pages.url + '#/');
    await page.goto(pages.url + '#/books');
    await page.getByRole('button', { name: '导入单词' }).click();
    await expect(page).toHaveURL(importUrl);
    await page.getByLabel('单词', { exact: true }).fill(`doubleback-r${round}`);

    await page.evaluate(() => {
      window.history.back();
      window.history.back();
    });
    await expect(guardDialog).toBeVisible();
    await expect(guardDialog).toHaveCount(1);
    await expect(page).toHaveURL(importUrl);
    await expect(page.getByLabel('单词', { exact: true })).toHaveValue(`doubleback-r${round}`);

    await guardDialog.getByRole('button', { name: '继续编辑' }).click();
    await expect(guardDialog).toHaveCount(0);
    await expect(page).toHaveURL(importUrl);

    // Subsequent normal Back MUST still be guarded (reverting never stuck!)
    await page.goBack();
    await expect(guardDialog).toBeVisible();
    await expect(page).toHaveURL(importUrl);
    await guardDialog.getByRole('button', { name: '放弃并离开' }).click();
    await expect(page).toHaveURL(pages.url + '#/books');
    await expect(guardDialog).toHaveCount(0);
  }

  // NG-6 (AUDIT33-P1-2): 5 independent consecutive rounds of unindexed history entry BEFORE import page!
  for (let round = 1; round <= 5; round++) {
    await page.goto(importUrl);
    await expect(page.getByLabel('单词', { exact: true })).toBeVisible();
    await page.evaluate((impHash) => {
      window.history.replaceState({ customKey: 'keep-me' }, '', '#/books');
      window.history.pushState({ idx: 5 }, '', impHash);
    }, importHash);
    await page.reload();
    await expect(page.getByLabel('单词', { exact: true })).toBeVisible();
    await page.getByLabel('单词', { exact: true }).fill(`unindexed-prev-r${round}`);
    const lenBefore = await page.evaluate(() => window.history.length);

    await page.goBack();
    await expect(guardDialog).toBeVisible();
    await expect(page).toHaveURL(importUrl);
    await expect(page.getByLabel('单词', { exact: true })).toHaveValue(`unindexed-prev-r${round}`);
    expect(await page.evaluate(() => (window.history.state as { idx?: number } | null)?.idx)).toBe(5);

    await guardDialog.getByRole('button', { name: '继续编辑' }).click();
    await expect(guardDialog).toHaveCount(0);
    await expect(page).toHaveURL(importUrl);
    expect(await page.evaluate(() => window.history.length)).toBe(lenBefore);

    // Proceed navigates cleanly to unindexed #/books preserving customKey!
    await page.goBack();
    await expect(guardDialog).toBeVisible();
    await guardDialog.getByRole('button', { name: '放弃并离开' }).click();
    await expect(page).toHaveURL(pages.url + '#/books');
    expect(await page.evaluate(() => (window.history.state as { customKey?: string } | null)?.customKey)).toBe('keep-me');
  }

  // NG-7: Unindexed history entry AFTER import page (Forward!)
  await page.goto(importUrl);
  await expect(page.getByLabel('单词', { exact: true })).toBeVisible();
  await page.evaluate((impHash) => {
    window.history.replaceState({ idx: 5 }, '', impHash);
    window.history.pushState({ customAfter: 'keep-after' }, '', '#/search');
  }, importHash);
  await page.goBack();
  await page.reload();
  await expect(page.getByLabel('单词', { exact: true })).toBeVisible();
  await page.getByLabel('单词', { exact: true }).fill('unindexed-next');
  await page.goForward();
  await expect(guardDialog).toBeVisible();
  await expect(page).toHaveURL(importUrl);
  await guardDialog.getByRole('button', { name: '继续编辑' }).click();
  await expect(guardDialog).toHaveCount(0);
  await page.goForward();
  await expect(guardDialog).toBeVisible();
  await guardDialog.getByRole('button', { name: '放弃并离开' }).click();
  await expect(page).toHaveURL(pages.url + '#/search');
  expect(await page.evaluate(() => (window.history.state as { customAfter?: string } | null)?.customAfter)).toBe('keep-after');

  // NG-2 (triple back), NG-3 (back/forward/back), NG-8/9 (consecutive & mixed unindexed), NG-10/11 (go(-2)/go(2)),
  // NG-12 (duplicate URL), NG-13 (native hash), NG-17 (back while dialog open), NG-18 (browser+tabbar), NG-22 (10x cancel)
  await page.goto(pages.url + '#/');
  await page.evaluate((impHash) => {
    window.history.pushState({ unidx: 1 }, '', '#/books');
    window.history.pushState({ unidx: 2 }, '', '#/settings');
    window.history.pushState({ idx: 9 }, '', impHash);
    window.history.pushState({ idx: 10 }, '', '#/search');
    window.history.pushState({ idx: 11 }, '', '#/statistics');
  }, importHash);
  await page.evaluate(() => window.history.go(-2)); // land on importHash (idx: 9)
  await expect(page).toHaveURL(importUrl);
  await expect(page.getByLabel('单词', { exact: true })).toBeVisible();
  await page.getByLabel('单词', { exact: true }).fill('complex-nav');
  const stableLen = await page.evaluate(() => window.history.length);

  // NG-2: Triple back
  await page.evaluate(() => {
    window.history.back();
    window.history.back();
    window.history.back();
  });
  await expect(guardDialog).toBeVisible();
  await expect(page).toHaveURL(importUrl);
  await guardDialog.getByRole('button', { name: '继续编辑' }).click();
  await expect(guardDialog).toHaveCount(0);

  // NG-3: Rapid back -> forward -> back
  await page.evaluate(() => {
    window.history.back();
    window.history.forward();
    window.history.back();
  });
  await expect(guardDialog).toBeVisible();
  await expect(page).toHaveURL(importUrl);
  // NG-17: Press Back again while dialog is open -> still single dialog!
  await page.goBack();
  await expect(guardDialog).toHaveCount(1);
  await expect(page).toHaveURL(importUrl);
  await guardDialog.getByRole('button', { name: '继续编辑' }).click();
  await expect(guardDialog).toHaveCount(0);

  // NG-10 & NG-11: history.go(-2) onto consecutive unindexed entries & history.go(2) forward
  await page.evaluate(() => window.history.go(-2));
  await expect(guardDialog).toBeVisible();
  await expect(page).toHaveURL(importUrl);
  await guardDialog.getByRole('button', { name: '继续编辑' }).click();
  await expect(guardDialog).toHaveCount(0);

  await page.evaluate(() => window.history.go(2));
  await expect(guardDialog).toBeVisible();
  await expect(page).toHaveURL(importUrl);
  await guardDialog.getByRole('button', { name: '继续编辑' }).click();
  await expect(guardDialog).toHaveCount(0);

  // NG-22: 10 consecutive cancel rounds keep history.length & draft identical!
  for (let i = 0; i < 10; i++) {
    await page.goBack();
    await expect(guardDialog).toBeVisible();
    await guardDialog.getByRole('button', { name: '继续编辑' }).click();
    await expect(guardDialog).toHaveCount(0);
  }
  await expect(page).toHaveURL(importUrl);
  expect(await page.evaluate(() => window.history.length)).toBe(stableLen);
  await expect(page.getByLabel('单词', { exact: true })).toHaveValue('complex-nav');

  // NG-13: Native hash mutation
  await page.evaluate(() => { window.location.hash = '#/search'; });
  await expect(guardDialog).toBeVisible();
  await expect(page).toHaveURL(importUrl);
  await guardDialog.getByRole('button', { name: '继续编辑' }).click();
  await expect(guardDialog).toHaveCount(0);

  // NG-18: Interleave browser back then global nav link (wide viewport exposes sidebar nav on import page)
  await page.setViewportSize({ width: 1180, height: 820 });
  await page.getByRole('link', { name: '统计' }).click();
  await expect(guardDialog).toBeVisible();
  await guardDialog.getByRole('button', { name: '放弃并离开' }).click();
  await expect(page).toHaveURL(pages.url + '#/statistics');

  // NG-23 & NG-30: Normal Back/Forward across non-import pages after leaving & reloading
  await page.goto(pages.url + '#/settings');
  await page.goto(pages.url + '#/statistics');
  await page.goBack();
  await expect(page).toHaveURL(pages.url + '#/settings');
  await page.goForward();
  await expect(page).toHaveURL(pages.url + '#/statistics');
  await page.reload();
  await page.goBack();
  await expect(page).toHaveURL(pages.url + '#/settings');

  expect(await readLearningData(page)).toEqual(baseline);
  expect(pageErrors).toEqual([]);
});

test('PR #33 目标失效保护与多页签草稿独立保护专项 (AUDIT33-P2-2 & AUDIT33-P3-1): 无效目标原地恢复与跨页签未提交草稿不丢失', async ({ page, pages }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.clock.setFixedTime(new Date('2028-02-29T13:00:00'));
  await openShell(page, pages);
  await page.goto(pages.url + '#/');
  await createBook(page);

  const baseline = await readLearningData(page);
  const bookA = (baseline.stores.wordbooks as Array<{ id: string; name: string }>)[0]!;
  const importUrlA = pages.url + `#/books/${bookA.id}/import`;
  const guardDialog = page.getByRole('dialog', { name: '尚有未导入的内容' });

  // AUDIT33-P2-2 (DG-1): Draft on A -> nonexistent B -> attempting to leave via NavBar back or global nav MUST prompt, and recovery returns to A!
  await page.setViewportSize({ width: 1180, height: 820 });
  await page.goto(pages.url + '#/books');
  await page.goto(importUrlA);
  await expect(page.getByRole('button', { name: /选择目标单词本，当前为 手机测试词本/ })).toBeVisible();
  await page.getByLabel('单词', { exact: true }).fill('apple');

  await page.goto(pages.url + '#/books/nonexistent-audit33/import');
  await expect(page.getByText('找不到目标单词本')).toBeVisible();
  await expect(page.getByRole('button', { name: '返回原目标并保留草稿' })).toBeVisible();

  await page.getByRole('link', { name: '统计' }).click();
  await expect(guardDialog).toBeVisible();
  await guardDialog.getByRole('button', { name: '继续编辑' }).click();
  await expect(guardDialog).toHaveCount(0);

  await page.getByRole('button', { name: '返回原目标并保留草稿' }).click();
  await expect(page).toHaveURL(importUrlA);
  await expect(page.getByLabel('单词', { exact: true })).toHaveValue('apple');
  expect(await readLearningData(page)).toEqual(baseline);

  // AUDIT33-P3-1 (MT-1 & MT-7 & MT-12): Manual 'apple' + Paste 'banana' -> Paste succeeds ->
  // leaving MUST still be guarded -> "继续编辑" + "继续导入" returns to 'apple' -> import 'apple' -> leaves freely!
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill('banana');
  await page.getByRole('button', { name: '开始导入', exact: true }).click();
  await expect(page.getByRole('button', { name: '继续导入', exact: true })).toBeVisible();
  await expect(page.getByText(/其他导入方式中仍有未提交的内容/)).toBeVisible();

  await page.getByRole('link', { name: '统计' }).click();
  await expect(guardDialog).toBeVisible();
  await guardDialog.getByRole('button', { name: '继续编辑' }).click();
  await expect(guardDialog).toHaveCount(0);

  await page.getByRole('button', { name: '继续导入', exact: true }).click();
  await expect(page.getByLabel('单词', { exact: true })).toHaveValue('apple');
  await page.getByRole('button', { name: '开始导入', exact: true }).click();
  await expect(page.getByRole('button', { name: '继续导入', exact: true })).toBeVisible();

  // All tabs finished -> leaves freely with ZERO prompt!
  await page.getByRole('link', { name: '统计' }).click();
  await expect(page).toHaveURL(pages.url + '#/statistics');
  await expect(guardDialog).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test('PR #33 第二轮 History API 强制降级专项 (REVERIFY-P2-1, A-1..A-18): 禁用 Navigation API 下零跨文档回退 about:blank/外部站、双端 5 轮双后退、前进历史保留与 16 存储零写入', async ({ browser, pages }) => {
  pages.dictionary ??= buildRealDictFixture();

  // Start an independent local HTTP origin to test A-8 (real external document adjacent to SPA)
  let externalHits = 0;
  const externalServer = http.createServer((_req, res) => {
    externalHits += 1;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><body><h1>External Test Page</h1></body></html>');
  });
  await new Promise<void>((resolve) => externalServer.listen(0, '127.0.0.1', () => resolve()));
  const extAddr = externalServer.address() as { port: number };
  const externalUrl = `http://127.0.0.1:${extAddr.port}/external.html`;

  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  // Disable Navigation API before app loads (forces Tier 2 History API fallback without any test backdoor)
  await context.addInitScript(() => {
    try {
      Object.defineProperty(window, 'navigation', { value: undefined, configurable: true, writable: true });
    } catch {
      try {
        delete (window as unknown as { navigation?: unknown }).navigation;
      } catch {
        // ignore
      }
    }
    const origGo = window.history.go.bind(window.history);
    const goCalls: number[] = [];
    (window as unknown as { __e2eGoCalls: number[] }).__e2eGoCalls = goCalls;
    window.history.go = function (delta?: number) {
      goCalls.push(delta ?? 0);
      return origGo(delta);
    };
  });

  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  async function readAll16Stores(targetPage: Page) {
    return targetPage.evaluate(async () => {
      return new Promise<Record<string, unknown[]>>((resolve, reject) => {
        const req = indexedDB.open('WordFlow');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const names = [...db.objectStoreNames]
            .filter(
              (s) =>
                s.startsWith('user4_') ||
                s === 'runtimeState4' ||
                s === 'dictionary' ||
                s === 'dictionaryImports',
            )
            .sort();
          const tx = db.transaction(names, 'readonly');
          const out: Record<string, unknown[]> = {};
          for (const s of names) {
            const r = tx.objectStore(s).getAll();
            r.onsuccess = () => {
              out[s] = r.result;
            };
          }
          tx.oncomplete = () => {
            db.close();
            resolve(out);
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
        };
      });
    });
  }

  try {
    await page.clock.setFixedTime(new Date('2028-02-29T13:00:00'));
    await openShell(page, pages);
    // Assert runtime genuinely hit History API fallback path (Navigation API unavailable)
    const hasNavApi = await page.evaluate(() => Boolean((window as unknown as { navigation?: unknown }).navigation));
    expect(hasNavApi).toBe(false);

    await page.goto(pages.url + '#/');
    await createBook(page);
    const baseline16 = await readAll16Stores(page);
    expect(Object.keys(baseline16)).toHaveLength(16);
    const bookA = (baseline16.user4_wordbooks as Array<{ id: string; name: string }>)[0]!;
    const importHash = `#/books/${bookA.id}/import`;
    const importUrl = pages.url + importHash;
    const guardDialog = page.getByRole('dialog', { name: '尚有未导入的内容' });

    // A-18: Empty draft navigates freely without confirmation
    await page.goto(pages.url + '#/books');
    await page.getByRole('button', { name: '导入单词' }).click();
    await expect(page).toHaveURL(importUrl);
    await page.goBack();
    await expect(page).toHaveURL(pages.url + '#/books');
    await expect(guardDialog).toHaveCount(0);

    // A-1 & A-2: 5 consecutive rounds of rapid double-back on History API fallback (no unload to about:blank!)
    await page.goto(pages.url + '#/');
    await page.goto(pages.url + '#/books');
    await page.getByRole('button', { name: '导入单词' }).click();
    await expect(page).toHaveURL(importUrl);
    await page.evaluate(() => {
      (window as unknown as { __wfDocToken: string }).__wfDocToken = 'doc-alive-a1';
    });
    await page.getByLabel('单词', { exact: true }).fill('fallback-doubleback');
    for (let r = 1; r <= 5; r++) {
      await page.evaluate(() => {
        window.history.back();
        window.history.back();
      });
      await expect(guardDialog).toBeVisible();
      await expect(page).toHaveURL(importUrl);
      await guardDialog.getByRole('button', { name: '继续编辑' }).click();
      await expect(guardDialog).toHaveCount(0);
      await expect(page).toHaveURL(importUrl);
      await expect(page.getByLabel('单词', { exact: true })).toHaveValue('fallback-doubleback');
      expect(await page.evaluate(() => (window as unknown as { __wfDocToken?: string }).__wfDocToken)).toBe('doc-alive-a1');
    }
    // Leave cleanly before building the A-3..A-6 stack
    await page.goBack();
    await expect(guardDialog).toBeVisible();
    await guardDialog.getByRole('button', { name: '放弃并离开' }).click();
    await expect(page).toHaveURL(pages.url + '#/books');

    // A-3 (triple back), A-4 (back->forward->back), A-5 (go(-2)/go(-3)), A-6 (go(2)/go(3)), A-13 (forward destination preserved!)
    await page.goto(pages.url + '#/');
    await page.goto(pages.url + '#/statistics');
    await page.goto(pages.url + '#/books');
    await page.getByRole('button', { name: '导入单词' }).click();
    await expect(page).toHaveURL(importUrl);
    // Push two forward destinations (#/settings, #/search) then goBack(2) so import is non-tail!
    await page.goto(pages.url + '#/settings');
    await page.goto(pages.url + '#/search');
    await page.evaluate(() => window.history.go(-2));
    await expect(page).toHaveURL(importUrl);
    await page.getByLabel('单词', { exact: true }).fill('same-session-tape');
    const tapeLenBefore = await page.evaluate(() => window.history.length);

    // Triple back (A-3)
    await page.evaluate(() => {
      window.history.back();
      window.history.back();
      window.history.back();
    });
    await expect(guardDialog).toBeVisible();
    await expect(page).toHaveURL(importUrl);
    await guardDialog.getByRole('button', { name: '继续编辑' }).click();
    await expect(guardDialog).toHaveCount(0);

    // Back -> Forward -> Back (A-4)
    await page.evaluate(() => {
      window.history.back();
      window.history.forward();
      window.history.back();
    });
    await expect(guardDialog).toBeVisible();
    await expect(page).toHaveURL(importUrl);
    await guardDialog.getByRole('button', { name: '继续编辑' }).click();
    await expect(guardDialog).toHaveCount(0);

    // go(-2), go(-3), go(2) (A-5 & A-6)
    for (const step of [-2, -3, 2]) {
      await page.evaluate((d) => window.history.go(d), step);
      await expect(guardDialog).toBeVisible();
      await expect(page).toHaveURL(importUrl);
      await guardDialog.getByRole('button', { name: '继续编辑' }).click();
      await expect(guardDialog).toHaveCount(0);
    }

    // A-15: 10 consecutive cancel rounds keep history.length & draft identical!
    for (let i = 0; i < 10; i++) {
      await page.goBack();
      await expect(guardDialog).toBeVisible();
      await guardDialog.getByRole('button', { name: '继续编辑' }).click();
      await expect(guardDialog).toHaveCount(0);
    }
    expect(await page.evaluate(() => window.history.length)).toBe(tapeLenBefore);

    // A-13: Confirm Forward ACTUALLY reaches preserved forward destination #/settings!
    await page.goForward();
    await expect(guardDialog).toBeVisible();
    await guardDialog.getByRole('button', { name: '放弃并离开' }).click();
    await expect(page).toHaveURL(pages.url + '#/settings');

    // A-7 & A-9 & A-10 & A-11 & A-12: Unproven pre-reload unindexed entries right next to about:blank ->
    // go(-3) MUST NOT cross-document unload to about:blank, zero blind history.go calls, draft & custom state preserved!
    await page.evaluate((impHash) => {
      window.history.replaceState({ tag: 'u0-adjacent-blank' }, '', '#/');
      window.history.pushState({ tag: 'u1' }, '', '#/statistics');
      window.history.pushState({ tag: 'u2' }, '', '#/search');
      window.history.pushState({ tag: 'u3', customKeep: 'stay-intact' }, '', impHash);
      window.history.pushState({ tag: 'u4' }, '', '#/settings');
    }, importHash);
    await page.goBack();
    await page.reload();
    await expect(page).toHaveURL(importUrl);
    await page.evaluate(() => {
      (window as unknown as { __wfDocToken: string }).__wfDocToken = 'doc-alive-a7';
      (window as unknown as { __e2eGoCalls: number[] }).__e2eGoCalls.length = 0;
    });
    await page.getByLabel('单词', { exact: true }).fill('never-unload-a7');

    // Trigger go(-3) onto unproven u0 (directly adjacent to about:blank!)
    await page.evaluate(() => window.history.go(-3));
    await expect(guardDialog).toBeVisible();
    await expect(page).toHaveURL(importUrl);
    // Guard must NOT issue any blind history.go() calls on unproven entries (only our own -3 call recorded!)
    const goCallsA7 = await page.evaluate(() => [...(window as unknown as { __e2eGoCalls: number[] }).__e2eGoCalls]);
    expect(goCallsA7).toEqual([-3]);
    expect(await page.evaluate(() => (window as unknown as { __wfDocToken?: string }).__wfDocToken)).toBe('doc-alive-a7');
    await expect(page.getByLabel('单词', { exact: true })).toHaveValue('never-unload-a7');
    // Verify no draft content leaked into history.state / localStorage / sessionStorage
    const leakCheck = await page.evaluate(() => ({
      stateJson: JSON.stringify(window.history.state),
      localLen: window.localStorage.length,
      sessionLen: window.sessionStorage.length,
    }));
    expect(leakCheck.stateJson).not.toContain('never-unload-a7');
    expect(leakCheck.localLen).toBe(0);
    expect(leakCheck.sessionLen).toBe(0);

    // Cancel keeps draft & repeating Back keeps history.length bounded!
    await guardDialog.getByRole('button', { name: '继续编辑' }).click();
    await expect(guardDialog).toHaveCount(0);
    const lenAfterConservative = await page.evaluate(() => window.history.length);
    await page.goBack();
    await expect(guardDialog).toBeVisible();
    await guardDialog.getByRole('button', { name: '继续编辑' }).click();
    await expect(guardDialog).toHaveCount(0);
    expect(await page.evaluate(() => window.history.length)).toBe(lenAfterConservative);

    // Confirm leave reaches u0 (#/) with custom tag 'u0-adjacent-blank' intact!
    await page.goBack();
    await expect(guardDialog).toBeVisible();
    await guardDialog.getByRole('button', { name: '放弃并离开' }).click();
    await expect(page).toHaveURL(pages.url + '#/');
    expect(await page.evaluate(() => (window.history.state as { tag?: string } | null)?.tag)).toBe('u0-adjacent-blank');

    // A-16: File draft + CSV parsing options preserved under History-only fallback
    await page.goto(pages.url + '#/books');
    await page.getByRole('button', { name: '导入单词' }).click();
    await page.getByRole('radio', { name: '文件' }).click();
    await page.getByLabel('选择导入文件').setInputFiles({
      name: 'fallback.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('ColA;ColB\nabandon;apple\n', 'utf8'),
    });
    await expect(page.getByText('fallback.csv')).toBeVisible();
    await page.getByLabel('文件编码').selectOption('gb18030');
    await page.getByRole('radio', { name: '分号' }).click();
    await page.getByRole('radio', { name: '首行是表头' }).click();
    await page.getByRole('radio', { name: 'ColB' }).click();
    await page.goBack();
    await expect(guardDialog).toBeVisible();
    await guardDialog.getByRole('button', { name: '继续编辑' }).click();
    await expect(page.getByText('fallback.csv')).toBeVisible();
    await expect(page.getByLabel('文件编码')).toHaveValue('gb18030');
    await expect(page.getByRole('radio', { name: '分号' })).toHaveAttribute('aria-checked', 'true');
    await page.goBack();
    await expect(guardDialog).toBeVisible();
    await guardDialog.getByRole('button', { name: '放弃并离开' }).click();
    await expect(page).toHaveURL(pages.url + '#/books');

    // A-8: Independent external HTTP origin directly behind SPA -> Back onto unproven pre-reload entry MUST NOT unload to external origin!
    const extPage = await context.newPage();
    extPage.on('pageerror', (err) => pageErrors.push(err.message));
    await extPage.goto(externalUrl);
    expect(externalHits).toBe(1);
    await extPage.goto(pages.url + '#/books');
    await expect(extPage.getByRole('button', { name: '导入单词' })).toBeVisible();
    await extPage.getByRole('button', { name: '导入单词' }).click();
    await expect(extPage).toHaveURL(importUrl);
    await extPage.reload(); // makes #/books pre-reload & unproven right next to externalUrl!
    await expect(extPage.getByLabel('单词', { exact: true })).toBeVisible();
    await extPage.evaluate(() => {
      (window as unknown as { __wfDocToken: string }).__wfDocToken = 'doc-alive-a8';
    });
    await extPage.getByLabel('单词', { exact: true }).fill('external-adjacent-draft');
    await extPage.goBack();
    const extDialog = extPage.getByRole('dialog', { name: '尚有未导入的内容' });
    await expect(extDialog).toBeVisible();
    await expect(extPage).toHaveURL(importUrl);
    expect(externalHits).toBe(1); // External server was NEVER hit again!
    expect(await extPage.evaluate(() => (window as unknown as { __wfDocToken?: string }).__wfDocToken)).toBe('doc-alive-a8');
    await expect(extPage.getByLabel('单词', { exact: true })).toHaveValue('external-adjacent-draft');
    await extDialog.getByRole('button', { name: '继续编辑' }).click();
    await expect(extDialog).toHaveCount(0);
    await extPage.close();

    // A-17: Non-import pages normal Back/Forward after leaving
    await page.goto(pages.url + '#/settings');
    await page.goto(pages.url + '#/statistics');
    await page.goBack();
    await expect(page).toHaveURL(pages.url + '#/settings');
    await page.goForward();
    await expect(page).toHaveURL(pages.url + '#/statistics');

    // Exact 16-store parity (zero extra writes!)
    expect(await readAll16Stores(page)).toEqual(baseline16);
    expect(pageErrors).toEqual([]);
  } finally {
    await context.close();
    externalServer.close();
  }
});

test('PR #33 第二轮确认离开失败后保护恢复专项 (REVERIFY-P3-1, B-1..B-7): 异步 reject / 同步 throw / 目标 key 消失均恢复保护且零未捕获拒绝', async ({ page, pages }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.clock.setFixedTime(new Date('2028-02-29T13:00:00'));
  await openShell(page, pages);
  const hasNavApi = await page.evaluate(() => {
    const nav = (window as unknown as { navigation?: { traverseTo?: unknown; entries?: unknown; currentEntry?: unknown } }).navigation;
    return Boolean(nav && typeof nav.traverseTo === 'function' && typeof nav.entries === 'function' && nav.currentEntry);
  });
  expect(hasNavApi).toBe(true);

  await page.goto(pages.url + '#/');
  await createBook(page);
  const baseline = await readLearningData(page);
  const bookA = (baseline.stores.wordbooks as Array<{ id: string; name: string }>)[0]!;
  const importUrl = pages.url + `#/books/${bookA.id}/import`;
  const guardDialog = page.getByRole('dialog', { name: '尚有未导入的内容' });

  await page.setViewportSize({ width: 1180, height: 820 });
  await page.goto(pages.url + '#/books');
  await page.getByRole('button', { name: '导入单词' }).click();
  await expect(page).toHaveURL(importUrl);
  await page.getByLabel('单词', { exact: true }).fill('leave-fail-recovery');

  // B-1: Async reject on traverseTo -> stays on importUrl, zero pageerror, beforeunload & next Back/Link protected!
  await page.goBack();
  await expect(guardDialog).toBeVisible();
  await expect(page).toHaveURL(importUrl);

  await page.evaluate(() => {
    const nav = (window as unknown as { navigation: { traverseTo: (k: string) => unknown } }).navigation;
    const orig = nav.traverseTo.bind(nav);
    let mode = 'reject';
    (window as unknown as { __setNavMode: (m: string) => void }).__setNavMode = (m: string) => {
      mode = m;
    };
    nav.traverseTo = function (key: string) {
      if (mode === 'reject') {
        mode = 'normal';
        return {
          committed: Promise.reject(new DOMException('Superseded', 'AbortError')),
          finished: Promise.reject(new DOMException('Superseded', 'AbortError')),
        };
      }
      if (mode === 'throw') {
        mode = 'normal';
        throw new DOMException('Sync failed', 'InvalidStateError');
      }
      return orig(key);
    };
  });

  await guardDialog.getByRole('button', { name: '放弃并离开' }).click();
  await expect(guardDialog).toHaveCount(0);
  await expect(page).toHaveURL(importUrl);
  await expect(page.getByLabel('单词', { exact: true })).toHaveValue('leave-fail-recovery');

  // B-6: Verify beforeunload was re-attached after failed leave!
  const beforeUnloadPrevented = await page.evaluate(() => {
    const ev = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  expect(beforeUnloadPrevented).toBe(true);

  // B-5: Immediately clicking an in-app nav link MUST be guarded!
  await page.getByRole('link', { name: '统计' }).click();
  await expect(guardDialog).toBeVisible();
  await guardDialog.getByRole('button', { name: '继续编辑' }).click();
  await expect(guardDialog).toHaveCount(0);

  // B-4 & B-2 & B-7: Immediately pressing Back -> guarded; 2nd failure (sync throw) -> still guarded; 3rd succeeds!
  await page.goBack();
  await expect(guardDialog).toBeVisible();
  await expect(page).toHaveURL(importUrl);
  await page.evaluate(() => (window as unknown as { __setNavMode: (m: string) => void }).__setNavMode('throw'));
  await guardDialog.getByRole('button', { name: '放弃并离开' }).click();
  await expect(guardDialog).toHaveCount(0);
  await expect(page).toHaveURL(importUrl);

  // 3rd attempt succeeds cleanly to #/books!
  await page.goBack();
  await expect(guardDialog).toBeVisible();
  await guardDialog.getByRole('button', { name: '放弃并离开' }).click();
  await expect(page).toHaveURL(pages.url + '#/books');
  await expect(guardDialog).toHaveCount(0);

  expect(await readLearningData(page)).toEqual(baseline);
  expect(pageErrors).toEqual([]);
});

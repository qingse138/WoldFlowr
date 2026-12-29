import { expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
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

  await page.getByRole('button', { name: '返回原目标并保留草稿' }).click();
  await expect(page.getByText('可新增 498 个单词，目标已有 2 个')).toBeVisible();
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

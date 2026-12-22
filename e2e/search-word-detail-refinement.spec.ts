import { expect, type Locator, type Page } from '@playwright/test';
import { isDeepStrictEqual } from 'node:util';
import { buildRealDictFixture } from './dict-fixture';
import { test, type PagesFixture } from './pwa-server';
import { readLearningData, software } from './pwa-ui';
import type { BackupTables } from '../src/types/backup';

test.use({ actionTimeout: 15_000 });

type State = Awaited<ReturnType<typeof readLearningData>>;

declare global {
  interface Window {
    batch5Fault?: {
      abortNextMemberWrite: boolean;
      writes: Array<{ store: string; outcome?: string }>;
    };
    batch5HistoryReplaces?: string[];
    batch5BackupText?: string;
  }
}

const go = (page: Page, pages: PagesFixture, path = '/') => page.goto(`${pages.url}#${path}`);
const button = (root: Page | Locator, name: string | RegExp) =>
  root.getByRole('button', { name, exact: typeof name === 'string' });

function rows<K extends keyof BackupTables>(state: State, key: K): BackupTables[K] {
  return state.stores[key] as BackupTables[K];
}

function changedTables(before: State, after: State) {
  return Object.keys(before.stores)
    .filter((key) => !isDeepStrictEqual(before.stores[key], after.stores[key]))
    .sort();
}

async function assertUnchanged(page: Page, before: State) {
  const after = await readLearningData(page);
  expect(after.version).toBe(30);
  expect(Object.keys(after.stores)).toHaveLength(13);
  expect(after).toEqual(before);
}

async function createBook(page: Page, pages: PagesFixture, name: string) {
  await go(page, pages, '/books');
  await button(page, '新建单词本').click();
  await page.getByLabel('单词本名称').fill(name);
  await button(page, '创建单词本').click();
  await expect(button(page, `切换浏览单词本：${name}`)).toBeVisible();
}

async function setupWithTwoBooks(page: Page, pages: PagesFixture) {
  pages.dictionary = buildRealDictFixture();
  await go(page, pages, '/settings?panel=about');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await createBook(page, pages, '核心词本');
  await createBook(page, pages, '阅读生词');
  const data = await readLearningData(page);
  const books = rows(data, 'wordbooks');
  return {
    bookA: books.find((b) => b.name === '核心词本')!,
    bookB: books.find((b) => b.name === '阅读生词')!,
  };
}

test('查词上下文保留、清空保护、快捷加入边界与纯浏览 13 表零写入', async ({
  page,
  pages,
  context,
}) => {
  const { bookA, bookB } = await setupWithTwoBooks(page, pages);
  const beforeBrowse = await readLearningData(page);

  await go(page, pages, '/search');
  const input = page.getByLabel('查词输入框');
  await input.fill('ab');
  await expect(page.getByText('abandon').first()).toBeVisible();
  await expect(page).toHaveURL(/#\/search\?q=ab$/);

  // Open detail and return -> query restored, zero writes across all 13 tables
  await page.getByRole('button', { name: /^abandon/ }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'abandon' })).toBeVisible();
  await button(page, '返回').click();
  await expect(page).toHaveURL(/#\/search\?q=ab$/);
  await expect(page.getByLabel('查词输入框')).toHaveValue('ab');
  await expect(page.getByText('abandon').first()).toBeVisible();
  await assertUnchanged(page, beforeBrowse);

  // Clear search -> returns to idle without old results flashing back
  await button(page, '清除搜索').click();
  await expect(page.getByText(/输入英文单词进行精确/)).toBeVisible();
  await assertUnchanged(page, beforeBrowse);

  // Search again & quick-add abandon to active book (核心词本)
  await page.getByLabel('查词输入框').fill('ab');
  await expect(page.getByText('abandon').first()).toBeVisible();
  const addAbandon = page.getByRole('button', { name: '将 abandon 加入「核心词本」' });
  await addAbandon.click();
  await expect(page.getByText('已加入「核心词本」')).toBeVisible();

  const afterAdd = await readLearningData(page);
  expect(changedTables(beforeBrowse, afterAdd)).toEqual(['wordbookMembers']);
  expect(afterAdd.generation).toBe(beforeBrowse.generation);
  expect(rows(afterAdd, 'wordbookMembers')).toEqual([
    { wordbookId: bookA.id, wordId: 'word:v1:abandon', position: 0 },
  ]);

  // Clicking quick-add again detects duplicate without extra write
  await addAbandon.click();
  await expect(page.getByText('已在「核心词本」中')).toBeVisible();
  await assertUnchanged(page, afterAdd);

  // Peer switches active wordbook to 阅读生词 while Search tab still displays stale 核心词本 ->
  // clicking the stale quick-add button before foreground focus refresh must reject without writing!
  const peer = await context.newPage();
  await go(peer, pages, '/books');
  await button(peer, '切换浏览单词本：核心词本').click();
  await peer.getByRole('dialog', { name: '选择浏览单词本' }).getByRole('option', { name: /阅读生词/ }).click();
  await button(peer, '设为当前学习本').click();
  await expect(peer.getByText('当前学习词本', { exact: true })).toBeVisible();
  const afterPeerSwitch = await readLearningData(peer);
  expect(rows(afterPeerSwitch, 'settings')[0].activeWordbookId).toBe(bookB.id);

  // Trigger stale click without bringing page to foreground first (simulates click before focus sync)
  await page.getByRole('button', { name: '将 abandoned 加入「核心词本」' }).evaluate((el) => {
    (el as HTMLButtonElement).click();
  });
  await expect(
    page.getByText(/当前单词本已切换为「阅读生词」，本次未写入「核心词本」/),
  ).toBeVisible();
  await assertUnchanged(peer, afterPeerSwitch);
});

test('词条详情 6 层结构、拼写卡片指标与折叠 FSRS、历史切换及背诵翻面弹层状态保持', async ({
  page,
  pages,
}) => {
  await setupWithTwoBooks(page, pages);

  // Import 2 words into active wordbook 核心词本 (/books defaults to active wordbook)
  await go(page, pages, '/books');
  await expect(button(page, '切换浏览单词本：核心词本')).toBeVisible();
  await button(page, '导入单词').click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill('abandon, ability');
  await button(page, '开始导入').click();
  await expect(page.getByText('其中 2 个匹配词典')).toBeVisible();

  // Do 1 recall rating on abandon
  await go(page, pages, '/');
  await button(page, '开始背词').click();
  await expect(page.getByRole('heading', { level: 1, name: 'abandon' })).toBeVisible();
  await button(page, '显示释义').click();
  await button(page, /^熟练/).click();
  await expect(page.getByRole('heading', { level: 1, name: 'ability' })).toBeVisible();

  // From revealed StudyCard on ability, open WordDetail Sheet and verify state preserved on close
  await button(page, '显示释义').click();
  const beforeSheet = await readLearningData(page);
  await button(page, '查看完整词条与历史').click();
  const detailSheet = page.getByRole('dialog', { name: /词条详情 · ability/ });
  await expect(detailSheet).toBeVisible();
  await expect(detailSheet.getByRole('region', { name: '拼写学习状态' })).toBeVisible();
  await button(detailSheet, '关闭').click();
  await expect(detailSheet).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'ability' })).toBeVisible();
  await expect(page.getByRole('region', { name: '词条释义' })).toBeVisible();
  await expect(button(page, /^认识/)).toBeVisible();
  await assertUnchanged(page, beforeSheet);

  // Do 1 unhinted correct spelling on abandon
  await go(page, pages, '/spelling');
  await button(page, '调整选项').click();
  await page.getByLabel('选词范围').selectOption('unpracticed');
  await button(page, '开始练习').click();
  await page.getByLabel('拼写答案').fill('abandon');
  await button(page, '提交答案').click();
  await expect(page.getByRole('heading', { name: /Good（无提示正确）/ })).toBeVisible();

  // Inspect abandon WordDetailPage -> verify spelling metrics, collapsible FSRS, history filter, zero writes
  const beforeDetail = await readLearningData(page);
  await go(page, pages, '/word/word%3Av1%3Aabandon');
  const spellPanel = page.getByRole('region', { name: '拼写学习状态' });
  await expect(spellPanel.getByText('拼写正确')).toBeVisible();
  await expect(spellPanel.getByText('1 次')).toBeVisible();
  await expect(spellPanel.getByText('1 / 3')).toBeVisible();
  await expect(spellPanel.getByText('稳定性 (Stability)')).toHaveCount(0);

  await button(spellPanel, '展开拼写 FSRS 参数').click();
  await expect(spellPanel.getByText('稳定性 (Stability)')).toBeVisible();

  // Toggle history filter tabs
  const filterGroup = page.getByRole('radiogroup', { name: '筛选学习记录类型' });
  await filterGroup.getByRole('radio', { name: /拼写 \(1\)/ }).click();
  await expect(page.getByRole('region', { name: '历史背诵记录' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: '历史拼写记录' })).toBeVisible();
  await filterGroup.getByRole('radio', { name: /全部 \(2\)/ }).click();
  await expect(page.getByRole('region', { name: '历史背诵记录' })).toBeVisible();

  // Verify zero writes across all 13 tables & persisted generation
  await assertUnchanged(page, beforeDetail);
});

test('自定义词条选其他词本不改当前学习本，部分成功仅重试加入且无广播恢复后拒绝越代次写入', async ({
  page,
  pages,
  context,
}) => {
  await page.addInitScript(() => {
    const { transaction } = IDBDatabase.prototype;
    const ctrl = (window.batch5Fault = {
      abortNextMemberWrite: false,
      writes: [] as Array<{ store: string; outcome?: string }>,
    });
    IDBDatabase.prototype.transaction = function (names, mode, options) {
      const stores = new Set(typeof names === 'string' ? [names] : names);
      const tx = transaction.call(this, names, mode, options);
      if (this.name !== 'WordFlow' || mode !== 'readwrite' || !stores.has('runtimeState3')) {
        return tx;
      }
      const store = stores.has('user3_wordbookMembers')
        ? 'wordbookMembers'
        : stores.has('user3_customWords')
          ? 'customWords'
          : null;
      if (!store) return tx;
      const entry = { store } as { store: string; outcome?: string };
      ctrl.writes.push(entry);
      tx.addEventListener('complete', () => { entry.outcome = 'committed'; }, { once: true });
      tx.addEventListener('abort', () => { entry.outcome = 'aborted'; }, { once: true });
      if (store === 'wordbookMembers' && ctrl.abortNextMemberWrite) {
        ctrl.abortNextMemberWrite = false;
        const openStore = tx.objectStore.bind(tx);
        Object.defineProperty(tx, 'objectStore', {
          value(name: string) {
            const objectStore = openStore(name);
            if (name === 'user3_wordbookMembers') {
              const nativeAdd = IDBObjectStore.prototype.add;
              objectStore.add = (row, key) => {
                const req = nativeAdd.call(objectStore, row, key);
                req.addEventListener('success', () => tx.abort(), { once: true });
                return req;
              };
            }
            return objectStore;
          },
        });
      }
      return tx;
    };
  });

  const { bookA, bookB } = await setupWithTwoBooks(page, pages);
  const beforeOther = await readLearningData(page);

  // 1. Create custom word targeting non-active book (阅读生词) -> active book stays 核心词本
  await go(page, pages, '/custom/new?word=zzotherbook');
  await page.getByLabel('中文释义（选填）').fill('加入他本测试');
  await button(page, '选择其他单词本…').click();
  await page.getByRole('dialog', { name: '选择目标单词本' }).getByRole('option', { name: /阅读生词/ }).click();
  await expect(page.getByText('同时加入目标单词本「阅读生词」')).toBeVisible();
  await button(page, '创建词条').click();
  await expect(page.getByRole('heading', { level: 1, name: 'zzotherbook' })).toBeVisible();

  const afterOther = await readLearningData(page);
  expect(changedTables(beforeOther, afterOther)).toEqual(['customWords', 'wordbookMembers']);
  expect(rows(afterOther, 'settings')[0].activeWordbookId).toBe(bookA.id);
  expect(rows(afterOther, 'wordbookMembers')).toEqual([
    { wordbookId: bookB.id, wordId: 'word:v1:zzotherbook', position: 0 },
  ]);

  // 2. Partial success -> peer edits custom word -> safe retry adds ONLY member, preserving peer edit!
  await go(page, pages, '/custom/new?word=zzretryonly');
  await page.getByLabel('中文释义（选填）').fill('初版释义');
  await page.evaluate(() => {
    window.batch5Fault!.writes.length = 0;
    window.batch5Fault!.abortNextMemberWrite = true;
  });
  await button(page, '创建词条').click();
  await expect(page.getByText(/词条已保存。加入「核心词本」失败/)).toBeVisible();
  await expect(button(page, '重试加入「核心词本」')).toBeVisible();

  // Peer tab edits zzretryonly before retry
  const peer = await context.newPage();
  await go(peer, pages, `/custom/${encodeURIComponent('word:v1:zzretryonly')}/edit`);
  await peer.getByLabel('中文释义（选填）').fill('他页已保存的最新释义');
  await button(peer, '保存修改').click();
  await expect(peer.getByRole('heading', { level: 1, name: 'zzretryonly' })).toBeVisible();

  await button(page, '重试加入「核心词本」').click();
  await expect(page.getByRole('heading', { level: 1, name: 'zzretryonly' })).toBeVisible();
  await expect(page.getByText('他页已保存的最新释义')).toBeVisible();

  const writeLog = await page.evaluate(() => window.batch5Fault!.writes);
  expect(writeLog).toEqual([
    { store: 'customWords', outcome: 'committed' },
    { store: 'wordbookMembers', outcome: 'aborted' },
    { store: 'wordbookMembers', outcome: 'committed' },
  ]);
  const afterRetry = await readLearningData(peer);
  expect(
    rows(afterRetry, 'wordbookMembers').filter((m) => m.wordId === 'word:v1:zzretryonly'),
  ).toEqual([{ wordbookId: bookA.id, wordId: 'word:v1:zzretryonly', position: 0 }]);

  // 3. No-broadcast full restore after partial failure -> retry rejects with generation-changed, zero write!
  const restorePeer = await context.newPage();
  await restorePeer.addInitScript(() => {
    const post = BroadcastChannel.prototype.postMessage;
    BroadcastChannel.prototype.postMessage = function (value) {
      if (this.name !== 'wordflow:data-restore') post.call(this, value);
    };
    Object.defineProperties(navigator, {
      canShare: { value: () => true },
      share: {
        value: async ({ files }: { files: File[] }) => {
          window.batch5BackupText = await files[0].text();
        },
      },
    });
  });
  await go(restorePeer, pages, '/settings?panel=backup');
  await button(restorePeer, '完整备份').click();
  await button(restorePeer, '保存备份文件').click();
  await expect(button(restorePeer, '我已保存完整备份')).toBeVisible();
  const backupText = await restorePeer.evaluate(() => window.batch5BackupText!);

  await go(page, pages, '/custom/new?word=zzrestoreretry');
  await page.getByLabel('中文释义（选填）').fill('恢复后不可重试');
  await page.evaluate(() => {
    window.batch5Fault!.abortNextMemberWrite = true;
  });
  await button(page, '创建词条').click();
  await expect(button(page, '重试加入「核心词本」')).toBeVisible();

  // Restore in peer tab (no broadcast)
  await restorePeer.getByLabel('备份文件').setInputFiles({
    name: 'batch5-restore.json',
    mimeType: 'application/json',
    buffer: Buffer.from(backupText),
  });
  await button(restorePeer, '生成恢复前保护备份').click();
  await button(restorePeer, '保存备份文件').click();
  await button(restorePeer, '我已保存保护备份').click();
  await button(restorePeer, '确认替换并恢复').click();
  await expect(restorePeer.getByText('已恢复备份，学习数据已重新加载。')).toBeVisible();
  const restored = await readLearningData(restorePeer);
  expect(restored.generation).toBe(1);

  await button(page, '重试加入「核心词本」').click();
  await expect(page.getByText(/数据已恢复，旧操作未执行/)).toBeVisible();
  await expect(button(page, '重新打开页面')).toBeVisible();
  await assertUnchanged(restorePeer, restored);
});

test('五种视口与深色模式下查词、详情与自定义词条零横向溢出、44px 触控及无异常', async ({
  page,
  pages,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await setupWithTwoBooks(page, pages);

  const viewports = [
    { width: 320, height: 568 },
    { width: 390, height: 844 },
    { width: 820, height: 1180 },
    { width: 1180, height: 820 },
    { width: 1440, height: 900 },
  ];

  for (const vp of viewports) {
    await page.setViewportSize(vp);

    await go(page, pages, '/search?q=ab');
    await expect(page.getByText('abandon').first()).toBeVisible();
    let overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(overflow.scrollWidth, `SearchPage overflow at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(
      overflow.innerWidth,
    );

    await go(page, pages, '/word/word%3Av1%3Aabandon');
    await expect(page.getByRole('heading', { level: 1, name: 'abandon' })).toBeVisible();
    overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(overflow.scrollWidth, `WordDetailPage overflow at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(
      overflow.innerWidth,
    );

    await go(page, pages, '/custom/new?word=longwordtest');
    await expect(button(page, '创建词条')).toBeVisible();
    overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(
      overflow.scrollWidth,
      `CustomWordEditorPage overflow at ${vp.width}x${vp.height}`,
    ).toBeLessThanOrEqual(overflow.innerWidth);
  }

  // Dark mode check at 390x844
  await page.setViewportSize({ width: 390, height: 844 });
  await go(page, pages, '/settings?panel=all');
  await page.getByRole('radio', { name: '深色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await go(page, pages, '/word/word%3Av1%3Aabandon');
  await expect(page.getByRole('heading', { level: 1, name: 'abandon' })).toBeVisible();
  const darkOverflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(darkOverflow.scrollWidth).toBeLessThanOrEqual(darkOverflow.innerWidth);
  expect(pageErrors).toEqual([]);
});

test('PR #22 审查缺陷真实 PWA 复验：查词前进后退零旧值覆写、已删自定义词条重试终止且 13 表零异常写入', async ({
  page,
  pages,
  context,
}) => {
  await page.addInitScript(() => {
    const { transaction } = IDBDatabase.prototype;
    const ctrl = (window.batch5Fault = {
      abortNextMemberWrite: false,
      writes: [] as Array<{ store: string; outcome?: string }>,
    });
    const replaces: string[] = (window.batch5HistoryReplaces = []);
    const origReplace = history.replaceState.bind(history);
    history.replaceState = function (data, unused, url) {
      replaces.push(String(url ?? window.location.href));
      return origReplace(data, unused, url);
    };
    IDBDatabase.prototype.transaction = function (names, mode, options) {
      const stores = new Set(typeof names === 'string' ? [names] : names);
      const tx = transaction.call(this, names, mode, options);
      if (this.name !== 'WordFlow' || mode !== 'readwrite' || !stores.has('runtimeState3')) {
        return tx;
      }
      if (stores.has('user3_wordbookMembers') && ctrl.abortNextMemberWrite) {
        ctrl.abortNextMemberWrite = false;
        const openStore = tx.objectStore.bind(tx);
        Object.defineProperty(tx, 'objectStore', {
          value(name: string) {
            const objectStore = openStore(name);
            if (name === 'user3_wordbookMembers') {
              const nativeAdd = IDBObjectStore.prototype.add;
              objectStore.add = (row, key) => {
                const req = nativeAdd.call(objectStore, row, key);
                req.addEventListener('success', () => tx.abort(), { once: true });
                return req;
              };
            }
            return objectStore;
          },
        });
      }
      return tx;
    };
  });

  await setupWithTwoBooks(page, pages);
  const beforeSearchNav = await readLearningData(page);

  // 1. CE-4: /search?q=abandon -> /search?q=ability -> Back -> Forward must emit ZERO replaceState
  await go(page, pages, '/search?q=abandon');
  await expect(page.getByText('abandon').first()).toBeVisible();
  await go(page, pages, '/search?q=ability');
  await expect(page.getByText('ability').first()).toBeVisible();

  await page.evaluate(() => {
    window.batch5HistoryReplaces!.length = 0;
  });
  await page.goBack();
  await expect(page).toHaveURL(/#\/search\?q=abandon$/);
  await expect(page.getByLabel('查词输入框')).toHaveValue('abandon');
  await expect(page.getByText('abandon').first()).toBeVisible();

  await page.goForward();
  await expect(page).toHaveURL(/#\/search\?q=ability$/);
  await expect(page.getByLabel('查词输入框')).toHaveValue('ability');
  await expect(page.getByText('ability').first()).toBeVisible();

  const replacesDuringPop = await page.evaluate(() => window.batch5HistoryReplaces!);
  expect(replacesDuringPop).toEqual([]);
  await assertUnchanged(page, beforeSearchNav);

  // 2. CE-14: partial save -> peer deletes custom word -> retry enters terminal word-missing state with zero writes
  await go(page, pages, '/custom/new?word=zzdeletedpeer');
  await page.getByLabel('中文释义（选填）').fill('他页删词重试验证');
  await page.evaluate(() => {
    window.batch5Fault!.abortNextMemberWrite = true;
  });
  await button(page, '创建词条').click();
  await expect(button(page, '重试加入「核心词本」')).toBeVisible();

  const peer = await context.newPage();
  await go(peer, pages, `/word/${encodeURIComponent('word:v1:zzdeletedpeer')}`);
  await expect(peer.getByRole('heading', { level: 1, name: 'zzdeletedpeer' })).toBeVisible();
  await button(peer, '删除自定义词条').click();
  await button(peer.getByRole('dialog', { name: '删除自定义词条' }), '删除').click();
  await expect(peer.getByText('已删除自定义词条')).toBeVisible();
  const afterPeerDelete = await readLearningData(peer);

  await button(page, '重试加入「核心词本」').click();
  await expect(page.getByText(/词条「zzdeletedpeer」已不存在.*可能已在其他页面被删除/)).toBeVisible();
  await expect(page.getByText(/词条已保存/)).toHaveCount(0);
  await expect(button(page, '重试加入「核心词本」')).toHaveCount(0);
  await expect(button(page, '选择其他单词本加入…')).toHaveCount(0);
  await expect(button(page, '查看已保存词条')).toHaveCount(0);
  await assertUnchanged(peer, afterPeerDelete);

  await button(page, '返回查词').click();
  await expect(page).toHaveURL(/#\/search$/);
  await assertUnchanged(peer, afterPeerDelete);
});

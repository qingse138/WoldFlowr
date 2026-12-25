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
    noteConflictTest?: {
      armPreWriteHold: () => void;
      release?: () => void;
      noteWriteTxs: Array<{ outcome?: 'committed' | 'aborted'; putCalls: number }>;
      resetWrites: () => void;
    };
    noteConflictBackupText?: string;
  }
}

const go = (page: Page, pages: PagesFixture, path = '/') => page.goto(`${pages.url}#${path}`);
const button = (root: Page | Locator, name: string | RegExp) =>
  root.getByRole('button', { name, exact: typeof name === 'string' });
const noteField = (root: Page | Locator) => root.getByLabel('笔记', { exact: true });

function rows<K extends keyof BackupTables>(state: State, key: K): BackupTables[K] {
  return state.stores[key] as BackupTables[K];
}

function changedTables(before: State, after: State): string[] {
  return Object.keys(before.stores)
    .filter((key) => !isDeepStrictEqual(before.stores[key], after.stores[key]))
    .sort();
}

async function assertUnchanged(page: Page, before: State) {
  const after = await readLearningData(page);
  expect(after.version).toBe(40);
  expect(Object.keys(after.stores)).toHaveLength(13);
  expect(after).toEqual(before);
}

async function installRaceHook(page: Page) {
  await page.addInitScript(() => {
    const { transaction } = IDBDatabase.prototype;
    let holdNextDetailRead = false;
    const ctrl = (window.noteConflictTest = {
      armPreWriteHold() {
        holdNextDetailRead = true;
      },
      release: undefined as (() => void) | undefined,
      noteWriteTxs: [] as Array<{ outcome?: 'committed' | 'aborted'; putCalls: number }>,
      resetWrites() {
        ctrl.noteWriteTxs.length = 0;
      },
    });

    function holdComplete(tx: IDBTransaction) {
      Object.defineProperty(tx, 'oncomplete', {
        set(handler: (e: Event) => void) {
          tx.addEventListener(
            'complete',
            (event) => {
              ctrl.release = () => {
                ctrl.release = undefined;
                handler.call(tx, event);
              };
            },
            { once: true },
          );
        },
      });
    }

    IDBDatabase.prototype.transaction = function (names, mode, options) {
      const stores = new Set(typeof names === 'string' ? [names] : names);
      const tx = transaction.call(this, names, mode, options);
      if (this.name !== 'WordFlow') return tx;

      // Pause after pre-write getWordDetails readonly tx commits & unlocks,
      // constructing a real race window before saveWordNote's readwrite transaction begins.
      if (
        holdNextDetailRead &&
        mode === 'readonly' &&
        stores.has('user4_wordNotes') &&
        stores.has('dictionary')
      ) {
        holdNextDetailRead = false;
        holdComplete(tx);
        return tx;
      }

      if (mode === 'readwrite' && stores.has('runtimeState4') && stores.has('user4_wordNotes')) {
        const record: { outcome?: 'committed' | 'aborted'; putCalls: number } = { putCalls: 0 };
        ctrl.noteWriteTxs.push(record);
        tx.addEventListener(
          'complete',
          () => {
            record.outcome = 'committed';
          },
          { once: true },
        );
        tx.addEventListener(
          'abort',
          () => {
            record.outcome = 'aborted';
          },
          { once: true },
        );
        const openStore = tx.objectStore.bind(tx);
        Object.defineProperty(tx, 'objectStore', {
          value(storeName: string) {
            const store = openStore(storeName);
            if (storeName === 'user4_wordNotes') {
              const nativePut = store.put.bind(store);
              store.put = (...args) => {
                record.putCalls += 1;
                return nativePut(...args);
              };
            }
            return store;
          },
        });
      }
      return tx;
    };
  });
}

async function setupBookWithWords(page: Page, pages: PagesFixture, words = 'abandon, ability, academic') {
  pages.dictionary = buildRealDictFixture();
  await go(page, pages, '/settings?panel=about');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();

  await go(page, pages, '/books');
  await button(page, '新建单词本').click();
  await page.getByLabel('单词本名称').fill('笔记并发验证本');
  await button(page, '创建单词本').click();
  await expect(button(page, '切换浏览单词本：笔记并发验证本')).toBeVisible();

  await button(page, '导入单词').click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill(words);
  await button(page, '开始导入').click();
  await expect(page.getByText('导入结果')).toBeVisible();
}

test('两页同时编辑已有笔记与真实竞争窗口（CE-3）：事务内 NOTE_CHANGED 阻断静默覆盖，用户主动加载最新笔记后再保存', async ({
  page: pageA,
  pages,
  context,
}) => {
  await installRaceHook(pageA);
  await setupBookWithWords(pageA, pages);

  const abandonPath = `/word/${encodeURIComponent('word:v1:abandon')}`;
  await go(pageA, pages, abandonPath);
  await expect(pageA.getByRole('heading', { level: 1, name: 'abandon' })).toBeVisible();

  // 先建立初始笔记 N0，验证仅 wordNotes 变化
  const beforeN0 = await readLearningData(pageA);
  await button(pageA, '添加笔记').click();
  await noteField(pageA).fill('初始笔记 N0');
  await pageA.getByLabel('我的例句（每行一句）').fill('Initial example N0.');
  await button(pageA, '保存笔记').click();
  await expect(button(pageA, '删除笔记')).toBeVisible();
  const afterN0 = await readLearningData(pageA);
  expect(changedTables(beforeN0, afterN0)).toEqual(['wordNotes']);
  expect(afterN0.generation).toBe(beforeN0.generation);

  // 打开第二页 pageB 加载同一单词笔记 N0
  const pageB = await context.newPage();
  await go(pageB, pages, abandonPath);
  await expect(pageB.getByText('初始笔记 N0')).toBeVisible();

  // 场景 1：真实竞争窗口（CE-3）—— pageA 写前核验读取 N0 完成后暂停，pageB 提交 N1，再放行 pageA 进入写事务
  await button(pageA, '编辑').click();
  await noteField(pageA).fill('页面 A 竞争窗口草稿');
  await pageA.evaluate(() => {
    window.noteConflictTest!.resetWrites();
    window.noteConflictTest!.armPreWriteHold();
  });
  await button(pageA, '保存笔记').click();
  await pageA.waitForFunction(() => typeof window.noteConflictTest?.release === 'function');

  // pageB 正常修改并保存 N1
  await button(pageB, '编辑').click();
  await noteField(pageB).fill('页面 B 抢先提交 N1');
  await pageB.getByLabel('我的例句（每行一句）').fill('Peer example N1.');
  await button(pageB, '保存笔记').click();
  await expect(button(pageB, '删除笔记')).toBeVisible();
  await expect(pageB.getByText('页面 B 抢先提交 N1')).toBeVisible();
  const afterPeerN1 = await readLearningData(pageB);
  expect(rows(afterPeerN1, 'wordNotes')).toEqual([
    expect.objectContaining({
      wordId: 'word:v1:abandon',
      text: '页面 B 抢先提交 N1',
      examples: ['Peer example N1.'],
    }),
  ]);

  // 放行 pageA：前置核验返回旧 N0 -> 真正进入 saveWordNote 写事务 -> 事务内被 NOTE_CHANGED 拒绝且 put 零次
  await pageA.evaluate(() => window.noteConflictTest!.release?.());
  await expect(button(pageA, '加载最新笔记')).toBeVisible();
  await expect(noteField(pageA)).toHaveValue('页面 A 竞争窗口草稿');

  const writeStats = await pageA.evaluate(() => window.noteConflictTest!.noteWriteTxs);
  expect(writeStats).toHaveLength(1);
  expect(writeStats[0].putCalls).toBe(0);
  expect(writeStats[0].outcome).toBe('aborted');

  // 13 张用户逻辑表与持久代次严格保持为 pageB 提交后的基线
  await assertUnchanged(pageB, afterPeerN1);

  // 场景 2：用户主动点击「加载最新笔记」并重新编辑保存 N2
  await button(pageA, '加载最新笔记').click();
  await expect(noteField(pageA)).toHaveValue('页面 B 抢先提交 N1');
  await expect(pageA.getByLabel('我的例句（每行一句）')).toHaveValue('Peer example N1.');

  await noteField(pageA).fill('合并后的最终笔记 N2');
  await button(pageA, '保存笔记').click();
  await expect(button(pageA, '删除笔记')).toBeVisible();
  await expect(pageA.getByText('合并后的最终笔记 N2')).toBeVisible();

  const afterN2 = await readLearningData(pageA);
  expect(changedTables(afterPeerN1, afterN2)).toEqual(['wordNotes']);
  expect(rows(afterN2, 'wordNotes')).toEqual([
    expect.objectContaining({
      wordId: 'word:v1:abandon',
      text: '合并后的最终笔记 N2',
      examples: ['Peer example N1.'],
    }),
  ]);
  await pageB.close();
});

test('双页空笔记并发新建与一页删除另一页提交旧编辑：禁止静默覆盖和复活已删除笔记', async ({
  page: pageA,
  pages,
  context,
}) => {
  await installRaceHook(pageA);
  await setupBookWithWords(pageA, pages);

  const abilityPath = `/word/${encodeURIComponent('word:v1:ability')}`;
  await go(pageA, pages, abilityPath);
  await expect(pageA.getByRole('heading', { level: 1, name: 'ability' })).toBeVisible();

  const pageB = await context.newPage();
  await go(pageB, pages, abilityPath);
  await expect(pageB.getByRole('heading', { level: 1, name: 'ability' })).toBeVisible();

  // 1. 两页同时从空笔记开始新建（含真实竞争窗口，expected = null）
  await button(pageA, '添加笔记').click();
  await noteField(pageA).fill('页面 A 空笔记新建草稿');
  await pageA.evaluate(() => {
    window.noteConflictTest!.resetWrites();
    window.noteConflictTest!.armPreWriteHold();
  });
  await button(pageA, '保存笔记').click();
  await pageA.waitForFunction(() => typeof window.noteConflictTest?.release === 'function');

  await button(pageB, '添加笔记').click();
  await noteField(pageB).fill('页面 B 抢先新建');
  await button(pageB, '保存笔记').click();
  await expect(button(pageB, '删除笔记')).toBeVisible();
  await expect(pageB.getByText('页面 B 抢先新建')).toBeVisible();
  const afterPeerCreate = await readLearningData(pageB);

  await pageA.evaluate(() => window.noteConflictTest!.release?.());
  await expect(pageA.getByText(/已在其他页面新建笔记/)).toBeVisible();
  await expect(button(pageA, '加载最新笔记')).toBeVisible();
  await expect(noteField(pageA)).toHaveValue('页面 A 空笔记新建草稿');
  await assertUnchanged(pageB, afterPeerCreate);

  const createWrites = await pageA.evaluate(() => window.noteConflictTest!.noteWriteTxs);
  expect(createWrites).toHaveLength(1);
  expect(createWrites[0].putCalls).toBe(0);

  // 2. 加载最新笔记后，一页删除，另一页在竞争窗口提交旧编辑 -> 必须拒绝且不得复活已删除笔记
  await button(pageA, '加载最新笔记').click();
  await expect(noteField(pageA)).toHaveValue('页面 B 抢先新建');
  await noteField(pageA).fill('页面 A 基于旧笔记再编辑');

  await pageA.evaluate(() => {
    window.noteConflictTest!.resetWrites();
    window.noteConflictTest!.armPreWriteHold();
  });
  await button(pageA, '保存笔记').click();
  await pageA.waitForFunction(() => typeof window.noteConflictTest?.release === 'function');

  await button(pageB, '删除笔记').click();
  await button(pageB.getByRole('dialog', { name: '删除笔记' }), '删除').click();
  await expect(pageB.getByText('还没有笔记，可以记录助记法或自己的例句。')).toBeVisible();
  const afterPeerDelete = await readLearningData(pageB);
  expect(rows(afterPeerDelete, 'wordNotes')).toEqual([]);

  await pageA.evaluate(() => window.noteConflictTest!.release?.());
  await expect(pageA.getByText(/笔记已在其他页面被删除/)).toBeVisible();
  await expect(button(pageA, '加载最新笔记')).toBeVisible();
  await expect(noteField(pageA)).toHaveValue('页面 A 基于旧笔记再编辑');
  await assertUnchanged(pageB, afterPeerDelete);

  // 用户主动加载最新空状态并重新新建成功
  await button(pageA, '加载最新笔记').click();
  await expect(noteField(pageA)).toHaveValue('');
  await noteField(pageA).fill('确认删除后的全新笔记');
  await button(pageA, '保存笔记').click();
  await expect(button(pageA, '删除笔记')).toBeVisible();
  await expect(pageA.getByText('确认删除后的全新笔记')).toBeVisible();
  const afterRecreate = await readLearningData(pageA);
  expect(changedTables(afterPeerDelete, afterRecreate)).toEqual(['wordNotes']);
  await pageB.close();
});

test('无广播完整恢复后旧页面提交拒绝，以及背诵 QuickNoteSheet 与词条详情跨入口一致性与冲突保护', async ({
  page: pageA,
  pages,
  context,
}) => {
  // 抑制 pageA 的 BroadcastChannel 以构造无广播恢复边界
  await pageA.addInitScript(() => {
    class SilentBroadcastChannel {
      name: string;
      onmessage: ((event: MessageEvent) => void) | null = null;
      constructor(name: string) {
        this.name = name;
      }
      postMessage() {}
      close() {}
      addEventListener() {}
      removeEventListener() {}
      dispatchEvent() {
        return false;
      }
    }
    Object.defineProperty(window, 'BroadcastChannel', {
      configurable: true,
      writable: true,
      value: SilentBroadcastChannel,
    });
  });
  await installRaceHook(pageA);
  await setupBookWithWords(pageA, pages, 'abandon, ability');

  // 1. 背诵 QuickNoteSheet 与 WordDetailPage 跨页冲突 + 跨入口一致
  await go(pageA, pages, '/');
  await button(pageA, '开始背词').click();
  await expect(pageA.getByRole('heading', { name: 'abandon' })).toBeVisible();
  await button(pageA, '显示释义').click();

  await button(pageA, '添加笔记').click();
  const sheet = pageA.getByRole('dialog', { name: /我的笔记/ });
  await expect(sheet).toBeVisible();
  await noteField(sheet).fill('背诵页快捷草稿');

  const pageB = await context.newPage();
  await pageB.addInitScript(() => {
    const createObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob | MediaSource) => {
      if (blob instanceof Blob) {
        void blob.text().then((text) => {
          if (text.includes('"format":"wordflow-backup"')) {
            window.noteConflictBackupText = text;
          }
        });
      }
      return createObjectURL(blob);
    };
  });

  // pageB 在词条详情先保存笔记
  await go(pageB, pages, `/word/${encodeURIComponent('word:v1:abandon')}`);
  await button(pageB, '添加笔记').click();
  await noteField(pageB).fill('详情页先保存笔记');
  await button(pageB, '保存笔记').click();
  await expect(button(pageB, '删除笔记')).toBeVisible();
  await expect(pageB.getByText('详情页先保存笔记')).toBeVisible();
  const afterDetailSave = await readLearningData(pageB);

  // pageA 的 QuickNoteSheet 提交 -> 拒绝覆盖、保留草稿、加载最新后保存
  await button(sheet, '保存笔记').click();
  await expect(button(sheet, '加载最新笔记')).toBeVisible();
  await expect(noteField(sheet)).toHaveValue('背诵页快捷草稿');
  await assertUnchanged(pageB, afterDetailSave);

  await button(sheet, '加载最新笔记').click();
  await expect(noteField(sheet)).toHaveValue('详情页先保存笔记');
  await noteField(sheet).fill('跨入口统一笔记');
  await button(sheet, '保存笔记').click();
  await expect(sheet).toHaveCount(0);
  await expect(pageA.getByText('跨入口统一笔记')).toBeVisible();

  const afterQuickSave = await readLearningData(pageA);
  expect(changedTables(afterDetailSave, afterQuickSave)).toEqual(['wordNotes']);

  // 验证背诵页内「查看完整词条与历史」弹层与独立详情页数据完全一致
  await button(pageA, '查看完整词条与历史').click();
  const detailSheet = pageA.getByRole('dialog', { name: /词条详情 · abandon/ });
  await expect(detailSheet.getByText('跨入口统一笔记')).toBeVisible();
  await button(detailSheet, '关闭').click();
  await expect(detailSheet).toHaveCount(0);

  // 2. 无广播完整恢复后旧页面提交必须因旧代次被拒绝
  await go(pageB, pages, '/settings?panel=backup');
  await button(pageB, '完整备份').click();
  await button(pageB, '保存备份文件').click();
  await expect(button(pageB, '我已保存完整备份')).toBeVisible();
  await pageB.waitForFunction(() => Boolean(window.noteConflictBackupText));
  const backupText = await pageB.evaluate(() => window.noteConflictBackupText!);

  // pageA 打开详情页准备编辑（仍持有旧代次 0）
  await go(pageA, pages, `/word/${encodeURIComponent('word:v1:abandon')}`);
  await expect(pageA.getByText('跨入口统一笔记')).toBeVisible();
  await button(pageA, '编辑').click();
  await noteField(pageA).fill('旧代次越权提交尝试');

  // pageB 执行真实完整恢复（推进代次至 1，无广播通知 pageA）
  await pageB.getByLabel('备份文件').setInputFiles({
    name: 'note-conflict-restore.json',
    mimeType: 'application/json',
    buffer: Buffer.from(backupText),
  });
  await button(pageB, '生成恢复前保护备份').click();
  await button(pageB, '保存备份文件').click();
  await button(pageB, '我已保存保护备份').click();
  await button(pageB, '确认替换并恢复').click();
  await expect(pageB.getByText('已恢复备份，学习数据已重新加载。')).toBeVisible();
  const afterRestore = await readLearningData(pageB);
  expect(afterRestore.generation).toBe(1);

  // pageA 提交旧代次草稿 -> 必须被代次校验拦截并锁定旧页面，13 表与代次严格不变
  await button(pageA, '保存笔记').click();
  await expect(pageA.getByText(/数据已恢复，旧操作未执行/)).toBeVisible();
  await expect(noteField(pageA)).toBeDisabled();
  await expect(button(pageA, '加载最新笔记')).toHaveCount(0);
  await assertUnchanged(pageB, afterRestore);

  await pageB.close();
});

import { expect, type Page, type TestInfo } from '@playwright/test';
import { buildRealDictFixture } from './dict-fixture';
import { test, type PagesFixture } from './pwa-server';
import { applyUpdate, checkUpdate, readLearningData, software } from './pwa-ui';

test.use({ actionTimeout: 15_000 });

type Snapshot = Awaited<ReturnType<typeof readLearningData>>;
type Store = 'customWords' | 'wordbookMembers';
type Fault = 'hold-commit' | 'abort-write' | 'fail-refresh';
type Write = { store: Store; outcome?: 'committed' | 'aborted' };

declare global {
  interface Window {
    customWordTest: {
      arm: (store: Store | 'lookup', fault: Fault) => void;
      writes: Write[];
      release?: () => void;
      refreshFailures: number;
    };
    sharedTestBackup: string;
  }
}

const target = '原始目标本';
const fallback = '其他词本';
const word = 'zzprobeqf';
const translation = '定向验收释义';
const wordId = (spelling: string) => `word:v1:${spelling}`;
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const go = (page: Page, pages: PagesFixture, path: string) => page.goto(`${pages.url}#/${path}`);
const create = (page: Page) => button(page, '创建词条');
const viewSaved = (page: Page) => button(page, '查看已保存词条');
const stale = (page: Page) => page.getByText(/数据已恢复，旧操作未执行/);

async function installWriteControl(page: Page) {
  await page.addInitScript(() => {
    const { transaction } = IDBDatabase.prototype;
    let next: { store: Store | 'lookup'; fault: Fault } | undefined;
    let failRefresh = false;
    const control = window.customWordTest = {
      arm(store: Store | 'lookup', fault: Fault) { next = { store, fault }; },
      writes: [] as Write[],
      refreshFailures: 0,
      release: undefined as (() => void) | undefined,
    };

    function holdComplete(tx: IDBTransaction) {
      // Let IndexedDB commit and unlock, then delay Dexie's completion notification.
      Object.defineProperty(tx, 'oncomplete', { set(handler: (e: Event) => void) {
        tx.addEventListener('complete', event => {
          control.release = () => {
            control.release = undefined;
            handler.call(tx, event);
          };
        }, { once: true });
      } });
    }

    IDBDatabase.prototype.transaction = function (names, mode, options) {
      const stores = new Set(typeof names === 'string' ? [names] : names);
      if (this.name === 'WordFlow' && failRefresh && mode === 'readonly' &&
          stores.size === 1 && stores.has('user3_wordbooks')) {
        failRefresh = false;
        control.refreshFailures++;
        throw new DOMException('Injected post-commit wordbook refresh failure', 'UnknownError');
      }
      const tx = transaction.call(this, names, mode, options);
      if (this.name === 'WordFlow' && mode === 'readonly' && next?.store === 'lookup' &&
          stores.has('dictionaryImports') && stores.has('user3_learningSessions')) {
        next = undefined;
        holdComplete(tx);
      }
      if (this.name !== 'WordFlow' || mode !== 'readwrite' || !stores.has('runtimeState3')) return tx;
      const store: Store | undefined = stores.has('user3_wordbookMembers') ? 'wordbookMembers'
        : stores.has('user3_customWords') ? 'customWords' : undefined;
      if (!store) return tx;

      const write: Write = { store };
      control.writes.push(write);
      const fault = next?.store === store ? next.fault : undefined;
      if (fault) next = undefined;
      tx.addEventListener('abort', () => { write.outcome = 'aborted'; }, { once: true });
      tx.addEventListener('complete', () => {
        write.outcome = 'committed';
        if (fault === 'fail-refresh') failRefresh = true;
      }, { once: true });
      if (fault === 'hold-commit') holdComplete(tx);
      if (fault === 'abort-write') {
        const openStore = tx.objectStore.bind(tx);
        Object.defineProperty(tx, 'objectStore', { value(name: string) {
          const objectStore = openStore(name);
          if (name === `user3_${store}`) {
            const method = store === 'customWords' ? 'put' : 'add';
            const writeRow = IDBObjectStore.prototype[method];
            objectStore[method] = (row, key) => {
              const result = writeRow.call(objectStore, row, key);
              result.addEventListener('success', () => tx.abort(), { once: true });
              return result;
            };
          }
          return objectStore;
        } });
      }
      return tx;
    };
  });
}

const arm = (page: Page, store: Store | 'lookup', fault: Fault) =>
  page.evaluate(({ store, fault }) => window.customWordTest.arm(store, fault), { store, fault });
const writes = (page: Page) => page.evaluate(() => window.customWordTest.writes);
const waitHeld = (page: Page) => expect.poll(() => page.evaluate(() => Boolean(window.customWordTest.release))).toBe(true);
const release = (page: Page) => page.evaluate(async () => {
  if (!window.customWordTest.release) throw new Error('No committed transaction is held');
  window.customWordTest.release();
  await new Promise<void>(resolve => setTimeout(resolve, 0));
});

async function newBook(page: Page, pages: PagesFixture, name: string) {
  await go(page, pages, 'books');
  await page.getByLabel('新建单词本', { exact: true }).click();
  await page.getByLabel('单词本名称').fill(name);
  await button(page, '创建单词本').click();
  await expect(button(page, new RegExp(`^${name}`))).toBeVisible();
}

async function editor(page: Page, pages: PagesFixture, spelling = word, join = true) {
  await go(page, pages, `custom/new?word=${spelling}`);
  await page.getByLabel('单词', { exact: true }).fill(spelling);
  await page.getByLabel('中文释义（选填）').fill(translation);
  await page.getByRole('checkbox', { name: `同时加入当前单词本「${target}」` }).setChecked(join);
  await expect(create(page)).toBeEnabled();
}

async function setup(page: Page, pages: PagesFixture) {
  pages.dictionary = buildRealDictFixture();
  await installWriteControl(page);
  await go(page, pages, 'settings?panel=about');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await newBook(page, pages, target);
  await newBook(page, pages, fallback);
  const base = await readLearningData(page);
  const books = base.stores.wordbooks as Array<{ name: string; id: string }>;
  return { original: books.find(book => book.name === target)!.id, other: books.find(book => book.name === fallback)!.id };
}

function withCustom(before: Snapshot, spelling = word, meaning = translation, book?: string): Snapshot {
  const entry = { id: wordId(spelling), word: spelling, normalizedWord: spelling.toLowerCase(), translation: meaning,
    definition: '', phonetic: '', partOfSpeech: '' };
  const customWords = [...before.stores.customWords, entry].sort((a, b) => {
    const left = (a as typeof entry).id;
    const right = (b as typeof entry).id;
    return left < right ? -1 : Number(left > right);
  });
  const wordbookMembers = book ? [...before.stores.wordbookMembers, { wordbookId: book, wordId: entry.id, position: 0 }]
    : before.stores.wordbookMembers;
  return { ...before, stores: { ...before.stores, customWords, wordbookMembers } };
}

function expectSnapshot(actual: Snapshot, expected: Snapshot) {
  expect(actual.version).toBe(30);
  expect(Object.keys(actual.stores)).toHaveLength(13);
  expect(actual).toEqual(expected);
}

const evidence = (testInfo: TestInfo, snapshots: Record<string, Snapshot>) =>
  testInfo.attach('13-tables-and-generation', { contentType: 'application/json', body: JSON.stringify(snapshots, null, 2) });

test('自定义词条正常保存，可选加入原词本，保留既有词条编辑与大小写冲突流程', async ({ page, pages }) => {
  const { original } = await setup(page, pages);
  await editor(page, pages);
  const before = await readLearningData(page);
  await create(page).click();
  await expect(page.getByRole('heading', { name: word, exact: true })).toBeVisible();
  const withMember = withCustom(before, word, translation, original);
  expectSnapshot(await readLearningData(page), withMember);

  await go(page, pages, `custom/${encodeURIComponent(wordId(word))}/edit`);
  await expect(page.getByLabel('单词', { exact: true })).toHaveAttribute('readonly', '');
  await page.getByLabel('中文释义（选填）').fill('修改后释义');
  await button(page, '保存修改').click();
  await expect(page.getByRole('heading', { name: word, exact: true })).toBeVisible();
  const edited = withCustom({ ...withMember, stores: { ...withMember.stores, customWords: [] } }, word, '修改后释义');
  expectSnapshot(await readLearningData(page), edited);

  await editor(page, pages, word, false);
  await create(page).click();
  await expect(page.getByText(`自定义词条「${word}」已存在。`)).toBeVisible();
  await expect(button(page, '前往编辑')).toBeVisible();
  expectSnapshot(await readLearningData(page), edited);

  await editor(page, pages, 'Abc', false);
  await create(page).click();
  await expect(page.getByText('词典已收录「ABC」。')).toBeVisible();
  await button(page, '继续创建「Abc」').click();
  await expect(page.getByRole('heading', { name: 'Abc', exact: true })).toBeVisible();
  const second = withCustom(edited, 'Abc');
  expectSnapshot(await readLearningData(page), second);
  await editor(page, pages, 'abc', false);
  await create(page).click();
  await expect(page.getByText('已存在多个大小写不同的词条：')).toBeVisible();
  for (const candidate of ['ABC', 'Abc']) await expect(button(page, `查看 ${candidate}`)).toBeVisible();
  expectSnapshot(await readLearningData(page), second);
});

test('另页删掉目标词本后只创建一次，可查看已保存词条并明确选择其他本', async ({ page, pages, context }, testInfo) => {
  const { original, other } = await setup(page, pages);
  await editor(page, pages);
  const peer = await context.newPage();
  await go(peer, pages, `books/${original}`);
  await button(peer, '单词本更多操作').click();
  await button(peer, '删除单词本').click();
  await peer.getByRole('dialog').getByRole('button', { name: '删除单词本', exact: true }).click();
  await expect(peer).toHaveURL(`${pages.url}#/books`);
  const before = await readLearningData(peer);
  await create(page).evaluate((element: HTMLButtonElement) => {
    element.addEventListener('click', () => element.click(), { once: true });
  });
  await create(page).click();
  await expect(page.getByText(`词条已保存。加入「${target}」失败。找不到该单词本，可能已被删除`)).toBeVisible();
  await expect(create(page)).toHaveCount(0);
  const partial = await readLearningData(peer);
  expectSnapshot(partial, withCustom(before));
  expect(await writes(page)).toEqual([
    { store: 'customWords', outcome: 'committed' }, { store: 'wordbookMembers', outcome: 'aborted' },
  ]);
  await viewSaved(page).click();
  await expect(page.getByRole('heading', { name: word, exact: true })).toBeVisible();
  expectSnapshot(await readLearningData(page), partial);
  await button(page, /^加入(其他)?单词本…$/).click();
  await page.getByRole('option', { name: new RegExp(`^${fallback}`) }).click();
  const joined = await readLearningData(peer);
  expectSnapshot(joined, withCustom(before, word, translation, other));
  await evidence(testInfo, { before, partial, joined });
});

for (const store of ['customWords', 'wordbookMembers'] as const) {
  test(`原生事务在写入已成功后中止，仅保留此前成功提交的数据（${store}）`, async ({ page, pages }, testInfo) => {
    await setup(page, pages);
    await editor(page, pages);
    const before = await readLearningData(page);
    await arm(page, store, 'abort-write');
    await create(page).click();
    if (store === 'customWords') {
      await expect(page.getByRole('alert').filter({ hasText: '操作失败，请稍后重试' })).toBeVisible();
      await expect(create(page)).toBeEnabled();
      await expect(viewSaved(page)).toHaveCount(0);
      expect(await writes(page)).toEqual([{ store, outcome: 'aborted' }]);
    } else {
      await expect(page.getByText(new RegExp(`词条已保存。加入「${target}」失败`))).toBeVisible();
      await expect(viewSaved(page)).toBeEnabled();
      await expect(create(page)).toHaveCount(0);
      expect(await writes(page)).toEqual([{ store: 'customWords', outcome: 'committed' }, { store, outcome: 'aborted' }]);
    }
    const after = await readLearningData(page);
    expectSnapshot(after, store === 'customWords' ? before : withCustom(before));
    await evidence(testInfo, { before, after });
  });
}

test('成员提交后词本刷新失败，明确显示已经加入且不重复写入', async ({ page, pages }, testInfo) => {
  const { original } = await setup(page, pages);
  await editor(page, pages);
  const before = await readLearningData(page);
  await arm(page, 'wordbookMembers', 'fail-refresh');
  await create(page).click();
  await expect(page.getByText(new RegExp(`词条已保存并加入「${target}」。词本列表刷新失败`))).toBeVisible();
  expect(await page.evaluate(() => window.customWordTest.refreshFailures)).toBe(1);
  await expect(create(page)).toHaveCount(0);
  await viewSaved(page).click();
  await expect(page.getByRole('heading', { name: word, exact: true })).toBeVisible();
  const after = await readLearningData(page);
  expectSnapshot(after, withCustom(before, word, translation, original));
  await evidence(testInfo, { before, after });
});

test('保存过程中另页切本，加入目标仍绑定原词本', async ({ page, pages, context }, testInfo) => {
  const { original, other } = await setup(page, pages);
  await editor(page, pages);
  const peer = await context.newPage();
  await go(peer, pages, 'spelling');
  const before = await readLearningData(peer);
  await arm(page, 'customWords', 'hold-commit');
  await create(page).click();
  await waitHeld(page);
  await button(peer, '切换词本').click();
  await peer.getByRole('option', { name: new RegExp(`^${fallback}`) }).click();
  await expect(peer.getByText(`当前词本：${fallback}`)).toBeVisible();
  const switched = await readLearningData(peer);
  const expected = withCustom(before);
  expectSnapshot(switched, { ...expected, stores: { ...expected.stores,
    settings: expected.stores.settings.map(row => ({ ...(row as object), activeWordbookId: other })),
  } });
  await release(page);
  await expect(page.getByRole('heading', { name: word, exact: true })).toBeVisible();
  const after = await readLearningData(peer);
  expectSnapshot(after, { ...switched, stores: { ...switched.stores,
    wordbookMembers: [{ wordbookId: original, wordId: wordId(word), position: 0 }],
  } });
  await evidence(testInfo, { before, switched, after });
});

test('离页后的迟到成员提交继续阻止软件更新，结果不会导航回旧词条', async ({ page, pages }) => {
  const { original } = await setup(page, pages);
  pages.release = 'pwa-new';
  await go(page, pages, 'settings?panel=about');
  await checkUpdate(page).click();
  await expect(applyUpdate(page)).toBeEnabled();
  await editor(page, pages);
  const before = await readLearningData(page);
  await arm(page, 'wordbookMembers', 'hold-commit');
  await create(page).click();
  await waitHeld(page);
  await go(page, pages, 'settings?panel=about');
  await expect(applyUpdate(page)).toBeDisabled();
  await release(page);
  await expect(applyUpdate(page)).toBeEnabled();
  await expect(page).toHaveURL(`${pages.url}#/settings?panel=about`);
  await expect(page.getByText('已创建自定义词条', { exact: true })).toHaveCount(0);
  expectSnapshot(await readLearningData(page), withCustom(before, word, translation, original));
});

async function openRestorePage(page: Page, pages: PagesFixture, broadcast: boolean) {
  await page.addInitScript(disableBroadcast => {
    if (disableBroadcast) {
      const post = BroadcastChannel.prototype.postMessage;
      BroadcastChannel.prototype.postMessage = function (value) {
        if (this.name !== 'wordflow:data-restore') post.call(this, value);
      };
    }
    Object.defineProperties(navigator, {
      canShare: { value: () => true },
      share: { value: async ({ files }: { files: File[] }) => { window.sharedTestBackup = await files[0].text(); } },
    });
  }, !broadcast);
  await go(page, pages, 'settings?panel=backup');
  await button(page, '完整备份').click();
  await button(page, '保存备份文件').click();
  await expect(button(page, '我已保存完整备份')).toBeVisible();
  return page.evaluate(() => window.sharedTestBackup);
}

async function restore(page: Page, file: string) {
  await page.getByLabel('备份文件').setInputFiles({
    name: 'wordflow-before-custom-word.json', mimeType: 'application/json', buffer: Buffer.from(file),
  });
  await button(page, '生成恢复前保护备份').click();
  await button(page, '保存备份文件').click();
  await button(page, '我已保存保护备份').click();
  await button(page, '确认替换并恢复').click();
  await expect(page.getByText('已恢复备份，学习数据已重新加载。')).toBeVisible();
}

for (const broadcast of [true, false]) {
  for (const phase of ['before-save', 'customWords', 'wordbookMembers'] as const) {
    test(`完整恢复后的旧词条操作不写入或导航（${phase}，${broadcast ? '有' : '无'}广播）`, async ({ page, pages, context }, testInfo) => {
      const { original } = await setup(page, pages);
      const peer = await context.newPage();
      const file = await openRestorePage(peer, pages, broadcast);
      const before = await readLearningData(peer);
      await editor(page, pages);
      await arm(page, phase === 'before-save' ? 'lookup' : phase, 'hold-commit');
      await create(page).click();
      await waitHeld(page);
      const beforeRestore = await readLearningData(peer);
      expectSnapshot(beforeRestore, phase === 'before-save' ? before :
        withCustom(before, word, translation, phase === 'wordbookMembers' ? original : undefined));
      await restore(peer, file);
      const restored = await readLearningData(peer);
      expectSnapshot(restored, { ...before, generation: 1 });
      if (broadcast) {
        await expect(page.getByText('已恢复备份，学习数据已重新加载。')).toBeVisible();
        await expect(page.getByLabel('中文释义（选填）')).toHaveValue('');
      }
      await release(page);
      if (!broadcast) {
        await expect(stale(page)).toBeVisible();
        await expect(button(page, '重新打开页面')).toBeEnabled();
        await expect(create(page)).toHaveCount(0);
      }
      if (phase === 'customWords') {
        await expect.poll(() => writes(page)).toEqual([
          { store: 'customWords', outcome: 'committed' }, { store: 'wordbookMembers', outcome: 'aborted' },
        ]);
      }
      await expect(page).toHaveURL(/#\/custom\/new/);
      await expect(page.getByText(/词条已保存|已创建自定义词条/)).toHaveCount(0);
      await expect(viewSaved(page)).toHaveCount(0);
      const after = await readLearningData(page);
      expectSnapshot(after, restored);
      await evidence(testInfo, { before, beforeRestore, restored, after });
      if (phase === 'before-save' && !broadcast) {
        await button(page, '重新打开页面').click();
        await expect(page.getByRole('checkbox', { name: `同时加入当前单词本「${target}」` })).toBeChecked();
        await page.getByLabel('中文释义（选填）').fill('核对后重新创建');
        await create(page).click();
        await expect(page.getByRole('heading', { name: word, exact: true })).toBeVisible();
        expectSnapshot(await readLearningData(page), withCustom(restored, word, '核对后重新创建', original));
      }
    });
  }
}

test('无广播恢复发生在部分成功提示之后，查看链接会重新核对代次', async ({ page, pages, context }) => {
  await setup(page, pages);
  const peer = await context.newPage();
  const file = await openRestorePage(peer, pages, false);
  await editor(page, pages);
  await arm(page, 'wordbookMembers', 'abort-write');
  await create(page).click();
  await expect(viewSaved(page)).toBeEnabled();
  await restore(peer, file);
  const restored = await readLearningData(peer);
  await viewSaved(page).click();
  await expect(stale(page)).toBeVisible();
  await expect(page).toHaveURL(/#\/custom\/new/);
  await expect(viewSaved(page)).toHaveCount(0);
  expectSnapshot(await readLearningData(page), restored);
});

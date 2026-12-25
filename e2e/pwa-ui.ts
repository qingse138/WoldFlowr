import { expect, type Page } from '@playwright/test';
import { userTableNames } from '../src/db/database';
import type { SpellingTrainingOptions } from '../src/types/spelling';
import type { ConsolidationHarness } from './consolidation-harness';

declare global {
  interface Window { wordFlowConsolidationTest: ConsolidationHarness }
}

export const software = (page: Page) => page.getByRole('region', { name: '软件与离线' });
export const checkUpdate = (page: Page) => software(page).getByRole('button', { name: '检查软件更新' });
export const applyUpdate = (page: Page) => software(page).getByRole('button', { name: '立即更新' });

export async function confirmUpdate(page: Page) {
  await applyUpdate(page).click();
  await page.getByRole('dialog', { name: '确认更新 WordFlow' }).getByRole('button', { name: '已保存，更新' }).click();
}

export async function createBook(page: Page) {
  await page.getByRole('button', { name: '新建单词本' }).click();
  await page.getByLabel('单词本名称').fill('手机测试词本');
  await page.getByRole('button', { name: '创建单词本' }).click();
  await importTestWords(page);
}

export async function importTestWords(page: Page) {
  await page.getByRole('button', { name: '导入单词' }).click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill('abandon, ability');
  await page.getByRole('button', { name: '开始导入' }).click();
  await expect(page.getByText('其中 2 个匹配词典')).toBeVisible();
}

export async function rateFirstWord(page: Page, legacy = false) {
  await page.getByRole('button', { name: legacy ? '开始学习' : '开始背词', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'abandon', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^熟练/ }).click();
  await expect(page.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
}

export async function beginConsolidation(page: Page, script: string) {
  await page.addScriptTag({ content: script });
  return page.evaluate(async () => {
    const service = window.wordFlowConsolidationTest;
    const { wordbookId, studyDate, generation } = await service.getConsolidationCandidates();
    if (!wordbookId) throw new Error('Expected a current book');
    const view = await service.startConsolidationSession({ wordbookId, studyDate }, generation);
    if (view?.state !== 'ready') throw new Error('Expected a consolidation presentation');
    return view;
  });
}

export async function beginSpelling(page: Page, options: SpellingTrainingOptions) {
  return page.evaluate(async options => {
    const service = window.wordFlowSpellingTest;
    const { wordbookId, plan, generation } = await service.getSpellingCandidates(options);
    if (!wordbookId) throw new Error('Expected a current book');
    const request = { ...options, wordbookId, studyDate: plan.studyDate, requestId: service.createSpellingRequestId() };
    const view = await service.startSpellingSession(request, generation);
    if (view?.state !== 'ready') throw new Error('Expected a spelling presentation');
    return { view, request };
  }, options);
}

export async function readLearningData(page: Page, legacy = false) {
  return page.evaluate(({ names, legacy }) => new Promise<{ version: number; generation: number | null; stores: Record<string, unknown[]> }>((done, reject) => {
    const open = indexedDB.open('WordFlow');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const prefix = legacy || db.version < 20 ? '' : db.version < 30 ? 'user2_' : db.version < 40 ? 'user3_' : 'user4_';
      const runtime = db.version < 20 ? null : db.version < 30 ? 'runtimeState' : db.version < 40 ? 'runtimeState3' : 'runtimeState4';
      const stores = names.map(name => prefix + name).filter(name => db.objectStoreNames.contains(name));
      const transaction = db.transaction(runtime ? [...stores, runtime] : stores, 'readonly');
      const requests = new Map(stores.map(name => [name, transaction.objectStore(name).getAll()]));
      const generation = runtime ? transaction.objectStore(runtime).get('generation') : null;
      transaction.oncomplete = () => {
        done({ version: db.version, generation: generation?.result?.value ?? null,
          stores: Object.fromEntries(names.map(name => [name, requests.get(prefix + name)?.result ?? []])) });
        db.close();
      };
      transaction.onabort = () => {
        db.close();
        reject(transaction.error);
      };
    };
  }), { names: userTableNames, legacy });
}

export function lockStore(page: Page, name: 'wordNotes' | 'wordbooks' | 'wordbookMembers' | 'learningSessions' | 'consolidationSessions') {
  return page.evaluate((storeName) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('WordFlow');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const prefix = db.version < 20 ? '' : db.version < 30 ? 'user2_' : db.version < 40 ? 'user3_' : 'user4_';
      const name = prefix + storeName;
      const transaction = db.transaction(name, 'readwrite');
      const store = transaction.objectStore(name);
      let locked = true;
      const done = new Promise<void>((unlocked, failed) => {
        transaction.oncomplete = () => { db.close(); unlocked(); };
        transaction.onabort = () => { db.close(); failed(transaction.error); };
      });
      Object.assign(window, { releaseWordFlowTestLock: () => { locked = false; return done; } });
      void done.catch(reject);
      function keepAlive() {
        store.count().onsuccess = () => {
          resolve();
          if (locked) keepAlive();
        };
      }
      keepAlive();
    };
  }), name);
}

export function releaseStore(page: Page) {
  return page.evaluate(async () => {
    const release: unknown = Reflect.get(window, 'releaseWordFlowTestLock');
    if (typeof release !== 'function') throw new Error('Missing IndexedDB test lock');
    await release();
  });
}

export async function expandSpellingOptions(page: Page) {
  const toggle = page.getByRole('button', { name: /调整选项|收起选项/ });
  await expect(toggle).toBeVisible();
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
}

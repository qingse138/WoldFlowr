import { expect, type Page } from '@playwright/test';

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
  await page.getByRole('button', { name: '导入单词' }).click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill('abandon, ability');
  await page.getByRole('button', { name: '开始导入' }).click();
  await expect(page.getByText('其中 2 个匹配词典')).toBeVisible();
}

export async function rateFirstWord(page: Page) {
  await page.getByRole('button', { name: '开始学习' }).click();
  await expect(page.getByRole('heading', { name: 'abandon', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^熟练/ }).click();
  await expect(page.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
}

export async function readLearningData(page: Page) {
  return page.evaluate(() => new Promise<{ version: number; stores: Record<string, unknown[]> }>((done, reject) => {
    const open = indexedDB.open('WordFlow');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const names = Array.from(db.objectStoreNames).filter((name) => !name.startsWith('dictionary'));
      const transaction = db.transaction(names, 'readonly');
      const requests = names.map((name) => transaction.objectStore(name).getAll());
      transaction.oncomplete = () => {
        done({ version: db.version, stores: Object.fromEntries(names.map((name, i) => [name, requests[i].result])) });
        db.close();
      };
      transaction.onabort = () => {
        db.close();
        reject(transaction.error);
      };
    };
  }));
}

export function lockStore(page: Page, name: 'wordbooks' | 'wordbookMembers' | 'learningSessions') {
  return page.evaluate((storeName) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('WordFlow');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction(storeName, 'readwrite');
      const store = transaction.objectStore(storeName);
      let locked = true;
      Object.assign(window, { releaseWordFlowTestLock: () => { locked = false; } });
      transaction.oncomplete = () => db.close();
      transaction.onabort = () => {
        db.close();
        reject(transaction.error);
      };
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
  return page.evaluate(() => {
    const release: unknown = Reflect.get(window, 'releaseWordFlowTestLock');
    if (typeof release !== 'function') throw new Error('Missing IndexedDB test lock');
    release();
  });
}

import { expect, type Page } from '@playwright/test';
import { readShellStatus } from '../src/pwa/protocol';
import { buildRealDictFixture } from './dict-fixture';
import { test } from './pwa-server';

const software = (page: Page) => page.getByRole('region', { name: '软件与离线' });
const checkUpdate = (page: Page) => software(page).getByRole('button', { name: '检查软件更新' });
const applyUpdate = (page: Page) => software(page).getByRole('button', { name: '立即更新' });

async function confirmUpdate(page: Page) {
  await applyUpdate(page).click();
  await page.getByRole('dialog', { name: '确认更新 WordFlow' }).getByRole('button', { name: '已保存，更新' }).click();
}

async function createBook(page: Page) {
  await page.getByRole('button', { name: '新建单词本' }).click();
  await page.getByLabel('单词本名称').fill('手机测试词本');
  await page.getByRole('button', { name: '创建单词本' }).click();
  await page.getByRole('button', { name: '导入单词' }).click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill('abandon, ability');
  await page.getByRole('button', { name: '开始导入' }).click();
  await expect(page.getByText('其中 2 个匹配词典')).toBeVisible();
}

async function rateFirstWord(page: Page) {
  await page.getByRole('button', { name: '开始学习' }).click();
  await expect(page.getByRole('heading', { name: 'abandon', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: /^熟练/ }).click();
  await expect(page.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
}

async function readLearningData(page: Page) {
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

test('仓库子路径、真实词典与离线重启后继续写入', async ({ pages, page, context, request, browserName }) => {
  // The full dictionary runs in Chromium. WebKit repeats the same flow with real ECDICT excerpts.
  if (browserName === 'webkit') pages.dictionary = buildRealDictFixture();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(pages.url + '#/settings');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible({ timeout: 60_000 });
  expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toBe(pages.url + 'sw.js');
  expect(await page.evaluate(async () => (await navigator.serviceWorker.ready).scope)).toBe(pages.url);
  const manifestHref = await page.locator('link[rel=manifest]').getAttribute('href');
  expect(manifestHref).toBe('/WoldFlowr/manifest.webmanifest');
  const manifest = await (await request.get(new URL(manifestHref!, pages.url).href)).json();
  expect(manifest).toMatchObject({
    name: 'WordFlow', scope: '/WoldFlowr/', id: '/WoldFlowr/', start_url: '/WoldFlowr/', display: 'standalone',
  });
  const appleIcon = await page.locator('link[rel=apple-touch-icon]').getAttribute('href');
  expect(appleIcon).toBe('/WoldFlowr/icons/apple-touch-icon.png');
  for (const [url, size] of [
    [new URL(appleIcon!, pages.url).href, 180],
    ...manifest.icons.map((icon: { src: string; sizes: string }) =>
      [new URL(icon.src, pages.url).href, Number(icon.sizes.split('x')[0])]),
  ] as [string, number][]) {
    const response = await request.get(url);
    expect(response.ok()).toBe(true);
    const png = await response.body();
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size]);
  }
  const cachePaths = await page.evaluate(async () => {
    const paths = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      paths.push(...(await cache.keys()).map((key) => new URL(key.url).pathname));
    }
    return paths.sort();
  });
  expect(cachePaths).toContain('/WoldFlowr/index.html');
  expect(cachePaths).toContain('/WoldFlowr/manifest.webmanifest');
  expect(cachePaths.some((path) => /\/assets\/.*\.css$/.test(path))).toBe(true);
  expect(cachePaths.some((path) => /\/assets\/.*\.js$/.test(path))).toBe(true);
  expect(cachePaths.filter((path) => path.includes('/dict/'))).toEqual([]);
  expect(pages.requests).toContain('/WoldFlowr/dict/manifest.json');
  expect(new Set(pages.requests.filter((path) => path.startsWith('/WoldFlowr/dict/shard-'))).size)
    .toBe(pages.dictionary?.shards.size ?? 8);
  expect(pages.requests.filter((path) => /\/(assets|icons|dict)\//.test(path)).every((path) => path.startsWith('/WoldFlowr/'))).toBe(true);
  expect(errors).toEqual([]);

  await page.close();
  await context.setOffline(true);
  const offline = await context.newPage();
  await offline.goto(pages.url + '#/search');
  await offline.getByLabel('查词输入框').fill('abandon');
  await offline.getByRole('button', { name: /abandon/ }).first().click();
  await expect(offline.getByRole('heading', { name: 'abandon', exact: true })).toBeVisible();
  await offline.reload();
  await expect(offline.getByRole('heading', { name: 'abandon', exact: true })).toBeVisible();
  await offline.goto(pages.url + '#/');
  await createBook(offline);
  await offline.goto(pages.url + '#/');
  await rateFirstWord(offline);
  const study = offline.url();
  await offline.close();
  const reopened = await context.newPage();
  await reopened.goto(study);
  await expect(reopened.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
  const { stores } = await readLearningData(reopened);
  expect(stores.recallReviews).toMatchObject([{ wordId: 'word:v1:abandon', rating: 'Easy' }]);
  expect(stores.wordbookMembers).toHaveLength(2);
  expect(stores.learningSessions).toHaveLength(1);
  await reopened.goto(pages.url + '#/settings');
  await expect(software(reopened).getByText('可完整离线使用')).toBeVisible();
});

test('应用已缓存但词典未完成时提示联网并续传', async ({ pages, page, context }) => {
  pages.dictionary = buildRealDictFixture();
  pages.blockedShard = 'shard-002.json';
  await page.goto(pages.url + '#/');
  await expect(page.getByText('离线词典准备失败')).toBeVisible();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText(/请联网完成首次初始化/)).toBeVisible();
  await page.goto(pages.url + '#/settings');
  await expect(software(page).getByText('可完整离线使用')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '重试导入' })).toBeEnabled();
  pages.requests.length = 0;
  pages.blockedShard = null;
  await context.setOffline(false);
  await page.getByRole('button', { name: '重试导入' }).click();
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  expect(pages.requests).toContain('/WoldFlowr/dict/shard-002.json');
  expect(pages.requests).not.toContain('/WoldFlowr/dict/shard-001.json');
});

test('候选更新可推迟，确认后只刷新确认页并保留真实学习数据', async ({ pages, page, context }) => {
  pages.dictionary = buildRealDictFixture();
  await page.clock.setFixedTime(new Date('2026-12-09T12:00:00'));
  await page.goto(pages.url + '#/settings');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(pages.url + '#/');
  await createBook(page);
  await page.goto(pages.url + '#/word/word%3Av1%3Aabandon');
  await page.getByRole('button', { name: '添加笔记' }).click();
  await page.getByRole('textbox', { name: '笔记', exact: true }).fill('跨版本保留的笔记');
  await page.getByRole('button', { name: '保存笔记' }).click();
  await expect(page.getByText('跨版本保留的笔记')).toBeVisible();
  await page.goto(pages.url + '#/');
  await page.getByRole('button', { name: '修改今日新词计划' }).click();
  await page.getByRole('spinbutton', { name: '今日新词目标', exact: true }).fill('2');
  await page.getByRole('button', { name: '保存计划' }).click();
  await rateFirstWord(page);
  const studyUrl = page.url();
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.evaluate(() => { document.body.dataset.pwaStudy = 'original'; });
  const before = await readLearningData(page);
  for (const table of ['dailyPlans', 'learningSessions', 'recallCards', 'recallReviews', 'wordNotes', 'wordbooks']) {
    expect(before.stores[table].length, table).toBeGreaterThan(0);
  }
  const settings = await context.newPage();
  await settings.goto(pages.url + '#/settings');
  await expect(software(settings).getByText('可完整离线使用')).toBeVisible();
  const oldScript = await settings.locator('script[type=module]').getAttribute('src');
  pages.release = 'pwa-new';
  await page.clock.setFixedTime(new Date('2026-12-09T12:06:00'));
  await page.bringToFront();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByText(/有新版本。完成手头操作后/)).toBeVisible();
  await expect(page.getByRole('region', { name: '词条释义' })).toBeVisible();
  await expect(page.locator('body')).toHaveAttribute('data-pwa-study', 'original');
  await expect(applyUpdate(page)).toHaveCount(0);
  await settings.bringToFront();
  await expect(software(settings).getByText('有新版本可用。')).toBeVisible();
  await software(settings).getByRole('button', { name: '稍后更新' }).click();
  await expect(software(settings).getByText(/已推迟更新/)).toBeVisible();
  await expect(software(settings).getByText(/构建 pwa-old/)).toBeVisible();
  await expect.poll(() => settings.evaluate(async () => (await navigator.serviceWorker.ready).waiting?.state)).toBe('installed');

  await confirmUpdate(settings);
  await expect(software(settings).getByText(/构建 pwa-new/)).toBeVisible({ timeout: 30_000 });
  expect(await readLearningData(settings)).toEqual(before);
  await expect(page).toHaveURL(studyUrl);
  await expect(page.locator('body')).toHaveAttribute('data-pwa-study', 'original');
  await expect(page.getByRole('region', { name: '词条释义' })).toBeVisible();
  const controllerBuild = await page.evaluate((type) => new Promise<{ build: string }>((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (event) => {
      channel.port1.close();
      resolve(event.data);
    };
    navigator.serviceWorker.controller!.postMessage({ type }, [channel.port2]);
  }), readShellStatus);
  expect(controllerBuild.build).toBe('pwa-new');
  await context.setOffline(true);
  expect(await page.evaluate(async (url) => (await fetch(url!)).ok, oldScript)).toBe(true);
  await page.getByRole('button', { name: /^熟练/ }).click();
  await expect(page.getByRole('heading', { name: '本轮学习完成' })).toBeVisible();
});

test('词典导入时更新受保护，错误分片不会切换有效版本', async ({ pages, page }) => {
  pages.dictionary = buildRealDictFixture();
  await page.goto(pages.url + '#/settings');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  const dictionary = page.getByRole('region', { name: '离线词典' });
  let releaseShard!: (body: Buffer) => void;
  const delayedShard = new Promise<Buffer>((resolve) => { releaseShard = resolve; });
  pages.dictionary = buildRealDictFixture('e2e-fixture-2');
  pages.shardOverride = { name: 'shard-002.json', body: delayedShard };
  try {
    pages.requests.length = 0;
    await dictionary.getByRole('button', { name: '检查更新' }).click();
    await expect.poll(() => pages.requests.includes('/WoldFlowr/dict/shard-002.json')).toBe(true);
    pages.release = 'pwa-new';
    await checkUpdate(page).click();
    await expect(software(page).getByText('有新版本可用。')).toBeVisible();
    await expect(applyUpdate(page)).toBeDisabled();
    await expect(software(page).getByText('可完整离线使用')).toBeVisible();
    await expect(dictionary.getByText('e2e-fixture-1', { exact: true })).toBeVisible();
  } finally {
    releaseShard(Buffer.from('invalid shard'));
    pages.shardOverride = null;
  }
  await expect(dictionary.getByText('更新检查失败（本地词典仍可正常使用）')).toBeVisible();
  await expect(dictionary.getByText('e2e-fixture-1', { exact: true })).toBeVisible();
  await expect(applyUpdate(page)).toBeEnabled();
  pages.requests.length = 0;
  await dictionary.getByRole('button', { name: '检查更新' }).click();
  await expect(dictionary.getByText('e2e-fixture-2', { exact: true })).toBeVisible();
  expect(pages.requests).not.toContain('/WoldFlowr/dict/shard-001.json');
});

test('新版资源校验失败或等待时缓存丢失，可保留旧页并重试', async ({ pages, page, context }) => {
  pages.dictionary = buildRealDictFixture();
  await page.goto(pages.url + '#/settings');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  pages.staleIndex = true;
  pages.release = 'pwa-new';
  await checkUpdate(page).click();
  await expect(software(page).getByText(/无法完成软件更新检查|新版应用资源下载或校验失败/)).toBeVisible({ timeout: 30_000 });
  await expect(software(page).getByText(/构建 pwa-old/)).toBeVisible();
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await expect(applyUpdate(page)).toHaveCount(0);
  pages.staleIndex = false;
  await checkUpdate(page).click();
  await expect(applyUpdate(page)).toBeEnabled();

  await page.evaluate(async () => {
    const shells = (await caches.keys()).filter((name) => name.startsWith('wordflow-shell:'));
    if (shells.length !== 2) throw new Error('Expected current and pending shell caches');
    await caches.delete(shells[1]);
  });
  await context.setOffline(true);
  await confirmUpdate(page);
  await expect(software(page).getByText(/未能启用新版/)).toBeVisible();
  await expect(software(page).getByText(/构建 pwa-old/)).toBeVisible();
  await context.setOffline(false);
  await expect(applyUpdate(page)).toBeEnabled();
  await confirmUpdate(page);
  await expect(software(page).getByText(/构建 pwa-new/)).toBeVisible({ timeout: 30_000 });
});

test('375px 和 390px 的浅色与深色更新界面', async ({ pages, page }) => {
  pages.dictionary = buildRealDictFixture();
  await page.goto(pages.url + '#/settings');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  pages.release = 'pwa-new';
  await checkUpdate(page).click();
  await expect(applyUpdate(page)).toBeEnabled();
  for (const width of [375, 390]) {
    await page.setViewportSize({ width, height: 812 });
    for (const [label, theme] of [['浅色', 'light'], ['深色', 'dark']]) {
      await page.getByRole('radio', { name: label }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await applyUpdate(page).click();
      const dialog = page.getByRole('dialog', { name: '确认更新 WordFlow' });
      await expect(dialog).toBeVisible();
      const dialogBox = await dialog.boundingBox();
      expect(dialogBox!.x).toBeGreaterThanOrEqual(0);
      expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(width);
      await dialog.getByRole('button', { name: '返回' }).click();
      const metrics = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
      expect(metrics[0]).toBeLessThanOrEqual(metrics[1]);
      expect((await applyUpdate(page).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
  }
});

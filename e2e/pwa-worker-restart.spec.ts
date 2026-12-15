import { createHash } from 'node:crypto';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { legacyBuild, legacyCacheHash, legacyFiles } from '../src/pwa/legacy-shell';
import { readShellStatus, type ShellStatus } from '../src/pwa/protocol';
import { buildRealDictFixture } from './dict-fixture';
import { legacyDist, test, type PagesFixture } from './pwa-server';
import { applyUpdate, checkUpdate, createBook, rateFirstWord, readLearningData, software } from './pwa-ui';

async function openShell(page: Page, pages: PagesFixture) {
  pages.dictionary = buildRealDictFixture();
  await page.goto(pages.url + '#/settings?panel=about');
  await expect(software(page).getByText('可完整离线使用', { exact: true })).toBeVisible();
}

async function outsidePage(context: BrowserContext, pages: PagesFixture) {
  const outside = await context.newPage();
  await outside.goto(new URL('/outside', pages.url).href);
  return outside;
}

function shellStatus(
  page: Page,
  pages: PagesFixture,
  { repair = false, stage = 'active' }: { repair?: boolean; stage?: 'active' | 'waiting' } = {},
) {
  return page.evaluate(async ({ scope, type, repair, stage }) => {
    const reg = await navigator.serviceWorker.getRegistration(scope);
    const worker = stage === 'waiting' ? reg?.waiting : reg?.waiting ? null : reg?.active;
    if (!worker || worker.state !== (stage === 'waiting' ? 'installed' : 'activated')) return null;
    return await new Promise<ShellStatus | null>((resolve) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => { channel.port1.close(); resolve(null); }, 3_000);
      channel.port1.onmessage = ({ data }) => {
        clearTimeout(timer);
        channel.port1.close();
        resolve(data);
      };
      worker.postMessage({ type, repair }, [channel.port2]);
    });
  }, { scope: pages.url, type: readShellStatus, repair, stage });
}

function shellCaches(page: Page, pages: PagesFixture) {
  return page.evaluate(async (prefix) => (await caches.keys()).filter((name) => name.startsWith(prefix)),
    `wordflow-shell:${pages.url}:`);
}

async function installWaiting(page: Page, pages: PagesFixture, release: PagesFixture['release']) {
  const before = await shellCaches(page, pages);
  pages.release = release;
  await checkUpdate(page).click();
  // During supersession the old waiting worker can still be installed.
  await expect.poll(() => shellStatus(page, pages, { stage: 'waiting' })).toMatchObject({
    targetBuild: release === 'pwa-branded' ? 'pwa-new' : release,
    targetReady: true,
  });
  await expect(applyUpdate(page)).toBeEnabled();
  const cache = (await shellCaches(page, pages)).find((name) => !before.includes(name));
  if (!cache) throw new Error(`No staged cache for ${release}`);
  return cache;
}

async function readManifest(page: Page) {
  return page.evaluate(async () => {
    try {
      const response = await fetch('manifest.webmanifest', { cache: 'no-store' });
      const manifest = await response.json();
      return manifest.short_name as string;
    } catch {
      return 'blocked';
    }
  });
}

async function stopAndReadManifest(page: Page, pages: PagesFixture) {
  const session = await page.context().newCDPSession(page);
  const versions = new Map<string, { versionId: string; scriptURL: string; status: string; runningStatus: string }>();
  const transitions: Array<{ versionId: string; runningStatus: string }> = [];
  session.on('ServiceWorker.workerVersionUpdated', ({ versions: updated }) => {
    for (const version of updated) {
      versions.set(version.versionId, version);
      transitions.push(version);
    }
  });
  try {
    await session.send('ServiceWorker.enable');
    const current = () => [...versions.values()].find((version) =>
      version.scriptURL === pages.url + 'sw.js' && version.status === 'activated' &&
      version.runningStatus === 'running',
    );
    await expect.poll(() => current()?.versionId).toBeTruthy();
    const versionId = current()!.versionId;
    const beforeStop = transitions.length;
    await session.send('ServiceWorker.stopWorker', { versionId });
    const stopped = () => transitions.findIndex((event, index) =>
      index >= beforeStop && event.versionId === versionId && event.runningStatus === 'stopped');
    // Another browser request can wake the worker before the next poll. The
    // CDP transitions still prove the original worker instance was stopped.
    await expect.poll(stopped).toBeGreaterThanOrEqual(beforeStop);
    const manifest = await readManifest(page);
    await expect.poll(() => transitions.slice(stopped() + 1)
      .some(event => event.versionId === versionId && event.runningStatus === 'running')).toBe(true);
    return manifest;
  } finally {
    await session.detach();
  }
}

for (const loss of ['整套缓存', 'FSRS 分块']) {
  test(`审查复验：B 缺少${loss}时，回退页始终使用 A 的 manifest`, async ({ pages, page, context, browserName }) => {
    await openShell(page, pages);
    const [oldCache] = await shellCaches(page, pages);
    const nextCache = await installWaiting(page, pages, 'pwa-branded');
    expect(await page.evaluate(async ({ cacheName, loss }) => {
      if (loss === '整套缓存') return caches.delete(cacheName);
      const cache = await caches.open(cacheName);
      const chunk = (await cache.keys()).find((key) => key.url.includes('/fsrs-6-'));
      return chunk ? cache.delete(chunk) : false;
    }, { cacheName: nextCache, loss })).toBe(true);
    const outside = await outsidePage(context, pages);
    await context.setOffline(true);
    await page.close();
    await expect.poll(() => shellStatus(outside, pages)).toMatchObject({
      build: 'pwa-old', ready: true, targetBuild: 'pwa-new', targetReady: false,
    });

    const fallback = await context.newPage();
    await fallback.addInitScript(() => {
      // Even the first request on this page must work without a build hint.
      ServiceWorker.prototype.postMessage = () => undefined;
    });
    await fallback.goto(pages.url + '#/settings?panel=about');
    await expect(software(fallback).getByText(/WordFlow .*构建 pwa-old/)).toBeVisible();
    expect(await readManifest(fallback)).toBe('WordFlow');
    // CDP gives Chromium a real worker stop and running-state assertion.
    // WebKit covers the same natural fallback and concurrent version routing.
    if (browserName === 'chromium') expect(await stopAndReadManifest(fallback, pages)).toBe('WordFlow');

    await context.setOffline(false);
    await expect.poll(() => shellStatus(outside, pages, { repair: true })).toMatchObject({
      build: 'pwa-new', ready: true, targetReady: true,
    });
    const current = await context.newPage();
    await current.goto(pages.url + '#/settings?panel=about');
    await expect(software(current).getByText(/WordFlow .*构建 pwa-new/)).toBeVisible();
    expect(await readManifest(current)).toBe('WordFlow B');
    expect(await readManifest(fallback)).toBe('WordFlow');
    expect(await outside.evaluate(async ({ cacheName, url }) => (await caches.open(cacheName)).delete(url),
      { cacheName: oldCache, url: pages.url + 'manifest.webmanifest' })).toBe(true);
    expect(await readManifest(fallback)).toBe('blocked');
    expect(await readManifest(current)).toBe('WordFlow B');
  });
}

test('审查复验：从未启用的 B 在 C 自然激活后回收，保留学习数据和其他应用缓存', async ({ pages, page, context }) => {
  await openShell(page, pages);
  await page.goto(pages.url + '#/');
  await createBook(page);
  await page.goto(pages.url + '#/');
  await rateFirstWord(page);
  const before = await readLearningData(page);
  await page.goto(pages.url + '#/settings?panel=about');
  const [a] = await shellCaches(page, pages);
  const b = await installWaiting(page, pages, 'pwa-new');
  const c = await installWaiting(page, pages, 'pwa-latest');
  expect(await shellCaches(page, pages)).toEqual(expect.arrayContaining([a, b, c]));
  const outside = await outsidePage(context, pages);
  const foreign = `wordflow-shell:${new URL('/other/', pages.url).href}:${'a'.repeat(64)}`;
  await outside.evaluate(async (name) => {
    const cache = await caches.open(name);
    await cache.put('/other/index.html', new Response('other app'));
  }, foreign);
  await page.close();
  await expect.poll(() => shellStatus(outside, pages)).toMatchObject({ build: 'pwa-latest', targetReady: true });
  expect((await shellCaches(outside, pages)).sort()).toEqual([a, c].sort());
  expect(await outside.evaluate(async (name) =>
    (await caches.match('/other/index.html', { cacheName: name }))?.text(), foreign,
  )).toBe('other app');
  expect(await readLearningData(outside)).toEqual(before);
});

for (const tamper of [false, true]) {
  test(`审查复验：真实 8ef536f 的旧缓存${tamper ? '被篡改时拒绝回退' : '可经验证后离线回退'}`, async ({ pages, page, context }) => {
    test.skip(!legacyDist, 'Requires the audited 8ef536f dist via WORDFLOW_8EF536F_DIST');
    pages.release = 'legacy-8ef536f';
    for (const [name, integrity] of legacyFiles) {
      const bytes = await (await page.request.get(new URL(name, pages.url).href)).body();
      expect(`sha256-${createHash('sha256').update(bytes).digest('base64')}`, name).toBe(integrity);
    }
    await openShell(page, pages);
    await expect(software(page).getByText(new RegExp(`构建 ${legacyBuild}`))).toBeVisible();
    const legacyCache = `wordflow-shell:${pages.url}:${legacyCacheHash}`;
    expect(await shellCaches(page, pages)).toEqual([legacyCache]);
    if (!tamper) {
      await page.goto(pages.url + '#/');
      await createBook(page);
      await page.goto(pages.url + '#/');
      await rateFirstWord(page, true);
      await page.goto(pages.url + '#/settings?panel=about');
    }
    const before = await readLearningData(page);
    const next = await installWaiting(page, pages, 'pwa-new');
    expect(await page.evaluate((name) => caches.delete(name), next)).toBe(true);
    if (tamper) {
      await page.evaluate(async (name) => (await caches.open(name)).put('manifest.webmanifest', Response.json({ name: 'altered' })), legacyCache);
    }
    const outside = await outsidePage(context, pages);
    await context.setOffline(true);
    await page.close();
    await expect.poll(() => shellStatus(outside, pages)).toMatchObject({
      targetBuild: 'pwa-new', build: tamper ? 'pwa-new' : legacyBuild, ready: !tamper, targetReady: false,
    });
    const reopened = await context.newPage();
    if (tamper) {
      await expect(reopened.goto(pages.url + '#/settings?panel=about')).rejects.toThrow();
    } else {
      expect((await reopened.goto(pages.url + '#/settings?panel=about'))?.status()).toBe(200);
      await expect(software(reopened).getByText(new RegExp(`构建 ${legacyBuild}`))).toBeVisible();
      expect(await readManifest(reopened)).toBe('WordFlow');
    }
    expect(await readLearningData(outside)).toEqual(before);
  });
}

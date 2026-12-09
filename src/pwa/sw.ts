import { activateUpdate, readShellStatus, type ShellStatus } from './protocol';
import { appRelease } from './release';

interface Asset {
  url: string;
  integrity: string;
}

interface Shell {
  name: string;
  build: string;
  assets: Asset[];
}

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Asset[] };

const scope = self.registration.scope;
const indexUrl = new URL('index.html', scope).href;
const assetsUrl = new URL('assets/', scope).href;
const cachePrefix = `wordflow-shell:${scope}:`;
const catalogName = `wordflow-shell-history:${scope}`;
const assets = self.__WB_MANIFEST.map(({ url, integrity }) => ({ url: new URL(url, scope).href, integrity }));
const candidate = fingerprint({ build: appRelease.build, assets }).then((hash): Shell => ({
  name: cachePrefix + hash,
  build: appRelease.build,
  assets,
}));
const pageBuilds = new Map<string, string>();

async function fingerprint(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function shellRequest(asset: Asset) {
  return new Request(asset.url, { cache: 'reload', integrity: asset.integrity });
}

let preparing: Promise<void> | undefined;
function prepareShell() {
  // Installation and repair share one fetch batch. Prior generations remain
  // usable even if the entire candidate batch fails.
  preparing ??= (async () => {
    const shell = await candidate;
    const existed = await caches.has(shell.name);
    const cache = await caches.open(shell.name);
    try {
      if (!shell.assets.every((asset) => asset.integrity)) throw new Error('Missing shell integrity');
      await cache.addAll(shell.assets.map(shellRequest));
    } catch (error) {
      if (!existed) await caches.delete(shell.name);
      throw error;
    }
  })().finally(() => { preparing = undefined; });
  return preparing;
}

async function verifiedAsset(shell: Shell, asset: Asset) {
  try {
    const response = await caches.match(asset.url, { cacheName: shell.name });
    if (!response?.ok) return undefined;
    const hash = await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer());
    const integrity = `sha256-${btoa(String.fromCharCode(...new Uint8Array(hash)))}`;
    return integrity === asset.integrity ? response : undefined;
  } catch {
    return undefined;
  }
}

async function verifyShell(shell: Shell) {
  const hits = await Promise.all(shell.assets.map((asset) => verifiedAsset(shell, asset)));
  return hits.every(Boolean) ? hits[shell.assets.findIndex((asset) => asset.url === indexUrl)] : undefined;
}

function historyKey(shell: Shell) {
  return new URL(`.wordflow-shell/${encodeURIComponent(shell.name)}`, scope).href;
}

async function recordPublished(shell: Shell) {
  const catalog = await caches.open(catalogName);
  // Only a verified shell chosen by the active worker enters the history.
  // A waiting install cannot replace the last working entry.
  const key = historyKey(shell);
  if (!await catalog.match(key)) await catalog.put(key, Response.json(shell));
}

async function publishedShells(): Promise<Shell[]> {
  if (!await caches.has(catalogName)) return [];
  const catalog = await caches.open(catalogName);
  const entries = await Promise.all(Array.from(await catalog.keys()).reverse().map(async (key) => {
    try {
      const shell: Shell = await (await catalog.match(key))?.json();
      if (shell && shell.name.startsWith(cachePrefix) && key.url === historyKey(shell) &&
          shell.name === cachePrefix + await fingerprint({ build: shell.build, assets: shell.assets })) {
        return shell;
      }
    } catch {
      // Corrupt metadata cannot identify a deployable build.
    }
  }));
  return entries.filter((entry) => entry !== undefined);
}

async function selectShell(shell: Shell, allowFallback: boolean) {
  const index = await verifyShell(shell);
  if (index) return { shell, index };
  if (allowFallback) {
    for (const previous of await publishedShells()) {
      if (previous.name === shell.name) continue;
      const previousIndex = await verifyShell(previous);
      if (previousIndex) return { shell: previous, index: previousIndex };
    }
  }
}

async function collectRetiredShells(current: Shell) {
  const clients = await self.clients.matchAll({ includeUncontrolled: true, type: 'all' });
  // A background page does not have to respond or renew a lease to keep its build.
  if (clients.some((client) => !client.url || client.url.startsWith(scope))) return;
  const catalog = await caches.open(catalogName);
  let intact = 0;
  for (const shell of await publishedShells()) {
    if (await verifyShell(shell)) {
      intact += 1;
      if (intact <= 2) continue;
    }
    if (shell.name === current.name) continue;
    await caches.delete(shell.name);
    await catalog.delete(historyKey(shell));
  }
}

self.addEventListener('install', (event) => event.waitUntil(prepareShell()));

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const shell = await candidate;
    if (await verifyShell(shell)) await recordPublished(shell);
    await self.clients.claim();
    // A failure to enumerate clients or inspect a cache leaves generations in place.
    await collectRetiredShells(shell).catch(() => undefined);
  })());
});

async function serveNavigation(event: FetchEvent) {
  const target = await candidate;
  const chosen = await selectShell(target, true);
  if (!chosen) return fetch(event.request);
  if (chosen.shell.name === target.name) await recordPublished(target);
  if (event.resultingClientId) pageBuilds.set(event.resultingClientId, chosen.shell.build);
  return chosen.index;
}

async function serveAsset(event: FetchEvent, url: string) {
  const target = await candidate;
  const shells = [target, ...(await publishedShells()).filter((shell) => shell.name !== target.name)];
  const preferred = shells.findIndex((shell) => shell.build === pageBuilds.get(event.clientId));
  if (preferred > 0) shells.unshift(...shells.splice(preferred, 1));
  let expected: Asset | undefined;
  for (const shell of shells) {
    const asset = shell.assets.find((entry) => entry.url === url);
    if (!asset || (expected && expected.integrity !== asset.integrity)) continue;
    expected = asset;
    const cached = await verifiedAsset(shell, asset);
    if (cached) return cached;
  }
  if (expected) return fetch(shellRequest(expected));
  if (url.startsWith(assetsUrl)) {
    // Pre-history versions can still supply exact hashed lazy URLs to old pages.
    for (const name of await caches.keys()) {
      if (!name.startsWith(cachePrefix) || shells.some((shell) => shell.name === name)) continue;
      const cached = await caches.match(url, { cacheName: name });
      if (cached) return cached;
    }
  }
  return fetch(event.request);
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  const assetUrl = url.origin + url.pathname;
  if (event.request.mode === 'navigate' && (assetUrl === scope || assetUrl === indexUrl)) {
    event.respondWith(serveNavigation(event));
  } else if (assetUrl.startsWith(assetsUrl) || assets.some((asset) => asset.url === assetUrl)) {
    event.respondWith(serveAsset(event, assetUrl));
  }
});

self.addEventListener('message', (event) => {
  if (event.data?.type === activateUpdate) {
    event.waitUntil((async () => {
      if (await verifyShell(await candidate)) await self.skipWaiting();
    })());
  } else if (event.data?.type === readShellStatus && event.ports[0]) {
    event.waitUntil((async () => {
      const shell = await candidate;
      if (event.source && 'id' in event.source && typeof event.data.clientBuild === 'string') {
        pageBuilds.set(event.source.id, event.data.clientBuild);
      }
      if (event.data.repair && !await verifyShell(shell)) await prepareShell().catch(() => undefined);
      const chosen = await selectShell(shell, self.serviceWorker.state === 'activated');
      const status: ShellStatus = {
        build: chosen?.shell.build ?? shell.build,
        ready: Boolean(chosen),
        targetBuild: shell.build,
        targetReady: chosen?.shell.name === shell.name,
      };
      event.ports[0].postMessage(status);
    })());
  }
});

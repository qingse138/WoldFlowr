import { activateUpdate, readShellStatus, type ShellStatus } from './protocol';
import { appRelease } from './release';
import { legacyBuild, legacyCacheHash, legacyFiles } from './legacy-shell';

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
const clientsName = `wordflow-shell-clients:${scope}`;
const historyRoot = new URL('.wordflow-shell/', scope).href;
const stagedRoot = new URL('.wordflow-staged/', scope).href;
const clientsRoot = new URL('.wordflow-client/', scope).href;
const mutationLock = `wordflow-shell-mutations:${scope}`;
const assets = self.__WB_MANIFEST.map(({ url, integrity }) => ({ url: new URL(url, scope).href, integrity }));
const candidate = fingerprint({ build: appRelease.build, assets }).then((hash): Shell => ({
  name: cachePrefix + hash,
  build: appRelease.build,
  assets,
}));
const legacy: Shell | undefined = new URL(scope).pathname === '/WoldFlowr/' ? {
  name: cachePrefix + legacyCacheHash,
  build: legacyBuild,
  assets: legacyFiles.map(([url, integrity]) => ({ url: new URL(url, scope).href, integrity })),
} : undefined;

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
  const prepare = async () => {
    const shell = await candidate;
    const existed = await caches.has(shell.name);
    const cache = await caches.open(shell.name);
    try {
      if (!shell.assets.every((asset) => asset.integrity)) throw new Error('Missing shell integrity');
      await cache.addAll(shell.assets.map(shellRequest));
      const catalog = await caches.open(catalogName);
      if (!await catalog.match(historyKey(shell.name))) {
        await catalog.put(stagedKey(shell.name), new Response());
      }
    } catch (error) {
      if (!existed) await caches.delete(shell.name);
      throw error;
    }
  };
  preparing ??= (self.navigator.locks ? self.navigator.locks.request(mutationLock, prepare) : prepare())
    .finally(() => { preparing = undefined; });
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

function historyKey(name: string) {
  return historyRoot + encodeURIComponent(name);
}

function stagedKey(name: string) {
  return stagedRoot + encodeURIComponent(name);
}

function clientKey(id: string) {
  return clientsRoot + encodeURIComponent(id);
}

async function bindClient(id: string, name: string) {
  const bindings = await caches.open(clientsName);
  await bindings.put(clientKey(id), new Response(name));
}

async function boundShellName(id: string) {
  if (!id) return undefined;
  const binding = await caches.match(clientKey(id), { cacheName: clientsName });
  return binding?.text();
}

async function recordPublished(shell: Shell) {
  const catalog = await caches.open(catalogName);
  // Only a verified shell chosen by the active worker enters the history.
  // A waiting install cannot replace the last working entry.
  const key = historyKey(shell.name);
  if (!await catalog.match(key)) await catalog.put(key, Response.json(shell));
  await catalog.delete(stagedKey(shell.name));
}

async function readPublished(response: Response | undefined, key: string) {
  try {
    const shell: Shell = await response?.json();
    if (shell && key === historyKey(shell.name) &&
        shell.name === cachePrefix + await fingerprint({ build: shell.build, assets: shell.assets })) {
      return shell;
    }
  } catch {
    // Corrupt metadata cannot identify a deployable build.
  }
}

async function publishedShells(): Promise<Shell[]> {
  if (!await caches.has(catalogName)) return [];
  const catalog = await caches.open(catalogName);
  const keys = (await catalog.keys()).filter((key) => key.url.startsWith(historyRoot)).reverse();
  const entries = await Promise.all(keys.map(async (key) => readPublished(await catalog.match(key), key.url)));
  return entries.filter((entry) => entry !== undefined);
}

async function previousShells() {
  const published = await publishedShells();
  return legacy && await caches.has(legacy.name) ? [...published, legacy] : published;
}

async function selectShell(shell: Shell, allowFallback: boolean) {
  const index = await verifyShell(shell);
  if (index) return { shell, index };
  if (allowFallback) {
    for (const previous of await previousShells()) {
      if (previous.name === shell.name) continue;
      const previousIndex = await verifyShell(previous);
      if (previousIndex) return { shell: previous, index: previousIndex };
    }
  }
}

async function collectRetiredShells(current: Shell) {
  const bindings = await caches.has(clientsName) ? await caches.open(clientsName) : undefined;
  const oldBindings = await bindings?.keys() ?? [];
  const clients = await self.clients.matchAll({ includeUncontrolled: true, type: 'all' });
  // A background page does not have to respond or renew a lease to keep its build.
  if (clients.some((client) => !client.url || client.url.startsWith(scope))) return;
  if (self.registration.installing || self.registration.waiting) return;
  const catalog = await caches.open(catalogName);
  const published = await previousShells();
  let intact = 0;
  for (const shell of published) {
    if (await verifyShell(shell)) {
      intact += 1;
      if (intact <= 2) continue;
    }
    if (shell.name === current.name) continue;
    if (self.registration.installing || self.registration.waiting) return;
    await caches.delete(shell.name);
    await catalog.delete(historyKey(shell.name));
  }
  for (const key of await catalog.keys()) {
    if (!key.url.startsWith(stagedRoot)) continue;
    const name = decodeURIComponent(key.url.slice(stagedRoot.length));
    if (!name.startsWith(cachePrefix) || !/^[a-f0-9]{64}$/.test(name.slice(cachePrefix.length)) ||
        name === current.name || published.some((shell) => shell.name === name)) continue;
    if (self.registration.installing || self.registration.waiting) return;
    await caches.delete(name);
    await catalog.delete(key);
  }
  if (bindings) await Promise.all(oldBindings.map((key) => bindings.delete(key)));
}

self.addEventListener('install', (event) => event.waitUntil(prepareShell()));

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const shell = await candidate;
    if (await verifyShell(shell)) await recordPublished(shell);
    await self.clients.claim();
    // A failure to enumerate clients or inspect a cache leaves generations in place.
    await self.navigator.locks?.request(mutationLock, { ifAvailable: true }, async (lock) => {
      if (lock) await collectRetiredShells(shell);
    }).catch(() => undefined);
  })());
});

async function serveNavigation(event: FetchEvent) {
  const target = await candidate;
  const chosen = await selectShell(target, true);
  if (!chosen) return fetch(event.request);
  if (chosen.shell.name === target.name) await recordPublished(target);
  // Commit the association before any subresource of the returned page can load.
  if (event.resultingClientId) await bindClient(event.resultingClientId, chosen.shell.name);
  return chosen.index;
}

async function serveAsset(event: FetchEvent, url: string) {
  const target = await candidate;
  const bound = await boundShellName(event.clientId);
  if (bound !== undefined) {
    const key = historyKey(bound);
    const shell = bound === target.name ? target : bound === legacy?.name ? legacy
      : await readPublished(await caches.match(key, { cacheName: catalogName }), key);
    const expected = shell?.assets.find((asset) => asset.url === url);
    return shell && expected
      ? await verifiedAsset(shell, expected) ?? fetch(shellRequest(expected))
      : Response.error();
  }

  // Before a claimed page identifies itself, shared paths require an explicit
  // digest. Hashed paths can be served when their known digest is unambiguous.
  const shells = [target, ...await previousShells()];
  const matches = shells.flatMap((shell) => {
    const asset = shell.assets.find((entry) => entry.url === url);
    return asset ? [{ shell, asset }] : [];
  });
  if (!matches.length) return fetch(event.request);
  const expected = matches[0].asset;
  if (event.clientId && !url.startsWith(assetsUrl) && event.request.integrity !== expected.integrity) {
    return Response.error();
  }
  if (matches.some(({ asset }) => asset.integrity !== expected.integrity)) return Response.error();
  for (const { shell, asset } of matches) {
    const cached = await verifiedAsset(shell, asset);
    if (cached) return cached;
  }
  return fetch(shellRequest(expected));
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
      const source = event.source;
      if (self.serviceWorker.state === 'activated' && source && 'id' in source &&
          source.url.startsWith(scope) && typeof event.data.clientBuild === 'string' &&
          await boundShellName(source.id) === undefined) {
        const matches = [shell, ...(await previousShells()).filter((previous) => previous.name !== shell.name)]
          .filter((known) => known.build === event.data.clientBuild);
        if (matches.length === 1) await bindClient(source.id, matches[0].name);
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

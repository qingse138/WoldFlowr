import { activateUpdate, readShellStatus, type ShellStatus } from './protocol';
import { appRelease } from './release';

interface Asset {
  url: string;
  integrity?: string;
}

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Asset[] };

const assets = self.__WB_MANIFEST;
const scope = self.registration.scope;
const indexUrl = new URL('index.html', scope).href;
const assetByUrl = new Map(assets.map((asset) => [new URL(asset.url, scope).href, asset]));
const cachePrefix = `wordflow-shell:${scope}:`;
const cacheName = crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(assets)))
  .then((hash) => cachePrefix + Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join(''));

function shellRequest(url: string, asset: Asset) {
  return new Request(url, { cache: 'reload', integrity: asset.integrity });
}

async function prepareShell() {
  const cache = await caches.open(await cacheName);
  // addAll commits one batch only after every response passes the integrity check.
  await cache.addAll(Array.from(assetByUrl, ([url, asset]) => shellRequest(url, asset)));
}

async function hasShell() {
  const cache = await caches.open(await cacheName);
  const matches = await Promise.all(Array.from(assetByUrl.keys(), (url) => cache.match(url)));
  return matches.every(Boolean);
}

self.addEventListener('install', (event) => event.waitUntil(prepareShell()));

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const current = await cacheName;
    const shellCaches = (await caches.keys()).filter((name) => name.startsWith(cachePrefix));
    const index = shellCaches.indexOf(current);
    // Retain the previous shell's hashed assets for tabs still running its code.
    await Promise.all(shellCaches.slice(0, Math.max(0, index - 1)).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

async function serveShell(url: string, request: Request) {
  const cache = await caches.open(await cacheName);
  return await cache.match(url) ?? fetch(request);
}

async function serveOlderAsset(request: Request) {
  for (const name of (await caches.keys()).filter((key) => key.startsWith(cachePrefix)).reverse()) {
    const response = await (await caches.open(name)).match(request);
    if (response) return response;
  }
  return fetch(request);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const assetUrl = url.origin + url.pathname;
  if (request.mode === 'navigate' && (assetUrl === scope || assetUrl === indexUrl)) {
    event.respondWith(serveShell(indexUrl, request));
  } else if (assetByUrl.has(assetUrl)) {
    event.respondWith(serveShell(assetUrl, request));
  } else if (assetUrl.startsWith(new URL('assets/', scope).href)) {
    event.respondWith(serveOlderAsset(request));
  }
});

self.addEventListener('message', (event) => {
  if (event.data?.type === activateUpdate) {
    event.waitUntil(self.skipWaiting());
  } else if (event.data?.type === readShellStatus && event.ports[0]) {
    event.waitUntil((async () => {
      let ready = false;
      try {
        if (event.data.repair && !await hasShell()) await prepareShell();
        ready = await hasShell();
      } finally {
        const status: ShellStatus = { build: appRelease.build, ready };
        event.ports[0].postMessage(status);
      }
    })());
  }
});

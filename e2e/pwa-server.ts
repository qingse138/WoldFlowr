import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { test as baseTest } from '@playwright/test';
import type { E2EDictFixture } from './dict-fixture';

const build = promisify(execFile);
const basePath = '/WoldFlowr/';
type Release = 'pwa-old' | 'pwa-new';
const contentTypes: Record<string, string> = {
  '.css': 'text/css',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

interface PagesFixture {
  url: string;
  requests: string[];
  release: Release;
  staleIndex: boolean;
  dictionary: E2EDictFixture | null;
  blockedShard: string | null;
  shardOverride: { name: string; body: Promise<Buffer> } | null;
}

export const test = baseTest.extend<{ pages: PagesFixture }, { builds: string }>({
  builds: [async ({}, use) => {
    const directory = await mkdtemp(join(tmpdir(), 'wordflow-pwa-'));
    try {
      for (const release of ['pwa-old', 'pwa-new']) {
        await build(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', join(directory, release)], {
          env: { ...process.env, VITE_BASE_PATH: basePath, VITE_BUILD_ID: release },
        });
      }
      await use(directory);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, { scope: 'worker' }],
  pages: async ({ builds }, use) => {
    const fixture: PagesFixture = {
      url: '',
      requests: [],
      release: 'pwa-old',
      staleIndex: false,
      dictionary: null,
      blockedShard: null,
      shardOverride: null,
    };
    const server = createServer(async (req, res) => {
      const path = new URL(req.url!, 'http://localhost').pathname;
      fixture.requests.push(path);
      res.setHeader('Cache-Control', 'no-store');
      if (!path.startsWith(basePath)) {
        res.writeHead(404).end();
        return;
      }

      // Serve the two build directories like static Pages artifacts, with no SPA fallback.
      const relative = path.slice(basePath.length) || 'index.html';
      const current = fixture.staleIndex && relative === 'index.html' ? 'pwa-old' : fixture.release;
      const directory = resolve(builds, current);
      try {
        let body: Buffer | string;
        if (fixture.dictionary && relative === 'dict/manifest.json') {
          body = fixture.dictionary.manifestJson;
        } else if (fixture.dictionary && relative.startsWith('dict/shard-')) {
          const shard = relative.slice('dict/'.length);
          if (shard === fixture.blockedShard) {
            res.writeHead(404).end();
            return;
          }
          body = fixture.shardOverride?.name === shard
            ? await fixture.shardOverride.body
            : fixture.dictionary.shards.get(shard) ?? '';
        } else {
          body = await readFile(join(directory, relative));
        }
        res.writeHead(200, { 'Content-Type': contentTypes[extname(relative)] ?? 'text/plain' }).end(body);
      } catch {
        res.writeHead(404).end();
      }
    });
    try {
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing test server port');
      fixture.url = `http://127.0.0.1:${address.port}${basePath}`;
      await use(fixture);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  },
});

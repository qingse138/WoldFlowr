import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { test as baseTest } from '@playwright/test';
import type { E2EDictFixture } from './dict-fixture';

const build = promisify(execFile);
const basePath = '/WoldFlowr/';
export type Release = 'pwa-old' | 'pwa-new' | 'pwa-latest' | 'pwa-branded' | 'legacy-8ef536f' | 'deployed-c68e674' |
  'deployed-2fc2a99' | 'deployed-d790364' | 'deployed-3b' | 'deployed-4a' | 'deployed-7906c4a';
export const legacyDist = process.env.WORDFLOW_8EF536F_DIST;
export const deployedDist = process.env.WORDFLOW_C68E674_DIST;
export const deployedBackupDist = process.env.WORDFLOW_2FC2A99_DIST;
export const deployedConsolidationDist = process.env.WORDFLOW_D790364_DIST;
export const deployedSpellingUiDist = process.env.WORDFLOW_3B_DIST;
export const deployedStatisticsDist = process.env.WORDFLOW_4A_DIST;
export const deployedV3BaselineDist = process.env.WORDFLOW_7906C4A_DIST;
const deployedArtifacts: Partial<Record<Release, string>> = {
  'legacy-8ef536f': legacyDist,
  'deployed-c68e674': deployedDist,
  'deployed-2fc2a99': deployedBackupDist,
  'deployed-d790364': deployedConsolidationDist,
  'deployed-3b': deployedSpellingUiDist,
  'deployed-4a': deployedStatisticsDist,
  'deployed-7906c4a': deployedV3BaselineDist,
};
const contentTypes: Record<string, string> = {
  '.css': 'text/css',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

export interface PagesFixture {
  url: string;
  requests: string[];
  release: Release;
  staleIndex: boolean;
  dictionary: E2EDictFixture | null;
  blockedShard: string | null;
  shardOverride: { name: string; body: Promise<Buffer> } | null;
  assetOverride: { path: string; body: Promise<Buffer | string | null> } | null;
}

async function writeBrandedManifest(builds: string) {
  const oldManifest = await readFile(join(builds, 'pwa-new', 'manifest.webmanifest'));
  const manifest = JSON.parse(oldManifest.toString());
  manifest.short_name = 'WordFlow B';
  const newManifest = JSON.stringify(manifest);
  const oldWorker = await readFile(join(builds, 'pwa-new', 'sw.js'), 'utf8');
  const oldHash = createHash('sha256').update(oldManifest).digest('base64');
  const entry = oldWorker.match(/"integrity":"([^"]+)","revision":"[^"]+","url":"manifest\.webmanifest"/);
  if (entry?.[1] !== `sha256-${oldHash}`) throw new Error('Missing manifest integrity in test build');
  const newHash = createHash('sha256').update(newManifest).digest('base64');
  const branded = join(builds, 'pwa-branded');
  await mkdir(branded);
  await Promise.all([
    writeFile(join(branded, 'manifest.webmanifest'), newManifest),
    writeFile(join(branded, 'sw.js'), oldWorker.replace(entry[0], entry[0].replace(oldHash, newHash))),
  ]);
}

export const test = baseTest.extend<{ pages: PagesFixture }, { builds: string; consolidationHarness: string; spellingHarness: string }>({
  builds: [async ({}, use) => {
    const directory = await mkdtemp(join(tmpdir(), 'wordflow-pwa-'));
    try {
      for (const release of ['pwa-old', 'pwa-new', 'pwa-latest']) {
        await build(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', join(directory, release)], {
          env: { ...process.env, VITE_BASE_PATH: basePath, VITE_BUILD_ID: release },
        });
      }
      await writeBrandedManifest(directory);
      await use(directory);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, { scope: 'worker' }],
  consolidationHarness: [async ({ builds }, use) => {
    const outDir = join(builds, 'consolidation-harness');
    await build(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--config',
      'e2e/consolidation-harness.config.ts', '--outDir', outDir]);
    await use(await readFile(join(outDir, 'consolidation.js'), 'utf8'));
  }, { scope: 'worker' }],
  spellingHarness: [async ({ builds }, use) => {
    const outDir = join(builds, 'spelling-harness');
    await build(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--config',
      'e2e/spelling-harness.config.ts', '--outDir', outDir]);
    await use(await readFile(join(outDir, 'spelling.js'), 'utf8'));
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
      assetOverride: null,
    };
    const server = createServer(async (req, res) => {
      const path = new URL(req.url!, 'http://localhost').pathname;
      fixture.requests.push(path);
      res.setHeader('Cache-Control', 'no-store');
      if (path === '/outside') {
        res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>Outside WordFlow</title>');
        return;
      }
      if (path === '/parent-sw.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript' }).end('/* Independent root app */');
        return;
      }
      if (!path.startsWith(basePath)) {
        res.writeHead(404).end();
        return;
      }

      // Serve each build directory like a static Pages artifact.
      const relative = path.slice(basePath.length) || 'index.html';
      const current = fixture.staleIndex && relative === 'index.html' ? 'pwa-old' : fixture.release;
      const brandedAsset = relative === 'sw.js' || relative === 'manifest.webmanifest';
      const releaseDir = current === 'pwa-branded' && !brandedAsset ? 'pwa-new' : current;
      const artifact = deployedArtifacts[current];
      const directory = artifact ? resolve(artifact) : resolve(builds, releaseDir);
      try {
        let body: Buffer | string;
        if (fixture.assetOverride?.path === relative) {
          const replacement = await fixture.assetOverride.body;
          if (replacement === null) {
            res.destroy();
            return;
          }
          body = replacement;
        } else if (fixture.dictionary && relative === 'dict/manifest.json') {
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

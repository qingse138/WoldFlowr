import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

interface RawShardEntry {
  word: string;
  phonetic: string;
  translation: string;
  definition: string;
  partOfSpeech: string;
  inflections: Array<{ label: string; form: string }>;
  tags: string[];
  collins: number;
  oxford: boolean;
}

export interface E2EDictFixture {
  version: string;
  manifestJson: string;
  shards: Map<string, Buffer>;
  totalEntries: number;
}

const REQUIRED_WORDS = [
  'abandon',
  'ability',
  'able',
  'about',
  'abroad',
  'absorb',
  'abstract',
  'academic',
  'accept',
  'access',
  'accident',
  'ABC',
  'apple',
  'dictionary',
  'study',
  'a bit',
];

export function buildRealDictFixture(version = 'e2e-fixture-1'): E2EDictFixture {
  const dictDir = join(process.cwd(), 'public', 'dict');
  const shardFiles = readdirSync(dictDir)
    .filter((name) => name.startsWith('shard-') && name.endsWith('.json'))
    .sort();

  const requiredSet = new Set(REQUIRED_WORDS);
  const found = new Map<string, RawShardEntry>();
  const extras: RawShardEntry[] = [];

  for (const file of shardFiles) {
    const entries = JSON.parse(readFileSync(join(dictDir, file), 'utf8')) as RawShardEntry[];
    for (const entry of entries) {
      if (requiredSet.has(entry.word) && !found.has(entry.word)) {
        found.set(entry.word, entry);
      } else if (extras.length < 60 && !requiredSet.has(entry.word) && entry.translation.trim()) {
        extras.push(entry);
      }
    }
    if (found.size === requiredSet.size && extras.length >= 44) {
      break;
    }
  }

  for (const word of REQUIRED_WORDS) {
    if (!found.has(word)) {
      throw new Error(`Missing required real ECDICT word in fixture: ${word}`);
    }
  }

  const allEntries: RawShardEntry[] = [
    ...REQUIRED_WORDS.map((w) => found.get(w)!),
    ...extras.slice(0, Math.max(0, 60 - REQUIRED_WORDS.length)),
  ];

  const half = Math.ceil(allEntries.length / 2);
  const chunks = [allEntries.slice(0, half), allEntries.slice(half)];
  const shards = new Map<string, Buffer>();
  const descriptors = chunks.map((chunk, idx) => {
    const id = `shard-00${idx + 1}`;
    const path = `${id}.json`;
    const body = Buffer.from(JSON.stringify(chunk), 'utf8');
    const sha256 = createHash('sha256').update(body).digest('hex');
    shards.set(path, body);
    return {
      id,
      path,
      entryCount: chunk.length,
      sha256,
      bytes: body.byteLength,
    };
  });

  const manifestJson = JSON.stringify({
    version,
    totalEntries: allEntries.length,
    shards: descriptors,
  });

  return {
    version,
    manifestJson,
    shards,
    totalEntries: allEntries.length,
  };
}

export async function installFixtureDictRoutes(
  page: Page,
  fixture: E2EDictFixture,
  options?: {
    failShard2Once?: boolean;
    delayShard2Ms?: number;
    abortManifest?: boolean;
    onShard2Gate?: () => Promise<void>;
  },
) {
  let shard2FailuresLeft = options?.failShard2Once ? 1 : 0;

  await page.route('**/dict/**', async (route) => {
    const url = route.request().url();
    if (url.endsWith('/dict/manifest.json')) {
      if (options?.abortManifest) {
        await route.abort('internetdisconnected');
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: fixture.manifestJson,
      });
      return;
    }

    const fileName = url.slice(url.lastIndexOf('/') + 1);
    const shard = fixture.shards.get(fileName);
    if (shard) {
      if (fileName === 'shard-002.json') {
        if (options?.onShard2Gate) {
          await options.onShard2Gate();
        }
        if (options?.delayShard2Ms) {
          await new Promise((resolve) => setTimeout(resolve, options.delayShard2Ms));
        }
        if (shard2FailuresLeft > 0) {
          shard2FailuresLeft -= 1;
          await route.fulfill({
            status: 404,
            contentType: 'text/plain',
            body: 'Simulated missing shard',
          });
          return;
        }
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: shard,
      });
      return;
    }

    await route.continue();
  });
}

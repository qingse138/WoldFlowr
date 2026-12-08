import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildDictionary } from './build-dict';

const header = [
  'word', 'phonetic', 'definition', 'translation', 'pos', 'collins', 'oxford',
  'tag', 'bnc', 'frq', 'exchange', 'detail', 'audio',
] as const;
type TestRow = Partial<Record<typeof header[number], string>>;

function csv(rows: TestRow[]): string {
  const lines = rows.map((row) => header.map((key) => `"${(row[key] ?? '').replaceAll('"', '""')}"`).join(','));
  return `\uFEFF${header.join(',')}\r\n${lines.join('\r\n')}\r\n`;
}

describe('buildDictionary', () => {
  let directory: string;
  let input: string;
  let output: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'wordflow-dict-'));
    input = join(directory, 'ecdict.csv');
    output = join(directory, 'public');
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('applies all five OR filters, preserves exact case and content, and verifies shard sizes and hashes', async () => {
    await writeFile(input, csv([
      {
        word: 'Café', tag: 'ky  cet4', phonetic: 'ɐ', pos: 'n:100',
        translation: '测试,"引号"\r\n真实换行', definition: 'first\\nsecond\\r\\nthird\\\\n',
        exchange: 'd:tested/i:testing/0:test/1:dp/f:tests/s:',
        detail: 'fixture detail', audio: 'fixture audio',
      },
      { word: 'cafe\u0301', frq: '10' },
      { word: 'common-bnc', bnc: '20' },
      { word: 'collins-only', collins: '1' },
      { word: 'oxford-only', oxford: '1' },
      { word: ' Café ', tag: 'cet6', definition: 'duplicate exact identity' },
      { word: 'out-of-range', frq: '11', bnc: '21' },
      { word: 'zero-ranks', frq: '0', bnc: '0', oxford: '0' },
      { word: '  ', tag: 'ky' },
    ]));
    const options = { input, output, frqLimit: 10, bncLimit: 20, shardSize: 2 };
    const report = await buildDictionary(options);
    const manifestPath = join(output, 'manifest.json');
    const manifestBytes = await readFile(manifestPath);
    const manifest = JSON.parse(manifestBytes.toString('utf8'));
    expect(report).toMatchObject({
      version: manifest.version, entries: 5, shards: 3, manifestBytes: manifestBytes.length,
      source: { upstream: null },
      counts: {
        sourceRows: 9, duplicateSpellings: 1, blankWords: 1, emptyInflections: 1,
        unknownInflectionTypes: { f: 1 }, tagged: 1, frq: 1, bnc: 1, collins: 1, oxford: 1,
      },
    });
    expect(manifest.totalEntries).toBe(5);
    expect(manifest.shards.map((shard: { entryCount: number }) => shard.entryCount)).toEqual([2, 2, 1]);

    const entries = [];
    let totalShardBytes = 0;
    for (const shard of manifest.shards) {
      const data = await readFile(join(output, shard.path));
      expect(data.byteLength).toBe(shard.bytes);
      expect(createHash('sha256').update(data).digest('hex')).toBe(shard.sha256);
      const batch = JSON.parse(data.toString('utf8'));
      expect(batch).toHaveLength(shard.entryCount);
      entries.push(...batch);
      totalShardBytes += data.byteLength;
    }
    expect(report.shardBytes).toBe(totalShardBytes);
    expect(entries.map((entry) => entry.word)).toEqual(['Café', 'café', 'common-bnc', 'collins-only', 'oxford-only']);
    expect(entries[0]).toEqual({
      word: 'Café', phonetic: 'ɐ', translation: '测试,"引号"\n真实换行',
      definition: 'first\nsecond\nthird\\n', partOfSpeech: 'n:100',
      inflections: [
        { label: '过去分词', form: 'tested' },
        { label: '现在分词', form: 'testing' },
        { label: '原型', form: 'test' },
        { label: '原型变形类别', form: '过去分词、过去式' },
        { label: '词形变化（f）', form: 'tests' },
      ],
      tags: ['ky', 'cet4'], collins: 0, oxford: false,
    });
    expect(entries[1]).toMatchObject({ phonetic: '', translation: '', definition: '', inflections: [], tags: [] });
    expect(await buildDictionary(options)).toEqual(report);
    expect(await readFile(manifestPath)).toEqual(manifestBytes);

    await writeFile(join(output, 'ECDICT-LICENSE.txt'), 'test sentinel');
    const revised = await buildDictionary({ ...options, frqLimit: 0, bncLimit: 0, minCollins: 2 });
    expect(revised.version).not.toBe(report.version);
    expect(revised.entries).toBe(2);
    const newManifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    expect((await readdir(output)).sort()).toEqual([
      'ECDICT-LICENSE.txt', 'manifest.json', 'processing-report.json', newManifest.shards[0].path,
    ].sort());
  });

  it('rejects a missing input, invalid UTF-8, malformed fields, and an empty selection', async () => {
    const run = () => buildDictionary({ input, output });
    await expect(run()).rejects.toThrow(/download.*ecdict\.csv/i);
    await writeFile(input, Buffer.from([0xc0, 0x80]));
    await expect(run()).rejects.toThrow(/utf-8/i);
    await writeFile(input, 'word,tag\nalpha,ky\n');
    await expect(run()).rejects.toThrow(/missing.*column/i);
    await writeFile(input, `${header.join(',')}\nalpha,"broken\n`);
    await expect(run()).rejects.toThrow(SyntaxError);
    await writeFile(input, csv([{ word: 'alpha', frq: 'not-a-rank' }]));
    await expect(run()).rejects.toThrow(/frq in CSV record 2/);
    await writeFile(input, csv([{ word: 'alpha' }]));
    await expect(run()).rejects.toThrow(/no entries/i);
    await expect(readdir(output)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

it('ships the checksummed dictionary named by the manifest and its upstream license', async () => {
  const assets = new URL('../public/dict/', import.meta.url);
  const manifestData = await readFile(new URL('manifest.json', assets));
  const { version, shards, totalEntries } = JSON.parse(manifestData.toString('utf8')) as {
    version: string;
    totalEntries: number;
    shards: Array<{ path: string; bytes: number; entryCount: number; sha256: string }>;
  };
  const report = JSON.parse(await readFile(new URL('processing-report.json', assets), 'utf8'));
  const words = new Set<string>();
  let shardBytes = 0;
  for (const shard of shards) {
    const content = await readFile(new URL(shard.path, assets));
    const rows: Array<{ word: string }> = JSON.parse(content.toString('utf8'));
    expect(content.length).toBe(shard.bytes);
    expect(createHash('sha256').update(content).digest('hex')).toBe(shard.sha256);
    expect(rows.length).toBe(shard.entryCount);
    shardBytes += content.length;
    for (const { word } of rows) words.add(word);
  }
  expect(shards.reduce((sum, shard) => sum + shard.entryCount, 0)).toBe(totalEntries);
  expect(words.size).toBe(totalEntries);
  expect(report).toMatchObject({
    version, entries: totalEntries, shards: shards.length, shardBytes, manifestBytes: manifestData.length,
    source: { upstream: { license: 'MIT' } },
  });
  const license = await readFile(new URL('ECDICT-LICENSE.txt', assets), 'utf8');
  expect(license).toContain('MIT License\n\nCopyright (c) 2025 Linwei');
});

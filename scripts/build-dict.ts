import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseCsv } from '../src/lib/csv.ts';
import type { DictionaryEntry } from '../src/types/index.js';

const sourceRevision = 'bc015ed2e24a7abef49fc6dbbb7fe32c1dadaf8b';
const sourceUrl = `https://raw.githubusercontent.com/skywind3000/ECDICT/${sourceRevision}/ecdict.csv`;
const sourceSha256 = '1a6947e04785db63613a92e14903cdae7954f7e84860b10e68e5c7cbb3f9c3cf';
const defaultInput = fileURLToPath(new URL('../data/raw/ecdict.csv', import.meta.url));
const defaultOutput = fileURLToPath(new URL('../public/dict/', import.meta.url));
const requiredColumns = [
  'word', 'phonetic', 'translation', 'definition', 'pos',
  'tag', 'frq', 'bnc', 'collins', 'oxford', 'exchange',
] as const;
const inflectionLabels: Readonly<Record<string, string>> = {
  p: '过去式', d: '过去分词', i: '现在分词', '3': '第三人称单数',
  r: '比较级', t: '最高级', s: '复数', '0': '原型', '1': '原型变形类别',
};
const escapedCharacters: Readonly<Record<string, string>> = { '\\': '\\', r: '\r', n: '\n' };

interface GeneratedShard {
  id: string;
  path: string;
  entryCount: number;
  sha256: string;
  bytes: number;
}

type ShardEntry = Omit<DictionaryEntry, 'id' | 'normalizedWord'>;
type Counts = {
  sourceRows: number;
  blankWords: number;
  duplicateSpellings: number;
  emptyInflections: number;
  unknownInflectionTypes: Record<string, number>;
  tagged: number;
  frq: number;
  bnc: number;
  collins: number;
  oxford: number;
};

const defaultOptions = {
  input: defaultInput,
  output: defaultOutput,
  frqLimit: 30_000,
  bncLimit: 30_000,
  minCollins: 1,
  shardSize: 5_000,
};
type BuildOptions = typeof defaultOptions;

function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

function parseInteger(value: string, label: string, minimum = 0): number {
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new Error(`${label} must be an integer of ${minimum} or greater.`);
  }
  return parsed;
}

function readNumericField(value: string, label: string, record: number): number {
  const trimmed = value.trim();
  return trimmed === '' ? 0 : parseInteger(trimmed, `${label} in CSV record ${record}`);
}

/** DictCsv escapes line breaks in addition to regular CSV quoting. */
function readTextField(value: string): string {
  return value.replace(/\\([\\rn])/g, (_, code: string) => escapedCharacters[code])
    .replace(/\r\n?/g, '\n')
    .trim();
}

function readInflections(value: string, counts: Counts): ShardEntry['inflections'] {
  const inflections: ShardEntry['inflections'] = [];
  for (const entry of value.split('/')) {
    if (entry.trim() === '') {
      continue;
    }
    const separator = entry.indexOf(':');
    const type = separator === -1 ? '' : entry.slice(0, separator).trim();
    const rawForm = separator === -1 ? entry : entry.slice(separator + 1);
    const form = readTextField(rawForm);
    if (form === '') {
      counts.emptyInflections++;
      continue;
    }
    const known = Object.hasOwn(inflectionLabels, type);
    if (!known) {
      const code = type || '(missing)';
      counts.unknownInflectionTypes[code] = (counts.unknownInflectionTypes[code] ?? 0) + 1;
    }
    inflections.push({
      label: known ? inflectionLabels[type] : type ? `词形变化（${type}）` : '词形变化',
      form: type === '1'
        ? [...form].map((code) => Object.hasOwn(inflectionLabels, code) ? inflectionLabels[code] : code).join('、')
        : form,
    });
  }
  return inflections;
}

function selectEntries(text: string, options: BuildOptions) {
  const rows = parseCsv(text);
  const header = rows.next().value;
  if (!header || new Set(header).size !== header.length) {
    throw new Error('ECDICT CSV header is missing or contains duplicate columns.');
  }
  const columns = new Map(header.map((name: string, index: number) => [name, index]));
  for (const column of requiredColumns) {
    if (!columns.has(column)) {
      throw new Error(`Missing ECDICT CSV column: ${column}.`);
    }
  }

  const counts: Counts = {
    sourceRows: 0, blankWords: 0, duplicateSpellings: 0, emptyInflections: 0,
    unknownInflectionTypes: Object.create(null),
    tagged: 0, frq: 0, bnc: 0, collins: 0, oxford: 0,
  };
  const entries = new Map<string, ShardEntry>();
  let record = 1;
  for (const row of rows) {
    record++;
    if (row.length === 1 && row[0].trim() === '') {
      continue;
    }
    if (row.length !== header.length) {
      throw new Error(`CSV record ${record} has ${row.length} fields. Expected ${header.length}.`);
    }
    counts.sourceRows++;
    const field = (column: typeof requiredColumns[number]) => row[columns.get(column)!];
    const word = field('word').trim().normalize('NFC');
    if (word === '') {
      counts.blankWords++;
      continue;
    }

    const tags = field('tag').trim().split(/\s+/).filter(Boolean);
    const frq = readNumericField(field('frq'), 'frq', record);
    const bnc = readNumericField(field('bnc'), 'bnc', record);
    const collins = readNumericField(field('collins'), 'collins', record);
    const oxford = field('oxford').trim() === '1';
    const matchesFrq = frq > 0 && frq <= options.frqLimit;
    const matchesBnc = bnc > 0 && bnc <= options.bncLimit;
    const matchesCollins = collins >= options.minCollins;
    if (!(tags.length || matchesFrq || matchesBnc || matchesCollins || oxford)) {
      continue;
    }
    if (entries.has(word)) {
      counts.duplicateSpellings++;
      continue;
    }

    counts.tagged += Number(tags.length > 0);
    counts.frq += Number(matchesFrq);
    counts.bnc += Number(matchesBnc);
    counts.collins += Number(matchesCollins);
    counts.oxford += Number(oxford);
    entries.set(word, {
      word,
      phonetic: readTextField(field('phonetic')),
      translation: readTextField(field('translation')),
      definition: readTextField(field('definition')),
      partOfSpeech: readTextField(field('pos')),
      inflections: readInflections(field('exchange'), counts),
      tags: [...new Set(tags)],
      collins,
      oxford,
    });
  }
  if (entries.size === 0) {
    throw new Error('No entries passed the dictionary filters. Check the input and thresholds.');
  }
  return { entries: [...entries.values()], counts };
}

/** Write an asset completely before replacing the filename visible to readers. */
async function publishFile(directory: string, name: string, content: string): Promise<void> {
  const target = join(directory, name);
  const temporary = join(directory, `.${name}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, content, 'utf8');
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function buildDictionary(overrides: Partial<BuildOptions> = {}) {
  const { input, output, ...filters } = { ...defaultOptions, ...overrides };
  parseInteger(String(filters.frqLimit), 'frqLimit');
  parseInteger(String(filters.bncLimit), 'bncLimit');
  parseInteger(String(filters.minCollins), 'minCollins', 1);
  parseInteger(String(filters.shardSize), 'shardSize', 1);
  if (filters.shardSize > 5_000) {
    throw new Error('shardSize must be no larger than 5000.');
  }

  let raw: Buffer;
  try {
    raw = await readFile(input);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`Dictionary CSV not found at ${input}. Download ${sourceUrl} and save it there.`, { cause: error });
    }
    throw error;
  }

  let csv: string;
  try {
    csv = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch (error) {
    throw new Error('ECDICT CSV must be valid UTF-8 (with or without BOM).', { cause: error });
  }
  const rawSha256 = sha256(raw);
  const { entries, counts } = selectEntries(csv, { input, output, ...filters });
  await mkdir(output, { recursive: true });

  const shards: GeneratedShard[] = [];
  for (let start = 0; start < entries.length; start += filters.shardSize) {
    const batch = entries.slice(start, start + filters.shardSize);
    const content = `[\n${batch.map((entry) => JSON.stringify(entry)).join(',\n')}\n]\n`;
    const checksum = sha256(content);
    const id = `shard-${String(shards.length + 1).padStart(3, '0')}`;
    const path = `${id}-${checksum.slice(0, 16)}.json`;
    await publishFile(output, path, content);
    shards.push({ id, path, entryCount: batch.length, sha256: checksum, bytes: Buffer.byteLength(content) });
  }

  const version = `ecdict-${sha256(JSON.stringify(shards))}`;
  const manifest = { version, totalEntries: entries.length, shards };
  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  const report = {
    version,
    source: {
      file: basename(input),
      bytes: raw.byteLength,
      sha256: rawSha256,
      upstream: rawSha256 === sourceSha256 ? { revision: sourceRevision, url: sourceUrl, license: 'MIT' } : null,
    },
    filters,
    counts,
    entries: entries.length,
    shards: shards.length,
    shardBytes: shards.reduce((sum, shard) => sum + shard.bytes, 0),
    manifestBytes: Buffer.byteLength(manifestJson),
  };
  await publishFile(output, 'manifest.json', manifestJson);
  await publishFile(output, 'processing-report.json', `${JSON.stringify(report, null, 2)}\n`);

  // Clear only obsolete files from this builder, after publishing the new manifest.
  const retained = new Set(shards.map((shard) => shard.path));
  for (const file of await readdir(output)) {
    if (/^shard-\d{3,}-[0-9a-f]{16}\.json$/.test(file) && !retained.has(file)) {
      await rm(join(output, file), { force: true });
    }
  }
  return report;
}

async function main() {
  const { values } = parseArgs({
    options: {
      input: { type: 'string', default: defaultOptions.input },
      output: { type: 'string', default: defaultOptions.output },
      'frq-limit': { type: 'string', default: String(defaultOptions.frqLimit) },
      'bnc-limit': { type: 'string', default: String(defaultOptions.bncLimit) },
      'min-collins': { type: 'string', default: String(defaultOptions.minCollins) },
      'shard-size': { type: 'string', default: String(defaultOptions.shardSize) },
    },
  });
  const report = await buildDictionary({
    input: values.input, output: values.output,
    frqLimit: parseInteger(values['frq-limit'], '--frq-limit'),
    bncLimit: parseInteger(values['bnc-limit'], '--bnc-limit'),
    minCollins: parseInteger(values['min-collins'], '--min-collins', 1),
    shardSize: parseInteger(values['shard-size'], '--shard-size', 1),
  });
  console.log(JSON.stringify({ ...report, totalAssetBytes: report.shardBytes + report.manifestBytes }, null, 2));
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}

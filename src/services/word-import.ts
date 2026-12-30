import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { runDataWrite, type DataGeneration } from './data-generation';
import { parseCsv } from '../lib/csv';
import { createWordId, getWordSpelling, matchWordId, normalizeWordForMatch } from '../lib/word-identity';
import type { WordbookId, WordId } from '../types';
import {
  hasCustomWordReferences, isImportPlaceholder, prepareWordCandidates, readExactContentIds,
  readWordCandidates, wordContentTables, wordIdentityTables, wordReferenceTables,
} from './dictionary-data';
import { appendWordbookMembers, requireWordbook } from './wordbook-data';

export type WordImportFormat = 'manual' | 'paste' | 'txt' | 'csv' | 'json';

export interface WordImportInputOptions {
  csvDelimiter?: ',' | ';' | '\t';
  /** Omit for header detection, false to keep the first record as data. */
  csvHeader?: boolean;
  /** Zero-based column index. Omit to detect a unique word header or a single column. */
  csvWordColumn?: number;
}

export interface WordImportInput extends WordImportInputOptions {
  format: WordImportFormat;
  text: string;
}

export interface WordImportFileOptions extends WordImportInputOptions {
  encoding?: 'utf-8' | 'utf-16le' | 'utf-16be' | 'gb18030';
}

export interface WordImportCsvPreview {
  hasHeader: boolean;
  columns: Array<{ index: number; header: string | null }>;
  selectedColumn: number | null;
  sampleRows: string[][];
  rowCount: number;
  /** Null when the caller must choose a column before importing. */
  words: string[] | null;
}

export interface WordImportOptions {
  /** Explicit candidate to use for each cleaned original spelling. */
  selections?: ReadonlyMap<string, WordId>;
}

type ResolvedInput = { input: string; wordId: WordId };
type AmbiguousInput = { input: string; status: 'ambiguous'; wordIds: WordId[] };

export type WordImportItem =
  | (ResolvedInput & { status: 'matched' | 'unmatched' | 'duplicate' })
  | AmbiguousInput;

export interface WordImportResult {
  counts: {
    total: number;
    added: number;
    matched: number;
    unmatched: number;
    duplicate: number;
    ambiguous: number;
  };
  items: WordImportItem[];
}

export class WordImportError extends Error {
  constructor(
    readonly code: 'invalid-input' | 'unsupported-format' | 'invalid-encoding' | 'invalid-selection' | 'csv-column-required',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'WordImportError';
  }
}

export function cleanImportSpellings(values: readonly string[]): string[] {
  const words: string[] = [];
  for (const value of values) {
    if (typeof value !== 'string') {
      throw new WordImportError('invalid-input', 'Each spelling must be text.');
    }
    const word = value.trim().normalize('NFC');
    if (/[\u0000-\u001f\u007f]/u.test(word)) {
      throw new WordImportError('invalid-input', 'A spelling cannot contain control characters.');
    }
    if (word) {
      words.push(word);
    }
  }
  return words;
}

const cleanSpellings = cleanImportSpellings;

const wordHeaders = new Set([
  'word', 'words', 'english', 'english word', 'english words', 'vocabulary', 'vocabulary word',
  'headword', 'head word', 'term', 'lemma', 'spelling',
  '单词', '词汇', '词条', '英文', '英语', '英文单词', '英语单词', '英文词汇', '英语词汇', '英文词条',
  '單詞', '詞彙', '詞條', '英語', '英文單詞', '英語單詞', '英文詞彙', '英語詞彙', '英文詞條',
]);

function isWordHeader(cell: string): boolean {
  const label = cell.normalize('NFKC').trim().toLowerCase().replace(/[\s_-]+/gu, ' ');
  return wordHeaders.has(label);
}

export function previewWordImportCsv(text: string, options: WordImportInputOptions = {}): WordImportCsvPreview {
  if (typeof text !== 'string') {
    throw new WordImportError('invalid-input', 'Import input must be text.');
  }
  const { csvWordColumn, csvHeader, csvDelimiter } = options;
  if (csvHeader !== undefined && typeof csvHeader !== 'boolean') {
    throw new WordImportError('invalid-input', 'The CSV header option must be true or false.');
  }
  if (csvWordColumn !== undefined && (!Number.isSafeInteger(csvWordColumn) || csvWordColumn < 0)) {
    throw new WordImportError('invalid-input', 'The CSV word column must be a nonnegative integer.');
  }

  const values: string[] = [];
  const sampleRows: string[][] = [];
  let header: string[] | null = null;
  let selectedColumn = csvWordColumn ?? null;
  let rowCount = 0;
  let width = 0;

  try {
    for (const row of parseCsv(text, csvDelimiter)) {
      if (row.every((field) => !field.trim())) {
        continue;
      }
      const first = width === 0;
      width = Math.max(width, row.length);
      if (first && csvHeader !== false) {
        const candidates = row.flatMap((cell, index) => isWordHeader(cell) ? [index] : []);
        if (csvHeader === true || candidates.length > 0) {
          header = row;
          if (selectedColumn === null && candidates.length === 1) {
            selectedColumn = candidates[0];
          }
          continue;
        }
      }
      rowCount++;
      if (sampleRows.length < 10) {
        sampleRows.push(row);
      }
      if (selectedColumn !== null || width === 1) {
        values.push(row[selectedColumn ?? 0] ?? '');
      }
    }
  } catch (cause) {
    throw new WordImportError('invalid-input', 'The CSV could not be parsed.', { cause });
  }

  if (selectedColumn !== null && selectedColumn >= width) {
    throw new WordImportError('invalid-input', 'The CSV word column is outside the available columns.');
  }
  if (selectedColumn === null && width === 1) {
    selectedColumn = 0;
  }

  return {
    hasHeader: header !== null,
    columns: Array.from({ length: width }, (_, index) => ({ index, header: header?.[index]?.trim() || null })),
    selectedColumn,
    sampleRows,
    rowCount,
    words: width > 1 && selectedColumn === null ? null : cleanSpellings(values),
  };
}

function csvSpellings(input: WordImportInput): string[] {
  const { words } = previewWordImportCsv(input.text, input);
  if (words === null) {
    throw new WordImportError('csv-column-required', 'Choose the column that contains the words.');
  }
  return words;
}

function jsonSpellings(text: string): string[] {
  let value: unknown;
  try {
    value = JSON.parse(text.trim());
  } catch (cause) {
    throw new WordImportError('invalid-input', 'The JSON could not be parsed.', { cause });
  }
  const list: unknown = value && typeof value === 'object' && 'words' in value ? value.words : value;
  if (!Array.isArray(list)) {
    throw new WordImportError('invalid-input', 'Expected a JSON array or an object with a words array.');
  }
  return (list as unknown[]).map((item) => {
    if (typeof item === 'string') {
      return item;
    }
    if (item && typeof item === 'object' && 'word' in item && typeof item.word === 'string') {
      return item.word;
    }
    throw new WordImportError('invalid-input', 'Each JSON item must be a string or an object with a word string.');
  });
}

export function parseWordImport(input: WordImportInput): string[] {
  if (typeof input.text !== 'string') {
    throw new WordImportError('invalid-input', 'Import input must be text.');
  }
  switch (input.format) {
    case 'manual':
      return cleanSpellings([input.text]);
    case 'paste':
    case 'txt':
      return cleanSpellings(input.text.split(/[\s,;，；]+/u));
    case 'csv':
      return cleanSpellings(csvSpellings(input));
    case 'json':
      return cleanSpellings(jsonSpellings(input.text));
    default:
      throw new WordImportError('unsupported-format', 'Use manual, paste, TXT, CSV, or JSON input.');
  }
}

function fileFormat(name: string): 'txt' | 'csv' | 'json' {
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  if (name.includes('.') && (extension === 'txt' || extension === 'csv' || extension === 'json')) {
    return extension;
  }
  throw new WordImportError('unsupported-format', 'Use a TXT, CSV, or JSON file. Export XLSX files to CSV first.');
}

async function readWordImportFileText(file: File, options: WordImportFileOptions): Promise<string> {
  const data = new Uint8Array(await file.arrayBuffer());
  let encoding = options.encoding;
  if (encoding === undefined) {
    if (data[0] === 0xff && data[1] === 0xfe) {
      encoding = 'utf-16le';
    } else if (data[0] === 0xfe && data[1] === 0xff) {
      encoding = 'utf-16be';
    } else {
      encoding = 'utf-8';
    }
  }

  try {
    return new TextDecoder(encoding, { fatal: true }).decode(data);
  } catch (cause) {
    throw new WordImportError('invalid-encoding', 'The file could not be decoded with the selected encoding.', { cause });
  }
}

export async function parseWordImportFile(file: File, options: WordImportFileOptions = {}): Promise<string[]> {
  const format = fileFormat(file.name);
  const text = await readWordImportFileText(file, options);
  return parseWordImport({ ...options, format, text });
}

export async function previewWordImportCsvFile(
  file: File,
  options: WordImportFileOptions = {},
): Promise<WordImportCsvPreview> {
  if (fileFormat(file.name) !== 'csv') {
    throw new WordImportError('unsupported-format', 'Choose a CSV file to preview its columns.');
  }
  return previewWordImportCsv(await readWordImportFileText(file, options), options);
}

export function createWordImportService(database: WordFlowDatabase) {
  async function importWords(
    wordbookId: WordbookId,
    spellings: readonly string[],
    { selections }: WordImportOptions = {},
    generation: DataGeneration = 0,
  ): Promise<WordImportResult> {
    const words = cleanSpellings(spellings);

    if (!selections?.size) {
      const exact = words.map((input) => ({ input, wordId: createWordId(input) }));
      const ids = [...new Set(exact.map(({ wordId }) => wordId))];
      const direct = await runDataWrite(database, generation, [database.wordbooks, database.wordbookMembers, ...wordContentTables(database)], async () => {
          await requireWordbook(database, wordbookId);
          const known = await readExactContentIds(database, ids);
          return known.size === ids.length ? commitResolved(wordbookId, exact) : null;
        },
      );
      if (direct) return direct;
    }

    const request = await prepareWordCandidates(words);
    return runDataWrite(database, generation, [database.wordbooks, ...wordIdentityTables(database)], async () => {
      await requireWordbook(database, wordbookId);
      const candidates = await readWordCandidates(database, request);
      const resolved = words.map((input): ResolvedInput | AmbiguousInput => {
        const key = normalizeWordForMatch(input);
        const choices = candidates.get(key) ?? [];
        const selected = selections?.get(input);
        if (selected !== undefined) {
          if (!choices.includes(selected)) {
            throw new WordImportError('invalid-selection', 'A selected candidate is no longer available.');
          }
          return { input, wordId: selected };
        }
        const match = matchWordId(input, choices);
        if (match.kind === 'matched') {
          return { input, wordId: match.wordId };
        }
        if (match.kind === 'ambiguous') {
          return { input, status: 'ambiguous', wordIds: match.wordIds };
        }

        const wordId = createWordId(input);
        candidates.set(key, [wordId]);
        return { input, wordId };
      });
      return commitResolved(wordbookId, resolved);
    });
  }

  async function commitResolved(
    wordbookId: WordbookId,
    resolved: Array<ResolvedInput | AmbiguousInput>,
  ): Promise<WordImportResult> {
    const uniqueWords = new Set<WordId>();
    for (const item of resolved) {
      if ('wordId' in item) {
        uniqueWords.add(item.wordId);
      }
    }

    const ids = [...uniqueWords];
    const memberships = await database.wordbookMembers.bulkGet(ids.map((wordId) => [wordbookId, wordId]));
    const seen = new Set(memberships.flatMap((member) => member ? [member.wordId] : []));
    const newIds = ids.filter((id) => !seen.has(id));

    const state = await database.dictionaryImports.get('builtin');
    const version = state?.activeVersion;
    const builtinEntries = version
      ? await database.dictionary.bulkGet(newIds.map((wordId) => [version, wordId]))
      : [];
    const matchedIds = new Set(builtinEntries.flatMap((entry) => entry ? [entry.id] : []));

    const unmatchedIds = newIds.filter((id) => !matchedIds.has(id));
    const savedCustom = await database.customWords.bulkGet(unmatchedIds);
    const newCustom = unmatchedIds.flatMap((id, index) => {
      if (savedCustom[index]) {
        return [];
      }
      const word = getWordSpelling(id);
      return [{ id, word, normalizedWord: normalizeWordForMatch(word), translation: '' }];
    });

    await database.customWords.bulkAdd(newCustom);
    await appendWordbookMembers(database, wordbookId, newIds);

    const counts = { total: resolved.length, added: newIds.length, matched: 0, unmatched: 0, duplicate: 0, ambiguous: 0 };
    const items = resolved.map((item): WordImportItem => {
      if ('status' in item) {
        counts.ambiguous++;
        return item;
      }
      if (seen.has(item.wordId)) {
        counts.duplicate++;
        return { ...item, status: 'duplicate' };
      }
      seen.add(item.wordId);
      const status = matchedIds.has(item.wordId) ? 'matched' : 'unmatched';
      counts[status]++;
      return { ...item, status };
    });
    return { counts, items };
  }

  async function importWordInput(
    wordbookId: WordbookId,
    input: WordImportInput,
    options?: WordImportOptions,
    generation: DataGeneration = 0,
  ): Promise<WordImportResult> {
    return importWords(wordbookId, parseWordImport(input), options, generation);
  }

  async function importWordFile(
    wordbookId: WordbookId,
    file: File,
    options: WordImportFileOptions & WordImportOptions = {},
    generation: DataGeneration = 0,
  ): Promise<WordImportResult> {
    return importWords(wordbookId, await parseWordImportFile(file, options), options, generation);
  }

  async function removeUnmatchedImportWord(wordbookId: WordbookId, wordId: WordId, generation: DataGeneration = 0): Promise<{
    removed: boolean;
    placeholderDeleted: boolean;
  }> {
    const { wordbooks, wordbookMembers, customWords } = database;
    return runDataWrite(database, generation, [wordbooks, customWords, ...wordReferenceTables(database)], async () => {
      await requireWordbook(database, wordbookId);
      const memberKey: [WordbookId, WordId] = [wordbookId, wordId];
      if (!await wordbookMembers.get(memberKey)) return { removed: false, placeholderDeleted: false };

      await wordbookMembers.delete(memberKey);
      const custom = await customWords.get(wordId);
      if (!custom || !isImportPlaceholder(custom) || await hasCustomWordReferences(database, wordId)) {
        return { removed: true, placeholderDeleted: false };
      }

      await customWords.delete(wordId);
      return { removed: true, placeholderDeleted: true };
    });
  }

  return { importWords, importWordInput, importWordFile, removeUnmatchedImportWord };
}

export const { importWords, importWordInput, importWordFile, removeUnmatchedImportWord } = createWordImportService(db);

import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { parseCsv } from '../lib/csv';
import { createWordId, getWordSpelling, matchWordId, normalizeWordForMatch } from '../lib/word-identity';
import type { WordbookId, WordId } from '../types';
import { readWordCandidates, wordIdentityTables } from './dictionary-data';
import { appendWordbookMembers, requireWordbook } from './wordbook-data';

export type WordImportFormat = 'manual' | 'paste' | 'txt' | 'csv' | 'json';

export interface WordImportInputOptions {
  csvDelimiter?: ',' | ';' | '\t';
  /** Omit for header detection, false to treat every field as data. */
  csvHeader?: boolean;
}

export interface WordImportInput extends WordImportInputOptions {
  format: WordImportFormat;
  text: string;
}

export interface WordImportFileOptions extends WordImportInputOptions {
  encoding?: 'utf-8' | 'utf-16le' | 'utf-16be' | 'gb18030';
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
    readonly code: 'invalid-input' | 'unsupported-format' | 'invalid-encoding' | 'invalid-selection',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'WordImportError';
  }
}

function cleanSpellings(values: readonly string[]): string[] {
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

const wordHeaders = new Set(['word', '单词', '英文']);

function csvSpellings(input: WordImportInput): string[] {
  try {
    const rows = parseCsv(input.text, input.csvDelimiter);
    const words: string[] = [];
    let column: number | undefined;
    let firstRecord = true;
    for (const row of rows) {
      if (row.every((field) => !field.trim())) {
        continue;
      }
      if (firstRecord) {
        firstRecord = false;
        const header = row.findIndex((cell) => wordHeaders.has(cell.trim().toLowerCase()));
        if (input.csvHeader === true || (input.csvHeader !== false && header !== -1)) {
          column = Math.max(0, header);
          continue;
        }
      }
      if (column === undefined) {
        for (const field of row) {
          words.push(field);
        }
      } else {
        words.push(row[column] ?? '');
      }
    }
    return words;
  } catch (cause) {
    throw new WordImportError('invalid-input', 'The CSV could not be parsed.', { cause });
  }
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

export async function parseWordImportFile(file: File, options: WordImportFileOptions = {}): Promise<string[]> {
  const format = fileFormat(file.name);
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
  let text: string;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(data);
  } catch (cause) {
    throw new WordImportError('invalid-encoding', 'The file could not be decoded with the selected encoding.', { cause });
  }
  return parseWordImport({ ...options, format, text });
}

export function createWordImportService(database: WordFlowDatabase) {
  async function importWords(
    wordbookId: WordbookId,
    spellings: readonly string[],
    { selections }: WordImportOptions = {},
  ): Promise<WordImportResult> {
    const words = cleanSpellings(spellings);

    return database.transaction('rw', [database.wordbooks, ...wordIdentityTables(database)], async () => {
      await requireWordbook(database, wordbookId);
      const candidates = await readWordCandidates(database, words);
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

      const counts = { total: words.length, added: newIds.length, matched: 0, unmatched: 0, duplicate: 0, ambiguous: 0 };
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
    });
  }

  async function importWordInput(
    wordbookId: WordbookId,
    input: WordImportInput,
    options?: WordImportOptions,
  ): Promise<WordImportResult> {
    return importWords(wordbookId, parseWordImport(input), options);
  }

  async function importWordFile(
    wordbookId: WordbookId,
    file: File,
    options: WordImportFileOptions & WordImportOptions = {},
  ): Promise<WordImportResult> {
    return importWords(wordbookId, await parseWordImportFile(file, options), options);
  }

  return { importWords, importWordInput, importWordFile };
}

export const { importWords, importWordInput, importWordFile } = createWordImportService(db);

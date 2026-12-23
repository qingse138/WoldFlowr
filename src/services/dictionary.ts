import { Dexie } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { runDataWrite, type DataGeneration } from './data-generation';
import { now } from '../lib/clock';
import { wordDistanceWithinTwo } from '../lib/word-distance';
import { createWordId, getWordSpelling, matchWordId, normalizeWordForMatch } from '../lib/word-identity';
import type { CustomWord, WordId, WordNote } from '../types';
import {
  hasCustomWordReferences, isImportPlaceholder, prepareWordCandidates, readSavedWordIds,
  readWordCandidates, readWordDetails,
  wordDetailTables, wordIdentityTables,
} from './dictionary-data';
import type { WordDetails } from './dictionary-data';

export type { WordDetails } from './dictionary-data';

export class DictionaryError extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'VERSION_CHANGED' | 'WORD_IN_USE' | 'CUSTOM_WORD_CHANGED' | 'NOTE_CHANGED',
    message: string,
  ) {
    super(message);
    this.name = 'DictionaryError';
  }
}

export type WordLookupResult =
  | { kind: 'missing' }
  | { kind: 'matched'; entry: WordDetails }
  | { kind: 'ambiguous'; candidates: WordDetails[] };

export interface WordSearchHit {
  wordId: WordId;
  word: string;
  translation: string;
  phonetic: string;
  isCustom: boolean;
}

export type FuzzyWordSearchHit = WordSearchHit & { distance: number };
export interface WordSearchOptions { limit?: number }
export type CustomWordInput = Pick<CustomWord, 'word' | 'translation' | 'definition' | 'phonetic' | 'partOfSpeech'>;
export type WordNoteInput = Pick<WordNote, 'text' | 'examples'>;

const maxResults = 50;
const defaultResults = 20;
const maxSearchLength = 256;
const minFuzzyLength = 3;
const maxFuzzyLength = 48;
const keyPageSize = 4096;
const fuzzyChunkSize = 1024;

type SearchKey = { key: string; characters: string[] };
type LengthBuckets = Map<number, SearchKey[]>;

function cleanWord(word: string): string {
  if (typeof word !== 'string' || !word.trim()) {
    throw new DictionaryError('INVALID_INPUT', 'Enter a word.');
  }
  return word.trim().normalize('NFC');
}

function validateWordId(id: WordId): void {
  if (typeof id !== 'string' || id !== createWordId(cleanWord(getWordSpelling(id)))) {
    throw new DictionaryError('INVALID_INPUT', 'Invalid word identity.');
  }
}

function readLimit({ limit = defaultResults }: WordSearchOptions): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > maxResults) {
    throw new DictionaryError('INVALID_INPUT', 'The search result limit must be between 1 and 50.');
  }
  return limit;
}

function cloneExpectedNote(wordId: WordId, expected: WordNote): WordNote {
  if (
    typeof expected !== 'object' ||
    expected === null ||
    expected.wordId !== wordId ||
    typeof expected.text !== 'string' ||
    !Array.isArray(expected.examples) ||
    expected.examples.some((example) => typeof example !== 'string') ||
    typeof expected.updatedAt !== 'number' ||
    !Number.isFinite(expected.updatedAt)
  ) {
    throw new DictionaryError('INVALID_INPUT', 'The note does not match the word identity.');
  }
  return {
    wordId: expected.wordId,
    text: expected.text,
    examples: [...expected.examples],
    updatedAt: expected.updatedAt,
  };
}

function matchesNoteSnapshot(current: WordNote | undefined, expected: WordNote | null): boolean {
  if (expected === null) return current === undefined;
  if (!current) return false;
  return (
    current.wordId === expected.wordId &&
    current.text === expected.text &&
    current.updatedAt === expected.updatedAt &&
    current.examples.length === expected.examples.length &&
    current.examples.every((example, index) => example === expected.examples[index])
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : Number(left > right);
}

function nextPrefix(prefix: string): string | undefined {
  for (let i = prefix.length - 1; i >= 0; i--) {
    const code = prefix.charCodeAt(i);
    if (code < 0xffff) return prefix.slice(0, i) + String.fromCharCode(code + 1);
  }
  return undefined;
}

function toHit(entry: WordDetails): WordSearchHit {
  return {
    wordId: entry.wordId,
    word: entry.word,
    translation: entry.custom?.translation || entry.dictionary?.translation || '',
    phonetic: entry.custom?.phonetic || entry.dictionary?.phonetic || '',
    isCustom: entry.custom !== null,
  };
}

function addSearchKey(buckets: LengthBuckets, key: string): void {
  const characters = Array.from(key);
  if (characters.length < minFuzzyLength - 2 || characters.length > maxFuzzyLength + 2) return;
  const bucket = buckets.get(characters.length) ?? [];
  bucket.push({ key, characters });
  buckets.set(characters.length, bucket);
}

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      port2.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

async function loadFuzzyKeys(database: WordFlowDatabase, version: string): Promise<LengthBuckets | null> {
  return database.transaction('r', database.dictionary, database.dictionaryImports, async () => {
    if ((await database.dictionaryImports.get('builtin'))?.activeVersion !== version) return null;

    const buckets: LengthBuckets = new Map();
    const seen = new Set<string>();
    let lastKey: WordId | number = Dexie.minKey;

    for (;;) {
      const keys: Array<[string, WordId]> = await database.dictionary.where('[version+id]')
        .between([version, lastKey], [version, Dexie.maxKey], false, false)
        .limit(keyPageSize).primaryKeys();
      for (const [, id] of keys) {
        const key = normalizeWordForMatch(getWordSpelling(id));
        if (seen.has(key)) continue;
        seen.add(key);
        addSearchKey(buckets, key);
      }
      if (keys.length < keyPageSize) return buckets;
      lastKey = keys[keys.length - 1][1];
    }
  });
}

async function rankFuzzyKeys(sources: readonly LengthBuckets[], query: string[], limit: number) {
  const ranked = new Map<string, number>();
  // At most two edits leave at least one of three disjoint query segments intact.
  const split = Math.floor(query.length / 3);
  const segments = [query.slice(0, split), query.slice(split, split * 2), query.slice(split * 2)]
    .map((segment) => segment.join(''));
  let scanned = 0;
  for (const source of sources) {
    for (let length = query.length - 2; length <= query.length + 2; length++) {
      for (const { key, characters } of source.get(length) ?? []) {
        if (segments.some((segment) => key.includes(segment))) {
          const distance = wordDistanceWithinTwo(characters, query);
          if (distance <= 2) ranked.set(key, distance);
        }
        if (++scanned % fuzzyChunkSize === 0) await yieldToBrowser();
      }
    }
  }
  return [...ranked].sort(([left, a], [right, b]) => a - b || compareText(left, right)).slice(0, limit);
}

export function createDictionaryService(database: WordFlowDatabase) {
  let fuzzyIndex: { version: string; keys: Promise<LengthBuckets | null> } | undefined;

  function fuzzyKeys(version: string): Promise<LengthBuckets | null> {
    if (fuzzyIndex?.version === version) return fuzzyIndex.keys;
    const keys = loadFuzzyKeys(database, version).then(
      (buckets) => {
        if (!buckets && fuzzyIndex?.keys === keys) fuzzyIndex = undefined;
        return buckets;
      },
      (error: unknown) => {
        if (fuzzyIndex?.keys === keys) fuzzyIndex = undefined;
        throw error;
      },
    );
    fuzzyIndex = { version, keys };
    return keys;
  }

  async function lookupWord(word: string): Promise<WordLookupResult> {
    const spelling = cleanWord(word);
    const [exact] = await database.transaction('r', wordDetailTables(database),
      async () => readWordDetails(database, [createWordId(spelling)]));
    if (exact.dictionary || exact.custom || exact.note) return { kind: 'matched', entry: exact };

    const request = await prepareWordCandidates([spelling]);
    return database.transaction('r', wordIdentityTables(database), async () => {
      const candidates = await readWordCandidates(database, request);
      const match = matchWordId(spelling, candidates.get(normalizeWordForMatch(spelling)) ?? []);
      if (match.kind === 'missing') return match;
      if (match.kind === 'ambiguous') {
        return { kind: 'ambiguous', candidates: await readWordDetails(database, match.wordIds) };
      }
      const [entry] = await readWordDetails(database, [match.wordId]);
      return { kind: 'matched', entry };
    });
  }

  async function getWordDetails(wordId: WordId): Promise<WordDetails | null> {
    validateWordId(wordId);
    const [exact] = await database.transaction('r', wordDetailTables(database),
      async () => readWordDetails(database, [wordId]));
    if (exact.dictionary || exact.custom || exact.note) return exact;

    return database.transaction('r', wordIdentityTables(database), async () => {
      const [details] = await readWordDetails(database, [wordId]);
      if (details.dictionary || details.custom || details.note) return details;
      return (await readSavedWordIds(database, [wordId])).has(wordId) ? details : null;
    });
  }

  async function searchWordsByPrefix(prefix: string, options: WordSearchOptions = {}): Promise<WordSearchHit[]> {
    const limit = readLimit(options);
    const normalized = normalizeWordForMatch(prefix);
    if (!normalized || normalized.length > maxSearchLength) return [];
    const upper = nextPrefix(normalized);

    return database.transaction('r', wordDetailTables(database), async () => {
      const version = (await database.dictionaryImports.get('builtin'))?.activeVersion;
      const dictionary = version ? database.dictionary.where('[version+normalizedWord]')
        .between([version, normalized], [version, upper ?? Dexie.maxKey], true, false)
        .limit(limit).toArray() : [];
      const customIndex = database.customWords.where('normalizedWord');
      const custom = upper ? customIndex.between(normalized, upper, true, false) : customIndex.aboveOrEqual(normalized);
      const [dictionaryRows, customRows] = await Promise.all([dictionary, custom.limit(limit).toArray()]);
      const identities = new Map([...dictionaryRows, ...customRows].map((entry) => [entry.id, entry.normalizedWord]));
      const ids = [...identities].sort(([leftId, left], [rightId, right]) =>
        compareText(left, right) || compareText(leftId, rightId),
      ).slice(0, limit).map(([id]) => id);
      return (await readWordDetails(database, ids)).map(toHit);
    });
  }

  async function searchWordsFuzzy(word: string, options: WordSearchOptions = {}): Promise<FuzzyWordSearchHit[]> {
    const limit = readLimit(options);
    const query = Array.from(normalizeWordForMatch(word));
    if (query.length < minFuzzyLength || query.length > maxFuzzyLength) return [];

    for (let attempt = 0; attempt < 2; attempt++) {
      const version = (await database.dictionaryImports.get('builtin'))?.activeVersion ?? null;
      const customKeys = database.customWords.toCollection().primaryKeys();
      const [builtin, customIds] = await Promise.all([version ? fuzzyKeys(version) : new Map<number, SearchKey[]>(), customKeys]);
      if (!builtin) continue;
      const custom: LengthBuckets = new Map();
      for (const id of customIds) addSearchKey(custom, normalizeWordForMatch(getWordSpelling(id)));
      const ranked = await rankFuzzyKeys([builtin, custom], query, limit);
      const keys = ranked.map(([key]) => key);

      const hits = await database.transaction('r', wordDetailTables(database), async () => {
        const activeVersion = (await database.dictionaryImports.get('builtin'))?.activeVersion ?? null;
        if (activeVersion !== version) return null;
        if (!keys.length) return [];

        const [dictionaryRows, customRows] = await Promise.all([
          version ? database.dictionary.where('[version+normalizedWord]').anyOf(keys.map((key) => [version, key])).toArray() : [],
          database.customWords.where('normalizedWord').anyOf(keys).toArray(),
        ]);
        const ranks = new Map(ranked.map(([key, distance], index) => [key, { index, distance }]));
        const identities = new Map([...dictionaryRows, ...customRows].map((entry) => [entry.id, ranks.get(entry.normalizedWord)!]));
        const sorted = [...identities].sort(([leftId, left], [rightId, right]) =>
          left.index - right.index || compareText(leftId, rightId),
        ).slice(0, limit);
        return (await readWordDetails(database, sorted.map(([id]) => id))).map((entry, index) => ({
          ...toHit(entry), distance: sorted[index][1].distance,
        }));
      });
      if (hits) return hits;
    }
    throw new DictionaryError('VERSION_CHANGED', 'The dictionary changed during search. Please retry.');
  }

  async function saveCustomWord(input: CustomWordInput, expected?: CustomWord | null, generation: DataGeneration = 0): Promise<CustomWord> {
    const word = cleanWord(input.word);
    if (typeof input.translation !== 'string' ||
      [input.definition, input.phonetic, input.partOfSpeech].some((value) => value !== undefined && typeof value !== 'string')) {
      throw new DictionaryError('INVALID_INPUT', 'Custom definitions and pronunciation fields must be text.');
    }
    const entry: CustomWord = {
      id: createWordId(word), word, normalizedWord: normalizeWordForMatch(word),
      translation: input.translation.trim(),
      definition: input.definition?.trim() ?? '',
      phonetic: input.phonetic?.trim() ?? '',
      partOfSpeech: input.partOfSpeech?.trim() ?? '',
    };
    if (expected === undefined) {
      await runDataWrite(database, generation, [database.customWords], () => database.customWords.put(entry));
      return entry;
    }

    await runDataWrite(database, generation, [database.customWords], async () => {
      const current = await database.customWords.get(entry.id);
      // The details view hides import placeholders when a matching dictionary entry exists.
      const unchanged = expected === null
        ? !current || isImportPlaceholder(current)
        : current && current.id === expected.id && current.word === expected.word &&
          current.normalizedWord === expected.normalizedWord && current.translation === expected.translation &&
          current.definition === expected.definition && current.phonetic === expected.phonetic &&
          current.partOfSpeech === expected.partOfSpeech &&
          isImportPlaceholder(current) === isImportPlaceholder(expected);
      if (!unchanged) {
        throw new DictionaryError('CUSTOM_WORD_CHANGED', 'The custom word changed after it was opened for editing.');
      }
      await database.customWords.put(entry);
    });
    return entry;
  }

  async function deleteCustomWord(wordId: WordId, generation: DataGeneration = 0): Promise<boolean> {
    validateWordId(wordId);
    return runDataWrite(database, generation, wordIdentityTables(database), async () => {
      if (!await database.customWords.get(wordId)) return false;
      const version = (await database.dictionaryImports.get('builtin'))?.activeVersion;
      const hasBuiltin = version && await database.dictionary.get([version, wordId]);
      if (!hasBuiltin && await hasCustomWordReferences(database, wordId)) {
        throw new DictionaryError('WORD_IN_USE', 'This custom word is referenced by a wordbook, note, or learning data.');
      }
      await database.customWords.delete(wordId);
      return true;
    });
  }

  async function saveWordNote(
    wordId: WordId,
    input: WordNoteInput,
    generation: DataGeneration = 0,
    expected?: WordNote | null,
  ): Promise<WordNote> {
    validateWordId(wordId);
    if (typeof input.text !== 'string' || !Array.isArray(input.examples) ||
      input.examples.some((example) => typeof example !== 'string')) {
      throw new DictionaryError('INVALID_INPUT', 'A note needs text and an array of example sentences.');
    }
    const text = input.text.trim();
    const examples = input.examples.map((example) => example.trim()).filter(Boolean);
    if (!text && examples.length === 0) {
      throw new DictionaryError('INVALID_INPUT', 'A note needs text or at least one example sentence.');
    }
    const expectedSnapshot = expected === undefined || expected === null
      ? expected
      : cloneExpectedNote(wordId, expected);

    const saved = await runDataWrite(database, generation, [database.wordNotes], async () => {
      if (expectedSnapshot !== undefined) {
        const current = await database.wordNotes.get(wordId);
        if (!matchesNoteSnapshot(current, expectedSnapshot)) {
          throw new DictionaryError('NOTE_CHANGED', 'The note changed after it was opened for editing.');
        }
      }
      const note: WordNote = {
        wordId,
        text,
        examples: [...examples],
        updatedAt: now().getTime(),
      };
      await database.wordNotes.put(note);
      return note;
    });
    return { ...saved, examples: [...saved.examples] };
  }

  function deleteWordNote(wordId: WordId, expected?: undefined, generation?: DataGeneration): Promise<void>;
  function deleteWordNote(wordId: WordId, expected: WordNote, generation?: DataGeneration): Promise<boolean>;
  async function deleteWordNote(wordId: WordId, expected?: WordNote, generation: DataGeneration = 0): Promise<void | boolean> {
    validateWordId(wordId);
    if (expected === undefined) {
      await runDataWrite(database, generation, [database.wordNotes], () => database.wordNotes.delete(wordId));
      return;
    }

    const expectedSnapshot = cloneExpectedNote(wordId, expected);

    return runDataWrite(database, generation, [database.wordNotes], async () => {
      const current = await database.wordNotes.get(wordId);
      if (!current) return true;
      if (!matchesNoteSnapshot(current, expectedSnapshot)) {
        return false;
      }
      await database.wordNotes.delete(wordId);
      return true;
    });
  }

  return {
    lookupWord, getWordDetails, searchWordsByPrefix, searchWordsFuzzy,
    saveCustomWord, deleteCustomWord, saveWordNote, deleteWordNote,
  };
}

export const {
  lookupWord, getWordDetails, searchWordsByPrefix, searchWordsFuzzy,
  saveCustomWord, deleteCustomWord, saveWordNote, deleteWordNote,
} = createDictionaryService(db);

import type { Table } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { buildMergedPrefixRanges } from '../lib/prefix-ranges';
import { prepareCaseKeySearch } from '../lib/word-case-prefixes';
import { createWordId, getWordSpelling, normalizeWordForMatch } from '../lib/word-identity';
import type { CustomWord, DictionaryEntry, LearningSession, WordId, WordNote } from '../types';

export interface WordDetails {
  wordId: WordId;
  word: string;
  dictionary: DictionaryEntry | null;
  custom: CustomWord | null;
  note: WordNote | null;
}

export function wordContentTables(db: WordFlowDatabase) {
  return [db.dictionaryImports, db.dictionary, db.customWords];
}

export function wordDetailTables(db: WordFlowDatabase) {
  return [...wordContentTables(db), db.wordNotes];
}

export function wordIdentityTables(db: WordFlowDatabase) {
  return [...wordContentTables(db), ...wordReferenceTables(db)];
}

export function wordReferenceTables(db: WordFlowDatabase) {
  return [...identityIndexes(db), db.learningSessions];
}

export function isImportPlaceholder(word: CustomWord): boolean {
  // The importer only writes the four required fields. Save writes the optional
  // fields, including intentionally empty content, so it survives JSON backup.
  return word.translation === '' && Object.keys(word).length === 4 &&
    word.word === getWordSpelling(word.id) && word.normalizedWord === normalizeWordForMatch(word.word);
}

export function visibleCustomWord(dictionary: DictionaryEntry | undefined | null, custom: CustomWord | undefined) {
  return custom && !(dictionary && isImportPlaceholder(custom)) ? custom : null;
}

function withoutVersion({ version: _version, ...entry }: DictionaryEntry & { version: string }): DictionaryEntry {
  return entry;
}

async function readWordContent(db: WordFlowDatabase, ids: readonly WordId[]) {
  const version = (await db.dictionaryImports.get('builtin'))?.activeVersion;
  return Promise.all([
    version ? db.dictionary.bulkGet(ids.map((id) => [version, id])) : [], db.customWords.bulkGet([...ids]),
  ]);
}

function firstTranslationLine(text: string | undefined): string {
  return text?.match(/\S[^\r\n]*/u)?.[0].trim() ?? '';
}

export interface WordSummaryInfo {
  wordId: WordId;
  word: string | null;
  phonetic: string;
  translation: string;
  resolved: boolean;
}

const summaryChunkSize = 500;

/** Read display summary (word, phonetic, brief translation, resolved flag) without guessing missing words. */
export async function readWordSummaries(
  db: WordFlowDatabase,
  ids: readonly WordId[],
): Promise<Map<WordId, WordSummaryInfo>> {
  const uniqueIds = [...new Set(ids)];
  const map = new Map<WordId, WordSummaryInfo>();
  if (!uniqueIds.length) return map;
  const version = (await db.dictionaryImports.get('builtin'))?.activeVersion;
  for (let start = 0; start < uniqueIds.length; start += summaryChunkSize) {
    const chunk = uniqueIds.slice(start, start + summaryChunkSize);
    const [dictionaryRows, customRows] = await Promise.all([
      version ? db.dictionary.bulkGet(chunk.map((id) => [version, id])) : [],
      db.customWords.bulkGet(chunk),
    ]);
    chunk.forEach((wordId, index) => {
      const stored = dictionaryRows[index];
      const dictionary = stored ? withoutVersion(stored) : null;
      const rawCustom = customRows[index];
      const custom = visibleCustomWord(dictionary, rawCustom);
      const resolved = Boolean(dictionary || rawCustom);
      const word = dictionary?.word ?? rawCustom?.word ?? null;
      const phonetic = custom?.phonetic?.trim() || dictionary?.phonetic?.trim() || '';
      const translation = firstTranslationLine(custom?.translation) || firstTranslationLine(dictionary?.translation);
      map.set(wordId, { wordId, word, phonetic, translation, resolved });
    });
  }
  return map;
}

/** Read only the translation used in a list, under the caller's word-content transaction. */
export async function readBriefWordTranslations(db: WordFlowDatabase, ids: readonly WordId[]): Promise<string[]> {
  if (!ids.length) return [];
  const [dictionaryRows, customRows] = await readWordContent(db, ids);
  return ids.map((_, index) => firstTranslationLine(customRows[index]?.translation) ||
    firstTranslationLine(dictionaryRows[index]?.translation));
}

/** Read in a caller-owned transaction that includes wordDetailTables. */
export async function readWordDetails(db: WordFlowDatabase, ids: readonly WordId[]): Promise<WordDetails[]> {
  if (!ids.length) return [];
  const [[dictionaryRows, customRows], notes] = await Promise.all([
    readWordContent(db, ids), db.wordNotes.bulkGet([...ids]),
  ]);
  return ids.map((wordId, index) => {
    const stored = dictionaryRows[index];
    const dictionary = stored ? withoutVersion(stored) : null;
    return {
      wordId,
      word: dictionary?.word ?? customRows[index]?.word ?? getWordSpelling(wordId),
      dictionary,
      custom: visibleCustomWord(dictionary, customRows[index]),
      note: notes[index] ?? null,
    };
  });
}

export async function prepareWordCandidates(words: readonly string[]) {
  const keys = [...new Set(words.map(normalizeWordForMatch))].filter(Boolean);
  const { ascii, prefixes } = await prepareCaseKeySearch(keys);
  return { keys, ascii: ascii.map(createWordId), prefixes: prefixes.map(createWordId) };
}

type MatchRequest = Awaited<ReturnType<typeof prepareWordCandidates>>;

function identityIndexes(db: WordFlowDatabase): Table[] {
  // Dexie exposes a virtual wordId index over [wordId+reviewedAt].
  return [db.wordbookMembers, db.wordNotes, db.recallCards, db.spellingCards, db.recallReviews, db.spellingReviews];
}

function activeSessions(db: WordFlowDatabase) {
  return db.learningSessions.where('[mode+scope+status]').anyOf(
    ['recall', 'wordbook', 'active'], ['recall', 'allWordbooks', 'active'],
    ['spelling', 'wordbook', 'active'], ['spelling', 'allWordbooks', 'active'],
  );
}

function sessionWordIds(session: LearningSession): Iterable<WordId> {
  return session.mode === 'recall' ? session.queue.map(({ wordId }) => wordId) : session.queue;
}

async function readIndexedReferences(db: WordFlowDatabase, ids: WordId[]): Promise<Set<WordId>> {
  const found = new Set<WordId>();
  if (!ids.length) return found;
  await Promise.all(identityIndexes(db).map((table) => table.where('wordId').anyOf(ids)
    .eachUniqueKey((id) => found.add(id as WordId))));
  return found;
}

export async function readSavedWordIds(db: WordFlowDatabase, ids: WordId[]): Promise<Set<WordId>> {
  const found = await readIndexedReferences(db, ids);
  const remaining = new Set(ids.filter((id) => !found.has(id)));
  if (!remaining.size) return found;
  await activeSessions(db).each((session) => {
    for (const id of sessionWordIds(session)) {
      if (remaining.has(id)) found.add(id);
    }
  });
  return found;
}

/** Guard deletion against all references, including completed session queues. */
export async function hasCustomWordReferences(db: WordFlowDatabase, id: WordId): Promise<boolean> {
  if ((await readIndexedReferences(db, [id])).has(id)) return true;
  const session = await db.learningSessions.filter((entry) => {
    for (const wordId of sessionWordIds(entry)) {
      if (wordId === id) return true;
    }
    return false;
  }).first();
  return session !== undefined;
}

/** Fast path for operations that can only accept an exact dictionary or custom match. */
export async function readExactContentIds(db: WordFlowDatabase, ids: WordId[]): Promise<Set<WordId>> {
  if (!ids.length) return new Set();
  const version = (await db.dictionaryImports.get('builtin'))?.activeVersion;
  const [builtin, custom] = await Promise.all([
    version ? db.dictionary.bulkGet(ids.map((id) => [version, id])) : [],
    db.customWords.bulkGet(ids),
  ]);
  return new Set([...builtin, ...custom].flatMap((entry) => entry ? [entry.id] : []));
}

/** Read in a caller-owned transaction that includes wordIdentityTables. */
export async function readWordCandidates(
  db: WordFlowDatabase, { keys, ascii, prefixes }: MatchRequest,
): Promise<Map<string, WordId[]>> {
  if (!keys.length) return new Map();
  const matches = new Map(keys.map((key) => [key, new Set<WordId>()]));

  const addIdentity = (id: WordId) => {
    matches.get(normalizeWordForMatch(getWordSpelling(id)))?.add(id);
  };
  const version = (await db.dictionaryImports.get('builtin'))?.activeVersion;
  // Use strict half-open UTF-16 prefix ranges `[lower, upper)` instead of Dexie's `startsWithAnyOf`,
  // whose exclusive `prefix + "\uffff"` upper bound omits keys with `U+FFFF` immediately after `prefix`.
  const prefixRanges = prefixes.length ? buildMergedPrefixRanges(prefixes) : [];
  const finitePrefixRanges = prefixRanges
    .filter((range): range is { lower: string; upper: string } => range.upper !== null)
    .map((range): [string, string] => [range.lower, range.upper]);
  const unboundedPrefixRanges = prefixRanges.filter((range) => range.upper === null);

  await Promise.all([
    version ? db.dictionary.where('[version+normalizedWord]')
      .anyOf(keys.map((key) => [version, key]))
      .eachPrimaryKey((key) => addIdentity((key as [string, WordId])[1])) : undefined,
    db.customWords.where('normalizedWord').anyOf(keys).eachPrimaryKey((key) => addIdentity(key as WordId)),
    ...identityIndexes(db).flatMap((table) => [
      ascii.length ? table.where('wordId').anyOfIgnoreCase(ascii).eachUniqueKey((id) => addIdentity(id as WordId)) : undefined,
      finitePrefixRanges.length
        ? table.where('wordId').inAnyRange(finitePrefixRanges, { includeLowers: true, includeUppers: false })
          .eachUniqueKey((id) => addIdentity(id as WordId))
        : undefined,
      ...unboundedPrefixRanges.map((range) =>
        table.where('wordId').aboveOrEqual(range.lower).eachUniqueKey((id) => addIdentity(id as WordId)),
      ),
    ]),
    activeSessions(db).each((session) => {
      for (const id of sessionWordIds(session)) addIdentity(id);
    }),
  ]);

  return new Map([...matches].map(([key, ids]) => [key, [...ids].sort()]));
}

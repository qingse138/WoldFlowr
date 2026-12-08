import type { WordFlowDatabase } from '../db/database';
import { getWordSpelling, normalizeWordForMatch } from '../lib/word-identity';
import type { CustomWord, DictionaryEntry, WordId, WordNote } from '../types';

export interface WordDetails {
  wordId: WordId;
  word: string;
  dictionary: DictionaryEntry | null;
  custom: CustomWord | null;
  note: WordNote | null;
}

export function wordDetailTables(db: WordFlowDatabase) {
  return [db.dictionaryImports, db.dictionary, db.customWords, db.wordNotes];
}

export function wordIdentityTables(db: WordFlowDatabase) {
  return [
    ...wordDetailTables(db), db.wordbookMembers, db.recallCards, db.spellingCards,
    db.recallReviews, db.spellingReviews, db.learningSessions,
  ];
}

function withoutVersion({ version: _version, ...entry }: DictionaryEntry & { version: string }): DictionaryEntry {
  return entry;
}

/** Read in a caller-owned transaction that includes wordDetailTables. */
export async function readWordDetails(db: WordFlowDatabase, ids: readonly WordId[]): Promise<WordDetails[]> {
  if (!ids.length) return [];

  const version = (await db.dictionaryImports.get('builtin'))?.activeVersion;
  const keys = [...ids];
  const [dictionaryRows, customRows, notes] = await Promise.all([
    version ? db.dictionary.bulkGet(keys.map((id) => [version, id])) : [],
    db.customWords.bulkGet(keys),
    db.wordNotes.bulkGet(keys),
  ]);

  return keys.map((wordId, index) => {
    const stored = dictionaryRows[index];
    const dictionary = stored ? withoutVersion(stored) : null;
    return {
      wordId,
      word: dictionary?.word ?? customRows[index]?.word ?? getWordSpelling(wordId),
      dictionary,
      custom: customRows[index] ?? null,
      note: notes[index] ?? null,
    };
  });
}

/** Read in a caller-owned transaction that includes wordIdentityTables. */
export async function readWordCandidates(db: WordFlowDatabase, words: readonly string[]): Promise<Map<string, WordId[]>> {
  const matches = new Map(words.map((word) => [normalizeWordForMatch(word), new Set<WordId>()]));
  if (!matches.size) return new Map();

  const addIdentity = (id: WordId) => {
    matches.get(normalizeWordForMatch(getWordSpelling(id)))?.add(id);
  };
  const version = (await db.dictionaryImports.get('builtin'))?.activeVersion;
  const matchKeys = [...matches.keys()];
  await Promise.all([
    version ? db.dictionary.where('[version+normalizedWord]')
      .anyOf(matchKeys.map((key) => [version, key]))
      .eachPrimaryKey((key) => addIdentity((key as [string, WordId])[1])) : undefined,
    db.customWords.where('normalizedWord').anyOf(matchKeys).eachPrimaryKey((key) => addIdentity(key as WordId)),
    db.wordbookMembers.orderBy('wordId').eachUniqueKey((key) => addIdentity(key as WordId)),
    db.wordNotes.toCollection().eachPrimaryKey(addIdentity),
    db.recallCards.toCollection().eachPrimaryKey(addIdentity),
    db.spellingCards.toCollection().eachPrimaryKey(addIdentity),
    db.recallReviews.orderBy('[wordId+reviewedAt]').eachUniqueKey((key) => addIdentity((key as [WordId, number])[0])),
    db.spellingReviews.orderBy('[wordId+reviewedAt]').eachUniqueKey((key) => addIdentity((key as [WordId, number])[0])),
    db.learningSessions.each((session) => {
      if (session.mode === 'recall') {
        for (const item of session.queue) addIdentity(item.wordId);
      } else {
        for (const id of session.queue) addIdentity(id);
      }
    }),
  ]);

  return new Map([...matches].map(([key, ids]) => [key, [...ids].sort()]));
}

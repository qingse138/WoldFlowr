import { Dexie, type EntityTable, type Table } from 'dexie';
import type {
  AppSettings,
  CustomWord,
  DailyPlan,
  DictionaryEntry,
  LearningSession,
  RecallCard,
  RecallReview,
  SpellingCard,
  SpellingReview,
  Wordbook,
  WordbookId,
  WordbookMember,
  WordId,
  WordNote,
} from '../types';
import type { ConsolidationRating, ConsolidationSession } from '../types/consolidation';
import type { DictionaryImportState } from './dictionary-import';
import { databaseName } from './version';

interface StoredDictionaryEntry extends DictionaryEntry {
  version: string;
}

const userSchema = {
  customWords: 'id, normalizedWord',
  wordNotes: 'wordId',
  wordbooks: 'id',
  wordbookMembers: '[wordbookId+wordId], [wordbookId+position], wordId',
  recallCards: 'wordId, fsrs.dueAt',
  recallReviews: 'id, [wordId+reviewedAt], [sessionId+reviewedAt], studyDate',
  spellingCards: 'wordId, fsrs.dueAt',
  spellingReviews: 'id, [wordId+reviewedAt], [sessionId+reviewedAt], studyDate',
  dailyPlans: 'studyDate',
  learningSessions: 'id, studyDate, [mode+scope+status+updatedAt], [wordbookId+mode+scope+status+updatedAt]',
  settings: 'id',
};

const consolidationSchema = {
  consolidationSessions: 'id, [wordbookId+studyDate+updatedAt]',
  consolidationRatings: 'id, [sessionId+position], studyDate',
};
const v2UserTables = Object.keys(userSchema) as Array<keyof typeof userSchema>;
const v2Store = (name: keyof typeof userSchema) => `user2_${name}`;
const retiredKey = '__wordflowRetiredKey';
const currentUserSchema = { ...userSchema, ...consolidationSchema };
export type UserTableName = keyof typeof currentUserSchema;
export const userTableNames = Object.keys(currentUserSchema) as UserTableName[];
export const userStore = (name: UserTableName) => `user3_${name}`;
export const runtimeStoreName = 'runtimeState3';
const initialRuntimeState = { id: 'generation' as const, value: 0 };

export class DatabaseMigrationPending extends Error {}

function retireLegacyStores(transaction: IDBTransaction, names: readonly string[]) {
  const native = transaction.db;
  for (const name of names) {
    const legacy = transaction.objectStore(name);
    const indexes = Array.from(legacy.indexNames, indexName => {
      const { keyPath, unique, multiEntry } = legacy.index(indexName);
      return { indexName, keyPath, unique, multiEntry };
    });
    native.deleteObjectStore(name);
    // The shipped v1 writers supply inline business keys. An empty store with
    // a different key path makes those writes fail even after Dexie reopens v2.
    const retired = native.createObjectStore(name, { keyPath: retiredKey });
    for (const { indexName, keyPath, unique, multiEntry } of indexes) {
      retired.createIndex(indexName, keyPath, { unique, multiEntry });
    }
  }
}

export class WordFlowDatabase extends Dexie {
  declare dictionary: Table<StoredDictionaryEntry, [string, WordId]>;
  declare dictionaryImports: EntityTable<DictionaryImportState, 'id'>;
  get runtimeState(): EntityTable<{ id: 'generation'; value: number }, 'id'> { return this.table(runtimeStoreName); }
  get customWords(): EntityTable<CustomWord, 'id'> { return this.table(userStore('customWords')); }
  get wordNotes(): EntityTable<WordNote, 'wordId'> { return this.table(userStore('wordNotes')); }
  get wordbooks(): EntityTable<Wordbook, 'id'> { return this.table(userStore('wordbooks')); }
  get wordbookMembers(): Table<WordbookMember, [WordbookId, WordId]> { return this.table(userStore('wordbookMembers')); }
  get recallCards(): EntityTable<RecallCard, 'wordId'> { return this.table(userStore('recallCards')); }
  get recallReviews(): EntityTable<RecallReview, 'id'> { return this.table(userStore('recallReviews')); }
  get spellingCards(): EntityTable<SpellingCard, 'wordId'> { return this.table(userStore('spellingCards')); }
  get spellingReviews(): EntityTable<SpellingReview, 'id'> { return this.table(userStore('spellingReviews')); }
  get dailyPlans(): EntityTable<DailyPlan, 'studyDate'> { return this.table(userStore('dailyPlans')); }
  get learningSessions(): EntityTable<LearningSession, 'id'> { return this.table(userStore('learningSessions')); }
  get settings(): EntityTable<AppSettings, 'id'> { return this.table(userStore('settings')); }
  get consolidationSessions(): EntityTable<ConsolidationSession, 'id'> { return this.table(userStore('consolidationSessions')); }
  get consolidationRatings(): EntityTable<ConsolidationRating, 'id'> { return this.table(userStore('consolidationRatings')); }

  /** Describe the already-installed v2 stores when Dexie compares the upgrade source. */
  matchInstalledV2Schema() {
    // Dexie diffs the installed schema against the equal-version declaration
    // before advancing to v3. The shipped v2 content upgrade already retired
    // these key paths. Keep the original registration for the v1 upgrade path.
    this.version(2).stores(Object.fromEntries(v2UserTables.map(name => [
      name, userSchema[name].replace(/^[^,]+/u, retiredKey),
    ])));
  }

  constructor(name = databaseName, canMigrate?: () => boolean) {
    super(name, { autoOpen: !canMigrate });

    this.version(1).stores({
      dictionary: '[version+id], [version+normalizedWord]',
      dictionaryImports: 'id',
      ...userSchema,
    });
    this.version(2).stores({
      ...Object.fromEntries(v2UserTables.map(name => [v2Store(name), userSchema[name]])),
      runtimeState: 'id',
    }).upgrade(async tx => {
      if (canMigrate && !canMigrate()) throw new DatabaseMigrationPending();
      for (const name of v2UserTables) {
        const rows = await tx.table(name).toArray();
        if (rows.length) await tx.table(v2Store(name)).bulkAdd(rows);
      }
      retireLegacyStores(tx.idbtrans, v2UserTables);
      await tx.table('runtimeState').add(initialRuntimeState);
    });
    this.version(3).stores({
      ...Object.fromEntries(userTableNames.map(name => [userStore(name), currentUserSchema[name]])),
      [runtimeStoreName]: 'id',
    }).upgrade(async tx => {
      if (canMigrate && !canMigrate()) throw new DatabaseMigrationPending();
      const generation = await tx.table('runtimeState').get('generation');
      if (!generation || !Number.isSafeInteger(generation.value) || generation.value < 0) {
        throw new Error('Invalid WordFlow v2 data generation');
      }
      for (const name of v2UserTables) {
        const rows = await tx.table(v2Store(name)).toArray();
        if (rows.length) await tx.table(userStore(name)).bulkAdd(rows);
      }
      await tx.table(runtimeStoreName).add(generation);
      retireLegacyStores(tx.idbtrans, [...v2UserTables.map(v2Store), 'runtimeState']);
    });
    this.on('populate', tx => {
      retireLegacyStores(tx.idbtrans, [...v2UserTables, ...v2UserTables.map(v2Store), 'runtimeState']);
      return tx.table(runtimeStoreName).add(initialRuntimeState);
    });
  }
}

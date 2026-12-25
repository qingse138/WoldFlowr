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
const v3Store = (name: UserTableName) => `user3_${name}`;
export const userStore = (name: UserTableName) => `user4_${name}`;
export const runtimeStoreName = 'runtimeState4';
const v3RuntimeStoreName = 'runtimeState3';
const migrationCopyBatchSize = 2_000;
const initialRuntimeState = { id: 'generation' as const, value: 0 };
const dictionarySchema = { dictionary: '[version+id], [version+normalizedWord]', dictionaryImports: 'id' };
const v2StorageSchema = { ...Object.fromEntries(v2UserTables.map(name => [v2Store(name), userSchema[name]])), runtimeState: 'id' };
const v3StorageSchema = {
  ...Object.fromEntries(userTableNames.map(name => [v3Store(name), currentUserSchema[name]])),
  [v3RuntimeStoreName]: 'id',
};
const v4StorageSchema = {
  ...Object.fromEntries(userTableNames.map(name => [userStore(name), currentUserSchema[name]])),
  [runtimeStoreName]: 'id',
};

function retiredSchema(schema: Record<string, string>) {
  return Object.fromEntries(Object.entries(schema).map(([name, spec]) => [name, spec.replace(/^[^,]+/u, retiredKey)]));
}

const retiredV1Schema = retiredSchema(userSchema);
const retiredV2Schema = retiredSchema(v2StorageSchema);
const retiredV3Schema = retiredSchema(v3StorageSchema);

function installedSchema(version: number): Record<string, string> {
  switch (version) {
    case 10: return { ...dictionarySchema, ...userSchema };
    case 20: return { ...dictionarySchema, ...retiredV1Schema, ...v2StorageSchema };
    case 30: return { ...dictionarySchema, ...retiredV1Schema, ...retiredV2Schema, ...v3StorageSchema };
    case 40: return { ...dictionarySchema, ...retiredV1Schema, ...retiredV2Schema, ...retiredV3Schema, ...v4StorageSchema };
    default: throw new Error(`Unrecognized WordFlow database version ${version}`);
  }
}

function matchesKeyPath(actual: string | string[] | null, expected: string) {
  return Array.isArray(actual) ? `[${actual.join('+')}]` === expected : actual === expected;
}

function identifyInstalledWorkspace(connection: IDBDatabase) {
  const schema = installedSchema(connection.version);
  const names = Object.keys(schema);
  if (names.length !== connection.objectStoreNames.length || names.some(name => !connection.objectStoreNames.contains(name))) {
    throw new Error('Unrecognized WordFlow database stores');
  }
  const metadata = connection.transaction(names, 'readonly');
  for (const [name, spec] of Object.entries(schema)) {
    const [key, ...indexes] = spec.split(',').map(part => part.trim());
    const store = metadata.objectStore(name);
    if (store.autoIncrement || !matchesKeyPath(store.keyPath, key) || store.indexNames.length !== indexes.length ||
        indexes.some(index => !store.indexNames.contains(index))) throw new Error(`Unrecognized WordFlow store ${name}`);
    for (const index of indexes) {
      const native = store.index(index);
      if (native.unique || native.multiEntry || !matchesKeyPath(native.keyPath, index)) {
        throw new Error(`Unrecognized WordFlow index ${name}.${index}`);
      }
    }
  }
  return connection.version;
}

/** Inspect the installed stores after the Worker has granted safe cutover. */
export function probeInstalledWorkspace(name = databaseName, factory: IDBFactory = indexedDB): Promise<number | null> {
  return new Promise((resolve, reject) => {
    // An unversioned open inspects an existing database without requesting an upgrade.
    const request = factory.open(name);
    let abortedCreation = false;
    request.onupgradeneeded = event => {
      // A missing database would be created at native version 1. Abort it and
      // report absence only once IndexedDB confirms the rollback.
      abortedCreation = event.oldVersion === 0;
      request.transaction!.abort();
    };
    request.onerror = () => {
      if (abortedCreation && request.error?.name === 'AbortError') resolve(null);
      else reject(request.error);
    };
    request.onsuccess = () => {
      const connection = request.result;
      try {
        resolve(identifyInstalledWorkspace(connection));
      } catch (error) {
        reject(error);
      } finally {
        connection.close();
      }
    };
  });
}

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

async function copyTableInBatches(source: Table, target: Table): Promise<number> {
  const keys = await source.toCollection().primaryKeys();
  let copied = 0;
  for (let start = 0; start < keys.length; start += migrationCopyBatchSize) {
    const chunkKeys = keys.slice(start, start + migrationCopyBatchSize);
    const rows = (await source.bulkGet(chunkKeys)).filter(row => row !== undefined);
    if (rows.length !== chunkKeys.length) {
      throw new Error(`WordFlow v4 migration missing rows on ${source.name}`);
    }
    await target.bulkAdd(rows);
    copied += rows.length;
  }
  return copied;
}

export class WordFlowDatabase extends Dexie {
  private matchedV2 = false;
  private matchedV3 = false;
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
    if (this.matchedV2) return;
    this.matchedV2 = true;
    // Dexie diffs the installed schema against the equal-version declaration
    // before advancing to v3/v4. The shipped v2 content upgrade already retired
    // these key paths. Keep the original registration for the v1 upgrade path.
    this.version(2).stores(retiredV1Schema);
  }

  /** Describe the already-installed v3 stores when Dexie compares the upgrade source. */
  matchInstalledV3Schema() {
    if (this.matchedV3) return;
    this.matchedV3 = true;
    // The shipped v3 content upgrade already retired both v1 and v2 key paths.
    // Keep the original registrations for v1/v2 upgrade paths.
    this.version(3).stores({ ...retiredV1Schema, ...retiredV2Schema });
  }

  constructor(name = databaseName, canMigrate?: () => boolean) {
    super(name, { autoOpen: !canMigrate });

    this.version(1).stores({ ...dictionarySchema, ...userSchema });
    this.version(2).stores(v2StorageSchema).upgrade(async tx => {
      if (canMigrate && !canMigrate()) throw new DatabaseMigrationPending();
      for (const name of v2UserTables) {
        const rows = await tx.table(name).toArray();
        if (rows.length) await tx.table(v2Store(name)).bulkAdd(rows);
      }
      retireLegacyStores(tx.idbtrans, v2UserTables);
      await tx.table('runtimeState').add(initialRuntimeState);
    });
    this.version(3).stores(v3StorageSchema).upgrade(async tx => {
      if (canMigrate && !canMigrate()) throw new DatabaseMigrationPending();
      const generation = await tx.table('runtimeState').get('generation');
      if (!generation || !Number.isSafeInteger(generation.value) || generation.value < 0) {
        throw new Error('Invalid WordFlow v2 data generation');
      }
      for (const name of v2UserTables) {
        const rows = await tx.table(v2Store(name)).toArray();
        if (rows.length) await tx.table(v3Store(name)).bulkAdd(rows);
      }
      await tx.table(v3RuntimeStoreName).add(generation);
      retireLegacyStores(tx.idbtrans, [...v2UserTables.map(v2Store), 'runtimeState']);
    });
    this.version(4).stores(v4StorageSchema).upgrade(async tx => {
      if (canMigrate && !canMigrate()) throw new DatabaseMigrationPending();
      const generation = await tx.table(v3RuntimeStoreName).get('generation');
      if (!generation || !Number.isSafeInteger(generation.value) || generation.value < 0) {
        throw new Error('Invalid WordFlow v3 data generation');
      }
      for (const name of userTableNames) {
        const sourceTable = tx.table(v3Store(name));
        const targetTable = tx.table(userStore(name));
        const expectedCount = await sourceTable.count();
        const copiedCount = await copyTableInBatches(sourceTable, targetTable);
        const actualCount = await targetTable.count();
        if (copiedCount !== expectedCount || actualCount !== expectedCount) {
          throw new Error(`WordFlow v4 migration count mismatch on ${name}`);
        }
      }
      await tx.table(runtimeStoreName).add(generation);
      const copiedGeneration = await tx.table(runtimeStoreName).get('generation');
      if (!copiedGeneration || copiedGeneration.value !== generation.value) {
        throw new Error('WordFlow v4 migration failed to preserve data generation');
      }
      retireLegacyStores(tx.idbtrans, [...userTableNames.map(v3Store), v3RuntimeStoreName]);
    });
    this.on('populate', tx => {
      retireLegacyStores(tx.idbtrans, [
        ...v2UserTables,
        ...v2UserTables.map(v2Store),
        'runtimeState',
        ...userTableNames.map(v3Store),
        v3RuntimeStoreName,
      ]);
      return tx.table(runtimeStoreName).add(initialRuntimeState);
    });
  }
}

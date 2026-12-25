import { Dexie } from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWordId } from '../lib/word-identity';
import type { FsrsCardState, LearningSession } from '../types';
import {
  DatabaseMigrationPending,
  probeInstalledWorkspace,
  runtimeStoreName,
  userStore,
  userTableNames,
  WordFlowDatabase,
} from './database';

// Store definitions from the shipped v1/v2/v3 builds.
const v1 = {
  dictionary: '[version+id], [version+normalizedWord]', dictionaryImports: 'id',
  customWords: 'id, normalizedWord', wordNotes: 'wordId', wordbooks: 'id',
  wordbookMembers: '[wordbookId+wordId], [wordbookId+position], wordId',
  recallCards: 'wordId, fsrs.dueAt', recallReviews: 'id, [wordId+reviewedAt], [sessionId+reviewedAt], studyDate',
  spellingCards: 'wordId, fsrs.dueAt', spellingReviews: 'id, [wordId+reviewedAt], [sessionId+reviewedAt], studyDate',
  dailyPlans: 'studyDate', settings: 'id',
  learningSessions: 'id, studyDate, [mode+scope+status+updatedAt], [wordbookId+mode+scope+status+updatedAt]',
};
const v2Stores = Object.fromEntries(Object.entries(v1).filter(([name]) => !name.startsWith('dictionary'))
  .map(([name, schema]) => [`user2_${name}`, schema]));
const v3Schema = {
  ...Object.fromEntries(Object.entries(v1).filter(([name]) => !name.startsWith('dictionary'))),
  consolidationSessions: 'id, [wordbookId+studyDate+updatedAt]',
  consolidationRatings: 'id, [sessionId+position], studyDate',
};
const v3Stores = Object.fromEntries(Object.entries(v3Schema).map(([name, schema]) => [`user3_${name}`, schema]));
const retiredV1 = Object.fromEntries(Object.entries(v1).map(([name, schema]) => [name,
  name.startsWith('dictionary') ? schema : schema.replace(/^[^,]+/u, '__wordflowRetiredKey')]));
const retiredV2 = Object.fromEntries(
  Object.entries({ ...v2Stores, runtimeState: 'id' }).map(([name, schema]) => [
    name,
    schema.replace(/^[^,]+/u, '__wordflowRetiredKey'),
  ]),
);

function snapshotSchema(connection: IDBDatabase) {
  const names = Array.from(connection.objectStoreNames).sort();
  const tx = connection.transaction(names, 'readonly');
  return {
    version: connection.version,
    stores: names.map(name => {
      const store = tx.objectStore(name);
      return {
        name,
        keyPath: store.keyPath,
        autoIncrement: store.autoIncrement,
        indexes: Array.from(store.indexNames).sort().map(indexName => {
          const index = store.index(indexName);
          return {
            name: indexName,
            keyPath: index.keyPath,
            unique: index.unique,
            multiEntry: index.multiEntry,
          };
        }),
      };
    }),
  };
}

describe('WordFlow database', () => {
  let db: WordFlowDatabase;

  beforeEach(() => {
    db = new WordFlowDatabase('WordFlow-test');
  });

  afterEach(async () => {
    await db.delete();
  });

  it('DB-1: opens v4 with all retired legacy stores, isolated user4 stores and generation metadata', async () => {
    await db.open();

    expect(db.isOpen()).toBe(true);
    expect(db.verno).toBe(4);
    expect(db.backendDB().version).toBe(40);
    expect(Array.from(db.backendDB().objectStoreNames).sort())
      .toEqual([
        ...Object.keys(v1),
        ...Object.keys(v2Stores),
        ...Object.keys(v3Stores),
        ...userTableNames.map(userStore),
        'runtimeState',
        'runtimeState3',
        runtimeStoreName,
      ].sort());
    expect(await db.runtimeState.get('generation')).toEqual({ id: 'generation', value: 0 });
    db.close();
    await expect(probeInstalledWorkspace(db.name)).resolves.toBe(40);
  });

  it('DB-2: rolls back all schema and data changes on v1 -> v4 failure and succeeds cleanly afterward', async () => {
    const legacy = new Dexie(db.name);
    legacy.version(1).stores(v1);
    const book = { id: 'saved', name: 'Saved', createdAt: 100 };
    await legacy.table('wordbooks').add(book);
    legacy.close();
    const blocked = new WordFlowDatabase(db.name, () => false);
    await expect(blocked.open()).rejects.toBeInstanceOf(DatabaseMigrationPending);
    const add = IDBObjectStore.prototype.add;
    const failure = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, value, key) {
      if (this.name === 'runtimeState') throw new Error('generation creation failed');
      return add.call(this, value, key);
    });
    try {
      await expect(db.open()).rejects.toThrow('generation creation failed');
    } finally {
      failure.mockRestore();
    }
    try {
      await legacy.open();
      expect(legacy.backendDB().version).toBe(10);
      expect(Array.from(legacy.backendDB().objectStoreNames).sort()).toEqual(Object.keys(v1).sort());
      expect(legacy.backendDB().transaction('wordbooks').objectStore('wordbooks').keyPath).toBe('id');
      expect(await legacy.table('wordbooks').toArray()).toEqual([book]);
    } finally {
      legacy.close();
    }
    await db.open();
    expect(db.backendDB().version).toBe(40);
    expect(await db.wordbooks.toArray()).toEqual([book]);
    expect(await db.runtimeState.get('generation')).toEqual({ id: 'generation', value: 0 });
    await legacy.open();
    try {
      expect(legacy.backendDB().version).toBe(40);
      await expect(legacy.table('wordbooks').add(book)).rejects.toMatchObject({ name: 'DataError' });
      expect(await legacy.table('wordbooks').count()).toBe(0);
      expect(await db.wordbooks.toArray()).toEqual([book]);
    } finally {
      legacy.close();
    }
  });

  it('DB-3: migrates v2 -> v4 preserving generation, rolls back failed copy, and retires v2/v3 write keys', async () => {
    const legacy = new Dexie(db.name);
    legacy.version(2).stores({ ...retiredV1, ...v2Stores, runtimeState: 'id' });
    const rows = new Map(Object.entries(v2Stores).map(([name, schema]) => {
      const keys = schema.split(',')[0].replace(/[\[\]]/gu, '').split('+');
      return [name, { ...Object.fromEntries(keys.map(key => [key, `saved-${key}`])), marker: name }];
    }));
    await Promise.all([...rows].map(([name, row]) => legacy.table(name).add(row)));
    await legacy.table('runtimeState').add({ id: 'generation', value: 7 });
    await legacy.table('dictionaryImports').add({ id: 'device-only' });
    const isolatedRow = { __wordflowRetiredKey: 'isolated', name: 'Preserved in v1 store' };
    await legacy.table('wordbooks').add(isolatedRow);
    legacy.close();

    const blocked = new WordFlowDatabase(db.name, () => false);
    blocked.matchInstalledV2Schema();
    db.matchInstalledV2Schema();
    await expect(blocked.open()).rejects.toBeInstanceOf(DatabaseMigrationPending);
    const add = IDBObjectStore.prototype.add;
    const failure = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, value, key) {
      if (this.name === 'user3_wordbooks') throw new Error('v3 copy failed');
      return add.call(this, value, key);
    });
    try {
      await expect(db.open()).rejects.toThrow('v3 copy failed');
    } finally {
      failure.mockRestore();
    }
    await legacy.open();
    expect(legacy.backendDB().version).toBe(20);
    for (const [name, row] of rows) expect(await legacy.table(name).toArray()).toEqual([row]);
    legacy.close();

    await db.open();
    expect(db.backendDB().version).toBe(40);
    expect(await db.runtimeState.get('generation')).toEqual({ id: 'generation', value: 7 });
    expect(await db.dictionaryImports.count()).toBe(1);
    expect(await db.consolidationSessions.count()).toBe(0);
    expect(await db.consolidationRatings.count()).toBe(0);
    await legacy.open();
    try {
      expect(legacy.backendDB().version).toBe(40);
      expect(await legacy.table('runtimeState').get('generation')).toBeUndefined();
      expect(await legacy.table('wordbooks').toArray()).toEqual([isolatedRow]);
      for (const [name, row] of rows) {
        expect(await db.table(name.replace('user2_', 'user4_')).toArray()).toEqual([row]);
        expect(await legacy.table(name).count()).toBe(0);
        await expect(legacy.table(name).add(row)).rejects.toMatchObject({ name: 'DataError' });
      }
    } finally {
      legacy.close();
    }
  });

  it('DB-4..7, DB-14, DB-15: migrates real v3 -> v4 across all 13 stores, preserves generation/dictionary/special values, retires v3, and reopens cleanly', async () => {
    const legacy = new Dexie(db.name);
    legacy.version(3).stores({ ...retiredV1, ...retiredV2, ...v3Stores, runtimeState3: 'id' });
    const specialWordId = createWordId('café-naïve');
    const unicodeWordId = createWordId('coöperate');
    const seedRows: Record<string, unknown[]> = {
      user3_customWords: [
        // Omitted optional fields (import placeholder) vs explicit undefined vs explicit string & Unicode/emoji
        { id: specialWordId, word: 'café-naïve', normalizedWord: 'café-naïve', translation: '' },
        {
          id: unicodeWordId,
          word: 'coöperate',
          normalizedWord: 'coöperate',
          translation: '合作 🤝',
          definition: undefined,
          phonetic: '/kəʊˈɒpəreɪt/',
          partOfSpeech: '',
        },
      ],
      user3_wordNotes: [{ wordId: specialWordId, text: '第一行\n"quoted" =SUM(A1)', examples: ['Café naïve — élan'], updatedAt: 1234 }],
      user3_wordbooks: [{ id: 'book-v3', name: '考研词本 · 2026 🚀', createdAt: 500 }],
      user3_wordbookMembers: [
        { wordbookId: 'book-v3', wordId: specialWordId, position: 0 },
        { wordbookId: 'book-v3', wordId: unicodeWordId, position: 1 },
      ],
      user3_recallCards: [{
        wordId: specialWordId,
        fsrs: {
          state: 'review', dueAt: 5000, lastReviewAt: 1000, stability: 2.5, difficulty: 4.1,
          elapsedDays: 0, scheduledDays: 4, learningSteps: 0, reps: 1, lapses: 0,
        },
        firstLearnedAt: 1000, learningCount: 1, reviewCount: 0,
      }],
      user3_recallReviews: [{
        id: 'rr-1', wordId: specialWordId, sessionId: 'rs-1', studyDate: '2026-12-20',
        reviewedAt: 1000, task: 'new', rating: 'Good',
      }],
      user3_spellingCards: [{
        wordId: specialWordId,
        fsrs: {
          state: 'learning', dueAt: 2000, lastReviewAt: 1100, stability: 1.2, difficulty: 5.0,
          elapsedDays: 0, scheduledDays: 0, learningSteps: 1, reps: 1, lapses: 0,
        },
        status: 'correct',
        consecutiveFirstTryWithoutHints: 1,
      }],
      user3_spellingReviews: [{
        id: 'sr-1', wordId: specialWordId, sessionId: 'ss-1', studyDate: '2026-12-20',
        reviewedAt: 1100, rating: 'Good',
      }],
      user3_dailyPlans: [{ studyDate: '2026-12-20', newWordTarget: 25, reviewTarget: 80, spellingTarget: 15 }],
      user3_learningSessions: [{
        id: 'ss-1', studyDate: '2026-12-20', wordbookId: 'book-v3', scope: 'wordbook', mode: 'spelling',
        spellingMode: 'dictation', queue: [specialWordId, unicodeWordId], position: 1, status: 'active',
        completedAt: null, startedAt: 1000, updatedAt: 1100, activeDurationMs: 600,
      }],
      user3_settings: [{
        id: 'app', activeWordbookId: 'book-v3', reviewAcrossWordbooks: false, defaultDailyTargets: null,
        desiredRetention: 0.9, dayBoundaryMinutes: 240, pronunciation: 'en-GB', theme: 'system',
        backupReminderDays: 7, lastBackupAt: null,
      }],
      user3_consolidationSessions: [{
        id: 'cs-1', wordbookId: 'book-v3', studyDate: '2026-12-20', selection: 'all', order: 'wordbook',
        snapshot: [{ wordId: specialWordId, firstLearnedAt: 1000, tasks: ['new'] }],
        pending: [specialWordId], repeating: [], position: 0, lastWordId: null, continuedWordId: null,
        startedAt: 1200, updatedAt: 1200, completedAt: null, activeDurationMs: 0,
      }],
      user3_consolidationRatings: [{
        id: 'cr-1', wordId: specialWordId, sessionId: 'cs-old', position: 0, rating: 'Again',
        studyDate: '2026-12-19', ratedAt: 900, activeDurationMs: 300,
      }],
    };
    for (const [storeName, rows] of Object.entries(seedRows)) {
      await legacy.table(storeName).bulkAdd(rows);
    }
    await legacy.table('runtimeState3').add({ id: 'generation', value: 19 });
    const dictEntry = {
      version: 'dict-v1', id: specialWordId, word: 'café-naïve', normalizedWord: 'café-naïve',
      phonetic: '', translation: '咖啡', definition: '', partOfSpeech: '', inflections: [], tags: [],
      collins: 0, oxford: false,
    };
    const dictImport = {
      id: 'builtin', activeVersion: 'dict-v1', pendingVersion: null, expectedShards: [], committedShards: [],
    };
    await legacy.table('dictionary').add(dictEntry);
    await legacy.table('dictionaryImports').add(dictImport);
    const isolatedV1 = { __wordflowRetiredKey: 'iso-v1', marker: 'v1' };
    const isolatedV2 = { __wordflowRetiredKey: 'iso-v2', marker: 'v2' };
    await legacy.table('wordbooks').add(isolatedV1);
    await legacy.table('user2_wordbooks').add(isolatedV2);
    legacy.close();

    // Probe detects native version 30 before migration
    await expect(probeInstalledWorkspace(db.name)).resolves.toBe(30);

    const blocked = new WordFlowDatabase(db.name, () => false);
    blocked.matchInstalledV3Schema();
    blocked.matchInstalledV3Schema(); // idempotent call
    await expect(blocked.open()).rejects.toBeInstanceOf(DatabaseMigrationPending);

    db.matchInstalledV3Schema();
    await db.open();
    expect(db.backendDB().version).toBe(40);
    expect(await db.runtimeState.get('generation')).toEqual({ id: 'generation', value: 19 });
    expect(await db.dictionary.toArray()).toEqual([dictEntry]);
    expect(await db.dictionaryImports.toArray()).toEqual([dictImport]);

    // DB-5 & DB-15: Exact row-by-row, field-by-field parity across all 13 user tables
    for (const name of userTableNames) {
      const migrated = await db.table(userStore(name)).toArray();
      expect(migrated).toEqual(seedRows[`user3_${name}`]);
    }
    const migratedCustom = await db.customWords.toArray();
    const placeholder = migratedCustom.find(row => row.id === specialWordId)!;
    const explicitRow = migratedCustom.find(row => row.id === unicodeWordId)!;
    expect(Object.hasOwn(placeholder, 'definition')).toBe(false);
    expect(Object.hasOwn(explicitRow, 'definition')).toBe(true);
    expect(explicitRow.definition).toBeUndefined();
    expect(explicitRow.translation).toBe('合作 🤝');

    // Old v3 stores are retired and reject legacy business key writes; isolated v1/v2 preserved
    await legacy.open();
    try {
      expect(legacy.backendDB().version).toBe(40);
      expect(await legacy.table('runtimeState3').get('generation')).toBeUndefined();
      expect(await legacy.table('wordbooks').toArray()).toEqual([isolatedV1]);
      expect(await legacy.table('user2_wordbooks').toArray()).toEqual([isolatedV2]);
      for (const name of userTableNames) {
        expect(await legacy.table(`user3_${name}`).count()).toBe(0);
        await expect(legacy.table(`user3_${name}`).add(seedRows[`user3_${name}`][0])).rejects.toMatchObject({
          name: 'DataError',
        });
      }
      await expect(legacy.table('runtimeState3').put({ id: 'generation', value: 20 })).rejects.toMatchObject({
        name: 'DataError',
      });
    } finally {
      legacy.close();
    }

    // DB-14: Reopening an already-migrated v4 database does not re-run migration or mutate generation
    db.close();
    const reopened = new WordFlowDatabase(db.name, () => false);
    await reopened.open();
    try {
      expect(reopened.backendDB().version).toBe(40);
      expect(await reopened.runtimeState.get('generation')).toEqual({ id: 'generation', value: 19 });
      expect(await reopened.wordbooks.toArray()).toEqual(seedRows.user3_wordbooks);
    } finally {
      reopened.close();
    }
  });

  it('DB-8..11: rolls back v3 -> v4 cleanly on mid-copy failure, retirement failure, and QuotaExceededError, then succeeds on retry', async () => {
    const legacy = new Dexie(db.name);
    legacy.version(3).stores({ ...retiredV1, ...retiredV2, ...v3Stores, runtimeState3: 'id' });
    const book = { id: 'b-rollback', name: '回滚验证', createdAt: 777 };
    const setting = {
      id: 'app', activeWordbookId: 'b-rollback', reviewAcrossWordbooks: false, defaultDailyTargets: null,
      desiredRetention: 0.9, dayBoundaryMinutes: 240, pronunciation: 'en-GB', theme: 'system',
      backupReminderDays: 7, lastBackupAt: null,
    };
    await legacy.table('user3_wordbooks').add(book);
    await legacy.table('user3_settings').add(setting);
    await legacy.table('runtimeState3').add({ id: 'generation', value: 12 });
    legacy.close();

    // DB-8: Mid-copy failure on user4_settings
    const add = IDBObjectStore.prototype.add;
    const copyFail = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, value, key) {
      if (this.name === userStore('settings')) throw new Error('v4 mid-copy failure');
      return add.call(this, value, key);
    });
    const attempt1 = new WordFlowDatabase(db.name);
    attempt1.matchInstalledV3Schema();
    try {
      await expect(attempt1.open()).rejects.toThrow('v4 mid-copy failure');
    } finally {
      copyFail.mockRestore();
      attempt1.close();
    }

    // DB-9: Failure during legacy store retirement
    const delStore = IDBDatabase.prototype.deleteObjectStore;
    const retireFail = vi.spyOn(IDBDatabase.prototype, 'deleteObjectStore').mockImplementation(function (this: IDBDatabase, name: string) {
      if (name === 'runtimeState3') throw new Error('retire legacy store failure');
      return delStore.call(this, name);
    });
    const attempt2 = new WordFlowDatabase(db.name);
    attempt2.matchInstalledV3Schema();
    try {
      await expect(attempt2.open()).rejects.toThrow('retire legacy store failure');
    } finally {
      retireFail.mockRestore();
      attempt2.close();
    }

    // DB-10: Simulated QuotaExceededError during v4 copy
    const quotaFail = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, value, key) {
      if (this.name === userStore('wordbooks')) {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      }
      return add.call(this, value, key);
    });
    const attempt3 = new WordFlowDatabase(db.name);
    attempt3.matchInstalledV3Schema();
    try {
      await expect(attempt3.open()).rejects.toMatchObject({ name: 'QuotaExceededError' });
    } finally {
      quotaFail.mockRestore();
      attempt3.close();
    }

    // DB-11: Original v3 database remains 100% intact after all 3 failures
    await expect(probeInstalledWorkspace(db.name)).resolves.toBe(30);
    await legacy.open();
    try {
      expect(legacy.backendDB().version).toBe(30);
      expect(await legacy.table('user3_wordbooks').toArray()).toEqual([book]);
      expect(await legacy.table('user3_settings').toArray()).toEqual([setting]);
      expect(await legacy.table('runtimeState3').get('generation')).toEqual({ id: 'generation', value: 12 });
    } finally {
      legacy.close();
    }

    // Subsequent clean upgrade succeeds completely
    db.matchInstalledV3Schema();
    await db.open();
    expect(db.backendDB().version).toBe(40);
    expect(await db.wordbooks.toArray()).toEqual([book]);
    expect(await db.settings.toArray()).toEqual([setting]);
    expect(await db.runtimeState.get('generation')).toEqual({ id: 'generation', value: 12 });
  });

  it('DB-12: safely rejects v3 -> v4 migration when runtimeState3 generation is missing or invalid', async () => {
    for (const invalidGen of [undefined, { id: 'generation', value: -1 }, { id: 'generation', value: 1.5 }]) {
      const name = `WordFlow-db12-${Math.random().toString(36).slice(2)}`;
      const legacy = new Dexie(name);
      legacy.version(3).stores({ ...retiredV1, ...retiredV2, ...v3Stores, runtimeState3: 'id' });
      await legacy.table('user3_wordbooks').add({ id: 'b1', name: 'Safe', createdAt: 10 });
      if (invalidGen !== undefined) await legacy.table('runtimeState3').add(invalidGen);
      legacy.close();

      const target = new WordFlowDatabase(name);
      target.matchInstalledV3Schema();
      try {
        await expect(target.open()).rejects.toThrow('Invalid WordFlow v3 data generation');
        await legacy.open();
        expect(legacy.backendDB().version).toBe(30);
        expect(await legacy.table('user3_wordbooks').count()).toBe(1);
        legacy.close();
      } finally {
        target.close();
        await Dexie.delete(name);
      }
    }
  });

  it('DB-13: safely rejects unrecognized schema and higher future database versions without clearing data', async () => {
    // Unrecognized schema at version 30
    const badName = 'WordFlow-db13-bad-schema';
    const bad = new Dexie(badName);
    bad.version(3).stores({ unexpectedStore: 'id' });
    await bad.table('unexpectedStore').add({ id: 'keep-me' });
    bad.close();
    try {
      await expect(probeInstalledWorkspace(badName)).rejects.toThrow('Unrecognized WordFlow database stores');
      await bad.open();
      expect(await bad.table('unexpectedStore').get('keep-me')).toEqual({ id: 'keep-me' });
      bad.close();
    } finally {
      await Dexie.delete(badName);
    }

    // Future higher version (native 50): probeInstalledWorkspace must reject without modifying or clearing the DB
    const futureName = 'WordFlow-db13-future-v5';
    const future = new Dexie(futureName);
    future.version(5).stores({ futureStore: 'id' });
    await future.table('futureStore').add({ id: 'future-row' });
    future.close();
    try {
      await expect(probeInstalledWorkspace(futureName)).rejects.toThrow('Unrecognized WordFlow database version 50');
      await future.open();
      expect(future.backendDB().version).toBe(50);
      expect(Array.from(future.backendDB().objectStoreNames)).toEqual(['futureStore']);
      expect(await future.table('futureStore').get('future-row')).toEqual({ id: 'future-row' });
      future.close();
    } finally {
      await Dexie.delete(futureName);
    }
  });

  it('DB-16: converges fresh install, v1 -> v4, v2 -> v4, and v3 -> v4 to the exact same installed v4 schema', async () => {
    const names = {
      fresh: 'WordFlow-db16-fresh',
      fromV1: 'WordFlow-db16-v1',
      fromV2: 'WordFlow-db16-v2',
      fromV3: 'WordFlow-db16-v3',
    };
    try {
      // Seed v1, v2, v3
      const s1 = new Dexie(names.fromV1);
      s1.version(1).stores(v1);
      await s1.open();
      s1.close();

      const s2 = new Dexie(names.fromV2);
      s2.version(2).stores({ ...retiredV1, ...v2Stores, runtimeState: 'id' });
      await s2.table('runtimeState').add({ id: 'generation', value: 1 });
      s2.close();

      const s3 = new Dexie(names.fromV3);
      s3.version(3).stores({ ...retiredV1, ...retiredV2, ...v3Stores, runtimeState3: 'id' });
      await s3.table('runtimeState3').add({ id: 'generation', value: 2 });
      s3.close();

      const dFresh = new WordFlowDatabase(names.fresh);
      const d1 = new WordFlowDatabase(names.fromV1);
      const d2 = new WordFlowDatabase(names.fromV2);
      d2.matchInstalledV2Schema();
      const d3 = new WordFlowDatabase(names.fromV3);
      d3.matchInstalledV3Schema();

      await Promise.all([dFresh.open(), d1.open(), d2.open(), d3.open()]);
      const expectedSchema = snapshotSchema(dFresh.backendDB());
      expect(snapshotSchema(d1.backendDB())).toEqual(expectedSchema);
      expect(snapshotSchema(d2.backendDB())).toEqual(expectedSchema);
      expect(snapshotSchema(d3.backendDB())).toEqual(expectedSchema);

      dFresh.close();
      d1.close();
      d2.close();
      d3.close();

      for (const name of Object.values(names)) {
        await expect(probeInstalledWorkspace(name)).resolves.toBe(40);
      }
    } finally {
      await Promise.all(Object.values(names).map(name => Dexie.delete(name)));
    }
  });

  it('allows a word in multiple books and rejects duplicate membership', async () => {
    const member = { wordbookId: 'book-a', wordId: createWordId('word'), position: 0 };

    await db.wordbookMembers.add(member);
    await db.wordbookMembers.add({ ...member, wordbookId: 'book-b' });

    await expect(db.wordbookMembers.add(member)).rejects.toMatchObject({
      name: 'ConstraintError',
    });
    expect(await db.wordbookMembers.where('wordId').equals(member.wordId).count()).toBe(2);
  });

  it('allows one note per word and retains the last update time', async () => {
    const wordId = createWordId('word');
    const note = { wordId, text: 'original', examples: [], updatedAt: 100 };
    await db.wordNotes.add(note);
    await expect(db.wordNotes.add({ ...note, text: 'duplicate' })).rejects.toMatchObject({
      name: 'ConstraintError',
    });

    const updated = { ...note, text: 'edited', examples: ['Example'], updatedAt: 200 };
    await db.wordNotes.put(updated);
    expect(await db.wordNotes.toArray()).toEqual([updated]);
  });

  it('uses nested due indexes and keeps recall and spelling cards independent', async () => {
    const wordId = createWordId('word');
    const fsrs: FsrsCardState = {
      state: 'review',
      dueAt: 200,
      lastReviewAt: 50,
      stability: 1,
      difficulty: 2,
      elapsedDays: 0,
      scheduledDays: 1,
      learningSteps: 0,
      reps: 1,
      lapses: 0,
    };
    await db.recallCards.add({ wordId, fsrs, firstLearnedAt: 50, learningCount: 1, reviewCount: 0 });
    await db.spellingCards.add({
      wordId,
      fsrs: { ...fsrs, dueAt: 300 },
      status: 'correct',
      consecutiveFirstTryWithoutHints: 1,
    });

    expect(await db.recallCards.where('fsrs.dueAt').belowOrEqual(250).primaryKeys()).toEqual([wordId]);
    expect(await db.spellingCards.where('fsrs.dueAt').belowOrEqual(250).primaryKeys()).toEqual([]);
    expect(await db.spellingCards.where('fsrs.dueAt').equals(300).primaryKeys()).toEqual([wordId]);

    await db.spellingCards.update(wordId, { 'fsrs.dueAt': 400, status: 'incorrect' });
    expect((await db.recallCards.get(wordId))?.fsrs).toEqual(fsrs);
    expect((await db.spellingCards.get(wordId))?.fsrs.dueAt).toBe(400);
  });

  it('restores the latest active cross-book recall and keeps the spelling checkpoint separate', async () => {
    const wordId = createWordId('word');
    const recall = {
      id: 'recall',
      studyDate: '2026-12-08',
      wordbookId: 'book-a',
      scope: 'allWordbooks',
      mode: 'recall',
      status: 'active',
      position: 1,
      queue: [{ wordId, task: 'new' }, { wordId: createWordId('review'), task: 'review' }],
      startedAt: 100,
      updatedAt: 200,
      completedAt: null,
      activeDurationMs: 80,
    } satisfies LearningSession;
    const spelling = {
      ...recall,
      id: 'spelling',
      scope: 'wordbook',
      mode: 'spelling',
      spellingMode: 'dictation',
      queue: [wordId],
      position: 0,
    } satisfies LearningSession;
    const bookRecall = { ...recall, id: 'book-recall', scope: 'wordbook', updatedAt: 250 } satisfies LearningSession;
    await db.learningSessions.bulkAdd([
      { ...recall, id: 'older', wordbookId: 'book-b', updatedAt: 180 },
      recall,
      bookRecall,
      { ...recall, id: 'completed', status: 'completed', updatedAt: 300, completedAt: 300 },
      spelling,
    ]);
    db.close();
    await db.open();

    const latestRecall = await db.learningSessions.where('[mode+scope+status+updatedAt]')
      .between(['recall', 'allWordbooks', 'active', Dexie.minKey], ['recall', 'allWordbooks', 'active', Dexie.maxKey])
      .reverse()
      .first();
    const indexedBookSessions = db.learningSessions.where('[wordbookId+mode+scope+status+updatedAt]');
    const activeBookRecall = await indexedBookSessions
      .between(
        ['book-a', 'recall', 'wordbook', 'active', Dexie.minKey],
        ['book-a', 'recall', 'wordbook', 'active', Dexie.maxKey],
      )
      .first();
    const activeSpelling = await indexedBookSessions
      .between(
        ['book-a', 'spelling', 'wordbook', 'active', Dexie.minKey],
        ['book-a', 'spelling', 'wordbook', 'active', Dexie.maxKey],
      )
      .first();
    expect(latestRecall).toEqual(recall);
    expect(activeBookRecall).toEqual(bookRecall);
    expect(activeSpelling).toEqual(spelling);
  });

  it('P3-2A: migrates 2,001 single-key and 4,001 compound-key v3 records across batches without loss, duplication, or truncation, and rolls back + retries on 2nd-batch failure', async () => {
    const name = `WordFlow-p32-multibatch-${Math.random().toString(36).slice(2)}`;
    const legacy = new Dexie(name);
    const baseCustomCount = 2_001;
    const baseMemberCount = 4_001;
    const expectedBooks = [
      { id: 'mb-book-a', name: '分批词本 A', createdAt: 100 },
      { id: 'mb-book-b', name: '分批词本 B', createdAt: 200 },
    ];
    const expectedCustomWords = Array.from({ length: baseCustomCount }, (_, i) => {
      const spelling = `batchword${String(i).padStart(4, '0')}`;
      return {
        id: createWordId(spelling),
        word: spelling,
        normalizedWord: spelling,
        translation: `释义-${i}`,
        ...(i % 3 === 0 ? { definition: undefined } : {}),
        ...(i % 5 === 0 ? { phonetic: `/w${i}/` } : {}),
      };
    });
    const expectedMembers = Array.from({ length: baseMemberCount }, (_, i) => {
      const wordbookId = i < 2_001 ? 'mb-book-a' : 'mb-book-b';
      const spelling = `memberword${String(i).padStart(4, '0')}`;
      return {
        wordbookId,
        wordId: createWordId(spelling),
        position: i,
      };
    });

    try {
      legacy.version(3).stores({ ...retiredV1, ...retiredV2, ...v3Stores, runtimeState3: 'id' });
      await legacy.open();
      await legacy.table('user3_wordbooks').bulkAdd(expectedBooks);
      await legacy.table('user3_customWords').bulkAdd(expectedCustomWords);
      await legacy.table('user3_wordbookMembers').bulkAdd(expectedMembers);
      await legacy.table('runtimeState3').add({ id: 'generation', value: 19 });
      legacy.close();

      // 1. Fail during 2nd batch of user4_wordbookMembers (2,001st add call) -> full atomic rollback to intact v30
      const nativeAdd = IDBObjectStore.prototype.add;
      let memberAdds = 0;
      const batch2Fail = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, value, key) {
        if (this.name === userStore('wordbookMembers')) {
          memberAdds += 1;
          if (memberAdds === 2_001) {
            throw new DOMException('Simulated 2nd-batch copy failure', 'QuotaExceededError');
          }
        }
        return nativeAdd.call(this, value, key);
      });

      const failedAttempt = new WordFlowDatabase(name);
      failedAttempt.matchInstalledV3Schema();
      try {
        await expect(failedAttempt.open()).rejects.toMatchObject({ name: 'QuotaExceededError' });
      } finally {
        batch2Fail.mockRestore();
        failedAttempt.close();
      }
      expect(memberAdds).toBe(2_001);

      // Verify full atomic rollback: DB is still v30 with all 2,001 + 4,001 records and generation=19 intact
      await expect(probeInstalledWorkspace(name)).resolves.toBe(30);
      await legacy.open();
      try {
        expect(legacy.backendDB().version).toBe(30);
        expect(await legacy.table('user3_customWords').count()).toBe(baseCustomCount);
        expect(await legacy.table('user3_wordbookMembers').count()).toBe(baseMemberCount);
        expect(await legacy.table('runtimeState3').get('generation')).toEqual({ id: 'generation', value: 19 });
      } finally {
        legacy.close();
      }

      // 2. Retry clean upgrade -> verify every single primary key, every record value, generation, and retired v3 stores
      const migrated = new WordFlowDatabase(name);
      migrated.matchInstalledV3Schema();
      try {
        await migrated.open();
        expect(migrated.backendDB().version).toBe(40);
        expect(await migrated.runtimeState.get('generation')).toEqual({ id: 'generation', value: 19 });

        const migratedCustomKeys = await migrated.customWords.toCollection().primaryKeys();
        const migratedCustomRows = await migrated.customWords.toArray();
        expect(migratedCustomKeys).toHaveLength(baseCustomCount);
        expect(new Set(migratedCustomKeys).size).toBe(baseCustomCount);
        const expectedCustomById = new Map(expectedCustomWords.map(row => [row.id, row]));
        for (const row of migratedCustomRows) {
          expect(row).toEqual(expectedCustomById.get(row.id));
        }

        const migratedMemberKeys = await migrated.wordbookMembers.toCollection().primaryKeys();
        const migratedMemberRows = await migrated.wordbookMembers.toArray();
        expect(migratedMemberKeys).toHaveLength(baseMemberCount);
        expect(new Set(migratedMemberKeys.map(k => JSON.stringify(k))).size).toBe(baseMemberCount);
        const expectedMemberByKey = new Map(expectedMembers.map(row => [`${row.wordbookId}\0${row.wordId}`, row]));
        for (const row of migratedMemberRows) {
          expect(row).toEqual(expectedMemberByKey.get(`${row.wordbookId}\0${row.wordId}`));
        }

        // Retired v3 stores are empty and reject inline-key writes with DataError
        const nativeDb = migrated.backendDB();
        const checkTx = nativeDb.transaction(['user3_customWords', 'user3_wordbookMembers', 'runtimeState3'], 'readonly');
        const c1 = await new Promise<number>((res, rej) => {
          const r = checkTx.objectStore('user3_customWords').count();
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error);
        });
        const c2 = await new Promise<number>((res, rej) => {
          const r = checkTx.objectStore('user3_wordbookMembers').count();
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error);
        });
        const c3 = await new Promise<number>((res, rej) => {
          const r = checkTx.objectStore('runtimeState3').count();
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error);
        });
        expect([c1, c2, c3]).toEqual([0, 0, 0]);
        for (const retiredStore of ['user3_customWords', 'user3_wordbookMembers', 'runtimeState3']) {
          const tx = nativeDb.transaction(retiredStore, 'readwrite');
          let caughtName = '';
          try {
            tx.objectStore(retiredStore).put({ id: 'blocked' });
          } catch (error) {
            caughtName = error instanceof Error ? error.name : String(error);
          }
          expect(caughtName).toBe('DataError');
          tx.abort();
        }
      } finally {
        migrated.close();
      }

      // 3. Reopen v4 database and confirm full durability
      const reopened = new WordFlowDatabase(name);
      try {
        await reopened.open();
        expect(reopened.backendDB().version).toBe(40);
        expect(await reopened.customWords.count()).toBe(baseCustomCount);
        expect(await reopened.wordbookMembers.count()).toBe(baseMemberCount);
        expect(await reopened.runtimeState.get('generation')).toEqual({ id: 'generation', value: 19 });
      } finally {
        reopened.close();
      }
    } finally {
      legacy.close();
      await Dexie.delete(name);
    }
  }, 30_000);

  it('can read each session’s reviews in review-time order', async () => {
    const review = {
      id: 'later',
      wordId: createWordId('word'),
      sessionId: 'session-a',
      studyDate: '2026-12-08',
      reviewedAt: 200,
      rating: 'Good',
      task: 'review',
    } as const;
    await db.recallReviews.bulkAdd([
      review,
      { ...review, id: 'earlier', reviewedAt: 100 },
      { ...review, id: 'other-session', sessionId: 'session-b' },
    ]);

    const query = db.recallReviews.where('[sessionId+reviewedAt]');
    const records = await query.between(['session-a', Dexie.minKey], ['session-a', Dexie.maxKey]).primaryKeys();
    expect(records).toEqual(['earlier', 'later']);
  });
});

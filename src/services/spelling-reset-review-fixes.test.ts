import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WordFlowDatabase, userStore, userTableNames } from '../db/database';
import { hasAppWrites } from '../lib/app-writes';
import { studyDateAt } from '../lib/study-day';
import { createWordId } from '../lib/word-identity';
import type { WordId } from '../types';
import { createBackupService } from './backup';
import { DataGenerationError, readDataGeneration } from './data-generation';
import { createSettingsService } from './settings';
import { createSpellingResetService, SpellingResetError } from './spelling-reset';
import {
  createSpellingRequestId,
  createSpellingSessionService,
  type SpellingSessionView,
} from './spelling-sessions';
import { createWordbookService } from './wordbooks';

const apple = createWordId('apple');
const banana = createWordId('banana');
const cherry = createWordId('cherry');
const dateWord = createWordId('date');

async function snapshotAllTables(database: WordFlowDatabase) {
  const entries = await Promise.all(
    userTableNames.map(async (name) => [name, await database.table(userStore(name)).toArray()] as const),
  );
  const generation = await database.runtimeState.get('generation');
  return {
    generation,
    tables: Object.fromEntries(entries) as Record<(typeof userTableNames)[number], unknown[]>,
  };
}

async function seedBuiltinWords(
  database: WordFlowDatabase,
  words: Array<{ word: string; translation: string }>,
) {
  const version = 'test-dict-v1';
  await database.dictionaryImports.put({
    id: 'builtin',
    activeVersion: version,
    pending: null,
  });
  await database.dictionary.bulkPut(
    words.map(({ word, translation }) => ({
      version,
      id: createWordId(word),
      word,
      normalizedWord: word.trim().toLowerCase(),
      phonetic: 'test',
      translation,
      definition: `def of ${word}`,
      partOfSpeech: 'n.',
      inflections: [],
      tags: ['ky'],
      collins: 3,
      oxford: true,
    })),
  );
}

describe('spelling-reset review fixes (NB-1a..h, P3-1, P3-2, 13-table & Backup v4)', () => {
  let database: WordFlowDatabase;
  let second: WordFlowDatabase;
  let currentAt: Date;
  const clock = () => currentAt;

  beforeEach(async () => {
    currentAt = new Date(2026, 11, 10, 10, 0, 0);
    database = new WordFlowDatabase(crypto.randomUUID());
    second = new WordFlowDatabase(database.name);
    await seedBuiltinWords(database, [
      { word: 'apple', translation: 'n. 苹果' },
      { word: 'banana', translation: 'n. 香蕉' },
      { word: 'cherry', translation: 'n. 樱桃' },
      { word: 'date', translation: 'n. 枣' },
    ]);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    second.close();
    await database.delete();
  });

  async function completeManualSpelling(
    dbInstance: WordFlowDatabase,
    wordbookId: string,
    words: Array<{ wordId: WordId; answer: string }>,
    generation = 0,
  ) {
    const books = createWordbookService(dbInstance);
    await books.setActiveWordbook(wordbookId, generation);
    const sessions = createSpellingSessionService(dbInstance, clock);
    const started = await sessions.startSpellingSession(
      {
        prompt: 'translation',
        selection: 'manual',
        wordIds: words.map((item) => item.wordId),
        requestId: createSpellingRequestId(),
        wordbookId,
        studyDate: studyDateAt(clock(), 240),
      },
      generation,
    );
    if (!started || started.state !== 'ready') {
      throw new Error('Expected ready spelling session');
    }
    let view: SpellingSessionView = started;
    for (const step of words) {
      if (view.state !== 'ready') throw new Error(`Expected ready at ${step.wordId}`);
      await sessions.submitSpellingAnswer(
        {
          sessionId: view.session.id,
          operationId: view.current.operationId,
          answer: step.answer,
          activeDurationMs: 1_500,
        },
        generation,
      );
      currentAt = new Date(currentAt.getTime() + 1_000);
      view = await sessions.getSpellingSession(view.session.id);
    }
  }

  it('NB-1a, NB-1c, NB-1e: temp member removal from origin book still blocks reset until persisted cursor advances, preserves Backup v4 validity, and lifts cleanly after cursor advance', async () => {
    const books = createWordbookService(database);
    const sessions = createSpellingSessionService(database, clock);
    const resets = createSpellingResetService(database);
    const backup = createBackupService(database, clock);

    // 1. Wordbooks A and B both contain practiced apple (and banana).
    const bookA = await books.createWordbook('词本A');
    const bookB = await books.createWordbook('词本B');
    await books.addWordbookWords(bookA.id, [apple, banana]);
    await books.addWordbookWords(bookB.id, [apple, banana]);
    await completeManualSpelling(database, bookA.id, [
      { wordId: apple, answer: 'apple' },
      { wordId: banana, answer: 'banana' },
    ]);

    // 2. Start active manual spelling session in A staying on apple (pos 0), use first-letter hint.
    await books.setActiveWordbook(bookA.id, 0);
    const active = await sessions.startSpellingSession(
      {
        prompt: 'translation',
        selection: 'manual',
        wordIds: [apple, banana],
        requestId: createSpellingRequestId(),
        wordbookId: bookA.id,
        studyDate: studyDateAt(clock(), 240),
      },
      0,
    );
    expect(active?.state).toBe('ready');
    if (!active || active.state !== 'ready') throw new Error('expected ready session');
    const savedSessionId = active.session.id;
    const savedOperationId = active.current.operationId;
    expect(active.session.position).toBe(0);

    const hintView = await sessions.getSpellingHint(
      {
        sessionId: savedSessionId,
        operationId: savedOperationId,
      },
      'first-letter',
      0,
    );
    expect(hintView.hintsUsed).toEqual(['first-letter']);

    // 3. Another tab removes apple from A WITHOUT advancing persisted session.position.
    const books2 = createWordbookService(second);
    await books2.removeWordbookWords(bookA.id, [apple], 0);
    const sessionAfterRemove = await database.learningSessions.get(savedSessionId);
    expect(sessionAfterRemove?.position).toBe(0);

    // 4. NB-1a: Preview via B and via WordDetail MUST BOTH block reset!
    const beforeBlocked = await snapshotAllTables(database);
    const previewViaB = await resets.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookB.id },
      wordIds: [apple],
      expectedGeneration: 0,
    });
    expect(previewViaB.canReset).toBe(false);
    expect(previewViaB.resettableCount).toBe(1);
    expect(previewViaB.blockingActiveSessions).toHaveLength(1);
    expect(previewViaB.blockingActiveSessions[0]).toMatchObject({
      sessionId: savedSessionId,
      wordbookId: bookA.id,
      wordbookName: '词本A',
      includesCurrentWord: true,
      blockedWordIds: [apple],
      removedFromSessionWordbookIds: [apple],
    });

    const previewViaWord = await resets.previewSpellingReset({
      source: { kind: 'word' },
      wordIds: [apple],
      expectedGeneration: 0,
    });
    expect(previewViaWord.canReset).toBe(false);
    expect(previewViaWord.blockingActiveSessions[0]?.removedFromSessionWordbookIds).toEqual([apple]);

    // Write transaction MUST also reject even if called directly!
    await expect(
      resets.resetSpellingState(
        {
          source: previewViaB.source,
          wordIds: previewViaB.wordIds,
          confirmation: previewViaB.confirmation,
          confirmed: true,
        },
        0,
      ),
    ).rejects.toMatchObject({ name: 'SpellingResetError', code: 'active-session-conflict' });
    expect(hasAppWrites()).toBe(false);
    // Strict 13-table + generation zero extra writes!
    expect(await snapshotAllTables(database)).toEqual(beforeBlocked);

    // 5. NB-1c: Verify current Backup v5 remains completely valid while blocked (temp-removed member in active session).
    const blockedExport = await backup.exportBackup();
    const blockedValidation = await backup.validateBackup(blockedExport.text);
    expect(blockedValidation.preview.formatVersion).toBe(5);

    // Also verify if apple is re-added to A, the card was NOT deleted while blocked!
    expect(await database.spellingCards.get(apple)).toBeDefined();

    // 6. NB-1e: Legitimately advance persisted cursor past removed apple via resumeSpellingSession!
    // resumeSpellingSession persists the skipped cursor (position moves from 0 -> 1 on banana).
    const resumed = await sessions.resumeSpellingSession(savedSessionId, 0);
    expect(resumed?.state).toBe('ready');
    const sessionAfterAdvance = await database.learningSessions.get(savedSessionId);
    expect(sessionAfterAdvance?.position).toBe(1);

    // Now apple is no longer in queue.slice(position) -> preview unblocks!
    const previewAfterAdvance = await resets.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookB.id },
      wordIds: [apple],
      expectedGeneration: 0,
    });
    expect(previewAfterAdvance.canReset).toBe(true);
    expect(previewAfterAdvance.blockingActiveSessions).toEqual([]);

    const beforeLegalReset = await snapshotAllTables(database);
    const resetResult = await resets.resetSpellingState(
      {
        source: previewAfterAdvance.source,
        wordIds: previewAfterAdvance.wordIds,
        confirmation: previewAfterAdvance.confirmation,
        confirmed: true,
      },
      0,
    );
    expect(resetResult.resetCount).toBe(1);
    expect(resetResult.resetWordIds).toEqual([apple]);

    // Strict 13-table + generation diff: ONLY spellingCards removed apple!
    const afterLegalReset = await snapshotAllTables(database);
    expect(afterLegalReset.generation).toEqual(beforeLegalReset.generation);
    for (const table of userTableNames) {
      if (table === 'spellingCards') {
        expect(afterLegalReset.tables.spellingCards).toEqual(
          beforeLegalReset.tables.spellingCards.filter((row) => (row as { wordId: string }).wordId !== apple),
        );
      } else {
        expect(afterLegalReset.tables[table]).toEqual(beforeLegalReset.tables[table]);
      }
    }

    // Old operationId from position 0 MUST NOT resurrect apple even if apple is re-added to A!
    await books2.addWordbookWords(bookA.id, [apple], 0);
    await expect(
      sessions.submitSpellingAnswer(
        {
          sessionId: savedSessionId,
          operationId: savedOperationId,
          answer: 'apple',
          activeDurationMs: 1_000,
        },
        0,
      ),
    ).rejects.toThrow();
    expect(await database.spellingCards.get(apple)).toBeUndefined();

    // Backup v4 export -> validate -> restore into isolated DB succeeds cleanly!
    const afterExport = await backup.exportBackup();
    const afterValidation = await backup.validateBackup(afterExport.text);
    expect(afterValidation.preview.formatVersion).toBe(5);

    const isolatedDb = new WordFlowDatabase(crypto.randomUUID());
    try {
      const isolatedBackup = createBackupService(isolatedDb, clock);
      const isolatedValidated = await isolatedBackup.validateBackup(afterExport.text);
      const prep = await isolatedBackup.prepareRestore(isolatedValidated, 0);
      const restored = await isolatedBackup.restoreBackup(prep, true);
      expect(restored.status).toBe('restored');
      expect(await isolatedDb.spellingCards.get(apple)).toBeUndefined();
      expect(await isolatedDb.spellingCards.get(banana)).toBeDefined();
      const restoredReviews = await isolatedDb.spellingReviews.where('wordId').equals(apple).toArray();
      expect(restoredReviews.length).toBeGreaterThanOrEqual(1);
    } finally {
      await isolatedDb.delete();
    }
  });

  it('NB-1b & NB-1d: WordDetail entry with zero remaining wordbooks still blocks, and subsequent unanswered removed item also blocks', async () => {
    const books = createWordbookService(database);
    const sessions = createSpellingSessionService(database, clock);
    const resets = createSpellingResetService(database);

    // apple & banana ONLY in bookA (no other wordbooks!)
    const bookA = await books.createWordbook('唯一词本');
    await books.addWordbookWords(bookA.id, [apple, banana]);
    await completeManualSpelling(database, bookA.id, [
      { wordId: apple, answer: 'apple' },
      { wordId: banana, answer: 'banana' },
    ]);

    const active = await sessions.startSpellingSession(
      {
        prompt: 'translation',
        selection: 'manual',
        wordIds: [apple, banana],
        requestId: createSpellingRequestId(),
        wordbookId: bookA.id,
        studyDate: studyDateAt(clock(), 240),
      },
      0,
    );
    expect(active?.state).toBe('ready');

    // Remove BOTH apple (current pos 0) and banana (subsequent pos 1) from A!
    await books.removeWordbookWords(bookA.id, [apple, banana], 0);
    const before = await snapshotAllTables(database);

    // NB-1b: apple belongs to ZERO wordbooks now, yet WordDetail preview MUST still block!
    const previewApple = await resets.previewSpellingReset({
      source: { kind: 'word' },
      wordIds: [apple],
      expectedGeneration: 0,
    });
    expect(previewApple.canReset).toBe(false);
    expect(previewApple.affectedWordbooks).toEqual([]);
    expect(previewApple.blockingActiveSessions).toHaveLength(1);
    expect(previewApple.blockingActiveSessions[0]).toMatchObject({
      wordbookId: bookA.id,
      includesCurrentWord: true,
      blockedWordIds: [apple],
      removedFromSessionWordbookIds: [apple],
    });

    await expect(
      resets.resetSpellingState(
        {
          source: previewApple.source,
          wordIds: previewApple.wordIds,
          confirmation: previewApple.confirmation,
          confirmed: true,
        },
        0,
      ),
    ).rejects.toMatchObject({ name: 'SpellingResetError', code: 'active-session-conflict' });

    // NB-1d: banana is subsequent unanswered item (pos 1 > pos 0) and removed from A -> MUST still block!
    const previewBanana = await resets.previewSpellingReset({
      source: { kind: 'word' },
      wordIds: [banana],
      expectedGeneration: 0,
    });
    expect(previewBanana.canReset).toBe(false);
    expect(previewBanana.blockingActiveSessions).toHaveLength(1);
    expect(previewBanana.blockingActiveSessions[0]).toMatchObject({
      wordbookId: bookA.id,
      includesCurrentWord: false,
      blockedWordIds: [banana],
      removedFromSessionWordbookIds: [banana],
    });

    await expect(
      resets.resetSpellingState(
        {
          source: previewBanana.source,
          wordIds: previewBanana.wordIds,
          confirmation: previewBanana.confirmation,
          confirmed: true,
        },
        0,
      ),
    ).rejects.toMatchObject({ name: 'SpellingResetError', code: 'active-session-conflict' });

    expect(await snapshotAllTables(database)).toEqual(before);
  });

  it('NB-1f & NB-1g: completed session & deleted origin book allow reset; mixed batch with any blocked target rejects atomically', async () => {
    const books = createWordbookService(database);
    const sessions = createSpellingSessionService(database, clock);
    const resets = createSpellingResetService(database);

    const bookA = await books.createWordbook('词本A');
    const bookB = await books.createWordbook('词本B');
    await books.addWordbookWords(bookA.id, [apple]);
    await books.addWordbookWords(bookB.id, [apple, cherry]);

    // Completed session on apple & cherry (NB-1f part 1)
    await completeManualSpelling(database, bookB.id, [
      { wordId: apple, answer: 'apple' },
      { wordId: cherry, answer: 'cherry' },
    ]);

    // Verify completed session does NOT block!
    const afterCompleted = await resets.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookB.id },
      wordIds: [apple, cherry],
      expectedGeneration: 0,
    });
    expect(afterCompleted.canReset).toBe(true);
    expect(afterCompleted.blockingActiveSessions).toEqual([]);

    // Now start active session in A containing ONLY apple, then remove apple from A!
    await books.setActiveWordbook(bookA.id, 0);
    await sessions.startSpellingSession(
      {
        prompt: 'translation',
        selection: 'manual',
        wordIds: [apple],
        requestId: createSpellingRequestId(),
        wordbookId: bookA.id,
        studyDate: studyDateAt(clock(), 240),
      },
      0,
    );
    await books.removeWordbookWords(bookA.id, [apple], 0);

    // NB-1g: Mixed batch [cherry (unblocked), apple (blocked)] in bookB MUST reject atomically!
    const beforeMixed = await snapshotAllTables(database);
    const mixedPreview = await resets.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookB.id },
      wordIds: [cherry, apple],
      expectedGeneration: 0,
    });
    expect(mixedPreview.canReset).toBe(false);
    expect(mixedPreview.blockingActiveSessions).toHaveLength(1);
    expect(mixedPreview.blockingActiveSessions[0]?.blockedWordIds).toEqual([apple]);

    await expect(
      resets.resetSpellingState(
        {
          source: mixedPreview.source,
          wordIds: mixedPreview.wordIds,
          confirmation: mixedPreview.confirmation,
          confirmed: true,
        },
        0,
      ),
    ).rejects.toMatchObject({ name: 'SpellingResetError', code: 'active-session-conflict' });

    // Neither cherry nor apple was deleted!
    expect(await database.spellingCards.get(cherry)).toBeDefined();
    expect(await database.spellingCards.get(apple)).toBeDefined();
    expect(await snapshotAllTables(database)).toEqual(beforeMixed);

    // NB-1f part 2: Deleting origin bookA makes its session unrecoverable -> unblocks cleanly!
    await books.deleteWordbook(bookA.id, 0);
    const previewAfterDeleteBook = await resets.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookB.id },
      wordIds: [cherry, apple],
      expectedGeneration: 0,
    });
    expect(previewAfterDeleteBook.canReset).toBe(true);
    expect(previewAfterDeleteBook.blockingActiveSessions).toEqual([]);

    const res = await resets.resetSpellingState(
      {
        source: previewAfterDeleteBook.source,
        wordIds: previewAfterDeleteBook.wordIds,
        confirmation: previewAfterDeleteBook.confirmation,
        confirmed: true,
      },
      0,
    );
    expect(res.resetCount).toBe(2);
    expect(await database.spellingCards.get(apple)).toBeUndefined();
    expect(await database.spellingCards.get(cherry)).toBeUndefined();
  });

  it('NB-1h: daily, manual, non-active wordbook, quota-exhausted, crossed studyDate, and inspect-skipped sessions all still block until persisted cursor advances', async () => {
    const books = createWordbookService(database);
    const settings = createSettingsService(database);
    const sessions = createSpellingSessionService(database, clock);
    const resets = createSpellingResetService(database);

    const bookA = await books.createWordbook('每日主词本');
    const bookB = await books.createWordbook('切换后词本');
    await books.addWordbookWords(bookA.id, [apple, banana, cherry]);
    await books.addWordbookWords(bookB.id, [apple, banana, cherry, dateWord]);
    await books.setActiveWordbook(bookA.id, 0);

    await settings.updateSettings(
      { defaultDailyTargets: { newWordTarget: 20, reviewTarget: 20, spellingTarget: 10 } },
      0,
    );

    // Practice apple & banana so they have resettable cards, then jump 60 days so both are due.
    await completeManualSpelling(database, bookA.id, [
      { wordId: apple, answer: 'apple' },
      { wordId: banana, answer: 'banana' },
    ]);
    currentAt = new Date(currentAt.getTime() + 60 * 24 * 60 * 60 * 1_000);

    // Start a DAILY spelling session in bookA with apple & banana in queue.
    const daily = await sessions.startSpellingSession(
      {
        prompt: 'translation',
        selection: 'daily',
        requestId: createSpellingRequestId(),
        wordbookId: bookA.id,
        studyDate: studyDateAt(clock(), 240),
      },
      0,
    );
    expect(daily?.state).toBe('ready');
    if (!daily || daily.state !== 'ready') throw new Error('expected ready daily session');
    const dailyWordIds = daily.session.queue.slice(daily.session.position);
    expect(dailyWordIds).toContain(apple);
    expect(dailyWordIds).toContain(banana);

    // Condition 1: Switch active wordbook to bookB (book-changed) -> MUST still block!
    await books.setActiveWordbook(bookB.id, 0);
    // Condition 2: Count apple in today's daily done AND reduce daily spelling target to 0 (quota exhausted) -> MUST still block!
    const dailyB = await sessions.startSpellingSession(
      {
        prompt: 'translation',
        selection: 'daily',
        requestId: createSpellingRequestId(),
        wordbookId: bookB.id,
        studyDate: studyDateAt(clock(), 240),
      },
      0,
    );
    expect(dailyB?.state).toBe('ready');
    if (dailyB && dailyB.state === 'ready') {
      // Answer first item in dailyB (marks it done for today)
      await sessions.submitSpellingAnswer(
        {
          sessionId: dailyB.session.id,
          operationId: dailyB.current.operationId,
          answer: dailyB.current.wordId.slice('word:v1:'.length),
          activeDurationMs: 1_200,
        },
        0,
      );
    }
    await settings.updateSettings(
      { defaultDailyTargets: { newWordTarget: 20, reviewTarget: 20, spellingTarget: 0 } },
      0,
    );
    // Condition 3: Remove apple from bookA so read-only inspect skips it -> MUST still block!
    await books.removeWordbookWords(bookA.id, [apple], 0);
    // Condition 4: Cross to next study date (date-changed) -> MUST still block!
    currentAt = new Date(currentAt.getTime() + 2 * 24 * 60 * 60 * 1_000);

    // Verify read-only inspect does NOT advance persisted position and preview/reset STILL block!
    const inspected = await sessions.getSpellingSession(daily.session.id);
    expect(inspected).not.toBeNull();

    const beforeBlocked = await snapshotAllTables(database);
    const previewDailyBlocked = await resets.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookB.id },
      wordIds: [apple],
      expectedGeneration: 0,
    });
    expect(previewDailyBlocked.canReset).toBe(false);
    const matchingDaily = previewDailyBlocked.blockingActiveSessions.find(
      (s) => s.sessionId === daily.session.id,
    );
    expect(matchingDaily).toMatchObject({
      sessionId: daily.session.id,
      selection: 'daily',
      wordbookId: bookA.id,
      removedFromSessionWordbookIds: [apple],
    });

    await expect(
      resets.resetSpellingState(
        {
          source: previewDailyBlocked.source,
          wordIds: previewDailyBlocked.wordIds,
          confirmation: previewDailyBlocked.confirmation,
          confirmed: true,
        },
        0,
      ),
    ).rejects.toMatchObject({ name: 'SpellingResetError', code: 'active-session-conflict' });
    expect(await snapshotAllTables(database)).toEqual(beforeBlocked);
  });

  it('P3-1: source.kind === word strictly permits exactly 1 normalized WordId in both preview and reset', async () => {
    const books = createWordbookService(database);
    const resets = createSpellingResetService(database);

    const bookA = await books.createWordbook('来源边界词本');
    await books.addWordbookWords(bookA.id, [apple, banana]);
    await completeManualSpelling(database, bookA.id, [
      { wordId: apple, answer: 'apple' },
      { wordId: banana, answer: 'banana' },
    ]);

    const before = await snapshotAllTables(database);

    // Empty [] rejected in both preview & reset
    await expect(
      resets.previewSpellingReset({ source: { kind: 'word' }, wordIds: [] }),
    ).rejects.toMatchObject({ name: 'SpellingResetError', code: 'invalid-input' });

    // Multi-word [apple, banana] rejected in preview
    await expect(
      resets.previewSpellingReset({ source: { kind: 'word' }, wordIds: [apple, banana] }),
    ).rejects.toMatchObject({ name: 'SpellingResetError', code: 'invalid-input' });

    // Multi-word [apple, banana] also rejected in reset even with a valid confirmation from wordbook preview!
    const wbPreview = await resets.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookA.id },
      wordIds: [apple, banana],
    });
    await expect(
      resets.resetSpellingState(
        {
          source: { kind: 'word' },
          wordIds: [apple, banana],
          confirmation: wbPreview.confirmation,
          confirmed: true,
        },
        0,
      ),
    ).rejects.toMatchObject({ name: 'SpellingResetError', code: 'invalid-input' });

    await expect(
      resets.resetSpellingState(
        {
          source: { kind: 'word' },
          wordIds: [],
          confirmation: wbPreview.confirmation,
          confirmed: true,
        },
        0,
      ),
    ).rejects.toMatchObject({ name: 'SpellingResetError', code: 'invalid-input' });

    expect(await snapshotAllTables(database)).toEqual(before);

    // Duplicate single target [apple, apple] -> deduplicated to [apple] -> ALLOWED in preview & reset!
    const dupPreview = await resets.previewSpellingReset({
      source: { kind: 'word' },
      wordIds: [apple, apple],
      expectedGeneration: 0,
    });
    expect(dupPreview.wordIds).toEqual([apple]);
    expect(dupPreview.selectedCount).toBe(1);
    expect(dupPreview.canReset).toBe(true);

    const dupReset = await resets.resetSpellingState(
      {
        source: { kind: 'word' },
        wordIds: [apple, apple],
        confirmation: dupPreview.confirmation,
        confirmed: true,
      },
      0,
    );
    expect(dupReset.resetCount).toBe(1);
    expect(dupReset.resetWordIds).toEqual([apple]);
    expect(await database.spellingCards.get(apple)).toBeUndefined();
    expect(await database.spellingCards.get(banana)).toBeDefined();
  });

  it('P3-2: invalid generation parameters throw SpellingResetError(invalid-input) (never generation-changed), while preserving valid 0, positive int, undefined, stale generation, and unavailable semantics', async () => {
    const books = createWordbookService(database);
    const resets = createSpellingResetService(database);
    const backup = createBackupService(database, clock);

    const bookA = await books.createWordbook('代次参数词本');
    await books.addWordbookWords(bookA.id, [apple, banana]);
    await completeManualSpelling(database, bookA.id, [
      { wordId: apple, answer: 'apple' },
      { wordId: banana, answer: 'banana' },
    ]);

    const validPreview = await resets.previewSpellingReset({
      source: { kind: 'word' },
      wordIds: [apple],
      expectedGeneration: 0,
    });

    const invalidGenerations: unknown[] = [
      -1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      1.5,
      Number.MAX_SAFE_INTEGER + 1,
      '0',
      '1',
      null,
    ];

    const beforeInvalid = await snapshotAllTables(database);

    for (const badGen of invalidGenerations) {
      let previewErr: unknown;
      try {
        await resets.previewSpellingReset({
          source: { kind: 'word' },
          wordIds: [apple],
          expectedGeneration: badGen as number,
        });
      } catch (err) {
        previewErr = err;
      }
      expect(previewErr).toBeInstanceOf(SpellingResetError);
      expect(previewErr).not.toBeInstanceOf(DataGenerationError);
      expect((previewErr as SpellingResetError).code).toBe('invalid-input');

      let resetErr: unknown;
      try {
        await resets.resetSpellingState(
          {
            source: validPreview.source,
            wordIds: validPreview.wordIds,
            confirmation: validPreview.confirmation,
            confirmed: true,
          },
          badGen as number,
        );
      } catch (err) {
        resetErr = err;
      }
      expect(resetErr).toBeInstanceOf(SpellingResetError);
      expect(resetErr).not.toBeInstanceOf(DataGenerationError);
      expect((resetErr as SpellingResetError).code).toBe('invalid-input');
    }

    // Zero writes on all invalid-input rejections!
    expect(await snapshotAllTables(database)).toEqual(beforeInvalid);

    // Omitted expectedGeneration in preview & omitted generation in reset (defaults to 0) remain compatible:
    const omittedPreview = await resets.previewSpellingReset({
      source: { kind: 'word' },
      wordIds: [apple],
    });
    expect(omittedPreview.generation).toBe(0);
    const omittedReset = await resets.resetSpellingState({
      source: omittedPreview.source,
      wordIds: omittedPreview.wordIds,
      confirmation: omittedPreview.confirmation,
      confirmed: true,
    });
    expect(omittedReset.resetCount).toBe(1);

    // Perform real restore so live generation becomes 1 (positive integer):
    const exported = await backup.exportBackup();
    const validated = await backup.validateBackup(exported.text);
    const prep = await backup.prepareRestore(validated, 0);
    await backup.restoreBackup(prep, true);
    expect(await readDataGeneration(database)).toBe(1);

    // Real stale generation 0 MUST still throw DataGenerationError('generation-changed')!
    await expect(
      resets.previewSpellingReset({
        source: { kind: 'word' },
        wordIds: [banana],
        expectedGeneration: 0,
      }),
    ).rejects.toMatchObject({ name: 'DataGenerationError', code: 'generation-changed' });

    // Valid positive generation 1 succeeds!
    const posGenPreview = await resets.previewSpellingReset({
      source: { kind: 'word' },
      wordIds: [banana],
      expectedGeneration: 1,
    });
    expect(posGenPreview.generation).toBe(1);
    expect(posGenPreview.canReset).toBe(true);

    // Stale generation 0 on reset MUST still throw DataGenerationError('generation-changed') (never auto-upgraded to 1)!
    await expect(
      resets.resetSpellingState(
        {
          source: posGenPreview.source,
          wordIds: posGenPreview.wordIds,
          confirmation: posGenPreview.confirmation,
          confirmed: true,
        },
        0,
      ),
    ).rejects.toMatchObject({ name: 'DataGenerationError', code: 'generation-changed' });
    expect(await database.spellingCards.get(banana)).toBeDefined();

    // Missing runtimeState row -> DataGenerationError('generation-unavailable')!
    await database.runtimeState.delete('generation');
    await expect(
      resets.previewSpellingReset({
        source: { kind: 'word' },
        wordIds: [banana],
        expectedGeneration: 1,
      }),
    ).rejects.toMatchObject({ name: 'DataGenerationError', code: 'generation-unavailable' });
    await expect(
      resets.resetSpellingState(
        {
          source: posGenPreview.source,
          wordIds: posGenPreview.wordIds,
          confirmation: posGenPreview.confirmation,
          confirmed: true,
        },
        1,
      ),
    ).rejects.toMatchObject({ name: 'DataGenerationError', code: 'generation-unavailable' });

    // Restore runtimeState generation=1 and verify valid positive int reset succeeds.
    await database.runtimeState.put({ id: 'generation', value: 1 });
    const posReset = await resets.resetSpellingState(
      {
        source: posGenPreview.source,
        wordIds: posGenPreview.wordIds,
        confirmation: posGenPreview.confirmation,
        confirmed: true,
      },
      1,
    );
    expect(posReset.resetCount).toBe(1);
    expect(await database.spellingCards.get(banana)).toBeUndefined();
  });
});

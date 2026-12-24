import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dexie } from 'dexie';
import { WordFlowDatabase, userStore, userTableNames } from '../db/database';
import { hasAppWrites } from '../lib/app-writes';
import { createFsrsAdapter } from '../lib/fsrs';
import { scoredSpellingCard, spellingMasteryStreak } from '../lib/spelling';
import { studyDateAt } from '../lib/study-day';
import { createWordId } from '../lib/word-identity';
import type { SpellingCard, SpellingRating, WordId } from '../types';
import { createBackupService } from './backup';
import { createConsolidationService } from './consolidation-sessions';
import { DataGenerationError, readDataGeneration } from './data-generation';
import { createDictionaryService, DictionaryError } from './dictionary';
import { createExportService } from './export';
import { createLearningWordListService } from './learning-word-list';
import { createRecallSessionService } from './recall-sessions';
import { createSpellingResetService, SpellingResetError } from './spelling-reset';
import { createSpellingRequestId, createSpellingSessionService, type SpellingSessionView } from './spelling-sessions';
import { createSpellingStatisticsService } from './spelling-stats';
import { readStatisticsSnapshot } from './statistics-data';
import { createWordLearningHistoryService } from './word-learning-history';
import { appendWordbookMembers, WordbookError } from './wordbook-data';
import { createWordbookService } from './wordbooks';

const apple = createWordId('apple');
const banana = createWordId('banana');
const cherry = createWordId('cherry');
const dateWord = createWordId('date');
const upperUS = createWordId('US');
const lowerUs = createWordId('us');
const customToken = createWordId('zyxcustom');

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

async function seedBuiltinWords(database: WordFlowDatabase, words: Array<{ word: string; translation: string }>) {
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

describe('spelling-reset core service (CE-1 to CE-18, CE-22 to CE-25)', () => {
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
      { word: 'US', translation: 'n. 美国' },
      { word: 'us', translation: 'pron. 我们' },
    ]);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    second.close();
    await database.delete();
  });

  async function completeSpellingAnswers(
    dbInstance: WordFlowDatabase,
    wordbookId: string,
    answers: Array<{ wordId: WordId; answer: string; useHint?: boolean; durationMs?: number }>,
    selection: 'manual' | 'daily' = 'manual',
    generation = 0,
  ) {
    const sessions = createSpellingSessionService(dbInstance, clock);
    const studyDate = studyDateAt(clock(), 240);
    const startInput =
      selection === 'daily'
        ? {
            prompt: 'translation' as const,
            selection: 'daily' as const,
            requestId: createSpellingRequestId(),
            wordbookId,
            studyDate,
          }
        : {
            prompt: 'translation' as const,
            selection: 'manual' as const,
            wordIds: answers.map((item) => item.wordId),
            requestId: createSpellingRequestId(),
            wordbookId,
            studyDate,
          };
    const started = await sessions.startSpellingSession(startInput, generation);
    if (!started || started.state !== 'ready') {
      throw new Error('Expected ready spelling session');
    }
    let view: SpellingSessionView = started;
    const reviews = [];
    for (const step of answers) {
      if (view.state !== 'ready') throw new Error(`Expected ready at ${step.wordId}`);
      if (step.useHint) {
        await sessions.getSpellingHint(
          { sessionId: view.session.id, operationId: view.current.operationId },
          'first-letter',
          generation,
        );
      }
      const res = await sessions.submitSpellingAnswer(
        {
          sessionId: view.session.id,
          operationId: view.current.operationId,
          answer: step.answer,
          activeDurationMs: step.durationMs ?? 2_000,
        },
        generation,
      );
      reviews.push(res.review);
      view = await sessions.getSpellingSession(view.session.id);
    }
    return { sessionId: started.session.id, reviews, finalView: view };
  }

  it('CE-1, CE-2, CE-3, CE-9: single & batch atomic reset, unpracticed/duplicate/missing handling, and strict 13-table isolation', async () => {
    const books = createWordbookService(database);
    const dict = createDictionaryService(database);
    const recallSessions = createRecallSessionService(database, clock);
    const consolidation = createConsolidationService(database, clock);
    const resets = createSpellingResetService(database);
    const historyService = createWordLearningHistoryService(database);

    const bookA = await books.createWordbook('核心词本');
    await books.addWordbookWords(bookA.id, [apple, banana, cherry, dateWord]);

    // Add recall state, consolidation state, and personal note on apple.
    const recallView = await recallSessions.startRecallSession(bookA.id);
    if (recallView?.state !== 'ready') throw new Error('Expected recall session');
    await recallSessions.rateRecall({
      sessionId: recallView.session.id,
      operationId: recallView.current.operationId,
      rating: 'Good',
      activeDurationMs: 1_200,
    });
    const consCand = await consolidation.getConsolidationCandidates();
    const consSession = await consolidation.startConsolidationSession(
      { wordbookId: bookA.id, studyDate: consCand.studyDate, selection: 'all', order: 'wordbook' },
      consCand.generation,
    );
    if (consSession?.state === 'ready') {
      await consolidation.rateConsolidation(
        {
          sessionId: consSession.session.id,
          operationId: consSession.current.operationId,
          rating: 'Good',
          activeDurationMs: 800,
        },
        consCand.generation,
      );
    }
    await dict.saveWordNote(apple, { text: '保留笔记', examples: ['An apple a day.'] }, 0, null);

    // Practice apple, banana, cherry (leave dateWord unpracticed).
    await completeSpellingAnswers(database, bookA.id, [
      { wordId: apple, answer: 'apple', durationMs: 1500 },
      { wordId: banana, answer: 'banana', durationMs: 1800 },
      { wordId: cherry, answer: 'chery', durationMs: 2100 },
    ]);

    // CE-3: invalid inputs, zero resettable, duplicates, missing
    await expect(
      resets.previewSpellingReset({ source: { kind: 'word' }, wordIds: ['bad-id' as WordId] }),
    ).rejects.toMatchObject({ code: 'invalid-input' });

    const beforeZero = await snapshotAllTables(database);
    const zeroPreview = await resets.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookA.id },
      wordIds: [dateWord, dateWord, customToken],
      expectedGeneration: 0,
    });
    expect(zeroPreview).toMatchObject({
      wordIds: [dateWord, customToken],
      selectedCount: 2,
      resettableCount: 0,
      unpracticedCount: 1,
      missingCount: 1,
      canReset: false,
    });
    await expect(
      resets.resetSpellingState({
        source: zeroPreview.source,
        wordIds: zeroPreview.wordIds,
        confirmation: zeroPreview.confirmation,
        confirmed: true,
      }),
    ).rejects.toMatchObject({ code: 'no-resettable-words' });
    await expect(
      resets.resetSpellingState({
        source: zeroPreview.source,
        wordIds: [apple],
        confirmation: '',
        confirmed: true,
      }),
    ).rejects.toMatchObject({ code: 'confirmation-required' });
    expect(await snapshotAllTables(database)).toEqual(beforeZero);

    // CE-1: single practiced word reset (word source)
    const beforeSingle = await snapshotAllTables(database);
    const singlePreview = await resets.previewSpellingReset({
      source: { kind: 'word' },
      wordIds: [apple, apple],
      expectedGeneration: 0,
    });
    expect(singlePreview).toMatchObject({
      selectedCount: 1,
      resettableCount: 1,
      unpracticedCount: 0,
      missingCount: 0,
      canReset: true,
    });
    expect(await snapshotAllTables(database)).toEqual(beforeSingle);

    const singleResult = await resets.resetSpellingState(
      {
        source: singlePreview.source,
        wordIds: singlePreview.wordIds,
        confirmation: singlePreview.confirmation,
        confirmed: true,
      },
      0,
    );
    expect(singleResult).toEqual({
      resetCount: 1,
      resetWordIds: [apple],
      affectedWordbookIds: [bookA.id],
      generation: 0,
    });

    const afterSingle = await snapshotAllTables(database);
    // Exact 13-table + generation value-by-value verification: ONLY apple's spellingCard removed!
    expect(afterSingle.generation).toEqual(beforeSingle.generation);
    for (const tableName of userTableNames) {
      if (tableName === 'spellingCards') {
        expect(afterSingle.tables.spellingCards).toEqual(
          (beforeSingle.tables.spellingCards as SpellingCard[]).filter((c) => c.wordId !== apple),
        );
      } else {
        expect(afterSingle.tables[tableName]).toEqual(beforeSingle.tables[tableName]);
      }
    }

    // CE-2: batch atomic reset (banana + cherry + unpracticed dateWord + duplicate + missing)
    const beforeBatch = await snapshotAllTables(database);
    const batchPreview = await resets.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookA.id },
      wordIds: [banana, cherry, dateWord, banana, customToken],
      expectedGeneration: 0,
    });
    expect(batchPreview).toMatchObject({
      selectedCount: 4,
      resettableWordIds: [banana, cherry],
      resettableCount: 2,
      unpracticedWordIds: [dateWord],
      unpracticedCount: 1,
      missingWordIds: [customToken],
      missingCount: 1,
      canReset: true,
    });

    const batchResult = await resets.resetSpellingState(
      {
        source: batchPreview.source,
        wordIds: batchPreview.wordIds,
        confirmation: batchPreview.confirmation,
        confirmed: true,
      },
      0,
    );
    expect(batchResult.resetWordIds).toEqual([banana, cherry]);
    const afterBatch = await snapshotAllTables(database);
    expect(afterBatch.generation).toEqual(beforeBatch.generation);
    for (const tableName of userTableNames) {
      if (tableName === 'spellingCards') {
        expect(afterBatch.tables.spellingCards).toEqual([]);
      } else {
        expect(afterBatch.tables[tableName]).toEqual(beforeBatch.tables[tableName]);
      }
    }

    const hist = await historyService.getWordLearningHistory(apple);
    expect(hist.spellingCard).toBeNull();
    expect(hist.spelling.total).toBe(1);
    expect(hist.recallCard).not.toBeNull();
  });

  it('CE-4 & CE-5: shared wordbooks sync, case-distinct WordIds (US vs us), and custom words', async () => {
    const books = createWordbookService(database);
    const dict = createDictionaryService(database);
    const resets = createSpellingResetService(database);
    const wordList = createLearningWordListService(database, clock);

    const bookA = await books.createWordbook('词本A');
    const bookB = await books.createWordbook('词本B');
    const bookC = await books.createWordbook('词本C');

    await dict.saveCustomWord({ word: 'zyxcustom', translation: 'n. 自定义词' }, null, 0);
    await books.addWordbookWords(bookA.id, [apple, upperUS, lowerUs, customToken]);
    await books.addWordbookWords(bookB.id, [apple]);
    await books.addWordbookWords(bookC.id, [apple]);

    await completeSpellingAnswers(database, bookA.id, [
      { wordId: apple, answer: 'apple' },
      { wordId: upperUS, answer: 'US' },
      { wordId: lowerUs, answer: 'us' },
      { wordId: customToken, answer: 'zyxcustom' },
    ]);

    // Preview apple + upperUS + customToken from bookA (leaving lowerUs untouched).
    const preview = await resets.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookA.id },
      wordIds: [apple, upperUS, customToken],
      expectedGeneration: 0,
    });
    expect(preview.affectedWordbooks[0].wordbookId).toBe(bookA.id);
    expect(new Set(preview.affectedWordbooks.map((b) => b.wordbookId))).toEqual(
      new Set([bookA.id, bookB.id, bookC.id]),
    );
    expect(new Set(preview.sharedOtherWordbooks.map((b) => b.name))).toEqual(
      new Set(['词本B', '词本C']),
    );

    await resets.resetSpellingState(
      {
        source: preview.source,
        wordIds: preview.wordIds,
        confirmation: preview.confirmation,
        confirmed: true,
      },
      0,
    );

    // A, B, C all synchronously reflect unpracticed status for apple; lowerUs remains practiced.
    expect((await books.getWordbookStats(bookA.id)).practiced).toBe(1);
    expect((await books.getWordbookStats(bookB.id)).practiced).toBe(0);
    expect((await books.getWordbookStats(bookC.id)).practiced).toBe(0);
    expect(await database.spellingCards.get(upperUS)).toBeUndefined();
    expect((await database.spellingCards.get(lowerUs))?.status).toBe('correct');
    expect(await database.spellingCards.get(customToken)).toBeUndefined();
    expect((await database.customWords.get(customToken))?.translation).toBe('n. 自定义词');

    const listB = await wordList.listLearningWords(bookB.id);
    expect(listB.items[0].spellingStatus).toBe('unpracticed');
  });

  it('CE-6, CE-7, CE-8: preserves history/accuracy/duration & daily quota completed count, and restarts streak from 0', async () => {
    const books = createWordbookService(database);
    const sessions = createSpellingSessionService(database, clock);
    const resets = createSpellingResetService(database);
    const statsService = createSpellingStatisticsService(database);

    const bookA = await books.createWordbook('日常拼写');
    await books.addWordbookWords(bookA.id, [apple, banana]);

    // Configure daily spelling target = 2 and complete apple in daily mode + 2 more manual rounds to reach mastered.
    const studyDate = studyDateAt(clock(), 240);
    await sessions.updateDailySpellingPlan(2, studyDate, 0);
    await completeSpellingAnswers(
      database,
      bookA.id,
      [{ wordId: apple, answer: 'apple', durationMs: 3_000 }],
      'daily',
    );
    currentAt = new Date(+currentAt + 60_000);
    await completeSpellingAnswers(database, bookA.id, [{ wordId: apple, answer: 'apple', durationMs: 2_500 }]);
    currentAt = new Date(+currentAt + 60_000);
    await completeSpellingAnswers(database, bookA.id, [{ wordId: apple, answer: 'apple', durationMs: 2_000 }]);

    const cardBefore = await database.spellingCards.get(apple);
    expect(cardBefore?.status).toBe('mastered');
    expect(cardBefore?.consecutiveFirstTryWithoutHints).toBe(spellingMasteryStreak);
    expect((await sessions.getDailySpellingPlan()).completed).toBe(1);

    const beforeStats = await statsService.getSpellingStatistics();
    const preview = await resets.previewSpellingReset({ source: { kind: 'word' }, wordIds: [apple] });
    await resets.resetSpellingState(
      { source: preview.source, wordIds: preview.wordIds, confirmation: preview.confirmation, confirmed: true },
      0,
    );

    // CE-6: history, accuracy, duration preserved; current card status returns to unpracticed.
    const afterStats = await statsService.getSpellingStatistics();
    expect(afterStats.scoredCount).toBe(beforeStats.scoredCount);
    expect(afterStats.accuracy).toBe(beforeStats.accuracy);
    expect(afterStats.activeDurationMs).toBe(7_500);
    expect(afterStats.statuses.mastered).toBe(0);
    expect(afterStats.statuses.unpracticed).toBe(2);

    const fullStats = await readStatisticsSnapshot(database, '7d', clock);
    expect(fullStats.lifetime.spelling.scoredCount).toBe(3);
    expect(fullStats.lifetime.spelling.activeDurationMs).toBe(7_500);

    // CE-7: daily completed count does NOT regress.
    const planAfter = await sessions.getDailySpellingPlan();
    expect(planAfter.completed).toBe(1);
    expect(planAfter.remaining).toBe(1);

    // CE-8: next valid Good submission starts fresh card (streak=1, status='correct', reps=1), NOT 'mastered'!
    currentAt = new Date(+currentAt + 60_000);
    await completeSpellingAnswers(database, bookA.id, [{ wordId: apple, answer: 'apple', durationMs: 1_000 }]);
    const card1 = await database.spellingCards.get(apple);
    expect(card1?.status).toBe('correct');
    expect(card1?.consecutiveFirstTryWithoutHints).toBe(1);
    expect(card1?.fsrs.reps).toBe(1);

    // Hint-used correct (Hard) resets streak to 0.
    currentAt = new Date(+currentAt + 60_000);
    await completeSpellingAnswers(database, bookA.id, [
      { wordId: apple, answer: 'apple', useHint: true, durationMs: 1_000 },
    ]);
    const card2 = await database.spellingCards.get(apple);
    expect(card2?.status).toBe('correct');
    expect(card2?.consecutiveFirstTryWithoutHints).toBe(0);

    // Needs 3 fresh hint-free Good submissions to reach mastered again.
    for (let i = 1; i <= 3; i++) {
      currentAt = new Date(+currentAt + 60_000);
      await completeSpellingAnswers(database, bookA.id, [{ wordId: apple, answer: 'apple', durationMs: 1_000 }]);
      const c = await database.spellingCards.get(apple);
      expect(c?.consecutiveFirstTryWithoutHints).toBe(i);
      expect(c?.status).toBe(i === 3 ? 'mastered' : 'correct');
    }
  });

  it('CE-10 & CE-11: blocks active spelling current/pending items (including non-active book), allows completed & already-answered items', async () => {
    const books = createWordbookService(database);
    const sessions = createSpellingSessionService(database, clock);
    const resets = createSpellingResetService(database);

    const bookA = await books.createWordbook('词本A');
    const bookB = await books.createWordbook('词本B');
    await books.addWordbookWords(bookA.id, [apple, banana, cherry]);
    await books.addWordbookWords(bookB.id, [apple, banana, cherry]);

    // First complete a round so all 3 words have practiced spellingCards.
    await completeSpellingAnswers(database, bookA.id, [
      { wordId: apple, answer: 'apple' },
      { wordId: banana, answer: 'banana' },
      { wordId: cherry, answer: 'cherry' },
    ]);

    // Start a NEW active spelling session in bookA: [apple, banana, cherry].
    // Answer apple (position 0 -> position 1). Now apple is already answered, banana is current, cherry is upcoming pending.
    const activeStart = await sessions.startSpellingSession(
      {
        prompt: 'translation',
        selection: 'manual',
        wordIds: [apple, banana, cherry],
        requestId: createSpellingRequestId(),
        wordbookId: bookA.id,
        studyDate: studyDateAt(clock(), 240),
      },
      0,
    );
    if (!activeStart || activeStart.state !== 'ready') throw new Error('Expected active session');
    await sessions.submitSpellingAnswer(
      {
        sessionId: activeStart.session.id,
        operationId: activeStart.current.operationId,
        answer: 'apple',
        activeDurationMs: 1_200,
      },
      0,
    );

    // Switch active wordbook to bookB so bookA's active session is in book-changed state — MUST STILL BLOCK!
    await books.setActiveWordbook(bookB.id);

    const beforeBlocked = await snapshotAllTables(database);

    // CE-10: current word (banana) is blocked with includesCurrentWord = true.
    const currentBlocked = await resets.previewSpellingReset({
      source: { kind: 'word' },
      wordIds: [banana],
    });
    expect(currentBlocked.canReset).toBe(false);
    expect(currentBlocked.blockingActiveSessions).toHaveLength(1);
    expect(currentBlocked.blockingActiveSessions[0]).toMatchObject({
      sessionId: activeStart.session.id,
      wordbookId: bookA.id,
      wordbookName: '词本A',
      position: 1,
      queueLength: 3,
      blockedWordIds: [banana],
      includesCurrentWord: true,
    });
    await expect(
      resets.resetSpellingState({
        source: currentBlocked.source,
        wordIds: currentBlocked.wordIds,
        confirmation: currentBlocked.confirmation,
        confirmed: true,
      }),
    ).rejects.toMatchObject({ code: 'active-session-conflict' });

    // CE-10: upcoming pending word (cherry) is blocked with includesCurrentWord = false.
    const pendingBlocked = await resets.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookB.id },
      wordIds: [apple, cherry],
    });
    expect(pendingBlocked.canReset).toBe(false);
    expect(pendingBlocked.blockingActiveSessions[0]).toMatchObject({
      blockedWordIds: [cherry],
      includesCurrentWord: false,
    });
    await expect(
      resets.resetSpellingState({
        source: pendingBlocked.source,
        wordIds: pendingBlocked.wordIds,
        confirmation: pendingBlocked.confirmation,
        confirmed: true,
      }),
    ).rejects.toMatchObject({ code: 'active-session-conflict' });
    // Atomic: apple was NOT partially deleted when cherry was blocked!
    expect(await snapshotAllTables(database)).toEqual(beforeBlocked);

    // CE-11: already-answered word (apple, index 0 < position 1) is NOT blocked!
    const answeredPreview = await resets.previewSpellingReset({
      source: { kind: 'word' },
      wordIds: [apple],
    });
    expect(answeredPreview.canReset).toBe(true);
    expect(answeredPreview.blockingActiveSessions).toEqual([]);
    await resets.resetSpellingState({
      source: answeredPreview.source,
      wordIds: answeredPreview.wordIds,
      confirmation: answeredPreview.confirmation,
      confirmed: true,
    });
    expect(await database.spellingCards.get(apple)).toBeUndefined();
    // Active session checkpoint & position untouched!
    expect((await database.learningSessions.get(activeStart.session.id))?.position).toBe(1);

    // If bookA is deleted (session becomes book-deleted), dead session no longer blocks banana/cherry!
    await books.deleteWordbook(bookA.id);
    const afterDeletePreview = await resets.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookB.id },
      wordIds: [banana, cherry],
    });
    expect(afterDeletePreview.canReset).toBe(true);
    expect(afterDeletePreview.blockingActiveSessions).toEqual([]);
  });

  it('CE-12, CE-13, CE-14: concurrent rating, frozen-clock reset+repractice ABA, membership/book changes, and non-conflicting benign changes', async () => {
    const books = createWordbookService(database);
    const books2 = createWordbookService(second);
    const resets = createSpellingResetService(database);
    const resets2 = createSpellingResetService(second);

    const bookA = await books.createWordbook('词本A');
    const bookB = await books.createWordbook('词本B');
    await books.addWordbookWords(bookA.id, [apple, banana, cherry]);
    await completeSpellingAnswers(database, bookA.id, [
      { wordId: apple, answer: 'apple' },
      { wordId: banana, answer: 'banana' },
      { wordId: cherry, answer: 'cherry' },
    ]);

    // Benign changes: switching activeWordbookId, crossing study day, and rating unrelated word (cherry) do NOT invalidate preview!
    const benignPreview = await resets.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookA.id },
      wordIds: [banana],
    });
    await books2.setActiveWordbook(bookB.id);
    currentAt = new Date(2026, 11, 12, 8, 0, 0); // +2 study days
    await books2.setActiveWordbook(bookA.id);
    await completeSpellingAnswers(second, bookA.id, [{ wordId: cherry, answer: 'cherry' }]);
    await books2.setActiveWordbook(bookB.id);
    // Confirming banana STILL succeeds cleanly!
    const benignResult = await resets.resetSpellingState({
      source: benignPreview.source,
      wordIds: benignPreview.wordIds,
      confirmation: benignPreview.confirmation,
      confirmed: true,
    });
    expect(benignResult.resetWordIds).toEqual([banana]);

    // Restore active book to bookA for subsequent tests.
    await books.setActiveWordbook(bookA.id);

    // CE-12: another connection submits a new spelling rating for apple after preview -> preview-changed!
    const p12 = await resets.previewSpellingReset({ source: { kind: 'word' }, wordIds: [apple] });
    await completeSpellingAnswers(second, bookA.id, [{ wordId: apple, answer: 'apple' }]);
    await expect(
      resets.resetSpellingState({ source: p12.source, wordIds: p12.wordIds, confirmation: p12.confirmation, confirmed: true }),
    ).rejects.toMatchObject({ code: 'preview-changed' });
    expect((await database.spellingCards.get(apple))?.fsrs.reps).toBe(2);

    // CE-13: reset-then-repractice ABA under FROZEN clock (exact same ms, exact same rating)!
    // Re-create single-rep card on banana at frozen clock.
    await completeSpellingAnswers(database, bookA.id, [{ wordId: banana, answer: 'banana' }]);
    const p13 = await resets.previewSpellingReset({ source: { kind: 'word' }, wordIds: [banana] });
    // Second connection resets banana AND immediately re-practices banana with identical Good answer at the EXACT same timestamp!
    const p13Second = await resets2.previewSpellingReset({ source: { kind: 'word' }, wordIds: [banana] });
    await resets2.resetSpellingState({
      source: p13Second.source,
      wordIds: p13Second.wordIds,
      confirmation: p13Second.confirmation,
      confirmed: true,
    });
    await completeSpellingAnswers(second, bookA.id, [{ wordId: banana, answer: 'banana' }]);
    await expect(
      resets.resetSpellingState({ source: p13.source, wordIds: p13.wordIds, confirmation: p13.confirmation, confirmed: true }),
    ).rejects.toMatchObject({ code: 'preview-changed' });
    expect(await database.spellingCards.get(banana)).toBeDefined();

    // CE-14: shared book added, member removed, and source book deleted
    const p14Add = await resets.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookA.id },
      wordIds: [apple],
    });
    await books2.addWordbookWords(bookB.id, [apple]);
    await expect(
      resets.resetSpellingState({ source: p14Add.source, wordIds: p14Add.wordIds, confirmation: p14Add.confirmation, confirmed: true }),
    ).rejects.toMatchObject({ code: 'preview-changed' });

    const p14Remove = await resets.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookA.id },
      wordIds: [apple],
    });
    await books2.removeWordbookWords(bookA.id, [apple]);
    await expect(
      resets.resetSpellingState({
        source: p14Remove.source,
        wordIds: p14Remove.wordIds,
        confirmation: p14Remove.confirmation,
        confirmed: true,
      }),
    ).rejects.toMatchObject({ code: 'preview-changed' });

    const p14DeleteBook = await resets.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookA.id },
      wordIds: [banana],
    });
    await books2.deleteWordbook(bookA.id);
    await expect(
      resets.resetSpellingState({
        source: p14DeleteBook.source,
        wordIds: p14DeleteBook.wordIds,
        confirmation: p14DeleteBook.confirmation,
        confirmed: true,
      }),
    ).rejects.toBeInstanceOf(WordbookError);
  });

  it('CE-15 & CE-16: concurrent overlapping resets (atomic exclusion) and mid-transaction failure full rollback', async () => {
    const books = createWordbookService(database);
    const resets1 = createSpellingResetService(database);
    const resets2 = createSpellingResetService(second);

    const bookA = await books.createWordbook('并发词本');
    await books.addWordbookWords(bookA.id, [apple, banana, cherry]);
    await completeSpellingAnswers(database, bookA.id, [
      { wordId: apple, answer: 'apple' },
      { wordId: banana, answer: 'banana' },
      { wordId: cherry, answer: 'cherry' },
    ]);

    // CE-15: overlapping sets [apple, banana] vs [banana, cherry] simultaneously!
    const p1 = await resets1.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookA.id },
      wordIds: [apple, banana],
    });
    const p2 = await resets2.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookA.id },
      wordIds: [banana, cherry],
    });
    const [r1, r2] = await Promise.allSettled([
      resets1.resetSpellingState({ source: p1.source, wordIds: p1.wordIds, confirmation: p1.confirmation, confirmed: true }),
      resets2.resetSpellingState({ source: p2.source, wordIds: p2.wordIds, confirmation: p2.confirmation, confirmed: true }),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(SpellingResetError);
    expect(((rejected[0] as PromiseRejectedResult).reason as SpellingResetError).code).toBe('preview-changed');

    // Exactly the winner's 2 cards deleted; the loser's unique card MUST remain intact (no partial delete)!
    if (r1.status === 'fulfilled') {
      expect(await database.spellingCards.get(apple)).toBeUndefined();
      expect(await database.spellingCards.get(banana)).toBeUndefined();
      expect(await database.spellingCards.get(cherry)).toBeDefined();
    } else {
      expect(await database.spellingCards.get(apple)).toBeDefined();
      expect(await database.spellingCards.get(banana)).toBeUndefined();
      expect(await database.spellingCards.get(cherry)).toBeUndefined();
    }

    // CE-16: multi-chunk (1,200 words) mid-transaction failure rolls back chunk 1 completely!
    const adapter = await createFsrsAdapter(0.9);
    const bulkIds: WordId[] = Array.from({ length: 1_200 }, (_, i) => createWordId(`rollbackword${i}`));
    const cardsToSeed: SpellingCard[] = bulkIds.map((wordId) =>
      scoredSpellingCard(wordId, undefined, 'Good', adapter.review(wordId, adapter.newCard(wordId, currentAt), 'Good', currentAt)),
    );
    await appendWordbookMembers(database, bookA.id, bulkIds);
    await database.spellingCards.bulkPut(cardsToSeed);
    const beforeRollback = await snapshotAllTables(database);
    const pRollback = await resets1.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookA.id },
      wordIds: bulkIds,
    });
    expect(pRollback.resettableCount).toBe(1_200);

    const origBulkDelete = database.spellingCards.bulkDelete.bind(database.spellingCards);
    let callCount = 0;
    vi.spyOn(database.spellingCards, 'bulkDelete').mockImplementation((keys) => {
      callCount += 1;
      if (callCount === 2) {
        return Dexie.Promise.reject(new Error('injected-chunk-2-failure'));
      }
      return origBulkDelete(keys);
    });

    await expect(
      resets1.resetSpellingState({
        source: pRollback.source,
        wordIds: pRollback.wordIds,
        confirmation: pRollback.confirmation,
        confirmed: true,
      }),
    ).rejects.toThrow('injected-chunk-2-failure');
    expect(callCount).toBe(2);
    expect(hasAppWrites()).toBe(false);
    // Complete rollback across all 13 tables + generation!
    expect(await snapshotAllTables(database)).toEqual(beforeRollback);
  });

  it('CE-17 & CE-18: generation-changed priority after restore and generation-unavailable distinction', async () => {
    const books = createWordbookService(database);
    const resets = createSpellingResetService(database);
    const backup = createBackupService(database, clock);

    const bookA = await books.createWordbook('代次词本');
    await books.addWordbookWords(bookA.id, [apple]);
    await completeSpellingAnswers(database, bookA.id, [{ wordId: apple, answer: 'apple' }]);

    const preview = await resets.previewSpellingReset({
      source: { kind: 'word' },
      wordIds: [apple],
      expectedGeneration: 0,
    });

    // Perform full backup & restore -> generation advances from 0 to 1!
    const exported = await backup.exportBackup();
    const validated = await backup.validateBackup(exported.text);
    const prep = await backup.prepareRestore(validated, 0);
    const restored = await backup.restoreBackup(prep, true);
    expect(restored.status).toBe('restored');
    expect(await readDataGeneration(database)).toBe(1);

    const beforeStale = await snapshotAllTables(database);
    await expect(
      resets.previewSpellingReset({
        source: { kind: 'word' },
        wordIds: [apple],
        expectedGeneration: 0,
      }),
    ).rejects.toMatchObject({ name: 'DataGenerationError', code: 'generation-changed' });
    await expect(
      resets.resetSpellingState(
        { source: preview.source, wordIds: preview.wordIds, confirmation: preview.confirmation, confirmed: true },
        0,
      ),
    ).rejects.toMatchObject({ name: 'DataGenerationError', code: 'generation-changed' });
    expect(await snapshotAllTables(database)).toEqual(beforeStale);

    // CE-18: generation-unavailable when runtimeState3 generation row is missing.
    await database.runtimeState.delete('generation');
    await expect(
      resets.previewSpellingReset({ source: { kind: 'word' }, wordIds: [apple] }),
    ).rejects.toMatchObject({ name: 'DataGenerationError', code: 'generation-unavailable' });
    await expect(
      resets.resetSpellingState(
        { source: preview.source, wordIds: preview.wordIds, confirmation: preview.confirmation, confirmed: true },
        1,
      ),
    ).rejects.toMatchObject({ name: 'DataGenerationError', code: 'generation-unavailable' });
    expect(await database.spellingCards.get(apple)).toBeDefined();
  });

  it('CE-22, CE-23, CE-24: Backup v4 round-trip, independent export invalidation/preservation, 8A note lock & 8B read-only services', async () => {
    const books = createWordbookService(database);
    const dict = createDictionaryService(database);
    const sessions = createSpellingSessionService(database, clock);
    const resets = createSpellingResetService(database);
    const backup = createBackupService(database, clock);
    const exporter = createExportService(database, clock);

    const bookA = await books.createWordbook('综合词本');
    const bookB = await books.createWordbook('共享词本');
    await books.addWordbookWords(bookA.id, [apple, banana]);
    await books.addWordbookWords(bookB.id, [apple]);

    const noteInitial = await dict.saveWordNote(apple, { text: '初始笔记', examples: ['Ex1'] }, 0, null);
    const round = await completeSpellingAnswers(database, bookA.id, [
      { wordId: apple, answer: 'aple', durationMs: 2_200 }, // Again (mistake)
      { wordId: banana, answer: 'banana', durationMs: 1_500 }, // Good
    ]);

    // Capture pre-reset backup & exports.
    const preResetBackup = await backup.exportBackup();
    const csvWithSpellingBefore = await exporter.previewWordbookExport({
      wordbookId: bookA.id,
      format: 'csv',
      fields: ['word', 'spellingStatus', 'spellingNextReviewAt'],
    });
    const csvNoSpellingBefore = await exporter.previewWordbookExport({
      wordbookId: bookA.id,
      format: 'csv',
      fields: ['word', 'phonetic', 'translation'],
    });
    const txtBefore = await exporter.previewWordbookExport({
      wordbookId: bookA.id,
      format: 'txt',
    });
    const roundReviewBefore = await sessions.getSpellingRoundReview(round.sessionId, 0);

    // Execute legal spelling reset on apple.
    const preview = await resets.previewSpellingReset({
      source: { kind: 'wordbook', wordbookId: bookA.id },
      wordIds: [apple],
      expectedGeneration: 0,
    });
    await resets.resetSpellingState(
      { source: preview.source, wordIds: preview.wordIds, confirmation: preview.confirmation, confirmed: true },
      0,
    );

    // CE-23: CSV with spelling fields MUST change snapshotSignature; TXT and CSV without spelling MUST NOT!
    const csvWithSpellingAfter = await exporter.previewWordbookExport({
      wordbookId: bookA.id,
      format: 'csv',
      fields: ['word', 'spellingStatus', 'spellingNextReviewAt'],
    });
    const csvNoSpellingAfter = await exporter.previewWordbookExport({
      wordbookId: bookA.id,
      format: 'csv',
      fields: ['word', 'phonetic', 'translation'],
    });
    const txtAfter = await exporter.previewWordbookExport({
      wordbookId: bookA.id,
      format: 'txt',
    });
    expect(csvWithSpellingAfter.snapshotSignature).not.toBe(csvWithSpellingBefore.snapshotSignature);
    expect(csvWithSpellingAfter.previewRows[0].cells).toEqual(['apple', '未拼写', '']);
    expect(csvNoSpellingAfter.snapshotSignature).toBe(csvNoSpellingBefore.snapshotSignature);
    expect(txtAfter.snapshotSignature).toBe(txtBefore.snapshotSignature);

    // Learning records CSV & JSON retain all real spellingReviews!
    const recordsCsv = await exporter.exportLearningRecords({
      modules: ['spelling'],
      format: 'csv',
      datePreset: 'all',
    });
    const recordsJson = await exporter.exportLearningRecords({
      modules: ['spelling'],
      format: 'json',
      datePreset: 'all',
    });
    expect(recordsCsv.totalRecords).toBe(2);
    expect(recordsCsv.content).toContain('apple');
    expect(JSON.parse(recordsJson.content).records.spelling).toHaveLength(2);

    // CE-24: 8A note optimistic lock still enforces NOTE_CHANGED; 8B getSpellingRoundReview & listWordbooksForWord intact!
    await dict.saveWordNote(apple, { text: '他页更新', examples: ['Ex2'] }, 0, noteInitial);
    await expect(
      dict.saveWordNote(apple, { text: '旧草稿', examples: ['Ex3'] }, 0, noteInitial),
    ).rejects.toMatchObject({ name: 'DictionaryError', code: 'NOTE_CHANGED' });
    const roundReviewAfter = await sessions.getSpellingRoundReview(round.sessionId, 0);
    expect(roundReviewAfter.totalMistakeReviewCount).toBe(roundReviewBefore.totalMistakeReviewCount);
    expect(roundReviewAfter.uniqueMistakeWordCount).toBe(1);
    expect(roundReviewAfter.answered).toHaveLength(2);
    expect((await books.listWordbooksForWord(apple, 0)).wordbooks).toHaveLength(2);

    // CE-22: Full Backup v4 export -> validateBackup -> restore into isolated DB!
    const postResetBackup = await backup.exportBackup();
    const isolated = new WordFlowDatabase(crypto.randomUUID());
    try {
      await seedBuiltinWords(isolated, [
        { word: 'apple', translation: 'n. 苹果' },
        { word: 'banana', translation: 'n. 香蕉' },
      ]);
      const isoBackup = createBackupService(isolated, clock);
      const validated = await isoBackup.validateBackup(postResetBackup.text);
      expect(validated.preview.counts.spellingCards).toBe(1); // only banana
      expect(validated.preview.counts.spellingReviews).toBe(2); // both apple & banana preserved
      const prep = await isoBackup.prepareRestore(validated, 0);
      const restored = await isoBackup.restoreBackup(prep, true);
      expect(restored.status).toBe('restored');

      const isoHistory = await createWordLearningHistoryService(isolated).getWordLearningHistory(apple);
      expect(isoHistory.spellingCard).toBeNull();
      expect(isoHistory.spelling.total).toBe(1);
      expect((await createSpellingSessionService(isolated, clock).getSpellingSummary(round.sessionId)).scoredCount).toBe(2);

      // Next real spelling answer after restore creates fresh card cleanly!
      currentAt = new Date(+currentAt + 60_000);
      await completeSpellingAnswers(isolated, bookA.id, [{ wordId: apple, answer: 'apple' }], 'manual', 1);
      const nextCard = await isolated.spellingCards.get(apple);
      expect(nextCard?.status).toBe('correct');
      expect(nextCard?.consecutiveFirstTryWithoutHints).toBe(1);
      expect(nextCard?.fsrs.reps).toBe(1);

      // Pre-reset legacy backup also validates and restores cleanly!
      const validatedPre = await isoBackup.validateBackup(preResetBackup.text);
      const prepPre = await isoBackup.prepareRestore(validatedPre, 1);
      expect((await isoBackup.restoreBackup(prepPre, true)).status).toBe('restored');
      expect((await isolated.spellingCards.get(apple))?.status).toBe('incorrect');
    } finally {
      await isolated.delete();
    }
  });

  it('CE-25: large batch performance and zero silent truncation for 100, 1,000, and 5,000 targets', async () => {
    const books = createWordbookService(database);
    const resets = createSpellingResetService(database);
    const adapter = await createFsrsAdapter(0.9);

    const bookMain = await books.createWordbook('大批量主词本');
    const bookShared = await books.createWordbook('大批量共享本');
    const allIds: WordId[] = Array.from({ length: 5_000 }, (_, idx) => createWordId(`perfword${idx}`));
    await appendWordbookMembers(database, bookMain.id, allIds);
    await appendWordbookMembers(database, bookShared.id, allIds.slice(0, 500));

    const ratings: SpellingRating[] = ['Good', 'Hard', 'Again'];
    const cards: SpellingCard[] = allIds.map((wordId, idx) =>
      scoredSpellingCard(
        wordId,
        undefined,
        ratings[idx % 3],
        adapter.review(wordId, adapter.newCard(wordId, currentAt), ratings[idx % 3], currentAt),
      ),
    );
    await database.spellingCards.bulkPut(cards);

    const metrics: Array<{ size: number; previewMs: number; resetMs: number }> = [];
    for (const size of [100, 1_000, 5_000]) {
      const targetIds = allIds.slice(0, size);
      // Re-seed cards deleted by previous scale run so each size resets all `size` cards.
      const missingCards = cards.slice(0, size);
      await database.spellingCards.bulkPut(missingCards);

      const t0 = performance.now();
      const preview = await resets.previewSpellingReset({
        source: { kind: 'wordbook', wordbookId: bookMain.id },
        wordIds: targetIds,
        expectedGeneration: 0,
      });
      const previewMs = performance.now() - t0;

      expect(preview.selectedCount).toBe(size);
      expect(preview.resettableCount).toBe(size);
      expect(preview.unpracticedCount).toBe(0);
      expect(preview.canReset).toBe(true);
      expect(preview.sharedOtherWordbooks).toHaveLength(1);
      expect(preview.sharedOtherWordbooks[0].affectedWordCount).toBe(Math.min(size, 500));

      const t1 = performance.now();
      const result = await resets.resetSpellingState(
        {
          source: preview.source,
          wordIds: preview.wordIds,
          confirmation: preview.confirmation,
          confirmed: true,
        },
        0,
      );
      const resetMs = performance.now() - t1;
      expect(result.resetCount).toBe(size);
      expect(result.resetWordIds).toHaveLength(size);
      expect(await database.spellingCards.count()).toBe(5_000 - size);
      metrics.push({ size, previewMs: Math.round(previewMs * 10) / 10, resetMs: Math.round(resetMs * 10) / 10 });
    }

    // Log benchmark metrics for delivery report verification.
    console.info('[CE-25 spelling-reset perf]', JSON.stringify(metrics));
    expect(metrics.every((m) => m.previewMs < 10_000 && m.resetMs < 10_000)).toBe(true);
  }, 30_000);
});

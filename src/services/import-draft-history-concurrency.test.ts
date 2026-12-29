import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { userTableNames, WordFlowDatabase, type UserTableName } from '../db/database';
import { now } from '../lib/clock';
import { studyDateAt } from '../lib/study-day';
import { createWordId, normalizeWordForMatch } from '../lib/word-identity';
import type { FsrsCardState, LearningSession, RecallReview, SpellingReview, WordId } from '../types';
import { createBackupService } from './backup';
import { backupTableNames } from './backup-format';
import { DataGenerationError, readDataGeneration } from './data-generation';
import { createDictionaryService } from './dictionary';
import { createImportDraftPreviewService } from './import-draft-preview';
import { createRecallSessionService } from './recall-sessions';
import { createSpellingResetService } from './spelling-reset';
import { createSpellingSessionService } from './spelling-sessions';
import { createWordImportService, WordImportError } from './word-import';
import { createWordbookService } from './wordbooks';

async function snapshotAll(database: WordFlowDatabase) {
  expect(backupTableNames).toHaveLength(13);
  const tables = Object.fromEntries(
    await Promise.all(backupTableNames.map(async (name) => [name, await database[name].toArray()] as const)),
  );
  const generation = await database.runtimeState.get('generation');
  const dictionary = await database.dictionary.toArray();
  const dictionaryImports = await database.dictionaryImports.toArray();
  return { tables, generation, dictionary, dictionaryImports };
}

function makeDictEntry(version: string, word: string, translation = `def ${word}`) {
  return {
    version,
    id: createWordId(word),
    normalizedWord: normalizeWordForMatch(word),
    word,
    phonetic: '',
    translation,
    definition: '',
    partOfSpeech: '',
    inflections: [],
    tags: [],
    collins: 0,
    oxford: false,
  };
}

function makeFsrsState(): FsrsCardState {
  return {
    state: 'review',
    dueAt: 1_900_000_000_000,
    stability: 4,
    difficulty: 5,
    elapsedDays: 1,
    scheduledDays: 4,
    learningSteps: 0,
    reps: 2,
    lapses: 0,
    lastReviewAt: 1_800_000_000_000,
  };
}

function makeRecallReview(id: string, wordId: WordId, reviewedAt: number): RecallReview {
  return {
    id,
    wordId,
    sessionId: 'hist-recall-session',
    studyDate: '2025-01-01',
    reviewedAt,
    task: 'review',
    rating: 'Good',
  };
}

function makeSpellingReview(id: string, wordId: WordId, reviewedAt: number): SpellingReview {
  return {
    id,
    wordId,
    sessionId: 'hist-spelling-session',
    studyDate: '2025-01-01',
    reviewedAt,
    rating: 'Good',
  };
}

/** Deterministic PRNG (Mulberry32) for fixed-seed differential tests. */
function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Instrument native IDB cursor steps on review tables inside a Dexie database instance. */
function instrumentReviewCursors(
  database: WordFlowDatabase,
  hooks?: {
    onReviewKey?: (info: { storeName: string; totalSteps: number; key: unknown }) => void;
    onReviewCursorDone?: (storeName: string) => void;
  },
) {
  let totalTx = 0;
  let reviewCursorOpens = 0;
  let reviewKeySteps = 0;
  const origTx = database.transaction.bind(database);
  const recallName = database.recallReviews.name;
  const spellingName = database.spellingReviews.name;

  database.transaction = ((...args: unknown[]) => {
    totalTx++;
    const lastIdx = args.length - 1;
    const origCb = args[lastIdx];
    if (typeof origCb === 'function') {
      args[lastIdx] = function (tx: { idbtrans: IDBTransaction }) {
        const idbTx = tx.idbtrans;
        if (idbTx) {
          const origObjectStore = idbTx.objectStore.bind(idbTx);
          idbTx.objectStore = (storeName: string) => {
            const store = origObjectStore(storeName);
            if (storeName === recallName || storeName === spellingName) {
              const origIndex = store.index.bind(store);
              store.index = (indexName: string) => {
                const idx = origIndex(indexName);
                const origOpen = idx.openKeyCursor.bind(idx);
                idx.openKeyCursor = (...openArgs: Parameters<IDBIndex['openKeyCursor']>) => {
                  reviewCursorOpens++;
                  const req = origOpen(...openArgs);
                  req.addEventListener('success', () => {
                    if (req.result) {
                      reviewKeySteps++;
                      hooks?.onReviewKey?.({ storeName, totalSteps: reviewKeySteps, key: req.result.key });
                    } else {
                      hooks?.onReviewCursorDone?.(storeName);
                    }
                  });
                  return req;
                };
                return idx;
              };
            }
            return store;
          };
        }
        return origCb.call(this, tx);
      };
    }
    return (origTx as (...a: unknown[]) => unknown)(...args);
  }) as typeof database.transaction;

  return {
    getStats: () => ({ totalTx, reviewCursorOpens, reviewKeySteps }),
    restore: () => {
      database.transaction = origTx;
    },
  };
}

describe('P2-1 historical review query, boundaries & differential parity (H-1..H-20)', () => {
  let dbA: WordFlowDatabase;
  let dbB: WordFlowDatabase;
  let seq = 0;

  beforeEach(() => {
    seq++;
    dbA = new WordFlowDatabase(`import-hist-A-${seq}-${Date.now()}`);
    dbB = new WordFlowDatabase(`import-hist-B-${seq}-${Date.now()}`);
  });

  afterEach(async () => {
    await dbA.delete();
    await dbB.delete();
  });

  async function expectFullDifferentialParity(
    seedBoth: (database: WordFlowDatabase) => Promise<string>,
    spellings: readonly string[],
    options?: { selections?: ReadonlyMap<string, WordId> },
  ) {
    const bookIdA = await seedBoth(dbA);
    const bookIdB = await seedBoth(dbB);
    expect(bookIdA).toBe(bookIdB);

    const beforeA = await snapshotAll(dbA);
    const beforeMembersB = new Set(
      (await dbB.wordbookMembers.where('[wordbookId+wordId]').between([bookIdB, ''], [bookIdB, '\uffff']).primaryKeys()).map(
        ([, wordId]) => wordId,
      ),
    );

    const genA = await readDataGeneration(dbA);
    const genB = await readDataGeneration(dbB);
    const preview = await createImportDraftPreviewService(dbA).previewImportDraft(bookIdA, spellings, {
      expectedGeneration: genA,
      selections: options?.selections,
    });
    const official = await createWordImportService(dbB).importWords(bookIdB, spellings, options, genB);

    // Strictly zero writes across all 13 user tables + runtimeState4 + dictionary + dictionaryImports on DB-A
    expect(await snapshotAll(dbA)).toEqual(beforeA);

    const afterMembersB = new Set(
      (await dbB.wordbookMembers.where('[wordbookId+wordId]').between([bookIdB, ''], [bookIdB, '\uffff']).primaryKeys()).map(
        ([, wordId]) => wordId,
      ),
    );
    const addedMemberIdsB = [...afterMembersB].filter((id) => !beforeMembersB.has(id)).sort();
    const resolvedItems = official.items.filter((i): i is Exclude<typeof i, { status: 'ambiguous' }> => i.status !== 'ambiguous');
    const resolvedUniqueIdsB = new Set(resolvedItems.map((i) => i.wordId));
    const existingResolvedIdsB = [...resolvedUniqueIdsB].filter((id) => beforeMembersB.has(id));
    const ambiguousUniqueInputsB = new Set(
      official.items.filter((i) => i.status === 'ambiguous').map((i) => i.input),
    );

    expect(preview.rawInputCount).toBe(spellings.length);
    expect(preview.validInputCount).toBe(official.counts.total);
    expect(preview.ignoredInputCount).toBe(spellings.length - official.counts.total);
    expect(preview.uniqueTargetCount).toBe(resolvedUniqueIdsB.size);
    expect(preview.addableCount).toBe(addedMemberIdsB.length);
    expect(preview.addableCount).toBe(official.counts.added);
    expect(preview.matchedAddableCount).toBe(official.counts.matched);
    expect(preview.unmatchedAddableCount).toBe(official.counts.unmatched);
    expect(preview.existingCount).toBe(existingResolvedIdsB.length);
    expect(preview.duplicateInputCount).toBe(official.counts.duplicate);
    expect(preview.ambiguousInputCount).toBe(official.counts.ambiguous);
    expect(preview.ambiguousUniqueCount).toBe(ambiguousUniqueInputsB.size);

    return { preview, official, addedMemberIdsB, resolvedUniqueIdsB };
  }

  it('H-1, H-2, H-3, H-8, H-9, H-10, H-11, H-13: empty/recall-only/spelling-only history, review-only identities, case ambiguity & mixed sources', async () => {
    const seedFixedBook = async (database: WordFlowDatabase) => {
      await database.dictionaryImports.put({ id: 'builtin', activeVersion: 'v1', pending: null });
      await database.dictionary.bulkAdd([
        makeDictEntry('v1', 'apple'),
        makeDictEntry('v1', 'US'),
        makeDictEntry('v1', 'us'),
      ]);
      await database.customWords.bulkAdd([
        { id: createWordId('CustomHist'), word: 'CustomHist', normalizedWord: 'customhist', translation: '自定义' },
        { id: createWordId('PlaceHist'), word: 'PlaceHist', normalizedWord: 'placehist', translation: '' },
      ]);
      await database.wordbooks.put({ id: 'fixed-book-1', name: 'A', createdAt: 1000 });
      await database.wordbookMembers.put({ wordbookId: 'fixed-book-1', wordId: createWordId('apple'), position: 0 });
      return 'fixed-book-1';
    };

    // H-1: empty history tables
    await expectFullDifferentialParity(seedFixedBook, ['apple', 'novel_h1']);

    // Re-create clean databases for H-2 (recallReviews only)
    await dbA.delete();
    await dbB.delete();
    dbA = new WordFlowDatabase(`import-h2-A-${Date.now()}`);
    dbB = new WordFlowDatabase(`import-h2-B-${Date.now()}`);
    const seedRecallOnly = async (database: WordFlowDatabase) => {
      const id = await seedFixedBook(database);
      await database.recallReviews.bulkAdd([
        makeRecallReview('r-1', createWordId('RecallSolo'), 1_700_000_001_000),
        makeRecallReview('r-2', createWordId('Apple'), 1_700_000_002_000),
        makeRecallReview('r-3', createWordId('HistAmb'), 1_700_000_003_000),
        makeRecallReview('r-4', createWordId('histamb'), 1_700_000_004_000),
      ]);
      return id;
    };
    const rH2 = await expectFullDifferentialParity(seedRecallOnly, [
      'recallsolo',   // H-2 & H-9: matches RecallSolo via recallReviews
      'APPLE',        // H-11: ambiguous between dict `apple` and history `Apple`
      'HISTAMB',      // H-10: ambiguous between two history WordIds
      'customhist',   // H-13: custom word
      'placehist',    // H-13: placeholder
      'nohistmatch',  // H-8: misses history
    ]);
    expect(rH2.addedMemberIdsB).toEqual(
      [createWordId('CustomHist'), createWordId('PlaceHist'), createWordId('RecallSolo'), createWordId('nohistmatch')].sort(),
    );
    expect(rH2.preview.ambiguousInputCount).toBe(2);

    // Re-create clean databases for H-3 (spellingReviews only) + explicit selection on history ambiguity
    await dbA.delete();
    await dbB.delete();
    dbA = new WordFlowDatabase(`import-h3-A-${Date.now()}`);
    dbB = new WordFlowDatabase(`import-h3-B-${Date.now()}`);
    const seedSpellingOnly = async (database: WordFlowDatabase) => {
      const id = await seedFixedBook(database);
      await database.spellingReviews.bulkAdd([
        makeSpellingReview('s-1', createWordId('SpellSolo'), 1_700_000_001_000),
        makeSpellingReview('s-2', createWordId('SpellAmb'), 1_700_000_002_000),
        makeSpellingReview('s-3', createWordId('spellamb'), 1_700_000_003_000),
      ]);
      return id;
    };
    const rH3 = await expectFullDifferentialParity(
      seedSpellingOnly,
      ['spellsolo', 'SPELLAMB', 'us', 'US', 'Us'],
      { selections: new Map([['SPELLAMB', createWordId('SpellAmb')]]) },
    );
    expect(rH3.addedMemberIdsB).toContain(createWordId('SpellSolo'));
    expect(rH3.addedMemberIdsB).toContain(createWordId('SpellAmb'));
    expect(rH3.preview.ambiguousInputCount).toBe(1); // only `Us` remains ambiguous
  });

  it('H-4, H-5, H-6, H-7: 21,000 review rows, concentrated vs distinct distribution & same-first-char unrelated history avoid scan amplification', async () => {
    // H-4 & H-6: 10,500 recallReviews + 10,500 spellingReviews (10,500 distinct WordIds) + 1,000 unmatched inputs a..z
    await dbA.dictionaryImports.put({ id: 'builtin', activeVersion: 'v1', pending: null });
    await dbA.dictionary.put(makeDictEntry('v1', 'apple'));
    await dbA.wordbooks.put({ id: 'book-h4', name: 'A', createdAt: 1000 });
    await dbA.wordbookMembers.put({ wordbookId: 'book-h4', wordId: createWordId('apple'), position: 0 });

    const recallRows: RecallReview[] = [];
    const spellingRows: SpellingReview[] = [];
    for (let i = 0; i < 10_500; i++) {
      const letter = String.fromCharCode(97 + (i % 26));
      const wid = createWordId(`${letter}dictword${String(i).padStart(5, '0')}`);
      recallRows.push(makeRecallReview(`rr-${i}`, wid, 1_700_000_000_000 + i * 1000));
      spellingRows.push(makeSpellingReview(`sr-${i}`, wid, 1_700_000_000_500 + i * 1000));
    }
    await dbA.recallReviews.bulkPut(recallRows);
    await dbA.spellingReviews.bulkPut(spellingRows);

    const unmatched1000 = Array.from({ length: 1000 }, (_, j) => {
      const letter = String.fromCharCode(97 + (j % 26));
      return `${letter}-never-seen-0-${j}`;
    });

    const before = await snapshotAll(dbA);
    const probe = instrumentReviewCursors(dbA);
    const resH4 = await createImportDraftPreviewService(dbA).previewImportDraft('book-h4', unmatched1000, {
      expectedGeneration: 0,
    });
    const statsH4 = probe.getStats();
    probe.restore();

    expect(resH4).toMatchObject({
      validInputCount: 1000,
      uniqueTargetCount: 1000,
      addableCount: 1000,
      existingCount: 0,
      ambiguousInputCount: 0,
    });
    expect(statsH4.totalTx).toBe(1);
    expect(statsH4.reviewCursorOpens).toBe(2); // 1 per review table, NOT 104!
    expect(statsH4.reviewKeySteps).toBeLessThanOrEqual(120); // ~52 jumps, NOT 21,000!
    expect(await snapshotAll(dbA)).toEqual(before);

    // H-7: single unmatched input `a-never-seen-0` against 404+ 'a'-prefixed words in each review table
    const probeH7 = instrumentReviewCursors(dbA);
    const resH7 = await createImportDraftPreviewService(dbA).previewImportDraft('book-h4', ['a-never-seen-0'], {
      expectedGeneration: 0,
    });
    const statsH7 = probeH7.getStats();
    probeH7.restore();
    expect(resH7).toMatchObject({ addableCount: 1, existingCount: 0 });
    expect(statsH7.reviewCursorOpens).toBe(2);
    expect(statsH7.reviewKeySteps).toBeLessThanOrEqual(6); // jumps straight past all 'a*' history!

    // H-5: 6,000 reviews concentrated on just 15 distinct WordIds (400 reviews per WordId) -> duplicate timestamps skipped!
    await dbB.dictionaryImports.put({ id: 'builtin', activeVersion: 'v1', pending: null });
    await dbB.wordbooks.put({ id: 'book-h5', name: 'A', createdAt: 1000 });
    const concentratedRecall: RecallReview[] = [];
    const concentratedSpelling: SpellingReview[] = [];
    for (let i = 0; i < 3000; i++) {
      const wid = createWordId(`HotWord${i % 15}`);
      concentratedRecall.push(makeRecallReview(`cr-${i}`, wid, 1_700_000_000_000 + i * 100));
      concentratedSpelling.push(makeSpellingReview(`cs-${i}`, wid, 1_700_000_000_050 + i * 100));
    }
    await dbB.recallReviews.bulkPut(concentratedRecall);
    await dbB.spellingReviews.bulkPut(concentratedSpelling);

    const probeH5 = instrumentReviewCursors(dbB);
    const resH5 = await createImportDraftPreviewService(dbB).previewImportDraft(
      'book-h5',
      Array.from({ length: 15 }, (_, i) => `hotword${i}`),
      { expectedGeneration: 0 },
    );
    const statsH5 = probeH5.getStats();
    probeH5.restore();
    expect(resH5).toMatchObject({ addableCount: 15, existingCount: 0 });
    expect(statsH5.reviewCursorOpens).toBe(2);
    expect(statsH5.reviewKeySteps).toBeLessThanOrEqual(40); // skips all 5,970 duplicate timestamp rows!
  }, 30_000);

  it('H-12, H-19, H-20: non-ASCII, accents, combining marks, punctuation, order permutation & empty/dup/ambiguous edge cases', async () => {
    const seedUnicode = async (database: WordFlowDatabase) => {
      await database.dictionaryImports.put({ id: 'builtin', activeVersion: 'v1', pending: null });
      await database.dictionary.bulkAdd([
        makeDictEntry('v1', 'apple'),
        makeDictEntry('v1', "don't"),
        makeDictEntry('v1', 'well-known'),
      ]);
      await database.wordbooks.put({ id: 'book-u', name: 'U', createdAt: 1000 });
      await database.wordbookMembers.put({ wordbookId: 'book-u', wordId: createWordId('apple'), position: 0 });
      await database.recallReviews.bulkAdd([
        makeRecallReview('ru-1', createWordId('Café'), 1_700_000_001_000),
        makeRecallReview('ru-2', createWordId('Café'), 1_700_000_002_000),
        makeRecallReview('ru-3', createWordId('Naïve'), 1_700_000_003_000),
        makeRecallReview('ru-4', createWordId('Über'), 1_700_000_004_000),
        makeRecallReview('ru-5', createWordId('İstan'), 1_700_000_005_000),
        makeRecallReview('ru-6', createWordId('cafİ'), 1_700_000_006_000),
        makeRecallReview('ru-7', createWordId('_Under'), 1_700_000_007_000),
        makeRecallReview('ru-8', createWordId('[Bracket]'), 1_700_000_008_000),
      ]);
      await database.spellingReviews.bulkAdd([
        makeSpellingReview('su-1', createWordId('αΒγ'), 1_700_000_001_000),
        makeSpellingReview('su-2', createWordId('C++'), 1_700_000_002_000),
      ]);
      return 'book-u';
    };

    const inputs = [
      'cafe\u0301',       // NFD café -> matches Café in recallReviews
      'NAÏVE',             // matches Naïve
      'über',              // matches Über
      'i\u0307stan',       // combining dot above -> matches İstan
      'cafi\u0307',        // ASCII prefix + combining mark -> matches cafİ
      'ΑβΓ',               // Greek case-folding -> matches αΒγ
      '_under',            // underscore ASCII (95) < 'a' (97) -> minStart check!
      '[bracket]',         // '[' ASCII (91) -> minStart check!
      'c++',               // punctuation + letters -> matches C++
      "DON'T",             // apostrophe
      'WELL-KNOWN',        // hyphen
      'FooNew',            // H-20: first unseen spelling wins
      'foonew',            // H-20: folds to FooNew as duplicate
    ];
    const fwd = await expectFullDifferentialParity(seedUnicode, inputs);
    expect(fwd.addedMemberIdsB).toContain(createWordId('Café'));
    expect(fwd.addedMemberIdsB).toContain(createWordId('Naïve'));
    expect(fwd.addedMemberIdsB).toContain(createWordId('Über'));
    expect(fwd.addedMemberIdsB).toContain(createWordId('İstan'));
    expect(fwd.addedMemberIdsB).toContain(createWordId('cafİ'));
    expect(fwd.addedMemberIdsB).toContain(createWordId('αΒγ'));
    expect(fwd.addedMemberIdsB).toContain(createWordId('_Under'));
    expect(fwd.addedMemberIdsB).toContain(createWordId('[Bracket]'));
    expect(fwd.addedMemberIdsB).toContain(createWordId('C++'));
    expect(fwd.addedMemberIdsB).toContain(createWordId('FooNew'));

    // H-20 reversed order: foonew before FooNew
    await dbA.delete();
    await dbB.delete();
    dbA = new WordFlowDatabase(`import-h20-A-${Date.now()}`);
    dbB = new WordFlowDatabase(`import-h20-B-${Date.now()}`);
    const rev = await expectFullDifferentialParity(seedUnicode, ['foonew', 'FooNew', 'FOONEW']);
    expect(rev.addedMemberIdsB).toEqual([createWordId('foonew')]);
    expect(rev.preview).toMatchObject({ addableCount: 1, duplicateInputCount: 2 });

    // H-19: empty, all-duplicate, all-ambiguous
    await dbA.delete();
    await dbB.delete();
    dbA = new WordFlowDatabase(`import-h19-A-${Date.now()}`);
    dbB = new WordFlowDatabase(`import-h19-B-${Date.now()}`);
    const seedH19 = async (database: WordFlowDatabase) => {
      const id = await seedUnicode(database);
      await database.recallReviews.bulkAdd([
        makeRecallReview('amb-1', createWordId('BothA'), 1_700_000_010_000),
        makeRecallReview('amb-2', createWordId('botha'), 1_700_000_011_000),
      ]);
      return id;
    };
    const emptyRes = await expectFullDifferentialParity(seedH19, ['   ', '']);
    expect(emptyRes.preview).toMatchObject({ rawInputCount: 2, validInputCount: 0, ignoredInputCount: 2, addableCount: 0 });

    await dbA.delete();
    await dbB.delete();
    dbA = new WordFlowDatabase(`import-h19b-A-${Date.now()}`);
    dbB = new WordFlowDatabase(`import-h19b-B-${Date.now()}`);
    const allDup = await expectFullDifferentialParity(seedH19, ['apple', 'apple', 'APPLE']);
    expect(allDup.preview).toMatchObject({ addableCount: 0, existingCount: 1, duplicateInputCount: 3 });

    await dbA.delete();
    await dbB.delete();
    dbA = new WordFlowDatabase(`import-h19c-A-${Date.now()}`);
    dbB = new WordFlowDatabase(`import-h19c-B-${Date.now()}`);
    const allAmb = await expectFullDifferentialParity(seedH19, ['BOTHA', 'bOtHa', 'BOTHA']);
    expect(allAmb.preview).toMatchObject({ addableCount: 0, ambiguousInputCount: 3, ambiguousUniqueCount: 2 });
  });

  it('H-14, H-15, H-16: deleted wordbook retains history, 8C-1 spelling reset removes spellingCard but keeps spellingReviews, and Backup v5 restore', async () => {
    const seedScenario = async (database: WordFlowDatabase) => {
      await database.dictionaryImports.put({ id: 'builtin', activeVersion: 'v1', pending: null });
      await database.dictionary.put(makeDictEntry('v1', 'apple'));
      const books = createWordbookService(database);
      const bookA = await books.createWordbook('主词本');
      const bookDeleted = await books.createWordbook('待删词本');

      // H-14: add DeletedBookWord to bookDeleted + recallReview, then delete bookDeleted
      const deletedWid = createWordId('DeletedBookWord');
      await database.customWords.put({
        id: deletedWid,
        word: 'DeletedBookWord',
        normalizedWord: 'deletedbookword',
        translation: '',
      });
      await books.addWordbookWords(bookDeleted.id, [deletedWid], 0);
      await database.recallReviews.put(makeRecallReview('h14-r1', deletedWid, 1_700_000_001_000));
      await books.deleteWordbook(bookDeleted.id, 0);
      // Also remove placeholder so identity exists ONLY in recallReviews!
      await database.customWords.delete(deletedWid);

      // H-15: real 8C-1 spelling reset removes spellingCard while keeping spellingReviews!
      const resetWid = createWordId('ResetSpellWord');
      await database.customWords.put({
        id: resetWid,
        word: 'ResetSpellWord',
        normalizedWord: 'resetspellword',
        translation: '',
      });
      await books.addWordbookWords(bookA.id, [resetWid], 0);
      await database.spellingCards.put({
        wordId: resetWid,
        fsrs: makeFsrsState(),
        status: 'correct',
        consecutiveFirstTryWithoutHints: 1,
      });
      await database.spellingReviews.put(makeSpellingReview('h15-s1', resetWid, 1_700_000_002_000));

      const resetSvc = createSpellingResetService(database);
      const resetPreview = await resetSvc.previewSpellingReset({
        source: { kind: 'wordbook', wordbookId: bookA.id },
        wordIds: [resetWid],
      });
      expect(resetPreview.resettableWordIds).toEqual([resetWid]);
      const resetDone = await resetSvc.resetSpellingState({
        source: { kind: 'wordbook', wordbookId: bookA.id },
        wordIds: [resetWid],
        confirmation: resetPreview.confirmation,
        confirmed: true,
      });
      expect(resetDone.resetCount).toBe(1);
      expect(await database.spellingCards.get(resetWid)).toBeUndefined();
      // Remove member & placeholder too so ResetSpellWord identity exists ONLY in spellingReviews!
      await books.removeWordbookWords(bookA.id, [resetWid], 0);
      await database.customWords.delete(resetWid);

      // Normalize bookA.id to deterministic string via export/restore below or return it directly
      return bookA.id;
    };

    const bookIdA = await seedScenario(dbA);
    const bookIdB = await seedScenario(dbB);

    // Verify H-14 + H-15 directly against official importWords
    const beforeA = await snapshotAll(dbA);
    const preview = await createImportDraftPreviewService(dbA).previewImportDraft(
      bookIdA,
      ['deletedbookword', 'resetspellword'],
      { expectedGeneration: 0 },
    );
    const official = await createWordImportService(dbB).importWords(
      bookIdB,
      ['deletedbookword', 'resetspellword'],
      undefined,
      0,
    );
    expect(await snapshotAll(dbA)).toEqual(beforeA);
    expect(preview.addableCount).toBe(2);
    expect(official.counts.added).toBe(2);
    expect(official.items.map((i) => ('wordId' in i ? i.wordId : null))).toEqual([
      createWordId('DeletedBookWord'),
      createWordId('ResetSpellWord'),
    ]);

    // H-16: real Backup v5 export -> validateBackup -> prepareRestore -> restoreBackup -> G0 rejected, G1 matches
    const backupA = createBackupService(dbA);
    const exported = await backupA.exportBackup();
    const validated = await backupA.validateBackup(exported.text);
    expect(validated.preview.counts.recallReviews).toBe(1);
    expect(validated.preview.counts.spellingReviews).toBe(1);
    const prep = await backupA.prepareRestore(validated, 0);
    expect((await backupA.restoreBackup(prep, true)).status).toBe('restored');
    const restoredSnap = await snapshotAll(dbA);
    expect(restoredSnap.generation?.value).toBe(1);

    await expect(
      createImportDraftPreviewService(dbA).previewImportDraft(bookIdA, ['deletedbookword'], { expectedGeneration: 0 }),
    ).rejects.toSatisfy((e: unknown) => e instanceof DataGenerationError && e.code === 'generation-changed');
    expect(await snapshotAll(dbA)).toEqual(restoredSnap);

    const afterRestorePreview = await createImportDraftPreviewService(dbA).previewImportDraft(
      bookIdA,
      ['deletedbookword', 'resetspellword'],
      { expectedGeneration: 1 },
    );
    expect(afterRestorePreview).toMatchObject({ generation: 1, addableCount: 2, existingCount: 0 });
    expect(await snapshotAll(dbA)).toEqual(restoredSnap);
  });

  it('H-17 & H-18: lookup strategy thresholds (31/32/33) and pagination boundaries (4095/4096/4097, 8191/8192/8193)', async () => {
    // Seed 8,193 dictionary entries + target book with all 8,193 + empty same-name book
    const total = 8193;
    const allWords = Array.from({ length: total }, (_, i) => `boundword${String(i).padStart(5, '0')}`);
    await dbA.dictionaryImports.put({ id: 'builtin', activeVersion: 'v1', pending: null });
    await dbA.dictionary.bulkPut(allWords.map((w) => makeDictEntry('v1', w)));
    await dbA.wordbooks.bulkPut([
      { id: 'full-book', name: '同名本', createdAt: 1000 },
      { id: 'empty-book', name: '同名本', createdAt: 2000 },
    ]);
    await dbA.wordbookMembers.bulkPut(
      allWords.map((w, idx) => ({ wordbookId: 'full-book', wordId: createWordId(w), position: idx })),
    );

    const svc = createImportDraftPreviewService(dbA);
    const before = await snapshotAll(dbA);

    for (const size of [31, 32, 33, 4095, 4096, 4097, 8191, 8192, 8193]) {
      const slice = allWords.slice(0, size);
      const fullRes = await svc.previewImportDraft('full-book', slice, { expectedGeneration: 0 });
      expect(fullRes).toMatchObject({
        validInputCount: size,
        uniqueTargetCount: size,
        existingCount: size,
        addableCount: 0,
        duplicateInputCount: size,
      });

      const emptyRes = await svc.previewImportDraft('empty-book', slice, { expectedGeneration: 0 });
      expect(emptyRes).toMatchObject({
        validInputCount: size,
        uniqueTargetCount: size,
        existingCount: 0,
        addableCount: size,
        matchedAddableCount: size,
        unmatchedAddableCount: 0,
      });
    }

    expect(await snapshotAll(dbA)).toEqual(before);
  }, 30_000);

  it('Differential parity: 120 fixed-seed randomized mixed-input cases + completed/abandoned session exclusion', async () => {
    const seedRich = async (database: WordFlowDatabase) => {
      await database.dictionaryImports.put({ id: 'builtin', activeVersion: 'v1', pending: null });
      await database.dictionary.bulkPut([
        makeDictEntry('v1', 'apple'),
        makeDictEntry('v1', 'banana'),
        makeDictEntry('v1', 'cherry'),
        makeDictEntry('v1', 'US'),
        makeDictEntry('v1', 'us'),
        makeDictEntry('v1', 'NASA'),
        makeDictEntry('v1', 'café'),
        makeDictEntry('v1', "don't"),
        makeDictEntry('v1', 'well-known'),
      ]);
      await database.customWords.bulkPut([
        { id: createWordId('CustomA'), word: 'CustomA', normalizedWord: 'customa', translation: '自定义A' },
        { id: createWordId('CaseMix'), word: 'CaseMix', normalizedWord: 'casemix', translation: '混写1' },
        { id: createWordId('casemix'), word: 'casemix', normalizedWord: 'casemix', translation: '混写2' },
        { id: createWordId('PlaceOnly'), word: 'PlaceOnly', normalizedWord: 'placeonly', translation: '' },
      ]);
      await database.wordbooks.bulkPut([
        { id: 'diff-target', name: '目标', createdAt: 1000 },
        { id: 'diff-other', name: '他本', createdAt: 2000 },
      ]);
      await database.wordbookMembers.bulkPut([
        { wordbookId: 'diff-target', wordId: createWordId('apple'), position: 0 },
        { wordbookId: 'diff-target', wordId: createWordId('CustomA'), position: 1 },
        { wordbookId: 'diff-other', wordId: createWordId('banana'), position: 0 },
        { wordbookId: 'diff-other', wordId: createWordId('OtherRef'), position: 1 },
      ]);
      await database.wordNotes.put({ wordId: createWordId('NoteRef'), text: 'n', examples: [], updatedAt: 1000 });
      await database.recallCards.put({
        wordId: createWordId('RecallCardRef'),
        fsrs: makeFsrsState(),
        firstLearnedAt: 1000,
        learningCount: 1,
        reviewCount: 1,
      });
      await database.spellingCards.put({
        wordId: createWordId('SpellCardRef'),
        fsrs: makeFsrsState(),
        status: 'correct',
        consecutiveFirstTryWithoutHints: 1,
      });
      await database.recallReviews.bulkPut([
        makeRecallReview('dr-1', createWordId('RecallHistRef'), 1_700_000_001_000),
        makeRecallReview('dr-2', createWordId('HistPair'), 1_700_000_002_000),
      ]);
      await database.spellingReviews.bulkPut([
        makeSpellingReview('ds-1', createWordId('SpellHistRef'), 1_700_000_003_000),
        makeSpellingReview('ds-2', createWordId('histpair'), 1_700_000_004_000),
      ]);
      const sessions: LearningSession[] = [
        {
          id: 'active-recall',
          mode: 'recall',
          scope: 'wordbook',
          wordbookId: 'diff-other',
          studyDate: '2025-01-01',
          status: 'active',
          queue: [{ wordId: createWordId('ActiveRecallRef'), task: 'new' }],
          position: 0,
          activeDurationMs: 0,
          startedAt: 1000,
          updatedAt: 1000,
          completedAt: null,
        },
        {
          id: 'active-spelling',
          mode: 'spelling',
          spellingMode: 'translation',
          scope: 'allWordbooks',
          wordbookId: 'diff-other',
          studyDate: '2025-01-01',
          status: 'active',
          queue: [createWordId('ActiveSpellRef')],
          position: 0,
          activeDurationMs: 0,
          startedAt: 1000,
          updatedAt: 1000,
          completedAt: null,
        },
        {
          id: 'done-recall',
          mode: 'recall',
          scope: 'wordbook',
          wordbookId: 'diff-other',
          studyDate: '2025-01-01',
          status: 'completed',
          queue: [{ wordId: createWordId('CompletedOnly'), task: 'new' }],
          position: 1,
          activeDurationMs: 0,
          startedAt: 1000,
          updatedAt: 1000,
          completedAt: 2000,
        },
        {
          id: 'abandoned-spelling',
          mode: 'spelling',
          spellingMode: 'translation',
          scope: 'wordbook',
          wordbookId: 'diff-other',
          studyDate: '2025-01-01',
          status: 'abandoned',
          queue: [createWordId('AbandonedOnly')],
          position: 0,
          activeDurationMs: 0,
          startedAt: 1000,
          updatedAt: 1000,
          completedAt: null,
          abandonedAt: 2000,
        },
      ];
      await database.learningSessions.bulkPut(sessions);
      return 'diff-target';
    };

    const pool = [
      'apple', 'APPLE', 'banana', 'cherry', 'US', 'us', 'Us', 'uS', 'nasa', 'NASA',
      'café', 'cafe\u0301', 'CAFÉ', "don't", "DON'T", 'well-known',
      'CustomA', 'customa', 'CaseMix', 'casemix', 'CASEMIX', 'placeonly',
      'otherref', 'noteref', 'recallcardref', 'spellcardref',
      'recallhistref', 'spellhistref', 'HISTPAIR', 'HistPair', 'histpair',
      'activerecallref', 'activespellref', 'completedonly', 'abandonedonly',
      'BrandNew', 'brandnew', 'FreshOne', 'freshone', '   ', '',
    ];

    // Seed once and reset DB-B back to DB-A's initial state between the 120 runs for fast execution
    const bookIdA = await seedRich(dbA);
    const bookIdB = await seedRich(dbB);
    const initialSnapA = await snapshotAll(dbA);
    const previewSvc = createImportDraftPreviewService(dbA);
    const importSvc = createWordImportService(dbB);

    const rand = mulberry32(322026);
    for (let caseIdx = 0; caseIdx < 120; caseIdx++) {
      const len = Math.floor(rand() * 18); // 0..17 items per case
      const spellings: string[] = [];
      for (let i = 0; i < len; i++) {
        spellings.push(pool[Math.floor(rand() * pool.length)]);
      }

      // Optionally pass an explicit selection on 25% of runs if an ambiguous token is present
      let selections: Map<string, WordId> | undefined;
      if (caseIdx % 4 === 0 && spellings.includes('HISTPAIR')) {
        selections = new Map([['HISTPAIR', createWordId(caseIdx % 8 === 0 ? 'HistPair' : 'histpair')]]);
      }

      const beforeMembersB = new Set(
        (await dbB.wordbookMembers.where('[wordbookId+wordId]').between([bookIdB, ''], [bookIdB, '\uffff']).primaryKeys()).map(
          ([, wordId]) => wordId,
        ),
      );
      const beforeCustomB = new Set(await dbB.customWords.toCollection().primaryKeys());

      const preview = await previewSvc.previewImportDraft(bookIdA, spellings, {
        expectedGeneration: 0,
        selections,
      });
      const official = await importSvc.importWords(bookIdB, spellings, { selections }, 0);

      const afterMembersB = new Set(
        (await dbB.wordbookMembers.where('[wordbookId+wordId]').between([bookIdB, ''], [bookIdB, '\uffff']).primaryKeys()).map(
          ([, wordId]) => wordId,
        ),
      );
      const addedIdsB = [...afterMembersB].filter((id) => !beforeMembersB.has(id));
      const resolvedItems = official.items.filter((i): i is Exclude<typeof i, { status: 'ambiguous' }> => i.status !== 'ambiguous');
      const resolvedUniqueIdsB = new Set(resolvedItems.map((i) => i.wordId));
      const existingCountB = [...resolvedUniqueIdsB].filter((id) => beforeMembersB.has(id)).length;
      const ambUniqueB = new Set(official.items.filter((i) => i.status === 'ambiguous').map((i) => i.input)).size;

      expect(preview.validInputCount, `case ${caseIdx} valid`).toBe(official.counts.total);
      expect(preview.uniqueTargetCount, `case ${caseIdx} unique`).toBe(resolvedUniqueIdsB.size);
      expect(preview.addableCount, `case ${caseIdx} addable`).toBe(addedIdsB.length);
      expect(preview.addableCount, `case ${caseIdx} official added`).toBe(official.counts.added);
      expect(preview.matchedAddableCount, `case ${caseIdx} matched`).toBe(official.counts.matched);
      expect(preview.unmatchedAddableCount, `case ${caseIdx} unmatched`).toBe(official.counts.unmatched);
      expect(preview.existingCount, `case ${caseIdx} existing`).toBe(existingCountB);
      expect(preview.duplicateInputCount, `case ${caseIdx} dup`).toBe(official.counts.duplicate);
      expect(preview.ambiguousInputCount, `case ${caseIdx} amb`).toBe(official.counts.ambiguous);
      expect(preview.ambiguousUniqueCount, `case ${caseIdx} ambUnique`).toBe(ambUniqueB);

      // Revert DB-B writes (members & new placeholders) so next case starts identically
      if (addedIdsB.length > 0) {
        await dbB.wordbookMembers.bulkDelete(addedIdsB.map((id) => [bookIdB, id] as [string, WordId]));
      }
      const afterCustomB = await dbB.customWords.toCollection().primaryKeys();
      const addedCustomB = afterCustomB.filter((id) => !beforeCustomB.has(id));
      if (addedCustomB.length > 0) {
        await dbB.customWords.bulkDelete(addedCustomB);
      }
    }

    // Confirm DB-A had strictly zero writes across all 120 differential runs
    expect(await snapshotAll(dbA)).toEqual(initialSnapA);

    // Also verify invalid selection throws WordImportError('invalid-selection') in BOTH preview (DB-A) and official importWords (DB-B)
    const invalidSel = new Map([['Us', createWordId('nonexistent')]]);
    await expect(
      previewSvc.previewImportDraft(bookIdA, ['Us'], { selections: invalidSel }),
    ).rejects.toSatisfy((e: unknown) => e instanceof WordImportError && e.code === 'invalid-selection');
    await expect(
      importSvc.importWords(bookIdB, ['Us'], { selections: invalidSel }, 0),
    ).rejects.toSatisfy((e: unknown) => e instanceof WordImportError && e.code === 'invalid-selection');
    expect(await snapshotAll(dbA)).toEqual(initialSnapA);
  }, 30_000);
});

describe('P2-1 real isolated IDB concurrency & cancellation regressions (C-16..C-22, C-27, C-28, C-30, C-31)', () => {
  let db: WordFlowDatabase;
  let dbPeer: WordFlowDatabase;
  let seq = 0;

  beforeEach(() => {
    seq++;
    const name = `import-concurrency-${seq}-${Date.now()}`;
    db = new WordFlowDatabase(name);
    dbPeer = new WordFlowDatabase(name);
  });

  afterEach(async () => {
    dbPeer.close();
    await db.delete();
  });

  async function seedConcurrencyDb(historyPerTable = 400) {
    await db.dictionaryImports.put({ id: 'builtin', activeVersion: 'v1', pending: null });
    await db.dictionary.bulkPut([
      makeDictEntry('v1', 'apple'),
      makeDictEntry('v1', 'banana'),
      makeDictEntry('v1', 'cherry'),
    ]);
    await db.wordbooks.bulkPut([
      { id: 'book-a', name: 'A', createdAt: 1000 },
      { id: 'book-b', name: 'B', createdAt: 2000 },
    ]);
    await db.wordbookMembers.bulkPut([
      { wordbookId: 'book-a', wordId: createWordId('apple'), position: 0 },
      { wordbookId: 'book-a', wordId: createWordId('banana'), position: 1 },
      { wordbookId: 'book-b', wordId: createWordId('cherry'), position: 0 },
    ]);
    await db.settings.put({
      id: 'app',
      activeWordbookId: 'book-a',
      reviewAcrossWordbooks: false,
      defaultDailyTargets: null,
      desiredRetention: 0.9,
      dayBoundaryMinutes: 240,
      pronunciation: 'en-GB',
      theme: 'system',
      backupReminderDays: 7,
      lastBackupAt: null,
    });
    const rRows: RecallReview[] = [];
    const sRows: SpellingReview[] = [];
    for (let i = 0; i < historyPerTable; i++) {
      const ch = String.fromCharCode(97 + (i % 26));
      const wid = createWordId(`${ch}histitem${String(i).padStart(4, '0')}`);
      rRows.push(makeRecallReview(`cr-${i}`, wid, 1_700_000_000_000 + i * 1000));
      sRows.push(makeSpellingReview(`cs-${i}`, wid, 1_700_000_000_500 + i * 1000));
    }
    await db.recallReviews.bulkPut(rRows);
    await db.spellingReviews.bulkPut(sRows);
  }

  it('C-16, C-17, C-31: concurrent renameWordbook, saveWordNote, and two queued writes settle cleanly during historical preview', async () => {
    await seedConcurrencyDb(500);
    const previewSvc = createImportDraftPreviewService(db);
    const books = createWordbookService(dbPeer);
    const dict = createDictionaryService(dbPeer);

    const inputs = Array.from({ length: 260 }, (_, i) => `${String.fromCharCode(97 + (i % 26))}-unseen-${i}`);
    const before = await snapshotAll(db);

    // Start preview and fire TWO legitimate concurrent writes on a separate DB connection (C-16 rename + C-17 note save = C-31)
    let writesStarted = false;
    let renamePromise: Promise<unknown> | null = null;
    let notePromise: Promise<unknown> | null = null;

    const probe = instrumentReviewCursors(db, {
      onReviewKey: () => {
        if (!writesStarted) {
          writesStarted = true;
          renamePromise = books.renameWordbook('book-b', '并发改名B', 0);
          notePromise = dict.saveWordNote(
            createWordId('apple'),
            { text: '并发保存的笔记', examples: ['An apple a day.'] },
            0,
            null,
          );
        }
      },
    });

    const previewRes = await previewSvc.previewImportDraft('book-a', inputs, { expectedGeneration: 0 });
    probe.restore();

    expect(writesStarted).toBe(true);
    await Promise.all([renamePromise, notePromise]);

    expect(previewRes).toMatchObject({ validInputCount: 260, addableCount: 260, existingCount: 0 });
    const after = await snapshotAll(db);
    // Only wordbooks (renamed B) and wordNotes (apple note) changed; assert ALL remaining 11 user tables + generation + dictionary + dictionaryImports are byte-identical!
    expect(after.generation).toEqual(before.generation);
    expect(after.dictionary).toEqual(before.dictionary);
    expect(after.dictionaryImports).toEqual(before.dictionaryImports);
    for (const tableName of userTableNames) {
      if (tableName === 'wordbooks' || tableName === 'wordNotes') continue;
      expect(after.tables[tableName], `unchanged table ${tableName}`).toEqual(before.tables[tableName]);
    }
    expect((await db.wordbooks.get('book-b'))?.name).toBe('并发改名B');
    expect((await db.wordNotes.get(createWordId('apple')))?.text).toBe('并发保存的笔记');
  });

  it('C-18 & C-19: concurrent recall rating and spelling rating settle cleanly during historical preview', async () => {
    await seedConcurrencyDb(400);
    const previewSvc = createImportDraftPreviewService(db);
    const recallSvc = createRecallSessionService(dbPeer);
    const spellingSvc = createSpellingSessionService(dbPeer);

    // Start valid recall & spelling sessions beforehand on peer connection so we can rate concurrently during preview
    const recallView = await recallSvc.startRecallSession('book-a', undefined, 0);
    expect(recallView?.state).toBe('ready');
    const recallOp = recallView?.state === 'ready' ? recallView.current.operationId : '';
    const recallSessionId = recallView!.session.id;

    const spellingView = await spellingSvc.startSpellingSession(
      {
        requestId: crypto.randomUUID(),
        wordbookId: 'book-a',
        studyDate: studyDateAt(now(), 240),
        prompt: 'translation',
        selection: 'manual',
        wordIds: [createWordId('apple')],
      },
      0,
    );
    expect(spellingView?.state).toBe('ready');
    if (!spellingView || spellingView.state !== 'ready' || !spellingView.current) {
      throw new Error('Expected ready spelling session');
    }
    const spellingSessionId = spellingView.session.id;
    const spellingOp = spellingView.current.operationId;
    const spellingAnswer = 'apple';

    const inputs = Array.from({ length: 200 }, (_, i) => `${String.fromCharCode(97 + (i % 26))}-unseen-r-${i}`);
    let ratingsTriggered = false;
    let recallPromise: Promise<unknown> | null = null;
    let spellingPromise: Promise<unknown> | null = null;

    const probe = instrumentReviewCursors(db, {
      onReviewKey: () => {
        if (!ratingsTriggered) {
          ratingsTriggered = true;
          recallPromise = recallSvc.rateRecall(
            { sessionId: recallSessionId, operationId: recallOp, rating: 'Good', activeDurationMs: 1200 },
            0,
          );
          spellingPromise = spellingSvc.submitSpellingAnswer(
            { sessionId: spellingSessionId, operationId: spellingOp, answer: spellingAnswer, activeDurationMs: 1500 },
            0,
          );
        }
      },
    });

    const beforeRatings = await snapshotAll(db);
    const res = await previewSvc.previewImportDraft('book-a', inputs, { expectedGeneration: 0 });
    probe.restore();

    expect(ratingsTriggered).toBe(true);
    await Promise.all([recallPromise, spellingPromise]);
    expect(res).toMatchObject({ validInputCount: 200, addableCount: 200, existingCount: 0 });

    // Verify both legitimate ratings were committed accurately AND all unrelated tables + generation + dict are strictly unchanged
    expect(await db.recallReviews.count()).toBe(401);
    expect(await db.spellingReviews.count()).toBe(401);
    expect(await db.recallCards.count()).toBe(1);
    expect(await db.spellingCards.count()).toBe(1);
    const afterRatings = await snapshotAll(db);
    expect(afterRatings.generation).toEqual(beforeRatings.generation);
    expect(afterRatings.dictionary).toEqual(beforeRatings.dictionary);
    expect(afterRatings.dictionaryImports).toEqual(beforeRatings.dictionaryImports);
    const ratingMutatedTables = new Set<UserTableName>([
      'recallCards',
      'recallReviews',
      'spellingCards',
      'spellingReviews',
      'learningSessions',
      'dailyPlans',
    ]);
    for (const tableName of userTableNames) {
      if (ratingMutatedTables.has(tableName)) continue;
      expect(afterRatings.tables[tableName], `unchanged table ${tableName}`).toEqual(beforeRatings.tables[tableName]);
    }
  });

  it('C-20, C-21, C-22, C-30: abort at 1st key, mid-scan, and after recallReviews completes stops cursor promptly with zero unhandled rejections, then allows official import', async () => {
    await seedConcurrencyDb(600);
    const previewSvc = createImportDraftPreviewService(db);
    const books = createWordbookService(db);
    const importSvc = createWordImportService(db);
    const inputs = Array.from({ length: 260 }, (_, i) => `${String.fromCharCode(97 + (i % 26))}-abort-${i}`);
    const before = await snapshotAll(db);

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    try {
      // Pre-aborted signal opens ZERO transactions (coverage.md B-15 gap)
      const preCtrl = new AbortController();
      preCtrl.abort();
      const preProbe = instrumentReviewCursors(db);
      await expect(previewSvc.previewImportDraft('book-a', inputs, { signal: preCtrl.signal })).rejects.toMatchObject({
        name: 'AbortError',
      });
      expect(preProbe.getStats().totalTx).toBe(0);
      preProbe.restore();

      // C-20: Abort immediately on 1st review cursor result + concurrent peer rename on separate connection
      const peerBooks = createWordbookService(dbPeer);
      const ctrl1 = new AbortController();
      let keysAtAbort1 = 0;
      let rename1: Promise<unknown> | null = null;
      const probe1 = instrumentReviewCursors(db, {
        onReviewKey: ({ totalSteps }) => {
          if (!ctrl1.signal.aborted) {
            keysAtAbort1 = totalSteps;
            ctrl1.abort();
            rename1 = peerBooks.renameWordbook('book-b', 'C20改名', 0);
          }
        },
      });
      await expect(
        previewSvc.previewImportDraft('book-a', inputs, { expectedGeneration: 0, signal: ctrl1.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      const stats1 = probe1.getStats();
      probe1.restore();
      await rename1;
      expect(keysAtAbort1).toBe(1);
      // At most 1 sibling cursor callback already queued before tx.abort() took effect
      expect(stats1.reviewKeySteps - keysAtAbort1).toBeLessThanOrEqual(2);

      // Restore B name to verify zero writes cleanly on C-21 & C-22
      await books.renameWordbook('book-b', 'B', 0);
      expect(await snapshotAll(db)).toEqual(before);

      // C-21: Abort mid-scan (on 5th review key)
      const ctrl2 = new AbortController();
      let keysAtAbort2 = 0;
      const probe2 = instrumentReviewCursors(db, {
        onReviewKey: ({ totalSteps }) => {
          if (totalSteps === 5 && !ctrl2.signal.aborted) {
            keysAtAbort2 = totalSteps;
            ctrl2.abort();
          }
        },
      });
      await expect(
        previewSvc.previewImportDraft('book-a', inputs, { expectedGeneration: 0, signal: ctrl2.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      const stats2 = probe2.getStats();
      probe2.restore();
      expect(keysAtAbort2).toBe(5);
      expect(stats2.reviewKeySteps - keysAtAbort2).toBeLessThanOrEqual(2);
      expect(await snapshotAll(db)).toEqual(before);

      // C-22: Abort right when recallReviews finishes while spellingReviews cursor is PROVEN still in-flight!
      // Clear recallReviews to only 1 row ('a') while spellingReviews keeps 600 rows across a..z so recallReviews always finishes first.
      await db.recallReviews.clear();
      await db.recallReviews.put(makeRecallReview('c22-only', createWordId('aonlyrecall'), 1_700_000_000_000));
      const snapC22 = await snapshotAll(db);
      const ctrl3 = new AbortController();
      let recallDoneTriggered = false;
      let spellingDoneBeforeRecall = false;
      let spellingDoneAtAll = false;
      const probe3 = instrumentReviewCursors(db, {
        onReviewCursorDone: (storeName) => {
          if (storeName === db.spellingReviews.name) {
            spellingDoneAtAll = true;
            if (!recallDoneTriggered) spellingDoneBeforeRecall = true;
          }
          if (storeName === db.recallReviews.name && !recallDoneTriggered) {
            recallDoneTriggered = true;
            ctrl3.abort();
          }
        },
      });
      await expect(
        previewSvc.previewImportDraft('book-a', inputs, { expectedGeneration: 0, signal: ctrl3.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      probe3.restore();
      expect(recallDoneTriggered).toBe(true);
      expect(spellingDoneBeforeRecall).toBe(false);
      expect(spellingDoneAtAll).toBe(false);
      expect(await snapshotAll(db)).toEqual(snapC22);

      // C-30: Immediately after aborting preview, initiate official importWords -> accurate, zero duplicate writes
      const official = await importSvc.importWords('book-a', ['apple', 'cherry', 'cherry', 'c30fresh'], undefined, 0);
      expect(official.counts).toMatchObject({ total: 4, added: 2, matched: 1, unmatched: 1, duplicate: 2, ambiguous: 0 });
      const memberKeys = (
        await db.wordbookMembers.where('[wordbookId+wordId]').between(['book-a', ''], ['book-a', '\uffff']).primaryKeys()
      ).map(([, wid]) => wid);
      expect(memberKeys).toContain(createWordId('cherry'));
      expect(memberKeys).toContain(createWordId('c30fresh'));

      // Allow any microtasks to flush and confirm ZERO unhandled promise rejections
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('C-27 & C-28: full restore during/between preview rejects G0 with zero writes; member add/remove/delete reflected in official import', async () => {
    await seedConcurrencyDb(200);
    const previewSvc = createImportDraftPreviewService(db);
    const books = createWordbookService(db);
    const importSvc = createWordImportService(db);
    const backupSvc = createBackupService(db);

    // C-28: preview sees cherry addable & banana existing; then mutate both before official import
    const p1 = await previewSvc.previewImportDraft('book-a', ['cherry', 'banana'], { expectedGeneration: 0 });
    expect(p1).toMatchObject({ addableCount: 1, existingCount: 1 });
    await books.addWordbookWords('book-a', [createWordId('cherry')], 0);
    await books.removeWordbookWords('book-a', [createWordId('banana')], 0);

    // Official import uses live DB state: cherry is now duplicate, banana is now added!
    const official = await importSvc.importWords('book-a', ['cherry', 'banana'], undefined, 0);
    expect(official.counts).toMatchObject({ added: 1, duplicate: 1 });
    expect(official.items).toEqual([
      { input: 'cherry', wordId: createWordId('cherry'), status: 'duplicate' },
      { input: 'banana', wordId: createWordId('banana'), status: 'matched' },
    ]);

    // C-27: full restore advances generation to G1 -> G0 preview rejected cleanly, G1 succeeds, zero writes
    const exported = await backupSvc.exportBackup();
    const validated = await backupSvc.validateBackup(exported.text);
    const prep = await backupSvc.prepareRestore(validated, 0);
    expect((await backupSvc.restoreBackup(prep, true)).status).toBe('restored');
    const restoredSnap = await snapshotAll(db);
    expect(restoredSnap.generation?.value).toBe(1);

    await expect(
      previewSvc.previewImportDraft('book-a', ['apple', 'cherry'], { expectedGeneration: 0 }),
    ).rejects.toSatisfy((e: unknown) => e instanceof DataGenerationError && e.code === 'generation-changed');
    expect(await snapshotAll(db)).toEqual(restoredSnap);

    const g1 = await previewSvc.previewImportDraft('book-a', ['apple', 'cherry'], { expectedGeneration: 1 });
    expect(g1).toMatchObject({ generation: 1, existingCount: 2, addableCount: 0 });
    expect(await snapshotAll(db)).toEqual(restoredSnap);
  });
});

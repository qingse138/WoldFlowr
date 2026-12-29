import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { createWordId, normalizeWordForMatch } from '../lib/word-identity';
import type { FsrsCardState, LearningSession, WordId } from '../types';
import { createBackupService } from './backup';
import { backupTableNames } from './backup-format';
import { DataGenerationError, readDataGeneration } from './data-generation';
import { createDictionaryService } from './dictionary';
import { createImportDraftPreviewService } from './import-draft-preview';
import {
  createWordImportService,
  parseWordImport,
  previewWordImportCsv,
  WordImportError,
} from './word-import';
import { createWordbookService, WordbookError } from './wordbooks';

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

async function seedStandardFixture(database: WordFlowDatabase) {
  await database.dictionaryImports.put({ id: 'builtin', activeVersion: 'v1', pending: null });
  await database.dictionary.bulkAdd([
    makeDictEntry('v1', 'apple'),
    makeDictEntry('v1', 'banana'),
    makeDictEntry('v1', 'cherry'),
    makeDictEntry('v1', 'US'),
    makeDictEntry('v1', 'us'),
    makeDictEntry('v1', 'NASA'),
    makeDictEntry('v1', 'well-known'),
    makeDictEntry('v1', "don't"),
    makeDictEntry('v1', 'café'),
    makeDictEntry('v1', 'Éclair'),
    // Legacy version entry that MUST NOT match active v1
    makeDictEntry('v0-old', 'legacyonly'),
    // Pending version entry that MUST NOT match active v1
    makeDictEntry('v2-pending', 'pendingonly'),
  ]);
  await database.customWords.bulkAdd([
    { id: createWordId('CustomTerm'), word: 'CustomTerm', normalizedWord: 'customterm', translation: '自定义词' },
    { id: createWordId('Alpha'), word: 'Alpha', normalizedWord: 'alpha', translation: '大写自定义' },
    { id: createWordId('alpha'), word: 'alpha', normalizedWord: 'alpha', translation: '小写自定义' },
    { id: createWordId('Placeholder'), word: 'Placeholder', normalizedWord: 'placeholder', translation: '' },
  ]);
  const books = createWordbookService(database);
  const target = await books.createWordbook('目标本');
  const other = await books.createWordbook('其他本');
  const sameName = await books.createWordbook('目标本');
  await books.addWordbookWords(target.id, [createWordId('apple'), createWordId('CustomTerm')]);
  await books.addWordbookWords(other.id, [createWordId('banana'), createWordId('apple')]);
  await books.addWordbookWords(sameName.id, [createWordId('cherry')]);
  return { target, other, sameName };
}

describe('import-draft-preview service (M-1 to M-20 & B-8/B-10/B-12/B-13/B-14/B-15)', () => {
  let dbA: WordFlowDatabase;
  let dbB: WordFlowDatabase;
  let counter = 0;

  beforeEach(() => {
    counter++;
    dbA = new WordFlowDatabase(`import-draft-preview-A-${counter}-${Date.now()}`);
    dbB = new WordFlowDatabase(`import-draft-preview-B-${counter}-${Date.now()}`);
  });

  afterEach(async () => {
    await dbA.delete();
    await dbB.delete();
  });

  async function expectParityWithOfficialImport(
    seedFn: (database: WordFlowDatabase) => Promise<string>,
    spellings: readonly string[],
    options?: { selections?: ReadonlyMap<string, WordId> },
  ) {
    const bookIdA = await seedFn(dbA);
    const bookIdB = await seedFn(dbB);
    const beforeA = await snapshotAll(dbA);

    const previewSvc = createImportDraftPreviewService(dbA);
    const importSvc = createWordImportService(dbB);

    const preview = await previewSvc.previewImportDraft(bookIdA, spellings, {
      expectedGeneration: await readDataGeneration(dbA),
      selections: options?.selections,
    });
    const official = await importSvc.importWords(bookIdB, spellings, options, await readDataGeneration(dbB));

    // Strictly zero writes on DB-A across all 13 user tables, generation, dictionary, dictionaryImports
    expect(await snapshotAll(dbA)).toEqual(beforeA);

    // Exact numeric parity with official importWords
    expect(preview.validInputCount).toBe(official.counts.total);
    expect(preview.addableCount).toBe(official.counts.added);
    expect(preview.matchedAddableCount).toBe(official.counts.matched);
    expect(preview.unmatchedAddableCount).toBe(official.counts.unmatched);
    expect(preview.duplicateInputCount).toBe(official.counts.duplicate);
    expect(preview.ambiguousInputCount).toBe(official.counts.ambiguous);
    expect(preview.uniqueTargetCount).toBe(preview.addableCount + preview.existingCount);
    expect(preview.rawInputCount).toBe(spellings.length);
    expect(preview.ignoredInputCount).toBe(spellings.length - preview.validInputCount);
    return { preview, official };
  }

  it('M-1..M-10 & M-15: exact parity with official importWords across dict, existing, shared, duplicates, case, ambiguous, custom, placeholder & order', async () => {
    const spellings = [
      'apple',        // M-2 existing in target
      'apple',        // M-4/M-5 duplicate of existing
      'banana',       // M-1/M-3 in other book, not in target
      'banana',       // M-4 duplicate of addable
      'US',           // M-6 exact case WordId
      'us',           // M-6 distinct case WordId
      'Us',           // M-8 ambiguous (US / us)
      'Us',           // M-8 repeated ambiguous
      'uS',           // M-7/M-8 second spelling of same ambiguous key
      'nasa',         // M-7 unique case-folded match -> NASA
      'NASA',         // M-4 duplicate after case-fold
      'CustomTerm',   // M-9 existing custom in target
      'customterm',   // M-9 case-folded existing custom
      'Alpha',        // M-6 exact custom match
      'AlPha',        // M-8 ambiguous custom (Alpha / alpha)
      'placeholder',  // M-10 existing placeholder -> Placeholder
      'BrandNew',     // M-10 new placeholder
      'brandnew',     // M-10 duplicate of first-occurrence placeholder
      'legacyonly',   // M-13 old version dict -> unmatched
      'pendingonly',  // M-13 pending version dict -> unmatched
    ];

    const { preview } = await expectParityWithOfficialImport(
      async (database) => (await seedStandardFixture(database)).target.id,
      spellings,
    );

    expect(preview.addableCount).toBe(9); // banana, US, us, NASA, Alpha, Placeholder, BrandNew, legacyonly, pendingonly
    expect(preview.existingCount).toBe(2); // apple, CustomTerm
    expect(preview.ambiguousInputCount).toBe(4); // Us, Us, uS, AlPha
    expect(preview.ambiguousUniqueCount).toBe(3); // Us, uS, AlPha
  });

  it('M-15: reversed duplicate order preserves exact parity with importWords', async () => {
    const forward = ['Novel', 'novel', 'apple', 'Apple', 'banana'];
    const reversed = ['novel', 'Novel', 'Apple', 'apple', 'banana'];

    const res1 = await expectParityWithOfficialImport(
      async (database) => (await seedStandardFixture(database)).target.id,
      forward,
    );
    await dbA.delete();
    await dbB.delete();
    dbA = new WordFlowDatabase(`import-draft-preview-rev-A-${Date.now()}`);
    dbB = new WordFlowDatabase(`import-draft-preview-rev-B-${Date.now()}`);
    const res2 = await expectParityWithOfficialImport(
      async (database) => (await seedStandardFixture(database)).target.id,
      reversed,
    );

    expect(res1.preview.addableCount).toBe(res2.preview.addableCount);
    expect(res1.preview.existingCount).toBe(res2.preview.existingCount);
    expect(res1.preview.duplicateInputCount).toBe(res2.preview.duplicateInputCount);
  });

  it('M-8: explicit selections match importWords and reject invalid selections cleanly', async () => {
    const { preview } = await expectParityWithOfficialImport(
      async (database) => (await seedStandardFixture(database)).target.id,
      ['Us', 'AlPha'],
      { selections: new Map([['Us', createWordId('US')], ['AlPha', createWordId('Alpha')]]) },
    );
    expect(preview.ambiguousInputCount).toBe(0);
    expect(preview.addableCount).toBe(2);
    expect(preview.matchedAddableCount).toBe(1); // US in dict
    expect(preview.unmatchedAddableCount).toBe(1); // Alpha is custom

    const previewSvc = createImportDraftPreviewService(dbA);
    const books = await dbA.wordbooks.toArray();
    await expect(
      previewSvc.previewImportDraft(books[0].id, ['Us'], {
        selections: new Map([['Us', createWordId('NotACandidate')]]),
      }),
    ).rejects.toMatchObject({ code: 'invalid-selection' });
  });

  it('M-11: identities from wordNotes, recallCards, spellingCards, recallReviews, spellingReviews & active learningSessions', async () => {
    const seedRefs = async (database: WordFlowDatabase) => {
      const { target } = await seedStandardFixture(database);
      await database.wordNotes.put({
        wordId: createWordId('NoteOnly'),
        text: 'private note body',
        examples: ['example'],
        updatedAt: 100,
      });
      await database.recallCards.put({
        wordId: createWordId('RecallCardOnly'),
        firstLearnedAt: 100,
        learningCount: 1,
        reviewCount: 1,
        fsrs: makeFsrsState(),
      });
      await database.spellingCards.put({
        wordId: createWordId('SpellCardOnly'),
        status: 'correct',
        consecutiveFirstTryWithoutHints: 1,
        fsrs: makeFsrsState(),
      });
      await database.recallReviews.put({
        id: 'rr-1',
        wordId: createWordId('RecallRevOnly'),
        sessionId: 's-old',
        studyDate: '2026-12-08',
        reviewedAt: 100,
        task: 'new',
        rating: 'Good',
      });
      await database.spellingReviews.put({
        id: 'sr-1',
        wordId: createWordId('SpellRevOnly'),
        sessionId: 's-old',
        studyDate: '2026-12-08',
        reviewedAt: 100,
        rating: 'Good',
      });
      const activeSession: LearningSession = {
        id: 'sess-active-1',
        wordbookId: target.id,
        mode: 'spelling',
        spellingMode: 'translation',
        scope: 'wordbook',
        studyDate: '2026-12-08',
        queue: [createWordId('ActiveSessWord')],
        position: 0,
        status: 'active',
        startedAt: 100,
        updatedAt: 100,
        activeDurationMs: 0,
        completedAt: null,
      };
      await database.learningSessions.put(activeSession);
      return target.id;
    };

    // Pass lowercase variants of all 6 reference-only identities, plus same-key uppercase to trigger ambiguity when two exist
    const spellings = [
      'noteonly',
      'recallcardonly',
      'spellcardonly',
      'recallrevonly',
      'spellrevonly',
      'activesessword',
    ];
    const { preview, official } = await expectParityWithOfficialImport(seedRefs, spellings);
    expect(preview.addableCount).toBe(6);
    expect(official.items.map((item) => ('wordId' in item ? item.wordId : ''))).toEqual([
      createWordId('NoteOnly'),
      createWordId('RecallCardOnly'),
      createWordId('SpellCardOnly'),
      createWordId('RecallRevOnly'),
      createWordId('SpellRevOnly'),
      createWordId('ActiveSessWord'),
    ]);
  });

  it('M-12: Unicode NFC/NFD, non-ASCII case folding, punctuation, hyphen, apostrophe, blanks & invalid inputs', async () => {
    const spellings = [
      '  cafe\u0301  ', // NFD -> NFC café (exact dict)
      'éclair',         // lowercase non-ASCII -> matches Éclair in dict!
      'well-known',     // hyphen
      "don't",          // apostrophe
      '   ',            // blank -> ignoredInputCount
      '',               // empty -> ignoredInputCount
      '中文词条',        // CJK unmatched
      'co-op/2026!',    // punctuation unmatched
    ];
    const { preview } = await expectParityWithOfficialImport(
      async (database) => (await seedStandardFixture(database)).target.id,
      spellings,
    );
    expect(preview.rawInputCount).toBe(8);
    expect(preview.validInputCount).toBe(6);
    expect(preview.ignoredInputCount).toBe(2);
    expect(preview.matchedAddableCount).toBe(4); // café, Éclair, well-known, don't
    expect(preview.unmatchedAddableCount).toBe(2); // 中文词条, co-op/2026!

    const svc = createImportDraftPreviewService(dbA);
    const [book] = await dbA.wordbooks.toArray();
    await expect(svc.previewImportDraft('', ['apple'])).rejects.toBeInstanceOf(WordbookError);
    await expect(svc.previewImportDraft(book.id, ['bad\u0007word'])).rejects.toBeInstanceOf(WordImportError);
    await expect(svc.previewImportDraft(book.id, 'not-array' as unknown as string[])).rejects.toBeInstanceOf(WordImportError);
    for (const badGen of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '0' as unknown as number]) {
      await expect(svc.previewImportDraft(book.id, ['apple'], { expectedGeneration: badGen }))
        .rejects.toMatchObject({ code: 'invalid-input' });
    }
  });

  it('M-13: no active dictionary, pending dictionary update & active version switch', async () => {
    const bookId = (await seedStandardFixture(dbA)).target.id;
    const svc = createImportDraftPreviewService(dbA);

    // Clear active dictionary -> activeVersion: null
    await dbA.dictionaryImports.put({
      id: 'builtin',
      activeVersion: null,
      pending: { version: 'v2-pending', shards: [], completedShardIds: [] },
    });
    const noDict = await svc.previewImportDraft(bookId, ['banana', 'pendingonly']);
    expect(noDict.activeDictionaryVersion).toBeNull();
    expect(noDict.addableCount).toBe(2);
    expect(noDict.matchedAddableCount).toBe(0);
    expect(noDict.unmatchedAddableCount).toBe(2);

    // Activate v2-pending -> pendingonly now matches, banana becomes unmatched
    await dbA.dictionaryImports.put({ id: 'builtin', activeVersion: 'v2-pending', pending: null });
    const switched = await svc.previewImportDraft(bookId, ['banana', 'pendingonly']);
    expect(switched.activeDictionaryVersion).toBe('v2-pending');
    expect(switched.matchedAddableCount).toBe(1);
    expect(switched.unmatchedAddableCount).toBe(1);
  });

  it('M-14 & M-16: CSV, paste, manual inputs plus empty, all-existing, all-missing, all-ambiguous', async () => {
    const { target } = await seedStandardFixture(dbA);
    const svc = createImportDraftPreviewService(dbA);
    const before = await snapshotAll(dbA);

    const csvWords = previewWordImportCsv('Word,Note\napple,a\nbanana,b\nUs,c').words!;
    const pasteWords = parseWordImport({ format: 'paste', text: 'apple, banana; Us' });
    const manualWords = parseWordImport({ format: 'manual', text: 'apple' });

    const rCsv = await svc.previewImportDraft(target.id, csvWords);
    const rPaste = await svc.previewImportDraft(target.id, pasteWords);
    expect(rCsv).toEqual(rPaste);

    const rManual = await svc.previewImportDraft(target.id, manualWords);
    expect(rManual).toMatchObject({ existingCount: 1, addableCount: 0, ambiguousInputCount: 0 });

    const rEmpty = await svc.previewImportDraft(target.id, ['', '  ']);
    expect(rEmpty).toMatchObject({ rawInputCount: 2, validInputCount: 0, ignoredInputCount: 2, addableCount: 0, existingCount: 0 });

    const rAllExisting = await svc.previewImportDraft(target.id, ['apple', 'CustomTerm']);
    expect(rAllExisting).toMatchObject({ addableCount: 0, existingCount: 2, duplicateInputCount: 2 });

    const rAllMissing = await svc.previewImportDraft(target.id, ['zzz1', 'zzz2']);
    expect(rAllMissing).toMatchObject({ addableCount: 2, unmatchedAddableCount: 2, existingCount: 0 });

    const rAllAmb = await svc.previewImportDraft(target.id, ['Us', 'AlPha']);
    expect(rAllAmb).toMatchObject({ addableCount: 0, existingCount: 0, ambiguousInputCount: 2, ambiguousUniqueCount: 2 });

    expect(await snapshotAll(dbA)).toEqual(before);
  });

  it('M-17, B-12, B-13, B-14: large 5,000-word batch, heavy shared books, same-name targets, single readonly tx & zero truncation', async () => {
    const dictRows = Array.from({ length: 5000 }, (_, i) => makeDictEntry('v-big', `word${String(i).padStart(5, '0')}`));
    await dbA.dictionaryImports.put({ id: 'builtin', activeVersion: 'v-big', pending: null });
    await dbA.dictionary.bulkAdd(dictRows);

    const books = createWordbookService(dbA);
    const targetA = await books.createWordbook('同名大本');
    const targetB = await books.createWordbook('同名大本');
    const shared = await books.createWordbook('共享大本');

    // targetA has 1,000 members, targetB has 0, shared has 3,000 members
    await dbA.wordbookMembers.bulkAdd([
      ...dictRows.slice(0, 1000).map((r, i) => ({ wordbookId: targetA.id, wordId: r.id, position: i })),
      ...dictRows.slice(0, 3000).map((r, i) => ({ wordbookId: shared.id, wordId: r.id, position: i })),
    ]);

    const input5000 = dictRows.map((r) => r.word);
    const before = await snapshotAll(dbA);

    let txCount = 0;
    const origTx = dbA.transaction.bind(dbA);
    dbA.transaction = ((...args: unknown[]) => {
      txCount++;
      return (origTx as (...a: unknown[]) => unknown)(...args);
    }) as typeof dbA.transaction;

    const svc = createImportDraftPreviewService(dbA);
    const resA = await svc.previewImportDraft(targetA.id, input5000, { expectedGeneration: 0 });
    expect(txCount).toBe(1);
    expect(resA).toMatchObject({
      wordbookId: targetA.id,
      rawInputCount: 5000,
      validInputCount: 5000,
      uniqueTargetCount: 5000,
      existingCount: 1000,
      addableCount: 4000,
      matchedAddableCount: 4000,
      unmatchedAddableCount: 0,
    });

    // B-13 & B-14: same-name empty targetB sees 0 existing even though targetA & shared have 4,000 rows!
    const resB = await svc.previewImportDraft(targetB.id, input5000, { expectedGeneration: 0 });
    expect(txCount).toBe(2);
    expect(resB).toMatchObject({
      wordbookId: targetB.id,
      existingCount: 0,
      addableCount: 5000,
    });

    dbA.transaction = origTx;
    expect(await snapshotAll(dbA)).toEqual(before);
  });

  it('M-18, M-19, M-20, B-8, B-10, B-15: target deletion/rename/mutation, generation mismatch/unavailable, restore same ID & AbortSignal', async () => {
    const { target } = await seedStandardFixture(dbA);
    const books = createWordbookService(dbA);
    const imports = createWordImportService(dbA);
    const svc = createImportDraftPreviewService(dbA);

    // AbortSignal pre-aborted -> throws AbortError with zero DB reads/writes
    const aborted = new AbortController();
    aborted.abort();
    const beforeAbort = await snapshotAll(dbA);
    await expect(svc.previewImportDraft(target.id, ['banana'], { signal: aborted.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(await snapshotAll(dbA)).toEqual(beforeAbort);

    // B-8 & B-15: preview sees banana addable, then member added externally -> real importWords uses live DB state!
    const previewBefore = await svc.previewImportDraft(target.id, ['banana'], { expectedGeneration: 0 });
    expect(previewBefore).toMatchObject({ addableCount: 1, existingCount: 0 });
    await books.addWordbookWords(target.id, [createWordId('banana')], 0);
    const officialAfter = await imports.importWords(target.id, ['banana'], undefined, 0);
    expect(officialAfter.counts).toMatchObject({ added: 0, duplicate: 1 });

    // M-18: rename still works by ID; delete throws WordbookError('wordbook-not-found')
    await books.renameWordbook(target.id, '改名目标本', 0);
    const afterRename = await svc.previewImportDraft(target.id, ['banana'], { expectedGeneration: 0 });
    expect(afterRename).toMatchObject({ wordbookId: target.id, existingCount: 1, addableCount: 0 });

    // M-20: full restore to G1 retaining same target.id -> G0 rejected with generation-changed, G1 succeeds!
    const backupSvc = createBackupService(dbA);
    const validated = await backupSvc.validateBackup((await backupSvc.exportBackup()).text);
    const prep = await backupSvc.prepareRestore(validated, 0);
    expect((await backupSvc.restoreBackup(prep, true)).status).toBe('restored');
    const restoredSnapshot = await snapshotAll(dbA);
    expect(restoredSnapshot.generation?.value).toBe(1);

    await expect(svc.previewImportDraft(target.id, ['banana'], { expectedGeneration: 0 }))
      .rejects.toSatisfy((err: unknown) => err instanceof DataGenerationError && err.code === 'generation-changed');
    expect(await snapshotAll(dbA)).toEqual(restoredSnapshot);

    const g1Res = await svc.previewImportDraft(target.id, ['banana'], { expectedGeneration: 1 });
    expect(g1Res).toMatchObject({ generation: 1, existingCount: 1, addableCount: 0 });

    // M-18: deleted target rejects cleanly
    await books.deleteWordbook(target.id, 1);
    await expect(svc.previewImportDraft(target.id, ['banana'], { expectedGeneration: 1 }))
      .rejects.toSatisfy((err: unknown) => err instanceof WordbookError && err.code === 'wordbook-not-found');
    await expect(svc.previewImportDraft(target.id, [], { expectedGeneration: 1 }))
      .rejects.toSatisfy((err: unknown) => err instanceof WordbookError && err.code === 'wordbook-not-found');

    // M-19: missing generation -> generation-unavailable
    await dbA.runtimeState.delete('generation');
    await expect(svc.previewImportDraft(target.id, ['banana']))
      .rejects.toSatisfy((err: unknown) => err instanceof DataGenerationError && err.code === 'generation-unavailable');
  });

  it('M-11 & dictionary saveCustomWord compatibility: custom word edited after placeholder stays consistent', async () => {
    const dictSvc = createDictionaryService(dbA);
    const { target } = await seedStandardFixture(dbA);
    await dictSvc.saveCustomWord({ word: 'Placeholder', translation: '已补充释义' }, undefined, 0);
    const preview = await createImportDraftPreviewService(dbA).previewImportDraft(target.id, ['placeholder']);
    expect(preview).toMatchObject({ addableCount: 1, unmatchedAddableCount: 1, existingCount: 0 });
  });
});

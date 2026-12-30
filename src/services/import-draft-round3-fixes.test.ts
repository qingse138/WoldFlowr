/**
 * Round 3 permanent regressions for Draft PR #32:
 * - P2-A: Strict UTF-16 half-open prefix range completeness in official `readWordCandidates` / `importWords` / `lookupWord`
 *         and exact parity with `previewImportDraft` (UA-1..UA-18 + exact replay of all 24 `audit32-4b7b6cb/u.log` cases).
 * - P2-B: Cold-start Unicode nested transaction atomicity via true module-reset cold starts (UB-1..UB-20)
 *         verifying native `complete`/`abort` events and full 16-store snapshots.
 * - Section 九: Exception priority matrix (generation conflict & native IDB `DataError` preserved over late abort).
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { buildMergedPrefixRanges, computeStrictPrefixUpperBound } from '../lib/prefix-ranges';
import { prepareCaseKeySearch, prepareCaseKeySearchSync } from '../lib/word-case-prefixes';
import { createWordId, normalizeWordForMatch } from '../lib/word-identity';
import type { DictionaryEntry, LearningSession, RecallReview, SpellingReview, WordId } from '../types';
import { createBackupService } from './backup';
import { DataGenerationError, runDataWrite } from './data-generation';
import { createDictionaryService } from './dictionary';
import { wordIdentityTables } from './dictionary-data';
import { createImportDraftPreviewService } from './import-draft-preview';
import { createWordImportService, WordImportError } from './word-import';
import { WordbookError } from './wordbook-data';

function makeDictEntry(version: string, word: string, translation = 't'): DictionaryEntry & { version: string } {
  return {
    version,
    id: createWordId(word),
    word,
    normalizedWord: normalizeWordForMatch(word),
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

function makeRecallReview(id: string, wordId: WordId, reviewedAt: number): RecallReview {
  return {
    id,
    wordId,
    sessionId: 'sess-recall-1',
    studyDate: '2026-12-29',
    reviewedAt,
    task: 'new',
    rating: 'Good',
  };
}

function makeSpellingReview(id: string, wordId: WordId, reviewedAt: number): SpellingReview {
  return {
    id,
    wordId,
    sessionId: 'sess-spelling-1',
    studyDate: '2026-12-29',
    reviewedAt,
    rating: 'Good',
  };
}

function makeFsrsState(now = 1000) {
  return {
    state: 'new' as const,
    dueAt: now,
    lastReviewAt: null,
    stability: 0,
    difficulty: 0,
    elapsedDays: 0,
    scheduledDays: 0,
    learningSteps: 0,
    reps: 0,
    lapses: 0,
  };
}

function trackNativeTxEvent(idbTx: IDBTransaction): Promise<'complete' | 'abort'> {
  return new Promise((resolve) => {
    idbTx.addEventListener('complete', () => resolve('complete'), { once: true });
    idbTx.addEventListener('abort', () => resolve('abort'), { once: true });
  });
}

async function snapshotAll(db: WordFlowDatabase) {
  const [
    customWords,
    wordNotes,
    wordbooks,
    wordbookMembers,
    recallCards,
    recallReviews,
    spellingCards,
    spellingReviews,
    dailyPlans,
    learningSessions,
    settings,
    consolidationSessions,
    consolidationRatings,
    runtimeState,
    dictionary,
    dictionaryImports,
  ] = await Promise.all([
    db.customWords.toArray(),
    db.wordNotes.toArray(),
    db.wordbooks.toArray(),
    db.wordbookMembers.toArray(),
    db.recallCards.toArray(),
    db.recallReviews.toArray(),
    db.spellingCards.toArray(),
    db.spellingReviews.toArray(),
    db.dailyPlans.toArray(),
    db.learningSessions.toArray(),
    db.settings.toArray(),
    db.consolidationSessions.toArray(),
    db.consolidationRatings.toArray(),
    db.runtimeState.toArray(),
    db.dictionary.toArray(),
    db.dictionaryImports.toArray(),
  ]);
  return {
    customWords,
    wordNotes,
    wordbooks,
    wordbookMembers,
    recallCards,
    recallReviews,
    spellingCards,
    spellingReviews,
    dailyPlans,
    learningSessions,
    settings,
    consolidationSessions,
    consolidationRatings,
    runtimeState,
    dictionary,
    dictionaryImports,
  };
}

/** Exact 12 word forms × 2 modes (`member`, `history`) = 24 cases from `audit32-4b7b6cb/u.log`. */
const AUDIT_U_LOG_WORDS: ReadonlyArray<{ label: string; word: string; input: string }> = [
  { label: 'AB\\uFFFFZ', word: 'AB\uFFFFZ', input: 'ab\uFFFFz' },
  { label: 'ABC\\uFFFFZ', word: 'ABC\uFFFFZ', input: 'abc\uFFFFz' },
  { label: 'A\\uFFFFb (PM7)', word: 'A\uFFFFb', input: 'a\uFFFFb' },
  { label: 'A\\uFFFF', word: 'A\uFFFF', input: 'a\uFFFF' },
  { label: 'A\\uFFFEZ', word: 'A\uFFFEZ', input: 'a\uFFFEz' },
  { label: 'A\\uFFFF\\uFFFFZ', word: 'A\uFFFF\uFFFFZ', input: 'a\uFFFF\uFFFFz' },
  { label: '\\uFFFFZ', word: '\uFFFFZ', input: '\uFFFFz' },
  { label: '\\uFFFF\\uFFFFZ', word: '\uFFFF\uFFFFZ', input: '\uFFFF\uFFFFz' },
  { label: '😀\\uFFFFZ', word: '\u{1F600}\uFFFFZ', input: '\u{1F600}\uFFFFz' },
  { label: 'AB😀Z', word: 'AB\u{1F600}Z', input: 'ab\u{1F600}z' },
  { label: 'École', word: '\u00C9cole', input: '\u00E9cole' },
  { label: 'ABİt', word: 'AB\u0130t', input: 'abi\u0307t' },
];

describe('Pure UTF-16 prefix-range & Unicode leading-alternatives equivalence', () => {
  it('buildMergedPrefixRanges handles single-char+U+FFFF, all-0xFFFF unbounded, U+FFFE adjacency, and non-BMP surrogates', () => {
    expect(computeStrictPrefixUpperBound('word:v1:A')).toBe('word:v1:B');
    expect(computeStrictPrefixUpperBound('word:v1:\uFFFF')).toBe('word:v1;');
    expect(computeStrictPrefixUpperBound('\uFFFF\uFFFF')).toBeNull();

    const merged = buildMergedPrefixRanges(['word:v1:A', 'word:v1:B', 'word:v1:A\uFFFF', 'word:v1:\uFFFE', 'word:v1:\uFFFF']);
    // A..B merges with B..C -> [word:v1:A, word:v1:C), and \uFFFE + \uFFFF merge into [word:v1:\uFFFE, word:v1;)
    expect(merged).toEqual([
      { lower: 'word:v1:A', upper: 'word:v1:C' },
      { lower: 'word:v1:\uFFFE', upper: 'word:v1;' },
    ]);
    // Verify PM7 and consecutive U+FFFF strictly satisfy lower <= key < upper
    const pm7 = createWordId('A\uFFFFb');
    expect(pm7 >= merged[0].lower && pm7 < merged[0].upper!).toBe(true);
    const maxLead = createWordId('\uFFFF\uFFFFZ');
    expect(maxLead >= merged[1].lower && maxLead < merged[1].upper!).toBe(true);
  });

  it('fast BMP+SMP+analytical Hangul leading-alternatives matches exhaustive 0..0x10FFFF scan with zero differences', async () => {
    const assigned = /\p{Assigned}/u;
    const expectedByBase = new Map<string, string[]>();
    for (let point = 0; point <= 0x10ffff; point++) {
      const ch = String.fromCodePoint(point);
      if (!assigned.test(ch) || ch.normalize('NFC') !== ch) continue;
      const base = String.fromCodePoint(ch.toLowerCase().normalize('NFD').codePointAt(0)!);
      if (base !== ch) {
        const list = expectedByBase.get(base) ?? [];
        list.push(ch);
        expectedByBase.set(base, list);
      }
    }

    const sampleKeys = [
      'éclair',
      'école',
      'straße',
      'naïve',
      'übung',
      'ωμέγα',
      'привет',
      '한글',
      '\u1100가',
      '\u{10428}abc', // Deseret lowercase (SMP)
      '\uFFFFlead',
      'a\uFFFFb',
    ];
    const syncRes = prepareCaseKeySearchSync(sampleKeys);
    const asyncRes = await prepareCaseKeySearch(sampleKeys);
    expect([...syncRes.prefixes].sort()).toEqual([...asyncRes.prefixes].sort());

    const expectedPrefixes = new Set<string>();
    for (const key of sampleKeys) {
      const base = String.fromCodePoint(key.normalize('NFD').codePointAt(0)!);
      expectedPrefixes.add(base);
      for (const other of expectedByBase.get(base) ?? []) expectedPrefixes.add(other);
    }
    expect([...syncRes.prefixes].sort()).toEqual([...expectedPrefixes].sort());
  });
});

describe('P2-A: Unicode candidate completeness across preview, official importWords, and lookupWord (24 u.log replay + UA-1..UA-18)', () => {
  let dbA: WordFlowDatabase;
  let dbB: WordFlowDatabase;

  beforeEach(() => {
    const tag = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    dbA = new WordFlowDatabase(`r3-p2a-a-${tag}`);
    dbB = new WordFlowDatabase(`r3-p2a-b-${tag}`);
  });

  afterEach(async () => {
    await Promise.all([dbA.delete(), dbB.delete()]);
  });

  it('replays all 24 audit32-4b7b6cb/u.log Unicode boundary cases with 24/24 preview, importWords, lookupWord, and Backup v5 parity', async () => {
    for (const mode of ['member', 'history'] as const) {
      for (const c of AUDIT_U_LOG_WORDS) {
        const tag = `${mode}-${Math.random().toString(36).slice(2)}`;
        const isoA = new WordFlowDatabase(`u24-a-${tag}`);
        const isoB = new WordFlowDatabase(`u24-b-${tag}`);
        try {
          const seededId = createWordId(c.word);
          for (const db of [isoA, isoB]) {
            await db.wordbooks.put({ id: 'book-a', name: 'A', createdAt: 1000 });
            if (mode === 'member') {
              await db.wordbookMembers.put({ wordbookId: 'book-a', wordId: seededId, position: 0 });
            } else {
              await db.recallReviews.put(makeRecallReview('rev-1', seededId, 1_700_000_000_000));
            }
          }

          // Confirm fixture passes official Backup v5 validation
          const backupSvc = createBackupService(isoA);
          const exported = await backupSvc.exportBackup();
          const validated = await backupSvc.validateBackup(exported.text);
          expect(validated.preview.formatVersion, `${mode} ${c.label}`).toBe(5);

          const snapABefore = await snapshotAll(isoA);
          const preview = await createImportDraftPreviewService(isoA).previewImportDraft('book-a', [c.input], {
            expectedGeneration: 0,
          });
          const lookup = await createDictionaryService(isoA).lookupWord(c.input);
          expect(await snapshotAll(isoA), `${mode} ${c.label} preview zero writes`).toEqual(snapABefore);

          const official = await createWordImportService(isoB).importWords('book-a', [c.input], {}, 0);
          const membersAfter = (await isoB.wordbookMembers.where('wordbookId').equals('book-a').toArray())
            .map((m) => m.wordId)
            .sort();
          const customAfter = (await isoB.customWords.toArray()).map((w) => w.id).sort();

          // Independent business expectation: exact match to existing seededId (zero duplicate casing placeholder)
          expect(lookup.kind, `${mode} ${c.label} lookupWord`).toBe('matched');
          if (lookup.kind === 'matched') {
            expect(lookup.entry.wordId, `${mode} ${c.label} lookupWord ID`).toBe(seededId);
          }
          expect(official.items, `${mode} ${c.label} official items`).toHaveLength(1);
          expect(official.items[0].status !== 'ambiguous' && official.items[0].wordId, `${mode} ${c.label} official ID`).toBe(seededId);
          expect(membersAfter, `${mode} ${c.label} membersAfter`).toEqual([seededId]);

          if (mode === 'member') {
            expect(preview.existingCount, `${mode} ${c.label}`).toBe(1);
            expect(preview.addableCount, `${mode} ${c.label}`).toBe(0);
            expect(preview.duplicateInputCount, `${mode} ${c.label}`).toBe(1);
            expect(official.counts.added, `${mode} ${c.label}`).toBe(0);
            expect(official.counts.duplicate, `${mode} ${c.label}`).toBe(1);
            expect(customAfter, `${mode} ${c.label} zero placeholder created`).toEqual([]);
          } else {
            expect(preview.existingCount, `${mode} ${c.label}`).toBe(0);
            expect(preview.addableCount, `${mode} ${c.label}`).toBe(1);
            expect(official.counts.added, `${mode} ${c.label}`).toBe(1);
            expect(official.counts.unmatched, `${mode} ${c.label}`).toBe(1);
            expect(customAfter, `${mode} ${c.label} placeholder matches seededId`).toEqual([seededId]);
          }
        } finally {
          await Promise.all([isoA.delete(), isoB.delete()]);
        }
      }
    }
  });

  it('UA-1..UA-18: covers PM7, U+FFFF/U+FFFE/non-BMP, all reference tables, ambiguity, selections, same-batch dedupe, Backup v5 restore, customWords, and ASCII fast path', async () => {
    const seedShared = async (db: WordFlowDatabase) => {
      await db.dictionaryImports.put({ id: 'builtin', activeVersion: 'v1', pending: null });
      await db.dictionary.bulkPut([
        makeDictEntry('v1', 'apple', '苹果'),
        makeDictEntry('v1', 'Apple', '苹果公司'),
        makeDictEntry('v1', 'US', '美国'),
        makeDictEntry('v1', 'us', '我们'),
      ]);
      await db.wordbooks.bulkPut([
        { id: 'book-a', name: 'A', createdAt: 1000 },
        { id: 'book-b', name: 'B', createdAt: 2000 },
      ]);
      // UA-1 / UA-2 / UA-3 / UA-4 / UA-5 / UA-6 / UA-7 / UA-9: member-only identities
      await db.wordbookMembers.bulkPut([
        { wordbookId: 'book-a', wordId: createWordId('A\uFFFFb'), position: 0 }, // UA-1 PM7
        { wordbookId: 'book-a', wordId: createWordId('AB\uFFFFZ'), position: 1 }, // UA-2
        { wordbookId: 'book-a', wordId: createWordId('A\uFFFF'), position: 2 }, // UA-3
        { wordbookId: 'book-a', wordId: createWordId('A\uFFFF\uFFFFZ'), position: 3 }, // UA-4
        { wordbookId: 'book-a', wordId: createWordId('A\uFFFEZ'), position: 4 }, // UA-6
        { wordbookId: 'book-b', wordId: createWordId('\u{10400}\uFFFFz'), position: 0 }, // UA-7 SMP Deseret U+10400 (uppercase of U+10428)
        { wordbookId: 'book-b', wordId: createWordId('B\uFFFFOnly'), position: 1 }, // UA-9 other book member only
        // UA-11: exact + other case coexist
        { wordbookId: 'book-b', wordId: createWordId('C\uFFFFx'), position: 2 },
        { wordbookId: 'book-b', wordId: createWordId('c\uFFFFx'), position: 3 },
        // UA-12 / UA-13 / UA-14: two case candidates, neither matches `d\uFFFFx` exactly -> ambiguous
        { wordbookId: 'book-b', wordId: createWordId('D\uFFFFx'), position: 4 },
        { wordbookId: 'book-b', wordId: createWordId('D\uFFFFX'), position: 5 },
      ]);
      // UA-8: history-only identities (recallReviews + spellingReviews)
      await db.recallReviews.put(makeRecallReview('ua-rr-1', createWordId('R\uFFFFHist'), 1_700_000_001_000));
      await db.spellingReviews.put(makeSpellingReview('ua-sr-1', createWordId('S\uFFFFHist'), 1_700_000_002_000));
      // UA-10: wordNotes, recallCards, spellingCards, and active learningSessions-only identities
      await db.wordNotes.put({ wordId: createWordId('N\uFFFFNote'), text: 'note', examples: [], updatedAt: 1000 });
      await db.recallCards.put({
        wordId: createWordId('K\uFFFFRecall'),
        fsrs: makeFsrsState(1000),
        firstLearnedAt: null,
        learningCount: 0,
        reviewCount: 0,
      });
      await db.spellingCards.put({
        wordId: createWordId('P\uFFFFSpell'),
        fsrs: makeFsrsState(1000),
        status: 'unpracticed',
        consecutiveFirstTryWithoutHints: 0,
      });
      const ua10Session: LearningSession = {
        id: 'sess-ua-10',
        mode: 'spelling',
        spellingMode: 'translation',
        studyDate: '2026-12-29',
        scope: 'wordbook',
        wordbookId: 'book-b',
        status: 'active',
        position: 0,
        startedAt: 1000,
        updatedAt: 1000,
        activeDurationMs: 0,
        completedAt: null,
        queue: [createWordId('Q\uFFFFSess')],
      };
      await db.learningSessions.put(ua10Session);
      // UA-17: saved custom word with U+FFFF
      await db.customWords.put({
        id: createWordId('U\uFFFFCustom'),
        word: 'U\uFFFFCustom',
        normalizedWord: normalizeWordForMatch('U\uFFFFCustom'),
        translation: 'custom meaning',
      });
    };

    await Promise.all([seedShared(dbA), seedShared(dbB)]);
    const snapA0 = await snapshotAll(dbA);
    const previewSvc = createImportDraftPreviewService(dbA);
    const dictSvc = createDictionaryService(dbA);
    const importSvc = createWordImportService(dbB);

    const inputs = [
      'a\uFFFFb', // UA-1 existing in book-a -> word:v1:A\uFFFFb
      'ab\uFFFFz', // UA-2 existing in book-a
      'a\uFFFF', // UA-3 existing in book-a
      'a\uFFFF\uFFFFz', // UA-4 existing in book-a
      'a\uFFFEz', // UA-6 existing in book-a
      '\u{10428}\uFFFFz', // UA-7 SMP Deseret -> word:v1:\u{10400}\uFFFFz (addable)
      'b\uFFFFonly', // UA-9 other-book member -> word:v1:B\uFFFFOnly (addable)
      'r\uFFFFhist', // UA-8 recall review -> word:v1:R\uFFFFHist (addable)
      's\uFFFFhist', // UA-8 spelling review -> word:v1:S\uFFFFHist (addable)
      'n\uFFFFnote', // UA-10 note -> word:v1:N\uFFFFNote (addable)
      'k\uFFFFrecall', // UA-10 recallCard -> word:v1:K\uFFFFRecall (addable)
      'p\uFFFFspell', // UA-10 spellingCard -> word:v1:P\uFFFFSpell (addable)
      'q\uFFFFsess', // UA-10 active session -> word:v1:Q\uFFFFSess (addable)
      'c\uFFFFx', // UA-11 exact match -> word:v1:c\uFFFFx (NOT ambiguous, addable)
      'd\uFFFFx', // UA-12 ambiguous (D\uFFFFx vs D\uFFFFX)
      'u\uFFFFcustom', // UA-17 custom word -> word:v1:U\uFFFFCustom (addable)
      'z\uFFFFfresh', // UA-15 first occurrence creates word:v1:z\uFFFFfresh
      'Z\uFFFFFresh', // UA-15 duplicate of same-batch candidate
      'apple', // UA-18 ASCII exact dict match
      'US', // UA-18 ASCII exact dict match
    ];

    const preview = await previewSvc.previewImportDraft('book-a', inputs, { expectedGeneration: 0 });
    const official = await importSvc.importWords('book-a', inputs, {}, 0);

    expect(preview.validInputCount).toBe(official.counts.total);
    expect(preview.existingCount).toBe(5); // UA-1,2,3,4,6
    expect(preview.addableCount).toBe(official.counts.added);
    expect(preview.matchedAddableCount).toBe(official.counts.matched); // apple, US -> 2
    expect(preview.unmatchedAddableCount).toBe(official.counts.unmatched);
    expect(preview.duplicateInputCount).toBe(official.counts.duplicate); // 5 existing + 1 same-batch Z\uFFFFFresh = 6
    expect(preview.ambiguousInputCount).toBe(1);
    expect(preview.ambiguousUniqueCount).toBe(1);

    // Check exact resolved WordIds on official import
    const resolvedByInput = new Map(
      official.items
        .filter((i): i is Exclude<typeof i, { status: 'ambiguous' }> => i.status !== 'ambiguous')
        .map((i) => [i.input, i.wordId]),
    );
    expect(resolvedByInput.get('a\uFFFFb')).toBe(createWordId('A\uFFFFb'));
    expect(resolvedByInput.get('\u{10428}\uFFFFz')).toBe(createWordId('\u{10400}\uFFFFz'));
    expect(resolvedByInput.get('b\uFFFFonly')).toBe(createWordId('B\uFFFFOnly'));
    expect(resolvedByInput.get('r\uFFFFhist')).toBe(createWordId('R\uFFFFHist'));
    expect(resolvedByInput.get('s\uFFFFhist')).toBe(createWordId('S\uFFFFHist'));
    expect(resolvedByInput.get('n\uFFFFnote')).toBe(createWordId('N\uFFFFNote'));
    expect(resolvedByInput.get('k\uFFFFrecall')).toBe(createWordId('K\uFFFFRecall'));
    expect(resolvedByInput.get('p\uFFFFspell')).toBe(createWordId('P\uFFFFSpell'));
    expect(resolvedByInput.get('q\uFFFFsess')).toBe(createWordId('Q\uFFFFSess'));
    expect(resolvedByInput.get('c\uFFFFx')).toBe(createWordId('c\uFFFFx'));
    expect(resolvedByInput.get('u\uFFFFcustom')).toBe(createWordId('U\uFFFFCustom'));
    expect(resolvedByInput.get('Z\uFFFFFresh')).toBe(createWordId('z\uFFFFfresh'));

    // Verify lookupWord agrees on UA-12 ambiguity and UA-17 custom word
    const ambLookup = await dictSvc.lookupWord('d\uFFFFx');
    expect(ambLookup.kind).toBe('ambiguous');
    if (ambLookup.kind === 'ambiguous') {
      expect(ambLookup.candidates.map((c) => c.wordId).sort()).toEqual(
        [createWordId('D\uFFFFX'), createWordId('D\uFFFFx')].sort(),
      );
    }
    const custLookup = await dictSvc.lookupWord('u\uFFFFcustom');
    expect(custLookup.kind).toBe('matched');
    if (custLookup.kind === 'matched') {
      expect(custLookup.entry.wordId).toBe(createWordId('U\uFFFFCustom'));
    }

    // UA-13: explicit valid selection for `d\uFFFFx`
    const validSel = new Map([['d\uFFFFx', createWordId('D\uFFFFX')]]);
    const pSel = await previewSvc.previewImportDraft('book-a', ['d\uFFFFx'], { expectedGeneration: 0, selections: validSel });
    const oSel = await importSvc.importWords('book-a', ['d\uFFFFx'], { selections: validSel }, 0);
    expect(pSel.addableCount).toBe(1);
    expect(pSel.ambiguousInputCount).toBe(0);
    expect(oSel.items[0].status !== 'ambiguous' && oSel.items[0].wordId).toBe(createWordId('D\uFFFFX'));

    // UA-14: explicit invalid selection rejected on both preview & importWords
    const badSel = new Map([['d\uFFFFx', createWordId('missing\uFFFFid')]]);
    await expect(
      previewSvc.previewImportDraft('book-a', ['d\uFFFFx'], { expectedGeneration: 0, selections: badSel }),
    ).rejects.toSatisfy((e: unknown) => e instanceof WordImportError && e.code === 'invalid-selection');
    await expect(
      importSvc.importWords('book-a', ['d\uFFFFx'], { selections: badSel }, 0),
    ).rejects.toSatisfy((e: unknown) => e instanceof WordImportError && e.code === 'invalid-selection');

    // DB-A strictly zero writes before Backup v5 restore test
    expect(await snapshotAll(dbA)).toEqual(snapA0);

    // UA-16: Backup v5 export -> full restore -> generation advances to 1; G0 rejected, G1 matches A\uFFFFb
    const backupSvcA = createBackupService(dbA);
    const payload = await backupSvcA.exportBackup();
    const validatedPayload = await backupSvcA.validateBackup(payload.text);
    const prepA = await backupSvcA.prepareRestore(validatedPayload, 0);
    const restoreRes = await backupSvcA.restoreBackup(prepA, true);
    expect(restoreRes.status).toBe('restored');
    await expect(
      previewSvc.previewImportDraft('book-a', ['a\uFFFFb'], { expectedGeneration: 0 }),
    ).rejects.toSatisfy((e: unknown) => e instanceof DataGenerationError && e.code === 'generation-changed');
    const afterRestorePreview = await previewSvc.previewImportDraft('book-a', ['a\uFFFFb'], { expectedGeneration: 1 });
    expect(afterRestorePreview).toMatchObject({ generation: 1, existingCount: 1, addableCount: 0, duplicateInputCount: 1 });
    const afterRestoreImport = await createWordImportService(dbA).importWords('book-a', ['a\uFFFFb'], {}, 1);
    expect(afterRestoreImport.counts).toMatchObject({ total: 1, added: 0, duplicate: 1 });
    expect(afterRestoreImport.items[0].status !== 'ambiguous' && afterRestoreImport.items[0].wordId).toBe(createWordId('A\uFFFFb'));
  });
});

describe('P2-B: True cold-start Unicode nested transaction atomicity (UB-1..UB-20)', () => {
  async function loadColdPreviewModule() {
    vi.resetModules();
    const [previewMod, prefixMod, dataGenMod, dictDataMod] = await Promise.all([
      import('./import-draft-preview'),
      import('../lib/word-case-prefixes'),
      import('./data-generation'),
      import('./dictionary-data'),
    ]);
    return { previewMod, prefixMod, dataGenMod, dictDataMod };
  }

  async function createSeededDb(name: string) {
    const db = new WordFlowDatabase(name);
    await db.wordbooks.put({ id: 'book-a', name: 'A', createdAt: 1000 });
    await db.wordbookMembers.put({ wordbookId: 'book-a', wordId: createWordId('Éclair'), position: 0 });
    return db;
  }

  it('UB-1, UB-2, UB-6, UB-7, UB-8, UB-9, UB-11, UB-12, UB-17: true cold-start nested transactions never partially commit and preserve exact native complete/abort semantics', async () => {
    // UB-1: Cold start normal nested preview of `éclair` inside runDataWrite
    {
      const { previewMod, dataGenMod, dictDataMod } = await loadColdPreviewModule();
      const db = await createSeededDb(`ub1-${Date.now()}`);
      try {
        const svc = previewMod.createImportDraftPreviewService(db);
        const events: string[] = [];
        let previewRes: Awaited<ReturnType<typeof svc.previewImportDraft>> | undefined;
        await dataGenMod.runDataWrite(db, 0, [db.wordbooks, ...dictDataMod.wordIdentityTables(db)], async () => {
          const idbTx = (await import('dexie')).Dexie.currentTransaction!.idbtrans;
          idbTx.addEventListener('complete', () => events.push('complete'));
          idbTx.addEventListener('abort', () => events.push('abort'));
          await db.wordbooks.put({ id: 'pre', name: 'Pre', createdAt: 2000 });
          previewRes = await svc.previewImportDraft('book-a', ['éclair'], { expectedGeneration: 0 });
          await db.wordbooks.put({ id: 'post', name: 'Post', createdAt: 3000 });
        });
        expect(previewRes).toMatchObject({ existingCount: 1, addableCount: 0 });
        expect(events).toEqual(['complete']);
        expect((await db.wordbooks.toArray()).map((b) => b.id).sort()).toEqual(['book-a', 'post', 'pre']);

        // UB-17: Warm-cache parity check against identical input
        const warmRes = await svc.previewImportDraft('book-a', ['éclair'], { expectedGeneration: 0 });
        expect(warmRes).toEqual(previewRes);
      } finally {
        await db.delete();
      }
    }

    // UB-2: Cold-start pre-aborted signal before first read inside runDataWrite
    {
      const { previewMod, dataGenMod, dictDataMod } = await loadColdPreviewModule();
      const db = await createSeededDb(`ub2-${Date.now()}`);
      try {
        const svc = previewMod.createImportDraftPreviewService(db);
        const ac = new AbortController();
        ac.abort();
        let caughtName = '';
        await dataGenMod.runDataWrite(db, 0, [db.wordbooks, ...dictDataMod.wordIdentityTables(db)], async () => {
          await db.wordbooks.put({ id: 'pre', name: 'Pre', createdAt: 2000 });
          try {
            await svc.previewImportDraft('book-a', ['éclair'], { expectedGeneration: 0, signal: ac.signal });
          } catch (e: unknown) {
            caughtName = (e as Error).name;
          }
          await db.wordbooks.put({ id: 'post', name: 'Post', createdAt: 3000 });
        });
        expect(caughtName).toBe('AbortError');
        expect((await db.wordbooks.toArray()).map((b) => b.id).sort()).toEqual(['book-a', 'post', 'pre']);
      } finally {
        await db.delete();
      }
    }

    // UB-6: Cold-start `éclair` nested + microtask abort caught -> outer writes BOTH `pre` & `post` commit cleanly
    {
      const { previewMod, dataGenMod, dictDataMod } = await loadColdPreviewModule();
      const db = await createSeededDb(`ub6-${Date.now()}`);
      try {
        const svc = previewMod.createImportDraftPreviewService(db);
        const events: string[] = [];
        let innerName = '';
        await dataGenMod.runDataWrite(db, 0, [db.wordbooks, ...dictDataMod.wordIdentityTables(db)], async () => {
          const idbTx = (await import('dexie')).Dexie.currentTransaction!.idbtrans;
          idbTx.addEventListener('complete', () => events.push('complete'));
          idbTx.addEventListener('abort', () => events.push('abort'));
          await db.wordbooks.put({ id: 'pre', name: 'Pre', createdAt: 2000 });
          const ac = new AbortController();
          queueMicrotask(() => ac.abort());
          try {
            await svc.previewImportDraft('book-a', ['éclair'], { expectedGeneration: 0, signal: ac.signal });
          } catch (e: unknown) {
            innerName = (e as Error).name;
          }
          await db.wordbooks.put({ id: 'post', name: 'Post', createdAt: 3000 });
        });
        expect(innerName).toBe('AbortError');
        expect(events).toEqual(['complete']);
        expect((await db.wordbooks.toArray()).map((b) => b.id).sort()).toEqual(['book-a', 'post', 'pre']);
      } finally {
        await db.delete();
      }
    }

    // UB-7: Cold-start `éclair` nested + UNCAUGHT microtask abort -> native `abort` fires, ZERO partial commit (`pre` rolled back!)
    {
      const { previewMod, dataGenMod, dictDataMod } = await loadColdPreviewModule();
      const db = await createSeededDb(`ub7-${Date.now()}`);
      try {
        const beforeSnap = await snapshotAll(db);
        const svc = previewMod.createImportDraftPreviewService(db);
        let txEventPromise: Promise<'complete' | 'abort'> | undefined;
        await expect(
          dataGenMod.runDataWrite(db, 0, [db.wordbooks, ...dictDataMod.wordIdentityTables(db)], async () => {
            txEventPromise = trackNativeTxEvent((await import('dexie')).Dexie.currentTransaction!.idbtrans);
            await db.wordbooks.put({ id: 'pre', name: 'Pre', createdAt: 2000 });
            const ac = new AbortController();
            queueMicrotask(() => ac.abort());
            await svc.previewImportDraft('book-a', ['éclair'], { expectedGeneration: 0, signal: ac.signal });
            await db.wordbooks.put({ id: 'post', name: 'Post', createdAt: 3000 });
          }),
        ).rejects.toMatchObject({ name: 'AbortError' });
        expect(await txEventPromise).toBe('abort');
        expect(await snapshotAll(db)).toEqual(beforeSnap);
      } finally {
        await db.delete();
      }
    }

    // UB-8: Cold-start `éclair` nested, outer catches AbortError then throws custom error -> full rollback!
    {
      const { previewMod, dataGenMod, dictDataMod } = await loadColdPreviewModule();
      const db = await createSeededDb(`ub8-${Date.now()}`);
      try {
        const beforeSnap = await snapshotAll(db);
        const svc = previewMod.createImportDraftPreviewService(db);
        let txEventPromise: Promise<'complete' | 'abort'> | undefined;
        await expect(
          dataGenMod.runDataWrite(db, 0, [db.wordbooks, ...dictDataMod.wordIdentityTables(db)], async () => {
            txEventPromise = trackNativeTxEvent((await import('dexie')).Dexie.currentTransaction!.idbtrans);
            await db.wordbooks.put({ id: 'pre', name: 'Pre', createdAt: 2000 });
            const ac = new AbortController();
            queueMicrotask(() => ac.abort());
            try {
              await svc.previewImportDraft('book-a', ['éclair'], { expectedGeneration: 0, signal: ac.signal });
            } catch {
              // Caught cancel, then outer decides to abort via own domain error
            }
            throw new Error('outer-domain-abort');
          }),
        ).rejects.toThrow('outer-domain-abort');
        expect(await txEventPromise).toBe('abort');
        expect(await snapshotAll(db)).toEqual(beforeSnap);
      } finally {
        await db.delete();
      }
    }

    // UB-9: Cold-start outer performs multiple writes (wordbook + member + note) before nested cancel
    {
      const { previewMod, dataGenMod, dictDataMod } = await loadColdPreviewModule();
      const db = await createSeededDb(`ub9-${Date.now()}`);
      try {
        const beforeSnap = await snapshotAll(db);
        const svc = previewMod.createImportDraftPreviewService(db);
        await expect(
          dataGenMod.runDataWrite(db, 0, [db.wordbooks, ...dictDataMod.wordIdentityTables(db)], async () => {
            await db.wordbooks.put({ id: 'multi-book', name: 'M', createdAt: 2000 });
            await db.wordbookMembers.put({ wordbookId: 'multi-book', wordId: createWordId('alpha'), position: 0 });
            await db.wordNotes.put({ wordId: createWordId('alpha'), text: 'multi note', examples: [], updatedAt: 2000 });
            const ac = new AbortController();
            queueMicrotask(() => ac.abort());
            await svc.previewImportDraft('book-a', ['éclair'], { expectedGeneration: 0, signal: ac.signal });
          }),
        ).rejects.toMatchObject({ name: 'AbortError' });
        expect(await snapshotAll(db)).toEqual(beforeSnap);
      } finally {
        await db.delete();
      }
    }

    // UB-11 & UB-12: Cold-start inside outer read-only tx & multi-level nested compatible tx
    {
      const { previewMod, dataGenMod, dictDataMod } = await loadColdPreviewModule();
      const db = await createSeededDb(`ub11-12-${Date.now()}`);
      try {
        const svc = previewMod.createImportDraftPreviewService(db);
        const roRes = await db.transaction(
          'r',
          [db.runtimeState, db.wordbooks, ...dictDataMod.wordIdentityTables(db)],
          async () => svc.previewImportDraft('book-a', ['éclair'], { expectedGeneration: 0 }),
        );
        expect(roRes).toMatchObject({ existingCount: 1, addableCount: 0 });

        await dataGenMod.runDataWrite(db, 0, [db.wordbooks, ...dictDataMod.wordIdentityTables(db)], async () => {
          await db.wordbooks.put({ id: 'outer-pre', name: 'OP', createdAt: 2000 });
          await db.transaction('rw', [db.runtimeState, db.wordbooks, ...dictDataMod.wordIdentityTables(db)], async () => {
            const ac = new AbortController();
            queueMicrotask(() => ac.abort());
            await expect(
              svc.previewImportDraft('book-a', ['éclair'], { expectedGeneration: 0, signal: ac.signal }),
            ).rejects.toMatchObject({ name: 'AbortError' });
            await db.wordbooks.put({ id: 'inner-post', name: 'IP', createdAt: 2500 });
          });
          await db.wordbooks.put({ id: 'outer-post', name: 'OP2', createdAt: 3000 });
        });
        expect((await db.wordbooks.toArray()).map((b) => b.id).sort()).toEqual([
          'book-a',
          'inner-post',
          'outer-post',
          'outer-pre',
        ]);
      } finally {
        await db.delete();
      }
    }
  });

  it('UB-3, UB-4, UB-5, UB-10, UB-13, UB-14, UB-15, UB-16, UB-18, UB-19, UB-20: mid-prep cancel, first-key/batch cancel, in-flight shared promise, concurrent isolation, init error recovery, restore, and repeated cold cycles', async () => {
    // UB-3 & UB-14: Standalone cold-start mid-Unicode-prep cancel + concurrent caller isolation
    {
      const { previewMod } = await loadColdPreviewModule();
      const db = await createSeededDb(`ub3-14-${Date.now()}`);
      try {
        const svc = previewMod.createImportDraftPreviewService(db);
        const origTx = db.transaction.bind(db);
        let txCount = 0;
        db.transaction = ((...args: Parameters<typeof origTx>) => {
          txCount++;
          return origTx(...args);
        }) as typeof db.transaction;

        const ac1 = new AbortController();
        const ac2 = new AbortController();
        const p1 = svc.previewImportDraft('book-a', ['éclair'], { expectedGeneration: 0, signal: ac1.signal });
        const p2 = svc.previewImportDraft('book-a', ['éclair'], { expectedGeneration: 0, signal: ac2.signal });
        // Abort caller 1 on first timer tick while async Unicode preparation is in flight
        setTimeout(() => ac1.abort(), 0);
        await expect(p1).rejects.toMatchObject({ name: 'AbortError' });
        const res2 = await p2;
        expect(res2).toMatchObject({ existingCount: 1, addableCount: 0 });
        // Only caller 2 opened a DB transaction; caller 1 aborted during Unicode prep!
        expect(txCount).toBe(1);
      } finally {
        await db.delete();
      }
    }

    // UB-13: Shared Unicode init Promise ALREADY in flight when nested cold runDataWrite arrives!
    {
      const { previewMod, dataGenMod, dictDataMod } = await loadColdPreviewModule();
      const db = await createSeededDb(`ub13-${Date.now()}`);
      try {
        const svc = previewMod.createImportDraftPreviewService(db);
        // Kick off standalone async Unicode build (will yield via setTimeout chunks)
        const standalonePromise = svc.previewImportDraft('book-a', ['éclair'], { expectedGeneration: 0 });
        // Immediately enter nested runDataWrite BEFORE standalone's async build finishes!
        const events: string[] = [];
        let nestedRes: Awaited<ReturnType<typeof svc.previewImportDraft>> | undefined;
        await dataGenMod.runDataWrite(db, 0, [db.wordbooks, ...dictDataMod.wordIdentityTables(db)], async () => {
          const idbTx = (await import('dexie')).Dexie.currentTransaction!.idbtrans;
          idbTx.addEventListener('complete', () => events.push('complete'));
          idbTx.addEventListener('abort', () => events.push('abort'));
          await db.wordbooks.put({ id: 'pre-inflight', name: 'Pre', createdAt: 2000 });
          nestedRes = await svc.previewImportDraft('book-a', ['éclair'], { expectedGeneration: 0 });
          await db.wordbooks.put({ id: 'post-inflight', name: 'Post', createdAt: 3000 });
        });
        const standaloneRes = await standalonePromise;
        expect(events).toEqual(['complete']);
        expect(nestedRes).toMatchObject({ existingCount: 1, addableCount: 0 });
        expect(standaloneRes).toMatchObject({ existingCount: 1, addableCount: 0 });
        expect((await db.wordbooks.toArray()).map((b) => b.id).sort()).toEqual([
          'book-a',
          'post-inflight',
          'pre-inflight',
        ]);
      } finally {
        await db.delete();
      }
    }

    // UB-4 & UB-5: Cold-start first-key cancel & batch-read cancel inside nested runDataWrite
    {
      const { previewMod, dataGenMod, dictDataMod } = await loadColdPreviewModule();
      const db = await createSeededDb(`ub4-5-${Date.now()}`);
      try {
        // Seed 60 recallReviews with `É` prefix so non-ASCII cursor transitions into Phase 2 batch reading
        const reviews: RecallReview[] = [];
        for (let i = 0; i < 60; i++) {
          reviews.push(makeRecallReview(`ub5-r-${i}`, createWordId(`Éitem${String(i).padStart(3, '0')}`), 1_700_000_000_000 + i));
        }
        await db.recallReviews.bulkPut(reviews);
        const svc = previewMod.createImportDraftPreviewService(db);

        const origOpenKey = IDBIndex.prototype.openKeyCursor;
        const origGetAll = IDBIndex.prototype.getAll;
        const acFirstKey = new AbortController();
        let hitFirstKey = false;
        IDBIndex.prototype.openKeyCursor = function (...args: Parameters<typeof origOpenKey>) {
          const req = origOpenKey.apply(this, args);
          if (!hitFirstKey && this.name === '[wordId+reviewedAt]') {
            hitFirstKey = true;
            req.addEventListener('success', () => acFirstKey.abort(), { once: true });
          }
          return req;
        };
        try {
          await dataGenMod.runDataWrite(db, 0, [db.wordbooks, ...dictDataMod.wordIdentityTables(db)], async () => {
            await db.wordbooks.put({ id: 'ub4-pre', name: 'P', createdAt: 2000 });
            await expect(
              svc.previewImportDraft('book-a', ['éclair'], { expectedGeneration: 0, signal: acFirstKey.signal }),
            ).rejects.toMatchObject({ name: 'AbortError' });
            await db.wordbooks.put({ id: 'ub4-post', name: 'P2', createdAt: 2001 });
          });
        } finally {
          IDBIndex.prototype.openKeyCursor = origOpenKey;
        }
        expect(hitFirstKey).toBe(true);
        expect((await db.wordbooks.toArray()).map((b) => b.id).sort()).toEqual(['book-a', 'ub4-post', 'ub4-pre']);

        // UB-5: batch-read cancel inside a fresh cold module
        const cold5 = await loadColdPreviewModule();
        const svc5 = cold5.previewMod.createImportDraftPreviewService(db);
        const acBatch = new AbortController();
        let hitBatch = false;
        IDBIndex.prototype.getAll = function (...args: Parameters<typeof origGetAll>) {
          const req = origGetAll.apply(this, args);
          if (!hitBatch && this.name === '[wordId+reviewedAt]') {
            hitBatch = true;
            req.addEventListener('success', () => acBatch.abort(), { once: true });
          }
          return req;
        };
        try {
          await cold5.dataGenMod.runDataWrite(db, 0, [db.wordbooks, ...cold5.dictDataMod.wordIdentityTables(db)], async () => {
            await db.wordbooks.put({ id: 'ub5-pre', name: 'P', createdAt: 3000 });
            await expect(
              svc5.previewImportDraft('book-a', ['éitem050'], { expectedGeneration: 0, signal: acBatch.signal }),
            ).rejects.toMatchObject({ name: 'AbortError' });
            await db.wordbooks.put({ id: 'ub5-post', name: 'P2', createdAt: 3001 });
          });
        } finally {
          IDBIndex.prototype.getAll = origGetAll;
        }
        expect(hitBatch).toBe(true);
        expect((await db.wordbooks.toArray()).map((b) => b.id).sort()).toContain('ub5-post');
      } finally {
        await db.delete();
      }
    }

    // UB-10, UB-15, UB-16, UB-18, UB-19: Large non-ASCII batch, init error recovery, restore, standalone fast abort, late abort after completion
    {
      const { previewMod, prefixMod } = await loadColdPreviewModule();
      const db = await createSeededDb(`ub10-19-${Date.now()}`);
      try {
        // UB-15: Simulated error during async Unicode init does NOT poison cache; retry succeeds!
        const origSetTimeout = globalThis.setTimeout;
        let throwOnce = true;
        globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
          if (throwOnce) {
            throwOnce = false;
            throw new Error('simulated-timer-init-failure');
          }
          return origSetTimeout(...args);
        }) as typeof setTimeout;
        try {
          await expect(prefixMod.prepareCaseKeySearch(['éclair'])).rejects.toThrow('simulated-timer-init-failure');
        } finally {
          globalThis.setTimeout = origSetTimeout;
        }
        const recovered = await prefixMod.prepareCaseKeySearch(['éclair']);
        expect(recovered.prefixes).toContain('É');

        // UB-10: Large diverse non-ASCII batch (60 words across accented, Greek, Cyrillic, Hangul, SMP)
        const svc = previewMod.createImportDraftPreviewService(db);
        const nonAsciiBatch = [
          'éclair',
          ...Array.from({ length: 15 }, (_, i) => `école${i}`),
          ...Array.from({ length: 15 }, (_, i) => `ωμέγα${i}`),
          ...Array.from({ length: 15 }, (_, i) => `привет${i}`),
          ...Array.from({ length: 14 }, (_, i) => `한글${i}`),
        ];
        const batchRes = await svc.previewImportDraft('book-a', nonAsciiBatch, { expectedGeneration: 0 });
        expect(batchRes).toMatchObject({ validInputCount: 60, existingCount: 1, addableCount: 59 });

        // UB-18 & UB-19: Standalone fast abort + late abort after completion does not affect next tx
        const acDone = new AbortController();
        const doneRes = await svc.previewImportDraft('book-a', ['éclair'], { expectedGeneration: 0, signal: acDone.signal });
        expect(doneRes.existingCount).toBe(1);
        acDone.abort(); // Late abort after completion
        const afterLate = await svc.previewImportDraft('book-a', ['éclair'], { expectedGeneration: 0 });
        expect(afterLate.existingCount).toBe(1);

        // UB-16: Cold-start Backup v5 restore + generation conflict
        const cold16 = await loadColdPreviewModule();
        const svc16 = cold16.previewMod.createImportDraftPreviewService(db);
        const backupSvc = createBackupService(db);
        const exported = await backupSvc.exportBackup();
        const validated = await backupSvc.validateBackup(exported.text);
        const prep16 = await backupSvc.prepareRestore(validated, 0);
        const restoreRes16 = await backupSvc.restoreBackup(prep16, true);
        expect(restoreRes16.status).toBe('restored');
        await expect(
          svc16.previewImportDraft('book-a', ['éclair'], { expectedGeneration: 0 }),
        ).rejects.toSatisfy((e: unknown) => e instanceof cold16.dataGenMod.DataGenerationError && e.code === 'generation-changed');
        const g1Res = await svc16.previewImportDraft('book-a', ['éclair'], { expectedGeneration: 1 });
        expect(g1Res).toMatchObject({ generation: 1, existingCount: 1, addableCount: 0 });
      } finally {
        await db.delete();
      }
    }

    // UB-20: 5 repeated isolated cold-start cycles (alternating caught & uncaught), 0 unhandled rejections
    const unhandled: unknown[] = [];
    const onUnhandled = (r: unknown) => unhandled.push(r);
    process.on('unhandledRejection', onUnhandled);
    try {
      for (let cycle = 0; cycle < 5; cycle++) {
        const { previewMod, dataGenMod, dictDataMod } = await loadColdPreviewModule();
        const db = await createSeededDb(`ub20-c${cycle}-${Date.now()}`);
        try {
          const snap0 = await snapshotAll(db);
          const svc = previewMod.createImportDraftPreviewService(db);
          const catchAbort = cycle % 2 === 0;
          const work = dataGenMod.runDataWrite(db, 0, [db.wordbooks, ...dictDataMod.wordIdentityTables(db)], async () => {
            await db.wordbooks.put({ id: `pre-${cycle}`, name: 'Pre', createdAt: 2000 });
            const ac = new AbortController();
            queueMicrotask(() => ac.abort());
            try {
              await svc.previewImportDraft('book-a', ['éclair'], { expectedGeneration: 0, signal: ac.signal });
            } catch (e) {
              if (!catchAbort) throw e;
            }
            await db.wordbooks.put({ id: `post-${cycle}`, name: 'Post', createdAt: 3000 });
          });
          if (catchAbort) {
            await work;
            expect((await db.wordbooks.toArray()).map((b) => b.id).sort()).toEqual([
              'book-a',
              `post-${cycle}`,
              `pre-${cycle}`,
            ]);
          } else {
            await expect(work).rejects.toMatchObject({ name: 'AbortError' });
            expect(await snapshotAll(db)).toEqual(snap0);
          }
        } finally {
          await db.delete();
        }
      }
      // Deterministically flush Node macrotask/microtask rejection hooks after all db.delete() cycles finish
      await new Promise<void>((resolve) => setImmediate(resolve));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  }, 45_000);
});

describe('Section 九: Exception priority matrix (generation conflict & native IDB DataError preserved over late abort)', () => {
  let db: WordFlowDatabase;

  beforeEach(async () => {
    db = new WordFlowDatabase(`r3-exc-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    await db.wordbooks.put({ id: 'book-a', name: 'A', createdAt: 1000 });
  });

  afterEach(async () => {
    await db.delete();
  });

  it('preserves DataGenerationError (generation-changed & generation-unavailable) across all 8 standalone/nested × late-abort combinations', async () => {
    const svc = createImportDraftPreviewService(db);

    for (const missingGen of [false, true]) {
      if (missingGen) {
        await db.runtimeState.delete('generation');
      } else {
        await db.runtimeState.put({ id: 'generation', value: 0 });
      }
      const expectedCode = missingGen ? 'generation-unavailable' : 'generation-changed';

      for (const nested of [false, true]) {
        for (const abortInDictCallback of [false, true]) {
          const ac = new AbortController();
          const origGet = db.dictionaryImports.get.bind(db.dictionaryImports);
          if (abortInDictCallback) {
            db.dictionaryImports.get = (async (...args: Parameters<typeof origGet>) => {
              const res = await origGet(...args);
              ac.abort();
              return res;
            }) as typeof db.dictionaryImports.get;
          }
          try {
            const run = () =>
              svc.previewImportDraft('book-a', ['apple'], {
                expectedGeneration: 8,
                signal: ac.signal,
              });

            const promise = nested
              ? db.transaction('r', [db.runtimeState, db.wordbooks, ...wordIdentityTables(db)], run)
              : run();

            await expect(promise, `missingGen=${missingGen} nested=${nested} lateAbort=${abortInDictCallback}`).rejects.toSatisfy(
              (e: unknown) => e instanceof DataGenerationError && e.code === expectedCode,
            );
          } finally {
            db.dictionaryImports.get = origGet;
          }
        }
      }
    }
  });

  it('preserves concrete WordbookError(not-found) and native IDB DataError even when signal aborts in a subsequent callback/microtask', async () => {
    const svc = createImportDraftPreviewService(db);

    // 1. WordbookError('not-found') + late abort in dictionaryImports callback
    {
      const ac = new AbortController();
      const origGet = db.dictionaryImports.get.bind(db.dictionaryImports);
      db.dictionaryImports.get = (async (...args: Parameters<typeof origGet>) => {
        const res = await origGet(...args);
        ac.abort();
        return res;
      }) as typeof db.dictionaryImports.get;
      try {
        await expect(
          svc.previewImportDraft('missing-book', ['apple'], { expectedGeneration: 0, signal: ac.signal }),
        ).rejects.toSatisfy((e: unknown) => e instanceof WordbookError && e.code === 'wordbook-not-found');
      } finally {
        db.dictionaryImports.get = origGet;
      }
    }

    // 2. Native IDB DataError + microtask abort inside nested runDataWrite (actual.log case #10) -> DataError preserved AND outer writes commit when caught!
    {
      const origOpenKey = IDBIndex.prototype.openKeyCursor;
      let fired = false;
      const ac = new AbortController();
      IDBIndex.prototype.openKeyCursor = function (...args: Parameters<typeof origOpenKey>) {
        if (!fired) {
          fired = true;
          queueMicrotask(() => ac.abort());
          return origOpenKey.call(this, Number.NaN as unknown as IDBKeyRange);
        }
        return origOpenKey.apply(this, args);
      };
      let innerName = '';
      try {
        await runDataWrite(db, 0, [db.wordbooks, ...wordIdentityTables(db)], async () => {
          await db.wordbooks.put({ id: 'exc-pre', name: 'Pre', createdAt: 2000 });
          try {
            await svc.previewImportDraft('book-a', ['unmatched-dataerror'], { expectedGeneration: 0, signal: ac.signal });
          } catch (e: unknown) {
            innerName = (e as Error).name;
          }
          await db.wordbooks.put({ id: 'exc-post', name: 'Post', createdAt: 3000 });
        });
      } finally {
        IDBIndex.prototype.openKeyCursor = origOpenKey;
      }
      expect(innerName).toBe('DataError');
      expect((await db.wordbooks.toArray()).map((b) => b.id).sort()).toEqual(['book-a', 'exc-post', 'exc-pre']);
    }
  });
});

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WordFlowDatabase, userTableNames, type UserTableName } from '../db/database';
import { createWordId, normalizeWordForMatch } from '../lib/word-identity';
import type { DictionaryEntry, FsrsCardState, RecallReview, SpellingReview, WordId } from '../types';
import { createBackupService } from './backup';
import { DataGenerationError, runDataWrite } from './data-generation';
import { wordIdentityTables } from './dictionary-data';
import { createDictionaryService } from './dictionary';
import { createImportDraftPreviewService } from './import-draft-preview';
import {
  buildAsciiCaseTrie,
  buildHalfOpenWordIdKeyRange,
  buildMergedWordIdPrefixRanges,
  classifyNonAsciiKeys,
  computeStrictPrefixUpperBound,
  nextAsciiCasingInTrie,
  WORD_ID_PREFIX,
} from './import-draft-preview-helpers';
import { createWordImportService, WordImportError } from './word-import';
import { createWordbookService } from './wordbooks';

type FullSnapshot = {
  generation: { id: 'generation'; value: number } | undefined;
  dictionaryImports: unknown[];
  dictionary: unknown[];
  tables: Record<UserTableName, unknown[]>;
};

async function snapshotAll(db: WordFlowDatabase): Promise<FullSnapshot> {
  const [generation, dictionaryImports, dictionary, ...rows] = await Promise.all([
    db.runtimeState.get('generation'),
    db.dictionaryImports.toArray(),
    db.dictionary.toArray(),
    ...userTableNames.map((name) => db[name].toArray()),
  ]);
  const tables = Object.fromEntries(userTableNames.map((name, i) => [name, rows[i]])) as Record<
    UserTableName,
    unknown[]
  >;
  return { generation, dictionaryImports, dictionary, tables };
}

function makeDictEntry(version: string, word: string): DictionaryEntry & { version: string } {
  return {
    version,
    id: createWordId(word),
    word,
    normalizedWord: normalizeWordForMatch(word),
    phonetic: '',
    translation: `t:${word}`,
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
    sessionId: 'sess-r2-r',
    studyDate: '2026-04-01',
    reviewedAt,
    task: 'review',
    rating: 'Good',
  };
}

function makeSpellingReview(id: string, wordId: WordId, reviewedAt: number): SpellingReview {
  return {
    id,
    wordId,
    sessionId: 'sess-r2-s',
    studyDate: '2026-04-01',
    reviewedAt,
    rating: 'Good',
  };
}

/** Reference brute-force per-needle ASCII case successor (audited in verify.log against exhaustive sets). */
function referenceNextAsciiCasing(key: string, upperNeedle: string, lowerNeedle: string): string | null {
  const keyLen = key.length;
  const needleLen = lowerNeedle.length;
  const length = keyLen < needleLen ? keyLen : needleLen;
  let lastUpperPos = -1;
  for (let i = 0; i < length; i++) {
    const kc = key.charCodeAt(i);
    const uc = upperNeedle.charCodeAt(i);
    const lc = lowerNeedle.charCodeAt(i);
    if (kc === uc) {
      if (uc < lc) lastUpperPos = i;
      continue;
    }
    if (kc === lc) continue;
    if (kc < uc) return key.slice(0, i) + upperNeedle.slice(i);
    if (kc < lc) return key.slice(0, i) + lowerNeedle[i] + upperNeedle.slice(i + 1);
    if (lastUpperPos >= 0) {
      return key.slice(0, lastUpperPos) + lowerNeedle[lastUpperPos] + upperNeedle.slice(lastUpperPos + 1);
    }
    return null;
  }
  if (keyLen < needleLen) return key + upperNeedle.slice(keyLen);
  if (lastUpperPos >= 0) {
    return key.slice(0, lastUpperPos) + lowerNeedle[lastUpperPos] + upperNeedle.slice(lastUpperPos + 1);
  }
  return null;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('P2-NEW-1 & P2-NEW-2 pure algorithm helpers (ASCII case trie & half-open UTF-16 ranges)', () => {
  it('nextAsciiCasingInTrie matches brute-force oracle across 5,000+ randomized, prefix, punctuation, and non-ASCII queries', () => {
    const rand = mulberry32(20260412);
    const needleSets: string[][] = [
      ['a', 'aa', 'aaa', 'ab', 'abc', 'abcd', 'apple', 'applepie', 'apricot', 'z'],
      ['a-b', "a'b", 'a_b', 'a b', 'a[b]', 'a\\b', 'a^b', 'a`b', '0a', '9z', 'us', 'ram'],
      Array.from({ length: 120 }, (_, i) => `a${String.fromCharCode(97 + (i % 26))}${i % 7 === 0 ? '-' : ''}${i}`),
    ];

    for (const rawNeedles of needleSets) {
      const sorted = [...new Set(rawNeedles)].sort();
      const trie = buildAsciiCaseTrie(sorted);
      const lowers = sorted.map((w) => `${WORD_ID_PREFIX}${w}`);
      const uppers = sorted.map((w) => `${WORD_ID_PREFIX}${w.toUpperCase()}`);

      const oracle = (key: string): string | null => {
        let best: string | null = null;
        for (let i = 0; i < sorted.length; i++) {
          const cand = referenceNextAsciiCasing(key, uppers[i], lowers[i]);
          if (cand !== null && (best === null || cand < best)) best = cand;
        }
        return best;
      };

      // Walk the entire generated sequence from below minWordId
      let cur = 'word:v0:';
      let steps = 0;
      while (steps < 400) {
        const expected = oracle(cur);
        const actual = nextAsciiCasingInTrie(trie, cur);
        expect(actual).toBe(expected);
        if (actual === null) break;
        expect(actual > cur).toBe(true);
        cur = actual;
        steps++;
      }

      // Probe 1,500 random keys including non-ASCII chars, symbols, prefixes, and beyond-max strings
      const alphabet = 'ABabCDcdYZyz09-_ []\\^`~\u00e9\uFFFF';
      for (let q = 0; q < 1500; q++) {
        const len = 1 + Math.floor(rand() * 8);
        let suffix = '';
        for (let c = 0; c < len; c++) {
          suffix += alphabet[Math.floor(rand() * alphabet.length)];
        }
        const key = q % 20 === 0 ? suffix : `${WORD_ID_PREFIX}${suffix}`;
        expect(nextAsciiCasingInTrie(trie, key)).toBe(oracle(key));
      }
    }
  });

  it('computeStrictPrefixUpperBound & buildMergedWordIdPrefixRanges handle U+FFFF, U+FFFE, non-BMP, adjacent & unbounded ranges', () => {
    // U-1..U-6 direct bounds
    expect(computeStrictPrefixUpperBound('word:v1:AB')).toBe('word:v1:AC');
    expect('word:v1:AB\uFFFFZ' < 'word:v1:AC').toBe(true);
    expect('word:v1:AB\uFFFF\uFFFFZ' < 'word:v1:AC').toBe(true);
    expect(computeStrictPrefixUpperBound('word:v1:\uFFFF')).toBe('word:v1;');
    expect('word:v1:\uFFFFZ' < 'word:v1;').toBe(true);
    expect(computeStrictPrefixUpperBound('word:v1:\uFFFE')).toBe('word:v1:\uFFFF');
    expect(computeStrictPrefixUpperBound('\uFFFF')).toBeNull();
    expect(computeStrictPrefixUpperBound('\uFFFF\uFFFF')).toBeNull();

    // U-14: adjacent, contained, and overlapping intervals merge cleanly
    const merged = buildMergedWordIdPrefixRanges(['AA', 'AB', 'A', 'AC', '\uFFFE', '\uFFFF']);
    expect(merged).toEqual([
      { lower: 'word:v1:A', upper: 'word:v1:B' },
      { lower: 'word:v1:\uFFFE', upper: 'word:v1;' },
    ]);

    // U-7: non-BMP Emoji surrogate pair
    const emojiRanges = buildMergedWordIdPrefixRanges(['\uD83D\uDE00']);
    expect(emojiRanges).toEqual([{ lower: 'word:v1:\uD83D\uDE00', upper: 'word:v1:\uD83D\uDE01' }]);
    expect('word:v1:\uD83D\uDE00Z' >= emojiRanges[0].lower && 'word:v1:\uD83D\uDE00Z' < emojiRanges[0].upper!).toBe(true);

    // U-15: half-open key ranges work identically for plain & compound indexes (including unbounded null)
    const plainBound = buildHalfOpenWordIdKeyRange('word:v1:AB', 'word:v1:AC', false, -Infinity);
    expect(plainBound.lower).toBe('word:v1:AB');
    expect(plainBound.upper).toBe('word:v1:AC');
    expect(plainBound.lowerOpen).toBe(false);
    expect(plainBound.upperOpen).toBe(true);

    const compoundBound = buildHalfOpenWordIdKeyRange('word:v1:AB', 'word:v1:AC', true, -Infinity);
    expect(compoundBound.lower).toEqual(['word:v1:AB', -Infinity]);
    expect(compoundBound.upper).toEqual(['word:v1:AC', -Infinity]);
    expect(compoundBound.lowerOpen).toBe(false);
    expect(compoundBound.upperOpen).toBe(true);

    const unbounded = buildHalfOpenWordIdKeyRange('word:v1:\uFFFF', null, true, -Infinity);
    expect(unbounded.lower).toEqual(['word:v1:\uFFFF', -Infinity]);
    expect(unbounded.upper).toBeUndefined();
    expect(unbounded.lowerOpen).toBe(false);

    // classifyNonAsciiKeys keeps >=2 ASCII prefix before non-combining U+FFFF as tight prefix
    const classified = classifyNonAsciiKeys(['ab\uffffz', 'a\uffffz', '\uffffz', 'caf\u00e9']);
    expect(classified.tightPrefixes).toEqual(expect.arrayContaining(['AB', 'Ab', 'aB', 'ab', 'CAF', 'caf']));
    expect(classified.generalKeys).toEqual(['a\uffffz', '\uffffz']);
  });
});

describe('P2-NEW-2 Unicode prefix completeness & official importWords parity (U-1..U-15)', () => {
  let dbA: WordFlowDatabase;
  let dbB: WordFlowDatabase;
  let seq = 0;

  beforeEach(() => {
    seq++;
    dbA = new WordFlowDatabase(`unicode-a-${seq}-${Date.now()}`);
    dbB = new WordFlowDatabase(`unicode-b-${seq}-${Date.now()}`);
  });

  afterEach(async () => {
    await Promise.all([dbA.delete(), dbB.delete()]);
  });

  async function seedTwin(fn: (db: WordFlowDatabase) => Promise<void>) {
    await Promise.all([fn(dbA), fn(dbB)]);
  }

  async function assertParity(
    bookId: string,
    spellings: readonly string[],
    options?: { selections?: ReadonlyMap<string, WordId>; expectedOfficialIds?: WordId[] },
  ) {
    const previewSvc = createImportDraftPreviewService(dbA);
    const importSvc = createWordImportService(dbB);
    const beforeA = await snapshotAll(dbA);
    const beforeMembersB = new Set(
      (
        await dbB.wordbookMembers
          .where('[wordbookId+wordId]')
          .between([bookId, ''], [bookId, '\uffff\uffff'])
          .primaryKeys()
      ).map(([, id]) => id),
    );

    const preview = await previewSvc.previewImportDraft(bookId, spellings, {
      expectedGeneration: 0,
      selections: options?.selections,
    });
    const official = await importSvc.importWords(bookId, spellings, { selections: options?.selections }, 0);

    const resolvedItems = official.items.filter(
      (item): item is Exclude<typeof item, { status: 'ambiguous' }> => item.status !== 'ambiguous',
    );
    const resolvedUniqueB = new Set(resolvedItems.map((i) => i.wordId));
    const existingCountB = [...resolvedUniqueB].filter((id) => beforeMembersB.has(id)).length;
    const ambUniqueB = new Set(official.items.filter((i) => i.status === 'ambiguous').map((i) => i.input)).size;

    expect(preview.validInputCount).toBe(official.counts.total);
    expect(preview.uniqueTargetCount).toBe(resolvedUniqueB.size);
    expect(preview.addableCount).toBe(official.counts.added);
    expect(preview.matchedAddableCount).toBe(official.counts.matched);
    expect(preview.unmatchedAddableCount).toBe(official.counts.unmatched);
    expect(preview.existingCount).toBe(existingCountB);
    expect(preview.duplicateInputCount).toBe(official.counts.duplicate);
    expect(preview.ambiguousInputCount).toBe(official.counts.ambiguous);
    expect(preview.ambiguousUniqueCount).toBe(ambUniqueB);

    if (options?.expectedOfficialIds) {
      expect([...resolvedUniqueB].sort()).toEqual([...options.expectedOfficialIds].sort());
    }

    // DB-A must have strictly zero writes across all 16 stores
    expect(await snapshotAll(dbA)).toEqual(beforeA);
    return { preview, official };
  }

  it('U-1..U-6: original AB\\uFFFFZ counterexample, Backup v5 validity, repeated/trailing/leading U+FFFF & U+FFFE boundary', async () => {
    await seedTwin(async (db) => {
      await db.dictionaryImports.put({ id: 'builtin', activeVersion: 'v1', pending: null });
      await db.wordbooks.put({ id: 'book-a', name: 'A', createdAt: 1000 });
      // Seed AB\uFFFFZ directly as wordbookMember (no customWord/dict — exact Astra U-1 fixture!)
      await db.wordbookMembers.bulkPut([
        { wordbookId: 'book-a', wordId: createWordId('AB\uFFFFZ'), position: 0 },
        { wordbookId: 'book-a', wordId: createWordId('ABC\uFFFFZ'), position: 1 },
        { wordbookId: 'book-a', wordId: createWordId('AB\uFFFF\uFFFF\uFFFFZ'), position: 2 },
        { wordbookId: 'book-a', wordId: createWordId('AB\uFFFF'), position: 3 },
        { wordbookId: 'book-a', wordId: createWordId('AB\uFFFFZ\uFFFF'), position: 4 },
        { wordbookId: 'book-a', wordId: createWordId('AB\uFFFEZ'), position: 5 },
      ]);
      // Leading U+FFFF & U+FFFE stored in customWords (how official importWords persists them)
      await db.customWords.bulkPut([
        { id: createWordId('\uFFFFZ'), word: '\uFFFFZ', normalizedWord: normalizeWordForMatch('\uFFFFZ'), translation: 'u5' },
        { id: createWordId('\uFFFEZ'), word: '\uFFFEZ', normalizedWord: normalizeWordForMatch('\uFFFEZ'), translation: 'u6' },
      ]);
      await db.wordbookMembers.bulkPut([
        { wordbookId: 'book-a', wordId: createWordId('\uFFFFZ'), position: 6 },
        { wordbookId: 'book-a', wordId: createWordId('\uFFFEZ'), position: 7 },
      ]);
    });

    // Verify fixture passes Backup v5 export + validation!
    const backup = createBackupService(dbA);
    const exported = await backup.exportBackup();
    const validated = await backup.validateBackup(exported.text);
    expect(validated.preview.formatVersion).toBe(5);
    expect(validated.preview.counts.wordbookMembers).toBe(8);

    // U-1: AB\uFFFFZ vs ab\uFFFFz -> existing 1, addable 0, resolved ID = word:v1:AB\uFFFFZ
    const u1 = await assertParity('book-a', ['ab\uFFFFz'], {
      expectedOfficialIds: [createWordId('AB\uFFFFZ')],
    });
    expect(u1.preview).toMatchObject({ existingCount: 1, addableCount: 0, duplicateInputCount: 1 });

    // U-2, U-3, U-4, U-5, U-6 together
    const u2to6 = await assertParity(
      'book-a',
      ['abc\uFFFFz', 'ab\uFFFF\uFFFF\uFFFFz', 'ab\uFFFF', 'ab\uFFFFz\uFFFF', 'ab\uFFFEz', '\uFFFFz', '\uFFFEz'],
      {
        expectedOfficialIds: [
          createWordId('ABC\uFFFFZ'),
          createWordId('AB\uFFFF\uFFFF\uFFFFZ'),
          createWordId('AB\uFFFF'),
          createWordId('AB\uFFFFZ\uFFFF'),
          createWordId('AB\uFFFEZ'),
          createWordId('\uFFFFZ'),
          createWordId('\uFFFEZ'),
        ],
      },
    );
    expect(u2to6.preview).toMatchObject({ existingCount: 7, addableCount: 0, duplicateInputCount: 7 });
  });

  it('U-7..U-15: non-BMP Emoji, accented/combining/normalization, ambiguity, review-only/deleted-member history, custom+dict, overlapping ranges, plain vs compound index parity', async () => {
    await seedTwin(async (db) => {
      await db.dictionaryImports.put({ id: 'builtin', activeVersion: 'v1', pending: null });
      await db.dictionary.bulkPut([
        makeDictEntry('v1', 'café'),
        makeDictEntry('v1', 'Straße'),
      ]);
      await db.customWords.bulkPut([
        { id: createWordId('NAÏVE'), word: 'NAÏVE', normalizedWord: normalizeWordForMatch('NAÏVE'), translation: 'n' },
        { id: createWordId('AB😀Z'), word: 'AB😀Z', normalizedWord: normalizeWordForMatch('AB😀Z'), translation: 'e' },
      ]);
      await db.wordbooks.bulkPut([
        { id: 'book-a', name: 'A', createdAt: 1000 },
        { id: 'book-other', name: 'Other', createdAt: 2000 },
      ]);
      // U-10: two case candidates for ab\uFFFFz across sources -> ambiguous!
      await db.wordbookMembers.bulkPut([
        { wordbookId: 'book-a', wordId: createWordId('AB😀Z'), position: 0 },
        { wordbookId: 'book-other', wordId: createWordId('Amb\uFFFFA'), position: 0 },
        { wordbookId: 'book-other', wordId: createWordId('AMB\uFFFFa'), position: 1 },
        // U-14: adjacent/overlapping prefixes AA/AB/AC
        { wordbookId: 'book-a', wordId: createWordId('AA\uFFFFX'), position: 1 },
        { wordbookId: 'book-a', wordId: createWordId('AC\uFFFFX'), position: 2 },
        // U-7: leading Emoji
        { wordbookId: 'book-a', wordId: createWordId('😀ABC'), position: 3 },
      ]);
      // U-11 & U-12 & U-15: review-history-only & deleted-member Unicode identities on compound [wordId+reviewedAt] index
      // Plus 30 dense ABé0..29 entries to also exercise adaptive non-ASCII batching!
      const rRows: RecallReview[] = [
        makeRecallReview('ur-1', createWordId('Hist\uFFFFOnly'), 1_700_000_001_000),
        makeRecallReview('ur-2', createWordId('DelMem\uFFFF\uFFFFK'), 1_700_000_002_000),
        makeRecallReview('ur-3', createWordId('ÉCLAIR'), 1_700_000_003_000),
        ...Array.from({ length: 30 }, (_, i) => makeRecallReview(`ur-d-${i}`, createWordId(`ABé${i}`), 1_700_000_010_000 + i * 1000)),
      ];
      const sRows: SpellingReview[] = [
        makeSpellingReview('us-1', createWordId('Spell\uFFFFOnly'), 1_700_000_004_000),
        makeSpellingReview('us-2', createWordId('AB\uFFFEHist'), 1_700_000_005_000),
      ];
      await db.recallReviews.bulkPut(rRows);
      await db.spellingReviews.bulkPut(sRows);
      // Plain-index equivalents on wordNotes / recallCards / spellingCards (U-15)
      await db.wordNotes.put({ wordId: createWordId('Note\uFFFFOnly'), text: 'n', examples: [], updatedAt: 1000 });
      await db.recallCards.put({
        wordId: createWordId('Card\uFFFFOnly'),
        firstLearnedAt: 1000,
        learningCount: 1,
        reviewCount: 1,
        fsrs: makeFsrsState(),
      });
    });

    // Combined U-7..U-15 parity check
    const inputs = [
      'ab😀z',             // U-7 existing in A
      '😀abc',             // U-7 leading emoji existing in A
      'Cafe\u0301',        // U-9 NFD -> matches dict café (matchedAddable)
      'straße',            // U-9/U-13 matches dict Straße (matchedAddable)
      'naïve',             // U-8/U-13 matches custom NAÏVE (unmatchedAddable)
      'amb\uFFFFa',        // U-10 ambiguous (Amb\uFFFFA vs AMB\uFFFFa)
      'hist\uFFFFonly',    // U-11 recallReviews-only
      'delmem\uFFFF\uFFFFk', // U-12 deleted member retained in history
      'éclair',            // U-8/U-11 leading non-ASCII in recallReviews
      'spell\uFFFFonly',   // U-11 spellingReviews-only
      'ab\uFFFEhist',      // U-6/U-11 U+FFFE in spellingReviews
      'note\uFFFFonly',    // U-15 plain PK index wordNotes
      'card\uFFFFonly',    // U-15 plain PK index recallCards
      'aa\uFFFFx',         // U-14 existing in A
      'ac\uFFFFx',         // U-14 existing in A
      'abé15',             // U-8 dense non-ASCII prefix triggering adaptive batching!
    ];

    const res = await assertParity('book-a', inputs, {
      expectedOfficialIds: [
        createWordId('AB😀Z'),
        createWordId('😀ABC'),
        createWordId('café'),
        createWordId('Straße'),
        createWordId('NAÏVE'),
        createWordId('Hist\uFFFFOnly'),
        createWordId('DelMem\uFFFF\uFFFFK'),
        createWordId('ÉCLAIR'),
        createWordId('Spell\uFFFFOnly'),
        createWordId('AB\uFFFEHist'),
        createWordId('Note\uFFFFOnly'),
        createWordId('Card\uFFFFOnly'),
        createWordId('AA\uFFFFX'),
        createWordId('AC\uFFFFX'),
        createWordId('ABé15'),
      ],
    });
    expect(res.preview).toMatchObject({
      validInputCount: 16,
      ambiguousInputCount: 1,
      ambiguousUniqueCount: 1,
      existingCount: 4,
      addableCount: 11,
      matchedAddableCount: 2,
      unmatchedAddableCount: 9,
    });

    // U-10 with explicit selection resolves cleanly on both DB-A and DB-B
    await dbB.wordbookMembers.bulkDelete(
      [
        'café', 'Straße', 'NAÏVE', 'Hist\uFFFFOnly', 'DelMem\uFFFF\uFFFFK', 'ÉCLAIR',
        'Spell\uFFFFOnly', 'AB\uFFFEHist', 'Note\uFFFFOnly', 'Card\uFFFFOnly', 'ABé15',
      ].map((w) => ['book-a', createWordId(w)] as [string, WordId]),
    );
    const resolvedSel = await assertParity('book-a', ['amb\uFFFFa'], {
      selections: new Map([['amb\uFFFFa', createWordId('Amb\uFFFFA')]]),
      expectedOfficialIds: [createWordId('Amb\uFFFFA')],
    });
    expect(resolvedSel.preview).toMatchObject({ addableCount: 1, ambiguousInputCount: 0 });
  });
});

describe('P2-NEW-3 transaction ownership & nested cancel safety (TX-1..TX-20)', () => {
  let db: WordFlowDatabase;
  let dbPeer: WordFlowDatabase;
  let seq = 0;

  beforeEach(() => {
    seq++;
    const name = `tx-ownership-${seq}-${Date.now()}`;
    db = new WordFlowDatabase(name);
    dbPeer = new WordFlowDatabase(name);
  });

  afterEach(async () => {
    dbPeer.close();
    await db.delete();
  });

  async function seedBase(historyRows = 400) {
    await db.dictionaryImports.put({ id: 'builtin', activeVersion: 'v1', pending: null });
    await db.dictionary.bulkPut([makeDictEntry('v1', 'apple'), makeDictEntry('v1', 'banana')]);
    await db.wordbooks.bulkPut([
      { id: 'book-a', name: 'A', createdAt: 1000 },
      { id: 'book-b', name: 'B', createdAt: 2000 },
    ]);
    await db.wordbookMembers.put({ wordbookId: 'book-a', wordId: createWordId('apple'), position: 0 });
    const rRows: RecallReview[] = [];
    const sRows: SpellingReview[] = [];
    for (let i = 0; i < historyRows; i++) {
      const ch = String.fromCharCode(97 + (i % 26));
      const wid = createWordId(`${ch}txhist${String(i).padStart(4, '0')}`);
      rRows.push(makeRecallReview(`txr-${i}`, wid, 1_700_000_000_000 + i * 1000));
      sRows.push(makeSpellingReview(`txs-${i}`, wid, 1_700_000_000_500 + i * 1000));
    }
    await db.recallReviews.bulkPut(rRows);
    await db.spellingReviews.bulkPut(sRows);
  }

  function buildInputs(count = 260, tag = 'u') {
    return Array.from({ length: count }, (_, i) => `${String.fromCharCode(97 + (i % 26))}-${tag}-${i}`);
  }

  function hookReviewKeys(onKey: (n: number) => void) {
    const orig = IDBIndex.prototype.openKeyCursor;
    let count = 0;
    IDBIndex.prototype.openKeyCursor = function (...args: Parameters<IDBIndex['openKeyCursor']>) {
      const req = orig.apply(this, args);
      const name = this.objectStore?.name;
      if (name === db.recallReviews.name || name === db.spellingReviews.name) {
        req.addEventListener('success', () => {
          if (req.result) {
            count++;
            onKey(count);
          }
        });
      }
      return req;
    };
    return {
      getCount: () => count,
      restore: () => { IDBIndex.prototype.openKeyCursor = orig; },
    };
  }

  it('TX-1..TX-5 & TX-18: standalone normal, pre-aborted, 1st-key, mid-scan, near-completion, and post-complete abort', async () => {
    await seedBase(400);
    const svc = createImportDraftPreviewService(db);
    const before = await snapshotAll(db);
    const inputs = buildInputs(260, 'standalone');

    // TX-1: normal standalone completion
    const ok = await svc.previewImportDraft('book-a', ['apple', 'freshword'], { expectedGeneration: 0 });
    expect(ok).toMatchObject({ existingCount: 1, addableCount: 1 });
    expect(await snapshotAll(db)).toEqual(before);

    // TX-2: pre-aborted -> 0 transactions opened
    const origTx = IDBDatabase.prototype.transaction;
    let txOpened = 0;
    IDBDatabase.prototype.transaction = function (...args: Parameters<IDBDatabase['transaction']>) {
      txOpened++;
      return origTx.apply(this, args);
    };
    const preCtrl = new AbortController();
    preCtrl.abort();
    await expect(svc.previewImportDraft('book-a', inputs, { signal: preCtrl.signal })).rejects.toMatchObject({ name: 'AbortError' });
    IDBDatabase.prototype.transaction = origTx;
    expect(txOpened).toBe(0);

    // TX-3: standalone 1st-key abort -> native tx abort + minimal post-cancel keys
    const ctrl3 = new AbortController();
    const h3 = hookReviewKeys((n) => { if (n === 1) ctrl3.abort(); });
    await expect(svc.previewImportDraft('book-a', inputs, { signal: ctrl3.signal })).rejects.toMatchObject({ name: 'AbortError' });
    h3.restore();
    expect(h3.getCount()).toBeLessThanOrEqual(3);

    // TX-4: standalone mid-scan abort (5th key)
    const ctrl4 = new AbortController();
    const h4 = hookReviewKeys((n) => { if (n === 5) ctrl4.abort(); });
    await expect(svc.previewImportDraft('book-a', inputs, { signal: ctrl4.signal })).rejects.toMatchObject({ name: 'AbortError' });
    h4.restore();
    expect(h4.getCount()).toBeGreaterThanOrEqual(5);
    expect(h4.getCount()).toBeLessThanOrEqual(8);

    // TX-5: abort near completion (on target wordbookMembers lookup)
    const ctrl5 = new AbortController();
    const origGetAll = IDBObjectStore.prototype.getAllKeys;
    IDBObjectStore.prototype.getAllKeys = function (...args: Parameters<IDBObjectStore['getAllKeys']>) {
      const req = origGetAll.apply(this, args);
      if (this.name === db.wordbookMembers.name && !ctrl5.signal.aborted) {
        ctrl5.abort();
      }
      return req;
    };
    await expect(svc.previewImportDraft('book-a', ['apple', ...buildInputs(40, 'm5')], { signal: ctrl5.signal })).rejects.toMatchObject({ name: 'AbortError' });
    IDBObjectStore.prototype.getAllKeys = origGetAll;

    // TX-18: aborting AFTER completion does not affect subsequent transactions
    const ctrl18 = new AbortController();
    const done18 = await svc.previewImportDraft('book-a', ['apple'], { signal: ctrl18.signal });
    expect(done18.existingCount).toBe(1);
    ctrl18.abort();
    const after18 = await svc.previewImportDraft('book-a', ['apple', 'banana']);
    expect(after18).toMatchObject({ existingCount: 1, addableCount: 1 });
    expect(await snapshotAll(db)).toEqual(before);
  });

  it('TX-6..TX-12: nested preview inside compatible outer write/read transaction never aborts caller tx when caught, and preserves full rollback on throw', async () => {
    await seedBase(400);
    const svc = createImportDraftPreviewService(db);
    const inputs = buildInputs(260, 'nested');

    const fullTables = [
      db.runtimeState,
      db.wordbooks,
      db.dictionaryImports,
      db.dictionary,
      db.customWords,
      db.wordbookMembers,
      db.wordNotes,
      db.recallCards,
      db.spellingCards,
      db.recallReviews,
      db.spellingReviews,
      db.learningSessions,
    ];

    // TX-6: normal nested preview inside runDataWrite -> both preview and outer write succeed!
    const tx6Res = await runDataWrite(db, 0, fullTables, async () => {
      await db.wordbooks.update('book-b', { name: 'TX6-Committed' });
      return svc.previewImportDraft('book-a', ['apple', 'tx6new'], { expectedGeneration: 0 });
    });
    expect(tx6Res).toMatchObject({ existingCount: 1, addableCount: 1 });
    expect((await db.wordbooks.get('book-b'))?.name).toBe('TX6-Committed');

    // TX-7: outer runDataWrite writes -> nested preview aborted at 1st key & caught -> outer write MUST commit!
    const ctrl7 = new AbortController();
    let innerErr7: string | null = null;
    const h7 = hookReviewKeys((n) => { if (n === 1 && !ctrl7.signal.aborted) ctrl7.abort(); });
    await runDataWrite(db, 0, fullTables, async () => {
      await db.wordbooks.update('book-b', { name: 'TX7-Survives-FirstKey-Cancel' });
      try {
        await svc.previewImportDraft('book-a', inputs, { expectedGeneration: 0, signal: ctrl7.signal });
      } catch (err) {
        innerErr7 = (err as Error).name;
      }
    });
    h7.restore();
    expect(innerErr7).toBe('AbortError');
    expect((await db.wordbooks.get('book-b'))?.name).toBe('TX7-Survives-FirstKey-Cancel');
    expect(h7.getCount()).toBeLessThanOrEqual(4);

    // TX-8 & TX-9: mid-scan nested abort caught -> caller performs ADDITIONAL writes -> ALL commit cleanly!
    const ctrl8 = new AbortController();
    let innerErr8: string | null = null;
    const h8 = hookReviewKeys((n) => { if (n === 4 && !ctrl8.signal.aborted) ctrl8.abort(); });
    await runDataWrite(db, 0, fullTables, async () => {
      await db.wordbooks.update('book-b', { name: 'TX8-Before-Cancel' });
      try {
        await svc.previewImportDraft('book-a', inputs, { expectedGeneration: 0, signal: ctrl8.signal });
      } catch (err) {
        innerErr8 = (err as Error).name;
      }
      // TX-9: continue writing AFTER catching nested abort (proves zero PrematureCommitError!)
      await db.wordbooks.update('book-b', { name: 'TX9-Continued-After-Cancel' });
      await db.wordNotes.put({ wordId: createWordId('apple'), text: 'tx9-note', examples: [], updatedAt: 9999 });
    });
    h8.restore();
    expect(innerErr8).toBe('AbortError');
    expect((await db.wordbooks.get('book-b'))?.name).toBe('TX9-Continued-After-Cancel');
    expect((await db.wordNotes.get(createWordId('apple')))?.text).toBe('tx9-note');

    // TX-10a: outer throws its own error after catching nested cancel -> FULL rollback!
    const snapBefore10 = await snapshotAll(db);
    const ctrl10 = new AbortController();
    const h10 = hookReviewKeys((n) => { if (n === 1 && !ctrl10.signal.aborted) ctrl10.abort(); });
    await expect(
      runDataWrite(db, 0, fullTables, async () => {
        await db.wordbooks.update('book-b', { name: 'TX10-Should-Rollback' });
        try {
          await svc.previewImportDraft('book-a', inputs, { expectedGeneration: 0, signal: ctrl10.signal });
        } catch {
          // caught, then outer explicitly fails
        }
        throw new Error('outer-intentional-rollback');
      }),
    ).rejects.toThrow('outer-intentional-rollback');
    h10.restore();
    expect(await snapshotAll(db)).toEqual(snapBefore10);

    // TX-10b: outer does NOT catch nested AbortError -> outer rejects & rolls back completely!
    const ctrl10b = new AbortController();
    const h10b = hookReviewKeys((n) => { if (n === 1 && !ctrl10b.signal.aborted) ctrl10b.abort(); });
    await expect(
      runDataWrite(db, 0, fullTables, async () => {
        await db.wordbooks.update('book-b', { name: 'TX10b-Uncaught-Rollback' });
        await svc.previewImportDraft('book-a', inputs, { expectedGeneration: 0, signal: ctrl10b.signal });
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    h10b.restore();
    expect(await snapshotAll(db)).toEqual(snapBefore10);

    // TX-11: outer readonly transaction + nested cancel caught -> outer readonly reads continue cleanly!
    const ctrl11 = new AbortController();
    const h11 = hookReviewKeys((n) => { if (n === 1 && !ctrl11.signal.aborted) ctrl11.abort(); });
    const outerReadName = await db.transaction('r', fullTables, async () => {
      try {
        await svc.previewImportDraft('book-a', inputs, { expectedGeneration: 0, signal: ctrl11.signal });
      } catch (err) {
        expect((err as Error).name).toBe('AbortError');
      }
      return (await db.wordbooks.get('book-b'))?.name;
    });
    h11.restore();
    expect(outerReadName).toBe('TX9-Continued-After-Cancel');

    // TX-12: outer tx aborted externally interleaved with inner preview cancel -> full rollback!
    const ctrl12 = new AbortController();
    await expect(
      db.transaction('rw', fullTables, async (outerTx) => {
        await db.wordbooks.update('book-b', { name: 'TX12-Interleaved-Abort' });
        const p = svc.previewImportDraft('book-a', inputs, { expectedGeneration: 0, signal: ctrl12.signal });
        ctrl12.abort();
        outerTx.abort();
        await p.catch(() => {});
      }),
    ).rejects.toBeDefined();
    expect(await snapshotAll(db)).toEqual(snapBefore10);
  });

  it('TX-13..TX-17, TX-19, TX-20: peer writes, multi-preview isolation, real IDB error, generation precedence, 30x leak check & incompatible outer tx', async () => {
    await seedBase(300);
    const svc = createImportDraftPreviewService(db);
    const peerBooks = createWordbookService(dbPeer);
    const peerDict = createDictionaryService(dbPeer);
    const inputs = buildInputs(200, 'tx13');

    // TX-13 & TX-14: concurrent peer rename & note save during standalone preview
    const [pRes, , ] = await Promise.all([
      svc.previewImportDraft('book-a', inputs, { expectedGeneration: 0 }),
      peerBooks.renameWordbook('book-b', 'TX13-PeerRename', 0),
      peerDict.saveWordNote(createWordId('apple'), { text: 'TX14-PeerNote', examples: [] }, 0, null),
    ]);
    expect(pRes).toMatchObject({ validInputCount: 200, addableCount: 200 });
    expect((await db.wordbooks.get('book-b'))?.name).toBe('TX13-PeerRename');
    expect((await db.wordNotes.get(createWordId('apple')))?.text).toBe('TX14-PeerNote');

    // TX-15: two concurrent standalone previews; aborting ONLY #1 leaves #2 intact!
    const c1 = new AbortController();
    const c2 = new AbortController();
    const p1 = svc.previewImportDraft('book-a', buildInputs(260, 'p1'), { expectedGeneration: 0, signal: c1.signal });
    const p2 = svc.previewImportDraft('book-a', ['apple', 'tx15keep'], { expectedGeneration: 0, signal: c2.signal });
    c1.abort();
    await expect(p1).rejects.toMatchObject({ name: 'AbortError' });
    await expect(p2).resolves.toMatchObject({ existingCount: 1, addableCount: 1 });

    // TX-16: real native IndexedDB DataError MUST NOT be disguised as AbortError (both without abort and with late microtask abort)
    const origOpenKey = IDBIndex.prototype.openKeyCursor;
    let injectNativeDataError = true;
    IDBIndex.prototype.openKeyCursor = function (...args: Parameters<typeof origOpenKey>) {
      if (injectNativeDataError) {
        injectNativeDataError = false;
        return origOpenKey.call(this, Number.NaN as unknown as IDBKeyRange);
      }
      return origOpenKey.apply(this, args);
    };
    try {
      const c16 = new AbortController();
      await expect(
        svc.previewImportDraft('book-a', ['tx16errword'], { expectedGeneration: 0, signal: c16.signal }),
      ).rejects.toSatisfy((e: unknown) => e instanceof Error && e.name === 'DataError');

      // First-index native DataError followed by late microtask abort keeps DataError (never masked as AbortError)
      const c16Late = new AbortController();
      injectNativeDataError = true;
      IDBIndex.prototype.openKeyCursor = function (...args: Parameters<typeof origOpenKey>) {
        if (injectNativeDataError) {
          injectNativeDataError = false;
          queueMicrotask(() => c16Late.abort());
          return origOpenKey.call(this, Number.NaN as unknown as IDBKeyRange);
        }
        return origOpenKey.apply(this, args);
      };
      await expect(
        svc.previewImportDraft('book-a', ['tx16errword2'], { expectedGeneration: 0, signal: c16Late.signal }),
      ).rejects.toSatisfy((e: unknown) => e instanceof Error && e.name === 'DataError');

      // 8D3-P3-1 Case 1: later parallel recallReviews.[wordId+reviewedAt] DataError + microtask abort MUST keep DataError
      const c16Recall = new AbortController();
      let injectedRecall = false;
      IDBIndex.prototype.openKeyCursor = function (...args: Parameters<typeof origOpenKey>) {
        if (!injectedRecall && this.name === '[wordId+reviewedAt]' && this.objectStore.name.includes('recallReviews')) {
          injectedRecall = true;
          queueMicrotask(() => c16Recall.abort());
          return origOpenKey.call(this, Number.NaN as unknown as IDBKeyRange);
        }
        return origOpenKey.apply(this, args);
      };
      await expect(
        svc.previewImportDraft('book-a', ['tx16recallerr'], { expectedGeneration: 0, signal: c16Recall.signal }),
      ).rejects.toSatisfy((e: unknown) => e instanceof Error && e.name === 'DataError');
      expect(injectedRecall).toBe(true);

      // 8D3-P3-1 Case 3: earlier dictionary scanner queues microtask abort BEFORE later spellingReviews throws DataError -> MUST keep DataError
      const c16Spelling = new AbortController();
      let hitDict = false;
      let hitSpelling = false;
      IDBIndex.prototype.openKeyCursor = function (...args: Parameters<typeof origOpenKey>) {
        if (!hitDict && this.name === '[version+normalizedWord]') {
          hitDict = true;
          queueMicrotask(() => c16Spelling.abort());
          return origOpenKey.apply(this, args);
        }
        if (!hitSpelling && this.name === '[wordId+reviewedAt]' && this.objectStore.name.includes('spellingReviews')) {
          hitSpelling = true;
          return origOpenKey.call(this, Number.NaN as unknown as IDBKeyRange);
        }
        return origOpenKey.apply(this, args);
      };
      await expect(
        svc.previewImportDraft('book-a', ['tx16spellerr'], { expectedGeneration: 0, signal: c16Spelling.signal }),
      ).rejects.toSatisfy((e: unknown) => e instanceof Error && e.name === 'DataError');
      expect(hitDict).toBe(true);
      expect(hitSpelling).toBe(true);

      // Abort BEFORE TransactionInactiveError -> MUST normalize to AbortError (not leak TransactionInactiveError)
      const c16TxInactive = new AbortController();
      let injectedInactive = false;
      IDBIndex.prototype.openKeyCursor = function (...args: Parameters<typeof origOpenKey>) {
        if (!injectedInactive && this.name === '[wordId+reviewedAt]') {
          injectedInactive = true;
          c16TxInactive.abort();
          throw new DOMException('Transaction is inactive', 'TransactionInactiveError');
        }
        return origOpenKey.apply(this, args);
      };
      await expect(
        svc.previewImportDraft('book-a', ['tx16inactive'], { expectedGeneration: 0, signal: c16TxInactive.signal }),
      ).rejects.toSatisfy((e: unknown) => e instanceof Error && e.name === 'AbortError');
      expect(injectedInactive).toBe(true);

      // Nested caller catches DataError -> outer write commits cleanly; uncaught DataError -> outer write rolls back completely
      const snapNested = await snapshotAll(db);
      let injectNestedCaught = true;
      IDBIndex.prototype.openKeyCursor = function (...args: Parameters<typeof origOpenKey>) {
        if (injectNestedCaught && this.name === '[wordId+reviewedAt]' && this.objectStore.name.includes('spellingReviews')) {
          injectNestedCaught = false;
          return origOpenKey.call(this, Number.NaN as unknown as IDBKeyRange);
        }
        return origOpenKey.apply(this, args);
      };
      await runDataWrite(db, 0, [db.wordbooks, ...wordIdentityTables(db)], async () => {
        await db.wordbooks.put({ id: 'tx16-caught-ok', name: 'CaughtOK', createdAt: 5000 });
        await expect(
          svc.previewImportDraft('book-a', ['tx16nested1'], { expectedGeneration: 0 }),
        ).rejects.toSatisfy((e: unknown) => e instanceof Error && e.name === 'DataError');
      });
      expect((await db.wordbooks.get('tx16-caught-ok'))?.name).toBe('CaughtOK');
      await db.wordbooks.delete('tx16-caught-ok');
      expect(await snapshotAll(db)).toEqual(snapNested);

      let injectNestedUncaught = true;
      IDBIndex.prototype.openKeyCursor = function (...args: Parameters<typeof origOpenKey>) {
        if (injectNestedUncaught && this.name === '[wordId+reviewedAt]' && this.objectStore.name.includes('recallReviews')) {
          injectNestedUncaught = false;
          return origOpenKey.call(this, Number.NaN as unknown as IDBKeyRange);
        }
        return origOpenKey.apply(this, args);
      };
      await expect(
        runDataWrite(db, 0, [db.wordbooks, ...wordIdentityTables(db)], async () => {
          await db.wordbooks.put({ id: 'tx16-uncaught-rollback', name: 'RollbackMe', createdAt: 5001 });
          await svc.previewImportDraft('book-a', ['tx16nested2'], { expectedGeneration: 0 });
        }),
      ).rejects.toSatisfy((e: unknown) => e instanceof Error && e.name === 'DataError');
      expect(await snapshotAll(db)).toEqual(snapNested);
    } finally {
      IDBIndex.prototype.openKeyCursor = origOpenKey;
    }

    // TX-17: generation-changed & generation-unavailable precedence (standalone & nested, both without abort and with real late abort)
    for (const withLateAbort of [false, true]) {
      const origDictGet = db.dictionaryImports.get.bind(db.dictionaryImports);
      const makeSignal = () => {
        const ac = new AbortController();
        if (withLateAbort) {
          db.dictionaryImports.get = (async (...args: Parameters<typeof origDictGet>) => {
            const res = await origDictGet(...args);
            ac.abort();
            return res;
          }) as typeof db.dictionaryImports.get;
        }
        return ac.signal;
      };
      try {
        await expect(
          svc.previewImportDraft('book-a', ['apple'], { expectedGeneration: 99, signal: makeSignal() }),
        ).rejects.toSatisfy((e: unknown) => e instanceof DataGenerationError && e.code === 'generation-changed');
        await runDataWrite(db, 0, [db.wordbooks, ...wordIdentityTables(db)], async () => {
          await expect(
            svc.previewImportDraft('book-a', ['apple'], { expectedGeneration: 99, signal: makeSignal() }),
          ).rejects.toSatisfy((e: unknown) => e instanceof DataGenerationError && e.code === 'generation-changed');
        });
        const savedGen = await db.runtimeState.get('generation');
        await db.runtimeState.delete('generation');
        try {
          await expect(
            svc.previewImportDraft('book-a', ['apple'], { expectedGeneration: 0, signal: makeSignal() }),
          ).rejects.toSatisfy((e: unknown) => e instanceof DataGenerationError && e.code === 'generation-unavailable');
          await db.transaction('r', [db.runtimeState, db.wordbooks, ...wordIdentityTables(db)], async () => {
            await expect(
              svc.previewImportDraft('book-a', ['apple'], { expectedGeneration: 0, signal: makeSignal() }),
            ).rejects.toSatisfy((e: unknown) => e instanceof DataGenerationError && e.code === 'generation-unavailable');
          });
        } finally {
          if (savedGen) await db.runtimeState.put(savedGen);
        }
      } finally {
        db.dictionaryImports.get = origDictGet;
      }
    }

    // TX-19: 30x rapid cancel/restart cycles -> zero listener leaks, zero unhandled rejections, zero writes
    const snap19 = await snapshotAll(db);
    const unhandled: unknown[] = [];
    const onUnhandled = (r: unknown) => unhandled.push(r);
    process.on('unhandledRejection', onUnhandled);
    try {
      let activeListeners = 0;
      for (let i = 0; i < 30; i++) {
        const ctrl = new AbortController();
        const origAdd = ctrl.signal.addEventListener.bind(ctrl.signal);
        const origRem = ctrl.signal.removeEventListener.bind(ctrl.signal);
        ctrl.signal.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
          activeListeners++;
          return origAdd(type, listener, opts);
        }) as typeof ctrl.signal.addEventListener;
        ctrl.signal.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | EventListenerOptions) => {
          activeListeners--;
          return origRem(type, listener, opts);
        }) as typeof ctrl.signal.removeEventListener;

        const prom = svc.previewImportDraft('book-a', buildInputs(60, `r${i}`), { signal: ctrl.signal });
        ctrl.abort();
        await expect(prom).rejects.toMatchObject({ name: 'AbortError' });
      }
      // Deterministically drain IndexedDB transaction queue & Node event loop (zero fixed millisecond sleep)
      await db.transaction('r', [db.runtimeState], () => db.runtimeState.get('generation'));
      await new Promise<void>((resolve) => setImmediate(resolve));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(activeListeners).toBe(0);
      expect(unhandled).toEqual([]);
      expect(await snapshotAll(db)).toEqual(snap19);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }

    // TX-20: incompatible outer transaction (missing required tables) preserves Dexie safety error
    await expect(
      db.transaction('rw', [db.wordbooks], async () => {
        await svc.previewImportDraft('book-a', ['apple'], { expectedGeneration: 0 });
      }),
    ).rejects.toBeDefined();
    expect(await snapshotAll(db)).toEqual(snap19);
  });
});

describe('Round 2 differential parity: 210 fixed-seed randomized cases (case-dense, Unicode, high/low hit, history, cross-book ID verification)', () => {
  let dbA: WordFlowDatabase;
  let dbB: WordFlowDatabase;

  beforeEach(() => {
    const ts = Date.now();
    dbA = new WordFlowDatabase(`diff210-a-${ts}`);
    dbB = new WordFlowDatabase(`diff210-b-${ts}`);
  });

  afterEach(async () => {
    await Promise.all([dbA.delete(), dbB.delete()]);
  });

  it('210 fixed-seed cases (seed 20260412): exact parity on counts, resolved WordIds, high/low hit, Unicode U+FFFF, case density, selections & invalid-selection on BOTH DBs', async () => {
    const rand = mulberry32(20260412);
    const seedDb = async (db: WordFlowDatabase) => {
      await db.dictionaryImports.put({ id: 'builtin', activeVersion: 'v1', pending: null });
      await db.dictionary.bulkPut([
        makeDictEntry('v1', 'apple'),
        makeDictEntry('v1', 'Apple'),
        makeDictEntry('v1', 'us'),
        makeDictEntry('v1', 'US'),
        makeDictEntry('v1', 'café'),
        makeDictEntry('v1', 'Straße'),
        ...Array.from({ length: 30 }, (_, i) => makeDictEntry('v1', `dictw${String(i).padStart(2, '0')}`)),
      ]);
      await db.customWords.bulkPut([
        { id: createWordId('CustomOne'), word: 'CustomOne', normalizedWord: 'customone', translation: 'c1' },
        { id: createWordId('NAÏVE'), word: 'NAÏVE', normalizedWord: normalizeWordForMatch('NAÏVE'), translation: 'n' },
        { id: createWordId('\uFFFFLead'), word: '\uFFFFLead', normalizedWord: normalizeWordForMatch('\uFFFFLead'), translation: 'u' },
      ]);
      await db.wordbooks.bulkPut([
        { id: 'book-a', name: 'A', createdAt: 1000 },
        { id: 'book-other', name: 'Other', createdAt: 2000 },
        { id: 'book-probe-pm7', name: 'ProbePM7', createdAt: 3000 },
      ]);
      await db.wordbookMembers.bulkPut([
        { wordbookId: 'book-a', wordId: createWordId('apple'), position: 0 },
        { wordbookId: 'book-a', wordId: createWordId('AB\uFFFFZ'), position: 1 },
        { wordbookId: 'book-a', wordId: createWordId('AB😀Z'), position: 2 },
        { wordbookId: 'book-a', wordId: createWordId('HistHit05'), position: 3 },
        { wordbookId: 'book-a', wordId: createWordId('A\uFFFFb'), position: 4 },
        { wordbookId: 'book-other', wordId: createWordId('OtherOnly'), position: 0 },
        { wordbookId: 'book-other', wordId: createWordId('AmbCase'), position: 1 },
        { wordbookId: 'book-other', wordId: createWordId('AMBCASE'), position: 2 },
        { wordbookId: 'book-other', wordId: createWordId('Amb\uFFFFX'), position: 3 },
        { wordbookId: 'book-other', wordId: createWordId('AMB\uFFFFx'), position: 4 },
        // Single-member probe wordbook used to prove concrete resolved WordId identity (not merely equal counts).
        { wordbookId: 'book-probe-pm7', wordId: createWordId('A\uFFFFb'), position: 0 },
      ]);
      // 40 dense ASCII history hits + 10 Unicode history hits across recallReviews & spellingReviews
      const rRows: RecallReview[] = [];
      const sRows: SpellingReview[] = [];
      for (let i = 0; i < 40; i++) {
        const wid = createWordId(`HistHit${String(i).padStart(2, '0')}`);
        rRows.push(makeRecallReview(`dr-${i}`, wid, 1_700_000_000_000 + i * 1000));
        if (i % 2 === 0) sRows.push(makeSpellingReview(`ds-${i}`, wid, 1_700_000_000_500 + i * 1000));
      }
      rRows.push(
        makeRecallReview('dr-u1', createWordId('Hist\uFFFFTag'), 1_700_000_100_000),
        makeRecallReview('dr-u2', createWordId('ÉCLAIR'), 1_700_000_101_000),
        makeRecallReview('dr-amb1', createWordId('RevAmb'), 1_700_000_102_000),
      );
      sRows.push(
        makeSpellingReview('ds-u1', createWordId('Spell\uFFFFTag'), 1_700_000_103_000),
        makeSpellingReview('ds-amb2', createWordId('revamb'), 1_700_000_104_000),
      );
      await db.recallReviews.bulkPut(rRows);
      await db.spellingReviews.bulkPut(sRows);
    };

    await Promise.all([seedDb(dbA), seedDb(dbB)]);
    const initialSnapA = await snapshotAll(dbA);
    const previewSvc = createImportDraftPreviewService(dbA);
    const importSvc = createWordImportService(dbB);

    const tokenPool = [
      'apple', 'APPLE', 'Apple', 'aPpLe', 'us', 'US', 'Us',
      'café', 'CAFÉ', 'Cafe\u0301', 'straße', 'STRASSE', 'naïve',
      'ab\uFFFFz', 'AB\uFFFFZ', 'a\uFFFFb', 'A\uFFFFb', 'ab😀z', '\uFFFFlead',
      'customone', 'otheronly', 'ambcase', 'amb\uFFFFx', 'REVAMB',
      'hist\uFFFFtag', 'spell\uFFFFtag', 'éclair',
      ...Array.from({ length: 24 }, (_, i) => `DICTW${String(i).padStart(2, '0')}`),
      ...Array.from({ length: 24 }, (_, i) => `histhit${String(i).padStart(2, '0')}`),
      ...Array.from({ length: 16 }, (_, i) => `fresh-${i}`),
      '   ', '',
    ];

    for (let c = 0; c < 210; c++) {
      // Vary batch size and hit density (high-hit bursts trigger adaptive batching too!)
      const len = c % 7 === 0 ? 45 : 4 + Math.floor(rand() * 20);
      const spellings: string[] = [];
      for (let j = 0; j < len; j++) {
        if (c % 7 === 0 && j < 24) {
          spellings.push(`histhit${String(j).padStart(2, '0')}`);
        } else {
          spellings.push(tokenPool[Math.floor(rand() * tokenPool.length)]);
        }
      }

      let selections: Map<string, WordId> | undefined;
      if (c % 3 === 0) {
        const map = new Map<string, WordId>();
        if (spellings.includes('REVAMB')) map.set('REVAMB', createWordId(c % 6 === 0 ? 'RevAmb' : 'revamb'));
        if (spellings.includes('amb\uFFFFx')) map.set('amb\uFFFFx', createWordId(c % 2 === 0 ? 'Amb\uFFFFX' : 'AMB\uFFFFx'));
        if (map.size > 0) selections = map;
      }

      const beforeMembersB = new Set(
        (
          await dbB.wordbookMembers
            .where('[wordbookId+wordId]')
            .between(['book-a', ''], ['book-a', '\uffff\uffff'])
            .primaryKeys()
        ).map(([, id]) => id),
      );
      const beforeCustomB = new Set(await dbB.customWords.toCollection().primaryKeys());

      const preview = await previewSvc.previewImportDraft('book-a', spellings, { expectedGeneration: 0, selections });
      const official = await importSvc.importWords('book-a', spellings, { selections }, 0);

      const afterMembersB = new Set(
        (
          await dbB.wordbookMembers
            .where('[wordbookId+wordId]')
            .between(['book-a', ''], ['book-a', '\uffff\uffff'])
            .primaryKeys()
        ).map(([, id]) => id),
      );
      const addedIdsB = [...afterMembersB].filter((id) => !beforeMembersB.has(id));
      const resolvedItems = official.items.filter(
        (i): i is Exclude<typeof i, { status: 'ambiguous' }> => i.status !== 'ambiguous',
      );
      const resolvedUniqueIdsB = new Set(resolvedItems.map((i) => i.wordId));
      const existingCountB = [...resolvedUniqueIdsB].filter((id) => beforeMembersB.has(id)).length;
      const ambUniqueB = new Set(official.items.filter((i) => i.status === 'ambiguous').map((i) => i.input)).size;

      expect(preview.validInputCount, `case ${c}`).toBe(official.counts.total);
      expect(preview.uniqueTargetCount, `case ${c}`).toBe(resolvedUniqueIdsB.size);
      expect(preview.addableCount, `case ${c}`).toBe(addedIdsB.length);
      expect(preview.addableCount, `case ${c}`).toBe(official.counts.added);
      expect(preview.matchedAddableCount, `case ${c}`).toBe(official.counts.matched);
      expect(preview.unmatchedAddableCount, `case ${c}`).toBe(official.counts.unmatched);
      expect(preview.existingCount, `case ${c}`).toBe(existingCountB);
      expect(preview.duplicateInputCount, `case ${c}`).toBe(official.counts.duplicate);
      expect(preview.ambiguousInputCount, `case ${c}`).toBe(official.counts.ambiguous);
      expect(preview.ambiguousUniqueCount, `case ${c}`).toBe(ambUniqueB);

      // Cross-book and single-ID disambiguating probe on every 15th case: proves concrete resolved WordIds match B!
      if (c % 15 === 0) {
        const otherMembers = new Set(
          (
            await dbA.wordbookMembers
              .where('[wordbookId+wordId]')
              .between(['book-other', ''], ['book-other', '\uffff\uffff'])
              .primaryKeys()
          ).map(([, id]) => id),
        );
        const expectedOtherExisting = [...resolvedUniqueIdsB].filter((id) => otherMembers.has(id)).length;
        const previewOther = await previewSvc.previewImportDraft('book-other', spellings, {
          expectedGeneration: 0,
          selections,
        });
        expect(previewOther.existingCount, `case ${c} cross-book ID check`).toBe(expectedOtherExisting);

        // Single-ID probe: `book-probe-pm7` holds ONLY `word:v1:A\uFFFFb`, distinguishing it from `word:v1:a\uFFFFb`.
        const expectedPm7Existing = resolvedUniqueIdsB.has(createWordId('A\uFFFFb')) ? 1 : 0;
        const previewPm7Probe = await previewSvc.previewImportDraft('book-probe-pm7', spellings, {
          expectedGeneration: 0,
          selections,
        });
        expect(previewPm7Probe.existingCount, `case ${c} concrete PM7 ID probe`).toBe(expectedPm7Existing);
      }

      // Revert DB-B writes so each case starts from identical DB state
      if (addedIdsB.length > 0) {
        await dbB.wordbookMembers.bulkDelete(addedIdsB.map((id) => ['book-a', id] as [string, WordId]));
      }
      const afterCustomB = await dbB.customWords.toCollection().primaryKeys();
      const addedCustomB = afterCustomB.filter((id) => !beforeCustomB.has(id));
      if (addedCustomB.length > 0) {
        await dbB.customWords.bulkDelete(addedCustomB);
      }
    }

    // DB-A strictly zero writes across all 210 cases
    expect(await snapshotAll(dbA)).toEqual(initialSnapA);

    // Invalid selection checked on BOTH previewImportDraft (DB-A) AND official importWords (DB-B)!
    const badSel = new Map([['Us', createWordId('nonexistent')]]);
    await expect(
      previewSvc.previewImportDraft('book-a', ['Us'], { expectedGeneration: 0, selections: badSel }),
    ).rejects.toSatisfy((e: unknown) => e instanceof WordImportError && e.code === 'invalid-selection');
    await expect(
      importSvc.importWords('book-a', ['Us'], { selections: badSel }, 0),
    ).rejects.toSatisfy((e: unknown) => e instanceof WordImportError && e.code === 'invalid-selection');
    expect(await snapshotAll(dbA)).toEqual(initialSnapA);
  }, 45_000);
});

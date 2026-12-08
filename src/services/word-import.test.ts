import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { createWordId, normalizeWordForMatch } from '../lib/word-identity';
import type { FsrsCardState, LearningSession } from '../types';
import { createDictionaryService } from './dictionary';
import {
  createWordImportService,
  parseWordImport,
  parseWordImportFile,
  previewWordImportCsv,
  previewWordImportCsvFile,
} from './word-import';
import { createWordbookService } from './wordbooks';

describe('word import formats', () => {
  it('keeps manual input whole and splits pasted or TXT input by common separators', () => {
    expect(parseWordImport({ format: 'manual', text: '  ice cream\n' })).toEqual(['ice cream']);
    expect(parseWordImport({ format: 'paste', text: '\ufeff Apple  ,\r\n orange\tGrape；pear; plum，fig' }))
      .toEqual(['Apple', 'orange', 'Grape', 'pear', 'plum', 'fig']);
    expect(parseWordImport({ format: 'txt', text: ' \n,　； ' })).toEqual([]);
    expect(parseWordImport({ format: 'manual', text: ' cafe\u0301 ' })).toEqual(['café']);
  });

  it('reads a CSV word column and handles quoted comma, multiline and escaped quote fields', () => {
    expect(parseWordImport({
      format: 'csv',
      text: '\ufeffmeaning,word\r\n"one\r\ntwo","ice cream"\r\n"has, comma","say ""hello"""\r\nempty,',
    })).toEqual(['ice cream', 'say "hello"']);
    expect(parseWordImport({
      format: 'csv', text: 'word;hello\r\nfoo;bar', csvDelimiter: ';', csvHeader: false, csvWordColumn: 0,
    })).toEqual(['word', 'foo']);
    expect(parseWordImport({
      format: 'csv', text: '头衔\t其他\n有效\tignored', csvDelimiter: '\t', csvHeader: true, csvWordColumn: 0,
    })).toEqual(['有效']);
  });

  it('previews recognized Chinese and normalized English headers without importing translation columns', () => {
    const text = '\ufeff\n编号,中文释义,英文单词\r\n1,"苹果, 水果",apple\r\n2,"山丘\r\n高地", hill \r\n3,无对应单词,';
    expect(previewWordImportCsv(text)).toEqual({
      hasHeader: true,
      columns: [
        { index: 0, header: '编号' },
        { index: 1, header: '中文释义' },
        { index: 2, header: '英文单词' },
      ],
      selectedColumn: 2,
      sampleRows: [
        ['1', '苹果, 水果', 'apple'],
        ['2', '山丘\r\n高地', ' hill '],
        ['3', '无对应单词', ''],
      ],
      rowCount: 3,
      words: ['apple', 'hill'],
    });
    expect(parseWordImport({ format: 'csv', text })).toEqual(['apple', 'hill']);
    for (const header of ['ＥＮＧＬＩＳＨ＿ＷＯＲＤ', 'Headword', 'Vocabulary', '英語詞彙']) {
      expect(previewWordImportCsv("释义," + header + "\n梨,pear").words).toEqual(['pear']);
    }
  });

  it('leaves unlabeled multi-column CSV unresolved even when the first record has one field', () => {
    const text = 'apple\npear,梨\nplum,李子';
    expect(previewWordImportCsv(text)).toEqual({
      hasHeader: false,
      selectedColumn: null,
      columns: [{ index: 0, header: null }, { index: 1, header: null }],
      sampleRows: [['apple'], ['pear', '梨'], ['plum', '李子']],
      rowCount: 3,
      words: null,
    });
    expect(() => parseWordImport({ format: 'csv', text })).toThrow(expect.objectContaining({ code: 'csv-column-required' }));
    expect(parseWordImport({ format: 'csv', text, csvHeader: false, csvWordColumn: 0 }))
      .toEqual(['apple', 'pear', 'plum']);
  });

  it('requires a deliberate choice for duplicate plausible headers or unfamiliar multi-column headers', () => {
    const text = 'Word,English,释义\napple,pear,苹果';
    expect(previewWordImportCsv(text)).toMatchObject({ hasHeader: true, selectedColumn: null, words: null });
    expect(previewWordImportCsv(text, { csvWordColumn: 1 }).words).toEqual(['pear']);
    const unknownHeader = '背面,正面\n梨,pear';
    expect(() => parseWordImport({ format: 'csv', text: unknownHeader, csvHeader: true }))
      .toThrow(expect.objectContaining({ code: 'csv-column-required' }));
    expect(parseWordImport({ format: 'csv', text: unknownHeader, csvHeader: true, csvWordColumn: 1 })).toEqual(['pear']);
  });

  it('keeps headerless single-column data and bounds the preview while returning all parsed words', () => {
    const words = ['word', ...Array.from({ length: 11 }, (_, index) => "word " + index)];
    expect(previewWordImportCsv(words.join('\r\n'), { csvHeader: false })).toMatchObject({
      hasHeader: false, selectedColumn: 0, rowCount: 12, words,
      sampleRows: words.slice(0, 10).map((word) => [word]),
    });
    expect(previewWordImportCsv('\ufeff \n,\n')).toMatchObject({
      hasHeader: false, selectedColumn: null, rowCount: 0, columns: [], sampleRows: [], words: [],
    });
  });

  it('rejects invalid column selections and malformed CSV during preview', () => {
    for (const csvWordColumn of [-1, 0.5, NaN, 2]) {
      expect(() => previewWordImportCsv('apple,苹果', { csvHeader: false, csvWordColumn }))
        .toThrow(expect.objectContaining({ code: 'invalid-input' }));
    }
    expect(() => previewWordImportCsv('word,meaning\napple,"bad')).toThrow(expect.objectContaining({ code: 'invalid-input' }));
  });

  it('uses explicit GB18030 for CSV preview and import parsing and defaults to strict UTF-8', async () => {
    const utf8 = new File(['\ufeff单词,释义\napple,苹果'], 'UTF8.csv');
    const gb = new File([new Uint8Array([
      0xb5, 0xa5, 0xb4, 0xca, 0x2c, 0xca, 0xcd, 0xd2, 0xe5, 0x0a,
      0x61, 0x70, 0x70, 0x6c, 0x65, 0x2c, 0xc6, 0xbb, 0xb9, 0xfb,
    ])], 'GB.CSV');
    const expected = {
      columns: [{ header: '单词', index: 0 }, { header: '释义', index: 1 }],
      hasHeader: true,
      selectedColumn: 0,
      sampleRows: [['apple', '苹果']],
      rowCount: 1,
      words: ['apple'],
    };
    await expect(previewWordImportCsvFile(utf8)).resolves.toEqual(expected);
    await expect(previewWordImportCsvFile(gb)).rejects.toMatchObject({ code: 'invalid-encoding' });
    await expect(previewWordImportCsvFile(gb, { encoding: 'gb18030' })).resolves.toEqual(expected);
    await expect(parseWordImportFile(gb, { encoding: 'gb18030' })).resolves.toEqual(['apple']);
    await expect(previewWordImportCsvFile(new File(['apple'], 'words.txt'))).rejects.toMatchObject({ code: 'unsupported-format' });
  });

  it('parses Unicode JSON arrays and rejects broken and incorrectly shaped JSON', () => {
    expect(parseWordImport({ format: 'json', text: '\ufeff{"words":[" cañon ",{"word":"ice cream"},""]}' }))
      .toEqual(['cañon', 'ice cream']);
    expect(parseWordImport({ format: 'json', text: '["猫","NASA"]' })).toEqual(['猫', 'NASA']);
    expect(() => parseWordImport({ format: 'json', text: '["ok",7]' })).toThrow(expect.objectContaining({ code: 'invalid-input' }));
    expect(() => parseWordImport({ format: 'json', text: '{bad' })).toThrow(expect.objectContaining({ code: 'invalid-input' }));
    expect(() => parseWordImport({ format: 'csv', text: 'hello,"unterminated' }))
      .toThrow(expect.objectContaining({ code: 'invalid-input' }));
  });

  it('accepts text files by case-insensitive extension and handles UTF-16 BOM, invalid encoding and XLSX', async () => {
    await expect(parseWordImportFile(new File(['good day'], 'TEST.TXT'))).resolves.toEqual(['good', 'day']);
    const utf16 = new Uint8Array([0xff, 0xfe, 0x67, 0x00, 0x6f, 0x00]);
    await expect(parseWordImportFile(new File([utf16], 'words.csv'))).resolves.toEqual(['go']);
    const gb = new Uint8Array([0xc4, 0xe3, 0xba, 0xc3]);
    await expect(parseWordImportFile(new File([gb], 'words.txt'), { encoding: 'gb18030' })).resolves.toEqual(['你好']);
    await expect(parseWordImportFile(new File([gb], 'words.txt'))).rejects.toMatchObject({ code: 'invalid-encoding' });
    await expect(parseWordImportFile(new File([], 'export.xlsx'))).rejects.toMatchObject({ code: 'unsupported-format' });
  });
});

describe('transactional word import', () => {
  let db: WordFlowDatabase;
  let imports: ReturnType<typeof createWordImportService>;
  let bookId: string;

  function seedDictionaryWords(words: string[]) {
    return db.dictionary.bulkAdd(words.map((word) => ({
      version: 'fixture',
      id: createWordId(word),
      normalizedWord: normalizeWordForMatch(word),
      word,
      phonetic: '',
      translation: 'fixture definition',
      definition: '',
      partOfSpeech: '',
      inflections: [],
      tags: [],
      collins: 0,
      oxford: false,
    })));
  }

  beforeEach(async () => {
    db = new WordFlowDatabase('word-import-service-test');
    imports = createWordImportService(db);
    ({ id: bookId } = await createWordbookService(db).createWordbook('A'));
    await db.dictionaryImports.put({ id: 'builtin', activeVersion: 'fixture', pending: null });
    await seedDictionaryWords(['US', 'us', 'NASA']);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.delete();
  });

  it('matches exact and unique aliases, reports ambiguities and deduplicates membership', async () => {
    const result = await imports.importWordInput(bookId, {
      format: 'paste', text: 'NASA,nasa\n US us Us Novel novel',
    });
    expect(result.counts).toEqual({ total: 7, added: 4, matched: 3, unmatched: 1, duplicate: 2, ambiguous: 1 });
    expect(result.items).toEqual([
      { input: 'NASA', status: 'matched', wordId: createWordId('NASA') },
      { input: 'nasa', status: 'duplicate', wordId: createWordId('NASA') },
      { input: 'US', status: 'matched', wordId: createWordId('US') },
      { input: 'us', status: 'matched', wordId: createWordId('us') },
      { input: 'Us', status: 'ambiguous', wordIds: [createWordId('US'), createWordId('us')] },
      { input: 'Novel', status: 'unmatched', wordId: createWordId('Novel') },
      { input: 'novel', status: 'duplicate', wordId: createWordId('Novel') },
    ]);
    expect(await db.customWords.toArray()).toEqual([{
      id: createWordId('Novel'), word: 'Novel', normalizedWord: 'novel', translation: '',
    }]);
    const replay = await imports.importWordFile(bookId, new File(['["NASA","US","Novel","us"]'], 'replay.json'));
    expect(replay.counts).toEqual({ total: 4, added: 0, matched: 0, unmatched: 0, duplicate: 4, ambiguous: 0 });
  });

  it('accepts an explicit casing selection and rejects an invalid selection before any inserts', async () => {
    const ambiguous = await imports.importWords(bookId, ['Us']);
    expect(ambiguous.items[0]).toMatchObject({ status: 'ambiguous' });
    expect(await db.wordbookMembers.count()).toBe(0);
    await expect(imports.importWords(bookId, ['hello', 'Us'], {
      selections: new Map([['Us', createWordId('Other')]]),
    })).rejects.toMatchObject({ code: 'invalid-selection' });
    expect(await db.customWords.count()).toBe(0);
    const result = await imports.importWords(bookId, ['Us'], { selections: new Map([['Us', createWordId('US')]]) });
    expect(result.items).toEqual([{ input: 'Us', status: 'matched', wordId: createWordId('US') }]);
    expect((await db.wordbookMembers.toArray()).map(({ wordId }) => wordId)).toEqual([createWordId('US')]);
  });

  it('uses the same saved identity in a different book and preserves edits and notes', async () => {
    const wordId = createWordId('Novel');
    await imports.importWords(bookId, ['Novel']);
    await db.customWords.update(wordId, { translation: '我的释义' });
    await db.wordNotes.put({ wordId, text: 'note', examples: ['Example'], updatedAt: 100 });
    const other = await createWordbookService(db).createWordbook('B');

    const result = await imports.importWords(other.id, ['novel']);
    expect(result.items).toEqual([{ input: 'novel', wordId, status: 'unmatched' }]);
    expect(await db.wordbookMembers.where('wordId').equals(wordId).count()).toBe(2);
    expect(await db.customWords.count()).toBe(1);
    expect((await db.customWords.get(wordId))?.translation).toBe('我的释义');
    expect((await db.wordNotes.get(wordId))?.examples).toEqual(['Example']);
  });

  it('uses previously saved study identities even if the original membership has been deleted', async () => {
    const wordId = createWordId('Acorn');
    await db.recallReviews.put({
      wordId, id: 'review', sessionId: 'session', studyDate: '2026-12-08', reviewedAt: 100,
      task: 'new', rating: 'Good',
    });
    const { items } = await imports.importWords(bookId, ['acorn']);
    expect(items).toEqual([{ input: 'acorn', status: 'unmatched', wordId }]);
  });

  it('serializes overlapping imports and maintains consecutive positions', async () => {
    const result = await Promise.all([
      imports.importWords(bookId, ['one', 'same']),
      imports.importWords(bookId, ['same', 'two']),
    ]);
    expect(result.map(({ counts }) => counts.added).sort()).toEqual([1, 2]);
    expect(result.map(({ counts }) => counts.duplicate).sort()).toEqual([0, 1]);
    expect((await db.wordbookMembers.toArray()).map(({ position }) => position).sort()).toEqual([0, 1, 2]);
  });

  it('rolls back custom data if membership writing fails and remains safe to retry', async () => {
    vi.spyOn(db.wordbookMembers, 'bulkAdd').mockRejectedValueOnce(new Error('cannot write membership'));
    await expect(imports.importWords(bookId, ['missing', 'NASA'])).rejects.toThrow('cannot write membership');
    expect(await db.customWords.count()).toBe(0);
    expect(await db.wordbookMembers.count()).toBe(0);
    await expect(imports.importWords(bookId, ['missing', 'NASA'])).resolves.toMatchObject({ counts: { added: 2 } });
  });

  it('cleans an unreferenced placeholder only when removing the specified membership', async () => {
    const wordId = createWordId('typo');
    const other = await createWordbookService(db).createWordbook('B');
    await imports.importWords(bookId, ['typo']);

    await expect(imports.removeUnmatchedImportWord('deleted-book', wordId)).rejects.toMatchObject({
      code: 'wordbook-not-found',
    });
    await expect(imports.removeUnmatchedImportWord(other.id, wordId)).resolves.toEqual({
      removed: false, placeholderDeleted: false,
    });
    expect(await db.wordbookMembers.get([bookId, wordId])).toBeDefined();
    expect(await db.customWords.get(wordId)).toBeDefined();

    await expect(imports.removeUnmatchedImportWord(bookId, wordId)).resolves.toEqual({
      removed: true, placeholderDeleted: true,
    });
    expect(await db.wordbookMembers.count()).toBe(0);
    await expect(createDictionaryService(db).lookupWord('typo')).resolves.toEqual({ kind: 'missing' });
    await expect(imports.removeUnmatchedImportWord(bookId, wordId)).resolves.toEqual({
      removed: false, placeholderDeleted: false,
    });
  });

  it('preserves another book membership and its placeholder even when a built-in entry exists', async () => {
    const wordId = createWordId('shared');
    const other = await createWordbookService(db).createWordbook('B');
    await imports.importWords(bookId, ['shared']);
    await imports.importWords(other.id, ['shared']);
    await seedDictionaryWords(['shared']);

    await expect(imports.removeUnmatchedImportWord(bookId, wordId)).resolves.toEqual({
      removed: true, placeholderDeleted: false,
    });
    expect(await db.wordbookMembers.get([bookId, wordId])).toBeUndefined();
    expect(await db.wordbookMembers.get([other.id, wordId])).toBeDefined();
    expect(await db.customWords.get(wordId)).toBeDefined();
  });

  it.each(['', 'user meaning'])('preserves an explicitly saved custom entry with translation %j', async (translation) => {
    const wordId = createWordId('edited');
    const dictionary = createDictionaryService(db);
    await imports.importWords(bookId, ['edited']);
    const userContent = await dictionary.saveCustomWord({ word: 'edited', translation });

    await expect(imports.removeUnmatchedImportWord(bookId, wordId)).resolves.toEqual({
      removed: true, placeholderDeleted: false,
    });
    expect(await db.wordbookMembers.count()).toBe(0);
    expect(await db.customWords.get(wordId)).toEqual(userContent);
  });

  it('preserves an empty explicit save written by the initial phase 1A service', async () => {
    const wordId = createWordId('legacy');
    const legacy = {
      id: wordId, word: 'legacy', normalizedWord: 'legacy', translation: '',
      definition: undefined, phonetic: undefined, partOfSpeech: undefined,
    };
    await db.customWords.put(legacy);
    await imports.importWords(bookId, ['legacy']);

    await expect(imports.removeUnmatchedImportWord(bookId, wordId)).resolves.toEqual({
      removed: true, placeholderDeleted: false,
    });
    expect(await db.customWords.get(wordId)).toStrictEqual(legacy);
  });

  const referencedWordId = createWordId('referenced');
  const fsrs: FsrsCardState = {
    state: 'review', dueAt: 0, lastReviewAt: null, stability: 0, difficulty: 0,
    elapsedDays: 0, scheduledDays: 0, learningSteps: 0, reps: 0, lapses: 0,
  };
  const review = {
    id: 'review', wordId: referencedWordId, sessionId: 'session', studyDate: '2026-12-08', reviewedAt: 15, rating: 'Good',
  } as const;
  const session = { id: 'session', studyDate: '2026-12-08', scope: 'wordbook', position: 0,
    startedAt: 10, updatedAt: 20, activeDurationMs: 0 } as const;
  const references = {
    'legacy blank note': () => db.wordNotes.add({ wordId: referencedWordId, text: ' ', examples: [], updatedAt: 10 }),
    'recall card': () => db.recallCards.add({
      wordId: referencedWordId, fsrs, firstLearnedAt: 10, learningCount: 1, reviewCount: 0,
    }),
    'spelling card': () => db.spellingCards.add({
      wordId: referencedWordId, fsrs, status: 'correct', consecutiveFirstTryWithoutHints: 1,
    }),
    'recall review': () => db.recallReviews.add({ ...review, task: 'review' }),
    'spelling review': () => db.spellingReviews.add(review),
    'active recall session': () => db.learningSessions.add({
      ...session, mode: 'recall', status: 'active', completedAt: null, wordbookId: bookId,
      queue: [{ wordId: referencedWordId, task: 'new' }],
    }),
    'completed spelling session': () => {
      const completedSession: LearningSession = {
        ...session, mode: 'spelling', status: 'completed', completedAt: 20, wordbookId: bookId,
        spellingMode: 'dictation', queue: [referencedWordId],
      };
      return db.learningSessions.add(completedSession);
    },
  };

  it.each(Object.entries(references))('retains a placeholder referenced by a %s', async (_name, writeReference) => {
    await imports.importWords(bookId, ['referenced']);
    await seedDictionaryWords(['referenced']);
    await writeReference();

    await expect(imports.removeUnmatchedImportWord(bookId, referencedWordId)).resolves.toEqual({
      removed: true, placeholderDeleted: false,
    });
    expect(await db.wordbookMembers.count()).toBe(0);
    expect(await db.customWords.get(referencedWordId)).toBeDefined();
  });

  it('rolls back membership removal if cleanup fails and safely retries', async () => {
    const wordId = createWordId('retry');
    await imports.importWords(bookId, ['retry']);
    vi.spyOn(db.customWords, 'delete').mockRejectedValueOnce(new Error('cannot delete placeholder'));

    await expect(imports.removeUnmatchedImportWord(bookId, wordId)).rejects.toThrow('cannot delete placeholder');
    expect(await db.wordbookMembers.get([bookId, wordId])).toBeDefined();
    expect(await db.customWords.get(wordId)).toBeDefined();
    await expect(imports.removeUnmatchedImportWord(bookId, wordId)).resolves.toEqual({
      removed: true, placeholderDeleted: true,
    });
  });

  it('preserves a custom edit saved concurrently through another database connection', async () => {
    const wordId = createWordId('concurrent');
    const other = new WordFlowDatabase(db.name);
    try {
      await imports.importWords(bookId, ['concurrent']);
      await other.open();

      const [saved, removed] = await Promise.all([
        createDictionaryService(other).saveCustomWord({ word: 'concurrent', translation: 'added in another tab' }),
        imports.removeUnmatchedImportWord(bookId, wordId),
      ]);
      expect(removed.removed).toBe(true);
      expect(await db.customWords.get(wordId)).toEqual(saved);
      expect(await db.wordbookMembers.count()).toBe(0);
    } finally {
      other.close();
    }
  });

  it('serializes cleanup with a concurrent addition to another book', async () => {
    const wordId = createWordId('shared-later');
    const other = new WordFlowDatabase(db.name);
    try {
      await imports.importWords(bookId, ['shared-later']);
      const wordbooks = createWordbookService(other);
      const { id } = await wordbooks.createWordbook('B');

      const [removed, added] = await Promise.allSettled([
        imports.removeUnmatchedImportWord(bookId, wordId),
        wordbooks.addWordbookWords(id, [wordId]),
      ]);
      const otherMemberExists = added.status === 'fulfilled';
      expect(removed).toEqual({ status: 'fulfilled', value: { removed: true, placeholderDeleted: !otherMemberExists } });
      expect(Boolean(await db.customWords.get(wordId))).toBe(otherMemberExists);
      expect(Boolean(await db.wordbookMembers.get([id, wordId]))).toBe(otherMemberExists);
    } finally {
      other.close();
    }
  });

  it('commits only the selected CSV word column and makes no writes when column choice is required', async () => {
    const file = new File(['苹果,apple\n美国,NASA'], 'export.csv');
    await expect(imports.importWordFile(bookId, file)).rejects.toMatchObject({ code: 'csv-column-required' });
    expect(await db.wordbookMembers.count()).toBe(0);
    expect(await db.customWords.count()).toBe(0);

    const result = await imports.importWordFile(bookId, file, { csvHeader: false, csvWordColumn: 1 });
    expect(result.items).toEqual([
      { input: 'apple', status: 'unmatched', wordId: createWordId('apple') },
      { input: 'NASA', status: 'matched', wordId: createWordId('NASA') },
    ]);
    expect(await db.customWords.count()).toBe(1);
  });

  it('rejects malformed input or a missing destination without changing data', async () => {
    await expect(imports.importWordInput(bookId, { format: 'csv', text: 'apple\n"broken' }))
      .rejects.toMatchObject({ code: 'invalid-input' });
    await expect(imports.importWords(bookId, ['apple', 'bad\u0000field'])).rejects.toMatchObject({ code: 'invalid-input' });
    await expect(imports.importWords('removed-id', ['apple'])).rejects.toMatchObject({ code: 'wordbook-not-found' });
    expect(await db.customWords.count()).toBe(0);
    expect(await db.wordbookMembers.count()).toBe(0);
  });
});

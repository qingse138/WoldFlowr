import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { createWordId, normalizeWordForMatch } from '../lib/word-identity';
import { createWordImportService, parseWordImport, parseWordImportFile } from './word-import';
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
    expect(parseWordImport({ format: 'csv', text: 'word;hello\r\nfoo;bar', csvDelimiter: ';', csvHeader: false }))
      .toEqual(['word', 'hello', 'foo', 'bar']);
    expect(parseWordImport({ format: 'csv', text: '头衔\t其他\n有效\tignored', csvDelimiter: '\t', csvHeader: true }))
      .toEqual(['有效']);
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

  beforeEach(async () => {
    db = new WordFlowDatabase('word-import-service-test');
    imports = createWordImportService(db);
    ({ id: bookId } = await createWordbookService(db).createWordbook('A'));
    await db.dictionaryImports.put({ id: 'builtin', activeVersion: 'fixture', pending: null });
    await db.dictionary.bulkAdd(['US', 'us', 'NASA'].map((word) => ({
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

  it('rejects malformed input or a missing destination without changing data', async () => {
    await expect(imports.importWordInput(bookId, { format: 'csv', text: 'apple\n"broken' }))
      .rejects.toMatchObject({ code: 'invalid-input' });
    await expect(imports.importWords(bookId, ['apple', 'bad\u0000field'])).rejects.toMatchObject({ code: 'invalid-input' });
    await expect(imports.importWords('removed-id', ['apple'])).rejects.toMatchObject({ code: 'wordbook-not-found' });
    expect(await db.customWords.count()).toBe(0);
    expect(await db.wordbookMembers.count()).toBe(0);
  });
});

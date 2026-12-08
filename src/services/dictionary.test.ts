import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { createWordId, normalizeWordForMatch } from '../lib/word-identity';
import { createDictionaryService } from './dictionary';

describe('dictionary queries and personal word content', () => {
  let database: WordFlowDatabase;
  let service: ReturnType<typeof createDictionaryService>;

  function seedWords(version: string, ...words: string[]) {
    return database.dictionary.bulkAdd(words.map((word) => ({
      id: createWordId(word),
      version,
      word,
      normalizedWord: normalizeWordForMatch(word),
      phonetic: '',
      translation: 'fixture',
      definition: '',
      partOfSpeech: '',
      inflections: [],
      tags: [],
      collins: 0,
      oxford: false,
    })));
  }

  beforeEach(async () => {
    database = new WordFlowDatabase('dictionary-service-test');
    service = createDictionaryService(database);
    await database.dictionaryImports.add({ id: 'builtin', activeVersion: 'first', pending: null });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await database.delete();
  });

  it('returns exact identities before case fallback, and reports unselected ambiguity', async () => {
    await seedWords('first', 'US', 'us', 'NASA');
    await expect(service.lookupWord(' US ')).resolves.toMatchObject({ kind: 'matched', entry: { word: 'US' } });
    await expect(service.lookupWord('us')).resolves.toMatchObject({ kind: 'matched', entry: { word: 'us' } });
    await expect(service.lookupWord('nasa')).resolves.toMatchObject({ kind: 'matched', entry: { word: 'NASA' } });
    await expect(service.lookupWord('uS')).resolves.toMatchObject({
      kind: 'ambiguous', candidates: [{ word: 'US' }, { word: 'us' }],
    });
    await expect(service.lookupWord('unknown')).resolves.toEqual({ kind: 'missing' });
  });

  it('keeps previously saved identities eligible after dictionary changes', async () => {
    await seedWords('first', 'us');
    await database.wordbookMembers.add({ wordbookId: 'book', wordId: createWordId('US'), position: 0 });
    await expect(service.lookupWord('uS')).resolves.toMatchObject({
      kind: 'ambiguous', candidates: [{ word: 'US', dictionary: null }, { word: 'us' }],
    });
    await expect(service.getWordDetails(createWordId('US'))).resolves.toMatchObject({ word: 'US', dictionary: null });
    await expect(service.getWordDetails(createWordId('missing'))).resolves.toBeNull();
  });

  it('prefix searches active data and custom rows with stable ordering and a result cap', async () => {
    await seedWords('first', 'Apelike', 'apple', 'application');
    await seedWords('future', 'apocryphal');
    await service.saveCustomWord({ word: 'ape', translation: 'custom' });
    await service.saveCustomWord({ word: 'apple', translation: 'overlaid' });
    await expect(service.searchWordsByPrefix(' AP ', { limit: 3 })).resolves.toEqual([
      expect.objectContaining({ word: 'ape', translation: 'custom' }),
      expect.objectContaining({ word: 'Apelike', isCustom: false }),
      expect.objectContaining({ word: 'apple', isCustom: true, translation: 'overlaid' }),
    ]);
    await expect(service.searchWordsByPrefix('apo')).resolves.toEqual([]);
    await expect(service.searchWordsByPrefix('  ')).resolves.toEqual([]);
    await expect(service.searchWordsByPrefix('a', { limit: 51 })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('fuzzy searches up to two edits including the first letter, with ranking and no stale keys after a switch', async () => {
    await seedWords('first', 'table', 'tables', 'stable', 'stale', 'cable', 'cabin');
    await seedWords('second', 'fable');
    await service.saveCustomWord({ word: 'gable', translation: '' });
    const hits = await service.searchWordsFuzzy('table', { limit: 6 });
    expect(hits.map(({ word, distance }) => [word, distance])).toEqual([
      ['table', 0], ['cable', 1], ['gable', 1], ['stable', 1], ['tables', 1], ['stale', 2],
    ]);
    await expect(service.searchWordsFuzzy('tb')).resolves.toEqual([]);
    await database.dictionaryImports.update('builtin', { activeVersion: 'second' });
    const updated = await service.searchWordsFuzzy('table');
    expect(updated.map(({ word }) => word)).toEqual(['fable', 'gable']);
  });

  it('stores separately edited definitions, NFC casing and example sentences', async () => {
    await seedWords('first', 'résumé');
    const lower = createWordId('résumé');
    const upper = createWordId('Résumé');
    await service.saveCustomWord({ word: ' Re\u0301sume\u0301 ', translation: 'first' });
    await service.saveCustomWord({ word: 'Résumé', translation: ' second ', definition: 'edited' });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1000);
    await service.saveWordNote(upper, { text: ' note ', examples: [' ', ' my example '] });
    await expect(service.getWordDetails(upper)).resolves.toMatchObject({
      dictionary: null,
      custom: { id: upper, translation: 'second', definition: 'edited' },
      note: { text: 'note', examples: ['my example'], updatedAt: 1000 },
    });
    await expect(service.getWordDetails(lower)).resolves.toMatchObject({ dictionary: { id: lower }, custom: null });
    await service.deleteWordNote(upper);
    await expect(service.getWordDetails(upper)).resolves.toMatchObject({ note: null, custom: { id: upper } });
  });

  it('rejects malformed identities and blank custom spellings without writes', async () => {
    await expect(service.saveCustomWord({ word: ' ', translation: '' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(service.saveWordNote('word:v1:', { text: 'note', examples: [] })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(await database.customWords.count()).toBe(0);
    expect(await database.wordNotes.count()).toBe(0);
  });
});

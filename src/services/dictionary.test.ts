import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { createWordId, normalizeWordForMatch } from '../lib/word-identity';
import type { FsrsCardState, LearningSession } from '../types';
import { createDictionaryService } from './dictionary';
import { createWordbookService } from './wordbooks';
import { createWordImportService } from './word-import';

const cardState: FsrsCardState = {
  state: 'review', dueAt: 0, lastReviewAt: null, stability: 0, difficulty: 0,
  elapsedDays: 0, scheduledDays: 0, learningSteps: 0, reps: 0, lapses: 0,
};

function makeSession(wordId: ReturnType<typeof createWordId>) {
  return {
    id: 'session', mode: 'spelling', scope: 'allWordbooks', status: 'active',
    spellingMode: 'dictation', wordbookId: 'book', startedAt: 10, updatedAt: 20, activeDurationMs: 0,
    position: 0, queue: [wordId], studyDate: '2026-12-08', completedAt: null,
  } satisfies LearningSession;
}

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

  it('compares the saved definition inside a write transaction when the editor supplies a snapshot', async () => {
    const word = 'parallel';
    const wordId = createWordId(word);
    const book = await createWordbookService(database).createWordbook('Parallel');
    await createWordImportService(database).importWords(book.id, [word]);
    const snapshot = (await service.getWordDetails(wordId))!.custom;
    expect(snapshot).not.toBeNull();

    const secondConnection = new WordFlowDatabase(database.name);
    try {
      const current = await createDictionaryService(secondConnection).saveCustomWord({ word, translation: '' });
      await expect(service.saveCustomWord({ word, translation: 'Stale draft' }, snapshot))
        .rejects.toMatchObject({ code: 'CUSTOM_WORD_CHANGED' });
      await expect(service.saveCustomWord({ word, translation: 'Stale draft' }, null))
        .rejects.toMatchObject({ code: 'CUSTOM_WORD_CHANGED' });
      expect(await database.customWords.get(wordId)).toEqual(current);
      await expect(service.saveCustomWord({ word, translation: 'Current draft' }, current))
        .resolves.toMatchObject({ translation: 'Current draft' });

      const otherWord = 'activated';
      await createWordImportService(database).importWords(book.id, [otherWord]);
      await seedWords('first', otherWord);
      expect((await service.getWordDetails(createWordId(otherWord)))?.custom).toBeNull();
      await expect(service.saveCustomWord({ word: otherWord, translation: 'New overlay' }, null))
        .resolves.toMatchObject({ translation: 'New overlay' });
    } finally {
      secondConnection.close();
    }
  });

  it('rejects empty notes and retains a note changed by another connection before conditional delete', async () => {
    const wordId = createWordId('note');
    await expect(service.saveWordNote(wordId, { text: ' ', examples: ['\t'] }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(await database.wordNotes.get(wordId)).toBeUndefined();

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1000);
    const legacy = { wordId, text: '', examples: [], updatedAt: 1000 };
    await database.wordNotes.put(legacy);
    const secondConnection = new WordFlowDatabase(database.name);
    try {
      const retained = await createDictionaryService(secondConnection)
        .saveWordNote(wordId, { text: '', examples: ['Newest example'] });
      await expect(service.deleteWordNote(wordId, legacy)).resolves.toBe(false);
      expect(await database.wordNotes.get(wordId)).toEqual(retained);

      await expect(service.deleteWordNote(wordId, retained)).resolves.toBe(true);
      await expect(service.deleteWordNote(wordId, retained)).resolves.toBe(true);
      expect(await secondConnection.wordNotes.get(wordId)).toBeUndefined();
    } finally {
      secondConnection.close();
    }
  });

  it('hides only an import placeholder once the same-case dictionary entry is available', async () => {
    const wordbooks = createWordbookService(database);
    const { id } = await wordbooks.createWordbook('Fixture');
    const wordId = createWordId('critical');
    await createWordImportService(database).importWords(id, ['critical']);
    await expect(service.getWordDetails(wordId)).resolves.toMatchObject({ custom: { translation: '' } });

    await seedWords('second', 'critical');
    await database.dictionaryImports.update('builtin', { activeVersion: 'second' });
    await expect(service.lookupWord('critical')).resolves.toMatchObject({ kind: 'matched', entry: { custom: null } });
    await expect(service.getWordDetails(wordId)).resolves.toMatchObject({ custom: null, dictionary: { word: 'critical' } });
    await expect(wordbooks.listWordbookWords(id)).resolves.toMatchObject({ items: [{ detail: { custom: null } }] });
    await expect(service.searchWordsByPrefix('cri')).resolves.toMatchObject([{ wordId, isCustom: false }]);
    await expect(service.searchWordsFuzzy('critial')).resolves.toMatchObject([{ wordId, isCustom: false }]);
    expect(await database.customWords.get(wordId)).toBeDefined();

    await service.saveCustomWord({ word: 'critical', translation: 'personal definition' });
    await expect(service.searchWordsByPrefix('cri')).resolves.toMatchObject([
      { wordId, translation: 'personal definition', isCustom: true },
    ]);
    await service.saveCustomWord({ word: 'critical', translation: '' });
    await expect(service.getWordDetails(wordId)).resolves.toMatchObject({ custom: { translation: '' } });
    await expect(service.deleteCustomWord(wordId)).resolves.toBe(true);
    expect(await database.wordbookMembers.get([id, wordId])).toBeDefined();
  });

  it('deletes an incorrect import placeholder after removal from the last wordbook', async () => {
    const wordbooks = createWordbookService(database);
    const importer = createWordImportService(database);
    const first = await wordbooks.createWordbook('First');
    const second = await wordbooks.createWordbook('Second');
    const wordId = createWordId('typoo');
    await importer.importWords(first.id, ['typoo']);
    await wordbooks.copyWordbookWords(first.id, second.id, [wordId]);
    await wordbooks.removeWordbookWords(first.id, [wordId]);
    await expect(service.deleteCustomWord(wordId)).rejects.toMatchObject({ code: 'WORD_IN_USE' });
    expect(await database.wordbookMembers.get([second.id, wordId])).toBeDefined();
    await wordbooks.removeWordbookWords(second.id, [wordId]);
    await expect(service.deleteCustomWord(wordId)).resolves.toBe(true);
    await expect(service.deleteCustomWord(wordId)).resolves.toBe(false);
    await expect(service.lookupWord('typoo')).resolves.toEqual({ kind: 'missing' });
  });

  it('protects a custom-only word from deletion for each kind of stored learning and personal reference', async () => {
    const wordId = createWordId('memo');
    await service.saveCustomWord({ word: 'memo', translation: 'user content' });
    const review = { id: 'event', wordId, sessionId: 'session', studyDate: '2026-12-08', reviewedAt: 15, rating: 'Good' } as const;
    const references = [
      [() => database.recallCards.add({ wordId, fsrs: cardState, firstLearnedAt: 10, learningCount: 1, reviewCount: 0 }),
        () => database.recallCards.get(wordId), () => database.recallCards.delete(wordId)],
      [() => database.spellingCards.add({ wordId, fsrs: cardState, status: 'correct', consecutiveFirstTryWithoutHints: 1 }),
        () => database.spellingCards.get(wordId), () => database.spellingCards.delete(wordId)],
      [() => database.recallReviews.add({ ...review, task: 'review' }),
        () => database.recallReviews.get('event'), () => database.recallReviews.delete('event')],
      [() => database.spellingReviews.add(review),
        () => database.spellingReviews.get('event'), () => database.spellingReviews.delete('event')],
      [() => service.saveWordNote(wordId, { text: 'note', examples: ['example'] }),
        () => database.wordNotes.get(wordId), () => service.deleteWordNote(wordId)],
      [() => database.learningSessions.add(makeSession(wordId)),
        () => database.learningSessions.get('session'), () => database.learningSessions.delete('session')],
      [() => database.learningSessions.add({ ...makeSession(wordId), status: 'completed', completedAt: 20 }),
        () => database.learningSessions.get('session'), () => database.learningSessions.delete('session')],
    ] as const;

    for (const [insert, get, remove] of references) {
      await insert();
      await expect(service.deleteCustomWord(wordId)).rejects.toMatchObject({ code: 'WORD_IN_USE' });
      expect(await get()).toBeDefined();
      expect((await database.customWords.get(wordId))?.translation).toBe('user content');
      await remove();
    }
    await expect(service.deleteCustomWord(wordId)).resolves.toBe(true);
  });

  it('serializes custom deletion and adding that word across connections', async () => {
    const other = new WordFlowDatabase(database.name);
    const wordId = createWordId('parallel');
    try {
      const { id } = await createWordbookService(other).createWordbook('Second connection');
      await service.saveCustomWord({ word: 'parallel', translation: '' });
      const [removed, added] = await Promise.allSettled([
        service.deleteCustomWord(wordId),
        createWordbookService(other).addWordbookWords(id, [wordId]),
      ]);
      expect([removed.status, added.status].sort()).toEqual(['fulfilled', 'rejected']);
      expect(Boolean(await database.customWords.get(wordId))).toBe(added.status === 'fulfilled');
      expect(Boolean(await database.wordbookMembers.get([id, wordId]))).toBe(added.status === 'fulfilled');
    } finally {
      other.close();
    }
  });

  it('sees review-only casing, Unicode variants and active queues written through another connection', async () => {
    const other = new WordFlowDatabase(database.name);
    const first = createWordId('NASA');
    const second = createWordId('Nasa');
    const unicode = createWordId('İZMİR');
    const session = createWordId('Queued');
    try {
      await expect(service.lookupWord('nasa')).resolves.toEqual({ kind: 'missing' });
      await other.recallReviews.add({
        id: 'recall', wordId: first, sessionId: 'fixture',
        studyDate: '2026-12-08', reviewedAt: 42, rating: 'Good', task: 'review',
      });
      await expect(service.lookupWord('nasa')).resolves.toMatchObject({ kind: 'matched', entry: { wordId: first } });
      await other.spellingReviews.bulkAdd([second, unicode].map((wordId) => ({
        id: wordId, wordId, sessionId: 'fixture', studyDate: '2026-12-08', reviewedAt: 50, rating: 'Good',
      })));
      await other.learningSessions.add(makeSession(session));
      await expect(service.lookupWord('nAsA')).resolves.toMatchObject({
        kind: 'ambiguous', candidates: [{ wordId: first }, { wordId: second }],
      });
      await expect(service.lookupWord('i\u0307zmi\u0307r')).resolves.toMatchObject({ kind: 'matched', entry: { wordId: unicode } });
      await expect(service.lookupWord('queued')).resolves.toMatchObject({ kind: 'matched', entry: { wordId: session } });
      await expect(service.getWordDetails(first)).resolves.toMatchObject({ wordId: first });
      await other.recallReviews.delete('recall');
      await expect(service.lookupWord('nAsA')).resolves.toMatchObject({ kind: 'matched', entry: { wordId: second } });
    } finally {
      other.close();
    }
  });
});

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { createWordId, normalizeWordForMatch } from '../lib/word-identity';
import type { RecallCard, WordId } from '../types';
import { createLearningWordListService } from './learning-word-list';
import { appendWordbookMembers } from './wordbook-data';
import { createWordbookService } from './wordbooks';

const [cab, upperCab, zebra, delta, echo] = ['cab', 'Cab', 'zebra', 'delta', 'echo'].map(createWordId);
const at = new Date(2026, 11, 8, 9);

function card(wordId: WordId, firstLearnedAt: number | null, dueAt: number, state: RecallCard['fsrs']['state'],
    stability: number): RecallCard {
  return { wordId, firstLearnedAt, learningCount: 1, reviewCount: 1,
    fsrs: { state, dueAt, lastReviewAt: firstLearnedAt, stability, difficulty: 5, elapsedDays: 0, scheduledDays: 1,
      learningSteps: 0, reps: 2, lapses: 0 } };
}

describe('full learning word list', () => {
  let database: WordFlowDatabase;
  let book: string;
  let list: ReturnType<typeof createLearningWordListService>['listLearningWords'];

  beforeEach(async () => {
    database = new WordFlowDatabase(crypto.randomUUID());
    book = (await createWordbookService(database).createWordbook('Words')).id;
    list = createLearningWordListService(database, () => at).listLearningWords;
  });

  afterEach(async () => { await database.delete(); });

  it('searches the whole book, applies search and filters before sorting and paging, and preserves case identities', async () => {
    const filler = Array.from({ length: 510 }, (_, i) => createWordId(`word-${i}`));
    await appendWordbookMembers(database, book, [...filler, zebra, upperCab, cab, echo]);
    await database.dictionaryImports.put({ id: 'builtin', activeVersion: 'words', pending: null });
    await database.dictionary.add({ version: 'words', id: cab, word: 'cab', normalizedWord: 'cab', translation: '出租车',
      phonetic: '', definition: '', partOfSpeech: '', tags: [], inflections: [], collins: 0, oxford: false });
    await database.customWords.bulkAdd([
      { id: upperCab, word: 'Cab', normalizedWord: normalizeWordForMatch('Cab'), translation: ' 缆车\n第二条' },
      { id: zebra, word: 'zebra', normalizedWord: 'zebra', translation: '  \r\n 斑马车\r\n第二条' },
      { id: echo, word: 'echo', normalizedWord: 'echo', translation: '回声\n公交车' },
    ]);
    await database.recallCards.bulkAdd([card(zebra, 0, +at, 'review', 2), card(cab, 1, +at, 'review', 3)]);

    const options = { search: ' 车 ', filter: 'learned', sort: 'alphabetical', limit: 1 } as const;
    expect(await list(book, options)).toMatchObject({ total: 2, items: [{ wordId: cab, translation: '出租车' }] });
    expect(await list(book, { ...options, offset: 1 })).toMatchObject({ total: 2, items: [{ wordId: zebra, translation: '斑马车' }] });
    expect(await list(book, { ...options, offset: 2 })).toEqual({ total: 2, items: [] });
    expect((await list(book, { search: 'cAB', sort: 'alphabetical' })).items.map(row => row.wordId)).toEqual([upperCab, cab]);
    expect((await list(book, { search: '公交车' })).total).toBe(0);
  });

  it('uses the same learned, mastered and exact due rules and independent spelling filters', async () => {
    await appendWordbookMembers(database, book, [zebra, cab, delta, echo]);
    const lapsed = card(zebra, 2, +at, 'relearning', 4);
    const mastered = card(cab, 0, +at - 1, 'review', 8);
    await database.recallCards.bulkAdd([lapsed, mastered, card(delta, 1, +at + 1, 'review', 10),
      card(echo, null, +at - 1, 'new', 0)]);
    await database.spellingCards.bulkAdd([
      { wordId: echo, fsrs: lapsed.fsrs, status: 'incorrect', consecutiveFirstTryWithoutHints: 0 },
      { wordId: cab, fsrs: mastered.fsrs, status: 'mastered', consecutiveFirstTryWithoutHints: 3 },
    ]);
    const ids = async (filter: NonNullable<Parameters<typeof list>[1]>['filter']) =>
      (await list(book, { filter })).items.map(row => row.wordId);
    expect(await ids('learned')).toEqual([zebra, cab, delta]);
    expect(await ids('unlearned')).toEqual([echo]);
    expect(await ids('due')).toEqual([zebra, cab]);
    expect(await ids('mastered')).toEqual([cab, delta]);
    expect(await ids('unpracticed')).toEqual([zebra, delta]);
    expect(await ids('practiced')).toEqual([cab, echo]);
    expect(await ids('spellingIncorrect')).toEqual([echo]);
    expect((await list(book, { filter: 'unlearned' })).items[0]).toMatchObject({ recallStatus: 'unlearned',
      spellingStatus: 'incorrect', nextReviewAt: null, isDue: false });
    expect((await list(book, { filter: 'due' })).items[0].recallStatus).toBe('learning');
    expect((await createWordbookService(database).getWordbookStats(book)).learned).toBe(3);
  });

  it('sorts by learned time, next due time and familiarity before paging, with missing dates last', async () => {
    await appendWordbookMembers(database, book, [zebra, echo, cab, delta]);
    await database.recallCards.bulkAdd([card(zebra, 3, +at, 'relearning', 40), card(cab, 1, +at - 1, 'review', 5),
      card(delta, 2, +at + 1, 'review', 6)]);
    const sortIds = async (sort: 'learnedAt' | 'dueAt' | 'familiarity', direction: 'asc' | 'desc') =>
      (await list(book, { sort, direction })).items.map(row => row.wordId);
    expect(await sortIds('learnedAt', 'desc')).toEqual([zebra, delta, cab, echo]);
    expect(await sortIds('dueAt', 'asc')).toEqual([cab, zebra, delta, echo]);
    expect(await sortIds('familiarity', 'desc')).toEqual([delta, cab, zebra, echo]);
    expect((await list(book, { sort: 'familiarity', direction: 'desc', offset: 1, limit: 1 })).items[0].wordId).toBe(cab);
  });

  it('uses the import-order index for a plain page and rejects invalid paging or missing books', async () => {
    await appendWordbookMembers(database, book, [zebra, delta, cab, echo]);
    const cardRead = vi.spyOn(database.recallCards, 'bulkGet');
    expect((await list(book, { direction: 'desc', offset: 1, limit: 2 })).items.map(row => row.wordId)).toEqual([cab, delta]);
    expect(cardRead).toHaveBeenCalledExactlyOnceWith([cab, delta]);
    await expect(list(book, { offset: -1 })).rejects.toMatchObject({ code: 'invalid-input' });
    await expect(list(book, { limit: 501 })).rejects.toMatchObject({ code: 'invalid-input' });
    await expect(list('missing')).rejects.toMatchObject({ code: 'wordbook-not-found' });
  });
});

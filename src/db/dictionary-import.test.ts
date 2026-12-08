import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWordId } from '../lib/word-identity';
import { WordFlowDatabase } from './database';
import { cleanDictionaryBatch, commitDictionaryShard, type DictionaryImportState } from './dictionary-import';

function entry(word: string, translation = '') {
  return {
    word,
    translation,
    phonetic: '',
    definition: '',
    partOfSpeech: '',
    inflections: [],
    tags: [],
    collins: 0,
    oxford: false,
  };
}

describe('dictionary shard storage', () => {
  let db: WordFlowDatabase;
  const initialState: DictionaryImportState = {
    id: 'builtin',
    activeVersion: null,
    pending: {
      version: '2026.12',
      shards: [{ id: 'a', entryCount: 2 }, { id: 'b', entryCount: 1 }],
      completedShardIds: [],
    },
  };

  beforeEach(async () => {
    db = new WordFlowDatabase('WordFlow-import-test');
    await db.dictionaryImports.add(initialState);
  });

  afterEach(async () => {
    await db.delete();
  });

  it('keeps shard writes idempotent and preserves checkpoints across concurrent commits', async () => {
    const first = [entry('US', '美国'), entry('us', '我们')];
    await Promise.all([
      commitDictionaryShard(db, '2026.12', 'a', first),
      commitDictionaryShard(db, '2026.12', 'b', [entry('other')]),
      commitDictionaryShard(db, '2026.12', 'a', first),
    ]);

    const checkpoint = await db.dictionaryImports.get('builtin');
    expect(checkpoint?.pending?.completedShardIds.sort()).toEqual(['a', 'b']);
    expect(checkpoint?.activeVersion).toBeNull();
    const forms = await db.dictionary.where('[version+normalizedWord]').equals(['2026.12', 'us']).toArray();
    expect(forms.map(({ id, word, translation }) => [id, word, translation])).toEqual([
      [createWordId('US'), 'US', '美国'],
      [createWordId('us'), 'us', '我们'],
    ]);
  });

  it('rolls back both the partial write and checkpoint when a shard cannot be stored', async () => {
    await expect(commitDictionaryShard(db, '2026.12', 'a', [entry('word'), entry('word')])).rejects.toMatchObject({
      name: 'BulkError',
    });
    expect(await db.dictionary.count()).toBe(0);
    expect(await db.dictionaryImports.get('builtin')).toEqual(initialState);
  });

  it('rolls back shard data if the checkpoint write fails', async () => {
    db.dictionaryImports.hook('updating', () => {
      throw new Error('Checkpoint write failed');
    });

    await expect(commitDictionaryShard(db, '2026.12', 'b', [entry('word')])).rejects.toThrow('Checkpoint write failed');
    expect(await db.dictionary.count()).toBe(0);
    expect(await db.dictionaryImports.get('builtin')).toEqual(initialState);
  });

  it('cleans stale versions on either side of and between the protected versions', async () => {
    await db.dictionaryImports.put({
      id: 'builtin',
      activeVersion: 'd',
      pending: { version: 'b', shards: [{ id: 'a', entryCount: 1 }], completedShardIds: ['a'] },
    });
    const words = Array.from({ length: 8000 }, (_, index) => 'retained-' + index);
    const rows = [
      { version: 'a', word: 'before' },
      { version: 'b', word: 'pending' },
      { version: 'c', word: 'between' },
      ...words.map((word) => ({ version: 'd', word })),
      { version: 'e', word: 'after' },
    ];
    await db.dictionary.bulkAdd(rows.map(({ version, word }) => ({
      ...entry(word), id: createWordId(word), normalizedWord: word, version,
    })));

    expect(await cleanDictionaryBatch(db)).toBe(1);
    expect(await cleanDictionaryBatch(db)).toBe(1);
    expect(await cleanDictionaryBatch(db)).toBe(1);
    expect(await cleanDictionaryBatch(db)).toBe(0);
    expect(await db.dictionary.count()).toBe(words.length + 1);
    expect(await db.dictionary.get(['b', createWordId('pending')])).toBeDefined();
  });

  it('keeps active dictionary rows and user content separate from a pending version', async () => {
    await commitDictionaryShard(db, '2026.12', 'a', [entry('US', '美国'), entry('old')]);
    await commitDictionaryShard(db, '2026.12', 'b', [entry('other')]);
    await db.dictionaryImports.put({
      id: 'builtin',
      activeVersion: '2026.12',
      pending: { version: '2027.01', shards: [{ id: 'a', entryCount: 2 }], completedShardIds: [] },
    });
    const upperId = createWordId('US');
    const lowerId = createWordId('us');
    const member = { wordId: upperId, wordbookId: 'book-a', position: 0 };
    const custom = { id: lowerId, word: 'us', normalizedWord: 'us', translation: '自定义释义' };
    const note = { wordId: lowerId, text: '自定义笔记', examples: [], updatedAt: 100 };
    await db.wordbookMembers.add(member);
    await db.wordbookMembers.add({ ...member, wordId: lowerId });
    await db.customWords.add(custom);
    await db.wordNotes.add(note);
    await db.recallCards.add({
      wordId: lowerId,
      firstLearnedAt: 50,
      learningCount: 1,
      reviewCount: 2,
      fsrs: {
        state: 'review',
        dueAt: 200,
        lastReviewAt: 100,
        stability: 1,
        difficulty: 2,
        elapsedDays: 0,
        scheduledDays: 1,
        learningSteps: 0,
        reps: 3,
        lapses: 0,
      },
    });

    await commitDictionaryShard(db, '2027.01', 'a', [entry('US', '美利坚合众国'), entry('us', '我们')]);
    expect((await db.dictionaryImports.get('builtin'))?.activeVersion).toBe('2026.12');
    expect((await db.dictionary.get(['2026.12', upperId]))?.translation).toBe('美国');
    expect(await db.dictionary.get(['2026.12', lowerId])).toBeUndefined();
    expect((await db.dictionary.get(['2027.01', lowerId]))?.translation).toBe('我们');
    expect(await db.customWords.get(lowerId)).toEqual(custom);
    expect(await db.wordNotes.get(lowerId)).toEqual(note);
    expect(await db.recallCards.get(lowerId)).toMatchObject({ reviewCount: 2, fsrs: { dueAt: 200 } });
    expect(await db.recallCards.get(upperId)).toBeUndefined();
    expect(await db.wordbookMembers.get(['book-a', upperId])).toEqual(member);
    expect(await db.wordbookMembers.get(['book-a', lowerId])).toEqual({ ...member, wordId: lowerId });
  });
});

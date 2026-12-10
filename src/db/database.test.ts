import { Dexie } from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWordId } from '../lib/word-identity';
import type { FsrsCardState, LearningSession } from '../types';
import { DatabaseMigrationPending, userStore, userTableNames, WordFlowDatabase } from './database';

// Store definitions from the shipped v1 build.
const v1 = {
  dictionary: '[version+id], [version+normalizedWord]', dictionaryImports: 'id',
  customWords: 'id, normalizedWord', wordNotes: 'wordId', wordbooks: 'id',
  wordbookMembers: '[wordbookId+wordId], [wordbookId+position], wordId',
  recallCards: 'wordId, fsrs.dueAt', recallReviews: 'id, [wordId+reviewedAt], [sessionId+reviewedAt], studyDate',
  spellingCards: 'wordId, fsrs.dueAt', spellingReviews: 'id, [wordId+reviewedAt], [sessionId+reviewedAt], studyDate',
  dailyPlans: 'studyDate', settings: 'id',
  learningSessions: 'id, studyDate, [mode+scope+status+updatedAt], [wordbookId+mode+scope+status+updatedAt]',
};

describe('WordFlow database', () => {
  let db: WordFlowDatabase;

  beforeEach(() => {
    db = new WordFlowDatabase('WordFlow-test');
  });

  afterEach(async () => {
    await db.delete();
  });

  it('opens v2 with the full v1 schema, isolated user stores and generation metadata', async () => {
    await db.open();

    expect(db.isOpen()).toBe(true);
    expect(db.verno).toBe(2);
    expect(Array.from(db.backendDB().objectStoreNames).sort())
      .toEqual([...Object.keys(v1), ...userTableNames.map(userStore), 'runtimeState'].sort());
    expect(await db.runtimeState.get('generation')).toEqual({ id: 'generation', value: 0 });
  });

  it('rolls back all schema and data changes when migration cannot create the generation row', async () => {
    const legacy = new Dexie(db.name);
    legacy.version(1).stores(v1);
    const book = { id: 'saved', name: 'Saved', createdAt: 100 };
    await legacy.table('wordbooks').add(book);
    legacy.close();
    const blocked = new WordFlowDatabase(db.name, () => false);
    await expect(blocked.open()).rejects.toBeInstanceOf(DatabaseMigrationPending);
    const add = IDBObjectStore.prototype.add;
    const failure = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, value, key) {
      if (this.name === 'runtimeState') throw new Error('generation creation failed');
      return add.call(this, value, key);
    });
    try {
      await expect(db.open()).rejects.toThrow('generation creation failed');
    } finally {
      failure.mockRestore();
    }
    try {
      await legacy.open();
      expect(legacy.backendDB().version).toBe(10);
      expect(Array.from(legacy.backendDB().objectStoreNames).sort()).toEqual(Object.keys(v1).sort());
      expect(legacy.backendDB().transaction('wordbooks').objectStore('wordbooks').keyPath).toBe('id');
      expect(await legacy.table('wordbooks').toArray()).toEqual([book]);
    } finally {
      legacy.close();
    }
    await db.open();
    expect(await db.wordbooks.toArray()).toEqual([book]);
    expect(await db.runtimeState.get('generation')).toEqual({ id: 'generation', value: 0 });
    await legacy.open();
    try {
      expect(legacy.backendDB().version).toBe(20);
      await expect(legacy.table('wordbooks').add(book)).rejects.toMatchObject({ name: 'DataError' });
      expect(await legacy.table('wordbooks').count()).toBe(0);
      expect(await db.wordbooks.toArray()).toEqual([book]);
    } finally {
      legacy.close();
    }
  });

  it('allows a word in multiple books and rejects duplicate membership', async () => {
    const member = { wordbookId: 'book-a', wordId: createWordId('word'), position: 0 };

    await db.wordbookMembers.add(member);
    await db.wordbookMembers.add({ ...member, wordbookId: 'book-b' });

    await expect(db.wordbookMembers.add(member)).rejects.toMatchObject({
      name: 'ConstraintError',
    });
    expect(await db.wordbookMembers.where('wordId').equals(member.wordId).count()).toBe(2);
  });

  it('allows one note per word and retains the last update time', async () => {
    const wordId = createWordId('word');
    const note = { wordId, text: 'original', examples: [], updatedAt: 100 };
    await db.wordNotes.add(note);
    await expect(db.wordNotes.add({ ...note, text: 'duplicate' })).rejects.toMatchObject({
      name: 'ConstraintError',
    });

    const updated = { ...note, text: 'edited', examples: ['Example'], updatedAt: 200 };
    await db.wordNotes.put(updated);
    expect(await db.wordNotes.toArray()).toEqual([updated]);
  });

  it('uses nested due indexes and keeps recall and spelling cards independent', async () => {
    const wordId = createWordId('word');
    const fsrs: FsrsCardState = {
      state: 'review',
      dueAt: 200,
      lastReviewAt: 50,
      stability: 1,
      difficulty: 2,
      elapsedDays: 0,
      scheduledDays: 1,
      learningSteps: 0,
      reps: 1,
      lapses: 0,
    };
    await db.recallCards.add({ wordId, fsrs, firstLearnedAt: 50, learningCount: 1, reviewCount: 0 });
    await db.spellingCards.add({
      wordId,
      fsrs: { ...fsrs, dueAt: 300 },
      status: 'correct',
      consecutiveFirstTryWithoutHints: 1,
    });

    expect(await db.recallCards.where('fsrs.dueAt').belowOrEqual(250).primaryKeys()).toEqual([wordId]);
    expect(await db.spellingCards.where('fsrs.dueAt').belowOrEqual(250).primaryKeys()).toEqual([]);
    expect(await db.spellingCards.where('fsrs.dueAt').equals(300).primaryKeys()).toEqual([wordId]);

    await db.spellingCards.update(wordId, { 'fsrs.dueAt': 400, status: 'incorrect' });
    expect((await db.recallCards.get(wordId))?.fsrs).toEqual(fsrs);
    expect((await db.spellingCards.get(wordId))?.fsrs.dueAt).toBe(400);
  });

  it('restores the latest active cross-book recall and keeps the spelling checkpoint separate', async () => {
    const wordId = createWordId('word');
    const recall = {
      id: 'recall',
      studyDate: '2026-12-08',
      wordbookId: 'book-a',
      scope: 'allWordbooks',
      mode: 'recall',
      status: 'active',
      position: 1,
      queue: [{ wordId, task: 'new' }, { wordId: createWordId('review'), task: 'review' }],
      startedAt: 100,
      updatedAt: 200,
      completedAt: null,
      activeDurationMs: 80,
    } satisfies LearningSession;
    const spelling = {
      ...recall,
      id: 'spelling',
      scope: 'wordbook',
      mode: 'spelling',
      spellingMode: 'dictation',
      queue: [wordId],
      position: 0,
    } satisfies LearningSession;
    const bookRecall = { ...recall, id: 'book-recall', scope: 'wordbook', updatedAt: 250 } satisfies LearningSession;
    await db.learningSessions.bulkAdd([
      { ...recall, id: 'older', wordbookId: 'book-b', updatedAt: 180 },
      recall,
      bookRecall,
      { ...recall, id: 'completed', status: 'completed', updatedAt: 300, completedAt: 300 },
      spelling,
    ]);
    db.close();
    await db.open();

    const latestRecall = await db.learningSessions.where('[mode+scope+status+updatedAt]')
      .between(['recall', 'allWordbooks', 'active', Dexie.minKey], ['recall', 'allWordbooks', 'active', Dexie.maxKey])
      .reverse()
      .first();
    const indexedBookSessions = db.learningSessions.where('[wordbookId+mode+scope+status+updatedAt]');
    const activeBookRecall = await indexedBookSessions
      .between(
        ['book-a', 'recall', 'wordbook', 'active', Dexie.minKey],
        ['book-a', 'recall', 'wordbook', 'active', Dexie.maxKey],
      )
      .first();
    const activeSpelling = await indexedBookSessions
      .between(
        ['book-a', 'spelling', 'wordbook', 'active', Dexie.minKey],
        ['book-a', 'spelling', 'wordbook', 'active', Dexie.maxKey],
      )
      .first();
    expect(latestRecall).toEqual(recall);
    expect(activeBookRecall).toEqual(bookRecall);
    expect(activeSpelling).toEqual(spelling);
  });

  it('can read each session’s reviews in review-time order', async () => {
    const review = {
      id: 'later',
      wordId: createWordId('word'),
      sessionId: 'session-a',
      studyDate: '2026-12-08',
      reviewedAt: 200,
      rating: 'Good',
      task: 'review',
    } as const;
    await db.recallReviews.bulkAdd([
      review,
      { ...review, id: 'earlier', reviewedAt: 100 },
      { ...review, id: 'other-session', sessionId: 'session-b' },
    ]);

    const query = db.recallReviews.where('[sessionId+reviewedAt]');
    const records = await query.between(['session-a', Dexie.minKey], ['session-a', Dexie.maxKey]).primaryKeys();
    expect(records).toEqual(['earlier', 'later']);
  });
});

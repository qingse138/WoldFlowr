import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { createWordId } from '../lib/word-identity';
import type { FsrsCardState } from '../types';
import { createWordImportService } from './word-import';
import { createWordbookService } from './wordbooks';

describe('wordbook service', () => {
  let db: WordFlowDatabase;
  let books: ReturnType<typeof createWordbookService>;
  let importWords: ReturnType<typeof createWordImportService>['importWords'];

  beforeEach(() => {
    db = new WordFlowDatabase('wordbook-service-test');
    books = createWordbookService(db);
    ({ importWords } = createWordImportService(db));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.delete();
  });

  it('creates, lists, renames and selects a book across database reopen', async () => {
    expect(await books.getActiveWordbook()).toBeNull();
    const first = await books.createWordbook('  基础  ');
    const second = await books.createWordbook('考研');
    expect(await books.getActiveWordbook()).toEqual(first);
    expect((await books.listWordbooks()).map(({ name }) => name).sort()).toEqual(['基础', '考研']);
    await db.settings.update('app', { theme: 'dark' });
    await expect(books.setActiveWordbook(second.id)).resolves.toEqual(second);
    await expect(books.renameWordbook(second.id, '  新名字  ')).resolves.toMatchObject({ name: '新名字' });

    db.close();
    await db.open();
    expect(await books.getActiveWordbook()).toMatchObject({ id: second.id, name: '新名字' });
    expect((await db.settings.get('app'))?.theme).toBe('dark');

    await expect(books.deleteWordbook(second.id)).resolves.toEqual({ removed: 0, activeWordbookId: first.id });
    expect(await books.getWordbook(second.id)).toBeNull();
    await expect(books.deleteWordbook(first.id)).resolves.toEqual({ removed: 0, activeWordbookId: null });
    expect(await books.getActiveWordbook()).toBeNull();
  });

  it('rejects blank names, unknown book IDs, unknown word IDs and invalid pagination', async () => {
    const book = await books.createWordbook('基础');
    await expect(books.createWordbook('   ')).rejects.toMatchObject({ code: 'invalid-input' });
    await expect(books.renameWordbook(book.id, '')).rejects.toMatchObject({ code: 'invalid-input' });
    await expect(books.setActiveWordbook('missing')).rejects.toMatchObject({ code: 'wordbook-not-found' });
    await expect(books.deleteWordbook('missing')).rejects.toMatchObject({ code: 'wordbook-not-found' });
    await expect(books.getWordbookStats('missing')).rejects.toMatchObject({ code: 'wordbook-not-found' });
    await expect(books.addWordbookWords(book.id, [createWordId('unknown')])).rejects.toMatchObject({ code: 'word-not-found' });
    await expect(books.listWordbookWords(book.id, { offset: -1 })).rejects.toMatchObject({ code: 'invalid-input' });
    await expect(books.listWordbookWords(book.id, { limit: 501 })).rejects.toMatchObject({ code: 'invalid-input' });
    await expect(books.moveWordbookWords(book.id, book.id, [])).rejects.toMatchObject({ code: 'invalid-input' });
    expect(await books.listWordbookWords(book.id)).toEqual({ total: 0, items: [] });
  });

  it('shares cards and personal content across books and keeps all global data after both are removed', async () => {
    const first = await books.createWordbook('A');
    await importWords(first.id, ['acorn', 'beetle']);
    const wordId = createWordId('acorn');
    const fsrs: FsrsCardState = {
      state: 'review', dueAt: 200, lastReviewAt: 100, stability: 1, difficulty: 2,
      elapsedDays: 0, scheduledDays: 1, learningSteps: 0, reps: 1, lapses: 0,
    };
    const recall = { wordId, fsrs, firstLearnedAt: 100, learningCount: 1, reviewCount: 0 };
    const spelling = { wordId, fsrs, status: 'correct', consecutiveFirstTryWithoutHints: 1 } as const;
    const note = { wordId, text: 'Saved', examples: ['A tiny acorn.'], updatedAt: 150 };
    const review = {
      wordId, id: 'review', sessionId: 'session', studyDate: '2026-12-08', reviewedAt: 100,
      task: 'new', rating: 'Good',
    } as const;
    await db.recallCards.put(recall);
    await db.spellingCards.put(spelling);
    await db.recallReviews.put(review);
    await db.wordNotes.put(note);
    await db.customWords.update(wordId, { translation: '橡子' });

    const second = await books.copyWordbook(first.id);
    expect(second.name).toBe('A（副本）');
    const firstPage = await books.listWordbookWords(first.id);
    const secondPage = await books.listWordbookWords(second.id, { limit: 1 });
    expect(secondPage.total).toBe(2);
    expect(secondPage.items[0]).toMatchObject({
      detail: { wordId, custom: { translation: '橡子' }, note }, recall, spelling,
    });
    expect(secondPage.items[0].detail).toEqual(firstPage.items[0].detail);
    expect((await books.listWordbookWords(second.id, { offset: 1 })).items[0].member.wordId).toBe(createWordId('beetle'));
    expect(await books.getWordbookStats(second.id)).toEqual({
      total: 2, learned: 1, unlearned: 1, practiced: 1, unpracticed: 1,
    });

    expect(await books.removeWordbookWords(first.id, [wordId, wordId])).toEqual({ removed: 1 });
    expect(await books.deleteWordbook(second.id)).toEqual({ removed: 2, activeWordbookId: first.id });
    expect(await db.recallCards.get(wordId)).toEqual(recall);
    expect(await db.spellingCards.get(wordId)).toEqual(spelling);
    expect(await db.recallReviews.get(review.id)).toEqual(review);
    expect(await db.wordNotes.get(wordId)).toEqual(note);
    expect((await db.customWords.get(wordId))?.translation).toBe('橡子');
  });

  it('copies and moves selected words even when the destination already contains some', async () => {
    const source = await books.createWordbook('A');
    const target = await books.createWordbook('B');
    const [cat, dog, bird, missing] = ['cat', 'dog', 'bird', 'missing'].map(createWordId);
    await importWords(source.id, ['cat', 'dog', 'bird']);
    await expect(books.addWordbookWords(target.id, [cat, cat])).resolves.toEqual({ added: 1, duplicate: 1 });

    expect(await books.copyWordbookWords(source.id, target.id, [dog, dog, cat, missing])).toEqual({
      added: 1, alreadyInDestination: 1, missing: 1, removed: 0,
    });
    expect((await books.listWordbookWords(source.id)).total).toBe(3);
    expect(await books.moveWordbookWords(source.id, target.id, [cat, bird])).toEqual({
      added: 1, alreadyInDestination: 1, missing: 0, removed: 2,
    });
    expect((await books.listWordbookWords(source.id)).items.map(({ member }) => member.wordId)).toEqual([dog]);
    expect((await books.listWordbookWords(target.id)).items.map(({ member }) => member.wordId)).toEqual([cat, dog, bird]);
    expect(await db.customWords.count()).toBe(3);
  });

  it('rolls back destination membership when a move cannot finish', async () => {
    const source = await books.createWordbook('A');
    const target = await books.createWordbook('B');
    const wordId = createWordId('acorn');
    await importWords(source.id, ['acorn']);
    vi.spyOn(db.wordbookMembers, 'bulkDelete').mockRejectedValueOnce(new Error('delete failed'));

    await expect(books.moveWordbookWords(source.id, target.id, [wordId])).rejects.toThrow('delete failed');
    expect(await db.wordbookMembers.get([source.id, wordId])).toBeDefined();
    expect(await db.wordbookMembers.get([target.id, wordId])).toBeUndefined();
  });
});

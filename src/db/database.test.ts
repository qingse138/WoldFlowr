import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WordFlowDatabase } from './database';

describe('WordFlow database version 1', () => {
  let db: WordFlowDatabase;

  beforeEach(() => {
    db = new WordFlowDatabase('WordFlow-test');
  });

  afterEach(async () => {
    await db.delete();
  });

  it('opens and creates all version 1 object stores', async () => {
    await db.open();

    expect(db.isOpen()).toBe(true);
    expect(db.verno).toBe(1);
    expect(Array.from(db.backendDB().objectStoreNames).sort()).toEqual([
      'customWords',
      'dailyPlans',
      'dictionary',
      'learningSessions',
      'recallCards',
      'recallReviews',
      'settings',
      'spellingCards',
      'spellingReviews',
      'wordNotes',
      'wordbookMembers',
      'wordbooks',
    ]);
  });

  it('allows a word in multiple books and rejects duplicate membership', async () => {
    const member = { wordbookId: 'book-a', wordId: 'word-a', position: 0 };

    await db.wordbookMembers.add(member);
    await db.wordbookMembers.add({ ...member, wordbookId: 'book-b' });

    await expect(db.wordbookMembers.add(member)).rejects.toMatchObject({
      name: 'ConstraintError',
    });
    expect(await db.wordbookMembers.where('wordId').equals(member.wordId).count()).toBe(2);
  });
});

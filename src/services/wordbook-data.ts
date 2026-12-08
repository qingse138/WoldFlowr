import { Dexie } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import type { Wordbook, WordbookId, WordId } from '../types';

export class WordbookError extends Error {
  constructor(
    readonly code: 'invalid-input' | 'wordbook-not-found' | 'word-not-found',
    message: string,
  ) {
    super(message);
    this.name = 'WordbookError';
  }
}

export async function requireWordbook(database: WordFlowDatabase, id: WordbookId): Promise<Wordbook> {
  const book = await database.wordbooks.get(id);
  if (!book) {
    throw new WordbookError('wordbook-not-found', 'The wordbook no longer exists.');
  }
  return book;
}

export function orderedWordbookMembers(database: WordFlowDatabase, wordbookId: WordbookId) {
  return database.wordbookMembers
    .where('[wordbookId+position]')
    .between([wordbookId, Dexie.minKey], [wordbookId, Dexie.maxKey], true, true);
}

/** Caller owns the write transaction, validates the book and excludes existing members. */
export async function appendWordbookMembers(
  database: WordFlowDatabase,
  wordbookId: WordbookId,
  wordIds: readonly WordId[],
): Promise<void> {
  if (wordIds.length === 0) {
    return;
  }
  const last = await orderedWordbookMembers(database, wordbookId).last();
  const firstPosition = last ? last.position + 1 : 0;
  await database.wordbookMembers.bulkAdd(
    wordIds.map((wordId, offset) => ({ wordbookId, wordId, position: firstPosition + offset })),
  );
}

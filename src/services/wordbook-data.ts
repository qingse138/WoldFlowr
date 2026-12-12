import { Dexie } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { recallStatus } from '../lib/recall-policy';
import type { RecallCard, SpellingCard, SpellingStatus, Wordbook, WordbookId, WordId } from '../types';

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

export async function readWordbookRecallCards(database: WordFlowDatabase, wordbookId: WordbookId) {
  const keys = await orderedWordbookMembers(database, wordbookId).primaryKeys();
  const wordIds = keys.map(([, wordId]) => wordId);
  return { wordIds, cards: await database.recallCards.bulkGet(wordIds) };
}

export function wordbookProgressTally() {
  let learned = 0;
  let recallMastered = 0;
  const spelling: Record<SpellingStatus, number> = { unpracticed: 0, incorrect: 0, correct: 0, mastered: 0 };
  return {
    add(recall: RecallCard | undefined, card: SpellingCard | undefined) {
      const status = recallStatus(recall);
      learned += Number(status !== 'unlearned');
      recallMastered += Number(status === 'mastered');
      spelling[card?.status ?? 'unpracticed']++;
    },
    totals() {
      const { unpracticed, incorrect, correct, mastered } = spelling;
      const practiced = incorrect + correct + mastered;
      const total = practiced + unpracticed;
      return { total, learned, unlearned: total - learned, practiced, unpracticed, recallMastered, spelling: { ...spelling } };
    },
  };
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

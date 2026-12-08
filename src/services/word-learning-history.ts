import { Dexie, type Collection } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { recallSource, type RecallSource } from '../lib/recall-policy';
import type { RecallCard, RecallReview, SpellingCard, SpellingReview, WordId } from '../types';
import { RecallError } from './recall-queue';

interface HistoryPageOptions { offset?: number; limit?: number }
interface HistoryPage<T> { total: number; items: T[] }

export interface WordLearningHistory {
  recallCard: RecallCard | null;
  spellingCard: SpellingCard | null;
  recall: HistoryPage<RecallReview & { source: RecallSource }>;
  spelling: HistoryPage<SpellingReview>;
}

async function readHistoryPage<T, TInsert>(query: Collection<T, string, TInsert>,
    { offset = 0, limit = 50 }: HistoryPageOptions = {}): Promise<HistoryPage<T>> {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
    throw new RecallError('invalid-input');
  }
  const [total, items] = await Promise.all([
    query.count(), query.clone().reverse().offset(offset).limit(limit).toArray(),
  ]);
  return { total, items };
}

export function createWordLearningHistoryService(database: WordFlowDatabase) {
  const tables = [database.recallCards, database.spellingCards, database.recallReviews, database.spellingReviews];

  function getWordLearningHistory(wordId: WordId,
      options: { recall?: HistoryPageOptions; spelling?: HistoryPageOptions } = {}): Promise<WordLearningHistory> {
    return database.transaction('r', tables, async () => {
      const from = [wordId, Dexie.minKey];
      const to = [wordId, Dexie.maxKey];
      const [recallCard, spellingCard, recall, spelling] = await Promise.all([
        database.recallCards.get(wordId),
        database.spellingCards.get(wordId),
        readHistoryPage(database.recallReviews.where('[wordId+reviewedAt]').between(from, to, true, true), options.recall),
        readHistoryPage(database.spellingReviews.where('[wordId+reviewedAt]').between(from, to, true, true), options.spelling),
      ]);
      return {
        recallCard: recallCard ?? null,
        spellingCard: spellingCard ?? null,
        spelling,
        recall: { total: recall.total, items: recall.items.map(row => ({
          ...row, source: recallSource(row.sessionId, row.task),
        })) },
      };
    });
  }

  return { getWordLearningHistory };
}

export const { getWordLearningHistory } = createWordLearningHistoryService(db);

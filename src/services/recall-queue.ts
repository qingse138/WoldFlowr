import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { now } from '../lib/clock';
import { createFsrsAdapter, type FsrsAdapter } from '../lib/fsrs';
import { dailyRecallScope, dailyRecallTask, hasLearnedRecall, takeDailyRecallSlot } from '../lib/recall-policy';
import type { AppSettings, LearningScope, RecallCard, RecallTask, WordbookId, WordId } from '../types';
import { readRecallDay, recallDayTables } from './daily-recall-plan';
import { readAppSettings } from './settings';
import { readWordbookRecallCards, requireWordbook } from './wordbook-data';

export interface RecallItem { wordId: WordId; task: RecallTask }
export interface RecallQueue {
  wordbookId: WordbookId;
  scope: LearningScope;
  studyDate: string;
  targets: { newWordTarget: number; reviewTarget: number };
  completed: Record<RecallTask, number>;
  items: RecallItem[];
}

interface QueueOptions {
  earlyWords?: readonly WordId[];
  day?: Awaited<ReturnType<typeof readRecallDay>>;
  bookRecall?: Awaited<ReturnType<typeof readWordbookRecallCards>>;
}

export class RecallError extends Error {
  constructor(readonly code: 'book-changed' | 'settings-changed' | 'stale-operation' | 'session-not-found' | 'invalid-input') {
    super(code);
    this.name = 'RecallError';
  }
}

export async function checkCurrentBook(database: WordFlowDatabase, settings: AppSettings, id: WordbookId) {
  await requireWordbook(database, id);
  if (settings.activeWordbookId !== id) throw new RecallError('book-changed');
}

export function queueTables(database: WordFlowDatabase) {
  return [database.wordbooks, database.wordbookMembers, database.recallCards, ...recallDayTables(database)];
}

/** Query one consistent snapshot. The caller owns the transaction and has checked the starting book. */
export async function selectRecallQueue(database: WordFlowDatabase, wordbookId: WordbookId, settings: AppSettings,
    adapter: FsrsAdapter, at: Date, options: QueueOptions = {}): Promise<RecallQueue> {
  const { earlyWords } = options;
  const { plan, done, dailyNewRatings } = options.day ?? await readRecallDay(database, settings, at);
  const { studyDate, targets, completed, remaining } = plan;
  const scope = earlyWords === undefined ? dailyRecallScope(settings) : 'wordbook';
  const result: RecallQueue = { studyDate, wordbookId, scope, targets, completed, items: [] };

  if (earlyWords !== undefined) {
    const ids = [...new Set(earlyWords)];
    const members = await database.wordbookMembers.bulkGet(ids.map(id => [wordbookId, id]));
    const cards = await database.recallCards.bulkGet(ids);
    cards.forEach((card, i) => {
      if (members[i] && hasLearnedRecall(card) && card.fsrs.dueAt > +at) {
        result.items.push({ wordId: card.wordId, task: 'earlyReview' });
      }
    });
    return result;
  }

  const budget = { ...remaining };
  if (!budget.new && !budget.review && !done.new.size && !done.review.size) return result;
  const { wordIds, cards } = options.bookRecall ?? await readWordbookRecallCards(database, wordbookId);
  for (const [i, wordId] of wordIds.entries()) {
    if (!hasLearnedRecall(cards[i]) && takeDailyRecallSlot(wordId, 'new', done, budget)) {
      result.items.push({ wordId, task: 'new' });
    }
  }
  if (!budget.review && !done.review.size && !dailyNewRatings.size) return result;

  let candidates: Array<RecallCard | undefined> = cards;
  if (scope === 'allWordbooks') {
    const due = await database.recallCards.where('fsrs.dueAt').belowOrEqual(+at).toArray();
    const liveBooks = new Set(await database.wordbooks.toCollection().primaryKeys());
    const eligible = new Set<WordId>();
    await database.wordbookMembers.where('wordId').anyOf(due.map(card => card.wordId)).each(member => {
      if (liveBooks.has(member.wordbookId)) eligible.add(member.wordId);
    });
    candidates = due.filter(card => eligible.has(card.wordId));
  }
  const ranked: Array<{ card: RecallCard; task: 'new' | 'review'; probability: number }> = [];
  for (const card of candidates) {
    if (!hasLearnedRecall(card)) continue;
    const task = dailyRecallTask(card, +at, dailyNewRatings);
    if (task === null || (!budget[task] && !done[task].has(card.wordId))) continue;
    const probability = adapter.retrievability(card.fsrs, at);
    if (probability !== null) ranked.push({ card, task, probability });
  }
  ranked.sort((a, b) => a.probability - b.probability || a.card.fsrs.dueAt - b.card.fsrs.dueAt ||
    (a.card.wordId < b.card.wordId ? -1 : a.card.wordId > b.card.wordId ? 1 : 0));
  const reviews: RecallItem[] = [];
  for (const { card: { wordId }, task } of ranked) {
    if (takeDailyRecallSlot(wordId, task, done, budget)) {
      (task === 'new' ? result.items : reviews).push({ wordId, task });
    }
  }
  result.items.push(...reviews);
  return result;
}

export function createRecallQueueService(database: WordFlowDatabase, clock = now) {
  async function getRecallQueue(wordbookId: WordbookId, earlyWords?: readonly WordId[]) {
    const initial = await readAppSettings(database);
    const adapter = await createFsrsAdapter(initial.desiredRetention);
    return database.transaction('r', queueTables(database), async () => {
      const settings = await readAppSettings(database);
      if (settings.desiredRetention !== initial.desiredRetention) throw new RecallError('settings-changed');
      await checkCurrentBook(database, settings, wordbookId);
      return selectRecallQueue(database, wordbookId, settings, adapter, clock(), { earlyWords });
    });
  }
  return { getRecallQueue };
}

export const { getRecallQueue } = createRecallQueueService(db);

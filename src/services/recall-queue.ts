import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { now } from '../lib/clock';
import { createFsrsAdapter, type FsrsAdapter } from '../lib/fsrs';
import { defaultRecallTargets, recallDayProgress } from '../lib/recall-policy';
import { studyDateAt } from '../lib/study-day';
import type { AppSettings, LearningScope, RecallCard, RecallTask, WordbookId, WordId } from '../types';
import { readAppSettings } from './settings';
import { orderedWordbookMembers, requireWordbook } from './wordbook-data';

export interface RecallItem { wordId: WordId; task: RecallTask }
export interface RecallQueue {
  wordbookId: WordbookId;
  scope: LearningScope;
  studyDate: string;
  targets: { newWordTarget: number; reviewTarget: number };
  completed: Record<RecallTask, number>;
  items: RecallItem[];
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
  return [database.wordbooks, database.wordbookMembers, database.recallCards, database.recallReviews,
    database.settings, database.dailyPlans];
}

export async function readRecallDay(database: WordFlowDatabase, settings: AppSettings, at: Date) {
  const studyDate = studyDateAt(at, settings.dayBoundaryMinutes);
  const plan = await database.dailyPlans.get(studyDate) ?? settings.defaultDailyTargets ?? defaultRecallTargets;
  const targets = { newWordTarget: plan.newWordTarget, reviewTarget: plan.reviewTarget };
  const rows = await database.recallReviews.where('studyDate').equals(studyDate).toArray();
  return { studyDate, targets, ...recallDayProgress(rows) };
}

/** Query one consistent snapshot. The caller owns the transaction and has checked the starting book. */
export async function selectRecallQueue(database: WordFlowDatabase, wordbookId: WordbookId, settings: AppSettings,
    adapter: FsrsAdapter, at: Date, earlyWords?: readonly WordId[]): Promise<RecallQueue> {
  const { studyDate, targets, done, completed } = await readRecallDay(database, settings, at);
  const scope = settings.reviewAcrossWordbooks && earlyWords === undefined ? 'allWordbooks' : 'wordbook';
  const result: RecallQueue = { studyDate, wordbookId, scope, targets, completed, items: [] };

  if (earlyWords !== undefined) {
    const ids = [...new Set(earlyWords)];
    const members = await database.wordbookMembers.bulkGet(ids.map(id => [wordbookId, id]));
    const cards = await database.recallCards.bulkGet(ids);
    cards.forEach((card, i) => {
      if (members[i] && card && card.firstLearnedAt !== null && card.fsrs.dueAt > +at) {
        result.items.push({ wordId: card.wordId, task: 'earlyReview' });
      }
    });
    return result;
  }

  const newLimit = Math.max(0, targets.newWordTarget - completed.new);
  const reviewLimit = Math.max(0, targets.reviewTarget - completed.review);
  if (!newLimit && !reviewLimit) return result;
  const members = await orderedWordbookMembers(database, wordbookId).toArray();
  const cards = await database.recallCards.bulkGet(members.map(row => row.wordId));
  for (const [i, member] of members.entries()) {
    if (result.items.length >= newLimit) break;
    if (cards[i]?.firstLearnedAt == null && !done.new.has(member.wordId)) {
      result.items.push({ wordId: member.wordId, task: 'new' });
    }
  }
  if (!reviewLimit) return result;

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
  const ranked: Array<{ card: RecallCard; probability: number }> = [];
  for (const card of candidates) {
    if (!card || card.firstLearnedAt === null || card.fsrs.dueAt > +at || done.review.has(card.wordId)) continue;
    const probability = adapter.retrievability(card.fsrs, at);
    if (probability !== null) ranked.push({ card, probability });
  }
  ranked.sort((a, b) => a.probability - b.probability || a.card.fsrs.dueAt - b.card.fsrs.dueAt ||
    (a.card.wordId < b.card.wordId ? -1 : a.card.wordId > b.card.wordId ? 1 : 0));
  for (const { card } of ranked.slice(0, reviewLimit)) result.items.push({ wordId: card.wordId, task: 'review' });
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
      return selectRecallQueue(database, wordbookId, settings, adapter, clock(), earlyWords);
    });
  }
  return { getRecallQueue };
}

export const { getRecallQueue } = createRecallQueueService(db);

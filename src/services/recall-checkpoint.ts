import { Dexie } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { consolidationGap, dailyRecallScope, dailyRecallTask, hasLearnedRecall, recallSource, selectedRecallTask,
  takeDailyRecallSlot } from '../lib/recall-policy';
import type { AppSettings, LearningSession, RecallCard, RecallRating, WordbookId, WordId } from '../types';
import { readRecallDay } from './daily-recall-plan';
import { queueTables, RecallError, type RecallItem } from './recall-queue';

export type RecallSession = Extract<LearningSession, { mode: 'recall' }>;
type RecallDay = Awaited<ReturnType<typeof readRecallDay>>;

export function recallSessionTables(database: WordFlowDatabase) {
  return [...queueTables(database), database.learningSessions];
}

export async function requireRecallSession(database: WordFlowDatabase, id: string): Promise<RecallSession> {
  const session = await database.learningSessions.get(id);
  if (session?.mode !== 'recall') throw new RecallError('session-not-found');
  return session;
}

export function findActiveDailyRecall(database: WordFlowDatabase, wordbookId: WordbookId, settings: AppSettings) {
  const prefix = [wordbookId, 'recall', dailyRecallScope(settings), 'active'];
  return database.learningSessions.where('[wordbookId+mode+scope+status+updatedAt]')
    .between([...prefix, Dexie.minKey], [...prefix, Dexie.maxKey]).reverse()
    .filter(row => row.mode === 'recall' && recallSource(row.id, row.queue[0]?.task) === 'daily').first();
}

/** Read-only counterpart to the persisted checkpoint used when opening a session. */
export async function inspectRecallCheckpoint(database: WordFlowDatabase, session: RecallSession,
    settings: AppSettings, at: Date, options: { continueLast?: boolean; day?: RecallDay } = {}) {
  if (session.status === 'completed') return { state: 'completed', session } as const;
  if (!await database.wordbooks.get(session.wordbookId)) return { state: 'book-deleted', session } as const;
  if (settings.activeWordbookId !== session.wordbookId) return { state: 'book-changed', session } as const;
  if (recallSource(session.id, session.queue[0]?.task) === 'daily' && session.scope !== dailyRecallScope(settings)) {
    return { state: 'scope-changed', session } as const;
  }
  const checked = await reconcile(database, session, settings, at, options.day);
  if (checked.session.status === 'completed') return { state: 'completed', session: checked.session } as const;
  const { queue, position } = checked.session;
  if (!options.continueLast && queue[position].wordId === queue[position - 1]?.wordId) {
    return { state: 'awaiting-continuation', session: checked.session } as const;
  }
  return { state: 'ready', ...checked } as const;
}

export function complete(session: RecallSession, at: Date): RecallSession {
  return { ...session, status: 'completed', completedAt: +at, updatedAt: +at };
}

/** Only previously scored positions are kept in the prefix. A pending repeat there is a consolidation item. */
export function advance(session: RecallSession, rating: RecallRating, at: Date, duration: number): RecallSession {
  const { queue, position } = session;
  const item = queue[position];
  const repeat = rating === 'Again' || (rating === 'Hard' && queue.slice(0, position).some(row => row.wordId === item.wordId));
  const nextQueue = queue.slice();
  if (repeat) nextQueue.splice(position + 1 + consolidationGap, 0, item);
  const next = { ...session, position: position + 1, queue: nextQueue, updatedAt: +at,
    activeDurationMs: session.activeDurationMs + duration };
  return next.position === nextQueue.length ? complete(next, at) : next;
}

function gapBefore(history: RecallItem[], wordId: WordId) {
  const others = new Set<WordId>();
  for (let i = history.length - 1; i >= 0 && others.size < consolidationGap; i--) {
    if (history[i].wordId === wordId) return others.size;
    others.add(history[i].wordId);
  }
  return consolidationGap;
}

async function isSessionRepeat(database: WordFlowDatabase, sessionId: string, card: RecallCard | undefined) {
  if (!hasLearnedRecall(card) || card.fsrs.lastReviewAt === null ||
      (card.fsrs.state !== 'learning' && card.fsrs.state !== 'relearning')) return false;
  // Again/Hard spacing belongs to the saved session. A score elsewhere may have replaced that schedule.
  const rows = await database.recallReviews.where('[wordId+reviewedAt]').equals([card.wordId, card.fsrs.lastReviewAt]).toArray();
  return rows.every(row => row.sessionId === sessionId) && rows.some(row => row.rating === 'Again' || row.rating === 'Hard');
}

/** Reconcile only the unscored suffix; the scored prefix anchors operation keys and Again history. */
async function reconcile(database: WordFlowDatabase, session: RecallSession, settings: AppSettings, at: Date, snapshot?: RecallDay) {
  const history = session.queue.slice(0, session.position);
  const remaining = session.queue.slice(session.position);
  const seen = new Set(history.map(row => row.wordId));
  const ids = remaining.map(row => row.wordId);
  const cards = await database.recallCards.bulkGet(ids);
  const local = await database.wordbookMembers.bulkGet(ids.map(id => [session.wordbookId, id]));
  const crossBookMembers = new Set<WordId>();
  if (session.scope === 'allWordbooks') {
    const foreign = remaining.filter((_, i) => !local[i] && hasLearnedRecall(cards[i]));
    if (foreign.length) {
      const books = new Set(await database.wordbooks.toCollection().primaryKeys());
      await database.wordbookMembers.where('wordId').anyOf(foreign.map(row => row.wordId)).each(member => {
        if (books.has(member.wordbookId)) crossBookMembers.add(member.wordId);
      });
    }
  }
  const source = recallSource(session.id, session.queue[0]?.task);
  const day = source === 'daily' ? snapshot ?? await readRecallDay(database, settings, at) : null;
  const budget = day && { ...day.plan.remaining };
  const pending: RecallItem[] = [];
  for (const [i, row] of remaining.entries()) {
    if (!local[i] && !crossBookMembers.has(row.wordId)) continue;
    const card = cards[i];
    const repeat = seen.has(row.wordId);
    if (day && budget) {
      if (repeat && await isSessionRepeat(database, session.id, card)) {
        pending.push(row);
      } else {
        const task = dailyRecallTask(card, +at, day.dailyNewRatings);
        if (task !== null && takeDailyRecallSlot(row.wordId, task, day.done, budget)) {
          pending.push(task === row.task ? row : { ...row, task });
        }
      }
    } else if (repeat ? hasLearnedRecall(card) : source === 'selected') {
      const task = repeat ? row.task : selectedRecallTask(card, +at);
      pending.push(task === row.task ? row : { ...row, task });
    } else if (!repeat && selectedRecallTask(card, +at) === row.task) {
      pending.push(row);
    }
  }
  if (!pending.length) {
    return { session: complete({ ...session, queue: history }, at), card: undefined };
  }

  // Repair spacing if membership or another session removed an intervening word.
  let best = 0;
  let longest = gapBefore(history, pending[0].wordId);
  for (let i = 1; i < pending.length && longest < consolidationGap; i++) {
    const gap = gapBefore(history, pending[i].wordId);
    if (gap > longest) { best = i; longest = gap; }
  }
  if (best) pending.unshift(...pending.splice(best, 1));
  const changed = pending.length !== remaining.length || pending.some((row, i) => row !== remaining[i]);
  return { session: changed ? { ...session, queue: [...history, ...pending], updatedAt: +at } : session,
    card: cards[ids.indexOf(pending[0].wordId)] };
}

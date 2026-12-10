import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { runDataWrite, type DataGeneration } from './data-generation';
import { now } from '../lib/clock';
import { createFsrsAdapter, type FsrsAdapter } from '../lib/fsrs';
import {
  earlyRecallIdPrefix, maxRecallPresentationMs, recallSource, scoredRecallCard, selectedRecallIdPrefix, selectedRecallTask,
  type RecallSource,
} from '../lib/recall-policy';
import { studyDateAt } from '../lib/study-day';
import type { AppSettings, LearningScope, RecallCard, RecallRating, RecallReview, WordbookId, WordId } from '../types';
import {
  advance, findActiveDailyRecall, inspectRecallCheckpoint, recallSessionTables, requireRecallSession, type RecallSession,
} from './recall-checkpoint';
import { checkCurrentBook, RecallError, selectRecallQueue, type RecallItem } from './recall-queue';
import { readAppSettings } from './settings';

interface Presentation extends RecallItem {
  operationId: string;
  preview: ReturnType<FsrsAdapter['preview']>;
}
export type RecallSessionView = { session: RecallSession; source: RecallSource } & (
  | { state: 'ready'; current: Presentation }
  | { state: 'completed' | 'awaiting-continuation' | 'book-changed' | 'book-deleted' | 'scope-changed'; current: null }
);
export interface RecallScore {
  sessionId: string;
  operationId: string;
  rating: RecallRating;
  activeDurationMs?: number;
}

function operationId(session: RecallSession, card: RecallCard | undefined, retention: number) {
  const { wordId, task } = session.queue[session.position];
  const s = card?.fsrs;
  // Explicit field order makes the key stable after structured cloning or backup restoration.
  return JSON.stringify(['recall-v1', session.id, session.position, wordId, task, retention, s && [
    card.firstLearnedAt, card.learningCount, card.reviewCount, s.state, s.reps, s.lapses, s.dueAt,
    s.lastReviewAt, s.scheduledDays, s.elapsedDays, s.learningSteps, s.stability, s.difficulty,
  ]]);
}

export function createRecallSessionService(database: WordFlowDatabase, clock = now) {
  const tables = recallSessionTables(database);

  async function withScheduler<T>(generation: DataGeneration, work: (settings: AppSettings, adapter: FsrsAdapter, at: Date) => Promise<T>) {
    const initial = await readAppSettings(database);
    const adapter = await createFsrsAdapter(initial.desiredRetention);
    return runDataWrite(database, generation, tables, async () => {
      const settings = await readAppSettings(database);
      if (initial.desiredRetention !== settings.desiredRetention) throw new RecallError('settings-changed');
      return work(settings, adapter, clock());
    });
  }

  async function checkpoint(session: RecallSession, settings: AppSettings, at: Date, continueLast: boolean) {
    const checked = await inspectRecallCheckpoint(database, session, settings, at, { continueLast });
    if (checked.session !== session) await database.learningSessions.put(checked.session);
    return checked;
  }

  async function view(session: RecallSession, settings: AppSettings, adapter: FsrsAdapter, at: Date,
      continueLast = false): Promise<RecallSessionView> {
    const checked = await checkpoint(session, settings, at, continueLast);
    const source = recallSource(session.id, session.queue[0]?.task);
    if (checked.state !== 'ready') return { state: checked.state, session: checked.session, source, current: null };
    const item = checked.session.queue[checked.session.position];
    const fsrs = checked.card?.fsrs ?? adapter.newCard(item.wordId, at);
    return { state: 'ready', session: checked.session, source, current: { ...item,
      operationId: operationId(checked.session, checked.card, settings.desiredRetention),
      preview: adapter.preview(item.wordId, fsrs, at) } };
  }

  async function saveSession(wordbookId: WordbookId, scope: LearningScope, items: RecallItem[], source: RecallSource,
      settings: AppSettings, adapter: FsrsAdapter, at: Date) {
    if (!items.length) return null;
    const prefix = source === 'selected' ? selectedRecallIdPrefix : source === 'earlyReview' ? earlyRecallIdPrefix : '';
    const session: RecallSession = { id: prefix + crypto.randomUUID(), wordbookId, scope,
      studyDate: studyDateAt(at, settings.dayBoundaryMinutes), queue: items, position: 0, mode: 'recall', status: 'active',
      startedAt: +at, updatedAt: +at, completedAt: null, activeDurationMs: 0 };
    await database.learningSessions.add(session);
    return view(session, settings, adapter, at);
  }

  function startRecallSession(wordbookId: WordbookId, earlyWords?: readonly WordId[], generation: DataGeneration = 0) {
    return withScheduler(generation, async (settings, adapter, at) => {
      await checkCurrentBook(database, settings, wordbookId);
      if (earlyWords === undefined) {
        const existing = await findActiveDailyRecall(database, wordbookId, settings);
        if (existing?.mode === 'recall') {
          const restored = await view(existing, settings, adapter, at);
          if (restored.state !== 'completed') return restored;
        }
      }
      const selection = await selectRecallQueue(database, wordbookId, settings, adapter, at, { earlyWords });
      return saveSession(wordbookId, selection.scope, selection.items, earlyWords === undefined ? 'daily' : 'earlyReview',
        settings, adapter, at);
    });
  }

  function startSelectedRecallSession(wordbookId: WordbookId, wordIds: readonly WordId[], generation: DataGeneration = 0) {
    const ids = [...new Set(wordIds)];
    return withScheduler(generation, async (settings, adapter, at) => {
      await checkCurrentBook(database, settings, wordbookId);
      const [members, cards] = await Promise.all([
        database.wordbookMembers.bulkGet(ids.map(wordId => [wordbookId, wordId])), database.recallCards.bulkGet(ids),
      ]);
      const items = ids.flatMap((wordId, i) => members[i] ? [{ wordId, task: selectedRecallTask(cards[i], +at) }] : []);
      return saveSession(wordbookId, 'wordbook', items, 'selected', settings, adapter, at);
    });
  }

  function getRecallSession(id: string, generation: DataGeneration = 0) {
    return withScheduler(generation, async (settings, adapter, at) => view(await requireRecallSession(database, id), settings, adapter, at));
  }

  /** A deliberate user action may present a lone consolidation word again after the pause. */
  function resumeRecallSession(id: string, generation: DataGeneration = 0) {
    return withScheduler(generation, async (settings, adapter, at) => view(await requireRecallSession(database, id), settings, adapter, at, true));
  }

  async function rateRecall(input: RecallScore, generation: DataGeneration = 0): Promise<RecallReview> {
    const { sessionId, operationId: key, rating, activeDurationMs = 0 } = input;
    if (!['Again', 'Hard', 'Good', 'Easy'].includes(rating) ||
        !Number.isSafeInteger(activeDurationMs) || activeDurationMs < 0 || !key) {
      throw new RecallError('invalid-input');
    }
    return withScheduler(generation, async (settings, adapter, at) => {
      const session = await requireRecallSession(database, sessionId);
      const prior = await database.recallReviews.get(key);
      if (prior) {
        if (prior.sessionId === sessionId && prior.rating === rating) return prior;
        throw new RecallError('stale-operation');
      }
      const checked = await checkpoint(session, settings, at, true);
      if (checked.state !== 'ready' || operationId(checked.session, checked.card, settings.desiredRetention) !== key) {
        throw new RecallError('stale-operation');
      }
      const { wordId, task } = checked.session.queue[checked.session.position];
      const card = checked.card;
      const fsrs = adapter.review(wordId, card?.fsrs ?? adapter.newCard(wordId, at), rating, at);
      const review: RecallReview = { id: key, sessionId, wordId, task, rating,
        reviewedAt: +at, studyDate: studyDateAt(at, settings.dayBoundaryMinutes) };
      await database.recallCards.put(scoredRecallCard(card, review, fsrs));
      await database.recallReviews.add(review);
      await database.learningSessions.put(advance(checked.session, rating, at, Math.min(activeDurationMs, maxRecallPresentationMs)));
      return review;
    });
  }

  return { startRecallSession, startSelectedRecallSession, getRecallSession, resumeRecallSession, rateRecall };
}

export const { startRecallSession, startSelectedRecallSession, getRecallSession, resumeRecallSession, rateRecall } =
  createRecallSessionService(db);

import { Dexie } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { now } from '../lib/clock';
import { createFsrsAdapter, type FsrsAdapter } from '../lib/fsrs';
import { scoredRecallCard } from '../lib/recall-policy';
import { studyDateAt } from '../lib/study-day';
import type { AppSettings, RecallCard, RecallRating, RecallReview, WordbookId, WordId } from '../types';
import { advance, reconcile, type RecallSession } from './recall-checkpoint';
import { checkCurrentBook, queueTables, RecallError, selectRecallQueue, type RecallItem } from './recall-queue';
import { readAppSettings } from './settings';

interface Presentation extends RecallItem {
  operationId: string;
  preview: ReturnType<FsrsAdapter['preview']>;
}
export type RecallSessionView = { session: RecallSession } & (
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
  const tables = [...queueTables(database), database.learningSessions];

  async function withScheduler<T>(work: (settings: AppSettings, adapter: FsrsAdapter, at: Date) => Promise<T>) {
    const initial = await readAppSettings(database);
    const adapter = await createFsrsAdapter(initial.desiredRetention);
    return database.transaction('rw', tables, async () => {
      const settings = await readAppSettings(database);
      if (initial.desiredRetention !== settings.desiredRetention) throw new RecallError('settings-changed');
      return work(settings, adapter, clock());
    });
  }

  async function readSession(id: string) {
    const session = await database.learningSessions.get(id);
    if (session?.mode !== 'recall') throw new RecallError('session-not-found');
    return session;
  }

  async function checkpoint(session: RecallSession, settings: AppSettings, at: Date, continueLast: boolean) {
    if (session.status === 'completed') return { state: 'completed', session } as const;
    if (!await database.wordbooks.get(session.wordbookId)) return { state: 'book-deleted', session } as const;
    if (settings.activeWordbookId !== session.wordbookId) return { state: 'book-changed', session } as const;
    const scope = settings.reviewAcrossWordbooks ? 'allWordbooks' : 'wordbook';
    if (session.queue[0]?.task !== 'earlyReview' && session.scope !== scope) {
      return { state: 'scope-changed', session } as const;
    }
    const checked = await reconcile(database, session, settings, at);
    if (checked.session !== session) await database.learningSessions.put(checked.session);
    if (checked.session.status === 'completed') return { state: 'completed', session: checked.session } as const;
    const { queue, position } = checked.session;
    if (!continueLast && queue[position].wordId === queue[position - 1]?.wordId) {
      return { state: 'awaiting-continuation', session: checked.session } as const;
    }
    return { state: 'ready', ...checked } as const;
  }

  async function view(session: RecallSession, settings: AppSettings, adapter: FsrsAdapter, at: Date,
      continueLast = false): Promise<RecallSessionView> {
    const checked = await checkpoint(session, settings, at, continueLast);
    if (checked.state !== 'ready') return { state: checked.state, session: checked.session, current: null };
    const item = checked.session.queue[checked.session.position];
    const fsrs = checked.card?.fsrs ?? adapter.newCard(item.wordId, at);
    return { state: 'ready', session: checked.session, current: { ...item,
      operationId: operationId(checked.session, checked.card, settings.desiredRetention),
      preview: adapter.preview(item.wordId, fsrs, at) } };
  }

  function startRecallSession(wordbookId: WordbookId, earlyWords?: readonly WordId[]) {
    return withScheduler(async (settings, adapter, at) => {
      await checkCurrentBook(database, settings, wordbookId);
      if (earlyWords === undefined) {
        const scope = settings.reviewAcrossWordbooks ? 'allWordbooks' : 'wordbook';
        const prefix = [wordbookId, 'recall', scope, 'active'];
        const existing = await database.learningSessions.where('[wordbookId+mode+scope+status+updatedAt]')
          .between([...prefix, Dexie.minKey], [...prefix, Dexie.maxKey]).reverse()
          .filter(row => row.mode === 'recall' && row.queue[0]?.task !== 'earlyReview').first();
        if (existing?.mode === 'recall') {
          const restored = await view(existing, settings, adapter, at);
          if (restored.state !== 'completed') return restored;
        }
      }
      const selection = await selectRecallQueue(database, wordbookId, settings, adapter, at, earlyWords);
      if (!selection.items.length) return null;
      const session: RecallSession = { id: crypto.randomUUID(), wordbookId, scope: selection.scope,
        studyDate: selection.studyDate, queue: selection.items, position: 0, mode: 'recall', status: 'active',
        startedAt: +at, updatedAt: +at, completedAt: null, activeDurationMs: 0 };
      await database.learningSessions.add(session);
      return view(session, settings, adapter, at);
    });
  }

  function getRecallSession(id: string) {
    return withScheduler(async (settings, adapter, at) => view(await readSession(id), settings, adapter, at));
  }

  /** A deliberate user action may present a lone consolidation word again after the pause. */
  function resumeRecallSession(id: string) {
    return withScheduler(async (settings, adapter, at) => view(await readSession(id), settings, adapter, at, true));
  }

  async function rateRecall(input: RecallScore): Promise<RecallReview> {
    const { sessionId, operationId: key, rating, activeDurationMs = 0 } = input;
    if (!['Again', 'Hard', 'Good', 'Easy'].includes(rating) ||
        !Number.isSafeInteger(activeDurationMs) || activeDurationMs < 0 || !key) {
      throw new RecallError('invalid-input');
    }
    return withScheduler(async (settings, adapter, at) => {
      const session = await readSession(sessionId);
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
      await database.learningSessions.put(advance(checked.session, rating, at, activeDurationMs));
      return review;
    });
  }

  return { startRecallSession, getRecallSession, resumeRecallSession, rateRecall };
}

export const { startRecallSession, getRecallSession, resumeRecallSession, rateRecall } = createRecallSessionService(db);

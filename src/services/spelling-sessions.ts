import { Dexie } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { trackAppWrite } from '../lib/app-writes';
import { now } from '../lib/clock';
import { createFsrsAdapter } from '../lib/fsrs';
import { maxRecallPresentationMs } from '../lib/recall-policy';
import {
  compareSpelling, describeSpellingHint, isSpellingRequestId, matchesSpellingSubmission, normalizeSpellingAnswer,
  scoredSpellingCard, spellingOperationId, spellingRating, spellingSessionPrefix,
} from '../lib/spelling';
import { studyDateAt } from '../lib/study-day';
import { getWordSpelling } from '../lib/word-identity';
import type { AppSettings, SpellingReview, StudyDate, WordbookId, WordId } from '../types';
import {
  spellingHintKinds, type SpellingHintKind, type SpellingRequest, type SpellingSession, type SpellingTrainingOptions,
  type WordPronunciation,
} from '../types/spelling';
import { DataGenerationError, readDataGeneration, runDataWrite, type DataGeneration } from './data-generation';
import { readBriefWordTranslations, wordContentTables } from './dictionary-data';
import { readAppSettings } from './settings';
import {
  createSpellingQueueService, isDailySpellingCandidate, readSpellingDay, selectSpellingWords, spellingDayTables,
  spellingOptions, spellingQueueTables, SpellingError,
} from './spelling-queue';
import { summarizeSpellingReviews, type SpellingReviewTotals } from './spelling-stats';

export { SpellingError } from './spelling-queue';
export type { SpellingComparison, SpellingHint } from '../lib/spelling';
export type { DailySpellingPlan, SpellingCandidates } from './spelling-queue';
export type { SpellingStatistics, SpellingStatisticsOptions } from './spelling-stats';

export type StartSpelling = SpellingTrainingOptions & {
  requestId: string;
  wordbookId: WordbookId;
  studyDate: StudyDate;
};

export interface SpellingOperation {
  sessionId: string;
  operationId: string;
}

export interface SubmitSpelling extends SpellingOperation {
  answer: string;
  activeDurationMs?: number;
}

export interface SpellingSummary extends SpellingReviewTotals {
  session: SpellingSession;
}

export interface SpellingQuestion {
  wordId: WordId;
  operationId: string;
  hintsUsed: SpellingHintKind[];
  prompt: { kind: 'translation'; translation: string } |
    { kind: 'dictation'; pronunciation: WordPronunciation; fallback: 'translation-unavailable' | null };
}

export type SpellingSessionView = {
  session: SpellingSession;
  currentStudyDate: StudyDate;
  generation: DataGeneration;
} & (
  | { state: 'ready'; current: SpellingQuestion }
  | { state: 'completed' | 'book-changed' | 'book-deleted' | 'quota-reached'; current: null }
);

export interface SpellingRoundSnapshot {
  view: SpellingSessionView;
  summary: SpellingSummary | null;
  feedback: Awaited<ReturnType<typeof submitSpellingAnswer>> | null;
}

export function createSpellingRequestId() {
  return crypto.randomUUID();
}

function matchesRequest(saved: SpellingRequest | null | undefined, request: SpellingRequest) {
  return saved?.prompt === request.prompt && saved.selection === request.selection && saved.limit === request.limit &&
    saved.wordIds.length === request.wordIds.length && saved.wordIds.every((id, index) => request.wordIds[index] === id);
}

function advance(session: SpellingSession, position: number, at: number, activeDurationMs = 0): SpellingSession {
  const checkpoint = { ...session, position, updatedAt: at, activeDurationMs: session.activeDurationMs + activeDurationMs,
    spelling: { request: session.spelling?.request ?? null, hintsUsed: [] } };
  return position === session.queue.length
    ? { ...checkpoint, status: 'completed', completedAt: at }
    : { ...checkpoint, status: 'active', completedAt: null };
}

function feedback(review: SpellingReview & { submission: NonNullable<SpellingReview['submission']> }) {
  const expected = getWordSpelling(review.wordId);
  return { review, expected, comparison: compareSpelling(expected, review.submission.answer) };
}

function summarizeSession(session: SpellingSession, reviews: readonly SpellingReview[]): SpellingSummary {
  return { session, ...summarizeSpellingReviews(reviews), activeDurationMs: session.activeDurationMs };
}

export function createSpellingSessionService(database: WordFlowDatabase, clock = now, random = Math.random) {
  const checkpointTables = [...spellingDayTables(database), database.wordbooks, database.wordbookMembers,
    database.learningSessions, database.spellingCards, ...wordContentTables(database)];
  const startTables = [...spellingQueueTables(database), database.learningSessions];
  const queue = createSpellingQueueService(database, clock, random);

  async function requireSession(id: string) {
    const session = await database.learningSessions.get(id);
    if (session?.mode !== 'spelling') throw new SpellingError('session-not-found');
    return session;
  }

  async function context() {
    const settings = await readAppSettings(database);
    const at = clock();
    return { settings, at, studyDate: studyDateAt(at, settings.dayBoundaryMinutes) };
  }

  async function nextPosition(session: SpellingSession, at: Date, settings: AppSettings, studyDate: StudyDate) {
    const day = session.spelling?.request?.selection === 'daily' ? await readSpellingDay(database, settings, studyDate) : null;
    // Read bounded batches even when a large saved queue loses many members.
    for (let start = session.position; start < session.queue.length; start += 128) {
      const ids = session.queue.slice(start, start + 128);
      const members = session.scope === 'wordbook'
        ? await database.wordbookMembers.bulkGet(ids.map(wordId => [session.wordbookId, wordId]))
        : await database.wordbookMembers.where('wordId').anyOf(ids).toArray();
      const present = new Set(members.flatMap(member => member ? [member.wordId] : []));
      const cards = day ? await database.spellingCards.bulkGet(ids) : [];
      const index = ids.findIndex((wordId, index) => present.has(wordId) &&
        (!day || isDailySpellingCandidate(wordId, cards[index], +at, day.done)));
      if (index >= 0) return { position: start + index, quotaReached: day?.plan.remaining === 0 };
    }
    return { position: session.queue.length, quotaReached: false };
  }

  async function inspect(saved: SpellingSession, ctx: Awaited<ReturnType<typeof context>>,
      generation: DataGeneration): Promise<SpellingSessionView> {
    const { settings, at, studyDate } = ctx;
    const base = { session: saved, currentStudyDate: studyDate, generation, current: null };
    if (saved.status === 'completed') return { ...base, state: 'completed' };
    if (!await database.wordbooks.get(saved.wordbookId)) return { ...base, state: 'book-deleted' };
    if (settings.activeWordbookId !== saved.wordbookId) return { ...base, state: 'book-changed' };

    const { position, quotaReached } = await nextPosition(saved, at, settings, studyDate);
    const session = position === saved.position ? saved : advance(saved, position, +at);
    if (session.status === 'completed') return { ...base, session, state: 'completed' };
    if (quotaReached) return { ...base, session, state: 'quota-reached' };

    const wordId = session.queue[position];
    const pron = { wordId, accent: settings.pronunciation };
    const dictation = (session.spelling?.request?.prompt ?? session.spellingMode) === 'dictation';
    const [translation] = dictation ? [] : await readBriefWordTranslations(database, [wordId]);
    const prompt: SpellingQuestion['prompt'] = translation
      ? { kind: 'translation', translation }
      : { kind: 'dictation', pronunciation: pron, fallback: dictation ? null : 'translation-unavailable' };
    return { ...base, session, state: 'ready', current: { wordId, prompt, operationId: spellingOperationId(session.id, position),
      hintsUsed: session.spelling?.hintsUsed ?? [] } };
  }

  const startSpellingSession = trackAppWrite(async (input: StartSpelling, generation: DataGeneration) => {
    const request = spellingOptions(input);
    const { requestId, wordbookId, studyDate } = input;
    if (!isSpellingRequestId(requestId)) throw new SpellingError('invalid-input');
    const id = spellingSessionPrefix + requestId;
    const initialRetention = request.selection === 'daily' ? (await readAppSettings(database)).desiredRetention : null;
    const adapter = initialRetention === null ? null : await createFsrsAdapter(initialRetention);
    return runDataWrite(database, generation, startTables, async () => {
      const ctx = await context();
      const prior = await database.learningSessions.get(id);
      if (prior) {
        if (prior.mode !== 'spelling' || prior.wordbookId !== wordbookId || prior.studyDate !== studyDate ||
            !matchesRequest(prior.spelling?.request, request)) throw new SpellingError('request-conflict');
        return inspect(prior, ctx, generation);
      }
      if (ctx.settings.activeWordbookId !== wordbookId || !await database.wordbooks.get(wordbookId)) {
        throw new SpellingError('book-changed');
      }
      if (ctx.studyDate !== studyDate) throw new SpellingError('study-date-changed');
      if (adapter && initialRetention !== ctx.settings.desiredRetention) throw new SpellingError('settings-changed');
      const orphaned = await database.spellingReviews.where('sessionId').equals(id).first();
      if (orphaned) throw new SpellingError('request-conflict');
      const day = await readSpellingDay(database, ctx.settings, studyDate);
      const { wordIds } = await selectSpellingWords(database, wordbookId, request, day, ctx.at, adapter, random);
      if (!wordIds.length) return null;
      const session: SpellingSession = { id, wordbookId, studyDate, scope: 'wordbook', mode: 'spelling', spellingMode: request.prompt,
        queue: wordIds, position: 0, status: 'active', completedAt: null, startedAt: +ctx.at, updatedAt: +ctx.at,
        activeDurationMs: 0, spelling: { request, hintsUsed: [] } };
      await database.learningSessions.add(session);
      return inspect(session, ctx, generation);
    });
  });

  const getSpellingSession = (id: string) => database.transaction('r', [database.runtimeState, ...checkpointTables], async () =>
    inspect(await requireSession(id), await context(), await readDataGeneration(database)));

  function reviewsInSession(id: string) {
    return database.spellingReviews.where('[sessionId+reviewedAt]')
      .between([id, Dexie.minKey], [id, Dexie.maxKey], true, true);
  }

  const getSpellingRoundSnapshot = (id: string, generation: DataGeneration,
      feedbackOperationId?: string): Promise<SpellingRoundSnapshot> =>
    database.transaction('r', [database.runtimeState, ...checkpointTables], async () => {
      if (await readDataGeneration(database) !== generation) throw new DataGenerationError('generation-changed');
      const session = await requireSession(id);
      const ctx = await context();
      const view = await inspect(session, ctx, generation);
      const summaryReviews = view.state === 'completed' || view.state === 'book-deleted'
        ? await reviewsInSession(id).toArray() : null;
      const summary = summaryReviews ? summarizeSession(session, summaryReviews) : null;
      const snapshot = { view, summary, feedback: null };
      if (!feedbackOperationId || view.state === 'book-changed' || view.state === 'book-deleted') return snapshot;
      // inspect preserves completed sessions before checking the wordbook.
      if (session.status === 'completed' &&
          (ctx.settings.activeWordbookId !== session.wordbookId || !await database.wordbooks.get(session.wordbookId))) return snapshot;

      const review = await database.spellingReviews.get(feedbackOperationId);
      if (!review || review.id !== feedbackOperationId || !matchesSpellingSubmission(review, session)) return snapshot;

      // An advancing checkpoint can skip unscored words. Review position orders scores even if the device clock changes.
      const isLater = (row: SpellingReview) => (row.submission?.position ?? -1) > review.submission.position;
      const hasLater = summaryReviews ? summaryReviews.some(isLater) : session.position > review.submission.position + 1 &&
        Boolean(await reviewsInSession(id).filter(isLater).first());
      return hasLater ? snapshot : { ...snapshot, feedback: feedback(review) };
    });

  // All hints and answers are written immediately. Leaving has the same reconciliation contract as reopening.
  const resumeSpellingSession = trackAppWrite((id: string, generation: DataGeneration) =>
    runDataWrite(database, generation, checkpointTables, async () => {
      const saved = await requireSession(id);
      const view = await inspect(saved, await context(), generation);
      if (saved !== view.session) await database.learningSessions.put(view.session);
      return view;
    }));

  const listResumableSpellingSessions = () => database.transaction('r',
    [database.runtimeState, database.settings, database.wordbooks, database.learningSessions], async () => {
      const { activeWordbookId: id } = await readAppSettings(database);
      const generation = await readDataGeneration(database);
      if (id === null || !await database.wordbooks.get(id)) return { generation, sessions: [] };
      const sessions = await database.learningSessions.where('[wordbookId+mode+scope+status]')
        .anyOf([id, 'spelling', 'wordbook', 'active'], [id, 'spelling', 'allWordbooks', 'active'])
        .sortBy('updatedAt');
      return { generation, sessions: sessions.reverse().filter((row): row is SpellingSession => row.mode === 'spelling') };
    });

  function requireQuestion(view: SpellingSessionView, operationId: string) {
    if (view.state === 'quota-reached' && operationId === spellingOperationId(view.session.id, view.session.position)) {
      throw new SpellingError('quota-reached');
    }
    if (view.state !== 'ready' || view.current.operationId !== operationId) throw new SpellingError('stale-operation');
    return view.current;
  }

  const getSpellingHint = trackAppWrite(({ sessionId, operationId }: SpellingOperation, kind: SpellingHintKind, generation: DataGeneration) => {
    if (!spellingHintKinds.includes(kind)) throw new SpellingError('invalid-input');
    return runDataWrite(database, generation, checkpointTables, async () => {
      const saved = await requireSession(sessionId);
      const ctx = await context();
      const view = await inspect(saved, ctx, generation);
      const question = requireQuestion(view, operationId);
      let hintsUsed = question.hintsUsed;
      if (!hintsUsed.includes(kind)) {
        hintsUsed = [...hintsUsed, kind];
        const spelling = { request: view.session.spelling?.request ?? null, hintsUsed };
        const next: SpellingSession = { ...view.session, spelling, updatedAt: +ctx.at };
        await database.learningSessions.put(next);
      }
      return { operationId, hint: describeSpellingHint(getWordSpelling(question.wordId), kind), hintsUsed };
    });
  });

  const submitSpellingAnswer = trackAppWrite(async (input: SubmitSpelling, generation: DataGeneration) => {
    const { sessionId, operationId, answer, activeDurationMs = 0 } = input;
    if (!sessionId || !operationId || typeof answer !== 'string' || Object.hasOwn(input, 'rating') ||
        !Number.isSafeInteger(activeDurationMs) || activeDurationMs < 0) throw new SpellingError('invalid-input');
    const initial = await readAppSettings(database);
    const adapter = await createFsrsAdapter(initial.desiredRetention);
    const review = await runDataWrite(database, generation, checkpointTables, async () => {
      const prior = await database.spellingReviews.get(operationId);
      if (prior) {
        if (prior.sessionId !== sessionId || !matchesSpellingSubmission(prior, await database.learningSessions.get(sessionId)) ||
            normalizeSpellingAnswer(prior.submission.answer) !== normalizeSpellingAnswer(answer)) {
          throw new SpellingError('stale-operation');
        }
        return { ...prior, submission: prior.submission };
      }
      const ctx = await context();
      if (ctx.settings.desiredRetention !== initial.desiredRetention) throw new SpellingError('settings-changed');
      const view = await inspect(await requireSession(sessionId), ctx, generation);
      const { wordId, hintsUsed } = requireQuestion(view, operationId);
      const { session } = view;
      const card = await database.spellingCards.get(wordId);
      const correct = normalizeSpellingAnswer(answer) === normalizeSpellingAnswer(getWordSpelling(wordId));
      const rating = spellingRating(correct, hintsUsed.length !== 0);
      const fsrs = adapter.review(wordId, card?.fsrs ?? adapter.newCard(wordId, ctx.at), rating, ctx.at);
      const submission = { position: session.position, answer, hintsUsed,
        source: session.spelling?.request?.selection === 'daily' ? 'daily' as const : 'selected' as const,
        activeDurationMs: Math.min(activeDurationMs, maxRecallPresentationMs) };
      const review = { id: operationId, wordId, sessionId, studyDate: ctx.studyDate, reviewedAt: +ctx.at, rating, submission };
      await database.spellingCards.put(scoredSpellingCard(wordId, card, rating, fsrs));
      await database.spellingReviews.add(review);
      await database.learningSessions.put(advance(session, session.position + 1, +ctx.at, submission.activeDurationMs));
      return review;
    });
    return feedback(review);
  });

  const getSpellingSummary = (id: string): Promise<SpellingSummary> =>
    database.transaction('r', [database.learningSessions, database.spellingReviews], async () => {
      const session = await requireSession(id);
      return summarizeSession(session, await reviewsInSession(id).toArray());
    });

  return { ...queue, startSpellingSession, getSpellingSession, getSpellingRoundSnapshot, getSpellingHint, submitSpellingAnswer,
    resumeSpellingSession, leaveSpellingSession: resumeSpellingSession, listResumableSpellingSessions, getSpellingSummary };
}

export const { startSpellingSession, getSpellingSession, getSpellingRoundSnapshot, getSpellingHint, submitSpellingAnswer, resumeSpellingSession,
  leaveSpellingSession, listResumableSpellingSessions, getSpellingSummary } = createSpellingSessionService(db);
export { getDailySpellingPlan, getSpellingCandidates, updateDailySpellingPlan } from './spelling-queue';
export { getSpellingStatistics } from './spelling-stats';

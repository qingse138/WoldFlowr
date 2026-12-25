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
import { isSpellingSessionAbandoned, isSpellingSessionCompleted } from '../lib/session-state';
import { studyDateAt } from '../lib/study-day';
import { getWordSpelling } from '../lib/word-identity';
import type { AppSettings, SpellingRating, SpellingReview, StudyDate, Timestamp, WordbookId, WordId } from '../types';
import {
  spellingHintKinds, type SpellingHintKind, type SpellingPrompt, type SpellingRequest, type SpellingSession, type SpellingTrainingOptions,
  type WordPronunciation,
} from '../types/spelling';
import { DataGenerationError, readDataGeneration, runDataWrite, type DataGeneration } from './data-generation';
import { readBriefWordTranslations, readWordSummaries, wordContentTables } from './dictionary-data';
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
  | { state: 'completed' | 'abandoned' | 'book-changed' | 'book-deleted' | 'quota-reached'; current: null }
);

export interface SpellingRoundSnapshot {
  view: SpellingSessionView;
  summary: SpellingSummary | null;
  feedback: Awaited<ReturnType<typeof submitSpellingAnswer>> | null;
}

export interface SpellingRoundAnsweredItem {
  reviewId: string;
  wordId: WordId;
  word: string | null;
  phonetic: string;
  translation: string;
  resolved: boolean;
  rating: SpellingRating;
  reviewedAt: Timestamp;
  studyDate: StudyDate;
  position: number | null;
  prompt: SpellingPrompt | null;
  hintsUsed: SpellingHintKind[];
  source: 'daily' | 'selected' | null;
  inWordbook: boolean;
}

export interface SpellingRoundMistakeItem {
  wordId: WordId;
  word: string | null;
  phonetic: string;
  translation: string;
  resolved: boolean;
  againCount: number;
  reviewCount: number;
  latestRating: SpellingRating;
  ratings: SpellingRating[];
  firstAgainAt: Timestamp;
  lastReviewedAt: Timestamp;
  inWordbook: boolean;
  canPracticeWithTranslation: boolean;
  canPracticeWithDictation: boolean;
}

export interface SpellingRoundReview {
  sessionId: string;
  wordbookId: WordbookId;
  wordbookName: string | null;
  wordbookExists: boolean;
  isActiveWordbook: boolean;
  studyDate: StudyDate;
  currentStudyDate: StudyDate;
  generation: DataGeneration;
  sessionStatus: SpellingSession['status'];
  prompt: SpellingPrompt;
  totalReviewCount: number;
  uniqueAnsweredCount: number;
  totalMistakeReviewCount: number;
  uniqueMistakeWordCount: number;
  answered: SpellingRoundAnsweredItem[];
  mistakes: SpellingRoundMistakeItem[];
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
    if (isSpellingSessionCompleted(saved)) return { ...base, state: 'completed' };
    if (isSpellingSessionAbandoned(saved)) return { ...base, state: 'abandoned' };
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
      const summaryReviews = view.state === 'completed' || view.state === 'abandoned' || view.state === 'book-deleted'
        ? await reviewsInSession(id).toArray() : null;
      const summary = summaryReviews ? summarizeSession(session, summaryReviews) : null;
      const snapshot = { view, summary, feedback: null };
      if (!feedbackOperationId || view.state === 'abandoned' || view.state === 'book-changed' || view.state === 'book-deleted') {
        return snapshot;
      }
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

  const getSpellingRoundReview = (
    id: string,
    expectedGeneration?: DataGeneration,
  ): Promise<SpellingRoundReview> =>
    database.transaction(
      'r',
      [
        database.runtimeState,
        database.settings,
        database.wordbooks,
        database.wordbookMembers,
        database.learningSessions,
        database.spellingReviews,
        ...wordContentTables(database),
      ],
      async () => {
        const generation = await readDataGeneration(database);
        if (expectedGeneration !== undefined && generation !== expectedGeneration) {
          throw new DataGenerationError('generation-changed');
        }
        const session = await requireSession(id);
        const { settings, studyDate: currentStudyDate } = await context();
        const [wordbook, rawReviews] = await Promise.all([
          database.wordbooks.get(session.wordbookId),
          reviewsInSession(id).toArray(),
        ]);
        const wordbookExists = Boolean(wordbook);
        const isActiveWordbook = wordbookExists && settings.activeWordbookId === session.wordbookId;
        const prompt: SpellingPrompt =
          session.spelling?.request?.prompt ??
          (session.spellingMode === 'dictation' ? 'dictation' : 'translation');

        const sortedReviews = [...rawReviews].sort((left, right) => {
          const leftPos = left.submission?.position;
          const rightPos = right.submission?.position;
          if (leftPos !== undefined && rightPos !== undefined && leftPos !== rightPos) {
            return leftPos - rightPos;
          }
          if (left.reviewedAt !== right.reviewedAt) return left.reviewedAt - right.reviewedAt;
          return left.id < right.id ? -1 : Number(left.id > right.id);
        });

        const uniqueWordIds = [...new Set(sortedReviews.map(row => row.wordId))];
        const [summaries, memberRows] = await Promise.all([
          readWordSummaries(database, uniqueWordIds),
          wordbookExists && uniqueWordIds.length > 0
            ? database.wordbookMembers.bulkGet(uniqueWordIds.map(wordId => [session.wordbookId, wordId]))
            : Promise.resolve([]),
        ]);
        const memberSet = new Set<WordId>();
        memberRows.forEach((member, index) => {
          if (member) memberSet.add(uniqueWordIds[index]);
        });

        const answered: SpellingRoundAnsweredItem[] = sortedReviews.map(row => {
          const info = summaries.get(row.wordId);
          return {
            reviewId: row.id,
            wordId: row.wordId,
            word: info?.word ?? null,
            phonetic: info?.phonetic ?? '',
            translation: info?.translation ?? '',
            resolved: info?.resolved ?? false,
            rating: row.rating,
            reviewedAt: row.reviewedAt,
            studyDate: row.studyDate,
            position: row.submission?.position ?? null,
            prompt: session.spelling?.request?.prompt ??
              (session.spellingMode === 'dictation' ? 'dictation' : session.spellingMode === 'translation' ? 'translation' : null),
            hintsUsed: row.submission ? [...row.submission.hintsUsed] : [],
            source: row.submission?.source ?? null,
            inWordbook: memberSet.has(row.wordId),
          };
        });

        let totalMistakeReviewCount = 0;
        const mistakeOrder: WordId[] = [];
        const wordAggregate = new Map<WordId, {
          againCount: number;
          reviewCount: number;
          latestRating: SpellingRating;
          ratings: SpellingRating[];
          firstAgainAt: Timestamp | null;
          lastReviewedAt: Timestamp;
        }>();

        for (const row of sortedReviews) {
          let entry = wordAggregate.get(row.wordId);
          if (!entry) {
            entry = {
              againCount: 0,
              reviewCount: 0,
              latestRating: row.rating,
              ratings: [],
              firstAgainAt: null,
              lastReviewedAt: row.reviewedAt,
            };
            wordAggregate.set(row.wordId, entry);
          }
          entry.reviewCount += 1;
          entry.latestRating = row.rating;
          entry.ratings.push(row.rating);
          entry.lastReviewedAt = Math.max(entry.lastReviewedAt, row.reviewedAt);
          if (row.rating === 'Again') {
            totalMistakeReviewCount += 1;
            entry.againCount += 1;
            if (entry.firstAgainAt === null) {
              entry.firstAgainAt = row.reviewedAt;
              mistakeOrder.push(row.wordId);
            }
          }
        }

        const mistakes: SpellingRoundMistakeItem[] = mistakeOrder.map(wordId => {
          const agg = wordAggregate.get(wordId)!;
          const info = summaries.get(wordId);
          const resolved = info?.resolved ?? false;
          const translation = info?.translation ?? '';
          const inWordbook = memberSet.has(wordId);
          return {
            wordId,
            word: info?.word ?? null,
            phonetic: info?.phonetic ?? '',
            translation,
            resolved,
            againCount: agg.againCount,
            reviewCount: agg.reviewCount,
            latestRating: agg.latestRating,
            ratings: agg.ratings,
            firstAgainAt: agg.firstAgainAt!,
            lastReviewedAt: agg.lastReviewedAt,
            inWordbook,
            canPracticeWithTranslation: wordbookExists && inWordbook && resolved && translation.length > 0,
            canPracticeWithDictation: wordbookExists && inWordbook && resolved,
          };
        });

        return {
          sessionId: session.id,
          wordbookId: session.wordbookId,
          wordbookName: wordbook?.name ?? null,
          wordbookExists,
          isActiveWordbook,
          studyDate: session.studyDate,
          currentStudyDate,
          generation,
          sessionStatus: session.status,
          prompt,
          totalReviewCount: sortedReviews.length,
          uniqueAnsweredCount: uniqueWordIds.length,
          totalMistakeReviewCount,
          uniqueMistakeWordCount: mistakes.length,
          answered,
          mistakes,
        };
      },
    );

  return { ...queue, startSpellingSession, getSpellingSession, getSpellingRoundSnapshot, getSpellingHint, submitSpellingAnswer,
    resumeSpellingSession, leaveSpellingSession: resumeSpellingSession, listResumableSpellingSessions, getSpellingSummary,
    getSpellingRoundReview };
}

export const { startSpellingSession, getSpellingSession, getSpellingRoundSnapshot, getSpellingHint, submitSpellingAnswer, resumeSpellingSession,
  leaveSpellingSession, listResumableSpellingSessions, getSpellingSummary, getSpellingRoundReview } = createSpellingSessionService(db);
export { getDailySpellingPlan, getSpellingCandidates, updateDailySpellingPlan } from './spelling-queue';
export { getSpellingStatistics } from './spelling-stats';

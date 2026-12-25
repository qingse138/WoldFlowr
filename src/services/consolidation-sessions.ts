import { Dexie } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { trackAppWrite } from '../lib/app-writes';
import { now } from '../lib/clock';
import { consolidationOperationId } from '../lib/consolidation-policy';
import { consolidationGap, maxRecallPresentationMs } from '../lib/recall-policy';
import {
  isConsolidationSessionAbandoned,
  isConsolidationSessionActive,
  isConsolidationSessionCompleted,
} from '../lib/session-state';
import { studyDateAt } from '../lib/study-day';
import { getWordSpelling } from '../lib/word-identity';
import type { AppSettings, RecallRating, StudyDate, Timestamp, WordbookId, WordId } from '../types';
import type { ConsolidationQueueItem, ConsolidationRating, ConsolidationSession } from '../types/consolidation';
import {
  consolidationCandidateTables, ConsolidationError, consolidationOptions, createConsolidationCandidateService,
  readConsolidationCandidates, type ConsolidationOptions,
} from './consolidation-candidates';
import { DataGenerationError, readDataGeneration, runDataWrite, type DataGeneration } from './data-generation';
import { readWordSummaries, wordContentTables } from './dictionary-data';
import { readAppSettings } from './settings';
import { scanStatisticsRows, statisticsBatchSize } from './statistics-batches';

export { ConsolidationError, getConsolidationCandidates } from './consolidation-candidates';

export interface StartConsolidation extends ConsolidationOptions {
  wordbookId: WordbookId;
  studyDate: StudyDate;
}

export interface ScoreConsolidation {
  sessionId: string;
  operationId: string;
  rating: RecallRating;
  activeDurationMs?: number;
}

export type ConsolidationView = {
  session: ConsolidationSession;
  currentStudyDate: StudyDate;
  generation: DataGeneration;
} & (
  | { state: 'ready'; current: ConsolidationQueueItem & { word: string; operationId: string } }
  | { state: 'awaiting-continuation'; current: null; continuationOperationId: string }
  | { state: 'completed' | 'abandoned' | 'no-pending-words' | 'book-changed' | 'book-deleted'; current: null }
);

export interface ConsolidationRoundWordItem {
  wordId: WordId;
  word: string | null;
  phonetic: string;
  translation: string;
  resolved: boolean;
  ratingCount: number;
  latestRating: RecallRating;
  ratings: RecallRating[];
  lastRatedAt: Timestamp;
  inPending: boolean;
  isRepeating: boolean;
  isCurrent: boolean;
}

export interface ConsolidationRoundRatingItem {
  id: string;
  wordId: WordId;
  word: string | null;
  position: number;
  rating: RecallRating;
  studyDate: StudyDate;
  ratedAt: Timestamp;
  activeDurationMs: number;
}

export interface ConsolidationRoundReview {
  sessionId: string;
  wordbookId: WordbookId;
  studyDate: StudyDate;
  generation: DataGeneration;
  scoredCount: number;
  uniqueWordCount: number;
  words: ConsolidationRoundWordItem[];
  ratings: ConsolidationRoundRatingItem[];
}

function requestPrefix(requestId: string) {
  if (typeof requestId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(requestId)) {
    throw new ConsolidationError('invalid-input');
  }
  return `consolidation:request:${requestId}:`;
}

async function repeatRequestKey(requestId: string, previousId: string) {
  const prefix = requestPrefix(requestId);
  // Keep the key bounded even when the preceding round already uses a request key.
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(previousId));
  const source = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
  return { prefix, id: `${prefix}next:${source}` };
}

function consolidationTally() {
  const ratings: Record<RecallRating, number> = { Again: 0, Hard: 0, Good: 0, Easy: 0 };
  const words = new Set<WordId>();
  let scoredCount = 0;
  let activeDurationMs = 0;
  return {
    add(row: ConsolidationRating) {
      ratings[row.rating]++;
      scoredCount++;
      activeDurationMs += row.activeDurationMs;
      words.add(row.wordId);
    },
    totals: () => ({ ratings, scoredCount, activeDurationMs, uniqueWordCount: words.size }),
  };
}

function totals(rows: readonly ConsolidationRating[]) {
  const tally = consolidationTally();
  for (const row of rows) tally.add(row);
  return tally.totals();
}

export function createConsolidationService(database: WordFlowDatabase, clock = now, random = Math.random) {
  const checkpointTables = [database.settings, database.wordbooks, database.wordbookMembers, database.recallCards,
    database.consolidationSessions, database.consolidationRatings];
  const startTables = [...consolidationCandidateTables(database), database.consolidationSessions, database.consolidationRatings];
  const candidateService = createConsolidationCandidateService(database, clock, random);

  async function requireSession(id: string) {
    const session = await database.consolidationSessions.get(id);
    if (!session) throw new ConsolidationError('session-not-found');
    return session;
  }

  async function context() {
    const settings = await readAppSettings(database);
    const at = clock();
    return { settings, at: +at, studyDate: studyDateAt(at, settings.dayBoundaryMinutes) };
  }

  function sessionRatings(id: string) {
    return database.consolidationRatings.where('[sessionId+position]')
      .between([id, Dexie.minKey], [id, Dexie.maxKey], true, true);
  }

  async function restoreSpacing(session: ConsolidationSession, pending: WordId[]) {
    if (pending.length < 2 || !session.repeating.includes(pending[0]) || pending[0] === session.continuedWordId) return;
    const gapByWord = new Map<WordId, number>();
    await sessionRatings(session.id).reverse().until(() => gapByWord.size === consolidationGap).each(({ wordId }) => {
      if (!gapByWord.has(wordId)) gapByWord.set(wordId, gapByWord.size);
    });
    let best = 0;
    let largestGap = gapByWord.get(pending[0]) ?? consolidationGap;
    for (let index = 1; index < pending.length && largestGap < consolidationGap; index++) {
      const gap = gapByWord.get(pending[index]) ?? consolidationGap;
      if (gap <= largestGap) continue;
      best = index;
      largestGap = gap;
    }
    if (best > 0) pending.unshift(...pending.splice(best, 1));
  }

  async function inspect(session: ConsolidationSession, settings: AppSettings, studyDate: StudyDate,
      generation: DataGeneration): Promise<ConsolidationView> {
    const base = { session, currentStudyDate: studyDate, generation };
    if (isConsolidationSessionCompleted(session)) return { ...base, state: 'completed', current: null };
    if (isConsolidationSessionAbandoned(session)) return { ...base, state: 'abandoned', current: null };
    if (!await database.wordbooks.get(session.wordbookId)) return { ...base, state: 'book-deleted', current: null };
    if (settings.activeWordbookId !== session.wordbookId) return { ...base, state: 'book-changed', current: null };

    const snapshot = new Map(session.snapshot.map(item => [item.wordId, item]));
    const [members, cards] = await Promise.all([
      database.wordbookMembers.bulkGet(session.pending.map(id => [session.wordbookId, id])),
      database.recallCards.bulkGet(session.pending),
    ]);
    const pending = session.pending.filter((id, index) => members[index] && cards[index] &&
      cards[index].firstLearnedAt === snapshot.get(id)?.firstLearnedAt);
    // A removed member or reset card can shorten an originally valid gap.
    await restoreSpacing(session, pending);
    const eligible = new Set(pending);
    const adjusted = pending.length === session.pending.length && pending[0] === session.pending[0] ? session
      : { ...session, pending, repeating: session.repeating.filter(id => eligible.has(id)),
        continuedWordId: session.continuedWordId === pending[0] ? session.continuedWordId : null };
    const wordId = pending[0];
    if (!wordId) return { ...base, session: adjusted, state: 'no-pending-words', current: null };
    const operationId = consolidationOperationId(session.id, session.position, wordId);
    if (wordId === session.lastWordId && wordId !== adjusted.continuedWordId) {
      return { ...base, session: adjusted, state: 'awaiting-continuation', current: null, continuationOperationId: operationId };
    }
    return { ...base, session: adjusted, state: 'ready', current: { ...snapshot.get(wordId)!, word: getWordSpelling(wordId), operationId } };
  }

  async function readStartRequest(key?: { prefix: string; id: string }) {
    if (!key) return undefined;
    const prior = await database.consolidationSessions.where('id').startsWith(key.prefix).first();
    return { id: key.id, prior };
  }

  async function start(input: StartConsolidation, generation: DataGeneration, request?: { id: string; prior?: ConsolidationSession }) {
    const { settings, at, studyDate } = await context();
    const options = consolidationOptions(input);
    const prior = request?.prior;
    if (prior) {
      if (prior.id !== request.id || prior.wordbookId !== input.wordbookId || prior.studyDate !== input.studyDate ||
          prior.selection !== options.selection || prior.order !== options.order) throw new ConsolidationError('request-conflict');
      return inspect(prior, settings, studyDate, generation);
    }
    if (input.wordbookId !== settings.activeWordbookId || !await database.wordbooks.get(input.wordbookId)) {
      throw new ConsolidationError('book-changed');
    }
    if (input.studyDate !== studyDate) throw new ConsolidationError('study-date-changed');
    const snapshot = await readConsolidationCandidates(database, settings, studyDate, options, random);
    if (snapshot.length === 0) return null;
    const session: ConsolidationSession = { ...options, id: request?.id ?? `consolidation:${crypto.randomUUID()}`, wordbookId: input.wordbookId,
      studyDate, snapshot, pending: snapshot.map(item => item.wordId), repeating: [], position: 0, lastWordId: null,
      continuedWordId: null, startedAt: at, updatedAt: at, completedAt: null, activeDurationMs: 0 };
    await database.consolidationSessions.add(session);
    return inspect(session, settings, studyDate, generation);
  }

  const startConsolidationSession = trackAppWrite((input: StartConsolidation, generation: DataGeneration, requestId?: string) => {
    const prefix = requestId === undefined ? undefined : requestPrefix(requestId);
    const request = prefix === undefined ? undefined : { prefix, id: `${prefix}start` };
    return runDataWrite(database, generation, startTables, async () => start(input, generation, await readStartRequest(request)));
  });

  const getConsolidationSession = (id: string) => database.transaction('r', [database.runtimeState, ...checkpointTables], async () => {
    const { settings, studyDate } = await context();
    return inspect(await requireSession(id), settings, studyDate, await readDataGeneration(database));
  });

  const listResumableConsolidationSessions = () => database.transaction('r',
    [database.settings, database.consolidationSessions], async () => {
      const { activeWordbookId } = await readAppSettings(database);
      if (activeWordbookId === null) return [];
      return database.consolidationSessions.where('[wordbookId+studyDate+updatedAt]')
        .between([activeWordbookId, '', Dexie.minKey], [activeWordbookId, '\uffff', Dexie.maxKey], true, true)
        .reverse().filter(row => isConsolidationSessionActive(row)).toArray();
    });

  const resumeConsolidationSession = trackAppWrite((id: string, generation: DataGeneration, continueOperationId?: string) =>
    runDataWrite(database, generation, checkpointTables, async () => {
      const { settings, at, studyDate } = await context();
      const saved = await requireSession(id);
      const view = await inspect(saved, settings, studyDate, generation);
      let next = view.session;
      if (continueOperationId !== undefined) {
        if (view.state === 'ready' && view.current.operationId === continueOperationId && saved.continuedWordId === view.current.wordId) {
          return view;
        }
        if (view.state !== 'awaiting-continuation' || view.continuationOperationId !== continueOperationId) {
          throw new ConsolidationError('stale-operation');
        }
        next = { ...next, continuedWordId: next.pending[0] };
      } else if (view.state === 'no-pending-words') {
        next = { ...next, completedAt: at };
      }
      if (next === saved) return view;
      next = { ...next, updatedAt: at };
      await database.consolidationSessions.put(next);
      return inspect(next, settings, studyDate, generation);
    }));

  const rateConsolidation = trackAppWrite((input: ScoreConsolidation, generation: DataGeneration) => {
    const { sessionId, operationId, rating, activeDurationMs = 0 } = input;
    if (!['Again', 'Hard', 'Good', 'Easy'].includes(rating) || !operationId ||
        !Number.isSafeInteger(activeDurationMs) || activeDurationMs < 0) throw new ConsolidationError('invalid-input');
    return runDataWrite(database, generation, checkpointTables, async () => {
      const prior = await database.consolidationRatings.get(operationId);
      if (prior) {
        if (prior.sessionId === sessionId && prior.rating === rating) return prior;
        throw new ConsolidationError('stale-operation');
      }
      const { settings, at, studyDate } = await context();
      const view = await inspect(await requireSession(sessionId), settings, studyDate, generation);
      if (view.state !== 'ready' || view.current.operationId !== operationId) throw new ConsolidationError('stale-operation');
      const { session, current: { wordId } } = view;
      const row: ConsolidationRating = { id: operationId, sessionId, wordId, position: session.position, rating,
        studyDate, ratedAt: at, activeDurationMs: Math.min(activeDurationMs, maxRecallPresentationMs) };
      const pending = session.pending.slice(1);
      const repeating = new Set(session.repeating);
      if (rating === 'Again' || (rating === 'Hard' && repeating.has(wordId))) {
        pending.splice(consolidationGap, 0, wordId);
        repeating.add(wordId);
      } else {
        repeating.delete(wordId);
      }
      await database.consolidationRatings.add(row);
      await database.consolidationSessions.put({ ...session, pending, repeating: [...repeating], position: session.position + 1,
        lastWordId: wordId, continuedWordId: null, updatedAt: at, completedAt: pending.length === 0 ? at : null,
        activeDurationMs: session.activeDurationMs + row.activeDurationMs });
      return row;
    });
  });

  const getConsolidationSummary = (id: string) => database.transaction('r',
    [database.consolidationSessions, database.consolidationRatings], async () => {
      const session = await requireSession(id);
      const history = await sessionRatings(id).toArray();
      return { session, ...totals(history) };
    });

  const getConsolidationRoundReview = (
    id: string,
    expectedGeneration?: DataGeneration,
  ): Promise<ConsolidationRoundReview> =>
    database.transaction(
      'r',
      [
        database.runtimeState,
        database.consolidationSessions,
        database.consolidationRatings,
        ...wordContentTables(database),
      ],
      async () => {
        const generation = await readDataGeneration(database);
        if (expectedGeneration !== undefined && generation !== expectedGeneration) {
          throw new DataGenerationError('generation-changed');
        }
        const session = await requireSession(id);
        const history = await sessionRatings(id).toArray();
        const uniqueWordIds = [...new Set(history.map(row => row.wordId))];
        const summaries = await readWordSummaries(database, uniqueWordIds);
        const pendingSet = new Set(session.pending);
        const repeatingSet = new Set(session.repeating);
        const activeSession = isConsolidationSessionActive(session);
        const currentWordId = activeSession ? (session.pending[0] ?? null) : null;

        const ratings: ConsolidationRoundRatingItem[] = history.map(row => ({
          id: row.id,
          wordId: row.wordId,
          word: summaries.get(row.wordId)?.word ?? null,
          position: row.position,
          rating: row.rating,
          studyDate: row.studyDate,
          ratedAt: row.ratedAt,
          activeDurationMs: row.activeDurationMs,
        }));

        const order: WordId[] = [];
        const byWord = new Map<WordId, {
          ratingCount: number;
          latestRating: RecallRating;
          ratings: RecallRating[];
          lastRatedAt: Timestamp;
        }>();

        for (const row of history) {
          let agg = byWord.get(row.wordId);
          if (!agg) {
            agg = {
              ratingCount: 0,
              latestRating: row.rating,
              ratings: [],
              lastRatedAt: row.ratedAt,
            };
            byWord.set(row.wordId, agg);
            order.push(row.wordId);
          }
          agg.ratingCount += 1;
          agg.latestRating = row.rating;
          agg.ratings.push(row.rating);
          agg.lastRatedAt = Math.max(agg.lastRatedAt, row.ratedAt);
        }

        const words: ConsolidationRoundWordItem[] = order.map(wordId => {
          const agg = byWord.get(wordId)!;
          const info = summaries.get(wordId);
          return {
            wordId,
            word: info?.word ?? null,
            phonetic: info?.phonetic ?? '',
            translation: info?.translation ?? '',
            resolved: info?.resolved ?? false,
            ratingCount: agg.ratingCount,
            latestRating: agg.latestRating,
            ratings: agg.ratings,
            lastRatedAt: agg.lastRatedAt,
            inPending: activeSession && pendingSet.has(wordId),
            isRepeating: activeSession && repeatingSet.has(wordId),
            isCurrent: currentWordId === wordId,
          };
        });

        return {
          sessionId: session.id,
          wordbookId: session.wordbookId,
          studyDate: session.studyDate,
          generation,
          scoredCount: history.length,
          uniqueWordCount: order.length,
          words,
          ratings,
        };
      },
    );

  const startNewConsolidationRound = trackAppWrite(async (id: string, generation: DataGeneration, requestId?: string) => {
    const key = requestId === undefined ? undefined : await repeatRequestKey(requestId, id);
    return runDataWrite(database, generation, startTables, async () => {
      const request = await readStartRequest(key);
      if (request?.prior && request.prior.id !== request.id) throw new ConsolidationError('request-conflict');
      const previous = await requireSession(id);
      if (isConsolidationSessionAbandoned(previous)) throw new ConsolidationError('round-abandoned');
      if (!isConsolidationSessionCompleted(previous)) throw new ConsolidationError('round-active');
      return start(previous, generation, request);
    });
  });

  async function getConsolidationDailyStats(from: StudyDate, through: StudyDate) {
    if (from > through) throw new ConsolidationError('invalid-input');
    const ratings = database.consolidationRatings;
    return database.transaction('r', ratings, async () => {
      const days = new Map<StudyDate, { tally: ReturnType<typeof consolidationTally>; rounds: Set<string> }>();
      function add(row: ConsolidationRating) {
        const day = days.get(row.studyDate) ?? { tally: consolidationTally(), rounds: new Set<string>() };
        day.tally.add(row);
        day.rounds.add(row.sessionId);
        days.set(row.studyDate, day);
      }

      const selected = ratings.where('studyDate').between(from, through, true, true);
      if (await selected.count() <= statisticsBatchSize) {
        (await selected.toArray()).forEach(add);
      } else {
        // Primary keys uniquely identify a continuation point even when a single study day spans batches.
        await scanStatisticsRows(ratings, row => row.id, row => {
          if (row.studyDate >= from && row.studyDate <= through) add(row);
        });
      }
      return [...days.keys()].sort().map(studyDate => {
        const { tally, rounds } = days.get(studyDate)!;
        return { studyDate, ...tally.totals(), roundCount: rounds.size };
      });
    });
  }

  return { ...candidateService, startConsolidationSession, getConsolidationSession, listResumableConsolidationSessions,
    resumeConsolidationSession, rateConsolidation, getConsolidationSummary, getConsolidationRoundReview,
    startNewConsolidationRound, getConsolidationDailyStats };
}

export const { startConsolidationSession, getConsolidationSession, listResumableConsolidationSessions,
  resumeConsolidationSession, rateConsolidation, getConsolidationSummary, getConsolidationRoundReview,
  startNewConsolidationRound, getConsolidationDailyStats } =
  createConsolidationService(db);

import { Dexie } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { trackAppWrite } from '../lib/app-writes';
import { now } from '../lib/clock';
import { createSignatureHasher } from '../lib/export-format';
import {
  isConsolidationSessionAbandoned,
  isConsolidationSessionActive,
  isConsolidationSessionCompleted,
  isSpellingSessionAbandoned,
  isSpellingSessionCompleted,
} from '../lib/session-state';
import { studyDateAt } from '../lib/study-day';
import type {
  AppSettings,
  LearningSession,
  RecallCard,
  SpellingCard,
  SpellingReview,
  StudyDate,
  Wordbook,
  WordbookId,
  WordbookMember,
  WordId,
} from '../types';
import type { ConsolidationRating, ConsolidationSession } from '../types/consolidation';
import type {
  AbandonSessionPreview,
  AbandonSessionPreviewRequest,
  AbandonSessionResult,
  ConfirmAbandonSessionInput,
  SessionAbandonErrorCode,
  SessionAbandonKind,
  UnfinishedConsolidationAvailability,
  UnfinishedConsolidationSessionItem,
  UnfinishedConsolidationSessionList,
  UnfinishedSpellingAvailability,
  UnfinishedSpellingSessionItem,
  UnfinishedSpellingSessionList,
} from '../types/session-abandon';
import type { SpellingPrompt, SpellingSession } from '../types/spelling';
import { DataGenerationError, readDataGeneration, runDataWrite, type DataGeneration } from './data-generation';
import { readAppSettings } from './settings';
import { isDailySpellingCandidate, readSpellingDay, spellingDayTables } from './spelling-queue';

export type {
  AbandonSessionPreview,
  AbandonSessionPreviewRequest,
  AbandonSessionResult,
  ConfirmAbandonSessionInput,
  SessionAbandonErrorCode,
  SessionAbandonKind,
  UnfinishedConsolidationAvailability,
  UnfinishedConsolidationSessionItem,
  UnfinishedConsolidationSessionList,
  UnfinishedSpellingAvailability,
  UnfinishedSpellingSessionItem,
  UnfinishedSpellingSessionList,
} from '../types/session-abandon';

export class SessionAbandonError extends Error {
  constructor(
    readonly code: SessionAbandonErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'SessionAbandonError';
  }
}

const BULK_CHUNK_SIZE = 1_000;
const MAX_VALID_TIMESTAMP = 8_640_000_000_000_000;

function isValidTimestamp(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    Math.abs(value) <= MAX_VALID_TIMESTAMP
  );
}

function resolveAbandonTimestamp(clock: () => Date, lowerBounds: readonly number[]): number {
  const rawDate = clock();
  if (!(rawDate instanceof Date)) {
    throw new SessionAbandonError('invalid-input', '系统时钟返回了无效时间，无法安全记录放弃时间。');
  }
  const clockMs = rawDate.getTime();
  if (!isValidTimestamp(clockMs)) {
    throw new SessionAbandonError('invalid-input', '系统时钟返回了非法时间戳，无法安全记录放弃时间。');
  }
  let resolved = clockMs;
  for (const bound of lowerBounds) {
    if (!isValidTimestamp(bound)) {
      throw new SessionAbandonError('invalid-input', '轮次已有时间戳异常，无法安全记录放弃时间。');
    }
    if (bound > resolved) {
      resolved = bound;
    }
  }
  return resolved;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeKind(value: unknown): SessionAbandonKind {
  if (value === 'spelling' || value === 'consolidation') {
    return value;
  }
  throw new SessionAbandonError('invalid-input', '轮次类型参数无效。');
}

function normalizeSessionId(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new SessionAbandonError('invalid-input', '轮次标识参数无效。');
  }
  return value;
}

function normalizeGenerationParam(value: unknown, required: false): DataGeneration | undefined;
function normalizeGenerationParam(value: unknown, required: true): DataGeneration;
function normalizeGenerationParam(value: unknown, required: boolean): DataGeneration | undefined {
  if (value === undefined) {
    if (required) {
      throw new SessionAbandonError('invalid-input', '缺少有效的数据代次参数。');
    }
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new SessionAbandonError('invalid-input', '数据代次参数无效。');
  }
  return value;
}

function normalizeConfirmInput(
  input: unknown,
  expectedKind: SessionAbandonKind,
): ConfirmAbandonSessionInput {
  if (!isPlainObject(input)) {
    throw new SessionAbandonError('invalid-input', '放弃确认请求参数无效。');
  }
  const kind = normalizeKind(input.kind);
  if (kind !== expectedKind) {
    throw new SessionAbandonError('invalid-input', '放弃轮次类型与目标操作不匹配。');
  }
  const sessionId = normalizeSessionId(input.sessionId);
  if (
    input.confirmed !== true ||
    typeof input.confirmation !== 'string' ||
    input.confirmation.trim().length === 0
  ) {
    throw new SessionAbandonError('confirmation-required', '请先核对影响范围并明确确认放弃此轮练习。');
  }
  return {
    kind,
    sessionId,
    confirmation: input.confirmation,
    confirmed: true,
  };
}

async function bulkGetChunked<Row, Key>(
  getter: (keys: Key[]) => Promise<Array<Row | undefined>>,
  keys: readonly Key[],
): Promise<Array<Row | undefined>> {
  if (keys.length === 0) return [];
  const results: Array<Row | undefined> = new Array(keys.length);
  for (let start = 0; start < keys.length; start += BULK_CHUNK_SIZE) {
    const end = Math.min(start + BULK_CHUNK_SIZE, keys.length);
    const slice = await getter(keys.slice(start, end) as Key[]);
    for (let i = 0; i < slice.length; i++) {
      results[start + i] = slice[i];
    }
  }
  return results;
}

function sortSpellingReviewsDeterministically(reviews: readonly SpellingReview[]): SpellingReview[] {
  return [...reviews].sort((left, right) => {
    const leftPos = left.submission?.position ?? -1;
    const rightPos = right.submission?.position ?? -1;
    if (leftPos !== rightPos) return leftPos - rightPos;
    if (left.reviewedAt !== right.reviewedAt) return left.reviewedAt - right.reviewedAt;
    return compareStrings(left.id, right.id);
  });
}

function sortConsolidationRatingsDeterministically(
  ratings: readonly ConsolidationRating[],
): ConsolidationRating[] {
  return [...ratings].sort(
    (left, right) =>
      left.position - right.position ||
      left.ratedAt - right.ratedAt ||
      compareStrings(left.id, right.id),
  );
}

interface DailySpellingCardSnapshot {
  wordId: WordId;
  card: SpellingCard | null;
}

interface SpellingTargetEligibility {
  wordbookExists: boolean;
  memberEligibleFlags: boolean[];
  memberEligibleWordIds: WordId[];
  dailyCardSnapshots: DailySpellingCardSnapshot[];
  cardByWordId: Map<WordId, SpellingCard | undefined>;
}

/**
 * Reinforced structured snapshot hash for spelling session abandonment.
 * Covers persisted generation, session identity, origin wordbook existence/name,
 * full ordered queue targets, ordered remaining-target membership eligibility
 * (and per-target persisted spellingCard state for daily sessions), persisted cursor,
 * request metadata, hints, duration, and actual persisted review progress.
 * Deliberately excludes activeWordbookId, current clock/studyDate, dailyPlans, and unrelated records.
 */
function hashSpellingAbandonConfirmation(params: {
  generation: DataGeneration;
  session: SpellingSession;
  wordbookExists: boolean;
  wordbookName: string | null;
  reviews: readonly SpellingReview[];
  memberEligibleFlags: readonly boolean[];
  memberEligibleWordIds: readonly WordId[];
  dailyCardSnapshots: readonly DailySpellingCardSnapshot[];
}): string {
  const {
    generation,
    session,
    wordbookExists,
    wordbookName,
    reviews,
    memberEligibleFlags,
    memberEligibleWordIds,
    dailyCardSnapshots,
  } = params;
  const sortedReviews = sortSpellingReviewsDeterministically(reviews);
  const uniqueAnswered = new Set(sortedReviews.map(row => row.wordId));
  const hasher = createSignatureHasher();

  hasher.fieldString('abandon-session:spelling:v2');
  hasher.fieldNumber(generation);
  hasher.fieldString(session.id);
  hasher.fieldString(session.wordbookId);
  hasher.fieldBoolean(wordbookExists);
  hasher.fieldNullableString(wordbookName);
  hasher.fieldString(session.studyDate);
  hasher.fieldString(session.scope);
  hasher.fieldString(session.spellingMode);
  hasher.fieldString(session.status);
  hasher.fieldNumber(session.position);
  hasher.fieldNumber(session.startedAt);
  hasher.fieldNumber(session.updatedAt);
  hasher.fieldNumber(session.activeDurationMs);
  hasher.fieldStringArray(session.queue);

  hasher.fieldNumber(memberEligibleFlags.length);
  for (const eligible of memberEligibleFlags) {
    hasher.fieldBoolean(eligible);
  }
  hasher.fieldStringArray(memberEligibleWordIds);

  hasher.fieldNumber(dailyCardSnapshots.length);
  for (const entry of dailyCardSnapshots) {
    hasher.fieldString(entry.wordId);
    if (entry.card) {
      hasher.fieldBoolean(true);
      hasher.fieldString(entry.card.status);
      hasher.fieldNumber(entry.card.consecutiveFirstTryWithoutHints);
      hasher.fieldString(entry.card.fsrs.state);
      hasher.fieldNumber(entry.card.fsrs.reps);
      hasher.fieldNumber(entry.card.fsrs.lapses);
      hasher.fieldNumber(entry.card.fsrs.lastReviewAt);
      hasher.fieldNumber(entry.card.fsrs.dueAt);
    } else {
      hasher.fieldBoolean(false);
    }
  }

  if (session.spelling) {
    hasher.fieldBoolean(true);
    hasher.fieldStringArray(session.spelling.hintsUsed);
    if (session.spelling.request) {
      hasher.fieldBoolean(true);
      hasher.fieldString(session.spelling.request.prompt);
      hasher.fieldString(session.spelling.request.selection);
      hasher.fieldNumber(session.spelling.request.limit);
      hasher.fieldStringArray(session.spelling.request.wordIds);
    } else {
      hasher.fieldBoolean(false);
    }
  } else {
    hasher.fieldBoolean(false);
  }

  hasher.fieldNumber(sortedReviews.length);
  hasher.fieldNumber(uniqueAnswered.size);
  for (const row of sortedReviews) {
    hasher.fieldString(row.id);
    hasher.fieldString(row.wordId);
    hasher.fieldString(row.studyDate);
    hasher.fieldNumber(row.reviewedAt);
    hasher.fieldString(row.rating);
    hasher.fieldNumber(row.submission?.position ?? null);
    hasher.fieldNullableString(row.submission?.source ?? null);
    hasher.fieldNumber(row.submission?.activeDurationMs ?? null);
    hasher.fieldStringArray(row.submission ? row.submission.hintsUsed : null);
  }

  return hasher.digest();
}

/**
 * Reinforced structured snapshot hash for consolidation session abandonment.
 * Covers persisted generation, session identity, origin wordbook existence/name,
 * full ordered snapshot targets, full ordered pending and repeating arrays,
 * ordered actionable pending eligibility (membership + recallCard.firstLearnedAt match),
 * cursor/continuation state, duration, and actual ratings.
 * Deliberately excludes activeWordbookId, current clock/studyDate, and unrelated records.
 */
function hashConsolidationAbandonConfirmation(params: {
  generation: DataGeneration;
  session: ConsolidationSession;
  wordbookExists: boolean;
  wordbookName: string | null;
  eligiblePending: readonly WordId[];
  ratings: readonly ConsolidationRating[];
}): string {
  const { generation, session, wordbookExists, wordbookName, eligiblePending, ratings } = params;
  const sortedRatings = sortConsolidationRatingsDeterministically(ratings);
  const uniqueWords = new Set(sortedRatings.map(row => row.wordId));
  const hasher = createSignatureHasher();

  hasher.fieldString('abandon-session:consolidation:v2');
  hasher.fieldNumber(generation);
  hasher.fieldString(session.id);
  hasher.fieldString(session.wordbookId);
  hasher.fieldBoolean(wordbookExists);
  hasher.fieldNullableString(wordbookName);
  hasher.fieldString(session.studyDate);
  hasher.fieldString(session.selection);
  hasher.fieldString(session.order);
  hasher.fieldNumber(session.position);
  hasher.fieldNumber(session.startedAt);
  hasher.fieldNumber(session.updatedAt);
  hasher.fieldNumber(session.completedAt);
  hasher.fieldNumber(session.abandonedAt ?? null);
  hasher.fieldNumber(session.activeDurationMs);
  hasher.fieldNullableString(session.lastWordId);
  hasher.fieldNullableString(session.continuedWordId);

  hasher.fieldNumber(session.snapshot.length);
  for (const item of session.snapshot) {
    hasher.fieldString(item.wordId);
    hasher.fieldNumber(item.firstLearnedAt);
    hasher.fieldStringArray(item.tasks);
  }

  hasher.fieldStringArray(session.pending);
  hasher.fieldStringArray(session.repeating);
  hasher.fieldStringArray(eligiblePending);

  hasher.fieldNumber(sortedRatings.length);
  hasher.fieldNumber(uniqueWords.size);
  for (const row of sortedRatings) {
    hasher.fieldString(row.id);
    hasher.fieldString(row.wordId);
    hasher.fieldNumber(row.position);
    hasher.fieldString(row.studyDate);
    hasher.fieldNumber(row.ratedAt);
    hasher.fieldString(row.rating);
    hasher.fieldNumber(row.activeDurationMs);
  }

  return hasher.digest();
}

function compareUnfinishedItems(
  left: { isActiveWordbook: boolean; wordbookExists: boolean; updatedAt: number; sessionId: string },
  right: { isActiveWordbook: boolean; wordbookExists: boolean; updatedAt: number; sessionId: string },
): number {
  if (left.isActiveWordbook !== right.isActiveWordbook) return left.isActiveWordbook ? -1 : 1;
  if (left.wordbookExists !== right.wordbookExists) return left.wordbookExists ? -1 : 1;
  if (left.updatedAt !== right.updatedAt) return right.updatedAt - left.updatedAt;
  return compareStrings(left.sessionId, right.sessionId);
}

function spellingPromptOf(session: SpellingSession): SpellingPrompt {
  return session.spelling?.request?.prompt ??
    (session.spellingMode === 'dictation' ? 'dictation' : 'translation');
}

export function createSessionAbandonService(database: WordFlowDatabase, clock: () => Date = now) {
  const spellingReadTables = [
    database.runtimeState,
    ...spellingDayTables(database),
    database.wordbooks,
    database.wordbookMembers,
    database.spellingCards,
    database.learningSessions,
  ];

  const consolidationReadTables = [
    database.runtimeState,
    database.settings,
    database.wordbooks,
    database.wordbookMembers,
    database.recallCards,
    database.consolidationSessions,
    database.consolidationRatings,
  ];

  const spellingWriteTables = [
    database.wordbooks,
    database.wordbookMembers,
    database.spellingCards,
    database.learningSessions,
    database.spellingReviews,
  ];

  const consolidationWriteTables = [
    database.wordbooks,
    database.wordbookMembers,
    database.recallCards,
    database.consolidationSessions,
    database.consolidationRatings,
  ];

  function readSpellingSessionReviews(sessionId: string): Promise<SpellingReview[]> {
    return database.spellingReviews
      .where('[sessionId+reviewedAt]')
      .between([sessionId, Dexie.minKey], [sessionId, Dexie.maxKey], true, true)
      .toArray();
  }

  function readConsolidationSessionRatings(sessionId: string): Promise<ConsolidationRating[]> {
    return database.consolidationRatings
      .where('[sessionId+position]')
      .between([sessionId, Dexie.minKey], [sessionId, Dexie.maxKey], true, true)
      .toArray();
  }

  async function readAnyBookMemberRowsChunked(wordIds: readonly WordId[]): Promise<WordbookMember[]> {
    if (wordIds.length === 0) return [];
    const rows: WordbookMember[] = [];
    for (let start = 0; start < wordIds.length; start += BULK_CHUNK_SIZE) {
      const slice = wordIds.slice(start, Math.min(start + BULK_CHUNK_SIZE, wordIds.length));
      const chunk = await database.wordbookMembers.where('wordId').anyOf(slice).toArray();
      rows.push(...chunk);
    }
    return rows;
  }

  async function readLiveBooksForSpellingSession(
    session: SpellingSession,
  ): Promise<Map<WordbookId, Wordbook>> {
    if (session.scope === 'allWordbooks') {
      const books = await database.wordbooks.toArray();
      return new Map<WordbookId, Wordbook>(books.map(book => [book.id, book]));
    }
    const book = await database.wordbooks.get(session.wordbookId);
    return new Map<WordbookId, Wordbook>(book ? [[book.id, book]] : []);
  }

  /**
   * Shared in-transaction spelling target eligibility calculation used by
   * listUnfinishedSpellingSessions, previewAbandonSession, and abandonSpellingSession.
   */
  async function readSpellingEligibility(
    sessions: readonly SpellingSession[],
    liveBooks: ReadonlyMap<WordbookId, Wordbook>,
  ): Promise<Map<string, SpellingTargetEligibility>> {
    const wordbookMemberKeys: Array<[WordbookId, WordId]> = [];
    const wordbookMemberKeySet = new Set<string>();
    const anyBookWordIdSet = new Set<WordId>();
    const dailyCardWordIdSet = new Set<WordId>();

    for (const session of sessions) {
      if (!liveBooks.has(session.wordbookId)) continue;
      const remaining = session.queue.slice(Math.max(0, session.position));
      const isDaily = session.spelling?.request?.selection === 'daily';
      for (const wordId of remaining) {
        if (session.scope === 'wordbook') {
          const composite = `${session.wordbookId}\0${wordId}`;
          if (!wordbookMemberKeySet.has(composite)) {
            wordbookMemberKeySet.add(composite);
            wordbookMemberKeys.push([session.wordbookId, wordId]);
          }
        } else {
          anyBookWordIdSet.add(wordId);
        }
        if (isDaily) {
          dailyCardWordIdSet.add(wordId);
        }
      }
    }

    const anyBookWordIds = [...anyBookWordIdSet];
    const dailyCardWordIds = [...dailyCardWordIdSet];

    const [wordbookMembers, anyBookMemberRows, dailyCards] = await Promise.all([
      bulkGetChunked(
        keys => database.wordbookMembers.bulkGet(keys),
        wordbookMemberKeys,
      ),
      readAnyBookMemberRowsChunked(anyBookWordIds),
      bulkGetChunked(
        keys => database.spellingCards.bulkGet(keys),
        dailyCardWordIds,
      ),
    ]);

    const presentByBookKey = new Set<string>();
    wordbookMembers.forEach((member, index) => {
      if (member) {
        const [bookId, wordId] = wordbookMemberKeys[index];
        presentByBookKey.add(`${bookId}\0${wordId}`);
      }
    });

    const presentAnyLiveBook = new Set<WordId>();
    for (const member of anyBookMemberRows) {
      if (liveBooks.has(member.wordbookId)) {
        presentAnyLiveBook.add(member.wordId);
      }
    }

    const spellingCardMap = new Map<WordId, SpellingCard | undefined>();
    dailyCardWordIds.forEach((wordId, index) => {
      spellingCardMap.set(wordId, dailyCards[index]);
    });

    const bySession = new Map<string, SpellingTargetEligibility>();
    for (const session of sessions) {
      const wordbookExists = liveBooks.has(session.wordbookId);
      const remaining = session.queue.slice(Math.max(0, session.position));
      const isDaily = session.spelling?.request?.selection === 'daily';
      const memberEligibleFlags: boolean[] = [];
      const memberEligibleWordIds: WordId[] = [];
      const dailyCardSnapshots: DailySpellingCardSnapshot[] = [];

      for (const wordId of remaining) {
        const eligible = wordbookExists && (
          session.scope === 'wordbook'
            ? presentByBookKey.has(`${session.wordbookId}\0${wordId}`)
            : presentAnyLiveBook.has(wordId)
        );
        memberEligibleFlags.push(eligible);
        if (eligible) {
          memberEligibleWordIds.push(wordId);
          if (isDaily) {
            dailyCardSnapshots.push({
              wordId,
              card: spellingCardMap.get(wordId) ?? null,
            });
          }
        }
      }

      bySession.set(session.id, {
        wordbookExists,
        memberEligibleFlags,
        memberEligibleWordIds,
        dailyCardSnapshots,
        cardByWordId: spellingCardMap,
      });
    }

    return bySession;
  }

  /**
   * Shared in-transaction consolidation target eligibility calculation used by
   * listUnfinishedConsolidationSessions, previewAbandonSession, and abandonConsolidationSession.
   */
  async function readConsolidationEligibility(
    sessions: readonly ConsolidationSession[],
    liveBooks: ReadonlyMap<WordbookId, Wordbook>,
  ): Promise<Map<string, WordId[]>> {
    const memberKeys: Array<[WordbookId, WordId]> = [];
    const memberKeySet = new Set<string>();
    const recallCardWordIdSet = new Set<WordId>();

    for (const session of sessions) {
      if (!liveBooks.has(session.wordbookId)) continue;
      for (const wordId of session.pending) {
        const composite = `${session.wordbookId}\0${wordId}`;
        if (!memberKeySet.has(composite)) {
          memberKeySet.add(composite);
          memberKeys.push([session.wordbookId, wordId]);
        }
        recallCardWordIdSet.add(wordId);
      }
    }

    const recallCardWordIds = [...recallCardWordIdSet];
    const [members, recallCards] = await Promise.all([
      bulkGetChunked(keys => database.wordbookMembers.bulkGet(keys), memberKeys),
      bulkGetChunked(keys => database.recallCards.bulkGet(keys), recallCardWordIds),
    ]);

    const presentByBookKey = new Set<string>();
    members.forEach((member, index) => {
      if (member) {
        const [bookId, wordId] = memberKeys[index];
        presentByBookKey.add(`${bookId}\0${wordId}`);
      }
    });

    const recallCardMap = new Map<WordId, RecallCard | undefined>();
    recallCardWordIds.forEach((wordId, index) => {
      recallCardMap.set(wordId, recallCards[index]);
    });

    const bySession = new Map<string, WordId[]>();
    for (const session of sessions) {
      const wordbookExists = liveBooks.has(session.wordbookId);
      const snapshotByWord = new Map(session.snapshot.map(item => [item.wordId, item]));
      const validPending: WordId[] = [];
      if (wordbookExists) {
        for (const wordId of session.pending) {
          if (!presentByBookKey.has(`${session.wordbookId}\0${wordId}`)) continue;
          const card = recallCardMap.get(wordId);
          const expectedFirstLearnedAt = snapshotByWord.get(wordId)?.firstLearnedAt;
          if (!card || expectedFirstLearnedAt === undefined || card.firstLearnedAt !== expectedFirstLearnedAt) {
            continue;
          }
          validPending.push(wordId);
        }
      }
      bySession.set(session.id, validPending);
    }

    return bySession;
  }

  async function buildUnfinishedSpellingItems(
    sessions: readonly SpellingSession[],
    settings: AppSettings,
    at: Date,
    currentStudyDate: StudyDate,
    liveBooks: ReadonlyMap<WordbookId, Wordbook>,
  ): Promise<{
    items: UnfinishedSpellingSessionItem[];
    reviewsBySession: Map<string, SpellingReview[]>;
    eligibilityBySession: Map<string, SpellingTargetEligibility>;
  }> {
    const reviewsBySession = new Map<string, SpellingReview[]>();
    if (sessions.length === 0) {
      return { items: [], reviewsBySession, eligibilityBySession: new Map() };
    }

    const hasDaily = sessions.some(row => row.spelling?.request?.selection === 'daily');
    const [dailyContext, allSessionReviews, eligibilityBySession] = await Promise.all([
      hasDaily ? readSpellingDay(database, settings, currentStudyDate) : Promise.resolve(null),
      Promise.all(sessions.map(row => readSpellingSessionReviews(row.id))),
      readSpellingEligibility(sessions, liveBooks),
    ]);

    sessions.forEach((row, index) => {
      reviewsBySession.set(row.id, allSessionReviews[index]);
    });

    const items: UnfinishedSpellingSessionItem[] = sessions.map(session => {
      const book = liveBooks.get(session.wordbookId) ?? null;
      const wordbookExists = book !== null;
      const isActiveWordbook = wordbookExists && settings.activeWordbookId === session.wordbookId;
      const reviews = reviewsBySession.get(session.id) ?? [];
      const uniqueWords = new Set(reviews.map(row => row.wordId));
      const startPos = Math.max(0, session.position);
      const remaining = session.queue.slice(startPos);
      const isDaily = session.spelling?.request?.selection === 'daily';
      const eligibility = eligibilityBySession.get(session.id)!;

      let actionableRemainingCount = 0;
      if (wordbookExists) {
        for (const wordId of eligibility.memberEligibleWordIds) {
          if (isDaily && dailyContext) {
            if (!isDailySpellingCandidate(wordId, eligibility.cardByWordId.get(wordId), +at, dailyContext.done)) {
              continue;
            }
          }
          actionableRemainingCount += 1;
        }
      }

      let availabilityState: UnfinishedSpellingAvailability;
      if (!wordbookExists) {
        availabilityState = 'book-deleted';
      } else if (!isActiveWordbook) {
        availabilityState = 'book-changed';
      } else if (actionableRemainingCount === 0) {
        availabilityState = 'no-pending-words';
      } else if (isDaily && dailyContext?.plan.remaining === 0) {
        availabilityState = 'quota-reached';
      } else {
        availabilityState = 'ready';
      }

      return {
        sessionId: session.id,
        wordbookId: session.wordbookId,
        wordbookName: book?.name ?? null,
        wordbookExists,
        isActiveWordbook,
        studyDate: session.studyDate,
        currentStudyDate,
        isPastStudyDate: session.studyDate !== currentStudyDate,
        prompt: spellingPromptOf(session),
        selection: session.spelling?.request?.selection ?? null,
        scope: session.scope,
        position: session.position,
        queueLength: session.queue.length,
        scoredCount: reviews.length,
        uniqueAnsweredCount: uniqueWords.size,
        remainingCount: remaining.length,
        actionableRemainingCount,
        hintsUsedCount: session.spelling?.hintsUsed.length ?? 0,
        availabilityState,
        activeDurationMs: session.activeDurationMs,
        startedAt: session.startedAt,
        updatedAt: session.updatedAt,
        canResumeDirectly: wordbookExists && isActiveWordbook,
      };
    });

    items.sort(compareUnfinishedItems);
    return { items, reviewsBySession, eligibilityBySession };
  }

  async function buildUnfinishedConsolidationItems(
    sessions: readonly ConsolidationSession[],
    settings: AppSettings,
    currentStudyDate: StudyDate,
    liveBooks: ReadonlyMap<WordbookId, Wordbook>,
  ): Promise<{
    items: UnfinishedConsolidationSessionItem[];
    ratingsBySession: Map<string, ConsolidationRating[]>;
    eligiblePendingBySession: Map<string, WordId[]>;
  }> {
    const ratingsBySession = new Map<string, ConsolidationRating[]>();
    if (sessions.length === 0) {
      return { items: [], ratingsBySession, eligiblePendingBySession: new Map() };
    }

    const [allSessionRatings, eligiblePendingBySession] = await Promise.all([
      Promise.all(sessions.map(row => readConsolidationSessionRatings(row.id))),
      readConsolidationEligibility(sessions, liveBooks),
    ]);
    sessions.forEach((row, index) => {
      ratingsBySession.set(row.id, allSessionRatings[index]);
    });

    const items: UnfinishedConsolidationSessionItem[] = sessions.map(session => {
      const book = liveBooks.get(session.wordbookId) ?? null;
      const wordbookExists = book !== null;
      const isActiveWordbook = wordbookExists && settings.activeWordbookId === session.wordbookId;
      const ratings = ratingsBySession.get(session.id) ?? [];
      const uniqueWords = new Set(ratings.map(row => row.wordId));
      const validPending = eligiblePendingBySession.get(session.id) ?? [];

      // Awaiting continuation holds when only the just-rated word remains (or leads without being continued).
      const nextWordId = validPending[0] ?? null;
      const awaitingContinuation =
        validPending.length > 0 &&
        nextWordId === session.lastWordId &&
        nextWordId !== session.continuedWordId &&
        validPending.length === 1;

      let availabilityState: UnfinishedConsolidationAvailability;
      if (!wordbookExists) {
        availabilityState = 'book-deleted';
      } else if (!isActiveWordbook) {
        availabilityState = 'book-changed';
      } else if (validPending.length === 0) {
        availabilityState = 'no-pending-words';
      } else if (awaitingContinuation) {
        availabilityState = 'awaiting-continuation';
      } else {
        availabilityState = 'ready';
      }

      return {
        sessionId: session.id,
        wordbookId: session.wordbookId,
        wordbookName: book?.name ?? null,
        wordbookExists,
        isActiveWordbook,
        studyDate: session.studyDate,
        currentStudyDate,
        isPastStudyDate: session.studyDate !== currentStudyDate,
        selection: session.selection,
        order: session.order,
        snapshotCount: session.snapshot.length,
        position: session.position,
        scoredCount: ratings.length,
        uniqueScoredWordCount: uniqueWords.size,
        remainingCount: session.pending.length,
        actionableRemainingCount: validPending.length,
        repeatingCount: session.repeating.length,
        awaitingContinuation,
        availabilityState,
        activeDurationMs: session.activeDurationMs,
        startedAt: session.startedAt,
        updatedAt: session.updatedAt,
        canResumeDirectly: wordbookExists && isActiveWordbook,
      };
    });

    items.sort(compareUnfinishedItems);
    return { items, ratingsBySession, eligiblePendingBySession };
  }

  async function listUnfinishedSpellingSessions(
    expectedGeneration?: DataGeneration,
  ): Promise<UnfinishedSpellingSessionList> {
    const normalizedExpected = normalizeGenerationParam(expectedGeneration, false);
    return database.transaction('r', spellingReadTables, async () => {
      const generation = await readDataGeneration(database);
      if (normalizedExpected !== undefined && generation !== normalizedExpected) {
        throw new DataGenerationError('generation-changed');
      }
      const [settings, books, rawActive] = await Promise.all([
        readAppSettings(database),
        database.wordbooks.toArray(),
        database.learningSessions
          .where('[mode+scope+status]')
          .anyOf(['spelling', 'wordbook', 'active'], ['spelling', 'allWordbooks', 'active'])
          .toArray(),
      ]);
      const at = clock();
      const currentStudyDate = studyDateAt(at, settings.dayBoundaryMinutes);
      const liveBooks = new Map<WordbookId, Wordbook>(books.map(book => [book.id, book]));
      const activeSpelling = rawActive.filter(
        (row): row is SpellingSession => row.mode === 'spelling' && row.status === 'active',
      );
      const { items } = await buildUnfinishedSpellingItems(
        activeSpelling,
        settings,
        at,
        currentStudyDate,
        liveBooks,
      );
      return {
        generation,
        currentStudyDate,
        activeWordbookId: settings.activeWordbookId,
        sessions: items,
      };
    });
  }

  async function listUnfinishedConsolidationSessions(
    expectedGeneration?: DataGeneration,
  ): Promise<UnfinishedConsolidationSessionList> {
    const normalizedExpected = normalizeGenerationParam(expectedGeneration, false);
    return database.transaction('r', consolidationReadTables, async () => {
      const generation = await readDataGeneration(database);
      if (normalizedExpected !== undefined && generation !== normalizedExpected) {
        throw new DataGenerationError('generation-changed');
      }
      const [settings, books, activeConsolidations] = await Promise.all([
        readAppSettings(database),
        database.wordbooks.toArray(),
        database.consolidationSessions.filter(row => isConsolidationSessionActive(row)).toArray(),
      ]);
      const at = clock();
      const currentStudyDate = studyDateAt(at, settings.dayBoundaryMinutes);
      const liveBooks = new Map<WordbookId, Wordbook>(books.map(book => [book.id, book]));
      const { items } = await buildUnfinishedConsolidationItems(
        activeConsolidations,
        settings,
        currentStudyDate,
        liveBooks,
      );
      return {
        generation,
        currentStudyDate,
        activeWordbookId: settings.activeWordbookId,
        sessions: items,
      };
    });
  }

  async function previewAbandonSession(
    request: AbandonSessionPreviewRequest,
  ): Promise<AbandonSessionPreview> {
    if (!isPlainObject(request)) {
      throw new SessionAbandonError('invalid-input', '预览请求参数无效。');
    }
    const kind = normalizeKind(request.kind);
    const sessionId = normalizeSessionId(request.sessionId);
    const expectedGeneration = normalizeGenerationParam(request.expectedGeneration, false);

    if (kind === 'spelling') {
      return database.transaction('r', spellingReadTables, async () => {
        const generation = await readDataGeneration(database);
        if (expectedGeneration !== undefined && generation !== expectedGeneration) {
          throw new DataGenerationError('generation-changed');
        }
        const saved = await database.learningSessions.get(sessionId);
        if (!saved || saved.mode !== 'spelling') {
          throw new SessionAbandonError('session-not-found', '找不到对应的拼写轮次。');
        }
        if (isSpellingSessionCompleted(saved)) {
          throw new SessionAbandonError('already-completed', '该拼写轮次已自然完成，无法放弃。');
        }
        if (isSpellingSessionAbandoned(saved)) {
          throw new SessionAbandonError('already-abandoned', '该拼写轮次已经被放弃。');
        }
        const [settings, liveBooks] = await Promise.all([
          readAppSettings(database),
          readLiveBooksForSpellingSession(saved),
        ]);
        const at = clock();
        const currentStudyDate = studyDateAt(at, settings.dayBoundaryMinutes);
        const { items, reviewsBySession, eligibilityBySession } = await buildUnfinishedSpellingItems(
          [saved],
          settings,
          at,
          currentStudyDate,
          liveBooks,
        );
        const item = items[0];
        const reviews = reviewsBySession.get(saved.id) ?? [];
        const eligibility = eligibilityBySession.get(saved.id)!;
        const confirmation = hashSpellingAbandonConfirmation({
          generation,
          session: saved,
          wordbookExists: item.wordbookExists,
          wordbookName: item.wordbookName,
          reviews,
          memberEligibleFlags: eligibility.memberEligibleFlags,
          memberEligibleWordIds: eligibility.memberEligibleWordIds,
          dailyCardSnapshots: eligibility.dailyCardSnapshots,
        });
        return { kind: 'spelling', ...item, generation, confirmation };
      });
    }

    return database.transaction('r', consolidationReadTables, async () => {
      const generation = await readDataGeneration(database);
      if (expectedGeneration !== undefined && generation !== expectedGeneration) {
        throw new DataGenerationError('generation-changed');
      }
      const saved = await database.consolidationSessions.get(sessionId);
      if (!saved) {
        throw new SessionAbandonError('session-not-found', '找不到对应的今日巩固轮次。');
      }
      if (isConsolidationSessionCompleted(saved)) {
        throw new SessionAbandonError('already-completed', '该巩固轮次已自然完成，无法放弃。');
      }
      if (isConsolidationSessionAbandoned(saved)) {
        throw new SessionAbandonError('already-abandoned', '该巩固轮次已经被放弃。');
      }
      const [settings, book] = await Promise.all([
        readAppSettings(database),
        database.wordbooks.get(saved.wordbookId),
      ]);
      const at = clock();
      const currentStudyDate = studyDateAt(at, settings.dayBoundaryMinutes);
      const liveBooks = new Map<WordbookId, Wordbook>(book ? [[book.id, book]] : []);
      const { items, ratingsBySession, eligiblePendingBySession } = await buildUnfinishedConsolidationItems(
        [saved],
        settings,
        currentStudyDate,
        liveBooks,
      );
      const item = items[0];
      const ratings = ratingsBySession.get(saved.id) ?? [];
      const eligiblePending = eligiblePendingBySession.get(saved.id) ?? [];
      const confirmation = hashConsolidationAbandonConfirmation({
        generation,
        session: saved,
        wordbookExists: item.wordbookExists,
        wordbookName: item.wordbookName,
        eligiblePending,
        ratings,
      });
      return { kind: 'consolidation', ...item, generation, confirmation };
    });
  }

  const abandonSpellingSession = trackAppWrite(
    async (
      input: ConfirmAbandonSessionInput,
      generation: DataGeneration,
    ): Promise<AbandonSessionResult> => {
      const normalizedGeneration = normalizeGenerationParam(generation, true);
      const normalizedInput = normalizeConfirmInput(input, 'spelling');

      return runDataWrite(database, normalizedGeneration, spellingWriteTables, async () => {
        const saved = await database.learningSessions.get(normalizedInput.sessionId);
        if (!saved || saved.mode !== 'spelling') {
          throw new SessionAbandonError('session-not-found', '找不到对应的拼写轮次。');
        }
        if (isSpellingSessionCompleted(saved)) {
          throw new SessionAbandonError('already-completed', '该拼写轮次已自然完成，无法放弃。');
        }
        if (isSpellingSessionAbandoned(saved)) {
          throw new SessionAbandonError('already-abandoned', '该拼写轮次已经被放弃。');
        }

        const [liveBooks, reviews] = await Promise.all([
          readLiveBooksForSpellingSession(saved),
          readSpellingSessionReviews(saved.id),
        ]);
        const book = liveBooks.get(saved.wordbookId) ?? null;
        const eligibilityBySession = await readSpellingEligibility([saved], liveBooks);
        const eligibility = eligibilityBySession.get(saved.id)!;
        const currentConfirmation = hashSpellingAbandonConfirmation({
          generation: normalizedGeneration,
          session: saved,
          wordbookExists: Boolean(book),
          wordbookName: book?.name ?? null,
          reviews,
          memberEligibleFlags: eligibility.memberEligibleFlags,
          memberEligibleWordIds: eligibility.memberEligibleWordIds,
          dailyCardSnapshots: eligibility.dailyCardSnapshots,
        });
        if (currentConfirmation !== normalizedInput.confirmation) {
          throw new SessionAbandonError(
            'preview-changed',
            '该拼写轮次的进度、提示、评分、有效待办或来源词本已变化，请重新核对后再确认放弃。',
          );
        }

        const abandonedAt = resolveAbandonTimestamp(clock, [
          saved.startedAt,
          saved.updatedAt,
          ...reviews.map(row => row.reviewedAt),
        ]);
        const abandoned: LearningSession = {
          ...saved,
          status: 'abandoned',
          completedAt: null,
          abandonedAt,
          updatedAt: abandonedAt,
          ...(saved.spelling ? { spelling: { request: saved.spelling.request, hintsUsed: [] } } : {}),
        };
        await database.learningSessions.put(abandoned);

        return {
          kind: 'spelling',
          sessionId: saved.id,
          wordbookId: saved.wordbookId,
          abandonedAt,
          preservedScoredCount: reviews.length,
          preservedDurationMs: saved.activeDurationMs,
          generation: normalizedGeneration,
        };
      });
    },
  );

  const abandonConsolidationSession = trackAppWrite(
    async (
      input: ConfirmAbandonSessionInput,
      generation: DataGeneration,
    ): Promise<AbandonSessionResult> => {
      const normalizedGeneration = normalizeGenerationParam(generation, true);
      const normalizedInput = normalizeConfirmInput(input, 'consolidation');

      return runDataWrite(database, normalizedGeneration, consolidationWriteTables, async () => {
        const saved = await database.consolidationSessions.get(normalizedInput.sessionId);
        if (!saved) {
          throw new SessionAbandonError('session-not-found', '找不到对应的今日巩固轮次。');
        }
        if (isConsolidationSessionCompleted(saved)) {
          throw new SessionAbandonError('already-completed', '该巩固轮次已自然完成，无法放弃。');
        }
        if (isConsolidationSessionAbandoned(saved)) {
          throw new SessionAbandonError('already-abandoned', '该巩固轮次已经被放弃。');
        }

        const [book, ratings] = await Promise.all([
          database.wordbooks.get(saved.wordbookId),
          readConsolidationSessionRatings(saved.id),
        ]);
        const liveBooks = new Map<WordbookId, Wordbook>(book ? [[book.id, book]] : []);
        const eligiblePendingBySession = await readConsolidationEligibility([saved], liveBooks);
        const eligiblePending = eligiblePendingBySession.get(saved.id) ?? [];
        const currentConfirmation = hashConsolidationAbandonConfirmation({
          generation: normalizedGeneration,
          session: saved,
          wordbookExists: Boolean(book),
          wordbookName: book?.name ?? null,
          eligiblePending,
          ratings,
        });
        if (currentConfirmation !== normalizedInput.confirmation) {
          throw new SessionAbandonError(
            'preview-changed',
            '该巩固轮次的进度、待办队列、有效资格、评分或来源词本已变化，请重新核对后再确认放弃。',
          );
        }

        const abandonedAt = resolveAbandonTimestamp(clock, [
          saved.startedAt,
          saved.updatedAt,
          ...ratings.map(row => row.ratedAt),
        ]);
        const abandoned: ConsolidationSession = {
          ...saved,
          continuedWordId: null,
          completedAt: null,
          abandonedAt,
          updatedAt: abandonedAt,
        };
        await database.consolidationSessions.put(abandoned);

        return {
          kind: 'consolidation',
          sessionId: saved.id,
          wordbookId: saved.wordbookId,
          abandonedAt,
          preservedScoredCount: ratings.length,
          preservedDurationMs: saved.activeDurationMs,
          generation: normalizedGeneration,
        };
      });
    },
  );

  return {
    listUnfinishedSpellingSessions,
    listUnfinishedConsolidationSessions,
    previewAbandonSession,
    abandonSpellingSession,
    abandonConsolidationSession,
  };
}

export const {
  listUnfinishedSpellingSessions,
  listUnfinishedConsolidationSessions,
  previewAbandonSession,
  abandonSpellingSession,
  abandonConsolidationSession,
} = createSessionAbandonService(db);

import { Dexie } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { trackAppWrite } from '../lib/app-writes';
import { createSignatureHasher } from '../lib/export-format';
import { isSpellingSessionActive } from '../lib/session-state';
import { createWordId, getWordSpelling } from '../lib/word-identity';
import type { SpellingCard, Wordbook, WordbookId, WordId } from '../types';
import type {
  ConfirmSpellingResetInput,
  SpellingPrompt,
  SpellingResetActiveSessionImpact,
  SpellingResetAffectedWordbook,
  SpellingResetPreview,
  SpellingResetRequest,
  SpellingResetResult,
  SpellingResetSource,
} from '../types/spelling';
import { DataGenerationError, readDataGeneration, runDataWrite, type DataGeneration } from './data-generation';
import { readAppSettings } from './settings';
import { requireWordbook } from './wordbook-data';

export type {
  ConfirmSpellingResetInput,
  SpellingResetActiveSessionImpact,
  SpellingResetAffectedWordbook,
  SpellingResetPreview,
  SpellingResetRequest,
  SpellingResetResult,
  SpellingResetSource,
} from '../types/spelling';

export type SpellingResetErrorCode =
  | 'invalid-input'
  | 'confirmation-required'
  | 'no-resettable-words'
  | 'active-session-conflict'
  | 'preview-changed';

export class SpellingResetError extends Error {
  constructor(
    readonly code: SpellingResetErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'SpellingResetError';
  }
}

const BULK_CHUNK_SIZE = 1_000;
const DIRECT_INDEX_LOOKUP_LIMIT = 64;

function isValidWordId(value: unknown): value is WordId {
  if (typeof value !== 'string' || !value.startsWith('word:v1:')) return false;
  const spelling = getWordSpelling(value as WordId);
  return spelling.trim().length > 0 && createWordId(spelling) === value;
}

function normalizeSource(source: unknown): SpellingResetSource {
  if (!source || typeof source !== 'object') {
    throw new SpellingResetError('invalid-input', '重置来源参数无效。');
  }
  const candidate = source as Record<string, unknown>;
  if (candidate.kind === 'word') {
    return { kind: 'word' };
  }
  if (
    candidate.kind === 'wordbook' &&
    typeof candidate.wordbookId === 'string' &&
    candidate.wordbookId.trim().length > 0
  ) {
    return { kind: 'wordbook', wordbookId: candidate.wordbookId };
  }
  throw new SpellingResetError('invalid-input', '重置来源词本参数无效。');
}

function normalizeWordIdsForSource(source: SpellingResetSource, wordIds: unknown): WordId[] {
  if (!Array.isArray(wordIds)) {
    throw new SpellingResetError('invalid-input', '所选单词列表参数无效。');
  }
  const seen = new Set<WordId>();
  const unique: WordId[] = [];
  for (const raw of wordIds) {
    if (!isValidWordId(raw)) {
      throw new SpellingResetError('invalid-input', '包含无效的词条标识。');
    }
    if (!seen.has(raw)) {
      seen.add(raw);
      unique.push(raw);
    }
  }
  if (source.kind === 'word' && unique.length !== 1) {
    throw new SpellingResetError('invalid-input', '词条详情来源仅允许重置单个规范化单词。');
  }
  return unique;
}

function normalizeGenerationParam(value: unknown, required: false): DataGeneration | undefined;
function normalizeGenerationParam(value: unknown, required: true): DataGeneration;
function normalizeGenerationParam(value: unknown, required: boolean): DataGeneration | undefined {
  if (value === undefined) {
    return required ? 0 : undefined;
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new SpellingResetError('invalid-input', '数据代次参数无效。');
  }
  return value;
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

function isResettableCard(card: SpellingCard | undefined): card is SpellingCard {
  return card !== undefined && card.status !== 'unpracticed';
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function hashConfirmation(params: {
  source: SpellingResetSource;
  wordIds: readonly WordId[];
  missingWordIds: readonly WordId[];
  unpracticedWordIds: readonly WordId[];
  resettableCards: readonly SpellingCard[];
  membershipsByWord: ReadonlyMap<WordId, readonly WordbookId[]>;
  reviewCountByWord: ReadonlyMap<WordId, number>;
  blockingActiveSessions: readonly SpellingResetActiveSessionImpact[];
}): string {
  const hasher = createSignatureHasher();
  hasher.fieldString('spelling-reset:v1');
  hasher.fieldString(params.source.kind);
  hasher.fieldNullableString(params.source.kind === 'wordbook' ? params.source.wordbookId : null);
  hasher.fieldStringArray(params.wordIds);
  hasher.fieldStringArray(params.missingWordIds);
  hasher.fieldStringArray(params.unpracticedWordIds);

  hasher.fieldNumber(params.resettableCards.length);
  for (const card of params.resettableCards) {
    hasher.fieldString(card.wordId);
    hasher.fieldString(card.status);
    hasher.fieldNumber(card.consecutiveFirstTryWithoutHints);
    hasher.fieldString(card.fsrs.state);
    hasher.fieldNumber(card.fsrs.dueAt);
    hasher.fieldNumber(card.fsrs.lastReviewAt);
    hasher.fieldNumber(card.fsrs.stability);
    hasher.fieldNumber(card.fsrs.difficulty);
    hasher.fieldNumber(card.fsrs.elapsedDays);
    hasher.fieldNumber(card.fsrs.scheduledDays);
    hasher.fieldNumber(card.fsrs.learningSteps);
    hasher.fieldNumber(card.fsrs.reps);
    hasher.fieldNumber(card.fsrs.lapses);
    hasher.fieldNumber(params.reviewCountByWord.get(card.wordId) ?? 0);
    hasher.fieldStringArray(params.membershipsByWord.get(card.wordId) ?? []);
  }

  const sortedSessions = [...params.blockingActiveSessions].sort((a, b) =>
    compareStrings(a.sessionId, b.sessionId),
  );
  hasher.fieldNumber(sortedSessions.length);
  for (const session of sortedSessions) {
    hasher.fieldString(session.sessionId);
    hasher.fieldString(session.wordbookId);
    hasher.fieldNumber(session.position);
    hasher.fieldNumber(session.queueLength);
    hasher.fieldBoolean(session.includesCurrentWord);
    hasher.fieldStringArray(session.blockedWordIds);
    hasher.fieldStringArray(session.removedFromSessionWordbookIds);
  }

  return hasher.digest();
}

async function readReviewCountsForResettable(
  database: WordFlowDatabase,
  resettableWordIds: readonly WordId[],
  resettableSet: ReadonlySet<WordId>,
): Promise<Map<WordId, number>> {
  const counts = new Map<WordId, number>();
  if (resettableWordIds.length === 0) return counts;

  if (resettableWordIds.length <= DIRECT_INDEX_LOOKUP_LIMIT) {
    for (const wordId of resettableWordIds) {
      const count = await database.spellingReviews
        .where('[wordId+reviewedAt]')
        .between([wordId, Dexie.minKey], [wordId, Dexie.maxKey], true, true)
        .count();
      if (count > 0) {
        counts.set(wordId, count);
      }
    }
    return counts;
  }

  // Single index-key scan without loading review records; ignores unrelated words completely.
  const keys = await database.spellingReviews.orderBy('[wordId+reviewedAt]').keys();
  for (const key of keys) {
    if (!Array.isArray(key) || typeof key[0] !== 'string') continue;
    const wordId = key[0] as WordId;
    if (resettableSet.has(wordId)) {
      counts.set(wordId, (counts.get(wordId) ?? 0) + 1);
    }
  }
  return counts;
}

async function readSpellingResetSnapshot(
  database: WordFlowDatabase,
  source: SpellingResetSource,
  wordIds: WordId[],
  generation: DataGeneration,
): Promise<{ preview: SpellingResetPreview }> {
  const settings = await readAppSettings(database);
  const sourceBook: Wordbook | null =
    source.kind === 'wordbook' ? await requireWordbook(database, source.wordbookId) : null;

  let presentWordIds: WordId[];
  let missingWordIds: WordId[];

  if (source.kind === 'wordbook') {
    const members = await bulkGetChunked(
      (keys) => database.wordbookMembers.bulkGet(keys),
      wordIds.map((wordId) => [source.wordbookId, wordId] as [WordbookId, WordId]),
    );
    presentWordIds = [];
    missingWordIds = [];
    for (let i = 0; i < wordIds.length; i++) {
      if (members[i]) presentWordIds.push(wordIds[i]);
      else missingWordIds.push(wordIds[i]);
    }
  } else {
    presentWordIds = wordIds;
    missingWordIds = [];
  }

  const cards = await bulkGetChunked((keys) => database.spellingCards.bulkGet(keys), presentWordIds);
  const resettableCards: SpellingCard[] = [];
  const resettableWordIds: WordId[] = [];
  const unpracticedWordIds: WordId[] = [];

  for (let i = 0; i < presentWordIds.length; i++) {
    const card = cards[i];
    if (isResettableCard(card)) {
      resettableCards.push(card);
      resettableWordIds.push(presentWordIds[i]);
    } else {
      unpracticedWordIds.push(presentWordIds[i]);
    }
  }

  const membershipsByWord = new Map<WordId, WordbookId[]>();
  const wordBookSetByWord = new Map<WordId, Set<WordbookId>>();
  const wordCountByBook = new Map<WordbookId, number>();
  const affectedWordbooks: SpellingResetAffectedWordbook[] = [];
  const blockingActiveSessions: SpellingResetActiveSessionImpact[] = [];
  let reviewCountByWord = new Map<WordId, number>();

  if (resettableWordIds.length > 0) {
    const resettableSet = new Set<WordId>(resettableWordIds);
    const [allBooks, activeSessions] = await Promise.all([
      database.wordbooks.toArray(),
      database.learningSessions
        .where('[mode+scope+status]')
        .anyOf(['spelling', 'wordbook', 'active'], ['spelling', 'allWordbooks', 'active'])
        .toArray(),
    ]);
    const liveBooks = new Map<WordbookId, Wordbook>(allBooks.map((book) => [book.id, book]));

    // For small sets, use direct indexed lookups on wordbookMembers.wordId.
    // For large batches (> 64), read primary keys ([wordbookId, wordId]) in a single
    // getAllKeys() call without deserializing member objects and filter in O(1) memory.
    if (resettableWordIds.length <= DIRECT_INDEX_LOOKUP_LIMIT) {
      const rows = await database.wordbookMembers.where('wordId').anyOf(resettableWordIds).toArray();
      for (const row of rows) {
        if (!liveBooks.has(row.wordbookId)) continue;
        let bookSet = wordBookSetByWord.get(row.wordId);
        if (!bookSet) {
          bookSet = new Set<WordbookId>();
          wordBookSetByWord.set(row.wordId, bookSet);
        }
        if (!bookSet.has(row.wordbookId)) {
          bookSet.add(row.wordbookId);
          wordCountByBook.set(row.wordbookId, (wordCountByBook.get(row.wordbookId) ?? 0) + 1);
        }
      }
    } else {
      const memberKeys = await database.wordbookMembers.toCollection().primaryKeys();
      for (const [bookId, wordId] of memberKeys) {
        if (!resettableSet.has(wordId) || !liveBooks.has(bookId)) continue;
        let bookSet = wordBookSetByWord.get(wordId);
        if (!bookSet) {
          bookSet = new Set<WordbookId>();
          wordBookSetByWord.set(wordId, bookSet);
        }
        if (!bookSet.has(bookId)) {
          bookSet.add(bookId);
          wordCountByBook.set(bookId, (wordCountByBook.get(bookId) ?? 0) + 1);
        }
      }
    }

    for (const wordId of resettableWordIds) {
      const bookSet = wordBookSetByWord.get(wordId);
      const sortedBooks = bookSet ? [...bookSet].sort(compareStrings) : [];
      membershipsByWord.set(wordId, sortedBooks);
    }

    const sourceBookId = source.kind === 'wordbook' ? source.wordbookId : null;
    for (const [bookId, affectedWordCount] of wordCountByBook.entries()) {
      const book = liveBooks.get(bookId);
      if (!book) continue;
      affectedWordbooks.push({
        wordbookId: book.id,
        name: book.name,
        isSource: sourceBookId !== null && book.id === sourceBookId,
        isActive: settings.activeWordbookId === book.id,
        affectedWordCount,
      });
    }
    affectedWordbooks.sort((a, b) => {
      if (a.isSource !== b.isSource) return a.isSource ? -1 : 1;
      if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
      const createdA = liveBooks.get(a.wordbookId)?.createdAt ?? 0;
      const createdB = liveBooks.get(b.wordbookId)?.createdAt ?? 0;
      if (createdA !== createdB) return createdA - createdB;
      return compareStrings(a.wordbookId, b.wordbookId);
    });

    const sessionMeta: Array<{ impact: SpellingResetActiveSessionImpact; updatedAt: number }> = [];
    for (const session of activeSessions) {
      if (session.mode !== 'spelling' || !isSpellingSessionActive(session)) continue;
      const sessionBook = liveBooks.get(session.wordbookId);
      if (!sessionBook) continue;

      const blockedSet = new Set<WordId>();
      const blockedWordIds: WordId[] = [];
      const removedFromSessionWordbookIds: WordId[] = [];
      let includesCurrentWord = false;
      const startPos = Math.max(0, session.position);

      // Conservative safety rule (P0-1 / NB-1):
      // As long as an active spelling session's origin wordbook still exists and a resettable target
      // remains in the persisted pending queue slice queue.slice(Math.max(0, session.position)),
      // block reset regardless of temporary membership removal, wordbook switch, quota exhaustion,
      // dueAt status, or read-only inspect skip, because re-adding the member or changing conditions
      // can reactivate the old persisted operationId and recreate the reset card.
      for (let idx = startPos; idx < session.queue.length; idx++) {
        const wordId = session.queue[idx];
        if (!resettableSet.has(wordId)) continue;
        if (idx === startPos) {
          includesCurrentWord = true;
        }
        if (!blockedSet.has(wordId)) {
          blockedSet.add(wordId);
          blockedWordIds.push(wordId);
          const wordBooks = wordBookSetByWord.get(wordId);
          if (!wordBooks?.has(session.wordbookId)) {
            removedFromSessionWordbookIds.push(wordId);
          }
        }
      }

      if (blockedWordIds.length > 0) {
        const prompt: SpellingPrompt =
          session.spelling?.request?.prompt ??
          (session.spellingMode === 'dictation' ? 'dictation' : 'translation');
        sessionMeta.push({
          updatedAt: session.updatedAt,
          impact: {
            sessionId: session.id,
            wordbookId: session.wordbookId,
            wordbookName: sessionBook.name,
            studyDate: session.studyDate,
            prompt,
            selection: session.spelling?.request?.selection ?? null,
            position: session.position,
            queueLength: session.queue.length,
            blockedWordIds,
            removedFromSessionWordbookIds,
            includesCurrentWord,
          },
        });
      }
    }

    sessionMeta.sort(
      (a, b) => b.updatedAt - a.updatedAt || compareStrings(a.impact.sessionId, b.impact.sessionId),
    );
    for (const entry of sessionMeta) {
      blockingActiveSessions.push(entry.impact);
    }

    reviewCountByWord = await readReviewCountsForResettable(database, resettableWordIds, resettableSet);
  }

  const sharedOtherWordbooks = affectedWordbooks.filter((book) => !book.isSource);
  const confirmation = hashConfirmation({
    source,
    wordIds,
    missingWordIds,
    unpracticedWordIds,
    resettableCards,
    membershipsByWord,
    reviewCountByWord,
    blockingActiveSessions,
  });

  const preview: SpellingResetPreview = {
    source,
    sourceWordbookName: sourceBook?.name ?? null,
    wordIds,
    selectedCount: wordIds.length,
    resettableWordIds,
    resettableCount: resettableWordIds.length,
    unpracticedWordIds,
    unpracticedCount: unpracticedWordIds.length,
    missingWordIds,
    missingCount: missingWordIds.length,
    affectedWordbooks,
    sharedOtherWordbooks,
    blockingActiveSessions,
    canReset: resettableWordIds.length > 0 && blockingActiveSessions.length === 0,
    generation,
    confirmation,
  };

  return { preview };
}

export function createSpellingResetService(database: WordFlowDatabase) {
  const tables = [
    database.settings,
    database.wordbooks,
    database.wordbookMembers,
    database.spellingCards,
    database.spellingReviews,
    database.learningSessions,
  ];

  async function previewSpellingReset(request: SpellingResetRequest): Promise<SpellingResetPreview> {
    if (!request || typeof request !== 'object') {
      throw new SpellingResetError('invalid-input', '预览请求参数无效。');
    }
    const source = normalizeSource(request.source);
    const wordIds = normalizeWordIdsForSource(source, request.wordIds);
    const expectedGeneration = normalizeGenerationParam(request.expectedGeneration, false);

    return database.transaction('r', [database.runtimeState, ...tables], async () => {
      const generation = await readDataGeneration(database);
      if (expectedGeneration !== undefined && generation !== expectedGeneration) {
        throw new DataGenerationError('generation-changed');
      }
      const { preview } = await readSpellingResetSnapshot(database, source, wordIds, generation);
      return preview;
    });
  }

  const resetSpellingState = trackAppWrite(
    async (
      input: ConfirmSpellingResetInput,
      generation?: DataGeneration,
    ): Promise<SpellingResetResult> => {
      const normalizedGeneration = normalizeGenerationParam(generation, true);
      if (
        !input ||
        typeof input !== 'object' ||
        input.confirmed !== true ||
        typeof input.confirmation !== 'string' ||
        input.confirmation.trim().length === 0
      ) {
        throw new SpellingResetError('confirmation-required', '请先核对影响范围并明确确认重置拼写状态。');
      }
      const source = normalizeSource(input.source);
      const wordIds = normalizeWordIdsForSource(source, input.wordIds);
      const expectedConfirmation = input.confirmation;

      return runDataWrite(database, normalizedGeneration, tables, async () => {
        const { preview } = await readSpellingResetSnapshot(database, source, wordIds, normalizedGeneration);
        if (preview.blockingActiveSessions.length > 0) {
          throw new SpellingResetError(
            'active-session-conflict',
            '所选单词仍在进行中的拼写轮次待答队列里，暂不能重置。请先完成相关练习。',
          );
        }
        if (preview.confirmation !== expectedConfirmation) {
          throw new SpellingResetError(
            'preview-changed',
            '所选单词的拼写状态、共享单词本或活跃轮次已发生变化，请重新核对后再确认。',
          );
        }
        if (preview.resettableWordIds.length === 0) {
          throw new SpellingResetError('no-resettable-words', '所选单词当前没有可重置的拼写状态。');
        }

        for (let start = 0; start < preview.resettableWordIds.length; start += BULK_CHUNK_SIZE) {
          const chunk = preview.resettableWordIds.slice(start, start + BULK_CHUNK_SIZE);
          await database.spellingCards.bulkDelete(chunk);
        }

        return {
          resetCount: preview.resettableWordIds.length,
          resetWordIds: [...preview.resettableWordIds],
          affectedWordbookIds: preview.affectedWordbooks.map((book) => book.wordbookId),
          generation: normalizedGeneration,
        };
      });
    },
  );

  return { previewSpellingReset, resetSpellingState };
}

export const { previewSpellingReset, resetSpellingState } = createSpellingResetService(db);

import { DEFAULT_MAXIMUM_INTERVAL, S_MAX, S_MIN, defaultLearningSteps, defaultRelearningSteps } from 'ts-fsrs';
import { databaseVersion } from '../db/version';
import { consolidationOperationId } from '../lib/consolidation-policy';
import { maxRecallPresentationMs, validRetention } from '../lib/recall-policy';
import { isSpellingSessionId, matchesSpellingSubmission, spellingMasteryStreak } from '../lib/spelling';
import { isStudyDate as studyDate } from '../lib/study-day';
import { createWordId, getWordSpelling, normalizeWordForMatch } from '../lib/word-identity';
import type { BackupPreview, BackupTables } from '../types/backup';
import type { CustomWord, FsrsCardState, LearningSession, RecallCard, SpellingCard, WordId } from '../types';
import type { ConsolidationRating } from '../types/consolidation';
import { spellingHintKinds, spellingPrompts, spellingSelections } from '../types/spelling';

const v2TableNames = [
  'customWords', 'wordNotes', 'wordbooks', 'wordbookMembers', 'recallCards', 'recallReviews',
  'spellingCards', 'spellingReviews', 'dailyPlans', 'learningSessions', 'settings',
] as const satisfies readonly (keyof BackupTables)[];
export const backupTableNames = [...v2TableNames, 'consolidationSessions', 'consolidationRatings'] as const;

type BackupVersion = Pick<BackupPreview, 'formatVersion' | 'databaseVersion'>;
const v2BackupVersion = { formatVersion: 2, databaseVersion: 2 };
const v3BackupVersion = { formatVersion: 3, databaseVersion: 3 };
const v4BackupVersion = { formatVersion: 4, databaseVersion: 3 };
export const currentBackupVersion: Readonly<BackupVersion> = Object.freeze({ formatVersion: 5, databaseVersion });
const format = 'wordflow-backup';
const algorithm = 'SHA-256';

export class BackupError extends Error {
  constructor(readonly code: 'invalid-json' | 'invalid-format' | 'incompatible-version' |
    'invalid-data' | 'integrity-mismatch' | 'integrity-unavailable' | 'confirmation-required', message: string) {
    super(message);
    this.name = 'BackupError';
  }
}

type Check = (value: unknown) => boolean;
type JsonObject = Record<string, unknown>;
const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const isString = (value: unknown): value is string => typeof value === 'string';
const isNonblank = (value: unknown) => isString(value) && value.trim().length > 0;
const isBoolean = (value: unknown) => typeof value === 'boolean';
const nonnegative = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const whole = (value: unknown) => nonnegative(value) && Number.isSafeInteger(value);
const timestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(value) <= 8_640_000_000_000_000;
const nullable = (check: Check): Check => value => value === null || check(value);
const arrayOf = (check: Check): Check => value => Array.isArray(value) && value.every(check);
const oneOf = (...values: string[]): Check => value => isString(value) && values.includes(value);

function record(fields: Record<string, Check>, optional: Record<string, Check> = {}): Check {
  const required = Object.entries(fields);
  const allowed = new Set([...Object.keys(fields), ...Object.keys(optional)]);
  return value => isObject(value) &&
    required.every(([key, check]) => Object.hasOwn(value, key) && check(value[key])) &&
    Object.keys(value).every(key => allowed.has(key) && (!Object.hasOwn(optional, key) || optional[key](value[key])));
}

function wordId(value: unknown): value is WordId {
  if (!isString(value) || !value.startsWith('word:v1:')) return false;
  const spelling = getWordSpelling(value as WordId);
  return spelling.trim().length > 0 && createWordId(spelling) === value;
}

const task = oneOf('new', 'review', 'earlyReview');
const targets = { newWordTarget: whole, reviewTarget: whole, spellingTarget: whole };
const fsrsFields = record({
  state: oneOf('new', 'learning', 'review', 'relearning'), dueAt: timestamp, lastReviewAt: nullable(timestamp),
  stability: nonnegative, difficulty: nonnegative, elapsedDays: whole, scheduledDays: whole,
  learningSteps: whole, reps: whole, lapses: whole,
});
function fsrs(value: unknown) {
  if (!fsrsFields(value)) return false;
  const card = value as FsrsCardState;
  if (card.state === 'new') {
    return card.stability === 0 && card.difficulty === 0 && card.lastReviewAt === null &&
      card.reps === 0 && card.lapses === 0 && card.elapsedDays === 0 &&
      card.scheduledDays === 0 && card.learningSteps === 0;
  }
  if (card.stability < S_MIN || card.stability > S_MAX || card.difficulty < 1 || card.difficulty > 10 ||
      card.lastReviewAt === null || card.dueAt <= card.lastReviewAt || card.reps === 0 || card.lapses >= card.reps) return false;
  if (card.state === 'review') {
    return card.learningSteps === 0 && card.scheduledDays >= 1 && card.scheduledDays <= DEFAULT_MAXIMUM_INTERVAL;
  }
  if (card.state === 'learning') {
    return card.lapses === 0 && card.scheduledDays === 0 && card.learningSteps < defaultLearningSteps.length;
  }
  return card.lapses > 0 && card.scheduledDays === 0 && card.learningSteps < defaultRelearningSteps.length;
}

const recallCardFields = record({
  wordId, fsrs, firstLearnedAt: nullable(timestamp), learningCount: whole, reviewCount: whole,
});
function recallCard(value: unknown) {
  if (!recallCardFields(value)) return false;
  const row = value as RecallCard;
  return row.fsrs.state === 'new'
    ? row.firstLearnedAt === null && row.learningCount === 0 && row.reviewCount === 0
    : row.firstLearnedAt !== null && row.learningCount > 0 && row.learningCount + row.reviewCount === row.fsrs.reps &&
      (row.fsrs.reps !== 1 || row.firstLearnedAt === row.fsrs.lastReviewAt);
}

const spellingCardFields = record({ wordId, fsrs, status: oneOf('unpracticed', 'incorrect', 'correct', 'mastered'),
  consecutiveFirstTryWithoutHints: whole });
function spellingCard(value: unknown) {
  if (!spellingCardFields(value)) return false;
  const { status, fsrs: memory, consecutiveFirstTryWithoutHints: streak } = value as SpellingCard;
  // The card supplies its own cumulative rating count; historical review rows may be incomplete.
  if (memory.state === 'new') return status === 'unpracticed' && streak === 0;
  if (streak > memory.reps) return false;
  switch (status) {
    case 'unpracticed': return false;
    case 'incorrect': return streak === 0;
    case 'correct': return streak < spellingMasteryStreak;
    case 'mastered': return streak >= spellingMasteryStreak;
  }
}

const reviewFields = { id: isNonblank, wordId, sessionId: isNonblank, studyDate, reviewedAt: timestamp };
const sessionBaseFields = {
  id: isNonblank, studyDate, wordbookId: isNonblank, scope: oneOf('wordbook', 'allWordbooks'),
  position: whole, startedAt: timestamp, updatedAt: timestamp, activeDurationMs: whole,
  completedAt: nullable(timestamp),
};
const recallSession = record({
  ...sessionBaseFields, status: oneOf('active', 'completed'), mode: oneOf('recall'),
  queue: arrayOf(record({ wordId, task })),
});
const hintsUsed: Check = value => Array.isArray(value) && new Set(value).size === value.length &&
  value.every(oneOf(...spellingHintKinds));
const spellingRequest = record({ prompt: oneOf(...spellingPrompts), selection: oneOf(...spellingSelections),
  limit: nullable(value => whole(value) && value !== 0), wordIds: arrayOf(wordId) });
const spellingSession = record({
  ...sessionBaseFields, status: oneOf('active', 'completed', 'abandoned'), mode: oneOf('spelling'), queue: arrayOf(wordId),
  spellingMode: oneOf('translation', 'dictation', 'randomLearned', 'unpracticed', 'incorrect', 'manual'),
}, {
  spelling: record({ request: nullable(spellingRequest), hintsUsed }),
  abandonedAt: timestamp,
});
function session(value: unknown) {
  if (!recallSession(value) && !spellingSession(value)) return false;
  const row = value as LearningSession;
  if (row.mode === 'recall') {
    return row.status === 'active'
      ? row.completedAt === null && row.position < row.queue.length
      : row.completedAt === row.updatedAt && row.position === row.queue.length;
  }
  if (row.status === 'abandoned') {
    return row.completedAt === null && Object.hasOwn(row, 'abandonedAt') &&
      row.abandonedAt === row.updatedAt && row.abandonedAt >= row.startedAt &&
      row.position < row.queue.length;
  }
  if (Object.hasOwn(row, 'abandonedAt')) return false;
  return row.status === 'active'
    ? row.completedAt === null && row.position < row.queue.length
    : row.completedAt === row.updatedAt && row.position === row.queue.length;
}

const customTextFields = ['definition', 'phonetic', 'partOfSpeech'] as const;
const optionalText = (value: unknown) => value === undefined || isString(value);
const rowChecks = {
  customWords: record({ id: wordId, word: isNonblank, normalizedWord: isString, translation: isString },
    { definition: optionalText, phonetic: optionalText, partOfSpeech: optionalText }),
  wordNotes: record({ wordId, text: isString, examples: arrayOf(isString), updatedAt: timestamp }),
  wordbooks: record({ id: isNonblank, name: isNonblank, createdAt: timestamp }),
  wordbookMembers: record({ wordbookId: isNonblank, wordId, position: whole }),
  recallCards: recallCard,
  recallReviews: record({ ...reviewFields, task, rating: oneOf('Again', 'Hard', 'Good', 'Easy') }),
  spellingCards: spellingCard,
  spellingReviews: record({ ...reviewFields, rating: oneOf('Again', 'Hard', 'Good') }, {
    submission: record({ position: whole, answer: isString, hintsUsed, source: oneOf('daily', 'selected'),
      activeDurationMs: value => whole(value) && Number(value) <= maxRecallPresentationMs }),
  }),
  dailyPlans: record({ studyDate, ...targets }),
  learningSessions: session,
  settings: record({ id: oneOf('app') }, {
    activeWordbookId: nullable(isNonblank), reviewAcrossWordbooks: isBoolean,
    defaultDailyTargets: nullable(record(targets)), desiredRetention: validRetention,
    dayBoundaryMinutes: value => whole(value) && Number(value) < 1440,
    pronunciation: oneOf('en-GB', 'en-US'), theme: oneOf('light', 'dark', 'system'),
    backupReminderDays: value => whole(value) && value !== 0, lastBackupAt: nullable(timestamp),
  }),
  consolidationSessions: record({ id: isNonblank, wordbookId: isNonblank, studyDate,
    selection: oneOf('new', 'review', 'all'), order: oneOf('wordbook', 'random'),
    snapshot: arrayOf(record({ wordId, firstLearnedAt: timestamp, tasks: arrayOf(oneOf('new', 'review')) })),
    pending: arrayOf(wordId), repeating: arrayOf(wordId), position: whole,
    lastWordId: nullable(wordId), continuedWordId: nullable(wordId),
    startedAt: timestamp, updatedAt: timestamp, completedAt: nullable(timestamp), activeDurationMs: whole,
  }, { abandonedAt: timestamp }),
  consolidationRatings: record({ id: isNonblank, wordId, sessionId: isNonblank, position: whole,
    studyDate, ratedAt: timestamp, rating: oneOf('Again', 'Hard', 'Good', 'Easy'),
    activeDurationMs: value => whole(value) && Number(value) <= maxRecallPresentationMs,
  }),
} satisfies Record<keyof BackupTables, Check>;

const primaryKeys = {
  customWords: ['id'], wordNotes: ['wordId'], wordbooks: ['id'], wordbookMembers: ['wordbookId', 'wordId'],
  recallCards: ['wordId'], recallReviews: ['id'], spellingCards: ['wordId'], spellingReviews: ['id'],
  dailyPlans: ['studyDate'], learningSessions: ['id'], settings: ['id'],
  consolidationSessions: ['id'], consolidationRatings: ['id'],
} satisfies Record<keyof BackupTables, string[]>;

function invalidData(message: string): never {
  throw new BackupError('invalid-data', message);
}

function isOrderedSubsequence(queue: readonly WordId[], requested: readonly WordId[]) {
  let index = 0;
  for (const wordId of requested) {
    if (wordId === queue[index]) index++;
  }
  return index === queue.length;
}

function validateSpelling(tables: BackupTables) {
  const sessions = new Map(tables.learningSessions.flatMap(row => row.mode === 'spelling' ? [[row.id, row] as const] : []));
  const totals = new Map<string, { legacy: number; submitted: number; duration: number }>();
  for (const row of tables.spellingReviews) {
    const session = sessions.get(row.sessionId);
    const detail = row.submission;
    if (detail && !matchesSpellingSubmission(row, session)) {
      invalidData('拼写答案、评分或操作标识与断点不符。');
    }
    if (!session?.spelling) continue;
    const total = totals.get(session.id) ?? { legacy: 0, submitted: 0, duration: 0 };
    if (detail) {
      total.submitted++;
      total.duration += detail.activeDurationMs;
    } else total.legacy++;
    totals.set(session.id, total);
  }
  for (const session of sessions.values()) {
    if (!session.spelling) continue;
    const { request, hintsUsed: used } = session.spelling;
    const { legacy, submitted, duration } = totals.get(session.id) ?? { legacy: 0, submitted: 0, duration: 0 };
    if ((session.status !== 'active' && used.length) || submitted > session.position || duration > session.activeDurationMs) {
      invalidData('拼写断点、提示或累计时长无效。');
    }
    if (!request) continue;
    if (legacy || duration !== session.activeDurationMs || request.prompt !== session.spellingMode || !isSpellingSessionId(session.id) ||
        session.scope !== 'wordbook' || !session.queue.length || new Set(session.queue).size !== session.queue.length ||
        (request.limit !== null && request.limit < session.queue.length) ||
        new Set(request.wordIds).size !== request.wordIds.length ||
        (request.selection === 'manual' ? !isOrderedSubsequence(session.queue, request.wordIds) : request.wordIds.length !== 0)) {
      invalidData('拼写请求、快照或累计时长无效。');
    }
  }
}

function validateConsolidation(tables: BackupTables) {
  const histories = new Map(tables.consolidationSessions.map(row => [row.id, new Map<number, ConsolidationRating>()]));
  for (const row of tables.consolidationRatings) {
    const history = histories.get(row.sessionId);
    if (!history || history.has(row.position) || row.id !== consolidationOperationId(row.sessionId, row.position, row.wordId)) {
      invalidData('今日巩固评分的操作标识、会话或位置无效。');
    }
    history.set(row.position, row);
  }
  for (const session of tables.consolidationSessions) {
    const snapshot = new Set(session.snapshot.map(item => item.wordId));
    const pending = new Set(session.pending);
    const repeating = new Set(session.repeating);
    const isAbandoned = Object.hasOwn(session, 'abandonedAt');
    const invalidTerminal = isAbandoned
      ? session.completedAt !== null ||
        session.abandonedAt === undefined ||
        session.abandonedAt !== session.updatedAt ||
        session.abandonedAt < session.startedAt ||
        !pending.size ||
        session.continuedWordId !== null
      : session.completedAt === null
        ? !pending.size
        : pending.size > 0 || session.completedAt !== session.updatedAt;
    if (!snapshot.size || snapshot.size !== session.snapshot.length || pending.size !== session.pending.length ||
        repeating.size !== session.repeating.length || session.pending.some(id => !snapshot.has(id)) ||
        session.repeating.some(id => !pending.has(id)) || session.snapshot.some(({ tasks }) =>
          !tasks.length || new Set(tasks).size !== tasks.length || (session.selection !== 'all' && !tasks.includes(session.selection))) ||
        invalidTerminal ||
        (session.continuedWordId !== null &&
          (session.continuedWordId !== session.pending[0] || session.continuedWordId !== session.lastWordId))) {
      invalidData('今日巩固快照、队列或断点无效。');
    }
    if (session.position === 0) {
      let next = 0;
      for (const wordId of snapshot) {
        if (!pending.has(wordId)) continue;
        if (session.pending[next] !== wordId) invalidData('未评分的今日巩固队列与快照顺序不符。');
        next++;
      }
    }
    const history = histories.get(session.id)!;
    if (history.size !== session.position || session.lastWordId !== (history.get(session.position - 1)?.wordId ?? null)) {
      invalidData('今日巩固断点与评分数量不符。');
    }
    let duration = 0;
    const unfinished = new Set<WordId>();
    const finished = new Set<WordId>();
    for (let position = 0; position < session.position; position++) {
      const row = history.get(position);
      if (!row || !snapshot.has(row.wordId) || finished.has(row.wordId)) invalidData('今日巩固评分顺序无效。');
      duration += row.activeDurationMs;
      if (row.rating === 'Again' || (row.rating === 'Hard' && unfinished.has(row.wordId))) {
        unfinished.add(row.wordId);
      } else {
        unfinished.delete(row.wordId);
        finished.add(row.wordId);
      }
    }
    if (duration !== session.activeDurationMs || session.pending.some(id => finished.has(id) ||
        repeating.has(id) !== unfinished.has(id))) invalidData('今日巩固累计用时或重复队列与流水不符。');
  }
}

export function validateBackupTables(value: unknown): asserts value is BackupTables {
  if (!isObject(value) || Object.keys(value).length !== backupTableNames.length) {
    invalidData('备份的数据表清单不完整或包含未知数据表。');
  }
  for (const name of backupTableNames) {
    const rows = value[name];
    if (!Array.isArray(rows)) invalidData(`备份缺少数据表 ${name}。`);
    const keys = new Set<string>();
    for (const [index, row] of rows.entries()) {
      if (!rowChecks[name](row)) invalidData(`${name} 第 ${index + 1} 条记录含无效字段。`);
      const key = JSON.stringify(primaryKeys[name].map(field => (row as JsonObject)[field]));
      if (keys.has(key)) invalidData(`${name} 存在重复主键。`);
      keys.add(key);
    }
  }

  const tables = value as unknown as BackupTables;
  const bookIds = new Set(tables.wordbooks.map(book => book.id));
  for (const row of tables.customWords) {
    if (createWordId(row.word) !== row.id || normalizeWordForMatch(row.word) !== row.normalizedWord) {
      invalidData('自定义词条的拼写与标识不一致。');
    }
  }
  if (tables.wordbookMembers.some(member => !bookIds.has(member.wordbookId))) {
    invalidData('词本成员引用了不存在的词本。');
  }
  const activeBook = tables.settings[0]?.activeWordbookId;
  if (activeBook != null && !bookIds.has(activeBook)) invalidData('当前词本不存在。');

  // History may retain a deleted book, removed member or reset card. Word IDs can
  // also refer to a dictionary revision that has never been installed on this device.
  const sessionModes = new Map(tables.learningSessions.map(row => [row.id, row.mode]));
  if (tables.recallReviews.some(row => sessionModes.get(row.sessionId) === 'spelling') ||
      tables.spellingReviews.some(row => sessionModes.get(row.sessionId) === 'recall')) {
    invalidData('评分记录与现存学习会话的模式不符。');
  }
  validateSpelling(tables);
  validateConsolidation(tables);
}

/** Object keys are sorted recursively. Array order is significant. */
export function canonicalBackupJson(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => isObject(entry)
    ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]]))
    : entry);
}

function wireBackupTables(tables: BackupTables) {
  const customWords = tables.customWords.map(row => {
    const wire: Record<string, unknown> = { ...row };
    for (const field of customTextFields) {
      if (Object.hasOwn(row, field) && row[field] === undefined) wire[field] = null;
    }
    return wire;
  });
  return { ...tables, customWords };
}

export function compareBackupSnapshot(tables: BackupTables) {
  validateBackupTables(tables);
  return canonicalBackupJson(wireBackupTables(tables));
}

function decodeCustomWords(tables: unknown, acceptsUndefinedMarker: boolean): unknown {
  if (!isObject(tables) || !Array.isArray(tables.customWords)) return tables;
  return {
    ...tables,
    customWords: tables.customWords.map((value: unknown) => {
      if (!isObject(value) || !acceptsUndefinedMarker) return value;
      const row = { ...value };
      for (const field of customTextFields) {
        if (row[field] === null) (row as Partial<CustomWord>)[field] = undefined;
      }
      return row;
    }),
  };
}

export async function backupDigest(value: unknown): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new BackupError('integrity-unavailable', '此环境无法校验备份，请使用 HTTPS 或本机地址。');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalBackupJson(value)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function countRows(tables: BackupTables): BackupPreview['counts'] {
  return Object.fromEntries(backupTableNames.map(name => [name, tables[name].length])) as BackupPreview['counts'];
}

/** Each registered step advances one or both versions and converts the tables. */
export interface BackupMigration {
  from: BackupVersion;
  to: BackupVersion;
  migrate: (tables: unknown) => unknown;
}

const backupMigrations: readonly BackupMigration[] = [{
  from: { formatVersion: 1, databaseVersion: 1 },
  to: v2BackupVersion,
  // v1 has only omitted or string-valued optional text.
  migrate: tables => tables,
}, {
  from: v2BackupVersion,
  to: v3BackupVersion,
  migrate: tables => {
    if (!isObject(tables) || Object.keys(tables).length !== v2TableNames.length ||
        !v2TableNames.every(name => Object.hasOwn(tables, name))) invalidData('旧备份的数据表清单不完整或包含未知表。');
    return { ...tables, consolidationSessions: [], consolidationRatings: [] };
  },
}, {
  from: v3BackupVersion,
  to: v4BackupVersion,
  migrate: tables => {
    const hasField = (rows: unknown, field: string) =>
      Array.isArray(rows) && rows.some(row => isObject(row) && Object.hasOwn(row, field));
    if (isObject(tables) && (hasField(tables.learningSessions, 'spelling') || hasField(tables.spellingReviews, 'submission'))) {
      invalidData('旧版备份含有新版拼写字段。');
    }
    return tables;
  },
}, {
  from: v4BackupVersion,
  to: currentBackupVersion,
  migrate: tables => {
    const hasAbandonedLearning = (rows: unknown) =>
      Array.isArray(rows) && rows.some(row => isObject(row) && (row.status === 'abandoned' || Object.hasOwn(row, 'abandonedAt')));
    const hasAbandonedConsolidation = (rows: unknown) =>
      Array.isArray(rows) && rows.some(row => isObject(row) && Object.hasOwn(row, 'abandonedAt'));
    if (isObject(tables) && (hasAbandonedLearning(tables.learningSessions) || hasAbandonedConsolidation(tables.consolidationSessions))) {
      invalidData('旧版备份含有新版放弃状态字段。');
    }
    return tables;
  },
}];

export function backupMigrationPath(source: BackupVersion, target: BackupVersion,
    migrations: readonly BackupMigration[] = backupMigrations): BackupMigration[] {
  const path: BackupMigration[] = [];
  let version = source;
  while (version.formatVersion !== target.formatVersion || version.databaseVersion !== target.databaseVersion) {
    const next = migrations.find(({ from }) =>
      from.formatVersion === version.formatVersion && from.databaseVersion === version.databaseVersion);
    if (!next || next.to.formatVersion < version.formatVersion || next.to.databaseVersion < version.databaseVersion ||
        (next.to.formatVersion === version.formatVersion && next.to.databaseVersion === version.databaseVersion) ||
        next.to.formatVersion > target.formatVersion || next.to.databaseVersion > target.databaseVersion) {
      throw new BackupError('incompatible-version', '备份版本与当前应用不兼容。请检查备份来源或更新 WordFlow。');
    }
    path.push(next);
    version = next.to;
  }
  return path;
}

export async function encodeBackup(tables: BackupTables, appVersion: string, exportedAt: number) {
  validateBackupTables(tables);
  const payload = { format, ...currentBackupVersion, appVersion, exportedAt, counts: countRows(tables),
    tables: wireBackupTables(tables) };
  const sha256 = await backupDigest(payload);
  return JSON.stringify({ ...payload, integrity: { algorithm, sha256 } });
}

const versionCheck = (value: unknown) => whole(value) && value !== 0;

export async function decodeBackup(text: string, migrations: readonly BackupMigration[] = backupMigrations)
    : Promise<{ preview: BackupPreview; tables: BackupTables }> {
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/u, ''));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new BackupError('invalid-json', /unexpected end|end of json|unterminated/iu.test(error.message)
      ? '备份 JSON 提前结束，文件可能已截断。' : '备份文件已损坏，无法读取 JSON，文件也可能不完整。');
  }
  if (!isObject(value) || value.format !== format) throw new BackupError('invalid-format', '这不是 WordFlow 完整备份。');
  if (!versionCheck(value.formatVersion) || !versionCheck(value.databaseVersion)) {
    throw new BackupError('invalid-format', '备份缺少有效的格式版本或数据库版本。');
  }
  const { formatVersion, databaseVersion } = value as unknown as BackupVersion;
  const path = backupMigrationPath({ formatVersion, databaseVersion }, currentBackupVersion, migrations);
  const { integrity, ...payload } = value;
  if (!record({ format: oneOf(format), formatVersion: versionCheck, databaseVersion: versionCheck,
    appVersion: isNonblank, exportedAt: timestamp, counts: isObject, tables: isObject })(payload) ||
    !isObject(integrity) || Object.keys(integrity).length !== 2 || integrity.algorithm !== algorithm ||
    !isString(integrity.sha256) || !/^[a-f0-9]{64}$/u.test(integrity.sha256)) {
    throw new BackupError('invalid-format', '备份头部或完整性信息缺失，文件可能已损坏。');
  }

  // Verify the source envelope before any migration, including its metadata.
  const sourceCounts = payload.counts as JsonObject;
  if (Object.keys(sourceCounts).length !== Object.keys(payload.tables as JsonObject).length ||
      !Object.entries(payload.tables as JsonObject).every(([name, rows]) => Array.isArray(rows) && rows.length === sourceCounts[name])) {
    throw new BackupError('integrity-mismatch', '备份的记录数量与文件内容不一致。');
  }
  let digest: string;
  try {
    digest = await backupDigest(payload);
  } catch (error) {
    if (error instanceof BackupError) throw error;
    throw new BackupError('invalid-format', '无法读取备份完整性信息。');
  }
  if (integrity.sha256 !== digest) throw new BackupError('integrity-mismatch', '备份完整性校验失败，文件内容可能已损坏。');

  const sourceTables = decodeCustomWords(payload.tables, formatVersion >= 2);
  const tables = path.reduce((data, migration) => migration.migrate(data), sourceTables);
  validateBackupTables(tables);
  return {
    preview: { formatVersion, databaseVersion, appVersion: payload.appVersion as string,
      exportedAt: payload.exportedAt as number, includesConsolidation: formatVersion >= 3, counts: countRows(tables) },
    tables,
  };
}

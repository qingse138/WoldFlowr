import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { trackAppWrite } from '../lib/app-writes';
import { now } from '../lib/clock';
import { createFsrsAdapter, type FsrsAdapter } from '../lib/fsrs';
import { hasLearnedRecall } from '../lib/recall-policy';
import { studyDateAt } from '../lib/study-day';
import { createWordId, getWordSpelling } from '../lib/word-identity';
import type { AppSettings, SpellingCard, StudyDate, WordbookId, WordId } from '../types';
import { spellingPrompts, spellingSelections, type SpellingRequest, type SpellingTrainingOptions } from '../types/spelling';
import { readDailyTargets } from './daily-recall-plan';
import { readDataGeneration, runDataWrite, type DataGeneration } from './data-generation';
import { readBriefWordTranslations, wordContentTables } from './dictionary-data';
import { readAppSettings } from './settings';
import { orderedWordbookMembers } from './wordbook-data';

export class SpellingError extends Error {
  constructor(readonly code: 'invalid-input' | 'book-changed' | 'study-date-changed' | 'request-conflict' |
    'session-not-found' | 'stale-operation' | 'settings-changed' | 'quota-reached') {
    super(code);
    this.name = 'SpellingError';
  }
}

export interface DailySpellingPlan {
  studyDate: StudyDate;
  spellingTarget: number;
  completed: number;
  remaining: number;
}

export interface SpellingCandidates {
  wordbookId: WordbookId | null;
  generation: DataGeneration;
  plan: DailySpellingPlan;
  wordIds: WordId[];
  unavailableWordIds: WordId[];
}

export function spellingDayTables(database: WordFlowDatabase) {
  return [database.settings, database.dailyPlans, database.spellingReviews];
}

export function spellingQueueTables(database: WordFlowDatabase) {
  return [...spellingDayTables(database), database.wordbooks, database.wordbookMembers, database.spellingCards,
    database.recallCards, ...wordContentTables(database)];
}

export function spellingOptions(input: SpellingTrainingOptions): SpellingRequest {
  if (!input || !spellingPrompts.includes(input.prompt) || !spellingSelections.includes(input.selection) ||
      (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1)) ||
      (input.selection === 'manual' ? !Array.isArray(input.wordIds) : input.wordIds !== undefined)) {
    throw new SpellingError('invalid-input');
  }
  const wordIds = [...new Set(input.wordIds)];
  if (wordIds.some(id => typeof id !== 'string' || !getWordSpelling(id).trim() || createWordId(getWordSpelling(id)) !== id)) {
    throw new SpellingError('invalid-input');
  }
  return { prompt: input.prompt, selection: input.selection, limit: input.limit ?? null, wordIds };
}

export async function readSpellingDay(database: WordFlowDatabase, settings: AppSettings, studyDate: StudyDate) {
  const { spellingTarget } = await readDailyTargets(database, settings, studyDate);
  const done = new Set<WordId>();
  await database.spellingReviews.where('studyDate').equals(studyDate).each(row => {
    if (row.submission?.source === 'daily') done.add(row.wordId);
  });
  const plan: DailySpellingPlan = { studyDate, spellingTarget, completed: done.size,
    remaining: Math.max(0, spellingTarget - done.size) };
  return { done, plan };
}

export function isUnpracticed(card: SpellingCard | undefined) {
  return !card || card.status === 'unpracticed';
}

export function isDailySpellingCandidate(wordId: WordId, card: SpellingCard | undefined, at: number, done: ReadonlySet<WordId>) {
  return !done.has(wordId) && (!card || card.status === 'unpracticed' || card.fsrs.dueAt <= at);
}

/** Use the latest card and stable settings from the caller's transaction. */
export async function selectSpellingWords(database: WordFlowDatabase, wordbookId: WordbookId, request: SpellingRequest,
    { plan, done }: Awaited<ReturnType<typeof readSpellingDay>>, at: Date, adapter: FsrsAdapter | null, random: () => number) {
  const { selection, prompt } = request;
  const limit = Math.min(request.limit ?? Infinity, selection === 'daily' ? plan.remaining : Infinity);
  if (limit === 0) return { wordIds: [], unavailableWordIds: [] };

  let ids: WordId[];
  if (selection === 'manual') {
    const members = await database.wordbookMembers.bulkGet(request.wordIds.map(id => [wordbookId, id]));
    ids = members.flatMap(member => member ? [member.wordId] : []);
  } else {
    const keys = await orderedWordbookMembers(database, wordbookId).primaryKeys();
    ids = keys.map(([, id]) => id);
  }

  if (selection === 'randomLearned') {
    const cards = await database.recallCards.bulkGet(ids);
    ids = ids.filter((_, index) => hasLearnedRecall(cards[index]));
    for (let index = ids.length - 1; index > 0; index--) {
      const value = random();
      if (!(value >= 0 && value < 1)) throw new SpellingError('invalid-input');
      const other = Math.floor(value * (index + 1));
      [ids[index], ids[other]] = [ids[other], ids[index]];
    }
  } else if (selection !== 'manual') {
    const cards = await database.spellingCards.bulkGet(ids);
    if (selection === 'daily') {
      if (!adapter) throw new SpellingError('settings-changed');
      const due: Array<{ wordId: WordId; dueAt: number; retrievability: number }> = [];
      const unpracticed: WordId[] = [];
      for (const [index, wordId] of ids.entries()) {
        const card = cards[index];
        if (!isDailySpellingCandidate(wordId, card, +at, done)) continue;
        if (!card || isUnpracticed(card)) unpracticed.push(wordId);
        else due.push({ wordId, dueAt: card.fsrs.dueAt, retrievability: adapter.retrievability(card.fsrs, at) ?? 1 });
      }
      due.sort((a, b) => a.retrievability - b.retrievability || a.dueAt - b.dueAt ||
        (a.wordId < b.wordId ? -1 : Number(a.wordId > b.wordId)));
      ids = [...due.map(row => row.wordId), ...unpracticed];
    } else if (selection === 'unpracticed') {
      ids = ids.filter((_, index) => isUnpracticed(cards[index]));
    } else {
      ids = cards.flatMap(card => card?.status === 'incorrect' ? [card] : [])
        .sort((a, b) => (b.fsrs.lastReviewAt ?? -Infinity) - (a.fsrs.lastReviewAt ?? -Infinity))
        .map(card => card.wordId);
    }
  }
  if (prompt === 'dictation') return { wordIds: ids.slice(0, limit), unavailableWordIds: [] };
  const translations = await readBriefWordTranslations(database, ids);
  return { wordIds: ids.filter((_, index) => translations[index]).slice(0, limit),
    unavailableWordIds: ids.filter((_, index) => !translations[index]) };
}

export function createSpellingQueueService(database: WordFlowDatabase, clock = now, random = Math.random) {
  const dayTables = spellingDayTables(database);

  function getDailySpellingPlan() {
    return database.transaction('r', [database.runtimeState, ...dayTables], async () => {
      const settings = await readAppSettings(database);
      const studyDate = studyDateAt(clock(), settings.dayBoundaryMinutes);
      const { plan } = await readSpellingDay(database, settings, studyDate);
      return { ...plan, generation: await readDataGeneration(database) };
    });
  }

  const updateDailySpellingPlan = trackAppWrite((spellingTarget: number, expectedStudyDate: StudyDate, generation: DataGeneration) => {
    if (!Number.isSafeInteger(spellingTarget) || spellingTarget < 0) throw new SpellingError('invalid-input');
    return runDataWrite(database, generation, dayTables, async () => {
      const settings = await readAppSettings(database);
      const studyDate = studyDateAt(clock(), settings.dayBoundaryMinutes);
      if (expectedStudyDate !== studyDate) throw new SpellingError('study-date-changed');
      const targets = await readDailyTargets(database, settings, studyDate);
      await database.dailyPlans.put({ ...targets, studyDate, spellingTarget });
      const { plan } = await readSpellingDay(database, settings, studyDate);
      return { ...plan, generation };
    });
  });

  async function getSpellingCandidates(input: SpellingTrainingOptions): Promise<SpellingCandidates> {
    const request = spellingOptions(input);
    const initialRetention = request.selection === 'daily' ? (await readAppSettings(database)).desiredRetention : null;
    const adapter = initialRetention === null ? null : await createFsrsAdapter(initialRetention);
    return database.transaction('r', [database.runtimeState, ...spellingQueueTables(database)], async () => {
      const settings = await readAppSettings(database);
      if (initialRetention !== null && initialRetention !== settings.desiredRetention) throw new SpellingError('settings-changed');
      const at = clock();
      const day = await readSpellingDay(database, settings, studyDateAt(at, settings.dayBoundaryMinutes));
      const generation = await readDataGeneration(database);
      const bookId = settings.activeWordbookId;
      if (bookId === null || !await database.wordbooks.get(bookId)) {
        return { wordbookId: null, generation, plan: day.plan, wordIds: [], unavailableWordIds: [] };
      }
      return { wordbookId: bookId, generation, plan: day.plan,
        ...await selectSpellingWords(database, bookId, request, day, at, adapter, random) };
    });
  }

  return { getDailySpellingPlan, updateDailySpellingPlan, getSpellingCandidates };
}

export const { getDailySpellingPlan, updateDailySpellingPlan, getSpellingCandidates } = createSpellingQueueService(db);

import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { now } from '../lib/clock';
import { hasLearnedRecall } from '../lib/recall-policy';
import { studyDateAt } from '../lib/study-day';
import type { AppSettings, StudyDate, WordbookId, WordId } from '../types';
import type { ConsolidationOrder, ConsolidationQueueItem, ConsolidationSelection } from '../types/consolidation';
import { readDataGeneration, type DataGeneration } from './data-generation';
import { readAppSettings } from './settings';
import { orderedWordbookMembers } from './wordbook-data';

export interface ConsolidationOptions {
  selection?: ConsolidationSelection;
  order?: ConsolidationOrder;
}

export interface ConsolidationCandidates extends Required<ConsolidationOptions> {
  wordbookId: WordbookId | null;
  studyDate: StudyDate;
  generation: DataGeneration;
  items: ConsolidationQueueItem[];
}

export class ConsolidationError extends Error {
  constructor(readonly code: 'invalid-input' | 'book-changed' | 'study-date-changed' |
    'session-not-found' | 'round-active' | 'round-abandoned' | 'stale-operation' | 'request-conflict') {
    super(code);
    this.name = 'ConsolidationError';
  }
}

export function consolidationCandidateTables(database: WordFlowDatabase) {
  return [database.settings, database.wordbooks, database.wordbookMembers, database.recallCards, database.recallReviews];
}

export function consolidationOptions({ selection = 'all', order = 'wordbook' }: ConsolidationOptions = {}) {
  if (!['new', 'review', 'all'].includes(selection) || !['wordbook', 'random'].includes(order)) {
    throw new ConsolidationError('invalid-input');
  }
  return { selection, order };
}

/** Caller owns the transaction, including the normal recall history and the current book. */
export async function readConsolidationCandidates(database: WordFlowDatabase, settings: AppSettings, studyDate: StudyDate,
    { selection, order }: Required<ConsolidationOptions>, random: () => number): Promise<ConsolidationQueueItem[]> {
  const bookId = settings.activeWordbookId;
  if (bookId === null || !await database.wordbooks.get(bookId)) return [];
  const flags = new Map<WordId, { new: boolean; review: boolean }>();
  await database.recallReviews.where('studyDate').equals(studyDate).each(row => {
    const mark = flags.get(row.wordId) ?? { new: false, review: false };
    mark[row.task === 'new' ? 'new' : 'review'] = true;
    flags.set(row.wordId, mark);
  });
  if (flags.size === 0) return [];

  const keys = await orderedWordbookMembers(database, bookId).primaryKeys();
  const selected = keys.map(([, id]) => id).filter(id => {
    const mark = flags.get(id);
    return mark && (selection === 'all' || mark[selection]);
  });
  const cards = await database.recallCards.bulkGet(selected);
  const items: ConsolidationQueueItem[] = [];
  for (const [index, wordId] of selected.entries()) {
    const card = cards[index];
    if (!hasLearnedRecall(card)) continue;
    const mark = flags.get(wordId)!;
    const tasks: ConsolidationQueueItem['tasks'] = [];
    if (mark.new) tasks.push('new');
    if (mark.review) tasks.push('review');
    items.push({ wordId, tasks, firstLearnedAt: card.firstLearnedAt });
  }
  if (order === 'random') {
    for (let index = items.length - 1; index > 0; index--) {
      const value = random();
      if (!Number.isFinite(value) || value < 0 || value >= 1) throw new ConsolidationError('invalid-input');
      const other = Math.floor(value * (index + 1));
      [items[index], items[other]] = [items[other], items[index]];
    }
  }
  return items;
}

export function createConsolidationCandidateService(database: WordFlowDatabase, clock = now, random = Math.random) {
  function getConsolidationCandidates(options?: ConsolidationOptions): Promise<ConsolidationCandidates> {
    const query = consolidationOptions(options);
    return database.transaction('r', [database.runtimeState, ...consolidationCandidateTables(database)], async () => {
      const settings = await readAppSettings(database);
      const studyDate = studyDateAt(clock(), settings.dayBoundaryMinutes);
      const generation = await readDataGeneration(database);
      return { ...query, wordbookId: settings.activeWordbookId, studyDate, generation,
        items: await readConsolidationCandidates(database, settings, studyDate, query, random) };
    });
  }
  return { getConsolidationCandidates };
}

export const { getConsolidationCandidates } = createConsolidationCandidateService(db);

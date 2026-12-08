import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { now } from '../lib/clock';
import { hasLearnedRecall, isRecallDue, recallStatus, type RecallStatus } from '../lib/recall-policy';
import { getWordSpelling, normalizeWordForMatch } from '../lib/word-identity';
import type { SpellingStatus, Timestamp, WordbookId, WordId } from '../types';
import { readBriefWordTranslations, wordContentTables } from './dictionary-data';
import { orderedWordbookMembers, requireWordbook, WordbookError } from './wordbook-data';

const filters = ['all', 'learned', 'unlearned', 'due', 'mastered', 'unpracticed', 'practiced', 'spellingIncorrect'] as const;
const sorts = ['alphabetical', 'importOrder', 'learnedAt', 'dueAt', 'familiarity'] as const;
export type LearningWordFilter = typeof filters[number];
export type LearningWordSort = typeof sorts[number];

export interface LearningWordListOptions {
  search?: string;
  filter?: LearningWordFilter;
  sort?: LearningWordSort;
  direction?: 'asc' | 'desc';
  offset?: number;
  limit?: number;
}

export interface LearningWordListItem {
  wordId: WordId;
  word: string;
  position: number;
  translation: string;
  recallStatus: RecallStatus;
  spellingStatus: SpellingStatus;
  firstLearnedAt: Timestamp | null;
  nextReviewAt: Timestamp | null;
  isDue: boolean;
}

export interface LearningWordListPage { total: number; items: LearningWordListItem[] }

type Candidate = Pick<LearningWordListItem, 'wordId' | 'word' | 'position'> & { translation?: string };
type Row = Omit<LearningWordListItem, 'translation'> & { translation?: string; stability: number };

const collator = new Intl.Collator('en', { sensitivity: 'base' });
const familiarity: Record<RecallStatus, number> = { unlearned: 0, learning: 1, mastered: 2 };

function compareByPosition(a: Candidate, b: Candidate): number {
  return a.position - b.position || (a.wordId < b.wordId ? -1 : a.wordId > b.wordId ? 1 : 0);
}

function compareDate(a: Timestamp | null, b: Timestamp | null, order: number): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return (a - b) * order;
}

function compareRows(a: Row, b: Row, sort: LearningWordSort, order: number): number {
  switch (sort) {
    case 'importOrder': return compareByPosition(a, b) * order;
    case 'alphabetical': return collator.compare(a.word, b.word) * order || compareByPosition(a, b);
    case 'learnedAt': return compareDate(a.firstLearnedAt, b.firstLearnedAt, order) || compareByPosition(a, b);
    case 'dueAt': return compareDate(a.nextReviewAt, b.nextReviewAt, order) || compareByPosition(a, b);
    case 'familiarity':
      return ((familiarity[a.recallStatus] - familiarity[b.recallStatus]) || (a.stability - b.stability)) * order ||
        compareByPosition(a, b);
  }
}

function includesStatus(row: Row, filter: LearningWordFilter): boolean {
  switch (filter) {
    case 'all': return true;
    case 'learned': return row.recallStatus !== 'unlearned';
    case 'unlearned': return row.recallStatus === 'unlearned';
    case 'due': return row.isDue;
    case 'mastered': return row.recallStatus === 'mastered';
    case 'unpracticed': return row.spellingStatus === 'unpracticed';
    case 'practiced': return row.spellingStatus !== 'unpracticed';
    case 'spellingIncorrect': return row.spellingStatus === 'incorrect';
  }
}

async function readRows(database: WordFlowDatabase, candidates: Candidate[], at: Timestamp): Promise<Row[]> {
  const keys = candidates.map(row => row.wordId);
  const [recall, spelling] = await Promise.all([database.recallCards.bulkGet(keys), database.spellingCards.bulkGet(keys)]);
  return candidates.map((row, i) => {
    const card = recall[i];
    const learned = hasLearnedRecall(card);
    return { ...row, recallStatus: recallStatus(card), spellingStatus: spelling[i]?.status ?? 'unpracticed',
      firstLearnedAt: learned ? card.firstLearnedAt : null, nextReviewAt: learned ? card.fsrs.dueAt : null,
      isDue: isRecallDue(card, at), stability: learned ? card.fsrs.stability : 0 };
  });
}

export function createLearningWordListService(database: WordFlowDatabase, clock = now) {
  async function listLearningWords(wordbookId: WordbookId, options: LearningWordListOptions = {}): Promise<LearningWordListPage> {
    const { search = '', filter = 'all', sort = 'importOrder', direction = 'asc', offset = 0, limit = 100 } = options;
    if (typeof search !== 'string' || !filters.includes(filter) || !sorts.includes(sort) ||
        (direction !== 'asc' && direction !== 'desc') || !Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      throw new WordbookError('invalid-input', 'Choose a supported filter and sort, a nonnegative offset and a limit from 1 to 500.');
    }
    const keyword = normalizeWordForMatch(search);
    const pageOnIndex = !keyword && filter === 'all' && sort === 'importOrder';
    const tables = [database.wordbooks, database.wordbookMembers, database.recallCards, database.spellingCards,
      ...wordContentTables(database)];
    return database.transaction('r', tables, async () => {
      await requireWordbook(database, wordbookId);
      const at = +clock();
      const book = orderedWordbookMembers(database, wordbookId);
      const [count, members] = pageOnIndex ? await Promise.all([
        book.count(), (direction === 'asc' ? book.clone() : book.clone().reverse()).offset(offset).limit(limit).toArray(),
      ]) : [null, await book.toArray()];
      const translations = keyword ? await readBriefWordTranslations(database, members.map(row => row.wordId)) : undefined;
      const candidates: Candidate[] = members.map(({ wordId, position }, i) => ({
        wordId, position, word: getWordSpelling(wordId), translation: translations?.[i],
      }));
      const matching = keyword ? candidates.filter(row => normalizeWordForMatch(row.word).includes(keyword) ||
        normalizeWordForMatch(row.translation ?? '').includes(keyword)) : candidates;
      const rows = (await readRows(database, matching, at)).filter(row => includesStatus(row, filter));
      const order = direction === 'asc' ? 1 : -1;
      const page = pageOnIndex ? rows : rows.sort((a, b) => compareRows(a, b, sort, order)).slice(offset, offset + limit);
      const brief = translations ? undefined : await readBriefWordTranslations(database, page.map(row => row.wordId));
      return { total: count ?? rows.length, items: page.map(({ stability: _stability, translation, ...row }, i) => ({
        ...row, translation: translation ?? brief?.[i] ?? '',
      })) };
    });
  }

  return { listLearningWords };
}

export const { listLearningWords } = createLearningWordListService(db);

import { Dexie, type EntityTable, type Table } from 'dexie';
import type {
  AppSettings,
  CustomWord,
  DailyPlan,
  DictionaryEntry,
  LearningSession,
  RecallCard,
  RecallReview,
  SpellingCard,
  SpellingReview,
  Wordbook,
  WordbookId,
  WordbookMember,
  WordId,
  WordNote,
} from '../types';
import type { DictionaryImportState } from './dictionary-import';

interface StoredDictionaryEntry extends DictionaryEntry {
  version: string;
}

export const databaseVersion = 1;

export class WordFlowDatabase extends Dexie {
  declare dictionary: Table<StoredDictionaryEntry, [string, WordId]>;
  declare dictionaryImports: EntityTable<DictionaryImportState, 'id'>;
  declare customWords: EntityTable<CustomWord, 'id'>;
  declare wordNotes: EntityTable<WordNote, 'wordId'>;
  declare wordbooks: EntityTable<Wordbook, 'id'>;
  declare wordbookMembers: Table<WordbookMember, [WordbookId, WordId]>;
  declare recallCards: EntityTable<RecallCard, 'wordId'>;
  declare recallReviews: EntityTable<RecallReview, 'id'>;
  declare spellingCards: EntityTable<SpellingCard, 'wordId'>;
  declare spellingReviews: EntityTable<SpellingReview, 'id'>;
  declare dailyPlans: EntityTable<DailyPlan, 'studyDate'>;
  declare learningSessions: EntityTable<LearningSession, 'id'>;
  declare settings: EntityTable<AppSettings, 'id'>;

  constructor(name = 'WordFlow') {
    super(name);

    this.version(1).stores({
      dictionary: '[version+id], [version+normalizedWord]',
      dictionaryImports: 'id',
      customWords: 'id, normalizedWord',
      wordNotes: 'wordId',
      wordbooks: 'id',
      wordbookMembers: '[wordbookId+wordId], [wordbookId+position], wordId',
      recallCards: 'wordId, fsrs.dueAt',
      recallReviews: 'id, [wordId+reviewedAt], [sessionId+reviewedAt], studyDate',
      spellingCards: 'wordId, fsrs.dueAt',
      spellingReviews: 'id, [wordId+reviewedAt], [sessionId+reviewedAt], studyDate',
      dailyPlans: 'studyDate',
      learningSessions: 'id, studyDate, [mode+scope+status+updatedAt], [wordbookId+mode+scope+status+updatedAt]',
      settings: 'id',
    });
  }
}

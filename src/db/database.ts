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

export class WordFlowDatabase extends Dexie {
  declare dictionary: EntityTable<DictionaryEntry, 'id'>;
  declare customWords: EntityTable<CustomWord, 'id'>;
  declare wordNotes: EntityTable<WordNote, 'id'>;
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
      dictionary: 'id, normalizedWord',
      customWords: 'id, normalizedWord',
      wordNotes: 'id, wordId',
      wordbooks: 'id',
      wordbookMembers: '[wordbookId+wordId], [wordbookId+position], wordId',
      recallCards: 'wordId, fsrs.dueAt',
      recallReviews: 'id, [wordId+reviewedAt], studyDate',
      spellingCards: 'wordId, fsrs.dueAt',
      spellingReviews: 'id, [wordId+reviewedAt], studyDate',
      dailyPlans: 'studyDate',
      learningSessions: 'id, studyDate, [wordbookId+mode]',
      settings: 'id',
    });
  }
}

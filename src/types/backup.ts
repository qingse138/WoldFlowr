import type {
  AppSettings, CustomWord, DailyPlan, LearningSession, RecallCard, RecallReview,
  SpellingCard, SpellingReview, Timestamp, Wordbook, WordbookMember, WordNote,
} from './index';
import type { ConsolidationRating, ConsolidationSession } from './consolidation';

export interface BackupTables {
  customWords: CustomWord[];
  wordNotes: WordNote[];
  wordbooks: Wordbook[];
  wordbookMembers: WordbookMember[];
  recallCards: RecallCard[];
  recallReviews: RecallReview[];
  spellingCards: SpellingCard[];
  spellingReviews: SpellingReview[];
  dailyPlans: DailyPlan[];
  learningSessions: LearningSession[];
  settings: Array<Pick<AppSettings, 'id'> & Partial<Omit<AppSettings, 'id'>>>;
  consolidationSessions: ConsolidationSession[];
  consolidationRatings: ConsolidationRating[];
}

export interface BackupPreview {
  formatVersion: number;
  databaseVersion: number;
  appVersion: string;
  exportedAt: Timestamp;
  includesConsolidation: boolean;
  counts: Readonly<Record<keyof BackupTables, number>>;
}

export interface BackupFile {
  readonly filename: string;
  readonly text: string;
  readonly exportedAt: Timestamp;
}

/** The issuing service owns the validated data. Pass this exact object back to it. */
export interface ValidatedBackup {
  readonly preview: Readonly<BackupPreview>;
}

/** Each attempt binds a validated import to one snapshot of the local data. */
export interface RestorePreparation {
  readonly protectionBackup: BackupFile;
}

export type RestoreResult =
  | { status: 'restored'; syncWarning?: true }
  | { status: 'confirmation-expired'; preparation: RestorePreparation };

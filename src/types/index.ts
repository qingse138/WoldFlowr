/** Stable across dictionary versions and shared by memberships and learning records. */
export type WordId = string;
export type WordbookId = string;
/** Milliseconds since the Unix epoch. */
export type Timestamp = number;
/** Device-local study day in YYYY-MM-DD form, after applying the day boundary. */
export type StudyDate = string;

export interface DictionaryEntry {
  id: WordId;
  word: string;
  normalizedWord: string;
  phonetic: string;
  translation: string;
  definition: string;
  partOfSpeech: string;
  inflections: Array<{ label: string; form: string }>;
  tags: string[];
  collins: number;
  oxford: boolean;
}

export interface CustomWord {
  id: WordId;
  word: string;
  normalizedWord: string;
  translation: string;
  definition?: string;
  phonetic?: string;
  partOfSpeech?: string;
}

export interface WordNote {
  id: string;
  wordId: WordId;
  text: string;
  examples: string[];
}

export interface Wordbook {
  id: WordbookId;
  name: string;
  createdAt: Timestamp;
}

export interface WordbookMember {
  wordbookId: WordbookId;
  wordId: WordId;
  position: number;
}

export type RecallRating = 'Again' | 'Hard' | 'Good' | 'Easy';
export type SpellingRating = Exclude<RecallRating, 'Easy'>;
export type FsrsMemoryState = 'new' | 'learning' | 'review' | 'relearning';

/** Scheduling data saved separately for recall and spelling. */
export interface FsrsCardState {
  state: FsrsMemoryState;
  dueAt: Timestamp;
  lastReviewAt: Timestamp | null;
  stability: number;
  difficulty: number;
  elapsedDays: number;
  scheduledDays: number;
  learningSteps: number;
  reps: number;
  lapses: number;
}

export interface RecallCard {
  wordId: WordId;
  fsrs: FsrsCardState;
  firstLearnedAt: Timestamp | null;
  learningCount: number;
  reviewCount: number;
}

export type RecallTask = 'new' | 'review' | 'earlyReview';

export interface RecallReview {
  id: string;
  wordId: WordId;
  sessionId: string;
  studyDate: StudyDate;
  reviewedAt: Timestamp;
  task: RecallTask;
  rating: RecallRating;
}

export type SpellingStatus = 'unpracticed' | 'incorrect' | 'correct' | 'mastered';

export interface SpellingCard {
  wordId: WordId;
  fsrs: FsrsCardState;
  status: SpellingStatus;
  consecutiveFirstTryWithoutHints: number;
}

export interface SpellingReview {
  id: string;
  wordId: WordId;
  sessionId: string;
  studyDate: StudyDate;
  reviewedAt: Timestamp;
  rating: SpellingRating;
}

export interface DailyPlan {
  studyDate: StudyDate;
  newWordTarget: number;
  reviewTarget: number;
  spellingTarget: number;
}

interface SessionDetails {
  id: string;
  studyDate: StudyDate;
  wordbookId: WordbookId;
  position: number;
  startedAt: Timestamp;
  completedAt: Timestamp | null;
  activeDurationMs: number;
}

export type LearningSession = SessionDetails & (
  | { mode: 'recall'; queue: Array<{ wordId: WordId; task: RecallTask }> }
  | { mode: 'spelling'; queue: WordId[] }
);

export interface AppSettings {
  id: 'app';
  activeWordbookId: WordbookId | null;
  reviewAcrossWordbooks: boolean;
  desiredRetention: number;
  dayBoundaryMinutes: number;
  pronunciation: 'en-GB' | 'en-US';
  theme: 'light' | 'dark' | 'system';
  backupReminderDays: number;
  lastBackupAt: Timestamp | null;
}

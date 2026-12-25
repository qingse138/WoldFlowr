import type { RecallRating, StudyDate, Timestamp, WordbookId, WordId } from './index';

export type ConsolidationSelection = 'new' | 'review' | 'all';
export type ConsolidationOrder = 'wordbook' | 'random';

export interface ConsolidationQueueItem {
  wordId: WordId;
  firstLearnedAt: Timestamp;
  /** The normal recall tasks that made the word eligible on the original study day. */
  tasks: Array<'new' | 'review'>;
}

export interface ConsolidationSession {
  id: string;
  wordbookId: WordbookId;
  studyDate: StudyDate;
  selection: ConsolidationSelection;
  order: ConsolidationOrder;
  snapshot: ConsolidationQueueItem[];
  /** Snapshot word IDs still pending, including spaced repeats. */
  pending: WordId[];
  repeating: WordId[];
  position: number;
  lastWordId: WordId | null;
  continuedWordId: WordId | null;
  startedAt: Timestamp;
  updatedAt: Timestamp;
  completedAt: Timestamp | null;
  abandonedAt?: Timestamp;
  activeDurationMs: number;
}

export interface ConsolidationRating {
  id: string;
  wordId: WordId;
  sessionId: string;
  position: number;
  rating: RecallRating;
  /** The actual study day at scoring, which can differ from the round's day. */
  studyDate: StudyDate;
  ratedAt: Timestamp;
  activeDurationMs: number;
}

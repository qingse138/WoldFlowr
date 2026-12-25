import type { LearningScope, StudyDate, Timestamp, WordbookId } from './index';
import type { ConsolidationOrder, ConsolidationSelection } from './consolidation';
import type { SpellingPrompt, SpellingSelection } from './spelling';

export type SessionAbandonKind = 'spelling' | 'consolidation';

export type SessionAbandonErrorCode =
  | 'invalid-input'
  | 'confirmation-required'
  | 'session-not-found'
  | 'already-completed'
  | 'already-abandoned'
  | 'preview-changed';

export type UnfinishedSpellingAvailability =
  | 'ready'
  | 'quota-reached'
  | 'no-pending-words'
  | 'book-changed'
  | 'book-deleted';

export type UnfinishedConsolidationAvailability =
  | 'ready'
  | 'awaiting-continuation'
  | 'no-pending-words'
  | 'book-changed'
  | 'book-deleted';

export interface UnfinishedSpellingSessionItem {
  sessionId: string;
  wordbookId: WordbookId;
  wordbookName: string | null;
  wordbookExists: boolean;
  isActiveWordbook: boolean;
  studyDate: StudyDate;
  currentStudyDate: StudyDate;
  isPastStudyDate: boolean;
  prompt: SpellingPrompt;
  selection: SpellingSelection | null;
  scope: LearningScope;
  position: number;
  queueLength: number;
  /** Actual persisted spellingReviews count for this session (never derived from position). */
  scoredCount: number;
  /** Distinct WordIds scored in persisted spellingReviews for this session. */
  uniqueAnsweredCount: number;
  /** Persisted unvisited queue items: queueLength - position. */
  remainingCount: number;
  /** Remaining queue items currently eligible to be presented if resumed now. */
  actionableRemainingCount: number;
  hintsUsedCount: number;
  availabilityState: UnfinishedSpellingAvailability;
  activeDurationMs: number;
  startedAt: Timestamp;
  updatedAt: Timestamp;
  canResumeDirectly: boolean;
}

export interface UnfinishedSpellingSessionList {
  generation: number;
  currentStudyDate: StudyDate;
  activeWordbookId: WordbookId | null;
  sessions: UnfinishedSpellingSessionItem[];
}

export interface UnfinishedConsolidationSessionItem {
  sessionId: string;
  wordbookId: WordbookId;
  wordbookName: string | null;
  wordbookExists: boolean;
  isActiveWordbook: boolean;
  studyDate: StudyDate;
  currentStudyDate: StudyDate;
  isPastStudyDate: boolean;
  selection: ConsolidationSelection;
  order: ConsolidationOrder;
  snapshotCount: number;
  position: number;
  /** Actual persisted consolidationRatings count for this session. */
  scoredCount: number;
  /** Distinct WordIds scored in persisted consolidationRatings for this session. */
  uniqueScoredWordCount: number;
  /** Persisted pending queue length. */
  remainingCount: number;
  /** Remaining pending items currently eligible (member present & matching firstLearnedAt). */
  actionableRemainingCount: number;
  /** Persisted repeating queue length (words still needing spaced repetition). */
  repeatingCount: number;
  awaitingContinuation: boolean;
  availabilityState: UnfinishedConsolidationAvailability;
  activeDurationMs: number;
  startedAt: Timestamp;
  updatedAt: Timestamp;
  canResumeDirectly: boolean;
}

export interface UnfinishedConsolidationSessionList {
  generation: number;
  currentStudyDate: StudyDate;
  activeWordbookId: WordbookId | null;
  sessions: UnfinishedConsolidationSessionItem[];
}

export interface AbandonSessionPreviewRequest {
  kind: SessionAbandonKind;
  sessionId: string;
  expectedGeneration?: number;
}

export type AbandonSessionPreview = (
  | ({ kind: 'spelling' } & UnfinishedSpellingSessionItem)
  | ({ kind: 'consolidation' } & UnfinishedConsolidationSessionItem)
) & {
  generation: number;
  confirmation: string;
};

export interface ConfirmAbandonSessionInput {
  kind: SessionAbandonKind;
  sessionId: string;
  confirmation: string;
  confirmed: true;
}

export interface AbandonSessionResult {
  kind: SessionAbandonKind;
  sessionId: string;
  wordbookId: WordbookId;
  abandonedAt: Timestamp;
  preservedScoredCount: number;
  preservedDurationMs: number;
  generation: number;
}

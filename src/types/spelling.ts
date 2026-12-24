import type { AppSettings, LearningSession, StudyDate, WordbookId, WordId } from './index.ts';

export const spellingPrompts = ['translation', 'dictation'] as const;
export const spellingSelections = ['daily', 'randomLearned', 'unpracticed', 'incorrect', 'manual'] as const;
export const spellingHintKinds = ['first-letter', 'length', 'partial-letters'] as const;

export type SpellingPrompt = typeof spellingPrompts[number];
export type SpellingSelection = typeof spellingSelections[number];
export type SpellingHintKind = typeof spellingHintKinds[number];
export type SpellingSession = Extract<LearningSession, { mode: 'spelling' }>;

export type SpellingTrainingOptions = {
  prompt: SpellingPrompt;
  limit?: number;
} & (
  | { selection: Exclude<SpellingSelection, 'manual'>; wordIds?: never }
  | { selection: 'manual'; wordIds: readonly WordId[] }
);

export interface SpellingRequest {
  prompt: SpellingPrompt;
  selection: SpellingSelection;
  limit: number | null;
  wordIds: WordId[];
}

export interface SpellingCheckpoint {
  /** Null when continuing a session from a release before 3A. */
  request: SpellingRequest | null;
  hintsUsed: SpellingHintKind[];
}

export interface SpellingSubmission {
  position: number;
  answer: string;
  hintsUsed: SpellingHintKind[];
  source: 'daily' | 'selected';
  activeDurationMs: number;
}

export interface WordPronunciation {
  wordId: WordId;
  accent: AppSettings['pronunciation'];
}

export type SpellingResetSource =
  | { kind: 'wordbook'; wordbookId: WordbookId }
  | { kind: 'word' };

export interface SpellingResetRequest {
  source: SpellingResetSource;
  wordIds: readonly WordId[];
  expectedGeneration?: number;
}

export interface SpellingResetAffectedWordbook {
  wordbookId: WordbookId;
  name: string;
  isSource: boolean;
  isActive: boolean;
  affectedWordCount: number;
}

export interface SpellingResetActiveSessionImpact {
  sessionId: string;
  wordbookId: WordbookId;
  wordbookName: string;
  studyDate: StudyDate;
  prompt: SpellingPrompt;
  selection: SpellingSelection | null;
  position: number;
  queueLength: number;
  blockedWordIds: WordId[];
  /** Subset of blockedWordIds that are no longer members of this session's wordbook (still blocked while session.position has not advanced past them). */
  removedFromSessionWordbookIds: WordId[];
  includesCurrentWord: boolean;
}

export interface SpellingResetPreview {
  source: SpellingResetSource;
  sourceWordbookName: string | null;
  wordIds: WordId[];
  selectedCount: number;
  resettableWordIds: WordId[];
  resettableCount: number;
  unpracticedWordIds: WordId[];
  unpracticedCount: number;
  missingWordIds: WordId[];
  missingCount: number;
  affectedWordbooks: SpellingResetAffectedWordbook[];
  sharedOtherWordbooks: SpellingResetAffectedWordbook[];
  blockingActiveSessions: SpellingResetActiveSessionImpact[];
  canReset: boolean;
  generation: number;
  confirmation: string;
}

export interface ConfirmSpellingResetInput {
  source: SpellingResetSource;
  wordIds: readonly WordId[];
  confirmation: string;
  confirmed: true;
}

export interface SpellingResetResult {
  resetCount: number;
  resetWordIds: WordId[];
  affectedWordbookIds: WordbookId[];
  generation: number;
}

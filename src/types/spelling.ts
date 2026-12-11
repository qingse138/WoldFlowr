import type { AppSettings, LearningSession, WordId } from './index.ts';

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

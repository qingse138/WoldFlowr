import type { FsrsCardState, LearningSession, SpellingCard, SpellingRating, SpellingReview, WordId } from '../types';
import type { SpellingHintKind, SpellingSubmission } from '../types/spelling';
import { getWordSpelling } from './word-identity';

export const spellingMasteryStreak = 3;
export const spellingSessionPrefix = 'spelling:';

export function isSpellingRequestId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(value);
}

export function isSpellingSessionId(id: string) {
  return id.startsWith(spellingSessionPrefix) && isSpellingRequestId(id.slice(spellingSessionPrefix.length));
}

export type SpellingCharacter =
  | { kind: 'match' | 'incorrect'; expected: string; actual: string; expectedIndex: number; actualIndex: number }
  | { kind: 'missing'; expected: string; expectedIndex: number }
  | { kind: 'extra'; actual: string; actualIndex: number };

export interface SpellingComparison {
  correct: boolean;
  characters: SpellingCharacter[];
}

export function normalizeSpellingAnswer(text: string) {
  return text.trim().toLowerCase();
}

/** Align normalized Unicode code points. Prefer a substitution over equally costly insertions/deletions. */
export function compareSpelling(expected: string, answer: string): SpellingComparison {
  const target = Array.from(normalizeSpellingAnswer(expected));
  const input = Array.from(normalizeSpellingAnswer(answer));
  const characters: SpellingCharacter[] = [];
  let prefix = 0;
  while (prefix < target.length && target[prefix] === input[prefix]) {
    characters.push({ kind: 'match', expected: target[prefix], actual: input[prefix],
      expectedIndex: prefix, actualIndex: prefix });
    prefix++;
  }
  if (prefix === target.length && prefix === input.length) return { correct: true, characters };

  const edits = Array.from({ length: target.length - prefix + 1 }, () => new Uint32Array(input.length - prefix + 1));
  for (let i = prefix; i <= target.length; i++) edits[i - prefix][0] = i - prefix;
  for (let j = prefix; j <= input.length; j++) edits[0][j - prefix] = j - prefix;
  for (let i = 1; i < edits.length; i++) {
    for (let j = 1; j < edits[i].length; j++) {
      const substitution = Number(target[prefix + i - 1] !== input[prefix + j - 1]);
      edits[i][j] = Math.min(edits[i - 1][j] + 1, edits[i][j - 1] + 1, edits[i - 1][j - 1] + substitution);
    }
  }

  const changes: SpellingCharacter[] = [];
  let i = target.length - prefix;
  let j = input.length - prefix;
  while (i > 0 || j > 0) {
    const expectedIndex = prefix + i - 1;
    const actualIndex = prefix + j - 1;
    const expected = target[expectedIndex];
    const actual = input[actualIndex];
    const same = expected === actual;
    if (i > 0 && j > 0 && edits[i][j] === edits[i - 1][j - 1] + Number(!same)) {
      changes.push({ kind: same ? 'match' : 'incorrect', expected, actual, expectedIndex, actualIndex });
      i--;
      j--;
    } else if (i > 0 && edits[i][j] === edits[i - 1][j] + 1) {
      changes.push({ kind: 'missing', expected, expectedIndex });
      i--;
    } else {
      changes.push({ kind: 'extra', actual, actualIndex });
      j--;
    }
  }
  for (const change of changes.reverse()) characters.push(change);
  return { correct: false, characters };
}

export type SpellingHint =
  | { kind: 'length'; length: number }
  | { kind: 'first-letter' | 'partial-letters'; letters: Array<{ index: number; letter: string }> };

export function describeSpellingHint(word: string, kind: SpellingHintKind): SpellingHint {
  const letters = Array.from(word, (letter, index) => ({ letter, index }));
  if (kind === 'length') return { kind, length: letters.length };
  if (kind === 'first-letter') return { kind, letters: letters.slice(0, 1) };
  return { kind, letters: letters.filter(({ index }) => index % 2 === 0).slice(0, Math.max(1, Math.floor(letters.length / 2))) };
}

export function spellingRating(correct: boolean, usedHints: boolean): SpellingRating {
  if (!correct) return 'Again';
  return usedHints ? 'Hard' : 'Good';
}

export function scoredSpellingCard(wordId: WordId, previous: SpellingCard | undefined,
    rating: SpellingRating, fsrs: FsrsCardState): SpellingCard {
  const streak = rating === 'Good' ? Math.min(Number.MAX_SAFE_INTEGER, (previous?.consecutiveFirstTryWithoutHints ?? 0) + 1) : 0;
  return { wordId, fsrs, consecutiveFirstTryWithoutHints: streak,
    status: rating === 'Again' ? 'incorrect' : streak >= spellingMasteryStreak ? 'mastered' : 'correct' };
}

export function spellingOperationId(sessionId: string, position: number) {
  return JSON.stringify(['spelling-v1', sessionId, position]);
}

/** A stored result can be replayed only for a queue position already passed by its checkpoint. */
export function matchesSpellingSubmission(review: SpellingReview, session: LearningSession | undefined):
    review is SpellingReview & { submission: SpellingSubmission } {
  const detail = review.submission;
  if (!detail || session?.mode !== 'spelling' || !session.spelling || session.id !== review.sessionId ||
      !Number.isSafeInteger(detail.position) || detail.position < 0 || detail.position >= session.position ||
      session.queue[detail.position] !== review.wordId || review.id !== spellingOperationId(session.id, detail.position) ||
      detail.source !== (session.spelling.request?.selection === 'daily' ? 'daily' : 'selected') ||
      typeof detail.answer !== 'string' || !Array.isArray(detail.hintsUsed)) return false;
  const correct = normalizeSpellingAnswer(detail.answer) === normalizeSpellingAnswer(getWordSpelling(review.wordId));
  return review.rating === spellingRating(correct, detail.hintsUsed.length > 0);
}

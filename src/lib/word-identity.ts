import type { WordId } from '../types';

const wordIdPrefix = 'word:v1:';

export function createWordId(word: string): WordId {
  const spelling = word.trim().normalize('NFC');
  if (spelling.length === 0) {
    throw new Error('A word must contain at least one non-whitespace character.');
  }
  return `${wordIdPrefix}${spelling}`;
}

export function normalizeWordForMatch(word: string): string {
  return word.trim().normalize('NFC').toLowerCase().normalize('NFC');
}

export function getWordSpelling(id: WordId): string {
  return id.slice(wordIdPrefix.length);
}

/** Resolve a spelling against known identities, including previously saved identities. */
export function matchWordId(
  word: string,
  knownIds: Iterable<WordId>,
): { kind: 'matched'; wordId: WordId } | { kind: 'ambiguous'; wordIds: WordId[] } | { kind: 'missing' } {
  const exactId = createWordId(word);
  const matchKey = normalizeWordForMatch(word);
  const candidates = [...new Set(knownIds)].filter(
    (id) => normalizeWordForMatch(getWordSpelling(id)) === matchKey,
  );

  if (candidates.includes(exactId)) {
    return { kind: 'matched', wordId: exactId };
  }
  if (candidates.length === 1) {
    return { kind: 'matched', wordId: candidates[0] };
  }
  if (candidates.length > 1) {
    return { kind: 'ambiguous', wordIds: candidates.sort() };
  }
  return { kind: 'missing' };
}

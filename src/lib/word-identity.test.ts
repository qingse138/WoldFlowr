import { expect, it } from 'vitest';
import { createWordId, matchWordId, normalizeWordForMatch } from './word-identity';

it('preserves case in stable identities and folds it only for matching', () => {
  expect(createWordId('  Polish  ')).toBe('word:v1:Polish');
  expect(createWordId('Polish')).not.toBe(createWordId('polish'));
  expect(normalizeWordForMatch('  Polish ')).toBe('polish');
  expect(createWordId('cafe\u0301')).toBe(createWordId('café'));
  expect(() => createWordId('  ')).toThrow();
});

it('retains the original spelling when the case-insensitive candidate is unique', () => {
  const wordId = createWordId('NASA');
  expect(matchWordId('  nasa ', [wordId])).toEqual({ kind: 'matched', wordId });
  expect(matchWordId('other', [wordId])).toEqual({ kind: 'missing' });
});

it('prefers the exact case, deduplicates matching IDs and reports ambiguous variants', () => {
  const upper = createWordId('US');
  const lower = createWordId('us');
  const candidates = [lower, upper, lower];
  expect(matchWordId('US', candidates)).toEqual({ kind: 'matched', wordId: upper });
  expect(matchWordId('us', candidates)).toEqual({ kind: 'matched', wordId: lower });
  expect(matchWordId('Us', candidates)).toEqual({ kind: 'ambiguous', wordIds: [upper, lower] });
});

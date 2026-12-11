import { describe, expect, it } from 'vitest';
import { compareSpelling, describeSpellingHint, spellingRating } from './spelling';

describe('spelling answer and hints', () => {
  it('ignores only surrounding whitespace and case', () => {
    expect(compareSpelling("O'Clock", " \tO'CLOCK\n").correct).toBe(true);
    expect(compareSpelling("O'Clock", 'oclock').correct).toBe(false);
    expect(compareSpelling('ice cream', 'ice  cream').correct).toBe(false);
    expect(compareSpelling('é', 'e\u0301').correct).toBe(false);
  });

  it('aligns missing, extra and substituted characters with indices', () => {
    expect(compareSpelling('able', 'ale').characters).toContainEqual({ kind: 'missing', expected: 'b', expectedIndex: 1 });
    expect(compareSpelling('able', 'abxle').characters).toContainEqual({ kind: 'extra', actual: 'x', actualIndex: 2 });
    expect(compareSpelling('able', 'axle').characters).toContainEqual({
      kind: 'incorrect', expected: 'b', actual: 'x', expectedIndex: 1, actualIndex: 1,
    });
    expect(compareSpelling('🦉a', '🦉').characters).toContainEqual({ kind: 'missing', expected: 'a', expectedIndex: 1 });
    expect(compareSpelling('a', '').characters).toEqual([{ kind: 'missing', expected: 'a', expectedIndex: 0 }]);
  });

  it('describes three deterministic hints and selects one of three automatic grades', () => {
    expect(describeSpellingHint('Ocean', 'first-letter')).toEqual({ kind: 'first-letter', letters: [{ index: 0, letter: 'O' }] });
    expect(describeSpellingHint('Ocean', 'length')).toEqual({ kind: 'length', length: 5 });
    expect(describeSpellingHint('Ocean', 'partial-letters')).toEqual({
      kind: 'partial-letters', letters: [{ index: 0, letter: 'O' }, { index: 2, letter: 'e' }],
    });
    expect([spellingRating(false, false), spellingRating(false, true), spellingRating(true, true), spellingRating(true, false)])
      .toEqual(['Again', 'Again', 'Hard', 'Good']);
  });
});

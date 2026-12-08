import { expect, it } from 'vitest';
import { wordDistanceWithinTwo } from './word-distance';

it('matches unbounded Levenshtein for short strings, including Unicode code points', () => {
  const strings = [''];
  let level = [''];
  for (let length = 1; length <= 4; length++) {
    level = level.flatMap((prefix) => ['a', 'b', '𐐀'].map((character) => prefix + character));
    strings.push(...level);
  }
  for (const first of strings.map((word) => [...word])) {
    for (const second of strings.map((word) => [...word])) {
      let costs = second.map((_, index) => index + 1);
      costs.unshift(0);
      first.forEach((character, index) => {
        const next = [index + 1];
        second.forEach((other, offset) => {
          next.push(Math.min(costs[offset + 1] + 1, next[offset] + 1, costs[offset] + Number(character !== other)));
        });
        costs = next;
      });
      expect(wordDistanceWithinTwo(first, second)).toBe(Math.min(costs[second.length], 3));
    }
  }
});

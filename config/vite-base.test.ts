import { expect, it } from 'vitest';
import { normalizeBasePath } from './vite-base.js';

it('uses the root path when the base is empty', () => {
  for (const value of [undefined, '', '   ', '/']) {
    expect(normalizeBasePath(value)).toBe('/');
  }
});

it('normalizes repository bases to an absolute path with one trailing slash', () => {
  for (const value of ['WoldFlowr', '/WoldFlowr', '/WoldFlowr/', ' //WoldFlowr/// ']) {
    expect(normalizeBasePath(value)).toBe('/WoldFlowr/');
  }
});

it('rejects URL, traversal and query input', () => {
  for (const value of ['https://example.test/app/', '../app/', '/app?preview=1']) {
    expect(() => normalizeBasePath(value)).toThrow(/VITE_BASE_PATH/);
  }
});

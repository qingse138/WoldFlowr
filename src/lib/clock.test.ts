import { afterEach, expect, it, vi } from 'vitest';
import { now } from './clock';

afterEach(() => {
  vi.useRealTimers();
});

it('returns the current time set by the test, including after advancing it', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.UTC(2026, 11, 8, 3, 59));
  expect(now().toISOString()).toBe('2026-12-08T03:59:00.000Z');

  vi.setSystemTime(Date.UTC(2026, 11, 8, 4));
  expect(now().toISOString()).toBe('2026-12-08T04:00:00.000Z');
});

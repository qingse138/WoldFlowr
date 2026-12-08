import { DefaultScheduler, Rating } from 'ts-fsrs';
import { describe, expect, it } from 'vitest';
import { createFsrsAdapter } from './fsrs';

const word = 'word:v1:test';
const at = new Date('2026-03-01T23:59:00Z');

describe('FSRS-6 Date adapter', () => {
  it.each([0.8, 0.9, 0.95])('round-trips every state and matches library results at retention %s', async retention => {
    const adapter = await createFsrsAdapter(retention);
    const oracle = await DefaultScheduler({ version: 'FSRS-6', desiredRetention: retention, enableFuzz: false });
    let original = oracle.newCard({ cardId: word, now: at });
    let saved = adapter.newCard(word, at);
    expect(adapter.retrievability(saved, at)).toBeNull();
    const seen = new Set([saved.state]);
    for (const rating of ['Good', 'Easy', 'Again', 'Hard', 'Good'] as const) {
      const when = original.dueAt;
      const choices = adapter.preview(word, saved, when);
      expect(choices.map(choice => choice.rating)).toEqual(['Again', 'Hard', 'Good', 'Easy']);
      const next = adapter.review(word, structuredClone(saved), rating, when);
      const days = original.lastReviewAt ? oracle.chrono.difference(original.lastReviewAt, when) : 0;
      original = oracle.review({ card: original, now: when, grade: Rating[rating] }).card;
      expect(choices.find(item => item.rating === rating)?.fsrs).toEqual(next);
      expect(next).toEqual({
        state: ['new', 'learning', 'review', 'relearning'][original.state], dueAt: +original.dueAt,
        lastReviewAt: +when, elapsedDays: days, reps: original.reps, lapses: original.lapses,
        difficulty: original.difficulty, stability: original.stability, learningSteps: original.learningStep,
        scheduledDays: original.scheduledDays,
      });
      saved = next;
      seen.add(saved.state);
    }
    expect(seen.size).toBe(4);
    expect(adapter.retrievability(saved, at)).toBe(1);
    expect(adapter.retrievability(saved, new Date(saved.dueAt + 86400000))).toBeLessThan(1);
  });

  it.each([0.79, 0.951, NaN])('rejects invalid retention %s', async retention => {
    await expect(createFsrsAdapter(retention)).rejects.toThrow(RangeError);
  });
});

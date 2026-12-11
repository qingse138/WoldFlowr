import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { createWordId } from '../lib/word-identity';
import type { RecallTask } from '../types';
import { createConsolidationCandidateService } from './consolidation-candidates';
import { createSettingsService } from './settings';

describe('today consolidation candidates', () => {
  let database: WordFlowDatabase;
  let time: Date;
  const [first, mixed, early, former, other] = ['first', 'mixed', 'early', 'former', 'other'].map(createWordId);
  const day = '2026-12-10';

  beforeEach(async () => {
    database = new WordFlowDatabase(crypto.randomUUID());
    time = new Date(2026, 11, 11, 3, 50);
    await database.wordbooks.bulkAdd(['local', 'other', 'empty'].map(id => ({ id, name: id, createdAt: 1 })));
    await database.settings.put({ ...await createSettingsService(database).getSettings(), activeWordbookId: 'local',
      reviewAcrossWordbooks: true });
    await database.wordbookMembers.bulkAdd([
      ...[first, mixed, early, former].map((wordId, position) => ({ wordbookId: 'local', wordId, position })),
      ...[mixed, other].map((wordId, position) => ({ wordbookId: 'other', wordId, position })),
    ]);
    await database.recallCards.bulkAdd([first, mixed, early, other].map(wordId => ({ wordId,
      firstLearnedAt: 1, learningCount: 1, reviewCount: 0,
      fsrs: { state: 'review', dueAt: 2, lastReviewAt: 1, stability: 1, difficulty: 5,
        elapsedDays: 0, scheduledDays: 1, learningSteps: 0, reps: 1, lapses: 0 },
    })));
    const history = [
      [mixed, 'new'], [first, 'new'], [early, 'earlyReview'], [mixed, 'review'], [first, 'new'],
      [former, 'review'], [other, 'review'],
    ] as const;
    await database.recallReviews.bulkAdd(history.map(([wordId, task], index) => ({ id: `rating-${index}`, wordId,
      sessionId: 'selected-recall:other-book', studyDate: day, reviewedAt: +time - index, task, rating: 'Again',
    })));
  });

  afterEach(async () => { await database.delete(); });

  it('uses task history, member order, shared identities and current learned state without consuming quota', async () => {
    const { getConsolidationCandidates } = createConsolidationCandidateService(database, () => time, () => 0);
    await database.dailyPlans.add({ studyDate: day, newWordTarget: 0, reviewTarget: 0, spellingTarget: 0 });
    const ids = async (selection?: 'new' | 'review' | 'all') => (await getConsolidationCandidates({ selection })).items.map(row => row.wordId);
    expect(await ids('new')).toEqual([first, mixed]);
    expect(await ids('review')).toEqual([mixed, early]);
    expect(await ids()).toEqual([first, mixed, early]);
    const randomized = await getConsolidationCandidates({ order: 'random' });
    expect(randomized.items.map(row => row.wordId)).toEqual([mixed, early, first]);
    expect(randomized.items[0].tasks).toEqual(['new', 'review'] satisfies RecallTask[]);
    expect(await database.consolidationSessions.count()).toBe(0);
    expect(await database.consolidationRatings.count()).toBe(0);
    expect(await database.recallReviews.count()).toBe(7);

    await database.recallCards.delete(early);
    await database.wordbookMembers.delete(['local', first]);
    expect(await ids()).toEqual([mixed]);
    await database.settings.update('app', { activeWordbookId: 'other' });
    expect(await ids()).toEqual([mixed, other]);
    await database.settings.update('app', { activeWordbookId: 'empty' });
    expect(await ids()).toEqual([]);
    await database.settings.update('app', { activeWordbookId: null });
    expect(await getConsolidationCandidates()).toMatchObject({ items: [], wordbookId: null, generation: 0 });
  });

  it('uses the saved study day across configurable boundaries and device clock changes', async () => {
    const { getConsolidationCandidates } = createConsolidationCandidateService(database, () => time);
    expect(await getConsolidationCandidates()).toMatchObject({ studyDate: day, items: [{ wordId: first }, { wordId: mixed }, { wordId: early }] });
    time = new Date(2026, 11, 11, 4, 0);
    expect(await getConsolidationCandidates()).toMatchObject({ studyDate: '2026-12-11', items: [] });
    time = new Date(2026, 11, 11, 3, 0);
    expect((await getConsolidationCandidates()).items).toHaveLength(3);
    await createSettingsService(database).updateSettings({ dayBoundaryMinutes: 180 });
    expect(await getConsolidationCandidates()).toMatchObject({ studyDate: '2026-12-11', items: [] });
  });
});

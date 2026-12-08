import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { createFsrsAdapter } from '../lib/fsrs';
import { createWordId } from '../lib/word-identity';
import type { RecallReview } from '../types';
import { createDailyRecallPlanService } from './daily-recall-plan';
import { createRecallQueueService } from './recall-queue';
import { createSettingsService } from './settings';

const apple = createWordId('apple');
const pear = createWordId('pear');

describe('daily recall plans', () => {
  let database: WordFlowDatabase;
  let second: WordFlowDatabase;
  let at: Date;
  let plans: ReturnType<typeof createDailyRecallPlanService>;
  const clock = () => at;

  beforeEach(async () => {
    database = new WordFlowDatabase(crypto.randomUUID());
    second = new WordFlowDatabase(database.name);
    at = new Date(2026, 11, 8, 3, 59);
    plans = createDailyRecallPlanService(database, clock);
    await database.wordbooks.add({ id: 'book', name: 'Test', createdAt: +at });
    await database.wordbookMembers.bulkAdd([
      { wordbookId: 'book', wordId: apple, position: 0 },
      { wordbookId: 'book', wordId: pear, position: 1 },
    ]);
    const { getSettings } = createSettingsService(database);
    await database.settings.put({ ...await getSettings(), activeWordbookId: 'book' });
  });

  afterEach(async () => {
    second.close();
    await database.delete();
  });

  it('lowers either target independently and preserves global distinct completions and stored spelling targets', async () => {
    expect(await plans.getDailyRecallPlan()).toMatchObject({ studyDate: '2026-12-07',
      targets: { newWordTarget: 20, reviewTarget: 100 }, remaining: { new: 20, review: 100 } });
    await database.dailyPlans.add({ studyDate: '2026-12-07', newWordTarget: 20, reviewTarget: 100, spellingTarget: 19 });
    const saved: RecallReview = { id: 'a', wordId: apple, studyDate: '2026-12-07', sessionId: 'first',
      reviewedAt: +at, task: 'new', rating: 'Again' };
    const rows = [saved, { ...saved, id: 'b', sessionId: 'second', rating: 'Good' },
      { ...saved, id: 'c', task: 'review' }, { ...saved, id: 'd', task: 'earlyReview' }] satisfies RecallReview[];
    await database.recallReviews.bulkAdd(rows);
    const adapter = await createFsrsAdapter();
    await database.recallCards.add({ wordId: apple, firstLearnedAt: +at, learningCount: 1, reviewCount: 0,
      fsrs: adapter.review(apple, adapter.newCard(apple, at), 'Good', at) });

    expect(await plans.updateDailyRecallPlan({ newWordTarget: 0 })).toEqual({ studyDate: '2026-12-07',
      targets: { newWordTarget: 0, reviewTarget: 100 }, completed: { new: 1, review: 1, earlyReview: 1 },
      remaining: { new: 0, review: 99 } });
    expect(await database.dailyPlans.get('2026-12-07')).toMatchObject({ spellingTarget: 19 });
    const { getRecallQueue } = createRecallQueueService(database, clock);
    expect((await getRecallQueue('book')).items).toEqual([]);
    await plans.updateDailyRecallPlan({ newWordTarget: 2 });
    expect((await getRecallQueue('book')).items).toEqual([{ wordId: pear, task: 'new' }]);
    expect(await database.recallReviews.count()).toBe(rows.length);
  });

  it('merges concurrent partial changes and lets an editor pin its learning day', async () => {
    await Promise.all([
      plans.updateDailyRecallPlan({ newWordTarget: 7 }, '2026-12-07'),
      createDailyRecallPlanService(second, clock).updateDailyRecallPlan({ reviewTarget: 3 }, '2026-12-07'),
    ]);
    expect((await plans.getDailyRecallPlan()).targets).toEqual({ newWordTarget: 7, reviewTarget: 3 });
    at = new Date(2026, 11, 8, 4);
    await expect(plans.updateDailyRecallPlan({ reviewTarget: 1 }, '2026-12-07')).rejects.toMatchObject({ code: 'study-date-changed' });
    expect(await database.dailyPlans.count()).toBe(1);
    expect((await plans.getDailyRecallPlan()).targets).toEqual({ newWordTarget: 20, reviewTarget: 100 });
  });

  it('uses current learning settings and validates edits before writing', async () => {
    const settings = createSettingsService(database);
    await settings.updateSettings({ desiredRetention: 0.95, reviewAcrossWordbooks: true, dayBoundaryMinutes: 180,
      defaultDailyTargets: { newWordTarget: 9, reviewTarget: 42, spellingTarget: 8 } });
    const today = await plans.getDailyRecallPlan();
    expect(today).toMatchObject({ studyDate: '2026-12-08', targets: { newWordTarget: 9, reviewTarget: 42 } });
    for (const patch of [{ newWordTarget: -1 }, { reviewTarget: 1.2 }, { reviewTarget: Infinity },
      { reviewTarget: Number.MAX_SAFE_INTEGER + 1 }, { reviewTarget: undefined }, { ...{ spellingTarget: 0 } }]) {
      await expect(plans.updateDailyRecallPlan(patch)).rejects.toMatchObject({ code: 'invalid-input' });
    }
    expect(await database.dailyPlans.count()).toBe(0);
    await plans.updateDailyRecallPlan({ newWordTarget: 0 });
    expect(await database.dailyPlans.get(today.studyDate)).toEqual({ studyDate: today.studyDate,
      newWordTarget: 0, reviewTarget: 42, spellingTarget: 8 });
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { createFsrsAdapter } from '../lib/fsrs';
import { createWordId } from '../lib/word-identity';
import { createRecallQueueService } from './recall-queue';
import { createSettingsService, readAppSettings } from './settings';
import { appendWordbookMembers } from './wordbook-data';

const at = new Date('2026-12-08T12:00:00');
const [a, b, c, d, e, f, g, h] = 'abcdefgh'.split('').map(createWordId);
let database: WordFlowDatabase;
const queue = (earlyWords?: Parameters<ReturnType<typeof createRecallQueueService>['getRecallQueue']>[1]) =>
  createRecallQueueService(database, () => at).getRecallQueue('book', earlyWords);

beforeEach(async () => {
  database = new WordFlowDatabase('recall-queue-test');
  await database.wordbooks.bulkAdd(['book', 'other'].map(id => ({ id, name: id, createdAt: +at })));
  await database.settings.put({ ...await readAppSettings(database), activeWordbookId: 'book' });
  await appendWordbookMembers(database, 'book', [b, a, c, d, f, e]);
  await appendWordbookMembers(database, 'other', [c, g]);
  const adapter = await createFsrsAdapter();
  const before = new Date(+at - 86400000 * 10);
  for (const [wordId, stability, dueAt] of [
    [c, 2, +at], [d, 4, +at - 100], [e, 4, +at - 200], [f, 1, +at + 1],
    [g, 1, +at - 10], [h, 1, +at - 500],
  ] as const) {
    const fsrs = adapter.review(wordId, adapter.newCard(wordId, before), 'Easy', before);
    await database.recallCards.add({ wordId, fsrs: { ...fsrs, stability, dueAt }, firstLearnedAt: +before,
      learningCount: 1, reviewCount: 0 });
  }
});
afterEach(() => database.delete());

describe('recall queue', () => {
  it('uses import order, then retrievability and exact due time; never fills with future or foreign cards', async () => {
    const result = await queue();
    expect(result.targets).toEqual({ newWordTarget: 20, reviewTarget: 100 });
    expect(result.items.map(row => row.wordId)).toEqual([b, a, c, e, d]);
    expect(result.items.map(row => row.task)).toEqual(['new', 'new', 'review', 'review', 'review']);
  });

  it('extends due membership only, deduplicates shared cards and excludes orphans and deleted books', async () => {
    await createSettingsService(database).updateSettings({ reviewAcrossWordbooks: true });
    await appendWordbookMembers(database, 'deleted', [h]);
    await appendWordbookMembers(database, 'other', [createWordId('foreign-new')]);
    const result = await queue();
    expect(result.scope).toBe('allWordbooks');
    expect(result.items.map(row => row.wordId)).toEqual([b, a, g, c, e, d]);
    await database.dailyPlans.put({ studyDate: result.studyDate, newWordTarget: 0, reviewTarget: 2, spellingTarget: 0 });
    expect((await queue()).items.map(row => row.wordId)).toEqual([g, c]);
  });

  it('selects future members only by explicit request, outside the due allowance', async () => {
    await createSettingsService(database).updateSettings({ reviewAcrossWordbooks: true });
    expect((await queue([b, c, f, f, g])).items).toEqual([{ wordId: f, task: 'earlyReview' }]);
    expect((await queue([])).items).toEqual([]);
  });

  it('counts distinct words per task and day across books, retaining history when targets change', async () => {
    const { studyDate } = await queue();
    for (const [index, [wordId, task, day]] of ([
      [a, 'new', studyDate], [a, 'new', studyDate], [f, 'earlyReview', studyDate],
      [d, 'review', studyDate], [c, 'review', '2026-12-07'],
    ] as const).entries()) {
      await database.recallReviews.add({ wordId, task, studyDate: day, id: String(index), reviewedAt: +at,
        sessionId: 'past', rating: 'Good' });
    }
    await createSettingsService(database).updateSettings({
      defaultDailyTargets: { newWordTarget: 2, reviewTarget: 2, spellingTarget: 0 },
    });
    expect((await queue()).items.map(row => row.wordId)).toEqual([b, a, c, d]);
    await database.dailyPlans.put({ studyDate, newWordTarget: 0, reviewTarget: 0, spellingTarget: 0 });
    const result = await queue();
    expect(result.items).toEqual([{ wordId: a, task: 'new' }, { wordId: d, task: 'review' }]);
    expect(result.completed).toEqual({ new: 1, review: 1, earlyReview: 1 });
    expect(await database.recallReviews.count()).toBe(5);
  });

  it('rejects requests from a previously selected book', async () => {
    await database.settings.update('app', { activeWordbookId: 'other' });
    await expect(queue()).rejects.toMatchObject({ code: 'book-changed' });
  });
});

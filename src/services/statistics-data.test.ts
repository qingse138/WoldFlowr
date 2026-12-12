import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WordFlowDatabase, userTableNames } from '../db/database';
import { createFsrsAdapter } from '../lib/fsrs';
import { addStudyDays, studyDateAt } from '../lib/study-day';
import type { LearningSession, RecallReview, SpellingReview, StudyDate, WordId } from '../types';
import { createBackupService } from './backup';
import { createRecallResetService } from './recall-reset';
import { createRecallSessionService, type RecallSessionView } from './recall-sessions';
import { createSettingsService } from './settings';
import { createSpellingStatisticsService } from './spelling-stats';
import { readStatisticsSnapshot } from './statistics-data';
import { learningStreak, readStudyHistory } from './statistics-history';
import { readMemberProgress } from './statistics-progress';
import { appendWordbookMembers } from './wordbook-data';
import { createWordbookService } from './wordbooks';

const alpha = 'word:v1:alpha';
const beta = 'word:v1:beta';
const gamma = 'word:v1:gamma';
const atTime = (day: StudyDate, time = '12:00:00') => new Date(`${day}T${time}`);

describe('learning statistics data', () => {
  let db: WordFlowDatabase;
  let at: Date;
  let books: ReturnType<typeof createWordbookService>;

  beforeEach(async () => {
    db = new WordFlowDatabase(crypto.randomUUID());
    at = atTime('2028-03-01');
    books = createWordbookService(db);
    await db.open();
  });

  afterEach(async () => { await db.delete(); });

  const progress = () => readMemberProgress(db, at, studyDateAt(at), 240);

  function recall(id: string, studyDate: StudyDate, fields: Partial<RecallReview> = {}) {
    return db.recallReviews.add({ id, studyDate, wordId: alpha, reviewedAt: +atTime(studyDate), sessionId: 'recall',
      rating: 'Good', task: 'new', ...fields });
  }

  function spelling(id: string, studyDate: StudyDate, fields: Partial<SpellingReview> = {}) {
    return db.spellingReviews.add({ id, studyDate, wordId: alpha, reviewedAt: +atTime(studyDate), sessionId: 'spelling',
      rating: 'Good', ...fields });
  }

  async function scheduled(wordId: WordId, dueAt: Date) {
    const adapter = await createFsrsAdapter();
    const first = atTime('2027-12-01');
    const fsrs = { ...adapter.review(wordId, adapter.newCard(wordId, first), 'Easy', first), dueAt: +dueAt };
    await db.recallCards.add({ wordId, fsrs, firstLearnedAt: +first, learningCount: 1, reviewCount: 0 });
    let spellingFsrs = adapter.newCard(wordId, first);
    for (const day of ['2027-12-01', '2027-12-02', '2027-12-03']) {
      spellingFsrs = adapter.review(wordId, spellingFsrs, 'Good', atTime(day));
    }
    await db.spellingCards.add({ wordId, fsrs: { ...spellingFsrs, dueAt: +dueAt }, status: 'mastered', consecutiveFirstTryWithoutHints: 3 });
  }

  it('reports zero history and null accuracy in a new database and preserves an empty book', async () => {
    expect(await progress()).toMatchObject({ current: { total: 0 }, wordbooks: [] });
    const book = await books.createWordbook('空词本');
    expect(await progress()).toMatchObject({ wordbooks: [{ id: book.id, total: 0, learned: 0, practiced: 0 }] });
    expect(await readStudyHistory(db)).toMatchObject({ dates: [], days: [], lifetime: { recall: { scoredCount: 0 },
      spelling: { scoredCount: 0, accuracy: null } } });
  });

  it('counts shared members once globally and retains scores across reset, removal and book deletion', async () => {
    const first = await books.createWordbook('First');
    const second = await books.createWordbook('Second');
    await appendWordbookMembers(db, first.id, [alpha, beta]);
    await appendWordbookMembers(db, second.id, [alpha, gamma]);
    await scheduled(alpha, at);
    await recall('new', '2028-02-28');
    await recall('review', '2028-02-29', { task: 'review', rating: 'Again' });
    await recall('early', '2028-02-29', { task: 'earlyReview', rating: 'Easy' });
    const before = await progress();
    expect(before.current).toMatchObject({ total: 3, learned: 1, unlearned: 2, recallMastered: 1, practiced: 1,
      spelling: { unpracticed: 2, mastered: 1 } });
    for (const book of before.wordbooks) {
      expect(book).toMatchObject(await books.getWordbookStats(book.id));
      expect(book).toMatchObject({ total: 2, learned: 1, practiced: 1 });
    }

    const reset = createRecallResetService(db, () => at);
    const { wordIds, confirmation } = await reset.previewRecallReset(first.id, [alpha]);
    await reset.resetWordRecall({ wordbookId: first.id, wordIds, confirmation, confirmed: true });
    expect((await progress()).current).toMatchObject({ total: 3, learned: 0, unlearned: 3, practiced: 1 });
    await books.removeWordbookWords(first.id, [alpha]);
    await books.deleteWordbook(second.id);
    expect((await progress()).current).toMatchObject({ total: 1, learned: 0, practiced: 0 });
    expect(await readStudyHistory(db, '2028-02-29', '2028-03-01')).toMatchObject({
      lifetime: { recall: { scoredCount: 3, reviewCount: 2, newWordCount: 1, uniqueWordCount: 1 } },
      selected: { recall: { scoredCount: 2, reviewCount: 2, earlyReviewCount: 1, newWordCount: 0, reviewedWordCount: 1,
        earlyReviewedWordCount: 1, ratings: { Again: 1, Hard: 0, Good: 0, Easy: 1 } } },
    });
  });

  it('uses every spelling rating with the existing accuracy rules and keeps legacy time separate', async () => {
    const row = { position: 0, answer: 'alpha', hintsUsed: [], source: 'selected', activeDurationMs: 60_000 } as const;
    await spelling('wrong', '2028-02-28', { rating: 'Again' });
    await spelling('hinted', '2028-02-29', { rating: 'Hard', submission: { ...row, hintsUsed: ['length'] } });
    await spelling('unhinted', '2028-03-01', { submission: { ...row, hintsUsed: [] } });
    const legacySession: LearningSession = { id: 'spelling', mode: 'spelling', spellingMode: 'dictation', wordbookId: 'old',
      scope: 'wordbook', studyDate: '2028-02-28', position: 3, queue: [alpha, beta, gamma], status: 'completed',
      startedAt: +atTime('2028-02-28'), updatedAt: +at, completedAt: +at, activeDurationMs: 125_000 };
    await db.learningSessions.add(legacySession);
    const { statuses, days, ...totals } = await createSpellingStatisticsService(db).getSpellingStatistics();
    const result = await readStudyHistory(db);
    expect(result.lifetime.spelling).toEqual(totals);
    expect(result.lifetime.spelling).toMatchObject({ scoredCount: 3, uniqueWordCount: 1, correctCount: 2, accuracy: 2 / 3 });
    expect(result.unallocatedSpellingMs).toBe(5_000);
    expect(result.days.find(row => row.studyDate === '2028-02-28')).toMatchObject({ spellingScoresWithoutDailyTime: 1 });
    expect(result.days.map(row => ({ studyDate: row.studyDate, ...row.spelling }))).toEqual(days);
    expect(statuses.mastered).toBe(0);
  });

  it('attributes complete single-day sessions, preserves cross-day time, and leaves missing sessions unknown', async () => {
    const book = await books.createWordbook('Test');
    await appendWordbookMembers(db, book.id, [alpha, beta]);
    const service = createRecallSessionService(db, () => at);
    const score = (view: RecallSessionView | null, duration: number) => {
      if (view?.state !== 'ready') throw new Error('Expected a ready presentation');
      return service.rateRecall({ sessionId: view.session.id, operationId: view.current.operationId,
        rating: 'Easy', activeDurationMs: duration });
    };

    at = atTime('2028-02-29', '03:55:00');
    const cross = await service.startSelectedRecallSession(book.id, [alpha, beta]);
    const first = await score(cross, 65_000);
    expect(first.studyDate).toBe('2028-02-28');
    at = atTime('2028-02-29', '04:00:00');
    await score(await service.getRecallSession(first.sessionId), 4_000);
    await score(await service.startSelectedRecallSession(book.id, [alpha]), 3_000);
    await recall('orphan', '2028-02-29', { sessionId: 'missing' });
    const history = await readStudyHistory(db, '2028-02-29', '2028-02-29');
    expect(history.unallocatedRecallMs).toBe(64_000);
    expect(history.days).toMatchObject([{ studyDate: '2028-02-29', recallActiveMs: 3_000, recallScoresWithoutDailyTime: 2 }]);
  });

  it('uses saved history dates for the 7, 30 and 90 day limits and handles leap days, year changes and gaps', async () => {
    const today = '2028-03-01';
    for (const distance of [0, 1, 2, 6, 7, 29, 30, 89, 90]) {
      const day = addStudyDays(today, -distance);
      await recall(`range-${distance}`, day, { reviewedAt: +at });
    }
    await spelling('same-leap-day', '2028-02-29');
    for (const [length, count] of [[7, 4], [30, 6], [90, 8]]) {
      const result = await readStudyHistory(db, addStudyDays(today, 1 - length), today);
      expect(result.selected.recall.scoredCount).toBe(count);
      expect(result.lifetime.recall.scoredCount).toBe(9);
    }
    expect(learningStreak((await readStudyHistory(db)).dates, today)).toMatchObject({ current: 3, longest: 3, activeDays: 9 });
    expect(learningStreak((await readStudyHistory(db)).dates, '2028-03-02').current).toBe(3);
    expect(learningStreak((await readStudyHistory(db)).dates, '2028-03-03').current).toBe(0);
    expect(learningStreak(['2027-12-31', '2028-01-01', '2028-01-02'], '2028-01-02').current).toBe(3);
  });

  it('classifies current, overdue, later today, and each of the next 30 study days using actual card times', async () => {
    const book = await books.createWordbook('Forecast');
    const ids = [alpha, beta, gamma, 'word:v1:delta', 'word:v1:epsilon', 'word:v1:zeta'] as const;
    at = atTime('2028-03-01', '03:59:00');
    await appendWordbookMembers(db, book.id, ids);
    await scheduled(alpha, atTime('2028-02-29', '03:59:59'));
    await scheduled(beta, at);
    await scheduled(gamma, new Date(+at + 1));
    await scheduled(ids[3], atTime('2028-03-01', '04:00:00'));
    await scheduled(ids[4], atTime('2028-03-30'));
    await scheduled(ids[5], atTime('2028-03-31'));
    await scheduled('word:v1:removed', at);
    await db.dailyPlans.add({ studyDate: '2028-02-29', newWordTarget: 0, reviewTarget: 0, spellingTarget: 0 });
    const { forecast } = await progress();
    expect(forecast).toMatchObject({ dueNow: { recall: 2, spelling: 2 }, overdue: { recall: 1, spelling: 1 },
      laterToday: { recall: 1, spelling: 1 } });
    expect(forecast.days).toHaveLength(30);
    expect(forecast.days[0]).toEqual({ studyDate: '2028-03-01', recall: 1, spelling: 1 });
    expect(forecast.days.at(-1)).toEqual({ studyDate: '2028-03-30', recall: 1, spelling: 1 });
    expect(forecast.days[1]).toEqual({ studyDate: '2028-03-02', recall: 0, spelling: 0 });
  });

  it('keeps consolidation independent of regular time and streak and fills zero-record days', async () => {
    await recall('only-normal', '2028-02-28');
    await spelling('after-clock-change', '2028-03-02');
    await db.consolidationRatings.bulkAdd([
      { id: 'consolidation-1', wordId: alpha, sessionId: 'round', position: 0, studyDate: '2028-02-29',
        rating: 'Again', ratedAt: +atTime('2028-02-29'), activeDurationMs: 800 },
      { id: 'consolidation-2', wordId: alpha, sessionId: 'round', position: 1, studyDate: '2028-02-29',
        rating: 'Good', ratedAt: +atTime('2028-02-29'), activeDurationMs: 900 },
    ]);
    const snapshot = await readStatisticsSnapshot(db, '7d', () => at);
    expect(snapshot.streak).toMatchObject({ current: 0, longest: 1, lastStudyDate: '2028-02-28' });
    expect(snapshot.history).toMatchObject({ from: '2028-02-24', through: '2028-03-01',
      time: { recallMs: 0, spellingMs: 0, recallScoresWithoutDailyTime: 1 }, spelling: { scoredCount: 0 } });
    expect(snapshot.history.days).toHaveLength(7);
    expect(snapshot.history.days[0]).toMatchObject({ studyDate: '2028-02-24', recall: { scoredCount: 0 },
      spelling: { scoredCount: 0 }, consolidation: { scoredCount: 0 } });
    expect(snapshot.history.days[5]).toMatchObject({ studyDate: '2028-02-29', recall: { scoredCount: 0 }, spelling: { scoredCount: 0 },
      consolidation: { scoredCount: 2, uniqueWordCount: 1, roundCount: 1, activeDurationMs: 1_700,
        ratings: { Again: 1, Hard: 0, Good: 1, Easy: 0 } } });
    const all = await readStatisticsSnapshot(db, 'all', () => at);
    expect(all.history).toMatchObject({ from: '2028-02-28', through: '2028-03-02', spelling: { scoredCount: 1 } });
  });

  it('uses the current user boundary for the snapshot and schedule but keeps each saved historical date', async () => {
    const book = await books.createWordbook('Custom boundary');
    await appendWordbookMembers(db, book.id, [alpha]);
    await createSettingsService(db).updateSettings({ dayBoundaryMinutes: 6 * 60 });
    at = atTime('2028-03-01', '05:30:00');
    await scheduled(alpha, atTime('2028-03-01', '05:45:00'));
    await recall('recorded-under-old-boundary', '2028-03-01', { reviewedAt: +at });

    const before = await readStatisticsSnapshot(db, '7d', () => at);
    expect(before).toMatchObject({ studyDate: '2028-02-29', forecast: { laterToday: { recall: 1, spelling: 1 } },
      history: { through: '2028-02-29', recall: { scoredCount: 0 } }, lifetime: { recall: { scoredCount: 1 } } });
    at = atTime('2028-03-01', '06:00:00');
    const after = await readStatisticsSnapshot(db, '7d', () => at);
    expect(after).toMatchObject({ studyDate: '2028-03-01', forecast: { overdue: { recall: 1, spelling: 1 } },
      history: { through: '2028-03-01', recall: { scoredCount: 1 } } });
  });

  it('takes one native readonly snapshot and sees a complete generation before or after atomic restore', async () => {
    db.close();
    const transactions = vi.spyOn(IDBDatabase.prototype, 'transaction');
    try {
      await db.open();
      const backup = createBackupService(db, () => at);
      const empty = await backup.exportBackup();
      const book = await books.createWordbook('Before restore');
      await appendWordbookMembers(db, book.id, [alpha]);
      await scheduled(alpha, at);
      await recall('before-restore', '2028-03-01');
      const restore = await backup.prepareRestore(await backup.validateBackup(empty.text));
      transactions.mockClear();
      const before = await readStatisticsSnapshot(db, '30d', () => at);
      expect(before).toMatchObject({ generation: 0, current: { total: 1, learned: 1 }, lifetime: { recall: { scoredCount: 1 } } });
      expect(transactions.mock.calls).toHaveLength(1);
      expect(transactions.mock.calls[0][1]).toBe('readonly');

      const [during, restored] = await Promise.all([readStatisticsSnapshot(db, '30d', () => at), backup.restoreBackup(restore, true)]);
      expect(restored).toEqual({ status: 'restored' });
      const after = await readStatisticsSnapshot(db, '30d', () => at);
      expect(after).toMatchObject({ generation: 1, current: { total: 0, learned: 0 }, lifetime: { recall: { scoredCount: 0 } } });
      expect(during).toEqual(during.generation === 0 ? before : after);
    } finally {
      transactions.mockRestore();
    }
  });

  it('aggregates a large shared membership and history and preserves every table and the persisted generation', async () => {
    const book = await books.createWordbook('Large');
    const ids = Array.from({ length: 6_000 }, (_, index): WordId => `word:v1:large${index}`);
    await appendWordbookMembers(db, book.id, ids);
    await appendWordbookMembers(db, (await books.createWordbook('Copy')).id, ids.slice(1_000));
    await db.recallReviews.bulkAdd(Array.from({ length: 24_000 }, (_, index): RecallReview => ({
      id: `score${index}`, wordId: ids[index % ids.length], studyDate: addStudyDays('2028-03-01', -index % 90),
      reviewedAt: +at, sessionId: 'old-session', task: 'review', rating: 'Good',
    })));
    const snapshot = () => Promise.all([...userTableNames.map(name => db[name].toArray()), db.runtimeState.toArray()]);
    const before = await snapshot();
    const result = await readStatisticsSnapshot(db, '7d', () => at);
    expect(result.lifetime.recall).toMatchObject({ scoredCount: 24_000, reviewedWordCount: 6_000 });
    expect(result.history.days).toHaveLength(7);
    expect(result.current).toMatchObject({ total: 6_000, unlearned: 6_000 });
    expect(await snapshot()).toEqual(before);
  }, 30_000);
});

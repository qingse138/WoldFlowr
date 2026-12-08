import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { createWordId } from '../lib/word-identity';
import { createDailyRecallPlanService } from './daily-recall-plan';
import { createRecallResetService } from './recall-reset';
import { createRecallSessionService, type RecallSessionView } from './recall-sessions';
import { createWordLearningHistoryService } from './word-learning-history';
import { appendWordbookMembers } from './wordbook-data';
import { createWordbookService } from './wordbooks';

const [apple, pear, missing] = ['apple', 'pear', 'missing'].map(createWordId);
const at = new Date(2026, 11, 8, 10);
const clock = () => at;

function ready(view: RecallSessionView | null) {
  if (view?.state !== 'ready') throw new Error('Expected a ready recall session.');
  return view;
}

describe('confirmed recall reset', () => {
  let database: WordFlowDatabase;
  let second: WordFlowDatabase;
  let book: string;
  let other: string;
  let resets: ReturnType<typeof createRecallResetService>;
  let sessions: ReturnType<typeof createRecallSessionService>;

  beforeEach(async () => {
    database = new WordFlowDatabase(crypto.randomUUID());
    second = new WordFlowDatabase(database.name);
    const books = createWordbookService(database);
    book = (await books.createWordbook('First')).id;
    other = (await books.createWordbook('Second')).id;
    await appendWordbookMembers(database, book, [apple, pear]);
    resets = createRecallResetService(database, clock);
    sessions = createRecallSessionService(database, clock);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    second.close();
    await database.delete();
  });

  async function learn(rating: 'Again' | 'Good' = 'Again') {
    const presentation = ready(await sessions.startRecallSession(book));
    return sessions.rateRecall({ sessionId: presentation.session.id, operationId: presentation.current.operationId,
      rating, activeDurationMs: 750 });
  }

  it('previews the global impact and requires confirmation before clearing current cards and pending selections', async () => {
    const books = createWordbookService(database);
    await books.copyWordbookWords(book, other, [apple]);
    const review = await learn();
    const card = await database.recallCards.get(apple);
    if (!card) throw new Error('Expected a saved recall card.');
    const spelling = { wordId: apple, fsrs: card.fsrs, status: 'mastered', consecutiveFirstTryWithoutHints: 3 } as const;
    const spellingLog = { id: 's', wordId: apple, sessionId: 'spell', studyDate: review.studyDate,
      reviewedAt: +at, rating: 'Good' } as const;
    const note = { wordId: apple, text: 'Keep this note', examples: [], updatedAt: +at };
    await database.spellingCards.add(spelling);
    await database.spellingReviews.add(spellingLog);
    await database.wordNotes.add(note);
    const selected = ready(await sessions.startSelectedRecallSession(book, [apple]));

    const preview = await resets.previewRecallReset(book, [apple, pear, missing, apple]);
    expect(preview).toMatchObject({ wordIds: [apple, pear, missing],
      affected: [{ wordId: apple, wordbookIds: [book, other].sort() }], missing: [missing], unchanged: 1, pendingItems: 2 });
    expect(await second.recallCards.get(apple)).toEqual(card);
    await expect(resets.resetWordRecall({ ...preview, confirmation: '', confirmed: true }))
      .rejects.toMatchObject({ code: 'confirmation-required' });

    const { getWordLearningHistory } = createWordLearningHistoryService(second);
    const beforeReset = await getWordLearningHistory(apple);
    expect(beforeReset).toEqual({
      recallCard: card,
      spellingCard: spelling,
      recall: { total: 1, items: [{ ...review, source: 'daily' }] },
      spelling: { total: 1, items: [spellingLog] },
    });
    expect(await resets.resetWordRecall({ ...preview, confirmed: true })).toEqual({ reset: 1, removedPending: 2 });
    expect(await getWordLearningHistory(apple)).toEqual({ ...beforeReset, recallCard: null });

    expect(await second.recallCards.get(apple)).toBeUndefined();
    expect(await second.recallReviews.get(review.id)).toEqual(review);
    expect(await second.spellingCards.get(apple)).toEqual(spelling);
    expect(await second.spellingReviews.get(spellingLog.id)).toEqual(spellingLog);
    expect(await second.wordNotes.get(apple)).toEqual(note);
    expect(await second.wordbookMembers.get([other, apple])).toBeDefined();
    expect(await second.wordbookMembers.get([book, apple])).toBeDefined();
    expect(await second.learningSessions.get(review.sessionId)).toMatchObject({ status: 'active', position: 1, activeDurationMs: 750,
      queue: [{ wordId: apple, task: 'new' }, { wordId: pear, task: 'new' }] });
    expect(await second.learningSessions.get(selected.session.id)).toMatchObject({ status: 'completed', queue: [] });
    await expect(sessions.rateRecall({ sessionId: selected.session.id, operationId: selected.current.operationId, rating: 'Good' }))
      .rejects.toMatchObject({ code: 'stale-operation' });
    expect((await createDailyRecallPlanService(second, clock).getDailyRecallPlan()).completed.new).toBe(1);
    expect((await books.getWordbookStats(other)).learned).toBe(0);
  });

  it('rejects a stale confirmation when another connection adds a sharing book or scores the card', async () => {
    await learn('Good');
    const preview = await resets.previewRecallReset(book, [apple]);
    await createWordbookService(second).copyWordbookWords(book, other, [apple]);
    await expect(resets.resetWordRecall({ ...preview, confirmed: true })).rejects.toMatchObject({ code: 'preview-changed' });
    const newerPreview = await resets.previewRecallReset(book, [apple]);
    const secondSession = createRecallSessionService(second, clock);
    const view = ready(await secondSession.startSelectedRecallSession(book, [apple]));
    await secondSession.rateRecall({ sessionId: view.session.id, operationId: view.current.operationId, rating: 'Good' });
    await expect(resets.resetWordRecall({ ...newerPreview, confirmed: true })).rejects.toMatchObject({ code: 'preview-changed' });
    expect((await database.recallCards.get(apple))?.reviewCount).toBe(1);
    expect(await database.recallReviews.count()).toBe(2);
  });

  it('rolls back the card reset when saving the affected checkpoint fails', async () => {
    const review = await learn();
    const preview = await resets.previewRecallReset(book, [apple]);
    const [card, session] = await Promise.all([second.recallCards.get(apple), second.learningSessions.get(review.sessionId)]);
    vi.spyOn(database.learningSessions, 'bulkPut').mockRejectedValueOnce(new Error('write failed'));
    await expect(resets.resetWordRecall({ ...preview, confirmed: true })).rejects.toThrow('write failed');
    expect(await second.recallCards.get(apple)).toEqual(card);
    expect(await second.learningSessions.get(review.sessionId)).toEqual(session);
    expect(await second.recallReviews.get(review.id)).toEqual(review);
  });
});

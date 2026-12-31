import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userStore, WordFlowDatabase } from '../db/database';
import { createWordId } from '../lib/word-identity';
import { createDailyRecallPlanService } from './daily-recall-plan';
import { createRecallResetService } from './recall-reset';
import { createRecallSessionService, type RecallSessionView } from './recall-sessions';
import { hasAppWrites } from '../lib/app-writes';
import type { LearningSession, WordId } from '../types';
import { createBackupService } from './backup';
import { createConsolidationService } from './consolidation-sessions';
import { createDictionaryService } from './dictionary';
import { createExportService } from './export';
import { type SingleRecallPreview } from './recall-reset';
import { snapshot16 } from './recall-reset-snapshot.test-helper';
import { createSettingsService } from './settings';
import { createSpellingRequestId, createSpellingSessionService } from './spelling-sessions';
import { readStatisticsSnapshot } from './statistics-data';
import { createWordbookService } from './wordbooks';

const [apple, pear, upper] = ['apple', 'pear', 'Apple'].map(createWordId);
const at = new Date(2026, 11, 8, 10);
const clock = () => at;

function ready(view: RecallSessionView | null) {
  if (view?.state !== 'ready') throw new Error('Expected a ready recall session.');
  return view;
}

async function seedBuiltinWords(database: WordFlowDatabase, words: Array<{ word: string; translation: string }>) {
  const version = 'test-dict-v1';
  await database.dictionaryImports.put({
    id: 'builtin',
    activeVersion: version,
    pending: null,
  });
  await database.dictionary.bulkPut(
    words.map(({ word, translation }) => ({
      version,
      id: createWordId(word),
      word,
      normalizedWord: word.trim().toLowerCase(),
      phonetic: 'test',
      translation,
      definition: `def of ${word}`,
      partOfSpeech: 'n.',
      inflections: [],
      tags: ['ky'],
      collins: 3,
      oxford: true,
    })),
  );
}

describe('single recall reset', () => {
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
    await seedBuiltinWords(database, [{ word: 'apple', translation: 'fruit' }, { word: 'pear', translation: 'second' }]);
    await books.addWordbookWords(book, [apple, pear]);
    await createDailyRecallPlanService(database, clock).updateDailyRecallPlan({ newWordTarget: 2, reviewTarget: 1 });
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

  const preview = (id = apple) => resets.previewSingleRecallReset(id, 0);
  const commit = (p: SingleRecallPreview) => resets.resetSingleRecall({ ...p, confirmed: true });
  const select = (id = apple, source = book) => sessions.startSelectedRecallSession(source, [id]);
  async function score(view: RecallSessionView | null) {
    const v = ready(view);
    return createRecallSessionService(second, clock).rateRecall({
      sessionId: v.session.id, operationId: v.current.operationId, rating: 'Good' });
  }

  async function exactReset(id: WordId, pending: number, names: string[]) {
    const before = await snapshot16(second);
    expect(Object.keys(before)).toHaveLength(16);
    const p = await preview(id);
    expect(p.hasCard).toBe(true);
    expect(p.wordbooks.map(x => x.name).sort()).toEqual(names);
    expect(p.pendingItems).toBe(pending);
    expect(await snapshot16(second)).toEqual(before);
    const result = commit(p);
    expect(hasAppWrites()).toBe(true);
    expect(await result).toEqual({ reset: 1, removedPending: pending });
    expect(hasAppWrites()).toBe(false);
    const cards = userStore('recallCards');
    const rows = userStore('learningSessions');
    before[cards] = before[cards].filter(row => row.wordId !== id);
    before[rows] = before[rows].map((row: LearningSession) => {
      if (row.mode !== 'recall' || row.status !== 'active') return row;
      const queue = row.queue.filter((q, i) => i < row.position || q.wordId !== id);
      if (queue.length === row.queue.length) return row;
      return { ...row, queue, updatedAt: +at, ...(queue.length === row.position ?
        { status: 'completed', completedAt: +at } : {}) };
    });
    expect(await snapshot16(second)).toEqual(before);
  }

  it('R1 R3 R8-20 R46-48 preserves history and both scopes', async () => {
    const books = createWordbookService(database);
    await books.copyWordbookWords(book, other, [apple]);
    await createSettingsService(database).updateSettings({ reviewAcrossWordbooks: true });
    const review = await learn();
    expect((await database.learningSessions.get(review.sessionId))?.scope).toBe('allWordbooks');
    expect((await select())?.session.scope).toBe('wordbook');
    const cons = createConsolidationService(database, clock);
    const { studyDate } = await cons.getConsolidationCandidates();
    const round = await cons.startConsolidationSession({ wordbookId: book, studyDate, selection: 'all', order: 'wordbook' }, 0);
    if (round?.state !== 'ready') throw Error('missing consolidation');
    await cons.rateConsolidation({ sessionId: round.session.id, operationId: round.current.operationId,
      rating: 'Good', activeDurationMs: 800 }, 0);
    const activeRound = await cons.startConsolidationSession({
      wordbookId: book, studyDate, selection: 'all', order: 'wordbook' }, 0);
    expect(activeRound?.state).toBe('ready');
    const spelling = createSpellingSessionService(database, clock);
    const spell = await spelling.startSpellingSession({ wordbookId: book, studyDate, selection: 'manual',
      wordIds: [apple, pear], requestId: createSpellingRequestId(), prompt: 'translation' }, 0);
    if (spell?.state !== 'ready') throw Error('missing spelling');
    await spelling.submitSpellingAnswer({ sessionId: spell.session.id, operationId: spell.current.operationId,
      answer: 'apple', activeDurationMs: 750 }, 0);
    expect(await database.spellingCards.get(apple)).toBeDefined();
    expect((await database.learningSessions.get(spell.session.id))?.status).toBe('active');
    await createDictionaryService(database).saveWordNote(apple, { text: 'keep', examples: [] }, 0, null);
    const stats = await readStatisticsSnapshot(database, 'all', clock);
    expect((await preview()).affectedSessions).toBe(2);
    await exactReset(apple, 2, ['First', 'Second']);
    expect((await books.getWordbookStats(other)).learned).toBe(0);
    expect((await readStatisticsSnapshot(database, 'all', clock)).history).toEqual(stats.history);
    expect(await sessions.rateRecall({ sessionId: review.sessionId, operationId: review.id, rating: 'Again' })).toEqual(review);
    const empty = await preview();
    expect(empty.hasCard).toBe(false);
    const before = await snapshot16(database);
    await expect(commit(empty)).rejects.toMatchObject({ code: 'no-card' });
    const file = await createExportService(database, clock).exportLearningRecords({
      modules: ['recall'], format: 'json', datePreset: 'all' });
    expect(JSON.parse(file.content).records.recall).toMatchObject([{ wordId: apple, rating: 'Again' }]);
    const backup = createBackupService(database, clock);
    const saved = await backup.exportBackup();
    expect(JSON.parse(saved.text).formatVersion).toBe(5);
    const valid = await backup.validateBackup(saved.text);
    expect(await snapshot16(database)).toEqual(before);
    expect((await score(await select())).task).toBe('new');
    expect((await createDailyRecallPlanService(database, clock).getDailyRecallPlan()).completed.new).toBe(1);
    expect((await backup.restoreBackup(await backup.prepareRestore(valid, 0), true)).status).toBe('restored');
    expect(await snapshot16(database)).toEqual({ ...before, runtimeState4: [{ id: 'generation', value: 1 }] });
  });

  it('R2 R6 R7 resets non-current custom identity only', async () => {
    const books = createWordbookService(database);
    await createDictionaryService(database).saveCustomWord({ word: 'Apple', translation: 'brand' }, null, 0);
    await books.addWordbookWords(book, [upper]);
    await score(await select());
    await score(await select(upper));
    await books.setActiveWordbook(other);
    await exactReset(upper, 0, ['First']);
    expect(await database.recallCards.get(apple)).toBeDefined();
  });

  it.each(['remove', 'delete'])('R4 R5 R21 R45 %s last membership then rejoin', async mode => {
    const books = createWordbookService(database);
    await score(await select());
    if (mode === 'remove') {
      await books.removeWordbookWords(book, [apple]);
      const batch = await resets.previewRecallReset(book, [apple]);
      expect(batch.missing).toEqual([apple]);
      expect(await resets.resetWordRecall({ ...batch, confirmed: true })).toEqual({ reset: 0, removedPending: 0 });
    } else await books.deleteWordbook(book);
    await exactReset(apple, 0, []);
    await books.addWordbookWords(other, [apple]);
    await books.setActiveWordbook(other);
    expect((await score(await select(apple, other))).task).toBe('new');
  });

  async function unchangedFailure(p: SingleRecallPreview, code = 'preview-changed') {
    const baseline = await snapshot16(second);
    await expect(commit(p)).rejects.toMatchObject({ code });
    expect(await snapshot16(second)).toEqual(baseline);
    expect(hasAppWrites()).toBe(false);
  }

  it('R22-26 R28 rejects membership, name, queue, same-ms score and reset changes', async () => {
    await score(await select());
    const remote = createWordbookService(second);
    for (const change of [
      () => remote.copyWordbookWords(book, other, [apple]), () => remote.renameWordbook(other, 'changed'),
      () => remote.removeWordbookWords(other, [apple]), () => remote.addWordbookWords(other, [apple]),
      () => remote.deleteWordbook(other), () => select(),
    ]) {
      const stale = await preview();
      await change();
      await unchangedFailure(stale);
    }
    const view = await select();
    const stale = await preview();
    await score(view);
    await unchangedFailure(stale);
    const old = await preview();
    const remoteReset = createRecallResetService(second, clock);
    await remoteReset.resetSingleRecall({ ...await remoteReset.previewSingleRecallReset(apple, 0), confirmed: true });
    await unchangedFailure(old);
    await score(await select());
    await unchangedFailure(old);
  });

  it('R26 rejects a genuinely identical same-ms replacement card without pending items', async () => {
    await score(await select());
    const card = await database.recallCards.get(apple);
    const old = await preview();
    await commit(await preview());
    await score(await select());
    expect(await database.recallCards.get(apple)).toEqual(card);
    await unchangedFailure(old);
  });

  it('R27 R29 two confirmations serialize and an old score cannot revive a card', async () => {
    await score(await select());
    const old = await select();
    const remote = createRecallResetService(second, clock);
    const p = await preview();
    const q = await remote.previewSingleRecallReset(apple, 0);
    const results = await Promise.allSettled([commit(p), remote.resetSingleRecall({ ...q, confirmed: true })]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(r => r.status === 'rejected')).toMatchObject({ reason: { code: 'preview-changed' } });
    expect(await database.recallCards.get(apple)).toBeUndefined();
    const baseline = await snapshot16(database);
    await expect(score(old)).rejects.toMatchObject({ code: 'stale-operation' });
    expect(await snapshot16(database)).toEqual(baseline);
  });

  it('R30-32 identical restored data invalidates confirmation before scope checks', async () => {
    await score(await select());
    const p = await preview();
    const backup = createBackupService(second, clock);
    const saved = await backup.validateBackup((await backup.exportBackup()).text);
    expect((await backup.restoreBackup(await backup.prepareRestore(saved, 0), true)).status).toBe('restored');
    await unchangedFailure(p, 'generation-changed');
    await second.runtimeState.delete('generation');
    await unchangedFailure(p, 'generation-unavailable');
    await expect(preview()).rejects.toMatchObject({ code: 'generation-unavailable' });
  });

  it('R33-35 rejects invalid identities, flags, credentials, generations and mixed sources', async () => {
    await score(await select());
    const p = await preview();
    const batch = await resets.previewRecallReset(book, [apple]);
    const baseline = await snapshot16(second);
    for (const wordId of ['', 'word:v1: ', 'word:v1: apple', [apple, pear], null]) {
      await expect(preview(wordId as WordId)).rejects.toMatchObject({ code: 'invalid-input' });
    }
    for (const patch of [{ confirmed: false }, { confirmation: ' ' }, { confirmation: { ...p.confirmation } },
      { confirmation: batch.confirmation }, { wordIds: [apple, pear] }, { wordId: pear }, { generation: -1 },
      { generation: NaN }, { generation: 0.1 }, { wordId: [apple, pear] }]) {
      await expect(resets.resetSingleRecall({ ...p, confirmed: true, ...patch } as Parameters<typeof resets.resetSingleRecall>[0]))
        .rejects.toHaveProperty('code');
      expect(await snapshot16(second)).toEqual(baseline);
    }
  });

  it.each(['card', 'checkpoint'])('R36 rolls back after actual %s write', async stage => {
    await score(await select());
    await select();
    const p = await preview();
    const baseline = await snapshot16(second);
    const table = stage === 'card' ? database.recallCards : database.learningSessions;
    const method = stage === 'card' ? 'bulkDelete' : 'bulkPut';
    const real = table[method].bind(table);
    vi.spyOn(table, method).mockImplementationOnce((...args: unknown[]) =>
      Reflect.apply(real, table, args).then(() => { throw Error('injected failure'); }));
    await expect(commit(p)).rejects.toThrow('injected failure');
    expect(await snapshot16(second)).toEqual(baseline);
    expect(hasAppWrites()).toBe(false);
  });
});

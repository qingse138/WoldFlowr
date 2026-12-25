import { Dexie } from 'dexie';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { userStore, WordFlowDatabase, type UserTableName } from '../db/database';
import { activateDictionaryVersion, commitDictionaryShard, stageDictionaryVersion } from '../db/dictionary-import';
import { hasAppWrites } from '../lib/app-writes';
import { createFsrsAdapter } from '../lib/fsrs';
import { spellingOperationId } from '../lib/spelling';
import { studyDateAt } from '../lib/study-day';
import { createWordId } from '../lib/word-identity';
import type { LearningSession, WordId } from '../types';
import type { BackupPreview, BackupTables } from '../types/backup';
import { createBackupService, isBackupReminderDue } from './backup';
import { backupDigest, backupMigrationPath, backupTableNames, currentBackupVersion } from './backup-format';
import { createConsolidationService } from './consolidation-sessions';
import { createDailyRecallPlanService } from './daily-recall-plan';
import { readDataGeneration } from './data-generation';
import { createDictionaryService } from './dictionary';
import { createRecallQueueService } from './recall-queue';
import { createRecallResetService } from './recall-reset';
import { createRecallSessionService } from './recall-sessions';
import { createSettingsService } from './settings';
import { createSpellingRequestId, createSpellingSessionService } from './spelling-sessions';
import { createWordImportService } from './word-import';
import { createWordbookService } from './wordbooks';
import { isImportPlaceholder } from './dictionary-data';

type Document = Omit<BackupPreview, 'includesConsolidation'> & {
  format: string; tables: BackupTables; integrity: { algorithm: string; sha256: string };
};
const at = new Date('2026-12-10T12:00:00');
const wordId = 'word:v1:Alpha';
const clock = () => at;
let source: WordFlowDatabase;
let target: WordFlowDatabase;
let origin: ReturnType<typeof createBackupService>;
let receiver: ReturnType<typeof createBackupService>;

beforeEach(() => {
  source = new WordFlowDatabase('source-backup-test');
  target = new WordFlowDatabase('target-backup-test');
  origin = createBackupService(source, clock, '0.2.0');
  receiver = createBackupService(target, clock, '0.2.1');
});
afterEach(async () => {
  await Promise.all([source.delete(), target.delete()]);
});

async function seedLearning(database: WordFlowDatabase, name: string) {
  const { id } = await createWordbookService(database).createWordbook(name);
  await createWordImportService(database).importWords(id, ['Alpha', 'Beta']);
  await createDictionaryService(database).saveWordNote(wordId, { text: name, examples: ['An example.'] });
  await createDailyRecallPlanService(database, clock).updateDailyRecallPlan({ newWordTarget: 2 });
  await createSettingsService(database).updateSettings({ backupReminderDays: 14, desiredRetention: 0.88 });
  const recall = createRecallSessionService(database, clock);
  const session = await recall.startRecallSession(id);
  if (session?.state !== 'ready') throw new Error('Expected an active recall session');
  await recall.rateRecall({ sessionId: session.session.id, operationId: session.current.operationId,
    rating: 'Good', activeDurationMs: 12_345 });

  // Seed a legacy spelling checkpoint without any 3A metadata.
  const adapter = await createFsrsAdapter();
  const fsrs = adapter.review(wordId, adapter.newCard(wordId, at), 'Good', at);
  const studyDate = studyDateAt(at);
  await database.spellingCards.add({ wordId, fsrs, status: 'correct', consecutiveFirstTryWithoutHints: 1 });
  const spellingSession: LearningSession = {
    id: 'spelling-session', wordbookId: id, studyDate, mode: 'spelling', spellingMode: 'dictation',
    scope: 'wordbook', status: 'active', completedAt: null, startedAt: +at, updatedAt: +at,
    queue: [wordId, 'word:v1:Beta'], position: 1, activeDurationMs: 456,
  };
  await database.learningSessions.add(spellingSession);
  await database.spellingReviews.add({ id: 'spelling-review', wordId, sessionId: 'spelling-session', studyDate,
    rating: 'Good', reviewedAt: +at });
  return { id, recallId: session.session.id };
}

async function readStores(database: WordFlowDatabase, names = [...backupTableNames] as string[]) {
  return Object.fromEntries(await Promise.all(names.map(async name => {
    const store = name.startsWith('dictionary') ? name : userStore(name as UserTableName);
    return [name, await database.table(store).toArray()] as const;
  })));
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function seedDictionary(database: WordFlowDatabase) {
  await stageDictionaryVersion(database, undefined, 'local', [{ id: 'piece', entryCount: 1 }]);
  await commitDictionaryShard(database, 'local', 'piece', [{
    word: 'local', translation: '本地', definition: '', phonetic: '', partOfSpeech: '', tags: [],
    inflections: [], collins: 0, oxford: false,
  }]);
  await activateDictionaryVersion(database, 'local');
}

async function prepare() {
  const file = await origin.exportBackup();
  return receiver.prepareRestore(await receiver.validateBackup(file.text));
}

async function legacyFile(text: string, version: 1 | 2 | 3 | 4) {
  const { integrity, counts, tables, ...header } = JSON.parse(text) as Document;
  const oldNames = version >= 3 ? backupTableNames
    : backupTableNames.filter(name => name !== 'consolidationSessions' && name !== 'consolidationRatings');
  const dbVersion = version === 4 ? 3 : version;
  const payload = { ...header, formatVersion: version, databaseVersion: dbVersion,
    counts: Object.fromEntries(oldNames.map(name => [name, counts[name]])),
    tables: Object.fromEntries(oldNames.map(name => [name, tables[name]])) };
  return JSON.stringify({ ...payload, integrity: { ...integrity, sha256: await backupDigest(payload) } });
}

async function seedConsolidation(database: WordFlowDatabase, wordbookId: string) {
  const service = createConsolidationService(database, clock);
  const view = await service.startConsolidationSession({ wordbookId, studyDate: studyDateAt(at) }, 0);
  if (view?.state !== 'ready') throw new Error('Expected a consolidation presentation');
  await service.rateConsolidation({ sessionId: view.session.id, operationId: view.current.operationId,
    rating: 'Again', activeDurationMs: 789 }, view.generation);
  return { service, id: view.session.id };
}

async function startSpelling(database: WordFlowDatabase, wordbookId: string, wordIds: readonly WordId[], limit?: number) {
  const service = createSpellingSessionService(database, clock);
  const view = await service.startSpellingSession({ requestId: createSpellingRequestId(), wordbookId,
    studyDate: studyDateAt(at), prompt: 'dictation', selection: 'manual', wordIds, limit }, 0);
  if (view?.state !== 'ready') throw new Error('Expected a spelling question');
  return { service, view, operation: { sessionId: view.session.id, operationId: view.current.operationId } };
}

async function startUnratedConsolidation(spellings: string[], order: 'wordbook' | 'random' = 'wordbook') {
  const wordbooks = createWordbookService(source);
  const { id } = await wordbooks.createWordbook('零评分巩固');
  await createWordImportService(source).importWords(id, spellings);
  const wordIds = spellings.map(createWordId);
  const recall = createRecallSessionService(source, clock);
  let lesson = await recall.startSelectedRecallSession(id, wordIds);
  while (lesson?.state === 'ready') {
    await recall.rateRecall({ sessionId: lesson.session.id, operationId: lesson.current.operationId, rating: 'Easy' });
    lesson = await recall.getRecallSession(lesson.session.id);
  }
  const consolidation = createConsolidationService(source, clock, () => 0);
  const round = await consolidation.startConsolidationSession({ wordbookId: id, studyDate: studyDateAt(at), order }, 0);
  if (round?.state !== 'ready') throw new Error('Expected an unrated consolidation session');
  return { id, wordIds, wordbooks, consolidation, session: round.session };
}

describe('complete backup and atomic restore', () => {
  it('round-trips all thirteen raw stores, preserving both FSRS cards and both live recall checkpoints', async () => {
    const { id, recallId } = await seedLearning(source, '原设备');
    const consolidation = await seedConsolidation(source, id);
    await seedDictionary(source);
    const expected = await readStores(source);
    expect(Object.values(expected).every(rows => rows.length > 0)).toBe(true);
    const file = await origin.exportBackup();
    const { preview } = await origin.validateBackup(file.text);
    expect(preview).toMatchObject({ ...currentBackupVersion, appVersion: '0.2.0', exportedAt: +at,
      includesConsolidation: true, counts: { wordbooks: 1, recallReviews: 1, spellingReviews: 1,
        consolidationSessions: 1, consolidationRatings: 1 } });
    expect(Object.keys((JSON.parse(file.text) as Document).tables).sort()).toEqual([...backupTableNames].sort());

    const dictionary = await readStores(source, ['dictionary', 'dictionaryImports']);
    await source.transaction('rw', backupTableNames.map(name => source.table(userStore(name))), async () => {
      for (const name of backupTableNames) await source.table(userStore(name)).clear();
    });
    expect(Object.values(await readStores(source)).every(rows => rows.length === 0)).toBe(true);
    const protection = await origin.prepareRestore(await origin.validateBackup(file.text));
    expect((await origin.validateBackup(protection.protectionBackup.text)).preview.counts.wordbooks).toBe(0);
    await expect(origin.restoreBackup(protection, true)).resolves.toEqual({ status: 'restored' });
    expect(await readStores(source)).toEqual(expected);
    expect(await readStores(source, ['dictionary', 'dictionaryImports'])).toEqual(dictionary);
    await expect(createRecallSessionService(source, clock).getRecallSession(recallId, 1))
      .resolves.toMatchObject({ state: 'ready', session: { position: 1 }, current: { wordId: 'word:v1:Beta' } });
    await expect(consolidation.service.getConsolidationSession(consolidation.id))
      .resolves.toMatchObject({ state: 'awaiting-continuation', generation: 1, session: { activeDurationMs: 789 } });
  });

  it('restores a v1 file on a fresh device and keeps orphan history, reset cards and deleted books', async () => {
    const { id, recallId } = await seedLearning(source, '即将删除');
    const reset = createRecallResetService(source, clock);
    const preview = await reset.previewRecallReset(id, [wordId]);
    await reset.resetWordRecall({ ...preview, confirmed: true });
    await createWordbookService(source).deleteWordbook(id);
    const [existing] = await source.recallReviews.toArray();
    await source.recallReviews.add({ ...existing, id: 'orphan-recall', sessionId: 'legacy' });
    const [spelling] = await source.spellingReviews.toArray();
    await source.spellingReviews.add({ ...spelling, id: 'orphan-spelling', sessionId: 'another-old-session' });
    expect(await source.recallCards.count()).toBe(0);
    expect(await source.recallReviews.count()).toBe(2);
    expect(await source.learningSessions.get(recallId)).toMatchObject({ wordbookId: id });
    const file = await legacyFile((await origin.exportBackup()).text, 1);
    const verified = await receiver.validateBackup(file);
    expect(verified.preview).toMatchObject({ formatVersion: 1, databaseVersion: 1, includesConsolidation: false });
    await expect(receiver.restoreBackup(await receiver.prepareRestore(verified), true)).resolves.toEqual({ status: 'restored' });
    expect(await readStores(target)).toEqual(await readStores(source));
    expect(await target.dictionary.count()).toBe(0);
  });

  it('previews v2 as replacement with empty consolidation, protects local practice and rejects the old operation', async () => {
    const { id } = await seedLearning(target, '目标');
    const { service, id: roundId } = await seedConsolidation(target, id);
    await seedLearning(source, '旧备份');
    const existing = await source.customWords.get(wordId);
    if (!existing) throw new Error('Missing seeded custom word');
    await source.customWords.put({ ...existing, definition: undefined });
    const file = await legacyFile((await origin.exportBackup()).text, 2);
    const preview = await receiver.validateBackup(file);
    expect(preview.preview).toMatchObject({ formatVersion: 2, databaseVersion: 2, includesConsolidation: false,
      counts: { consolidationSessions: 0, consolidationRatings: 0 } });
    const before = await readStores(target);
    const protection = await receiver.prepareRestore(preview);
    expect(await readStores(target)).toEqual(before);
    const localFile = await receiver.validateBackup(protection.protectionBackup.text);
    expect(localFile.preview.counts).toMatchObject({ consolidationSessions: 1, consolidationRatings: 1 });
    const waiting = await service.getConsolidationSession(roundId);
    if (waiting.state !== 'awaiting-continuation') throw new Error('Missing continuation');
    const ready = await service.resumeConsolidationSession(roundId, waiting.generation, waiting.continuationOperationId);
    if (ready.state !== 'ready') throw new Error('Missing presentation');
    const expired = await receiver.restoreBackup(protection, true);
    if (expired.status !== 'confirmation-expired') throw new Error('Expected changed consolidation to expire confirmation');
    await expect(receiver.restoreBackup(expired.preparation, true)).resolves.toEqual({ status: 'restored' });
    await expect(service.rateConsolidation({ sessionId: roundId, operationId: ready.current.operationId,
      rating: 'Good' }, ready.generation)).rejects.toMatchObject({ code: 'generation-changed' });
    expect(await readStores(target)).toEqual(await readStores(source));
    expect(Object.hasOwn((await target.customWords.get(wordId))!, 'definition')).toBe(true);
  });

  it.each([1, 2, 3] as const)('restores legal v%i spelling rows and continues the legacy checkpoint', async version => {
    await seedLearning(source, '历史拼写');
    const historicalWord = createWordId('Historical');
    const adapter = await createFsrsAdapter();
    let fsrs = adapter.newCard(historicalWord, at);
    for (let index = 0; index < 3; index++) {
      fsrs = adapter.review(historicalWord, fsrs, 'Good', new Date(+at - index * 1000));
    }
    await source.spellingCards.add({ wordId: historicalWord, fsrs, status: 'mastered', consecutiveFirstTryWithoutHints: 3 });
    const before = await readStores(source);
    const old = await legacyFile((await origin.exportBackup()).text, version);
    const validated = await receiver.validateBackup(old);
    expect(validated.preview).toMatchObject({ formatVersion: version, databaseVersion: version });
    await expect(receiver.restoreBackup(await receiver.prepareRestore(validated), true)).resolves.toEqual({ status: 'restored' });
    expect(await readStores(target)).toEqual(before);
    const spelling = createSpellingSessionService(target, clock);
    const view = await spelling.resumeSpellingSession('spelling-session', 1);
    if (view.state !== 'ready') throw new Error('Expected a legacy checkpoint');
    expect(view.session).not.toHaveProperty('spelling');
    expect(view.current.wordId).toBe('word:v1:Beta');
    expect((await spelling.getDailySpellingPlan()).completed).toBe(0);
    const input = { sessionId: view.session.id, operationId: view.current.operationId, answer: 'Beta', activeDurationMs: 100 };
    await spelling.getSpellingHint(input, 'length', view.generation);
    expect((await spelling.submitSpellingAnswer(input, view.generation)).review.rating).toBe('Hard');
    expect(await spelling.getSpellingSummary(view.session.id)).toMatchObject({
      scoredCount: 2, activeDurationMs: 556, session: { status: 'completed', spelling: { request: null, hintsUsed: [] } },
    });
    await expect(receiver.exportBackup()).resolves.toBeDefined();
  });

  it('round-trips the 3A scheduler, mastery, history, hints and cursor, rejecting the old generation after restore', async () => {
    const { id } = await seedLearning(source, '新版拼写');
    const spelling = createSpellingSessionService(source, clock);
    const start = (wordIds: readonly [typeof wordId] | readonly [typeof wordId, 'word:v1:Beta']) =>
      spelling.startSpellingSession({ wordIds, wordbookId: id, studyDate: studyDateAt(at),
        requestId: createSpellingRequestId(), prompt: 'dictation', selection: 'manual' }, 0);
    const first = await start([wordId, 'word:v1:Beta']);
    const second = await start([wordId]);
    if (first?.state !== 'ready' || second?.state !== 'ready') throw new Error('Expected a new checkpoint');
    for (const view of [first, second]) {
      await spelling.submitSpellingAnswer({ sessionId: view.session.id, operationId: view.current.operationId,
        answer: '  ALPHA  ', activeDurationMs: 300 }, 0);
    }
    const waiting = await spelling.getSpellingSession(first.session.id);
    if (waiting.state !== 'ready') throw new Error('Expected the pending Beta checkpoint');
    const input = { sessionId: first.session.id, operationId: waiting.current.operationId, answer: 'Beta' };
    await spelling.getSpellingHint(input, 'first-letter', 0);
    const file = await origin.exportBackup();
    const validated = await receiver.validateBackup(file.text);
    expect(validated.preview).toMatchObject({ formatVersion: 5, databaseVersion: 4 });
    await expect(receiver.restoreBackup(await receiver.prepareRestore(validated), true)).resolves.toEqual({ status: 'restored' });
    expect(await readStores(target)).toEqual(await readStores(source));
    expect(await target.spellingCards.get(wordId)).toMatchObject({ status: 'mastered', consecutiveFirstTryWithoutHints: 3,
      fsrs: { reps: 3 } });
    const resumed = createSpellingSessionService(target, clock);
    await expect(resumed.submitSpellingAnswer(input, 0)).rejects.toMatchObject({ code: 'generation-changed' });
    const view = await resumed.resumeSpellingSession(first.session.id, 1);
    expect(view).toMatchObject({ state: 'ready', current: { ...waiting.current, hintsUsed: ['first-letter'] },
      session: { position: 1, activeDurationMs: 300 } });
    const retried = await resumed.submitSpellingAnswer(input, view.generation);
    expect(retried.review).toMatchObject({ rating: 'Hard', submission: { hintsUsed: ['first-letter'] } });
    expect(await resumed.getSpellingSummary(first.session.id)).toMatchObject({ scoredCount: 2, activeDurationMs: 300 });

    for (const corrupt of [
      (payload: Omit<Document, 'integrity'>) => { payload.tables.spellingReviews.find(row => row.submission)!.rating = 'Hard'; },
      (payload: Omit<Document, 'integrity'>) => { payload.tables.spellingReviews.find(row => row.submission)!.submission!.activeDurationMs++; },
      (payload: Omit<Document, 'integrity'>) => { payload.tables.spellingReviews.find(row => row.submission)!.submission!.source = 'daily'; },
      (payload: Omit<Document, 'integrity'>) => { payload.formatVersion = 3; payload.databaseVersion = 3; },
    ]) {
      const { integrity, ...payload } = JSON.parse(file.text) as Document;
      corrupt(payload);
      await expect(receiver.validateBackup(JSON.stringify({ ...payload,
        integrity: { ...integrity, sha256: await backupDigest(payload) },
      }))).rejects.toMatchObject({ code: 'invalid-data' });
    }
  });

  const spellingCorruptions: Array<[string, (tables: BackupTables, id: string) => void]> = [
    ['orphaned new spelling review', (tables, id) => {
      tables.learningSessions = tables.learningSessions.filter(session => session.id !== id);
    }],
    ['one Again marked mastered', tables => { tables.spellingCards[0].status = 'mastered'; }],
    ['review at the unscored cursor', (tables, id) => {
      const review = tables.spellingReviews[0];
      review.wordId = 'word:v1:Beta';
      review.submission!.position = 1;
      review.id = spellingOperationId(id, 1);
    }],
    ['review for a different queued word', tables => { tables.spellingReviews[0].wordId = 'word:v1:Beta'; }],
    ['review with an inconsistent operation ID', tables => { tables.spellingReviews[0].id = 'spelling-review'; }],
    ['streak greater than total FSRS reps', tables => {
      Object.assign(tables.spellingCards[0], { status: 'correct', consecutiveFirstTryWithoutHints: 2 });
    }],
    ['incorrect with a nonzero streak', tables => { tables.spellingCards[0].consecutiveFirstTryWithoutHints = 1; }],
    ['unpracticed with a scored FSRS state', tables => { tables.spellingCards[0].status = 'unpracticed'; }],
    ['renamed session with matching review ID', (tables, id) => {
      const forgedId = 'spelling:not-a-request-id';
      tables.learningSessions.find(session => session.id === id)!.id = forgedId;
      const review = tables.spellingReviews[0];
      review.sessionId = forgedId;
      review.id = spellingOperationId(forgedId, review.submission!.position);
    }],
    ['reversed manual request', (tables, id) => {
      const session = tables.learningSessions.find(session => session.id === id);
      if (session?.mode !== 'spelling') throw new Error('Expected a spelling session');
      session.spelling!.request!.wordIds.reverse();
    }],
  ];

  it.each(spellingCorruptions)('rejects a correctly digested v4 backup with %s before replacing any data', async (_name, corrupt) => {
    const book = await createWordbookService(source).createWordbook('拼写反例');
    await createWordImportService(source).importWords(book.id, ['Alpha', 'Beta', 'Gamma']);
    const { service, view, operation } = await startSpelling(source, book.id,
      [wordId, 'word:v1:missing', 'word:v1:Beta', wordId, 'word:v1:Gamma'], 2);
    expect(view.session.queue).toEqual([wordId, 'word:v1:Beta']);
    expect((await service.submitSpellingAnswer({ ...operation, answer: '' }, 0)).review.rating).toBe('Again');
    const file = await origin.exportBackup();
    await expect(receiver.validateBackup(file.text)).resolves.toBeDefined();
    const { integrity, ...payload } = JSON.parse(file.text) as Document;
    corrupt(payload.tables, view.session.id);
    payload.counts = Object.fromEntries(backupTableNames.map(name => [name, payload.tables[name].length])) as Document['counts'];
    const invalid = JSON.stringify({ ...payload, integrity: { ...integrity, sha256: await backupDigest(payload) } });

    const local = await seedLearning(target, '恢复目标');
    await seedConsolidation(target, local.id);
    await target.runtimeState.put({ id: 'generation', value: 7 });
    const before = await readStores(target);
    expect(Object.values(before)).toHaveLength(13);
    expect(Object.values(before).every(rows => rows.length > 0)).toBe(true);
    await expect(receiver.validateBackup(invalid)).rejects.toMatchObject({ code: 'invalid-data' });
    expect(await readStores(target)).toEqual(before);
    expect(await readDataGeneration(target)).toBe(7);
  });

  it('round-trips actual 3A Again, Hard, Good and three-Good cards and a fresh historical card', async () => {
    const book = await createWordbookService(source).createWordbook('合法评分');
    await createWordImportService(source).importWords(book.id, ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon']);
    for (const [word, hint, response, rating, reps] of [
      ['Alpha', false, '', 'Again', 1], ['Beta', true, 'Beta', 'Hard', 1],
      ['Gamma', false, 'Gamma', 'Good', 1], ['Delta', false, 'Delta', 'Good', 3],
    ] as const) {
      for (let count = 0; count < reps; count++) {
        const { service, operation } = await startSpelling(source, book.id, [createWordId(word)]);
        if (hint) await service.getSpellingHint(operation, 'length', 0);
        expect((await service.submitSpellingAnswer({ ...operation, answer: response }, 0)).review.rating).toBe(rating);
      }
    }
    const untouched = createWordId('Epsilon');
    const adapter = await createFsrsAdapter();
    await source.spellingCards.add({ wordId: untouched, fsrs: adapter.newCard(untouched, at),
      status: 'unpracticed', consecutiveFirstTryWithoutHints: 0 });
    await expect(receiver.restoreBackup(await prepare(), true)).resolves.toEqual({ status: 'restored' });
    expect(await readStores(target)).toEqual(await readStores(source));
    expect(await target.spellingCards.toArray()).toMatchObject([
      { status: 'incorrect', consecutiveFirstTryWithoutHints: 0, fsrs: { reps: 1 } },
      { status: 'correct', consecutiveFirstTryWithoutHints: 0, fsrs: { reps: 1 } },
      { status: 'mastered', consecutiveFirstTryWithoutHints: 3, fsrs: { reps: 3 } },
      { status: 'unpracticed', consecutiveFirstTryWithoutHints: 0, fsrs: { reps: 0 } },
      { status: 'correct', consecutiveFirstTryWithoutHints: 1, fsrs: { reps: 1 } },
    ]);
  });

  it('round-trips explicit undefined custom fields and detects removal of just those own properties', async () => {
    await seedLearning(source, '旧词条');
    const placeholder = (await source.customWords.get(wordId))!;
    const saved = { ...placeholder, definition: undefined, phonetic: undefined, partOfSpeech: undefined };
    expect(isImportPlaceholder(placeholder)).toBe(true);
    expect(isImportPlaceholder(saved)).toBe(false);
    await source.customWords.put(saved);
    const file = await origin.exportBackup();
    expect((JSON.parse(file.text) as Document).tables.customWords[0]).toMatchObject({
      definition: null, phonetic: null, partOfSpeech: null,
    });
    const incoming = await origin.validateBackup(file.text);
    const protectedSaved = await origin.prepareRestore(incoming);
    await source.customWords.put(placeholder);
    const stale = await origin.restoreBackup(protectedSaved, true);
    if (stale.status !== 'confirmation-expired') throw new Error('Expected explicit property change to expire confirmation');
    expect(JSON.parse(stale.preparation.protectionBackup.text).tables.customWords[0]).not.toHaveProperty('definition');
    expect(await source.customWords.get(wordId)).toStrictEqual(placeholder);
    await origin.restoreBackup(stale.preparation, true);
    const result = await source.customWords.get(wordId);
    expect(result).toStrictEqual(saved);
    expect(Object.hasOwn(result!, 'definition')).toBe(true);
    expect(isImportPlaceholder(result!)).toBe(false);
  });

  it('rejects acknowledgment of an export issued between two restores', async () => {
    await seedLearning(source, '来源');
    await receiver.restoreBackup(await prepare(), true);
    const obsolete = await receiver.exportBackup();
    await receiver.restoreBackup(await prepare(), true);
    const after = await readStores(target);
    await expect(receiver.confirmBackupSaved(obsolete, true)).rejects.toMatchObject({ code: 'generation-changed' });
    expect(await readStores(target)).toEqual(after);
    expect(await readDataGeneration(target)).toBe(2);
  });

  it('opens and scores an actual restored FSRS-6 card at the lower stability boundary', async () => {
    const { id } = await seedLearning(source, 'FSRS 边界');
    const old = (await source.recallCards.get(wordId))!;
    await source.recallCards.put({ ...old, fsrs: { ...old.fsrs, state: 'review',
      dueAt: +at + 86_400_000, scheduledDays: 1, learningSteps: 0, stability: 0.001,
    } });
    await receiver.restoreBackup(await prepare(), true);
    const service = createRecallSessionService(target, clock);
    const view = await service.startSelectedRecallSession(id, [wordId], 1);
    if (view?.state !== 'ready') throw new Error('Restored card should be playable');
    expect(view.current.preview).toHaveLength(4);
    await expect(service.rateRecall({
      sessionId: view.session.id, operationId: view.current.operationId, rating: 'Good',
    }, 1)).resolves.toMatchObject({ wordId, rating: 'Good' });
    expect(await target.recallCards.get(wordId)).toMatchObject({ fsrs: { reps: old.fsrs.reps + 1 } });
  });

  it('rejects a signed first-rating timestamp mismatch and restores an actual Again as a new task', async () => {
    const { id } = await createWordbookService(source).createWordbook('首次评分');
    await createWordImportService(source).importWords(id, ['Alpha']);
    const service = createRecallSessionService(source, clock);
    const session = await service.startRecallSession(id);
    if (session?.state !== 'ready') throw new Error('Expected a new recall');
    await service.rateRecall({ sessionId: session.session.id, operationId: session.current.operationId, rating: 'Again' });

    const file = await origin.exportBackup();
    const { integrity, ...payload } = JSON.parse(file.text) as Document;
    const [card] = payload.tables.recallCards;
    expect(card).toMatchObject({ firstLearnedAt: +at, fsrs: { reps: 1, lastReviewAt: +at, state: 'learning' } });
    const due = () => new Date(card.fsrs.dueAt);
    const taskFor = async (database: WordFlowDatabase) =>
      (await createRecallQueueService(database, due).getRecallQueue(id)).items;
    expect(await taskFor(source)).toEqual([{ wordId, task: 'new' }]);

    card.firstLearnedAt = +at + 1;
    const forged = JSON.stringify({ ...payload, integrity: { ...integrity, sha256: await backupDigest(payload) } });
    await expect(receiver.validateBackup(forged)).rejects.toMatchObject({ code: 'invalid-data' });
    expect(await target.recallCards.count()).toBe(0);
    await source.recallCards.put(card);
    expect(await taskFor(source)).toEqual([{ wordId, task: 'review' }]);
    await source.recallCards.put({ ...card, firstLearnedAt: +at });

    const verified = await receiver.validateBackup(file.text);
    await expect(receiver.restoreBackup(await receiver.prepareRestore(verified), true)).resolves.toEqual({ status: 'restored' });
    expect(await target.recallCards.get(wordId)).toEqual(await source.recallCards.get(wordId));
    expect(await taskFor(target)).toEqual([{ wordId, task: 'new' }]);

    const adjustedClock = () => new Date(+at - 1_000);
    const afterClockChange = createRecallSessionService(source, adjustedClock);
    const next = await afterClockChange.startSelectedRecallSession(id, [wordId]);
    if (next?.state !== 'ready') throw new Error('Expected an early recall');
    await afterClockChange.rateRecall({ sessionId: next.session.id, operationId: next.current.operationId, rating: 'Good' });
    expect(await source.recallCards.get(wordId)).toMatchObject({ firstLearnedAt: +at,
      fsrs: { reps: 2, lastReviewAt: +at - 1_000 } });
    await expect(receiver.restoreBackup(await prepare(), true)).resolves.toEqual({ status: 'restored' });
    expect(await target.recallCards.get(wordId)).toEqual(await source.recallCards.get(wordId));
  });

  it('preserves known optional settings as stored and lets the settings service supply defaults', async () => {
    await source.table(userStore('settings')).add({ id: 'app', theme: 'dark' });
    await receiver.restoreBackup(await prepare(), true);
    expect(await target.settings.toArray()).toEqual([{ id: 'app', theme: 'dark' }]);
    expect(await createSettingsService(target).getSettings()).toMatchObject({
      theme: 'dark', backupReminderDays: 7, lastBackupAt: null,
    });
  });

  it('never writes for preview or cancellation and replaces protection after a concurrent settings and note write', async () => {
    await seedLearning(source, '来源');
    await seedLearning(target, '原词本');
    const before = await readStores(target);
    const generation = await readDataGeneration(target);
    const protection = await prepare();
    expect(await readStores(target)).toEqual(before);
    await expect(receiver.restoreBackup({ ...protection }, true)).rejects.toMatchObject({ code: 'confirmation-required' });

    const otherTab = new WordFlowDatabase(target.name);
    try {
      await createSettingsService(otherTab).updateSettings({ theme: 'dark' });
      await createDictionaryService(otherTab).saveWordNote(wordId, { text: '另一标签页的新笔记', examples: [] });
    } finally {
      otherTab.close();
    }
    const changed = await readStores(target);
    const result = await receiver.restoreBackup(protection, true);
    expect(result.status).toBe('confirmation-expired');
    if (result.status !== 'confirmation-expired') throw new Error('Expected new protection backup');
    expect((JSON.parse(result.preparation.protectionBackup.text) as Document).tables).toEqual(changed);
    expect(await readStores(target)).toEqual(changed);
    expect(await readDataGeneration(target)).toBe(generation);
    await expect(receiver.restoreBackup(protection, true)).rejects.toMatchObject({ code: 'confirmation-required' });
    await expect(receiver.restoreBackup(result.preparation, true)).resolves.toEqual({ status: 'restored' });
    expect(await readStores(target)).toEqual(await readStores(source));
  });

  it('rolls back every changed store when settings fail and releases update protection', async () => {
    await seedLearning(source, '来源');
    await seedLearning(target, '目标');
    const before = await readStores(target);
    const generation = await readDataGeneration(target);
    const protection = await prepare();
    const fail = () => { throw new Error('injected settings write failure'); };
    target.settings.hook('creating', fail);
    try {
      const pending = receiver.restoreBackup(protection, true);
      expect(hasAppWrites()).toBe(true);
      await expect(pending).rejects.toThrow('injected settings write failure');
      expect(hasAppWrites()).toBe(false);
      expect(await readStores(target)).toEqual(before);
      expect(await readDataGeneration(target)).toBe(generation);
    } finally {
      target.settings.hook('creating').unsubscribe(fail);
    }
  });

  it('rolls back consolidation alongside all other stores when writing its ratings fails', async () => {
    for (const [database, name] of [[source, '来源'], [target, '目标']] as const) {
      const { id } = await seedLearning(database, name);
      await seedConsolidation(database, id);
    }
    const before = await readStores(target);
    const generation = await readDataGeneration(target);
    const protection = await prepare();
    const fail = () => { throw new Error('injected consolidation rating failure'); };
    target.consolidationRatings.hook('creating', fail);
    try {
      await expect(receiver.restoreBackup(protection, true)).rejects.toThrow('injected consolidation rating failure');
      expect(await readStores(target)).toEqual(before);
      expect(await readDataGeneration(target)).toBe(generation);
    } finally {
      target.consolidationRatings.hook('creating').unsubscribe(fail);
    }
  });

  it('uses one read snapshot when a writer spans wordbooks and settings', async () => {
    await seedLearning(source, '原词本');
    const otherTab = new WordFlowDatabase(source.name);
    const changed = deferred();
    const finish = deferred();
    const write = otherTab.transaction('rw', [otherTab.wordbooks, otherTab.settings], async () => {
      await otherTab.wordbooks.add({ id: 'new', name: '新词本', createdAt: +at });
      changed.resolve();
      await Dexie.waitFor(finish.promise);
      await otherTab.settings.update('app', { activeWordbookId: 'new' });
    });
    try {
      await changed.promise;
      const backup = origin.exportBackup();
      finish.resolve();
      await write;
      const { tables } = JSON.parse((await backup).text) as Document;
      expect(tables.settings[0]?.activeWordbookId).toBe('new');
      expect(tables.wordbooks.map(book => book.id)).toContain('new');
    } finally {
      finish.resolve();
      await write;
      otherTab.close();
    }
  });

  it('records the snapshot time only after an issued export is explicitly acknowledged', async () => {
    let time = +at;
    const service = createBackupService(source, () => new Date(time));
    const old = await service.exportBackup();
    time += 1000;
    const latest = await service.exportBackup();
    expect(await source.settings.count()).toBe(0);
    await expect(service.confirmBackupSaved({ ...latest }, true)).rejects.toMatchObject({ code: 'confirmation-required' });
    await service.confirmBackupSaved(latest, true);
    await service.confirmBackupSaved(old, true);
    expect(await source.settings.get('app')).toMatchObject({ lastBackupAt: time, backupReminderDays: 7 });
    expect(isBackupReminderDue({ lastBackupAt: time, backupReminderDays: 2 }, new Date(time + 172_800_000))).toBe(false);
    expect(isBackupReminderDue({ lastBackupAt: time, backupReminderDays: 2 }, new Date(time + 172_800_001))).toBe(true);
  });
});

describe('backup format validation', () => {
  it.each([
    { spellings: ['abandon', 'ability'], order: [1, 0] },
    { spellings: ['abandon', 'ability', 'accord'], order: [1, 0, 2] },
  ])('rejects a signed zero-rating checkpoint with reordered pending positions $order', async ({ spellings, order }) => {
    const { wordIds } = await startUnratedConsolidation(spellings);
    const { integrity, ...payload } = JSON.parse((await origin.exportBackup()).text) as Document;
    const [session] = payload.tables.consolidationSessions;
    expect(session).toMatchObject({ position: 0, pending: wordIds });
    session.pending = order.map(index => wordIds[index]);
    const modified = JSON.stringify({ ...payload, integrity: { ...integrity, sha256: await backupDigest(payload) } });
    await expect(receiver.validateBackup(modified)).rejects.toMatchObject({ code: 'invalid-data' });
    expect(await target.consolidationSessions.count()).toBe(0);
    expect(await readDataGeneration(target)).toBe(0);
  });

  it('round-trips a zero-rating checkpoint cropped by a removed member and a recall reset', async () => {
    const { id, wordIds, wordbooks, consolidation, session } = await startUnratedConsolidation(
      ['abandon', 'ability', 'accord', 'account'],
    );
    await wordbooks.removeWordbookWords(id, [wordIds[1]]);
    const reset = createRecallResetService(source, clock);
    await reset.resetWordRecall({ ...await reset.previewRecallReset(id, [wordIds[3]]), confirmed: true });
    const cropped = await consolidation.resumeConsolidationSession(session.id, 0);
    expect(cropped.session).toMatchObject({ position: 0, pending: [wordIds[0], wordIds[2]], snapshot: session.snapshot });
    await expect(receiver.restoreBackup(await prepare(), true)).resolves.toEqual({ status: 'restored' });
    expect(await target.consolidationSessions.toArray()).toEqual([cropped.session]);
  });

  it('round-trips a zero-rating checkpoint in its original random snapshot order', async () => {
    const { wordIds, session } = await startUnratedConsolidation(['abandon', 'ability', 'accord'], 'random');
    const shuffled = [wordIds[1], wordIds[2], wordIds[0]];
    expect(session.snapshot.map(item => item.wordId)).toEqual(shuffled);
    expect(session).toMatchObject({ position: 0, order: 'random', pending: shuffled });
    await expect(receiver.restoreBackup(await prepare(), true)).resolves.toEqual({ status: 'restored' });
    expect(await target.consolidationSessions.toArray()).toEqual([session]);
    expect(await createConsolidationService(target, clock).getConsolidationSession(session.id)).toMatchObject({
      state: 'ready', generation: 1, current: { wordId: shuffled[0] },
    });
  });

  it('rejects tampered consolidation history and broken checkpoints even with a matching digest', async () => {
    const { id } = await seedLearning(source, '来源');
    await seedConsolidation(source, id);
    const { text } = await origin.exportBackup();
    for (const corrupt of [
      (tables: BackupTables) => { tables.consolidationRatings[0].sessionId = 'missing'; },
      (tables: BackupTables) => { tables.consolidationRatings[0].activeDurationMs++; },
      (tables: BackupTables) => { tables.consolidationSessions[0].repeating = []; },
      (tables: BackupTables) => { tables.consolidationSessions[0].completedAt = +at; },
      (tables: BackupTables) => { tables.consolidationSessions[0].snapshot[0].tasks = []; },
    ]) {
      const { integrity, ...payload } = JSON.parse(text) as Document;
      corrupt(payload.tables);
      await expect(receiver.validateBackup(JSON.stringify({ ...payload,
        integrity: { ...integrity, sha256: await backupDigest(payload) },
      }))).rejects.toMatchObject({ code: 'invalid-data' });
    }
    expect(await target.consolidationRatings.count()).toBe(0);
  });

  it('distinguishes malformed JSON, another format, a future version and a bad digest', async () => {
    await seedLearning(source, 'WordFlow');
    const { text } = await origin.exportBackup();
    await expect(receiver.validateBackup(text.slice(0, -9))).rejects.toMatchObject({ code: 'invalid-json' });
    await expect(receiver.validateBackup('{"tables":{}}')).rejects.toMatchObject({ code: 'invalid-format' });
    for (const field of ['formatVersion', 'databaseVersion']) {
      await expect(receiver.validateBackup(JSON.stringify({ ...JSON.parse(text), [field]: 99 })))
        .rejects.toMatchObject({ code: 'incompatible-version' });
    }
    await expect(receiver.validateBackup(text.replace('"0.2.0"', '"0.2.9"')))
      .rejects.toMatchObject({ code: 'integrity-mismatch' });
    await expect(receiver.validateBackup('\uFEFF' + JSON.stringify(JSON.parse(text), null, 2))).resolves.toBeDefined();
    expect(await readStores(target)).toEqual(Object.fromEntries(backupTableNames.map(name => [name, []])));
  });

  it.each<[string, (tables: BackupTables) => void]>([
    ['复合主键重复', tables => { tables.wordbookMembers.push(tables.wordbookMembers[0]); }],
    ['不存在的成员词本', tables => { tables.wordbookMembers[0].wordbookId = 'missing'; }],
    ['会话断点越界', tables => { tables.learningSessions[0].position = 100; }],
    ['评分归属的现存会话模式不符', tables => { tables.recallReviews[0].sessionId = 'spelling-session'; }],
    ['拼写禁用 Easy', tables => { Object.assign(tables.spellingReviews[0], { rating: 'Easy' }); }],
    ['FSRS 稳定性非法', tables => { tables.recallCards[0].fsrs.stability = -1; }],
    ['FSRS review 稳定性低于 0.001', tables => {
      Object.assign(tables.recallCards[0].fsrs, { state: 'review', stability: 0.0005, scheduledDays: 1, learningSteps: 0 });
    }],
    ['FSRS 学习步数越界', tables => { tables.recallCards[0].fsrs.learningSteps = 2; }],
    ['FSRS 重学必须有遗忘记录', tables => { Object.assign(tables.recallCards[0].fsrs, { state: 'relearning', learningSteps: 0 }); }],
    ['已学习卡片缺少首次学习时间', tables => { tables.recallCards[0].firstLearnedAt = null; }],
    ['学习与复习次数和 FSRS reps 不符', tables => { tables.recallCards[0].reviewCount += 1; }],
    ['完成会话仍有未评分项', tables => { Object.assign(tables.learningSessions[0], { status: 'completed', completedAt: +at }); }],
    ['完成时间与会话最后更新时间冲突', tables => {
      const session = tables.learningSessions[0];
      Object.assign(session, { status: 'completed', completedAt: session.updatedAt + 1, position: session.queue.length });
    }],
    ['FSRS 难度非法', tables => { tables.spellingCards[0].fsrs.difficulty = 11; }],
    ['学习日期无效', tables => { tables.dailyPlans[0].studyDate = '2026-02-30'; }],
    ['设置无效', tables => { tables.settings[0].desiredRetention = 1; }],
  ])('即使摘要匹配也拒绝：%s', async (_name, corrupt) => {
    await seedLearning(source, 'WordFlow');
    const { integrity, ...payload } = JSON.parse((await origin.exportBackup()).text) as Document;
    corrupt(payload.tables);
    const counts = Object.fromEntries(backupTableNames.map(name => [name, payload.tables[name].length]));
    const changed = { ...payload, counts };
    await expect(receiver.validateBackup(JSON.stringify({
      ...changed, integrity: { ...integrity, sha256: await backupDigest(changed) },
    }))).rejects.toMatchObject({ code: 'invalid-data' });
  });

  it('BK-1, BK-12, BK-13: restores historical v4/v3 backup including 8C-1 reset card history and supports subsequent learning', async () => {
    const { id } = await seedLearning(source, 'V4历史');
    await seedConsolidation(source, id);
    const { service: sp, view, operation } = await startSpelling(source, id, [wordId, 'word:v1:Beta']);
    await sp.submitSpellingAnswer({ ...operation, answer: 'Alpha', activeDurationMs: 500 }, 0);
    // Simulate 8C-1 reset: spellingCards cleared while preserving spellingReviews
    await source.spellingCards.delete(wordId);
    const before = await readStores(source);
    const v4Text = await legacyFile((await origin.exportBackup()).text, 4);
    const verified = await receiver.validateBackup(v4Text);
    expect(verified.preview).toMatchObject({ formatVersion: 4, databaseVersion: 3, includesConsolidation: true });
    await expect(receiver.restoreBackup(await receiver.prepareRestore(verified), true)).resolves.toEqual({ status: 'restored' });
    expect(await readStores(target)).toEqual(before);
    expect(await target.spellingCards.get(wordId)).toBeUndefined();
    expect((await target.spellingReviews.toArray()).length).toBeGreaterThanOrEqual(2);

    // Subsequent scoring works cleanly after v4 -> v5 restore
    const resumedSp = createSpellingSessionService(target, clock);
    const next = await resumedSp.resumeSpellingSession(view.session.id, 1);
    if (next.state !== 'ready') throw new Error('Expected restored active spelling session');
    await expect(resumedSp.submitSpellingAnswer({
      sessionId: next.session.id, operationId: next.current.operationId, answer: 'Beta', activeDurationMs: 250,
    }, 1)).resolves.toMatchObject({ review: { rating: 'Good' } });
    // Re-exporting uses v5/v4
    const reexported = await receiver.exportBackup();
    expect(JSON.parse(reexported.text)).toMatchObject({ formatVersion: 5, databaseVersion: 4 });
  });

  it('BK-2..6, BK-17: round-trips v5 backups containing scored/zero-score abandoned & completed spelling/consolidation sessions', async () => {
    const { id } = await seedLearning(source, 'V5混合');
    // Omitted vs explicit undefined custom field preserved (BK-17)
    const explicitWord = createWordId('Explicit');
    await source.customWords.add({
      id: explicitWord, word: 'Explicit', normalizedWord: 'explicit', translation: '显式',
      definition: undefined, phonetic: '', partOfSpeech: '',
    });

    // 1. Scored abandoned spelling session (BK-3)
    const s1 = await startSpelling(source, id, [wordId, 'word:v1:Beta']);
    await s1.service.submitSpellingAnswer({ ...s1.operation, answer: 'Alpha', activeDurationMs: 420 }, 0);
    const s1Row = (await source.learningSessions.get(s1.view.session.id))!;
    if (s1Row.mode !== 'spelling') throw new Error('expected spelling');
    const abandonedS1: LearningSession = {
      ...s1Row, status: 'abandoned', completedAt: null, abandonedAt: +at + 100, updatedAt: +at + 100,
      spelling: { request: s1Row.spelling!.request, hintsUsed: [] },
    };
    await source.learningSessions.put(abandonedS1);

    // 2. Zero-score abandoned spelling session (BK-5)
    const s2 = await startSpelling(source, id, [wordId, 'word:v1:Beta']);
    const s2Row = (await source.learningSessions.get(s2.view.session.id))!;
    if (s2Row.mode !== 'spelling') throw new Error('expected spelling');
    const abandonedS2: LearningSession = {
      ...s2Row, status: 'abandoned', completedAt: null, abandonedAt: +at + 200, updatedAt: +at + 200,
      spelling: { request: s2Row.spelling!.request, hintsUsed: [] },
    };
    await source.learningSessions.put(abandonedS2);

    // 3. Naturally completed spelling session alongside abandoned (BK-6)
    const s3 = await startSpelling(source, id, [wordId]);
    await s3.service.submitSpellingAnswer({ ...s3.operation, answer: 'Alpha', activeDurationMs: 300 }, 0);

    // 4. Scored abandoned consolidation session with Again & repeating (BK-4)
    const c1 = await seedConsolidation(source, id);
    const c1Row = (await source.consolidationSessions.get(c1.id))!;
    await source.consolidationSessions.put({
      ...c1Row, continuedWordId: null, completedAt: null, abandonedAt: +at + 300, updatedAt: +at + 300,
    });

    // 5. Zero-score abandoned consolidation session (BK-5)
    const c2View = await c1.service.startConsolidationSession({ wordbookId: id, studyDate: studyDateAt(at) }, 0, crypto.randomUUID());
    if (c2View?.state !== 'ready') throw new Error('expected consolidation ready');
    await source.consolidationSessions.put({
      ...c2View.session, continuedWordId: null, completedAt: null, abandonedAt: +at + 400, updatedAt: +at + 400,
    });

    const expected = await readStores(source);
    const file1 = await origin.exportBackup();
    const validated = await receiver.validateBackup(file1.text);
    expect(validated.preview).toMatchObject({ formatVersion: 5, databaseVersion: 4, includesConsolidation: true });
    await expect(receiver.restoreBackup(await receiver.prepareRestore(validated), true)).resolves.toEqual({ status: 'restored' });
    expect(await readStores(target)).toEqual(expected);
    const reexported = await receiver.exportBackup();
    expect((JSON.parse(reexported.text) as Document).tables).toEqual((JSON.parse(file1.text) as Document).tables);
    expect(Object.hasOwn((await target.customWords.get(explicitWord))!, 'definition')).toBe(true);
    expect(Object.hasOwn((await target.customWords.get(wordId))!, 'definition')).toBe(false);
  });

  it.each<[string, (payload: Omit<Document, 'integrity'>) => void]>([
    ['BK-7a: 拼写 completedAt 与 abandonedAt 共存', payload => {
      const s = payload.tables.learningSessions.find(row => row.mode === 'spelling')!;
      Object.assign(s, { status: 'abandoned', completedAt: s.updatedAt, abandonedAt: s.updatedAt });
    }],
    ['BK-7b: 巩固 completedAt 与 abandonedAt 共存', payload => {
      const c = payload.tables.consolidationSessions[0];
      Object.assign(c, { pending: [], repeating: [], completedAt: c.updatedAt, abandonedAt: c.updatedAt });
    }],
    ['BK-8a: active 拼写轮次携带 abandonedAt', payload => {
      const s = payload.tables.learningSessions.find(row => row.mode === 'spelling')!;
      Object.assign(s, { status: 'active', completedAt: null, abandonedAt: s.updatedAt });
    }],
    ['BK-8b: completed 拼写轮次携带 abandonedAt', payload => {
      const s = payload.tables.learningSessions.find(row => row.mode === 'spelling')!;
      Object.assign(s, { status: 'completed', position: s.queue.length, completedAt: s.updatedAt, abandonedAt: s.updatedAt });
    }],
    ['BK-9a: 拼写 abandoned 但缺少 abandonedAt', payload => {
      const s = payload.tables.learningSessions.find(row => row.mode === 'spelling')!;
      Object.assign(s, { status: 'abandoned', completedAt: null });
    }],
    ['BK-9b: 拼写 abandoned 但 abandonedAt !== updatedAt', payload => {
      const s = payload.tables.learningSessions.find(row => row.mode === 'spelling')!;
      Object.assign(s, { status: 'abandoned', completedAt: null, abandonedAt: s.updatedAt - 1 });
    }],
    ['BK-9c: 拼写 abandoned 但 position 已到队尾', payload => {
      const s = payload.tables.learningSessions.find(row => row.mode === 'spelling')!;
      Object.assign(s, { status: 'abandoned', completedAt: null, abandonedAt: s.updatedAt, position: s.queue.length });
    }],
    ['BK-9d: 拼写 abandoned 但残留 hintsUsed', payload => {
      const s = payload.tables.learningSessions.find(row => row.mode === 'spelling' && row.spelling)!;
      if (s.mode === 'spelling' && s.spelling) {
        Object.assign(s, { status: 'abandoned', completedAt: null, abandonedAt: s.updatedAt,
          spelling: { ...s.spelling, hintsUsed: ['length'] } });
      }
    }],
    ['BK-9e: 背诵轮次禁止 status=abandoned', payload => {
      const r = payload.tables.learningSessions.find(row => row.mode === 'recall')!;
      Object.assign(r, { status: 'abandoned', completedAt: null, abandonedAt: r.updatedAt });
    }],
    ['BK-9f: 巩固 abandoned 但 abandonedAt !== updatedAt', payload => {
      const c = payload.tables.consolidationSessions[0];
      Object.assign(c, { continuedWordId: null, completedAt: null, abandonedAt: c.updatedAt + 1 });
    }],
    ['BK-9g: 巩固 abandoned 但 pending 为空', payload => {
      const c = payload.tables.consolidationSessions[0];
      Object.assign(c, { pending: [], repeating: [], continuedWordId: null, completedAt: null, abandonedAt: c.updatedAt });
    }],
    ['BK-9h: 巩固 abandoned 但 continuedWordId 非空', payload => {
      const c = payload.tables.consolidationSessions[0];
      Object.assign(c, { continuedWordId: c.pending[0], lastWordId: c.pending[0], completedAt: null, abandonedAt: c.updatedAt });
    }],
    ['BK-9i: 巩固 abandonedAt 为非法非整数时间戳', payload => {
      const c = payload.tables.consolidationSessions[0];
      Object.assign(c, { continuedWordId: null, completedAt: null, abandonedAt: 123.45 });
    }],
    ['BK-9j (FIX-2a): 拼写 abandonedAt === updatedAt < startedAt', payload => {
      const s = payload.tables.learningSessions.find(row => row.mode === 'spelling')!;
      Object.assign(s, { status: 'abandoned', completedAt: null, startedAt: 1000, updatedAt: 999, abandonedAt: 999 });
    }],
    ['BK-9k (FIX-2a): 巩固 abandonedAt === updatedAt < startedAt', payload => {
      const c = payload.tables.consolidationSessions[0];
      Object.assign(c, { continuedWordId: null, completedAt: null, startedAt: 1000, updatedAt: 999, abandonedAt: 999 });
    }],
    ['BK-11a: 容器标为 v4/v3 却携带拼写 abandoned 字段', payload => {
      payload.formatVersion = 4;
      payload.databaseVersion = 3;
      const s = payload.tables.learningSessions.find(row => row.mode === 'spelling')!;
      Object.assign(s, { status: 'abandoned', completedAt: null, abandonedAt: s.updatedAt });
    }],
    ['BK-11b: 容器标为 v4/v3 却携带巩固 abandonedAt 字段', payload => {
      payload.formatVersion = 4;
      payload.databaseVersion = 3;
      const c = payload.tables.consolidationSessions[0];
      Object.assign(c, { continuedWordId: null, completedAt: null, abandonedAt: c.updatedAt });
    }],
  ])('v5 严格校验拒绝非法终态组合：%s', async (_name, corrupt) => {
    const { id } = await seedLearning(source, '反例校验');
    await seedConsolidation(source, id);
    await startSpelling(source, id, [wordId, 'word:v1:Beta']);
    const { integrity, ...payload } = JSON.parse((await origin.exportBackup()).text) as Document;
    corrupt(payload);
    payload.counts = Object.fromEntries(backupTableNames.map(name => [name, payload.tables[name].length])) as Document['counts'];
    const invalid = JSON.stringify({ ...payload, integrity: { ...integrity, sha256: await backupDigest(payload) } });
    await expect(receiver.validateBackup(invalid)).rejects.toMatchObject({ code: 'invalid-data' });
  });

  it('FIX-2b: accepts v5 backup when abandonedAt === updatedAt === startedAt for both spelling and consolidation', async () => {
    const { id } = await seedLearning(source, '同刻放弃');
    const c1 = await seedConsolidation(source, id);
    const s1 = await startSpelling(source, id, [wordId, 'word:v1:Beta']);

    const spRow = (await source.learningSessions.get(s1.view.session.id))!;
    if (spRow.mode !== 'spelling') throw new Error('expected spelling');
    const eqSp: LearningSession = {
      ...spRow,
      status: 'abandoned',
      completedAt: null,
      startedAt: 1000,
      updatedAt: 1000,
      abandonedAt: 1000,
      spelling: { request: spRow.spelling!.request, hintsUsed: [] },
    };
    await source.learningSessions.put(eqSp);

    const csRow = (await source.consolidationSessions.get(c1.id))!;
    await source.consolidationSessions.put({
      ...csRow,
      continuedWordId: null,
      completedAt: null,
      startedAt: 1000,
      updatedAt: 1000,
      abandonedAt: 1000,
    });

    const expected = await readStores(source);
    const exported = await origin.exportBackup();
    const validated = await receiver.validateBackup(exported.text);
    expect(validated.preview).toMatchObject({ formatVersion: 5, databaseVersion: 4 });
    await expect(receiver.restoreBackup(await receiver.prepareRestore(validated), true)).resolves.toEqual({ status: 'restored' });
    expect(await readStores(target)).toEqual(expected);
  });

  it('builds a migration path across independent version numbers and rejects missing or cyclic steps', () => {
    const v1 = { formatVersion: 1, databaseVersion: 1 };
    const nextFormat = { formatVersion: 2, databaseVersion: 1 };
    const nextDatabase = { formatVersion: 2, databaseVersion: 2 };
    const steps = [
      { from: v1, to: nextFormat, migrate: (data: unknown) => [data] },
      { from: nextFormat, to: nextDatabase, migrate: (data: unknown) => ({ data }) },
    ];
    const path = backupMigrationPath(v1, nextDatabase, steps);
    expect(path.reduce((data, step) => step.migrate(data), 'example' as unknown)).toEqual({ data: ['example'] });
    expect(backupMigrationPath(v1, v1)).toEqual([]);
    expect(() => backupMigrationPath(v1, nextDatabase, steps.slice(0, 1))).toThrow();
    expect(() => backupMigrationPath(v1, nextDatabase, [{ ...steps[0], to: v1 }, ...steps])).toThrow();
  });
});

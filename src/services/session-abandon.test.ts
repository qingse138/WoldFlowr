import { Dexie } from 'dexie';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { userStore, userTableNames, WordFlowDatabase, type UserTableName } from '../db/database';
import { hasAppWrites } from '../lib/app-writes';
import { createFsrsAdapter } from '../lib/fsrs';
import { studyDateAt } from '../lib/study-day';
import { createWordId } from '../lib/word-identity';
import type { LearningSession, WordId } from '../types';
import { createBackupService } from './backup';
import { createConsolidationService, type ConsolidationView } from './consolidation-sessions';
import { DataGenerationError, readDataGeneration } from './data-generation';
import { createExportService } from './export';
import { createRecallSessionService } from './recall-sessions';
import {
  createSessionAbandonService,
  SessionAbandonError,
  type AbandonSessionPreview,
} from './session-abandon';
import { createSpellingResetService } from './spelling-reset';
import {
  createSpellingRequestId,
  createSpellingSessionService,
  type SpellingSessionView,
} from './spelling-sessions';
import { createSpellingStatisticsService } from './spelling-stats';
import { readStatisticsSnapshot } from './statistics-data';
import { createWordImportService } from './word-import';
import { createWordLearningHistoryService } from './word-learning-history';
import { createWordbookService } from './wordbooks';

type DbSnapshot = {
  generation: number;
  tables: Record<UserTableName, unknown[]>;
};

async function snapshotAllTables(database: WordFlowDatabase): Promise<DbSnapshot> {
  const generation = await readDataGeneration(database);
  const entries = await Promise.all(
    userTableNames.map(async name => [name, await database.table(userStore(name)).toArray()] as const),
  );
  return {
    generation,
    tables: Object.fromEntries(entries) as Record<UserTableName, unknown[]>,
  };
}

function expectOnlySingleSessionRowChanged(
  before: DbSnapshot,
  after: DbSnapshot,
  targetTable: 'learningSessions' | 'consolidationSessions',
  sessionId: string,
  expectedRowCheck: (beforeRow: Record<string, unknown>, afterRow: Record<string, unknown>) => void,
) {
  expect(after.generation).toBe(before.generation);
  for (const name of userTableNames) {
    if (name !== targetTable) {
      expect(after.tables[name], `table ${name} must not change`).toEqual(before.tables[name]);
    } else {
      const beforeRows = before.tables[name] as Array<Record<string, unknown>>;
      const afterRows = after.tables[name] as Array<Record<string, unknown>>;
      expect(afterRows.length).toBe(beforeRows.length);
      for (const bRow of beforeRows) {
        const aRow = afterRows.find(r => r.id === bRow.id);
        expect(aRow).toBeDefined();
        if (bRow.id === sessionId) {
          expectedRowCheck(bRow, aRow!);
        } else {
          expect(aRow, `other session ${String(bRow.id)} must not change`).toEqual(bRow);
        }
      }
    }
  }
}

const alpha = createWordId('alpha');
const beta = createWordId('beta');
const gamma = createWordId('gamma');
const delta = createWordId('delta');

describe('session-abandon core service (CE-1..CE-37, 13-table isolation, Backup v5)', () => {
  let database: WordFlowDatabase;
  let time: Date;
  const clock = () => time;
  let books: ReturnType<typeof createWordbookService>;
  let importer: ReturnType<typeof createWordImportService>;
  let recall: ReturnType<typeof createRecallSessionService>;
  let spelling: ReturnType<typeof createSpellingSessionService>;
  let consolidation: ReturnType<typeof createConsolidationService>;
  let abandon: ReturnType<typeof createSessionAbandonService>;
  let reset: ReturnType<typeof createSpellingResetService>;
  let backup: ReturnType<typeof createBackupService>;
  let exporter: ReturnType<typeof createExportService>;
  let bookAId: string;
  let bookBId: string;

  async function learnRecall(wordbookId: string, wordIds: readonly WordId[]) {
    let view = await recall.startSelectedRecallSession(wordbookId, wordIds, 0);
    while (view?.state === 'ready') {
      await recall.rateRecall(
        { sessionId: view.session.id, operationId: view.current.operationId, rating: 'Easy', activeDurationMs: 100 },
        0,
      );
      view = await recall.getRecallSession(view.session.id, 0);
    }
  }

  async function startSpellingRound(
    wordbookId: string,
    wordIds: readonly WordId[],
    options: { requestId?: string; selection?: 'manual' | 'daily'; generation?: number } = {},
  ): Promise<Extract<SpellingSessionView, { state: 'ready' }>> {
    const gen = options.generation ?? 0;
    const reqId = options.requestId ?? createSpellingRequestId();
    const view = await spelling.startSpellingSession(
      options.selection === 'daily'
        ? {
            requestId: reqId,
            wordbookId,
            studyDate: studyDateAt(time),
            prompt: 'dictation',
            selection: 'daily',
          }
        : {
            requestId: reqId,
            wordbookId,
            studyDate: studyDateAt(time),
            prompt: 'dictation',
            selection: 'manual',
            wordIds,
          },
      gen,
    );
    if (view?.state !== 'ready') throw new Error(`Expected ready spelling view, got ${view?.state}`);
    return view;
  }

  async function startConsolidationRound(
    wordbookId: string,
    options: { requestId?: string; generation?: number } = {},
  ): Promise<Extract<ConsolidationView, { state: 'ready' }>> {
    const gen = options.generation ?? 0;
    const view = await consolidation.startConsolidationSession(
      { wordbookId, studyDate: studyDateAt(time), selection: 'all', order: 'wordbook' },
      gen,
      options.requestId,
    );
    if (view?.state !== 'ready') throw new Error(`Expected ready consolidation view, got ${view?.state}`);
    return view;
  }

  beforeEach(async () => {
    database = new WordFlowDatabase(`session-abandon-${crypto.randomUUID()}`);
    time = new Date('2026-12-25T10:00:00');
    books = createWordbookService(database);
    importer = createWordImportService(database);
    recall = createRecallSessionService(database, clock);
    spelling = createSpellingSessionService(database, clock);
    consolidation = createConsolidationService(database, clock);
    abandon = createSessionAbandonService(database, clock);
    reset = createSpellingResetService(database);
    backup = createBackupService(database, clock, '0.2.0');
    exporter = createExportService(database, clock, '0.2.0');

    bookAId = (await books.createWordbook('考研核心')).id;
    bookBId = (await books.createWordbook('高频词本')).id;
    await importer.importWords(bookAId, ['alpha', 'beta', 'gamma', 'delta']);
    await importer.importWords(bookBId, ['alpha', 'beta']);
    await books.setActiveWordbook(bookAId, 0);
  });

  afterEach(async () => {
    await database.delete();
  });

  it('distinguishes actual scoredCount from position, hides raw spelling answers, handles legacy sessions without spelling field, and is strictly zero-write on list/preview', async () => {
    // 1. Spelling session where position advances by skipping a removed member (position=2, scoredCount=1)
    const sView = await startSpellingRound(bookAId, [alpha, beta, gamma]);
    await spelling.submitSpellingAnswer(
      { sessionId: sView.session.id, operationId: sView.current.operationId, answer: 'WRONG-SECRET-INPUT', activeDurationMs: 1100 },
      0,
    );
    await books.removeWordbookWords(bookAId, [beta], 0);
    await spelling.leaveSpellingSession(sView.session.id, 0);

    // 2. Legacy pre-3A spelling session without spelling property
    const legacySession: LearningSession = {
      id: 'legacy-spelling-1',
      wordbookId: bookAId,
      studyDate: studyDateAt(time),
      scope: 'wordbook',
      mode: 'spelling',
      spellingMode: 'dictation',
      queue: [alpha, gamma],
      position: 0,
      status: 'active',
      completedAt: null,
      startedAt: +time,
      updatedAt: +time,
      activeDurationMs: 0,
    };
    await database.learningSessions.add(legacySession);

    const beforeRead = await snapshotAllTables(database);
    const list = await abandon.listUnfinishedSpellingSessions(0);
    const preview = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: sView.session.id, expectedGeneration: 0 });
    expect(await snapshotAllTables(database)).toEqual(beforeRead);

    // Must report actual scoredCount=1 rather than position=2!
    expect(preview).toMatchObject({
      kind: 'spelling',
      sessionId: sView.session.id,
      position: 2,
      queueLength: 3,
      scoredCount: 1,
      uniqueAnsweredCount: 1,
      remainingCount: 1,
    });
    expect(list.sessions).toHaveLength(2);
    expect(JSON.stringify(list)).not.toContain('WRONG-SECRET-INPUT');
    expect(JSON.stringify(preview)).not.toContain('WRONG-SECRET-INPUT');

    // Abandon legacy session preserves omitted `spelling` field & passes Backup v5
    const legacyPreview = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: legacySession.id, expectedGeneration: 0 });
    await abandon.abandonSpellingSession(
      { kind: 'spelling', sessionId: legacySession.id, confirmation: legacyPreview.confirmation, confirmed: true },
      0,
    );
    const savedLegacy = await database.learningSessions.get(legacySession.id);
    expect(savedLegacy).toMatchObject({ status: 'abandoned', completedAt: null, abandonedAt: +time });
    expect(Object.hasOwn(savedLegacy!, 'spelling')).toBe(false);
    await expect(backup.validateBackup((await backup.exportBackup()).text)).resolves.toBeDefined();
  });

  it('CE-1, CE-2, CE-3, CE-26: preview conflict on concurrent score/hint/same-ms update, completion rejection, and concurrent double-abandon', async () => {
    await learnRecall(bookAId, [alpha, beta, gamma]);

    // --- Spelling CE-1 & CE-26 (same-ms hint & same-ms score) ---
    const sView = await startSpellingRound(bookAId, [alpha, beta, gamma]);
    const p1 = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: sView.session.id, expectedGeneration: 0 });
    // Same-millisecond hint request invalidates preview (CE-26)
    await spelling.getSpellingHint({ sessionId: sView.session.id, operationId: sView.current.operationId }, 'length', 0);
    const beforeHintConflict = await snapshotAllTables(database);
    await expect(
      abandon.abandonSpellingSession({ kind: 'spelling', sessionId: sView.session.id, confirmation: p1.confirmation, confirmed: true }, 0),
    ).rejects.toMatchObject({ name: 'SessionAbandonError', code: 'preview-changed' });
    expect(await snapshotAllTables(database)).toEqual(beforeHintConflict);

    // Re-preview after hint, then same-ms score invalidates preview (CE-1 & CE-26)
    const p2 = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: sView.session.id, expectedGeneration: 0 });
    await spelling.submitSpellingAnswer({ sessionId: sView.session.id, operationId: sView.current.operationId, answer: 'alpha', activeDurationMs: 400 }, 0);
    const beforeScoreConflict = await snapshotAllTables(database);
    await expect(
      abandon.abandonSpellingSession({ kind: 'spelling', sessionId: sView.session.id, confirmation: p2.confirmation, confirmed: true }, 0),
    ).rejects.toMatchObject({ name: 'SessionAbandonError', code: 'preview-changed' });
    expect(await snapshotAllTables(database)).toEqual(beforeScoreConflict);

    // --- Spelling CE-2: other tab completes entire round -> already-completed ---
    const sComp = await startSpellingRound(bookAId, [alpha]);
    const pComp = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: sComp.session.id, expectedGeneration: 0 });
    await spelling.submitSpellingAnswer({ sessionId: sComp.session.id, operationId: sComp.current.operationId, answer: 'alpha' }, 0);
    const beforeComp = await snapshotAllTables(database);
    await expect(
      abandon.abandonSpellingSession({ kind: 'spelling', sessionId: sComp.session.id, confirmation: pComp.confirmation, confirmed: true }, 0),
    ).rejects.toMatchObject({ name: 'SessionAbandonError', code: 'already-completed' });
    await expect(abandon.previewAbandonSession({ kind: 'spelling', sessionId: sComp.session.id })).rejects.toMatchObject({
      code: 'already-completed',
    });
    expect(await snapshotAllTables(database)).toEqual(beforeComp);

    // --- Spelling CE-3: two tabs abandon simultaneously -> exactly 1 succeeds, 1 gets already-abandoned ---
    const p3 = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: sView.session.id, expectedGeneration: 0 });
    const beforeAbandon = await snapshotAllTables(database);
    time = new Date(+time + 5000);
    const expectedAbandonedAt = +time;
    const [rA, rB] = await Promise.allSettled([
      abandon.abandonSpellingSession({ kind: 'spelling', sessionId: sView.session.id, confirmation: p3.confirmation, confirmed: true }, 0),
      abandon.abandonSpellingSession({ kind: 'spelling', sessionId: sView.session.id, confirmation: p3.confirmation, confirmed: true }, 0),
    ]);
    const fulfilled = [rA, rB].filter(r => r.status === 'fulfilled');
    const rejected = [rA, rB].filter(r => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ name: 'SessionAbandonError', code: 'already-abandoned' });
    const afterAbandon = await snapshotAllTables(database);
    expectOnlySingleSessionRowChanged(beforeAbandon, afterAbandon, 'learningSessions', sView.session.id, (bRow, aRow) => {
      expect(aRow).toEqual({
        ...bRow,
        status: 'abandoned',
        completedAt: null,
        abandonedAt: expectedAbandonedAt,
        updatedAt: expectedAbandonedAt,
      });
    });

    // Repeat abandon later does not overwrite abandonedAt
    time = new Date(+time + 9000);
    await expect(
      abandon.abandonSpellingSession({ kind: 'spelling', sessionId: sView.session.id, confirmation: p3.confirmation, confirmed: true }, 0),
    ).rejects.toMatchObject({ code: 'already-abandoned' });
    expect(await snapshotAllTables(database)).toEqual(afterAbandon);

    // --- Consolidation CE-1, CE-2, CE-3 ---
    const cView = await startConsolidationRound(bookAId);
    const cp1 = await abandon.previewAbandonSession({ kind: 'consolidation', sessionId: cView.session.id, expectedGeneration: 0 });
    await consolidation.rateConsolidation({ sessionId: cView.session.id, operationId: cView.current.operationId, rating: 'Again', activeDurationMs: 300 }, 0);
    await expect(
      abandon.abandonConsolidationSession({ kind: 'consolidation', sessionId: cView.session.id, confirmation: cp1.confirmation, confirmed: true }, 0),
    ).rejects.toMatchObject({ code: 'preview-changed' });

    const cp2 = await abandon.previewAbandonSession({ kind: 'consolidation', sessionId: cView.session.id, expectedGeneration: 0 });
    const beforeConsAbandon = await snapshotAllTables(database);
    const [crA, crB] = await Promise.allSettled([
      abandon.abandonConsolidationSession({ kind: 'consolidation', sessionId: cView.session.id, confirmation: cp2.confirmation, confirmed: true }, 0),
      abandon.abandonConsolidationSession({ kind: 'consolidation', sessionId: cView.session.id, confirmation: cp2.confirmation, confirmed: true }, 0),
    ]);
    expect([crA, crB].filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(([crA, crB].find(r => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({
      code: 'already-abandoned',
    });
    const afterConsAbandon = await snapshotAllTables(database);
    expectOnlySingleSessionRowChanged(beforeConsAbandon, afterConsAbandon, 'consolidationSessions', cView.session.id, (bRow, aRow) => {
      expect(aRow).toEqual({
        ...bRow,
        continuedWordId: null,
        completedAt: null,
        abandonedAt: +time,
        updatedAt: +time,
      });
    });

    // Consolidation CE-2: naturally completed round rejected
    const cComp = await startConsolidationRound(bookAId);
    const cpComp = await abandon.previewAbandonSession({ kind: 'consolidation', sessionId: cComp.session.id, expectedGeneration: 0 });
    let cur: ConsolidationView = cComp;
    while (cur.state === 'ready') {
      await consolidation.rateConsolidation({ sessionId: cur.session.id, operationId: cur.current.operationId, rating: 'Easy' }, 0);
      cur = await consolidation.getConsolidationSession(cur.session.id);
    }
    await expect(
      abandon.abandonConsolidationSession({ kind: 'consolidation', sessionId: cComp.session.id, confirmation: cpComp.confirmation, confirmed: true }, 0),
    ).rejects.toMatchObject({ code: 'already-completed' });
  });

  it('CE-4: both deterministic commit orders between abandon and concurrent scoring (spelling & consolidation)', async () => {
    await learnRecall(bookAId, [alpha, beta]);
    const otherTab = new WordFlowDatabase(database.name);
    await otherTab.open();
    const otherAbandon = createSessionAbandonService(otherTab, clock);
    const otherSpelling = createSpellingSessionService(otherTab, clock);
    const otherCons = createConsolidationService(otherTab, clock);

    try {
      // --- Spelling Order 1: Abandon commits first while Score is concurrently queued behind learningSessions lock ---
      const s1 = await startSpellingRound(bookAId, [alpha, beta]);
      const p1 = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: s1.session.id });
      let s1Score: Promise<unknown> | undefined;
      const enqueueScore = () => {
        s1Score = Dexie.ignoreTransaction(() =>
          otherSpelling.submitSpellingAnswer(
            { sessionId: s1.session.id, operationId: s1.current.operationId, answer: 'alpha', activeDurationMs: 500 },
            0,
          ),
        );
      };
      database.learningSessions.hook('updating', enqueueScore);
      try {
        await expect(
          abandon.abandonSpellingSession(
            { kind: 'spelling', sessionId: s1.session.id, confirmation: p1.confirmation, confirmed: true },
            0,
          ),
        ).resolves.toMatchObject({ kind: 'spelling', sessionId: s1.session.id });
        expect(s1Score).toBeDefined();
        await expect(s1Score).rejects.toMatchObject({ code: 'stale-operation' });
        expect(await database.spellingReviews.where('sessionId').equals(s1.session.id).count()).toBe(0);
        expect(await database.spellingCards.get(alpha)).toBeUndefined();
      } finally {
        database.learningSessions.hook('updating').unsubscribe(enqueueScore);
      }

      // --- Spelling Order 2: Score commits first while Abandon is concurrently queued behind learningSessions lock ---
      const s2 = await startSpellingRound(bookAId, [alpha, beta]);
      const p2 = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: s2.session.id });
      let s2Abandon: Promise<unknown> | undefined;
      const enqueueAbandon = () => {
        s2Abandon = Dexie.ignoreTransaction(() =>
          otherAbandon.abandonSpellingSession(
            { kind: 'spelling', sessionId: s2.session.id, confirmation: p2.confirmation, confirmed: true },
            0,
          ),
        );
      };
      database.spellingReviews.hook('creating', enqueueAbandon);
      try {
        await expect(
          spelling.submitSpellingAnswer(
            { sessionId: s2.session.id, operationId: s2.current.operationId, answer: 'alpha', activeDurationMs: 600 },
            0,
          ),
        ).resolves.toMatchObject({ review: { rating: 'Good' } });
        expect(s2Abandon).toBeDefined();
        await expect(s2Abandon).rejects.toMatchObject({ code: 'preview-changed' });
        expect((await database.learningSessions.get(s2.session.id))?.status).toBe('active');
        expect(await database.spellingReviews.where('sessionId').equals(s2.session.id).count()).toBe(1);
      } finally {
        database.spellingReviews.hook('creating').unsubscribe(enqueueAbandon);
      }

      // --- Consolidation Order 1: Abandon commits first while Rate is concurrently queued ---
      const c1 = await startConsolidationRound(bookAId);
      const cp1 = await abandon.previewAbandonSession({ kind: 'consolidation', sessionId: c1.session.id });
      let c1Rate: Promise<unknown> | undefined;
      const enqueueConsRate = () => {
        c1Rate = Dexie.ignoreTransaction(() =>
          otherCons.rateConsolidation(
            { sessionId: c1.session.id, operationId: c1.current.operationId, rating: 'Good', activeDurationMs: 250 },
            0,
          ),
        );
      };
      database.consolidationSessions.hook('updating', enqueueConsRate);
      try {
        await expect(
          abandon.abandonConsolidationSession(
            { kind: 'consolidation', sessionId: c1.session.id, confirmation: cp1.confirmation, confirmed: true },
            0,
          ),
        ).resolves.toMatchObject({ kind: 'consolidation', sessionId: c1.session.id });
        expect(c1Rate).toBeDefined();
        await expect(c1Rate).rejects.toMatchObject({ code: 'stale-operation' });
        expect(await database.consolidationRatings.where('sessionId').equals(c1.session.id).count()).toBe(0);
      } finally {
        database.consolidationSessions.hook('updating').unsubscribe(enqueueConsRate);
      }

      // --- Consolidation Order 2: Rate commits first while Abandon is concurrently queued ---
      const c2 = await startConsolidationRound(bookAId);
      const cp2 = await abandon.previewAbandonSession({ kind: 'consolidation', sessionId: c2.session.id });
      let c2Abandon: Promise<unknown> | undefined;
      const enqueueConsAbandon = () => {
        c2Abandon = Dexie.ignoreTransaction(() =>
          otherAbandon.abandonConsolidationSession(
            { kind: 'consolidation', sessionId: c2.session.id, confirmation: cp2.confirmation, confirmed: true },
            0,
          ),
        );
      };
      database.consolidationRatings.hook('creating', enqueueConsAbandon);
      try {
        await expect(
          consolidation.rateConsolidation(
            { sessionId: c2.session.id, operationId: c2.current.operationId, rating: 'Again', activeDurationMs: 250 },
            0,
          ),
        ).resolves.toMatchObject({ rating: 'Again' });
        expect(c2Abandon).toBeDefined();
        await expect(c2Abandon).rejects.toMatchObject({ code: 'preview-changed' });
        expect((await database.consolidationSessions.get(c2.session.id))?.abandonedAt).toBeUndefined();
      } finally {
        database.consolidationRatings.hook('creating').unsubscribe(enqueueConsAbandon);
      }
    } finally {
      otherTab.close();
    }
  });

  it('CE-5, CE-6, CE-7, CE-18, CE-22, CE-34, CE-35, CE-36: post-abandon rejections, requestId idempotency, new session creation, operationId replay, hints & awaiting-continuation', async () => {
    await learnRecall(bookAId, [alpha]);

    // Spelling: score op0, take hint on op1, then abandon (also tests CE-34 zero-score hints below)
    const reqId = createSpellingRequestId();
    const s0 = await startSpellingRound(bookAId, [alpha, beta], { requestId: reqId });
    const op0Input = { sessionId: s0.session.id, operationId: s0.current.operationId, answer: 'alpha', activeDurationMs: 500 };
    const scored0 = await spelling.submitSpellingAnswer(op0Input, 0);
    const s1 = await spelling.getSpellingSession(s0.session.id);
    if (s1.state !== 'ready') throw new Error('expected op1 ready');
    await spelling.getSpellingHint({ sessionId: s0.session.id, operationId: s1.current.operationId }, 'first-letter', 0);

    const spPreview = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: s0.session.id });
    expect(spPreview.kind === 'spelling' && spPreview.hintsUsedCount).toBe(1);
    await abandon.abandonSpellingSession({ kind: 'spelling', sessionId: s0.session.id, confirmation: spPreview.confirmation, confirmed: true }, 0);

    const frozen = await snapshotAllTables(database);
    // Hints cleared on abandon
    expect(await database.learningSessions.get(s0.session.id)).toMatchObject({
      status: 'abandoned',
      spelling: { hintsUsed: [] },
    });
    // Not listed in resumable or unfinished
    expect((await spelling.listResumableSpellingSessions()).sessions).toEqual([]);
    expect((await abandon.listUnfinishedSpellingSessions(0)).sessions).toEqual([]);
    // CE-5: unscored op1 submit & hint rejected; leave/resume zero-write
    await expect(spelling.submitSpellingAnswer({ sessionId: s0.session.id, operationId: s1.current.operationId, answer: 'beta' }, 0))
      .rejects.toMatchObject({ code: 'stale-operation' });
    await expect(spelling.getSpellingHint({ sessionId: s0.session.id, operationId: s1.current.operationId }, 'length', 0))
      .rejects.toMatchObject({ code: 'stale-operation' });
    await expect(spelling.leaveSpellingSession(s0.session.id, 0)).resolves.toMatchObject({ state: 'abandoned', current: null });
    await expect(spelling.resumeSpellingSession(s0.session.id, 0)).resolves.toMatchObject({ state: 'abandoned', current: null });
    // CE-22: already-scored op0 matching replay is idempotent with ZERO writes
    const replayed0 = await spelling.submitSpellingAnswer({ ...op0Input, answer: '  ALPHA  ', activeDurationMs: 9999 }, 0);
    expect(replayed0.review).toEqual(scored0.review);
    // CE-36: already-scored op0 with mismatched answer rejects stale-operation
    await expect(spelling.submitSpellingAnswer({ ...op0Input, answer: 'wrong' }, 0))
      .rejects.toMatchObject({ code: 'stale-operation' });
    // CE-6: old requestId same params returns abandoned (zero recreate); different params rejects request-conflict
    await expect(spelling.startSpellingSession({
      requestId: reqId, wordbookId: bookAId, studyDate: studyDateAt(time),
      prompt: 'dictation', selection: 'manual', wordIds: [alpha, beta],
    }, 0)).resolves.toMatchObject({ state: 'abandoned', current: null });
    await expect(spelling.startSpellingSession({
      requestId: reqId, wordbookId: bookAId, studyDate: studyDateAt(time),
      prompt: 'translation', selection: 'manual', wordIds: [alpha, beta],
    }, 0)).rejects.toMatchObject({ code: 'request-conflict' });
    expect(await snapshotAllTables(database)).toEqual(frozen);

    // CE-7: brand-new requestId with identical parameters creates independent active session
    const fresh = await startSpellingRound(bookAId, [alpha, beta]);
    expect(fresh.session.id).not.toBe(s0.session.id);
    expect(fresh.state).toBe('ready');

    // CE-34: zero-score spelling round with hints requested, then abandoned
    await spelling.getSpellingHint({ sessionId: fresh.session.id, operationId: fresh.current.operationId }, 'length', 0);
    const zeroHintPreview = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: fresh.session.id });
    expect(zeroHintPreview.scoredCount).toBe(0);
    await abandon.abandonSpellingSession({ kind: 'spelling', sessionId: fresh.session.id, confirmation: zeroHintPreview.confirmation, confirmed: true }, 0);
    expect(await database.learningSessions.get(fresh.session.id)).toMatchObject({
      status: 'abandoned', position: 0, spelling: { hintsUsed: [] },
    });

    // CE-18 & CE-35: consolidation in awaiting-continuation with Again repeating
    const cReqId = crypto.randomUUID();
    const c0 = await startConsolidationRound(bookAId, { requestId: cReqId });
    const cOp0 = { sessionId: c0.session.id, operationId: c0.current.operationId, rating: 'Again' as const, activeDurationMs: 333 };
    const rated0 = await consolidation.rateConsolidation(cOp0, 0);
    const waiting = await consolidation.getConsolidationSession(c0.session.id);
    if (waiting.state !== 'awaiting-continuation') throw new Error('expected awaiting-continuation');

    const cp = await abandon.previewAbandonSession({ kind: 'consolidation', sessionId: c0.session.id });
    expect(cp).toMatchObject({
      kind: 'consolidation',
      scoredCount: 1,
      repeatingCount: 1,
      awaitingContinuation: true,
      availabilityState: 'awaiting-continuation',
    });
    await abandon.abandonConsolidationSession({ kind: 'consolidation', sessionId: c0.session.id, confirmation: cp.confirmation, confirmed: true }, 0);

    const cFrozen = await snapshotAllTables(database);
    expect((await consolidation.listResumableConsolidationSessions())).toEqual([]);
    expect((await abandon.listUnfinishedConsolidationSessions(0)).sessions).toEqual([]);
    // CE-18: getConsolidationRoundReview no longer marks abandoned word as inPending/isRepeating/isCurrent
    const cReview = await consolidation.getConsolidationRoundReview(c0.session.id, 0);
    expect(cReview.words[0]).toMatchObject({
      wordId: alpha, ratingCount: 1, latestRating: 'Again', inPending: false, isRepeating: false, isCurrent: false,
    });
    // CE-35 & CE-5: continuation & new round rejected
    await expect(consolidation.resumeConsolidationSession(c0.session.id, 0, waiting.continuationOperationId))
      .rejects.toMatchObject({ code: 'stale-operation' });
    await expect(consolidation.startNewConsolidationRound(c0.session.id, 0))
      .rejects.toMatchObject({ code: 'round-abandoned' });
    await expect(consolidation.resumeConsolidationSession(c0.session.id, 0))
      .resolves.toMatchObject({ state: 'abandoned', current: null });
    // CE-22 & CE-36: old scored consolidation op0 idempotent replay vs mismatched rating conflict
    await expect(consolidation.rateConsolidation(cOp0, 0)).resolves.toEqual(rated0);
    await expect(consolidation.rateConsolidation({ ...cOp0, rating: 'Good' }, 0))
      .rejects.toMatchObject({ code: 'stale-operation' });
    // CE-6: old consolidation requestId returns abandoned without recreating
    await expect(consolidation.startConsolidationSession(
      { wordbookId: bookAId, studyDate: studyDateAt(time), selection: 'all', order: 'wordbook' },
      0,
      cReqId,
    )).resolves.toMatchObject({ state: 'abandoned', current: null });
    expect(await snapshotAllTables(database)).toEqual(cFrozen);
  });

  it('CE-8, CE-9, CE-31: backup restore interleaving, generation-unavailable, and same-sessionId across generations', async () => {
    const s = await startSpellingRound(bookAId, [alpha, beta]);
    const preview = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: s.session.id, expectedGeneration: 0 });
    const exported = await backup.exportBackup();
    const prep1 = await backup.prepareRestore(await backup.validateBackup(exported.text));

    // Order 1: Restore commits first (generation becomes 1 with the SAME sessionId! CE-31)
    await expect(backup.restoreBackup(prep1, true)).resolves.toEqual({ status: 'restored' });
    expect(await readDataGeneration(database)).toBe(1);
    const snapGen1 = await snapshotAllTables(database);
    // Old generation 0 abandon MUST fail generation-changed (even though sessionId matches!)
    await expect(
      abandon.abandonSpellingSession({ kind: 'spelling', sessionId: s.session.id, confirmation: preview.confirmation, confirmed: true }, 0),
    ).rejects.toMatchObject({ name: 'DataGenerationError', code: 'generation-changed' });
    expect(await snapshotAllTables(database)).toEqual(snapGen1);

    // Order 2: Abandon commits first at generation 1 -> restore prepared at generation 1 gets confirmation-expired
    const prep2 = await backup.prepareRestore(await backup.validateBackup(exported.text), 1);
    const previewGen1 = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: s.session.id, expectedGeneration: 1 });
    await abandon.abandonSpellingSession({ kind: 'spelling', sessionId: s.session.id, confirmation: previewGen1.confirmation, confirmed: true }, 1);
    const restoreRes = await backup.restoreBackup(prep2, true);
    expect(restoreRes.status).toBe('confirmation-expired');
    expect((await database.learningSessions.get(s.session.id))?.status).toBe('abandoned');

    // CE-9: generation-unavailable when runtimeState4 is missing
    await database.runtimeState.delete('generation');
    await expect(abandon.listUnfinishedSpellingSessions()).rejects.toMatchObject({
      name: 'DataGenerationError',
      code: 'generation-unavailable',
    });
    await expect(abandon.previewAbandonSession({ kind: 'spelling', sessionId: s.session.id })).rejects.toMatchObject({
      name: 'DataGenerationError',
      code: 'generation-unavailable',
    });
    await expect(
      abandon.abandonSpellingSession({ kind: 'spelling', sessionId: s.session.id, confirmation: previewGen1.confirmation, confirmed: true }, 1),
    ).rejects.toMatchObject({
      name: 'DataGenerationError',
      code: 'generation-unavailable',
    });
    // Restore generation row so afterEach/snapshots remain clean
    await database.runtimeState.put({ id: 'generation', value: 1 });
  });

  it('CE-10, CE-11, CE-15, CE-25, CE-32: multi-session 8C-1 blocking, concurrent reset/abandon, member remove/re-add, and sequential unblock', async () => {
    // Establish a spelling card for alpha
    const seed = await startSpellingRound(bookAId, [alpha]);
    await spelling.submitSpellingAnswer({ sessionId: seed.session.id, operationId: seed.current.operationId, answer: 'alpha', activeDurationMs: 500 }, 0);

    // Three active spelling sessions referencing alpha across Book A and Book B
    const s1 = await startSpellingRound(bookAId, [alpha, beta]);
    const s2 = await startSpellingRound(bookAId, [beta, alpha]);
    await books.setActiveWordbook(bookBId, 0);
    const s3 = await startSpellingRound(bookBId, [alpha, beta]);

    // CE-11: remove alpha from bookA; s1 & s2 still block reset
    await books.removeWordbookWords(bookAId, [alpha], 0);
    const pBlocked3 = await reset.previewSpellingReset({ source: { kind: 'word' }, wordIds: [alpha] });
    expect(pBlocked3.canReset).toBe(false);
    expect(pBlocked3.blockingActiveSessions).toHaveLength(3);

    // CE-10 Order 1: reset runs while active -> active-session-conflict
    await expect(reset.resetSpellingState({
      source: { kind: 'word' }, wordIds: [alpha], confirmation: pBlocked3.confirmation, confirmed: true,
    }, 0)).rejects.toMatchObject({ code: 'active-session-conflict' });

    // Abandon s1 -> s2 & s3 still block (CE-15, CE-32)
    const pS1 = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: s1.session.id });
    await abandon.abandonSpellingSession({ kind: 'spelling', sessionId: s1.session.id, confirmation: pS1.confirmation, confirmed: true }, 0);
    expect((await reset.previewSpellingReset({ source: { kind: 'word' }, wordIds: [alpha] })).blockingActiveSessions).toHaveLength(2);

    // CE-11: re-add alpha to bookA -> s1 stays permanently abandoned & rejected
    await books.addWordbookWords(bookAId, [alpha], 0);
    await books.setActiveWordbook(bookAId, 0);
    await expect(spelling.submitSpellingAnswer({ sessionId: s1.session.id, operationId: s1.current.operationId, answer: 'alpha' }, 0))
      .rejects.toMatchObject({ code: 'stale-operation' });

    // Abandon s2 -> s3 (in non-active bookB!) still blocks
    const pS2 = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: s2.session.id });
    await abandon.abandonSpellingSession({ kind: 'spelling', sessionId: s2.session.id, confirmation: pS2.confirmation, confirmed: true }, 0);
    const pOnlyS3 = await reset.previewSpellingReset({ source: { kind: 'word' }, wordIds: [alpha] });
    expect(pOnlyS3.blockingActiveSessions.map(x => x.sessionId)).toEqual([s3.session.id]);

    // Abandon s3 (non-active bookB) without switching activeWordbookId!
    const pS3 = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: s3.session.id });
    await abandon.abandonSpellingSession({ kind: 'spelling', sessionId: s3.session.id, confirmation: pS3.confirmation, confirmed: true }, 0);
    expect((await books.getActiveWordbook())?.id).toBe(bookAId);

    // CE-10 Order 2: old blocked confirmation from pOnlyS3 still rejected with preview-changed
    await expect(reset.resetSpellingState({
      source: { kind: 'word' }, wordIds: [alpha], confirmation: pOnlyS3.confirmation, confirmed: true,
    }, 0)).rejects.toMatchObject({ code: 'preview-changed' });

    // CE-25: fresh reset preview now unblocked and succeeds
    const pClear = await reset.previewSpellingReset({ source: { kind: 'word' }, wordIds: [alpha] });
    expect(pClear.canReset).toBe(true);
    expect(pClear.blockingActiveSessions).toEqual([]);
    await expect(reset.resetSpellingState({
      source: { kind: 'word' }, wordIds: [alpha], confirmation: pClear.confirmation, confirmed: true,
    }, 0)).resolves.toMatchObject({ resetCount: 1, resetWordIds: [alpha] });
  });

  it('CE-12, CE-13, CE-14, CE-17, CE-37: cross-day, non-active book, deleted book, quota-exhausted, and stats invariance', async () => {
    await learnRecall(bookAId, [alpha, beta]);
    await spelling.updateDailySpellingPlan(2, studyDateAt(time), 0);

    // Daily spelling round in bookA (2 words): score 1 word, then lower target to 1 so quota is exhausted (remaining=0)
    const dailyRound = await startSpellingRound(bookAId, [alpha, beta], { selection: 'daily' });
    await spelling.submitSpellingAnswer({ sessionId: dailyRound.session.id, operationId: dailyRound.current.operationId, answer: 'alpha', activeDurationMs: 700 }, 0);
    await spelling.updateDailySpellingPlan(1, studyDateAt(time), 0);
    // While still on bookA, verify availabilityState reports quota-reached!
    const quotaPreview = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: dailyRound.session.id });
    expect(quotaPreview).toMatchObject({
      kind: 'spelling', availabilityState: 'quota-reached', scoredCount: 1, remainingCount: 1,
    });
    // Start a consolidation round in bookA with 1 rating
    const consRound = await startConsolidationRound(bookAId);
    await consolidation.rateConsolidation({ sessionId: consRound.session.id, operationId: consRound.current.operationId, rating: 'Good', activeDurationMs: 450 }, 0);
    // Start a zero-score round in bookB then delete bookB (CE-14)
    await books.setActiveWordbook(bookBId, 0);
    const deletedBookRound = await startSpellingRound(bookBId, [alpha, beta]);
    await books.deleteWordbook(bookBId, 0);
    // Switch active book to a brand-new bookC so bookA rounds become non-active (CE-13)
    const bookC = await books.createWordbook('新学习本');
    await books.setActiveWordbook(bookC.id, 0);

    // List unfinished surfaces BOTH non-active bookA AND deleted bookB!
    const spList = await abandon.listUnfinishedSpellingSessions(0);
    expect(spList.sessions.map(x => x.sessionId).sort()).toEqual([dailyRound.session.id, deletedBookRound.session.id].sort());
    expect(spList.sessions.find(x => x.sessionId === deletedBookRound.session.id)).toMatchObject({
      wordbookExists: false, wordbookName: null, availabilityState: 'book-deleted', canResumeDirectly: false,
    });
    expect(spList.sessions.find(x => x.sessionId === dailyRound.session.id)).toMatchObject({
      wordbookExists: true, isActiveWordbook: false, availabilityState: 'book-changed',
    });

    // Preview before crossing study day -> advance clock 2 days (CE-12 & CE-37) -> confirm still succeeds!
    const pDaily = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: dailyRound.session.id });
    const pCons = await abandon.previewAbandonSession({ kind: 'consolidation', sessionId: consRound.session.id });
    const pDel = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: deletedBookRound.session.id });

    time = new Date('2026-12-27T11:00:00');
    const statsBefore = await readStatisticsSnapshot(database, '7d', clock);
    const spStatsBefore = await createSpellingStatisticsService(database).getSpellingStatistics();

    await abandon.abandonSpellingSession({ kind: 'spelling', sessionId: dailyRound.session.id, confirmation: pDaily.confirmation, confirmed: true }, 0);
    await abandon.abandonConsolidationSession({ kind: 'consolidation', sessionId: consRound.session.id, confirmation: pCons.confirmation, confirmed: true }, 0);
    await abandon.abandonSpellingSession({ kind: 'spelling', sessionId: deletedBookRound.session.id, confirmation: pDel.confirmation, confirmed: true }, 0);

    // Active wordbook untouched (CE-13)
    expect((await books.getActiveWordbook())?.id).toBe(bookC.id);
    // Statistics completely invariant (CE-37)
    const statsAfter = await readStatisticsSnapshot(database, '7d', clock);
    const spStatsAfter = await createSpellingStatisticsService(database).getSpellingStatistics();
    expect(statsAfter).toEqual(statsBefore);
    expect(spStatsAfter).toEqual(spStatsBefore);
  });

  it('CE-16, CE-27, CE-28, CE-29, CE-30: rollback on last-step write failure, target-identity change conflict, wrong kind, and forged/cross-session confirmation', async () => {
    await learnRecall(bookAId, [alpha, beta, gamma]);
    const s1 = await startSpellingRound(bookAId, [alpha, beta]);
    const s2 = await startSpellingRound(bookAId, [alpha, gamma]);
    const c1 = await startConsolidationRound(bookAId);
    const r1 = await recall.startSelectedRecallSession(bookAId, [alpha], 0);
    if (!r1) throw new Error('expected recall');

    const pS1 = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: s1.session.id });
    const pS2 = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: s2.session.id });
    const pC1 = await abandon.previewAbandonSession({ kind: 'consolidation', sessionId: c1.session.id });
    const before = await snapshotAllTables(database);

    // Invalid generation params -> invalid-input (NEVER generation-changed)
    for (const badGen of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '0', null, undefined]) {
      await expect(
        abandon.abandonSpellingSession(
          { kind: 'spelling', sessionId: s1.session.id, confirmation: pS1.confirmation, confirmed: true },
          badGen as never,
        ),
      ).rejects.toMatchObject({ name: 'SessionAbandonError', code: 'invalid-input' });
    }

    // CE-28: wrong kind with valid sessionId (spelling/consolidation/recall cross-combinations)
    await expect(abandon.previewAbandonSession({ kind: 'consolidation', sessionId: s1.session.id }))
      .rejects.toMatchObject({ code: 'session-not-found' });
    await expect(abandon.previewAbandonSession({ kind: 'spelling', sessionId: c1.session.id }))
      .rejects.toMatchObject({ code: 'session-not-found' });
    await expect(abandon.previewAbandonSession({ kind: 'spelling', sessionId: r1.session.id }))
      .rejects.toMatchObject({ code: 'session-not-found' });
    await expect(abandon.abandonSpellingSession({ kind: 'consolidation', sessionId: s1.session.id, confirmation: pS1.confirmation, confirmed: true }, 0))
      .rejects.toMatchObject({ code: 'invalid-input' });
    await expect(abandon.abandonConsolidationSession({ kind: 'spelling', sessionId: c1.session.id, confirmation: pC1.confirmation, confirmed: true }, 0))
      .rejects.toMatchObject({ code: 'invalid-input' });
    await expect(abandon.abandonSpellingSession({ kind: 'spelling', sessionId: r1.session.id, confirmation: pS1.confirmation, confirmed: true }, 0))
      .rejects.toMatchObject({ code: 'session-not-found' });

    // CE-29: blank, missing confirmed, forged, and cross-session confirmation
    await expect(abandon.abandonSpellingSession({ kind: 'spelling', sessionId: s1.session.id, confirmation: '   ', confirmed: true }, 0))
      .rejects.toMatchObject({ code: 'confirmation-required' });
    await expect(abandon.abandonSpellingSession({ kind: 'spelling', sessionId: s1.session.id, confirmation: pS1.confirmation, confirmed: false as never }, 0))
      .rejects.toMatchObject({ code: 'confirmation-required' });
    await expect(abandon.abandonSpellingSession({ kind: 'spelling', sessionId: s1.session.id, confirmation: 'forged-token', confirmed: true }, 0))
      .rejects.toMatchObject({ code: 'preview-changed' });
    await expect(abandon.abandonSpellingSession({ kind: 'spelling', sessionId: s1.session.id, confirmation: pS2.confirmation, confirmed: true }, 0))
      .rejects.toMatchObject({ code: 'preview-changed' });
    expect(await snapshotAllTables(database)).toEqual(before);

    // CE-27: same queue/snapshot length, position, updatedAt, but ordered target identity mutated!
    const savedS1 = (await database.learningSessions.get(s1.session.id))!;
    if (savedS1.mode !== 'spelling') throw new Error('expected spelling');
    await database.learningSessions.put({ ...savedS1, queue: [beta, alpha] });
    await expect(abandon.abandonSpellingSession({ kind: 'spelling', sessionId: s1.session.id, confirmation: pS1.confirmation, confirmed: true }, 0))
      .rejects.toMatchObject({ code: 'preview-changed' });
    await database.learningSessions.put(savedS1);

    const savedC1 = (await database.consolidationSessions.get(c1.session.id))!;
    await database.consolidationSessions.put({
      ...savedC1,
      pending: [...savedC1.pending].reverse(),
    });
    await expect(abandon.abandonConsolidationSession({ kind: 'consolidation', sessionId: c1.session.id, confirmation: pC1.confirmation, confirmed: true }, 0))
      .rejects.toMatchObject({ code: 'preview-changed' });
    await database.consolidationSessions.put(savedC1);

    // CE-16 & CE-30: last-step write failure rolls back atomically & releases trackAppWrite
    const failPut = () => { throw new Error('injected last-step put failure'); };
    database.learningSessions.hook('updating', failPut);
    try {
      const pending = abandon.abandonSpellingSession(
        { kind: 'spelling', sessionId: s1.session.id, confirmation: pS1.confirmation, confirmed: true },
        0,
      );
      expect(hasAppWrites()).toBe(true);
      await expect(pending).rejects.toThrow('injected last-step put failure');
      expect(hasAppWrites()).toBe(false);
      expect(await snapshotAllTables(database)).toEqual(before);
    } finally {
      database.learningSessions.hook('updating').unsubscribe(failPut);
    }

    database.consolidationSessions.hook('updating', failPut);
    try {
      const pending = abandon.abandonConsolidationSession(
        { kind: 'consolidation', sessionId: c1.session.id, confirmation: pC1.confirmation, confirmed: true },
        0,
      );
      expect(hasAppWrites()).toBe(true);
      await expect(pending).rejects.toThrow('injected last-step put failure');
      expect(hasAppWrites()).toBe(false);
      expect(await snapshotAllTables(database)).toEqual(before);
    } finally {
      database.consolidationSessions.hook('updating').unsubscribe(failPut);
    }
  });

  it('CE-23, CE-24, CE-33, BK-16: v5 restore preserves abandoned rounds, history, round review, independent export, and blocks old scoring & requestId replay', async () => {
    await learnRecall(bookAId, [alpha, beta]);
    const spReq = createSpellingRequestId();
    const s = await startSpellingRound(bookAId, [alpha, beta], { requestId: spReq });
    await spelling.submitSpellingAnswer({ sessionId: s.session.id, operationId: s.current.operationId, answer: 'wrong', activeDurationMs: 800 }, 0);
    const sNext = await spelling.getSpellingSession(s.session.id);
    if (sNext.state !== 'ready') throw new Error('expected op1');

    const cReq = crypto.randomUUID();
    const c = await startConsolidationRound(bookAId, { requestId: cReq });
    await consolidation.rateConsolidation({ sessionId: c.session.id, operationId: c.current.operationId, rating: 'Again', activeDurationMs: 550 }, 0);
    const cNext = await consolidation.getConsolidationSession(c.session.id);
    if (cNext.state !== 'ready') throw new Error('expected next cons');

    const pS = await abandon.previewAbandonSession({ kind: 'spelling', sessionId: s.session.id });
    const pC = await abandon.previewAbandonSession({ kind: 'consolidation', sessionId: c.session.id });
    await abandon.abandonSpellingSession({ kind: 'spelling', sessionId: s.session.id, confirmation: pS.confirmation, confirmed: true }, 0);
    await abandon.abandonConsolidationSession({ kind: 'consolidation', sessionId: c.session.id, confirmation: pC.confirmation, confirmed: true }, 0);

    const exportedV5 = await backup.exportBackup();
    const restoredDb = new WordFlowDatabase(`session-abandon-restored-${crypto.randomUUID()}`);
    try {
      const rBackup = createBackupService(restoredDb, clock, '0.2.0');
      const validated = await rBackup.validateBackup(exportedV5.text);
      expect(validated.preview).toMatchObject({ formatVersion: 5, databaseVersion: 4 });
      await expect(rBackup.restoreBackup(await rBackup.prepareRestore(validated), true)).resolves.toEqual({ status: 'restored' });

      const rSpelling = createSpellingSessionService(restoredDb, clock);
      const rCons = createConsolidationService(restoredDb, clock);
      const rAbandon = createSessionAbandonService(restoredDb, clock);
      const rExport = createExportService(restoredDb, clock, '0.2.0');
      const rHistory = createWordLearningHistoryService(restoredDb);

      // CE-23 & BK-16: abandoned sessions remain unresumable and unscorable after restore
      await expect(rSpelling.getSpellingRoundSnapshot(s.session.id, 1)).resolves.toMatchObject({
        view: { state: 'abandoned', current: null },
        summary: { scoredCount: 1, activeDurationMs: 800 },
        feedback: null,
      });
      await expect(rSpelling.submitSpellingAnswer({ sessionId: s.session.id, operationId: sNext.current.operationId, answer: 'beta' }, 1))
        .rejects.toMatchObject({ code: 'stale-operation' });
      await expect(rCons.getConsolidationSession(c.session.id)).resolves.toMatchObject({ state: 'abandoned', current: null });
      await expect(rCons.rateConsolidation({ sessionId: c.session.id, operationId: cNext.current.operationId, rating: 'Good' }, 1))
        .rejects.toMatchObject({ code: 'stale-operation' });

      // CE-33: old requestId replay after restore returns abandoned without recreating
      await expect(rSpelling.startSpellingSession({
        requestId: spReq, wordbookId: bookAId, studyDate: studyDateAt(time),
        prompt: 'dictation', selection: 'manual', wordIds: [alpha, beta],
      }, 1)).resolves.toMatchObject({ state: 'abandoned', current: null });
      await expect(rCons.startConsolidationSession(
        { wordbookId: bookAId, studyDate: studyDateAt(time), selection: 'all', order: 'wordbook' },
        1,
        cReq,
      )).resolves.toMatchObject({ state: 'abandoned', current: null });
      expect((await rAbandon.listUnfinishedSpellingSessions(1)).sessions).toEqual([]);
      expect((await rAbandon.listUnfinishedConsolidationSessions(1)).sessions).toEqual([]);

      // CE-24: real answered list, mistakes, consolidation review, word history & independent export all intact
      const spReview = await rSpelling.getSpellingRoundReview(s.session.id, 1);
      expect(spReview).toMatchObject({
        sessionStatus: 'abandoned',
        totalReviewCount: 1,
        uniqueMistakeWordCount: 1,
      });
      expect(JSON.stringify(spReview)).not.toContain('"wrong"');
      const cReview = await rCons.getConsolidationRoundReview(c.session.id, 1);
      expect(cReview.words[0]).toMatchObject({
        wordId: alpha, ratingCount: 1, latestRating: 'Again', inPending: false, isRepeating: false, isCurrent: false,
      });
      const wordHist = await rHistory.getWordLearningHistory(alpha);
      expect(wordHist.spelling.total).toBe(1);
      const exportDoc = JSON.parse((await rExport.exportLearningRecords({
        modules: ['spelling', 'consolidation'], format: 'json', datePreset: 'all',
      })).content);
      expect(exportDoc.summary.counts).toMatchObject({ spelling: 1, consolidation: 1 });
    } finally {
      await restoredDb.delete();
    }
  });

  it('Scale & performance benchmark: 10k members, 10k mixed reviews, 100/500/1000 mixed sessions, v3->v4 upgrade, and Backup v5 round-trip', async () => {
    const perfDbName = `session-abandon-perf-${crypto.randomUUID()}`;
    const v3Schema = {
      dictionary: '[version+id], [version+normalizedWord]',
      dictionaryImports: 'id',
      customWords: '__wordflowRetiredKey, normalizedWord',
      wordNotes: '__wordflowRetiredKey',
      wordbooks: '__wordflowRetiredKey',
      wordbookMembers: '__wordflowRetiredKey, [wordbookId+position], wordId',
      recallCards: '__wordflowRetiredKey, fsrs.dueAt',
      recallReviews: '__wordflowRetiredKey, [wordId+reviewedAt], [sessionId+reviewedAt], studyDate',
      spellingCards: '__wordflowRetiredKey, fsrs.dueAt',
      spellingReviews: '__wordflowRetiredKey, [wordId+reviewedAt], [sessionId+reviewedAt], studyDate',
      dailyPlans: '__wordflowRetiredKey',
      learningSessions: '__wordflowRetiredKey, studyDate, [mode+scope+status+updatedAt], [wordbookId+mode+scope+status+updatedAt]',
      settings: '__wordflowRetiredKey',
      user2_customWords: '__wordflowRetiredKey, normalizedWord',
      user2_wordNotes: '__wordflowRetiredKey',
      user2_wordbooks: '__wordflowRetiredKey',
      user2_wordbookMembers: '__wordflowRetiredKey, [wordbookId+position], wordId',
      user2_recallCards: '__wordflowRetiredKey, fsrs.dueAt',
      user2_recallReviews: '__wordflowRetiredKey, [wordId+reviewedAt], [sessionId+reviewedAt], studyDate',
      user2_spellingCards: '__wordflowRetiredKey, fsrs.dueAt',
      user2_spellingReviews: '__wordflowRetiredKey, [wordId+reviewedAt], [sessionId+reviewedAt], studyDate',
      user2_dailyPlans: '__wordflowRetiredKey',
      user2_learningSessions: '__wordflowRetiredKey, studyDate, [mode+scope+status+updatedAt], [wordbookId+mode+scope+status+updatedAt]',
      user2_settings: '__wordflowRetiredKey',
      runtimeState: '__wordflowRetiredKey',
      user3_customWords: 'id, normalizedWord',
      user3_wordNotes: 'wordId',
      user3_wordbooks: 'id',
      user3_wordbookMembers: '[wordbookId+wordId], [wordbookId+position], wordId',
      user3_recallCards: 'wordId, fsrs.dueAt',
      user3_recallReviews: 'id, [wordId+reviewedAt], [sessionId+reviewedAt], studyDate',
      user3_spellingCards: 'wordId, fsrs.dueAt',
      user3_spellingReviews: 'id, [wordId+reviewedAt], [sessionId+reviewedAt], studyDate',
      user3_dailyPlans: 'studyDate',
      user3_learningSessions: 'id, studyDate, [mode+scope+status+updatedAt], [wordbookId+mode+scope+status+updatedAt]',
      user3_settings: 'id',
      user3_consolidationSessions: 'id, [wordbookId+studyDate+updatedAt]',
      user3_consolidationRatings: 'id, [sessionId+position], studyDate',
      runtimeState3: 'id',
    };

    const seedV3 = new Dexie(perfDbName);
    seedV3.version(3).stores(v3Schema);
    const upgraded = new WordFlowDatabase(perfDbName);
    const restoreTarget = new WordFlowDatabase(`${perfDbName}-restore`);

    try {
      const b1 = 'perf-book-1';
      const b2 = 'perf-book-2';
      const baseTs = +time;
      const day = studyDateAt(time);
      const adapter = await createFsrsAdapter();
      const sampleFsrs = adapter.review(createWordId('w0'), adapter.newCard(createWordId('w0'), time), 'Good', time);

      // 10,000 wordbook members across 2 books (5,000 shared + 5,000 in book 1)
      const wordIds: WordId[] = Array.from({ length: 5_000 }, (_, i) => createWordId(`w${i}`));
      const members = [
        ...wordIds.map((wordId, position) => ({ wordbookId: b1, wordId, position })),
        ...wordIds.map((wordId, position) => ({ wordbookId: b2, wordId, position })),
      ];
      await seedV3.table('user3_wordbooks').bulkAdd([
        { id: b1, name: '大规模词本一', createdAt: baseTs },
        { id: b2, name: '大规模词本二', createdAt: baseTs + 1 },
      ]);
      await seedV3.table('user3_settings').add({
        id: 'app', activeWordbookId: b1, reviewAcrossWordbooks: false, defaultDailyTargets: null,
        desiredRetention: 0.9, dayBoundaryMinutes: 240, pronunciation: 'en-GB', theme: 'system',
        backupReminderDays: 7, lastBackupAt: null,
      });
      await seedV3.table('runtimeState3').add({ id: 'generation', value: 3 });
      await seedV3.table('user3_wordbookMembers').bulkAdd(members);
      await seedV3.table('user3_recallCards').bulkAdd(
        wordIds.slice(0, 200).map(wordId => ({
          wordId, fsrs: sampleFsrs, firstLearnedAt: baseTs, learningCount: 1, reviewCount: 0,
        })),
      );
      await seedV3.table('user3_spellingCards').bulkAdd(
        wordIds.slice(0, 200).map(wordId => ({
          wordId, fsrs: sampleFsrs, status: 'correct', consecutiveFirstTryWithoutHints: 1,
        })),
      );

      // Seed 10,000 mixed historical reviews/ratings (4,000 recall + 4,000 spelling legacy + 2,000 consolidation)
      await seedV3.table('user3_recallReviews').bulkAdd(
        Array.from({ length: 4_000 }, (_, i) => ({
          id: `rr-${i}`, wordId: wordIds[i % 200], sessionId: `legacy-r-${i % 50}`, studyDate: day,
          reviewedAt: baseTs + i, task: 'review', rating: 'Good',
        })),
      );
      await seedV3.table('user3_spellingReviews').bulkAdd(
        Array.from({ length: 4_000 }, (_, i) => ({
          id: `sr-${i}`, wordId: wordIds[i % 200], sessionId: `legacy-s-${i % 50}`, studyDate: day,
          reviewedAt: baseTs + i, rating: 'Good',
        })),
      );

      // Seed 1,000 mixed sessions (980 completed historical + 20 active across both books; 500 spelling + 500 consolidation)
      const spellingSessions = Array.from({ length: 500 }, (_, i) => {
        const active = i >= 490;
        const w = wordIds[i % 50];
        return {
          id: `perf-sp-${i}`,
          wordbookId: i % 2 === 0 ? b1 : b2,
          studyDate: day,
          scope: 'wordbook',
          mode: 'spelling',
          spellingMode: 'dictation',
          queue: [w, wordIds[(i + 1) % 50]],
          position: active ? 0 : 2,
          status: active ? 'active' : 'completed',
          completedAt: active ? null : baseTs + i,
          startedAt: baseTs + i,
          updatedAt: baseTs + i,
          activeDurationMs: 0,
        };
      });
      await seedV3.table('user3_learningSessions').bulkAdd(spellingSessions);

      const consolidationSessions = Array.from({ length: 500 }, (_, i) => {
        const active = i >= 490;
        const w = wordIds[i % 50];
        return {
          id: `perf-cs-${i}`,
          wordbookId: i % 2 === 0 ? b1 : b2,
          studyDate: day,
          selection: 'all',
          order: 'wordbook',
          snapshot: [{ wordId: w, firstLearnedAt: baseTs, tasks: ['new'] }],
          pending: active ? [w] : [],
          repeating: [],
          position: active ? 0 : 1,
          lastWordId: active ? null : w,
          continuedWordId: null,
          startedAt: baseTs + i,
          updatedAt: baseTs + i,
          completedAt: active ? null : baseTs + i,
          activeDurationMs: active ? 0 : 200,
        };
      });
      await seedV3.table('user3_consolidationSessions').bulkAdd(consolidationSessions);
      const consRatings = consolidationSessions.flatMap((cs, i) =>
        cs.completedAt !== null
          ? [{
              id: JSON.stringify(['consolidation-v1', cs.id, 0, cs.snapshot[0].wordId]),
              wordId: cs.snapshot[0].wordId,
              sessionId: cs.id,
              position: 0,
              rating: 'Easy',
              studyDate: day,
              ratedAt: baseTs + i,
              activeDurationMs: 200,
            }]
          : [],
      );
      // Add extra ratings via a valid multi-word session to bring total ratings to 2,000 (10,000 total mixed reviews/ratings)
      const extraConsSessionId = 'perf-cs-bulk';
      const extraWords = wordIds.slice(0, 1510);
      await seedV3.table('user3_consolidationSessions').add({
        id: extraConsSessionId,
        wordbookId: b1,
        studyDate: day,
        selection: 'all',
        order: 'wordbook',
        snapshot: extraWords.map(w => ({ wordId: w, firstLearnedAt: baseTs, tasks: ['new'] })),
        pending: [],
        repeating: [],
        position: extraWords.length,
        lastWordId: extraWords[extraWords.length - 1],
        continuedWordId: null,
        startedAt: baseTs,
        updatedAt: baseTs + 5000,
        completedAt: baseTs + 5000,
        activeDurationMs: extraWords.length * 100,
      });
      await seedV3.table('user3_consolidationRatings').bulkAdd([
        ...consRatings,
        ...extraWords.map((w, pos) => ({
          id: JSON.stringify(['consolidation-v1', extraConsSessionId, pos, w]),
          wordId: w,
          sessionId: extraConsSessionId,
          position: pos,
          rating: 'Good',
          studyDate: day,
          ratedAt: baseTs + pos,
          activeDurationMs: 100,
        })),
      ]);
      seedV3.close();

      // Measure v3 -> v4 database upgrade
      upgraded.matchInstalledV3Schema();
      const tUpgrade0 = performance.now();
      await upgraded.open();
      const upgradeMs = performance.now() - tUpgrade0;
      expect(upgraded.backendDB().version).toBe(40);
      expect(await upgraded.wordbookMembers.count()).toBe(10_000);
      expect(await upgraded.learningSessions.count()).toBe(500);
      expect(await upgraded.consolidationSessions.count()).toBe(501);
      expect(await upgraded.runtimeState.get('generation')).toEqual({ id: 'generation', value: 3 });

      const perfAbandon = createSessionAbandonService(upgraded, clock);
      const perfBackup = createBackupService(upgraded, clock, '0.2.0');
      const perfRestore = createBackupService(restoreTarget, clock, '0.2.0');

      // Measure unfinished queries at 1,000 mixed sessions (981 completed, 20 active)
      const tListSp1k0 = performance.now();
      const spList1k = await perfAbandon.listUnfinishedSpellingSessions(3);
      const listSp1kMs = performance.now() - tListSp1k0;
      expect(spList1k.sessions).toHaveLength(10);

      const tListCs1k0 = performance.now();
      const csList1k = await perfAbandon.listUnfinishedConsolidationSessions(3);
      const listCs1kMs = performance.now() - tListCs1k0;
      expect(csList1k.sessions).toHaveLength(10);

      // Measure preview + abandon
      const tPrev0 = performance.now();
      const pTarget: AbandonSessionPreview = await perfAbandon.previewAbandonSession({
        kind: 'spelling', sessionId: 'perf-sp-495', expectedGeneration: 3,
      });
      const previewMs = performance.now() - tPrev0;

      const tAb0 = performance.now();
      await perfAbandon.abandonSpellingSession(
        { kind: 'spelling', sessionId: 'perf-sp-495', confirmation: pTarget.confirmation, confirmed: true },
        3,
      );
      const abandonMs = performance.now() - tAb0;

      // Measure Backup v5 export, validate, and restore at full 10k/10k/1k scale
      const tExp0 = performance.now();
      const v5File = await perfBackup.exportBackup();
      const exportMs = performance.now() - tExp0;

      const tVal0 = performance.now();
      const validated = await perfRestore.validateBackup(v5File.text);
      const validateMs = performance.now() - tVal0;

      const prep = await perfRestore.prepareRestore(validated);
      const tRes0 = performance.now();
      await expect(perfRestore.restoreBackup(prep, true)).resolves.toEqual({ status: 'restored' });
      const restoreMs = performance.now() - tRes0;

      // Also benchmark 500-session & 100-session levels by trimming completed historical sessions
      await upgraded.learningSessions.bulkDelete(Array.from({ length: 250 }, (_, i) => `perf-sp-${i}`));
      await upgraded.consolidationSessions.bulkDelete(Array.from({ length: 250 }, (_, i) => `perf-cs-${i}`));
      const tList500 = performance.now();
      await perfAbandon.listUnfinishedSpellingSessions(3);
      await perfAbandon.listUnfinishedConsolidationSessions(3);
      const list500Ms = performance.now() - tList500;

      await upgraded.learningSessions.bulkDelete(Array.from({ length: 200 }, (_, i) => `perf-sp-${250 + i}`));
      await upgraded.consolidationSessions.bulkDelete(Array.from({ length: 200 }, (_, i) => `perf-cs-${250 + i}`));
      const tList100 = performance.now();
      await perfAbandon.listUnfinishedSpellingSessions(3);
      await perfAbandon.listUnfinishedConsolidationSessions(3);
      const list100Ms = performance.now() - tList100;

      console.info(
        `[8C-2a Perf 10k-members/10k-reviews] v3->v4-upgrade: ${upgradeMs.toFixed(1)}ms | ` +
        `listUnfinished(1000): sp=${listSp1kMs.toFixed(1)}ms cs=${listCs1kMs.toFixed(1)}ms | ` +
        `list(500-both): ${list500Ms.toFixed(1)}ms | list(100-both): ${list100Ms.toFixed(1)}ms | ` +
        `preview: ${previewMs.toFixed(1)}ms | abandon: ${abandonMs.toFixed(1)}ms | ` +
        `backup-v5: export=${exportMs.toFixed(1)}ms validate=${validateMs.toFixed(1)}ms restore=${restoreMs.toFixed(1)}ms`,
      );
    } finally {
      seedV3.close();
      upgraded.close();
      restoreTarget.close();
      await Promise.all([Dexie.delete(perfDbName), Dexie.delete(`${perfDbName}-restore`)]);
    }
  }, 60_000);
});

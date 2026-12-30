import { Dexie } from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WordFlowDatabase, userTableNames } from '../db/database';
import { createWordId } from '../lib/word-identity';
import { createBackupService } from './backup';
import { createDailyRecallPlanService } from './daily-recall-plan';
import { DataGenerationError, readDataGeneration } from './data-generation';
import {
  createDefaultDailyPlanService,
  DefaultDailyPlanError,
  systemDefaultDailyTargets,
} from './default-daily-plan';
import { createRecallSessionService } from './recall-sessions';
import { createSettingsService } from './settings';
import { createSpellingSessionService } from './spelling-sessions';
import { createWordbookService } from './wordbooks';

async function snapshotAll16Stores(database: WordFlowDatabase) {
  expect(userTableNames).toHaveLength(13);
  const userTables = Object.fromEntries(
    await Promise.all(userTableNames.map(async (name) => [name, await database[name].toArray()] as const)),
  );
  const runtimeState = await database.runtimeState.toArray();
  const dictionary = await database.dictionary.toArray();
  const dictionaryImports = await database.dictionaryImports.toArray();
  return { userTables, runtimeState, dictionary, dictionaryImports };
}

function expectOnlyTablesChanged(
  before: Awaited<ReturnType<typeof snapshotAll16Stores>>,
  after: Awaited<ReturnType<typeof snapshotAll16Stores>>,
  allowedUserTables: readonly string[],
) {
  expect(after.runtimeState).toEqual(before.runtimeState);
  expect(after.dictionary).toEqual(before.dictionary);
  expect(after.dictionaryImports).toEqual(before.dictionaryImports);
  const allowed = new Set(allowedUserTables);
  for (const name of userTableNames) {
    if (!allowed.has(name)) {
      expect(after.userTables[name], `table ${name} must not change`).toEqual(before.userTables[name]);
    }
  }
}

describe('default-daily-plan service (DP-1..DP-29 core & 16-store atomic invariants)', () => {
  let database: WordFlowDatabase;
  let currentTime: Date;
  let clock: () => Date;

  beforeEach(async () => {
    currentTime = new Date(2028, 1, 28, 12, 0, 0); // 2028-02-28 12:00 local (leap year!)
    clock = () => new Date(currentTime.getTime());
    database = new WordFlowDatabase(`default-plan-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    await database.open();
    await database.dictionaryImports.put({ id: 'builtin', activeVersion: 'v1', pending: null });
    await database.dictionary.put({
      version: 'v1',
      id: createWordId('apple'),
      word: 'apple',
      normalizedWord: 'apple',
      phonetic: 'ˈæpl',
      translation: 'n. 苹果',
      definition: 'a fruit',
      partOfSpeech: 'n',
      inflections: [],
      tags: ['ky'],
      collins: 5,
      oxford: true,
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await database.delete();
  });

  it('DP-1: fresh user defaults to 20 / 100 / 0 with defaultDailyTargets === null and zero writes on read', async () => {
    const before = await snapshotAll16Stores(database);
    const svc = createDefaultDailyPlanService(database, clock);
    const recallSvc = createDailyRecallPlanService(database, clock);
    const spellingSvc = createSpellingSessionService(database, clock);

    const snap = await svc.getDefaultDailyPlan();
    expect(snap).toEqual({
      studyDate: '2028-02-28',
      generation: 0,
      defaultTargets: null,
      effectiveDefaultTargets: { newWordTarget: 20, reviewTarget: 100, spellingTarget: 0 },
      todayTargets: { newWordTarget: 20, reviewTarget: 100, spellingTarget: 0 },
      hasTodayOverride: false,
    });
    expect(systemDefaultDailyTargets).toEqual({ newWordTarget: 20, reviewTarget: 100, spellingTarget: 0 });
    expect((await recallSvc.getDailyRecallPlan()).targets).toEqual({ newWordTarget: 20, reviewTarget: 100 });
    expect((await spellingSvc.getDailySpellingPlan()).spellingTarget).toBe(0);
    expect(await snapshotAll16Stores(database)).toEqual(before);
  });

  it('DP-2 & DP-4: setting custom default 50/200/30 without applyToToday preserves today (whether system default or older custom default) and applies on next day', async () => {
    const svc = createDefaultDailyPlanService(database, clock);
    const recallSvc = createDailyRecallPlanService(database, clock);
    const spellingSvc = createSpellingSessionService(database, clock);

    // DP-2: fresh user (no dailyPlans row today, effective today = 20/100/0) sets default 50/200/30 without applyToToday
    const before1 = await snapshotAll16Stores(database);
    const res1 = await svc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 50, reviewTarget: 200, spellingTarget: 30 },
        applyToToday: false,
        expectedStudyDate: '2028-02-28',
        expectedDefaultTargets: null,
        expectedTodayTargets: { newWordTarget: 20, reviewTarget: 100, spellingTarget: 0 },
      },
      0,
    );
    expect(res1).toMatchObject({
      studyDate: '2028-02-28',
      defaultTargets: { newWordTarget: 50, reviewTarget: 200, spellingTarget: 30 },
      effectiveDefaultTargets: { newWordTarget: 50, reviewTarget: 200, spellingTarget: 30 },
      todayTargets: { newWordTarget: 20, reviewTarget: 100, spellingTarget: 0 },
      hasTodayOverride: true,
      changedDefault: true,
      changedToday: false,
      preservedTodayOverride: true,
    });
    const after1 = await snapshotAll16Stores(database);
    expectOnlyTablesChanged(before1, after1, ['settings', 'dailyPlans']);
    expect((await recallSvc.getDailyRecallPlan()).targets).toEqual({ newWordTarget: 20, reviewTarget: 100 });
    expect((await spellingSvc.getDailySpellingPlan()).spellingTarget).toBe(0);

    // Next day (2028-02-29 leap day) has no dailyPlans row -> inherits 50/200/30!
    currentTime = new Date(2028, 1, 29, 10, 0, 0);
    expect((await recallSvc.getDailyRecallPlan()).targets).toEqual({ newWordTarget: 50, reviewTarget: 200 });
    expect((await spellingSvc.getDailySpellingPlan()).spellingTarget).toBe(30);

    // DP-4: on 2028-02-29 (still no dailyPlans row for 02-29, effective today = old default 50/200/30),
    // change default to 35/120/15 without applyToToday -> 02-29 stays 50/200/30, 03-01 uses 35/120/15!
    const res2 = await svc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 35, reviewTarget: 120, spellingTarget: 15 },
        applyToToday: false,
        expectedStudyDate: '2028-02-29',
        expectedDefaultTargets: { newWordTarget: 50, reviewTarget: 200, spellingTarget: 30 },
        expectedTodayTargets: { newWordTarget: 50, reviewTarget: 200, spellingTarget: 30 },
      },
      0,
    );
    expect(res2.preservedTodayOverride).toBe(true);
    expect(res2.todayTargets).toEqual({ newWordTarget: 50, reviewTarget: 200, spellingTarget: 30 });
    expect((await recallSvc.getDailyRecallPlan()).targets).toEqual({ newWordTarget: 50, reviewTarget: 200 });
    expect((await spellingSvc.getDailySpellingPlan()).spellingTarget).toBe(30);

    // Advance to 2028-03-01 -> inherits 35/120/15!
    currentTime = new Date(2028, 2, 1, 10, 0, 0);
    expect((await recallSvc.getDailyRecallPlan()).targets).toEqual({ newWordTarget: 35, reviewTarget: 120 });
    expect((await spellingSvc.getDailySpellingPlan()).spellingTarget).toBe(15);
  });

  it('DP-3: today already has independent dailyPlans record; changing default without applyToToday writes ONLY settings', async () => {
    const recallSvc = createDailyRecallPlanService(database, clock);
    const spellingSvc = createSpellingSessionService(database, clock);
    const svc = createDefaultDailyPlanService(database, clock);

    await recallSvc.updateDailyRecallPlan({ newWordTarget: 12, reviewTarget: 45 }, '2028-02-28', 0);
    await spellingSvc.updateDailySpellingPlan(7, '2028-02-28', 0);
    const before = await snapshotAll16Stores(database);

    const res = await svc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 50, reviewTarget: 200, spellingTarget: 30 },
        applyToToday: false,
        expectedStudyDate: '2028-02-28',
        expectedDefaultTargets: null,
        expectedTodayTargets: { newWordTarget: 12, reviewTarget: 45, spellingTarget: 7 },
      },
      0,
    );
    expect(res.changedDefault).toBe(true);
    expect(res.changedToday).toBe(false);
    expect(res.preservedTodayOverride).toBe(false);
    expect(res.todayTargets).toEqual({ newWordTarget: 12, reviewTarget: 45, spellingTarget: 7 });

    const after = await snapshotAll16Stores(database);
    // Only settings changed; dailyPlans stayed completely untouched!
    expectOnlyTablesChanged(before, after, ['settings']);
    expect(after.userTables.dailyPlans).toEqual(before.userTables.dailyPlans);
  });

  it('DP-5, DP-6, DP-7, DP-8: applyToToday atomically updates settings & dailyPlans, supports 0/0/0, preserves completed reviews when lowered, and unlocks remaining when raised', async () => {
    const svc = createDefaultDailyPlanService(database, clock);
    const recallSvc = createDailyRecallPlanService(database, clock);
    const spellingSvc = createSpellingSessionService(database, clock);
    const bookSvc = createWordbookService(database);
    const recallSessionSvc = createRecallSessionService(database, clock);

    const book = await bookSvc.createWordbook('测试本', 0);
    const wordId = createWordId('apple');
    await bookSvc.addWordbookWords(book.id, [wordId], 0);

    // Complete 1 new recall word today
    const started = await recallSessionSvc.startRecallSession(book.id, undefined, 0);
    expect(started?.state).toBe('ready');
    await recallSessionSvc.rateRecall(
      {
        sessionId: started!.session.id,
        operationId: started!.current!.operationId,
        rating: 'Easy',
        activeDurationMs: 1200,
      },
      0,
    );

    const beforeApply = await snapshotAll16Stores(database);
    // DP-5: apply 50/200/30 to today
    const r5 = await svc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 50, reviewTarget: 200, spellingTarget: 30 },
        applyToToday: true,
        expectedStudyDate: '2028-02-28',
        expectedDefaultTargets: null,
        expectedTodayTargets: { newWordTarget: 20, reviewTarget: 100, spellingTarget: 0 },
      },
      0,
    );
    expect(r5.changedDefault).toBe(true);
    expect(r5.changedToday).toBe(true);
    expectOnlyTablesChanged(beforeApply, await snapshotAll16Stores(database), ['settings', 'dailyPlans']);

    // DP-6 & DP-7: set all targets to 0/0/0 and applyToToday (lower than completed 1)
    const r6 = await svc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 0, reviewTarget: 0, spellingTarget: 0 },
        applyToToday: true,
        expectedStudyDate: '2028-02-28',
        expectedDefaultTargets: { newWordTarget: 50, reviewTarget: 200, spellingTarget: 30 },
        expectedTodayTargets: { newWordTarget: 50, reviewTarget: 200, spellingTarget: 30 },
      },
      0,
    );
    expect(r6.todayTargets).toEqual({ newWordTarget: 0, reviewTarget: 0, spellingTarget: 0 });
    const planLow = await recallSvc.getDailyRecallPlan();
    expect(planLow.completed.new).toBe(1);
    expect(planLow.remaining.new).toBe(0);
    expect((await spellingSvc.getDailySpellingPlan()).spellingTarget).toBe(0);
    expect(await database.recallReviews.count()).toBe(1);

    // DP-8: raise targets back up to 5/20/4 and applyToToday -> remaining increases cleanly
    await svc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 5, reviewTarget: 20, spellingTarget: 4 },
        applyToToday: true,
        expectedStudyDate: '2028-02-28',
        expectedDefaultTargets: { newWordTarget: 0, reviewTarget: 0, spellingTarget: 0 },
        expectedTodayTargets: { newWordTarget: 0, reviewTarget: 0, spellingTarget: 0 },
      },
      0,
    );
    const planHigh = await recallSvc.getDailyRecallPlan();
    expect(planHigh.completed.new).toBe(1);
    expect(planHigh.remaining.new).toBe(4);
    expect((await spellingSvc.getDailySpellingPlan()).remaining).toBe(4);
  });

  it('DP-9, DP-10, DP-11: reset to system default (null) with/without applyToToday preserves other days; editing today plan leaves defaultDailyTargets untouched', async () => {
    const svc = createDefaultDailyPlanService(database, clock);
    const recallSvc = createDailyRecallPlanService(database, clock);
    const spellingSvc = createSpellingSessionService(database, clock);
    const settingsSvc = createSettingsService(database);

    // Seed an earlier day record and custom default 40/150/20
    await database.dailyPlans.put({ studyDate: '2028-02-27', newWordTarget: 9, reviewTarget: 30, spellingTarget: 5 });
    await settingsSvc.updateSettings({ defaultDailyTargets: { newWordTarget: 40, reviewTarget: 150, spellingTarget: 20 } }, 0);

    // DP-9: reset to system default (null) without applyToToday -> today stays 40/150/20, tomorrow 20/100/0, 02-27 preserved
    const r9 = await svc.saveDefaultDailyPlan(
      {
        defaultTargets: null,
        applyToToday: false,
        expectedStudyDate: '2028-02-28',
        expectedDefaultTargets: { newWordTarget: 40, reviewTarget: 150, spellingTarget: 20 },
        expectedTodayTargets: { newWordTarget: 40, reviewTarget: 150, spellingTarget: 20 },
      },
      0,
    );
    expect(r9.defaultTargets).toBeNull();
    expect(r9.todayTargets).toEqual({ newWordTarget: 40, reviewTarget: 150, spellingTarget: 20 });
    expect(r9.preservedTodayOverride).toBe(true);
    expect((await settingsSvc.getSettings()).defaultDailyTargets).toBeNull();
    expect(await database.dailyPlans.get('2028-02-27')).toEqual({
      studyDate: '2028-02-27',
      newWordTarget: 9,
      reviewTarget: 30,
      spellingTarget: 5,
    });

    // DP-10: set custom 60/180/25 then reset with applyToToday=true -> today becomes 20/100/0, defaultDailyTargets=null, 02-27 still intact
    await settingsSvc.updateSettings({ defaultDailyTargets: { newWordTarget: 60, reviewTarget: 180, spellingTarget: 25 } }, 0);
    const r10 = await svc.saveDefaultDailyPlan(
      {
        defaultTargets: null,
        applyToToday: true,
        expectedStudyDate: '2028-02-28',
        expectedDefaultTargets: { newWordTarget: 60, reviewTarget: 180, spellingTarget: 25 },
        expectedTodayTargets: { newWordTarget: 40, reviewTarget: 150, spellingTarget: 20 },
      },
      0,
    );
    expect(r10.defaultTargets).toBeNull();
    expect(r10.todayTargets).toEqual({ newWordTarget: 20, reviewTarget: 100, spellingTarget: 0 });
    expect(await database.dailyPlans.get('2028-02-27')).toEqual({
      studyDate: '2028-02-27',
      newWordTarget: 9,
      reviewTarget: 30,
      spellingTarget: 5,
    });

    // DP-11: modify today's plan only -> defaultDailyTargets remains completely unchanged
    await settingsSvc.updateSettings({ defaultDailyTargets: { newWordTarget: 45, reviewTarget: 160, spellingTarget: 18 } }, 0);
    await recallSvc.updateDailyRecallPlan({ newWordTarget: 11, reviewTarget: 33 }, '2028-02-28', 0);
    await spellingSvc.updateDailySpellingPlan(4, '2028-02-28', 0);
    expect((await settingsSvc.getSettings()).defaultDailyTargets).toEqual({
      newWordTarget: 45,
      reviewTarget: 160,
      spellingTarget: 18,
    });
  });

  it('DP-12, DP-13, DP-14, DP-15: 03:59->04:01 rollover, custom boundary rollover, month/year/leap rollover, and future dailyPlans override precedence', async () => {
    const svc = createDefaultDailyPlanService(database, clock);
    const recallSvc = createDailyRecallPlanService(database, clock);
    const spellingSvc = createSpellingSessionService(database, clock);
    const settingsSvc = createSettingsService(database);

    // DP-12: 2028-02-29 03:59 belongs to 2028-02-28; 04:01 belongs to 2028-02-29
    currentTime = new Date(2028, 1, 29, 3, 59, 0);
    await svc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 30, reviewTarget: 90, spellingTarget: 12 },
        applyToToday: false,
        expectedStudyDate: '2028-02-28',
        expectedDefaultTargets: null,
      },
      0,
    );
    expect((await recallSvc.getDailyRecallPlan()).targets).toEqual({ newWordTarget: 20, reviewTarget: 100 });
    expect((await spellingSvc.getDailySpellingPlan()).spellingTarget).toBe(0);

    currentTime = new Date(2028, 1, 29, 4, 1, 0);
    expect((await recallSvc.getDailyRecallPlan()).studyDate).toBe('2028-02-29');
    expect((await recallSvc.getDailyRecallPlan()).targets).toEqual({ newWordTarget: 30, reviewTarget: 90 });
    expect((await spellingSvc.getDailySpellingPlan()).spellingTarget).toBe(12);

    // DP-13: custom dayBoundaryMinutes = 360 (06:00)
    await settingsSvc.updateSettings({ dayBoundaryMinutes: 360 }, 0);
    currentTime = new Date(2028, 2, 1, 5, 59, 0); // still 2028-02-29
    expect((await svc.getDefaultDailyPlan()).studyDate).toBe('2028-02-29');
    currentTime = new Date(2028, 2, 1, 6, 1, 0); // now 2028-03-01 (cross leap month!)
    expect((await svc.getDefaultDailyPlan()).studyDate).toBe('2028-03-01');
    expect((await recallSvc.getDailyRecallPlan()).targets).toEqual({ newWordTarget: 30, reviewTarget: 90 });

    // DP-14: cross year 2028-12-31 -> 2029-01-01
    currentTime = new Date(2029, 0, 1, 6, 5, 0);
    expect((await svc.getDefaultDailyPlan()).studyDate).toBe('2029-01-01');
    expect((await recallSvc.getDailyRecallPlan()).targets).toEqual({ newWordTarget: 30, reviewTarget: 90 });

    // DP-15: existing future dailyPlans record takes precedence over defaultDailyTargets
    await database.dailyPlans.put({ studyDate: '2029-01-02', newWordTarget: 7, reviewTarget: 25, spellingTarget: 3 });
    currentTime = new Date(2029, 0, 2, 10, 0, 0);
    expect((await recallSvc.getDailyRecallPlan()).targets).toEqual({ newWordTarget: 7, reviewTarget: 25 });
    expect((await spellingSvc.getDailySpellingPlan()).spellingTarget).toBe(3);
  });

  it('DP-18, DP-19, DP-20, DP-21, DP-29: concurrent default conflict, concurrent today conflict vs preservation, silent restore, generation-unavailable, and study-date rollover rejection', async () => {
    const svc = createDefaultDailyPlanService(database, clock);
    const recallSvc = createDailyRecallPlanService(database, clock);

    // DP-18: peer changes defaultDailyTargets -> stale expectedDefaultTargets rejected with zero writes
    await svc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 25, reviewTarget: 80, spellingTarget: 10 },
        applyToToday: false,
        expectedStudyDate: '2028-02-28',
        expectedDefaultTargets: null,
      },
      0,
    );
    const snap18 = await snapshotAll16Stores(database);
    await expect(
      svc.saveDefaultDailyPlan(
        {
          defaultTargets: { newWordTarget: 40, reviewTarget: 120, spellingTarget: 15 },
          applyToToday: false,
          expectedStudyDate: '2028-02-28',
          expectedDefaultTargets: null, // stale!
        },
        0,
      ),
    ).rejects.toSatisfy((e: unknown) => e instanceof DefaultDailyPlanError && e.code === 'default-targets-changed');
    expect(await snapshotAll16Stores(database)).toEqual(snap18);

    // DP-19a: peer modifies today's plan -> applyToToday=false preserves peer's latest today plan!
    await recallSvc.updateDailyRecallPlan({ newWordTarget: 13, reviewTarget: 55 }, '2028-02-28', 0);
    const res19a = await svc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 44, reviewTarget: 140, spellingTarget: 16 },
        applyToToday: false,
        expectedStudyDate: '2028-02-28',
        expectedDefaultTargets: { newWordTarget: 25, reviewTarget: 80, spellingTarget: 10 },
        expectedTodayTargets: { newWordTarget: 20, reviewTarget: 100, spellingTarget: 0 }, // stale today, ignored because applyToToday=false
      },
      0,
    );
    expect(res19a.todayTargets).toEqual({ newWordTarget: 13, reviewTarget: 55, spellingTarget: 0 });
    expect((await database.dailyPlans.get('2028-02-28'))?.newWordTarget).toBe(13);

    // DP-19b: peer modifies today's plan -> applyToToday=true rejects unconfirmed overwrite!
    const snap19b = await snapshotAll16Stores(database);
    await expect(
      svc.saveDefaultDailyPlan(
        {
          defaultTargets: { newWordTarget: 50, reviewTarget: 150, spellingTarget: 20 },
          applyToToday: true,
          expectedStudyDate: '2028-02-28',
          expectedDefaultTargets: { newWordTarget: 44, reviewTarget: 140, spellingTarget: 16 },
          expectedTodayTargets: { newWordTarget: 20, reviewTarget: 100, spellingTarget: 0 }, // stale!
        },
        0,
      ),
    ).rejects.toSatisfy((e: unknown) => e instanceof DefaultDailyPlanError && e.code === 'today-plan-changed');
    expect(await snapshotAll16Stores(database)).toEqual(snap19b);

    // DP-29: study date rolled over -> rejects with study-date-changed and zero writes
    currentTime = new Date(2028, 1, 29, 10, 0, 0);
    await expect(
      svc.saveDefaultDailyPlan(
        {
          defaultTargets: { newWordTarget: 50, reviewTarget: 150, spellingTarget: 20 },
          applyToToday: true,
          expectedStudyDate: '2028-02-28',
        },
        0,
      ),
    ).rejects.toSatisfy((e: unknown) => e instanceof DefaultDailyPlanError && e.code === 'study-date-changed');
    expect(await snapshotAll16Stores(database)).toEqual(snap19b);

    // DP-20: silent full restore increments generation -> stale generation 0 rejected with generation-changed (highest priority)
    const backupSvc = createBackupService(database);
    const exported = await backupSvc.exportBackup();
    const validated = await backupSvc.validateBackup(exported.text);
    const prep = await backupSvc.prepareRestore(validated, 0);
    expect((await backupSvc.restoreBackup(prep, true)).status).toBe('restored');
    expect(await readDataGeneration(database)).toBe(1);
    const snap20 = await snapshotAll16Stores(database);

    await expect(
      svc.saveDefaultDailyPlan(
        {
          defaultTargets: { newWordTarget: 99, reviewTarget: 99, spellingTarget: 99 },
          applyToToday: true,
          expectedStudyDate: '2028-02-28', // even with stale study date, generation-changed wins!
        },
        0,
      ),
    ).rejects.toSatisfy((e: unknown) => e instanceof DataGenerationError && e.code === 'generation-changed');
    expect(await snapshotAll16Stores(database)).toEqual(snap20);

    // DP-21: generation-unavailable throws distinct DataGenerationError('generation-unavailable')
    const savedGen = await database.runtimeState.get('generation');
    await database.runtimeState.delete('generation');
    await expect(svc.getDefaultDailyPlan()).rejects.toSatisfy(
      (e: unknown) => e instanceof DataGenerationError && e.code === 'generation-unavailable',
    );
    await expect(
      svc.saveDefaultDailyPlan(
        {
          defaultTargets: { newWordTarget: 50, reviewTarget: 150, spellingTarget: 20 },
          applyToToday: false,
          expectedStudyDate: '2028-02-29',
        },
        1,
      ),
    ).rejects.toSatisfy(
      (e: unknown) => e instanceof DataGenerationError && e.code === 'generation-unavailable',
    );
    if (savedGen) await database.runtimeState.put(savedGen);
  });

  it('DP-22: injected failure on 2nd write (dailyPlans.put) atomically rolls back settings.put across all 16 stores', async () => {
    const svc = createDefaultDailyPlanService(database, clock);
    const before = await snapshotAll16Stores(database);

    const origPut = database.dailyPlans.put.bind(database.dailyPlans);
    vi.spyOn(database.dailyPlans, 'put').mockImplementationOnce(() =>
      Dexie.Promise.reject(new Error('Injected second-step write failure')),
    );

    await expect(
      svc.saveDefaultDailyPlan(
        {
          defaultTargets: { newWordTarget: 50, reviewTarget: 200, spellingTarget: 30 },
          applyToToday: true,
          expectedStudyDate: '2028-02-28',
          expectedDefaultTargets: null,
        },
        0,
      ),
    ).rejects.toThrow('Injected second-step write failure');

    // Complete atomic rollback: settings.defaultDailyTargets MUST still be null and dailyPlans empty!
    expect(await snapshotAll16Stores(database)).toEqual(before);

    // Verify subsequent normal write still succeeds cleanly
    vi.spyOn(database.dailyPlans, 'put').mockImplementation(origPut);
    const res = await svc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 50, reviewTarget: 200, spellingTarget: 30 },
        applyToToday: true,
        expectedStudyDate: '2028-02-28',
        expectedDefaultTargets: null,
      },
      0,
    );
    expect(res.defaultTargets).toEqual({ newWordTarget: 50, reviewTarget: 200, spellingTarget: 30 });
    expect(res.todayTargets).toEqual({ newWordTarget: 50, reviewTarget: 200, spellingTarget: 30 });
  });

  it('DF-15: injected failure on 1st write (settings.put) atomically rolls back across all 16 stores without touching dailyPlans', async () => {
    const svc = createDefaultDailyPlanService(database, clock);
    const before = await snapshotAll16Stores(database);

    const dailyPutSpy = vi.spyOn(database.dailyPlans, 'put');
    const settingsPutSpy = vi
      .spyOn(database.settings, 'put')
      .mockImplementationOnce(() => Dexie.Promise.reject(new Error('Injected settings.put failure')));

    await expect(
      svc.saveDefaultDailyPlan(
        {
          defaultTargets: { newWordTarget: 65, reviewTarget: 185, spellingTarget: 25 },
          applyToToday: true,
          expectedStudyDate: '2028-02-28',
          expectedDefaultTargets: null,
        },
        0,
      ),
    ).rejects.toThrow('Injected settings.put failure');

    expect(dailyPutSpy).not.toHaveBeenCalled();
    expect(await snapshotAll16Stores(database)).toEqual(before);

    settingsPutSpy.mockRestore();
    dailyPutSpy.mockRestore();

    // Subsequent save succeeds cleanly
    const ok = await svc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 65, reviewTarget: 185, spellingTarget: 25 },
        applyToToday: true,
        expectedStudyDate: '2028-02-28',
        expectedDefaultTargets: null,
      },
      0,
    );
    expect(ok.defaultTargets).toEqual({ newWordTarget: 65, reviewTarget: 185, spellingTarget: 25 });
    expect(ok.todayTargets).toEqual({ newWordTarget: 65, reviewTarget: 185, spellingTarget: 25 });
  });

  it('DP-25, DP-26, DP-27, DP-28: preserves all other settings fields, active checkpoints, Backup v5 round-trip, and zero writes on no-op', async () => {
    const svc = createDefaultDailyPlanService(database, clock);
    const settingsSvc = createSettingsService(database);
    const bookSvc = createWordbookService(database);
    const recallSessionSvc = createRecallSessionService(database, clock);
    const backupSvc = createBackupService(database);

    const book = await bookSvc.createWordbook('默认测试本', 0);
    await bookSvc.addWordbookWords(book.id, [createWordId('apple')], 0);
    await settingsSvc.updateSettings(
      {
        theme: 'dark',
        pronunciation: 'en-US',
        desiredRetention: 0.85,
        dayBoundaryMinutes: 300,
        reviewAcrossWordbooks: true,
        backupReminderDays: 14,
      },
      0,
    );
    // Start active recall checkpoint (DP-27)
    const activeRecall = await recallSessionSvc.startRecallSession(book.id, undefined, 0);
    expect(activeRecall?.state).toBe('ready');

    // Save custom defaults -> all other settings & active checkpoint preserved
    const beforeSave = await snapshotAll16Stores(database);
    await svc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 33, reviewTarget: 111, spellingTarget: 17 },
        applyToToday: false,
        expectedStudyDate: '2028-02-28',
        expectedDefaultTargets: null,
      },
      0,
    );
    const afterSave = await snapshotAll16Stores(database);
    expectOnlyTablesChanged(beforeSave, afterSave, ['settings', 'dailyPlans']);
    const savedSettings = await settingsSvc.getSettings();
    expect(savedSettings).toMatchObject({
      activeWordbookId: book.id,
      theme: 'dark',
      pronunciation: 'en-US',
      desiredRetention: 0.85,
      dayBoundaryMinutes: 300,
      reviewAcrossWordbooks: true,
      backupReminderDays: 14,
      defaultDailyTargets: { newWordTarget: 33, reviewTarget: 111, spellingTarget: 17 },
    });

    // DP-28: no-op save performs ZERO puts to settings and dailyPlans
    const settingsPutSpy = vi.spyOn(database.settings, 'put');
    const dailyPutSpy = vi.spyOn(database.dailyPlans, 'put');
    const noopRes = await svc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 33, reviewTarget: 111, spellingTarget: 17 },
        applyToToday: false,
        expectedStudyDate: '2028-02-28',
        expectedDefaultTargets: { newWordTarget: 33, reviewTarget: 111, spellingTarget: 17 },
      },
      0,
    );
    expect(noopRes.changedDefault).toBe(false);
    expect(noopRes.changedToday).toBe(false);
    expect(noopRes.preservedTodayOverride).toBe(false);
    expect(settingsPutSpy).not.toHaveBeenCalled();
    expect(dailyPutSpy).not.toHaveBeenCalled();
    expect(await snapshotAll16Stores(database)).toEqual(afterSave);

    // DP-28b: resetting {20, 100, 0} -> null when no today row exists avoids redundant dailyPlans creation
    const cleanDb = new WordFlowDatabase(`default-noop-${Date.now()}`);
    await cleanDb.open();
    try {
      const cleanSvc = createDefaultDailyPlanService(cleanDb, clock);
      await createSettingsService(cleanDb).updateSettings(
        { defaultDailyTargets: { newWordTarget: 20, reviewTarget: 100, spellingTarget: 0 } },
        0,
      );
      const rReset = await cleanSvc.saveDefaultDailyPlan(
        {
          defaultTargets: null,
          applyToToday: false,
          expectedStudyDate: '2028-02-28',
          expectedDefaultTargets: { newWordTarget: 20, reviewTarget: 100, spellingTarget: 0 },
        },
        0,
      );
      expect(rReset.changedDefault).toBe(true);
      expect(rReset.preservedTodayOverride).toBe(false);
      expect(await cleanDb.dailyPlans.toArray()).toEqual([]);
    } finally {
      await cleanDb.delete();
    }

    // DP-26: Backup v5 export -> mutate -> restore -> verify defaultDailyTargets & dailyPlans intact and usable
    const exported = await backupSvc.exportBackup();
    const validated = await backupSvc.validateBackup(exported.text);
    expect(validated.preview.formatVersion).toBe(5);
    expect(validated.preview.databaseVersion).toBe(4);
    await settingsSvc.updateSettings({ defaultDailyTargets: null }, 0);
    const prep = await backupSvc.prepareRestore(validated, 0);
    expect((await backupSvc.restoreBackup(prep, true)).status).toBe('restored');

    const restoredSnap = await svc.getDefaultDailyPlan();
    expect(restoredSnap.generation).toBe(1);
    expect(restoredSnap.defaultTargets).toEqual({ newWordTarget: 33, reviewTarget: 111, spellingTarget: 17 });
    expect(restoredSnap.todayTargets).toEqual({ newWordTarget: 20, reviewTarget: 100, spellingTarget: 0 });
    // Can continue saving with new generation 1
    const afterRestoreSave = await svc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 42, reviewTarget: 140, spellingTarget: 21 },
        applyToToday: true,
        expectedStudyDate: '2028-02-28',
        expectedDefaultTargets: { newWordTarget: 33, reviewTarget: 111, spellingTarget: 17 },
        expectedTodayTargets: { newWordTarget: 20, reviewTarget: 100, spellingTarget: 0 },
      },
      1,
    );
    expect(afterRestoreSave.todayTargets).toEqual({ newWordTarget: 42, reviewTarget: 140, spellingTarget: 21 });
  });

  it('rejects invalid inputs synchronously with DefaultDailyPlanError(invalid-input) and zero writes', async () => {
    const svc = createDefaultDailyPlanService(database, clock);
    const before = await snapshotAll16Stores(database);

    const invalidCases: Array<unknown> = [
      null,
      { defaultTargets: { newWordTarget: -1, reviewTarget: 100, spellingTarget: 0 }, applyToToday: false, expectedStudyDate: '2028-02-28' },
      { defaultTargets: { newWordTarget: 1.5, reviewTarget: 100, spellingTarget: 0 }, applyToToday: false, expectedStudyDate: '2028-02-28' },
      { defaultTargets: { newWordTarget: Number.MAX_SAFE_INTEGER + 1, reviewTarget: 100, spellingTarget: 0 }, applyToToday: false, expectedStudyDate: '2028-02-28' },
      { defaultTargets: { newWordTarget: 10, reviewTarget: 100 }, applyToToday: false, expectedStudyDate: '2028-02-28' },
      { defaultTargets: null, applyToToday: 'yes', expectedStudyDate: '2028-02-28' },
      { defaultTargets: null, applyToToday: false, expectedStudyDate: 'invalid' },
      { defaultTargets: null, applyToToday: false, expectedStudyDate: '2028-02-28', extra: 1 },
    ];

    for (const bad of invalidCases) {
      await expect(
        svc.saveDefaultDailyPlan(bad as Parameters<typeof svc.saveDefaultDailyPlan>[0], 0),
      ).rejects.toSatisfy((e: unknown) => e instanceof DefaultDailyPlanError && e.code === 'invalid-input');
    }
    await expect(
      svc.saveDefaultDailyPlan(
        { defaultTargets: null, applyToToday: false, expectedStudyDate: '2028-02-28' },
        -1,
      ),
    ).rejects.toSatisfy((e: unknown) => e instanceof DefaultDailyPlanError && e.code === 'invalid-input');

    expect(await snapshotAll16Stores(database)).toEqual(before);
  });
});

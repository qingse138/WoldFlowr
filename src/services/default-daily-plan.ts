import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { trackAppWrite } from '../lib/app-writes';
import { now } from '../lib/clock';
import { defaultRecallTargets } from '../lib/recall-policy';
import { studyDateAt } from '../lib/study-day';
import type { DailyTargets, StudyDate } from '../types';
import { readDataGeneration, runDataWrite, type DataGeneration } from './data-generation';
import { readAppSettings } from './settings';

export const systemDefaultDailyTargets: Readonly<DailyTargets> = Object.freeze({
  ...defaultRecallTargets,
  spellingTarget: 0,
});

export type DefaultDailyPlanErrorCode =
  | 'invalid-input'
  | 'study-date-changed'
  | 'default-targets-changed'
  | 'today-plan-changed';

export class DefaultDailyPlanError extends Error {
  constructor(readonly code: DefaultDailyPlanErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'DefaultDailyPlanError';
  }
}

export interface DefaultDailyPlanSnapshot {
  studyDate: StudyDate;
  generation: DataGeneration;
  defaultTargets: DailyTargets | null;
  effectiveDefaultTargets: DailyTargets;
  todayTargets: DailyTargets;
  hasTodayOverride: boolean;
}

export interface SaveDefaultDailyPlanInput {
  /** Target `settings.defaultDailyTargets` (`null` restores system defaults 20 / 100 / 0). */
  defaultTargets: DailyTargets | null;
  /** Explicit user opt-in to also apply the saved default (or system defaults when null) to today. */
  applyToToday: boolean;
  /** Study date captured when the editor snapshot was read. */
  expectedStudyDate: StudyDate;
  /** Optional `settings.defaultDailyTargets` snapshot captured when the editor loaded (conflict detection). */
  expectedDefaultTargets?: DailyTargets | null;
  /** Optional effective today targets captured when the editor loaded (conflict detection when `applyToToday` is true). */
  expectedTodayTargets?: DailyTargets;
}

export interface SaveDefaultDailyPlanResult extends DefaultDailyPlanSnapshot {
  changedDefault: boolean;
  changedToday: boolean;
  preservedTodayOverride: boolean;
}

const STUDY_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isPlainObject(value: unknown): value is Record<PropertyKey, unknown> {
  if (!value || typeof value !== 'object') return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function cloneValidatedTargets(value: unknown): DailyTargets {
  if (!isPlainObject(value)) {
    throw new DefaultDailyPlanError('invalid-input', 'Daily targets must be a plain object.');
  }
  const keys = Reflect.ownKeys(value);
  if (keys.length !== 3) {
    throw new DefaultDailyPlanError('invalid-input', 'Daily targets must contain exact target fields.');
  }
  const newWordTarget = value.newWordTarget;
  const reviewTarget = value.reviewTarget;
  const spellingTarget = value.spellingTarget;
  if (
    !Object.hasOwn(value, 'newWordTarget') ||
    !Object.hasOwn(value, 'reviewTarget') ||
    !Object.hasOwn(value, 'spellingTarget') ||
    !isNonNegativeSafeInteger(newWordTarget) ||
    !isNonNegativeSafeInteger(reviewTarget) ||
    !isNonNegativeSafeInteger(spellingTarget)
  ) {
    throw new DefaultDailyPlanError('invalid-input', 'Daily targets must be non-negative safe integers.');
  }
  return { newWordTarget, reviewTarget, spellingTarget };
}

function cloneNullableValidatedTargets(value: unknown): DailyTargets | null {
  if (value === null) return null;
  return cloneValidatedTargets(value);
}

function sameTargets(a: DailyTargets, b: DailyTargets): boolean {
  return (
    a.newWordTarget === b.newWordTarget &&
    a.reviewTarget === b.reviewTarget &&
    a.spellingTarget === b.spellingTarget
  );
}

function sameNullableTargets(a: DailyTargets | null, b: DailyTargets | null): boolean {
  if (a === null || b === null) return a === b;
  return sameTargets(a, b);
}

function validateSaveInput(input: SaveDefaultDailyPlanInput): {
  defaultTargets: DailyTargets | null;
  applyToToday: boolean;
  expectedStudyDate: StudyDate;
  expectedDefaultTargets?: DailyTargets | null;
  expectedTodayTargets?: DailyTargets;
} {
  if (!isPlainObject(input)) {
    throw new DefaultDailyPlanError('invalid-input', 'Save default daily plan input must be an object.');
  }
  const allowedKeys = new Set<PropertyKey>([
    'defaultTargets',
    'applyToToday',
    'expectedStudyDate',
    'expectedDefaultTargets',
    'expectedTodayTargets',
  ]);
  for (const key of Reflect.ownKeys(input)) {
    if (!allowedKeys.has(key)) {
      throw new DefaultDailyPlanError('invalid-input', `Unknown field: ${String(key)}.`);
    }
  }
  if (typeof input.applyToToday !== 'boolean') {
    throw new DefaultDailyPlanError('invalid-input', 'applyToToday must be a boolean.');
  }
  if (typeof input.expectedStudyDate !== 'string' || !STUDY_DATE_RE.test(input.expectedStudyDate)) {
    throw new DefaultDailyPlanError('invalid-input', 'expectedStudyDate must be a YYYY-MM-DD string.');
  }
  const defaultTargets = cloneNullableValidatedTargets(input.defaultTargets);
  const expectedDefaultTargets =
    input.expectedDefaultTargets === undefined
      ? undefined
      : cloneNullableValidatedTargets(input.expectedDefaultTargets);
  const expectedTodayTargets =
    input.expectedTodayTargets === undefined
      ? undefined
      : cloneValidatedTargets(input.expectedTodayTargets);

  return {
    defaultTargets,
    applyToToday: input.applyToToday,
    expectedStudyDate: input.expectedStudyDate,
    expectedDefaultTargets,
    expectedTodayTargets,
  };
}

export function createDefaultDailyPlanService(database: WordFlowDatabase, clock = now) {
  function getDefaultDailyPlan(): Promise<DefaultDailyPlanSnapshot> {
    return database.transaction(
      'r',
      [database.runtimeState, database.settings, database.dailyPlans],
      async () => {
        const generation = await readDataGeneration(database);
        const settings = await readAppSettings(database);
        const studyDate = studyDateAt(clock(), settings.dayBoundaryMinutes);
        const todayRecord = await database.dailyPlans.get(studyDate);
        const defaultTargets = settings.defaultDailyTargets ? { ...settings.defaultDailyTargets } : null;
        const effectiveDefaultTargets = defaultTargets
          ? { ...defaultTargets }
          : { ...systemDefaultDailyTargets };
        const todayTargets: DailyTargets = todayRecord
          ? {
              newWordTarget: todayRecord.newWordTarget,
              reviewTarget: todayRecord.reviewTarget,
              spellingTarget: todayRecord.spellingTarget,
            }
          : { ...effectiveDefaultTargets };
        return {
          studyDate,
          generation,
          defaultTargets,
          effectiveDefaultTargets,
          todayTargets,
          hasTodayOverride: todayRecord !== undefined,
        };
      },
    );
  }

  const saveDefaultDailyPlan = trackAppWrite(
    async (
      input: SaveDefaultDailyPlanInput,
      generation: DataGeneration = 0,
    ): Promise<SaveDefaultDailyPlanResult> => {
      if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 0) {
        throw new DefaultDailyPlanError('invalid-input', 'generation must be a non-negative safe integer.');
      }
      const validated = validateSaveInput(input);

      return runDataWrite(
        database,
        generation,
        [database.settings, database.dailyPlans],
        async () => {
          const currentSettings = await readAppSettings(database);
          const currentStudyDate = studyDateAt(clock(), currentSettings.dayBoundaryMinutes);

          if (currentStudyDate !== validated.expectedStudyDate) {
            throw new DefaultDailyPlanError('study-date-changed');
          }

          const existingTodayRecord = await database.dailyPlans.get(currentStudyDate);
          const currentDefault = currentSettings.defaultDailyTargets
            ? { ...currentSettings.defaultDailyTargets }
            : null;
          const currentEffectiveDefault: DailyTargets = currentDefault
            ? { ...currentDefault }
            : { ...systemDefaultDailyTargets };
          const currentEffectiveToday: DailyTargets = existingTodayRecord
            ? {
                newWordTarget: existingTodayRecord.newWordTarget,
                reviewTarget: existingTodayRecord.reviewTarget,
                spellingTarget: existingTodayRecord.spellingTarget,
              }
            : { ...currentEffectiveDefault };

          // Reject silent overwrite when another page modified defaultDailyTargets.
          if (
            validated.expectedDefaultTargets !== undefined &&
            !sameNullableTargets(currentDefault, validated.expectedDefaultTargets)
          ) {
            throw new DefaultDailyPlanError('default-targets-changed');
          }

          // When explicitly applying to today, reject unconfirmed overwrite if another page changed today's plan.
          // When NOT applying to today, preserve the other page's latest today plan untouched.
          if (
            validated.applyToToday &&
            validated.expectedTodayTargets !== undefined &&
            !sameTargets(currentEffectiveToday, validated.expectedTodayTargets)
          ) {
            throw new DefaultDailyPlanError('today-plan-changed');
          }

          const nextDefault = validated.defaultTargets ? { ...validated.defaultTargets } : null;
          const nextEffectiveDefault: DailyTargets = nextDefault
            ? { ...nextDefault }
            : { ...systemDefaultDailyTargets };

          const changedDefault = !sameNullableTargets(currentDefault, nextDefault);
          const effectiveDefaultChanged = !sameTargets(currentEffectiveDefault, nextEffectiveDefault);
          const changedToday =
            validated.applyToToday && !sameTargets(currentEffectiveToday, nextEffectiveDefault);
          const preservedTodayOverride =
            !validated.applyToToday &&
            changedDefault &&
            existingTodayRecord === undefined &&
            effectiveDefaultChanged;

          if (changedDefault) {
            await database.settings.put({
              ...currentSettings,
              defaultDailyTargets: nextDefault,
            });
          }

          if (changedToday) {
            await database.dailyPlans.put({
              studyDate: currentStudyDate,
              ...nextEffectiveDefault,
            });
          } else if (preservedTodayOverride) {
            await database.dailyPlans.put({
              studyDate: currentStudyDate,
              ...currentEffectiveToday,
            });
          }

          const finalTodayTargets = changedToday ? { ...nextEffectiveDefault } : { ...currentEffectiveToday };
          const hasTodayOverride =
            existingTodayRecord !== undefined || changedToday || preservedTodayOverride;

          return {
            studyDate: currentStudyDate,
            generation,
            defaultTargets: nextDefault ? { ...nextDefault } : null,
            effectiveDefaultTargets: { ...nextEffectiveDefault },
            todayTargets: finalTodayTargets,
            hasTodayOverride,
            changedDefault,
            changedToday,
            preservedTodayOverride,
          };
        },
      );
    },
  );

  return { getDefaultDailyPlan, saveDefaultDailyPlan };
}

export const { getDefaultDailyPlan, saveDefaultDailyPlan } = createDefaultDailyPlanService(db);

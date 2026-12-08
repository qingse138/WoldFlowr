import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { now } from '../lib/clock';
import { defaultRecallTargets, recallDayProgress, recallSource } from '../lib/recall-policy';
import { studyDateAt } from '../lib/study-day';
import type { AppSettings, DailyTargets, RecallTask, StudyDate } from '../types';
import { readAppSettings } from './settings';

type RecallTargets = Pick<DailyTargets, 'newWordTarget' | 'reviewTarget'>;

export interface DailyRecallPlan {
  studyDate: StudyDate;
  targets: RecallTargets;
  completed: Record<RecallTask, number>;
  remaining: Record<'new' | 'review', number>;
}

export class DailyRecallPlanError extends Error {
  constructor(readonly code: 'invalid-input' | 'study-date-changed') {
    super(code);
    this.name = 'DailyRecallPlanError';
  }
}

export function recallDayTables(database: WordFlowDatabase) {
  return [database.dailyPlans, database.recallReviews, database.settings];
}

async function readTargets(database: WordFlowDatabase, settings: AppSettings, studyDate: StudyDate): Promise<DailyTargets> {
  return await database.dailyPlans.get(studyDate) ?? settings.defaultDailyTargets ?? {
    ...defaultRecallTargets, spellingTarget: 0,
  };
}

async function readPlanProgress(database: WordFlowDatabase, studyDate: StudyDate, targets: DailyTargets) {
  const rows = await database.recallReviews.where('studyDate').equals(studyDate).toArray();
  const { done, completed } = recallDayProgress(rows.filter(row =>
    row.task === 'earlyReview' || recallSource(row.sessionId, row.task) === 'daily'));
  const { newWordTarget, reviewTarget } = targets;
  const plan: DailyRecallPlan = {
    studyDate, targets: { newWordTarget, reviewTarget }, completed,
    remaining: {
      new: Math.max(0, newWordTarget - completed.new),
      review: Math.max(0, reviewTarget - completed.review),
    },
  };
  return { plan, done };
}

/** Read in a caller-owned transaction on the day tables. */
export async function readRecallDay(database: WordFlowDatabase, settings: AppSettings, at: Date) {
  const studyDate = studyDateAt(at, settings.dayBoundaryMinutes);
  return readPlanProgress(database, studyDate, await readTargets(database, settings, studyDate));
}

function validateChanges(patch: Partial<RecallTargets>): Partial<RecallTargets> {
  if (!patch || typeof patch !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(patch))) {
    throw new DailyRecallPlanError('invalid-input');
  }
  const changes = { ...patch };
  for (const key of Reflect.ownKeys(changes)) {
    if (key !== 'newWordTarget' && key !== 'reviewTarget') throw new DailyRecallPlanError('invalid-input');
    const value = changes[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      throw new DailyRecallPlanError('invalid-input');
    }
  }
  return changes;
}

export function createDailyRecallPlanService(database: WordFlowDatabase, clock = now) {
  function getDailyRecallPlan(): Promise<DailyRecallPlan> {
    return database.transaction('r', recallDayTables(database), async () => {
      const { plan } = await readRecallDay(database, await readAppSettings(database), clock());
      return plan;
    });
  }

  async function updateDailyRecallPlan(patch: Partial<RecallTargets>, expectedStudyDate?: StudyDate): Promise<DailyRecallPlan> {
    const changes = validateChanges(patch);
    return database.transaction('rw', recallDayTables(database), async () => {
      const settings = await readAppSettings(database);
      const studyDate = studyDateAt(clock(), settings.dayBoundaryMinutes);
      if (expectedStudyDate !== undefined && expectedStudyDate !== studyDate) {
        throw new DailyRecallPlanError('study-date-changed');
      }
      const targets = { ...await readTargets(database, settings, studyDate), ...changes };
      if (Object.keys(changes).length) await database.dailyPlans.put({ ...targets, studyDate });
      return (await readPlanProgress(database, studyDate, targets)).plan;
    });
  }

  return { getDailyRecallPlan, updateDailyRecallPlan };
}

export const { getDailyRecallPlan, updateDailyRecallPlan } = createDailyRecallPlanService(db);

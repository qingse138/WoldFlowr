import { liveQuery } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { runDataWrite, type DataGeneration } from './data-generation';
import { defaultRetention, validRetention } from '../lib/recall-policy';
import { defaultBoundaryMinutes } from '../lib/study-day';
import type { AppSettings } from '../types';

const defaultSettings: Readonly<AppSettings> = Object.freeze({
  id: 'app',
  activeWordbookId: null,
  reviewAcrossWordbooks: false,
  defaultDailyTargets: null,
  desiredRetention: defaultRetention,
  dayBoundaryMinutes: defaultBoundaryMinutes,
  pronunciation: 'en-GB',
  theme: 'system',
  backupReminderDays: 7,
  lastBackupAt: null,
});

export type AppSettingsPatch = Partial<Pick<AppSettings,
  'reviewAcrossWordbooks' | 'defaultDailyTargets' | 'desiredRetention' |
  'dayBoundaryMinutes' | 'pronunciation' | 'theme' | 'backupReminderDays'
>>;

export class SettingsError extends Error {
  readonly code = 'invalid-input';

  constructor(message: string) {
    super(message);
    this.name = 'SettingsError';
  }
}

/** Shared read for services that already own a transaction on the settings store. */
export async function readAppSettings(database: WordFlowDatabase): Promise<AppSettings> {
  return { ...defaultSettings, ...await database.settings.get('app') };
}

function isObject(value: unknown): value is Record<PropertyKey, unknown> {
  if (!value || typeof value !== 'object') return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isIntegerInRange(value: unknown, minimum: number, maximum = Number.MAX_SAFE_INTEGER): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function isDailyTargets(value: unknown): boolean {
  return value === null || (
    isObject(value) && Reflect.ownKeys(value).length === 3 &&
    ['newWordTarget', 'reviewTarget', 'spellingTarget'].every(
      (key) => Object.hasOwn(value, key) && isIntegerInRange(value[key], 0),
    )
  );
}

const validators = {
  reviewAcrossWordbooks: (value: unknown) => typeof value === 'boolean',
  defaultDailyTargets: isDailyTargets,
  desiredRetention: validRetention,
  dayBoundaryMinutes: (value: unknown) => isIntegerInRange(value, 0, 24 * 60 - 1),
  pronunciation: (value: unknown) => value === 'en-GB' || value === 'en-US',
  theme: (value: unknown) => value === 'light' || value === 'dark' || value === 'system',
  backupReminderDays: (value: unknown) => isIntegerInRange(value, 1),
} satisfies Record<keyof AppSettingsPatch, (value: unknown) => boolean>;

export function createSettingsService(database: WordFlowDatabase) {
  function getSettings(): Promise<AppSettings> {
    return readAppSettings(database);
  }

  async function updateSettings(patch: AppSettingsPatch, generation: DataGeneration = 0): Promise<AppSettings> {
    if (!isObject(patch)) throw new SettingsError('Settings changes must be an object.');

    const changes = { ...patch };
    for (const key of Reflect.ownKeys(changes)) {
      if (!Object.hasOwn(validators, key)) {
        throw new SettingsError(`Unknown or read-only settings field: ${String(key)}.`);
      }
      const field = key as keyof AppSettingsPatch;
      if (!validators[field](changes[field])) {
        throw new SettingsError(`Invalid settings value for ${String(key)}.`);
      }
    }
    if (changes.defaultDailyTargets) changes.defaultDailyTargets = { ...changes.defaultDailyTargets };

    return runDataWrite(database, generation, [database.settings], async () => {
      const current = await readAppSettings(database);
      if (Object.keys(changes).length === 0) return current;
      const settings = { ...current, ...changes };
      await database.settings.put(settings);
      return settings;
    });
  }

  return { getSettings, updateSettings };
}

export const { getSettings, updateSettings } = createSettingsService(db);

export function subscribeSettings(next: (settings: AppSettings) => void, error: (reason: unknown) => void) {
  const subscription = liveQuery(getSettings).subscribe({ next, error });
  return () => subscription.unsubscribe();
}

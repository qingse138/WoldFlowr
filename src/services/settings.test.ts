import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { createSettingsService, type AppSettingsPatch } from './settings';
import { createWordbookService } from './wordbooks';

describe('app settings', () => {
  let database: WordFlowDatabase;
  let service: ReturnType<typeof createSettingsService>;

  beforeEach(() => {
    database = new WordFlowDatabase('settings-service-test');
    service = createSettingsService(database);
  });

  afterEach(async () => {
    await database.delete();
  });

  it('returns defaults without creating a settings row', async () => {
    const settings = await service.getSettings();
    expect(settings).toEqual({
      id: 'app',
      activeWordbookId: null,
      reviewAcrossWordbooks: false,
      defaultDailyTargets: null,
      desiredRetention: 0.9,
      dayBoundaryMinutes: 240,
      pronunciation: 'en-GB',
      theme: 'system',
      backupReminderDays: 7,
      lastBackupAt: null,
    });
    settings.theme = 'dark';
    expect(await service.updateSettings({})).toMatchObject({ theme: 'system' });
    expect(await database.settings.count()).toBe(0);
  });

  it('persists validated changes in one backup-compatible row without altering unrelated fields', async () => {
    const settings = await service.getSettings();
    await database.settings.add({ ...settings, activeWordbookId: 'existing-book', lastBackupAt: 1_000 });
    const patch: AppSettingsPatch = {
      reviewAcrossWordbooks: true,
      defaultDailyTargets: { newWordTarget: 0, reviewTarget: 40, spellingTarget: 10 },
      desiredRetention: 0.95,
      dayBoundaryMinutes: 1439,
      pronunciation: 'en-US',
      theme: 'dark',
      backupReminderDays: 3,
    };
    const updated = await service.updateSettings(patch);
    expect(updated).toEqual({ ...settings, ...patch, activeWordbookId: 'existing-book', lastBackupAt: 1_000 });

    database.close();
    await database.open();
    expect(await service.getSettings()).toEqual(updated);
    expect(await database.settings.toArray()).toEqual([updated]);
    expect(await service.updateSettings({ defaultDailyTargets: null, desiredRetention: 0.8, dayBoundaryMinutes: 0 }))
      .toEqual({ ...updated, defaultDailyTargets: null, desiredRetention: 0.8, dayBoundaryMinutes: 0 });
  });

  it('rejects malformed settings atomically, including readonly fields and incomplete target groups', async () => {
    const current = await service.updateSettings({ theme: 'light' });
    const invalidPatches = [
      null,
      [],
      { id: 'other' },
      { activeWordbookId: 'book' },
      { lastBackupAt: 2 },
      { unknownField: 'value' },
      { theme: 'auto' },
      { theme: undefined },
      { pronunciation: 'en-CA' },
      { reviewAcrossWordbooks: 1 },
      { desiredRetention: Number.NaN },
      { desiredRetention: 0.951 },
      { desiredRetention: 0.799 },
      { dayBoundaryMinutes: -1 },
      { dayBoundaryMinutes: 1440 },
      { dayBoundaryMinutes: 0.5 },
      { backupReminderDays: 0 },
      { backupReminderDays: 2.5 },
      { defaultDailyTargets: { newWordTarget: 1, reviewTarget: 2 } },
      { defaultDailyTargets: { newWordTarget: 1, reviewTarget: 2, spellingTarget: -1 } },
      { defaultDailyTargets: { newWordTarget: 1, reviewTarget: 2, spellingTarget: 0.5 } },
      { defaultDailyTargets: { newWordTarget: Number.MAX_SAFE_INTEGER + 1, reviewTarget: 2, spellingTarget: 3 } },
      { defaultDailyTargets: { newWordTarget: 1, reviewTarget: 2, spellingTarget: 3, otherTarget: 4 } },
      { theme: 'dark', pronunciation: 'unsupported' },
    ];
    for (const patch of invalidPatches) {
      await expect(service.updateSettings(patch as AppSettingsPatch)).rejects.toMatchObject({
        name: 'SettingsError', code: 'invalid-input',
      });
    }
    expect(await service.getSettings()).toEqual(current);
  });

  it('preserves setting changes across simultaneous database connections', async () => {
    const other = new WordFlowDatabase(database.name);
    try {
      await Promise.all([
        service.updateSettings({ theme: 'dark' }),
        createSettingsService(other).updateSettings({ pronunciation: 'en-US' }),
      ]);
      expect(await service.getSettings()).toMatchObject({ theme: 'dark', pronunciation: 'en-US' });
      expect(await other.settings.count()).toBe(1);
    } finally {
      other.close();
    }
  });

  it('keeps preferences and active book selection on the same transactional row', async () => {
    const wordbooks = createWordbookService(database);
    await service.updateSettings({ theme: 'dark' });
    const first = await wordbooks.createWordbook('First');
    const second = await wordbooks.createWordbook('Second');
    expect(await service.getSettings()).toMatchObject({ theme: 'dark', activeWordbookId: first.id });

    await Promise.all([
      service.updateSettings({ pronunciation: 'en-US' }),
      wordbooks.setActiveWordbook(second.id),
    ]);
    expect(await service.getSettings()).toMatchObject({
      theme: 'dark', pronunciation: 'en-US', activeWordbookId: second.id,
    });

    await wordbooks.deleteWordbook(second.id);
    expect(await service.getSettings()).toMatchObject({ theme: 'dark', activeWordbookId: first.id });
  });
});

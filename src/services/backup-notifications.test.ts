import { expect, it, vi } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { hasAppWrites, subscribeAppWrites } from '../lib/app-writes';
import { createBackupService, prepareRestore, restoreBackup, subscribeDataRestore, validateBackup } from './backup';
import { getDataGeneration } from './data-generation';
import { createWordbookService } from './wordbooks';

it('isolates a failing restore subscriber and reports the committed restore with a synchronization warning', async () => {
  const source = new WordFlowDatabase('restore-notification-source');
  const book = await createWordbookService(source).createWordbook('Recovered');
  const first = vi.fn(() => { throw new Error('failed view subscriber'); });
  const second = vi.fn();
  const unsubscribeFirst = subscribeDataRestore(first);
  const unsubscribeSecond = subscribeDataRestore(second);
  const unsubscribeWrite = subscribeAppWrites(() => { throw new Error('failed write observer'); });
  try {
    const file = await createBackupService(source).exportBackup();
    const prepared = await prepareRestore(await validateBackup(file.text));
    await expect(restoreBackup(prepared, true)).resolves.toEqual({ status: 'restored', syncWarning: true });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(await db.wordbooks.toArray()).toEqual([book]);
    expect(await getDataGeneration()).toBe(1);
    expect(hasAppWrites()).toBe(false);
  } finally {
    unsubscribeFirst();
    unsubscribeSecond();
    unsubscribeWrite();
    await Promise.all([source.delete(), db.delete()]);
  }
});

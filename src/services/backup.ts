import { userStore, type WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { trackAppWrite } from '../lib/app-writes';
import { now } from '../lib/clock';
import { appRelease } from '../pwa/release';
import type { AppSettings } from '../types';
import type { BackupFile, BackupTables, RestorePreparation, RestoreResult, ValidatedBackup } from '../types/backup';
import { BackupError, backupTableNames, compareBackupSnapshot, decodeBackup, encodeBackup } from './backup-format';
import { DataGenerationError, readDataGeneration, runDataWrite, type DataGeneration } from './data-generation';
import { readAppSettings } from './settings';

export { BackupError } from './backup-format';

export function isBackupReminderDue(settings: Pick<AppSettings, 'lastBackupAt' | 'backupReminderDays'>, at = now()) {
  return settings.lastBackupAt === null || +at - settings.lastBackupAt > settings.backupReminderDays * 86_400_000;
}

export function createBackupService(database: WordFlowDatabase, clock = now, appVersion = appRelease.version) {
  type TableName = keyof BackupTables;
  const table = <Name extends TableName>(name: Name) => database.table<BackupTables[Name][number]>(userStore(name));
  const stores = backupTableNames.map(table);
  const validated = new WeakMap<ValidatedBackup, BackupTables>();
  const prepared = new WeakMap<RestorePreparation, { incoming: BackupTables; localJson: string; generation: DataGeneration }>();
  const issuedExports = new WeakMap<BackupFile, DataGeneration>();

  async function readTables(): Promise<BackupTables> {
    const entries = await Promise.all(backupTableNames.map(async name => [name, await table(name).toArray()] as const));
    return Object.fromEntries(entries) as unknown as BackupTables;
  }

  const readSnapshot = () => database.transaction('r!', [database.runtimeState, ...stores], async () => ({
    generation: await readDataGeneration(database), tables: await readTables(), at: +clock(),
  }));

  async function makeFile(tables: BackupTables, at: number, purpose: 'backup' | 'before-restore'): Promise<BackupFile> {
    const text = await encodeBackup(tables, appVersion, at);
    const date = new Date(at).toISOString().replace(/[:.]/gu, '-');
    return Object.freeze({
      filename: `wordflow-${purpose}-${date}-${crypto.randomUUID().slice(0, 8)}.json`,
      text,
      exportedAt: at,
    });
  }

  async function exportBackup(): Promise<BackupFile> {
    const snapshot = await readSnapshot();
    const file = await makeFile(snapshot.tables, snapshot.at, 'backup');
    issuedExports.set(file, snapshot.generation);
    return file;
  }

  const confirmBackupSaved = trackAppWrite(async (file: BackupFile, confirmed: true): Promise<void> => {
    const generation = issuedExports.get(file);
    if (confirmed !== true || generation === undefined) {
      throw new BackupError('confirmation-required', '请确认已将这份备份文件保存到安全位置。');
    }
    await runDataWrite(database, generation, [database.settings], async () => {
      const settings = await readAppSettings(database);
      if (settings.lastBackupAt === null || file.exportedAt > settings.lastBackupAt) {
        await database.settings.put({ ...settings, lastBackupAt: file.exportedAt });
      }
    });
    issuedExports.delete(file);
  });

  async function validateBackup(text: string): Promise<ValidatedBackup> {
    const { tables, preview } = await decodeBackup(text);
    Object.freeze(preview.counts);
    const result = Object.freeze({ preview: Object.freeze(preview) });
    validated.set(result, tables);
    return result;
  }

  async function makePreparation(incoming: BackupTables, snapshot: Awaited<ReturnType<typeof readSnapshot>>) {
    const result = Object.freeze({ protectionBackup: await makeFile(snapshot.tables, snapshot.at, 'before-restore') });
    prepared.set(result, { incoming, localJson: compareBackupSnapshot(snapshot.tables), generation: snapshot.generation });
    return result;
  }

  async function prepareRestore(backup: ValidatedBackup, expected?: DataGeneration): Promise<RestorePreparation> {
    const incoming = validated.get(backup);
    if (!incoming) throw new BackupError('confirmation-required', '请重新选择并校验备份文件。');
    const snapshot = await readSnapshot();
    if (expected !== undefined && snapshot.generation !== expected) throw new DataGenerationError('generation-changed');
    return makePreparation(incoming, snapshot);
  }

  async function replaceTable<Name extends TableName>(name: Name, data: BackupTables) {
    const store = table(name);
    await store.clear();
    if (data[name].length) await store.bulkAdd(data[name]);
  }

  const restoreBackup = trackAppWrite(async (preparation: RestorePreparation, confirmed: true): Promise<RestoreResult> => {
    const attempt = prepared.get(preparation);
    if (confirmed !== true || !attempt) {
      throw new BackupError('confirmation-required', '请先保存当前数据的保护备份，再确认全量替换。');
    }
    prepared.delete(preparation);
    const stale = await runDataWrite(database, attempt.generation, stores, async () => {
      const local = await readTables();
      // Comparison and replacement hold the same IndexedDB write lock. Hashing
      // happens outside the transaction so the browser cannot auto-commit early.
      if (compareBackupSnapshot(local) !== attempt.localJson) {
        return { tables: local, at: +clock(), generation: attempt.generation };
      }
      if (attempt.generation === Number.MAX_SAFE_INTEGER) throw new DataGenerationError('generation-unavailable');
      await database.runtimeState.put({ id: 'generation', value: attempt.generation + 1 });
      for (const name of backupTableNames) await replaceTable(name, attempt.incoming);
      return null;
    });
    if (stale) return { status: 'confirmation-expired', preparation: await makePreparation(attempt.incoming, stale) };
    return { status: 'restored' };
  });

  return { exportBackup, confirmBackupSaved, validateBackup, prepareRestore, restoreBackup };
}

const backup = createBackupService(db);
export const { exportBackup, confirmBackupSaved, validateBackup, prepareRestore } = backup;

let restoreRevision = 0;
let syncWarning = false;
const restoreListeners = new Set<() => void>();
let restoreChannel: BroadcastChannel | undefined;
const restoreChannelName = 'wordflow:data-restore';

function openRestoreChannel() {
  if (typeof BroadcastChannel !== 'function') return undefined;
  try {
    return new BroadcastChannel(restoreChannelName);
  } catch {
    return undefined;
  }
}

function announceRestore() {
  restoreRevision++;
  let succeeded = true;
  for (const listener of [...restoreListeners]) {
    try {
      listener();
    } catch {
      succeeded = false;
    }
  }
  return succeeded;
}

export const getDataRestoreRevision = () => restoreRevision;
export const getDataRestoreSyncWarning = () => syncWarning;

export function subscribeDataRestore(listener: () => void) {
  if (!restoreChannel) {
    restoreChannel = openRestoreChannel();
    if (restoreChannel) {
      restoreChannel.onmessage = event => {
        if (event.data === 'restored') syncWarning = !announceRestore();
      };
    }
  }
  restoreListeners.add(listener);
  return () => {
    restoreListeners.delete(listener);
    if (!restoreListeners.size) {
      restoreChannel?.close();
      restoreChannel = undefined;
    }
  };
}

export async function restoreBackup(preparation: RestorePreparation, confirmed: true): Promise<RestoreResult> {
  const result = await backup.restoreBackup(preparation, confirmed);
  if (result.status !== 'restored') return result;
  const sender = restoreChannel ?? openRestoreChannel();
  let notified = Boolean(sender);
  try {
    try {
      sender?.postMessage('restored');
    } finally {
      if (sender !== restoreChannel) sender?.close();
    }
  } catch {
    notified = false;
  }
  const listenersSucceeded = announceRestore();
  syncWarning = !notified || !listenersSucceeded;
  return syncWarning ? { ...result, syncWarning: true } : result;
}

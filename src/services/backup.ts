import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { trackAppWrite } from '../lib/app-writes';
import { now } from '../lib/clock';
import { appRelease } from '../pwa/release';
import type { AppSettings } from '../types';
import type { BackupFile, BackupTables, RestorePreparation, RestoreResult, ValidatedBackup } from '../types/backup';
import { BackupError, backupTableNames, canonicalBackupJson, decodeBackup, encodeBackup } from './backup-format';
import { readAppSettings } from './settings';

export { BackupError } from './backup-format';

export function isBackupReminderDue(settings: Pick<AppSettings, 'lastBackupAt' | 'backupReminderDays'>, at = now()) {
  return settings.lastBackupAt === null || +at - settings.lastBackupAt > settings.backupReminderDays * 86_400_000;
}

export function createBackupService(database: WordFlowDatabase, clock = now, appVersion = appRelease.version) {
  type TableName = keyof BackupTables;
  const table = <Name extends TableName>(name: Name) => database.table<BackupTables[Name][number]>(name);
  const stores = backupTableNames.map(table);
  const validated = new WeakMap<ValidatedBackup, BackupTables>();
  const prepared = new WeakMap<RestorePreparation, { incoming: BackupTables; localJson: string }>();
  const issuedExports = new WeakSet<BackupFile>();

  async function readTables(): Promise<BackupTables> {
    const entries = await Promise.all(backupTableNames.map(async name => [name, await table(name).toArray()] as const));
    return Object.fromEntries(entries) as unknown as BackupTables;
  }

  const readSnapshot = () => database.transaction('r!', stores, async () => ({ tables: await readTables(), at: +clock() }));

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
    issuedExports.add(file);
    return file;
  }

  const confirmBackupSaved = trackAppWrite(async (file: BackupFile, confirmed: true): Promise<void> => {
    if (confirmed !== true || !issuedExports.has(file)) {
      throw new BackupError('confirmation-required', '请确认已将这份备份文件保存到安全位置。');
    }
    await database.transaction('rw!', database.settings, async () => {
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
    prepared.set(result, { incoming, localJson: canonicalBackupJson(snapshot.tables) });
    return result;
  }

  async function prepareRestore(backup: ValidatedBackup): Promise<RestorePreparation> {
    const incoming = validated.get(backup);
    if (!incoming) throw new BackupError('confirmation-required', '请重新选择并校验备份文件。');
    return makePreparation(incoming, await readSnapshot());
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
    const stale = await database.transaction('rw!', stores, async () => {
      const local = await readTables();
      // Comparison and replacement hold the same IndexedDB write lock. Hashing
      // happens outside the transaction so the browser cannot auto-commit early.
      if (canonicalBackupJson(local) !== attempt.localJson) return { tables: local, at: +clock() };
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
  restoreListeners.forEach(listener => listener());
}

export const getDataRestoreRevision = () => restoreRevision;

export function subscribeDataRestore(listener: () => void) {
  if (!restoreChannel) {
    restoreChannel = openRestoreChannel();
    if (restoreChannel) {
      restoreChannel.onmessage = event => {
        if (event.data === 'restored') announceRestore();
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
  if (result.status === 'restored') {
    const sender = restoreChannel ?? openRestoreChannel();
    try {
      sender?.postMessage('restored');
    } catch {
      // A notification failure cannot undo the committed IndexedDB transaction.
    } finally {
      if (sender !== restoreChannel) sender?.close();
    }
    announceRestore();
  }
  return result;
}

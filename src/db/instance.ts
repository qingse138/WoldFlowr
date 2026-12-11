import { WordFlowDatabase } from './database';

let migrationAllowed = false;
export const db = new WordFlowDatabase(undefined, import.meta.env.MODE === 'test' ? undefined : () => migrationAllowed);

export async function openWorkspace(allowMigration: boolean, onBlocked: () => void, installedVersion: number | null) {
  if (installedVersion === 20) {
    db.matchInstalledV2Schema();
  }
  migrationAllowed = allowMigration;
  db.on('blocked', onBlocked);
  try {
    await db.open();
  } finally {
    db.on('blocked').unsubscribe(onBlocked);
    migrationAllowed = false;
  }
}

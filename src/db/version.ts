export const databaseName = 'WordFlow';
export const databaseVersion = 3;
// Dexie multiplies its schema version by ten for IndexedDB.
export const nativeDatabaseVersion = databaseVersion * 10;

export async function workspaceVersion(factory: IDBFactory = indexedDB): Promise<number | null> {
  const databases = await factory.databases();
  const existing = databases.find(entry => entry.name === databaseName);
  if (!existing) return null;
  if (typeof existing.version !== 'number') throw new Error('Missing native WordFlow database version');
  return existing.version;
}

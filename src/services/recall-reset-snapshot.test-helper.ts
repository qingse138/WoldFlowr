import { type WordFlowDatabase, userStore, userTableNames } from '../db/database';

export async function snapshot16(db: WordFlowDatabase) {
  const names = [...userTableNames.map(userStore), 'runtimeState4', 'dictionary', 'dictionaryImports'];
  return db.transaction('r', names, async () => Object.fromEntries(await Promise.all(
    names.map(async name => [name, await db.table(name).toArray()] as const),
  )));
}

import { Dexie } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import type { DictionaryImportError } from './dictionary-init';

export type LocalDictionaryStats =
  | { status: 'available'; activeVersion: string; entryCount: number }
  | { status: 'unavailable'; activeVersion: null; entryCount: null }
  | { status: 'unknown'; activeVersion: null; entryCount: null; error: DictionaryImportError };

/** Read the active dictionary version and its exact local entry count in one read-only transaction. */
export function createLocalDictionaryStatsService(database: WordFlowDatabase) {
  async function getLocalDictionaryStats(): Promise<LocalDictionaryStats> {
    try {
      return await database.transaction('r', database.dictionaryImports, database.dictionary, async () => {
        const activeVersion = (await database.dictionaryImports.get('builtin'))?.activeVersion ?? null;
        if (activeVersion === null) {
          return { status: 'unavailable' as const, activeVersion: null, entryCount: null };
        }
        const entryCount = await database.dictionary
          .where('[version+id]')
          .between([activeVersion, Dexie.minKey], [activeVersion, Dexie.maxKey], true, true)
          .count();
        return { status: 'available' as const, activeVersion, entryCount };
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        status: 'unknown',
        activeVersion: null,
        entryCount: null,
        error: { code: 'storage', message },
      };
    }
  }

  return { getLocalDictionaryStats };
}

export const { getLocalDictionaryStats } = createLocalDictionaryStatsService(db);

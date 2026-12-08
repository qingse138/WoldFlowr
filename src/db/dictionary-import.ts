import { createWordId, normalizeWordForMatch } from '../lib/word-identity';
import type { DictionaryEntry } from '../types';
import type { WordFlowDatabase } from './database';

interface ExpectedShard {
  id: string;
  entryCount: number;
}

/** Device-local state. User backup and restore exclude this table and dictionary rows. */
export interface DictionaryImportState {
  id: 'builtin';
  activeVersion: string | null;
  pending: {
    version: string;
    shards: ExpectedShard[];
    completedShardIds: string[];
  } | null;
}

type ShardEntry = Omit<DictionaryEntry, 'id' | 'normalizedWord'>;

/** Persist one validated shard and its checkpoint in the same write transaction. */
export async function commitDictionaryShard(
  db: WordFlowDatabase,
  version: string,
  shardId: string,
  entries: readonly ShardEntry[],
): Promise<void> {
  await db.transaction('rw', db.dictionary, db.dictionaryImports, async () => {
    const state = await db.dictionaryImports.get('builtin');
    if (!state?.pending || state.pending.version !== version || state.activeVersion === version) {
      throw new Error(`Dictionary version is not pending: ${version}`);
    }
    const { pending } = state;
    const shard = pending.shards.find(({ id }) => id === shardId);
    if (!shard) {
      throw new Error(`Unexpected dictionary shard: ${shardId}`);
    }
    if (pending.completedShardIds.includes(shardId)) {
      return;
    }
    if (entries.length !== shard.entryCount) {
      throw new Error(`Unexpected entry count for dictionary shard: ${shardId}`);
    }

    await db.dictionary.bulkAdd(entries.map((entry) => ({
      ...entry,
      version,
      id: createWordId(entry.word),
      normalizedWord: normalizeWordForMatch(entry.word),
    })));
    await db.dictionaryImports.put({
      ...state,
      pending: { ...pending, completedShardIds: [...pending.completedShardIds, shardId] },
    });
  });
}

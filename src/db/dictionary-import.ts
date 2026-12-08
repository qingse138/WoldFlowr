import { Dexie } from 'dexie';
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

export type ShardEntry = Omit<DictionaryEntry, 'id' | 'normalizedWord'>;

export class DictionaryImportSuperseded extends Error {}

export class DictionaryCheckpointMismatch extends Error {}

function versionRows(db: WordFlowDatabase, version: string) {
  return db.dictionary
    .where('[version+id]')
    .between([version, Dexie.minKey], [version, Dexie.maxKey], true, true);
}

/** Select or resume a pending version without replacing work started by another tab. */
export function stageDictionaryVersion(
  db: WordFlowDatabase,
  beforeFetch: DictionaryImportState | undefined,
  version: string,
  shards: ExpectedShard[],
): Promise<DictionaryImportState> {
  return db.transaction('rw', db.dictionary, db.dictionaryImports, async () => {
    const current = await db.dictionaryImports.get('builtin');
    if (current?.activeVersion === version) {
      return current;
    }
    const pending = current?.pending;
    if (current && pending?.version === version) {
      const compatible = pending.shards.length === shards.length && shards.every(({ id, entryCount }, index) => (
        pending.shards[index].id === id && pending.shards[index].entryCount === entryCount
      ));
      if (!compatible) {
        throw new DictionaryCheckpointMismatch('Pending dictionary version has a different manifest.');
      }
      return current;
    }
    if (current?.activeVersion !== beforeFetch?.activeVersion ||
        current?.pending?.version !== beforeFetch?.pending?.version) {
      throw new DictionaryImportSuperseded('Another dictionary import changed the pending or active version.');
    }

    // The target may have orphaned rows from an earlier, abandoned attempt.
    await versionRows(db, version).delete();
    const state: DictionaryImportState = {
      id: 'builtin',
      activeVersion: current?.activeVersion ?? null,
      pending: { version, shards, completedShardIds: [] },
    };
    await db.dictionaryImports.put(state);
    return state;
  });
}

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
      throw new DictionaryImportSuperseded(`Dictionary version is not pending: ${version}`);
    }
    const { pending } = state;
    const shard = pending.shards.find(({ id }) => id === shardId);
    if (!shard) {
      throw new DictionaryCheckpointMismatch(`Unexpected dictionary shard: ${shardId}`);
    }
    if (pending.completedShardIds.includes(shardId)) {
      return;
    }
    if (entries.length !== shard.entryCount) {
      throw new DictionaryCheckpointMismatch(`Unexpected entry count for dictionary shard: ${shardId}`);
    }

    const writeBatchSize = 500;
    for (let start = 0; start < entries.length; start += writeBatchSize) {
      await db.dictionary.bulkAdd(entries.slice(start, start + writeBatchSize).map((entry) => ({
        ...entry,
        version,
        id: createWordId(entry.word),
        normalizedWord: normalizeWordForMatch(entry.word),
      })));
    }
    await db.dictionaryImports.put({
      ...state,
      pending: { ...pending, completedShardIds: [...pending.completedShardIds, shardId] },
    });
  });
}

export async function activateDictionaryVersion(
  db: WordFlowDatabase,
  version: string,
): Promise<DictionaryImportState> {
  const result = await db.transaction('rw', db.dictionary, db.dictionaryImports, async () => {
    const state = await db.dictionaryImports.get('builtin');
    if (state?.activeVersion === version) {
      return state;
    }

    const pending = state?.pending;
    if (!state || pending?.version !== version) {
      throw new DictionaryImportSuperseded(`Dictionary version is not pending: ${version}`);
    }
    const completed = new Set(pending.completedShardIds);
    const expectedCount = pending.shards.reduce((count, shard) => count + shard.entryCount, 0);
    if (completed.size !== pending.shards.length ||
        !pending.shards.every(({ id }) => completed.has(id)) ||
        await versionRows(db, version).count() !== expectedCount) {
      // A subsequent attempt can rebuild this version if its saved checkpoint is inconsistent.
      await db.dictionaryImports.put({ ...state, pending: null });
      return null;
    }

    const active: DictionaryImportState = { id: 'builtin', activeVersion: version, pending: null };
    await db.dictionaryImports.put(active);
    return active;
  });
  if (result === null) {
    throw new Error('Dictionary version is incomplete: ' + version);
  }
  return result;
}

/** Re-read the protected versions in every transaction so cleanup can resume after interruption. */
export function cleanDictionaryBatch(db: WordFlowDatabase): Promise<number> {
  return db.transaction('rw', db.dictionary, db.dictionaryImports, async () => {
    const state = await db.dictionaryImports.get('builtin');
    if (!state?.activeVersion) {
      return 0;
    }

    const [first, second] = state.pending
      ? [state.activeVersion, state.pending.version].sort()
      : [state.activeVersion];
    const index = db.dictionary.where('[version+id]');
    // Query only the gaps between protected versions using native key ranges.
    const ranges = [index.below([first, Dexie.minKey])];
    if (second && second !== first) {
      ranges.push(index.between([first, Dexie.maxKey], [second, Dexie.minKey], false, false));
    }
    ranges.push(index.above([second ?? first, Dexie.maxKey]));

    for (const range of ranges) {
      const staleKeys = await range.limit(500).primaryKeys();
      if (staleKeys.length > 0) {
        await db.dictionary.bulkDelete(staleKeys);
        return staleKeys.length;
      }
    }
    return 0;
  });
}

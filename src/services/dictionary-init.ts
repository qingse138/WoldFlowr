import { liveQuery } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import {
  activateDictionaryVersion,
  cleanDictionaryBatch,
  commitDictionaryShard,
  DictionaryCheckpointMismatch,
  DictionaryImportSuperseded,
  stageDictionaryVersion,
  type DictionaryImportState,
  type ShardEntry,
} from '../db/dictionary-import';
import { db } from '../db/instance';
import { createLocalDictionaryStatsService, type LocalDictionaryStats } from './dictionary-local-stats';

export { createLocalDictionaryStatsService, getLocalDictionaryStats, type LocalDictionaryStats } from './dictionary-local-stats';

interface ShardDescriptor {
  id: string;
  path: string;
  entryCount: number;
  sha256: string;
  bytes: number;
}

interface DictionaryManifest {
  version: string;
  totalEntries: number;
  shards: ShardDescriptor[];
}

export interface DictionaryImportError {
  code: 'network' | 'manifest' | 'shard' | 'storage' | 'environment';
  message: string;
}

export type DictionaryLocalAvailability =
  | { status: 'available'; activeVersion: string }
  | { status: 'unavailable'; activeVersion: null }
  | { status: 'unknown'; activeVersion: null; error: DictionaryImportError };

export type DictionaryAvailability =
  | { status: 'checking'; activeVersion: null }
  | DictionaryLocalAvailability;

export type DictionaryImportResult =
  | {
    status: 'ready';
    activeVersion: string;
    updateError?: DictionaryImportError;
    cleanupError?: DictionaryImportError;
  }
  | { status: 'superseded'; activeVersion: string | null }
  | { status: 'failed'; activeVersion: null; error: DictionaryImportError };

/** Progress of the update attempt. Use local availability to decide whether lookups can run. */
export interface DictionaryImportProgress {
  phase: 'idle' | 'manifest' | 'importing' | 'retrying' | 'verifying' | 'cleaning' | 'ready' | 'failed' | 'superseded';
  version: string | null;
  activeVersion: string | null;
  totalEntries: number;
  completedEntries: number;
  totalShards: number;
  completedShards: number;
  shardId: string | null;
  attempt: number | null;
  error?: DictionaryImportError;
}

export interface DictionaryInitializerOptions {
  baseUrl?: string;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** Total attempts per resource, including the initial request. */
  retryAttempts?: number;
  retryDelayMs?: number;
}

class ImportError extends Error {
  constructor(
    readonly code: DictionaryImportError['code'],
    message: string,
    readonly retryable = false,
  ) {
    super(message);
  }
}

const initialProgress: DictionaryImportProgress = {
  phase: 'idle',
  version: null,
  activeVersion: null,
  totalEntries: 0,
  completedEntries: 0,
  totalShards: 0,
  completedShards: 0,
  shardId: null,
  attempt: null,
  error: undefined,
};

const maxManifestBytes = 1024 * 1024;
const maxShardBytes = 32 * 1024 * 1024;
const safeIdentifier = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const safeShardPath = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.json$/;
const sha256Hex = /^[a-f0-9]{64}$/;
const stringFields = ['phonetic', 'translation', 'definition', 'partOfSpeech'];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isShardDescriptor(value: unknown): value is ShardDescriptor {
  return isObject(value) &&
    typeof value.id === 'string' && safeIdentifier.test(value.id) &&
    typeof value.path === 'string' && safeShardPath.test(value.path) && value.path !== 'manifest.json' &&
    typeof value.sha256 === 'string' && sha256Hex.test(value.sha256) &&
    isPositiveInteger(value.entryCount) &&
    isPositiveInteger(value.bytes) && value.bytes <= maxShardBytes;
}

function isShardEntry(value: unknown): value is ShardEntry {
  return isObject(value) &&
    typeof value.word === 'string' && value.word.length > 0 && value.word === value.word.trim().normalize('NFC') &&
    stringFields.every((field) => typeof value[field] === 'string') &&
    Array.isArray(value.inflections) && value.inflections.every((item: unknown) =>
      isObject(item) && typeof item.label === 'string' && typeof item.form === 'string'
    ) &&
    Array.isArray(value.tags) && value.tags.every((item: unknown) => typeof item === 'string') &&
    typeof value.collins === 'number' && Number.isSafeInteger(value.collins) && value.collins >= 0 &&
    typeof value.oxford === 'boolean';
}

function parseJson(bytes: ArrayBuffer, code: 'manifest' | 'shard', source: string): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new ImportError(code, `Invalid UTF-8 JSON in ${source}.`);
  }
}

function readManifest(bytes: ArrayBuffer): DictionaryManifest {
  const invalidManifest = 'Invalid dictionary manifest.';
  if (bytes.byteLength > maxManifestBytes) {
    throw new ImportError('manifest', invalidManifest);
  }
  const manifest = parseJson(bytes, 'manifest', 'manifest.json');
  if (!isObject(manifest) || typeof manifest.version !== 'string' || !safeIdentifier.test(manifest.version) ||
      !isPositiveInteger(manifest.totalEntries) || !Array.isArray(manifest.shards) ||
      manifest.shards.length === 0 || !manifest.shards.every(isShardDescriptor)) {
    throw new ImportError('manifest', invalidManifest);
  }

  const shards: ShardDescriptor[] = manifest.shards;
  if (new Set(shards.map(({ id }) => id)).size !== shards.length ||
      new Set(shards.map(({ path }) => path)).size !== shards.length ||
      shards.reduce((count, shard) => count + shard.entryCount, 0) !== manifest.totalEntries) {
    throw new ImportError('manifest', 'Dictionary manifest contains duplicate shards or inconsistent counts.');
  }
  return { version: manifest.version, totalEntries: manifest.totalEntries, shards };
}

async function readShard(bytes: ArrayBuffer, shard: ShardDescriptor): Promise<ShardEntry[]> {
  if (bytes.byteLength !== shard.bytes) {
    throw new ImportError('shard', `Unexpected byte count in ${shard.path}.`);
  }
  if (!globalThis.crypto?.subtle) {
    throw new ImportError('environment', 'Dictionary verification requires HTTPS or localhost.');
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (hash !== shard.sha256) {
    throw new ImportError('shard', `Incorrect SHA-256 for ${shard.path}.`);
  }

  const entries = parseJson(bytes, 'shard', shard.path);
  if (!Array.isArray(entries) || entries.length !== shard.entryCount || !entries.every(isShardEntry)) {
    throw new ImportError('shard', `Invalid dictionary entries in ${shard.path}.`);
  }
  return entries;
}

/** Bind the existing checkpoint key to the validated payload, even across reloads. */
function checkpointId(shard: ShardDescriptor): string {
  return JSON.stringify([shard.id, shard.path, shard.sha256, shard.bytes]);
}

function reportError(error: unknown): DictionaryImportError {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof ImportError) {
    return { code: error.code, message };
  }
  if (error instanceof DictionaryCheckpointMismatch) {
    return { code: 'manifest', message };
  }
  return { code: 'storage', message };
}

export function createDictionaryInitializer(
  database: WordFlowDatabase,
  options: DictionaryInitializerOptions = {},
) {
  const baseUrl = options.baseUrl ?? import.meta.env.BASE_URL;
  const directory = `${baseUrl.replace(/\/$/, '')}/dict/`;
  const load = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const retryAttempts = options.retryAttempts ?? 3;
  const retryDelayMs = options.retryDelayMs ?? 250;
  if (!isPositiveInteger(retryAttempts) || retryAttempts > 5 ||
      !Number.isFinite(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 5_000) {
    throw new RangeError('Dictionary retry attempts must be 1–5 and delay 0–5000 ms.');
  }

  type Listener = (value: Readonly<DictionaryImportProgress>) => void;
  const listeners = new Set<Listener>();
  let progress: Readonly<DictionaryImportProgress> = Object.freeze({ ...initialProgress });
  let inFlight: Promise<DictionaryImportResult> | undefined;

  function notify<T>(listener: (value: Readonly<T>) => void, value: Readonly<T>) {
    try {
      listener(value);
    } catch {
      // A subscriber cannot interrupt a download or roll back a database transaction.
    }
  }

  function publish(update: Partial<DictionaryImportProgress>) {
    progress = Object.freeze({ ...progress, ...update });
    listeners.forEach((listener) => notify(listener, progress));
  }

  function subscribe(listener: Listener): () => void {
    listeners.add(listener);
    notify(listener, progress);
    return () => listeners.delete(listener);
  }

  async function getActiveVersion(): Promise<string | null> {
    return (await database.dictionaryImports.get('builtin'))?.activeVersion ?? null;
  }

  async function getAvailability(): Promise<DictionaryLocalAvailability> {
    try {
      const activeVersion = await getActiveVersion();
      return activeVersion === null
        ? { status: 'unavailable', activeVersion }
        : { status: 'available', activeVersion };
    } catch (error) {
      return { status: 'unknown', activeVersion: null, error: reportError(error) };
    }
  }

  const localStatsService = createLocalDictionaryStatsService(database);

  function getLocalStats(): Promise<LocalDictionaryStats> {
    return localStatsService.getLocalDictionaryStats();
  }

  function subscribeAvailability(listener: (value: Readonly<DictionaryAvailability>) => void): () => void {
    let last: Readonly<DictionaryAvailability> = Object.freeze({ status: 'checking', activeVersion: null });
    notify(listener, last);
    const subscription = liveQuery(getAvailability).subscribe((value) => {
      if (value.status !== 'unknown' && value.status === last.status && value.activeVersion === last.activeVersion) {
        return;
      }
      last = Object.freeze(value);
      notify(listener, last);
    });
    return () => subscription.unsubscribe();
  }

  async function observedActiveVersion(): Promise<string | null> {
    try {
      return await getActiveVersion();
    } catch {
      return progress.activeVersion;
    }
  }

  async function fetchBytes(path: string, signal: AbortSignal): Promise<ArrayBuffer> {
    let response: Response;
    try {
      response = await load(directory + path, {
        cache: path === 'manifest.json' ? 'no-store' : 'no-cache',
        signal,
      });
    } catch {
      throw new ImportError('network', `Failed to fetch dictionary resource ${path}.`, true);
    }
    if (!response.ok) {
      const retryable = [408, 425, 429].includes(response.status) || response.status >= 500;
      throw new ImportError('network', `Dictionary resource ${path} returned HTTP ${response.status}.`, retryable);
    }
    try {
      return await response.arrayBuffer();
    } catch {
      throw new ImportError('network', `Could not read dictionary resource ${path}.`, true);
    }
  }

  async function download(path: string, shardId: string | null): Promise<ArrayBuffer> {
    for (let attempt = 1; ; attempt += 1) {
      publish({ phase: shardId === null ? 'manifest' : 'importing', shardId, attempt });
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30_000);
      try {
        return await fetchBytes(path, controller.signal);
      } catch (error) {
        if (!(error instanceof ImportError) || !error.retryable || attempt >= retryAttempts) {
          throw error;
        }
      } finally {
        clearTimeout(timeout);
      }

      publish({ phase: 'retrying' });
      if (retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs * 2 ** (attempt - 1)));
      }
    }
  }

  function publishCheckpoint(manifest: DictionaryManifest, state: DictionaryImportState | undefined) {
    const activeVersion = state?.activeVersion ?? null;
    if (activeVersion === manifest.version) {
      publish({
        activeVersion,
        completedShards: manifest.shards.length,
        completedEntries: manifest.totalEntries,
      });
      return;
    }
    if (state?.pending?.version !== manifest.version) {
      throw new DictionaryImportSuperseded('Another dictionary import replaced the pending version.');
    }
    const completed = new Set(state.pending.completedShardIds);
    const importedShards = manifest.shards.filter((shard) => completed.has(checkpointId(shard)));
    publish({
      activeVersion,
      completedShards: importedShards.length,
      completedEntries: importedShards.reduce((count, shard) => count + shard.entryCount, 0),
    });
  }

  async function finishReady(manifest: DictionaryManifest): Promise<DictionaryImportResult> {
    publish({
      phase: 'cleaning',
      activeVersion: manifest.version,
      completedShards: manifest.shards.length,
      completedEntries: manifest.totalEntries,
      shardId: null,
      attempt: null,
    });
    let cleanupError: DictionaryImportError | undefined;
    try {
      while (await cleanDictionaryBatch(database) > 0) {
        // Each batch commits independently. A later invocation can finish cleanup.
      }
    } catch (error) {
      cleanupError = reportError(error);
    }

    const activeVersion = await observedActiveVersion();
    if (activeVersion !== manifest.version) {
      publish({ phase: 'superseded', activeVersion });
      return { status: 'superseded', activeVersion };
    }
    publish({ phase: 'ready', error: cleanupError });
    return cleanupError
      ? { status: 'ready', activeVersion, cleanupError }
      : { status: 'ready', activeVersion };
  }

  async function run(): Promise<DictionaryImportResult> {
    let manifest: DictionaryManifest | undefined;
    try {
      const beforeFetch = await database.dictionaryImports.get('builtin');
      publish({ ...initialProgress, phase: 'manifest', activeVersion: beforeFetch?.activeVersion ?? null });
      manifest = readManifest(await download('manifest.json', null));
      publish({
        version: manifest.version,
        totalShards: manifest.shards.length,
        totalEntries: manifest.totalEntries,
        phase: 'importing',
        attempt: null,
      });

      const staged = await stageDictionaryVersion(
        database, beforeFetch, manifest.version,
        manifest.shards.map((shard) => ({ id: checkpointId(shard), entryCount: shard.entryCount })),
      );
      publishCheckpoint(manifest, staged);
      if (staged.activeVersion === manifest.version) {
        return await finishReady(manifest);
      }

      const completed = new Set(staged.pending?.completedShardIds);
      for (const shard of manifest.shards) {
        const id = checkpointId(shard);
        if (completed.has(id)) {
          continue;
        }
        const entries = await readShard(await download(shard.path, shard.id), shard);
        await commitDictionaryShard(database, manifest.version, id, entries);
        const current = await database.dictionaryImports.get('builtin');
        publishCheckpoint(manifest, current);
        if (current?.activeVersion === manifest.version) {
          return await finishReady(manifest);
        }
      }

      publish({ phase: 'verifying', shardId: null, attempt: null });
      await activateDictionaryVersion(database, manifest.version);
      return await finishReady(manifest);
    } catch (error) {
      const { activeVersion } = await getAvailability();
      if (error instanceof DictionaryImportSuperseded) {
        if (manifest && activeVersion === manifest.version) {
          return await finishReady(manifest);
        }
        publish({ phase: 'superseded', activeVersion, shardId: null, attempt: null });
        return { status: 'superseded', activeVersion };
      }

      const failure = reportError(error);
      publish({ phase: 'failed', activeVersion, error: failure });
      return activeVersion === null
        ? { status: 'failed', activeVersion, error: failure }
        : { status: 'ready', activeVersion, updateError: failure };
    }
  }

  function initialize(): Promise<DictionaryImportResult> {
    inFlight ??= Promise.resolve().then(run).finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  }

  return { initialize, subscribe, getActiveVersion, getAvailability, subscribeAvailability, getLocalStats };
}

const dictionaryInitializer = createDictionaryInitializer(db);

export const initializeDictionary = dictionaryInitializer.initialize;
export const subscribeDictionaryImport = dictionaryInitializer.subscribe;
export const getActiveDictionaryVersion = dictionaryInitializer.getActiveVersion;
export const getDictionaryAvailability = dictionaryInitializer.getAvailability;
export const subscribeDictionaryAvailability = dictionaryInitializer.subscribeAvailability;

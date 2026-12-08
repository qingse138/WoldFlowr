import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { createWordId } from '../lib/word-identity';
import {
  createDictionaryInitializer, type DictionaryAvailability, type DictionaryImportProgress,
} from './dictionary-init';
import { createDictionaryService } from './dictionary';

function entry(word: string, translation = '') {
  return {
    word, translation, phonetic: '', definition: '', partOfSpeech: '',
    inflections: [], tags: [], collins: 0, oxford: false,
  };
}

function fixtures(version: string, groups: ReadonlyArray<readonly unknown[]>): Map<string, string> {
  const files = new Map<string, string>();
  const shards = groups.map((entries, index) => {
    const id = `shard-${index + 1}`;
    const path = `${id}.json`;
    const body = JSON.stringify(entries);
    files.set(path, body);
    return {
      id,
      path,
      entryCount: entries.length,
      bytes: Buffer.byteLength(body),
      sha256: createHash('sha256').update(body).digest('hex'),
    };
  });
  files.set('manifest.json', JSON.stringify({
    version,
    totalEntries: shards.reduce((total, shard) => total + shard.entryCount, 0),
    shards,
  }));
  return files;
}

function serve(initialFiles: Map<string, string>) {
  let files = initialFiles;
  const requests = vi.fn(async (url: string, _init: RequestInit) => {
    const path = url.split('/').at(-1)!;
    const body = files.get(path);
    return body === undefined ? new Response('', { status: 503 }) : new Response(body);
  });
  return {
    fetch: requests,
    use: (nextFiles: Map<string, string>) => { files = nextFiles; },
    paths: () => requests.mock.calls.map(([url]) => url.split('/').at(-1)),
  };
}

describe('built-in dictionary initialization', () => {
  let database: WordFlowDatabase;

  beforeEach(() => {
    database = new WordFlowDatabase('WordFlow-initializer-test');
  });

  afterEach(async () => {
    await database.delete();
  });

  it('shares an in-flight import, replays progress, preserves case, and rechecks only the manifest when ready', async () => {
    const host = serve(fixtures('first', [[entry('US')], [entry('us')]]));
    const initializer = createDictionaryInitializer(database, { baseUrl: '/WoldFlowr/', fetch: host.fetch });
    const snapshots: Readonly<DictionaryImportProgress>[] = [];
    const unsubscribe = initializer.subscribe((snapshot) => snapshots.push(snapshot));
    initializer.subscribe(() => { throw new Error('Unrelated UI exception'); });

    const first = initializer.initialize();
    expect(initializer.initialize()).toBe(first);
    expect(await first).toEqual({ status: 'ready', activeVersion: 'first' });
    expect(await initializer.getActiveVersion()).toBe('first');
    expect(await database.dictionary.orderBy('[version+id]').primaryKeys()).toEqual([
      ['first', createWordId('US')], ['first', createWordId('us')],
    ]);
    expect(host.fetch).toHaveBeenCalledWith('/WoldFlowr/dict/manifest.json', expect.objectContaining({ cache: 'no-store' }));
    expect(host.paths()).toEqual(['manifest.json', 'shard-1.json', 'shard-2.json']);
    expect(snapshots[0]).toMatchObject({ phase: 'idle', activeVersion: null });
    expect(snapshots).toContainEqual(expect.objectContaining({
      phase: 'importing', completedEntries: 1, totalEntries: 2, completedShards: 1, totalShards: 2,
    }));
    expect(snapshots.at(-1)).toMatchObject({ phase: 'ready', completedEntries: 2, activeVersion: 'first' });
    unsubscribe();
    const lastProgress = vi.fn();
    initializer.subscribe(lastProgress);
    expect(lastProgress).toHaveBeenCalledWith(snapshots.at(-1));

    const snapshotCount = snapshots.length;
    expect(await initializer.initialize()).toEqual({ status: 'ready', activeVersion: 'first' });
    expect(host.paths().slice(3)).toEqual(['manifest.json']);
    expect(snapshots).toHaveLength(snapshotCount);
  });

  it('keeps the local version queryable during offline retries and reports the update failure separately', async () => {
    const host = serve(fixtures('first', [[entry('apple', 'stored translation')]]));
    await createDictionaryInitializer(database, { fetch: host.fetch }).initialize();

    // A newly opened initializer has no cached browser state from the earlier install.
    let finishRequest!: (response: Response) => void;
    const heldResponse = new Promise<Response>((resolve) => { finishRequest = resolve; });
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockRejectedValueOnce(new TypeError('Network unreachable'))
      .mockImplementation(() => heldResponse);
    const updater = createDictionaryInitializer(database, { fetch, retryAttempts: 2, retryDelayMs: 0 });
    const versions: Readonly<DictionaryAvailability>[] = [];
    const snapshots: Readonly<DictionaryImportProgress>[] = [];
    const unsubscribeAvailability = updater.subscribeAvailability((snapshot) => versions.push(snapshot));
    const unsubscribeProgress = updater.subscribe((snapshot) => snapshots.push(snapshot));

    try {
      await expect(updater.getAvailability()).resolves.toEqual({ status: 'available', activeVersion: 'first' });
      expect(fetch).not.toHaveBeenCalled();

      const updating = updater.initialize();
      try {
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
        await expect(createDictionaryService(database).lookupWord('apple')).resolves.toMatchObject({
          kind: 'matched', entry: { dictionary: { translation: 'stored translation' } },
        });
        expect(snapshots).toContainEqual(expect.objectContaining({ phase: 'retrying', activeVersion: 'first' }));
      } finally {
        finishRequest(new Response('', { status: 503 }));
      }

      await expect(updating).resolves.toMatchObject({
        status: 'ready', activeVersion: 'first', updateError: { code: 'network' },
      });
      expect(snapshots.slice(1).every(({ activeVersion }) => activeVersion === 'first')).toBe(true);
      expect(snapshots.at(-1)).toMatchObject({ phase: 'failed', activeVersion: 'first', error: { code: 'network' } });
      expect(versions).toEqual([
        { status: 'checking', activeVersion: null },
        { status: 'available', activeVersion: 'first' },
      ]);
    } finally {
      unsubscribeAvailability();
      unsubscribeProgress();
    }
  });

  it('observes installs on another database connection without starting a network update', async () => {
    const host = serve(fixtures('first', [[entry('apple')]]));
    const owner = new WordFlowDatabase(database.name);
    const fetch = vi.fn();
    const observer = createDictionaryInitializer(database, { fetch });
    const snapshots: Readonly<DictionaryAvailability>[] = [];
    const unsubscribe = observer.subscribeAvailability((snapshot) => snapshots.push(snapshot));

    try {
      await vi.waitFor(() => expect(snapshots.at(-1)).toEqual({ status: 'unavailable', activeVersion: null }));
      const installer = createDictionaryInitializer(owner, { fetch: host.fetch });
      await installer.initialize();
      await vi.waitFor(() => expect(snapshots.at(-1)).toEqual({ status: 'available', activeVersion: 'first' }));

      host.use(fixtures('second', [[entry('apple')]]));
      await installer.initialize();
      await vi.waitFor(() => expect(snapshots.at(-1)).toEqual({ status: 'available', activeVersion: 'second' }));
      expect(snapshots.slice(2).every(({ status }) => status === 'available')).toBe(true);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
      owner.close();
    }
  });

  it('reports an unreadable local dictionary separately from an empty one', async () => {
    const fetch = vi.fn();
    const initializer = createDictionaryInitializer(database, { fetch });
    await expect(initializer.getAvailability()).resolves.toEqual({ status: 'unavailable', activeVersion: null });

    const getImportState = vi.spyOn(database.dictionaryImports, 'get').mockRejectedValue(new Error('Storage could not be read'));
    try {
      await expect(initializer.getAvailability()).resolves.toEqual({
        status: 'unknown', activeVersion: null, error: { code: 'storage', message: 'Storage could not be read' },
      });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      getImportState.mockRestore();
    }
  });

  it('automatically retries a failed download and resumes from the last committed shard after interruption', async () => {
    const files = fixtures('first', [[entry('a')], [entry('b')]]);
    const unavailable = new Map(files);
    unavailable.delete('shard-2.json');
    const host = serve(unavailable);
    const initializer = createDictionaryInitializer(database, { fetch: host.fetch, retryDelayMs: 0 });
    const progress = vi.fn();
    initializer.subscribe(progress);

    expect(await initializer.initialize()).toMatchObject({
      status: 'failed', activeVersion: null, error: { code: 'network' },
    });
    expect(host.paths()).toEqual(['manifest.json', 'shard-1.json', 'shard-2.json', 'shard-2.json', 'shard-2.json']);
    expect(progress).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'retrying', shardId: 'shard-2', attempt: 2, completedShards: 1,
    }));
    expect(await database.dictionary.get(['first', createWordId('a')])).toBeDefined();
    expect((await database.dictionaryImports.get('builtin'))?.pending?.completedShardIds).toHaveLength(1);

    host.use(files);
    const afterRestart = createDictionaryInitializer(database, { fetch: host.fetch });
    expect(await afterRestart.initialize()).toEqual({ status: 'ready', activeVersion: 'first' });
    expect(host.paths().slice(5)).toEqual(['manifest.json', 'shard-2.json']);
  });

  it('keeps the old version and user records when a new shard fails verification, then activates and cleans after retry', async () => {
    const host = serve(fixtures('first', [[entry('a', 'old')]]));
    const initializer = createDictionaryInitializer(database, { fetch: host.fetch });
    expect(await initializer.initialize()).toEqual({ status: 'ready', activeVersion: 'first' });

    const wordId = createWordId('a');
    const note = { wordId, text: 'note', examples: ['example'], updatedAt: 1 };
    const member = { wordId, wordbookId: 'book', position: 0 };
    const custom = { id: wordId, word: 'a', normalizedWord: 'a', translation: 'mine' };
    const fsrs = {
      state: 'review' as const, dueAt: 9, lastReviewAt: 5, stability: 1, difficulty: 2,
      elapsedDays: 1, scheduledDays: 4, learningSteps: 0, reps: 1, lapses: 0,
    };
    const recallCard = { wordId, fsrs, firstLearnedAt: 5, learningCount: 1, reviewCount: 0 };
    const spellingCard = { wordId, fsrs, status: 'correct' as const, consecutiveFirstTryWithoutHints: 1 };
    await database.wordNotes.put(note);
    await database.wordbookMembers.put(member);
    await database.customWords.put(custom);
    await database.recallCards.put(recallCard);
    await database.spellingCards.put(spellingCard);

    const updated = fixtures('second', [[entry('a', 'new')], [entry('b', 'real')]]);
    const corrupt = new Map(updated);
    corrupt.set('shard-2.json', updated.get('shard-2.json')!.replace('real', 'fake'));
    host.use(corrupt);
    expect(await initializer.initialize()).toMatchObject({
      status: 'ready', activeVersion: 'first', updateError: { code: 'shard', message: expect.stringContaining('SHA-256') },
    });
    expect(await database.dictionary.get(['first', wordId])).toMatchObject({ translation: 'old' });
    expect(await database.dictionary.get(['second', createWordId('b')])).toBeUndefined();

    host.use(updated);
    expect(await initializer.initialize()).toEqual({ status: 'ready', activeVersion: 'second' });
    expect(await database.dictionary.get(['second', wordId])).toMatchObject({ translation: 'new' });
    expect(await database.dictionary.get(['first', wordId])).toBeUndefined();
    expect(await database.wordNotes.get(wordId)).toEqual(note);
    expect(await database.wordbookMembers.get(['book', wordId])).toEqual(member);
    expect(await database.customWords.get(wordId)).toEqual(custom);
    expect(await database.recallCards.get(wordId)).toEqual(recallCard);
    expect(await database.spellingCards.get(wordId)).toEqual(spellingCard);
  });

  it('rolls back a failed activation transaction and can activate without downloading committed shards again', async () => {
    const host = serve(fixtures('first', [[entry('a')]]));
    const initializer = createDictionaryInitializer(database, { fetch: host.fetch });
    await initializer.initialize();

    let failActivation = true;
    database.dictionaryImports.hook('updating', (changes) => {
      if (failActivation && 'activeVersion' in changes && changes.activeVersion === 'second') {
        throw new Error('Activation write failed');
      }
    });
    host.use(fixtures('second', [[entry('b')]]));
    expect(await initializer.initialize()).toEqual({
      status: 'ready', activeVersion: 'first', updateError: { code: 'storage', message: 'Activation write failed' },
    });
    expect((await database.dictionaryImports.get('builtin'))?.pending?.completedShardIds).toHaveLength(1);
    expect(await database.dictionary.get(['first', createWordId('a')])).toBeDefined();

    failActivation = false;
    host.fetch.mockClear();
    expect(await initializer.initialize()).toEqual({ status: 'ready', activeVersion: 'second' });
    expect(host.paths()).toEqual(['manifest.json']);
  });

  it('detects missing rows behind a checkpoint and rebuilds the pending version on retry', async () => {
    const host = serve(fixtures('first', [[entry('a')]]));
    const initializer = createDictionaryInitializer(database, { fetch: host.fetch, retryAttempts: 1 });
    await initializer.initialize();

    const updated = fixtures('second', [[entry('b')], [entry('c')]]);
    const partial = new Map(updated);
    partial.delete('shard-2.json');
    host.use(partial);
    await initializer.initialize();
    await database.dictionary.delete(['second', createWordId('b')]);

    host.use(updated);
    expect(await initializer.initialize()).toMatchObject({
      status: 'ready', activeVersion: 'first', updateError: { code: 'storage', message: expect.stringContaining('incomplete') },
    });
    expect((await database.dictionaryImports.get('builtin'))?.pending).toBeNull();
    expect(await database.dictionary.get(['first', createWordId('a')])).toBeDefined();

    host.fetch.mockClear();
    expect(await initializer.initialize()).toEqual({ status: 'ready', activeVersion: 'second' });
    expect(host.paths()).toEqual(['manifest.json', 'shard-1.json', 'shard-2.json']);
    expect(await database.dictionary.toCollection().primaryKeys()).toEqual([
      ['second', createWordId('b')], ['second', createWordId('c')],
    ]);
  });

  it('rejects a mismatched manifest for a partially imported version', async () => {
    const partial = fixtures('first', [[entry('a')], [entry('b')]]);
    partial.delete('shard-2.json');
    const host = serve(partial);
    const initializer = createDictionaryInitializer(database, { fetch: host.fetch, retryAttempts: 1 });
    await initializer.initialize();

    host.use(fixtures('first', [[entry('c')], [entry('b')]]));
    expect(await initializer.initialize()).toMatchObject({
      status: 'failed', activeVersion: null, error: { code: 'manifest' },
    });
    expect(await database.dictionary.toCollection().primaryKeys()).toEqual([['first', createWordId('a')]]);
  });

  it('rejects unsafe shard paths and inconsistent manifest totals before writing any rows', async () => {
    const files = fixtures('first', [[entry('a')]]);
    const host = serve(files);
    const initializer = createDictionaryInitializer(database, { fetch: host.fetch });
    const manifest = JSON.parse(files.get('manifest.json')!);
    files.set('manifest.json', JSON.stringify({ ...manifest, totalEntries: 999 }));
    expect(await initializer.initialize()).toMatchObject({ status: 'failed', error: { code: 'manifest' } });
    manifest.shards[0].path = '../private.json';
    files.set('manifest.json', JSON.stringify(manifest));
    expect(await initializer.initialize()).toMatchObject({ status: 'failed', error: { code: 'manifest' } });

    expect(await database.dictionary.count()).toBe(0);
    expect(await database.dictionaryImports.get('builtin')).toBeUndefined();
    expect(host.paths()).toEqual(['manifest.json', 'manifest.json']);
  });

  it('rejects invalid shard entry values and rolls back a cross-shard duplicate identity', async () => {
    const host = serve(fixtures('invalid-entry', [[{ ...entry('a'), tags: [null] }]]));
    const initializer = createDictionaryInitializer(database, { fetch: host.fetch });
    expect(await initializer.initialize()).toMatchObject({
      status: 'failed', activeVersion: null, error: { code: 'shard' },
    });
    expect(await database.dictionary.count()).toBe(0);

    host.use(fixtures('duplicate', [[entry('a')], [entry('b'), entry('a')]]));
    expect(await initializer.initialize()).toMatchObject({ status: 'failed', activeVersion: null });
    expect(await database.dictionary.toCollection().primaryKeys()).toEqual([['duplicate', createWordId('a')]]);
    expect((await database.dictionaryImports.get('builtin'))?.pending?.completedShardIds).toHaveLength(1);
  });

  it('reports a cleanup failure without rolling back a valid version and resumes cleanup on the next call', async () => {
    const host = serve(fixtures('first', [[entry('a')]]));
    const initializer = createDictionaryInitializer(database, { fetch: host.fetch });
    await initializer.initialize();

    let failCleanup = true;
    database.dictionary.hook('deleting', () => {
      if (failCleanup) {
        throw new Error('Cleanup write failed');
      }
    });
    host.use(fixtures('second', [[entry('b')]]));
    expect(await initializer.initialize()).toEqual({
      status: 'ready', activeVersion: 'second', cleanupError: { code: 'storage', message: 'Cleanup write failed' },
    });
    expect(await database.dictionary.get(['first', createWordId('a')])).toBeDefined();
    expect(await database.dictionary.get(['second', createWordId('b')])).toBeDefined();

    failCleanup = false;
    expect(await initializer.initialize()).toEqual({ status: 'ready', activeVersion: 'second' });
    expect(await database.dictionary.get(['first', createWordId('a')])).toBeUndefined();
  });

  it('preserves the partially imported version while another initializer sees the still-active version', async () => {
    const original = fixtures('first', [[entry('a')]]);
    const variant = fixtures('second', [[entry('b')], [entry('c')]]);
    variant.delete('shard-2.json');
    const host = serve(original);
    const initializer = createDictionaryInitializer(database, { fetch: host.fetch, retryAttempts: 1 });
    await initializer.initialize();
    host.use(variant);
    await initializer.initialize();
    host.use(original);

    expect(await initializer.initialize()).toEqual({ status: 'ready', activeVersion: 'first' });
    expect(await database.dictionary.get(['second', createWordId('b')])).toBeDefined();
    expect((await database.dictionaryImports.get('builtin'))?.pending?.version).toBe('second');
  });

  it('lets two connections install the same version without duplicate rows or errors', async () => {
    const host = serve(fixtures('first', [[entry('a')], [entry('b')]]));
    const first = createDictionaryInitializer(database, { fetch: host.fetch });
    const secondDb = new WordFlowDatabase(database.name);
    try {
      const second = createDictionaryInitializer(secondDb, { fetch: host.fetch });
      expect(await Promise.all([first.initialize(), second.initialize()])).toEqual([
        { status: 'ready', activeVersion: 'first' },
        { status: 'ready', activeVersion: 'first' },
      ]);
    } finally {
      secondDb.close();
    }
    expect(await database.dictionary.count()).toBe(2);
  });

  it('does not let a delayed manifest displace a version installed by another connection', async () => {
    const oldHost = serve(fixtures('first', [[entry('a')]]));
    const oldInitializer = createDictionaryInitializer(database, { fetch: oldHost.fetch });
    await oldInitializer.initialize();

    let release = () => {};
    let entered = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fetching = new Promise<void>((resolve) => { entered = resolve; });
    const delayedHost = serve(fixtures('second', [[entry('b')]]));
    const delayed = createDictionaryInitializer(database, {
      fetch: async (url, init) => {
        entered();
        await gate;
        return delayedHost.fetch(url, init);
      },
    });
    const delayedResult = delayed.initialize();
    await fetching;

    const otherDatabase = new WordFlowDatabase(database.name);
    try {
      const newHost = serve(fixtures('third', [[entry('c')]]));
      const newer = createDictionaryInitializer(otherDatabase, { fetch: newHost.fetch });
      expect(await newer.initialize()).toEqual({ status: 'ready', activeVersion: 'third' });
    } finally {
      otherDatabase.close();
      release();
      await delayedResult;
    }

    expect(await delayedResult).toEqual({ status: 'superseded', activeVersion: 'third' });
    expect(delayedHost.paths()).toEqual(['manifest.json']);
    expect(await database.dictionary.toCollection().primaryKeys()).toEqual([['third', createWordId('c')]]);
  });
});

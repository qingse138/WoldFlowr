import { Dexie } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { prepareCaseKeySearch, prepareCaseKeySearchSync } from '../lib/word-case-prefixes';
import { createWordId, getWordSpelling, matchWordId, normalizeWordForMatch } from '../lib/word-identity';
import type { LearningSession, WordbookId, WordId } from '../types';
import { DataGenerationError, readDataGeneration, type DataGeneration } from './data-generation';
import { wordIdentityTables } from './dictionary-data';
import {
  buildAsciiCaseTrie,
  buildHalfOpenWordIdKeyRange,
  buildMergedWordIdPrefixRanges,
  classifyNonAsciiKeys,
  compareText,
  IS_ASCII,
  isAtOrPastRangeUpper,
  nextAsciiCasingInTrie,
  WORD_ID_PREFIX,
  type AsciiCaseTrie,
  type WordIdPrefixRange,
} from './import-draft-preview-helpers';
import { cleanImportSpellings, WordImportError } from './word-import';
import { requireWordbook, WordbookError } from './wordbook-data';

export interface ImportDraftPreviewOptions {
  /** Expected data generation captured when forming the preview request. */
  expectedGeneration?: DataGeneration;
  /** Optional explicit candidate selections matching WordImportOptions.selections. */
  selections?: ReadonlyMap<string, WordId>;
  /** Optional abort signal to cancel read-only work immediately when caller cancels or leaves. */
  signal?: AbortSignal;
}

export interface ImportDraftPreviewResult {
  wordbookId: WordbookId;
  generation: DataGeneration;
  activeDictionaryVersion: string | null;
  /** Total raw entries passed in (including blank/whitespace-only entries). */
  rawInputCount: number;
  /** Cleaned non-empty valid spellings (= WordImportResult.counts.total). */
  validInputCount: number;
  /** Blank/whitespace-only entries ignored by cleanImportSpellings. */
  ignoredInputCount: number;
  /** Distinct resolved non-ambiguous target WordIds (= addableCount + existingCount). */
  uniqueTargetCount: number;
  /** Distinct new words that would be added to target (= WordImportResult.counts.added). */
  addableCount: number;
  /** Subset of addableCount present in active builtin dictionary (= WordImportResult.counts.matched). */
  matchedAddableCount: number;
  /** Subset of addableCount not in active builtin dictionary (= WordImportResult.counts.unmatched). */
  unmatchedAddableCount: number;
  /** Distinct resolved target WordIds already present in target wordbook. */
  existingCount: number;
  /** Total input occurrences skipped as duplicate (= WordImportResult.counts.duplicate). */
  duplicateInputCount: number;
  /** Total input occurrences requiring manual disambiguation (= WordImportResult.counts.ambiguous). */
  ambiguousInputCount: number;
  /** Distinct cleaned spellings requiring manual disambiguation. */
  ambiguousUniqueCount: number;
}

const SMALL_KEY_LOOKUP_LIMIT = 32;
const KEY_PAGE_SIZE = 4096;
/** Adaptive cursor-to-batch thresholds (unmatched a..z takes <=26 steps/table and stays 100% key-only cursor). */
const CONSECUTIVE_HIT_SWITCH = 6;
const TOTAL_HIT_SWITCH = 10;
const MAX_ASCII_CURSOR_STEPS = 30;
const MAX_NON_ASCII_CURSOR_STEPS = 24;
const ADAPTIVE_BATCH_INITIAL = 1024;
const ADAPTIVE_BATCH_MAX = 2048;
const ADAPTIVE_MIN_MATCHED_TO_CONTINUE = 4;

type RefSourceMode = 'pk' | 'nonUniqueIndex' | 'compound';

function createAbortError(): Error {
  return new DOMException('The import draft preview was aborted.', 'AbortError');
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

function isAbortDerivedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (
    error.name === 'AbortError' ||
    error.name === 'TransactionInactiveError' ||
    error.name === 'InvalidStateError'
  ) {
    return true;
  }
  const inner = (error as { inner?: unknown }).inner;
  return inner instanceof Error && inner !== error && isAbortDerivedError(inner);
}

function normalizeAbortError(error: unknown, signal?: AbortSignal): unknown {
  return signal?.aborted && isAbortDerivedError(error) ? createAbortError() : error;
}

/**
 * Wrap a single native `IDBRequest` in a `Dexie.Promise` with immediate `AbortSignal` settlement
 * and error-bubbling suppression so a rejected/aborted read never aborts a caller-owned outer transaction.
 */
function awaitIdbRequest<T>(
  createRequest: () => IDBRequest<T>,
  errorMessage: string,
  signal?: AbortSignal,
): Promise<T> {
  assertNotAborted(signal);
  return new Dexie.Promise<T>((resolve, reject) => {
    let settled = false;
    const finishResolve = (value: T) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const finishReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    };
    const onAbort = () => finishReject(createAbortError());
    signal?.addEventListener('abort', onAbort, { once: true });

    let req: IDBRequest<T>;
    try {
      req = createRequest();
    } catch (err) {
      finishReject(normalizeAbortError(err, signal));
      return;
    }

    req.onerror = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      finishReject(normalizeAbortError(req.error ?? new Error(errorMessage), signal));
    };
    req.onsuccess = () => {
      if (settled) return;
      if (signal?.aborted) {
        finishReject(createAbortError());
        return;
      }
      finishResolve(req.result);
    };
  });
}

/**
 * Adaptive key-only lookup over a sorted lowercase index (`[version+normalizedWord]` or `normalizedWord`).
 * - Sparse/low-hit path: single jumping key-only cursor skipping unrelated keys via `cursor.continue(nextKey)`.
 * - Dense/high-hit path: switches to key-only `index.getAllKeys(range, batchSize)` (zero values deserialized)
 *   with inclusive boundary overlap to guarantee zero lost duplicate-key variants across pages.
 */
async function scanSortedNormalizedKeys(
  index: IDBIndex,
  sortedKeys: readonly string[],
  keySet: ReadonlySet<string>,
  version: string | null,
  onMatch: (wordId: WordId) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (sortedKeys.length === 0) return;
  assertNotAborted(signal);

  const total = sortedKeys.length;
  const lastKey = sortedKeys[total - 1];
  let idx = 0;

  while (idx < total) {
    assertNotAborted(signal);

    // Phase 1: key-only jumping cursor probe.
    const probe = await new Dexie.Promise<{ done: boolean; resumeIdx: number }>((resolve, reject) => {
      let settled = false;
      const finishResolve = (result: { done: boolean; resumeIdx: number }) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        resolve(result);
      };
      const finishReject = (err: unknown) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      };
      const onAbort = () => finishReject(createAbortError());
      signal?.addEventListener('abort', onAbort, { once: true });

      const range = version !== null
        ? IDBKeyRange.bound([version, sortedKeys[idx]], [version, lastKey])
        : IDBKeyRange.bound(sortedKeys[idx], lastKey);

      let req: IDBRequest<IDBCursor | null>;
      try {
        req = index.openKeyCursor(range);
      } catch (err) {
        finishReject(normalizeAbortError(err, signal));
        return;
      }

      let steps = 0;
      let totalHits = 0;
      let consecutiveHits = 0;

      req.onerror = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        finishReject(normalizeAbortError(req.error ?? new Error('Normalized key scan failed.'), signal));
      };

      req.onsuccess = () => {
        if (settled) return;
        if (signal?.aborted) {
          finishReject(createAbortError());
          return;
        }
        const cursor = req.result;
        if (!cursor) {
          finishResolve({ done: true, resumeIdx: total });
          return;
        }
        const norm = version !== null ? (cursor.key as [string, string])[1] : (cursor.key as string);
        while (idx < total && sortedKeys[idx] < norm) {
          idx++;
        }
        if (idx >= total) {
          finishResolve({ done: true, resumeIdx: total });
          return;
        }

        steps++;
        if (sortedKeys[idx] === norm) {
          const wordId = version !== null
            ? (cursor.primaryKey as [string, WordId])[1]
            : (cursor.primaryKey as WordId);
          onMatch(wordId);
          totalHits++;
          consecutiveHits++;
          if (
            consecutiveHits >= CONSECUTIVE_HIT_SWITCH ||
            totalHits >= TOTAL_HIT_SWITCH ||
            steps >= MAX_ASCII_CURSOR_STEPS
          ) {
            // Switch to key-only batched `getAllKeys` starting at `norm` (inclusive so sibling variants are kept).
            finishResolve({ done: false, resumeIdx: idx });
            return;
          }
          try {
            cursor.continue();
          } catch (err) {
            finishReject(normalizeAbortError(err, signal));
          }
        } else {
          consecutiveHits = 0;
          if (steps >= MAX_ASCII_CURSOR_STEPS) {
            finishResolve({ done: false, resumeIdx: idx });
            return;
          }
          try {
            cursor.continue(version !== null ? [version, sortedKeys[idx]] : sortedKeys[idx]);
          } catch (err) {
            finishReject(normalizeAbortError(err, signal));
          }
        }
      };
    });

    if (probe.done) return;
    idx = probe.resumeIdx;

    // Phase 2: key-only bounded `getAllKeys` batching (zero dictionary/custom values deserialized).
    let batchSize = ADAPTIVE_BATCH_INITIAL;
    while (idx < total) {
      assertNotAborted(signal);
      const startNorm = sortedKeys[idx];
      const range = version !== null
        ? IDBKeyRange.bound([version, startNorm], [version, lastKey])
        : IDBKeyRange.bound(startNorm, lastKey);

      const primaryKeys = await awaitIdbRequest<IDBValidKey[]>(
        () => index.getAllKeys(range, batchSize),
        'Normalized batch key scan failed.',
        signal,
      );
      assertNotAborted(signal);

      if (primaryKeys.length === 0) return;

      let firstNorm = '';
      let lastNorm = '';
      let matchedDistinct = 0;
      let prevMatchedNorm = '';

      for (let i = 0; i < primaryKeys.length; i++) {
        const wordId = (version !== null ? (primaryKeys[i] as [string, WordId])[1] : primaryKeys[i]) as WordId;
        const norm = normalizeWordForMatch(getWordSpelling(wordId));
        if (i === 0) firstNorm = norm;
        lastNorm = norm;
        if (keySet.has(norm)) {
          onMatch(wordId);
          if (norm !== prevMatchedNorm) {
            matchedDistinct++;
            prevMatchedNorm = norm;
          }
        }
      }

      if (primaryKeys.length < batchSize) return;

      // Guard against a hypothetical single normalized key having >= batchSize case variants:
      // fall back to cursor without infinite loop.
      if (lastNorm === firstNorm) {
        await scanSingleNormalizedKeyCursor(index, lastNorm, version, onMatch, signal);
        while (idx < total && sortedKeys[idx] <= lastNorm) {
          idx++;
        }
        break;
      }

      // Advance `idx` to `lastNorm` (inclusive if present so any remaining variants of `lastNorm` are preserved,
      // or directly to the next target > `lastNorm` skipping all non-matching dictionary words in between).
      while (idx < total && sortedKeys[idx] < lastNorm) {
        idx++;
      }
      if (idx >= total) return;

      if (matchedDistinct < ADAPTIVE_MIN_MATCHED_TO_CONTINUE) {
        // Sparse region: return to jumping key-only cursor at the next target.
        break;
      }
      batchSize = matchedDistinct >= 32 ? ADAPTIVE_BATCH_MAX : ADAPTIVE_BATCH_INITIAL;
    }
  }
}

/** Fallback key-only cursor for a single normalized key with >= batchSize distinct case variants. */
function scanSingleNormalizedKeyCursor(
  index: IDBIndex,
  normKey: string,
  version: string | null,
  onMatch: (wordId: WordId) => void,
  signal?: AbortSignal,
): Promise<void> {
  assertNotAborted(signal);
  return new Dexie.Promise<void>((resolve, reject) => {
    let settled = false;
    const finishResolve = () => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolve();
    };
    const finishReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    };
    const onAbort = () => finishReject(createAbortError());
    signal?.addEventListener('abort', onAbort, { once: true });

    const range = version !== null ? IDBKeyRange.only([version, normKey]) : IDBKeyRange.only(normKey);
    let req: IDBRequest<IDBCursor | null>;
    try {
      req = index.openKeyCursor(range);
    } catch (err) {
      finishReject(normalizeAbortError(err, signal));
      return;
    }

    req.onerror = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      finishReject(normalizeAbortError(req.error ?? new Error('Single-key cursor scan failed.'), signal));
    };
    req.onsuccess = () => {
      if (settled) return;
      if (signal?.aborted) {
        finishReject(createAbortError());
        return;
      }
      const cursor = req.result;
      if (!cursor) {
        finishResolve();
        return;
      }
      const wordId = version !== null
        ? (cursor.primaryKey as [string, WordId])[1]
        : (cursor.primaryKey as WordId);
      onMatch(wordId);
      try {
        cursor.continue();
      } catch (err) {
        finishReject(normalizeAbortError(err, signal));
      }
    };
  });
}

/**
 * Fetch a bounded batch of `WordId` values from a reference store/index within `range`.
 * - `pk` (`wordNotes`, `recallCards`, `spellingCards`): 100% key-only `store.getAllKeys` (never reads note/card bodies).
 * - `nonUniqueIndex` (`wordbookMembers.wordId`): 100% key-only `index.getAllKeys` (returns `[wordbookId, wordId]`).
 * - `compound` (`recallReviews`/`spellingReviews` `[wordId+reviewedAt]`): bounded `index.getAll` extracting only `wordId`
 *   (only reached after high-hit density triggers, because IndexedDB `getAllKeys` on a compound index only returns UUID primary keys).
 */
async function fetchRefWordIdBatch(
  source: IDBObjectStore | IDBIndex,
  mode: RefSourceMode,
  range: IDBKeyRange,
  batchSize: number,
  signal?: AbortSignal,
): Promise<WordId[]> {
  if (mode === 'pk') {
    const keys = await awaitIdbRequest<IDBValidKey[]>(
      () => source.getAllKeys(range, batchSize),
      'Reference primary-key batch scan failed.',
      signal,
    );
    return keys as WordId[];
  }
  if (mode === 'nonUniqueIndex') {
    const keys = await awaitIdbRequest<IDBValidKey[]>(
      () => source.getAllKeys(range, batchSize),
      'Reference index-key batch scan failed.',
      signal,
    );
    const out = new Array<WordId>(keys.length);
    for (let i = 0; i < keys.length; i++) {
      out[i] = (keys[i] as [WordbookId, WordId])[1];
    }
    return out;
  }
  const rows = await awaitIdbRequest<Array<{ wordId: WordId }>>(
    () => source.getAll(range, batchSize),
    'Review WordId batch scan failed.',
    signal,
  );
  const out = new Array<WordId>(rows.length);
  for (let i = 0; i < rows.length; i++) {
    out[i] = rows[i].wordId;
  }
  return out;
}

/**
 * Adaptive case-insensitive lookup for ASCII targets over any `WordId` store or index.
 * - Uses an O(L) ASCII case trie (`nextAsciiCasingInTrie`) instead of an O(K*L) per-step loop.
 * - Starts with a key-only jumping cursor so 0-hit / sparse / cancelled queries perform minimal key-only seeks.
 * - When high-hit density triggers (`>= 6` consecutive hits, `>= 10` total hits, or `>= 30` cursor steps), transitions to
 *   trie-guided bounded batches (`getAllKeys` for PK/member stores; bounded `wordId`-only extraction for reviews),
 *   skipping gaps and remaining duplicate timestamps via `nextAsciiCasingInTrie(trie, lastWordId)`, and
 *   automatically reverting to key-only cursor jumping whenever hit density drops.
 */
async function scanCaseInsensitiveAsciiWordIds(
  source: IDBObjectStore | IDBIndex,
  mode: RefSourceMode,
  trie: AsciiCaseTrie,
  asciiKeySet: ReadonlySet<string>,
  minKey: IDBValidKey,
  maxKey: IDBValidKey,
  onMatch: (wordId: WordId) => void,
  signal?: AbortSignal,
): Promise<void> {
  assertNotAborted(signal);
  const isCompound = mode === 'compound';
  const maxEnd = trie.maxWordId;
  let startTarget: string | null = trie.minWordId;

  while (startTarget !== null) {
    assertNotAborted(signal);

    // Phase 1: key-only O(L) trie-guided jumping cursor.
    const currentStart = startTarget;
    const probe = await new Dexie.Promise<{ done: boolean; nextTarget: string | null }>((resolve, reject) => {
      let settled = false;
      const finishResolve = (result: { done: boolean; nextTarget: string | null }) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        resolve(result);
      };
      const finishReject = (err: unknown) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      };
      const onAbort = () => finishReject(createAbortError());
      signal?.addEventListener('abort', onAbort, { once: true });

      const range = isCompound
        ? IDBKeyRange.bound([currentStart, minKey], [maxEnd, maxKey])
        : IDBKeyRange.bound(currentStart, maxEnd);

      let req: IDBRequest<IDBCursor | null>;
      try {
        req = source.openKeyCursor(range);
      } catch (err) {
        finishReject(normalizeAbortError(err, signal));
        return;
      }

      let steps = 0;
      let totalHits = 0;
      let consecutiveHits = 0;

      req.onerror = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        finishReject(normalizeAbortError(req.error ?? new Error('WordId key scan failed.'), signal));
      };

      req.onsuccess = () => {
        if (settled) return;
        if (signal?.aborted) {
          finishReject(createAbortError());
          return;
        }
        const cursor = req.result;
        if (!cursor) {
          finishResolve({ done: true, nextTarget: null });
          return;
        }

        const rawKey = cursor.key;
        const wordId = (isCompound ? (rawKey as [WordId, unknown])[0] : rawKey) as WordId;
        let matched = false;
        if (typeof wordId === 'string' && wordId.startsWith(WORD_ID_PREFIX)) {
          const spelling = getWordSpelling(wordId);
          if (IS_ASCII.test(spelling) && asciiKeySet.has(spelling.toLowerCase())) {
            onMatch(wordId);
            matched = true;
          }
        }

        const nextTarget = typeof wordId === 'string' ? nextAsciiCasingInTrie(trie, wordId) : null;
        if (nextTarget === null) {
          finishResolve({ done: true, nextTarget: null });
          return;
        }

        steps++;
        if (matched) {
          totalHits++;
          consecutiveHits++;
        } else {
          consecutiveHits = 0;
        }

        if (
          consecutiveHits >= CONSECUTIVE_HIT_SWITCH ||
          totalHits >= TOTAL_HIT_SWITCH ||
          steps >= MAX_ASCII_CURSOR_STEPS
        ) {
          finishResolve({ done: false, nextTarget });
          return;
        }

        try {
          cursor.continue(isCompound ? [nextTarget, minKey] : nextTarget);
        } catch (err) {
          finishReject(normalizeAbortError(err, signal));
        }
      };
    });

    if (probe.done || probe.nextTarget === null) return;
    startTarget = probe.nextTarget;

    // Phase 2: trie-guided bounded batch reading while dense.
    let batchSize = ADAPTIVE_BATCH_MAX;
    while (startTarget !== null) {
      assertNotAborted(signal);
      const range = isCompound
        ? IDBKeyRange.bound([startTarget, minKey], [maxEnd, maxKey])
        : IDBKeyRange.bound(startTarget, maxEnd);

      const batchWordIds = await fetchRefWordIdBatch(source, mode, range, batchSize, signal);
      assertNotAborted(signal);

      if (batchWordIds.length === 0) return;

      let prevWordId = '';
      let lastWordId = '';
      let matchedDistinct = 0;

      for (let i = 0; i < batchWordIds.length; i++) {
        const wordId = batchWordIds[i];
        if (wordId === prevWordId) continue;
        prevWordId = wordId;
        lastWordId = wordId;
        if (typeof wordId === 'string' && wordId.startsWith(WORD_ID_PREFIX)) {
          const spelling = getWordSpelling(wordId);
          if (IS_ASCII.test(spelling) && asciiKeySet.has(spelling.toLowerCase())) {
            onMatch(wordId);
            matchedDistinct++;
          }
        }
      }

      if (batchWordIds.length < batchSize || !lastWordId) return;

      // Always jump strictly past `lastWordId` via O(L) trie successor, skipping both remaining
      // duplicate timestamps/memberships of `lastWordId` AND any unrelated gap keys!
      startTarget = nextAsciiCasingInTrie(trie, lastWordId);
      if (startTarget === null) return;

      if (matchedDistinct < ADAPTIVE_MIN_MATCHED_TO_CONTINUE) {
        // Sparse or duplicate-heavy region: switch back to key-only jumping cursor.
        break;
      }
      batchSize = matchedDistinct >= 32 ? ADAPTIVE_BATCH_MAX : ADAPTIVE_BATCH_INITIAL;
    }
  }
}

/**
 * Adaptive scan over mathematically complete half-open `[lower, upper)` non-ASCII WordId prefix ranges.
 * Covers all UTF-16 strings starting with each prefix (including `U+FFFF`, repeated `U+FFFF`, `U+FFFE`,
 * and non-BMP surrogates) identically across plain and compound `[wordId+reviewedAt]` indexes.
 */
async function scanNonAsciiPrefixWordIds(
  source: IDBObjectStore | IDBIndex,
  mode: RefSourceMode,
  ranges: readonly WordIdPrefixRange[],
  minKey: IDBValidKey,
  maxKey: IDBValidKey,
  onMatch: (wordId: WordId) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (ranges.length === 0) return;
  assertNotAborted(signal);

  const isCompound = mode === 'compound';
  const total = ranges.length;
  let r = 0;
  let resumeLower: string | null = ranges[0].lower;
  let resumeLowerOpen = false;

  while (r < total && resumeLower !== null) {
    assertNotAborted(signal);
    const lastUpper = ranges[total - 1].upper;
    const curLower = resumeLower;
    const curLowerOpen = resumeLowerOpen;

    // Phase 1: key-only jumping cursor over the remaining half-open ranges.
    const probe = await new Dexie.Promise<{
      done: boolean;
      nextRangeIdx: number;
      nextLower: string | null;
      nextLowerOpen: boolean;
    }>((resolve, reject) => {
      let settled = false;
      const finishResolve = (result: {
        done: boolean;
        nextRangeIdx: number;
        nextLower: string | null;
        nextLowerOpen: boolean;
      }) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        resolve(result);
      };
      const finishReject = (err: unknown) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      };
      const onAbort = () => finishReject(createAbortError());
      signal?.addEventListener('abort', onAbort, { once: true });

      const range = curLowerOpen
        ? lastUpper === null
          ? isCompound
            ? IDBKeyRange.lowerBound([curLower, maxKey], true)
            : IDBKeyRange.lowerBound(curLower, true)
          : isCompound
            ? IDBKeyRange.bound([curLower, maxKey], [lastUpper, minKey], true, true)
            : IDBKeyRange.bound(curLower, lastUpper, true, true)
        : buildHalfOpenWordIdKeyRange(curLower, lastUpper, isCompound, minKey);

      let req: IDBRequest<IDBCursor | null>;
      try {
        req = mode === 'nonUniqueIndex'
          ? source.openKeyCursor(range, 'nextunique')
          : source.openKeyCursor(range);
      } catch (err) {
        finishReject(normalizeAbortError(err, signal));
        return;
      }

      let steps = 0;

      req.onerror = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        finishReject(normalizeAbortError(req.error ?? new Error('Non-ASCII key scan failed.'), signal));
      };

      req.onsuccess = () => {
        if (settled) return;
        if (signal?.aborted) {
          finishReject(createAbortError());
          return;
        }
        const cursor = req.result;
        if (!cursor) {
          finishResolve({ done: true, nextRangeIdx: total, nextLower: null, nextLowerOpen: false });
          return;
        }

        const rawKey = cursor.key;
        const wordId = (isCompound ? (rawKey as [WordId, unknown])[0] : rawKey) as WordId;

        while (r < total && isAtOrPastRangeUpper(wordId, ranges[r].upper)) {
          r++;
        }
        if (r >= total) {
          finishResolve({ done: true, nextRangeIdx: total, nextLower: null, nextLowerOpen: false });
          return;
        }

        steps++;
        try {
          if (wordId < ranges[r].lower) {
            if (steps >= MAX_NON_ASCII_CURSOR_STEPS) {
              finishResolve({ done: false, nextRangeIdx: r, nextLower: ranges[r].lower, nextLowerOpen: false });
              return;
            }
            cursor.continue(isCompound ? [ranges[r].lower, minKey] : ranges[r].lower);
            return;
          }
          onMatch(wordId);
          if (steps >= MAX_NON_ASCII_CURSOR_STEPS) {
            finishResolve({ done: false, nextRangeIdx: r, nextLower: wordId, nextLowerOpen: true });
            return;
          }
          if (isCompound) {
            cursor.continue([wordId, maxKey]);
          } else {
            cursor.continue();
          }
        } catch (err) {
          finishReject(normalizeAbortError(err, signal));
        }
      };
    });

    if (probe.done || probe.nextLower === null) return;
    r = probe.nextRangeIdx;
    resumeLower = probe.nextLower;
    resumeLowerOpen = probe.nextLowerOpen;

    // Phase 2: bounded batching across remaining half-open prefix ranges `[resumeLower, lastUpper)`.
    let batchSize = ADAPTIVE_BATCH_MAX;
    while (r < total && resumeLower !== null) {
      assertNotAborted(signal);
      const idbRange = resumeLowerOpen
        ? lastUpper === null
          ? isCompound
            ? IDBKeyRange.lowerBound([resumeLower, maxKey], true)
            : IDBKeyRange.lowerBound(resumeLower, true)
          : isCompound
            ? IDBKeyRange.bound([resumeLower, maxKey], [lastUpper, minKey], true, true)
            : IDBKeyRange.bound(resumeLower, lastUpper, true, true)
        : buildHalfOpenWordIdKeyRange(resumeLower, lastUpper, isCompound, minKey);

      const batchWordIds = await fetchRefWordIdBatch(source, mode, idbRange, batchSize, signal);
      assertNotAborted(signal);

      if (batchWordIds.length === 0) return;

      let prevWordId = '';
      let lastWordId = '';
      let distinctCount = 0;

      for (let i = 0; i < batchWordIds.length; i++) {
        const wordId = batchWordIds[i];
        if (wordId === prevWordId) continue;
        prevWordId = wordId;
        lastWordId = wordId;
        distinctCount++;
        while (r < total && isAtOrPastRangeUpper(wordId, ranges[r].upper)) {
          r++;
        }
        if (r >= total) return;
        if (wordId >= ranges[r].lower) {
          onMatch(wordId);
        }
      }

      if (batchWordIds.length < batchSize) return;

      while (r < total && isAtOrPastRangeUpper(lastWordId, ranges[r].upper)) {
        r++;
      }
      if (r >= total) return;

      if (lastWordId < ranges[r].lower) {
        resumeLower = ranges[r].lower;
        resumeLowerOpen = false;
      } else {
        resumeLower = lastWordId;
        resumeLowerOpen = true;
      }
      if (distinctCount <= 16) {
        // Heavy duplicate timestamps/memberships: return to cursor so `[wordId, maxKey]` skips duplicates in 1 seek.
        break;
      }
    }
  }
}

function sessionWordIds(session: LearningSession): Iterable<WordId> {
  return session.mode === 'recall' ? session.queue.map(({ wordId }) => wordId) : session.queue;
}

function activeSessions(database: WordFlowDatabase) {
  return database.learningSessions.where('[mode+scope+status]').anyOf(
    ['recall', 'wordbook', 'active'], ['recall', 'allWordbooks', 'active'],
    ['spelling', 'wordbook', 'active'], ['spelling', 'allWordbooks', 'active'],
  );
}

type TxOutcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

export function createImportDraftPreviewService(database: WordFlowDatabase) {
  async function previewImportDraft(
    wordbookId: WordbookId,
    spellings: readonly string[],
    options: ImportDraftPreviewOptions = {},
  ): Promise<ImportDraftPreviewResult> {
    const { expectedGeneration, selections, signal } = options;
    assertNotAborted(signal);

    if (typeof wordbookId !== 'string' || !wordbookId.trim()) {
      throw new WordbookError('invalid-input', 'A valid wordbook ID is required.');
    }
    if (!Array.isArray(spellings)) {
      throw new WordImportError('invalid-input', 'Spellings must be a list of text values.');
    }
    if (
      expectedGeneration !== undefined &&
      (typeof expectedGeneration !== 'number' || !Number.isSafeInteger(expectedGeneration) || expectedGeneration < 0)
    ) {
      throw new WordImportError('invalid-input', 'Expected generation must be a nonnegative safe integer.');
    }

    const words = cleanImportSpellings(spellings);
    const rawInputCount = spellings.length;
    const ignoredInputCount = rawInputCount - words.length;

    const uniqueSpellings = new Map<string, WordId>();
    const nonAsciiNormKeys: string[] = [];
    const seenNormKeys = new Set<string>();
    for (const spelling of words) {
      if (!uniqueSpellings.has(spelling)) {
        uniqueSpellings.set(spelling, createWordId(spelling));
      }
      const norm = normalizeWordForMatch(spelling);
      if (norm && !seenNormKeys.has(norm)) {
        seenNormKeys.add(norm);
        if (!IS_ASCII.test(norm)) {
          nonAsciiNormKeys.push(norm);
        }
      }
    }

    // Detect caller transaction context BEFORE any async work that could yield to timers
    // and prematurely auto-commit an outer IndexedDB transaction (e.g. cold-start Unicode setup).
    const outerTx = Dexie.currentTransaction;
    const isNestedInSameDb = outerTx !== null && outerTx.db === database;

    let generalNonAsciiPrefixes: string[] = [];
    if (nonAsciiNormKeys.length > 0) {
      const { generalKeys } = classifyNonAsciiKeys(nonAsciiNormKeys);
      if (generalKeys.length > 0) {
        if (outerTx !== null) {
          generalNonAsciiPrefixes = prepareCaseKeySearchSync(generalKeys).prefixes;
        } else {
          const { prefixes } = await prepareCaseKeySearch(generalKeys, { signal });
          assertNotAborted(signal);
          generalNonAsciiPrefixes = prefixes;
        }
      }
    }

    const uniqueExactIds = [...new Set(uniqueSpellings.values())].sort(compareText);
    const exactIdSet = new Set<WordId>(uniqueExactIds);

    const txTables = words.length === 0
      ? [database.runtimeState, database.wordbooks, database.dictionaryImports]
      : [database.runtimeState, database.wordbooks, ...wordIdentityTables(database)];

    // Track the highest-priority non-abort error outside Dexie's transaction settlement so a late
    // `tx.abort()` from a microtask abort signal can never mask a genuine DataError or business error.
    let hasNonAbortError = false;
    let firstNonAbortError: unknown = null;
    const recordNonAbortError = (error: unknown) => {
      if (isAbortDerivedError(error)) return;
      if (!hasNonAbortError) {
        hasNonAbortError = true;
        firstNonAbortError = error;
      } else if (
        error instanceof DataGenerationError &&
        !(firstNonAbortError instanceof DataGenerationError)
      ) {
        firstNonAbortError = error;
      }
    };

    try {
      const outcome = await database.transaction('r', txTables, async (tx): Promise<TxOutcome<ImportDraftPreviewResult>> => {
        const ownsTransaction = !isNestedInSameDb && !(tx as { parent?: unknown }).parent;
        let txFinished = false;
        const onTxAbort = () => {
          if (txFinished || !ownsTransaction) return;
          try {
            tx.abort();
          } catch {
            // Transaction may already be committing or aborted.
          }
        };
        if (ownsTransaction) {
          signal?.addEventListener('abort', onTxAbort, { once: true });
        }

        const runPreviewBody = async (): Promise<ImportDraftPreviewResult> => {
          assertNotAborted(signal);
          // Read generation, target wordbook, and active dictionary version in parallel while
          // preserving exact error precedence (`generation-unavailable` > `generation-changed` >
          // already-determined non-abort business/read error > cancellation).
          const [genResult, bookResult, dictResult] = await Promise.allSettled([
            readDataGeneration(database),
            requireWordbook(database, wordbookId),
            database.dictionaryImports.get('builtin'),
          ]);
          if (genResult.status === 'rejected' && genResult.reason instanceof DataGenerationError) {
            recordNonAbortError(genResult.reason);
            throw genResult.reason;
          }
          if (genResult.status === 'fulfilled') {
            if (expectedGeneration !== undefined && genResult.value !== expectedGeneration) {
              const genErr = new DataGenerationError('generation-changed');
              recordNonAbortError(genErr);
              throw genErr;
            }
          }
          if (genResult.status === 'rejected' && !isAbortDerivedError(genResult.reason)) {
            recordNonAbortError(genResult.reason);
            throw genResult.reason;
          }
          if (bookResult.status === 'rejected' && !isAbortDerivedError(bookResult.reason)) {
            recordNonAbortError(bookResult.reason);
            throw bookResult.reason;
          }
          if (dictResult.status === 'rejected' && !isAbortDerivedError(dictResult.reason)) {
            recordNonAbortError(dictResult.reason);
            throw dictResult.reason;
          }
          assertNotAborted(signal);
          if (genResult.status === 'rejected') throw genResult.reason;
          const liveGeneration = genResult.value;
          if (bookResult.status === 'rejected') throw bookResult.reason;
          if (dictResult.status === 'rejected') throw dictResult.reason;
          const activeVersion = dictResult.value?.activeVersion ?? null;

          if (words.length === 0) {
            return {
              wordbookId,
              generation: liveGeneration,
              activeDictionaryVersion: activeVersion,
              rawInputCount,
              validInputCount: 0,
              ignoredInputCount,
              uniqueTargetCount: 0,
              addableCount: 0,
              matchedAddableCount: 0,
              unmatchedAddableCount: 0,
              existingCount: 0,
              duplicateInputCount: 0,
              ambiguousInputCount: 0,
              ambiguousUniqueCount: 0,
            };
          }

          // 1. Key-only exact dictionary lookup (zero DictionaryEntry objects deserialized).
          const dictMatchedIds = new Set<WordId>();
          if (activeVersion !== null && uniqueExactIds.length > 0) {
            if (uniqueExactIds.length <= SMALL_KEY_LOOKUP_LIMIT) {
              const keys = await database.dictionary
                .where('[version+id]')
                .anyOf(uniqueExactIds.map((id) => [activeVersion, id]))
                .primaryKeys();
              assertNotAborted(signal);
              for (const [, id] of keys) {
                dictMatchedIds.add(id);
              }
            } else {
              const minId = uniqueExactIds[0];
              const maxId = uniqueExactIds[uniqueExactIds.length - 1];
              let lower: WordId = minId;
              let includeLower = true;
              for (;;) {
                assertNotAborted(signal);
                const page = await database.dictionary
                  .where('[version+id]')
                  .between([activeVersion, lower], [activeVersion, maxId], includeLower, true)
                  .limit(KEY_PAGE_SIZE)
                  .primaryKeys();
                assertNotAborted(signal);
                for (const [, id] of page) {
                  if (exactIdSet.has(id)) dictMatchedIds.add(id);
                }
                if (page.length < KEY_PAGE_SIZE) break;
                lower = page[page.length - 1][1];
                includeLower = false;
              }
            }
          }

          // 2. Key-only exact customWords lookup (only for exact IDs not already in active dictionary).
          const notInDictIds = uniqueExactIds.filter((id) => !dictMatchedIds.has(id));
          const exactCustomIds = new Set<WordId>();
          if (notInDictIds.length > 0) {
            assertNotAborted(signal);
            if (notInDictIds.length <= SMALL_KEY_LOOKUP_LIMIT) {
              const keys = await database.customWords.where(':id').anyOf(notInDictIds).primaryKeys();
              assertNotAborted(signal);
              for (const id of keys) exactCustomIds.add(id);
            } else {
              const notInDictSet = new Set<WordId>(notInDictIds);
              const minId = notInDictIds[0];
              const maxId = notInDictIds[notInDictIds.length - 1];
              let lower: WordId = minId;
              let includeLower = true;
              for (;;) {
                assertNotAborted(signal);
                const page = await database.customWords
                  .where(':id')
                  .between(lower, maxId, includeLower, true)
                  .limit(KEY_PAGE_SIZE)
                  .primaryKeys();
                assertNotAborted(signal);
                for (const id of page) {
                  if (notInDictSet.has(id)) exactCustomIds.add(id);
                }
                if (page.length < KEY_PAGE_SIZE) break;
                lower = page[page.length - 1];
                includeLower = false;
              }
            }
          }

          const exactKnownIds = new Set<WordId>([...dictMatchedIds, ...exactCustomIds]);
          const unresolvedSpellings: string[] = [];
          for (const [spelling, exactId] of uniqueSpellings) {
            if (!exactKnownIds.has(exactId) || selections?.has(spelling)) {
              unresolvedSpellings.push(spelling);
            }
          }

          // 3. Adaptive case-insensitive candidate lookup ONLY for unresolved spellings (or explicit selections).
          const candidateSets = new Map<string, Set<WordId>>();
          if (unresolvedSpellings.length > 0) {
            assertNotAborted(signal);
            const unresolvedKeys = [...new Set(unresolvedSpellings.map(normalizeWordForMatch))]
              .filter(Boolean)
              .sort(compareText);
            const unresolvedKeySet = new Set<string>(unresolvedKeys);
            for (const key of unresolvedKeys) {
              candidateSets.set(key, new Set<WordId>());
            }
            const addIdentity = (id: WordId) => {
              candidateSets.get(normalizeWordForMatch(getWordSpelling(id)))?.add(id);
            };
            const addDictIdentity = (id: WordId) => {
              const set = candidateSets.get(normalizeWordForMatch(getWordSpelling(id)));
              if (set) {
                set.add(id);
                dictMatchedIds.add(id);
              }
            };

            const asciiUnresolved: string[] = [];
            const nonAsciiUnresolved: string[] = [];
            for (const key of unresolvedKeys) {
              if (IS_ASCII.test(key)) asciiUnresolved.push(key);
              else nonAsciiUnresolved.push(key);
            }
            const asciiKeySet = new Set<string>(asciiUnresolved);
            const asciiTrie = asciiUnresolved.length > 0 ? buildAsciiCaseTrie(asciiUnresolved) : null;

            let nonAsciiRanges: WordIdPrefixRange[] = [];
            if (nonAsciiUnresolved.length > 0) {
              const { tightPrefixes, generalKeys } = classifyNonAsciiKeys(nonAsciiUnresolved);
              const combinedPrefixes = generalKeys.length > 0
                ? [...tightPrefixes, ...generalNonAsciiPrefixes]
                : tightPrefixes;
              nonAsciiRanges = buildMergedWordIdPrefixRanges(combinedPrefixes);
            }

            const idbTx = tx.idbtrans;
            const minKey = database.core.MIN_KEY as IDBValidKey;
            const maxKey = database.core.MAX_KEY as IDBValidKey;

            const refSources: Array<{
              source: IDBObjectStore | IDBIndex;
              mode: RefSourceMode;
            }> = [
              { source: idbTx.objectStore(database.wordbookMembers.name).index('wordId'), mode: 'nonUniqueIndex' },
              { source: idbTx.objectStore(database.wordNotes.name), mode: 'pk' },
              { source: idbTx.objectStore(database.recallCards.name), mode: 'pk' },
              { source: idbTx.objectStore(database.spellingCards.name), mode: 'pk' },
              { source: idbTx.objectStore(database.recallReviews.name).index('[wordId+reviewedAt]'), mode: 'compound' },
              { source: idbTx.objectStore(database.spellingReviews.name).index('[wordId+reviewedAt]'), mode: 'compound' },
            ];

            // Bounded schema-constant set of concurrent read-only scanners (at most 14 tasks when mixed ASCII+non-ASCII).
            // Link caller abort signal and internal fail-fast abort so any real non-abort error immediately
            // stops sibling scanners while preserving the real error over any abort-derived rejection.
            const scanController = new AbortController();
            const onCallerScanAbort = () => {
              if (!scanController.signal.aborted) {
                scanController.abort();
              }
            };
            if (signal?.aborted) {
              scanController.abort();
            } else {
              signal?.addEventListener('abort', onCallerScanAbort, { once: true });
            }

            try {
              const scanSignal = scanController.signal;
              const scanTasks: Array<Promise<void>> = [];

              if (activeVersion !== null) {
                scanTasks.push(
                  scanSortedNormalizedKeys(
                    idbTx.objectStore(database.dictionary.name).index('[version+normalizedWord]'),
                    unresolvedKeys,
                    unresolvedKeySet,
                    activeVersion,
                    addDictIdentity,
                    scanSignal,
                  ),
                );
              }

              scanTasks.push(
                scanSortedNormalizedKeys(
                  idbTx.objectStore(database.customWords.name).index('normalizedWord'),
                  unresolvedKeys,
                  unresolvedKeySet,
                  null,
                  addIdentity,
                  scanSignal,
                ),
              );

              for (const { source, mode } of refSources) {
                if (asciiTrie !== null) {
                  scanTasks.push(
                    scanCaseInsensitiveAsciiWordIds(
                      source,
                      mode,
                      asciiTrie,
                      asciiKeySet,
                      minKey,
                      maxKey,
                      addIdentity,
                      scanSignal,
                    ),
                  );
                }
                if (nonAsciiRanges.length > 0) {
                  scanTasks.push(
                    scanNonAsciiPrefixWordIds(
                      source,
                      mode,
                      nonAsciiRanges,
                      minKey,
                      maxKey,
                      addIdentity,
                      scanSignal,
                    ),
                  );
                }
              }

              scanTasks.push(
                activeSessions(database).each((session) => {
                  assertNotAborted(scanSignal);
                  for (const id of sessionWordIds(session)) {
                    addIdentity(id);
                  }
                }),
              );

              let hasScanRealError = false;
              let firstScanRealError: unknown = null;
              const trackedTasks = scanTasks.map((task) =>
                Dexie.Promise.resolve(task).then(
                  () => ({ status: 'fulfilled' as const }),
                  (reason: unknown) => {
                    if (!isAbortDerivedError(reason)) {
                      if (!hasScanRealError) {
                        hasScanRealError = true;
                        firstScanRealError = reason;
                      }
                      recordNonAbortError(reason);
                      if (!scanController.signal.aborted) {
                        scanController.abort();
                      }
                    }
                    return { status: 'rejected' as const, reason };
                  },
                ),
              );

              const scanResults = await Dexie.Promise.all(trackedTasks);
              if (hasScanRealError) {
                throw firstScanRealError;
              }
              for (const res of scanResults) {
                if (res.status === 'rejected' && !isAbortDerivedError(res.reason)) {
                  recordNonAbortError(res.reason);
                  throw res.reason;
                }
              }
              assertNotAborted(signal);
              for (const res of scanResults) {
                if (res.status === 'rejected') {
                  throw res.reason;
                }
              }
            } finally {
              signal?.removeEventListener('abort', onCallerScanAbort);
            }
          }

          // 4. Resolve every input spelling in exact `importWords` order.
          const candidateLists = new Map<string, WordId[]>(
            [...candidateSets].map(([key, ids]) => [key, [...ids].sort()]),
          );
          const resolvedUniqueIds = new Set<WordId>();
          const ambiguousInputs = new Set<string>();
          let ambiguousInputCount = 0;

          for (const input of words) {
            const exactId = createWordId(input);
            const selected = selections?.get(input);
            if (selected === undefined && exactKnownIds.has(exactId)) {
              resolvedUniqueIds.add(exactId);
              continue;
            }
            const key = normalizeWordForMatch(input);
            const choices = candidateLists.get(key) ?? [];
            if (selected !== undefined) {
              if (!choices.includes(selected)) {
                throw new WordImportError('invalid-selection', 'A selected candidate is no longer available.');
              }
              resolvedUniqueIds.add(selected);
              continue;
            }
            const match = matchWordId(input, choices);
            if (match.kind === 'matched') {
              resolvedUniqueIds.add(match.wordId);
            } else if (match.kind === 'ambiguous') {
              ambiguousInputCount++;
              ambiguousInputs.add(input);
            } else {
              const wordId = createWordId(input);
              candidateLists.set(key, [wordId]);
              resolvedUniqueIds.add(wordId);
            }
          }

          // 5. Target wordbook membership check strictly via `[wordbookId+wordId]` composite primary key.
          assertNotAborted(signal);
          const targetIds = [...resolvedUniqueIds].sort(compareText);
          const existingIds = new Set<WordId>();
          if (targetIds.length > 0) {
            if (targetIds.length <= SMALL_KEY_LOOKUP_LIMIT) {
              const memberships = await database.wordbookMembers.bulkGet(
                targetIds.map((wordId) => [wordbookId, wordId] as [WordbookId, WordId]),
              );
              assertNotAborted(signal);
              for (const member of memberships) {
                if (member) existingIds.add(member.wordId);
              }
            } else {
              const minId = targetIds[0];
              const maxId = targetIds[targetIds.length - 1];
              let lower: WordId = minId;
              let includeLower = true;
              for (;;) {
                assertNotAborted(signal);
                const page = await database.wordbookMembers
                  .where('[wordbookId+wordId]')
                  .between([wordbookId, lower], [wordbookId, maxId], includeLower, true)
                  .limit(KEY_PAGE_SIZE)
                  .primaryKeys();
                assertNotAborted(signal);
                for (const [, wordId] of page) {
                  if (resolvedUniqueIds.has(wordId)) existingIds.add(wordId);
                }
                if (page.length < KEY_PAGE_SIZE) break;
                lower = page[page.length - 1][1];
                includeLower = false;
              }
            }
          }

          const uniqueTargetCount = resolvedUniqueIds.size;
          const existingCount = existingIds.size;
          const addableCount = uniqueTargetCount - existingCount;
          let matchedAddableCount = 0;
          for (const wordId of resolvedUniqueIds) {
            if (!existingIds.has(wordId) && dictMatchedIds.has(wordId)) {
              matchedAddableCount++;
            }
          }
          const unmatchedAddableCount = addableCount - matchedAddableCount;
          const duplicateInputCount = words.length - ambiguousInputCount - addableCount;

          return {
            wordbookId,
            generation: liveGeneration,
            activeDictionaryVersion: activeVersion,
            rawInputCount,
            validInputCount: words.length,
            ignoredInputCount,
            uniqueTargetCount,
            addableCount,
            matchedAddableCount,
            unmatchedAddableCount,
            existingCount,
            duplicateInputCount,
            ambiguousInputCount,
            ambiguousUniqueCount: ambiguousInputs.size,
          };
        };

        try {
          if (ownsTransaction) {
            const value = await runPreviewBody();
            return { ok: true, value };
          }
          // Nested inside a caller-owned transaction: catch errors inside the sub-transaction scope so Dexie
          // resolves the sub-transaction cleanly without calling `parent._reject(err)` or aborting caller writes.
          try {
            const value = await runPreviewBody();
            return { ok: true, value };
          } catch (error) {
            return { ok: false, error };
          }
        } finally {
          txFinished = true;
          if (ownsTransaction) {
            signal?.removeEventListener('abort', onTxAbort);
          }
        }
      });

      if (!outcome.ok) {
        throw outcome.error;
      }
      return outcome.value;
    } catch (error) {
      if (error instanceof DataGenerationError) {
        throw error;
      }
      if (hasNonAbortError) {
        if (firstNonAbortError instanceof DataGenerationError) {
          throw firstNonAbortError;
        }
        if (error instanceof WordbookError || error instanceof WordImportError) {
          throw error;
        }
        throw firstNonAbortError;
      }
      if (
        error instanceof WordbookError ||
        error instanceof WordImportError
      ) {
        throw error;
      }
      if (signal?.aborted && isAbortDerivedError(error)) {
        throw createAbortError();
      }
      throw error;
    }
  }

  return { previewImportDraft };
}

export const { previewImportDraft } = createImportDraftPreviewService(db);

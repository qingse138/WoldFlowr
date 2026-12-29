import { Dexie } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { prepareCaseKeySearch } from '../lib/word-case-prefixes';
import { createWordId, getWordSpelling, matchWordId, normalizeWordForMatch } from '../lib/word-identity';
import type { LearningSession, WordbookId, WordId } from '../types';
import { DataGenerationError, readDataGeneration, type DataGeneration } from './data-generation';
import { wordIdentityTables } from './dictionary-data';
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
const WORD_ID_PREFIX = 'word:v1:';
const WORD_ID_PREFIX_LEN = WORD_ID_PREFIX.length;
const IS_ASCII = /^[\x00-\x7f]+$/;
const IS_COMBINING_MARK = /\p{M}/u;

function createAbortError(): Error {
  return new DOMException('The import draft preview was aborted.', 'AbortError');
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : Number(left > right);
}

/**
 * Compute the lexicographically smallest ASCII case-variant of `lowerNeedle`
 * that is strictly greater than `key`, or `null` if no such variant exists.
 * Both `upperNeedle` and `lowerNeedle` keep the lowercase `word:v1:` prefix intact.
 */
function nextAsciiCasing(key: string, upperNeedle: string, lowerNeedle: string): string | null {
  const keyLen = key.length;
  const needleLen = lowerNeedle.length;
  const length = keyLen < needleLen ? keyLen : needleLen;
  let lastUpperPos = -1;

  for (let i = 0; i < length; i++) {
    const kc = key.charCodeAt(i);
    const uc = upperNeedle.charCodeAt(i);
    const lc = lowerNeedle.charCodeAt(i);
    if (kc === uc) {
      if (uc < lc) lastUpperPos = i;
      continue;
    }
    if (kc === lc) {
      continue;
    }
    if (kc < uc) {
      return key.slice(0, i) + upperNeedle.slice(i);
    }
    if (kc < lc) {
      return key.slice(0, i) + lowerNeedle[i] + upperNeedle.slice(i + 1);
    }
    if (lastUpperPos >= 0) {
      return key.slice(0, lastUpperPos) + lowerNeedle[lastUpperPos] + upperNeedle.slice(lastUpperPos + 1);
    }
    return null;
  }

  if (keyLen < needleLen) {
    return key + upperNeedle.slice(keyLen);
  }
  if (lastUpperPos >= 0) {
    return key.slice(0, lastUpperPos) + lowerNeedle[lastUpperPos] + upperNeedle.slice(lastUpperPos + 1);
  }
  return null;
}

/** Expand a short ASCII prefix (length 2..3) into all of its case combinations. */
function expandAsciiPrefixCasings(prefix: string): string[] {
  let out = [''];
  for (let i = 0; i < prefix.length; i++) {
    const lo = prefix[i].toLowerCase();
    const hi = prefix[i].toUpperCase();
    if (lo === hi) {
      out = out.map((s) => s + lo);
    } else {
      const next: string[] = [];
      for (const s of out) {
        next.push(s + hi, s + lo);
      }
      out = next;
    }
  }
  return out;
}

/**
 * Split non-ASCII normalized keys into:
 * - tightened short ASCII-prefix variants (for words like `café`, `naïve` where leading >=2 ASCII chars
 *   cannot combine with the following non-combining code point in NFC), and
 * - general keys that require `prepareCaseKeySearch` leading-character alternatives.
 */
function classifyNonAsciiKeys(nonAsciiKeys: readonly string[]): {
  tightPrefixes: string[];
  generalKeys: string[];
} {
  const tightSet = new Set<string>();
  const generalKeys: string[] = [];

  for (const key of nonAsciiKeys) {
    let asciiPrefixLen = 0;
    while (asciiPrefixLen < key.length && key.charCodeAt(asciiPrefixLen) < 0x80) {
      asciiPrefixLen++;
    }
    const nextChar = asciiPrefixLen < key.length ? String.fromCodePoint(key.codePointAt(asciiPrefixLen)!) : '';
    const safeLen = IS_COMBINING_MARK.test(nextChar) ? asciiPrefixLen - 1 : asciiPrefixLen;
    if (safeLen >= 2) {
      const prefix = key.slice(0, Math.min(safeLen, 3));
      for (const variant of expandAsciiPrefixCasings(prefix)) {
        tightSet.add(variant);
      }
    } else {
      generalKeys.push(key);
    }
  }

  return { tightPrefixes: [...tightSet], generalKeys };
}

function buildMergedWordIdPrefixRanges(prefixes: readonly string[]): Array<[string, string]> {
  const raw = [...new Set(prefixes)]
    .filter(Boolean)
    .map((p): [string, string] => [`${WORD_ID_PREFIX}${p}`, `${WORD_ID_PREFIX}${p}\uffff`])
    .sort((a, b) => compareText(a[0], b[0]) || compareText(a[1], b[1]));
  const merged: Array<[string, string]> = [];
  for (const [low, high] of raw) {
    const prev = merged[merged.length - 1];
    if (prev && low <= prev[1]) {
      if (high > prev[1]) prev[1] = high;
    } else {
      merged.push([low, high]);
    }
  }
  return merged;
}

/**
 * Single jumping key-only cursor over a sorted lowercase index (`[version+normalizedWord]` or `normalizedWord`).
 * Skips all non-requested index keys via `cursor.continue(nextTarget)` and honors `AbortSignal` on every step.
 */
function scanSortedNormalizedKeys(
  index: IDBIndex,
  sortedKeys: readonly string[],
  version: string | null,
  onMatch: (wordId: WordId) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (sortedKeys.length === 0) return Dexie.Promise.resolve();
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

    const firstKey = sortedKeys[0];
    const lastKey = sortedKeys[sortedKeys.length - 1];
    const range = version !== null
      ? IDBKeyRange.bound([version, firstKey], [version, lastKey])
      : IDBKeyRange.bound(firstKey, lastKey);

    let req: IDBRequest<IDBCursor | null>;
    try {
      req = index.openKeyCursor(range);
    } catch (err) {
      finishReject(signal?.aborted ? createAbortError() : err);
      return;
    }

    let idx = 0;
    const total = sortedKeys.length;

    req.onerror = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      finishReject(signal?.aborted ? createAbortError() : (req.error ?? new Error('Normalized key scan failed.')));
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
      const norm = version !== null ? (cursor.key as [string, string])[1] : (cursor.key as string);
      while (idx < total && sortedKeys[idx] < norm) {
        idx++;
      }
      if (idx >= total) {
        finishResolve();
        return;
      }
      try {
        if (sortedKeys[idx] === norm) {
          const wordId = version !== null
            ? (cursor.primaryKey as [string, WordId])[1]
            : (cursor.primaryKey as WordId);
          onMatch(wordId);
          cursor.continue();
        } else {
          cursor.continue(version !== null ? [version, sortedKeys[idx]] : sortedKeys[idx]);
        }
      } catch (err) {
        finishReject(signal?.aborted ? createAbortError() : err);
      }
    };
  });
}

/**
 * Single case-insensitive jumping key-only cursor for ASCII target keys over any `WordId` store or index
 * (primary key `wordId`, secondary index `wordId`, or compound index `[wordId+reviewedAt]`).
 * Jumps directly over unrelated WordIds AND over duplicate review/membership rows for the same WordId.
 */
function scanCaseInsensitiveAsciiWordIds(
  source: IDBObjectStore | IDBIndex,
  isCompound: boolean,
  asciiNormKeys: readonly string[],
  asciiKeySet: ReadonlySet<string>,
  minKey: IDBValidKey,
  maxKey: IDBValidKey,
  onMatch: (wordId: WordId) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (asciiNormKeys.length === 0) return Dexie.Promise.resolve();
  assertNotAborted(signal);

  const count = asciiNormKeys.length;
  const lowerNeedles = new Array<string>(count);
  const upperNeedles = new Array<string>(count);
  let minStart = '';
  for (let i = 0; i < count; i++) {
    const lower = `${WORD_ID_PREFIX}${asciiNormKeys[i]}`;
    const upper = `${WORD_ID_PREFIX}${asciiNormKeys[i].toUpperCase()}`;
    lowerNeedles[i] = lower;
    upperNeedles[i] = upper;
    if (i === 0 || upper < minStart) {
      minStart = upper;
    }
  }
  const maxEnd = lowerNeedles[count - 1];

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

    const range = isCompound
      ? IDBKeyRange.bound([minStart, minKey], [maxEnd, maxKey])
      : IDBKeyRange.bound(minStart, maxEnd);

    let req: IDBRequest<IDBCursor | null>;
    try {
      req = source.openKeyCursor(range);
    } catch (err) {
      finishReject(signal?.aborted ? createAbortError() : err);
      return;
    }

    let firstPossible = 0;

    req.onerror = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      finishReject(signal?.aborted ? createAbortError() : (req.error ?? new Error('WordId key scan failed.')));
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

      const rawKey = cursor.key;
      const wordId = (isCompound ? (rawKey as [WordId, unknown])[0] : rawKey) as WordId;
      if (typeof wordId === 'string' && wordId.startsWith(WORD_ID_PREFIX)) {
        const spelling = getWordSpelling(wordId);
        if (IS_ASCII.test(spelling) && asciiKeySet.has(spelling.toLowerCase())) {
          onMatch(wordId);
        }
      }

      let nextTarget: string | null = null;
      const pastUppercaseFirst =
        typeof wordId === 'string' &&
        wordId.length > WORD_ID_PREFIX_LEN &&
        wordId.charCodeAt(WORD_ID_PREFIX_LEN) >= 97;

      for (let i = firstPossible; i < count; i++) {
        if (
          pastUppercaseFirst &&
          nextTarget !== null &&
          lowerNeedles[i].charCodeAt(WORD_ID_PREFIX_LEN) > nextTarget.charCodeAt(WORD_ID_PREFIX_LEN)
        ) {
          break;
        }
        const casing = nextAsciiCasing(wordId, upperNeedles[i], lowerNeedles[i]);
        if (casing === null) {
          if (i === firstPossible) firstPossible = i + 1;
        } else if (nextTarget === null || casing < nextTarget) {
          nextTarget = casing;
        }
      }

      if (nextTarget === null) {
        finishResolve();
        return;
      }

      try {
        cursor.continue(isCompound ? [nextTarget, minKey] : nextTarget);
      } catch (err) {
        finishReject(signal?.aborted ? createAbortError() : err);
      }
    };
  });
}

/**
 * Single jumping key-only cursor for non-ASCII prefix ranges over any `WordId` store or index.
 * Jumps over gaps between prefix ranges and skips duplicate review/membership rows per `wordId`.
 */
function scanNonAsciiPrefixWordIds(
  source: IDBObjectStore | IDBIndex,
  mode: 'pk' | 'nonUniqueIndex' | 'compound',
  ranges: ReadonlyArray<[string, string]>,
  minKey: IDBValidKey,
  maxKey: IDBValidKey,
  onMatch: (wordId: WordId) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (ranges.length === 0) return Dexie.Promise.resolve();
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

    const firstLow = ranges[0][0];
    const lastHigh = ranges[ranges.length - 1][1];
    const range = mode === 'compound'
      ? IDBKeyRange.bound([firstLow, minKey], [lastHigh, maxKey])
      : IDBKeyRange.bound(firstLow, lastHigh);

    let req: IDBRequest<IDBCursor | null>;
    try {
      req = mode === 'nonUniqueIndex'
        ? source.openKeyCursor(range, 'nextunique')
        : source.openKeyCursor(range);
    } catch (err) {
      finishReject(signal?.aborted ? createAbortError() : err);
      return;
    }

    let r = 0;
    const total = ranges.length;

    req.onerror = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      finishReject(signal?.aborted ? createAbortError() : (req.error ?? new Error('Non-ASCII key scan failed.')));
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

      const rawKey = cursor.key;
      const wordId = (mode === 'compound' ? (rawKey as [WordId, unknown])[0] : rawKey) as WordId;

      while (r < total && wordId > ranges[r][1]) {
        r++;
      }
      if (r >= total) {
        finishResolve();
        return;
      }

      try {
        if (wordId < ranges[r][0]) {
          cursor.continue(mode === 'compound' ? [ranges[r][0], minKey] : ranges[r][0]);
          return;
        }
        onMatch(wordId);
        if (mode === 'compound') {
          // Jump past all remaining timestamps for this wordId in a single B-tree seek.
          cursor.continue([wordId, maxKey]);
        } else {
          cursor.continue();
        }
      } catch (err) {
        finishReject(signal?.aborted ? createAbortError() : err);
      }
    };
  });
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

    // Precompute non-ASCII Unicode leading-character alternatives outside the Dexie transaction
    // so no timers or non-IDB async awaits ever run inside the read-only transaction.
    let generalNonAsciiPrefixes: string[] = [];
    if (nonAsciiNormKeys.length > 0) {
      const { generalKeys } = classifyNonAsciiKeys(nonAsciiNormKeys);
      if (generalKeys.length > 0) {
        const { prefixes } = await prepareCaseKeySearch(generalKeys);
        assertNotAborted(signal);
        generalNonAsciiPrefixes = prefixes;
      }
    }

    const uniqueExactIds = [...new Set(uniqueSpellings.values())].sort(compareText);
    const exactIdSet = new Set<WordId>(uniqueExactIds);

    const txTables = words.length === 0
      ? [database.runtimeState, database.wordbooks, database.dictionaryImports]
      : [database.runtimeState, database.wordbooks, ...wordIdentityTables(database)];

    try {
      return await database.transaction('r', txTables, async (tx) => {
        let txFinished = false;
        const onTxAbort = () => {
          if (txFinished) return;
          try {
            tx.abort();
          } catch {
            // Transaction may already be committing or aborted.
          }
        };
        signal?.addEventListener('abort', onTxAbort, { once: true });

        try {
          assertNotAborted(signal);
          // Read generation, target wordbook, and active dictionary version in parallel while
          // preserving exact error precedence (generation-unavailable > generation-changed > not-found).
          const [genResult, bookResult, dictResult] = await Promise.allSettled([
            readDataGeneration(database),
            requireWordbook(database, wordbookId),
            database.dictionaryImports.get('builtin'),
          ]);
          assertNotAborted(signal);
          if (genResult.status === 'rejected') throw genResult.reason;
          const liveGeneration = genResult.value;
          if (expectedGeneration !== undefined && liveGeneration !== expectedGeneration) {
            throw new DataGenerationError('generation-changed');
          }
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

          // 3. Case-insensitive candidate lookup ONLY for unresolved spellings (or explicit selections).
          // Uses a single jumping key-only cursor per table inside the same snapshot transaction so
          // unrelated dictionary, member, card, note, and review history keys are skipped via B-tree seeks,
          // duplicate review timestamps are skipped per WordId, and AbortSignal terminates immediately.
          const candidateSets = new Map<string, Set<WordId>>();
          if (unresolvedSpellings.length > 0) {
            assertNotAborted(signal);
            const unresolvedKeys = [...new Set(unresolvedSpellings.map(normalizeWordForMatch))]
              .filter(Boolean)
              .sort(compareText);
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

            let nonAsciiRanges: Array<[string, string]> = [];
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
              mode: 'pk' | 'nonUniqueIndex' | 'compound';
            }> = [
              { source: idbTx.objectStore(database.wordbookMembers.name).index('wordId'), mode: 'nonUniqueIndex' },
              { source: idbTx.objectStore(database.wordNotes.name), mode: 'pk' },
              { source: idbTx.objectStore(database.recallCards.name), mode: 'pk' },
              { source: idbTx.objectStore(database.spellingCards.name), mode: 'pk' },
              { source: idbTx.objectStore(database.recallReviews.name).index('[wordId+reviewedAt]'), mode: 'compound' },
              { source: idbTx.objectStore(database.spellingReviews.name).index('[wordId+reviewedAt]'), mode: 'compound' },
            ];

            // Bounded schema-constant set of concurrent read-only cursors (<= 9 tables).
            const scanTasks: Array<Promise<void>> = [];

            if (activeVersion !== null) {
              scanTasks.push(
                scanSortedNormalizedKeys(
                  idbTx.objectStore(database.dictionary.name).index('[version+normalizedWord]'),
                  unresolvedKeys,
                  activeVersion,
                  addDictIdentity,
                  signal,
                ),
              );
            }

            scanTasks.push(
              scanSortedNormalizedKeys(
                idbTx.objectStore(database.customWords.name).index('normalizedWord'),
                unresolvedKeys,
                null,
                addIdentity,
                signal,
              ),
            );

            for (const { source, mode } of refSources) {
              if (asciiUnresolved.length > 0) {
                scanTasks.push(
                  scanCaseInsensitiveAsciiWordIds(
                    source,
                    mode === 'compound',
                    asciiUnresolved,
                    asciiKeySet,
                    minKey,
                    maxKey,
                    addIdentity,
                    signal,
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
                    signal,
                  ),
                );
              }
            }

            scanTasks.push(
              activeSessions(database).each((session) => {
                assertNotAborted(signal);
                for (const id of sessionWordIds(session)) {
                  addIdentity(id);
                }
              }),
            );

            await Dexie.Promise.all(scanTasks);
            assertNotAborted(signal);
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
        } finally {
          txFinished = true;
          signal?.removeEventListener('abort', onTxAbort);
        }
      });
    } catch (error) {
      if (signal?.aborted) {
        throw createAbortError();
      }
      throw error;
    }
  }

  return { previewImportDraft };
}

export const { previewImportDraft } = createImportDraftPreviewService(db);

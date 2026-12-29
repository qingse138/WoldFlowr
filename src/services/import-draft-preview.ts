import type { Table } from 'dexie';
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
  /** Optional abort signal to cancel chunked read-only work when caller cancels or leaves. */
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
const IS_ASCII = /^[\x00-\x7f]+$/;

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

function groupByFirstChar(sortedKeys: readonly string[]): string[][] {
  const buckets: string[][] = [];
  let currentChar = '';
  let currentBucket: string[] | null = null;
  for (const key of sortedKeys) {
    const ch = key[0] ?? '';
    if (!currentBucket || ch !== currentChar) {
      currentChar = ch;
      currentBucket = [key];
      buckets.push(currentBucket);
    } else {
      currentBucket.push(key);
    }
  }
  return buckets;
}

function buildCasePrefixRanges(asciiKeys: readonly string[], nonAsciiPrefixes: readonly string[]): Array<[string, string]> {
  const prefixes = new Set<string>();
  for (const key of asciiKeys) {
    const ch = key[0];
    if (!ch) continue;
    prefixes.add(ch.toLowerCase());
    prefixes.add(ch.toUpperCase());
  }
  for (const prefix of nonAsciiPrefixes) {
    if (prefix) prefixes.add(prefix);
  }
  return [...prefixes]
    .sort(compareText)
    .map((prefix) => [`${WORD_ID_PREFIX}${prefix}`, `${WORD_ID_PREFIX}${prefix}\uffff`]);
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

async function isTableNonEmpty(table: Table): Promise<boolean> {
  return (await table.limit(1).primaryKeys()).length > 0;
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
    let precomputedNonAsciiPrefixes: Map<string, string[]> | null = null;
    if (nonAsciiNormKeys.length > 0) {
      precomputedNonAsciiPrefixes = new Map();
      // Group by first NFD base char to compute exact prefixes per key while warming cache once.
      const { prefixes } = await prepareCaseKeySearch(nonAsciiNormKeys);
      assertNotAborted(signal);
      precomputedNonAsciiPrefixes.set('*', prefixes);
    }

    const uniqueExactIds = [...new Set(uniqueSpellings.values())].sort(compareText);
    const exactIdSet = new Set<WordId>(uniqueExactIds);

    const txTables = words.length === 0
      ? [database.runtimeState, database.wordbooks, database.dictionaryImports]
      : [database.runtimeState, database.wordbooks, ...wordIdentityTables(database)];

    return database.transaction('r', txTables, async () => {
      assertNotAborted(signal);
      const liveGeneration = await readDataGeneration(database);
      if (expectedGeneration !== undefined && liveGeneration !== expectedGeneration) {
        throw new DataGenerationError('generation-changed');
      }
      await requireWordbook(database, wordbookId);
      const activeVersion = (await database.dictionaryImports.get('builtin'))?.activeVersion ?? null;
      assertNotAborted(signal);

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

        const keyBuckets = groupByFirstChar(unresolvedKeys);
        const asciiUnresolved = unresolvedKeys.filter((key) => IS_ASCII.test(key));
        const hasNonAsciiUnresolved = asciiUnresolved.length < unresolvedKeys.length;
        const nonAsciiPrefixes = hasNonAsciiUnresolved ? (precomputedNonAsciiPrefixes?.get('*') ?? []) : [];
        const prefixRanges = buildCasePrefixRanges(asciiUnresolved, nonAsciiPrefixes);

        // Check emptiness of secondary/reference tables concurrently (bounded: 8 tiny key-only probes).
        const [
          hasCustom,
          hasMembers,
          hasNotes,
          hasRecallCards,
          hasSpellingCards,
          hasRecallReviews,
          hasSpellingReviews,
          hasSessions,
        ] = await Promise.all([
          isTableNonEmpty(database.customWords),
          prefixRanges.length > 0 ? isTableNonEmpty(database.wordbookMembers) : Promise.resolve(false),
          prefixRanges.length > 0 ? isTableNonEmpty(database.wordNotes) : Promise.resolve(false),
          prefixRanges.length > 0 ? isTableNonEmpty(database.recallCards) : Promise.resolve(false),
          prefixRanges.length > 0 ? isTableNonEmpty(database.spellingCards) : Promise.resolve(false),
          prefixRanges.length > 0 ? isTableNonEmpty(database.recallReviews) : Promise.resolve(false),
          prefixRanges.length > 0 ? isTableNonEmpty(database.spellingReviews) : Promise.resolve(false),
          isTableNonEmpty(database.learningSessions),
        ]);
        assertNotAborted(signal);

        // 3a. Builtin dictionary case-insensitive candidates via [version+normalizedWord] (primary keys only).
        if (activeVersion !== null) {
          for (let start = 0; start < keyBuckets.length; start += 8) {
            assertNotAborted(signal);
            const slice = keyBuckets.slice(start, start + 8);
            const pages = await Promise.all(
              slice.map((bucket) =>
                database.dictionary
                  .where('[version+normalizedWord]')
                  .between([activeVersion, bucket[0]], [activeVersion, bucket[bucket.length - 1]], true, true)
                  .primaryKeys(),
              ),
            );
            for (const keys of pages) {
              for (const [, id] of keys) {
                const norm = normalizeWordForMatch(getWordSpelling(id));
                const set = candidateSets.get(norm);
                if (set) {
                  set.add(id);
                  dictMatchedIds.add(id);
                }
              }
            }
          }
        }

        // 3b. Custom words case-insensitive candidates via normalizedWord index (primary keys only).
        if (hasCustom) {
          for (let start = 0; start < keyBuckets.length; start += 8) {
            assertNotAborted(signal);
            const slice = keyBuckets.slice(start, start + 8);
            const pages = await Promise.all(
              slice.map((bucket) =>
                database.customWords
                  .where('normalizedWord')
                  .between(bucket[0], bucket[bucket.length - 1], true, true)
                  .primaryKeys(),
              ),
            );
            for (const keys of pages) {
              for (const id of keys) {
                addIdentity(id);
              }
            }
          }
        }

        // 3c. Reference-table identities — key-only, bounded batches of 8 ranges, skipping empty tables.
        if (prefixRanges.length > 0) {
          if (hasMembers) {
            for (let start = 0; start < prefixRanges.length; start += 8) {
              assertNotAborted(signal);
              const slice = prefixRanges.slice(start, start + 8);
              const pages = await Promise.all(
                slice.map(([low, high]) =>
                  database.wordbookMembers.where('wordId').between(low, high, true, true).primaryKeys(),
                ),
              );
              for (const keys of pages) {
                for (const [, id] of keys) {
                  addIdentity(id);
                }
              }
            }
          }

          const pkWordIdTables: Array<[Table<unknown, WordId>, boolean]> = [
            [database.wordNotes, hasNotes],
            [database.recallCards, hasRecallCards],
            [database.spellingCards, hasSpellingCards],
          ];
          for (const [table, nonEmpty] of pkWordIdTables) {
            if (!nonEmpty) continue;
            for (let start = 0; start < prefixRanges.length; start += 8) {
              assertNotAborted(signal);
              const slice = prefixRanges.slice(start, start + 8);
              const pages = await Promise.all(
                slice.map(([low, high]) => table.where('wordId').between(low, high, true, true).primaryKeys()),
              );
              for (const keys of pages) {
                for (const id of keys) {
                  addIdentity(id);
                }
              }
            }
          }

          const reviewTables: Array<[Table, boolean]> = [
            [database.recallReviews, hasRecallReviews],
            [database.spellingReviews, hasSpellingReviews],
          ];
          for (const [table, nonEmpty] of reviewTables) {
            if (!nonEmpty) continue;
            for (const [low, high] of prefixRanges) {
              assertNotAborted(signal);
              await table.where('wordId').between(low, high, true, true).eachUniqueKey((id) => {
                addIdentity(id as WordId);
              });
            }
          }
        }

        // 3d. Active learning sessions (if any exist)
        if (hasSessions) {
          assertNotAborted(signal);
          await activeSessions(database).each((session) => {
            for (const id of sessionWordIds(session)) {
              addIdentity(id);
            }
          });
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
    });
  }

  return { previewImportDraft };
}

export const { previewImportDraft } = createImportDraftPreviewService(db);

/**
 * Mathematically complete half-open UTF-16 prefix range helpers shared by
 * official candidate lookups (`src/services/dictionary-data.ts`) and read-only
 * draft preview (`src/services/import-draft-preview-helpers.ts`).
 *
 * Pure and database-free so core dictionary/import modules never depend on preview services.
 */

export interface PrefixRange {
  readonly lower: string;
  /** Strict exclusive upper bound (`lower <= key < upper`), or `null` when unbounded above. */
  readonly upper: string | null;
}

export function compareText(left: string, right: string): number {
  return left < right ? -1 : Number(left > right);
}

/**
 * Compute the exact exclusive UTF-16 lexicographical upper bound for all strings starting with `prefix`.
 * Every string `s` with `s.startsWith(prefix)` satisfies `prefix <= s < upper` (when `upper !== null`),
 * including strings containing `U+FFFF` immediately after `prefix` or repeated `U+FFFF` code units.
 * Returns `null` when every code unit in `prefix` is `0xFFFF` (unbounded above).
 */
export function computeStrictPrefixUpperBound(prefix: string): string | null {
  for (let i = prefix.length - 1; i >= 0; i--) {
    const code = prefix.charCodeAt(i);
    if (code < 0xffff) {
      return prefix.slice(0, i) + String.fromCharCode(code + 1);
    }
  }
  return null;
}

function compareUpperBounds(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return compareText(a, b);
}

/**
 * Build sorted, merged, half-open `[lower, upper)` ranges over raw string prefixes.
 * Guarantees completeness for all UTF-16 strings (including `U+FFFF`, `U+FFFE`, non-BMP surrogates)
 * and merges adjacent (`prev.upper === next.lower`), overlapping, and contained intervals.
 */
export function buildMergedPrefixRanges(prefixes: readonly string[]): PrefixRange[] {
  const raw: PrefixRange[] = [...new Set(prefixes)]
    .filter(Boolean)
    .map((lower): PrefixRange => ({ lower, upper: computeStrictPrefixUpperBound(lower) }))
    .sort((a, b) => compareText(a.lower, b.lower) || compareUpperBounds(a.upper, b.upper));

  const merged: Array<{ lower: string; upper: string | null }> = [];
  for (const range of raw) {
    const prev = merged[merged.length - 1];
    if (prev && (prev.upper === null || range.lower <= prev.upper)) {
      if (prev.upper !== null && (range.upper === null || range.upper > prev.upper)) {
        prev.upper = range.upper;
      }
    } else {
      merged.push({ lower: range.lower, upper: range.upper });
    }
  }
  return merged;
}

/**
 * Build an `IDBKeyRange` for half-open string interval `[lower, upper)` (or `[lower, +inf)` if `upper === null`),
 * supporting both plain string indexes and `[wordId+reviewedAt]` compound indexes with identical `wordId` semantics.
 */
export function buildHalfOpenWordIdKeyRange(
  lower: string,
  upper: string | null,
  isCompound: boolean,
  minKey: IDBValidKey,
): IDBKeyRange {
  if (upper === null) {
    return isCompound ? IDBKeyRange.lowerBound([lower, minKey], false) : IDBKeyRange.lowerBound(lower, false);
  }
  return isCompound
    ? IDBKeyRange.bound([lower, minKey], [upper, minKey], false, true)
    : IDBKeyRange.bound(lower, upper, false, true);
}

/** Check whether `wordId` has passed the exclusive upper bound `range.upper`. */
export function isAtOrPastRangeUpper(wordId: string, upper: string | null): boolean {
  return upper !== null && wordId >= upper;
}

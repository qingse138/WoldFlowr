/**
 * Pure algorithm helpers for `src/services/import-draft-preview.ts`:
 * - O(L) ASCII case-insensitive trie successor lookup (replaces O(K*L) per-step loop)
 * - Mathematically complete half-open UTF-16 prefix ranges for non-ASCII WordId lookups
 *
 * Kept strictly pure and IndexedDB-free for direct unit verification.
 */

export const WORD_ID_PREFIX = 'word:v1:';
export const WORD_ID_PREFIX_LEN = WORD_ID_PREFIX.length;
export const IS_ASCII = /^[\x00-\x7f]+$/;
const IS_COMBINING_MARK = /\p{M}/u;

export function compareText(left: string, right: string): number {
  return left < right ? -1 : Number(left > right);
}

interface AsciiTrieTransition {
  readonly code: number;
  readonly node: AsciiCaseTrieNode;
}

interface AsciiCaseTrieNode {
  isEnd: boolean;
  childrenByLower: Map<number, AsciiCaseTrieNode> | null;
  transitions: AsciiTrieTransition[];
  minSuffix: string;
}

export interface AsciiCaseTrie {
  readonly root: AsciiCaseTrieNode;
  /** Lexicographically smallest valid full WordId (`word:v1:...`) across all needles. */
  readonly minWordId: string;
  /** Lexicographically largest valid full WordId (`word:v1:...`) across all needles. */
  readonly maxWordId: string;
}

function createNode(): AsciiCaseTrieNode {
  return {
    isEnd: false,
    childrenByLower: null,
    transitions: [],
    minSuffix: '',
  };
}

/**
 * Build a compact case-insensitive trie over normalized (lowercase) ASCII spellings.
 * Every ASCII letter edge `a..z` emits two sorted transitions `(code - 32, child)` and `(code, child)`;
 * non-letter ASCII characters emit a single `(code, child)` transition.
 * Construction is O(sum(len(w)) * log(alphabet)), and each successor query is O(L) independent of K.
 */
export function buildAsciiCaseTrie(sortedLowerAsciiKeys: readonly string[]): AsciiCaseTrie {
  const root = createNode();

  for (let w = 0; w < sortedLowerAsciiKeys.length; w++) {
    const word = sortedLowerAsciiKeys[w];
    let node = root;
    for (let i = 0; i < word.length; i++) {
      const code = word.charCodeAt(i);
      let map = node.childrenByLower;
      if (map === null) {
        map = new Map<number, AsciiCaseTrieNode>();
        node.childrenByLower = map;
      }
      let next = map.get(code);
      if (next === undefined) {
        next = createNode();
        map.set(code, next);
      }
      node = next;
    }
    node.isEnd = true;
  }

  // Iterative post-order finalize: build sorted casing transitions and precompute `minSuffix`.
  const order: AsciiCaseTrieNode[] = [root];
  for (let i = 0; i < order.length; i++) {
    const curr = order[i];
    if (curr.childrenByLower !== null) {
      for (const child of curr.childrenByLower.values()) {
        order.push(child);
      }
    }
  }

  for (let i = order.length - 1; i >= 0; i--) {
    const node = order[i];
    const map = node.childrenByLower;
    if (map !== null && map.size > 0) {
      const transitions: AsciiTrieTransition[] = [];
      for (const [lo, child] of map) {
        if (lo >= 97 && lo <= 122) {
          transitions.push({ code: lo - 32, node: child });
        }
        transitions.push({ code: lo, node: child });
      }
      transitions.sort((a, b) => a.code - b.code);
      node.transitions = transitions;
      node.childrenByLower = null;
      node.minSuffix = node.isEnd
        ? ''
        : String.fromCharCode(transitions[0].code) + transitions[0].node.minSuffix;
    } else {
      node.childrenByLower = null;
      node.minSuffix = '';
    }
  }

  const minWordId = `${WORD_ID_PREFIX}${root.minSuffix}`;
  const maxWordId = `${WORD_ID_PREFIX}${sortedLowerAsciiKeys[sortedLowerAsciiKeys.length - 1]}`;
  return { root, minWordId, maxWordId };
}

/** Binary search the first transition with `t.code >= targetCode`. */
function lowerBoundTransition(transitions: readonly AsciiTrieTransition[], targetCode: number): number {
  let lo = 0;
  let hi = transitions.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (transitions[mid].code < targetCode) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Find the lexicographically smallest valid ASCII case-variant `word:v1:<spelling>` in `trie`
 * that is strictly greater than `currentWordId`, or `null` if none exists.
 *
 * Handles arbitrary `currentWordId` strings (including non-ASCII characters, shorter/longer
 * strings, or strings outside the `word:v1:` prefix).
 * Time complexity: O(L * log(branching)) where L <= max(needle length), independent of K.
 */
export function nextAsciiCasingInTrie(trie: AsciiCaseTrie, currentWordId: string): string | null {
  if (currentWordId < trie.minWordId) {
    return trie.minWordId;
  }
  if (currentWordId >= trie.maxWordId) {
    return null;
  }
  // Since minWordId <= currentWordId < maxWordId and both start with `word:v1:`,
  // `currentWordId` necessarily starts with `word:v1:`.
  const spelling = currentWordId.slice(WORD_ID_PREFIX_LEN);
  const sLen = spelling.length;

  // Track the deepest ancestor along the matched prefix that has a strictly larger outgoing edge.
  let backtrackDepth = -1;
  let backtrackTransition: AsciiTrieTransition | null = null;

  let node = trie.root;
  let depth = 0;

  while (depth < sLen) {
    const transitions = node.transitions;
    if (transitions.length === 0) break;

    const code = spelling.charCodeAt(depth);
    const idx = lowerBoundTransition(transitions, code);

    if (idx < transitions.length && transitions[idx].code === code) {
      // Exact character match; remember the next larger sibling edge if one exists.
      if (idx + 1 < transitions.length) {
        backtrackDepth = depth;
        backtrackTransition = transitions[idx + 1];
      }
      node = transitions[idx].node;
      depth++;
      continue;
    }

    // Mismatch at `depth`: if there is a larger transition right here, that is the tightest successor!
    if (idx < transitions.length) {
      const nextT = transitions[idx];
      return `${WORD_ID_PREFIX}${spelling.slice(0, depth)}${String.fromCharCode(nextT.code)}${nextT.node.minSuffix}`;
    }

    // No transition >= code at this depth; fall through to deepest recorded backtrack point.
    break;
  }

  // If we matched the entire `spelling` in the trie and this node has outgoing transitions,
  // any extension of `spelling` is strictly greater than `spelling` and smaller than any ancestor backtrack.
  if (depth === sLen && node.transitions.length > 0) {
    const firstT = node.transitions[0];
    return `${WORD_ID_PREFIX}${spelling}${String.fromCharCode(firstT.code)}${firstT.node.minSuffix}`;
  }

  if (backtrackTransition !== null) {
    return `${WORD_ID_PREFIX}${spelling.slice(0, backtrackDepth)}${String.fromCharCode(backtrackTransition.code)}${backtrackTransition.node.minSuffix}`;
  }

  return null;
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

export interface WordIdPrefixRange {
  readonly lower: string;
  /** Strict exclusive upper bound (`lower <= wordId < upper`), or `null` when unbounded above. */
  readonly upper: string | null;
}

/** Expand a short ASCII prefix (length 2..3) into all of its case combinations. */
export function expandAsciiPrefixCasings(prefix: string): string[] {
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
 * - tightened short ASCII-prefix variants (for words like `café`, `naïve`, `ab\uFFFFz` where leading >=2 ASCII chars
 *   cannot combine with the following non-combining code point in NFC), and
 * - general keys that require `prepareCaseKeySearch` leading-character alternatives.
 */
export function classifyNonAsciiKeys(nonAsciiKeys: readonly string[]): {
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

function compareUpperBounds(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return compareText(a, b);
}

/**
 * Build sorted, merged, half-open `[lower, upper)` WordId prefix ranges.
 * Guarantees completeness for all UTF-16 strings (including `U+FFFF`, `U+FFFE`, non-BMP surrogates)
 * and merges adjacent (`prev.upper === next.lower`), overlapping, and contained intervals.
 */
export function buildMergedWordIdPrefixRanges(prefixes: readonly string[]): WordIdPrefixRange[] {
  const raw: WordIdPrefixRange[] = [...new Set(prefixes)]
    .filter(Boolean)
    .map((p): WordIdPrefixRange => {
      const lower = `${WORD_ID_PREFIX}${p}`;
      return { lower, upper: computeStrictPrefixUpperBound(lower) };
    })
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

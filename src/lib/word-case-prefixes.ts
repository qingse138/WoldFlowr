const isAscii = /^[\x00-\x7f]+$/;
const assigned = /\p{Assigned}/u;

/**
 * Exact Unicode ranges containing all assigned NFC characters whose lowercase-NFD base
 * differs from the character itself (excluding Hangul Syllables `0xAC00..0xD7A3`, which
 * are computed analytically via Unicode 3.12 decomposition).
 * All CJK Unified Ideographs (`0x3400..0x9FFF`), surrogates, private use, and Planes 2–16
 * either have no case/NFD base change or fail `character.normalize('NFC') === character`.
 */
const SCAN_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x0000, 0x33ff],
  [0xa000, 0xabff],
  [0xf900, 0xffff],
  [0x10000, 0x1ffff],
];
const ASYNC_CHUNK_SIZE = 8192;
const HANGUL_SBASE = 0xac00;
const HANGUL_LBASE = 0x1100;
const HANGUL_LCOUNT = 19;
const HANGUL_NCOUNT = 21 * 28; // 588 syllables per leading Jamo L

let resolvedAlternatives: Map<string, string[]> | undefined;
let pendingAlternatives: Promise<Map<string, string[]>> | undefined;

export interface PrepareCaseKeySearchOptions {
  /** Optional abort signal for standalone async preparation; cancels only this caller. */
  signal?: AbortSignal;
}

function firstCodePoint(value: string): string {
  return String.fromCodePoint(value.codePointAt(0)!);
}

function createPrepareAbortError(): Error {
  return new DOMException('The case key search preparation was aborted.', 'AbortError');
}

function scanUnicodeSlice(byBase: Map<string, string[]>, start: number, end: number): void {
  for (let point = start; point <= end; point++) {
    const character = String.fromCodePoint(point);
    if (!assigned.test(character) || character.normalize('NFC') !== character) continue;
    const base = firstCodePoint(character.toLowerCase().normalize('NFD'));
    if (base !== character) {
      let others = byBase.get(base);
      if (others === undefined) {
        others = [];
        byBase.set(base, others);
      }
      others.push(character);
    }
  }
}

function addHangulSyllableAlternatives(byBase: Map<string, string[]>): void {
  for (let l = 0; l < HANGUL_LCOUNT; l++) {
    const base = String.fromCharCode(HANGUL_LBASE + l);
    let others = byBase.get(base);
    if (others === undefined) {
      others = [];
      byBase.set(base, others);
    }
    const baseSyllable = HANGUL_SBASE + l * HANGUL_NCOUNT;
    for (let offset = 0; offset < HANGUL_NCOUNT; offset++) {
      others.push(String.fromCharCode(baseSyllable + offset));
    }
  }
}

function buildLeadingAlternativesSync(): Map<string, string[]> {
  const byBase = new Map<string, string[]>();
  for (const [start, end] of SCAN_RANGES) {
    scanUnicodeSlice(byBase, start, end);
  }
  addHangulSyllableAlternatives(byBase);
  return byBase;
}

async function loadLeadingAlternativesAsync(): Promise<Map<string, string[]>> {
  if (resolvedAlternatives) return resolvedAlternatives;
  const byBase = new Map<string, string[]>();
  let chunkIndex = 0;
  for (const [start, end] of SCAN_RANGES) {
    for (let cursor = start; cursor <= end; cursor += ASYNC_CHUNK_SIZE) {
      if (chunkIndex > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (resolvedAlternatives) return resolvedAlternatives;
      }
      chunkIndex++;
      scanUnicodeSlice(byBase, cursor, Math.min(end, cursor + ASYNC_CHUNK_SIZE - 1));
    }
  }
  if (resolvedAlternatives) return resolvedAlternatives;
  addHangulSyllableAlternatives(byBase);
  resolvedAlternatives = byBase;
  return byBase;
}

function getLeadingAlternativesSync(): Map<string, string[]> {
  if (resolvedAlternatives) return resolvedAlternatives;
  const byBase = buildLeadingAlternativesSync();
  resolvedAlternatives = byBase;
  pendingAlternatives = Promise.resolve(byBase);
  return byBase;
}

function collectPrefixes(nonAscii: readonly string[], byBase: Map<string, string[]>): string[] {
  const prefixes = new Set<string>();
  for (const key of nonAscii) {
    const base = firstCodePoint(key.normalize('NFD'));
    prefixes.add(base);
    for (const other of byBase.get(base) ?? []) prefixes.add(other);
  }
  return [...prefixes];
}

function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(createPrepareAbortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(createPrepareAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Synchronous variant for callers already inside an active IndexedDB/Dexie transaction.
 * Never yields to macrotask timers, preventing premature transaction auto-commit during cold starts
 * or while a shared async preparation is in flight.
 */
export function prepareCaseKeySearchSync(keys: readonly string[]) {
  const ascii = keys.filter((key) => isAscii.test(key));
  const nonAscii = keys.filter((key) => !isAscii.test(key));
  const prefixes = nonAscii.length ? collectPrefixes(nonAscii, getLeadingAlternativesSync()) : [];
  return { ascii, prefixes };
}

/** Limit non-ASCII key lookups to possible leading characters, then compare the full case-folded word. */
export async function prepareCaseKeySearch(
  keys: readonly string[],
  options?: PrepareCaseKeySearchOptions,
) {
  const signal = options?.signal;
  if (signal?.aborted) {
    throw createPrepareAbortError();
  }
  const ascii = keys.filter((key) => isAscii.test(key));
  const nonAscii = keys.filter((key) => !isAscii.test(key));
  if (!nonAscii.length) {
    return { ascii, prefixes: [] };
  }
  // This cache depends only on the runtime's Unicode rules, never on stored words.
  if (resolvedAlternatives) {
    return { ascii, prefixes: collectPrefixes(nonAscii, resolvedAlternatives) };
  }
  const sharedPromise = (pendingAlternatives ??= loadLeadingAlternativesAsync().catch((error) => {
    pendingAlternatives = undefined;
    throw error;
  }));
  const byBase = await awaitWithAbort(sharedPromise, signal);
  return { ascii, prefixes: collectPrefixes(nonAscii, byBase) };
}

import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { UNSAFE_NavigationContext, useLocation, type To } from 'react-router';

export interface NavigationGuardTarget {
  action: 'PUSH' | 'REPLACE' | 'POP';
  nextPathname: string | null;
  delta?: number;
}

export interface UseNavigationGuardOptions {
  /** Whether leaving the current page should be guarded. */
  when: boolean;
  /** Optional predicate returning false to allow safe in-page navigations (e.g. target switch). */
  shouldBlock?: (target: NavigationGuardTarget) => boolean;
  /** Called right before executing a confirmed leave navigation. */
  onConfirmLeave?: () => void;
}

export interface NavigationGuardState {
  blocked: boolean;
  cancel: () => void;
  proceed: () => void;
}

type PendingNavigation =
  | { kind: 'push'; to: To; state?: unknown; opts?: unknown }
  | { kind: 'replace'; to: To; state?: unknown; opts?: unknown }
  | { kind: 'go'; delta: number }
  | { kind: 'pop-nav-key'; targetKey: string; targetHash: string }
  | { kind: 'pop-delta'; delta: number; targetHash: string }
  | { kind: 'pop-hash'; targetHash: string };

type PatchedNavigator = {
  push: (to: To, state?: unknown, opts?: unknown) => void;
  replace: (to: To, state?: unknown, opts?: unknown) => void;
  go: (delta: number) => void;
};

interface NavigationEntryLike {
  readonly key: string;
  readonly index: number;
  readonly url: string | null;
}

interface NavigationTransitionLike {
  committed?: Promise<unknown>;
  finished?: Promise<unknown>;
}

interface NavigationApiLike {
  readonly currentEntry: NavigationEntryLike | null;
  entries: () => NavigationEntryLike[];
  traverseTo: (key: string) => NavigationTransitionLike;
}

type GuardHistoryState = Record<string, unknown> & {
  idx?: unknown;
  __wfGuardToken?: unknown;
};

const GUARD_TOKEN_KEY = '__wfGuardToken';
const MAX_RECOVERY_ATTEMPTS = 12;
const HISTORY_FALLBACK_WATCHDOG_MS = 180;

let nextGuardTokenSeq = 1;

function allocateGuardToken(): string {
  nextGuardTokenSeq += 1;
  return `wf-guard-${nextGuardTokenSeq}`;
}

function getNavigationApi(): NavigationApiLike | null {
  if (typeof window === 'undefined') return null;
  const nav = (window as unknown as { navigation?: unknown }).navigation as
    | Partial<NavigationApiLike>
    | undefined;
  if (
    nav &&
    typeof nav.traverseTo === 'function' &&
    typeof nav.entries === 'function' &&
    nav.currentEntry &&
    typeof nav.currentEntry.key === 'string' &&
    typeof nav.currentEntry.index === 'number'
  ) {
    return nav as NavigationApiLike;
  }
  return null;
}

function readNavigationEntry(): NavigationEntryLike | null {
  const nav = getNavigationApi();
  return nav?.currentEntry ?? null;
}

function findNavigationEntryByKey(key: string): NavigationEntryLike | null {
  const nav = getNavigationApi();
  if (!nav) return null;
  try {
    return nav.entries().find((entry) => entry.key === key) ?? null;
  } catch {
    return null;
  }
}

function readHistoryIdx(): number | null {
  if (typeof window === 'undefined') return null;
  const state = window.history.state as GuardHistoryState | null;
  if (typeof state?.idx === 'number' && Number.isFinite(state.idx)) return state.idx;
  return null;
}

function readGuardToken(): string | null {
  if (typeof window === 'undefined') return null;
  const state = window.history.state as GuardHistoryState | null;
  return typeof state?.[GUARD_TOKEN_KEY] === 'string' ? state[GUARD_TOKEN_KEY] : null;
}

function cloneHistoryStateObject(): Record<string, unknown> | null {
  if (typeof window === 'undefined') return null;
  const state = window.history.state;
  if (state === null || state === undefined) return {};
  if (typeof state === 'object') return { ...(state as Record<string, unknown>) };
  return null;
}

/**
 * Stamp a private guard token ONLY on the guarded entry when Navigation API is unavailable.
 * Preserves all existing `history.state` fields and NEVER invents or overwrites `idx`.
 */
function ensureGuardedEntryToken(existingToken: string | null): string | null {
  if (typeof window === 'undefined') return null;
  const current = readGuardToken();
  if (current && current === existingToken) return current;
  const base = cloneHistoryStateObject();
  if (base === null) return null;
  const token = allocateGuardToken();
  try {
    window.history.replaceState({ ...base, [GUARD_TOKEN_KEY]: token }, '');
    return token;
  } catch {
    return null;
  }
}

/**
 * Module-level popstate dispatcher registered strictly BEFORE React mounts `<HashRouter>`.
 * Per DOM Event spec, listeners on `window` (event target) fire in registration order
 * regardless of capture/bubble phase; registering here guarantees the active guard intercepts
 * browser Back/Forward BEFORE HashRouter's `history.listen` unmounts the page.
 *
 * Unlike the previous implementation, this dispatcher NEVER fabricates or mutates `history.state.idx`
 * on unindexed entries.
 */
const activePopStateGuards = new Set<(event: PopStateEvent) => void>();

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', (event) => {
    for (const guard of [...activePopStateGuards]) {
      guard(event);
    }
  });
}

function stripQueryAndHash(raw: string): string {
  const hashIdx = raw.indexOf('#');
  const withoutHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
  const queryIdx = withoutHash.indexOf('?');
  return queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash;
}

function extractPathname(to: To, currentPathname: string): string | null {
  if (typeof to === 'string') {
    const clean = stripQueryAndHash(to);
    if (!clean) return currentPathname;
    if (clean.startsWith('/')) return clean;
    try {
      return new URL(clean, `http://localhost${currentPathname}`).pathname;
    } catch {
      return clean;
    }
  }
  if (to && typeof to === 'object') {
    if (typeof to.pathname === 'string' && to.pathname.length > 0) {
      return stripQueryAndHash(to.pathname);
    }
    return currentPathname;
  }
  return null;
}

function extractHashPathname(hash: string): string | null {
  const body = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!body) return '/';
  const clean = stripQueryAndHash(body);
  if (!clean) return '/';
  return clean.startsWith('/') ? clean : `/${clean}`;
}

function extractHashTo(hash: string): string {
  const body = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!body) return '/';
  return body.startsWith('/') ? body : `/${body}`;
}

function normalizeHashTarget(hash: string): string {
  if (!hash) return '#/';
  return hash.startsWith('#') ? hash : `#${hash}`;
}

type RecoveryState =
  | {
      mode: 'nav-api';
      targetKey: string;
      targetHash: string;
      attempts: number;
      watchdogId: number | null;
    }
  | {
      mode: 'history-delta';
      targetToken: string | null;
      targetIdx: number | null;
      targetHash: string;
      stepIssued: number;
      attempts: number;
      watchdogId: number | null;
    }
  | {
      mode: 'history-probe';
      targetToken: string | null;
      targetIdx: number | null;
      targetHash: string;
      /** Current offset from the blocked user entry U (0 = at U, +1 = probed forward once, -1 = probed back once). */
      offsetFromUserEntry: number;
      /** Remaining offsets relative to U to probe, e.g. [+1, -1]. */
      remainingOffsets: number[];
      /** Offset currently in flight. */
      inFlightOffset: number;
      attempts: number;
      watchdogId: number | null;
    };

/**
 * Router-compatible navigation guard for React Router HashRouter & MemoryRouter without
 * requiring a full data-router migration.
 *
 * Direction & recovery strategy:
 * - Tier 1 (Chromium & modern WebKit with Navigation API): identifies entries strictly by
 *   `window.navigation.currentEntry.key` and uses idempotent `navigation.traverseTo(guardKey)`
 *   to return to the exact guarded entry (and `traverseTo(targetKey)` on confirmed leave).
 *   Zero mutation of `history.state`, zero reliance on `history.state.idx`, exact direction
 *   even for unindexed/mixed/duplicate-URL entries and rapid consecutive Back/Forward bursts.
 * - Tier 2 (Fallback when Navigation API is absent, e.g. jsdom / Firefox / older Safari):
 *   stamps a private `__wfGuardToken` ONLY on the guarded entry (preserving all existing
 *   `history.state` fields, never inventing `idx`), uses `idx` delta only when both entries
 *   have plausible finite indices, and uses a bounded bidirectional probe (+1 / -1) with
 *   safe `pushState` exit if the guarded entry is unreachable so recovery never deadlocks.
 */
export function useNavigationGuard({
  when,
  shouldBlock,
  onConfirmLeave,
}: UseNavigationGuardOptions): NavigationGuardState {
  const navContext = useContext(UNSAFE_NavigationContext);
  const location = useLocation();

  const [blocked, setBlocked] = useState(false);

  const whenRef = useRef(when);
  whenRef.current = when;
  const shouldBlockRef = useRef(shouldBlock);
  shouldBlockRef.current = shouldBlock;
  const onConfirmLeaveRef = useRef(onConfirmLeave);
  onConfirmLeaveRef.current = onConfirmLeave;
  const locationRef = useRef(location);
  locationRef.current = location;

  const mountedRef = useRef(true);
  const pendingRef = useRef<PendingNavigation | null>(null);
  const bypassingRef = useRef(false);
  const bypassingPopRef = useRef(false);
  const confirmedLeaveRef = useRef(false);
  const recoveryRef = useRef<RecoveryState | null>(null);
  const queuedProceedRef = useRef<(() => void) | null>(null);
  const beforeUnloadHandlerRef = useRef<((event: BeforeUnloadEvent) => void) | null>(null);

  const guardNavKeyRef = useRef<string | null>(readNavigationEntry()?.key ?? null);
  const guardNavIndexRef = useRef<number | null>(readNavigationEntry()?.index ?? null);
  const guardTokenRef = useRef<string | null>(null);
  const guardIdxRef = useRef<number | null>(readHistoryIdx());
  const guardHashRef = useRef<string>(typeof window !== 'undefined' ? window.location.hash : '');
  const guardHistoryLengthRef = useRef<number>(
    typeof window !== 'undefined' ? window.history.length : 0,
  );
  const guardStateSnapshotRef = useRef<Record<string, unknown> | null>(cloneHistoryStateObject());

  const origPushRef = useRef<PatchedNavigator['push'] | null>(null);
  const origReplaceRef = useRef<PatchedNavigator['replace'] | null>(null);
  const origGoRef = useRef<PatchedNavigator['go'] | null>(null);

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const clearRecoveryWatchdog = useCallback((state: RecoveryState | null) => {
    if (state && state.watchdogId !== null && typeof window !== 'undefined') {
      window.clearTimeout(state.watchdogId);
      state.watchdogId = null;
    }
  }, []);

  const clearRecovery = useCallback(() => {
    clearRecoveryWatchdog(recoveryRef.current);
    recoveryRef.current = null;
  }, [clearRecoveryWatchdog]);

  const flushQueuedProceed = useCallback(() => {
    const queued = queuedProceedRef.current;
    queuedProceedRef.current = null;
    if (queued && mountedRef.current) {
      queued();
    }
  }, []);

  const isAtGuardedEntry = useCallback((): boolean => {
    if (typeof window === 'undefined') return true;
    const navEntry = readNavigationEntry();
    if (navEntry && guardNavKeyRef.current !== null) {
      return navEntry.key === guardNavKeyRef.current;
    }
    const token = guardTokenRef.current;
    if (token !== null) {
      return readGuardToken() === token && window.location.hash === guardHashRef.current;
    }
    const liveIdx = readHistoryIdx();
    if (guardIdxRef.current !== null && liveIdx !== null) {
      return liveIdx === guardIdxRef.current && window.location.hash === guardHashRef.current;
    }
    return window.location.hash === guardHashRef.current;
  }, []);

  /**
   * Safe terminal exit from recovery when the original guarded history entry cannot be
   * reached (e.g. evicted from session history or bounded retries exhausted).
   * Restores the guarded URL so URL & React UI remain 100% consistent and never stays stuck.
   */
  const exitRecoveryViaSafeFallback = useCallback(() => {
    clearRecovery();
    if (!mountedRef.current || typeof window === 'undefined') return;

    // If the user already confirmed leaving, execute the pending leave immediately.
    if (confirmedLeaveRef.current) {
      flushQueuedProceed();
      return;
    }

    const fallbackHash = normalizeHashTarget(guardHashRef.current);
    if (window.location.hash !== fallbackHash) {
      try {
        const snapshot = guardStateSnapshotRef.current
          ? { ...guardStateSnapshotRef.current }
          : {};
        if (guardTokenRef.current) {
          snapshot[GUARD_TOKEN_KEY] = guardTokenRef.current;
        }
        window.history.pushState(snapshot, '', fallbackHash);
      } catch {
        // Ignore history restrictions in sandboxed environments.
      }
    }

    // Re-capture current entry pointer as the active guarded entry.
    const liveNav = readNavigationEntry();
    guardNavKeyRef.current = liveNav?.key ?? null;
    guardNavIndexRef.current = liveNav?.index ?? null;
    guardIdxRef.current = readHistoryIdx();
    guardHashRef.current = window.location.hash;
    guardHistoryLengthRef.current = window.history.length;
    guardStateSnapshotRef.current = cloneHistoryStateObject();
    if (!liveNav) {
      guardTokenRef.current = ensureGuardedEntryToken(guardTokenRef.current);
    }

    // Convert any relative delta pending navigation into an explicit hash navigation so
    // "放弃并离开" still navigates accurately to the user's intended destination.
    const pending = pendingRef.current;
    if (pending && (pending.kind === 'pop-delta' || pending.kind === 'pop-nav-key')) {
      pendingRef.current = { kind: 'pop-hash', targetHash: pending.targetHash };
    }
  }, [clearRecovery, flushQueuedProceed]);

  // Sync confirmed history pointer whenever the router commits a location change.
  useLayoutEffect(() => {
    mountedRef.current = true;
    clearRecovery();
    const liveNav = readNavigationEntry();
    guardNavKeyRef.current = liveNav?.key ?? null;
    guardNavIndexRef.current = liveNav?.index ?? null;
    guardIdxRef.current = readHistoryIdx();
    guardHashRef.current = typeof window !== 'undefined' ? window.location.hash : '';
    guardHistoryLengthRef.current = typeof window !== 'undefined' ? window.history.length : 0;
    guardStateSnapshotRef.current = cloneHistoryStateObject();
    // Only stamp private token when Navigation API is unavailable so history.state stays clean.
    guardTokenRef.current = liveNav ? null : ensureGuardedEntryToken(null);
    confirmedLeaveRef.current = false;
  }, [location.key, location.pathname, location.search, location.hash, clearRecovery]);

  // Release any stale blocked state immediately when guarding turns off (e.g. draft cleared or restore terminal).
  useEffect(() => {
    if (!when) {
      pendingRef.current = null;
      queuedProceedRef.current = null;
      setBlocked(false);
    }
  }, [when]);

  const checkShouldBlock = useCallback((target: NavigationGuardTarget): boolean => {
    if (!whenRef.current || confirmedLeaveRef.current) return false;
    if (shouldBlockRef.current) {
      return shouldBlockRef.current(target);
    }
    return true;
  }, []);

  // Intercept in-app navigator calls (Link, NavLink, NavBar, TabBar, programmatic navigate).
  useLayoutEffect(() => {
    const navigator = navContext.navigator as unknown as PatchedNavigator;
    const origPush = navigator.push;
    const origReplace = navigator.replace;
    const origGo = navigator.go;

    origPushRef.current = origPush;
    origReplaceRef.current = origReplace;
    origGoRef.current = origGo;

    navigator.push = function guardedPush(to: To, state?: unknown, opts?: unknown) {
      if (bypassingRef.current || confirmedLeaveRef.current || !whenRef.current) {
        return origPush.call(navigator, to, state, opts);
      }
      const nextPathname = extractPathname(to, locationRef.current.pathname);
      if (!checkShouldBlock({ action: 'PUSH', nextPathname })) {
        return origPush.call(navigator, to, state, opts);
      }
      pendingRef.current = { kind: 'push', to, state, opts };
      setBlocked(true);
    };

    navigator.replace = function guardedReplace(to: To, state?: unknown, opts?: unknown) {
      if (bypassingRef.current || confirmedLeaveRef.current || !whenRef.current) {
        return origReplace.call(navigator, to, state, opts);
      }
      const nextPathname = extractPathname(to, locationRef.current.pathname);
      if (!checkShouldBlock({ action: 'REPLACE', nextPathname })) {
        return origReplace.call(navigator, to, state, opts);
      }
      pendingRef.current = { kind: 'replace', to, state, opts };
      setBlocked(true);
    };

    navigator.go = function guardedGo(delta: number) {
      if (delta === 0 || bypassingRef.current || confirmedLeaveRef.current || !whenRef.current) {
        return origGo.call(navigator, delta);
      }
      if (!checkShouldBlock({ action: 'POP', nextPathname: null, delta })) {
        return origGo.call(navigator, delta);
      }
      pendingRef.current = { kind: 'go', delta };
      setBlocked(true);
    };

    return () => {
      navigator.push = origPush;
      navigator.replace = origReplace;
      navigator.go = origGo;
      origPushRef.current = null;
      origReplaceRef.current = null;
      origGoRef.current = null;
    };
  }, [navContext.navigator, checkShouldBlock]);

  // Register with the module-level popstate dispatcher (guaranteed to fire BEFORE HashRouter).
  useLayoutEffect(() => {
    if (typeof window === 'undefined') return undefined;
    let effectAlive = true;

    const scheduleWatchdog = (state: RecoveryState, onTimeout: () => void) => {
      clearRecoveryWatchdog(state);
      state.watchdogId = window.setTimeout(() => {
        state.watchdogId = null;
        if (!effectAlive || !mountedRef.current || recoveryRef.current !== state) return;
        onTimeout();
      }, HISTORY_FALLBACK_WATCHDOG_MS);
    };

    const issueNavApiReturn = (state: Extract<RecoveryState, { mode: 'nav-api' }>) => {
      const nav = getNavigationApi();
      if (!nav || !findNavigationEntryByKey(state.targetKey)) {
        exitRecoveryViaSafeFallback();
        return;
      }
      if (nav.currentEntry?.key === state.targetKey) {
        clearRecovery();
        flushQueuedProceed();
        return;
      }
      if (state.attempts >= MAX_RECOVERY_ATTEMPTS) {
        exitRecoveryViaSafeFallback();
        return;
      }
      state.attempts += 1;
      scheduleWatchdog(state, () => {
        if (isAtGuardedEntry()) {
          clearRecovery();
          flushQueuedProceed();
          return;
        }
        const liveNav = getNavigationApi();
        if (liveNav && findNavigationEntryByKey(state.targetKey) && state.attempts < MAX_RECOVERY_ATTEMPTS) {
          issueNavApiReturn(state);
        } else {
          exitRecoveryViaSafeFallback();
        }
      });

      try {
        const transition = nav.traverseTo(state.targetKey);
        transition.finished?.then(
          () => {
            if (!effectAlive || !mountedRef.current || recoveryRef.current !== state) return;
            if (isAtGuardedEntry()) {
              clearRecovery();
              flushQueuedProceed();
            }
          },
          () => {
            if (!effectAlive || !mountedRef.current || recoveryRef.current !== state) return;
            // Superseded by another rapid navigation (popstate will drive next recovery)
            // or target entry vanished (verify immediately).
            if (!findNavigationEntryByKey(state.targetKey)) {
              exitRecoveryViaSafeFallback();
            }
          },
        );
      } catch {
        exitRecoveryViaSafeFallback();
      }
    };

    const advanceHistoryProbe = (state: Extract<RecoveryState, { mode: 'history-probe' }>) => {
      if (state.remainingOffsets.length === 0 || state.attempts >= MAX_RECOVERY_ATTEMPTS) {
        exitRecoveryViaSafeFallback();
        return;
      }
      const nextTargetOffset = state.remainingOffsets.shift()!;
      const step = nextTargetOffset - state.offsetFromUserEntry;
      state.inFlightOffset = nextTargetOffset;
      state.attempts += 1;
      scheduleWatchdog(state, () => {
        // No popstate arrived -> `history.go(step)` was out of bounds, so pointer is still at
        // `state.offsetFromUserEntry`. Try next candidate offset or exit safely.
        advanceHistoryProbe(state);
      });
      window.history.go(step);
    };

    const startHistoryFallbackRecovery = (userTargetHash: string) => {
      const liveIdx = readHistoryIdx();
      const prevIdx = guardIdxRef.current;
      const liveLen = window.history.length;
      const prevLen = guardHistoryLengthRef.current;

      // Case 1: Both entries have finite indices with a plausible step inside history bounds.
      if (
        prevIdx !== null &&
        liveIdx !== null &&
        liveIdx !== prevIdx &&
        Math.abs(prevIdx - liveIdx) < Math.max(liveLen, 2)
      ) {
        const stepToGuard = prevIdx - liveIdx;
        const state: Extract<RecoveryState, { mode: 'history-delta' }> = {
          mode: 'history-delta',
          targetToken: guardTokenRef.current,
          targetIdx: prevIdx,
          targetHash: guardHashRef.current,
          stepIssued: stepToGuard,
          attempts: 1,
          watchdogId: null,
        };
        recoveryRef.current = state;
        pendingRef.current = { kind: 'pop-delta', delta: -stepToGuard, targetHash: userTargetHash };
        scheduleWatchdog(state, () => {
          if (isAtGuardedEntry()) {
            clearRecovery();
            flushQueuedProceed();
            return;
          }
          // Delta was out of bounds or mismatched -> switch to bounded probe from current position.
          const probeState: Extract<RecoveryState, { mode: 'history-probe' }> = {
            mode: 'history-probe',
            targetToken: guardTokenRef.current,
            targetIdx: prevIdx,
            targetHash: guardHashRef.current,
            offsetFromUserEntry: 0,
            remainingOffsets: [1, -1, 2, -2],
            inFlightOffset: 0,
            attempts: state.attempts,
            watchdogId: null,
          };
          recoveryRef.current = probeState;
          advanceHistoryProbe(probeState);
        });
        window.history.go(stepToGuard);
        return;
      }

      // Case 2: Direction unknown (unindexed entry or gap). If history grew (native hash push),
      // probe -1 first; otherwise probe +1 (Back) first, then -1 (Forward), bounded to ±2.
      const probeOrder = liveLen > prevLen ? [-1, 1, -2, 2] : [1, -1, 2, -2];
      const probeState: Extract<RecoveryState, { mode: 'history-probe' }> = {
        mode: 'history-probe',
        targetToken: guardTokenRef.current,
        targetIdx: prevIdx,
        targetHash: guardHashRef.current,
        offsetFromUserEntry: 0,
        remainingOffsets: probeOrder,
        inFlightOffset: 0,
        attempts: 0,
        watchdogId: null,
      };
      recoveryRef.current = probeState;
      pendingRef.current = { kind: 'pop-hash', targetHash: userTargetHash };
      advanceHistoryProbe(probeState);
    };

    const onPopState = (event: PopStateEvent) => {
      // 1. Active recovery state machine: absorb popstate from HashRouter and drive to completion.
      const rec = recoveryRef.current;
      if (rec !== null) {
        event.stopImmediatePropagation();

        if (isAtGuardedEntry()) {
          // If probe landed on the guarded entry, refine pending navigation with exact reverse delta!
          if (
            rec.mode === 'history-probe' &&
            pendingRef.current?.kind === 'pop-hash' &&
            rec.inFlightOffset !== 0
          ) {
            pendingRef.current = {
              kind: 'pop-delta',
              delta: -rec.inFlightOffset,
              targetHash: pendingRef.current.targetHash,
            };
          }
          clearRecovery();
          flushQueuedProceed();
          return;
        }

        // Unexpected popstate arrived during recovery (e.g. rapid 2nd/3rd Back, or probe landed on neighbor).
        if (rec.mode === 'nav-api') {
          const liveNav = readNavigationEntry();
          // Update pending target to the user's latest navigation intent (unless leave already confirmed).
          if (!confirmedLeaveRef.current && whenRef.current && liveNav) {
            pendingRef.current = {
              kind: 'pop-nav-key',
              targetKey: liveNav.key,
              targetHash: window.location.hash,
            };
          }
          issueNavApiReturn(rec);
          return;
        }

        if (rec.mode === 'history-probe') {
          rec.offsetFromUserEntry = rec.inFlightOffset;
          advanceHistoryProbe(rec);
          return;
        }

        // history-delta landed on an unexpected entry (e.g. rapid double-back in non-Nav-API browser).
        const liveIdx = readHistoryIdx();
        const targetIdx = rec.targetIdx;
        if (
          targetIdx !== null &&
          liveIdx !== null &&
          liveIdx !== targetIdx &&
          rec.attempts < MAX_RECOVERY_ATTEMPTS &&
          Math.abs(targetIdx - liveIdx) < Math.max(window.history.length, 2)
        ) {
          const nextStep = targetIdx - liveIdx;
          rec.attempts += 1;
          rec.stepIssued = nextStep;
          if (!confirmedLeaveRef.current && whenRef.current) {
            pendingRef.current = {
              kind: 'pop-delta',
              delta: -nextStep,
              targetHash: window.location.hash,
            };
          }
          scheduleWatchdog(rec, () => {
            if (isAtGuardedEntry()) {
              clearRecovery();
              flushQueuedProceed();
            } else {
              exitRecoveryViaSafeFallback();
            }
          });
          window.history.go(nextStep);
          return;
        }

        exitRecoveryViaSafeFallback();
        return;
      }

      // 2. Allow confirmed leave navigation through cleanly to HashRouter.
      if (confirmedLeaveRef.current || bypassingPopRef.current) {
        bypassingPopRef.current = false;
        return;
      }

      if (!whenRef.current) {
        return;
      }

      if (isAtGuardedEntry()) {
        return;
      }

      const nextHash = window.location.hash;
      const nextPathname = extractHashPathname(nextHash);
      const liveNav = readNavigationEntry();
      const liveIdx = readHistoryIdx();

      let estimatedDelta: number | undefined;
      if (liveNav && guardNavIndexRef.current !== null && liveNav.index !== guardNavIndexRef.current) {
        estimatedDelta = liveNav.index - guardNavIndexRef.current;
      } else if (guardIdxRef.current !== null && liveIdx !== null && liveIdx !== guardIdxRef.current) {
        estimatedDelta = liveIdx - guardIdxRef.current;
      } else if (window.history.length > guardHistoryLengthRef.current) {
        estimatedDelta = 1;
      }

      if (!checkShouldBlock({ action: 'POP', nextPathname, delta: estimatedDelta })) {
        return;
      }

      // Stop HashRouter from unmounting the guarded page and restore to the guarded entry.
      event.stopImmediatePropagation();
      setBlocked(true);

      // Tier 1: Exact key-based recovery via Navigation API.
      if (liveNav && guardNavKeyRef.current !== null) {
        pendingRef.current = {
          kind: 'pop-nav-key',
          targetKey: liveNav.key,
          targetHash: nextHash,
        };
        const navState: Extract<RecoveryState, { mode: 'nav-api' }> = {
          mode: 'nav-api',
          targetKey: guardNavKeyRef.current,
          targetHash: guardHashRef.current,
          attempts: 0,
          watchdogId: null,
        };
        recoveryRef.current = navState;
        issueNavApiReturn(navState);
        return;
      }

      // Tier 2: Pure History API recovery (never fabricates idx on unindexed entries).
      startHistoryFallbackRecovery(nextHash);
    };

    activePopStateGuards.add(onPopState);
    return () => {
      effectAlive = false;
      activePopStateGuards.delete(onPopState);
      clearRecovery();
      queuedProceedRef.current = null;
      pendingRef.current = null;
    };
  }, [
    checkShouldBlock,
    clearRecovery,
    clearRecoveryWatchdog,
    exitRecoveryViaSafeFallback,
    flushQueuedProceed,
    isAtGuardedEntry,
  ]);

  // Register beforeunload strictly while `when` is true; clean up immediately when false or unmounted.
  useEffect(() => {
    if (typeof window === 'undefined' || !when || confirmedLeaveRef.current) {
      if (beforeUnloadHandlerRef.current && typeof window !== 'undefined') {
        window.removeEventListener('beforeunload', beforeUnloadHandlerRef.current);
        beforeUnloadHandlerRef.current = null;
      }
      return undefined;
    }

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!whenRef.current || confirmedLeaveRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    beforeUnloadHandlerRef.current = handleBeforeUnload;
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      if (beforeUnloadHandlerRef.current === handleBeforeUnload) {
        beforeUnloadHandlerRef.current = null;
      }
    };
  }, [when]);

  const cancel = useCallback(() => {
    if (confirmedLeaveRef.current) return;
    pendingRef.current = null;
    queuedProceedRef.current = null;
    setBlocked(false);
  }, []);

  const executePending = useCallback(
    (pending: PendingNavigation) => {
      const navigator = navContext.navigator as unknown as PatchedNavigator;
      const origPush = origPushRef.current ?? navigator.push;
      const origReplace = origReplaceRef.current ?? navigator.replace;
      const origGo = origGoRef.current ?? navigator.go;

      bypassingRef.current = true;
      try {
        if (pending.kind === 'push') {
          origPush.call(navigator, pending.to, pending.state, pending.opts);
        } else if (pending.kind === 'replace') {
          origReplace.call(navigator, pending.to, pending.state, pending.opts);
        } else if (pending.kind === 'go') {
          bypassingPopRef.current = true;
          origGo.call(navigator, pending.delta);
        } else if (pending.kind === 'pop-nav-key' && typeof window !== 'undefined') {
          const nav = getNavigationApi();
          if (nav && findNavigationEntryByKey(pending.targetKey)) {
            if (nav.currentEntry?.key === pending.targetKey) {
              // Browser pointer is already at the target entry; notify HashRouter cleanly.
              window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
            } else {
              bypassingPopRef.current = true;
              try {
                nav.traverseTo(pending.targetKey).finished?.catch(() => {
                  // Ignore if another user navigation superseded the confirmed leave.
                });
              } catch {
                origPush.call(navigator, extractHashTo(pending.targetHash));
              }
            }
          } else {
            origPush.call(navigator, extractHashTo(pending.targetHash));
          }
        } else if (pending.kind === 'pop-delta' && typeof window !== 'undefined') {
          bypassingPopRef.current = true;
          window.history.go(pending.delta);
        } else if (pending.kind === 'pop-hash') {
          origPush.call(navigator, extractHashTo(pending.targetHash));
        }
      } finally {
        bypassingRef.current = false;
      }
    },
    [navContext.navigator],
  );

  const proceed = useCallback(() => {
    // Synchronous guard against same-event-loop double confirmation.
    if (confirmedLeaveRef.current) return;
    confirmedLeaveRef.current = true;

    if (beforeUnloadHandlerRef.current && typeof window !== 'undefined') {
      window.removeEventListener('beforeunload', beforeUnloadHandlerRef.current);
      beforeUnloadHandlerRef.current = null;
    }

    const pending = pendingRef.current;
    pendingRef.current = null;
    setBlocked(false);
    onConfirmLeaveRef.current?.();

    if (!pending) return;

    if (recoveryRef.current !== null) {
      queuedProceedRef.current = () => executePending(pending);
      return;
    }
    executePending(pending);
  }, [executePending]);

  return { blocked, cancel, proceed };
}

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

interface SessionStamp {
  readonly sid: string;
  readonly slot: number;
}

const SESSION_STAMP_KEY = '__wfNav';
const MAX_RECOVERY_ATTEMPTS = 12;
const RECOVERY_DEADMAN_MS = 500;

let nextSessionSeq = 1;

function allocateSessionId(): string {
  nextSessionSeq += 1;
  return `wf-s-${nextSessionSeq}-${Math.random().toString(36).slice(2, 8)}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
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

function hasNavigationApiSupport(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = (window as unknown as { navigation?: unknown }).navigation as
    | Partial<NavigationApiLike>
    | undefined;
  return Boolean(nav && typeof nav.traverseTo === 'function' && typeof nav.entries === 'function');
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

function readSessionStamp(state: unknown = typeof window !== 'undefined' ? window.history.state : null): SessionStamp | null {
  if (!isPlainRecord(state)) return null;
  const raw = state[SESSION_STAMP_KEY];
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.sid === 'string' && typeof raw.slot === 'number' && Number.isSafeInteger(raw.slot)) {
    return { sid: raw.sid, slot: raw.slot };
  }
  return null;
}

function cloneHistoryStateWithoutStamp(state: unknown = typeof window !== 'undefined' ? window.history.state : null): Record<string, unknown> | null {
  if (state === null || state === undefined) return {};
  if (!isPlainRecord(state)) return null;
  const copy: Record<string, unknown> = { ...state };
  delete copy[SESSION_STAMP_KEY];
  return copy;
}

function attachSessionStamp(data: unknown, stamp: SessionStamp): unknown {
  if (data === null || data === undefined) {
    return { [SESSION_STAMP_KEY]: stamp };
  }
  if (isPlainRecord(data)) {
    return { ...data, [SESSION_STAMP_KEY]: stamp };
  }
  // Preserve primitive / exotic state untouched.
  return data;
}

/**
 * Module-level popstate dispatcher registered strictly BEFORE React mounts `<HashRouter>`.
 * Per DOM Event spec, listeners on `window` (event target) fire in registration order
 * regardless of capture/bubble phase; registering here guarantees the active guard intercepts
 * browser Back/Forward BEFORE HashRouter's `history.listen` unmounts the page.
 *
 * When Navigation API is unavailable, we also maintain a strictly contiguous same-document
 * session tape (`{ sid, slot }`) on entries created during this document lifetime (never
 * fabricating `idx`, never storing draft content, and rotating `sid` on reload, BFCache
 * restore, or landing on an unproven entry). Two entries sharing the current `sid` are
 * mathematically guaranteed to lie on the same document with exact signed distance
 * `slotB - slotA`, eliminating blind history probing that could cross-document unload the app.
 */
const activePopStateGuards = new Set<(event: PopStateEvent) => void>();

interface SessionTape {
  sid: string;
  slot: number;
  lastHistoryLen: number;
  installed: boolean;
  nativePushState: History['pushState'] | null;
  nativeReplaceState: History['replaceState'] | null;
}

const sessionTape: SessionTape = {
  sid: allocateSessionId(),
  slot: 0,
  lastHistoryLen: typeof window !== 'undefined' ? window.history.length : 0,
  installed: false,
  nativePushState: null,
  nativeReplaceState: null,
};

function stampCurrentTapeEntry(stamp: SessionStamp): boolean {
  if (typeof window === 'undefined') return false;
  const replaceFn = sessionTape.nativeReplaceState ?? window.history.replaceState;
  const nextState = attachSessionStamp(window.history.state, stamp);
  if (nextState === window.history.state && !isPlainRecord(window.history.state)) {
    return false;
  }
  try {
    replaceFn.call(window.history, nextState, '');
    return true;
  } catch {
    return false;
  }
}

function rotateSessionTape(stampCurrent: boolean): SessionStamp {
  sessionTape.sid = allocateSessionId();
  sessionTape.slot = 0;
  if (typeof window !== 'undefined') {
    sessionTape.lastHistoryLen = window.history.length;
  }
  const stamp: SessionStamp = { sid: sessionTape.sid, slot: 0 };
  if (stampCurrent) {
    stampCurrentTapeEntry(stamp);
  }
  return stamp;
}

function ensureSessionTapeInstalled(): void {
  if (typeof window === 'undefined' || sessionTape.installed || hasNavigationApiSupport()) {
    return;
  }
  sessionTape.installed = true;
  const nativePush = window.history.pushState.bind(window.history);
  const nativeReplace = window.history.replaceState.bind(window.history);
  sessionTape.nativePushState = nativePush;
  sessionTape.nativeReplaceState = nativeReplace;
  sessionTape.lastHistoryLen = window.history.length;

  window.history.pushState = function trackedPushState(
    data: unknown,
    unused: string,
    url?: string | URL | null,
  ) {
    sessionTape.slot += 1;
    const stamped = attachSessionStamp(data, { sid: sessionTape.sid, slot: sessionTape.slot });
    nativePush(stamped, unused, url);
    sessionTape.lastHistoryLen = window.history.length;
  };

  window.history.replaceState = function trackedReplaceState(
    data: unknown,
    unused: string,
    url?: string | URL | null,
  ) {
    const stamped = attachSessionStamp(data, { sid: sessionTape.sid, slot: sessionTape.slot });
    nativeReplace(stamped, unused, url);
    sessionTape.lastHistoryLen = window.history.length;
  };

  // Stamp initial entry so subsequent same-session navigations share this contiguous tape.
  stampCurrentTapeEntry({ sid: sessionTape.sid, slot: sessionTape.slot });

  // BFCache restore after cross-document travel invalidates prior tape contiguity.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      rotateSessionTape(true);
    }
  });
}

if (typeof window !== 'undefined') {
  ensureSessionTapeInstalled();

  window.addEventListener('popstate', (event) => {
    if (!hasNavigationApiSupport()) {
      ensureSessionTapeInstalled();
      const prevLen = sessionTape.lastHistoryLen;
      const liveLen = window.history.length;
      sessionTape.lastHistoryLen = liveLen;

      const stamp = readSessionStamp(window.history.state);
      if (stamp && stamp.sid === sessionTape.sid) {
        sessionTape.slot = stamp.slot;
      } else if (liveLen > prevLen && window.history.state === null) {
        // Strictly proven newly pushed same-document hash entry (e.g. location.hash = '#/x').
        sessionTape.slot += 1;
        stampCurrentTapeEntry({ sid: sessionTape.sid, slot: sessionTape.slot });
      } else if (activePopStateGuards.size === 0) {
        // Unproven entry (e.g. pre-reload history) while no guard is active: start a fresh tape.
        rotateSessionTape(true);
      }
    }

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
      attempts: number;
      watchdogId: number | null;
    }
  | {
      mode: 'history-slot';
      targetSid: string;
      targetSlot: number;
      attempts: number;
      watchdogId: number | null;
    };

/**
 * Router-compatible navigation guard for React Router HashRouter & MemoryRouter without
 * requiring a full data-router migration.
 *
 * Dual-path direction & recovery architecture:
 * - Tier 1 (Chromium & modern WebKit with Navigation API): identifies entries strictly by
 *   `window.navigation.currentEntry.key` and uses idempotent `navigation.traverseTo(guardKey)`
 *   to return to the exact guarded entry (and `traverseTo(targetKey)` on confirmed leave).
 *   Zero mutation of `history.state`, exact direction across unindexed/mixed/duplicate-URL
 *   entries and rapid consecutive Back/Forward bursts.
 * - Tier 2 (Fallback when Navigation API is unavailable, e.g. Firefox / older Safari / jsdom):
 *   NEVER performs blind directional probing (`history.go(±1/±2)`) that could cross-document
 *   unload the SPA to `about:blank` or an external site.
 *   - For entries proven to belong to the current contiguous same-document session tape
 *     (`__wfNav.sid === sessionTape.sid`), uses exact `history.go(guardSlot - entrySlot)`,
 *     preserving back/forward history and custom `history.state`.
 *   - For unproven entries (e.g. pre-reload unindexed entries adjacent to `about:blank` or
 *     external origins), restores the guarded URL conservatively via `pushState` directly on
 *     top of the blocked entry (zero `history.go`, zero cross-document risk, constant
 *     `history.length` across repeated cancels, and exact `-1` leave back to the original
 *     blocked entry with its custom `history.state` intact).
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
  const locationEpochRef = useRef(0);
  const leaveAttemptRef = useRef(0);
  const pendingRef = useRef<PendingNavigation | null>(null);
  const bypassingRef = useRef(false);
  const bypassingPopRef = useRef(false);
  const confirmedLeaveRef = useRef(false);
  const recoveryRef = useRef<RecoveryState | null>(null);
  const queuedProceedRef = useRef<(() => void) | null>(null);
  const beforeUnloadHandlerRef = useRef<((event: BeforeUnloadEvent) => void) | null>(null);

  const guardNavKeyRef = useRef<string | null>(readNavigationEntry()?.key ?? null);
  const guardNavIndexRef = useRef<number | null>(readNavigationEntry()?.index ?? null);
  const guardSidRef = useRef<string | null>(null);
  const guardSlotRef = useRef<number | null>(null);
  const guardHashRef = useRef<string>(typeof window !== 'undefined' ? window.location.hash : '');
  const guardStateSnapshotRef = useRef<Record<string, unknown> | null>(cloneHistoryStateWithoutStamp());

  const origPushRef = useRef<PatchedNavigator['push'] | null>(null);
  const origReplaceRef = useRef<PatchedNavigator['replace'] | null>(null);
  const origGoRef = useRef<PatchedNavigator['go'] | null>(null);

  /**
   * Idempotent synchronization of `beforeunload`: registered strictly while the guard is
   * mounted, `when` is true, and a leave is not actively confirmed. Guarantees zero
   * duplicate listeners and clean re-attachment if a confirmed leave fails on this page.
   */
  const syncBeforeUnload = useCallback(() => {
    if (typeof window === 'undefined') return;
    const shouldAttach = mountedRef.current && whenRef.current && !confirmedLeaveRef.current;
    if (shouldAttach) {
      if (!beforeUnloadHandlerRef.current) {
        const handleBeforeUnload = (event: BeforeUnloadEvent) => {
          if (!mountedRef.current || !whenRef.current || confirmedLeaveRef.current) return;
          event.preventDefault();
          event.returnValue = '';
        };
        beforeUnloadHandlerRef.current = handleBeforeUnload;
        window.addEventListener('beforeunload', handleBeforeUnload);
      }
    } else if (beforeUnloadHandlerRef.current) {
      window.removeEventListener('beforeunload', beforeUnloadHandlerRef.current);
      beforeUnloadHandlerRef.current = null;
    }
  }, []);

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      locationEpochRef.current += 1;
      leaveAttemptRef.current += 1;
      if (beforeUnloadHandlerRef.current && typeof window !== 'undefined') {
        window.removeEventListener('beforeunload', beforeUnloadHandlerRef.current);
        beforeUnloadHandlerRef.current = null;
      }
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

  const captureCurrentGuardedPointer = useCallback(() => {
    if (typeof window === 'undefined') return;
    const liveNav = readNavigationEntry();
    guardNavKeyRef.current = liveNav?.key ?? null;
    guardNavIndexRef.current = liveNav?.index ?? null;
    guardHashRef.current = window.location.hash;
    guardStateSnapshotRef.current = cloneHistoryStateWithoutStamp();

    if (liveNav) {
      guardSidRef.current = null;
      guardSlotRef.current = null;
      return;
    }

    ensureSessionTapeInstalled();
    const existing = readSessionStamp(window.history.state);
    if (existing && existing.sid === sessionTape.sid) {
      sessionTape.slot = existing.slot;
      guardSidRef.current = existing.sid;
      guardSlotRef.current = existing.slot;
    } else {
      const fresh = rotateSessionTape(true);
      guardSidRef.current = fresh.sid;
      guardSlotRef.current = fresh.slot;
    }
  }, []);

  const isAtGuardedEntry = useCallback((): boolean => {
    if (typeof window === 'undefined') return true;
    const navEntry = readNavigationEntry();
    if (navEntry && guardNavKeyRef.current !== null) {
      return navEntry.key === guardNavKeyRef.current;
    }
    const stamp = readSessionStamp(window.history.state);
    if (stamp && guardSidRef.current !== null && guardSlotRef.current !== null) {
      return (
        stamp.sid === guardSidRef.current &&
        stamp.slot === guardSlotRef.current &&
        window.location.hash === guardHashRef.current
      );
    }
    return window.location.hash === guardHashRef.current;
  }, []);

  /**
   * Conservative, zero-`history.go` restoration onto the guarded URL.
   * Used when:
   * - Tier 2 encounters an unproven entry (cannot prove same-document direction/distance
   *   without risking cross-document unload to `about:blank` or an external site), or
   * - A recovery target entry vanished or deadman watchdog expired.
   *
   * Pushes the guarded URL directly above the current blocked entry `U` without mutating
   * `U`'s `history.state`. Repeating Back -> Cancel replaces the same single forward entry,
   * keeping `history.length` bounded, and confirming Leave uses `history.go(-1)` back to `U`
   * with `U`'s original `history.state` preserved.
   */
  const restoreViaConservativePushState = useCallback(
    (blockedTargetHash: string) => {
      clearRecovery();
      if (!mountedRef.current || typeof window === 'undefined') return;

      if (confirmedLeaveRef.current) {
        const currentIsGuard = window.location.hash === normalizeHashTarget(guardHashRef.current);
        if (currentIsGuard) {
          flushQueuedProceed();
        } else {
          // Browser pointer is already at the blocked target entry while leave is confirmed;
          // notify HashRouter cleanly without issuing another relative history.go().
          queuedProceedRef.current = null;
          window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
        }
        return;
      }

      const fallbackHash = normalizeHashTarget(guardHashRef.current);
      const snapshot = guardStateSnapshotRef.current ? { ...guardStateSnapshotRef.current } : {};

      if (!hasNavigationApiSupport()) {
        // Start a fresh tape segment with the pushed guarded entry at slot 1 above blocked entry U.
        sessionTape.sid = allocateSessionId();
        sessionTape.slot = 0;
        if (window.location.hash !== fallbackHash) {
          try {
            window.history.pushState(snapshot, '', fallbackHash);
          } catch {
            // Ignore history restrictions in sandboxed environments.
          }
        } else {
          rotateSessionTape(true);
        }
      } else if (window.location.hash !== fallbackHash) {
        try {
          window.history.pushState(snapshot, '', fallbackHash);
        } catch {
          // Ignore history restrictions in sandboxed environments.
        }
      }

      captureCurrentGuardedPointer();

      // The blocked entry `U` now sits immediately behind the pushed guarded entry (-1).
      pendingRef.current =
        window.location.hash === fallbackHash && fallbackHash !== normalizeHashTarget(blockedTargetHash)
          ? { kind: 'pop-delta', delta: -1, targetHash: blockedTargetHash }
          : { kind: 'pop-hash', targetHash: blockedTargetHash };
    },
    [captureCurrentGuardedPointer, clearRecovery, flushQueuedProceed],
  );

  /**
   * Restores full navigation & `beforeunload` protection if a confirmed leave fails
   * (async reject, sync throw, or no-op) while this component is still on the same guarded page.
   * Ignores stale rejections after a successful navigation, re-entry (A->B->A), draft clear,
   * full restore terminal state, or unmount.
   */
  const restoreGuardAfterFailedLeave = useCallback(
    (attemptId: number, epoch: number) => {
      if (
        !mountedRef.current ||
        epoch !== locationEpochRef.current ||
        attemptId !== leaveAttemptRef.current
      ) {
        return;
      }
      confirmedLeaveRef.current = false;
      bypassingPopRef.current = false;
      bypassingRef.current = false;
      pendingRef.current = null;
      queuedProceedRef.current = null;
      syncBeforeUnload();
    },
    [syncBeforeUnload],
  );

  // Sync confirmed history pointer whenever the router commits a location change.
  useLayoutEffect(() => {
    mountedRef.current = true;
    locationEpochRef.current += 1;
    leaveAttemptRef.current += 1;
    clearRecovery();
    confirmedLeaveRef.current = false;
    bypassingPopRef.current = false;
    captureCurrentGuardedPointer();
    syncBeforeUnload();
  }, [
    location.key,
    location.pathname,
    location.search,
    location.hash,
    captureCurrentGuardedPointer,
    clearRecovery,
    syncBeforeUnload,
  ]);

  // Keep beforeunload & blocked state synchronized whenever `when` toggles.
  useEffect(() => {
    if (!when) {
      leaveAttemptRef.current += 1;
      confirmedLeaveRef.current = false;
      bypassingPopRef.current = false;
      pendingRef.current = null;
      queuedProceedRef.current = null;
      setBlocked(false);
    }
    syncBeforeUnload();
  }, [when, syncBeforeUnload]);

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

    const scheduleDeadmanWatchdog = (state: RecoveryState, onTimeout: () => void) => {
      clearRecoveryWatchdog(state);
      state.watchdogId = window.setTimeout(() => {
        state.watchdogId = null;
        if (!effectAlive || !mountedRef.current || recoveryRef.current !== state) return;
        onTimeout();
      }, RECOVERY_DEADMAN_MS);
    };

    const issueNavApiReturn = (state: Extract<RecoveryState, { mode: 'nav-api' }>) => {
      const nav = getNavigationApi();
      if (!nav || !findNavigationEntryByKey(state.targetKey)) {
        restoreViaConservativePushState(window.location.hash);
        return;
      }
      if (nav.currentEntry?.key === state.targetKey) {
        clearRecovery();
        flushQueuedProceed();
        return;
      }
      if (state.attempts >= MAX_RECOVERY_ATTEMPTS) {
        restoreViaConservativePushState(window.location.hash);
        return;
      }
      state.attempts += 1;
      scheduleDeadmanWatchdog(state, () => {
        if (isAtGuardedEntry()) {
          clearRecovery();
          flushQueuedProceed();
          return;
        }
        const liveNav = getNavigationApi();
        if (liveNav && findNavigationEntryByKey(state.targetKey) && state.attempts < MAX_RECOVERY_ATTEMPTS) {
          issueNavApiReturn(state);
        } else {
          restoreViaConservativePushState(window.location.hash);
        }
      });

      try {
        const transition = nav.traverseTo(state.targetKey);
        transition.committed?.catch(() => {
          // Handled via finished / popstate; prevent unhandledrejection noise.
        });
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
            if (!findNavigationEntryByKey(state.targetKey)) {
              restoreViaConservativePushState(window.location.hash);
            }
          },
        );
      } catch {
        restoreViaConservativePushState(window.location.hash);
      }
    };

    const issueProvenSlotReturn = (
      state: Extract<RecoveryState, { mode: 'history-slot' }>,
      stepToGuard: number,
    ) => {
      if (state.attempts >= MAX_RECOVERY_ATTEMPTS) {
        restoreViaConservativePushState(window.location.hash);
        return;
      }
      state.attempts += 1;
      scheduleDeadmanWatchdog(state, () => {
        if (isAtGuardedEntry()) {
          clearRecovery();
          flushQueuedProceed();
          return;
        }
        // Deadman fallback: never treat slow/dropped popstate as out-of-bounds to probe blindly.
        restoreViaConservativePushState(window.location.hash);
      });
      window.history.go(stepToGuard);
    };

    const onPopState = (event: PopStateEvent) => {
      // 1. Active recovery state machine: absorb popstate from HashRouter and drive to completion.
      const rec = recoveryRef.current;
      if (rec !== null) {
        event.stopImmediatePropagation();

        if (isAtGuardedEntry()) {
          clearRecovery();
          flushQueuedProceed();
          return;
        }

        if (rec.mode === 'nav-api') {
          const liveNav = readNavigationEntry();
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

        // Tier 2 proven slot recovery: another popstate arrived (e.g. rapid 2nd/3rd Back in Chromium).
        const liveStamp = readSessionStamp(window.history.state);
        if (
          liveStamp &&
          liveStamp.sid === rec.targetSid &&
          liveStamp.slot !== rec.targetSlot &&
          rec.attempts < MAX_RECOVERY_ATTEMPTS
        ) {
          const nextStep = rec.targetSlot - liveStamp.slot;
          if (!confirmedLeaveRef.current && whenRef.current) {
            pendingRef.current = {
              kind: 'pop-delta',
              delta: -nextStep,
              targetHash: window.location.hash,
            };
          }
          issueProvenSlotReturn(rec, nextStep);
          return;
        }

        // Landed on an unproven entry mid-recovery or hit cap: exit safely without blind stepping.
        restoreViaConservativePushState(window.location.hash);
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
      const liveStamp = readSessionStamp(window.history.state);

      let estimatedDelta: number | undefined;
      if (liveNav && guardNavIndexRef.current !== null && liveNav.index !== guardNavIndexRef.current) {
        estimatedDelta = liveNav.index - guardNavIndexRef.current;
      } else if (
        liveStamp &&
        guardSidRef.current !== null &&
        guardSlotRef.current !== null &&
        liveStamp.sid === guardSidRef.current &&
        liveStamp.slot !== guardSlotRef.current
      ) {
        estimatedDelta = liveStamp.slot - guardSlotRef.current;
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
          attempts: 0,
          watchdogId: null,
        };
        recoveryRef.current = navState;
        issueNavApiReturn(navState);
        return;
      }

      // Tier 2a: Proven same-document contiguous session tape entry -> exact `history.go(stepToGuard)`.
      if (
        liveStamp &&
        guardSidRef.current !== null &&
        guardSlotRef.current !== null &&
        liveStamp.sid === guardSidRef.current &&
        liveStamp.slot !== guardSlotRef.current
      ) {
        const stepToGuard = guardSlotRef.current - liveStamp.slot;
        pendingRef.current = {
          kind: 'pop-delta',
          delta: -stepToGuard,
          targetHash: nextHash,
        };
        const slotState: Extract<RecoveryState, { mode: 'history-slot' }> = {
          mode: 'history-slot',
          targetSid: guardSidRef.current,
          targetSlot: guardSlotRef.current,
          attempts: 0,
          watchdogId: null,
        };
        recoveryRef.current = slotState;
        issueProvenSlotReturn(slotState, stepToGuard);
        return;
      }

      // Tier 2b: Unproven entry (pre-reload / untracked / external-adjacent) -> ZERO blind `history.go`.
      restoreViaConservativePushState(nextHash);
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
    flushQueuedProceed,
    isAtGuardedEntry,
    restoreViaConservativePushState,
  ]);

  const cancel = useCallback(() => {
    if (confirmedLeaveRef.current) return;
    leaveAttemptRef.current += 1;
    pendingRef.current = null;
    queuedProceedRef.current = null;
    setBlocked(false);
  }, []);

  const executePending = useCallback(
    (pending: PendingNavigation, attemptId: number, epoch: number) => {
      if (
        !mountedRef.current ||
        epoch !== locationEpochRef.current ||
        attemptId !== leaveAttemptRef.current
      ) {
        return;
      }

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
              window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
            } else {
              bypassingPopRef.current = true;
              const transition = nav.traverseTo(pending.targetKey);
              transition.committed?.catch(() => {
                // Prevent unhandledrejection; settlement handled via finished.
              });
              transition.finished?.then(
                () => {
                  // If traverseTo resolved yet this guarded page is still mounted at the same epoch,
                  // restore protection so the user is never left unguarded.
                  if (isAtGuardedEntry()) {
                    restoreGuardAfterFailedLeave(attemptId, epoch);
                  }
                },
                () => {
                  restoreGuardAfterFailedLeave(attemptId, epoch);
                },
              );
            }
          } else {
            // Target key vanished from Navigation API entries: navigate to target hash if distinct,
            // otherwise restore protection on the current guarded page.
            const targetTo = extractHashTo(pending.targetHash);
            const currentTo = extractHashTo(guardHashRef.current);
            if (targetTo !== currentTo) {
              origPush.call(navigator, targetTo);
            } else {
              restoreGuardAfterFailedLeave(attemptId, epoch);
            }
          }
        } else if (pending.kind === 'pop-delta' && typeof window !== 'undefined') {
          bypassingPopRef.current = true;
          window.history.go(pending.delta);
        } else if (pending.kind === 'pop-hash') {
          origPush.call(navigator, extractHashTo(pending.targetHash));
        }
      } catch {
        restoreGuardAfterFailedLeave(attemptId, epoch);
      } finally {
        bypassingRef.current = false;
      }
    },
    [isAtGuardedEntry, navContext.navigator, restoreGuardAfterFailedLeave],
  );

  const proceed = useCallback(() => {
    // Synchronous guard against same-event-loop double confirmation.
    if (confirmedLeaveRef.current) return;
    confirmedLeaveRef.current = true;

    const attemptId = ++leaveAttemptRef.current;
    const epoch = locationEpochRef.current;

    syncBeforeUnload();

    const pending = pendingRef.current;
    pendingRef.current = null;
    setBlocked(false);
    onConfirmLeaveRef.current?.();

    if (!pending) {
      restoreGuardAfterFailedLeave(attemptId, epoch);
      return;
    }

    if (recoveryRef.current !== null) {
      queuedProceedRef.current = () => executePending(pending, attemptId, epoch);
      return;
    }
    executePending(pending, attemptId, epoch);
  }, [executePending, restoreGuardAfterFailedLeave, syncBeforeUnload]);

  return { blocked, cancel, proceed };
}

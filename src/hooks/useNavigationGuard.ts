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
  | { kind: 'pop'; delta: number };

type PatchedNavigator = {
  push: (to: To, state?: unknown, opts?: unknown) => void;
  replace: (to: To, state?: unknown, opts?: unknown) => void;
  go: (delta: number) => void;
};

type GuardHistoryState = {
  idx?: unknown;
};

function readHistoryIdx(): number | null {
  if (typeof window === 'undefined') return null;
  const state = window.history.state as GuardHistoryState | null;
  if (typeof state?.idx === 'number' && Number.isFinite(state.idx)) return state.idx;
  return null;
}

/**
 * Module-level popstate dispatcher registered strictly BEFORE React mounts `<HashRouter>`.
 * Per DOM Event spec, listeners on `window` (event target) fire in registration order
 * regardless of capture/bubble phase; registering here guarantees the active guard intercepts
 * browser Back/Forward BEFORE HashRouter's `history.listen` unmounts the page.
 */
const activePopStateGuards = new Set<(event: PopStateEvent) => void>();
let lastObservedHistoryIdx = readHistoryIdx() ?? 0;

function ensureHistoryEntryIndexed(): number {
  const existing = readHistoryIdx();
  if (existing !== null) {
    lastObservedHistoryIdx = existing;
    return existing;
  }
  const next = lastObservedHistoryIdx + 1;
  lastObservedHistoryIdx = next;
  if (typeof window !== 'undefined') {
    try {
      const prev =
        window.history.state && typeof window.history.state === 'object'
          ? (window.history.state as Record<string, unknown>)
          : {};
      window.history.replaceState({ ...prev, idx: next }, '');
    } catch {
      // Ignore history.replaceState restrictions in sandboxed frames.
    }
  }
  return next;
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', (event) => {
    for (const guard of [...activePopStateGuards]) {
      guard(event);
    }
    if (!event.defaultPrevented && activePopStateGuards.size === 0) {
      ensureHistoryEntryIndexed();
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

/**
 * Router-compatible navigation guard for React Router HashRouter & MemoryRouter without
 * requiring a full data-router migration. Intercepts:
 * - In-app push/replace/go navigations (Link, NavLink, TabBar, NavBar, useNavigate)
 * - Browser Back/Forward (popstate) without creating extra history entries
 * - Browser refresh / tab close (beforeunload) strictly while `when` is true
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

  const pendingRef = useRef<PendingNavigation | null>(null);
  const bypassingRef = useRef(false);
  const bypassingPopRef = useRef(false);
  const confirmedLeaveRef = useRef(false);
  const revertingRef = useRef<{ targetIdx: number | null; targetHash: string } | null>(null);
  const queuedProceedRef = useRef<(() => void) | null>(null);
  const beforeUnloadHandlerRef = useRef<((event: BeforeUnloadEvent) => void) | null>(null);

  const currentIdxRef = useRef<number | null>(readHistoryIdx());
  const currentHashRef = useRef<string>(typeof window !== 'undefined' ? window.location.hash : '');

  const origPushRef = useRef<PatchedNavigator['push'] | null>(null);
  const origReplaceRef = useRef<PatchedNavigator['replace'] | null>(null);
  const origGoRef = useRef<PatchedNavigator['go'] | null>(null);

  // Sync confirmed history pointer whenever the router commits a location change.
  useLayoutEffect(() => {
    const idx = ensureHistoryEntryIndexed();
    currentIdxRef.current = idx;
    currentHashRef.current = typeof window !== 'undefined' ? window.location.hash : '';
    confirmedLeaveRef.current = false;
  }, [location.key, location.pathname, location.search, location.hash]);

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

    const onPopState = (event: PopStateEvent) => {
      // 1. Absorb our own history restoration popstate without notifying HashRouter.
      if (revertingRef.current !== null) {
        event.stopImmediatePropagation();
        const target = revertingRef.current;
        const liveIdx = readHistoryIdx();
        const matched =
          (target.targetIdx !== null && liveIdx === target.targetIdx) ||
          window.location.hash === target.targetHash;
        if (matched) {
          revertingRef.current = null;
          const queued = queuedProceedRef.current;
          queuedProceedRef.current = null;
          if (queued) queued();
        }
        return;
      }

      // 2. Allow confirmed leave navigation through cleanly to HashRouter.
      if (confirmedLeaveRef.current || bypassingPopRef.current) {
        bypassingPopRef.current = false;
        ensureHistoryEntryIndexed();
        return;
      }

      if (!whenRef.current) {
        ensureHistoryEntryIndexed();
        return;
      }

      const nextIdx = ensureHistoryEntryIndexed();
      const prevIdx = currentIdxRef.current;
      const nextHash = window.location.hash;
      const prevHash = currentHashRef.current;

      if (prevIdx !== null && nextIdx === prevIdx && nextHash === prevHash) {
        return;
      }

      const delta = prevIdx !== null && nextIdx !== prevIdx ? nextIdx - prevIdx : -1;
      const nextPathname = extractHashPathname(nextHash);

      if (!checkShouldBlock({ action: 'POP', nextPathname, delta })) {
        return;
      }

      // Stop HashRouter from unmounting the guarded page, and restore history pointer without pushing entries.
      event.stopImmediatePropagation();
      revertingRef.current = { targetIdx: prevIdx, targetHash: prevHash };
      pendingRef.current = { kind: 'pop', delta };
      setBlocked(true);
      window.history.go(-delta);
    };

    activePopStateGuards.add(onPopState);
    return () => {
      activePopStateGuards.delete(onPopState);
    };
  }, [checkShouldBlock]);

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
        } else if (pending.kind === 'pop' && typeof window !== 'undefined') {
          bypassingPopRef.current = true;
          window.history.go(pending.delta);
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

    if (revertingRef.current !== null) {
      queuedProceedRef.current = () => executePending(pending);
      return;
    }
    executePending(pending);
  }, [executePending]);

  return { blocked, cancel, proceed };
}

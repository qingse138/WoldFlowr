import { useCallback, useEffect, useRef } from 'react';
import { now } from '../lib/clock';

export interface PresentationTimerOptions {
  operationId: string | null;
  paused?: boolean;
}

export interface PresentationTimer {
  snapshotAndPause: () => number;
}

function isPageVisible(): boolean {
  if (typeof document === 'undefined') {
    return true;
  }
  return document.visibilityState !== 'hidden';
}

/**
 * Tracks active foreground presentation time for the current recall card.
 * Always reads time via src/lib/clock.ts so tests can simulate time deterministically.
 * Pauses automatically when the document becomes hidden and resumes when visible again.
 */
export function usePresentationTimer({
  operationId,
  paused = false,
}: PresentationTimerOptions): PresentationTimer {
  const accumulatedRef = useRef(0);
  const segmentStartRef = useRef<number | null>(null);
  const operationIdRef = useRef<string | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const flushSegment = useCallback(() => {
    const start = segmentStartRef.current;
    if (start !== null) {
      const elapsed = Math.max(0, +now() - start);
      accumulatedRef.current += elapsed;
      segmentStartRef.current = null;
    }
  }, []);

  // Reset timer whenever the presented operationId changes
  useEffect(() => {
    operationIdRef.current = operationId;
    accumulatedRef.current = 0;
    if (operationId !== null && !pausedRef.current && isPageVisible()) {
      segmentStartRef.current = +now();
    } else {
      segmentStartRef.current = null;
    }
  }, [operationId]);

  // Pause/resume when submitting lock toggles on the same operationId
  useEffect(() => {
    if (operationIdRef.current === null) {
      segmentStartRef.current = null;
      return;
    }
    if (paused) {
      flushSegment();
    } else if (segmentStartRef.current === null && isPageVisible()) {
      segmentStartRef.current = +now();
    }
  }, [paused, flushSegment]);

  // Pause when document goes to background; resume when foregrounded again
  useEffect(() => {
    if (typeof document === 'undefined') {
      return undefined;
    }

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flushSegment();
      } else if (
        operationIdRef.current !== null &&
        !pausedRef.current &&
        segmentStartRef.current === null
      ) {
        segmentStartRef.current = +now();
      }
    };

    const handlePageHide = () => {
      flushSegment();
    };

    const handlePageShow = () => {
      if (
        operationIdRef.current !== null &&
        !pausedRef.current &&
        segmentStartRef.current === null &&
        isPageVisible()
      ) {
        segmentStartRef.current = +now();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [flushSegment]);

  const snapshotAndPause = useCallback((): number => {
    flushSegment();
    const total = Math.max(0, Math.floor(accumulatedRef.current));
    return Number.isSafeInteger(total) ? total : 0;
  }, [flushSegment]);

  return { snapshotAndPause };
}

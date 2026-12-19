import { useEffect, useRef } from 'react';
import { defaultBoundaryMinutes, studyDateAt } from '../lib/study-day';
import { useSettings } from './useSettings';

export type StudyRefreshState =
  | { status: 'loading' }
  | { status: 'ready'; wordbookId?: string | null; studyDate?: string | null }
  | { status: 'unmatched' };

/** Refresh local study data on foreground return, book changes, and day rollover. */
export function useStudyRefresh(refresh: () => void, loaded?: StudyRefreshState) {
  const { settings } = useSettings();
  const bookId = settings?.activeWordbookId;
  const boundary = settings?.dayBoundaryMinutes ?? defaultBoundaryMinutes;
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const initialReconciledRef = useRef(settings !== null);
  const lastSettingsRef = useRef<{ bookId: string | null; boundary: number } | null>(
    settings ? { bookId: settings.activeWordbookId, boundary: settings.dayBoundaryMinutes } : null,
  );

  const loadedStatus = loaded?.status;
  const loadedWordbookId = loaded?.status === 'ready' ? loaded.wordbookId : undefined;
  const loadedStudyDate = loaded?.status === 'ready' ? loaded.studyDate : undefined;

  useEffect(() => {
    let day = studyDateAt(undefined, boundary);
    const onReturn = () => {
      if (document.hidden) return;
      day = studyDateAt(undefined, boundary);
      refreshRef.current();
    };
    const timer = window.setInterval(() => {
      if (!document.hidden && studyDateAt(undefined, boundary) !== day) onReturn();
    }, 15_000);

    window.addEventListener('focus', onReturn);
    window.addEventListener('pageshow', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('pageshow', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [boundary]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (!settings) return;
    const next = { bookId: settings.activeWordbookId, boundary: settings.dayBoundaryMinutes };
    const prev = lastSettingsRef.current;

    if (prev && (prev.bookId !== next.bookId || prev.boundary !== next.boundary)) {
      lastSettingsRef.current = next;
      initialReconciledRef.current = true;
      refreshRef.current();
      return;
    }

    lastSettingsRef.current = next;
    if (initialReconciledRef.current) return;

    // Wait for the initial business read to settle before deciding whether a supplementary refresh is needed.
    if (loadedStatus === 'loading') return;

    initialReconciledRef.current = true;
    if (loadedStatus === 'ready') {
      const hasWordbook = loadedWordbookId !== undefined;
      const hasStudyDate = loadedStudyDate !== undefined;
      const expectedStudyDate = studyDateAt(undefined, next.boundary);
      const wordbookMatches = !hasWordbook || loadedWordbookId === next.bookId;
      const studyDateMatches = !hasStudyDate || loadedStudyDate === expectedStudyDate;
      if ((hasWordbook || hasStudyDate) && wordbookMatches && studyDateMatches) {
        return;
      }
    }

    refreshRef.current();
  }, [settings, bookId, boundary, loadedStatus, loadedWordbookId, loadedStudyDate]);
}

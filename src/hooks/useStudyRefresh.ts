import { useEffect, useRef } from 'react';
import { defaultBoundaryMinutes, studyDateAt } from '../lib/study-day';
import { useSettings } from './useSettings';

/** Refresh local study data on foreground return, book changes, and day rollover. */
export function useStudyRefresh(refresh: () => void) {
  const { settings } = useSettings();
  const bookId = settings?.activeWordbookId;
  const boundary = settings?.dayBoundaryMinutes ?? defaultBoundaryMinutes;
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const hydratedRef = useRef(false);
  const lastSettingsRef = useRef<{ bookId: string | null; boundary: number } | null>(null);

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
    if (!hydratedRef.current) {
      hydratedRef.current = true;
      lastSettingsRef.current = next;
      return;
    }
    const prev = lastSettingsRef.current;
    if (!prev || prev.bookId !== next.bookId || prev.boundary !== next.boundary) {
      lastSettingsRef.current = next;
      refreshRef.current();
    }
  }, [settings, bookId, boundary]);
}

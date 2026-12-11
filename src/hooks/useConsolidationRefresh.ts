import { useEffect } from 'react';
import { defaultBoundaryMinutes, studyDateAt } from '../lib/study-day';
import { useSettings } from './useSettings';

/** Refresh local study data on foreground return, book changes, and day rollover. */
export function useConsolidationRefresh(refresh: () => void) {
  const { settings } = useSettings();
  const bookId = settings?.activeWordbookId;
  const boundary = settings?.dayBoundaryMinutes ?? defaultBoundaryMinutes;

  useEffect(() => {
    let day = studyDateAt(undefined, boundary);
    const onReturn = () => {
      if (document.hidden) return;
      day = studyDateAt(undefined, boundary);
      refresh();
    };
    const timer = window.setInterval(() => {
      if (!document.hidden && studyDateAt(undefined, boundary) !== day) onReturn();
    }, 15_000);

    refresh();
    window.addEventListener('focus', onReturn);
    window.addEventListener('pageshow', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('pageshow', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [bookId, boundary, refresh]);
}

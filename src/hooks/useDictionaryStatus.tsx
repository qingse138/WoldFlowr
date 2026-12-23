import { trackAppWrite } from '../lib/app-writes';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  initializeDictionary,
  subscribeDictionaryAvailability,
  subscribeDictionaryImport,
  type DictionaryAvailability,
  type DictionaryImportError,
  type DictionaryImportProgress,
  type DictionaryImportResult,
} from '../services/dictionary-init';
import { getLocalDictionaryStats } from '../services/dictionary-local-stats';

const initialAvailability: Readonly<DictionaryAvailability> = Object.freeze({
  status: 'checking',
  activeVersion: null,
});

const initialProgress: Readonly<DictionaryImportProgress> = Object.freeze({
  phase: 'idle',
  version: null,
  activeVersion: null,
  totalEntries: 0,
  completedEntries: 0,
  totalShards: 0,
  completedShards: 0,
  shardId: null,
  attempt: null,
  error: undefined,
});

export type LocalEntryCountState =
  | { status: 'idle'; activeVersion: null; entryCount: null }
  | { status: 'loading'; activeVersion: string; entryCount: null }
  | { status: 'ready'; activeVersion: string; entryCount: number }
  | { status: 'error'; activeVersion: string; entryCount: null; error: DictionaryImportError };

const initialLocalEntryCount: Readonly<LocalEntryCountState> = Object.freeze({
  status: 'idle',
  activeVersion: null,
  entryCount: null,
});

export interface DerivedDictionaryView {
  checking: boolean;
  localReady: boolean;
  activeVersion: string | null;
  running: boolean;
  firstImport: boolean;
  firstImportFailed: boolean;
  firstImportError: DictionaryImportError | undefined;
  storageUnknown: boolean;
  storageError: DictionaryImportError | undefined;
  updating: boolean;
  updatingNewVersion: boolean;
  updateFailed: boolean;
  updateError: DictionaryImportError | undefined;
  upToDate: boolean;
  cleanupError: DictionaryImportError | undefined;
  superseded: boolean;
  knownTotalEntries: number | null;
  localEntryCountStatus: LocalEntryCountState['status'];
  localEntryCountError: DictionaryImportError | undefined;
}

export function deriveDictionaryView(
  availability: Readonly<DictionaryAvailability>,
  progress: Readonly<DictionaryImportProgress>,
  lastResult: DictionaryImportResult | null,
  localEntryCount: Readonly<LocalEntryCountState> = initialLocalEntryCount,
): DerivedDictionaryView {
  const checking = availability.status === 'checking';
  const localReady = availability.status === 'available';
  const activeVersion = localReady ? availability.activeVersion : null;
  const running =
    progress.phase === 'manifest' ||
    progress.phase === 'importing' ||
    progress.phase === 'retrying' ||
    progress.phase === 'verifying' ||
    progress.phase === 'cleaning';

  const firstImport = !localReady && running;
  const firstImportFailed =
    availability.status === 'unavailable' &&
    !running &&
    (progress.phase === 'failed' || lastResult?.status === 'failed');
  const firstImportError = firstImportFailed
    ? progress.error ?? (lastResult?.status === 'failed' ? lastResult.error : undefined)
    : undefined;

  const storageUnknown = availability.status === 'unknown';
  const storageError = availability.status === 'unknown' ? availability.error : undefined;

  const updating = localReady && running;
  const updatingNewVersion =
    updating && Boolean(progress.version && progress.version !== activeVersion);
  const updateFailed = localReady && progress.phase === 'failed';
  const updateError = updateFailed
    ? progress.error ?? (lastResult?.status === 'ready' ? lastResult.updateError : undefined)
    : undefined;

  const upToDate = localReady && progress.phase === 'ready';
  const cleanupError = upToDate
    ? progress.error ?? (lastResult?.status === 'ready' ? lastResult.cleanupError : undefined)
    : undefined;
  const superseded = progress.phase === 'superseded';

  const matchesLocalCount = localReady && activeVersion !== null && localEntryCount.activeVersion === activeVersion;
  const localEntryCountStatus: LocalEntryCountState['status'] = matchesLocalCount
    ? localEntryCount.status
    : 'idle';
  const localEntryCountError =
    matchesLocalCount && localEntryCount.status === 'error' ? localEntryCount.error : undefined;
  const verifiedProgressEntries =
    localReady &&
    activeVersion !== null &&
    progress.phase === 'ready' &&
    progress.version === activeVersion &&
    progress.totalEntries > 0
      ? progress.totalEntries
      : null;
  const knownTotalEntries =
    matchesLocalCount && localEntryCount.status === 'ready'
      ? localEntryCount.entryCount
      : matchesLocalCount && localEntryCount.status === 'error'
        ? null
        : verifiedProgressEntries;

  return {
    checking,
    localReady,
    activeVersion,
    running,
    firstImport,
    firstImportFailed,
    firstImportError,
    storageUnknown,
    storageError,
    updating,
    updatingNewVersion,
    updateFailed,
    updateError,
    upToDate,
    cleanupError,
    superseded,
    knownTotalEntries,
    localEntryCountStatus,
    localEntryCountError,
  };
}

export interface DictionaryStatusContextValue {
  availability: Readonly<DictionaryAvailability>;
  progress: Readonly<DictionaryImportProgress>;
  lastResult: DictionaryImportResult | null;
  view: DerivedDictionaryView;
  retry: () => Promise<DictionaryImportResult>;
  ensureLocalEntryCount: () => void;
  retryLocalEntryCount: () => void;
}

const DictionaryStatusContext = createContext<DictionaryStatusContextValue | null>(null);
const prepareDictionary = trackAppWrite(initializeDictionary);

export function DictionaryProvider({ children }: { children: ReactNode }) {
  const [availability, setAvailability] = useState<Readonly<DictionaryAvailability>>(initialAvailability);
  const [progress, setProgress] = useState<Readonly<DictionaryImportProgress>>(initialProgress);
  const [lastResult, setLastResult] = useState<DictionaryImportResult | null>(null);
  const [localEntryCount, setLocalEntryCount] = useState<Readonly<LocalEntryCountState>>(initialLocalEntryCount);
  const aliveRef = useRef(true);
  const localCountSeqRef = useRef(0);
  const localCountRequestedRef = useRef(false);
  const localEntryCountRef = useRef(localEntryCount);
  localEntryCountRef.current = localEntryCount;
  const activeVersionRef = useRef<string | null>(null);
  activeVersionRef.current = availability.status === 'available' ? availability.activeVersion : null;

  const updateLocalEntryCount = useCallback((next: Readonly<LocalEntryCountState>) => {
    localEntryCountRef.current = next;
    setLocalEntryCount(next);
  }, []);

  const fetchLocalEntryCount = useCallback((targetVersion: string, mismatchAttempt = 0) => {
    const seq = ++localCountSeqRef.current;
    updateLocalEntryCount(
      Object.freeze({ status: 'loading', activeVersion: targetVersion, entryCount: null }),
    );
    void getLocalDictionaryStats().then(
      (stats) => {
        if (!aliveRef.current || seq !== localCountSeqRef.current) return;
        const liveVersion = activeVersionRef.current;
        if (!liveVersion) {
          updateLocalEntryCount(initialLocalEntryCount);
          return;
        }
        if (liveVersion !== targetVersion) {
          // Availability has already moved to another version; discard this stale read.
          return;
        }
        if (stats.status === 'available' && stats.activeVersion === targetVersion) {
          updateLocalEntryCount(
            Object.freeze({
              status: 'ready',
              activeVersion: stats.activeVersion,
              entryCount: stats.entryCount,
            }),
          );
          return;
        }
        if (stats.status === 'unknown') {
          updateLocalEntryCount(
            Object.freeze({
              status: 'error',
              activeVersion: targetVersion,
              entryCount: null,
              error: stats.error,
            }),
          );
          return;
        }
        if (stats.status === 'available' && stats.activeVersion !== targetVersion) {
          // Version temporarily diverged between availability state and local stats transaction.
          // Never attribute another version's count to targetVersion; allow at most one bounded retry,
          // then exit loading cleanly with a retryable error state.
          if (mismatchAttempt < 1) {
            fetchLocalEntryCount(targetVersion, mismatchAttempt + 1);
            return;
          }
          updateLocalEntryCount(
            Object.freeze({
              status: 'error',
              activeVersion: targetVersion,
              entryCount: null,
              error: {
                code: 'storage' as const,
                message: '本地词典版本状态暂不一致，未能确认当前版本词条数量，请重新读取。',
              },
            }),
          );
          return;
        }
        updateLocalEntryCount(initialLocalEntryCount);
      },
      (error: unknown) => {
        if (!aliveRef.current || seq !== localCountSeqRef.current) return;
        if (activeVersionRef.current !== targetVersion) return;
        const message = error instanceof Error ? error.message : String(error);
        updateLocalEntryCount(
          Object.freeze({
            status: 'error',
            activeVersion: targetVersion,
            entryCount: null,
            error: { code: 'storage' as const, message },
          }),
        );
      },
    );
  }, [updateLocalEntryCount]);

  const ensureLocalEntryCount = useCallback(() => {
    localCountRequestedRef.current = true;
    const activeVersion = activeVersionRef.current;
    if (!activeVersion) return;
    const current = localEntryCountRef.current;
    if (current.activeVersion === activeVersion && (current.status === 'loading' || current.status === 'ready')) {
      return;
    }
    fetchLocalEntryCount(activeVersion, 0);
  }, [fetchLocalEntryCount]);

  const retryLocalEntryCount = useCallback(() => {
    localCountRequestedRef.current = true;
    const activeVersion = activeVersionRef.current;
    if (!activeVersion) return;
    fetchLocalEntryCount(activeVersion, 0);
  }, [fetchLocalEntryCount]);

  useEffect(() => {
    aliveRef.current = true;
    const unsubscribeAvailability = subscribeDictionaryAvailability((next) => {
      if (aliveRef.current) {
        setAvailability(next);
      }
    });
    const unsubscribeImport = subscribeDictionaryImport((next) => {
      if (aliveRef.current) {
        setProgress(next);
      }
    });

    void prepareDictionary().then((result) => {
      if (aliveRef.current) {
        setLastResult(result);
      }
    });

    return () => {
      aliveRef.current = false;
      localCountSeqRef.current += 1;
      unsubscribeAvailability();
      unsubscribeImport();
    };
  }, []);

  useEffect(() => {
    const activeVersion = availability.status === 'available' ? availability.activeVersion : null;
    if (!activeVersion) {
      localCountSeqRef.current += 1;
      updateLocalEntryCount(initialLocalEntryCount);
      return;
    }
    if (!localCountRequestedRef.current) return;
    const current = localEntryCountRef.current;
    if (current.activeVersion === activeVersion && (current.status === 'loading' || current.status === 'ready')) {
      return;
    }
    fetchLocalEntryCount(activeVersion, 0);
  }, [availability, fetchLocalEntryCount, updateLocalEntryCount]);

  const retry = useCallback(async (): Promise<DictionaryImportResult> => {
    const result = await prepareDictionary();
    if (aliveRef.current) {
      setLastResult(result);
    }
    return result;
  }, []);

  const view = useMemo(
    () => deriveDictionaryView(availability, progress, lastResult, localEntryCount),
    [availability, progress, lastResult, localEntryCount],
  );

  const value = useMemo<DictionaryStatusContextValue>(
    () => ({ availability, progress, lastResult, view, retry, ensureLocalEntryCount, retryLocalEntryCount }),
    [availability, progress, lastResult, view, retry, ensureLocalEntryCount, retryLocalEntryCount],
  );

  return (
    <DictionaryStatusContext.Provider value={value}>
      {children}
    </DictionaryStatusContext.Provider>
  );
}

export function useDictionaryStatus(): DictionaryStatusContextValue {
  const ctx = useContext(DictionaryStatusContext);
  if (!ctx) {
    throw new Error('useDictionaryStatus must be used within DictionaryProvider.');
  }
  return ctx;
}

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
}

export function deriveDictionaryView(
  availability: Readonly<DictionaryAvailability>,
  progress: Readonly<DictionaryImportProgress>,
  lastResult: DictionaryImportResult | null,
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

  const knownTotalEntries =
    localReady &&
    activeVersion !== null &&
    progress.version === activeVersion &&
    progress.totalEntries > 0
      ? progress.totalEntries
      : null;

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
  };
}

export interface DictionaryStatusContextValue {
  availability: Readonly<DictionaryAvailability>;
  progress: Readonly<DictionaryImportProgress>;
  lastResult: DictionaryImportResult | null;
  view: DerivedDictionaryView;
  retry: () => Promise<DictionaryImportResult>;
}

const DictionaryStatusContext = createContext<DictionaryStatusContextValue | null>(null);
const prepareDictionary = trackAppWrite(initializeDictionary);

export function DictionaryProvider({ children }: { children: ReactNode }) {
  const [availability, setAvailability] = useState<Readonly<DictionaryAvailability>>(initialAvailability);
  const [progress, setProgress] = useState<Readonly<DictionaryImportProgress>>(initialProgress);
  const [lastResult, setLastResult] = useState<DictionaryImportResult | null>(null);
  const aliveRef = useRef(true);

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
      unsubscribeAvailability();
      unsubscribeImport();
    };
  }, []);

  const retry = useCallback(async (): Promise<DictionaryImportResult> => {
    const result = await prepareDictionary();
    if (aliveRef.current) {
      setLastResult(result);
    }
    return result;
  }, []);

  const view = useMemo(
    () => deriveDictionaryView(availability, progress, lastResult),
    [availability, progress, lastResult],
  );

  const value = useMemo<DictionaryStatusContextValue>(
    () => ({ availability, progress, lastResult, view, retry }),
    [availability, progress, lastResult, view, retry],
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

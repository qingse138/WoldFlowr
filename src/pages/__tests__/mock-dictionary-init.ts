import { vi } from 'vitest';
import type {
  DictionaryAvailability,
  DictionaryImportProgress,
  DictionaryImportResult,
  DictionaryLocalAvailability,
} from '../../services/dictionary-init';

const defaultAvailability: Readonly<DictionaryAvailability> = Object.freeze({
  status: 'available',
  activeVersion: 'test-v1',
});

const defaultProgress: Readonly<DictionaryImportProgress> = Object.freeze({
  phase: 'ready',
  version: 'test-v1',
  activeVersion: 'test-v1',
  totalEntries: 100,
  completedEntries: 100,
  totalShards: 1,
  completedShards: 1,
  shardId: null,
  attempt: null,
  error: undefined,
});

const defaultResult: DictionaryImportResult = {
  status: 'ready',
  activeVersion: 'test-v1',
};

type AvailabilityListener = (value: Readonly<DictionaryAvailability>) => void;
type ProgressListener = (value: Readonly<DictionaryImportProgress>) => void;

let currentAvailability: Readonly<DictionaryAvailability> = defaultAvailability;
let currentProgress: Readonly<DictionaryImportProgress> = defaultProgress;
let nextResult: DictionaryImportResult = defaultResult;

const availabilityListeners = new Set<AvailabilityListener>();
const progressListeners = new Set<ProgressListener>();
const availabilityUnsubs: Array<ReturnType<typeof vi.fn>> = [];
const progressUnsubs: Array<ReturnType<typeof vi.fn>> = [];

const initializeDictionary = vi.fn<() => Promise<DictionaryImportResult>>(async () => nextResult);

const subscribeDictionaryAvailability = vi.fn((listener: AvailabilityListener) => {
  availabilityListeners.add(listener);
  listener(currentAvailability);
  const unsub = vi.fn(() => {
    availabilityListeners.delete(listener);
  });
  availabilityUnsubs.push(unsub);
  return unsub;
});

const subscribeDictionaryImport = vi.fn((listener: ProgressListener) => {
  progressListeners.add(listener);
  listener(currentProgress);
  const unsub = vi.fn(() => {
    progressListeners.delete(listener);
  });
  progressUnsubs.push(unsub);
  return unsub;
});

const getDictionaryAvailability = vi.fn<() => Promise<DictionaryLocalAvailability>>(async () => {
  if (currentAvailability.status === 'checking') {
    return { status: 'unavailable', activeVersion: null };
  }
  return currentAvailability;
});

const getActiveDictionaryVersion = vi.fn<() => Promise<string | null>>(async () => {
  return currentAvailability.status === 'available' ? currentAvailability.activeVersion : null;
});

export const dictionaryInitMock = {
  initializeDictionary,
  subscribeDictionaryAvailability,
  subscribeDictionaryImport,
  getDictionaryAvailability,
  getActiveDictionaryVersion,
};

export const dictionaryInitController = {
  reset(options?: {
    availability?: Readonly<DictionaryAvailability>;
    progress?: Readonly<DictionaryImportProgress>;
    result?: DictionaryImportResult;
  }) {
    availabilityListeners.clear();
    progressListeners.clear();
    availabilityUnsubs.length = 0;
    progressUnsubs.length = 0;
    currentAvailability = Object.freeze({ ...(options?.availability ?? defaultAvailability) });
    currentProgress = Object.freeze({ ...(options?.progress ?? defaultProgress) });
    nextResult = options?.result ?? defaultResult;
    initializeDictionary.mockReset();
    initializeDictionary.mockImplementation(async () => nextResult);
    subscribeDictionaryAvailability.mockClear();
    subscribeDictionaryImport.mockClear();
    getDictionaryAvailability.mockClear();
    getActiveDictionaryVersion.mockClear();
  },

  emitAvailability(next: Readonly<DictionaryAvailability>) {
    currentAvailability = Object.freeze({ ...next });
    availabilityListeners.forEach((listener) => listener(currentAvailability));
  },

  emitProgress(next: Partial<DictionaryImportProgress>) {
    currentProgress = Object.freeze({ ...currentProgress, ...next });
    progressListeners.forEach((listener) => listener(currentProgress));
  },

  setNextResult(result: DictionaryImportResult) {
    nextResult = result;
  },

  get availabilityUnsubSpies() {
    return availabilityUnsubs;
  },

  get progressUnsubSpies() {
    return progressUnsubs;
  },

  get activeAvailabilityListeners() {
    return availabilityListeners.size;
  },

  get activeProgressListeners() {
    return progressListeners.size;
  },
};

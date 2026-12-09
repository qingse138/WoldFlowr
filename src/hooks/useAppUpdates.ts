import { useEffect, useSyncExternalStore } from 'react';
import { getAppUpdateState, startAppUpdates, subscribeAppUpdates } from '../services/app-updates';

export function useAppUpdates() {
  useEffect(startAppUpdates, []);
  return useSyncExternalStore(subscribeAppUpdates, getAppUpdateState);
}

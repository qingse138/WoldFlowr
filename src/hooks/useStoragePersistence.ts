import { useCallback, useEffect, useRef, useState } from 'react';

export type StoragePersistenceStatus =
  | 'checking'
  | 'granted'
  | 'ungranted'
  | 'unsupported'
  | 'unknown';

export const STORAGE_PERSISTENCE_LABELS: Record<StoragePersistenceStatus, string> = {
  checking: '正在检查',
  granted: '已获批',
  ungranted: '未获批',
  unsupported: '浏览器不支持',
  unknown: '无法确认',
};

const listeners = new Set<(status: StoragePersistenceStatus) => void>();

function notifyAll(status: StoragePersistenceStatus) {
  listeners.forEach((listener) => listener(status));
}

export function useStoragePersistence() {
  const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
  const [status, setStatus] = useState<StoragePersistenceStatus>(() =>
    typeof storage?.persisted === 'function' ? 'checking' : 'unsupported',
  );
  const [requesting, setRequesting] = useState(false);
  const requestingRef = useRef(false);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    const onExternalUpdate = (next: StoragePersistenceStatus) => {
      if (aliveRef.current) setStatus(next);
    };
    listeners.add(onExternalUpdate);

    if (typeof storage?.persisted !== 'function') {
      setStatus('unsupported');
      return () => {
        aliveRef.current = false;
        listeners.delete(onExternalUpdate);
      };
    }

    setStatus('checking');
    let active = true;
    void storage.persisted().then(
      (granted) => {
        if (active && aliveRef.current) {
          setStatus(granted ? 'granted' : 'ungranted');
        }
      },
      () => {
        if (active && aliveRef.current) {
          setStatus('unknown');
        }
      },
    );

    return () => {
      active = false;
      aliveRef.current = false;
      listeners.delete(onExternalUpdate);
    };
  }, [storage]);

  const request = useCallback(async () => {
    if (requestingRef.current || typeof storage?.persist !== 'function') return;
    requestingRef.current = true;
    setRequesting(true);
    try {
      const next: StoragePersistenceStatus = (await storage.persist()) ? 'granted' : 'ungranted';
      notifyAll(next);
    } catch {
      notifyAll('unknown');
    } finally {
      requestingRef.current = false;
      if (aliveRef.current) {
        setRequesting(false);
      }
    }
  }, [storage]);

  const canRequest =
    typeof storage?.persist === 'function' && (status === 'ungranted' || status === 'unknown');

  return {
    status,
    label: STORAGE_PERSISTENCE_LABELS[status],
    canRequest,
    requesting,
    request,
  };
}

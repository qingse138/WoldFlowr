import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { consolidationRoundPath, describeConsolidationError } from '../components/consolidation-ui';
import { ConsolidationError, type ConsolidationView } from '../services/consolidation-sessions';
import { DataGenerationError } from '../services/data-generation';

type CreateRound = (requestId: string) => Promise<ConsolidationView | null>;

interface PendingRetry {
  contextKey: string | null;
  requestId: string;
  run: () => Promise<ConsolidationView | null>;
}

export function useConsolidationLaunch(onRefresh: () => void) {
  const navigate = useNavigate();
  const { state } = useLocation();
  const active = useRef(true);
  const locked = useRef(false);
  const epochRef = useRef(0);
  const lastContextRef = useRef<string | null | undefined>(undefined);
  const retry = useRef<PendingRetry | null>(null);
  const [busy, setBusy] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      epochRef.current += 1;
    };
  }, []);

  const reset = useCallback(() => {
    epochRef.current += 1;
    retry.current = null;
    setRetrying(false);
    setError(null);
  }, []);

  const syncContext = useCallback((nextContextKey: string | null) => {
    const prev = lastContextRef.current;
    lastContextRef.current = nextContextKey;
    if (prev !== undefined && prev !== nextContextKey) {
      epochRef.current += 1;
      retry.current = null;
      setRetrying(false);
      setError(null);
      return;
    }
    if (retry.current && retry.current.contextKey !== nextContextKey) {
      epochRef.current += 1;
      retry.current = null;
      setRetrying(false);
      setError(null);
    }
  }, []);

  const markGenerationExpired = useCallback(() => {
    epochRef.current += 1;
    retry.current = null;
    setRetrying(false);
    setError(null);
    setBlocked(true);
  }, []);

  async function launch(create: CreateRound, contextKey: string | null = null) {
    if (locked.current || blocked) return;
    locked.current = true;
    setBusy(true);
    setError(null);
    const launchEpoch = epochRef.current;
    try {
      if (!retry.current || retry.current.contextKey !== contextKey) {
        const requestId = crypto.randomUUID();
        retry.current = {
          contextKey,
          requestId,
          run: () => create(requestId),
        };
      }
      const pending = retry.current;
      const view = await pending.run();
      if (!active.current || launchEpoch !== epochRef.current) return;
      retry.current = null;
      setRetrying(false);
      if (view) {
        void navigate(consolidationRoundPath(view.session.id), { replace: true, state });
      } else {
        setError('所选范围当前没有可练习的单词。');
        onRefresh();
      }
    } catch (reason) {
      if (!active.current || launchEpoch !== epochRef.current) return;
      setError(describeConsolidationError(reason));
      if (reason instanceof DataGenerationError || reason instanceof ConsolidationError) {
        retry.current = null;
        setRetrying(false);
        if (reason instanceof DataGenerationError) setBlocked(true);
        else onRefresh();
      } else {
        setRetrying(retry.current !== null);
      }
    } finally {
      locked.current = false;
      if (active.current) setBusy(false);
    }
  }

  return { launch, reset, syncContext, markGenerationExpired, busy, retrying, error, blocked };
}

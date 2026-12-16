import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { consolidationRoundPath, describeConsolidationError } from '../components/consolidation-ui';
import { ConsolidationError, type ConsolidationView } from '../services/consolidation-sessions';
import { DataGenerationError } from '../services/data-generation';

type CreateRound = (requestId: string) => Promise<ConsolidationView | null>;

export function useConsolidationLaunch(onRefresh: () => void) {
  const navigate = useNavigate();
  const { state } = useLocation();
  const active = useRef(true);
  const locked = useRef(false);
  const retry = useRef<(() => Promise<ConsolidationView | null>) | null>(null);
  const [busy, setBusy] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function launch(create: CreateRound) {
    if (locked.current || blocked) return;
    locked.current = true;
    setBusy(true);
    setError(null);
    try {
      if (!retry.current) {
        const requestId = crypto.randomUUID();
        retry.current = () => create(requestId);
      }
      const view = await retry.current();
      if (!active.current) return;
      retry.current = null;
      setRetrying(false);
      if (view) {
        void navigate(consolidationRoundPath(view.session.id), { replace: true, state });
      } else {
        setError('所选范围当前没有可练习的单词。');
        onRefresh();
      }
    } catch (reason) {
      if (!active.current) return;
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

  function reset() {
    retry.current = null;
    setRetrying(false);
    setError(null);
  }

  return { launch, reset, busy, retrying, error, blocked };
}

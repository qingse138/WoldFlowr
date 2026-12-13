import { useDataGeneration } from './useDataGeneration';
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
  getActiveWordbook,
  listWordbooks,
  setActiveWordbook,
} from '../services/wordbooks';
import type { Wordbook, WordbookId } from '../types';

export interface WordbooksContextValue {
  books: Wordbook[];
  active: Wordbook | null;
  loading: boolean;
  error: unknown;
  refresh: () => Promise<boolean>;
  selectActive: (id: WordbookId) => Promise<Wordbook>;
}

const WordbooksContext = createContext<WordbooksContextValue | null>(null);

export function WordbooksProvider({ children }: { children: ReactNode }) {
  const generation = useDataGeneration();
  const [books, setBooks] = useState<Wordbook[]>([]);
  const [active, setActive] = useState<Wordbook | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const seqRef = useRef(0);
  const aliveRef = useRef(true);

  const refresh = useCallback(async () => {
    const seq = ++seqRef.current;
    try {
      const [nextBooks, nextActive] = await Promise.all([
        listWordbooks(),
        getActiveWordbook(),
      ]);
      if (aliveRef.current && seq === seqRef.current) {
        setBooks(nextBooks);
        setActive(nextActive);
        setError(null);
        setLoading(false);
      }
      return true;
    } catch (err: unknown) {
      if (aliveRef.current && seq === seqRef.current) {
        setError(err);
        setLoading(false);
      }
      return false;
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    void refresh();
    return () => {
      aliveRef.current = false;
    };
  }, [refresh]);

  const selectActive = useCallback(
    async (id: WordbookId): Promise<Wordbook> => {
      const selected = await setActiveWordbook(id, generation);
      await refresh();
      return selected;
    },
    [generation, refresh],
  );

  const value = useMemo<WordbooksContextValue>(
    () => ({ books, active, loading, error, refresh, selectActive }),
    [books, active, loading, error, refresh, selectActive],
  );

  return (
    <WordbooksContext.Provider value={value}>
      {children}
    </WordbooksContext.Provider>
  );
}

export function useWordbooks(): WordbooksContextValue {
  const ctx = useContext(WordbooksContext);
  if (!ctx) {
    throw new Error('useWordbooks must be used within WordbooksProvider.');
  }
  return ctx;
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { EmptyState } from '../components/EmptyState';
import {
  briefTranslation,
  describeError,
  formatCount,
  splitLines,
  wordPath,
} from '../components/format';
import { IconButton } from '../components/IconButton';
import { InlineMessage } from '../components/InlineMessage';
import { NavBar } from '../components/NavBar';
import { SearchField } from '../components/SearchField';
import { Spinner } from '../components/Spinner';
import { Tag } from '../components/Tag';
import { useToast } from '../components/Toast';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { useWordbooks } from '../hooks/useWordbooks';
import { trackAppWrite } from '../lib/app-writes';
import {
  DataGenerationError,
  getDataGeneration,
  type DataGeneration,
} from '../services/data-generation';
import {
  DictionaryError,
  lookupWord,
  searchWordsByPrefix,
  searchWordsFuzzy,
  type FuzzyWordSearchHit,
  type WordLookupResult,
  type WordSearchHit,
} from '../services/dictionary';
import { addWordbookWords, getActiveWordbook, WordbookError } from '../services/wordbooks';
import type { WordId } from '../types';
import styles from './SearchPage.module.css';

interface SearchViewSnapshot {
  query: string;
  scrollY: number;
  wordId: WordId;
  generation: DataGeneration;
}

const MAX_VIEW_SNAPSHOTS = 20;
const searchViewSnapshots = new Map<string, SearchViewSnapshot>();

function saveSearchViewSnapshot(key: string, snapshot: SearchViewSnapshot) {
  searchViewSnapshots.delete(key);
  searchViewSnapshots.set(key, snapshot);
  while (searchViewSnapshots.size > MAX_VIEW_SNAPSHOTS) {
    const oldest = searchViewSnapshots.keys().next().value;
    if (oldest !== undefined) searchViewSnapshots.delete(oldest);
  }
}

function dedupeByWordId<T extends { wordId: WordId }>(
  hits: readonly T[],
  excluded: ReadonlySet<WordId>,
): T[] {
  const seen = new Set<WordId>(excluded);
  const result: T[] = [];
  for (const hit of hits) {
    if (seen.has(hit.wordId)) continue;
    seen.add(hit.wordId);
    result.push(hit);
  }
  return result;
}

async function retryOnVersionChange<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err: unknown) {
    if (err instanceof DictionaryError && err.code === 'VERSION_CHANGED') {
      return await work();
    }
    throw err;
  }
}

function HitRow({
  wordId,
  word,
  phonetic,
  translation,
  isCustom,
  activeBookName,
  addingBusy,
  generationExpired,
  onOpen,
  onAdd,
}: {
  wordId: WordId;
  word: string;
  phonetic: string;
  translation: string;
  isCustom: boolean;
  activeBookName: string | null;
  addingBusy: boolean;
  generationExpired: boolean;
  onOpen: (id: WordId) => void;
  onAdd: (id: WordId, spelling: string) => void;
}) {
  const firstLine = splitLines(translation)[0] ?? '';

  return (
    <div className={styles.hitRow}>
      <button
        type="button"
        className={styles.hitMain}
        data-search-word-id={wordId}
        onClick={() => onOpen(wordId)}
      >
        <span className={styles.hitHeader}>
          <span className={styles.word}>{word}</span>
          {phonetic && <span className={styles.phonetic}>/{phonetic}/</span>}
          {isCustom && <Tag tone="primary">自定义</Tag>}
        </span>
        {firstLine && <span className={styles.translation}>{firstLine}</span>}
      </button>
      {activeBookName && (
        <IconButton
          icon="plus"
          disabled={addingBusy || generationExpired}
          aria-label={`将 ${word} 加入「${activeBookName}」`}
          onClick={() => onAdd(wordId, word)}
        />
      )}
    </div>
  );
}

export function SearchPage() {
  const generation = useDataGeneration();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const { view } = useDictionaryStatus();
  const { active, loading: booksLoading, refresh: refreshWordbooks } = useWordbooks();
  const { showToast } = useToast();

  const urlQuery = searchParams.get('q') ?? '';
  const initialUrlQueryRef = useRef(urlQuery);
  const searchParamsRef = useRef(searchParams);
  searchParamsRef.current = searchParams;
  const prevUrlQueryRef = useRef(urlQuery);
  const prevLocationKeyRef = useRef(location.key);
  const pendingUrlWriteRef = useRef<string | null>(null);
  const debounceTimerRef = useRef<number | null>(null);

  const [query, setQuery] = useState(urlQuery);
  const [debouncedQuery, setDebouncedQuery] = useState(urlQuery.trim());
  const trimmedInput = query.trim();
  const trimmedQuery = trimmedInput === '' ? '' : debouncedQuery;
  const debouncing = trimmedInput !== '' && trimmedInput !== trimmedQuery;

  const cancelDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const syncUrlToQuery = useCallback(
    (nextTrimmed: string) => {
      const currentParams = searchParamsRef.current;
      const currentUrlQuery = currentParams.get('q') ?? '';
      if (nextTrimmed === currentUrlQuery || nextTrimmed === pendingUrlWriteRef.current) {
        return;
      }
      pendingUrlWriteRef.current = nextTrimmed;
      const next = new URLSearchParams(currentParams);
      if (nextTrimmed) {
        next.set('q', nextTrimmed);
      } else {
        next.delete('q');
      }
      setSearchParams(next, { replace: true });
    },
    [setSearchParams],
  );

  useEffect(() => {
    return () => {
      cancelDebounce();
    };
  }, [cancelDebounce]);

  const [exact, setExact] = useState<WordLookupResult | null>(null);
  const [prefixHits, setPrefixHits] = useState<WordSearchHit[]>([]);
  const [fuzzyHits, setFuzzyHits] = useState<FuzzyWordSearchHit[]>([]);
  const [primaryLoading, setPrimaryLoading] = useState(false);
  const [fuzzyLoading, setFuzzyLoading] = useState(false);
  const [exactError, setExactError] = useState<string | null>(null);
  const [prefixError, setPrefixError] = useState<string | null>(null);
  const [fuzzyError, setFuzzyError] = useState<string | null>(null);
  const [resultsFor, setResultsFor] = useState('');
  const [addingId, setAddingId] = useState<WordId | null>(null);
  const [generationExpired, setGenerationExpired] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [fuzzyRetryNonce, setFuzzyRetryNonce] = useState(0);

  const aliveRef = useRef(true);
  const seqRef = useRef(0);
  const fuzzySeqRef = useRef(0);
  const addingLockRef = useRef(false);
  const lastQueryRef = useRef('');
  const pendingRestoreRef = useRef<SearchViewSnapshot | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // Capture any matching in-memory view snapshot for this history entry.
  // Never restores stale business data; only restores scroll/item position after live search settles.
  useEffect(() => {
    const saved = searchViewSnapshots.get(location.key);
    if (!saved) {
      pendingRestoreRef.current = null;
      return;
    }
    if (saved.generation !== generation || saved.query !== urlQuery.trim()) {
      searchViewSnapshots.delete(location.key);
      pendingRestoreRef.current = null;
      return;
    }
    pendingRestoreRef.current = saved;
  }, [location.key, generation, urlQuery]);

  // Sync external URL changes (browser Back/Forward POP or same-route ?q= updates)
  // into the input without writing stale keywords back to URL history.
  useEffect(() => {
    const urlChanged = urlQuery !== prevUrlQueryRef.current;
    const keyChanged = location.key !== prevLocationKeyRef.current;
    if (!urlChanged && !keyChanged) return;
    prevUrlQueryRef.current = urlQuery;
    prevLocationKeyRef.current = location.key;
    if (pendingUrlWriteRef.current === urlQuery) {
      pendingUrlWriteRef.current = null;
      return;
    }
    pendingUrlWriteRef.current = null;
    cancelDebounce();
    setQuery(urlQuery);
    setDebouncedQuery(urlQuery.trim());
  }, [urlQuery, location.key, cancelDebounce]);

  // Keep active wordbook fresh when returning from another tab or window.
  useEffect(() => {
    const syncWordbooks = () => {
      void refreshWordbooks();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        syncWordbooks();
      }
    };
    window.addEventListener('focus', syncWordbooks);
    window.addEventListener('pageshow', syncWordbooks);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('focus', syncWordbooks);
      window.removeEventListener('pageshow', syncWordbooks);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [refreshWordbooks]);

  // Primary search: exact lookup + prefix matches.
  useEffect(() => {
    const seq = ++seqRef.current;
    const queryChanged = lastQueryRef.current !== trimmedQuery;
    lastQueryRef.current = trimmedQuery;
    setResultsFor('');

    if (!trimmedQuery) {
      fuzzySeqRef.current += 1;
      setExact(null);
      setPrefixHits([]);
      setFuzzyHits([]);
      setPrimaryLoading(false);
      setFuzzyLoading(false);
      setExactError(null);
      setPrefixError(null);
      setFuzzyError(null);
      return () => {
        seqRef.current += 1;
      };
    }

    if (queryChanged) {
      setExact(null);
      setPrefixHits([]);
      setFuzzyHits([]);
    }
    setPrimaryLoading(true);
    setExactError(null);
    setPrefixError(null);

    const exactPromise = retryOnVersionChange(() => lookupWord(trimmedQuery)).then(
      (result) => {
        if (!aliveRef.current || seq !== seqRef.current) return;
        setExact(result);
      },
      (err: unknown) => {
        if (!aliveRef.current || seq !== seqRef.current) return;
        if (err instanceof DictionaryError && err.code === 'INVALID_INPUT') {
          setExact({ kind: 'missing' });
        } else {
          setExactError(describeError(err));
          setExact(null);
        }
      },
    );

    const prefixPromise = retryOnVersionChange(() =>
      searchWordsByPrefix(trimmedQuery, { limit: 20 }),
    ).then(
      (hits) => {
        if (!aliveRef.current || seq !== seqRef.current) return;
        setPrefixHits(hits);
      },
      (err: unknown) => {
        if (!aliveRef.current || seq !== seqRef.current) return;
        setPrefixHits([]);
        setPrefixError(describeError(err));
      },
    );

    void Promise.allSettled([exactPromise, prefixPromise]).then(() => {
      if (!aliveRef.current || seq !== seqRef.current) return;
      setPrimaryLoading(false);
      setResultsFor(trimmedQuery);
    });

    return () => {
      seqRef.current += 1;
    };
  }, [trimmedQuery, retryNonce, view.activeVersion]);

  // Independent fuzzy search (3-48 Unicode code points, limit 10).
  // Failure here never blocks or wipes exact/prefix results, and can be retried locally.
  useEffect(() => {
    const fuzzySeq = ++fuzzySeqRef.current;

    if (!trimmedQuery) {
      setFuzzyHits([]);
      setFuzzyLoading(false);
      setFuzzyError(null);
      return () => {
        fuzzySeqRef.current += 1;
      };
    }

    const codePointCount = Array.from(trimmedQuery).length;
    if (codePointCount < 3 || codePointCount > 48) {
      setFuzzyHits([]);
      setFuzzyLoading(false);
      setFuzzyError(null);
      return () => {
        fuzzySeqRef.current += 1;
      };
    }

    setFuzzyLoading(true);
    setFuzzyError(null);

    void retryOnVersionChange(() => searchWordsFuzzy(trimmedQuery, { limit: 10 })).then(
      (hits) => {
        if (!aliveRef.current || fuzzySeq !== fuzzySeqRef.current) return;
        setFuzzyHits(hits);
        setFuzzyLoading(false);
      },
      (err: unknown) => {
        if (!aliveRef.current || fuzzySeq !== fuzzySeqRef.current) return;
        setFuzzyHits([]);
        setFuzzyError(
          err instanceof DictionaryError && err.code === 'VERSION_CHANGED'
            ? '词典刚更新，请重试'
            : describeError(err),
        );
        setFuzzyLoading(false);
      },
    );

    return () => {
      fuzzySeqRef.current += 1;
    };
  }, [trimmedQuery, retryNonce, fuzzyRetryNonce, view.activeVersion]);

  const handleQueryChange = useCallback(
    (next: string) => {
      pendingRestoreRef.current = null;
      cancelDebounce();
      setQuery(next);
      const trimmed = next.trim();
      if (trimmed === '') {
        // Flush immediately on clear so rapid re-typing within 200ms never resurrects the pre-clear keyword.
        setDebouncedQuery('');
        syncUrlToQuery('');
        return;
      }
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        if (!aliveRef.current) return;
        setDebouncedQuery(trimmed);
        syncUrlToQuery(trimmed);
      }, 200);
    },
    [cancelDebounce, syncUrlToQuery],
  );

  const handleOpenWord = useCallback(
    (wordId: WordId) => {
      if (trimmedQuery) {
        saveSearchViewSnapshot(location.key, {
          query: trimmedQuery,
          scrollY: window.scrollY,
          wordId,
          generation,
        });
      }
      void navigate(wordPath(wordId));
    },
    [generation, location.key, navigate, trimmedQuery],
  );

  const handleQuickAdd = useCallback(
    trackAppWrite(async (wordId: WordId) => {
      const targetBook = active;
      const boundGeneration = generation;
      if (!targetBook || addingLockRef.current || generationExpired) {
        return;
      }
      addingLockRef.current = true;
      setAddingId(wordId);
      try {
        const liveActive = await getActiveWordbook();
        const liveGeneration = await getDataGeneration();
        if (liveGeneration !== boundGeneration) {
          if (aliveRef.current) {
            setGenerationExpired(true);
            showToast(new DataGenerationError('generation-changed').message);
          }
          return;
        }
        if (!liveActive) {
          if (aliveRef.current) {
            void refreshWordbooks();
            showToast('当前没有选中的单词本，本次未写入，请先选择或新建单词本。');
          }
          return;
        }
        if (liveActive.id !== targetBook.id) {
          if (aliveRef.current) {
            void refreshWordbooks();
            showToast(
              `当前单词本已切换为「${liveActive.name}」，本次未写入「${targetBook.name}」，请确认后重试。`,
            );
          }
          return;
        }

        const result = await addWordbookWords(targetBook.id, [wordId], boundGeneration);
        if (!aliveRef.current) return;
        if (result.added > 0) {
          showToast(`已加入「${targetBook.name}」`);
        } else {
          showToast(`已在「${targetBook.name}」中`);
        }
      } catch (err: unknown) {
        if (!aliveRef.current) return;
        if (err instanceof DataGenerationError) {
          setGenerationExpired(true);
          showToast(err.message);
        } else if (err instanceof WordbookError && err.code === 'wordbook-not-found') {
          void refreshWordbooks();
          showToast(`目标单词本「${targetBook.name}」不存在，可能已被删除`);
        } else {
          showToast(describeError(err));
        }
      } finally {
        addingLockRef.current = false;
        if (aliveRef.current) {
          setAddingId(null);
        }
      }
    }),
    [active, generation, generationExpired, refreshWordbooks, showToast],
  );

  const exactIds = useMemo(() => {
    const ids = new Set<WordId>();
    if (exact?.kind === 'matched') {
      ids.add(exact.entry.wordId);
    } else if (exact?.kind === 'ambiguous') {
      exact.candidates.forEach((candidate) => ids.add(candidate.wordId));
    }
    return ids;
  }, [exact]);

  const dedupedPrefixHits = useMemo(
    () => dedupeByWordId(prefixHits, exactIds),
    [prefixHits, exactIds],
  );

  const dedupedFuzzyHits = useMemo(() => {
    const seen = new Set<WordId>(exactIds);
    dedupedPrefixHits.forEach((hit) => seen.add(hit.wordId));
    return dedupeByWordId(fuzzyHits, seen);
  }, [exactIds, dedupedPrefixHits, fuzzyHits]);

  const hasExact = exact !== null && exact.kind !== 'missing';
  const primarySettled = Boolean(trimmedQuery) && resultsFor === trimmedQuery && !primaryLoading;
  const allSettled = primarySettled && !fuzzyLoading;
  const primaryError = exactError || prefixError;
  const hasAnyResults =
    hasExact || dedupedPrefixHits.length > 0 || dedupedFuzzyHits.length > 0;
  const showSearchingIndicator =
    Boolean(trimmedInput) && (debouncing || primaryLoading) && !hasAnyResults;
  const nothingFound =
    allSettled &&
    !hasAnyResults &&
    !fuzzyError &&
    !primaryError;

  // Restore scroll position & previously opened item once live results settle.
  useEffect(() => {
    const snapshot = pendingRestoreRef.current;
    if (!snapshot || !allSettled || snapshot.query !== trimmedQuery) return;
    if (snapshot.generation !== generation) {
      pendingRestoreRef.current = null;
      searchViewSnapshots.delete(location.key);
      return;
    }
    pendingRestoreRef.current = null;
    searchViewSnapshots.delete(location.key);

    const frame = requestAnimationFrame(() => {
      if (!aliveRef.current) return;
      if (snapshot.scrollY > 0) {
        window.scrollTo(0, snapshot.scrollY);
      }
      const container = pageRef.current;
      if (!container) return;
      const buttons = container.querySelectorAll<HTMLButtonElement>('button[data-search-word-id]');
      const targetBtn = Array.from(buttons).find(
        (btn) => btn.dataset.searchWordId === snapshot.wordId,
      );
      if (targetBtn && document.activeElement?.tagName !== 'INPUT') {
        targetBtn.focus({ preventScroll: true });
        if (snapshot.scrollY === 0 && typeof targetBtn.scrollIntoView === 'function') {
          targetBtn.scrollIntoView({ block: 'nearest' });
        }
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [allSettled, generation, location.key, trimmedQuery]);

  const customCreateUrl = `/custom/new?word=${encodeURIComponent(trimmedQuery)}`;
  const addingBusy = addingId !== null;

  return (
    <>
      <NavBar
        fallbackPath="/"
        center={
          <SearchField
            value={query}
            onChange={handleQueryChange}
            placeholder="输入英文单词查找"
            aria-label="查词输入框"
            autoFocus={initialUrlQueryRef.current.trim() === ''}
          />
        }
      />

      <div ref={pageRef} className={styles.page}>
        {!view.checking && !view.localReady && (
          <InlineMessage tone="warning">
            离线词典尚未就绪，目前只能搜索自定义词条。
          </InlineMessage>
        )}

        {generationExpired && (
          <InlineMessage tone="error">
            <div className={styles.errorBanner}>
              <span>学习数据已恢复，当前页面的快捷加入操作已失效，请重新打开页面。</span>
              <Button variant="secondary" compact onClick={() => window.location.reload()}>
                重新打开页面
              </Button>
            </div>
          </InlineMessage>
        )}

        {primaryError && (
          <InlineMessage tone="error">
            <div className={styles.errorBanner}>
              <span>{primaryError}</span>
              <Button
                variant="secondary"
                compact
                onClick={() => setRetryNonce((n) => n + 1)}
              >
                重试
              </Button>
            </div>
          </InlineMessage>
        )}

        {!trimmedInput && (
          <div className={styles.idleHint}>
            <p className={styles.idleText}>输入英文单词进行精确、前缀或拼写相近搜索。</p>
            <div className={styles.idleActions}>
              <Button
                variant="secondary"
                compact
                onClick={() => void navigate('/custom/new')}
              >
                新建自定义词条
              </Button>
              {!booksLoading && !active && (
                <Button
                  variant="plain"
                  compact
                  onClick={() => void navigate('/books')}
                >
                  选择单词本
                </Button>
              )}
            </div>
          </div>
        )}

        {showSearchingIndicator && (
          <div className={styles.loadingRow} role="status" aria-live="polite">
            <Spinner size={16} />
            <span>正在查找 “{trimmedInput}”…</span>
          </div>
        )}

        {trimmedQuery && hasAnyResults && !booksLoading && !active && (
          <div className={styles.noBookBar}>
            <span className={styles.noBookText}>未选择当前单词本，暂不可快捷加入。</span>
            <Button variant="plain" compact onClick={() => void navigate('/books')}>
              前往单词本
            </Button>
          </div>
        )}

        {trimmedQuery && exact?.kind === 'matched' && (
          <section className={styles.section} aria-label="完全匹配">
            <div className={styles.sectionHead}>
              <h2 className={styles.sectionTitle}>完全匹配</h2>
            </div>
            <div className={styles.listCard}>
              <HitRow
                wordId={exact.entry.wordId}
                word={exact.entry.word}
                phonetic={exact.entry.custom?.phonetic || exact.entry.dictionary?.phonetic || ''}
                translation={briefTranslation(exact.entry)}
                isCustom={Boolean(exact.entry.custom)}
                activeBookName={active?.name ?? null}
                addingBusy={addingBusy}
                generationExpired={generationExpired}
                onOpen={handleOpenWord}
                onAdd={(id) => void handleQuickAdd(id)}
              />
            </div>
          </section>
        )}

        {trimmedQuery && exact?.kind === 'ambiguous' && (
          <section className={styles.section} aria-label="大小写候选">
            <div className={styles.sectionHead}>
              <h2 className={styles.sectionTitle}>完全匹配</h2>
              <span className={styles.sectionCount}>
                {formatCount(exact.candidates.length)} 个大小写形式
              </span>
            </div>
            <div className={styles.listCard}>
              <p className={styles.ambiguousNote}>有多个大小写不同的词条，请选择：</p>
              {exact.candidates.map((candidate) => (
                <HitRow
                  key={candidate.wordId}
                  wordId={candidate.wordId}
                  word={candidate.word}
                  phonetic={candidate.custom?.phonetic || candidate.dictionary?.phonetic || ''}
                  translation={briefTranslation(candidate)}
                  isCustom={Boolean(candidate.custom)}
                  activeBookName={active?.name ?? null}
                  addingBusy={addingBusy}
                  generationExpired={generationExpired}
                  onOpen={handleOpenWord}
                  onAdd={(id) => void handleQuickAdd(id)}
                />
              ))}
            </div>
          </section>
        )}

        {trimmedQuery && dedupedPrefixHits.length > 0 && (
          <section className={styles.section} aria-label="前缀匹配">
            <div className={styles.sectionHead}>
              <h2 className={styles.sectionTitle}>以“{trimmedQuery}”开头</h2>
              <span className={styles.sectionCount}>
                {formatCount(dedupedPrefixHits.length)} 条
              </span>
            </div>
            <div className={styles.listCard}>
              {dedupedPrefixHits.map((hit) => (
                <HitRow
                  key={hit.wordId}
                  wordId={hit.wordId}
                  word={hit.word}
                  phonetic={hit.phonetic}
                  translation={hit.translation}
                  isCustom={hit.isCustom}
                  activeBookName={active?.name ?? null}
                  addingBusy={addingBusy}
                  generationExpired={generationExpired}
                  onOpen={handleOpenWord}
                  onAdd={(id) => void handleQuickAdd(id)}
                />
              ))}
            </div>
          </section>
        )}

        {trimmedQuery && (fuzzyLoading || fuzzyError || dedupedFuzzyHits.length > 0) && (
          <section className={styles.section} aria-label="拼写相近">
            <div className={styles.sectionHead}>
              <h2 className={styles.sectionTitle}>拼写相近</h2>
              {!fuzzyLoading && !fuzzyError && dedupedFuzzyHits.length > 0 && (
                <span className={styles.sectionCount}>
                  {formatCount(dedupedFuzzyHits.length)} 条
                </span>
              )}
            </div>
            <div className={styles.listCard}>
              {fuzzyLoading && (
                <div className={styles.fuzzyLoading}>
                  <Spinner size={16} />
                  <span>正在查找相近单词…</span>
                </div>
              )}
              {!fuzzyLoading && fuzzyError && (
                <div className={styles.fuzzyError}>
                  <span>{fuzzyError}</span>
                  <Button
                    variant="secondary"
                    compact
                    onClick={() => setFuzzyRetryNonce((n) => n + 1)}
                  >
                    重试
                  </Button>
                </div>
              )}
              {!fuzzyLoading &&
                !fuzzyError &&
                dedupedFuzzyHits.map((hit) => (
                  <HitRow
                    key={hit.wordId}
                    wordId={hit.wordId}
                    word={hit.word}
                    phonetic={hit.phonetic}
                    translation={hit.translation}
                    isCustom={hit.isCustom}
                    activeBookName={active?.name ?? null}
                    addingBusy={addingBusy}
                    generationExpired={generationExpired}
                    onOpen={handleOpenWord}
                    onAdd={(id) => void handleQuickAdd(id)}
                  />
                ))}
            </div>
          </section>
        )}

        {nothingFound && (
          <EmptyState
            icon="search"
            title={`词典中没有找到 “${trimmedQuery}”`}
            description="可以手动创建自定义词条并补充自己的释义。"
            actions={
              <Button onClick={() => void navigate(customCreateUrl)}>
                创建自定义词条
              </Button>
            }
          />
        )}

        {allSettled && !nothingFound && exact?.kind === 'missing' && (
          <Card className={styles.createFooter}>
            <span className={styles.createFooterText}>
              没有精确收录 “{trimmedQuery}”
            </span>
            <Button
              variant="secondary"
              compact
              onClick={() => void navigate(customCreateUrl)}
            >
              创建自定义词条
            </Button>
          </Card>
        )}
      </div>
    </>
  );
}

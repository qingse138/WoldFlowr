import { useDataGeneration } from '../hooks/useDataGeneration';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { EmptyState } from '../components/EmptyState';
import {
  briefTranslation,
  describeError,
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
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { useWordbooks } from '../hooks/useWordbooks';
import {
  DictionaryError,
  lookupWord,
  searchWordsByPrefix,
  searchWordsFuzzy,
  type FuzzyWordSearchHit,
  type WordLookupResult,
  type WordSearchHit,
} from '../services/dictionary';
import { addWordbookWords } from '../services/wordbooks';
import { trackAppWrite } from '../lib/app-writes';
import type { WordId } from '../types';
import styles from './SearchPage.module.css';

function HitRow({
  wordId,
  word,
  phonetic,
  translation,
  isCustom,
  activeBookName,
  adding,
  onOpen,
  onAdd,
}: {
  wordId: WordId;
  word: string;
  phonetic: string;
  translation: string;
  isCustom: boolean;
  activeBookName: string | null;
  adding: boolean;
  onOpen: (id: WordId) => void;
  onAdd: (id: WordId, spelling: string) => void;
}) {
  const firstLine = splitLines(translation)[0] ?? '';

  return (
    <div className={styles.hitRow}>
      <button type="button" className={styles.hitMain} onClick={() => onOpen(wordId)}>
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
          disabled={adding}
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
  const { view } = useDictionaryStatus();
  const { active } = useWordbooks();
  const { showToast } = useToast();

  const [query, setQuery] = useState('');
  const debounced = useDebouncedValue(query, 200);
  const trimmedQuery = query.trim() === '' ? '' : debounced.trim();

  const [exact, setExact] = useState<WordLookupResult | null>(null);
  const [prefixHits, setPrefixHits] = useState<WordSearchHit[]>([]);
  const [fuzzyHits, setFuzzyHits] = useState<FuzzyWordSearchHit[]>([]);
  const [fuzzyLoading, setFuzzyLoading] = useState(false);
  const [fuzzyError, setFuzzyError] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [resultsFor, setResultsFor] = useState('');
  const [addingId, setAddingId] = useState<WordId | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const seqRef = useRef(0);
  const addingLockRef = useRef(false);

  useEffect(() => {
    const seq = ++seqRef.current;
    setResultsFor('');

    if (!trimmedQuery) {
      setExact(null);
      setPrefixHits([]);
      setFuzzyHits([]);
      setFuzzyLoading(false);
      setFuzzyError(null);
      setSearchError(null);
      return;
    }

    setSearchError(null);
    setFuzzyError(null);

    const exactPromise = lookupWord(trimmedQuery).then(
      (result) => {
        if (seq !== seqRef.current) return;
        setExact(result);
      },
      (err: unknown) => {
        if (seq !== seqRef.current) return;
        if (err instanceof DictionaryError && err.code === 'INVALID_INPUT') {
          setExact({ kind: 'missing' });
        } else {
          setSearchError(describeError(err));
          setExact(null);
        }
      },
    );

    const prefixPromise = searchWordsByPrefix(trimmedQuery, { limit: 20 }).then(
      (hits) => {
        if (seq !== seqRef.current) return;
        setPrefixHits(hits);
      },
      (err: unknown) => {
        if (seq !== seqRef.current) return;
        setPrefixHits([]);
        setSearchError(describeError(err));
      },
    );

    const codePointCount = Array.from(trimmedQuery).length;
    let fuzzyPromise: Promise<void>;
    if (codePointCount >= 3 && codePointCount <= 48) {
      setFuzzyLoading(true);
      const runFuzzy = async (): Promise<FuzzyWordSearchHit[]> => {
        try {
          return await searchWordsFuzzy(trimmedQuery, { limit: 10 });
        } catch (err: unknown) {
          if (err instanceof DictionaryError && err.code === 'VERSION_CHANGED') {
            return await searchWordsFuzzy(trimmedQuery, { limit: 10 });
          }
          throw err;
        }
      };

      fuzzyPromise = runFuzzy().then(
        (hits) => {
          if (seq !== seqRef.current) return;
          setFuzzyHits(hits);
          setFuzzyLoading(false);
        },
        (err: unknown) => {
          if (seq !== seqRef.current) return;
          setFuzzyHits([]);
          setFuzzyError(
            err instanceof DictionaryError && err.code === 'VERSION_CHANGED'
              ? '词典刚更新，请重试'
              : describeError(err),
          );
          setFuzzyLoading(false);
        },
      );
    } else {
      setFuzzyHits([]);
      setFuzzyLoading(false);
      fuzzyPromise = Promise.resolve();
    }

    void Promise.allSettled([exactPromise, prefixPromise, fuzzyPromise]).then(() => {
      if (seq === seqRef.current) {
        setResultsFor(trimmedQuery);
      }
    });
  }, [trimmedQuery, retryNonce, view.activeVersion]);

  const handleOpenWord = useCallback(
    (wordId: WordId) => {
      void navigate(wordPath(wordId));
    },
    [navigate],
  );

  const handleQuickAdd = useCallback(
    trackAppWrite(async (wordId: WordId) => {
      if (!active || addingId || addingLockRef.current) {
        return;
      }
      addingLockRef.current = true;
      setAddingId(wordId);
      try {
        const result = await addWordbookWords(active.id, [wordId], generation);
        if (result.added > 0) {
          showToast(`已加入「${active.name}」`);
        } else {
          showToast(`已在「${active.name}」中`);
        }
      } catch (err: unknown) {
        showToast(describeError(err));
      } finally {
        addingLockRef.current = false;
        setAddingId(null);
      }
    }),
    [active, addingId, showToast],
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
    () => prefixHits.filter((hit) => !exactIds.has(hit.wordId)),
    [prefixHits, exactIds],
  );

  const dedupedFuzzyHits = useMemo(() => {
    const seen = new Set<WordId>(exactIds);
    dedupedPrefixHits.forEach((hit) => seen.add(hit.wordId));
    return fuzzyHits.filter((hit) => !seen.has(hit.wordId));
  }, [exactIds, dedupedPrefixHits, fuzzyHits]);

  const hasExact = exact !== null && exact.kind !== 'missing';
  const settled = Boolean(trimmedQuery) && resultsFor === trimmedQuery;
  const nothingFound =
    settled &&
    !hasExact &&
    dedupedPrefixHits.length === 0 &&
    dedupedFuzzyHits.length === 0 &&
    !fuzzyError &&
    !searchError;

  const customCreateUrl = `/custom/new?word=${encodeURIComponent(trimmedQuery)}`;

  return (
    <>
      <NavBar
        fallbackPath="/"
        center={
          <SearchField
            value={query}
            onChange={setQuery}
            placeholder="输入英文单词查找"
            aria-label="查词输入框"
            autoFocus
          />
        }
      />

      <div className={styles.page}>
        {!view.checking && !view.localReady && (
          <InlineMessage tone="warning">
            离线词典尚未就绪，目前只能搜索自定义词条。
          </InlineMessage>
        )}

        {searchError && <InlineMessage tone="error">{searchError}</InlineMessage>}

        {!trimmedQuery && (
          <div className={styles.idleHint}>
            <p>输入英文单词进行精确、前缀或拼写相近搜索。</p>
            <Button
              variant="secondary"
              compact
              onClick={() => void navigate('/custom/new')}
            >
              新建自定义词条
            </Button>
          </div>
        )}

        {trimmedQuery && exact?.kind === 'matched' && (
          <section className={styles.section} aria-label="完全匹配">
            <h2 className={styles.sectionTitle}>完全匹配</h2>
            <div className={styles.listCard}>
              <HitRow
                wordId={exact.entry.wordId}
                word={exact.entry.word}
                phonetic={exact.entry.custom?.phonetic || exact.entry.dictionary?.phonetic || ''}
                translation={
                  exact.entry.custom?.translation || exact.entry.dictionary?.translation || ''
                }
                isCustom={Boolean(exact.entry.custom)}
                activeBookName={active?.name ?? null}
                adding={addingId === exact.entry.wordId}
                onOpen={handleOpenWord}
                onAdd={(id) => void handleQuickAdd(id)}
              />
            </div>
          </section>
        )}

        {trimmedQuery && exact?.kind === 'ambiguous' && (
          <section className={styles.section} aria-label="大小写候选">
            <h2 className={styles.sectionTitle}>完全匹配</h2>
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
                  adding={addingId === candidate.wordId}
                  onOpen={handleOpenWord}
                  onAdd={(id) => void handleQuickAdd(id)}
                />
              ))}
            </div>
          </section>
        )}

        {trimmedQuery && dedupedPrefixHits.length > 0 && (
          <section className={styles.section} aria-label="前缀匹配">
            <h2 className={styles.sectionTitle}>以“{trimmedQuery}”开头</h2>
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
                  adding={addingId === hit.wordId}
                  onOpen={handleOpenWord}
                  onAdd={(id) => void handleQuickAdd(id)}
                />
              ))}
            </div>
          </section>
        )}

        {trimmedQuery && (fuzzyLoading || fuzzyError || dedupedFuzzyHits.length > 0) && (
          <section className={styles.section} aria-label="拼写相近">
            <h2 className={styles.sectionTitle}>拼写相近</h2>
            <div className={styles.listCard}>
              {fuzzyLoading && (
                <div className={styles.fuzzyLoading}>
                  <Spinner size={16} />
                  <span>正在查找拼写相近的单词…</span>
                </div>
              )}
              {!fuzzyLoading && fuzzyError && (
                <div className={styles.fuzzyError}>
                  <span>{fuzzyError}</span>
                  <Button
                    variant="secondary"
                    compact
                    onClick={() => setRetryNonce((n) => n + 1)}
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
                    adding={addingId === hit.wordId}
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

        {settled && !nothingFound && exact?.kind === 'missing' && (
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

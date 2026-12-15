import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { describeError, formatCount } from '../components/format';
import { Icon } from '../components/Icon';
import { InlineMessage } from '../components/InlineMessage';
import { LargeTitle } from '../components/LargeTitle';
import { PageTools } from '../components/PageTools';
import { Sheet } from '../components/Sheet';
import { TextField } from '../components/TextField';
import { useToast } from '../components/Toast';
import { WordbookBrowserSheet } from '../components/WordbookBrowserSheet';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { useWordbooks } from '../hooks/useWordbooks';
import { trackAppWrite } from '../lib/app-writes';
import { createWordbook, getActiveWordbook } from '../services/wordbooks';
import type { Wordbook } from '../types';
import { WordbookDetail } from './WordbookDetailPage';
import styles from './WordbooksPage.module.css';

export function WordbooksPage() {
  const generation = useDataGeneration();
  const navigate = useNavigate();
  const location = useLocation();
  const { books, active, loading, error, refresh } = useWordbooks();
  const [params] = useSearchParams();
  const sourceId = params.get('book');
  const browsingId = sourceId || active?.id || books[0]?.id;
  const browsingBook = browsingId ? books.find((item) => item.id === browsingId) ?? null : null;
  const { showToast } = useToast();

  const [selectorOpen, setSelectorOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  const aliveRef = useRef(true);
  const locationSignature = `${location.key}|${location.pathname}|${location.search}`;
  const locationSignatureRef = useRef(locationSignature);
  locationSignatureRef.current = locationSignature;
  const sourceIdRef = useRef(sourceId);
  sourceIdRef.current = sourceId;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (selectorOpen) {
      void refresh();
    }
  }, [selectorOpen, refresh]);

  const handleSelectBrowsingBook = (selected: Wordbook) => {
    if (selected.id === browsingId && !params.has('word') && !params.has('filter')) {
      return;
    }
    if (selected.id === active?.id) {
      void navigate('/books');
    } else {
      void navigate(`/books?book=${encodeURIComponent(selected.id)}`);
    }
  };

  const handleCreate = trackAppWrite(async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      setCreateError('请输入单词本名称');
      return;
    }
    if (creating || creatingRef.current) return;

    const intentLocation = locationSignatureRef.current;
    const hadExplicitSource = Boolean(sourceIdRef.current);
    creatingRef.current = true;
    setCreating(true);
    setCreateError(null);
    try {
      const created = await createWordbook(trimmed, generation);
      const [, currentActive] = await Promise.all([
        refresh(),
        getActiveWordbook().catch(() => null),
      ]);
      if (!aliveRef.current) return;
      setNewName('');
      setCreateOpen(false);
      showToast(`已创建「${created.name}」`);

      // Only update browsing route if the user has not navigated elsewhere
      // (e.g. via browser back/forward or query param switch) while creation was in flight.
      if (locationSignatureRef.current !== intentLocation) {
        return;
      }

      if (currentActive?.id === created.id) {
        if (hadExplicitSource) {
          void navigate('/books');
        }
      } else {
        void navigate(`/books?book=${encodeURIComponent(created.id)}`);
      }
    } catch (err: unknown) {
      if (aliveRef.current) {
        setCreateError(describeError(err));
      }
    } finally {
      creatingRef.current = false;
      if (aliveRef.current) {
        setCreating(false);
      }
    }
  });

  return (
    <div className={styles.page}>
      <LargeTitle title="单词本" trailing={<PageTools />} />

      {Boolean(error) && (
        <InlineMessage tone="error">{describeError(error)}</InlineMessage>
      )}

      {!loading && !error && books.length === 0 && !sourceId && (
        <EmptyState
          icon="book"
          title="还没有单词本"
          description="创建单词本以分类整理考研词汇、阅读生词或自建词表。"
          actions={
            <Button onClick={() => setCreateOpen(true)}>新建单词本</Button>
          }
        />
      )}

      {books.length > 0 && (
        <div className={styles.selectorBar} role="region" aria-label="浏览单词本切换">
          <button
            type="button"
            className={styles.selectorTrigger}
            aria-label={browsingBook ? `切换浏览单词本：${browsingBook.name}` : '切换浏览单词本'}
            aria-haspopup="dialog"
            onClick={() => setSelectorOpen(true)}
          >
            <span className={styles.selectorTitle}>
              <span className={styles.selectorName}>
                {browsingBook?.name ?? '选择单词本'}
              </span>
              <Icon name="chevronDown" size={18} className={styles.selectorChevron} />
            </span>
            {books.length > 1 && (
              <span className={styles.selectorCount}>共 {formatCount(books.length)} 本</span>
            )}
          </button>

          <button
            type="button"
            className={styles.newBookBtn}
            aria-label="新建单词本"
            onClick={() => setCreateOpen(true)}
          >
            <Icon name="plus" size={16} />
            <span>新建词本</span>
          </button>
        </div>
      )}

      {params.has('word') && !sourceId && (
        <InlineMessage tone="warning">此链接缺少来源词本，请从词表重新选择单词。</InlineMessage>
      )}

      {browsingId && <WordbookDetail key={browsingId} bookId={browsingId} embedded />}

      <WordbookBrowserSheet
        open={selectorOpen}
        books={books}
        activeId={active?.id ?? null}
        browsingId={browsingId ?? null}
        onSelectBook={handleSelectBrowsingBook}
        onCreateNew={() => setCreateOpen(true)}
        onClose={() => setSelectorOpen(false)}
      />

      <Sheet
        open={createOpen}
        title="新建单词本"
        busy={creating}
        onClose={() => {
          if (!creating) {
            setCreateOpen(false);
            setCreateError(null);
          }
        }}
      >
        <form className={styles.createForm} onSubmit={(e) => void handleCreate(e)}>
          <TextField
            label="单词本名称"
            placeholder="例如：考研真题生词"
            value={newName}
            onChange={(e) => {
              setNewName(e.target.value);
              if (createError) setCreateError(null);
            }}
            error={createError ?? undefined}
            autoFocus
            disabled={creating}
          />
          <Button type="submit" fullWidth busy={creating} disabled={!newName.trim()}>
            创建单词本
          </Button>
        </form>
      </Sheet>
    </div>
  );
}

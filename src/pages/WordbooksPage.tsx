import { PageTools } from '../components/PageTools';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { trackAppWrite } from '../lib/app-writes';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { bookPath, describeError, formatCount } from '../components/format';
import { IconButton } from '../components/IconButton';
import { InlineMessage } from '../components/InlineMessage';
import { LargeTitle } from '../components/LargeTitle';
import { ListRow } from '../components/ListGroup';
import { Sheet } from '../components/Sheet';
import { Tag } from '../components/Tag';
import { TextField } from '../components/TextField';
import { useToast } from '../components/Toast';
import { useWordbooks } from '../hooks/useWordbooks';
import {
  createWordbook,
  getWordbookStats,
  type WordbookStats,
} from '../services/wordbooks';
import type { WordbookId } from '../types';
import { WordbookDetail } from './WordbookDetailPage';
import styles from './WordbooksPage.module.css';

export function WordbooksPage() {
  const generation = useDataGeneration();
  const navigate = useNavigate();
  const { books, active, loading, error, refresh } = useWordbooks();
  const [params] = useSearchParams();
  const sourceId = params.get('book');
  const browsingId = sourceId || active?.id;
  const { showToast } = useToast();

  const [statsMap, setStatsMap] = useState<Record<WordbookId, WordbookStats>>({});
  const [opening, setOpening] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);

  useEffect(() => {
    if (books.length === 0) {
      setStatsMap({});
      return;
    }

    let alive = true;
    void Promise.all(
      books.map(async (book) => {
        try {
          const stat = await getWordbookStats(book.id);
          return [book.id, stat] as const;
        } catch {
          return null;
        }
      }),
    ).then((entries) => {
      if (!alive) return;
      const next: Record<WordbookId, WordbookStats> = {};
      for (const entry of entries) {
        if (entry) {
          next[entry[0]] = entry[1];
        }
      }
      setStatsMap(next);
    });

    return () => {
      alive = false;
    };
  }, [books]);

  const handleCreate = trackAppWrite(async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      setCreateError('请输入单词本名称');
      return;
    }
    if (creating || creatingRef.current) return;

    creatingRef.current = true;
    setCreating(true);
    setCreateError(null);
    try {
      const created = await createWordbook(trimmed, generation);
      await refresh();
      setNewName('');
      setCreateOpen(false);
      showToast(`已创建「${created.name}」`);
    } catch (err: unknown) {
      setCreateError(describeError(err));
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  });

  return (
    <div className={styles.page}>
      <LargeTitle
        title="单词本"
        trailing={<>
          <PageTools />
          <IconButton
            icon="plus"
            aria-label="新建单词本"
            onClick={() => setCreateOpen(true)}
          />
        </>}
      />

      {Boolean(error) && (
        <InlineMessage tone="error">{describeError(error)}</InlineMessage>
      )}

      {!loading && books.length === 0 && (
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
        <div className={styles.books} role="group" aria-label="浏览单词本">
          {books.map((book) => {
            const stat = statsMap[book.id];
            const isCurrent = active?.id === book.id;
            return (
              <ListRow
                key={book.id}
                chevron
                onClick={() => {
                  // Remove actions belonging to the previous book before the route transition.
                  setOpening(true);
                  void navigate(bookPath(book.id));
                }}
                title={
                  <span className={styles.bookTitleRow}>
                    <span>{book.name}</span>
                    {isCurrent && <Tag tone="primary">当前</Tag>}
                  </span>
                }
                subtitle={
                  stat
                    ? `${formatCount(stat.total)} 个单词 · 已学习 ${formatCount(stat.learned)}`
                    : '正在读取统计…'
                }
              />
            );
          })}
        </div>
      )}

      {params.has('word') && !sourceId && (
        <InlineMessage tone="warning">此链接缺少来源词本，请从词表重新选择单词。</InlineMessage>
      )}
      {browsingId && !opening && <WordbookDetail key={browsingId} bookId={browsingId} embedded />}

      <Sheet
        open={createOpen}
        title="新建单词本"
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

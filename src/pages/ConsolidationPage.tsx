import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import {
  consolidationFromHome, consolidationNotice, consolidationRoundPath, describeConsolidationError, orderLabels, selectionLabels,
} from '../components/consolidation-ui';
import { formatCount } from '../components/format';
import { Icon } from '../components/Icon';
import { InlineMessage } from '../components/InlineMessage';
import { NavBar } from '../components/NavBar';
import practice from '../components/StudyPractice.module.css';
import { UnfinishedSessionsSheet } from '../components/UnfinishedSessionsSheet';
import { WordbookPicker } from '../components/WordbookPicker';
import { useConsolidationLaunch } from '../hooks/useConsolidationLaunch';
import { useStudyRefresh, type StudyRefreshState } from '../hooks/useStudyRefresh';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { useWordbooks } from '../hooks/useWordbooks';
import {
  getConsolidationCandidates, getConsolidationSession, listResumableConsolidationSessions, startConsolidationSession,
} from '../services/consolidation-sessions';
import { DataGenerationError } from '../services/data-generation';
import { getWordbook } from '../services/wordbooks';
import type { ConsolidationOrder, ConsolidationSelection, ConsolidationSession } from '../types/consolidation';
import styles from './ConsolidationPage.module.css';

const selections: ConsolidationSelection[] = ['new', 'review', 'all'];
const orders: ConsolidationOrder[] = ['wordbook', 'random'];

type Setup = {
  candidates: Awaited<ReturnType<typeof getConsolidationCandidates>>;
  bookName: string | null;
  sessions: ConsolidationSession[];
};

export function ConsolidationPage() {
  const navigate = useNavigate();
  const { state } = useLocation();
  const generation = useDataGeneration();
  const { selectActive } = useWordbooks();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selection, setSelection] = useState<ConsolidationSelection>('all');
  const [order, setOrder] = useState<ConsolidationOrder>('wordbook');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const query = useRef(0);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      query.current++;
    };
  }, []);

  const refreshRef = useRef<() => Promise<void>>(async () => {});
  const launch = useConsolidationLaunch(() => void refreshRef.current());
  const { syncContext, markGenerationExpired } = launch;

  const refresh = useCallback(async () => {
    const id = ++query.current;
    setLoading(true);
    setError(null);
    try {
      const [candidates, sessions] = await Promise.all([getConsolidationCandidates(), listResumableConsolidationSessions()]);
      if (candidates.generation !== generation) throw new DataGenerationError('generation-changed');
      const book = candidates.wordbookId ? await getWordbook(candidates.wordbookId) : null;
      if (id === query.current) {
        const nextContextKey =
          book && candidates.wordbookId === book.id
            ? `${book.id}::${candidates.studyDate}::${candidates.generation}`
            : null;
        syncContext(nextContextKey);
        setSetup({
          candidates,
          bookName: book?.name ?? null,
          sessions: sessions.filter(session => session.wordbookId === book?.id),
        });
      }
    } catch (reason) {
      if (id === query.current) {
        if (reason instanceof DataGenerationError && reason.code === 'generation-changed') {
          markGenerationExpired();
        }
        setSetup(null);
        setError(describeConsolidationError(reason));
      }
    } finally {
      if (id === query.current) setLoading(false);
    }
  }, [generation, syncContext, markGenerationExpired]);

  refreshRef.current = refresh;
  const refreshState: StudyRefreshState = setup
    ? setup.candidates.wordbookId === null || setup.bookName !== null
      ? { status: 'ready', wordbookId: setup.candidates.wordbookId, studyDate: setup.candidates.studyDate }
      : { status: 'unmatched' }
    : error
      ? { status: 'unmatched' }
      : { status: 'loading' };
  useStudyRefresh(refresh, refreshState);
  const counts = { new: 0, review: 0, all: setup?.candidates.items.length ?? 0 };
  for (const item of setup?.candidates.items ?? []) {
    for (const task of item.tasks) counts[task]++;
  }
  const disabled = loading || launch.busy || launch.blocked;

  return (
    <>
      <NavBar title="今日巩固" onBack={() => {
        if (state === consolidationFromHome) void navigate(-1);
        else void navigate('/', { replace: true });
      }} />
      <div className={practice.page}>
        <InlineMessage>{consolidationNotice}</InlineMessage>
        <div className={styles.row}>
          <span />
          <Button
            variant="secondary"
            compact
            disabled={launch.busy || launch.blocked}
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              setManageOpen(true);
            }}
          >
            管理未完成练习
          </Button>
        </div>
        {error && <>
          <InlineMessage tone="error">{error}</InlineMessage>
          <Button variant="secondary" onClick={() => void refresh()}>重新读取</Button>
        </>}
        {!setup && loading && <p role="status" className={practice.loadingWrap}>正在读取今日候选和断点…</p>}
        {!setup && !loading && !error && (
          <div className={styles.stack}>
            <InlineMessage tone="warning">未能获取当前单词本的今日巩固状态，请重新读取。</InlineMessage>
            <Button variant="secondary" onClick={() => void refresh()}>重新读取</Button>
          </div>
        )}
        {setup && !setup.bookName && (
          <div className={styles.stack}>
            <InlineMessage tone="warning">
              当前没有可用的单词本。请先在<Link to="/">首页</Link>或<Link to="/books">单词本</Link>创建或选择单词本。
            </InlineMessage>
            <div className={styles.row}>
              <Button variant="secondary" disabled={disabled} onClick={() => setPickerOpen(true)}>切换词本</Button>
              <Button variant="plain" disabled={disabled} onClick={() => void refresh()}>重新读取</Button>
            </div>
          </div>
        )}
        {setup && setup.bookName && <>
          <div className={styles.bookHeader}>
            <button
              type="button"
              className={styles.bookSwitcher}
              disabled={disabled}
              aria-label="切换词本"
              onClick={() => setPickerOpen(true)}
            >
              <span>{setup.bookName}</span>
              <Icon name="chevronDown" size={18} />
            </button>
            <span className={styles.studyDateTag}>学习日 {setup.candidates.studyDate}</span>
          </div>
          {setup.sessions.length > 0 && <Card className={styles.stack}>
            <h2 className={styles.heading}>未完成的练习</h2>
            <ul className={styles.stack}>
              {setup.sessions.map(session => <li className={styles.row} key={session.id}>
                <span>{session.studyDate} · {selectionLabels[session.selection]} · {orderLabels[session.order]}</span>
                <Button variant="secondary" compact disabled={disabled || launch.retrying}
                  onClick={() => void navigate(consolidationRoundPath(session.id), { replace: true, state })}>继续练习</Button>
              </li>)}
            </ul>
          </Card>}
          <Card className={styles.stack}>
            <form className={styles.stack} onSubmit={event => {
              event.preventDefault();
              const { studyDate, wordbookId, generation: snapshotGeneration } = setup.candidates;
              if (!wordbookId || disabled || (!launch.retrying && !counts[selection])) return;
              const contextKey = `${wordbookId}::${studyDate}::${snapshotGeneration}`;
              void launch.launch(
                requestId => startConsolidationSession({ wordbookId, studyDate, selection, order }, snapshotGeneration, requestId),
                contextKey,
              );
            }}>
              <fieldset className={styles.options} disabled={disabled || launch.retrying}>
                <legend>练习范围</legend>
                {selections.map(option => <label key={option} className={styles.option}>
                  <input type="radio" name="selection" checked={selection === option} onChange={() => setSelection(option)} />
                  <span>{selectionLabels[option]}</span>
                  <strong>{formatCount(counts[option])} 词</strong>
                </label>)}
              </fieldset>
              <fieldset className={styles.options} disabled={disabled || launch.retrying}>
                <legend>练习顺序</legend>
                {orders.map(option => <label key={option} className={styles.option}>
                  <input type="radio" name="order" checked={order === option} onChange={() => setOrder(option)} />
                  {orderLabels[option]}
                </label>)}
              </fieldset>
              {!counts[selection] && !loading && (
                <p className={practice.stateDesc}>{counts.all === 0 ? '今日还没有可巩固的单词。背诵评分后即可在这里练习。' : '所选范围今日没有可练习的单词。'}</p>
              )}
              {launch.error && <InlineMessage tone="error">{launch.error}</InlineMessage>}
              <Button type="submit" fullWidth busy={launch.busy}
                disabled={disabled || (!launch.retrying && !counts[selection])}>
                {launch.retrying ? '重试开始练习' : '开始练习'}
              </Button>
            </form>
          </Card>
        </>}
      </div>
      <WordbookPicker
        open={pickerOpen && !launch.blocked}
        title="切换当前单词本"
        selectedId={setup?.candidates.wordbookId ?? null}
        allowCreate={false}
        emptyHint="请先在单词本页面创建词本。"
        onClose={() => setPickerOpen(false)}
        onSelect={async (book) => {
          try {
            await selectActive(book.id);
          } catch (switchErr: unknown) {
            // Keep existing UI actionable; re-read actual live wordbook state in case the
            // current book also changed or was deleted while switching failed.
            if (alive.current) {
              void refresh();
            }
            throw switchErr;
          }
          if (!alive.current) return;
          query.current++;
          launch.reset();
          setSetup(null);
          setError(null);
          setLoading(true);
          void refresh();
        }}
      />
      <UnfinishedSessionsSheet
        open={manageOpen}
        kind="consolidation"
        expectedGeneration={generation}
        onResumeConsolidation={async (item) => {
          const view = await getConsolidationSession(item.sessionId);
          if (!alive.current) return;
          if (view.generation !== generation) {
            throw new DataGenerationError('generation-changed');
          }
          if (view.state === 'ready' || view.state === 'awaiting-continuation') {
            setManageOpen(false);
            void navigate(consolidationRoundPath(view.session.id), { replace: true, state });
            return;
          }
          void refresh();
          if (view.state === 'abandoned') {
            throw new Error('该巩固轮次已在其他页面放弃，列表已刷新。');
          }
          if (view.state === 'completed') {
            throw new Error('该巩固轮次已完成，列表已刷新。');
          }
          if (view.state === 'no-pending-words') {
            throw new Error('该巩固轮次当前已无有效待办单词，列表已刷新。');
          }
          if (view.state === 'book-changed') {
            throw new Error('当前单词本已变化，请先切回原词本后再继续。');
          }
          throw new Error('原单词本已删除，无法继续原轮次。');
        }}
        onSwitchWordbook={async (wordbookId) => {
          try {
            await selectActive(wordbookId);
          } catch (switchErr: unknown) {
            if (alive.current) void refresh();
            throw switchErr;
          }
          if (!alive.current) return;
          query.current++;
          launch.reset();
          setSetup(null);
          setError(null);
          setLoading(true);
          void refresh();
        }}
        onChanged={() => {
          if (alive.current) return refresh();
        }}
        onGenerationChanged={() => {
          markGenerationExpired();
        }}
        onClose={() => setManageOpen(false)}
      />
    </>
  );
}

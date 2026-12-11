import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import {
  consolidationFromHome, consolidationNotice, consolidationRoundPath, describeConsolidationError, orderLabels, selectionLabels,
} from '../components/consolidation-ui';
import { formatCount } from '../components/format';
import { InlineMessage } from '../components/InlineMessage';
import { NavBar } from '../components/NavBar';
import practice from '../components/StudyPractice.module.css';
import { useConsolidationLaunch } from '../hooks/useConsolidationLaunch';
import { useConsolidationRefresh } from '../hooks/useConsolidationRefresh';
import { useDataGeneration } from '../hooks/useDataGeneration';
import {
  getConsolidationCandidates, listResumableConsolidationSessions, startConsolidationSession,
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
  const [setup, setSetup] = useState<Setup | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selection, setSelection] = useState<ConsolidationSelection>('all');
  const [order, setOrder] = useState<ConsolidationOrder>('wordbook');
  const query = useRef(0);

  useEffect(() => () => { query.current++; }, []);

  const refresh = useCallback(async () => {
    const id = ++query.current;
    setLoading(true);
    setError(null);
    try {
      const [candidates, sessions] = await Promise.all([getConsolidationCandidates(), listResumableConsolidationSessions()]);
      if (candidates.generation !== generation) throw new DataGenerationError('generation-changed');
      const book = candidates.wordbookId ? await getWordbook(candidates.wordbookId) : null;
      if (id === query.current) {
        setSetup({ candidates, bookName: book?.name ?? null,
          sessions: sessions.filter(session => session.wordbookId === book?.id) });
      }
    } catch (reason) {
      if (id === query.current) {
        setSetup(null);
        setError(describeConsolidationError(reason));
      }
    } finally {
      if (id === query.current) setLoading(false);
    }
  }, [generation]);

  useConsolidationRefresh(refresh);
  const launch = useConsolidationLaunch(() => void refresh());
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
        {error && <>
          <InlineMessage tone="error">{error}</InlineMessage>
          <Button variant="secondary" onClick={() => void refresh()}>重新读取</Button>
        </>}
        {!setup && loading && <p role="status" className={practice.loadingWrap}>正在读取今日候选和断点…</p>}
        {setup && !setup.bookName && <InlineMessage tone="warning">请先在<Link to="/">首页</Link>选择单词本。</InlineMessage>}
        {setup && setup.bookName && <>
          <p className={practice.remainingRow}>{setup.bookName} · 学习日 {setup.candidates.studyDate}</p>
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
              void launch.launch(requestId => startConsolidationSession({ wordbookId, studyDate, selection, order },
                snapshotGeneration, requestId));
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
    </>
  );
}

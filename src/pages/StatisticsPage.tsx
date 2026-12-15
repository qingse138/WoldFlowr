import { PageTools } from '../components/PageTools';
import { useCallback, useEffect, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { Button } from '../components/Button';
import { InlineMessage } from '../components/InlineMessage';
import { useStudyRefresh } from '../hooks/useStudyRefresh';
import { subscribeLearningStatistics, type LearningStatisticsSnapshot, type StatisticsRange } from '../services/learning-statistics';
import { StatisticsContent } from './StatisticsContent';
import styles from './StatisticsPage.module.css';

const rangeLabels: Record<StatisticsRange, string> = { '7d': '最近 7 天', '30d': '最近 30 天', '90d': '最近 90 天', all: '全部时间' };

type ReadResult = { revision: number } &
  ({ state: 'ready'; data: LearningStatisticsSnapshot } | { state: 'error' });

export function StatisticsPage() {
  const [search, setSearch] = useSearchParams();
  const { key } = useLocation();
  const requested = search.get('range');
  const range = requested && Object.hasOwn(rangeLabels, requested) ? requested as StatisticsRange : '7d';
  return <StatisticsRead key={`${key}:${range}`} range={range}
    onRangeChange={value => setSearch({ range: value }, { replace: true })} />;
}

function StatisticsRead({ range, onRangeChange }: { range: StatisticsRange; onRangeChange: (value: string) => void }) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<ReadResult | null>(null);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  useStudyRefresh(refresh);

  useEffect(() => {
    if (revision === 0) return;
    let active = true;
    const stop = subscribeLearningStatistics(range,
      data => { if (active) setResult({ revision, state: 'ready', data }); },
      () => { if (active) setResult({ revision, state: 'error' }); });
    return () => {
      active = false;
      stop();
    };
  }, [range, revision]);

  const current = result?.revision === revision ? result : null;
  return <div className={styles.page}>
    <header className={styles.header}><h1>学习统计</h1><PageTools /></header>
    <div className={styles.filters}>
      <label>时间范围
        <select value={range} onChange={event => onRangeChange(event.currentTarget.value)}>
          {Object.entries(rangeLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
        </select>
      </label>
      <Button variant="secondary" compact onClick={refresh} disabled={!current}>重新读取</Button>
    </div>
    {!current && <p role="status">正在读取学习统计…</p>}
    {current?.state === 'error' && <InlineMessage tone="error">读取学习统计失败。请重新读取。</InlineMessage>}
    {current?.state === 'ready' && <StatisticsContent data={current.data} />}
  </div>;
}

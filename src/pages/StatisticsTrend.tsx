import { formatCount, formatDuration } from '../components/format';
import type { StudyDate } from '../types';
import styles from './StatisticsPage.module.css';

interface TrendColumn {
  label: string;
  duration?: boolean;
}

interface TrendRow {
  studyDate: StudyDate;
  values: ReadonlyArray<number | null>;
  partial?: readonly boolean[];
}

export function StatisticsTrend({ label, columns, rows, selectedDate }: {
  label: string;
  columns: readonly TrendColumn[];
  rows: readonly TrendRow[];
  selectedDate?: StudyDate | null;
}) {
  const peak = Math.max(1, ...rows.flatMap(row => row.values.map(value => value ?? 0)));
  return <div className={styles.tableScroll} role="region" aria-label={`${label}数据表`} tabIndex={0}>
    <table className={styles.trend} aria-label={label}>
      <thead><tr><th scope="col">学习日</th>{columns.map(column => <th scope="col" key={column.label}>{column.label}</th>)}</tr></thead>
      <tbody>
        {rows.map(row => <tr key={row.studyDate} data-selected={selectedDate === row.studyDate || undefined}
          className={selectedDate === row.studyDate ? styles.trendRowSelected : undefined}>
          <th scope="row"><time dateTime={row.studyDate}>{row.studyDate}</time></th>
          {columns.map((column, index) => {
            const value = row.values[index];
            const label = value === null ? '未知' : column.duration ? formatDuration(value) : formatCount(value);
            return <td key={column.label}>
              <span className={styles.trendValue}>{row.partial?.[index] && value !== null ? `已知 ${label}` : label}</span>
              <span className={styles.trendTrack} aria-hidden="true">
                <span className={styles.trendBar} style={{ width: `${100 * (value ?? 0) / peak}%` }} />
              </span>
            </td>;
          })}
        </tr>)}
      </tbody>
    </table>
  </div>;
}

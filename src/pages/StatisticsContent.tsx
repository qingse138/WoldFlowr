import { useState, type ReactNode } from 'react';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { formatCount, formatDateTime, formatDuration, formatPercent, recallRatingLabel } from '../components/format';
import { ProgressBar } from '../components/ProgressBar';
import { spellingRatingLabels } from '../components/spelling-ui';
import { addStudyDays } from '../lib/study-day';
import type { LearningStatisticsSnapshot as Snapshot } from '../services/learning-statistics';
import type { RecallRating, SpellingRating } from '../types';
import styles from './StatisticsPage.module.css';
import { StatisticsTrend } from './StatisticsTrend';

type Metric = readonly [label: string, value: ReactNode];
const recallRatings = ['Again', 'Hard', 'Good', 'Easy'] as const;
const spellingRatings = ['Again', 'Hard', 'Good'] as const;
const visibleDays = 14;
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });

function Metrics({ values }: { values: readonly Metric[] }) {
  return <dl className={styles.metrics}>
    {values.map(([label, value]) => <div key={label}>
      <dt>{label}</dt><dd>{typeof value === 'number' ? formatCount(value) : value}</dd>
    </div>)}
  </dl>;
}

function BookProgress({ book }: { book: Snapshot['wordbooks'][number] }) {
  const { total, learned, practiced, unlearned, unpracticed, recallMastered, spelling } = book;
  const recallProgress = formatPercent(total ? learned * 100 / total : 0, learned);
  const spellingProgress = formatPercent(total ? practiced * 100 / total : 0, practiced);
  return <article className={`${styles.stack} ${styles.book}`}>
    <h3>{book.name}</h3>
    <p className={styles.muted}>{formatCount(total)} 个当前成员</p>
    {total > 0 && <>
      <p>背诵进度 {recallProgress} · 已学 {formatCount(learned)} · 未学 {formatCount(unlearned)} · 熟练 {formatCount(recallMastered)}</p>
      <ProgressBar value={learned} max={total} label={`${book.name}背诵进度`} />
      <p>拼写进度 {spellingProgress} · 已拼写 {formatCount(practiced)} · 未拼写 {formatCount(unpracticed)}</p>
      <ProgressBar value={practiced} max={total} label={`${book.name}拼写进度`} />
      <p className={styles.muted}>错误 {formatCount(spelling.incorrect)} · 正确 {formatCount(spelling.correct)} · 熟练 {formatCount(spelling.mastered)}</p>
    </>}
    {total === 0 && <p className={styles.muted}>词本暂无单词。</p>}
  </article>;
}

function Forecast({ forecast, readAt }: Pick<Snapshot, 'forecast' | 'readAt'>) {
  const [week, setWeek] = useState(true);
  const { dueNow, overdue, laterToday, days } = forecast;
  return <Card className={styles.stack}>
    <h2 id="stats-forecast" tabIndex={-1}>未来 30 天待复习</h2>
    <p className={styles.muted}>以 {formatDateTime(readAt)} 的当前成员卡片计算。已到期包含逾期，逾期指到期学习日早于今天。今天稍后和未来 30 个学习日按当前排程预测，实际学习会改变结果。</p>
    <div className={styles.columns}>
      <div className={styles.stack}>
        <h3>背诵到期</h3>
        <Metrics values={[[ '已到期', dueNow.recall ], [ '其中逾期', overdue.recall ], [ '今天稍后', laterToday.recall ]]} />
      </div>
      <div className={styles.stack}>
        <h3>拼写到期</h3>
        <Metrics values={[[ '已到期', dueNow.spelling ], [ '其中逾期', overdue.spelling ], [ '今天稍后', laterToday.spelling ]]} />
      </div>
    </div>
    <div className={styles.switches}>
      <button aria-pressed={week} onClick={() => setWeek(true)}>前 7 天</button>
      <button aria-pressed={!week} onClick={() => setWeek(false)}>完整 30 天</button>
    </div>
    <StatisticsTrend label="每日待复习预测" columns={[{ label: '背诵' }, { label: '拼写' }]}
      rows={days.slice(0, week ? 7 : 30).map(day => ({ studyDate: day.studyDate, values: [day.recall, day.spelling] }))} />
  </Card>;
}

function dailyDuration(knownMs: number, count: number, missing: number) {
  return count > 0 && count === missing ? null : knownMs;
}

type ChartDay = { studyDate: string; data?: Snapshot['history']['days'][number] };

function dayValues({ data }: ChartDay) {
  const missing = (data?.recallScoresWithoutDailyTime ?? 0) + (data?.spellingScoresWithoutDailyTime ?? 0);
  const scores = (data?.recall.scoredCount ?? 0) + (data?.spelling.scoredCount ?? 0);
  const duration = dailyDuration((data?.recallActiveMs ?? 0) + (data?.spelling.activeDurationMs ?? 0), scores, missing);
  return {
    values: [data?.recall.newWordCount ?? 0, data?.recall.reviewedWordCount ?? 0, data?.spelling.uniqueWordCount ?? 0, duration],
    time: duration === null ? '未知' : (missing ? '已知 ' : '') + formatDuration(duration),
  };
}

const metrics = ['新学', '复习', '拼写', '时长'];
function ActivityChart({ days }: { days: ChartDay[] }) {
  const [metric, setMetric] = useState(0);
  const [date, setDate] = useState<string>();
  const selected = days.find(day => day.studyDate === date) ?? days[days.length - 1];
  const points = days.map(day => dayValues(day).values[metric]);
  const peak = Math.max(1, ...points.map(value => value ?? 0));
  const { values, time } = dayValues(selected);
  return <section className={styles.stack} aria-label="学习趋势">
    <div className={styles.switches}>{metrics.map((label, i) =>
      <button key={label} onClick={() => setMetric(i)} aria-pressed={i === metric}>{label}</button>)}</div>
    <div className={styles.chart} ref={node => {
      if (node && !date) node.scrollLeft = node.scrollWidth;
    }}>
      {days.map((day, i) => {
        const value = points[i];
        const label = metric === 3 ? dayValues(day).time : `${value} 词`;
        return <button key={day.studyDate} aria-pressed={selected === day}
          aria-label={`${day.studyDate} ${metrics[metric]} ${label}`} onClick={() => setDate(day.studyDate)}>
          <span>{metric === 3 ? label : value}</span>
          <i style={{ height: value ? 90 * value / peak : 2 }} />
          {day.studyDate.slice(5).replace('-', '/')}
        </button>;
      })}
    </div>
    <p aria-live="polite" className={styles.day}>{selected.studyDate}　新学 {values[0]} 词 · 复习 {values[1]} 词 · 拼写 {values[2]} 词 · 时长 {time}</p>
  </section>;
}

function DailyHistory({ history }: Pick<Snapshot, 'history'>) {
  const [offset, setOffset] = useState(0);
  const { days, from, through } = history;
  const pageEnd = addStudyDays(through, -offset);
  const end = pageEnd < from ? from : pageEnd;
  const earliest = addStudyDays(end, 1 - visibleDays);
  const start = earliest < from ? from : earliest;
  const byDate = new Map(days.map(row => [row.studyDate, row]));
  const shown: Array<{ studyDate: string; data: Snapshot['history']['days'][number] | undefined }> = [];
  for (let date = start; date < end; date = addStudyDays(date, 1)) shown.push({ studyDate: date, data: byDate.get(date) });
  shown.push({ studyDate: end, data: byDate.get(end) });
  return <>
    <Card className={styles.stack}>
      <h2>每日学习趋势</h2>
      <ActivityChart days={shown} />
      <div className={styles.pagination}>
        <Button variant="secondary" compact disabled={start === from} onClick={() => setOffset(value => value + visibleDays)}>更早日期</Button>
        <p className={styles.muted}>{start} 至 {end}</p>
        <Button variant="secondary" compact disabled={offset === 0} onClick={() => setOffset(value => Math.max(0, value - visibleDays))}>较新日期</Button>
      </div>
      <nav className={styles.shortcuts} aria-label="跳转到详细统计">
        {[
          ['range', '区间明细'], ['consolidation', '巩固记录'], ['summary', '累计历史'],
          ['books', '词本进度'], ['forecast', '复习预测'],
        ].map(([id, label]) => <button key={id} onClick={() => {
          const target = document.getElementById('stats-' + id);
          target?.focus({ preventScroll: true });
          target?.scrollIntoView({ block: 'start' });
        }}>{label}</button>)}
      </nav>
      <p className={styles.muted}>按每天去重词数展示。复习包含提前复习。</p>
      <StatisticsTrend label="每日学习数量" columns={[{ label: '背诵新学' }, { label: '背诵复习' }, { label: '拼写' }]}
        rows={shown.map(({ studyDate, data }) => ({ studyDate,
          values: [data?.recall.newWordCount ?? 0, data?.recall.reviewedWordCount ?? 0, data?.spelling.uniqueWordCount ?? 0] }))} />
      <p className={styles.muted}>时长列显示当天可确认的前台有效用时，单题最多 60 秒。「未知」表示当天有评分，但缺少可按日归属的时长。</p>
      <StatisticsTrend label="每日有效时长" columns={[{ label: '背诵', duration: true }, { label: '拼写', duration: true }]}
        rows={shown.map(({ studyDate, data }) => ({ studyDate, values: [
          data ? dailyDuration(data.recallActiveMs, data.recall.scoredCount, data.recallScoresWithoutDailyTime) : 0,
          data ? dailyDuration(data.spelling.activeDurationMs, data.spelling.scoredCount, data.spellingScoresWithoutDailyTime) : 0,
        ], partial: [(data?.recallScoresWithoutDailyTime ?? 0) > 0, (data?.spellingScoresWithoutDailyTime ?? 0) > 0] }))} />
    </Card>
    <Card className={styles.stack}>
      <h2 id="stats-consolidation" tabIndex={-1}>今日巩固统计</h2>
      <p className={styles.muted}>{start} 至 {end}。轮次按当天已有评分的轮次计数，跨日续练可出现在多个学习日。</p>
      <div className={styles.tableScroll} role="region" aria-label="今日巩固每日统计数据表" tabIndex={0}>
        <table className={styles.trend} aria-label="今日巩固每日统计">
          <thead><tr><th scope="col">学习日</th><th scope="col">评分</th><th scope="col">词数</th><th scope="col">轮次</th>
            <th scope="col">有效时长</th>{recallRatings.map(rating => <th scope="col" key={rating}>{recallRatingLabel(rating)}</th>)}
          </tr></thead>
          <tbody>{shown.map(({ studyDate, data }) => {
            const day = data?.consolidation;
            return <tr key={studyDate}>
              <th scope="row"><time dateTime={studyDate}>{studyDate}</time></th>
              <td>{formatCount(day?.scoredCount ?? 0)}</td><td>{formatCount(day?.uniqueWordCount ?? 0)}</td>
              <td>{formatCount(day?.roundCount ?? 0)}</td><td>{formatDuration(day?.activeDurationMs ?? 0)}</td>
              {recallRatings.map(rating => <td key={rating}>{formatCount(day?.ratings[rating] ?? 0)}</td>)}
            </tr>;
          })}</tbody>
        </table>
      </div>
    </Card>
  </>;
}

function RecallRatings({ ratings }: { ratings: Record<RecallRating, number> }) {
  return <Metrics values={recallRatings.map(rating => [recallRatingLabel(rating), ratings[rating]])} />;
}

function SpellingRatings({ ratings }: { ratings: Record<SpellingRating, number> }) {
  return <Metrics values={spellingRatings.map(rating => [spellingRatingLabels[rating], ratings[rating]])} />;
}

function dayValuesForRange({ recall, spelling, time }: Snapshot['history']) {
  const missing = time.recallScoresWithoutDailyTime + time.spellingScoresWithoutDailyTime;
  const duration = dailyDuration(time.recallMs + time.spellingMs, recall.scoredCount + spelling.scoredCount, missing);
  return duration === null ? '未知' : (missing ? '已知 ' : '') + formatDuration(duration);
}

export function StatisticsContent({ data }: { data: Snapshot }) {
  const { current, forecast, history, lifetime, readAt, streak, studyDate, wordbooks } = data;
  const { recall, spelling, time } = history;
  return <>
    <section className={styles.overview} aria-label="区间摘要">
      <p className={styles.muted}>{history.from} — {history.through} · 连续学习 {streak.current} 天</p>
      <Metrics values={[[ '新学', `${recall.newWordCount} 词` ], [ '复习', `${recall.reviewedWordCount} 词` ],
        [ '拼写', `${spelling.uniqueWordCount} 词` ], [ '有效时长', dayValuesForRange(history) ]]} />
    </section>
    <DailyHistory key={`${history.range}:${history.through}`} history={history} />
    <Card className={styles.stack}>
      <h2 id="stats-summary" tabIndex={-1}>学习数据总览</h2>
      <p className={styles.muted}>当前学习日 {studyDate}。当前成员按单词去重，累计历史保留已移出的单词和已删除词本的评分。</p>
      <Metrics values={[[ '当前成员', current.total ], [ '连续学习', `${streak.current} 天` ], [ '最长连续', `${streak.longest} 天` ]]}/>
      <p className={styles.muted}>每天至少一次背诵或拼写有效评分计为一个学习日。</p>
    </Card>
    <div className={styles.columns}>
      <Card className={styles.stack}>
        <h2>背诵概况</h2>
        <h3>当前成员</h3>
        <Metrics values={[[ '已学', current.learned ], [ '未学', current.unlearned ], [ '熟练', current.recallMastered ]]} />
        <h3>累计历史</h3>
        <Metrics values={[[ '已学词数', lifetime.recall.uniqueWordCount ], [ '新学词数', lifetime.recall.newWordCount ], [ '评分次数', lifetime.recall.scoredCount ],
          [ '复习次数', lifetime.recall.reviewCount ], [ '其中提前复习次数', lifetime.recall.earlyReviewCount ]]} />
      </Card>
      <Card className={styles.stack}>
        <h2>拼写概况</h2>
        <h3>当前成员</h3>
        <Metrics values={[[ '已拼写', current.practiced ], [ '未拼写', current.unpracticed ], [ '错误', current.spelling.incorrect ],
          [ '正确', current.spelling.correct ], [ '熟练', current.spelling.mastered ]]} />
        <h3>累计历史</h3>
        <Metrics values={[[ '拼写词数', lifetime.spelling.uniqueWordCount ], [ '拼写次数', lifetime.spelling.scoredCount ],
          [ '正确率', lifetime.spelling.accuracy === null ? '暂无数据' : percent.format(lifetime.spelling.accuracy) ]]} />
      </Card>
    </div>
    <Card className={styles.stack}>
      <h2 id="stats-range" tabIndex={-1}>所选范围</h2>
      <p className={styles.muted}>{history.from} 至 {history.through}</p>
      {recall.scoredCount === 0 && spelling.scoredCount === 0 && history.days.every(day => day.consolidation.scoredCount === 0) &&
        <p role="status">所选范围暂无学习记录</p>}
      <div className={styles.columns}>
        <div className={styles.stack}>
          <h3>背诵记录</h3>
          <Metrics values={[[ '评分次数', recall.scoredCount ], [ '去重评分词数', recall.uniqueWordCount ],
            [ '新学词数', recall.newWordCount ], [ '复习词数', recall.reviewedWordCount ], [ '复习次数', recall.reviewCount ],
            [ '其中提前复习词数', recall.earlyReviewedWordCount ], [ '其中提前复习次数', recall.earlyReviewCount ]]} />
          <RecallRatings ratings={recall.ratings} />
        </div>
        <div className={styles.stack}>
          <h3>拼写记录</h3>
          <Metrics values={[[ '拼写次数', spelling.scoredCount ], [ '拼写词数', spelling.uniqueWordCount ], [ '拼对次数', spelling.correctCount ],
            [ '正确率', spelling.accuracy === null ? '暂无数据' : percent.format(spelling.accuracy) ]]} />
          <SpellingRatings ratings={spelling.ratings} />
        </div>
      </div>
      <h3>有效学习时长</h3>
      <Metrics values={[[ '可按日归属合计', formatDuration(time.recallMs + time.spellingMs) ],
        [ '背诵', formatDuration(time.recallMs) ], [ '拼写', formatDuration(time.spellingMs) ]]} />
      <p className={styles.muted}>所选范围内缺少按日时长的评分：背诵 {formatCount(time.recallScoresWithoutDailyTime)} 次，拼写 {formatCount(time.spellingScoresWithoutDailyTime)} 次。</p>
      <p className={styles.muted}>历史会话中已保存但无法按日分配的时长：背诵 {formatDuration(lifetime.unallocatedRecallMs)}，拼写 {formatDuration(lifetime.unallocatedSpellingMs)}。背诵跨日会话与旧版拼写仅有会话累计时长时计入这里。</p>
    </Card>

    <Card className={styles.stack}>
      <h2 id="stats-books" tabIndex={-1}>各词本学习进度</h2>
      {wordbooks.length === 0 && <p className={styles.muted}>暂无单词本。</p>}
      {wordbooks.map(book => <BookProgress key={book.id} book={book} />)}
    </Card>
    <Forecast forecast={forecast} readAt={readAt} />
  </>;
}

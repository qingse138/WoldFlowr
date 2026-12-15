import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { IconButton } from '../components/IconButton';
import { InlineMessage } from '../components/InlineMessage';
import { NavBar } from '../components/NavBar';
import { PageTools } from '../components/PageTools';
import { SegmentedControl } from '../components/SegmentedControl';
import { useStudyRefresh } from '../hooks/useStudyRefresh';
import {
  subscribeLearningStatistics,
  type LearningStatisticsSnapshot,
  type StatisticsRange,
} from '../services/learning-statistics';
import type { StudyDate } from '../types';
import { StatisticsContent } from './StatisticsContent';
import type { ForecastUiState } from './StatisticsSubViews';
import {
  offsetForStudyDate,
  parseRecordsTab,
  parseStatisticsMetric,
  parseStatisticsRange,
  parseStatisticsView,
  parseStudyDateParam,
  RANGE_OPTIONS,
  VIEW_TITLES,
  type RecordsTab,
  type StatisticsMetric,
  type StatisticsView,
} from './statistics-utils';
import styles from './StatisticsPage.module.css';

const WIDE_QUERY = '(min-width: 960px)';

type ReadResult = { revision: number } & (
  | { state: 'ready'; data: LearningStatisticsSnapshot }
  | { state: 'error' }
);

function useWideScreen(): boolean {
  const [wide, setWide] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(WIDE_QUERY).matches
      : false,
  );

  useLayoutEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(WIDE_QUERY);
    setWide(media.matches);
    const onChange = (event: MediaQueryListEvent) => setWide(event.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  return wide;
}

export function StatisticsPage() {
  const [search, setSearch] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const isWide = useWideScreen();

  const range = parseStatisticsRange(search.get('range'));
  const view = parseStatisticsView(search.get('view'));
  const tab = parseRecordsTab(search.get('tab'));
  const metric = parseStatisticsMetric(search.get('metric'));
  const dateParam = parseStudyDateParam(search.get('date'));

  const overviewScrollY = useRef(0);
  const previousNarrowView = useRef<StatisticsView | null>(view);

  useEffect(() => {
    if (isWide) {
      previousNarrowView.current = view;
      return;
    }
    const prev = previousNarrowView.current;
    previousNarrowView.current = view;
    if (prev === null && view !== null) {
      if (typeof window.scrollTo === 'function') window.scrollTo(0, 0);
    } else if (prev !== null && view === null) {
      const targetY = overviewScrollY.current;
      if (typeof window.scrollTo === 'function') {
        window.scrollTo(0, targetY);
        requestAnimationFrame(() => window.scrollTo(0, targetY));
      }
    }
  }, [isWide, view]);

  const buildParams = useCallback(
    (updates: {
      range?: StatisticsRange;
      view?: StatisticsView | null;
      tab?: RecordsTab | null;
      metric?: StatisticsMetric;
      date?: StudyDate | null;
    }) => {
      const next = new URLSearchParams();
      const nextRange = updates.range ?? range;
      const nextView = updates.view !== undefined ? updates.view : view;
      const nextTab = updates.tab !== undefined ? updates.tab : nextView === 'records' ? tab : null;
      const nextMetric = updates.metric ?? metric;
      const nextDate = updates.date !== undefined ? updates.date : dateParam;

      next.set('range', nextRange);
      if (nextView) next.set('view', nextView);
      if (nextView === 'records' && nextTab && nextTab !== 'recall') next.set('tab', nextTab);
      if (nextMetric !== 'new') next.set('metric', nextMetric);
      if (nextDate) next.set('date', nextDate);
      return next;
    },
    [range, view, tab, metric, dateParam],
  );

  const handleRangeChange = useCallback(
    (nextRange: StatisticsRange) => {
      if (nextRange === range) return;
      setSearch(buildParams({ range: nextRange, date: null }), {
        replace: true,
        state: location.state,
      });
    },
    [range, setSearch, buildParams, location.state],
  );

  const handleMetricChange = useCallback(
    (nextMetric: StatisticsMetric) => {
      setSearch(buildParams({ metric: nextMetric }), {
        replace: true,
        state: location.state,
      });
    },
    [setSearch, buildParams, location.state],
  );

  const handleSelectDate = useCallback(
    (nextDate: StudyDate) => {
      setSearch(buildParams({ date: nextDate }), {
        replace: true,
        state: location.state,
      });
    },
    [setSearch, buildParams, location.state],
  );

  const handleTabChange = useCallback(
    (nextTab: RecordsTab) => {
      setSearch(buildParams({ view: 'records', tab: nextTab }), {
        replace: true,
        state: location.state,
      });
    },
    [setSearch, buildParams, location.state],
  );

  const handleOpenView = useCallback(
    (nextView: StatisticsView, options?: { tab?: RecordsTab }) => {
      if (!isWide && view === null) {
        overviewScrollY.current = typeof window !== 'undefined' ? window.scrollY : 0;
      }
      const nextTab = nextView === 'records' ? (options?.tab ?? tab) : null;
      const shouldReplace = isWide && view === nextView;
      setSearch(buildParams({ view: nextView, tab: nextTab }), {
        replace: shouldReplace,
        state: {
          fromStatisticsOverview:
            !isWide && (view === null || location.state?.fromStatisticsOverview === true),
        },
      });
    },
    [isWide, view, tab, setSearch, buildParams, location.state],
  );

  const handleBackToOverview = useCallback(() => {
    if (location.state?.fromStatisticsOverview === true) {
      void navigate(-1);
    } else {
      setSearch(buildParams({ view: null, tab: null }), { replace: true });
    }
  }, [location.state, navigate, setSearch, buildParams]);

  return (
    <StatisticsRead
      key={range}
      range={range}
      view={view}
      tab={tab}
      metric={metric}
      selectedDate={dateParam}
      isWide={isWide}
      onRangeChange={handleRangeChange}
      onMetricChange={handleMetricChange}
      onSelectDate={handleSelectDate}
      onTabChange={handleTabChange}
      onOpenView={handleOpenView}
      onBackToOverview={handleBackToOverview}
    />
  );
}

function StatisticsRead({
  range,
  view,
  tab,
  metric,
  selectedDate,
  isWide,
  onRangeChange,
  onMetricChange,
  onSelectDate,
  onTabChange,
  onOpenView,
  onBackToOverview,
}: {
  range: StatisticsRange;
  view: StatisticsView | null;
  tab: RecordsTab;
  metric: StatisticsMetric;
  selectedDate: StudyDate | null;
  isWide: boolean;
  onRangeChange: (range: StatisticsRange) => void;
  onMetricChange: (metric: StatisticsMetric) => void;
  onSelectDate: (date: StudyDate) => void;
  onTabChange: (tab: RecordsTab) => void;
  onOpenView: (view: StatisticsView, options?: { tab?: RecordsTab }) => void;
  onBackToOverview: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<ReadResult | null>(null);
  const [pageOffset, setPageOffset] = useState<number | null>(null);
  const [showZeroConsolidation, setShowZeroConsolidation] = useState(false);
  const [forecastUi, setForecastUi] = useState<ForecastUiState>({
    horizon: '7d',
    mode: 'all',
    selectedDay: null,
    showTable: false,
  });
  const updateForecastUi = useCallback(
    (patch: Partial<ForecastUiState>) => setForecastUi(prev => ({ ...prev, ...patch })),
    [],
  );
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  useStudyRefresh(refresh);

  useEffect(() => {
    if (revision === 0) return;
    let active = true;
    const stop = subscribeLearningStatistics(
      range,
      data => {
        if (active) setResult({ revision, state: 'ready', data });
      },
      () => {
        if (active) setResult({ revision, state: 'error' });
      },
    );
    return () => {
      active = false;
      stop();
    };
  }, [range, revision]);

  const current = result?.revision === revision ? result : null;
  const resolvedOffset =
    pageOffset !== null
      ? pageOffset
      : current?.state === 'ready'
        ? offsetForStudyDate(current.data.history.from, current.data.history.through, selectedDate)
        : 0;

  const isNarrowSubview = !isWide && view !== null;

  const refreshButton = (
    <IconButton
      icon="refresh"
      aria-label="重新读取"
      onClick={refresh}
      disabled={!current}
    />
  );

  return (
    <div className={styles.shell} data-statistics-range={range}>
      {isNarrowSubview && (
        <NavBar
          title={VIEW_TITLES[view]}
          backLabel="统计总览"
          onBack={onBackToOverview}
          trailing={refreshButton}
        />
      )}
      <div
        className={[
          styles.page,
          isWide ? styles.pageWide : '',
          isNarrowSubview ? styles.pageUnderNav : '',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {!isNarrowSubview && (
          <header className={styles.header}>
            <h1>学习统计</h1>
            <div className={styles.headerActions}>
              {refreshButton}
              <PageTools />
            </div>
          </header>
        )}

        {!isNarrowSubview && (
          <div className={styles.rangeBar}>
            <SegmentedControl
              aria-label="时间范围"
              options={RANGE_OPTIONS}
              value={range}
              onChange={onRangeChange}
            />
          </div>
        )}

        {!current && (
          <p role="status" className={styles.statusMessage}>
            正在读取学习统计…
          </p>
        )}
        {current?.state === 'error' && (
          <InlineMessage tone="error">读取学习统计失败。请重新读取。</InlineMessage>
        )}
        {current?.state === 'ready' && (
          <StatisticsContent
            data={current.data}
            view={view}
            tab={tab}
            metric={metric}
            selectedDate={selectedDate}
            pageOffset={resolvedOffset}
            isWide={isWide}
            hideDetailTitle={isNarrowSubview}
            showZeroConsolidation={showZeroConsolidation}
            onShowZeroConsolidationChange={setShowZeroConsolidation}
            forecastUi={forecastUi}
            onForecastUiChange={updateForecastUi}
            onRangeChange={onRangeChange}
            onMetricChange={onMetricChange}
            onSelectDate={onSelectDate}
            onPageOffsetChange={setPageOffset}
            onTabChange={onTabChange}
            onOpenView={onOpenView}
            onBackToOverview={onBackToOverview}
          />
        )}
      </div>
    </div>
  );
}

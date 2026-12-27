import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { Button } from '../components/Button';
import { IconButton } from '../components/IconButton';
import { InlineMessage } from '../components/InlineMessage';
import { NavBar } from '../components/NavBar';
import { PageTools } from '../components/PageTools';
import { SegmentedControl } from '../components/SegmentedControl';
import { useStudyRefresh } from '../hooks/useStudyRefresh';
import { useSettings } from '../hooks/useSettings';
import { studyDateAt } from '../lib/study-day';
import {
  subscribeLearningStatistics,
  type LearningStatisticsSnapshot,
  type StatisticsRange,
} from '../services/learning-statistics';
import type { StudyDate } from '../types';
import { StatisticsContent } from './StatisticsContent';
import type { TrendPosition } from './StatisticsOverview';
import type { ForecastUiState } from './StatisticsSubViews';
import {
  buildDateWindow,
  offsetForStudyDate,
  parseRecordsTab,
  parseStatisticsMetric,
  parseStatisticsRange,
  parseStatisticsView,
  parseStudyDateParam,
  RANGE_OPTIONS,
  resolveSelectedDate,
  VIEW_TITLES,
  WINDOW_DAYS,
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

interface StatisticsLocationState {
  fromStatisticsOverview?: boolean;
  overviewRange?: StatisticsRange;
  overviewMetric?: StatisticsMetric;
  overviewDate?: StudyDate | null;
}

export function StatisticsPage() {
  const [search, setSearch] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const isWide = useWideScreen();
  const navState = (location.state as StatisticsLocationState | null) ?? null;

  const range = parseStatisticsRange(search.get('range'));
  const view = parseStatisticsView(search.get('view'));
  const tab = parseRecordsTab(search.get('tab'));
  const metric = parseStatisticsMetric(search.get('metric'));
  const rawDateParam = search.get('date');
  const dateParam = parseStudyDateParam(rawDateParam);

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
        const frame = requestAnimationFrame(() => window.scrollTo(0, targetY));
        return () => cancelAnimationFrame(frame);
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

  // Normalize syntactically invalid URL date params (e.g. 2028-02-30) via replace without adding history.
  useEffect(() => {
    if (rawDateParam !== null && dateParam === null) {
      setSearch(buildParams({ date: null }), { replace: true, state: navState });
    }
  }, [rawDateParam, dateParam, setSearch, buildParams, navState]);

  const handleRangeChange = useCallback(
    (nextRange: StatisticsRange) => {
      if (nextRange === range) return;
      setSearch(buildParams({ range: nextRange, date: null }), {
        replace: true,
        state: navState,
      });
    },
    [range, setSearch, buildParams, navState],
  );

  const handleMetricChange = useCallback(
    (nextMetric: StatisticsMetric) => {
      setSearch(buildParams({ metric: nextMetric }), {
        replace: true,
        state: navState,
      });
    },
    [setSearch, buildParams, navState],
  );

  const handleSelectDate = useCallback(
    (nextDate: StudyDate) => {
      setSearch(buildParams({ date: nextDate }), {
        replace: true,
        state: navState,
      });
    },
    [setSearch, buildParams, navState],
  );

  const handleTabChange = useCallback(
    (nextTab: RecordsTab) => {
      setSearch(buildParams({ view: 'records', tab: nextTab }), {
        replace: true,
        state: navState,
      });
    },
    [setSearch, buildParams, navState],
  );

  const handleOpenView = useCallback(
    (nextView: StatisticsView, options?: { tab?: RecordsTab; date?: StudyDate }) => {
      const enteringFromNarrowOverview = !isWide && view === null;
      if (enteringFromNarrowOverview) {
        overviewScrollY.current = typeof window !== 'undefined' ? window.scrollY : 0;
      }
      const nextTab = nextView === 'records' ? (options?.tab ?? tab) : null;
      const nextDate = options?.date !== undefined ? options.date : dateParam;

      // On wide screens (dual-pane), switching right-pane panels replaces history and preserves origin state.
      // On narrow screens, entering from overview pushes a new history entry; switching while already in a subview replaces.
      const shouldReplace = isWide || view !== null;
      const nextState: StatisticsLocationState = enteringFromNarrowOverview
        ? {
            fromStatisticsOverview: true,
            overviewRange: range,
            overviewMetric: metric,
            overviewDate: nextDate,
          }
        : (navState ?? {});

      setSearch(buildParams({ view: nextView, tab: nextTab, date: nextDate }), {
        replace: shouldReplace,
        state: nextState,
      });
    },
    [isWide, view, tab, range, metric, dateParam, navState, setSearch, buildParams],
  );

  const handleBackToOverview = useCallback(() => {
    const canPopToOverview =
      navState?.fromStatisticsOverview === true &&
      navState.overviewRange === range &&
      (navState.overviewMetric ?? 'new') === metric &&
      (navState.overviewDate ?? null) === dateParam;

    if (canPopToOverview) {
      void navigate(-1);
    } else {
      setSearch(buildParams({ view: null, tab: null }), { replace: true, state: null });
    }
  }, [navState, range, metric, dateParam, navigate, setSearch, buildParams]);

  const handleExportRecords = useCallback(() => {
    const preset = range === '7d' || range === '30d' ? range : 'all';
    void navigate(`/export/records?preset=${preset}`);
  }, [navigate, range]);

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
      onExportRecords={handleExportRecords}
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
  onExportRecords,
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
  onOpenView: (view: StatisticsView, options?: { tab?: RecordsTab; date?: StudyDate }) => void;
  onBackToOverview: () => void;
  onExportRecords: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const context = useLocation().key + (isWide ? ':wide' : ':narrow');
  const body = useRef<HTMLDivElement>(null);
  const { settings } = useSettings();
  const boundary = useRef(settings?.dayBoundaryMinutes);
  useLayoutEffect(() => {
    boundary.current = settings?.dayBoundaryMinutes;
  }, [settings?.dayBoundaryMinutes]);
  const reads = useRef({ revision: 0, demand: 0, pending: false });
  const focus = useRef<HTMLElement | null>(null);
  const [layout, setLayout] = useState<{ context: string; height: number } | null>(null);
  // A read error or opening a narrow detail view unmounts the chart.
  const trendPosition = useRef<TrendPosition | null>(null);
  const [result, setResult] = useState<ReadResult | null>(null);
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
  const refresh = useCallback(() => {
    const state = reads.current;
    state.demand++;
    if (state.pending) return;
    state.pending = true;
    const node = body.current;
    if (node) {
      setLayout({ context: node.dataset.context!, height: node.getBoundingClientRect().height });
      const active = document.activeElement;
      focus.current = active instanceof HTMLElement && node.contains(active) ? active : null;
    }
    setRevision(++state.revision);
  }, []);
  useStudyRefresh(refresh);

  useLayoutEffect(() => {
    setLayout(null);
    focus.current = null;
  }, [context]);

  useEffect(() => {
    if (revision === 0) return;
    const state = reads.current;
    const startedAtDemand = state.demand;
    const startedOn = studyDateAt(undefined, boundary.current);
    let active = true;
    function settle(result: ReadResult) {
      if (!active || revision !== state.revision) return;
      // liveQuery covers same-day mutations. An abort may have observed no tables,
      // and advancing the study day does not itself invalidate an IndexedDB read.
      const requestedAgain = state.pending && state.demand > startedAtDemand;
      const today = studyDateAt(undefined, boundary.current);
      const staleDay = result.state === 'ready' && result.data.studyDate !== today &&
        (requestedAgain || startedOn !== today);
      if (staleDay || (requestedAgain && result.state === 'error')) {
        state.pending = true;
        setRevision(++state.revision);
        return;
      }
      state.pending = false;
      setResult(result);
    }
    const stop = subscribeLearningStatistics(
      range,
      data => settle({ revision, state: 'ready', data }),
      () => settle({ revision, state: 'error' }),
    );
    return () => {
      active = false;
      stop();
    };
  }, [range, revision]);

  const current = result?.revision === revision ? result : null;
  useLayoutEffect(() => {
    if (!current) return;
    const target = focus.current;
    focus.current = null;
    if (current.state === 'ready' && target?.isConnected && document.activeElement === document.body) {
      target.focus({ preventScroll: true });
    }
  }, [current]);

  // Keep the previous layout inert while refreshing this exact view. No window scrolling:
  // the user can keep scrolling and the browser clamps naturally if the new content is shorter.
  const sameView = layout?.context === context;
  const data = result?.state === 'ready' && (current || sameView) ? result.data : null;
  const effectiveDate =
    data
      ? resolveSelectedDate(data.history.from, data.history.through, selectedDate)
      : selectedDate;
  const resolvedOffset =
    data && effectiveDate
      ? offsetForStudyDate(
          data.history.from,
          data.history.through,
          effectiveDate,
          WINDOW_DAYS,
        )
      : 0;

  // Normalize out-of-range URL date params (including after cross-day rollover) via replace.
  useEffect(() => {
    if (
      current?.state === 'ready' &&
      selectedDate !== null &&
      effectiveDate !== null &&
      selectedDate !== effectiveDate
    ) {
      onSelectDate(effectiveDate);
    }
  }, [current, selectedDate, effectiveDate, onSelectDate]);

  const handlePageOffsetChange = useCallback(
    (nextOffset: number) => {
      if (current?.state !== 'ready') return;
      const targetWindow = buildDateWindow(current.data.history, nextOffset, WINDOW_DAYS);
      const nextDate =
        effectiveDate && effectiveDate >= targetWindow.start && effectiveDate <= targetWindow.end
          ? effectiveDate
          : targetWindow.end;
      onSelectDate(nextDate);
    },
    [current, effectiveDate, onSelectDate],
  );

  const isNarrowSubview = !isWide && view !== null;

  const refreshButton = (
    <IconButton
      icon="refresh"
      aria-label="重新读取"
      onClick={refresh}
      aria-disabled={!current}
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

        <div ref={body} className={styles.readBody} data-context={context}
          style={!data && sameView ? { minHeight: layout.height } : undefined}>
          {current?.state !== 'ready' && (
            <div className={styles.readFeedback}>
              {!current ? (
                <p role="status" className={styles.statusMessage}>正在读取学习统计…</p>
              ) : (
                <>
                  <InlineMessage tone="error">读取学习统计失败。请重新读取。</InlineMessage>
                  <Button variant="secondary" onClick={refresh}>重试统计读取</Button>
                </>
              )}
            </div>
          )}
          {data && (
            <div className={styles.readContent} inert={!current} aria-hidden={!current}>
              <StatisticsContent
                trendPosition={trendPosition}
                data={data}
                view={view}
                tab={tab}
                metric={metric}
                selectedDate={effectiveDate}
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
                onPageOffsetChange={handlePageOffsetChange}
                onTabChange={onTabChange}
                onOpenView={onOpenView}
                onBackToOverview={onBackToOverview}
                onExportRecords={onExportRecords}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

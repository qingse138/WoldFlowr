import { useState } from 'react';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { SegmentedControl } from '../components/SegmentedControl';
import type { LearningStatisticsSnapshot, StatisticsRange } from '../services/learning-statistics';
import type { StudyDate } from '../types';
import { StatisticsOverview, type StatisticsOverviewProps } from './StatisticsOverview';
import {
  StatisticsBooksView,
  StatisticsForecastView,
  StatisticsHistoryView,
  StatisticsRecordsView,
  type ForecastUiState,
} from './StatisticsSubViews';
import {
  buildDateWindow,
  offsetForStudyDate,
  RANGE_OPTIONS,
  resolveSelectedDate,
  VIEW_TITLES,
  WINDOW_DAYS,
  type RecordsTab,
  type StatisticsMetric,
  type StatisticsView,
} from './statistics-utils';
import styles from './StatisticsPage.module.css';

export interface StatisticsContentProps {
  trendPosition?: StatisticsOverviewProps['trendPosition'];
  data: LearningStatisticsSnapshot;
  view?: StatisticsView | null;
  tab?: RecordsTab;
  metric?: StatisticsMetric;
  selectedDate?: StudyDate | null;
  pageOffset?: number;
  isWide?: boolean;
  hideDetailTitle?: boolean;
  showZeroConsolidation?: boolean;
  onShowZeroConsolidationChange?: (show: boolean) => void;
  forecastUi?: ForecastUiState;
  onForecastUiChange?: (patch: Partial<ForecastUiState>) => void;
  onRangeChange?: (range: StatisticsRange) => void;
  onMetricChange?: (metric: StatisticsMetric) => void;
  onSelectDate?: (date: StudyDate) => void;
  onPageOffsetChange?: (offset: number) => void;
  onOpenView?: (view: StatisticsView, options?: { tab?: RecordsTab; date?: StudyDate }) => void;
  onTabChange?: (tab: RecordsTab) => void;
  onBackToOverview?: () => void;
  onExportRecords?: () => void;
}

export function StatisticsContent({
  data,
  view: controlledView,
  tab: controlledTab,
  metric: controlledMetric,
  selectedDate: controlledDate,
  trendPosition,
  pageOffset: controlledOffset,
  isWide = false,
  hideDetailTitle = false,
  showZeroConsolidation,
  onShowZeroConsolidationChange,
  forecastUi,
  onForecastUiChange,
  onRangeChange,
  onMetricChange,
  onSelectDate,
  onPageOffsetChange,
  onOpenView,
  onTabChange,
  onBackToOverview,
  onExportRecords,
}: StatisticsContentProps) {
  const [localView, setLocalView] = useState<StatisticsView | null>(null);
  const [localTab, setLocalTab] = useState<RecordsTab>('recall');
  const [localMetric, setLocalMetric] = useState<StatisticsMetric>('new');
  const [localDate, setLocalDate] = useState<StudyDate | null>(controlledDate ?? null);

  const view = controlledView !== undefined ? controlledView : localView;
  const tab = controlledTab ?? localTab;
  const metric = controlledMetric ?? localMetric;
  const rawSelectedDate = controlledDate !== undefined ? controlledDate : localDate;
  const selectedDate = resolveSelectedDate(data.history.from, data.history.through, rawSelectedDate);
  const pageOffset =
    controlledOffset ??
    offsetForStudyDate(data.history.from, data.history.through, selectedDate, WINDOW_DAYS);

  const handleMetricChange = onMetricChange ?? setLocalMetric;
  const handleSelectDate = onSelectDate ?? setLocalDate;
  const handlePageOffsetChange =
    onPageOffsetChange ??
    ((nextOffset: number) => {
      const targetWindow = buildDateWindow(data.history, nextOffset, WINDOW_DAYS);
      const nextDate =
        selectedDate >= targetWindow.start && selectedDate <= targetWindow.end
          ? selectedDate
          : targetWindow.end;
      setLocalDate(nextDate);
    });
  const handleTabChange = onTabChange ?? setLocalTab;
  const handleOpenView =
    onOpenView ??
    ((nextView: StatisticsView, options?: { tab?: RecordsTab; date?: StudyDate }) => {
      if (options?.tab) setLocalTab(options.tab);
      if (options?.date) setLocalDate(options.date);
      setLocalView(nextView);
    });
  const handleBack = onBackToOverview ?? (() => setLocalView(null));

  const effectiveView: StatisticsView = view ?? 'records';
  const showOverview = isWide || view === null;
  const showDetail = isWide || view !== null;

  const renderDetail = () => {
    switch (effectiveView) {
      case 'records':
        return (
          <StatisticsRecordsView
            data={data}
            tab={tab}
            onTabChange={handleTabChange}
            pageOffset={pageOffset}
            onPageOffsetChange={handlePageOffsetChange}
            selectedDate={selectedDate}
            hideTitle={hideDetailTitle}
            showZeroConsolidation={showZeroConsolidation}
            onShowZeroConsolidationChange={onShowZeroConsolidationChange}
          />
        );
      case 'books':
        return <StatisticsBooksView data={data} hideTitle={hideDetailTitle} />;
      case 'forecast':
        return (
          <StatisticsForecastView
            data={data}
            hideTitle={hideDetailTitle}
            uiState={forecastUi}
            onUiStateChange={onForecastUiChange}
          />
        );
      case 'history':
        return <StatisticsHistoryView data={data} hideTitle={hideDetailTitle} />;
    }
  };

  return (
    <div className={isWide ? styles.workspaceWide : styles.workspaceNarrow}>
      {showOverview && (
        <StatisticsOverview
          trendPosition={trendPosition}
          data={data}
          metric={metric}
          onMetricChange={handleMetricChange}
          selectedDate={selectedDate}
          onSelectDate={handleSelectDate}
          pageOffset={pageOffset}
          onPageOffsetChange={handlePageOffsetChange}
          activeView={isWide ? effectiveView : view}
          isWide={isWide}
          onOpenView={handleOpenView}
          onExportRecords={onExportRecords}
        />
      )}

      {showDetail && (
        <section className={styles.detailPane} aria-label={VIEW_TITLES[effectiveView]}>
          {!isWide && !onBackToOverview && (
            <div className={styles.standaloneBackRow}>
              <Button variant="plain" compact onClick={handleBack}>
                <Icon name="chevronLeft" size={18} />
                返回统计总览
              </Button>
            </div>
          )}
          {!isWide && effectiveView === 'records' && onRangeChange && (
            <div className={styles.subviewRangeBar}>
              <SegmentedControl
                aria-label="时间范围"
                options={RANGE_OPTIONS}
                value={data.history.range}
                onChange={onRangeChange}
              />
            </div>
          )}
          {renderDetail()}
          {effectiveView === 'history' && data.history.range !== 'all' && onRangeChange && (
            <div className={styles.historySwitchRow}>
              <Button variant="secondary" compact onClick={() => onRangeChange('all')}>
                切换至「全部」查看全库时长
              </Button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

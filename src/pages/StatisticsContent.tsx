import { useState } from 'react';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { SegmentedControl } from '../components/SegmentedControl';
import type { LearningStatisticsSnapshot, StatisticsRange } from '../services/learning-statistics';
import type { StudyDate } from '../types';
import { StatisticsOverview } from './StatisticsOverview';
import {
  StatisticsBooksView,
  StatisticsForecastView,
  StatisticsHistoryView,
  StatisticsRecordsView,
  type ForecastUiState,
} from './StatisticsSubViews';
import {
  offsetForStudyDate,
  RANGE_OPTIONS,
  VIEW_TITLES,
  type RecordsTab,
  type StatisticsMetric,
  type StatisticsView,
} from './statistics-utils';
import styles from './StatisticsPage.module.css';

export interface StatisticsContentProps {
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
  onOpenView?: (view: StatisticsView, options?: { tab?: RecordsTab }) => void;
  onTabChange?: (tab: RecordsTab) => void;
  onBackToOverview?: () => void;
}

export function StatisticsContent({
  data,
  view: controlledView,
  tab: controlledTab,
  metric: controlledMetric,
  selectedDate: controlledDate,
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
}: StatisticsContentProps) {
  const [localView, setLocalView] = useState<StatisticsView | null>(null);
  const [localTab, setLocalTab] = useState<RecordsTab>('recall');
  const [localMetric, setLocalMetric] = useState<StatisticsMetric>('new');
  const [localDate, setLocalDate] = useState<StudyDate | null>(null);
  const [localOffset, setLocalOffset] = useState<number>(() =>
    offsetForStudyDate(data.history.from, data.history.through, controlledDate ?? null),
  );

  const view = controlledView !== undefined ? controlledView : localView;
  const tab = controlledTab ?? localTab;
  const metric = controlledMetric ?? localMetric;
  const selectedDate = controlledDate !== undefined ? controlledDate : localDate;
  const pageOffset = controlledOffset ?? localOffset;

  const handleMetricChange = onMetricChange ?? setLocalMetric;
  const handleSelectDate = onSelectDate ?? setLocalDate;
  const handlePageOffsetChange = onPageOffsetChange ?? setLocalOffset;
  const handleTabChange = onTabChange ?? setLocalTab;
  const handleOpenView =
    onOpenView ??
    ((nextView: StatisticsView, options?: { tab?: RecordsTab }) => {
      if (options?.tab) setLocalTab(options.tab);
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

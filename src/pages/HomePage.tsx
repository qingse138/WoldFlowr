import { useDataGeneration } from '../hooks/useDataGeneration';
import { trackAppWrite } from '../lib/app-writes';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { DictionaryStatusCard } from '../components/DictionaryStatusCard';
import { EmptyState } from '../components/EmptyState';
import {
  bookImportPath,
  bookListPath,
  bookPath,
  describeError,
  formatCount,
  formatDateTime,
  formatPercent,
  studyPath,
} from '../components/format';
import { Icon, type IconName } from '../components/Icon';
import { consolidationFromHome, consolidationPath } from '../components/consolidation-ui';
import { spellingFromHome, spellingPath } from '../components/spelling-ui';
import { InlineMessage } from '../components/InlineMessage';
import { Sheet } from '../components/Sheet';
import { TextField } from '../components/TextField';
import { useToast } from '../components/Toast';
import { WordbookPicker } from '../components/WordbookPicker';
import { useSettings } from '../hooks/useSettings';
import { useWordbooks } from '../hooks/useWordbooks';
import { isBackupReminderDue } from '../services/backup';
import {
  DailyRecallPlanError,
  updateDailyRecallPlan,
} from '../services/daily-recall-plan';
import {
  getHomeLearningData,
  listResumableRecallSessions,
  type HomeLearningData,
  type ResumableRecallSession,
} from '../services/home-learning';
import { RecallError } from '../services/recall-queue';
import { getRecallSession, startRecallSession } from '../services/recall-sessions';
import { createWordbook, WordbookError } from '../services/wordbooks';
import type { StudyDate, WordbookId } from '../types';
import styles from './HomePage.module.css';

type PlanField = 'newWordTarget' | 'reviewTarget';
type HomeQuery = { wordbookId: WordbookId | null; blocked: boolean };
type HomeSnapshot = {
  query: HomeQuery;
  data: HomeLearningData;
  resumable: ResumableRecallSession[];
  resumeError: string | null;
};
type HomeRequest = {
  query: HomeQuery;
  readAgain: boolean;
  promise: Promise<HomeLearningData | null>;
};

const HOME_REFRESH_INTERVAL_MS = 30_000;
const PLAN_DAY_CHANGED_NOTICE = '已进入新的学习日，已刷新今日计划，请确认后再次保存。';

async function withSettingsRetry<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (err: unknown) {
    if (err instanceof RecallError && err.code === 'settings-changed') {
      return operation();
    }
    throw err;
  }
}

export function HomePage() {
  const generation = useDataGeneration();
  const navigate = useNavigate();
  const { settings } = useSettings();
  const { active: currentBook, loading, error: booksError, refresh, selectActive } = useWordbooks();
  const { showToast } = useToast();

  const [snapshot, setSnapshot] = useState<HomeSnapshot | null>(null);
  const [readError, setReadError] = useState<{ query: HomeQuery; message: string } | null>(null);
  const [pendingQuery, setPendingQuery] = useState<HomeQuery | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [switchingBook, setSwitchingBook] = useState(false);
  const switchingBookRef = useRef(false);
  const [startingStudy, setStartingStudy] = useState(false);
  const startingStudyRef = useRef(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);

  const [planDraft, setPlanDraft] = useState<{ field: PlanField; studyDate: StudyDate } | null>(null);
  const [planInput, setPlanInput] = useState('');
  const [planError, setPlanError] = useState<string | null>(null);
  const [planNotice, setPlanNotice] = useState<string | null>(null);
  const [savingPlan, setSavingPlan] = useState(false);
  const savingPlanRef = useRef(false);

  const activeId = currentBook?.id ?? null;
  const retention = settings?.desiredRetention;
  const dayBoundary = settings?.dayBoundaryMinutes;
  const reviewAcross = settings?.reviewAcrossWordbooks;
  const homeQuery = useMemo<HomeQuery>(
    () => ({ wordbookId: activeId, blocked: loading || switchingBook }),
    [activeId, loading, switchingBook, retention, dayBoundary, reviewAcross],
  );
  const queryRef = useRef(homeQuery);
  queryRef.current = homeQuery;
  const requestRef = useRef<HomeRequest | null>(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const fetchHomeData = useCallback((mode: 'refresh' | 'invalidate' = 'refresh') => {
    const query = queryRef.current;
    if (!aliveRef.current || query.blocked || switchingBookRef.current) return Promise.resolve(null);
    if (mode === 'invalidate') {
      setSnapshot(null);
      setReadError(null);
    }
    const pending = requestRef.current;
    if (pending?.query === query) {
      if (mode === 'invalidate') pending.readAgain = true;
      return pending.promise;
    }

    const ownsQuery = (): boolean =>
      aliveRef.current && requestRef.current === request &&
      queryRef.current === query && !switchingBookRef.current;
    setPendingQuery(query);
    const request: HomeRequest = {
      query,
      readAgain: false,
      promise: Promise.resolve().then(async () => {
        try {
          while (ownsQuery()) {
            request.readAgain = false;
            const [home, sessions] = await Promise.allSettled([
              withSettingsRetry(getHomeLearningData),
              listResumableRecallSessions(),
            ]);
            if (!ownsQuery()) return null;
            // Coalesce foreground invalidations into one fresh read after this one finishes.
            if (request.readAgain) continue;

            if (home.status === 'rejected') {
              setSnapshot(null);
              setReadError({ query, message: describeError(home.reason) });
              return null;
            }
            const data = home.value;
            if ((data.wordbook?.id ?? null) !== query.wordbookId) {
              setSnapshot(null);
              await refresh();
              if (request.readAgain) continue;
              return null;
            }
            setReadError(null);
            setSnapshot({
              query,
              data,
              resumable: sessions.status === 'fulfilled' ? sessions.value : [],
              resumeError: sessions.status === 'rejected' ? describeError(sessions.reason) : null,
            });
            return data;
          }
          return null;
        } finally {
          if (requestRef.current === request) {
            requestRef.current = null;
            if (aliveRef.current) setPendingQuery((previous) => previous === query ? null : previous);
          }
        }
      }),
    };
    requestRef.current = request;
    return request.promise;
  }, [refresh]);

  useEffect(() => {
    void fetchHomeData();
  }, [homeQuery, fetchHomeData]);

  useEffect(() => {
    const pollIfVisible = () => {
      if (document.visibilityState === 'visible' && !savingPlanRef.current) {
        void fetchHomeData();
      }
    };
    const refreshOnReturn = () => {
      if (document.visibilityState === 'visible') {
        void fetchHomeData('invalidate');
      }
    };
    const timer = window.setInterval(pollIfVisible, HOME_REFRESH_INTERVAL_MS);
    document.addEventListener('visibilitychange', refreshOnReturn);
    window.addEventListener('pageshow', refreshOnReturn);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshOnReturn);
      window.removeEventListener('pageshow', refreshOnReturn);
    };
  }, [fetchHomeData]);

  const currentSnapshot = snapshot?.query === homeQuery ? snapshot : null;
  const homeData = currentSnapshot?.data ?? null;
  const homeError = readError?.query === homeQuery ? readError.message : null;
  const active = homeData?.wordbook ?? currentBook;
  const homeReady = Boolean(homeData) && pendingQuery !== homeQuery && !homeQuery.blocked;
  const canUseHomeData = () => homeReady && !switchingBookRef.current && requestRef.current?.query !== homeQuery;
  const editingPlanField = planDraft?.field ?? null;

  const handleSelectBook = trackAppWrite(async (bookId: WordbookId) => {
    switchingBookRef.current = true;
    setSwitchingBook(true);
    try {
      const selected = await selectActive(bookId);
      if (aliveRef.current) showToast(`已切换为「${selected.name}」`);
    } finally {
      switchingBookRef.current = false;
      if (aliveRef.current) setSwitchingBook(false);
    }
  });

  const handleCreateFirstBook = trackAppWrite(async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      setCreateError('请输入单词本名称');
      return;
    }
    if (creating || creatingRef.current) {
      return;
    }
    creatingRef.current = true;
    setCreating(true);
    setCreateError(null);
    try {
      const created = await createWordbook(trimmed, generation);
      await refresh();
      if (!aliveRef.current) return;
      setNewName('');
      setCreateOpen(false);
      showToast(`已创建「${created.name}」`);
    } catch (err: unknown) {
      if (aliveRef.current) {
        setCreateError(describeError(err));
      }
    } finally {
      creatingRef.current = false;
      if (aliveRef.current) {
        setCreating(false);
      }
    }
  });

  const openPlanEditor = (field: PlanField) => {
    if (!homeData || !canUseHomeData()) return;
    setPlanDraft({ field, studyDate: homeData.plan.studyDate });
    setPlanInput(String(homeData.plan.targets[field]));
    setPlanError(null);
    setPlanNotice(null);
  };

  const closePlanEditor = () => {
    if (savingPlan) return;
    setPlanDraft(null);
    setPlanError(null);
    setPlanNotice(null);
  };

  const handleSavePlan = trackAppWrite(async (event: FormEvent) => {
    event.preventDefault();
    if (!planDraft || !homeData || !canUseHomeData() || savingPlanRef.current) return;

    if (planDraft.studyDate !== homeData.plan.studyDate) {
      setPlanDraft({ ...planDraft, studyDate: homeData.plan.studyDate });
      setPlanNotice(PLAN_DAY_CHANGED_NOTICE);
      return;
    }

    const trimmed = planInput.trim();
    if (!/^\d+$/.test(trimmed)) {
      setPlanError('请输入大于或等于 0 的整数');
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      setPlanError('请输入大于或等于 0 的整数');
      return;
    }

    savingPlanRef.current = true;
    setSavingPlan(true);
    setPlanError(null);
    setPlanNotice(null);

    try {
      await updateDailyRecallPlan(
        { [planDraft.field]: parsed },
        planDraft.studyDate, generation,
      );
      await fetchHomeData('invalidate');
      if (!aliveRef.current) return;
      const label = planDraft.field === 'newWordTarget' ? '今日新词目标' : '今日复习目标';
      setPlanDraft(null);
      showToast(`已将${label}更新为 ${formatCount(parsed)}`);
    } catch (err: unknown) {
      if (!aliveRef.current) return;
      if (err instanceof DailyRecallPlanError && err.code === 'study-date-changed') {
        const refreshed = await fetchHomeData('invalidate');
        if (aliveRef.current) {
          if (refreshed) setPlanDraft({ ...planDraft, studyDate: refreshed.plan.studyDate });
          setPlanNotice(refreshed ? PLAN_DAY_CHANGED_NOTICE : '学习日已变化，请刷新今日计划后重试。');
        }
      } else {
        setPlanError(describeError(err));
      }
    } finally {
      savingPlanRef.current = false;
      if (aliveRef.current) {
        setSavingPlan(false);
      }
    }
  });

  const progress = homeData?.progress ?? null;
  const plan = homeData?.plan ?? null;
  const available = homeData?.available ?? null;
  const continuation = homeData?.continuation ?? null;
  const action = homeData?.action ?? 'none';

  const progressWidth =
    progress && progress.total > 0 ? Math.min(100, Math.max(0, progress.percent)) : 0;

  let newSubtext = '—';
  if (plan && available) {
    if (continuation && continuation.pending.new > 0) {
      newSubtext = `待继续 ${formatCount(continuation.pending.new)}`;
    } else if (plan.remaining.new === 0 && available.new > 0) {
      newSubtext = `到期巩固 ${formatCount(available.new)}`;
    } else {
      newSubtext = `可学 ${formatCount(available.new)}`;
    }
  }

  let reviewSubtext = '—';
  if (plan && available) {
    if (continuation && continuation.pending.review > 0) {
      reviewSubtext = `待继续 ${formatCount(continuation.pending.review)}`;
    } else if (plan.remaining.review === 0 && available.review > 0) {
      reviewSubtext = `到期巩固 ${formatCount(available.review)}`;
    } else {
      reviewSubtext = `可学 ${formatCount(available.review)}`;
    }
  }

  let statusBanner: string | null = null;
  if (continuation?.state === 'awaiting-continuation') {
    statusBanner = '上次会话还剩最后 1 词待继续巩固';
  } else if (continuation?.state === 'ready') {
    statusBanner = '上次会话未完成，可从断点继续';
  } else if (
    plan &&
    available &&
    ((plan.remaining.new === 0 && available.new > 0) ||
      (plan.remaining.review === 0 && available.review > 0))
  ) {
    statusBanner = '今日目标已满，仍有已学词到期可继续巩固';
  }

  let ctaLabel = !homeData && !homeError ? '正在读取任务…' : '暂无任务';
  if (action === 'continue') {
    ctaLabel = '继续学习';
  } else if (action === 'start') {
    ctaLabel = '开始学习';
  }

  const handleStudyAction = trackAppWrite(async () => {
    const bookId = homeData?.wordbook?.id;
    if (!bookId || !canUseHomeData() || startingStudyRef.current) return;
    startingStudyRef.current = true;
    setStartingStudy(true);
    const ownsAction = () =>
      aliveRef.current && queryRef.current === homeQuery && !switchingBookRef.current;
    try {
      const view = continuation
        ? await withSettingsRetry(() => getRecallSession(continuation.sessionId, generation))
        : await withSettingsRetry(() => startRecallSession(bookId, undefined, generation));
      if (view?.state === 'book-changed' || view?.state === 'book-deleted') {
        throw new RecallError('book-changed');
      }
      if (!ownsAction()) return;
      if (view) {
        void navigate(studyPath(view.session.id));
      } else {
        showToast('当前暂无可学任务');
        void fetchHomeData('invalidate');
      }
    } catch (err: unknown) {
      if (!aliveRef.current) return;
      if ((err instanceof RecallError && err.code === 'book-changed') ||
          (err instanceof WordbookError && err.code === 'wordbook-not-found')) {
        showToast(describeError(err));
        void fetchHomeData('invalidate');
      } else if (ownsAction()) {
        showToast(describeError(err));
      }
    } finally {
      startingStudyRef.current = false;
      if (aliveRef.current) setStartingStudy(false);
    }
  });

  const statisticsEntry = {
    key: 'statistics',
    icon: 'clock' as const,
    title: '学习统计',
    subtitle: '进度、时长与待复习',
    onClick: () => void navigate('/statistics'),
  };
  const quickEntries: ReadonlyArray<{
    key: string;
    icon: IconName;
    title: string;
    subtitle: string;
    requiresHome?: boolean;
    busy?: boolean;
    onClick: () => void;
  }> = active
    ? [
        {
          key: 'search',
          icon: 'search',
          title: '查单词',
          subtitle: '词典查询与笔记',
          onClick: () => void navigate('/search'),
        },
        {
          key: 'books',
          icon: 'book',
          title: '单词本',
          subtitle: '管理与导入词表',
          onClick: () => void navigate('/books'),
        },
        {
          key: 'study',
          requiresHome: true,
          busy: startingStudy,
          icon: 'play',
          title: '背单词',
          subtitle:
            action === 'continue'
              ? '继续未完成会话'
              : action === 'start' && available
                ? `可学 ${formatCount(available.new + available.review)} 词`
                : '查看当前任务',
          onClick: () => void handleStudyAction(),
        },
        {
          key: 'consolidation',
          icon: 'layers',
          title: '今日巩固',
          subtitle: '练习今日已背诵的单词',
          onClick: () => void navigate(consolidationPath, { state: consolidationFromHome }),
        },
        {
          key: 'spelling',
          icon: 'edit',
          title: '单词拼写',
          subtitle: '释义拼写与英文听写',
          onClick: () => void navigate(spellingPath, { state: spellingFromHome }),
        },
        {
          key: 'learned',
          requiresHome: true,
          icon: 'check',
          title: '已学习单词',
          subtitle: progress ? `${formatCount(progress.learned)} 词` : '查看已学',
          onClick: () => void navigate(bookListPath(active.id, 'learned')),
        },
        {
          key: 'unlearned',
          requiresHome: true,
          icon: 'layers',
          title: '未学习单词',
          subtitle: progress ? `${formatCount(progress.unlearned)} 词` : '查看未学',
          onClick: () => void navigate(bookListPath(active.id, 'unlearned')),
        },
        statisticsEntry,
        {
          key: 'settings',
          icon: 'gear',
          title: '设置',
          subtitle: '记忆保持率与主题',
          onClick: () => void navigate('/settings'),
        },
      ]
    : [statisticsEntry];

  const editingCompleted =
    editingPlanField === 'newWordTarget'
      ? (plan?.completed.new ?? 0)
      : (plan?.completed.review ?? 0);
  const displayedPlanNotice = planDraft && plan && planDraft.studyDate !== plan.studyDate
    ? `编辑时的学习日为 ${planDraft.studyDate}。已进入新的学习日，请确认是否将草稿用于新一天。`
    : planNotice;

  return (
    <div className={styles.page}>
      <header className={styles.topBar}>
        {active ? (
          <>
            <span className={styles.topCaption}>当前单词本</span>
            <button
              type="button"
              className={styles.bookSwitcher}
              disabled={switchingBook}
              aria-label={`切换当前单词本：${active.name}`}
              onClick={() => setPickerOpen(true)}
            >
              <span className={styles.bookSwitcherName}>{active.name}</span>
              <Icon name="chevronDown" size={20} className={styles.bookSwitcherIcon} />
            </button>
          </>
        ) : (
          <h1 className={styles.brandTitle}>WordFlow</h1>
        )}
      </header>

      {!active && (
        <button
          type="button"
          className={styles.searchTrigger}
          onClick={() => void navigate('/search')}
        >
          <Icon name="search" size={20} className={styles.searchIcon} />
          <span>查单词</span>
        </button>
      )}

      {Boolean(booksError) && (
        <InlineMessage tone="error">{describeError(booksError)}</InlineMessage>
      )}

      {!loading && active && (
        <Card variant="hero" className={styles.heroCard}>
          <div className={styles.heroTop}>
            <div className={styles.heroTitleGroup}>
              <span className={styles.heroName}>{active.name}</span>
              {settings?.reviewAcrossWordbooks && (
                <span className={styles.scopeBadge}>跨本复习</span>
              )}
            </div>
            <button
              type="button"
              className={styles.wordListBtn}
              disabled={!homeReady}
              onClick={() => {
                if (canUseHomeData()) void navigate(bookPath(active.id));
              }}
            >
              <span>词表</span>
              <Icon name="chevronRight" size={16} />
            </button>
          </div>

          <div className={styles.heroProgressBlock}>
            <div className={styles.heroPercentRow}>
              <span className={styles.heroPercent}>
                {progress ? formatPercent(progress.percent, progress.learned) : '…'}
              </span>
              <span className={styles.heroPercentLabel}>学习进度</span>
            </div>

            {progress && (
              <p className={styles.heroStats}>
                已学习 {formatCount(progress.learned)} / 总数 {formatCount(progress.total)}
                {progress.due > 0 ? ` · 待复习 ${formatCount(progress.due)}` : ''}
              </p>
            )}

            <div
              className={styles.heroProgressTrack}
              role="progressbar"
              aria-label="单词本学习进度"
              aria-valuemin={0}
              aria-valuemax={progress?.total ?? 0}
              aria-valuenow={progress?.learned ?? 0}
            >
              <div
                className={styles.heroProgressFill}
                style={{ width: `${progressWidth}%` }}
              />
            </div>

            {homeError && (
              <>
                <p className={styles.heroError} role="alert">{homeError}</p>
                <button
                  type="button"
                  className={styles.wordListBtn}
                  disabled={pendingQuery === homeQuery}
                  onClick={() => void fetchHomeData()}
                >
                  重新读取
                </button>
              </>
            )}
          </div>

          <div className={styles.planGrid}>
            <button
              type="button"
              className={styles.planTile}
              aria-label="修改今日新词计划"
              disabled={!homeReady}
              onClick={() => openPlanEditor('newWordTarget')}
            >
              <span className={styles.planLabelRow}>
                <span className={styles.planLabel}>今日新词</span>
                <Icon name="edit" size={14} className={styles.planEditIcon} />
              </span>
              <span className={styles.planNumbers}>
                {plan
                  ? `${formatCount(plan.completed.new)} / ${formatCount(plan.targets.newWordTarget)}`
                  : '…'}
              </span>
              <span className={styles.planSub}>{newSubtext}</span>
            </button>

            <button
              type="button"
              className={styles.planTile}
              aria-label="修改今日复习计划"
              disabled={!homeReady}
              onClick={() => openPlanEditor('reviewTarget')}
            >
              <span className={styles.planLabelRow}>
                <span className={styles.planLabel}>今日复习</span>
                <Icon name="edit" size={14} className={styles.planEditIcon} />
              </span>
              <span className={styles.planNumbers}>
                {plan
                  ? `${formatCount(plan.completed.review)} / ${formatCount(plan.targets.reviewTarget)}`
                  : '…'}
              </span>
              <span className={styles.planSub}>{reviewSubtext}</span>
            </button>
          </div>

          {statusBanner && (
            <p className={styles.statusBanner}>{statusBanner}</p>
          )}

          <button
            type="button"
            className={[
              styles.ctaBtn,
              action === 'none' ? styles.ctaBtnDisabled : '',
            ]
              .filter(Boolean)
              .join(' ')}
            disabled={!homeReady || startingStudy || action === 'none'}
            aria-busy={startingStudy || undefined}
            onClick={() => void handleStudyAction()}
          >
            {ctaLabel}
          </button>
        </Card>
      )}

      {currentSnapshot && (currentSnapshot.resumable.length > 0 || currentSnapshot.resumeError) && (
        <Card className={styles.resumeCard}>
          <section aria-labelledby="custom-recall-resume">
            <h2 id="custom-recall-resume" className={styles.resumeTitle}>未完成的自选学习</h2>
            {currentSnapshot.resumeError && (
              <InlineMessage tone="error">
                读取自选学习断点失败。{currentSnapshot.resumeError}
              </InlineMessage>
            )}
            <ul className={styles.resumeList}>
              {currentSnapshot.resumable.map((saved) => {
                const label = saved.source === 'selected' ? '指定词学习' : '提前复习';
                const pending = saved.pending.new + saved.pending.review + saved.pending.earlyReview;
                return (
                  <li key={saved.sessionId} className={styles.resumeRow}>
                    <div className={styles.resumeCopy}>
                      <strong>{label} · {saved.wordbookName}</strong>
                      <span>
                        {formatCount(pending)} 词待继续 · {formatDateTime(saved.updatedAt)}
                        {saved.wordbookId !== active?.id ? ' · 需切回原单词本' : ''}
                      </span>
                    </div>
                    <Button
                      variant="secondary"
                      aria-label={`继续${label} · ${saved.wordbookName}`}
                      disabled={!homeReady}
                      onClick={() => {
                        if (canUseHomeData()) void navigate(studyPath(saved.sessionId));
                      }}
                    >
                      继续
                    </Button>
                  </li>
                );
              })}
            </ul>
          </section>
        </Card>
      )}

      {!loading && active && progress && progress.total === 0 && (
        <Card className={styles.emptyBookGuide}>
          <div className={styles.emptyBookCopy}>
            <p className={styles.emptyBookTitle}>当前单词本还没有单词</p>
            <p className={styles.emptyBookDesc}>导入词表或查词添加后即可开始每日背诵。</p>
          </div>
          <Button
            variant="secondary"
            compact
            disabled={!homeReady}
            onClick={() => {
              if (canUseHomeData()) void navigate(bookImportPath(active.id));
            }}
          >
            导入单词
          </Button>
        </Card>
      )}

      {!loading && (
        <section className={styles.quickGrid} aria-label="快捷入口">
          {quickEntries.map((entry) => (
            <button
              key={entry.key}
              type="button"
              className={styles.quickCard}
              disabled={entry.busy || (entry.requiresHome && !homeReady)}
              aria-busy={entry.busy || undefined}
              onClick={() => {
                if (!entry.requiresHome || canUseHomeData()) entry.onClick();
              }}
            >
              <span className={styles.quickIconWrap}>
                <Icon name={entry.icon} size={20} />
              </span>
              <span className={styles.quickText}>
                <span className={styles.quickTitle}>{entry.title}</span>
                <span className={styles.quickSub}>{entry.subtitle}</span>
              </span>
            </button>
          ))}
        </section>
      )}

      {!loading && !active && (
        <EmptyState
          icon="book"
          title="还没有单词本"
          description="创建你的第一个单词本，即可导入考研词表或在查词时收集单词。"
          actions={
            <Button onClick={() => setCreateOpen(true)}>新建单词本</Button>
          }
        />
      )}

      {settings && isBackupReminderDue(settings) && (
        <InlineMessage tone="info">
          {settings.lastBackupAt === null ? '尚无已确认保存的备份。' : '已超过设定的备份提醒间隔。'}
          {' '}<Link to="/settings">前往设置备份</Link>
        </InlineMessage>
      )}
      <DictionaryStatusCard />

      <WordbookPicker
        open={pickerOpen}
        title="切换当前单词本"
        selectedId={active?.id}
        onSelect={(book) => handleSelectBook(book.id)}
        onClose={() => setPickerOpen(false)}
        footerAction={
          <Button
            variant="secondary"
            fullWidth
            onClick={() => {
              setPickerOpen(false);
              void navigate('/books');
            }}
          >
            管理单词本
          </Button>
        }
      />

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
        <form
          className={styles.createForm}
          onSubmit={(event) => void handleCreateFirstBook(event)}
        >
          <TextField
            label="单词本名称"
            placeholder="例如：考研核心词"
            value={newName}
            onChange={(event) => {
              setNewName(event.target.value);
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

      <Sheet
        open={editingPlanField !== null}
        title={editingPlanField === 'newWordTarget' ? '修改今日新词目标' : '修改今日复习目标'}
        onClose={closePlanEditor}
      >
        <form
          className={styles.createForm}
          onSubmit={(event) => void handleSavePlan(event)}
        >
          {displayedPlanNotice && <InlineMessage tone="warning">{displayedPlanNotice}</InlineMessage>}
          {homeData && (
            <p className={styles.planMeta}>
              当前学习日：{homeData.plan.studyDate} · 今日已完成 {formatCount(editingCompleted)} 词
            </p>
          )}
          <TextField
            label={editingPlanField === 'newWordTarget' ? '今日新词目标' : '今日复习目标'}
            type="number"
            inputMode="numeric"
            min={0}
            step={1}
            value={planInput}
            onChange={(event) => {
              setPlanInput(event.target.value);
              if (planError) setPlanError(null);
            }}
            hint={`修改当天计划不会清除今日已完成记录（已完成 ${formatCount(editingCompleted)}）；计划数小于已完成数时，视为今日该项已完成。`}
            error={planError ?? undefined}
            autoFocus
            disabled={savingPlan}
          />
          <Button type="submit" fullWidth busy={savingPlan} disabled={!planInput.trim() || !homeReady}>
            保存计划
          </Button>
        </form>
      </Sheet>
    </div>
  );
}

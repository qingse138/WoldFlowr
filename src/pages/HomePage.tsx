import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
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
  formatPercent,
  studyPath,
} from '../components/format';
import { Icon, type IconName } from '../components/Icon';
import { InlineMessage } from '../components/InlineMessage';
import { Sheet } from '../components/Sheet';
import { TextField } from '../components/TextField';
import { useToast } from '../components/Toast';
import { WordbookPicker } from '../components/WordbookPicker';
import { useSettings } from '../hooks/useSettings';
import { useWordbooks } from '../hooks/useWordbooks';
import {
  DailyRecallPlanError,
  updateDailyRecallPlan,
} from '../services/daily-recall-plan';
import {
  getHomeLearningData,
  type HomeLearningData,
} from '../services/home-learning';
import { RecallError } from '../services/recall-queue';
import { createWordbook } from '../services/wordbooks';
import styles from './HomePage.module.css';

type PlanField = 'newWordTarget' | 'reviewTarget';

async function loadHomeWithRetry(): Promise<HomeLearningData> {
  try {
    return await getHomeLearningData();
  } catch (err: unknown) {
    if (err instanceof RecallError && err.code === 'settings-changed') {
      return getHomeLearningData();
    }
    throw err;
  }
}

export function HomePage() {
  const navigate = useNavigate();
  const { settings } = useSettings();
  const { books, active, loading, error: booksError, refresh, selectActive } = useWordbooks();
  const { showToast } = useToast();

  const [homeData, setHomeData] = useState<HomeLearningData | null>(null);
  const [homeError, setHomeError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);

  const [editingPlanField, setEditingPlanField] = useState<PlanField | null>(null);
  const [planInput, setPlanInput] = useState('');
  const [planError, setPlanError] = useState<string | null>(null);
  const [planNotice, setPlanNotice] = useState<string | null>(null);
  const [savingPlan, setSavingPlan] = useState(false);
  const savingPlanRef = useRef(false);

  const loadSeqRef = useRef(0);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const fetchHomeData = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      const data = await loadHomeWithRetry();
      if (aliveRef.current && seq === loadSeqRef.current) {
        setHomeData(data);
        setHomeError(null);
      }
      return data;
    } catch (err: unknown) {
      if (aliveRef.current && seq === loadSeqRef.current) {
        setHomeError(describeError(err));
      }
      return null;
    }
  }, []);

  const activeId = active?.id ?? null;
  const retention = settings?.desiredRetention;
  const dayBoundary = settings?.dayBoundaryMinutes;
  const reviewAcross = settings?.reviewAcrossWordbooks;

  useEffect(() => {
    if (!activeId) {
      loadSeqRef.current += 1;
      setHomeData(null);
      setHomeError(null);
      return;
    }
    void fetchHomeData();
  }, [activeId, books, retention, dayBoundary, reviewAcross, fetchHomeData]);

  useEffect(() => {
    if (!activeId) {
      return undefined;
    }
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void fetchHomeData();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [activeId, fetchHomeData]);

  const handleCreateFirstBook = async (event: FormEvent) => {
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
      const created = await createWordbook(trimmed);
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
  };

  const openPlanEditor = (field: PlanField) => {
    if (!homeData) return;
    setEditingPlanField(field);
    setPlanInput(String(homeData.plan.targets[field]));
    setPlanError(null);
    setPlanNotice(null);
  };

  const closePlanEditor = () => {
    if (savingPlan) return;
    setEditingPlanField(null);
    setPlanError(null);
    setPlanNotice(null);
  };

  const handleSavePlan = async (event: FormEvent) => {
    event.preventDefault();
    if (!editingPlanField || !homeData || savingPlan || savingPlanRef.current) return;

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
        { [editingPlanField]: parsed },
        homeData.plan.studyDate,
      );
      await fetchHomeData();
      if (!aliveRef.current) return;
      const label = editingPlanField === 'newWordTarget' ? '今日新词目标' : '今日复习目标';
      setEditingPlanField(null);
      showToast(`已将${label}更新为 ${formatCount(parsed)}`);
    } catch (err: unknown) {
      if (!aliveRef.current) return;
      if (err instanceof DailyRecallPlanError && err.code === 'study-date-changed') {
        await fetchHomeData();
        if (aliveRef.current) {
          setPlanNotice('已进入新的学习日，已刷新今日计划，请确认后再次保存。');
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
  };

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

  let ctaLabel = '暂无任务';
  if (action === 'continue') {
    ctaLabel = '继续学习';
  } else if (action === 'start') {
    ctaLabel = '开始学习';
  }

  const handlePrimaryStudyAction = () => {
    if (action === 'continue' && continuation) {
      void navigate(studyPath(continuation.sessionId));
    } else if (action === 'start') {
      void navigate(studyPath());
    }
  };

  const quickEntries: ReadonlyArray<{
    key: string;
    icon: IconName;
    title: string;
    subtitle: string;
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
          icon: 'play',
          title: '背单词',
          subtitle:
            action === 'continue'
              ? '继续未完成会话'
              : action === 'start' && available
                ? `可学 ${formatCount(available.new + available.review)} 词`
                : '查看当前任务',
          onClick: () => {
            if (action === 'continue' && continuation) {
              void navigate(studyPath(continuation.sessionId));
            } else {
              void navigate(studyPath());
            }
          },
        },
        {
          key: 'learned',
          icon: 'check',
          title: '已学习单词',
          subtitle: progress ? `${formatCount(progress.learned)} 词` : '查看已学',
          onClick: () => void navigate(bookListPath(active.id, 'learned')),
        },
        {
          key: 'unlearned',
          icon: 'layers',
          title: '未学习单词',
          subtitle: progress ? `${formatCount(progress.unlearned)} 词` : '查看未学',
          onClick: () => void navigate(bookListPath(active.id, 'unlearned')),
        },
        {
          key: 'settings',
          icon: 'gear',
          title: '设置',
          subtitle: '记忆保持率与主题',
          onClick: () => void navigate('/settings'),
        },
      ]
    : [];

  const editingCompleted =
    editingPlanField === 'newWordTarget'
      ? (plan?.completed.new ?? 0)
      : (plan?.completed.review ?? 0);

  return (
    <div className={styles.page}>
      <header className={styles.topBar}>
        {active ? (
          <>
            <span className={styles.topCaption}>当前单词本</span>
            <button
              type="button"
              className={styles.bookSwitcher}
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
              onClick={() => void navigate(bookPath(active.id))}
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

            {homeError && <p className={styles.heroError}>{homeError}</p>}
          </div>

          <div className={styles.planGrid}>
            <button
              type="button"
              className={styles.planTile}
              aria-label="修改今日新词计划"
              disabled={!homeData}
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
              disabled={!homeData}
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
            disabled={!homeData || action === 'none'}
            onClick={handlePrimaryStudyAction}
          >
            {ctaLabel}
          </button>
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
            onClick={() => void navigate(bookImportPath(active.id))}
          >
            导入单词
          </Button>
        </Card>
      )}

      {!loading && active && (
        <section className={styles.quickGrid} aria-label="快捷入口">
          {quickEntries.map((entry) => (
            <button
              key={entry.key}
              type="button"
              className={styles.quickCard}
              onClick={entry.onClick}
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

      <DictionaryStatusCard />

      <WordbookPicker
        open={pickerOpen}
        title="切换当前单词本"
        selectedId={active?.id}
        onSelect={async (book) => {
          await selectActive(book.id);
          showToast(`已切换为「${book.name}」`);
        }}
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
          {planNotice && <InlineMessage tone="warning">{planNotice}</InlineMessage>}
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
          <Button type="submit" fullWidth busy={savingPlan} disabled={!planInput.trim()}>
            保存计划
          </Button>
        </form>
      </Sheet>
    </div>
  );
}

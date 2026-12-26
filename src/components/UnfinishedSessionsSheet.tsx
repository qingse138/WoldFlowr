import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { useDataGeneration } from '../hooks/useDataGeneration';
import {
  DataGenerationError,
  type DataGeneration,
} from '../services/data-generation';
import {
  listUnfinishedConsolidationSessions,
  listUnfinishedSpellingSessions,
  type AbandonSessionResult,
  type SessionAbandonKind,
  type UnfinishedConsolidationSessionItem,
  type UnfinishedSpellingSessionItem,
} from '../services/session-abandon';
import type { WordbookId } from '../types';
import { AbandonSessionSheet, type AbandonSessionTarget } from './AbandonSessionSheet';
import { Button } from './Button';
import {
  orderLabels as consolidationOrderLabels,
  selectionLabels as consolidationSelectionLabels,
} from './consolidation-ui';
import { describeError, formatCount, formatDateTime, formatDuration } from './format';
import { InlineMessage } from './InlineMessage';
import { Sheet } from './Sheet';
import { Spinner } from './Spinner';
import {
  promptLabels as spellingPromptLabels,
  selectionLabels as spellingSelectionLabels,
} from './spelling-ui';
import { Tag } from './Tag';
import styles from './UnfinishedSessionsSheet.module.css';

const BATCH_SIZE = 20;

export interface UnfinishedSessionsSheetProps {
  open: boolean;
  kind: SessionAbandonKind;
  expectedGeneration?: DataGeneration;
  /** Invoked when user clicks "继续练习" on a directly resumable spelling item. */
  onResumeSpelling?: (item: UnfinishedSpellingSessionItem) => Promise<void> | void;
  /** Invoked when user clicks "继续练习" on a directly resumable consolidation item. */
  onResumeConsolidation?: (item: UnfinishedConsolidationSessionItem) => Promise<void> | void;
  /** Invoked when user explicitly chooses to switch active wordbook to an existing non-active book. */
  onSwitchWordbook?: (wordbookId: WordbookId) => Promise<void>;
  /** Invoked after a session is abandoned or changed so the parent page can refresh its own view. */
  onChanged?: () => Promise<void> | void;
  /** Invoked if generation-changed is detected. */
  onGenerationChanged?: (mode: 'pre-commit' | 'post-commit') => void;
  onClose: () => void;
}

type ListState =
  | { kind: 'loading' }
  | {
      kind: 'ready';
      spellingItems: UnfinishedSpellingSessionItem[];
      consolidationItems: UnfinishedConsolidationSessionItem[];
    }
  | { kind: 'generation-changed'; message: string; postCommit?: boolean }
  | { kind: 'generation-unavailable'; message: string }
  | { kind: 'error'; message: string };

function reopenAppHome() {
  window.history.replaceState(null, '', '#/');
  window.location.reload();
}

function spellingStatusTag(item: UnfinishedSpellingSessionItem) {
  switch (item.availabilityState) {
    case 'ready':
      return <Tag tone="primary">可继续</Tag>;
    case 'quota-reached':
      return <Tag tone="warning">今日额度已用完</Tag>;
    case 'no-pending-words':
      return <Tag tone="warning">无可继续单词</Tag>;
    case 'book-changed':
      return <Tag>需切换词本</Tag>;
    case 'book-deleted':
      return <Tag tone="warning">原词本已删除</Tag>;
  }
}

function consolidationStatusTag(item: UnfinishedConsolidationSessionItem) {
  switch (item.availabilityState) {
    case 'ready':
      return <Tag tone="primary">可继续</Tag>;
    case 'awaiting-continuation':
      return <Tag tone="warning">待确认继续</Tag>;
    case 'no-pending-words':
      return <Tag tone="warning">无有效待办</Tag>;
    case 'book-changed':
      return <Tag>需切换词本</Tag>;
    case 'book-deleted':
      return <Tag tone="warning">原词本已删除</Tag>;
  }
}

function spellingStatusNote(item: UnfinishedSpellingSessionItem): string | null {
  switch (item.availabilityState) {
    case 'book-deleted':
      return '原单词本已删除，无法继续原轮次，可安全放弃残留断点（已提交评分将保留）。';
    case 'book-changed':
      return `需先切换至「${item.wordbookName ?? ''}」后再继续此轮练习。`;
    case 'quota-reached':
      return '今日拼写额度已用完，需调整每日目标或等待新学习日再继续，也可放弃此轮。';
    case 'no-pending-words':
      return '持久轮次仍处于未完成状态，但剩余队列当前没有可立即作答的单词（可能已移出词本或已计入今日完成）。';
    case 'ready':
      return null;
  }
}

function consolidationStatusNote(item: UnfinishedConsolidationSessionItem): string | null {
  switch (item.availabilityState) {
    case 'book-deleted':
      return '原单词本已删除，无法继续原轮次，可安全放弃残留断点（已提交评分将保留）。';
    case 'book-changed':
      return `需先切换至「${item.wordbookName ?? ''}」后再继续此轮练习。`;
    case 'awaiting-continuation':
      return '仅剩最后 1 个重复待办单词，继续后需在练习页确认继续巩固。';
    case 'no-pending-words':
      return '持久轮次仍处于未完成状态，但当前已无有效待办单词（可能成员已移出或背诵状态已重置）。';
    case 'ready':
      return null;
  }
}

export function UnfinishedSessionsSheet({
  open,
  kind,
  expectedGeneration,
  onResumeSpelling,
  onResumeConsolidation,
  onSwitchWordbook,
  onChanged,
  onGenerationChanged,
  onClose,
}: UnfinishedSessionsSheetProps) {
  const contextGeneration = useDataGeneration();
  const closeRef = useRef<HTMLButtonElement>(null);

  const [state, setState] = useState<ListState>({ kind: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [visibleCount, setVisibleCount] = useState(BATCH_SIZE);
  const [actionNotice, setActionNotice] = useState<{ tone: 'info' | 'warning' | 'error'; text: string } | null>(null);
  const [busySessionId, setBusySessionId] = useState<string | null>(null);
  const [switchingBookId, setSwitchingBookId] = useState<WordbookId | null>(null);
  const [abandonTarget, setAbandonTarget] = useState<AbandonSessionTarget | null>(null);

  const aliveRef = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;
  const abandonTargetRef = useRef<AbandonSessionTarget | null>(null);
  const openGenerationRef = useRef<DataGeneration>(expectedGeneration ?? contextGeneration);
  const sessionSeqRef = useRef(0);
  const fetchSeqRef = useRef(0);
  const inFlightRef = useRef(false);
  const foregroundPendingRef = useRef(false);
  const pendingRefreshRef = useRef(false);
  const pendingPostActionRefreshRef = useRef(false);
  const refreshDemandSeqRef = useRef(0);
  const attemptedDemandSeqRef = useRef(0);
  const coveredDemandSeqRef = useRef(0);
  const actionBusyRef = useRef(false);
  const listVerifiedRef = useRef(false);
  const terminalRestoredRef = useRef<'pre-commit' | 'post-commit' | null>(null);

  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const onGenerationChangedRef = useRef(onGenerationChanged);
  onGenerationChangedRef.current = onGenerationChanged;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      sessionSeqRef.current += 1;
      fetchSeqRef.current += 1;
      inFlightRef.current = false;
      foregroundPendingRef.current = false;
      pendingRefreshRef.current = false;
      pendingPostActionRefreshRef.current = false;
      refreshDemandSeqRef.current = 0;
      attemptedDemandSeqRef.current = 0;
      coveredDemandSeqRef.current = 0;
      actionBusyRef.current = false;
      abandonTargetRef.current = null;
      listVerifiedRef.current = false;
    };
  }, []);

  const enterRestoredTerminal = useCallback((mode: 'pre-commit' | 'post-commit', message?: string) => {
    if (terminalRestoredRef.current === 'post-commit') return;
    terminalRestoredRef.current = mode;
    fetchSeqRef.current += 1;
    inFlightRef.current = false;
    foregroundPendingRef.current = false;
    pendingRefreshRef.current = false;
    pendingPostActionRefreshRef.current = false;
    coveredDemandSeqRef.current = refreshDemandSeqRef.current;
    attemptedDemandSeqRef.current = refreshDemandSeqRef.current;
    listVerifiedRef.current = false;
    setRefreshing(false);
    setActionNotice(null);
    setState({
      kind: 'generation-changed',
      postCommit: mode === 'post-commit',
      message:
        mode === 'post-commit'
          ? '数据已恢复，刚才提交的放弃操作可能已被恢复覆盖，请重新打开页面核对当前状态。'
          : message ?? new DataGenerationError('generation-changed').message,
    });
    onGenerationChangedRef.current?.(mode);
  }, []);

  const loadSessions = useCallback(
    async (options: { silent?: boolean; throwOnError?: boolean } = {}) => {
      if (terminalRestoredRef.current !== null) return;
      const openSessionSeq = sessionSeqRef.current;
      const boundGeneration = openGenerationRef.current;

      if (inFlightRef.current && options.silent && !options.throwOnError) {
        pendingRefreshRef.current = true;
        foregroundPendingRef.current = false;
        return;
      }

      const myFetchSeq = ++fetchSeqRef.current;
      const myTargetDemandSeq = refreshDemandSeqRef.current;
      attemptedDemandSeqRef.current = Math.max(attemptedDemandSeqRef.current, myTargetDemandSeq);
      inFlightRef.current = true;
      foregroundPendingRef.current = false;
      pendingRefreshRef.current = false;
      let succeeded = false;

      if (options.silent) {
        setRefreshing(true);
      } else {
        listVerifiedRef.current = false;
        setState({ kind: 'loading' });
      }

      try {
        if (kind === 'spelling') {
          const list = await listUnfinishedSpellingSessions(boundGeneration);
          if (
            !aliveRef.current ||
            openSessionSeq !== sessionSeqRef.current ||
            myFetchSeq !== fetchSeqRef.current ||
            terminalRestoredRef.current !== null
          ) {
            return;
          }
          succeeded = true;
          coveredDemandSeqRef.current = Math.max(coveredDemandSeqRef.current, myTargetDemandSeq);
          listVerifiedRef.current = true;
          setState({
            kind: 'ready',
            spellingItems: list.sessions,
            consolidationItems: [],
          });
        } else {
          const list = await listUnfinishedConsolidationSessions(boundGeneration);
          if (
            !aliveRef.current ||
            openSessionSeq !== sessionSeqRef.current ||
            myFetchSeq !== fetchSeqRef.current ||
            terminalRestoredRef.current !== null
          ) {
            return;
          }
          succeeded = true;
          coveredDemandSeqRef.current = Math.max(coveredDemandSeqRef.current, myTargetDemandSeq);
          listVerifiedRef.current = true;
          setState({
            kind: 'ready',
            spellingItems: [],
            consolidationItems: list.sessions,
          });
        }
      } catch (err: unknown) {
        if (
          !aliveRef.current ||
          openSessionSeq !== sessionSeqRef.current ||
          myFetchSeq !== fetchSeqRef.current ||
          terminalRestoredRef.current !== null
        ) {
          if (options.throwOnError) throw err;
          return;
        }
        listVerifiedRef.current = false;
        if (err instanceof DataGenerationError && err.code === 'generation-changed') {
          if (!options.throwOnError) {
            enterRestoredTerminal('pre-commit', err.message);
          }
        } else if (err instanceof DataGenerationError && err.code === 'generation-unavailable') {
          setState({ kind: 'generation-unavailable', message: err.message });
        } else {
          setState({ kind: 'error', message: describeError(err) });
        }
        if (options.throwOnError) {
          throw err;
        }
      } finally {
        if (
          openSessionSeq === sessionSeqRef.current &&
          myFetchSeq === fetchSeqRef.current
        ) {
          const hasNewerDemand = succeeded
            ? refreshDemandSeqRef.current > coveredDemandSeqRef.current
            : refreshDemandSeqRef.current > myTargetDemandSeq;
          if (
            (pendingRefreshRef.current || hasNewerDemand) &&
            aliveRef.current &&
            openRef.current &&
            terminalRestoredRef.current === null &&
            abandonTargetRef.current === null &&
            !actionBusyRef.current
          ) {
            pendingRefreshRef.current = false;
            inFlightRef.current = false;
            void loadSessions({ silent: true });
          } else {
            inFlightRef.current = false;
            if (aliveRef.current && !foregroundPendingRef.current) {
              setRefreshing(false);
            }
          }
        }
      }
    },
    [kind, enterRestoredTerminal],
  );

  // Open / close lifecycle (strictly read-only!)
  useEffect(() => {
    sessionSeqRef.current += 1;
    fetchSeqRef.current += 1;
    inFlightRef.current = false;
    foregroundPendingRef.current = false;
    pendingRefreshRef.current = false;
    pendingPostActionRefreshRef.current = false;
    refreshDemandSeqRef.current = 0;
    attemptedDemandSeqRef.current = 0;
    coveredDemandSeqRef.current = 0;
    actionBusyRef.current = false;
    abandonTargetRef.current = null;
    listVerifiedRef.current = false;
    terminalRestoredRef.current = null;
    setRefreshing(false);
    setVisibleCount(BATCH_SIZE);
    setActionNotice(null);
    setBusySessionId(null);
    setSwitchingBookId(null);
    setAbandonTarget(null);

    if (!open) {
      setState({ kind: 'loading' });
      return;
    }

    openGenerationRef.current = expectedGeneration ?? contextGeneration;
    void loadSessions({ silent: false });
    // Bind generation at open time; never silently replace with newer context generation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, kind]);

  // Bounded foreground refresh while open.
  // Records every valid foreground demand monotonically (even while nested AbandonSessionSheet
  // is open or an action/read is in flight) and establishes synchronous refresh protection
  // BEFORE queueMicrotask or any await so same-event-loop races cannot dispatch stale actions.
  useEffect(() => {
    if (!open) return;
    let sameTickScheduled = false;
    let cancelled = false;

    const onForeground = () => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      if (!aliveRef.current || !openRef.current) return;
      if (terminalRestoredRef.current !== null) return;

      // Record this valid foreground demand before deferring or scheduling so it is
      // never silently dropped while AbandonSessionSheet is open or a read/write is in flight.
      refreshDemandSeqRef.current += 1;

      if (abandonTargetRef.current !== null) {
        return;
      }

      // Never cancel an already-initiated legitimate write; queue a bounded read-only
      // refresh once the active write settles.
      if (actionBusyRef.current) {
        pendingPostActionRefreshRef.current = true;
        return;
      }

      if (inFlightRef.current) {
        pendingRefreshRef.current = true;
        return;
      }

      foregroundPendingRef.current = true;
      setRefreshing(true);

      if (sameTickScheduled) return;
      sameTickScheduled = true;
      const scheduledSessionSeq = sessionSeqRef.current;

      queueMicrotask(() => {
        sameTickScheduled = false;
        if (
          cancelled ||
          !aliveRef.current ||
          !openRef.current ||
          scheduledSessionSeq !== sessionSeqRef.current ||
          terminalRestoredRef.current !== null
        ) {
          if (!cancelled && scheduledSessionSeq === sessionSeqRef.current) {
            foregroundPendingRef.current = false;
            if (aliveRef.current && !inFlightRef.current) {
              setRefreshing(false);
            }
          }
          return;
        }
        if (actionBusyRef.current) {
          foregroundPendingRef.current = false;
          pendingPostActionRefreshRef.current = true;
          if (aliveRef.current && !inFlightRef.current) {
            setRefreshing(false);
          }
          return;
        }
        if (abandonTargetRef.current !== null) {
          // refreshDemandSeqRef was already incremented above; defer until confirm closes.
          foregroundPendingRef.current = false;
          if (aliveRef.current && !inFlightRef.current) {
            setRefreshing(false);
          }
          return;
        }
        void loadSessions({ silent: true });
      });
    };

    window.addEventListener('focus', onForeground);
    window.addEventListener('pageshow', onForeground);
    document.addEventListener('visibilitychange', onForeground);
    return () => {
      cancelled = true;
      if (sameTickScheduled) {
        sameTickScheduled = false;
        foregroundPendingRef.current = false;
      }
      window.removeEventListener('focus', onForeground);
      window.removeEventListener('pageshow', onForeground);
      document.removeEventListener('visibilitychange', onForeground);
    };
  }, [open, loadSessions]);

  const hasPendingDeferredRefresh = () =>
    pendingRefreshRef.current ||
    (refreshDemandSeqRef.current > coveredDemandSeqRef.current &&
      (listVerifiedRef.current ||
        refreshDemandSeqRef.current > attemptedDemandSeqRef.current));

  const canInitiateRowAction = () =>
    aliveRef.current &&
    openRef.current &&
    !actionBusyRef.current &&
    !inFlightRef.current &&
    !foregroundPendingRef.current &&
    refreshDemandSeqRef.current <= coveredDemandSeqRef.current &&
    !pendingRefreshRef.current &&
    terminalRestoredRef.current === null &&
    abandonTargetRef.current === null &&
    listVerifiedRef.current;

  const handleOpenAbandon = (
    nextTarget: AbandonSessionTarget,
    event?: MouseEvent<HTMLButtonElement>,
  ) => {
    if (!canInitiateRowAction()) return;
    event?.currentTarget.focus({ preventScroll: true });
    abandonTargetRef.current = nextTarget;
    setAbandonTarget(nextTarget);
  };

  const handleCloseAbandon = () => {
    abandonTargetRef.current = null;
    setAbandonTarget(null);
    if (
      !aliveRef.current ||
      !openRef.current ||
      terminalRestoredRef.current !== null
    ) {
      return;
    }
    if (!hasPendingDeferredRefresh()) {
      return;
    }
    if (actionBusyRef.current) {
      pendingPostActionRefreshRef.current = true;
      return;
    }
    if (inFlightRef.current) {
      // In-flight loadSessions's finally checks pendingRefreshRef || hasNewerDemand,
      // preserving deferred refreshes without forcing a duplicate fetch when already covered.
      return;
    }
    pendingRefreshRef.current = false;
    // Synchronously starts silent reload (sets inFlightRef & refreshing before first await),
    // blocking same-tick stale clicks immediately on confirm close.
    void loadSessions({ silent: true });
  };

  const handleManualRefresh = () => {
    if (
      !aliveRef.current ||
      !openRef.current ||
      actionBusyRef.current ||
      inFlightRef.current ||
      foregroundPendingRef.current ||
      terminalRestoredRef.current !== null ||
      abandonTargetRef.current !== null
    ) {
      return;
    }
    void loadSessions({ silent: true });
  };

  const handleSwitchWordbook = async (wordbookId: WordbookId, wordbookName: string) => {
    if (!onSwitchWordbook || !canInitiateRowAction()) return;
    const openSessionSeq = sessionSeqRef.current;
    actionBusyRef.current = true;
    setSwitchingBookId(wordbookId);
    setActionNotice(null);
    try {
      await onSwitchWordbook(wordbookId);
      if (!aliveRef.current || openSessionSeq !== sessionSeqRef.current) return;
      // Re-read real persisted state before letting user decide to continue.
      pendingPostActionRefreshRef.current = false;
      await loadSessions({ silent: true });
      if (!aliveRef.current || openSessionSeq !== sessionSeqRef.current) return;
      if (listVerifiedRef.current) {
        setActionNotice({
          tone: 'info',
          text: `已切换当前词本为「${wordbookName}」，并已重新核对未完成轮次状态。`,
        });
      }
    } catch (err: unknown) {
      if (!aliveRef.current || openSessionSeq !== sessionSeqRef.current) return;
      if (err instanceof DataGenerationError && err.code === 'generation-changed') {
        enterRestoredTerminal('pre-commit', err.message);
        return;
      }
      setActionNotice({
        tone: 'error',
        text: `切换词本失败：${describeError(err)}`,
      });
      pendingPostActionRefreshRef.current = false;
      void loadSessions({ silent: true });
    } finally {
      if (openSessionSeq === sessionSeqRef.current) {
        actionBusyRef.current = false;
        if (aliveRef.current) setSwitchingBookId(null);
        if (
          (pendingPostActionRefreshRef.current || hasPendingDeferredRefresh()) &&
          !inFlightRef.current &&
          aliveRef.current &&
          openRef.current &&
          terminalRestoredRef.current === null &&
          abandonTargetRef.current === null
        ) {
          pendingPostActionRefreshRef.current = false;
          pendingRefreshRef.current = false;
          void loadSessions({ silent: true });
        }
      }
    }
  };

  const handleResumeSpelling = async (item: UnfinishedSpellingSessionItem) => {
    if (
      !onResumeSpelling ||
      !item.canResumeDirectly ||
      item.availabilityState !== 'ready' ||
      !canInitiateRowAction()
    ) {
      return;
    }
    const openSessionSeq = sessionSeqRef.current;
    actionBusyRef.current = true;
    setBusySessionId(item.sessionId);
    setActionNotice(null);
    try {
      await onResumeSpelling(item);
    } catch (err: unknown) {
      if (!aliveRef.current || openSessionSeq !== sessionSeqRef.current) return;
      if (err instanceof DataGenerationError && err.code === 'generation-changed') {
        enterRestoredTerminal('pre-commit', err.message);
        return;
      }
      setActionNotice({
        tone: 'warning',
        text: describeError(err),
      });
      pendingPostActionRefreshRef.current = false;
      void loadSessions({ silent: true });
    } finally {
      if (openSessionSeq === sessionSeqRef.current) {
        actionBusyRef.current = false;
        if (aliveRef.current) setBusySessionId(null);
        if (
          (pendingPostActionRefreshRef.current || hasPendingDeferredRefresh()) &&
          !inFlightRef.current &&
          aliveRef.current &&
          openRef.current &&
          terminalRestoredRef.current === null &&
          abandonTargetRef.current === null
        ) {
          pendingPostActionRefreshRef.current = false;
          pendingRefreshRef.current = false;
          void loadSessions({ silent: true });
        }
      }
    }
  };

  const handleResumeConsolidation = async (item: UnfinishedConsolidationSessionItem) => {
    if (
      !onResumeConsolidation ||
      !item.canResumeDirectly ||
      (item.availabilityState !== 'ready' && item.availabilityState !== 'awaiting-continuation') ||
      !canInitiateRowAction()
    ) {
      return;
    }
    const openSessionSeq = sessionSeqRef.current;
    actionBusyRef.current = true;
    setBusySessionId(item.sessionId);
    setActionNotice(null);
    try {
      await onResumeConsolidation(item);
    } catch (err: unknown) {
      if (!aliveRef.current || openSessionSeq !== sessionSeqRef.current) return;
      if (err instanceof DataGenerationError && err.code === 'generation-changed') {
        enterRestoredTerminal('pre-commit', err.message);
        return;
      }
      setActionNotice({
        tone: 'warning',
        text: describeError(err),
      });
      pendingPostActionRefreshRef.current = false;
      void loadSessions({ silent: true });
    } finally {
      if (openSessionSeq === sessionSeqRef.current) {
        actionBusyRef.current = false;
        if (aliveRef.current) setBusySessionId(null);
        if (
          (pendingPostActionRefreshRef.current || hasPendingDeferredRefresh()) &&
          !inFlightRef.current &&
          aliveRef.current &&
          openRef.current &&
          terminalRestoredRef.current === null &&
          abandonTargetRef.current === null
        ) {
          pendingPostActionRefreshRef.current = false;
          pendingRefreshRef.current = false;
          void loadSessions({ silent: true });
        }
      }
    }
  };

  const handleAfterAbandon = async (_result: AbandonSessionResult) => {
    // Throw if our list reload fails so AbandonSessionSheet enters committed-reload-failed
    // and provides strictly read-only "重新核对状态" without re-calling abandon.
    await loadSessions({ silent: true, throwOnError: true });
    // Refresh parent page asynchronously without letting parent candidate errors fail verified abandon.
    void Promise.resolve(onChangedRef.current?.()).catch(() => {});
  };

  const totalCount =
    state.kind === 'ready'
      ? kind === 'spelling'
        ? state.spellingItems.length
        : state.consolidationItems.length
      : 0;

  const visibleSpellingItems =
    state.kind === 'ready' ? state.spellingItems.slice(0, visibleCount) : [];
  const visibleConsolidationItems =
    state.kind === 'ready' ? state.consolidationItems.slice(0, visibleCount) : [];

  const anyRowActionBusy = busySessionId !== null || switchingBookId !== null;
  const rowActionsLocked = anyRowActionBusy || refreshing || abandonTarget !== null;
  const title = kind === 'spelling' ? '管理未完成拼写练习' : '管理未完成今日巩固';

  return (
    <>
      <Sheet
        open={open}
        title={title}
        busy={anyRowActionBusy || abandonTarget !== null}
        initialFocus={closeRef}
        onClose={() => {
          if (!actionBusyRef.current && !anyRowActionBusy && abandonTargetRef.current === null) {
            onClose();
          }
        }}
      >
        <div className={styles.body}>
          {actionNotice && (
            <InlineMessage tone={actionNotice.tone}>{actionNotice.text}</InlineMessage>
          )}

          {state.kind === 'loading' ? (
            <div className={styles.loadingWrap} role="status">
              <Spinner size={18} />
              <span>正在读取全部未完成轮次…</span>
            </div>
          ) : state.kind === 'generation-changed' ? (
            <div className={styles.stateBlock}>
              <InlineMessage tone="error">{state.message}</InlineMessage>
              <Button variant="primary" fullWidth onClick={reopenAppHome}>
                重新打开首页
              </Button>
            </div>
          ) : state.kind === 'generation-unavailable' ? (
            <div className={styles.stateBlock}>
              <InlineMessage tone="error">
                当前无法确认本地数据状态（{state.message}）。请关闭旧版 WordFlow 页面或稍后只读重试。
              </InlineMessage>
              <Button
                variant="secondary"
                fullWidth
                busy={refreshing}
                onClick={() => void loadSessions({ silent: false })}
              >
                重新核对状态
              </Button>
            </div>
          ) : state.kind === 'error' ? (
            <div className={styles.stateBlock}>
              <InlineMessage tone="error">
                读取未完成轮次失败：{state.message}
              </InlineMessage>
              <Button
                variant="secondary"
                fullWidth
                busy={refreshing}
                onClick={() => void loadSessions({ silent: false })}
              >
                重新读取
              </Button>
            </div>
          ) : totalCount === 0 ? (
            <div className={styles.emptyBlock}>
              <p className={styles.emptyTitle}>当前没有未完成的练习轮次</p>
              <p className={styles.emptyDesc}>
                {kind === 'spelling'
                  ? '所有词本（含往日学习日及已删除词本）均没有残留的未完成拼写轮次。'
                  : '所有词本（含往日学习日及已删除词本）均没有残留的未完成今日巩固轮次。'}
              </p>
            </div>
          ) : (
            <>
              <div className={styles.summaryBar}>
                <span className={styles.summaryCount}>
                  共 {formatCount(totalCount)} 轮未完成练习
                </span>
                <Button
                  variant="plain"
                  compact
                  disabled={refreshing || anyRowActionBusy || abandonTarget !== null}
                  onClick={handleManualRefresh}
                >
                  {refreshing ? '刷新中…' : '刷新'}
                </Button>
              </div>

              {kind === 'spelling' ? (
                <ul className={styles.sessionList} aria-label="未完成拼写轮次列表">
                  {visibleSpellingItems.map((item) => {
                    const statusNote = spellingStatusNote(item);
                    const canContinue =
                      item.canResumeDirectly && item.availabilityState === 'ready';
                    const isRowBusy = busySessionId === item.sessionId;
                    const isSwitchingThisBook = switchingBookId === item.wordbookId;

                    return (
                      <li key={item.sessionId} className={styles.sessionCard}>
                        <div className={styles.cardHeader}>
                          <span className={styles.bookName}>
                            {item.wordbookExists
                              ? item.wordbookName
                              : '原单词本已删除'}
                          </span>
                          <div className={styles.tags}>
                            {item.wordbookExists ? (
                              item.isActiveWordbook ? (
                                <Tag tone="primary">当前词本</Tag>
                              ) : (
                                <Tag>其他词本</Tag>
                              )
                            ) : null}
                            {spellingStatusTag(item)}
                            {item.isPastStudyDate && <Tag>往日</Tag>}
                            {item.scope === 'allWordbooks' && <Tag>跨词本</Tag>}
                          </div>
                        </div>

                        <p className={styles.metaLine}>
                          学习日 {item.studyDate} · 开始于 {formatDateTime(item.startedAt)}
                        </p>
                        <p className={styles.metaLine}>
                          {spellingPromptLabels[item.prompt]}
                          {' · '}
                          {item.selection
                            ? spellingSelectionLabels[item.selection]
                            : '原轮次未记录范围'}
                          {item.activeDurationMs > 0
                            ? ` · 有效用时 ${formatDuration(item.activeDurationMs)}`
                            : ''}
                        </p>

                        <div className={styles.statsRow}>
                          <span>
                            已真实答 {formatCount(item.scoredCount)} 次
                            {item.scoredCount > 0
                              ? `（${formatCount(item.uniqueAnsweredCount)} 词）`
                              : ''}
                          </span>
                          <span>剩余队列 {formatCount(item.remainingCount)} 题</span>
                          {item.actionableRemainingCount !== item.remainingCount ||
                          item.availabilityState === 'no-pending-words' ||
                          item.availabilityState === 'quota-reached' ? (
                            <span className={styles.actionableStat}>
                              当前可练 {formatCount(item.actionableRemainingCount)} 题
                            </span>
                          ) : null}
                        </div>

                        {statusNote && <p className={styles.statusNote}>{statusNote}</p>}

                        <div className={styles.cardActions}>
                          {canContinue && onResumeSpelling && (
                            <Button
                              variant="secondary"
                              compact
                              busy={isRowBusy}
                              disabled={rowActionsLocked}
                              onClick={() => void handleResumeSpelling(item)}
                            >
                              继续练习
                            </Button>
                          )}
                          {item.availabilityState === 'book-changed' &&
                            item.wordbookExists &&
                            item.wordbookName &&
                            onSwitchWordbook && (
                              <Button
                                variant="secondary"
                                compact
                                busy={isSwitchingThisBook}
                                disabled={rowActionsLocked}
                                onClick={() =>
                                  void handleSwitchWordbook(item.wordbookId, item.wordbookName!)
                                }
                              >
                                切换至「{item.wordbookName}」
                              </Button>
                            )}
                          <Button
                            variant="dangerTint"
                            compact
                            disabled={rowActionsLocked}
                            onClick={(event) =>
                              handleOpenAbandon(
                                { kind: 'spelling', sessionId: item.sessionId },
                                event,
                              )
                            }
                          >
                            放弃此轮
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <ul className={styles.sessionList} aria-label="未完成今日巩固轮次列表">
                  {visibleConsolidationItems.map((item) => {
                    const statusNote = consolidationStatusNote(item);
                    const canContinue =
                      item.canResumeDirectly &&
                      (item.availabilityState === 'ready' ||
                        item.availabilityState === 'awaiting-continuation');
                    const isRowBusy = busySessionId === item.sessionId;
                    const isSwitchingThisBook = switchingBookId === item.wordbookId;

                    return (
                      <li key={item.sessionId} className={styles.sessionCard}>
                        <div className={styles.cardHeader}>
                          <span className={styles.bookName}>
                            {item.wordbookExists
                              ? item.wordbookName
                              : '原单词本已删除'}
                          </span>
                          <div className={styles.tags}>
                            {item.wordbookExists ? (
                              item.isActiveWordbook ? (
                                <Tag tone="primary">当前词本</Tag>
                              ) : (
                                <Tag>其他词本</Tag>
                              )
                            ) : null}
                            {consolidationStatusTag(item)}
                            {item.isPastStudyDate && <Tag>往日</Tag>}
                          </div>
                        </div>

                        <p className={styles.metaLine}>
                          原学习日 {item.studyDate} · 开始于 {formatDateTime(item.startedAt)}
                        </p>
                        <p className={styles.metaLine}>
                          {consolidationSelectionLabels[item.selection]} ·{' '}
                          {consolidationOrderLabels[item.order]}
                          {item.activeDurationMs > 0
                            ? ` · 有效用时 ${formatDuration(item.activeDurationMs)}`
                            : ''}
                        </p>

                        <div className={styles.statsRow}>
                          <span>
                            实际评分 {formatCount(item.scoredCount)} 次（已练{' '}
                            {formatCount(item.uniqueScoredWordCount)} 词）
                          </span>
                          <span>剩余待办 {formatCount(item.remainingCount)} 词</span>
                          <span>当前有效待办 {formatCount(item.actionableRemainingCount)} 词</span>
                          {item.repeatingCount > 0 && (
                            <span className={styles.actionableStat}>
                              重复待办 {formatCount(item.repeatingCount)} 词
                            </span>
                          )}
                        </div>

                        {statusNote && <p className={styles.statusNote}>{statusNote}</p>}

                        <div className={styles.cardActions}>
                          {canContinue && onResumeConsolidation && (
                            <Button
                              variant="secondary"
                              compact
                              busy={isRowBusy}
                              disabled={rowActionsLocked}
                              onClick={() => void handleResumeConsolidation(item)}
                            >
                              继续练习
                            </Button>
                          )}
                          {item.availabilityState === 'book-changed' &&
                            item.wordbookExists &&
                            item.wordbookName &&
                            onSwitchWordbook && (
                              <Button
                                variant="secondary"
                                compact
                                busy={isSwitchingThisBook}
                                disabled={rowActionsLocked}
                                onClick={() =>
                                  void handleSwitchWordbook(item.wordbookId, item.wordbookName!)
                                }
                              >
                                切换至「{item.wordbookName}」
                              </Button>
                            )}
                          <Button
                            variant="dangerTint"
                            compact
                            disabled={rowActionsLocked}
                            onClick={(event) =>
                              handleOpenAbandon(
                                { kind: 'consolidation', sessionId: item.sessionId },
                                event,
                              )
                            }
                          >
                            放弃此轮
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}

              {visibleCount < totalCount && (
                <Button
                  variant="secondary"
                  fullWidth
                  onClick={() => setVisibleCount((prev) => prev + BATCH_SIZE)}
                >
                  显示更多（已显示 {formatCount(visibleCount)} / 共 {formatCount(totalCount)} 轮）
                </Button>
              )}
            </>
          )}

          <div className={styles.footer}>
            <button
              ref={closeRef}
              type="button"
              className={styles.closeButton}
              disabled={anyRowActionBusy || abandonTarget !== null}
              onClick={() => {
                if (!actionBusyRef.current && !anyRowActionBusy && abandonTargetRef.current === null) {
                  onClose();
                }
              }}
            >
              关闭
            </button>
          </div>
        </div>
      </Sheet>

      <AbandonSessionSheet
        target={abandonTarget}
        expectedGeneration={openGenerationRef.current}
        onAbandoned={handleAfterAbandon}
        onSessionResolvedExternally={() => {
          void loadSessions({ silent: true });
          void Promise.resolve(onChangedRef.current?.()).catch(() => {});
        }}
        onGenerationChanged={(mode) => {
          enterRestoredTerminal(mode);
        }}
        onClose={handleCloseAbandon}
      />
    </>
  );
}

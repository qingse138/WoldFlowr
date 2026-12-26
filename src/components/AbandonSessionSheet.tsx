import { useCallback, useEffect, useRef, useState } from 'react';
import { useDataGeneration } from '../hooks/useDataGeneration';
import {
  DataGenerationError,
  getDataGeneration,
  type DataGeneration,
} from '../services/data-generation';
import {
  abandonConsolidationSession,
  abandonSpellingSession,
  previewAbandonSession,
  SessionAbandonError,
  type AbandonSessionPreview,
  type AbandonSessionResult,
  type SessionAbandonKind,
} from '../services/session-abandon';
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
import { useToast } from './Toast';
import styles from './AbandonSessionSheet.module.css';

export interface AbandonSessionTarget {
  kind: SessionAbandonKind;
  sessionId: string;
}

export type AbandonSheetPhase =
  | 'loading-preview'
  | 'ready'
  | 'refreshing'
  | 'submitting'
  | 'preview-changed'
  | 'already-completed'
  | 'already-abandoned'
  | 'session-not-found'
  | 'generation-changed'
  | 'generation-unavailable'
  | 'preview-failed'
  | 'submit-failed'
  | 'committed-verifying'
  | 'committed-reload-failed'
  | 'committed-gen-unavailable'
  | 'committed-restored';

export interface AbandonSessionSheetProps {
  target: AbandonSessionTarget | null;
  expectedGeneration?: DataGeneration;
  /**
   * Read-only post-commit reload executed after abandon commits and before
   * showing success feedback. Throwing an error transitions to committed-reload-failed
   * (or committed-restored / committed-gen-unavailable for DataGenerationError).
   */
  onAbandoned: (result: AbandonSessionResult) => Promise<void> | void;
  /**
   * Notifies caller when preview or submit discovers the session is already
   * completed, already abandoned, or missing, so caller can refresh read-only UI.
   */
  onSessionResolvedExternally?: (
    reason: 'already-completed' | 'already-abandoned' | 'session-not-found',
    target: AbandonSessionTarget,
  ) => void;
  /** Notifies caller when generation-changed is confirmed pre- or post-commit. */
  onGenerationChanged?: (mode: 'pre-commit' | 'post-commit') => void;
  /** Optional synchronous check to prevent abandoning while the same session has an in-flight write. */
  canSubmitNow?: () => boolean;
  /** Optional hint displayed when canSubmitNow() returns false. */
  inFlightWriteMessage?: string | null;
  /** Set true if caller renders its own success feedback instead of a default toast. */
  suppressSuccessToast?: boolean;
  onClose: () => void;
}

type LiveGenerationCheck =
  | { kind: 'ok'; generation: DataGeneration }
  | { kind: 'changed' }
  | { kind: 'unavailable'; message: string };

async function readLiveGenerationSafe(): Promise<LiveGenerationCheck> {
  try {
    const gen = await getDataGeneration();
    return { kind: 'ok', generation: gen };
  } catch (err: unknown) {
    if (err instanceof DataGenerationError && err.code === 'generation-changed') {
      return { kind: 'changed' };
    }
    return { kind: 'unavailable', message: describeError(err) };
  }
}

function reopenAppHome() {
  window.history.replaceState(null, '', '#/');
  window.location.reload();
}

function describeAvailabilityNote(preview: AbandonSessionPreview): string | null {
  if (preview.kind === 'spelling') {
    switch (preview.availabilityState) {
      case 'book-deleted':
        return '原单词本已删除，该轮次无法继续练习，但放弃前已提交的评分与历史记录会保留。';
      case 'book-changed':
        return `来源词本「${preview.wordbookName ?? ''}」不是当前学习词本。`;
      case 'quota-reached':
        return '今日拼写额度已用完，当前暂时无法继续此每日拼写轮次。';
      case 'no-pending-words':
        return '持久轮次仍未结束，但当前剩余队列中已无有效可继续单词（可能已移出词本或已计入今日完成）。';
      case 'ready':
        return null;
    }
  }
  switch (preview.availabilityState) {
    case 'book-deleted':
      return '原单词本已删除，该巩固轮次无法继续练习，但放弃前已提交的巩固评分会保留。';
    case 'book-changed':
      return `来源词本「${preview.wordbookName ?? ''}」不是当前学习词本。`;
    case 'awaiting-continuation':
      return '该轮次正等待确认继续最后一个重复待办单词。';
    case 'no-pending-words':
      return '持久轮次仍未结束，但当前剩余队列中已无有效待办单词。';
    case 'ready':
      return null;
  }
}

export function AbandonSessionSheet({
  target,
  expectedGeneration,
  onAbandoned,
  onSessionResolvedExternally,
  onGenerationChanged,
  canSubmitNow,
  inFlightWriteMessage,
  suppressSuccessToast = false,
  onClose,
}: AbandonSessionSheetProps) {
  const contextGeneration = useDataGeneration();
  const { showToast } = useToast();
  const cancelRef = useRef<HTMLButtonElement>(null);

  const [phase, setPhase] = useState<AbandonSheetPhase>('loading-preview');
  const [preview, setPreview] = useState<AbandonSessionPreview | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [changeNotice, setChangeNotice] = useState<string | null>(null);

  const aliveRef = useRef(true);
  const targetRef = useRef<AbandonSessionTarget | null>(target);
  targetRef.current = target;
  const openGenerationRef = useRef<DataGeneration>(expectedGeneration ?? contextGeneration);

  const onAbandonedRef = useRef(onAbandoned);
  onAbandonedRef.current = onAbandoned;
  const onResolvedExternallyRef = useRef(onSessionResolvedExternally);
  onResolvedExternallyRef.current = onSessionResolvedExternally;
  const onGenerationChangedRef = useRef(onGenerationChanged);
  onGenerationChangedRef.current = onGenerationChanged;
  const canSubmitNowRef = useRef(canSubmitNow);
  canSubmitNowRef.current = canSubmitNow;
  const inFlightWriteMessageRef = useRef(inFlightWriteMessage);
  inFlightWriteMessageRef.current = inFlightWriteMessage;
  const suppressSuccessToastRef = useRef(suppressSuccessToast);
  suppressSuccessToastRef.current = suppressSuccessToast;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const sessionSeqRef = useRef(0);
  const previewSeqRef = useRef(0);
  const opSeqRef = useRef(0);
  const activeOpSeqRef = useRef<number | null>(null);
  const verifySeqRef = useRef(0);

  const phaseRef = useRef<AbandonSheetPhase>('loading-preview');
  const previewRef = useRef<AbandonSessionPreview | null>(null);
  const lastConfirmationRef = useRef<string | null>(null);
  const previewLoadingRef = useRef(false);
  const pendingForegroundRefreshRef = useRef(false);
  const submittingRef = useRef(false);
  const verifyingRef = useRef(false);
  const committedResultRef = useRef<AbandonSessionResult | null>(null);
  const restoredTerminalRef = useRef<'pre-commit' | 'post-commit' | null>(null);

  const updatePhase = useCallback((next: AbandonSheetPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      sessionSeqRef.current += 1;
      previewSeqRef.current += 1;
      verifySeqRef.current += 1;
      previewLoadingRef.current = false;
      previewRef.current = null;
      pendingForegroundRefreshRef.current = false;
      submittingRef.current = false;
      activeOpSeqRef.current = null;
      verifyingRef.current = false;
    };
  }, []);

  const enterRestoredTerminal = useCallback(
    (mode: 'pre-commit' | 'post-commit') => {
      if (restoredTerminalRef.current === 'post-commit') return;
      restoredTerminalRef.current = mode;
      previewSeqRef.current += 1;
      verifySeqRef.current += 1;
      previewLoadingRef.current = false;
      pendingForegroundRefreshRef.current = false;
      previewRef.current = null;
      verifyingRef.current = false;
      setPreview(null);
      setChangeNotice(null);
      setErrorMessage(null);
      updatePhase(mode === 'post-commit' ? 'committed-restored' : 'generation-changed');
      onGenerationChangedRef.current?.(mode);
    },
    [updatePhase],
  );

  const loadPreview = useCallback(
    async (
      currentTarget: AbandonSessionTarget,
      options: {
        mode: 'initial' | 'foreground' | 'change-reverify' | 'manual-retry';
        previousConfirmation?: string | null;
      },
    ) => {
      if (
        restoredTerminalRef.current !== null ||
        submittingRef.current ||
        committedResultRef.current !== null
      ) {
        return;
      }

      const openSessionSeq = sessionSeqRef.current;
      const myPreviewSeq = ++previewSeqRef.current;
      const boundGeneration = openGenerationRef.current;

      // Synchronous invalidation before any await to block same-tick stale confirm clicks.
      previewLoadingRef.current = true;
      previewRef.current = null;
      pendingForegroundRefreshRef.current = false;
      setErrorMessage(null);

      if (options.mode === 'foreground') {
        updatePhase('refreshing');
      } else if (options.mode === 'change-reverify') {
        updatePhase('preview-changed');
      } else {
        updatePhase('loading-preview');
        if (options.mode === 'initial') {
          setPreview(null);
          setChangeNotice(null);
        }
      }

      try {
        const nextPreview = await previewAbandonSession({
          kind: currentTarget.kind,
          sessionId: currentTarget.sessionId,
          expectedGeneration: boundGeneration,
        });

        if (
          !aliveRef.current ||
          openSessionSeq !== sessionSeqRef.current ||
          myPreviewSeq !== previewSeqRef.current ||
          restoredTerminalRef.current !== null ||
          submittingRef.current ||
          committedResultRef.current !== null
        ) {
          return;
        }

        if (nextPreview.generation !== boundGeneration) {
          enterRestoredTerminal('pre-commit');
          return;
        }

        previewRef.current = nextPreview;
        setPreview(nextPreview);
        setErrorMessage(null);

        const prevConf = options.previousConfirmation ?? lastConfirmationRef.current;
        lastConfirmationRef.current = nextPreview.confirmation;

        if (options.mode === 'change-reverify') {
          setChangeNotice(
            '该轮次的进度、评分、有效待办或来源词本已发生变化，旧确认已失效。已重新读取最新信息，请核对后再次确认放弃。',
          );
        } else if (
          options.mode === 'foreground' &&
          prevConf !== null &&
          prevConf !== nextPreview.confirmation
        ) {
          setChangeNotice(
            '该轮次的进度或有效状态已变化，已重新核对最新信息，请确认后再决定是否放弃。',
          );
        } else if (options.mode === 'manual-retry') {
          setChangeNotice(null);
        }

        updatePhase('ready');
      } catch (err: unknown) {
        if (
          !aliveRef.current ||
          openSessionSeq !== sessionSeqRef.current ||
          myPreviewSeq !== previewSeqRef.current ||
          restoredTerminalRef.current !== null ||
          submittingRef.current ||
          committedResultRef.current !== null
        ) {
          return;
        }

        previewRef.current = null;
        setPreview(null);

        if (err instanceof DataGenerationError && err.code === 'generation-changed') {
          enterRestoredTerminal('pre-commit');
        } else if (err instanceof DataGenerationError && err.code === 'generation-unavailable') {
          setErrorMessage(err.message);
          updatePhase('generation-unavailable');
        } else if (err instanceof SessionAbandonError && err.code === 'already-completed') {
          updatePhase('already-completed');
          onResolvedExternallyRef.current?.('already-completed', currentTarget);
        } else if (err instanceof SessionAbandonError && err.code === 'already-abandoned') {
          updatePhase('already-abandoned');
          onResolvedExternallyRef.current?.('already-abandoned', currentTarget);
        } else if (err instanceof SessionAbandonError && err.code === 'session-not-found') {
          updatePhase('session-not-found');
          onResolvedExternallyRef.current?.('session-not-found', currentTarget);
        } else {
          setErrorMessage(describeError(err));
          updatePhase('preview-failed');
        }
      } finally {
        if (
          openSessionSeq === sessionSeqRef.current &&
          myPreviewSeq === previewSeqRef.current
        ) {
          previewLoadingRef.current = false;
          if (
            pendingForegroundRefreshRef.current &&
            aliveRef.current &&
            restoredTerminalRef.current === null &&
            !submittingRef.current &&
            committedResultRef.current === null &&
            targetRef.current &&
            (phaseRef.current === 'ready' ||
              phaseRef.current === 'preview-failed' ||
              phaseRef.current === 'submit-failed' ||
              phaseRef.current === 'generation-unavailable')
          ) {
            pendingForegroundRefreshRef.current = false;
            void loadPreview(targetRef.current, {
              mode: 'foreground',
              previousConfirmation: lastConfirmationRef.current,
            });
          }
        }
      }
    },
    [enterRestoredTerminal, updatePhase],
  );

  // Open / switch target / close lifecycle
  const targetKind = target?.kind ?? null;
  const targetSessionId = target?.sessionId ?? null;

  useEffect(() => {
    sessionSeqRef.current += 1;
    previewSeqRef.current += 1;
    verifySeqRef.current += 1;
    previewLoadingRef.current = false;
    pendingForegroundRefreshRef.current = false;
    previewRef.current = null;
    lastConfirmationRef.current = null;
    committedResultRef.current = null;
    restoredTerminalRef.current = null;
    submittingRef.current = false;
    activeOpSeqRef.current = null;
    verifyingRef.current = false;
    setPreview(null);
    setErrorMessage(null);
    setChangeNotice(null);

    if (!targetKind || !targetSessionId) {
      updatePhase('loading-preview');
      return;
    }

    openGenerationRef.current = expectedGeneration ?? contextGeneration;
    void loadPreview(
      { kind: targetKind, sessionId: targetSessionId },
      { mode: 'initial' },
    );
    // Deliberately depend on target identity rather than expectedGeneration/contextGeneration
    // so an open confirmation sheet NEVER silently adopts a newer context generation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKind, targetSessionId]);

  // Foreground invalidation with synchronous ref protection and bounded coalescing
  useEffect(() => {
    if (!targetKind || !targetSessionId) return;
    let sameTickScheduled = false;

    const onForeground = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const liveTarget = targetRef.current;
      if (!liveTarget) return;
      if (
        restoredTerminalRef.current !== null ||
        submittingRef.current ||
        committedResultRef.current !== null
      ) {
        return;
      }
      const p = phaseRef.current;
      if (
        p === 'already-completed' ||
        p === 'already-abandoned' ||
        p === 'session-not-found' ||
        p === 'generation-changed' ||
        p === 'committed-verifying' ||
        p === 'committed-reload-failed' ||
        p === 'committed-gen-unavailable' ||
        p === 'committed-restored'
      ) {
        return;
      }

      // Synchronously invalidate old confirmation BEFORE any await or microtask,
      // blocking same-event-loop focus + confirm click races (CE-22).
      const prevConf = previewRef.current?.confirmation ?? lastConfirmationRef.current;
      previewRef.current = null;

      if (previewLoadingRef.current) {
        pendingForegroundRefreshRef.current = true;
        return;
      }

      previewLoadingRef.current = true;
      updatePhase('refreshing');

      if (sameTickScheduled) return;
      sameTickScheduled = true;
      const scheduledSessionSeq = sessionSeqRef.current;

      queueMicrotask(() => {
        sameTickScheduled = false;
        if (
          !aliveRef.current ||
          scheduledSessionSeq !== sessionSeqRef.current ||
          restoredTerminalRef.current !== null ||
          submittingRef.current ||
          committedResultRef.current !== null ||
          !targetRef.current
        ) {
          return;
        }
        void loadPreview(targetRef.current, {
          mode: 'foreground',
          previousConfirmation: prevConf,
        });
      });
    };

    window.addEventListener('focus', onForeground);
    window.addEventListener('pageshow', onForeground);
    document.addEventListener('visibilitychange', onForeground);
    return () => {
      window.removeEventListener('focus', onForeground);
      window.removeEventListener('pageshow', onForeground);
      document.removeEventListener('visibilitychange', onForeground);
    };
  }, [targetKind, targetSessionId, loadPreview, updatePhase]);

  const verifyPostCommit = useCallback(
    async (committed: AbandonSessionResult, openSessionSeq: number) => {
      if (verifyingRef.current || restoredTerminalRef.current === 'post-commit') return;
      const myVerifySeq = ++verifySeqRef.current;
      verifyingRef.current = true;
      setErrorMessage(null);
      updatePhase('committed-verifying');

      const isCurrent = () =>
        aliveRef.current &&
        openSessionSeq === sessionSeqRef.current &&
        myVerifySeq === verifySeqRef.current &&
        restoredTerminalRef.current !== 'post-commit';

      try {
        const genBefore = await readLiveGenerationSafe();
        if (!isCurrent()) return;
        if (
          genBefore.kind === 'changed' ||
          (genBefore.kind === 'ok' && genBefore.generation !== committed.generation)
        ) {
          enterRestoredTerminal('post-commit');
          return;
        }
        if (genBefore.kind === 'unavailable') {
          setErrorMessage(genBefore.message);
          updatePhase('committed-gen-unavailable');
          return;
        }

        try {
          await onAbandonedRef.current(committed);
        } catch (reloadErr: unknown) {
          if (!isCurrent()) return;
          if (reloadErr instanceof DataGenerationError && reloadErr.code === 'generation-changed') {
            enterRestoredTerminal('post-commit');
            return;
          }
          const genAfterErr = await readLiveGenerationSafe();
          if (!isCurrent()) return;
          if (
            genAfterErr.kind === 'changed' ||
            (genAfterErr.kind === 'ok' && genAfterErr.generation !== committed.generation)
          ) {
            enterRestoredTerminal('post-commit');
            return;
          }
          if (
            (reloadErr instanceof DataGenerationError && reloadErr.code === 'generation-unavailable') ||
            genAfterErr.kind === 'unavailable'
          ) {
            setErrorMessage(
              genAfterErr.kind === 'unavailable' ? genAfterErr.message : describeError(reloadErr),
            );
            updatePhase('committed-gen-unavailable');
            return;
          }
          setErrorMessage(describeError(reloadErr));
          updatePhase('committed-reload-failed');
          return;
        }

        if (!isCurrent()) return;
        const genAfter = await readLiveGenerationSafe();
        if (!isCurrent()) return;
        if (
          genAfter.kind === 'changed' ||
          (genAfter.kind === 'ok' && genAfter.generation !== committed.generation)
        ) {
          enterRestoredTerminal('post-commit');
          return;
        }
        if (genAfter.kind === 'unavailable') {
          setErrorMessage(genAfter.message);
          updatePhase('committed-gen-unavailable');
          return;
        }

        // Confirmed same generation before & after read-only reload!
        if (!suppressSuccessToastRef.current) {
          showToast(
            committed.kind === 'spelling'
              ? '已放弃该拼写轮次，已完成记录已保留'
              : '已放弃该巩固轮次，已完成记录已保留',
          );
        }
        onCloseRef.current();
      } finally {
        if (openSessionSeq === sessionSeqRef.current && myVerifySeq === verifySeqRef.current) {
          verifyingRef.current = false;
        }
      }
    },
    [enterRestoredTerminal, showToast, updatePhase],
  );

  const handleConfirm = async () => {
    const liveTarget = targetRef.current;
    // Strict synchronous guard before any await: blocks double-click, focus race,
    // stale/refreshing preview, already-committed write, and restored states.
    if (
      !liveTarget ||
      submittingRef.current ||
      verifyingRef.current ||
      previewLoadingRef.current ||
      committedResultRef.current !== null ||
      restoredTerminalRef.current !== null ||
      phaseRef.current !== 'ready'
    ) {
      return;
    }

    const lockedPreview = previewRef.current;
    if (
      !lockedPreview ||
      lockedPreview.kind !== liveTarget.kind ||
      lockedPreview.sessionId !== liveTarget.sessionId ||
      lockedPreview.generation !== openGenerationRef.current
    ) {
      return;
    }

    if (canSubmitNowRef.current && !canSubmitNowRef.current()) {
      setChangeNotice(
        inFlightWriteMessageRef.current ??
          '当前有其他学习操作正在保存，请等待完成后再重新核对并放弃。',
      );
      void loadPreview(liveTarget, {
        mode: 'foreground',
        previousConfirmation: lockedPreview.confirmation,
      });
      return;
    }

    const openSessionSeq = sessionSeqRef.current;
    const myOpSeq = ++opSeqRef.current;
    activeOpSeqRef.current = myOpSeq;
    submittingRef.current = true;
    // Invalidate any in-flight preview reads and destroy the single-use confirmation token.
    previewSeqRef.current += 1;
    previewLoadingRef.current = false;
    pendingForegroundRefreshRef.current = false;
    previewRef.current = null;
    setErrorMessage(null);
    setChangeNotice(null);
    updatePhase('submitting');

    const input = {
      kind: lockedPreview.kind,
      sessionId: lockedPreview.sessionId,
      confirmation: lockedPreview.confirmation,
      confirmed: true as const,
    };
    const boundGeneration = lockedPreview.generation;

    let result: AbandonSessionResult;
    try {
      // Service functions are wrapped with trackAppWrite and must not be aborted on unmount.
      result =
        input.kind === 'spelling'
          ? await abandonSpellingSession(input, boundGeneration)
          : await abandonConsolidationSession(input, boundGeneration);
    } catch (err: unknown) {
      if (openSessionSeq === sessionSeqRef.current && activeOpSeqRef.current === myOpSeq) {
        activeOpSeqRef.current = null;
        submittingRef.current = false;
      }
      if (
        !aliveRef.current ||
        openSessionSeq !== sessionSeqRef.current ||
        restoredTerminalRef.current !== null
      ) {
        return;
      }
      if (err instanceof DataGenerationError && err.code === 'generation-changed') {
        enterRestoredTerminal('pre-commit');
      } else if (err instanceof DataGenerationError && err.code === 'generation-unavailable') {
        setPreview(null);
        setErrorMessage(err.message);
        updatePhase('generation-unavailable');
      } else if (err instanceof SessionAbandonError && err.code === 'preview-changed') {
        void loadPreview(liveTarget, {
          mode: 'change-reverify',
          previousConfirmation: lockedPreview.confirmation,
        });
      } else if (err instanceof SessionAbandonError && err.code === 'already-completed') {
        setPreview(null);
        updatePhase('already-completed');
        onResolvedExternallyRef.current?.('already-completed', liveTarget);
      } else if (err instanceof SessionAbandonError && err.code === 'already-abandoned') {
        setPreview(null);
        updatePhase('already-abandoned');
        onResolvedExternallyRef.current?.('already-abandoned', liveTarget);
      } else if (err instanceof SessionAbandonError && err.code === 'session-not-found') {
        setPreview(null);
        updatePhase('session-not-found');
        onResolvedExternallyRef.current?.('session-not-found', liveTarget);
      } else {
        setPreview(null);
        setErrorMessage(describeError(err));
        updatePhase('submit-failed');
      }
      return;
    }

    if (openSessionSeq === sessionSeqRef.current && activeOpSeqRef.current === myOpSeq) {
      activeOpSeqRef.current = null;
      submittingRef.current = false;
    }
    if (!aliveRef.current || openSessionSeq !== sessionSeqRef.current) {
      return;
    }

    committedResultRef.current = result;
    void verifyPostCommit(result, openSessionSeq);
  };

  const handleManualReadOnlyRetry = () => {
    const liveTarget = targetRef.current;
    if (!liveTarget || submittingRef.current || verifyingRef.current) return;

    if (committedResultRef.current !== null) {
      // Committed write: ONLY execute read-only verification + reload, NEVER call abandon write again.
      void verifyPostCommit(committedResultRef.current, sessionSeqRef.current);
      return;
    }

    if (restoredTerminalRef.current !== null) return;
    void loadPreview(liveTarget, {
      mode: 'manual-retry',
      previousConfirmation: lastConfirmationRef.current,
    });
  };

  const open = target !== null;
  const isBusyLock = phase === 'submitting' || phase === 'committed-verifying';
  const title =
    target?.kind === 'consolidation' ? '放弃这轮今日巩固？' : '放弃这轮拼写练习？';
  const canConfirm =
    phase === 'ready' &&
    preview !== null &&
    !isBusyLock &&
    committedResultRef.current === null &&
    restoredTerminalRef.current === null;

  const showSafeCancel =
    phase === 'loading-preview' ||
    phase === 'ready' ||
    phase === 'refreshing' ||
    phase === 'submitting' ||
    phase === 'preview-changed';
  const safeButtonLabel = showSafeCancel ? '取消' : '关闭';
  const availabilityNote = preview ? describeAvailabilityNote(preview) : null;

  return (
    <Sheet
      open={open}
      title={title}
      busy={isBusyLock}
      initialFocus={cancelRef}
      onClose={() => {
        if (!isBusyLock) onClose();
      }}
    >
      <div className={styles.body}>
        {phase === 'committed-restored' ? (
          <InlineMessage tone="error">
            数据已恢复，刚才提交的放弃操作可能已被恢复覆盖，请重新打开页面核对当前状态。
          </InlineMessage>
        ) : phase === 'generation-changed' ? (
          <InlineMessage tone="error">
            数据已恢复，旧操作未执行。请重新打开页面并核对当前数据后再发起操作。
          </InlineMessage>
        ) : phase === 'generation-unavailable' ? (
          <InlineMessage tone="error">
            当前无法确认本地数据状态（{errorMessage ?? '无法读取数据代次'}）。本次未执行写入，请关闭旧版 WordFlow 页面或点击下方重新核对状态。
          </InlineMessage>
        ) : phase === 'already-completed' ? (
          <InlineMessage tone="info">
            该轮次已在其他页面自然完成，无需放弃。已完成的学习记录与成绩已完整保留。
          </InlineMessage>
        ) : phase === 'already-abandoned' ? (
          <InlineMessage tone="info">
            该轮次已被放弃，未重复执行写入，原放弃时间与已完成记录均保持不变。
          </InlineMessage>
        ) : phase === 'session-not-found' ? (
          <InlineMessage tone="warning">
            找不到该未完成轮次，可能已被移除或不在当前数据中。请返回并刷新列表核对最新状态。
          </InlineMessage>
        ) : phase === 'committed-verifying' ? (
          <div className={styles.loadingWrap} role="status">
            <Spinner size={18} />
            <span>本轮已放弃，正在核对最新数据状态…</span>
          </div>
        ) : phase === 'committed-reload-failed' ? (
          <InlineMessage tone="warning">
            本轮已放弃，但当前状态暂时无法重新读取。
            {errorMessage ? `（${errorMessage}）` : ''}
            请勿重复放弃，可点击下方仅执行只读核对。
          </InlineMessage>
        ) : phase === 'committed-gen-unavailable' ? (
          <InlineMessage tone="warning">
            本轮已放弃，但当前暂时无法确认本地数据状态（{errorMessage ?? '无法读取数据代次'}）。请勿重复放弃，请关闭旧版页面或点击下方重新核对状态。
          </InlineMessage>
        ) : phase === 'preview-failed' ? (
          <InlineMessage tone="error">
            无法读取该轮次的最新信息：{errorMessage ?? '读取失败'}。在完成真实核对前不能确认放弃。
          </InlineMessage>
        ) : phase === 'submit-failed' ? (
          <InlineMessage tone="error">
            放弃未提交：{errorMessage ?? '写入失败'}。本地数据未发生部分修改，请重新核对后再决定是否放弃。
          </InlineMessage>
        ) : (phase === 'loading-preview' || phase === 'preview-changed') && !preview ? (
          <div className={styles.loadingWrap} role="status">
            <Spinner size={18} />
            <span>
              {phase === 'preview-changed'
                ? '轮次状态已变化，正在重新核对最新信息…'
                : '正在核对轮次进度与影响范围…'}
            </span>
          </div>
        ) : preview ? (
          <>
            {phase === 'refreshing' && (
              <div className={styles.refreshBanner} role="status">
                <Spinner size={15} />
                <span>正在重新核对最新轮次状态…</span>
              </div>
            )}

            {changeNotice && <InlineMessage tone="warning">{changeNotice}</InlineMessage>}

            <div className={styles.summaryCard}>
              <div className={styles.summaryHead}>
                <span className={styles.bookName}>
                  {preview.wordbookExists
                    ? `来源词本：${preview.wordbookName}`
                    : '来源词本：原单词本已删除'}
                </span>
                <div className={styles.tags}>
                  {!preview.wordbookExists ? (
                    <Tag tone="warning">已删词本</Tag>
                  ) : preview.isActiveWordbook ? (
                    <Tag tone="primary">当前词本</Tag>
                  ) : (
                    <Tag>其他词本</Tag>
                  )}
                  {preview.isPastStudyDate && <Tag>往日学习日</Tag>}
                </div>
              </div>

              <p className={styles.metaLine}>
                学习日 {preview.studyDate}
                {preview.isPastStudyDate ? `（当前 ${preview.currentStudyDate}）` : ''}
                {' · '}开始于 {formatDateTime(preview.startedAt)}
              </p>

              {preview.kind === 'spelling' ? (
                <p className={styles.metaLine}>
                  {spellingPromptLabels[preview.prompt]}
                  {' · '}
                  {preview.selection
                    ? spellingSelectionLabels[preview.selection]
                    : '原轮次未记录范围'}
                  {preview.scope === 'allWordbooks' ? ' · 跨词本范围' : ''}
                  {preview.activeDurationMs > 0
                    ? ` · 已累计有效用时 ${formatDuration(preview.activeDurationMs)}`
                    : ''}
                </p>
              ) : (
                <p className={styles.metaLine}>
                  {consolidationSelectionLabels[preview.selection]}
                  {' · '}
                  {consolidationOrderLabels[preview.order]}
                  {preview.activeDurationMs > 0
                    ? ` · 已累计有效用时 ${formatDuration(preview.activeDurationMs)}`
                    : ''}
                </p>
              )}
            </div>

            {preview.kind === 'spelling' ? (
              <div className={styles.metricsGrid} aria-label="轮次进度核对">
                <div className={styles.metricCard}>
                  <span className={styles.metricLabel}>真实已评分</span>
                  <span className={styles.metricValue}>
                    {formatCount(preview.scoredCount)} 次
                  </span>
                  <span className={styles.metricSub}>
                    {formatCount(preview.uniqueAnsweredCount)} 个不同单词
                  </span>
                </div>
                <div className={styles.metricCard}>
                  <span className={styles.metricLabel}>剩余队列</span>
                  <span className={styles.metricValue}>
                    {formatCount(preview.remainingCount)} 题
                  </span>
                </div>
                <div className={styles.metricCard}>
                  <span className={styles.metricLabel}>当前可继续</span>
                  <span className={styles.metricValue}>
                    {formatCount(preview.actionableRemainingCount)} 题
                  </span>
                </div>
              </div>
            ) : (
              <div className={styles.metricsGrid} aria-label="轮次进度核对">
                <div className={styles.metricCard}>
                  <span className={styles.metricLabel}>真实已评分</span>
                  <span className={styles.metricValue}>
                    {formatCount(preview.scoredCount)} 次
                  </span>
                  <span className={styles.metricSub}>
                    {formatCount(preview.uniqueScoredWordCount)} 个不同单词
                  </span>
                </div>
                <div className={styles.metricCard}>
                  <span className={styles.metricLabel}>剩余待办</span>
                  <span className={styles.metricValue}>
                    {formatCount(preview.remainingCount)} 词
                  </span>
                  <span className={styles.metricSub}>
                    有效 {formatCount(preview.actionableRemainingCount)} 词
                  </span>
                </div>
                <div className={styles.metricCard}>
                  <span className={styles.metricLabel}>重复待办</span>
                  <span className={styles.metricValue}>
                    {formatCount(preview.repeatingCount)} 词
                  </span>
                </div>
              </div>
            )}

            {availabilityNote && (
              <InlineMessage tone="warning">{availabilityNote}</InlineMessage>
            )}

            <div className={styles.assurances}>
              <p className={styles.detailLine}>
                {preview.kind === 'spelling'
                  ? '已完成的学习记录、拼写评分与成绩将完整保留，不会删除历史记录或修改已有拼写卡片。'
                  : '已完成的巩固评分、记录与有效用时将完整保留，不影响背诵 FSRS 排程或拼写数据。'}
              </p>
              <p className={styles.detailLine}>
                放弃后将无法继续原轮次，且此操作不可撤销。
              </p>
              <p className={styles.detailLine}>
                如果只是暂时离开，直接普通退出仍可保留当前练习进度。
              </p>
            </div>
          </>
        ) : null}

        {/* Keep the safe cancel/close button persistently mounted so initialFocus stays on it. */}
        <div className={styles.actions}>
          {(phase === 'generation-changed' || phase === 'committed-restored') && (
            <Button variant="primary" fullWidth onClick={reopenAppHome}>
              重新打开首页
            </Button>
          )}

          {(phase === 'preview-failed' ||
            phase === 'submit-failed' ||
            phase === 'generation-unavailable' ||
            phase === 'committed-reload-failed' ||
            phase === 'committed-gen-unavailable') && (
            <Button
              variant="secondary"
              fullWidth
              disabled={isBusyLock}
              onClick={handleManualReadOnlyRetry}
            >
              {phase === 'committed-reload-failed' ||
              phase === 'committed-gen-unavailable' ||
              phase === 'generation-unavailable'
                ? '重新核对状态'
                : '重新读取轮次信息'}
            </Button>
          )}

          <button
            ref={cancelRef}
            type="button"
            className={styles.safeButton}
            disabled={isBusyLock}
            onClick={() => {
              if (!isBusyLock) onClose();
            }}
          >
            {safeButtonLabel}
          </button>

          {(phase === 'ready' || phase === 'refreshing' || phase === 'submitting') && (
            <Button
              variant="danger"
              fullWidth
              busy={phase === 'submitting'}
              disabled={!canConfirm}
              onClick={() => void handleConfirm()}
            >
              确认放弃
            </Button>
          )}
        </div>
      </div>
    </Sheet>
  );
}

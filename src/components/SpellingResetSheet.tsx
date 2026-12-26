import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { getWordSpelling } from '../lib/word-identity';
import type { AbandonSessionResult } from '../services/session-abandon';
import type { SpellingResetPreview, SpellingSelection } from '../types/spelling';
import { AbandonSessionSheet, type AbandonSessionTarget } from './AbandonSessionSheet';
import { Button } from './Button';
import { formatCount } from './format';
import { InlineMessage } from './InlineMessage';
import { Sheet } from './Sheet';
import { Spinner } from './Spinner';
import { Tag } from './Tag';
import styles from './SpellingResetSheet.module.css';

const MAX_PREVIEW_WORDS = 16;
const MAX_PREVIEW_BOOKS = 6;
const MAX_BLOCKED_WORDS_PER_SESSION = 10;

const SELECTION_LABELS: Record<SpellingSelection, string> = {
  daily: '每日拼写',
  randomLearned: '随机已学',
  unpracticed: '未拼写练习',
  incorrect: '错词重练',
  manual: '手动选词',
};

function formatWordbookNames(names: readonly string[]): string {
  if (names.length <= MAX_PREVIEW_BOOKS) {
    return `「${names.join('」、「')}」`;
  }
  const head = names.slice(0, MAX_PREVIEW_BOOKS).join('」、「');
  return `「${head}」等 ${formatCount(names.length)} 个单词本`;
}

export interface SpellingResetSheetProps {
  open: boolean;
  mode: 'single' | 'batch';
  wordLabel?: string;
  sourceBookName?: string;
  loadingPreview: boolean;
  preview: SpellingResetPreview | null;
  previewError: string | null;
  generationExpired: boolean;
  generationUnavailableMessage: string | null;
  notice: string | null;
  busy: boolean;
  confirmDisabled?: boolean;
  onRetryPreview: () => void;
  /**
   * Called after a blocking spelling session is abandoned in-place; MUST invalidate
   * the old reset preview/confirmation and re-run previewSpellingReset (throwing on failure).
   */
  onReloadPreviewAfterAbandon?: (result: AbandonSessionResult) => Promise<void>;
  /** Called when a blocking session was already completed/abandoned/missing externally. */
  onBlockingSessionResolvedExternally?: () => void;
  /** Called if the nested abandon sheet confirms generation-changed. */
  onAbandonGenerationChanged?: (mode: 'pre-commit' | 'post-commit') => void;
  onConfirm: () => void;
  onClose: () => void;
}

export function SpellingResetSheet({
  open,
  mode,
  wordLabel,
  sourceBookName,
  loadingPreview,
  preview,
  previewError,
  generationExpired,
  generationUnavailableMessage,
  notice,
  busy,
  confirmDisabled = false,
  onRetryPreview,
  onReloadPreviewAfterAbandon,
  onBlockingSessionResolvedExternally,
  onAbandonGenerationChanged,
  onConfirm,
  onClose,
}: SpellingResetSheetProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [abandonTarget, setAbandonTarget] = useState<AbandonSessionTarget | null>(null);

  useEffect(() => {
    if (!open) {
      setAbandonTarget(null);
    }
  }, [open]);

  const openAbandonForSession = (sessionId: string) => (event: MouseEvent<HTMLButtonElement>) => {
    event.currentTarget.focus({ preventScroll: true });
    if (busy || loadingPreview || generationExpired) return;
    setAbandonTarget({ kind: 'spelling', sessionId });
  };

  const title = mode === 'single' ? '重置拼写状态' : '批量重置拼写状态';

  const canRenderConfirm =
    !generationExpired &&
    !generationUnavailableMessage &&
    !loadingPreview &&
    !previewError &&
    Boolean(preview?.canReset);

  const showRetryButton =
    !generationExpired &&
    (Boolean(generationUnavailableMessage) ||
      Boolean(previewError) ||
      Boolean(preview && preview.resettableCount > 0 && preview.blockingActiveSessions.length > 0));

  const retryLabel = generationUnavailableMessage
    ? '重新核对'
    : preview?.blockingActiveSessions.length
      ? '重新核对影响范围'
      : '重新读取影响范围';

  const safeButtonLabel = canRenderConfirm || (loadingPreview && !preview) ? '取消' : '关闭';

  const hasRemovedMembersInBlocking = Boolean(
    preview?.blockingActiveSessions.some((session) => session.removedFromSessionWordbookIds.length > 0),
  );

  const previewWords = preview ? preview.resettableWordIds.slice(0, MAX_PREVIEW_WORDS) : [];
  const hiddenWordCount = preview ? Math.max(0, preview.resettableWordIds.length - previewWords.length) : 0;

  const sheetBusy = busy || abandonTarget !== null;

  return (
    <>
    <Sheet
      open={open}
      title={title}
      busy={sheetBusy}
      initialFocus={cancelRef}
      onClose={() => {
        if (!sheetBusy) onClose();
      }}
    >
      <div className={styles.body}>
        {generationExpired ? (
          <InlineMessage tone="error">
            数据已恢复，旧操作未执行。请重新打开页面并核对当前数据后再发起操作。
          </InlineMessage>
        ) : generationUnavailableMessage ? (
          <InlineMessage tone="error">
            无法确认本地数据代次：{generationUnavailableMessage}。本次未执行写入，请关闭旧版页面或稍后重新核对。
          </InlineMessage>
        ) : loadingPreview && !preview ? (
          <div className={styles.loadingWrap} role="status">
            <Spinner size={18} />
            <span>正在核对拼写状态与影响范围…</span>
          </div>
        ) : previewError && !preview ? (
          <InlineMessage tone="error">
            无法读取拼写重置影响范围：{previewError}。在完成真实核对前不能确认重置。
          </InlineMessage>
        ) : preview ? (
          <>
            {notice && <InlineMessage tone="warning">{notice}</InlineMessage>}
            {previewError && (
              <InlineMessage tone="error">
                重新核对影响范围失败：{previewError}。请重新核对后再确认。
              </InlineMessage>
            )}

            {preview.resettableCount === 0 ? (
              <>
                <p className={styles.headline}>所选单词无需重置拼写状态</p>
                <div className={styles.metricsGrid} aria-label="重置影响概览">
                  <div className={styles.metricCard}>
                    <span className={styles.metricLabel}>本次选择</span>
                    <span className={styles.metricValue}>{formatCount(preview.selectedCount)}</span>
                  </div>
                  <div className={styles.metricCard}>
                    <span className={styles.metricLabel}>可重置拼写卡</span>
                    <span className={styles.metricValue}>0</span>
                  </div>
                  <div className={styles.metricCard}>
                    <span className={styles.metricLabel}>无拼写卡</span>
                    <span className={styles.metricValue}>{formatCount(preview.unpracticedCount)}</span>
                  </div>
                </div>
                {preview.missingCount > 0 && (
                  <p className={styles.detailLine}>
                    另有 {formatCount(preview.missingCount)} 个所选单词已不在当前单词本中。
                  </p>
                )}
                <InlineMessage tone="info">
                  所选单词当前均为未拼写状态（没有可清除的拼写学习卡），无需执行重置。已有的历史拼写记录仍会保留。
                </InlineMessage>
              </>
            ) : preview.blockingActiveSessions.length > 0 ? (
              <>
                <p className={styles.headline}>存在进行中的拼写轮次，暂不能重置</p>
                <div className={styles.metricsGrid} aria-label="重置影响概览">
                  <div className={styles.metricCard}>
                    <span className={styles.metricLabel}>本次选择</span>
                    <span className={styles.metricValue}>{formatCount(preview.selectedCount)}</span>
                  </div>
                  <div className={styles.metricCard}>
                    <span className={styles.metricLabel}>可重置拼写卡</span>
                    <span className={styles.metricValue}>{formatCount(preview.resettableCount)}</span>
                  </div>
                  <div className={styles.metricCard}>
                    <span className={styles.metricLabel}>受阻轮次</span>
                    <span className={styles.metricValue}>
                      {formatCount(preview.blockingActiveSessions.length)}
                    </span>
                  </div>
                </div>

                <InlineMessage tone="warning">
                  {hasRemovedMembersInBlocking
                    ? mode === 'single'
                      ? '该单词仍存在于未完成的拼写轮次中。即使该单词已经移出原词本，也需要先处理该轮次（完成或逐个放弃），才能安全重置拼写状态。'
                      : '部分单词仍存在于未完成的拼写轮次中。即使单词已经移出原词本，也需要先处理该轮次（完成或逐个放弃），才能安全重置拼写状态。'
                    : '为保护进行中拼写轮次的作答进度、操作标识及备份一致性，当前暂不支持重置仍在未完成拼写待答队列中的单词。请先完成以下拼写练习，或逐个放弃对应未完成轮次后再重新核对重置。'}
                </InlineMessage>

                <ul className={styles.sessionList} aria-label="受影响的进行中拼写轮次">
                  {preview.blockingActiveSessions.map((session) => {
                    const shownWords = session.blockedWordIds.slice(0, MAX_BLOCKED_WORDS_PER_SESSION);
                    const moreBlocked = session.blockedWordIds.length - shownWords.length;
                    const promptLabel = session.prompt === 'dictation' ? '发音听写' : '中文释义拼写';
                    const selectionLabel = session.selection ? SELECTION_LABELS[session.selection] : '拼写练习';
                    const removedCount = session.removedFromSessionWordbookIds.length;
                    return (
                      <li key={session.sessionId} className={styles.sessionCard}>
                        <div className={styles.sessionHead}>
                          <span className={styles.sessionBook}>
                            来源词本：{session.wordbookName}
                          </span>
                          <Tag tone="warning">
                            {session.includesCurrentWord ? '包含当前待答词' : '包含未作答待办词'}
                          </Tag>
                        </div>
                        <p className={styles.sessionMeta}>
                          {session.studyDate} · {promptLabel} · {selectionLabel} · 已完成{' '}
                          {formatCount(session.position)} / {formatCount(session.queueLength)} 题
                        </p>
                        <p className={styles.sessionMeta}>
                          受阻单词：{shownWords.map((id) => getWordSpelling(id)).join('、')}
                          {moreBlocked > 0 ? ` 等共 ${formatCount(session.blockedWordIds.length)} 词` : ''}
                        </p>
                        {removedCount > 0 && (
                          <p className={styles.sessionMeta}>
                            注：其中{' '}
                            {session.removedFromSessionWordbookIds
                              .slice(0, MAX_BLOCKED_WORDS_PER_SESSION)
                              .map((id) => getWordSpelling(id))
                              .join('、')}
                            {removedCount > MAX_BLOCKED_WORDS_PER_SESSION
                              ? ` 等 ${formatCount(removedCount)} 词`
                              : ''}
                            已移出「{session.wordbookName}」，但该轮次持久断点尚未推进，仍需先处理该轮次。
                          </p>
                        )}
                        {onReloadPreviewAfterAbandon && (
                          <div className={styles.sessionActions}>
                            <Button
                              variant="dangerTint"
                              compact
                              disabled={busy || loadingPreview || generationExpired}
                              aria-label={`放弃此轮（${session.wordbookName} · ${session.studyDate}）`}
                              onClick={openAbandonForSession(session.sessionId)}
                            >
                              放弃此轮
                            </Button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : (
              <>
                <p className={styles.headline}>
                  {mode === 'single'
                    ? `确定重置「${wordLabel ?? getWordSpelling(preview.resettableWordIds[0])}」的拼写状态？`
                    : `确定重置这 ${formatCount(preview.resettableCount)} 个单词的拼写状态？`}
                </p>

                <div className={styles.metricsGrid} aria-label="重置影响概览">
                  <div className={styles.metricCard}>
                    <span className={styles.metricLabel}>本次选择</span>
                    <span className={styles.metricValue}>{formatCount(preview.selectedCount)}</span>
                  </div>
                  <div className={styles.metricCard}>
                    <span className={styles.metricLabel}>可重置拼写卡</span>
                    <span className={styles.metricValue}>{formatCount(preview.resettableCount)}</span>
                  </div>
                  <div className={styles.metricCard}>
                    <span className={styles.metricLabel}>无卡无需重置</span>
                    <span className={styles.metricValue}>{formatCount(preview.unpracticedCount)}</span>
                  </div>
                </div>

                {preview.missingCount > 0 && (
                  <p className={styles.detailLine}>
                    注：有 {formatCount(preview.missingCount)} 个所选单词已不在当前单词本中，已自动排除。
                  </p>
                )}

                {mode === 'batch' && previewWords.length > 0 && (
                  <div className={styles.wordPreviewBox}>
                    <span className={styles.sectionLabel}>将重置当前拼写状态的单词</span>
                    <ul className={styles.wordList} aria-label="将重置拼写状态的单词">
                      {previewWords.map((id) => (
                        <li key={id}>{getWordSpelling(id)}</li>
                      ))}
                      {hiddenWordCount > 0 && (
                        <li className={styles.moreWordsHint}>
                          …等共 {formatCount(preview.resettableCount)} 个单词
                        </li>
                      )}
                    </ul>
                  </div>
                )}

                {mode === 'batch' ? (
                  preview.sharedOtherWordbooks.length > 0 ? (
                    <InlineMessage tone="warning">
                      跨单词本同步重置：这些单词同时属于
                      {formatWordbookNames(preview.sharedOtherWordbooks.map((book) => book.name))}
                      （共涉及 {formatCount(preview.affectedWordbooks.length)} 个单词本），确认后其他单词本中的拼写状态也会同步重置。
                    </InlineMessage>
                  ) : (
                    <p className={styles.detailLine}>
                      受影响单词本：仅当前单词本「{preview.sourceWordbookName ?? sourceBookName ?? ''}」。
                    </p>
                  )
                ) : preview.affectedWordbooks.length > 1 ? (
                  <InlineMessage tone="warning">
                    跨单词本同步重置：该词同时属于
                    {formatWordbookNames(preview.affectedWordbooks.map((book) => book.name))}
                    （共 {formatCount(preview.affectedWordbooks.length)} 个单词本），所有单词本中的当前拼写状态都会同步重置。
                  </InlineMessage>
                ) : preview.affectedWordbooks.length === 1 ? (
                  <p className={styles.detailLine}>
                    受影响单词本：「{preview.affectedWordbooks[0].name}」。
                  </p>
                ) : (
                  <p className={styles.detailLine}>
                    该词当前不属于任何单词本，仅清除其全局当前拼写状态。
                  </p>
                )}

                <p className={styles.detailLine}>
                  将清除当前拼写熟练度、连续无提示拼对次数和拼写 FSRS 复习安排，恢复为未拼写状态。下次拼写将按新拼写卡重新积累熟练度。
                </p>

                <InlineMessage tone="info">
                  历史拼写记录、正确率与有效时长、当日已完成拼写计数、背诵进度与记录、今日巩固记录、个人笔记及单词本成员关系均完整保留。此操作无法直接撤销。
                </InlineMessage>
              </>
            )}
          </>
        ) : null}

        {/* Keep the safe cancel/close button persistently mounted so initialFocus is preserved across preview state transitions. */}
        <div className={styles.actions}>
          {showRetryButton && (
            <Button
              variant="secondary"
              fullWidth
              busy={loadingPreview}
              disabled={sheetBusy}
              onClick={onRetryPreview}
            >
              {retryLabel}
            </Button>
          )}
          <button
            ref={cancelRef}
            type="button"
            className={styles.safeButton}
            disabled={sheetBusy}
            onClick={() => {
              if (!sheetBusy) onClose();
            }}
          >
            {safeButtonLabel}
          </button>
          {canRenderConfirm && (
            <Button
              variant="danger"
              fullWidth
              busy={busy}
              disabled={sheetBusy || loadingPreview || confirmDisabled}
              onClick={onConfirm}
            >
              确认重置拼写状态
            </Button>
          )}
        </div>
      </div>
    </Sheet>

    {onReloadPreviewAfterAbandon && (
      <AbandonSessionSheet
        target={abandonTarget}
        expectedGeneration={preview?.generation}
        onAbandoned={async (result) => {
          await onReloadPreviewAfterAbandon(result);
        }}
        onSessionResolvedExternally={() => {
          onBlockingSessionResolvedExternally?.();
        }}
        onGenerationChanged={(changeMode) => {
          onAbandonGenerationChanged?.(changeMode);
        }}
        onClose={() => setAbandonTarget(null)}
      />
    )}
    </>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { EmptyState } from '../components/EmptyState';
import {
  bookPath,
  describeError,
  formatCount,
  formatPreviewInterval,
  recallRatingLabel,
  recallTaskLabel,
  splitLines,
  studyPath,
  studySummaryPath,
  tagLabel,
  wordPath,
} from '../components/format';
import { Icon } from '../components/Icon';
import { InlineMessage } from '../components/InlineMessage';
import { NavBar } from '../components/NavBar';
import { ProgressBar } from '../components/ProgressBar';
import { PronounceButtons } from '../components/PronounceButtons';
import { Spinner } from '../components/Spinner';
import { Tag } from '../components/Tag';
import { useToast } from '../components/Toast';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { usePresentationTimer } from '../hooks/usePresentationTimer';
import { useSettings } from '../hooks/useSettings';
import { useWordbooks } from '../hooks/useWordbooks';
import { now } from '../lib/clock';
import { getWordDetails, type WordDetails } from '../services/dictionary';
import { RecallError } from '../services/recall-queue';
import {
  getRecallSession,
  rateRecall,
  resumeRecallSession,
  startRecallSession,
  type RecallSessionView,
} from '../services/recall-sessions';
import { getActiveWordbook } from '../services/wordbooks';
import type { RecallRating, RecallTask, WordId } from '../types';
import styles from './RecallStudyPage.module.css';

const RATING_ORDER: readonly RecallRating[] = ['Again', 'Hard', 'Good', 'Easy'];

async function callWithSettingsRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err: unknown) {
    if (err instanceof RecallError && err.code === 'settings-changed') {
      return fn();
    }
    throw err;
  }
}

function renderMeaningLine(line: string, index: number, className: string) {
  const match = /^([a-z]{1,5}\.)\s+(.+)$/i.exec(line);
  if (match) {
    return (
      <p key={`${index}-${line}`} className={className}>
        <span className={styles.posPrefix}>{match[1]}</span>
        <span>{match[2]}</span>
      </p>
    );
  }
  return (
    <p key={`${index}-${line}`} className={className}>
      {line}
    </p>
  );
}

function fallbackWordSpelling(wordId: WordId): string {
  return wordId.startsWith('word:v1:') ? wordId.slice('word:v1:'.length) : wordId;
}

function countPendingByTask(
  queue: ReadonlyArray<{ wordId: WordId; task: RecallTask }>,
  position: number,
): Record<RecallTask, number> {
  const sets: Record<RecallTask, Set<WordId>> = {
    new: new Set(),
    review: new Set(),
    earlyReview: new Set(),
  };
  for (let i = position; i < queue.length; i += 1) {
    const item = queue[i];
    if (item) {
      sets[item.task].add(item.wordId);
    }
  }
  return {
    new: sets.new.size,
    review: sets.review.size,
    earlyReview: sets.earlyReview.size,
  };
}

export function RecallStudyPage() {
  const { sessionId: rawSessionId } = useParams();
  const sessionId = rawSessionId ? rawSessionId : undefined;
  const navigate = useNavigate();
  const { settings } = useSettings();
  const { view: dictView } = useDictionaryStatus();
  const { active, selectActive } = useWordbooks();
  const { showToast } = useToast();

  const [sessionView, setSessionView] = useState<RecallSessionView | null>(null);
  const [loading, setLoading] = useState(true);
  const [noTasks, setNoTasks] = useState(false);
  const [noActiveBook, setNoActiveBook] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [details, setDetails] = useState<WordDetails | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [switchingBook, setSwitchingBook] = useState(false);

  const submittingRef = useRef(false);
  const resumingRef = useRef(false);
  const switchingBookRef = useRef(false);
  const loadSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const aliveRef = useRef(true);
  const loadedSessionIdRef = useRef<string | null>(null);
  const lastOperationIdRef = useRef<string | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const currentOperationId =
    sessionView?.state === 'ready' ? sessionView.current.operationId : null;
  const currentWordId =
    sessionView?.state === 'ready' ? sessionView.current.wordId : null;

  const timer = usePresentationTimer({
    operationId: currentOperationId,
    paused: submitting,
  });

  // Reset reveal state whenever the presented card operation changes
  useEffect(() => {
    if (lastOperationIdRef.current !== currentOperationId) {
      lastOperationIdRef.current = currentOperationId;
      setRevealed(false);
      setSubmitError(null);
    }
  }, [currentOperationId]);

  const applySessionView = useCallback(
    (next: RecallSessionView) => {
      loadedSessionIdRef.current = next.session.id;
      setSessionView(next);
      setNoTasks(false);
      setNoActiveBook(false);
      setNotFound(false);
      setLoadError(null);
      if (next.state === 'completed') {
        void navigate(studySummaryPath(next.session.id), { replace: true });
      }
    },
    [navigate],
  );

  const loadSession = useCallback(
    async (targetSessionId: string | undefined) => {
      const seq = ++loadSeqRef.current;
      setLoading(true);
      setLoadError(null);
      setNoTasks(false);
      setNoActiveBook(false);
      setNotFound(false);

      try {
        if (targetSessionId) {
          const loaded = await callWithSettingsRetry(() =>
            getRecallSession(targetSessionId),
          );
          if (!aliveRef.current || seq !== loadSeqRef.current) return;
          applySessionView(loaded);
          setLoading(false);
          return;
        }

        const currentBook = await getActiveWordbook();
        if (!aliveRef.current || seq !== loadSeqRef.current) return;
        if (!currentBook) {
          setSessionView(null);
          setNoActiveBook(true);
          setLoading(false);
          return;
        }

        const started = await callWithSettingsRetry(() =>
          startRecallSession(currentBook.id),
        );
        if (!aliveRef.current || seq !== loadSeqRef.current) return;
        if (!started) {
          setSessionView(null);
          setNoTasks(true);
          setLoading(false);
          return;
        }

        applySessionView(started);
        setLoading(false);
        if (started.state !== 'completed') {
          void navigate(studyPath(started.session.id), { replace: true });
        }
      } catch (err: unknown) {
        if (!aliveRef.current || seq !== loadSeqRef.current) return;
        if (err instanceof RecallError && err.code === 'session-not-found') {
          setSessionView(null);
          setNotFound(true);
        } else {
          setLoadError(describeError(err));
        }
        setLoading(false);
      }
    },
    [applySessionView, navigate],
  );

  useEffect(() => {
    if (sessionId && loadedSessionIdRef.current === sessionId) {
      return;
    }
    void loadSession(sessionId);
  }, [sessionId, loadSession]);

  // Fetch word details for current ready presentation (and refresh silently on dictionary updates)
  useEffect(() => {
    if (!currentWordId) {
      detailSeqRef.current += 1;
      setDetails(null);
      setDetailsLoading(false);
      return;
    }

    const seq = ++detailSeqRef.current;
    const isSameWord = details?.wordId === currentWordId;
    if (!isSameWord) {
      setDetailsLoading(true);
    }

    void getWordDetails(currentWordId).then(
      (result) => {
        if (!aliveRef.current || seq !== detailSeqRef.current) return;
        setDetails(result);
        setDetailsLoading(false);
      },
      () => {
        if (!aliveRef.current || seq !== detailSeqRef.current) return;
        setDetails(null);
        setDetailsLoading(false);
      },
    );
    // Intentionally exclude `details` to avoid loop; refresh on wordId or dictionary version change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentWordId, dictView.activeVersion]);

  const reloadCurrentSession = useCallback(
    async (id: string) => {
      const refreshed = await callWithSettingsRetry(() => getRecallSession(id));
      if (!aliveRef.current) return;
      applySessionView(refreshed);
    },
    [applySessionView],
  );

  const handleRate = async (rating: RecallRating) => {
    if (
      !sessionView ||
      sessionView.state !== 'ready' ||
      submitting ||
      submittingRef.current
    ) {
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);

    const activeDurationMs = timer.snapshotAndPause();
    const targetSessionId = sessionView.session.id;
    const targetOpId = sessionView.current.operationId;

    try {
      await rateRecall({
        sessionId: targetSessionId,
        operationId: targetOpId,
        rating,
        activeDurationMs,
      });
      if (!aliveRef.current) return;
      await reloadCurrentSession(targetSessionId);
    } catch (err: unknown) {
      if (!aliveRef.current) return;
      if (err instanceof RecallError) {
        if (
          err.code === 'stale-operation' ||
          err.code === 'settings-changed' ||
          err.code === 'book-changed'
        ) {
          showToast(describeError(err));
          try {
            await reloadCurrentSession(targetSessionId);
          } catch (reloadErr: unknown) {
            if (aliveRef.current) {
              setSubmitError(describeError(reloadErr));
            }
          }
        } else if (err.code === 'session-not-found') {
          setSessionView(null);
          setNotFound(true);
        } else {
          setSubmitError(describeError(err));
        }
      } else {
        setSubmitError(describeError(err));
      }
    } finally {
      submittingRef.current = false;
      if (aliveRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handleResumeContinuation = async () => {
    if (
      !sessionView ||
      sessionView.state !== 'awaiting-continuation' ||
      resuming ||
      resumingRef.current
    ) {
      return;
    }
    resumingRef.current = true;
    setResuming(true);
    setSubmitError(null);
    const targetSessionId = sessionView.session.id;

    try {
      const next = await callWithSettingsRetry(() =>
        resumeRecallSession(targetSessionId),
      );
      if (!aliveRef.current) return;
      applySessionView(next);
    } catch (err: unknown) {
      if (!aliveRef.current) return;
      if (err instanceof RecallError && err.code === 'session-not-found') {
        setSessionView(null);
        setNotFound(true);
      } else {
        setSubmitError(describeError(err));
      }
    } finally {
      resumingRef.current = false;
      if (aliveRef.current) {
        setResuming(false);
      }
    }
  };

  const handleSwitchBackToBook = async () => {
    if (
      !sessionView ||
      sessionView.state !== 'book-changed' ||
      switchingBook ||
      switchingBookRef.current
    ) {
      return;
    }
    switchingBookRef.current = true;
    setSwitchingBook(true);
    setSubmitError(null);

    try {
      await selectActive(sessionView.session.wordbookId);
      if (!aliveRef.current) return;
      await reloadCurrentSession(sessionView.session.id);
    } catch (err: unknown) {
      if (aliveRef.current) {
        setSubmitError(describeError(err));
      }
    } finally {
      switchingBookRef.current = false;
      if (aliveRef.current) {
        setSwitchingBook(false);
      }
    }
  };

  const pendingCounts = useMemo(() => {
    if (!sessionView) {
      return { new: 0, review: 0, earlyReview: 0 };
    }
    return countPendingByTask(
      sessionView.session.queue,
      sessionView.session.position,
    );
  }, [sessionView]);

  const previewMap = useMemo(() => {
    const map = new Map<RecallRating, string>();
    if (sessionView?.state !== 'ready') {
      return map;
    }
    const referenceMs = +now();
    for (const entry of sessionView.current.preview) {
      map.set(entry.rating, formatPreviewInterval(entry.fsrs, referenceMs));
    }
    return map;
  }, [sessionView]);

  const navTrailing = (
    <Button
      variant="plain"
      compact
      onClick={() => void navigate('/')}
    >
      返回首页
    </Button>
  );

  if (loading) {
    return (
      <>
        <NavBar title="背单词" fallbackPath="/" trailing={navTrailing} />
        <div className={styles.page}>
          <div className={styles.loadingWrap}>
            <Spinner size={20} />
            <span>正在准备学习会话…</span>
          </div>
        </div>
      </>
    );
  }

  if (loadError) {
    return (
      <>
        <NavBar title="背单词" fallbackPath="/" trailing={navTrailing} />
        <div className={styles.page}>
          <InlineMessage tone="error">{loadError}</InlineMessage>
          <div className={styles.stateActions}>
            <Button onClick={() => void loadSession(sessionId)}>重试</Button>
            <Button variant="secondary" onClick={() => void navigate('/')}>
              返回首页
            </Button>
          </div>
        </div>
      </>
    );
  }

  if (noActiveBook) {
    return (
      <>
        <NavBar title="背单词" fallbackPath="/" />
        <div className={styles.page}>
          <EmptyState
            icon="book"
            title="尚未选择单词本"
            description="请先在首页创建或选择一个单词本，再开始背单词。"
            actions={
              <Button onClick={() => void navigate('/')}>返回首页</Button>
            }
          />
        </div>
      </>
    );
  }

  if (notFound) {
    return (
      <>
        <NavBar title="背单词" fallbackPath="/" />
        <div className={styles.page}>
          <EmptyState
            icon="warning"
            title="找不到该学习会话"
            description="该学习会话不存在，请返回首页重新开始学习。"
            actions={
              <Button onClick={() => void navigate('/')}>返回首页</Button>
            }
          />
        </div>
      </>
    );
  }

  if (noTasks || !sessionView) {
    return (
      <>
        <NavBar title="背单词" fallbackPath="/" />
        <div className={styles.page}>
          <EmptyState
            icon="check"
            title="当前暂无可背诵任务"
            description="当前单词本在今日计划与到期范围内没有待背诵的单词。你可以返回首页调整计划，或前往词表选择指定单词学习、主动提前复习。"
            actions={
              <>
                <Button onClick={() => void navigate('/')}>返回首页</Button>
                {active && (
                  <Button
                    variant="secondary"
                    onClick={() => void navigate(bookPath(active.id))}
                  >
                    前往词表自选学习
                  </Button>
                )}
              </>
            }
          />
        </div>
      </>
    );
  }

  const { session, source, state } = sessionView;

  if (state === 'awaiting-continuation') {
    return (
      <>
        <NavBar title="背单词" fallbackPath="/" trailing={navTrailing} />
        <div className={styles.page}>
          <Card className={styles.stateCard}>
            <div className={styles.stateIconWrap}>
              <Icon name="clock" size={28} />
            </div>
            <h1 className={styles.stateTitle}>还剩最后 1 个词待巩固</h1>
            <p className={styles.stateDesc}>
              为避免同一个单词连续出现，本轮学习已暂停（已作答 {formatCount(session.position)} 次）。准备好后点击下方按钮继续巩固该单词。
            </p>
            {submitError && <InlineMessage tone="error">{submitError}</InlineMessage>}
            <div className={styles.stateActions}>
              <Button
                fullWidth
                busy={resuming}
                onClick={() => void handleResumeContinuation()}
              >
                继续巩固
              </Button>
              <Button
                variant="secondary"
                fullWidth
                disabled={resuming}
                onClick={() => void navigate('/')}
              >
                稍后继续，返回首页
              </Button>
            </div>
          </Card>
        </div>
      </>
    );
  }

  if (state === 'book-changed') {
    return (
      <>
        <NavBar title="背单词" fallbackPath="/" trailing={navTrailing} />
        <div className={styles.page}>
          <Card className={styles.stateCard}>
            <div className={styles.stateIconWrap}>
              <Icon name="book" size={28} />
            </div>
            <h1 className={styles.stateTitle}>当前单词本已切换</h1>
            <p className={styles.stateDesc}>
              本轮学习会话属于另一个单词本，学习断点已保留。你可以切回原单词本继续，或返回首页学习当前单词本。
            </p>
            {submitError && <InlineMessage tone="error">{submitError}</InlineMessage>}
            <div className={styles.stateActions}>
              <Button
                fullWidth
                busy={switchingBook}
                onClick={() => void handleSwitchBackToBook()}
              >
                切回原单词本并继续
              </Button>
              <Button
                variant="secondary"
                fullWidth
                disabled={switchingBook}
                onClick={() => void navigate('/')}
              >
                返回首页
              </Button>
            </div>
          </Card>
        </div>
      </>
    );
  }

  if (state === 'scope-changed') {
    return (
      <>
        <NavBar title="背单词" fallbackPath="/" trailing={navTrailing} />
        <div className={styles.page}>
          <Card className={styles.stateCard}>
            <div className={styles.stateIconWrap}>
              <Icon name="sliders" size={28} />
            </div>
            <h1 className={styles.stateTitle}>复习范围设置已变更</h1>
            <p className={styles.stateDesc}>
              本轮会话的范围为「
              {session.scope === 'allWordbooks'
                ? '复习所有单词本的到期单词'
                : '仅当前单词本'}
              」，与当前设置不一致。原断点已保留，可前往设置调整，或返回首页按新范围继续。
            </p>
            <div className={styles.stateActions}>
              <Button fullWidth onClick={() => void navigate('/settings')}>
                前往设置
              </Button>
              <Button
                variant="secondary"
                fullWidth
                onClick={() => void navigate('/')}
              >
                返回首页
              </Button>
            </div>
          </Card>
        </div>
      </>
    );
  }

  if (state === 'book-deleted') {
    return (
      <>
        <NavBar title="背单词" fallbackPath="/" trailing={navTrailing} />
        <div className={styles.page}>
          <Card className={styles.stateCard}>
            <div className={styles.stateIconWrap}>
              <Icon name="warning" size={28} />
            </div>
            <h1 className={styles.stateTitle}>起始单词本已删除</h1>
            <p className={styles.stateDesc}>
              该会话所属的起始单词本已被删除，已提交的评分历史与学习进度均已保留。你可以查看本轮总结，或返回首页选择其他单词本继续学习。
            </p>
            <div className={styles.stateActions}>
              <Button
                fullWidth
                onClick={() => void navigate(studySummaryPath(session.id))}
              >
                查看本轮总结
              </Button>
              <Button
                variant="secondary"
                fullWidth
                onClick={() => void navigate('/')}
              >
                返回首页
              </Button>
            </div>
          </Card>
        </div>
      </>
    );
  }

  if (sessionView.state !== 'ready') {
    return (
      <>
        <NavBar title="背单词" fallbackPath="/" trailing={navTrailing} />
        <div className={styles.page}>
          <Card className={styles.stateCard}>
            <div className={styles.stateIconWrap}>
              <Icon name="check" size={28} />
            </div>
            <h1 className={styles.stateTitle}>本轮学习已完成</h1>
            <p className={styles.stateDesc}>正在前往学习总结…</p>
            <div className={styles.stateActions}>
              <Button
                fullWidth
                onClick={() => void navigate(studySummaryPath(session.id), { replace: true })}
              >
                查看学习总结
              </Button>
              <Button
                variant="secondary"
                fullWidth
                onClick={() => void navigate('/')}
              >
                返回首页
              </Button>
            </div>
          </Card>
        </div>
      </>
    );
  }

  // sessionView.state === 'ready'
  const current = sessionView.current;
  const wordText = details?.word ?? fallbackWordSpelling(current.wordId);
  const dict = details?.dictionary ?? null;
  const custom = details?.custom ?? null;
  const note = details?.note ?? null;

  const headerPhonetic = custom?.phonetic?.trim() || dict?.phonetic || '';
  const dictTranslations = dict ? splitLines(dict.translation) : [];
  const dictDefinitions = dict ? splitLines(dict.definition) : [];
  const dictPos = dict?.partOfSpeech.trim() ?? '';
  const dictInflections = dict?.inflections ?? [];
  const hasTags =
    Boolean(dict?.tags.length) ||
    Boolean(dict && dict.collins > 0) ||
    Boolean(dict?.oxford);

  const customTranslations = custom ? splitLines(custom.translation) : [];
  const customDefinitions = custom?.definition ? splitLines(custom.definition) : [];
  const customPos = custom?.partOfSpeech?.trim() ?? '';
  const customHasContent =
    customTranslations.length > 0 ||
    customDefinitions.length > 0 ||
    Boolean(customPos);

  const noteExamples = note?.examples.filter((item) => item.trim()) ?? [];
  const hasNoteContent = Boolean(
    note && (note.text.trim().length > 0 || noteExamples.length > 0),
  );

  const hasAnyMeaning =
    customHasContent ||
    dictTranslations.length > 0 ||
    dictDefinitions.length > 0 ||
    Boolean(dictPos) ||
    dictInflections.length > 0 ||
    hasTags;

  const taskTone =
    current.task === 'new'
      ? 'primary'
      : current.task === 'earlyReview'
        ? 'warning'
        : 'default';

  const sourceBadge =
    source === 'selected'
      ? '指定词学习'
      : source === 'earlyReview'
        ? '主动提前复习'
        : session.scope === 'allWordbooks'
          ? '跨词本复习'
          : null;

  return (
    <>
      <NavBar title="背单词" fallbackPath="/" trailing={navTrailing} />

      <div className={styles.page}>
        <section className={styles.progressSection} aria-label="学习进度">
          <div className={styles.progressTop}>
            <div className={styles.badges}>
              <Tag tone={taskTone}>{recallTaskLabel(current.task)}</Tag>
              {sourceBadge && <Tag>{sourceBadge}</Tag>}
            </div>
            <span className={styles.progressFraction}>
              已答 {formatCount(session.position)} / {formatCount(session.queue.length)}
            </span>
          </div>

          <ProgressBar
            value={session.position}
            max={Math.max(1, session.queue.length)}
            label="本轮背诵进度"
          />

          <div className={styles.remainingRow}>
            <span>剩余新词 {formatCount(pendingCounts.new)}</span>
            <span>剩余复习 {formatCount(pendingCounts.review)}</span>
            {pendingCounts.earlyReview > 0 && (
              <span>剩余提前复习 {formatCount(pendingCounts.earlyReview)}</span>
            )}
          </div>
        </section>

        {submitError && <InlineMessage tone="error">{submitError}</InlineMessage>}

        <Card className={styles.flashcard}>
          <div className={styles.frontBlock}>
            <h1 className={styles.word}>{wordText}</h1>

            {headerPhonetic && (
              <div className={styles.phoneticRow}>
                <span className={styles.phoneticLabel}>音标</span>
                <span>/{headerPhonetic}/</span>
              </div>
            )}

            <div className={styles.pronounceWrap}>
              <PronounceButtons
                word={wordText}
                preferredAccent={settings?.pronunciation ?? 'en-GB'}
              />
            </div>
          </div>

          {!revealed ? (
            <div className={styles.revealPrompt}>
              <p className={styles.revealHint}>回忆词义后点击展开释义与个人笔记</p>
              <Button
                fullWidth
                onClick={() => setRevealed(true)}
                className={styles.revealBtn}
              >
                显示释义
              </Button>
            </div>
          ) : (
            <div className={styles.meaningSection} role="region" aria-label="词条释义">
              {detailsLoading && !details ? (
                <div className={styles.loadingInline}>
                  <Spinner size={16} />
                  <span>正在加载释义…</span>
                </div>
              ) : (
                <>
                  {custom && customHasContent && (
                    <div className={styles.meaningBlock}>
                      <div className={styles.blockHeader}>
                        <span className={styles.blockLabel}>自定义释义</span>
                        <Tag tone="primary">自定义</Tag>
                      </div>
                      {customPos && <p className={styles.line}>{customPos}</p>}
                      {customTranslations.map((line, i) => (
                        <p key={`ct-${i}-${line}`} className={styles.line}>
                          {line}
                        </p>
                      ))}
                      {customDefinitions.map((line, i) => (
                        <p key={`cd-${i}-${line}`} className={styles.enLine}>
                          {line}
                        </p>
                      ))}
                    </div>
                  )}

                  {dictTranslations.length > 0 && (
                    <div className={styles.meaningBlock}>
                      <span className={styles.blockLabel}>中文释义</span>
                      <div className={styles.lines}>
                        {dictTranslations.map((line, i) =>
                          renderMeaningLine(line, i, styles.line),
                        )}
                      </div>
                    </div>
                  )}

                  {dictDefinitions.length > 0 && (
                    <div className={styles.meaningBlock}>
                      <span className={styles.blockLabel}>英文释义</span>
                      <div className={styles.lines}>
                        {dictDefinitions.map((line, i) =>
                          renderMeaningLine(line, i, styles.enLine),
                        )}
                      </div>
                    </div>
                  )}

                  {dictPos && (
                    <div className={styles.meaningBlock}>
                      <span className={styles.blockLabel}>词性</span>
                      <p className={styles.line}>{dictPos}</p>
                    </div>
                  )}

                  {dictInflections.length > 0 && (
                    <div className={styles.meaningBlock}>
                      <span className={styles.blockLabel}>词形变化</span>
                      <div className={styles.inflections}>
                        {dictInflections.map((inf, idx) => (
                          <span
                            key={`${inf.label}-${inf.form}-${idx}`}
                            className={styles.inflectionChip}
                          >
                            <span className={styles.inflectionLabel}>{inf.label}：</span>
                            <span className={styles.inflectionForm}>{inf.form}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {hasTags && dict && (
                    <div className={styles.tagsRow}>
                      {dict.tags.map((tag) => (
                        <Tag
                          key={tag}
                          tone={tag.toLowerCase() === 'ky' ? 'primary' : 'default'}
                        >
                          {tagLabel(tag)}
                        </Tag>
                      ))}
                      {dict.collins > 0 && <Tag>柯林斯 {dict.collins} 星</Tag>}
                      {dict.oxford && <Tag>牛津核心词</Tag>}
                    </div>
                  )}

                  {!hasAnyMeaning && (
                    <p className={styles.emptyMeaning}>暂无释义</p>
                  )}

                  {hasNoteContent && note && (
                    <div className={styles.noteBox}>
                      <span className={styles.blockLabel}>我的笔记</span>
                      {note.text.trim() && (
                        <p className={styles.noteText}>{note.text}</p>
                      )}
                      {noteExamples.length > 0 && (
                        <ul className={styles.examples}>
                          {noteExamples.map((ex, idx) => (
                            <li key={`${idx}-${ex}`} className={styles.exampleItem}>
                              {ex}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  <div className={styles.detailLinkRow}>
                    <Button
                      variant="plain"
                      compact
                      onClick={() => void navigate(wordPath(current.wordId))}
                    >
                      查看完整词条与历史
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}
        </Card>

        {revealed && !(detailsLoading && !details) && (
          <section
            className={styles.ratingBar}
            aria-label="记忆程度评分"
          >
            {RATING_ORDER.map((rating) => {
              const interval = previewMap.get(rating) ?? '—';
              const toneClass =
                rating === 'Again'
                  ? styles.rateAgain
                  : rating === 'Hard'
                    ? styles.rateHard
                    : rating === 'Good'
                      ? styles.rateGood
                      : styles.rateEasy;

              return (
                <button
                  key={rating}
                  type="button"
                  disabled={submitting}
                  aria-busy={submitting || undefined}
                  className={`${styles.rateBtn} ${toneClass}`}
                  onClick={() => void handleRate(rating)}
                >
                  <span className={styles.rateLabel}>{recallRatingLabel(rating)}</span>
                  <span className={styles.rateInterval}>{interval}</span>
                </button>
              );
            })}
          </section>
        )}
      </div>
    </>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getWordSpelling } from '../lib/word-identity';
import { getWordDetails, type WordDetails } from '../services/dictionary';
import type { WordId } from '../types';
import { Button } from './Button';
import { describeError, splitLines } from './format';
import { ResponsivePanel } from './ResponsivePanel';
import { Tag } from './Tag';
import styles from './StudyPractice.module.css';

const PAGE_SIZE = 20;

type BriefStatus =
  | { status: 'loading'; version: string | null }
  | { status: 'ready'; version: string | null; translation: string }
  | { status: 'error'; version: string | null; message: string };

function extractBriefTranslation(details: WordDetails | null): string {
  const customLines = details?.custom?.translation ? splitLines(details.custom.translation) : [];
  if (customLines.length > 0) return customLines[0];
  const dictLines = details?.dictionary?.translation ? splitLines(details.dictionary.translation) : [];
  if (dictLines.length > 0) return dictLines[0];
  return '';
}

export function RecallWorkspace({
  answered,
  current,
  unansweredCount,
  isCurrentRevealed,
  dictionaryVersion,
  onOpenWordDetail,
  children,
  onExit,
  total,
}: {
  answered: WordId[];
  current: WordId;
  unansweredCount?: number;
  isCurrentRevealed?: boolean;
  dictionaryVersion?: string | null;
  onOpenWordDetail?: (wordId: WordId) => void;
  total: number;
  children: ReactNode;
  onExit: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const [briefMap, setBriefMap] = useState<ReadonlyMap<WordId, BriefStatus>>(() => new Map());
  const trigger = useRef<HTMLButtonElement>(null);
  const inFlightRef = useRef<Set<string>>(new Set());
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const versionKey = dictionaryVersion ?? null;
  const prior = useMemo(() => [...new Set(answered)].reverse(), [answered]);
  const visiblePrior = useMemo(() => prior.slice(0, visibleLimit), [prior, visibleLimit]);
  const remainingUnanswered = unansweredCount ?? Math.max(0, total - answered.length - 1);

  const loadBriefForWord = useCallback(
    (wordId: WordId, targetVersion: string | null) => {
      const key = `${wordId}::${targetVersion ?? ''}`;
      if (inFlightRef.current.has(key)) return;
      inFlightRef.current.add(key);

      setBriefMap((prev) => {
        const next = new Map(prev);
        next.set(wordId, { status: 'loading', version: targetVersion });
        return next;
      });

      void getWordDetails(wordId).then(
        (details) => {
          inFlightRef.current.delete(key);
          if (!aliveRef.current) return;
          const translation = extractBriefTranslation(details);
          setBriefMap((prev) => {
            const next = new Map(prev);
            next.set(wordId, { status: 'ready', version: targetVersion, translation });
            return next;
          });
        },
        (err: unknown) => {
          inFlightRef.current.delete(key);
          if (!aliveRef.current) return;
          setBriefMap((prev) => {
            const next = new Map(prev);
            next.set(wordId, {
              status: 'error',
              version: targetVersion,
              message: describeError(err),
            });
            return next;
          });
        },
      );
    },
    [],
  );

  // Lazy-load brief translations on demand ONLY when the round list panel is open
  // and ONLY for answered words that are not masked as the current unrevealed card.
  useEffect(() => {
    if (!open) return;
    for (const id of visiblePrior) {
      if (id === current && !isCurrentRevealed) continue;
      const existing = briefMap.get(id);
      if (existing && existing.version === versionKey) continue;
      loadBriefForWord(id, versionKey);
    }
  }, [open, visiblePrior, current, isCurrentRevealed, versionKey, briefMap, loadBriefForWord]);

  function close() {
    setOpen(false);
  }

  return (
    <div className={styles.workspace}>
      <div className={styles.lesson}>
        <header className={styles.lessonHeader}>
          <Button variant="plain" compact aria-label="返回首页" onClick={onExit}>
            ‹ 退出
          </Button>
          <span>
            已答 {answered.length} / {total}
          </span>
          <button
            ref={trigger}
            type="button"
            className={styles.toggle}
            onClick={() => (open ? close() : setOpen(true))}
            aria-expanded={open}
          >
            {open ? '收起词表' : '词表'}
          </button>
        </header>
        {children}
      </div>
      {open && (
        <>
          <div data-panel-scrim="" className={styles.scrim} onClick={close} />
          <ResponsivePanel
            className={styles.roundList}
            label="本轮词表"
            trigger={trigger}
            onClose={close}
          >
            <div className={styles.progressTop}>
              <h2>本轮词表</h2>
              <Button variant="plain" compact onClick={close}>
                关闭
              </Button>
            </div>

            <h3>当前</h3>
            <div className={styles.currentWordItem}>
              <strong>{getWordSpelling(current)}</strong>
              <Tag tone="primary">{isCurrentRevealed ? '已翻面' : '当前待答'}</Tag>
            </div>
            {!isCurrentRevealed && (
              <p className={styles.roundListHint}>当前卡片翻面后才显示释义。</p>
            )}

            <h3>已答过的词 · {prior.length}</h3>
            {prior.length === 0 ? (
              <p className={styles.roundListHint}>完成评分后，已答过的词会显示在这里。</p>
            ) : (
              <>
                <ul className={styles.answeredList}>
                  {visiblePrior.map((id) => {
                    const maskedAsCurrent = id === current && !isCurrentRevealed;
                    const brief = maskedAsCurrent ? undefined : briefMap.get(id);
                    return (
                      <li key={id} className={styles.answeredItem}>
                        <div className={styles.answeredItemHead}>
                          <span className={styles.answeredWord}>{getWordSpelling(id)}</span>
                          {maskedAsCurrent ? (
                            <Tag tone="warning">当前题目</Tag>
                          ) : (
                            onOpenWordDetail && (
                              <Button
                                variant="plain"
                                compact
                                onClick={() => onOpenWordDetail(id)}
                              >
                                查看词条
                              </Button>
                            )
                          )}
                        </div>
                        {maskedAsCurrent ? (
                          <p className={styles.roundListHint}>
                            正在作答本词，翻面后可查看释义与词条。
                          </p>
                        ) : !brief || brief.status === 'loading' ? (
                          <p className={styles.roundListHint}>正在读取释义…</p>
                        ) : brief.status === 'error' ? (
                          <div className={styles.briefErrorRow}>
                            <span className={styles.briefErrorText}>释义读取失败</span>
                            <Button
                              variant="plain"
                              compact
                              onClick={() => loadBriefForWord(id, versionKey)}
                            >
                              重试
                            </Button>
                          </div>
                        ) : (
                          <p className={styles.briefMeaning}>
                            {brief.translation || '暂无释义'}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {prior.length > visibleLimit && (
                  <Button
                    variant="secondary"
                    compact
                    fullWidth
                    onClick={() => setVisibleLimit((prev) => prev + PAGE_SIZE)}
                  >
                    加载更多已答词（剩余 {prior.length - visibleLimit}）
                  </Button>
                )}
              </>
            )}

            <h3>尚未作答 · {remainingUnanswered}</h3>
            <p className={styles.roundListHint}>
              {remainingUnanswered > 0
                ? `还有 ${remainingUnanswered} 个待作答队列项，作答前不提前显示释义。`
                : '当前已是本轮最后一个队列项。'}
            </p>
          </ResponsivePanel>
        </>
      )}
    </div>
  );
}

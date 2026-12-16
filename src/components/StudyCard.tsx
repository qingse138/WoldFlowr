import { Button } from './Button';
import { Card } from './Card';
import { splitLines, tagLabel } from './format';
import { InlineMessage } from './InlineMessage';
import { PronounceButtons } from './PronounceButtons';
import { Spinner } from './Spinner';
import { Tag } from './Tag';
import type { WordDetails } from '../services/dictionary';
import styles from './StudyPractice.module.css';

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

interface StudyCardProps {
  wordText: string;
  accent: 'en-GB' | 'en-US';
  details: WordDetails | null;
  detailError: string | null;
  isDetailReady: boolean;
  isRevealed: boolean;
  revealCard?: () => void;
  retryDetails: () => void;
  openWord: () => void;
  onEditNote?: () => void;
}

export function StudyCard({
  wordText, accent, details, detailError, isDetailReady, isRevealed, revealCard, retryDetails, openWord, onEditNote,
}: StudyCardProps) {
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

  return (
    <Card
      className={styles.flashcard}
      data-revealable={revealCard ? true : undefined}
      onClick={revealCard && ((event) => {
        if (event.target instanceof Element && !event.target.closest('button, a')) {
          revealCard();
        }
      })}
    >
      <div className={styles.frontBlock}>
        <h1 className={styles.word}>{wordText}</h1>

        {headerPhonetic && (
          <div className={styles.phoneticRow}>
            <span className={styles.phoneticLabel}>音标</span>
            <span className={styles.phoneticText}>/{headerPhonetic}/</span>
          </div>
        )}

        <div className={styles.pronounceWrap}>
          <PronounceButtons
            word={wordText}
            preferredAccent={accent}
          />
        </div>
      </div>

      {detailError ? (
        <div className={styles.detailErrorBox} role="alert">
          <InlineMessage tone="error">
            词条详情加载失败：{detailError}。为避免误评，当前暂不可评分，请重试加载。
          </InlineMessage>
          <Button
            variant="secondary"
            onClick={retryDetails}
          >
            重试加载词条
          </Button>
        </div>
      ) : !isRevealed ? (
        <div className={styles.revealPrompt}>
          <p className={styles.revealHint}>回忆词义后点击展开释义与个人笔记</p>
          <Button
            fullWidth
            disabled={!revealCard}
            onClick={revealCard}
            className={styles.revealBtn}
          >
            显示释义
          </Button>
        </div>
      ) : (
        <div className={styles.meaningSection} role="region" aria-label="词条释义">
          {!isDetailReady ? (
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
                {onEditNote && (
                  <Button
                    variant="plain"
                    compact
                    onClick={onEditNote}
                  >
                    {hasNoteContent ? '编辑笔记' : '添加笔记'}
                  </Button>
                )}
                <Button
                  variant="plain"
                  compact
                  onClick={openWord}
                >
                  查看完整词条与历史
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </Card>
  );
}

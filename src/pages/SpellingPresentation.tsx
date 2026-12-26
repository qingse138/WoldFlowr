import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { InlineMessage } from '../components/InlineMessage';
import { TextField } from '../components/TextField';
import { describeSpellingError, hintLabels, spellingRatingLabels } from '../components/spelling-ui';
import { hasOpenModalLayer } from '../hooks/useModalLayer';
import { usePresentationTimer } from '../hooks/usePresentationTimer';
import { useSettings } from '../hooks/useSettings';
import { useSpeech } from '../hooks/speech';
import { describeSpellingHint } from '../lib/spelling';
import { getWordSpelling } from '../lib/word-identity';
import { getWordDetails } from '../services/dictionary';
import { playWordPronunciation } from '../services/pronunciation';
import type { SpellingHint, SpellingQuestion, submitSpellingAnswer } from '../services/spelling-sessions';
import { spellingHintKinds, type SpellingHintKind, type WordPronunciation } from '../types/spelling';
import styles from './SpellingPage.module.css';

export type SpellingFeedback = Awaited<ReturnType<typeof submitSpellingAnswer>>;

// One word or short phrase, with room for local voice startup and slower speech.
const spellingSpeechTimeoutMs = 15_000;

function PronunciationButton({ pronunciation, disabled }: { pronunciation: WordPronunciation; disabled?: boolean }) {
  const speech = useSpeech(spellingSpeechTimeoutMs);
  return <div className={styles.stack}>
    <Button variant="secondary" disabled={disabled} busy={speech.speakingAccent !== null}
      onClick={() => playWordPronunciation(pronunciation, speech.speak)}>
      {speech.error && !speech.timedOut ? '重试发音' : '播放发音'}
    </Button>
    {speech.error && <InlineMessage tone="error">{speech.error}</InlineMessage>}
  </div>;
}

function hintText(hint: SpellingHint): string {
  if (hint.kind === 'length') return `${hint.length} 个字符`;
  return hint.letters.map(({ letter, index }) => hint.kind === 'first-letter' ? letter : `第 ${index + 1} 位 ${letter}`).join('、');
}

export function SpellingQuestionCard({ question, disabled, timerPaused = false, onHint, onSubmit }: {
  question: SpellingQuestion;
  disabled: boolean;
  timerPaused?: boolean;
  onHint: (kind: SpellingHintKind) => void;
  onSubmit: (answer: string, activeDurationMs: number) => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  useEffect(() => {
    const viewport = window.visualViewport;
    const adjust = () => {
      const element = form.current;
      const input = element?.querySelector('input');
      if (!viewport || !element || !input || document.activeElement !== input) return;
      const top = input.getBoundingClientRect().top;
      const bottom = element.getBoundingClientRect().bottom;
      const space = viewport.offsetTop + viewport.height - 12;
      if (bottom > space) window.scrollBy(0, Math.min(bottom - space, Math.max(0, top - viewport.offsetTop - 12)));
      else if (top < viewport.offsetTop) input.scrollIntoView({ block: 'center' });
    };
    viewport?.addEventListener('resize', adjust);
    return () => viewport?.removeEventListener('resize', adjust);
  }, []);

  // Desktop-only auto-focus once per new question operationId.
  // Never steals focus on re-renders, late reads, modal close, background resume, or coarse/touch devices.
  useEffect(() => {
    if (disabledRef.current) return;
    if (typeof document === 'undefined' || document.visibilityState === 'hidden') return;
    if (hasOpenModalLayer() || document.querySelector('[aria-modal="true"]')) return;
    const isFineDesktop =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: fine)').matches &&
      !window.matchMedia('(pointer: coarse)').matches;
    if (!isFineDesktop) return;
    const active = document.activeElement;
    if (active && active !== document.body && !form.current?.contains(active)) return;
    inputRef.current?.focus({ preventScroll: true });
  }, [question.operationId]);
  const [answer, setAnswer] = useState('');
  const timer = usePresentationTimer({ operationId: question.operationId, paused: disabled || timerPaused });
  const { prompt, hintsUsed } = question;

  return <Card className={`${styles.stack} ${styles.question}`}>
    {prompt.kind === 'translation'
      ? <div className={styles.stack}><h2 className={styles.heading}>根据中文释义拼写</h2><p>{prompt.translation}</p></div>
      : <div className={styles.stack}>
        <h2 className={styles.heading}>听发音拼写</h2>
        {prompt.fallback && <InlineMessage tone="info">此词的中文释义当前不可用，已切换为听写。</InlineMessage>}
        <PronunciationButton pronunciation={prompt.pronunciation} disabled={disabled} />
      </div>}
    <form ref={form} className={styles.stack} onSubmit={event => {
      event.preventDefault();
      if (!disabled) onSubmit(answer, timer.snapshotAndPause());
    }}>
      <TextField inputRef={inputRef} label="拼写答案" value={answer} onChange={event => setAnswer(event.target.value)}
        enterKeyHint="done" disabled={disabled} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} lang="en" />
      <Button type="submit" disabled={disabled}>提交答案</Button>
    </form>
    <section className={styles.stack} aria-label="拼写提示">
      <div className={styles.actions}>
        {spellingHintKinds.map(kind => <Button key={kind} variant="secondary" compact
          disabled={disabled || hintsUsed.includes(kind)} onClick={() => onHint(kind)}>{hintLabels[kind]}</Button>)}
      </div>
      {hintsUsed.length > 0 && <ul className={styles.hints} aria-live="polite">
        {hintsUsed.map(kind => <li key={kind}>{hintLabels[kind]}：{hintText(describeSpellingHint(getWordSpelling(question.wordId), kind))}</li>)}
      </ul>}
    </section>
  </Card>;
}

const characterLabels: Record<SpellingFeedback['comparison']['characters'][number]['kind'], string> = {
  match: '正确',
  incorrect: '错误',
  missing: '遗漏',
  extra: '多余',
};

export function SpellingAnswerFeedback({ result, disabled, nextLabel, onNext }: {
  result: SpellingFeedback;
  disabled: boolean;
  nextLabel: string;
  onNext: () => void;
}) {
  const { settings } = useSettings();
  const { review, expected, comparison } = result;
  const [translation, setTranslation] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const accent = settings?.pronunciation ?? 'en-GB';

  useEffect(() => {
    let active = true;
    void getWordDetails(review.wordId).then(details => {
      if (!active) return;
      setTranslation(details?.custom?.translation.trim() || details?.dictionary?.translation.trim() || '暂无中文释义');
      setError(null);
    }, reason => { if (active) setError(describeSpellingError(reason)); });
    return () => { active = false; };
  }, [review.wordId, attempt]);

  return <Card className={styles.stack} role="region" aria-label="答案反馈">
    <h2 className={styles.heading}>{spellingRatingLabels[review.rating]}</h2>
    <dl className={styles.stack}>
      <div><dt>已保存的输入</dt><dd className={styles.answer}>{review.submission?.answer || '（空答案）'}</dd></div>
      <div><dt>正确拼写</dt><dd className={styles.answer}>{expected}</dd></div>
    </dl>
    {comparison.characters.length > 0 && <ul className={styles.characters} aria-label="逐字符对比">
      {comparison.characters.map((character, i) => {
        const display = character.kind === 'incorrect' ? `${character.actual} → ${character.expected}`
          : character.kind === 'missing' ? character.expected : character.actual;
        return <li className={styles[character.kind]} key={i} data-kind={character.kind}>
          <span className={styles.character}>{display}</span>
          <span>{characterLabels[character.kind]}</span>
        </li>;
      })}
    </ul>}
    <dl><dt>中文释义</dt><dd className={styles.answer}>{translation ?? (error ? '暂时无法读取' : '正在读取…')}</dd></dl>
    {error && <>
      <InlineMessage tone="error">{error}</InlineMessage>
      <Button variant="secondary" onClick={() => { setError(null); setAttempt(value => value + 1); }}>重新读取释义</Button>
    </>}
    <PronunciationButton key={accent} pronunciation={{ wordId: review.wordId, accent }} />
    <Button disabled={disabled} onClick={onNext}>{nextLabel}</Button>
  </Card>;
}

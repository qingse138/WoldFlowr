import { useSpeech, type Accent } from '../hooks/speech';
import { Icon } from './Icon';
import { InlineMessage } from './InlineMessage';
import styles from './PronounceButtons.module.css';

const ACCENTS: ReadonlyArray<{ accent: Accent; short: string; label: string }> = [
  { accent: 'en-GB', short: '英', label: '英音朗读' },
  { accent: 'en-US', short: '美', label: '美音朗读' },
];

export function PronounceButtons({
  word,
  preferredAccent,
}: {
  word: string;
  preferredAccent: Accent;
}) {
  const { supported, speakingAccent, error, getLocalVoices, speak } = useSpeech();
  const unavailableAccents = ACCENTS.filter(({ accent }) => getLocalVoices(accent).length === 0);
  const unavailable = !supported
    ? '当前浏览器不支持语音朗读。'
    : unavailableAccents.length > 0
      ? `未找到本地${unavailableAccents.map(({ short }) => `${short}音`).join('、')}语音。`
      : null;

  return (
    <div className={styles.wrap}>
      <div className={styles.row}>
        {ACCENTS.map(({ accent, short, label }) => {
          const isPreferred = accent === preferredAccent;
          const isSpeaking = speakingAccent === accent;
          return (
            <button
              key={accent}
              type="button"
              aria-label={`${label} ${word}`}
              aria-pressed={isSpeaking}
              disabled={!supported}
              className={[
                styles.pill,
                isPreferred ? styles.preferred : '',
                isSpeaking ? styles.speaking : '',
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => {
                speak(word, accent);
              }}
            >
              <Icon name="speaker" size={16} />
              <span>{short}</span>
            </button>
          );
        })}
      </div>
      {(error ?? unavailable) && <InlineMessage tone="warning">{error ?? unavailable}</InlineMessage>}
    </div>
  );
}

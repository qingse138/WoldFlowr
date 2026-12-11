import type { RecallRating } from '../types';
import { recallRatingLabel } from './format';
import styles from './StudyPractice.module.css';

const ratings = [
  { rating: 'Again', tone: styles.rateAgain },
  { rating: 'Hard', tone: styles.rateHard },
  { rating: 'Good', tone: styles.rateGood },
  { rating: 'Easy', tone: styles.rateEasy },
] as const;

export function StudyRatingButtons({ intervals, busy, disabled, onRate }: {
  intervals?: ReadonlyMap<RecallRating, string>;
  busy: boolean;
  disabled?: boolean;
  onRate: (rating: RecallRating) => void;
}) {
  return (
    <section className={styles.ratingBar} aria-label="记忆程度评分">
      {ratings.map(({ rating, tone }) => (
        <button
          key={rating}
          type="button"
          disabled={busy || disabled}
          aria-busy={busy || undefined}
          className={`${styles.rateBtn} ${tone}`}
          onClick={() => onRate(rating)}
        >
          <span className={styles.rateLabel}>{recallRatingLabel(rating)}</span>
          {intervals && <span className={styles.rateInterval}>{intervals.get(rating) ?? '—'}</span>}
        </button>
      ))}
    </section>
  );
}

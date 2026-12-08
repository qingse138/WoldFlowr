import styles from './ProgressBar.module.css';

export function ProgressBar({
  value,
  max,
  label,
}: {
  value: number;
  max: number;
  label: string;
}) {
  const determinate = max > 0;
  const clamped = determinate ? Math.max(0, Math.min(value, max)) : 0;
  const percent = determinate ? Math.round((clamped / max) * 100) : 0;

  return (
    <div
      className={styles.track}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={determinate ? max : undefined}
      aria-valuenow={determinate ? clamped : undefined}
    >
      <div
        className={determinate ? styles.fill : `${styles.fill} ${styles.indeterminate}`}
        style={determinate ? { width: `${percent}%` } : undefined}
      />
    </div>
  );
}

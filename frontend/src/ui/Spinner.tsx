import styles from './Spinner.module.css';
import { cx } from './cx';

export interface SpinnerProps {
  /** px, default 18 */
  size?: number;
  /** Announced text; without it the spinner is decorative (the caller announces the busy state). */
  label?: string;
  className?: string;
}

export function Spinner({ size = 18, label, className }: SpinnerProps) {
  const svg = (
    <svg
      className={cx(styles.spinner, className)}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <circle className={styles.track} cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.5" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
  if (!label) return svg;
  return (
    <span role="status" className={styles.block}>
      {svg}
      <span>{label}</span>
    </span>
  );
}

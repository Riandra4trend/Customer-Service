import type { ReactNode } from 'react';
import styles from './Display.module.css';
import { cx } from './cx';

/** Keyboard key hint: <Kbd>Enter</Kbd>. */
export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className={styles.kbd}>{children}</kbd>;
}

/** Text for screen readers only. */
export function VisuallyHidden({ children, as: Tag = 'span', id }: { children: ReactNode; as?: 'span' | 'div' | 'h2' | 'p'; id?: string }) {
  return (
    <Tag className="visually-hidden" id={id}>
      {children}
    </Tag>
  );
}

/** First focusable element of every shell: jumps to `#main-content`. */
export function SkipLink({ children, target = 'main-content' }: { children: ReactNode; target?: string }) {
  return (
    <a className={styles.skipLink} href={`#${target}`}>
      {children}
    </a>
  );
}

export interface SkeletonProps {
  width?: number | string;
  height?: number | string;
  /** Renders N text lines (last one shorter). */
  lines?: number;
  radius?: 'sm' | 'md' | 'lg' | 'full';
  className?: string;
}

/** Loading placeholder (decorative; put aria-busy on the region that is loading). */
export function Skeleton({ width = '100%', height = 14, lines, radius = 'sm', className }: SkeletonProps) {
  const style = { width, height, borderRadius: `var(--radius-${radius})` };
  if (lines && lines > 1) {
    return (
      <span className={cx(styles.skeletonLines, className)} aria-hidden="true">
        {Array.from({ length: lines }, (_, i) => (
          <span key={i} className={styles.skeleton} style={{ ...style, width: i === lines - 1 ? '60%' : width }} />
        ))}
      </span>
    );
  }
  return <span className={cx(styles.skeleton, className)} style={style} aria-hidden="true" />;
}

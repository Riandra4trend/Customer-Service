import type { ReactNode } from 'react';
import type { StatusTone } from '../lib/status';
import styles from './Display.module.css';
import { cx } from './cx';
import { Icon, type IconName } from './icons';

export type BadgeTone = StatusTone;

export interface BadgeProps {
  /** Always visible text: color never carries the meaning alone. */
  children: ReactNode;
  tone?: BadgeTone;
  icon?: IconName;
  /** Small leading dot (e.g. live states). */
  dot?: boolean;
  size?: 'sm' | 'md';
  className?: string;
  title?: string;
}

/**
 * Status label. Tones: neutral, brand (in progress / active), success, attention (amber: someone must act),
 * danger. Map statuses with the helpers in lib/status (conversationStatusTone, caseStatusTone, ...).
 */
export function Badge({ children, tone = 'neutral', icon, dot, size = 'sm', className, title }: BadgeProps) {
  return (
    <span className={cx(styles.badge, styles[tone], size === 'md' && styles.badgeMd, className)} title={title}>
      {dot ? <span className={styles.dot} aria-hidden="true" /> : null}
      {icon ? <Icon name={icon} size={size === 'md' ? 16 : 14} /> : null}
      <span>{children}</span>
    </span>
  );
}

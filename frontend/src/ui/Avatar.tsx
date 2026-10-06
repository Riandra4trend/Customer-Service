import styles from './Display.module.css';
import { cx } from './cx';

export interface AvatarProps {
  /** Full name; initials and tone are derived from it. */
  name: string;
  size?: 'sm' | 'md' | 'lg';
  /** Neutral "AI" avatar for the assistant (never a robot icon). */
  variant?: 'person' | 'ai';
  /** Announce the avatar (otherwise it is decorative because the name is shown nearby). */
  label?: string;
  className?: string;
}

/** Up to two initials: "Budi Santoso" -> "BS", "maya" -> "M". */
export function initialsOf(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (words.length === 0) return '?';
  const first = words[0]?.[0] ?? '';
  const last = words.length > 1 ? (words[words.length - 1]?.[0] ?? '') : '';
  return (first + last).toUpperCase();
}

/** Deterministic tone 1..5 from the name (same person, same color everywhere). */
export function avatarTone(name: string): 1 | 2 | 3 | 4 | 5 {
  let hash = 0;
  for (const ch of name.trim().toLowerCase()) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return ((hash % 5) + 1) as 1 | 2 | 3 | 4 | 5;
}

export function Avatar({ name, size = 'md', variant = 'person', label, className }: AvatarProps) {
  const sizeClass = size === 'sm' ? styles.avatarSm : size === 'lg' ? styles.avatarLg : styles.avatarMd;
  const toneClass = variant === 'ai' ? styles.avatarAi : styles[`tone${avatarTone(name)}`];
  return (
    <span
      className={cx(styles.avatar, sizeClass, toneClass, className)}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {variant === 'ai' ? 'AI' : initialsOf(name)}
    </span>
  );
}

import { itemTile } from './tileLook';
import styles from './ItemTile.module.css';

const TONE_CLASS = { 1: styles.tone1, 2: styles.tone2, 3: styles.tone3, 4: styles.tone4, 5: styles.tone5 } as const;
const SIZE_CLASS = { sm: styles.sm, md: styles.md, lg: styles.lg } as const;

export interface ItemTileProps {
  category: string | null | undefined;
  /** Item name: picks a dish emoji for generic menu sections. Decorative (the name is always shown next to it). */
  name?: string;
  vertical?: string | null;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

/** Product thumbnail tile: category emoji on a warm tint (no external images). Decorative. */
export function ItemTile({ category, name, vertical, size = 'md', className }: ItemTileProps) {
  const look = itemTile(category, name, vertical);
  return (
    <span className={[styles.tile, TONE_CLASS[look.tone], SIZE_CLASS[size], className ?? ''].join(' ')} aria-hidden="true">
      <span className={styles.emoji}>{look.emoji}</span>
    </span>
  );
}

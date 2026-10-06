import { Fragment, useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { Link } from 'react-router';
import { cx } from './cx';
import { POPOVER_ATTR, useFloating } from './floating';
import { Icon, type IconName } from './icons';
import styles from './Menu.module.css';

export type MenuEntry =
  | { type?: 'item'; id: string; label: ReactNode; icon?: IconName; onSelect: () => void; disabled?: boolean; tone?: 'danger' }
  | { type: 'radio'; id: string; label: ReactNode; icon?: IconName; checked: boolean; onSelect: () => void; disabled?: boolean }
  | { type: 'link'; id: string; label: ReactNode; icon?: IconName; to: string }
  | { type: 'separator'; id: string }
  /** Starts a labelled group (role="group"); following entries belong to it until the next group/separator. */
  | { type: 'group'; id: string; label: string };

export interface MenuTriggerProps {
  ref: Ref<HTMLButtonElement>;
  'aria-haspopup': 'menu';
  'aria-expanded': boolean;
  'aria-controls': string | undefined;
  onClick: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => void;
}

export interface MenuProps {
  /** Render the trigger button and spread the props on it (IconButton / Button forward the ref). */
  trigger: (props: MenuTriggerProps) => ReactNode;
  items: readonly MenuEntry[];
  /** Accessible name of the menu. */
  label: string;
  align?: 'start' | 'end';
  placement?: 'bottom' | 'top';
  className?: string;
}

interface Section {
  id: string;
  label?: string;
  items: Exclude<MenuEntry, { type: 'group' } | { type: 'separator' }>[];
  separatorBefore: boolean;
}

function toSections(items: readonly MenuEntry[]): Section[] {
  const sections: Section[] = [];
  let current: Section = { id: 'root', items: [], separatorBefore: false };
  let pendingSeparator = false;
  for (const entry of items) {
    if (entry.type === 'group' || entry.type === 'separator') {
      if (current.items.length > 0 || current.label) sections.push(current);
      pendingSeparator = entry.type === 'separator' || sections.length > 0;
      current = {
        id: entry.id,
        label: entry.type === 'group' ? entry.label : undefined,
        items: [],
        separatorBefore: pendingSeparator,
      };
      continue;
    }
    current.items.push(entry);
  }
  if (current.items.length > 0) sections.push(current);
  return sections;
}

/**
 * Button-triggered menu (WAI-ARIA menu button): Enter/Space/ArrowDown open it on the first item, ArrowUp on the
 * last; arrows/Home/End move, typing a letter jumps, Escape closes and returns focus, Tab closes.
 * The list opens in the top layer (popover API, fixed position): table scrollers, the transcript or a Panel with
 * overflow never clip it, and it flips above the trigger when there is no room below.
 *
 * ```tsx
 * <Menu label="Opsi percakapan" trigger={(p) => <IconButton {...p} label="Opsi lainnya" icon="more" />}
 *   items={[{ id: 'copy', label: 'Salin ID', icon: 'copy', onSelect: copyId }]} />
 * ```
 */
export function Menu({ trigger, items, label, align = 'end', placement = 'bottom', className }: MenuProps) {
  const [open, setOpen] = useState(false);
  const [focusFirst, setFocusFirst] = useState<'first' | 'last'>('first');
  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  useFloating(open, triggerRef, menuRef, { side: placement, align, offset: 4 });

  const itemsEls = () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[data-menu-item]:not([aria-disabled="true"])') ?? []);

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const els = itemsEls();
    (focusFirst === 'first' ? els[0] : els[els.length - 1])?.focus();
    const onPointerDown = (e: PointerEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open, focusFirst]);

  const onTriggerKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setFocusFirst('first');
      setOpen(true);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setFocusFirst('last');
      setOpen(true);
    }
  };

  const onMenuKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    const els = itemsEls();
    const index = els.indexOf(document.activeElement as HTMLElement);
    const move = (next: number) => {
      e.preventDefault();
      els[(next + els.length) % els.length]?.focus();
    };
    switch (e.key) {
      case 'ArrowDown':
        move(index + 1);
        break;
      case 'ArrowUp':
        move(index - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(els.length - 1);
        break;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        close(true);
        break;
      case 'Tab':
        setOpen(false);
        break;
      default:
        if (e.key.length === 1 && /\S/.test(e.key)) {
          const letter = e.key.toLowerCase();
          const start = index + 1;
          const ordered = [...els.slice(start), ...els.slice(0, start)];
          const hit = ordered.find((el) => (el.textContent ?? '').trim().toLowerCase().startsWith(letter));
          if (hit) {
            e.preventDefault();
            hit.focus();
          }
        }
    }
  };

  const select = (entry: Section['items'][number]) => {
    if ('disabled' in entry && entry.disabled) return;
    close(true);
    if (entry.type !== 'link') entry.onSelect();
  };

  const sections = toSections(items);

  return (
    <div ref={wrapperRef} className={cx(styles.wrapper, className)}>
      {trigger({
        ref: triggerRef,
        'aria-haspopup': 'menu',
        'aria-expanded': open,
        'aria-controls': open ? menuId : undefined,
        onClick: () => {
          setFocusFirst('first');
          setOpen((o) => !o);
        },
        onKeyDown: onTriggerKeyDown,
      })}
      {open ? (
        <ul
          ref={menuRef}
          id={menuId}
          popover={POPOVER_ATTR}
          role="menu"
          aria-label={label}
          className={styles.menu}
          onKeyDown={onMenuKeyDown}
        >
          {sections.map((section) => {
            const groupLabelId = `${menuId}-${section.id}`;
            const entries = section.items.map((entry) => (
              <li key={entry.id} role="none">
                {entry.type === 'link' ? (
                  <Link
                    to={entry.to}
                    role="menuitem"
                    tabIndex={-1}
                    data-menu-item=""
                    className={styles.item}
                    onClick={() => close(false)}
                  >
                    {entry.icon ? <Icon name={entry.icon} size={18} /> : null}
                    <span className={styles.itemLabel}>{entry.label}</span>
                  </Link>
                ) : (
                  <button
                    type="button"
                    role={entry.type === 'radio' ? 'menuitemradio' : 'menuitem'}
                    aria-checked={entry.type === 'radio' ? entry.checked : undefined}
                    aria-disabled={entry.disabled || undefined}
                    tabIndex={-1}
                    data-menu-item=""
                    className={cx(styles.item, entry.type !== 'radio' && entry.tone === 'danger' && styles.danger)}
                    onClick={() => select(entry)}
                  >
                    {entry.type === 'radio' ? (
                      <span className={styles.check} aria-hidden="true">
                        {entry.checked ? <Icon name="check" size={16} /> : null}
                      </span>
                    ) : null}
                    {entry.icon ? <Icon name={entry.icon} size={18} /> : null}
                    <span className={styles.itemLabel}>{entry.label}</span>
                  </button>
                )}
              </li>
            ));
            return (
              <Fragment key={section.id}>
                {section.separatorBefore ? <li role="separator" className={styles.separator} /> : null}
                {section.label ? (
                  <li role="none">
                    <div id={groupLabelId} className={styles.groupLabel} aria-hidden="true">
                      {section.label}
                    </div>
                    <ul role="group" aria-labelledby={groupLabelId} className={styles.group}>
                      {entries}
                    </ul>
                  </li>
                ) : (
                  entries
                )}
              </Fragment>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

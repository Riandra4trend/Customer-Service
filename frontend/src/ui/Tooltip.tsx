import {
  cloneElement,
  isValidElement,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import styles from './Tooltip.module.css';
import { cx } from './cx';
import { POPOVER_ATTR, useFloating } from './floating';

export type TooltipPlacement = 'top' | 'bottom' | 'left' | 'right';

interface TriggerProps {
  'aria-describedby'?: string;
  onMouseEnter?: (e: MouseEvent<HTMLElement>) => void;
  onMouseLeave?: (e: MouseEvent<HTMLElement>) => void;
  onFocus?: (e: FocusEvent<HTMLElement>) => void;
  onBlur?: (e: FocusEvent<HTMLElement>) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void;
}

export interface TooltipProps {
  content: ReactNode;
  /** A single focusable element (button, link). Its own handlers are preserved. */
  children: ReactElement<TriggerProps>;
  placement?: TooltipPlacement;
  /**
   * `describe` (default) links the tooltip with aria-describedby. Use `label` when the child already has an
   * aria-label with the same text (IconButton), so screen readers don't hear it twice.
   */
  mode?: 'describe' | 'label';
  className?: string;
  disabled?: boolean;
  /** Stretch the trigger to the full width of its container (e.g. links in a navigation list). */
  block?: boolean;
}

/**
 * Shows on hover and on keyboard focus; Escape hides it. The bubble lives in the top layer (popover API) with
 * fixed positioning, so scroll containers never clip it; it flips to the other side near a viewport edge.
 */
export function Tooltip({ content, children, placement = 'top', mode = 'describe', className, disabled, block }: TooltipProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [trigger, setTrigger] = useState<'hover' | 'focus'>('hover');
  const anchorRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const visible = open && !disabled;
  useFloating(visible, anchorRef, tipRef, { side: placement, offset: placement === 'left' || placement === 'right' ? 8 : 6 });
  if (disabled || !isValidElement(children)) return children;
  const own = children.props;

  const child = cloneElement(children, {
    'aria-describedby':
      mode === 'describe' ? [own['aria-describedby'], open ? id : null].filter(Boolean).join(' ') || undefined : own['aria-describedby'],
    onMouseEnter: (e: MouseEvent<HTMLElement>) => {
      own.onMouseEnter?.(e);
      setTrigger('hover');
      setOpen(true);
    },
    onMouseLeave: (e: MouseEvent<HTMLElement>) => {
      own.onMouseLeave?.(e);
      setOpen(false);
    },
    onFocus: (e: FocusEvent<HTMLElement>) => {
      own.onFocus?.(e);
      if (e.currentTarget.matches(':focus-visible')) {
        setTrigger('focus');
        setOpen(true);
      }
    },
    onBlur: (e: FocusEvent<HTMLElement>) => {
      own.onBlur?.(e);
      setOpen(false);
    },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      own.onKeyDown?.(e);
      if (e.key === 'Escape' && open) setOpen(false);
    },
  });

  return (
    <span ref={anchorRef} className={cx(styles.anchor, block && styles.block, className)}>
      {child}
      {visible ? (
        <span
          ref={tipRef}
          id={id}
          popover={POPOVER_ATTR}
          role={mode === 'describe' ? 'tooltip' : undefined}
          aria-hidden={mode === 'label' ? true : undefined}
          data-trigger={trigger}
          className={styles.tooltip}
        >
          {content}
        </span>
      ) : null}
    </span>
  );
}

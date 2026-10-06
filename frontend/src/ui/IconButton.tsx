import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import styles from './IconButton.module.css';
import { cx } from './cx';
import { Icon, type IconName } from './icons';
import { Spinner } from './Spinner';
import { Tooltip, type TooltipPlacement } from './Tooltip';

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'children'> {
  /** Required accessible name, also shown as the tooltip. */
  label: string;
  icon: IconName | ReactNode;
  variant?: 'ghost' | 'secondary' | 'primary';
  size?: 'sm' | 'md';
  tooltip?: boolean;
  tooltipPlacement?: TooltipPlacement;
  loading?: boolean;
  /** For toggle buttons (aria-pressed). */
  pressed?: boolean;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon, variant = 'ghost', size = 'md', tooltip = true, tooltipPlacement = 'top', loading, pressed, className, type, disabled, ...rest },
  ref,
) {
  const button = (
    <button
      ref={ref}
      type={type ?? 'button'}
      aria-label={label}
      aria-pressed={pressed}
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      className={cx(styles.iconButton, variant !== 'ghost' && styles[variant], size === 'sm' && styles.sm, pressed && styles.pressed, className)}
      {...rest}
    >
      {loading ? <Spinner size={16} /> : typeof icon === 'string' ? <Icon name={icon as IconName} size={size === 'sm' ? 16 : 20} /> : icon}
    </button>
  );
  return tooltip ? (
    <Tooltip content={label} mode="label" placement={tooltipPlacement}>
      {button}
    </Tooltip>
  ) : (
    button
  );
});

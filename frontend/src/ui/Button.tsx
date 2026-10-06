import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router';
import styles from './Button.module.css';
import { cx } from './cx';
import { Icon, type IconName } from './icons';
import { Spinner } from './Spinner';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

interface CommonProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Leading icon (name from ui/icons or any node). */
  icon?: IconName | ReactNode;
  /** Trailing icon. */
  iconEnd?: IconName | ReactNode;
  fullWidth?: boolean;
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, CommonProps {
  /** Shows a spinner, sets aria-busy and blocks clicks (the label stays so the action is still named). */
  loading?: boolean;
}

/** Class name for elements that should look like a button (e.g. a router Link). */
export function buttonClassName({ variant = 'secondary', size = 'md', fullWidth }: CommonProps = {}): string {
  return cx(styles.button, styles[variant], size !== 'md' && styles[size], fullWidth && styles.fullWidth);
}

function renderIcon(icon: IconName | ReactNode, size: ButtonSize) {
  if (typeof icon === 'string') return <Icon name={icon as IconName} size={size === 'sm' ? 16 : 18} />;
  return icon;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon, iconEnd, loading = false, fullWidth, className, children, disabled, type, onClick, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type ?? 'button'}
      className={cx(buttonClassName({ variant, size, fullWidth }), className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      onClick={loading ? undefined : onClick}
      {...rest}
    >
      {loading ? <Spinner size={size === 'sm' ? 14 : 16} /> : icon ? renderIcon(icon, size) : null}
      {children !== undefined && children !== null ? <span className={styles.label}>{children}</span> : null}
      {iconEnd ? renderIcon(iconEnd, size) : null}
    </button>
  );
});

export interface LinkButtonProps extends LinkProps, CommonProps {}

/** A router link styled as a button (navigation, not an action). */
export const LinkButton = forwardRef<HTMLAnchorElement, LinkButtonProps>(function LinkButton(
  { variant = 'secondary', size = 'md', icon, iconEnd, fullWidth, className, children, ...rest },
  ref,
) {
  return (
    <Link ref={ref} className={cx(buttonClassName({ variant, size, fullWidth }), className)} {...rest}>
      {icon ? renderIcon(icon, size) : null}
      <span className={styles.label}>{children}</span>
      {iconEnd ? renderIcon(iconEnd, size) : null}
    </Link>
  );
});

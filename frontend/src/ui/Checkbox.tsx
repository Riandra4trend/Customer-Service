import { forwardRef, type InputHTMLAttributes, type ReactNode } from 'react';
import styles from './Form.module.css';
import { cx } from './cx';

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: ReactNode;
  description?: ReactNode;
}

export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { label, description, className, ...rest },
  ref,
) {
  return (
    <label className={cx(styles.check, className)}>
      <input ref={ref} type="checkbox" {...rest} />
      <span className={styles.checkText}>
        <span>{label}</span>
        {description ? <span className={styles.optionHint}>{description}</span> : null}
      </span>
    </label>
  );
});

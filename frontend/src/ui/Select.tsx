import { forwardRef, type ReactNode, type SelectHTMLAttributes } from 'react';
import styles from './Form.module.css';
import { cx } from './cx';
import { FormField } from './FormField';
import { Icon } from './icons';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'id'> {
  label: ReactNode;
  options: readonly SelectOption[];
  hint?: ReactNode;
  error?: ReactNode;
  hideLabel?: boolean;
  requiredMarker?: string;
  /** Adds a first empty option with this text. */
  placeholder?: string;
  id?: string;
  fieldClassName?: string;
}

/** Native select (best keyboard + mobile behavior) with the shared field wiring. */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { label, options, hint, error, hideLabel, requiredMarker, placeholder, id, className, fieldClassName, required, ...rest },
  ref,
) {
  return (
    <FormField
      label={label}
      hint={hint}
      error={error}
      hideLabel={hideLabel}
      required={required}
      requiredMarker={requiredMarker}
      id={id}
      className={fieldClassName}
    >
      {(field) => (
        <div className={styles.control}>
          <select ref={ref} {...field} required={required} className={cx(styles.select, className)} {...rest}>
            {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
            {options.map((o) => (
              <option key={o.value} value={o.value} disabled={o.disabled}>
                {o.label}
              </option>
            ))}
          </select>
          <span className={styles.selectIcon}>
            <Icon name="chevron-down" size={18} />
          </span>
        </div>
      )}
    </FormField>
  );
});

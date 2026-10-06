import { forwardRef, type InputHTMLAttributes, type ReactNode } from 'react';
import styles from './Form.module.css';
import { cx } from './cx';
import { FormField } from './FormField';
import { Icon, type IconName } from './icons';

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  hideLabel?: boolean;
  requiredMarker?: string;
  /** Decorative leading icon (e.g. search). */
  startIcon?: IconName;
  /** Trailing slot for an IconButton (e.g. password visibility toggle, clear). */
  endSlot?: ReactNode;
  id?: string;
  fieldClassName?: string;
}

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  { label, hint, error, hideLabel, requiredMarker, startIcon, endSlot, id, className, fieldClassName, required, ...rest },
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
          {startIcon ? (
            <span className={styles.startIcon}>
              <Icon name={startIcon} size={18} />
            </span>
          ) : null}
          <input
            ref={ref}
            {...field}
            required={required}
            className={cx(styles.input, startIcon && styles.withStart, endSlot ? styles.withEnd : undefined, className)}
            {...rest}
          />
          {endSlot ? <span className={styles.endSlot}>{endSlot}</span> : null}
        </div>
      )}
    </FormField>
  );
});

import { useId, type ReactNode } from 'react';
import styles from './Form.module.css';
import { cx } from './cx';
import { Icon } from './icons';

export interface FieldControlProps {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
  'aria-required'?: true;
}

export interface FormFieldProps {
  label: ReactNode;
  /** Render prop receiving the ids/aria wiring for the control. */
  children: (control: FieldControlProps) => ReactNode;
  hint?: ReactNode;
  /** Error text; also sets aria-invalid on the control. */
  error?: ReactNode;
  required?: boolean;
  /** Keeps the label for screen readers only. */
  hideLabel?: boolean;
  /** Optional marker text after the label for required fields (e.g. "(wajib)"). */
  requiredMarker?: string;
  id?: string;
  className?: string;
}

/**
 * Label + hint + error wiring (aria-describedby, aria-invalid) around any control.
 *
 * ```tsx
 * <FormField label={t('reason')} hint={t('reasonHint')} error={errors.reason}>
 *   {(field) => <textarea {...field} value={v} onChange={...} />}
 * </FormField>
 * ```
 */
export function FormField({ label, children, hint, error, required, hideLabel, requiredMarker, id, className }: FormFieldProps) {
  const autoId = useId();
  const controlId = id ?? `f${autoId.replace(/:/g, '')}`;
  const hintId = hint ? `${controlId}-hint` : undefined;
  const errorId = error ? `${controlId}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className={cx(styles.field, className)}>
      <label htmlFor={controlId} className={hideLabel ? 'visually-hidden' : styles.label}>
        {label}
        {required && requiredMarker ? <span className={styles.required}> {requiredMarker}</span> : null}
      </label>
      {hint ? (
        <span id={hintId} className={styles.hint}>
          {hint}
        </span>
      ) : null}
      {children({
        id: controlId,
        'aria-describedby': describedBy,
        'aria-invalid': error ? true : undefined,
        'aria-required': required ? true : undefined,
      })}
      {error ? (
        <span id={errorId} className={styles.error}>
          <Icon name="warning" size={14} />
          <span>{error}</span>
        </span>
      ) : null}
    </div>
  );
}

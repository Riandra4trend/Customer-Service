import { forwardRef, useCallback, useLayoutEffect, useRef, type ForwardedRef, type ReactNode, type TextareaHTMLAttributes } from 'react';
import styles from './Form.module.css';
import { cx } from './cx';
import { FormField } from './FormField';

export interface TextAreaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'id'> {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  hideLabel?: boolean;
  requiredMarker?: string;
  /** Grows with the content between minRows and maxRows (then scrolls). */
  minRows?: number;
  maxRows?: number;
  id?: string;
  fieldClassName?: string;
}

function assignRef<T>(ref: ForwardedRef<T>, value: T | null) {
  if (typeof ref === 'function') ref(value);
  else if (ref) ref.current = value;
}

/** Resizes a textarea to its content between min/max rows. Exported for custom composers. */
export function autoGrow(el: HTMLTextAreaElement, minRows: number, maxRows: number): void {
  const style = window.getComputedStyle(el);
  const lineHeight = parseFloat(style.lineHeight) || 24;
  const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
  const border = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0);
  el.style.height = 'auto';
  const min = minRows * lineHeight + padding + border;
  const max = maxRows * lineHeight + padding + border;
  const wanted = el.scrollHeight + border;
  el.style.height = `${Math.min(max, Math.max(min, wanted))}px`;
  el.style.overflowY = wanted > max ? 'auto' : 'hidden';
}

/** Auto-growing textarea with label/hint/error wiring. */
export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
  { label, hint, error, hideLabel, requiredMarker, minRows = 2, maxRows = 8, id, className, fieldClassName, required, value, onChange, ...rest },
  ref,
) {
  const inner = useRef<HTMLTextAreaElement | null>(null);

  const resize = useCallback(() => {
    if (inner.current) autoGrow(inner.current, minRows, maxRows);
  }, [minRows, maxRows]);

  useLayoutEffect(() => {
    resize();
  }, [value, resize]);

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
        <textarea
          ref={(el) => {
            inner.current = el;
            assignRef(ref, el);
          }}
          {...field}
          required={required}
          rows={minRows}
          value={value}
          onChange={(e) => {
            onChange?.(e);
            resize();
          }}
          className={cx(styles.textarea, className)}
          {...rest}
        />
      )}
    </FormField>
  );
});

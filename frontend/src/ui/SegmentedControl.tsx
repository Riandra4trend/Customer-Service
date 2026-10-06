import { useId, type ReactNode } from 'react';
import styles from './Form.module.css';
import { cx } from './cx';
import { Icon, type IconName } from './icons';

export interface ChoiceOption<V extends string> {
  value: V;
  label: ReactNode;
  icon?: IconName;
  hint?: ReactNode;
  disabled?: boolean;
}

export interface ChoiceGroupProps<V extends string> {
  /** Group label (legend); hide it visually with `hideLegend`. */
  legend: ReactNode;
  hideLegend?: boolean;
  options: readonly ChoiceOption<V>[];
  value: V;
  onChange: (value: V) => void;
  name?: string;
  className?: string;
  disabled?: boolean;
}

/**
 * Compact single choice (e.g. ID / EN, list filters). Built on native radios, so arrow keys move the choice
 * and Tab enters/leaves the group like any radio group.
 */
export function SegmentedControl<V extends string>({
  legend,
  hideLegend,
  options,
  value,
  onChange,
  name,
  className,
  disabled,
  fullWidth,
}: ChoiceGroupProps<V> & { fullWidth?: boolean }) {
  const autoName = useId();
  return (
    <fieldset className={cx(styles.fieldset, className)} disabled={disabled}>
      <legend className={hideLegend ? 'visually-hidden' : styles.legend}>{legend}</legend>
      <div className={cx(styles.segmented, fullWidth && styles.fullWidth)}>
        {options.map((o) => (
          <label key={o.value} className={styles.segment}>
            <input
              type="radio"
              name={name ?? autoName}
              value={o.value}
              checked={value === o.value}
              disabled={o.disabled}
              onChange={() => onChange(o.value)}
            />
            <span className={styles.segmentLabel}>
              {o.icon ? <Icon name={o.icon} size={16} /> : null}
              {o.label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Vertical radio list with optional hints per option (for choices that need explanation). */
export function RadioGroup<V extends string>({ legend, hideLegend, options, value, onChange, name, className, disabled }: ChoiceGroupProps<V>) {
  const autoName = useId();
  return (
    <fieldset className={cx(styles.fieldset, className)} disabled={disabled}>
      <legend className={hideLegend ? 'visually-hidden' : styles.legend}>{legend}</legend>
      <div className={styles.radioList}>
        {options.map((o) => (
          <label key={o.value} className={styles.radioOption}>
            <input
              type="radio"
              name={name ?? autoName}
              value={o.value}
              checked={value === o.value}
              disabled={o.disabled}
              onChange={() => onChange(o.value)}
            />
            <span className={styles.radioLabel}>
              <span className={styles.radioDot} aria-hidden="true" />
              <span>
                {o.label}
                {o.hint ? <span className={styles.optionHint}>{o.hint}</span> : null}
              </span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

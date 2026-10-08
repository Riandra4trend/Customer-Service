import { useId } from 'react';
import type { ProductOptionGroup } from '../../lib/api/types';
import { formatRupiah } from '../../lib/format';
import { Icon } from '../../ui';
import { groupLimit, type OptionIssue, type OptionSelection } from './logic';
import { useCommerceT } from './parts';
import styles from './OptionPicker.module.css';

export interface OptionPickerProps {
  groups: readonly ProductOptionGroup[];
  selection: OptionSelection;
  onToggle: (group: string, label: string) => void;
  /** Shown under their group (after a failed "add"). */
  issues?: readonly OptionIssue[];
  /** `chips` = marketplace variants (Warna, Ukuran), `rows` = food options with add-on prices. */
  look?: 'chips' | 'rows';
  disabled?: boolean;
}

/**
 * Variant / option groups on native radios (single choice) and checkboxes (multi), so keyboard and screen readers
 * work as usual. Tapping the chosen value of an optional single group clears it. Multi groups disable the rest at
 * their maximum.
 */
export function OptionPicker({ groups, selection, onToggle, issues = [], look = 'chips', disabled }: OptionPickerProps) {
  const t = useCommerceT();
  const baseId = useId();
  return (
    <div className={look === 'rows' ? styles.rowsWrap : styles.chipsWrap}>
      {groups.map((group, gi) => {
        const chosen = selection[group.name] ?? [];
        const issue = issues.find((i) => i.group === group.name);
        const errorId = `${baseId}-${gi}-error`;
        const limit = groupLimit(group);
        const full = group.multi && chosen.length >= limit;
        const rule = group.multi ? t('options.pickUpTo', { max: limit }) : t('options.pickOne');
        const errorText = issue
          ? issue.kind === 'required'
            ? t('options.error.required', { group: group.name })
            : issue.kind === 'max'
              ? t('options.error.max', { group: group.name, max: limit })
              : issue.kind === 'single'
                ? t('options.error.single', { group: group.name })
                : t('options.error.unknown', { group: group.name })
          : null;
        return (
          <fieldset
            key={group.name}
            className={[styles.group, issue ? styles.groupInvalid : ''].join(' ')}
            aria-describedby={issue ? errorId : undefined}
            data-option-group={group.name}
            disabled={disabled}
          >
            <legend className={styles.legend}>
              <span className={styles.legendName}>{group.name}</span>
              <span className={[styles.rule, group.required ? styles.ruleRequired : ''].join(' ')}>
                {group.required ? t('options.required') : t('options.optional')} · {rule}
              </span>
            </legend>
            <div className={look === 'rows' ? styles.rows : styles.chips}>
              {group.values.map((value) => {
                const checked = chosen.includes(value.label);
                const off = !checked && full;
                const input = (
                  <input
                    type={group.multi ? 'checkbox' : 'radio'}
                    name={`${baseId}-${gi}`}
                    value={value.label}
                    checked={checked}
                    disabled={off}
                    className={styles.input}
                    onChange={() => undefined}
                    onClick={() => onToggle(group.name, value.label)}
                  />
                );
                if (look === 'rows') {
                  return (
                    <label key={value.label} className={[styles.row, checked ? styles.rowOn : '', off ? styles.off : ''].join(' ')}>
                      {input}
                      <span className={group.multi ? styles.box : styles.dot} aria-hidden="true">
                        {group.multi && checked ? <Icon name="check" size={14} /> : null}
                      </span>
                      <span className={styles.rowLabel}>{value.label}</span>
                      <span className={styles.rowPrice}>{value.price > 0 ? t('options.extra', { price: formatRupiah(value.price) }) : ''}</span>
                    </label>
                  );
                }
                return (
                  <label key={value.label} className={[styles.chip, checked ? styles.chipOn : '', off ? styles.off : ''].join(' ')}>
                    {input}
                    <span>{value.label}</span>
                    {value.price > 0 ? <span className={styles.chipPrice}>{t('options.extra', { price: formatRupiah(value.price) })}</span> : null}
                  </label>
                );
              })}
            </div>
            {errorText ? (
              <p id={errorId} className={styles.error}>
                <Icon name="warning" size={14} />
                {errorText}
              </p>
            ) : null}
          </fieldset>
        );
      })}
    </div>
  );
}

import { useState, type KeyboardEvent } from 'react';
import { FormField, Icon } from '../../ui';
import { addTags, MAX_TAGS } from './forms';
import { useCmsT } from './parts';
import styles from './Forms.module.css';

export interface TagInputProps {
  label: string;
  value: readonly string[];
  onChange: (tags: string[]) => void;
  hint?: string;
  disabled?: boolean;
}

/** Chip input: Enter or comma adds, Backspace on an empty field removes the last tag, max 20. */
export function TagInput({ label, value, onChange, hint, disabled }: TagInputProps) {
  const t = useCmsT();
  const [draft, setDraft] = useState('');
  const full = value.length >= MAX_TAGS;

  const commit = (text: string) => {
    const next = addTags(value, text);
    if (next.length !== value.length) onChange(next);
    setDraft('');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      if (draft.trim()) {
        e.preventDefault();
        commit(draft);
      } else if (e.key === ',') {
        e.preventDefault();
      }
    } else if (e.key === 'Backspace' && !draft && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  };

  return (
    <FormField label={label} hint={full ? t('field.tagsFull') : hint}>
      {(field) => (
        <div className={styles.tagBox}>
          {value.length > 0 ? (
            <ul className={styles.tagList}>
              {value.map((tag) => (
                <li key={tag} className={styles.tag}>
                  <span className={styles.tagText}>{tag}</span>
                  <button
                    type="button"
                    className={styles.tagRemove}
                    onClick={() => onChange(value.filter((x) => x !== tag))}
                    aria-label={t('field.tagRemove', { tag })}
                    disabled={disabled}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <input
            {...field}
            className={styles.tagField}
            value={draft}
            disabled={disabled || full}
            placeholder={full ? undefined : t('field.tagsPlaceholder')}
            onChange={(e) => {
              const text = e.target.value;
              if (text.includes(',')) commit(text);
              else setDraft(text);
            }}
            onKeyDown={onKeyDown}
            onBlur={() => {
              if (draft.trim()) commit(draft);
            }}
            maxLength={60}
          />
        </div>
      )}
    </FormField>
  );
}

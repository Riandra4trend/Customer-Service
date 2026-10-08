import { useState } from 'react';
import { Button, Drawer, RadioGroup, Switch, TextField } from '../../../ui';
import { parsePrice } from '../logic';
import { useCommerceT } from '../parts';
import styles from './shop.module.css';

export interface ProductFilters {
  min: number | null;
  max: number | null;
  rating: 4 | 4.5 | null;
  available: boolean;
}

export const NO_FILTERS: ProductFilters = { min: null, max: null, rating: null, available: false };

export function activeFilterCount(f: ProductFilters): number {
  return (f.min !== null || f.max !== null ? 1 : 0) + (f.rating ? 1 : 0) + (f.available ? 1 : 0);
}

const QUICK: readonly { key: 'filter.quick.under100' | 'filter.quick.100to500' | 'filter.quick.over500'; min: number | null; max: number | null }[] = [
  { key: 'filter.quick.under100', min: null, max: 100_000 },
  { key: 'filter.quick.100to500', min: 100_000, max: 500_000 },
  { key: 'filter.quick.over500', min: 500_000, max: null },
];

/** Price range (typed or quick picks), minimum rating and "in stock only"; applied together. */
export function FilterDrawer({ open, onClose, value, onApply }: { open: boolean; onClose: () => void; value: ProductFilters; onApply: (f: ProductFilters) => void }) {
  if (!open) return null;
  return <FilterBody onClose={onClose} value={value} onApply={onApply} />;
}

function FilterBody({ onClose, value, onApply }: { onClose: () => void; value: ProductFilters; onApply: (f: ProductFilters) => void }) {
  const t = useCommerceT();
  const [min, setMin] = useState(value.min === null ? '' : String(value.min));
  const [max, setMax] = useState(value.max === null ? '' : String(value.max));
  const [rating, setRating] = useState<'any' | '4' | '4.5'>(value.rating === 4 ? '4' : value.rating === 4.5 ? '4.5' : 'any');
  const [available, setAvailable] = useState(value.available);
  const minN = parsePrice(min);
  const maxN = parsePrice(max);
  const invalid = minN !== null && maxN !== null && minN > maxN;
  const apply = () => {
    if (invalid) return;
    onApply({ min: minN, max: maxN, rating: rating === '4' ? 4 : rating === '4.5' ? 4.5 : null, available });
  };
  return (
    <Drawer
      open
      onClose={onClose}
      title={t('filter.title')}
      width="400px"
      footer={
        <div className={styles.drawerFooter}>
          <Button
            variant="ghost"
            onClick={() => {
              setMin('');
              setMax('');
              setRating('any');
              setAvailable(false);
            }}
          >
            {t('filter.reset')}
          </Button>
          <Button variant="primary" onClick={apply} disabled={invalid}>
            {t('filter.apply')}
          </Button>
        </div>
      }
    >
      <div className={styles.filters}>
        <fieldset className={styles.fieldset}>
          <legend className={styles.legend}>{t('filter.price')}</legend>
          <div className={styles.priceInputs}>
            <TextField label={t('filter.min')} inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value.replace(/[^\d]/g, '').slice(0, 9))} placeholder="0" />
            <TextField
              label={t('filter.max')}
              inputMode="numeric"
              value={max}
              onChange={(e) => setMax(e.target.value.replace(/[^\d]/g, '').slice(0, 9))}
              error={invalid ? t('filter.invalidRange') : undefined}
            />
          </div>
          <div className={styles.quick} role="group" aria-label={t('filter.quick')}>
            {QUICK.map((q) => {
              const on = parsePrice(min) === q.min && parsePrice(max) === q.max;
              return (
                <button
                  key={q.key}
                  type="button"
                  className={styles.quickChip}
                  aria-pressed={on}
                  onClick={() => {
                    setMin(q.min === null ? '' : String(q.min));
                    setMax(q.max === null ? '' : String(q.max));
                  }}
                >
                  {t(q.key)}
                </button>
              );
            })}
          </div>
        </fieldset>
        <RadioGroup
          legend={t('filter.rating')}
          value={rating}
          onChange={setRating}
          options={[
            { value: 'any', label: t('filter.rating.any') },
            { value: '4', label: t('filter.rating.4') },
            { value: '4.5', label: t('filter.rating.4.5') },
          ]}
        />
        <Switch checked={available} onChange={setAvailable} label={t('filter.available')} />
      </div>
    </Drawer>
  );
}

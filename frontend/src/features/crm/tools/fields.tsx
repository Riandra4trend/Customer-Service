import { useId, useMemo } from 'react';
import { ITEM_REFUND_REASONS, REFUND_REASONS, type RefundReason } from '../../../lib/api';
import { formatRupiah } from '../../../lib/format';
import { useLabels, useT } from '../../../lib/i18n';
import { Select, Skeleton, TextField, cx } from '../../../ui';
import { useCustomerProfile, useOrderDetail } from '../api';
import { crmMessages } from '../i18n';
import { groupRupiah, parseRupiahInput, verticalOf } from '../logic';
import type { OrderItem } from '../types';
import styles from './Tools.module.css';

export { REFUND_REASONS };

/** Item claims need order lines and quantities; NOT_RECEIVED covers the whole order. */
export function isItemReason(reason: string): boolean {
  return (ITEM_REFUND_REASONS as readonly string[]).includes(reason);
}

/** Order picker: the customer's recent orders, with the conversation's order first. */
export function OrderSelect({
  customerId,
  currentOrderId,
  value,
  onChange,
  error,
  optional,
  label,
}: {
  customerId: string;
  currentOrderId: string | null;
  value: string;
  onChange: (orderId: string) => void;
  error?: string | null;
  optional?: boolean;
  label?: string;
}) {
  const t = useT(crmMessages);
  const labels = useLabels();
  const profile = useCustomerProfile(customerId);
  const options = useMemo(() => {
    const list = (profile.data?.recent_orders ?? []).map((o) => {
      const service = labels.vertical(verticalOf(o.vertical));
      return {
        value: o.order_id,
        label:
          o.order_id === currentOrderId
            ? t('field.orderCurrentNamed', { id: o.order_id, merchant: o.merchant, service })
            : t('field.orderOption', { id: o.order_id, merchant: o.merchant, service }),
      };
    });
    if (currentOrderId && !list.some((o) => o.value === currentOrderId)) {
      list.unshift({ value: currentOrderId, label: t('field.orderCurrent', { id: currentOrderId }) });
    }
    list.sort((a, b) => (a.value === currentOrderId ? -1 : b.value === currentOrderId ? 1 : 0));
    return list;
  }, [profile.data, currentOrderId, t, labels]);
  return (
    <Select
      label={label ?? t('field.order')}
      placeholder={optional ? t('field.orderNone') : t('field.orderPick')}
      options={options}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      required={!optional}
      error={error ?? undefined}
    />
  );
}

/** Refund / complaint reason in the order's wording (FOOD: "Salah menu", "Kualitas makanan"). */
export function ReasonSelect({
  value,
  onChange,
  error,
  vertical,
}: {
  value: string;
  onChange: (reason: RefundReason | '') => void;
  error?: string | null;
  vertical?: string | null;
}) {
  const t = useT(crmMessages);
  const labels = useLabels();
  return (
    <Select
      label={t('field.reason')}
      placeholder={t('field.reasonPick')}
      options={REFUND_REASONS.map((r) => ({ value: r, label: labels.refundReason(r, vertical) }))}
      value={value}
      onChange={(e) => onChange(e.target.value as RefundReason | '')}
      required
      error={error ?? undefined}
    />
  );
}

/** Rupiah input with "25.000" grouping as you type. */
export function AmountInput({
  value,
  onChange,
  hint,
  error,
  label,
}: {
  value: number | null;
  onChange: (amount: number | null) => void;
  hint?: string;
  error?: string | null;
  label?: string;
}) {
  const t = useT(crmMessages);
  return (
    <TextField
      label={label ?? t('field.amount')}
      inputMode="numeric"
      autoComplete="off"
      className="mono"
      value={groupRupiah(value)}
      onChange={(e) => onChange(parseRupiahInput(e.target.value))}
      hint={hint}
      error={error ?? undefined}
      required
    />
  );
}

/** Claimed quantity per order line (item_id -> quantity > 0). */
export type ClaimSelection = Record<string, number>;

/** What a line can still be claimed for: bought minus already claimed. */
export function claimableOf(item: OrderItem): number {
  return Math.max(0, item.quantity - (item.claimed_quantity ?? 0));
}

/** The selection as tool arguments: [{item_id, quantity}] for the lines with a quantity. */
export function selectionToItems(selection: ClaimSelection): { item_id: string; quantity: number }[] {
  return Object.entries(selection)
    .filter(([, q]) => q > 0)
    .map(([item_id, quantity]) => ({ item_id, quantity }));
}

/** "2x Kaos Polos Premium (Putih, L)" lines for the confirmation summary. */
export function selectionSummary(selection: ClaimSelection, items: readonly OrderItem[]): string[] {
  return items
    .filter((i) => i.item_id && (selection[i.item_id] ?? 0) > 0)
    .map((i) => `${selection[i.item_id ?? ''] ?? 0}x ${i.name}${i.variant ? ` (${i.variant})` : ''}`);
}

/**
 * Lines of the order with a quantity stepper each (0 up to what is still claimable). The policy prices the
 * claim per line and quantity; lines that were already fully claimed are shown but locked.
 */
export function ClaimItemsPicker({
  orderId,
  value,
  onChange,
  error,
}: {
  orderId: string;
  value: ClaimSelection;
  onChange: (next: ClaimSelection) => void;
  error?: string | null;
}) {
  const t = useT(crmMessages);
  const order = useOrderDetail(orderId);
  const hintId = useId();
  const errorId = useId();
  const food = verticalOf(order.data?.vertical) === 'FOOD';
  const setQty = (itemId: string, qty: number) => {
    const next = { ...value };
    if (qty > 0) next[itemId] = qty;
    else delete next[itemId];
    onChange(next);
  };
  const selectedTotal = (order.data?.items ?? []).reduce((sum, i) => sum + (i.item_id ? (value[i.item_id] ?? 0) * i.unit_price : 0), 0);

  return (
    <fieldset className={styles.fieldset} aria-describedby={error ? `${hintId} ${errorId}` : hintId}>
      <legend className={styles.legend}>{food ? t('field.itemsFood') : t('field.items')}</legend>
      <span id={hintId} className={styles.subtle}>
        {t('field.itemsHint')}
      </span>
      {order.isPending ? (
        <span className={styles.subtle}>
          <Skeleton width="60%" /> {t('field.itemsLoading')}
        </span>
      ) : (
        <ul className={styles.claimLines}>
          {(order.data?.items ?? []).map((item, index) => {
            const id = item.item_id ?? '';
            const claimable = claimableOf(item);
            const qty = id ? (value[id] ?? 0) : 0;
            const locked = !id || claimable === 0;
            return (
              <li key={id || `${item.name}-${index}`} className={cx(styles.claimLine, qty > 0 && styles.claimLineOn, locked && styles.claimLineLocked)}>
                <div className={styles.claimText}>
                  <span className={styles.claimName}>{item.name}</span>
                  {item.variant ? <span className={styles.subtle}>{item.variant}</span> : null}
                  <span className={styles.subtle}>
                    {t('field.claimFacts', { bought: item.quantity, price: formatRupiah(item.unit_price) })}
                    {item.claimed_quantity ? ` · ${t('field.claimedAlready', { count: item.claimed_quantity })}` : ''}
                  </span>
                </div>
                {locked ? (
                  <span className={styles.claimLocked}>{t('field.fullyClaimed')}</span>
                ) : (
                  <QuantityStepper
                    label={t('field.claimQty', { name: item.name })}
                    value={qty}
                    max={claimable}
                    onChange={(q) => setQty(id, q)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {selectedTotal > 0 ? <span className={styles.claimTotal}>{t('field.claimTotal', { amount: formatRupiah(selectedTotal) })}</span> : null}
      {error ? (
        <span id={errorId} className={styles.error}>
          {error}
        </span>
      ) : null}
    </fieldset>
  );
}

/** − [n] + with a real number input in the middle (typing works, so does the keyboard's up/down). */
function QuantityStepper({ label, value, max, onChange }: { label: string; value: number; max: number; onChange: (value: number) => void }) {
  const t = useT(crmMessages);
  const inputId = useId();
  const clamp = (n: number) => Math.max(0, Math.min(max, Number.isFinite(n) ? Math.round(n) : 0));
  return (
    <div className={styles.stepper} role="group" aria-label={label}>
      <button type="button" className={styles.stepperButton} aria-label={t('field.qtyLess')} disabled={value <= 0} onClick={() => onChange(clamp(value - 1))}>
        <span aria-hidden="true">&minus;</span>
      </button>
      <label htmlFor={inputId} className="visually-hidden">
        {label}
      </label>
      <input
        id={inputId}
        type="number"
        inputMode="numeric"
        min={0}
        max={max}
        value={value}
        onChange={(e) => onChange(clamp(Number(e.target.value)))}
        className={styles.stepperInput}
      />
      <span className={styles.stepperMax} aria-hidden="true">
        /{max}
      </span>
      <button type="button" className={styles.stepperButton} aria-label={t('field.qtyMore')} disabled={value >= max} onClick={() => onChange(clamp(value + 1))}>
        <span aria-hidden="true">+</span>
      </button>
    </div>
  );
}

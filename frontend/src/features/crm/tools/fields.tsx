import { useId, useMemo } from 'react';
import type { RefundReason } from '../../../lib/api';
import { formatRupiah } from '../../../lib/format';
import { useT } from '../../../lib/i18n';
import { Checkbox, Select, Skeleton, TextField } from '../../../ui';
import { useCustomerProfile, useOrderDetail } from '../api';
import { crmMessages } from '../i18n';
import { useCrmLabels } from '../labels';
import { groupRupiah, parseRupiahInput } from '../logic';
import styles from './Tools.module.css';

export const REFUND_REASONS: readonly RefundReason[] = ['WRONG_ITEM', 'MISSING_ITEM', 'DAMAGED_ITEM', 'QUALITY_ISSUE', 'NOT_RECEIVED'];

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
  const profile = useCustomerProfile(customerId);
  const options = useMemo(() => {
    const list = (profile.data?.recent_orders ?? []).map((o) => ({
      value: o.order_id,
      label: o.order_id === currentOrderId ? t('field.orderCurrent', { id: o.order_id }) : t('field.orderOption', { id: o.order_id, merchant: o.merchant }),
    }));
    if (currentOrderId && !list.some((o) => o.value === currentOrderId)) {
      list.unshift({ value: currentOrderId, label: t('field.orderCurrent', { id: currentOrderId }) });
    }
    list.sort((a, b) => (a.value === currentOrderId ? -1 : b.value === currentOrderId ? 1 : 0));
    return list;
  }, [profile.data, currentOrderId, t]);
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

export function ReasonSelect({ value, onChange, error }: { value: string; onChange: (reason: RefundReason | '') => void; error?: string | null }) {
  const t = useT(crmMessages);
  const crm = useCrmLabels();
  return (
    <Select
      label={t('field.reason')}
      placeholder={t('field.reasonPick')}
      options={REFUND_REASONS.map((r) => ({ value: r, label: crm.refundReason(r) }))}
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

/** Item checkboxes from the order detail (the refund policy works per item). */
export function ItemsPicker({ orderId, value, onChange, error }: { orderId: string; value: string[]; onChange: (items: string[]) => void; error?: string | null }) {
  const t = useT(crmMessages);
  const order = useOrderDetail(orderId);
  const hintId = useId();
  const errorId = useId();
  return (
    <fieldset className={styles.fieldset} aria-describedby={error ? `${hintId} ${errorId}` : hintId}>
      <legend className={styles.legend}>{t('field.items')}</legend>
      <span id={hintId} className={styles.subtle}>
        {t('field.itemsHint')}
      </span>
      <div className={styles.items}>
        {order.isPending ? (
          <span className={styles.subtle}>
            <Skeleton width="60%" /> {t('field.itemsLoading')}
          </span>
        ) : (
          (order.data?.items ?? []).map((item) => {
            const checked = value.includes(item.name);
            return (
              <Checkbox
                key={item.name}
                label={`${item.quantity}x ${item.name}`}
                description={formatRupiah(item.unit_price * item.quantity)}
                checked={checked}
                onChange={() => onChange(checked ? value.filter((v) => v !== item.name) : [...value, item.name])}
              />
            );
          })
        )}
      </div>
      {error ? (
        <span id={errorId} className={styles.error}>
          {error}
        </span>
      ) : null}
    </fieldset>
  );
}

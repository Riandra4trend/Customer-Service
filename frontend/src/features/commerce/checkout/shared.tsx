/**
 * Pieces both checkouts share: delivery address (default from the profile, editable for this order), payment
 * method, the live price summary, the sticky "place order" bar, quote / checkout problems with fixes, and the
 * place-order flow (idempotent POST, clear the ordered lines, go to the order).
 */
import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { CustomerIcon, type CustomerIconName } from '../../../app/shell/customerIcons';
import { describeError, isApiError } from '../../../lib/api';
import type { CartLine } from '../../../lib/cart';
import type { CheckoutIn, PaymentMethod, Quote, ShopProfile, Vertical } from '../../../lib/api/types';
import { formatRupiah } from '../../../lib/format';
import { useLabels, useLang } from '../../../lib/i18n';
import { Button, Dialog, RadioGroup, Skeleton, Spinner, TextArea, toast } from '../../../ui';
import { usePlaceOrder } from '../api';
import { ADDRESS_MAX } from '../logic';
import { useCommerceT } from '../parts';
import styles from './checkout.module.css';

// ------------------------------------------------------------------------------------------ layout

export function CheckoutCard({ title, icon, action, children, id, className }: { title: ReactNode; icon?: CustomerIconName; action?: ReactNode; children: ReactNode; id: string; className?: string }) {
  return (
    <section className={[styles.card, className ?? ''].join(' ')} aria-labelledby={id}>
      <div className={styles.cardHead}>
        <h2 id={id} className={styles.cardTitle}>
          {icon ? <CustomerIcon name={icon} size={20} /> : null}
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

// ------------------------------------------------------------------------------------------ address

export function AddressCard({
  vertical,
  profile,
  loading,
  custom,
  onChange,
}: {
  vertical: Vertical;
  profile: ShopProfile | undefined;
  loading: boolean;
  /** The address typed for this order (null = the profile's default). */
  custom: string | null;
  onChange: (address: string | null) => void;
}) {
  const t = useCommerceT();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const current = custom ?? profile?.default_address ?? null;
  const openEditor = () => {
    setDraft(current ?? '');
    setError(null);
    setOpen(true);
  };
  const save = () => {
    const value = draft.trim();
    if (!value) {
      setError(t('checkout.addressRequired'));
      return;
    }
    onChange(value === (profile?.default_address ?? '').trim() ? null : value);
    setOpen(false);
  };
  return (
    <CheckoutCard
      id={`address-${vertical}`}
      title={vertical === 'FOOD' ? t('checkout.addressFood') : t('checkout.address')}
      icon="pin"
      action={
        <Button size="sm" variant="ghost" onClick={openEditor} disabled={loading}>
          {t('checkout.addressChange')}
        </Button>
      }
    >
      {loading ? (
        <Skeleton lines={2} />
      ) : (
        <div className={styles.address}>
          {profile ? (
            <p className={styles.addressWho}>
              <strong>{profile.name}</strong>
              {profile.phone ? <span className={styles.muted}> · {profile.phone}</span> : null}
              <span className={custom ? styles.addressTagCustom : styles.addressTag}>{custom ? t('checkout.addressCustom') : t('checkout.addressDefault')}</span>
            </p>
          ) : null}
          <p className={styles.addressText}>{current ?? t('checkout.addressNone')}</p>
        </div>
      )}
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={t('checkout.addressTitle')}
        footer={
          <>
            {custom ? (
              <Button
                variant="ghost"
                onClick={() => {
                  onChange(null);
                  setOpen(false);
                }}
              >
                {t('checkout.addressReset')}
              </Button>
            ) : null}
            <Button variant="primary" onClick={save}>
              {t('checkout.addressSave')}
            </Button>
          </>
        }
      >
        <TextArea
          label={t('checkout.addressLabel')}
          hint={t('checkout.addressHint')}
          error={error ?? undefined}
          value={draft}
          maxLength={ADDRESS_MAX}
          minRows={3}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          data-autofocus
        />
      </Dialog>
    </CheckoutCard>
  );
}

// ------------------------------------------------------------------------------------------ payment

const METHOD_ICON: Record<PaymentMethod, CustomerIconName> = {
  EWALLET: 'wallet',
  CARD: 'receipt',
  BANK_TRANSFER: 'document',
  COD: 'bag',
};

const MARKET_METHODS: readonly PaymentMethod[] = ['EWALLET', 'CARD', 'BANK_TRANSFER', 'COD'];
const FOOD_METHODS: readonly PaymentMethod[] = ['EWALLET', 'CARD', 'COD'];

export function defaultMethods(vertical: Vertical): readonly PaymentMethod[] {
  return vertical === 'FOOD' ? FOOD_METHODS : MARKET_METHODS;
}

export function PaymentPicker({ vertical, methods, value, onChange }: { vertical: Vertical; methods: readonly PaymentMethod[]; value: PaymentMethod; onChange: (m: PaymentMethod) => void }) {
  const t = useCommerceT();
  const labels = useLabels();
  return (
    <CheckoutCard id={`payment-${vertical}`} title={t('checkout.payment')} icon="wallet">
      <RadioGroup
        legend={t('checkout.payment')}
        hideLegend
        name={`payment-${vertical}`}
        value={value}
        onChange={onChange}
        className={styles.payment}
        options={methods.map((m) => ({
          value: m,
          label: (
            <span className={styles.methodLabel}>
              <CustomerIcon name={METHOD_ICON[m]} size={18} />
              {labels.paymentMethod(m, vertical)}
            </span>
          ),
          hint: vertical === 'FOOD' && m === 'COD' ? t('checkout.paymentHint.FOOD.COD') : t(`checkout.paymentHint.${m}`),
        }))}
      />
      <p className={styles.secure}>
        <CustomerIcon name="lock" size={14} />
        {t('checkout.secure')}
      </p>
    </CheckoutCard>
  );
}

// ------------------------------------------------------------------------------------------ summary

export function SummaryRows({ quote, vertical, itemCount }: { quote: Quote; vertical: Vertical; itemCount: number }) {
  const t = useCommerceT();
  const totals = quote.totals;
  return (
    <dl className={styles.summaryRows}>
      <div className={styles.summaryRow}>
        <dt>
          {vertical === 'FOOD' ? t('checkout.subtotalFood') : t('checkout.subtotal')} <span className={styles.muted}>({vertical === 'FOOD' ? t('checkout.itemsFood', { count: itemCount }) : t('checkout.items', { count: itemCount })})</span>
        </dt>
        <dd className="mono">{formatRupiah(totals.subtotal)}</dd>
      </div>
      <div className={styles.summaryRow}>
        <dt>{vertical === 'FOOD' ? t('checkout.deliveryFee') : t('checkout.shippingFee')}</dt>
        <dd className="mono">{formatRupiah(totals.shipping_fee)}</dd>
      </div>
      <div className={styles.summaryRow}>
        <dt>{t('checkout.serviceFee')}</dt>
        <dd className="mono">{formatRupiah(totals.service_fee)}</dd>
      </div>
      {totals.discount > 0 ? (
        <div className={[styles.summaryRow, styles.summarySaving].join(' ')}>
          <dt>{t('checkout.discount')}</dt>
          <dd className="mono">-{formatRupiah(totals.discount)}</dd>
        </div>
      ) : null}
      {totals.shipping_discount > 0 ? (
        <div className={[styles.summaryRow, styles.summarySaving].join(' ')}>
          <dt>{t('checkout.shippingDiscount')}</dt>
          <dd className="mono">-{formatRupiah(totals.shipping_discount)}</dd>
        </div>
      ) : null}
      <div className={[styles.summaryRow, styles.summaryTotal].join(' ')}>
        <dt>{t('checkout.total')}</dt>
        <dd className="mono">{formatRupiah(totals.total)}</dd>
      </div>
    </dl>
  );
}

export interface PlaceControlProps {
  vertical: Vertical;
  quote: Quote | undefined;
  quoteLoading: boolean;
  /** The quote shown is for an older body (a newer one is on its way). */
  recalculating: boolean;
  itemCount: number;
  disabledReason: string | null;
  placing: boolean;
  onPlace: () => void;
  children?: ReactNode;
}

/** Desktop: summary card with the button (sticky in the side column). Phones: the card stays in the flow. */
export function SummaryCard(props: PlaceControlProps) {
  const t = useCommerceT();
  const { vertical, quote, quoteLoading, recalculating, itemCount, disabledReason, placing, onPlace, children } = props;
  const savings = quote ? quote.totals.discount + quote.totals.shipping_discount : 0;
  return (
    <section className={[styles.card, styles.summary].join(' ')} aria-labelledby={`summary-${vertical}`} aria-busy={quoteLoading || recalculating || undefined}>
      <div className={styles.cardHead}>
        <h2 id={`summary-${vertical}`} className={styles.cardTitle}>
          <CustomerIcon name="receipt" size={20} />
          {t('checkout.summary')}
        </h2>
        {recalculating ? (
          <span className={styles.recalc} role="status">
            <Spinner size={14} />
            <span>{t('checkout.recalculating')}</span>
          </span>
        ) : null}
      </div>
      {quote ? <SummaryRows quote={quote} vertical={vertical} itemCount={itemCount} /> : quoteLoading ? <Skeleton lines={5} /> : null}
      {savings > 0 ? <p className={styles.savings}>{t('voucher.saved', { amount: formatRupiah(savings) })}</p> : null}
      {children}
      <div className={styles.summaryButton}>
        <Button variant="primary" size="lg" fullWidth loading={placing} disabled={!!disabledReason || !quote} onClick={onPlace} aria-describedby={disabledReason ? `place-why-${vertical}` : undefined}>
          {placing ? t('checkout.placing') : vertical === 'FOOD' ? t('checkout.placeFood') : t('checkout.place')}
        </Button>
        {disabledReason ? (
          <p id={`place-why-${vertical}`} className={styles.why}>
            {disabledReason}
          </p>
        ) : null}
      </div>
    </section>
  );
}

/** Phones: total + button pinned above the bottom navigation. */
export function PlaceBar(props: PlaceControlProps) {
  const t = useCommerceT();
  const { vertical, quote, recalculating, disabledReason, placing, onPlace } = props;
  return (
    <div className={styles.placeBar}>
      <div className={styles.placeTotal}>
        <span className={styles.placeLabel}>{t('checkout.total')}</span>
        <span className={styles.placeAmount}>
          {quote ? formatRupiah(quote.totals.total) : '…'}
          {recalculating ? <Spinner size={12} /> : null}
        </span>
      </div>
      <Button variant="primary" loading={placing} disabled={!!disabledReason || !quote} onClick={onPlace}>
        {vertical === 'FOOD' ? t('checkout.placeFood') : t('checkout.place')}
      </Button>
    </div>
  );
}

// ------------------------------------------------------------------------------------------ problems

export interface ProblemFixes {
  /** Lines of the checkout (to name the product of an error). */
  lines: readonly CartLine[];
  onRemove?: (line: CartLine) => void;
  onSetQuantity?: (line: CartLine, quantity: number) => void;
  onFixOptions?: (line: CartLine) => void;
}

function detailString(details: unknown, key: string): string | null {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return null;
  const v = (details as Record<string, unknown>)[key];
  return typeof v === 'string' || typeof v === 'number' ? String(v) : null;
}

/** A quote / checkout error in words, with a fix when the error names a cart line. */
export function CheckoutProblem({ error, title, fixes }: { error: unknown; title: string; fixes: ProblemFixes }) {
  const t = useCommerceT();
  const { lang } = useLang();
  if (!error) return null;
  let message = describeError(error, lang);
  let actions: ReactNode = null;
  if (isApiError(error)) {
    const productId = detailString(error.details, 'product_id');
    const line = productId ? fixes.lines.find((l) => l.productId.toUpperCase() === productId.toUpperCase()) : undefined;
    const name = line?.name ?? t('error.thisItem');
    const group = detailString(error.details, 'group') ?? '';
    switch (error.code) {
      case 'product_unavailable':
        message = t('error.product_unavailable', { name });
        break;
      case 'product_not_found':
        message = t('error.product_not_found', { name });
        break;
      case 'out_of_stock': {
        const stock = Number(detailString(error.details, 'stock') ?? '0');
        message = t('error.out_of_stock', { name, stock });
        if (line && stock > 0 && fixes.onSetQuantity) {
          actions = (
            <Button size="sm" variant="secondary" onClick={() => fixes.onSetQuantity?.(line, stock)}>
              {t('error.setQuantity', { stock })}
            </Button>
          );
        }
        break;
      }
      case 'option_required':
        message = t('error.option_required', { name, group });
        break;
      case 'invalid_option':
        message = t('error.invalid_option', { name, group });
        break;
      case 'payment_method_not_allowed':
        message = t('error.payment_method_not_allowed');
        break;
      case 'multiple_restaurants':
        message = t('error.multiple_restaurants');
        break;
      case 'rate_limited':
        message = t('error.rate_limited');
        break;
      default:
        break;
    }
    if (line && ['product_unavailable', 'product_not_found', 'out_of_stock', 'option_required', 'invalid_option'].includes(error.code)) {
      actions = (
        <>
          {actions}
          {(error.code === 'option_required' || error.code === 'invalid_option') && fixes.onFixOptions ? (
            <Button size="sm" variant="secondary" onClick={() => fixes.onFixOptions?.(line)}>
              {t('error.fixOptions')}
            </Button>
          ) : null}
          {fixes.onRemove ? (
            <Button size="sm" variant="ghost" onClick={() => fixes.onRemove?.(line)}>
              {t('error.removeItem')}
            </Button>
          ) : null}
        </>
      );
    }
  }
  return (
    <div className={styles.problem} role="alert">
      <CustomerIcon name="warning" size={18} className={styles.problemIcon} />
      <div className={styles.problemText}>
        <p className={styles.problemTitle}>{title}</p>
        <p>{message}</p>
        {actions ? <div className={styles.problemActions}>{actions}</div> : null}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------ place + go

/**
 * Places the order (idempotent, see usePlaceOrder), then clears what was ordered and opens the order: one order
 * → its detail page (VA orders show the payment panel there), several → the order list.
 */
export function usePlaceAndGo(vertical: Vertical, clearOrdered: () => void) {
  const t = useCommerceT();
  const navigate = useNavigate();
  const placer = usePlaceOrder();
  const [placedIds, setPlacedIds] = useState<string[] | null>(null);
  const place = async (body: CheckoutIn) => {
    const result = await placer.place(body);
    const ids = result.orders.map((o) => o.order_id);
    setPlacedIds(ids);
    clearOrdered();
    const va = result.orders.some((o) => o.payment.method === 'BANK_TRANSFER' && o.status === 'AWAITING_PAYMENT');
    if (ids.length === 1 && ids[0]) {
      toast.success(t('checkout.placedOne', { id: ids[0] }), va ? { description: t('checkout.placedVa') } : undefined);
      void navigate(`/orders/${encodeURIComponent(ids[0])}`, { replace: true });
    } else {
      toast.success(t('checkout.placedMany', { count: ids.length }), va ? { description: t('checkout.placedVa') } : undefined);
      void navigate(vertical === 'FOOD' ? '/orders?v=FOOD' : '/orders?v=MARKET', { replace: true });
    }
    return result;
  };
  return { place, pending: placer.pending, error: placer.error, resetError: placer.resetError, placedIds };
}

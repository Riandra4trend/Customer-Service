import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { CustomerIcon } from '../../../app/shell/customerIcons';
import { isApiError } from '../../../lib/api';
import type { PaymentMethod, QuoteGroup, ShippingOption } from '../../../lib/api/types';
import { useCart, type CartLine, type MarketCartGroup } from '../../../lib/cart';
import { formatDate, formatRupiah } from '../../../lib/format';
import { useLang } from '../../../lib/i18n';
import { Drawer, EmptyState, LinkButton, PageHeader, RadioGroup, Skeleton, TextArea } from '../../../ui';
import { useProfile, useVouchers } from '../../orders/api';
import { ItemTile } from '../../orders/ItemTile';
import { StoreName } from '../../orders/OrderBits';
import { useDebouncedValue, useQuote } from '../api';
import { buildMarketCheckout, checkoutLimitIssue, ORDER_NOTES_MAX, selectedGroups } from '../logic';
import { Notice, useCommerceT } from '../parts';
import { nextVoucherState, VoucherSection, type VoucherState } from '../vouchers';
import { AddressCard, CheckoutCard, CheckoutProblem, defaultMethods, PaymentPicker, PlaceBar, SummaryCard, usePlaceAndGo } from './shared';
import styles from './checkout.module.css';

/**
 * Marketplace checkout (Shopee-like): address, one block per store with its items and courier choice, voucher,
 * payment, a live server quote, then "Buat Pesanan" = one order per store. Only the ticked cart lines are ordered.
 */
export function CheckoutPage() {
  const t = useCommerceT();
  const { lang } = useLang();
  const navigate = useNavigate();
  const cart = useCart();
  const profile = useProfile();
  const vouchers = useVouchers('MARKET');
  const groups = useMemo(() => selectedGroups(cart.state.market), [cart.state.market]);
  const [address, setAddress] = useState<string | null>(null);
  const [shipping, setShipping] = useState<Record<string, string>>({});
  const [payment, setPayment] = useState<PaymentMethod>('EWALLET');
  const [notes, setNotes] = useState('');
  const [voucher, setVoucher] = useState<VoucherState | null>(null);
  const [shippingFor, setShippingFor] = useState<string | null>(null);

  const voucherCode = voucher && voucher.status !== 'rejected' ? voucher.code : null;
  // Notes never change prices: they join the body only when the order is placed.
  const body = useMemo(
    () => buildMarketCheckout(cart.state.market, { shipping, voucherCode, paymentMethod: payment, address }),
    [cart.state.market, shipping, voucherCode, payment, address],
  );
  const limit = checkoutLimitIssue(body);
  const debounced = useDebouncedValue(body, 250);
  const quote = useQuote(limit ? null : debounced);
  const bodyKey = JSON.stringify(body);
  const fresh = !!quote.data && !quote.isPlaceholderData && !quote.isFetching && JSON.stringify(debounced) === bodyKey;

  // Follow the quote's verdict on the voucher (render-time sync: applied, or rejected with the server's reason).
  if (fresh) {
    const next = nextVoucherState(voucher, quote.data?.voucher);
    if (next) setVoucher(next);
  }

  const placer = usePlaceAndGo('MARKET', () => cart.clear('MARKET', { selectedOnly: true }));
  const lines = groups.flatMap((g) => g.lines);
  const itemCount = lines.reduce((n, l) => n + l.quantity, 0);
  const subtotal = lines.reduce((n, l) => n + l.unitPrice * l.quantity, 0);
  const hasAddress = !!(address ?? profile.data?.default_address);

  if (groups.length === 0) {
    return (
      <div className={styles.page}>
        <PageHeader title={t('checkout.title')} back={{ to: '/cart', label: t('checkout.backCart') }} />
        {placer.placedIds ? (
          <Skeleton height={240} radius="md" />
        ) : (
          <EmptyState
            icon="bag"
            title={t('checkout.empty.title')}
            body={t('checkout.empty.body')}
            action={
              <LinkButton to="/cart" variant="primary" icon={<CustomerIcon name="cart" size={18} />}>
                {t('checkout.empty.cta')}
              </LinkButton>
            }
          />
        )}
      </div>
    );
  }

  const disabledReason = limit
    ? t(`checkout.limit.${limit}`)
    : !hasAddress && !profile.isPending
      ? t('checkout.addressRequired')
      : quote.isError && !quote.isFetching
        ? t('checkout.quoteError')
        : voucher?.status === 'pending' || !fresh
          ? t('checkout.waitQuote')
          : null;

  const place = async () => {
    if (!body) return;
    try {
      await placer.place({ ...body, ...(notes.trim() ? { notes: notes.trim().slice(0, ORDER_NOTES_MAX) } : {}) });
    } catch (error) {
      if (!isApiError(error)) return;
      if (error.code === 'voucher_invalid' && voucher) setVoucher({ ...voucher, status: 'rejected', message: error.message });
      if (error.code === 'invalid_shipping_option') {
        const merchant = !Array.isArray(error.details) ? error.details.merchant_id : null;
        if (typeof merchant === 'string') setShipping(({ [merchant]: _dropped, ...rest }) => rest);
      }
      void quote.refetch();
    }
  };

  const fixes = {
    lines,
    onRemove: (line: CartLine) => cart.remove('MARKET', line.key),
    onSetQuantity: (line: CartLine, quantity: number) => cart.setQuantity('MARKET', line.key, quantity),
    onFixOptions: (line: CartLine) => void navigate(`/shop/product/${encodeURIComponent(line.productId)}`),
  };
  const control = {
    vertical: 'MARKET' as const,
    quote: quote.data,
    quoteLoading: quote.isPending,
    recalculating: !!quote.data && !fresh && !limit,
    itemCount,
    disabledReason,
    placing: placer.pending,
    onPlace: () => void place(),
  };
  const shippingGroup = shippingFor ? quote.data?.groups.find((g) => g.merchant.id === shippingFor) : undefined;

  return (
    <div className={styles.page}>
      <PageHeader title={t('checkout.title')} back={{ to: '/cart', label: t('checkout.backCart') }} />
      <div className={styles.layout}>
        <div className={styles.main}>
          <AddressCard vertical="MARKET" profile={profile.data} loading={profile.isPending} custom={address} onChange={setAddress} />
          {limit ? <Notice tone="danger" title={t(`checkout.limit.${limit}`)} /> : null}
          {quote.isError && !quote.isFetching ? <CheckoutProblem error={quote.error} title={t('checkout.quoteError')} fixes={fixes} /> : null}
          {groups.map((group, i) => (
            <StoreBlock
              key={group.store.id}
              index={i + 1}
              group={group}
              quoteGroup={quote.data?.groups.find((g) => g.merchant.id === group.store.id)}
              loading={quote.isPending}
              onChangeShipping={() => setShippingFor(group.store.id)}
              lang={lang}
            />
          ))}
          <CheckoutCard id="notes-market" title={t('checkout.notesMarket')} icon="note">
            <TextArea
              label={t('checkout.notesMarket')}
              hideLabel
              hint={t('checkout.notesHint')}
              placeholder={t('checkout.notesPlaceholderMarket')}
              value={notes}
              maxLength={ORDER_NOTES_MAX}
              minRows={2}
              onChange={(e) => setNotes(e.target.value)}
            />
          </CheckoutCard>
          <div className={styles.card}>
            <VoucherSection
              vertical="MARKET"
              state={voucher}
              onApply={(code) => setVoucher({ code, status: 'pending' })}
              onRemove={() => setVoucher(null)}
              vouchers={vouchers.data?.vouchers ?? []}
              subtotal={subtotal}
              merchantIds={groups.map((g) => g.store.id)}
            />
          </div>
          <PaymentPicker vertical="MARKET" methods={quote.data?.payment_methods ?? defaultMethods('MARKET')} value={payment} onChange={setPayment} />
        </div>
        <aside className={styles.aside}>
          {placer.error ? <CheckoutProblem error={placer.error} title={t('checkout.placeError')} fixes={fixes} /> : null}
          <SummaryCard {...control}>
            {groups.length > 1 ? (
              <p className={styles.ordersNote}>
                <CustomerIcon name="info" size={14} />
                {t('checkout.ordersNote', { count: groups.length })}
              </p>
            ) : null}
          </SummaryCard>
        </aside>
      </div>
      <PlaceBar {...control} />
      <ShippingDrawer
        group={shippingGroup}
        storeName={groups.find((g) => g.store.id === shippingFor)?.store.name ?? ''}
        open={!!shippingFor}
        onClose={() => setShippingFor(null)}
        onPick={(courier) => {
          if (shippingFor) setShipping((s) => ({ ...s, [shippingFor]: courier }));
          setShippingFor(null);
        }}
      />
    </div>
  );
}

function StoreBlock({
  index,
  group,
  quoteGroup,
  loading,
  onChangeShipping,
  lang,
}: {
  index: number;
  group: MarketCartGroup;
  quoteGroup: QuoteGroup | undefined;
  loading: boolean;
  onChangeShipping: () => void;
  lang: 'id' | 'en';
}) {
  const t = useCommerceT();
  const chosen = quoteGroup?.shipping_options?.find((o) => o.courier_id === quoteGroup.shipping_option);
  const count = group.lines.reduce((n, l) => n + l.quantity, 0);
  const headingId = `store-${group.store.id}`;
  return (
    <section className={[styles.card, styles.group].join(' ')} aria-labelledby={headingId}>
      <div className={styles.groupHead}>
        <span className={styles.groupLabel}>{t('checkout.order', { n: index })}</span>
        {quoteGroup?.eta_at ? <span className={styles.muted}>{t('checkout.etaMarket', { date: formatDate(quoteGroup.eta_at, lang) })}</span> : null}
      </div>
      <h2 id={headingId} className={styles.cardTitle}>
        <Link to={`/shop/store/${encodeURIComponent(group.store.id)}`} className={styles.storeLink}>
          <StoreName name={group.store.name} badge={group.store.badge ?? null} vertical="MARKET" />
        </Link>
      </h2>
      <ul className={styles.items}>
        {group.lines.map((line, i) => {
          const q = quoteGroup?.items[i];
          const matches = q && q.product_id.toUpperCase() === line.productId.toUpperCase();
          const unit = matches ? q.unit_price : line.unitPrice;
          return (
            <li key={line.key} className={styles.item}>
              <ItemTile category={line.category} name={line.name} vertical="MARKET" size="md" />
              <span className={styles.itemText}>
                <span className={styles.itemName}>{line.name}</span>
                {line.variant ? <span className={styles.itemSub}>{t('cart.variant', { variant: line.variant })}</span> : null}
                <span className={styles.itemSub}>
                  {line.quantity} × {formatRupiah(unit)}
                </span>
              </span>
              <span className={styles.itemPrice}>{formatRupiah(matches ? q.amount : unit * line.quantity)}</span>
            </li>
          );
        })}
      </ul>
      <button type="button" className={styles.shipping} onClick={onChangeShipping} disabled={!quoteGroup?.shipping_options?.length} aria-label={t('checkout.shippingChange', { store: group.store.name })}>
        <CustomerIcon name="truck" size={20} />
        <span className={styles.shippingText}>
          {chosen ? (
            <>
              <span className={styles.shippingName}>
                {chosen.service} · {chosen.name}
              </span>
              <span className={styles.itemSub}>{t('checkout.shippingEta', { eta: chosen.eta_label })}</span>
            </>
          ) : loading ? (
            <span className={styles.itemSub}>{t('checkout.shippingLoading')}</span>
          ) : (
            <span className={styles.shippingName}>{t('checkout.shipping')}</span>
          )}
        </span>
        {chosen ? <span className={styles.shippingFee}>{formatRupiah(chosen.fee)}</span> : null}
        <CustomerIcon name="chevron-right" size={18} />
      </button>
      {quoteGroup ? (
        <dl className={styles.groupTotals}>
          <div className={styles.groupTotalRow}>
            <dt>{t('checkout.storeSubtotal', { count })}</dt>
            <dd>{formatRupiah(quoteGroup.subtotal)}</dd>
          </div>
          {quoteGroup.discount > 0 ? (
            <div className={[styles.groupTotalRow, styles.saving].join(' ')}>
              <dt>{t('checkout.storeDiscount')}</dt>
              <dd>-{formatRupiah(quoteGroup.discount)}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
    </section>
  );
}

function ShippingDrawer({
  group,
  storeName,
  open,
  onClose,
  onPick,
}: {
  group: QuoteGroup | undefined;
  storeName: string;
  open: boolean;
  onClose: () => void;
  onPick: (courierId: string) => void;
}) {
  const t = useCommerceT();
  const options: ShippingOption[] = group?.shipping_options ?? [];
  return (
    <Drawer open={open} onClose={onClose} title={t('checkout.shippingTitle', { store: storeName })} width="420px">
      <RadioGroup
        legend={t('checkout.shipping')}
        hideLegend
        name="shipping-option"
        value={group?.shipping_option ?? ''}
        onChange={onPick}
        options={options.map((o) => ({
          value: o.courier_id,
          label: (
            <span className={styles.shippingOption}>
              <span className={styles.shippingName}>
                {o.service} · {o.name}
              </span>
              <span className={styles.shippingFee}>{formatRupiah(o.fee)}</span>
            </span>
          ),
          hint: t('checkout.shippingEta', { eta: o.eta_label }),
        }))}
      />
    </Drawer>
  );
}

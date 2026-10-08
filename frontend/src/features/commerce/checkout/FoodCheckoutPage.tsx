import { useMemo, useState } from 'react';
import { CustomerIcon } from '../../../app/shell/customerIcons';
import { isApiError } from '../../../lib/api';
import type { PaymentMethod } from '../../../lib/api/types';
import { useCart, type CartLine } from '../../../lib/cart';
import { formatRupiah, formatTime } from '../../../lib/format';
import { useLabels, useLang } from '../../../lib/i18n';
import { Button, EmptyState, LinkButton, PageHeader, Skeleton, TextArea } from '../../../ui';
import { useProfile, useVouchers } from '../../orders/api';
import { useDebouncedValue, useQuote } from '../api';
import { OptionSheet } from '../food/OptionSheet';
import { buildFoodCheckout, ORDER_NOTES_MAX } from '../logic';
import { CatalogTile, formatKm, Notice, QuantityStepper, RestaurantTile, useCommerceT } from '../parts';
import { nextVoucherState, VoucherSection, type VoucherState } from '../vouchers';
import { AddressCard, CheckoutCard, CheckoutProblem, defaultMethods, PaymentPicker, PlaceBar, SummaryCard, usePlaceAndGo } from './shared';
import styles from './checkout.module.css';

/**
 * Food checkout (GoFood-like, one restaurant): delivery address + a note for the driver, the dishes with their
 * options and notes (editable in the option sheet, quantity steppers), delivery fee by distance, food vouchers,
 * payment (e-wallet, card or cash), a live quote, then "Pesan Sekarang" → the order page where the simulation
 * moves it (restaurant, driver, delivery).
 */
export function FoodCheckoutPage() {
  const t = useCommerceT();
  const { lang } = useLang();
  const labels = useLabels();
  const cart = useCart();
  const food = cart.state.food;
  const profile = useProfile();
  const vouchers = useVouchers('FOOD');
  const [address, setAddress] = useState<string | null>(null);
  const [payment, setPayment] = useState<PaymentMethod>('EWALLET');
  const [notes, setNotes] = useState('');
  const [voucher, setVoucher] = useState<VoucherState | null>(null);
  const [editing, setEditing] = useState<CartLine | null>(null);

  const restaurantId = food.restaurant?.id ?? null;
  const voucherCode = voucher && voucher.status !== 'rejected' ? voucher.code : null;
  const body = useMemo(
    () => buildFoodCheckout(restaurantId, food.lines, { voucherCode, paymentMethod: payment, address }),
    [restaurantId, food.lines, voucherCode, payment, address],
  );
  const debounced = useDebouncedValue(body, 250);
  const quote = useQuote(debounced);
  const fresh = !!quote.data && !quote.isPlaceholderData && !quote.isFetching && JSON.stringify(debounced) === JSON.stringify(body);
  if (fresh) {
    const next = nextVoucherState(voucher, quote.data?.voucher);
    if (next) setVoucher(next);
  }

  const placer = usePlaceAndGo('FOOD', () => cart.clear('FOOD'));
  const itemCount = food.lines.reduce((n, l) => n + l.quantity, 0);
  const subtotal = food.lines.reduce((n, l) => n + l.unitPrice * l.quantity, 0);
  const hasAddress = !!(address ?? profile.data?.default_address);
  const merchant = quote.data?.groups[0]?.merchant;
  const group = quote.data?.groups[0];
  const menuPath = restaurantId ? `/food/restaurant/${encodeURIComponent(restaurantId)}` : '/food';

  if (!food.restaurant || food.lines.length === 0) {
    return (
      <div className={styles.page}>
        <PageHeader title={t('foodCheckout.title')} back={{ to: '/food', label: t('restaurant.back') }} />
        {placer.placedIds ? (
          <Skeleton height={240} radius="md" />
        ) : (
          <EmptyState
            icon="search"
            title={t('foodCheckout.empty.title')}
            body={t('foodCheckout.empty.body')}
            action={
              <LinkButton to="/food" variant="primary" icon={<CustomerIcon name="food" size={18} />}>
                {t('foodCheckout.empty.cta')}
              </LinkButton>
            }
          />
        )}
      </div>
    );
  }

  const disabledReason = !hasAddress && !profile.isPending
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
      if (isApiError(error) && error.code === 'voucher_invalid' && voucher) setVoucher({ ...voucher, status: 'rejected', message: error.message });
      void quote.refetch();
    }
  };

  const fixes = {
    lines: food.lines,
    onRemove: (line: CartLine) => cart.remove('FOOD', line.key),
    onSetQuantity: (line: CartLine, quantity: number) => cart.setQuantity('FOOD', line.key, quantity),
    onFixOptions: (line: CartLine) => setEditing(line),
  };
  const control = {
    vertical: 'FOOD' as const,
    quote: quote.data,
    quoteLoading: quote.isPending,
    recalculating: !!quote.data && !fresh,
    itemCount,
    disabledReason,
    placing: placer.pending,
    onPlace: () => void place(),
  };

  return (
    <div className={styles.page}>
      <PageHeader title={t('foodCheckout.title')} back={{ to: menuPath, label: t('foodCheckout.back') }} />
      <div className={styles.layout}>
        <div className={styles.main}>
          <AddressCard vertical="FOOD" profile={profile.data} loading={profile.isPending} custom={address} onChange={setAddress} />
          <CheckoutCard id="driver-notes" title={t('checkout.notesFood')} icon="scooter">
            <TextArea
              label={t('checkout.notesFood')}
              hideLabel
              hint={t('checkout.notesHint')}
              placeholder={t('checkout.notesPlaceholderFood')}
              value={notes}
              maxLength={ORDER_NOTES_MAX}
              minRows={2}
              onChange={(e) => setNotes(e.target.value)}
            />
          </CheckoutCard>
          {quote.isError && !quote.isFetching ? <CheckoutProblem error={quote.error} title={t('checkout.quoteError')} fixes={fixes} /> : null}

          <section className={[styles.card, styles.group].join(' ')} aria-labelledby="food-items">
            <div className={styles.restaurantHead}>
              <span className={styles.restaurantTile}>
                {merchant ? <RestaurantTile store={merchant} /> : <CatalogTile category="" name={food.restaurant.name} vertical="FOOD" />}
              </span>
              <span className={styles.restaurantText}>
                <span className={styles.groupLabel}>{t('foodCheckout.items')}</span>
                <h2 id="food-items" className={styles.restaurantName}>
                  {food.restaurant.name}
                </h2>
                <span className={styles.eta}>
                  {merchant?.badge ? <span>{labels.merchantBadge(merchant.badge)}</span> : null}
                  {group?.eta_at && typeof merchant?.eta_minutes_estimate === 'number' ? (
                    <span>
                      <CustomerIcon name="clock" size={14} />
                      {t('checkout.etaFood', { time: formatTime(group.eta_at, lang), minutes: merchant.eta_minutes_estimate })}
                    </span>
                  ) : null}
                  {typeof merchant?.distance_km === 'number' ? (
                    <span>
                      <CustomerIcon name="pin" size={14} />
                      {t('foodCheckout.distance', { km: formatKm(merchant.distance_km, lang) })}
                    </span>
                  ) : null}
                </span>
              </span>
            </div>
            {merchant?.is_open === false ? (
              <Notice tone="warning" title={t('restaurant.closedTitle')}>
                {t('restaurant.closedBody', { hours: merchant.open_hours ?? '' })}
              </Notice>
            ) : null}
            <ul className={styles.items}>
              {food.lines.map((line, i) => {
                const q = group?.items[i];
                const matches = q && q.product_id.toUpperCase() === line.productId.toUpperCase();
                return (
                  <li key={line.key} className={styles.item}>
                    <span className={styles.itemTile}>
                      <CatalogTile category={line.category} name={line.name} vertical="FOOD" />
                    </span>
                    <span className={styles.itemText}>
                      <span className={styles.itemName}>{line.name}</span>
                      {line.variant ? <span className={styles.itemSub}>{line.variant}</span> : null}
                      {line.notes ? (
                        <span className={styles.itemNote}>
                          <CustomerIcon name="note" size={13} />
                          {t('foodCheckout.note', { note: line.notes })}
                        </span>
                      ) : null}
                      <span className={styles.itemControls}>
                        <QuantityStepper size="sm" value={line.quantity} onChange={(n) => cart.setQuantity('FOOD', line.key, n)} itemName={line.name} max={line.maxQuantity} allowZero />
                        <Button size="sm" variant="ghost" icon={<CustomerIcon name="note" size={16} />} onClick={() => setEditing(line)} aria-label={t('foodCheckout.editNamed', { name: line.name })}>
                          {t('foodCheckout.edit')}
                        </Button>
                      </span>
                    </span>
                    <span className={styles.itemPrice}>{formatRupiah(matches ? q.amount : line.unitPrice * line.quantity)}</span>
                  </li>
                );
              })}
            </ul>
            <LinkButton to={menuPath} variant="secondary" size="sm" icon={<CustomerIcon name="plus" size={16} />} className={styles.addMore}>
              {t('foodCheckout.addMore')}
            </LinkButton>
          </section>

          <div className={styles.card}>
            <VoucherSection
              vertical="FOOD"
              state={voucher}
              onApply={(code) => setVoucher({ code, status: 'pending' })}
              onRemove={() => setVoucher(null)}
              vouchers={vouchers.data?.vouchers ?? []}
              subtotal={subtotal}
              merchantIds={[food.restaurant.id]}
            />
          </div>
          <PaymentPicker vertical="FOOD" methods={quote.data?.payment_methods ?? defaultMethods('FOOD')} value={payment} onChange={setPayment} />
        </div>
        <aside className={styles.aside}>
          {placer.error ? <CheckoutProblem error={placer.error} title={t('checkout.placeError')} fixes={fixes} /> : null}
          <SummaryCard {...control} />
        </aside>
      </div>
      <PlaceBar {...control} />
      <OptionSheet
        productId={editing?.productId ?? null}
        editLine={editing}
        onClose={() => setEditing(null)}
        onSubmit={(r) => {
          if (editing) {
            cart.update('FOOD', editing.key, { quantity: r.quantity, options: r.options, variant: r.variant, notes: r.notes, unitPrice: r.unitPrice });
          }
          setEditing(null);
        }}
      />
    </div>
  );
}

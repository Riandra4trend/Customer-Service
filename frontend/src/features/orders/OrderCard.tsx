import { Link } from 'react-router';
import type { OrderListItem } from '../../lib/api/types';
import { formatDate, formatDateTime, formatRupiah, parseApiDate, useNow } from '../../lib/format';
import { useLabels, useLang, useT } from '../../lib/i18n';
import { Money } from '../../ui';
import { ItemTile } from './ItemTile';
import { ordersMessages } from './i18n';
import { OrderActionButtons, orderPath, useOrderActionRunner } from './OrderActions';
import { StatusChip, StoreName, VerticalChip } from './OrderBits';
import { orderActions } from './orderLogic';
import styles from './OrderCard.module.css';

const HINT_CLASS = { attention: styles.hintAttention, brand: styles.hintBrand, muted: styles.hintMuted } as const;

/** The one-line status hint under the items: pay deadline, food ETA, parcel ETA, complaint window, claim status. */
function useHint(order: OrderListItem): { text: string; tone: 'attention' | 'brand' | 'muted' } | null {
  const t = useT(ordersMessages);
  const labels = useLabels();
  const { lang } = useLang();
  const now = useNow(30_000);
  if (order.claim.open && order.claim.latest_status) return { text: t('card.claimStatus', { status: labels.claimStatus(order.claim.latest_status) }), tone: 'attention' };
  switch (order.status) {
    case 'AWAITING_PAYMENT': {
      if (!order.payment_due_at) return null;
      const late = parseApiDate(order.payment_due_at).getTime() <= now;
      return late ? { text: t('card.payExpired'), tone: 'muted' } : { text: t('card.payBefore', { time: formatDateTime(order.payment_due_at, lang) }), tone: 'attention' };
    }
    case 'PAID':
    case 'PROCESSING':
    case 'SHIPPED':
      if (order.vertical === 'FOOD' && typeof order.eta_minutes_remaining === 'number') {
        return { text: order.eta_minutes_remaining > 0 ? t('card.etaFood', { minutes: order.eta_minutes_remaining }) : t('card.etaFoodDue'), tone: 'brand' };
      }
      if (order.vertical === 'MARKET' && order.eta_at) return { text: t('card.etaMarket', { date: formatDate(order.eta_at, lang) }), tone: 'brand' };
      return null;
    case 'DELIVERED':
      if (order.can_complain && order.complaint_deadline) return { text: t('card.confirmBefore', { date: formatDateTime(order.complaint_deadline, lang) }), tone: 'muted' };
      return null;
    default:
      if (order.claim.refunded_amount > 0) return { text: t('card.refunded', { amount: formatRupiah(order.claim.refunded_amount) }), tone: 'muted' };
      if (order.claim.has_claims && order.claim.latest_status) return { text: t('card.claimStatus', { status: labels.claimStatus(order.claim.latest_status) }), tone: 'muted' };
      return null;
  }
}

/**
 * One order in "Pesanan Saya" (Shopee / Tokopedia "Daftar Transaksi"): store + badge, status, the first item with
 * its tile, "+N produk lainnya", total and the buttons that make sense for the status.
 */
export function OrderCard({ order, showVertical }: { order: OrderListItem; showVertical: boolean }) {
  const t = useT(ordersMessages);
  const { lang } = useLang();
  const food = order.vertical === 'FOOD';
  const first = order.items[0];
  const more = Math.max(0, order.line_count - 1);
  const hint = useHint(order);
  const runner = useOrderActionRunner(order);
  const actions = orderActions(order);
  const titleId = `order-${order.order_id}-title`;
  return (
    <article className={styles.card} aria-labelledby={titleId}>
      <header className={styles.head}>
        <div className={styles.headMain}>
          <StoreName name={order.store.name} badge={order.store.badge} vertical={order.vertical} as="h3" className={styles.store} />
          <span id={titleId} className="visually-hidden">
            {t('card.label', { id: order.order_id, store: order.store.name })}
          </span>
          <span className={styles.meta}>
            {showVertical ? <VerticalChip vertical={order.vertical} /> : null}
            <span className="mono">{order.order_id}</span>
            <span>{t('card.placed', { date: formatDate(order.placed_at, lang) })}</span>
          </span>
        </div>
        <StatusChip status={order.status} vertical={order.vertical} />
      </header>

      <Link to={orderPath(order.order_id)} className={styles.body} aria-label={t('card.open', { id: order.order_id })}>
        {first ? (
          <span className={styles.item}>
            <ItemTile category={first.category} name={first.name} vertical={order.vertical} />
            <span className={styles.itemText}>
              <span className={styles.itemName}>{first.name}</span>
              {first.variant ? <span className={styles.itemVariant}>{first.variant}</span> : null}
              <span className={styles.itemQty}>
                {first.quantity} x <Money amount={first.unit_price} />
              </span>
            </span>
          </span>
        ) : null}
        {more > 0 ? <span className={styles.more}>{t(food ? 'card.moreFood' : 'card.more', { count: more })}</span> : null}
      </Link>

      <div className={styles.summary}>
        {hint ? <p className={[styles.hint, HINT_CLASS[hint.tone]].join(' ')}>{hint.text}</p> : <span />}
        <p className={styles.total}>
          <span>{t(food ? 'card.totalFood' : 'card.total', { count: order.item_count })}</span>
          <Money amount={order.total} className={styles.totalAmount} />
        </p>
      </div>
      <footer className={styles.foot}>
        <OrderActionButtons actions={actions} onRun={runner.run} />
      </footer>
      {runner.dialogs}
    </article>
  );
}

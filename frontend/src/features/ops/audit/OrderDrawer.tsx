import { formatNumber, formatRupiah } from '../../../lib/format';
import { isFoodVertical, useLabels, useLang, useT } from '../../../lib/i18n';
import { orderStatusTone, refundStatusTone } from '../../../lib/status';
import { Badge, Drawer, ErrorState, Money, Skeleton, Timestamp } from '../../../ui';
import { useOrderDetail } from '../api';
import { opsMessages } from '../i18n';
import { labelFor } from '../labels';
import type { OrderDetail } from '../types';
import styles from './Audit.module.css';

/**
 * A read-only look at an order from the audit log (GET /api/crm/orders/{id}, order:read): status in the order's
 * own wording (Belanja or Makanan), store or restaurant, delivery (courier and tracking number, or the driver),
 * items with claimed quantities, amounts, payments, refunds and the order history, so money-moving audit rows can
 * be checked in place.
 */
export function OrderDrawer({ orderId, onClose }: { orderId: string | null; onClose: () => void }) {
  const t = useT(opsMessages);
  const query = useOrderDetail(orderId);
  const order = query.data;

  return (
    <Drawer open={!!orderId} onClose={onClose} title={t('order.title', { id: orderId ?? '' })} width="520px">
      {query.isPending ? (
        <div className={styles.drawerLoading} aria-busy="true" aria-label={t('order.loading')} role="status">
          <Skeleton height={20} width="50%" />
          <Skeleton lines={4} />
          <Skeleton height={120} radius="md" />
        </div>
      ) : query.isError ? (
        <ErrorState compact error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} />
      ) : order ? (
        <OrderBody order={order} />
      ) : null}
    </Drawer>
  );
}

function OrderBody({ order }: { order: OrderDetail }) {
  const t = useT(opsMessages);
  const labels = useLabels();
  const { lang } = useLang();
  const vertical = order.vertical ?? 'MARKET';
  const food = isFoodVertical(vertical);
  const driver = order.driver ?? null;
  const courier = !food ? (order.courier ?? null) : null;
  const shippingDiscount = order.shipping_discount ?? 0;

  return (
    <div className={styles.order}>
      <div className={styles.orderHead}>
        <Badge tone="neutral" size="md">
          {labels.vertical(vertical)}
        </Badge>
        <Badge tone={orderStatusTone(order.status)} size="md">
          {labels.orderStatus(order.status, vertical)}
        </Badge>
        {order.cancellation_reason ? <span className={styles.subtle}>{t('order.cancelled', { reason: order.cancellation_reason })}</span> : null}
      </div>
      <dl className={styles.kvGrid}>
        <div className={styles.kv}>
          <dt>{food ? t('order.restaurant') : t('order.merchant')}</dt>
          <dd>
            {order.merchant ? `${order.merchant.name}, ${order.merchant.city}` : '-'}
            {order.merchant?.badge ? <Badge tone="neutral">{labels.merchantBadge(order.merchant.badge)}</Badge> : null}
          </dd>
        </div>
        <div className={styles.kv}>
          <dt>{t('order.placed')}</dt>
          <dd>
            <Timestamp value={order.placed_at} mode="datetime" />
          </dd>
        </div>
        <div className={styles.kv}>
          <dt>{t('order.payment')}</dt>
          <dd>{labels.paymentMethod(order.payment_method, vertical)}</dd>
        </div>
        <div className={styles.kv}>
          <dt>{t('order.total')}</dt>
          <dd>
            <Money amount={order.total} />
          </dd>
        </div>
      </dl>

      {courier || driver || food || order.tracking_number || order.eta_at ? (
        <section className={styles.orderSection}>
          <h3 className={styles.detailTitle}>{t('order.shipping')}</h3>
          <dl className={styles.kvGrid}>
            {food ? (
              <div className={styles.kv}>
                <dt>{t('order.driver')}</dt>
                <dd>{driver ? [driver.name, driver.vehicle, driver.plate].filter(Boolean).join(' · ') : t('order.noDriver')}</dd>
              </div>
            ) : courier ? (
              <div className={styles.kv}>
                <dt>{t('order.courier')}</dt>
                <dd>{courier.service ? `${courier.name} (${courier.service})` : courier.name}</dd>
              </div>
            ) : null}
            {!food && order.tracking_number ? (
              <div className={styles.kv}>
                <dt>{t('order.tracking')}</dt>
                <dd className="mono">{order.tracking_number}</dd>
              </div>
            ) : null}
            {order.eta_at ? (
              <div className={styles.kv}>
                <dt>{t('order.eta')}</dt>
                <dd>
                  <Timestamp value={order.eta_at} mode="datetime" />
                </dd>
              </div>
            ) : null}
          </dl>
        </section>
      ) : null}

      <section className={styles.orderSection}>
        <h3 className={styles.detailTitle}>{t('order.items')}</h3>
        <ul className={styles.plainList}>
          {order.items.map((item, i) => (
            <li key={`${item.name}-${i}`} className={styles.lineItem}>
              <span className={styles.itemText}>
                <span>
                  {formatNumber(item.quantity, lang)}x {item.name}
                </span>
                {item.variant || item.notes ? (
                  <span className={styles.subtle}>{[item.variant, item.notes].filter(Boolean).join(' · ')}</span>
                ) : null}
                {item.claimed_quantity ? (
                  <Badge tone="attention">{t('order.claimed', { count: formatNumber(item.claimed_quantity, lang) })}</Badge>
                ) : null}
              </span>
              <Money amount={item.unit_price * item.quantity} />
            </li>
          ))}
          {order.delivery_fee > 0 ? (
            <li className={styles.lineItem}>
              <span>{t('order.deliveryFee')}</span>
              <Money amount={order.delivery_fee} />
            </li>
          ) : null}
          {order.service_fee > 0 ? (
            <li className={styles.lineItem}>
              <span>{t('order.serviceFee')}</span>
              <Money amount={order.service_fee} />
            </li>
          ) : null}
          {order.discount > 0 ? (
            <li className={styles.lineItem}>
              <span>{order.voucher_code ? t('order.voucher', { code: order.voucher_code }) : t('order.discount')}</span>
              <Money amount={-order.discount} />
            </li>
          ) : null}
          {shippingDiscount > 0 ? (
            <li className={styles.lineItem}>
              <span>{t('order.shippingDiscount')}</span>
              <Money amount={-shippingDiscount} />
            </li>
          ) : null}
        </ul>
      </section>

      <section className={styles.orderSection}>
        <h3 className={styles.detailTitle}>{t('order.refunds')}</h3>
        {order.refunds.length === 0 ? (
          <p className={styles.muted}>{t('order.noRefunds')}</p>
        ) : (
          <ul className={styles.plainList}>
            {order.refunds.map((r) => (
              <li key={r.refund_id} className={styles.refundItem}>
                <span className={styles.lineItem}>
                  <span className="mono">{r.refund_id}</span>
                  <Money amount={r.amount} />
                </span>
                <span className={styles.refundMeta}>
                  <Badge tone={refundStatusTone(r.status)}>{labels.refundStatus(r.status)}</Badge>
                  <span className={styles.subtle}>
                    {labels.refundReason(r.reason_code, vertical)} ·{' '}
                    {t('order.requestedBy', { who: labelFor(t, 'requester.', r.requested_by_type) })}
                    {r.policy_version ? ` · ${r.policy_version}` : ''}
                  </span>
                </span>
                {r.items && r.items.length > 0 ? (
                  <span className={styles.subtle}>
                    {r.items.map((it) => `${formatNumber(it.quantity, lang)}x ${it.name}`).join(', ')}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {order.payments.length > 0 ? (
        <section className={styles.orderSection}>
          <h3 className={styles.detailTitle}>{t('order.payments')}</h3>
          <ul className={styles.plainList}>
            {order.payments.map((p) => (
              <li key={p.payment_id} className={styles.lineItem}>
                <span>
                  <span className="mono">{p.payment_id}</span> <span className={styles.subtle}>{labels.paymentStatus(p.status)}</span>
                  {p.refunded_amount > 0 ? (
                    <span className={styles.subtle}> · {t('order.refunded', { amount: formatRupiah(p.refunded_amount) })}</span>
                  ) : null}
                </span>
                <Money amount={p.amount} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {order.timeline.length > 0 ? (
        <section className={styles.orderSection}>
          <h3 className={styles.detailTitle}>{t('order.timeline')}</h3>
          <ol className={styles.timeline}>
            {order.timeline.map((ev, i) => {
              const label = labels.orderEvent(ev.event);
              return (
                <li key={`${ev.at}-${i}`}>
                  <Timestamp value={ev.at} mode="datetime" className={styles.subtle} />
                  <span>{label}</span>
                  {ev.description && ev.description !== label ? <span className={styles.subtle}>{ev.description}</span> : null}
                </li>
              );
            })}
          </ol>
        </section>
      ) : null}
    </div>
  );
}

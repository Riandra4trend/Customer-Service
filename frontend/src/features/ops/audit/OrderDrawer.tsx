import { formatNumber, formatRupiah } from '../../../lib/format';
import { useLabels, useLang, useT } from '../../../lib/i18n';
import { orderStatusTone, refundStatusTone } from '../../../lib/status';
import { Badge, Drawer, ErrorState, Money, Skeleton, Timestamp } from '../../../ui';
import { useOrderDetail } from '../api';
import { opsMessages } from '../i18n';
import styles from './Audit.module.css';

/**
 * A read-only look at an order from the audit log (GET /api/crm/orders/{id}, order:read): status, merchant,
 * items and totals, payments, refunds and the order history, so money-moving audit rows can be checked in place.
 */
export function OrderDrawer({ orderId, onClose }: { orderId: string | null; onClose: () => void }) {
  const t = useT(opsMessages);
  const labels = useLabels();
  const { lang } = useLang();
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
        <div className={styles.order}>
          <div className={styles.orderHead}>
            <Badge tone={orderStatusTone(order.status)} size="md">
              {labels.orderStatus(order.status)}
            </Badge>
            {order.cancellation_reason ? <span className={styles.subtle}>{t('order.cancelled', { reason: order.cancellation_reason })}</span> : null}
          </div>
          <dl className={styles.kvGrid}>
            <div className={styles.kv}>
              <dt>{t('order.merchant')}</dt>
              <dd>{order.merchant ? `${order.merchant.name}, ${order.merchant.city}` : '-'}</dd>
            </div>
            <div className={styles.kv}>
              <dt>{t('order.placed')}</dt>
              <dd>
                <Timestamp value={order.placed_at} mode="datetime" />
              </dd>
            </div>
            <div className={styles.kv}>
              <dt>{t('order.payment')}</dt>
              <dd className="mono">{order.payment_method}</dd>
            </div>
            <div className={styles.kv}>
              <dt>{t('order.total')}</dt>
              <dd>
                <Money amount={order.total} />
              </dd>
            </div>
          </dl>

          <section className={styles.orderSection}>
            <h3 className={styles.detailTitle}>{t('order.items')}</h3>
            <ul className={styles.plainList}>
              {order.items.map((item, i) => (
                <li key={`${item.name}-${i}`} className={styles.lineItem}>
                  <span>
                    {formatNumber(item.quantity, lang)}x {item.name}
                    {item.notes ? <span className={styles.subtle}> ({item.notes})</span> : null}
                  </span>
                  <Money amount={item.unit_price * item.quantity} />
                </li>
              ))}
              {order.discount > 0 ? (
                <li className={styles.lineItem}>
                  <span>{order.voucher_code ? t('order.voucher', { code: order.voucher_code }) : t('order.discount')}</span>
                  <Money amount={-order.discount} />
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
                        {r.reason_code} · {t('order.requestedBy', { who: r.requested_by_type })}
                        {r.policy_version ? ` · ${r.policy_version}` : ''}
                      </span>
                    </span>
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
                      <span className="mono">{p.payment_id}</span> <span className={styles.subtle}>{p.status}</span>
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
                {order.timeline.map((ev, i) => (
                  <li key={`${ev.at}-${i}`}>
                    <Timestamp value={ev.at} mode="datetime" className={styles.subtle} />
                    <span>{labels.orderStatus(ev.event)}</span>
                    {ev.description ? <span className={styles.subtle}>{ev.description}</span> : null}
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
        </div>
      ) : null}
    </Drawer>
  );
}

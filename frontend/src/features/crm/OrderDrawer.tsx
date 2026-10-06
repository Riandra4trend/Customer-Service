import type { Citation } from '../../lib/api';
import { KnowledgeDocument } from '../../components/knowledge';
import { useLabels, useT } from '../../lib/i18n';
import { orderStatusTone, refundStatusTone } from '../../lib/status';
import { Badge, Drawer, ErrorState, Id, Money, Skeleton, Timestamp } from '../../ui';
import { useOrderDetail } from './api';
import { crmMessages } from './i18n';
import { useCrmLabels } from './labels';
import styles from './Panels.module.css';
import { Field, Fields, Section } from './shared';

/** Order detail (GET /api/crm/orders/{id}) in a side drawer / bottom sheet. */
export function OrderDrawer({ orderId, onClose }: { orderId: string | null; onClose: () => void }) {
  const t = useT(crmMessages);
  return (
    <Drawer open={!!orderId} onClose={onClose} title={orderId ? t('order.title', { id: orderId }) : ''} width="560px" flush>
      {orderId ? <OrderDetailBody orderId={orderId} /> : null}
    </Drawer>
  );
}

function OrderDetailBody({ orderId }: { orderId: string }) {
  const t = useT(crmMessages);
  const labels = useLabels();
  const crm = useCrmLabels();
  const query = useOrderDetail(orderId);

  if (query.isPending) {
    return (
      <div className={styles.padded} aria-busy="true">
        <Skeleton lines={6} />
      </div>
    );
  }
  if (query.isError) {
    return <ErrorState error={query.error} title={t('order.error')} onRetry={() => void query.refetch()} retrying={query.isFetching} compact />;
  }
  const o = query.data;
  const ev = o.delivery_evidence;
  return (
    <div className={styles.drawerBody}>
      <Section title={t('order.title', { id: o.order_id })}>
        <div className={styles.inlineRow}>
          <Badge tone={orderStatusTone(o.status)}>{labels.orderStatus(o.status)}</Badge>
          <Id value={o.order_id} />
        </div>
        <Fields>
          <Field label={t('order.merchant')}>{o.merchant ? `${o.merchant.name}, ${o.merchant.city}` : '-'}</Field>
          <Field label={t('order.placed')}>
            <Timestamp value={o.placed_at} mode="datetime" />
          </Field>
          <Field label={t('order.eta')}>
            <Timestamp value={o.eta_at} mode="datetime" />
          </Field>
          <Field label={t('order.delivered')}>
            <Timestamp value={o.delivered_at} mode="datetime" />
          </Field>
          {o.cancelled_at ? (
            <>
              <Field label={t('order.cancelled')}>
                <Timestamp value={o.cancelled_at} mode="datetime" />
              </Field>
              <Field label={t('order.cancelReason')}>{o.cancellation_reason ?? '-'}</Field>
            </>
          ) : null}
          <Field label={t('order.payment')}>{crm.paymentMethod(o.payment_method)}</Field>
          <Field label={t('order.voucher')}>{o.voucher_code ? <span className="mono">{o.voucher_code}</span> : t('order.noVoucher')}</Field>
          <Field label={t('order.address')} wide>
            {o.delivery_address}
          </Field>
        </Fields>
      </Section>

      <Section title={t('order.items')}>
        <table className={styles.miniTable}>
          <caption className="visually-hidden">{t('order.items')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('order.item')}</th>
              <th scope="col" className={styles.num}>
                {t('order.qty')}
              </th>
              <th scope="col" className={styles.num}>
                {t('order.price')}
              </th>
            </tr>
          </thead>
          <tbody>
            {o.items.map((item, i) => (
              <tr key={`${item.name}-${i}`}>
                <th scope="row">
                  {item.name}
                  {item.notes ? <span className={styles.subtle}>{item.notes}</span> : null}
                </th>
                <td className={styles.num}>{item.quantity}</td>
                <td className={styles.num}>
                  <Money amount={item.unit_price * item.quantity} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className={styles.totals}>
          <div>
            <dt>{t('order.subtotal')}</dt>
            <dd>
              <Money amount={o.subtotal} />
            </dd>
          </div>
          <div>
            <dt>{t('order.deliveryFee')}</dt>
            <dd>
              <Money amount={o.delivery_fee} />
            </dd>
          </div>
          <div>
            <dt>{t('order.serviceFee')}</dt>
            <dd>
              <Money amount={o.service_fee} />
            </dd>
          </div>
          {o.discount ? (
            <div>
              <dt>{t('order.discount')}</dt>
              <dd>
                <Money amount={-Math.abs(o.discount)} />
              </dd>
            </div>
          ) : null}
          <div className={styles.totalRow}>
            <dt>{t('order.total')}</dt>
            <dd>
              <Money amount={o.total} />
            </dd>
          </div>
        </dl>
      </Section>

      <Section title={t('order.courier')}>
        {o.courier ? (
          <Fields>
            <Field label={t('order.courier')} wide>
              {t('order.courierValue', { name: o.courier.name, vehicle: o.courier.vehicle, plate: o.courier.plate })}
              <span className={styles.subtle}>{t('order.rating', { rating: o.courier.rating })}</span>
            </Field>
            <Field label={t('track.phone')}>
              <span className="mono">{o.courier.phone || '-'}</span>
            </Field>
          </Fields>
        ) : (
          <p className={styles.empty}>{t('order.noCourier')}</p>
        )}
      </Section>

      <Section title={t('order.evidence')}>
        {ev ? (
          <Fields>
            <Field label={t('order.photo')}>{ev.photo_available ? t('order.photoAvailable', { ref: ev.photo_ref ?? '-' }) : t('order.noPhoto')}</Field>
            <Field label={t('order.distance')}>
              {ev.distance_from_address_m !== null ? t('order.distanceValue', { meters: ev.distance_from_address_m }) : '-'}
            </Field>
            <Field label={t('order.recipient')}>{ev.recipient_confirmed ? t('yes') : t('no')}</Field>
            <Field label={t('order.delivered')}>
              <Timestamp value={ev.recorded_at} mode="datetime" />
            </Field>
            {ev.courier_note ? (
              <Field label={t('order.courierNote')} wide>
                {ev.courier_note}
              </Field>
            ) : null}
          </Fields>
        ) : (
          <p className={styles.empty}>{t('order.noEvidence')}</p>
        )}
      </Section>

      <Section title={t('order.payments')}>
        {o.payments.length === 0 ? (
          <p className={styles.empty}>{t('pay.none')}</p>
        ) : (
          <ul className={styles.plainList}>
            {o.payments.map((p) => (
              <li key={p.payment_id} className={styles.listRow}>
                <div className={styles.listMain}>
                  <span className="mono">{p.payment_id}</span>
                  <span className={styles.subtle}>
                    {crm.paymentMethod(p.method)} · <Timestamp value={p.captured_at} mode="datetime" />
                  </span>
                </div>
                <div className={styles.listSide}>
                  <Money amount={p.amount} />
                  <Badge tone={p.status === 'CAPTURED' ? 'success' : p.status === 'FAILED' ? 'danger' : 'neutral'}>{crm.paymentStatus(p.status)}</Badge>
                  {p.refunded_amount ? (
                    <span className={styles.subtle}>
                      {t('pay.refunded')} <Money amount={p.refunded_amount} />
                    </span>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={t('order.refunds')}>
        {o.refunds.length === 0 ? (
          <p className={styles.empty}>{t('order.noRefunds')}</p>
        ) : (
          <ul className={styles.plainList}>
            {o.refunds.map((r) => (
              <li key={r.refund_id} className={styles.listRow}>
                <div className={styles.listMain}>
                  <span className="mono">{r.refund_id}</span>
                  <span className={styles.subtle}>
                    {crm.refundReason(r.reason_code)} · {t('order.requestedBy')} {crm.requester(r.requested_by_type)}
                    {r.policy_version ? ` · ${r.policy_version}` : ''}
                  </span>
                  <Timestamp value={r.created_at} mode="datetime" className={styles.subtle} />
                </div>
                <div className={styles.listSide}>
                  <Money amount={r.amount} />
                  <Badge tone={refundStatusTone(r.status)}>{labels.refundStatus(r.status)}</Badge>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={t('order.timeline')}>
        <ol className={styles.timeline}>
          {o.timeline.map((e, i) => (
            <li key={`${e.event}-${i}`} className={styles.timelineItem}>
              <span className={styles.timelineDot} aria-hidden="true" />
              <div className={styles.timelineText}>
                <span className={styles.timelineTitle}>{labels.orderStatus(e.event)}</span>
                <span className={styles.subtle}>
                  {e.description} · {e.actor}
                </span>
              </div>
              <Timestamp value={e.at} mode="datetime" className={styles.subtle} />
            </li>
          ))}
        </ol>
      </Section>
    </div>
  );
}

/** A cited knowledge source, opened in place without leaving the conversation. */
export function SourceDrawer({ citation, onClose }: { citation: Citation | null; onClose: () => void }) {
  return (
    <Drawer open={!!citation} onClose={onClose} title={citation?.title ?? ''} width="600px">
      {citation ? <KnowledgeDocument versionId={citation.version_id} highlightChunkId={citation.chunk_id} headingLevel={2} hideTitle /> : null}
    </Drawer>
  );
}

import type { ReactNode } from 'react';
import type { Citation } from '../../lib/api';
import { KnowledgeDocument } from '../../components/knowledge';
import { useLabels, useLang, useT } from '../../lib/i18n';
import { orderStatusTone, refundStatusTone } from '../../lib/status';
import { Badge, CopyButton, Drawer, ErrorState, Money, Skeleton, Timestamp } from '../../ui';
import { useOrderDetail } from './api';
import { crmMessages } from './i18n';
import { useCrmLabels } from './labels';
import { verticalOf } from './logic';
import styles from './Panels.module.css';
import { Field, Fields, Section, VerticalBadge } from './shared';
import type { OrderDetail } from './types';

/** Order detail (GET /api/crm/orders/{id}) in a side drawer / bottom sheet. */
export function OrderDrawer({ orderId, onClose }: { orderId: string | null; onClose: () => void }) {
  const t = useT(crmMessages);
  return (
    <Drawer open={!!orderId} onClose={onClose} title={orderId ? t('order.title', { id: orderId }) : ''} width="580px" flush>
      {orderId ? <OrderDetailBody orderId={orderId} /> : null}
    </Drawer>
  );
}

/** "7 hari" for whole days from two days up, else "24 jam" / "12 jam". */
function useWindowText() {
  const t = useT(crmMessages);
  return (hours: number | undefined): string | null => {
    if (hours === undefined || hours <= 0) return null;
    return hours >= 48 && hours % 24 === 0 ? t('order.days', { count: hours / 24 }) : t('order.hours', { count: hours });
  };
}

function OrderDetailBody({ orderId }: { orderId: string }) {
  const t = useT(crmMessages);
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
  return <OrderView order={query.data} />;
}

function OrderView({ order: o }: { order: OrderDetail }) {
  const t = useT(crmMessages);
  const labels = useLabels();
  const crm = useCrmLabels();
  const windowText = useWindowText();
  const vertical = verticalOf(o.vertical ?? o.merchant?.vertical);
  const food = vertical === 'FOOD';
  const m = o.merchant;
  const claimWindow = windowText(o.policy?.claim_window_hours.WRONG_ITEM ?? o.policy?.claim_window_hours.DAMAGED_ITEM);
  const notReceivedWindow = windowText(o.policy?.claim_window_hours.NOT_RECEIVED);

  return (
    <div className={styles.drawerBody}>
      <Section title={t('order.summary')}>
        <div className={styles.inlineRow}>
          <Badge tone={orderStatusTone(o.status)}>{labels.orderStatus(o.status, vertical)}</Badge>
          <VerticalBadge vertical={vertical} />
          {o.simulated ? <Badge>{t('order.simulated')}</Badge> : null}
        </div>
        <Fields>
          <Field label={food ? t('order.restaurant') : t('order.store')} wide>
            {m ? (
              <span className={styles.merchantLine}>
                <span className={styles.merchantName}>{m.name}</span>
                {m.badge ? <Badge tone="brand">{labels.merchantBadge(m.badge)}</Badge> : null}
                <span className={styles.subtle}>{[food ? m.cuisine : null, m.city].filter(Boolean).join(' · ')}</span>
              </span>
            ) : (
              '-'
            )}
          </Field>
          <Field label={t('order.placed')}>
            <Timestamp value={o.placed_at} mode="datetime" />
          </Field>
          <Field label={t('order.eta')}>
            <Timestamp value={o.eta_at} mode="datetime" />
            {food && typeof o.eta_minutes_remaining === 'number' ? (
              <span className={styles.subtle}>{t('order.etaLeft', { minutes: o.eta_minutes_remaining })}</span>
            ) : null}
          </Field>
          {o.delivered_at ? (
            <Field label={t('order.delivered')}>
              <Timestamp value={o.delivered_at} mode="datetime" />
            </Field>
          ) : null}
          {o.completed_at ? (
            <Field label={t('order.completed')}>
              <Timestamp value={o.completed_at} mode="datetime" />
            </Field>
          ) : null}
          {o.cancelled_at ? (
            <>
              <Field label={t('order.cancelled')}>
                <Timestamp value={o.cancelled_at} mode="datetime" />
              </Field>
              <Field label={t('order.cancelReason')}>{o.cancellation_reason ?? '-'}</Field>
            </>
          ) : null}
          <Field label={t('order.address')} wide>
            {o.delivery_address}
          </Field>
          {o.notes ? (
            <Field label={t('order.notes')} wide>
              {o.notes}
            </Field>
          ) : null}
        </Fields>
        {o.policy ? (
          <dl className={styles.policyLine}>
            <div>
              <dt>{t('order.claimWindow')}</dt>
              <dd>
                {claimWindow ? t('order.claimWindowValue', { window: claimWindow }) : '-'}
                {notReceivedWindow ? <span className={styles.subtle}>{t('order.notReceivedWindow', { window: notReceivedWindow })}</span> : null}
              </dd>
            </div>
            <div>
              <dt>{t('order.cancellation')}</dt>
              <dd>{crm.cancellation(o.policy.cancellation_decision, vertical)}</dd>
            </div>
            <div>
              <dt>{t('order.policy')}</dt>
              <dd className={styles.subtle}>
                {o.policy.refund} · {o.policy.cancellation}
              </dd>
            </div>
          </dl>
        ) : null}
      </Section>

      {food ? <DriverSection order={o} /> : <ShippingSection order={o} />}

      <Section title={t('order.items')}>
        <table className={styles.miniTable}>
          <caption className="visually-hidden">{t('order.itemsCaption', { id: o.order_id })}</caption>
          <thead>
            <tr>
              <th scope="col">{food ? t('order.menu') : t('order.item')}</th>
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
              <tr key={item.item_id ?? `${item.name}-${i}`}>
                <th scope="row">
                  <span className={styles.itemName}>{item.name}</span>
                  {item.variant ? <span className={styles.subtle}>{item.variant}</span> : null}
                  {item.notes ? <span className={styles.itemNote}>{t('order.itemNote', { note: item.notes })}</span> : null}
                  {item.claimed_quantity ? (
                    <Badge tone="attention" className={styles.claimedBadge}>
                      {t('order.claimed', { count: item.claimed_quantity, total: item.quantity })}
                    </Badge>
                  ) : null}
                </th>
                <td className={styles.num}>{item.quantity}</td>
                <td className={styles.num}>
                  <Money amount={item.amount ?? item.unit_price * item.quantity} />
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
            <dt>{food ? t('order.deliveryFeeFood') : t('order.deliveryFee')}</dt>
            <dd>
              <Money amount={o.delivery_fee} />
            </dd>
          </div>
          {o.shipping_discount ? (
            <div>
              <dt>{food ? t('order.deliveryDiscountFood') : t('order.shippingDiscount')}</dt>
              <dd>
                <Money amount={-Math.abs(o.shipping_discount)} />
              </dd>
            </div>
          ) : null}
          <div>
            <dt>{t('order.serviceFee')}</dt>
            <dd>
              <Money amount={o.service_fee} />
            </dd>
          </div>
          {o.discount ? (
            <div>
              <dt>{o.voucher_code ? t('order.voucherDiscount', { code: o.voucher_code }) : t('order.discount')}</dt>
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

      <Section title={t('order.payments')}>
        <Fields>
          <Field label={t('order.payment')}>{labels.paymentMethod(o.payment_method, vertical)}</Field>
          {o.voucher_code ? (
            <Field label={t('order.voucher')}>
              <span className="mono">{o.voucher_code}</span>
            </Field>
          ) : null}
          {o.payment_due_at && o.status === 'AWAITING_PAYMENT' ? (
            <Field label={t('order.payBefore')}>
              <Timestamp value={o.payment_due_at} mode="datetime" />
            </Field>
          ) : null}
        </Fields>
        {o.payments.length === 0 ? (
          <p className={styles.empty}>{t('pay.none')}</p>
        ) : (
          <ul className={styles.plainList}>
            {o.payments.map((p) => (
              <li key={p.payment_id} className={styles.listRow}>
                <div className={styles.listMain}>
                  <span className="mono">{p.payment_id}</span>
                  <span className={styles.subtle}>
                    {labels.paymentMethod(p.method, vertical)} · <Timestamp value={p.captured_at} mode="datetime" />
                  </span>
                  {p.va_number ? <span className={styles.subtle}>{t('order.va', { number: p.va_number })}</span> : null}
                </div>
                <div className={styles.listSide}>
                  <Money amount={p.amount} />
                  <Badge tone={p.status === 'CAPTURED' ? 'success' : p.status === 'FAILED' || p.status === 'EXPIRED' ? 'danger' : p.status === 'PENDING' ? 'attention' : 'neutral'}>
                    {labels.paymentStatus(p.status)}
                  </Badge>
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
                  <span className={styles.refundReason}>{labels.refundReason(r.reason_code, vertical)}</span>
                  {r.items && r.items.length > 0 ? (
                    <span className={styles.subtle}>{r.items.map((i) => t('order.lineQty', { qty: i.quantity, name: i.name })).join(', ')}</span>
                  ) : null}
                  <span className={styles.subtle}>
                    <span className="mono">{r.refund_id}</span> · {t('order.requestedBy')} {crm.requester(r.requested_by_type)}
                    {r.method ? ` · ${labels.refundMethod(r.method)}` : ''}
                    {r.policy_version ? ` · ${r.policy_version}` : ''}
                  </span>
                  <Timestamp value={r.processed_at ?? r.created_at} mode="datetime" className={styles.subtle} />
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

      <Section title={food ? t('order.timelineFood') : t('order.timeline')}>
        <ol className={styles.timeline}>
          {[...o.timeline].reverse().map((e, i) => (
            <li key={`${e.event}-${e.at}-${i}`} className={styles.timelineItem}>
              <span className={styles.timelineDot} aria-hidden="true" />
              <div className={styles.timelineText}>
                <span className={styles.timelineTitle}>{labels.orderEvent(e.event)}</span>
                <span className={styles.subtle}>
                  {e.description} · {crm.orderActor(e.actor, vertical)}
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

function Evidence({ order: o, food }: { order: OrderDetail; food: boolean }) {
  const t = useT(crmMessages);
  const ev = o.delivery_evidence;
  if (!ev) return o.delivered_at ? <p className={styles.empty}>{t('order.noEvidence')}</p> : null;
  return (
    <>
      <h4 className={styles.miniTitle}>{t('order.evidence')}</h4>
      <Fields>
        <Field label={t('order.photo')}>{ev.photo_available ? t('order.photoAvailable', { ref: ev.photo_ref ?? '-' }) : t('order.noPhoto')}</Field>
        {ev.recipient_name ? <Field label={t('order.recipientName')}>{ev.recipient_name}</Field> : null}
        <Field label={t('order.distance')}>{ev.distance_from_address_m !== null ? t('order.distanceValue', { meters: ev.distance_from_address_m }) : '-'}</Field>
        <Field label={t('order.recipient')}>{ev.recipient_confirmed ? t('yes') : t('no')}</Field>
        {ev.courier_note ? (
          <Field label={food ? t('order.driverNote') : t('order.courierNote')} wide>
            {ev.courier_note}
          </Field>
        ) : null}
      </Fields>
    </>
  );
}

/** MARKET: the logistics company, service level and tracking number (copyable), plus proof of delivery. */
function ShippingSection({ order: o }: { order: OrderDetail }) {
  const t = useT(crmMessages);
  const c = o.courier;
  const tracking = o.tracking_number ?? null;
  let body: ReactNode;
  if (!c) {
    body = <p className={styles.empty}>{t('order.noCourierYet')}</p>;
  } else {
    body = (
      <Fields>
        <Field label={t('order.courierCompany')}>
          {c.name}
          {c.service ? <span className={styles.subtle}>{t('order.serviceValue', { service: c.service })}</span> : null}
        </Field>
        <Field label={t('order.tracking')}>
          {tracking ? (
            <span className={styles.copyLine}>
              <span className="mono">{tracking}</span>
              <CopyButton value={tracking} label={t('order.copyTracking', { number: tracking })} />
            </span>
          ) : (
            <span className={styles.subtle}>{t('order.noTracking')}</span>
          )}
        </Field>
        {o.shipped_at ? (
          <Field label={t('order.shippedAt')}>
            <Timestamp value={o.shipped_at} mode="datetime" />
          </Field>
        ) : null}
        {c.phone ? (
          <Field label={t('order.courierPhone')}>
            <span className="mono">{c.phone}</span>
          </Field>
        ) : null}
      </Fields>
    );
  }
  return (
    <Section title={t('order.shipping')}>
      {body}
      <Evidence order={o} food={false} />
    </Section>
  );
}

/** FOOD: the restaurant's preparation and the driver (name, vehicle, plate, rating), ETA and proof. */
function DriverSection({ order: o }: { order: OrderDetail }) {
  const t = useT(crmMessages);
  const { lang } = useLang();
  const d = o.driver ?? (o.courier && o.courier.kind === 'DRIVER' ? { ...o.courier, plate: o.courier.plate ?? null, vehicle: o.courier.vehicle ?? null } : null);
  const m = o.merchant;
  return (
    <Section title={t('order.foodDelivery')}>
      <Fields>
        {d ? (
          <>
            <Field label={t('order.driver')}>
              {d.name}
              {typeof d.rating === 'number' ? <span className={styles.subtle}>{t('order.rating', { rating: d.rating })}</span> : null}
            </Field>
            <Field label={t('order.vehicle')}>
              {d.vehicle ?? '-'}
              {d.plate ? <span className={styles.plate}>{d.plate}</span> : null}
            </Field>
            {d.phone ? (
              <Field label={t('order.driverPhone')}>
                <span className="mono">{d.phone}</span>
              </Field>
            ) : null}
          </>
        ) : (
          <Field label={t('order.driver')} wide>
            <span className={styles.subtle}>{t('order.noDriver')}</span>
          </Field>
        )}
        {m?.prep_minutes ? <Field label={t('order.prep')}>{t('order.minutes', { count: m.prep_minutes })}</Field> : null}
        {typeof m?.distance_km === 'number' ? <Field label={t('order.distanceKm')}>{t('order.km', { km: m.distance_km.toLocaleString(lang === 'id' ? 'id-ID' : 'en-US') })}</Field> : null}
      </Fields>
      <Evidence order={o} food />
    </Section>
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

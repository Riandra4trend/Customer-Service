import { Fragment } from 'react';
import {
  IN_PROGRESS_ORDER_STATUSES,
  type Card,
  type OrderCard as OrderCardData,
  type RefundCard as RefundCardData,
  type VoucherCard as VoucherCardData,
} from '../../lib/api/types';
import { formatDateTime, formatTime, formatDate } from '../../lib/format';
import { isFoodVertical, useLabels, useLang, useT } from '../../lib/i18n';
import { orderStatusTone, refundStatusTone } from '../../lib/status';
import { Badge, Icon, Id, Money, type IconName } from '../../ui';
import styles from './Conversation.module.css';
import { conversationMessages } from './i18n';

function CardShell({ icon, title, sub, status, children, label }: {
  icon: IconName;
  title: React.ReactNode;
  sub?: React.ReactNode;
  status?: React.ReactNode;
  children?: React.ReactNode;
  label: string;
}) {
  return (
    <article className={styles.card} aria-label={label}>
      <div className={styles.cardHeader}>
        <div className={styles.cardKind}>
          <span className={styles.cardKindIcon}>
            <Icon name={icon} size={18} />
          </span>
          <div className={styles.cardTitle}>
            <span className={styles.cardTitleMain}>{title}</span>
            {sub ? <span className={styles.cardSub}>{sub}</span> : null}
          </div>
        </div>
        {status}
      </div>
      {children ? <div className={styles.cardBody}>{children}</div> : null}
    </article>
  );
}

/** Amounts may be missing on cards persisted before a field existed. */
function isAmount(value: number | null | undefined): value is number {
  return typeof value === 'number' && !Number.isNaN(value);
}

export function OrderCard({ card }: { card: OrderCardData }) {
  const t = useT(conversationMessages);
  const labels = useLabels();
  const { lang } = useLang();
  const food = isFoodVertical(card.vertical);
  const inProgress = IN_PROGRESS_ORDER_STATUSES.includes(card.status);
  const feeRows: { key: string; label: string; amount: number }[] = [];
  if (isAmount(card.subtotal)) feeRows.push({ key: 'subtotal', label: t('order.subtotal'), amount: card.subtotal });
  if (isAmount(card.delivery_fee)) {
    feeRows.push({ key: 'delivery', label: t(food ? 'order.deliveryFeeFood' : 'order.deliveryFee'), amount: card.delivery_fee });
  }
  if (isAmount(card.shipping_discount) && card.shipping_discount > 0) {
    feeRows.push({ key: 'shippingDiscount', label: t('order.shippingDiscount'), amount: -card.shipping_discount });
  }
  if (isAmount(card.service_fee) && card.service_fee > 0) {
    feeRows.push({ key: 'service', label: t('order.serviceFee'), amount: card.service_fee });
  }
  if (isAmount(card.discount) && card.discount > 0) {
    feeRows.push({ key: 'discount', label: t('order.discount'), amount: -card.discount });
  }
  const eta = card.eta_at
    ? food
      ? isAmount(card.eta_minutes) && card.eta_minutes > 0 // 0 = due or already late: no "sekitar 0 menit lagi"
        ? t('order.etaMinutes', { time: formatTime(card.eta_at, lang, { withZone: true }), minutes: card.eta_minutes })
        : formatTime(card.eta_at, lang, { withZone: true })
      : formatDate(card.eta_at, lang)
    : null;
  return (
    <CardShell
      icon="bag"
      label={`${t('order.label')} ${card.order_id}`}
      title={
        <>
          {card.merchant || t('order.label')}
          {card.merchant_badge ? (
            <>
              {' '}
              <Badge tone="brand">{labels.merchantBadge(card.merchant_badge)}</Badge>
            </>
          ) : null}
        </>
      }
      sub={
        <>
          {labels.vertical(food ? 'FOOD' : 'MARKET')} · <Id value={card.order_id} />
        </>
      }
      status={
        <Badge tone={orderStatusTone(card.status)} icon={card.status === 'SHIPPED' ? 'truck' : undefined}>
          {labels.orderStatus(card.status, card.vertical)}
        </Badge>
      }
    >
      {card.items.length > 0 ? (
        <ul className={styles.items} aria-label={t('order.items')}>
          {card.items.map((item, i) => (
            <li key={`${item.item_id ?? item.name}-${i}`} className={styles.item}>
              <span className={styles.itemName}>
                {item.name}
                {item.variant ? <span className={styles.itemQty}>{item.variant}</span> : null}
                <span className={styles.itemQty}>
                  {item.quantity} x <Money amount={item.price} />
                </span>
              </span>
              <Money amount={item.price * item.quantity} />
            </li>
          ))}
        </ul>
      ) : null}
      {feeRows.length > 0 ? (
        <dl className={styles.dl}>
          {feeRows.map((row) => (
            <Fragment key={row.key}>
              <dt>{row.label}</dt>
              <dd>
                <Money amount={row.amount} />
              </dd>
            </Fragment>
          ))}
        </dl>
      ) : null}
      {card.total !== null ? (
        <div className={styles.total}>
          <span>{t('order.total')}</span>
          <Money amount={card.total} />
        </div>
      ) : null}
      <dl className={styles.dl}>
        {card.delivered_at ? (
          <>
            <dt>{t('order.deliveredAt')}</dt>
            <dd>{formatDateTime(card.delivered_at, lang)}</dd>
          </>
        ) : eta && inProgress ? (
          <>
            <dt>{t('order.eta')}</dt>
            <dd>{eta}</dd>
          </>
        ) : null}
        {card.courier ? (
          <>
            <dt>{t('order.courier')}</dt>
            <dd>
              {card.courier.service ? t('order.courierValue', { name: card.courier.name, service: card.courier.service }) : card.courier.name}
            </dd>
            {card.courier.tracking_number ? (
              <>
                <dt>{t('order.tracking')}</dt>
                <dd>
                  <Id value={card.courier.tracking_number} />
                </dd>
              </>
            ) : null}
          </>
        ) : null}
        {card.driver ? (
          <>
            <dt>{t('order.driver')}</dt>
            <dd>{[card.driver.name, card.driver.vehicle, card.driver.plate].filter(Boolean).join(', ')}</dd>
          </>
        ) : null}
      </dl>
      {card.timeline.length > 0 ? (
        <details className={styles.details}>
          <summary>
            {t('order.timeline')}
            <span className={styles.summaryChevron}>
              <Icon name="chevron-down" size={16} />
            </span>
          </summary>
          <ol className={styles.timeline}>
            {card.timeline.map((ev, i) => (
              <li key={`${ev.event}-${i}`} className={styles.timelineItem}>
                <span className={styles.timelineTime} title={ev.at ? formatDateTime(ev.at, lang) : undefined}>
                  {ev.at ? `${formatDate(ev.at, lang)} ${formatTime(ev.at, lang)}` : '-'}
                </span>
                <span>
                  <strong>{labels.orderEvent(ev.event)}</strong>
                  {ev.description ? <span className={styles.itemQty}>{ev.description}</span> : null}
                </span>
              </li>
            ))}
          </ol>
        </details>
      ) : null}
    </CardShell>
  );
}

/** `vertical`: the order's service when the card itself does not say (a sibling order card in the same message). */
export function RefundCard({ card, vertical }: { card: RefundCardData; vertical?: string | null }) {
  const t = useT(conversationMessages);
  const labels = useLabels();
  return (
    <CardShell
      icon="receipt"
      label={t('refund.label')}
      title={t('refund.label')}
      status={card.status ? <Badge tone={refundStatusTone(card.status)}>{labels.refundStatus(card.status)}</Badge> : null}
    >
      {card.items?.length ? (
        <ul className={styles.items} aria-label={t('refund.items')}>
          {card.items.map((item, i) => (
            <li key={`${item.name}-${i}`} className={styles.item}>
              <span className={styles.itemName}>
                {item.name}
                {item.quantity ? <span className={styles.itemQty}>{t('refund.quantity', { count: item.quantity })}</span> : null}
              </span>
              {isAmount(item.amount) ? <Money amount={item.amount} /> : null}
            </li>
          ))}
        </ul>
      ) : null}
      <dl className={styles.dl}>
        {card.amount !== null ? (
          <>
            <dt>{t('refund.amount')}</dt>
            <dd>
              <Money amount={card.amount} />
            </dd>
          </>
        ) : null}
        {card.method ? (
          <>
            <dt>{t('refund.method')}</dt>
            <dd>{labels.refundMethod(card.method)}</dd>
          </>
        ) : null}
        {card.reason_code ? (
          <>
            <dt>{t('refund.reason')}</dt>
            <dd>{labels.refundReason(card.reason_code, card.vertical ?? vertical)}</dd>
          </>
        ) : null}
        {card.order_id ? (
          <>
            <dt>{t('refund.order')}</dt>
            <dd>
              <Id value={card.order_id} />
            </dd>
          </>
        ) : null}
        {card.refund_id ? (
          <>
            <dt>{t('refund.id')}</dt>
            <dd>
              <Id value={card.refund_id} />
            </dd>
          </>
        ) : null}
      </dl>
    </CardShell>
  );
}

export function VoucherCard({ card }: { card: VoucherCardData }) {
  const t = useT(conversationMessages);
  return (
    <CardShell
      icon="ticket"
      label={`${t('voucher.label')} ${card.code}`}
      title={card.title || t('voucher.label')}
      sub={<Id value={card.code} />}
      status={
        <Badge tone={card.valid ? 'success' : 'attention'} icon={card.valid ? 'check' : 'warning'}>
          {card.valid ? t('voucher.valid') : t('voucher.invalid')}
        </Badge>
      }
    >
      {card.conditions.length > 0 ? (
        <ul className={styles.conditions} aria-label={t('voucher.conditions')}>
          {card.conditions.map((c) => {
            const state = c.passed === null ? 'unknown' : c.passed ? 'passed' : 'failed';
            return (
              <li
                key={c.condition}
                className={[
                  styles.condition,
                  state === 'passed' ? styles.conditionPassed : state === 'failed' ? styles.conditionFailed : styles.conditionUnknown,
                ].join(' ')}
              >
                <span className={styles.conditionIcon}>
                  <Icon name={state === 'passed' ? 'check' : state === 'failed' ? 'close' : 'info'} size={16} />
                </span>
                <span>
                  <span className={styles.conditionHead}>
                    {t(`voucherCondition.${c.condition}`)}
                    <span className={styles.conditionState}>
                      {state === 'passed' ? t('voucher.passed') : state === 'failed' ? t('voucher.failed') : t('voucher.unknown')}
                    </span>
                  </span>
                  {c.detail ? <span className={styles.conditionDetail}>{c.detail}</span> : null}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </CardShell>
  );
}

/** The vertical of the order card for `orderId` in the same message, if any. */
function orderVertical(cards: readonly Card[], orderId: string | null): string | null {
  const order = cards.find((c): c is OrderCardData => c.kind === 'order' && c.order_id === orderId);
  return order?.vertical ?? null;
}

/**
 * Renders the order, refund and voucher cards. `queue` cards (waiting acknowledgement) and unknown kinds are skipped:
 * the system message text already says the same.
 */
export function MessageCards({ cards }: { cards: readonly Card[] }) {
  const known = cards.filter((c): c is Card => !!c && typeof c === 'object' && ['order', 'refund', 'voucher'].includes((c as { kind?: string }).kind ?? ''));
  if (known.length === 0) return null;
  return (
    <div className={styles.cards}>
      {known.map((card, i) => {
        switch (card.kind) {
          case 'order':
            return <OrderCard key={`order-${card.order_id}-${i}`} card={card} />;
          case 'refund':
            return <RefundCard key={`refund-${card.refund_id ?? i}`} card={card} vertical={orderVertical(known, card.order_id)} />;
          case 'voucher':
            return <VoucherCard key={`voucher-${card.code}-${i}`} card={card} />;
          default:
            return null;
        }
      })}
    </div>
  );
}

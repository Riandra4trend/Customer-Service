import type { Card, OrderCard as OrderCardData, RefundCard as RefundCardData, VoucherCard as VoucherCardData } from '../../lib/api/types';
import { formatDateTime, formatTime, formatDate } from '../../lib/format';
import { useLabels, useLang, useT } from '../../lib/i18n';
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

export function OrderCard({ card }: { card: OrderCardData }) {
  const t = useT(conversationMessages);
  const labels = useLabels();
  const { lang } = useLang();
  return (
    <CardShell
      icon="bag"
      label={`${t('order.label')} ${card.order_id}`}
      title={card.merchant || t('order.label')}
      sub={<Id value={card.order_id} />}
      status={
        <Badge tone={orderStatusTone(card.status)} icon={card.status === 'DELIVERING' ? 'truck' : undefined}>
          {labels.orderStatus(card.status)}
        </Badge>
      }
    >
      {card.items.length > 0 ? (
        <ul className={styles.items} aria-label={t('order.items')}>
          {card.items.map((item, i) => (
            <li key={`${item.name}-${i}`} className={styles.item}>
              <span className={styles.itemName}>
                {item.name}
                <span className={styles.itemQty}>
                  {item.quantity} x <Money amount={item.price} />
                </span>
              </span>
              <Money amount={item.price * item.quantity} />
            </li>
          ))}
        </ul>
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
        ) : card.eta_at && card.status !== 'CANCELLED' ? (
          <>
            <dt>{t('order.eta')}</dt>
            <dd>{formatDateTime(card.eta_at, lang)}</dd>
          </>
        ) : null}
        {card.courier ? (
          <>
            <dt>{t('order.courier')}</dt>
            <dd>{t('order.courierValue', { name: card.courier.name, vehicle: card.courier.vehicle })}</dd>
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
                  <strong>{labels.orderStatus(ev.event)}</strong>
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

export function RefundCard({ card }: { card: RefundCardData }) {
  const t = useT(conversationMessages);
  const labels = useLabels();
  return (
    <CardShell
      icon="receipt"
      label={t('refund.label')}
      title={t('refund.label')}
      status={card.status ? <Badge tone={refundStatusTone(card.status)}>{labels.refundStatus(card.status)}</Badge> : null}
    >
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

/** Renders every card kind in the contract (order, refund, voucher); unknown kinds are skipped safely. */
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
            return <RefundCard key={`refund-${card.refund_id ?? i}`} card={card} />;
          case 'voucher':
            return <VoucherCard key={`voucher-${card.code}-${i}`} card={card} />;
          default:
            return null;
        }
      })}
    </div>
  );
}

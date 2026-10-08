import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { CustomerIcon, type CustomerIconName } from '../../app/shell/customerIcons';
import { isApiError } from '../../lib/api';
import type { OrderDetail } from '../../lib/api/types';
import { formatDate, formatDateTime, formatDuration, formatRupiah, formatTime, parseApiDate, useNow } from '../../lib/format';
import { useLabels, useLang, useT } from '../../lib/i18n';
import { Avatar, Badge, Button, CopyButton, EmptyState, ErrorState, LinkButton, Money, PageHeader, Skeleton, toast } from '../../ui';
import { ClaimCard } from '../claims/ClaimCard';
import { LIVE_ORDER_STATUSES, shopKeys, useOrderAction, useOrderDetail } from './api';
import { ordersMessages, type OrdersMessageKey } from './i18n';
import { ItemTile } from './ItemTile';
import { formatCountdown, helpPath, OrderActionButtons, useOrderActionRunner } from './OrderActions';
import { StatusChip, StoreName, VerticalChip } from './OrderBits';
import styles from './OrderDetailPage.module.css';
import { orderActions, paymentStatusTone, progressSteps, type OrderActionId, type StepState } from './orderLogic';

const TIMELINE_PREVIEW = 4;
const STEP_CLASS: Record<StepState, string | undefined> = { done: styles.stepDone, current: styles.stepCurrent, todo: styles.stepTodo };

/**
 * Order detail ("Rincian Pesanan"). MARKET: status stepper, courier + resi + ETA date, parcel tracking. FOOD
 * (GoFood-like): live progress, driver card (name, vehicle, plate; never a phone), ETA in minutes. Both: address,
 * items with claimed badges, amounts, payment (VA + countdown + simulated pay), complaint window, complaints and the
 * order's actions. Polls every 5 s while the order still moves.
 */
export function OrderDetailPage() {
  const { orderId = '' } = useParams();
  const t = useT(ordersMessages);
  const detail = useOrderDetail(orderId);
  if (detail.isPending) return <DetailSkeleton />;
  if (detail.isError) {
    const notFound = isApiError(detail.error) && detail.error.status === 404;
    return (
      <div className={styles.page}>
        <PageHeader title={t('detail.title')} back={{ to: '/orders', label: t('detail.back') }} />
        {notFound ? (
          <EmptyState
            icon="bag"
            title={t('detail.notFound.title')}
            body={t('detail.notFound.body', { id: orderId })}
            action={<LinkButton to="/orders">{t('detail.back')}</LinkButton>}
          />
        ) : (
          <ErrorState error={detail.error} title={t('detail.loadError')} onRetry={() => void detail.refetch()} retrying={detail.isFetching} />
        )}
      </div>
    );
  }
  return <OrderDetailView order={detail.data} />;
}

function DetailSkeleton() {
  return (
    <div className={styles.page} aria-busy="true">
      <Skeleton width={180} height={28} />
      <div className={styles.grid}>
        <div className={styles.mainCol}>
          <Skeleton height={140} radius="md" />
          <Skeleton height={220} radius="md" />
        </div>
        <div className={styles.sideCol}>
          <Skeleton height={200} radius="md" />
        </div>
      </div>
    </div>
  );
}

function Section({ title, icon, children, action, id }: { title: ReactNode; icon?: CustomerIconName; children: ReactNode; action?: ReactNode; id?: string }) {
  return (
    <section className={styles.section} aria-labelledby={id}>
      <div className={styles.sectionHead}>
        <h2 id={id} className={styles.sectionTitle}>
          {icon ? <CustomerIcon name={icon} size={18} className={styles.sectionIcon} /> : null}
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function OrderDetailView({ order }: { order: OrderDetail }) {
  const t = useT(ordersMessages);
  const { lang } = useLang();
  const food = order.vertical === 'FOOD';
  const live = LIVE_ORDER_STATUSES.includes(order.status);
  const runner = useOrderActionRunner(order);
  // The page already shows tracking and details: keep the actions that do something else.
  const actions = orderActions(order).filter((a): a is OrderActionId => a !== 'track' && a !== 'detail' && a !== 'askCs');
  return (
    <div className={styles.page}>
      <PageHeader
        title={t('detail.title')}
        documentTitle={`${t('detail.title')} ${order.order_id}`}
        back={{ to: '/orders', label: t('detail.back') }}
        meta={
          <div className={styles.headMeta}>
            <StatusChip status={order.status} vertical={order.vertical} size="md" />
            <VerticalChip vertical={order.vertical} />
            <span className={styles.orderId}>
              <span className={styles.muted}>{t('detail.orderId')}</span> <span className="mono">{order.order_id}</span>
              <CopyButton value={order.order_id} />
            </span>
            {live ? (
              <span className={styles.liveNote}>
                <span className={styles.liveDot} aria-hidden="true" />
                {t('detail.live')}
              </span>
            ) : null}
          </div>
        }
      />
      <div className={styles.grid}>
        <div className={styles.mainCol}>
          {order.status === 'AWAITING_PAYMENT' && order.payment?.va_number ? <PaymentPanel order={order} /> : null}
          {order.status === 'CANCELLED' ? <CancelledNotice order={order} /> : food ? <FoodProgress order={order} /> : <MarketProgress order={order} />}
          {!food && order.status !== 'CANCELLED' ? <ShippingInfo order={order} /> : null}
          <TrackingTimeline order={order} />
          <Items order={order} />
          <Section title={t(food ? 'address.titleFood' : 'address.title')} icon="pin" id="detail-address">
            <p className={styles.address}>{order.delivery_address ?? '-'}</p>
            {order.notes ? <p className={styles.muted}>{t('items.notes', { notes: order.notes })}</p> : null}
          </Section>
        </div>
        <div className={styles.sideCol}>
          <Section title={t('actions.label')} id="detail-actions">
            <div className={styles.ctaBlock}>
              {actions.length > 0 ? <OrderActionButtons actions={actions} onRun={runner.run} max={3} size="md" className={styles.ctaButtons} /> : null}
              <Link to={helpPath(order.order_id)} className={styles.chatLink}>
                <CustomerIcon name="help" size={20} />
                <span>{t('cta.chat')}</span>
                <CustomerIcon name="chevron-right" size={18} />
              </Link>
            </div>
          </Section>
          {order.status === 'DELIVERED' ? <ComplaintWindow order={order} /> : null}
          <Amounts order={order} />
          {order.claims.length > 0 || order.case ? <OrderClaims order={order} /> : null}
          {order.delivery_proof ? (
            <Section title={t('proof.title')} icon="box-check" id="detail-proof">
              <ul className={styles.plainList}>
                {order.delivery_proof.recipient_name ? <li>{t('proof.recipient', { name: order.delivery_proof.recipient_name })}</li> : null}
                {order.delivery_proof.photo_available ? <li>{t('proof.photo')}</li> : null}
                {order.delivery_proof.note ? <li className={styles.muted}>{order.delivery_proof.note}</li> : null}
              </ul>
            </Section>
          ) : null}
          {order.can_advance ? <DemoAdvance order={order} /> : null}
          <p className={styles.placed}>
            {t('detail.placed')}: {formatDateTime(order.placed_at, lang)}
          </p>
        </div>
      </div>
      {runner.dialogs}
    </div>
  );
}

// ------------------------------------------------------------------------------------------ progress

function Steps({ order }: { order: OrderDetail }) {
  const t = useT(ordersMessages);
  const { lang } = useLang();
  const steps = progressSteps(order);
  const food = order.vertical === 'FOOD';
  return (
    <ol className={[styles.steps, food ? styles.stepsFood : ''].join(' ')} aria-label={t('detail.progress')}>
      {steps.map((step) => {
        const key = (
          !food && step.key === 'paid' && order.status === 'AWAITING_PAYMENT' ? 'step.MARKET.paidWaiting' : `step.${order.vertical}.${step.key}`
        ) as OrdersMessageKey;
        return (
          <li key={step.key} className={[styles.step, STEP_CLASS[step.state] ?? ''].join(' ')} aria-current={step.state === 'current' ? 'step' : undefined}>
            <span className={styles.stepDot} aria-hidden="true">
              {step.state === 'done' ? <CustomerIcon name="check" size={14} strokeWidth={2.5} /> : null}
            </span>
            <span className={styles.stepLabel}>{t(key)}</span>
            {step.at ? <span className={styles.stepTime}>{food ? formatTime(step.at, lang) : formatDate(step.at, lang)}</span> : null}
            <span className="visually-hidden">({t(`step.state.${step.state}` as OrdersMessageKey)})</span>
          </li>
        );
      })}
    </ol>
  );
}

function MarketProgress({ order }: { order: OrderDetail }) {
  const labels = useLabels();
  return (
    <section className={[styles.section, styles.hero].join(' ')} aria-labelledby="detail-progress">
      <h2 id="detail-progress" className={styles.heroTitle}>
        {labels.orderStatus(order.status, order.vertical)}
      </h2>
      <Steps order={order} />
    </section>
  );
}

function FoodProgress({ order }: { order: OrderDetail }) {
  const t = useT(ordersMessages);
  const { lang } = useLang();
  const now = useNow(15_000);
  const inProgress = order.status === 'PAID' || order.status === 'PROCESSING' || order.status === 'SHIPPED';
  const minutes = order.eta_minutes_remaining;
  const late = inProgress && !!order.eta_at && parseApiDate(order.eta_at).getTime() + 10 * 60_000 < now;
  const headline = t(`food.headline.${order.status}` as OrdersMessageKey);
  return (
    <section className={[styles.section, styles.hero, styles.heroFood].join(' ')} aria-labelledby="detail-progress">
      <div className={styles.foodTop}>
        <div>
          <h2 id="detail-progress" className={styles.heroTitle}>
            {headline}
          </h2>
          {inProgress && order.eta_at ? <p className={styles.muted}>{t('food.eta', { time: formatTime(order.eta_at, lang) })}</p> : null}
          {order.delivered_at && !inProgress ? <p className={styles.muted}>{t('food.arrivedAt', { time: formatDateTime(order.delivered_at, lang) })}</p> : null}
        </div>
        {inProgress && typeof minutes === 'number' ? (
          <p className={styles.eta} aria-live="polite">
            <CustomerIcon name="clock" size={18} />
            {minutes > 0 ? t('food.etaMinutes', { minutes }) : t('food.etaDue')}
          </p>
        ) : null}
      </div>
      <Steps order={order} />
      {late ? <p className={styles.lateNote}>{t('food.late')}</p> : null}
      <DriverCard order={order} />
    </section>
  );
}

function DriverCard({ order }: { order: OrderDetail }) {
  const t = useT(ordersMessages);
  if (!order.driver) {
    // Before pickup a driver may not be assigned yet; afterwards there is nothing to say.
    if (order.status !== 'PAID' && order.status !== 'PROCESSING' && order.status !== 'SHIPPED') return null;
    return (
      <div className={styles.driver}>
        <span className={styles.driverIcon}>
          <CustomerIcon name="scooter" size={22} />
        </span>
        <p className={styles.muted}>{t('driver.none')}</p>
      </div>
    );
  }
  const { name, vehicle, plate } = order.driver;
  return (
    <div className={styles.driver}>
      <Avatar name={name} size="lg" />
      <div className={styles.driverText}>
        <span className={styles.driverLabel}>{t('driver.title')}</span>
        <span className={styles.driverName}>{name}</span>
        {vehicle || plate ? (
          <span className={styles.driverVehicle}>
            <CustomerIcon name="scooter" size={16} />
            {vehicle && plate ? t('driver.vehicle', { vehicle, plate }) : (vehicle ?? plate)}
          </span>
        ) : null}
        <span className={styles.driverPrivacy}>{t('driver.privacy')}</span>
      </div>
    </div>
  );
}

function CancelledNotice({ order }: { order: OrderDetail }) {
  const t = useT(ordersMessages);
  const { lang } = useLang();
  const refunded = order.refunded_amount ?? 0;
  return (
    <section className={[styles.section, styles.cancelled].join(' ')} aria-labelledby="detail-cancelled">
      <h2 id="detail-cancelled" className={styles.heroTitle}>
        {t('detail.cancelled.title')}
      </h2>
      {order.cancelled_at ? <p className={styles.muted}>{t('detail.cancelled.body', { date: formatDateTime(order.cancelled_at, lang) })}</p> : null}
      {refunded > 0 ? <p>{t('detail.cancelled.refund', { amount: formatRupiah(refunded) })}</p> : null}
    </section>
  );
}

// ------------------------------------------------------------------------------------------ payment

function PaymentPanel({ order }: { order: OrderDetail }) {
  const t = useT(ordersMessages);
  const { lang } = useLang();
  const now = useNow(1000);
  const action = useOrderAction(order.order_id);
  const [error, setError] = useState<string | null>(null);
  const due = order.payment?.due_at ?? order.payment_due_at;
  const left = due ? parseApiDate(due).getTime() - now : null;
  const expired = left !== null && left <= 0;
  const va = order.payment?.va_number ?? '';
  const pay = async () => {
    setError(null);
    try {
      await action.mutateAsync({ kind: 'pay' });
      toast.success(t('pay.done', { id: order.order_id }));
    } catch (caught) {
      if (isApiError(caught) && (caught.status === 404 || caught.status === 405)) setError(t('pay.unavailable'));
      else if (isApiError(caught) && caught.code === 'payment_expired') setError(t('pay.expired'));
      else setError(isApiError(caught) ? caught.message : t('pay.unavailable'));
    }
  };
  return (
    <section className={[styles.section, styles.payPanel].join(' ')} aria-labelledby="detail-pay">
      <h2 id="detail-pay" className={styles.heroTitle}>
        {t('pay.title', { id: order.order_id })}
      </h2>
      <dl className={styles.payGrid}>
        <div>
          <dt>{t('pay.amount')}</dt>
          <dd className={styles.payAmount}>
            <Money amount={order.amounts.total} />
          </dd>
        </div>
        <div>
          <dt>{t('pay.va')}</dt>
          <dd className={styles.va}>
            <span className="mono">{va.replace(/(\d{4})(?=\d)/g, '$1 ')}</span>
            <CopyButton value={va} label={t('pay.copyVa')} />
          </dd>
        </div>
        {due ? (
          <div>
            <dt>{t('pay.due')}</dt>
            <dd>
              {formatDateTime(due, lang)}{' '}
              <span className={expired ? styles.expired : styles.countdown} role="timer">
                {expired ? t('pay.expired') : t('pay.left', { time: formatCountdown(left ?? 0, lang) })}
              </span>
            </dd>
          </div>
        ) : null}
      </dl>
      <details className={styles.howTo}>
        <summary>{t('pay.stepsTitle')}</summary>
        <ol>
          <li>{t('pay.step1')}</li>
          <li>{t('pay.step2')}</li>
          <li>{t('pay.step3')}</li>
        </ol>
      </details>
      {error ? (
        <p className={styles.errorText} role="alert">
          {error}
        </p>
      ) : null}
      <div className={styles.payActions}>
        <Button variant="primary" icon={<CustomerIcon name="wallet" size={18} />} onClick={() => void pay()} loading={action.isPending} disabled={expired || !order.can_pay}>
          {t('pay.simulate')}
        </Button>
        <span className={styles.muted}>{t('pay.demoHint')}</span>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------ shipping + tracking

function ShippingInfo({ order }: { order: OrderDetail }) {
  const t = useT(ordersMessages);
  const { lang } = useLang();
  const c = order.courier;
  return (
    <Section title={t('shipping.title')} icon="truck" id="detail-shipping">
      <dl className={styles.dl}>
        <dt>{t('shipping.courier')}</dt>
        <dd>{c ? (c.service ? t('shipping.service', { name: c.name, service: c.service }) : c.name) : '-'}</dd>
        <dt>{t('shipping.tracking')}</dt>
        <dd>
          {c?.tracking_number ? (
            <span className={styles.resi}>
              <span className="mono">{c.tracking_number}</span>
              <CopyButton value={c.tracking_number} />
            </span>
          ) : (
            <span className={styles.muted}>{t('shipping.trackingPending')}</span>
          )}
        </dd>
        {order.delivered_at ? (
          <>
            <dt>{t('shipping.delivered')}</dt>
            <dd>{formatDateTime(order.delivered_at, lang)}</dd>
          </>
        ) : order.eta_at ? (
          <>
            <dt>{t('shipping.eta')}</dt>
            <dd>{formatDate(order.eta_at, lang, 'long')}</dd>
          </>
        ) : null}
      </dl>
    </Section>
  );
}

function TrackingTimeline({ order }: { order: OrderDetail }) {
  const t = useT(ordersMessages);
  const labels = useLabels();
  const { lang } = useLang();
  const [all, setAll] = useState(false);
  const food = order.vertical === 'FOOD';
  const events = [...order.timeline].reverse();
  const shown = all ? events : events.slice(0, TIMELINE_PREVIEW);
  return (
    <Section title={t(food ? 'tracking.titleFood' : 'tracking.title')} icon="history" id="detail-tracking">
      {events.length === 0 ? (
        <p className={styles.muted}>{t('tracking.empty')}</p>
      ) : (
        <>
          <ol className={styles.timeline}>
            {shown.map((ev, i) => (
              <li key={`${ev.event}-${ev.at ?? i}`} className={[styles.timelineItem, i === 0 ? styles.timelineLatest : ''].join(' ')}>
                <span className={styles.timelineDot} aria-hidden="true" />
                <div className={styles.timelineText}>
                  <span className={styles.timelineEvent}>{labels.orderEvent(ev.event)}</span>
                  {ev.description && ev.description !== labels.orderEvent(ev.event) ? <span className={styles.timelineDesc}>{ev.description}</span> : null}
                </div>
                <time className={styles.timelineTime} dateTime={ev.at ? parseApiDate(ev.at).toISOString() : undefined}>
                  {ev.at ? `${formatDate(ev.at, lang)} ${formatTime(ev.at, lang)}` : '-'}
                </time>
              </li>
            ))}
          </ol>
          {events.length > TIMELINE_PREVIEW ? (
            <Button variant="ghost" size="sm" icon={all ? 'chevron-up' : 'chevron-down'} onClick={() => setAll((v) => !v)} aria-expanded={all}>
              {all ? t('tracking.showLess') : t('tracking.showAll', { count: events.length })}
            </Button>
          ) : null}
        </>
      )}
    </Section>
  );
}

// ------------------------------------------------------------------------------------------ items + money

function Items({ order }: { order: OrderDetail }) {
  const t = useT(ordersMessages);
  const food = order.vertical === 'FOOD';
  return (
    <Section title={t(food ? 'items.titleFood' : 'items.title')} icon={food ? 'utensils' : 'package'} id="detail-items">
      <div className={styles.storeRow}>
        <StoreName name={order.store.name} badge={order.store.badge} vertical={order.vertical} />
        {order.store.cuisine ? <span className={styles.muted}>{order.store.cuisine}</span> : order.store.city ? <span className={styles.muted}>{order.store.city}</span> : null}
      </div>
      <ul className={styles.items}>
        {order.items.map((item) => (
          <li key={item.item_id} className={styles.item}>
            <ItemTile category={item.category} name={item.name} vertical={order.vertical} />
            <div className={styles.itemText}>
              <span className={styles.itemName}>{item.name}</span>
              {item.variant ? <span className={styles.itemSub}>{item.variant}</span> : null}
              {item.notes ? <span className={styles.itemSub}>{t('items.notes', { notes: item.notes })}</span> : null}
              <span className={styles.itemSub}>
                {item.quantity} x <Money amount={item.unit_price} />
              </span>
              {item.claimed_quantity > 0 ? (
                <span>
                  <Badge tone={item.claimable_quantity === 0 ? 'neutral' : 'brand'} size="sm">
                    {item.claimable_quantity === 0 ? t('items.fullyClaimed') : t('items.claimed', { count: item.claimed_quantity })}
                  </Badge>
                </span>
              ) : null}
            </div>
            <Money amount={item.amount} className={styles.itemAmount} />
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Amounts({ order }: { order: OrderDetail }) {
  const t = useT(ordersMessages);
  const labels = useLabels();
  const { lang } = useLang();
  const food = order.vertical === 'FOOD';
  const a = order.amounts;
  const refunded = order.payment?.refunded_amount ?? order.refunded_amount ?? 0;
  return (
    <Section title={t('amounts.title')} icon="receipt" id="detail-amounts">
      <dl className={styles.amounts}>
        <dt>{t(food ? 'amounts.subtotalFood' : 'amounts.subtotal')}</dt>
        <dd>
          <Money amount={a.subtotal} />
        </dd>
        <dt>{t(food ? 'amounts.shippingFood' : 'amounts.shipping')}</dt>
        <dd>
          <Money amount={a.shipping_fee} />
        </dd>
        {a.shipping_discount > 0 ? (
          <>
            <dt>{t('amounts.shippingDiscount')}</dt>
            <dd className={styles.minus}>
              <Money amount={-a.shipping_discount} />
            </dd>
          </>
        ) : null}
        {a.service_fee > 0 ? (
          <>
            <dt>{t('amounts.service')}</dt>
            <dd>
              <Money amount={a.service_fee} />
            </dd>
          </>
        ) : null}
        {a.discount > 0 ? (
          <>
            <dt>{a.voucher_code ? t('amounts.discount', { code: a.voucher_code }) : t('amounts.discountNoCode')}</dt>
            <dd className={styles.minus}>
              <Money amount={-a.discount} />
            </dd>
          </>
        ) : null}
        <dt className={styles.totalLabel}>{t('amounts.total')}</dt>
        <dd className={styles.totalValue}>
          <Money amount={a.total} />
        </dd>
        {refunded > 0 ? (
          <>
            <dt>{t('amounts.refunded')}</dt>
            <dd className={styles.refunded}>
              <Money amount={refunded} />
            </dd>
          </>
        ) : null}
      </dl>
      {order.payment ? (
        <dl className={[styles.dl, styles.paymentDl].join(' ')}>
          <dt>{t('payment.method')}</dt>
          <dd>{labels.paymentMethod(order.payment.method, order.vertical)}</dd>
          <dt>{t('payment.status')}</dt>
          <dd>
            <Badge tone={paymentStatusTone(order.payment.status)}>{labels.paymentStatus(order.payment.status)}</Badge>
          </dd>
          {order.payment.paid_at ? (
            <>
              <dt>{t('payment.paidAt')}</dt>
              <dd>{formatDateTime(order.payment.paid_at, lang)}</dd>
            </>
          ) : null}
        </dl>
      ) : null}
    </Section>
  );
}

// ------------------------------------------------------------------------------------------ complaints

function ComplaintWindow({ order }: { order: OrderDetail }) {
  const t = useT(ordersMessages);
  const { lang } = useLang();
  const now = useNow(30_000);
  const food = order.vertical === 'FOOD';
  const row = (deadline: string | null, key: 'window.items' | 'window.itemsFood' | 'window.notReceived') => {
    if (!deadline) return null;
    const ms = parseApiDate(deadline).getTime() - now;
    if (ms <= 0) return null;
    return <li key={key}>{t(key, { date: formatDateTime(deadline, lang), left: formatDuration(ms / 60_000, lang) })}</li>;
  };
  const rows = [
    order.can_complain ? row(order.complaint_deadline, food ? 'window.itemsFood' : 'window.items') : null,
    order.can_report_not_received ? row(order.not_received_deadline, 'window.notReceived') : null,
  ].filter(Boolean);
  const ended = order.complaint_deadline && parseApiDate(order.complaint_deadline).getTime() <= now;
  return (
    <Section title={t('window.title')} icon="clock" id="detail-window">
      {rows.length > 0 ? <ul className={styles.plainList}>{rows}</ul> : ended ? <p className={styles.muted}>{t('window.closed', { date: formatDateTime(order.complaint_deadline ?? '', lang) })}</p> : null}
      <p className={styles.muted}>{t('window.hint')}</p>
    </Section>
  );
}

function OrderClaims({ order }: { order: OrderDetail }) {
  const t = useT(ordersMessages);
  const labels = useLabels();
  const caseOnly = order.case && !order.claims.some((c) => c.case_reference === order.case?.reference);
  return (
    <Section title={t('claims.title')} icon="flag" id="detail-claims" action={<Link to={`/claims?order=${encodeURIComponent(order.order_id)}`}>{t('claims.all')}</Link>}>
      <div className={styles.claimList}>
        {order.claims.map((claim) => (
          <ClaimCard key={claim.claim_id} claim={claim} compact />
        ))}
        {caseOnly && order.case ? (
          <div className={styles.caseRow}>
            <span>
              {t('claims.case', { reference: order.case.reference })} ·{' '}
              {order.case.claim_status ? labels.claimStatus(order.case.claim_status) : labels.caseStatus(order.case.status)}
            </span>
            {order.case.conversation_id ? (
              <Link to={`/help?conversation=${encodeURIComponent(order.case.conversation_id)}`}>{t('claims.openChat')}</Link>
            ) : null}
          </div>
        ) : null}
      </div>
    </Section>
  );
}

// ------------------------------------------------------------------------------------------ demo control

function DemoAdvance({ order }: { order: OrderDetail }) {
  const t = useT(ordersMessages);
  const labels = useLabels();
  const queryClient = useQueryClient();
  const action = useOrderAction(order.order_id);
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  const advance = async () => {
    try {
      const next = await action.mutateAsync({ kind: 'advance' });
      toast.success(t('demo.advanced', { status: labels.orderStatus(next.status, next.vertical) }));
    } catch (error) {
      if (isApiError(error) && (error.status === 403 || error.status === 404 || error.status === 405)) {
        setHidden(true);
        toast.info(t('demo.unavailable'));
      } else if (isApiError(error) && error.status === 409) {
        // The order moved meanwhile (simulator): show its current state.
        void queryClient.invalidateQueries({ queryKey: shopKeys.order(order.order_id) });
      } else {
        toast.error(isApiError(error) ? error.message : t('demo.unavailable'));
      }
    }
  };
  return (
    <section className={[styles.section, styles.demo].join(' ')} aria-labelledby="detail-demo">
      <h2 id="detail-demo" className={styles.sectionTitle}>
        {t('demo.title')}
      </h2>
      <p className={styles.muted}>{t('demo.body')}</p>
      <Button variant="secondary" size="sm" icon="refresh" onClick={() => void advance()} loading={action.isPending}>
        {t('demo.advance')}
      </Button>
    </section>
  );
}

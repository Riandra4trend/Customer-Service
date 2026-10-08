import { useState } from 'react';
import type { OrderSummary, PendingAction } from '../../lib/api/types';
import { formatDateTime, formatRelative, parseApiDate, useNow } from '../../lib/format';
import { useLabels, useLang, useT } from '../../lib/i18n';
import { orderStatusTone } from '../../lib/status';
import { Badge, Button, Drawer, EmptyState, ErrorState, Icon, Money, Skeleton, type IconName } from '../../ui';
import { useOrders } from './api';
import { chatMessages } from './i18n';
import { orderQuestions, type OrderQuestion } from './orderQuestions';
import styles from './OrdersSheet.module.css';

export interface OrdersSheetProps {
  open: boolean;
  onClose: () => void;
  /** The AI is waiting for an order choice (pending_action awaiting_order). */
  pending: PendingAction | null;
  currentOrderId: string | null;
  /** Send a question (UI language) or the order choice. */
  onAsk: (text: string) => void;
  onChoose: (order: OrderSummary) => void;
  onWriteOwn: (orderId: string) => void;
}

const QUESTION_ICON: Record<OrderQuestion['kind'], IconName> = {
  status: 'truck',
  cancel: 'close',
  claim: 'receipt',
  refund: 'refresh',
};

/**
 * "My orders": the customer's 8 most recent orders. Opening one offers questions about THAT order that the AI
 * can really answer (status, cancel, claims, refund status); while the AI waits for an order, choosing one answers it.
 */
export function OrdersSheet({ open, onClose, pending, currentOrderId, onAsk, onChoose, onWriteOwn }: OrdersSheetProps) {
  const t = useT(chatMessages);
  const orders = useOrders(open);
  const awaiting = pending?.type === 'awaiting_order';
  const [expanded, setExpanded] = useState<string | null>(null);
  const openId = expanded ?? (awaiting ? null : currentOrderId);

  return (
    <Drawer open={open} onClose={onClose} title={t('orders.title')} width="440px">
      <div className={styles.sheet}>
        {awaiting ? (
          <p className={styles.waiting} role="status">
            <Icon name="bag" size={18} />
            {t('orders.pickIntro')}
          </p>
        ) : (
          <p className={styles.intro}>{t('orders.intro')}</p>
        )}
        {orders.isPending ? (
          <div className={styles.list} aria-busy="true">
            {[0, 1, 2].map((i) => (
              <div key={i} className={styles.skeleton}>
                <Skeleton width="55%" height={16} />
                <Skeleton width="80%" height={12} />
                <Skeleton width="40%" height={12} />
              </div>
            ))}
          </div>
        ) : orders.isError ? (
          <ErrorState error={orders.error} onRetry={() => void orders.refetch()} retrying={orders.isFetching} compact headingLevel={3} />
        ) : orders.data.orders.length === 0 ? (
          <EmptyState icon="bag" title={t('orders.empty.title')} body={t('orders.empty.body')} compact headingLevel={3} />
        ) : (
          <ul className={styles.list} aria-label={t('orders.listLabel')}>
            {orders.data.orders.map((order) => (
              <OrderItem
                key={order.order_id}
                order={order}
                expanded={openId === order.order_id}
                awaiting={awaiting}
                onToggle={() => setExpanded(openId === order.order_id ? '' : order.order_id)}
                onAsk={onAsk}
                onChoose={onChoose}
                onWriteOwn={onWriteOwn}
              />
            ))}
          </ul>
        )}
      </div>
    </Drawer>
  );
}

function OrderItem({
  order,
  expanded,
  awaiting,
  onToggle,
  onAsk,
  onChoose,
  onWriteOwn,
}: {
  order: OrderSummary;
  expanded: boolean;
  awaiting: boolean;
  onToggle: () => void;
  onAsk: (text: string) => void;
  onChoose: (order: OrderSummary) => void;
  onWriteOwn: (orderId: string) => void;
}) {
  const t = useT(chatMessages);
  const labels = useLabels();
  const { lang } = useLang();
  const now = useNow(30_000);
  const panelId = `order-${order.order_id}-questions`;
  const items = order.items.length > 2 ? t('orders.itemsMore', { items: order.items.slice(0, 2).join(', '), count: order.items.length - 2 }) : order.items.join(', ');
  return (
    <li className={[styles.order, expanded ? styles.orderOpen : ''].join(' ')}>
      <button
        type="button"
        className={styles.orderHead}
        aria-expanded={expanded}
        aria-controls={panelId}
        aria-label={expanded ? t('orders.collapse', { id: order.order_id }) : t('orders.expand', { id: order.order_id, merchant: order.merchant || order.order_id })}
        onClick={onToggle}
      >
        <span className={styles.orderTop}>
          <span className={styles.merchant}>{order.merchant || order.order_id}</span>
          <Badge tone={orderStatusTone(order.status)}>{labels.orderStatus(order.status, order.vertical)}</Badge>
        </span>
        <span className={styles.orderMeta}>
          <span className="mono">{order.order_id}</span>
          <span aria-hidden="true">·</span>
          <Money amount={order.total} />
          {order.placed_at ? (
            <>
              <span aria-hidden="true">·</span>
              <time dateTime={parseApiDate(order.placed_at).toISOString()} title={formatDateTime(order.placed_at, lang)}>
                {t('orders.placed', { time: formatRelative(order.placed_at, lang, now) })}
              </time>
            </>
          ) : null}
        </span>
        {items ? <span className={styles.items}>{items}</span> : null}
        <Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={18} className={styles.chevron} />
      </button>
      {expanded ? (
        <div id={panelId} className={styles.questions}>
          {awaiting ? (
            <Button variant="primary" icon="check" onClick={() => onChoose(order)} fullWidth>
              {t('orders.choose')}
            </Button>
          ) : null}
          <p className={styles.askTitle}>{t('orders.askTitle', { id: order.order_id })}</p>
          <ul className={styles.questionList}>
            {orderQuestions(order).map((q) => {
              const text = t(q.key, { id: order.order_id });
              return (
                <li key={q.key}>
                  <button type="button" className={styles.question} onClick={() => onAsk(text)}>
                    <Icon name={QUESTION_ICON[q.kind]} size={16} />
                    <span>{text}</span>
                    <Icon name="send" size={16} className={styles.questionSend} />
                  </button>
                </li>
              );
            })}
          </ul>
          <Button variant="ghost" size="sm" icon="note" onClick={() => onWriteOwn(order.order_id)} className={styles.writeOwn}>
            {t('orders.writeOwn')}
          </Button>
        </div>
      ) : null}
    </li>
  );
}

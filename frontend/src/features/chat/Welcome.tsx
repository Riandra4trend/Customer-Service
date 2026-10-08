import { Link } from 'react-router';
import { CustomerIcon } from '../../app/shell/customerIcons';
import type { ActivationOrigin } from '../../components/conversation';
import type { Intent } from '../../lib/api/types';
import { isApiError } from '../../lib/api';
import { useLabels, useT } from '../../lib/i18n';
import { Button, Icon, Money, Skeleton, type IconName } from '../../ui';
import { useOrderDetail, useOrderList } from '../orders/api';
import { ItemTile } from '../orders/ItemTile';
import { StatusChip, StoreName } from '../orders/OrderBits';
import { isActiveOrder } from '../orders/orderLogic';
import { chatMessages, type ChatMessageKey } from './i18n';
import { orderQuestions, type OrderQuestion } from './orderQuestions';
import styles from './Welcome.module.css';

interface Starter {
  id: string;
  icon: IconName;
  topic: ChatMessageKey;
  text: ChatMessageKey;
}

/** Each starter maps to a capability the AI really has (order status, item refunds, vouchers, cancellation, FAQ). */
export const STARTERS: readonly Starter[] = [
  { id: 'status', icon: 'truck', topic: 'starter.status.topic', text: 'starter.status.text' },
  { id: 'refund', icon: 'receipt', topic: 'starter.refund.topic', text: 'starter.refund.text' },
  { id: 'voucher', icon: 'ticket', topic: 'starter.voucher.topic', text: 'starter.voucher.text' },
  { id: 'cancel', icon: 'bag', topic: 'starter.cancel.topic', text: 'starter.cancel.text' },
  { id: 'kbRefund', icon: 'clock', topic: 'starter.kbRefund.topic', text: 'starter.kbRefund.text' },
  { id: 'kbFood', icon: 'info', topic: 'starter.kbFood.topic', text: 'starter.kbFood.text' },
];

/** The intent a question about one order asks for (sent with the order id, so the AI never asks "which order?"). */
export const QUESTION_INTENT: Record<OrderQuestion['key'], Intent> = {
  'q.where': 'ORDER_STATUS',
  'q.late': 'ORDER_STATUS',
  'q.cancel': 'CANCEL_ORDER',
  'q.notReceived': 'ORDER_NOT_RECEIVED',
  'q.wrongItem': 'WRONG_ITEM',
  'q.damaged': 'DAMAGED_ITEM',
  'q.refundStatus': 'REFUND_STATUS',
};

const QUESTION_ICON: Record<OrderQuestion['kind'], IconName> = { status: 'truck', cancel: 'close', claim: 'receipt', refund: 'refresh' };

export interface WelcomeProps {
  firstName: string | null;
  /** Sends `text` as the customer's message; `origin` says whether it came from the keyboard. */
  onStarter: (text: string, origin: ActivationOrigin) => void;
  /** Sends a question about one order (reply action with the order id and intent). */
  onOrderQuestion: (orderId: string, text: string, intent: Intent, origin: ActivationOrigin) => void;
  onOrders: () => void;
  /** /help?order=<id>: this conversation is about that order. */
  orderContext?: string | null;
  disabled?: boolean;
}

/**
 * New conversation (the AI never greets first): a personal hello, the order the customer came about (from an order
 * page), every order still on its way, and starters that each send a real question.
 */
export function Welcome({ firstName, onStarter, onOrderQuestion, onOrders, orderContext, disabled }: WelcomeProps) {
  const t = useT(chatMessages);
  return (
    <section className={styles.welcome} aria-labelledby="chat-welcome-title">
      <div className={styles.hello}>
        <h2 id="chat-welcome-title" className={styles.title}>
          {firstName ? t('welcome.title', { name: firstName }) : t('welcome.titleNoName')}
        </h2>
        <p className={styles.body}>{t('welcome.body')}</p>
      </div>
      {orderContext ? <OrderContext orderId={orderContext} onAsk={onOrderQuestion} disabled={disabled} /> : <ActiveOrders onAsk={onOrderQuestion} disabled={disabled} />}
      <div className={styles.startersBlock}>
        <h3 className={styles.startersLabel}>{t('welcome.startersLabel')}</h3>
        <ul className={styles.starters}>
          {STARTERS.map((s) => (
            <li key={s.id}>
              <button type="button" className={styles.starter} onClick={(event) => onStarter(t(s.text), { viaKeyboard: event.detail === 0 })} disabled={disabled}>
                <span className={styles.starterIcon} aria-hidden="true">
                  <Icon name={s.icon} size={20} />
                </span>
                <span className={styles.starterText}>
                  <span className={styles.starterTopic}>{t(s.topic)}</span>
                  <span className={styles.starterMessage}>{t(s.text)}</span>
                </span>
                <Icon name="send" size={16} className={styles.starterSend} />
              </button>
            </li>
          ))}
        </ul>
        <Button variant="ghost" size="sm" icon="bag" onClick={onOrders} className={styles.ordersLink}>
          {t('welcome.ordersLink')}
        </Button>
      </div>
    </section>
  );
}

/** The order the customer opened the help chat about: summary + the questions the AI can answer for it. */
function OrderContext({ orderId, onAsk, disabled }: { orderId: string; onAsk: WelcomeProps['onOrderQuestion']; disabled?: boolean }) {
  const t = useT(chatMessages);
  const detail = useOrderDetail(orderId);
  if (detail.isPending) return <Skeleton height={148} radius="md" />;
  if (detail.isError) {
    return isApiError(detail.error) && detail.error.status === 404 ? <p className={styles.contextMissing}>{t('context.notFound', { id: orderId })}</p> : null;
  }
  const order = detail.data;
  const first = order.items[0];
  const complain = order.can_complain || order.can_report_not_received;
  return (
    <section className={styles.context} aria-labelledby="chat-order-context">
      <h3 id="chat-order-context" className={styles.contextLabel}>
        {t('context.title')}
      </h3>
      <div className={styles.contextOrder}>
        {first ? <ItemTile category={first.category} name={first.name} vertical={order.vertical} size="sm" /> : null}
        <div className={styles.contextText}>
          <StoreName name={order.store.name} badge={order.store.badge} vertical={order.vertical} />
          <span className={styles.contextMeta}>
            <span className="mono">{order.order_id}</span>
            <span aria-hidden="true">·</span>
            <Money amount={order.total} />
          </span>
          <StatusChip status={order.status} vertical={order.vertical} />
        </div>
      </div>
      <p className={styles.contextAsk}>{t('context.ask')}</p>
      <ul className={styles.questionList}>
        {orderQuestions({ status: order.status }).map((q) => {
          const text = t(q.key, { id: order.order_id });
          return (
            <li key={q.key}>
              <button
                type="button"
                className={styles.question}
                disabled={disabled}
                onClick={(event) => onAsk(order.order_id, text, QUESTION_INTENT[q.key], { viaKeyboard: event.detail === 0 })}
              >
                <Icon name={QUESTION_ICON[q.kind]} size={16} />
                <span>{text}</span>
                <Icon name="send" size={16} className={styles.starterSend} />
              </button>
            </li>
          );
        })}
      </ul>
      <div className={styles.contextLinks}>
        <Link to={`/orders/${encodeURIComponent(order.order_id)}`}>{t('context.detail')}</Link>
        {complain ? (
          <Link to={`/orders/${encodeURIComponent(order.order_id)}/complaint`} className={styles.contextComplain}>
            <CustomerIcon name="flag" size={16} />
            {t('context.complaint')}
          </Link>
        ) : null}
      </div>
    </section>
  );
}

/** Every order still on its way (both services), each with its most asked question (chat-ux finding 18). */
function ActiveOrders({ onAsk, disabled }: { onAsk: WelcomeProps['onOrderQuestion']; disabled?: boolean }) {
  const t = useT(chatMessages);
  const labels = useLabels();
  const list = useOrderList({ tab: 'all', vertical: 'all', q: '', limit: 20 });
  const active = (list.data?.pages.flatMap((p) => p.orders) ?? []).filter(isActiveOrder).slice(0, 6);
  if (active.length === 0) return null;
  return (
    <section className={styles.active} aria-labelledby="chat-active-orders">
      <h3 id="chat-active-orders" className={styles.activeLabel}>
        {t('welcome.activeOrders')}
      </h3>
      <ul className={styles.activeList}>
        {active.map((order) => {
          const question = t('q.where', { id: order.order_id });
          return (
            <li key={order.order_id} className={styles.activeItem}>
              <ItemTile category={order.items[0]?.category} name={order.items[0]?.name} vertical={order.vertical} size="sm" />
              <span className={styles.activeText}>
                <span className={styles.activeTitle}>{order.store.name}</span>
                <span className={styles.activeMeta}>
                  <span className="mono">{order.order_id}</span> · {labels.orderStatus(order.status, order.vertical)}
                </span>
              </span>
              <Button
                variant="secondary"
                size="sm"
                icon="send"
                disabled={disabled}
                aria-label={question}
                onClick={(event) => onAsk(order.order_id, question, 'ORDER_STATUS', { viaKeyboard: event.detail === 0 })}
              >
                {t('welcome.askOrder')}
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

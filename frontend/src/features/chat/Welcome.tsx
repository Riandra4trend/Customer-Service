import type { ActivationOrigin } from '../../components/conversation';
import type { OrderStatus, OrderSummary } from '../../lib/api/types';
import { formatRelative, useNow } from '../../lib/format';
import { useLabels, useLang, useT } from '../../lib/i18n';
import { orderStatusTone } from '../../lib/status';
import { Badge, Button, Icon, type IconName } from '../../ui';
import { useOrders } from './api';
import { chatMessages, type ChatMessageKey } from './i18n';
import styles from './Welcome.module.css';

const FINISHED: readonly OrderStatus[] = ['DELIVERED', 'CANCELLED'];

interface Starter {
  id: string;
  icon: IconName;
  topic: ChatMessageKey;
  text: ChatMessageKey;
}

/** Each starter maps to a capability the AI really has (order status, item refunds, vouchers, cancellation). */
export const STARTERS: readonly Starter[] = [
  { id: 'status', icon: 'truck', topic: 'starter.status.topic', text: 'starter.status.text' },
  { id: 'refund', icon: 'receipt', topic: 'starter.refund.topic', text: 'starter.refund.text' },
  { id: 'voucher', icon: 'ticket', topic: 'starter.voucher.topic', text: 'starter.voucher.text' },
  { id: 'cancel', icon: 'bag', topic: 'starter.cancel.topic', text: 'starter.cancel.text' },
];

export interface WelcomeProps {
  firstName: string | null;
  /** Sends `text` as the customer's message; `origin` says whether it came from the keyboard. */
  onStarter: (text: string, origin: ActivationOrigin) => void;
  onOrders: () => void;
  disabled?: boolean;
}

/** New conversation (the AI never greets first): a personal hello and starters that each send a real question. */
export function Welcome({ firstName, onStarter, onOrders, disabled }: WelcomeProps) {
  const t = useT(chatMessages);
  return (
    <section className={styles.welcome} aria-labelledby="chat-welcome-title">
      <div className={styles.hello}>
        <h2 id="chat-welcome-title" className={styles.title}>
          {firstName ? t('welcome.title', { name: firstName }) : t('welcome.titleNoName')}
        </h2>
        <p className={styles.body}>{t('welcome.body')}</p>
      </div>
      <ActiveOrder onAsk={onStarter} disabled={disabled} />
      <div className={styles.startersBlock}>
        <h3 className={styles.startersLabel}>{t('welcome.startersLabel')}</h3>
        <ul className={styles.starters}>
          {STARTERS.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                className={styles.starter}
                onClick={(event) => onStarter(t(s.text), { viaKeyboard: event.detail === 0 })}
                disabled={disabled}
              >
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

/**
 * The customer's newest order that is still on its way (real data from /api/chat/orders), with the one question
 * people ask most about it. Renders nothing when every order is finished or the list cannot load.
 */
function ActiveOrder({ onAsk, disabled }: { onAsk: (text: string, origin: ActivationOrigin) => void; disabled?: boolean }) {
  const t = useT(chatMessages);
  const labels = useLabels();
  const { lang } = useLang();
  const now = useNow(30_000);
  const orders = useOrders();
  const active: OrderSummary | undefined = orders.data?.orders.find((o) => !FINISHED.includes(o.status));
  if (!active) return null;
  const question = t('q.where', { id: active.order_id });
  return (
    <section className={styles.active} aria-labelledby="chat-active-order">
      <div className={styles.activeHead}>
        <span className={styles.activeIcon} aria-hidden="true">
          <Icon name="truck" size={20} />
        </span>
        <div className={styles.activeText}>
          <h3 id="chat-active-order" className={styles.activeLabel}>
            {t('welcome.activeOrder')}
          </h3>
          <p className={styles.activeTitle}>
            {active.merchant || active.order_id} <Badge tone={orderStatusTone(active.status)}>{labels.orderStatus(active.status)}</Badge>
          </p>
          <p className={styles.activeMeta}>
            <span className="mono">{active.order_id}</span>
            {active.placed_at ? <span>{t('orders.placed', { time: formatRelative(active.placed_at, lang, now) })}</span> : null}
          </p>
        </div>
      </div>
      <Button
        variant="secondary"
        size="sm"
        icon="send"
        onClick={(event) => onAsk(question, { viaKeyboard: event.detail === 0 })}
        disabled={disabled}
        className={styles.activeAsk}
      >
        {question}
      </Button>
    </section>
  );
}

import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { CustomerIcon, type CustomerIconName } from '../../app/shell/customerIcons';
import { isApiError } from '../../lib/api';
import type { OrderListItem } from '../../lib/api/types';
import { formatDateTime, formatDuration, parseApiDate, useNow } from '../../lib/format';
import { useLang, useT } from '../../lib/i18n';
import { Button, ConfirmDialog, CopyButton, Dialog, ErrorState, Money, Skeleton, toast, type ButtonVariant } from '../../ui';
import { helpPath, type HelpEntryState } from '../help/entry';
import { useOrderAction, useOrderDetail } from './api';
import { ordersMessages, type OrdersMessageKey } from './i18n';
import type { OrderActionId } from './orderLogic';
import styles from './OrderActions.module.css';

type ActionOrder = Pick<OrderListItem, 'order_id' | 'status' | 'vertical' | 'store' | 'total' | 'payment_due_at'>;

const ACTION_LOOK: Record<OrderActionId, { label: OrdersMessageKey; variant: ButtonVariant; icon?: CustomerIconName }> = {
  pay: { label: 'action.pay', variant: 'primary', icon: 'wallet' },
  cancelUnpaid: { label: 'action.cancelUnpaid', variant: 'secondary' },
  cancelHelp: { label: 'action.cancelHelp', variant: 'secondary' },
  track: { label: 'action.track', variant: 'primary', icon: 'truck' },
  confirm: { label: 'action.confirm', variant: 'primary', icon: 'box-check' },
  complain: { label: 'action.complain', variant: 'secondary', icon: 'flag' },
  claims: { label: 'action.claims', variant: 'secondary' },
  detail: { label: 'action.detail', variant: 'secondary' },
  askCs: { label: 'action.askCs', variant: 'ghost', icon: 'help' },
};

export { helpPath };

export function orderPath(orderId: string): string {
  return `/orders/${encodeURIComponent(orderId)}`;
}

/**
 * Runs an order's actions (navigation, or the confirm / cancel / pay dialogs) and renders those dialogs.
 *   const actions = useOrderActionRunner(order);  ...  <Button onClick={() => actions.run('confirm')} />  {actions.dialogs}
 */
export function useOrderActionRunner(order: ActionOrder) {
  const navigate = useNavigate();
  const [open, setOpen] = useState<'confirm' | 'cancel' | 'pay' | null>(null);
  const run = (id: OrderActionId) => {
    switch (id) {
      case 'pay':
        setOpen('pay');
        return;
      case 'confirm':
        setOpen('confirm');
        return;
      case 'cancelUnpaid':
        setOpen('cancel');
        return;
      case 'cancelHelp':
        // The AI checks the cancellation policy for this order at once (state, not a URL: see help/entry).
        void navigate(helpPath(order.order_id), { state: { topic: 'cancel' } satisfies HelpEntryState });
        return;
      case 'complain':
        void navigate(`${orderPath(order.order_id)}/complaint`);
        return;
      case 'claims':
        void navigate(`/claims?order=${encodeURIComponent(order.order_id)}`);
        return;
      case 'askCs':
        void navigate(helpPath(order.order_id));
        return;
      case 'track':
      case 'detail':
        void navigate(orderPath(order.order_id));
        return;
    }
  };
  const dialogs = (
    <>
      <ConfirmReceiptDialog order={order} open={open === 'confirm'} onClose={() => setOpen(null)} />
      <CancelUnpaidDialog order={order} open={open === 'cancel'} onClose={() => setOpen(null)} />
      <PaymentDialog orderId={order.order_id} open={open === 'pay'} onClose={() => setOpen(null)} />
    </>
  );
  return { run, dialogs };
}

/** The order's buttons (first `max`), primary first. */
export function OrderActionButtons({
  actions,
  onRun,
  max = 3,
  size = 'sm',
  className,
}: {
  actions: readonly OrderActionId[];
  onRun: (id: OrderActionId) => void;
  max?: number;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const t = useT(ordersMessages);
  return (
    <div className={[styles.buttons, className ?? ''].join(' ')}>
      {actions.slice(0, max).map((id) => {
        const look = ACTION_LOOK[id];
        return (
          <Button
            key={id}
            size={size}
            variant={look.variant}
            icon={look.icon ? <CustomerIcon name={look.icon} size={16} /> : undefined}
            onClick={() => onRun(id)}
          >
            {t(look.label)}
          </Button>
        );
      })}
    </div>
  );
}

function ConfirmReceiptDialog({ order, open, onClose }: { order: ActionOrder; open: boolean; onClose: () => void }) {
  const t = useT(ordersMessages);
  const action = useOrderAction(order.order_id);
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      title={t('confirm.title')}
      description={t('confirm.body', { id: order.order_id, store: order.store.name })}
      confirmLabel={t('confirm.action')}
      onConfirm={async () => {
        await action.mutateAsync({ kind: 'confirm' });
        toast.success(t('confirm.done', { id: order.order_id }));
      }}
    >
      <p className={styles.dialogNote}>{t('confirm.bodyClaim')}</p>
    </ConfirmDialog>
  );
}

function CancelUnpaidDialog({ order, open, onClose }: { order: ActionOrder; open: boolean; onClose: () => void }) {
  const t = useT(ordersMessages);
  const navigate = useNavigate();
  const action = useOrderAction(order.order_id);
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      tone="danger"
      title={t('cancel.title', { id: order.order_id })}
      description={t('cancel.body')}
      confirmLabel={t('cancel.action')}
      onConfirm={async () => {
        try {
          await action.mutateAsync({ kind: 'cancel' });
          toast.success(t('cancel.done', { id: order.order_id }));
        } catch (error) {
          // Paid meanwhile (or no direct cancel on this server): the AI applies the cancellation policy.
          if (isApiError(error) && (error.code === 'use_help_chat' || error.status === 404 || error.status === 405)) {
            toast.info(t('cancel.useHelp'));
            void navigate(helpPath(order.order_id), { state: { topic: 'cancel' } satisfies HelpEntryState });
            return;
          }
          throw error;
        }
      }}
    />
  );
}

/** Virtual account instructions with a live deadline and the demo "Bayar sekarang (simulasi)". */
export function PaymentDialog({ orderId, open, onClose }: { orderId: string; open: boolean; onClose: () => void }) {
  const t = useT(ordersMessages);
  const { lang } = useLang();
  const detail = useOrderDetail(open ? orderId : null);
  const action = useOrderAction(orderId);
  const [error, setError] = useState<ReactNode>(null);
  const now = useNow(1000, { enabled: open });
  const order = detail.data;
  const due = order?.payment?.due_at ?? order?.payment_due_at ?? null;
  const msLeft = due ? parseApiDate(due).getTime() - now : null;
  const expired = msLeft !== null && msLeft <= 0;
  const close = () => {
    setError(null);
    onClose();
  };
  const pay = async () => {
    setError(null);
    try {
      await action.mutateAsync({ kind: 'pay' });
      toast.success(t('pay.done', { id: orderId }));
      close();
    } catch (caught) {
      if (isApiError(caught) && (caught.status === 404 || caught.status === 405)) setError(t('pay.unavailable'));
      else if (isApiError(caught) && caught.code === 'payment_expired') setError(t('pay.expired'));
      else setError(isApiError(caught) ? caught.message : String(caught));
    }
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('pay.title', { id: orderId })}
      description={t('pay.description')}
      error={error}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            {t('wizard.back')}
          </Button>
          <Button variant="primary" onClick={() => void pay()} loading={action.isPending} disabled={!order || expired || order.status !== 'AWAITING_PAYMENT'}>
            {t('pay.simulate')}
          </Button>
        </>
      }
    >
      {detail.isPending ? (
        <div className={styles.payGrid} aria-busy="true">
          <Skeleton height={56} />
          <Skeleton height={56} />
        </div>
      ) : detail.isError ? (
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} compact headingLevel={3} />
      ) : order ? (
        <div className={styles.pay}>
          <dl className={styles.payGrid}>
            <div className={styles.payCell}>
              <dt>{t('pay.amount')}</dt>
              <dd className={styles.payAmount}>
                <Money amount={order.amounts.total} />
              </dd>
            </div>
            {order.payment?.va_number ? (
              <div className={styles.payCell}>
                <dt>{t('pay.va')}</dt>
                <dd className={styles.va}>
                  <span className="mono">{order.payment.va_number.replace(/(\d{4})(?=\d)/g, '$1 ')}</span>
                  <CopyButton value={order.payment.va_number} label={t('pay.copyVa')} />
                </dd>
              </div>
            ) : null}
            {due ? (
              <div className={styles.payCell}>
                <dt>{t('pay.due')}</dt>
                <dd>
                  {formatDateTime(due, lang)}
                  <span className={expired ? styles.expired : styles.countdown} role="timer" aria-live="off">
                    {expired ? t('pay.expired') : t('pay.left', { time: formatCountdown(msLeft ?? 0, lang) })}
                  </span>
                </dd>
              </div>
            ) : null}
          </dl>
          <div>
            <h3 className={styles.stepsTitle}>{t('pay.stepsTitle')}</h3>
            <ol className={styles.steps}>
              <li>{t('pay.step1')}</li>
              <li>{t('pay.step2')}</li>
              <li>{t('pay.step3')}</li>
            </ol>
          </div>
          <p className={styles.dialogNote}>{t('pay.demoHint')}</p>
        </div>
      ) : null}
    </Dialog>
  );
}

/** "23 jam 59 menit" above an hour, "12:05" (minutes:seconds) inside the last hour. */
export function formatCountdown(ms: number, lang: 'id' | 'en'): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total >= 3600) return formatDuration(Math.floor(total / 60), lang);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

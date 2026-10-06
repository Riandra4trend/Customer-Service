import type { OrderStatus, OrderSummary } from '../../lib/api/types';
import type { ChatMessageKey } from './i18n';

export interface OrderQuestion {
  key: Extract<ChatMessageKey, `q.${string}`>;
  /** What the question is about (used for the icon). */
  kind: 'status' | 'cancel' | 'claim' | 'refund';
}

const IN_PROGRESS: readonly OrderStatus[] = [
  'CREATED',
  'PAYMENT_CONFIRMED',
  'MERCHANT_ACCEPTED',
  'PREPARING',
  'COURIER_ASSIGNED',
  'PICKED_UP',
  'DELIVERING',
];
/** Before the restaurant starts cooking a cancellation can still be free (the AI checks the policy). */
const CANCELLABLE: readonly OrderStatus[] = ['CREATED', 'PAYMENT_CONFIRMED', 'MERCHANT_ACCEPTED'];
const ON_THE_WAY: readonly OrderStatus[] = ['PICKED_UP', 'DELIVERING'];

/**
 * Questions that map to what the AI can really do for an order in this status (order status, cancellation,
 * item and not-received claims, refund status). Phrased in the UI language by the caller.
 */
export function orderQuestions(order: Pick<OrderSummary, 'status'>): OrderQuestion[] {
  const { status } = order;
  if (IN_PROGRESS.includes(status)) {
    const list: OrderQuestion[] = [{ key: 'q.where', kind: 'status' }];
    if (ON_THE_WAY.includes(status)) list.push({ key: 'q.late', kind: 'claim' });
    if (CANCELLABLE.includes(status)) list.push({ key: 'q.cancel', kind: 'cancel' });
    return list;
  }
  if (status === 'DELIVERED') {
    return [
      { key: 'q.notReceived', kind: 'claim' },
      { key: 'q.wrongItem', kind: 'claim' },
      { key: 'q.damaged', kind: 'claim' },
      { key: 'q.refundStatus', kind: 'refund' },
    ];
  }
  // CANCELLED: the money is what matters.
  return [{ key: 'q.refundStatus', kind: 'refund' }];
}

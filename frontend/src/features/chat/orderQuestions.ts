import { IN_PROGRESS_ORDER_STATUSES, type OrderStatus, type OrderSummary } from '../../lib/api/types';
import type { ChatMessageKey } from './i18n';

export interface OrderQuestion {
  key: Extract<ChatMessageKey, `q.${string}`>;
  /** What the question is about (used for the icon). */
  kind: 'status' | 'cancel' | 'claim' | 'refund';
}

/**
 * Before the order leaves the seller / restaurant a cancellation can still be allowed (free while unpaid or not yet
 * processed, or inside the processing grace period): the AI checks the policy and offers a human otherwise.
 */
const CANCELLABLE: readonly OrderStatus[] = ['AWAITING_PAYMENT', 'PAID', 'PROCESSING'];
/** Parcel shipped / driver on the way: a late order can be reported. */
const ON_THE_WAY: readonly OrderStatus[] = ['SHIPPED'];

/**
 * Questions that map to what the AI can really do for an order in this status (order status, cancellation,
 * item and not-received claims, refund status). Phrased in the UI language by the caller.
 */
export function orderQuestions(order: Pick<OrderSummary, 'status'>): OrderQuestion[] {
  const { status } = order;
  if (IN_PROGRESS_ORDER_STATUSES.includes(status)) {
    const list: OrderQuestion[] = [{ key: 'q.where', kind: 'status' }];
    if (ON_THE_WAY.includes(status)) list.push({ key: 'q.late', kind: 'claim' });
    if (CANCELLABLE.includes(status)) list.push({ key: 'q.cancel', kind: 'cancel' });
    return list;
  }
  if (status === 'DELIVERED') {
    // Complaint window still open.
    return [
      { key: 'q.notReceived', kind: 'claim' },
      { key: 'q.wrongItem', kind: 'claim' },
      { key: 'q.damaged', kind: 'claim' },
      { key: 'q.refundStatus', kind: 'refund' },
    ];
  }
  // COMPLETED (no new complaints) and CANCELLED: the money is what matters.
  return [{ key: 'q.refundStatus', kind: 'refund' }];
}

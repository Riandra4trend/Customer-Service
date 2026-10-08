/**
 * Pure rules of the customer order screens (unit tested): URL params, status tabs, which buttons an order card
 * offers, and the progress steps of the order detail (marketplace stepper vs. food live progress).
 */
import type {
  OrderListItem,
  OrderStatus,
  OrderTab,
  OrderTimelineEntry,
  Vertical,
  VerticalFilter,
} from '../../lib/api/types';
import { ORDER_TABS } from '../../lib/api/types';

export const VERTICAL_FILTERS: readonly VerticalFilter[] = ['all', 'MARKET', 'FOOD'];

export function parseTab(value: string | null | undefined): OrderTab {
  return (ORDER_TABS as readonly string[]).includes(value ?? '') ? (value as OrderTab) : 'all';
}

export function parseVerticalFilter(value: string | null | undefined): VerticalFilter {
  const upper = (value ?? '').toUpperCase();
  return upper === 'MARKET' || upper === 'FOOD' ? upper : 'all';
}

/** The status tab an order is listed under (the server's mapping: processing = PAID + PROCESSING). */
export function tabForStatus(status: OrderStatus): Exclude<OrderTab, 'all' | 'complaints'> {
  switch (status) {
    case 'AWAITING_PAYMENT':
      return 'unpaid';
    case 'PAID':
    case 'PROCESSING':
      return 'processing';
    case 'SHIPPED':
      return 'shipped';
    case 'DELIVERED':
      return 'delivered';
    case 'COMPLETED':
      return 'completed';
    case 'CANCELLED':
      return 'cancelled';
  }
}

/** i18n key suffix of a tab label: the FOOD view says "Diantar" where parcels are "Dikirim". */
export function tabLabelKey(tab: OrderTab, vertical: VerticalFilter): `tab.${OrderTab}` | 'tab.processing.food' | 'tab.shipped.food' {
  if (vertical === 'FOOD' && tab === 'shipped') return 'tab.shipped.food';
  if (vertical === 'FOOD' && tab === 'processing') return 'tab.processing.food';
  return `tab.${tab}`;
}

/** Orders still on their way (home strip, nav badge). */
export function isActiveOrder(order: Pick<OrderListItem, 'status'>): boolean {
  return order.status === 'AWAITING_PAYMENT' || order.status === 'PAID' || order.status === 'PROCESSING' || order.status === 'SHIPPED';
}

export function isFinal(status: OrderStatus): boolean {
  return status === 'COMPLETED' || status === 'CANCELLED';
}

/**
 * Buttons an order offers, most important first (cards show the first three):
 * - pay: VA order inside its deadline ("Bayar"); cancelUnpaid: POST /cancel directly (unpaid only)
 * - cancelHelp: a paid order the policy may still cancel: the AI checks the policy in the help chat
 * - track: in progress; confirm: DELIVERED ("Pesanan Diterima"); complain: inside a complaint window
 * - claims: the order has complaints; detail; askCs: "Tanya CS" (help chat about this order)
 */
export type OrderActionId = 'pay' | 'cancelUnpaid' | 'track' | 'cancelHelp' | 'confirm' | 'complain' | 'claims' | 'detail' | 'askCs';

export function orderActions(
  order: Pick<
    OrderListItem,
    'status' | 'can_pay' | 'can_cancel' | 'can_cancel_direct' | 'can_confirm' | 'can_complain' | 'can_report_not_received' | 'claim'
  >,
): OrderActionId[] {
  const out: OrderActionId[] = [];
  const complain = order.can_complain || order.can_report_not_received;
  switch (order.status) {
    case 'AWAITING_PAYMENT':
      if (order.can_pay) out.push('pay');
      if (order.can_cancel_direct) out.push('cancelUnpaid');
      else if (order.can_cancel) out.push('cancelHelp');
      out.push('detail');
      break;
    case 'PAID':
    case 'PROCESSING':
    case 'SHIPPED':
      out.push('track');
      if (order.can_cancel) out.push('cancelHelp');
      break;
    case 'DELIVERED':
      if (order.can_confirm) out.push('confirm');
      if (complain) out.push('complain');
      if (order.claim.has_claims) out.push('claims');
      if (!order.can_confirm) out.push('detail');
      break;
    case 'COMPLETED':
    case 'CANCELLED':
      if (order.claim.has_claims) out.push('claims');
      out.push('detail');
      break;
  }
  out.push('askCs');
  return out;
}

export type StepState = 'done' | 'current' | 'todo';

export interface ProgressStep {
  /** i18n key suffix: `step.<vertical>.<key>`. */
  key: string;
  state: StepState;
  /** When the step started (from the timeline), for done and current steps. */
  at: string | null;
}

/** Status -> index of the step being worked on (everything before it is done). */
const FOOD_LEVEL: Record<Exclude<OrderStatus, 'CANCELLED'>, number> = {
  AWAITING_PAYMENT: -1,
  PAID: 0,
  PROCESSING: 1,
  SHIPPED: 2,
  DELIVERED: 4,
  COMPLETED: 4,
};
const MARKET_LEVEL: Record<Exclude<OrderStatus, 'CANCELLED'>, number> = {
  AWAITING_PAYMENT: 0,
  PAID: 1,
  PROCESSING: 1,
  SHIPPED: 2,
  DELIVERED: 4,
  COMPLETED: 5,
};
const FOOD_STEPS: readonly { key: string; startedBy: readonly string[] }[] = [
  { key: 'confirm', startedBy: ['PAYMENT_CONFIRMED', 'ORDER_CREATED'] },
  { key: 'preparing', startedBy: ['RESTAURANT_ACCEPTED'] },
  { key: 'delivering', startedBy: ['PICKED_UP', 'OUT_FOR_DELIVERY'] },
  { key: 'arrived', startedBy: ['DELIVERED'] },
];
const MARKET_STEPS: readonly { key: string; startedBy: readonly string[] }[] = [
  { key: 'paid', startedBy: ['PAYMENT_CONFIRMED'] },
  { key: 'packed', startedBy: ['SELLER_PROCESSING'] },
  { key: 'shipped', startedBy: ['SHIPPED'] },
  { key: 'arrived', startedBy: ['DELIVERED'] },
  { key: 'completed', startedBy: ['COMPLETED'] },
];

function lastEventAt(timeline: readonly OrderTimelineEntry[], events: readonly string[]): string | null {
  for (let i = timeline.length - 1; i >= 0; i -= 1) {
    const entry = timeline[i];
    if (entry && events.includes(entry.event)) return entry.at;
  }
  return null;
}

/**
 * MARKET stepper (Shopee-like): Dibayar, Dikemas, Dikirim, Tiba, Selesai.
 * FOOD live progress (GoFood-like): Menunggu konfirmasi resto, Disiapkan, Diantar, Tiba.
 * A cancelled order has no progress (the page shows a cancelled notice instead): returns [].
 */
export function progressSteps(order: { status: OrderStatus; vertical: Vertical; timeline: readonly OrderTimelineEntry[] }): ProgressStep[] {
  const { status, timeline } = order;
  if (status === 'CANCELLED') return [];
  const food = order.vertical === 'FOOD';
  const level = (food ? FOOD_LEVEL : MARKET_LEVEL)[status];
  return (food ? FOOD_STEPS : MARKET_STEPS).map((d, i) => {
    const state: StepState = i < level ? 'done' : i === level ? 'current' : 'todo';
    return { key: d.key, state, at: state === 'todo' ? null : lastEventAt(timeline, d.startedBy) };
  });
}

/** Payment row tone: waiting = attention, paid = success, money back = brand, failed / expired = danger. */
export function paymentStatusTone(status: string): 'neutral' | 'brand' | 'success' | 'attention' | 'danger' {
  switch (status) {
    case 'PENDING':
      return 'attention';
    case 'CAPTURED':
      return 'success';
    case 'PARTIALLY_REFUNDED':
    case 'REFUNDED':
    case 'REVERSED':
      return 'brand';
    case 'EXPIRED':
    case 'FAILED':
      return 'danger';
    default:
      return 'neutral';
  }
}

import { describe, expect, it } from 'vitest';
import type { OrderListItem, OrderStatus, OrderTimelineEntry } from '../../lib/api/types';
import { ORDER_STATUSES } from '../../lib/api/types';
import { isActiveOrder, orderActions, parseTab, parseVerticalFilter, paymentStatusTone, progressSteps, tabForStatus, tabLabelKey } from './orderLogic';
import { itemTile } from './tileLook';

type ActionInput = Parameters<typeof orderActions>[0];

function order(status: OrderStatus, extra: Partial<OrderListItem> = {}): ActionInput {
  return {
    status,
    can_pay: false,
    can_cancel: false,
    can_cancel_direct: false,
    can_confirm: false,
    can_complain: false,
    can_report_not_received: false,
    claim: { has_claims: false, open: false, latest_status: null, refunded_amount: 0 },
    ...extra,
  };
}

describe('order tabs', () => {
  it('maps every status to the server tab (processing = PAID + PROCESSING)', () => {
    const map = Object.fromEntries(ORDER_STATUSES.map((s) => [s, tabForStatus(s)]));
    expect(map).toEqual({
      AWAITING_PAYMENT: 'unpaid',
      PAID: 'processing',
      PROCESSING: 'processing',
      SHIPPED: 'shipped',
      DELIVERED: 'delivered',
      COMPLETED: 'completed',
      CANCELLED: 'cancelled',
    });
  });

  it('uses food wording for the food view only', () => {
    expect(tabLabelKey('shipped', 'FOOD')).toBe('tab.shipped.food');
    expect(tabLabelKey('processing', 'FOOD')).toBe('tab.processing.food');
    expect(tabLabelKey('shipped', 'MARKET')).toBe('tab.shipped');
    expect(tabLabelKey('shipped', 'all')).toBe('tab.shipped');
    expect(tabLabelKey('complaints', 'FOOD')).toBe('tab.complaints');
  });

  it('parses URL params defensively', () => {
    expect(parseTab('delivered')).toBe('delivered');
    expect(parseTab('nope')).toBe('all');
    expect(parseTab(null)).toBe('all');
    expect(parseVerticalFilter('food')).toBe('FOOD');
    expect(parseVerticalFilter('MARKET')).toBe('MARKET');
    expect(parseVerticalFilter('x')).toBe('all');
  });

  it('counts unpaid, processing and shipped orders as active', () => {
    expect(ORDER_STATUSES.filter((s) => isActiveOrder({ status: s }))).toEqual(['AWAITING_PAYMENT', 'PAID', 'PROCESSING', 'SHIPPED']);
  });
});

describe('order card buttons', () => {
  it('unpaid VA: pay first, direct cancel', () => {
    expect(orderActions(order('AWAITING_PAYMENT', { can_pay: true, can_cancel: true, can_cancel_direct: true }))).toEqual(['pay', 'cancelUnpaid', 'detail', 'askCs']);
  });

  it('paid but cancellable: track, then cancel through the help chat', () => {
    expect(orderActions(order('PAID', { can_cancel: true }))).toEqual(['track', 'cancelHelp', 'askCs']);
    expect(orderActions(order('SHIPPED'))).toEqual(['track', 'askCs']);
  });

  it('delivered: confirm receipt and complain while the window is open', () => {
    expect(orderActions(order('DELIVERED', { can_confirm: true, can_complain: true }))).toEqual(['confirm', 'complain', 'askCs']);
    expect(orderActions(order('DELIVERED', { can_confirm: true, can_report_not_received: true }))).toEqual(['confirm', 'complain', 'askCs']);
    expect(
      orderActions(order('DELIVERED', { claim: { has_claims: true, open: true, latest_status: 'IN_REVIEW', refunded_amount: 0 } })),
    ).toEqual(['claims', 'detail', 'askCs']);
  });

  it('finished orders: complaint link when there is one, details, help', () => {
    expect(orderActions(order('COMPLETED', { claim: { has_claims: true, open: false, latest_status: 'REFUNDED', refunded_amount: 55000 } }))).toEqual([
      'claims',
      'detail',
      'askCs',
    ]);
    expect(orderActions(order('CANCELLED'))).toEqual(['detail', 'askCs']);
  });
});

describe('progress steps', () => {
  const timeline: OrderTimelineEntry[] = [
    { at: '2026-10-08T16:57:08+00:00', event: 'ORDER_CREATED', description: '' },
    { at: '2026-10-08T16:57:14+00:00', event: 'PAYMENT_CONFIRMED', description: '' },
    { at: '2026-10-08T16:58:08+00:00', event: 'RESTAURANT_ACCEPTED', description: '' },
    { at: '2026-10-08T17:08:08+00:00', event: 'PICKED_UP', description: '' },
  ];

  it('food: the driver step is current while SHIPPED, with start times', () => {
    const steps = progressSteps({ status: 'SHIPPED', vertical: 'FOOD', timeline });
    expect(steps.map((s) => [s.key, s.state])).toEqual([
      ['confirm', 'done'],
      ['preparing', 'done'],
      ['delivering', 'current'],
      ['arrived', 'todo'],
    ]);
    expect(steps[1]?.at).toBe('2026-10-08T16:58:08+00:00');
    expect(steps[3]?.at).toBeNull();
  });

  it('market: awaiting payment is the current first step; delivered waits for completion', () => {
    expect(progressSteps({ status: 'AWAITING_PAYMENT', vertical: 'MARKET', timeline: [] }).map((s) => s.state)).toEqual(['current', 'todo', 'todo', 'todo', 'todo']);
    expect(progressSteps({ status: 'DELIVERED', vertical: 'MARKET', timeline: [] }).map((s) => s.state)).toEqual(['done', 'done', 'done', 'done', 'current']);
    expect(progressSteps({ status: 'COMPLETED', vertical: 'MARKET', timeline: [] }).every((s) => s.state === 'done')).toBe(true);
  });

  it('a cancelled order has no progress', () => {
    expect(progressSteps({ status: 'CANCELLED', vertical: 'FOOD', timeline })).toEqual([]);
  });
});

describe('item tiles and payment tones', () => {
  it('is deterministic and finds the dish in generic food sections', () => {
    expect(itemTile('fashion', 'Kaos')).toEqual(itemTile('fashion', 'Kemeja'));
    expect(itemTile('rekomendasi', 'Ayam Geprek Original', 'FOOD').emoji).toBe('🍗');
    expect(itemTile('rekomendasi', 'Es Teh Manis', 'FOOD').emoji).toBe('🍵');
    expect(itemTile('unknown', 'Barang', 'MARKET').emoji).toBe('📦');
    expect(itemTile('unknown', 'Hidangan', 'FOOD').emoji).toBe('🍽️');
  });

  it('names a marketplace product before its broad category', () => {
    expect(itemTile('fashion', 'Topi Baseball', 'MARKET').emoji).toBe('🧢');
    expect(itemTile('olahraga', 'Kaus Kaki Sport isi 3', 'MARKET').emoji).toBe('🧦');
    expect(itemTile('fashion', 'Kaos Polos Premium', 'MARKET').emoji).toBe('👕');
    expect(itemTile('fashion', 'Kemeja Flanel Kotak').emoji).toBe('👕');
    expect(itemTile('rumah', 'Rak Sepatu Susun 4', 'MARKET').emoji).toBe('🗄️');
    expect(itemTile('ibu_bayi', 'Popok Bayi Celana L isi 30', 'MARKET').emoji).toBe('🧷');
    expect(itemTile('komputer', 'Sleeve Laptop 14 inci', 'MARKET').emoji).toBe('💼');
    expect(itemTile('makanan', 'Biji Kopi Arabika Gayo 250g', 'MARKET').emoji).toBe('☕');
    // no keyword: the category decides; dishes keep their dish category
    expect(itemTile('buku', 'Novel Senja di Pelabuhan', 'MARKET').emoji).toBe('📚');
    expect(itemTile('minuman', 'Es Jeruk', 'FOOD').emoji).toBe('🥤');
    expect(itemTile('fashion', 'Topi Baseball').tone).toBe(itemTile('fashion', 'Kaos Polos Premium').tone);
  });

  it('marks waiting payments as needing attention', () => {
    expect(paymentStatusTone('PENDING')).toBe('attention');
    expect(paymentStatusTone('CAPTURED')).toBe('success');
    expect(paymentStatusTone('EXPIRED')).toBe('danger');
  });
});

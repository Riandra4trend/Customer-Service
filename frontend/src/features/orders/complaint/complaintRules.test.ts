import { describe, expect, it } from 'vitest';
import type { OrderDetail } from '../../../lib/api/types';
import {
  estimateRefund,
  normalizeSelection,
  photoRequired,
  reasonDeadline,
  reasonOptions,
  refundMethodFor,
  reviewPath,
  validateStep,
  wizardSteps,
} from './complaintRules';

const DELIVERED_AT = '2026-10-06T16:11:08+00:00';
const T0 = Date.parse(DELIVERED_AT);
const HOUR = 3_600_000;

type WizardOrder = Parameters<typeof reasonOptions>[0];

/** ORD-10008-like marketplace order: 2 mice (one claimable twice), a cable, a mousepad. */
function market(extra: Partial<OrderDetail> = {}): WizardOrder {
  return {
    status: 'DELIVERED',
    vertical: 'MARKET',
    total: 324000,
    delivered_at: DELIVERED_AT,
    can_complain: true,
    complaint_deadline: '2026-10-13T16:11:08+00:00',
    can_report_not_received: true,
    not_received_deadline: '2026-10-09T16:11:08+00:00',
    payment_method: 'EWALLET',
    refunded_amount: 0,
    claim: { has_claims: false, open: false, latest_status: null, refunded_amount: 0 },
    policy: {
      version: '3.1',
      complaint_window_days: 7,
      not_received_window_days: 3,
      photo_required_above: 50000,
      auto_approve_limit: 150000,
      claim_window_hours: { WRONG_ITEM: 168, MISSING_ITEM: 168, DAMAGED_ITEM: 168, NOT_AS_DESCRIBED: 168, NOT_RECEIVED: 72 },
    },
    items: [
      { item_id: 'mouse', name: 'Mouse', variant: 'Hitam', sku: null, category: 'komputer', quantity: 2, unit_price: 119000, amount: 238000, claimed_quantity: 0, claimable_quantity: 2 },
      { item_id: 'cable', name: 'Kabel', variant: null, sku: null, category: 'aksesoris_hp', quantity: 1, unit_price: 39000, amount: 39000, claimed_quantity: 0, claimable_quantity: 1 },
      { item_id: 'pad', name: 'Mousepad', variant: null, sku: null, category: 'komputer', quantity: 1, unit_price: 65000, amount: 65000, claimed_quantity: 1, claimable_quantity: 0 },
    ],
    ...extra,
  };
}

/** Food rules: 24 h windows, quality 12 h, photo above Rp30.000, AI up to Rp75.000. */
function food(extra: Partial<OrderDetail> = {}): WizardOrder {
  return market({
    vertical: 'FOOD',
    total: 78500,
    payment_method: 'COD',
    policy: {
      version: '2.0',
      complaint_window_days: 1,
      not_received_window_days: 1,
      photo_required_above: 30000,
      auto_approve_limit: 75000,
      claim_window_hours: { WRONG_ITEM: 24, MISSING_ITEM: 24, DAMAGED_ITEM: 24, NOT_AS_DESCRIBED: 12, NOT_RECEIVED: 24 },
    },
    items: [
      { item_id: 'rendang', name: 'Nasi Rendang', variant: null, sku: null, category: 'nasi', quantity: 1, unit_price: 32000, amount: 32000, claimed_quantity: 0, claimable_quantity: 1 },
      { item_id: 'teh', name: 'Es Teh', variant: null, sku: null, category: 'minuman', quantity: 2, unit_price: 6000, amount: 12000, claimed_quantity: 0, claimable_quantity: 2 },
    ],
    ...extra,
  });
}

describe('reasons and windows', () => {
  it('counts each reason window from delivered_at', () => {
    expect(reasonDeadline(market(), 'DAMAGED_ITEM')?.getTime()).toBe(T0 + 168 * HOUR);
    expect(reasonDeadline(market(), 'NOT_RECEIVED')?.getTime()).toBe(T0 + 72 * HOUR);
    expect(reasonDeadline(food(), 'NOT_AS_DESCRIBED')?.getTime()).toBe(T0 + 12 * HOUR);
  });

  it('food quality closes after 12 h while the 24 h reasons stay open', () => {
    const options = reasonOptions(food(), T0 + 13 * HOUR);
    const byReason = Object.fromEntries(options.map((o) => [o.reason, o.blockedBy]));
    expect(byReason).toEqual({ WRONG_ITEM: null, MISSING_ITEM: null, DAMAGED_ITEM: null, NOT_AS_DESCRIBED: 'window_closed', NOT_RECEIVED: null });
  });

  it('offers NOT_RECEIVED only when the server allows it and blocks everything before delivery', () => {
    expect(reasonOptions(market({ can_report_not_received: false }), T0).find((o) => o.reason === 'NOT_RECEIVED')?.blockedBy).toBe('not_allowed');
    expect(reasonOptions(market({ status: 'SHIPPED', delivered_at: null }), T0).every((o) => o.blockedBy === 'not_delivered')).toBe(true);
    expect(reasonOptions(market({ can_complain: false }), T0).find((o) => o.reason === 'WRONG_ITEM')?.blockedBy).toBe('not_allowed');
  });
});

describe('selection and estimated refund', () => {
  it('keeps quantities inside 1..claimable and drops fully claimed lines', () => {
    expect(normalizeSelection(market(), { mouse: 5, cable: 1, pad: 1, ghost: 2 })).toEqual({ mouse: 2, cable: 1 });
  });

  it('sums unit price x quantity, capped by what is left to refund', () => {
    expect(estimateRefund(market(), 'DAMAGED_ITEM', { mouse: 1 })).toBe(119000);
    expect(estimateRefund(market(), 'WRONG_ITEM', { mouse: 2, cable: 1 })).toBe(277000);
    expect(estimateRefund(market({ refunded_amount: 300000 }), 'WRONG_ITEM', { mouse: 2 })).toBe(24000);
  });

  it('NOT_RECEIVED refunds the order total minus earlier refunds', () => {
    expect(estimateRefund(market(), 'NOT_RECEIVED', {})).toBe(324000);
    expect(estimateRefund(market({ claim: { has_claims: true, open: false, latest_status: 'REFUNDED', refunded_amount: 35000 } }), 'NOT_RECEIVED', {})).toBe(289000);
  });
});

describe('photo rule, review path, refund method', () => {
  it('needs a photo above the vertical threshold, never for NOT_RECEIVED', () => {
    expect(photoRequired(market(), 'MISSING_ITEM', 35000)).toBe(false);
    expect(photoRequired(market(), 'DAMAGED_ITEM', 50000)).toBe(false);
    expect(photoRequired(market(), 'DAMAGED_ITEM', 50001)).toBe(true);
    expect(photoRequired(food(), 'DAMAGED_ITEM', 32000)).toBe(true);
    expect(photoRequired(market(), 'NOT_RECEIVED', 324000)).toBe(false);
  });

  it('the AI refunds up to its limit; above it the CS team reviews', () => {
    expect(reviewPath(market(), 150000)).toBe('instant');
    expect(reviewPath(market(), 150001)).toBe('review');
    expect(reviewPath(food(), 78500)).toBe('review');
  });

  it('cash orders are refunded to the account balance', () => {
    expect(refundMethodFor(food())).toBe('WALLET_CREDIT');
    expect(refundMethodFor(market())).toBe('ORIGINAL_PAYMENT');
  });
});

describe('wizard steps', () => {
  it('skips the item step for NOT_RECEIVED', () => {
    expect(wizardSteps('NOT_RECEIVED')).toEqual(['reason', 'evidence', 'review']);
    expect(wizardSteps('DAMAGED_ITEM')).toEqual(['reason', 'items', 'evidence', 'review']);
    expect(wizardSteps(null)).toEqual(['reason', 'items', 'evidence', 'review']);
  });

  it('blocks leaving a step until its input is valid', () => {
    const base = { order: market(), selection: {}, photos: 0, note: '' };
    expect(validateStep('reason', { ...base, reason: null })).toEqual({ ok: false, error: 'reason' });
    expect(validateStep('items', { ...base, reason: 'DAMAGED_ITEM' })).toEqual({ ok: false, error: 'items' });
    expect(validateStep('evidence', { ...base, reason: 'DAMAGED_ITEM', selection: { mouse: 1 } })).toEqual({ ok: false, error: 'photo' });
    expect(validateStep('evidence', { ...base, reason: 'DAMAGED_ITEM', selection: { mouse: 1 }, photos: 1 })).toEqual({ ok: true, error: null });
    expect(validateStep('evidence', { ...base, reason: 'MISSING_ITEM', selection: { cable: 1 } })).toEqual({ ok: true, error: null });
    expect(validateStep('evidence', { ...base, reason: 'NOT_RECEIVED' })).toEqual({ ok: true, error: null });
    expect(validateStep('evidence', { ...base, reason: 'MISSING_ITEM', selection: { cable: 1 }, note: 'x'.repeat(501) })).toEqual({ ok: false, error: 'note' });
  });
});

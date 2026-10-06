import { describe, expect, it } from 'vitest';
import {
  activeRuleSet,
  changedRules,
  DEFAULT_RULES,
  effectiveRules,
  hasIncompleteClaimWindows,
  overridesFrom,
  ruleKind,
  validateOverrides,
} from './policyRules';
import type { PolicyRuleSet } from './types';

function set(patch: Partial<PolicyRuleSet>): PolicyRuleSet {
  return {
    id: 'prs_1',
    policy_key: 'refund',
    version_label: '3.1',
    status: 'ACTIVE',
    rules: {},
    linked_document_slug: 'refund-policy',
    created_by: 'seed',
    approved_by: 'seed',
    effective_from: '2026-08-01T00:00:00+00:00',
    created_at: '2026-08-01T00:00:00+00:00',
    ...patch,
  };
}

describe('policy rule defaults (marketplace rules)', () => {
  it('match the refund, cancellation and payment rules of the platform', () => {
    expect(DEFAULT_RULES.refund.claim_window_hours).toEqual({
      WRONG_ITEM: 168,
      MISSING_ITEM: 168,
      DAMAGED_ITEM: 168,
      NOT_AS_DESCRIBED: 168,
      NOT_RECEIVED: 72,
    });
    expect(DEFAULT_RULES.refund).toMatchObject({
      auto_approve_max_amount: 150_000,
      photo_required_above: 50_000,
      high_value_order_threshold: 2_000_000,
      max_claims_per_order: 3,
      late_shipment_hours: 48,
    });
    expect(DEFAULT_RULES.cancellation).toEqual({
      free_cancel_statuses: ['AWAITING_PAYMENT', 'PAID'],
      processing_grace_minutes: 60,
      non_cancellable_statuses: ['SHIPPED', 'DELIVERED', 'COMPLETED'],
    });
    expect(ruleKind('refund', 'late_shipment_hours')).toBe('hours');
    expect(ruleKind('cancellation', 'processing_grace_minutes')).toBe('minutes');
    expect(ruleKind('refund', 'severe_late_minutes')).toBeNull();
  });
});

describe('overrides', () => {
  it('sends only what differs from the defaults and lists it', () => {
    const effective = effectiveRules('refund', { photo_required_above: 75_000 });
    expect(effective.photo_required_above).toBe(75_000);
    expect(overridesFrom('refund', effective)).toEqual({ photo_required_above: 75_000 });
    expect(changedRules('refund', { photo_required_above: 75_000, max_claims_per_order: 3 })).toEqual(['photo_required_above']);
  });

  it('validates like the server, plus the nested checks', () => {
    expect(validateOverrides('cancellation', { free_cancel_statuses: ['AWAITING_PAYMENT', 'PAID', 'PROCESSING'] })).toEqual([]);
    // Food-delivery statuses are gone.
    expect(validateOverrides('cancellation', { free_cancel_statuses: ['PAYMENT_CONFIRMED'] })).toEqual([
      { kind: 'statusList', rule: 'free_cancel_statuses' },
    ]);
    expect(validateOverrides('refund', { merchant_accepted_grace_minutes: 5 })).toEqual([
      { kind: 'unknownKey', rule: 'merchant_accepted_grace_minutes' },
    ]);
    // Claim windows need every reason, NOT_AS_DESCRIBED included.
    expect(
      validateOverrides('refund', { claim_window_hours: { WRONG_ITEM: 72, MISSING_ITEM: 72, DAMAGED_ITEM: 72, QUALITY_ISSUE: 72, NOT_RECEIVED: 48 } }),
    ).toEqual([{ kind: 'claimWindows', rule: 'claim_window_hours' }]);
    expect(validateOverrides('refund', { not_received_include_fees: 'yes' })).toEqual([{ kind: 'boolean', rule: 'not_received_include_fees' }]);
    expect(validateOverrides('payment', { duplicate_window_minutes: 1.5 })).toEqual([{ kind: 'wholeNumber', rule: 'duplicate_window_minutes' }]);
  });

  it('flags a stored claim-window map that misses a reason', () => {
    expect(hasIncompleteClaimWindows(set({ rules: { claim_window_hours: { WRONG_ITEM: 72 } } }))).toBe(true);
    expect(hasIncompleteClaimWindows(set({ rules: { claim_window_hours: DEFAULT_RULES.refund.claim_window_hours } }))).toBe(false);
    expect(hasIncompleteClaimWindows(set({ rules: {} }))).toBe(false);
  });
});

describe('activeRuleSet', () => {
  const now = Date.parse('2026-10-06T10:00:00Z');

  it('picks the newest ACTIVE set in force, else the defaults (null)', () => {
    const old = set({ id: 'a', version_label: '3.0', status: 'INACTIVE' });
    const current = set({ id: 'b', version_label: '3.1' });
    const draft = set({ id: 'c', version_label: '3.2', status: 'DRAFT' });
    expect(activeRuleSet([old, current, draft], 'refund', now)?.version_label).toBe('3.1');
    expect(activeRuleSet([old, draft], 'refund', now)).toBeNull();
    expect(activeRuleSet([current], 'payment', now)).toBeNull();
  });

  it('counts a set activated a moment ago by the server even when the page clock is behind', () => {
    const justActivated = set({ id: 'd', version_label: '3.3', effective_from: '2026-10-06T10:00:40Z' });
    expect(activeRuleSet([justActivated], 'refund', now)?.version_label).toBe('3.3');
    const farFuture = set({ id: 'e', version_label: '4.0', effective_from: '2026-10-07T10:00:00Z' });
    expect(activeRuleSet([farFuture], 'refund', now)).toBeNull();
  });
});

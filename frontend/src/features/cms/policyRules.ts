/**
 * Policy rule sets (contract/cms.md 4.9 and 6 Q1/Q2): the built-in defaults (not exposed by any endpoint),
 * effective rules, overrides diff and client-side validation mirroring POST /api/cms/policies.
 * The defaults mirror app/domain/policy.py DEFAULT_RULES (marketplace rules, spec section 2).
 */
import { timeOf } from './lifecycle';
import {
  POLICY_ORDER_STATUSES,
  REFUND_REASONS,
  type PolicyKey,
  type PolicyRuleSet,
  type PolicyRulesByKey,
} from './types';

export const DEFAULT_RULES: PolicyRulesByKey = {
  refund: {
    // Item complaints 7 days after delivery; "package marked delivered but not received" 3 days.
    claim_window_hours: { WRONG_ITEM: 168, MISSING_ITEM: 168, DAMAGED_ITEM: 168, NOT_AS_DESCRIBED: 168, NOT_RECEIVED: 72 },
    auto_approve_max_amount: 150_000,
    photo_required_above: 50_000,
    high_value_order_threshold: 2_000_000,
    max_claims_per_order: 3,
    not_received_include_fees: true,
    late_shipment_hours: 48,
  },
  cancellation: {
    free_cancel_statuses: ['AWAITING_PAYMENT', 'PAID'],
    processing_grace_minutes: 60,
    non_cancellable_statuses: ['SHIPPED', 'DELIVERED', 'COMPLETED'],
  },
  payment: { duplicate_window_minutes: 15, duplicate_auto_reverse_max: 2_000_000 },
};

/** Server cap on what the AI may refund on its own (config ai_auto_refund_limit), whatever the rule set says. */
export const AI_AUTO_REFUND_LIMIT = 150_000;

/** How each rule is edited and shown. */
export type RuleKind = 'money' | 'minutes' | 'hours' | 'count' | 'bool' | 'statuses' | 'claimWindows';

export const RULE_KINDS: { [K in PolicyKey]: Record<keyof PolicyRulesByKey[K], RuleKind> } = {
  refund: {
    claim_window_hours: 'claimWindows',
    auto_approve_max_amount: 'money',
    photo_required_above: 'money',
    high_value_order_threshold: 'money',
    max_claims_per_order: 'count',
    not_received_include_fees: 'bool',
    late_shipment_hours: 'hours',
  },
  cancellation: {
    free_cancel_statuses: 'statuses',
    processing_grace_minutes: 'minutes',
    non_cancellable_statuses: 'statuses',
  },
  payment: { duplicate_window_minutes: 'minutes', duplicate_auto_reverse_max: 'money' },
};

export function ruleKeys(key: PolicyKey): string[] {
  return Object.keys(DEFAULT_RULES[key]);
}

export function ruleKind(key: PolicyKey, rule: string): RuleKind | null {
  return (RULE_KINDS[key] as Record<string, RuleKind>)[rule] ?? null;
}

export function defaultsOf(key: PolicyKey): Record<string, unknown> {
  return DEFAULT_RULES[key] as unknown as Record<string, unknown>;
}

/** Shallow merge, exactly like app/domain/policy.py load_rules. */
export function effectiveRules(key: PolicyKey, overrides: Record<string, unknown>): Record<string, unknown> {
  return { ...defaultsOf(key), ...overrides };
}

export function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return a === b;
}

/** The overrides to send: only rules that differ from the defaults (claim windows always sent as a full map). */
export function overridesFrom(key: PolicyKey, effective: Record<string, unknown>): Record<string, unknown> {
  const defaults = defaultsOf(key);
  const out: Record<string, unknown> = {};
  for (const rule of Object.keys(defaults)) {
    if (!(rule in effective)) continue;
    if (!sameValue(effective[rule], defaults[rule])) out[rule] = effective[rule];
  }
  return out;
}

/** Rules that differ from the defaults, for the "what this set changes" list. */
export function changedRules(key: PolicyKey, overrides: Record<string, unknown>): string[] {
  const defaults = defaultsOf(key);
  return Object.keys(overrides).filter((rule) => !sameValue(overrides[rule], defaults[rule]));
}

/** A stored claim_window_hours override that lacks a reason leaves complaints with that reason without a window. */
export function hasIncompleteClaimWindows(set: Pick<PolicyRuleSet, 'policy_key' | 'rules'>): boolean {
  if (set.policy_key !== 'refund') return false;
  const map = set.rules.claim_window_hours;
  if (map === undefined) return false;
  if (!map || typeof map !== 'object' || Array.isArray(map)) return true;
  return REFUND_REASONS.some((r) => typeof (map as Record<string, unknown>)[r] !== 'number');
}

export type RuleError =
  | { kind: 'notObject' }
  | { kind: 'unknownKey'; rule: string }
  | { kind: 'wholeNumber'; rule: string }
  | { kind: 'boolean'; rule: string }
  | { kind: 'statusList'; rule: string }
  | { kind: 'claimWindows'; rule: string };

function isWholeNumber(v: unknown): boolean {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

/** Validates an overrides object the way the server does, plus the nested checks it skips. */
export function validateOverrides(key: PolicyKey, rules: unknown): RuleError[] {
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) return [{ kind: 'notObject' }];
  const errors: RuleError[] = [];
  for (const [rule, value] of Object.entries(rules as Record<string, unknown>)) {
    const kind = ruleKind(key, rule);
    if (!kind) {
      errors.push({ kind: 'unknownKey', rule });
      continue;
    }
    if (kind === 'bool') {
      if (typeof value !== 'boolean') errors.push({ kind: 'boolean', rule });
    } else if (kind === 'statuses') {
      if (!Array.isArray(value) || !value.every((s) => (POLICY_ORDER_STATUSES as readonly unknown[]).includes(s))) {
        errors.push({ kind: 'statusList', rule });
      }
    } else if (kind === 'claimWindows') {
      const ok =
        !!value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.keys(value).length === REFUND_REASONS.length &&
        REFUND_REASONS.every((r) => isWholeNumber((value as Record<string, unknown>)[r]));
      if (!ok) errors.push({ kind: 'claimWindows', rule });
    } else if (!isWholeNumber(value)) {
      errors.push({ kind: 'wholeNumber', rule });
    }
  }
  return errors;
}

/**
 * Activation stamps effective_from with the server's clock, and a page clock ticks once a minute (and may run a
 * little behind the server): a set activated a moment ago must already count as in force.
 */
const CLOCK_TOLERANCE_MS = 5 * 60_000;

/** The ACTIVE set in force for a key (effective_from <= now), or null = built-in defaults. */
export function activeRuleSet(policies: readonly PolicyRuleSet[], key: PolicyKey, now: number): PolicyRuleSet | null {
  return (
    policies
      .filter((p) => p.policy_key === key && p.status === 'ACTIVE' && (timeOf(p.effective_from) ?? 0) <= now + CLOCK_TOLERANCE_MS)
      .sort((a, b) => (timeOf(b.effective_from) ?? 0) - (timeOf(a.effective_from) ?? 0))[0] ?? null
  );
}

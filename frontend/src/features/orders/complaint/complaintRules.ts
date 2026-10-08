/**
 * Complaint wizard rules (pure, unit tested). They mirror the refund policy the server applies (backend
 * app/domain/policy.py `decide_refund`) so the customer sees the same outcome before submitting:
 * - item reasons (WRONG_ITEM, MISSING_ITEM, DAMAGED_ITEM, NOT_AS_DESCRIBED) need a DELIVERED order inside the
 *   reason's window (`policy.claim_window_hours[reason]` from delivered_at; food quality is 12 h) and claimable
 *   lines; NOT_RECEIVED covers the whole order inside its own window (`can_report_not_received`).
 * - amount: items = sum of unit price x claimed quantity (capped at what is left to refund); NOT_RECEIVED = the
 *   order total minus what was refunded already.
 * - a photo is required when an ITEM claim is above `policy.photo_required_above`.
 * - up to `policy.auto_approve_limit` the AI can refund right away; above that the CS team reviews it.
 */
import type { OrderDetail, RefundMethod, RefundReason } from '../../../lib/api/types';
import { parseApiDate } from '../../../lib/format';

export const ITEM_REASONS: readonly RefundReason[] = ['WRONG_ITEM', 'MISSING_ITEM', 'DAMAGED_ITEM', 'NOT_AS_DESCRIBED'];
export const WIZARD_REASONS: readonly RefundReason[] = [...ITEM_REASONS, 'NOT_RECEIVED'];
export const NOTE_MAX = 500;
export const MAX_PHOTOS = 4;
export const MAX_CLAIM_LINES = 10;

type WizardOrder = Pick<
  OrderDetail,
  | 'status'
  | 'vertical'
  | 'total'
  | 'delivered_at'
  | 'can_complain'
  | 'complaint_deadline'
  | 'can_report_not_received'
  | 'not_received_deadline'
  | 'items'
  | 'policy'
  | 'payment_method'
  | 'refunded_amount'
  | 'claim'
>;

/** claimed quantity per order line (item_id -> quantity >= 1). */
export type ClaimSelection = Readonly<Record<string, number>>;

export type ReasonBlock = 'not_delivered' | 'window_closed' | 'nothing_claimable' | 'not_allowed';

export interface ReasonOption {
  reason: RefundReason;
  available: boolean;
  /** Last moment to file this reason (null when unknown). */
  deadline: Date | null;
  blockedBy: ReasonBlock | null;
}

/** Window end of one reason: delivered_at + claim_window_hours[reason] (falls back to the day windows). */
export function reasonDeadline(order: WizardOrder, reason: RefundReason): Date | null {
  if (!order.delivered_at) return null;
  const hours =
    order.policy.claim_window_hours?.[reason] ??
    (reason === 'NOT_RECEIVED' ? order.policy.not_received_window_days : order.policy.complaint_window_days) * 24;
  return new Date(parseApiDate(order.delivered_at).getTime() + hours * 3_600_000);
}

export function claimableLines(order: WizardOrder) {
  return order.items.filter((i) => i.claimable_quantity > 0);
}

/** Every reason with whether it can be filed now, and why not. */
export function reasonOptions(order: WizardOrder, now: number): ReasonOption[] {
  return WIZARD_REASONS.map((reason) => {
    const deadline = reasonDeadline(order, reason);
    let blockedBy: ReasonBlock | null = null;
    if (order.status !== 'DELIVERED') blockedBy = 'not_delivered';
    else if (deadline && deadline.getTime() < now) blockedBy = 'window_closed';
    else if (reason === 'NOT_RECEIVED') blockedBy = order.can_report_not_received ? null : 'not_allowed';
    else if (!order.can_complain) blockedBy = 'not_allowed';
    else if (claimableLines(order).length === 0) blockedBy = 'nothing_claimable';
    return { reason, available: blockedBy === null, deadline, blockedBy };
  });
}

/** Keeps only real, claimable lines with a quantity inside 1..claimable. */
export function normalizeSelection(order: WizardOrder, selection: ClaimSelection): ClaimSelection {
  const out: Record<string, number> = {};
  for (const item of order.items) {
    const qty = selection[item.item_id];
    if (!qty || item.claimable_quantity <= 0) continue;
    out[item.item_id] = Math.max(1, Math.min(item.claimable_quantity, Math.floor(qty)));
  }
  return out;
}

function alreadyRefunded(order: WizardOrder): number {
  return Math.max(order.refunded_amount ?? 0, order.claim.refunded_amount ?? 0);
}

/** Estimated refund of the claim (what `decide_refund` would offer). */
export function estimateRefund(order: WizardOrder, reason: RefundReason, selection: ClaimSelection): number {
  const left = Math.max(0, order.total - alreadyRefunded(order));
  if (reason === 'NOT_RECEIVED') return left;
  const chosen = normalizeSelection(order, selection);
  const goods = order.items.reduce((sum, item) => sum + item.unit_price * (chosen[item.item_id] ?? 0), 0);
  return Math.min(goods, left);
}

export function photoRequired(order: WizardOrder, reason: RefundReason, amount: number): boolean {
  return reason !== 'NOT_RECEIVED' && amount > order.policy.photo_required_above;
}

/** 'instant' = the AI can refund it right away; 'review' = the CS team decides (above the AI limit). */
export function reviewPath(order: WizardOrder, amount: number): 'instant' | 'review' {
  return amount <= order.policy.auto_approve_limit ? 'instant' : 'review';
}

/** Refunds go back to the original payment method; cash (COD) orders get account balance. */
export function refundMethodFor(order: Pick<WizardOrder, 'payment_method'>): RefundMethod {
  return order.payment_method === 'COD' ? 'WALLET_CREDIT' : 'ORIGINAL_PAYMENT';
}

export type WizardStep = 'reason' | 'items' | 'evidence' | 'review';

/** NOT_RECEIVED skips the item step (the whole order is claimed). */
export function wizardSteps(reason: RefundReason | null): WizardStep[] {
  return reason === 'NOT_RECEIVED' ? ['reason', 'evidence', 'review'] : ['reason', 'items', 'evidence', 'review'];
}

export interface WizardValidation {
  /** The current step can be left forward. */
  ok: boolean;
  error: 'reason' | 'items' | 'photo' | 'note' | null;
}

export function validateStep(
  step: WizardStep,
  input: { order: WizardOrder; reason: RefundReason | null; selection: ClaimSelection; photos: number; note: string },
): WizardValidation {
  const { order, reason, selection, photos, note } = input;
  if (!reason) return { ok: false, error: 'reason' };
  if (step === 'reason') return { ok: true, error: null };
  const lines = Object.keys(normalizeSelection(order, selection)).length;
  if (reason !== 'NOT_RECEIVED' && (lines === 0 || lines > MAX_CLAIM_LINES)) return { ok: false, error: 'items' };
  if (step === 'items') return { ok: true, error: null };
  if (note.length > NOTE_MAX) return { ok: false, error: 'note' };
  if (photoRequired(order, reason, estimateRefund(order, reason, selection)) && photos === 0) return { ok: false, error: 'photo' };
  return { ok: true, error: null };
}

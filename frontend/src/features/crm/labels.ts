import { useMemo } from 'react';
import { humanizeCode, isFoodVertical, useLabels, useT } from '../../lib/i18n';
import { crmMessages, type CrmMessageKey } from './i18n';

function isKey(key: string): key is CrmMessageKey {
  return Object.prototype.hasOwnProperty.call(crmMessages.id, key);
}

export interface CrmLabels {
  intent: (code: string | null | undefined) => string;
  sentiment: (code: string) => string;
  /** Refund / complaint reason in the vertical's wording (FOOD WRONG_ITEM = "Salah menu"). */
  refundReason: (code: string, vertical?: string | null) => string;
  escalationReason: (code: string) => string;
  resolution: (code: string) => string;
  decision: (code: string) => string;
  /** Why a refund needs a human: high_value_order, above_ai_limit, late_shipment, severe_late. */
  reviewReason: (code: string) => string;
  /** Cancellation decision code; FOOD wording for restaurant states ("Restoran sedang memasak"). */
  cancellation: (code: string, vertical?: string | null) => string;
  pendingAction: (code: string) => string;
  accountStatus: (code: string) => string;
  tier: (code: string) => string;
  paymentStatus: (code: string) => string;
  paymentMethod: (code: string, vertical?: string | null) => string;
  tool: (name: string) => string;
  toolStatus: (status: string) => string;
  actor: (type: string) => string;
  /** Who wrote an order timeline event: seller = Penjual / Restoran, courier = Kurir / Driver. */
  orderActor: (actor: string, vertical?: string | null) => string;
  auditResult: (result: string) => string;
  requester: (type: string) => string;
  riskLevel: (level: string) => string;
  language: (lang: string) => string;
}

/**
 * Localized labels for CRM codes. Open unions (free-text escalation reasons, unknown queues or statuses) fall
 * back to a humanized code instead of showing a raw key. Shared commerce codes (order/payment statuses, refund
 * reasons, payment methods) come from the app-wide `useLabels()` so the CRM and the customer app agree.
 */
export function useCrmLabels(): CrmLabels {
  const t = useT(crmMessages);
  const common = useLabels();
  return useMemo<CrmLabels>(() => {
    const pick = (prefix: string, code: string | null | undefined, fallback?: string) => {
      if (!code) return fallback ?? '';
      const key = `${prefix}.${code}`;
      return isKey(key) ? t(key) : humanizeCode(code);
    };
    /** `prefix.FOOD.code` for FOOD when it exists, else `prefix.code`, else humanized. */
    const pickVertical = (prefix: string, code: string, vertical?: string | null) => {
      if (isFoodVertical(vertical)) {
        const food = `${prefix}.FOOD.${code}`;
        if (isKey(food)) return t(food);
      }
      return pick(prefix, code);
    };
    return {
      intent: (code) => pick('intent', code),
      sentiment: (code) => pick('sentiment', code),
      refundReason: (code, vertical) => common.refundReason(code, vertical),
      escalationReason: (code) => pick('escalation', code),
      resolution: (code) => pick('resolution', code),
      decision: (code) => pick('decision', code),
      reviewReason: (code) => pick('review', code),
      cancellation: (code, vertical) => {
        const m = /^NOT_CANCELLABLE_(.+)$/.exec(code);
        if (m?.[1]) return t('cancelCode.notCancellable', { status: common.orderStatus(m[1], vertical).toLowerCase() });
        return pickVertical('cancelCode', code, vertical);
      },
      pendingAction: (code) => pick('pending', code),
      accountStatus: (code) => pick('account', code),
      tier: (code) => pick('tier', code),
      paymentStatus: (code) => common.paymentStatus(code),
      paymentMethod: (code, vertical) => common.paymentMethod(code, vertical),
      tool: (name) => pick('tool', name),
      toolStatus: (status) => pick('toolStatus', status),
      actor: (type) => pick('actor', type),
      orderActor: (actor, vertical) => pickVertical('orderActor', actor, vertical),
      auditResult: (result) => pick('auditResult', result),
      requester: (type) => pick('requester', type),
      riskLevel: (level) => pick('riskLevel', level),
      language: (lang) => pick('lang', lang),
    };
  }, [t, common]);
}

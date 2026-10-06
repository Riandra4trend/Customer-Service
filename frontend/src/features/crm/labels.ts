import { useMemo } from 'react';
import { humanizeCode, useT } from '../../lib/i18n';
import { crmMessages, type CrmMessageKey } from './i18n';

function isKey(key: string): key is CrmMessageKey {
  return Object.prototype.hasOwnProperty.call(crmMessages.id, key);
}

export interface CrmLabels {
  intent: (code: string | null | undefined) => string;
  sentiment: (code: string) => string;
  refundReason: (code: string) => string;
  escalationReason: (code: string) => string;
  resolution: (code: string) => string;
  decision: (code: string) => string;
  cancellation: (code: string) => string;
  pendingAction: (code: string) => string;
  accountStatus: (code: string) => string;
  tier: (code: string) => string;
  paymentStatus: (code: string) => string;
  paymentMethod: (code: string) => string;
  tool: (name: string) => string;
  toolStatus: (status: string) => string;
  actor: (type: string) => string;
  auditResult: (result: string) => string;
  requester: (type: string) => string;
  riskLevel: (level: string) => string;
  language: (lang: string) => string;
}

/**
 * Localized labels for CRM codes. Open unions (free-text escalation reasons, unknown queues or statuses) fall
 * back to a humanized code instead of showing a raw key.
 */
export function useCrmLabels(): CrmLabels {
  const t = useT(crmMessages);
  return useMemo<CrmLabels>(() => {
    const pick = (prefix: string, code: string | null | undefined, fallback?: string) => {
      if (!code) return fallback ?? '';
      const key = `${prefix}.${code}`;
      return isKey(key) ? t(key) : humanizeCode(code);
    };
    return {
      intent: (code) => pick('intent', code),
      sentiment: (code) => pick('sentiment', code),
      refundReason: (code) => pick('reason', code),
      escalationReason: (code) => pick('escalation', code),
      resolution: (code) => pick('resolution', code),
      decision: (code) => pick('decision', code),
      cancellation: (code) => {
        const m = /^NOT_CANCELLABLE_(.+)$/.exec(code);
        if (m?.[1]) return t('cancelCode.notCancellable', { status: humanizeCode(m[1]).toLowerCase() });
        return pick('cancelCode', code);
      },
      pendingAction: (code) => pick('pending', code),
      accountStatus: (code) => pick('account', code),
      tier: (code) => pick('tier', code),
      paymentStatus: (code) => pick('paymentStatus', code),
      paymentMethod: (code) => pick('paymentMethod', code),
      tool: (name) => pick('tool', name),
      toolStatus: (status) => pick('toolStatus', status),
      actor: (type) => pick('actor', type),
      auditResult: (result) => pick('auditResult', result),
      requester: (type) => pick('requester', type),
      riskLevel: (level) => pick('riskLevel', level),
      language: (lang) => pick('lang', lang),
    };
  }, [t]);
}

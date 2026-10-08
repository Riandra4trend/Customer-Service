import { useMemo } from 'react';
import type {
  CaseStatus,
  ConversationStatus,
  DocType,
  KnowledgeLifecycle,
  Priority,
  RefundMethod,
  RefundStatus,
  Role,
} from '../api/types';
import { KNOWN_CASE_QUEUES } from '../api/types';
import { commonMessages, type CommonMessageKey } from './common';
import { useT } from './I18nProvider';

const REFUND_STATUSES = new Set(['PENDING_APPROVAL', 'APPROVED', 'COMPLETED', 'REJECTED', 'FAILED']);
/** Renamed reason codes that older rows may still carry. */
const REFUND_REASON_ALIASES: Readonly<Record<string, string>> = { QUALITY_ISSUE: 'NOT_AS_DESCRIBED' };

/** "fraud_review" -> "Fraud review", "SOME_CODE" -> "Some code" (fallback for open unions). */
export function humanizeCode(code: string): string {
  const words = code.replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** True for FOOD orders, stores and claims (case-insensitive); MARKET, null and unknown values are not food. */
export function isFoodVertical(vertical: string | null | undefined): boolean {
  return (vertical ?? '').toUpperCase() === 'FOOD';
}

function isCommonKey(key: string): key is CommonMessageKey {
  return Object.prototype.hasOwnProperty.call(commonMessages.id, key);
}

export interface Labels {
  role: (role: Role) => string;
  conversationStatus: (status: ConversationStatus) => string;
  caseStatus: (status: CaseStatus) => string;
  /** Known queues are translated; free-text queues (staff can type any) are humanized. */
  queue: (queue: string) => string;
  priority: (priority: Priority) => string;
  /**
   * Order status. FOOD orders get the restaurant wording (PAID "Menunggu konfirmasi restoran", PROCESSING "Pesanan
   * sedang disiapkan", SHIPPED "Pesanan sedang diantar", DELIVERED "Pesanan tiba"); MARKET or no vertical gets the
   * marketplace wording. A timeline event code gets its event label (older callers pass events here); anything
   * else is humanized.
   */
  orderStatus: (status: string, vertical?: string | null) => string;
  /** OrderEvent.event_type; unknown codes are humanized (show the event description next to it). */
  orderEvent: (event: string) => string;
  refundStatus: (status: string) => string;
  refundMethod: (method: RefundMethod) => string;
  /** Refund / complaint reason in the vertical's wording (FOOD WRONG_ITEM = "Salah menu"); QUALITY_ISSUE = NOT_AS_DESCRIBED. */
  refundReason: (reason: string, vertical?: string | null) => string;
  /** Customer-facing claim status (SUBMITTED, IN_REVIEW, APPROVED, REFUNDED, REJECTED, CLOSED). */
  claimStatus: (status: string) => string;
  /** Payment method; COD reads "Tunai" for FOOD. */
  paymentMethod: (method: string, vertical?: string | null) => string;
  paymentStatus: (status: string) => string;
  /** MARKET = "Belanja", FOOD = "Makanan". */
  vertical: (vertical: string) => string;
  /** OFFICIAL = "Official Store", STAR = "Star Seller", FAVORITE = "Resto Favorit". */
  merchantBadge: (badge: string) => string;
  docType: (docType: DocType) => string;
  lifecycle: (lifecycle: KnowledgeLifecycle) => string;
}

/** Localized labels for statuses shared across features (always pair badges with these texts). */
export function useLabels(): Labels {
  const t = useT(commonMessages);
  return useMemo<Labels>(() => {
    /** `prefix.FOOD.code` for FOOD when it exists, else `prefix.code`, else null. */
    const lookup = (prefix: string, code: string, vertical?: string | null): string | null => {
      if (isFoodVertical(vertical)) {
        const food = `${prefix}.FOOD.${code}`;
        if (isCommonKey(food)) return t(food);
      }
      const key = `${prefix}.${code}`;
      return isCommonKey(key) ? t(key) : null;
    };
    const orderEvent = (event: string) => lookup('orderEvent', event) ?? humanizeCode(event);
    return {
      role: (role) => t(`role.${role}`),
      conversationStatus: (status) => t(`conversationStatus.${status}`),
      caseStatus: (status) => t(`caseStatus.${status}`),
      queue: (queue) =>
        (KNOWN_CASE_QUEUES as readonly string[]).includes(queue)
          ? t(`queue.${queue as (typeof KNOWN_CASE_QUEUES)[number]}`)
          : humanizeCode(queue),
      priority: (priority) => t(`priority.${priority}`),
      orderStatus: (status, vertical) => lookup('orderStatus', status, vertical) ?? orderEvent(status),
      orderEvent,
      refundStatus: (status) =>
        REFUND_STATUSES.has(status) ? t(`refundStatus.${status as RefundStatus}`) : humanizeCode(status),
      refundMethod: (method) => t(`refundMethod.${method}`),
      refundReason: (reason, vertical) => {
        const code = REFUND_REASON_ALIASES[reason] ?? reason;
        return lookup('refundReason', code, vertical) ?? humanizeCode(reason);
      },
      claimStatus: (status) => lookup('claimStatus', status) ?? humanizeCode(status),
      paymentMethod: (method, vertical) => lookup('paymentMethod', method, vertical) ?? humanizeCode(method),
      paymentStatus: (status) => lookup('paymentStatus', status) ?? humanizeCode(status),
      vertical: (vertical) => lookup('vertical', vertical.toUpperCase()) ?? humanizeCode(vertical),
      merchantBadge: (badge) => lookup('merchantBadge', badge) ?? humanizeCode(badge),
      docType: (docType) => t(`docType.${docType}`),
      lifecycle: (lifecycle) => t(`lifecycle.${lifecycle}`),
    };
  }, [t]);
}

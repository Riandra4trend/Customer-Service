import { useMemo } from 'react';
import type {
  CaseStatus,
  ConversationStatus,
  DocType,
  KnowledgeLifecycle,
  OrderStatus,
  Priority,
  RefundMethod,
  RefundStatus,
  Role,
} from '../api/types';
import { KNOWN_CASE_QUEUES } from '../api/types';
import { commonMessages } from './common';
import { useT } from './I18nProvider';

const ORDER_STATUSES = new Set([
  'CREATED',
  'PAYMENT_CONFIRMED',
  'MERCHANT_ACCEPTED',
  'PREPARING',
  'COURIER_ASSIGNED',
  'PICKED_UP',
  'DELIVERING',
  'DELIVERED',
  'CANCELLED',
  'REFUND_ISSUED',
]);
const REFUND_STATUSES = new Set(['PENDING_APPROVAL', 'APPROVED', 'COMPLETED', 'REJECTED', 'FAILED']);

/** "fraud_review" -> "Fraud review", "SOME_CODE" -> "Some code" (fallback for open unions). */
export function humanizeCode(code: string): string {
  const words = code.replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export interface Labels {
  role: (role: Role) => string;
  conversationStatus: (status: ConversationStatus) => string;
  caseStatus: (status: CaseStatus) => string;
  /** Known queues are translated; free-text queues (staff can type any) are humanized. */
  queue: (queue: string) => string;
  priority: (priority: Priority) => string;
  /** Accepts OrderStatus plus the timeline-only REFUND_ISSUED; unknown codes are humanized. */
  orderStatus: (status: string) => string;
  refundStatus: (status: string) => string;
  refundMethod: (method: RefundMethod) => string;
  docType: (docType: DocType) => string;
  lifecycle: (lifecycle: KnowledgeLifecycle) => string;
}

/** Localized labels for statuses shared across features (always pair badges with these texts). */
export function useLabels(): Labels {
  const t = useT(commonMessages);
  return useMemo<Labels>(
    () => ({
      role: (role) => t(`role.${role}`),
      conversationStatus: (status) => t(`conversationStatus.${status}`),
      caseStatus: (status) => t(`caseStatus.${status}`),
      queue: (queue) =>
        (KNOWN_CASE_QUEUES as readonly string[]).includes(queue)
          ? t(`queue.${queue as (typeof KNOWN_CASE_QUEUES)[number]}`)
          : humanizeCode(queue),
      priority: (priority) => t(`priority.${priority}`),
      orderStatus: (status) =>
        ORDER_STATUSES.has(status) ? t(`orderStatus.${status as OrderStatus | 'REFUND_ISSUED'}`) : humanizeCode(status),
      refundStatus: (status) =>
        REFUND_STATUSES.has(status) ? t(`refundStatus.${status as RefundStatus}`) : humanizeCode(status),
      refundMethod: (method) => t(`refundMethod.${method}`),
      docType: (docType) => t(`docType.${docType}`),
      lifecycle: (lifecycle) => t(`lifecycle.${lifecycle}`),
    }),
    [t],
  );
}

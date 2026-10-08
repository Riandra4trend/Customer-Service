import type {
  CaseStatus,
  ConversationStatus,
  KnowledgeLifecycle,
  Priority,
  RefundStatus,
} from './api/types';

/**
 * Badge tones. Amber ("attention") is reserved for "needs a person's attention".
 * A tone never carries meaning alone: always render the status text with it.
 */
export type StatusTone = 'neutral' | 'brand' | 'success' | 'attention' | 'danger';

export function conversationStatusTone(status: ConversationStatus): StatusTone {
  switch (status) {
    case 'WAITING_FOR_AGENT':
      return 'attention';
    case 'HUMAN_ACTIVE':
      return 'brand';
    case 'RESOLVED':
    case 'CLOSED':
      return 'success';
    default:
      return 'neutral';
  }
}

export function caseStatusTone(status: CaseStatus): StatusTone {
  switch (status) {
    case 'OPEN':
      return 'attention';
    case 'ASSIGNED':
      return 'brand';
    case 'RESOLVED':
    case 'CLOSED':
      return 'success';
    default:
      return 'neutral';
  }
}

export function priorityTone(priority: Priority): StatusTone {
  if (priority === 'urgent') return 'danger';
  if (priority === 'high') return 'attention';
  return 'neutral';
}

/** Order statuses (and timeline event codes): unpaid needs the customer's attention, arrived/done is success. */
export function orderStatusTone(status: string): StatusTone {
  if (status === 'AWAITING_PAYMENT') return 'attention';
  if (status === 'DELIVERED' || status === 'COMPLETED') return 'success';
  if (status === 'CANCELLED') return 'neutral';
  if (status === 'REFUND_ISSUED') return 'success';
  if (status === 'DELIVERY_FAILED') return 'danger';
  return 'brand';
}

export function refundStatusTone(status: RefundStatus | string | null): StatusTone {
  switch (status) {
    case 'PENDING_APPROVAL':
      return 'attention';
    case 'APPROVED':
      return 'brand';
    case 'COMPLETED':
      return 'success';
    case 'REJECTED':
    case 'FAILED':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function lifecycleTone(lifecycle: KnowledgeLifecycle): StatusTone {
  switch (lifecycle) {
    case 'IN_REVIEW':
      return 'attention';
    case 'APPROVED':
      return 'brand';
    case 'PUBLISHED':
      return 'success';
    case 'REJECTED':
      return 'danger';
    default:
      return 'neutral';
  }
}

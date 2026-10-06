/**
 * CRM data layer: query keys, fetchers and query hooks (contract/crm.md section 1). Kept free of UI imports:
 * navBadge.ts (loaded eagerly by the staff shell) uses it. Mutations live in ./mutations.ts.
 */
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api';
import type {
  ActionBody,
  ActionResponse,
  AgentSummary,
  AssistFeedbackAction,
  AssistResponse,
  AuditEntry,
  CaseNote,
  ConversationDetail,
  CrmCase,
  CustomerProfile,
  EscalateBody,
  OrderDetail,
  PendingRefund,
  QueueFilter,
  QueueResponse,
  RejectClaimBody,
  ResolveBody,
  SendMessageBody,
  StaffConversation,
  TakeoverResponse,
} from './types';
import type { ChatMessage } from '../../lib/api';

export const crmKeys = {
  all: ['crm'] as const,
  queues: () => ['crm', 'queue'] as const,
  queue: (filter: QueueFilter, q: string) => ['crm', 'queue', filter, q] as const,
  conversations: () => ['crm', 'conversation'] as const,
  conversation: (id: string) => ['crm', 'conversation', id] as const,
  audit: (caseId: string) => ['crm', 'audit', caseId] as const,
  agents: () => ['crm', 'agents'] as const,
  pendingRefunds: () => ['crm', 'refunds', 'pending'] as const,
  customers: () => ['crm', 'customer'] as const,
  customer: (id: string) => ['crm', 'customer', id] as const,
  orders: () => ['crm', 'order'] as const,
  order: (id: string) => ['crm', 'order', id] as const,
};

const enc = encodeURIComponent;

// ------------------------------------------------------------------------------------------------
// Fetchers
// ------------------------------------------------------------------------------------------------
export function fetchQueue(filter: QueueFilter, q: string, signal?: AbortSignal): Promise<QueueResponse> {
  return apiFetch<QueueResponse>('/api/crm/queue', { query: { filter, q: q.trim() || undefined }, signal });
}

export function fetchConversation(id: string, signal?: AbortSignal): Promise<ConversationDetail> {
  return apiFetch<ConversationDetail>(`/api/crm/conversations/${enc(id)}`, { signal });
}

export function postTakeover(id: string): Promise<TakeoverResponse> {
  return apiFetch<TakeoverResponse>(`/api/crm/conversations/${enc(id)}/takeover`, { method: 'POST' });
}

export function postReturnToAi(id: string): Promise<{ conversation: StaffConversation }> {
  return apiFetch(`/api/crm/conversations/${enc(id)}/return-to-ai`, { method: 'POST' });
}

export function postMessage(id: string, body: SendMessageBody): Promise<{ message: ChatMessage }> {
  return apiFetch(`/api/crm/conversations/${enc(id)}/messages`, { json: body });
}

export function postRequestInfo(id: string, content: string): Promise<{ message: ChatMessage }> {
  return apiFetch(`/api/crm/conversations/${enc(id)}/request-info`, { json: { content } });
}

export function postAction(id: string, body: ActionBody): Promise<ActionResponse> {
  return apiFetch<ActionResponse>(`/api/crm/conversations/${enc(id)}/actions`, { json: body });
}

export function postAssist(id: string): Promise<AssistResponse> {
  return apiFetch<AssistResponse>(`/api/crm/conversations/${enc(id)}/assist`, { method: 'POST' });
}

export function postAssistFeedback(id: string, action: AssistFeedbackAction, kind = 'suggested_reply'): Promise<{ ok: true }> {
  return apiFetch(`/api/crm/conversations/${enc(id)}/assist/feedback`, { json: { kind, action } });
}

export function postResolve(caseId: string, body: ResolveBody): Promise<{ case: CrmCase }> {
  return apiFetch(`/api/crm/cases/${enc(caseId)}/resolve`, { json: body });
}

export function postRejectClaim(caseId: string, body: RejectClaimBody): Promise<{ case: CrmCase }> {
  return apiFetch(`/api/crm/cases/${enc(caseId)}/reject-claim`, { json: body });
}

export function postEscalate(caseId: string, body: EscalateBody): Promise<{ case: CrmCase }> {
  return apiFetch(`/api/crm/cases/${enc(caseId)}/escalate`, { json: body });
}

export function postNote(caseId: string, body: string): Promise<{ note: CaseNote }> {
  return apiFetch(`/api/crm/cases/${enc(caseId)}/notes`, { json: { body } });
}

export function postAssign(caseId: string, agentId: string): Promise<{ case: CrmCase }> {
  return apiFetch(`/api/crm/cases/${enc(caseId)}/assign`, { json: { agent_id: agentId } });
}

// ------------------------------------------------------------------------------------------------
// Queries
// ------------------------------------------------------------------------------------------------
/** Safety net next to the realtime invalidation (the bus is best-effort). */
export const QUEUE_POLL_MS = 60_000;

export function useQueueQuery(filter: QueueFilter, q: string, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: crmKeys.queue(filter, q),
    queryFn: ({ signal }) => fetchQueue(filter, q, signal),
    enabled: options.enabled ?? true,
    refetchInterval: QUEUE_POLL_MS,
    // While typing a search, keep the previous rows of the same filter on screen instead of a skeleton.
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[2] === filter ? previous : undefined),
  });
}

/** filter=all without a search: global counts for tabs and the nav badge (counts follow filter + q). */
export function useQueueOverview(options: { enabled?: boolean } = {}) {
  return useQueueQuery('all', '', options);
}

export function useConversationDetail(id: string | undefined) {
  return useQuery({
    queryKey: crmKeys.conversation(id ?? ''),
    queryFn: ({ signal }) => fetchConversation(id ?? '', signal),
    enabled: !!id,
    refetchInterval: QUEUE_POLL_MS,
  });
}

export function useAgents() {
  return useQuery({
    queryKey: crmKeys.agents(),
    queryFn: ({ signal }) => apiFetch<{ agents: AgentSummary[] }>('/api/crm/agents', { signal }),
    select: (data) => [...data.agents].sort((a, b) => a.name.localeCompare(b.name)),
    staleTime: 5 * 60_000,
  });
}

export function usePendingRefunds(enabled: boolean) {
  return useQuery({
    queryKey: crmKeys.pendingRefunds(),
    queryFn: ({ signal }) => apiFetch<{ refunds: PendingRefund[] }>('/api/crm/refunds/pending', { signal }),
    select: (data) => data.refunds,
    enabled,
    // No push exists for refund changes (contract Q10): poll and refetch on focus.
    refetchInterval: 30_000,
  });
}

export function useCustomerProfile(customerId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: crmKeys.customer(customerId ?? ''),
    queryFn: ({ signal }) => apiFetch<CustomerProfile>(`/api/crm/customers/${enc(customerId ?? '')}`, { signal }),
    enabled: enabled && !!customerId,
  });
}

export function useOrderDetail(orderId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: crmKeys.order(orderId ?? ''),
    queryFn: ({ signal }) => apiFetch<OrderDetail>(`/api/crm/orders/${enc(orderId ?? '')}`, { signal }),
    enabled: enabled && !!orderId,
  });
}

export function useCaseAudit(caseId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: crmKeys.audit(caseId ?? ''),
    queryFn: ({ signal }) => apiFetch<{ entries: AuditEntry[] }>(`/api/crm/cases/${enc(caseId ?? '')}/audit`, { signal }),
    select: (data) => data.entries,
    enabled: enabled && !!caseId,
  });
}

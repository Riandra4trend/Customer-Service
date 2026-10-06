/**
 * CRM mutations. Rule from the contract (4 "Verified ordering caveat"): apply the POST response to the cache
 * right away and let the realtime events (published after the commit) trigger refetches; never GET the same
 * resource immediately after a POST to confirm it.
 */
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { ChatMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useT } from '../../lib/i18n';
import {
  crmKeys,
  postAction,
  postAssign,
  postAssist,
  postAssistFeedback,
  postEscalate,
  postNote,
  postRejectClaim,
  postResolve,
  postReturnToAi,
  postTakeover,
} from './api';
import { crmMessages } from './i18n';
import { scheduleQueueRefresh } from './live';
import type {
  ActionBody,
  AssistFeedbackAction,
  ConversationDetail,
  CrmCase,
  EscalateBody,
  RejectClaimBody,
  ResolveBody,
} from './types';

/** Updates the cached conversation detail (no-op when it is not loaded). */
export function patchDetail(queryClient: QueryClient, conversationId: string, patch: (detail: ConversationDetail) => ConversationDetail): void {
  queryClient.setQueryData<ConversationDetail>(crmKeys.conversation(conversationId), (old) => (old ? patch(old) : old));
}

/** Keeps the staff-only risk context (absent from mutation responses) when the same case comes back. */
function mergeCase(old: CrmCase | null, next: CrmCase): CrmCase {
  if (old && old.id === next.id && old.risk_context !== undefined && next.risk_context === undefined) {
    return { ...next, risk_context: old.risk_context };
  }
  return next;
}

export function upsertMessageInDetail(queryClient: QueryClient, conversationId: string, message: ChatMessage): void {
  patchDetail(queryClient, conversationId, (d) => {
    if (d.messages.some((m) => m.id === message.id)) {
      return { ...d, messages: d.messages.map((m) => (m.id === message.id ? message : m)) };
    }
    return { ...d, messages: [...d.messages, message].sort((a, b) => a.seq - b.seq) };
  });
}

export function useTakeover(conversationId: string) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const t = useT(crmMessages);
  return useMutation({
    mutationFn: () => postTakeover(conversationId),
    meta: { successMessage: t('toast.takenOver') },
    onSuccess: (res) => {
      patchDetail(queryClient, conversationId, (d) => ({
        ...d,
        conversation: { ...d.conversation, ...res.conversation, last_seq: d.conversation.last_seq, assigned_agent_name: user?.name ?? d.conversation.assigned_agent_name },
        case: mergeCase(d.case, res.case),
      }));
      scheduleQueueRefresh(queryClient);
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: crmKeys.conversation(conversationId) }),
  });
}

export function useReturnToAi(conversationId: string) {
  const queryClient = useQueryClient();
  const t = useT(crmMessages);
  return useMutation({
    mutationFn: () => postReturnToAi(conversationId),
    meta: { successMessage: t('toast.returnedToAi'), silentError: true },
    onSuccess: (res) => {
      patchDetail(queryClient, conversationId, (d) => ({
        ...d,
        conversation: { ...d.conversation, ...res.conversation, last_seq: d.conversation.last_seq, assigned_agent_name: null },
      }));
      scheduleQueueRefresh(queryClient);
    },
  });
}

function useCaseMutation<V>(conversationId: string, fn: (caseId: string, vars: V) => Promise<{ case: CrmCase }>, successMessage: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ caseId, vars }: { caseId: string; vars: V }) => fn(caseId, vars),
    // Dialogs show the error inline.
    meta: { successMessage, silentError: true },
    onSuccess: (res) => {
      patchDetail(queryClient, conversationId, (d) => ({ ...d, case: mergeCase(d.case, res.case) }));
      scheduleQueueRefresh(queryClient);
    },
  });
}

export function useResolveCase(conversationId: string) {
  const t = useT(crmMessages);
  return useCaseMutation<ResolveBody>(conversationId, postResolve, t('toast.resolved'));
}

export function useRejectClaim(conversationId: string) {
  const t = useT(crmMessages);
  return useCaseMutation<RejectClaimBody>(conversationId, postRejectClaim, t('toast.claimRejected'));
}

/**
 * The "[Escalated]" note emits no case.note event; the workspace refetches the detail when the matching
 * `conversation.escalated` crm event (published after the commit) arrives.
 */
export function useEscalateCase(conversationId: string) {
  const t = useT(crmMessages);
  return useCaseMutation<EscalateBody>(conversationId, postEscalate, t('toast.escalated'));
}

export function useAssignCase(conversationId: string) {
  const t = useT(crmMessages);
  return useCaseMutation<string>(conversationId, postAssign, t('toast.assigned'));
}

export function useAddNote(conversationId: string) {
  const queryClient = useQueryClient();
  const t = useT(crmMessages);
  return useMutation({
    mutationFn: ({ caseId, body }: { caseId: string; body: string }) => postNote(caseId, body),
    meta: { successMessage: t('toast.noteAdded'), silentError: true },
    onSuccess: (res) => {
      patchDetail(queryClient, conversationId, (d) =>
        d.notes.some((n) => n.id === res.note.id) ? d : { ...d, notes: [...d.notes, res.note] },
      );
    },
  });
}

const FINANCIAL_TOOLS = new Set(['create_refund_request', 'cancel_order', 'reverse_duplicate_payment', 'approve_refund', 'create_compensation']);

/** Runs one agent tool. The HTTP call succeeds even for denied/rejected/error outcomes: the caller renders them. */
export function useRunTool(conversationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: ActionBody) => postAction(conversationId, body),
    meta: { silentError: true },
    onSuccess: (_res, body) => {
      if (!FINANCIAL_TOOLS.has(body.tool)) return;
      // Refund changes are never pushed (contract Q10): refresh what shows money.
      void queryClient.invalidateQueries({ queryKey: crmKeys.pendingRefunds() });
      void queryClient.invalidateQueries({ queryKey: crmKeys.orders() });
      void queryClient.invalidateQueries({ queryKey: crmKeys.customers() });
    },
  });
}

export function useAssist(conversationId: string) {
  return useMutation({
    mutationFn: () => postAssist(conversationId),
    meta: { silentError: true },
  });
}

/** Fire-and-forget: feedback must never block the agent. */
export function useAssistFeedback(conversationId: string) {
  return useMutation({
    mutationFn: (action: AssistFeedbackAction) => postAssistFeedback(conversationId, action),
    meta: { silentError: true },
  });
}

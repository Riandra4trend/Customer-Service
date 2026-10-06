/**
 * Customer chat REST layer (contract/chat.md 1.2): typed fetchers, a query-key factory and the light query hooks
 * the panels use. The live conversation itself is held by `useChatConversation` (reducer + socket).
 */
import { useMutation, useQueries, useQuery } from '@tanstack/react-query';
import { apiFetch, uploadWithProgress, type UploadProgress } from '../../lib/api';
import type { AttachmentRef, ChatMessage, ConversationSnapshot, FeedbackRating } from '../../lib/api/types';
import type {
  ConversationsResponse,
  FeedbackRequest,
  HistoryResponse,
  OrdersResponse,
  SendMessageRequest,
  SendMessageResponse,
  SessionResponse,
  SnapshotResponse,
} from './types';

export const chatKeys = {
  all: ['chat'] as const,
  /** The conversation being opened: a stored/selected id, or "current" (open-or-create). */
  session: (target: string) => ['chat', 'session', target] as const,
  snapshot: (conversationId: string) => ['chat', 'snapshot', conversationId] as const,
  conversations: () => ['chat', 'conversations'] as const,
  orders: () => ['chat', 'orders'] as const,
};

export function openSession(options: { fresh?: boolean; signal?: AbortSignal } = {}): Promise<SessionResponse> {
  return apiFetch<SessionResponse>('/api/chat/session', { method: 'POST', json: { new: !!options.fresh, channel: 'web' }, signal: options.signal });
}

export function fetchSnapshot(conversationId: string, signal?: AbortSignal): Promise<SnapshotResponse> {
  return apiFetch<SnapshotResponse>(`/api/chat/session/${encodeURIComponent(conversationId)}`, { signal });
}

export function postMessage(body: SendMessageRequest, signal?: AbortSignal): Promise<SendMessageResponse> {
  return apiFetch<SendMessageResponse>('/api/chat/message', { method: 'POST', json: body, signal });
}

export function fetchHistory(conversationId: string, afterSeq: number, signal?: AbortSignal): Promise<HistoryResponse> {
  return apiFetch<HistoryResponse>('/api/chat/history', {
    query: { conversation_id: conversationId, after_seq: Math.max(0, Math.floor(afterSeq)) },
    signal,
  });
}

export function postFeedback(body: FeedbackRequest): Promise<{ ok: true }> {
  return apiFetch<{ ok: true }>('/api/chat/feedback', { method: 'POST', json: body });
}

export function uploadAttachment(
  conversationId: string,
  file: File,
  options: { onProgress?: (p: UploadProgress) => void; signal?: AbortSignal } = {},
): Promise<AttachmentRef> {
  const form = new FormData();
  form.append('conversation_id', conversationId);
  form.append('file', file, file.name || 'photo.jpg');
  return uploadWithProgress<AttachmentRef>('/api/chat/attachments', form, options);
}

/** The customer's 8 most recent orders (for the "My orders" panel). */
export function useOrders(enabled = true) {
  return useQuery({
    queryKey: chatKeys.orders(),
    queryFn: ({ signal }) => apiFetch<OrdersResponse>('/api/chat/orders', { signal }),
    enabled,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
}

/** The customer's 20 most recently active conversations (every status). */
export function useConversations(enabled = true) {
  return useQuery({
    queryKey: chatKeys.conversations(),
    queryFn: ({ signal }) => apiFetch<ConversationsResponse>('/api/chat/conversations', { signal }),
    enabled,
    staleTime: 10_000,
    refetchOnWindowFocus: false,
  });
}

/**
 * Snapshots of the listed conversations, for their first line (the list endpoint has no preview, 4.15 #15).
 * Cached per conversation, so opening one of them afterwards is instant.
 */
export function useConversationPreviews(ids: readonly string[], enabled = true) {
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: chatKeys.snapshot(id),
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchSnapshot(id, signal),
      enabled,
      staleTime: 60_000,
      refetchOnWindowFocus: false,
    })),
  });
}

/** Thumbs up / down on an AI message. Overwrites the stored rating; it cannot be cleared (contract 1.2 #7). */
export function useFeedbackMutation(onSettled: (messageId: string, rating: FeedbackRating | null) => void) {
  return useMutation({
    mutationFn: (vars: { messageId: string; rating: FeedbackRating; previous: FeedbackRating | null }) =>
      postFeedback({ message_id: vars.messageId, rating: vars.rating }),
    onError: (_error, vars) => onSettled(vars.messageId, vars.previous),
  });
}

export type { ChatMessage, ConversationSnapshot };

import { useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { apiFetch } from '../../lib/api';
import type { ConversationListItem } from '../../lib/api/types';
import { useAuth } from '../../lib/auth/AuthProvider';
import { readSeen, seenVersion, subscribeSeen } from './seen';

/** Same key as the chat's History list (features/chat/api `chatKeys.conversations()`): one cache, one request. */
export const helpConversationsKey = ['chat', 'conversations'] as const;

export interface HelpBadge {
  /** Agent replies the customer has not seen yet. */
  replies: number;
  /** Some conversation is waiting for an agent. */
  waiting: boolean;
}

/** Agent replied and the customer has not opened it since (light poll: 30 s while the tab is visible). */
export function unseenAgentReplies(conversations: readonly ConversationListItem[], seen: Readonly<Record<string, string>>): number {
  return conversations.filter((c) => {
    if (c.status !== 'HUMAN_ACTIVE' && c.status !== 'RESOLVED' && c.status !== 'CLOSED') return false;
    if (c.preview?.role !== 'agent') return false;
    const mark = seen[c.id];
    return !mark || Date.parse(mark) < Date.parse(c.preview.at);
  }).length;
}

/** Badge of "Bantuan" in the customer navigation (the shell calls it on every customer page). */
export function useHelpNavBadge(): HelpBadge {
  const { user } = useAuth();
  const customerId = user?.customer_id ?? user?.id ?? '';
  const list = useQuery({
    queryKey: helpConversationsKey,
    queryFn: ({ signal }) => apiFetch<{ conversations: ConversationListItem[] }>('/api/chat/conversations', { signal }),
    enabled: user?.role === 'CUSTOMER',
    staleTime: 10_000,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
  });
  useSyncExternalStore(subscribeSeen, seenVersion, seenVersion);
  const conversations = list.data?.conversations ?? [];
  return {
    replies: customerId ? unseenAgentReplies(conversations, readSeen(customerId)) : 0,
    waiting: conversations.some((c) => c.status === 'WAITING_FOR_AGENT'),
  };
}

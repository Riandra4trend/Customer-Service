/**
 * Realtime for the CRM queue (contract/crm.md 4 "Queue": every `crm` topic event means "the queue changed").
 * Events carry no seq and too little data to patch rows, so they are invalidation signals: one debounced
 * refetch of every queue query, shared by the nav badge and the pages. No UI imports (navBadge.ts uses it).
 */
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import { isCrmFrame, useStaffSocket, type StaffCrmFrame } from '../../lib/ws';
import { crmKeys } from './api';

const DEBOUNCE_MS = 700;
/** How long a row stays marked as "just changed" in the queue. */
export const CHANGE_HIGHLIGHT_MS = 6_000;

let timer: ReturnType<typeof setTimeout> | null = null;
let pendingClient: QueryClient | null = null;
const seenFrames = new WeakSet<object>();

/** One debounced invalidation of all queue queries (and pending refunds), however many listeners asked. */
export function scheduleQueueRefresh(queryClient: QueryClient): void {
  pendingClient = queryClient;
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    const client = pendingClient;
    pendingClient = null;
    if (!client) return;
    void client.invalidateQueries({ queryKey: crmKeys.queues() });
  }, DEBOUNCE_MS);
}

// ------------------------------------------------------------------------------------------------
// Recently changed rows (a light store the queue reads to highlight what just moved)
// ------------------------------------------------------------------------------------------------
let changed = new Map<string, number>();
let snapshot: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
let expiryTimer: ReturnType<typeof setTimeout> | null = null;

function publish() {
  snapshot = new Set(changed.keys());
  for (const l of [...listeners]) l();
}

function scheduleExpiry() {
  if (expiryTimer || changed.size === 0) return;
  const next = Math.min(...changed.values()) + CHANGE_HIGHLIGHT_MS - Date.now();
  expiryTimer = setTimeout(
    () => {
      expiryTimer = null;
      const now = Date.now();
      const kept = new Map([...changed].filter(([, at]) => now - at < CHANGE_HIGHLIGHT_MS));
      if (kept.size !== changed.size) {
        changed = kept;
        publish();
      }
      scheduleExpiry();
    },
    Math.max(50, next),
  );
}

export function markConversationChanged(conversationId: string | null | undefined): void {
  if (!conversationId) return;
  changed = new Map(changed).set(conversationId, Date.now());
  publish();
  scheduleExpiry();
}

function subscribeChanged(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Conversation ids that changed in the last few seconds (for a subtle row highlight). */
export function useRecentlyChanged(): ReadonlySet<string> {
  return useSyncExternalStore(subscribeChanged, () => snapshot, () => snapshot);
}

/** Test helper: forget highlighted rows and pending refreshes. */
export function resetLiveState(): void {
  if (timer) clearTimeout(timer);
  if (expiryTimer) clearTimeout(expiryTimer);
  timer = null;
  expiryTimer = null;
  pendingClient = null;
  changed = new Map();
  snapshot = new Set();
}

/**
 * Keeps the queue live while mounted: subscribes the `crm` topic, refetches the queue (debounced) on every
 * event and after a reconnect. `onFrame` lets a page react to specific events (e.g. the open conversation).
 */
export function useCrmQueueLive(onFrame?: (frame: StaffCrmFrame) => void) {
  const queryClient = useQueryClient();
  const socket = useStaffSocket(['crm']);
  const { subscribe, onAuthenticated } = socket;

  useEffect(
    () =>
      subscribe((frame) => {
        if (!isCrmFrame(frame)) return;
        // Several listeners (nav badge, page) receive the same parsed frame object: count it once.
        if (!seenFrames.has(frame)) {
          seenFrames.add(frame);
          markConversationChanged(frame.conversation_id);
          scheduleQueueRefresh(queryClient);
        }
        onFrame?.(frame);
      }),
    [subscribe, queryClient, onFrame],
  );

  useEffect(
    () =>
      onAuthenticated(({ reconnect }) => {
        if (reconnect) scheduleQueueRefresh(queryClient);
      }),
    [onAuthenticated, queryClient],
  );

  return socket;
}

import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect } from 'react';
import { isCrmFrame, useStaffSocket } from '../../../lib/ws';

/** Minimum gap between two event-driven refetches (contract 5.2: debounce >= 5 s). */
export const NUDGE_DEBOUNCE_MS = 5_000;

/** Crm events that change dashboard numbers; `conversation.message` is high volume and is ignored. */
const NUDGE_TYPES = new Set(['conversation.escalated', 'case.updated', 'conversation.updated']);

/**
 * Nothing is published on the `ops` topic, so the dashboard polls; on top of that it listens to the `crm` topic
 * (ADMIN and SUPERVISOR have crm:read) and refetches at most once per 5 s after an escalation or a case/conversation
 * change, and after every reconnect. Returns nothing; the queries it invalidates are the dashboard and nav badge.
 */
export function useDashboardLive(enabled: boolean): void {
  const queryClient = useQueryClient();
  const { subscribe, onAuthenticated } = useStaffSocket(enabled ? ['crm'] : []);

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['ops', 'metrics'] });
    void queryClient.invalidateQueries({ queryKey: ['ops', 'navBadge'] });
  }, [queryClient]);

  useEffect(() => {
    if (!enabled) return undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = subscribe((frame) => {
      if (!isCrmFrame(frame) || !NUDGE_TYPES.has(frame.type) || timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        refresh();
      }, NUDGE_DEBOUNCE_MS);
    });
    return () => {
      off();
      if (timer !== null) clearTimeout(timer);
    };
  }, [enabled, subscribe, refresh]);

  useEffect(() => {
    if (!enabled) return undefined;
    return onAuthenticated(({ reconnect }) => {
      if (reconnect) refresh();
    });
  }, [enabled, onAuthenticated, refresh]);
}

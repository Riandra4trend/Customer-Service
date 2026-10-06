import type { NavBadgeHook } from '../../app/shell/navBadges';
import { defineMessages, useT } from '../../lib/i18n';
import { useQueueOverview } from './api';
import { useCrmQueueLive } from './live';

/** Tiny dictionary of its own: this module is loaded eagerly by the staff shell (keep it light). */
const badgeMessages = defineMessages({
  id: { waiting: '{count, plural, other {# pelanggan menunggu agen}}' },
  en: { waiting: '{count, plural, one {# customer waiting for an agent} other {# customers waiting for an agent}}' },
});

/**
 * Customers waiting for a human (queue counts of `filter=all`), kept live by the `crm` topic (debounced
 * refetch) with a 60 s poll as a safety net. The shell calls it on every staff page for crm:read users.
 */
export const useCrmNavBadge: NavBadgeHook | null = () => {
  const t = useT(badgeMessages);
  useCrmQueueLive();
  const overview = useQueueOverview();
  const count = overview.data?.counts.waiting;
  if (count === undefined) return null;
  return { count, label: t('waiting', { count }) };
};

import { useQuery } from '@tanstack/react-query';
import type { NavBadgeHook } from '../../app/shell/navBadges';
import { apiFetch } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { translate, useLang } from '../../lib/i18n';
import { opsBadgeMessages } from './badgeMessages';

interface BreachSnapshot {
  cases: { sla_breached: number };
}

/**
 * Amber count on the Ops navigation item: active cases past their SLA right now (`cases.sla_breached` of
 * GET /api/ops/metrics, which is not windowed). The one-hour window keeps the request cheap; it polls once a
 * minute and only for users with metrics:read. Imported eagerly by the shell: no UI imports here.
 */
export const useOpsNavBadge: NavBadgeHook | null = () => {
  const { can } = useAuth();
  const { lang } = useLang();
  const enabled = can('metrics:read');
  const { data } = useQuery({
    queryKey: ['ops', 'navBadge'],
    queryFn: ({ signal }) => apiFetch<BreachSnapshot>('/api/ops/metrics', { query: { hours: 1 }, signal }),
    enabled,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    staleTime: 30_000,
    select: (d) => d.cases.sla_breached,
  });
  if (!enabled || data === undefined || data <= 0) return null;
  return { count: data, label: translate(opsBadgeMessages, 'badge.slaBreached', { count: data }, lang) };
};

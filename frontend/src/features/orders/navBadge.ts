import { useProfile } from './api';

/**
 * Orders still on their way (unpaid + processing + shipped) for the "Pesanan" badge. Light: the profile
 * endpoint, refreshed every minute and after any order action (they invalidate the ['shop'] queries).
 */
export function useOrdersNavBadge(): number {
  const profile = useProfile({ refetchInterval: 60_000 });
  return profile.data?.order_counts.active ?? 0;
}

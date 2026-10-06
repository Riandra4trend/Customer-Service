import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import type { StaffArea } from '../../lib/auth/permissions';

/**
 * Count badges on the staff navigation (e.g. customers waiting in the CRM queue).
 *
 * Two ways for a feature to fill its badge (they can be combined safely):
 * 1. Export a hook from `src/features/<area>/navBadge.ts` (`useCrmNavBadge`, ...). The shell imports these small
 *    modules eagerly and calls the hook on every staff page (only for users who can open that area), so the
 *    badge stays visible while the user works elsewhere. Keep that module light (a query hook, no UI): feature
 *    pages themselves are code-split.
 * 2. `useSetNavBadge('crm', value)` inside a mounted feature component (removed again on unmount).
 * Every caller is a separate source: unmounting one removes only its own value; the most recently set
 * non-empty value is shown. Values: a number, null/undefined for "no badge", or `{ count, label }` where
 * `label` is the announced text (default "{count} menunggu" / "{count} waiting"; pass your own for e.g.
 * "3 versi menunggu tinjauan"). The badge uses the amber "needs attention" tone.
 */

export interface NavBadgeInfo {
  count: number | null | undefined;
  /** Screen-reader text for the badge (the visible text is the number). */
  label?: string;
}

export type NavBadgeValue = number | null | undefined | NavBadgeInfo;

export type NavBadgeHook = () => NavBadgeValue;

interface Source {
  area: StaffArea;
  count: number;
  label?: string;
  order: number;
}

export interface NavBadge {
  count: number;
  label?: string;
}

interface NavBadgeContextValue {
  badges: Partial<Record<StaffArea, NavBadge>>;
  setSource: (id: string, area: StaffArea, value: NavBadgeInfo | null) => void;
}

const NavBadgeContext = createContext<NavBadgeContextValue | null>(null);

function normalize(value: NavBadgeValue): NavBadgeInfo | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return { count: value };
  return value;
}

let order = 0;

export function NavBadgeProvider({ children }: { children: ReactNode }) {
  const [sources, setSources] = useState<ReadonlyMap<string, Source>>(() => new Map());

  const setSource = useCallback((id: string, area: StaffArea, value: NavBadgeInfo | null) => {
    setSources((prev) => {
      const current = prev.get(id);
      const count = value?.count;
      if (count === null || count === undefined || !Number.isFinite(count)) {
        if (!current) return prev;
        const next = new Map(prev);
        next.delete(id);
        return next;
      }
      if (current && current.area === area && current.count === count && current.label === value?.label) return prev;
      const next = new Map(prev);
      order += 1;
      next.set(id, { area, count, label: value?.label, order });
      return next;
    });
  }, []);

  const badges = useMemo(() => {
    const out: Partial<Record<StaffArea, NavBadge & { order: number }>> = {};
    for (const s of sources.values()) {
      const current = out[s.area];
      if (!current || s.order > current.order) out[s.area] = { count: s.count, label: s.label, order: s.order };
    }
    const result: Partial<Record<StaffArea, NavBadge>> = {};
    for (const [area, b] of Object.entries(out) as [StaffArea, NavBadge & { order: number }][]) {
      result[area] = { count: b.count, label: b.label };
    }
    return result;
  }, [sources]);

  const value = useMemo(() => ({ badges, setSource }), [badges, setSource]);
  return <NavBadgeContext.Provider value={value}>{children}</NavBadgeContext.Provider>;
}

/** The badge per area (count > 0 is shown; 0 shows nothing). */
export function useNavBadges(): Partial<Record<StaffArea, NavBadge>> {
  return useContext(NavBadgeContext)?.badges ?? {};
}

/**
 * Sets the nav badge for `area` while the calling component is mounted. `value`: a number, `{ count, label }`,
 * or null/undefined for "no badge from this component".
 */
export function useSetNavBadge(area: StaffArea, value: NavBadgeValue): void {
  const setSource = useContext(NavBadgeContext)?.setSource;
  const id = useId();
  const info = normalize(value);
  const count = info?.count ?? null;
  const label = info?.label;
  useEffect(() => {
    if (!setSource) return undefined;
    setSource(id, area, count === null ? null : { count, label });
    return undefined;
  }, [setSource, id, area, count, label]);
  useEffect(() => {
    if (!setSource) return undefined;
    return () => setSource(id, area, null);
  }, [setSource, id, area]);
}

/** Runs one feature badge hook (rendered by the shell for each permitted area). */
export function NavBadgeSource({ area, useCount }: { area: StaffArea; useCount: NavBadgeHook }) {
  const value = useCount();
  useSetNavBadge(area, value);
  return null;
}

import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';

/**
 * Per-page layout of the StaffShell content area.
 * - `page` (default): centered column, max 1200px, padded; the document scrolls.
 * - `fill`: full width, no padding, exactly the viewport height under the top bar (`--header-height`), no
 *   document scroll. The page lays out its own regions and scrolls them itself (the CRM workspace:
 *   queue | transcript | case panel).
 */
export type StaffShellLayout = 'page' | 'fill';

interface ShellLayoutContextValue {
  request: (layout: StaffShellLayout) => () => void;
}

const ShellLayoutContext = createContext<ShellLayoutContextValue | null>(null);

export function ShellLayoutProvider({ children }: { children: (layout: StaffShellLayout) => ReactNode }) {
  const [fillRequests, setFillRequests] = useState(0);
  const request = useCallback((layout: StaffShellLayout) => {
    if (layout !== 'fill') return () => undefined;
    setFillRequests((n) => n + 1);
    return () => setFillRequests((n) => Math.max(0, n - 1));
  }, []);
  const value = useMemo(() => ({ request }), [request]);
  return <ShellLayoutContext.Provider value={value}>{children(fillRequests > 0 ? 'fill' : 'page')}</ShellLayoutContext.Provider>;
}

/**
 * Switches the StaffShell content area to `layout` while the calling page is mounted:
 *   export function ConversationWorkspace() { useStaffShellLayout('fill'); ... }
 * In `fill` the element you render gets a flex column of the full remaining height (use `flex: 1; min-height: 0`
 * on your root and let inner panes scroll).
 */
export function useStaffShellLayout(layout: StaffShellLayout = 'fill'): void {
  const ctx = useContext(ShellLayoutContext);
  useLayoutEffect(() => ctx?.request(layout), [ctx, layout]);
}

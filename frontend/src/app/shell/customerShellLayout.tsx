import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';

/**
 * Per-page layout of the CustomerShell content area.
 * - `page` (default): centered column (max 1080px), padded; the document scrolls. Phones keep the top bar and the
 *   fixed bottom navigation.
 * - `fill`: exactly the viewport height, no document scroll; the page lays out and scrolls its own regions (the
 *   help chat: bar | transcript | composer). With `phoneTopBar: false` the page's own bar replaces the shell's top
 *   bar on phones (one header, chat-ux finding 14), and the bottom navigation hides while the keyboard is up.
 *   With `phoneNav: false` the page is a full-screen sheet on phones (no bottom navigation: the complaint wizard).
 */
export type CustomerShellLayout = 'page' | 'fill';

export interface CustomerShellLayoutOptions {
  /** Phones: show the shell's top bar above a `fill` page (default true). */
  phoneTopBar?: boolean;
  /** Phones: show the bottom navigation under a `fill` page (default true). */
  phoneNav?: boolean;
}

interface Request {
  layout: CustomerShellLayout;
  phoneTopBar: boolean;
  phoneNav: boolean;
}

interface ContextValue {
  request: (req: Request) => () => void;
}

const LayoutContext = createContext<ContextValue | null>(null);

export interface ResolvedCustomerLayout {
  layout: CustomerShellLayout;
  phoneTopBar: boolean;
  phoneNav: boolean;
}

export function CustomerShellLayoutProvider({ children }: { children: (layout: ResolvedCustomerLayout) => ReactNode }) {
  const [requests, setRequests] = useState<readonly Request[]>([]);
  const request = useCallback((req: Request) => {
    setRequests((list) => [...list, req]);
    return () => setRequests((list) => list.filter((r) => r !== req));
  }, []);
  const value = useMemo(() => ({ request }), [request]);
  const latest = requests[requests.length - 1];
  const resolved: ResolvedCustomerLayout = latest ?? { layout: 'page', phoneTopBar: true, phoneNav: true };
  return <LayoutContext.Provider value={value}>{children(resolved)}</LayoutContext.Provider>;
}

/**
 * Switches the CustomerShell content area while the calling page is mounted:
 *   export function ChatScreen() { useCustomerShellLayout('fill', { phoneTopBar: false }); ... }
 * In `fill` give your root `flex: 1; min-height: 0` and let inner panes scroll.
 */
export function useCustomerShellLayout(layout: CustomerShellLayout = 'fill', options: CustomerShellLayoutOptions = {}): void {
  const ctx = useContext(LayoutContext);
  const phoneTopBar = options.phoneTopBar ?? true;
  const phoneNav = options.phoneNav ?? true;
  useLayoutEffect(() => ctx?.request({ layout, phoneTopBar, phoneNav }), [ctx, layout, phoneTopBar, phoneNav]);
}
